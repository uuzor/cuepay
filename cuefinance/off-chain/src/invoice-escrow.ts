import { addressToData } from "@contracts-library/meshjs";
import {
  applyParamsToScript,
  guard,
  mConStr0,
  mConStr1,
  output,
  referenceInput,
  serializePlutusScript,
  spend,
  type Asset,
  type Data,
  type PartEntry,
  type PlutusScript,
  type UTxO,
} from "@meshsdk/core";

import { bundledBlueprint, findValidator, type SettingsRef } from "./contract.js";
import { sha256Hex } from "./invoices.js";
import { normalizeWalletUtxo } from "./team-wallet.js";

// Phase 2 invoice escrow (receivables with on-chain terms).
//
// Compiled from validators/invoice_escrow.ak (our blueprint), gated by the
// protocol Settings pause flag. A payer locks the invoice amount at the
// escrow address with an inline datum; a claimant member claims before
// expiry to the release address (then deposits into the team wallet), or
// the payer refunds after expiry. This upgrades P1c's deposit+metadata
// settlement with enforced amount/destination/deadline terms.

export interface InvoiceEscrowDatumInput {
  /** Invoice id this escrow settles (hashed into the datum). */
  invoiceId: string;
  /** Bech32 address claim proceeds go to (a team member key address). */
  releaseAddress: string;
  /** "" for lovelace. */
  assetPolicyId: string;
  /** Hex asset name; "" for lovelace. */
  assetName: string;
  amount: bigint;
  /** Member key hashes that may claim before expiry. */
  claimants: string[];
  /** Payer bech32 address for post-expiry refund; omit for anonymous. */
  payerAddress?: string;
  /** POSIX ms deadline. */
  expiry: number;
}

/** The parameterized escrow script for a protocol Settings instance. */
export function invoiceEscrowScript(settings: SettingsRef): PlutusScript {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build the on-chain component first " +
        "(aiken build -> ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  const code = findValidator(bundledBlueprint, "invoice_escrow.spend");
  const applied = applyParamsToScript(
    code,
    [settings.policyId, settings.tokenName],
    "Mesh",
  );
  return { code: applied, version: "V3" };
}

/** The escrow script address for a network. */
export function invoiceEscrowAddress(script: PlutusScript, networkId: 0 | 1 = 0): string {
  return serializePlutusScript(script, undefined, networkId).address;
}

/** SHA-256 hex of an invoice id — the datum's invoice anchor. */
export async function invoiceIdHash(invoiceId: string): Promise<string> {
  return sha256Hex(invoiceId);
}

/** Encode the escrow datum (matches InvoiceEscrowDatum field-for-field). */
export async function invoiceEscrowDatum(
  input: InvoiceEscrowDatumInput,
): Promise<Data> {
  // Mesh 2 Data: byte strings are raw hex strings, lists are JS arrays.
  return mConStr0([
    await invoiceIdHash(input.invoiceId),
    addressToData(input.releaseAddress),
    input.assetPolicyId,
    input.assetName,
    input.amount,
    input.claimants,
    input.payerAddress
      ? mConStr0([addressToData(input.payerAddress)])
      : mConStr1([]),
    input.expiry,
  ]);
}

function assetValue(assetPolicyId: string, assetName: string, amount: bigint) {
  if (assetPolicyId === "" && assetName === "") return { lovelace: amount };
  return { [assetPolicyId + assetName]: amount };
}

/**
 * Lock output: payer builds this alongside their funding inputs. Value
 * must cover `amount` of the escrow asset plus min-UTxO lovelace.
 */
export function invoiceEscrowLockOutput(input: {
  script: PlutusScript;
  datum: Data;
  value: { lovelace?: bigint } & Record<string, bigint>;
  networkId?: 0 | 1;
}): PartEntry {
  return output({
    address: invoiceEscrowAddress(input.script, input.networkId ?? 0),
    value: input.value,
    datum: { type: "inline", data: input.datum },
  });
}

/**
 * Claim parts: spend the escrow to the release address (full amount of
 * the escrow asset). Caller adds the claimant's signature (guard +
 * wallet sign) and payer/fees via TxBuilder payer. Validity upper bound
 * must be <= expiry (builder validity part is the caller's addition —
 * the validator also enforces it from the tx validity range), and within
 * the ledger's validity horizon (far-future bounds are refused by the
 * node) — set `until` near execution time, not at a distant expiry.
 */
export function claimInvoiceEscrowParts(input: {
  script: PlutusScript;
  escrowUtxo: UTxO;
  /** Protocol Settings UTxO (pause gate reference input). */
  settingsUtxo: UTxO;
  releaseAddress: string;
  assetPolicyId: string;
  assetName: string;
  amount: bigint;
  /** Claimant key hash that will sign — added as a required signer guard
   *  so build-time script evaluation sees the signatory. */
  signerKeyHash?: string;
}): PartEntry[] {
  return [
    ...(input.signerKeyHash ? [guard.pubKey({ keyHash: input.signerKeyHash })] : []),
    spend.plutus({
      utxo: normalizeWalletUtxo(input.escrowUtxo),
      script: input.script,
      redeemer: { data: mConStr0([]) },
    }),
    referenceInput({ utxo: normalizeWalletUtxo(input.settingsUtxo) }),
    output({
      address: input.releaseAddress,
      value: assetValue(input.assetPolicyId, input.assetName, input.amount),
    }),
  ];
}

/** Refund parts: spend the escrow back to the payer address (post-expiry). */
export function refundInvoiceEscrowParts(input: {
  script: PlutusScript;
  escrowUtxo: UTxO;
  /** Protocol Settings UTxO (pause gate reference input). */
  settingsUtxo: UTxO;
  payerAddress: string;
  assetPolicyId: string;
  assetName: string;
  amount: bigint;
  /** Payer key hash that will sign (required-signer guard, see claim). */
  signerKeyHash?: string;
}): PartEntry[] {
  return [
    ...(input.signerKeyHash ? [guard.pubKey({ keyHash: input.signerKeyHash })] : []),
    spend.plutus({
      utxo: normalizeWalletUtxo(input.escrowUtxo),
      script: input.script,
      redeemer: { data: mConStr1([]) },
    }),
    referenceInput({ utxo: normalizeWalletUtxo(input.settingsUtxo) }),
    output({
      address: input.payerAddress,
      value: assetValue(input.assetPolicyId, input.assetName, input.amount),
    }),
  ];
}

/** The Asset[] form of an escrow lock (for wallets/tests). */
export function escrowLockValue(
  assetPolicyId: string,
  assetName: string,
  amount: bigint,
  lovelacePad = 0n,
): Asset[] {
  const lovelace = (assetPolicyId === "" ? amount : 0n) + lovelacePad;
  const assets: Asset[] = lovelace > 0n ? [{ unit: "lovelace", quantity: lovelace.toString() }] : [];
  if (assetPolicyId !== "" || assetName !== "") {
    assets.push({ unit: assetPolicyId + assetName, quantity: amount.toString() });
  }
  return assets;
}
