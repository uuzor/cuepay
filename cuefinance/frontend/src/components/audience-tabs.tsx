"use client";

import { useState } from "react";

const audiences = {
  "Finance teams": {
    heading: "Run the whole money operation from one wallet policy",
    points: [
      "Treasury, operating and payroll sub-wallets, each capped on-chain",
      "Batch payments and payroll in single transactions — exactly once",
      "Invoices settled by observed deposits or locked in escrow",
    ],
  },
  Approvers: {
    heading: "See only what needs your signature",
    points: [
      "Inbox routed by role, tag and amount tier — need-to-know visibility",
      "Maker–checker enforced: you can never approve your own request",
      "Tier breaches need named checkers, verified by script, not by trust",
    ],
  },
  Employees: {
    heading: "Get paid on-chain, verify it yourself",
    points: [
      "Salary arrives in your own wallet — no platform custody",
      "Payslips anchor to the batch transaction hash",
      "Submit expenses/requests without touching team funds",
    ],
  },
} as const;

type Audience = keyof typeof audiences;

export function AudienceTabs() {
  const [tab, setTab] = useState<Audience>("Finance teams");
  const active = audiences[tab];
  return (
    <div>
      <div
        role="tablist"
        aria-label="Who cuefinance is for"
        className="inline-flex flex-wrap gap-1 rounded-full border border-cue-line bg-cue-card p-1"
      >
        {(Object.keys(audiences) as Audience[]).map((t) => (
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
      <div className="mt-8 grid items-start gap-8 lg:grid-cols-2">
        <h3 className="font-serif text-3xl leading-snug font-medium tracking-tight text-cue-ink">
          {active.heading}
        </h3>
        <ul className="divide-y divide-cue-line">
          {active.points.map((p) => (
            <li key={p} className="flex gap-3 py-3.5 text-[15px] leading-relaxed text-cue-text">
              <span aria-hidden className="mt-1 font-mono text-xs text-cue-teal">—</span>
              {p}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
