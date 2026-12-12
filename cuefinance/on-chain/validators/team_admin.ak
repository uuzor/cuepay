use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address
use cardano/address.{Credential, Script}
use cardano/assets
use cardano/assets.{AssetName, Assets, PolicyId, quantity_of}
use cardano/certificate.{Certificate}
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, Transaction, placeholder}
use contracts_library/settings/types as settings_types
use contracts_library/smart_wallet/checks.{members_signed}
use contracts_library/smart_wallet/types.{WalletConfig}
use contracts_library/smart_wallet/utils.{get_wallet_config}
use contracts_library/withdraw_zero.{accept_registration}
use helpers.{mock_output_reference}

// cuefinance Plutus admin authorizer (Phase 2c, optional upgrade over the
// native-script admin): a withdraw-0 script credential usable as a smart
// wallet's `admin`. Unlike the static native script, it reads the CURRENT
// {members, threshold} from the team's Settings UTxO on every action, so
// membership rotates live via Settings propose→apply with no wallet
// redeploy — and it can demand a STRICTER quorum for Close than for
// UpdatePermissions/Mint (`close_threshold`), which a native script cannot
// express.
//
// Binding: parameterized by the Settings instance and a per-wallet unique
// token name. Classification finds the subject wallet by that asset name in
// the tx (inputs/outputs/mint), never by the wallet's script hash (which
// would be circular: the wallet script hash depends on this admin hash).
// One withdraw-0 authorizes in exactly one tx; signers approve the exact
// transaction they sign. The Settings instance's own propose/apply auths
// remain the native quorum (genesis set) — see the architecture spec §2.

/// Policies under which `value` carries a positive amount of asset `name`.
/// The wallet token name is unique per wallet by builders, but policies are
/// still derived per-policy below: netting quantities across policies would
/// let a decoy mint (+1 same-name token, attacker policy) reclassify a
/// Close (burn -1) as an Update (net 0) and dodge `close_threshold`.
fn token_policies(value: Assets, name: ByteArray) -> List<PolicyId> {
  list.filter_map(
    assets.flatten(value),
    fn(triple) {
      let (policy_id, asset_name, quantity) = triple
      if asset_name == name && quantity > 0 { Some(policy_id) } else { None }
    },
  )
}


