"use client";

import { use, useEffect, useMemo, useState } from "react";

import { BatchPanel } from "@/components/batch-panel";
import { subscribeBatch, type BatchDoc } from "@/lib/batches-store";
import { subscribeRequests, type StoredRequest } from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

export default function BatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = use(params);
  const entries = useRegistry();
  const { team: selectedTeam } = useSelectedTeam(entries);
  const [teamId, setTeamId] = useState<string>("");
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [batch, setBatch] = useState<BatchDoc | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [requests, setRequests] = useState<StoredRequest[]>([]);

  useEffect(() => {
    setTeamId(new URLSearchParams(window.location.search).get("team") ?? "");
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  const effectiveTeamId = teamId || selectedTeam?.walletHash || "";
  const entry = useMemo(
    () => entries.find((e) => e.walletHash === effectiveTeamId) ?? null,
    [entries, effectiveTeamId],
  );

  useEffect(() => {
    if (!effectiveTeamId) return;
    return subscribeBatch(
      effectiveTeamId,
      batchId,
      (b) => {
        if (b && (b.id !== batchId || b.teamId !== effectiveTeamId)) {
          setBatch(null);
          return;
        }
        setBatch(b);
      },
      (msg) => setBatchError(msg),
    );
  }, [effectiveTeamId, batchId]);

  useEffect(() => {
    if (!effectiveTeamId || !keyHash) return;
    return subscribeRequests(effectiveTeamId, keyHash, setRequests);
  }, [effectiveTeamId, keyHash]);

  const requestsById = useMemo(
    () => new Map(requests.map((r) => [r.id, r])),
    [requests],
  );

  if (!effectiveTeamId) return <p className="text-sm text-[#737871]">Missing team context.</p>;
  if (!keyHash) return <p className="text-sm text-[#737871]">Connect your wallet and sign in to view this batch.</p>;
  if (batchError) return <p className="text-sm text-[#b3261e]">Batch could not be loaded: {batchError}</p>;
  if (!batch) return <p className="text-sm text-[#737871]">Loading batch…</p>;
  if (!entry) return <p className="text-sm text-[#737871]">Team entry not found in registry — connect the wallet that owns this batch.</p>;

  return <BatchPanel entry={entry} batch={batch} requestsById={requestsById} keyHash={keyHash} />;
}
