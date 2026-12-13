"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { BrowserWallet } from "@meshsdk/wallet";
import {
  assertConfigMirrorsAdmin,
  teamWalletConfig,
  walletAdminOf,
  type ApprovalPolicy,
  type WalletConfig,
} from "cuefinance-off-chain";
import { doc, setDoc } from "firebase/firestore";

import { createCeremony } from "@/lib/ceremonies-store";
import { clientDb, firebaseConfigured } from "@/lib/firebase";
import { subscribeEmployees, type EmployeeDoc } from "@/lib/payroll-store";
import { memberKeyHashesOf } from "@/lib/requests-store";
import {
  buildApplyCeremony,
  buildCloseSettingsCeremony,
  buildCloseWalletCeremony,
  buildProposeCeremony,
  buildUpdateAllowlistCeremony,
  type SettingsBuild,
  closeReachability,
  fetchLiveSettings,
  fetchProtocolPause,
  type LiveSettings,
} from "@/lib/settings-execute";
import { syncTeamToFirestore } from "@/lib/teams-store";
import { loadEntries, saveEntries } from "@/lib/deployments-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";
import { createChainProvider } from "@/lib/wizard-execute";

const inputCls = "rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm";

export default function SettingsPage() {
  const router = useRouter();
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [live, setLive] = useState<LiveSettings | null>(null);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [payerId, setPayerId] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [employees, setEmployees] = useState<EmployeeDoc[]>([]);

  // Propose form
  const [proposeAddrs, setProposeAddrs] = useState("");
  const [proposeThreshold, setProposeThreshold] = useState(2);

  // Tiers editor
  const [defaultApprovals, setDefaultApprovals] = useState(1);
  const [payrollApprovals, setPayrollApprovals] = useState(2);
  const [tierRows, setTierRows] = useState<{ minAda: string; approvals: string }[]>([]);

  // Danger zone
  const [proceedsAddress, setProceedsAddress] = useState("");
  const [confirmCloseWallet, setConfirmCloseWallet] = useState(false);
  const [confirmCloseSettings, setConfirmCloseSettings] = useState(false);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
    setWallets(BrowserWallet.getInstalledWallets());
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeEmployees(team.walletHash, keyHash, setEmployees);
  }, [team, keyHash]);

  useEffect(() => {
    if (!team?.approvalPolicy) return;
    const p = team.approvalPolicy;
    setDefaultApprovals(p.defaultApprovals);
    setPayrollApprovals(p.byKind?.payroll_line ?? 2);
    setTierRows((p.tiers ?? []).map((t) => ({ minAda: String(BigInt(String(t.minLovelace)) / 1_000_000n), approvals: String(t.approvals) })));
  }, [team?.walletHash]); // eslint-disable-line react-hooks/exhaustive-deps

  async function refreshLive() {
    if (!team) return;
    setLiveError(null);
    try {
      const provider = createChainProvider();
      const [l, p] = await Promise.all([
        fetchLiveSettings(team, provider),
        fetchProtocolPause(provider),
      ]);
      setLive(l);
      setPaused(p);
    } catch (e) {
      setLiveError(e instanceof Error ? e.message : "could not read live config");
      setLive(null);
    }
  }

  useEffect(() => {
    void refreshLive();
    // Poll so a pending proposal becoming applicable surfaces without reload.
    const t = setInterval(() => void refreshLive(), 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team?.walletHash]);

  const mirrorStatus = useMemo(() => {
    if (!team || team.governance !== "native" || !team.settingsDeployment || !team.walletDeployment) {
      return null;
    }
    try {
      assertConfigMirrorsAdmin(teamWalletConfig(team.settingsDeployment), walletAdminOf(team.walletDeployment));
      return "mirrored";
    } catch {
      return "drift";
    }
  }, [team]);

  const reachability = useMemo(
    () => (team && live ? closeReachability(team, live.config.members.length) : null),
    [team, live],
  );

  async function payerBw(): Promise<BrowserWallet> {
    const wid = payerId || wallets[0]?.id;
    if (!wid) throw new Error("no CIP-30 wallet detected");
    return BrowserWallet.enable(wid);
  }

  async function openCeremony(
    actionType: string,
    build: (bw: BrowserWallet) => Promise<SettingsBuild>,
    extra?: {
      proposedMembers?: { label: string; address: string; keyHash: string; role: string }[];
    },
  ) {
    if (!team || !keyHash) return;
    setBusy(actionType);
    setError(null);
    try {
      const bw = await payerBw();
      const built = await build(bw);
      const ceremonyId = await createCeremony(team.walletHash, {
        actionType,
        teamId: team.walletHash,
        subject: { requestIds: [] },
        summary: built.summary,
        unsignedTx: built.unsignedTx,
        currentTx: built.unsignedTx,
        walletRef: built.targetRef,
        targetRefKind: built.targetRefKind,
        ...(extra?.proposedMembers ?? built.proposedMembers
          ? { proposedMembers: extra?.proposedMembers ?? built.proposedMembers }
          : {}),
        ...(actionType === "update-allowlist" && built.recipients
          ? { newAllowlistRecipients: built.recipients }
          : {}),
        threshold: built.threshold,
        requiredKeyHashes: built.requiredKeyHashes,
        validUntil: built.validUntil,
        createdBy: keyHash,
        memberKeyHashes: memberKeyHashesOf(team),
      });
      router.push(`/app/ceremony/${ceremonyId}?team=${team.walletHash}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not build ceremony");
      setBusy(null);
    }
  }

  async function saveTiers() {
    if (!team || !keyHash) return;
    setBusy("tiers");
    setError(null);
    try {
      const tiers = tierRows
        .filter((r) => r.minAda.trim() && r.approvals.trim())
        .map((r) => ({
          minLovelace: BigInt(Math.round(Number(r.minAda) * 1_000_000)),
          approvals: Number(r.approvals),
        }));
      const policy: ApprovalPolicy = {
        defaultApprovals,
        byKind: { payroll_line: payrollApprovals },
        tiers: tiers.length > 0 ? tiers : undefined,
      };
      // Persist tiers with string lovelace (Firestore/JSON cannot hold BigInt);
      // teamPolicy() converts back at the single read funnel.
      const policyStored = {
        ...policy,
        tiers: policy.tiers?.map((t) => ({ ...t, minLovelace: t.minLovelace.toString() })),
      } as unknown as ApprovalPolicy;
      if (!firebaseConfigured()) throw new Error("Firebase is not configured");
      await setDoc(
        doc(clientDb(), "teams", team.walletHash),
        { approvalPolicy: policyStored, updatedAt: Date.now() },
        { merge: true },
      );
      const updated = { ...team, approvalPolicy: policyStored };
      saveEntries(loadEntries().map((e) => (e.walletHash === team.walletHash ? updated : e)));
      void syncTeamToFirestore(updated).catch(() => {});
      setNotice("Approval policy saved (workflow routing — on-chain quorum/tiers still govern execution).");
    } catch (e) {
      setError(e instanceof Error ? e.message : "save failed");
    } finally {
      setBusy(null);
    }
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        Connect your wallet and sign in (top right) to manage settings.
      </div>
    );
  }

  const isPlutusSettings = !!team.plutusSettingsDeployment;
  const applyDue = live?.pending && live.nextApply !== null && Date.now() >= live.nextApply;

  return (
    <div className="space-y-4">
      {error && <p className="rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-2 text-sm text-[#8a2b23]">{error}</p>}
      {notice && <p className="rounded-xl border border-[#cfe3c3] bg-[#f2f8ec] px-4 py-2 text-sm text-[#2e5b1e]">{notice}</p>}
      {paused === true && (
        <p className="rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-2 text-sm text-[#8a2b23]">
          Protocol is PAUSED — escrow claims and refunds are locked on-chain until unpaused by the operator.
        </p>
      )}

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Live governance (from chain)</h2>
          <button onClick={() => void refreshLive()} className="rounded-full border border-[#d8ddd4] px-3 py-1.5 text-xs font-medium">
            Refresh
          </button>
        </div>
        {liveError && <p className="mt-2 text-sm text-[#b3261e]">{liveError}</p>}
        {live ? (
          <div className="mt-3 space-y-2 text-sm">
            <p>
              <span className="font-medium">
                {live.config.threshold}-of-{live.config.members.length}
              </span>{" "}
              <span className="text-[#737871]">
                · wallet admin: {team.governance} · settings admin: {isPlutusSettings ? "settings_admin (live config)" : "native genesis quorum (fixed)"}
              </span>
            </p>
            <ul className="space-y-1">
              {live.config.members.map((kh) => {
                const m = team.members.find((x) => x.keyHash === kh);
                return (
                  <li key={kh} className="flex justify-between rounded-lg bg-[#f7f9f4] px-3 py-1.5">
                    <span>{m?.label ?? "Member (not in workspace profile)"}</span>
                    <span className="font-mono text-[11px] text-[#737871]">{kh.slice(0, 12)}…</span>
                  </li>
                );
              })}
            </ul>
            {mirrorStatus === "drift" && (
              <p className="rounded-lg bg-[#fdf0f0] px-3 py-2 text-[#8a2b23]">
                Settings config has drifted from the wallet admin mirror — wallet operations may fail closed. Rotate members to repair.
              </p>
            )}
            {live.pending && (
              <div className="rounded-lg bg-[#f7f9f4] px-3 py-2">
                <p>
                  Pending: {live.pending.threshold}-of-{live.pending.members.length}
                  {live.nextApply ? ` · applies ${new Date(live.nextApply).toLocaleString()}` : ""}
                </p>
                {applyDue ? (
                  <button
                    disabled={busy !== null}
                    onClick={() =>
                      void openCeremony("settings-apply", (bw) =>
                        buildApplyCeremony(team, bw, createChainProvider()),
                      )
                    }
                    className="mt-2 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    Apply pending governance
                  </button>
                ) : (
                  <p className="text-xs text-[#737871]">Waiting for the on-chain delay to elapse.</p>
                )}
              </div>
            )}
          </div>
        ) : (
          !liveError && <p className="mt-2 text-sm text-[#737871]">Reading live config from chain…</p>
        )}
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h2 className="font-medium">Propose governance change</h2>
        {isPlutusSettings ? (
          <>
            <p className="mt-1 text-xs text-[#737871]">
              New signer set (one address per line). Propose is signed by the
              current live quorum; Apply later switches the config the wallet
              authorizer reads — no redeploy.
            </p>
            <textarea
              className="mt-3 h-28 w-full rounded-lg border border-[#d8ddd4] px-3 py-2 font-mono text-xs"
              placeholder={"addr1…\naddr1…"}
              value={proposeAddrs}
              onChange={(e) => setProposeAddrs(e.target.value)}
            />
            <label className="mt-3 block text-sm font-medium">
              Threshold
              <input
                className={`${inputCls} mt-1 w-24`}
                type="number"
                min={1}
                value={proposeThreshold}
                onChange={(e) => setProposeThreshold(Number(e.target.value))}
              />
            </label>
          </>
        ) : (
          <p className="mt-1 text-sm text-[#737871]">
            Native-governed settings can only mirror-sync (membership is fixed
            in the genesis admin script). To change members, use{" "}
            <Link href="/app/settings/rotate" className="font-medium text-[#163300] underline">member rotation</Link>.
          </p>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select className={inputCls} value={payerId || wallets[0]?.id || ""} onChange={(e) => setPayerId(e.target.value)} aria-label="Fee payer wallet">
            {wallets.map((w) => (
              <option key={w.id} value={w.id}>{w.name} (fee payer)</option>
            ))}
          </select>
          {isPlutusSettings && (
            <button
              disabled={busy !== null}
              onClick={() =>
                void (async () => {
                  const { deserializeAddress } = await import("@meshsdk/core");
                  const addrs = proposeAddrs.split("\n").map((a) => a.trim()).filter(Boolean);
                  const proposedMembers = addrs.map((a) => {
                    const h = deserializeAddress(a).pubKeyHash;
                    if (!h || !/^[0-9a-f]{56}$/i.test(h)) {
                      throw new Error(`invalid member address: ${a.slice(0, 20)}…`);
                    }
                    const existing = team.members.find((m) => m.keyHash?.toLowerCase() === h.toLowerCase());
                    return {
                      label: existing?.label ?? `Member ${h.slice(0, 8)}`,
                      address: a,
                      keyHash: h.toLowerCase(),
                      role: existing?.role ?? "approver",
                    };
                  });
                  await openCeremony(
                    "settings-propose",
                    (bw) =>
                      buildProposeCeremony(
                        team,
                        { members: proposedMembers.map((m) => m.keyHash), threshold: proposeThreshold },
                        bw,
                        createChainProvider(),
                      ),
                    { proposedMembers },
                  );
                })()
              }
              className="rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {busy === "settings-propose" ? "Building…" : "Build propose ceremony"}
            </button>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h2 className="font-medium">Approval policy (workflow routing)</h2>
        <p className="mt-1 text-xs text-[#737871]">
          Decides who must approve in the workspace before execution. On-chain
          quorum (and template tiers, where deployed) still govern the actual
          transaction — this editor can only add friction, never relax below
          contract requirements.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">
            Default approvals
            <input className={`${inputCls} mt-1 w-24`} type="number" min={0} value={defaultApprovals} onChange={(e) => setDefaultApprovals(Number(e.target.value))} />
          </label>
          <label className="text-sm font-medium">
            Payroll line approvals
            <input className={`${inputCls} mt-1 w-24`} type="number" min={0} value={payrollApprovals} onChange={(e) => setPayrollApprovals(Number(e.target.value))} />
          </label>
        </div>
        <div className="mt-3 space-y-2">
          {tierRows.map((r, i) => (
            <div key={i} className="flex items-center gap-2 text-sm">
              <span>≥</span>
              <input className={`${inputCls} w-28`} placeholder="ADA" value={r.minAda} onChange={(e) => setTierRows(tierRows.map((x, j) => (j === i ? { ...x, minAda: e.target.value } : x)))} />
              <span>needs</span>
              <input className={`${inputCls} w-20`} type="number" min={0} value={r.approvals} onChange={(e) => setTierRows(tierRows.map((x, j) => (j === i ? { ...x, approvals: e.target.value } : x)))} />
              <span>approvals</span>
              <button className="text-[#737871] underline" onClick={() => setTierRows(tierRows.filter((_, j) => j !== i))}>remove</button>
            </div>
          ))}
          <button className="text-sm font-medium text-[#163300] underline" onClick={() => setTierRows([...tierRows, { minAda: "", approvals: "2" }])}>
            + Add amount tier
          </button>
        </div>
        <button disabled={busy === "tiers"} onClick={() => void saveTiers()} className="mt-4 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
          {busy === "tiers" ? "Saving…" : "Save approval policy"}
        </button>
      </div>

      {team.governance === "native" && team.template === "payroll" && (
        <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
          <h2 className="font-medium">Payroll recipient allowlist</h2>
          <p className="mt-1 text-xs text-[#737871]">
            The on-chain allowlist spender only permits payouts to listed
            addresses. External employees must be added here (UpdatePermissions
            ceremony) before payroll chunks paying them can succeed.
            Currently: team members
            {employees.filter((e) => e.active).length > 0
              ? ` — ${employees.filter((e) => e.active).length} active employee(s) in directory not yet allowlisted`
              : ""}.
          </p>
          <button
            disabled={busy !== null}
            onClick={() =>
              void openCeremony("update-allowlist", (bw) =>
                buildUpdateAllowlistCeremony(
                  team,
                  [
                    ...team.members.map((m) => m.address),
                    ...employees.filter((e) => e.active).map((e) => e.address),
                  ],
                  bw,
                  createChainProvider(),
                ),
              )
            }
            className="mt-3 rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy === "update-allowlist" ? "Building…" : "Update allowlist to members + employees"}
          </button>
        </div>
      )}

      <div className="rounded-2xl border border-[#e8c9c9] bg-white p-6">
        <h2 className="font-medium text-[#8a2b23]">Danger zone</h2>
        <p className="mt-1 text-xs text-[#737871]">
          Closing is irreversible. Plutus close thresholds are deployment
          params
          {reachability
            ? ` (wallet: ${reachability.walletCloseThreshold ?? "config threshold"}, settings: ${reachability.settingsCloseThreshold ?? "config threshold"}; live members: ${live?.config.members.length ?? "?"})`
            : ""}
          . Close wallets before settings.
        </p>
        <div className="mt-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              className={`${inputCls} min-w-56 flex-1`}
              placeholder="Proceeds address (plutus wallets)"
              value={proceedsAddress}
              onChange={(e) => setProceedsAddress(e.target.value)}
            />
            {!confirmCloseWallet ? (
              <button
                disabled={busy !== null || reachability?.walletClosable === false}
                onClick={() => setConfirmCloseWallet(true)}
                className="rounded-full border border-[#8a2b23] px-4 py-2 text-sm font-medium text-[#8a2b23] disabled:opacity-50"
              >
                Close wallet…
              </button>
            ) : (
              <>
                <button
                  disabled={busy !== null}
                  onClick={() =>
                    void openCeremony("close-wallet", (bw) =>
                      buildCloseWalletCeremony(
                        team,
                        bw,
                        createChainProvider(),
                        proceedsAddress.trim() || undefined,
                      ),
                    )
                  }
                  className="rounded-full bg-[#8a2b23] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  Confirm: build close ceremony
                </button>
                <button onClick={() => setConfirmCloseWallet(false)} className="text-sm underline">cancel</button>
              </>
            )}
          </div>
          {reachability?.walletClosable === false && (
            <p className="text-xs text-[#8a2b23]">Wallet close threshold exceeds the live member count — unclosable until rotation.</p>
          )}
          <div>
            {!confirmCloseSettings ? (
              <button
                disabled={busy !== null || reachability?.settingsClosable === false}
                onClick={() => setConfirmCloseSettings(true)}
                className="rounded-full border border-[#8a2b23] px-4 py-2 text-sm font-medium text-[#8a2b23] disabled:opacity-50"
              >
                Close settings…
              </button>
            ) : (
              <>
                <button
                  disabled={busy !== null}
                  onClick={() =>
                    void openCeremony("settings-close", (bw) =>
                      buildCloseSettingsCeremony(
                        team,
                        bw,
                        createChainProvider(),
                        proceedsAddress.trim() || undefined,
                      ),
                    )
                  }
                  className="rounded-full bg-[#8a2b23] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  Confirm: build settings-close ceremony
                </button>{" "}
                <button onClick={() => setConfirmCloseSettings(false)} className="text-sm underline">cancel</button>
              </>
            )}
          </div>
          {reachability?.settingsClosable === false && (
            <p className="text-xs text-[#8a2b23]">Settings close threshold exceeds the live member count — unclosable until rotation.</p>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6">
        <h2 className="font-medium">Member rotation</h2>
        <p className="mt-1 text-sm text-[#737871]">
          {team.governance === "native"
            ? "Replace the signer set by migrating to a new wallet generation (new admin, settings and wallet; funds move in one transaction)."
            : "Plutus-pair teams rotate in place via Propose/Apply above. Mixed-governance teams rotate by migration."}
        </p>
        <Link href="/app/settings/rotate" className="mt-3 inline-block rounded-full bg-[#163300] px-4 py-2 text-sm font-medium text-white">
          Open rotation wizard
        </Link>
      </div>
    </div>
  );
}

