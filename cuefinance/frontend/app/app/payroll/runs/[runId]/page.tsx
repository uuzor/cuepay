"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { approvalCount, isApproved, lovelaceOf, requiredApprovals } from "cuefinance-off-chain";

import { BatchPanel } from "@/components/batch-panel";
import {
  createBatchForRequests,
  subscribeBatchByRun,
  type BatchDoc,
} from "@/lib/batches-store";
import {
  requestToDomain,
  submitRequestDoc,
  subscribeRequests,
  teamPolicy,
  type StoredRequest,
} from "@/lib/requests-store";
import { createChainProvider } from "@/lib/wizard-execute";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function PayrollRunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = use(params);
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [requests, setRequests] = useState<StoredRequest[]>([]);
  const [batch, setBatch] = useState<BatchDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
    try {
      const flash = sessionStorage.getItem("cuefinance-payroll-flash");
      if (flash) {
        setError(flash);
        sessionStorage.removeItem("cuefinance-payroll-flash");
      }
    } catch {
      // storage unavailable
    }
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeRequests(team.walletHash, keyHash, setRequests);
  }, [team, keyHash]);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeBatchByRun(team.walletHash, runId, keyHash, setBatch);
  }, [team, keyHash, runId]);

  const lines = useMemo(
    () => requests.filter((r) => r.payrollRunId === runId),
    [requests, runId],
  );
  const requestsById = useMemo(
    () => new Map(requests.map((r) => [r.id, r])),
    [requests],
  );
  const totals = useMemo(() => {
    const m = new Map<string, bigint>();
    for (const r of lines) {
      for (const a of r.amount) m.set(a.unit, (m.get(a.unit) ?? 0n) + BigInt(a.quantity));
    }
    return [...m.entries()];
  }, [lines]);

  const policy = team ? teamPolicy(team) : { defaultApprovals: 1 };
  const allApproved =
    lines.length > 0 &&
    lines.every((r) => r.status === "approved" && isApproved(requestToDomain(r), policy));
  const drafts = lines.filter((r) => r.status === "draft");

  async function submitAll() {
    if (!team || !keyHash) return;
    setBusy(true);
    setError(null);
    let failed = 0;
    for (const r of drafts) {
      try {
        await submitRequestDoc(team, r.id, keyHash);
      } catch {
        failed++;
      }
    }
    if (failed > 0) setError(`${failed} line(s) could not be submitted — check each line on its detail page.`);
    setBusy(false);
  }

  async function executeBatch() {
    if (!team || !keyHash) return;
    setBusy(true);
    setError(null);
    try {
      const result = await createBatchForRequests(
        team,
        lines.map(requestToDomain),
        keyHash,
        { payrollRunId: runId, provider: createChainProvider() },
      );
      if (!result) {
        throw new Error("Nothing eligible to execute (lines must be approved and not yet queued).");
      }
      setBatch(result.batch);
      if (result.skipped.length > 0) {
        setError(
          `Batch planned skipping ${result.skipped.length} line(s): ${[...new Set(result.skipped.map((s) => s.reason))].join("; ")}. Skipped lines stay approved for a later period.`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "batch creation failed");
    } finally {
      setBusy(false);
    }
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) return <p className="text-sm text-[#737871]">Connect your wallet and sign in to view this run.</p>;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
          Payroll run
        </p>
        <h2 className="mt-1 font-serif text-2xl font-medium">{runId}</h2>
        <p className="mt-1 text-sm text-[#737871]">
          {lines.length} line(s) · totals:{" "}
          {totals.map(([unit, q]) => (unit === "lovelace" ? fmtAda(q) : `${q} ${unit.slice(0, 12)}…`)).join(" · ") || "—"}
        </p>
        {error && <p className="mt-2 text-sm text-[#b3261e]">{error}</p>}
        <ul className="mt-4 divide-y divide-[#eef0ea]">
          {lines.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <Link href={`/app/requests/${r.id}`} className="font-medium underline-offset-2 hover:underline">
                {r.counterparty.label}
              </Link>
              <span className="text-[#737871]">
                {fmtAda(lovelaceOf(r.amount))} · {r.status} ·{" "}
                {approvalCount(requestToDomain(r))}/
                {requiredApprovals(teamPolicy(team), r)} approvals
              </span>
            </li>
          ))}
        </ul>
        {lines.length === 0 && <p className="mt-3 text-sm text-[#737871]">No lines found for this run yet.</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          {drafts.length > 0 && (
            <button disabled={busy} onClick={() => void submitAll()} className="rounded-full border border-[#163300] px-4 py-2 text-sm font-medium disabled:opacity-50">
              {busy ? "Submitting…" : `Submit ${drafts.length} draft line(s)`}
            </button>
          )}
          {allApproved && !batch && (
            <button disabled={busy} onClick={() => void executeBatch()} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {busy ? "Claiming…" : "Claim & plan batch execution"}
            </button>
          )}
          {!allApproved && lines.length > 0 && (
            <p className="text-sm text-[#737871]">
              Execution unlocks when every line is approved (approvers decide in the Approvals inbox).
            </p>
          )}
        </div>
      </div>

      {batch && (
        <BatchPanel entry={team} batch={batch} requestsById={requestsById} keyHash={keyHash} />
      )}
    </div>
  );
}
