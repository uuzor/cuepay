import {
  registerWithdrawalScript,
  smartWalletScript,
  smartWalletScriptAddress,
  walletCloseParts,
  walletDatumToData,
  walletDepositParts,
  walletMintRedeemer,
  walletSpendParts,
  walletUpdatePermissionsParts,
  type Credential,
  type WalletDatum,
  type WalletParams,
} from "@contracts-library/meshjs";
import {
  metadata,
  mint,
  output,
  resolveScriptHash,
  spend,
  type Asset,
  type MetadataValueInput,
  type PartEntry,
  type PlutusScript,
  type TxInput,
  type UTxO,
} from "@meshsdk/core";

import {
  adminFromSerialized,
  assertNativeAdminCredential,
  assertQuorum,
  nativeAdminAuthorizationParts,
  nativeAdminCredential,
  serializeNativeAdmin,
  type NativeAdmin,
  type SerializedNativeAdmin,
} from "./native-admin.js";

// cuefinance wrappers over the contracts-library Smart Wallet parts, with
// the native M-of-N admin wired in (Phase 0). Every admin action (Mint,
// UpdatePermissions, Close) goes through these builders: they refuse
// under-quorum signer sets and key credentials, and add the native
// withdraw-0 + signer guards alongside library parts called with
// `authorizer: { manual: true }`. Spend/Deposit involve no admin and use
// the library parts directly (Phase 1).
//
// Framework-agnostic (no Node imports).

/** Everything needed to re-derive a team wallet: persist after mint. */
export interface TeamWalletDeployment {
  seedUtxo: { txHash: string; outputIndex: number };
  settingsPolicy: string;
  settingsTokenName: string;
  walletTokenName: string;
  admin: SerializedNativeAdmin;
}

/** The NativeAdmin of a deployment (rebuilt + hash-verified from storage). */
export function walletAdminOf(deployment: TeamWalletDeployment): NativeAdmin {
  return adminFromSerialized(deployment.admin);
}

/**
 * Wallet script parameters for a team wallet. The admin slot is always the
 * native script credential — a key credential cannot be expressed here.
 */
export function teamWalletParams(input: {
  seedUtxo: TxInput;
  settingsPolicy: string;
  settingsTokenName: string;
  walletTokenName: string;
  admin: NativeAdmin;
}): WalletParams {
  return {
    seedUtxo: input.seedUtxo,
    settingsPolicy: input.settingsPolicy,
    settingsTokenName: input.settingsTokenName,
    walletTokenName: input.walletTokenName,
    admin: nativeAdminCredential(input.admin),
  };
}

/**
 * Low-level seam: build the wallet script from raw WalletParams, refusing
 * unless `params.admin` is exactly this native admin's credential. Exists
 * so any code path holding a bare Credential is checked, not trusted.
 */
export function teamWalletScriptFromParams(
  params: WalletParams,
  admin: NativeAdmin,
): PlutusScript {
  assertNativeAdminCredential(params.admin, admin, "wallet admin");
  return smartWalletScript(params);
}

/** The parameterized smart-wallet script for a team deployment. */
export function teamWalletScript(deployment: TeamWalletDeployment): PlutusScript {
  return smartWalletScript(
    teamWalletParams({
      seedUtxo: deployment.seedUtxo,
      settingsPolicy: deployment.settingsPolicy,
      settingsTokenName: deployment.settingsTokenName,
      walletTokenName: deployment.walletTokenName,
      admin: walletAdminOf(deployment),
    }),
  );
}

/** The wallet's address (and NFT policy id = script hash). */
export function teamWalletAddress(
  deployment: TeamWalletDeployment,
  networkId: 0 | 1 = 0,
): { address: string; walletHash: string } {
  const script = teamWalletScript(deployment);
  return {
    address: smartWalletScriptAddress(script, networkId),
    walletHash: resolveScriptHash(script.code, script.version),
  };
}

/** Build the deployment record to persist once a mint tx is submitted. */
export function teamWalletDeployment(
  input: {
    seedUtxo: TxInput;
    settingsPolicy: string;
    settingsTokenName: string;
    walletTokenName: string;
  },
  admin: NativeAdmin,
): TeamWalletDeployment {
  return {
    seedUtxo: { txHash: input.seedUtxo.txHash, outputIndex: input.seedUtxo.outputIndex },
    settingsPolicy: input.settingsPolicy,
    settingsTokenName: input.settingsTokenName,
    walletTokenName: input.walletTokenName,
    admin: serializeNativeAdmin(admin),
  };
}

/**
 * Normalize a provider-fetched wallet UTxO for Mesh's spend conversion:
 * some indexers return a `dataHash` that does not match the CBOR in
 * `plutusData` (observed on Yaci for larger policy datums), and Mesh
 * refuses the UTxO. The ledger reads the datum from the actual output,
 * and the builder takes it from `plutusData`, so dropping the stale
 * `dataHash` field is safe. Returns a shallow copy.
 */
