/**
 * A PC invite (docs/account.md, "PC invites"). An invite is a key: the device that makes one makes a P-256 key pair,
 * gives the account service the public key alone and shows the join line, which carries the private key. The
 * machine that joins proves it holds the line by signing the redeem message below with that key, so the account
 * service never holds anything that redeems an invite. This file is the line, the redeem message and its check,
 * which the account service reads too: it reads no line.
 *
 * The line names the account service, the account and a `list` member, which only an Ovis that followed its
 * account's signed list ever filled in (0.5.10 to 0.5.13). It has one form, and the reader proves it by writing the
 * line again from what it read. The reader is told which account service its caller uses and refuses any other
 * line, and every line that names a list, itself, so no caller acts on a line it should not. What it gives back
 * holds no private key: it signs the redeem message of its own account and nothing else. No refusal here puts any
 * part of a line into its message or its fields. No I/O; WebCrypto only.
 */
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { SPKI_BYTES, SPKI_PREFIX } from "./account-records.ts";
import { fromBase64Url, toBase64Url } from "./relay-pair-sas.ts";

export const JOIN_LINE_PREFIX = "ovis-join:1:";
/** The one PKCS8 form of a P-256 private key a line carries: version 0, the curve named once, ECPrivateKey version 1 with the public point. */
export const JOIN_SECRET_BYTES = 138;
/**
 * The longest line: the fixed members with room for any origin a DNS name spells (`https://`, 253, `:65535`: 267
 * characters) and more. The reader refuses a longer paste before it decodes any of it, and the writer writes none.
 */
export const JOIN_LINE_MAX_CHARS = 1024;
/** What a machine signs to redeem an invite starts with these bytes. */
export const INVITE_REDEEM_PREFIX = "ovis-invite-redeem/1";
/** A redeem signature as text: the base64url of `r || s`, 64 bytes, in its one spelling. */
export const INVITE_SIGNATURE_CHARS = 86;

/** What a redeem signature covers: the account the invite is for, the machine that joins, and the challenge it answers. */
export interface InviteRedeem {
  /** The account's id, as the join line names it. */
  readonly account: string;
  /** The machine's id: 32 of `0-9a-f`. */
  readonly server_id: string;
  /** The machine's relay key: 64 of `0-9a-f`. */
  readonly public_key: string;
  /** The id of the account service's challenge that the machine's own proof answers in the same request: 32 of `0-9a-f`. */
  readonly challenge_id: string;
}

export class InviteRedeemError extends Error {
  readonly code = "redeem_malformed";
  constructor(message: string) {
    super(message);
    this.name = "InviteRedeemError";
  }
}

/**
 * Why a line is refused. `not_one_form` is a line whose parts are each in form but that the writer would have written otherwise;
 * `not_extractable` is the writer's alone: an invite's key the runtime will not let out, so no line can carry it.
 * `length` is a line longer than JOIN_LINE_MAX_CHARS; `scalar` a secret in its form whose private value is not from 1 to n-1.
 * Two are of a line in its form that no caller acts on: `other_service`, a line for another account service than the
 * caller's, and `needs_lists`, a line that names a signed list, which no Ovis follows any more.
 */
export type JoinLineReason = "prefix" | "length" | "base64url" | "json" | "members" | "version" | "service" | "account" | "list" | "secret" | "scalar"
  | "not_one_form" | "not_extractable" | "other_service" | "needs_lists";

export class JoinLineError extends Error {
  readonly code = "line_malformed";
  constructor(readonly reason: JoinLineReason, message: string) {
    super(message);
    this.name = "JoinLineError";
  }
}

/** What a reader is told of its caller: a line for anything else is refused, whatever it holds. */
export interface JoinLineReader {
  /**
   * The account service the caller uses. A line is taken only when its `service` is this service's origin: the
   * scheme, the host and the port as the URL standard serializes an origin, compared as text. A path, a query or
   * a fragment in what the caller gives says nothing; a value that is no URL matches no line.
   */
  readonly service: string;
}

/** What a redeem names besides the account, which is the line's. */
export type JoinLineRedeem = Omit<InviteRedeem, "account">;

/** What a line holds once it is read. It holds no key that signs what a caller hands it: `signRedeem` signs the redeem message of this line's account and nothing else. */
export interface JoinLine {
  /** The account service's origin: the caller's own, or the line was refused. */
  readonly service: string;
  /** The id of the account the invite is for. It is not secret: a machine shows it and asks before it joins. */
  readonly account: string;
  /** The invite's key: the public half of the line's secret, in the one spelling of a key. */
  readonly key: string;
  /**
   * The redeem signature (inviteRedeemBytes) for this line's account and the machine and challenge given, as 86
   * characters of base64url. Refuses `redeem_malformed` for a value out of its form.
   */
  readonly signRedeem: (redeem: JoinLineRedeem) => Promise<string>;
}

