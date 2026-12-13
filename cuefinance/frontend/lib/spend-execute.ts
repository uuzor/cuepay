// Build unsigned spend/batch transactions for ceremonies from LIVE chain
// state (plan §2.5: signers/quorum/datum always decoded from chain, never
// from the registry/DB copy). Parts come from the tested
// cuefinance-off-chain builders; this module handles provider reads,
// period-state advancement for payroll-template wallets, validity windows,
// and native/plutus branch selection.

"use client";

import {
  TxBuilder,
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
  plutusWalletScript,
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
  threshold: number;
  configMembers: string[];
  summary: string;
}

const SETTINGS_TOKEN = "73657474696e6773";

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
export async function buildSpendTx(
  entry: RegistryEntry,
  payouts: Payout[],
  payer: TxWallet,
  provider: ChainProvider,
): Promise<SpendBuild> {
  if (payouts.length === 0) throw new Error("no payouts");
  const walletUtxo = await fetchWalletUtxo(provider, entry);
  const settingsRef = {
    policyId: entry.settingsPolicyId,
    tokenName: SETTINGS_TOKEN,
    address: entry.settingsAddress,
  };
  const settingsUtxo = await findSettingsUtxo(provider, settingsRef);
  if (!settingsUtxo) throw new Error("settings UTxO not found on chain");
  const config = decodeTeamSettingsUtxo(settingsUtxo).config;

  const now = await chainNowMs(provider);
  const bucket = periodBucket(now, WEEK_MS);
  let validFrom = now;
  let validUntil = Math.min(now + 300_000, bucket.end - 1_000);
  if (validUntil <= validFrom) {
    validFrom = bucket.end;
    validUntil = bucket.end + 300_000;
  }

  const totalLovelace = lovelaceOfPayouts(payouts);
  let parts: PartEntry[];

  if (entry.governance === "native" && entry.walletDeployment) {
    const datum = decodeWalletDatum(walletUtxo);
    if (!datum) throw new Error("wallet datum not decodable");
    let spenderScripts: Parameters<typeof spendTeamWalletParts>[0]["spenderScripts"] = [];
    let datumNext = datum;
    if (entry.template === "payroll") {
      const policy = payrollWalletPolicy(entry.walletDeployment, {
        recipients: entry.members.map((m) => m.address),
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
      signers: config.members,
      spenderScripts,
      validFrom,
      validUntil,
    };
    parts =
      payouts.length === 1
        ? spendTeamWalletParts({ ...base, payout: payouts[0]! })
        : batchTeamWalletParts({ ...base, payouts });
  } else if (entry.governance === "plutus" && entry.plutusWalletDeployment) {
    const first = payouts[0]!;
    const rest = payouts.slice(1);
    parts = [
      ...walletSpendParts({
        script: plutusWalletScript(entry.plutusWalletDeployment),
        walletUtxo,
        settingsUtxo,
        datum: { spenders: [], depositors: [] },
        payoutAddress: first.address,
        payoutAmount: first.amount,
        changeAmount: remainingAssets(walletUtxo, payouts),
        signers: config.members,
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
  const destCount = payouts.length;
  return {
    unsignedTx: built.tx,
    walletRef: `${walletUtxo.input.txHash}#${walletUtxo.input.outputIndex}`,
    threshold: config.threshold,
    configMembers: config.members,
    summary: `Spend ${totalLovelace} lovelace to ${destCount} destination${destCount === 1 ? "" : "s"} from “${entry.workspaceName}” (${entry.walletAddress.slice(0, 18)}…) — quorum ${config.threshold}-of-${config.members.length} required on-chain.`,
  };
}
