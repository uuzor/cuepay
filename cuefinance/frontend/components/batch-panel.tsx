"use client";

// Batch execution panel: chunks execute strictly sequentially — chunk N+1
// is built only after chunk N is confirmed on-chain (single wallet UTxO +
// period datum serialize on-chain; plan §5 T4). Each chunk is a signing
// ceremony; this panel builds the next chunk's ceremony and observes the
// signing chunk's submission to advance the plan.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrowserWallet } from "@meshsdk/wallet";
import type { TxWallet } from "@meshsdk/core";

import { setChunkCeremony, setChunkSubmitted, type BatchDoc } from "@/lib/batches-store";
import { createCeremony, subscribeCeremony } from "@/lib/ceremonies-store";
import type { RegistryEntry } from "@/lib/deployments-store";
import { memberKeyHashesOf, type StoredRequest } from "@/lib/requests-store";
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
  const observedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  const currentIndex = batch.chunks.findIndex((c) => c.status !== "submitted");
  const current = currentIndex >= 0 ? batch.chunks[currentIndex] : undefined;

  // Observe the signing chunk's ceremony: once submitted on-chain, record
  // txHash on the batch so the next chunk unlocks.
  useEffect(() => {
    if (!current?.ceremonyId || current.status !== "signing") return;
    const ceremonyId = current.ceremonyId;
    const index = current.index;
    const unsub = subscribeCeremony(entry.walletHash, ceremonyId, (cer) => {
      if (!cer || cer.status !== "submitted" || !cer.txHash) return;
      const guardKey = `${batch.id}:${index}`;
      if (observedRef.current.has(guardKey)) return;
      observedRef.current.add(guardKey);
      void setChunkSubmitted(entry.walletHash, batch.id, index, cer.txHash).catch(() => {
        observedRef.current.delete(guardKey);
      });
    });
    return unsub;
  }, [entry.walletHash, batch.id, current?.ceremonyId, current?.status, current?.index]);

  async function buildChunk(index: number) {
    setBusy(true);
    setError(null);
    try {
      const chunk = batch.chunks[index]!;
      const walletId = payerId || wallets[0]?.id;
      if (!walletId) throw new Error("no wallet installed — install a CIP-30 wallet first");
      const payouts = chunk.requestIds.map((id) => {
        const r = requestsById.get(id);
        if (!r) throw new Error(`request ${id} not loaded`);
        return { address: r.counterparty.address, amount: r.amount };
      });
      const bw = await BrowserWallet.enable(walletId);
      const provider = createChainProvider();
      const build = await buildSpendTx(
        entry,
        payouts,
        bw as unknown as TxWallet,
        provider,
      );
      const ceremonyId = await createCeremony(entry.walletHash, {
        actionType: "batch-spend",
        teamId: entry.walletHash,
        subject: { requestIds: chunk.requestIds, batchId: batch.id },
        summary: `${build.summary} (chunk ${index + 1}/${batch.chunks.length})`,
        unsignedTx: build.unsignedTx,
        currentTx: build.unsignedTx,
        walletRef: build.walletRef,
        threshold: build.threshold,
        requiredKeyHashes: [],
        createdBy: keyHash,
        memberKeyHashes: memberKeyHashesOf(entry),
      });
      await setChunkCeremony(entry.walletHash, batch.id, index, ceremonyId);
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
                    <option key={w.id} value={w.id}>{w.name} (fee payer)</option>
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
        the previous chunk confirms. Re-running execution cannot re-pay a
        line: DB claim + on-chain period datum both guard it.
      </p>
    </div>
  );
}
