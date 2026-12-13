"use client";

import { deserializeAddress } from "@meshsdk/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type MemberRole = "admin" | "finance-manager" | "approver";
export type Governance = "native" | "plutus";
export type WalletTemplate = "treasury" | "operating" | "payroll" | "custom";

export interface WizardMember {
  id: string;
  label: string;
  address: string;
  role: MemberRole;
}

export interface WizardState {
  workspaceName: string;
  members: WizardMember[];
  threshold: number;
  governance: Governance;
  template: WalletTemplate;
  created: boolean;
  /** Chain deployments derived during Step 3 (JSON-serializable records). */
  deployments: Record<string, unknown>;
  /** Confirmed tx hash per chain-step id, in execution order. */
  stepTxHashes: Record<string, string>;
}

const STORAGE_KEY = "cuefinance-wallet-wizard-v1";

const emptyState: WizardState = {
  workspaceName: "",
  members: [
    { id: "m1", label: "", address: "", role: "admin" },
    { id: "m2", label: "", address: "", role: "finance-manager" },
    { id: "m3", label: "", address: "", role: "approver" },
  ],
  threshold: 2,
  governance: "native",
  template: "payroll",
  created: false,
  deployments: {},
  stepTxHashes: {},
};

/** Derive the payment key hash from a bech32 address (null when invalid). */
export function keyHashOfAddress(address: string): string | null {
  try {
    const h = deserializeAddress(address.trim()).pubKeyHash;
    // Mesh returns "" for script-credential payment parts — treat anything
    // that is not a 56-hex payment key hash as invalid (never a member).
    return h && /^[0-9a-f]{56}$/i.test(h) ? h.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function memberErrors(members: WizardMember[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  for (const m of members) {
    const hash = keyHashOfAddress(m.address);
    if (!m.address.trim()) errors[m.id] = "Wallet address required";
    else if (!hash) errors[m.id] = "Not a valid Cardano address";
    else if (seen.has(hash)) errors[m.id] = "Duplicate member wallet";
    else seen.add(hash);
    if (!m.label.trim()) errors[`${m.id}-label`] = "Name required";
  }
  return errors;
}

interface WizardContextValue {
  state: WizardState;
  setState: (patch: Partial<WizardState>) => void;
  setMembers: (members: WizardMember[]) => void;
  reset: () => void;
  validMembers: WizardMember[];
}

const WizardContext = createContext<WizardContextValue | null>(null);

export function WizardProvider({ children }: { children: ReactNode }) {
  const [state, setFullState] = useState<WizardState>(emptyState);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      if (raw) setFullState({ ...emptyState, ...(JSON.parse(raw) as WizardState) });
    } catch {
      // corrupted storage — start fresh
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // storage unavailable — wizard still works in-memory
    }
  }, [state, hydrated]);

  const setState = useCallback((patch: Partial<WizardState>) => {
    setFullState((s) => {
      // Editing governing inputs after a chain step confirmed invalidates
      // completed deployments (stale records must never be reused).
      const touchesGoverning =
        (patch.members !== undefined && JSON.stringify(patch.members) !== JSON.stringify(s.members)) ||
        (patch.threshold !== undefined && patch.threshold !== s.threshold) ||
        (patch.governance !== undefined && patch.governance !== s.governance) ||
        (patch.template !== undefined && patch.template !== s.template);
      const selfContained =
        patch.deployments !== undefined || patch.stepTxHashes !== undefined;
      if (touchesGoverning && !selfContained) {
        return { ...s, ...patch, deployments: {}, stepTxHashes: {}, created: false };
      }
      return { ...s, ...patch };
    });
  }, []);

  const setMembers = useCallback((members: WizardMember[]) => {
    setFullState((s) => {
      const changed = JSON.stringify(s.members) !== JSON.stringify(members);
      return {
        ...s,
        members,
        threshold: Math.min(Math.max(1, s.threshold), Math.max(1, members.length)),
        ...(changed ? { deployments: {}, stepTxHashes: {}, created: false } : {}),
      };
    });
  }, []);

  const reset = useCallback(() => setFullState(emptyState), []);

  const validMembers = useMemo(
    () =>
      state.members.filter(
        (m) => m.address.trim() && keyHashOfAddress(m.address) !== null,
      ),
    [state.members],
  );

  const value = useMemo(
    () => ({ state, setState, setMembers, reset, validMembers }),
    [state, setState, setMembers, reset, validMembers],
  );

  return <WizardContext.Provider value={value}>{children}</WizardContext.Provider>;
}

export function useWizard(): WizardContextValue {
  const ctx = useContext(WizardContext);
  if (!ctx) throw new Error("useWizard must be used inside <WizardProvider>");
  return ctx;
}
