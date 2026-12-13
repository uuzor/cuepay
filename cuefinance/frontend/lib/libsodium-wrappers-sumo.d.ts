// libsodium-wrappers-sumo 0.8 ships no TypeScript declarations; declare the small
// surface we use (Ed25519 sign/verify + BLAKE2b) for the wallet-auth code.
declare module "libsodium-wrappers-sumo" {
  const sodium: {
    ready: Promise<void>;
    crypto_sign_verify_detached: (
      signature: Uint8Array,
      message: Uint8Array,
      publicKey: Uint8Array,
    ) => boolean;
    crypto_sign_detached: (message: Uint8Array, secretKey: Uint8Array) => Uint8Array;
    crypto_sign_keypair: () => {
      publicKey: Uint8Array;
      privateKey: Uint8Array;
      keyType: string;
    };
    crypto_generichash: (outputLength: number, input: Uint8Array) => Uint8Array;
    [key: string]: unknown;
  };
  export default sodium;
}
