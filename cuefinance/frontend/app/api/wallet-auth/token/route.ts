// POST /api/wallet-auth/token  { address, nonce, signature, key }
//   -> { token, keyHash }  (Firebase custom token, uid = keyHash)
// Verifies the CIP-30 signature server-side; see lib/wallet-auth-server.ts.

import {
  WalletAuthError,
  verifyWalletChallengeAndMint,
} from "@/lib/wallet-auth-server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      address?: unknown;
      nonce?: unknown;
      signature?: unknown;
      key?: unknown;
    };
    const { address, nonce, signature, key } = body;
    if (
      typeof address !== "string" ||
      typeof nonce !== "string" ||
      typeof signature !== "string" ||
      typeof key !== "string"
    ) {
      return Response.json({ error: "address, nonce, signature, key required" }, { status: 400 });
    }
    const granted = await verifyWalletChallengeAndMint({ address, nonce, signature, key });
    return Response.json(granted);
  } catch (e) {
    if (e instanceof WalletAuthError) {
      return Response.json({ error: e.message }, { status: e.status });
    }
    console.error("[wallet-auth] token failed", e);
    return Response.json({ error: "token failed" }, { status: 500 });
  }
}
