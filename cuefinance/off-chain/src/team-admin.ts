import {
  registerWithdrawalScript,
  smartWalletScript,
  smartWalletScriptAddress,
  walletCloseParts,
  walletMintParts,
  walletUpdatePermissionsParts,
  type Credential,
  type WalletConfig,
  type WalletDatum,
  type WalletParams,
} from "@contracts-library/meshjs";
import {
  applyParamsToScript,
  guard,
  referenceInput,
  resolveScriptHash,
  type PartEntry,
  type PlutusScript,
  type TxInput,
  type UTxO,
} from "@meshsdk/core";

import { bundledBlueprint, findValidator } from "./contract.js";
import { normalizeWalletUtxo } from "./team-wallet.js";

// Phase 2c Plutus team admin (optional upgrade over the native-script admin).
//
// A withdraw-0 authorizer script (validators/team_admin.ak) usable as a
// smart wallet's `admin` credential. It reads the CURRENT WalletConfig from
// the team's Settings reference input on every action, so membership rotates
// live via Settings propose→apply (authorized by the genesis native quorum
// — Settings auths stay native in P2c) with no wallet redeploy, and it can
// demand a stricter quorum (`closeThreshold`) for Close than for
// Mint/UpdatePermissions (the Settings threshold).
//
// Binding without a hash cycle: parameterized by (settingsPolicy,
// settingsTokenName, walletTokenName, closeThreshold) — NOT the wallet
// script hash (that would be circular, since the wallet script embeds this
// admin's hash). Builders therefore give plutus-admin wallets a UNIQUE token
// name derived from their seed (`uniqueWalletTokenName`); classification on
// chain finds the subject wallet by that asset name. Settled scope limits:
// Settings propose/apply stay genesis-native (see spec §2).

export interface TeamAdminInput {
  settingsPolicy: string;
  settingsTokenName: string;
  /** Unique per wallet (see uniqueWalletTokenName). */
  walletTokenName: string;
  /** Signatures required to Close (must be >= settings threshold to matter;
   *  validated against the live config at build and on-chain). */
  closeThreshold: number;
}

/** Per-wallet unique token name from the wallet's seed tx hash (16 bytes). */
export function uniqueWalletTokenName(seedTxHash: string): string {
  if (!/^[0-9a-f]{64}$/.test(seedTxHash)) {
    throw new Error(`seed tx hash must be 64 hex chars, got: ${seedTxHash}`);
  }
  return seedTxHash.slice(0, 32);
}

/** The parameterized team_admin authorizer script for one wallet. */
export function teamAdminScript(input: TeamAdminInput): PlutusScript {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build the on-chain component first " +
        "(aiken build -> ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  if (!Number.isSafeInteger(input.closeThreshold) || input.closeThreshold < 1) {
    throw new Error(`closeThreshold must be a positive integer, got ${input.closeThreshold}`);
  }
  const code = findValidator(bundledBlueprint, "team_admin.withdraw");
  const applied = applyParamsToScript(
    code,
    [
      input.settingsPolicy,
      input.settingsTokenName,
      input.walletTokenName,
      input.closeThreshold,
    ],
    "Mesh",
  );
  return { code: applied, version: "V3" };
}

/** The credential a plutus-admin wallet carries in its `admin` slot. */
export function teamAdminCredential(script: PlutusScript): Credential {
  return { kind: "script", hash: resolveScriptHash(script.code, script.version) };
}

/** Register the team_admin stake credential (publish-handler cert, own tx). */
export function registerTeamAdminParts(script: PlutusScript): PartEntry[] {
  return [registerWithdrawalScript(script)];
}

/** Deployment record for a plutus-admin wallet. Persist after mint. */
export interface PlutusWalletDeployment {
  seedUtxo: { txHash: string; outputIndex: number };
  settingsPolicy: string;
  settingsTokenName: string;
  walletTokenName: string;
  closeThreshold: number;
  adminHash: string;
}

/** Build a deployment (token name unique-derived from seed unless given). */
export function plutusWalletDeployment(input: {
  seedUtxo: TxInput;
  settingsPolicy: string;
  settingsTokenName: string;
  closeThreshold: number;
  walletTokenName?: string;
}): PlutusWalletDeployment {
  const walletTokenName = input.walletTokenName ?? uniqueWalletTokenName(input.seedUtxo.txHash);
  const script = teamAdminScript({
    settingsPolicy: input.settingsPolicy,
    settingsTokenName: input.settingsTokenName,
    walletTokenName,
    closeThreshold: input.closeThreshold,
  });
  return {
    seedUtxo: { txHash: input.seedUtxo.txHash, outputIndex: input.seedUtxo.outputIndex },
    settingsPolicy: input.settingsPolicy,
    settingsTokenName: input.settingsTokenName,
    walletTokenName,
    closeThreshold: input.closeThreshold,
    adminHash: resolveScriptHash(script.code, script.version),
  };
}

