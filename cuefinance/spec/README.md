# Protocol specification

This folder holds the **specification** of cuefinance: what the protocol
does and why it is safe, written as plain text (Markdown) for people to read.
Nothing in it is executed or built.

Use it to design a change before writing validators, and to review changes
against: if the code and the spec disagree, one of them is wrong.

## Conventions

- One document per protocol or feature. Add new ones next
  to it and list them below.
- Each document describes **actors**, **assets**, **validators** (parameters,
  datum, redeemer, and the rules they enforce), **transactions** (inputs,
  outputs, mint), and the **invariants** the protocol must keep.
- Keep the spec in step with the code: a pull request that changes a validator
  updates its spec in the same change.
- Formal, machine-checked specifications belong to the formal-methods
  component, not here. This folder is the human-readable source of intent.

## Documents

- [`request-finance-architecture.md`](request-finance-architecture.md):
  **cuefinance — Money Finance for Cardano.** The architecture and phased
  delivery record: contracts-library Smart Wallet composition (invoicing,
  approvals, batch payments, payroll), native M-of-N script admin fixing
  the single-key drain (Phase 0, no Aiken), payment-request workflow
  (P1b), invoice settlement + migration ceremony (P1c), and the Phase-2
  validators we own (`approval_policy`, `invoice_escrow`, `team_admin`).
  **Start here.**
