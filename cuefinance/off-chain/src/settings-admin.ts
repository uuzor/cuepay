import {
  applyParts,
  closeParts,
  launchParts,
  proposalTiming,
  proposeParts,
  registerWithdrawalScript,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  walletConfigToData,
  type Credential,
  type SettingsDatum,
  type SettingsParams,
  type WalletConfig,
} from "@contracts-library/meshjs";
import {
  applyParamsToScript,
  guard,
  resolveScriptHash,
  type PartEntry,
  type PlutusScript,
  type TxInput,
  type UTxO,
} from "@meshsdk/core";

import { bundledBlueprint, findValidator, type SettingsRef } from "./contract.js";
import { assertSigners } from "./team-admin.js";

// P2c completion (branch): Plutus-governed Team Settings.
//
// `settings_admin` (validators/settings_admin.ak) is a withdraw-0 authorizer
// parameterized only by `close_threshold` — the settings policy id is
// derived from its hash at deployment, so parameterizing by it would cycle.
// It reads the live WalletConfig from the settings UTxO in the tx (spent
// input for propose/apply/close, creation output for launch) and demands
// the config threshold (or close_threshold to burn the settings NFT).
// New deployments can therefore be governed live with no genesis lock-in:
// rotate members by propose→apply authorized by the CURRENT quorum itself.

/** The parameterized settings_admin authorizer script. */
export function settingsAdminScript(closeThreshold: number): PlutusScript {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build the on-chain component first " +
        "(aiken build -> ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  if (!Number.isSafeInteger(closeThreshold) || closeThreshold < 1) {
    throw new Error(`closeThreshold must be a positive integer, got ${closeThreshold}`);
  }
  const code = findValidator(bundledBlueprint, "settings_admin.withdraw");
  const applied = applyParamsToScript(code, [closeThreshold], "Mesh");
  return { code: applied, version: "V3" };
}

export function settingsAdminCredential(script: PlutusScript): Credential {
  return { kind: "script", hash: resolveScriptHash(script.code, script.version) };
}

/** Register the settings_admin stake credential (publish cert, own tx). */
export function registerSettingsAdminParts(script: PlutusScript): PartEntry[] {
  return [registerWithdrawalScript(script)];
}

/** Deployment record for a plutus-governed Team Settings instance. */
export interface PlutusSettingsDeployment {
  seedUtxo: { txHash: string; outputIndex: number };
  closeThreshold: number;
  applyDelay: number;
  adminHash: string;
  settingsPolicy: string;
}

