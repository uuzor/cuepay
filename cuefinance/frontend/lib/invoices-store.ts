// Invoices + clients on Firestore (teams/{walletHash}/invoices,
// .../clients) and the public payer mirror (publicInvoices/{invoiceId}).
// Domain logic from cuefinance-off-chain invoices.ts verbatim.
// Contract-first (plan §2.5): DB paidAmount/status are caches —
// reconcileInvoiceFromChain re-derives settlement from observed on-chain
// metadata deposits on every load and rewrites the cache; DB state that
// chain observations don't support is corrected, never displayed settled.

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
  applyDeposit,
  createInvoice,
  creditInvoice,
  issueInvoice,
  markAsPaidManually,
  reconcileDeposits,
  voidInvoice,
  CUEFINANCE_METADATA_LABEL,
  type DepositObservation,
  type Invoice,
  type InvoiceClient,
} from "cuefinance-off-chain";

import { clientDb, firebaseConfigured } from "./firebase";
import type { RegistryEntry } from "./deployments-store";
import { memberKeyHashesOf, walletLabelOf, type HistoryEvent } from "./requests-store";
import type { ChainProvider } from "./wizard-execute";

export interface EscrowState {
  expiry: number;
  /** Member EOA the claim pays to (fixed in the escrow datum at lock time).
   *  NEVER the wallet script address — a plain output there would brick. */
  releaseAddress?: string;
  lockTxHash?: string;
  claimedTxHash?: string;
  refundTxHash?: string;
}

export type StoredInvoice = Invoice & {
  memberKeyHashes: string[];
  history: HistoryEvent[];
  escrow?: EscrowState;
};

export interface ClientDoc {
  id: string;
  label: string;
  email?: string;
  address?: string;
  memberKeyHashes: string[];
  updatedAt: number;
}

export interface PublicInvoiceMirror {
  invoiceId: string;
  number: string;
  clientLabel: string;
  amount: Invoice["amount"];
  walletAddress: string;
  walletHash: string;
  walletTokenName: string;
  governance: "native" | "plutus";
  walletDeployment?: RegistryEntry["walletDeployment"];
  plutusWalletDeployment?: RegistryEntry["plutusWalletDeployment"];
  settingsPolicyId: string;
  settingsAddress: string;
  docHash?: string;
  walletLabel: string;
  status: Invoice["status"];
  escrowParams: {
    expiry: number;
    claimants: string[];
    releaseAddress: string;
    assetPolicyId: string;
    assetName: string;
    amountLovelace: string;
  };
  memberKeyHashes: string[];
  updatedAt: number;
}

function requireConfigured() {
  if (!firebaseConfigured()) throw new Error("Firebase is not configured");
}

function invoicesCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "invoices");
}
function clientsCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "clients");
}

export function toDomainInvoice(stored: StoredInvoice): Invoice {
  const { memberKeyHashes: _m, history: _h, escrow: _e, ...rest } = stored;
  return rest as Invoice;
}

export async function createInvoiceDoc(
  entry: RegistryEntry,
  input: { number: string; client: InvoiceClient; amount: Invoice["amount"]; dueAt?: number; memo?: string },
  makerKeyHash: string,
): Promise<StoredInvoice> {
  requireConfigured();
  const now = Date.now();
  const domain = createInvoice({
    id: crypto.randomUUID(),
    teamId: entry.walletHash,
    walletLabel: walletLabelOf(entry),
    at: now,
    ...input,
  });
  const maker = entry.members.find((m) => m.keyHash === makerKeyHash);
  const stored: StoredInvoice = {
    ...domain,
    memberKeyHashes: memberKeyHashesOf(entry),
    escrow: {
      expiry: input.dueAt ?? 0,
      releaseAddress: maker?.address ?? entry.members[0]?.address,
    },
    history: [{ at: now, by: makerKeyHash, event: "created" }],
  };
  await setDoc(doc(invoicesCol(entry.walletHash), domain.id), stored);
  return stored;
}

