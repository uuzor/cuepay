// Settings/governance execution builders (propose/apply, permission
// updates, closes). Every signer set and config is derived from the LIVE
// decoded settings UTxO (plan §2.5); DB mirrors are never consulted for
// quorum. Governance axes are independent: wallet admin (native |
// team_admin) × settings admin (native genesis | settings_admin).

"use client";

import {
  TxBuilder,
  output,
  resolveScriptHash,
  type PlutusScript,
  type TxWallet,
} from "@meshsdk/core";
import type { SettingsDatum } from "@contracts-library/meshjs";
import type { BrowserWallet } from "@meshsdk/wallet";
import {
  applyPlutusSettingsParts,
  applyTeamConfigParts,
  closePlutusSettingsParts,
  closePlutusWalletParts,
  closeTeamSettingsParts,
  closeTeamWalletParts,
  decodeSettings,
  decodeTeamSettingsUtxo,
  findSettingsUtxo,
  payrollWalletPolicy,
  proposePlutusSettingsParts,
  proposeTeamConfigParts,
  updatePlutusWalletParts,
  updateTeamWalletParts,
  type WalletConfig,
} from "cuefinance-off-chain";

import type { RegistryEntry } from "./deployments-store";
import { decodeWalletDatum } from "./onchain-reads";
import { protocolSettingsRef } from "./escrow-execute";
import { chooseSigners, chainNowMs, fetchWalletUtxo } from "./spend-execute";
import { resolveClientNetwork, type ChainProvider } from "./wizard-execute";

const SETTINGS_TOKEN = "73657474696e6773";

export interface LiveSettings {
  utxo: import("@meshsdk/core").UTxO;
  config: WalletConfig;
  pending: WalletConfig | null;
  nextApply: number | null;
  datum: SettingsDatum;
}

export function settingsRefOf(entry: RegistryEntry) {
  return {
    policyId: entry.settingsPolicyId,
    tokenName: SETTINGS_TOKEN,
    address: entry.settingsAddress,
  };
}

export async function fetchLiveSettings(
  entry: RegistryEntry,
  provider: ChainProvider,
): Promise<LiveSettings> {
  const utxo = await findSettingsUtxo(provider, settingsRefOf(entry));
  if (!utxo) throw new Error("settings UTxO not found on chain");
  const dec = decodeTeamSettingsUtxo(utxo);
  return {
    utxo,
    config: dec.config,
    pending: dec.pending,
    nextApply: dec.datum.nextApply ?? null,
    datum: dec.datum,
  };
}

/** Protocol pause state from the protocol Settings UTxO (null when unconfigured/unreadable). */
export async function fetchProtocolPause(provider: ChainProvider): Promise<boolean | null> {
  const ref = protocolSettingsRef();
  if (!ref) return null;
  try {
    const utxo = await findSettingsUtxo(provider, ref);
    if (!utxo?.output.plutusData) return null;
    return decodeSettings(utxo.output.plutusData).state.paused;
  } catch {
    return null;
  }
}

