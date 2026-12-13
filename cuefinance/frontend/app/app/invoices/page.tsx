"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { invoicesToCsv, lovelaceOf, parseInvoicesCsv } from "cuefinance-off-chain";

import {
  loadInvoiceDoc,
  subscribeInvoices,
  toDomainInvoice,
  type StoredInvoice,
} from "@/lib/invoices-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import { walletLabelOf } from "@/lib/requests-store";
import { doc, collection, writeBatch } from "firebase/firestore";
import { clientDb } from "@/lib/firebase";

const TABS = ["all", "draft", "sent", "partially_paid", "paid", "credited", "void"] as const;
type Tab = (typeof TABS)[number];

function fmtAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac} ADA` : `${whole} ADA`;
}

export default function InvoicesPage() {
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [invoices, setInvoices] = useState<StoredInvoice[]>([]);
  const [tab, setTab] = useState<Tab>("all");
  const [showImport, setShowImport] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeInvoices(team.walletHash, keyHash, setInvoices);
  }, [team, keyHash]);

  const visible = useMemo(
    () => (tab === "all" ? invoices : invoices.filter((i) => i.status === tab)),
    [invoices, tab],
  );

  function downloadCsv() {
    const csv = invoicesToCsv(invoices.map(toDomainInvoice));
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "cuefinance-invoices.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importCsv() {
    if (!team || !keyHash) return;
    setError(null);
    try {
      const parsed = parseInvoicesCsv(csvText);
      if (parsed.length === 0) throw new Error("no invoice rows found");
      for (const inv of parsed) {
        if (inv.dueAt !== undefined && Number.isNaN(inv.dueAt)) {
          throw new Error(`invoice ${inv.id}: due_at is not a valid timestamp`);
        }
        for (const a of inv.amount) {
          if (!/^\d+$/.test(a.quantity) || BigInt(a.quantity) <= 0n) {
            throw new Error(`invoice ${inv.id}: quantity must be a positive integer`);
          }
        }
        const existing = await loadInvoiceDoc(team.walletHash, inv.id);
        if (existing) throw new Error(`invoice ${inv.id} already exists — refusing partial import`);
      }
      const col = collection(clientDb(), "teams", team.walletHash, "invoices");
      const batch = writeBatch(clientDb());
      const memberKeyHashes = team.members.map((m) => m.keyHash).filter((h): h is string => !!h);
      for (const inv of parsed) {
        const aggregated = new Map<string, bigint>();
        for (const a of inv.amount) aggregated.set(a.unit, (aggregated.get(a.unit) ?? 0n) + BigInt(a.quantity));
        const stored: StoredInvoice = {
          ...inv,
          amount: [...aggregated.entries()].map(([unit, quantity]) => ({ unit, quantity: quantity.toString() })),
          createdAt: Date.now(),
          teamId: team.walletHash,
          walletLabel: walletLabelOf(team),
          status: "draft",
          paidAmount: [],
          settlementTxHashes: [],
          memberKeyHashes,
          escrow: {
            expiry: inv.dueAt ?? 0,
            releaseAddress: team.members.find((m) => m.keyHash === keyHash)?.address ?? team.members[0]?.address,
          },
          history: [{ at: Date.now(), by: keyHash, event: "created", detail: "csv-import" }],
        };
        batch.set(doc(col, inv.id), stored);
      }
      await batch.commit();
      setNotice(`Imported ${parsed.length} invoice draft(s) from CSV.`);
      setShowImport(false);
      setCsvText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "CSV import failed");
    }
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        Connect your wallet and sign in (top right) to load invoices.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <p className="rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-2 text-sm text-[#8a2b23]">{error}</p>}
      {notice && <p className="rounded-xl border border-[#cfe3c3] bg-[#f2f8ec] px-4 py-2 text-sm text-[#2e5b1e]">{notice}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-full px-3 py-1.5 text-xs font-medium capitalize ${
                tab === t ? "bg-[#163300] text-white" : "border border-[#d8ddd4] bg-white"
              }`}
            >
              {t.replace("_", " ")}
            </button>
          ))}
        </div>
        <span className="flex gap-2">
          <button onClick={() => setShowImport((v) => !v)} className="rounded-full border border-[#163300] px-3 py-2 text-sm font-medium">
            Import CSV
          </button>
          <button onClick={downloadCsv} className="rounded-full border border-[#d8ddd4] px-3 py-2 text-sm font-medium">
            Export CSV
          </button>
          <Link href="/app/invoices/new" className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white">
            New invoice
          </Link>
        </span>
      </div>

      {showImport && (
        <div className="space-y-2 rounded-2xl border border-[#e4e7e2] bg-white p-4">
          <p className="text-xs text-[#737871]">
            Columns: id,number,team_id,wallet_label,client_id,client_label,client_email,status,unit,quantity,due_at,tx_hash — one row per asset; imports land as drafts (status/amounts from the file are reset).
          </p>
          <textarea
            className="h-28 w-full rounded-lg border border-[#d8ddd4] px-3 py-2 font-mono text-xs"
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
          <input
            type="file"
            accept=".csv,text/csv"
            className="text-sm"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void f.text().then(setCsvText);
            }}
          />
          <button onClick={() => void importCsv()} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white">
            Import as drafts
          </button>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-[#e4e7e2] bg-white">
        {visible.length === 0 ? (
          <p className="p-6 text-sm text-[#737871]">No invoices in this state yet.</p>
        ) : (
          <ul className="divide-y divide-[#eef0ea]">
            {visible.map((inv) => (
              <li key={inv.id}>
                <Link href={`/app/invoices/${inv.id}`} className="flex items-center justify-between gap-4 px-5 py-3 hover:bg-[#f7f9f4]">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {inv.number} · {inv.client.label}
                    </span>
                    <span className="block text-xs text-[#737871]">
                      {inv.status} · paid {fmtAda(lovelaceOf(inv.paidAmount))} of {fmtAda(lovelaceOf(inv.amount))}
                      {inv.dueAt ? ` · due ${new Date(inv.dueAt).toLocaleDateString()}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{fmtAda(lovelaceOf(inv.amount))}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
