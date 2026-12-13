"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { approvalCount, canApprove, lovelaceOf, requiredApprovals } from "cuefinance-off-chain";

import {
  decideRequestDoc,
  memberRoleOf,
  subscribeRequests,
  teamPolicy,
  type StoredRequest,
} from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function ApprovalsPage() {
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [requests, setRequests] = useState<StoredRequest[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeRequests(team.walletHash, keyHash, setRequests);
  }, [team, keyHash]);

  const myRole = team && keyHash ? memberRoleOf(team, keyHash) : "employee";
  const actionable = useMemo(() => {
    if (!team || !keyHash || !canApprove(myRole)) return [];
    return requests.filter(
      (r) =>
        r.status === "submitted" &&
        r.requestedBy !== keyHash &&
        !r.approvals.some((a) => a.approverKeyHash === keyHash),
    );
  }, [requests, team, keyHash, myRole]);

  async function decide(req: StoredRequest, decision: "approve" | "reject") {
    if (!team || !keyHash) return;
    let reason: string | undefined;
    if (decision === "reject") {
      const entered = window.prompt("Rejection reason (optional)");
      if (entered === null) return; // cancelled — do not reject
      reason = entered.trim() || undefined;
    }
    setBusyId(req.id);
    try {
      await decideRequestDoc(team, req.id, {
        approverKeyHash: keyHash,
        role: myRole,
        at: Date.now(),
        decision,
        reason,
      });
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "decision failed");
    } finally {
      setBusyId(null);
    }
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        Connect your wallet and sign in (top right) to load your approval inbox.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-[#737871]">
        Showing submitted requests you are eligible to decide (role: {myRole}).
        Your own requests never appear here — maker–checker is enforced in
        policy and by on-chain quorum at execution.
      </p>
      <div className="overflow-hidden rounded-2xl border border-[#e4e7e2] bg-white">
        {actionable.length === 0 ? (
          <p className="p-6 text-sm text-[#737871]">All caught up — nothing needs your decision.</p>
        ) : (
          <ul className="divide-y divide-[#eef0ea]">
            {actionable.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <span className="min-w-0">
                  <Link href={`/app/requests/${r.id}`} className="font-medium underline-offset-2 hover:underline">
                    {r.counterparty.label}
                  </Link>
                  <span className="block text-xs text-[#737871]">
                    {r.kind} · {fmtAda(lovelaceOf(r.amount))} ·{" "}
                    {approvalCount(r)}/
                    {requiredApprovals(teamPolicy(team), r)} approvals
                  </span>
                </span>
                <span className="flex gap-2">
                  <button
                    disabled={busyId === r.id}
                    onClick={() => void decide(r, "approve")}
                    className="rounded-full bg-[#163300] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    disabled={busyId === r.id}
                    onClick={() => void decide(r, "reject")}
                    className="rounded-full border border-[#d8ddd4] px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                  >
                    Reject
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
