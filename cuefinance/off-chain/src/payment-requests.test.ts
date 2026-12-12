import { describe, expect, it } from "vitest";

import {
  chunkBatchItems,
  createPaymentRequest,
  createPayrollRunRequests,
  InMemoryPaymentRequestStore,
  isApproved,
  lovelaceOf,
  markExecuted,
  markQueued,
  parseRequests,
  recordDecision,
  requiredApprovals,
  selectBatchItems,
  serializeRequests,
  submitRequest,
  voidRequest,
  type ApprovalPolicy,
  type PaymentRequest,
} from "./payment-requests.js";

// Offline: the request workflow is pure app-layer logic.

const MAKER = "aa".repeat(28);
const APPROVER1 = "bb".repeat(28);
const APPROVER2 = "cc".repeat(28);
const ACCOUNTANT = "dd".repeat(28);
const EMPLOYEE_ADDR =
  "addr_test1qpjus7gr5g05eyzyje8t7jnz4lyt3xdvlsxwv9nf0gnz7xaqht48ryhyyx43ku43n6x9dp0d5r6p0eu8z7f4x8fjf9rsweq55c";

const POLICY: ApprovalPolicy = {
  defaultApprovals: 1,
  tiers: [{ minLovelace: 25_000_000n, approvals: 2 }],
  byKind: { payroll_line: 2 },
  byTag: { executive: 3 },
};

function bill(amountLovelace: bigint, over: Partial<Parameters<typeof createPaymentRequest>[0]> = {}): PaymentRequest {
  return createPaymentRequest({
    id: "req-1",
    teamId: "team-1",
    walletLabel: "operating",
    kind: "bill",
    counterparty: { id: "vendor-1", label: "Vendor", address: EMPLOYEE_ADDR },
    amount: [{ unit: "lovelace", quantity: amountLovelace.toString() }],
    requestedBy: MAKER,
    at: 1_700_000_000_000,
    ...over,
  });
}

function decide(req: PaymentRequest, who: string, role: "admin" | "finance-manager" | "approver" | "accountant" | "employee", decision: "approve" | "reject" = "approve", policy: ApprovalPolicy = POLICY) {
  return recordDecision(req, policy, {
    approverKeyHash: who,
    role,
    at: 1_700_000_100_000,
    decision,
  });
}

