# cuefinance frontend (F0)

Next.js landing page + CIP-30 wallet connect for cuefinance — Money Finance
for Cardano. Identification/scope: [`../FRONTEND.md`](../FRONTEND.md).
Design tokens come from the root HTML mockups (Inter; ink `#161616`; sage
gradient page `#e6ebe2`; pill `#2b2b2b`; 22px cards) — see
`src/app/globals.css`.

Wallet connection uses `BrowserWallet` from `@meshsdk/wallet` (2.0.1, same
pin as `off-chain/`) behind cuefinance's own mockup-styled UI — no Mesh
React components or colors. (`@meshsdk/react` 2.0.0-beta.2 was evaluated
and rejected: broken nested libsodium packaging under Next 16.) Connected
state shows wallet name, truncated address, payment key hash and network.
No backend/session yet (F1+ slices per FRONTEND.md §8).

## Run

```bash
just build   # production build (standalone component contract)
just dev     # local dev server on http://localhost:3000
just test    # smoke: production build must succeed
just clean
```
