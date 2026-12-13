# cuefinance frontend — identification

> Status: **identification only — nothing built yet.** This document defines
> the frontend (product surfaces, screens, flows, stack) *before* building
> it, mapped onto the APIs that already exist in `off-chain/src/`. Design
> and security context: [`spec/request-finance-architecture.md`](spec/request-finance-architecture.md),
> [`Build.md`](Build.md), [`P2C.md`](P2C.md).

## 1. Purpose and principles

The frontend is where Money Finance becomes usable: a finance team should
be able to issue an invoice, approve a bill, run payroll, and collect
M-of-N signatures without ever seeing raw CBOR, datums, or UTxO refs.

Principles:

1. **Money movement is always explicit.** Every confirm screen shows
   action, subject, amounts *per asset*, destinations, and quorum
   (`summarizeAdminAction` text is rendered verbatim for admin actions).
2. **The wallet signs; the server never holds keys.** Browser wallets
   (CIP-30) sign; the backend only builds unsigned txs and collects
   partial signature witness sets.
3. **Chain state is the truth for money; the DB is the truth for workflow.**
   Balances, config, settlement come from chain/indexer; requests,
   approvals, documents live in the backend store and anchor on-chain by
   tx hash / metadata.
4. **Maker–checker is visible.** Requesters never see an enabled approve
   button on their own requests; approvers see only items assigned to them
   (need-to-know, like the reference product).

## 2. Recommended stack (decision)

| Layer | Choice | Why |
|---|---|---|
| App | **Next.js (App Router, TypeScript)** in new `frontend/` | One deployable containing UI + BFF API routes for MVP; SSR for public invoice pages; mature wallet-ecosystem support. Alternative considered: Vite SPA + separate API — more moving parts, split auth/session handling. |
| Styling/UI | Tailwind CSS + shadcn/ui-style primitives | Fast, consistent finance-ops density; ownable components. |
| Wallet | **Mesh `BrowserWallet` (CIP-30)** via `@meshsdk/wallet` (pinned 2.0.1, same as core) with cuefinance's own mockup-styled UI | Same library family as builders; `signTx(tx, /*partial*/true)` returns witness sets the coordinator assembles (`TxBuilder.fromCbor` + `addWitnesses`). `@meshsdk/react` was evaluated and rejected for now: its 2.0.0-beta.2 build is broken under Next 16 (nested `libsodium-sumo.mjs` not shipped; Turbopack module-not-found, webpack worker killed) — revisit when a stable Mesh React ships. No Mesh component colors/styles are used anywhere. |
| Chain reads (browser) | Read-only Mesh provider (Blockfrost-compatible) for balances/previews | Server indexer remains source of truth for workflow state. |
| Data fetching | TanStack Query | Cache/invalidation around indexer sync + signing-round polling. |
| Backend (BFF in same Next app initially) | Route handlers + **Postgres** (Drizzle schema) | Teams, members, requests, batches, signatures, invoices, audit — the persistence the current library lacks (in-memory store only today). |
| Indexer worker | Separate Node process (later split from BFF) | Watches wallet/settings/escrow UTxOs, deposit metadata, batch confirmations. |

Monorepo note: `frontend/` imports `cuefinance-off-chain` as a workspace
dependency so builders/types stay single-sourced with the tested library.

## 3. Users and roles → surface visibility

Roles mirror `payment-requests.ts` (`admin`, `finance-manager`,
`approver`, `accountant`, `employee`). Identity = **member wallet**
(payment key hash). Login: connect CIP-30 wallet → sign a server challenge
→ session bound to that keyhash; role resolved server-side from team
membership. No passwords, no custodial keys.

| Surface | Admin | Finance Mgr | Approver | Accountant | Employee |
|---|:-:|:-:|:-:|:-:|:-:|
| Dashboard / cash position | ✓ | ✓ | — | ✓ | — |
| Invoices (receivables) | ✓ | ✓ create | — | read/export | — |
| Bills & payment requests | ✓ | ✓ create/pay | ✓ approve/reject | read/export | submit own |
| Approvals inbox | ✓ | ✓ own steps | ✓ assigned only | — | — |
| Payroll | ✓ | ✓ run | — | read | own payslip |
| Clients / employees directories | ✓ | ✓ | — | read | — |
| Team settings / migration | ✓ | — | — | — | — |
| Signing ceremony | quorum members only (any role holding a member key) ||||

## 4. Sitemap

