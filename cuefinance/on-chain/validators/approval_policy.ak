use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential, Script}
use cardano/address
use cardano/assets
use cardano/assets.{AssetName, Assets, PolicyId, quantity_of}
use cardano/certificate.{Certificate}
use cardano/transaction.{InlineDatum, Input, Output, Transaction, placeholder}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use contracts_library/smart_wallet/types.{WalletDatum}
use contracts_library/smart_wallet/withdrawal.{
  Spender, reference_publish, reference_withdraw, stateless_data_valid,
}
use helpers.{mock_output_reference, test_policy_id}

// cuefinance delegated spender script: amount-tiered maker–checker.
//
// A withdraw-0 (staking) script pinned to one smart wallet. On every Spend
// it computes the wallet's net outflow per asset (sum over NFT-bearing
// wallet UTxOs in minus out, lovelace included as the ("", "") asset). For
// each tier whose bound the outflow EXCEEDS, every key hash in `required`
// must be among the transaction's signatories. Stateless: its datum entry
// is the canonical marker 0 (enforced via the library's reference helpers).
//
// This expresses Request-style approval policies on-chain — e.g. "lovelace
// outflow over 10 ADA also needs checker B and approver C", "token outflow
// over 50 <policy> needs C" — including native tokens, which the library's
// lovelace-only limit scripts cannot govern. The wallet's base M-of-N floor
// still applies; tiers add required signatories on top of it.

/// One approval tier: net outflow of (`asset_policy`, `asset_name`) above
/// `bound` requires every key in `required` to sign. Lovelace is
/// (`ada_policy_id`, `ada_asset_name`) — both empty byte arrays.
pub type Tier {
  asset_policy: PolicyId,
  asset_name: AssetName,
  bound: Int,
  required: List<VerificationKeyHash>,
}

fn tiers_valid(tiers: List<Tier>) -> Bool {
  let well_formed = list.all(
    tiers,
    fn(tier) { tier.bound >= 0 && !list.is_empty(tier.required) },
  )
  let keys = list.map(tiers, fn(tier) { Pair(tier.asset_policy, tier.asset_name) })
  well_formed && list.length(keys) == list.length(list.unique(keys))
}

