/** What every usage provider reads with: the context it is given, the sign-in and reading shapes, capped reads and the JSON request. */
import { closeSync, lstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import type { UsageCredits, UsageFailure, UsageProviderId, UsageResets, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import type { RecordedSource } from "./usage-recorded.ts";

const REQUEST_TIMEOUT_MS = 15_000;

/** the most a credential file, a command's output or a provider's answer may hold; more is unreadable */
export const MAX_READ_BYTES = 1024 * 1024;

export type KeychainRead = { status: "found"; value: string } | { status: "missing" } | { status: "locked" };

export interface UsageContext {
  home: string;
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  fetch(url: string, init: RequestInit): Promise<Response>;
  keychain(service: string, account?: string): Promise<KeychainRead>;
  run(argv: string[], timeoutMs?: number, signal?: AbortSignal): Promise<string | null>;
  has(command: string): boolean;
  /** Resolve a newly installed CLI and the PATH required by its interpreter. */
  find?(command: string): Promise<{ executable: string; path: string } | null>;
  now(): number;
}

export interface UsageAccount {
  id: string;
  label: string | null;
  /** Previous identifier for matching hidden/removed preferences after an identity becomes issuer-scoped. */
  legacyId?: string;
  /** When true, key by credential place (`id@hash`) so workspace-only or ambiguous claims stay local. */
  localOnly?: true;
  /** With `localOnly`: the id or the label says which person it is, and not only a workspace or what somebody called the row. */
  person?: true;
}

export type Account = UsageAccount;

export interface SignIn {
  token: string;
  expiresAt: number | null;
  plan?: string | null;
  /** Kimi: the regional API base this credential belongs to */
  baseUrl?: string;
  chatgptAccount?: string | null;
  fallbacks?: string[];
  account?: Account | null | undefined;
  /** Copilot: found only through the GitHub CLI, never signed in to Copilot in an editor */
  cliOnly?: boolean;
  /** Copilot: named editor accounts to match when an older CLI cannot identify its token */
  editorAccounts?: string[];
  /**
   * OpenCode: set for an OAuth sign-in alone, the console workspace its Go limits are asked for; null
   * when it names none, or a console other than opencode.ai, so nothing is asked with its token.
   */
  opencodeOrg?: string | null;
  /** Devin: the seat-management endpoint the key was issued against, from its credentials.toml. */
  devinServer?: string;
}

export type Found = { source: string; home?: CredentialHome } & (SignIn | { locked: true; account?: Account | null });

/** A tag, not a source string: a configured directory may well be named `default` or `keychain`. */
export type CredentialHome = { readonly kind: "default" } | { readonly kind: "dir"; readonly dir: string };

export interface Reading {
  plan: string | null;
  windows: UsageWindow[];
  resets?: UsageResets | null;
  credits?: UsageCredits | null;
  account?: Account | null;
  checkedAt?: number;
  /** a local reading that still describes every window it named: taken before the provider is asked */
  current?: boolean;
}

export interface UsageProvider {
  id: UsageProviderId;
  signIns(ctx: UsageContext): Promise<Found[]>;
  /** A token-free reading matched to this sign-in; checked before endpoint expiry/backoff gates. */
  readLocal?(ctx: UsageContext, signIn: SignIn): Reading | null;
  read(ctx: UsageContext, signIn: SignIn, knownAccount?: Account | null): Promise<Reading | null>;
  /** Drop what the provider kept of its reads, as its sign-ins are looked up anew (UsageService.invalidate). */
  forget?(ctx: UsageContext): void;
  /**
   * The tools on this PC that keep a record of this provider's limits for a sign-in of their own (usage-recorded.ts):
   * read for what they recorded, never for that sign-in.
   */
  recorded?: readonly RecordedSource[];
}

/** A read that failed in a way the meter names (packages/protocol/usage.ts UsageFailure). */
export class UsageFailed extends Error {
  constructor(readonly failure: UsageFailure, message: string) {
    super(message);
  }
}

export class UsageHttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number | null) {
    super(`HTTP ${status}`);
  }
}

export type Json = Record<string, unknown>;

export const record = (value: unknown): Json => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

export const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

/** a number, or a proto-JSON int64 (sent as a string) */
export const number = (value: unknown): number | null => {
  const parsed = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
};

export const percent = (value: number): number => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

export function parseJson(source: string | null): unknown {
  if (source === null) return null;
  try { return JSON.parse(source); } catch { return null; }
}

