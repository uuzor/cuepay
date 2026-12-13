// cuefinance end-to-end demo on Cardano Preprod (recorded run).
//
// Same six steps as scripts/demo.mts (F0–F5), but against the deployed
// Preprod workspace (off-chain/preprod-deployment.json) instead of a fresh
// devnet setup: identity/balances → verify deployed team → request→approve→
// spend → payroll batch (exactly-once) → invoice escrow lock/claim/deposit →
// plutus settings self-rotation + close-threshold refusal.
//
// Amounts are small (env-tunable) because Preprod tADA is faucet-funded:
//   DEMO_BILL_ADA=2  DEMO_PAYROLL_LINE_ADA=1  DEMO_ESCROW_ADA=3  DEMO_PLUTUS_DEPOSIT_ADA=2
// Founder stipend needed ≈ 25 ADA total (stake deposits, min-UTxO outputs,
// client funding, fees). Run:  CARDANO_NETWORK=preprod npx tsx scripts/demo-preprod.mts
// Output is captured by the shell (`| tee evidence/demo-preprod.log`).

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  MeshWallet,
  TxBuilder,
  validity,
  type UTxO,
} from "@meshsdk/core";

import {
  createInvoice,
  claimInvoiceEscrowParts,
  createNativeAdmin,
  createPaymentRequest,
  createPayrollRunRequests,
  decodeTeamSettingsUtxo,
  depositTeamWalletParts,
  findSettingsUtxo,
  invoiceEscrowAddress,
  invoiceEscrowDatum,
  invoiceEscrowLockOutput,
  invoiceEscrowScript,
  issueInvoice,
  launchPlutusSettingsParts,
  launchTeamSettingsParts,
  markExecuted,
  markQueued,
  mintPlutusWalletParts,
  mintTeamWalletParts,
  payrollWalletPolicy,
  plutusSettingsDeployment,
  plutusSettingsRefFor,
  plutusWalletDeployment,
  recordDecision,
  registerNativeAdminParts,
  registerSettingsAdminParts,
  registerTeamAdminParts,
  selectBatchItems,
  settingsAdminScript,
  spendTeamWalletParts,
  batchTeamWalletParts,
  submitRequest,
  teamSettingsRefFor,
  teamWalletAddress,
  applyPlutusSettingsParts,
  proposePlutusSettingsParts,
  closePlutusWalletParts,
  type PaymentRequest,
  type PlutusSettingsDeployment,
  type PlutusWalletDeployment,
  type TeamSettingsDeployment,
  type TeamWalletDeployment,
} from "../src/index.js";
import { createProvider, waitForTx, waitUntil } from "../src/node.js";
import { buildRegisterNativeAdminTx, chainTime, launchSettings, ProtocolSettings } from "../src/settings.js";
import { output, type BuiltTx } from "@meshsdk/core";
import { walletSpendParts, walletDepositParts, spendingPeriodStateToData, type SpendingPeriodState, type WalletDatum } from "@contracts-library/meshjs";
import { plutusWalletScript, teamAdminScript } from "../src/index.js";
import { advanceSpendingPeriodState, periodBucket, WEEK_MS } from "../src/index.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const ADA = 1_000_000n;
const SETTINGS_TOKEN = "73657474696e6773";
const EMPTY = { spenders: [], depositors: [] };
const log = (m: string) => console.log(`[demo-preprod] ${m}`);
const step = (n: number, t: string) => console.log(`\n=== STEP ${n}/6 ${t} ===`);
function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
  console.log(`  ✓ ${msg}`);
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing ${name} — see PREPROD.md`);
  return v;
}
const amt = (name: string, def: number) => {
  const v = Number(process.env[name] ?? String(def));
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} must be positive, got ${process.env[name]}`);
  return BigInt(Math.round(v * 1_000_000));
};
const BILL = amt("DEMO_BILL_ADA", 2);
const LINE = amt("DEMO_PAYROLL_LINE_ADA", 1);
const ESCROW = amt("DEMO_ESCROW_ADA", 3);
const P_DEPOSIT = amt("DEMO_PLUTUS_DEPOSIT_ADA", 2);

