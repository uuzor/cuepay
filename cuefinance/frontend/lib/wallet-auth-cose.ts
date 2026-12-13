// CIP-30 data-signature verification (COSE_Sign1 / Ed25519) — pure logic,
// no Firebase or Next imports, so it unit-tests in isolation.
//
// A CIP-30 `signData` result is { signature, key } hex strings:
//   signature = COSE_Sign1 CBOR: [protectedHeader, unprotected, payload, sig]
//   key       = COSE_Key CBOR map { 1: kty(1=OKP), 3: alg, -1: crv(6=Ed25519),
//                                   -2: publicKey bstr(32) }
// Verification reconstructs the COSE Sig_structure
//   ["Signature1", protectedHeader, b"", payload]
// signs-checks with Ed25519, and binds the signer to the claimed address by
// comparing blake2b-224(publicKey) against the address payment key hash.

import sodium from "libsodium-wrappers-sumo";

export type CborValue =
  | number
  | string
  | Uint8Array
  | CborValue[]
  | Map<number | string, CborValue>;

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
    throw new Error("invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// ── Minimal definite-length CBOR decoder (majors 0-5 + simple literals) ──
class CborReader {
  private pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get done(): boolean {
    return this.pos >= this.buf.length;
  }

  private readByte(): number {
    if (this.pos >= this.buf.length) throw new Error("unexpected end of CBOR");
    return this.buf[this.pos++]!;
  }

  private readHead(): { major: number; arg: number } {
    const first = this.readByte();
    const major = first >> 5;
    const info = first & 0x1f;
    let arg: number;
    if (info < 24) arg = info;
    else if (info === 24) arg = this.readByte();
    else if (info === 25) {
      arg = (this.readByte() << 8) | this.readByte();
    } else if (info === 26) {
      arg =
        ((this.readByte() << 24) |
          (this.readByte() << 16) |
          (this.readByte() << 8) |
          this.readByte()) >>>
        0;
    } else if (info === 27) {
      let v = 0n;
      for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(this.readByte());
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("CBOR integer too large");
      arg = Number(v);
    } else {
      throw new Error("unsupported CBOR additional information (indefinite/reserved)");
    }
    return { major, arg };
  }

  decode(depth = 0): CborValue {
    if (depth > 32) throw new Error("CBOR nesting too deep");
    const { major, arg } = this.readHead();
    switch (major) {
      case 0:
        return arg;
      case 1:
        return -1 - arg;
      case 2: {
        if (arg > 1_000_000) throw new Error("CBOR byte string too large");
        const out = this.buf.slice(this.pos, this.pos + arg);
        if (out.length !== arg) throw new Error("truncated CBOR byte string");
        this.pos += arg;
        return out;
      }
      case 3: {
        const bytes = this.buf.slice(this.pos, this.pos + arg);
        if (bytes.length !== arg) throw new Error("truncated CBOR text string");
        this.pos += arg;
        return new TextDecoder().decode(bytes);
      }
      case 4: {
        const arr: CborValue[] = [];
        for (let i = 0; i < arg; i++) arr.push(this.decode(depth + 1));
        return arr;
      }
      case 5: {
        const map = new Map<number | string, CborValue>();
        for (let i = 0; i < arg; i++) {
          const k = this.decode(depth + 1);
          if (typeof k !== "number" && typeof k !== "string") {
            throw new Error("unsupported CBOR map key");
          }
          map.set(k, this.decode(depth + 1));
        }
        return map;
      }
      case 6:
        // Tag wrapper: decode the tagged value and pass it through.
        return this.decode(depth + 1);
      case 7: {
        if (arg === 20) return 0; // false (represented numerically; unused here)
        if (arg === 21) return 1; // true
        if (arg === 22) return 0; // null
        throw new Error("unsupported CBOR simple/float value");
      }
      default:
        throw new Error(`unsupported CBOR major type ${major}`);
    }
  }
}

export function decodeCbor(bytes: Uint8Array): CborValue {
  const reader = new CborReader(bytes);
  const value = reader.decode();
  if (!reader.done) throw new Error("trailing bytes after CBOR value");
  return value;
}

// ── Minimal definite-length CBOR encoder (ints, text, bstr, arrays, maps) ──
function encodeHead(major: number, arg: number): Uint8Array {
  const mt = major << 5;
  if (arg < 24) return new Uint8Array([mt | arg]);
  if (arg < 256) return new Uint8Array([mt | 24, arg]);
  if (arg < 65_536) {
    return new Uint8Array([mt | 25, (arg >> 8) & 0xff, arg & 0xff]);
  }
  if (arg < 4_294_967_296) {
    return new Uint8Array([
      mt | 26,
      (arg >>> 24) & 0xff,
      (arg >>> 16) & 0xff,
      (arg >>> 8) & 0xff,
      arg & 0xff,
    ]);
  }
  const out = new Uint8Array(9);
  out[0] = mt | 27;
  let v = BigInt(arg);
  for (let i = 8; i >= 1; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function encodeCbor(value: CborValue): Uint8Array {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) throw new Error("only integer CBOR numbers supported");
    return value >= 0 ? encodeHead(0, value) : encodeHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return concat([encodeHead(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) {
    return concat([encodeHead(2, value.length), value]);
  }
  if (Array.isArray(value)) {
    return concat([encodeHead(4, value.length), ...value.map((v) => encodeCbor(v))]);
  }
  if (value instanceof Map) {
    const parts = [encodeHead(5, value.size)];
    for (const [k, v] of value) {
      parts.push(encodeCbor(k), encodeCbor(v));
    }
    return concat(parts);
  }
  throw new Error("unsupported CBOR value");
}

/**
 * Verify a CIP-30 DataSignature against an expected payload and the payment
 * key hash of the claimed address. Throws with a human-readable reason on
 * any mismatch; resolves with the signer's public key hex on success.
 */
export async function verifyCip30DataSignature(args: {
  signatureHex: string;
  keyHex: string;
  payload: Uint8Array;
  expectedKeyHashHex: string;
}): Promise<{ publicKeyHex: string }> {
  await sodium.ready;

  const coseKey = decodeCbor(hexToBytes(args.keyHex));
  if (!(coseKey instanceof Map)) throw new Error("verification key is not a COSE_Key map");
  const kty = coseKey.get(1);
  if (kty !== undefined && kty !== 1) throw new Error("verification key kty is not OKP(1)");
  const algKey = coseKey.get(3);
  if (algKey !== undefined && algKey !== -8) throw new Error("verification key alg is not EdDSA(-8)");
  const crv = coseKey.get(-1);
  if (crv !== 6) throw new Error("verification key curve is not Ed25519(6)");
  const publicKey = coseKey.get(-2);
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) {
    throw new Error("verification key has no 32-byte public key");
  }

  const keyHashHex = bytesToHex(sodium.crypto_generichash(28, publicKey));
  if (keyHashHex !== args.expectedKeyHashHex.toLowerCase()) {
    throw new Error("signer key does not match the claimed address");
  }

  const coseSign1 = decodeCbor(hexToBytes(args.signatureHex));
  if (!Array.isArray(coseSign1) || coseSign1.length !== 4) {
    throw new Error("signature is not a COSE_Sign1 structure");
  }
  const [protectedHeader, , signedPayload, signature] = coseSign1;
  if (
    !(protectedHeader instanceof Uint8Array) ||
    !(signedPayload instanceof Uint8Array) ||
    !(signature instanceof Uint8Array)
  ) {
    throw new Error("malformed COSE_Sign1 structure");
  }
  if (!bytesEqual(signedPayload, args.payload)) {
    throw new Error("signed payload does not match the expected message");
  }
  if (signature.length !== 64) throw new Error("Ed25519 signature must be 64 bytes");
  if (protectedHeader.length > 0) {
    const header = decodeCbor(protectedHeader);
    if (!(header instanceof Map)) throw new Error("protected header is not a map");
    const alg = header.get(1);
    if (alg !== undefined && alg !== -8) throw new Error("protected header alg is not EdDSA(-8)");
  }

  const toSign = encodeCbor([
    "Signature1",
    protectedHeader,
    new Uint8Array(0),
    signedPayload,
  ]);
  if (!sodium.crypto_sign_verify_detached(signature, toSign, publicKey)) {
    throw new Error("signature verification failed");
  }

  return { publicKeyHex: bytesToHex(publicKey) };
}
