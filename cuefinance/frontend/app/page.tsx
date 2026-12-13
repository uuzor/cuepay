import Link from "next/link";
import {
  ArrowUp,
  ArrowUpRight,
  Banknote,
  CheckCheck,
  FileText,
  Layers,
  ShieldCheck,
} from "lucide-react";

import { DemoCarousel } from "@/components/demo-carousel";
import { ProductBento } from "@/components/product-bento";
import { ProductGallery } from "@/components/product-gallery";
import { WalletConnect } from "@/components/wallet-connect";

const REPO = "https://github.com/uuzor/cuepay/blob/main/cuefinance";

const leadFeature = {
  badge: "Custody",
  title: "Team smart wallets",
  caption: "Treasury, operating and payroll",
};

const features = [
  { badge: "Admin", icon: ShieldCheck, title: "No single-key admin", caption: "M-of-N script or Plutus authorizer" },
  { badge: "Policy", icon: CheckCheck, title: "Approvals that bind", caption: "Maker–checker, exactly once" },
  { badge: "Payments", icon: Banknote, title: "Batch payroll", caption: "Chunked, never pays twice" },
  { badge: "Escrow", icon: FileText, title: "Invoices & escrow", caption: "Deposit or on-chain escrow" },
  { badge: "Policy", icon: Layers, title: "Tiered approval policy", caption: "Extra checker above a bound" },
];

const steps = [
  ["Set your team up", "Members and threshold. Keyhash is identity."],
  ["Set the guardrails", "Caps, allowlists and approval tiers, enforced on-chain."],
  ["Let work flow", "Requests, approvals, batches and payroll by quorum."],
  ["Protected by quorum", "Close and rotation always need more signatures."],
] as const;

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]";
const primaryButton = `inline-flex items-center rounded-full bg-[#171528] px-7 py-3 font-display text-base font-medium text-white transition-colors hover:bg-[#262142] ${focusRing}`;
const secondaryButton = `inline-flex items-center rounded-full border border-[#171528]/20 bg-white px-7 py-3 font-display text-base font-medium text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`;
const eyebrowCls = "font-mono text-xs text-[#59635d]";
const h2Cls =
  "mt-4 font-display text-4xl leading-[1.05] font-normal tracking-[-0.02em] text-[#171528] sm:text-[44px]";

function PersonGlyph({ fill }: { fill: string }) {
  return (
    <g fill={fill}>
      <circle cx="0" cy="-7" r="7" />
      <path d="M-13 13 C-13 3, -6 -2, 0 -2 C6 -2, 13 3, 13 13 Z" />
    </g>
  );
}

