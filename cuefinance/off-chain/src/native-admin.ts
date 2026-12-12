import {
  certificate,
  guard,
  resolveNativeScriptHash,
  serializeRewardAddress,
  withdrawal,
  type NativeScript,
  type PartEntry,
} from "@meshsdk/core";
import type { Credential } from "@contracts-library/meshjs";

// Phase 0 governance root: the admin-drain fix.
//
// In the reference smart wallet, `admin` is a single Credential parameter and
// `Close` (drain everything, no member signatures) authorizes against it
// alone. A key admin therefore drains every wallet it administers. cuefinance
// rule: **no key credential ever occupies an admin/auth slot** — wallet
// `admin`, Team Settings propose/apply, and protocol Settings auths are all
// the hash of a Cardano *native* M-of-N script over the members' payment key
// hashes. No Aiken: the ledger evaluates the native script for the withdraw-0
// that authorizationParts/manual-authorizer wiring puts in the tx, and
// `is_authorized(Script)` on-chain only checks that withdrawal is present.
//
// This module is framework-agnostic (no Node imports): safe for browser and
// backend. Builders accept a `NativeAdmin` (constructed here), never a raw
// key credential; `assertNoKeyAdmin` is the runtime guard for the low-level
// seams where a raw Credential crosses the API.

/**
 * A native-script M-of-N admin: `threshold` of `members` (payment key hashes,
 * hex, unique, canonically sorted) must sign any admin action. The script is
 * fully derived from (members, threshold) — persist those two plus `hash`
 * and rebuild with `createNativeAdmin` / `adminFromSerialized`.
 */
export interface NativeAdmin {
  /** Unique member payment key hashes (56 hex chars), sorted. */
  members: string[];
  /** Minimum signatures required, 1..members.length. */
  threshold: number;
  /** The native script: atLeast(threshold, [sig(member)…]). */
  script: NativeScript;
  /** resolveNativeScriptHash(script) — the admin credential hash. */
  hash: string;
}

/** The JSON-persistable form of a NativeAdmin (script/hash re-derived). */
export interface SerializedNativeAdmin {
  members: string[];
  threshold: number;
  hash: string;
}

const KEY_HASH_RE = /^[0-9a-f]{56}$/;

function assertKeyHash(hash: string, label: string): void {
  if (!KEY_HASH_RE.test(hash)) {
    throw new Error(`${label} must be a 56-hex-char key hash, got: ${hash}`);
  }
}

/**
 * Build a native M-of-N admin from member payment key hashes. Members are
 * deduplicated and sorted, so the hash is canonical for a given set.
 * Throws on empty/duplicate-free-invalid input or out-of-range threshold.
 */
export function createNativeAdmin(
  members: string[],
  threshold: number,
): NativeAdmin {
  const unique = [...new Set(members)];
  if (unique.length === 0) {
    throw new Error("native admin needs at least one member");
  }
  for (const m of unique) assertKeyHash(m, "member key hash");
  if (
    !Number.isSafeInteger(threshold) ||
    threshold < 1 ||
    threshold > unique.length
  ) {
    throw new Error(
      `threshold must satisfy 1 <= threshold <= ${unique.length} (distinct members), got ${threshold}`,
    );
  }
  const sorted = [...unique].sort();
  const script: NativeScript = {
    type: "atLeast",
    required: threshold,
    scripts: sorted.map((keyHash) => ({ type: "sig", keyHash })),
  };
  return {
    members: sorted,
    threshold,
    script,
    hash: resolveNativeScriptHash(script),
  };
}

/**
 * A 1-of-1 native admin over a single key hash. Structurally a native script
 * (satisfies the no-key-admin invariant) but trust-equivalent to that one
 * key — suitable for a lone founder's protocol Settings instance or devnet
 * throwaways, never as a team's quorum.
 */
export function singletonNativeAdmin(keyHash: string): NativeAdmin {
  return createNativeAdmin([keyHash], 1);
}

/** Rebuild (and verify) a NativeAdmin from its persisted form. */
export function adminFromSerialized(s: SerializedNativeAdmin): NativeAdmin {
  const admin = createNativeAdmin(s.members, s.threshold);
  if (admin.hash !== s.hash) {
    throw new Error(
      `serialized native admin hash ${s.hash} does not match its members/threshold ` +
        `(derived ${admin.hash}) — refusing to load a tampered deployment`,
    );
  }
  return admin;
}

/** Persist a NativeAdmin to its JSON form. */
export function serializeNativeAdmin(admin: NativeAdmin): SerializedNativeAdmin {
  return { members: admin.members, threshold: admin.threshold, hash: admin.hash };
}

