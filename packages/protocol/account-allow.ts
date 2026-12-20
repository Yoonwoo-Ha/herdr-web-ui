import { isAccountKeyEncoding, isIsoTime } from "../crypto/account-records.ts";
import { fromBase64Url, toBase64Url } from "../crypto/base64url.ts";

/** A one-PC hold release, never an account membership record. */
export interface AccountAllow {
  readonly kind: "allow";
  readonly account: string;
  readonly server_id: string;
  readonly key: string;
  readonly request: string;
  readonly signer: string;
  readonly issued_at: string;
  readonly signature: string;
}

export const ALLOW_LIFETIME_MS = 5 * 60_000;
const SIGN = { name: "ECDSA", hash: "SHA-256" };
type UnsignedAllow = Omit<AccountAllow, "signature">;
const signingBytes = (r: UnsignedAllow) => new TextEncoder().encode(JSON.stringify([
  "ovis-account-allow/1", r.account, r.server_id, r.key, r.request, r.signer, r.issued_at,
]));

export async function signAllow(input: UnsignedAllow, key: CryptoKey): Promise<AccountAllow> {
  const record = { ...input };
  const bytes = await crypto.subtle.sign(SIGN, key, signingBytes(record));
  return { ...record, signature: toBase64Url(new Uint8Array(bytes)) };
}

export function allowIsFresh(r: AccountAllow, now: number): boolean {
  const age = now - Date.parse(r.issued_at);
  return age >= -60_000 && age < ALLOW_LIFETIME_MS;
}

export async function readAllow(value: unknown): Promise<AccountAllow | null> {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 8 ||
    !("kind" in value) || value.kind !== "allow" ||
    !("account" in value) || typeof value.account !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value.account) ||
    !("server_id" in value) || typeof value.server_id !== "string" || !/^[0-9a-f]{32}$/.test(value.server_id) ||
    !("request" in value) || typeof value.request !== "string" || !/^[0-9a-f]{32}$/.test(value.request) ||
    !("issued_at" in value) || !isIsoTime(value.issued_at) ||
    !("signer" in value) || !isAccountKeyEncoding(value.signer) ||
    !("key" in value) || !isAccountKeyEncoding(value.key) || value.key === value.signer ||
    !("signature" in value) || typeof value.signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(value.signature)) return null;
  const r: AccountAllow = { kind: "allow", account: value.account, server_id: value.server_id, key: value.key,
    request: value.request, signer: value.signer, issued_at: value.issued_at, signature: value.signature };
  const signature = new Uint8Array(fromBase64Url(r.signature));
  if (toBase64Url(signature) !== r.signature) return null;
  try {
    const signer = await crypto.subtle.importKey("spki", new Uint8Array(fromBase64Url(r.signer)), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify(SIGN, signer, signature, signingBytes(r)) ? r : null;
  } catch (error) {
    if (error instanceof DOMException || error instanceof TypeError) return null;
    throw error;
  }
}
