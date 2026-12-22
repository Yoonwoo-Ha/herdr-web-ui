/**
 * The keys of a resumed relay session: a client that lost its carrier proves on a new one that it holds a secret
 * from the session's first handshake, and both ends switch to traffic keys derived from that secret.
 *
 * The secret ratchets in two phases. The client replaces it when it takes an answer; the PC keeps the secret the
 * request verified under (the base) beside the ratcheted one (pending) until a record under the new keys, or a newer
 * request, shows which of the two the client holds. Every array that holds a secret, a MAC key or a traffic key has
 * one owner here, which zeroes it on every way out. Erasure is best effort: the runtime may have copied a buffer.
 *
 * Nothing in here reads a clock: the resume window, the confirm timer and the client's attempt deadline are the
 * callers' gates, applied before they call in.
 */
import { equalBytes } from "@noble/curves/utils.js";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import type { SecureChannel, SecureChannelEvents, Transport } from "./vendor/paseo-e2ee/e2ee.ts";
import { openKeyedSecureChannel } from "./vendor/paseo-e2ee/secure-channel.ts";

/** The request is authenticated and not newer than the last accepted one. */
export const RESUME_STALE_GENERATION = 4010;
/** Anything else: no such session, a tag no held secret verifies, impossible counts, a malformed message. */
export const RESUME_UNKNOWN_SESSION = 4011;
export type ResumeRefusalCode = typeof RESUME_STALE_GENERATION | typeof RESUME_UNKNOWN_SESSION;

export const MAX_RESUME_GENERATION = 0xffff_ffff;
export const MAX_RESUME_COUNT = (1n << 64n) - 1n;
export const RESUME_ID_BYTES = 16;
export const RESUME_NONCE_BYTES = 32;
const KEY_BYTES = 32;

const LABEL = "ovis-e2ee/resume/1";
const SECRET_INFO = utf8ToBytes(`${LABEL} secret`);
const ID_INFO = utf8ToBytes(`${LABEL} id`);
const REQUEST_MAC_INFO = utf8ToBytes(`${LABEL} request-mac`);
const ANSWER_MAC_INFO = utf8ToBytes(`${LABEL} answer-mac`);
const C2H_INFO = utf8ToBytes(`${LABEL} key c2h`);
const H2C_INFO = utf8ToBytes(`${LABEL} key h2c`);
const RATCHET_INFO = utf8ToBytes(`${LABEL} ratchet`);
const REQUEST_TAG_LABEL = utf8ToBytes(`${LABEL} request`);
const ANSWER_TAG_LABEL = utf8ToBytes(`${LABEL} answer`);
const EMPTY = new Uint8Array(0);
const SEPARATOR = Uint8Array.of(0);

const REFUSAL_REASONS: Record<ResumeRefusalCode, string> = {
  [RESUME_STALE_GENERATION]: "stale_generation",
  [RESUME_UNKNOWN_SESSION]: "unknown_session",
};

export type RandomBytes = (length: number) => Uint8Array;

/** HKDF-SHA256 (RFC 5869); the pseudorandom key between its two steps is zeroed. */
function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
  const prk = extract(sha256, ikm, salt);
  try {
    return expand(sha256, prk, info, length);
  } finally {
    prk.fill(0);
  }
}

/** Runs `build`, which passes each output it makes through `keep`; when it throws, every output kept so far is zeroed. */
function outputs<T>(build: (keep: (bytes: Uint8Array) => Uint8Array) => T): T {
  const made: Uint8Array[] = [];
  try {
    return build((bytes) => {
      made.push(bytes);
      return bytes;
    });
  } catch (error) {
    for (const bytes of made) bytes.fill(0);
    throw error;
  }
}

function sized(bytes: Uint8Array, length: number, what: string): Uint8Array {
  if (bytes.byteLength !== length) throw new RangeError(`${what} must be ${length} bytes`);
  return bytes;
}

function u32be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > MAX_RESUME_GENERATION) throw new RangeError("generation out of range");
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function u64be(value: bigint): Uint8Array {
  if (value < 0n || value > MAX_RESUME_COUNT) throw new RangeError("count out of range");
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
}

