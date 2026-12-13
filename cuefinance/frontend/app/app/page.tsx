"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { canApprove, lovelaceOf } from "cuefinance-off-chain";

import { fetchWalletView, type WalletView } from "@/lib/onchain-reads";
import {
  memberRoleOf,
  subscribeRequests,
  type StoredRequest,
} from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import { createChainProvider } from "@/lib/wizard-execute";

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function OverviewPage() {
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [view, setView] = useState<WalletView | null>(null);
  const [requests, setRequests] = useState<StoredRequest[]>([]);
  const [keyHash, setKeyHash] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team) return;
    let cancelled = false;
    void (async () => {
      try {
        const v = await fetchWalletView(createChainProvider(), team);
        if (!cancelled) setView(v);
      } catch {
        // Chain unreachable — balances show as unavailable below.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [team]);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeRequests(team.walletHash, keyHash, setRequests);
  }, [team, keyHash]);

  const pendingMine = useMemo(() => {
    if (!team || !keyHash) return [];
    const role = memberRoleOf(team, keyHash);
    if (!canApprove(role)) return [];
    return requests.filter(
      (r) =>
        r.status === "submitted" &&
        r.requestedBy !== keyHash &&
        !r.approvals.some((a) => a.approverKeyHash === keyHash),
    );
  }, [requests, team, keyHash]);

  const recentExecuted = useMemo(
    () => requests.filter((r) => r.status === "executed").slice(0, 5),
    [requests],
  );

  if (!team) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-8">
        <h2 className="font-serif text-2xl font-medium">No team yet</h2>
        <p className="mt-2 text-sm text-[#737871]">
          Create a workspace with the wizard — members, quorum and wallet are
          deployed on-chain, then sync here after wallet sign-in.
        </p>
        <Link
          href="/wizard"
          className="mt-4 inline-block rounded-full bg-[#163300] px-5 py-2.5 text-sm font-medium text-white"
        >
          Create a wallet
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
          <p className="text-xs font-medium tracking-[0.18em] text-[#737871] uppercase">
            Wallet balance (live)
          </p>
          <p className="mt-2 text-3xl font-medium tabular-nums">
            {view ? fmtAda(view.lovelace) : "—"}
          </p>
          <p className="mt-1 font-mono text-[11px] text-[#737871]">
            {team.walletAddress.slice(0, 22)}…
          </p>
          <p className="mt-1 text-xs text-[#737871]">
            {view?.found ? "From chain" : "Reading chain…"}
          </p>
        </div>
        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
          <p className="text-xs font-medium tracking-[0.18em] text-[#737871] uppercase">
            Needs your approval
          </p>
          <p className="mt-2 text-3xl font-medium tabular-nums">{pendingMine.length}</p>
          <Link href="/app/approvals" className="mt-1 inline-block text-sm font-medium text-[#163300] underline">
            Open approvals inbox
          </Link>
        </div>
        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
          <p className="text-xs font-medium tracking-[0.18em] text-[#737871] uppercase">
            Quorum (on-chain)
          </p>
          <p className="mt-2 text-3xl font-medium tabular-nums">
            {view?.config
              ? `${view.config.threshold}-of-${view.config.members.length}`
              : `${team.threshold}-of-${team.members.length}`}
          </p>
          <p className="mt-1 text-xs text-[#737871]">
            {view?.config ? "Live settings config" : "Registry copy — connecting…"}
          </p>
        </div>
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
        <h2 className="font-medium">Move money</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <Link href="/app/requests/new" className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white">
            New payment request
          </Link>
          <Link href="/app/payroll" className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium">
            Run payroll
          </Link>
          <Link href="/app/invoices/new" className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium">
            Create invoice
          </Link>
          <Link href="/wallets" className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium">
            Deposit
          </Link>
        </div>
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
        <h2 className="font-medium">Recent executions</h2>
        {recentExecuted.length === 0 ? (
          <p className="mt-2 text-sm text-[#737871]">Nothing executed yet. Approved requests you execute will appear here with their tx hash.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#eef0ea]">
            {recentExecuted.map((r) => (
              <li key={r.id} className="flex items-center justify-between py-2 text-sm">
                <span>
                  <span className="font-medium">{r.counterparty.label}</span>{" "}
                  <span className="text-[#737871]">· {fmtAda(lovelaceOf(r.amount))}</span>
                </span>
                <span className="font-mono text-[11px] text-[#737871]">
                  {(r.executedTxHash ?? "").slice(0, 12)}…
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
