"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { PaymentRequest } from "cuefinance-off-chain";

import {
  createRequestDoc,
  submitRequestDoc,
} from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

function parseAdaToLovelace(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error(`invalid ADA amount: ${s}`);
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0") || "0");
}

const inputCls =
  "w-full rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm";

export default function NewRequestPage() {
  const router = useRouter();
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [kind, setKind] = useState<PaymentRequest["kind"]>("direct");
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [ada, setAda] = useState("");
  const [tokens, setTokens] = useState<{ unit: string; quantity: string }[]>([]);
  const [tag, setTag] = useState("");
  const [memo, setMemo] = useState("");
  const [submitNow, setSubmitNow] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  async function onSubmit() {
    if (!team) return;
    setBusy(true);
    setError(null);
    try {
      if (!keyHash) throw new Error("Connect your wallet and sign in first (top right).");
      const amount: PaymentRequest["amount"] = [];
      if (ada.trim()) {
        amount.push({ unit: "lovelace", quantity: parseAdaToLovelace(ada).toString() });
      }
      for (const t of tokens) {
        if (!t.unit.trim() || !t.quantity.trim()) continue;
        if (!/^\d+$/.test(t.quantity.trim())) throw new Error(`invalid token quantity: ${t.quantity}`);
        amount.push({ unit: t.unit.trim(), quantity: t.quantity.trim() });
      }
      if (amount.length === 0) throw new Error("enter an amount");
      const created = await createRequestDoc(
        team,
        {
          kind,
          counterparty: {
            id: crypto.randomUUID(),
            label: label.trim(),
            address: address.trim(),
          },
          amount,
          tag: tag.trim() || undefined,
          memo: memo.trim() || undefined,
        },
        keyHash,
      );
      if (submitNow) {
        await submitRequestDoc(team, created.id, keyHash);
      }
      router.push(`/app/requests/${created.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not create request");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl rounded-2xl border border-[#e4e7e2] bg-white p-6">
      <h2 className="font-serif text-2xl font-medium">New payment request</h2>
      <p className="mt-1 text-sm text-[#737871]">
        Drafts are workspace records. Nothing moves on-chain until approvals
        are collected and the quorum signs the execution ceremony.
      </p>
      <div className="mt-5 space-y-4">
        <label className="block text-sm font-medium">
          Kind
          <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value as PaymentRequest["kind"])}>
            <option value="direct">Direct payment</option>
            <option value="bill">Bill</option>
            <option value="expense">Expense</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Counterparty label
          <input className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Studio North" />
        </label>
        <label className="block text-sm font-medium">
          Counterparty address
          <input className={inputCls} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="addr1…" />
        </label>
        <label className="block text-sm font-medium">
          Amount (ADA)
          <input className={inputCls} value={ada} onChange={(e) => setAda(e.target.value)} placeholder="25.5" inputMode="decimal" />
        </label>
        {tokens.map((t, i) => (
          <div key={i} className="flex gap-2">
            <input
              className={inputCls}
              placeholder="asset unit (policy+name hex)"
              value={t.unit}
              onChange={(e) => setTokens(tokens.map((x, j) => (j === i ? { ...x, unit: e.target.value } : x)))}
            />
            <input
              className={`${inputCls} w-32`}
              placeholder="qty"
              value={t.quantity}
              onChange={(e) => setTokens(tokens.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))}
            />
            <button type="button" className="text-sm text-[#737871]" onClick={() => setTokens(tokens.filter((_, j) => j !== i))}>
              remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="text-sm font-medium text-[#163300] underline"
          onClick={() => setTokens([...tokens, { unit: "", quantity: "" }])}
        >
          + Add token asset
        </button>
        <label className="block text-sm font-medium">
          Tag (department)
          <input className={inputCls} value={tag} onChange={(e) => setTag(e.target.value)} placeholder="optional" />
        </label>
        <label className="block text-sm font-medium">
          Memo
          <input className={inputCls} value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="optional" />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={submitNow} onChange={(e) => setSubmitNow(e.target.checked)} />
          Submit for approval immediately
        </label>
        {error && <p className="text-sm text-[#b3261e]">{error}</p>}
        <button
          type="button"
          disabled={busy || !team}
          onClick={() => void onSubmit()}
          className="w-full rounded-full bg-[#163300] px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? "Saving…" : submitNow ? "Create & submit" : "Save draft"}
        </button>
      </div>
    </div>
  );
}
