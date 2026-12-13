"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { lovelaceOf, requiredApprovals } from "cuefinance-off-chain";

import {
  subscribeRequests,
  teamPolicy,
  type StoredRequest,
} from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

const TABS = ["all", "draft", "submitted", "approved", "queued", "executed", "rejected"] as const;
type Tab = (typeof TABS)[number];

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function RequestsPage() {
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [requests, setRequests] = useState<StoredRequest[]>([]);
  const [tab, setTab] = useState<Tab>("all");

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeRequests(team.walletHash, keyHash, setRequests);
  }, [team, keyHash]);

  const visible = useMemo(() => {
    if (!team) return [];
    return requests.filter((r) => {
      if (tab === "all") return true;
      if (tab === "rejected") return r.status === "rejected" || r.status === "void";
      return r.status === tab;
    });
  }, [requests, tab, team]);

  if (!team) {
    return <p className="text-sm text-[#737871]">No team selected. Create a wallet first.</p>;
  }
  if (!keyHash) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        Connect your wallet and sign in (top right) to load this team's requests.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-full px-3 py-1.5 text-xs font-medium capitalize ${
                tab === t ? "bg-[#163300] text-white" : "border border-[#d8ddd4] bg-white"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <Link href="/app/requests/new" className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white">
          New request
        </Link>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[#e4e7e2] bg-white">
        {visible.length === 0 ? (
          <p className="p-6 text-sm text-[#737871]">No requests in this state yet.</p>
        ) : (
          <ul className="divide-y divide-[#eef0ea]">
            {visible.map((r) => (
              <li key={r.id}>
                <Link href={`/app/requests/${r.id}`} className="flex items-center justify-between gap-4 px-5 py-3 hover:bg-[#f7f9f4]">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.counterparty.label}</span>
                    <span className="block text-xs text-[#737871]">
                      {r.kind} · {r.status}
                      {r.status === "submitted" &&
                        ` · ${r.approvals.filter((a) => a.decision === "approve").length}/${requiredApprovals(teamPolicy(team), r)} approvals`}
                      {r.tag ? ` · #${r.tag}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-medium tabular-nums">{fmtAda(lovelaceOf(r.amount))}</span>
                    <span className="block font-mono text-[11px] text-[#737871]">
                      {new Date(r.createdAt).toLocaleDateString()}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