export interface ResumeRoot {
  /** RS, the first resume secret. */
  secret: Uint8Array;
  /** RID, the session's public id. */
  rid: Uint8Array;
}

/**
 * The first resume secret and the session id, from the split's resume key `ask` and the handshake's channel binding.
 * `ask` is zeroed, whether this returns or throws.
 */
export function deriveResumeRoot(ask: Uint8Array, bind: Uint8Array): ResumeRoot {
  try {
    sized(ask, KEY_BYTES, "resume key");
    sized(bind, KEY_BYTES, "channel binding");
    return outputs((keep) => ({
      secret: keep(hkdf(ask, bind, SECRET_INFO, KEY_BYTES)),
      rid: keep(hkdf(ask, bind, ID_INFO, RESUME_ID_BYTES)),
    }));
  } finally {
    ask.fill(0);
  }
}

export interface ResumeMacKeys {
  /** Kreq: tags the client's requests. */
  request: Uint8Array;
  /** Kans: tags the PC's answers. */
  answer: Uint8Array;
}

export function deriveMacKeys(secret: Uint8Array): ResumeMacKeys {
  sized(secret, KEY_BYTES, "resume secret");
  return outputs((keep) => ({
    request: keep(hkdf(secret, EMPTY, REQUEST_MAC_INFO, KEY_BYTES)),
    answer: keep(hkdf(secret, EMPTY, ANSWER_MAC_INFO, KEY_BYTES)),
  }));
}

export interface GenerationKeys {
  /** K_c2h(g): the records the client sends on the resumed carrier. */
  c2h: Uint8Array;
  /** K_h2c(g): the records the PC sends on it. */
  h2c: Uint8Array;
  /** RS': the secret that replaces `secret` once this resume takes effect. */
  next: Uint8Array;
}

/** The traffic keys of an accepted resume of generation `gen`, and the ratcheted secret, from the lane's and the PC's nonces. */
export function deriveGeneration(secret: Uint8Array, gen: number, clientNonce: Uint8Array, pcNonce: Uint8Array): GenerationKeys {
  sized(secret, KEY_BYTES, "resume secret");
  const salt = concatBytes(sized(clientNonce, RESUME_NONCE_BYTES, "client nonce"), sized(pcNonce, RESUME_NONCE_BYTES, "PC nonce"));
  const g = u32be(gen);
  return outputs((keep) => ({
    c2h: keep(hkdf(secret, salt, concatBytes(C2H_INFO, g), KEY_BYTES)),
    h2c: keep(hkdf(secret, salt, concatBytes(H2C_INFO, g), KEY_BYTES)),
    next: keep(hkdf(secret, salt, concatBytes(RATCHET_INFO, g), KEY_BYTES)),
  }));
}

/** The tag of an `e2ee_resume`, under the client's current Kreq. */
export function requestTag(requestKey: Uint8Array, rid: Uint8Array, gen: number, clientNonce: Uint8Array,
  received: bigint, submitted: bigint): Uint8Array {
  return hmac(sha256, sized(requestKey, KEY_BYTES, "request MAC key"), concatBytes(
    REQUEST_TAG_LABEL, SEPARATOR, sized(rid, RESUME_ID_BYTES, "session id"), u32be(gen),
    sized(clientNonce, RESUME_NONCE_BYTES, "client nonce"), u64be(received), u64be(submitted)));
}

/** The tag of an `e2ee_resumed`, under the Kans of the secret the request verified under. */
export function answerTag(answerKey: Uint8Array, rid: Uint8Array, gen: number, clientNonce: Uint8Array, pcNonce: Uint8Array,
  received: bigint, submitted: bigint): Uint8Array {
  return hmac(sha256, sized(answerKey, KEY_BYTES, "answer MAC key"), concatBytes(
    ANSWER_TAG_LABEL, SEPARATOR, sized(rid, RESUME_ID_BYTES, "session id"), u32be(gen),
    sized(clientNonce, RESUME_NONCE_BYTES, "client nonce"), sized(pcNonce, RESUME_NONCE_BYTES, "PC nonce"),
    u64be(received), u64be(submitted)));
}