const ACCOUNT_FORM = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_32 = /^[0-9a-f]{32}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const;
/** n, the order of P-256's group: a private value, and each of a signature's `r` and `s`, is from 1 to n-1. */
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_FIELD = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
/** A key in its one spelling: 122 base64url characters of SPKI DER with the uncompressed point. */
const KEY_CHARS = 122;
const SIGNATURE_BYTES = 64;
/** PKCS8 up to the private value: SEQUENCE(135) { INTEGER 0, AlgorithmIdentifier { id-ecPublicKey, prime256v1 }, OCTET STRING(109) { SEQUENCE(107) { INTEGER 1, OCTET STRING(32) } } }. */
const SECRET_HEAD = Uint8Array.from([
  0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
  0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04, 0x6d, 0x30, 0x6b, 0x02, 0x01, 0x01, 0x04, 0x20,
]);
/** After the private value: [1] { BIT STRING { 0 unused bits, 0x04, X, Y } }. */
const SECRET_MIDDLE = Uint8Array.from([0xa1, 0x44, 0x03, 0x42, 0x00, 0x04]);
const POINT_AT = SECRET_HEAD.length + 32 + SECRET_MIDDLE.length - 1;
/** SubjectPublicKeyInfo { id-ecPublicKey, prime256v1 } and the BIT STRING header, up to the 0x04 of the point. */
const SPKI_HEAD = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d,
  0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);
/** The secret's base64url length: 138 bytes spell 184 characters, with nothing left over. */
const SECRET_CHARS = 184;
const PROBE = utf8ToBytes("ovis-join-secret-check/1");
const MEMBERS = ["v", "service", "account", "list", "secret"] as const;

function refuse(reason: JoinLineReason, message: string): never {
  throw new JoinLineError(reason, message);
}

/** WebCrypto, or a fault: a runtime without it (a page on plain http at a LAN address) says nothing about a line. */
function webCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto is not available here (crypto.subtle is missing), so no invite can be written, read or checked");
  return subtle;
}

/** An account's id as the account service writes it: 1 to 64 of `A-Z a-z 0-9 _ -`. */
export function isAccountId(text: string): boolean {
  return ACCOUNT_FORM.test(text);
}

/** The bytes a base64url text spells when it is their one spelling (no padding); null for anything else. */
function canonicalBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const bytes = fromBase64Url(text);
  return toBase64Url(bytes) === text ? bytes : null;
}

function bigOf(bytes: Uint8Array): bigint {
  return BigInt(`0x0${bytesToHex(bytes)}`);
}

/** Whether 32 bytes are a value from 1 to n-1 of P-256, judged here, whatever the runtime's import or ECDSA accepts. */
function scalarInRange(bytes: Uint8Array): boolean {
  const value = bigOf(bytes);
  return value > 0n && value < P256_ORDER;
}

/**
 * Whether a key is in its one spelling and names a point of P-256: X and Y below p, and Y² = X³ - 3X + b (mod p).
 * Judged here, so that no runtime's way of refusing a key decides anything.
 */
export function isKeyOnCurve(key: string): boolean {
  if (key.length !== KEY_CHARS) return false;
  const bytes = canonicalBase64Url(key);
  if (bytes === null || bytes.length !== SPKI_BYTES || !SPKI_PREFIX.every((byte, index) => bytes[index] === byte)) return false;
  const x = bigOf(bytes.subarray(SPKI_PREFIX.length, SPKI_PREFIX.length + 32));
  const y = bigOf(bytes.subarray(SPKI_PREFIX.length + 32));
  if (x >= P256_FIELD || y >= P256_FIELD) return false;
  return (y * y - (x * x * x - 3n * x + P256_B)) % P256_FIELD === 0n;
}

/**
 * Whether `signature` (`r || s`, each from 1 to n-1, a high `s` included) is `key`'s ECDSA P-256 SHA-256 over
 * `bytes`. A signature out of range, and a key that is not in its one spelling or not on the curve, verify nothing.
 */
async function verifySignature(bytes: Uint8Array, signature: Uint8Array, key: string): Promise<boolean> {
  const subtle = webCrypto();
  if (signature.length !== SIGNATURE_BYTES || !scalarInRange(signature.subarray(0, 32)) || !scalarInRange(signature.subarray(32)) || !isKeyOnCurve(key)) return false;
  const imported = await subtle.importKey("spki", new Uint8Array(fromBase64Url(key)), P256, false, ["verify"]);
  return await subtle.verify(SIGN, imported, new Uint8Array(signature), new Uint8Array(bytes));
}

