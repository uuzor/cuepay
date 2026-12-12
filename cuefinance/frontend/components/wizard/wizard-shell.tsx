import Link from "next/link";
import type { ReactNode } from "react";

const stepLabels = ["Members", "Governance", "Review & sign", "Fund"] as const;

/**
 * Focused wizard layout: artwork panel (left, large screens) + centered
 * form column (right). One page per flow step; step indicator on the image.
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
    <div className="grid min-h-screen lg:grid-cols-2">
      {/* artwork side — CSS-composed panel in the mockup tokens */}
      <aside className="relative hidden overflow-hidden bg-[#163300] lg:block">
        <div
          aria-hidden
          className="absolute inset-0 opacity-[0.16]"
          style={{
            backgroundImage:
              "radial-gradient(circle, #9fe870 1.5px, transparent 1.5px)",
            backgroundSize: "26px 26px",
          }}
        />
        <div aria-hidden className="absolute -top-32 -right-32 h-96 w-96 rounded-full bg-[#9fe870]/20 blur-3xl" />
        <div aria-hidden className="absolute top-24 left-14 w-64 rotate-[-4deg] rounded-[24px] bg-white/10 p-5 ring-1 ring-white/20 backdrop-blur">
          <p className="font-mono text-[10px] tracking-[0.2em] text-white/60 uppercase">Treasury</p>
          <p className="mt-2 font-serif text-3xl text-white tabular-nums">12,480 <span className="text-base text-white/60">ADA</span></p>
          <div className="mt-4 flex gap-1.5">
            {["2-of-3", "quorum"].map((t) => (
              <span key={t} className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] text-white/80">{t}</span>
            ))}
          </div>
        </div>
        <div aria-hidden className="absolute top-64 left-28 w-64 rotate-[3deg] rounded-[24px] bg-[#9fe870] p-5 shadow-2xl">
          <p className="font-mono text-[10px] tracking-[0.2em] text-[#163300]/70 uppercase">Payroll · next batch</p>
          <p className="mt-2 font-serif text-3xl font-medium text-[#163300] tabular-nums">5 × 5 ADA</p>
          <p className="mt-3 text-xs text-[#163300]/70">Settles exactly once</p>
        </div>
        <div aria-hidden className="absolute top-[26rem] left-10 w-56 rotate-[-2deg] rounded-[24px] bg-white p-5 shadow-2xl">
          <p className="font-mono text-[10px] tracking-[0.2em] text-[#737871] uppercase">Invoice INV-2026-001</p>
          <p className="mt-2 text-sm font-medium text-[#163300]">25 ADA · escrow locked</p>
          <p className="mt-1 text-xs text-[#737871]">Claim before expiry</p>
        </div>
        <div className="absolute right-8 bottom-8 left-8 text-white">
          <p className="font-mono text-[11px] tracking-[0.22em] text-white/70 uppercase">
            Step {step} of 4 · {stepLabels[step - 1]}
          </p>
          <p className="mt-3 max-w-sm font-serif text-3xl leading-snug font-medium">
            {step === 1 && "Who can move money? Start with people."}
            {step === 2 && "Set the guardrails before the signature."}
            {step === 3 && "Verify the quorum, then sign — in order."}
            {step === 4 && "Fund it, and the workspace is live."}
          </p>
          <div className="mt-6 flex gap-2">
            {stepLabels.map((label, i) => (
              <span
                key={label}
                className={`h-1.5 rounded-full transition-all ${
                  i + 1 === step ? "w-8 bg-[#9fe870]" : i + 1 < step ? "w-4 bg-white/80" : "w-4 bg-white/30"
                }`}
                aria-hidden
              />
            ))}
          </div>
        </div>
      </aside>

      {/* form side — centered, focused */}
      <main className="flex items-center justify-center bg-white px-6 py-12">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center justify-between">
            <Link href="/" className="font-serif text-lg font-semibold tracking-tight text-[#163300]">
              cuefinance
            </Link>
            <span className="font-mono text-[11px] tracking-[0.18em] text-[#737871] uppercase">
              Step {step} / 4 · {stepLabels[step - 1]}
            </span>
          </div>
          <h1 className="font-serif text-3xl font-medium tracking-tight text-[#163300]">{title}</h1>
          <p className="mt-2 text-sm leading-relaxed text-[#737871]">{subtitle}</p>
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
          className="rounded-full border border-[#e4e7e2] px-5 py-2.5 text-sm font-medium text-[#163300] transition hover:bg-[#f4f6f1]"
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
        className="rounded-full bg-[#163300] px-6 py-2.5 text-sm font-medium text-white transition hover:bg-[#1e4400] disabled:cursor-not-allowed disabled:opacity-40"
      >
        {continueLabel}
      </button>
    </div>
  );
}
