"use client";

import { use, useEffect, useMemo, useRef, useState } from "react";
import { BrowserWallet } from "@meshsdk/wallet";
import { deserializeAddress } from "@meshsdk/core";
import { invoiceDepositMetadata, lovelaceOf } from "cuefinance-off-chain";

import { depositToWallet } from "@/lib/deposit";
import { claimEscrow, findEscrowUtxo, protocolSettingsRef } from "@/lib/escrow-execute";
import {
  creditInvoiceDoc,
  issueInvoiceDoc,
  loadInvoiceDoc,
  markInvoicePaidManually,
  reconcileInvoiceFromChain,
  recordEscrowEvent,
  subscribeInvoice,
  syncPublicMirror,
  voidInvoiceDoc,
  type StoredInvoice,
} from "@/lib/invoices-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import { createChainProvider, resolveClientNetwork } from "@/lib/wizard-execute";

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const entries = useRegistry();
  const { team: selectedTeam } = useSelectedTeam(entries);
  const [invoice, setInvoice] = useState<StoredInvoice | null>(null);
  const [teamId, setTeamId] = useState<string>("");
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [walletId, setWalletId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [escrowFound, setEscrowFound] = useState<boolean | null>(null);
  const reconciledRef = useRef<string>("");
  const providerRef = useRef(createChainProvider());

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  const entry = useMemo(
    () => entries.find((e) => e.walletHash === (invoice?.teamId || teamId)) ?? selectedTeam ?? entries[0] ?? null,
    [entries, invoice?.teamId, teamId, selectedTeam],
  );

  // Locate the invoice's team (selected first, then other registry teams).
  useEffect(() => {
    if (invoice || entries.length === 0) return;
    let cancelled = false;
    void (async () => {
      const candidates = [
        selectedTeam?.walletHash,
        ...entries.map((e) => e.walletHash),
      ].filter((h): h is string => !!h);
      for (const tid of [...new Set(candidates)]) {
        try {
          const found = await loadInvoiceDoc(tid, id);
          if (found && !cancelled) {
            setTeamId(tid);
            setInvoice(found);
            return;
          }
        } catch {
          // try next candidate
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [entries, selectedTeam, invoice, id]);

  useEffect(() => {
    if (!teamId) return;
    return subscribeInvoice(teamId, id, setInvoice);
  }, [teamId, id]);

  // Chain reconciliation on load (contract-first settlement) + escrow probe.
  useEffect(() => {
    if (!invoice || !entry || !keyHash) return;
    const guardKey = `${invoice.id}:${invoice.status}:${invoice.paidAmount.length}`;
    if (reconciledRef.current === guardKey) return;
    reconciledRef.current = guardKey;
    void (async () => {
      try {
        await reconcileInvoiceFromChain(entry, invoice, providerRef.current, keyHash);
      } catch {
        // reconciliation is best-effort; DB cache remains displayed
      }
      try {
        const found = protocolSettingsRef()
          ? await findEscrowUtxo(providerRef.current, id, invoice.escrow?.expiry
              ? {
                  amountLovelace: lovelaceOf(invoice.amount),
                  expiry: invoice.escrow.expiry,
                  releaseKeyHash: (() => {
                    try {
                      return deserializeAddress(invoice.escrow?.releaseAddress ?? "").pubKeyHash ?? "";
                    } catch {
                      return "";
                    }
                  })(),
                }
              : undefined)
          : null;
        setEscrowFound(!!found);
        if (found && invoice.escrow?.expiry && !invoice.escrow?.lockTxHash && keyHash) {
          await recordEscrowEvent(entry, invoice.id, keyHash, { lockTxHash: found.utxo.input.txHash }, "escrow_locked").catch(() => {});
        }
      } catch {
        setEscrowFound(false);
      }
    })();
  }, [invoice, entry, keyHash, id]);

  async function act(fn: () => Promise<unknown>, okMsg?: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (okMsg) setNotice(okMsg);
    } catch (e) {
      setError(e instanceof Error ? e.message : "action failed");
    } finally {
      setBusy(false);
    }
  }

  async function claim() {
    if (!entry || !invoice || !keyHash) return;
    await act(async () => {
      const wid = walletId || wallets[0]?.id;
      if (!wid) throw new Error("no wallet installed");
      const bw = await BrowserWallet.enable(wid);
      const addr = await bw.getChangeAddress();
      const hash = deserializeAddress(addr).pubKeyHash;
      const memberHashes = entry.members.map((m) => m.keyHash).filter((h): h is string => !!h);
      if (!hash || !memberHashes.includes(hash)) {
        throw new Error("claim signer must be a team member wallet");
      }
      const txHash = await claimEscrow({
        entry,
        invoice,
        provider: providerRef.current,
        claimant: bw,
        claimantKeyHash: hash ?? keyHash,
      });
      await recordEscrowEvent(entry, invoice.id, keyHash, { claimedTxHash: txHash }, "escrow_claimed");
      setNotice(`Escrow claimed (${txHash.slice(0, 12)}…). Now deposit the proceeds into the team wallet below.`);
      setEscrowFound(false);
    });
  }

  async function depositProceeds() {
    if (!entry || !invoice || !keyHash) return;
    await act(async () => {
      const wid = walletId || wallets[0]?.id;
      if (!wid) throw new Error("no wallet installed");
      const bw = await BrowserWallet.enable(wid);
      const provider = providerRef.current;
      const network = await resolveClientNetwork(provider);
      const domain = { id: invoice.id, teamId: invoice.teamId, walletLabel: invoice.walletLabel };
      const txHash = await depositToWallet({
        entry,
        provider,
        network,
        payer: bw,
        lovelace: lovelaceOf(invoice.amount),
        metadata: { label: 61234n, value: invoiceDepositMetadata(domain) },
      });
      setNotice(`Proceeds deposited (${txHash.slice(0, 12)}…).`);
      await reconcileInvoiceFromChain(entry, invoice, provider, keyHash).catch(() => {});
    });
  }

  if (!entry) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) return <p className="text-sm text-[#737871]">Connect your wallet and sign in to view this invoice.</p>;
  if (!invoice) return <p className="text-sm text-[#737871]">Loading invoice…</p>;

  const payerLink = `${window.location.origin}/i/${invoice.id}`;
  const expiry = invoice.escrow?.expiry ?? invoice.dueAt ?? 0;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-2xl font-medium">
              {invoice.number} · {invoice.client.label}
            </h2>
            <p className="mt-1 text-sm text-[#737871]">
              {invoice.status} · paid {fmtAda(lovelaceOf(invoice.paidAmount))} of{" "}
              {fmtAda(lovelaceOf(invoice.amount))}
              {invoice.dueAt ? ` · due ${new Date(invoice.dueAt).toLocaleDateString()}` : ""}
            </p>
            {invoice.docHash && (
              <p className="mt-1 font-mono text-[11px] text-[#737871]">docHash {invoice.docHash.slice(0, 24)}…</p>
            )}
            {invoice.memo && <p className="mt-2 text-sm">{invoice.memo}</p>}
          </div>
          <span className="rounded-full bg-[#eef3e6] px-3 py-1 text-xs font-medium capitalize">
            {invoice.status.replace("_", " ")}
          </span>
        </div>

        {error && <p className="mt-3 text-sm text-[#b3261e]">{error}</p>}
        {notice && <p className="mt-3 text-sm text-[#2e5b1e]">{notice}</p>}

        <div className="mt-5 flex flex-wrap gap-2">
          {invoice.status === "draft" && (
            <button disabled={busy} onClick={() => void act(() => issueInvoiceDoc(entry, invoice.id, keyHash), "Invoice issued — payer link is live.")} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              Issue invoice
            </button>
          )}
          {(invoice.status === "sent" || invoice.status === "partially_paid") && (
            <>
              <button disabled={busy} onClick={() => void act(() => creditInvoiceDoc(entry, invoice.id, keyHash, window.prompt("Credit reason (optional)") ?? undefined), "Invoice credited.")} className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50">
                Credit note
              </button>
              <button disabled={busy} onClick={() => void act(() => markInvoicePaidManually(entry, invoice.id, keyHash), "Marked paid manually (flagged as manual settlement).")} className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50">
                Mark paid (manual)
              </button>
            </>
          )}
          {(invoice.status === "draft" || invoice.status === "sent") && (
            <button disabled={busy} onClick={() => void act(() => voidInvoiceDoc(entry, invoice.id, keyHash), "Invoice voided.")} className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50">
              Void
            </button>
          )}
          {invoice.status !== "draft" && (
            <button
              onClick={() => {
                void navigator.clipboard?.writeText(payerLink);
                setNotice("Payer link copied.");
              }}
              className="rounded-full border border-[#163300] px-4 py-2 text-sm font-medium"
            >
              Copy payer link
            </button>
          )}
          <button onClick={() => window.print()} className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium">
            Print
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await reconcileInvoiceFromChain(entry, invoice, providerRef.current, keyHash);
                setNotice("Refreshed settlement from chain.");
              })
            }
            className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            Refresh from chain
          </button>
          {invoice.status !== "draft" && (
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const ok = await syncPublicMirror(entry, invoice);
                  if (!ok) throw new Error("payer-link publish failed — check rules/session and retry");
                  setNotice("Payer link published.");
                })
              }
              className="rounded-full border border-[#d8ddd4] px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              Publish payer link
            </button>
          )}
        </div>
        {invoice.status !== "draft" && (
          <p className="mt-2 font-mono text-[11px] text-[#737871]">{payerLink}</p>
        )}
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h3 className="font-medium">Escrow</h3>
        <p className="mt-1 text-sm text-[#737871]">
          {protocolSettingsRef()
            ? escrowFound
              ? "A live escrow UTxO for this invoice exists on-chain."
              : "No live escrow UTxO found on-chain for this invoice (payer may lock via the payer link, or settlement proceeds via deposit)."
            : "Protocol settings are not configured in this frontend — escrow path unavailable (deposit path still works)."}
        </p>
        {expiry > 0 && (
          <p className="mt-1 text-xs text-[#737871]">
            Expiry {new Date(expiry).toLocaleString()}
            {invoice.escrow?.releaseAddress
              ? ` · releases to ${invoice.escrow.releaseAddress.slice(0, 22)}… (member wallet)`
              : ""}
          </p>
        )}
        {escrowFound && !invoice.escrow?.claimedTxHash && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <select
              className="rounded-lg border border-[#d8ddd4] bg-white px-2 py-2 text-sm"
              value={walletId || wallets[0]?.id || ""}
              onChange={(e) => setWalletId(e.target.value)}
              aria-label="Claimant wallet"
            >
              {wallets.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
            <button disabled={busy} onClick={() => void claim()} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {busy ? "Claiming…" : "Claim escrow"}
            </button>
          </div>
        )}
        {invoice.escrow?.claimedTxHash && (
          <div className="mt-4">
            <p className="font-mono text-[11px] text-[#737871]">claimed: {invoice.escrow.claimedTxHash}</p>
            {invoice.status !== "paid" && (
              <button disabled={busy} onClick={() => void depositProceeds()} className="mt-2 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                Deposit proceeds into team wallet
              </button>
            )}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h3 className="font-medium">Timeline</h3>
        <ul className="mt-3 space-y-2 text-sm">
          {invoice.history.map((h, i) => (
            <li key={i} className="flex gap-3">
              <span className="font-mono text-[11px] text-[#737871]">{new Date(h.at).toLocaleString()}</span>
              <span className="font-medium capitalize">{h.event}</span>
              <span className="text-[#737871]">{h.detail ?? ""}</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-[#737871]">
          Settlement shown here is re-derived from chain observations on load;
          the workspace copy is a cache. Manual settlements stay flagged.
        </p>
      </div>
    </div>
  );
}
