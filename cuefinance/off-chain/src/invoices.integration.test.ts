import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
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
  applyDeposit,
  createInvoice,
  CUEFINANCE_METADATA_LABEL,
  invoiceDepositMetadata,
  issueInvoice,
  reconcileDeposits,
  type DepositObservation,
  type Invoice,
} from "./invoices.js";
import {
  createNativeAdmin,
  registerNativeAdminParts,
  type NativeAdmin,
} from "./native-admin.js";
import { resolveNetwork, waitForTx } from "./node.js";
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

// P1c exit test (invoices): an invoice settles only on observed deposits
// carrying its metadata — partial deposits accumulate, the completing
// deposit marks it paid, and a deposit without metadata never settles it
// (it lands in `unmatched` for operator review).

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

describe.skipIf(!canRun)("P1c invoice settlement on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet;
    client: MeshWallet;
    kA: string; kB: string; kC: string;
    addrA: string;
    admin: NativeAdmin;
    settingsDeployment: TeamSettingsDeployment;
    settingsUtxo: UTxO;
    walletDeployment: TeamWalletDeployment;
    walletUtxo: UTxO;
    invoice: Invoice;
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

  /** Extract the cuefinance invoice anchor from a tx's metadata via the indexer. */
  async function invoiceIdFromTx(txHash: string): Promise<string | undefined> {
    const candidates: unknown[] = [];
    try {
      candidates.push(await s.provider.get(`txs/${txHash}/metadata`));
    } catch {
      // Fall through to tx details.
    }
    try {
      const details = (await s.provider.get(`txs/${txHash}`)) as { metadata?: unknown };
      candidates.push(details.metadata);
    } catch {
      // Neither endpoint available — surfaced by the expect in the test.
    }
    for (const c of candidates) {
      const text = JSON.stringify(c);
      const match = /"invoiceId"\s*:\s*"([^"]+)"/.exec(text);
      if (match) return match[1];
    }
    return undefined;
  }

  beforeAll(async () => {
    s.provider = new YaciProvider(indexerUrl, adminUrl);
    const a = brewedWallet(s.provider);
    const b = brewedWallet(s.provider);
    const c = brewedWallet(s.provider);
    const client = brewedWallet(s.provider);
    s.wA = a.wallet; s.wB = b.wallet; s.client = client.wallet;
    await Promise.all([s.wA.init(), s.wB.init(), c.wallet.init(), s.client.init()]);
    s.kA = await keyHashOf(s.wA);
    s.kB = await keyHashOf(s.wB);
    s.kC = await keyHashOf(c.wallet);
    s.addrA = await s.wA.getChangeAddress();
    await topupUntil(s.addrA, 10_000, 3);
    await topupUntil(await s.wB.getChangeAddress(), 100, 1);
    await topupUntil(await s.client.getChangeAddress(), 1000, 2);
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

  it("sets up team + wallet and issues a 25 ADA invoice", async () => {
    await buildAndSubmit(registerNativeAdminParts(s.admin, [s.kA, s.kB]), [s.wA, s.wB], s.wA);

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
      s.wA,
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

    s.invoice = await issueInvoice(
      createInvoice({
        id: "inv-2026-001",
        teamId: "team-1",
        walletLabel: "operating",
        number: "2026-001",
        client: { id: "client-1", label: "Acme" },
        amount: [{ unit: "lovelace", quantity: (25n * ADA).toString() }],
        at: Date.now(),
      }),
    );
    expect(s.invoice.status).toBe("sent");
    expect(s.invoice.docHash).toMatch(/^[0-9a-f]{64}$/);
  }, TIMEOUT);

  it("settles partially then fully on observed metadata deposits; unmatched deposit ignored", async () => {
    const walletAddress = teamWalletAddress(s.walletDeployment, 0).address;
    const balance0 = await lovelaceAt(walletAddress);

    const deposit = async (lovelace: bigint, withMetadata: boolean) => {
      const txHash = await buildAndSubmit(
        depositTeamWalletParts({
          deployment: s.walletDeployment,
          walletUtxo: s.walletUtxo,
          datum: EMPTY,
          deposit: [{ unit: "lovelace", quantity: lovelace.toString() }],
          metadata: withMetadata
            ? { label: CUEFINANCE_METADATA_LABEL, value: invoiceDepositMetadata(s.invoice) }
            : undefined,
        }),
        [s.client],
        s.client,
      );
      s.walletUtxo = await fetchWalletUtxo();
      const invoiceId = withMetadata ? await invoiceIdFromTx(txHash) : undefined;
      const observation: DepositObservation = {
        txHash,
        invoiceId,
        amount: [{ unit: "lovelace", quantity: lovelace.toString() }],
        at: Date.now(),
      };
      return observation;
    };

    // Partial: 10 ADA with metadata → partially_paid, visible via indexer metadata.
    const obs1 = await deposit(10n * ADA, true);
    expect(obs1.invoiceId).toBe("inv-2026-001");
    s.invoice = applyDeposit(s.invoice, obs1)!;
    expect(s.invoice.status).toBe("partially_paid");

    // Completing: 15 ADA with metadata → paid.
    const obs2 = await deposit(15n * ADA, true);
    expect(obs2.invoiceId).toBe("inv-2026-001");
    s.invoice = applyDeposit(s.invoice, obs2)!;
    expect(s.invoice.status).toBe("paid");
    expect(s.invoice.settlementSource).toBe("deposit");
    expect(await lovelaceAt(walletAddress)).toBe(balance0 + 25n * ADA);

    // Unanchored deposit: lands in the wallet but settles nothing.
    const obs3 = await deposit(5n * ADA, false);
    const { invoices, unmatched } = reconcileDeposits([s.invoice], [obs3]);
    expect(invoices[0]!.status).toBe("paid");
    expect(invoices[0]!.paidAmount).toEqual([{ unit: "lovelace", quantity: (25n * ADA).toString() }]);
    expect(unmatched.map((o) => o.txHash)).toEqual([obs3.txHash]);
    expect(await lovelaceAt(walletAddress)).toBe(balance0 + 30n * ADA);
  }, TIMEOUT);
});
