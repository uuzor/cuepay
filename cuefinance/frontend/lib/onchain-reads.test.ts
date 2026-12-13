import { serializeData, type UTxO } from "@meshsdk/core";
import {
  createNativeAdmin,
  payrollWalletPolicy,
  serializeNativeAdmin,
  spendingPeriodStateToData,
  teamWalletAddress,
  teamWalletDeployment,
  walletDatumToData,
} from "cuefinance-off-chain";
import { describe, expect, it } from "vitest";

import type { RegistryEntry } from "./deployments-store";
import { buildWalletView, decodeWalletDatum, spenderLabels } from "./onchain-reads";

const A = "aa".repeat(28);
const B = "bb".repeat(28);
const C = "cc".repeat(28);
const admin = createNativeAdmin([A, B, C], 2);
const walletDep = teamWalletDeployment(
  {
    seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 },
    settingsPolicy: "11".repeat(28),
    settingsTokenName: "73657474696e6773",
    walletTokenName: "57414c4c4554",
  },
  admin,
);
const { address, walletHash } = teamWalletAddress(walletDep, 0);
const RECIPIENT =
  "addr_test1qpjus7gr5g05eyzyje8t7jnz4lyt3xdvlsxwv9nf0gnz7xaqht48ryhyyx43ku43n6x9dp0d5r6p0eu8z7f4x8fjf9rsweq55c";
const policy = payrollWalletPolicy(walletDep, {
  recipients: [RECIPIENT],
  weeklyMaxLovelace: 100_000_000n,
  feeCapLovelace: 5_000_000n,
});
const entry: RegistryEntry = {
  id: "test",
  workspaceName: "Demo",
  governance: "native",
  template: "payroll",
  threshold: 2,
  members: [{ label: "Employee 1", address: RECIPIENT, keyHash: null, role: "approver" }],
  walletAddress: address,
  walletHash,
  walletTokenName: walletDep.walletTokenName,
  settingsPolicyId: "11".repeat(28),
  settingsAddress: "addr_test1wp4q8qajfg43r9490d",
  walletDeployment: walletDep,
  createdAt: 0,
};

function fakeUtxo(datumState: { period: number; accSpend: number }): UTxO {
  const datum = {
    spenders: policy.datum.spenders.map((e) =>
      e.scriptHash === policy.periodScriptHash
        ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(datumState) }
        : e,
    ),
    depositors: [],
  };
  return {
    input: { txHash: "00".repeat(32), outputIndex: 0 },
    output: {
      address,
      amount: [
        { unit: "lovelace", quantity: "993000000" },
        { unit: walletHash + walletDep.walletTokenName, quantity: "1" },
        { unit: "ff".repeat(28) + "435545", quantity: "42" },
      ],
      plutusData: serializeData(walletDatumToData(datum), "Mesh"),
    },
  } as unknown as UTxO;
}

describe("wallets view model (F1b)", () => {
  it("decodes the wallet datum incl. period state", () => {
    const datum = decodeWalletDatum(fakeUtxo({ period: 1_700_604_800_000, accSpend: 35_000_000 }));
    expect(datum?.spenders).toHaveLength(3);
    const period = datum?.spenders.find((s) => s.scriptHash === policy.periodScriptHash);
    expect(period).toBeDefined();
  });

  it("maps balances, spenders with period state, and config", () => {
    const labels = spenderLabels(entry);
    const view = buildWalletView(
      entry,
      fakeUtxo({ period: 1_700_604_800_000, accSpend: 35_000_000 }),
      { members: [A, B, C], threshold: 2 },
      labels,
    );
    expect(view.found).toBe(true);
    expect(view.lovelace).toBe(993_000_000n);
    expect(view.assets).toEqual([{ unit: "ff".repeat(28) + "435545", quantity: "42" }]);
    expect(view.config?.threshold).toBe(2);
    const periodSpender = view.spenders.find((s) => s.label === "period limit");
    expect(periodSpender?.periodAccSpend).toBe(35_000_000n);
    expect(periodSpender?.periodEnd).toBe(1_700_604_800_000);
    // CBOR map ordering is canonical (by key), not insertion order.
    expect([...view.spenders.map((s) => s.label)].sort()).toEqual([
      "fee cap",
      "period limit",
      "recipient allowlist",
    ]);
  });

  it("not-found view is explicit, never fabricated", () => {
    const view = buildWalletView(entry, null, null, new Map());
    expect(view.found).toBe(false);
    expect(view.lovelace).toBe(0n);
    expect(view.spenders).toEqual([]);
  });
});
