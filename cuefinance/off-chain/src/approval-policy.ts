import {
  credentialToData,
  type Credential,
} from "@contracts-library/meshjs";
import {
  applyParamsToScript,
  mConStr0,
  resolveScriptHash,
  type Data,
  type PlutusScript,
} from "@meshsdk/core";

import { bundledBlueprint, findValidator } from "./contract.js";

// Phase 2 delegated spender: amount-tiered maker–checker approval.
//
// Compiled from validators/approval_policy.ak (our blueprint — unlike the
// library scripts, this one ships in plutus.json). Pinned to one wallet by
// its payment credential + NFT name, like every delegated script. Net
// outflow per asset above a tier bound requires ALL of that tier's key
// hashes among the tx signatories — on top of the wallet M-of-N floor.
// Stateless (datum entry is the canonical marker 0).

export interface ApprovalTierInput {
  /** "" for lovelace. */
  policyId: string;
  /** Hex asset name; "" for lovelace. */
  assetName: string;
  /** Net outflow strictly above this triggers the tier. */
  bound: bigint;
  /** Every key hash must sign when triggered. */
  required: string[];
}

/** A lovelace tier (policy/name empty by convention). */
export function lovelaceTier(bound: bigint, required: string[]): ApprovalTierInput {
  return { policyId: "", assetName: "", bound, required };
}

/** A native-token tier. */
export function tokenTier(
  policyId: string,
  assetNameHex: string,
  bound: bigint,
  required: string[],
): ApprovalTierInput {
  return { policyId, assetName: assetNameHex, bound, required };
}

function validateTiers(tiers: ApprovalTierInput[]): void {
  if (tiers.length === 0) throw new Error("approval policy needs at least one tier");
  const seen = new Set<string>();
  for (const t of tiers) {
    if (t.bound < 0n) throw new Error(`tier bound must be >= 0, got ${t.bound}`);
    if (t.required.length === 0) {
      throw new Error(`tier (${t.policyId}, ${t.assetName}) requires at least one signer`);
    }
    const key = `${t.policyId}:${t.assetName}`;
    if (seen.has(key)) throw new Error(`duplicate tier for asset ${key}`);
    seen.add(key);
  }
}

function tierToData(tier: ApprovalTierInput): Data {
  // Mesh 2 Data: byte strings are raw hex strings, lists are JS arrays.
  return mConStr0([tier.policyId, tier.assetName, tier.bound, tier.required]);
}

/**
 * Build the parameterized approval_policy script for one wallet.
 * Throws early on malformed tiers (mirrors the on-chain publish check).
 */
export function approvalPolicyScript(input: {
  walletHash: string;
  walletTokenName: string;
  tiers: ApprovalTierInput[];
}): PlutusScript {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build the on-chain component first " +
        "(aiken build -> ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  validateTiers(input.tiers);
  const wallet: Credential = { kind: "script", hash: input.walletHash };
  const code = findValidator(bundledBlueprint, "approval_policy.withdraw");
  const applied = applyParamsToScript(
    code,
    [
      credentialToData(wallet),
      input.walletTokenName,
      input.tiers.map(tierToData),
    ],
    "Mesh",
  );
  return { code: applied, version: "V3" };
}

/** The stateless datum entry for this script in a wallet's spenders map. */
export function approvalSpenderEntry(script: PlutusScript) {
  return {
    scriptHash: resolveScriptHash(script.code, script.version),
    data: 0 as Data,
  };
}
