import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  closeParts as settingsCloseParts,
  proposeParts as settingsProposeParts,
  settingsDatumToData,
  SETTINGS_TOKEN_NAME,
  walletConfigToData,
  walletDepositParts,
  walletSpendParts,
} from "@contracts-library/meshjs";
import {
  deserializeAddress,
  guard,
  MeshWallet,
  mint,
  output,
  referenceInput,
  resolveNativeScriptHash,
  TxBuilder,
  YaciProvider,
  type BuiltTx,
  type NativeScript,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { findSettingsUtxo } from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime } from "./settings.js";
import {
  applyPlutusSettingsParts,
  closePlutusSettingsParts,
  launchPlutusSettingsParts,
  plutusSettingsDeployment,
  plutusSettingsRefFor,
  plutusSettingsScript,
  proposePlutusSettingsParts,
  registerSettingsAdminParts,
  settingsAdminScript,
  type PlutusSettingsDeployment,
} from "./settings-admin.js";
import {
  closePlutusWalletParts,
  mintPlutusWalletParts,
  plutusWalletAddress,
  plutusWalletDeployment,
  plutusWalletScript,
  registerTeamAdminParts,
  teamAdminScript,
  type PlutusWalletDeployment,
} from "./team-admin.js";
import { decodeTeamSettingsUtxo } from "./team-settings.js";

// P2c completion (branch) on a Yaci devnet: a Team Settings instance whose
// propose/apply/close auths are the Plutus `settings_admin` authorizer —
// launched by its declared genesis quorum, rotating members by itself
// (propose/apply authorized by the CURRENT quorum, no genesis native
// script involved), with Close demanding the stricter close_threshold.
// A plutus-admin wallet on this settings instance follows the rotation.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";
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

