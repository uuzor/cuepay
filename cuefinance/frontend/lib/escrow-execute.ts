// Invoice escrow execution (lock / claim / refund) against the
// invoice_escrow validator. Contract semantics enforced here at build
// time (plan §2.5): claim needs a finite validity upper bound <= expiry
// and any one claimant signature; refund needs lower bound > expiry;
// BOTH are blocked while the protocol is paused (pause read from the
// protocol Settings UTxO reference input inside the validator).
// The protocol settings deployment ref comes from public env vars
// (NEXT_PUBLIC_PROTOCOL_SETTINGS_*); escrow UI disables itself when unset.

"use client";

import {
  TxBuilder,
  deserializeDatum,
  validity,
  type TxWallet,
} from "@meshsdk/core";
import { BrowserWallet } from "@meshsdk/wallet";
import {
  claimInvoiceEscrowParts,
  escrowLockValue,
  findSettingsUtxo,
  invoiceEscrowAddress,
  invoiceEscrowDatum,
  invoiceEscrowLockOutput,
  invoiceEscrowScript,
  invoiceIdHash,
  refundInvoiceEscrowParts,
  type SettingsRef,
} from "cuefinance-off-chain";

import type { RegistryEntry } from "./deployments-store";
import type { PublicInvoiceMirror, StoredInvoice } from "./invoices-store";
import { chainNowMs } from "./spend-execute";
import {
  resolveClientNetwork,
  submitSigned,
  waitForTxOnChain,
  type ChainProvider,
} from "./wizard-execute";

const SETTINGS_TOKEN = "73657474696e6773"; // hex "settings"

export function protocolSettingsRef(): SettingsRef | null {
  const policyId = process.env.NEXT_PUBLIC_PROTOCOL_SETTINGS_POLICY;
  const address = process.env.NEXT_PUBLIC_PROTOCOL_SETTINGS_ADDRESS;
  if (!policyId || !address) return null;
  return { policyId, tokenName: SETTINGS_TOKEN, address };
}

type PlutusJson = { fields?: { bytes?: string }[] };

async function buildSignSubmit(
  parts: Parameters<TxBuilder["build"]>[0],
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<string> {
  const network = await resolveClientNetwork(provider);
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(parts, { payer: payer as unknown as TxWallet });
  const signed = await payer.signTx(built.tx, false);
  const txHash = await submitSigned(provider, signed);
  await waitForTxOnChain(provider, txHash);
  return txHash;
}

/** Locate the live escrow UTxO for an invoice by datum invoice-id hash. */
export async function findEscrowUtxo(
  provider: ChainProvider,
  invoiceId: string,
): Promise<{ utxo: import("@meshsdk/core").UTxO; expiry: number } | null> {
  const ref = protocolSettingsRef();
  if (!ref) return null;
  const script = invoiceEscrowScript(ref);
  const address = invoiceEscrowAddress(script, 0);
  const expectHash = await invoiceIdHash(invoiceId);
  const outs = await provider.fetchAddressUTxOs(address).catch(() => []);
  for (const u of outs) {
    if (!u.output.plutusData) continue;
    try {
      const json = deserializeDatum<PlutusJson>(u.output.plutusData);
      if (json.fields?.[0]?.bytes === expectHash) {
        const expiry = Number((json.fields?.[7] as { int?: bigint | number } | undefined)?.int ?? 0);
        return { utxo: u, expiry };
      }
    } catch {
      // not an escrow datum we recognise — keep scanning
    }
  }
  return null;
}

export interface PreparedLock {
  parts: Parameters<TxBuilder["build"]>[0];
  terms: {
    releaseAddress: string;
    claimants: string[];
    expiry: number;
    amountLovelace: string;
    payerAddress: string;
    scriptAddress: string;
  };
}

/** Build (do not sign) the escrow lock tx from the public mirror terms. */
export async function prepareLock(
  mirror: PublicInvoiceMirror,
  payerAddress: string,
): Promise<PreparedLock> {
  const ref = protocolSettingsRef();
  if (!ref) throw new Error("protocol settings not configured (NEXT_PUBLIC_PROTOCOL_SETTINGS_*)");
  const amount = BigInt(mirror.escrowParams.amountLovelace || "0");
  if (amount <= 0n) throw new Error("escrow path needs a single lovelace amount — use the deposit path");
  if (!mirror.escrowParams.releaseAddress) {
    throw new Error("invoice mirror has no release address — escrow path unavailable");
  }
  const datum = await invoiceEscrowDatum({
    invoiceId: mirror.invoiceId,
    // Member EOA fixed at issue (never the wallet script address — a plain
    // output there would be unspendable and brick the funds).
    releaseAddress: mirror.escrowParams.releaseAddress,
    assetPolicyId: mirror.escrowParams.assetPolicyId,
    assetName: mirror.escrowParams.assetName,
    amount,
    claimants: mirror.escrowParams.claimants,
    payerAddress,
    expiry: mirror.escrowParams.expiry,
  });
  const script = invoiceEscrowScript(ref);
  const value = Object.fromEntries(
    escrowLockValue(
      mirror.escrowParams.assetPolicyId,
      mirror.escrowParams.assetName,
      amount,
      2_000_000n,
    ).map((a) => [a.unit, BigInt(a.quantity)]),
  ) as Record<string, bigint>;
  return {
    parts: [invoiceEscrowLockOutput({ script, datum, value })],
    terms: {
      releaseAddress: mirror.escrowParams.releaseAddress,
      claimants: mirror.escrowParams.claimants,
      expiry: mirror.escrowParams.expiry,
      amountLovelace: amount.toString(),
      payerAddress,
      scriptAddress: invoiceEscrowAddress(script, 0),
    },
  };
}

export async function submitPreparedLock(
  prepared: PreparedLock,
  payer: BrowserWallet,
  provider: ChainProvider,
): Promise<string> {
  return buildSignSubmit(prepared.parts, payer, provider);
}

function lovelaceAmountOf(invoice: StoredInvoice): bigint {
  return invoice.amount
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);
}

