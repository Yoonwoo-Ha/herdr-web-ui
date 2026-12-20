/**
 * The fingerprint a pairing shows on the device and on the PC's screen, and the proof that the device holds the key it
 * named. Both are taken over this PC's relay identity and a challenge the PC makes only after the device named its key,
 * so a key searched for in advance cannot be made to show a chosen fingerprint, here or on another PC. Every field is
 * length-framed behind a domain tag, so bytes cannot move between fields.
 */
import { signingBytes } from "../crypto/account-records.ts";
import { fromBase64Url, toBase64Url } from "../crypto/base64url.ts";

/** Time the PC allows for on-screen confirmation of a pending key. */
export const PENDING_MS = 5 * 60_000;

/** Messages in SESSION_ERROR `auth_failed` after KEY_PENDING; older clients still see a pairing refusal. */
export const KEY_APPROVAL_CAUSES = { expired: "key_approval_expired", declined: "key_approval_declined" } as const;
export type KeyApprovalEnd = keyof typeof KEY_APPROVAL_CAUSES;

const FINGERPRINT_DOMAIN = "ovis-pair-fp/1";
const PROOF_DOMAIN = "ovis-pair-proof/1";
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const;

/** Eight Crockford base32 characters in two groups of four. */
export const PAIR_FINGERPRINT_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

/** A fresh challenge: 32 random bytes, base64url. */
export function pairChallenge(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** What the device signs to prove the key it named: this PC's relay identity, the challenge and the key. */
export function pairProofBytes(serverId: string, challenge: string, key: string): Uint8Array<ArrayBuffer> {
  return signingBytes([serverId, challenge, key], PROOF_DOMAIN);
}

/** The first 40 bits of the SHA-256 over this PC's relay identity, the challenge and the key, as `XXXX-XXXX`. */
export async function pairFingerprint(serverId: string, challenge: string, key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", signingBytes([serverId, challenge, key], FINGERPRINT_DOMAIN)));
  let bits = 0n;
  for (const byte of digest.subarray(0, 5)) bits = (bits << 8n) | BigInt(byte);
  let text = "";
  for (let index = 7; index >= 0; index--) text += CROCKFORD[Number((bits >> BigInt(index * 5)) & 31n)];
  return `${text.slice(0, 4)}-${text.slice(4)}`;
}

export async function signPairProof(serverId: string, challenge: string, key: string, privateKey: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign(SIGN, privateKey, pairProofBytes(serverId, challenge, key))));
}

/** Whether `signature` is `key`'s signature over this PC's challenge; anything malformed is false. */
export async function verifyPairProof(serverId: string, challenge: string, key: string, signature: string): Promise<boolean> {
  try {
    const publicKey = await crypto.subtle.importKey("spki", new Uint8Array(fromBase64Url(key)), P256, false, ["verify"]);
    return await crypto.subtle.verify(SIGN, publicKey, new Uint8Array(fromBase64Url(signature)), pairProofBytes(serverId, challenge, key));
  } catch {
    return false;
  }
}
