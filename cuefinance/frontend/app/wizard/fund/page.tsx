"use client";

import { TxBuilder, type UTxO } from "@meshsdk/core";
import { Check } from "lucide-react";
import { BrowserWallet } from "@meshsdk/wallet";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  depositTeamWalletParts,
  walletDepositParts,
  payrollWalletPolicy,
  plutusWalletAddress,
  plutusWalletScript,
  teamWalletAddress,
  type PlutusWalletDeployment,
  type TeamWalletDeployment,
} from "cuefinance-off-chain";

import { useWizard } from "@/components/wizard/wizard-context";
import { WizardNav, WizardShell } from "@/components/wizard/wizard-shell";
import {
  createChainProvider,
  resolveClientNetwork,
  submitSigned,
  waitForTxOnChain,
  type WizardDeployments,
} from "@/lib/wizard-execute";

type WalletInfo = { id: string; name: string; icon: string };

export default function WizardStep4() {
  const router = useRouter();
  const { state, reset, validMembers } = useWizard();
  const [amount, setAmount] = useState("100");
  const [installed, setInstalled] = useState<WalletInfo[]>([]);
  const [payerId, setPayerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [depositTx, setDepositTx] = useState<string | null>(null);
  const [skipped, setSkipped] = useState(false);

  const deployments = state.deployments as WizardDeployments | undefined;
  const walletDep = deployments?.walletDeployment as TeamWalletDeployment | undefined;
  const plutusDep = deployments?.plutusWalletDeployment as PlutusWalletDeployment | undefined;
  const walletAddress = useMemo(() => {
    try {
      if (walletDep) return teamWalletAddress(walletDep, 0).address;
      if (plutusDep) return plutusWalletAddress(plutusDep, 0).address;
    } catch { /* malformed stored deployment */ }
    return null;
  }, [walletDep, plutusDep]);

  useEffect(() => {
    if (!state.created) router.replace("/wizard");
    setInstalled(BrowserWallet.getInstalledWallets());
  }, [state.created, router]);

  if (!state.created) return null;

  const done = depositTx !== null || skipped;

  async function deposit() {
    setBusy(true);
    setError(null);
    try {
      if (!walletAddress) throw new Error("Wallet deployment missing — complete Step 3 signing first.");
      if (!payerId) throw new Error("Choose a payer wallet.");
      const provider = createChainProvider();
      const network = await resolveClientNetwork(provider);
      const bw = await BrowserWallet.enable(payerId);
      const { address: walletAddr, walletHash } = walletDep
        ? teamWalletAddress(walletDep, 0)
        : plutusWalletAddress(plutusDep!, 0);
      const tokenName = walletDep ? walletDep.walletTokenName : plutusDep!.walletTokenName;
      const unit = walletHash + tokenName;
      const utxos = await provider.fetchAddressUTxOs(walletAddr);
      const walletUtxo = utxos.find((u: UTxO) => u.output.amount.some((a) => a.unit === unit && a.quantity === "1"));
      if (!walletUtxo) throw new Error("Wallet UTxO not found on chain yet — wait for the mint to confirm, then retry.");
      const lovelace = BigInt(Math.round(Number(amount) * 1_000_000));
      if (lovelace <= 0n) throw new Error("Enter an amount above zero.");
      const datum = walletDep && state.template === "payroll"
        ? payrollWalletPolicy(walletDep, {
            recipients: state.members.map((m) => m.address),
            weeklyMaxLovelace: 100_000_000n,
            feeCapLovelace: 5_000_000n,
          }).datum
        : { spenders: [], depositors: [] };
      const parts = walletDep
        ? depositTeamWalletParts({
            deployment: walletDep,
            walletUtxo,
            datum,
            deposit: [{ unit: "lovelace", quantity: lovelace.toString() }],
          })
        : walletDepositParts({
            script: plutusWalletScript(plutusDep!),
            walletUtxo,
            datum,
            deposit: [{ unit: "lovelace", quantity: lovelace.toString() }],
          });
      const builder = new TxBuilder({ network, provider });
      const built = await builder.build(parts, { payer: bw as never });
      const signed = await bw.signTx(built.tx, true);
      const txHash = await submitSigned(provider, signed);
      await waitForTxOnChain(provider, txHash);
      setDepositTx(txHash);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Deposit failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <WizardShell
      step={4}
      title={done ? "Your workspace is live" : "Fund your wallet"}
      subtitle={
        done
          ? "Workspace is on-chain with its quorum and policies."
          : "Deposit ADA to fund the wallet. Never plain-pay the wallet address."
      }
      footer={
        done ? (
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                reset();
                router.push("/wizard");
              }}
              className="rounded-lg border border-[#e7e7e7] px-5 py-2.5 text-sm font-medium text-[#171528] transition-colors hover:bg-[#f7f7f5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
            >
              Create another
            </button>
            <Link
              href="/app"
              className="rounded-lg bg-[#171528] px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#262142] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
            >
              Open workspace
            </Link>
          </div>
        ) : (
          <WizardNav
            backHref="/wizard/review"
            continueLabel={busy ? "Depositing…" : "Deposit"}
            continueDisabled={busy || !payerId || !amount.trim()}
            onContinue={() => void deposit()}
          />
        )
      }
    >
      {done ? (
        <div className="space-y-5">
          <div className="flex justify-center">
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#06d12b] text-[#171528]">
              <Check size={32} strokeWidth={1.5} />
            </span>
          </div>
          <div className="rounded-2xl border border-[#e7e7e7] bg-white p-5">
            <ul className="divide-y divide-[#ececec] text-sm">
              {[
                ["Workspace", state.workspaceName || "Untitled workspace"],
                ["Quorum", `${state.threshold}-of-${validMembers.length} · ${state.governance === "native" ? "native script" : "plutus authorizers"}`],
                ["Wallet template", state.template],
                ["Wallet address", walletAddress ? `${walletAddress.slice(0, 20)}…` : "—"],
                ["Deposit", depositTx ? `${amount} ADA · tx ${depositTx.slice(0, 10)}…` : "skipped for now"],
              ].map(([k, v]) => (
                <li key={k} className="flex items-center justify-between gap-4 py-3">
                  <span className="text-[#59635d]">{k}</span>
                  <span className="text-right font-medium break-all text-[#171528]">{v}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-2xl bg-[#f7f7f5] p-4">
            <p className="font-mono text-xs text-[#59635d]">Wallet address</p>
            <p className="mt-1.5 font-mono text-xs break-all text-[#171528]">
              {walletAddress ?? "Derived after Step 3 completes"}
            </p>
          </div>
          <div>
            <label htmlFor="payer-wallet" className="mb-1.5 block text-xs font-medium text-[#59635d]">
              Payer wallet (anyone may deposit)
            </label>
            <select
              id="payer-wallet"
              value={payerId}
              onChange={(e) => setPayerId(e.target.value)}
              className="w-full min-w-0 rounded-lg border border-[#e7e7e7] bg-white px-3 py-2.5 text-sm text-[#171528] transition-colors focus:border-[#171528]"
            >
              <option value="" disabled>Select wallet…</option>
              {installed.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            {installed.length === 0 && (
              <p className="mt-1.5 text-xs text-[#59635d]">No wallet detected — install Nami, Eternl or Lace, then refresh.</p>
            )}
          </div>
          <div>
            <label htmlFor="fund-amount" className="mb-1.5 block text-xs font-medium text-[#59635d]">
              Amount (ADA)
            </label>
            <input
              id="fund-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full min-w-0 rounded-lg border border-[#e7e7e7] bg-white px-3 py-2.5 text-sm text-[#171528] transition-colors focus:border-[#171528]"
            />
          </div>
          {error && (
            <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-[#dc2626]">{error}</p>
          )}
          <button
            type="button"
            onClick={() => setSkipped(true)}
            className="text-sm text-[#59635d] underline underline-offset-4 transition-colors hover:text-[#171528] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
          >
            Skip funding for now
          </button>
        </div>
      )}
    </WizardShell>
  );
}
