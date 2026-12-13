// Build unsigned spend/batch transactions for ceremonies from LIVE chain
// state (plan §2.5: signers/quorum/datum always decoded from chain, never
// from the registry/DB copy). Parts come from the tested
// cuefinance-off-chain builders; this module handles provider reads,
// period-state advancement for payroll-template wallets, validity windows,
// and native/plutus branch selection.

"use client";

import {
  TxBuilder,
  deserializeAddress,
  output,
  resolveScriptHash,
  type PartEntry,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import { walletSpendParts } from "@contracts-library/meshjs";
import {
  advanceSpendingPeriodState,
  batchTeamWalletParts,
  decodeTeamSettingsUtxo,
  findSettingsUtxo,
  payrollWalletPolicy,
  periodBucket,
  spendTeamWalletParts,
  plutusWalletAddress,
  plutusSettingsRefFor,
  plutusWalletScript,
  teamSettingsRefFor,
  teamWalletAddress,
  WEEK_MS,
} from "cuefinance-off-chain";

import type { RegistryEntry } from "./deployments-store";
import { decodeWalletDatum, periodStateOf } from "./onchain-reads";
import {
  resolveClientNetwork,
  type ChainProvider,
} from "./wizard-execute";

export interface Payout {
  address: string;
  amount: { unit: string; quantity: string }[];
}

export interface SpendBuild {
  unsignedTx: string;
  walletRef: string;
  /** Exact signer subset the tx guards require (fee payer always included). */
  requiredKeyHashes: string[];
  /** Chain-config threshold (for display); quorum met = all requiredKeyHashes signed. */
  threshold: number;
  configMembers: string[];
  validUntil: number;
  summary: string;
}

const SETTINGS_TOKEN = "73657474696e6773";
/** Wizard-minted payroll weekly cap (100 ADA) — mirrored in wizard-execute. */
export const PAYROLL_WEEKLY_CAP_LOVELACE = 100_000_000n;

export async function chainNowMs(provider: ChainProvider): Promise<number> {
  const block = (await provider.get("blocks/latest")) as { time?: number };
  const t = Number(block?.time);
  if (!Number.isFinite(t) || t <= 0) throw new Error("could not read chain time");
  return t * 1000;
}

export async function fetchWalletUtxo(
  provider: ChainProvider,
  entry: RegistryEntry,
): Promise<UTxO> {
  const unit = entry.walletHash + entry.walletTokenName;
  const outs = await provider.fetchAddressUTxOs(entry.walletAddress);
  const found = outs.find((u) =>
    u.output.amount.some((a) => a.unit === unit && a.quantity === "1"),
  );
  if (!found) throw new Error("wallet UTxO not found on chain (NFT missing or indexer lag)");
  return found;
}

function lovelaceOfPayouts(payouts: Payout[]): bigint {
  return payouts.reduce(
    (s, p) =>
      s +
      p.amount
        .filter((a) => a.unit === "lovelace")
        .reduce((x, a) => x + BigInt(a.quantity), 0n),
    0n,
  );
}

function remainingAssets(walletUtxo: UTxO, payouts: Payout[]) {
  const balances = new Map<string, bigint>();
  for (const a of walletUtxo.output.amount) {
    balances.set(a.unit, (balances.get(a.unit) ?? 0n) + BigInt(a.quantity));
  }
  for (const p of payouts) {
    for (const a of p.amount) {
      const have = balances.get(a.unit) ?? 0n;
      const want = BigInt(a.quantity);
      if (want > have) throw new Error(`payout of ${a.quantity} ${a.unit} exceeds wallet balance`);
      balances.set(a.unit, have - want);
    }
  }
  return [...balances.entries()]
    .filter(([, q]) => q > 0n)
    .map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }));
}

/**
 * Build the unsigned spend/batch tx for a native or plutus team wallet.
 * `payer` is the BrowserWallet that will pay fees/collateral (its partial
 * signature is collected first in the ceremony).
 */
/**
 * Exact signer subset the tx guards will require: the first `threshold`
 * config members, always including the payer (who must be a member).
 * Builders turn `signers` into required-signer guards, so the subset —
 * not the full member list — is what the ceremony must collect.
 */
export function chooseSigners(
  members: string[],
  threshold: number,
  payerKeyHash: string | undefined,
  payerLabel = "payer",
): string[] {
  if (!payerKeyHash || !members.includes(payerKeyHash)) {
    throw new Error(`${payerLabel} wallet is not a member in the live on-chain config`);
  }
  if (threshold < 1 || threshold > members.length) {
    throw new Error(`on-chain threshold ${threshold} is unreachable for ${members.length} member(s)`);
  }
  const chosen = members.slice(0, threshold);
  if (!chosen.includes(payerKeyHash)) chosen[chosen.length - 1] = payerKeyHash;
  return chosen;
}

