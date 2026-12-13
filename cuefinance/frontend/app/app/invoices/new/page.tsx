"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Asset } from "@meshsdk/core";

import {
  createInvoiceDoc,
  subscribeClients,
  upsertClient,
  type ClientDoc,
} from "@/lib/invoices-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

const inputCls = "w-full rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm";

function parseAdaToLovelace(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error(`invalid ADA amount: ${s}`);
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt((frac || "0").padEnd(6, "0"));
}

export default function NewInvoicePage() {
  const router = useRouter();
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [clients, setClients] = useState<ClientDoc[]>([]);
  const [clientId, setClientId] = useState("");
  const [newClient, setNewClient] = useState(false);
  const [cLabel, setCLabel] = useState("");
  const [cEmail, setCEmail] = useState("");
  const [cAddress, setCAddress] = useState("");
  const [number, setNumber] = useState(`INV-${new Date().getFullYear()}-${String(Date.now()).slice(-4)}`);
  const [ada, setAda] = useState("");
  const [tokens, setTokens] = useState<{ unit: string; quantity: string }[]>([]);
  const [dueDate, setDueDate] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeClients(team.walletHash, keyHash, setClients);
  }, [team, keyHash]);

  async function onSubmit() {
    if (!team) return;
    setBusy(true);
    setError(null);
    try {
      if (!keyHash) throw new Error("Connect your wallet and sign in first (top right).");
      let client;
      if (newClient) {
        const id = await upsertClient(team, {
          label: cLabel.trim(),
          email: cEmail.trim() || undefined,
          address: cAddress.trim() || undefined,
        });
        client = { id, label: cLabel.trim(), email: cEmail.trim() || undefined, address: cAddress.trim() || undefined };
      } else {
        const found = clients.find((c) => c.id === clientId);
        if (!found) throw new Error("select a client or create a new one");
        client = { id: found.id, label: found.label, email: found.email, address: found.address };
      }
      const amount: Asset[] = [];
      if (ada.trim()) amount.push({ unit: "lovelace", quantity: parseAdaToLovelace(ada).toString() });
      for (const t of tokens) {
        if (!t.unit.trim() || !t.quantity.trim()) continue;
        amount.push({ unit: t.unit.trim(), quantity: t.quantity.trim() });
      }
      if (amount.length === 0) throw new Error("enter an amount");
      const created = await createInvoiceDoc(
        team,
        {
          number: number.trim(),
          client,
          amount,
          dueAt: dueDate ? new Date(`${dueDate}T23:59:59`).getTime() : undefined,
          memo: memo.trim() || undefined,
        },
        keyHash,
      );
      router.push(`/app/invoices/${created.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not create invoice");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl rounded-2xl border border-[#e4e7e2] bg-white p-6">
      <h2 className="font-serif text-2xl font-medium">New invoice</h2>
      <p className="mt-1 text-sm text-[#737871]">
        Drafts stay in the workspace until issued. Issuing freezes the document
        hash and publishes the payer link.
      </p>
      <div className="mt-5 space-y-4">
        <label className="block text-sm font-medium">
          Client
          {newClient ? (
            <span className="mt-1 block space-y-2">
              <input className={inputCls} placeholder="Client label" value={cLabel} onChange={(e) => setCLabel(e.target.value)} />
              <input className={inputCls} placeholder="Email (optional)" value={cEmail} onChange={(e) => setCEmail(e.target.value)} />
              <input className={inputCls} placeholder="Client address (optional, for refunds/contact)" value={cAddress} onChange={(e) => setCAddress(e.target.value)} />
            </span>
          ) : (
            <select className={inputCls} value={clientId} onChange={(e) => setClientId(e.target.value)}>
              <option value="">Select a client…</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          )}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={newClient} onChange={(e) => setNewClient(e.target.checked)} />
          New client
        </label>
        <label className="block text-sm font-medium">
          Invoice number
          <input className={inputCls} value={number} onChange={(e) => setNumber(e.target.value)} />
        </label>
        <label className="block text-sm font-medium">
          Amount (ADA)
          <input className={inputCls} value={ada} onChange={(e) => setAda(e.target.value)} placeholder="25" inputMode="decimal" />
        </label>
        {tokens.map((t, i) => (
          <div key={i} className="flex gap-2">
            <input className={inputCls} placeholder="asset unit (policy+name hex)" value={t.unit} onChange={(e) => setTokens(tokens.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))} />
            <input className={`${inputCls} w-32`} placeholder="qty" value={t.quantity} onChange={(e) => setTokens(tokens.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} />
            <button type="button" className="text-sm text-[#737871]" onClick={() => setTokens(tokens.filter((_, j) => j !== i))}>remove</button>
          </div>
        ))}
        <button type="button" className="text-sm font-medium text-[#163300] underline" onClick={() => setTokens([...tokens, { unit: "", quantity: "" }])}>
          + Add token asset
        </button>
        <label className="block text-sm font-medium">
          Due date (optional)
          <input className={inputCls} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </label>
        <label className="block text-sm font-medium">
          Memo
          <input className={inputCls} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </label>
        {error && <p className="text-sm text-[#b3261e]">{error}</p>}
        <button type="button" disabled={busy || !team} onClick={() => void onSubmit()} className="w-full rounded-full bg-[#163300] px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? "Saving…" : "Save draft"}
        </button>
      </div>
    </div>
  );
}
