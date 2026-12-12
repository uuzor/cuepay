"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useWizard } from "@/components/wizard/wizard-context";
import { WizardNav, WizardShell } from "@/components/wizard/wizard-shell";

export default function WizardStep4() {
  const router = useRouter();
  const { state, reset, validMembers } = useWizard();
  const [asset, setAsset] = useState("ADA");
  const [amount, setAmount] = useState("100");
  const [funded, setFunded] = useState(false);

  useEffect(() => {
    if (!state.created) router.replace("/wizard");
  }, [state.created, router]);

  if (!state.created) return null;

  const inputCls =
    "w-full rounded-[12px] border border-[#e4e7e2] bg-white px-3.5 py-2.5 text-sm text-[#163300] outline-none focus:border-[#163300]";

  return (
    <WizardShell
      step={4}
      title={funded ? "Your workspace is live" : "Fund your wallet"}
      subtitle={
        funded
          ? "Deposited. The workspace now appears in the app with its quorum and policies attached."
          : "Deposits are the only way value enters a smart wallet. Never send a plain payment to the wallet address — funds there would be bricked."
      }
      footer={
        funded ? (
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                reset();
                router.push("/wizard");
              }}
              className="rounded-full border border-[#e4e7e2] px-5 py-2.5 text-sm font-medium text-[#163300] transition hover:bg-[#f4f6f1]"
            >
              Create another
            </button>
            <Link
              href="/app"
              className="rounded-full bg-[#163300] px-6 py-2.5 text-sm font-medium text-white transition hover:bg-[#1e4400]"
            >
              Open workspace
            </Link>
          </div>
        ) : (
          <WizardNav
            backHref="/wizard/review"
            continueLabel="Deposit (demo)"
            continueDisabled={!amount.trim()}
            onContinue={() => setFunded(true)}
          />
        )
      }
    >
      {funded ? (
        <div className="space-y-5">
          <div className="flex justify-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#9fe870] font-serif text-3xl text-[#163300]">
              ✓
            </span>
          </div>
          <div className="rounded-[22px] border border-[#e4e7e2] bg-white p-5">
            <ul className="divide-y divide-[#ececea] text-sm">
              {[
                ["Workspace", state.workspaceName || "Untitled workspace"],
                ["Quorum", `${state.threshold}-of-${validMembers.length} · ${state.governance === "native" ? "native script" : "plutus authorizers"}`],
                ["Wallet template", state.template],
                ["Deposit", `${amount || "0"} ${asset} (demo — signing activates with backend)`],
              ].map(([k, v]) => (
                <li key={k} className="flex items-center justify-between gap-4 py-3">
                  <span className="text-[#737871]">{k}</span>
                  <span className="font-medium text-[#163300]">{v}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-[18px] bg-[#f4f6f1] p-4">
            <p className="font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">Wallet address</p>
            <p className="mt-1.5 font-mono text-xs break-all text-[#163300]">
              addr_test1… appears after the mint transaction lands in Step 3
            </p>
          </div>
          <div className="grid grid-cols-[1fr_120px] gap-2">
            <div>
              <label htmlFor="fund-amount" className="mb-1.5 block text-xs font-medium tracking-wide text-[#737871] uppercase">
                Amount
              </label>
              <input
                id="fund-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="fund-asset" className="mb-1.5 block text-xs font-medium tracking-wide text-[#737871] uppercase">
                Asset
              </label>
              <select id="fund-asset" value={asset} onChange={(e) => setAsset(e.target.value)} className={inputCls}>
                <option value="ADA">ADA</option>
                <option value="CUE">CUE token</option>
              </select>
            </div>
          </div>
          <p className="text-xs leading-relaxed text-[#a3a39c]">
            Demo control: live deposits activate with the backend signing
            coordinator (FRONTEND.md B2). The contract path is Deposit-only —
            plain payments to the script address are refused by design.
          </p>
        </div>
      )}
    </WizardShell>
  );
}
