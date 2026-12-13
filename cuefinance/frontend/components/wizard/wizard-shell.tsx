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
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#163300]";

/**
 * Focused wizard layout: step ledger (left, large screens) + centered
 * form column (right). One page per flow step.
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
      {/* step ledger side — quiet forest panel, progress as a readable list */}
      <aside className="hidden bg-[#163300] lg:sticky lg:top-0 lg:block lg:h-screen">
        <div className="flex h-full flex-col justify-between p-10">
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
                      done ? "text-[#9fe870]" : current ? "text-white" : "text-white/40"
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

      {/* form side — centered, focused */}
      <main className="flex items-center justify-center bg-white px-6 py-12">
        <div className="w-full max-w-md">
          <div className="mb-8 flex items-center justify-between">
            <Link
              href="/"
              className={`text-lg font-medium tracking-tight text-[#163300] ${focusRing}`}
            >
              cuefinance
            </Link>
            <span className="font-mono text-xs text-[#737871]">
              Step {step} / 4 · {stepLabels[step - 1]}
            </span>
          </div>
          <h1 className="text-3xl font-medium tracking-tight text-[#163300]">{title}</h1>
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
          className={`rounded-lg border border-[#e4e7e2] px-5 py-2.5 text-sm font-medium text-[#163300] transition-colors hover:bg-[#f4f6f1] ${focusRing}`}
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
        className={`rounded-lg bg-[#163300] px-6 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1e4400] disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
      >
        {continueLabel}
      </button>
    </div>
  );
}
