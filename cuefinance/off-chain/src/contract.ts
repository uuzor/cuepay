import {
  IFetcher,
  ISubmitter,
  UTxO,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Shared blueprint + Settings-reference utilities for the cuefinance
// validators (approval_policy, invoice_escrow, team_admin). Framework-
// agnostic (no Node imports): safe in browser and backend. The on-chain
// blueprint is bundled in at build time from ../blueprint/plutus.json
// (see scripts/bundle-blueprint.mjs), so the library always knows its
// validators — consumers never supply them. Degrades gracefully (null
// blueprint) before the on-chain component has been built.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named; the index signatures tolerate the
 * many other fields a real plutus.json carries (preamble, redeemer, datum, …).
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

// Aiken prefixes validator titles with their module name, e.g.
// "approval_policy.approval_policy.withdraw". We match on the
// "<validator>.<purpose>" suffix so the lookup is independent of the module.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * Where contracts read the chain and send transactions. Every Mesh provider
 * (BlockfrostProvider, YaciProvider, ...) is both. Give a MeshWallet the same
 * provider object: its UTxO reads are cached for 10 s, and a submit clears
 * that cache.
 */
export type ChainProvider = IFetcher & ISubmitter;

/**
 * A Settings instance reference: the settings NFT (policy id + hex token
 * name) and the address of the UTxO holding it. See `settingsRefFor` in
 * ./settings.ts (protocol) and ./team-settings.ts (per-team).
 */
export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/** The UTxO holding the settings NFT, or undefined if it isn't on chain. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}
