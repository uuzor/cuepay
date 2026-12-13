"use client";

import { use, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { BrowserWallet } from "@meshsdk/wallet";
import { deserializeAddress } from "@meshsdk/core";

import {
  appendSignature,
  ceremonyQuorumMet,
  finalizeCeremony,
  subscribeCeremony,
  voidCeremony,
  type StoredCeremony,
} from "@/lib/ceremonies-store";
import { markRequestsExecuted } from "@/lib/requests-store";
import { fetchWalletUtxo } from "@/lib/spend-execute";
import { useRegistry } from "@/lib/use-registry";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import {
  createChainProvider,
  submitSigned,
  waitForTxOnChain,
} from "@/lib/wizard-execute";

export default function CeremonyPage({
  params,
}: {
  params: Promise<{ ceremonyId: string }>;
}) {
  const { ceremonyId } = use(params);
  const router = useRouter();
  const entries = useRegistry();
  const [teamId, setTeamId] = useState<string>("");
  const [ceremony, setCeremony] = useState<StoredCeremony | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneTx, setDoneTx] = useState<string | null>(null);

  useEffect(() => {
    setTeamId(new URLSearchParams(window.location.search).get("team") ?? "");
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  useEffect(() => {
    if (!teamId) return;
    return subscribeCeremony(teamId, ceremonyId, setCeremony);
  }, [teamId, ceremonyId]);

  const entry = useMemo(
    () => entries.find((e) => e.walletHash === ceremony?.teamId) ?? null,
    [entries, ceremony?.teamId],
  );

  const signedCount = ceremony ? Object.keys(ceremony.signatures).length : 0;
  const quorumMet = ceremony ? ceremonyQuorumMet(ceremony) : false;

  async function sign(walletId: string) {
    if (!ceremony || !teamId) return;
    setBusy(true);
    setError(null);
    try {
      const bw = await BrowserWallet.enable(walletId);
      const addr = await bw.getChangeAddress();
      const hash = deserializeAddress(addr).pubKeyHash;
      if (!hash) throw new Error("connected wallet has no payment key hash");
      if (!ceremony.memberKeyHashes.includes(hash)) {
        throw new Error("this wallet is not a member of this team");
      }
      if (ceremony.signatures[hash]) throw new Error("this key already signed");
      const partial = await bw.signTx(ceremony.currentTx, true);
      await appendSignature(teamId, ceremonyId, hash, partial);
    } catch (e) {
      setError(e instanceof Error ? e.message : "signing failed");
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!ceremony || !teamId || !entry) return;
    setBusy(true);
    setError(null);
    try {
      const provider = createChainProvider();
      // Contract-first revalidation: the wallet UTxO the tx spends must
      // still be live, or signatures were collected for a stale state.
      const fresh = await fetchWalletUtxo(provider, entry);
      const freshRef = `${fresh.input.txHash}#${fresh.input.outputIndex}`;
      if (freshRef !== ceremony.walletRef) {
        await voidCeremony(teamId, ceremonyId, "wallet UTxO moved since build — rebuild required");
        throw new Error("Wallet state changed since this ceremony was built. It has been voided — rebuild from the request page.");
      }
      const txHash = await submitSigned(provider, ceremony.currentTx);
      await waitForTxOnChain(provider, txHash);
      await finalizeCeremony(teamId, ceremonyId, txHash);
      const me = await currentWalletKeyHash();
      if (ceremony.subject.requestIds.length > 0) {
        await markRequestsExecuted(
          teamId,
          ceremony.subject.requestIds,
          ceremony.subject.batchId ?? "",
          txHash,
          me ?? ceremony.createdBy,
        );
      }
      setDoneTx(txHash);
    } catch (e) {
      setError(e instanceof Error ? e.message : "submission failed");
    } finally {
      setBusy(false);
    }
  }

  if (!teamId) return <p className="text-sm text-[#737871]">Missing team context in URL.</p>;
  if (!ceremony) return <p className="text-sm text-[#737871]">Loading ceremony…</p>;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
          Signing ceremony · {ceremony.actionType}
        </p>
        <h2 className="mt-2 font-serif text-2xl font-medium">{ceremony.summary}</h2>
        <p className="mt-2 text-sm text-[#737871]">
          Status: <span className="font-medium capitalize text-[#163300]">{ceremony.status}</span>
          {" · "}
          {signedCount}/{ceremony.threshold} signatures
          {ceremony.requiredKeyHashes.length > 0 &&
            ` · required keys: ${ceremony.requiredKeyHashes.map((k) => k.slice(0, 8) + "…").join(", ")}`}
        </p>
        {ceremony.status === "void" && (
          <p className="mt-3 text-sm text-[#b3261e]">Voided: {ceremony.voidReason ?? "unknown"}</p>
        )}
        {ceremony.txHash && (
          <p className="mt-3 font-mono text-xs text-[#737871]">tx: {ceremony.txHash}</p>
        )}
        {doneTx && !ceremony.txHash && (
          <p className="mt-3 font-mono text-xs text-[#163300]">submitted: {doneTx}</p>
        )}
        {error && <p className="mt-3 text-sm text-[#b3261e]">{error}</p>}

        <div className="mt-5">
          <h3 className="text-sm font-medium">Signers</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {(entry?.members ?? []).map((m) => {
              const kh = m.keyHash ?? "";
              const signed = !!ceremony.signatures[kh];
              const required = ceremony.requiredKeyHashes.includes(kh);
              return (
                <li key={m.label + kh} className="flex items-center justify-between rounded-lg bg-[#f7f9f4] px-3 py-2">
                  <span>
                    {m.label}
                    <span className="ml-2 font-mono text-[11px] text-[#737871]">{kh.slice(0, 10)}…</span>
                    {required && <span className="ml-2 text-[11px] font-medium text-[#163300]">required</span>}
                  </span>
                  <span className={signed ? "font-medium text-[#163300]" : "text-[#737871]"}>
                    {signed ? "✓ signed" : "awaiting"}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        {ceremony.status === "collecting" && (
          <div className="mt-6">
            <p className="text-sm font-medium">Sign with your wallet</p>
            <p className="mt-1 text-xs text-[#737871]">
              Each member signs the same transaction (partial signing — your
              wallet adds its witness; nothing is assembled or spendable
              until quorum signs and someone submits).
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {wallets.map((w) => (
                <button
                  key={w.id}
                  disabled={busy}
                  onClick={() => void sign(w.id)}
                  className="rounded-full border border-[#163300] px-4 py-2 text-sm font-medium disabled:opacity-50"
                >
                  Sign with {w.name}
                </button>
              ))}
              {wallets.length === 0 && (
                <p className="text-sm text-[#737871]">No CIP-30 wallet detected in this browser.</p>
              )}
            </div>
            {quorumMet && (
              <button
                disabled={busy}
                onClick={() => void submit()}
                className="mt-4 w-full rounded-full bg-[#163300] px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy ? "Submitting…" : "Assemble & submit transaction"}
              </button>
            )}
          </div>
        )}

        {ceremony.status === "submitted" && (
          <button
            onClick={() => router.push("/app/requests")}
            className="mt-5 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white"
          >
            Back to requests
          </button>
        )}
        <p className="mt-4 text-xs text-[#737871]">
          Collected signatures are workspace state — the contract verifies
          them on-chain at submission. If the wallet state changed, this
          ceremony voids and must be rebuilt.
        </p>
      </div>
    </div>
  );
}
