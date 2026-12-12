import { AudienceTabs } from "@/components/audience-tabs";
import { HeroPreview } from "@/components/hero-preview";
import { WalletConnect } from "@/components/wallet-connect";

const REPO = "https://github.com/uuzor/cuepay/blob/main/cuefinance";

const steps = [
  ["01", "Request", "A maker creates a bill, direct payment or payroll line. Amounts are per-asset, never ambiguous."],
  ["02", "Approve", "Policy routes it to distinct checkers by role, tag and amount tier. Makers cannot self-approve."],
  ["03", "Sign", "The batch builds as one wallet transaction; quorum members sign in their own wallets."],
  ["04", "Settle", "On confirmation the lines are executed exactly once — re-running pays nothing twice."],
] as const;

const demoSteps = [
  ["F0", "Identity", "Members connect wallets; keyhash is identity"],
  ["F1", "Team + payroll wallet", "Native quorum created, wallet funded 1000 ADA"],
  ["F2", "Request → approvals → spend", "Maker A, checkers B+C, 10 ADA paid"],
  ["F3", "Payroll batch", "5 employees in one tx; re-run settles nothing"],
  ["F4", "Invoice escrow", "Locked by client → claimed → deposited (+25 ADA)"],
  ["F5", "Live rotation", "Settings rotate by themselves; removed member refused"],
] as const;

