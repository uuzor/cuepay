use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite, Interval, IntervalBound}
use cardano/address
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets
use cardano/assets.{AssetName, PolicyId, quantity_of}
use cardano/transaction.{NoDatum, Output, OutputReference, Transaction, placeholder}
use helpers.{
  mock_input, mock_output_reference, test_settings_policy, test_settings_token_name,
  with_settings,
}
use protocol_settings

// cuefinance invoice escrow: a payer locks the invoice amount at this
// script with an inline datum naming the invoice, the team's release
// address, the asset + amount, the member keys that may claim, the
// payer (refund destination), and the expiry (POSIX ms).
//
//  - Claim (before expiry): a claimant member signs, the full amount of
//    the escrow asset is released to `release_address` (the member then
//    deposits it into the team wallet — funds never plain-pay a wallet
//    script address), and the protocol is not paused.
//  - Refund (after expiry): the pinned payer signs and the full amount
//    returns to the payer address. With no payer pinned, anyone may
//    trigger the refund after expiry (the amount must still land in
//    some output — anonymous payers bear that race by design).
//
// Gated by the protocol Settings pause flag:
// while paused, neither claim nor refund moves.

pub type InvoiceEscrowDatum {
  invoice_id_hash: ByteArray,
  release_address: Address,
  asset_policy: PolicyId,
  asset_name: AssetName,
  amount: Int,
  claimants: List<VerificationKeyHash>,
  payer: Option<Address>,
  expiry: Int,
}

pub type EscrowAction {
  Claim
  Refund
}

/// Total of the escrow asset paid to `target` across all tx outputs.
fn released_to(
  target: Address,
  asset_policy: PolicyId,
  asset_name: AssetName,
  tx: Transaction,
) -> Int {
  list.foldl(
    tx.outputs,
    0,
    fn(output, total) {
      if output.address == target {
        total + quantity_of(output.value, asset_policy, asset_name)
      } else {
        total
      }
    },
  )
}

fn is_claim(datum: InvoiceEscrowDatum, tx: Transaction) -> Bool {
  expect Finite(upper) = tx.validity_range.upper_bound.bound_type
  upper <= datum.expiry
    && list.any(
      datum.claimants,
      fn(key) { list.has(tx.extra_signatories, key) },
    )
    && released_to(
      datum.release_address,
      datum.asset_policy,
      datum.asset_name,
      tx,
    )
      >= datum.amount
}

fn is_refund(datum: InvoiceEscrowDatum, tx: Transaction) -> Bool {
  expect Finite(lower) = tx.validity_range.lower_bound.bound_type
  lower > datum.expiry
    && when datum.payer is {
      Some(payer_address) -> when payer_address.payment_credential is {
        // Key payer: payer must sign (refund goes to their own address).
        VerificationKey(payer_hash) ->
          list.has(tx.extra_signatories, payer_hash)
            && released_to(payer_address, datum.asset_policy, datum.asset_name, tx)
              >= datum.amount
        // Script payer cannot sign: anyone may trigger the refund, but
        // the full amount must still land at the payer script address
        // (funds return to the payer's own rules, never to the trigger).
        Script(_) ->
          released_to(payer_address, datum.asset_policy, datum.asset_name, tx)
            >= datum.amount
      }
      None -> {
        // Anonymous payer: the amount must still land in some output.
        list.foldl(
          tx.outputs,
          0,
          fn(output, total) {
            total + quantity_of(output.value, datum.asset_policy, datum.asset_name)
          },
        ) >= datum.amount
      }
    }
}

validator invoice_escrow(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<InvoiceEscrowDatum>,
    redeemer: EscrowAction,
    _input: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum
    let settings =
      protocol_settings.read(tx, settings_policy, settings_token_name)
    // The datum is payer-controlled (anyone can lock funds here with any
    // datum): refuse degenerate amounts outright.
    datum.amount > 0 && !settings.pause_protocol && when redeemer is {
      Claim -> is_claim(datum, tx)
      Refund -> is_refund(datum, tx)
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------

const claimant = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"

const stranger = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1"

const payer_key = #"ccccccccccccccccccccccccccccccccccccccccccccccccccccccc1"

const test_expiry = 1_700_000_000_000

fn test_datum() -> InvoiceEscrowDatum {
  InvoiceEscrowDatum {
    invoice_id_hash: #"0000000000000000000000000000000000000000000000000000",
    release_address: address.from_verification_key(claimant),
    asset_policy: assets.ada_policy_id,
    asset_name: assets.ada_asset_name,
    amount: 25_000_000,
    claimants: [claimant],
    payer: Some(address.from_verification_key(payer_key)),
    expiry: test_expiry,
  }
}

fn interval_with(lower: Int, upper: Int) -> Interval {
  Interval {
    lower_bound: IntervalBound { bound_type: Finite(lower), is_inclusive: True },
    upper_bound: IntervalBound { bound_type: Finite(upper), is_inclusive: True },
  }
}

fn escrow_tx(
  valid_from: Int,
  valid_until: Int,
  released_lovelace: Int,
  signatories: List<VerificationKeyHash>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [mock_input(mock_output_reference(0))],
    outputs: [
      Output {
        address: address.from_verification_key(claimant),
        value: assets.from_lovelace(released_lovelace),
        datum: NoDatum,
        reference_script: None,
      },
    ],
    validity_range: interval_with(valid_from, valid_until),
    extra_signatories: signatories,
  }
}

fn run_spend(
  datum: InvoiceEscrowDatum,
  action: EscrowAction,
  tx: Transaction,
) -> Bool {
  invoice_escrow.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(datum),
    action,
    mock_output_reference(0),
    tx,
  )
}

