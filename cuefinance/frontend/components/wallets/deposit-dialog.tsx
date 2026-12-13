"use client";

import { BrowserWallet } from "@meshsdk/wallet";
import { useEffect, useState } from "react";

import { depositToWallet } from "@/lib/deposit";
import { resolveClientNetwork, type ChainProvider } from "@/lib/wizard-execute";

type WalletInfo = { id: string; name: string; icon: string };

export function DepositDialog({
  walletAddress,
  onDeposited,
  onClose,
  provider,
}: {
  walletAddress: string;
  onDeposited: (txHash: string) => void;
  onClose: () => void;
  provider: ChainProvider;
}) {
  const [installed, setInstalled] = useState<WalletInfo[]>([]);
  const [payerId, setPayerId] = useState("");
  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInstalled(BrowserWallet.getInstalledWallets());
  }, []);

  async function onDeposit() {
    setBusy(true);
    setError(null);
    try {
      const lovelace = BigInt(Math.round(Number(amount) * 1_000_000));
      if (!Number.isFinite(Number(amount)) || lovelace <= 0n) {
        throw new Error("Enter an amount above zero.");
      }
      const network = await resolveClientNetwork(provider);
      const bw = await BrowserWallet.enable(payerId);
      const { loadEntries } = await import("@/lib/deployments-store");
      const entry = loadEntries().find((e) => e.walletAddress === walletAddress);
      if (!entry) throw new Error("Deployment record not found for this wallet.");
      const txHash = await depositToWallet({ entry, provider, network, payer: bw, lovelace });
      onDeposited(txHash);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Deposit failed.");
    } finally {
      setBusy(false);
    }
  }

  const inputCls =
    "w-full rounded-[12px] border border-[#e4e7e2] bg-white px-3.5 py-2.5 text-sm text-[#163300] outline-none focus:border-[#163300]";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-label="Deposit">
      <div className="w-full max-w-md rounded-[28px] bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <h3 className="font-serif text-2xl font-medium text-[#163300]">Deposit ADA</h3>
            <p className="mt-1 text-sm text-[#737871]">
              Via Deposit only — never a plain payment to the wallet address.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-full bg-[#f4f6f1] px-3 py-1 text-sm text-[#163300]">
            ✕
          </button>
        </div>
        <div className="mt-5 space-y-4">
          <div>
            <label htmlFor="dep-payer" className="mb-1.5 block text-xs font-medium tracking-wide text-[#737871] uppercase">
              Payer wallet (anyone may deposit)
            </label>
            <select id="dep-payer" value={payerId} onChange={(e) => setPayerId(e.target.value)} className={inputCls}>
              <option value="" disabled>Select wallet…</option>
              {installed.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            {installed.length === 0 && (
              <p className="mt-1.5 text-xs text-[#737871]">No wallet detected — install Nami, Eternl or Lace, then refresh.</p>
            )}
          </div>
          <div>
            <label htmlFor="dep-amount" className="mb-1.5 block text-xs font-medium tracking-wide text-[#737871] uppercase">
              Amount (ADA)
            </label>
            <input id="dep-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputCls} />
          </div>
          {error && <p className="rounded-[12px] bg-red-50 px-4 py-3 text-sm text-[#e5484d]">{error}</p>}
          <button
            type="button"
            disabled={busy || !payerId}
            onClick={() => void onDeposit()}
            className="w-full rounded-full bg-[#163300] py-3 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy ? "Depositing…" : "Sign & deposit"}
          </button>
        </div>
      </div>
    </div>
  );
}