async function buildUnsigned(
  parts: Parameters<TxBuilder["build"]>[0],
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<string> {
  const network = await resolveClientNetwork(provider);
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(parts, { payer: payer as unknown as TxWallet });
  return built.tx;
}

async function payerKeyHash(payer: BrowserWallet): Promise<string | undefined> {
  const { deserializeAddress } = await import("@meshsdk/core");
  const addr = await payer.getChangeAddress();
  return deserializeAddress(addr).pubKeyHash;
}

export interface SettingsBuild {
  unsignedTx: string;
  requiredKeyHashes: string[];
  threshold: number;
  validUntil: number;
  summary: string;
  targetRef: string;
  targetRefKind: "settings" | "wallet";
  recipients?: string[];
  /** Member profiles for the pending config (membership-sync fallback). */
  proposedMembers?: { label: string; address: string; keyHash: string; role: string }[];
  applyAfter?: number;
}

const settingsRefOfUtxo = (u: import("@meshsdk/core").UTxO) =>
  `${u.input.txHash}#${u.input.outputIndex}`;

export async function buildProposeCeremony(
  entry: RegistryEntry,
  newConfig: WalletConfig,
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<SettingsBuild> {
  const live = await fetchLiveSettings(entry, provider);
  const now = await chainNowMs(provider);
  // Bricked-config validation: distinct members, reachable threshold,
  // and enough members to ever satisfy deployment close thresholds.
  for (const kh of newConfig.members) {
    if (!/^[0-9a-f]{56}$/i.test(kh)) throw new Error(`invalid proposed member key hash: ${kh.slice(0, 16)}…`);
  }
  const distinct = new Set(newConfig.members);
  if (distinct.size !== newConfig.members.length || newConfig.members.length === 0) {
    throw new Error("proposed member set must be non-empty with distinct key hashes");
  }
  if (newConfig.threshold < 1 || newConfig.threshold > newConfig.members.length) {
    throw new Error("proposed threshold must be between 1 and the member count");
  }
  const closeParams = [
    entry.plutusWalletDeployment?.closeThreshold,
    entry.plutusSettingsDeployment?.closeThreshold,
  ].filter((n): n is number => typeof n === "number");
  const minMembersForClose = closeParams.length > 0 ? Math.max(...closeParams) : 0;
  if (newConfig.members.length < minMembersForClose) {
    throw new Error(
      `proposed member count ${newConfig.members.length} can never satisfy close_threshold ${minMembersForClose} — governance would brick`,
    );
  }
  const payerKH = await payerKeyHash(payer);
  const chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");

  let parts: Parameters<TxBuilder["build"]>[0];
  let summary: string;
  let applyAfter: number | undefined;
  if (entry.plutusSettingsDeployment) {
    const prop = proposePlutusSettingsParts({
      deployment: entry.plutusSettingsDeployment,
      settingsUtxo: live.utxo,
      datum: live.datum,
      config: live.config,
      newConfig,
      validFrom: now,
      signers: chosen,
      ttlMs: 3_600_000,
    });
    parts = prop.parts;
    applyAfter = prop.applyAfter;
    summary = `Propose governance change (${live.config.threshold}-of-${live.config.members.length} live config → ${newConfig.threshold}-of-${newConfig.members.length}) on “${entry.workspaceName}”. Applies after the on-chain delay; nothing changes until Apply signs.`;
  } else if (entry.settingsDeployment) {
    const sorted = (ws: string[]) => [...ws].sort().join(",");
    const mirror =
      sorted(newConfig.members) === sorted(live.config.members) &&
      newConfig.threshold === live.config.threshold;
    if (!mirror) {
      throw new Error(
        "native-governed settings propose is mirror-preserving only (member changes are impossible in place) — use member rotation instead",
      );
    }
    const prop = proposeTeamConfigParts({
      deployment: entry.settingsDeployment,
      settingsUtxo: live.utxo,
      datum: live.datum,
      currentConfig: live.config,
      newConfig,
      validFrom: now,
      signers: chosen,
      ttlMs: 3_600_000,
    });
    parts = prop.parts;
    applyAfter = prop.applyAfter;
    summary = `Propose mirror-sync of governance on “${entry.workspaceName}” (native genesis quorum; membership unchanged).`;
  } else {
    throw new Error("entry has no settings deployment record");
  }
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 3_600_000,
    applyAfter,
    summary,
    targetRef: settingsRefOfUtxo(live.utxo),
    targetRefKind: "settings" as const,
  };
}

export async function buildApplyCeremony(
  entry: RegistryEntry,
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<SettingsBuild> {
  const live = await fetchLiveSettings(entry, provider);
  if (!live.pending) throw new Error("no pending governance proposal in the on-chain datum");
  const now = await chainNowMs(provider);
  if (live.nextApply !== null && now < live.nextApply) {
    throw new Error(`apply is locked until ${new Date(live.nextApply).toLocaleString()} (on-chain delay)`);
  }
  const payerKH = await payerKeyHash(payer);
  const chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");
  let parts: Parameters<TxBuilder["build"]>[0];
  if (entry.plutusSettingsDeployment) {
    parts = applyPlutusSettingsParts({
      deployment: entry.plutusSettingsDeployment,
      settingsUtxo: live.utxo,
      datum: live.datum,
      config: live.config,
      validFrom: now,
      signers: chosen,
    });
  } else if (entry.settingsDeployment) {
    parts = applyTeamConfigParts({
      deployment: entry.settingsDeployment,
      settingsUtxo: live.utxo,
      datum: live.datum,
      validFrom: now,
      signers: chosen,
    });
  } else {
    throw new Error("entry has no settings deployment record");
  }
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 24 * 3600_000,
    proposedMembers: live.pending.members.map((kh) => {
      const m = entry.members.find((x) => x.keyHash?.toLowerCase() === kh.toLowerCase());
      return {
        label: m?.label ?? `Member ${kh.slice(0, 8)}`,
        address: m?.address ?? "",
        keyHash: kh,
        role: m?.role ?? "approver",
      };
    }),
    summary: `Apply pending governance (${live.pending.threshold}-of-${live.pending.members.length}) on “${entry.workspaceName}”.`,
    targetRef: settingsRefOfUtxo(live.utxo),
    targetRefKind: "settings" as const,
  };
}

/**
 * Swap the payroll allowlist spender instance (UpdatePermissions).
 * Native payroll wallets only: Plutus wallets carry no delegated
 * spenders today (templatePoliciesApplied=false at mint).
 */
export async function buildUpdateAllowlistCeremony(
  entry: RegistryEntry,
  newRecipients: string[],
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<SettingsBuild> {
  if (entry.governance !== "native" || !entry.walletDeployment) {
    throw new Error("allowlist updates are available for native payroll wallets only");
  }
  const walletUtxo = await fetchWalletUtxo(provider, entry);
  const datum = decodeWalletDatum(walletUtxo);
  if (!datum) throw new Error("wallet datum not decodable");
  const live = await fetchLiveSettings(entry, provider);
  const payerKH = await payerKeyHash(payer);
  const chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");

  const policyInput = {
    weeklyMaxLovelace: 100_000_000n,
    feeCapLovelace: 5_000_000n,
  };
  // Dedupe + validate recipients (key-credential addresses only).
  const { deserializeAddress } = await import("@meshsdk/core");
  const deduped = [...new Set(newRecipients.map((a) => a.trim()).filter(Boolean))];
  if (deduped.length === 0) throw new Error("allowlist needs at least one recipient");
  for (const a of deduped) {
    let kh: string | undefined;
    try {
      kh = deserializeAddress(a).pubKeyHash;
    } catch {
      kh = undefined;
    }
    if (!kh || !/^[0-9a-f]{56}$/i.test(kh)) {
      throw new Error(`allowlist recipient is not a key wallet address: ${a.slice(0, 20)}…`);
    }
  }
  const oldRecipients = entry.allowlistRecipients ?? entry.members.map((m) => m.address);
  const oldPolicy = payrollWalletPolicy(entry.walletDeployment, {
    ...policyInput,
    recipients: oldRecipients,
  });
  const newPolicy = payrollWalletPolicy(entry.walletDeployment, {
    ...policyInput,
    recipients: deduped,
  });
  // Identify the allowlist script by hash-diff (robust to construction order):
  // it is the script present in one policy but not the other.
  const hashOf = (sc: PlutusScript) => resolveScriptHash(sc.code, sc.version);
  const newHashes = new Set(newPolicy.scripts.map(hashOf));
  const oldHashes = new Set(oldPolicy.scripts.map(hashOf));
  const oldAllow = oldPolicy.scripts.find((sc) => !newHashes.has(hashOf(sc)));
  const newAllow = newPolicy.scripts.find((sc) => !oldHashes.has(hashOf(sc)));
  if (!oldAllow || !newAllow) {
    throw new Error("cannot identify the allowlist spender to swap (recipient set unchanged?)");
  }
  const oldHash = hashOf(oldAllow);
  const newHash = hashOf(newAllow);
  if (!datum.spenders.some((s2) => s2.scriptHash === oldHash)) {
    throw new Error("current allowlist spender not found in the on-chain datum");
  }
  const added = deduped.filter((a) => !oldRecipients.includes(a));
  const removed = oldRecipients.filter((a) => !deduped.includes(a));
  const newDatum = {
    ...datum,
    spenders: datum.spenders.map((s) =>
      s.scriptHash === oldHash ? { scriptHash: newHash, data: s.data } : s,
    ),
  };
  const parts = updateTeamWalletParts({
    deployment: entry.walletDeployment,
    walletUtxo,
    newDatum,
    signers: chosen,
    registerScripts: [newAllow],
    deregisterScripts: [oldAllow],
  });
  const now = await chainNowMs(provider);
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 24 * 3600_000,
    summary: [
      `Update payroll allowlist on “${entry.workspaceName}” (swap spender instance; period state preserved).`,
      ...added.map((a) => `+ add ${a}`),
      ...removed.map((a) => `- remove ${a}`),
    ].join("\n"),
    recipients: deduped,
    targetRef: settingsRefOfUtxo(walletUtxo),
    targetRefKind: "wallet" as const,
  };
}

/** Close quorum reachability from deployment params vs live member count. */
export function closeReachability(
  entry: RegistryEntry,
  liveMembers: number,
): { walletClosable: boolean; settingsClosable: boolean; walletCloseThreshold: number | null; settingsCloseThreshold: number | null } {
  const walletCloseThreshold =
    entry.governance === "plutus"
      ? (entry.plutusWalletDeployment?.closeThreshold ?? null)
      : null;
  const settingsCloseThreshold = entry.plutusSettingsDeployment
    ? entry.plutusSettingsDeployment.closeThreshold
    : null;
  return {
    walletClosable:
      walletCloseThreshold === null || walletCloseThreshold <= liveMembers,
    settingsClosable:
      settingsCloseThreshold === null || settingsCloseThreshold <= liveMembers,
    walletCloseThreshold,
    settingsCloseThreshold,
  };
}

function remainingValueExcluding(utxo: import("@meshsdk/core").UTxO, burnedUnit: string) {
  return Object.fromEntries(
    utxo.output.amount
      .filter((a) => a.unit !== burnedUnit)
      .map((a) => [a.unit, BigInt(a.quantity)]),
  ) as Record<string, bigint>;
}

export async function buildCloseWalletCeremony(
  entry: RegistryEntry,
  payer: BrowserWallet,
  provider: ChainProvider,
  proceedsAddress?: string,
): Promise<SettingsBuild> {
  const walletUtxo = await fetchWalletUtxo(provider, entry);
  const live = await fetchLiveSettings(entry, provider);
  const payerKH = await payerKeyHash(payer);
  const now = await chainNowMs(provider);

  let parts: Parameters<TxBuilder["build"]>[0];
  let chosen: string[];
  let kindNote: string;
  if (!proceedsAddress?.trim()) {
    throw new Error("a proceeds destination address is required to close a wallet");
  }
  if (entry.governance === "native" && entry.walletDeployment) {
    chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");
    parts = [
      ...closeTeamWalletParts({
        deployment: entry.walletDeployment,
        walletUtxo,
        signers: chosen,
      }),
      output({
        address: proceedsAddress.trim(),
        value: remainingValueExcluding(walletUtxo, entry.walletHash + entry.walletTokenName),
      }),
    ] as Parameters<TxBuilder["build"]>[0];
    kindNote = `native quorum close; full remaining value to ${proceedsAddress.trim().slice(0, 18)}…`;
  } else if (entry.governance === "plutus" && entry.plutusWalletDeployment) {
    const closeThreshold = entry.plutusWalletDeployment.closeThreshold;
    chosen = chooseSigners(live.config.members, closeThreshold, payerKH, "fee payer");
    parts = [
      ...closePlutusWalletParts({
        deployment: entry.plutusWalletDeployment,
        config: live.config,
        settingsUtxo: live.utxo,
        signers: chosen,
        walletUtxo,
      }),
      output({
        address: proceedsAddress!.trim(),
        value: remainingValueExcluding(walletUtxo, entry.walletHash + entry.walletTokenName),
      }),
    ] as Parameters<TxBuilder["build"]>[0];
    kindNote = `plutus close_threshold ${closeThreshold} (deployment param)`;
  } else {
    throw new Error("entry has no wallet deployment record");
  }
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 24 * 3600_000,
    summary: `CLOSE wallet “${entry.workspaceName}” (${entry.walletAddress.slice(0, 18)}…) — burns the wallet NFT; ${kindNote}. This is irreversible.`,
    targetRef: settingsRefOfUtxo(walletUtxo),
    targetRefKind: "wallet" as const,
  };
}

