"use client";

import { deserializeAddress } from "@meshsdk/core";
import { BrowserWallet } from "@meshsdk/wallet";
import { signOut } from "firebase/auth";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { clientAuth, firebaseConfigured } from "@/lib/firebase";
import { establishWalletSession } from "@/lib/wallet-auth";

type WalletInfo = { id: string; name: string; icon: string };
type Connected = {
  name: string;
  address: string;
  keyHash?: string;
  networkId: number;
};

function short(hash: string | undefined): string {
  if (!hash) return "—";
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

function shortAddress(address: string): string {
  return address.length > 22 ? `${address.slice(0, 14)}…${address.slice(-6)}` : address;
}

/**
 * CIP-30 wallet connect in the extracted design tokens (forest/lime).
 * Uses BrowserWallet primitives from @meshsdk/wallet — no Mesh React
 * components or colors (see FRONTEND.md stack note).
 */
export function WalletConnect({ large = false }: { large?: boolean }) {
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  const [connected, setConnected] = useState<Connected | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const genRef = useRef(0);

  useEffect(() => {
    setWallets(BrowserWallet.getInstalledWallets());
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const keyHash = useMemo(() => {
    if (!connected) return undefined;
    try {
      const h = deserializeAddress(connected.address).pubKeyHash;
      return h && /^[0-9a-f]{56}$/i.test(h) ? h.toLowerCase() : undefined;
    } catch {
      return undefined;
    }
  }, [connected]);

  async function onConnect(w: WalletInfo) {
    const gen = ++genRef.current;
    setOpen(false);
    setError(null);
    setConnectingId(w.id);
    try {
      const bw = await BrowserWallet.enable(w.id);
      const address = await bw.getChangeAddress();
      const networkId = await bw.getNetworkId();
      setConnected({ name: w.name, address, networkId });
      // Best-effort wallet-auth session (challenge -> sign -> Firebase
      // custom token). Non-blocking: connect itself never depends on it,
      // and it is skipped entirely when Firebase is not configured.
      if (firebaseConfigured()) {
        let addrHash: string | null = null;
        try {
          const h = deserializeAddress(address).pubKeyHash;
          addrHash = h && /^[0-9a-f]{56}$/i.test(h) ? h.toLowerCase() : null;
        } catch {
          addrHash = null;
        }
        void establishWalletSession(bw)
          .then(async (s) => {
            if (genRef.current !== gen) {
              // Superseded generation: if its sign-in landed anyway, clear
              // only that stale session (never a newer wallet's session).
              if (firebaseConfigured() && clientAuth().currentUser?.uid === s.uid) {
                await signOut(clientAuth()).catch(() => {});
              }
              return;
            }
            if (addrHash && s.keyHash !== addrHash) {
              if (firebaseConfigured()) await signOut(clientAuth()).catch(() => {});
              throw new Error("session key hash does not match the connected wallet");
            }
            console.info(`[wallet-auth] signed in as ${s.keyHash.slice(0, 8)}…`);
          })
          .catch((e) => {
            if (genRef.current !== gen) return;
            console.warn(
              "[wallet-auth] session not established:",
              e instanceof Error ? e.message : e,
            );
            setError(
              `Wallet connected, but sign-in failed: ${e instanceof Error ? e.message : "unknown error"}`,
            );
          });
      }
    } catch {
      setError("Connection failed — try again.");
    } finally {
      setConnectingId(null);
    }
  }

  if (connected) {
    return (
      <div className="inline-flex items-center gap-3 rounded-full bg-[#171528] py-1.5 pr-1.5 pl-4 text-white">
        <span className="h-2 w-2 shrink-0 rounded-full bg-[#06d12b]" aria-hidden />
        <div className="leading-tight">
          <p className="text-sm font-medium">
            {connected.name}{" "}
            <span className="font-normal text-white/60">
              · {connected.networkId === 1 ? "Mainnet" : "Testnet"}
            </span>
          </p>
          <p className="font-mono text-xs text-white/70" title={connected.address}>
            {shortAddress(connected.address)} · key {short(keyHash)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            genRef.current++;
            setConnected(null);
            setError(null);
            if (firebaseConfigured()) {
              void signOut(clientAuth()).catch((e) =>
                setError(
                  `Sign-out failed: ${e instanceof Error ? e.message : "network error"}`,
                ),
              );
            }
          }}
          className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/20"
        >
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`rounded-full bg-[#171528] font-display font-medium text-white transition-colors hover:bg-[#262142] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171528] ${
          large ? "px-7 py-3.5 text-base" : "px-5 py-2.5 text-sm"
        }`}
      >
        Connect wallet
      </button>
      {!open && error && (
        <p className="mt-2 max-w-xs text-xs text-[#e5484d]">{error}</p>
      )}
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 rounded-2xl border border-[#e7e7e7] bg-white p-2 shadow-lg">
          <p className="px-3 pt-2 pb-1 text-xs font-medium text-[#59635d]">
            Choose a wallet
          </p>
          {wallets.length === 0 ? (
            <div className="px-3 py-4 text-sm text-[#59635d]">
              No Cardano wallet detected. Install{" "}
              <span className="text-[#171528]">Nami, Eternl or Lace</span>, then refresh.
            </div>
          ) : (
            wallets.map((w) => (
              <button
                key={w.id}
                type="button"
                disabled={connectingId !== null}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-[#f7f7f5] disabled:opacity-60"
                onClick={() => void onConnect(w)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={w.icon} alt="" className="h-9 w-9 rounded-lg" />
                <span className="flex-1">
                  <span className="block text-sm font-medium text-[#171528]">{w.name}</span>
                  <span className="block text-xs text-[#9b9b9b]">
                    {connectingId === w.id ? "Connecting…" : "CIP-30 wallet"}
                  </span>
                </span>
                <ChevronRight size={16} strokeWidth={1.5} className="shrink-0 text-[#59635d]" aria-hidden />
              </button>
            ))
          )}
          {error && <p className="px-3 pt-2 pb-1 text-xs text-[#dc2626]">{error}</p>}
          <p className="px-3 pt-2 pb-2 text-xs text-[#59635d]">
            Your wallet signs; cuefinance never holds keys.
          </p>
        </div>
      )}
    </div>
  );
}
