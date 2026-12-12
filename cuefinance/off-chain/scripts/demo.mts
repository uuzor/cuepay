// cuefinance core demo — the six FRONTEND.md steps (F0–F5) as one scripted
// end-to-end scenario against a local devnet, before the frontend exists.
//
//   STEP 1 (F0) identity: member/client/employee wallets + keyhashes
//   STEP 2 (F1) team + payroll wallet created (native admin) and funded
//   STEP 3 (F2) payment request → maker–checker approvals → signed spend
//   STEP 4 (F3) payroll run: 5 employees, one batch tx, re-run is a no-op
//   STEP 5 (F4) invoice issued → escrow locked by payer → claimed → deposited
//   STEP 6 (F5) plutus rotation: settings_admin self-rotation, spend under
//              the new quorum, removed member refused, close at close_threshold
//
// Run (devnet up):  INDEXER_URL=http://localhost:8080/api/v1/ \
//                    YACI_ADMIN_URL=http://localhost:10000 npx tsx scripts/demo.mts
// Exits non-zero on the first failed expectation. Output is the demo evidence.

import {
  SETTINGS_TOKEN_NAME,
  spendingPeriodStateToData,
  walletDepositParts,
  walletSpendParts,
  type SpendingPeriodState,
  type WalletDatum,
} from "@contracts-library/meshjs";
import {
  deserializeAddress,
  MeshWallet,
  TxBuilder,
  validity,
  YaciProvider,
  type BuiltTx,
  type UTxO,
} from "@meshsdk/core";

import { findSettingsUtxo } from "../src/contract.js";
import {
  claimInvoiceEscrowParts,
  invoiceEscrowAddress,
  invoiceEscrowDatum,
  invoiceEscrowLockOutput,
  invoiceEscrowScript,
} from "../src/invoice-escrow.js";
import {
  createInvoice,
  issueInvoice,
} from "../src/invoices.js";
import {
  createNativeAdmin,
  registerNativeAdminParts,
  type NativeAdmin,
} from "../src/native-admin.js";
import { resolveNetwork, waitForTx, waitUntil } from "../src/node.js";
import {
  createPaymentRequest,
  createPayrollRunRequests,
  isApproved,
  markExecuted,
  markQueued,
  recordDecision,
  selectBatchItems,
  submitRequest,
  chunkBatchItems,
  type ApprovalPolicy,
  type PaymentRequest,
} from "../src/payment-requests.js";
import { chainTime, launchSettings, buildRegisterNativeAdminTx, ProtocolSettings } from "../src/settings.js";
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
} from "../src/settings-admin.js";
import {
  advanceSpendingPeriodState,
  payrollWalletPolicy,
  periodBucket,
  WEEK_MS,
  type PayrollPolicy,
} from "../src/team-policy.js";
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
} from "../src/team-admin.js";
import {
  launchTeamSettingsParts,
  teamSettingsDeployment,
  teamSettingsRefFor,
  decodeTeamSettingsUtxo,
  type TeamSettingsDeployment,
} from "../src/team-settings.js";
import {
  batchTeamWalletParts,
  depositTeamWalletParts,
  mintTeamWalletParts,
  spendTeamWalletParts,
  teamWalletAddress,
  teamWalletDeployment,
  type TeamWalletDeployment,
} from "../src/team-wallet.js";
import { output } from "@meshsdk/core";

const INDEXER = process.env.INDEXER_URL ?? "http://localhost:8080/api/v1/";
const ADMIN = process.env.YACI_ADMIN_URL ?? "http://localhost:10000";
const ADA = 1_000_000n;
const EMPTY = { spenders: [], depositors: [] };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function step(n: number, title: string, slice: string) {
  console.log(`\n=== STEP ${n}/6 (${slice}) ${title} ===`);
}
function ok(msg: string) { console.log(`  ✓ ${msg}`); }
function assert(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
  ok(msg);
}

async function poll<T>(fn: () => Promise<T>, okFn: (v: T) => boolean, tries = 90, ms = 1000): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (okFn(last)) return last;
    await wait(ms);
  }
  throw new Error("poll timeout");
}

function brewed(provider: YaciProvider) {
  const b = MeshWallet.brew();
  const words = Array.isArray(b) ? b : String(b).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  return { wallet, words };
}

