import { deserializeDatum, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  approvalPolicyScript,
  approvalSpenderEntry,
  lovelaceTier,
  tokenTier,
} from "./approval-policy.js";
import {
  invoiceEscrowAddress,
  invoiceEscrowDatum,
  invoiceEscrowScript,
  invoiceIdHash,
} from "./invoice-escrow.js";
import { sha256Hex } from "./invoices.js";
import { createNativeAdmin, serializeNativeAdmin } from "./native-admin.js";
import {
  closePlutusWalletParts,
  mintPlutusWalletParts,
  plutusWalletDeployment,
  plutusWalletScript,
  teamAdminScript,
  uniqueWalletTokenName,
} from "./team-admin.js";
import {
  closePlutusSettingsParts,
  launchPlutusSettingsParts,
  plutusSettingsDeployment,
  plutusSettingsRefFor,
  settingsAdminScript,
} from "./settings-admin.js";
import { payrollWalletPolicy } from "./team-policy.js";
import type { TeamWalletDeployment } from "./team-wallet.js";

// Offline: Phase-2 script derivation/datum encoding are pure (blueprint is
// bundled by the pretest hook; run `aiken build` first on a fresh clone).

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);
const WALLET_HASH = "22".repeat(28);
const TOKEN_NAME = "57414c4c4554";

const DEPLOYMENT: TeamWalletDeployment = {
  seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
  settingsPolicy: "11".repeat(28),
  settingsTokenName: "73657474696e6773",
  walletTokenName: TOKEN_NAME,
  admin: serializeNativeAdmin(createNativeAdmin([A, B, C], 2)),
};

describe("approval_policy builder (Phase 2)", () => {
  it("derives a deterministic parameterized script", () => {
    const s1 = approvalPolicyScript({
      walletHash: WALLET_HASH,
      walletTokenName: TOKEN_NAME,
      tiers: [lovelaceTier(10_000_000n, [B, C])],
    });
    const s2 = approvalPolicyScript({
      walletHash: WALLET_HASH,
      walletTokenName: TOKEN_NAME,
      tiers: [lovelaceTier(10_000_000n, [B, C])],
    });
    expect(s1.code).toBe(s2.code);
    expect(s1.version).toBe("V3");
    const entry = approvalSpenderEntry(s1);
    expect(entry.data).toBe(0);
    expect(entry.scriptHash).toMatch(/^[0-9a-f]{56}$/);
  });

  it("rejects malformed tiers locally (mirrors publish check)", () => {
    expect(() =>
      approvalPolicyScript({ walletHash: WALLET_HASH, walletTokenName: TOKEN_NAME, tiers: [] }),
    ).toThrow(/at least one tier/);
    expect(() =>
      approvalPolicyScript({
        walletHash: WALLET_HASH,
        walletTokenName: TOKEN_NAME,
        tiers: [lovelaceTier(-1n, [B])],
      }),
    ).toThrow(/bound/);
    expect(() =>
      approvalPolicyScript({
        walletHash: WALLET_HASH,
        walletTokenName: TOKEN_NAME,
        tiers: [lovelaceTier(1n, [])],
      }),
    ).toThrow(/at least one signer/);
    expect(() =>
      approvalPolicyScript({
        walletHash: WALLET_HASH,
        walletTokenName: TOKEN_NAME,
        tiers: [lovelaceTier(1n, [B]), tokenTier("", "", 2n, [C])],
      }),
    ).toThrow(/duplicate tier/);
  });

  it("payroll policy can include the approval spender", () => {
    const base = payrollWalletPolicy(DEPLOYMENT, { weeklyMaxLovelace: 100_000_000n });
    expect(base.scripts).toHaveLength(1); // period only (no recipients/feeCap)
    const withApproval = payrollWalletPolicy(DEPLOYMENT, {
      weeklyMaxLovelace: 100_000_000n,
      approvalTiers: [lovelaceTier(10_000_000n, [B, C])],
    });
    expect(withApproval.scripts).toHaveLength(2);
    expect(withApproval.datum.spenders).toHaveLength(2);
    expect(withApproval.datum.spenders[1]!.data).toBe(0);
  });
});

