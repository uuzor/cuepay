"use client";

import { use, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BrowserWallet } from "@meshsdk/wallet";
import type { TxWallet } from "@meshsdk/core";
import {
  approvalCount,
  canApprove,
  lovelaceOf,
  requiredApprovals,
} from "cuefinance-off-chain";

import { createCeremony } from "@/lib/ceremonies-store";
import {
  claimRequestsForBatch,
  decideRequestDoc,
  memberKeyHashesOf,
  memberRoleOf,
  submitRequestDoc,
  subscribeRequest,
  teamPolicy,
  unqueueRequestsForBatch,
  voidRequestDoc,
  type StoredRequest,
} from "@/lib/requests-store";
import { buildSpendTx } from "@/lib/spend-execute";
import { useRegistry } from "@/lib/use-registry";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import { createChainProvider } from "@/lib/wizard-execute";

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const entries = useRegistry();
  const [req, setReq] = useState<StoredRequest | null>(null);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [payerId, setPayerId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  const entry = useMemo(
    () => entries.find((e) => e.walletHash === req?.teamId) ?? null,
    [entries, req?.teamId],
  );

  useEffect(() => {
    if (!entry) return;
    return subscribeRequest(entry.walletHash, id, setReq, (msg) =>
      setError(`request subscription failed: ${msg}`),
    );
  }, [entry, id]);

  const required = req && entry ? requiredApprovals(teamPolicy(entry), req) : 0;
  const approvals = req ? approvalCount(req) : 0;
  const myRole = entry && keyHash ? memberRoleOf(entry, keyHash) : "employee";
  const isMaker = !!req && !!keyHash && req.requestedBy === keyHash;
  const canDecide =
    !!req && req.status === "submitted" && !isMaker && keyHash !== null && canApprove(myRole);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "action failed");
    } finally {
      setBusy(false);
    }
  }

  async function execute() {
    if (!entry || !req || !keyHash) return;
    await act(async () => {
      const walletId = payerId || wallets[0]?.id;
      if (!walletId) throw new Error("no wallet installed — install a CIP-30 wallet first");
      const bw = await BrowserWallet.enable(walletId);
      const provider = createChainProvider();
      // Claim FIRST (fresh read inside the transaction), then build from
      // the claimed snapshot — the ceremony pays exactly what was approved.
      const batchId = `batch-${crypto.randomUUID()}`;
      const claimed = await claimRequestsForBatch(entry, [req.id], batchId, keyHash);
      if (!claimed) throw new Error("request could not be claimed (not approved, or already queued)");
      try {
        const snapshot = claimed[0]!;
        const build = await buildSpendTx(
          entry,
          [{ address: snapshot.counterparty.address, amount: snapshot.amount }],
          bw as unknown as TxWallet,
          provider,
        );
        const ceremonyId = await createCeremony(entry.walletHash, {
          actionType: "spend",
          teamId: entry.walletHash,
          subject: { requestIds: [req.id], batchId },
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
        router.push(`/app/ceremony/${ceremonyId}?team=${entry.walletHash}`);
      } catch (e) {
        await unqueueRequestsForBatch(entry.walletHash, [req.id], batchId, keyHash).catch(() => {});
        throw e;
      }
    });
  }

  if (!entry) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) return <p className="text-sm text-[#737871]">Connect your wallet and sign in to view this request.</p>;
  if (!req) return <p className="text-sm text-[#737871]">Loading request…</p>;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl font-medium">{req.counterparty.label}</h2>
            <p className="mt-1 text-sm text-[#737871]">
              {req.kind} · {req.status} · {fmtAda(lovelaceOf(req.amount))}
            </p>
            <p className="mt-1 font-mono text-[11px] text-[#737871]">{req.counterparty.address}</p>
            {req.memo && <p className="mt-2 text-sm">{req.memo}</p>}
            {req.tag && <p className="text-xs text-[#737871]">#{req.tag}</p>}
          </div>
          <span className="rounded-full bg-[#eef3e6] px-3 py-1 text-xs font-medium capitalize">
            {approvals}/{required} approvals
          </span>
        </div>
        {req.executedTxHash && (
          <p className="mt-3 font-mono text-xs text-[#737871]">executed: {req.executedTxHash}</p>
        )}
        {error && <p className="mt-3 text-sm text-[#b3261e]">{error}</p>}

        <div className="mt-5 flex flex-wrap gap-2">
          {req.status === "draft" && isMaker && (
            <button disabled={busy} onClick={() => void act(() => submitRequestDoc(entry, req.id, keyHash))} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              Submit for approval
            </button>
          )}
          {canDecide && (
            <>
              <input
                className="rounded-lg border border-[#d8ddd4] px-3 py-2 text-sm"
                placeholder="reason (for reject)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    decideRequestDoc(entry, req.id, {
                      approverKeyHash: keyHash,
                      role: myRole,
                      at: Date.now(),
                      decision: "approve",
                    }),
                  )
                }
                className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Approve
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    decideRequestDoc(entry, req.id, {
                      approverKeyHash: keyHash,
                      role: myRole,
                      at: Date.now(),
                      decision: "reject",
                      reason: reason.trim() || undefined,
                    }),
                  )
                }
                className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50"
              >
                Reject
              </button>
            </>
          )}
          {isMaker && (req.status === "draft" || req.status === "submitted") && (
            <button disabled={busy} onClick={() => void act(() => voidRequestDoc(entry, req.id, keyHash))} className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50">
              Void
            </button>
          )}
        </div>

        {req.status === "approved" && (
          <div className="mt-6 rounded-xl bg-[#f7f9f4] p-4">
            <p className="text-sm font-medium">Execute this payment</p>
            <p className="mt-1 text-xs text-[#737871]">
              Builds the spend from live chain state and opens a signing
              ceremony. The fee-payer wallet below signs first; quorum
              members then sign in the ceremony (each in their own browser).
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <select
                className="rounded-lg border border-[#d8ddd4] bg-white px-2 py-2 text-sm"
                value={payerId || wallets[0]?.id || ""}
                onChange={(e) => setPayerId(e.target.value)}
                aria-label="Fee payer wallet"
              >
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>{w.name} (fee payer)</option>
                ))}
              </select>
              <button disabled={busy} onClick={() => void execute()} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {busy ? "Building…" : "Build & open signing ceremony"}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h3 className="font-medium">Timeline</h3>
        <ul className="mt-3 space-y-2 text-sm">
          {req.history.map((h, i) => (
            <li key={i} className="flex gap-3">
              <span className="font-mono text-[11px] text-[#737871]">{new Date(h.at).toLocaleString()}</span>
              <span className="font-medium capitalize">{h.event}</span>
              <span className="text-[#737871]">{h.by.slice(0, 10)}… {h.detail ?? ""}</span>
            </li>
          ))}
          {req.approvals.map((a, i) => (
            <li key={`a${i}`} className="flex gap-3">
              <span className="font-mono text-[11px] text-[#737871]">{new Date(a.at).toLocaleString()}</span>
              <span className="font-medium capitalize">{a.decision}d</span>
              <span className="text-[#737871]">
                {a.approverKeyHash.slice(0, 10)}… ({a.role}) {a.reason ?? ""}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-[#737871]">
          Workspace approvals are workflow state. Funds move only when the
          on-chain quorum signs the ceremony transaction.
        </p>
      </div>
    </div>
  );
}
