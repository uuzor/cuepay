"use client";

import { BrowserWallet } from "@meshsdk/wallet";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { appendEntry, recordFromWizard } from "@/lib/deployments-store";
import { syncTeamToFirestore } from "@/lib/teams-store";
import { establishWalletSession } from "@/lib/wallet-auth";
import {
  keyHashOfAddress,
  useWizard,
} from "@/components/wizard/wizard-context";
import { WizardNav, WizardShell } from "@/components/wizard/wizard-shell";
import {
  buildStepTx,
  chainStepsFor,
  createChainProvider,
  resolveClientNetwork,
  signWithWallet,
  submitSigned,
  waitForTxOnChain,
  INDEXER_URL,
  type ChainProvider,
  type WizardDeployments,
} from "@/lib/wizard-execute";

type WalletInfo = { id: string; name: string; icon: string };

const PENDING_KEY = "cuefinance-wizard-pending-v1";

interface PendingTx {
  stepId: string;
  unsignedTx: string;
  signedTx: string;
  signedBy: string[]; // member ids
}

export default function WizardStep3() {
  const router = useRouter();
  const { state, setState, validMembers } = useWizard();
  const [provider, setProvider] = useState<ChainProvider | null>(null);
  const [network, setNetwork] = useState<unknown>(null);
  const [installed, setInstalled] = useState<WalletInfo[]>([]);
  const [payer, setPayer] = useState<BrowserWallet | null>(null);
  const [payerKeyHash, setPayerKeyHash] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingTx | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const payerRef = useRef<BrowserWallet | null>(null);

  const steps = useMemo(() => chainStepsFor(state), [state]);
  const activeIndex = steps.findIndex((s) => !state.stepTxHashes[s.id]);
  const allDone = activeIndex === -1;
  const deployments = (state.deployments ?? {}) as WizardDeployments;

  useEffect(() => {
    if (validMembers.length === 0) router.replace("/wizard");
  }, [validMembers.length, router]);

  useEffect(() => {
    const p = createChainProvider();
    setProvider(p);
    setInstalled(BrowserWallet.getInstalledWallets());
    resolveClientNetwork(p).then(setNetwork).catch(() => setError("Could not reach the chain endpoint — check NEXT_PUBLIC_INDEXER_URL."));
    try {
      const raw = sessionStorage.getItem(PENDING_KEY);
      if (raw) setPending(JSON.parse(raw) as PendingTx);
    } catch { /* fresh */ }
  }, []);

  useEffect(() => {
    try {
      if (pending) sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
      else sessionStorage.removeItem(PENDING_KEY);
    } catch { /* storage unavailable */ }
  }, [pending]);

  const connectPayer = useCallback(async (walletId: string) => {
    setError(null);
    try {
      const bw = await BrowserWallet.enable(walletId);
      const addr = await bw.getChangeAddress();
      const { deserializeAddress } = await import("@meshsdk/core");
      const hash = deserializeAddress(addr).pubKeyHash ?? null;
      payerRef.current = bw;
      setPayer(bw);
      setPayerKeyHash(hash);
      if (hash && !validMembers.some((m) => keyHashOfAddress(m.address) === hash)) {
        setError("Payer wallet is not a workspace member — pick a member wallet as payer (it provides seed + fees).");
      }
    } catch {
      setError("Wallet connection failed.");
    }
  }, [validMembers]);

  const activeStep = allDone ? null : steps[activeIndex];

  const build = useCallback(async () => {
    if (!provider || !network || !payerRef.current || !activeStep) return;
    setBusy(true);
    setError(null);
    try {
      const { unsignedTx, deployments: next } = await buildStepTx(
        activeStep.id,
        state,
        payerRef.current,
        provider,
        network as never,
        (state.deployments ?? {}) as WizardDeployments,
      );
      setState({ deployments: next as unknown as Record<string, unknown> });
      setPending({ stepId: activeStep.id, unsignedTx, signedTx: unsignedTx, signedBy: [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Build failed.");
    } finally {
      setBusy(false);
    }
  }, [activeStep, network, provider, setState, state]);

  const signAsMember = useCallback(async (memberId: string, walletId: string) => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const member = state.members.find((m) => m.id === memberId);
      const expected = member ? keyHashOfAddress(member.address) : null;
      const bw = await BrowserWallet.enable(walletId);
      const addr = await bw.getChangeAddress();
      const { deserializeAddress } = await import("@meshsdk/core");
      const hash = deserializeAddress(addr).pubKeyHash;
      if (!expected || hash !== expected) {
        throw new Error(
          `Wallet keyhash ${hash?.slice(0, 10)}… does not match member ${member?.label ?? memberId} — enable that member's wallet.`,
        );
      }
      const signedTx = await signWithWallet(pending.signedTx, bw);
      setPending({ ...pending, signedTx, signedBy: [...pending.signedBy, memberId] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Signing failed.");
    } finally {
      setBusy(false);
    }
  }, [pending, state.members]);

  const submitStep = useCallback(async () => {
    if (!provider || !pending || !activeStep) return;
    setBusy(true);
    setError(null);
    try {
      const txHash = await submitSigned(provider, pending.signedTx);
      await waitForTxOnChain(provider, txHash);
      const isLast = activeIndex === steps.length - 1;
      setState({
        stepTxHashes: { ...state.stepTxHashes, [activeStep.id]: txHash },
        created: true,
      });
      if (isLast) {
        // Persist the deployment for the Wallets page (same JSON shape the
        // future backend B1 will store server-side).
        const entry = recordFromWizard(
          state,
          (state.deployments ?? {}) as WizardDeployments,
        );
        if (entry) {
          appendEntry(entry);
          // Best-effort Firestore sync: sign in with the payer wallet (one
          // sign-data popup), then push the new team. No-op when Firebase
          // is not configured; the Wallets page retries on signed-in visits.
          const payerWallet = payerRef.current;
          if (payerWallet) {
            void (async () => {
              try {
                await establishWalletSession(payerWallet);
                await syncTeamToFirestore(entry);
              } catch {
                // Local registry already persisted above.
              }
            })();
          }
        }
      }
      setPending(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Submission failed — the round may need a rebuild.");
    } finally {
      setBusy(false);
    }
  }, [activeStep, pending, provider, setState, state.stepTxHashes]);

  const signedCount = pending?.signedBy.length ?? 0;
  const required = activeStep?.required ?? 0;

  return (
    <WizardShell
      step={3}
      title="Review, then sign"
      subtitle="These transactions deploy your workspace for real. Each step collects the required member signatures in this browser, then submits. Verify the quorum before anyone signs."
      footer={
        <WizardNav
          backHref="/wizard/governance"
          continueLabel={allDone ? "Continue to funding" : "Complete signing above"}
          continueDisabled={!allDone}
          onContinue={() => router.push("/wizard/fund")}
        />
      }
    >
      <div className="space-y-5">
        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
          <p className="font-mono text-xs text-[#737871]">Workspace</p>
          <p className="mt-1.5 text-2xl font-medium tracking-tight text-[#163300]">{state.workspaceName || "Untitled workspace"}</p>
          <p className="mt-1 text-sm text-[#737871]">
            {state.threshold}-of-{validMembers.length} quorum ·{" "}
            {state.governance === "native" ? "native script admin" : "plutus authorizers (§P2c)"} · {state.template} wallet
          </p>
          <ul className="mt-4 divide-y divide-[#ececea]">
            {state.members.map((m) => {
              const hash = keyHashOfAddress(m.address);
              return (
                <li key={m.id} className="flex items-center gap-3 py-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#163300] text-xs font-medium text-white">
                    {(m.label || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-[#163300]">{m.label || "Unnamed member"}</span>
                    <span className="block font-mono text-xs text-[#737871]">{hash ? `${hash.slice(0, 12)}…${hash.slice(-6)}` : "no valid address"}</span>
                  </span>
                  <span className="font-mono text-xs text-[#737871]">{m.role}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 font-mono text-xs break-all text-[#737871]">
            chain endpoint: {INDEXER_URL}
          </p>
        </div>

        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
          <p className="mb-3 font-mono text-xs text-[#737871]">On-chain steps · in order</p>
          <ol className="space-y-3">
            {steps.map((s, i) => {
              const doneHash = state.stepTxHashes[s.id];
              const isActive = i === activeIndex;
              return (
                <li key={s.id} className={`rounded-xl border p-4 ${isActive ? "border-[#163300] bg-[#f4f6f1]" : "border-[#ececea] bg-white"}`}>
                  <div className="flex items-center gap-3">
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-xs font-medium ${doneHash ? "bg-[#9fe870] text-[#163300]" : isActive ? "bg-white text-[#163300] ring-1 ring-[#163300]" : "bg-[#f4f6f1] text-[#737871]"}`}>
                      {doneHash ? <Check size={14} strokeWidth={1.5} /> : i + 1}
                    </span>
                    <span className="flex-1">
                      <span className="block text-sm font-medium text-[#163300]">{s.title}</span>
                      <span className="block text-xs text-[#737871]">{s.desc}</span>
                    </span>
                    {doneHash ? (
                      <span className="font-mono text-xs text-[#16a34a]">{doneHash.slice(0, 10)}…</span>
                    ) : (
                      <span className={`font-mono text-xs ${isActive ? "font-medium text-[#163300]" : "text-[#737871]"}`}>
                        {isActive ? "Active" : "Pending"}
                      </span>
                    )}
                  </div>

                  {isActive && (
                    <div className="mt-4 space-y-3 border-t border-[#e4e7e2] pt-4">
                      {!payer ? (
                        <div>
                          <p className="mb-2 text-xs font-medium text-[#737871]">Payer (provides seed + fees)</p>
                          {installed.length === 0 ? (
                            <p className="text-sm text-[#737871]">No wallet detected — install Nami, Eternl or Lace, then refresh.</p>
                          ) : (
                            <div className="flex flex-wrap gap-2">
                              {installed.map((w) => (
                                <button
                                  key={w.id}
                                  type="button"
                                  onClick={() => void connectPayer(w.id)}
                                  className="flex items-center gap-2 rounded-lg border border-[#e4e7e2] bg-white px-3 py-1.5 text-sm font-medium text-[#163300] transition-colors hover:bg-[#f4f6f1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#163300]"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={w.icon} alt="" className="h-5 w-5 rounded-md" />
                                  {w.name}
                                </button>
                              ))}
                            </div>
                          )}
                          {payerKeyHash && !validMembers.some((m) => keyHashOfAddress(m.address) === payerKeyHash) && (
                            <p className="mt-2 text-xs text-[#dc2626]">Payer is not a workspace member — pick a member wallet.</p>
                          )}
                        </div>
                      ) : (
                        <>
                          <p className="font-mono text-xs break-all text-[#737871]">
                            payer key {payerKeyHash?.slice(0, 16)}…
                          </p>
                          {!pending ? (
                            <button
                              type="button"
                              disabled={busy || !provider || !network}
                              onClick={() => void build()}
                              className="rounded-lg bg-[#163300] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1e4400] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#163300]"
                            >
                              {busy ? "Building…" : `Build “${s.title}” transaction`}
                            </button>
                          ) : (
                            <>
                              <ul className="space-y-2">
                                {validMembers.map((m) => {
                                  const signed = pending.signedBy.includes(m.id);
                                  return (
                                    <li key={m.id} className="flex items-center gap-3 rounded-lg bg-white px-3 py-2 ring-1 ring-[#e4e7e2]">
                                      <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs ${signed ? "bg-[#9fe870] text-[#163300]" : "bg-[#f4f6f1] text-[#737871]"}`}>
                                        {signed ? <Check size={12} strokeWidth={1.5} /> : (m.label || "?").slice(0, 1).toUpperCase()}
                                      </span>
                                      <span className="flex-1 text-sm text-[#163300]">{m.label}</span>
                                      {!signed && (
                                        <select
                                          aria-label={`Wallet for ${m.label}`}
                                          className="rounded-lg border border-[#e4e7e2] bg-white px-2 py-1 text-xs text-[#163300]"
                                          defaultValue=""
                                          onChange={(e) => {
                                            if (e.target.value) void signAsMember(m.id, e.target.value);
                                          }}
                                          disabled={busy}
                                        >
                                          <option value="" disabled>Sign with…</option>
                                          {installed.map((w) => (
                                            <option key={w.id} value={w.id}>{w.name}</option>
                                          ))}
                                        </select>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                              <p className="text-xs text-[#737871]">
                                {signedCount}/{required} signatures collected
                                {signedCount < required ? " — each member signs with their own wallet (same browser, sequential)." : ""}
                              </p>
                              <button
                                type="button"
                                disabled={busy || signedCount < required}
                                onClick={() => void submitStep()}
                                className="w-full rounded-lg bg-[#163300] py-3 text-sm font-medium text-white transition-colors hover:bg-[#1e4400] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#163300]"
                              >
                                {busy ? "Submitting…" : `Assemble & submit (${required} signatures)`}
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {error && (
            <p className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-[#dc2626]">{error}</p>
          )}
          {allDone && (
            <p className="mt-4 rounded-lg bg-[#f4f6f1] px-4 py-3 text-sm text-[#163300]">
              All chain steps confirmed. Continue to funding.
            </p>
          )}
        </div>
      </div>
    </WizardShell>
  );
}
