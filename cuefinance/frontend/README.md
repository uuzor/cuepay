# cuefinance frontend

Next.js app for cuefinance — Money Finance for Cardano. Based on the
extracted `cuefinance-money-finance-app` prototype (single-file
`components/cuefinance-app.tsx`), now separated into routes:

| Route | What |
|---|---|
| `/` | Landing page (hero, features, how-it-works, security, demo steps, wallet connect) |
| `/app` | Workspace app (extracted `CuefinanceApp`: overview, wallets, requests, approvals, invoices, payroll, team, settings — mock data, wiring pending) |
| `/wizard` | Wallet wizard step 1 — workspace + members & quorum |
| `/wizard/governance` | Step 2 — governance (native/plutus) + wallet template |
| `/wizard/review` | Step 3 — review & sign (chain steps checklist) |
| `/wizard/fund` | Step 4 — fund + done |

Wizard pages share a focused centered layout (`components/wizard/wizard-shell.tsx`:
artwork panel left, form right) with state in `wizard-context.tsx`
(sessionStorage-persisted). Wallet connect (`components/wallet-connect.tsx`)
uses `BrowserWallet` from `@meshsdk/wallet` (2.0.1) with fully custom UI —
no Mesh React components/colors (beta package unbuildable under Next 16;
see `../FRONTEND.md`). Signing rounds/backend arrive with slices B1–B4.

## Run

```bash
just build   # pnpm install (frozen) + next build
just dev     # dev server
just test    # smoke: production build must succeed
just clean
```

Design tokens: `app/globals.css` (forest `#163300`, lime `#9fe870`, fog
`#e8ebe6`, Inter + Geist Mono). Contract/library context: `../FRONTEND.md`,
`../Build.md`, `../P2C.md`.
