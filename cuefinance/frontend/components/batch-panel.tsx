"use client";

// Batch execution panel: chunks execute strictly sequentially — chunk N+1
// is built only after chunk N is confirmed on-chain (single wallet UTxO +
// period datum serialize on-chain; plan §5 T4). Payouts are the frozen
// snapshot from claim time (batch doc), never re-read mutable request docs.
// A voided ceremony resets its chunk to pending for rebuild.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrowserWallet } from "@meshsdk/wallet";
import type { TxWallet } from "@meshsdk/core";

import {
  computePayoutsHash,
  resetChunkCeremony,
  setChunkCeremony,
  setChunkSubmitted,
  type BatchDoc,
} from "@/lib/batches-store";
import { createCeremony, subscribeCeremony, voidCeremony } from "@/lib/ceremonies-store";
import type { RegistryEntry } from "@/lib/deployments-store";
import {
  markRequestsExecuted,
  memberKeyHashesOf,
  type StoredRequest,
} from "@/lib/requests-store";
import { buildSpendTx } from "@/lib/spend-execute";
import { createChainProvider } from "@/lib/wizard-execute";

export function BatchPanel({
  entry,
  batch,
  requestsById,
  keyHash,
}: {
  entry: RegistryEntry;
  batch: BatchDoc;
  requestsById: Map<string, StoredRequest>;
  keyHash: string;
}) {
  const router = useRouter();
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [payerId, setPayerId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handledRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  const currentIndex = batch.chunks.findIndex((c) => c.status !== "submitted");

  // Observe the signing chunk's ceremony: submitted → record tx + mark
  // requests executed; void → reset chunk to pending for rebuild.
  const signingChunk = batch.chunks.find((c) => c.status === "signing");
  useEffect(() => {
    if (!signingChunk?.ceremonyId) return;
    const ceremonyId = signingChunk.ceremonyId;
    const index = signingChunk.index;
    const unsub = subscribeCeremony(entry.walletHash, ceremonyId, (cer) => {
      if (!cer) return;
      const guardKey = `${batch.id}:${index}:${cer.status}`;
      if (handledRef.current.has(guardKey)) return;
      if (cer.status === "submitted" && cer.txHash) {
        handledRef.current.add(guardKey);
        void (async () => {
          try {
            await setChunkSubmitted(entry.walletHash, batch.id, index, cer.txHash!);
            await markRequestsExecuted(
              entry.walletHash,
              signingChunk.requestIds,
              batch.id,
              cer.txHash!,
              keyHash,
            );
          } catch (e) {
            handledRef.current.delete(guardKey);
            setError(e instanceof Error ? e.message : "chunk finalization failed");
          }
        })();
      } else if (cer.status === "void") {
        handledRef.current.add(guardKey);
        void resetChunkCeremony(entry.walletHash, batch.id, index, ceremonyId).catch(() => {
          handledRef.current.delete(guardKey);
        });
      }
    });
    return unsub;
  }, [entry.walletHash, batch.id, signingChunk?.ceremonyId, signingChunk?.index, signingChunk?.requestIds, keyHash]);

  // Recovery: a submitted chunk whose requests were never marked (crash
  // between finalize and mark) gets re-marked idempotently on panel load.
  useEffect(() => {
    for (const chunk of batch.chunks) {
      if (chunk.status !== "submitted" || !chunk.txHash) continue;
      const guardKey = `mark:${batch.id}:${chunk.index}:${chunk.txHash}`;
      if (handledRef.current.has(guardKey)) continue;
      const unmarked = chunk.requestIds.filter((id) => requestsById.get(id)?.status !== "executed");
      if (unmarked.length === 0) continue;
      handledRef.current.add(guardKey);
      void markRequestsExecuted(entry.walletHash, unmarked, batch.id, chunk.txHash, keyHash).catch(() => {
        handledRef.current.delete(guardKey);
      });
    }
  }, [batch, requestsById, entry.walletHash, keyHash]);

  async function buildChunk(index: number) {
    setBusy(true);
    setError(null);
    try {
      const chunk = batch.chunks[index]!;
      if (chunk.status !== "pending") throw new Error(`chunk ${index + 1} is ${chunk.status}, not pending`);
      // Revalidate against live request state before building.
      for (const id of chunk.requestIds) {
        const r = requestsById.get(id);
        if (!r) throw new Error(`request ${id} not loaded`);
        if (r.status !== "queued" || r.batchId !== batch.id) {
          throw new Error(`request ${id} is ${r.status}, expected queued under this batch`);
        }
      }
      const walletId = payerId || wallets[0]?.id;
      if (!walletId) throw new Error("no wallet installed — install a CIP-30 wallet first");
      if (batch.payoutsHash) {
        const computed = await computePayoutsHash(batch.chunks);
        if (computed !== batch.payoutsHash) {
          throw new Error("batch payouts were altered after claim (hash mismatch) — refusing to build");
        }
      }
      const bw = await BrowserWallet.enable(walletId);
      const provider = createChainProvider();
      const build = await buildSpendTx(entry, chunk.payouts, bw as unknown as TxWallet, provider);
      const ceremonyId = await createCeremony(entry.walletHash, {
        actionType: "batch-spend",
        teamId: entry.walletHash,
        subject: { requestIds: chunk.requestIds, batchId: batch.id },
        summary: build.summary,
        unsignedTx: build.unsignedTx,
        currentTx: build.unsignedTx,
        walletRef: build.walletRef,
        threshold: build.threshold,
        requiredKeyHashes: build.requiredKeyHashes,
        validUntil: build.validUntil,
        createdBy: keyHash,
        memberKeyHashes: memberKeyHashesOf(entry),
      });
      try {
        await setChunkCeremony(entry.walletHash, batch.id, index, ceremonyId);
      } catch (e) {
        await voidCeremony(entry.walletHash, ceremonyId, "chunk claim race lost").catch(() => {});
        throw e;
      }
      router.push(`/app/ceremony/${ceremonyId}?team=${entry.walletHash}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not build chunk ceremony");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">
          Batch execution{" "}
          <span className="text-sm font-normal text-[#737871]">
            {batch.chunks.filter((c) => c.status === "submitted").length}/
            {batch.chunks.length} chunks confirmed
          </span>
        </h3>
        <span className="font-mono text-[11px] text-[#737871]">{batch.id.slice(0, 20)}…</span>
      </div>
      {error && <p className="mt-2 text-sm text-[#b3261e]">{error}</p>}
      <ul className="mt-3 space-y-2">
        {batch.chunks.map((chunk) => (
          <li
            key={chunk.index}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#f7f9f4] px-4 py-3 text-sm"
          >
            <span>
              <span className="font-medium">Chunk {chunk.index + 1}</span>
              <span className="text-[#737871]">
                {" "}· {chunk.requestIds.length} line(s) · {chunk.status}
              </span>
              {chunk.txHash && (
                <span className="ml-2 font-mono text-[11px] text-[#737871]">
                  {chunk.txHash.slice(0, 14)}…
                </span>
              )}
            </span>
            {chunk.index === currentIndex && chunk.status === "pending" && (
              <span className="flex items-center gap-2">
                <select
                  className="rounded-lg border border-[#d8ddd4] bg-white px-2 py-1.5 text-xs"
                  value={payerId || wallets[0]?.id || ""}
                  onChange={(e) => setPayerId(e.target.value)}
                  aria-label="Fee payer wallet"
                >
                  {wallets.map((w) => (
                    <option key={w.id} value={w.id}>{w.name} (fee payer — must be a team member)</option>
                  ))}
                </select>
                <button
                  disabled={busy}
                  onClick={() => void buildChunk(chunk.index)}
                  className="rounded-full bg-[#163300] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {busy ? "Building…" : "Build signing ceremony"}
                </button>
              </span>
            )}
            {chunk.status === "signing" && chunk.ceremonyId && (
              <button
                onClick={() =>
                  router.push(`/app/ceremony/${chunk.ceremonyId}?team=${entry.walletHash}`)
                }
                className="rounded-full border border-[#163300] px-3 py-1.5 text-xs font-medium"
              >
                Open ceremony
              </button>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-[#737871]">
        Chunks execute in order — each is built from fresh chain state after
        the previous chunk confirms, paying the amounts frozen at claim time.
        The fee-payer wallet must be a team member (it co-signs and counts
        toward quorum).
      </p>
    </div>
  );
}
