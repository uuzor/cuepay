// POST /api/wallet-auth/challenge  { address } -> { nonce, message, expiresAt }
// Server-only (reads the Firebase Admin service account). See
// lib/wallet-auth-server.ts for the full challenge-response flow.

import {
  WalletAuthError,
  createWalletChallenge,
} from "@/lib/wallet-auth-server";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const { address } = (await request.json()) as { address?: unknown };
    if (typeof address !== "string" || address.length === 0) {
      return Response.json({ error: "address required" }, { status: 400 });
    }
    const challenge = await createWalletChallenge(address);
    return Response.json({
      nonce: challenge.nonce,
      message: challenge.message,
      expiresAt: challenge.expiresAt,
    });
  } catch (e) {
    if (e instanceof WalletAuthError) {
      return Response.json({ error: e.message }, { status: e.status });
    }
    console.error("[wallet-auth] challenge failed", e);
    return Response.json({ error: "challenge failed" }, { status: 500 });
  }
}