function plutusSettingsParams(deployment: PlutusSettingsDeployment): SettingsParams {
  const credential: Credential = { kind: "script", hash: deployment.adminHash };
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: credential,
    applyAuth: credential,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/** Build a deployment (settings policy derived from script params). */
export function plutusSettingsDeployment(input: {
  seedUtxo: TxInput;
  closeThreshold: number;
  applyDelay?: number;
}): PlutusSettingsDeployment {
  const adminScript = settingsAdminScript(input.closeThreshold);
  const adminHash = resolveScriptHash(adminScript.code, adminScript.version);
  const partial = {
    seedUtxo: { txHash: input.seedUtxo.txHash, outputIndex: input.seedUtxo.outputIndex },
    closeThreshold: input.closeThreshold,
    applyDelay: input.applyDelay ?? 0,
    adminHash,
    settingsPolicy: "",
  } satisfies PlutusSettingsDeployment;
  const script = settingsScript(plutusSettingsParams(partial));
  return {
    ...partial,
    settingsPolicy: resolveScriptHash(script.code, script.version),
  };
}

/** The parameterized Settings script for a plutus-governed deployment. */
export function plutusSettingsScript(deployment: PlutusSettingsDeployment): PlutusScript {
  return settingsScript(plutusSettingsParams(deployment));
}

export function plutusSettingsRefFor(
  deployment: PlutusSettingsDeployment,
  networkId: number,
): SettingsRef {
  return {
    policyId: deployment.settingsPolicy,
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(plutusSettingsScript(deployment), networkId),
  };
}

function guards(signers: string[]): PartEntry[] {
  return [...new Set(signers)].map((keyHash) => guard.pubKey({ keyHash }));
}

function adminOf(deployment: PlutusSettingsDeployment) {
  const script = settingsAdminScript(deployment.closeThreshold);
  if (resolveScriptHash(script.code, script.version) !== deployment.adminHash) {
    throw new Error("deployment adminHash does not match its settings_admin parameters");
  }
  return { script, credential: settingsAdminCredential(script) };
}

/**
 * Launch a plutus-governed Team Settings instance declaring `config` as
 * its genesis WalletConfig. Authorized by `config.threshold` of the
 * declared members signing the launch (the authorizer reads the config
 * from the creation output's datum).
 */
export function launchPlutusSettingsParts(input: {
  deployment: PlutusSettingsDeployment;
  seedUtxo: UTxO;
  config: WalletConfig;
  signers: string[];
  networkId?: 0 | 1;
}): PartEntry[] {
  assertSigners(input.config, input.signers, input.config.threshold, "settings launch");
  const { script, credential } = adminOf(input.deployment);
  return [
    ...launchParts({
      script: plutusSettingsScript(input.deployment),
      seedUtxo: input.seedUtxo,
      datum: {
        current: walletConfigToData(input.config),
        next: null,
        nextApply: null,
      },
      applyAuth: credential,
      authorizer: { scriptCbor: script.code },
      networkId: input.networkId ?? 0,
      minUtxoLovelace: 2_500_000n,
    }),
    ...guards(input.signers),
  ];
}

/** Propose a config change, authorized by the CURRENT config quorum. */
export function proposePlutusSettingsParts(input: {
  deployment: PlutusSettingsDeployment;
  settingsUtxo: UTxO;
  datum: SettingsDatum;
  config: WalletConfig;
  newConfig: WalletConfig;
  validFrom: number;
  signers: string[];
  ttlMs?: number;
}): { parts: PartEntry[]; applyAfter: number } {
  assertSigners(input.config, input.signers, input.config.threshold, "settings propose");
  const { script, credential } = adminOf(input.deployment);
  const timing = {
    validFrom: input.validFrom,
    applyDelay: input.deployment.applyDelay,
    ttlMs: input.ttlMs ?? 180_000,
  };
  return {
    parts: [
      ...proposeParts({
        ...timing,
        script: plutusSettingsScript(input.deployment),
        settingsUtxo: input.settingsUtxo,
        datum: input.datum,
        newValue: walletConfigToData(input.newConfig),
        proposeAuth: credential,
        authorizer: { scriptCbor: script.code },
      }),
      ...guards(input.signers),
    ],
    applyAfter: proposalTiming(timing).nextApply,
  };
}

/** Apply a pending proposal, authorized by the current config quorum. */
export function applyPlutusSettingsParts(input: {
  deployment: PlutusSettingsDeployment;
  settingsUtxo: UTxO;
  datum: SettingsDatum;
  config: WalletConfig;
  validFrom: number;
  signers: string[];
}): PartEntry[] {
  assertSigners(input.config, input.signers, input.config.threshold, "settings apply");
  const { script, credential } = adminOf(input.deployment);
  return [
    ...applyParts({
      script: plutusSettingsScript(input.deployment),
      settingsUtxo: input.settingsUtxo,
      datum: input.datum,
      validFrom: input.validFrom,
      applyAuth: credential,
      authorizer: { scriptCbor: script.code },
    }),
    ...guards(input.signers),
  ];
}

/** Close the settings instance (burn NFT) — close_threshold quorum. */
export function closePlutusSettingsParts(input: {
  deployment: PlutusSettingsDeployment;
  settingsUtxo: UTxO;
  config: WalletConfig;
  signers: string[];
}): PartEntry[] {
  assertSigners(
    input.config,
    input.signers,
    input.deployment.closeThreshold,
    "settings close",
  );
  const { script, credential } = adminOf(input.deployment);
  return [
    ...closeParts({
      script: plutusSettingsScript(input.deployment),
      settingsUtxo: input.settingsUtxo,
      applyAuth: credential,
      authorizer: { scriptCbor: script.code },
    }),
    ...guards(input.signers),
  ];
}
