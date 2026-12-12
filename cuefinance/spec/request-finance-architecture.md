# cuefinance — Money Finance for Cardano: architectural plan

> Status: **P0–P1c and Phase 2 core implemented and verified on devnet**
> (native M-of-N admin; team settings/wallets; payroll spend + batch;
> payment-request approvals; invoices settled by observed metadata
> deposits; CSV import/export; member-rotation migration; plus the
> Phase-2 Aiken validators `approval_policy` — amount-tiered
> maker–checker incl. native tokens — and `invoice_escrow` with
> claim/refund terms), P2c-a Plutus `team_admin` wallet authorizer (live
> rotation, Close-stricter-than-Update), and P2c-b Plutus `settings_admin`
> for self-governing Team Settings (see `P2C.md` for the branch history,
> the critical fake-reference config-substitution finding, and its fix).
> cuefinance is Money Finance for Cardano: invoicing, approvals, batch
> payments and payroll for teams and businesses, with funds held in
> policy-bound smart wallets. The reference product for the workflow is
> Request Finance; the custody and policy layer is the Cardano
> contracts-library Smart Wallet.

## 0. Recommendation in one paragraph

cuefinance is **not** a new custody contract. Team funds live in the
contracts-library **Smart Wallet** (precompiled, ships in
`@contracts-library/meshjs`): a wallet NFT, a per-team Settings UTxO
holding `{members, threshold}`, and delegated withdraw-0 spender scripts
for spending limits. We compose that into *sub-wallets* (treasury /
operating / payroll) per team. The wallet's `admin` credential — which in
the reference wallet can `Close` and drain a wallet with no member
signatures — is **always a Cardano native M-of-N script** (§2, Phase 0):
no key ever holds admin, on any wallet, so no single credential can drain
a team. Invoices, bills, payment requests, payroll runs and clients are a
workflow layer above custody: they become on-chain only at **settlement**
— a wallet `Spend` that pays one recipient, or a batch of them in one
transaction. New Aiken validators come only where the library cannot
express a Money-Finance rule (Phase 2: amount-tiered approval policy
including native tokens, invoice escrow). Everything else — documents,
directories, CSV import, reminders, exports — is off-chain, exactly as in
the reference product.

## 1. What Money Finance for Cardano must do (feature inventory)

Researched from the reference incumbent (Request Finance,
request.finance / help.request.finance). The transferable core is a
*workflow*, not a bank account:

| Feature | What it is | Cardano equivalent |
|---|---|---|
| Invoicing (receivables, "Get Paid") | Create/send invoices, clients directory, reminders, void/credit note, mark paid/unpaid, CSV/PDF export | Off-chain documents + on-chain settlement (wallet deposit / Phase-2 invoice escrow). Reconciliation by tx hash + metadata |
| Bills / accounts payable | Import bills (email/OCR/CSV), assign, approve/reject, pay, block issuer | Off-chain bill record = a *payment request*; approval workflow; settlement via wallet Spend |
| Direct payments | Pay without an invoice | Same payment-request flow, no bill attached |
| Batch payments | Select many payables, review in one screen, pay in one operation | **One wallet Spend transaction with N payout outputs** (chunked, §7) |
| Payroll | Employee directory + CSV import (≤200 rows), recurring salary/bonus/deductions, "pay now or save for later", payslips | Off-chain payroll templates; each run is a batch payment request. Streaming pay later via library *vesting* |
| Approval policies | Per payment type; single/multi-step; conditional on **amount** and **tag** (department); batch approval; need-to-know visibility | App-layer routing (P1); on-chain amount-tiered spender (P2 — library limits are lovelace-only) |
| Roles | Admin, Finance Manager, Accountant, Approver, Employee (fine-grained permission matrix) | App RBAC + on-chain credentials in §3 |
| Teams / entities / virtual accounts | Multiple entities, per-entity budgets and approvals, up to 15 virtual accounts | Team = 1 config Settings instance + 1..N smart wallets ("virtual accounts") |
| Business account, IBAN/SWIFT, off-ramp, cards, accounting integrations, OCR capture | Custodial fiat rails and integrations | **Out of scope** (§10). cuefinance is crypto-native: ADA + Cardano native tokens only |
| Private payments | Custodial mixing so recipients can't see each other or the payer | **Anti-feature on a transparent ledger**: one batch tx links all recipients. Explicit non-goal unless split into per-recipient txs (§7) |