export default function Home() {
  return (
    <div className="min-h-screen bg-cue-card text-cue-text">
      {/* ── announcement bar ───────────────────────────────── */}
      <div className="bg-cue-night px-6 py-2 text-center">
        <p className="font-mono text-[11px] tracking-[0.14em] text-white/70 uppercase">
          Security review · critical finding fixed ·{" "}
          <a href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer" className="text-white underline underline-offset-4">
            96.54% → 0% extraction
          </a>
        </p>
      </div>

      {/* ── nav ────────────────────────────────────────────── */}
      <header className="sticky top-0 z-40 border-b border-cue-line bg-[#fffdfa]/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <a href="#" className="font-serif text-xl font-semibold tracking-tight text-cue-ink">
            cuefinance
          </a>
          <nav className="hidden items-center gap-7 text-sm text-cue-text md:flex">
            <a href="#how" className="hover:text-cue-ink">How it works</a>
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
      <section className="mx-auto max-w-4xl px-6 pt-20 pb-10 text-center">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-cue-teal uppercase">
          Money Finance for Cardano
        </p>
        <h1 className="mt-5 font-serif text-5xl leading-[1.04] font-medium tracking-tight text-cue-ink sm:text-7xl">
          Invoice. Approve. Payroll.{" "}
          <span className="italic">Under your quorum.</span>
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-lg leading-relaxed text-cue-text">
          Teams hold funds in policy-bound smart wallets. Requests move through
          maker–checker approvals, batches settle on-chain exactly once — and no
          single key can drain a team wallet, because admin authority is a
          quorum script, not a person.
        </p>
        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <WalletConnect large />
          <a
            href="#how"
            className="rounded-full border border-cue-line bg-cue-card px-6 py-3 text-sm font-medium text-cue-ink transition hover:bg-cue-soft"
          >
            See how it works ↓
          </a>
        </div>
      </section>

      {/* ── product preview ────────────────────────────────── */}
      <section className="mx-auto max-w-3xl px-6 pb-20 text-center">
        <HeroPreview />
        <dl className="mx-auto mt-12 grid max-w-2xl grid-cols-3 divide-x divide-cue-line border-y border-cue-line py-5">
          {[
            ["34", "Aiken checks"],
            ["89", "Devnet tests"],
            ["0%", "Extraction post-fix"],
          ].map(([v, l]) => (
            <div key={l} className="px-4">
              <dd className="font-serif text-3xl font-medium tabular-nums text-cue-ink">{v}</dd>
              <dt className="mt-1 font-mono text-[10px] tracking-[0.16em] text-cue-muted uppercase">{l}</dt>
            </div>
          ))}
        </dl>
      </section>

      {/* ── how it works ───────────────────────────────────── */}
      <section id="how" className="scroll-mt-24 border-y border-cue-line bg-cue-soft">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-cue-teal uppercase">How it works</p>
          <h2 className="mt-3 font-serif text-4xl font-medium tracking-tight text-cue-ink">
            From request to settlement, <span className="italic">in four steps</span>
          </h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map(([n, t, b]) => (
              <article key={n} className="rounded-[24px] border border-cue-line bg-cue-card p-6">
                <p className="font-mono text-xs font-medium text-cue-teal">{n}</p>
                <h3 className="mt-3 font-serif text-xl font-medium text-cue-ink">{t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-cue-text">{b}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ── audiences ──────────────────────────────────────── */}
      <section className="mx-auto max-w-6xl px-6 py-20">
        <AudienceTabs />
      </section>

      {/* ── security (near-black) ──────────────────────────── */}
      <section id="security" className="scroll-mt-24 bg-cue-night text-white">
        <div className="mx-auto max-w-6xl px-6 py-24">
          <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-cue-teal uppercase">
            Security review · critical finding, fixed
          </p>
          <h2 className="mt-4 max-w-3xl font-serif text-4xl leading-tight font-medium tracking-tight sm:text-5xl">
            A fake config nearly drained a wallet.{" "}
            <span className="italic">Now it extracts nothing.</span>
          </h2>
          <p className="mt-5 max-w-3xl leading-relaxed text-cue-night-sub">
            The P2c settings authorizer read its quorum config from the first{" "}
            <span className="font-mono text-white">“settings”</span>-named reference input —
            caller-supplied, any policy. An attacker-minted fake token claiming{" "}
            <span className="font-mono text-white">{"{members:[attacker], threshold:1}"}</span>{" "}
            satisfied the check alone and rotated the genuine instance.
          </p>
          <div className="mt-10 grid gap-4 sm:grid-cols-2">
            <div className="rounded-[24px] bg-white/5 p-7 ring-1 ring-white/10">
              <p className="font-mono text-[11px] tracking-[0.18em] text-cue-night-sub uppercase">
                Before fix · demonstrated on devnet
              </p>
              <p className="mt-3 font-serif text-5xl font-medium tabular-nums text-cue-down">96.54% extracted</p>
              <p className="mt-2 text-sm text-cue-night-sub">
                97,995,221 of 101,500,000 lovelace · attacker signature only
              </p>
            </div>
            <div className="rounded-[24px] bg-white/5 p-7 ring-1 ring-white/10">
              <p className="font-mono text-[11px] tracking-[0.18em] text-cue-night-sub uppercase">
                After fix · same exploit, re-run
              </p>
              <p className="mt-3 font-serif text-5xl font-medium tabular-nums text-cue-teal-soft">0% extracted</p>
              <p className="mt-2 text-sm text-cue-night-sub">
                Blocked at propose — config bound to the subject UTxO
              </p>
            </div>
          </div>
          <p className="mt-8 text-sm leading-relaxed text-cue-night-sub">
            Regression tests:{" "}
            <span className="font-mono text-white">fake_reference_config_cannot_authorize_propose</span> ·{" "}
            <span className="font-mono text-white">rejects fake-reference config substitution</span>.{" "}
            <a className="text-white underline underline-offset-4" href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer">
              Read the full write-up
            </a>
          </p>
        </div>
      </section>

      {/* ── demo steps ─────────────────────────────────────── */}
      <section id="demo" className="mx-auto max-w-5xl scroll-mt-24 px-6 py-20">
        <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-cue-teal uppercase">Core demo script</p>
        <h2 className="mt-3 font-serif text-4xl font-medium tracking-tight text-cue-ink">
          Six steps, <span className="italic">one scenario</span>
        </h2>
        <div className="mt-9 overflow-hidden rounded-[24px] border border-cue-line bg-cue-card">
          <ul className="divide-y divide-cue-line">
            {demoSteps.map(([id, title, desc]) => (
              <li key={id} className="flex items-center gap-4 px-5 py-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-cue-soft font-mono text-xs font-medium text-cue-teal">
                  {id}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-serif text-[17px] font-medium text-cue-ink">{title}</span>
                  <span className="block truncate text-sm text-cue-muted">{desc}</span>
                </span>
                <span aria-hidden className="text-cue-faint">›</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <a href={`${REPO}/evidence/demo-devnet.log`} target="_blank" rel="noreferrer" className="rounded-full bg-cue-ink px-5 py-2.5 text-sm font-medium text-white transition hover:bg-black">
            Demo run evidence
          </a>
          <a href={`${REPO}/FRONTEND.md`} target="_blank" rel="noreferrer" className="rounded-full border border-cue-line bg-cue-card px-5 py-2.5 text-sm font-medium text-cue-ink transition hover:bg-cue-soft">
            Frontend identification
          </a>
        </div>

        {/* ── connect (auth pattern) ── */}
        <div id="connect" className="mx-auto mt-20 max-w-md scroll-mt-28 rounded-[28px] border border-cue-line bg-cue-card p-8 text-center shadow-card">
          <p className="font-mono text-[11px] tracking-[0.22em] text-cue-muted uppercase">Welcome to cuefinance</p>
          <h3 className="mt-3 font-serif text-3xl font-medium tracking-tight text-cue-ink">Connect your wallet</h3>
          <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-cue-muted">
            Your wallet signs; cuefinance never holds keys. This is slice F0 —
            sign-in sessions and team data arrive with the backend slices.
          </p>
          <div className="mt-6 flex justify-center">
            <WalletConnect large />
          </div>
        </div>
      </section>

      <footer className="border-t border-cue-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-sm text-cue-muted">
          <p className="font-serif text-base text-cue-ink">cuefinance</p>
          <nav className="flex flex-wrap gap-5 font-mono text-xs tracking-wide">
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">BUILD</a>
            <a href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">P2C SECURITY</a>
            <a href={`${REPO}/spec/request-finance-architecture.md`} target="_blank" rel="noreferrer" className="hover:text-cue-ink">ARCHITECTURE</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