async function main() {
  if ((process.env.CARDANO_NETWORK ?? "").trim() !== "preprod") {
    throw new Error('CARDANO_NETWORK must be "preprod" (run with CARDANO_NETWORK=preprod …)');
  }
  const entry = JSON.parse(readFileSync("preprod-deployment.json", "utf8")) as {
    workspaceName: string;
    walletAddress: string;
    walletHash: string;
    walletTokenName: string;
    settingsPolicyId: string;
    settingsAddress: string;
    walletDeployment: TeamWalletDeployment;
    settingsDeployment: TeamSettingsDeployment;
  };
  const provider = createProvider({
    kind: "blockfrost",
    url: need("INDEXER_URL_OVERRIDE"),
  });
  const builder = new TxBuilder({ network: "preprod", provider });

  const founder = new MeshWallet({
    networkId: 0, fetcher: provider, submitter: provider,
    key: { type: "mnemonic", words: need("FOUNDER_MNEMONIC").split(/\s+/) },
  });
  const member2 = new MeshWallet({
    networkId: 0, fetcher: provider, submitter: provider,
    key: { type: "mnemonic", words: need("MEMBER2_MNEMONIC").split(/\s+/) },
  });
  await founder.init();
  await member2.init();
  const founderAddr = await founder.getChangeAddress();
  const member2Addr = await member2.getChangeAddress();
  const { deserializeAddress } = await import("@meshsdk/core");
  const kF = deserializeAddress(founderAddr).pubKeyHash!;
  const kM2 = deserializeAddress(member2Addr).pubKeyHash!;
  const lovelaceAt = async (addr: string) =>
    (await provider.fetchAddressUTxOs(addr)).reduce(
      (s: bigint, u: UTxO) => s + u.output.amount.filter((a) => a.unit === "lovelace").reduce((x, a) => x + BigInt(a.quantity), 0n),
      0n,
    );

  // ── STEP 1 (F0) identity + preflight ──
  step(1, "Identity + preflight");
  const founderBal = await lovelaceAt(founderAddr);
  console.log(`  founder ${founderAddr.slice(0, 28)}… balance=${founderBal} lovelace`);
  console.log(`  member2 ${member2Addr.slice(0, 28)}… balance=${await lovelaceAt(member2Addr)} lovelace`);
  const required = BILL + LINE * 2n + ESCROW + P_DEPOSIT + 20n * ADA;
  if (founderBal < required) {
    console.log(`\nTOPUP NEEDED: founder has ${founderBal} lovelace, demo needs ~${required} (${Number(required) / 1e6} ADA).`);
    console.log(`Fund ${founderAddr} from the Preprod faucet, then re-run.`);
    process.exit(2);
  }
  assert(true, "founder balance covers the demo budget");

  const settingsRef = { policyId: entry.settingsPolicyId, tokenName: SETTINGS_TOKEN, address: entry.settingsAddress };
  const settingsUtxo0 = await findSettingsUtxo(provider, settingsRef);
  assert(!!settingsUtxo0, "deployed settings UTxO found on Preprod");
  const cfg = decodeTeamSettingsUtxo(settingsUtxo0!).config;
  console.log(`  live config: ${cfg.threshold}-of-${cfg.members.length} members=${cfg.members.map((m) => m.slice(0, 8)).join(",")}`);

  async function submit(parts: Parameters<TxBuilder["build"]>[0], signers: MeshWallet[], payer: MeshWallet): Promise<string> {
    const built: BuiltTx = await builder.build(parts, { payer });
    await built.sign({ signers });
    try {
      await built.submit();
    } catch (e) {
      try {
        await provider.submitTx(built.signedTx!);
      } catch (e2) {
        console.log("[demo-preprod] node submit error:", e2 instanceof Error ? e2.message : String(e2));
      }
      await waitForTx(provider as never, built.txHash);
      console.log(`  (submit ack ambiguous; tx landed ${built.txHash.slice(0, 12)}…)`);
      return built.txHash;
    }
    await waitForTx(provider as never, built.txHash);
    return built.txHash;
  }
  const fetchWallet = async (expectedTxHash?: string): Promise<UTxO> => {
    const unit = entry.walletHash + entry.walletTokenName;
    for (let i = 0; i < 30; i++) {
      const outs = await provider.fetchAddressUTxOs(entry.walletAddress);
      // After a spend, the indexer may briefly still list the OLD (spent)
      // UTxO — require the output produced by the spend tx itself.
      const found = outs.find((u) =>
        u.output.amount.some((a) => a.unit === unit && a.quantity === "1") &&
        (!expectedTxHash || u.input.txHash === expectedTxHash),
      );
      if (found) return found;
      await wait(3000);
    }
    throw new Error("wallet UTxO not found");
  };
  const policy = payrollWalletPolicy(entry.walletDeployment, {
    recipients: [founderAddr],
    weeklyMaxLovelace: 100n * ADA,
    feeCapLovelace: 5n * ADA,
  });
  let periodState: SpendingPeriodState = { period: 0, accSpend: 0 };
  const datumWithState = (st: SpendingPeriodState): WalletDatum => ({
    ...policy.datum,
    spenders: policy.datum.spenders.map((e) =>
      e.scriptHash === policy.periodScriptHash
        ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(st) }
        : e,
    ),
  });
  const spendWindow = async () => {
    const now = await chainTime(provider as never);
    const bucket = periodBucket(now, WEEK_MS);
    let validFrom = now;
    let validUntil = Math.min(now + 300_000, bucket.end - 1_000);
    if (validUntil <= validFrom) { validFrom = bucket.end; validUntil = bucket.end + 300_000; }
    return { validFrom, validUntil };
  };

  // ── STEP 2 (F1) verify deployed wallet ──
  step(2, "Verify deployed payroll wallet");
  let walletUtxo = await fetchWallet();
  const bal2 = await lovelaceAt(entry.walletAddress);
  console.log(`  wallet ${entry.walletAddress.slice(0, 28)}… balance=${bal2} lovelace`);
  assert(bal2 >= 3n * ADA, "deployed wallet present (topped up below)");
  // Resume period state from the on-chain datum (a prior partial run may
  // already have advanced it — never assume the zero state).
  try {
    const { deserializeDatum } = await import("@meshsdk/core");
    const json = deserializeDatum<{ fields?: { map?: { k: { bytes: string }; v: { fields?: { int?: bigint }[] } }[] }[] }>(
      walletUtxo.output.plutusData!,
    );
    const pairs = json.fields?.[0]?.map ?? [];
    const entryData = pairs.find((e) => e.k.bytes === policy.periodScriptHash)?.v;
    const ints = entryData?.fields?.map((f) => Number(f.int ?? 0)) ?? [];
    if (ints.length === 2) {
      periodState = { period: ints[0]!, accSpend: ints[1]! };
      log(`resumed period state from chain: period=${periodState.period} accSpend=${periodState.accSpend}`);
    }
  } catch { /* keep zero state */ }

  // Top up the payroll wallet so the demo is safely re-runnable.
  {
    const topTx = await submit(
      depositTeamWalletParts({
        deployment: entry.walletDeployment, walletUtxo, datum: datumWithState(periodState),
        deposit: [{ unit: "lovelace", quantity: (20n * ADA).toString() }],
      }),
      [founder],
      founder,
    );
    walletUtxo = await fetchWallet(topTx);
    log(`topped up payroll wallet +20 ADA (tx ${topTx.slice(0, 12)}…)`);
  }

  // ── STEP 3 (F2) request → approvals → spend ──
  step(3, "Payment request → approvals → signed spend");
  const appPolicy = { defaultApprovals: 1 };
  let req: PaymentRequest = createPaymentRequest({
    id: `bill-demo-${Date.now()}`, teamId: "team-1", walletLabel: "payroll", kind: "direct",
    counterparty: { id: "founder", label: "Founder (payee)", address: founderAddr },
    amount: [{ unit: "lovelace", quantity: BILL.toString() }],
    requestedBy: kF, at: Date.now(),
  });
  req = submitRequest(req);
  req = recordDecision(req, appPolicy, { approverKeyHash: kM2, role: "approver", at: Date.now(), decision: "approve" });
  assert(req.status === "approved", "bill approved by member2 (maker founder)");
  let requests = [req];
  const sel3 = selectBatchItems(requests, appPolicy, { walletLabel: "payroll" });
  requests = markQueued(requests, sel3.items, "batch-demo-1");
  {
    const { validFrom, validUntil } = await spendWindow();
    const next = advanceSpendingPeriodState(periodState, BILL, validFrom, WEEK_MS);
    const tx = await submit(
      spendTeamWalletParts({
        deployment: entry.walletDeployment, walletUtxo, settingsUtxo: settingsUtxo0!,
        datum: datumWithState(next), signers: [kF, kM2],
        spenderScripts: policy.scripts, validFrom, validUntil,
        payout: sel3.items[0]!.payout,
      }),
      [founder, member2],
      founder,
    );
    periodState = next;
    walletUtxo = await fetchWallet(tx);
    requests = markExecuted(requests, "batch-demo-1", tx);
    log(`paid ${BILL} lovelace (tx ${tx.slice(0, 12)}…)`);
  }

  // ── STEP 4 (F3) payroll batch (allowlisted payee = founder) ──
  step(4, "Payroll batch — exactly once");
  const lines = createPayrollRunRequests({
    runId: `run-demo-${Date.now()}`,
    teamId: "team-1", walletLabel: "payroll", requestedBy: kF, at: Date.now(),
    lines: [
      { employeeId: "founder-salary", label: "Founder salary", address: founderAddr, amount: [{ unit: "lovelace", quantity: LINE.toString() }] },
      { employeeId: "founder-bonus", label: "Founder bonus", address: founderAddr, amount: [{ unit: "lovelace", quantity: LINE.toString() }] },
    ],
  }).map((r) => recordDecision(submitRequest(r), appPolicy, {
    approverKeyHash: kM2, role: "finance-manager", at: Date.now(), decision: "approve",
  }));
  requests = [...requests, ...lines];
  const runId = lines[0]!.payrollRunId!;
  const sel4 = selectBatchItems(requests, appPolicy, { payrollRunId: runId, kind: "payroll_line" });
  assert(sel4.items.length === 2, `payroll selection: 2 lines (skipped ${sel4.skipped.length})`);
  requests = markQueued(requests, sel4.items, "batch-payroll-demo");
  {
    const { validFrom, validUntil } = await spendWindow();
    const next = advanceSpendingPeriodState(periodState, LINE * 2n, validFrom, WEEK_MS);
    const tx = await submit(
      batchTeamWalletParts({
        deployment: entry.walletDeployment, walletUtxo, settingsUtxo: settingsUtxo0!,
        datum: datumWithState(next), signers: [kF, kM2],
        spenderScripts: policy.scripts, validFrom, validUntil,
        payouts: sel4.items.map((i) => i.payout),
      }),
      [founder, member2],
      founder,
    );
    periodState = next;
    walletUtxo = await fetchWallet(tx);
    requests = markExecuted(requests, "batch-payroll-demo", tx);
    log(`payroll batch paid (tx ${tx.slice(0, 12)}…)`);
  }
  assert(selectBatchItems(requests, appPolicy, { payrollRunId: runId }).items.length === 0, "re-run selection is a no-op (exactly-once)");

  // ── STEP 5 (F4) invoice escrow ──
  step(5, "Invoice escrow — lock → claim → deposit");
  const protoInput = { provider: provider as never, wallet: founder, network: "preprod" as const };
  let protoDeployment: import("../src/settings.js").SettingsDeployment;
  let protoRef: { policyId: string; tokenName: string; address: string };
  if (existsSync("preprod-protocol-settings.json")) {
    protoDeployment = JSON.parse(readFileSync("preprod-protocol-settings.json", "utf8"));
    protoRef = new ProtocolSettings({ ...protoInput, deployment: protoDeployment }).ref;
    log("reusing existing protocol settings deployment");
  } else {
    const reg = await buildRegisterNativeAdminTx(protoInput);
    await reg.built.sign();
    await reg.built.submit();
    await waitForTx(provider as never, reg.built.txHash);
    const launch = await launchSettings({ ...protoInput, applyDelay: 0, admin: reg.admin });
    await launch.built.sign();
    await launch.built.submit();
    await waitForTx(provider as never, launch.built.txHash);
    protoDeployment = launch.deployment;
    writeFileSync("preprod-protocol-settings.json", JSON.stringify(protoDeployment, null, 2) + "\n");
    protoRef = new ProtocolSettings({ ...protoInput, deployment: protoDeployment }).ref;
    log("protocol settings launched");
  }
  const protoSettingsUtxo = await findSettingsUtxo(provider as never, protoRef);
  assert(!!protoSettingsUtxo, "protocol settings UTxO found");
  const escrowScript = invoiceEscrowScript(protoRef);
  const escrowAddr = invoiceEscrowAddress(escrowScript, 0);
  const invoice = await issueInvoice(createInvoice({
    id: `inv-demo-${Date.now()}`, teamId: "team-1", walletLabel: "payroll", number: "2026-DEMO",
    client: { id: "member2", label: "Member 2 (payer)" },
    amount: [{ unit: "lovelace", quantity: ESCROW.toString() }], at: Date.now(),
  }));
  console.log(`  invoice ${invoice.id} issued docHash=${invoice.docHash?.slice(0, 16)}…`);
  // Fund the client (member2) from founder, then lock escrow from member2.
  await submit(
    [output({ address: member2Addr, value: { lovelace: ESCROW + 5n * ADA } })],
    [founder],
    founder,
  );
  const expiry = (await chainTime(provider as never)) + 300_000;
  const escrowDatum = await invoiceEscrowDatum({
    invoiceId: invoice.id, releaseAddress: founderAddr,
    assetPolicyId: "", assetName: "", amount: ESCROW,
    claimants: [kF, kM2], payerAddress: member2Addr, expiry,
  });
  const lockTx = await submit(
    [invoiceEscrowLockOutput({ script: escrowScript, datum: escrowDatum, value: { lovelace: ESCROW + 1n * ADA } })],
    [member2],
    member2,
  );
  const escrowUtxo = (await provider.fetchUTxOs(lockTx)).find((u) => u.output.address === escrowAddr);
  assert(!!escrowUtxo, `escrow locked (tx ${lockTx.slice(0, 12)}…)`);
  await submit(
    [
      ...claimInvoiceEscrowParts({
        script: escrowScript, escrowUtxo: escrowUtxo!, settingsUtxo: protoSettingsUtxo!,
        releaseAddress: founderAddr, assetPolicyId: "", assetName: "", amount: ESCROW, signerKeyHash: kF,
      }),
      validity({ from: await chainTime(provider as never), until: expiry - 1_000 }),
    ],
    [founder],
    founder,
  );
  log("founder claimed escrow to release address");
  const walletBefore5 = await lovelaceAt(entry.walletAddress);
  const depTx5 = await submit(
    depositTeamWalletParts({
      deployment: entry.walletDeployment, walletUtxo, datum: datumWithState(periodState),
      deposit: [{ unit: "lovelace", quantity: ESCROW.toString() }],
    }),
    [founder],
    founder,
  );
  walletUtxo = await fetchWallet(depTx5);
  assert((await lovelaceAt(entry.walletAddress)) - walletBefore5 === ESCROW, "claimed proceeds deposited into payroll wallet");

  // ── STEP 6 (F5) plutus rotation ──
  step(6, "Plutus rotation — settings_admin self-rotation");
  const sSeed = (await founder.getUtxos())[0];
  if (!sSeed) throw new Error("founder has no UTxO for plutus settings seed");
  const sDep: PlutusSettingsDeployment = plutusSettingsDeployment({
    seedUtxo: sSeed.input, closeThreshold: 3, applyDelay: 0,
  });
  const sAdminScript = settingsAdminScript(3);
  const { registerSettingsAdminParts } = await import("../src/index.js");
  await submit(registerSettingsAdminParts(sAdminScript), [founder], founder);
  const cfgOld = { members: [kF, kM2], threshold: 2 };
  const cfgNew = { members: [kF], threshold: 1 };
  const { launchPlutusSettingsParts } = await import("../src/index.js");
  await submit(
    launchPlutusSettingsParts({ deployment: sDep, seedUtxo: sSeed, config: cfgOld, signers: [kF, kM2], networkId: 0 }),
    [founder, member2],
    founder,
  );
  const sRef = plutusSettingsRefFor(sDep, 0);
  let pSettingsUtxo = await findSettingsUtxo(provider as never, sRef);
  assert(!!pSettingsUtxo, "plutus settings launched");
  const wSeed = (await founder.getUtxos())[0];
  if (!wSeed) throw new Error("founder has no UTxO for plutus wallet seed");
  const wDep: PlutusWalletDeployment = plutusWalletDeployment({
    seedUtxo: wSeed.input, settingsPolicy: sDep.settingsPolicy,
    settingsTokenName: SETTINGS_TOKEN, closeThreshold: 3,
  });
  const { registerTeamAdminParts, teamAdminScript, mintPlutusWalletParts, plutusWalletScript, closePlutusWalletParts } = await import("../src/index.js");
  await submit(
    registerTeamAdminParts(teamAdminScript({
      settingsPolicy: sDep.settingsPolicy, settingsTokenName: SETTINGS_TOKEN,
      walletTokenName: wDep.walletTokenName, closeThreshold: 3,
    })),
    [founder],
    founder,
  );
  await submit(
    mintPlutusWalletParts({
      deployment: wDep, config: cfgOld, settingsUtxo: pSettingsUtxo!,
      signers: [kF, kM2], seedUtxo: wSeed, datum: EMPTY,
    }),
    [founder, member2],
    founder,
  );
  const { plutusWalletAddress } = await import("../src/index.js");
  const { address: pAddr, walletHash: pHash } = plutusWalletAddress(wDep, 0);
  const fetchPWallet = async (): Promise<UTxO> => {
    for (let i = 0; i < 30; i++) {
      const outs = await provider.fetchAddressUTxOs(pAddr);
      const f = outs.find((u) => u.output.amount.some((a) => a.unit === pHash + wDep.walletTokenName && a.quantity === "1"));
      if (f) return f;
      await wait(3000);
    }
    throw new Error("plutus wallet not found");
  };
  let pWalletUtxo = await fetchPWallet();
  await submit(
    walletDepositParts({
      script: plutusWalletScript(wDep), walletUtxo: pWalletUtxo, datum: EMPTY,
      deposit: [{ unit: "lovelace", quantity: P_DEPOSIT.toString() }],
    }),
    [founder],
    founder,
  );
  pWalletUtxo = await fetchPWallet();
  log("plutus wallet minted + funded");

  // Rotate [F,M2] -> [F] via the settings instance itself.
  const dec = decodeTeamSettingsUtxo(pSettingsUtxo!);
  const prop = proposePlutusSettingsParts({
    deployment: sDep, settingsUtxo: pSettingsUtxo!, datum: dec.datum, config: dec.config,
    newConfig: cfgNew, validFrom: await chainTime(provider as never), signers: [kF, kM2], ttlMs: 3_000,
  });
  await submit(prop.parts, [founder, member2], founder);
  await waitUntil(provider as never, prop.applyAfter);
  pSettingsUtxo = await findSettingsUtxo(provider as never, sRef);
  const pend = decodeTeamSettingsUtxo(pSettingsUtxo!);
  await submit(
    applyPlutusSettingsParts({
      deployment: sDep, settingsUtxo: pSettingsUtxo!, datum: pend.datum, config: pend.config,
      validFrom: await chainTime(provider as never), signers: [kF, kM2],
    }),
    [founder, member2],
    founder,
  );
  pSettingsUtxo = await findSettingsUtxo(provider as never, sRef);
  const fin = decodeTeamSettingsUtxo(pSettingsUtxo!);
  assert(fin.config.members.length === 1 && fin.config.threshold === 1, "settings rotated live to founder-only (1-of-1)");

  // Spend with founder alone (new quorum); member2 no longer counts.
  const pSpend = (signers: string[]) => walletSpendParts({
    script: plutusWalletScript(wDep), walletUtxo: pWalletUtxo, settingsUtxo: pSettingsUtxo!,
    datum: EMPTY, payoutAddress: founderAddr,
    payoutAmount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
    changeAmount: pWalletUtxo.output.amount.map((a) => a.unit === "lovelace" ? { unit: a.unit, quantity: (BigInt(a.quantity) - ADA).toString() } : a),
    signers,
  });
  await submit(pSpend([kF]), [founder], founder);
  pWalletUtxo = await fetchPWallet();
  log("founder-only spend succeeded under rotated 1-of-1");

  // Close is impossible at close_threshold=3 with 1 member — fail-closed proof.
  let closeRejected = false;
  try {
    await submit(
      [
        ...closePlutusWalletParts({
          deployment: wDep, config: cfgNew, settingsUtxo: pSettingsUtxo!,
          signers: [kF], walletUtxo: pWalletUtxo,
        }),
        output({ address: founderAddr, value: { lovelace: 2_000_000n } }),
      ],
      [founder],
      founder,
    );
  } catch { closeRejected = true; }
  assert(closeRejected, "close refused: close_threshold (3) unreachable with 1 member — fail-closed");

  console.log("\n=== DEMO SUMMARY (Preprod) ===");
  console.log(`  payroll wallet: ${await lovelaceAt(entry.walletAddress)} lovelace`);
  console.log(`  founder:        ${await lovelaceAt(founderAddr)} lovelace`);
  console.log(`  member2:        ${await lovelaceAt(member2Addr)} lovelace`);
  console.log(`  plutus wallet:  ${await lovelaceAt(pAddr)} lovelace (open, close impossible at 1-of-1 vs close_threshold=3)`);
  console.log("\nDEMO COMPLETE — all six steps (F0–F5) passed on Preprod.");
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(`[demo-preprod] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
