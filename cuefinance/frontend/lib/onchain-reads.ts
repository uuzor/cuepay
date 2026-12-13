import { deserializeDatum, resolveScriptHash, type UTxO } from "@meshsdk/core";
import {
  decodeTeamSettingsUtxo,
  findSettingsUtxo,
  payrollWalletPolicy,
  type WalletConfig,
  type WalletDatum,
} from "cuefinance-off-chain";

import type { RegistryEntry } from "./deployments-store";
import type { ChainProvider } from "./wizard-execute";

// Chain reads for the Wallets page: live balances/config/datum → view model.
// Pure mapping functions (buildWalletView, decode helpers) are unit-tested;
// fetchWalletView wires them to the provider.

export interface SpenderView {
  scriptHash: string;
  label: string;
  /** Decoded period-limit state when this spender is the period script. */
  periodAccSpend?: bigint;
  periodEnd?: number;
}

export interface WalletView {
  entry: RegistryEntry;
  found: boolean;
  lovelace: bigint;
  assets: { unit: string; quantity: string }[];
  config: WalletConfig | null;
  datum: WalletDatum | null;
  spenders: SpenderView[];
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  list?: PlutusJson[];
  map?: { k: PlutusJson; v: PlutusJson }[];
  int?: number | bigint;
  bytes?: string;
};

/** Decode a wallet UTxO inline datum into {spenders, depositors} pairs. */
export function decodeWalletDatum(utxo: UTxO): WalletDatum | null {
  const cbor = utxo.output.plutusData;
  if (!cbor) return null;
  try {
    const json = deserializeDatum<PlutusJson>(cbor);
    const pairs = (v: PlutusJson | undefined) => {
      if (!v) return [];
      // Mesh deserializes Pairs as { map: [{ k: {bytes: hash}, v: datum }] }.
      if (v.map) {
        return v.map.map((e) => ({ scriptHash: e.k.bytes ?? "", data: e.v as never }));
      }
      const list = v.list ?? v.fields ?? [];
      return list.map((pair) => {
        const fields = pair.fields ?? [];
        const hash = fields[0]?.bytes ?? "";
        return { scriptHash: hash, data: fields[1] as never };
      });
    };
    const [spendersJson, depositorsJson] = json.fields ?? [];
    return {
      spenders: pairs(spendersJson) as WalletDatum["spenders"],
      depositors: pairs(depositorsJson) as WalletDatum["depositors"],
    };
  } catch {
    return null;
  }
}

function intOf(v: PlutusJson | undefined): bigint | null {
  if (v?.int === undefined) return null;
  return BigInt(v.int);
}

/** Period-limit state from a spender entry's Data (Constr0 [period, acc]). */
export function periodStateOf(entryData: unknown): { period: number; accSpend: bigint } | null {
  const d = entryData as PlutusJson | undefined;
  const fields = d?.fields ?? [];
  const period = intOf(fields[0]);
  const acc = intOf(fields[1]);
  if (period === null || acc === null) return null;
  return { period: Number(period), accSpend: acc };
}

/** Known spender labels for a deployment (recomputed script hashes). */
export function spenderLabels(entry: RegistryEntry): Map<string, string> {
  const labels = new Map<string, string>();
  if (entry.template === "payroll" && entry.walletDeployment) {
    try {
      const policy = payrollWalletPolicy(entry.walletDeployment, {
        recipients: entry.allowlistRecipients ?? entry.members.map((m) => m.address),
        weeklyMaxLovelace: 100_000_000n,
        feeCapLovelace: 5_000_000n,
      });
      const names = ["period limit", "recipient allowlist", "fee cap"];
      policy.scripts.forEach((s, i) => {
        labels.set(resolveScriptHash(s.code, s.version), names[i] ?? `spender ${i + 1}`);
      });
      return labels;
    } catch {
      return labels;
    }
  }
  return labels;
}

export function buildWalletView(
  entry: RegistryEntry,
  walletUtxo: UTxO | null,
  config: WalletConfig | null,
  labels: Map<string, string>,
): WalletView {
  const datum = walletUtxo ? decodeWalletDatum(walletUtxo) : null;
  const spenders: SpenderView[] = (datum?.spenders ?? []).map((e) => {
    const label = labels.get(e.scriptHash) ?? "spender";
    const view: SpenderView = { scriptHash: e.scriptHash, label };
    if (label === "period limit") {
      const st = periodStateOf(e.data);
      if (st) {
        view.periodAccSpend = st.accSpend;
        view.periodEnd = st.period;
      }
    }
    return view;
  });
  const assets = walletUtxo
    ? walletUtxo.output.amount.filter(
        (a) => a.unit !== entry.walletHash + entry.walletTokenName && a.unit !== "lovelace",
      )
    : [];
  const lovelace = walletUtxo
    ? walletUtxo.output.amount
        .filter((a) => a.unit === "lovelace")
        .reduce((s, a) => s + BigInt(a.quantity), 0n)
    : 0n;
  return { entry, found: walletUtxo !== null, lovelace, assets, config, datum, spenders };
}

export async function fetchWalletView(
  provider: ChainProvider,
  entry: RegistryEntry,
): Promise<WalletView> {
  const unit = entry.walletHash + entry.walletTokenName;
  const utxos = await provider.fetchAddressUTxOs(entry.walletAddress);
  const walletUtxo =
    utxos.find((u: UTxO) => u.output.amount.some((a) => a.unit === unit && a.quantity === "1")) ?? null;
  let config: WalletConfig | null = null;
  try {
    const sUtxo = await findSettingsUtxo(provider, {
      policyId: entry.settingsPolicyId,
      tokenName: "73657474696e6773",
      address: entry.settingsAddress,
    });
    if (sUtxo) config = decodeTeamSettingsUtxo(sUtxo).config;
  } catch {
    config = null;
  }
  return buildWalletView(entry, walletUtxo, config, spenderLabels(entry));
}
