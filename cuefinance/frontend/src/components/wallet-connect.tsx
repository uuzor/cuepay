"use client";

import { deserializeAddress } from "@meshsdk/core";
import { BrowserWallet } from "@meshsdk/wallet";
import { useEffect, useMemo, useRef, useState } from "react";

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
 * CIP-30 wallet connect with cuefinance's own (mockup-derived) styling —
 * no Mesh component colors/styles. Uses BrowserWallet from @meshsdk/wallet
 * (the same class @meshsdk/react wraps; the beta React package itself is
 * not buildable under Next 16 — broken nested libsodium packaging).
 * F0 scope: discover, connect, show address + payment key hash + network.
 * Disconnect clears local UI state (CIP-30 enablement persists wallet-side).
 * Session sign-in arrives with the backend (FRONTEND.md B4).
 */
export function WalletConnect() {
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  const [connected, setConnected] = useState<Connected | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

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
      return deserializeAddress(connected.address).pubKeyHash;
    } catch {
      return undefined;
    }
  }, [connected]);

  async function onConnect(w: WalletInfo) {
    setOpen(false);
    setError(null);
    setConnectingId(w.id);
    try {
      const bw = await BrowserWallet.enable(w.id);
      const address = await bw.getChangeAddress();
      const networkId = await bw.getNetworkId();
      setConnected({ name: w.name, address, networkId });
    } catch {
      setError("Connection failed — try again.");
    } finally {
      setConnectingId(null);
    }
  }

  if (connected) {
    return (
      <div className="flex items-center gap-3 rounded-full border border-cue-line bg-cue-card py-1.5 pr-2 pl-4 shadow-card">
        <span className="h-2 w-2 shrink-0 rounded-full bg-cue-up" aria-hidden />
        <div className="leading-tight">
          <p className="text-sm font-medium text-cue-ink">
            {connected.name}{" "}
            <span className="font-normal text-cue-muted">
              · {connected.networkId === 1 ? "Mainnet" : "Testnet"}
            </span>
          </p>
          <p className="font-mono text-[11px] text-cue-muted" title={connected.address}>
            {shortAddress(connected.address)} · key {short(keyHash)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setConnected(null)}
          className="rounded-full bg-cue-soft px-3 py-1.5 text-xs font-medium text-cue-text transition hover:bg-cue-line"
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
        className="rounded-full bg-cue-pill px-5 py-2.5 text-sm font-medium text-white transition hover:bg-cue-ink"
      >
        Connect wallet
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-72 rounded-[18px] border border-cue-line bg-cue-card p-2 shadow-card">
          {wallets.length === 0 ? (
            <div className="px-3 py-4 text-sm text-cue-muted">
              No Cardano wallet detected. Install{" "}
              <span className="text-cue-text">Nami, Eternl or Lace</span>, then refresh.
            </div>
          ) : (
            wallets.map((w) => (
              <button
                key={w.id}
                type="button"
                disabled={connectingId !== null}
                className="flex w-full items-center gap-3 rounded-[12px] px-3 py-2.5 text-left transition hover:bg-cue-soft disabled:opacity-60"
                onClick={() => void onConnect(w)}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={w.icon} alt="" className="h-6 w-6 rounded-full" />
                <span className="text-sm font-medium text-cue-ink">
                  {connectingId === w.id ? "Connecting…" : w.name}
                </span>
              </button>
            ))
          )}
          {error && <p className="px-3 pt-2 pb-1 text-xs text-cue-down">{error}</p>}
          <p className="px-3 pt-2 pb-1 text-[11px] text-cue-faint">
            Your wallet signs; cuefinance never holds keys.
          </p>
        </div>
      )}
    </div>
  );
}
