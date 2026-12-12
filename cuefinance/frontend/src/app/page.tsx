import { HeroPreview } from "@/components/hero-preview";
import { WalletConnect } from "@/components/wallet-connect";

const REPO = "https://github.com/uuzor/cuepay/blob/main/cuefinance";

const features = [
  {
    n: "01",
    title: "Team smart wallets",
    body: "Treasury, operating and payroll sub-wallets under one team quorum — each with its own on-chain spending policy.",
    tag: "team-wallet.ts",
  },
  {
    n: "02",
    title: "No single-key admin",
    body: "Wallet admin is a native M-of-N script or a Plutus authorizer reading live config. One leaked key cannot drain a team.",
    tag: "native-admin.ts",
  },
  {
    n: "03",
    title: "Approvals that bind",
    body: "Requests travel draft → approved → queued → executed, with maker–checker enforced and exactly-once settlement.",
    tag: "payment-requests.ts",
  },
  {
    n: "04",
    title: "Batch payroll",
    body: "Five salaries or five hundred — one batch transaction per chunk, duplicate lines can never pay twice.",
    tag: "payrollWalletPolicy",
  },
  {
    n: "05",
    title: "Invoices & escrow",
    body: "Issue invoices, settle by observed deposits, or lock terms in on-chain escrow: claim before expiry, refund after.",
    tag: "invoice_escrow.ak",
  },
  {
    n: "06",
    title: "Tiered approval policy",
    body: "Spends above a lovelace or token bound additionally require named checker signatures — enforced on-chain.",
    tag: "approval_policy.ak",
  },
];

const demoSteps = [
  ["F0", "Identity", "Members connect wallets; keyhash is identity"],
  ["F1", "Team + payroll wallet", "Native quorum created, wallet funded 1000 ADA"],
  ["F2", "Request → approvals → spend", "Maker A, checkers B+C, 10 ADA paid"],
  ["F3", "Payroll batch", "5 employees in one tx; re-run settles nothing"],
  ["F4", "Invoice escrow", "Locked by client → claimed → deposited (+25 ADA)"],
  ["F5", "Live rotation", "Settings rotate by themselves; removed member refused"],
];

