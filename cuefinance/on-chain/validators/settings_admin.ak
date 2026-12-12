use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address
use cardano/address.{Credential, Script}
use cardano/assets
use cardano/assets.{Assets, PolicyId, quantity_of}
use cardano/certificate.{Certificate}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, Transaction, placeholder}
use contracts_library/settings/types as settings_types
use contracts_library/smart_wallet/checks.{members_signed}
use contracts_library/smart_wallet/types.{WalletConfig}
use contracts_library/withdraw_zero.{accept_registration}
use helpers.{mock_output_reference}

// cuefinance Plutus Settings authorizer (P2c completion, branch): a
// withdraw-0 script credential usable as a Team Settings instance's
// propose/apply auth, so the settings instance governs ITSELF by its live
// WalletConfig instead of a genesis native quorum forever.
//
// Unlike `team_admin` (wallet admin, parameterized by the settings policy),
// this script is parameterized only by `close_threshold`: the settings
// policy id is derived from this script's hash at deployment (settings
// script params embed this credential), so parameterizing by it would be a
// hash cycle. The subject is therefore identified by the settings token
// name (the library's fixed "settings") and the config is read ONLY from
// the subject Settings UTxO itself, strictly matched by the derived
// subject policy — the spent input (propose/apply/close) or the creation
// output (launch/Mint, where the declared genesis config is what signers
// must satisfy). Reference inputs are never trusted for the config: a
// caller-supplied fake "settings" token there previously substituted an
// attacker config (96.5% extraction demonstrated on devnet pre-fix).
//
// Classification is per-policy (derived from the subject input/output), as
// in team_admin after the security review: decoy same-name mints cannot
// net against a real burn, and multi-policy ambiguity fails closed.
// Close (settings NFT burn) demands `close_threshold`; Propose/Apply and
// launch Mint demand the config `threshold` current at execution.

/// The library Settings token name (`settings_token_name`).
const settings_token_name = #"73657474696e6773"

/// Policies under which `value` carries a positive amount of asset `name`.
fn token_policies(value: Assets, name: ByteArray) -> List<PolicyId> {
  list.filter_map(
    assets.flatten(value),
    fn(triple) {
      let (policy_id, asset_name, quantity) = triple
      if asset_name == name && quantity > 0 { Some(policy_id) } else { None }
    },
  )
}

fn config_from_output(output: Output) -> WalletConfig {
  expect InlineDatum(raw) = output.datum
  expect datum: settings_types.SettingsDatum = raw
  expect config: WalletConfig = datum.current
  config
}

/// The live config, read ONLY from the subject Settings UTxO itself under
/// `subject_policy` (strict NFT match): the spent input for
/// propose/apply/close, the creation output for launch. Reference inputs
/// are deliberately NOT consulted: they are caller-supplied and matched by
/// asset name alone would let a fake "settings" token (any policy) smuggle
/// an attacker config into the quorum check (pre-fix exploit extracted
/// 96.5% of a wallet; see Build.md security review).
fn config_from_subject_input(tx: Transaction, subject_policy: PolicyId) -> WalletConfig {
  let found = list.find(
    tx.inputs,
    fn(input) {
      assets.has_nft_strict(input.output.value, subject_policy, settings_token_name)
    },
  )
  expect Some(input) = found
  config_from_output(input.output)
}

fn config_from_subject_output(tx: Transaction, subject_policy: PolicyId) -> WalletConfig {
  let found = list.find(
    tx.outputs,
    fn(output) {
      assets.has_nft_strict(output.value, subject_policy, settings_token_name)
    },
  )
  expect Some(output) = found
  config_from_output(output)
}

