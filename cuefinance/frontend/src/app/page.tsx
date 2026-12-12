import { WalletConnect } from "@/components/wallet-connect";

const REPO = "https://github.com/uuzor/cuepay/blob/main/cuefinance";

const features = [
  {
    title: "Team smart wallets",
    body: "Treasury, operating and payroll sub-wallets under one team quorum — each with its own on-chain spending policy.",
    tag: "team-wallet.ts",
  },
  {
    title: "No single-key admin",
    body: "Wallet admin is a native M-of-N script or a Plutus authorizer reading live config. One leaked key cannot drain a team.",
    tag: "native-admin.ts",
  },
  {
    title: "Approvals that bind",
    body: "Payment requests travel draft → approved → queued → executed, with maker–checker enforced and exactly-once settlement.",
    tag: "payment-requests.ts",
  },
  {
    title: "Batch payroll",
    body: "Five salaries or five hundred — one batch transaction per chunk, duplicate lines can never pay twice.",
    tag: "payrollWalletPolicy",
  },
  {
    title: "Invoices & escrow",
    body: "Issue invoices, settle by observed deposits, or lock terms in on-chain escrow: claim by a member before expiry, refund after.",
    tag: "invoice_escrow.ak",
  },
  {
    title: "Tiered approval policy",
    body: "Spends above a lovelace or token bound additionally require named checker signatures — enforced by a delegated spender script.",
    tag: "approval_policy.ak",
  },
];

const demoSteps = [
  ["F0", "Identity — members connect their wallets; keyhash = identity"],
  ["F1", "Team + payroll wallet created (native quorum) and funded"],
  ["F2", "Bill requested → two distinct checkers approve → signed spend"],
  ["F3", "Payroll run: 5 employees in one batch tx; re-run is a no-op"],
  ["F4", "Invoice issued → client locks escrow → member claims → deposited"],
  ["F5", "Live rotation: removed member refused, new quorum spends, close at 3-of-3"],
];

