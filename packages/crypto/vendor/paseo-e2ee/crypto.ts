// Ovis fork of getpaseo/paseo@1aef1ec6 packages/relay/src/crypto.ts (Apache-2.0), modified by Ovis: key pairs come from @noble/curves' X25519 and crypto.getRandomValues instead of tweetnacl (the same keys: a random 32-byte secret and its X25519 base-point product), and the legacy box construction (deriveSharedKey, encrypt, decrypt) is removed with the legacy channel that used it.
/// <reference lib="dom" />
/**
 * X25519 key pairs and their base64 encodings.
 *
 * The daemon's static key pair is the Noise responder's static key; a client
 * still sends a fresh public key in its hello's `key` field, which older peers
 * read, though no channel derives anything from it.
 */

import { x25519 } from "@noble/curves/ed25519.js";
import { fromByteArray, toByteArray } from "base64-js";

export interface KeyPair {
  publicKey: Uint8Array; // 32 bytes
  secretKey: Uint8Array; // 32 bytes
}

export type SharedKey = Uint8Array; // 32 bytes

const PUBLIC_KEY_LENGTH = 32;
const SECRET_KEY_LENGTH = 32;

interface GlobalWithCrypto {
  crypto?: Crypto;
}

function randomSecretKey(): Uint8Array {
  const cryptoObj = (globalThis as GlobalWithCrypto).crypto;
  if (!cryptoObj?.getRandomValues) {
    throw new Error("No secure PRNG available (missing crypto.getRandomValues)");
  }
  return cryptoObj.getRandomValues(new Uint8Array(SECRET_KEY_LENGTH));
}

function encodeBase64(bytes: Uint8Array): string {
  return fromByteArray(bytes);
}

function decodeBase64(base64: string): Uint8Array {
  return toByteArray(base64);
}

function decodePublicKeyBase64(base64: string): Uint8Array {
  if (
    typeof base64 !== "string" ||
    base64.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
  ) {
    throw new Error("Invalid public key encoding");
  }

  const bytes = decodeBase64(base64);
  if (encodeBase64(bytes) !== base64) {
    throw new Error("Invalid public key encoding");
  }
  return bytes;
}

export function generateKeyPair(): KeyPair {
  const secretKey = randomSecretKey();
  return { publicKey: x25519.getPublicKey(secretKey), secretKey };
}

export function exportPublicKey(publicKey: Uint8Array): string {
  if (!(publicKey instanceof Uint8Array) || publicKey.byteLength !== PUBLIC_KEY_LENGTH) {
    throw new Error(`Invalid public key length (expected ${PUBLIC_KEY_LENGTH})`);
  }
  return encodeBase64(publicKey);
}

export function importPublicKey(base64: string): Uint8Array {
  const bytes = decodePublicKeyBase64(base64);
  if (bytes.byteLength !== PUBLIC_KEY_LENGTH) {
    throw new Error(`Invalid public key length (expected ${PUBLIC_KEY_LENGTH})`);
  }
  return bytes;
}

export function exportSecretKey(secretKey: Uint8Array): string {
  if (!(secretKey instanceof Uint8Array) || secretKey.byteLength !== SECRET_KEY_LENGTH) {
    throw new Error(`Invalid secret key length (expected ${SECRET_KEY_LENGTH})`);
  }
  return encodeBase64(secretKey);
}

export function importSecretKey(base64: string): Uint8Array {
  const bytes = decodeBase64(base64);
  if (bytes.byteLength !== SECRET_KEY_LENGTH) {
    throw new Error(`Invalid secret key length (expected ${SECRET_KEY_LENGTH})`);
  }
  return bytes;
}