fn outflow(
  tx: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  policy_id: PolicyId,
  asset_name: AssetName,
) -> Int {
  let input = sum_at_credential(
    list.map(tx.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let output = sum_at_credential(tx.outputs, wallet, wallet_token_name)
  quantity_of(input, policy_id, asset_name) - quantity_of(output, policy_id, asset_name)
}

fn tiers_satisfied(
  tx: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  tiers: List<Tier>,
) -> Bool {
  list.all(
    tiers,
    fn(tier) {
      let spent = outflow(tx, wallet, wallet_token_name, tier.asset_policy, tier.asset_name)
      spent <= tier.bound
        || list.all(
          tier.required,
          fn(key) { list.has(tx.extra_signatories, key) },
        )
    },
  )
}

validator approval_policy(
  wallet: Credential,
  wallet_token_name: AssetName,
  tiers: List<Tier>,
) {
  withdraw(_redeemer: Data, own_credential: Credential, tx: Transaction) {
    expect Script(own_hash) = own_credential
    reference_withdraw(
      tx,
      wallet,
      wallet_token_name,
      own_hash,
      Spender,
      fn(tx) { tiers_satisfied(tx, wallet, wallet_token_name, tiers) },
    )
  }

  publish(_redeemer: Data, certificate: Certificate, tx: Transaction) {
    reference_publish(
      certificate,
      tx,
      wallet,
      wallet_token_name,
      Spender,
      fn(data) { stateless_data_valid(data) && tiers_valid(tiers) },
    )
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const test_wallet_hash = #"22222222222222222222222222222222222222222222222222222222"

const test_own_hash = #"33333333333333333333333333333333333333333333333333333333"

const test_wallet_token = #"57414c4c4554"

const maker = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"

const checker1 = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1"

const checker2 = #"ccccccccccccccccccccccccccccccccccccccccccccccccccccccc1"

fn wallet_credential() -> Credential {
  Script(test_wallet_hash)
}

fn wallet_output(lovelace: Int, extra: Assets) -> Output {
  let nft = assets.from_asset(test_wallet_hash, test_wallet_token, 1)
  let value = assets.merge(nft, assets.merge(assets.from_lovelace(lovelace), extra))
  let zero: Data = 0
  Output {
    address: address.from_script(test_wallet_hash),
    value,
    datum: InlineDatum(
      WalletDatum {
        spenders: [Pair(test_own_hash, zero)],
        depositors: [],
      },
    ),
    reference_script: None,
  }
}

fn spend_tx(
  in_lovelace: Int,
  out_lovelace: Int,
  in_extra: Assets,
  out_extra: Assets,
  signatories: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: mock_output_reference(0),
        output: wallet_output(in_lovelace, in_extra),
      },
    ],
    outputs: [wallet_output(out_lovelace, out_extra)],
    extra_signatories: signatories,
  }
}

fn ada_tiers() -> List<Tier> {
  [
    Tier {
      asset_policy: assets.ada_policy_id,
      asset_name: assets.ada_asset_name,
      bound: 10_000_000,
      required: [checker1, checker2],
    },
  ]
}

fn run_withdraw(tx: Transaction, tiers: List<Tier>) -> Bool {
  approval_policy.withdraw(
    wallet_credential(),
    test_wallet_token,
    tiers,
    "",
    Script(test_own_hash),
    tx,
  )
}

test below_tier_needs_no_checkers() {
  // Outflow 5 ADA <= bound 10 ADA: maker alone suffices (for this script).
  let tx = spend_tx(100_000_000, 95_000_000, assets.zero, assets.zero, [maker])
  run_withdraw(tx, ada_tiers())
}

test at_bound_needs_no_checkers() {
  // Outflow exactly at the bound does not trigger (bound is exclusive).
  let tx = spend_tx(100_000_000, 90_000_000, assets.zero, assets.zero, [maker])
  run_withdraw(tx, ada_tiers())
}

test above_tier_requires_every_checker() {
  let tx = spend_tx(
    100_000_000,
    85_000_000,
    assets.zero,
    assets.zero,
    [maker, checker1, checker2],
  )
  run_withdraw(tx, ada_tiers())
}

test above_tier_missing_checker_fails() fail {
  let tx = spend_tx(100_000_000, 85_000_000, assets.zero, assets.zero, [maker, checker1])
  run_withdraw(tx, ada_tiers())
}

test native_token_tier_governs_token_outflow() {
  // 100 tokens out, bound 50, requires checker2 only.
  let token_policy = test_policy_id
  let tiers = [
    Tier {
      asset_policy: token_policy,
      asset_name: #"435545",
      bound: 50,
      required: [checker2],
    },
  ]
  let in_extra = assets.from_asset(token_policy, #"435545", 100)
  let tx = spend_tx(10_000_000, 10_000_000, in_extra, assets.zero, [maker, checker2])
  run_withdraw(tx, tiers)
}

test native_token_tier_missing_checker_fails() fail {
  let token_policy = test_policy_id
  let tiers = [
    Tier {
      asset_policy: token_policy,
      asset_name: #"435545",
      bound: 50,
      required: [checker2],
    },
  ]
  let in_extra = assets.from_asset(token_policy, #"435545", 100)
  let tx = spend_tx(10_000_000, 10_000_000, in_extra, assets.zero, [maker])
  run_withdraw(tx, tiers)
}

test rewritten_datum_state_fails() fail {
  // Stateless guard: spender entry rewritten 0 -> 1 on the output rejects.
  let tx = spend_tx(100_000_000, 95_000_000, assets.zero, assets.zero, [maker])
  let one: Data = 1
  let bad_datums = [Pair(test_own_hash, one)]
  let bad_tx = Transaction {
    ..tx,
    outputs: [
      Output {
        ..wallet_output(95_000_000, assets.zero),
        datum: InlineDatum(WalletDatum { spenders: bad_datums, depositors: [] }),
      },
    ],
  }
  run_withdraw(bad_tx, ada_tiers())
}