export default function Home() {
  return (
    <div className="cue-bg min-h-screen">
      {/* ── header ─────────────────────────────────────────── */}
      <header className="sticky top-0 z-40 border-b border-cue-line/70 bg-white/60 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <a href="#" className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tracking-tight text-cue-ink">cuefinance</span>
            <span className="hidden text-xs font-medium text-cue-muted sm:inline">Money Finance for Cardano</span>
          </a>
          <nav className="hidden items-center gap-6 text-sm text-cue-text md:flex">
            <a href="#features" className="hover:text-cue-ink">Features</a>
            <a href="#security" className="hover:text-cue-ink">Security</a>
            <a href="#demo" className="hover:text-cue-ink">Demo</a>
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">Build notes</a>
          </nav>
          <WalletConnect />
        </div>
      </header>

      {/* ── hero ───────────────────────────────────────────── */}
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 pt-16 pb-20 lg:grid-cols-2">
        <div>
          <p className="mb-4 inline-flex rounded-full border border-cue-line bg-cue-card px-3 py-1 text-xs font-medium text-cue-muted shadow-card">
            Invoicing · Approvals · Batch payroll · Escrow — on Cardano
          </p>
          <h1 className="text-4xl leading-[1.05] font-semibold tracking-tight text-cue-ink sm:text-5xl">
            Invoice. Approve. Payroll.
            <br />
            Under your quorum.
          </h1>
          <p className="mt-5 max-w-lg text-lg text-cue-text">
            cuefinance is Money Finance for Cardano: teams hold funds in
            policy-bound smart wallets, requests move through maker–checker
            approvals, and every payment settles on-chain exactly once.
            No single key can drain a team wallet — admin authority is a
            quorum script, not a person.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a
              href="#connect"
              className="rounded-full bg-cue-pill px-6 py-3 text-sm font-medium text-white transition hover:bg-cue-ink"
            >
              Connect wallet to start
            </a>
            <a
              href="#demo"
              className="rounded-full border border-cue-line bg-cue-card px-6 py-3 text-sm font-medium text-cue-ink shadow-card transition hover:bg-cue-soft"
            >
              See the live demo script
            </a>
          </div>
          <dl className="mt-10 flex flex-wrap gap-x-8 gap-y-3 text-sm">
            <div>
              <dt className="text-cue-muted">Aiken checks</dt>
              <dd className="text-base font-semibold text-cue-ink">34 passing</dd>
            </div>
            <div>
              <dt className="text-cue-muted">Devnet tests</dt>
              <dd className="text-base font-semibold text-cue-ink">89 passing</dd>
            </div>
            <div>
              <dt className="text-cue-muted">Exploit found &amp; fixed</dt>
              <dd className="text-base font-semibold text-cue-up">96.54% → 0%</dd>
            </div>
          </dl>
        </div>

        {/* presentational wallet card (decorative) */}
        <div aria-hidden className="rounded-[28px] border border-cue-line bg-cue-card p-6 shadow-card">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-cue-muted">Payroll wallet</p>
            <span className="rounded-full bg-cue-soft px-2.5 py-1 text-[11px] font-medium text-cue-text">
              2-of-3 quorum
            </span>
          </div>
          <p className="mt-3 text-4xl font-semibold tracking-tight text-cue-ink">
            993 <span className="text-lg font-normal text-cue-muted">ADA</span>
          </p>
          <div className="mt-5 space-y-2.5 text-sm">
            {[
              ["Weekly period cap", "35 / 100 ADA spent", "35%"],
              ["Recipient allowlist", "Employees only", "on"],
              ["Approval tier", ">10 ADA needs both checkers", "on"],
            ].map(([k, v, b]) => (
              <div key={k} className="flex items-center justify-between rounded-[12px] bg-cue-soft px-3.5 py-2.5">
                <span className="text-cue-muted">{k}</span>
                <span className="font-medium text-cue-ink">{v}</span>
                <span className="rounded-full bg-cue-card px-2 py-0.5 text-[11px] font-medium text-cue-up">{b}</span>
              </div>
            ))}
          </div>
          <div className="mt-5 flex items-center justify-between border-t border-cue-line pt-4 text-xs text-cue-muted">
            <span>Last batch · 5 employees · 1 tx</span>
            <span className="font-medium text-cue-up">settled ✓ exactly once</span>
          </div>
        </div>
      </section>

      {/* ── features ───────────────────────────────────────── */}
      <section id="features" className="mx-auto max-w-6xl scroll-mt-24 px-6 pb-20">
        <h2 className="text-2xl font-semibold tracking-tight text-cue-ink">Built for finance teams</h2>
        <p className="mt-2 max-w-2xl text-cue-text">
          Every feature below is implemented in the off-chain library and
          verified on a live devnet — this page is slice F0 (landing +
          wallet connect) of the frontend identified in FRONTEND.md.
        </p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => (
            <article key={f.title} className="rounded-[22px] border border-cue-line bg-cue-card p-5 shadow-card">
              <h3 className="font-semibold text-cue-ink">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-cue-text">{f.body}</p>
              <p className="mt-4 font-mono text-[11px] text-cue-faint">{f.tag}</p>
            </article>
          ))}
        </div>
      </section>

      {/* ── how it works ───────────────────────────────────── */}
      <section className="border-y border-cue-line bg-white/50">
        <div className="mx-auto grid max-w-6xl gap-8 px-6 py-16 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["1 · Request", "A maker creates a bill, direct payment or payroll line. Amounts are per-asset, never ambiguous."],
            ["2 · Approve", "Policy routes it to distinct checkers by role, tag and amount tier. Makers cannot self-approve."],
            ["3 · Sign", "The batch builds as one wallet transaction; quorum members sign in their own wallets."],
            ["4 · Settle", "On confirmation the lines are executed exactly once — re-running selection pays nothing twice."],
          ].map(([t, b]) => (
            <div key={t}>
              <h3 className="font-semibold text-cue-ink">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-cue-text">{b}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── security ───────────────────────────────────────── */}
      <section id="security" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-20">
        <div className="rounded-[28px] bg-cue-night p-8 text-white sm:p-10">
          <p className="text-xs font-medium tracking-widest text-cue-night-sub uppercase">Security review · finding fixed</p>
          <h2 className="mt-3 max-w-2xl text-2xl font-semibold tracking-tight sm:text-3xl">
            A fake config nearly drained a wallet. Now it extracts 0%.
          </h2>
          <p className="mt-4 max-w-3xl leading-relaxed text-cue-night-sub">
            Adversarial review found that the P2c settings authorizer read its
            quorum config from the first <span className="font-mono text-white">“settings”</span>-named
            reference input — caller-supplied, any policy. An attacker-minted
            fake settings token claiming <span className="font-mono text-white">{"{members:[attacker], threshold:1}"}</span>{" "}
            satisfied the check alone, rotated the genuine instance, and drained
            the wallet:
          </p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <div className="rounded-[18px] bg-cue-night-surface p-5">
              <p className="text-xs font-medium text-cue-night-sub">BEFORE FIX · demonstrated on devnet</p>
              <p className="mt-2 text-3xl font-semibold text-cue-down">96.54% extracted</p>
              <p className="mt-1 text-sm text-cue-night-sub">97,995,221 of 101,500,000 lovelace, attacker signature only</p>
            </div>
            <div className="rounded-[18px] bg-cue-night-surface p-5">
              <p className="text-xs font-medium text-cue-night-sub">AFTER FIX · same exploit, re-run</p>
              <p className="mt-2 text-3xl font-semibold text-cue-up">0% extracted</p>
              <p className="mt-1 text-sm text-cue-night-sub">Blocked at propose — config bound to the subject UTxO</p>
            </div>
          </div>
          <p className="mt-6 text-sm text-cue-night-sub">
            Regression tests:{" "}
            <span className="font-mono text-white">fake_reference_config_cannot_authorize_propose</span> (Aiken) ·{" "}
            <span className="font-mono text-white">rejects fake-reference config substitution</span> (devnet).{" "}
            <a className="text-white underline underline-offset-4" href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer">
              Read the full write-up
            </a>
          </p>
        </div>
      </section>

      {/* ── demo ───────────────────────────────────────────── */}
      <section id="demo" className="mx-auto max-w-6xl scroll-mt-24 px-6 pb-24">
        <h2 className="text-2xl font-semibold tracking-tight text-cue-ink">The core demo, in six steps</h2>
        <p className="mt-2 max-w-2xl text-cue-text">
          One scripted scenario on devnet walks the whole product. Last run
          output is saved as evidence in the repo.
        </p>
        <ol className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {demoSteps.map(([id, text]) => (
            <li key={id} className="flex gap-3 rounded-[18px] border border-cue-line bg-cue-card p-4 shadow-card">
              <span className="rounded-full bg-cue-pill px-2.5 py-1 text-[11px] font-semibold self-start text-white">{id}</span>
              <span className="text-sm leading-relaxed text-cue-text">{text}</span>
            </li>
          ))}
        </ol>
        <div className="mt-6 flex flex-wrap gap-3">
          <a href={`${REPO}/evidence/demo-devnet.log`} target="_blank" rel="noreferrer" className="rounded-full bg-cue-pill px-5 py-2.5 text-sm font-medium text-white hover:bg-cue-ink">
            Demo run evidence
          </a>
          <a href={`${REPO}/FRONTEND.md`} target="_blank" rel="noreferrer" className="rounded-full border border-cue-line bg-cue-card px-5 py-2.5 text-sm font-medium text-cue-ink shadow-card hover:bg-cue-soft">
            Frontend identification
          </a>
        </div>
        <div id="connect" className="mt-10 scroll-mt-24 rounded-[22px] border border-cue-line bg-cue-card p-6 shadow-card">
          <h3 className="font-semibold text-cue-ink">Try the wallet connection</h3>
          <p className="mt-1 text-sm text-cue-muted">
            F0 scope: connect a CIP-30 wallet (Nami, Eternl, Lace…) — your address
            and payment key hash appear in the header. Sign-in sessions and team
            data arrive with the backend slices (FRONTEND.md §7).
          </p>
          <div className="mt-4">
            <WalletConnect />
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