test claim_before_expiry_by_claimant() {
  let tx = escrow_tx(test_expiry - 60_000, test_expiry - 1_000, 25_000_000, [claimant])
    |> with_settings(False)
  run_spend(test_datum(), Claim, tx)
}

test claim_by_non_claimant_fails() fail {
  let tx = escrow_tx(test_expiry - 60_000, test_expiry - 1_000, 25_000_000, [stranger])
    |> with_settings(False)
  run_spend(test_datum(), Claim, tx)
}

test claim_after_expiry_fails() fail {
  let tx = escrow_tx(test_expiry + 1_000, test_expiry + 60_000, 25_000_000, [claimant])
    |> with_settings(False)
  run_spend(test_datum(), Claim, tx)
}

test claim_underpaying_release_fails() fail {
  let tx = escrow_tx(test_expiry - 60_000, test_expiry - 1_000, 24_000_000, [claimant])
    |> with_settings(False)
  run_spend(test_datum(), Claim, tx)
}

test claim_while_paused_fails() fail {
  let tx = escrow_tx(test_expiry - 60_000, test_expiry - 1_000, 25_000_000, [claimant])
    |> with_settings(True)
  run_spend(test_datum(), Claim, tx)
}

test refund_after_expiry_by_payer() {
  // Release output is to the claimant address in escrow_tx; for refund we
  // need release to the payer — build a payer-addressed variant inline.
  let payer_addr = address.from_verification_key(payer_key)
  let tx = Transaction {
    ..escrow_tx(test_expiry + 1_000, test_expiry + 60_000, 25_000_000, [payer_key]),
    outputs: [
      Output {
        address: payer_addr,
        value: assets.from_lovelace(25_000_000),
        datum: NoDatum,
        reference_script: None,
      },
    ],
  } |> with_settings(False)
  run_spend(test_datum(), Refund, tx)
}

test refund_before_expiry_fails() fail {
  let tx = escrow_tx(test_expiry - 60_000, test_expiry - 1_000, 25_000_000, [payer_key])
    |> with_settings(False)
  run_spend(test_datum(), Refund, tx)
}

test refund_by_stranger_fails_when_payer_pinned() fail {
  let payer_addr = address.from_verification_key(payer_key)
  let tx = Transaction {
    ..escrow_tx(test_expiry + 1_000, test_expiry + 60_000, 25_000_000, [stranger]),
    outputs: [
      Output {
        address: payer_addr,
        value: assets.from_lovelace(25_000_000),
        datum: NoDatum,
        reference_script: None,
      },
    ],
  } |> with_settings(False)
  run_spend(test_datum(), Refund, tx)
}

test zero_amount_datum_fails() fail {
  let datum = InvoiceEscrowDatum { ..test_datum(), amount: 0 }
  let tx = escrow_tx(test_expiry - 60_000, test_expiry - 1_000, 25_000_000, [claimant])
    |> with_settings(False)
  run_spend(datum, Claim, tx)
}

test script_payer_refund_needs_no_signature() {
  // Payer is a script address: it cannot sign, so refund only requires
  // the full amount to land back at the payer script address.
  let payer_addr = address.from_script(payer_key)
  let datum = InvoiceEscrowDatum { ..test_datum(), payer: Some(payer_addr) }
  let tx = Transaction {
    ..escrow_tx(test_expiry + 1_000, test_expiry + 60_000, 25_000_000, [stranger]),
    outputs: [
      Output {
        address: payer_addr,
        value: assets.from_lovelace(25_000_000),
        datum: NoDatum,
        reference_script: None,
      },
    ],
  } |> with_settings(False)
  run_spend(datum, Refund, tx)
}

test script_payer_refund_to_wrong_address_fails() fail {
  let payer_addr = address.from_script(payer_key)
  let datum = InvoiceEscrowDatum { ..test_datum(), payer: Some(payer_addr) }
  let tx = escrow_tx(test_expiry + 1_000, test_expiry + 60_000, 25_000_000, [stranger])
    |> with_settings(False)
  // Release goes to the claimant (key) address, not the payer script.
  run_spend(datum, Refund, tx)
}