```
/                         landing (product + connect entry)
/sign-in                  wallet connect + challenge sign-in
/app/(authed)
  /dashboard              cash position, pending approvals, due invoices, recent batches
  /teams/[teamId]
    /wallets              sub-wallets (treasury/operating/payroll/custom), balances, policies
    /wallets/new          create-wallet wizard (members → quorum preview → register → settings → mint)
    /invoices             receivables list + CSV import/export
    /invoices/new         create invoice (client, assets, target wallet, due date)
    /invoices/[id]        detail: doc hash, settlement progress, escrow/deposit actions, timeline
    /clients              counterparty directory
    /bills                payables (= payment requests kind=bill)
    /requests             direct payments & expenses (+ create)
    /approvals            my approval inbox (batch-approve)
    /payroll              employees, salary templates, CSV import
    /payroll/runs/[runId] run review: lines, totals per asset, chunk preview
    /batches/[batchId]    batch detail: chunks, tx links, signing progress
    /signing/[roundId]    signing ceremony (shared component, §6.3)
    /audit                transition + tx audit log
    /settings             members/roles, quorum config, approval tiers, rotation wizard, danger zone
/i/[invoiceId]            public payer page (no login): amount, escrow-lock or deposit instructions
```

## 5. Screen inventory (key screens → library APIs)

| Screen | Primary actions | Library/API backing |
|---|---|---|
| Wallet connect | pick wallet, sign challenge, pick team context | CIP-30 via Mesh; member keyhash ↔ team membership (backend) |
| Dashboard | glanceables only | indexer-synced wallet balances (`fetchAddressUTxOs`), pending counts from store |
| Create team / wallet wizard | members + threshold → preview native script hash → register credential → launch Team Settings → mint wallet(s) | `createNativeAdmin`, `registerNativeAdminParts`, `launchTeamSettingsParts`, `mintTeamWalletParts` / `mintPlutusWalletParts` (each step = signing round) |
| Wallets list/detail | deposit (amount + optional invoice metadata / escrow claim proceeds), update permissions (swap spender instances), close (danger quorum display) | `depositTeamWalletParts`, `updateTeamWalletParts`/`updatePlutusWalletParts`, `close*Parts`, `summarizeAdminAction` |
| Invoices list/detail | create → issue (docHash), void/credit, mark-paid-manual (flagged), CSV in/out | `createInvoice`, `issueInvoice`, `invoicesToCsv`, `parseInvoicesCsv`, `reconcileDeposits` (indexer-driven), `invoiceDepositMetadata` |
| Payer page `/i/[id]` | pay via **escrow lock** (connect payer wallet, build+sign lock tx) or **deposit with metadata** | `invoiceEscrowLockOutput`, `depositTeamWalletParts` + metadata label 61234; guard `assertNotWalletScriptAddress` in UI copy |
| Bills/requests | create draft (counterparty, assets, tag, memo), submit, detail timeline with policy explanation (`requiredApprovals`) | `createPaymentRequest`, `submitRequest`, `recordDecision`, `isApproved`, `voidRequest` |
| Approvals inbox | approve/reject single + batch; shows maker (hidden own), required vs collected, tier rationale | `recordDecision` (server enforces maker–checker + role eligibility) |
| Payroll | employee CRUD + CSV import (≤200 rows), salary templates, run review (totals per asset, chunk plan ≤20/tx), execute | `createPayrollRunRequests`, `parsePayrollCsv`, `selectBatchItems`, `chunkBatchItems`, `batchTeamWalletParts` |
| Batch detail | per-chunk status, each chunk's signing round, explorer links, executed marking | `markQueued`/`markExecuted` (server, on indexer confirmation) |
| Signing ceremony | summary → connect → sign → collected checklist → assembled/submitted state; countdown to validity expiry; “rebuild” when wallet UTxO moved | Backend coordinator (§7): `TxBuilder.fromCbor`, `addWitnesses`, part builders per action type |
| Settings | members/roles, live config mirror check (native vs settings), approval-tier editor, rotation wizard (6-step migration checklist), pause status | `assertConfigMirrorsAdmin`, `migrationTransferParts`, `proposeTeamConfigParts` (native) / `proposePlutusSettingsParts` (plutus settings) |

## 6. Core flows

### 6.1 Request → approve → batch → sign → execute (the money path)
1. Maker creates request (draft) → submit.
2. Policy routes it: approvers see it in inbox (need-to-know filter);
   decisions recorded server-side (`recordDecision`); quorum met ⇒ `approved`.
3. Finance selects approved lines (single or batch; payroll run = prebuilt
   batch) → server builds chunk txs (`selectBatchItems` → `chunkBatchItems`
   → `batchTeamWalletParts` with period-state advance), marks `queued`.
4. Signing round per chunk (§6.3). On submission + indexer confirmation:
   `markExecuted(batchId, txHash)`. Re-running selection yields nothing —
   exactly-once by construction.

