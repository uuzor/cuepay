// CIP-30 COSE_Sign1 verification: build real signatures with libsodium
// (mirroring what a wallet extension produces) and check accept/reject.

import { describe, expect, it } from "vitest";
import sodium from "libsodium-wrappers-sumo";

import {
  bytesToHex,
  encodeCbor,
  verifyCip30DataSignature,
} from "./wallet-auth-cose";

async function makeSignature(payload: Uint8Array) {
  await sodium.ready;
  const keyPair = sodium.crypto_sign_keypair();
  const publicKey = keyPair.publicKey;
  const keyHashHex = bytesToHex(sodium.crypto_generichash(28, publicKey));
  const keyHex = bytesToHex(
    encodeCbor(
      new Map<number | string, Uint8Array | number>([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, publicKey],
      ]),
    ),
  );
  const protectedHeader = encodeCbor(new Map([[1, -8]]));
  const toSign = encodeCbor(["Signature1", protectedHeader, new Uint8Array(0), payload]);
  const signature = sodium.crypto_sign_detached(toSign, keyPair.privateKey);
  const signatureHex = bytesToHex(
    encodeCbor([protectedHeader, new Map(), payload, signature]),
  );
  return { keyHex, signatureHex, keyHashHex };
}

const PAYLOAD = new TextEncoder().encode("cuefinance.wallet-auth.v1\nnonce:abc");

describe("verifyCip30DataSignature", () => {
  it("accepts a genuine wallet signature for the matching key hash", async () => {
    const { keyHex, signatureHex, keyHashHex } = await makeSignature(PAYLOAD);
    const result = await verifyCip30DataSignature({
      signatureHex,
      keyHex,
      payload: PAYLOAD,
      expectedKeyHashHex: keyHashHex,
    });
    expect(result.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects when the signer does not match the claimed address key hash", async () => {
    const { keyHex, signatureHex } = await makeSignature(PAYLOAD);
    await expect(
      verifyCip30DataSignature({
        signatureHex,
        keyHex,
        payload: PAYLOAD,
        expectedKeyHashHex: "00".repeat(28),
      }),
    ).rejects.toThrow(/does not match/);
  });

  it("rejects a signature over a different payload", async () => {
    const { keyHex, signatureHex, keyHashHex } = await makeSignature(PAYLOAD);
    await expect(
      verifyCip30DataSignature({
        signatureHex,
        keyHex,
        payload: new TextEncoder().encode("cuefinance.wallet-auth.v1\nnonce:evil"),
        expectedKeyHashHex: keyHashHex,
      }),
    ).rejects.toThrow(/payload does not match/);
  });

  it("rejects garbage input", async () => {
    await expect(
      verifyCip30DataSignature({
        signatureHex: "deadbeef",
        keyHex: "00",
        payload: PAYLOAD,
        expectedKeyHashHex: "00".repeat(28),
      }),
    ).rejects.toThrow();
  });
});
