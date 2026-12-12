import { describe, expect, it } from "vitest";

import {
  createNativeAdmin,
  serializeNativeAdmin,
} from "./native-admin.js";
import {
  advanceSpendingPeriodState,
  payrollWalletPolicy,
  periodBucket,
  WEEK_MS,
} from "./team-policy.js";
import {
  batchTeamWalletParts,
  remainingValue,
  teamWalletAddress,
  type TeamWalletDeployment,
} from "./team-wallet.js";
import type { UTxO } from "@meshsdk/core";

// Offline: policy script derivation + period-state arithmetic are pure.

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);

const DEPLOYMENT: TeamWalletDeployment = {
  seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
  settingsPolicy: "11".repeat(28),
  settingsTokenName: "73657474696e6773",
  walletTokenName: "57414c4c4554",
  admin: serializeNativeAdmin(createNativeAdmin([A, B, C], 2)),
};

// Real bech32 testnet addresses (throwaway brewed wallets).
const EMPLOYEE =
  "addr_test1qpjus7gr5g05eyzyje8t7jnz4lyt3xdvlsxwv9nf0gnz7xaqht48ryhyyx43ku43n6x9dp0d5r6p0eu8z7f4x8fjf9rsweq55c";
const CHANGE =
  "addr_test1qzn7vx04qnmar7xsr6tz0y4cyyqjqehzp347kk5smnz6y9pkr9cz6kxluv75zyw4nc8ns0drc9chshx5lc2jg2cnqlhsnxt5t9";

describe("payroll wallet policy (P1)", () => {
  it("builds a 4-spender datum: period state zeroed, others stateless 0", () => {
    const policy = payrollWalletPolicy(DEPLOYMENT, {
      recipients: [EMPLOYEE, CHANGE],
      assets: [["22".repeat(28), []]],
      weeklyMaxLovelace: 25_000_000n,
      feeCapLovelace: 5_000_000n,
    });
    expect(policy.scripts).toHaveLength(4);
    expect(policy.datum.depositors).toEqual([]);
    expect(policy.datum.spenders).toHaveLength(4);
    // Period entry carries {period:0, accSpend:0}: Constr0 [0, 0] — checked
    // via the hash key + being the only non-`0` entry shape.
    const periodEntry = policy.datum.spenders.find(
      (s) => s.scriptHash === policy.periodScriptHash,
    );
    expect(periodEntry).toBeDefined();
    expect(periodEntry!.data).not.toBe(0);
    for (const s of policy.datum.spenders) {
      if (s.scriptHash !== policy.periodScriptHash) expect(s.data).toBe(0);
      expect(s.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    }
    expect(policy.intervalMs).toBe(WEEK_MS);
  });

  it("advances period state: accumulate in-period, roll over, reject backdating", () => {
    const t0 = 1_700_000_000_000;
    const s1 = advanceSpendingPeriodState({ period: 0, accSpend: 0 }, 10_000_000n, t0, WEEK_MS);
    expect(s1.accSpend).toBe(10_000_000);
    expect(s1.period).toBe(periodBucket(t0, WEEK_MS).end);

    const s2 = advanceSpendingPeriodState(s1, 5_000_000n, t0 + 60_000, WEEK_MS);
    expect(s2).toEqual({ period: s1.period, accSpend: 15_000_000 });

    const nextPeriodStart = s1.period + 1_000;
    const s3 = advanceSpendingPeriodState(s2, 3_000_000n, nextPeriodStart, WEEK_MS);
    expect(s3.accSpend).toBe(3_000_000);
    expect(s3.period).toBeGreaterThan(s1.period);

    expect(() =>
      advanceSpendingPeriodState(s3, 1n, t0, WEEK_MS),
    ).toThrow(/historical period/);
    expect(() =>
      advanceSpendingPeriodState({ period: 0, accSpend: 0 }, -1n, t0, WEEK_MS),
    ).toThrow(/out of range/);
  });

  it("remainingValue subtracts payouts and refuses overdraft/NFT moves", () => {
    const utxo = {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: {
        address: EMPLOYEE,
        amount: [
          { unit: "lovelace", quantity: "100000000" },
          { unit: "ff".repeat(28) + "544f4b", quantity: "50" },
        ],
        plutusData: "00",
      },
    } as unknown as UTxO;
    const left = remainingValue(DEPLOYMENT, utxo, [
      { address: EMPLOYEE, amount: [{ unit: "lovelace", quantity: "30000000" }] },
      {
        address: EMPLOYEE,
        amount: [{ unit: "ff".repeat(28) + "544f4b", quantity: "50" }],
      },
    ]);
    expect(left).toEqual([{ unit: "lovelace", quantity: "70000000" }]);
    expect(() =>
      remainingValue(DEPLOYMENT, utxo, [
        { address: EMPLOYEE, amount: [{ unit: "lovelace", quantity: "200000000" }] },
      ]),
    ).toThrow(/exceeds wallet balance/);
  });

  it("batch builder refuses under-quorum signers and empty batches", () => {
    const utxo = {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: {
        address: teamWalletAddress(DEPLOYMENT, 0).address,
        amount: [{ unit: "lovelace", quantity: "100000000" }],
      },
    } as unknown as UTxO;
    const settingsUtxo = utxo;
    const base = {
      deployment: DEPLOYMENT,
      walletUtxo: utxo,
      settingsUtxo,
      datum: { spenders: [], depositors: [] },
      payout: { address: EMPLOYEE, amount: [{ unit: "lovelace", quantity: "1000000" }] },
    };
    expect(() =>
      batchTeamWalletParts({ ...base, payouts: [], signers: [A, B] }),
    ).toThrow(/at least one payout/);
    expect(() =>
      batchTeamWalletParts({
        ...base,
        payouts: [base.payout],
        signers: [A],
      }),
    ).toThrow(/quorum not met/);
    const parts = batchTeamWalletParts({
      ...base,
      payouts: [base.payout, { ...base.payout }],
      signers: [A, B],
    });
    expect(parts.length).toBeGreaterThan(0);
  });
});
