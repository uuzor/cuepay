// Selected-team context for workspace pages: the registry entry (merged
// local + Firestore) whose walletHash is chosen in the shell switcher.
// Selection persists in localStorage; default is the first entry.

"use client";

import { useCallback, useState } from "react";

import type { RegistryEntry } from "./deployments-store";

const KEY = "cuefinance-selected-team-v1";

export function useSelectedTeam(
  entries: RegistryEntry[],
): { team: RegistryEntry | null; selectTeam: (walletHash: string) => void } {
  const [selected, setSelected] = useState<string | null>(() => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  });
  const team = entries.find((e) => e.walletHash === selected) ?? entries[0] ?? null;
  const selectTeam = useCallback((walletHash: string) => {
    setSelected(walletHash);
    try {
      localStorage.setItem(KEY, walletHash);
    } catch {
      // storage unavailable — selection is session-local
    }
  }, []);
  return { team, selectTeam };
}