export default function Home() {
  return (
    <div className="cue-bg min-h-screen">
      {/* ── app bar ────────────────────────────────────────── */}
      <header className="sticky top-0 z-40 border-b border-cue-line/70 bg-white/55 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <a href="#" className="text-[17px] font-semibold tracking-tight text-cue-ink">
            cuefinance
          </a>
          <nav className="hidden items-center gap-7 text-sm text-cue-text md:flex">
            <a href="#features" className="hover:text-cue-ink">Features</a>
            <a href="#security" className="hover:text-cue-ink">Security</a>
            <a href="#demo" className="hover:text-cue-ink">Demo</a>
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">
              Build notes
            </a>
          </nav>
          <WalletConnect />
        </div>
      </header>

      {/* ── hero ───────────────────────────────────────────── */}
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 pt-16 pb-20 lg:grid-cols-[1fr_1.05fr]">
        <div>
          <p className="text-xs font-semibold tracking-[0.18em] text-cue-muted uppercase">
            Money Finance for Cardano
          </p>
          <h1 className="mt-4 text-5xl leading-[1.02] font-semibold tracking-tight text-cue-ink sm:text-6xl">
            Invoice.
            <br />
            Approve. Payroll.
            <br />
            <span className="text-cue-muted">Under your quorum.</span>
          </h1>
          <p className="mt-6 max-w-lg text-lg leading-relaxed text-cue-text">
            Teams hold funds in policy-bound smart wallets. Requests move
            through maker–checker approvals, batches settle on-chain exactly
            once — and no single key can drain a team wallet, because admin
            authority is a quorum script, not a person.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <WalletConnect large />
            <a
              href="#demo"
              className="rounded-full border border-cue-line bg-cue-card px-6 py-3 text-sm font-medium text-cue-ink shadow-card transition hover:bg-cue-soft"
            >
              See the six-step demo ↓
            </a>
          </div>
          <dl className="mt-12 flex flex-wrap gap-x-10 gap-y-4">
            <div>
              <dt className="text-xs tracking-wide text-cue-muted uppercase">Aiken checks</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-cue-ink">34 passing</dd>
            </div>
            <div>
              <dt className="text-xs tracking-wide text-cue-muted uppercase">Devnet tests</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-cue-ink">89 passing</dd>
            </div>
            <div>
              <dt className="text-xs tracking-wide text-cue-muted uppercase">Exploit found → fixed</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-cue-up">96.54% → 0%</dd>
            </div>
          </dl>
        </div>
        <HeroPreview />
      </section>

      {/* ── features (board tiles) ─────────────────────────── */}
      <section id="features" className="mx-auto max-w-6xl scroll-mt-24 px-6 pb-20">
        <div className="flex items-end justify-between gap-6">
          <div>
            <p className="text-xs font-semibold tracking-[0.18em] text-cue-muted uppercase">Built already</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight text-cue-ink">Everything on-chain, nothing hand-waved</h2>
          </div>
          <p className="hidden max-w-sm text-sm leading-relaxed text-cue-muted md:block">
            Each feature below runs on a live devnet today — this page is slice
            F0 (landing + wallet connect) of the frontend in FRONTEND.md.
          </p>
        </div>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => (
            <article key={f.n} className="rounded-[22px] border border-cue-line bg-cue-card p-5 shadow-card">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs text-cue-faint">{f.n}</span>
                <span className="rounded-full bg-cue-soft px-2 py-0.5 font-mono text-[10px] text-cue-muted">{f.tag}</span>
              </div>
              <h3 className="mt-4 font-semibold text-cue-ink">{f.title}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-cue-text">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      {/* ── how it works ───────────────────────────────────── */}
      <section className="border-y border-cue-line bg-white/50">
        <div className="mx-auto grid max-w-6xl gap-8 px-6 py-16 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["1", "Request", "A maker creates a bill, direct payment or payroll line. Amounts are per-asset, never ambiguous."],
            ["2", "Approve", "Policy routes it to distinct checkers by role, tag and amount tier. Makers cannot self-approve."],
            ["3", "Sign", "The batch builds as one wallet transaction; quorum members sign in their own wallets."],
            ["4", "Settle", "On confirmation the lines are executed exactly once — re-running pays nothing twice."],
          ].map(([n, t, b]) => (
            <div key={n}>
              <p className="text-3xl font-semibold tracking-tight text-cue-faint">{n}</p>
              <h3 className="mt-2 font-semibold text-cue-ink">{t}</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-cue-text">{b}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── security (send-screen navy) ────────────────────── */}
      <section id="security" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-20">
        <div className="cue-navy-glow rounded-[36px] p-8 text-white sm:p-12">
          <p className="text-xs font-semibold tracking-[0.18em] text-cue-night-sub uppercase">
            Security review · critical finding, fixed
          </p>
          <h2 className="mt-4 max-w-2xl text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
            A fake config nearly drained a wallet. Now it extracts nothing.
          </h2>
          <p className="mt-4 max-w-3xl leading-relaxed text-cue-night-sub">
            The P2c settings authorizer read its quorum config from the first{" "}
            <span className="font-mono text-white">“settings”</span>-named reference input — caller-supplied,
            any policy. An attacker-minted fake token claiming{" "}
            <span className="font-mono text-white">{"{members:[attacker], threshold:1}"}</span> satisfied
            the check alone and rotated the genuine instance.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            <div className="rounded-[24px] bg-white/5 p-6 ring-1 ring-white/10">
              <p className="text-xs font-medium tracking-wide text-cue-night-sub uppercase">Before fix · live on devnet</p>
              <p className="mt-2 text-4xl font-semibold tabular-nums text-cue-down">96.54% extracted</p>
              <p className="mt-1 text-sm text-cue-night-sub">97,995,221 of 101,500,000 lovelace · attacker signature only</p>
            </div>
            <div className="rounded-[24px] bg-white/5 p-6 ring-1 ring-white/10">
              <p className="text-xs font-medium tracking-wide text-cue-night-sub uppercase">After fix · same exploit, re-run</p>
              <p className="mt-2 text-4xl font-semibold tabular-nums text-cue-up">0% extracted</p>
              <p className="mt-1 text-sm text-cue-night-sub">Blocked at propose — config bound to the subject UTxO</p>
            </div>
          </div>
          <p className="mt-8 text-sm text-cue-night-sub">
            Regression tests:{" "}
            <span className="font-mono text-white">fake_reference_config_cannot_authorize_propose</span> ·
            devnet <span className="font-mono text-white">rejects fake-reference config substitution</span>.{" "}
            <a className="text-white underline underline-offset-4" href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer">
              Read the full write-up
            </a>
          </p>
        </div>
      </section>

      {/* ── demo steps (knowledge-base list rows) ──────────── */}
      <section id="demo" className="mx-auto max-w-6xl scroll-mt-24 px-6 pb-24">
        <p className="text-xs font-semibold tracking-[0.18em] text-cue-muted uppercase">Core demo script</p>
        <h2 className="mt-2 text-3xl font-semibold tracking-tight text-cue-ink">Six steps, one scenario</h2>
        <div className="mt-8 overflow-hidden rounded-[28px] border border-cue-line bg-cue-card shadow-card">
          <ul className="divide-y divide-cue-line">
            {demoSteps.map(([id, title, desc]) => (
              <li key={id} className="flex items-center gap-4 px-5 py-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-cue-soft font-mono text-xs font-semibold text-cue-ink">
                  {id}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-cue-ink">{title}</span>
                  <span className="block truncate text-sm text-cue-muted">{desc}</span>
                </span>
                <span aria-hidden className="text-cue-faint">›</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="mt-5 flex flex-wrap gap-3">
          <a href={`${REPO}/evidence/demo-devnet.log`} target="_blank" rel="noreferrer" className="rounded-full bg-cue-pill px-5 py-2.5 text-sm font-medium text-white hover:bg-cue-ink">
            Demo run evidence
          </a>
          <a href={`${REPO}/FRONTEND.md`} target="_blank" rel="noreferrer" className="rounded-full border border-cue-line bg-cue-card px-5 py-2.5 text-sm font-medium text-cue-ink shadow-card hover:bg-cue-soft">
            Frontend identification
          </a>
        </div>

        {/* ── connect card (auth-screen pattern) ── */}
        <div id="connect" className="mx-auto mt-16 max-w-md scroll-mt-28 rounded-[36px] border border-cue-line bg-cue-card p-8 text-center shadow-card">
          <p className="text-xs font-semibold tracking-[0.18em] text-cue-muted uppercase">Welcome to cuefinance</p>
          <h3 className="mt-3 text-2xl font-semibold tracking-tight text-cue-ink">Connect your wallet</h3>
          <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-cue-muted">
            Your wallet signs; cuefinance never holds keys. F0 shows your
            address and payment key hash — sign-in sessions arrive with the
            backend slices.
          </p>
          <div className="mt-6 flex justify-center">
            <WalletConnect large />
          </div>
        </div>
      </section>

      <footer className="border-t border-cue-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-cue-muted">
          <p>
            <span className="font-semibold text-cue-ink">cuefinance</span> · Money Finance for Cardano
          </p>
          <nav className="flex flex-wrap gap-5">
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">Build notes</a>
            <a href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">P2C security</a>
            <a href={`${REPO}/spec/request-finance-architecture.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">Architecture</a>
            <a href="https://github.com/input-output-hk/contracts-library" target="_blank" rel="noreferrer" className="hover:text-cue-ink">contracts-library</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