/** Claim escrow to the team wallet address (member claimant signs). */
export async function claimEscrow(input: {
  entry: RegistryEntry;
  invoice: StoredInvoice;
  provider: ChainProvider;
  claimant: BrowserWallet;
  claimantKeyHash: string;
}): Promise<string> {
  const ref = protocolSettingsRef();
  if (!ref) throw new Error("protocol settings not configured");
  const expiry = input.invoice.escrow?.expiry ?? 0;
  if (!expiry) throw new Error("invoice has no escrow expiry recorded");
  const found = await findEscrowUtxo(input.provider, input.invoice.id);
  if (!found) throw new Error("no live escrow UTxO found for this invoice on-chain");
  const now = await chainNowMs(input.provider);
  if (now > expiry - 1_000) throw new Error("escrow already expired — claimant path closed (refund only)");
  const settingsUtxo = await findSettingsUtxo(input.provider, ref);
  if (!settingsUtxo) throw new Error("protocol settings UTxO not found on chain");
  const script = invoiceEscrowScript(ref);
  const releaseAddress = input.invoice.escrow?.releaseAddress;
  if (!releaseAddress) throw new Error("invoice has no escrow release address recorded");
  if (releaseAddress === input.entry.walletAddress) {
    throw new Error("release address is the wallet script address — refusing (would brick funds)");
  }
  const parts = [
    ...claimInvoiceEscrowParts({
      script,
      escrowUtxo: found.utxo,
      settingsUtxo,
      releaseAddress,
      assetPolicyId: "",
      assetName: "",
      amount: lovelaceAmountOf(input.invoice),
      signerKeyHash: input.claimantKeyHash,
    }),
    validity({ from: now, until: Math.min(expiry - 1_000, now + 300_000) }),
  ];
  return buildSignSubmit(parts, input.claimant, input.provider);
}

/** Refund escrow to the pinned payer after expiry. */
export async function refundEscrow(input: {
  invoiceId: string;
  expiry: number;
  amountLovelace: bigint;
  payerAddress: string;
  payerKeyHash?: string;
  payer: BrowserWallet;
  provider: ChainProvider;
}): Promise<string> {
  const ref = protocolSettingsRef();
  if (!ref) throw new Error("protocol settings not configured");
  const found = await findEscrowUtxo(input.provider, input.invoiceId);
  if (!found) throw new Error("no live escrow UTxO found for this invoice on-chain");
  const now = await chainNowMs(input.provider);
  if (now <= input.expiry) throw new Error("escrow has not expired yet — refund locked until expiry");
  const settingsUtxo = await findSettingsUtxo(input.provider, ref);
  if (!settingsUtxo) throw new Error("protocol settings UTxO not found on chain");
  const script = invoiceEscrowScript(ref);
  const parts = [
    ...refundInvoiceEscrowParts({
      script,
      escrowUtxo: found.utxo,
      settingsUtxo,
      payerAddress: input.payerAddress,
      assetPolicyId: "",
      assetName: "",
      amount: input.amountLovelace,
      signerKeyHash: input.payerKeyHash,
    }),
    validity({
      from: input.expiry + 1,
      until: Math.max(input.expiry + 300_000, now + 300_000),
    }),
  ];
  return buildSignSubmit(parts, input.payer, input.provider);
}