## 2. The admin-drain bug and its fix: native M-of-N admin (Phase 0, no Aiken)

### The bug

In the reference smart wallet, `admin` is a single `Credential` parameter.
`Close` (burn NFT, release all funds anywhere, no member signatures, no
spender approval) and `UpdatePermissions` authorize against it alone.
With a key admin — the scaffold's current posture — one leaked or rogue
key drains **every** wallet that key administers. This is treated as a
bug to fix before any wallet is created for a user, not an accepted
interim risk. **Invariant: no cuefinance wallet, Team Settings instance,
or protocol Settings instance we operate may have a key credential in any
admin/auth slot.**

### The fix: admin = Cardano native M-of-N script

A native (simple) script `{type:"atLeast", required:M, scripts:[{type:"sig",keyHash}, …]}`
over the members' payment key hashes. Its hash is the `Script` credential
used as:

- wallet `admin` parameter (Mint / UpdatePermissions / Close), and
- Team Settings `proposeAuth` + `applyAuth`, and
- protocol Settings auths (founder multisig instead of founder key — same
  trick; pause authority then also needs its quorum).

**Why the library allows it (verified, no Aiken required):**

- On-chain, `authorization.is_authorized(Script(hash), …)` only checks
  that a withdrawal for that credential is present in the tx
  (`contracts_library/authorization.ak`). The consuming validator is
  script-type agnostic.
- The ledger evaluates native scripts for the Rewarding purpose: Mesh
  models this explicitly (`withdrawal.native(...)` in
  `@meshsdk/transaction` 2.0.1, `SimpleScriptWithdrawal` type), and
  `certificate.stakeRegistration` accepts a `{native: …}` witness.