export function normalizeWalletUtxo(utxo: UTxO): UTxO {
  if (utxo.output.plutusData === undefined || utxo.output.dataHash === undefined) {
    return utxo;
  }
  const { dataHash: _dropped, ...output } = utxo.output;
  return { ...utxo, output };
}

/** One payout leg of a Spend (or batch): destination + assets. */
export interface TeamPayout {
  address: string;
  amount: Asset[];
}

/**
 * Wallet value left after payouts (the Spend continuation). Throws if a
 * payout exceeds what the wallet holds or tries to move the wallet NFT
 * (the NFT must survive every Spend; only Close burns it).
 */
export function remainingValue(
  deployment: TeamWalletDeployment,
  walletUtxo: UTxO,
  payouts: TeamPayout[],
): Asset[] {
  const { walletHash } = teamWalletAddress(deployment, 0);
  const nftUnit = walletHash + deployment.walletTokenName;
  const balances = new Map<string, bigint>();
  for (const a of walletUtxo.output.amount) {
    balances.set(a.unit, (balances.get(a.unit) ?? 0n) + BigInt(a.quantity));
  }
  for (const p of payouts) {
    for (const a of p.amount) {
      if (a.unit === nftUnit) {
        throw new Error("payout includes the wallet NFT — it must survive a Spend");
      }
      const have = balances.get(a.unit) ?? 0n;
      const want = BigInt(a.quantity);
      if (want > have) {
        throw new Error(
          `payout of ${a.quantity} ${a.unit} exceeds wallet balance ${have}`,
        );
      }
      balances.set(a.unit, have - want);
    }
  }
  return walletUtxo.output.amount
    .map((a) => ({ unit: a.unit, quantity: (balances.get(a.unit) ?? 0n).toString() }))
    .filter((a) => BigInt(a.quantity) > 0n);
}

/** Mesh output value record from an Asset list (lovelace + native units). */
export function assetsToValue(amount: Asset[]): { lovelace?: bigint } & Record<string, bigint> {
  const value: { lovelace?: bigint } & Record<string, bigint> = {};
  for (const a of amount) value[a.unit] = BigInt(a.quantity);
  return value;
}

export interface TeamSpendInput {
  deployment: TeamWalletDeployment;
  walletUtxo: UTxO;
  /** Reference input holding the Team Settings WalletConfig. */
  settingsUtxo: UTxO;
  /** Continuation datum: depositors unchanged, spender keys fixed, state advanced. */
  datum: WalletDatum;
  /** Member key hashes signing (must satisfy the Settings quorum). */
  signers: string[];
  /** Every delegated spender script in the datum (invoked as withdraw-0). */
  spenderScripts?: PlutusScript[];
  /** POSIX ms bounds — required finite by stateful spenders (period/window). */
  validFrom?: number;
  validUntil?: number;
}

/**
 * Batch Spend parts: one wallet Spend paying every payout in a single
 * transaction (first payout via the library parts, the rest as extra
 * outputs — the wallet validator constrains only its own continuation,
 * payout outputs elsewhere are unconstrained). Refuses under-quorum
 * signer sets locally; the ledger enforces the same floor from the
 * Team Settings config.
 */
export function batchTeamWalletParts(
  input: TeamSpendInput & { payouts: TeamPayout[] },
): PartEntry[] {
  if (input.payouts.length === 0) {
    throw new Error("batch spend needs at least one payout");
  }
  const admin = walletAdminOf(input.deployment);
  assertQuorum(admin, input.signers);
  const [first, ...rest] = input.payouts;
  const changeAmount = remainingValue(input.deployment, input.walletUtxo, input.payouts);
  return [
    ...walletSpendParts({
      script: teamWalletScript(input.deployment),
      walletUtxo: normalizeWalletUtxo(input.walletUtxo),
      settingsUtxo: input.settingsUtxo,
      datum: input.datum,
      payoutAddress: first!.address,
      payoutAmount: first!.amount,
      changeAmount,
      signers: input.signers,
      spenderScripts: input.spenderScripts ?? [],
      validFrom: input.validFrom,
      validUntil: input.validUntil,
    }),
    ...rest.map((p) => output({ address: p.address, value: assetsToValue(p.amount) })),
  ];
}

/** Single-payout Spend (batch of one). */
export function spendTeamWalletParts(
  input: TeamSpendInput & { payout: TeamPayout },
): PartEntry[] {
  return batchTeamWalletParts({ ...input, payouts: [input.payout] });
}

/**
 * Deposit funds into the wallet (the ONLY way value enters: never plain-pay
 * the wallet script address — that bricks funds in an NFT-less UTxO).
 * `datum` must keep spenders identical and depositor keys fixed; invoke
 * every depositor script via `depositorScripts`.
 */
