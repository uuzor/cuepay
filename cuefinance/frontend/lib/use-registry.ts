// Shared registry loader for workspace pages: localStorage immediately,
// then Firestore merge (signed-in wallet's teams) when available.

"use client";

import { useEffect, useState } from "react";

import { loadEntries, saveEntries, type RegistryEntry } from "./deployments-store";
import { syncLocalEntries } from "./teams-store";

export function useRegistry(): RegistryEntry[] {
  const [entries, setEntries] = useState<RegistryEntry[]>(() => loadEntries());
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const merged = await syncLocalEntries(loadEntries());
        if (merged && !cancelled) {
          saveEntries(merged);
          setEntries(merged);
        }
      } catch {
        // Local registry remains the fallback.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return entries;
}
