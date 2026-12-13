import {
  TxBuilder,
  metadata as meshMetadata,
  type MetadataValueInput,
  type NetworkInput,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import { BrowserWallet } from "@meshsdk/wallet";
import {
  depositTeamWalletParts,
  normalizeWalletUtxo,
  plutusWalletScript,
  walletDepositParts,
} from "cuefinance-off-chain";

import type { RegistryEntry } from "./deployments-store";
import { decodeWalletDatum } from "./onchain-reads";
import {
  submitSigned,
  waitForTxOnChain,
  type ChainProvider,
} from "./wizard-execute";

// Shared real-deposit execution (wizard Step 4 + Wallets page dialog).
// Datum is taken from the CURRENT on-chain wallet datum (decoded), so
// advanced spender state (e.g. period accumulator) is preserved exactly.

export async function depositToWallet(input: {
  entry: RegistryEntry;
  provider: ChainProvider;
  network: NetworkInput;
  payer: BrowserWallet;
  lovelace: bigint;
  /** Full asset list to deposit (defaults to lovelace only). */
  assets?: { unit: string; quantity: string }[];
  /** Optional tx metadata anchor (e.g. invoice settlement label 61234). */
  metadata?: { label: bigint | number; value: MetadataValueInput };
}): Promise<string> {
  const { entry, provider, network, payer, lovelace } = input;
  const unit = entry.walletHash + entry.walletTokenName;
  const utxos = await provider.fetchAddressUTxOs(entry.walletAddress);
  const walletUtxo = utxos.find((u: UTxO) =>
    u.output.amount.some((a) => a.unit === unit && a.quantity === "1"),
  );
  if (!walletUtxo) {
    throw new Error("Wallet UTxO not found on chain — mint may not be confirmed yet.");
  }
  // Fail closed: never substitute an empty datum for an undecodable one
  // (that would discard spender/depositor state).
  if (!walletUtxo.output.plutusData) {
    throw new Error("wallet UTxO has no inline datum — refusing to deposit against an assumed datum");
  }
  const datum = decodeWalletDatum(walletUtxo);
  if (!datum) throw new Error("wallet datum could not be decoded — refusing to deposit");
  if (datum.depositors.length > 0) {
    throw new Error("wallet datum declares depositor scripts, which browser deposit does not invoke yet");
  }
  const deposit =
    input.assets && input.assets.length > 0
      ? input.assets
      : [{ unit: "lovelace", quantity: lovelace.toString() }];
  const lovelaceTotal = deposit
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);
  if (lovelaceTotal <= 0n && deposit.every((a) => a.unit === "lovelace")) {
    throw new Error("deposit amount must be positive");
  }
  const parts = entry.governance === "native" && entry.walletDeployment
    ? depositTeamWalletParts({
        deployment: entry.walletDeployment,
        walletUtxo: normalizeWalletUtxo(walletUtxo),
        datum,
        deposit,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      })
    : [
        ...walletDepositParts({
          script: plutusWalletScript(entry.plutusWalletDeployment!),
          walletUtxo: normalizeWalletUtxo(walletUtxo),
          datum,
          deposit,
        }),
        ...(input.metadata
          ? [meshMetadata({ metadataLabel: input.metadata.label, value: input.metadata.value })]
          : []),
      ];
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(parts, { payer: payer as unknown as TxWallet });
  const signed = await payer.signTx(built.tx, true);
  const txHash = await submitSigned(provider, signed);
  await waitForTxOnChain(provider, txHash);
  return txHash;
}
