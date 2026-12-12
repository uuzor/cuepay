# cuefinance — Build notes

**Money Finance for Cardano**: invoicing, approvals, batch payments and
(payroll included) for teams and businesses, with funds held in
policy-bound smart wallets. This document records what has actually been
built in this repository, how it is verified, and its known limitations.
The design rationale lives in
[`spec/request-finance-architecture.md`](spec/request-finance-architecture.md);
this file is the as-built record.

## 1. Architecture in one screen

```
cuefinance app layer (off-chain, this repo's TypeScript library)
  payment requests · approvals · payroll runs · invoices · CSV
        │  build unsigned txs (Mesh TxBuilder + parts), collect signatures
        ▼
Cardano chain
  Protocol Settings (pause flag) ──read by──► invoice_escrow (ours)
  Per team:
    Native M-of-N script (admin root, Phase 0)
    Team Settings UTxO {members, threshold} ──read by──► smart wallets
    Smart wallets (contracts-library, precompiled):
      Treasury · Operating · Payroll (delegated spenders per wallet)
    OUR validators (blueprint/plutus.json):
      approval_policy (delegated spender) · team_admin (admin authorizer)
```

Custody is **not** reimplemented: team funds live in the
contracts-library Smart Wallet (M-of-N floor from a per-team Settings
UTxO, wallet NFT identity, delegated withdraw-0 spender scripts for
limits/allowlists). cuefinance adds the governance root, the workflow
layer above settlement, and three Aiken validators where the library
cannot express a Money-Finance rule.

## 2. What was built, phase by phase

### Phase 0 — governance root: native M-of-N admin (no Aiken)

The reference wallet's `admin` is a single credential whose `Close` can
drain a wallet with no member signatures. Fix: **no key credential ever
occupies an admin/auth slot.**

- `off-chain/src/native-admin.ts` — native `atLeast(M, sig…)` script over
  member payment key hashes; canonical construction/validation, serialize +
  hash-verify on load, quorum asserts, config-mirror guard, signer guards +
  withdraw-0 parts, stake-credential registration part, and human-readable
  signing summaries (`summarizeAdminAction`).
- Registration is its **own guards-only tx** (a withdraw-0 sharing the
  registration tx is refused phase-1 — found on devnet).
- `off-chain/src/team-settings.ts` — per-team Settings instance (untyped
  variant) holding `WalletConfig` that must mirror the native admin exactly;
  launch/propose/apply/close builders (propose refuses non-mirroring
  rotations: membership change = migration, §5).
- `off-chain/src/settings.ts` — protocol Settings (pause flag) migrated from
  a founder key to a native admin; legacy key deployments are refused on load.
- `off-chain/src/team-wallet.ts` — smart-wallet mint/update/close wrappers
  wiring `authorizer: {manual: true}` + native withdraw-0 + signer guards.

### P1a — spend/batch/payroll wallets

- `team-wallet.ts`: deposit (the only way value enters a wallet), single and
  **batch Spend** (one tx, N payout outputs, continuation + state advance),
  NFT-safe remainder computation, fetched-UTxO datum-hash normalization.
- `team-policy.ts`: payroll spender recipe — weekly lovelace period cap
  (stateful datum), recipient allowlist, fee cap, optional asset allowlist —
  plus pure period-state advancement mirroring the on-chain transition.

### P1b — payment requests & approvals (app layer)

- `payment-requests.ts`: request lifecycle (`draft → submitted → approved →
  queued → executed | rejected | void`), approval policy by kind/tag/amount
  tiers, eligible-role + **maker–checker** enforcement, single-reject veto,
  idempotent batch selection (executed/queued lines never re-selected;
  duplicate payroll lines dedupe by run+employee), chunking, queued/executed
  marking with double-execution refusal, payroll-run creation, in-memory
  store + JSON serialization.

### P1c — invoices, CSV, migration ceremony

- `invoices.ts`: invoice lifecycle (`draft → sent → partially_paid → paid |
  void | credited`), SHA-256 document hash at issue, **settlement by observed
  deposit**: deposits carrying cuefinance metadata (`61234`,
  `{kind:"invoice-deposit", invoiceId, teamId, walletLabel}`) reconcile
  partial→full payments; unanchored deposits land in `unmatched`.
  Manual mark-paid is recorded as manual, never as a deposit match.
  Plain-payment-to-wallet-address guard (that bricks funds).
