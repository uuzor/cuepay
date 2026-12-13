"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DepositDialog } from "@/components/wallets/deposit-dialog";
import { WalletCard } from "@/components/wallets/wallet-card";
import { WalletDetail } from "@/components/wallets/wallet-detail";
import { loadEntries, saveEntries, type RegistryEntry } from "@/lib/deployments-store";
import { syncLocalEntries } from "@/lib/teams-store";
import { buildWalletView, fetchWalletView, type WalletView } from "@/lib/onchain-reads";
import { createChainProvider, INDEXER_URL, type ChainProvider } from "@/lib/wizard-execute";

export default function WalletsPage() {
  const [entries, setEntries] = useState<RegistryEntry[]>([]);
  const [views, setViews] = useState<Record<string, WalletView>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [depositOpen, setDepositOpen] = useState(false);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const providerRef = useRef<ChainProvider | null>(null);
  if (!providerRef.current) providerRef.current = createChainProvider();

  const refresh = useCallback(async (list: RegistryEntry[]) => {
    const provider = providerRef.current!;
    const results = await Promise.all(
      list.map(async (entry) => {
        try {
          return [entry.walletAddress, await fetchWalletView(provider, entry)] as const;
        } catch {
          return [entry.walletAddress, buildWalletView(entry, null, null, new Map())] as const;
        }
      }),
    );
    setViews(Object.fromEntries(results));
    setLoading(false);
  }, []);

  useEffect(() => {
    const list = loadEntries();
    setEntries(list);
    if (list.length > 0) setSelectedId((cur) => cur ?? list[0]!.walletAddress);
    setLoading(false);
    void refresh(list).catch(() =>
      setError(`Could not reach chain at ${INDEXER_URL} — check the devnet is running.`),
    );
    // Signed-in? Pull this wallet's Firestore teams down (and push any
    // local-only teams up), then persist the merged registry locally.
    void (async () => {
      try {
        const merged = await syncLocalEntries(list);
        if (merged) {
          saveEntries(merged);
          setEntries(merged);
          setSelectedId((cur) => cur ?? merged[0]?.walletAddress ?? null);
          void refresh(merged).catch(() => {});
        }
      } catch {
        // Local registry remains the fallback.
      }
    })();
    const t = setInterval(() => void refresh(loadEntries()), 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  const selected = useMemo(
    () => views[selectedId ?? ""] ?? null,
    [views, selectedId],
  );
  const totalLovelace = useMemo(
    () => Object.values(views).reduce((s, v) => s + (v.found ? v.lovelace : 0n), 0n),
    [views],
  );

  return (
    <main className="min-h-screen bg-[#f4f6f1]">
      <div className="mx-auto max-w-6xl px-6 py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
              Workspace · protected by quorum
            </p>
            <h1 className="mt-2 font-serif text-4xl font-medium tracking-tight text-[#163300]">Wallets</h1>
            <p className="mt-2 text-sm tabular-nums text-[#737871]">
              {entries.length} wallet{entries.length === 1 ? "" : "s"} ·{" "}
              {(totalLovelace / 1_000_000n).toString()} ADA total (live)
            </p>
          </div>
          <Link
            href="/wizard"
            className="rounded-full bg-[#163300] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#1e4400]"
          >
            + New wallet
          </Link>
        </div>

        {error && (
          <p className="mt-6 rounded-[14px] bg-red-50 px-4 py-3 text-sm text-[#e5484d]">{error}</p>
        )}
        {lastTx && (
          <p className="mt-6 rounded-[14px] bg-green-50 px-4 py-3 text-sm text-[#16a34a]">
            Deposit confirmed · tx <span className="font-mono">{lastTx.slice(0, 16)}…</span>
          </p>
        )}

        {loading ? (
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-44 animate-pulse rounded-[22px] bg-white" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <div className="mx-auto mt-16 max-w-md rounded-[28px] border border-[#e4e7e2] bg-white p-8 text-center shadow-card">
            <p className="text-xs font-medium tracking-[0.18em] text-[#737871] uppercase">No wallets yet</p>
            <h2 className="mt-3 font-serif text-3xl font-medium text-[#163300]">Create your first wallet</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#737871]">
              The 4-step wizard deploys the settings instance and wallet
              on-chain — deposits are the only way value enters.
            </p>
            <Link
              href="/wizard"
              className="mt-6 inline-block rounded-full bg-[#163300] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#1e4400]"
            >
              Start wallet wizard
            </Link>
          </div>
        ) : (
          <div className="mt-8 grid items-start gap-6 lg:grid-cols-[380px_1fr]">
            <div className="space-y-3">
              {entries.map((e) => {
                const v = views[e.walletAddress];
                return (
                  <WalletCard
                    key={e.walletAddress}
                    view={v ?? buildWalletView(e, null, null, new Map())}
                    selected={selectedId === e.walletAddress}
                    onSelect={() => setSelectedId(e.walletAddress)}
                  />
                );
              })}
            </div>
            {selected ? (
              <WalletDetail view={selected} onDeposit={() => setDepositOpen(true)} />
            ) : (
              <div className="rounded-[28px] border border-dashed border-[#c9cdc6] bg-white/60 p-10 text-center text-sm text-[#737871]">
                Select a wallet to see balances, quorum and policy.
              </div>
            )}
          </div>
        )}
      </div>

      {depositOpen && selected && (
        <DepositDialog
          walletAddress={selected.entry.walletAddress}
          provider={providerRef.current}
          onClose={() => setDepositOpen(false)}
          onDeposited={(txHash) => {
            setDepositOpen(false);
            setLastTx(txHash);
            void refresh(loadEntries());
          }}
        />
      )}
    </main>
  );
}
