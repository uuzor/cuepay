"use client";

import { useEffect, useState } from "react";

import {
  subscribeClients,
  upsertClient,
  type ClientDoc,
} from "@/lib/invoices-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

const inputCls = "rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm";

export default function ClientsPage() {
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [clients, setClients] = useState<ClientDoc[]>([]);
  const [label, setLabel] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeClients(team.walletHash, keyHash, setClients);
  }, [team, keyHash]);

  async function add() {
    if (!team) return;
    setError(null);
    try {
      if (!label.trim()) throw new Error("label is required");
      await upsertClient(team, {
        label: label.trim(),
        email: email.trim() || undefined,
        address: address.trim() || undefined,
      });
      setLabel("");
      setEmail("");
      setAddress("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not add client");
    }
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        Connect your wallet and sign in (top right) to manage clients.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <p className="rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-2 text-sm text-[#8a2b23]">{error}</p>}
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
        <h2 className="font-medium">Add client</h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_2fr_auto]">
          <input className={inputCls} placeholder="Label" value={label} onChange={(e) => setLabel(e.target.value)} />
          <input className={inputCls} placeholder="Email (optional)" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className={inputCls} placeholder="Address (optional — for refunds/contact, not payment)" value={address} onChange={(e) => setAddress(e.target.value)} />
          <button onClick={() => void add()} className="rounded-lg bg-[#163300] px-4 py-2 text-sm font-medium text-white">
            Add
          </button>
        </div>
      </div>
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
        <h2 className="font-medium">Clients</h2>
        {clients.length === 0 ? (
          <p className="mt-2 text-sm text-[#737871]">No clients yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-[#eef0ea]">
            {clients.map((c) => (
              <li key={c.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                <span className="font-medium">{c.label}</span>
                <span className="text-[#737871]">
                  {c.email ?? ""} {c.address ? `· ${c.address.slice(0, 18)}…` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