export interface ResumeRequest {
  rid: Uint8Array;
  gen: number;
  /** Nc, the lane's nonce. */
  nonce: Uint8Array;
  received: bigint;
  submitted: bigint;
  tag: Uint8Array;
}

export interface ResumeAnswer {
  gen: number;
  /** Nh, the PC's nonce. */
  nonce: Uint8Array;
  received: bigint;
  submitted: bigint;
  tag: Uint8Array;
}

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Base64url without padding. */
export function toBase64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((bytes.length - i) * 8) / 6));
    for (let c = 0; c < chars; c++) out += BASE64URL[(chunk >> (18 - 6 * c)) & 63];
  }
  return out;
}

/** Exactly `length` bytes from canonical unpadded base64url, or null: another length, another alphabet, or stray bits. */
function fromBase64url(text: unknown, length: number): Uint8Array | null {
  if (typeof text !== "string" || text.length !== Math.ceil((length * 8) / 6)) return null;
  const out = new Uint8Array(length);
  let bits = 0;
  let value = 0;
  let at = 0;
  for (const char of text) {
    const digit = BASE64URL.indexOf(char);
    if (digit < 0) return null;
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (value >> bits) & 0xff;
      value &= (1 << bits) - 1;
    }
  }
  return value === 0 ? out : null;
}

/** A count: a decimal string with no sign and no leading zero, read as an exact integer up to 2^64-1. */
function count(text: unknown): bigint | null {
  if (typeof text !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/.test(text)) return null;
  const value = BigInt(text);
  return value <= MAX_RESUME_COUNT ? value : null;
}

function generation(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_RESUME_GENERATION ? value : null;
}

const WHITESPACE = /[ \t\n\r]*/y;
const STRING_TOKEN = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
const NUMBER_TOKEN = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;

/**
 * The members of a flat JSON object, read from its text rather than through JSON.parse, which keeps only the last of
 * two members of one name and rounds a number to the nearest double. A value is a string, or a number written as a
 * plain non-negative integer of at most 15 digits, below 2^53 and so read exactly. Null for anything else: a name given twice, a
 * fraction, an exponent, a sign, a nested value, a literal.
 */
function members(text: string): Map<string, string | number> | null {
  const found = new Map<string, string | number>();
  let at = 0;
  const token = (pattern: RegExp): string | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) return null;
    at = pattern.lastIndex;
    return match[0];
  };
  const punctuation = (char: string): boolean => {
    token(WHITESPACE);
    if (text[at] !== char) return false;
    at += 1;
    return true;
  };
  if (!punctuation("{")) return null;
  if (!punctuation("}")) {
    do {
      token(WHITESPACE);
      const name = token(STRING_TOKEN);
      if (name === null) return null;
      const key = JSON.parse(name) as string;
      if (found.has(key) || !punctuation(":")) return null;
      token(WHITESPACE);
      const value = token(STRING_TOKEN);
      if (value !== null) {
        found.set(key, JSON.parse(value) as string);
        continue;
      }
      const number = token(NUMBER_TOKEN);
      if (number === null || !/^(?:0|[1-9][0-9]{0,14})$/.test(number)) return null;
      found.set(key, Number(number));
    } while (punctuation(","));
    if (!punctuation("}")) return null;
  }
  token(WHITESPACE);
  return at === text.length ? found : null;
}

/** The members of a JSON text with exactly `keys`, each once, `type` and `v` 1, or null. */
function fields(text: string, type: string, keys: readonly string[]): Record<string, unknown> | null {
  const found = members(text);
  if (!found || found.size !== keys.length || !keys.every((key) => found.has(key))) return null;
  return found.get("type") === type && found.get("v") === 1 ? Object.fromEntries(found) : null;
}

const REQUEST_KEYS = ["type", "v", "rid", "gen", "nonce", "received", "submitted", "tag"] as const;
const ANSWER_KEYS = ["type", "v", "gen", "nonce", "received", "submitted", "tag"] as const;
const REFUSAL_KEYS = ["type", "v", "code", "reason"] as const;

export function encodeResumeRequest(request: ResumeRequest): string {
  return JSON.stringify({
    type: "e2ee_resume", v: 1, rid: toBase64url(request.rid), gen: request.gen, nonce: toBase64url(request.nonce),
    received: request.received.toString(), submitted: request.submitted.toString(), tag: toBase64url(request.tag),
  });
}