- The contracts-library builders accept `authorizer: { manual: true }`
  on wallet mint/update/close and Settings launch/propose/apply parts:
  the library wires nothing and cuefinance adds its own
  `withdrawal.native({ script, amount: 0n })` part plus
  `guard.pubKey` for each member signer. (For key credentials the parts
  add the signer for you; for manual script authorization that is our
  builder's job — a footgun to cover with tests.)

**Lifecycle:**

1. Build native script from member key hashes + threshold ⇒ hash `H`.
2. Register stake credential `Script(H)` once per team
   (`stakeRegistration` with native witness; deposit sunk, never
   deregister — it must stay registered for every withdraw-0).
3. Team Settings instance: `proposeAuth = applyAuth = Script(H)`,
   `current = WalletConfig{members, threshold}` *identical* to the
   native script's set and count.
4. Every sub-wallet: `admin = Script(H)`, `settingsPolicy` = that
   Settings instance. Same `H` everywhere — but now `H` is a quorum
   script, not a key: compromising any one member key (or the backend,
   or a coordinator) cannot Close, reconfigure, or re-member a wallet.
5. Every admin-action tx carries the withdraw-0, the M member
   signatures, and (for Close) M-of-N approval of the exact tx by signers
   (§6 signing discipline).

**Honest limitations of the native fix (design around them):**

- **Static quorum.** The native script's member set is frozen in its
  hash; the wallet `admin` and Settings auths are compile-time params.
  A departed/compromised member stays in the admin quorum until the
  wallet migrates. Therefore: **membership never rotates via Settings
  alone.** Any change to members/threshold is a migration ceremony:
  new native script → register credential → new Team Settings → new
  wallet(s) → move funds (old-quorum Spend funding new-wallet Deposit)
  → Close old wallet(s) + old Settings under old quorum. Invariant:
  Settings `WalletConfig` always mirrors the native script exactly;
  a Settings-only rotation is a protocol violation, blocked in the
  backend and detectable by indexers (config ≠ native set).
- **No per-action differentiation.** The same script authorizes Mint,
  UpdatePermissions and Close at the same threshold; a native script
  cannot inspect the tx to demand more for Close, nor attach a timelock
  to Close alone. Members approving a Close must see the destination in
  their wallet UI (§6). A Plutus authorizer that reads a live config
  datum (Phase 2, optional) would add Close≠Update thresholds and
  rotation-without-migration; it is an enhancement, not a prerequisite
  for safety.
- **Presence-based authorization.** One withdraw-0 of `H` in a tx
  satisfies every `is_authorized(H)` check in that tx. With a native
  script the ledger still requires the M signatures, so the quorum is
  real — but a single signing round must never be reused to bundle an
  unreviewed second admin action. Builders emit one admin action per tx.

**Phase-0 exit tests (devnet, before any P1 wallet exists):** register
native credential; 1-of-N signature Close/Update rejected by ledger;
M-of-N Close/Update accepted; withdraw-0 against unregistered credential
rejected phase-1; Settings propose→apply under same native quorum;
key-admin wallet creation is impossible through cuefinance builders
(assert in code + test).

## 3. Verified primitives: contracts-library @ `0.2.0`

Verified by unpacking the pinned `@contracts-library/meshjs@0.2.0`
tarball and the upstream repo at `v0.2.0`, plus the pinned
`contracts-library-aiken v0.1.0` sources (functional diff v0.1.0→v0.2.0 in
`smart_wallet/`, `settings/`, `authorization.ak` is nil — only doc
cautions added; still bump the pair together per AGENTS.md). Builders
exported from the package root — precompiled, **not** in our
`blueprint/plutus.json`, and we do not rebuild them:

- **Smart wallet**: `walletMintParts`, `walletDepositParts`,
  `walletSpendParts`, `walletUpdatePermissionsParts`, `walletCloseParts`
  — each admin action takes `authorizer?: ScriptAuthorizer`.
- **M-of-N floor**: `WalletConfig { members, threshold }` read at spend
  time from the per-team Settings UTxO. Pure predicate available as
  `members_signed(members, threshold, signatories)` in Aiken checks.
- **Delegated spender scripts** (withdraw-0, pinned per wallet, state in
  wallet datum): `lovelaceSpendingLimitScript`,
  `lovelaceSpendingPeriodLimitScript`, `spendingWindowScript`,
  `feeCapScript`, full/payment-staking/asset allow+deny lists (spend and
  deposit sides), `recipientDatumCheckScript`.
- **Pluggable authorization**: `authorizationParts` +
  `ScriptAuthorizer { manual?: boolean }` escape hatch (used by §2).
- **Settings**: `launchParts`/`proposeParts`/`applyParts`/`closeParts`,
  all authorizer-aware. Two instance kinds (§4).

Other library limits that shape the design:

1. **Members are VKHs only**, one flat M-of-N set — no on-chain roles or
   per-member limits. Roles live in app RBAC (P1) and the Phase-2
   `approval_policy` spender.
2. **Limits cap lovelace only** — native tokens move uncapped by period
   scripts. Pair with `assetAllowList`; token tiering is Phase 2.
3. **A wallet is a single UTxO** — executions serialize; a concurrent
   action invalidates pending txs and collected signatures. Backend
   per-wallet execution lock (§6).
4. **Never plain-pay a wallet script address** — creates a bricked
   NFT-less UTxO. Funds enter only via `walletDepositParts`.
5. **Settings config is trusted** by the wallet — whoever controls the
   Team Settings propose/apply auths controls the spend floor. §2 makes
   that the native quorum; and the config must mirror it (invariant).
6. **Protocol pause does not stop library wallets** — `pause_protocol`
   is readable only by *our* validators (Phase-2 escrow/spender). It
   never freezes Spend/Close; do not market it as a freeze.
7. Pre-release/unaudited library: pin exact versions, expect v0.x hash
   changes.

## 4. Target architecture

```
                     cuefinance app (off-chain: API, DB, indexer, UI)
   ┌──────────────────────────────────────────────────────────────────┐
   │ teams · members & roles · clients/vendors · employees            │
   │ invoices (receivables) · bills · payment requests · approvals    │
   │ payroll runs / batches · signing coordinator · audit log         │
   └───────┬──────────────────────────────────────────────┬───────────┘
           │ build unsigned tx (Mesh TxBuilder + parts)   │ observe
           ▼                                              ▲
   ┌───────────────────────────────────────────────────────────────┐
   │ Cardano (preview → preprod → mainnet)                         │
   │                                                               │
   │  Native M-of-N script H (per team) ── stake cred registered   │
   │    └─► authorizes: Team Settings propose/apply · wallet       │
   │        Mint/UpdatePermissions/Close (withdraw-0 + M sigs)     │
   │                                                               │
   │  Protocol Settings UTxO ── pause_protocol ──┐ (read by OUR    │
   │    (auth = founder native multisig)         │  validators)    │
   │                                             ▼                 │
   │                              OUR blueprint (Phase 2):         │
   │                              approval_policy · invoice_escrow │
   │                                                               │
   │  Per team:                                                    │
   │   Team Settings UTxO ── WalletConfig{members,threshold}       │
   │        │  must mirror native script H exactly (§2)            │
   │        ▼                                                      │
   │   Smart wallets (library, precompiled, admin = Script(H)):    │
   │     Treasury ── high threshold, fee_cap, asset allowlist      │
   │     Operating ── period limit, recipient denylist             │
   │     Payroll  ── period limit, recipient allowlist (employees) │
   │        │  walletSpendParts (+ extra payout outputs = batch)   │
   │        ▼                                                      │
   │   Employees · vendors · clients · members (key/script addrs)  │
   └───────────────────────────────────────────────────────────────┘
        ▲
        │ collect M-of-N member signatures (sequential signing)
   Members' wallets (browser CIP-30 / MeshWallet)
```

Two Settings instances, never conflated:

| Instance | `current` value | Authorizes | Read by |
|---|---|---|---|
| **Protocol Settings** (one per deployment) | `ProtocolSettings { pause_protocol }` | Founder native multisig (§2) | Our validators only |
| **Team Settings** (one per team per quorum generation) | `WalletConfig { members, threshold }` = native script H's set | Native script H (propose+apply+close) | Every smart wallet of that team, at Spend |

Sub-wallets sharing one Team Settings + native script is the "virtual
accounts" mechanism: same quorum, different delegated spenders (risk
profile per account). A stricter treasury quorum = different `H` +
own Settings instance + own wallets (a generation choice, §2 migration).

