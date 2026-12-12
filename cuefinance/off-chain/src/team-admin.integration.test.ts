import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  applyParts as settingsApplyParts,
  proposeParts as settingsProposeParts,
  proposalTiming,
  SETTINGS_TOKEN_NAME,
  walletCloseParts,
  walletConfigToData,
  walletDepositParts,
  walletSpendParts,
} from "@contracts-library/meshjs";
import {
  deserializeAddress,
  guard,
  MeshWallet,
  output,
  referenceInput,
  TxBuilder,
  YaciProvider,
  type BuiltTx,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { findSettingsUtxo } from "./contract.js";
import {
  createNativeAdmin,
  nativeAdminAuthorizationParts,
  nativeAdminCredential,
  registerNativeAdminParts,
  type NativeAdmin,
} from "./native-admin.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime } from "./settings.js";
import {
  closePlutusWalletParts,
  mintPlutusWalletParts,
  plutusWalletAddress,
  plutusWalletDeployment,
  plutusWalletScript,
  registerTeamAdminParts,
  teamAdminScript,
  updatePlutusWalletParts,
  type PlutusWalletDeployment,
} from "./team-admin.js";
import {
  launchTeamSettingsParts,
  decodeTeamSettingsUtxo,
  teamSettingsDeployment,
  teamSettingsRefFor,
  teamSettingsScript,
  type TeamSettingsDeployment,
} from "./team-settings.js";

// Phase 2c exit test (team_admin Plutus authorizer) on a Yaci devnet:
// a plutus-admin wallet mints/updates under the settings threshold,
// members rotate LIVE via Settings propose→apply (native genesis quorum
// authorizes the settings change; the plutus admin reads the new config),
// the removed member's signature stops counting for spends and updates,
// and Close demands the stricter close_threshold (3) — 2 signatures are
// refused on-chain, all 3 new members close it.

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

describe.skipIf(!canRun)("Phase 2c team_admin on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet; wD: MeshWallet;
    kA: string; kB: string; kC: string; kD: string;
    addrA: string;
    payee: string;
    oldAdmin: NativeAdmin;
    settingsDep: TeamSettingsDeployment;
    settingsUtxo: UTxO;
    dep: PlutusWalletDeployment;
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
    await built.submit();
    const hash = built.txHash;
    await waitForTx(s.provider, hash, s.addrA);
    return hash;
  }

  async function fetchSettingsUtxo(): Promise<UTxO> {
    const ref = teamSettingsRefFor(s.settingsDep, 0);
    return poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined,
    );
  }

  async function fetchWalletUtxo(): Promise<UTxO> {
    const { address, walletHash } = plutusWalletAddress(s.dep, 0);
    const unit = walletHash + s.dep.walletTokenName;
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
    s.configOld = { members: [s.kA, s.kB, s.kC], threshold: 2 };
    s.configNew = { members: [s.kA, s.kB, s.kD], threshold: 2 };
  }, TIMEOUT);

  it("mints a plutus-admin wallet under the threshold quorum and funds it", async () => {
    await buildAndSubmit(registerNativeAdminParts(s.oldAdmin, [s.kA, s.kB]), [s.wA, s.wB]);

    const settingsSeed = (await s.wA.getUtxos())[0];
    s.settingsDep = teamSettingsDeployment(
      { txHash: settingsSeed.input.txHash, outputIndex: settingsSeed.input.outputIndex },
      s.oldAdmin,
      0,
    );
    await buildAndSubmit(
      launchTeamSettingsParts({
        deployment: s.settingsDep,
        seedUtxo: settingsSeed,
        signers: [s.kA, s.kB],
        networkId: 0,
      }),
      [s.wA, s.wB],
    );
    s.settingsUtxo = await fetchSettingsUtxo();
    const ref = teamSettingsRefFor(s.settingsDep, 0);

    const walletSeed = (await s.wA.getUtxos())[0];
    s.dep = plutusWalletDeployment({
      seedUtxo: walletSeed.input,
      settingsPolicy: ref.policyId,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      closeThreshold: 3,
    });
    const adminScript = teamAdminScript({
      settingsPolicy: ref.policyId,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: s.dep.walletTokenName,
      closeThreshold: 3,
    });
    await buildAndSubmit(registerTeamAdminParts(adminScript), [s.wA]);

    await buildAndSubmit(
      mintPlutusWalletParts({
        deployment: s.dep,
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
        script: plutusWalletScript(s.dep),
        walletUtxo: s.walletUtxo,
        datum: EMPTY,
        deposit: [{ unit: "lovelace", quantity: (50n * ADA).toString() }],
      }),
      [s.wA],
    );
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("updates permissions under the threshold quorum", async () => {
    await buildAndSubmit(
      updatePlutusWalletParts({
        deployment: s.dep,
        config: s.configOld,
        settingsUtxo: s.settingsUtxo,
        signers: [s.kA, s.kB],
        walletUtxo: s.walletUtxo,
        newDatum: EMPTY,
      }),
      [s.wA, s.wB],
    );
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("rotates members LIVE via settings (C out, D in) under genesis native quorum", async () => {
    const decoded = decodeTeamSettingsUtxo(s.settingsUtxo);
    expect([...decoded.config.members].sort()).toEqual([...s.configOld.members].sort());
    expect(decoded.config.threshold).toBe(2);
    const validFrom = await chainTime(s.provider);
    const timing = { validFrom, applyDelay: s.settingsDep.applyDelay, ttlMs: 3_000 };
    await buildAndSubmit(
      [
        ...settingsProposeParts({
          ...timing,
          script: teamSettingsScript(s.settingsDep),
          settingsUtxo: s.settingsUtxo,
          datum: decoded.datum,
          newValue: walletConfigToData(s.configNew),
          proposeAuth: nativeAdminCredential(s.oldAdmin),
          authorizer: { manual: true },
        }),
        ...nativeAdminAuthorizationParts(s.oldAdmin, [s.kA, s.kB]),
      ],
      [s.wA, s.wB],
    );
    await waitUntil(s.provider, proposalTiming(timing).nextApply);
    s.settingsUtxo = await fetchSettingsUtxo();
    const pending = decodeTeamSettingsUtxo(s.settingsUtxo);
    await buildAndSubmit(
      [
        ...settingsApplyParts({
          script: teamSettingsScript(s.settingsDep),
          settingsUtxo: s.settingsUtxo,
          datum: pending.datum,
          validFrom: await chainTime(s.provider),
          applyAuth: nativeAdminCredential(s.oldAdmin),
          authorizer: { manual: true },
        }),
        ...nativeAdminAuthorizationParts(s.oldAdmin, [s.kA, s.kB]),
      ],
      [s.wA, s.wB],
    );
    s.settingsUtxo = await fetchSettingsUtxo();
    const final = decodeTeamSettingsUtxo(s.settingsUtxo);
    expect([...final.config.members].sort()).toEqual([...s.configNew.members].sort());
    expect(final.config.threshold).toBe(2);
  }, TIMEOUT);

  it("spends under the new quorum; removed member C no longer counts", async () => {
    const spendParts = (signers: string[]) =>
      walletSpendParts({
        script: plutusWalletScript(s.dep),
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

  it("updates under the new quorum (team_admin reads live config)", async () => {
    await buildAndSubmit(
      updatePlutusWalletParts({
        deployment: s.dep,
        config: s.configNew,
        settingsUtxo: s.settingsUtxo,
        signers: [s.kA, s.kD],
        walletUtxo: s.walletUtxo,
        newDatum: EMPTY,
      }),
      [s.wA, s.wD],
    );
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("Close refuses threshold-only quorum, then succeeds with all 3 new members", async () => {
    const adminScript = teamAdminScript({
      settingsPolicy: s.dep.settingsPolicy,
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: s.dep.walletTokenName,
      closeThreshold: 3,
    });
    const rawClose = (signerHashes: string[]) => [
      ...walletCloseParts({
        script: plutusWalletScript(s.dep),
        walletTokenName: s.dep.walletTokenName,
        walletUtxo: s.walletUtxo,
        admin: { kind: "script", hash: s.dep.adminHash },
        authorizer: { scriptCbor: adminScript.code },
      }),
      referenceInput({ utxo: s.settingsUtxo }),
      ...signerHashes.map((keyHash) => guard.pubKey({ keyHash })),
      output({ address: s.addrA, value: { lovelace: 2_000_000n } }),
    ];
    await expect(
      (async () => {
        const built = await s.builder.build(rawClose([s.kA, s.kB]), { payer: s.wA });
        await built.sign({ signers: [s.wA, s.wB] });
        await built.submit();
        return built.txHash;
      })(),
    ).rejects.toThrow();

    await buildAndSubmit(
      [
        ...closePlutusWalletParts({
          deployment: s.dep,
          config: s.configNew,
          settingsUtxo: s.settingsUtxo,
          signers: [s.kA, s.kB, s.kD],
          walletUtxo: s.walletUtxo,
        }),
        output({ address: s.addrA, value: { lovelace: 2_000_000n } }),
      ],
      [s.wA, s.wB, s.wD],
    );
    const { address, walletHash } = plutusWalletAddress(s.dep, 0);
    const unit = walletHash + s.dep.walletTokenName;
    await poll(
      async () =>
        (await s.provider.fetchAddressUTxOs(address)).some((u) =>
          u.output.amount.some((a) => a.unit === unit),
        ),
      (present) => !present,
    );
  }, TIMEOUT);
});
