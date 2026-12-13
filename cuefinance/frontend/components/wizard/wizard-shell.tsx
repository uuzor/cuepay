import { Check } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

const stepLabels = ["Members", "Governance", "Review & sign", "Fund"] as const;

const stepStatements = [
  "Who can move money? Start with people.",
  "Set the guardrails before the signature.",
  "Verify the quorum, then sign — in order.",
  "Fund it, and the workspace is live.",
] as const;

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]";

function MembersArt() {
  return (
    <svg viewBox="0 0 640 320" className="h-44 w-full lg:h-52" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="175" y="85" width="290" height="150" rx="16" fill="#ffffff" />
      <circle cx="228" cy="140" r="20" fill="#171528" />
      <g fill="#ffffff" transform="translate(228 140)">
        <circle cx="0" cy="-6" r="6" />
        <path d="M-11 12 C-11 4, -5 -1, 0 -1 C5 -1, 11 4, 11 12 Z" />
      </g>
      <line x1="264" y1="130" x2="380" y2="130" stroke="#171528" strokeWidth="6" strokeLinecap="round" />
      <line x1="264" y1="154" x2="338" y2="154" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      <line x1="200" y1="196" x2="300" y2="196" stroke="#06d12b" strokeWidth="6" strokeLinecap="round" />
      <circle cx="402" cy="192" r="16" fill="none" stroke="#0a7d24" strokeWidth="6" />
      <line x1="414" y1="204" x2="436" y2="226" stroke="#0a7d24" strokeWidth="6" strokeLinecap="round" />
      <circle cx="128" cy="110" r="22" fill="#06d12b" />
      <circle cx="512" cy="112" r="22" fill="#ffffff" fillOpacity="0.25" />
      <circle cx="140" cy="240" r="14" fill="#ffffff" fillOpacity="0.35" />
    </svg>
  );
}

function GovernanceArt() {
  return (
    <svg viewBox="0 0 640 320" className="h-44 w-full lg:h-52" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <path d="M205 62 L268 92 V168 C268 218, 238 248, 205 264 C172 248, 142 218, 142 168 V92 Z" fill="#ffffff" />
      <path d="M182 162 l17 17 l34 -36" fill="none" stroke="#0a7d24" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="330" y1="110" x2="500" y2="110" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="6" strokeLinecap="round" />
      <circle cx="410" cy="110" r="13" fill="#06d12b" />
      <line x1="330" y1="165" x2="500" y2="165" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="6" strokeLinecap="round" />
      <circle cx="460" cy="165" r="13" fill="#ffffff" />
      <line x1="330" y1="220" x2="500" y2="220" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="6" strokeLinecap="round" />
      <circle cx="375" cy="220" r="13" fill="#06d12b" />
    </svg>
  );
}