/** The smart-wallet script for a plutus-admin deployment. */
export function plutusWalletScript(deployment: PlutusWalletDeployment): PlutusScript {
  const params: WalletParams = {
    seedUtxo: deployment.seedUtxo,
    settingsPolicy: deployment.settingsPolicy,
    settingsTokenName: deployment.settingsTokenName,
    walletTokenName: deployment.walletTokenName,
    admin: { kind: "script", hash: deployment.adminHash },
  };
  return smartWalletScript(params);
}

export function plutusWalletAddress(
  deployment: PlutusWalletDeployment,
  networkId: 0 | 1 = 0,
): { address: string; walletHash: string } {
  const script = plutusWalletScript(deployment);
  return {
    address: smartWalletScriptAddress(script, networkId),
    walletHash: resolveScriptHash(script.code, script.version),
  };
}

export function assertSigners(
  config: WalletConfig,
  signers: string[],
  required: number,
  label: string,
): void {
  const members = new Set(config.members);
  const unique = new Set(signers);
  for (const s of unique) {
    if (!members.has(s)) {
      throw new Error(`${label}: signer ${s} is not in the current team config`);
    }
  }
  if (required > members.size) {
    throw new Error(
      `${label}: required ${required} exceeds config member count ${members.size} — ` +
        `the on-chain members_signed check would always fail`,
    );
  }
  if (unique.size < required) {
    throw new Error(
      `${label}: ${unique.size} distinct member signatures, needs ${required} ` +
        `(config ${config.threshold}-of-${config.members.length})`,
    );
  }
}

export interface PlutusWalletActionInput {
  deployment: PlutusWalletDeployment;
  /** Current live WalletConfig (from the team's Settings instance). */
  config: WalletConfig;
  /** Team Settings UTxO (reference input the authorizer reads). */
  settingsUtxo: UTxO;
  signers: string[];
}

function authorizerParts(
  input: PlutusWalletActionInput,
  required: number,
  label: string,
): { script: PlutusScript; admin: Credential; parts: PartEntry[] } {
  assertSigners(input.config, input.signers, required, label);
  const script = teamAdminScript({
    settingsPolicy: input.deployment.settingsPolicy,
    settingsTokenName: input.deployment.settingsTokenName,
    walletTokenName: input.deployment.walletTokenName,
    closeThreshold: input.deployment.closeThreshold,
  });
  if (resolveScriptHash(script.code, script.version) !== input.deployment.adminHash) {
    throw new Error("deployment adminHash does not match its team_admin parameters");
  }
  return {
    script,
    admin: teamAdminCredential(script),
    parts: [
      referenceInput({ utxo: normalizeWalletUtxo(input.settingsUtxo) }),
      ...[...new Set(input.signers)].map((keyHash) => guard.pubKey({ keyHash })),
    ],
  };
}

/** Mint a plutus-admin wallet (settings-threshold quorum). */
export function mintPlutusWalletParts(
  input: PlutusWalletActionInput & {
    seedUtxo: UTxO;
    datum: WalletDatum;
    registerScripts?: PlutusScript[];
    networkId?: 0 | 1;
  },
): PartEntry[] {
  const { script, admin, parts } = authorizerParts(input, input.config.threshold, "mint");
  return [
    ...walletMintParts({
      script: plutusWalletScript(input.deployment),
      walletTokenName: input.deployment.walletTokenName,
      seedUtxo: input.seedUtxo,
      datum: input.datum,
      admin,
      authorizer: { scriptCbor: script.code },
      registerScripts: input.registerScripts ?? [],
      networkId: input.networkId ?? 0,
    }),
    ...parts,
  ];
}

/** UpdatePermissions on a plutus-admin wallet (settings-threshold quorum). */
export function updatePlutusWalletParts(
  input: PlutusWalletActionInput & {
    walletUtxo: UTxO;
    newDatum: WalletDatum;
    registerScripts?: PlutusScript[];
    deregisterScripts?: PlutusScript[];
    topUpLovelace?: bigint;
  },
): PartEntry[] {
  const { script, admin, parts } = authorizerParts(input, input.config.threshold, "update");
  return [
    ...walletUpdatePermissionsParts({
      script: plutusWalletScript(input.deployment),
      walletUtxo: normalizeWalletUtxo(input.walletUtxo),
      newDatum: input.newDatum,
      admin,
      authorizer: { scriptCbor: script.code },
      registerScripts: input.registerScripts ?? [],
      deregisterScripts: input.deregisterScripts ?? [],
      topUpLovelace: input.topUpLovelace ?? 0n,
    }),
    ...parts,
  ];
}

/** Close a plutus-admin wallet (closeThreshold quorum — stricter). */
export function closePlutusWalletParts(
  input: PlutusWalletActionInput & {
    walletUtxo: UTxO;
    deregisterScripts?: PlutusScript[];
  },
): PartEntry[] {
  const { script, admin, parts } = authorizerParts(
    input,
    input.deployment.closeThreshold,
    "close",
  );
  return [
    ...walletCloseParts({
      script: plutusWalletScript(input.deployment),
      walletTokenName: input.deployment.walletTokenName,
      walletUtxo: normalizeWalletUtxo(input.walletUtxo),
      admin,
      authorizer: { scriptCbor: script.code },
      deregisterScripts: input.deregisterScripts ?? [],
    }),
    ...parts,
  ];
}
