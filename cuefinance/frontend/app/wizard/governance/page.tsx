"use client";

import { resolveNativeScriptHash, type NativeScript } from "@meshsdk/core";
import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo } from "react";

import {
  keyHashOfAddress,
  useWizard,
  type Governance,
  type WalletTemplate,
} from "@/components/wizard/wizard-context";
import { WizardNav, WizardShell } from "@/components/wizard/wizard-shell";

const governanceOptions: {
  value: Governance;
  title: string;
  desc: string;
  points: string[];
}[] = [
  {
    value: "native",
    title: "Native quorum script",
    desc: "Default. The quorum is baked into a Cardano native script — no new contracts needed for admin.",
    points: ["Simple, battle-tested path", "Rotation = migration ceremony (new wallet)", "Close needs the same quorum as spend"],
  },
  {
    value: "plutus",
    title: "Plutus authorizers",
    desc: "Contracts read the live team config on every action. Rotation happens in place, no migration.",
    points: ["Rotate members live via settings", "Close can demand a stricter quorum", "Two extra registrations at setup"],
  },
];

const templates: {
  value: WalletTemplate;
  title: string;
  desc: string;
  spenders: string[];
}[] = [
  {
    value: "payroll",
    title: "Payroll",
    desc: "For salary runs: money can only leave to employee addresses, within a weekly cap.",
    spenders: ["weekly period cap", "recipient allowlist", "fee cap"],
  },
  {
    value: "operating",
    title: "Operating",
    desc: "Day-to-day bills and vendors with a per-transaction limit and spend window.",
    spenders: ["per-tx spending limit", "spending window", "fee cap"],
  },
  {
    value: "treasury",
    title: "Treasury",
    desc: "Reserves. Protection is the quorum itself plus an asset allowlist.",
    spenders: ["asset allowlist", "fee cap"],
  },
  {
    value: "custom",
    title: "Custom (blank)",
    desc: "Start empty; attach limit scripts later via permissions update.",
    spenders: ["no spenders yet"],
  },
];

function OptionCard({
  selected,
  title,
  desc,
  onSelect,
  children,
}: {
  selected: boolean;
  title: string;
  desc: string;
  onSelect: () => void;
  children?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`w-full rounded-2xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#163300] ${
        selected
          ? "border-[#163300] bg-[#f4f6f1] ring-1 ring-[#163300]"
          : "border-[#e4e7e2] bg-white hover:border-[#c9cdc6]"
      }`}
    >
      <span className="flex items-center justify-between">
        <span className="font-medium text-[#163300]">{title}</span>
        <span
          aria-hidden
          className={`flex h-5 w-5 items-center justify-center rounded-full border ${
            selected ? "border-[#163300] bg-[#163300] text-white" : "border-[#c9cdc6] text-transparent"
          }`}
        >
          <Check size={12} strokeWidth={1.5} />
        </span>
      </span>
      <span className="mt-1 block text-sm leading-relaxed text-[#737871]">{desc}</span>
      {children}
    </button>
  );
}

export default function WizardStep2() {
  const router = useRouter();
  const { state, setState, validMembers } = useWizard();

  const nativeHash = useMemo(() => {
    const hashes = validMembers
      .map((m) => keyHashOfAddress(m.address))
      .filter((h): h is string => h !== null);
    if (hashes.length === 0 || hashes.length !== state.members.length) return null;
    const sorted = [...new Set(hashes)].sort();
    const script: NativeScript = {
      type: "atLeast",
      required: state.threshold,
      scripts: sorted.map((keyHash) => ({ type: "sig", keyHash })),
    };
    return resolveNativeScriptHash(script);
  }, [state.members, state.threshold, validMembers]);

  return (
    <WizardShell
      step={2}
      title="Set the guardrails"
      subtitle="Choose how admin authority works, and what this wallet is for. You can change policies later — by quorum signature, never by us."
      footer={
        <WizardNav
          backHref="/wizard"
          continueLabel="Review & sign"
          continueDisabled={validMembers.length === 0}
          onContinue={() => router.push("/wizard/review")}
        />
      }
    >
      <div className="space-y-7">
        <section>
          <h2 className="mb-3 font-mono text-xs text-[#737871]">
            Governance
          </h2>
          <div className="space-y-3">
            {governanceOptions.map((g) => (
              <OptionCard
                key={g.value}
                selected={state.governance === g.value}
                title={g.title}
                desc={g.desc}
                onSelect={() => setState({ governance: g.value })}
              >
                <span className="mt-3 block space-y-1">
                  {g.points.map((p) => (
                    <span key={p} className="block text-xs text-[#737871]">— {p}</span>
                  ))}
                </span>
              </OptionCard>
            ))}
          </div>
        </section>

        <section>
          <h2 className="mb-3 font-mono text-xs text-[#737871]">
            Wallet template
          </h2>
          <div className="grid grid-cols-2 gap-3">
            {templates.map((t) => (
              <OptionCard
                key={t.value}
                selected={state.template === t.value}
                title={t.title}
                desc={t.desc}
                onSelect={() => setState({ template: t.value })}
              >
                <span className="mt-3 flex flex-wrap gap-2">
                  {t.spenders.map((s) => (
                    <span key={s} className="rounded-md bg-white px-2 py-0.5 font-mono text-xs text-[#454745] ring-1 ring-[#e4e7e2]">
                      {s}
                    </span>
                  ))}
                </span>
              </OptionCard>
            ))}
          </div>
        </section>

        <div className="rounded-2xl bg-[#f4f6f1] p-4">
          <p className="font-mono text-xs text-[#737871]">Quorum preview</p>
          <p className="mt-2 text-sm text-[#163300]">
            <span className="text-xl font-medium tabular-nums">
              {state.threshold}-of-{validMembers.length}
            </span>{" "}
            signatures are required for spends and admin actions
            {state.governance === "native" && nativeHash ? (
              <>
                {" · "}native script{" "}
                <span className="font-mono text-xs">{nativeHash.slice(0, 12)}…</span>
              </>
            ) : state.governance === "plutus" ? (
              " · plutus authorizers read this live config"
            ) : null}
          </p>
        </div>
      </div>
    </WizardShell>
  );
}
