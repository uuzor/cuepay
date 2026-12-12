import {
  applyParts,
  closeParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  type SettingsDatum,
  type SettingsParams,
  type WalletConfig,
  walletConfigToData,
} from "@contracts-library/meshjs";
import {
  deserializeDatum,
  resolveScriptHash,
  type PartEntry,
  type PlutusScript,
  type UTxO,
} from "@meshsdk/core";

import type { SettingsRef } from "./contract.js";
import {
  adminFromSerialized,
  assertConfigMirrorsAdmin,
  assertQuorum,
  nativeAdminAuthorizationParts,
  nativeAdminCredential,
  serializeNativeAdmin,
  type NativeAdmin,
  type SerializedNativeAdmin,
} from "./native-admin.js";

// A team's Settings instance, governed by the native M-of-N admin (Phase 0).
// Its `current` is the WalletConfig every smart wallet of the team reads at
// Spend time; its propose/apply auths are the native admin credential, so
// no key controls the spend floor. The config must mirror the native admin
// exactly (assertConfigMirrorsAdmin) — membership changes are migrations,
// not Settings rotations. This is the *untyped* Settings variant: the typed
// variant only accepts single-field values, and WalletConfig has two fields.
//
// Like ./native-admin.js, framework-agnostic (no Node-only imports).

/** Persisted deployment of one team's Settings instance. */
export interface TeamSettingsDeployment {
  seedUtxo: { txHash: string; outputIndex: number };
  admin: SerializedNativeAdmin;
  applyDelay: number;
}

/** The NativeAdmin of a deployment (rebuilt + hash-verified from storage). */
export function teamAdminOf(deployment: TeamSettingsDeployment): NativeAdmin {
  return adminFromSerialized(deployment.admin);
}

/** The WalletConfig this instance must hold: the native admin, mirrored. */
export function teamWalletConfig(deployment: TeamSettingsDeployment): WalletConfig {
  const admin = teamAdminOf(deployment);
  return { members: admin.members, threshold: admin.threshold };
}