export async function buildSpendTx(
  entry: RegistryEntry,
  payouts: Payout[],
  payer: TxWallet,
  provider: ChainProvider,
): Promise<SpendBuild> {
  if (payouts.length === 0) throw new Error("no payouts");
  // Normalize: aggregate duplicate units per payout; NFT can never be paid out.
  const nftUnit = entry.walletHash + entry.walletTokenName;
  const normPayouts: Payout[] = payouts.map((p) => {
    const m = new Map<string, bigint>();
    for (const a of p.amount) {
      if (a.unit === nftUnit) throw new Error("payout includes the wallet NFT");
      m.set(a.unit, (m.get(a.unit) ?? 0n) + BigInt(a.quantity));
    }
    return {
      address: p.address,
      amount: [...m.entries()].map(([unit, quantity]) => ({
        unit,
        quantity: quantity.toString(),
      })),
    };
  });
  // Registry cross-checks: derived wallet/settings addresses must match the
  // entry exactly, or the entry does not describe the on-chain deployment.
  if (entry.governance === "native" && entry.walletDeployment) {
    const derived = teamWalletAddress(entry.walletDeployment, 0);
    if (derived.address !== entry.walletAddress || derived.walletHash !== entry.walletHash) {
      throw new Error("registry wallet address does not match its deployment — refusing to build");
    }
    if (entry.settingsDeployment) {
      const sref = teamSettingsRefFor(entry.settingsDeployment, 0);
      if (sref.policyId !== entry.settingsPolicyId || sref.address !== entry.settingsAddress) {
        throw new Error("registry settings ref does not match its deployment — refusing to build");
      }
    }
  } else if (entry.governance === "plutus" && entry.plutusWalletDeployment) {
    const derived = plutusWalletAddress(entry.plutusWalletDeployment, 0);
    if (derived.address !== entry.walletAddress || derived.walletHash !== entry.walletHash) {
      throw new Error("registry wallet address does not match its deployment — refusing to build");
    }
    if (entry.plutusSettingsDeployment) {
      const sref = plutusSettingsRefFor(entry.plutusSettingsDeployment, 0);
      if (sref.policyId !== entry.settingsPolicyId || sref.address !== entry.settingsAddress) {
        throw new Error("registry settings ref does not match its deployment — refusing to build");
      }
    }
  }
  const walletUtxo = await fetchWalletUtxo(provider, entry);
  const settingsRef = {
    policyId: entry.settingsPolicyId,
    tokenName: SETTINGS_TOKEN,
    address: entry.settingsAddress,
  };
  const settingsUtxo = await findSettingsUtxo(provider, settingsRef);
  if (!settingsUtxo) throw new Error("settings UTxO not found on chain");
  const config = decodeTeamSettingsUtxo(settingsUtxo).config;

  // Exact signer subset: builders turn `signers` into required-signer
  // guards, so passing all members would demand unanimity. Choose the
  // first `threshold` config members, always including the fee payer
  // (payer must be a config member — they co-sign and count to quorum).
  const payerAddr = await payer.getChangeAddress();
  const payerKH = deserializeAddress(payerAddr).pubKeyHash;
  const chosenSigners = chooseSigners(config.members, config.threshold, payerKH, "fee payer");

  const now = await chainNowMs(provider);
  const bucket = periodBucket(now, WEEK_MS);
  let validFrom = now;
  let validUntil = Math.min(now + 24 * 3600_000, bucket.end - 1_000);
  if (validUntil <= validFrom) {
    validFrom = bucket.end;
    validUntil = bucket.end + 24 * 3600_000;
  }

  const totalLovelace = lovelaceOfPayouts(normPayouts);
  let parts: PartEntry[];

  if (entry.governance === "native" && entry.walletDeployment) {
    const datum = decodeWalletDatum(walletUtxo);
    if (!datum) throw new Error("wallet datum not decodable");
    let spenderScripts: Parameters<typeof spendTeamWalletParts>[0]["spenderScripts"] = [];
    let datumNext = datum;
    if (entry.template === "payroll") {
      const policy = payrollWalletPolicy(entry.walletDeployment, {
        recipients: entry.allowlistRecipients ?? entry.members.map((m) => m.address),
        weeklyMaxLovelace: 100_000_000n,
        feeCapLovelace: 5_000_000n,
      });
      spenderScripts = policy.scripts;
      const datumHashes = new Set(datum.spenders.map((s) => s.scriptHash));
      for (const s of policy.scripts) {
        const h = resolveScriptHash(s.code, s.version);
        if (!datumHashes.has(h)) {
          throw new Error(
            "payroll policy scripts do not match the on-chain datum (registry params drifted)",
          );
        }
      }
      const periodEntry = datum.spenders.find((s) => s.scriptHash === policy.periodScriptHash);
      const st = periodEntry ? periodStateOf(periodEntry.data) : null;
      if (periodEntry && !st) {
        throw new Error("period spender state in wallet datum is undecodable — refusing to build");
      }
      // Preflight (fail before anyone signs): allowlist + weekly cap.
      const recipients = new Set(
        entry.allowlistRecipients ?? entry.members.map((m) => m.address),
      );
      for (const p of normPayouts) {
        if (!recipients.has(p.address)) {
          throw new Error(`payout to ${p.address.slice(0, 18)}… is not in the wallet allowlist`);
        }
      }
      if (st && st.period === periodBucket(validFrom, WEEK_MS).start) {
        if (st.accSpend + totalLovelace > PAYROLL_WEEKLY_CAP_LOVELACE) {
          throw new Error("payout would exceed the weekly period cap");
        }
      }
      const { spendingPeriodStateToData } = await import("@contracts-library/meshjs");
      const next = advanceSpendingPeriodState(
        st ? { period: st.period, accSpend: Number(st.accSpend) } : { period: 0, accSpend: 0 },
        totalLovelace,
        validFrom,
        WEEK_MS,
      );
      datumNext = {
        ...datum,
        spenders: datum.spenders.map((e) =>
          e.scriptHash === policy.periodScriptHash
            ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(next) }
            : e,
        ),
      };
    }
    const base = {
      deployment: entry.walletDeployment,
      walletUtxo,
      settingsUtxo,
      datum: datumNext,
      signers: chosenSigners,
      spenderScripts,
      validFrom,
      validUntil,
    };
    parts =
      normPayouts.length === 1
        ? spendTeamWalletParts({ ...base, payout: normPayouts[0]! })
        : batchTeamWalletParts({ ...base, payouts: normPayouts });
  } else if (entry.governance === "plutus" && entry.plutusWalletDeployment) {
    const datum = decodeWalletDatum(walletUtxo);
    if (!datum) throw new Error("wallet datum not decodable");
    if (datum.spenders.length > 0 || datum.depositors.length > 0) {
      throw new Error("plutus wallet carries delegated spenders/depositors — browser spend for delegated plutus wallets is not supported yet");
    }
    const first = normPayouts[0]!;
    const rest = normPayouts.slice(1);
    parts = [
      ...walletSpendParts({
        script: plutusWalletScript(entry.plutusWalletDeployment),
        walletUtxo,
        settingsUtxo,
        datum,
        payoutAddress: first.address,
        payoutAmount: first.amount,
        changeAmount: remainingAssets(walletUtxo, normPayouts),
        signers: chosenSigners,
        validFrom,
        validUntil,
      }),
      ...rest.map((p) =>
        output({
          address: p.address,
          value: Object.fromEntries(p.amount.map((a) => [a.unit, BigInt(a.quantity)])),
        }),
      ),
    ] as unknown as PartEntry[];
  } else {
    throw new Error(`cannot build spend for governance=${entry.governance} without deployment record`);
  }

  const network = await resolveClientNetwork(provider);
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(parts, { payer: payer as TxWallet });
  const fmtAmt = (p: Payout) =>
    p.amount
      .map((a) => `${a.quantity} ${a.unit === "lovelace" ? "lovelace" : `${a.unit.slice(0, 12)}…`}`)
      .join(", ");
  return {
    unsignedTx: built.tx,
    walletRef: `${walletUtxo.input.txHash}#${walletUtxo.input.outputIndex}`,
    requiredKeyHashes: chosenSigners,
    threshold: chosenSigners.length,
    configMembers: config.members,
    validUntil,
    summary: [
      `Spend from “${entry.workspaceName}” (${entry.walletAddress.slice(0, 18)}…) — on-chain quorum ${config.threshold}-of-${config.members.length}.`,
      ...normPayouts.map((p) => `- ${p.address.slice(0, 22)}… ${fmtAmt(p)}`),
      `Required signers: ${chosenSigners.map((k) => k.slice(0, 8) + "…").join(", ")}`,
    ].join("\n"),
  };
}
