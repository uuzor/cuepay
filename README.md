# cuefinance

Money Finance for Cardano — invoicing, approvals, batch payments and payroll for teams and businesses, on policy-bound smart wallets.

Team funds live in contracts-library **smart wallets** (M-of-N custody) governed by a **native M-of-N admin script** — no single key can drain a team wallet. Above custody, cuefinance adds the Money Finance workflow: payment requests with maker–checker approvals, batch payments and payroll runs, invoices settled by observed deposits or on-chain escrow, amount-tiered approval policies, and a member-rotation migration ceremony.

> **Status:** Phases P0–P1c and Phase 2 (incl. P2c) implemented and verified on Yaci devnet. What is built, how it is verified, and known limitations: [`Build.md`](Build.md). Full architecture/design record: [`spec/request-finance-architecture.md`](spec/request-finance-architecture.md). Frontend identification (pre-build): [`FRONTEND.md`](FRONTEND.md). Preprod deployment for manual frontend testing: [`PREPROD.md`](cuefinance/PREPROD.md).https://github.com/uuzor/cuepay/blob/main/cuefinance/evidence/demo-preprod.log

## Features

- **Team wallets** — treasury / operating / payroll sub-wallets (virtual accounts) under one team quorum, each with delegated spender policies (weekly period caps, recipient allowlists, fee caps, asset lists).
- **No single-key admin** — wallet admin is a Cardano native M-of-N script (Phase 0), or the Phase-2c Plutus `team_admin` authorizer that reads the live team config (live member rotation, stricter Close quorum).
- **Payment requests & approvals** — bills/direct/expense/payroll lines with role-based, amount-tiered approval policy, maker ≠ checker, and idempotent batch selection (a line can never pay twice).
- **Batch payments & payroll** — many payouts in one wallet Spend transaction (chunked for large runs), exactly-once per line, payslips anchored to batch tx hashes.
- **Invoicing** — invoices settle by observed wallet deposits carrying metadata (partial → full), or via **on-chain escrow** (`invoice_escrow`: claim by a member before expiry, refund to the payer after).
- **On-chain approval tiers** — `approval_policy` spender: spends above a lovelace *or native-token* bound require specific checker signatures, enforced at script level.
- **CSV import/export** — invoices and payroll lines (200-row cap, matching the reference product).
- **Migration ceremony** — rotate members/threshold by deploying a new quorum generation and moving funds old→new in a single transaction.

## How it fits together

```
cuefinance app layer (off-chain TS library)
  payment requests · approvals · payroll runs · invoices · CSV
        │  build unsigned txs, collect M-of-N signatures
        ▼
Cardano: team smart wallets (contracts-library, precompiled)
  + cuefinance validators: approval_policy · invoice_escrow · team_admin
  + protocol Settings pause flag (gates escrow only — see Build.md)
```

| Piece | Where |
|---|---|
| Smart wallet custody, M-of-N floor, delegated limit scripts | contracts-library (`@contracts-library/meshjs`, precompiled — not in our blueprint) |
| Native M-of-N admin, team settings, wallet/payment/invoice builders | `off-chain/src/{native-admin,team-settings,team-wallet,team-policy,payment-requests,invoices,migration}.ts` |
| `approval_policy` (tiered maker–checker spender) | `on-chain/validators/approval_policy.ak` + `off-chain/src/approval-policy.ts` |
| `invoice_escrow` (claim/refund terms) | `on-chain/validators/invoice_escrow.ak` + `off-chain/src/invoice-escrow.ts` |
| `team_admin` (live-config admin, stricter Close) | `on-chain/validators/team_admin.ak` + `off-chain/src/team-admin.ts` |

## Quick start

Requires Aiken, Node ≥ 22, and (for the `just` shortcuts) `just` ≥ 1.37.

```bash
#    on-chain (produces blueprint/plutus.json)
(cd on-chain && aiken check && aiken build && cp plutus.json ../blueprint/plutus.json)

#    off-chain (pre-hooks bundle the blueprint automatically)
(cd off-chain && npm install && npm run typecheck && npm test && npm run build)

#    or everything via just (from this directory)
just build
just test
```

Core demo — the six frontend steps (F0–F5) as one scripted end-to-end
scenario on devnet (identity → team/wallet → request approvals → payroll
batch → invoice escrow → plutus rotation/close):

