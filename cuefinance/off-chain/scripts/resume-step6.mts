// Resume tail of demo-preprod Step 6 after a mint-build collateral failure:
// top up founder from member2, recover the plutus-governed settings instance
// from chain, mint + fund the plutus wallet, rotate it live, spend under
// the new quorum, and prove Close fail-closed at close_threshold=3.
// Run: CARDANO_NETWORK=preprod npx tsx scripts/resume-step6.mts >> ../evidence/demo-preprod.log

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, TxBuilder, output, type UTxO } from "@meshsdk/core";

import {
  applyPlutusSettingsParts,
  closePlutusWalletParts,
  createNativeAdmin,
  decodeTeamSettingsUtxo,
  findSettingsUtxo,
  launchPlutusSettingsParts,
  mintPlutusWalletParts,
  plutusSettingsDeployment,
  plutusSettingsRefFor,
  plutusWalletAddress,
  plutusWalletDeployment,
  plutusWalletScript,
  proposePlutusSettingsParts,
  registerTeamAdminParts,
  teamAdminScript,
  walletDepositParts,
  payrollWalletPolicy,
  spendTeamWalletParts,
  advanceSpendingPeriodState,
  periodBucket,
  WEEK_MS,
  type PlutusSettingsDeployment,
  type TeamWalletDeployment,
} from "../src/index.js";
import { walletSpendParts, spendingPeriodStateToData, type SpendingPeriodState, type WalletDatum } from "@contracts-library/meshjs";
import { createProvider, waitForTx, waitUntil } from "../src/node.js";
import { chainTime } from "../src/settings.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const ADA = 1_000_000n;
const SETTINGS_TOKEN = "73657474696e6773";
const EMPTY = { spenders: [], depositors: [] };
const log = (m: string) => console.log(`[resume-step6] ${m}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing ${name}`);
  return v;
}

