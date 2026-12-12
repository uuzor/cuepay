import { deserializeAddress, type Asset } from "@meshsdk/core";

import type { TeamPayout } from "./team-wallet.js";

// P1b app-layer domain: payment requests, approval policy, batch selection.
//
// This is the Money Finance workflow above the wallet: a bill/direct
// payment/expense/payroll line becomes a PaymentRequest, travels
// draft → submitted → approved (policy quorum of distinct, eligible
// approvers, maker ≠ checker) → queued → executed (exactly once, by
// batch tx hash). On-chain enforcement stays in the wallet floor +
// delegated spenders (P1a); this layer decides WHAT may be built into a
// batch and guarantees re-running selection never pays a line twice.
// Framework-agnostic and JSON-serializable (amounts are Mesh Assets with
// string quantities — no bigint in stored records).

export type Role = "admin" | "finance-manager" | "approver" | "accountant" | "employee";

export type RequestKind = "bill" | "direct" | "expense" | "payroll_line";

export type RequestStatus =
  | "draft"
  | "submitted"
  | "approved"
  | "queued"
  | "executed"
  | "rejected"
  | "void";

export interface Approval {
  approverKeyHash: string;
  role: Role;
  at: number;
  decision: "approve" | "reject";
  reason?: string;
}

export interface Counterparty {
  id: string;
  label: string;
  /** Full bech32 payout address (validated at creation). */
  address: string;
}

export interface PaymentRequest {
  id: string;
  teamId: string;
  /** Sub-wallet label the payment draws from, e.g. "payroll". */
  walletLabel: string;
  kind: RequestKind;
  counterparty: Counterparty;
  /** Payroll lines only: employee identity for dedupe within a run. */
  employeeId?: string;
  payrollRunId?: string;
  amount: Asset[];
  tag?: string;
  memo?: string;
  status: RequestStatus;
  /** Member key hash that created/submitted the request (the maker). */
  requestedBy: string;
  createdAt: number;
  approvals: Approval[];
  batchId?: string;
  executedTxHash?: string;
  rejectionReason?: string;
}

