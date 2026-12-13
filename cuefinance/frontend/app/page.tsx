import Link from "next/link";
import { Banknote, Check, FileText, LockKeyhole } from "lucide-react";

import { WalletConnect } from "@/components/wallet-connect";

const REPO = "https://github.com/uuzor/cuepay/blob/main/cuefinance";

const features = [
  {
    title: "Team smart wallets",
    body: "Treasury, operating and payroll sub-wallets under one team quorum — each with its own on-chain spending policy.",
  },
  {
    title: "No single-key admin",
    body: "Admin authority is a native M-of-N script or a Plutus authorizer reading live config. One leaked key cannot drain a team.",
  },
  {
    title: "Approvals that bind",
    body: "Requests travel draft → approved → queued → executed, maker–checker enforced, exactly once.",
  },
  {
    title: "Batch payroll",
    body: "Five salaries or five hundred — one batch transaction per chunk, duplicate lines can never pay twice.",
  },
  {
    title: "Invoices & escrow",
    body: "Issue invoices, settle by observed deposits, or lock terms in on-chain escrow: claim before expiry, refund after.",
  },
  {
    title: "Tiered approval policy",
    body: "Spends above a lovelace or token bound additionally require named checker signatures — enforced by script.",
  },
];

const steps = [
  ["Set your team up", "Name the workspace, add members by wallet, pick the quorum. Their keyhashes are the membership."],
  ["Set the guardrails", "Caps, allowlists and approval tiers become delegated spenders on the wallet itself."],
  ["Let work flow", "Requests, approvals, batches and payroll — signed by quorum members in their own wallets."],
  ["Protected by quorum", "Close and rotation demand more, not less. One person can never move the money alone."],
] as const;

