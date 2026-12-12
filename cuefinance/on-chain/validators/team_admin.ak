use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address
use cardano/address.{Credential, Script}
use cardano/assets
use cardano/assets.{AssetName, Assets, PolicyId}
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

/// Whether `value` carries a positive amount of an asset named `name`
/// (any policy). The wallet token name is unique per wallet by builders.
fn has_token_name(value: Assets, name: ByteArray) -> Bool {
  list.any(
    assets.flatten(value),
    fn(triple) {
      let (_, asset_name, quantity) = triple
      asset_name == name && quantity > 0
    },
  )
}

/// Net minted quantity summed over policies for asset `name`.
fn minted_qty(mint: Assets, name: ByteArray) -> Int {
  list.foldl(
    assets.flatten(mint),
    0,
    fn(triple, total) {
      let (_, asset_name, quantity) = triple
      if asset_name == name { total + quantity } else { total }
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
    let has_input = list.any(
      tx.inputs,
      fn(input) { has_token_name(input.output.value, wallet_token_name) },
    )
    let has_output = list.any(
      tx.outputs,
      fn(output) { has_token_name(output.value, wallet_token_name) },
    )
    let minted = minted_qty(tx.mint, wallet_token_name)
    if minted == -1 && has_input {
      // Close: burn of the wallet NFT — stricter quorum.
      members_signed(
        config.members,
        close_threshold,
        tx.extra_signatories,
      )
    } else if minted == 1 && has_output && !has_input {
      // Mint: wallet creation output, no prior wallet input.
      members_signed(config.members, config.threshold, tx.extra_signatories)
    } else if minted == 0 && has_input && has_output {
      // UpdatePermissions: wallet continues, nothing minted/burned.
      members_signed(config.members, config.threshold, tx.extra_signatories)
    } else {
      False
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
