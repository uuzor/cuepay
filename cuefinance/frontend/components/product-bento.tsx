import type { ReactNode } from "react";
import { Check, FileText, LockKeyhole } from "lucide-react";

function Cell({
  title,
  meta,
  children,
  className = "",
}: {
  title: string;
  meta: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={`flex flex-col rounded-[28px] bg-[#f4f4f2] p-5 ring-1 ring-black/5 sm:p-6 ${className}`}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-display text-xl font-medium text-[#171528]">{title}</h3>
        <p className="font-mono text-xs text-[#59635d]">{meta}</p>
      </div>
      {children}
    </section>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="font-mono text-xs text-[#59635d]">{label}</p>
      <div className="mt-1.5 font-display text-3xl font-normal tracking-tight text-[#171528] tabular-nums">
        {children}
      </div>
    </div>
  );
}

function SignerRow({
  initials,
  name,
  role,
  signed,
}: {
  initials: string;
  name: string;
  role: string;
  signed: boolean;
}) {
  return (
    <div className="flex items-center gap-3 py-2.5">
      <span
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-medium ${
          signed ? "bg-[#06d12b] text-[#171528]" : "bg-white text-[#59635d] ring-1 ring-black/5"
        }`}
      >
        {signed ? <Check size={14} strokeWidth={1.5} /> : initials}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-[#171528]">{name}</p>
        <p className="font-mono text-xs text-[#59635d]">{role}</p>
      </div>
      <span className={`text-xs font-medium ${signed ? "text-[#0a7d24]" : "text-[#59635d]"}`}>
        {signed ? "Signed" : "Waiting"}
      </span>
    </div>
  );
}

function TimelineStep({
  icon,
  title,
  sub,
  done,
  last,
}: {
  icon: ReactNode;
  title: string;
  sub: string;
  done?: boolean;
  last?: boolean;
}) {
  return (
    <div className="flex gap-3">
      <div className="flex flex-col items-center">
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
            done ? "bg-[#06d12b] text-[#171528]" : "bg-[#171528] text-white"
          }`}
        >
          {icon}
        </span>
        {!last && <span className="mt-1 w-px flex-1 bg-[#171528]/15" />}
      </div>
      <div className="pb-4">
        <p className="text-sm font-medium text-[#171528]">{title}</p>
        <p className="text-xs text-[#59635d]">{sub}</p>
      </div>
    </div>
  );
}