export function parseResumeRequest(text: string): ResumeRequest | null {
  const record = fields(text, "e2ee_resume", REQUEST_KEYS);
  if (!record) return null;
  const rid = fromBase64url(record["rid"], RESUME_ID_BYTES);
  const gen = generation(record["gen"]);
  const nonce = fromBase64url(record["nonce"], RESUME_NONCE_BYTES);
  const received = count(record["received"]);
  const submitted = count(record["submitted"]);
  const tag = fromBase64url(record["tag"], KEY_BYTES);
  if (!rid || gen === null || !nonce || received === null || submitted === null || !tag) return null;
  return { rid, gen, nonce, received, submitted, tag };
}

export function encodeResumeAnswer(answer: ResumeAnswer): string {
  return JSON.stringify({
    type: "e2ee_resumed", v: 1, gen: answer.gen, nonce: toBase64url(answer.nonce),
    received: answer.received.toString(), submitted: answer.submitted.toString(), tag: toBase64url(answer.tag),
  });
}

export function parseResumeAnswer(text: string): ResumeAnswer | null {
  const record = fields(text, "e2ee_resumed", ANSWER_KEYS);
  if (!record) return null;
  const gen = generation(record["gen"]);
  const nonce = fromBase64url(record["nonce"], RESUME_NONCE_BYTES);
  const received = count(record["received"]);
  const submitted = count(record["submitted"]);
  const tag = fromBase64url(record["tag"], KEY_BYTES);
  if (gen === null || !nonce || received === null || submitted === null || !tag) return null;
  return { gen, nonce, received, submitted, tag };
}

export function encodeResumeRefusal(code: ResumeRefusalCode): string {
  return JSON.stringify({ type: "e2ee_resume_refused", v: 1, code, reason: REFUSAL_REASONS[code] });
}

export function parseResumeRefusal(text: string): ResumeRefusalCode | null {
  const record = fields(text, "e2ee_resume_refused", REFUSAL_KEYS);
  const code = record?.["code"];
  if (code !== RESUME_STALE_GENERATION && code !== RESUME_UNKNOWN_SESSION) return null;
  return record?.["reason"] === REFUSAL_REASONS[code] ? code : null;
}

/** This end's counts of mux frames: sent and acknowledged by the peer, sent, and received. */
export interface ResumeCounts {
  acknowledged: bigint;
  received: bigint;
  submitted: bigint;
}

/** The peer received at least what this end saw acknowledged and at most what it sent, and sent at least what this end received. */
export function countsPossible(peer: { received: bigint; submitted: bigint }, own: ResumeCounts): boolean {
  return own.acknowledged <= peer.received && peer.received <= own.submitted && peer.submitted >= own.received;
}

class Secret {
  private constructor(readonly secret: Uint8Array, readonly macs: ResumeMacKeys) {}

  /** Takes ownership of `secret`, which is zeroed if its MAC keys cannot be derived. */
  static of(secret: Uint8Array): Secret {
    try {
      return new Secret(secret, deriveMacKeys(secret));
    } catch (error) {
      secret.fill(0);
      throw error;
    }
  }

  wipe(): void {
    this.secret.fill(0);
    this.macs.request.fill(0);
    this.macs.answer.fill(0);
  }
}

/**
 * The two traffic keys of one resumed carrier, as an opaque handle with one owner at a time: the handle until `open()`,
 * then the channel's cipher states. Nothing hands the raw keys out.
 */
export class ResumeTrafficKeys {
  #c2h: Uint8Array | null;
  #h2c: Uint8Array | null;
  #channel: SecureChannel | null = null;
  #opening = false;
  #retiredWhileOpening = false;

  /** Made only in this module, from keys it derived: `MINT` is not exported. */
  constructor(mint: typeof MINT, c2h: Uint8Array, h2c: Uint8Array) {
    if (mint !== MINT) throw new Error("resume traffic keys are made only by a resume");
    this.#c2h = c2h;
    this.#h2c = h2c;
  }

