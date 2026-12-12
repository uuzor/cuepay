import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import {
  deserializeAddress,
  MeshWallet,
  TxBuilder,
  validity,
  YaciProvider,
  type BuiltTx,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { findSettingsUtxo } from "./contract.js";
import {
  claimInvoiceEscrowParts,
  invoiceEscrowAddress,
  invoiceEscrowDatum,
  invoiceEscrowLockOutput,
  invoiceEscrowScript,
  refundInvoiceEscrowParts,
} from "./invoice-escrow.js";
import {
  createNativeAdmin,
  registerNativeAdminParts,
  type NativeAdmin,
} from "./native-admin.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import {
  buildRegisterNativeAdminTx,
  chainTime,
  launchSettings,
  type SettingsRef,
} from "./settings.js";
import {
  launchTeamSettingsParts,
  teamSettingsDeployment,
  teamSettingsRefFor,
  type TeamSettingsDeployment,
} from "./team-settings.js";
import {
  depositTeamWalletParts,
  mintTeamWalletParts,
  teamWalletAddress,
  teamWalletDeployment,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// Phase 2 exit test (invoice_escrow) on a Yaci devnet: a payer locks an
// invoice amount at the escrow; a non-claimant claim is refused; a member
// claimant claims to the release address and deposits into the team
// wallet; a second escrow refunds to the payer after expiry; claiming
// after expiry is refused. (Pause gating is covered by Aiken unit tests,
// reusing the proven settings pattern.)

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

describe.skipIf(!canRun)("Phase 2 invoice_escrow on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    network: never;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet;
    client: MeshWallet;
    kA: string; kB: string; kC: string; kClient: string;
    addrA: string;
    clientAddr: string;
    admin: NativeAdmin;
    escrowScript: ReturnType<typeof invoiceEscrowScript>;
    escrowAddress: string;
    protocolSettingsUtxo: UTxO;
    walletDeployment: TeamWalletDeployment;
    walletUtxo: UTxO;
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
    try {
      await built.submit();
    } catch (e) {
      // Surface the node's validation error (Mesh otherwise swallows it).
      try {
        await s.provider.submitTx(built.signedTx!);
      } catch (e2) {
        console.log(
          "[escrow] node submit error:",
          e2 instanceof Error ? e2.message : String(e2),
          JSON.stringify(
            (e2 as { data?: unknown; cause?: unknown })?.data ??
              (e2 as { cause?: unknown })?.cause ??
              "",
            (_k, v) => (typeof v === "bigint" ? v.toString() : v),
          ).slice(0, 1200),
        );
      }
      throw e;
    }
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

  async function fetchEscrowUtxo(lockTxHash: string): Promise<UTxO> {
    return poll(
      async () =>
        (await s.provider.fetchUTxOs(lockTxHash)).find(
          (u) => u.output.address === s.escrowAddress,
        ),
      (u): u is UTxO => u !== undefined,
    );
  }

  beforeAll(async () => {
    s.provider = new YaciProvider(indexerUrl, adminUrl);
    const a = brewedWallet(s.provider);
    const b = brewedWallet(s.provider);
    const c = brewedWallet(s.provider);
    const client = brewedWallet(s.provider);
    s.wA = a.wallet; s.wB = b.wallet; s.wC = c.wallet; s.client = client.wallet;
    await Promise.all([s.wA.init(), s.wB.init(), s.wC.init(), s.client.init()]);
    s.kA = await keyHashOf(s.wA);
    s.kB = await keyHashOf(s.wB);
    s.kC = await keyHashOf(s.wC);
    s.kClient = await keyHashOf(s.client);
    s.addrA = await s.wA.getChangeAddress();
    s.clientAddr = await s.client.getChangeAddress();
    await topupUntil(s.addrA, 10_000, 3);
    await topupUntil(await s.wB.getChangeAddress(), 100, 1);
    await topupUntil(await s.wC.getChangeAddress(), 100, 1);
    await topupUntil(s.clientAddr, 1000, 3);
    s.network = (await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: a.words,
      },
      s.provider,
    )) as never;
    s.builder = new TxBuilder({ network: s.network, provider: s.provider });
    s.admin = createNativeAdmin([s.kA, s.kB, s.kC], 2);
  }, TIMEOUT);

  it("launches protocol settings + team wallet and derives the escrow", async () => {
    const settingsInput = { provider: s.provider, wallet: s.wA, network: s.network };
    const registration = await buildRegisterNativeAdminTx(settingsInput);
    const regBuilt = registration.built;
    await regBuilt.sign();
    await regBuilt.submit();
    await waitForTx(s.provider, regBuilt.txHash, s.addrA);

    const launch = await launchSettings({
      ...settingsInput,
      applyDelay: 0,
      admin: registration.admin,
    });
    await launch.built.sign();
    await launch.built.submit();
    await waitForTx(s.provider, launch.built.txHash, s.addrA);

    const settingsRef: SettingsRef = {
      policyId: "",
      tokenName: "",
      address: "",
    };
    const { ProtocolSettings } = await import("./settings.js");
    const proto = new ProtocolSettings({ ...settingsInput, deployment: launch.deployment });
    settingsRef.policyId = proto.ref.policyId;
    settingsRef.tokenName = proto.ref.tokenName;
    settingsRef.address = proto.ref.address;
    s.escrowScript = invoiceEscrowScript(settingsRef);
    s.escrowAddress = invoiceEscrowAddress(s.escrowScript, 0);
    s.protocolSettingsUtxo = await poll(
      () => findSettingsUtxo(s.provider, proto.ref),
      (u): u is UTxO => u !== undefined,
    );

    // Team wallet (empty datum) to deposit claim proceeds into.
    await buildAndSubmit(registerNativeAdminParts(s.admin, [s.kA, s.kB]), [s.wA, s.wB], s.wA);
    const settingsSeed = (await s.wA.getUtxos())[0];
    const teamSettings: TeamSettingsDeployment = teamSettingsDeployment(
      { txHash: settingsSeed.input.txHash, outputIndex: settingsSeed.input.outputIndex },
      s.admin,
      0,
    );
    await buildAndSubmit(
      launchTeamSettingsParts({
        deployment: teamSettings,
        seedUtxo: settingsSeed,
        signers: [s.kA, s.kB],
        networkId: 0,
      }),
      [s.wA, s.wB],
      s.wA,
    );
    const ref = teamSettingsRefFor(teamSettings, 0);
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
    await buildAndSubmit(
      mintTeamWalletParts({
        deployment: s.walletDeployment,
        signers: [s.kA, s.kB],
        seedUtxo: walletSeed,
        datum: EMPTY,
        networkId: 0,
      }),
      [s.wA, s.wB],
      s.wA,
    );
    s.walletUtxo = await fetchWalletUtxo();
  }, TIMEOUT);

  it("locks, refuses non-claimant, claims by member, deposits proceeds", async () => {
    // NB: expiry must stay within the ledger validity horizon (~300 slots
    // on this devnet) or the node refuses the tx (TimeTranslationPastHorizon).
    const expiry = (await chainTime(s.provider)) + 120_000;
    const datum = await invoiceEscrowDatum({
      invoiceId: "inv-escrow-1",
      releaseAddress: s.addrA,
      assetPolicyId: "",
      assetName: "",
      amount: 25n * ADA,
      claimants: [s.kA, s.kB],
      payerAddress: s.clientAddr,
      expiry,
    });
    const lockTx1 = await buildAndSubmit(
      [
        invoiceEscrowLockOutput({
          script: s.escrowScript,
          datum,
          value: { lovelace: 27n * ADA },
        }),
      ],
      [s.client],
      s.client,
    );
    const escrowUtxo = await fetchEscrowUtxo(lockTx1);

    const claimParts = async (payer: MeshWallet) => [
      ...claimInvoiceEscrowParts({
        script: s.escrowScript,
        escrowUtxo,
        settingsUtxo: s.protocolSettingsUtxo,
        releaseAddress: s.addrA,
        assetPolicyId: "",
        assetName: "",
        amount: 25n * ADA,
        signerKeyHash: payer === s.wA ? s.kA : s.kC,
      }),
      validity({ from: await chainTime(s.provider), until: expiry - 1_000 }),
    ];

    // Non-claimant C cannot claim.
    await expect(
      (async () => {
        const built = await s.builder.build(await claimParts(s.wC), { payer: s.wC });
        await built.sign({ signers: [s.wC] });
        await built.submit();
        return built.txHash;
      })(),
    ).rejects.toThrow();

    // Claimant A claims; proceeds land at A, then deposit into the wallet.
    const balABefore = await lovelaceAt(s.addrA);
    const walletBalBefore = await lovelaceAt(teamWalletAddress(s.walletDeployment, 0).address);
    await buildAndSubmit(await claimParts(s.wA), [s.wA], s.wA);
    expect(await lovelaceAt(s.addrA)).toBeGreaterThanOrEqual(balABefore + 24n * ADA);

    await buildAndSubmit(
      depositTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        datum: EMPTY,
        deposit: [{ unit: "lovelace", quantity: (25n * ADA).toString() }],
      }),
      [s.wA],
      s.wA,
    );
    s.walletUtxo = await fetchWalletUtxo();
    expect(
      await lovelaceAt(teamWalletAddress(s.walletDeployment, 0).address),
    ).toBe(walletBalBefore + 25n * ADA);
  }, TIMEOUT);

  it("refunds to the payer after expiry; claim after expiry refused", async () => {
    const now = await chainTime(s.provider);
    const shortExpiry = now + 3_000;
    const datum = await invoiceEscrowDatum({
      invoiceId: "inv-escrow-2",
      releaseAddress: s.addrA,
      assetPolicyId: "",
      assetName: "",
      amount: 10n * ADA,
      claimants: [s.kA, s.kB],
      payerAddress: s.clientAddr,
      expiry: shortExpiry,
    });
    const lockTx2 = await buildAndSubmit(
      [
        invoiceEscrowLockOutput({
          script: s.escrowScript,
          datum,
          value: { lovelace: 12n * ADA },
        }),
      ],
      [s.client],
      s.client,
    );
    const escrowUtxo = await fetchEscrowUtxo(lockTx2);

    // Claim attempt after expiry must fail (wait past expiry first).
    await waitUntil(s.provider, shortExpiry + 2_000);
    await expect(
      (async () => {
        const parts = [
          ...claimInvoiceEscrowParts({
            script: s.escrowScript,
            escrowUtxo,
            settingsUtxo: s.protocolSettingsUtxo,
            releaseAddress: s.addrA,
            assetPolicyId: "",
            assetName: "",
            amount: 10n * ADA,
            signerKeyHash: s.kA,
          }),
          validity({ from: await chainTime(s.provider), until: shortExpiry + 120_000 }),
        ];
        const built = await s.builder.build(parts, { payer: s.wA });
        await built.sign({ signers: [s.wA] });
        await built.submit();
        return built.txHash;
      })(),
    ).rejects.toThrow();

    const clientBefore = await lovelaceAt(s.clientAddr);
    await buildAndSubmit(
      [
        ...refundInvoiceEscrowParts({
          script: s.escrowScript,
          escrowUtxo,
          settingsUtxo: s.protocolSettingsUtxo,
          payerAddress: s.clientAddr,
          assetPolicyId: "",
          assetName: "",
          amount: 10n * ADA,
          signerKeyHash: s.kClient,
        }),
        validity({ from: await chainTime(s.provider), until: shortExpiry + 120_000 }),
      ],
      [s.client],
      s.client,
    );
    expect(await lovelaceAt(s.clientAddr)).toBeGreaterThanOrEqual(clientBefore + 9n * ADA);
    await poll(
      async () => s.provider.fetchAddressUTxOs(s.escrowAddress),
      (u) => u.length === 0,
    );
  }, TIMEOUT);
});
