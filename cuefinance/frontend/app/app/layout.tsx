"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { WalletConnect } from "@/components/wallet-connect";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";

const NAV = [
  { href: "/app", label: "Overview" },
  { href: "/wallets", label: "Smart wallets" },
  { href: "/app/requests", label: "Payment requests" },
  { href: "/app/approvals", label: "Approvals" },
  { href: "/app/payroll", label: "Payroll" },
  { href: "/app/invoices", label: "Invoices" },
  { href: "/app/clients", label: "Clients" },
  { href: "/app/team", label: "Team" },
  { href: "/app/settings", label: "Settings" },
];

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const entries = useRegistry();
  const { team, selectTeam } = useSelectedTeam(entries);

  return (
    <div className="min-h-screen bg-[#f4f6f1] text-[#163300]">
      <div className="mx-auto flex max-w-7xl gap-6 px-4 py-6 sm:px-6">
        <aside className="hidden w-60 shrink-0 md:block">
          <div className="sticky top-6 space-y-4">
            <div className="rounded-2xl border border-[#e4e7e2] bg-white p-4">
              <p className="text-xs font-medium tracking-[0.18em] text-[#737871] uppercase">
                Workspace
              </p>
              {entries.length > 0 ? (
                <select
                  className="mt-2 w-full rounded-lg border border-[#d8ddd4] bg-white px-2 py-2 text-sm font-medium"
                  value={team?.walletHash ?? ""}
                  onChange={(e) => selectTeam(e.target.value)}
                  aria-label="Select team"
                >
                  {entries.map((e) => (
                    <option key={e.walletHash} value={e.walletHash}>
                      {e.workspaceName}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="mt-2 text-sm text-[#737871]">No team yet</p>
              )}
              {team && (
                <p className="mt-2 font-mono text-[11px] text-[#737871]">
                  {team.threshold}-of-{team.members.length} · {team.governance}
                </p>
              )}
            </div>
            <nav className="rounded-2xl border border-[#e4e7e2] bg-white p-2">
              {NAV.map((item) => {
                const active =
                  item.href === "/app"
                    ? pathname === "/app"
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`block rounded-xl px-3 py-2 text-sm font-medium ${
                      active
                        ? "bg-[#163300] text-white"
                        : "text-[#3c4a33] hover:bg-[#f0f3ec]"
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
            <div className="rounded-2xl border border-[#e4e7e2] bg-white p-4 text-sm">
              <p className="font-medium">Protected by quorum</p>
              <p className="mt-1 text-xs text-[#737871]">
                Funds move only when the on-chain signer set signs. The
                workspace (database) coordinates — contracts decide.
              </p>
            </div>
          </div>
        </aside>
        <div className="min-w-0 flex-1">
          <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-mono text-[11px] font-medium tracking-[0.22em] text-[#737871] uppercase">
                Cuefinance workspace
              </p>
              <h1 className="mt-1 font-serif text-3xl font-medium">
                {team?.workspaceName ?? "Team money"}
              </h1>
            </div>
            <WalletConnect />
          </header>
          {children}
        </div>
      </div>
    </div>
  );
}
