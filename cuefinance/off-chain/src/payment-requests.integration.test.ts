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
import {
  createPayrollRunRequests,
  createPaymentRequest,
  InMemoryPaymentRequestStore,
  isApproved,
  markExecuted,
  markQueued,
  recordDecision,
  selectBatchItems,
  submitRequest,
  type ApprovalPolicy,
  type PaymentRequest,
} from "./payment-requests.js";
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
  teamWalletAddress,
  teamWalletDeployment,
  type TeamWalletDeployment,
} from "./team-wallet.js";

// P1b exit test on a Yaci devnet: payment requests flow through the app
// approval policy (maker ≠ checkers, 2 distinct eligible approvers), a
// batch containing a non-employee payout is refused by the payroll
// wallet's recipient allowlist on-chain, the 5-employee payroll batch
// pays in one transaction, and re-running selection afterwards is a
// no-op (executed lines never pay twice).

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";
const WALLET_TOKEN_NAME = "57414c4c4554"; // hex "WALLET"
const TIMEOUT = 600_000;
const ADA = 1_000_000n;
const RUN_ID = "run-2026-12";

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

describe.skipIf(!canRun)("P1b payment requests + payroll batch on a Yaci devnet", () => {
  const s: {
    provider: YaciProvider;
    builder: TxBuilder;
    wA: MeshWallet; wB: MeshWallet; wC: MeshWallet;
    kA: string; kB: string; kC: string;
    addrA: string;
    employees: string[];
    outsider: string;
    admin: NativeAdmin;
    settingsDeployment: TeamSettingsDeployment;
    settingsUtxo: UTxO;
    walletDeployment: TeamWalletDeployment;
    walletUtxo: UTxO;
    policy: PayrollPolicy;
    baseDatum: WalletDatum;
    periodState: SpendingPeriodState;
    store: InMemoryPaymentRequestStore;
    appPolicy: ApprovalPolicy;
    approvedSnapshot: PaymentRequest[];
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
    for (let i = 0; i < 5; i++) {
      const e = brewedWallet(s.provider);
      await e.wallet.init();
      s.employees.push(await e.wallet.getChangeAddress());
    }
    const outsiderWallet = brewedWallet(s.provider);
    await outsiderWallet.wallet.init();
    s.outsider = await outsiderWallet.wallet.getChangeAddress();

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
    s.appPolicy = { defaultApprovals: 2 };
    s.store = new InMemoryPaymentRequestStore();
  }, TIMEOUT);

  it("sets up the payroll wallet and gets requests approved maker→checkers", async () => {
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
      weeklyMaxLovelace: 100n * ADA,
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

    // Requests: 5 payroll lines (5 ADA each) + 1 direct payment to an outsider.
    const now = Date.now();
    const payroll = createPayrollRunRequests({
      runId: RUN_ID,
      teamId: "team-1",
      walletLabel: "payroll",
      requestedBy: s.kA,
      at: now,
      lines: s.employees.map((address, i) => ({
        employeeId: `emp${i + 1}`,
        label: `Employee ${i + 1}`,
        address,
        amount: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
      })),
    });
    const direct = createPaymentRequest({
      id: "direct-outsider",
      teamId: "team-1",
      walletLabel: "payroll",
      kind: "direct",
      counterparty: { id: "outsider", label: "Outsider", address: s.outsider },
      amount: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
      requestedBy: s.kA,
      at: now,
    });
    for (const r of [...payroll, direct]) {
      s.store.put(submitRequest(r));
    }
    // Maker (A) cannot approve; B (finance-manager) + C (approver) can.
    for (const r of s.store.list()) {
      expect(() =>
        recordDecision(r, s.appPolicy, {
          approverKeyHash: s.kA, role: "finance-manager", at: now, decision: "approve",
        }),
      ).toThrow(/maker-checker/);
      const byB = recordDecision(r, s.appPolicy, {
        approverKeyHash: s.kB, role: "finance-manager", at: now, decision: "approve",
      });
      const byBC = recordDecision(byB, s.appPolicy, {
        approverKeyHash: s.kC, role: "approver", at: now, decision: "approve",
      });
      expect(isApproved(byBC, s.appPolicy)).toBe(true);
      s.store.put(byBC);
    }
    s.approvedSnapshot = s.store.list();
  }, TIMEOUT);

  it("refuses a batch containing a non-employee payout (allowlist)", async () => {
    const sel = selectBatchItems(s.approvedSnapshot, s.appPolicy, { walletLabel: "payroll" });
    expect(sel.items).toHaveLength(6); // 5 payroll + outsider direct
    const total = sel.items.reduce((sum, i) => sum + BigInt(i.payout.amount[0]!.quantity), 0n);
    const { validFrom, validUntil } = await spendWindow();
    const nextState = advanceSpendingPeriodState(s.periodState, total, validFrom, WEEK_MS);
    const attempt = async () => {
      await buildAndSubmit(
        batchTeamWalletParts({
          deployment: s.walletDeployment,
          walletUtxo: s.walletUtxo,
          settingsUtxo: s.settingsUtxo,
          datum: datumWithState(nextState),
          signers: [s.kA, s.kB],
          spenderScripts: s.policy.scripts,
          validFrom,
          validUntil,
          payouts: sel.items.map((i) => i.payout),
        }),
        [s.wA, s.wB],
      );
    };
    await expect(attempt()).rejects.toThrow();
    expect(await lovelaceAt(s.outsider)).toBe(0n);
  }, TIMEOUT);

  it("pays the 5-employee payroll batch in one tx; re-run is a no-op", async () => {
    const sel = selectBatchItems(s.approvedSnapshot, s.appPolicy, {
      payrollRunId: RUN_ID,
      kind: "payroll_line",
    });
    expect(sel.items).toHaveLength(5);
    const queued = markQueued(s.approvedSnapshot, sel.items, "batch-payroll-1");
    const total = sel.items.reduce((sum, i) => sum + BigInt(i.payout.amount[0]!.quantity), 0n);
    const { validFrom, validUntil } = await spendWindow();
    const nextState = advanceSpendingPeriodState(s.periodState, total, validFrom, WEEK_MS);
    const txHash = await buildAndSubmit(
      batchTeamWalletParts({
        deployment: s.walletDeployment,
        walletUtxo: s.walletUtxo,
        settingsUtxo: s.settingsUtxo,
        datum: datumWithState(nextState),
        signers: [s.kA, s.kC],
        spenderScripts: s.policy.scripts,
        validFrom,
        validUntil,
        payouts: sel.items.map((i) => i.payout),
      }),
      [s.wA, s.wC],
    );
    s.periodState = nextState;
    s.walletUtxo = await fetchWalletUtxo();
    for (const addr of s.employees) {
      expect(await lovelaceAt(addr)).toBeGreaterThanOrEqual(5n * ADA);
    }

    const executed = markExecuted(queued, "batch-payroll-1", txHash);
    const rerun = selectBatchItems(executed, s.appPolicy, { payrollRunId: RUN_ID });
    expect(rerun.items).toEqual([]);
    expect(rerun.skipped.some((x) => x.reason === "already-executed")).toBe(true);
  }, TIMEOUT);
});