### 6.2 Invoice → settlement
- *Deposit path (default):* payer deposits via payer page or their own
  tooling with metadata `{invoiceId,…}` → indexer observation → server
  `reconcileDeposits` → partial/paid status, timeline updates.
- *Escrow path (terms-enforced):* payer locks amount at `invoice_escrow`
  from the payer page → member claims before expiry → member deposits
  proceeds into the team wallet (two explicit txs, both surfaced in UI).
  After expiry the payer refunds from the payer page/invoice detail.

### 6.3 Signing ceremony (shared component — the critical UX)
One screen for every quorum action (spends, batch chunks, admin actions,
settings rotation, escrow claim):
- **Summary first:** action type, subject, per-asset amounts, destinations,
  quorum (e.g. “2-of-3 native script”), required signers checklist.
  Admin actions render `summarizeAdminAction` verbatim.
- **Collect:** each required member connects wallet and signs the *same*
  unsigned CBOR (partial signing); witnesses stored server-side per round.
- **Assemble:** when quorum reached, coordinator assembles
  (`fromCbor` + `addWitnesses`), submits, and the round shows the tx hash.
- **Invalidation honesty:** validity expiry or a wallet-UTxO move voids the
  round — UI says “rebuild required” and restarts collection (signatures
  bind the exact tx body; this is chain reality, explained in-product).

### 6.4 Rotation
Native-governed teams: membership change launches the 6-step migration
wizard (§5 settings) — new quorum registration → new settings → new
wallets → same-tx fund transfer → close old generation.
Plutus-governed (`settings_admin`) teams: rotate in place via
propose→apply signed by the current quorum in the signing ceremony.

## 7. Backend/indexer gaps the frontend depends on (build next, in order)

| # | Service | Why / backing |
|---|---|---|
| B1 | **API + DB** (teams, members/keyhashes/roles, wallet deployments, counterparties, payment requests, approvals, batches/rounds, invoices, audit events) | Replaces `InMemoryPaymentRequestStore`; persists wizard/signing-round progress across reloads and members. |
| B2 | **Tx coordinator** | Builds unsigned txs server-side (provider via env seam), stores CBOR + required signers + expiry, collects witness sets, assembles/submits, per-wallet execution lock (single-UTxO wallet ⇒ serialize builds). |
| B3 | **Indexer worker** | Tracks settings/wallet/escrow UTxOs (`decodeTeamSettingsUtxo`, datum decoders), balances; extracts deposit observations (metadata label 61234 + wallet lovelace/asset deltas) → `reconcileDeposits`; detects batch txs → `markExecuted`; flags config-mirror drift. |
| B4 | **Auth** | Wallet challenge-response sessions bound to member keyhash; role resolution per team; invite flow maps email→keyhash out-of-band (member presents wallet, admin binds it). |

The off-chain library needs **no changes** for any of the above — these are
hosting/persistence layers around existing builders.

## 8. MVP slicing (build order after identification)

| Slice | Scope | Exit evidence |
|---|---|---|
| F0 | App shell, wallet connect/sign-in, team context, read-only dashboard (balances via provider) | Member connects CIP-30 wallet, sees devnet team wallets + balances |
| F1 | Teams/wallets: create wizard (native admin), wallet detail, deposit | Team + payroll wallet created & funded entirely in UI on devnet |
| F2 | Payment requests + approvals inbox + signing ceremony (single spend) | Request→2 approvals→sign→executed, maker-checker enforced in UI+API |
| F3 | Batch + payroll (CSV import, chunked signing rounds, re-run no-op in UI) | 5-employee payroll paid from UI; duplicate run blocked |
| F4 | Invoices + payer page (deposit settlement; escrow lock/claim/refund) | Invoice issued→paid via metadata deposit; escrow claim path in UI |
| F5 | Settings: tiers editor, rotation wizard (native migration + plutus in-place), audit view | Rotation rehearsed from UI on devnet |
| F1b (next) | **Wallets page** (see §12) | Wizard-created wallets listed with live chain balances/config; deposit executes for real from the page |

## 9. Design direction

- **Aesthetic:** financial-ops clarity — light workspace, deep-teal/emerald
  accent (cuefinance identity), tabular numerals for money, asset units
  always explicit (ADA vs token quantity, never bare numbers).
- **Density:** desktop-first tables for finance work; signing ceremony
  must work in mobile wallets (responsive single column).
- **Trust cues:** quorum badges (“2-of-3 signed”), destination-first
  confirmations, explorer links on every tx hash, “you are signing
  exactly this” copy from `summarizeAdminAction`.
- **States:** every money screen handles loading/empty/expired-round/
  rebuild-required/indexer-lag explicitly (chain sync delays are normal).

## 10. Open decisions (recommendations in-line)

