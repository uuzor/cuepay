// Batch execution docs (teams/{walletHash}/batches/{batchId}).
// Creation is atomic: one Firestore transaction verifies every selected
// request is approved under policy, flips them to queued, AND writes the
// batch doc with frozen per-chunk payouts — no crash window can strand
// queued requests without a batch (F3 review F-2/F-8). Chunks execute
// sequentially via ceremonies; chunk N+1 builds only after N confirms.

"use client";

import {
  collection,
  doc,
  onSnapshot,
  query,
  runTransaction,
  setDoc,
  where,
  type Unsubscribe,
} from "firebase/firestore";
import {
  chunkBatchItems,
  isApproved,
  lovelaceOf,
  payrollWalletPolicy,
  periodBucket,
  selectBatchItems,
  WEEK_MS,
  type BatchItem,
  type PaymentRequest,
  type SkippedRequest,
} from "cuefinance-off-chain";

import { clientDb, firebaseConfigured } from "./firebase";
import type { RegistryEntry } from "./deployments-store";
import { decodeWalletDatum, periodStateOf } from "./onchain-reads";
import {
  memberKeyHashesOf,
  requestToDomain as toDomain,
  teamPolicy,
  type StoredRequest,
} from "./requests-store";
import { chainNowMs, fetchWalletUtxo, PAYROLL_WEEKLY_CAP_LOVELACE } from "./spend-execute";
import type { ChainProvider } from "./wizard-execute";

export interface BatchChunkPayout {
  address: string;
  amount: PaymentRequest["amount"];
}

export interface BatchChunk {
  index: number;
  requestIds: string[];
  /** Frozen at claim time from the approved records — execution builds from this snapshot. */
  payouts: BatchChunkPayout[];
  ceremonyId?: string;
  txHash?: string;
  status: "pending" | "signing" | "submitted";
}

export interface BatchDoc {
  id: string;
  payoutsHash?: string;
  teamId: string;
  payrollRunId?: string;
  requestIds: string[];
  chunks: BatchChunk[];
  status: "executing" | "done";
  createdBy: string;
  createdAt: number;
  memberKeyHashes: string[];
}

function requireConfigured() {
  if (!firebaseConfigured()) throw new Error("Firebase is not configured");
}

function batchesCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "batches");
}
function requestsCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "requests");
}

