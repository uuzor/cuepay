import { describe, expect, it } from "vitest";

import {
  assertDifferentAdmins,
} from "./migration.js";
import { createNativeAdmin } from "./native-admin.js";
import { teamWalletAddress, type TeamWalletDeployment } from "./team-wallet.js";
import { serializeNativeAdmin, type NativeAdmin } from "./native-admin.js";
import type { UTxO } from "@meshsdk/core";
import { migrationTransferParts } from "./migration.js";

// Offline: migration parts construction against fake (but correctly
// addressed) UTxOs; the full ceremony is rehearsed on devnet.

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);
const D = "dd".repeat(28);

function deployment(seedIndex: number, admin: NativeAdmin): TeamWalletDeployment {
  return {
    seedUtxo: { txHash: "00".repeat(32), outputIndex: seedIndex },
    settingsPolicy: "11".repeat(28),
    settingsTokenName: "73657474696e6773",
    walletTokenName: "57414c4c4554",
    admin: serializeNativeAdmin(admin),
  };
}

function walletUtxo(dep: TeamWalletDeployment, lovelace: string): UTxO {
  const { address, walletHash } = teamWalletAddress(dep, 0);
  return {
    input: { txHash: "00".repeat(32), outputIndex: 0 },
    output: {
      address,
      amount: [
        { unit: "lovelace", quantity: lovelace },
        { unit: walletHash + dep.walletTokenName, quantity: "1" },
      ],
      plutusData: "00",
    },
  } as unknown as UTxO;
}

describe("migration ceremony parts (P1c)", () => {
  it("requires a genuinely different quorum", () => {
    const oldAdmin = createNativeAdmin([A, B, C], 2);
    expect(() => assertDifferentAdmins(oldAdmin, createNativeAdmin([A, B, C], 2))).toThrow(/identical/);
    expect(() =>
      assertDifferentAdmins(oldAdmin, createNativeAdmin([A, B, D], 2)),
    ).not.toThrow();
  });

  it("builds same-tx transfer parts; refuses under-quorum and NFT transfer", () => {
    const oldAdmin = createNativeAdmin([A, B, C], 2);
    const newAdmin = createNativeAdmin([A, B, D], 2);
    const oldDep = deployment(0, oldAdmin);
    const newDep = deployment(1, newAdmin);
    const empty = { spenders: [], depositors: [] };
    const base = {
      oldDeployment: oldDep,
      newDeployment: newDep,
      oldWalletUtxo: walletUtxo(oldDep, "100000000"),
      newWalletUtxo: walletUtxo(newDep, "3000000"),
      oldSettingsUtxo: walletUtxo(oldDep, "2000000"),
      oldDatumContinuation: empty,
      newDatumContinuation: empty,
      transfer: [{ unit: "lovelace", quantity: "90000000" }],
      oldSigners: [A, B],
    };
    const parts = migrationTransferParts(base);
    expect(parts.length).toBeGreaterThanOrEqual(6);
    expect(() =>
      migrationTransferParts({ ...base, oldSigners: [A] }),
    ).toThrow(/quorum not met/);
    const { walletHash } = teamWalletAddress(oldDep, 0);
    expect(() =>
      migrationTransferParts({
        ...base,
        transfer: [{ unit: walletHash + oldDep.walletTokenName, quantity: "1" }],
      }),
    ).toThrow(/wallet NFT/);
    expect(() =>
      migrationTransferParts({
        ...base,
        transfer: [{ unit: "lovelace", quantity: "200000000" }],
      }),
    ).toThrow(/exceeds wallet balance/);
  });
});
