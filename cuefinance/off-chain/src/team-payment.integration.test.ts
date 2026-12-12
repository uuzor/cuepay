import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  SETTINGS_TOKEN_NAME,
  spendingPeriodStateToData,
  walletSpendParts,
  type SpendingPeriodState,
  type WalletDatum,
} from "@contracts-library/meshjs";
import {
  deserializeAddress,
  MeshWallet,
  TxBuilder,
  YaciProvider,
  type BuiltTx,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { findSettingsUtxo } from "./contract.js";
import {
  createNativeAdmin,
  registerNativeAdminParts,
  type NativeAdmin,
} from "./native-admin.js";
import { resolveNetwork, waitForTx } from "./node.js";
import { chainTime } from "./settings.js";
import {
  advanceSpendingPeriodState,
  payrollWalletPolicy,
  periodBucket,
  WEEK_MS,
  type PayrollPolicy,
} from "./team-policy.js";
import {
  launchTeamSettingsParts,
  teamSettingsDeployment,
  teamSettingsRefFor,
  type TeamSettingsDeployment,
} from "./team-settings.js";
import {
  batchTeamWalletParts,
  depositTeamWalletParts,
  mintTeamWalletParts,
  spendTeamWalletParts,
  teamWalletAddress,
  teamWalletDeployment,
  teamWalletScript,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// P1a exit test on a Yaci devnet: a payroll sub-wallet (period limit +
// recipient allowlist + fee cap) is funded by deposit, pays a single
// employee under a 2-of-3 quorum, refuses a 1-signature spend and a
// weekly-cap breach on-chain, then pays a 3-person payroll batch in one
// transaction. Gated on INDEXER_URL like the other suites.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";
const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const TIMEOUT = 600_000;
const ADA = 1_000_000n;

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

describe.skipIf(!canRun)("P1a payroll wallet payments on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet;
    kA: string; kB: string; kC: string;
    addrA: string;
    employees: string[];
    admin: NativeAdmin;
    settingsDeployment: TeamSettingsDeployment;
    settingsUtxo: UTxO;
    walletDeployment: TeamWalletDeployment;
    walletUtxo: UTxO;
    policy: PayrollPolicy;
    baseDatum: WalletDatum;
    periodState: SpendingPeriodState;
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

  async function signAndSubmit(built: BuiltTx, signers: MeshWallet[]): Promise<string> {
    await built.sign({ signers });
    await built.submit();
    return built.txHash;
  }

  async function buildAndSubmit(
    parts: Parameters<TxBuilder["build"]>[0],
    signers: MeshWallet[],
  ): Promise<string> {
    const built = await s.builder.build(parts, { payer: s.wA });
    const hash = await signAndSubmit(built, signers);
    await waitForTx(s.provider, hash, s.addrA);
    return hash;
  }

  async function fetchWalletUtxo(): Promise<UTxO> {
    const { address, walletHash } = teamWalletAddress(s.walletDeployment, 0);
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

  /** A validity window inside the current weekly bucket (stateful spenders need both bounds in-bucket). */
  async function spendWindow(): Promise<{ validFrom: number; validUntil: number }> {
    const now = await chainTime(s.provider);
    const bucket = periodBucket(now, WEEK_MS);
    let validFrom = now;
    let validUntil = Math.min(now + 120_000, bucket.end - 1_000);
    if (validUntil <= validFrom) {
      validFrom = bucket.end;
      validUntil = bucket.end + 120_000;
    }
    return { validFrom, validUntil };
  }

  function datumWithState(state: SpendingPeriodState): WalletDatum {
    return {
      ...s.baseDatum,
      spenders: s.baseDatum.spenders.map((e) =>
        e.scriptHash === s.policy.periodScriptHash
          ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(state) }
          : e,
      ),
    };
  }

  beforeAll(async () => {
    s.provider = new YaciProvider(indexerUrl, adminUrl);
    const a = brewedWallet(s.provider);
    const b = brewedWallet(s.provider);
    const c = brewedWallet(s.provider);
    s.wA = a.wallet; s.wB = b.wallet; s.wC = c.wallet;
    await Promise.all([s.wA.init(), s.wB.init(), s.wC.init()]);
    s.kA = await keyHashOf(s.wA);
    s.kB = await keyHashOf(s.wB);
    s.kC = await keyHashOf(s.wC);
    s.addrA = await s.wA.getChangeAddress();
    s.employees = [];
    for (let i = 0; i < 3; i++) {
      const e = brewedWallet(s.provider);
      await e.wallet.init();
      s.employees.push(await e.wallet.getChangeAddress());
    }
    await topupUntil(s.addrA, 10_000, 3);
    for (const w of [s.wB, s.wC]) {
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
    s.admin = createNativeAdmin([s.kA, s.kB, s.kC], 2);
  }, TIMEOUT);

  it("registers admin, launches settings, mints the payroll wallet, funds it", async () => {
    await buildAndSubmit(registerNativeAdminParts(s.admin, [s.kA, s.kB]), [s.wA, s.wB]);

    const settingsSeed = (await s.wA.getUtxos())[0];
    s.settingsDeployment = teamSettingsDeployment(
      { txHash: settingsSeed.input.txHash, outputIndex: settingsSeed.input.outputIndex },
      s.admin,
      0,
    );
    await buildAndSubmit(
      launchTeamSettingsParts({
        deployment: s.settingsDeployment,
        seedUtxo: settingsSeed,
        signers: [s.kA, s.kB],
        networkId: 0,
      }),
      [s.wA, s.wB],
    );
    const ref = teamSettingsRefFor(s.settingsDeployment, 0);
    s.settingsUtxo = await poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined,
    );

    const walletSeed = (await s.wA.getUtxos())[0];
    s.walletDeployment = teamWalletDeployment(
      {
        seedUtxo: walletSeed.input,
        settingsPolicy: ref.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        walletTokenName: WALLET_TOKEN_NAME,
      },
      s.admin,
    );
    s.policy = payrollWalletPolicy(s.walletDeployment, {
      recipients: [s.addrA, ...s.employees],
      weeklyMaxLovelace: 25n * ADA,
      feeCapLovelace: 5n * ADA,
    });
    s.baseDatum = s.policy.datum;
    s.periodState = { period: 0, accSpend: 0 };

    await buildAndSubmit(
      mintTeamWalletParts({
        deployment: s.walletDeployment,
        signers: [s.kA, s.kB],
        seedUtxo: walletSeed,
        datum: s.policy.datum,
        registerScripts: s.policy.scripts,
        networkId: 0,
      }),
      [s.wA, s.wB],
    );
    s.walletUtxo = await fetchWalletUtxo();

    // Fund via Deposit (never a plain payment to the script address).
    await buildAndSubmit(
      depositTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        datum: s.baseDatum,
        deposit: [{ unit: "lovelace", quantity: (1000n * ADA).toString() }],
      }),
      [s.wA],
    );
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("pays a single employee under quorum within the weekly cap", async () => {
    const { validFrom, validUntil } = await spendWindow();
    const spend = 10n * ADA;
    const nextState = advanceSpendingPeriodState(s.periodState, spend, validFrom, WEEK_MS);
    await buildAndSubmit(
      spendTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        settingsUtxo: s.settingsUtxo,
        datum: datumWithState(nextState),
        signers: [s.kA, s.kB],
        spenderScripts: s.policy.scripts,
        validFrom,
        validUntil,
        payout: {
          address: s.employees[0]!,
          amount: [{ unit: "lovelace", quantity: spend.toString() }],
        },
      }),
      [s.wA, s.wB],
    );
    s.periodState = nextState;
    s.walletUtxo = await fetchWalletUtxo();
    expect(await lovelaceAt(s.employees[0]!)).toBeGreaterThanOrEqual(spend);
  }, TIMEOUT);

  it("rejects a spend carrying only one member signature", async () => {
    const { validFrom, validUntil } = await spendWindow();
    const spend = 1n * ADA;
    const nextState = advanceSpendingPeriodState(s.periodState, spend, validFrom, WEEK_MS);
    const attempt = async () => {
      const parts = walletSpendParts({
        script: teamWalletScript(s.walletDeployment),
        walletUtxo: s.walletUtxo,
        settingsUtxo: s.settingsUtxo,
        datum: datumWithState(nextState),
        payoutAddress: s.employees[0]!,
        payoutAmount: [{ unit: "lovelace", quantity: spend.toString() }],
        changeAmount: s.walletUtxo.output.amount.map((a) =>
          a.unit === "lovelace"
            ? { unit: a.unit, quantity: (BigInt(a.quantity) - spend).toString() }
            : a,
        ),
        signers: [s.kA],
        spenderScripts: s.policy.scripts,
        validFrom,
        validUntil,
      });
      await buildAndSubmit(parts, [s.wA]);
    };
    await expect(attempt()).rejects.toThrow();
  }, TIMEOUT);

  it("rejects a spend that breaches the weekly period cap", async () => {
    const { validFrom, validUntil } = await spendWindow();
    const spend = 20n * ADA; // 10 already spent this period; cap is 25
    const nextState = advanceSpendingPeriodState(s.periodState, spend, validFrom, WEEK_MS);
    const attempt = async () => {
      await buildAndSubmit(
        spendTeamWalletParts({
          deployment: s.walletDeployment,
          walletUtxo: s.walletUtxo,
          settingsUtxo: s.settingsUtxo,
          datum: datumWithState(nextState),
          signers: [s.kA, s.kB],
          spenderScripts: s.policy.scripts,
          validFrom,
          validUntil,
          payout: {
            address: s.employees[0]!,
            amount: [{ unit: "lovelace", quantity: spend.toString() }],
          },
        }),
        [s.wA, s.wB],
      );
    };
    await expect(attempt()).rejects.toThrow();
  }, TIMEOUT);

  it("pays a 3-employee payroll batch in one transaction (different quorum pair)", async () => {
    const { validFrom, validUntil } = await spendWindow();
    const each = 5n * ADA; // 10 (previous) + 15 (batch) = 25 = weekly cap, allowed
    const nextState = advanceSpendingPeriodState(
      s.periodState,
      each * BigInt(s.employees.length),
      validFrom,
      WEEK_MS,
    );
    await buildAndSubmit(
      batchTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        settingsUtxo: s.settingsUtxo,
        datum: datumWithState(nextState),
        signers: [s.kA, s.kC],
        spenderScripts: s.policy.scripts,
        validFrom,
        validUntil,
        payouts: s.employees.map((address) => ({
          address,
          amount: [{ unit: "lovelace", quantity: each.toString() }],
        })),
      }),
      [s.wA, s.wC],
    );
    s.periodState = nextState;
    s.walletUtxo = await fetchWalletUtxo();
    for (const addr of s.employees) {
      expect(await lovelaceAt(addr)).toBeGreaterThanOrEqual(each);
    }
  }, TIMEOUT);
});