async function main() {
  if ((process.env.CARDANO_NETWORK ?? "").trim() !== "preprod") throw new Error("CARDANO_NETWORK must be preprod");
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

  async function submit(parts: Parameters<TxBuilder["build"]>[0], signers: MeshWallet[], payer: MeshWallet): Promise<string> {
    const built = await builder.build(parts, { payer });
    await built.sign({ signers });
    try {
      await built.submit();
    } catch (e) {
      try { await provider.submitTx(built.signedTx!); } catch (e2) {
        console.log("[resume-step6] node submit error:", e2 instanceof Error ? e2.message : String(e2));
      }
      await waitForTx(provider as never, built.txHash);
      log(`submit ack ambiguous; tx landed ${built.txHash.slice(0, 12)}…`);
      return built.txHash;
    }
    await waitForTx(provider as never, built.txHash);
    return built.txHash;
  }

  // 1) Top up founder from member2's idle balance if short (Step-6 fees,
  //    deposits and min-UTxO outputs need ~11 ADA), then ensure ≥3 founder
  //    UTxOs with a ≥5 ADA seed candidate (distinct collateral input rule).
  {
    const lovOf = (u: UTxO) => u.output.amount.filter((a) => a.unit === "lovelace").reduce((x, a) => x + BigInt(a.quantity), 0n);
    let fBal = await lovelaceAt(founderAddr);
    log(`founder balance=${fBal} lovelace`);
    if (fBal < 11n * ADA) {
      const mBal = await lovelaceAt(member2Addr);
      const candidate = mBal > 9n * ADA ? 8n * ADA : mBal - (3n * ADA) / 2n;
      const send = candidate >= 2n * ADA ? candidate : 0n; // ≥2 ADA: safely above min-UTxO
      if (send > 0n) {
        const tx = await submit(
          [output({ address: founderAddr, value: { lovelace: send } })],
          [member2],
          member2,
        );
        log(`member2 topped up founder +${send} lovelace (tx ${tx.slice(0, 12)}…)`);
        for (let i = 0; i < 10; i++) {
          fBal = await lovelaceAt(founderAddr);
          if (fBal >= 11n * ADA) break;
          await wait(3000);
        }
        log(`founder balance after topup=${fBal} lovelace`);
      } else {
        log(`member2 balance ${mBal} too low to top up founder — payroll spend below`);
      }
    }
    // Payroll-spend topup (both members sign; founder is the allowlisted
    // recipient) so later stage fee upper-bounds cannot starve the build.
    if (fBal < 15n * ADA) {
      // Normalize founder UTxOs into ≥3 ADA chunks first: Mesh payer
      // selection over many 1 ADA UTxOs can leave sub-minimum change and
      // fail the build ("output holds X, less than the 969750 it needs").
      const lovSum = (u: UTxO) => u.output.amount.filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
      let bigNow = (await provider.fetchAddressUTxOs(founderAddr)).filter((u) => lovSum(u) >= 3n * ADA);
      if (bigNow.length < 2) {
        const splitTx = await submit(
          [
            output({ address: founderAddr, value: { lovelace: 3n * ADA } }),
            output({ address: founderAddr, value: { lovelace: 3n * ADA } }),
          ],
          [founder],
          founder,
        );
        log(`normalized founder utxos (split tx ${splitTx.slice(0, 12)}…)`);
        for (let i = 0; i < 10; i++) {
          const outs = await provider.fetchAddressUTxOs(founderAddr);
          if (outs.filter((u) => lovSum(u) >= 3n * ADA).length >= 2) break;
          await wait(3000);
        }
      } else {
        log(`founder utxos already normalized (${bigNow.length} chunks ≥3 ADA)`);
      }
      const entry = JSON.parse(readFileSync("preprod-deployment.json", "utf8")) as {
        walletAddress: string; walletHash: string; walletTokenName: string;
        settingsPolicyId: string; settingsAddress: string;
        walletDeployment: TeamWalletDeployment;
      };
      const policy = payrollWalletPolicy(entry.walletDeployment, {
        recipients: [founderAddr], weeklyMaxLovelace: 100n * ADA, feeCapLovelace: 5n * ADA,
      });
      const unit = entry.walletHash + entry.walletTokenName;
      let wUtxo: UTxO | undefined;
      for (let i = 0; i < 30 && !wUtxo; i++) {
        const outs = await provider.fetchAddressUTxOs(entry.walletAddress);
        wUtxo = outs.find((u) => u.output.amount.some((a) => a.unit === unit && a.quantity === "1"));
        if (!wUtxo) await wait(3000);
      }
      if (!wUtxo) throw new Error("payroll wallet UTxO not found for topup spend");
      let periodState: SpendingPeriodState = { period: 0, accSpend: 0 };
      try {
        const { deserializeDatum } = await import("@meshsdk/core");
        const json = deserializeDatum<{ fields?: { map?: { k: { bytes: string }; v: { fields?: { int?: bigint }[] } }[] }[] }>(wUtxo.output.plutusData!);
        const eData = (json.fields?.[0]?.map ?? []).find((e) => e.k.bytes === policy.periodScriptHash)?.v;
        const ints = eData?.fields?.map((f) => Number(f.int ?? 0)) ?? [];
        if (ints.length === 2) periodState = { period: ints[0]!, accSpend: ints[1]! };
      } catch { /* keep zero state */ }
      const datumWithState = (st: SpendingPeriodState): WalletDatum => ({
        ...policy.datum,
        spenders: policy.datum.spenders.map((e) =>
          e.scriptHash === policy.periodScriptHash
            ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(st) }
            : e,
        ),
      });
      const now = await chainTime(provider as never);
      const bucket = periodBucket(now, WEEK_MS);
      let validFrom = now;
      let validUntil = Math.min(now + 300_000, bucket.end - 1_000);
      if (validUntil <= validFrom) { validFrom = bucket.end; validUntil = bucket.end + 300_000; }
      const pay = 10n * ADA;
      const next = advanceSpendingPeriodState(periodState, pay, validFrom, WEEK_MS);
      const nSettings = await findSettingsUtxo(provider as never, {
        policyId: entry.settingsPolicyId, tokenName: SETTINGS_TOKEN, address: entry.settingsAddress,
      });
      if (!nSettings) throw new Error("native settings UTxO not found for payroll topup");
      const tx = await submit(
        spendTeamWalletParts({
          deployment: entry.walletDeployment, walletUtxo: wUtxo, settingsUtxo: nSettings,
          datum: datumWithState(next), signers: [kF, kM2],
          spenderScripts: policy.scripts, validFrom, validUntil,
          payout: { address: founderAddr, amount: [{ unit: "lovelace", quantity: pay.toString() }] },
        }),
        [founder, member2],
        founder,
      );
      log(`payroll spend topped up founder +10 ADA (tx ${tx.slice(0, 12)}…)`);
      for (let i = 0; i < 10; i++) {
        fBal = await lovelaceAt(founderAddr);
        if (fBal >= 15n * ADA) break;
        await wait(3000);
      }
      log(`founder balance after payroll topup=${fBal} lovelace`);
    }
    for (let i = 0; i < 3; i++) {
      const utxos = await provider.fetchAddressUTxOs(founderAddr);
      if (utxos.length >= 3) break;
      const tx = await submit(
        [output({ address: founderAddr, value: { lovelace: 5n * ADA } })],
        [founder],
        founder,
      );
      log(`split 5 ADA (tx ${tx.slice(0, 12)}…); founder utxos=${utxos.length}`);
    }
    const utxos = await provider.fetchAddressUTxOs(founderAddr);
    const max = utxos.reduce((m: bigint, u: UTxO) => { const v = lovOf(u); return v > m ? v : m; }, 0n);
    log(`founder utxos=${utxos.length} max=${max} lovelace`);
    if (max < 5n * ADA) throw new Error(`largest founder UTxO ${max} < 5 ADA seed minimum for mint build`);
  }

  // 2) Recover plutus settings instance: scan founder txs for the settings
  //    launch (output carrying the settings NFT + our genesis config), then
  //    reconstruct the deployment by trying launch inputs as seed.
  // Demeter 404s on count=100 (below Blockfrost's documented max) — fall back.
  let txs: { tx_hash: string }[];
  try {
    txs = (await provider.get(`addresses/${founderAddr}/transactions?order=desc&count=100`)) as { tx_hash: string }[];
  } catch {
    txs = (await provider.get(`addresses/${founderAddr}/transactions?order=desc&count=30`)) as { tx_hash: string }[];
  }
  let sDep: PlutusSettingsDeployment | null = null;
  let settingsPolicyId = "";
  for (const t of txs) {
    const outs = await provider.fetchUTxOs(t.tx_hash);
    const sOut = outs.find((u) => u.output.plutusData && u.output.amount.some((a) => a.unit.endsWith(SETTINGS_TOKEN) && a.unit.length === 56 + SETTINGS_TOKEN.length));
    if (!sOut) continue;
    let members: string[] = [];
    try { members = decodeTeamSettingsUtxo(sOut).config.members; } catch { continue; }
    if (!members.includes(kF) || !members.includes(kM2)) continue;
    const policyId = sOut.output.amount.find((a) => a.unit.endsWith(SETTINGS_TOKEN))!.unit.slice(0, 56);
    const details = (await provider.get(`txs/${t.tx_hash}/utxos`)) as { inputs: { address: string; tx_hash: string; output_index: number }[] };
    for (const inp of details.inputs) {
      if (inp.address !== founderAddr) continue;
      const cand = plutusSettingsDeployment({
        seedUtxo: { txHash: inp.tx_hash, outputIndex: inp.output_index },
        closeThreshold: 3,
        applyDelay: 0,
      });
      if (cand.settingsPolicy === policyId) { sDep = cand; settingsPolicyId = policyId; break; }
    }
    if (sDep) { log(`recovered plutus settings policy=${policyId.slice(0, 12)}… from tx ${t.tx_hash.slice(0, 12)}…`); break; }
  }
  if (!sDep) throw new Error("plutus settings instance not recoverable from chain history");
  writeFileSync("preprod-plutus-settings.json", JSON.stringify(sDep, null, 2) + "\n");
  const sRef = plutusSettingsRefFor(sDep, 0);
  let pSettingsUtxo = await findSettingsUtxo(provider as never, sRef);
  if (!pSettingsUtxo) throw new Error("plutus settings UTxO not fetchable");
  const cfgOld = decodeTeamSettingsUtxo(pSettingsUtxo).config;
  log(`live plutus config: ${cfgOld.threshold}-of-${cfgOld.members.length}`);

  // 3) Register team_admin credential FIRST (its tx may spend the seed
  //    candidate — picking the seed before registering caused a stale-input
  //    mint failure), then pick a fresh seed. A fixed wallet token name
  //    keeps the deployment independent of which seed survives.
  const WALLET_TOKEN = "57414c4c4554";
  const teamAdmin = teamAdminScript({
    settingsPolicy: settingsPolicyId, settingsTokenName: SETTINGS_TOKEN,
    walletTokenName: WALLET_TOKEN, closeThreshold: 3,
  });
  const { registerTeamAdminParts } = await import("../src/index.js");
  // The demo run already registered this credential before its mint build
  // failed (submit was awaited). Re-registering an existing script
  // credential is rejected on-chain, so attempt best-effort WITHOUT
  // waitForTx on failure; the mint below is the definitive check.
  try {
    const regBuilt = await builder.build(registerTeamAdminParts(teamAdmin), { payer: founder });
    await regBuilt.sign({ signers: [founder] });
    await regBuilt.submit();
    await waitForTx(provider as never, regBuilt.txHash);
    log(`team_admin credential registered (tx ${regBuilt.txHash.slice(0, 12)}…)`);
  } catch (e) {
    let nodeErr = "";
    try { await provider.submitTx((e as { signedTx?: string }).signedTx ?? ""); } catch (e2) { nodeErr = e2 instanceof Error ? e2.message : String(e2); }
    log(`team_admin registration did not land (${nodeErr.slice(0, 160)}…) — assuming already registered from the demo run; mint will verify`);
  }
  const founderUtxos = await provider.fetchAddressUTxOs(founderAddr);
  const seed = founderUtxos.sort((x: UTxO, y: UTxO) => {
    const lx = x.output.amount.filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
    const ly = y.output.amount.filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
    return ly > lx ? 1 : -1;
  })[0];
  if (!seed) throw new Error("no founder seed utxo after registration");
  const wdep = plutusWalletDeployment({
    seedUtxo: seed.input,
    settingsPolicy: settingsPolicyId,
    settingsTokenName: SETTINGS_TOKEN,
    walletTokenName: WALLET_TOKEN,
    closeThreshold: 3,
  });
  writeFileSync("preprod-plutus-wallet.json", JSON.stringify(wdep, null, 2) + "\n");
  await submit(
    mintPlutusWalletParts({
      deployment: wdep, config: cfgOld, settingsUtxo: pSettingsUtxo,
      signers: [kF, kM2], seedUtxo: seed, datum: EMPTY,
    }),
    [founder, member2],
    founder,
  );
  const { address: pAddr, walletHash: pHash } = plutusWalletAddress(wdep, 0);
  const fetchPWallet = async (): Promise<UTxO> => {
    for (let i = 0; i < 30; i++) {
      const outs = await provider.fetchAddressUTxOs(pAddr);
      const f = outs.find((u) => u.output.amount.some((a) => a.unit === pHash + wdep.walletTokenName && a.quantity === "1"));
      if (f) return f;
      await wait(3000);
    }
    throw new Error("plutus wallet not found");
  };
  let pWalletUtxo = await fetchPWallet();
  const depTx = await submit(
    walletDepositParts({
      script: plutusWalletScript(wdep), walletUtxo: pWalletUtxo, datum: EMPTY,
      deposit: [{ unit: "lovelace", quantity: (2n * ADA).toString() }],
    }),
    [founder],
    founder,
  );
  pWalletUtxo = await fetchPWallet();
  log(`plutus wallet minted+funded (deposit tx ${depTx.slice(0, 12)}…)`);

  // 4) Rotate [F,M2] -> [F] via settings_admin itself.
  const cfgNew = { members: [kF], threshold: 1 };
  const dec = decodeTeamSettingsUtxo(pSettingsUtxo);
  const prop = proposePlutusSettingsParts({
    deployment: sDep, settingsUtxo: pSettingsUtxo, datum: dec.datum, config: dec.config,
    newConfig: cfgNew, validFrom: await chainTime(provider as never), signers: [kF, kM2], ttlMs: 180_000,
  });
  await submit(prop.parts, [founder, member2], founder);
  await waitUntil(provider as never, prop.applyAfter);
  pSettingsUtxo = (await findSettingsUtxo(provider as never, sRef))!;
  const pend = decodeTeamSettingsUtxo(pSettingsUtxo);
  await submit(
    applyPlutusSettingsParts({
      deployment: sDep, settingsUtxo: pSettingsUtxo, datum: pend.datum, config: pend.config,
      validFrom: await chainTime(provider as never), signers: [kF, kM2],
    }),
    [founder, member2],
    founder,
  );
  pSettingsUtxo = (await findSettingsUtxo(provider as never, sRef))!;
  const fin = decodeTeamSettingsUtxo(pSettingsUtxo);
  console.log(`  ✓ settings rotated live by its own quorum: ${fin.config.threshold}-of-${fin.config.members.length}`);

  // 5) Spend 1 ADA with founder alone; removed member2 must fail.
  const spendParts = (signers: string[]) => walletSpendParts({
    script: plutusWalletScript(wdep), walletUtxo: pWalletUtxo, settingsUtxo: pSettingsUtxo!,
    datum: EMPTY, payoutAddress: founderAddr,
    payoutAmount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
    changeAmount: pWalletUtxo.output.amount.map((a) => a.unit === "lovelace" ? { unit: a.unit, quantity: (BigInt(a.quantity) - ADA).toString() } : a),
    signers,
  });
  // Discriminating negative FIRST (build/submit must fail; nothing lands):
  // a member2-only spend under the rotated 1-of-1 [founder] config.
  let m2OnlyRejected = false;
  let m2Err = "";
  try {
    const built = await builder.build(spendParts([kM2]), { payer: founder });
    await built.sign({ signers: [member2] });
    await built.submit();
    await waitForTx(provider as never, built.txHash);
  } catch (e) { m2OnlyRejected = true; m2Err = e instanceof Error ? e.message : String(e); }
  console.log(`  ✓ member2-only spend under rotated config rejected=${m2OnlyRejected}${m2Err ? ` (${m2Err.slice(0, 120)}…)` : ""}`);
  if (!m2OnlyRejected) throw new Error("ASSERT: removed member2 spend unexpectedly succeeded");
  // Defensive refetch in case the negative attempt somehow landed.
  pWalletUtxo = await fetchPWallet();
  await submit(spendParts([kF]), [founder], founder);
  pWalletUtxo = await fetchPWallet();
  console.log("  ✓ founder-only spend submitted");

  // 6) Close must fail: close_threshold=3 unreachable with 1 member.
  let closeRejected = false;
  try {
    await submit(
      [
        ...closePlutusWalletParts({
          deployment: wdep, config: cfgNew, settingsUtxo: pSettingsUtxo!,
          signers: [kF], walletUtxo: pWalletUtxo,
        }),
        output({ address: founderAddr, value: { lovelace: 2_000_000n } }),
      ],
      [founder],
      founder,
    );
  } catch { closeRejected = true; }
  console.log(`  ✓ close refused fail-closed (close_threshold=3 unreachable at 1 member): rejected=${closeRejected}`);
  if (!closeRejected) throw new Error("ASSERT: close unexpectedly succeeded");

  console.log("\n=== RESUME SUMMARY (Preprod Step 6 tail) ===");
  console.log(`  plutus wallet: ${await lovelaceAt(pAddr)} lovelace (open by design — close impossible at 1-of-1)`);
  console.log(`  founder:       ${await lovelaceAt(founderAddr)} lovelace`);
  console.log("STEP 6 COMPLETE");
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(`[resume-step6] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