validator team_admin(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  wallet_token_name: AssetName,
  close_threshold: Int,
) {
  withdraw(_redeemer: Data, _own_credential: Credential, tx: Transaction) {
    let config = get_wallet_config(tx, settings_policy, settings_token_name)
    // The subject wallet's policy is derived from the token-name asset in
    // the wallet input (or, for Mint, the creation output). Minted quantity
    // is checked for THAT policy only — decoy same-name tokens under other
    // policies cannot net against the real burn/mint. Ambiguous multi-policy
    // presence fails closed.
    let in_policies = list.unique(
      list.flat_map(
        tx.inputs,
        fn(input) { token_policies(input.output.value, wallet_token_name) },
      ),
    )
    let out_policies = list.unique(
      list.flat_map(
        tx.outputs,
        fn(output) { token_policies(output.value, wallet_token_name) },
      ),
    )
    when in_policies is {
      [wallet_policy] -> {
        let minted = quantity_of(tx.mint, wallet_policy, wallet_token_name)
        if minted == -1 {
          // Close: burn of the wallet NFT — stricter quorum.
          members_signed(
            config.members,
            close_threshold,
            tx.extra_signatories,
          )
        } else if minted == 0 && list.has(out_policies, wallet_policy) {
          // UpdatePermissions: wallet continues under the same policy.
          members_signed(config.members, config.threshold, tx.extra_signatories)
        } else {
          False
        }
      }
      [] -> when out_policies is {
        // Mint: creation output under a fresh policy, minted exactly +1.
        [wallet_policy] ->
          quantity_of(tx.mint, wallet_policy, wallet_token_name) == 1
            && members_signed(
              config.members,
              config.threshold,
              tx.extra_signatories,
            )
        _ -> False
      }
      _ -> False
    }
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    // Registration only (never deregister): the credential stays live for
    // the wallet's life; the deposit is sunk.
    accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const settings_policy = #"11111111111111111111111111111111111111111111111111111111"

const settings_token = #"73657474696e6773"

const token_name = #"57414c4c4554"

const wallet_policy = #"22222222222222222222222222222222222222222222222222222222"

const member_a = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"

const member_b = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1"

const member_c = #"ccccccccccccccccccccccccccccccccccccccccccccccccccccccc1"

fn settings_input(members: List<VerificationKeyHash>, threshold: Int) -> Input {
  let value =
    assets.from_asset(settings_policy, settings_token, 1)
      |> assets.add(assets.ada_policy_id, assets.ada_asset_name, 2_000_000)
  Input {
    output_reference: mock_output_reference(9),
    output: Output {
      address: address.from_script(settings_policy),
      value,
      datum: InlineDatum(
        settings_types.SettingsDatum {
          current: WalletConfig { members, threshold },
          next: None,
          next_apply: None,
        },
      ),
      reference_script: None,
    },
  }
}

fn wallet_io(has_in: Bool, has_out: Bool) -> (List<Input>, List<Output>) {
  let value =
    assets.from_lovelace(3_000_000)
      |> assets.add(wallet_policy, token_name, 1)
  let input = Input {
    output_reference: mock_output_reference(0),
    output: Output {
      address: address.from_script(wallet_policy),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
  let output = Output {
    address: address.from_script(wallet_policy),
    value,
    datum: NoDatum,
    reference_script: None,
  }
  (
    if has_in { [input] } else { [] },
    if has_out { [output] } else { [] },
  )
}

fn run_withdraw(tx: Transaction) -> Bool {
  team_admin.withdraw(
    settings_policy,
    settings_token,
    token_name,
    3,
    "",
    Script(settings_policy),
    tx,
  )
}

test update_with_threshold_quorum() {
  let (ins, outs) = wallet_io(True, True)
  let tx = Transaction {
    ..placeholder,
    inputs: ins,
    outputs: outs,
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}

test update_below_threshold_fails() fail {
  let (ins, outs) = wallet_io(True, True)
  let tx = Transaction {
    ..placeholder,
    inputs: ins,
    outputs: outs,
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a],
  }
  run_withdraw(tx)
}

test close_needs_close_threshold() {
  // 2-of-3 threshold met, but close_threshold is 3: only all three close.
  let (ins, _outs) = wallet_io(True, False)
  let tx = Transaction {
    ..placeholder,
    inputs: ins,
    outputs: [],
    mint: assets.from_asset(wallet_policy, token_name, -1),
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_b, member_c],
  }
  run_withdraw(tx)
}

test close_with_threshold_only_fails() fail {
  let (ins, _outs) = wallet_io(True, False)
  let tx = Transaction {
    ..placeholder,
    inputs: ins,
    outputs: [],
    mint: assets.from_asset(wallet_policy, token_name, -1),
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}

test mint_classification_with_threshold() {
  let (_ins, outs) = wallet_io(False, True)
  let tx = Transaction {
    ..placeholder,
    inputs: [],
    outputs: outs,
    mint: assets.from_asset(wallet_policy, token_name, 1),
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_c],
  }
  run_withdraw(tx)
}

test unrelated_context_fails() fail {
  let tx = Transaction {
    ..placeholder,
    inputs: [],
    outputs: [],
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_b, member_c],
  }
  run_withdraw(tx)
}

const decoy_policy = #"44444444444444444444444444444444444444444444444444444444"

test close_cannot_be_masked_by_decoy_mint_netting() fail {
  // Attack: burn the real NFT (-1) while minting +1 of a same-name decoy
  // token and emitting a decoy output, trying to reclassify Close as
  // Update (net 0 across policies) and dodge close_threshold=3 with only
  // the 2-of-3 threshold quorum. Per-policy classification must still
  // demand the close quorum.
  let (ins, _outs) = wallet_io(True, False)
  let decoy_out = Output {
    address: address.from_script(decoy_policy),
    value: assets.from_asset(decoy_policy, token_name, 1),
    datum: NoDatum,
    reference_script: None,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: ins,
    outputs: [decoy_out],
    mint: assets.merge(
      assets.from_asset(wallet_policy, token_name, -1),
      assets.from_asset(decoy_policy, token_name, 1),
    ),
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_b],
  }
  run_withdraw(tx)
}

test close_with_decoy_input_fails_closed() fail {
  // A second same-name input under another policy makes the subject
  // ambiguous: fail closed even with the full close quorum.
  let wallet_value =
    assets.from_lovelace(3_000_000)
      |> assets.add(wallet_policy, token_name, 1)
  let wallet_in = Input {
    output_reference: mock_output_reference(0),
    output: Output {
      address: address.from_script(wallet_policy),
      value: wallet_value,
      datum: NoDatum,
      reference_script: None,
    },
  }
  let decoy_in = Input {
    output_reference: mock_output_reference(1),
    output: Output {
      address: address.from_script(decoy_policy),
      value: assets.from_asset(decoy_policy, token_name, 1),
      datum: NoDatum,
      reference_script: None,
    },
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [wallet_in, decoy_in],
    outputs: [],
    mint: assets.from_asset(wallet_policy, token_name, -1),
    reference_inputs: [settings_input([member_a, member_b, member_c], 2)],
    extra_signatories: [member_a, member_b, member_c],
  }
  run_withdraw(tx)
}