describe("team_admin builder (Phase 2c)", () => {
  const CONFIG = { members: [A, B, C], threshold: 2 };
  const dep = plutusWalletDeployment({
    seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
    settingsPolicy: "11".repeat(28),
    settingsTokenName: "73657474696e6773",
    closeThreshold: 3,
  });

  it("derives unique per-seed token names and a matching admin hash", () => {
    expect(uniqueWalletTokenName("ab".repeat(32))).toBe("ab".repeat(16));
    expect(uniqueWalletTokenName("ab".repeat(32))).not.toBe(
      uniqueWalletTokenName("cd".repeat(32)),
    );
    expect(dep.walletTokenName).toBe("00".repeat(16));
    const script = teamAdminScript({
      settingsPolicy: dep.settingsPolicy,
      settingsTokenName: dep.settingsTokenName,
      walletTokenName: dep.walletTokenName,
      closeThreshold: 3,
    });
    expect(dep.adminHash).toMatch(/^[0-9a-f]{56}$/);
    expect(plutusWalletScript(dep).version).toBe("V3");
    expect(() => teamAdminScript({ ...dep, closeThreshold: 0 })).toThrow(/closeThreshold/);
  });

  it("builders refuse under-threshold / under-close-threshold signers", () => {
    const settingsUtxo = {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: { address: "addr_test1qpv3hk8x3x9xnc9v4x8c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4", amount: [] },
    } as never;
    const seedUtxo = {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: { address: "addr_test1qpv3hk8x3x9xnc9v4x8c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4", amount: [] },
    } as never;
    expect(() =>
      mintPlutusWalletParts({
        deployment: dep, config: CONFIG, settingsUtxo, signers: [A],
        seedUtxo, datum: { spenders: [], depositors: [] },
      }),
    ).toThrow(/needs 2/);
    expect(() =>
      closePlutusWalletParts({
        deployment: dep, config: CONFIG, settingsUtxo, signers: [A, B],
        walletUtxo: seedUtxo,
      }),
    ).toThrow(/needs 3/);
    expect(() =>
      mintPlutusWalletParts({
        deployment: dep, config: CONFIG, settingsUtxo, signers: [A, "dd".repeat(28)],
        seedUtxo, datum: { spenders: [], depositors: [] },
      }),
    ).toThrow(/not in the current team config/);
  });
});

describe("settings_admin builder (P2c completion, branch)", () => {
  const dep = plutusSettingsDeployment({
    seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
    closeThreshold: 3,
    applyDelay: 0,
  });
  const CONFIG = { members: [A, B, C], threshold: 2 };
  const fakeUtxo = {
    input: { txHash: "00".repeat(32), outputIndex: 0 },
    output: {
      address:
        "addr_test1qpv3hk8x3x9xnc9v4x8c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4c4",
      amount: [],
    },
  } as never;

  it("derives a deterministic authorizer + settings policy (no hash cycle)", () => {
    expect(settingsAdminScript(3).code).toBe(settingsAdminScript(3).code);
    expect(settingsAdminScript(3).code).not.toBe(settingsAdminScript(2).code);
    expect(dep.adminHash).toMatch(/^[0-9a-f]{56}$/);
    expect(dep.settingsPolicy).toMatch(/^[0-9a-f]{56}$/);
    expect(dep.settingsPolicy).not.toBe(dep.adminHash);
    const ref = plutusSettingsRefFor(dep, 0);
    expect(ref.policyId).toBe(dep.settingsPolicy);
    expect(ref.address.startsWith("addr_test")).toBe(true);
    expect(() => settingsAdminScript(0)).toThrow(/closeThreshold/);
  });

  it("launch/close builders refuse under-quorum and non-member signers", () => {
    expect(() =>
      launchPlutusSettingsParts({
        deployment: dep, seedUtxo: fakeUtxo, config: CONFIG, signers: [A],
      }),
    ).toThrow(/needs 2/);
    expect(() =>
      launchPlutusSettingsParts({
        deployment: dep, seedUtxo: fakeUtxo, config: CONFIG,
        signers: [A, "dd".repeat(28)],
      }),
    ).toThrow(/not in the current team config/);
    expect(() =>
      closePlutusSettingsParts({
        deployment: dep, settingsUtxo: fakeUtxo, config: CONFIG, signers: [A, B],
      }),
    ).toThrow(/needs 3/);
  });
});

describe("invoice_escrow builder (Phase 2)", () => {
  const settings = {
    policyId: "11".repeat(28),
    tokenName: "73657474696e6773",
    address: "addr_test1wpscriptplaceholder000000000000000000000000000",
  };

  it("derives script + address from the protocol settings ref", () => {
    const script = invoiceEscrowScript(settings);
    expect(script.version).toBe("V3");
    expect(invoiceEscrowAddress(script, 0)).toMatch(/^addr_test1/);
    expect(invoiceEscrowAddress(script, 1)).toMatch(/^addr1/);
  });

  it("encodes the datum with invoice hash, parties and tiers of option", async () => {
    const RELEASE =
      "addr_test1qpjus7gr5g05eyzyje8t7jnz4lyt3xdvlsxwv9nf0gnz7xaqht48ryhyyx43ku43n6x9dp0d5r6p0eu8z7f4x8fjf9rsweq55c";
    const data = await invoiceEscrowDatum({
      invoiceId: "inv-2026-001",
      releaseAddress: RELEASE,
      assetPolicyId: "",
      assetName: "",
      amount: 25_000_000n,
      claimants: [A, B],
      payerAddress: RELEASE,
      expiry: 1_700_000_000_000,
    });
    const json = deserializeDatum<{ constructor?: number | bigint; fields?: unknown[] }>(
      serializeData(data, "Mesh"),
    );
    expect(Number(json.constructor)).toBe(0);
    expect(json.fields).toHaveLength(8);
    expect(await invoiceIdHash("inv-2026-001")).toBe(await sha256Hex("inv-2026-001"));

    const noPayer = await invoiceEscrowDatum({
      invoiceId: "inv-2",
      releaseAddress: RELEASE,
      assetPolicyId: "",
      assetName: "",
      amount: 1n,
      claimants: [A],
      expiry: 1,
    });
    const json2 = deserializeDatum<{ fields?: { constructor?: number | bigint }[] }>(
      serializeData(noPayer, "Mesh"),
    );
    expect(Number(json2.fields?.[6]?.constructor)).toBe(1); // None
  });
});