/** Remaining weekly period allowance from the live wallet datum, when readable. */
/** SHA-256 of the frozen chunk payouts (tamper-evidence for rules-mutable chunks). */
export async function computePayoutsHash(chunks: BatchChunk[]): Promise<string> {
  const payload = JSON.stringify(chunks.map((c) => c.payouts));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function remainingWeeklyAllowance(
  entry: RegistryEntry,
  provider: ChainProvider,
): Promise<bigint | null> {
  if (!entry.walletDeployment) return null;
  try {
    const walletUtxo = await fetchWalletUtxo(provider, entry);
    const datum = decodeWalletDatum(walletUtxo);
    if (!datum) return null;
    const policy = payrollWalletPolicy(entry.walletDeployment, {
      recipients: entry.allowlistRecipients ?? entry.members.map((m) => m.address),
      weeklyMaxLovelace: PAYROLL_WEEKLY_CAP_LOVELACE,
      feeCapLovelace: 5_000_000n,
    });
    const periodEntry = datum.spenders.find((s2) => s2.scriptHash === policy.periodScriptHash);
    if (!periodEntry) return null;
    const st = periodStateOf(periodEntry.data);
    if (!st) return null;
    const now = await chainNowMs(provider);
    const bucket = periodBucket(now, WEEK_MS);
    // Period state stores the bucket END; a stale period means full allowance.
    if (st.period !== bucket.end) return PAYROLL_WEEKLY_CAP_LOVELACE;
    return st.accSpend >= PAYROLL_WEEKLY_CAP_LOVELACE
      ? 0n
      : PAYROLL_WEEKLY_CAP_LOVELACE - st.accSpend;
  } catch {
    return null;
  }
}

/**
 * Select approved items, plan chunks (count + weekly-cap aware), then in
 * ONE transaction: re-verify approval on fresh docs, mark queued, and
 * write the batch doc with frozen payouts. Returns null when nothing is
 * eligible; skipped reporting is surfaced to callers.
 */
export async function createBatchForRequests(
  entry: RegistryEntry,
  domainRequests: PaymentRequest[],
  makerKeyHash: string,
  opts: {
    payrollRunId?: string;
    onlyIds?: Set<string>;
    provider?: ChainProvider;
  } = {},
): Promise<{ batch: BatchDoc; skipped: SkippedRequest[] } | null> {
  requireConfigured();
  const policy = teamPolicy(entry);
  const selection = selectBatchItems(domainRequests, policy, {
    payrollRunId: opts.payrollRunId,
  });
  let items: BatchItem[] = selection.items.filter(
    (i) => !opts.onlyIds || opts.onlyIds.has(i.requestId),
  );
  const skipped: SkippedRequest[] = [...selection.skipped];

  // Weekly-cap-aware planning (native payroll wallets): lines that would
  // exceed the remaining allowance stay approved for a later period.
  if (opts.provider && entry.governance === "native" && entry.template === "payroll") {
    const remaining = await remainingWeeklyAllowance(entry, opts.provider);
    if (remaining !== null) {
      let budget = remaining;
      const fitting: BatchItem[] = [];
      for (const item of items) {
        const cost = lovelaceOf(item.payout.amount);
        if (cost <= budget) {
          fitting.push(item);
          budget -= cost;
        } else {
          skipped.push({
            requestId: item.requestId,
            reason: "exceeds remaining weekly period cap",
          });
        }
      }
      items = fitting;
    }
  }
  if (items.length === 0) return null;

  const batchId = `batch-${crypto.randomUUID()}`;
  const chunks = chunkBatchItems(items, 20);
  const batch: BatchDoc = {
    id: batchId,
    teamId: entry.walletHash,
    payrollRunId: opts.payrollRunId,
    requestIds: items.map((i) => i.requestId),
    chunks: chunks.map((chunk, index) => ({
      index,
      requestIds: chunk.map((c) => c.requestId),
      payouts: chunk.map((c) => ({ address: c.payout.address, amount: c.payout.amount })),
      status: "pending" as const,
    })),
    status: "executing",
    payoutsHash: await computePayoutsHash(
      chunks.map((chunk, index) => ({
        index,
        requestIds: chunk.map((c) => c.requestId),
        payouts: chunk.map((c) => ({ address: c.payout.address, amount: c.payout.amount })),
        status: "pending" as const,
      })),
    ),
    createdBy: makerKeyHash,
    createdAt: Date.now(),
    memberKeyHashes: memberKeyHashesOf(entry),
  };

  const col = requestsCol(entry.walletHash);
  try {
    await runTransaction(clientDb(), async (tx) => {
      const ids = items.map((i) => i.requestId);
      const snaps = await Promise.all(ids.map((id) => tx.get(doc(col, id))));
      for (let i = 0; i < ids.length; i++) {
        const snap = snaps[i]!;
        if (!snap.exists()) throw new Error(`request ${ids[i]} not found`);
        const cur = snap.data() as StoredRequest;
        const domain = toDomain(cur);
        if (domain.status !== "approved" || !isApproved(domain, policy)) {
          throw new Error(`request ${ids[i]} is not approved (status ${domain.status})`);
        }
        tx.set(doc(col, ids[i]!), {
          ...cur,
          status: "queued",
          batchId,
          history: [...cur.history, { at: Date.now(), by: makerKeyHash, event: "queued", detail: batchId }],
        });
      }
      tx.set(doc(batchesCol(entry.walletHash), batchId), batch);
    });
  } catch (e) {
    console.warn("[batches-store] atomic claim+create failed:", e instanceof Error ? e.message : e);
    return null;
  }
  return { batch, skipped };
}

export function subscribeBatch(
  teamId: string,
  batchId: string,
  cb: (b: BatchDoc | null) => void,
  onError?: (message: string) => void,
): Unsubscribe {
  requireConfigured();
  return onSnapshot(
    doc(batchesCol(teamId), batchId),
    (snap) => cb(snap.exists() ? (snap.data() as BatchDoc) : null),
    (e) => onError?.(e.message),
  );
}

export function subscribeBatchByRun(
  teamId: string,
  payrollRunId: string,
  keyHash: string,
  cb: (b: BatchDoc | null) => void,
  onError?: (message: string) => void,
): Unsubscribe {
  requireConfigured();
  // Single-filter query (array-contains only) — provable under rules and
  // needs no composite index; payrollRunId is filtered client-side.
  const q = query(
    batchesCol(teamId),
    where("memberKeyHashes", "array-contains", keyHash),
  );
  return onSnapshot(
    q,
    (snap) => {
      const docs = snap.docs
        .map((d) => d.data() as BatchDoc)
        .filter((b) => b.payrollRunId === payrollRunId)
        .sort((a, b) => a.createdAt - b.createdAt);
      // Earliest unfinished batch wins (a later batch for late-approved
      // lines must not shadow the in-flight one).
      cb(docs.find((b) => b.status !== "done") ?? docs[docs.length - 1] ?? null);
    },
    (e) => onError?.(e.message),
  );
}

export async function setChunkCeremony(
  teamId: string,
  batchId: string,
  index: number,
  ceremonyId: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(batchesCol(teamId), batchId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("batch not found");
    const cur = snap.data() as BatchDoc;
    const chunk = cur.chunks[index];
    if (!chunk || chunk.index !== index) throw new Error(`chunk ${index} not found`);
    if (chunk.status !== "pending" || chunk.ceremonyId) {
      throw new Error(`chunk ${index} is ${chunk.status} — a ceremony already exists`);
    }
    if (index > 0 && cur.chunks[index - 1]?.status !== "submitted") {
      throw new Error("previous chunk must be submitted before building the next ceremony");
    }
    tx.set(ref, {
      ...cur,
      chunks: cur.chunks.map((c) =>
        c.index === index ? { ...c, ceremonyId, status: "signing" as const } : c,
      ),
    });
  });
}

