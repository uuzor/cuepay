// Deploy a cuefinance team to Cardano Preprod for manual frontend testing.
//
// Why Preprod: browser CIP-30 wallets (Nami/Eternl/Lace) operate on
// preview/preprod/mainnet — they cannot practically sign against a
// localhost Yaci devnet with a custom genesis. This script performs the
// SAME builder sequences the devnet suites prove (native admin path by
// default; --plutus for settings_admin + team_admin governance) against
// Preprod via Blockfrost/Demeter, then prints the frontend registry entry
// to import into the browser (localStorage) for /wallets testing.
//
// Prerequisites (secrets stay in off-chain/.env.local — never commit):
//   CARDANO_NETWORK=preprod
//   DEMETER_API_KEY=<key>            (or BLOCKFROST_API_KEY + INDEXER_URL override below)
//   FOUNDER_MNEMONIC="word word …"   (funded on Preprod, pays seeds/fees/deposit)
//   MEMBER2_MNEMONIC="…"  MEMBER3_MNEMONIC="…"   (quorum members; names via MEMBER*_LABEL)
//   TEAM_THRESHOLD=2                 (optional, default 2)
//   TEAM_NAME="Cuefinance Demo"      (optional)
// Flags: --plan (print addresses/balances/steps, submit nothing),
//        --plutus (settings_admin + team_admin governance),
//        --protocol (also launch the protocol Settings pause instance)
//
// Run:  npx tsx scripts/deploy-preprod.mts [--plan] [--plutus] [--protocol]
// Fund Preprod wallets from the faucet first (see PREPROD.md).

import { existsSync } from "node:fs";
import { writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, TxBuilder, type UTxO } from "@meshsdk/core";

import {
  createNativeAdmin,
  launchTeamSettingsParts,
  mintTeamWalletParts,
  payrollWalletPolicy,
  plutusSettingsDeployment,
  plutusWalletDeployment,
  registerNativeAdminParts,
  registerSettingsAdminParts,
  registerTeamAdminParts,
  settingsAdminScript,
  teamAdminScript,
  teamSettingsDeployment,
  teamWalletDeployment,
  depositTeamWalletParts,
  launchPlutusSettingsParts,
  mintPlutusWalletParts,
  plutusSettingsRefFor,
  teamSettingsRefFor,
  findSettingsUtxo,
  type PlutusSettingsDeployment,
  type PlutusWalletDeployment,
  type TeamSettingsDeployment,
  type TeamWalletDeployment,
} from "../src/index.js";
import { createProvider, waitForTx } from "../src/node.js";
import { buildRegisterNativeAdminTx, launchSettings } from "../src/settings.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const PLAN = process.argv.includes("--plan");
const PLUTUS = process.argv.includes("--plutus");
const PROTOCOL = process.argv.includes("--protocol");
const ADA = 1_000_000n;
const log = (m: string) => console.log(`[deploy-preprod] ${m}`);