const demoSteps = [
  ["F0", "Identity", "Members connect wallets; keyhash is identity"],
  ["F1", "Team + payroll wallet", "Native quorum created, wallet funded 1000 ADA"],
  ["F2", "Request → approvals → spend", "Maker A, checkers B+C, 10 ADA paid"],
  ["F3", "Payroll batch", "5 employees in one tx; re-run settles nothing"],
  ["F4", "Invoice escrow", "Locked by client → claimed → deposited (+25 ADA)"],
  ["F5", "Live rotation", "Settings rotate by themselves; removed member refused"],
] as const;

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#163300]";
const primaryButton = `inline-flex items-center rounded-lg bg-[#163300] px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-[#1e4400] ${focusRing}`;
const secondaryButton = `inline-flex items-center rounded-lg border border-[#e4e7e2] bg-white px-6 py-3 text-sm font-medium text-[#163300] transition-colors hover:bg-[#f4f6f1] ${focusRing}`;
const eyebrowCls = "font-mono text-xs text-[#737871]";

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-white text-[#454745]">
      {/* header */}
      <header className="sticky top-0 z-40 border-b border-[#e4e7e2] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <span className="text-lg font-medium tracking-tight text-[#163300]">
            cuefinance
          </span>
          <nav className="hidden items-center gap-7 text-sm text-[#454745] md:flex">
            <a href="#how" className={`transition-colors hover:text-[#163300] ${focusRing}`}>How it works</a>
            <a href="#security" className={`transition-colors hover:text-[#163300] ${focusRing}`}>Security</a>
            <a href="#demo" className={`transition-colors hover:text-[#163300] ${focusRing}`}>Demo</a>
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#163300] ${focusRing}`}>
              Build notes
            </a>
          </nav>
          <div className="flex items-center gap-2">
            <Link
              href="/app"
              className={`rounded-lg px-4 py-2 text-sm font-medium text-[#163300] transition-colors hover:bg-[#f4f6f1] ${focusRing}`}
            >
              Log in
            </Link>
            <WalletConnect />
          </div>
        </div>
      </header>

      {/* hero — centered headline, product preview below */}
      <section className="mx-auto max-w-6xl px-6 pt-24 pb-20">
        <div className="mx-auto max-w-3xl text-center">
          <p className={eyebrowCls}>Money Finance for Cardano</p>
          <h1 className="mt-6 font-display text-6xl leading-[1.02] text-[#163300] sm:text-7xl">
            Team money moves
            <br />
            only by quorum
          </h1>
          <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-[#454745]">
            Sub-wallets for treasury, operations and payroll on Cardano.
            Requests need maker–checker approval; spends need signatures
            from a quorum of member wallets. No single key can drain
            the treasury.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/wizard" className={primaryButton}>
              Create your workspace
            </Link>
            <a href="#how" className={secondaryButton}>
              See how it works
            </a>
          </div>
        </div>

        {/* treasury preview (presentational): the demo's own objects, as ledger rows */}
        <div aria-hidden className="mx-auto mt-16 max-w-3xl rounded-2xl bg-[#163300] p-6 text-white sm:p-8">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs text-white/70">Team treasury</p>
            <p className="font-mono text-xs text-white/70">2-of-3 quorum</p>
          </div>
          <p className="mt-8 text-sm text-white/70">Available balance</p>
          <p className="mt-1 text-5xl font-medium tracking-tight tabular-nums">
            993 <span className="text-xl font-normal text-white/60">ADA</span>
          </p>
          <div className="mt-8 divide-y divide-white/10 border-t border-white/10">
            <div className="flex items-center gap-3 py-3">
              <Banknote size={16} strokeWidth={1.5} className="shrink-0 text-white/70" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Payroll batch</p>
                <p className="text-xs text-white/60">5 employees · one tx</p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs text-[#9fe870]">
                <Check size={14} strokeWidth={1.5} /> settled once
              </span>
            </div>
            <div className="flex items-center gap-3 py-3">
              <FileText size={16} strokeWidth={1.5} className="shrink-0 text-white/70" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Payment request</p>
                <p className="text-xs text-white/60">10 ADA · maker–checker</p>
              </div>
              <span className="text-xs text-white/70 tabular-nums">2 of 3 approvals</span>
            </div>
            <div className="flex items-center gap-3 py-3">
              <LockKeyhole size={16} strokeWidth={1.5} className="shrink-0 text-white/70" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Invoice escrow</p>
                <p className="text-xs text-white/60">Locked by client</p>
              </div>
              <span className="text-xs text-white/70">Claim before expiry</span>
            </div>
          </div>
        </div>

        <p className="mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-center font-mono text-xs text-[#737871]">
          <span>M-of-N native or Plutus quorum</span>
          <span aria-hidden className="hidden sm:inline">·</span>
          <span>Maker–checker approvals</span>
          <span aria-hidden className="hidden sm:inline">·</span>
          <span>Exactly-once batches</span>
        </p>
      </section>

      {/* how it works */}
      <section id="how" className="scroll-mt-24 border-y border-[#e4e7e2] bg-white">
        <div className="mx-auto max-w-6xl px-6 py-24">
          <div className="mx-auto max-w-2xl text-center">
            <p className={eyebrowCls}>How it works</p>
            <h2 className="mt-4 font-display text-4xl leading-[1.05] text-[#163300] sm:text-5xl">
              From request to settlement, in order
            </h2>
          </div>
          <div className="mt-16 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map(([t, b], i) => (
              <article key={t} className="border-t border-[#e4e7e2] pt-4">
                <p className="font-mono text-xs text-[#737871] tabular-nums">0{i + 1}</p>
                <h3 className="mt-3 text-base font-medium text-[#163300]">{t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#454745]">{b}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* features */}
      <section className="mx-auto max-w-6xl px-6 py-24">
        <div className="mx-auto max-w-2xl text-center">
          <p className={eyebrowCls}>One team wallet, many ways to move</p>
          <h2 className="mt-4 font-display text-4xl leading-[1.05] text-[#163300] sm:text-5xl">
            What the wallet governs
          </h2>
        </div>
        <div className="mx-auto mt-16 max-w-4xl divide-y divide-[#e4e7e2]">
          {features.map((f, i) => (
            <article key={f.title} className="grid gap-2 py-5 sm:grid-cols-[260px_1fr]">
              <h3 className="text-base font-medium text-[#163300]">
                <span className="mr-4 font-mono text-xs font-normal text-[#737871] tabular-nums">0{i + 1}</span>
                {f.title}
              </h3>
              <p className="max-w-2xl text-sm leading-relaxed text-[#454745]">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* security */}
      <section id="security" className="scroll-mt-24 bg-[#163300]">
        <div className="mx-auto max-w-6xl px-6 py-24 text-white">
          <div className="mx-auto max-w-3xl text-center">
            <p className="font-mono text-xs text-[#9fe870]">Security review · critical finding, fixed</p>
            <h2 className="mt-4 font-display text-4xl leading-[1.05] text-white sm:text-5xl">
              Quorum or nothing
            </h2>
            <p className="mx-auto mt-5 max-w-2xl leading-relaxed text-white/70">
              Adversarial review found the P2C settings authorizer read its quorum
              config from a caller-supplied reference input. A fake{" "}
              <span className="font-mono text-white">“settings”</span> token claiming an attacker
              config satisfied the check alone:
            </p>
          </div>
          <div className="mx-auto mt-12 grid max-w-4xl gap-4 sm:grid-cols-2">
            <div className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10">
              <p className="font-mono text-xs text-white/60">Before fix · live on devnet</p>
              <p className="mt-2 text-4xl font-medium tabular-nums text-[#ff7a72]">96.54% extracted</p>
              <p className="mt-1 text-sm text-white/70">97,995,221 of 101,500,000 lovelace · attacker signature only</p>
            </div>
            <div className="rounded-2xl bg-white/5 p-6 ring-1 ring-white/10">
              <p className="font-mono text-xs text-white/60">After fix · same exploit, re-run</p>
              <p className="mt-2 text-4xl font-medium tabular-nums text-[#9fe870]">0% extracted</p>
              <p className="mt-1 text-sm text-white/70">Blocked at propose — config bound to the subject UTxO</p>
            </div>
          </div>
          <p className="mx-auto mt-8 max-w-3xl text-center text-sm text-white/70">
            Regression tests:{" "}
            <span className="font-mono text-white">fake_reference_config_cannot_authorize_propose</span> ·{" "}
            <span className="font-mono text-white">rejects fake-reference config substitution</span>.{" "}
            <a className={`text-white underline underline-offset-4 ${focusRing}`} href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer">
              Read the full write-up
            </a>
          </p>
        </div>
      </section>

      {/* demo steps */}
      <section id="demo" className="mx-auto max-w-5xl scroll-mt-24 px-6 py-24">
        <div className="mx-auto max-w-2xl text-center">
          <p className={eyebrowCls}>Core demo script</p>
          <h2 className="mt-4 font-display text-4xl leading-[1.05] text-[#163300] sm:text-5xl">Six steps, one scenario</h2>
        </div>
        <div className="mx-auto mt-12 max-w-3xl overflow-hidden rounded-2xl border border-[#e4e7e2] bg-white">
          <ul className="divide-y divide-[#ececea]">
            {demoSteps.map(([id, title, desc]) => (
              <li key={id} className="flex items-center gap-4 px-5 py-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#f4f6f1] font-mono text-xs font-medium text-[#163300]">
                  {id}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-[#163300]">{title}</span>
                  <span className="block text-sm text-[#737871]">{desc}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/wizard" className={primaryButton}>
            Start with the wallet wizard
          </Link>
          <a href={`${REPO}/evidence/demo-devnet.log`} target="_blank" rel="noreferrer" className={secondaryButton}>
            Demo run evidence
          </a>
        </div>
      </section>

      <footer className="border-t border-[#e4e7e2]">
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-4 px-6 py-10 text-center text-sm text-[#737871]">
          <p>
            <span className="font-medium tracking-tight text-[#163300]">cuefinance</span> · Money Finance for Cardano
          </p>
          <nav className="flex flex-wrap justify-center gap-5">
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#163300] ${focusRing}`}>Build notes</a>
            <a href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#163300] ${focusRing}`}>P2C security</a>
            <a href={`${REPO}/spec/request-finance-architecture.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#163300] ${focusRing}`}>Architecture</a>
            <a href="https://github.com/input-output-hk/contracts-library" target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#163300] ${focusRing}`}>contracts-library</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