/** Total lovelace of an asset list (0 if none). */
export function lovelaceOf(amount: Asset[]): bigint {
  return amount
    .filter((a) => a.unit === "lovelace")
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

// ------------------------------------------------------------------ policy

export interface ApprovalTier {
  /** Applies when lovelace amount >= this. */
  minLovelace: bigint;
  approvals: number;
}

export interface ApprovalPolicy {
  /** Approvals required by default. */
  defaultApprovals: number;
  /** Amount tiers: the highest matching tier's count wins (max with base). */
  tiers?: ApprovalTier[];
  /** Per-kind required approvals (overrides default, before tiers). */
  byKind?: Partial<Record<RequestKind, number>>;
  /** Per-tag (department) required approvals (overrides kind/default). */
  byTag?: Record<string, number>;
}

const APPROVER_ROLES: ReadonlySet<Role> = new Set([
  "admin",
  "finance-manager",
  "approver",
]);

export function canApprove(role: Role): boolean {
  return APPROVER_ROLES.has(role);
}

/** Approvals required for this request under the policy. */
export function requiredApprovals(
  policy: ApprovalPolicy,
  request: Pick<PaymentRequest, "kind" | "tag" | "amount">,
): number {
  let required =
    (request.tag !== undefined ? policy.byTag?.[request.tag] : undefined) ??
    policy.byKind?.[request.kind] ??
    policy.defaultApprovals;
  const amount = lovelaceOf(request.amount);
  for (const tier of policy.tiers ?? []) {
    if (amount >= tier.minLovelace) required = Math.max(required, tier.approvals);
  }
  return required;
}

/** Distinct eligible approvers recorded so far (approvals only). */
export function approvalCount(request: PaymentRequest): number {
  return new Set(
    request.approvals.filter((a) => a.decision === "approve").map((a) => a.approverKeyHash),
  ).size;
}

export function isApproved(
  request: PaymentRequest,
  policy: ApprovalPolicy,
): boolean {
  return (
    (request.status === "approved" || request.status === "queued") &&
    approvalCount(request) >= requiredApprovals(policy, request)
  );
}

// --------------------------------------------------------------- lifecycle

export interface CreateRequestInput {
  id: string;
  teamId: string;
  walletLabel: string;
  kind: RequestKind;
  counterparty: Counterparty;
  employeeId?: string;
  payrollRunId?: string;
  amount: Asset[];
  tag?: string;
  memo?: string;
  requestedBy: string;
  at: number;
}

export function createPaymentRequest(input: CreateRequestInput): PaymentRequest {
  if (input.amount.length === 0) {
    throw new Error(`request ${input.id}: amount must not be empty`);
  }
  for (const a of input.amount) {
    if (BigInt(a.quantity) <= 0n) {
      throw new Error(`request ${input.id}: amount quantity must be positive (${a.unit})`);
    }
  }
  try {
    deserializeAddress(input.counterparty.address);
  } catch {
    throw new Error(
      `request ${input.id}: counterparty address is not a valid bech32 address: ${input.counterparty.address}`,
    );
  }
  if (input.kind === "payroll_line" && (!input.employeeId || !input.payrollRunId)) {
    throw new Error(`request ${input.id}: payroll lines need employeeId and payrollRunId`);
  }
  return {
    id: input.id,
    teamId: input.teamId,
    walletLabel: input.walletLabel,
    kind: input.kind,
    counterparty: input.counterparty,
    employeeId: input.employeeId,
    payrollRunId: input.payrollRunId,
    amount: input.amount,
    tag: input.tag,
    memo: input.memo,
    status: "draft",
    requestedBy: input.requestedBy,
    createdAt: input.at,
    approvals: [],
  };
}

export function submitRequest(request: PaymentRequest): PaymentRequest {
  if (request.status !== "draft") {
    throw new Error(`request ${request.id}: cannot submit from ${request.status}`);
  }
  return { ...request, status: "submitted" };
}

/**
 * Record an approver's decision. Maker ≠ checker is enforced: the
 * requester cannot approve (or reject) their own request. When the
 * distinct eligible approvals reach the policy requirement the request
 * becomes `approved`; a single reject vetoes it to `rejected`.
 */
export function recordDecision(
  request: PaymentRequest,
  policy: ApprovalPolicy,
  decision: Approval,
): PaymentRequest {
  if (request.status !== "submitted") {
    throw new Error(`request ${request.id}: cannot decide from ${request.status}`);
  }
  if (!canApprove(decision.role)) {
    throw new Error(
      `request ${request.id}: role ${decision.role} cannot approve/reject (eligible: admin, finance-manager, approver)`,
    );
  }
  if (decision.approverKeyHash === request.requestedBy) {
    throw new Error(
      `request ${request.id}: maker-checker violation — requester ${decision.approverKeyHash} cannot decide on their own request`,
    );
  }
  if (
    request.approvals.some((a) => a.approverKeyHash === decision.approverKeyHash)
  ) {
    throw new Error(
      `request ${request.id}: ${decision.approverKeyHash} already decided`,
    );
  }
  const approvals = [...request.approvals, decision];
  if (decision.decision === "reject") {
    return {
      ...request,
      approvals,
      status: "rejected",
      rejectionReason: decision.reason ?? "rejected",
    };
  }
  const updated = { ...request, approvals };
  return approvalCount(updated) >= requiredApprovals(policy, updated)
    ? { ...updated, status: "approved" }
    : updated;
}

/** Void a not-yet-executed request (maker, or an admin). */
export function voidRequest(
  request: PaymentRequest,
  byKeyHash: string,
  role: Role,
): PaymentRequest {
  if (request.status === "executed") {
    throw new Error(`request ${request.id}: executed requests cannot be voided (use a compensating request)`);
  }
  if (request.status === "void") {
    throw new Error(`request ${request.id}: already void`);
  }
  if (byKeyHash !== request.requestedBy && role !== "admin") {
    throw new Error(`request ${request.id}: only the requester or an admin can void`);
  }
  return { ...request, status: "void" };
}

// ------------------------------------------------------------ batching

export interface BatchItem {
  requestId: string;
  payout: TeamPayout;
  request: PaymentRequest;
}

export interface SkippedRequest {
  requestId: string;
  reason: string;
}

export interface BatchSelection {
  items: BatchItem[];
  skipped: SkippedRequest[];
}

export interface SelectBatchOptions {
  teamId?: string;
  walletLabel?: string;
  kind?: RequestKind;
  payrollRunId?: string;
}

/**
 * Select approved, not-yet-executed requests for one batch. Idempotent:
 * executed/queued requests are skipped, and duplicate payroll lines
 * (same run + employee) keep only the first — re-running selection after
 * execution therefore yields no items for settled lines.
 */
export function selectBatchItems(
  requests: PaymentRequest[],
  policy: ApprovalPolicy,
  opts: SelectBatchOptions = {},
): BatchSelection {
  const items: BatchItem[] = [];
  const skipped: SkippedRequest[] = [];
  const seenPayrollLines = new Set<string>();
  for (const request of requests) {
    const skip = (reason: string) =>
      skipped.push({ requestId: request.id, reason });
    if (opts.teamId && request.teamId !== opts.teamId) { skip("other-team"); continue; }
    if (opts.walletLabel && request.walletLabel !== opts.walletLabel) { skip("other-wallet"); continue; }
    if (opts.kind && request.kind !== opts.kind) { skip("other-kind"); continue; }
    if (opts.payrollRunId && request.payrollRunId !== opts.payrollRunId) { skip("other-run"); continue; }
    if (request.executedTxHash) { skip("already-executed"); continue; }
    if (request.status === "queued") { skip("already-queued"); continue; }
    if (request.status !== "approved" || !isApproved(request, policy)) {
      skip(`not-approved (${request.status})`);
      continue;
    }
    if (request.kind === "payroll_line") {
      const key = `${request.payrollRunId ?? ""}:${request.employeeId ?? ""}`;
      if (seenPayrollLines.has(key)) { skip("duplicate-payroll-line"); continue; }
      seenPayrollLines.add(key);
    }
    items.push({
      requestId: request.id,
      payout: { address: request.counterparty.address, amount: request.amount },
      request,
    });
  }
  return { items, skipped };
}

/** Split a batch into chunks of at most `chunkSize` payouts (tx-size bound). */
export function chunkBatchItems(items: BatchItem[], chunkSize = 20): BatchItem[][] {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1) {
    throw new Error(`chunkSize must be a positive integer, got ${chunkSize}`);
  }
  const chunks: BatchItem[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/** Mark selected requests as queued in a batch (approved → queued). */
export function markQueued(
  requests: PaymentRequest[],
  items: BatchItem[],
  batchId: string,
): PaymentRequest[] {
  const ids = new Set(items.map((i) => i.requestId));
  return requests.map((r) =>
    ids.has(r.id) ? { ...r, status: "queued" as const, batchId } : r,
  );
}

/**
 * Mark queued requests executed by a confirmed batch tx. Refuses to
 * re-execute a request already settled under a different tx — combined
 * with selection skipping executed lines, a line can never pay twice.
 */
export function markExecuted(
  requests: PaymentRequest[],
  batchId: string,
  txHash: string,
): PaymentRequest[] {
  return requests.map((r) => {
    if (r.batchId !== batchId) return r;
    if (r.status === "executed") {
      if (r.executedTxHash === txHash) return r; // idempotent re-mark
      throw new Error(
        `request ${r.id}: already executed by ${r.executedTxHash}, cannot re-execute under ${txHash}`,
      );
    }
    if (r.status !== "queued") {
      throw new Error(`request ${r.id}: cannot execute from ${r.status} (expected queued)`);
    }
    return { ...r, status: "executed" as const, executedTxHash: txHash };
  });
}

// -------------------------------------------------------------- payroll

export interface PayrollLineInput {
  employeeId: string;
  label: string;
  address: string;
  amount: Asset[];
  memo?: string;
}

/** Draft payroll-line requests for one run (submit + approve to queue). */
export function createPayrollRunRequests(input: {
  runId: string;
  teamId: string;
  walletLabel: string;
  requestedBy: string;
  at: number;
  lines: PayrollLineInput[];
}): PaymentRequest[] {
  return input.lines.map((line, i) =>
    createPaymentRequest({
      id: `${input.runId}:${line.employeeId}:${i}`,
      teamId: input.teamId,
      walletLabel: input.walletLabel,
      kind: "payroll_line",
      counterparty: { id: line.employeeId, label: line.label, address: line.address },
      employeeId: line.employeeId,
      payrollRunId: input.runId,
      amount: line.amount,
      memo: line.memo,
      requestedBy: input.requestedBy,
      at: input.at,
    }),
  );
}

// ---------------------------------------------------------------- store

export interface PaymentRequestStore {
  put(request: PaymentRequest): void;
  get(id: string): PaymentRequest | undefined;
  list(): PaymentRequest[];
}

/** In-memory store (tests, CLI, local dev). Hosts swap in a real DB. */
export class InMemoryPaymentRequestStore implements PaymentRequestStore {
  private readonly byId = new Map<string, PaymentRequest>();
  put(request: PaymentRequest): void {
    this.byId.set(request.id, request);
  }
  get(id: string): PaymentRequest | undefined {
    return this.byId.get(id);
  }
  list(): PaymentRequest[] {
    return [...this.byId.values()];
  }
}

/** Serialize requests for JSON persistence (amounts are already JSON-safe). */
export function serializeRequests(requests: PaymentRequest[]): string {
  return JSON.stringify(requests, null, 2);
}

export function parseRequests(json: string): PaymentRequest[] {
  const parsed = JSON.parse(json) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("payment requests JSON must be an array");
  }
  return parsed as PaymentRequest[];
}