function ReviewArt() {
  return (
    <svg viewBox="0 0 640 320" className="h-44 w-full lg:h-52" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="205" y="52" width="230" height="215" rx="14" fill="#ffffff" />
      <line x1="235" y1="92" x2="375" y2="92" stroke="#171528" strokeWidth="7" strokeLinecap="round" />
      <line x1="235" y1="125" x2="340" y2="125" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      {[165, 200, 235].map((y) => (
        <g key={y}>
          <rect x="235" y={y - 11} width="22" height="22" rx="6" fill="none" stroke="#171528" strokeWidth="3" />
          <path d={`M240 ${y} l6 6 l11 -12`} fill="none" stroke="#0a7d24" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="272" y1={y} x2="380" y2={y} stroke="#171528" strokeOpacity="0.35" strokeWidth="5" strokeLinecap="round" />
        </g>
      ))}
      <circle cx="495" cy="240" r="27" fill="#06d12b" />
      <path d="M482 240 l10 10 l18 -19" fill="none" stroke="#171528" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function FundArt() {
  return (
    <svg viewBox="0 0 640 320" className="h-44 w-full lg:h-52" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="170" y="100" width="300" height="140" rx="18" fill="#ffffff" />
      <rect x="198" y="128" width="46" height="34" rx="7" fill="#06d12b" />
      <line x1="198" y1="145" x2="244" y2="145" stroke="#ffffff" strokeWidth="4" />
      <line x1="198" y1="195" x2="310" y2="195" stroke="#171528" strokeOpacity="0.45" strokeWidth="7" strokeLinecap="round" />
      <line x1="198" y1="218" x2="268" y2="218" stroke="#171528" strokeOpacity="0.3" strokeWidth="7" strokeLinecap="round" />
      <circle cx="438" cy="195" r="20" fill="#06d12b" />
      <path d="M430 195 l6 6 l11 -12" fill="none" stroke="#171528" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="150" cy="96" r="18" fill="#06d12b" />
      <circle cx="492" cy="104" r="14" fill="#ffffff" fillOpacity="0.35" />
      <circle cx="505" cy="252" r="16" fill="#06d12b" />
      <circle cx="138" cy="258" r="12" fill="#ffffff" fillOpacity="0.35" />
    </svg>
  );
}

const stepArt: Record<number, ReactNode> = {
  1: <MembersArt />,
  2: <GovernanceArt />,
  3: <ReviewArt />,
  4: <FundArt />,
};

/**
 * Focused wizard layout: step ledger (left, large screens) + form column.
 * The form column is top-aligned with a capped width so long steps
 * scroll the page instead of clipping.
 */
export function WizardShell({
  step,
  title,
  subtitle,
  children,
  footer,
}: {
  step: 1 | 2 | 3 | 4;
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(340px,440px)_1fr]">
      {/* step ledger side — quiet ink panel, progress as a readable list */}
      <aside className="hidden bg-[#171528] lg:sticky lg:top-0 lg:block lg:h-screen">
        <div className="flex h-full flex-col justify-between gap-8 p-10">
          <ol
            aria-label="Wizard progress"
            className="divide-y divide-white/10 rounded-2xl bg-white/5 ring-1 ring-white/10"
          >
            {stepLabels.map((label, i) => {
              const n = i + 1;
              const done = n < step;
              const current = n === step;
              return (
                <li
                  key={label}
                  aria-current={current ? "step" : undefined}
                  className="flex items-center gap-3 px-5 py-4"
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center font-mono text-xs tabular-nums ${
                      done ? "text-[#06d12b]" : current ? "text-white" : "text-white/40"
                    }`}
                  >
                    {done ? <Check size={16} strokeWidth={1.5} /> : n}
                  </span>
                  <span
                    className={`text-sm ${
                      current
                        ? "font-medium text-white"
                        : done
                          ? "text-white/70"
                          : "text-white/40"
                    }`}
                  >
                    {label}
                  </span>
                </li>
              );
            })}
          </ol>

          <div
            aria-hidden
            className="rounded-2xl bg-white/5 p-4 ring-1 ring-white/10"
          >
            {stepArt[step]}
          </div>

          <div className="text-white">
            <p className="font-mono text-xs text-white/70">
              Step {step} of 4 · {stepLabels[step - 1]}
            </p>
            <p className="mt-3 max-w-sm text-3xl leading-snug font-medium">
              {stepStatements[step - 1]}
            </p>
          </div>
        </div>
      </aside>

      {/* form side — top-aligned, capped width, scrolls with the page */}
      <main className="flex items-start justify-center bg-white px-6 py-10 lg:py-12">
        <div className="w-full max-w-lg">
          <div className="mb-8 flex items-center justify-between">
            <Link
              href="/"
              className={`font-display text-lg font-medium tracking-tight text-[#171528] ${focusRing}`}
            >
              cuefinance
            </Link>
            <span className="font-mono text-xs text-[#59635d]">
              Step {step} / 4 · {stepLabels[step - 1]}
            </span>
          </div>
          <h1 className="font-display text-3xl font-medium tracking-tight text-[#171528]">{title}</h1>
          <p className="mt-2 leading-relaxed text-[#59635d]">{subtitle}</p>
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-8">{footer}</div>}
        </div>
      </main>
    </div>
  );
}

export function WizardNav({
  backHref,
  continueLabel,
  continueDisabled,
  onContinue,
}: {
  backHref?: string;
  continueLabel: string;
  continueDisabled?: boolean;
  onContinue: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      {backHref ? (
        <Link
          href={backHref}
          className={`rounded-full border border-[#e7e7e7] px-5 py-2.5 text-sm font-medium text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`}
        >
          Back
        </Link>
      ) : (
        <span />
      )}
      <button
        type="button"
        disabled={continueDisabled}
        onClick={onContinue}
        className={`rounded-full bg-[#171528] px-6 py-2.5 font-display text-sm font-medium text-white transition-colors hover:bg-[#262142] disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      >
        {continueLabel}
      </button>
    </div>
  );
}
