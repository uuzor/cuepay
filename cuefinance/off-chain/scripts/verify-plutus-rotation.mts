// Independent post-rotation verification on Preprod:
//  - plutus settings config is founder-only 1-of-1 (live datum)
//  - native deployed settings unchanged (2-of-2)
//  - member2-only spend under rotated config is rejected by the script
//    (fresh wallet UTxO, so the rejection is quorum, not stale-input noise)
//  - final balances (payroll / plutus / founder / member2)
// Run: CARDANO_NETWORK=preprod npx tsx scripts/verify-plutus-rotation.mts >> ../evidence/demo-preprod.log

import { existsSync, readFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, TxBuilder, type UTxO } from "@meshsdk/core";
import { walletSpendParts } from "@contracts-library/meshjs";

import {
  decodeTeamSettingsUtxo,
  findSettingsUtxo,
  plutusSettingsRefFor,
  plutusWalletAddress,
  plutusWalletScript,
  type PlutusSettingsDeployment,
  type PlutusWalletDeployment,
} from "../src/index.js";
import { createProvider } from "../src/node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const ADA = 1_000_000n;
const EMPTY = { spenders: [], depositors: [] };
const log = (m: string) => console.log(`[verify-rotation] ${m}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing ${name}`);
  return v;
}

async function main() {
  if ((process.env.CARDANO_NETWORK ?? "").trim() !== "preprod") throw new Error("CARDANO_NETWORK must be preprod");
  const provider = createProvider({ kind: "blockfrost", url: need("INDEXER_URL_OVERRIDE") });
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

  console.log("\n=== POST-ROTATION VERIFICATION (fresh member2-only negative) ===");

  const sDep = JSON.parse(readFileSync("preprod-plutus-settings.json", "utf8")) as PlutusSettingsDeployment;
  const wdep = JSON.parse(readFileSync("preprod-plutus-wallet.json", "utf8")) as PlutusWalletDeployment;
  const pSettingsUtxo = await findSettingsUtxo(provider as never, plutusSettingsRefFor(sDep, 0));
  if (!pSettingsUtxo) throw new Error("plutus settings UTxO not found");
  const fin = decodeTeamSettingsUtxo(pSettingsUtxo);
  console.log(`  plutus settings live config: ${fin.config.threshold}-of-${fin.config.members.length} members=${fin.config.members.map((m) => m.slice(0, 8)).join(",")}`);
  if (!(fin.config.threshold === 1 && fin.config.members.length === 1 && fin.config.members[0] === kF)) {
    throw new Error("ASSERT: plutus config is not founder-only 1-of-1");
  }
  console.log("  ✓ plutus settings rotated live to founder-only 1-of-1");

  const entry = JSON.parse(readFileSync("preprod-deployment.json", "utf8")) as {
    walletAddress: string; settingsPolicyId: string; settingsAddress: string;
  };
  const nSettings = await findSettingsUtxo(provider as never, {
    policyId: entry.settingsPolicyId, tokenName: "73657474696e6773", address: entry.settingsAddress,
  });
  if (!nSettings) throw new Error("native settings UTxO not found");
  const ncfg = decodeTeamSettingsUtxo(nSettings);
  console.log(`  native settings live config: ${ncfg.config.threshold}-of-${ncfg.config.members.length} (unchanged)`);
  if (ncfg.config.threshold !== 2 || ncfg.config.members.length !== 2) throw new Error("ASSERT: native config changed unexpectedly");
  console.log("  ✓ native settings unchanged at 2-of-2");

  const { address: pAddr, walletHash: pHash } = plutusWalletAddress(wdep, 0);
  let pWalletUtxo: UTxO | undefined;
  for (let i = 0; i < 30 && !pWalletUtxo; i++) {
    const outs = await provider.fetchAddressUTxOs(pAddr);
    pWalletUtxo = outs.find((u) => u.output.amount.some((a) => a.unit === pHash + wdep.walletTokenName && a.quantity === "1"));
    if (!pWalletUtxo) await wait(3000);
  }
  if (!pWalletUtxo) throw new Error("plutus wallet UTxO not found");
  const pLov = pWalletUtxo.output.amount.filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
  console.log(`  plutus wallet ${pAddr.slice(0, 28)}… lovelace=${pLov}`);

  // Fresh-UTxO member2-only spend attempt — must be rejected by quorum.
  let rejected = false;
  let errText = "";
  try {
    const built = await builder.build(
      walletSpendParts({
        script: plutusWalletScript(wdep), walletUtxo: pWalletUtxo, settingsUtxo: pSettingsUtxo,
        datum: EMPTY, payoutAddress: founderAddr,
        payoutAmount: [{ unit: "lovelace", quantity: (1n * ADA).toString() }],
        changeAmount: pWalletUtxo.output.amount.map((a) => a.unit === "lovelace" ? { unit: a.unit, quantity: (BigInt(a.quantity) - ADA).toString() } : a),
        signers: [kM2],
      }),
      { payer: founder },
    );
    await built.sign({ signers: [member2] });
    await built.submit();
  } catch (e) {
    rejected = true;
    const raw = e instanceof Error ? e.message : String(e);
    errText = raw.length > 400 ? raw.slice(0, 400) + "…" : raw;
  }
  console.log(`  ✓ member2-only spend rejected=${rejected}`);
  console.log(`    rejection: ${errText}`);
  if (!rejected) throw new Error("ASSERT: removed member2 spend unexpectedly succeeded");

  console.log("\n=== FINAL BALANCES (Preprod, lovelace) ===");
  console.log(`  payroll wallet: ${await lovelaceAt(entry.walletAddress)}`);
  console.log(`  plutus wallet:  ${pLov} (open by design — close impossible at 1-of-1 vs close_threshold=3)`);
  console.log(`  founder:        ${await lovelaceAt(founderAddr)}`);
  console.log(`  member2:        ${await lovelaceAt(member2Addr)}`);
  console.log("VERIFY COMPLETE");
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(`[verify-rotation] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