function QuorumIllustration() {
  return (
    <svg
      viewBox="0 0 640 360"
      className="h-64 w-full lg:h-80"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      {/* signer links */}
      <line x1="178" y1="112" x2="278" y2="104" stroke="#171528" strokeOpacity="0.25" strokeWidth="2" strokeDasharray="6 6" />
      <line x1="462" y1="112" x2="362" y2="104" stroke="#171528" strokeOpacity="0.25" strokeWidth="2" strokeDasharray="6 6" />
      <line x1="208" y1="238" x2="262" y2="196" stroke="#171528" strokeOpacity="0.25" strokeWidth="2" strokeDasharray="6 6" />
      <line x1="432" y1="238" x2="378" y2="196" stroke="#171528" strokeOpacity="0.25" strokeWidth="2" strokeDasharray="6 6" />

      {/* signers */}
      <circle cx="150" cy="112" r="30" fill="#06d12b" />
      <g transform="translate(150 112)"><PersonGlyph fill="#171528" /></g>
      <circle cx="490" cy="112" r="30" fill="#171528" />
      <g transform="translate(490 112)"><PersonGlyph fill="#ffffff" /></g>
      <circle cx="185" cy="252" r="24" fill="#171528" fillOpacity="0.12" />
      <g transform="translate(185 252) scale(0.85)"><PersonGlyph fill="#171528" /></g>
      <circle cx="455" cy="252" r="24" fill="#06d12b" fillOpacity="0.35" />
      <g transform="translate(455 252) scale(0.85)"><PersonGlyph fill="#171528" /></g>

      {/* document */}
      <rect x="232" y="168" width="176" height="140" rx="12" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <line x1="256" y1="200" x2="352" y2="200" stroke="#171528" strokeWidth="5" strokeLinecap="round" />
      <line x1="256" y1="224" x2="328" y2="224" stroke="#171528" strokeOpacity="0.45" strokeWidth="5" strokeLinecap="round" />
      <line x1="256" y1="248" x2="344" y2="248" stroke="#171528" strokeOpacity="0.45" strokeWidth="5" strokeLinecap="round" />
      <path d="M366 194 l8 8 l14 -14" fill="none" stroke="#0a7d24" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M256 282 C286 264, 306 296, 336 278 C354 268, 368 278, 384 272" fill="none" stroke="#171528" strokeWidth="3" strokeLinecap="round" />

      {/* shield */}
      <path d="M320 28 L368 50 V104 C368 142, 346 164, 320 176 C294 164, 272 142, 272 104 V50 Z" fill="#171528" />
      <path d="M299 102 l15 15 l29 -30" fill="none" stroke="#06d12b" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />

      {/* coins */}
      <ellipse cx="258" cy="326" rx="24" ry="9" fill="#06d12b" />
      <ellipse cx="258" cy="316" rx="24" ry="9" fill="#171528" />
      <ellipse cx="388" cy="326" rx="24" ry="9" fill="#171528" />
      <ellipse cx="388" cy="316" rx="24" ry="9" fill="#06d12b" />
    </svg>
  );
}

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-white text-[#3b3b3b]">
      {/* header */}
      <header className="sticky top-0 z-40 border-b border-[#e7e7e7] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
          <span className="font-display text-xl font-medium tracking-tight text-[#171528]">
            cuefinance
          </span>
          <nav className="hidden items-center gap-7 text-sm text-[#3b3b3b] md:flex">
            <a href="#how" className={`transition-colors hover:text-[#171528] ${focusRing}`}>How it works</a>
            <a href="#tour" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Tour</a>
            <a href="#demo" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Demo</a>
            <a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#171528] ${focusRing}`}>
              Build notes
            </a>
          </nav>
          <div className="flex items-center gap-2">
            <Link
              href="/app"
              className={`rounded-full px-4 py-2 text-sm font-medium text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`}
            >
              Log in
            </Link>
            <WalletConnect />
          </div>
        </div>
      </header>

      {/* hero — short copy, product carousel below */}
      <section className="mx-auto max-w-6xl px-6 pt-20 pb-16 sm:pt-24">
        <div className="mx-auto max-w-3xl text-center">
          <h1 className="font-display text-6xl leading-[1.02] font-normal tracking-[-0.03em] text-[#171528] sm:text-7xl">
            Team money moves
            <br />
            only by quorum
          </h1>
          <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-[#59635d]">
            Team wallets on Cardano that move only when a quorum signs.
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

        <ProductBento />
      </section>

      {/* how it works */}
      <section id="how" className="scroll-mt-24 border-t border-[#e7e7e7] bg-white">
        <div className="mx-auto max-w-6xl px-6 py-24">
          <div className="grid items-center gap-10 lg:grid-cols-2">
            <div>
              <p className={eyebrowCls}>How it works</p>
              <h2 className={h2Cls}>From request to settlement, in order</h2>
            </div>
            <div className="rounded-3xl bg-[#f7f7f5] ring-1 ring-black/5">
              <QuorumIllustration />
            </div>
          </div>
          <div className="mt-12 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map(([t, b], i) => (
              <article key={t} className="border-t border-[#e7e7e7] pt-4">
                <p className="font-mono text-xs text-[#59635d] tabular-nums">0{i + 1}</p>
                <h3 className="mt-3 text-base font-medium text-[#171528]">{t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#59635d]">{b}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* features — Cue-style bento: fog panels, pill badges, circular arrow */}
      <section className="mx-auto max-w-6xl px-6 py-24">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className={eyebrowCls}>One team wallet, many ways to move</p>
            <h2 className={h2Cls}>What the wallet governs</h2>
          </div>
          <p className="hidden font-mono text-xs text-[#59635d] tabular-nums sm:block">
            06 governed flows
          </p>
        </div>

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <a
            href="/wallets"
            className={`group flex flex-col rounded-[28px] bg-[#f4f4f2] p-3 transition-colors hover:bg-[#eeece7] sm:col-span-2 lg:col-span-1 lg:row-span-2 ${focusRing}`}
          >
            <div className="flex items-center justify-between px-2 pt-1">
              <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-[#171528] shadow-sm">
                {leadFeature.badge}
              </span>
              <span
                aria-hidden
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#171528] shadow-sm transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              >
                <ArrowUpRight size={16} strokeWidth={1.5} />
              </span>
            </div>
            <div className="flex flex-1 items-center justify-center py-8" aria-hidden="true">
              <div className="w-4/5 max-w-xs rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5">
                <p className="font-mono text-[11px] text-[#59635d]">Team treasury</p>
                <p className="mt-1 font-display text-3xl font-normal text-[#171528] tabular-nums">
                  993 <span className="text-base text-[#59635d]">ADA</span>
                </p>
                <svg viewBox="0 0 300 70" className="mt-3 h-14 w-full" preserveAspectRatio="none" aria-hidden="true">
                  <path
                    d="M0 58 C40 52, 70 60, 110 44 S190 48, 230 30 S280 24, 300 12"
                    fill="none"
                    stroke="#171528"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle cx="300" cy="12" r="5" fill="#06d12b" stroke="#fff" strokeWidth="2" />
                </svg>
                <p className="mt-2 font-mono text-[11px] text-[#59635d]">2-of-3 quorum</p>
              </div>
            </div>
            <div className="px-2 pt-1 pb-2">
              <h3 className="font-display text-xl font-medium text-[#171528]">{leadFeature.title}</h3>
              <p className="mt-1 text-sm text-[#59635d]">{leadFeature.caption}</p>
            </div>
          </a>

          {features.map((f, i) =>
            i === features.length - 1 ? (
              <a
                key={f.title}
                href="/wizard"
                className={`group flex flex-col rounded-[28px] bg-[#f4f4f2] p-3 transition-colors hover:bg-[#eeece7] sm:col-span-2 lg:col-span-3 ${focusRing}`}
              >
                <div className="flex items-center justify-between px-2 pt-1">
                  <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-[#171528] shadow-sm">
                    {f.badge}
                  </span>
                  <span
                    aria-hidden
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#171528] shadow-sm transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                  >
                    <ArrowUpRight size={16} strokeWidth={1.5} />
                  </span>
                </div>
                <div className="flex flex-1 items-center gap-5 px-2 py-6 pb-4">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-[#171528] shadow-sm">
                    <f.icon size={20} strokeWidth={1.5} />
                  </span>
                  <div>
                    <h3 className="font-display text-xl font-medium text-[#171528]">{f.title}</h3>
                    <p className="mt-1 text-sm text-[#59635d]">{f.caption}</p>
                  </div>
                </div>
              </a>
            ) : (
              <a
                key={f.title}
                href="/wizard"
                className={`group flex flex-col rounded-[28px] bg-[#f4f4f2] p-3 transition-colors hover:bg-[#eeece7] ${focusRing}`}
              >
                <div className="flex items-center justify-between px-2 pt-1">
                  <span className="rounded-full bg-white px-3 py-1 text-xs font-medium text-[#171528] shadow-sm">
                    {f.badge}
                  </span>
                  <span
                    aria-hidden
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#171528] shadow-sm transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                  >
                    <ArrowUpRight size={16} strokeWidth={1.5} />
                  </span>
                </div>
                <div className="flex-1" />
                <div className="px-2 pt-10 pb-2">
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#171528] shadow-sm">
                    <f.icon size={20} strokeWidth={1.5} />
                  </span>
                  <h3 className="mt-4 font-display text-xl font-medium text-[#171528]">{f.title}</h3>
                  <p className="mt-1 text-sm text-[#59635d]">{f.caption}</p>
                </div>
              </a>
            ),
          )}
        </div>
      </section>

      {/* product tour — gallery layout adapted from cuedesign.space browse grid */}
      <section id="tour" className="scroll-mt-24 border-t border-[#e7e7e7] bg-white">
        <div
          aria-hidden
          className="h-1.5 bg-gradient-to-r from-[#2f5bff] via-[#7b5cff] to-[#06d12b]"
        />
        <div className="mx-auto max-w-6xl px-6 py-24">
          <div className="flex items-baseline gap-3">
            <h2 className="font-display text-2xl font-medium tracking-tight text-[#171528]">
              Browse the flows
            </h2>
            <span className="text-lg text-[#9b9b9b] tabular-nums">4</span>
          </div>
          <p className="mt-3 max-w-xl leading-relaxed text-[#59635d]">
            Balances, approvals, payroll and escrow — open any flow to try it.
          </p>
          <div className="mt-8">
            <ProductGallery />
          </div>
        </div>
      </section>

      {/* demo steps */}
      <section id="demo" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-24">
        <div className="mx-auto max-w-2xl text-center">
          <p className={eyebrowCls}>Core demo script</p>
          <h2 className={h2Cls}>Six steps, one scenario</h2>
        </div>
        <DemoCarousel />
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/wizard" className={primaryButton}>
            Start with the wallet wizard
          </Link>
          <a href={`${REPO}/evidence/demo-devnet.log`} target="_blank" rel="noreferrer" className={secondaryButton}>
            Demo run evidence
          </a>
        </div>
      </section>

      <footer className="border-t border-[#e7e7e7] bg-white">
        <div className="mx-auto grid max-w-6xl gap-10 px-6 py-14 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="font-display text-2xl font-semibold tracking-tight text-[#171528]">
              cuefinance<span className="text-[#06d12b]">.</span>
            </p>
            <p className="mt-3 max-w-xs text-sm leading-relaxed text-[#59635d]">
              Team wallets on Cardano that move only when a quorum signs.
            </p>
          </div>
          <nav aria-label="Product" className="text-sm">
            <p className="font-medium text-[#171528]">Product</p>
            <ul className="mt-4 space-y-2.5 text-[#7c7b76]">
              <li><a href="/wallets" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Wallets</a></li>
              <li><a href="/app" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Workspace</a></li>
              <li><a href="/wizard" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Create a workspace</a></li>
              <li><a href="#demo" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Demo</a></li>
            </ul>
          </nav>
          <nav aria-label="Resources" className="text-sm">
            <p className="font-medium text-[#171528]">Resources</p>
            <ul className="mt-4 space-y-2.5 text-[#7c7b76]">
              <li><a href={`${REPO}/Build.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Build notes</a></li>
              <li><a href={`${REPO}/P2C.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#171528] ${focusRing}`}>P2C security</a></li>
              <li><a href={`${REPO}/spec/request-finance-architecture.md`} target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Architecture</a></li>
              <li><a href="https://github.com/input-output-hk/contracts-library" target="_blank" rel="noreferrer" className={`transition-colors hover:text-[#171528] ${focusRing}`}>contracts-library</a></li>
            </ul>
          </nav>
          <nav aria-label="Explore" className="text-sm">
            <p className="font-medium text-[#171528]">Explore</p>
            <ul className="mt-4 space-y-2.5 text-[#7c7b76]">
              <li><a href="#how" className={`transition-colors hover:text-[#171528] ${focusRing}`}>How it works</a></li>
              <li><a href="#tour" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Product tour</a></li>
              <li><a href="#demo" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Demo script</a></li>
              <li><a href="/" className={`transition-colors hover:text-[#171528] ${focusRing}`}>Back to top</a></li>
            </ul>
          </nav>
        </div>
        <div className="border-t border-[#e7e7e7]">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-5">
            <p className="text-sm text-[#9b9b9b]">© 2026 cuefinance · Money Finance for Cardano</p>
            <div className="flex gap-2">
              <a
                href="https://github.com/uuzor/cuepay"
                target="_blank"
                rel="noreferrer"
                aria-label="cuefinance on GitHub"
                className={`flex h-9 w-9 items-center justify-center rounded-full border border-[#e7e7e7] text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`}
              >
                <ArrowUpRight size={16} strokeWidth={1.5} />
              </a>
              <a
                href="/"
                aria-label="Back to top"
                className={`flex h-9 w-9 items-center justify-center rounded-full border border-[#e7e7e7] text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`}
              >
                <ArrowUp size={16} strokeWidth={1.5} />
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
