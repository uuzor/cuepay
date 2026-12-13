"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

const focusRing =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]";

function IdentityArt() {
  return (
    <svg viewBox="0 0 640 360" className="h-40 w-full sm:h-44" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="170" y="105" width="300" height="155" rx="16" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <circle cx="222" cy="158" r="21" fill="#171528" />
      <g fill="#ffffff" transform="translate(222 158)">
        <circle cx="0" cy="-6" r="6" />
        <path d="M-11 12 C-11 4, -5 -1, 0 -1 C5 -1, 11 4, 11 12 Z" />
      </g>
      <line x1="260" y1="148" x2="380" y2="148" stroke="#171528" strokeWidth="6" strokeLinecap="round" />
      <line x1="260" y1="172" x2="340" y2="172" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      <line x1="196" y1="216" x2="300" y2="216" stroke="#06d12b" strokeWidth="6" strokeLinecap="round" />
      <circle cx="402" cy="212" r="17" fill="none" stroke="#0a7d24" strokeWidth="6" />
      <line x1="414" y1="224" x2="438" y2="248" stroke="#0a7d24" strokeWidth="6" strokeLinecap="round" />
      <line x1="428" y1="232" x2="420" y2="244" stroke="#0a7d24" strokeWidth="6" strokeLinecap="round" />
      <circle cx="492" cy="112" r="13" fill="#06d12b" />
    </svg>
  );
}

function WalletArt() {
  return (
    <svg viewBox="0 0 640 360" className="h-40 w-full sm:h-44" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="165" y="118" width="310" height="145" rx="18" fill="#171528" />
      <rect x="192" y="146" width="46" height="34" rx="7" fill="#06d12b" />
      <line x1="192" y1="163" x2="238" y2="163" stroke="#171528" strokeWidth="4" />
      <line x1="192" y1="210" x2="300" y2="210" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="7" strokeLinecap="round" />
      <line x1="192" y1="232" x2="258" y2="232" stroke="#ffffff" strokeOpacity="0.3" strokeWidth="7" strokeLinecap="round" />
      <circle cx="438" cy="208" r="13" fill="#06d12b" />
      <circle cx="472" cy="238" r="20" fill="#06d12b" />
      <circle cx="472" cy="238" r="20" fill="none" stroke="#171528" strokeWidth="3" />
      <path d="M464 238 l6 6 l11 -12" fill="none" stroke="#171528" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="185" cy="96" r="17" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <g fill="#171528" transform="translate(185 96) scale(0.8)">
        <circle cx="0" cy="-6" r="6" />
        <path d="M-11 12 C-11 4, -5 -1, 0 -1 C5 -1, 11 4, 11 12 Z" />
      </g>
    </svg>
  );
}

