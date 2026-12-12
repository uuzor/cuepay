import {
  assetAllowListScript,
  feeCapScript,
  fullRecipientAllowListScript,
  lovelaceSpendingPeriodLimitScript,
  spendingPeriodStateToData,
  type AssetList,
  type SpendingPeriodState,
  type WalletDatum,
} from "@contracts-library/meshjs";
import { resolveScriptHash, type PlutusScript } from "@meshsdk/core";

import {
  approvalPolicyScript,
  approvalSpenderEntry,
  type ApprovalTierInput,
} from "./approval-policy.js";
import { teamWalletAddress, type TeamWalletDeployment } from "./team-wallet.js";

// Default delegated-spender policy recipes for team sub-wallets (P1).
// Scripts are pinned to one wallet (credential + token name), registered at
// mint, invoked on every spend, and their datum entries live in the wallet
// datum's `spenders` map. Changing a recipe later = one admin
// UpdatePermissions swapping script instances (Phase 0 quorum tx).

/** One week in POSIX ms — the default payroll period. */
export const WEEK_MS = 604_800_000;

export interface PayrollPolicyInput {
  /** Full bech32 recipient addresses allowed to receive payouts (employees,
   *  plus the payer/coordinator change address — allowlists scan ALL outputs).
   *  Omit to skip the allowlist spender (inline tx-size budget). */
  recipients?: string[];
  /** Native-token asset classes allowed to move (ADA is always governed by
   *  the lovelace limits; the asset list constrains token classes only).
   *  Omit/empty to skip the asset spender — each inline spender script adds
   *  tx bytes, and a pure-lovelace payroll wallet does not need it. */
  assets?: AssetList;
  /** Max cumulative lovelace outflow per period (fees paid from the wallet
   *  UTxO count; fees paid by a separate payer input do not). */
  weeklyMaxLovelace: bigint;
  /** Max tx fee per spend. Leave headroom over real fees. Omit to skip. */
  feeCapLovelace?: bigint;
  /** Optional Phase-2 approval_policy tiers (amount-tiered maker–checker). */
  approvalTiers?: ApprovalTierInput[];
  /** Period length in ms (default one week, fixed POSIX-grid buckets). */
  intervalMs?: number;
}

export interface PayrollPolicy {
  /** Initial wallet datum for mint (period state zeroed). */
  datum: WalletDatum;
  /** Scripts to register at mint and invoke on every spend. */
  scripts: PlutusScript[];
  /** Hash of the period-limit spender (its datum entry carries the state). */
  periodScriptHash: string;
  intervalMs: number;
}

/**
 * The payroll wallet policy: weekly lovelace period cap + employee
 * recipient allowlist + fee cap + native-asset allowlist. A payout to a
 * non-employee address, over the weekly cap, or over the fee cap is
 * refused on-chain; amount-tiered approval for native tokens is Phase 2
 * (library limits count lovelace only).
 */
export function payrollWalletPolicy(
  deployment: TeamWalletDeployment,
  input: PayrollPolicyInput,
): PayrollPolicy {
  const { walletHash } = teamWalletAddress(deployment, 0);
  const wallet = { kind: "script", hash: walletHash } as const;
  const walletTokenName = deployment.walletTokenName;
  const intervalMs = input.intervalMs ?? WEEK_MS;

  const period = lovelaceSpendingPeriodLimitScript({
    wallet,
    walletTokenName,
    interval: intervalMs,
    maxSpend: Number(input.weeklyMaxLovelace),
  });
  const scripts = [period];
  const entry = (s: PlutusScript, data: SpendingPeriodState | 0) => ({
    scriptHash: resolveScriptHash(s.code, s.version),
    data: typeof data === "number" ? 0 : spendingPeriodStateToData(data),
  });
  const spenders = [entry(period, { period: 0, accSpend: 0 })];

  if (input.recipients && input.recipients.length > 0) {
    const recipients = fullRecipientAllowListScript({
      wallet,
      walletTokenName,
      allowed: input.recipients,
    });
    scripts.push(recipients);
    spenders.push(entry(recipients, 0));
  }
  if (input.feeCapLovelace !== undefined) {
    const feeCap = feeCapScript({
      wallet,
      walletTokenName,
      maxFee: Number(input.feeCapLovelace),
    });
    scripts.push(feeCap);
    spenders.push(entry(feeCap, 0));
  }
  if (input.approvalTiers && input.approvalTiers.length > 0) {
    const approval = approvalPolicyScript({
      walletHash,
      walletTokenName,
      tiers: input.approvalTiers,
    });
    scripts.push(approval);
    spenders.push(approvalSpenderEntry(approval));
  }
  if (input.assets && input.assets.length > 0) {
    const assets = assetAllowListScript({
      wallet,
      walletTokenName,
      allowed: input.assets,
    });
    scripts.push(assets);
    spenders.push(entry(assets, 0));
  }

  return {
    datum: {
      spenders,
      depositors: [],
    },
    scripts,
    periodScriptHash: resolveScriptHash(period.code, period.version),
    intervalMs,
  };
}

/**
 * Advance `lovelace_spending_period_limit` state for a spend whose validity
 * range starts at `validFromMs` (both bounds must fall in the charged
 * period; the caller picks validUntil inside it). `txSpendLovelace` is the
 * wallet's net lovelace outflow (input − continuation). Returns the new
 * state to record in the continuation datum. Pure — mirrors the on-chain
 * transition so the builder's datum matches what the script requires.
 */
export function advanceSpendingPeriodState(
  current: SpendingPeriodState,
  txSpendLovelace: bigint,
  validFromMs: number,
  intervalMs: number,
): SpendingPeriodState {
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new Error(`intervalMs must be a positive integer, got ${intervalMs}`);
  }
  if (txSpendLovelace < 0n || txSpendLovelace > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`txSpendLovelace out of range: ${txSpendLovelace}`);
  }
  const period = (Math.floor(validFromMs / intervalMs) + 1) * intervalMs;
  if (current.period > 0 && period < current.period) {
    throw new Error(
      `validFrom ${validFromMs} falls in a historical period (ends ${period}, ` +
        `current period ends ${current.period}) — the spender script would reject it`,
    );
  }
  const spend = Number(txSpendLovelace);
  return {
    period,
    accSpend: current.period === period ? current.accSpend + spend : spend,
  };
}

/** The fixed period bucket `[start, end)` containing `atMs`. */
export function periodBucket(atMs: number, intervalMs: number): { start: number; end: number } {
  const end = (Math.floor(atMs / intervalMs) + 1) * intervalMs;
  return { start: end - intervalMs, end };
}
