import { deserializeAddress, type Asset } from "@meshsdk/core";

// P1c invoices (receivables) + CSV import/export.
//
// An invoice is an off-chain document against a client, settled by a
// Deposit into the team's smart wallet carrying metadata that names the
// invoice. Settlement is observed, not asserted: `reconcileDeposits`
// matches deposit observations (extracted from chain txs) to invoices by
// metadata invoice id and only then advances paid amounts/status. A
// manual mark-paid exists (like the reference product) but is recorded
// with settlementSource "manual" — it never fabricates a deposit match.
//
// Payment instructions must route through Deposit: a plain payment to a
// wallet script address creates an NFT-less UTxO there that no transition
// can spend (funds bricked). `assertNotWalletScriptAddress` is the guard
// builders/UI call before rendering any payment address.

export type InvoiceStatus =
  | "draft"
  | "sent"
  | "partially_paid"
  | "paid"
  | "void"
  | "credited";

export interface InvoiceClient {
  id: string;
  label: string;
  email?: string;
  /** Client's own address (for refunds/contact) — NOT where they pay. */
  address?: string;
}

export interface Invoice {
  id: string;
  teamId: string;
  /** Sub-wallet label the payment must be deposited into, e.g. "operating". */
  walletLabel: string;
  number: string;
  client: InvoiceClient;
  amount: Asset[];
  /** Cumulative observed (or manual) payments, per asset unit. */
  paidAmount: Asset[];
  status: InvoiceStatus;
  settlementSource?: "deposit" | "manual";
  /** Tx hashes that settled (partly) this invoice. */
  settlementTxHashes: string[];
  dueAt?: number;
  memo?: string;
  /** SHA-256 hex of the canonical invoice document, once issued. */
  docHash?: string;
  createdAt: number;
}

export interface CreateInvoiceInput {
  id: string;
  teamId: string;
  walletLabel: string;
  number: string;
  client: InvoiceClient;
  amount: Asset[];
  dueAt?: number;
  memo?: string;
  at: number;
}

export function createInvoice(input: CreateInvoiceInput): Invoice {
  if (input.amount.length === 0) {
    throw new Error(`invoice ${input.id}: amount must not be empty`);
  }
  for (const a of input.amount) {
    if (BigInt(a.quantity) <= 0n) {
      throw new Error(`invoice ${input.id}: amount quantity must be positive (${a.unit})`);
    }
  }
  if (input.client.address !== undefined) {
    try {
      deserializeAddress(input.client.address);
    } catch {
      throw new Error(`invoice ${input.id}: client address is not valid bech32`);
    }
  }
  return {
    id: input.id,
    teamId: input.teamId,
    walletLabel: input.walletLabel,
    number: input.number,
    client: input.client,
    amount: input.amount,
    paidAmount: [],
    status: "draft",
    settlementTxHashes: [],
    dueAt: input.dueAt,
    memo: input.memo,
    createdAt: input.at,
  };
}

/** Canonical document string hashed into docHash at issue time. */
export function canonicalInvoiceDocument(invoice: Invoice): string {
  return JSON.stringify({
    id: invoice.id,
    teamId: invoice.teamId,
    walletLabel: invoice.walletLabel,
    number: invoice.number,
    client: { id: invoice.client.id, label: invoice.client.label, email: invoice.client.email ?? null },
    amount: [...invoice.amount].sort((x, y) => x.unit.localeCompare(y.unit)),
    dueAt: invoice.dueAt ?? null,
    memo: invoice.memo ?? null,
  });
}

/** SHA-256 (hex) of a UTF-8 string via WebCrypto (browser + Node >= 19). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** draft → sent; stamps docHash over the canonical document. */
export async function issueInvoice(invoice: Invoice): Promise<Invoice> {
  if (invoice.status !== "draft") {
    throw new Error(`invoice ${invoice.id}: cannot issue from ${invoice.status}`);
  }
  const docHash = await sha256Hex(canonicalInvoiceDocument(invoice));
  return { ...invoice, status: "sent", docHash };
}

export function voidInvoice(invoice: Invoice): Invoice {
  if (invoice.status === "paid" || invoice.status === "credited") {
    throw new Error(`invoice ${invoice.id}: ${invoice.status} invoices cannot be voided (issue a credit note)`);
  }
  if (invoice.status === "void") {
    throw new Error(`invoice ${invoice.id}: already void`);
  }
  return { ...invoice, status: "void" };
}

/** Issue a credit note against a sent/partially-paid/paid invoice. */
export function creditInvoice(invoice: Invoice, reason?: string): Invoice {
  if (invoice.status !== "sent" && invoice.status !== "partially_paid" && invoice.status !== "paid") {
    throw new Error(`invoice ${invoice.id}: cannot credit from ${invoice.status}`);
  }
  return {
    ...invoice,
    status: "credited",
    memo: reason ? `${invoice.memo ?? ""} [credit: ${reason}]`.trim() : invoice.memo,
  };
}