function ApprovalsArt() {
  return (
    <svg viewBox="0 0 640 360" className="h-40 w-full sm:h-44" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <line x1="228" y1="92" x2="282" y2="122" stroke="#171528" strokeOpacity="0.25" strokeWidth="2" strokeDasharray="6 6" />
      <line x1="412" y1="92" x2="358" y2="122" stroke="#171528" strokeOpacity="0.25" strokeWidth="2" strokeDasharray="6 6" />
      <circle cx="205" cy="86" r="24" fill="#06d12b" />
      <path d="M195 86 l7 7 l13 -14" fill="none" stroke="#171528" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="435" cy="86" r="24" fill="#06d12b" />
      <path d="M425 86 l7 7 l13 -14" fill="none" stroke="#171528" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="320" cy="80" r="24" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <circle cx="320" cy="75" r="6" fill="#171528" />
      <path d="M309 92 C309 84, 314 80, 320 80 C326 80, 331 84, 331 92 Z" fill="#171528" />
      <rect x="225" y="140" width="190" height="150" rx="12" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <line x1="250" y1="176" x2="356" y2="176" stroke="#171528" strokeWidth="6" strokeLinecap="round" />
      <line x1="250" y1="202" x2="330" y2="202" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      <line x1="250" y1="228" x2="348" y2="228" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      <path d="M250 262 C278 246, 296 274, 324 258 C342 248, 358 258, 390 250" fill="none" stroke="#171528" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function PayrollArt() {
  return (
    <svg viewBox="0 0 640 360" className="h-40 w-full sm:h-44" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g transform="rotate(-8 270 190)">
        <rect x="195" y="140" width="150" height="100" rx="10" fill="#ffffff" stroke="#171528" strokeWidth="3" />
        <path d="M195 150 L270 205 L345 150" fill="none" stroke="#171528" strokeOpacity="0.4" strokeWidth="4" />
      </g>
      <g transform="rotate(7 380 190)">
        <rect x="305" y="140" width="150" height="100" rx="10" fill="#ffffff" stroke="#171528" strokeWidth="3" />
        <path d="M305 150 L380 205 L455 150" fill="none" stroke="#171528" strokeOpacity="0.4" strokeWidth="4" />
      </g>
      <rect x="245" y="165" width="150" height="100" rx="10" fill="#171528" />
      <path d="M245 175 L320 228 L395 175" fill="none" stroke="#ffffff" strokeOpacity="0.6" strokeWidth="4" />
      <circle cx="432" cy="128" r="26" fill="#06d12b" />
      <path d="M420 128 l9 9 l16 -17" fill="none" stroke="#171528" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="210" cy="282" r="13" fill="#06d12b" />
      <circle cx="430" cy="288" r="13" fill="#171528" />
    </svg>
  );
}

function EscrowArt() {
  return (
    <svg viewBox="0 0 640 360" className="h-40 w-full sm:h-44" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect x="185" y="95" width="170" height="200" rx="12" fill="#ffffff" stroke="#171528" strokeWidth="3" />
      <line x1="212" y1="135" x2="328" y2="135" stroke="#171528" strokeWidth="6" strokeLinecap="round" />
      <line x1="212" y1="162" x2="310" y2="162" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      <line x1="212" y1="189" x2="322" y2="189" stroke="#171528" strokeOpacity="0.4" strokeWidth="6" strokeLinecap="round" />
      <path d="M212 225 l24 -24 M236 201 l24 24" stroke="#06d12b" strokeWidth="0" />
      <rect x="330" y="185" width="92" height="78" rx="12" fill="#171528" />
      <path d="M350 185 v-22 a26 26 0 0 1 52 0 v22" fill="none" stroke="#171528" strokeWidth="10" />
      <circle cx="376" cy="216" r="10" fill="#06d12b" />
      <path d="M370 222 L382 222 L386 240 L366 240 Z" fill="#06d12b" />
      <circle cx="470" cy="120" r="15" fill="#06d12b" />
      <circle cx="150" cy="285" r="15" fill="#171528" />
      <path d="M320 320 h90" stroke="#06d12b" strokeWidth="8" strokeLinecap="round" />
    </svg>
  );
}

function RotationArt() {
  return (
    <svg viewBox="0 0 640 360" className="h-40 w-full sm:h-44" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <circle cx="205" cy="180" r="34" fill="#171528" />
      <g fill="#ffffff" transform="translate(205 180)">
        <circle cx="0" cy="-8" r="8" />
        <path d="M-15 16 C-15 5, -7 -2, 0 -2 C7 -2, 15 5, 15 16 Z" />
      </g>
      <circle cx="435" cy="180" r="34" fill="#06d12b" fillOpacity="0.35" stroke="#06d12b" strokeWidth="3" />
      <g fill="#171528" transform="translate(435 180)">
        <circle cx="0" cy="-8" r="8" />
        <path d="M-15 16 C-15 5, -7 -2, 0 -2 C7 -2, 15 5, 15 16 Z" />
      </g>
      <path d="M255 128 A78 78 0 0 1 385 128" fill="none" stroke="#171528" strokeWidth="6" strokeLinecap="round" />
      <polygon points="385,112 402,132 378,138" fill="#171528" />
      <path d="M385 232 A78 78 0 0 1 255 232" fill="none" stroke="#0a7d24" strokeWidth="6" strokeLinecap="round" />
      <polygon points="255,248 238,228 262,222" fill="#0a7d24" />
      <path d="M320 152 L346 164 V196 C346 218, 334 232, 320 240 C306 232, 294 218, 294 196 V164 Z" fill="#171528" />
      <path d="M309 196 l8 8 l16 -17" fill="none" stroke="#06d12b" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const slides: { id: string; title: string; caption: string; art: ReactNode }[] = [
  { id: "F0", title: "Identity", caption: "Keyhash is identity", art: <IdentityArt /> },
  { id: "F1", title: "Team + payroll wallet", caption: "Funded 1000 ADA", art: <WalletArt /> },
  { id: "F2", title: "Request → approvals → spend", caption: "10 ADA, maker–checker", art: <ApprovalsArt /> },
  { id: "F3", title: "Payroll batch", caption: "5 employees, one tx", art: <PayrollArt /> },
  { id: "F4", title: "Invoice escrow", caption: "+25 ADA, claimed on-chain", art: <EscrowArt /> },
  { id: "F5", title: "Live rotation", caption: "Removed member refused", art: <RotationArt /> },
];

export function DemoCarousel() {
  const [active, setActive] = useState(0); // index of first visible card
  const [visible, setVisible] = useState(1);

  useEffect(() => {
    const mqLg = window.matchMedia("(min-width: 1024px)");
    const mqSm = window.matchMedia("(min-width: 640px)");
    const update = () => setVisible(mqLg.matches ? 3 : mqSm.matches ? 2 : 1);
    update();
    mqLg.addEventListener("change", update);
    mqSm.addEventListener("change", update);
    return () => {
      mqLg.removeEventListener("change", update);
      mqSm.removeEventListener("change", update);
    };
  }, []);

  const maxIndex = Math.max(0, slides.length - visible);
  const page = Math.min(active, maxIndex);
  const go = (i: number) =>
    setActive(((i % (maxIndex + 1)) + (maxIndex + 1)) % (maxIndex + 1));

  return (
    <div className="mx-auto mt-12 max-w-6xl">
      <div className="-mx-2 overflow-hidden">
        <div
          className="demo-track flex transition-transform duration-500 ease-out motion-reduce:transition-none"
          style={{
            transform: `translateX(calc(-${page} * (100% / var(--demo-visible, 1))))`,
          }}
        >
          {slides.map((s) => (
            <div key={s.id} className="w-full shrink-0 px-2 sm:w-1/2 lg:w-1/3">
              <article className="flex h-full flex-col overflow-hidden rounded-3xl border border-[#e7e7e7] bg-white">
                <div className="bg-[#f7f7f5] px-4 pt-4">{s.art}</div>
                <div className="flex-1 p-5 text-center">
                  <p className="font-mono text-xs text-[#59635d]">{s.id}</p>
                  <h3 className="mt-2 font-display text-xl font-normal tracking-tight text-[#171528]">
                    {s.title}
                  </h3>
                  <p className="mt-1 text-sm text-[#59635d]">{s.caption}</p>
                </div>
              </article>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-6 flex items-center justify-center gap-4">
        <button
          type="button"
          aria-label="Previous demo steps"
          onClick={() => go(page - 1)}
          className={`flex h-10 w-10 items-center justify-center rounded-full border border-[#e7e7e7] bg-white text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`}
        >
          <ChevronLeft size={18} strokeWidth={1.5} />
        </button>
        <div className="flex items-center gap-2">
          {Array.from({ length: maxIndex + 1 }, (_, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Go to steps ${i + 1} to ${Math.min(i + visible, slides.length)}`}
              aria-current={i === page ? "true" : undefined}
              onClick={() => setActive(i)}
              className={`h-2 rounded-full transition-all duration-300 ${focusRing} ${
                i === page ? "w-8 bg-[#171528]" : "w-2 bg-[#d9d9d9] hover:bg-[#171528]/40"
              }`}
            />
          ))}
        </div>
        <button
          type="button"
          aria-label="Next demo steps"
          onClick={() => go(page + 1)}
          className={`flex h-10 w-10 items-center justify-center rounded-full border border-[#e7e7e7] bg-white text-[#171528] transition-colors hover:bg-[#f7f7f5] ${focusRing}`}
        >
          <ChevronRight size={18} strokeWidth={1.5} />
        </button>
        <span className="font-mono text-xs text-[#59635d] tabular-nums">
          {page + 1}–{Math.min(page + visible, slides.length)} / {slides.length}
        </span>
      </div>
    </div>
  );
}
