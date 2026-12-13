// Client-side wallet session: prove control of the connected wallet key
// (CIP-30 signData over a server challenge) and exchange it for a Firebase
// session whose uid is the payment key hash. See wallet-auth-server.ts.
// The wallet is the authenticator — no passwords or email providers.

"use client";

import { signInWithCustomToken } from "firebase/auth";

import { clientAuth, firebaseConfigured } from "./firebase";

export interface WalletSigner {
  getChangeAddress(): Promise<string>;
  signData(
    address: string,
    payloadHex: string,
  ): Promise<{ signature: string; key: string }>;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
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
 * CIP-30 signData takes a HEX payload, so the challenge message (utf8 text)
 * is hex-encoded before signing; the server verifies against the utf8 bytes.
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

  const payloadHex = bytesToHex(new TextEncoder().encode(message));
  const dataSignature = await wallet.signData(address, payloadHex);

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
