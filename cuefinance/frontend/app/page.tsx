import Link from "next/link";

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

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-white text-[#454745]">
      {/* header */}
      <header className="sticky top-0 z-40 border-b border-[#e4e7e2] bg-white/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <span className="text-[20px] font-extrabold tracking-[-1.1px] text-[#163300]">
            cuefinance
          </span>
          <nav className="hidden items-center gap-7 text-sm text-[#454745] md:flex">
            <a href="#how" className="hover:text-[#163300]">How it works</a>
            <a href="#security" className="hover:text-[#163300]">Security</a>
            <a href="#demo" className="hover:text-[#163300]">Demo</a>
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className="hover:text-[#163300]">
              Build notes
            </a>
          </nav>
          <div className="flex items-center gap-2">
            <Link
              href="/app"
              className="rounded-full px-4 py-2 text-sm font-medium text-[#163300] transition hover:bg-[#f4f6f1]"
            >
              Log in
            </Link>
            <WalletConnect />
          </div>
        </div>
      </header>

      {/* hero */}
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 pt-16 pb-20 lg:grid-cols-2">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full border border-[#e4e7e2] bg-white px-3 py-1 text-xs font-medium text-[#737871]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#16a34a]" aria-hidden />
            Protected by quorum · Cardano Preview
          </p>
          <h1 className="mt-5 text-5xl leading-[1.04] font-extrabold tracking-[-2px] text-[#163300] sm:text-6xl">
            Money moves.
            <br />
            Teams stay in control.
          </h1>
          <p className="mt-5 max-w-lg text-lg leading-relaxed text-[#454745]">
            Smart team wallets, clear approvals, and effortless payouts —
            built for teams that move together. No single key can drain the
            treasury; every action is a quorum signature.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/wizard"
              className="rounded-full bg-[#163300] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#1e4400]"
            >
              Create your workspace
            </Link>
            <a
              href="#how"
              className="rounded-full border border-[#e4e7e2] bg-white px-6 py-3 text-sm font-semibold text-[#163300] transition hover:bg-[#f4f6f1]"
            >
              See how it works
            </a>
          </div>
          <dl className="mt-10 flex flex-wrap gap-x-10 gap-y-3 text-sm">
            <div>
              <dt className="text-[#737871]">Aiken checks</dt>
              <dd className="text-base font-bold tabular-nums text-[#163300]">34 passing</dd>
            </div>
            <div>
              <dt className="text-[#737871]">Devnet tests</dt>
              <dd className="text-base font-bold tabular-nums text-[#163300]">89 passing</dd>
            </div>
            <div>
              <dt className="text-[#737871]">Exploit found → fixed</dt>
              <dd className="text-base font-bold tabular-nums text-[#16a34a]">96.54% → 0%</dd>
            </div>
          </dl>
        </div>

        {/* treasury preview card (presentational) */}
        <div aria-hidden className="relative">
          <div className="rounded-[32px] bg-[#163300] p-7 text-white shadow-xl">
            <div className="flex items-center justify-between">
              <p className="font-mono text-[11px] tracking-[0.2em] text-white/60 uppercase">
                Team treasury
              </p>
              <span className="rounded-full bg-white/10 px-2.5 py-1 font-mono text-[11px]">2-of-3</span>
            </div>
            <p className="mt-4 text-sm text-white/70">Available balance</p>
            <p className="mt-1 text-5xl font-extrabold tracking-tight tabular-nums">
              993 <span className="text-xl font-medium text-white/60">ADA</span>
            </p>
            <div className="mt-7 flex h-16 items-end gap-1.5">
              {[35, 55, 40, 70, 52, 85, 64, 100].map((h, i) => (
                <span key={i} className="flex-1 rounded-t-md bg-[#9fe870]" style={{ height: `${h}%` }} />
              ))}
            </div>
            <div className="mt-2 flex justify-between font-mono text-[10px] text-white/50">
              <span>Aug 1</span><span>Aug 15</span><span>Sep 1</span><span>Today</span>
            </div>
          </div>
          <div className="absolute -bottom-6 -left-4 rounded-[20px] border border-[#e4e7e2] bg-white p-4 shadow-lg sm:-left-8">
            <p className="font-mono text-[10px] tracking-[0.18em] text-[#737871] uppercase">Payroll batch</p>
            <p className="mt-1 text-sm font-semibold text-[#163300]">
              5 employees · settled <span className="text-[#16a34a]">exactly once ✓</span>
            </p>
          </div>
          <div className="h-10" aria-hidden />
        </div>
      </section>

      {/* how it works */}
      <section id="how" className="scroll-mt-24 border-y border-[#e4e7e2] bg-white">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">How it works</p>
          <h2 className="mt-2 text-3xl font-extrabold tracking-[-1px] text-[#163300] sm:text-4xl">
            Less friction. More flow.
          </h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map(([t, b], i) => (
              <article key={t} className="rounded-[24px] bg-[#f4f6f1] p-6">
                <p className="font-mono text-xs font-medium text-[#163300]/50">0{i + 1}</p>
                <h3 className="mt-3 text-lg font-bold tracking-tight text-[#163300]">{t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#454745]">{b}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* features */}
      <section className="mx-auto max-w-6xl px-6 py-20">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
          One team wallet. Many ways to move.
        </p>
        <h2 className="mt-2 text-3xl font-extrabold tracking-[-1px] text-[#163300] sm:text-4xl">
          Built for teams that move together
        </h2>
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f, i) => (
            <article key={f.title} className="rounded-[24px] border border-[#e4e7e2] bg-white p-6">
              <p className="font-mono text-xs text-[#a3a39c]">0{i + 1}</p>
              <h3 className="mt-3 font-bold tracking-tight text-[#163300]">{f.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[#454745]">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* security */}
      <section id="security" className="scroll-mt-24 bg-[#163300]">
        <div className="mx-auto max-w-6xl px-6 py-20 text-white">
          <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#9fe870] uppercase">
            Security review · critical finding, fixed
          </p>
          <h2 className="mt-3 max-w-3xl text-3xl leading-tight font-extrabold tracking-[-1px] sm:text-4xl">
            Trust is built in — quorum or nothing.
          </h2>
          <p className="mt-4 max-w-3xl leading-relaxed text-white/70">
            Adversarial review found the P2c settings authorizer read its quorum
            config from a caller-supplied reference input. A fake{" "}
            <span className="font-mono text-white">“settings”</span> token claiming an attacker
            config satisfied the check alone:
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            <div className="rounded-[24px] bg-white/5 p-6 ring-1 ring-white/10">
              <p className="font-mono text-[11px] tracking-[0.18em] text-white/50 uppercase">Before fix · live on devnet</p>
              <p className="mt-2 text-4xl font-extrabold tabular-nums text-[#ff7a72]">96.54% extracted</p>
              <p className="mt-1 text-sm text-white/60">97,995,221 of 101,500,000 lovelace · attacker signature only</p>
            </div>
            <div className="rounded-[24px] bg-white/5 p-6 ring-1 ring-white/10">
              <p className="font-mono text-[11px] tracking-[0.18em] text-white/50 uppercase">After fix · same exploit, re-run</p>
              <p className="mt-2 text-4xl font-extrabold tabular-nums text-[#9fe870]">0% extracted</p>
              <p className="mt-1 text-sm text-white/60">Blocked at propose — config bound to the subject UTxO</p>
            </div>
          </div>
          <p className="mt-7 text-sm text-white/60">
            Regression tests:{" "}
            <span className="font-mono text-white">fake_reference_config_cannot_authorize_propose</span> ·{" "}
            <span className="font-mono text-white">rejects fake-reference config substitution</span>.{" "}
            <a className="text-white underline underline-offset-4" href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer">
              Read the full write-up
            </a>
          </p>
        </div>
      </section>

      {/* demo steps */}
      <section id="demo" className="mx-auto max-w-5xl scroll-mt-24 px-6 py-20">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">Core demo script</p>
        <h2 className="mt-2 text-3xl font-extrabold tracking-[-1px] text-[#163300]">Six steps, one scenario</h2>
        <div className="mt-8 overflow-hidden rounded-[24px] border border-[#e4e7e2] bg-white">
          <ul className="divide-y divide-[#ececea]">
            {demoSteps.map(([id, title, desc]) => (
              <li key={id} className="flex items-center gap-4 px-5 py-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[#f4f6f1] font-mono text-xs font-semibold text-[#163300]">
                  {id}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-[#163300]">{title}</span>
                  <span className="block truncate text-sm text-[#737871]">{desc}</span>
                </span>
                <span aria-hidden className="text-[#a3a39c]">›</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/wizard" className="rounded-full bg-[#163300] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#1e4400]">
            Start with the wallet wizard
          </Link>
          <a href={`${REPO}/evidence/demo-devnet.log`} target="_blank" rel="noreferrer" className="rounded-full border border-[#e4e7e2] bg-white px-5 py-2.5 text-sm font-semibold text-[#163300] hover:bg-[#f4f6f1]">
            Demo run evidence
          </a>
        </div>
      </section>

      <footer className="border-t border-[#e4e7e2]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-[#737871]">
          <p>
            <span className="font-extrabold tracking-tight text-[#163300]">cuefinance</span> · Money Finance for Cardano
          </p>
          <nav className="flex flex-wrap gap-5">
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className="hover:text-[#163300]">Build notes</a>
            <a href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer" className="hover:text-[#163300]">P2C security</a>
            <a href={`${REPO}/spec/request-finance-architecture.md`} target="_blank" rel="noreferrer" className="hover:text-[#163300]">Architecture</a>
            <a href="https://github.com/input-output-hk/contracts-library" target="_blank" rel="noreferrer" className="hover:text-[#163300]">contracts-library</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
