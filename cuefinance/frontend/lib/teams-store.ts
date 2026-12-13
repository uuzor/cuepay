// Firestore team registry sync (B-lite): teams/{walletHash} docs mirror the
// localStorage deployments registry (lib/deployments-store.ts), gated by
// firestore.rules to members only (memberKeyHashes contains the wallet
// session's keyHash claim). localStorage stays the instant/offline source;
// Firestore makes teams appear across browsers and members after wallet
// sign-in. All functions are best-effort: no Firebase config or no wallet
// session -> no-op (returns false/null), never throws to callers.

"use client";

import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from "firebase/firestore";

import { clientDb, firebaseConfigured } from "./firebase";
import { isValidRegistryEntry, type RegistryEntry } from "./deployments-store";
import { currentWalletKeyHash } from "./wallet-auth";

const TEAMS = "teams";

/**
 * Canonical memberKeyHashes from the Firestore team doc (parent), falling
 * back to the local entry's list. Subcollection creates/mirror writes must
 * use the parent's exact list or rules deny them (F4 review #8).
 */
export async function fetchTeamMemberKeyHashes(
  walletHash: string,
  fallback: string[],
): Promise<string[]> {
  if (!firebaseConfigured()) return fallback;
  try {
    const snap = await getDoc(doc(clientDb(), TEAMS, walletHash));
    const list = snap.exists()
      ? (snap.data() as { memberKeyHashes?: unknown }).memberKeyHashes
      : undefined;
    if (Array.isArray(list) && list.every((x) => typeof x === "string")) {
      return list as string[];
    }
  } catch {
    // fall through to local copy
  }
  return fallback;
}

function memberKeyHashesOf(entry: RegistryEntry): string[] {
  return entry.members
    .map((m) => m.keyHash)
    .filter((h): h is string => typeof h === "string" && h.length > 0);
}

/** Push one registry entry to teams/{walletHash} (merge update). */
export async function syncTeamToFirestore(entry: RegistryEntry): Promise<boolean> {
  if (!firebaseConfigured()) return false;
  try {
    const keyHash = await currentWalletKeyHash();
    if (!keyHash) return false;
    const memberKeyHashes = memberKeyHashesOf(entry);
    if (!memberKeyHashes.includes(keyHash)) return false; // rules would deny
    // JSON round-trip strips undefined optionals (Firestore rejects them).
    const clean = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
    await setDoc(
      doc(clientDb(), TEAMS, entry.walletHash),
      { ...clean, memberKeyHashes, schemaVersion: 1, updatedAt: Date.now() },
      { merge: true },
    );
    return true;
  } catch (e) {
    console.warn(
      "[teams-store] sync failed:",
      e instanceof Error ? e.message : e,
    );
    return false;
  }
}

/** All teams whose memberKeyHashes contain the given wallet key hash. */
export async function listMyTeams(keyHash: string): Promise<RegistryEntry[]> {
  if (!firebaseConfigured()) return [];
  const q = query(
    collection(clientDb(), TEAMS),
    where("memberKeyHashes", "array-contains", keyHash),
  );
  const snap = await getDocs(q);
  const entries: RegistryEntry[] = [];
  for (const d of snap.docs) {
    const data = d.data() as Record<string, unknown>;
    const { memberKeyHashes: _m, schemaVersion: _s, updatedAt: _u, ...rest } = data;
    // Strict boundary validation (HIGH-1): doc id must equal walletHash and
    // the full entry shape must validate before it can be persisted locally
    // or feed tx construction downstream.
    if (d.id === rest.walletHash && isValidRegistryEntry(rest)) {
      entries.push(rest);
    } else {
      console.warn(`[teams-store] dropping invalid remote team doc ${d.id}`);
    }
  }
  return entries;
}

/**
 * Merge local registry with the signed-in wallet's Firestore teams:
 * pulls remote teams down and pushes local-only teams up.
 * Returns the merged list, or null when signed out / not configured / error.
 */
export async function syncLocalEntries(
  local: RegistryEntry[],
): Promise<RegistryEntry[] | null> {
  if (!firebaseConfigured()) return null;
  try {
    const keyHash = await currentWalletKeyHash();
    if (!keyHash) return null;
    const remote = await listMyTeams(keyHash);
    const remoteByHash = new Map(remote.map((e) => [e.walletHash, e]));
    const stripSync = (e: RegistryEntry): string =>
      JSON.stringify(JSON.parse(JSON.stringify(e)) as Record<string, unknown>);
    for (const entry of local) {
      const remoteEntry = remoteByHash.get(entry.walletHash);
      // Push local-only teams up, and re-push local corrections when the
      // remote copy differs (remote-wins previously stranded corrections).
      if (!remoteEntry || stripSync(remoteEntry) !== stripSync(entry)) {
        await syncTeamToFirestore(entry);
      }
    }
    const byHash = new Map(remote.map((e) => [e.walletHash, e]));
    // Server-authoritative merge for governance fields (members/threshold
    // come from the Firestore team doc, which the membership-sync route
    // keeps aligned with chain config); local workflow fields win.
    for (const entry of local) {
      const remoteEntry = byHash.get(entry.walletHash);
      if (!remoteEntry) {
        byHash.set(entry.walletHash, entry);
      } else {
        byHash.set(entry.walletHash, {
          ...remoteEntry,
          approvalPolicy: entry.approvalPolicy ?? remoteEntry.approvalPolicy,
          allowlistRecipients: entry.allowlistRecipients ?? remoteEntry.allowlistRecipients,
          status: entry.status ?? remoteEntry.status,
          createdAt: remoteEntry.createdAt ?? entry.createdAt,
        });
      }
    }
    return [...byHash.values()].sort((a, b) => a.createdAt - b.createdAt);
  } catch (e) {
    console.warn(
      "[teams-store] syncLocalEntries failed:",
      e instanceof Error ? e.message : e,
    );
    return null;
  }
}