/** Library Settings parameters: propose/apply authorized by the native quorum. */
export function teamSettingsParams(
  deployment: TeamSettingsDeployment,
): SettingsParams {
  const credential = nativeAdminCredential(teamAdminOf(deployment));
  return {
    seedUtxo: {
      txHash: deployment.seedUtxo.txHash,
      outputIndex: deployment.seedUtxo.outputIndex,
    },
    proposeAuth: credential,
    applyAuth: credential,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** The parameterized (untyped) Settings script for this deployment. */
export function teamSettingsScript(
  deployment: TeamSettingsDeployment,
): PlutusScript {
  return settingsScript(teamSettingsParams(deployment));
}

/** The Settings NFT + address wallets bind to, for a deployment. */
export function teamSettingsRefFor(
  deployment: TeamSettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = teamSettingsScript(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

export interface TeamSettingsInput {
  deployment: TeamSettingsDeployment;
  /** Member key hashes signing this action (must meet the quorum). */
  signers: string[];
}

/**
 * Launch transaction parts for the Settings instance holding the mirrored
 * WalletConfig, authorized by the native quorum via manual-authorizer
 * wiring. The native credential must already be registered (its own prior
 * tx — see `registerNativeAdminParts`); a withdraw-0 in the launch tx
 * against an unregistered credential is refused phase-1 by the ledger.
 */
export function launchTeamSettingsParts(
  input: TeamSettingsInput & {
    seedUtxo: UTxO;
    networkId?: 0 | 1;
  },
): PartEntry[] {
  const { deployment, signers } = input;
  const admin = teamAdminOf(deployment);
  assertQuorum(admin, signers);
  const credential = nativeAdminCredential(admin);
  const datum: SettingsDatum = {
    current: walletConfigToData(teamWalletConfig(deployment)),
    next: null,
    nextApply: null,
  };
  return [
    ...launchParts({
      script: teamSettingsScript(deployment),
      seedUtxo: input.seedUtxo,
      datum,
      applyAuth: credential,
      authorizer: { manual: true },
      networkId: input.networkId ?? 0,
      // The WalletConfig datum exceeds the library's 1.5 ADA default minimum.
      minUtxoLovelace: 2_500_000n,
    }),
    ...nativeAdminAuthorizationParts(admin, signers),
  ];
}

/**
 * Propose a WalletConfig change. Both the current and the proposed config
 * must mirror the native admin — under P0 there is therefore no legitimate
 * rotation to propose, and this builder refuses one (membership change =
 * migration ceremony). It exists so the propose path is quorum-wired and
 * guarded; a future Plutus-admin phase can relax the mirror assert.
 */
export function proposeTeamConfigParts(
  input: TeamSettingsInput & {
    settingsUtxo: UTxO;
    datum: SettingsDatum;
    currentConfig: WalletConfig;
    newConfig: WalletConfig;
    validFrom: number;
    ttlMs?: number;
  },
): { parts: PartEntry[]; applyAfter: number } {
  const { deployment, signers } = input;
  const admin = teamAdminOf(deployment);
  assertQuorum(admin, signers);
  assertConfigMirrorsAdmin(input.currentConfig, admin);
  assertConfigMirrorsAdmin(input.newConfig, admin);
  const credential = nativeAdminCredential(admin);
  const timing = {
    validFrom: input.validFrom,
    applyDelay: deployment.applyDelay,
    ttlMs: input.ttlMs ?? 180_000,
  };
  const parts = [
    ...proposeParts({
      ...timing,
      script: teamSettingsScript(deployment),
      settingsUtxo: input.settingsUtxo,
      datum: input.datum,
      newValue: walletConfigToData(input.newConfig),
      proposeAuth: credential,
      authorizer: { manual: true },
    }),
    ...nativeAdminAuthorizationParts(admin, signers),
  ];
  return { parts, applyAfter: proposalTiming(timing).nextApply };
}

/** Apply a pending WalletConfig proposal, authorized by the native quorum. */
export function applyTeamConfigParts(
  input: TeamSettingsInput & {
    settingsUtxo: UTxO;
    datum: SettingsDatum;
    validFrom: number;
  },
): PartEntry[] {
  const { deployment, signers } = input;
  const admin = teamAdminOf(deployment);
  assertQuorum(admin, signers);
  return [
    ...applyParts({
      script: teamSettingsScript(deployment),
      settingsUtxo: input.settingsUtxo,
      datum: input.datum,
      validFrom: input.validFrom,
      applyAuth: nativeAdminCredential(admin),
      authorizer: { manual: true },
    }),
    ...nativeAdminAuthorizationParts(admin, signers),
  ];
}

// ------------------------------------------------------------- decoding

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function bytesOf(value: PlutusJson | undefined): string {
  if (typeof value?.bytes === "string") return value.bytes;
  throw new Error("WalletConfig member is not a byte string");
}

/** `Option`: Constr 0 [x] is Some(x), Constr 1 [] is None. */
function optionValue(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

function decodeWalletConfig(value: PlutusJson | undefined): WalletConfig {
  if (constrIndex(value) !== 0) {
    throw new Error("Settings value is not a WalletConfig record");
  }
  const [membersJson, thresholdJson] = value?.fields ?? [];
  const members = (membersJson?.list ?? membersJson?.fields ?? []).map(bytesOf);
  if (thresholdJson?.int === undefined) {
    throw new Error("WalletConfig threshold is not an integer");
  }
  return { members, threshold: Number(thresholdJson.int) };
}

/**
 * Decode a Team Settings UTxO datum (inline CBOR): the current WalletConfig,
 * any pending config, and the SettingsDatum rebuilt canonically (the form
 * propose/apply parts consume; re-encoding matches the library encoder).
 */
export function decodeTeamSettingsDatum(cbor: string): {
  config: WalletConfig;
  pending: WalletConfig | null;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PlutusJson>(cbor);
  const [current, next, nextApplyJson] = json.fields ?? [];
  const config = decodeWalletConfig(current);
  const pendingRaw = optionValue(next);
  const pending = pendingRaw ? decodeWalletConfig(pendingRaw) : null;
  const nextApplyRaw = optionValue(nextApplyJson);
  const nextApply =
    nextApplyRaw?.int !== undefined ? Number(nextApplyRaw.int) : null;
  return {
    config,
    pending,
    datum: {
      current: walletConfigToData(config),
      next: pending ? walletConfigToData(pending) : null,
      nextApply,
    },
  };
}

/** Decode the inline datum of a fetched Team Settings UTxO. */
export function decodeTeamSettingsUtxo(utxo: UTxO) {
  if (utxo.output.plutusData === undefined) {
    throw new Error("Team Settings UTxO has no inline datum");
  }
  return decodeTeamSettingsDatum(utxo.output.plutusData);
}

/**
 * Close a Team Settings instance (burn its NFT), authorized by the native
 * quorum. Used at the end of a member-rotation migration to retire the old
 * generation — after its wallets have been migrated/closed.
 */
export function closeTeamSettingsParts(
  input: TeamSettingsInput & { settingsUtxo: UTxO },
): PartEntry[] {
  const { deployment, signers } = input;
  const admin = teamAdminOf(deployment);
  assertQuorum(admin, signers);
  return [
    ...closeParts({
      script: teamSettingsScript(deployment),
      settingsUtxo: input.settingsUtxo,
      applyAuth: nativeAdminCredential(admin),
      authorizer: { manual: true },
    }),
    ...nativeAdminAuthorizationParts(admin, signers),
  ];
}

/** Build the deployment record to persist once a launch tx is submitted. */
export function teamSettingsDeployment(
  seedUtxo: { txHash: string; outputIndex: number },
  admin: NativeAdmin,
  applyDelay = 0,
): TeamSettingsDeployment {
  return {
    seedUtxo,
    admin: serializeNativeAdmin(admin),
    applyDelay,
  };
}