## 5. Actors, roles, credentials

| Role | App permissions (API authz) | On-chain credential |
|---|---|---|
| Admin / Owner | Everything incl. team settings, member invites, migration ceremony | One of the M keys in native script H; **no key alone is admin** |
| Finance Manager | Create/edit invoices, bills, payment requests; run payroll; execute approved payments | Member key (signs Spends) |
| Approver | Approve/reject bills & payment requests; batch-approve | Member key for high tiers (Phase-2 spender may *require* this key); off-chain approval only for low tiers |
| Accountant | Read-only + CSV/PDF export | **None** — cannot move funds even if the app is bypassed |
| Employee / Requester | Submit expenses/requests, view own payslips | **None** (employees are *recipients*) |

Maker–checker in P1 is procedural (requester ≠ approver in API; execution
needs M signatures on the tx). Phase 2 makes checker signatories a chain
rule via `approval_policy`.

## 6. Signing, approvals, execution

1. **Build** (backend): fetch current wallet UTxO + Team Settings UTxO,
   compute continuation value/datum (advance stateful spenders), all
   payout outputs, metadata anchor (§8), validity window at slot starts.
   Coordinator wallet pays fees/collateral. Admin actions additionally
   include `withdrawal.native(H, 0)` + `guard.pubKey` per signer.
2. **Collect**: members sign the same txCBOR after reviewing a human
   summary (amounts, recipients, action type — for Close, the payout
   destinations). Any rebuild invalidates all signatures.
3. **Combine & submit**; record tx hash on batch + requests.
4. **Serialize per wallet**: lock from build to confirmation; deposits
   and permission updates take the same lock by convention.

Low-value fast path: threshold 1-of-N operating wallet is a risk choice
per sub-wallet; Phase-2 `approval_policy` then restores checker control.

## 7. Batch & payroll execution specifics

- One Spend tx, N payout outputs (each ≥ min-ADA), chunked (~20/tx to
  start; measure on devnet — recipient lists scan all outputs, fee cap
  applies). Payroll run = chunk sequence under one batch record; period
  caps accumulate via wallet datum across chunks. Exactly-once per line
  is backend-enforced (line locked at build; confirmed chunks never re-run).
- **Privacy**: chunk recipients are publicly linked in one tx. Mitigation
  is product-level (per-recipient txs = no atomicity, more fees). Never
  promise reference-product "private payments".
- **Payslips**: off-chain documents referencing batch tx hash + output index.
- Payroll allowlist (§9 recipe) means adding an employee = directory
  entry **and** an admin `UpdatePermissions` (native-quorum tx) swapping
  the allowlist instance. Default: allowlist on payroll wallets.

## 8. Domain model (off-chain; **bold** = on-chain anchor)

- **Team** — name, entity label, quorum generation. Anchors: **native
  script hash H + registered stake credential**, **Team Settings NFT unit**,
  **wallet NFT units**.