/** A tag, then each value as its length (4 bytes, big-endian) and its UTF-8 bytes: the form of every proof a device or a machine signs for the account service. */
function tagged(tag: string, values: readonly string[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const parts = values.map((value) => encoder.encode(value));
  const prefix = encoder.encode(tag);
  const bytes = new Uint8Array(prefix.length + parts.reduce((sum, part) => sum + 4 + part.length, 0));
  bytes.set(prefix);
  const view = new DataView(bytes.buffer);
  let offset = prefix.length;
  for (const part of parts) {
    view.setUint32(offset, part.length);
    bytes.set(part, offset + 4);
    offset += 4 + part.length;
  }
  return bytes;
}

/**
 * The bytes a redeem signature is over: `ovis-invite-redeem/1`, then `account`, `server_id`, `public_key` and
 * `challenge_id` in that order, each as its length (4 bytes, big-endian) and its bytes. Every value is ASCII by its
 * form. Refuses `redeem_malformed` for a value out of its form, so two parties never sign or check other bytes than
 * these.
 */
export function inviteRedeemBytes(redeem: InviteRedeem): Uint8Array<ArrayBuffer> {
  if (!isRecord(redeem)) throw new InviteRedeemError("A redeem names an account, a machine, its relay key and a challenge");
  const { account, server_id, public_key, challenge_id } = redeem;
  if (typeof account !== "string" || !isAccountId(account)) throw new InviteRedeemError("account is an account's id: 1 to 64 of A-Z a-z 0-9 _ -");
  if (typeof server_id !== "string" || !HEX_32.test(server_id)) throw new InviteRedeemError("server_id is 32 of 0-9a-f");
  if (typeof public_key !== "string" || !HEX_64.test(public_key)) throw new InviteRedeemError("public_key is 64 of 0-9a-f");
  if (typeof challenge_id !== "string" || !HEX_32.test(challenge_id)) throw new InviteRedeemError("challenge_id is 32 of 0-9a-f");
  return tagged(INVITE_REDEEM_PREFIX, [account, server_id, public_key, challenge_id]);
}

/**
 * The redeem signature for the line that was read (readJoinLine): the account is the line's, so a caller names
 * only the machine and the challenge. It is the line that signs: no caller holds its key. Refuses
 * `redeem_malformed` for a value out of its form; whatever WebCrypto throws is a fault and goes up as it came.
 */
export async function signInviteRedeem(line: Pick<JoinLine, "signRedeem">, redeem: JoinLineRedeem): Promise<string> {
  return await line.signRedeem(redeem);
}

/**
 * Whether `signature` is the redeem signature of the invite whose public key is `key` over these values. False, and
 * never a throw, for anything a request may hold: values that are no redeem or are out of their form, a signature
 * that is not 86 characters in their one spelling, an `r` or `s` outside 1 to n-1, a key that is no key or whose
 * point is not on the curve, and a signature that does not verify. Nothing here says whether the invite is open: the
 * account service looks it up by `key`.
 */
export async function verifyInviteRedeem(redeem: InviteRedeem, signature: unknown, key: unknown): Promise<boolean> {
  if (typeof signature !== "string" || signature.length !== INVITE_SIGNATURE_CHARS || typeof key !== "string") return false;
  const signed = canonicalBase64Url(signature);
  if (signed === null) return false;
  let bytes: Uint8Array;
  try {
    bytes = inviteRedeemBytes(redeem);
  } catch (error) {
    if (error instanceof InviteRedeemError) return false;
    throw error;
  }
  return await verifySignature(bytes, signed, key);
}

/** An `https` origin in its one serialization: `https://host[:port]`, lower case, no default port, no path. */
export function isServiceOrigin(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.origin === text;
}

/** The origin of what a caller names as its account service, or null for what is no URL: a line's `service` is compared with this. */
function originOf(service: string): string | null {
  try {
    return new URL(service).origin;
  } catch {
    return null;
  }
}

/** `list` is a list id, or empty: what a line of an Ovis that followed no list holds. */
function lineJson(service: string, account: string, list: string, secret: string): string {
  return `{"v":1,"service":${JSON.stringify(service)},"account":${JSON.stringify(account)},"list":${JSON.stringify(list)},"secret":${JSON.stringify(secret)}}`;
}

function lineText(service: string, account: string, list: string, secret: string): string {
  return `${JOIN_LINE_PREFIX}${toBase64Url(utf8ToBytes(lineJson(service, account, list, secret)))}`;
}

/**
 * The longest service a line of this account and list has room for: the base64url of n bytes fits
 * JOIN_LINE_MAX_CHARS after the prefix exactly when n is at most 3/4 of that room, and the JSON holds the account,
 * the list and the secret besides the service. A longer service never fits, so the writer refuses it before it
 * parses it. A shorter one may still not fit once JSON escapes it: the writer measures the line it built too.
 */
function serviceRoom(account: string, list: string): number {
  return Math.floor(((JOIN_LINE_MAX_CHARS - JOIN_LINE_PREFIX.length) * 3) / 4) - lineJson("", account, list, "").length - SECRET_CHARS;
}

function secretBytes(d: Uint8Array, x: Uint8Array, y: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(JOIN_SECRET_BYTES);
  bytes.set(SECRET_HEAD);
  bytes.set(d, SECRET_HEAD.length);
  bytes.set(SECRET_MIDDLE, SECRET_HEAD.length + 32);
  bytes.set(x, POINT_AT + 1);
  bytes.set(y, POINT_AT + 33);
  return bytes;
}

function jwkPart(value: string | undefined): Uint8Array {
  const bytes = value === undefined ? null : canonicalBase64Url(value);
  if (bytes === null || bytes.length !== 32) refuse("secret", "The secret is not a P-256 private key");
  return bytes;
}

/**
 * The line for an invite: the service's origin, the account's id, a list id (null: none, as every line made now
 * has) and the invite's private key, which must be extractable. The secret's 138 bytes are built here from the key's
 * JWK, never taken from an engine's PKCS8 export, so every runtime writes the same line, and no line longer than
 * JOIN_LINE_MAX_CHARS. Refuses `line_malformed`; any other failure of WebCrypto is a fault and goes up as the runtime
 * threw it.
 */
export async function writeJoinLine(service: string, account: string, list: string | null, privateKey: CryptoKey): Promise<string> {
  const subtle = webCrypto();
  if (!isAccountId(account)) refuse("account", "account is an account's id: 1 to 64 of A-Z a-z 0-9 _ -");
  if (list !== null && !HEX_64.test(list)) refuse("list", "list is a list id: 64 of 0-9a-f, or none");
  const listText = list ?? "";
  if (service.length > serviceRoom(account, listText)) refuse("length", `A join line is at most ${JOIN_LINE_MAX_CHARS} characters`);
  if (!isServiceOrigin(service)) refuse("service", "service is an https origin");
  let jwk: JsonWebKey;
  try {
    jwk = await subtle.exportKey("jwk", privateKey);
  } catch (error) {
    if (error instanceof DOMException && error.name === "InvalidAccessError") refuse("not_extractable", "The invite's key is not extractable, so no line can carry it");
    throw error;
  }
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") refuse("secret", "The secret is not a P-256 private key");
  const d = jwkPart(jwk.d);
  if (!scalarInRange(d)) refuse("scalar", "The secret's private value is not from 1 to n-1 of P-256");
  const line = lineText(service, account, listText, toBase64Url(secretBytes(d, jwkPart(jwk.x), jwkPart(jwk.y))));
  if (line.length > JOIN_LINE_MAX_CHARS) refuse("length", `A join line is at most ${JOIN_LINE_MAX_CHARS} characters`);
  return line;
}

/**
 * The secret's bytes when they are the one PKCS8 form, measured before they are decoded; null for anything else. Nothing
 * here says whether the private value is in range or the point is its own.
 */
function secretForm(text: string): Uint8Array | null {
  if (text.length !== SECRET_CHARS) return null;
  const bytes = canonicalBase64Url(text);
  if (bytes === null || bytes.length !== JOIN_SECRET_BYTES) return null;
  const at = (fixed: Uint8Array, offset: number) => fixed.every((byte, index) => bytes[offset + index] === byte);
  return at(SECRET_HEAD, 0) && at(SECRET_MIDDLE, SECRET_HEAD.length + 32) ? bytes : null;
}

/**
 * A pasted line, read strictly: the prefix, at most JOIN_LINE_MAX_CHARS characters (measured before anything is
 * decoded), base64url in its one spelling, a JSON object with the five members, each in its form (`list` a list id
 * or empty), a private value from 1 to n-1, and the line written again from them equal to the line given. Then what
 * a caller may act on: a `service` that is the caller's own (`other_service` otherwise, so a line somebody else made
 * never sends a machine's proof or listing to an origin of their choosing), and no list (`needs_lists`: joining an
 * account that kept a signed list on the service's word alone would go around that list). Both are judged before the
 * secret is given to the runtime. Last, a secret that signs for the public point it carries. Refuses `line_malformed`
 * with a reason, and never with any part of the line. Throws (a fault, no refusal) without WebCrypto, and passes up
 * as it came any failure of WebCrypto other than its refusal of the secret's bytes as a key.
 */
export async function readJoinLine(line: string, reader: JoinLineReader): Promise<JoinLine> {
  const own = reader.service;
  const subtle = webCrypto();
  if (!line.startsWith(JOIN_LINE_PREFIX)) refuse("prefix", `A join line starts with ${JOIN_LINE_PREFIX}`);
  if (line.length > JOIN_LINE_MAX_CHARS) refuse("length", `A join line is at most ${JOIN_LINE_MAX_CHARS} characters`);
  const bytes = canonicalBase64Url(line.slice(JOIN_LINE_PREFIX.length)) ?? refuse("base64url", "The line is base64url in its one spelling after its prefix");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    value = undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) refuse("json", "The line holds a JSON object");
  const members = value as Record<string, unknown>;
  const names = Object.keys(members);
  if (names.length !== MEMBERS.length || !MEMBERS.every((name) => Object.hasOwn(members, name))) refuse("members", "The line has exactly v, service, account, list and secret");
  if (members.v !== 1) refuse("version", "v is 1");
  const { service, account, list, secret } = members;
  if (typeof service !== "string" || !isServiceOrigin(service)) refuse("service", "service is an https origin");
  if (typeof account !== "string" || !isAccountId(account)) refuse("account", "account is an account's id: 1 to 64 of A-Z a-z 0-9 _ -");
  if (typeof list !== "string" || !(list === "" || HEX_64.test(list))) refuse("list", "list is a list id: 64 of 0-9a-f, or empty");
  const pkcs8 = typeof secret === "string" ? secretForm(secret) : null;
  if (pkcs8 === null || typeof secret !== "string") refuse("secret", "The secret is not a P-256 private key in the line's one PKCS8 form");
  if (!scalarInRange(pkcs8.subarray(SECRET_HEAD.length, SECRET_HEAD.length + 32))) refuse("scalar", "The secret's private value is not from 1 to n-1 of P-256");
  if (lineText(service, account, list, secret) !== line) refuse("not_one_form", "The line is not in its one form");
  if (typeof own !== "string" || originOf(own) !== service) refuse("other_service", "This invite is for another account service than this one uses");
  if (list !== "") refuse("needs_lists", "This invite names a signed list, which Ovis no longer follows");
  const key = toBase64Url(new Uint8Array([...SPKI_HEAD, ...pkcs8.subarray(POINT_AT, POINT_AT + 65)]));
  let privateKey: CryptoKey;
  try {
    privateKey = await subtle.importKey("pkcs8", new Uint8Array(pkcs8), P256, false, ["sign"]);
  } catch (error) {
    if (error instanceof DOMException && error.name === "DataError") refuse("secret", "The secret's private value or public point is not a valid P-256 key");
    throw error;
  }
  const signature = new Uint8Array(await subtle.sign(SIGN, privateKey, new Uint8Array(PROBE)));
  if (!(await verifySignature(PROBE, signature, key))) refuse("secret", "The secret does not sign for the public point it carries");
  // The private key stays in this closure: it signs the redeem message of this line's account, and nothing a caller composes.
  const signRedeem = async (redeem: JoinLineRedeem): Promise<string> => {
    const { server_id, public_key, challenge_id } = redeem;
    const signed = inviteRedeemBytes({ account, server_id, public_key, challenge_id });
    return toBase64Url(new Uint8Array(await webCrypto().sign(SIGN, privateKey, signed)));
  };
  return Object.freeze({ service, account, key, signRedeem });
}

/**
 * A new invite, made where the line is shown: a fresh key pair, the line that carries its private key, and its
 * public key, which is all the account service is given. `list`: a list id for a line as an Ovis that followed its
 * account's signed list wrote it, which every reader refuses; null for every other line. Nothing keeps the private
 * key but the line. Refuses as writeJoinLine does.
 */
export async function newInvite(service: string, account: string, list: string | null): Promise<{ readonly line: string; readonly key: string }> {
  const pair = await webCrypto().generateKey(P256, true, ["sign", "verify"]);
  const line = await writeJoinLine(service, account, list, pair.privateKey);
  const spki = new Uint8Array(await webCrypto().exportKey("spki", pair.publicKey));
  return { line, key: toBase64Url(spki) };
}
