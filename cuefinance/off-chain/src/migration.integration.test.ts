import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  SETTINGS_TOKEN_NAME,
  walletSpendParts,
} from "@contracts-library/meshjs";
import {
  deserializeAddress,
  MeshWallet,
  output,
  TxBuilder,
  YaciProvider,
  type BuiltTx,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { findSettingsUtxo } from "./contract.js";
import { assertDifferentAdmins, migrationTransferParts } from "./migration.js";
import {
  createNativeAdmin,
  registerNativeAdminParts,
  type NativeAdmin,
} from "./native-admin.js";
import { resolveNetwork, waitForTx } from "./node.js";
import {
  closeTeamSettingsParts,
  launchTeamSettingsParts,
  teamSettingsDeployment,
  teamSettingsRefFor,
  type TeamSettingsDeployment,
} from "./team-settings.js";
import {
  closeTeamWalletParts,
  depositTeamWalletParts,
  mintTeamWalletParts,
  spendTeamWalletParts,
  teamWalletAddress,
  teamWalletDeployment,
  teamWalletScript,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// P1c exit test (migration): full member-rotation ceremony rehearsed
// on devnet — new native quorum (member C replaced by D) registered,
// new Team Settings + wallet deployed, funds moved old→new in ONE
// transaction (Spend funding Deposit), old wallet + old Settings closed
// under the old quorum, and the new wallet spends under the new quorum
// while the removed member's signature no longer counts.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";
const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const TIMEOUT = 600_000;
const ADA = 1_000_000n;
const EMPTY = { spenders: [], depositors: [] };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 90,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

function brewedWallet(provider: YaciProvider): { wallet: MeshWallet; words: string[] } {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  return { wallet, words };
}

async function keyHashOf(wallet: MeshWallet): Promise<string> {
  const { pubKeyHash } = deserializeAddress(await wallet.getChangeAddress());
  if (!pubKeyHash) throw new Error("member wallet has no payment key hash");
  return pubKeyHash;
}

describe.skipIf(!canRun)("P1c member-rotation migration on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet; wD: MeshWallet;
    kA: string; kB: string; kC: string; kD: string;
    addrA: string;
    payee: string;
    oldAdmin: NativeAdmin;
    newAdmin: NativeAdmin;
    oldSettings: TeamSettingsDeployment;
    oldSettingsUtxo: UTxO;
    oldWallet: TeamWalletDeployment;
    oldUtxo: UTxO;
    newSettings: TeamSettingsDeployment;
    newSettingsUtxo: UTxO;
    newWallet: TeamWalletDeployment;
    newUtxo: UTxO;
  } = {} as never;

  async function rawUtxoCount(address: string): Promise<number> {
    try {
      const base = indexerUrl.endsWith("/") ? indexerUrl : `${indexerUrl}/`;
      const res = await fetch(`${base}addresses/${address}/utxos`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return 0;
      const json = (await res.json()) as unknown[];
      return Array.isArray(json) ? json.length : 0;
    } catch {
      return 0;
    }
  }

  async function topupUntil(address: string, ada: number, want: number): Promise<void> {
    const adminBase = adminUrl.replace(/\/$/, "");
    for (let attempt = 1; attempt <= 20; attempt++) {
      if ((await rawUtxoCount(address)) >= want) return;
      try {
        await fetch(`${adminBase}/local-cluster/api/addresses/topup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ address, adaAmount: ada }),
          signal: AbortSignal.timeout(25_000),
        });
      } catch {
        // Slow faucet inclusion retries; the count check gates progress.
      }
      await wait(2_000);
    }
    throw new Error(`faucet topup to ${address} never reached ${want} UTxOs`);
  }

  async function buildAndSubmit(
    parts: Parameters<TxBuilder["build"]>[0],
    signers: MeshWallet[],
  ): Promise<string> {
    const built: BuiltTx = await s.builder.build(parts, { payer: s.wA });
    await built.sign({ signers });
    await built.submit();
    const hash = built.txHash;
    await waitForTx(s.provider, hash, s.addrA);
    return hash;
  }

  async function fetchWalletUtxo(dep: TeamWalletDeployment): Promise<UTxO> {
    const { address, walletHash } = teamWalletAddress(dep, 0);
    const unit = walletHash + WALLET_TOKEN_NAME;
    return poll(
      async () => {
        const utxos = await s.provider.fetchAddressUTxOs(address);
        return utxos.find((u) =>
          u.output.amount.some((a) => a.unit === unit && a.quantity === "1"),
        );
      },
      (u): u is UTxO => u !== undefined,
    );
  }

  async function lovelaceAt(address: string): Promise<bigint> {
    const utxos = await s.provider.fetchAddressUTxOs(address);
    return utxos.reduce(
      (sum, u) =>
        sum +
        u.output.amount
          .filter((a) => a.unit === "lovelace")
          .reduce((x, a) => x + BigInt(a.quantity), 0n),
      0n,
    );
  }

  async function launchGeneration(
    admin: NativeAdmin,
    signers: [string, string],
    signerWallets: [MeshWallet, MeshWallet],
  ): Promise<{ settings: TeamSettingsDeployment; settingsUtxo: UTxO; wallet: TeamWalletDeployment }> {
    const settingsSeed = (await s.wA.getUtxos())[0];
    const settings = teamSettingsDeployment(
      { txHash: settingsSeed.input.txHash, outputIndex: settingsSeed.input.outputIndex },
      admin,
      0,
    );
    await buildAndSubmit(
      launchTeamSettingsParts({
        deployment: settings,
        seedUtxo: settingsSeed,
        signers,
        networkId: 0,
      }),
      signerWallets,
    );
    const ref = teamSettingsRefFor(settings, 0);
    const settingsUtxo = await poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined,
    );
    const walletSeed = (await s.wA.getUtxos())[0];
    const wallet = teamWalletDeployment(
      {
        seedUtxo: walletSeed.input,
        settingsPolicy: ref.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        walletTokenName: WALLET_TOKEN_NAME,
      },
      admin,
    );
    await buildAndSubmit(
      mintTeamWalletParts({
        deployment: wallet,
        signers,
        seedUtxo: walletSeed,
        datum: EMPTY,
        networkId: 0,
      }),
      signerWallets,
    );
    return { settings, settingsUtxo, wallet };
  }

  beforeAll(async () => {
    s.provider = new YaciProvider(indexerUrl, adminUrl);
    const a = brewedWallet(s.provider);
    const b = brewedWallet(s.provider);
    const c = brewedWallet(s.provider);
    const d = brewedWallet(s.provider);
    const payee = brewedWallet(s.provider);
    s.wA = a.wallet; s.wB = b.wallet; s.wC = c.wallet; s.wD = d.wallet;
    await Promise.all([s.wA.init(), s.wB.init(), s.wC.init(), s.wD.init(), payee.wallet.init()]);
    s.kA = await keyHashOf(s.wA);
    s.kB = await keyHashOf(s.wB);
    s.kC = await keyHashOf(s.wC);
    s.kD = await keyHashOf(s.wD);
    s.addrA = await s.wA.getChangeAddress();
    s.payee = await payee.wallet.getChangeAddress();
    await topupUntil(s.addrA, 10_000, 3);
    for (const w of [s.wB, s.wC, s.wD]) {
      await topupUntil(await w.getChangeAddress(), 100, 1);
    }
    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: a.words,
      },
      s.provider,
    );
    s.builder = new TxBuilder({ network, provider: s.provider });
    s.oldAdmin = createNativeAdmin([s.kA, s.kB, s.kC], 2);
    s.newAdmin = createNativeAdmin([s.kA, s.kB, s.kD], 2);
    assertDifferentAdmins(s.oldAdmin, s.newAdmin);
  }, TIMEOUT);

  it("deploys the old generation (C in quorum) and funds its wallet", async () => {
    await buildAndSubmit(registerNativeAdminParts(s.oldAdmin, [s.kA, s.kB]), [s.wA, s.wB]);
    const gen = await launchGeneration(s.oldAdmin, [s.kA, s.kB], [s.wA, s.wB]);
    s.oldSettings = gen.settings;
    s.oldSettingsUtxo = gen.settingsUtxo;
    s.oldWallet = gen.wallet;
    s.oldUtxo = await fetchWalletUtxo(s.oldWallet);
    await buildAndSubmit(
      depositTeamWalletParts({
        deployment: s.oldWallet,
        walletUtxo: s.oldUtxo,
        datum: EMPTY,
        deposit: [{ unit: "lovelace", quantity: (100n * ADA).toString() }],
      }),
      [s.wA],
    );
    s.oldUtxo = await fetchWalletUtxo(s.oldWallet);
  }, TIMEOUT);

  it("deploys the new generation (D replaces C) without touching the old", async () => {
    await buildAndSubmit(registerNativeAdminParts(s.newAdmin, [s.kA, s.kD]), [s.wA, s.wD]);
    const gen = await launchGeneration(s.newAdmin, [s.kA, s.kD], [s.wA, s.wD]);
    s.newSettings = gen.settings;
    s.newSettingsUtxo = gen.settingsUtxo;
    s.newWallet = gen.wallet;
    s.newUtxo = await fetchWalletUtxo(s.newWallet);
  }, TIMEOUT);

  it("moves 90 ADA old→new in a single Spend+Deposit transaction", async () => {
    await buildAndSubmit(
      migrationTransferParts({
        oldDeployment: s.oldWallet,
        newDeployment: s.newWallet,
        oldWalletUtxo: s.oldUtxo,
        newWalletUtxo: s.newUtxo,
        oldSettingsUtxo: s.oldSettingsUtxo,
        oldDatumContinuation: EMPTY,
        newDatumContinuation: EMPTY,
        transfer: [{ unit: "lovelace", quantity: (90n * ADA).toString() }],
        oldSigners: [s.kA, s.kB],
      }),
      [s.wA, s.wB],
    );
    s.oldUtxo = await fetchWalletUtxo(s.oldWallet);
    s.newUtxo = await fetchWalletUtxo(s.newWallet);
    const oldAddr = teamWalletAddress(s.oldWallet, 0).address;
    const newAddr = teamWalletAddress(s.newWallet, 0).address;
    expect(await lovelaceAt(newAddr)).toBe(3n * ADA + 90n * ADA);
    expect(await lovelaceAt(oldAddr)).toBe(3n * ADA + 100n * ADA - 90n * ADA);
  }, TIMEOUT);

  it("new wallet spends under the new quorum; removed member C no longer counts", async () => {
    // Removed member + A against the NEW config: floor fails at build eval.
    const rejected = async () => {
      const parts = walletSpendParts({
        script: teamWalletScript(s.newWallet),
        walletUtxo: s.newUtxo,
        settingsUtxo: s.newSettingsUtxo,
        datum: EMPTY,
        payoutAddress: s.payee,
        payoutAmount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
        changeAmount: s.newUtxo.output.amount.map((x) =>
          x.unit === "lovelace"
            ? { unit: x.unit, quantity: (BigInt(x.quantity) - ADA).toString() }
            : x,
        ),
        signers: [s.kA, s.kC],
      });
      await buildAndSubmit(parts, [s.wA, s.wC]);
    };
    await expect(rejected()).rejects.toThrow();

    await buildAndSubmit(
      spendTeamWalletParts({
        deployment: s.newWallet,
        walletUtxo: s.newUtxo,
        settingsUtxo: s.newSettingsUtxo,
        datum: EMPTY,
        signers: [s.kA, s.kD],
        payout: {
          address: s.payee,
          amount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
        },
      }),
      [s.wA, s.wD],
    );
    s.newUtxo = await fetchWalletUtxo(s.newWallet);
    expect(await lovelaceAt(s.payee)).toBeGreaterThanOrEqual(1n * ADA);
  }, TIMEOUT);

  it("closes the old wallet and old Team Settings under the old quorum", async () => {
    const oldAddr = teamWalletAddress(s.oldWallet, 0).address;
    await buildAndSubmit(
      [
        ...closeTeamWalletParts({
          deployment: s.oldWallet,
          signers: [s.kA, s.kB],
          walletUtxo: s.oldUtxo,
        }),
        output({ address: s.addrA, value: { lovelace: 2_000_000n } }),
      ],
      [s.wA, s.wB],
    );
    const { walletHash } = teamWalletAddress(s.oldWallet, 0);
    const unit = walletHash + WALLET_TOKEN_NAME;
    await poll(
      async () =>
        (await s.provider.fetchAddressUTxOs(oldAddr)).some((u) =>
          u.output.amount.some((a) => a.unit === unit),
        ),
      (present) => !present,
    );

    const oldRef = teamSettingsRefFor(s.oldSettings, 0);
    await buildAndSubmit(
      closeTeamSettingsParts({
        deployment: s.oldSettings,
        settingsUtxo: s.oldSettingsUtxo,
        signers: [s.kA, s.kB],
      }),
      [s.wA, s.wB],
    );
    await poll(
      async () => findSettingsUtxo(s.provider, oldRef),
      (u) => u === undefined,
    );
  }, TIMEOUT);
});
