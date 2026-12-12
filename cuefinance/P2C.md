# P2c — Plutus admin authorizers: what was built, the exploit, and the fixes

> Branch: `feat/p2c-settings-admin` (Settings-governance completion) on top of
> `main`, where the wallet half of P2c already landed (`24b62b3`, hardening
> `97f078d`). Status: **implemented and verified on devnet; not yet merged to
> `main`.** Full-suite evidence: Aiken 34 checks · off-chain unit 46 ·
> devnet-run 89 (`just test`, exit 0). Design context:
> [`spec/request-finance-architecture.md`](spec/request-finance-architecture.md)
> §2/§9; as-built inventory: [`Build.md`](Build.md).

## 1. What P2c is

P2c replaces static admin credentials with **Plutus withdraw-0 authorizer
scripts** that read the team's *live* `WalletConfig {members, threshold}`
from its Settings UTxO on every action:

| Authorizer | Governs | Quorum source | Special power |
|---|---|---|---|
| Native M-of-N script (Phase 0, default) | Wallet `admin` + Settings propose/apply | Baked into script hash — **static**, rotation = migration ceremony | — |
| `team_admin` (`validators/team_admin.ak`, on `main`) | One wallet's `admin` (mint/update/close) | Live config (Settings ref input, strict policy param) | **Close ≠ Update**: burn classification demands `close_threshold` |
| `settings_admin` (`validators/settings_admin.ak`, this branch) | A Team Settings instance's propose/apply/close | Live config from the subject Settings UTxO itself | Settings instance governs *itself* — no genesis lock-in for new deployments |

Why two Plutus authorizers instead of one: `team_admin` is parameterized by
the Settings policy (it reads config via `get_wallet_config`). A
Settings-governing authorizer **cannot** be parameterized by that policy —
the Settings script embeds the authorizer's hash, so its policy id derives
from it (hash cycle). `settings_admin` therefore takes only
`close_threshold`, identifies its subject by the library's fixed token name
`"settings"` plus per-policy derivation from the tx (below), and reads the
config from the subject UTxO itself.

## 2. How `settings_admin` works (final, post-fix)

`withdraw` classification, all quantities checked **per derived subject
policy** (`quantity_of(tx.mint, subject_policy, "settings")`):

| Context | Detection | Quorum |
|---|---|---|
| Close settings | subject input present, minted == −1 for subject policy | `close_threshold` |
| Propose / Apply | subject input + subject output, minted == 0 | config `threshold` (from spent input datum) |
| Launch (Mint) | no subject input; exactly one subject output policy, minted == +1 | `threshold` of the config **declared in the creation output datum** |
| Anything else / ambiguous multi-policy | — | **fail closed** |

Config source (the security-critical part, §4): only the subject UTxO —
spent input for propose/apply/close, creation output for launch — matched
by `has_nft_strict(value, subject_policy, "settings")`. Reference inputs are
never consulted. `publish` = registration-only (`accept_registration`);
the credential is never deregistered.

Off-chain (`off-chain/src/settings-admin.ts`): `settingsAdminScript`,
`plutusSettingsDeployment` (forward-derives settings policy from authorizer
hash — no cycle), launch/propose/apply/close parts with local quorum asserts
mirroring on-chain checks. Registration is its own prior tx.

Lifecycle on devnet (proven): launch by declared genesis quorum → wallet
deploys on the instance → members rotate by the instance itself
(propose→apply signed by current quorum, zero native-script involvement) →
wallet spends follow the rotated config → Close at `close_threshold` only.

## 3. The exploit (critical, found by adversarial review + live probe)

Pre-fix, `live_config(tx)` searched **reference inputs first**, matching by
asset *name* `"settings"` under **any policy**, and took the config from
that UTxO's datum. Reference inputs are caller-supplied: an attacker can
attach a fake settings UTxO (own mint policy, same token name) whose datum
claims `{members: [attacker], threshold: 1}`.

Attack chain, demonstrated live on Yaci devnet against a funded wallet
(101.5 ADA) governed by a fresh plutus-governed Settings instance:

1. Attacker (no team keys) mints a fake "settings" token locking a datum
   `SettingsDatum{current: WalletConfig{[attacker], 1}}`.
2. `propose` rotating the **genuine** instance to the attacker's config,
   with the fake UTxO attached as reference input, signed **only by the
   attacker** → **accepted** (authorizer read the fake config and was
   satisfied; the Settings validator's own transition checks — delay,
   next≠current — pass legitimately).
3. `apply` the same way → **accepted**; genuine Settings members now
   `[attacker]`, threshold 1.
4. Wallet `Spend` signed only by the attacker (floor is the now-attacker
   config) drains the wallet to the attacker.

**Measured extraction: 97,995,221 of 101,500,000 lovelace = 96.54%** —
far above the 20% criticality bar. Post-fix re-run of the identical probe:
**blocked at propose, 0% extracted** (`Reward[0] failed: Error evaluated` —
the authorizer now reads the genuine spent input's config, in which the
attacker is not a member).

