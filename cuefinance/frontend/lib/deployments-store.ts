import {
  plutusSettingsRefFor,
  plutusWalletAddress,
  teamSettingsRefFor,
  teamWalletAddress,
  type PlutusSettingsDeployment,
  type PlutusWalletDeployment,
  type TeamSettingsDeployment,
  type TeamWalletDeployment,
} from "cuefinance-off-chain";

import type { WizardDeployments } from "@/lib/wizard-execute";
import type { WizardState } from "@/components/wizard/wizard-context";
import { keyHashOfAddress } from "@/components/wizard/wizard-context";

// Client-side deployments registry: wizard completions append an entry;
// the Wallets page reads it. Same JSON shape the future backend (B1) will
// persist server-side. localStorage (not sessionStorage) so wallets
// survive browser restarts; contains only public deployment parameters
// (seeds are spent outrefs, script hashes, addresses) — no secrets.

const KEY = "cuefinance-deployments-v1";

export interface RegistryEntry {
  id: string;
  workspaceName: string;
  governance: "native" | "plutus";
  template: string;
  threshold: number;
  members: { label: string; address: string; keyHash: string | null; role: string }[];
  walletAddress: string;
  walletHash: string;
  walletTokenName: string;
  settingsPolicyId: string;
  settingsAddress: string;
  walletDeployment?: TeamWalletDeployment;
  plutusWalletDeployment?: PlutusWalletDeployment;
  settingsDeployment?: TeamSettingsDeployment;
  plutusSettingsDeployment?: PlutusSettingsDeployment;
  createdAt: number;
}

export function loadEntries(): RegistryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RegistryEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveEntries(entries: RegistryEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // storage unavailable — registry is best-effort until backend B1
  }
}

export function appendEntry(entry: RegistryEntry): RegistryEntry[] {
  const entries = loadEntries().filter((e) => e.walletAddress !== entry.walletAddress);
  const next = [...entries, entry];
  saveEntries(next);
  return next;
}

/** Build a registry entry from completed wizard state + deployments. */
export function recordFromWizard(
  state: WizardState,
  deployments: WizardDeployments,
): RegistryEntry | null {
  const members = state.members.map((m) => ({
    label: m.label,
    address: m.address,
    keyHash: keyHashOfAddress(m.address),
    role: m.role,
  }));
  if (state.governance === "native" && deployments.walletDeployment && deployments.settingsDeployment) {
    const wd = deployments.walletDeployment;
    const { address, walletHash } = teamWalletAddress(wd, 0);
    const sref = teamSettingsRefFor(deployments.settingsDeployment, 0);
    return {
      id: wd.seedUtxo.txHash.slice(0, 16),
      workspaceName: state.workspaceName,
      governance: "native",
      template: state.template,
      threshold: state.threshold,
      members,
      walletAddress: address,
      walletHash,
      walletTokenName: wd.walletTokenName,
      settingsPolicyId: sref.policyId,
      settingsAddress: sref.address,
      walletDeployment: wd,
      settingsDeployment: deployments.settingsDeployment,
      createdAt: Date.now(),
    };
  }
  if (state.governance === "plutus" && deployments.plutusWalletDeployment && deployments.plutusSettingsDeployment) {
    const wd = deployments.plutusWalletDeployment;
    const { address, walletHash } = plutusWalletAddress(wd, 0);
    const sref = plutusSettingsRefFor(deployments.plutusSettingsDeployment, 0);
    return {
      id: wd.seedUtxo.txHash.slice(0, 16),
      workspaceName: state.workspaceName,
      governance: "plutus",
      template: state.template,
      threshold: state.threshold,
      members,
      walletAddress: address,
      walletHash,
      walletTokenName: wd.walletTokenName,
      settingsPolicyId: sref.policyId,
      settingsAddress: sref.address,
      plutusWalletDeployment: wd,
      plutusSettingsDeployment: deployments.plutusSettingsDeployment,
      createdAt: Date.now(),
    };
  }
  return null;
}
