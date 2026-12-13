"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BrowserWallet } from "@meshsdk/wallet";
import { deserializeAddress } from "@meshsdk/core";
import { doc, getDoc } from "firebase/firestore";

import {
  appendSignature,
  ceremonyQuorumMet,
  finalizeCeremony,
  forceVoidSubmitting,
  recordSubmittedTx,
  subscribeCeremony,
  txBodyHex,
  voidCeremony,
  type StoredCeremony,
} from "@/lib/ceremonies-store";
import { clientAuth, clientDb } from "@/lib/firebase";
import { loadEntries, saveEntries } from "@/lib/deployments-store";
import { syncTeamToFirestore } from "@/lib/teams-store";
import {
  markRequestsExecuted,
  unqueueRequestsForBatch,
} from "@/lib/requests-store";
import { fetchWalletUtxo } from "@/lib/spend-execute";
import { useRegistry } from "@/lib/use-registry";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import {
  createChainProvider,
  submitSigned,
  waitForTxOnChain,
} from "@/lib/wizard-execute";

async function readFreshCeremony(teamId: string, id: string): Promise<StoredCeremony | null> {
  const snap = await getDoc(doc(clientDb(), "teams", teamId, "ceremonies", id));
  return snap.exists() ? ({ ...(snap.data() as StoredCeremony), id: snap.id }) : null;
}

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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const recoveredRef = useRef<string>("");
  const postHookRef = useRef<string>("");

  /** Post-finalize side effects keyed by action type (idempotent per ceremony). */
  async function postFinalizeHooks(cer: StoredCeremony) {
    const guard = `${cer.id}:${cer.actionType}`;
    if (postHookRef.current === guard) return;
    postHookRef.current = guard;
    try {
      if (cer.actionType === "settings-apply") {
        const token = (await clientAuth().currentUser?.getIdToken()) ?? null;
        if (!token) throw new Error("no wallet session to authorize membership sync");
        const res = await fetch("/api/team-membership-sync", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ ceremonyId: cer.id, teamId }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          members?: { label: string; address: string; keyHash: string; role: string }[];
          config?: { threshold: number };
        };
        if (!res.ok) throw new Error(data.error ?? "membership sync failed");
        if (data.members && data.config) {
          saveEntries(
            loadEntries().map((e) =>
              e.walletHash === teamId
                ? { ...e, members: data.members!, threshold: data.config!.threshold }
                : e,
            ),
          );
        }
        setNotice("Governance applied on-chain and workspace membership synced.");
      } else if (cer.actionType === "update-allowlist" && cer.newAllowlistRecipients && entry) {
        const updated = { ...entry, allowlistRecipients: cer.newAllowlistRecipients };
        saveEntries(loadEntries().map((e) => (e.walletHash === teamId ? updated : e)));
        await syncTeamToFirestore(updated).catch(() => {});
        setNotice("Allowlist updated on-chain and recorded in the workspace.");
      } else if (cer.actionType === "close-wallet" && entry) {
        const updated = { ...entry, status: "closed" as const };
        saveEntries(loadEntries().map((e) => (e.walletHash === teamId ? updated : e)));
        await syncTeamToFirestore(updated).catch(() => {});
        setNotice("Wallet closed on-chain; workspace entry marked closed.");
      }
    } catch (e) {
      setNotice(
        `Transaction is on-chain, but a workspace follow-up failed (${e instanceof Error ? e.message : "unknown"}) — retry by reopening this ceremony.`,
      );
    }
  }

  useEffect(() => {
    setTeamId(new URLSearchParams(window.location.search).get("team") ?? "");
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  useEffect(() => {
    if (!teamId) return;
    return subscribeCeremony(
      teamId,
      ceremonyId,
      (c) => {
        if (c && c.teamId !== teamId) {
          setLoadError("ceremony team mismatch — refusing to load");
          return;
        }
        setCeremony(c);
      },
      (msg) => setLoadError(msg),
    );
  }, [teamId, ceremonyId]);

  const entry = useMemo(
    () => entries.find((e) => e.walletHash === ceremony?.teamId) ?? null,
    [entries, ceremony?.teamId],
  );

  const signedCount = ceremony ? Object.keys(ceremony.signatures).length : 0;
  const quorumMet = ceremony ? ceremonyQuorumMet(ceremony) : false;
  const expired =
    !!ceremony?.validUntil && Date.now() > ceremony.validUntil && ceremony.status === "collecting";

  // Crash recovery: a ceremony stuck in `submitting` with a txHash gets
  // re-checked against chain and finalized + requests marked.
  useEffect(() => {
    if (!ceremony || ceremony.status !== "submitting" || !ceremony.txHash) return;
    const guard = `${ceremony.id}:${ceremony.txHash}`;
    if (recoveredRef.current === guard) return;
    recoveredRef.current = guard;
    void (async () => {
      try {
        const provider = createChainProvider();
        await waitForTxOnChain(provider, ceremony.txHash!, 60_000);
        await finalizeCeremony(teamId, ceremonyId, ceremony.txHash!);
        if (ceremony.subject.requestIds.length > 0) {
          const me = (await currentWalletKeyHash()) ?? ceremony.createdBy;
          await markRequestsExecuted(
            teamId,
            ceremony.subject.requestIds,
            ceremony.subject.batchId ?? "",
            ceremony.txHash!,
            me,
          );
        }
        await postFinalizeHooks(ceremony);
      } catch (e) {
        setError(
          `Recovery check failed (${e instanceof Error ? e.message : "tx not confirmed yet"}) — if the tx was submitted this ceremony will finalize once the chain shows it.`,
        );
      }
    })();
  }, [ceremony, teamId, ceremonyId]);

  // Run post-finalize hooks whenever a ceremony reaches submitted
  // (covers reopen after a crash between finalize and hooks).
  useEffect(() => {
    if (ceremony?.status === "submitted") {
      void postFinalizeHooks(ceremony);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ceremony?.status, ceremony?.id]);

  async function sign(walletId: string) {
    if (!ceremony || !teamId) return;
    setBusy(true);
    setError(null);
    try {
      const bw = await BrowserWallet.enable(walletId);
      const addr = await bw.getChangeAddress();
      const hash = deserializeAddress(addr).pubKeyHash;
      if (!hash) throw new Error("connected wallet has no payment key hash");
      // Retry loop: a concurrent signer may advance currentTx between our
      // view and our append — re-sign the fresh base (wallet prompt again).
      let lastErr: Error | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        const fresh = (await readFreshCeremony(teamId, ceremonyId)) ?? ceremony;
        if (fresh.teamId !== teamId) throw new Error("ceremony team mismatch — refusing to sign");
        if (fresh.status !== "collecting") throw new Error(`ceremony is ${fresh.status}`);
        if (!fresh.memberKeyHashes.includes(hash)) {
          throw new Error("this wallet is not a member of this team");
        }
        if (fresh.signatures[hash]) throw new Error("this key already signed");
        // Never sign a tampered body: current must strip to the original unsigned body.
        if (txBodyHex(fresh.currentTx) !== txBodyHex(fresh.unsignedTx)) {
          throw new Error("transaction body was altered since build — do not sign, void and rebuild");
        }
        const partial = await bw.signTx(fresh.currentTx, true);
        try {
          await appendSignature(teamId, ceremonyId, hash, fresh.currentTx, partial);
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e instanceof Error ? e : new Error(String(e));
          if (!/changed since you viewed it/.test(lastErr.message)) throw lastErr;
          await new Promise((r) => setTimeout(r, 600));
        }
      }
      if (lastErr) throw lastErr;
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
      const fresh = await readFreshCeremony(teamId, ceremonyId);
      if (!fresh) throw new Error("ceremony not found");
      if (!ceremonyQuorumMet(fresh)) throw new Error("quorum not yet met on the latest ceremony state");
      if (txBodyHex(fresh.currentTx) !== txBodyHex(fresh.unsignedTx)) {
        throw new Error("transaction body was altered — refusing to submit");
      }
      const provider = createChainProvider();
      let freshRef: string;
      const refKind =
        fresh.targetRefKind ??
        (fresh.actionType.startsWith("settings-") ? "settings" : "wallet");
      if (refKind === "settings") {
        const { fetchLiveSettings } = await import("@/lib/settings-execute");
        const live = await fetchLiveSettings(entry, provider);
        freshRef = `${live.utxo.input.txHash}#${live.utxo.input.outputIndex}`;
      } else {
        const freshWallet = await fetchWalletUtxo(provider, entry);
        freshRef = `${freshWallet.input.txHash}#${freshWallet.input.outputIndex}`;
      }
      if (freshRef !== fresh.walletRef) {
        await voidCeremony(teamId, ceremonyId, "wallet UTxO moved since build — rebuild required").catch(() => {});
        if (fresh.actionType === "spend" && fresh.subject.requestIds.length > 0 && fresh.subject.batchId) {
          const me = (await currentWalletKeyHash()) ?? fresh.createdBy;
          await unqueueRequestsForBatch(teamId, fresh.subject.requestIds, fresh.subject.batchId, me).catch(() => {});
        }
        throw new Error("Wallet state changed since this ceremony was built. It has been voided — rebuild from the request page.");
      }
      // Precompute the tx id (blake2b-256 of body) and persist BEFORE
      // submitting, closing the crash window between submit and record.
      const sodium = (await import("libsodium-wrappers-sumo")).default;
      await sodium.ready;
      const { hexToBytes, bytesToHex } = await import("@/lib/wallet-auth-cose");
      const preHash = bytesToHex(
        sodium.crypto_generichash(32, hexToBytes(txBodyHex(fresh.currentTx))),
      );
      await recordSubmittedTx(teamId, ceremonyId, preHash);
      const txHash = await submitSigned(provider, fresh.currentTx);
      await waitForTxOnChain(provider, txHash);
      await finalizeCeremony(teamId, ceremonyId, txHash);
      if (fresh.subject.requestIds.length > 0) {
        const me = (await currentWalletKeyHash()) ?? fresh.createdBy;
        await markRequestsExecuted(
          teamId,
          fresh.subject.requestIds,
          fresh.subject.batchId ?? "",
          txHash,
          me,
        );
      }
      await postFinalizeHooks(fresh);
    } catch (e) {
      setError(e instanceof Error ? e.message : "submission failed");
    } finally {
      setBusy(false);
    }
  }

  async function voidStuckSubmitting() {
    if (!ceremony || !teamId || !ceremony.txHash) return;
    setBusy(true);
    setError(null);
    try {
      const provider = createChainProvider();
      const landed = await provider.fetchUTxOs(ceremony.txHash).catch(() => []);
      if (landed.length > 0) {
        await finalizeCeremony(teamId, ceremonyId, ceremony.txHash);
        if (ceremony.subject.requestIds.length > 0) {
          const me = (await currentWalletKeyHash()) ?? ceremony.createdBy;
          await markRequestsExecuted(
            teamId,
            ceremony.subject.requestIds,
            ceremony.subject.batchId ?? "",
            ceremony.txHash,
            me,
          );
        }
        await postFinalizeHooks(ceremony);
        return;
      }
      await forceVoidSubmitting(teamId, ceremonyId, "submitted tx never landed within validity window");
      if (
        ceremony.actionType === "spend" &&
        ceremony.subject.requestIds.length > 0 &&
        ceremony.subject.batchId
      ) {
        const me = (await currentWalletKeyHash()) ?? ceremony.createdBy;
        await unqueueRequestsForBatch(teamId, ceremony.subject.requestIds, ceremony.subject.batchId, me).catch(() => {});
      }
      setNotice("Stuck submission voided (tx absent on-chain). Rebuild from the request page.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "void check failed");
    } finally {
      setBusy(false);
    }
  }

  async function voidExpired() {
    if (!ceremony || !teamId) return;
    setBusy(true);
    setError(null);
    try {
      await voidCeremony(teamId, ceremonyId, "validity window expired");
      if (
        ceremony.actionType === "spend" &&
        ceremony.subject.requestIds.length > 0 &&
        ceremony.subject.batchId
      ) {
        const me = (await currentWalletKeyHash()) ?? ceremony.createdBy;
        await unqueueRequestsForBatch(
          teamId,
          ceremony.subject.requestIds,
          ceremony.subject.batchId,
          me,
        );
      }
      router.push("/app/requests");
    } catch (e) {
      setError(e instanceof Error ? e.message : "void failed");
    } finally {
      setBusy(false);
    }
  }

  if (!teamId) return <p className="text-sm text-[#737871]">Missing team context in URL.</p>;
  if (loadError) return <p className="text-sm text-[#b3261e]">Ceremony could not be loaded: {loadError}</p>;
  if (!ceremony) return <p className="text-sm text-[#737871]">Loading ceremony…</p>;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
          Signing ceremony · {ceremony.actionType}
        </p>
        <h2 className="mt-2 font-serif text-2xl font-medium whitespace-pre-line">{ceremony.summary}</h2>
        <p className="mt-2 text-sm text-[#737871]">
          Status: <span className="font-medium capitalize text-[#163300]">{ceremony.status}</span>
          {" · "}
          {signedCount}/{ceremony.threshold} signatures
          {ceremony.validUntil
            ? ` · valid until ${new Date(ceremony.validUntil).toLocaleString()}`
            : ""}
        </p>
        {ceremony.status === "void" && (
          <p className="mt-3 text-sm text-[#b3261e]">Voided: {ceremony.voidReason ?? "unknown"}</p>
        )}
        {ceremony.txHash && (
          <p className="mt-3 font-mono text-xs text-[#737871]">tx: {ceremony.txHash}</p>
        )}
        {notice && <p className="mt-2 text-sm text-[#2e5b1e]">{notice}</p>}
        {error && <p className="mt-3 text-sm text-[#b3261e]">{error}</p>}
        {expired && (
          <div className="mt-3 rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-3 text-sm">
            <p className="text-[#8a2b23]">
              This ceremony's validity window has expired — signatures collected so far cannot be submitted.
            </p>
            <button
              disabled={busy}
              onClick={() => void voidExpired()}
              className="mt-2 rounded-full bg-[#8a2b23] px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              Void ceremony &amp; release requests
            </button>
          </div>
        )}

        <div className="mt-5">
          <h3 className="text-sm font-medium">Required signers</h3>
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
          {ceremony.requiredKeyHashes.length === 0 && (
            <p className="mt-1 text-xs text-[#737871]">
              Any {ceremony.threshold} member signature(s) from the on-chain config satisfy this ceremony.
            </p>
          )}
        </div>

        {ceremony.status === "collecting" && !expired && (
          <div className="mt-6">
            <p className="text-sm font-medium">Sign with your wallet</p>
            <p className="mt-1 text-xs text-[#737871]">
              Verify the destinations and amounts above match what you intend
              to approve — your wallet will show the exact transaction. Each
              member signs the same transaction (partial signing).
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

        {ceremony.status === "submitting" && (
          <div className="mt-5 space-y-2">
            <p className="text-sm text-[#737871]">
              Transaction submitted — waiting for chain confirmation…
            </p>
            {ceremony.validUntil && Date.now() > ceremony.validUntil + 60_000 && (
              <button
                disabled={busy}
                onClick={() => void voidStuckSubmitting()}
                className="rounded-full border border-[#8a2b23] px-4 py-2 text-sm font-medium text-[#8a2b23] disabled:opacity-50"
              >
                Check chain &amp; void stuck submission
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
