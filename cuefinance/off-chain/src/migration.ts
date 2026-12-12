import {
  invokeWithdrawalScript,
  walletDatumToData,
  walletDepositRedeemer,
  walletSpendRedeemer,
  type WalletDatum,
} from "@contracts-library/meshjs";
import {
  guard,
  output,
  referenceInput,
  spend,
  validity,
  type Asset,
  type PartEntry,
  type PlutusScript,
  type UTxO,
} from "@meshsdk/core";

import {
  assertQuorum,
  type NativeAdmin,
} from "./native-admin.js";
import {
  assetsToValue,
  normalizeWalletUtxo,
  remainingValue,
  teamWalletAddress,
  teamWalletScript,
  walletAdminOf,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// Member-rotation migration ceremony (P1c).
//
// The native admin script is static: rotating members/threshold means a
// new native script, new Team Settings instance and new wallet(s) — never
// a Settings-only edit (removed members would stay in the admin quorum).
// Ceremony:
//   1. Register the NEW native credential (own tx, new quorum guards).
//   2. Launch the NEW Team Settings (mirrors the new admin).
//   3. Mint the NEW wallet(s) (admin = new native credential; rebuild any
//      delegated spender scripts for the new wallet credential).
//   4. Transfer funds old → new in ONE tx (`migrationTransferParts`):
//      old wallet Spend (old quorum + old spenders) funding the new
//      wallet Deposit continuation — no intermediary address ever holds
//      the funds.
//   5. Close the old wallet(s) under the old quorum; close the old
//      Team Settings. The new quorum alone governs from here.
//
// Caveat: step 4 is a Spend on the old wallet, so stateful spenders on it
// (period/window limits) still apply — move funds before their budgets
// bind, in tranches across periods, or first UpdatePermissions (old
// quorum) to swap those spenders out. New-wallet depositors run on step 4
// exactly as on any Deposit.

export const MIGRATION_STEPS = [
  "register-new-native-credential",
  "launch-new-team-settings",
  "mint-new-wallets",
  "transfer-funds-old-to-new (single tx)",
  "close-old-wallets",
  "close-old-team-settings",
] as const;

/** Migration requires a genuinely different quorum (hash). */
export function assertDifferentAdmins(
  oldAdmin: NativeAdmin,
  newAdmin: NativeAdmin,
): void {
  if (oldAdmin.hash === newAdmin.hash) {
    throw new Error(
      "migration new admin is identical to the old admin — rotations must change members or threshold",
    );
  }
}

function addAssets(base: Asset[], extra: Asset[]): Asset[] {
  const sums = new Map<string, bigint>();
  const order: string[] = [];
  for (const a of [...base, ...extra]) {
    if (!sums.has(a.unit)) order.push(a.unit);
    sums.set(a.unit, (sums.get(a.unit) ?? 0n) + BigInt(a.quantity));
  }
  return order.map((unit) => ({ unit, quantity: sums.get(unit)!.toString() }));
}

export interface MigrationTransferInput {
  oldDeployment: TeamWalletDeployment;
  newDeployment: TeamWalletDeployment;
  oldWalletUtxo: UTxO;
  newWalletUtxo: UTxO;
  /** Old Team Settings UTxO (reference input for the Spend floor). */
  oldSettingsUtxo: UTxO;
  /** Old continuation datum: depositors unchanged, spender keys fixed. */
  oldDatumContinuation: WalletDatum;
  /** New continuation datum: spenders identical to new wallet input, depositor keys fixed. */
  newDatumContinuation: WalletDatum;
  /** Assets to move old → new (never the wallet NFT). */
  transfer: Asset[];
  /** Old-quorum member key hashes signing (must satisfy the old floor). */
  oldSigners: string[];
  /** Old wallet's delegated spenders (invoked on the Spend). */
  spenderScriptsOld?: PlutusScript[];
  /** New wallet's depositor scripts (invoked on the Deposit). */
  depositorScriptsNew?: PlutusScript[];
  validFrom?: number;
  validUntil?: number;
}

/**
 * One transaction: Spend the old wallet (continuation keeps its NFT and
 * the untransferred remainder) funding a Deposit into the new wallet
 * (continuation = new wallet value + transfer). Build with the old
 * quorum as signers; the tx payer funds fees/collateral.
 */
export function migrationTransferParts(input: MigrationTransferInput): PartEntry[] {
  const oldAdmin = walletAdminOf(input.oldDeployment);
  assertQuorum(oldAdmin, input.oldSigners);
  const { address: oldAddress } = teamWalletAddress(input.oldDeployment, 0);
  const { address: newAddress } = teamWalletAddress(input.newDeployment, 0);

  const changeOld = remainingValue(input.oldDeployment, input.oldWalletUtxo, [
    { address: newAddress, amount: input.transfer },
  ]);
  const newContinuationValue = addAssets(
    input.newWalletUtxo.output.amount,
    input.transfer,
  );

  const bounded = input.validFrom !== undefined || input.validUntil !== undefined;
  return [
    ...input.oldSigners.map((keyHash) => guard.pubKey({ keyHash })),
    ...(input.spenderScriptsOld ?? []).map(invokeWithdrawalScript),
    ...(input.depositorScriptsNew ?? []).map(invokeWithdrawalScript),
    ...(bounded ? [validity({ from: input.validFrom, until: input.validUntil })] : []),
    spend.plutus({
      utxo: normalizeWalletUtxo(input.oldWalletUtxo),
      script: teamWalletScript(input.oldDeployment),
      redeemer: { data: walletSpendRedeemer() },
    }),
    spend.plutus({
      utxo: normalizeWalletUtxo(input.newWalletUtxo),
      script: teamWalletScript(input.newDeployment),
      redeemer: { data: (tx) => walletDepositRedeemer(tx.output("newwallet")) },
    }),
    referenceInput({ utxo: input.oldSettingsUtxo }),
    output({
      label: "oldwallet",
      address: oldAddress,
      value: assetsToValue(changeOld),
      datum: { type: "inline", data: walletDatumToData(input.oldDatumContinuation) },
    }),
    output({
      label: "newwallet",
      address: newAddress,
      value: assetsToValue(newContinuationValue),
      datum: { type: "inline", data: walletDatumToData(input.newDatumContinuation) },
    }),
  ];
}
