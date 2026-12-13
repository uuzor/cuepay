"use client";

// Member rotation by migration (native teams): register new admin → launch
// new settings → mint new wallet → same-tx Spend+Deposit transfer → close
// old wallet → close old settings. Sequential same-browser signing (wizard
// pattern); each step's signer set is the exact threshold subset the tx
// guards require. Plutus-pair teams rotate in place via Settings instead.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BrowserWallet } from "@meshsdk/wallet";
import { TxBuilder, deserializeAddress, type TxWallet } from "@meshsdk/core";
import {
  closeTeamSettingsParts,
  closeTeamWalletParts,
  createNativeAdmin,
  findSettingsUtxo,
  launchTeamSettingsParts,
  migrationTransferParts,
  mintTeamWalletParts,
  payrollWalletPolicy,
  periodBucket,
  registerNativeAdminParts,
  WEEK_MS,
  teamSettingsDeployment,
  teamSettingsRefFor,
  teamWalletAddress,
  teamWalletDeployment,
  type NativeAdmin,
  type TeamSettingsDeployment,
  type TeamWalletDeployment,
} from "cuefinance-off-chain";

import {
  appendEntry,
  loadEntries,
  saveEntries,
  type RegistryEntry,
} from "@/lib/deployments-store";
import { syncTeamToFirestore } from "@/lib/teams-store";
import { establishWalletSession } from "@/lib/wallet-auth";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { decodeWalletDatum, periodStateOf } from "@/lib/onchain-reads";
import { chainNowMs, fetchWalletUtxo } from "@/lib/spend-execute";
import {
  createChainProvider,
  resolveClientNetwork,
  submitSigned,
  waitForTxOnChain,
} from "@/lib/wizard-execute";
import { keyHashOfAddress } from "@/components/wizard/wizard-context";

const SETTINGS_TOKEN = "73657474696e6773";
const WALLET_TOKEN = "57414c4c4554";

interface MemberRow {
  label: string;
  address: string;
  role: string;
}

interface RotStep {
  id: string;
  title: string;
  desc: string;
  required: number;
}