- CSV: dependency-free RFC4180 reader/writer; invoices and payroll lines
  round-trip; 200-row import cap.
- `migration.ts`: same-tx old-Spend + new-Deposit fund transfer for
  member rotation under the static native admin (no intermediary custody).

### Phase 2 core — our Aiken validators

Blueprint (`blueprint/plutus.json`, 8 entries) now contains only cuefinance
validators (the scaffold gift-card example was removed entirely):

| Validator | Purpose(s) | Rules |
|---|---|---|
| `approval_policy` (`validators/approval_policy.ak`) | `withdraw`, `publish` | Delegated spender. Per-asset net outflow (lovelace incl.) over NFT-bearing wallet UTxOs; tiers `{asset, bound, required[]}` — outflow **above** bound requires *every* required key to sign. Stateless (datum marker 0 via library reference helpers). Publish rejects malformed tiers. |
| `invoice_escrow` (`validators/invoice_escrow.ak`) | `spend` (`Claim`/`Refund`) | Pause-gated by protocol Settings. Datum: invoice hash, release address, asset+amount, claimant keys, payer, expiry (ms). Claim: upper validity ≤ expiry + claimant signs + full amount to release address. Refund: lower validity > expiry + pinned payer signs/receives (anonymous-payer variant documented). |
| `team_admin` (P2c, below) | `withdraw`, `publish` | See §2.1. |
| `settings_admin` (P2c completion, branch `feat/p2c-settings-admin`) | `withdraw`, `publish` | Plutus-governed Team Settings: propose/apply/close authorized by the live config threshold (Close at `close_threshold`); launch authorized by the declared genesis config in the creation datum. Removes genesis-native lock-in for new deployments. |

Off-chain: `approval-policy.ts` (parameterized script derivation, tier
validation mirrored locally), `invoice-escrow.ts` (datum encoding, lock
output, claim/refund parts incl. settings reference input + signer guards).

### 2.1 P2c — Plutus `team_admin` authorizer

`validators/team_admin.ak` + `off-chain/src/team-admin.ts`. A withdraw-0
script credential usable as a wallet `admin` that reads the **live**
`WalletConfig` from the Team Settings reference input on every action:

- **Live rotation**: members change via Settings propose→apply (still
  authorized by the genesis native quorum — Settings auths stay native in
  P2c) and the wallet floor + admin follow immediately; no redeploy.
- **Close ≢ Update**: tx classification (burn ⇒ Close at `close_threshold`;
  mint ⇒ Mint; continuation ⇒ UpdatePermissions, both at settings threshold).
- Binding avoids the hash cycle (wallet script hash embeds admin hash):
  parameterized by `(settingsPolicy, settingsTokenName, walletTokenName,
  closeThreshold)` with **unique per-wallet token names** derived from the
  wallet seed; classification finds the subject wallet by that asset name.

**P2c split:** P2c-a wallet authorizer = `team_admin` (above, on `main`);
P2c-b Settings authorizer = `settings_admin` (below, merged from
`feat/p2c-settings-admin`). **Branch completion — `settings_admin`:** a second authorizer
(`validators/settings_admin.ak`, parameterized only by `close_threshold`)
can govern the Team Settings instance itself: propose/apply/close are
authorized by the live config read from the spent settings input, and
launch by the genesis config declared in the creation datum. New
deployments can thus rotate members with no genesis-native involvement at
all. Existing native-governed instances are unchanged (their auths are
launch-time parameters). Full write-up — including the critical
fake-reference config-substitution exploit found and fixed on the branch
(96.54% extraction pre-fix → 0% post-fix): [`P2C.md`](P2C.md).

## 3. Repository map (as built)

```
on-chain/validators/   approval_policy.ak · invoice_escrow.ak · team_admin.ak
on-chain/lib/          protocol_settings.ak (pause reader) · helpers.ak (test mocks)
blueprint/plutus.json  CIP-57 output of `aiken build` (8 validators)
off-chain/src/
  native-admin.ts      Phase-0 native M-of-N admin (core, browser-safe)
  team-settings.ts     per-team Settings (WalletConfig mirror) + datum decode
  team-wallet.ts       smart-wallet mint/update/close/spend/batch/deposit wrappers
  team-policy.ts       payroll spender recipe + period-state arithmetic
  payment-requests.ts  P1b workflow: requests, approvals, batch selection, store
  invoices.ts          P1c invoices, settlement reconciliation, CSV
  invoice-escrow.ts    Phase-2 escrow builders
  approval-policy.ts   Phase-2 approval spender builder
  team-admin.ts        P2c plutus admin builders/deployments
  migration.ts         member-rotation transfer (same-tx Spend+Deposit)
  settings.ts          protocol Settings (pause) — native-admin owned
  contract.ts          blueprint bundling + SettingsRef utilities (trimmed)
  node.ts / cli.ts     env wiring; CLI = protocol settings commands only
  *.test.ts            unit suites · *.integration.test.ts devnet suites (gated)
devnet/                Yaci DevKit harness (unchanged scaffold)
spec/                  request-finance-architecture.md (design + delivery record)
```

