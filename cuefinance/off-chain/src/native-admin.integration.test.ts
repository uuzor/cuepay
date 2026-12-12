import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  SETTINGS_TOKEN_NAME,
  walletCloseParts,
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
import {
  assertConfigMirrorsAdmin,
  createNativeAdmin,
  nativeAdminAuthorizationParts,
  nativeAdminCredential,
  registerNativeAdminParts,
  summarizeAdminAction,
  type NativeAdmin,
} from "./native-admin.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { chainTime } from "./settings.js";
import {
  applyTeamConfigParts,
  decodeTeamSettingsUtxo,
  launchTeamSettingsParts,
  proposeTeamConfigParts,
  teamSettingsDeployment,
  teamSettingsRefFor,
  type TeamSettingsDeployment,
} from "./team-settings.js";
import {
  closeTeamWalletParts,
  mintTeamWalletParts,
  teamWalletAddress,
  teamWalletDeployment,
  teamWalletScript,
  updateTeamWalletParts,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// Phase 0 exit test against a real local devnet (Yaci DevKit): the native
// M-of-N admin is registered, governs a Team Settings instance and a smart
// wallet, and a single member signature CANNOT close/drain the wallet
// while a quorum can update and close it. Gated like the other suites:
// runs only when INDEXER_URL points at a live devnet; no blueprint needed
// (the wallet/settings scripts ship precompiled in the library).

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";
const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const TIMEOUT = 600_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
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

describe.skipIf(!canRun)("Phase 0 native admin on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet;
    wB: MeshWallet;
    wC: MeshWallet;
    kA: string; kB: string; kC: string;
    addrA: string;
    admin: NativeAdmin;
    settingsDeployment: TeamSettingsDeployment;
    settingsUtxo: UTxO;
    walletDeployment: TeamWalletDeployment;
    walletUtxo: UTxO;
  } = {} as never;

  async function signAndSubmit(
    built: BuiltTx,
    signers: MeshWallet[],
  ): Promise<string> {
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

  // The faucet POST resolves only once its tx is in a block, and that can
  // occasionally take >60s; retry with a bounded request and check the
  // indexer directly (Mesh provider reads can be cache-stale after topup).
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
        // Faucet inclusion can be slow; the count check above retries.
      }
      await wait(2_000);
    }
    throw new Error(`faucet topup to ${address} never reached ${want} UTxOs`);
  }

  beforeAll(async () => {
    console.log("[p0] beforeAll: provider + wallets");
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
    console.log("[p0] beforeAll: funding A (3 UTxOs)");
    await topupUntil(s.addrA, 10_000, 3);
    console.log("[p0] beforeAll: funding B, C");
    for (const w of [s.wB, s.wC]) {
      await topupUntil(await w.getChangeAddress(), 100, 1);
    }
    console.log("[p0] beforeAll: resolving network");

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

  it("rejects a withdraw-0 from the unregistered native credential (phase 1)", async () => {
    const parts = nativeAdminAuthorizationParts(s.admin, [s.kA, s.kB]);
    const attempt = async () => {
      await buildAndSubmit(parts, [s.wA, s.wB]);
    };
    await expect(attempt()).rejects.toThrow();
  }, TIMEOUT);

  it("registers the native credential under a quorum signature", async () => {
    // Registration tx: certificate + signer guards only — a withdraw-0 for
    // the same credential in the same tx is refused (account not yet live).
    const parts = registerNativeAdminParts(s.admin, [s.kA, s.kB]);
    await buildAndSubmit(parts, [s.wA, s.wB]);
  }, TIMEOUT);

  it("launches Team Settings under the native quorum", async () => {
    const seed = (await s.wA.getUtxos())[0];
    s.settingsDeployment = teamSettingsDeployment(
      { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
      s.admin,
      0,
    );
    const parts = launchTeamSettingsParts({
      deployment: s.settingsDeployment,
      seedUtxo: seed,
      signers: [s.kA, s.kB],
      networkId: 0,
    });
    await buildAndSubmit(parts, [s.wA, s.wB]);

    const ref = teamSettingsRefFor(s.settingsDeployment, 0);
    const utxo = await poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined,
    );
    s.settingsUtxo = utxo;
    const decoded = decodeTeamSettingsUtxo(utxo);
    expect(decoded.config).toEqual({ members: s.admin.members, threshold: 2 });
    assertConfigMirrorsAdmin(decoded.config, s.admin);
  }, TIMEOUT);

  it("mints a smart wallet whose admin is the native script", async () => {
    const seed = (await s.wA.getUtxos())[0];
    const ref = teamSettingsRefFor(s.settingsDeployment, 0);
    s.walletDeployment = teamWalletDeployment(
      {
        seedUtxo: seed.input,
        settingsPolicy: ref.policyId,
        settingsTokenName: SETTINGS_TOKEN_NAME,
        walletTokenName: WALLET_TOKEN_NAME,
      },
      s.admin,
    );
    const parts = mintTeamWalletParts({
      deployment: s.walletDeployment,
      signers: [s.kA, s.kB],
      seedUtxo: seed,
      datum: { spenders: [], depositors: [] },
      networkId: 0,
    });
    await buildAndSubmit(parts, [s.wA, s.wB]);
    s.walletUtxo = await fetchWalletUtxo();
    expect(s.walletUtxo).toBeDefined();
  }, TIMEOUT);

  it("rejects Close with only one member signature (the drain)", async () => {
    // Raw library parts + a lone native withdrawal: exactly what a rogue
    // single member could assemble. The ledger must refuse it because the
    // native script needs 2-of-3 signatures.
    const parts = [
      ...walletCloseParts({
        script: teamWalletScript(s.walletDeployment),
        walletTokenName: WALLET_TOKEN_NAME,
        walletUtxo: s.walletUtxo,
        admin: nativeAdminCredential(s.admin),
        authorizer: { manual: true },
      }),
      ...nativeAdminAuthorizationParts(s.admin, [s.kA]),
      output({ address: s.addrA, value: { lovelace: 2_000_000n } }),
    ];
    const attempt = async () => {
      await buildAndSubmit(parts, [s.wA]);
    };
    await expect(attempt()).rejects.toThrow();
    // Wallet untouched: same UTxO still there.
    expect(await fetchWalletUtxo()).toBeDefined();
  }, TIMEOUT);

  it("updates permissions under a quorum signature", async () => {
    const parts = updateTeamWalletParts({
      deployment: s.walletDeployment,
      signers: [s.kA, s.kB],
      walletUtxo: s.walletUtxo,
      newDatum: { spenders: [], depositors: [] },
    });
    await buildAndSubmit(parts, [s.wA, s.wB]);
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("proposes and applies a mirror-preserving config change under quorum", async () => {
    const decoded = decodeTeamSettingsUtxo(s.settingsUtxo);
    const reversed = {
      members: [...s.admin.members].reverse(),
      threshold: s.admin.threshold,
    };
    const { parts, applyAfter } = proposeTeamConfigParts({
      deployment: s.settingsDeployment,
      signers: [s.kA, s.kB],
      settingsUtxo: s.settingsUtxo,
      datum: decoded.datum,
      currentConfig: decoded.config,
      newConfig: reversed,
      validFrom: await chainTime(s.provider),
      ttlMs: 3_000,
    });
    await buildAndSubmit(parts, [s.wA, s.wB]);

    await waitUntil(s.provider, applyAfter);
    const ref = teamSettingsRefFor(s.settingsDeployment, 0);
    s.settingsUtxo = (await poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined && u.output.plutusData !== undefined,
    ))!;
    const decodedPending = decodeTeamSettingsUtxo(s.settingsUtxo);
    expect(decodedPending.pending).toEqual(reversed);

    const apply = applyTeamConfigParts({
      deployment: s.settingsDeployment,
      signers: [s.kA, s.kB],
      settingsUtxo: s.settingsUtxo,
      datum: decodedPending.datum,
      validFrom: await chainTime(s.provider),
    });
    await buildAndSubmit(apply, [s.wA, s.wB]);

    s.settingsUtxo = (await poll(
      () => findSettingsUtxo(s.provider, ref),
      (u): u is UTxO => u !== undefined,
    ))!;
    const decodedFinal = decodeTeamSettingsUtxo(s.settingsUtxo);
    assertConfigMirrorsAdmin(decodedFinal.config, s.admin);
    expect(decodedFinal.pending).toBeNull();
  }, TIMEOUT);

  it("closes the wallet under a quorum signature (and only then)", async () => {
    console.log(
      summarizeAdminAction({
        action: "close-wallet",
        subjectLabel: "P0 test wallet",
        admin: s.admin,
        signers: [s.kA, s.kB],
        destinations: [{ address: s.addrA, amount: "remaining wallet value" }],
      }),
    );
    const parts = [
      ...closeTeamWalletParts({
        deployment: s.walletDeployment,
        signers: [s.kA, s.kB],
        walletUtxo: s.walletUtxo,
      }),
      output({ address: s.addrA, value: { lovelace: 2_000_000n } }),
    ];
    await buildAndSubmit(parts, [s.wA, s.wB]);
    const { address, walletHash } = teamWalletAddress(s.walletDeployment, 0);
    const unit = walletHash + WALLET_TOKEN_NAME;
    await poll(
      async () =>
        (await s.provider.fetchAddressUTxOs(address)).some((u) =>
          u.output.amount.some((a) => a.unit === unit),
        ),
      (present) => !present,
    );
  }, TIMEOUT);
});