/** Reset a signing chunk whose ceremony was voided back to pending. */
export async function resetChunkCeremony(
  teamId: string,
  batchId: string,
  index: number,
  ceremonyId: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(batchesCol(teamId), batchId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("batch not found");
    const cur = snap.data() as BatchDoc;
    const chunk = cur.chunks[index];
    if (!chunk || chunk.index !== index) throw new Error(`chunk ${index} not found`);
    if (chunk.status !== "signing" || chunk.ceremonyId !== ceremonyId) return;
    tx.set(ref, {
      ...cur,
      chunks: cur.chunks.map((c) => {
        if (c.index !== index) return c;
        const { ceremonyId: _drop, ...rest } = c;
        return { ...rest, status: "pending" as const };
      }),
    });
  });
}

export async function setChunkSubmitted(
  teamId: string,
  batchId: string,
  index: number,
  txHash: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(batchesCol(teamId), batchId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("batch not found");
    const cur = snap.data() as BatchDoc;
    const chunk = cur.chunks[index];
    if (!chunk || chunk.index !== index) throw new Error(`chunk ${index} not found`);
    if (chunk.status === "submitted" && chunk.txHash === txHash) return;
    if (chunk.status !== "signing") {
      throw new Error(`chunk ${index} is ${chunk.status}, expected signing`);
    }
    const chunks = cur.chunks.map((c) =>
      c.index === index ? { ...c, txHash, status: "submitted" as const } : c,
    );
    const status = chunks.every((c) => c.status === "submitted") ? "done" : cur.status;
    tx.set(ref, { ...cur, chunks, status });
  });
}

export { setDoc as _batchSetDocUnused };