// ---------------------------------------------------------- settlement

/** App-specific transaction metadata label for cuefinance anchors. */
export const CUEFINANCE_METADATA_LABEL = 61234;

/** Metadata value naming the invoice a deposit settles. */
export function invoiceDepositMetadata(invoice: Pick<Invoice, "id" | "teamId" | "walletLabel">) {
  return {
    cuefinance: {
      kind: "invoice-deposit",
      invoiceId: invoice.id,
      teamId: invoice.teamId,
      walletLabel: invoice.walletLabel,
    },
  };
}

/** A deposit observed on-chain (extracted by the indexer/CLI from a tx). */
export interface DepositObservation {
  txHash: string;
  /** Invoice id from tx metadata, when present and well-formed. */
  invoiceId?: string;
  teamId?: string;
  walletLabel?: string;
  amount: Asset[];
  at: number;
}

function addAssets(a: Asset[], b: Asset[]): Asset[] {
  const sums = new Map<string, bigint>();
  for (const x of [...a, ...b]) sums.set(x.unit, (sums.get(x.unit) ?? 0n) + BigInt(x.quantity));
  return [...sums.entries()].map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }));
}

function isFullyPaid(invoice: Invoice, paid: Asset[]): boolean {
  const paidMap = new Map(paid.map((a) => [a.unit, BigInt(a.quantity)]));
  return invoice.amount.every((a) => (paidMap.get(a.unit) ?? 0n) >= BigInt(a.quantity));
}

/**
 * Apply one deposit observation to one invoice. Returns the updated
 * invoice, or null when the observation does not settle this invoice
 * (different id, void/credited, already fully paid by deposits).
 * Partial deposits accumulate; status becomes partially_paid, then paid
 * when every asset unit is covered.
 */
export function applyDeposit(
  invoice: Invoice,
  observation: DepositObservation,
): Invoice | null {
  if (observation.invoiceId !== invoice.id) return null;
  if (invoice.status === "void" || invoice.status === "credited" || invoice.status === "draft") return null;
  if (invoice.status === "paid" && invoice.settlementSource === "deposit") return null;
  const paidAmount = addAssets(invoice.paidAmount, observation.amount);
  const paid = isFullyPaid(invoice, paidAmount);
  return {
    ...invoice,
    paidAmount,
    status: paid ? "paid" : "partially_paid",
    settlementSource: "deposit",
    settlementTxHashes: [...invoice.settlementTxHashes, observation.txHash],
  };
}

/**
 * Reconcile a batch of observed deposits against invoices. Returns the
 * updated invoices (same order) and the observations that matched no
 * invoice (missing/unknown id, wrong state) for operator review.
 * Idempotent per txHash: re-applying the same observation list skips
 * txs already recorded on an invoice.
 */
export function reconcileDeposits(
  invoices: Invoice[],
  observations: DepositObservation[],
): { invoices: Invoice[]; unmatched: DepositObservation[] } {
  const unmatched: DepositObservation[] = [];
  let current = invoices;
  for (const obs of observations) {
    let matched = false;
    const next: Invoice[] = [];
    for (const inv of current) {
      if (inv.settlementTxHashes.includes(obs.txHash)) {
        matched = true;
        next.push(inv);
        continue;
      }
      const applied = applyDeposit(inv, obs);
      if (applied) matched = true;
      next.push(applied ?? inv);
    }
    current = next;
    if (!matched) unmatched.push(obs);
  }
  return { invoices: current, unmatched };
}

/** Manual mark-paid (reference-product parity); recorded as manual, never as a deposit match. */
export function markAsPaidManually(
  invoice: Invoice,
  input: { byKeyHash: string; txHash?: string; at: number },
): Invoice {
  if (invoice.status === "void" || invoice.status === "credited") {
    throw new Error(`invoice ${invoice.id}: cannot mark ${invoice.status} invoice paid`);
  }
  return {
    ...invoice,
    paidAmount: invoice.amount,
    status: "paid",
    settlementSource: "manual",
    settlementTxHashes: input.txHash
      ? [...invoice.settlementTxHashes, input.txHash]
      : invoice.settlementTxHashes,
  };
}

/**
 * Guard: a payment instruction must never direct funds to a team wallet
 * script address as a plain payment (that bricks them — §3 of the spec).
 * Throws when `address` equals any known wallet script address.
 */
export function assertNotWalletScriptAddress(
  address: string,
  walletScriptAddresses: Iterable<string>,
  context = "payment address",
): void {
  for (const walletAddress of walletScriptAddresses) {
    if (address === walletAddress) {
      throw new Error(
        `${context} is a team wallet script address (${address}): a plain payment there ` +
          `creates an NFT-less UTxO no transition can spend (funds bricked). ` +
          `Route the payment through a wallet Deposit instead.`,
      );
    }
  }
}

// ------------------------------------------------------------------- CSV

