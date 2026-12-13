// Resume a partially-completed Preprod deployment: recover the Team
// Settings instance from chain (by scanning the founder's recent txs for
// the settings launch), then mint + fund the payroll wallet. Used when
// deploy-preprod.mts died mid-sequence (e.g. mint refused).
// Run: CARDANO_NETWORK=preprod WALLET_DEPOSIT_ADA=10 npx tsx scripts/resume-preprod.mts

import { existsSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { BlockfrostProvider, MeshWallet, TxBuilder, type UTxO } from "@meshsdk/core";

import {
  createNativeAdmin,
  decodeTeamSettingsUtxo,
  depositTeamWalletParts,
  findSettingsUtxo,
  mintTeamWalletParts,
  payrollWalletPolicy,
  teamWalletAddress,
  teamWalletDeployment,
} from "../src/index.js";
import { waitForTx } from "../src/node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const ADA = 1_000_000n;
const SETTINGS_TOKEN = "73657474696e6773";
const log = (m: string) => console.log(`[resume-preprod] ${m}`);

function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing ${name}`);
  return v;
}

async function main() {
  if ((process.env.CARDANO_NETWORK ?? "").trim() !== "preprod") {
    throw new Error("CARDANO_NETWORK must be preprod");
  }
  const key = need("DEMETER_API_KEY");
  const url = `https://${key}.cardano-preprod.blockfrost-m1.dmtr.host/api/v0`;
  const provider = new BlockfrostProvider(url);
  const builder = new TxBuilder({ network: "preprod", provider });

  const founder = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: need("FOUNDER_MNEMONIC").split(/\s+/) },
  });
  await founder.init();
  const member2 = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: need("MEMBER2_MNEMONIC").split(/\s+/) },
  });
  await member2.init();
  const founderAddr = await founder.getChangeAddress();
  const { deserializeAddress } = await import("@meshsdk/core");
  const kF = deserializeAddress(founderAddr).pubKeyHash!;
  const kM2 = deserializeAddress(await member2.getChangeAddress()).pubKeyHash!;
  const admin = createNativeAdmin([kF, kM2], 2);
  log(`founder ${founderAddr.slice(0, 24)}… member2 key ${kM2.slice(0, 10)}…`);

  // Recover settings instance: scan founder txs newest-first for an output
  // carrying the settings NFT whose datum config matches our members.
  const txs = (await provider.get(`addresses/${founderAddr}/transactions?order=desc&count=20`)) as { tx_hash: string }[];
  let settingsPolicyId = "";
  let settingsAddress = "";
  for (const t of txs) {
    const outs = await provider.fetchUTxOs(t.tx_hash);
    for (const u of outs) {
      const settingsAsset = u.output.amount.find((a) => a.unit.endsWith(SETTINGS_TOKEN) && a.unit.length === 56 + SETTINGS_TOKEN.length);
      if (settingsAsset && u.output.plutusData) {
        try {
          const cfg = decodeTeamSettingsUtxo(u).config;
          const memberSet = new Set(cfg.members);
          if (memberSet.has(kF) && memberSet.has(kM2)) {
            settingsPolicyId = settingsAsset.unit.slice(0, 56);
            settingsAddress = u.output.address;
            log(`found settings instance policy=${settingsPolicyId.slice(0, 12)}… in tx ${t.tx_hash.slice(0, 12)}…`);
            break;
          }
        } catch { /* not ours */ }
      }
    }
    if (settingsPolicyId) break;
  }
  if (!settingsPolicyId) throw new Error("No matching settings instance found in founder tx history");
  const ref = { policyId: settingsPolicyId, tokenName: SETTINGS_TOKEN, address: settingsAddress };
  const settingsUtxo = await findSettingsUtxo(provider as never, ref);
  if (!settingsUtxo) throw new Error("settings UTxO not fetchable by ref");

  // Ensure ≥3 founder UTxOs: script txs need a distinct collateral input,
  // and a single-UTxO wallet fails with InsufficientCollateral on-chain.
  for (let i = 0; i < 4; i++) {
    const now = await provider.fetchAddressUTxOs(founderAddr);
    if (now.length >= 3) break;
    log(`founder utxos=${now.length} — splitting 5 ADA to self for collateral/seed separation`);
    const splitBuilt = await builder.build(
      [(await import("@meshsdk/core")).output({ address: founderAddr, value: { lovelace: 5_000_000n } })],
      { payer: founder },
    );
    await splitBuilt.sign();
    await splitBuilt.submit();
    await waitForTx(provider as never, splitBuilt.txHash);
  }
  const founderUtxos = await provider.fetchAddressUTxOs(founderAddr);
  log(`founder utxos now: ${founderUtxos.length} (${founderUtxos.map((u) => u.output.amount.find((a) => a.unit === "lovelace")?.quantity).join(", ")})`);

  // Recover an already-minted wallet if a previous attempt landed the mint
  // but died at deposit: scan founder txs for the WALLET output, then find
  // the seed input whose derived script address matches that output.
  const recoverWallet = async () => {
    const { teamWalletAddress } = await import("../src/index.js");
    for (const t of txs) {
      const outs = await provider.fetchUTxOs(t.tx_hash);
      const wOut = outs.find((u) =>
        u.output.plutusData &&
        u.output.amount.some((a) => a.unit.endsWith("57414c4c4554") && a.quantity === "1"),
      );
      if (!wOut) continue;
      const details = (await provider.get(`txs/${t.tx_hash}/utxos`)) as {
        inputs: { address: string; tx_hash: string; output_index: number }[];
      };
      for (const inp of details.inputs) {
        if (inp.address !== founderAddr) continue;
        const depTry = teamWalletDeployment(
          {
            seedUtxo: { txHash: inp.tx_hash, outputIndex: inp.output_index },
            settingsPolicy: settingsPolicyId,
            settingsTokenName: SETTINGS_TOKEN,
            walletTokenName: "57414c4c4554",
          },
          admin,
        );
        if (teamWalletAddress(depTry, 0).address === wOut.output.address) {
          return depTry;
        }
      }
    }
    return null;
  };
  const seed = founderUtxos[0];
  if (!seed) throw new Error("founder has no UTxO to seed the wallet mint");

  let walletDep = await recoverWallet();
  let mintTx = "(recovered — mint already on-chain)";
  if (walletDep) {
    log(`recovered already-minted wallet (seed ${walletDep.seedUtxo.txHash.slice(0, 12)}…) — skipping mint`);
  } else {
    walletDep = teamWalletDeployment(
      {
        seedUtxo: seed.input,
        settingsPolicy: settingsPolicyId,
        settingsTokenName: SETTINGS_TOKEN,
        walletTokenName: "57414c4c4554",
      },
      admin,
    );
  }
  const policy = payrollWalletPolicy(walletDep, {
    recipients: [founderAddr],
    weeklyMaxLovelace: 100n * ADA,
    feeCapLovelace: 5n * ADA,
  });

  async function submitLogged(parts: Parameters<TxBuilder["build"]>[0], signers: MeshWallet[]) {
    const built = await builder.build(parts, { payer: founder });
    await built.sign({ signers });
    try {
      await built.submit();
    } catch (e) {
      try {
        await provider.submitTx(built.signedTx!);
      } catch (e2) {
        console.log("[resume-preprod] node submit error:", e2 instanceof Error ? e2.message : String(e2));
      }
      throw e;
    }
    await waitForTx(provider as never, built.txHash);
    return built.txHash;
  }

  if (mintTx === "(recovered — mint already on-chain)") {
    // skip mint
  } else {
    mintTx = await submitLogged(
      mintTeamWalletParts({
        deployment: walletDep,
        signers: [kF, kM2],
        seedUtxo: seed,
        datum: policy.datum,
        registerScripts: policy.scripts,
        networkId: 0,
      }),
      [founder, member2],
    );
    log(`mint submitted ${mintTx.slice(0, 16)}…`);
  }
  const { address: walletAddr, walletHash } = teamWalletAddress(walletDep, 0);
  const unit = walletHash + walletDep.walletTokenName;
  let wUtxo: UTxO | undefined;
  for (let i = 0; i < 30 && !wUtxo; i++) {
    const outs = await provider.fetchAddressUTxOs(walletAddr);
    wUtxo = outs.find((u) => u.output.amount.some((a) => a.unit === unit && a.quantity === "1"));
    if (!wUtxo) await new Promise((r) => setTimeout(r, 3000));
  }
  if (!wUtxo) throw new Error("wallet UTxO not found after mint");

  const depositAda = Number(process.env.WALLET_DEPOSIT_ADA ?? "10");
  const depTx = await submitLogged(
    depositTeamWalletParts({
      deployment: walletDep,
      walletUtxo: wUtxo,
      datum: policy.datum,
      deposit: [{ unit: "lovelace", quantity: (BigInt(Math.round(depositAda * 1_000_000))).toString() }],
    }),
    [founder],
  );
  log(`deposit submitted ${depTx.slice(0, 16)}…`);

  const entry = {
    id: walletHash.slice(0, 16),
    workspaceName: process.env.TEAM_NAME?.trim() || "Cuefinance Demo",
    governance: "native",
    template: "payroll",
    threshold: 2,
    members: [
      { label: "Founder", address: founderAddr, keyHash: kF, role: "admin" },
      { label: process.env.MEMBER2_LABEL?.trim() || "Member 2", address: await member2.getChangeAddress(), keyHash: kM2, role: "approver" },
    ],
    walletAddress: walletAddr,
    walletHash,
    walletTokenName: walletDep.walletTokenName,
    settingsPolicyId,
    settingsAddress,
    walletDeployment: walletDep,
    createdAt: Date.now(),
  };
  writeFileSync("preprod-deployment.json", JSON.stringify(entry, null, 2) + "\n");
  log(`wrote preprod-deployment.json wallet=${walletAddr}`);
  console.log(JSON.stringify({ walletAddress: walletAddr, settingsPolicyId, mintTx, depTx }, null, 2));
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(`[resume-preprod] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