/** The Credential every admin/auth slot receives: the native script hash. */
export function nativeAdminCredential(admin: NativeAdmin): Credential {
  return { kind: "script", hash: admin.hash };
}

/**
 * P0 invariant guard: refuse a key credential in any admin/auth slot.
 * Library builders take raw Credentials at their low-level seams; every
 * cuefinance builder that forwards one calls this first.
 */
export function assertNoKeyAdmin(credential: Credential, label: string): void {
  if (credential.kind === "key") {
    throw new Error(
      `${label}: refusing a KEY admin credential (${credential.hash}). ` +
        `cuefinance wallets and Settings instances are administered only by a ` +
        `native M-of-N script — see createNativeAdmin. A key here could ` +
        `Close/drain the wallet alone.`,
    );
  }
  assertKeyHash(credential.hash, `${label} script hash`);
}

/**
 * Assert a raw credential is exactly this native admin's credential.
 * Used by low-level seams that accept a Credential plus the NativeAdmin.
 */
export function assertNativeAdminCredential(
  credential: Credential,
  admin: NativeAdmin,
  label: string,
): void {
  assertNoKeyAdmin(credential, label);
  if (credential.hash !== admin.hash) {
    throw new Error(
      `${label}: credential ${credential.hash} is not the team's native ` +
        `M-of-N admin (${admin.hash}, ${admin.threshold}-of-${admin.members.length})`,
    );
  }
}

/**
 * Assert enough distinct member signers are present to satisfy the quorum.
 * Production builders call this before building; the ledger enforces the
 * same rule, so an under-quorum tx built through raw parts still fails on
 * submission — this just refuses to construct it in the first place.
 */
export function assertQuorum(admin: NativeAdmin, signers: string[]): void {
  const memberSet = new Set(admin.members);
  const signed = new Set(signers.filter((s) => memberSet.has(s)));
  if (signed.size < admin.threshold) {
    throw new Error(
      `native admin quorum not met: ${signed.size} of ${admin.threshold} ` +
        `required signatures (${admin.threshold}-of-${admin.members.length})`,
    );
  }
}

function assertMembersSubset(admin: NativeAdmin, signers: string[]): string[] {
  const memberSet = new Set(admin.members);
  const unique = [...new Set(signers)];
  for (const s of unique) {
    assertKeyHash(s, "signer key hash");
    if (!memberSet.has(s)) {
      throw new Error(
        `signer ${s} is not a member of this native admin ` +
          `(${admin.threshold}-of-${admin.members.length}); its signature would not count`,
      );
    }
  }
  return unique;
}

/**
 * The authorization parts for a native-admin action, for use alongside
 * library parts called with `authorizer: { manual: true }` (the library
 * then wires nothing): a withdraw-0 of the native script plus a required
 * signer guard per member signature. Signers must be members; the count
 * is *not* enforced here (the ledger rejects under-quorum txs) — use
 * `assertQuorum` in production builders.
 */
export function nativeAdminAuthorizationParts(
  admin: NativeAdmin,
  signers: string[],
): PartEntry[] {
  const unique = assertMembersSubset(admin, signers);
  return [
    withdrawal.native({ script: admin.script, amount: 0n }),
    ...unique.map((keyHash) => guard.pubKey({ keyHash })),
  ];
}

/**
 * Register the native script's stake credential. Required once per admin,
 * in its OWN tx before any withdraw-0: the ledger rejects withdrawals from
 * credentials unregistered at tx start, so a registration certificate and
 * a withdraw-0 for the same credential cannot share a transaction. The
 * registration is authorized by the native script itself — guards for the
 * signing members, and NO withdrawal (see `registerNativeAdminParts`).
 * Never deregister: the credential must stay registered for the life of
 * the wallets it governs.
 */
export function registerNativeAdminPart(admin: NativeAdmin): PartEntry {
  return certificate.stakeRegistration({
    stake: { type: "SCRIPT", value: admin.hash },
    witness: { native: admin.script },
  });
}

/**
 * Member signer guards only (no withdrawal) — the authorization shape for
 * the registration transaction itself (`registerNativeAdminParts`).
 */
export function nativeAdminSignerGuards(
  admin: NativeAdmin,
  signers: string[],
): PartEntry[] {
  return assertMembersSubset(admin, signers).map((keyHash) =>
    guard.pubKey({ keyHash }),
  );
}

/** The standalone registration tx parts: certificate + quorum guards. */
export function registerNativeAdminParts(
  admin: NativeAdmin,
  signers: string[],
): PartEntry[] {
  return [
    registerNativeAdminPart(admin),
    ...nativeAdminSignerGuards(admin, signers),
  ];
}

