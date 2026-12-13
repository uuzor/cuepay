// Signing ceremonies on Firestore (teams/{walletHash}/ceremonies/{id}).
// One ceremony = one unsigned tx collected across member browsers:
// the doc carries the chained partial-signed tx (`currentTx`, starting as
// the unsigned CBOR hex), the chain-derived signer requirements, and the
// set of members who have signed. Stored witnesses are untrusted Level-3
// data until script evaluation at submission (plan §2.5/§4).

"use client";

import {
  collection,
  doc,
  onSnapshot,
  runTransaction,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from "firebase/firestore";

import { clientDb, firebaseConfigured } from "./firebase";

export interface CeremonySubject {
  requestIds: string[];
  batchId?: string;
}

export interface CeremonyDoc {
  actionType: string;
  teamId: string;
  subject: CeremonySubject;
  summary: string;
  /** CBOR hex of the unsigned tx at build time (for rebuild comparison). */
  unsignedTx: string;
  /** Current chained partial-signed tx hex (starts equal to unsignedTx). */
  currentTx: string;
  /** Wallet UTxO ref (txHash#outputIndex) the tx spends — revalidated at submit. */
  walletRef: string;
  /** Chain-config quorum threshold at build time. */
  threshold: number;
  /** Specific key hashes that must sign (e.g. approval-tier checkers). */
  requiredKeyHashes: string[];
  /** Distinct member key hashes that have partial-signed. */
  signatures: Record<string, { at: number }>;
  status: "collecting" | "submitted" | "void";
  txHash?: string;
  voidReason?: string;
  createdBy: string;
  createdAt: number;
  memberKeyHashes: string[];
}

export type StoredCeremony = CeremonyDoc & { id: string };

function requireConfigured() {
  if (!firebaseConfigured()) throw new Error("Firebase is not configured");
}

function ceremoniesCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "ceremonies");
}

export async function createCeremony(
  teamId: string,
  data: Omit<CeremonyDoc, "status" | "signatures" | "createdAt">,
): Promise<string> {
  requireConfigured();
  const id = crypto.randomUUID();
  const docData: CeremonyDoc = {
    ...data,
    status: "collecting",
    signatures: {},
    createdAt: Date.now(),
  };
  await setDoc(doc(ceremoniesCol(teamId), id), docData);
  return id;
}

export function subscribeCeremony(
  teamId: string,
  id: string,
  cb: (c: StoredCeremony | null) => void,
): Unsubscribe {
  requireConfigured();
  return onSnapshot(doc(ceremoniesCol(teamId), id), (snap) =>
    cb(snap.exists() ? ({ ...(snap.data() as CeremonyDoc), id: snap.id }) : null),
  );
}

/** Append one member's partial signature (chained currentTx) — transactional. */
export async function appendSignature(
  teamId: string,
  ceremonyId: string,
  keyHash: string,
  newCurrentTx: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(ceremoniesCol(teamId), ceremonyId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("ceremony not found");
    const cur = snap.data() as CeremonyDoc;
    if (cur.status !== "collecting") throw new Error(`ceremony is ${cur.status}`);
    if (cur.signatures[keyHash]) throw new Error("already signed");
    tx.set(ref, {
      ...cur,
      currentTx: newCurrentTx,
      signatures: { ...cur.signatures, [keyHash]: { at: Date.now() } },
    });
  });
}

export function ceremonyQuorumMet(c: CeremonyDoc): boolean {
  const signed = Object.keys(c.signatures);
  if (signed.length < c.threshold) return false;
  return c.requiredKeyHashes.every((k) => k in c.signatures);
}

export async function finalizeCeremony(
  teamId: string,
  ceremonyId: string,
  txHash: string,
): Promise<void> {
  requireConfigured();
  await updateDoc(doc(ceremoniesCol(teamId), ceremonyId), {
    status: "submitted",
    txHash,
  } satisfies Partial<CeremonyDoc>);
}

export async function voidCeremony(
  teamId: string,
  ceremonyId: string,
  reason: string,
): Promise<void> {
  requireConfigured();
  await updateDoc(doc(ceremoniesCol(teamId), ceremonyId), {
    status: "void",
    voidReason: reason,
  } satisfies Partial<CeremonyDoc>);
}