export default function RotatePage() {
  const router = useRouter();
  const entries = useRegistry();
  const { team, selectTeam } = useSelectedTeam(entries);
  const [rows, setRows] = useState<MemberRow[]>([]);
  const [threshold, setThreshold] = useState(2);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [payerId, setPayerId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [started, setStarted] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [currentTx, setCurrentTx] = useState<string | null>(null);
  const [signedBy, setSignedBy] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const [stepTxHashes, setStepTxHashes] = useState<Record<string, string>>({});
  const [newAdmin, setNewAdmin] = useState<NativeAdmin | null>(null);
  const [newSettingsDep, setNewSettingsDep] = useState<TeamSettingsDeployment | null>(null);
  const [newWalletDep, setNewWalletDep] = useState<TeamWalletDeployment | null>(null);
  const creatorBwRef = useRef<BrowserWallet | null>(null);
  const lastSignerBwRef = useRef<BrowserWallet | null>(null);
  const payerKHRef = useRef<string | null>(null);
  const [payerKH, setPayerKH] = useState<string | null>(null);

  useEffect(() => {
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  useEffect(() => {
    if (team && rows.length === 0) {
      setRows(team.members.map((m) => ({ label: m.label, address: m.address, role: m.role })));
      setThreshold(team.threshold);
    }
  }, [team, rows.length]);

  // Persist rotation session so a reload/crash doesn't orphan a deployed
  // generation (F5 review #6).
  const SESSION_KEY = "cuefinance-rotation-session-v1";
  useEffect(() => {
    if (!started || !team) return;
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          teamWalletHash: team.walletHash,
          rows,
          threshold,
          stepIdx,
          currentTx,
          signedBy,
          newAdmin,
          newSettingsDep,
          newWalletDep,
          payerKH,
          done,
          stepTxHashes,
        }),
      );
    } catch {
      // storage unavailable — session stays in memory
    }
  }, [started, team, rows, threshold, stepIdx, currentTx, signedBy, newAdmin, newSettingsDep, newWalletDep, payerKH, done, stepTxHashes]);

  useEffect(() => {
    if (!team || rows.length > 0) return;
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return;
      const sess = JSON.parse(raw) as {
        teamWalletHash?: string;
        rows?: MemberRow[];
        threshold?: number;
        stepIdx?: number;
        currentTx?: string | null;
        signedBy?: string[];
        newAdmin?: NativeAdmin | null;
        newSettingsDep?: TeamSettingsDeployment | null;
        newWalletDep?: TeamWalletDeployment | null;
        payerKH?: string | null;
        done?: boolean;
        stepTxHashes?: Record<string, string>;
      };
      if (sess.teamWalletHash !== team.walletHash || !sess.rows?.length) return;
      setRows(sess.rows);
      setThreshold(sess.threshold ?? team.threshold);
      setStepIdx(sess.stepIdx ?? 0);
      setCurrentTx(sess.currentTx ?? null);
      setSignedBy(sess.signedBy ?? []);
      setNewAdmin(sess.newAdmin ?? null);
      setNewSettingsDep(sess.newSettingsDep ?? null);
      setNewWalletDep(sess.newWalletDep ?? null);
      setPayerKH(sess.payerKH ?? null);
      setDone(!!sess.done);
      setStepTxHashes(sess.stepTxHashes ?? {});
      setStarted(true);
      setNotice("Rotation session restored — continue from the current step.");
    } catch {
      // corrupted session — start fresh
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team?.walletHash]);

  const newHashes = useMemo(
    () =>
      rows
        .map((r) => keyHashOfAddress(r.address))
        .filter((h): h is string => h !== null),
    [rows],
  );
  const oldHashes = useMemo(
    () =>
      (team?.members ?? [])
        .map((m) => m.keyHash)
        .filter((h): h is string => typeof h === "string" && h.length > 0),
    [team],
  );

  const steps: RotStep[] = useMemo(() => {
    if (!team) return [];
    return [
      { id: "register", title: "Register new admin credential", desc: "Stake registration for the new native quorum script.", required: threshold },
      { id: "launch", title: "Launch new Team Settings", desc: "New member set + threshold locked on-chain.", required: threshold },
      { id: "mint", title: "Mint new wallet", desc: "New smart wallet under the new admin (same template policy).", required: threshold },
      { id: "transfer", title: "Transfer funds old → new", desc: "One transaction: Spend old wallet → Deposit new wallet (lovelace; tokens stay in the old wallet).", required: team.threshold },
      { id: "close-wallet", title: "Close old wallet", desc: "Burns the old wallet NFT under the old quorum.", required: team.threshold },
      { id: "close-settings", title: "Close old settings", desc: "Burns the old settings NFT — old generation retired.", required: team.threshold },
    ];
  }, [team, threshold]);

  const step = steps[stepIdx];
  const signerSet = useMemo(() => {
    if (!step) return [] as string[];
    const source = stepIdx <= 2 ? newHashes : oldHashes;
    const base = source.slice(0, step.required);
    if (payerKH && source.includes(payerKH) && !base.includes(payerKH) && base.length > 0) {
      base[base.length - 1] = payerKH;
    }
    return base;
  }, [step, stepIdx, newHashes, oldHashes, payerKH]);

  async function payerBw(): Promise<BrowserWallet> {
    const wid = payerId || wallets[0]?.id;
    if (!wid) throw new Error("no CIP-30 wallet detected — install/select the fee-payer wallet first");
    const bw = await BrowserWallet.enable(wid);
    creatorBwRef.current = bw;
    try {
      const addr = await bw.getChangeAddress();
      const kh = deserializeAddress(addr).pubKeyHash ?? null;
      setPayerKH(kh);
      payerKHRef.current = kh;
    } catch {
      setPayerKH(null);
      payerKHRef.current = null;
    }
    return bw;
  }

  async function buildStep(): Promise<string> {
    if (!team || !step) throw new Error("no active step");
    const bw = await payerBw();
    const provider = createChainProvider();
    const network = await resolveClientNetwork(provider);
    const builder = new TxBuilder({ network, provider });
    const payer = bw as unknown as TxWallet;
    const pick = (source: string[], required: number): string[] => {
      const base = source.slice(0, required);
      const payerHash = payerKHRef.current;
      if (payerHash && source.includes(payerHash) && !base.includes(payerHash) && base.length > 0) {
        base[base.length - 1] = payerHash;
      }
      return base;
    };
    const chosenNew = pick(newHashes, threshold);
    const chosenOld = pick(oldHashes, team.threshold);

    if (step.id === "register") {
      const admin = createNativeAdmin(newHashes, threshold);
      setNewAdmin(admin);
      const built = await builder.build(registerNativeAdminParts(admin, chosenNew), { payer });
      return built.tx;
    }
    if (step.id === "launch") {
      if (!newAdmin) throw new Error("register step first");
      const utxos = await bw.getUtxos();
      const seed = utxos?.[0];
      if (!seed) throw new Error("fee-payer wallet has no UTxOs");
      const dep = teamSettingsDeployment({ txHash: seed.input.txHash, outputIndex: seed.input.outputIndex }, newAdmin, 0);
      setNewSettingsDep(dep);
      const built = await builder.build(
        launchTeamSettingsParts({ deployment: dep, seedUtxo: seed, signers: chosenNew, networkId: 0 }),
        { payer },
      );
      return built.tx;
    }
    if (step.id === "mint") {
      if (!newAdmin || !newSettingsDep) throw new Error("launch step first");
      const utxos = await bw.getUtxos();
      const seed = utxos?.[0];
      if (!seed) throw new Error("fee-payer wallet has no UTxOs");
      const ref = teamSettingsRefFor(newSettingsDep, 0);
      const walletDep = teamWalletDeployment(
        {
          seedUtxo: seed.input,
          settingsPolicy: ref.policyId,
          settingsTokenName: SETTINGS_TOKEN,
          walletTokenName: WALLET_TOKEN,
        },
        newAdmin,
      );
      setNewWalletDep(walletDep);
      const policy =
        team.template === "payroll"
          ? payrollWalletPolicy(walletDep, {
              recipients: rows.map((r) => r.address),
              weeklyMaxLovelace: 100_000_000n,
              feeCapLovelace: 5_000_000n,
            })
          : null;
      const built = await builder.build(
        mintTeamWalletParts({
          deployment: walletDep,
          signers: chosenNew,
          seedUtxo: seed,
          datum: policy?.datum ?? { spenders: [], depositors: [] },
          registerScripts: policy?.scripts ?? [],
          networkId: 0,
        }),
        { payer },
      );
      return built.tx;
    }
    if (step.id === "transfer") {
      if (!newWalletDep || !team.walletDeployment || !team.settingsDeployment) throw new Error("mint step first");
      const oldUtxo = await fetchWalletUtxo(provider, team);
      const newDerived = teamWalletAddress(newWalletDep, 0);
      const newEntryStub = {
        walletAddress: newDerived.address,
        walletHash: newDerived.walletHash,
        walletTokenName: newWalletDep.walletTokenName,
      } as RegistryEntry;
      const newUtxo = await fetchWalletUtxo(provider, newEntryStub);
      const oldSettingsUtxo = await findSettingsUtxo(provider, teamSettingsRefFor(team.settingsDeployment, 0));
      if (!oldSettingsUtxo) throw new Error("old settings UTxO not found");
      const oldDatum = decodeWalletDatum(oldUtxo);
      const newDatum = decodeWalletDatum(newUtxo);
      if (!oldDatum || !newDatum) throw new Error("wallet datums not decodable");
      const oldLov = oldUtxo.output.amount
        .filter((a) => a.unit === "lovelace")
        .reduce((s, a) => s + BigInt(a.quantity), 0n);
      let transferLov = oldLov - 3_000_000n;
      if (transferLov <= 0n) throw new Error("old wallet balance too low to transfer (keeps min-UTxO for continuation)");
      let spenderScriptsOld: Parameters<typeof migrationTransferParts>[0]["spenderScriptsOld"] = [];
      let oldContinuation = oldDatum;
      if (team.template === "payroll") {
        const policy = payrollWalletPolicy(team.walletDeployment, {
          recipients: team.allowlistRecipients ?? team.members.map((m) => m.address),
          weeklyMaxLovelace: 100_000_000n,
          feeCapLovelace: 5_000_000n,
        });
        spenderScriptsOld = policy.scripts;
        const periodEntry = oldDatum.spenders.find((s) => s.scriptHash === policy.periodScriptHash);
        const st = periodEntry ? periodStateOf(periodEntry.data) : null;
        if (periodEntry && !st) throw new Error("period state undecodable");
        const { advanceSpendingPeriodState, WEEK_MS } = await import("cuefinance-off-chain");
        const { spendingPeriodStateToData } = await import("@contracts-library/meshjs");
        const now = await chainNowMs(provider);
        // Cap preflight: never build a tranche exceeding the remaining
        // weekly allowance (remainder stays for a later period / close).
        const bucketNow = periodBucket(now, WEEK_MS);
        if (st && st.period === bucketNow.end) {
          const CAP = 100_000_000n;
          const remaining = CAP > st.accSpend ? CAP - st.accSpend : 0n;
          if (remaining <= 0n) {
            throw new Error("weekly period allowance exhausted — wait for the next period to transfer");
          }
          if (transferLov > remaining) {
            transferLov = remaining;
            setNotice("Partial transfer: capped at the remaining weekly allowance. The remainder stays in the old wallet.");
          }
        }
        const next = advanceSpendingPeriodState(
          st ? { period: st.period, accSpend: Number(st.accSpend) } : { period: 0, accSpend: 0 },
          transferLov,
          now,
          WEEK_MS,
        );
        oldContinuation = {
          ...oldDatum,
          spenders: oldDatum.spenders.map((e) =>
            e.scriptHash === policy.periodScriptHash
              ? { scriptHash: e.scriptHash, data: spendingPeriodStateToData(next) }
              : e,
          ),
        };
      }
      const now = await chainNowMs(provider);
      const nowT = await chainNowMs(provider);
      const bucketT = periodBucket(nowT, WEEK_MS);
      let validFromT = nowT;
      let validUntilT = Math.min(nowT + 24 * 3600_000, bucketT.end - 1_000);
      if (validUntilT <= validFromT) {
        validFromT = bucketT.end;
        validUntilT = bucketT.end + 24 * 3600_000;
      }
      const parts = migrationTransferParts({
        oldDeployment: team.walletDeployment,
        newDeployment: newWalletDep,
        oldWalletUtxo: oldUtxo,
        newWalletUtxo: newUtxo,
        oldSettingsUtxo,
        oldDatumContinuation: oldContinuation,
        newDatumContinuation: newDatum,
        transfer: [{ unit: "lovelace", quantity: transferLov.toString() }],
        oldSigners: chosenOld,
        spenderScriptsOld,
        depositorScriptsNew: [],
        validFrom: validFromT,
        validUntil: validUntilT,
      });
      const built = await builder.build(parts, { payer });
      return built.tx;
    }
    if (step.id === "close-wallet") {
      if (!team.walletDeployment) throw new Error("no old wallet deployment");
      const fresh = await fetchWalletUtxo(provider, team);
      const built = await builder.build(
        closeTeamWalletParts({ deployment: team.walletDeployment, walletUtxo: fresh, signers: chosenOld }),
        { payer },
      );
      return built.tx;
    }
    // close-settings
    if (!team.settingsDeployment) throw new Error("no old settings deployment");
    const settingsUtxo = await findSettingsUtxo(provider, teamSettingsRefFor(team.settingsDeployment, 0));
    if (!settingsUtxo) throw new Error("old settings UTxO not found");
    const built = await builder.build(
      closeTeamSettingsParts({ deployment: team.settingsDeployment, settingsUtxo, signers: chosenOld }),
      { payer },
    );
    return built.tx;
  }

  async function recordNewGeneration() {
    if (!team || !newWalletDep || !newSettingsDep) return;
    const derived = teamWalletAddress(newWalletDep, 0);
    const sref = teamSettingsRefFor(newSettingsDep, 0);
    const newEntry: RegistryEntry = {
      id: newWalletDep.seedUtxo.txHash.slice(0, 16),
      workspaceName: team.workspaceName,
      governance: "native",
      template: team.template,
      threshold,
      members: rows.map((r, i) => ({
        label: r.label || `Member ${i + 1}`,
        address: r.address,
        keyHash: keyHashOfAddress(r.address),
        role: r.role,
      })),
      walletAddress: derived.address,
      walletHash: derived.walletHash,
      walletTokenName: newWalletDep.walletTokenName,
      settingsPolicyId: sref.policyId,
      settingsAddress: sref.address,
      walletDeployment: newWalletDep,
      settingsDeployment: newSettingsDep,
      createdAt: Date.now(),
      templatePoliciesApplied: team.template === "payroll",
      allowlistRecipients: team.template === "payroll" ? rows.map((r) => r.address) : undefined,
      approvalPolicy: team.approvalPolicy,
      status: "active",
    };
    if (!loadEntries().some((e) => e.walletHash === newEntry.walletHash)) {
      appendEntry(newEntry);
    }
    const migratedOld = { ...team, status: "migrated" as const, migratedTo: newEntry.walletHash };
    saveEntries(loadEntries().map((e) => (e.walletHash === team.walletHash ? migratedOld : e)));
    const bw = lastSignerBwRef.current ?? creatorBwRef.current;
    if (bw) {
      void (async () => {
        try {
          await establishWalletSession(bw);
          await syncTeamToFirestore(newEntry);
          await syncTeamToFirestore(migratedOld);
        } catch {
          // Wallets page retries sync-ups on signed-in visits.
        }
      })();
    }
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "step failed");
    } finally {
      setBusy(false);
    }
  }

  async function signCurrent(wid: string) {
    if (!currentTx || !step) return;
    await run(async () => {
      const bw = await BrowserWallet.enable(wid);
      const addr = await bw.getChangeAddress();
      const hash = deserializeAddress(addr).pubKeyHash;
      if (!hash || !signerSet.includes(hash)) {
        throw new Error("this wallet is not in the required signer set for this step");
      }
      if (signedBy.includes(hash)) throw new Error("this key already signed");
      lastSignerBwRef.current = bw;
      const partial = await bw.signTx(currentTx, true);
      setCurrentTx(partial);
      setSignedBy([...signedBy, hash]);
    });
  }

  async function advanceAfterConfirm(txHash: string) {
    if (!step) return;
    if (step.id === "transfer") {
      await recordNewGeneration();
      setNotice("Funds transferred — new generation recorded. Continue closing the old generation.");
    }
    if (stepIdx >= steps.length - 1) {
      setDone(true);
      try {
        sessionStorage.removeItem("cuefinance-rotation-session-v1");
      } catch {}
      if (newWalletDep) {
        selectTeam(teamWalletAddress(newWalletDep, 0).walletHash);
      }
      setNotice("Rotation complete — old generation closed. The new team is live in your registry.");
    } else {
      setStepIdx(stepIdx + 1);
      setCurrentTx(null);
      setSignedBy([]);
      setNotice(`Step confirmed (${txHash.slice(0, 12)}…).`);
    }
  }

  async function submitCurrent() {
    if (!currentTx || !step) return;
    await run(async () => {
      const provider = createChainProvider();
      const txHash = await submitSigned(provider, currentTx);
      setStepTxHashes((prev) => ({ ...prev, [step.id]: txHash }));
      await waitForTxOnChain(provider, txHash);
      await advanceAfterConfirm(txHash);
    });
  }

  async function resumeConfirm() {
    if (!step) return;
    const txHash = stepTxHashes[step.id];
    if (!txHash) return;
    await run(async () => {
      const provider = createChainProvider();
      await waitForTxOnChain(provider, txHash);
      await advanceAfterConfirm(txHash);
    });
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (team.governance !== "native" || !team.settingsDeployment || !team.walletDeployment) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        <h2 className="font-serif text-2xl font-medium text-[#163300]">Rotation not needed here</h2>
        <p className="mt-2 text-[#737871]">
          Plutus-pair teams rotate in place — use Propose/Apply on the{" "}
          <Link href="/app/settings" className="font-medium text-[#163300] underline">Settings page</Link>.
          Mixed-governance teams (plutus wallet + native settings or vice versa) still rotate by
          migration; this wizard covers the native pair.
        </p>
      </div>
    );
  }

  const identicalAdmin =
    !!team &&
    threshold === team.threshold &&
    JSON.stringify([...newHashes].sort()) === JSON.stringify([...oldHashes].sort());
  const formInvalid =
    identicalAdmin ||
    rows.length === 0 ||
    rows.some((r) => !r.label.trim() || !keyHashOfAddress(r.address)) ||
    threshold < 1 ||
    threshold > rows.length ||
    new Set(newHashes).size !== rows.length;

  return (
    <div className="space-y-4">
      {error && <p className="rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-2 text-sm text-[#8a2b23]">{error}</p>}
      {notice && <p className="rounded-xl border border-[#cfe3c3] bg-[#f2f8ec] px-4 py-2 text-sm text-[#2e5b1e]">{notice}</p>}

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h2 className="font-serif text-2xl font-medium">Rotate members (native migration)</h2>
        <p className="mt-1 text-sm text-[#737871]">
          Deploys a new generation (new admin, settings, wallet), moves lovelace
          old → new in one transaction, then closes the old generation. Each
          step needs its quorum to sign in this browser — switch wallet
          accounts in your extension between signers. Token balances stay in
          the old wallet and follow its close proceeds.
        </p>
        <div className="mt-4 space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[1fr_2fr_1fr_auto]">
              <input className="rounded-lg border border-[#d8ddd4] px-3 py-2 text-sm" placeholder="Label" value={r.label} disabled={started} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
              <input className="rounded-lg border border-[#d8ddd4] px-3 py-2 text-sm" placeholder="addr1…" value={r.address} disabled={started} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} />
              <select className="rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm" value={r.role} disabled={started} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}>
                <option value="admin">admin</option>
                <option value="finance-manager">finance-manager</option>
                <option value="approver">approver</option>
                <option value="accountant">accountant</option>
                <option value="employee">employee</option>
              </select>
              <button disabled={started} className="text-sm text-[#737871] underline" onClick={() => setRows(rows.filter((_, j) => j !== i))}>remove</button>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button disabled={started} className="text-sm font-medium text-[#163300] underline" onClick={() => setRows([...rows, { label: "", address: "", role: "approver" }])}>
            + Add member
          </button>
          <label className="text-sm font-medium">
            Threshold{" "}
            <input className="w-20 rounded-lg border border-[#d8ddd4] px-2 py-1.5 text-sm" type="number" min={1} value={threshold} disabled={started} onChange={(e) => setThreshold(Number(e.target.value))} />
          </label>
          <select className="rounded-lg border border-[#d8ddd4] bg-white px-2 py-2 text-sm" value={payerId || wallets[0]?.id || ""} disabled={started} onChange={(e) => setPayerId(e.target.value)} aria-label="Fee payer wallet">
            {wallets.map((w) => (
              <option key={w.id} value={w.id}>{w.name} (fee payer)</option>
            ))}
          </select>
          {!started && (
            <button
              disabled={formInvalid}
              onClick={() => setStarted(true)}
              className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              Start rotation
            </button>
          )}
          {formInvalid && !started && (
            <span className="text-xs text-[#737871]">
              {identicalAdmin
                ? "New signer set is identical to the current admin — nothing to rotate."
                : "Every member needs a label and a valid payout address; addresses must be unique."}
            </span>
          )}
        </div>
      </div>

      {started && !done && (
        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
          <ol className="space-y-1 text-sm">
            {steps.map((s, i) => (
              <li key={s.id} className={i === stepIdx ? "font-medium text-[#163300]" : i < stepIdx ? "text-[#737871] line-through" : "text-[#737871]"}>
                {i + 1}. {s.title}
              </li>
            ))}
          </ol>
          {step && (
            <div className="mt-4 border-t border-[#eef0ea] pt-4">
              <h3 className="font-medium">{step.title}</h3>
              <p className="mt-1 text-sm text-[#737871]">{step.desc}</p>
              <p className="mt-1 text-xs text-[#737871]">
                Required signers: {signerSet.map((k) => k.slice(0, 8) + "…").join(", ")} ({signedBy.length}/{step.required} signed)
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {!currentTx && (
                  <button disabled={busy} onClick={() => void run(async () => setCurrentTx(await buildStep()))} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                    {busy ? "Building…" : "Build step transaction"}
                  </button>
                )}
                {currentTx && signedBy.length < step.required && wallets.map((w) => (
                  <button key={w.id} disabled={busy} onClick={() => void signCurrent(w.id)} className="rounded-full border border-[#163300] px-3 py-2 text-sm font-medium disabled:opacity-50">
                    Sign with {w.name}
                  </button>
                ))}
                {currentTx && signedBy.length >= step.required && !stepTxHashes[step.id] && (
                  <button disabled={busy} onClick={() => void submitCurrent()} className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                    {busy ? "Submitting…" : "Submit step"}
                  </button>
                )}
                {stepTxHashes[step.id] && (
                  <button disabled={busy} onClick={() => void resumeConfirm()} className="rounded-full border border-[#163300] px-4 py-2 text-sm font-medium disabled:opacity-50">
                    {busy ? "Checking…" : "Resume confirmation check"}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {done && (
        <div className="rounded-2xl border border-[#cfe3c3] bg-[#f2f8ec] p-6 text-sm">
          <p className="font-medium text-[#2e5b1e]">Rotation complete.</p>
          <p className="mt-1 text-[#2e5b1e]">
            The new generation is your selected team now.{" "}
            <Link href="/wallets" className="underline">View wallets</Link>
          </p>
        </div>
      )}
    </div>
  );
}