1. **Next.js monolith vs SPA+API** — recommended: Next.js single app (API
   routes) for MVP; split indexer worker early, split API later if needed.
2. **DB** — Postgres via Drizzle (recommended over Prisma for SQL control
   with JSONB deployment records).
3. **Price display** — none in MVP (native amounts only; no price oracle
   dependency or misleading fiat conversions).
4. **Invoice PDF** — print-CSS view from invoice detail in MVP; server PDF
   later.
5. **Hosting** — frontend anywhere static/SSR; backend needs env-provided
   provider access (Blockfrost/Demeter key server-side, never in browser
   bundle) and the indexer worker co-located with DB.

## 11. Explicitly out of frontend scope (for now)

Marketing site beyond the landing route, mobile apps, email notifications
(approver pings are in-app inbox first), bank/fiat rails, card controls,
accounting integrations — all post-MVP or out of scope per `Build.md` §6.

## 12. Next page plan — Wallets (F1b), wiring against the smart contract

**Selection rationale.** The wizard now creates real wallets, but nothing
shows or manages them afterwards. Wallets is the right next page because it
is the only dashboard surface that is *fully wireable today with no
backend (B1–B4)*: deployments persist client-side, balances/config are
chain reads, and deposit needs a single payer signature. Overview depends
on wallet data anyway; Requests (F2) needs the signing-coordinator backend
to be meaningful version 1.

**Route & component split** (extracted `Wallets`/`WalletCard`/`WalletMini`
become presentational, fed by view models):

```
app/wallets/page.tsx                     route (list + selected detail)
components/wallets/wallet-list.tsx       cards grid (extracted WalletCard shape)
components/wallets/wallet-detail.tsx     balance, quorum, policy, deposit
components/wallets/deposit-dialog.tsx    reused by wizard Step 4 (extracted shared helper)
lib/deployments-store.ts                 localStorage registry (wizard writes, page reads)
lib/onchain-reads.ts                     provider reads + datum decoders + view-model mapping
```

**Data wiring (no backend):**

1. **Registry:** wizard Step 3 completion appends
   `{id, workspaceName, governance, template, settingsDeployment|plutusSettingsDeployment,
   walletDeployment|plutusWalletDeployment, settingsPolicyId, walletAddress}`
   to `localStorage["cuefinance-deployments-v1"]` (same JSON shape B1 will
   persist server-side later). Empty registry → empty state with
   “Create a wallet” CTA to `/wizard`.
2. **Chain reads** (client provider via `createChainProvider()` in
   `lib/wizard-execute.ts`, refreshed on mount + every 15s + after deposit):
   wallet UTxO by NFT unit (`fetchAddressUTxOs` + NFT filter) → lovelace +
   asset balances; Settings UTxO (`findSettingsUtxo`) →
   `decodeTeamSettingsUtxo` → live quorum (members short-hashes, threshold);
   wallet datum decode (`deserializeDatum` on `plutusData`) → spenders list;
   period state (`spendingPeriodState` entry) → spent-this-period vs cap.
3. **View model** `WalletView {id,name,template,address,governance,quorum,
   balances,policy:{spenders:[{kind,label,state?}]},period?}` — pure mapping
   function (unit-tested, see Verification).

**Actions wired in this slice:**

- **Deposit (real):** shared helper extracted from wizard Step 4 —
  payer `BrowserWallet` select → build (`depositTeamWalletParts` native /
  `walletDepositParts` plutus, datum = **decoded current on-chain datum** so
  advanced period state is preserved byte-for-byte) → sign → submit →
  `waitForTxOnChain` → refresh. No quorum needed (open depositors).
- **Copy address, view on explorer-less devnet note** (tx hashes link to
  `NEXT_PUBLIC_INDEXER_URL` txs endpoint when configured).
- **Deferred (next slices):** UpdatePermissions (swap spender instances) and
  Close — both need the signing ceremony with settings reference input;
  hooks (`lib/wizard-execute` patterns) already exist, UI lands with F2
  ceremony reuse. Page shows them as disabled “Phase 2” actions with the
  quorum they would require, never as fake buttons.

**States:** loading skeletons · no-deployments empty state · provider
unreachable banner (env hint) · wallet-not-found (devnet reset) ·
indexer-lag refresh-after-deposit.

**Verification plan:** (1) vitest unit tests for view-model mapping +
datum decoding fixtures (frontend gets a minimal vitest setup);
(2) `just -f frontend/Justfile build` + route smokes;
(3) manual devnet browser pass: create workspace via wizard → wallets page
shows live balance/config → deposit 10 ADA from page → balance +10 ADA.
Browser-extension signing remains manual-only in this sandbox (builders
identical to proven devnet suites).