Root cause class: *config/datum must be bound to the subject UTxO/policy
strictly; never trust caller-supplied reference inputs matched loosely
(by token name).* The library's own `get_wallet_config` (used by
`team_admin`) is safe here because it matches by **parameter-bound policy**
with `has_nft_strict` — the bug was unique to the new name-only lookup
needed to break the hash cycle.

## 4. The fix

`settings_admin.ak` (commit `4bf4b4f`):

- Derive `subject_policy` first from token-name presence in inputs/outputs
  (unique-or-fail-closed, as before).
- Read config **only** from that subject UTxO: `config_from_subject_input`
  (spent input, `has_nft_strict(value, subject_policy, "settings")`) or
  `config_from_subject_output` (creation output, same strict match).
- Reference-input path deleted entirely — builders never needed it
  (propose/apply already spend the settings UTxO, whose datum the ledger
  guarantees).
- Mint-quantity checks were already per-policy (from the earlier
  `team_admin` netting fix, §5) and are unchanged.

Regression coverage:

- Aiken: `fake_reference_config_cannot_authorize_propose`,
  `genuine_quorum_still_passes_with_fake_ref_present`.
- Devnet: `rejects fake-reference config substitution (regression: 96.5%
  extraction pre-fix)` in `settings-admin.integration.test.ts` — builds the
  fake token, attaches it to a propose, asserts rejection **and** that the
  genuine config is untouched.
- The original probe script was deleted after conversion into the
  regression test (its pre-fix output is quoted in §3).

## 5. Related P2c-area findings fixed earlier (on `main`, `97f078d`)

Security review of the Phase-2 contracts found and fixed, before this
branch was cut:

- **HIGH — `team_admin` Close-threshold bypass by cross-policy mint
  netting.** Classification summed minted quantity by asset *name* across
  policies: burn real NFT (−1) + mint same-name decoy (+1, attacker policy)
  netted to 0 → Close reclassified as Update → drain at ordinary
  threshold. Fix: derive wallet policy from the wallet input/output and
  check quantity **for that policy only**; decoy inputs make subject
  ambiguous → fail closed. Tests: `close_cannot_be_masked_by_decoy_mint_netting`,
  `close_with_decoy_input_fails_closed`.
- **LOW — `invoice_escrow` degenerate datums.** Payer-controlled datum with
  `amount ≤ 0` made release checks vacuous. Fix: spends require
  `amount > 0`.
- **LOW — script-payer escrow deadlock.** Refund required a key signature
  from the payer; a script-address payer can never sign, locking funds
  post-expiry. Fix: script-payer refunds need no signature but must still
  release the full amount to the payer script address.

`approval_policy` was audited clean in the same review (stateless datum
guard via library reference helpers, publish-time tier validation,
NFT-authenticated wallet identification, summed outflow over NFT-bearing
wallet UTxOs only).

## 6. Verification evidence (branch tip)

| Check | Result |
|---|---|
| `aiken check` | **34 checks, 0 errors/warnings** (incl. 2 fake-ref regression tests) |
| Off-chain unit (`npm test` offline) | **46 passed** |
| Devnet `settings-admin.integration.test.ts` | **6/6** (launch, fake-ref rejection, wallet mint/fund, self-rotation, rotated-config spend, close thresholds) |
| Devnet exploit probe (pre-fix → post-fix) | **96.54% extracted → 0% (blocked at propose)** |
| Full `just test` (branch) | **exit 0** — 34 Aiken · 46 unit · 89 devnet-run |

## 7. Residual risks & merge notes

- **Existing deployments unchanged**: Settings auths are launch-time
  parameters. Instances launched native-governed stay genesis-native until
  migrated (new Settings instance + wallet migration ceremony); instances
  launched plutus-governed (`settings_admin`) rotate live from genesis.
- **Subject identification by token name** (hash-cycle constraint):
  multi-policy ambiguity fails closed (availability, not safety). A
  same-name decoy can only ever *block* actions, never authorize them —
  config is always read from the strict subject UTxO.
- **Launch trust**: genesis config is declared in the creation datum and
  must be signed by that declared quorum — self-consistent bootstrapping,
  same trust root as native launch (seed holder + declared members).
- **Presence-based authorization** (`is_authorized` = withdraw-0 present):
  signers approve exact txs; builders emit one admin action per tx and
  summaries must show destinations (Close especially).
- **Close threshold > member count** fails closed (unclosable settings) via
  `members_signed` range validation — builders assert at construction.
- Library remains pre-release/unaudited; all chain evidence is Yaci devnet
  (no preprod/mainnet run yet). See `Build.md` §5–6 for the full review and
  limitation lists.

## 8. Commits

| Commit | Branch | Summary |
|---|---|---|
| `24b62b3` | `main` | P0–P2c implementation incl. `team_admin` + `approval_policy` + `invoice_escrow` |
| `97f078d` | `main` | Security fixes: `team_admin` netting bypass (high), escrow amount/script-payer hardening |
| `2cbf805` | `feat/p2c-settings-admin` | `settings_admin` plutus-governed Team Settings + builders + devnet suite |
| `4bf4b4f` | `feat/p2c-settings-admin` | Critical fix: subject-bound config (fake-reference substitution, 96.54% → 0%) + regression tests |
