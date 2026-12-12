import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  SETTINGS_TOKEN_NAME,
  spendingPeriodStateToData,
  type SpendingPeriodState,
  type WalletDatum,
} from "@contracts-library/meshjs";
import {
  deserializeAddress,
  MeshWallet,
  mint,
  output,
  resolveNativeScriptHash,
  TxBuilder,
  YaciProvider,
  type BuiltTx,
  type NativeScript,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { findSettingsUtxo } from "./contract.js";
import { lovelaceTier, tokenTier } from "./approval-policy.js";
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
  depositTeamWalletParts,
  mintTeamWalletParts,
  spendTeamWalletParts,
  teamWalletAddress,
  teamWalletDeployment,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// Phase 2 exit test (approval_policy) on a Yaci devnet: a wallet with
// period-limit + approval-policy spenders refuses spends whose outflow
// crosses a tier without every required checker signature — for lovelace
// AND for a native token (which lovelace-only library limits cannot
// govern) — and accepts them once the checkers sign.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";
const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const TIMEOUT = 600_000;
const ADA = 1_000_000n;
const TOKEN_NAME_HEX = "435545"; // "CUE"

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

describe.skipIf(!canRun)("Phase 2 approval_policy on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet;
    kA: string; kB: string; kC: string;
    addrA: string;
    payee: string;
    admin: NativeAdmin;
    settingsUtxo: UTxO;
    walletDeployment: TeamWalletDeployment;
    walletUtxo: UTxO;
    policy: PayrollPolicy;
    baseDatum: WalletDatum;
    periodState: SpendingPeriodState;
    tokenUnit: string;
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
    payer: MeshWallet,
  ): Promise<string> {
    const built: BuiltTx = await s.builder.build(parts, { payer });
    await built.sign({ signers });
    await built.submit();
    const hash = built.txHash;
    await waitForTx(s.provider, hash);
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

  async function attemptSpend(input: {
    lovelace: bigint;
    tokens?: bigint;
    signers: string[];
    signerWallets: MeshWallet[];
  }): Promise<void> {
    const { validFrom, validUntil } = await spendWindow();
    const nextState = advanceSpendingPeriodState(s.periodState, input.lovelace, validFrom, WEEK_MS);
    const amount = [
      { unit: "lovelace", quantity: input.lovelace.toString() },
      ...(input.tokens !== undefined
        ? [{ unit: s.tokenUnit, quantity: input.tokens.toString() }]
        : []),
    ];
    await buildAndSubmit(
      spendTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        settingsUtxo: s.settingsUtxo,
        datum: datumWithState(nextState),
        signers: input.signers,
        spenderScripts: s.policy.scripts,
        validFrom,
        validUntil,
        payout: { address: s.payee, amount },
      }),
      input.signerWallets,
      s.wA,
    );
    s.periodState = nextState;
    s.walletUtxo = await fetchWalletUtxo();
  }

  beforeAll(async () => {
    s.provider = new YaciProvider(indexerUrl, adminUrl);
    const a = brewedWallet(s.provider);
    const b = brewedWallet(s.provider);
    const c = brewedWallet(s.provider);
    const payee = brewedWallet(s.provider);
    s.wA = a.wallet; s.wB = b.wallet; s.wC = c.wallet;
    await Promise.all([s.wA.init(), s.wB.init(), s.wC.init(), payee.wallet.init()]);
    s.kA = await keyHashOf(s.wA);
    s.kB = await keyHashOf(s.wB);
    s.kC = await keyHashOf(s.wC);
    s.addrA = await s.wA.getChangeAddress();
    s.payee = await payee.wallet.getChangeAddress();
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
    const tokenScript: NativeScript = { type: "sig", keyHash: s.kA };
    s.tokenUnit = resolveNativeScriptHash(tokenScript) + TOKEN_NAME_HEX;
    (s as { tokenScript: NativeScript }).tokenScript = tokenScript;
  }, TIMEOUT);

  it("deploys wallet with period+approval spenders, funds ADA and tokens", async () => {
    await buildAndSubmit(registerNativeAdminParts(s.admin, [s.kA, s.kB]), [s.wA, s.wB], s.wA);

    const settingsSeed = (await s.wA.getUtxos())[0];
    const settingsDeployment: TeamSettingsDeployment = teamSettingsDeployment(
      { txHash: settingsSeed.input.txHash, outputIndex: settingsSeed.input.outputIndex },
      s.admin,
      0,
    );
    await buildAndSubmit(
      launchTeamSettingsParts({
        deployment: settingsDeployment,
        seedUtxo: settingsSeed,
        signers: [s.kA, s.kB],
        networkId: 0,
      }),
      [s.wA, s.wB],
      s.wA,
    );
    const ref = teamSettingsRefFor(settingsDeployment, 0);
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
    const tokenPolicyId = s.tokenUnit.slice(0, 56);
    s.policy = payrollWalletPolicy(s.walletDeployment, {
      weeklyMaxLovelace: 100n * ADA,
      approvalTiers: [
        lovelaceTier(10n * ADA, [s.kB, s.kC]),
        tokenTier(tokenPolicyId, TOKEN_NAME_HEX, 50n, [s.kC]),
      ],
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
      s.wA,
    );
    s.walletUtxo = await fetchWalletUtxo();

    await buildAndSubmit(
      depositTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        datum: s.baseDatum,
        deposit: [{ unit: "lovelace", quantity: (1000n * ADA).toString() }],
      }),
      [s.wA],
      s.wA,
    );
    s.walletUtxo = await fetchWalletUtxo();

    // Mint 200 CUE tokens (native sig policy of A) and deposit them.
    const tokenScript = (s as { tokenScript: NativeScript }).tokenScript;
    await buildAndSubmit(
      [
        mint.native({ script: tokenScript, assets: { [TOKEN_NAME_HEX]: 200n } }),
        output({
          address: s.addrA,
          value: { lovelace: 2_000_000n, [s.tokenUnit]: 200n },
        }),
      ],
      [s.wA],
      s.wA,
    );
    await buildAndSubmit(
      depositTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        datum: s.baseDatum,
        deposit: [{ unit: s.tokenUnit, quantity: "200" }],
      }),
      [s.wA],
      s.wA,
    );
    s.walletUtxo = await fetchWalletUtxo();
    expect(
      s.walletUtxo.output.amount.some(
        (a) => a.unit === s.tokenUnit && a.quantity === "200",
      ),
    ).toBe(true);
  }, TIMEOUT);

  it("below-tier spend needs only the floor quorum", async () => {
    await attemptSpend({ lovelace: 5n * ADA, signers: [s.kA, s.kB], signerWallets: [s.wA, s.wB] });
  }, TIMEOUT);

  it("above lovelace tier without checker C is refused on-chain", async () => {
    await expect(
      attemptSpend({ lovelace: 15n * ADA, signers: [s.kA, s.kB], signerWallets: [s.wA, s.wB] }),
    ).rejects.toThrow();
  }, TIMEOUT);

  it("above lovelace tier with both checkers succeeds", async () => {
    await attemptSpend({
      lovelace: 15n * ADA,
      signers: [s.kA, s.kB, s.kC],
      signerWallets: [s.wA, s.wB, s.wC],
    });
  }, TIMEOUT);

  it("native-token tier: missing checker C refused, C signing succeeds", async () => {
    await expect(
      attemptSpend({
        lovelace: 2n * ADA,
        tokens: 100n,
        signers: [s.kA, s.kB],
        signerWallets: [s.wA, s.wB],
      }),
    ).rejects.toThrow();

    await attemptSpend({
      lovelace: 2n * ADA,
      tokens: 100n,
      signers: [s.kA, s.kC],
      signerWallets: [s.wA, s.wC],
    });
    const payeeUtxos = await s.provider.fetchAddressUTxOs(s.payee);
    const tokenQty = payeeUtxos.reduce(
      (sum, u) =>
        sum +
        u.output.amount
          .filter((a) => a.unit === s.tokenUnit)
          .reduce((x, a) => x + BigInt(a.quantity), 0n),
      0n,
    );
    expect(tokenQty).toBeGreaterThanOrEqual(100n);
  }, TIMEOUT);
});
