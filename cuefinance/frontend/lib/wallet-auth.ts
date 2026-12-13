// Client-side wallet session: prove control of the connected wallet key
// (CIP-30 signData over a server challenge) and exchange it for a Firebase
// session whose uid is the payment key hash. See wallet-auth-server.ts.
// The wallet is the authenticator — no passwords or email providers.

"use client";

import { signInWithCustomToken, type User } from "firebase/auth";

import { clientAuth, firebaseConfigured } from "./firebase";

// Matches @meshsdk/wallet BrowserWallet.signData — NOTE the argument order
// is (payload, address), the reverse of raw CIP-30, and payload is the raw
// UTF-8 string (Mesh hex-encodes it internally before calling the wallet).
export interface WalletSigner {
  getChangeAddress(): Promise<string>;
  signData(
    payload: string,
    address: string,
  ): Promise<{ signature: string; key: string }>;
}

async function postJson(path: string, body: unknown): Promise<Record<string, string>> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, string>;
  if (!res.ok) {
    throw new Error(data.error ?? `${path} failed (${res.status})`);
  }
  return data;
}

/**
 * Challenge → wallet signature → custom token → Firebase session.
 * Pass the raw challenge message: Mesh BrowserWallet.signData(payload,
 * address) converts UTF-8 to hex internally; the server verifies the
 * signature over the utf8 message bytes.
 */
export async function establishWalletSession(
  wallet: WalletSigner,
): Promise<{ address: string; keyHash: string; uid: string }> {
  if (!firebaseConfigured()) {
    throw new Error(
      "Firebase is not configured (NEXT_PUBLIC_FIREBASE_* in frontend/.env.local).",
    );
  }
  const address = await wallet.getChangeAddress();
  const challenge = await postJson("/api/wallet-auth/challenge", { address });
  const nonce = challenge.nonce;
  const message = challenge.message;
  if (!nonce || !message) throw new Error("wallet-auth challenge response malformed");

  const dataSignature = await wallet.signData(message, address);

  const granted = await postJson("/api/wallet-auth/token", {
    address,
    nonce,
    signature: dataSignature.signature,
    key: dataSignature.key,
  });
  const token = granted.token;
  const keyHash = granted.keyHash;
  if (!token || !keyHash) throw new Error("wallet-auth token response malformed");

  const credential = await signInWithCustomToken(clientAuth(), token);
  return { address, keyHash, uid: credential.user.uid };
}

/** Wait for the initial persisted Firebase session restore, then return its user. */
async function waitForAuthUser(): Promise<User | null> {
  const auth = clientAuth();
  try {
    await auth.authStateReady();
  } catch {
    // Fall through to whatever currentUser holds.
  }
  return auth.currentUser;
}

/**
 * Key hash of the current wallet-auth session (custom claim `keyHash`,
 * falling back to uid which is the same value), or null when signed out /
 * Firebase not configured. Never throws.
 */
export async function currentWalletKeyHash(): Promise<string | null> {
  if (!firebaseConfigured()) return null;
  try {
    const user = await waitForAuthUser();
    if (!user) return null;
    const result = await user.getIdTokenResult();
    const claim = result.claims.keyHash;
    // No uid fallback: rules require the claim, so a claim-less session
    // must report signed-out rather than a false wallet identity.
    return typeof claim === "string" && claim.length > 0 ? claim : null;
  } catch {
    return null;
  }
}