async function transitionInvoice(
  teamId: string,
  id: string,
  by: string,
  fn: (
    inv: Invoice,
  ) =>
    | { invoice: Invoice; event: string; detail?: string; escrow?: EscrowState }
    | Promise<{ invoice: Invoice; event: string; detail?: string; escrow?: EscrowState }>,
): Promise<StoredInvoice> {
  requireConfigured();
  const ref = doc(invoicesCol(teamId), id);
  let out: StoredInvoice | undefined;
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("invoice not found");
    const cur = snap.data() as StoredInvoice;
    const { invoice, event, detail, escrow } = await fn(toDomainInvoice(cur));
    out = {
      ...invoice,
      memberKeyHashes: cur.memberKeyHashes,
      escrow: escrow ?? cur.escrow,
      history: [...cur.history, { at: Date.now(), by, event, detail }],
    };
    tx.set(ref, out);
  });
  return out!;
}

export async function syncPublicMirror(
  entry: RegistryEntry,
  stored: StoredInvoice,
): Promise<void> {
  const invoice = toDomainInvoice(stored);
  const escrowExpiry = stored.escrow?.expiry ?? 0;
  try {
    requireConfigured();
    const lovelace = invoice.amount
      .filter((a) => a.unit === "lovelace")
      .reduce((s, a) => s + BigInt(a.quantity), 0n);
    const mirror: PublicInvoiceMirror = {
      invoiceId: invoice.id,
      number: invoice.number,
      clientLabel: invoice.client.label,
      amount: invoice.amount,
      walletAddress: entry.walletAddress,
      walletHash: entry.walletHash,
      walletTokenName: entry.walletTokenName,
      governance: entry.governance,
      walletDeployment: entry.walletDeployment,
      plutusWalletDeployment: entry.plutusWalletDeployment,
      settingsPolicyId: entry.settingsPolicyId,
      settingsAddress: entry.settingsAddress,
      docHash: invoice.docHash,
      walletLabel: invoice.walletLabel,
      status: invoice.status,
      escrowParams: {
        expiry: escrowExpiry,
        claimants: memberKeyHashesOf(entry),
        // Member EOA fixed at creation — never the wallet script address.
        releaseAddress: stored.escrow?.releaseAddress ?? "",
        assetPolicyId: "",
        assetName: "",
        amountLovelace: lovelace.toString(),
      },
      memberKeyHashes: memberKeyHashesOf(entry),
      updatedAt: Date.now(),
    };
    await setDoc(
      doc(clientDb(), "publicInvoices", invoice.id),
      JSON.parse(JSON.stringify(mirror)) as Record<string, unknown>,
      { merge: true },
    );
  } catch (e) {
    console.warn("[invoices-store] public mirror sync failed:", e instanceof Error ? e.message : e);
  }
}

export async function issueInvoiceDoc(
  entry: RegistryEntry,
  id: string,
  by: string,
): Promise<StoredInvoice> {
  const expiry = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const updated = await transitionInvoice(entry.walletHash, id, by, async (inv) => {
    const issued = await issueInvoice(inv);
    return {
      invoice: issued,
      event: "issued",
      detail: issued.docHash,
      escrow: { expiry: issued.dueAt ?? expiry },
    };
  });
  await syncPublicMirror(entry, updated);
  return updated;
}

export async function voidInvoiceDoc(entry: RegistryEntry, id: string, by: string): Promise<StoredInvoice> {
  return transitionInvoice(entry.walletHash, id, by, (inv) => ({ invoice: voidInvoice(inv), event: "voided" }));
}

export async function creditInvoiceDoc(
  entry: RegistryEntry,
  id: string,
  by: string,
  reason?: string,
): Promise<StoredInvoice> {
  return transitionInvoice(entry.walletHash, id, by, (inv) => ({
    invoice: creditInvoice(inv, reason),
    event: "credited",
    detail: reason,
  }));
}

