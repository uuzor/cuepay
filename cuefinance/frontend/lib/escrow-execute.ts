// Invoice escrow execution (lock / claim / refund) against the
// invoice_escrow validator. Contract semantics (invoice_escrow.ak):
//  - Claim: any ONE claimant key from the datum signs; finite validity
//    upper <= expiry; full datum amount of the asset to the exact
//    release_address; protocol not paused.
//  - Refund: lower bound > expiry; pinned key payer must sign (funds to
//    pinned address), pinned script payer may be triggered by anyone
//    (funds to the pinned script address); anonymous payer: anyone may
//    trigger to any output — this UI REFUSES anonymous refunds.
//  - Pause blocks BOTH claim and refund.
// The escrow datum is payer-controlled and the script address is
// permissionless, so UTxO discovery matches the FULL datum terms
// (hash, lovelace asset, amount, expiry, release key ∈ claimants)
// against the invoice's expected terms — never just the invoice hash.

"use client";

import {
  TxBuilder,
  deserializeAddress,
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
import { hexToBytes } from "./wallet-auth-cose";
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

type Pj = {
  constructor?: number | bigint;
  fields?: Pj[];
  list?: Pj[];
  map?: { k: Pj; v: Pj }[];
  int?: number | bigint;
  bytes?: string;
};

interface Cred {
  kind: "key" | "script";
  hash: string;
}

function credOf(addr: Pj | undefined): Cred | null {
  const cred = addr?.fields?.[0];
  const hash = cred?.fields?.[0]?.bytes;
  if (!cred || !hash) return null;
  return { kind: Number(cred.constructor ?? 0) === 1 ? "script" : "key", hash: hash.toLowerCase() };
}

export type EscrowPayer =
  | { kind: "none" }
  | { kind: "key"; keyHash: string }
  | { kind: "script"; scriptHash: string; stake: Cred | null };

export interface DecodedEscrowDatum {
  invoiceIdHash: string;
  release: Cred;
  assetPolicy: string;
  assetName: string;
  amount: bigint;
  claimants: string[];
  payer: EscrowPayer;
  expiry: number;
}

export function decodeEscrowDatum(utxo: import("@meshsdk/core").UTxO): DecodedEscrowDatum | null {
  if (!utxo.output.plutusData) return null;
  try {
    const j = deserializeDatum<Pj>(utxo.output.plutusData);
    const f = j.fields ?? [];
    const release = credOf(f[1]);
    if (!release || !f[0]?.bytes) return null;
    const payerField = f[6];
    let payer: EscrowPayer = { kind: "none" };
    if (payerField && Number(payerField.constructor ?? 1) === 0) {
      const addrDatum = payerField.fields?.[0];
      const cred = credOf(addrDatum);
      if (cred) {
        if (cred.kind === "key") {
          payer = { kind: "key", keyHash: cred.hash };
        } else {
          // Stake credential: addrDatum.fields[1] is Option<Credential>.
          const stakeOpt = addrDatum?.fields?.[1];
          let stake: Cred | null = null;
          if (stakeOpt && Number(stakeOpt.constructor ?? 1) === 0) {
            stake = credOf({ fields: [stakeOpt.fields?.[0]] } as Pj);
          }
          payer = { kind: "script", scriptHash: cred.hash, stake };
        }
      }
    }
    return {
      invoiceIdHash: f[0].bytes.toLowerCase(),
      release,
      assetPolicy: f[2]?.bytes ?? "",
      assetName: f[3]?.bytes ?? "",
      amount: BigInt(f[4]?.int ?? 0),
      claimants: (f[5]?.list ?? [])
        .map((c) => c.bytes?.toLowerCase())
        .filter((h): h is string => !!h),
      payer,
      expiry: Number(f[7]?.int ?? 0),
    };
  } catch {
    return null;
  }
}

export interface EscrowExpectation {
  amountLovelace: bigint;
  expiry: number;
  releaseKeyHash: string;
}

/**
 * Scan the escrow script address for a UTxO whose datum fully matches the
 * expected terms (hash + lovelace asset + amount/expiry/release when
 * given + release key ∈ claimants). Returns the decoded datum too.
 */
export async function findEscrowUtxo(
  provider: ChainProvider,
  invoiceId: string,
  expected?: EscrowExpectation,
): Promise<{ utxo: import("@meshsdk/core").UTxO; datum: DecodedEscrowDatum } | null> {
  const ref = protocolSettingsRef();
  if (!ref) return null;
  const script = invoiceEscrowScript(ref);
  const address = invoiceEscrowAddress(script, 0);
  const expectHash = (await invoiceIdHash(invoiceId)).toLowerCase();
  const outs = await provider.fetchAddressUTxOs(address).catch(() => []);
  for (const u of outs) {
    const datum = decodeEscrowDatum(u);
    if (!datum) continue;
    if (datum.invoiceIdHash !== expectHash) continue;
    if (datum.assetPolicy !== "" || datum.assetName !== "") continue;
    if (datum.amount <= 0n) continue;
    if (expected) {
      if (datum.amount !== expected.amountLovelace) continue;
      if (datum.expiry !== expected.expiry) continue;
      if (datum.release.kind !== "key" || datum.release.hash !== expected.releaseKeyHash) continue;
    }
    if (!datum.claimants.includes(datum.release.hash)) continue;
    return { utxo: u, datum };
  }
  return null;
}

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

// ── bech32 encode (for reconstructing a pinned script-payer address) ──
const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i]!;
  }
  return chk;
}
function convertBits(data: Uint8Array, from: number, to: number): number[] {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const b of data) {
    acc = (acc << from) | b;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (bits > 0) out.push((acc << (to - bits)) & maxv);
  return out;
}
function bech32Encode(hrp: string, data: Uint8Array): string {
  const values = convertBits(data, 8, 5);
  const hrpExpanded = [...hrp].map((c) => c.charCodeAt(0) >> 8).concat(0, [...hrp].map((c) => c.charCodeAt(0) & 0xff));
  const polymod = bech32Polymod([...hrpExpanded, ...values, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (polymod >> (5 * (5 - i))) & 31);
  return hrp + "1" + [...values, ...checksum].map((v) => BECH32_CHARSET[v]).join("");
}
/**
 * Reconstruct the full pinned payer address (payment + optional stake)
 * for script-payer refunds. Network is derived from the protocol settings
 * address prefix (chain-derived), not env assumptions.
 */
function reconstructPayerAddress(payer: Extract<EscrowPayer, { kind: "script" }>): string {
  const ref = protocolSettingsRef();
  const mainnet = ref ? !ref.address.startsWith("addr_test") : false;
  const networkId = mainnet ? 1 : 0;
  const stake = payer.stake;
  const typeNibble = stake === null ? 0x7 : stake.kind === "key" ? 0x2 : 0x3;
  const header = (typeNibble << 4) | networkId;
  const bytes = [
    header,
    ...hexToBytes(payer.scriptHash),
    ...(stake ? [...hexToBytes(stake.hash)] : []),
  ];
  return bech32Encode(mainnet ? "addr" : "addr_test", new Uint8Array(bytes));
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

/** Build (do not sign) the escrow lock tx from the public mirror terms, fully validated. */
export async function prepareLock(
  mirror: PublicInvoiceMirror,
  payerAddress: string,
  provider?: ChainProvider,
): Promise<PreparedLock> {
  const ref = protocolSettingsRef();
  if (!ref) throw new Error("protocol settings not configured (NEXT_PUBLIC_PROTOCOL_SETTINGS_*)");
  const amount = BigInt(mirror.escrowParams.amountLovelace || "0");
  if (amount <= 0n) throw new Error("escrow path needs a single lovelace amount — use the deposit path");
  if (mirror.status === "paid" || mirror.status === "void" || mirror.status === "credited") {
    throw new Error(`invoice is ${mirror.status} — escrow lock unavailable`);
  }
  const mirrorLovTotal = mirror.amount
    .filter((a) => a.unit === "lovelace")
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
  if (mirrorLovTotal !== amount) {
    throw new Error("escrow amount does not match the invoice lovelace total — refusing to lock");
  }
  if (mirror.escrowParams.assetPolicyId !== "" || mirror.escrowParams.assetName !== "") {
    throw new Error("escrow mirror asset is not lovelace — refusing to lock");
  }
  const releaseAddress = mirror.escrowParams.releaseAddress;
  if (!releaseAddress) throw new Error("invoice mirror has no release address — escrow path unavailable");
  let releaseKH: string | undefined;
  try {
    releaseKH = deserializeAddress(releaseAddress).pubKeyHash;
  } catch {
    releaseKH = undefined;
  }
  if (!releaseKH || !/^[0-9a-f]{56}$/i.test(releaseKH)) {
    throw new Error("escrow release address must be a key wallet address");
  }
  if (!mirror.escrowParams.claimants.includes(releaseKH)) {
    throw new Error("escrow release key is not among the datum claimants — refusing to lock");
  }
  const script = invoiceEscrowScript(ref);
  const scriptAddress = invoiceEscrowAddress(script, 0);
  if (
    releaseAddress === mirror.walletAddress ||
    releaseAddress === mirror.settingsAddress ||
    releaseAddress === scriptAddress
  ) {
    throw new Error("escrow release address collides with a script address — refusing to lock");
  }
  if (provider) {
    const now = await chainNowMs(provider);
    if (mirror.escrowParams.expiry <= now) throw new Error("escrow expiry is already in the past");
  }
  const datum = await invoiceEscrowDatum({
    invoiceId: mirror.invoiceId,
    // Member EOA fixed at issue (never the wallet script address — a plain
    // output there would be unspendable and brick the funds).
    releaseAddress,
    assetPolicyId: "",
    assetName: "",
    amount,
    claimants: mirror.escrowParams.claimants,
    payerAddress,
    expiry: mirror.escrowParams.expiry,
  });
  const value = Object.fromEntries(
    escrowLockValue("", "", amount, 2_000_000n).map((a) => [a.unit, BigInt(a.quantity)]),
  ) as Record<string, bigint>;
  return {
    parts: [invoiceEscrowLockOutput({ script, datum, value })],
    terms: {
      releaseAddress,
      claimants: mirror.escrowParams.claimants,
      expiry: mirror.escrowParams.expiry,
      amountLovelace: amount.toString(),
      payerAddress,
      scriptAddress,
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

/** Claim escrow to the datum release address (any one claimant member signs). */
export async function claimEscrow(input: {
  entry: RegistryEntry;
  invoice: StoredInvoice;
  provider: ChainProvider;
  claimant: BrowserWallet;
  claimantKeyHash: string;
}): Promise<string> {
  if (input.invoice.status !== "sent" && input.invoice.status !== "partially_paid") {
    throw new Error(`invoice is ${input.invoice.status} — escrow claim only applies to sent/partially-paid invoices`);
  }
  const ref = protocolSettingsRef();
  if (!ref) throw new Error("protocol settings not configured");
  const expiry = input.invoice.escrow?.expiry ?? 0;
  const releaseAddress = input.invoice.escrow?.releaseAddress;
  if (!expiry || !releaseAddress) throw new Error("invoice has no escrow expiry/release recorded");
  if (releaseAddress === input.entry.walletAddress) {
    throw new Error("release address is the wallet script address — refusing (would brick funds)");
  }
  let releaseKH: string | undefined;
  try {
    releaseKH = deserializeAddress(releaseAddress).pubKeyHash;
  } catch {
    releaseKH = undefined;
  }
  if (!releaseKH || !/^[0-9a-f]{56}$/i.test(releaseKH)) {
    throw new Error("escrow release address must be a key wallet address");
  }
  const memberHashes = input.entry.members.map((m) => m.keyHash).filter((h): h is string => !!h);
  if (!memberHashes.includes(input.claimantKeyHash)) {
    throw new Error("claimant wallet is not a team member");
  }
  const amount = lovelaceAmountOf(input.invoice);
  const found = await findEscrowUtxo(input.provider, input.invoice.id, {
    amountLovelace: amount,
    expiry,
    releaseKeyHash: releaseKH,
  });
  if (!found) throw new Error("no live escrow UTxO matching this invoice's datum terms on-chain");
  const now = await chainNowMs(input.provider);
  if (now > expiry - 1_000) throw new Error("escrow already expired — claimant path closed (refund only)");
  if (!found.datum.claimants.includes(input.claimantKeyHash)) {
    throw new Error("claimant signer is not in the escrow datum claimants");
  }
  const settingsUtxo = await findSettingsUtxo(input.provider, ref);
  if (!settingsUtxo) throw new Error("protocol settings UTxO not found on chain");
  const script = invoiceEscrowScript(ref);
  const parts = [
    ...claimInvoiceEscrowParts({
      script,
      escrowUtxo: found.utxo,
      settingsUtxo,
      releaseAddress,
      assetPolicyId: "",
      assetName: "",
      amount,
      signerKeyHash: input.claimantKeyHash,
    }),
    validity({ from: now, until: Math.min(expiry - 1_000, now + 300_000) }),
  ];
  return buildSignSubmit(parts, input.claimant, input.provider);
}

/** Refund escrow per the datum payer branch (key / script / anonymous-refused). */
export async function refundEscrow(input: {
  invoiceId: string;
  expiry: number;
  amountLovelace: bigint;
  releaseKeyHash: string;
  payer: BrowserWallet;
  provider: ChainProvider;
}): Promise<string> {
  const ref = protocolSettingsRef();
  if (!ref) throw new Error("protocol settings not configured");
  const found = await findEscrowUtxo(input.provider, input.invoiceId, {
    amountLovelace: input.amountLovelace,
    expiry: input.expiry,
    releaseKeyHash: input.releaseKeyHash,
  });
  if (!found) throw new Error("no live escrow UTxO matching the invoice datum terms on-chain");
  const datum = found.datum;
  const now = await chainNowMs(input.provider);
  if (now <= input.expiry) throw new Error("escrow has not expired yet — refund locked until expiry");

  const payerAddr = await input.payer.getChangeAddress();
  let payerAddress: string;
  let signerKeyHash: string | undefined;
  if (datum.payer.kind === "none") {
    throw new Error(
      "anonymous-payer escrow: this UI refuses to race the refund — trigger it from your own wallet tooling",
    );
  } else if (datum.payer.kind === "key") {
    let connectedKH: string | undefined;
    try {
      connectedKH = deserializeAddress(payerAddr).pubKeyHash;
    } catch {
      connectedKH = undefined;
    }
    if (!connectedKH || connectedKH.toLowerCase() !== datum.payer.keyHash.toLowerCase()) {
      throw new Error("connected wallet is not the pinned payer for this escrow");
    }
    signerKeyHash = connectedKH;
    payerAddress = payerAddr;
  } else {
    payerAddress = reconstructPayerAddress(datum.payer);
    signerKeyHash = undefined;
  }

  const settingsUtxo = await findSettingsUtxo(input.provider, ref);
  if (!settingsUtxo) throw new Error("protocol settings UTxO not found on chain");
  const script = invoiceEscrowScript(ref);
  const parts = [
    ...refundInvoiceEscrowParts({
      script,
      escrowUtxo: found.utxo,
      settingsUtxo,
      payerAddress,
      assetPolicyId: "",
      assetName: "",
      amount: input.amountLovelace,
      signerKeyHash,
    }),
    validity({
      from: input.expiry + 1,
      until: Math.max(input.expiry + 300_000, now + 300_000),
    }),
  ];
  return buildSignSubmit(parts, input.payer, input.provider);
}