/** The reward (stake) address of the native admin credential. */
export function nativeAdminRewardAddress(
  admin: NativeAdmin,
  networkId: 0 | 1,
): string {
  return serializeRewardAddress(admin.hash, true, networkId);
}

/**
 * P0 rotation guard: a WalletConfig (Team Settings `current`) must mirror
 * the native admin exactly — same member set, same threshold. The native
 * script is static, so a Settings-only rotation would leave removed
 * members inside the admin quorum (stale-quorum drain). Membership changes
 * go through the migration ceremony (new native admin → new Settings →
 * new wallets), never through propose alone.
 */
export function assertConfigMirrorsAdmin(
  config: { members: string[]; threshold: number },
  admin: NativeAdmin,
): void {
  const configMembers = [...new Set(config.members)].sort();
  const sameMembers =
    configMembers.length === admin.members.length &&
    configMembers.every((m, i) => m === admin.members[i]);
  if (!sameMembers || config.threshold !== admin.threshold) {
    throw new Error(
      `WalletConfig (${config.threshold}-of-${configMembers.length}: ${configMembers.join(", ")}) ` +
        `does not mirror the native admin (${admin.threshold}-of-${admin.members.length}: ` +
        `${admin.members.join(", ")}). Refusing: membership/threshold changes require the ` +
        `migration ceremony (new native script, new Settings instance, new wallets), ` +
        `not a Settings-only rotation — otherwise removed members stay in the admin quorum.`,
    );
  }
}

// ------------------------------------------------------- signing summaries

export type AdminActionKind =
  | "mint-wallet"
  | "update-permissions"
  | "close-wallet"
  | "settings-launch"
  | "settings-propose"
  | "settings-apply"
  | "register-admin";

const ACTION_TITLES: Record<AdminActionKind, string> = {
  "mint-wallet": "CREATE WALLET",
  "update-permissions": "UPDATE WALLET PERMISSIONS",
  "close-wallet": "CLOSE WALLET — RELEASES ALL FUNDS",
  "settings-launch": "CREATE TEAM SETTINGS",
  "settings-propose": "PROPOSE SETTINGS CHANGE",
  "settings-apply": "APPLY SETTINGS CHANGE",
  "register-admin": "REGISTER ADMIN CREDENTIAL",
};

export interface AdminActionDestination {
  address: string;
  /** Human amount label, e.g. "100 ADA" or "5,000,000 lovelace + 100 <unit>". */
  amount?: string;
}

export interface AdminActionSummaryInput {
  action: AdminActionKind;
  /** What is being acted on, e.g. "Payroll wallet (team Acme)". */
  subjectLabel: string;
  admin: NativeAdmin;
  /** Member key hashes that will sign (shown truncated). */
  signers: string[];
  /** Where value goes (required reading for Close). */
  destinations?: AdminActionDestination[];
  /** Extra lines (e.g. new member set when applying a settings change). */
  details?: string[];
}

const short = (h: string) => (h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-4)}` : h);

/** Format lovelace as ADA (exact for whole-lovelace inputs). */
export function formatLovelace(lovelace: bigint): string {
  const ada = lovelace / 1_000_000n;
  const rem = lovelace % 1_000_000n;
  if (rem === 0n) return `${ada} ADA`;
  return `${ada}.${rem.toString().padStart(6, "0").replace(/0+$/, "")} ADA`;
}

/**
 * The human-readable summary a member reviews before signing an admin
 * action. Signing is approval: the summary must name the action, the
 * quorum, who signs, and — for Close — every destination. Builders should
 * surface this verbatim in the signing UI / coordinator log.
 */
export function summarizeAdminAction(input: AdminActionSummaryInput): string {
  const lines = [
    `cuefinance admin action: ${ACTION_TITLES[input.action]}`,
    `Subject: ${input.subjectLabel}`,
    `Quorum: ${input.admin.threshold}-of-${input.admin.members.length} native script ${short(input.admin.hash)}`,
    `Signers (${input.signers.length}): ${input.signers.map(short).join(", ") || "(none)"}`,
  ];
  if (input.destinations && input.destinations.length > 0) {
    lines.push("Destinations:");
    for (const d of input.destinations) {
      lines.push(`  - ${d.address}${d.amount ? `: ${d.amount}` : ""}`);
    }
  }
  for (const d of input.details ?? []) lines.push(d);
  lines.push(
    "Signing approves exactly this transaction. Verify the subject, quorum and destinations before signing.",
  );
  return lines.join("\n");
}
