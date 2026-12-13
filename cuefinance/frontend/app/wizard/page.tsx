"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";

import { Minus, Plus } from "lucide-react";

import {
  keyHashOfAddress,
  memberErrors,
  useWizard,
  type MemberRole,
  type WizardMember,
} from "@/components/wizard/wizard-context";
import { WizardNav, WizardShell } from "@/components/wizard/wizard-shell";

const roles: { value: MemberRole; label: string }[] = [
  { value: "admin", label: "Admin" },
  { value: "finance-manager", label: "Finance manager" },
  { value: "approver", label: "Approver" },
];

let counter = 0;
const newMember = (): WizardMember => ({
  id: `m${++counter}-${Date.now()}`,
  label: "",
  address: "",
  role: "approver",
});

const inputCls =
  "w-full min-w-0 rounded-lg border border-[#e7e7e7] bg-white px-3 py-2.5 text-sm text-[#171528] placeholder:text-[#59635d] transition-colors focus:border-[#171528]";
const labelCls = "mb-1.5 block text-xs font-medium text-[#59635d]";

export default function WizardStep1() {
  const router = useRouter();
  const { state, setState, setMembers } = useWizard();
  const errors = useMemo(() => memberErrors(state.members), [state.members]);
  const valid =
    state.workspaceName.trim().length > 0 &&
    Object.keys(errors).length === 0 &&
    state.members.length >= 1;

  const update = (id: string, patch: Partial<WizardMember>) =>
    setMembers(state.members.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  return (
    <WizardShell
      step={1}
      title="Who can move money?"
      subtitle="Members sign with their wallets. Keyhash is identity."
      footer={
        <WizardNav
          continueLabel="Continue"
          continueDisabled={!valid}
          onContinue={() => router.push("/wizard/governance")}
        />
      }
    >
      <div className="space-y-5">
        <div>
          <label htmlFor="ws-name" className={labelCls}>Workspace name</label>
          <input
            id="ws-name"
            value={state.workspaceName}
            onChange={(e) => setState({ workspaceName: e.target.value })}
            placeholder="Fieldwork Studio"
            className={inputCls}
          />
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className={labelCls + " mb-0"}>Members</span>
            <span className="text-xs text-[#59635d]">{state.members.length} member{state.members.length === 1 ? "" : "s"}</span>
          </div>
          <div className="space-y-3">
            {state.members.map((m) => {
              const hash = keyHashOfAddress(m.address);
              const err = errors[m.id];
              const labelErr = errors[`${m.id}-label`];
              return (
                <div key={m.id} className="rounded-2xl border border-[#e7e7e7] bg-[#fafaf8] p-4">
                  <div className="grid grid-cols-[1fr_160px] gap-2">
                    <input
                      value={m.label}
                      onChange={(e) => update(m.id, { label: e.target.value })}
                      placeholder="Name"
                      aria-label="Member name"
                      className={inputCls}
                    />
                    <select
                      value={m.role}
                      onChange={(e) => update(m.id, { role: e.target.value as MemberRole })}
                      aria-label="Member role"
                      className={inputCls}
                    >
                      {roles.map((r) => (
                        <option key={r.value} value={r.value}>{r.label}</option>
                      ))}
                    </select>
                  </div>
                  <input
                    value={m.address}
                    onChange={(e) => update(m.id, { address: e.target.value })}
                    placeholder="addr_test1… wallet address"
                    aria-label="Member wallet address"
                    className={inputCls + " mt-2 font-mono text-xs"}
                  />
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <p className={`text-xs ${err ? "text-[#dc2626]" : "text-[#59635d]"}`}>
                      {err ?? (hash ? <span className="font-mono">key {hash.slice(0, 10)}…{hash.slice(-6)}</span> : labelErr ?? "")}
                    </p>
                    {state.members.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setMembers(state.members.filter((x) => x.id !== m.id))}
                        className="text-xs font-medium text-[#59635d] transition-colors hover:text-[#dc2626] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setMembers([...state.members, newMember()])}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[#d9d9d9] py-2.5 text-sm font-medium text-[#171528] transition-colors hover:bg-[#f7f7f5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
          >
            <Plus size={16} strokeWidth={1.5} /> Add member
          </button>
        </div>

        <div className="rounded-2xl bg-[#f7f7f5] p-4">
          <div className="flex items-center justify-between">
            <div>
              <p className={labelCls + " mb-0"}>Quorum threshold</p>
              <p className="mt-1 text-xs leading-relaxed text-[#59635d]">
                {state.threshold === 1
                  ? "Any single member can move funds. Only for small trusted teams."
                  : `${state.threshold} signatures required for every spend.`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Decrease threshold"
                disabled={state.threshold <= 1}
                onClick={() => setState({ threshold: Math.max(1, state.threshold - 1) })}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#e7e7e7] bg-white text-[#171528] transition-colors hover:bg-[#f7f7f5] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
              >
                <Minus size={16} strokeWidth={1.5} />
              </button>
              <span className="w-14 text-center text-2xl font-medium tabular-nums text-[#171528]">
                {state.threshold}
                <span className="text-base text-[#59635d]">/{state.members.length}</span>
              </span>
              <button
                type="button"
                aria-label="Increase threshold"
                disabled={state.threshold >= state.members.length}
                onClick={() => setState({ threshold: Math.min(state.members.length, state.threshold + 1) })}
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#e7e7e7] bg-white text-[#171528] transition-colors hover:bg-[#f7f7f5] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528]"
              >
                <Plus size={16} strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </div>
      </div>
    </WizardShell>
  );
}
