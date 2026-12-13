// POST /api/team-membership-sync { ceremonyId, teamId }
// Server-side membership resync after a plutus settings Apply: verifies the
// submitted ceremony + txHash, reads the LIVE config from the settings UTxO
// on-chain, then updates the Firestore team doc (members/memberKeyHashes/
// threshold — frozen against client writes by rules) and future escrow
// mirrors. This is the only path that can change DB membership (F5 review
// critical #1); clients cannot, by design.

import { BlockfrostProvider, YaciProvider } from "@meshsdk/core";
import { decodeTeamSettingsUtxo, findSettingsUtxo } from "cuefinance-off-chain";

import { adminDb, verifyWalletIdToken } from "@/lib/wallet-auth-server";

export const dynamic = "force-dynamic";

const SETTINGS_TOKEN = "73657474696e6773";

function provider() {
  const url = process.env.NEXT_PUBLIC_INDEXER_URL ?? "http://localhost:8080/api/v1/";
  return url.includes("localhost:8080") ? new YaciProvider(url) : new BlockfrostProvider(url);
}

export async function POST(request: Request) {
  try {
    const authHeader = request.headers.get("authorization") ?? "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!idToken) return Response.json({ error: "missing bearer token" }, { status: 401 });
    const claims = await verifyWalletIdToken(idToken);
    const callerKH = typeof claims.keyHash === "string" ? claims.keyHash : null;
    if (!callerKH || claims.uid !== callerKH) {
      return Response.json({ error: "caller is not a wallet session" }, { status: 401 });
    }

    const { ceremonyId, teamId } = (await request.json()) as {
      ceremonyId?: unknown;
      teamId?: unknown;
    };
    if (
      typeof ceremonyId !== "string" ||
      typeof teamId !== "string" ||
      !/^[0-9a-f]{56}$/i.test(teamId) ||
      !/^[A-Za-z0-9._-]+$/.test(ceremonyId)
    ) {
      return Response.json({ error: "ceremonyId and teamId required (valid formats)" }, { status: 400 });
    }

    const db = adminDb();
    const ceremonySnap = await db.doc(`teams/${teamId}/ceremonies/${ceremonyId}`).get();
    if (!ceremonySnap.exists) return Response.json({ error: "ceremony not found" }, { status: 404 });
    const ceremony = ceremonySnap.data() as {
      actionType?: string;
      status?: string;
      txHash?: string;
      teamId?: string;
      createdBy?: string;
      proposedMembers?: { label: string; address: string; keyHash: string; role: string }[];
    };
    if (ceremony.teamId !== teamId) return Response.json({ error: "ceremony team mismatch" }, { status: 400 });
    if (ceremony.actionType !== "settings-apply" || ceremony.status !== "submitted" || !ceremony.txHash) {
      return Response.json({ error: "ceremony is not a submitted settings-apply" }, { status: 400 });
    }

    const teamSnap = await db.doc(`teams/${teamId}`).get();
    if (!teamSnap.exists) return Response.json({ error: "team not found" }, { status: 404 });
    const team = teamSnap.data() as {
      settingsPolicyId?: string;
      settingsAddress?: string;
      members?: { label: string; address: string; keyHash: string | null; role: string }[];
    };
    if (!team.settingsPolicyId || !team.settingsAddress) {
      return Response.json({ error: "team doc has no settings ref" }, { status: 400 });
    }

    const settingsUtxo = await findSettingsUtxo(provider(), {
      policyId: team.settingsPolicyId,
      tokenName: SETTINGS_TOKEN,
      address: team.settingsAddress,
    });
    if (!settingsUtxo) return Response.json({ error: "settings UTxO not found on chain" }, { status: 404 });
    const decoded = decodeTeamSettingsUtxo(settingsUtxo);
    if (decoded.pending) {
      return Response.json({ error: "apply not yet reflected on-chain (proposal still pending)" }, { status: 409 });
    }
    const liveMembers = decoded.config.members;
    if (!liveMembers.includes(callerKH) && callerKH !== ceremony.createdBy) {
      return Response.json({ error: "caller is neither a live member nor the ceremony creator" }, { status: 403 });
    }

    const existingByKH = new Map(
      (team.members ?? []).filter((m) => m.keyHash).map((m) => [m.keyHash as string, m]),
    );
    const proposedByKH = new Map(
      (ceremony.proposedMembers ?? []).map((m) => [m.keyHash, m]),
    );
    const members = liveMembers.map((kh) => {
      const proposed = proposedByKH.get(kh);
      const existing = existingByKH.get(kh);
      return {
        label: proposed?.label ?? existing?.label ?? `Member ${kh.slice(0, 8)}`,
        address: proposed?.address ?? existing?.address ?? "",
        keyHash: kh,
        role: proposed?.role ?? existing?.role ?? "approver",
      };
    });

    await db.doc(`teams/${teamId}`).update({
      members,
      memberKeyHashes: liveMembers,
      threshold: decoded.config.threshold,
      updatedAt: Date.now(),
    });

    // Propagate the new member list to in-flight subcollection docs so new
    // members can read/sign them and removed members lose access (HIGH-3).
    for (const sub of ["requests", "batches", "ceremonies", "invoices", "employees", "clients"]) {
      const docs = await db.collection(`teams/${teamId}/${sub}`).get();
      for (const d of docs.docs) {
        const cur = (d.data() as { memberKeyHashes?: unknown }).memberKeyHashes;
        if (JSON.stringify(cur) !== JSON.stringify(liveMembers)) {
          await d.ref.update({ memberKeyHashes: liveMembers });
        }
      }
    }

    // Future escrow locks must use the new claimant set (already-locked
    // datums are fixed at lock time and unaffected).
    const mirrors = await db.collection("publicInvoices").where("walletHash", "==", teamId).get();
    for (const m of mirrors.docs) {
      await m.ref.update({
        memberKeyHashes: liveMembers,
        "escrowParams.claimants": liveMembers,
        updatedAt: Date.now(),
      });
    }

    return Response.json({ config: decoded.config, members });
  } catch (e) {
    console.error("[team-membership-sync] failed", e);
    return Response.json({ error: "membership sync failed" }, { status: 500 });
  }
}
