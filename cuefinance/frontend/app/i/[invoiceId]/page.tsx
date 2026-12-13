"use client";

// Public payer page — no login. Anyone with the link sees the invoice terms
// (publicInvoices mirror, get-by-id only) and pays via escrow lock or a
// metadata-anchored deposit. Contract-first: terms shown before signing are
// decoded from the actual built datum; lock/refund availability derives
// from the live escrow UTxO on-chain, not the mirror status.

import { use, useEffect, useState } from "react";
import { BrowserWallet } from "@meshsdk/wallet";
import { deserializeAddress } from "@meshsdk/core";
import { invoiceDepositMetadata } from "cuefinance-off-chain";

import { depositToWallet } from "@/lib/deposit";
import type { RegistryEntry } from "@/lib/deployments-store";
import {
  findEscrowUtxo,
  prepareLock,
  protocolSettingsRef,
  refundEscrow,
  submitPreparedLock,
  type PreparedLock,
} from "@/lib/escrow-execute";
import { loadPublicInvoice, type PublicInvoiceMirror } from "@/lib/invoices-store";
import { fetchProtocolPause } from "@/lib/settings-execute";
import { createChainProvider, resolveClientNetwork } from "@/lib/wizard-execute";

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

function parseAda(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error(`invalid ADA amount: ${s}`);
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt((frac || "0").padEnd(6, "0"));
}

