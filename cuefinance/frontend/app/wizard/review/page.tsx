"use client";

import { resolveNativeScriptHash, type NativeScript } from "@meshsdk/core";
import { useRouter } from "next/navigation";
import { useEffect, useMemo } from "react";

import {
  keyHashOfAddress,
  useWizard,
} from "@/components/wizard/wizard-context";
import { WizardNav, WizardShell } from "@/components/wizard/wizard-shell";

const chainSteps = [
  ["Register admin credential", "Stake registration for the quorum script"],
  ["Launch team settings", "Locks the member set + threshold on-chain"],
  ["Mint wallet", "One-shot NFT + spending policy datum"],
] as const;

export default function WizardStep3() {
  const router = useRouter();
  const { state, setState, validMembers } = useWizard();

  useEffect(() => {
    if (validMembers.length === 0) router.replace("/wizard");
  }, [validMembers.length, router]);

  const nativeHash = useMemo(() => {
    if (state.governance !== "native") return null;
    const hashes = validMembers
      .map((m) => keyHashOfAddress(m.address))
      .filter((h): h is string => h !== null);
    if (hashes.length !== validMembers.length || hashes.length === 0) return null;
    const script: NativeScript = {
      type: "atLeast",
      required: state.threshold,
      scripts: [...new Set(hashes)].sort().map((keyHash) => ({ type: "sig", keyHash })),
    };
    return resolveNativeScriptHash(script);
  }, [state.governance, state.threshold, validMembers]);

  return (
    <WizardShell
      step={3}
      title="Review, then sign"
      subtitle="This is exactly what will be deployed. Every member should verify the quorum below matches the people in the room — signatures bind to these parameters."
      footer={
        <WizardNav
          backHref="/wizard/governance"
          continueLabel="Create workspace"
          continueDisabled={validMembers.length === 0}
          onContinue={() => {
            setState({ created: true });
            router.push("/wizard/fund");
          }}
        />
      }
    >
      <div className="space-y-5">
        <div className="rounded-[22px] border border-[#e4e7e2] bg-white p-5">
          <p className="font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">Workspace</p>
          <p className="mt-1.5 font-serif text-2xl font-medium text-[#163300]">
            {state.workspaceName || "Untitled workspace"}
          </p>
          <p className="mt-1 text-sm text-[#737871]">
            {state.threshold}-of-{validMembers.length} quorum ·{" "}
            {state.governance === "native" ? "native script admin" : "plutus authorizers"} · {state.template} wallet
          </p>
          {nativeHash && (
            <p className="mt-3 rounded-[12px] bg-[#f4f6f1] px-3.5 py-2.5 font-mono text-xs break-all text-[#163300]">
              native script {nativeHash}
            </p>
          )}
        </div>

        <div className="rounded-[22px] border border-[#e4e7e2] bg-white p-5">
          <p className="mb-3 font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">Members</p>
          <ul className="divide-y divide-[#ececea]">
            {state.members.map((m) => {
              const hash = keyHashOfAddress(m.address);
              return (
                <li key={m.id} className="flex items-center gap-3 py-2.5">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#163300] text-xs font-semibold text-white">
                    {(m.label || "?").slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-[#163300]">{m.label || "Unnamed member"}</span>
                    <span className="block font-mono text-[11px] text-[#a3a39c]">
                      {hash ? `${hash.slice(0, 12)}…${hash.slice(-6)}` : "no valid address"}
                    </span>
                  </span>
                  <span className="rounded-full bg-[#f4f6f1] px-2.5 py-1 text-[11px] font-medium text-[#163300]">
                    {m.role}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="rounded-[22px] border border-[#e4e7e2] bg-white p-5">
          <p className="mb-3 font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">
            On-chain steps · in order
          </p>
          <ol className="space-y-3">
            {chainSteps.map(([title, desc], i) => (
              <li key={title} className="flex items-center gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#f4f6f1] font-mono text-xs font-medium text-[#163300]">
                  {i + 1}
                </span>
                <span className="flex-1">
                  <span className="block text-sm font-medium text-[#163300]">{title}</span>
                  <span className="block text-xs text-[#737871]">{desc}</span>
                </span>
                <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-700">
                  Pending signature
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-xs leading-relaxed text-[#a3a39c]">
            Signing rounds activate with the backend coordinator (FRONTEND.md
            B2): each step collects member signatures on the exact transaction,
            in order. This preview uses the same builders the coordinator runs.
          </p>
        </div>
      </div>
    </WizardShell>
  );
}