## 4. Verification evidence

All of the following were run and green at the time of writing:

| Suite | Result |
|---|---|
| `aiken check` (on-chain unit tests) | **34 checks, 0 errors/warnings** |
| Off-chain unit tests (`npm test`, offline) | **46 passed** (7 files; devnet suites self-skip without `INDEXER_URL`) |
| Typecheck + library build (`tsc`) | clean |
| Devnet integration — P0 native admin (`native-admin.integration.test.ts`) | **8/8** (unregistered-credential refusal, registration, settings launch, mint, 1-sig Close refused, quorum update, propose→apply, quorum close) |
| Devnet — P1a payroll wallet (`team-payment.integration.test.ts`) | **5/5** (deposit funding, single spend, 1-sig refusal, weekly-cap breach refusal, 3-person batch) |
| Devnet — P1b requests (`payment-requests.integration.test.ts`) | **3/3** (maker→checker approvals, non-employee batch refused by allowlist, 5-employee batch + re-run no-op) |
| Devnet — P1c invoices (`invoices.integration.test.ts`) | **2/2** (partial→full settlement via observed metadata deposits read from indexer; unanchored deposit unmatched) |
| Devnet — P1c migration (`migration.integration.test.ts`) | **5/5** (new generation deployed, 90 ADA moved in one tx, new-quorum spend, removed member refused, old wallet+settings closed) |
| Devnet — Phase 2 approval (`approval-policy.integration.test.ts`) | **5/5** (below-tier, missing-checker refusal, all-checkers pass, native-token tier refuse/pass) |
| Devnet — Phase 2 escrow (`invoice-escrow.integration.test.ts`) | **3/3** (lock/claim/deposit, post-expiry refund, post-expiry claim refused) |
| Devnet — P2c team_admin (`team-admin.integration.test.ts`) | **6/6** (mint/update, live rotation, new-quorum spend/update, removed member refused, Close threshold-only refused then 3-of-3 close) |
| Devnet — P2c settings_admin (`settings-admin.integration.test.ts`, branch) | **6/6** (plutus-governed settings launch by declared genesis quorum, fake-reference substitution rejected, wallet mint/fund, self-rotation propose→apply with no native quorum, rotated-config spend, settings Close at close_threshold only) |

Clean-clone evidence: `just test` was run on a fresh clone of
`feat/p2c-settings-admin` (no caches/artifacts) and after fast-forward
merging it to `main`; both runs: **34 Aiken checks · 46 unit ·
89 devnet-run tests, exit 0**. Full clean-clone output logs are saved in
[`evidence/`](evidence/).

Build/run commands (verified path — npm/Aiken directly):

```bash
# on-chain
aiken check && aiken build && cp plutus.json ../blueprint/plutus.json
# off-chain (pre-hooks bundle the blueprint automatically)
npm install && npm run typecheck && npm test && npm run build
# devnet suites: start Yaci (`just -f devnet/Justfile dev` or
# `yaci-devkit up --enable-yaci-store`), then with INDEXER_URL +
# YACI_ADMIN_URL set, `npx vitest run src/<suite>.integration.test.ts`.
# Suites self-skip when no devnet is reachable.
```

## 5. Security review (2026-12-12)

