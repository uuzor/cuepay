// Payment requests on Firestore (teams/{walletHash}/requests/{id}).
// Domain logic (create/submit/decide/void/select/execute transitions) comes
// verbatim from cuefinance-off-chain payment-requests.ts; this layer only
// persists + subscribes. DB status is workflow truth (Level 3, plan §2.5):
// execution still requires on-chain quorum signatures in the ceremony, and
// executed state is reconciled from chain txHash/period datum on read.

"use client";

import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  where,
  type Unsubscribe,
} from "firebase/firestore";
import {
  createPaymentRequest,
  recordDecision,
  submitRequest,
  voidRequest,
  isApproved,
  type Approval,
  type ApprovalPolicy,
  type PaymentRequest,
} from "cuefinance-off-chain";

import { clientDb, firebaseConfigured } from "./firebase";
import { fetchTeamMemberKeyHashes } from "./teams-store";
import type { RegistryEntry } from "./deployments-store";

export type Role = Approval["role"];

export interface HistoryEvent {
  at: number;
  by: string;
  event: string;
  detail?: string;
}

export type StoredRequest = PaymentRequest & {
  memberKeyHashes: string[];
  history: HistoryEvent[];
};

export function teamPolicy(entry: RegistryEntry): ApprovalPolicy {
  const stored = entry.approvalPolicy ?? { defaultApprovals: 1 };
  // Tiers persist as strings (Firestore/JSON cannot hold BigInt); convert
  // back at this single funnel so all consumers see bigint domain values.
  return {
    ...stored,
    tiers: stored.tiers?.map((t) => ({
      ...t,
      minLovelace: BigInt(String(t.minLovelace)),
    })),
  };
}

export function memberRoleOf(entry: RegistryEntry, keyHash: string): Role {
  const m = entry.members.find((x) => x.keyHash === keyHash);
  return (m?.role as Role | undefined) ?? "employee";
}

export function walletLabelOf(entry: RegistryEntry): string {
  return entry.template === "payroll" ? "payroll" : "operating";
}

export function memberKeyHashesOf(entry: RegistryEntry): string[] {
  return entry.members
    .map((m) => m.keyHash)
    .filter((h): h is string => typeof h === "string" && h.length > 0);
}

function requestsCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "requests");
}

function toDomain(stored: StoredRequest): PaymentRequest {
  const { memberKeyHashes: _m, history: _h, ...rest } = stored;
  return rest as PaymentRequest;
}

function requireConfigured() {
  if (!firebaseConfigured()) throw new Error("Firebase is not configured");
}

export async function createRequestDoc(
  entry: RegistryEntry,
  input: {
    kind: PaymentRequest["kind"];
    counterparty: PaymentRequest["counterparty"];
    amount: PaymentRequest["amount"];
    tag?: string;
    memo?: string;
    employeeId?: string;
    payrollRunId?: string;
  },
  makerKeyHash: string,
): Promise<StoredRequest> {
  requireConfigured();
  const now = Date.now();
  const domain = createPaymentRequest({
    id: crypto.randomUUID(),
    teamId: entry.walletHash,
    walletLabel: walletLabelOf(entry),
    requestedBy: makerKeyHash,
    at: now,
    ...input,
  });
  const stored: StoredRequest = {
    ...domain,
    memberKeyHashes: await fetchTeamMemberKeyHashes(entry.walletHash, memberKeyHashesOf(entry)),
    history: [{ at: now, by: makerKeyHash, event: "created" }],
  };
  await setDoc(doc(requestsCol(entry.walletHash), domain.id), stored);
  return stored;
}

async function transitionRequest(
  teamId: string,
  id: string,
  by: string,
  fn: (r: PaymentRequest) => { req: PaymentRequest; event: string; detail?: string },
): Promise<StoredRequest> {
  requireConfigured();
  const ref = doc(requestsCol(teamId), id);
  let out: StoredRequest | undefined;
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("request not found");
    const cur = snap.data() as StoredRequest;
    const { req, event, detail } = fn(toDomain(cur));
    out = {
      ...req,
      memberKeyHashes: cur.memberKeyHashes,
      history: [...cur.history, { at: Date.now(), by, event, detail }],
    };
    tx.set(ref, out);
  });
  return out!;
}

export async function submitRequestDoc(
  entry: RegistryEntry,
  id: string,
  by: string,
): Promise<StoredRequest> {
  return transitionRequest(entry.walletHash, id, by, (r) => ({
    req: submitRequest(r),
    event: "submitted",
  }));
}

export async function voidRequestDoc(
  entry: RegistryEntry,
  id: string,
  by: string,
): Promise<StoredRequest> {
  return transitionRequest(entry.walletHash, id, by, (r) => ({
    req: voidRequest(r, by, memberRoleOf(entry, by)),
    event: "voided",
  }));
}

export async function decideRequestDoc(
  entry: RegistryEntry,
  id: string,
  decision: Approval,
): Promise<StoredRequest> {
  return transitionRequest(entry.walletHash, id, decision.approverKeyHash, (r) => {
    const req = recordDecision(r, teamPolicy(entry), decision);
    return {
      req,
      event: req.status === "approved" ? "approved" : req.status,
      detail: decision.reason,
    };
  });
}

