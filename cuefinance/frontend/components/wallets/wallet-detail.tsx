"use client";

import { useState } from "react";

import type { WalletView } from "@/lib/onchain-reads";

function formatAda(lovelace: bigint): string {
  const ada = lovelace / 1_000_000n;
  const rem = lovelace % 1_000_000n;
  return rem === 0n ? `${ada}` : `${ada}.${rem.toString().padStart(6, "0").replace(/0+$/, "")}`;
}

export function WalletDetail({
  view,
  onDeposit,
}: {
  view: WalletView;
  onDeposit: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const { entry } = view;
  const quorum = view.config
    ? { threshold: view.config.threshold, members: view.config.members }
    : { threshold: entry.threshold, members: entry.members.map((m) => m.keyHash ?? "") };

  return (
    <div className="rounded-[28px] border border-[#e4e7e2] bg-white p-6 shadow-card sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">
            {entry.template} wallet · {entry.governance === "native" ? "native admin" : "plutus admin"}
          </p>
          <h2 className="mt-1 font-serif text-3xl font-medium tracking-tight text-[#163300]">
            {entry.workspaceName}
          </h2>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-medium ${view.found ? "bg-green-50 text-[#16a34a]" : "bg-red-50 text-[#e5484d]"}`}>
          {view.found ? "Live on-chain" : "Not found on this network"}
        </span>
      </div>

      <p className="mt-5 font-serif text-5xl font-medium tabular-nums text-[#163300]">
        {formatAda(view.lovelace)} <span className="text-xl font-normal text-[#737871]">ADA</span>
      </p>
      {view.assets.length > 0 && (
        <ul className="mt-2 space-y-1">
          {view.assets.map((a) => (
            <li key={a.unit} className="font-mono text-xs break-all text-[#737871]">
              {a.quantity} · {a.unit}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[#f4f6f1] px-3 py-1.5 font-mono text-[11px] text-[#163300]">
          {quorum.threshold}-of-{quorum.members.length} quorum
        </span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(entry.walletAddress).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1_500);
            });
          }}
          className="rounded-full border border-[#e4e7e2] px-3 py-1.5 font-mono text-[11px] text-[#163300] transition hover:bg-[#f4f6f1]"
        >
          {copied ? "Copied ✓" : "Copy address"}
        </button>
      </div>
      <p className="mt-2 font-mono text-[11px] break-all text-[#a3a39c]">{entry.walletAddress}</p>

      <div className="mt-6 border-t border-[#ececea] pt-5">
        <p className="mb-3 font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">Spending policy</p>
        {view.spenders.length === 0 ? (
          <p className="text-sm text-[#737871]">No delegated spenders (quorum-only wallet).</p>
        ) : (
          <ul className="space-y-2">
            {view.spenders.map((s) => (
              <li key={s.scriptHash} className="flex items-center justify-between rounded-[12px] bg-[#f4f6f1] px-3.5 py-2.5 text-sm">
                <span className="font-medium text-[#163300]">{s.label}</span>
                {s.periodAccSpend !== undefined ? (
                  <span className="font-mono text-xs tabular-nums text-[#737871]">
                    spent {s.periodAccSpend.toString()} lovelace this period
                  </span>
                ) : (
                  <span className="font-mono text-[11px] text-[#a3a39c]">{s.scriptHash.slice(0, 10)}…</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-6 border-t border-[#ececea] pt-5">
        <p className="mb-3 font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">Quorum members</p>
        <ul className="space-y-2">
          {entry.members.map((m) => (
            <li key={m.keyHash ?? m.address} className="flex items-center gap-3 text-sm">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#163300] text-xs font-semibold text-white">
                {(m.label || "?").slice(0, 1).toUpperCase()}
              </span>
              <span className="flex-1 text-[#163300]">{m.label}</span>
              <span className="font-mono text-[11px] text-[#a3a39c]">{m.keyHash?.slice(0, 10)}…</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-7 flex flex-wrap gap-3 border-t border-[#ececea] pt-5">
        <button
          type="button"
          onClick={onDeposit}
          disabled={!view.found}
          className="rounded-full bg-[#163300] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#1e4400] disabled:opacity-40"
        >
          Deposit
        </button>
        <button
          type="button"
          disabled
          title="Quorum ceremony — next slice"
          className="cursor-not-allowed rounded-full border border-[#e4e7e2] px-5 py-3 text-sm font-medium text-[#a3a39c]"
        >
          Update permissions · quorum
        </button>
        <button
          type="button"
          disabled
          title="Quorum ceremony — next slice"
          className="cursor-not-allowed rounded-full border border-[#e4e7e2] px-5 py-3 text-sm font-medium text-[#a3a39c]"
        >
          Close · quorum
        </button>
      </div>
      <p className="mt-3 text-xs text-[#a3a39c]">
        Update/Close activate with the signing ceremony reuse (next slice) — shown disabled rather than faked.
      </p>
    </div>
  );
}
