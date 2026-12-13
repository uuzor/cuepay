"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { approvalCount, lovelaceOf, requiredApprovals } from "cuefinance-off-chain";

import { createBatchForRequests } from "@/lib/batches-store";
import {
  requestToDomain,
  subscribeRequests,
  teamPolicy,
  type StoredRequest,
} from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import { createChainProvider } from "@/lib/wizard-execute";

const TABS = ["all", "draft", "submitted", "approved", "queued", "executed", "rejected"] as const;
type Tab = (typeof TABS)[number];

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function RequestsPage() {
  const router = useRouter();
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [requests, setRequests] = useState<StoredRequest[]>([]);
  const [tab, setTab] = useState<Tab>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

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

  async function createBatchFromSelection() {
    if (!team || !keyHash) return;
    setBatchBusy(true);
    setBatchError(null);
    try {
      const domain = requests.filter((r) => selected.has(r.id)).map(requestToDomain);
      const result = await createBatchForRequests(team, domain, keyHash, { onlyIds: selected, provider: createChainProvider() });
      if (!result) throw new Error("Nothing eligible — selected lines must be approved and not yet queued.");
      if (result.skipped.length > 0) {
        window.alert(
          `Batch created skipping ${result.skipped.length} line(s):\n${result.skipped.map((s) => `• ${s.requestId.slice(0, 24)}… — ${s.reason}`).join("\n")}`,
        );
      }
      router.push(`/app/batches/${result.batch.id}?team=${team.walletHash}`);
    } catch (e) {
      setBatchError(e instanceof Error ? e.message : "batch creation failed");
    } finally {
      setBatchBusy(false);
    }
  }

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
              onClick={() => {
                setTab(t);
                setSelected(new Set());
              }}
              className={`rounded-full px-3 py-1.5 text-xs font-medium capitalize ${
                tab === t ? "bg-[#163300] text-white" : "border border-[#d8ddd4] bg-white"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
        <span className="flex items-center gap-2">
          {selected.size > 0 && (
            <button
              disabled={batchBusy}
              onClick={() => void createBatchFromSelection()}
              className="rounded-full border border-[#163300] px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {batchBusy ? "Claiming…" : `Batch execute (${selected.size})`}
            </button>
          )}
          <Link href="/app/requests/new" className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white">
            New request
          </Link>
        </span>
      </div>
      {batchError && <p className="text-sm text-[#b3261e]">{batchError}</p>}

      <div className="overflow-hidden rounded-2xl border border-[#e4e7e2] bg-white">
        {visible.length === 0 ? (
          <p className="p-6 text-sm text-[#737871]">No requests in this state yet.</p>
        ) : (
          <ul className="divide-y divide-[#eef0ea]">
            {visible.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-5 py-3 hover:bg-[#f7f9f4]">
                {r.status === "approved" && (
                  <input
                    type="checkbox"
                    aria-label={`select ${r.counterparty.label}`}
                    checked={selected.has(r.id)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(r.id);
                      else next.delete(r.id);
                      setSelected(next);
                    }}
                  />
                )}
                <Link href={`/app/requests/${r.id}`} className="flex flex-1 items-center justify-between gap-4">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.counterparty.label}</span>
                    <span className="block text-xs text-[#737871]">
                      {r.kind} · {r.status}
                      {r.status === "submitted" &&
                        ` · ${approvalCount(r)}/${requiredApprovals(teamPolicy(team), r)} approvals`}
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