export async function buildCloseSettingsCeremony(
  entry: RegistryEntry,
  payer: BrowserWallet,
  provider: ChainProvider,
  proceedsAddress?: string,
): Promise<SettingsBuild> {
  // Closing settings first would strand a plutus wallet (team_admin reads
  // its config from this UTxO) — require the wallet UTxO to be gone.
  try {
    await fetchWalletUtxo(provider, entry);
    throw new Error("wallet still exists on-chain — close the wallet first, then settings");
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("close the wallet first")) throw e;
    // Only a genuine not-found means the wallet is gone; provider/indexer
    // failures must not bypass the gate.
    if (!msg.includes("not found")) throw e;
  }
  const live = await fetchLiveSettings(entry, provider);
  const payerKH = await payerKeyHash(payer);
  const now = await chainNowMs(provider);
  let parts: Parameters<TxBuilder["build"]>[0];
  let chosen: string[];
  if (entry.plutusSettingsDeployment) {
    const closeThreshold = entry.plutusSettingsDeployment.closeThreshold;
    chosen = chooseSigners(live.config.members, closeThreshold, payerKH, "fee payer");
    parts = closePlutusSettingsParts({
      deployment: entry.plutusSettingsDeployment,
      settingsUtxo: live.utxo,
      config: live.config,
      signers: chosen,
    });
  } else if (entry.settingsDeployment) {
    chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");
    parts = closeTeamSettingsParts({
      deployment: entry.settingsDeployment,
      settingsUtxo: live.utxo,
      signers: chosen,
    });
  } else {
    throw new Error("entry has no settings deployment record");
  }
  if (proceedsAddress?.trim()) {
    const lov = live.utxo.output.amount
      .filter((a) => a.unit === "lovelace")
      .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
    parts = [
      ...(parts as unknown[]),
      output({ address: proceedsAddress.trim(), value: { lovelace: lov } }),
    ] as Parameters<TxBuilder["build"]>[0];
  }
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 24 * 3600_000,
    summary: `CLOSE team settings for “${entry.workspaceName}” — burns the settings NFT; close wallets first. Irreversible.`,
    targetRef: settingsRefOfUtxo(live.utxo),
    targetRefKind: "settings" as const,
  };
}