Scope: cuefinance's three Aiken validators (`approval_policy`,
`invoice_escrow`, `team_admin`), the protocol-settings reader, and their
composition with the library wallet/settings/native-admin. Method:
adversarial read of validator + library predicate sources, attack-case
unit tests per finding, full devnet re-verification after fixes
(`just test`: 26 Aiken checks · 44 unit · 81 devnet-run tests, all green).

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 0 | **Critical — fixed (branch)** | `settings_admin` read the live `WalletConfig` from the **first reference input carrying a "settings"-named asset (any policy)**. An attacker minting a fake settings token (own policy) whose datum claimed `{members:[attacker], threshold:1}` could attach it as a reference input to a propose/apply rotation of the *genuine* instance, pass the quorum check as sole signer, rewrite the config to themselves, and drain the wallet. **Demonstrated live pre-fix: 96.54% of wallet lovelace extracted** (97,995,221 / 101,500,000) with only the attacker's signature. | Fixed: config is read **only** from the subject Settings UTxO itself (spent input, strict NFT match by derived subject policy; creation output at launch). Reference inputs are never trusted for config. Regression: Aiken `fake_reference_config_cannot_authorize_propose`, devnet `rejects fake-reference config substitution`. Post-fix exploit probe: blocked at propose, **0% extracted**. Lesson: any config lookup must be bound to the subject UTxO/policy, never to caller-supplied reference inputs matched by name. |
| 1 | **High — fixed** | `team_admin` classified actions by asset *name* netted across all minting policies: burning the real NFT (−1) while minting +1 of a same-name decoy token (attacker policy) netted to 0, reclassifying **Close as Update** and dodging `close_threshold` (drain at the ordinary threshold). | Fixed: subject wallet policy derived from the wallet input/output itself; mint quantity checked **per that policy**; multi-policy ambiguity fails closed. Tests: `close_cannot_be_masked_by_decoy_mint_netting`, `close_with_decoy_input_fails_closed`. |
| 2 | Low — fixed | `invoice_escrow` accepted degenerate payer-controlled datums (`amount ≤ 0` makes release checks vacuous). | Fixed: spends require `datum.amount > 0`. Test: `zero_amount_datum_fails`. |
| 3 | Low — fixed | Script-address payer could never refund (refund required a key signature a script can't produce) — funds locked forever post-expiry. | Fixed: script-payer refunds need no signature but must still release the full amount **to the payer script address**. Tests: `script_payer_refund_needs_no_signature`, `..._to_wrong_address_fails`. |
| 4 | Medium — addressed on branch for new deployments | Team Settings propose/apply auths remain the **genesis native quorum** even for plutus-admin wallets (P2c scope): removed genesis members retain Settings control until the Settings instance itself is migrated/rotated. | `settings_admin` (branch `feat/p2c-settings-admin`) governs new deployments live; pre-existing native-governed instances retain this residual until migrated. |
| 5 | Medium — accepted/documented | Native-admin ↔ Settings `WalletConfig` mirror invariant is builder-enforced only; a raw library propose could desync spend floor from admin quorum. | Operational discipline + plutus admin mitigates for its wallets. |
| 6 | Low — accepted | Escrow claimant can skim lock "pad" (lovelace above `amount` in the escrow UTxO) — release check is `>= amount` to the release address, residue is ungoverned. Trusted-member + exact-lock builders keep pad at min-UTxO. | Documented; lock exactly `amount` + minimum pad. |
| 7 | Low — accepted | `approval_policy` tiers are **per-transaction** (non-cumulative) and required signers need not be wallet members; external-payer fees aren't in tier outflow. | Pair with period-limit spenders; deployment-time policy review. |
| 8 | Info — verified clean | `approval_policy`: stateless datum guard, publish-time tier validation, NFT-authenticated wallet identification (one-shot NFT can't be forged), signatory checks use ledger-verified `extra_signatories`. `invoice_escrow`: pause read fails closed, claim/refund time branches are disjoint, single-spend replay protection by ledger. `team_admin`: quorums via library `members_signed` (dedupes, range-validates); settings NFT strict lookup; unrelated contexts fail. | No action. |

Residual risk is dominated by: unaudited pre-release library, devnet-only
verification (no preprod/mainnet run yet), and operational key custody
(genesis quorum, signer review discipline). No criticals remain open.

## 6. Limitations (known, deliberate or inherited)

**Library / platform**
- contracts-library is **pre-release (v0.x) and unaudited**; script hashes
  and behavior may change between releases. Pins: `@contracts-library/meshjs
  0.2.0` (exact), `contracts-library-aiken v0.1.0`, `@meshsdk/core 2.0.1`.
  The Aiken/npm pins are version-skewed (v0.1.0 vs 0.2.0); the relevant
  modules were diff-verified functionally identical at build time, but the
  pair should be bumped together per AGENTS.md.
- **Inline-script tx budget**: library builders attach spender/wallet
  scripts inline. Wallet script alone is 5.8 KB; total tx must stay ≤16 KB,
  which bounds spenders per wallet (payroll: period+allowlist+feeCap fits;
  +approval fits only by dropping some). Reference-script deployment is the
  known follow-up hardening and is not yet implemented.
- Library spending-limit scripts cap **lovelace only**; native-token amounts
  are governed only where `approval_policy` tiers or asset lists are
  configured. Script parameters are JS `number`s in builders — amounts must
  stay within safe-integer range.

**Governance / admin model**
- Native admin quorum is **static** (frozen in the script hash): rotating
  members under native admin requires the full migration ceremony (§2/§6 of
  the spec), never a Settings-only edit — builders enforce the mirror
  invariant, the chain does not.
- Even with P2c, **Team Settings propose/apply auths remain the genesis
  native quorum**. Rotating the genesis set itself still needs migration
  (new Settings instance). Removed genesis members retain Settings control
  until then — a documented residual.
- `team_admin` binds wallets by **unique asset name**, not script hash
  (hash cycle); builders derive names from seeds. Authorization is
  presence-based (`is_authorized` checks a withdraw-0 exists): signers must
  review the exact tx (builders emit one admin action per tx; summaries in
  `summarizeAdminAction`).
- **Protocol pause does not freeze smart wallets**: `pause_protocol` gates
  only cuefinance's own validators (escrow). Member spends and admin Close
  are unstoppable by pause; never market it as a freeze.
- Wallet `Close` by quorum can release funds anywhere — by design; quorum
  review of destinations is the control.
- Team Settings config is **trusted** by the wallet: whoever controls
  propose/apply controls the spend floor; a malformed config halts spending.

**Wallet mechanics**
- A wallet is a **single UTxO**: executions serialize per wallet, and any
  concurrent action invalidates pending txs and collected signatures
  (backend lock required; signing rounds must restart on rebuild).
- **Never plain-pay a wallet script address** (NFT-less UTxO = bricked
  funds). Deposits route through `Deposit`; open depositors accept junk
  deposits from anyone (accepted DoS surface downstream).
- Maker–checker for payments is **app-enforced in P1** (requests layer) and
  chain-enforced only where `approval_policy` tiers are configured;
  `approval_policy` tiers are static script parameters (change = admin
  UpdatePermissions swap) and check signatory presence, not signer intent.
- Batch payroll publishes all recipients in one tx (transparent-ledger
  linkability); no private-payments mixing.
- Escrow claim releases to a member **key address**, then a separate
  Deposit tx moves funds (not atomic). Escrow lock value beyond the exact
  amount is not governed on-chain (claimant could skim pad). Anonymous
  (unpinned-payer) refunds are first-come after expiry by design.
- Validity bounds must respect the **ledger horizon** (far-future `until`
  values are refused at submit, `TimeTranslationPastHorizon`); builders
  must set bounds near execution time.
- Fetched UTxOs from some indexers carry stale `dataHash` values; wrappers
  normalize by stripping it (`normalizeWalletUtxo`) — safe because the
  ledger reads the datum from the output itself.

**Product / integration gaps (not built)**
- No frontend/UI, no hosted backend/API/DB, no indexer service: this repo
  is the on-chain + off-chain **library**, CLI (protocol-settings commands
  only), and test suites. Team/payment/invoice operations are library calls
  exercised by integration tests, not CLI commands.
- No CIP-30 browser signing flow (signing is Mesh wallet-level in tests);
  multi-party signing rounds are modeled by `BuiltTx.sign({signers})`.
- Invoice settlement observes deposits via metadata; amount attribution in
  production needs an indexer computing wallet UTxO deltas per tx (tests do
  this inline). Metadata label `61234` is app-chosen; invoice ids in
  metadata must stay non-sensitive (no PII by design).
- Out of scope by design: fiat rails/bank accounts/off-ramp, cards, KYB/KYC,
  OCR capture, accounting integrations, email reminders, streaming pay
  (Phase 3: library vesting), DAO protocol governance (Phase 3).
- Devnet (Yaci) startup is flaky (store sync/faucet stalls); suites carry
  retry-based funding/probing. No preprod/mainnet verification yet — all
  chain evidence is Yaci devnet + local (Scalus) script evaluation, which
  previously diverged from node evaluation in one case (missing reference
  input surfaced only at build evaluation parity after fixes).
- Environment note: the sandbox `just` is 1.21.0 (< the generator's ≥1.37
  requirement); verified commands above use `npm`/`aiken` directly.