function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing required env ${name} — see PREPROD.md (set it in off-chain/.env.local)`);
  return v;
}

function mnemonicWords(name: string): string[] {
  return need(name).split(/\s+/).filter(Boolean);
}

async function main() {
  const networkName = (process.env.CARDANO_NETWORK ?? "").trim();
  if (networkName !== "preprod") {
    throw new Error(
      `CARDANO_NETWORK must be "preprod" for this script (got "${networkName || "unset"}"). ` +
        `Refusing to deploy elsewhere — set it in ../.env or off-chain/.env.local.`,
    );
  }
  if ((process.env.INDEXER_URL ?? "").trim()) {
    throw new Error("INDEXER_URL is set (devnet seam) — unset it so the public Preprod provider is used.");
  }
  const apiKey = process.env.DEMETER_API_KEY?.trim() || process.env.BLOCKFROST_API_KEY?.trim();
  if (!apiKey) throw new Error("Missing DEMETER_API_KEY (or BLOCKFROST_API_KEY) — see PREPROD.md.");
  const providerUrl =
    process.env.INDEXER_URL_OVERRIDE?.trim() ||
    (process.env.DEMETER_API_KEY?.trim()
      ? `https://${process.env.DEMETER_API_KEY.trim()}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`
      : "https://cardano-preprod.blockfrost.io/api/v0");
  const threshold = Number(process.env.TEAM_THRESHOLD ?? "2");
  const depositAda = Number(process.env.WALLET_DEPOSIT_ADA ?? "100");
  if (!Number.isFinite(depositAda) || depositAda <= 0) throw new Error(`WALLET_DEPOSIT_ADA must be a positive number, got ${process.env.WALLET_DEPOSIT_ADA}`);
  const depositLovelace = BigInt(Math.round(depositAda * 1_000_000));
  const teamName = process.env.TEAM_NAME?.trim() || "Cuefinance Demo";

  const provider = process.env.DEMETER_API_KEY?.trim()
    ? createProvider({ kind: "blockfrost", url: providerUrl })
    : new (await import("@meshsdk/core")).BlockfrostProvider(apiKey);
  const builder = new TxBuilder({ network: "preprod", provider });

  // Members: founder (MEMBER1) + MEMBER2..n from env, labels optional.
  const memberSpecs: { label: string; mnemonic: string[] }[] = [
    { label: process.env.MEMBER1_LABEL?.trim() || "Founder", mnemonic: mnemonicWords("FOUNDER_MNEMONIC") },
  ];
  for (let i = 2; i <= 5; i++) {
    const raw = process.env[`MEMBER${i}_MNEMONIC`]?.trim();
    if (raw) {
      memberSpecs.push({
        label: process.env[`MEMBER${i}_LABEL`]?.trim() || `Member ${i}`,
        mnemonic: raw.split(/\s+/).filter(Boolean),
      });
    }
  }
  if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > memberSpecs.length) {
    throw new Error(`TEAM_THRESHOLD must be 1..${memberSpecs.length} (configured members), got ${threshold}`);
  }

  const wallets = memberSpecs.map(
    (m) => new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: m.mnemonic },
    }),
  );
  await Promise.all(wallets.map((w) => w.init()));
  const founder = wallets[0]!;
  const keyHashes: string[] = [];
  const memberAddresses: string[] = [];
  for (let i = 0; i < wallets.length; i++) {
    const addr = await wallets[i]!.getChangeAddress();
    memberAddresses.push(addr);
    const { deserializeAddress } = await import("@meshsdk/core");
    const hash = deserializeAddress(addr).pubKeyHash;
    if (!hash) throw new Error(`member ${i + 1} has no payment key hash`);
    keyHashes.push(hash);
    const utxos = await provider.fetchAddressUTxOs(addr);
    const bal = utxos.reduce((s: bigint, u: UTxO) => s + u.output.amount.filter((a) => a.unit === "lovelace").reduce((x, a) => x + BigInt(a.quantity), 0n), 0n);
    log(`${memberSpecs[i]!.label}: ${addr.slice(0, 24)}… key=${hash.slice(0, 10)}… balance=${bal} lovelace`);
    if (i === 0 && bal < depositLovelace + 15n * ADA) {
      throw new Error(
        `Founder balance ${bal} lovelace is too low for deployment (need deposit ${depositAda} ADA + ~15 ADA overhead for seeds, stake deposits, min-UTxO outputs and fees). Fund it from the Preprod faucet — see PREPROD.md.`,
      );
    }
  }
  log(`governance: ${PLUTUS ? "plutus (settings_admin + team_admin)" : "native"} · threshold ${threshold}-of-${wallets.length} · team "${teamName}"`);
  if (PLAN) {
    log("PLAN mode — no transactions will be submitted. Re-run without --plan to deploy.");
    return;
  }

  const signers = wallets.slice(0, Math.max(threshold, 1));
  const signerHashes = keyHashes.slice(0, Math.max(threshold, 1));
  async function submit(parts: Parameters<TxBuilder["build"]>[0], signerWallets: MeshWallet[], payer: MeshWallet) {
    const built = await builder.build(parts, { payer });
    await built.sign({ signers: signerWallets });
    try {
      await built.submit();
    } catch (e) {
      try {
        await provider.submitTx(built.signedTx!);
      } catch (e2) {
        console.log("[deploy-preprod] node submit error:", e2 instanceof Error ? e2.message : String(e2));
      }
      throw e;
    }
    const hash = built.txHash;
    log(`submitted ${hash.slice(0, 16)}…`);
    await waitForTx(provider as never, hash);
    return hash;
  }
  // Script txs need a distinct collateral UTxO. A single faucet UTxO fails
  // on-chain with InsufficientCollateral — split to ≥3 UTxOs up front.
  {
    const { output } = await import("@meshsdk/core");
    for (let i = 0; i < 4; i++) {
      const current = await founder.getUtxos();
      if ((current?.length ?? 0) >= 3) break;
      log(`founder utxos=${current?.length ?? 0} — splitting 5 ADA to self for collateral/seed separation`);
      await submit(
        [output({ address: await founder.getChangeAddress(), value: { lovelace: 5_000_000n } })],
        [founder],
        founder,
      );
    }
  }
  const seedOf = async (): Promise<UTxO> => {
    const utxos = await founder.getUtxos();
    const s = utxos?.[0];
    if (!s) throw new Error("Founder wallet has no UTxOs");
    return s;
  };

  let settingsPolicyId = "";
  let settingsAddress = "";
  let walletAddress = "";
  let walletHash = "";
  let walletTokenName = "";
  let nativeSettings: TeamSettingsDeployment | undefined;
  let plutusSettings: PlutusSettingsDeployment | undefined;
  let nativeWallet: TeamWalletDeployment | undefined;
  let plutusWallet: PlutusWalletDeployment | undefined;
  const cfg = { members: keyHashes, threshold };

  if (!PLUTUS) {
    const admin = createNativeAdmin(keyHashes, threshold);
    await submit(registerNativeAdminParts(admin, signerHashes), signers, founder);
    const seed1 = await seedOf();
    nativeSettings = teamSettingsDeployment({ txHash: seed1.input.txHash, outputIndex: seed1.input.outputIndex }, admin, 0);
    await submit(
      launchTeamSettingsParts({ deployment: nativeSettings, seedUtxo: seed1, signers: signerHashes, networkId: 0 }),
      signers,
      founder,
    );
    const ref = teamSettingsRefFor(nativeSettings, 0);
    settingsPolicyId = ref.policyId;
    settingsAddress = ref.address;
    const seed2 = await seedOf();
    nativeWallet = teamWalletDeployment(
      {
        seedUtxo: seed2.input,
        settingsPolicy: ref.policyId,
        settingsTokenName: "73657474696e6773",
        walletTokenName: "57414c4c4554",
      },
      admin,
    );
    const policy = payrollWalletPolicy(nativeWallet, {
      recipients: [await founder.getChangeAddress()],
      weeklyMaxLovelace: 100n * ADA,
      feeCapLovelace: 5n * ADA,
    });
    await submit(
      mintTeamWalletParts({
        deployment: nativeWallet, signers: signerHashes, seedUtxo: seed2,
        datum: policy.datum, registerScripts: policy.scripts, networkId: 0,
      }),
      signers,
      founder,
    );
    const { teamWalletAddress } = await import("../src/index.js");
    const wa = teamWalletAddress(nativeWallet, 0);
    walletAddress = wa.address;
    walletHash = wa.walletHash;
    walletTokenName = nativeWallet.walletTokenName;
    // Fund 100 ADA.
    const utxos = await provider.fetchAddressUTxOs(walletAddress);
    const wUtxo = utxos.find((u: UTxO) => u.output.amount.some((a) => a.unit === walletHash + walletTokenName && a.quantity === "1"));
    if (!wUtxo) throw new Error("minted wallet UTxO not found");
    await submit(
      depositTeamWalletParts({
        deployment: nativeWallet, walletUtxo: wUtxo, datum: policy.datum,
        deposit: [{ unit: "lovelace", quantity: depositLovelace.toString() }],
      }),
      [founder],
      founder,
    );
    log(`native wallet funded: ${walletAddress}`);
  } else {
    const closeThreshold = Math.max(threshold + 1, 3);
    await submit(registerSettingsAdminParts(settingsAdminScript(closeThreshold)), [founder], founder);
    const seed1 = await seedOf();
    plutusSettings = plutusSettingsDeployment({ seedUtxo: seed1.input, closeThreshold, applyDelay: 0 });
    await submit(
      launchPlutusSettingsParts({ deployment: plutusSettings, seedUtxo: seed1, config: cfg, signers: signerHashes, networkId: 0 }),
      signers,
      founder,
    );
    settingsPolicyId = plutusSettings.settingsPolicy;
    settingsAddress = plutusSettingsRefFor(plutusSettings, 0).address;
    const seed2 = await seedOf();
    plutusWallet = plutusWalletDeployment({
      seedUtxo: seed2.input,
      settingsPolicy: settingsPolicyId,
      settingsTokenName: "73657474696e6773",
      closeThreshold,
    });
    const { plutusWalletAddress } = await import("../src/index.js");
    const wa = plutusWalletAddress(plutusWallet, 0);
    walletAddress = wa.address;
    walletHash = wa.walletHash;
    walletTokenName = plutusWallet.walletTokenName;
    await submit(
      registerTeamAdminParts(teamAdminScript({
        settingsPolicy: settingsPolicyId,
        settingsTokenName: "73657474696e6773",
        walletTokenName,
        closeThreshold,
      })),
      [founder],
      founder,
    );
    const sUtxo = await findSettingsUtxo(provider, plutusSettingsRefFor(plutusSettings, 0));
    if (!sUtxo) throw new Error("plutus settings UTxO not found after launch");
    await submit(
      mintPlutusWalletParts({
        deployment: plutusWallet, config: cfg, settingsUtxo: sUtxo,
        signers: signerHashes, seedUtxo: seed2, datum: { spenders: [], depositors: [] },
      }),
      signers,
      founder,
    );
    const utxos = await provider.fetchAddressUTxOs(walletAddress);
    const wUtxo = utxos.find((u: UTxO) => u.output.amount.some((a) => a.unit === walletHash + walletTokenName && a.quantity === "1"));
    if (!wUtxo) throw new Error("minted plutus wallet UTxO not found");
    const { walletDepositParts } = await import("../src/index.js");
    await submit(
      walletDepositParts({
        script: (await import("../src/index.js")).plutusWalletScript(plutusWallet),
        walletUtxo: wUtxo,
        datum: { spenders: [], depositors: [] },
        deposit: [{ unit: "lovelace", quantity: depositLovelace.toString() }],
      }),
      [founder],
      founder,
    );
    log(`plutus wallet funded: ${walletAddress}`);
  }

  let protocolNote = "";
  if (PROTOCOL) {
    const reg = await buildRegisterNativeAdminTx({ provider: provider as never, wallet: founder, network: "preprod" });
    await reg.built.sign();
    await reg.built.submit();
    await waitForTx(provider as never, reg.built.txHash);
    const launch = await launchSettings({
      provider: provider as never, wallet: founder, network: "preprod", admin: reg.admin, applyDelay: 0,
    });
    await launch.built.sign();
    await launch.built.submit();
    await waitForTx(provider as never, launch.built.txHash);
    protocolNote = `protocol settings policy ${launch.deployment.admin.hash.slice(0, 12)}… (admin script)`;
    writeFileSync("preprod-protocol-settings.json", JSON.stringify(launch.deployment, null, 2) + "\n");
    log(`protocol settings launched (${protocolNote}); saved preprod-protocol-settings.json`);
  }

  const entry = {
    id: walletHash.slice(0, 16),
    workspaceName: teamName,
    governance: PLUTUS ? "plutus" : "native",
    template: "payroll",
    threshold,
    members: memberSpecs.map((m, i) => ({
      label: m.label,
      address: memberAddresses[i] ?? "",
      keyHash: keyHashes[i],
      role: i === 0 ? "admin" : "approver",
    })),
    walletAddress,
    walletHash,
    walletTokenName,
    settingsPolicyId,
    settingsAddress,
    ...(nativeWallet ? { walletDeployment: nativeWallet } : {}),
    ...(plutusWallet ? { plutusWalletDeployment: plutusWallet } : {}),
    ...(nativeSettings ? { settingsDeployment: nativeSettings } : {}),
    ...(plutusSettings ? { plutusSettingsDeployment: plutusSettings } : {}),
    createdAt: Date.now(),
  };
  writeFileSync("preprod-deployment.json", JSON.stringify(entry, null, 2) + "\n");
  log(`wrote preprod-deployment.json (wallet ${walletAddress})`);
  log("Frontend manual test: set NEXT_PUBLIC_INDEXER_URL to your read-only Preprod endpoint + NEXT_PUBLIC_CARDANO_NETWORK=preprod, run the frontend, then in the browser console: localStorage.setItem('cuefinance-deployments-v1', JSON.stringify([<entry from preprod-deployment.json>])) and open /wallets.");
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(`[deploy-preprod] FAILED: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