- **Sub-wallet** — kind (`treasury|operating|payroll|custom`), script
  params, delegated spender set = its policy.
- **Member** — label, **payment key hash**, app role, status. Must equal
  native script H's sig set for the current generation (§2 invariant).
- **Counterparty** (client/vendor/employee) — kind, name, email, tags,
  **payout address(es)** per asset. Employees: salary template, payslip ref.
  CSV import ≤200 rows/file.
- **Invoice (receivable)** — client, line items, amount+asset, due date,
  status `draft|sent|partially_paid|paid|void|credited`, **settlement tx**,
  document hash anchor.
- **Bill (payable)** → ≤1 **PaymentRequest**: sub-wallet, counterparty,
  amount+asset, tag, kind (`bill|direct|expense|payroll_line`), status
  `draft → submitted → approved → queued → executed | rejected | void`,
  maker, approvals, **execution tx**.
- **Batch** — requests executed together; **tx hash(es)**, chunk index,
  wallet UTxO in/out refs, validity window, signatures collected.
- **Approval / AuditEvent** — actor, decision, time, **signatory key hashes
  in execution tx** where applicable.

Workflow invariants (API P1, chain P2): request executes once;
tx amount/recipient = approved record; payroll line once per run;
void-after-execution impossible (compensating request instead).

Execution metadata anchor: app-specific label carrying hashes
`{batch_id, request_ids, invoice_ids}` only — no PII on-chain.

## 9. Smart-contract plan

### Phase 0 — governance root (blocking; no Aiken)

Native-script admin per §2: team creation also registers the native
stake credential *before* launching Team Settings/wallets. Builders
refuse any key credential in admin/auth slots (shared assert + tests).
Protocol Settings auth becomes a founder native multisig in the same
change (retire the scaffold's single-key `settings.ts` posture for
anything beyond local devnet throwaway instances).

### Phase 1 — composition only (zero new validators)

| Flow | Parts | Notes |
|---|---|---|
| Create team | register native credential → Settings `launchParts` (auth=Script(H), manual authorizer + `withdrawal.native`) → `walletMintParts` per sub-wallet (admin=Script(H), same) | Persist params like existing `SettingsDeployment` |
| Fund wallet | `walletDepositParts` | Never plain-pay the address (§3.4) |
| Pay bill / direct | `walletSpendParts` (1 payout) | M signatures via coordinator (§6) |
| Batch / payroll | `walletSpendParts` + extra payout outputs | Chunk (§7) |
| Change limits / allowlist | `walletUpdatePermissionsParts` + native withdraw-0 + M sigs | Atomic spender swaps |
| Change members/threshold | **Migration ceremony (§2)** — never Settings-only rotation | New H, new Settings, new wallets, move funds, close old |
| Close | `walletCloseParts` + native withdraw-0 + M sigs | Irreversible; signers review destinations |

Policy recipes (delegated spenders at mint):

- **Payroll**: `lovelaceSpendingPeriodLimit(weekly)` +
  `fullRecipientAllowList(employees)` + `feeCap` + `assetAllowList(payroll assets)`.
- **Operating**: `lovelaceSpendingLimit` (per-tx) + `spendingWindow` +
  `assetDenyList` + `feeCap`.
- **Treasury**: `feeCap` + `assetAllowList`; protection = high threshold in H.

Stateful spenders need finite validity bounds on every Spend and datum
state advancement in the continuation — main new off-chain bookkeeping.

The scaffold gift-card example has been removed entirely (validators,
bindings, CLI, tests, spec); `lib/protocol_settings.ak` reader logic is
kept for Phase-2 validators (invoice escrow).

### Phase 2 — our Aiken validators (the blueprint we own)

Against `contracts-library-aiken` predicates (`members_signed`,
withdraw-zero framework), pinned in lockstep with the MeshJS package.

1. **`approval_policy` delegated spender** — amount-tiered maker–checker:
   params = wallet credential/token (library convention) + tier table
   over (asset, bound, required signer key hashes). Withdraw handler:
   identify wallet UTxOs by credential+NFT, compute net outflow per
   asset (incl. native tokens and lovelace), require tier signatories ⊆
   tx signatories. Effect: "amount > X needs CFO + Finance Manager"
   becomes a chain rule.
