import type { WalletView } from "@/lib/onchain-reads";

function formatAda(lovelace: bigint): string {
  const ada = lovelace / 1_000_000n;
  const rem = lovelace % 1_000_000n;
  return rem === 0n ? `${ada}` : `${ada}.${rem.toString().padStart(6, "0").replace(/0+$/, "")}`;
}

export function WalletCard({
  view,
  selected,
  onSelect,
}: {
  view: WalletView;
  selected: boolean;
  onSelect: () => void;
}) {
  const { entry } = view;
  const initials = entry.workspaceName
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`w-full rounded-[22px] border p-5 text-left transition ${
        selected
          ? "border-[#171528] bg-white ring-1 ring-[#171528]"
          : "border-[#e7e7e7] bg-white hover:border-[#d9d9d9]"
      }`}
    >
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-[12px] bg-[#171528] text-sm font-bold text-[#06d12b]">
          {initials || "C"}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-[#171528]">{entry.workspaceName}</span>
          <span className="block text-xs text-[#59635d]">
            {entry.template} · {entry.governance === "native" ? "native admin" : "plutus admin"}
          </span>
        </span>
        <span
          className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
            view.found ? "bg-green-50 text-[#16a34a]" : "bg-red-50 text-[#dc2626]"
          }`}
        >
          {view.found ? "Live" : "Not found"}
        </span>
      </div>
      <p className="mt-4 font-serif text-3xl font-medium tabular-nums text-[#171528]">
        {formatAda(view.lovelace)} <span className="text-base font-normal text-[#59635d]">ADA</span>
      </p>
      <p className="mt-1 font-mono text-[11px] break-all text-[#9b9b9b]">
        {entry.walletAddress}
      </p>
      <div className="mt-3 flex items-center justify-between text-xs text-[#59635d]">
        <span>
          {view.config ? `${view.config.threshold}-of-${view.config.members.length} quorum` : `${entry.threshold}-of-${entry.members.length} quorum (configured)`}
        </span>
        <span>{view.spenders.length} spender{view.spenders.length === 1 ? "" : "s"}</span>
      </div>
    </button>
  );
}