describe.skipIf(!canRun)("P2c settings_admin (plutus-governed settings) on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet; wD: MeshWallet; wX: MeshWallet;
    kA: string; kB: string; kC: string; kD: string; kX: string;
    addrA: string;
    addrX: string;
    payee: string;
    settingsDep: PlutusSettingsDeployment;
    settingsUtxo: UTxO;
    walletDep: PlutusWalletDeployment;
    walletUtxo: UTxO;
    configOld: { members: string[]; threshold: number };
    configNew: { members: string[]; threshold: number };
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
    try {
      await built.submit();
    } catch (e) {
      // Mesh submit can report an ambiguous refusal for a tx that actually
      // landed (slow devnet ACK). If the tx is on chain, treat as success.
      try {
        await waitForTx(s.provider, built.txHash, undefined, 30_000);
        console.log("[settings-admin] submit reported failure but tx landed:", built.txHash);
        return built.txHash;
      } catch {
        throw e;
      }
    }
    const hash = built.txHash;
    await waitForTx(s.provider, hash, s.addrA);
    return hash;
  }

  async function fetchSettingsUtxo(): Promise<UTxO> {
    const ref = plutusSettingsRefFor(s.settingsDep, 0);
    return poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined,
    );
  }

  async function fetchWalletUtxo(): Promise<UTxO> {
    const { address, walletHash } = plutusWalletAddress(s.walletDep, 0);
    const unit = walletHash + s.walletDep.walletTokenName;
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

  beforeAll(async () => {
    s.provider = new YaciProvider(indexerUrl, adminUrl);
    const a = brewedWallet(s.provider);
    const b = brewedWallet(s.provider);
    const c = brewedWallet(s.provider);
    const d = brewedWallet(s.provider);
    const payee = brewedWallet(s.provider);
    const x = brewedWallet(s.provider);
    s.wA = a.wallet; s.wB = b.wallet; s.wC = c.wallet; s.wD = d.wallet; s.wX = x.wallet;
    await Promise.all([s.wA.init(), s.wB.init(), s.wC.init(), s.wD.init(), payee.wallet.init(), s.wX.init()]);
    s.kA = await keyHashOf(s.wA);
    s.kB = await keyHashOf(s.wB);
    s.kC = await keyHashOf(s.wC);
    s.kD = await keyHashOf(s.wD);
    s.kX = await keyHashOf(s.wX);
    s.addrA = await s.wA.getChangeAddress();
    s.addrX = await s.wX.getChangeAddress();
    s.payee = await payee.wallet.getChangeAddress();
    await topupUntil(s.addrA, 10_000, 3);
    for (const w of [s.wB, s.wC, s.wD]) {
      await topupUntil(await w.getChangeAddress(), 100, 1);
    }
    await topupUntil(s.addrX, 10, 1);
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
    s.configOld = { members: [s.kA, s.kB, s.kC], threshold: 2 };
    s.configNew = { members: [s.kA, s.kB, s.kD], threshold: 2 };
  }, TIMEOUT);

  it("launches a plutus-governed Team Settings by its declared genesis quorum", async () => {
    await buildAndSubmit(registerSettingsAdminParts(settingsAdminScript(3)), [s.wA]);
    // Seed AFTER registration: the register tx may have spent the wallet's
    // first UTxO as funding, so a pre-captured seed would already be spent.
    const seed = (await s.wA.getUtxos())[0];
    s.settingsDep = plutusSettingsDeployment({
      seedUtxo: seed.input,
      closeThreshold: 3,
      applyDelay: 0,
    });
    await buildAndSubmit(
      launchPlutusSettingsParts({
        deployment: s.settingsDep,
        seedUtxo: seed,
        config: s.configOld,
        signers: [s.kA, s.kB],
        networkId: 0,
      }),
      [s.wA, s.wB],
    );
    s.settingsUtxo = await fetchSettingsUtxo();
    const decoded = decodeTeamSettingsUtxo(s.settingsUtxo);
    expect([...decoded.config.members].sort()).toEqual([...s.configOld.members].sort());
  }, TIMEOUT);

  it("rejects fake-reference config substitution (regression: 96.5% extraction pre-fix)", async () => {
    // Attacker mints their own "settings"-named token whose datum claims
    // config {members:[attacker], threshold:1}, then attaches it as a
    // reference input to a propose rotating the GENUINE instance to the
    // attacker config. Pre-fix, settings_admin read the config from the
    // reference input (name-matched, any policy) and accepted the
    // attacker's lone signature — full wallet drain followed. Post-fix the
    // config comes only from the spent subject Settings UTxO.
    const fakeScript: NativeScript = { type: "sig", keyHash: s.kX };
    const fakePolicy = resolveNativeScriptHash(fakeScript);
    const fakeUnit = fakePolicy + SETTINGS_TOKEN_NAME;
    const fakeDatum = settingsDatumToData({
      current: walletConfigToData({ members: [s.kX], threshold: 1 }),
      next: null,
      nextApply: null,
    });
    const fakeBuilt = await s.builder.build(
      [
        mint.native({ script: fakeScript, assets: { [SETTINGS_TOKEN_NAME]: 1n } }),
        output({
          address: s.addrX,
          value: { lovelace: 2n * ADA, [fakeUnit]: 1n },
          datum: { type: "inline", data: fakeDatum },
        }),
      ],
      { payer: s.wX },
    );
    await fakeBuilt.sign({ signers: [s.wX] });
    await fakeBuilt.submit();
    await waitForTx(s.provider, fakeBuilt.txHash, s.addrX);
    const fakeTx = fakeBuilt.txHash;
    const fakeUtxo = (await s.provider.fetchUTxOs(fakeTx)).find(
      (u) => u.output.address === s.addrX && u.output.amount.some((a) => a.unit === fakeUnit),
    );
    expect(fakeUtxo).toBeDefined();

    const decoded = decodeTeamSettingsUtxo(s.settingsUtxo);
    const adminScript = settingsAdminScript(3);
    const attempt = async () => {
      const parts = [
        ...settingsProposeParts({
          validFrom: await chainTime(s.provider),
          applyDelay: s.settingsDep.applyDelay,
          ttlMs: 3_000,
          script: plutusSettingsScript(s.settingsDep),
          settingsUtxo: s.settingsUtxo,
          datum: decoded.datum,
          newValue: walletConfigToData({ members: [s.kX], threshold: 1 }),
          proposeAuth: { kind: "script", hash: s.settingsDep.adminHash },
          authorizer: { scriptCbor: adminScript.code },
        }),
        referenceInput({ utxo: fakeUtxo! }),
        guard.pubKey({ keyHash: s.kX }),
      ];
      const built = await s.builder.build(parts, { payer: s.wX });
      await built.sign({ signers: [s.wX] });
      await built.submit();
      return built.txHash;
    };
    await expect(attempt()).rejects.toThrow();
    // Genuine config is untouched.
    const after = decodeTeamSettingsUtxo(await fetchSettingsUtxo());
    expect([...after.config.members].sort()).toEqual([...s.configOld.members].sort());
  }, TIMEOUT);

  it("mints + funds a plutus-admin wallet on this settings instance", async () => {
    const walletSeed = (await s.wA.getUtxos())[0];
    s.walletDep = plutusWalletDeployment({
      seedUtxo: walletSeed.input,
      settingsPolicy: s.settingsDep.settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      closeThreshold: 3,
    });
    const adminScript = teamAdminScript({
      settingsPolicy: s.settingsDep.settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: s.walletDep.walletTokenName,
      closeThreshold: 3,
    });
    await buildAndSubmit(registerTeamAdminParts(adminScript), [s.wA]);
    await buildAndSubmit(
      mintPlutusWalletParts({
        deployment: s.walletDep,
        config: s.configOld,
        settingsUtxo: s.settingsUtxo,
        signers: [s.kA, s.kB],
        seedUtxo: walletSeed,
        datum: EMPTY,
      }),
      [s.wA, s.wB],
    );
    s.walletUtxo = await fetchWalletUtxo();
    await buildAndSubmit(
      walletDepositParts({
        script: plutusWalletScript(s.walletDep),
        walletUtxo: s.walletUtxo,
        datum: EMPTY,
        deposit: [{ unit: "lovelace", quantity: (50n * ADA).toString() }],
      }),
      [s.wA],
    );
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("rotates members by the settings instance itself (no native quorum involved)", async () => {
    const decoded = decodeTeamSettingsUtxo(s.settingsUtxo);
    const { parts, applyAfter } = proposePlutusSettingsParts({
      deployment: s.settingsDep,
      settingsUtxo: s.settingsUtxo,
      datum: decoded.datum,
      config: decoded.config,
      newConfig: s.configNew,
      validFrom: await chainTime(s.provider),
      signers: [s.kA, s.kB],
      ttlMs: 3_000,
    });
    await buildAndSubmit(parts, [s.wA, s.wB]);
    await waitUntil(s.provider, applyAfter);
    s.settingsUtxo = await fetchSettingsUtxo();
    const pending = decodeTeamSettingsUtxo(s.settingsUtxo);
    await buildAndSubmit(
      applyPlutusSettingsParts({
        deployment: s.settingsDep,
        settingsUtxo: s.settingsUtxo,
        datum: pending.datum,
        config: pending.config,
        validFrom: await chainTime(s.provider),
        signers: [s.kA, s.kB],
      }),
      [s.wA, s.wB],
    );
    s.settingsUtxo = await fetchSettingsUtxo();
    const final = decodeTeamSettingsUtxo(s.settingsUtxo);
    expect([...final.config.members].sort()).toEqual([...s.configNew.members].sort());
  }, TIMEOUT);

  it("wallet spends follow the rotated config (D counts, C does not)", async () => {
    const spendParts = (signers: string[]) =>
      walletSpendParts({
        script: plutusWalletScript(s.walletDep),
        walletUtxo: s.walletUtxo,
        settingsUtxo: s.settingsUtxo,
        datum: EMPTY,
        payoutAddress: s.payee,
        payoutAmount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
        changeAmount: s.walletUtxo.output.amount.map((a) =>
          a.unit === "lovelace"
            ? { unit: a.unit, quantity: (BigInt(a.quantity) - ADA).toString() }
            : a,
        ),
        signers,
      });
    await expect(
      (async () => {
        const built = await s.builder.build(spendParts([s.kA, s.kC]), { payer: s.wA });
        await built.sign({ signers: [s.wA, s.wC] });
        await built.submit();
        return built.txHash;
      })(),
    ).rejects.toThrow();

    await buildAndSubmit(spendParts([s.kA, s.kD]), [s.wA, s.wD]);
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("settings Close needs close_threshold (3), then wallet + settings close", async () => {
    const adminScript = settingsAdminScript(3);
    await expect(
      (async () => {
        const parts = [
          ...settingsCloseParts({
            script: plutusSettingsScript(s.settingsDep),
            settingsUtxo: s.settingsUtxo,
            applyAuth: { kind: "script", hash: s.settingsDep.adminHash },
            authorizer: { scriptCbor: adminScript.code },
          }),
          guard.pubKey({ keyHash: s.kA }),
          guard.pubKey({ keyHash: s.kB }),
        ];
        const built = await s.builder.build(parts, { payer: s.wA });
        await built.sign({ signers: [s.wA, s.wB] });
        await built.submit();
        return built.txHash;
      })(),
    ).rejects.toThrow();

    await buildAndSubmit(
      [
        ...closePlutusWalletParts({
          deployment: s.walletDep,
          config: s.configNew,
          settingsUtxo: s.settingsUtxo,
          signers: [s.kA, s.kB, s.kD],
          walletUtxo: s.walletUtxo,
        }),
        output({ address: s.addrA, value: { lovelace: 2_000_000n } }),
      ],
      [s.wA, s.wB, s.wD],
    );
    const { address, walletHash } = plutusWalletAddress(s.walletDep, 0);
    const unit = walletHash + s.walletDep.walletTokenName;
    await poll(
      async () =>
        (await s.provider.fetchAddressUTxOs(address)).some((u) =>
          u.output.amount.some((a) => a.unit === unit),
        ),
      (present) => !present,
    );

    await buildAndSubmit(
      closePlutusSettingsParts({
        deployment: s.settingsDep,
        settingsUtxo: s.settingsUtxo,
        config: s.configNew,
        signers: [s.kA, s.kB, s.kD],
      }),
      [s.wA, s.wB, s.wD],
    );
    const ref = plutusSettingsRefFor(s.settingsDep, 0);
    await poll(
      async () => findSettingsUtxo(s.provider, ref),
      (u) => u === undefined,
    );
  }, TIMEOUT);
});
