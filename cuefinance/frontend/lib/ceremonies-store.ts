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
  return witnessKeyHashes(txHex).length;
}

/** Payment key hashes (blake2b-224 of each vkey witness pubkey) in a tx. */
export function witnessKeyHashes(txHex: string): string[] {
  const decoded = decodeCbor(hexToBytes(txHex));
  if (!Array.isArray(decoded) || !(decoded[1] instanceof Map)) return [];
  const vkeys = (decoded[1] as Map<unknown, unknown>).get(0);
  if (!Array.isArray(vkeys)) return [];
  const out: string[] = [];
  for (const entry of vkeys) {
    if (Array.isArray(entry) && entry[0] instanceof Uint8Array && entry[0].length === 32) {
      out.push(bytesToHex(hashVkey(entry[0])));
    }
  }
  return out;
}

let sodiumReady: Promise<typeof import("libsodium-wrappers-sumo").default> | null = null;
function hashVkey(pub: Uint8Array): Uint8Array {
  // Synchronous blake2b-224 via the already-loaded sodium module attached
  // during appendSignature's async preparation (see ensureSodium below);
  // falling back to a tiny pure-JS path is unnecessary in practice.
  const sodium = (hashVkey as unknown as { _sodium?: { crypto_generichash: (n: number, m: Uint8Array) => Uint8Array } })._sodium;
  if (!sodium) throw new Error("sodium not initialized");
  return sodium.crypto_generichash(28, pub);
}
async function ensureSodium() {
  if (!sodiumReady) {
    sodiumReady = (async () => {
      const sodium = (await import("libsodium-wrappers-sumo")).default;
      await sodium.ready;
      (hashVkey as unknown as { _sodium?: unknown })._sodium = sodium;
      return sodium;
    })();
  }
  return sodiumReady;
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
  const { fetchTeamMemberKeyHashes } = await import("./teams-store");
  const memberKeyHashes = await fetchTeamMemberKeyHashes(teamId, data.memberKeyHashes);
  const docData: CeremonyDoc = {
    ...data,
    memberKeyHashes,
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
  await ensureSodium();
  const ref = doc(ceremoniesCol(teamId), ceremonyId);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("ceremony not found");
    const cur = snap.data() as CeremonyDoc;
    if (cur.status !== "collecting") throw new Error(`ceremony is ${cur.status}`);
    if (cur.signatures[keyHash]) throw new Error("already signed");
    if (!cur.memberKeyHashes.includes(keyHash)) throw new Error("signer is not a team member");
    if (cur.currentTx !== expectedCurrentTx) {
      throw new Error("ceremony changed since you viewed it — re-sign the latest transaction");
    }
    if (txBodyHex(newCurrentTx) !== txBodyHex(cur.unsignedTx)) {
      throw new Error("transaction body does not match the original unsigned transaction — refusing");
    }
    {
      const prev = witnessKeyHashes(cur.currentTx);
      const next = witnessKeyHashes(newCurrentTx);
      const remaining = [...next];
      for (const h of prev) {
        const idx = remaining.indexOf(h);
        if (idx >= 0) remaining.splice(idx, 1);
      }
      if (remaining.length !== 1 || remaining[0] !== keyHash) {
        throw new Error("appended transaction does not add exactly this signer's witness");
      }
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
    if (cur.status === "submitting" && cur.txHash && cur.txHash !== txHash) {
      throw new Error("submitting txHash mismatch (precomputed vs submitted)");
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

/** Force-void a stuck `submitting` ceremony whose tx never landed (checked by caller). */
export async function forceVoidSubmitting(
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
    if (cur.status !== "submitting") throw new Error(`cannot force-void ceremony in status ${cur.status}`);
    tx.set(ref, { ...cur, status: "void", voidReason: reason });
  });
}