2. **`invoice_escrow` spend validator** — datum `{invoice_id_hash,
   team_wallet_hash, asset, amount, release_address, payer_hash?,
   expiry}`; redeemers `Claim` (member-key release before expiry,
   protocol not paused, value ≥ amount; release then Deposit into
   wallet, never a bare output to the wallet address) and `Refund`
   (after expiry). Partial payments = multiple escrows, reconciled
   off-chain.
3. **Optional `team_admin` Plutus authorizer** — only if live rotation
   without migration or Close-stricter-than-Update thresholds become
   requirements: per-wallet parameterized withdraw script reading the
   Team Settings config datum, counting signatories, classifying the
   action from the tx (burn present ⇒ Close). Replaces native H as
   admin credential via migration. Not required for safety (§2).

Rejected alternatives: forking the wallet validator to read a custom
config UTxO (we own critical-path code for no safety gain over §2);
Settings-only member rotation (stale native quorum — §2); a payroll
validator (batch is tx composition, not a validator problem).

### Phase 3 — later composition

Streaming pay via library linear vesting per employee; DAO-owned
protocol Settings; escrowed contractor milestones (extends escrow).

## 10. Invariants & out of scope

**Invariants.** (1) No key credential in any admin/auth slot; every
admin action needs native-quorum withdraw-0 + M signatures. (2) Team
Settings `WalletConfig` == native script H members/threshold, always;
membership change = migration. (3) Funds only in NFT-bearing wallet
UTxOs or escrows; never bare-payment a wallet address. (4) No Spend
without M-of-N + every delegated spender approving. (5) Stateful limit
state advances only via Spend; resets only via admin remove+re-add.
(6) Request/line settles ≤once; executed tx matches approved record
(app P1, `approval_policy` P2). (7) Protocol pause gates only our
validators — never marketed as a wallet freeze.

**Out of scope for the contract layer:** fiat rails/bank/off-ramp, cards,
KYB/KYC, OCR capture, accounting integrations, reminder delivery,
treasury yield. App features may come later; none may be load-bearing
for fund safety.

## 11. Roadmap & exit criteria

| Phase | Deliverable | Exit test (Yaci devnet) |
|---|---|---|
| **P0** | Native-script admin everywhere (team + protocol), credential registration, builder asserts, signing summaries | 1 signature cannot Close/Update (ledger reject); M-of-N can; unregistered-credential withdraw fails phase-1; key-admin construction refused by builders |
| P1a | Team creation (Settings + sub-wallets), funding, single payment | 2-of-3 spend ok; 1 sig fails; period-limit breach fails |
| P1b | Payment requests/approvals (app), batch builder, payroll run | 5-employee payroll in one chunk; duplicate-line re-run no-op; allowlist wallet rejects non-employee |
| P1c | Invoices with deposit+metadata settlement; CSV import/export; migration ceremony tooling | Invoice paid only on observed deposit; full member-rotation migration rehearsed |
| P2a | `approval_policy` spender (lovelace + native tiers) | Tier breach without checker sig fails on-chain |
| P2b | `invoice_escrow` | Claim by member pre-expiry; refund post-expiry; claim while paused fails |
| P2c-a | Plutus `team_admin` wallet authorizer (live rotation, Close≢Update thresholds) — **done** (`main`) | Rotation without migration; Close needs higher quorum than Update |
| P2c-b | Plutus `settings_admin` Settings authorizer (self-governing Team Settings) — **done** (branch `feat/p2c-settings-admin`, merged) | Settings rotate by their own live quorum (no genesis lock-in); Close needs `close_threshold` |
| P3 | Vesting streaming pay; DAO protocol settings | — |

## 12. Decisions resolved / to confirm

**Resolved:** admin drain ⇒ native M-of-N admin, Phase 0, no key admin
anywhere (§2). Product theme: **cuefinance — Money Finance for Cardano**.

**To confirm before P1:**

1. Default sub-wallets: 3-wallet recipe (recommended) vs single wallet first.
2. Payroll asset: ADA-first vs stablecoin-first (affects how much P2a
   matters at launch; recommended: design token-first, pull P2a forward
   if stablecoin payroll is the launch use case).
3. Payroll employee allowlist mandatory (recommended yes).
4. Close threshold = same as Update under native H (§2 limitation) —
   accept for P1, or fund P2c early if treasury policy needs stricter Close.
5. Protocol multisig (native H for founders): members/threshold choice,
   and DAO (P3) as successor.
6. Invoice escrow P1 deposit-based, P2b escrow (recommended as phased).