async function keyHashOf(w: MeshWallet): Promise<string> {
  const { pubKeyHash } = deserializeAddress(await w.getChangeAddress());
  if (!pubKeyHash) throw new Error("no pubkeyhash");
  return pubKeyHash;
}

async function rawCount(addr: string): Promise<number> {
  try {
    const base = INDEXER.endsWith("/") ? INDEXER : `${INDEXER}/`;
    const r = await fetch(`${base}addresses/${addr}/utxos`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return 0;
    const j = (await r.json()) as unknown[];
    return Array.isArray(j) ? j.length : 0;
  } catch { return 0; }
}

async function topupUntil(addr: string, ada: number, want: number) {
  for (let i = 0; i < 20; i++) {
    if ((await rawCount(addr)) >= want) return;
    try {
      await fetch(`${ADMIN.replace(/\/$/, "")}/local-cluster/api/addresses/topup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: addr, adaAmount: ada }),
        signal: AbortSignal.timeout(25_000),
      });
    } catch { /* retry */ }
    await wait(2_000);
  }
  throw new Error(`topup failed for ${addr}`);
}

const provider = new YaciProvider(INDEXER, ADMIN);
const a = brewed(provider);
const b = brewed(provider);
const c = brewed(provider);
const d = brewed(provider);
const clientBrew = brewed(provider);
const wA = a.wallet, wB = b.wallet, wC = c.wallet, wD = d.wallet, wClient = clientBrew.wallet;
await Promise.all([wA.init(), wB.init(), wC.init(), wD.init(), wClient.init()]);
const kA = await keyHashOf(wA);
const kB = await keyHashOf(wB);
const kC = await keyHashOf(wC);
const kD = await keyHashOf(wD);
const addrA = await wA.getChangeAddress();
const addrClient = await wClient.getChangeAddress();
const employeeWallets: MeshWallet[] = [];
const employees: string[] = [];
for (let i = 0; i < 5; i++) {
  const e = brewed(provider);
  await e.wallet.init();
  employeeWallets.push(e.wallet);
  employees.push(await e.wallet.getChangeAddress());
}
await topupUntil(addrA, 10_000, 3);
await topupUntil(await wB.getChangeAddress(), 100, 1);
await topupUntil(await wC.getChangeAddress(), 100, 1);
await topupUntil(await wD.getChangeAddress(), 100, 1);
await topupUntil(addrClient, 100, 2);
const network = await resolveNetwork(
  { network: "preview", networkId: 0, provider: { kind: "yaci", url: INDEXER, adminUrl: ADMIN }, mnemonic: a.words },
  provider,
);
const builder = new TxBuilder({ network, provider });

async function submit(parts: Parameters<TxBuilder["build"]>[0], signers: MeshWallet[], payer: MeshWallet): Promise<string> {
  const built: BuiltTx = await builder.build(parts, { payer });
  await built.sign({ signers });
  try {
    await built.submit();
  } catch (e) {
    // Ambiguous Mesh submit (slow devnet ACK): success iff tx landed.
    try {
      await waitForTx(provider, built.txHash, undefined, 30_000);
      console.log(`  (submit ack ambiguous; tx landed ${built.txHash.slice(0, 12)}…)`);
      return built.txHash;
    } catch { throw e; }
  }
  await waitForTx(provider, built.txHash);
  return built.txHash;
}

async function lovelaceAt(address: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce((s, u) => s + u.output.amount.filter((x) => x.unit === "lovelace").reduce((x, y) => x + BigInt(y.quantity), 0n), 0n);
}

async function spendWindow(): Promise<{ validFrom: number; validUntil: number }> {
  const now = await chainTime(provider);
  const bucket = periodBucket(now, WEEK_MS);
  let validFrom = now;
  let validUntil = Math.min(now + 120_000, bucket.end - 1_000);
  if (validUntil <= validFrom) { validFrom = bucket.end; validUntil = bucket.end + 120_000; }
  return { validFrom, validUntil };
}

// ───────────────────────── STEP 1 (F0): identity ─────────────────────────
step(1, "Identity — members, client, employees", "F0");
console.log(`  A (admin/maker)     ${kA.slice(0, 12)}…`);
console.log(`  B (finance mgr)     ${kB.slice(0, 12)}…`);
console.log(`  C (approver)        ${kC.slice(0, 12)}…`);
console.log(`  D (rotation member) ${kD.slice(0, 12)}…`);
console.log(`  client              ${addrClient.slice(0, 24)}…`);
console.log(`  employees           ${employees.length} wallets`);
ok("wallets initialized + funded from devnet faucet");

// ─────────────────────── STEP 2 (F1): team + wallet ──────────────────────
step(2, "Team + payroll wallet (native admin)", "F1");
const nativeAdmin: NativeAdmin = createNativeAdmin([kA, kB, kC], 2);
await submit(registerNativeAdminParts(nativeAdmin, [kA, kB]), [wA, wB], wA);
const settingsSeed = (await wA.getUtxos())[0];
const teamSettings: TeamSettingsDeployment = teamSettingsDeployment(
  { txHash: settingsSeed.input.txHash, outputIndex: settingsSeed.input.outputIndex },
  nativeAdmin,
  0,
);
await submit(
  launchTeamSettingsParts({ deployment: teamSettings, seedUtxo: settingsSeed, signers: [kA, kB], networkId: 0 }),
  [wA, wB],
  wA,
);
const teamRef = teamSettingsRefFor(teamSettings, 0);
let nativeSettingsUtxo = await poll(() => findSettingsUtxo(provider, teamRef), (u): u is UTxO => u !== undefined);
ok(`team settings launched (policy ${teamRef.policyId.slice(0, 12)}…)`);

const walletSeed = (await wA.getUtxos())[0];
const walletDep: TeamWalletDeployment = teamWalletDeployment(
  {
    seedUtxo: walletSeed.input,
    settingsPolicy: teamRef.policyId,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: "57414c4c4554",
  },
  nativeAdmin,
);
const policy: PayrollPolicy = payrollWalletPolicy(walletDep, {
  recipients: [addrA, ...employees],
  weeklyMaxLovelace: 100n * ADA,
  feeCapLovelace: 5n * ADA,
});
const baseDatum = policy.datum;
let periodState: SpendingPeriodState = { period: 0, accSpend: 0 };
const datumWithState = (state: SpendingPeriodState): WalletDatum => ({
  ...baseDatum,
  spenders: baseDatum.spenders.map((e) =>
    e.scriptHash === policy.periodScriptHash
      ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(state) }
      : e,
  ),
});
await submit(
  mintTeamWalletParts({
    deployment: walletDep, signers: [kA, kB], seedUtxo: walletSeed,
    datum: policy.datum, registerScripts: policy.scripts, networkId: 0,
  }),
  [wA, wB],
  wA,
);
const { address: walletAddr, walletHash } = teamWalletAddress(walletDep, 0);
const fetchPayrollUtxo = async (): Promise<UTxO> =>
  poll(async () => (await provider.fetchAddressUTxOs(walletAddr)).find((u) => u.output.amount.some((x) => x.unit === walletHash + walletDep.walletTokenName && x.quantity === "1")), (u): u is UTxO => u !== undefined);
let walletUtxo = await fetchPayrollUtxo();
await submit(
  depositTeamWalletParts({
    deployment: walletDep, walletUtxo, datum: baseDatum,
    deposit: [{ unit: "lovelace", quantity: (1000n * ADA).toString() }],
  }),
  [wA],
  wA,
);
walletUtxo = await fetchPayrollUtxo();
ok(`payroll wallet minted at ${walletAddr.slice(0, 28)}… funded 1000 ADA (period+allowlist+feecap spenders)`);

// ───────────────── STEP 3 (F2): request → approvals → spend ──────────────
step(3, "Payment request → approvals → signed spend", "F2");
const appPolicy: ApprovalPolicy = { defaultApprovals: 2 };
let requests: PaymentRequest[] = [];
const approveAll = (req: PaymentRequest): PaymentRequest => {
  const s1 = recordDecision(submitRequest(req), appPolicy, {
    approverKeyHash: kB, role: "finance-manager", at: Date.now(), decision: "approve",
  });
  return recordDecision(s1, appPolicy, {
    approverKeyHash: kC, role: "approver", at: Date.now(), decision: "approve",
  });
};
const bill = approveAll(createPaymentRequest({
  id: "bill-1", teamId: "team-1", walletLabel: "payroll", kind: "direct",
  counterparty: { id: "emp1", label: "Employee 1", address: employees[0]! },
  amount: [{ unit: "lovelace", quantity: (10n * ADA).toString() }],
  requestedBy: kA, at: Date.now(),
}));
assert(isApproved(bill, appPolicy), `bill approved by B+C (maker A cannot self-approve)`);
requests = [bill];
{
  const sel = selectBatchItems(requests, appPolicy, { walletLabel: "payroll" });
  assert(sel.items.length === 1, "batch selection picked the approved bill");
  requests = markQueued(requests, sel.items, "batch-1");
  const { validFrom, validUntil } = await spendWindow();
  const next = advanceSpendingPeriodState(periodState, 10n * ADA, validFrom, WEEK_MS);
  const tx = await submit(
    spendTeamWalletParts({
      deployment: walletDep, walletUtxo, settingsUtxo: nativeSettingsUtxo,
      datum: datumWithState(next), signers: [kA, kB],
      spenderScripts: policy.scripts, validFrom, validUntil,
      payout: sel.items[0]!.payout,
    }),
    [wA, wB],
    wA,
  );
  periodState = next;
  walletUtxo = await fetchPayrollUtxo();
  requests = markExecuted(requests, "batch-1", tx);
  ok(`10 ADA paid to employee 1 (tx ${tx.slice(0, 12)}…)`);
}

// ───────────────────── STEP 4 (F3): payroll batch ────────────────────────
step(4, "Payroll run — 5 employees, one batch tx, re-run no-op", "F3");
const payrollReqs = createPayrollRunRequests({
  runId: "run-demo",
  teamId: "team-1",
  walletLabel: "payroll",
  requestedBy: kA,
  at: Date.now(),
  lines: employees.map((address, i) => ({
    employeeId: `emp${i + 1}`,
    label: `Employee ${i + 1}`,
    address,
    amount: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
  })),
}).map(approveAll);
requests = [...requests, ...payrollReqs];
{
  const sel = selectBatchItems(requests, appPolicy, { payrollRunId: "run-demo", kind: "payroll_line" });
  assert(sel.items.length === 5, `payroll selection: 5 lines (skipped ${sel.skipped.length})`);
  const chunks = chunkBatchItems(sel.items, 20);
  console.log(`  chunk plan: ${chunks.map((c) => c.length).join(" + ")} payouts`);
  requests = markQueued(requests, sel.items, "batch-payroll");
  const total = sel.items.reduce((s, i) => s + BigInt(i.payout.amount[0]!.quantity), 0n);
  const { validFrom, validUntil } = await spendWindow();
  const next = advanceSpendingPeriodState(periodState, total, validFrom, WEEK_MS);
  const tx = await submit(
    batchTeamWalletParts({
      deployment: walletDep, walletUtxo, settingsUtxo: nativeSettingsUtxo,
      datum: datumWithState(next), signers: [kA, kC],
      spenderScripts: policy.scripts, validFrom, validUntil,
      payouts: sel.items.map((i) => i.payout),
    }),
    [wA, wC],
    wA,
  );
  periodState = next;
  walletUtxo = await fetchPayrollUtxo();
  requests = markExecuted(requests, "batch-payroll", tx);
  ok(`payroll batch paid (tx ${tx.slice(0, 12)}…)`);
  const rerun = selectBatchItems(requests, appPolicy, { payrollRunId: "run-demo" });
  assert(rerun.items.length === 0, "re-running selection after execution is a no-op (exactly-once)");
}

// ───────────────────── STEP 5 (F4): invoice escrow ───────────────────────
step(5, "Invoice issued → escrow locked → claimed → deposited", "F4");
const protoInput = { provider, wallet: wA, network };
const protoReg = await buildRegisterNativeAdminTx(protoInput);
await (async () => {
  const b = protoReg.built;
  await b.sign();
  await b.submit();
  await waitForTx(provider, b.txHash, addrA);
})();
const protoLaunch = await launchSettings({ ...protoInput, applyDelay: 0, admin: protoReg.admin });
await protoLaunch.built.sign();
await protoLaunch.built.submit();
await waitForTx(provider, protoLaunch.built.txHash, addrA);
const proto = new ProtocolSettings({ ...protoInput, deployment: protoLaunch.deployment });
const protoSettingsUtxo = await poll(() => findSettingsUtxo(provider, proto.ref), (u): u is UTxO => u !== undefined);
const escrowScript = invoiceEscrowScript(proto.ref);
const escrowAddr = invoiceEscrowAddress(escrowScript, 0);
ok(`protocol settings launched (pause gate for escrow)`);

const invoice = await issueInvoice(createInvoice({
  id: "inv-demo-1", teamId: "team-1", walletLabel: "payroll", number: "2026-001",
  client: { id: "client-1", label: "Demo Client" },
  amount: [{ unit: "lovelace", quantity: (25n * ADA).toString() }],
  at: Date.now(),
}));
console.log(`  invoice ${invoice.id} issued, docHash ${invoice.docHash?.slice(0, 16)}…`);
const expiry = (await chainTime(provider)) + 120_000;
const escrowDatum = await invoiceEscrowDatum({
  invoiceId: invoice.id,
  releaseAddress: addrA,
  assetPolicyId: "",
  assetName: "",
  amount: 25n * ADA,
  claimants: [kA, kB],
  payerAddress: addrClient,
  expiry,
});
const lockTx = await submit(
  [invoiceEscrowLockOutput({ script: escrowScript, datum: escrowDatum, value: { lovelace: 27n * ADA } })],
  [wClient],
  wClient,
);
const escrowUtxo = (await provider.fetchUTxOs(lockTx)).find((u) => u.output.address === escrowAddr);
assert(!!escrowUtxo, `client locked 25 ADA escrow (tx ${lockTx.slice(0, 12)}…)`);
const walletBefore5 = await lovelaceAt(walletAddr);
await submit(
  [
    ...claimInvoiceEscrowParts({
      script: escrowScript,
      escrowUtxo: escrowUtxo!,
      settingsUtxo: protoSettingsUtxo,
      releaseAddress: addrA,
      assetPolicyId: "",
      assetName: "",
      amount: 25n * ADA,
      signerKeyHash: kA,
    }),
    validity({ from: await chainTime(provider), until: expiry - 1_000 }),
  ],
  [wA],
  wA,
);
ok("member A claimed escrow to release address");
await submit(
  depositTeamWalletParts({
    deployment: walletDep, walletUtxo, datum: datumWithState(periodState),
    deposit: [{ unit: "lovelace", quantity: (25n * ADA).toString() }],
  }),
  [wA],
  wA,
);
walletUtxo = await fetchPayrollUtxo();
const gained = (await lovelaceAt(walletAddr)) - walletBefore5;
assert(gained === 25n * ADA, `claimed proceeds deposited into payroll wallet (+${gained} lovelace)`);

// ───────────────── STEP 6 (F5): plutus rotation demo ─────────────────────
step(6, "Plutus rotation — settings_admin self-rotation + close thresholds", "F5");
const sSeed = (await wA.getUtxos())[0];
const sDep: PlutusSettingsDeployment = plutusSettingsDeployment({
  seedUtxo: sSeed.input, closeThreshold: 3, applyDelay: 0,
});
await submit(registerSettingsAdminParts(settingsAdminScript(3)), [wA], wA);
const cfgOld = { members: [kA, kB, kD], threshold: 2 };
const cfgNew = { members: [kA, kB, kC], threshold: 2 };
await submit(
  launchPlutusSettingsParts({ deployment: sDep, seedUtxo: sSeed, config: cfgOld, signers: [kA, kD], networkId: 0 }),
  [wA, wD],
  wA,
);
const sRef = plutusSettingsRefFor(sDep, 0);
let pSettingsUtxo = await poll(() => findSettingsUtxo(provider, sRef), (u): u is UTxO => u !== undefined);
ok("plutus-governed settings launched (genesis A,B,D)");

const wSeed = (await wA.getUtxos())[0];
const wDep: PlutusWalletDeployment = plutusWalletDeployment({
  seedUtxo: wSeed.input,
  settingsPolicy: sDep.settingsPolicy,
  settingsTokenName: SETTINGS_TOKEN_NAME,
  closeThreshold: 3,
});
await submit(
  registerTeamAdminParts(teamAdminScript({
    settingsPolicy: sDep.settingsPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: wDep.walletTokenName,
    closeThreshold: 3,
  })),
  [wA],
  wA,
);
await submit(
  mintPlutusWalletParts({
    deployment: wDep, config: cfgOld, settingsUtxo: pSettingsUtxo,
    signers: [kA, kB], seedUtxo: wSeed, datum: EMPTY,
  }),
  [wA, wB],
  wA,
);
const { address: pWalletAddr, walletHash: pHash } = plutusWalletAddress(wDep, 0);
const fetchPWallet = async (): Promise<UTxO> =>
  poll(async () => (await provider.fetchAddressUTxOs(pWalletAddr)).find((u) => u.output.amount.some((x) => x.unit === pHash + wDep.walletTokenName && x.quantity === "1")), (u): u is UTxO => u !== undefined);
let pWalletUtxo = await fetchPWallet();
await submit(
  walletDepositParts({
    script: plutusWalletScript(wDep), walletUtxo: pWalletUtxo, datum: EMPTY,
    deposit: [{ unit: "lovelace", quantity: (50n * ADA).toString() }],
  }),
  [wA],
  wA,
);
pWalletUtxo = await fetchPWallet();
ok("plutus wallet minted + funded 50 ADA");

// Rotate [A,B,D] -> [A,B,C] via the settings instance itself.
{
  const decoded = decodeTeamSettingsUtxo(pSettingsUtxo);
  const { parts, applyAfter } = proposePlutusSettingsParts({
    deployment: sDep, settingsUtxo: pSettingsUtxo, datum: decoded.datum,
    config: decoded.config, newConfig: cfgNew,
    validFrom: await chainTime(provider), signers: [kA, kD], ttlMs: 3_000,
  });
  await submit(parts, [wA, wD], wA);
  await waitUntil(provider, applyAfter);
  pSettingsUtxo = await poll(() => findSettingsUtxo(provider, sRef), (u): u is UTxO => u !== undefined);
  const pending = decodeTeamSettingsUtxo(pSettingsUtxo);
  await submit(
    applyPlutusSettingsParts({
      deployment: sDep, settingsUtxo: pSettingsUtxo, datum: pending.datum,
      config: pending.config, validFrom: await chainTime(provider), signers: [kA, kD],
    }),
    [wA, wD],
    wA,
  );
  pSettingsUtxo = await poll(() => findSettingsUtxo(provider, sRef), (u): u is UTxO => u !== undefined);
  ok("settings rotated live by its own quorum (D out, C in)");
}

// Spend under new quorum [A,C]; removed D refused.
const pSpend = (signers: string[]) =>
  walletSpendParts({
    script: plutusWalletScript(wDep),
    walletUtxo: pWalletUtxo,
    settingsUtxo: pSettingsUtxo,
    datum: EMPTY,
    payoutAddress: employees[0]!,
    payoutAmount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
    changeAmount: pWalletUtxo.output.amount.map((x) =>
      x.unit === "lovelace" ? { unit: x.unit, quantity: (BigInt(x.quantity) - ADA).toString() } : x,
    ),
    signers,
  });
try {
  const built = await builder.build(pSpend([kA, kD]), { payer: wA });
  await built.sign({ signers: [wA, wD] });
  await built.submit();
  throw new Error("removed-member spend unexpectedly succeeded");
} catch (e) {
  if (e instanceof Error && e.message === "removed-member spend unexpectedly succeeded") throw e;
  ok("removed member D spend refused on-chain");
}
await submit(pSpend([kA, kC]), [wA, wC], wA);
pWalletUtxo = await fetchPWallet();
ok("new-quorum spend [A,C] succeeded");

// Close plutus wallet: close_threshold = 3.
await submit(
  [
    ...closePlutusWalletParts({
      deployment: wDep, config: cfgNew, settingsUtxo: pSettingsUtxo,
      signers: [kA, kB, kC], walletUtxo: pWalletUtxo,
    }),
    output({ address: addrA, value: { lovelace: 2_000_000n } }),
  ],
  [wA, wB, wC],
  wA,
);
await poll(
  async () => (await provider.fetchAddressUTxOs(pWalletAddr)).some((u) => u.output.amount.some((x) => x.unit === pHash + wDep.walletTokenName)),
  (present) => !present,
);
ok("plutus wallet closed at close_threshold (3-of-3), NFT burned");

// ───────────────────────── SUMMARY ─────────────────────────
console.log("\n=== DEMO SUMMARY ===");
console.log(`  payroll wallet balance: ${await lovelaceAt(walletAddr)} lovelace`);
for (let i = 0; i < employees.length; i++) {
  console.log(`  employee ${i + 1} balance:    ${await lovelaceAt(employees[i]!)} lovelace`);
}
console.log(`  invoice ${invoice.id}: escrow claimed + deposited (settlementSource=deposit path in P1c tests)`);
console.log(`  plutus wallet: closed; plutus settings rotated live (D→C)`);
console.log("\nDEMO COMPLETE — all six steps (F0–F5) passed on devnet.");
process.exit(0);
