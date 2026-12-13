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
  type Unsubscribe,
} from "firebase/firestore";

import { clientDb, firebaseConfigured } from "./firebase";
import { bytesToHex, decodeCbor, hexToBytes } from "./wallet-auth-cose";

/** Tx body bytes (first CBOR element) — witness-stripped identity of a tx. */
export function txBodyHex(txHex: string): string {
  const decoded = decodeCbor(hexToBytes(txHex));
  if (!Array.isArray(decoded) || !(decoded[0] instanceof Uint8Array)) {
    throw new Error("not a transaction CBOR");
  }
  return bytesToHex(decoded[0]);
}

/** Number of vkey witnesses in a tx CBOR (witness set map key 0). */
export function witnessCount(txHex: string): number {
  const decoded = decodeCbor(hexToBytes(txHex));
  if (!Array.isArray(decoded) || !(decoded[1] instanceof Map)) return 0;
  const vkeys = (decoded[1] as Map<unknown, unknown>).get(0);
  return Array.isArray(vkeys) ? vkeys.length : 0;
}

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
  status: "collecting" | "submitting" | "submitted" | "void";
  txHash?: string;
  voidReason?: string;
  validUntil?: number;
  /** Which UTxO ref submit-time revalidation must match: wallet input or settings input. */
  targetRefKind?: "wallet" | "settings";
  /** Proposed member profiles captured at settings-propose build (for membership sync). */
  proposedMembers?: { label: string; address: string; keyHash: string; role: string }[];
  /** New allowlist recipients for update-allowlist ceremonies (persisted to the team entry on finalize). */
  newAllowlistRecipients?: string[];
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
  onError?: (message: string) => void,
): Unsubscribe {
  requireConfigured();
  return onSnapshot(
    doc(ceremoniesCol(teamId), id),
    (snap) => cb(snap.exists() ? ({ ...(snap.data() as CeremonyDoc), id: snap.id }) : null),
    (e) => onError?.(e.message),
  );
}

/**
 * Append one member's partial signature — transactional with three checks:
 * the append must build on the exact currentTx the signer saw (expected),
 * the new tx body must equal the original unsigned body (no tampering),
 * and the witness count must increase by exactly one.
 */
export async function appendSignature(
  teamId: string,
  ceremonyId: string,
  keyHash: string,
  expectedCurrentTx: string,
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
    if (cur.currentTx !== expectedCurrentTx) {
      throw new Error("ceremony changed since you viewed it — re-sign the latest transaction");
    }
    if (txBodyHex(newCurrentTx) !== txBodyHex(cur.unsignedTx)) {
      throw new Error("transaction body does not match the original unsigned transaction — refusing");
    }
    if (witnessCount(newCurrentTx) !== witnessCount(cur.currentTx) + 1) {
      throw new Error("appended transaction does not add exactly one witness");
    }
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

/** Persist the submitted txHash immediately (collecting → submitting) so a crash before confirmation is recoverable. */
export async function recordSubmittedTx(
  teamId: string,
  ceremonyId: string,
  txHash: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(ceremoniesCol(teamId), ceremonyId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("ceremony not found");
    const cur = snap.data() as CeremonyDoc;
    if (cur.status === "submitted" && cur.txHash === txHash) return;
    if (cur.status !== "collecting" && cur.status !== "submitting") {
      throw new Error(`ceremony is ${cur.status}`);
    }
    tx.set(ref, { ...cur, status: "submitting", txHash });
  });
}

export async function finalizeCeremony(
  teamId: string,
  ceremonyId: string,
  txHash: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(ceremoniesCol(teamId), ceremonyId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("ceremony not found");
    const cur = snap.data() as CeremonyDoc;
    if (cur.status === "submitted") {
      if (cur.txHash === txHash) return;
      throw new Error("ceremony already submitted with a different tx");
    }
    if (cur.status === "void") throw new Error("ceremony is void");
    tx.set(ref, { ...cur, status: "submitted", txHash });
  });
}

/** Void only from collecting — a submitting/submitted ceremony may be on-chain. */
export async function voidCeremony(
  teamId: string,
  ceremonyId: string,
  reason: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(ceremoniesCol(teamId), ceremonyId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("ceremony not found");
    const cur = snap.data() as CeremonyDoc;
    if (cur.status !== "collecting") {
      throw new Error(`cannot void ceremony in status ${cur.status}`);
    }
    tx.set(ref, { ...cur, status: "void", voidReason: reason });
  });
}
