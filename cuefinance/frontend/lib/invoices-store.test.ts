// Regression (F4 review critical #1): issuing an invoice must NOT drop
// escrow.releaseAddress — the escrow patch merges over existing state.

import { describe, expect, it } from "vitest";

import { mergeEscrowState, type EscrowState } from "./invoices-store";

describe("mergeEscrowState", () => {
  it("preserves releaseAddress when an issue patch only sets expiry", () => {
    const cur: EscrowState = { expiry: 0, releaseAddress: "addr_test1member" };
    const merged = mergeEscrowState(cur, { expiry: 1893456000000 });
    expect(merged?.releaseAddress).toBe("addr_test1member");
    expect(merged?.expiry).toBe(1893456000000);
  });

  it("returns current state unchanged when no patch", () => {
    const cur: EscrowState = { expiry: 5, releaseAddress: "addr_test1member" };
    expect(mergeEscrowState(cur, undefined)).toEqual(cur);
  });

  it("creates state from patch when none exists", () => {
    expect(mergeEscrowState(undefined, { expiry: 7, releaseAddress: "a" })).toEqual({
      expiry: 7,
      releaseAddress: "a",
    });
  });
});
