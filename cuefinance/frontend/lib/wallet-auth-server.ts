// SERVER-ONLY wallet authentication (Next route handlers import this;
// never import from client components — it loads the Firebase Admin
// service account).
//
// Flow: the browser requests a challenge for its address, the wallet signs
// it (CIP-30 signData), this module verifies the COSE signature against the
// address payment key hash, burns the one-time challenge in Firestore, and
// mints a Firebase custom token with uid = keyHash. Firebase Auth is only
// the session carrier for the wallet proof — there are no passwords or
// email providers. Firestore rules then authorize by token.keyHash.

import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

import { deserializeAddress } from "@meshsdk/core";
import { cert, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";

import { verifyCip30DataSignature } from "./wallet-auth-cose";

export class WalletAuthError extends Error {
  constructor(
    message: string,
    public readonly status = 401,
  ) {
    super(message);
    this.name = "WalletAuthError";
  }
}

let adminAppSingleton: App | undefined;
let adminDbSingleton: Firestore | undefined;

function loadServiceAccount(): Record<string, string> {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const parsed = raw
    ? (JSON.parse(raw) as Record<string, string>)
    : (() => {
        const rel =
          process.env.FIREBASE_SERVICE_ACCOUNT_PATH ?? "./firebase-service-account.json";
        const abs = path.isAbsolute(rel) ? rel : path.join(process.cwd(), rel);
        return JSON.parse(readFileSync(abs, "utf8")) as Record<string, string>;
      })();
  const expectedProject = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (expectedProject && parsed.project_id && parsed.project_id !== expectedProject) {
    throw new Error(
      `service account project_id ${parsed.project_id} does not match NEXT_PUBLIC_FIREBASE_PROJECT_ID ${expectedProject}`,
    );
  }
  return parsed;
}

const ADMIN_APP_NAME = "wallet-auth-admin";

function adminApp(): App {
  if (!adminAppSingleton) {
    adminAppSingleton =
      getApps().find((a) => a.name === ADMIN_APP_NAME) ??
      initializeApp({ credential: cert(loadServiceAccount()) }, ADMIN_APP_NAME);
  }
  return adminAppSingleton;
}

export function adminDb(): Firestore {
  if (!adminDbSingleton) adminDbSingleton = getFirestore(adminApp());
  return adminDbSingleton;
}

const CHALLENGE_TTL_MS = 5 * 60_000;

interface WalletChallenge {
  address: string;
  pubKeyHash: string;
  message: string;
  expiresAt: number;
  used: boolean;
}

function paymentKeyHashOf(address: string): string {
  let pubKeyHash: string | undefined;
  try {
    pubKeyHash = deserializeAddress(address).pubKeyHash;
  } catch {
    throw new WalletAuthError("invalid address", 400);
  }
  if (!pubKeyHash) throw new WalletAuthError("address has no payment key hash", 400);
  return pubKeyHash;
}

export async function createWalletChallenge(address: string): Promise<{
  nonce: string;
  message: string;
  expiresAt: number;
  pubKeyHash: string;
}> {
  const pubKeyHash = paymentKeyHashOf(address);
  const nonce = randomBytes(32).toString("hex");
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;
  const message = [
    "cuefinance.wallet-auth.v1",
    `address:${address}`,
    `nonce:${nonce}`,
    `expires:${expiresAt}`,
  ].join("\n");
  await adminDb()
    .collection("walletChallenges")
    .doc(nonce)
    .set({
      address,
      pubKeyHash,
      message,
      expiresAt,
      expiresAtTs: Timestamp.fromMillis(expiresAt), // for Firestore TTL policies
      used: false,
      createdAt: Date.now(),
    });
  return { nonce, message, expiresAt, pubKeyHash };
}

/** Verify a Firebase ID token (Bearer) and return its decoded claims. */
export async function verifyWalletIdToken(idToken: string) {
  return getAuth(adminApp()).verifyIdToken(idToken);
}

/** Mint a Firebase custom token whose uid (and keyHash claim) is the wallet payment key hash. */
export async function mintWalletSessionToken(keyHash: string): Promise<string> {
  return getAuth(adminApp()).createCustomToken(keyHash, { keyHash });
}

export async function verifyWalletChallengeAndMint(input: {
  address: string;
  nonce: string;
  signature: string;
  key: string;
}): Promise<{ token: string; keyHash: string }> {
  const ref = adminDb().collection("walletChallenges").doc(input.nonce);
  const snap = await ref.get();
  if (!snap.exists) throw new WalletAuthError("unknown challenge");
  const challenge = snap.data() as WalletChallenge;
  if (challenge.used) throw new WalletAuthError("challenge already used");
  if (Date.now() > challenge.expiresAt) throw new WalletAuthError("challenge expired");
  if (challenge.address !== input.address) {
    throw new WalletAuthError("challenge was issued for a different address");
  }

  try {
    await verifyCip30DataSignature({
      signatureHex: input.signature,
      keyHex: input.key,
      payload: new TextEncoder().encode(challenge.message),
      expectedKeyHashHex: challenge.pubKeyHash,
    });
  } catch (e) {
    throw new WalletAuthError(e instanceof Error ? e.message : "signature verification failed");
  }

  // Atomic burn: claim the challenge in a transaction so two concurrent
  // requests with the same signature cannot both mint (the loser re-reads
  // used=true inside the transaction and is rejected before minting).
  await adminDb().runTransaction(async (tx) => {
    const fresh = await tx.get(ref);
    if (!fresh.exists) throw new WalletAuthError("unknown challenge");
    const cur = fresh.data() as WalletChallenge;
    if (cur.used) throw new WalletAuthError("challenge already used");
    if (Date.now() > cur.expiresAt) throw new WalletAuthError("challenge expired");
    if (cur.address !== input.address) {
      throw new WalletAuthError("challenge was issued for a different address");
    }
    tx.update(ref, { used: true, usedAt: Date.now() });
  });
  const token = await mintWalletSessionToken(challenge.pubKeyHash);
  return { token, keyHash: challenge.pubKeyHash };
}
