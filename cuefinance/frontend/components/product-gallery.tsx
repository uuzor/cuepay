"use client";

import { useState, type ReactNode } from "react";
import { ArrowUpRight, Bookmark, Check, Heart } from "lucide-react";

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]";

function TreasuryArt() {
  return (
    <div className="w-4/5 rounded-xl bg-white p-3 shadow-sm ring-1 ring-black/5">
      <p className="font-mono text-[11px] text-[#59635d]">Available balance</p>
      <p className="mt-1 font-display text-2xl font-normal text-[#171528] tabular-nums">
        993 <span className="text-sm text-[#59635d]">ADA</span>
      </p>
      <svg viewBox="0 0 300 70" className="mt-2 h-12 w-full" preserveAspectRatio="none" aria-hidden="true">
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
      <p className="mt-1 font-mono text-[11px] text-[#59635d]">2-of-3 quorum</p>
    </div>
  );
}

function ApprovalsArt() {
  return (
    <div className="w-4/5 rounded-xl bg-white p-4 shadow-sm ring-1 ring-black/5">
      <div className="flex items-baseline justify-between">
        <p className="text-sm font-medium text-[#171528]">Payment request</p>
        <p className="font-display text-xl font-normal text-[#171528] tabular-nums">10 ADA</p>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#ececec]">
        <div className="h-full w-2/3 rounded-full bg-[#06d12b]" />
      </div>
      <div className="mt-3 space-y-2">
        {[
          ["JD", true],
          ["MK", true],
          ["AL", false],
        ].map(([initials, signed]) => (
          <div key={initials as string} className="flex items-center gap-2">
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-medium ${
                signed ? "bg-[#06d12b] text-[#171528]" : "bg-[#f7f7f5] text-[#59635d]"
              }`}
            >
              {signed ? <Check size={12} strokeWidth={1.5} /> : (initials as string)}
            </span>
            <span className="h-1.5 flex-1 rounded-full bg-[#ececec]" />
          </div>
        ))}
      </div>
    </div>
  );
}

function PayrollArt() {
  return (
    <svg viewBox="0 0 320 180" className="h-36 w-4/5" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <g transform="rotate(-8 130 95)">
        <rect x="70" y="55" width="120" height="80" rx="9" fill="#ffffff" stroke="#171528" strokeWidth="3" />
        <path d="M70 63 L130 108 L190 63" fill="none" stroke="#171528" strokeOpacity="0.4" strokeWidth="3" />
      </g>
      <g transform="rotate(7 200 95)">
        <rect x="140" y="55" width="120" height="80" rx="9" fill="#ffffff" stroke="#171528" strokeWidth="3" />
        <path d="M140 63 L200 108 L260 63" fill="none" stroke="#171528" strokeOpacity="0.4" strokeWidth="3" />
      </g>
      <rect x="100" y="75" width="120" height="80" rx="9" fill="#171528" />
      <path d="M100 83 L160 126 L220 83" fill="none" stroke="#ffffff" strokeOpacity="0.6" strokeWidth="3" />
      <circle cx="228" cy="62" r="20" fill="#06d12b" />
      <path d="M219 62 l7 7 l12 -13" fill="none" stroke="#171528" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function EscrowArt() {
  return (
    <svg viewBox="0 0 320 180" className="h-36 w-4/5" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
      <rect x="105" y="22" width="110" height="130" rx="14" fill="#171528" />
      <rect x="119" y="36" width="82" height="102" rx="9" fill="none" stroke="#ffffff" strokeOpacity="0.25" strokeWidth="2" />
      <circle cx="160" cy="76" r="21" fill="none" stroke="#06d12b" strokeWidth="5" />
      <line x1="160" y1="60" x2="160" y2="76" stroke="#06d12b" strokeWidth="5" strokeLinecap="round" />
      <line x1="174" y1="84" x2="160" y2="76" stroke="#06d12b" strokeWidth="5" strokeLinecap="round" />
      <circle cx="160" cy="108" r="7" fill="#06d12b" />
      <path d="M155 112 L165 112 L168 126 L152 126 Z" fill="#06d12b" />
      <rect x="212" y="44" width="38" height="48" rx="5" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <line x1="221" y1="58" x2="241" y2="58" stroke="#171528" strokeWidth="3" strokeLinecap="round" />
      <line x1="221" y1="70" x2="236" y2="70" stroke="#171528" strokeWidth="3" strokeLinecap="round" />
      <path d="M222 82 l4 4 l8 -8" fill="none" stroke="#0a7d24" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="82" cy="140" r="12" fill="#06d12b" />
      <circle cx="238" cy="144" r="12" fill="#06d12b" />
    </svg>
  );
}

type Card = {
  id: string;
  title: string;
  caption: string;
  badge: string;
  chip: string;
  href: string;
  art: ReactNode;
};

const cards: Card[] = [
  {
    id: "Treasury",
    title: "Treasury",
    caption: "Balances and quorum at a glance",
    badge: "Live on-chain",
    chip: "993 ADA",
    href: "/wallets",
    art: <TreasuryArt />,
  },
  {
    id: "Approvals",
    title: "Approvals",
    caption: "Two checkers before money moves",
    badge: "Maker–checker",
    chip: "2 of 3",
    href: "/wizard",
    art: <ApprovalsArt />,
  },
  {
    id: "Payroll",
    title: "Payroll",
    caption: "A whole run in one batch",
    badge: "Exactly once",
    chip: "25 ADA",
    href: "/wizard",
    art: <PayrollArt />,
  },
  {
    id: "Escrow",
    title: "Escrow",
    caption: "Locked, claimed, deposited",
    badge: "On-chain escrow",
    chip: "25 ADA",
    href: "/wizard",
    art: <EscrowArt />,
  },
];

const filters = ["All", ...cards.map((c) => c.id)] as const;

export function ProductGallery() {
  const [filter, setFilter] = useState<(typeof filters)[number]>("All");
  const [liked, setLiked] = useState<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set());
  const visible = cards.filter((c) => filter === "All" || c.id === filter);

  const toggle = (
    set: typeof liked,
    apply: (next: Set<string>) => void,
    id: string,
  ) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    apply(next);
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {filters.map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
            className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${focusRing} ${
              filter === f
                ? "bg-[#171528] text-white"
                : "border border-[#e7e7e7] bg-white text-[#3b3b3b] hover:border-[#171528]/30"
            }`}
          >
            {f}
          </button>
        ))}
        <span className="ml-auto font-mono text-xs text-[#59635d] tabular-nums">
          {visible.length} of {cards.length} flows
        </span>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        {visible.map((card) => (
          <article
            key={card.id}
            className="group relative rounded-[28px] bg-[#f4f4f2] p-3 transition-colors hover:bg-[#eeece7]"
          >
            <a
              href={card.href}
              aria-label={`Open ${card.title}`}
              className={`absolute inset-0 rounded-[28px] ${focusRing}`}
            >
              <span className="sr-only">Open {card.title}</span>
            </a>

            <div className="relative flex h-48 items-center justify-center rounded-[20px] bg-white ring-1 ring-black/5">
              <span className="absolute top-3 left-3 rounded-full bg-white px-3 py-1 text-xs font-medium text-[#171528] shadow-sm ring-1 ring-black/5">
                {card.badge}
              </span>
              <span
                aria-hidden
                className="absolute top-3 right-3 flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#171528] shadow-sm ring-1 ring-black/5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              >
                <ArrowUpRight size={16} strokeWidth={1.5} />
              </span>
              <span aria-hidden="true">{card.art}</span>
              <span className="absolute right-3 bottom-3 rounded-full bg-white/90 px-2.5 py-1 font-mono text-[11px] text-[#59635d] tabular-nums ring-1 ring-black/5">
                {card.chip}
              </span>
            </div>

            <div className="flex items-start justify-between gap-3 px-2 pt-3 pb-2">
              <div>
                <h3 className="font-display text-lg font-medium text-[#171528]">{card.title}</h3>
                <p className="mt-0.5 text-sm text-[#59635d]">{card.caption}</p>
              </div>
              <div className="relative z-10 flex shrink-0 gap-2">
                <button
                  type="button"
                  aria-label={liked.has(card.id) ? `Unlike ${card.title}` : `Like ${card.title}`}
                  aria-pressed={liked.has(card.id)}
                  onClick={() => toggle(liked, setLiked, card.id)}
                  className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${focusRing} ${
                    liked.has(card.id)
                      ? "border-[#171528] text-[#171528]"
                      : "border-black/10 text-[#59635d] hover:text-[#171528]"
                  }`}
                >
                  <Heart size={15} strokeWidth={1.5} fill={liked.has(card.id) ? "#171528" : "none"} />
                </button>
                <button
                  type="button"
                  aria-label={saved.has(card.id) ? `Unsave ${card.title}` : `Save ${card.title}`}
                  aria-pressed={saved.has(card.id)}
                  onClick={() => toggle(saved, setSaved, card.id)}
                  className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors ${focusRing} ${
                    saved.has(card.id)
                      ? "border-[#171528] text-[#171528]"
                      : "border-black/10 text-[#59635d] hover:text-[#171528]"
                  }`}
                >
                  <Bookmark size={15} strokeWidth={1.5} fill={saved.has(card.id) ? "#171528" : "none"} />
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
