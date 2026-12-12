import { describe, expect, it } from "vitest";

import {
  adminFromSerialized,
  assertConfigMirrorsAdmin,
  assertNativeAdminCredential,
  assertNoKeyAdmin,
  assertQuorum,
  createNativeAdmin,
  formatLovelace,
  nativeAdminAuthorizationParts,
  nativeAdminCredential,
  nativeAdminRewardAddress,
  registerNativeAdminPart,
  registerNativeAdminParts,
  serializeNativeAdmin,
  singletonNativeAdmin,
  summarizeAdminAction,
} from "./native-admin.js";
import {
  serializeData,
} from "@meshsdk/core";
import {
  settingsDatumToData,
  walletConfigToData,
} from "@contracts-library/meshjs";
import {
  decodeTeamSettingsDatum,
  proposeTeamConfigParts,
  teamSettingsDeployment,
  teamSettingsParams,
  teamWalletConfig,
} from "./team-settings.js";
import { teamWalletScriptFromParams } from "./team-wallet.js";
import type { SettingsDatum } from "@contracts-library/meshjs";

// Offline: native script derivation is pure (hashing only).

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);
const D = "dd".repeat(28);
const ZERO_TX = "00".repeat(32);

describe("native M-of-N admin (Phase 0)", () => {
  it("derives a canonical hash independent of member order/duplicates", () => {
    const admin = createNativeAdmin([C, A, B, A], 2);
    expect(admin.members).toEqual([A, B, C]);
    expect(admin.threshold).toBe(2);
    expect(admin.hash).toMatch(/^[0-9a-f]{56}$/);
    expect(createNativeAdmin([A, B, C], 2).hash).toBe(admin.hash);
    expect(createNativeAdmin([A, B, C], 3).hash).not.toBe(admin.hash);
    expect(admin.script).toEqual({
      type: "atLeast",
      required: 2,
      scripts: [
        { type: "sig", keyHash: A },
        { type: "sig", keyHash: B },
        { type: "sig", keyHash: C },
      ],
    });
  });

  it("rejects empty member sets, bad hashes and out-of-range thresholds", () => {
    expect(() => createNativeAdmin([], 1)).toThrow(/at least one member/);
    expect(() => createNativeAdmin(["xyz"], 1)).toThrow(/56-hex/);
    expect(() => createNativeAdmin([A], 0)).toThrow(/threshold/);
    expect(() => createNativeAdmin([A, B], 3)).toThrow(/threshold/);
    expect(() => createNativeAdmin([A, A], 2)).toThrow(/threshold/);
  });

  it("round-trips through serialization and detects tampering", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    expect(adminFromSerialized(serializeNativeAdmin(admin))).toEqual(admin);
    expect(() =>
      adminFromSerialized({ ...serializeNativeAdmin(admin), members: [A, B] }),
    ).toThrow(/does not match/);
  });

  it("refuses key credentials in admin slots (the drain bug)", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    expect(() => assertNoKeyAdmin({ kind: "key", hash: A }, "wallet admin")).toThrow(
      /refusing a KEY admin/,
    );
    expect(() => assertNoKeyAdmin(nativeAdminCredential(admin), "wallet admin")).not.toThrow();
    expect(() =>
      assertNativeAdminCredential({ kind: "key", hash: A }, admin, "wallet admin"),
    ).toThrow(/refusing a KEY admin/);
    expect(() =>
      assertNativeAdminCredential(
        { kind: "script", hash: D },
        admin,
        "wallet admin",
      ),
    ).toThrow(/is not the team's native/);
  });

  it("team wallet script refuses a key-admin params object", () => {
    const admin = singletonNativeAdmin(A);
    expect(() =>
      teamWalletScriptFromParams(
        {
          seedUtxo: { txHash: ZERO_TX, outputIndex: 0 },
          settingsPolicy: "11".repeat(28),
          settingsTokenName: "73657474696e6773",
          walletTokenName: "57414c4c4554",
          admin: { kind: "key", hash: A },
        },
        admin,
      ),
    ).toThrow(/refusing a KEY admin/);
  });

  it("authorization parts: one native withdrawal + a guard per signer", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    const parts = nativeAdminAuthorizationParts(admin, [B, A, B]);
    expect(parts).toHaveLength(3); // withdrawal.native + guard A + guard B (deduped)
    expect(() => nativeAdminAuthorizationParts(admin, [D])).toThrow(
      /not a member/,
    );
  });

  it("quorum assert counts distinct member signers only", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    expect(() => assertQuorum(admin, [A])).toThrow(/quorum not met/);
    expect(() => assertQuorum(admin, [A, A])).toThrow(/quorum not met/);
    expect(() => assertQuorum(admin, [A, B])).not.toThrow();
  });

  it("registration part targets the native stake credential", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    expect(registerNativeAdminPart(admin)).toBeDefined();
    // Registration tx = certificate + signer guards, NO withdrawal: a
    // withdraw-0 in the same tx as its own registration is refused phase-1.
    expect(registerNativeAdminParts(admin, [A, B])).toHaveLength(3);
    expect(nativeAdminRewardAddress(admin, 0)).toMatch(/^stake_test/);
    expect(nativeAdminRewardAddress(admin, 1)).toMatch(/^stake1/);
  });

  it("config mirror: exact set + threshold required, order-insensitive", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    expect(() =>
      assertConfigMirrorsAdmin({ members: [C, B, A], threshold: 2 }, admin),
    ).not.toThrow();
    expect(() =>
      assertConfigMirrorsAdmin({ members: [A, B], threshold: 2 }, admin),
    ).toThrow(/migration ceremony/);
    expect(() =>
      assertConfigMirrorsAdmin({ members: [A, B, C], threshold: 1 }, admin),
    ).toThrow(/migration ceremony/);
    expect(() =>
      assertConfigMirrorsAdmin({ members: [A, B, C, D], threshold: 3 }, admin),
    ).toThrow(/migration ceremony/);
  });

  it("team settings params use the native credential for propose+apply", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    const deployment = teamSettingsDeployment(
      { txHash: ZERO_TX, outputIndex: 0 },
      admin,
      0,
    );
    const params = teamSettingsParams(deployment);
    expect(params.proposeAuth).toEqual({ kind: "script", hash: admin.hash });
    expect(params.applyAuth).toEqual({ kind: "script", hash: admin.hash });
    expect(teamWalletConfig(deployment)).toEqual({
      members: [A, B, C],
      threshold: 2,
    });
  });

  it("propose builder refuses a non-mirroring rotation", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    const deployment = teamSettingsDeployment(
      { txHash: ZERO_TX, outputIndex: 0 },
      admin,
      0,
    );
    const datum = {
      current: "00",
      next: null,
      nextApply: null,
    } as unknown as SettingsDatum;
    expect(() =>
      proposeTeamConfigParts({
        deployment,
        signers: [A, B],
        settingsUtxo: undefined as never,
        datum,
        currentConfig: { members: [A, B, C], threshold: 2 },
        newConfig: { members: [A, B], threshold: 2 },
        validFrom: 1_700_000_000_000,
      }),
    ).toThrow(/migration ceremony/);
  });

  it("decodes a Team Settings datum (current + pending WalletConfig)", () => {
    const cfg = { members: [A, B, C], threshold: 2 };
    const pendingCfg = { members: [C, B, A], threshold: 2 };
    const cbor = serializeData(
      settingsDatumToData({
        current: walletConfigToData(cfg),
        next: walletConfigToData(pendingCfg),
        nextApply: 1_700_000_000_000,
      }),
      "Mesh",
    );
    const decoded = decodeTeamSettingsDatum(cbor);
    expect(decoded.config).toEqual(cfg);
    expect(decoded.pending).toEqual(pendingCfg);
    expect(decoded.datum.nextApply).toBe(1_700_000_000_000);
    expect(() =>
      assertConfigMirrorsAdmin(decoded.config, createNativeAdmin([A, B, C], 2)),
    ).not.toThrow();
  });

  it("summarizes an admin action for signer review", () => {
    const admin = createNativeAdmin([A, B, C], 2);
    const summary = summarizeAdminAction({
      action: "close-wallet",
      subjectLabel: "Payroll wallet (team Acme)",
      admin,
      signers: [A, B],
      destinations: [{ address: "addr_test1qpv…", amount: formatLovelace(100_000_000n) }],
    });
    expect(summary).toContain("CLOSE WALLET");
    expect(summary).toContain("Payroll wallet (team Acme)");
    expect(summary).toContain("2-of-3 native script");
    expect(summary).toContain("100 ADA");
    expect(summary).toContain("Verify the subject, quorum and destinations");
    expect(formatLovelace(1_500_000n)).toBe("1.5 ADA");
    expect(formatLovelace(1_234_567n)).toBe("1.234567 ADA");
  });
});