/**
 * Atomically claim approved requests for a batch (exactly-once claim,
 * Level-3 coordination lock — the on-chain single-UTxO + period datum is
 * the ultimate no-double-spend guarantee, plan §5 T4).
 */
export async function claimRequestsForBatch(
  entry: RegistryEntry,
  ids: string[],
  batchId: string,
  by: string,
): Promise<PaymentRequest[] | null> {
  requireConfigured();
  const policy = teamPolicy(entry);
  const col = requestsCol(entry.walletHash);
  let claimed: PaymentRequest[] = [];
  try {
    await runTransaction(clientDb(), async (tx) => {
      const snaps = await Promise.all(ids.map((id) => tx.get(doc(col, id))));
      const updates: StoredRequest[] = [];
      claimed = [];
      for (let i = 0; i < ids.length; i++) {
        const snap = snaps[i]!;
        if (!snap.exists()) throw new Error(`request ${ids[i]} not found`);
        const cur = snap.data() as StoredRequest;
        const domain = toDomain(cur);
        if (domain.status !== "approved" || !isApproved(domain, policy)) {
          throw new Error(`request ${ids[i]} is not approved (status ${domain.status})`);
        }
        claimed.push(domain);
        updates.push({
          ...domain,
          status: "queued",
          batchId,
          memberKeyHashes: cur.memberKeyHashes,
          history: [...cur.history, { at: Date.now(), by, event: "queued", detail: batchId }],
        });
      }
      for (const u of updates) tx.set(doc(col, u.id), u);
    });
    return claimed;
  } catch (e) {
    console.warn("[requests-store] batch claim failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Release a batch claim back to approved (build/ceremony failure recovery). */
export async function unqueueRequestsForBatch(
  teamId: string,
  ids: string[],
  batchId: string,
  by: string,
): Promise<void> {
  requireConfigured();
  const col = requestsCol(teamId);
  await runTransaction(clientDb(), async (tx) => {
    const snaps = await Promise.all(ids.map((id) => tx.get(doc(col, id))));
    for (let i = 0; i < ids.length; i++) {
      const snap = snaps[i]!;
      if (!snap.exists()) continue;
      const cur = snap.data() as StoredRequest;
      if (cur.status !== "queued" || cur.batchId !== batchId) continue;
      tx.set(doc(col, ids[i]!), {
        ...cur,
        status: "approved",
        batchId: undefined,
        history: [...cur.history, { at: Date.now(), by, event: "unqueued", detail: batchId }],
      });
    }
  });
}

export async function markRequestsExecuted(
  teamId: string,
  ids: string[],
  batchId: string,
  txHash: string,
  by: string,
): Promise<void> {
  requireConfigured();
  const col = requestsCol(teamId);
  await runTransaction(clientDb(), async (tx) => {
    const snaps = await Promise.all(ids.map((id) => tx.get(doc(col, id))));
    for (let i = 0; i < ids.length; i++) {
      const snap = snaps[i]!;
      if (!snap.exists()) continue;
      const cur = snap.data() as StoredRequest;
      if (cur.status === "executed") {
        if (cur.executedTxHash === txHash) continue; // idempotent re-mark
        throw new Error(`request ${ids[i]} already executed under a different tx`);
      }
      if (cur.status !== "queued" || cur.batchId !== batchId) {
        throw new Error(
          `request ${ids[i]} is not queued under batch ${batchId} (status ${cur.status})`,
        );
      }
      tx.set(doc(col, ids[i]!), {
        ...cur,
        status: "executed",
        executedTxHash: txHash,
        history: [...cur.history, { at: Date.now(), by, event: "executed", detail: txHash }],
      });
    }
  });
}

export async function loadRequest(
  teamId: string,
  id: string,
): Promise<StoredRequest | null> {
  requireConfigured();
  const snap = await getDoc(doc(requestsCol(teamId), id));
  return snap.exists() ? (snap.data() as StoredRequest) : null;
}

export function subscribeRequests(
  teamId: string,
  keyHash: string,
  cb: (reqs: StoredRequest[]) => void,
  onError?: (message: string) => void,
): Unsubscribe {
  requireConfigured();
  const q = query(requestsCol(teamId), where("memberKeyHashes", "array-contains", keyHash));
  return onSnapshot(
    q,
    (snap) =>
      cb(
        snap.docs
          .map((d) => d.data() as StoredRequest)
          .sort((a, b) => b.createdAt - a.createdAt),
      ),
    (e) => {
      console.warn("[requests-store] subscription error:", e.message);
      onError?.(e.message);
    },
  );
}

export function subscribeRequest(
  teamId: string,
  id: string,
  cb: (req: StoredRequest | null) => void,
  onError?: (message: string) => void,
): Unsubscribe {
  requireConfigured();
  return onSnapshot(
    doc(requestsCol(teamId), id),
    (snap) => cb(snap.exists() ? (snap.data() as StoredRequest) : null),
    (e) => onError?.(e.message),
  );
}

export { toDomain as requestToDomain };
export { requiredApprovals, canApprove } from "cuefinance-off-chain";