export async function markInvoicePaidManually(
  entry: RegistryEntry,
  id: string,
  by: string,
): Promise<StoredInvoice> {
  const updated = await transitionInvoice(entry.walletHash, id, by, (inv) => ({
    invoice: markAsPaidManually(inv, { byKeyHash: by, at: Date.now() }),
    event: "marked_paid_manual",
  }));
  if (updated.escrow) {
    await syncPublicMirror(entry, updated);
  }
  return updated;
}

/** Record escrow lifecycle tx hashes onto the invoice doc (history appended). */
export async function recordEscrowEvent(
  entry: RegistryEntry,
  id: string,
  by: string,
  patch: Partial<EscrowState>,
  event: string,
): Promise<void> {
  requireConfigured();
  const ref = doc(invoicesCol(entry.walletHash), id);
  await runTransaction(clientDb(), async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("invoice not found");
    const cur = snap.data() as StoredInvoice;
    tx.set(ref, {
      ...cur,
      escrow: { ...(cur.escrow ?? { expiry: 0 }), ...patch },
      history: [...cur.history, { at: Date.now(), by, event }],
    });
  });
}

export function subscribeInvoices(
  teamId: string,
  keyHash: string,
  cb: (invs: StoredInvoice[]) => void,
): Unsubscribe {
  requireConfigured();
  const q = query(invoicesCol(teamId), where("memberKeyHashes", "array-contains", keyHash));
  return onSnapshot(
    q,
    (snap) =>
      cb(snap.docs.map((d) => d.data() as StoredInvoice).sort((a, b) => b.createdAt - a.createdAt)),
    (e) => console.warn("[invoices-store] subscription error:", e.message),
  );
}

export function subscribeInvoice(
  teamId: string,
  id: string,
  cb: (inv: StoredInvoice | null) => void,
): Unsubscribe {
  requireConfigured();
  return onSnapshot(doc(invoicesCol(teamId), id), (snap) =>
    cb(snap.exists() ? (snap.data() as StoredInvoice) : null),
  );
}

export async function loadInvoiceDoc(
  teamId: string,
  id: string,
): Promise<StoredInvoice | null> {
  requireConfigured();
  const snap = await getDoc(doc(invoicesCol(teamId), id));
  return snap.exists() ? (snap.data() as StoredInvoice) : null;
}

export async function loadPublicInvoice(invoiceId: string): Promise<PublicInvoiceMirror | null> {
  requireConfigured();
  const snap = await getDoc(doc(clientDb(), "publicInvoices", invoiceId));
  return snap.exists() ? (snap.data() as PublicInvoiceMirror) : null;
}

// ── Clients directory ──

export function subscribeClients(
  teamId: string,
  keyHash: string,
  cb: (clients: ClientDoc[]) => void,
): Unsubscribe {
  requireConfigured();
  const q = query(clientsCol(teamId), where("memberKeyHashes", "array-contains", keyHash));
  return onSnapshot(
    q,
    (snap) => cb(snap.docs.map((d) => d.data() as ClientDoc).sort((a, b) => a.label.localeCompare(b.label))),
    (e) => console.warn("[invoices-store] clients subscription error:", e.message),
  );
}

export async function upsertClient(
  entry: RegistryEntry,
  client: { id?: string; label: string; email?: string; address?: string },
): Promise<string> {
  requireConfigured();
  const id = client.id ?? crypto.randomUUID();
  const docData: ClientDoc = {
    id,
    label: client.label,
    email: client.email || undefined,
    address: client.address || undefined,
    memberKeyHashes: memberKeyHashesOf(entry),
    updatedAt: Date.now(),
  };
  await setDoc(doc(clientsCol(entry.walletHash), id), JSON.parse(JSON.stringify(docData)), { merge: true });
  return id;
}

