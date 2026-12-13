import {
  assertConfigMirrorsAdmin,
  plutusSettingsRefFor,
  plutusWalletAddress,
  teamSettingsRefFor,
  teamWalletAddress,
  teamWalletConfig,
  walletAdminOf,
  type ApprovalPolicy,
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
  /** Off-chain approval routing policy (workflow; on-chain quorum/tiers still govern execution). */
  approvalPolicy?: ApprovalPolicy;
  status?: "active" | "migrated" | "closed";
  migratedTo?: string;
  /** Whether template spending policies were actually applied at mint (false for plutus today). */
  templatePoliciesApplied?: boolean;
  /** Current payroll allowlist recipients (addresses) after UpdatePermissions swaps; defaults to member addresses. */
  allowlistRecipients?: string[];
}

const HASH56 = /^[0-9a-f]{56}$/i;

/**
 * Runtime shape check for registry entries at trust boundaries
 * (localStorage + Firestore). Rejecting malformed/poisoned entries here
 * keeps unvalidated remote data out of renders and tx construction.
 * Chain-derivation checks (addresses re-derived from deployments) happen
 * in recordFromWizard / onchain reads.
 */
export function isValidRegistryEntry(x: unknown): x is RegistryEntry {
  if (typeof x !== "object" || x === null) return false;
  const e = x as Record<string, unknown>;
  if (typeof e.walletHash !== "string" || !HASH56.test(e.walletHash)) return false;
  if (typeof e.walletAddress !== "string" || !e.walletAddress.startsWith("addr")) return false;
  if (typeof e.walletTokenName !== "string" || !/^[0-9a-f]*$/i.test(e.walletTokenName)) return false;
  if (typeof e.settingsPolicyId !== "string" || !HASH56.test(e.settingsPolicyId)) return false;
  if (typeof e.settingsAddress !== "string" || !e.settingsAddress.startsWith("addr")) return false;
  if (typeof e.workspaceName !== "string" || e.workspaceName.length === 0) return false;
  if (e.governance !== "native" && e.governance !== "plutus") return false;
  if (typeof e.threshold !== "number" || !Number.isInteger(e.threshold) || e.threshold < 1) return false;
  if (typeof e.createdAt !== "number") return false;
  if (!Array.isArray(e.members) || e.members.length === 0) return false;
  const ROLES = new Set(["admin", "finance-manager", "approver", "accountant", "employee"]);
  const seenHashes = new Set<string>();
  for (const m of e.members as unknown[]) {
    if (typeof m !== "object" || m === null) return false;
    const mm = m as Record<string, unknown>;
    if (typeof mm.label !== "string" || typeof mm.address !== "string") return false;
    // Member keyHash must be exactly the hash derived from its address —
    // except members rotated in on-chain without a known address (address
    // "" with a valid key hash; filled in later by the workspace profile).
    let derived: string | null = null;
    if ((mm.address as string).trim() === "") {
      if (typeof mm.keyHash !== "string" || !HASH56.test(mm.keyHash)) return false;
      derived = (mm.keyHash as string).toLowerCase();
    } else {
      derived = keyHashOfAddress(mm.address as string);
      if (!derived || mm.keyHash !== derived) return false;
    }
    if (seenHashes.has(derived)) return false;
    seenHashes.add(derived);
    if (typeof mm.role !== "string" || !ROLES.has(mm.role)) return false;
  }
  if ((e.threshold as number) > (e.members as unknown[]).length) return false;
  const seedOk = (d: unknown): boolean =>
    typeof d === "object" &&
    d !== null &&
    typeof (d as { seedUtxo?: { txHash?: unknown } }).seedUtxo?.txHash === "string" &&
    /^[0-9a-f]{64}$/i.test((d as { seedUtxo: { txHash: string } }).seedUtxo.txHash);
  if (e.governance === "native" && (!seedOk(e.walletDeployment) || !seedOk(e.settingsDeployment))) return false;
  if (
    e.governance === "plutus" &&
    (!seedOk(e.plutusWalletDeployment) || !seedOk(e.plutusSettingsDeployment))
  )
    return false;
  return true;
}

export function loadEntries(): RegistryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter(isValidRegistryEntry) : [];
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
    // Cross-check deployments ↔ wizard intent (MEDIUM-8): the settings
    // config must mirror the wallet admin and match members/threshold,
    // otherwise the recorded entry does not describe what was deployed.
    try {
      assertConfigMirrorsAdmin(
        teamWalletConfig(deployments.settingsDeployment),
        walletAdminOf(wd),
      );
    } catch {
      return null;
    }
    const cfg = teamWalletConfig(deployments.settingsDeployment);
    const entryHashes = members
      .map((m) => m.keyHash)
      .filter((h): h is string => h !== null)
      .sort();
    const cfgHashes = [...cfg.members].sort();
    if (cfg.threshold !== state.threshold || JSON.stringify(entryHashes) !== JSON.stringify(cfgHashes)) {
      return null;
    }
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
      templatePoliciesApplied: state.template === "payroll",
    };
  }
  if (state.governance === "plutus" && deployments.plutusWalletDeployment && deployments.plutusSettingsDeployment) {
    const wd = deployments.plutusWalletDeployment;
    if (wd.settingsPolicy !== deployments.plutusSettingsDeployment.settingsPolicy) return null;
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
      // Plutus mint currently applies no delegated spender policies
      // (quorum only) — recorded honestly for UI labelling.
      templatePoliciesApplied: false,
    };
  }
  return null;
}
