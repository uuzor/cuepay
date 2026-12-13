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
  settingsRef: string;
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
  const payerKH = await payerKeyHash(payer);
  const chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");

  let parts: Parameters<TxBuilder["build"]>[0];
  let summary: string;
  if (entry.plutusSettingsDeployment) {
    const prop = proposePlutusSettingsParts({
      deployment: entry.plutusSettingsDeployment,
      settingsUtxo: live.utxo,
      datum: live.datum,
      config: live.config,
      newConfig,
      validFrom: now,
      signers: chosen,
      ttlMs: 180_000,
    });
    parts = prop.parts;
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
      ttlMs: 180_000,
    });
    parts = prop.parts;
    summary = `Propose mirror-sync of governance on “${entry.workspaceName}” (native genesis quorum; membership unchanged).`;
  } else {
    throw new Error("entry has no settings deployment record");
  }
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 180_000,
    summary,
    settingsRef: settingsRefOfUtxo(live.utxo),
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
    summary: `Apply pending governance (${live.pending.threshold}-of-${live.pending.members.length}) on “${entry.workspaceName}”.`,
    settingsRef: settingsRefOfUtxo(live.utxo),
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
  const oldPolicy = payrollWalletPolicy(entry.walletDeployment, {
    ...policyInput,
    recipients: entry.members.map((m) => m.address),
  });
  const newPolicy = payrollWalletPolicy(entry.walletDeployment, {
    ...policyInput,
    recipients: newRecipients,
  });
  const oldAllow: PlutusScript | undefined = oldPolicy.scripts[1];
  const newAllow: PlutusScript | undefined = newPolicy.scripts[1];
  if (!oldAllow || !newAllow) throw new Error("payroll policy has no allowlist spender to swap");
  const oldHash = resolveScriptHash(oldAllow.code, oldAllow.version);
  const newHash = resolveScriptHash(newAllow.code, newAllow.version);
  if (!datum.spenders.some((s) => s.scriptHash === oldHash)) {
    throw new Error("current allowlist spender not found in the on-chain datum");
  }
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
    summary: `Update payroll allowlist on “${entry.workspaceName}” to ${newRecipients.length} recipient(s) (swap spender instance; period state preserved).`,
    settingsRef: settingsRefOfUtxo(walletUtxo),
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
  if (entry.governance === "native" && entry.walletDeployment) {
    chosen = chooseSigners(live.config.members, live.config.threshold, payerKH, "fee payer");
    parts = closeTeamWalletParts({
      deployment: entry.walletDeployment,
      walletUtxo,
      signers: chosen,
    });
    kindNote = "native quorum close (proceeds follow the library close output)";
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
      ...(proceedsAddress
        ? [output({ address: proceedsAddress, value: { lovelace: 2_000_000n } })]
        : []),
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
    settingsRef: settingsRefOfUtxo(walletUtxo),
  };
}

export async function buildCloseSettingsCeremony(
  entry: RegistryEntry,
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<SettingsBuild> {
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
  return {
    unsignedTx: await buildUnsigned(parts, payer, provider),
    requiredKeyHashes: chosen,
    threshold: chosen.length,
    validUntil: now + 24 * 3600_000,
    summary: `CLOSE team settings for “${entry.workspaceName}” — burns the settings NFT; close wallets first. Irreversible.`,
    settingsRef: settingsRefOfUtxo(live.utxo),
  };
}