```bash
INDEXER_URL=http://localhost:8080/api/v1/ YACI_ADMIN_URL=http://localhost:10000 \
  npx tsx scripts/demo.mts   # from off-chain/; last run: evidence/demo-devnet.log
```

Devnet integration suites self-skip without a devnet. With one running
(`just -f devnet/Justfile dev`, or `yaci-devkit up --enable-yaci-store`):

```bash
INDEXER_URL=http://localhost:8080/api/v1/ YACI_ADMIN_URL=http://localhost:10000 \
  npx vitest run --root off-chain   # 37 devnet tests across 8 suites
```

Protocol Settings (the escrow pause flag) via the off-chain CLI:

```bash
just -f off-chain/Justfile settings-init   # register native admin + launch (unpaused)
just -f off-chain/Justfile pause           # escrow claims/refunds now fail
just -f off-chain/Justfile unpause
```

## Security model (short version)

- No key ever holds wallet admin authority: admin actions need a native-script quorum withdraw-0 + member signatures, or the Plutus `team_admin` reading the live config.
- Spends need the team M-of-N floor **and** every delegated spender (period caps, allowlists, approval tiers) — enforced on-chain.
- The protocol pause flag gates only cuefinance's escrow validator; it does not freeze wallet spends. See [`Build.md`](Build.md) §5–6 for the security review and full limitation list (static native quorum ⇒ migration for rotation, inline-script tx-size budget, lovelace-only library caps, single-UTxO wallet serialization, no UI/hosted backend yet).

## Security finding (fixed): fake-reference config substitution

Adversarial review of the P2c `settings_admin` authorizer found a critical
flaw: it read the live `WalletConfig` from the first reference input
carrying a `"settings"`-named asset (**any** policy). An attacker could
mint a fake settings token whose datum claimed `{members:[attacker],
threshold:1}`, attach it as a reference input to a rotation
propose/apply on the genuine instance, and pass the quorum check alone.

- **Before fix (demonstrated live on devnet): 96.54% of wallet funds
  extracted** (97,995,221 / 101,500,000 lovelace) with only the attacker's
  signature.
- **After fix: 0%** — the identical exploit is blocked at propose; the
  authorizer now reads config only from the subject Settings UTxO itself
  (spent input / creation output, strict NFT match by derived subject
  policy). Reference inputs are never trusted for config.
- Regression tests: Aiken `fake_reference_config_cannot_authorize_propose`;
  devnet `rejects fake-reference config substitution (regression: 96.5%
  extraction pre-fix)` in `off-chain/src/settings-admin.integration.test.ts`.
  Full write-up: [`P2C.md`](P2C.md).

## Verification

- Aiken: **34 checks** (`aiken check`, 0 errors/warnings)
- Off-chain unit: **46 tests** (`npm test`)
- Devnet (Yaci): **43 integration tests** across P0/P1a/P1b/P1c/Phase-2/P2c suites (89 tests in the full `just test` devnet run; clean-clone evidence in [`evidence/`](evidence/))

## Network & devnet

Generated for **preview** (`CARDANO_NETWORK=preview` in [`.env`](.env); edit that one line for `preprod`/`mainnet` — public networks also need `DEMETER_API_KEY`). A local devnet (`just -f devnet/Justfile dev`) writes `INDEXER_URL`/`YACI_ADMIN_URL` into `.env` automatically; blank means “public fallback”. `just test-integration` spins up an ephemeral devnet, smoke-tests it, and tears it down.

## Layout

```
cuefinance/
├── Build.md                    # as-built record: inventory + limitations
├── spec/                       # architecture/design record (source of intent)
├── on-chain/                   # Aiken validators (approval_policy, invoice_escrow, team_admin)
├── off-chain/                  # MeshJS builders + workflow library (TypeScript)
├── devnet/                     # Yaci DevKit local chain
├── blueprint/                  # CIP-57 blueprint (aiken build output)
├── AGENTS.md / CLAUDE.md       # agent guidance
└── Justfile                    # task orchestration (build/test/clean)
```

The contracts-library is pre-release and not audited: pin versions and expect v0.x changes. Generated by [cardano-init](https://github.com/input-output-hk/cardano-init).