export default function PayerPage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = use(params);
  const [mirror, setMirror] = useState<PublicInvoiceMirror | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [walletId, setWalletId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [escrowLocked, setEscrowLocked] = useState<boolean | null>(null);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [prepared, setPrepared] = useState<PreparedLock | null>(null);
  const [depositAda, setDepositAda] = useState("");

  useEffect(() => {
    setWallets(BrowserWallet.getInstalledWallets());
    let cancelled = false;
    void (async () => {
      try {
        const m = await loadPublicInvoice(invoiceId);
        if (cancelled) return;
        if (!m) {
          setNotFound(true);
          return;
        }
        setMirror(m);
        const lov = m.amount
          .filter((a) => a.unit === "lovelace")
          .reduce((s, a) => s + BigInt(a.quantity), 0n);
        setDepositAda(lov > 0n ? fmtAda(lov).replace(" ADA", "") : "");
        if (protocolSettingsRef()) {
          try {
            const provider = createChainProvider();
            const [found, isPaused] = await Promise.all([
              findEscrowUtxo(provider, invoiceId, {
                amountLovelace: lov,
                expiry: m.escrowParams.expiry,
                releaseKeyHash: (() => { try { return deserializeAddress(m.escrowParams.releaseAddress).pubKeyHash ?? ""; } catch { return ""; } })(),
              }).catch(() => null),
              fetchProtocolPause(provider),
            ]);
            if (!cancelled) {
              setEscrowLocked(!!found);
              setPaused(isPaused);
            }
          } catch {
            if (!cancelled) setEscrowLocked(false);
          }
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "could not load invoice");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [invoiceId]);

  useEffect(() => {
    setPrepared(null);
  }, [walletId]);

  async function withWallet<T>(fn: (bw: BrowserWallet) => Promise<T>): Promise<T> {
    const wid = walletId || wallets[0]?.id;
    if (!wid) throw new Error("no CIP-30 wallet detected — install/select a wallet first");
    const bw = await BrowserWallet.enable(wid);
    return fn(bw);
  }

  async function prepare() {
    if (!mirror) return;
    setBusy(true);
    setError(null);
    try {
      const preparedLock = await withWallet(async (bw) => {
        const payerAddr = await bw.getChangeAddress();
        return prepareLock(mirror, payerAddr, createChainProvider());
      });
      setPrepared(preparedLock);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not build escrow lock");
    } finally {
      setBusy(false);
    }
  }

  async function confirmLock() {
    if (!mirror || !prepared) return;
    setBusy(true);
    setError(null);
    try {
      const txHash = await withWallet(async (bw) => {
        const addrNow = await bw.getChangeAddress();
        if (addrNow !== prepared.terms.payerAddress) {
          setPrepared(null);
          throw new Error("wallet changed since terms were prepared — review the escrow terms again");
        }
        const provider = createChainProvider();
        const existing = await findEscrowUtxo(provider, mirror.invoiceId, {
          amountLovelace: BigInt(prepared.terms.amountLovelace),
          expiry: prepared.terms.expiry,
          releaseKeyHash: (() => { try { return deserializeAddress(prepared.terms.releaseAddress).pubKeyHash ?? ""; } catch { return ""; } })(),
        });
        if (existing) throw new Error("escrow is already locked for this invoice");
        return submitPreparedLock(prepared, bw, provider);
      });
      setNotice(`Escrow locked (${txHash.slice(0, 16)}…). Funds release to the team member when they claim before expiry.`);
      setEscrowLocked(true);
      setPrepared(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "lock failed");
    } finally {
      setBusy(false);
    }
  }

  async function refund() {
    if (!mirror) return;
    setBusy(true);
    setError(null);
    try {
      const txHash = await withWallet(async (bw) => {
        const payerAddr = await bw.getChangeAddress();
        let payerKH: string | undefined;
        try {
          payerKH = deserializeAddress(payerAddr).pubKeyHash;
        } catch {
          payerKH = undefined;
        }
        void payerKH;
        return refundEscrow({
          invoiceId: mirror.invoiceId,
          expiry: mirror.escrowParams.expiry,
          amountLovelace: BigInt(mirror.escrowParams.amountLovelace || "0"),
          releaseKeyHash: (() => { try { return deserializeAddress(mirror.escrowParams.releaseAddress).pubKeyHash ?? ""; } catch { return ""; } })(),
          payer: bw,
          provider: createChainProvider(),
        });
      });
      setNotice(`Refund submitted (${txHash.slice(0, 16)}…).`);
      setEscrowLocked(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "refund failed");
    } finally {
      setBusy(false);
    }
  }

  async function deposit() {
    if (!mirror) return;
    setBusy(true);
    setError(null);
    try {
      const lovelace = parseAda(depositAda);
      if (lovelace <= 0n) throw new Error("deposit amount must be positive");
      const entry = {
        id: mirror.invoiceId,
        workspaceName: mirror.clientLabel,
        governance: mirror.governance,
        template: "payroll",
        threshold: 2,
        members: [],
        walletAddress: mirror.walletAddress,
        walletHash: mirror.walletHash,
        walletTokenName: mirror.walletTokenName,
        settingsPolicyId: mirror.settingsPolicyId,
        settingsAddress: mirror.settingsAddress,
        walletDeployment: mirror.walletDeployment,
        plutusWalletDeployment: mirror.plutusWalletDeployment,
        createdAt: Date.now(),
      } as unknown as RegistryEntry;
      const txHash = await withWallet(async (bw) => {
        const provider = createChainProvider();
        const network = await resolveClientNetwork(provider);
        return depositToWallet({
          entry,
          provider,
          network,
          payer: bw,
          lovelace,
          assets: lovelace === mirror.amount.filter((a) => a.unit === "lovelace").reduce((sum, a) => sum + BigInt(a.quantity), 0n) ? mirror.amount : undefined,
          metadata: {
            label: 61234n,
            value: invoiceDepositMetadata({
              id: mirror.invoiceId,
              teamId: mirror.walletHash,
              walletLabel: mirror.walletLabel,
            }),
          },
        });
      });
      setNotice(`Deposit submitted (${txHash.slice(0, 16)}…) with invoice reference. The team will see it settle.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "deposit failed");
    } finally {
      setBusy(false);
    }
  }

  if (notFound) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-[#163300]">
        <h1 className="font-serif text-3xl font-medium">Invoice not found</h1>
        <p className="mt-2 text-sm text-[#737871]">Check the link — this invoice may not have been issued yet.</p>
      </main>
    );
  }
  if (!mirror) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-[#163300]">
        <p className="text-sm text-[#737871]">{error ?? "Loading invoice…"}</p>
      </main>
    );
  }

  const now = Date.now();
  const expiry = mirror.escrowParams.expiry;
  const expired = now > expiry;
  const lovelaceTotal = mirror.amount
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);
  const terminalStatus = mirror.status === "paid" || mirror.status === "void" || mirror.status === "credited";
  const escrowAvailable =
    !!protocolSettingsRef() && lovelaceTotal > 0n && mirror.amount.length === 1 && !terminalStatus;

  return (
    <main className="min-h-screen bg-[#f4f6f1] px-4 py-10 text-[#163300]">
      <div className="mx-auto max-w-xl space-y-4">
        <div className="rounded-3xl border border-[#e4e7e2] bg-white p-6">
          <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
            Invoice {mirror.number}
          </p>
          <h1 className="mt-2 font-serif text-3xl font-medium">{mirror.clientLabel}</h1>
          <p className="mt-1 text-sm text-[#737871]">
            Amount due:{" "}
            <span className="font-medium text-[#163300]">
              {mirror.amount.map((a) => `${a.quantity} ${a.unit === "lovelace" ? "lovelace" : a.unit.slice(0, 12) + "…"}`).join(" · ")}
            </span>
          </p>
          {mirror.docHash && (
            <p className="mt-1 font-mono text-[11px] text-[#737871]">document {mirror.docHash.slice(0, 20)}…</p>
          )}
          <p className="mt-1 text-xs text-[#737871]">
            Status: {mirror.status} · escrow expiry {new Date(expiry).toLocaleString()}
          </p>
          {wallets.length > 0 && (
            <label className="mt-4 block text-sm font-medium">
              Your wallet
              <select
                className="mt-1 w-full rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm"
                value={walletId || wallets[0]!.id}
                onChange={(e) => setWalletId(e.target.value)}
              >
                {wallets.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
            </label>
          )}
          {paused && (
            <p className="mt-3 rounded-xl bg-[#fdf0f0] px-3 py-2 text-sm text-[#8a2b23]">
              Protocol paused — escrow lock/refund are locked on-chain until unpaused. Deposit still works.
            </p>
          )}
          {terminalStatus && (
            <p className="mt-3 rounded-xl bg-[#f7f9f4] px-3 py-2 text-sm text-[#737871]">
              This invoice is {mirror.status} — no further payment is needed. (A previously locked escrow can still refund after expiry.)
            </p>
          )}
          {error && <p className="mt-3 text-sm text-[#b3261e]">{error}</p>}
          {notice && <p className="mt-3 text-sm text-[#2e5b1e]">{notice}</p>}
        </div>

        {escrowAvailable && escrowLocked === false && !expired && (
          <div className="rounded-3xl border border-[#e4e7e2] bg-white p-6">
            <h2 className="font-medium">Pay via escrow (recommended)</h2>
            <p className="mt-1 text-sm text-[#737871]">
              Lock the amount in escrow: it releases to the team member only
              when they claim before expiry, otherwise you can refund after
              expiry. Review the exact datum terms before signing.
            </p>
            {!prepared ? (
              <button disabled={busy} onClick={() => void prepare()} className="mt-3 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {busy ? "Building…" : "Review escrow terms"}
              </button>
            ) : (
              <div className="mt-3 space-y-2 text-sm">
                <p>Amount: <span className="font-medium">{fmtAda(BigInt(prepared.terms.amountLovelace))}</span></p>
                <p className="font-mono text-[11px] text-[#737871]">releases to {prepared.terms.releaseAddress}</p>
                <p className="font-mono text-[11px] text-[#737871]">claimants: {prepared.terms.claimants.length} member key(s)</p>
                <p className="text-xs text-[#737871]">expires {new Date(prepared.terms.expiry).toLocaleString()} · payer {prepared.terms.payerAddress.slice(0, 18)}…</p>
                <button disabled={busy} onClick={() => void confirmLock()} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                  {busy ? "Signing…" : "Sign & lock escrow"}
                </button>
              </div>
            )}
          </div>
        )}

        {escrowLocked && (
          <div className="rounded-3xl border border-[#e4e7e2] bg-white p-6">
            <h2 className="font-medium">Escrow locked</h2>
            <p className="mt-1 text-sm text-[#737871]">
              {expired
                ? "Expiry has passed — you may refund below (unless the team already claimed)."
                : "The team member can now claim before expiry. Nothing more needed from you."}
            </p>
            {expired && (
              <button disabled={busy} onClick={() => void refund()} className="mt-3 rounded-full border border-[#163300] px-4 py-2 text-sm font-medium disabled:opacity-50">
                {busy ? "Refunding…" : "Refund escrow"}
              </button>
            )}
          </div>
        )}

        {!terminalStatus && (
        <div className="rounded-3xl border border-[#e4e7e2] bg-white p-6">
          <h2 className="font-medium">Or pay by deposit</h2>
          <p className="mt-1 text-sm text-[#737871]">
            Deposits directly into the team wallet with this invoice referenced
            in transaction metadata. Never send a plain payment to the wallet
            script address — it would be unspendable. This page builds the
            proper deposit for you.
          </p>
          <label className="mt-3 block text-sm font-medium">
            Amount (ADA)
            <input
              className="mt-1 w-full rounded-lg border border-[#d8ddd4] px-3 py-2 text-sm"
              value={depositAda}
              onChange={(e) => setDepositAda(e.target.value)}
              inputMode="decimal"
            />
          </label>
          <p className="mt-1 font-mono text-[11px] text-[#737871]">
            destination {mirror.walletAddress.slice(0, 26)}…
          </p>
          <button disabled={busy} onClick={() => void deposit()} className="mt-3 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            {busy ? "Signing…" : "Sign & deposit"}
          </button>
        </div>
        )}
      </div>
    </main>
  );
}