export function ProductBento() {
  return (
    <div className="mt-16 grid gap-4 lg:grid-cols-3">
      <Cell title="Treasury" meta="2-of-3 quorum" className="lg:col-span-2">
        <div className="mt-6 grid grid-cols-3 gap-4">
          <Stat label="Available balance">
            993 <span className="text-base text-[#59635d]">ADA</span>
          </Stat>
          <Stat label="Maker–checker">
            2<span className="text-base text-[#59635d]"> of 3</span>
          </Stat>
          <Stat label="Last payroll">
            <span className="inline-flex items-center gap-1.5">
              <Check size={22} strokeWidth={1.5} className="text-[#0a7d24]" />
              <span className="text-base font-medium text-[#0a7d24]">settled once</span>
            </span>
          </Stat>
        </div>
        <svg
          viewBox="0 0 600 150"
          className="mt-6 w-full flex-1"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line x1="0" y1="38" x2="600" y2="38" stroke="#171528" strokeOpacity="0.08" strokeWidth="1" />
          <line x1="0" y1="78" x2="600" y2="78" stroke="#171528" strokeOpacity="0.08" strokeWidth="1" />
          <line x1="0" y1="118" x2="600" y2="118" stroke="#171528" strokeOpacity="0.08" strokeWidth="1" />
          <path
            d="M0 118 C60 112, 90 122, 140 104 S230 116, 280 92 S370 100, 420 74 S520 62, 600 30"
            fill="none"
            stroke="#171528"
            strokeWidth="2.5"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          <circle cx="600" cy="30" r="6" fill="#06d12b" stroke="#f4f4f2" strokeWidth="2" />
        </svg>
        <div className="mt-2 flex justify-between font-mono text-xs text-[#59635d]">
          <span>Aug</span>
          <span>Sep</span>
          <span>Today</span>
        </div>
      </Cell>

      <Cell title="Approvals" meta="2 of 3 signatures">
        <div className="mt-5 flex-1">
          <div className="flex items-baseline justify-between">
            <p className="text-sm font-medium text-[#171528]">Payment request</p>
            <p className="font-display text-2xl font-normal text-[#171528] tabular-nums">
              10 <span className="text-sm text-[#59635d]">ADA</span>
            </p>
          </div>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-white">
            <div className="h-full w-2/3 rounded-full bg-[#06d12b]" />
          </div>
          <div className="mt-3 divide-y divide-[#171528]/8 border-t border-[#171528]/8">
            <SignerRow initials="JD" name="Jordan Davis" role="Maker" signed />
            <SignerRow initials="MK" name="Morgan Kim" role="Checker" signed />
            <SignerRow initials="AL" name="Alex Lee" role="Checker" signed={false} />
          </div>
        </div>
        <p className="mt-4 text-xs text-[#59635d]">
          One more checker signature releases the spend.
        </p>
      </Cell>

      <Cell title="Payroll" meta="5 employees · one tx">
        <div className="mt-3 flex-1 divide-y divide-[#171528]/8">
          {[
            ["Alex Lee", "AL"],
            ["Sam Rivera", "SR"],
            ["Priya Nair", "PN"],
            ["Tom Becker", "TB"],
            ["Ana Sousa", "AS"],
          ].map(([name, initials]) => (
            <div key={name} className="flex items-center gap-3 py-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-xs font-medium text-[#59635d] ring-1 ring-black/5">
                {initials}
              </span>
              <p className="min-w-0 flex-1 truncate text-sm font-medium text-[#171528]">{name}</p>
              <p className="text-sm text-[#3b3b3b] tabular-nums">5 ADA</p>
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between border-t border-[#171528]/8 pt-3">
          <p className="text-sm text-[#59635d]">
            Total <span className="font-display text-lg text-[#171528] tabular-nums">25 ADA</span>
          </p>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#0a7d24]">
            <Check size={14} strokeWidth={1.5} /> settled exactly once
          </span>
        </div>
      </Cell>

      <Cell title="Escrow" meta="25 ADA" className="lg:col-span-2">
        <div className="mt-5 grid flex-1 gap-6 sm:grid-cols-2">
          <div>
            <TimelineStep
              icon={<LockKeyhole size={15} strokeWidth={1.5} />}
              title="Locked"
              sub="Client locks the amount on-chain"
            />
            <TimelineStep
              icon={<FileText size={15} strokeWidth={1.5} />}
              title="Claimed"
              sub="Member claims before expiry"
              done
            />
            <TimelineStep
              icon={<Check size={15} strokeWidth={1.5} />}
              title="Deposited"
              sub="Proceeds land in the team wallet"
              done
              last
            />
          </div>
          <svg
            viewBox="0 0 400 300"
            className="h-44 w-full rounded-2xl bg-white ring-1 ring-black/5 sm:h-full"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <rect x="118" y="36" width="164" height="200" rx="18" fill="#171528" />
            <rect x="136" y="54" width="128" height="164" rx="12" fill="none" stroke="#ffffff" strokeOpacity="0.25" strokeWidth="2" />
            <circle cx="200" cy="122" r="34" fill="none" stroke="#06d12b" strokeWidth="7" />
            <line x1="200" y1="96" x2="200" y2="122" stroke="#06d12b" strokeWidth="7" strokeLinecap="round" />
            <line x1="222" y1="135" x2="200" y2="122" stroke="#06d12b" strokeWidth="7" strokeLinecap="round" />
            <circle cx="200" cy="178" r="11" fill="#06d12b" />
            <path d="M193 184 L207 184 L212 204 L188 204 Z" fill="#06d12b" />
            <circle cx="92" cy="226" r="20" fill="#06d12b" />
            <circle cx="130" cy="246" r="16" fill="#171528" />
            <circle cx="292" cy="230" r="18" fill="#06d12b" />
            <rect x="262" y="64" width="52" height="66" rx="6" fill="#ffffff" stroke="#171528" strokeWidth="3" />
            <line x1="274" y1="84" x2="302" y2="84" stroke="#171528" strokeWidth="4" strokeLinecap="round" />
            <line x1="274" y1="100" x2="296" y2="100" stroke="#171528" strokeWidth="4" strokeLinecap="round" />
            <path d="M276 114 l6 6 l12 -12" fill="none" stroke="#0a7d24" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </Cell>
    </div>
  );
}