  /**
   * Opens the carrier's protected channel on these keys, oriented for `role`, once. The options are read first, so a
   * getter that throws leaves the handle as it was. Then the handle is spent, so another open throws whether this one
   * opened or failed; when it fails, both keys are zeroed. When the carrier is retired while the channel binds its
   * transport (a callback setter that ends the session), the channel is closed and this throws.
   */
  open(transport: Transport, options: { role: "client" | "daemon"; binaryCiphertext: boolean; events?: SecureChannelEvents }): SecureChannel {
    const { role, binaryCiphertext, events } = options;
    const c2h = this.#c2h;
    const h2c = this.#h2c;
    if (!c2h || !h2c) throw new Error("resume keys already installed or wiped");
    this.#c2h = null;
    this.#h2c = null;
    const [sendKey, receiveKey] = role === "client" ? [c2h, h2c] : [h2c, c2h];
    this.#opening = true;
    let channel: SecureChannel;
    try {
      // A record the transport hands over while it binds, after a retirement, is dropped undecrypted.
      channel = openKeyedSecureChannel(transport, { role, binaryCiphertext, ...(events === undefined ? {} : { events }), sendKey, receiveKey,
        cancelled: () => this.#retiredWhileOpening });
    } finally {
      this.#opening = false;
    }
    if (this.#retiredWhileOpening) {
      channel.close();
      throw new Error("resume carrier retired while its channel opened");
    }
    this.#channel = channel;
    return channel;
  }

  /**
   * The carrier is given up or retired: keys not installed yet are zeroed, and the channel that holds them is let go,
   * then closed, which clears the keys its cipher states use now, rekeyed or not, and runs its close callbacks. A
   * retirement while `open()` runs is kept, and that open closes its channel.
   */
  wipe(): void {
    if (this.#opening) this.#retiredWhileOpening = true;
    const channel = this.#channel;
    this.#channel = null;
    this.#c2h?.fill(0);
    this.#h2c?.fill(0);
    this.#c2h = null;
    this.#h2c = null;
    channel?.close();
  }
}

const MINT: unique symbol = Symbol("resume traffic keys");

/** What the PC accepted on one carrier: the answer to send, the carrier's keys, and the request bytes it answers. */
export class AcceptedResume {
  private request: string | null;
  private gone = false;

  constructor(readonly gen: number, request: string, readonly answer: string, readonly keys: ResumeTrafficKeys) {
    this.request = request;
  }

  /**
   * The same answer bytes for the same request bytes, while the resume is not confirmed and its carrier not retired:
   * no derivation, no nonce and no change of state. Null for anything else.
   */
  repeat(text: string): string | null {
    return this.request !== null && text === this.request ? this.answer : null;
  }

  /** The resume was confirmed: the request bytes are no longer kept, and the keys stay in use. */
  settle(): void {
    this.request = null;
  }

  get retired(): boolean {
    return this.gone;
  }

  /**
   * The carrier is retired: its keys are wiped and the request bytes dropped. Nothing else changes; in particular it
   * can no longer be confirmed, and both candidates stay.
   */
  retire(): void {
    this.gone = true;
    this.request = null;
    this.keys.wipe();
  }
}

/** A refusal's `ended` says that the session is over once the call returns, whether this call or an earlier one ended it. */
export type ResumeAcceptance =
  | { kind: "accepted"; resume: AcceptedResume; under: "base" | "pending" }
  | { kind: "refused"; code: ResumeRefusalCode; text: string; ended: boolean };

/**
 * The PC's resume secrets of one session: `{ base, pending, accepted }`. `base` is the secret the last accepted
 * request verified under, `pending` the secret that accept ratcheted to; the client holds exactly one of the two.
 * `accepted`, the highest accepted generation, only rises, and only on a request whose tag verified.
 */
export class ResumeCandidates {
  private base: Secret | null;
  private pending: Secret | null = null;
  private carrier: AcceptedResume | null = null;
  private acceptedGen = 0;
  /** Counts the changes of state, so that an accept can tell that a caller's callback changed the session under it. */
  private transitions = 0;

  /** Takes ownership of both arrays of `root`. */
  constructor(private readonly root: ResumeRoot, private readonly random: RandomBytes = randomBytes) {
    this.base = Secret.of(root.secret);
  }

  /** Zeroes `ask`. */
  static fromHandshake(ask: Uint8Array, bind: Uint8Array, random?: RandomBytes): ResumeCandidates {
    const root = deriveResumeRoot(ask, bind);
    try {
      return new ResumeCandidates(root, random);
    } catch (error) {
      root.rid.fill(0);
      throw error;
    }
  }

  get rid(): Uint8Array {
    return this.root.rid;
  }

  get accepted(): number {
    return this.acceptedGen;
  }

  get ended(): boolean {
    return this.base === null;
  }

  /**
   * Handles an `e2ee_resume` text. A refusal changes nothing, except that impossible counts under a valid tag end the
   * session. An accept settles the candidates by the secret the tag verified under, retires the carrier of the previous
   * accept, and ratchets: the answer and its keys come from that secret, and the ratcheted one becomes `pending`.
   */
  accept(text: string, own: ResumeCounts): ResumeAcceptance {
    // One transaction: whatever throws, the caller's callbacks and the random source included, ends the session.
    try {
      // The caller's counts are read once, here, and never again.
      return this.judge(text, { acknowledged: own.acknowledged, received: own.received, submitted: own.submitted });
    } catch (error) {
      this.end();
      throw error;
    }
  }

  /** One accept, on a snapshot of the caller's counts. */
  private judge(text: string, own: Readonly<ResumeCounts>): ResumeAcceptance {
    const request = parseResumeRequest(text);
    for (;;) {
      if (!this.base) return refused(RESUME_UNKNOWN_SESSION, true);
      if (!request || !equalBytes(request.rid, this.root.rid)) return refused(RESUME_UNKNOWN_SESSION);
      const verified = this.verifiedUnder(request);
      if (!verified) return refused(RESUME_UNKNOWN_SESSION);
      if (request.gen <= this.acceptedGen) return refused(RESUME_STALE_GENERATION);
      if (!countsPossible(request, own)) {
        this.end();
        return refused(RESUME_UNKNOWN_SESSION, true);
      }
      // The random source is the caller's and may change this session; if it did, the request is judged again.
      const before = this.transitions;
      // A copy, not .slice(): on a Node Buffer that is a view of the source's memory.
      const pcNonce = new Uint8Array(this.random(RESUME_NONCE_BYTES));
      if (this.transitions !== before) continue;
      const { under, held: base } = verified;
      const made = this.derive(request, text, base, own, pcNonce);
      // The whole transition is committed before anything outside runs. The candidate the tag did not verify under
      // is the one the client does not hold.
      const previous = this.carrier;
      (under === "pending" ? this.base : this.pending)?.wipe();
      this.base = base;
      this.pending = made.pending;
      this.carrier = made.resume;
      this.acceptedGen = request.gen;
      this.transitions += 1;
      // Closing the previous carrier runs its close callbacks, which may end this session or accept a newer request.
      previous?.retire();
      if (this.carrier !== made.resume) return refused(this.ended ? RESUME_UNKNOWN_SESSION : RESUME_STALE_GENERATION, this.ended);
      return { kind: "accepted", resume: made.resume, under };
    }
  }

  /** The new pending candidate and what is accepted on the carrier; what it made so far is zeroed when it throws. */
  private derive(request: ResumeRequest, text: string, base: Secret, own: Readonly<ResumeCounts>, nonce: Uint8Array): { pending: Secret; resume: AcceptedResume } {
    const pcNonce = sized(nonce, RESUME_NONCE_BYTES, "PC nonce");
    const keys = deriveGeneration(base.secret, request.gen, request.nonce, pcNonce);
    let pending: Secret | null = null;
    try {
      pending = Secret.of(keys.next);
      const answer = encodeResumeAnswer({
        gen: request.gen, nonce: pcNonce, received: own.received, submitted: own.submitted,
        tag: answerTag(base.macs.answer, this.root.rid, request.gen, request.nonce, pcNonce, own.received, own.submitted),
      });
      return { pending, resume: new AcceptedResume(request.gen, text, answer, new ResumeTrafficKeys(MINT, keys.c2h, keys.h2c)) };
    } catch (error) {
      keys.c2h.fill(0);
      keys.h2c.fill(0);
      pending?.wipe();
      throw error;
    }
  }

  /**
   * The first record under the accepted carrier's keys arrived: the client holds the pending secret. The base is
   * zeroed and the pending one is the session's one secret. The confirmed carrier, with its key handle, is handed to
   * the caller (one owner at a time): its live channel is the session's now, and nothing here retires it again, not
   * `end()` and not a later accept. False, and nothing changes, for anything but the latest accept that is still
   * unconfirmed.
   */
  confirm(resume: AcceptedResume): boolean {
    if (resume !== this.carrier || resume.retired || !this.pending || !this.base) return false;
    this.transitions += 1;
    this.base.wipe();
    this.base = this.pending;
    this.pending = null;
    this.carrier = null;
    resume.settle();
    return true;
  }

  /**
   * The session ended, for any reason, its deadline among them: every secret, MAC key, the id and the keys of a carrier
   * still accepted here are zeroed; a confirmed carrier was handed off (`confirm()`) and is its owner's to retire. The
   * session is ended before the carrier is closed, so a close callback that throws leaves nothing behind.
   */
  end(): void {
    const { base, pending, carrier } = this;
    this.transitions += 1;
    this.base = null;
    this.pending = null;
    this.carrier = null;
    base?.wipe();
    pending?.wipe();
    this.root.rid.fill(0);
    carrier?.retire();
  }

  /** Pending first, then base, each compared in constant time. */
  private verifiedUnder(request: ResumeRequest): { under: "base" | "pending"; held: Secret } | null {
    const matches = (held: Secret | null): held is Secret => held !== null && equalBytes(request.tag,
      requestTag(held.macs.request, this.root.rid, request.gen, request.nonce, request.received, request.submitted));
    if (matches(this.pending)) return { under: "pending", held: this.pending };
    return matches(this.base) ? { under: "base", held: this.base } : null;
  }
}

function refused(code: ResumeRefusalCode, ended = false): ResumeAcceptance {
  return { kind: "refused", code, text: encodeResumeRefusal(code), ended };
}

export type ResumeTake =
  | { kind: "resumed"; keys: ResumeTrafficKeys; answer: ResumeAnswer }
  | { kind: "refused"; reason: "malformed" | "generation" | "tag" | "counts" | "ended" | "superseded" };

/** The client's resume secret of one session, and its attempts. */
export class ResumeClient {
  private held: Secret | null;
  private lastGen = 0;
  private current: ResumeAttempt | null = null;

  /** Takes ownership of both arrays of `root`. */
  constructor(private readonly root: ResumeRoot, private readonly random: RandomBytes = randomBytes) {
    this.held = Secret.of(root.secret);
  }

  /** Zeroes `ask`. */
  static fromHandshake(ask: Uint8Array, bind: Uint8Array, random?: RandomBytes): ResumeClient {
    const root = deriveResumeRoot(ask, bind);
    try {
      return new ResumeClient(root, random);
    } catch (error) {
      root.rid.fill(0);
      throw error;
    }
  }

  get rid(): Uint8Array {
    return this.root.rid;
  }

  /** The next attempt, one generation above the last, which leaves every earlier attempt. Null once ended or out of generations. */
  attempt(): ResumeAttempt | null {
    if (!this.held || this.lastGen >= MAX_RESUME_GENERATION) return null;
    this.lastGen += 1;
    this.current = new ResumeAttempt(this, this.lastGen);
    return this.current;
  }

  /** The session ended, or is not resumable: the secret, its MAC keys and the id are zeroed. */
  end(): void {
    this.held?.wipe();
    this.held = null;
    this.current = null;
    this.root.rid.fill(0);
  }

  /** @internal The request of a new lane of `attempt`. */
  request(attempt: ResumeAttempt, counts: { received: bigint; submitted: bigint }): { text: string; nonce: Uint8Array } {
    this.usable(attempt);
    // The counts are read once and the draw copied at once: the same values are signed and sent, and a source that
    // reuses its buffer cannot change this lane's nonce later. new Uint8Array copies; a Node Buffer's .slice() would not.
    const received = counts.received;
    const submitted = counts.submitted;
    const nonce = new Uint8Array(sized(this.random(RESUME_NONCE_BYTES), RESUME_NONCE_BYTES, "client nonce"));
    // The getters and the random source are the caller's: the attempt must still be usable after them.
    const held = this.usable(attempt);
    const tag = requestTag(held.macs.request, this.root.rid, attempt.gen, nonce, received, submitted);
    return { text: encodeResumeRequest({ rid: this.root.rid, gen: attempt.gen, nonce, received, submitted, tag }), nonce };
  }

  /**
   * @internal Takes an answer for `attempt` on the lane whose nonce is `nonce`. A call for an attempt that cannot take
   * one throws before anything is read. The rest is one transaction: whatever throws ends the client.
   */
  take(attempt: ResumeAttempt, nonce: Uint8Array, text: string, own: ResumeCounts): ResumeTake {
    this.usable(attempt);
    try {
      // The caller's counts are read once, here; their getters may end the client or take this attempt's answer.
      const counts: ResumeCounts = { acknowledged: own.acknowledged, received: own.received, submitted: own.submitted };
      const held = this.held;
      if (!held) return { kind: "refused", reason: "ended" };
      if (attempt !== this.current || attempt.taken) return { kind: "refused", reason: "superseded" };
      const answer = parseResumeAnswer(text);
      if (!answer) return { kind: "refused", reason: "malformed" };
      if (answer.gen !== attempt.gen) return { kind: "refused", reason: "generation" };
      const expected = answerTag(held.macs.answer, this.root.rid, attempt.gen, nonce, answer.nonce, answer.received, answer.submitted);
      if (!equalBytes(answer.tag, expected)) return { kind: "refused", reason: "tag" };
      if (!countsPossible(answer, counts)) return { kind: "refused", reason: "counts" };
      attempt.markTaken();
      const keys = deriveGeneration(held.secret, attempt.gen, nonce, answer.nonce);
      let next: Secret;
      try {
        next = Secret.of(keys.next);
      } catch (error) {
        keys.c2h.fill(0);
        keys.h2c.fill(0);
        throw error;
      }
      held.wipe();
      this.held = next;
      return { kind: "resumed", keys: new ResumeTrafficKeys(MINT, keys.c2h, keys.h2c), answer };
    } catch (error) {
      this.end();
      throw error;
    }
  }

  private usable(attempt: ResumeAttempt): Secret {
    if (!this.held) throw new Error("resume session ended");
    if (attempt !== this.current) throw new Error("not the current resume attempt");
    if (attempt.taken) throw new Error("resume attempt already took an answer");
    return this.held;
  }
}

/** One attempt: one generation, with a request of its own on each lane, and at most one answer taken on one lane. */
export class ResumeAttempt {
  private took = false;

  constructor(private readonly client: ResumeClient, readonly gen: number) {}

  get taken(): boolean {
    return this.took;
  }

  /** A lane of this attempt, with a fresh nonce and the request it sends. Throws once the attempt took an answer or is left. */
  lane(counts: { received: bigint; submitted: bigint }): ResumeLane {
    return new ResumeLane(this.client, this, counts);
  }

  /** @internal */
  markTaken(): void {
    this.took = true;
  }
}

export class ResumeLane {
  readonly request: string;
  private readonly nonce: Uint8Array;

  constructor(private readonly client: ResumeClient, private readonly attempt: ResumeAttempt,
    counts: { received: bigint; submitted: bigint }) {
    const made = client.request(attempt, counts);
    this.request = made.text;
    this.nonce = made.nonce;
  }

  /**
   * The client's step on an `e2ee_resumed` that arrived on this lane, as one call: it verifies the answer against this
   * lane's nonce and `own` counts, derives the carrier's two keys, makes the ratcheted secret the client's secret and
   * zeroes the old one. A refusal changes nothing. Throws for an attempt that already took an answer, on any lane, or
   * that a newer attempt replaced: it never runs twice for one attempt.
   */
  take(text: string, own: ResumeCounts): ResumeTake {
    return this.client.take(this.attempt, this.nonce, text, own);
  }
}