describe("payment requests (P1b app layer)", () => {
  it("validates creation: positive amounts, real addresses, payroll identity", () => {
    expect(() => bill(0n)).toThrow(/positive/);
    expect(() =>
      bill(1_000_000n, { counterparty: { id: "v", label: "V", address: "not-an-address" } }),
    ).toThrow(/bech32/);
    expect(() =>
      createPaymentRequest({
        id: "p-1", teamId: "t", walletLabel: "payroll", kind: "payroll_line",
        counterparty: { id: "e1", label: "E", address: EMPLOYEE_ADDR },
        amount: [{ unit: "lovelace", quantity: "1000000" }],
        requestedBy: MAKER, at: 0,
      }),
    ).toThrow(/payroll lines need/);
    expect(lovelaceOf(bill(5n).amount)).toBe(5n);
  });

  it("enforces lifecycle, maker-checker, eligible roles, distinct approvers", () => {
    const small = submitRequest(bill(10_000_000n)); // < tier threshold → 1 approval
    expect(small.status).toBe("submitted");
    expect(() => decide(small, MAKER, "finance-manager")).toThrow(/maker-checker/);
    expect(() => decide(small, ACCOUNTANT, "accountant")).toThrow(/cannot approve/);
    const approved = decide(small, APPROVER1, "approver");
    expect(approved.status).toBe("approved");
    expect(isApproved(approved, POLICY)).toBe(true);
    expect(() => decide(small, APPROVER1, "finance-manager")).not.toThrow(); // fresh object path ok

    const dup = submitRequest(bill(10_000_000n));
    const once = decide(dup, APPROVER1, "approver");
    // once is approved (1 required) — second decision on submitted copy by same key:
    const half = recordDecision(
      submitRequest(bill(30_000_000n, { id: "req-2" })),
      POLICY,
      { approverKeyHash: APPROVER1, role: "approver", at: 1, decision: "approve" },
    );
    expect(half.status).toBe("submitted"); // tier needs 2
    expect(() => decide(half, APPROVER1, "approver")).toThrow(/already decided/);
    const full = decide(half, APPROVER2, "finance-manager");
    expect(full.status).toBe("approved");

    const rejected = decide(small, APPROVER2, "approver", "reject");
    expect(rejected.status).toBe("rejected");
    expect(() => voidRequest(approved, APPROVER1, "approver")).toThrow(/only the requester or an admin/);
    expect(voidRequest(approved, MAKER, "finance-manager").status).toBe("void");
  });

  it("resolves required approvals by kind, tag and amount tier", () => {
    expect(requiredApprovals(POLICY, bill(1n))).toBe(1);
    expect(requiredApprovals(POLICY, bill(25_000_000n))).toBe(2);
    expect(requiredApprovals(POLICY, bill(1n, { kind: "payroll_line", employeeId: "e", payrollRunId: "r" }))).toBe(2);
    expect(requiredApprovals(POLICY, bill(1n, { tag: "executive" }))).toBe(3);
  });

  it("batch selection is idempotent: executed lines never re-selected", () => {
    let req = submitRequest(bill(10_000_000n));
    req = decide(req, APPROVER1, "approver");
    const policy1: ApprovalPolicy = { defaultApprovals: 1 };

    const sel1 = selectBatchItems([req], policy1);
    expect(sel1.items.map((i) => i.requestId)).toEqual(["req-1"]);

    const queued = markQueued([req], sel1.items, "batch-1");
    expect(queued[0]!.status).toBe("queued");
    // queued is skipped by a fresh selection
    expect(selectBatchItems(queued, policy1).items).toEqual([]);

    const executed = markExecuted(queued, "batch-1", "ab".repeat(32));
    expect(executed[0]!.status).toBe("executed");
    const sel2 = selectBatchItems(executed, policy1);
    expect(sel2.items).toEqual([]);
    expect(sel2.skipped[0]!.reason).toBe("already-executed");
    // idempotent re-mark with same tx; refusal under a different tx
    expect(markExecuted(executed, "batch-1", "ab".repeat(32))[0]!.status).toBe("executed");
    expect(() => markExecuted(executed, "batch-1", "cd".repeat(32))).toThrow(/already executed/);
  });

  it("payroll run: duplicate employee lines dedupe to the first", () => {
    const lines = createPayrollRunRequests({
      runId: "run-1",
      teamId: "team-1",
      walletLabel: "payroll",
      requestedBy: MAKER,
      at: 1_700_000_000_000,
      lines: [
        { employeeId: "e1", label: "E1", address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "5000000" }] },
        { employeeId: "e1", label: "E1 dup", address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "5000000" }] },
        { employeeId: "e2", label: "E2", address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "7000000" }] },
      ],
    });
    const policy: ApprovalPolicy = { defaultApprovals: 1 };
    const ready = lines.map((r) => decide(submitRequest(r), APPROVER1, "finance-manager", "approve", policy));
    const sel = selectBatchItems(ready, policy, { payrollRunId: "run-1", kind: "payroll_line" });
    expect(sel.items).toHaveLength(2);
    expect(sel.skipped.some((s) => s.reason === "duplicate-payroll-line")).toBe(true);
    expect(sel.items.map((i) => i.payout.amount[0]!.quantity)).toEqual(["5000000", "7000000"]);
  });

  it("chunks batches and round-trips through the store + JSON", () => {
    const items = Array.from({ length: 45 }, (_, i) => ({
      requestId: `r${i}`,
      payout: { address: EMPLOYEE_ADDR, amount: [{ unit: "lovelace", quantity: "1" }] },
      request: bill(1n, { id: `r${i}` }),
    }));
    expect(chunkBatchItems(items).map((c) => c.length)).toEqual([20, 20, 5]);
    expect(chunkBatchItems(items, 45)).toHaveLength(1);
    expect(() => chunkBatchItems(items, 0)).toThrow(/chunkSize/);

    const store = new InMemoryPaymentRequestStore();
    const req = submitRequest(bill(10_000_000n));
    store.put(req);
    expect(store.get("req-1")).toEqual(req);
    expect(parseRequests(serializeRequests(store.list()))).toEqual([req]);
  });
});
