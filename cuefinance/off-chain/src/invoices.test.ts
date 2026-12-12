import { describe, expect, it } from "vitest";

import {
  applyDeposit,
  assertNotWalletScriptAddress,
  createInvoice,
  creditInvoice,
  invoiceDepositMetadata,
  invoicesToCsv,
  issueInvoice,
  markAsPaidManually,
  parseInvoicesCsv,
  parsePayrollCsv,
  payrollLinesToCsv,
  reconcileDeposits,
  voidInvoice,
  type CreateInvoiceInput,
  type DepositObservation,
  type Invoice,
} from "./invoices.js";

// Offline: invoice lifecycle, settlement reconciliation and CSV are pure.

const EMPLOYEE_ADDR =
  "addr_test1qpjus7gr5g05eyzyje8t7jnz4lyt3xdvlsxwv9nf0gnz7xaqht48ryhyyx43ku43n6x9dp0d5r6p0eu8z7f4x8fjf9rsweq55c";
const WALLET_ADDR =
  "addr_test1qzn7vx04qnmar7xsr6tz0y4cyyqjqehzp347kk5smnz6y9pkr9cz6kxluv75zyw4nc8ns0drc9chshx5lc2jg2cnqlhsnxt5t9";

function invoice(over: Partial<CreateInvoiceInput> = {}): Invoice {
  return createInvoice({
    id: "inv-1",
    teamId: "team-1",
    walletLabel: "operating",
    number: "2026-001",
    client: { id: "client-1", label: "Acme, Inc.", email: "ap@acme.example", address: EMPLOYEE_ADDR },
    amount: [{ unit: "lovelace", quantity: "25000000" }],
    at: 1_700_000_000_000,
    ...over,
  });
}

const OBS = (txHash: string, lovelace: string, invoiceId = "inv-1"): DepositObservation => ({
  txHash,
  invoiceId,
  teamId: "team-1",
  walletLabel: "operating",
  amount: [{ unit: "lovelace", quantity: lovelace }],
  at: 1_700_000_100_000,
});

describe("invoices (P1c)", () => {
  it("validates creation and stamps docHash at issue", async () => {
    expect(() => invoice({ amount: [] })).toThrow(/must not be empty/);
    expect(() =>
      invoice({ client: { id: "c", label: "C", address: "nope" } }),
    ).toThrow(/bech32/);
    const issued = await issueInvoice(invoice());
    expect(issued.status).toBe("sent");
    expect(issued.docHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await issueInvoice(invoice())).docHash).toBe(issued.docHash);
    expect(() => voidInvoice(issued)).not.toThrow();
    expect(creditInvoice(issued, "duplicate").status).toBe("credited");
  });

  it("settles only on matching observed deposits (partial then full)", async () => {
    let inv = await issueInvoice(invoice());
    expect(applyDeposit(inv, OBS("cd".repeat(32), "10000000", "inv-other"))).toBeNull();

    inv = applyDeposit(inv, OBS("aa".repeat(32), "10000000"))!;
    expect(inv.status).toBe("partially_paid");
    expect(inv.paidAmount).toEqual([{ unit: "lovelace", quantity: "10000000" }]);
    expect(inv.settlementSource).toBe("deposit");

    inv = applyDeposit(inv, OBS("bb".repeat(32), "15000000"))!;
    expect(inv.status).toBe("paid");
    // further deposits do not accumulate past paid-by-deposit
    expect(applyDeposit(inv, OBS("ee".repeat(32), "5000000"))).toBeNull();

    const manual = markAsPaidManually(await issueInvoice(invoice({ id: "inv-2" })), {
      byKeyHash: "aa".repeat(28),
      at: 1_700_000_200_000,
    });
    expect(manual.settlementSource).toBe("manual");
    expect(manual.status).toBe("paid");
    expect(() => voidInvoice(manual)).toThrow(/cannot be voided/);
  });

  it("reconcileDeposits is idempotent per txHash and reports unmatched", async () => {
    const inv = await issueInvoice(invoice());
    const obs = [
      OBS("aa".repeat(32), "10000000"),
      OBS("bb".repeat(32), "15000000"),
      OBS("cc".repeat(32), "5000000", "inv-unknown"),
      { txHash: "dd".repeat(32), amount: [{ unit: "lovelace", quantity: "1000000" }], at: 1 },
    ];
    const once = reconcileDeposits([inv], obs);
    expect(once.invoices[0]!.status).toBe("paid");
    expect(once.unmatched.map((o) => o.txHash)).toEqual(["cc".repeat(32), "dd".repeat(32)]);

    const twice = reconcileDeposits(once.invoices, obs.slice(0, 2));
    expect(twice.invoices[0]!.paidAmount).toEqual([{ unit: "lovelace", quantity: "25000000" }]);
    expect(twice.unmatched).toEqual([]);
  });

  it("metadata names the invoice; wallet-address payments are refused", async () => {
    const inv = await issueInvoice(invoice());
    expect(invoiceDepositMetadata(inv)).toEqual({
      cuefinance: {
        kind: "invoice-deposit",
        invoiceId: "inv-1",
        teamId: "team-1",
        walletLabel: "operating",
      },
    });
    expect(() =>
      assertNotWalletScriptAddress(WALLET_ADDR, [WALLET_ADDR]),
    ).toThrow(/Deposit instead/);
    expect(() =>
      assertNotWalletScriptAddress(EMPLOYEE_ADDR, [WALLET_ADDR]),
    ).not.toThrow();
  });

  it("CSV round-trips invoices (quoted labels) and enforces the row cap", async () => {
    const inv = await issueInvoice(invoice());
    await issueInvoice(invoice({ id: "inv-2", number: "2026-002" }));
    const csv = invoicesToCsv([inv]);
    expect(csv).toContain('"Acme, Inc."');
    const parsed = parseInvoicesCsv(csv);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.client.label).toBe("Acme, Inc.");
    expect(parsed[0]!.amount).toEqual(inv.amount);
    expect(parsed[0]!.status).toBe("sent");

    const header =
      "id,number,team_id,wallet_label,client_id,client_label,client_email,status,unit,quantity,due_at,tx_hash";
    const many = [
      header,
      ...Array.from({ length: 201 }, (_, i) => `inv-${i},n,t,w,c,L,,draft,lovelace,1,,`),
    ].join("\n");
    expect(() => parseInvoicesCsv(many)).toThrow(/max 200/);
  });

  it("payroll CSV round-trips lines grouped by employee", () => {
    const csv = payrollLinesToCsv([
      { employeeId: "e1", label: "E1", address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "5000000" }], memo: "Dec" },
      { employeeId: "e1", label: "E1", address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "500000" }], memo: "Dec" },
      { employeeId: "e2", label: "E2", address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "7000000" }] },
    ]);
    const lines = parsePayrollCsv(csv);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.amount).toHaveLength(2);
    expect(lines[1]!.employeeId).toBe("e2");
  });
});
