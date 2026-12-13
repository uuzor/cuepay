import {
  BlockfrostProvider,
  TxBuilder,
  YaciProvider,
  customNetwork,
  type NetworkInput,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import { BrowserWallet } from "@meshsdk/wallet";
import {
  createNativeAdmin,
  findSettingsUtxo,
  launchPlutusSettingsParts,
  launchTeamSettingsParts,
  mintPlutusWalletParts,
  mintTeamWalletParts,
  payrollWalletPolicy,
  plutusSettingsDeployment,
  plutusSettingsRefFor,
  plutusWalletDeployment,
  registerNativeAdminParts,
  registerSettingsAdminParts,
  registerTeamAdminParts,
  settingsAdminScript,
  teamAdminScript,
  teamSettingsDeployment,
  teamSettingsRefFor,
  teamWalletDeployment,
  type NativeAdmin,
  type PlutusSettingsDeployment,
  type PlutusWalletDeployment,
  type TeamSettingsDeployment,
  type TeamWalletDeployment,
} from "cuefinance-off-chain";

import type { WizardState } from "@/components/wizard/wizard-context";
import { keyHashOfAddress } from "@/components/wizard/wizard-context";

// Real execution engine for the wallet wizard (steps 3–4). Transaction parts
// come from the tested cuefinance-off-chain builders; this module handles
// provider/network resolution, in-browser building with the payer's
// BrowserWallet, sequential partial signing by member wallets, assembly
// (chained signTx(partial=true) merges witnesses), and submission.
// The same builder sequences are proven headlessly in the off-chain devnet
// suites; browser-wallet signing itself requires real CIP-30 wallets.

export const INDEXER_URL =
  process.env.NEXT_PUBLIC_INDEXER_URL ?? "http://localhost:8080/api/v1/";
const NETWORK_NAME =
  (process.env.NEXT_PUBLIC_CARDANO_NETWORK as "preview" | "preprod" | "mainnet") ??
  "preview";
const SETTINGS_TOKEN_NAME = "73657474696e6773";
const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET" (native path)

export type ChainProvider = YaciProvider | BlockfrostProvider;

export function createChainProvider(): ChainProvider {
  return INDEXER_URL.includes("localhost:8080")
    ? new YaciProvider(INDEXER_URL)
    : new BlockfrostProvider(INDEXER_URL);
}

async function devnetNetwork(provider: ChainProvider): Promise<NetworkInput> {
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store may not serve genesis — devnet defaults above apply.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("Devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export async function resolveClientNetwork(provider: ChainProvider): Promise<NetworkInput> {
  return INDEXER_URL.includes("localhost:8080") ? devnetNetwork(provider) : NETWORK_NAME;
}

/** Deployments derived along the way; persisted in wizard state by the page. */
export interface WizardDeployments {
  nativeAdmin?: NativeAdmin;
  settingsDeployment?: TeamSettingsDeployment;
  walletDeployment?: TeamWalletDeployment;
  plutusSettingsDeployment?: PlutusSettingsDeployment;
  plutusWalletDeployment?: PlutusWalletDeployment;
  plutusWalletTokenName?: string;
  plutusCloseThreshold?: number;
  settingsPolicyId?: string;
  walletAddress?: string;
}

export interface ChainStepDef {
  id: string;
  title: string;
  desc: string;
  /** Distinct member signatures required (1 = payer/publish only). */
  required: number;
}

export function chainStepsFor(state: WizardState): ChainStepDef[] {
  if (state.governance === "plutus") {
    return [
      { id: "register-settings-admin", title: "Register settings authorizer", desc: "Publish registration for the settings_admin script (payer only)", required: 1 },
      { id: "launch-settings", title: "Launch team settings", desc: "Locks the member set + threshold on-chain", required: state.threshold },
      { id: "register-team-admin", title: "Register wallet authorizer", desc: "Publish registration for this wallet's team_admin script", required: 1 },
      { id: "mint-wallet", title: "Mint wallet", desc: "One-shot NFT + spending policy datum", required: state.threshold },
    ];
  }
  return [
    { id: "register-native", title: "Register admin credential", desc: "Stake registration for the native quorum script", required: state.threshold },
    { id: "launch-settings", title: "Launch team settings", desc: "Locks the member set + threshold on-chain", required: state.threshold },
    { id: "mint-wallet", title: "Mint wallet", desc: "One-shot NFT + spending policy datum", required: state.threshold },
  ];
}

function memberKeyHashes(state: WizardState): string[] {
  return state.members
    .map((m) => keyHashOfAddress(m.address))
    .filter((h): h is string => h !== null);
}

async function payerSeedUtxo(payer: BrowserWallet): Promise<UTxO> {
  const utxos = await payer.getUtxos();
  const seed = utxos?.[0];
  if (!seed) throw new Error("Payer wallet has no UTxOs — fund it first");
  return seed;
}

function randomTokenName(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function buildStepTx(
  stepId: string,
  state: WizardState,
  payer: BrowserWallet,
  provider: ChainProvider,
  network: NetworkInput,
  existing: WizardDeployments,
): Promise<{ unsignedTx: string; deployments: WizardDeployments }> {
  const builder = new TxBuilder({ network, provider });
  const payerWallet = payer as unknown as TxWallet;
  const hashes = memberKeyHashes(state);
  const signers = hashes;
  const cfg = { members: hashes, threshold: state.threshold };

  if (state.governance === "native") {
    const admin = existing.nativeAdmin ?? createNativeAdmin(hashes, state.threshold);
    if (stepId === "register-native") {
      const built = await builder.build(registerNativeAdminParts(admin, signers), { payer: payerWallet });
      return { unsignedTx: built.tx, deployments: { ...existing, nativeAdmin: admin } };
    }
    if (stepId === "launch-settings") {
      const seed = await payerSeedUtxo(payer);
      const dep = teamSettingsDeployment(
        { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
        admin,
        0,
      );
      const built = await builder.build(
        launchTeamSettingsParts({ deployment: dep, seedUtxo: seed, signers, networkId: 0 }),
        { payer: payerWallet },
      );
      return {
        unsignedTx: built.tx,
        deployments: { ...existing, nativeAdmin: admin, settingsDeployment: dep },
      };
    }
    if (stepId === "mint-wallet") {
      const dep = existing.settingsDeployment;
      if (!dep) throw new Error("mint-wallet requires the settings deployment from the launch step");
      const ref = teamSettingsRefFor(dep, 0);
      const seed = await payerSeedUtxo(payer);
      const walletDep = teamWalletDeployment(
        {
          seedUtxo: seed.input,
          settingsPolicy: ref.policyId,
          settingsTokenName: SETTINGS_TOKEN_NAME,
          walletTokenName: WALLET_TOKEN_NAME,
        },
        admin,
      );
      const policy = state.template === "payroll"
        ? payrollWalletPolicy(walletDep, {
            recipients: state.members.map((m) => m.address),
            weeklyMaxLovelace: 100_000_000n,
            feeCapLovelace: 5_000_000n,
          })
        : null;
      const built = await builder.build(
        mintTeamWalletParts({
          deployment: walletDep,
          signers,
          seedUtxo: seed,
          datum: policy?.datum ?? { spenders: [], depositors: [] },
          registerScripts: policy?.scripts ?? [],
          networkId: 0,
        }),
        { payer: payerWallet },
      );
      return {
        unsignedTx: built.tx,
        deployments: {
          ...existing,
          walletDeployment: walletDep,
          settingsPolicyId: ref.policyId,
        },
      };
    }
    throw new Error(`unknown native step ${stepId}`);
  }

  // ── plutus governance ──
  // Close quorum must be reachable: cap at member count (a stricter-than-
  // unanimous close is impossible by construction) and PIN the value at
  // first use so later threshold edits can't desync registered scripts
  // from deployment records.
  const closeThreshold =
    existing.plutusCloseThreshold ??
    Math.min(Math.max(state.threshold + 1, 3), Math.max(1, hashes.length));
  if (stepId === "register-settings-admin") {
    const built = await builder.build(registerSettingsAdminParts(settingsAdminScript(closeThreshold)), { payer: payerWallet });
    return { unsignedTx: built.tx, deployments: { ...existing, plutusCloseThreshold: closeThreshold } };
  }
  if (stepId === "launch-settings") {
    const seed = await payerSeedUtxo(payer);
    const dep = existing.plutusSettingsDeployment ?? plutusSettingsDeployment({
      seedUtxo: seed.input,
      closeThreshold,
      applyDelay: 0,
    });
    const built = await builder.build(
      launchPlutusSettingsParts({ deployment: dep, seedUtxo: seed, config: cfg, signers, networkId: 0 }),
      { payer: payerWallet },
    );
    return {
      unsignedTx: built.tx,
      deployments: { ...existing, plutusSettingsDeployment: dep, settingsPolicyId: dep.settingsPolicy },
    };
  }
  if (stepId === "register-team-admin") {
    const sdep = existing.plutusSettingsDeployment;
    if (!sdep) throw new Error("register-team-admin requires the settings deployment from the launch step");
    // Token name is generated independent of the (future) wallet seed so
    // this registration tx cannot spend the seed the mint will need.
    const walletTokenName = existing.plutusWalletTokenName ?? randomTokenName();
    const script = teamAdminScript({
      settingsPolicy: sdep.settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName,
      closeThreshold,
    });
    const built = await builder.build(registerTeamAdminParts(script), { payer: payerWallet });
    return {
      unsignedTx: built.tx,
      deployments: { ...existing, plutusWalletTokenName: walletTokenName },
    };
  }
  if (stepId === "mint-wallet") {
    const sdep = existing.plutusSettingsDeployment;
    if (!sdep) throw new Error("mint-wallet requires the settings deployment from the launch step");
    const seed = await payerSeedUtxo(payer);
    const wdep = existing.plutusWalletDeployment ?? plutusWalletDeployment({
      seedUtxo: seed.input,
      settingsPolicy: sdep.settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      closeThreshold,
      walletTokenName: existing.plutusWalletTokenName,
    });
    const ref = plutusSettingsRefFor(sdep, 0);
    const settingsUtxo = await findSettingsUtxo(provider, ref);
    if (!settingsUtxo) throw new Error("Settings UTxO not found — launch step not confirmed yet");
    const built = await builder.build(
      mintPlutusWalletParts({
        deployment: wdep,
        config: cfg,
        settingsUtxo,
        signers,
        seedUtxo: seed,
        datum: { spenders: [], depositors: [] },
      }),
      { payer: payerWallet },
    );
    return {
      unsignedTx: built.tx,
      deployments: { ...existing, plutusWalletDeployment: wdep, settingsPolicyId: sdep.settingsPolicy },
    };
  }
  throw new Error(`unknown plutus step ${stepId}`);
}

/** Sequentially partial-sign; each BrowserWallet returns merged witnesses. */
export async function signWithWallet(unsignedTx: string, bw: BrowserWallet): Promise<string> {
  return bw.signTx(unsignedTx, true);
}

export async function submitSigned(provider: ChainProvider, signedTx: string): Promise<string> {
  return provider.submitTx(signedTx);
}

export async function waitForTxOnChain(provider: ChainProvider, txHash: string, timeoutMs = 180_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet
    }
    if (Date.now() > deadline) throw new Error(`tx ${txHash} not confirmed in time`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}
