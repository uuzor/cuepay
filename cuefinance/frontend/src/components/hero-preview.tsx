"use client";

import { useState } from "react";

const tabs = ["Payroll", "Invoices", "Approvals"] as const;
type Tab = (typeof tabs)[number];

function PayrollCard() {
  return (
    <div className="rounded-[24px] bg-cue-night p-7 text-white sm:p-8">
      <div className="flex items-center justify-between">
        <p className="font-mono text-[11px] tracking-[0.18em] text-cue-night-sub uppercase">
          Payroll wallet
        </p>
        <span className="rounded-full bg-white/10 px-2.5 py-1 font-mono text-[11px] text-white">
          2-of-3 quorum
        </span>
      </div>
      <p className="mt-5 font-serif text-6xl font-medium tracking-tight tabular-nums">
        993 <span className="text-2xl font-normal text-cue-night-sub">ADA</span>
      </p>
      <div className="mt-7">
        <div className="flex justify-between font-mono text-[11px] text-cue-night-sub">
          <span className="tracking-wide uppercase">Weekly cap</span>
          <span className="tabular-nums">35 / 100 ADA</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full w-[35%] rounded-full bg-cue-teal" />
        </div>
      </div>
      <div className="mt-7 flex items-center justify-between border-t border-white/10 pt-5 font-mono text-[11px] text-cue-night-sub">
        <span>Next batch · Friday · 5 employees</span>
        <span className="font-medium text-cue-teal-soft">settles once ✓</span>
      </div>
    </div>
  );
}

function InvoicesCard() {
  const rows = [
    ["INV-2026-001", "Demo Client", "25 ADA", "Paid", "bg-green-50 text-cue-up"],
    ["INV-2026-002", "Studio North", "140 ADA", "Escrow locked", "bg-teal-50 text-cue-teal"],
    ["INV-2026-003", "Freelance Co", "60 ADA", "Partial · 40%", "bg-amber-50 text-amber-700"],
  ] as const;
  return (
    <div className="rounded-[24px] border border-cue-line bg-cue-card p-7 shadow-card">
      <div className="flex items-center justify-between">
        <p className="font-mono text-[11px] tracking-[0.18em] text-cue-muted uppercase">Receivables</p>
        <span className="rounded-full bg-cue-soft px-2.5 py-1 text-[11px] font-medium text-cue-text">3 open</span>
      </div>
      <ul className="mt-4 divide-y divide-cue-line">
        {rows.map(([id, who, amt, status, cls]) => (
          <li key={id} className="flex items-center gap-3 py-3.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-cue-soft font-mono text-[11px] font-medium text-cue-ink">
              {id.slice(0, 3)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-cue-ink">{who}</span>
              <span className="block font-mono text-[11px] text-cue-faint">{id}</span>
            </span>
            <span className="text-sm font-medium tabular-nums text-cue-ink">{amt}</span>
            <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${cls}`}>{status}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs leading-relaxed text-cue-muted">
        Settles only on observed deposits — or locked in on-chain escrow with
        claim/refund terms.
      </p>
    </div>
  );
}

function ApprovalsCard() {
  const rows = [
    ["B", "Finance manager", "Approved", true],
    ["C", "Approver", "Approved", true],
    ["A", "Maker", "Requested", false],
  ] as const;
  return (
    <div className="rounded-[24px] border border-cue-line bg-cue-card p-7 shadow-card">
      <div className="flex items-center justify-between">
        <p className="font-mono text-[11px] tracking-[0.18em] text-cue-muted uppercase">Bill · vendor payment</p>
        <span className="rounded-full bg-cue-teal px-2.5 py-1 text-[11px] font-medium text-white">Quorum met</span>
      </div>
      <p className="mt-5 font-serif text-4xl font-medium tracking-tight text-cue-ink">
        250 <span className="text-lg font-normal text-cue-muted">ADA</span>
      </p>
      <ul className="mt-6 space-y-2.5">
        {rows.map(([initial, role, state, done]) => (
          <li key={initial} className="flex items-center gap-3 rounded-[14px] bg-cue-soft px-3.5 py-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-cue-ink text-xs font-semibold text-white">
              {initial}
            </span>
            <span className="flex-1 text-sm text-cue-text">{role}</span>
            <span className={`text-sm font-medium ${done ? "text-cue-teal" : "text-cue-muted"}`}>{state}</span>
          </li>
        ))}
      </ul>
      <p className="mt-5 text-xs leading-relaxed text-cue-muted">
        Maker–checker enforced: the requester can never approve their own request.
      </p>
    </div>
  );
}

export function HeroPreview() {
  const [tab, setTab] = useState<Tab>("Payroll");
  return (
    <div>
      <div
        role="tablist"
        aria-label="Product preview"
        className="inline-flex rounded-full border border-cue-line bg-cue-card p-1"
      >
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-full px-4 py-1.5 font-mono text-[11px] tracking-[0.14em] uppercase transition ${
              tab === t ? "bg-cue-ink text-white" : "text-cue-muted hover:text-cue-ink"
            }`}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="mt-4 text-left">
        {tab === "Payroll" && <PayrollCard />}
        {tab === "Invoices" && <InvoicesCard />}
        {tab === "Approvals" && <ApprovalsCard />}
      </div>
    </div>
  );
}
