// Batch execution docs (teams/{walletHash}/batches/{batchId}).
// A batch claims approved requests exactly once (Firestore transaction in
// requests-store), plans chunks (chunkBatchItems, <=20/tx), and executes
// chunk-by-chunk via signing ceremonies. Chunk N+1 is built only after
// chunk N is confirmed on-chain (single wallet UTxO + period datum are the
// on-chain serialization truth, plan §5 T4).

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
  selectBatchItems,
  type ApprovalPolicy,
  type PaymentRequest,
} from "cuefinance-off-chain";

import { clientDb, firebaseConfigured } from "./firebase";
import type { RegistryEntry } from "./deployments-store";
import { claimRequestsForBatch, memberKeyHashesOf, teamPolicy } from "./requests-store";

export interface BatchChunk {
  index: number;
  requestIds: string[];
  ceremonyId?: string;
  txHash?: string;
  status: "pending" | "signing" | "submitted";
}

export interface BatchDoc {
  id: string;
  teamId: string;
  payrollRunId?: string;
  requestIds: string[];
  chunks: BatchChunk[];
  status: "collecting" | "executing" | "done";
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

/**
 * Select approved items, chunk them, claim them atomically, and persist
 * the batch plan. Returns null when nothing is eligible or the claim lost
 * a race (already queued/executed elsewhere).
 */
export async function createBatchForRequests(
  entry: RegistryEntry,
  domainRequests: PaymentRequest[],
  makerKeyHash: string,
  opts: { payrollRunId?: string; onlyIds?: Set<string> } = {},
): Promise<BatchDoc | null> {
  requireConfigured();
  const policy: ApprovalPolicy = teamPolicy(entry);
  const selection = selectBatchItems(domainRequests, policy, {
    payrollRunId: opts.payrollRunId,
  });
  const items = selection.items.filter(
    (i) => !opts.onlyIds || opts.onlyIds.has(i.requestId),
  );
  if (items.length === 0) return null;
  const chunks = chunkBatchItems(items, 20);
  const batchId = `batch-${crypto.randomUUID()}`;
  const claimed = await claimRequestsForBatch(
    entry,
    items.map((i) => i.requestId),
    batchId,
    makerKeyHash,
  );
  if (!claimed) return null;
  const docData: BatchDoc = {
    id: batchId,
    teamId: entry.walletHash,
    payrollRunId: opts.payrollRunId,
    requestIds: items.map((i) => i.requestId),
    chunks: chunks.map((chunk, index) => ({
      index,
      requestIds: chunk.map((c) => c.requestId),
      status: "pending" as const,
    })),
    status: "executing",
    createdBy: makerKeyHash,
    createdAt: Date.now(),
    memberKeyHashes: memberKeyHashesOf(entry),
  };
  await setDoc(doc(batchesCol(entry.walletHash), batchId), docData);
  return docData;
}

export function subscribeBatch(
  teamId: string,
  batchId: string,
  cb: (b: BatchDoc | null) => void,
): Unsubscribe {
  requireConfigured();
  return onSnapshot(doc(batchesCol(teamId), batchId), (snap) =>
    cb(snap.exists() ? (snap.data() as BatchDoc) : null),
  );
}

export function subscribeBatchByRun(
  teamId: string,
  payrollRunId: string,
  keyHash: string,
  cb: (b: BatchDoc | null) => void,
): Unsubscribe {
  requireConfigured();
  const q = query(
    batchesCol(teamId),
    where("memberKeyHashes", "array-contains", keyHash),
    where("payrollRunId", "==", payrollRunId),
  );
  return onSnapshot(q, (snap) => {
    const docs = snap.docs.map((d) => d.data() as BatchDoc);
    docs.sort((a, b) => b.createdAt - a.createdAt);
    cb(docs[0] ?? null);
  });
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
    const chunks = cur.chunks.map((c) =>
      c.index === index ? { ...c, ceremonyId, status: "signing" as const } : c,
    );
    tx.set(ref, { ...cur, chunks });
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
    const chunks = cur.chunks.map((c) =>
      c.index === index ? { ...c, txHash, status: "submitted" as const } : c,
    );
    const status = chunks.every((c) => c.status === "submitted") ? "done" : cur.status;
    tx.set(ref, { ...cur, chunks, status });
  });
}