export function readText(path: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(MAX_READ_BYTES + 1);
    let size = 0;
    for (let read = 1; read > 0 && size <= MAX_READ_BYTES; size += read) read = readSync(fd, buffer, size, buffer.length - size, null);
    return size > MAX_READ_BYTES ? null : buffer.toString("utf8", 0, size);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function readCapped(stream: ReadableStream<Uint8Array> | null): Promise<string | null> {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_READ_BYTES) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function isoTime(value: unknown): string | null {
  const n = number(value);
  if (n !== null && n > 0) return new Date(n < 1e12 ? n * 1000 : n).toISOString();
  const s = text(value);
  if (!s) return null;
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

export function epochMs(value: unknown): number | null {
  const iso = isoTime(value);
  return iso === null ? null : Date.parse(iso);
}

function retryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

export async function requestJson(ctx: UsageContext, url: string, init: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Json> {
  const host = new URL(url).host;
  // the time allowed ran out (AbortSignal.timeout), else the connection itself failed (DNS, refused, dropped)
  const unreachable = (error: unknown) => error instanceof UsageFailed ? error : new UsageFailed(
    error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network", `${host}: ${error instanceof Error ? error.message : String(error)}`);
  let response: Response;
  try { response = await ctx.fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); } catch (error) { throw unreachable(error); }
  if (!response.ok) {
    await response.body?.cancel();
    throw new UsageHttpError(response.status, retryAfter(response.headers.get("retry-after")));
  }
  let body: string | null;
  try { body = await readCapped(response.body); } catch (error) { throw unreachable(error); }
  if (body === null) throw new UsageFailed("bad_response", `${host} answered more than ${MAX_READ_BYTES} bytes`);
  try { return record(JSON.parse(body)); } catch { throw new UsageFailed("bad_response", `${host} answered something other than JSON`); }
}

export const FRESH_MS = 5 * 60_000;
export const USER_AGENT = "ovis";

/**
 * The ~/.claude-* or ~/.codex-* config dirs in `home`: each a folder, or the user's own link to a folder of theirs, kept
 * by the link's path, as Claude Code names a config dir's keychain item after the CLAUDE_CONFIG_DIR it was given.
 */
export function siblingDirs(home: string, prefix: string): string[] {
  try {
    return readdirSync(home, { withFileTypes: true })
      .filter((entry) => entry.name.startsWith(prefix) && (entry.isDirectory() || (entry.isSymbolicLink() && ownLinkedFolder(join(home, entry.name)))))
      .map((entry) => join(home, entry.name))
      .sort();
  } catch {
    return [];
  }
}

function ownLinkedFolder(path: string): boolean {
  const own = (uid: number) => process.getuid === undefined || uid === process.getuid();
  try {
    const folder = statSync(path);
    return own(lstatSync(path).uid) && folder.isDirectory() && own(folder.uid);
  } catch {
    return false;
  }
}

export function keychainFound(result: SignIn | "locked" | null, source: string, account: Account | null = null): Found[] {
  if (result === null) return [];
  return [result === "locked" ? { source, locked: true, account } : { ...result, account: result.account ?? account, source }];
}

/**
 * A keychain item and a credentials file for the same sign-in. A CLI refreshes the file alone when it
 * cannot write the keychain (started outside the desktop session), so the item can hold a token that
 * expired hours ago: the later one wins. An item that names no expiry is not known to be older, and stays.
 */
export function keychainOrFile(keychain: SignIn | "locked" | null, file: SignIn | null, source: string, account: Account | null = null): Found[] {
  const item = keychain && keychain !== "locked" ? keychain : null;
  const fileIsLater = file != null && item != null && file.expiresAt != null && item.expiresAt != null && file.expiresAt > item.expiresAt;
  if (item && !fileIsLater) return keychainFound(item, source, account);
  return file ? [{ ...file, account: file.account ?? account, source }] : keychainFound(keychain, source, account);
}

export function jwtClaims(token: string): Json {
  const payload = token.split(".")[1];
  if (!payload) return {};
  try { return record(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))); } catch { return {}; }
}

export function jwtExpiry(token: string): number | null {
  const exp = number(jwtClaims(token)["exp"]);
  return exp === null ? null : exp * 1000;
}

export function kindOf(seconds: number | null, fallback: UsageWindow["kind"]): UsageWindow["kind"] {
  if (seconds === null || seconds <= 0) return fallback;
  if (seconds <= 6 * 3600) return "session";
  if (seconds <= 36 * 3600) return "day";
  if (seconds <= 8 * 86400) return "week";
  return "month";
}

export function startOf(resetsAt: string | null, seconds: number | null): string | null {
  return resetsAt === null || seconds === null || seconds <= 0 ? null : new Date(Date.parse(resetsAt) - seconds * 1000).toISOString();
}

export async function fromKeychain(ctx: UsageContext, service: string, accounts: Array<string | undefined>, parse: (value: string) => SignIn | null): Promise<SignIn | "locked" | null> {
  if (ctx.platform !== "darwin") return null;
  for (const account of accounts) {
    const found = await ctx.keychain(service, account);
    if (found.status === "locked") return "locked";
    if (found.status === "found") {
      const signIn = parse(found.value);
      if (signIn) return signIn;
    }
  }
  return null;
}