validator settings_admin(close_threshold: Int) {
  withdraw(_redeemer: Data, _own_credential: Credential, tx: Transaction) {
    let in_policies = list.unique(
      list.flat_map(
        tx.inputs,
        fn(input) { token_policies(input.output.value, settings_token_name) },
      ),
    )
    let out_policies = list.unique(
      list.flat_map(
        tx.outputs,
        fn(output) { token_policies(output.value, settings_token_name) },
      ),
    )
    when in_policies is {
      [subject_policy] -> {
        let config = config_from_subject_input(tx, subject_policy)
        let minted = quantity_of(tx.mint, subject_policy, settings_token_name)
        if minted == -1 {
          // Close the settings instance: stricter quorum.
          members_signed(
            config.members,
            close_threshold,
            tx.extra_signatories,
          )
        } else if minted == 0 && list.has(out_policies, subject_policy) {
          // Propose / Apply: settings continues under the same policy.
          members_signed(config.members, config.threshold, tx.extra_signatories)
        } else {
          False
        }
      }
      [] -> when out_policies is {
        // Launch/Mint: creation output under a fresh policy, minted +1,
        // config declared in that output's datum.
        [subject_policy] -> {
          let config = config_from_subject_output(tx, subject_policy)
          quantity_of(tx.mint, subject_policy, settings_token_name) == 1
            && members_signed(
              config.members,
              config.threshold,
              tx.extra_signatories,
            )
        }
        _ -> False
      }
      _ -> False
    }
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const subject_policy = #"11111111111111111111111111111111111111111111111111111111"

const member_a = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"

const member_b = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1"

const member_c = #"ccccccccccccccccccccccccccccccccccccccccccccccccccccccc1"

const stranger = #"ddddddddddddddddddddddddddddddddddddddddddddddddddddddd1"

fn settings_output(members: List<VerificationKeyHash>, threshold: Int) -> Output {
  let value =
    assets.from_asset(subject_policy, settings_token_name, 1)
      |> assets.add(assets.ada_policy_id, assets.ada_asset_name, 2_000_000)
  Output {
    address: address.from_script(subject_policy),
    value,
    datum: InlineDatum(
      settings_types.SettingsDatum {
        current: WalletConfig { members, threshold },
        next: None,
        next_apply: None,
      },
    ),
    reference_script: None,
  }
}

fn settings_input(members: List<VerificationKeyHash>, threshold: Int) -> Input {
  Input {
    output_reference: mock_output_reference(0),
    output: settings_output(members, threshold),
  }
}

fn run_withdraw(tx: Transaction) -> Bool {
  settings_admin.withdraw(3, "", Script(subject_policy), tx)
}

test launch_mint_by_declared_members() {
  let tx = Transaction {
    ..placeholder,
    inputs: [],
    outputs: [settings_output([member_a, member_b, member_c], 2)],
    mint: assets.from_asset(subject_policy, settings_token_name, 1),
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}

test launch_mint_by_non_declared_signers_fails() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [],
    outputs: [settings_output([member_a, member_b, member_c], 2)],
    mint: assets.from_asset(subject_policy, settings_token_name, 1),
    extra_signatories: [member_a, stranger],
  }
  run_withdraw(tx)
}

test propose_context_update_by_current_quorum() {
  let tx = Transaction {
    ..placeholder,
    inputs: [settings_input([member_a, member_b, member_c], 2)],
    outputs: [settings_output([member_a, member_b, member_c], 2)],
    extra_signatories: [member_b, member_c],
  }
  run_withdraw(tx)
}

test close_needs_close_threshold() {
  let tx = Transaction {
    ..placeholder,
    inputs: [settings_input([member_a, member_b, member_c], 2)],
    outputs: [],
    mint: assets.from_asset(subject_policy, settings_token_name, -1),
    extra_signatories: [member_a, member_b, member_c],
  }
  run_withdraw(tx)
}

test close_with_threshold_only_fails() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [settings_input([member_a, member_b, member_c], 2)],
    outputs: [],
    mint: assets.from_asset(subject_policy, settings_token_name, -1),
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}

fn fake_ref_input() -> Input {
  let decoy_policy = #"2222222222222222222222222222222222222222222222222222"
  let value =
    assets.from_asset(decoy_policy, settings_token_name, 1)
      |> assets.add(assets.ada_policy_id, assets.ada_asset_name, 2_000_000)
  Input {
    output_reference: mock_output_reference(7),
    output: Output {
      address: address.from_script(decoy_policy),
      value,
      datum: InlineDatum(
        settings_types.SettingsDatum {
          current: WalletConfig { members: [stranger], threshold: 1 },
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

test fake_reference_config_cannot_authorize_propose() fail {
  // Regression (96.5% extraction pre-fix): a caller-supplied reference
  // input carrying a fake "settings" token with an attacker config must
  // NOT satisfy the quorum — the genuine spent settings UTxO is the only
  // config source, and the stranger is not in it.
  let tx = Transaction {
    ..placeholder,
    inputs: [settings_input([member_a, member_b, member_c], 2)],
    outputs: [settings_output([member_a, member_b, member_c], 2)],
    reference_inputs: [fake_ref_input()],
    extra_signatories: [stranger],
  }
  run_withdraw(tx)
}

test genuine_quorum_still_passes_with_fake_ref_present() {
  // The genuine quorum is unaffected by an irrelevant fake reference.
  let tx = Transaction {
    ..placeholder,
    inputs: [settings_input([member_a, member_b, member_c], 2)],
    outputs: [settings_output([member_a, member_b, member_c], 2)],
    reference_inputs: [fake_ref_input()],
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}

test close_cannot_be_masked_by_decoy_mint_netting() fail {
  let decoy_policy = #"2222222222222222222222222222222222222222222222222222"
  let decoy_out = Output {
    address: address.from_script(decoy_policy),
    value: assets.from_asset(decoy_policy, settings_token_name, 1),
    datum: NoDatum,
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [settings_input([member_a, member_b, member_c], 2)],
    outputs: [decoy_out],
    mint: assets.merge(
      assets.from_asset(subject_policy, settings_token_name, -1),
      assets.from_asset(decoy_policy, settings_token_name, 1),
    ),
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}
