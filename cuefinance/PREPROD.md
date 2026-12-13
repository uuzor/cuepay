# Preprod deployment — for manual frontend testing

Browser CIP-30 wallets (Nami/Eternl/Lace) operate on Preview/Preprod/Mainnet,
so the frontend wizard + wallets page can only be manually tested end-to-end
against a deployed Preprod workspace. This runbook deploys one with the
tested builders (`off-chain/scripts/deploy-preprod.mts`) — the same sequences
the devnet suites prove.

## Prerequisites

1. **Provider key (read + submit).** A Blockfrost-compatible Preprod endpoint:
   - Demeter: `DEMETER_API_KEY` in `off-chain/.env.local` (script builds
     `https://<key>.cardano-preprod.blockfrost-m1.demeter.run/api/v0`), or
   - `BLOCKFROST_API_KEY` (script uses `https://cardano-preprod.blockfrost.io/api/v0`), or
   - `INDEXER_URL_OVERRIDE=https://…` Blockfrost-compatible base URL.
2. **Funded wallets (Preprod tADA).** Founder needs ≳50 ADA (stake deposits,
   min-UTxO outputs, fees, 100 ADA wallet deposit). Fund from the
   [Preprod faucet](https://docs.cardano.org/cardano-testnet/faucets/cardano-org/):
   enter each wallet address, claim. Member wallets need only a few ADA.
3. **Secrets file** `off-chain/.env.local` (gitignored — never commit):
   ```
   DEMETER_API_KEY=…
   FOUNDER_MNEMONIC="word word …"        # 24 words, funded above
   MEMBER2_MNEMONIC="…"
   MEMBER3_MNEMONIC="…"
   MEMBER2_LABEL=…  MEMBER3_LABEL=…      # optional display names
   TEAM_THRESHOLD=2                      # optional, default 2
   TEAM_NAME=Cuefinance Demo             # optional
   ```
   And in `cuefinance/.env`: `CARDANO_NETWORK=preprod` with `INDEXER_URL=` blank
   (the script refuses to run against a devnet seam).

## Deploy

```bash
cd cuefinance/off-chain
npx tsx scripts/deploy-preprod.mts --plan      # addresses + balances, submits nothing
npx tsx scripts/deploy-preprod.mts             # native governance (default)
npx tsx scripts/deploy-preprod.mts --plutus    # settings_admin + team_admin governance
npx tsx scripts/deploy-preprod.mts --protocol  # also launch protocol Settings (escrow pause)
```

Outputs: `preprod-deployment.json` (registry entry, public params only) and,
with `--protocol`, `preprod-protocol-settings.json`. Steps execute for real:
register credential → launch settings → mint payroll wallet → deposit 100 ADA.

## Manual frontend test

1. Frontend env (`.env.local` in `frontend/`, browser-visible values only —
   use a **separate read-only** provider key, never the deploy key):
   ```
   NEXT_PUBLIC_INDEXER_URL=https://<READONLY_KEY>.cardano-preprod.blockfrost-m1.demeter.run/api/v0
   NEXT_PUBLIC_CARDANO_NETWORK=preprod
   ```
2. `just -f frontend/Justfile dev` (or `pnpm dev`), open the app, connect a
   Preprod wallet (Nami/Eternl/Lace on Preprod network).
3. Import the deployment into the browser registry — in DevTools console:
   ```js
   localStorage.setItem("cuefinance-deployments-v1", JSON.stringify([<entry from preprod-deployment.json>]))
   ```
4. Open `/wallets`: live balance from Preprod, quorum from the real Settings
   UTxO, period state. Deposit 10 ADA via the dialog (signs in wallet) →
   balance increases by exactly 10 ADA after confirmation.
5. Wizard: re-running the wizard against Preprod creates a second workspace
   the same way (browser-build + sequential member signing).

## End-to-end demo (recorded run)

`off-chain/scripts/demo-preprod.mts` walks the six frontend steps
(F0 identity → F1 deployed-team verification → F2 request/approve/spend →
F3 payroll batch + re-run no-op → F4 invoice escrow lock/claim/deposit →
F5 plutus settings self-rotation + close-threshold refusal) against the
deployed Preprod workspace. It preflights the founder balance
(~29 ADA needed: demo amounts default bill 2 / payroll 2×1 / escrow 3 /
plutus deposit 2 ADA + stake/min-UTxO/fees) and exits with a
`TOPUP NEEDED` message when short. Amounts are tunable via
`DEMO_BILL_ADA`, `DEMO_PAYROLL_LINE_ADA`, `DEMO_ESCROW_ADA`,
`DEMO_PLUTUS_DEPOSIT_ADA`. Run:

```bash
CARDANO_NETWORK=preprod npx tsx scripts/demo-preprod.mts 2>&1 | tee ../evidence/demo-preprod.log
```

**Recorded run completed 2026-12-13** (`evidence/demo-preprod.log`): steps
1–5 via `demo-preprod.mts`; the step-6 tail via `resume-step6.mts` (mint
collateral/stale-seed fixes, founder top-up) and re-verified by
`verify-plutus-rotation.mts`. Final state: payroll wallet **12 ADA**,
plutus wallet **2.5 ADA** (open — Close impossible at rotated 1-of-1 vs
`close_threshold=3`), plutus settings founder-only **1-of-1** with
member2-only spend rejected at script evaluation, native settings
unchanged 2-of-2.

## Notes / limits

- Deployment transactions are irreversible (one-shot seeds); re-running the
  script with the same wallets creates *additional* instances (fresh seeds
  are picked per run) — it does not redeploy over the previous one.
- Registry import via localStorage is the pre-backend (B1) mechanism;
  member addresses in the entry are filled from the deploy wallets.
- Testnet funds have no value; never run this script with mainnet keys
  (`CARDANO_NETWORK` is asserted to be exactly `preprod`).