function csvEscape(field: string): string {
  return /[",\n]/.test(field) ? `"${field.replace(/"/g, '""')}"` : field;
}

/** Generic CSV writer (RFC 4180 quoting). */
export function toCsv(rows: Record<string, string>[], headers: string[]): string {
  const lines = [
    headers.join(","),
    ...rows.map((r) => headers.map((h) => csvEscape(r[h] ?? "")).join(",")),
  ];
  return `${lines.join("\n")}\n`;
}

/** Generic CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      pushField();
    } else if (ch === "\n") {
      pushRow();
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) pushRow();
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ""));
  if (nonEmpty.length === 0) return [];
  const headers = nonEmpty[0]!;
  return nonEmpty.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = r[i] ?? ""; });
    return obj;
  });
}

/** Max data rows per CSV import (reference-product parity). */
export const MAX_CSV_ROWS = 200;

export const INVOICE_CSV_HEADERS = [
  "id", "number", "team_id", "wallet_label", "client_id", "client_label",
  "client_email", "status", "unit", "quantity", "due_at", "tx_hash",
] as const;

export function invoicesToCsv(invoices: Invoice[]): string {
  const rows: Record<string, string>[] = [];
  for (const inv of invoices) {
    for (const a of inv.amount) {
      rows.push({
        id: inv.id,
        number: inv.number,
        team_id: inv.teamId,
        wallet_label: inv.walletLabel,
        client_id: inv.client.id,
        client_label: inv.client.label,
        client_email: inv.client.email ?? "",
        status: inv.status,
        unit: a.unit,
        quantity: a.quantity,
        due_at: inv.dueAt?.toString() ?? "",
        tx_hash: inv.settlementTxHashes.join(";"),
      });
    }
  }
  return toCsv(rows, [...INVOICE_CSV_HEADERS]);
}

/** Parse invoices CSV (one row per asset entry; rows group by id). */
export function parseInvoicesCsv(text: string): Invoice[] {
  const rows = parseCsv(text);
  if (rows.length > MAX_CSV_ROWS) {
    throw new Error(`CSV has ${rows.length} rows, max ${MAX_CSV_ROWS} per import — split the file`);
  }
  const byId = new Map<string, Invoice>();
  for (const r of rows) {
    const id = r["id"] ?? "";
    if (!id) throw new Error("CSV row missing id");
    let inv = byId.get(id);
    if (!inv) {
      inv = {
        id,
        teamId: r["team_id"] ?? "",
        walletLabel: r["wallet_label"] ?? "",
        number: r["number"] ?? "",
        client: {
          id: r["client_id"] ?? "",
          label: r["client_label"] ?? "",
          email: r["client_email"] || undefined,
        },
        amount: [],
        paidAmount: [],
        status: (r["status"] as InvoiceStatus) || "draft",
        settlementTxHashes: [],
        dueAt: r["due_at"] ? Number(r["due_at"]) : undefined,
        createdAt: 0,
      };
      byId.set(id, inv);
    }
    inv.amount.push({ unit: r["unit"] ?? "lovelace", quantity: r["quantity"] ?? "0" });
    if (r["tx_hash"]) {
      inv.settlementTxHashes = r["tx_hash"].split(";").filter(Boolean);
    }
  }
  return [...byId.values()];
}

export const PAYROLL_CSV_HEADERS = [
  "employee_id", "label", "address", "unit", "quantity", "memo",
] as const;

export function payrollLinesToCsv(
  lines: { employeeId: string; label: string; address: string; amount: Asset[]; memo?: string }[],
): string {
  const rows: Record<string, string>[] = [];
  for (const l of lines) {
    for (const a of l.amount) {
      rows.push({
        employee_id: l.employeeId,
        label: l.label,
        address: l.address,
        unit: a.unit,
        quantity: a.quantity,
        memo: l.memo ?? "",
      });
    }
  }
  return toCsv(rows, [...PAYROLL_CSV_HEADERS]);
}

/** Parse payroll CSV into lines (grouped by employee_id). */
export function parsePayrollCsv(
  text: string,
): { employeeId: string; label: string; address: string; amount: Asset[]; memo?: string }[] {
  const rows = parseCsv(text);
  if (rows.length > MAX_CSV_ROWS) {
    throw new Error(`CSV has ${rows.length} rows, max ${MAX_CSV_ROWS} per import — split the file`);
  }
  const byId = new Map<string, { employeeId: string; label: string; address: string; amount: Asset[]; memo?: string }>();
  for (const r of rows) {
    const employeeId = r["employee_id"] ?? "";
    if (!employeeId) throw new Error("CSV row missing employee_id");
    let line = byId.get(employeeId);
    if (!line) {
      line = {
        employeeId,
        label: r["label"] ?? "",
        address: r["address"] ?? "",
        amount: [],
        memo: r["memo"] || undefined,
      };
      byId.set(employeeId, line);
    }
    line.amount.push({ unit: r["unit"] ?? "lovelace", quantity: r["quantity"] ?? "0" });
  }
  return [...byId.values()];
}