export function depositTeamWalletParts(input: {
  deployment: TeamWalletDeployment;
  walletUtxo: UTxO;
  datum: WalletDatum;
  deposit: Asset[];
  depositorScripts?: PlutusScript[];
  /** Transaction metadata anchor, e.g. an invoice settlement (see invoices.ts). */
  metadata?: { label: bigint | number; value: MetadataValueInput };
}): PartEntry[] {
  const parts = walletDepositParts({
    script: teamWalletScript(input.deployment),
    walletUtxo: normalizeWalletUtxo(input.walletUtxo),
    datum: input.datum,
    deposit: input.deposit,
    depositorScripts: input.depositorScripts ?? [],
  });
  return input.metadata
    ? [...parts, metadata({ metadataLabel: input.metadata.label, value: input.metadata.value })]
    : parts;
}

export interface TeamWalletAdminInput {
  deployment: TeamWalletDeployment;
  /** Member key hashes signing this action (must meet the quorum). */
  signers: string[];
}

function adminParts(
  input: TeamWalletAdminInput,
): { admin: NativeAdmin; credential: Credential; script: PlutusScript } {
  const admin = walletAdminOf(input.deployment);
  assertQuorum(admin, input.signers);
  return {
    admin,
    credential: nativeAdminCredential(admin),
    script: teamWalletScript(input.deployment),
  };
}

/**
 * Mint (create) a team wallet: spend the seed, mint the wallet NFT with the
 * initial datum, authorized by the native quorum. Every script in the
 * initial datum maps must be passed in `registerScripts` (published here).
 *
 * Parts mirror the library's `walletMintParts` (same redeemers/datum) except
 * the wallet output carries `minUtxoLovelace` (default 3 ADA): the library
 * hardcodes 1.5 ADA, which is below min-UTxO once the datum carries a real
 * spender policy (script hashes + state), and the builder then refuses.
 */
export function mintTeamWalletParts(
  input: TeamWalletAdminInput & {
    seedUtxo: UTxO;
    datum: WalletDatum;
    registerScripts?: PlutusScript[];
    networkId?: 0 | 1;
    minUtxoLovelace?: bigint;
  },
): PartEntry[] {
  const { admin, script } = adminParts(input);
  const registerScripts = input.registerScripts ?? [];
  const provided = new Set(
    registerScripts.map((s) => resolveScriptHash(s.code, s.version)),
  );
  for (const { scriptHash } of [...input.datum.spenders, ...input.datum.depositors]) {
    if (!provided.has(scriptHash)) {
      throw new Error(
        `Missing registration script for ${scriptHash}: every script in the ` +
          `initial datum must be published in the mint tx`,
      );
    }
  }
  const policyId = resolveScriptHash(script.code, script.version);
  return [
    ...registerScripts.map(registerWithdrawalScript),
    mint.plutus({
      script,
      redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
      assets: { [input.deployment.walletTokenName]: 1n },
    }),
    spend.pubKey({ utxo: input.seedUtxo }),
    output({
      label: "wallet",
      address: smartWalletScriptAddress(script, input.networkId ?? 0),
      value: {
        lovelace: input.minUtxoLovelace ?? 3_000_000n,
        [policyId + input.deployment.walletTokenName]: 1n,
      },
      datum: { type: "inline", data: walletDatumToData(input.datum) },
    }),
    ...nativeAdminAuthorizationParts(admin, input.signers),
  ];
}

/**
 * Rewrite a wallet's spenders/depositors (e.g. swap a spending-limit
 * instance or the employee allowlist), authorized by the native quorum.
 * Funds never move in an update (library invariant); signers should still
 * review the summary from `summarizeAdminAction`.
 */
export function updateTeamWalletParts(
  input: TeamWalletAdminInput & {
    walletUtxo: UTxO;
    newDatum: WalletDatum;
    registerScripts?: PlutusScript[];
    deregisterScripts?: PlutusScript[];
    topUpLovelace?: bigint;
  },
): PartEntry[] {
  const { admin, credential, script } = adminParts(input);
  return [
    ...walletUpdatePermissionsParts({
      script,
      walletUtxo: normalizeWalletUtxo(input.walletUtxo),
      newDatum: input.newDatum,
      admin: credential,
      authorizer: { manual: true },
      registerScripts: input.registerScripts ?? [],
      deregisterScripts: input.deregisterScripts ?? [],
      topUpLovelace: input.topUpLovelace ?? 0n,
    }),
    ...nativeAdminAuthorizationParts(admin, input.signers),
  ];
}

/**
 * Close a wallet: burn the NFT and release funds to the caller's payout
 * outputs (added by the caller alongside these parts). Authorized by the
 * native quorum — a single member key cannot close or drain the wallet.
 * Callers must present `summarizeAdminAction` output to signers first.
 */
export function closeTeamWalletParts(
  input: TeamWalletAdminInput & {
    walletUtxo: UTxO;
    deregisterScripts?: PlutusScript[];
  },
): PartEntry[] {
  const { admin, credential, script } = adminParts(input);
  return [
    ...walletCloseParts({
      script,
      walletTokenName: input.deployment.walletTokenName,
      walletUtxo: normalizeWalletUtxo(input.walletUtxo),
      admin: credential,
      authorizer: { manual: true },
      deregisterScripts: input.deregisterScripts ?? [],
    }),
    ...nativeAdminAuthorizationParts(admin, input.signers),
  ];
}