// ── Chain reconciliation (contract-first settlement) ──

interface TxIo {
  address?: string;
  amount?: { unit: string; quantity: string }[];
}

/**
 * Re-derive settlement from chain: fetch recent wallet txs, extract
 * label-61234 metadata deposits for this invoice, net wallet deltas per
 * asset, fold through reconcileDeposits (dedupes by txHash), and persist
 * if changed. Best-effort on providers without metadata endpoints.
 */
export async function reconcileInvoiceFromChain(
  entry: RegistryEntry,
  stored: StoredInvoice,
  provider: ChainProvider,
  by: string,
): Promise<StoredInvoice> {
  try {
    const txs = (await provider.get(
      `addresses/${entry.walletAddress}/transactions?order=desc&count=50`,
    )) as { tx_hash: string }[];
    const observations: DepositObservation[] = [];
    for (const t of txs) {
      const hash = t.tx_hash;
      if (stored.settlementTxHashes.includes(hash)) continue;
      let metas: { label?: string; json_metadata?: Record<string, unknown> }[] = [];
      try {
        metas = (await provider.get(`txs/${hash}/metadata`)) as typeof metas;
      } catch {
        continue;
      }
      const labelEntry = metas.find((m) => String(m.label) === String(CUEFINANCE_METADATA_LABEL));
      const cue = (labelEntry?.json_metadata as { cuefinance?: { invoiceId?: string; teamId?: string; walletLabel?: string } } | undefined)?.cuefinance;
      if (!cue || cue.invoiceId !== stored.id) continue;
      const txinfo = (await provider.get(`txs/${hash}`)) as {
        time?: number;
        inputs?: TxIo[];
        outputs?: TxIo[];
      };
      const delta = new Map<string, bigint>();
      for (const o of txinfo.outputs ?? []) {
        if (o.address !== entry.walletAddress) continue;
        for (const a of o.amount ?? []) delta.set(a.unit, (delta.get(a.unit) ?? 0n) + BigInt(a.quantity));
      }
      for (const i of txinfo.inputs ?? []) {
        if (i.address !== entry.walletAddress) continue;
        for (const a of i.amount ?? []) delta.set(a.unit, (delta.get(a.unit) ?? 0n) - BigInt(a.quantity));
      }
      const amount = [...delta.entries()]
        .filter(([, q]) => q > 0n)
        .map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }));
      if (amount.length === 0) continue;
      observations.push({
        txHash: hash,
        invoiceId: cue.invoiceId,
        teamId: cue.teamId,
        walletLabel: cue.walletLabel,
        amount,
        at: Number(txinfo.time ?? 0) * 1000,
      });
    }
    if (observations.length === 0) return stored;
    const domain = toDomainInvoice(stored);
    const { invoices } = reconcileDeposits([domain], observations);
    const updated = invoices[0]!;
    if (JSON.stringify(updated) === JSON.stringify(domain)) return stored;
    // Persist via applyDeposit semantics already applied by reconcile;
    // write the reconciled domain back with history appended.
    const ref = doc(invoicesCol(entry.walletHash), stored.id);
    let out: StoredInvoice = stored;
    await runTransaction(clientDb(), async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const cur = snap.data() as StoredInvoice;
      // Re-apply on the freshest copy so concurrent edits aren't clobbered.
      const fresh = reconcileDeposits([toDomainInvoice(cur)], observations).invoices[0]!;
      out = {
        ...fresh,
        memberKeyHashes: cur.memberKeyHashes,
        escrow: cur.escrow,
        history: [...cur.history, { at: Date.now(), by, event: "reconciled", detail: observations.map((o) => o.txHash).join(",") }],
      };
      tx.set(ref, out);
    });
    return out;
  } catch (e) {
    console.warn("[invoices-store] reconcile failed:", e instanceof Error ? e.message : e);
    return stored;
  }
}

export { applyDeposit };
