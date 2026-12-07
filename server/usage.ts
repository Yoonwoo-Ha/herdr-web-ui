/**
 * Where each sign-in lives and which endpoint states its limits follows OpenUsage
 * (github.com/robinebers/openusage, MIT, at 2d2eabe).
 *
 * Read only, on purpose: an OAuth token is never refreshed here. Claude, Codex, Cursor and Grok
 * rotate refresh tokens, so a refresh the CLI did not make logs the CLI out. An expired token is
 * reported as `expired` instead; the CLI refreshes its own file the next time it runs.
 * Antigravity's limits come from its own CLI's `/usage` alone: its sign-in is never read (its terms allow no other use).
 *
 * A sign-in another tool on this PC holds is never read at all. Where that tool keeps its own record of the limits
 * it read, the record is listed instead, named as that tool's (usage-recorded.ts).
 *
 * Nothing runs in the background: a provider is asked only when a client asks this server, at
 * most every FRESH_MS unless the client forces it, which is still limited to one ask per
 * MIN_REFRESH_MS. A provider that answered 429 is not asked again before it said to.
 */

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { AGENT_CATALOG, catalogPlatform, meetsMinVersion, parseVersion } from "../shared/agent-catalog.ts";
import { AgentDetector, antigravityAuthMode, captureAgentCommand, catalogLocator, defaultLoginProbe } from "./agent-catalog-detect.ts";
import { readStatusline, STALE_MS, type StatuslinePayload } from "./statusline.ts";
import { installStatusline, removeStatusline, StatuslineInstallError, statuslineInstallState, type StatuslineInstallState } from "./statusline-install.ts";
import type { ProviderUsage, UsageCredits, UsageFailure, UsageProblem, UsageProviderId, UsageReport, UsageResets, UsageWindow } from "../shared/protocol.ts";
import { knownUsageProviders } from "../shared/usage.ts";
import { isJsonObject, jsonResponse } from "./http.ts";
import { opencodeDatabasePath } from "./opencode.ts";
import { kimiUsage } from "./usage-kimi.ts";
import { recordedUsages, type RecordedReading, type RecordedSource, type RecordedUsage } from "./usage-recorded.ts";
import { gjcRecorded } from "./usage-recorded-gjc.ts";
import { ompRecorded } from "./usage-recorded-omp.ts";

export const FRESH_MS = 5 * 60_000;
export const MIN_REFRESH_MS = 30_000;
/** after a failure or an expired sign-in: soon enough to pick up the CLI's next refresh */
export const RETRY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const CODEX_RESETS_TIMEOUT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 5_000;
const USER_AGENT = "ovis";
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
  now(): number;
}

export interface UsageAccount {
  id: string;
  label: string | null;
  /** Previous identifier for matching hidden/removed preferences after an identity becomes issuer-scoped. */
  legacyId?: string;
  /** When true, key by credential place (`id@hash`) so workspace-only or ambiguous claims stay local. */
  localOnly?: true;
}

type Account = UsageAccount;

interface SignIn {
  token: string;
  expiresAt: number | null;
  plan?: string | null;
  /** Kimi: the regional API base this credential belongs to */
  baseUrl?: string;
  chatgptAccount?: string | null;
  fallbacks?: string[];
  account?: Account | null;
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

type Found = { source: string; home?: CredentialHome } & (SignIn | { locked: true; account?: Account | null });

/** A tag, not a source string: a configured directory may well be named `default` or `keychain`. */
export type CredentialHome = { readonly kind: "default" } | { readonly kind: "dir"; readonly dir: string };

interface Reading {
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

/** A read that failed in a way the meter names (shared/usage.ts UsageFailure). */
export class UsageFailed extends Error {
  constructor(readonly failure: UsageFailure, message: string) {
    super(message);
  }
}

/** What a failed read ran into, as the meter names it; null when it is none of those (an HTTP status other than 5xx). */
export function failureOf(error: unknown): UsageFailure | null {
  if (error instanceof UsageFailed) return error.failure;
  return error instanceof UsageHttpError && error.status >= 500 ? "upstream" : null;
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
const extras = (from: { resets?: UsageResets | null; credits?: UsageCredits | null }): { resets?: UsageResets; credits?: UsageCredits } =>
  ({ ...(from.resets ? { resets: from.resets } : {}), ...(from.credits ? { credits: from.credits } : {}) });

function siblingDirs(home: string, prefix: string): string[] {
  try {
    return readdirSync(home, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
      .map((entry) => join(home, entry.name))
      .sort();
  } catch {
    return [];
  }
}

function keychainFound(result: SignIn | "locked" | null, source: string, account: Account | null = null): Found[] {
  if (result === null) return [];
  return [result === "locked" ? { source, locked: true, account } : { ...result, account: result.account ?? account, source }];
}

/**
 * A keychain item and a credentials file for the same sign-in. A CLI refreshes the file alone when it
 * cannot write the keychain (started outside the desktop session), so the item can hold a token that
 * expired hours ago: the later one wins. An item that names no expiry is not known to be older, and stays.
 */
function keychainOrFile(keychain: SignIn | "locked" | null, file: SignIn | null, source: string, account: Account | null = null): Found[] {
  const item = keychain && keychain !== "locked" ? keychain : null;
  const fileIsLater = file != null && item != null && file.expiresAt != null && item.expiresAt != null && file.expiresAt > item.expiresAt;
  if (item && !fileIsLater) return keychainFound(item, source, account);
  return file ? [{ ...file, account: file.account ?? account, source }] : keychainFound(keychain, source, account);
}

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

async function readCapped(stream: ReadableStream<Uint8Array> | null): Promise<string | null> {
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

function jwtClaims(token: string): Json {
  const payload = token.split(".")[1];
  if (!payload) return {};
  try { return record(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))); } catch { return {}; }
}

function jwtExpiry(token: string): number | null {
  const exp = number(jwtClaims(token)["exp"]);
  return exp === null ? null : exp * 1000;
}

function kindOf(seconds: number | null, fallback: UsageWindow["kind"]): UsageWindow["kind"] {
  if (seconds === null || seconds <= 0) return fallback;
  if (seconds <= 6 * 3600) return "session";
  if (seconds <= 36 * 3600) return "day";
  if (seconds <= 8 * 86400) return "week";
  return "month";
}

const FIVE_HOURS = 5 * 3600;
const SEVEN_DAYS = 7 * 86400;

function startOf(resetsAt: string | null, seconds: number | null): string | null {
  return resetsAt === null || seconds === null || seconds <= 0 ? null : new Date(Date.parse(resetsAt) - seconds * 1000).toISOString();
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

async function fromKeychain(ctx: UsageContext, service: string, accounts: Array<string | undefined>, parse: (value: string) => SignIn | null): Promise<SignIn | "locked" | null> {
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

// ---- Claude Code: keychain `Claude Code-credentials` on macOS, else ~/.claude/.credentials.json ----

/** the account a Claude Code config file says is signed in: `oauthAccount` in .claude.json */
function claudeAccount(path: string): Account | null {
  const oauth = record(record(parseJson(readText(path)))["oauthAccount"]);
  const id = text(oauth["accountUuid"]);
  return id ? { id, label: text(oauth["emailAddress"]) } : null;
}

/**
 * Where Claude Code keeps each sign-in: the default one, then one per config directory it was
 * pointed at (CLAUDE_CONFIG_DIR, and ~/.claude-* for the usual second account). For such a
 * directory it names the keychain item after the directory's hash, and keeps .claude.json in it.
 */
function claudeHomes(ctx: UsageContext): ClaudeHome[] {
  const dirs = [ctx.env["CLAUDE_CONFIG_DIR"], ...siblingDirs(ctx.home, ".claude-")].filter((dir): dir is string => Boolean(dir));
  return [claudeHome(ctx, { kind: "default" }), ...[...new Set(dirs)].map((dir) => claudeHome(ctx, { kind: "dir", dir }))];
}

interface ClaudeHome { source: string; service: string; dir: string; config: string; home: CredentialHome }

function claudeHome(ctx: UsageContext, home: CredentialHome): ClaudeHome {
  if (home.kind === "default") return { source: "default", service: "Claude Code-credentials", dir: join(ctx.home, ".claude"), config: join(ctx.home, ".claude.json"), home };
  const hash = createHash("sha256").update(home.dir).digest("hex").slice(0, 8);
  return { source: home.dir, service: `Claude Code-credentials-${hash}`, dir: home.dir, config: join(home.dir, ".claude.json"), home };
}

/** the sign-in one Claude home holds: its keychain item or its credentials file, whichever is later */
async function claudeFound(ctx: UsageContext, home: ClaudeHome): Promise<Found[]> {
  const user = ctx.env["USER"];
  const account = claudeAccount(home.config);
  const keychain = await fromKeychain(ctx, home.service, user ? [user, undefined] : [undefined], claudeSignIn);
  const file = claudeSignIn(readText(join(home.dir, ".credentials.json")));
  return keychainOrFile(keychain, file, home.source, account).map((found) => ({ ...found, home: home.home }));
}

function claudeSignIn(source: string | null): SignIn | null {
  const oauth = record(record(parseJson(source))["claudeAiOauth"]);
  const token = text(oauth["accessToken"]);
  return token ? { token, expiresAt: number(oauth["expiresAt"]), plan: text(oauth["subscriptionType"]) } : null;
}

/** `seconds`: the window's length, which Claude names in the key (`five_hour`, `seven_day`) */
function claudeWindow(value: unknown, kind: UsageWindow["kind"], scope: string | null, seconds: number): UsageWindow | null {
  const window = record(value);
  const used = number(window["utilization"]);
  const resetsAt = isoTime(window["resets_at"]);
  return used === null ? null : { kind, scope, used_percent: percent(used), resets_at: resetsAt, starts_at: startOf(resetsAt, seconds) };
}

/**
 * Claude's windows from the payload its own status line draws (server/statusline.ts): the five-hour
 * session and the week, exactly the numbers the CLI shows, with no request and no token.
 */
function claudeStatuslineWindows(payload: StatuslinePayload): UsageWindow[] {
  const windows: UsageWindow[] = [];
  if (payload.fiveHour) windows.push({ kind: "session", scope: null, used_percent: percent(payload.fiveHour.usedPercent), resets_at: payload.fiveHour.resetsAt, starts_at: startOf(payload.fiveHour.resetsAt, FIVE_HOURS) });
  if (payload.sevenDay) windows.push({ kind: "week", scope: null, used_percent: percent(payload.sevenDay.usedPercent), resets_at: payload.sevenDay.resetsAt, starts_at: startOf(payload.sevenDay.resetsAt, SEVEN_DAYS) });
  return windows;
}

function majorUnits(minor: number, currency: string): number {
  let digits = 2;
  try { digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch {}
  return minor / 10 ** digits;
}

/** Claude's extra usage, as Claude Code's /usage reads it: amounts in minor units, no limit when `monthly_limit` is null */
function claudeCredits(value: unknown): UsageCredits | null {
  const extra = record(value);
  if (extra["is_enabled"] !== true) return null;
  const currency = text(extra["currency"])?.toUpperCase() ?? "USD";
  const used = number(extra["used_credits"]);
  const limit = number(extra["monthly_limit"]);
  const utilization = number(extra["utilization"]);
  return {
    kind: "spend", currency, used: used === null ? null : majorUnits(used, currency), limit: limit === null ? null : majorUnits(limit, currency),
    used_percent: utilization !== null ? percent(utilization) : used !== null && limit !== null && limit > 0 ? percent(used / limit * 100) : null,
  };
}

/** The span of a `limits` row: its kind (`session`, `weekly_all`, `weekly_scoped`), else its group (`session`, `weekly`). */
function claudeLimitKind(kind: string | null, group: string | null): UsageWindow["kind"] | null {
  for (const named of [kind, group]) {
    if (named?.startsWith("session")) return "session";
    if (named?.startsWith("weekly")) return "week";
  }
  return null;
}

const claude: UsageProvider = {
  id: "claude",
  recorded: [ompRecorded, gjcRecorded],
  async signIns(ctx) {
    return (await Promise.all(claudeHomes(ctx).map((home) => claudeFound(ctx, home)))).flat();
  },
  readLocal(ctx, signIn) {
    const local = readStatusline(ctx.home, ctx.now());
    if (!local?.account || local.account.id !== signIn.account?.id) return null;
    const windows = claudeStatuslineWindows(local);
    // Only a recently drawn status line stands in ahead of the usage endpoint: an older capture can
    // lag behind usage on other machines for hours, so it only falls back when the endpoint cannot answer.
    const current = !local.turnedOver && ctx.now() - local.readAt < FRESH_MS;
    return windows.length > 0 ? { plan: signIn.plan ?? null, windows, checkedAt: local.readAt, current } : null;
  },
  async read(ctx, signIn) {
    const body = await requestJson(ctx, "https://api.anthropic.com/api/oauth/usage", {
      headers: { authorization: `Bearer ${signIn.token}`, accept: "application/json", "anthropic-beta": "oauth-2025-04-20", "user-agent": USER_AGENT },
    });
    const windows = [
      claudeWindow(body["five_hour"], "session", null, FIVE_HOURS),
      claudeWindow(body["seven_day"], "week", null, SEVEN_DAYS),
      claudeWindow(body["seven_day_opus"], "week", "Opus", SEVEN_DAYS),
      claudeWindow(body["seven_day_sonnet"], "week", "Sonnet", SEVEN_DAYS),
    ].filter((window): window is UsageWindow => window !== null);
    // a limit of its own (a model's week such as Fable's, a surface's) is only in `limits`, the rows Claude Code's /usage
    // draws: classed by the row's kind and group, never its label, and named by its scope. The flat fields win
    for (const limit of (Array.isArray(body["limits"]) ? body["limits"] : []).map(record)) {
      const scope = record(limit["scope"]);
      const name = text(record(scope["model"])["display_name"]) ?? text(record(scope["surface"])["display_name"]);
      const kind = claudeLimitKind(text(limit["kind"]), text(limit["group"]));
      const used = number(limit["percent"]);
      // a scoped row that names nothing cannot be told from the plan-wide one
      if (kind === null || used === null || (name === null && limit["kind"] !== "session" && limit["kind"] !== "weekly_all")) continue;
      if (windows.some((window) => window.kind === kind && window.scope === name)) continue;
      windows.push({ kind, scope: name, used_percent: percent(used), resets_at: isoTime(limit["resets_at"]), starts_at: null });
    }
    return { plan: null, windows, credits: claudeCredits(body["extra_usage"]) };
  },
};

// ---- Codex: auth.json under CODEX_HOME, ~/.config/codex or ~/.codex; keychain `Codex Auth` ----

function codexSignIn(source: string | null): SignIn | null {
  const tokens = record(record(parseJson(source))["tokens"]);
  const token = text(tokens["access_token"]);
  if (!token) return null;
  const claims = jwtClaims(token);
  const auth = record(claims["https://api.openai.com/auth"]);
  const workspace = text(tokens["account_id"]) ?? text(auth["chatgpt_account_id"]);
  const email = text(record(claims["https://api.openai.com/profile"])["email"]) ?? text(jwtClaims(text(tokens["id_token"]) ?? "")["email"]);
  // limits are per person in a workspace: the same email in a team workspace is another plan.
  // Only a verified person-and-workspace identity (`chatgpt_account_user_id`, or both `user` and `workspace`)
  // is shared across PCs; workspace-only, user-only, or email-only credentials stay place-keyed (`localOnly`)
  // while keeping their pre-upgrade `id` so persisted hidden/removed exclusions still match on upgrade.
  const user = text(auth["chatgpt_user_id"]) ?? text(auth["user_id"]);
  const accountUser = text(auth["chatgpt_account_user_id"]);
  const legacyId = accountUser ?? (user || workspace ? [user, workspace].filter(Boolean).join("__") : email);
  const verifiedShared = Boolean(accountUser || (user && workspace));
  const account: Account | null = legacyId
    ? { id: legacyId, label: email, ...(verifiedShared ? {} : { localOnly: true as const }) }
    : null;
  return { token, expiresAt: jwtExpiry(token), plan: text(auth["chatgpt_plan_type"]), chatgptAccount: workspace, account };
}

function codexWindow(value: unknown, now: number, scope: string | null = null): UsageWindow | null {
  const window = record(value);
  const used = number(window["used_percent"]);
  if (used === null) return null;
  const after = number(window["reset_after_seconds"]);
  const seconds = number(window["limit_window_seconds"]);
  const resetsAt = isoTime(window["reset_at"]) ?? (after === null ? null : new Date(now + after * 1000).toISOString());
  return { kind: kindOf(seconds, "session"), scope, used_percent: percent(used), resets_at: resetsAt, starts_at: startOf(resetsAt, seconds) };
}

function codexFileFound(home: string): Found[] {
  const signIn = codexSignIn(readText(join(home, "auth.json")));
  return signIn ? [{ ...signIn, source: home, home: { kind: "dir", dir: home } }] : [];
}

/** the `Codex Auth` keychain item, which Codex's default home may keep its sign-in in instead of a file */
async function codexKeychainFound(ctx: UsageContext): Promise<Found[]> {
  return keychainFound(await fromKeychain(ctx, "Codex Auth", [undefined], codexSignIn), "keychain")
    .map((found): Found => ({ ...found, home: { kind: "default" } }));
}

/** Codex's credits as its /status shows them: unlimited, a balance (credits, not money), or only that there are some */
function codexCredits(value: unknown): UsageCredits | null {
  const credits = record(value);
  if (credits["unlimited"] === true) return { kind: "balance", balance: null, unlimited: true };
  if (credits["has_credits"] !== true) return null;
  const balance = number(credits["balance"]);
  return { kind: "balance", balance: balance !== null && balance > 0 ? balance : null, unlimited: false };
}

/**
 * The resets Codex counts in its usage answer; when one is left, when the soonest expires, from the
 * list Codex itself reads, waited on no longer than Codex waits (5 s). That list is extra: when it
 * cannot be read the count stands alone, and the windows read with it are kept.
 */
async function codexResets(ctx: UsageContext, signIn: SignIn, summary: unknown): Promise<UsageResets | null> {
  const available = number(record(summary)["available_count"]) ?? 0;
  if (available <= 0) return null;
  try {
    const details = await requestJson(ctx, "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", {
      headers: {
        authorization: `Bearer ${signIn.token}`, accept: "application/json", "user-agent": USER_AGENT,
        ...(signIn.chatgptAccount ? { "chatgpt-account-id": signIn.chatgptAccount } : {}),
      },
    }, CODEX_RESETS_TIMEOUT_MS);
    const expiries = (Array.isArray(details["credits"]) ? details["credits"] : []).map(record)
      .filter((credit) => credit["status"] === "available")
      .flatMap((credit) => isoTime(credit["expires_at"]) ?? []).sort();
    return { available, expires_at: expiries[0] ?? null };
  } catch {
    return { available, expires_at: null };
  }
}

const codex: UsageProvider = {
  id: "codex",
  async signIns(ctx) {
    // CODEX_HOME points Codex elsewhere; ~/.codex-* is where a second account usually lives
    const homes = [ctx.env["CODEX_HOME"], join(ctx.home, ".config", "codex"), join(ctx.home, ".codex"), ...siblingDirs(ctx.home, ".codex-")];
    const found = [...new Set(homes.filter((home): home is string => Boolean(home)))].flatMap(codexFileFound);
    return found.length ? found : codexKeychainFound(ctx);
  },
  async read(ctx, signIn) {
    const body = await requestJson(ctx, "https://chatgpt.com/backend-api/wham/usage", {
      headers: {
        authorization: `Bearer ${signIn.token}`, accept: "application/json", "user-agent": USER_AGENT,
        ...(signIn.chatgptAccount ? { "chatgpt-account-id": signIn.chatgptAccount } : {}),
      },
    });
    const limits = record(body["rate_limit"]);
    const now = ctx.now();
    const windows = [codexWindow(limits["primary_window"], now), codexWindow(limits["secondary_window"], now)]
      .filter((window): window is UsageWindow => window !== null);
    // a model metered on its own (GPT-5.3-Codex-Spark) has windows of its own, named as Codex's /status names them
    for (const extra of (Array.isArray(body["additional_rate_limits"]) ? body["additional_rate_limits"] : []).map(record)) {
      const name = text(extra["limit_name"]) ?? text(extra["metered_feature"]);
      const own = record(extra["rate_limit"]);
      if (name === null) continue;
      for (const value of [own["primary_window"], own["secondary_window"]]) {
        const window = codexWindow(value, now, name);
        if (window) windows.push(window);
      }
    }
    return { plan: text(body["plan_type"]), windows, resets: await codexResets(ctx, signIn, body["rate_limit_reset_credits"]), credits: codexCredits(body["credits"]) };
  },
};

// ---- Cursor: the app's state.vscdb, or the cursor-agent CLI's keychain item ----

function cursorDatabase(ctx: UsageContext): string {
  return ctx.platform === "darwin"
    ? join(ctx.home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb")
    : join(ctx.env["XDG_CONFIG_HOME"] || join(ctx.home, ".config"), "Cursor", "User", "globalStorage", "state.vscdb");
}

function cursorAppSignIn(path: string): SignIn | null {
  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    const value = (key: string) => text(db!.query<{ value: unknown }, [string, number]>("SELECT value FROM ItemTable WHERE key = ? AND length(value) <= ?").get(key, MAX_READ_BYTES)?.value);
    const token = value("cursorAuth/accessToken");
    return token ? { token, expiresAt: jwtExpiry(token), plan: value("cursorAuth/stripeMembershipType"), account: cursorAccount(token, value("cursorAuth/cachedEmail")) } : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** a Cursor account by its token's subject, named by the email Cursor keeps beside it */
function cursorAccount(token: string, email: string | null): Account | null {
  const id = text(jwtClaims(token)["sub"]);
  return id ? { id, label: email } : null;
}

const cursor: UsageProvider = {
  id: "cursor",
  async signIns(ctx) {
    const app = cursorAppSignIn(cursorDatabase(ctx));
    const cliEmail = text(record(record(parseJson(readText(join(ctx.home, ".cursor", "cli-config.json"))))["authInfo"])["email"]);
    const cli = await fromKeychain(ctx, "cursor-access-token", [undefined], (value) => {
      const token = text(value);
      return token ? { token, expiresAt: jwtExpiry(token), account: cursorAccount(token, cliEmail) } : null;
    });
    if (!app) return keychainFound(cli, "cli");
    if (!cli || cli === "locked") return [{ ...app, source: "app" }];
    if (app.account?.id !== cli.account?.id) return [{ ...app, source: "app" }, { ...cli, source: "cli" }];
    return (cli.expiresAt ?? 0) > (app.expiresAt ?? 0) ? [{ ...cli, plan: app.plan ?? null, account: app.account, source: "cli" }] : [{ ...app, source: "app" }];
  },
  async read(ctx, signIn) {
    const body = await requestJson(ctx, "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", {
      method: "POST",
      headers: { authorization: `Bearer ${signIn.token}`, "content-type": "application/json", "connect-protocol-version": "1", "user-agent": USER_AGENT },
      body: "{}",
    });
    const plan = record(body["planUsage"]);
    const limit = number(plan["limit"]);
    const remaining = number(plan["remaining"]);
    const used = number(plan["totalPercentUsed"]) ?? (limit && remaining !== null ? (limit - remaining) / limit * 100 : null);
    const resetsAt = isoTime(body["billingCycleEnd"]);
    // the plan-wide share, then the two allowances inside it: Cursor's own models (Auto) and the rest (API)
    const windows = [[used, null], [number(plan["autoPercentUsed"]), "Cursor models"], [number(plan["apiPercentUsed"]), "Other models"]]
      .filter((entry): entry is [number, string | null] => entry[0] !== null)
      .map(([share, scope]): UsageWindow => ({ kind: "month", scope, used_percent: percent(share), resets_at: resetsAt, starts_at: null }));
    return { plan: null, windows };
  },
};

// ---- GitHub Copilot: the editor plugin's sign-in, else the GitHub CLI's ----

interface GitHubToken {
  token: string;
  login: string | null;
  /** from an editor's Copilot sign-in, not the GitHub CLI */
  editor: boolean;
}

function copilotFileTokens(source: string | null): GitHubToken[] {
  return Object.entries(record(parseJson(source))).flatMap(([host, entry]) => {
    const token = host.startsWith("github.com") ? text(record(entry)["oauth_token"]) : null;
    return token ? [{ token, login: text(record(entry)["user"]), editor: true }] : [];
  });
}

/** every github.com account the GitHub CLI holds a working sign-in for; the active one alone on an older CLI */
async function ghTokens(ctx: UsageContext): Promise<GitHubToken[]> {
  // only github.com: status checks every host it lists with that host's own credentials
  const accounts = record(record(parseJson(await ctx.run(["gh", "auth", "status", "--hostname", "github.com", "--json", "hosts"])))["hosts"])["github.com"];
  if (!Array.isArray(accounts)) {
    const token = text(await ctx.run(["gh", "auth", "token", "--hostname", "github.com"]));
    return token ? [{ token, login: null, editor: false }] : [];
  }
  const tokens = await Promise.all(accounts.map(async (entry): Promise<GitHubToken | null> => {
    const account = record(entry);
    const login = text(account["login"]);
    // gh has already found a sign-in in error (a revoked token) refused
    if (!login || account["state"] !== "success") return null;
    // a GH_TOKEN/GITHUB_TOKEN sign-in has no stored token: a per-user lookup finds nothing
    const fromEnv = ["GH_TOKEN", "GITHUB_TOKEN"].includes(text(account["tokenSource"]) ?? "");
    const token = text(await ctx.run(["gh", "auth", "token", "--hostname", "github.com", ...(fromEnv ? [] : ["--user", login])]));
    return token ? { token, login, editor: false } : null;
  }));
  return tokens.filter((token): token is GitHubToken => token !== null);
}

function copilotWindow(value: unknown, scope: string, resetsAt: string | null): UsageWindow | null {
  const quota = record(value);
  const entitlement = number(quota["entitlement"]);
  const left = number(quota["percent_remaining"]);
  if (quota["unlimited"] === true || entitlement === null || entitlement <= 0 || left === null) return null;
  return { kind: "month", scope, used_percent: percent(100 - left), resets_at: resetsAt, starts_at: null };
}

const copilot: UsageProvider = {
  id: "copilot",
  async signIns(ctx) {
    const dir = join(ctx.env["XDG_CONFIG_HOME"] || join(ctx.home, ".config"), "github-copilot");
    const tokens = [...copilotFileTokens(readText(join(dir, "apps.json"))), ...copilotFileTokens(readText(join(dir, "hosts.json"))), ...await ghTokens(ctx)];
    const editorAccounts = tokens.flatMap(({ login, editor }) => editor && login ? [login.toLowerCase()] : []);
    // One sign-in per GitHub account. An editor sign-in can outlive its token by years: the same
    // account's next token (the GitHub CLI's) is tried after it. A token of no known login is a
    // sign-in of its own: it may be anyone's, and the first to answer would hide the others.
    const accounts = new Map<string, { login: string | null; tokens: string[]; editor: boolean }>();
    const seen = new Set<string>();
    let unknown = 0;
    for (const { token, login, editor } of tokens) {
      if (seen.has(token)) continue;
      seen.add(token);
      const id = login?.toLowerCase() ?? `#${++unknown}`;
      const account = accounts.get(id) ?? { login, tokens: [], editor: false };
      account.tokens.push(token);
      account.editor ||= editor;
      accounts.set(id, account);
    }
    return [...accounts].map(([id, { login, tokens: [token, ...fallbacks], editor }]): Found => ({
      source: login ? `github:${id}` : `github${id}`, token: token!, expiresAt: null, fallbacks, account: login ? { id, label: login } : null, cliOnly: !editor, editorAccounts,
    }));
  },
  async read(ctx, signIn) {
    // The tokens may belong to different GitHub accounts: the first one with Copilot answers. A 404
    // is an account without it; only when every token says so is Copilot left out.
    let body: Json | null = null;
    let refusal: UsageHttpError | null = null;
    for (const token of [signIn.token, ...signIn.fallbacks ?? []]) {
      try {
        body = await requestJson(ctx, "https://api.github.com/copilot_internal/user", {
          headers: {
            authorization: `token ${token}`, accept: "application/json", "user-agent": "GitHubCopilotChat/0.26.7",
            "editor-version": "vscode/1.96.2", "editor-plugin-version": "copilot-chat/0.26.7", "x-github-api-version": "2025-04-01",
          },
        });
        break;
      } catch (error) {
        if (!(error instanceof UsageHttpError) || ![401, 403, 404].includes(error.status)) throw error;
        if (error.status !== 404) refusal = error;
      }
    }
    if (body === null) {
      if (refusal) throw refusal;
      return null;
    }
    const resetsAt = isoTime(body["quota_reset_date"]);
    const snapshots = record(body["quota_snapshots"]);
    const windows = [
      copilotWindow(snapshots["premium_interactions"], "Premium", resetsAt),
      copilotWindow(snapshots["chat"], "Chat", resetsAt),
      copilotWindow(snapshots["completions"], "Completions", resetsAt),
    ].filter((window): window is UsageWindow => window !== null);
    // Copilot Free states what is left of a monthly allowance instead
    const left = record(body["limited_user_quotas"]);
    const monthly = record(body["monthly_quotas"]);
    for (const [key, scope] of [["chat", "Chat"], ["completions", "Completions"]] as const) {
      const total = number(monthly[key]);
      const remaining = number(left[key]);
      if (total && total > 0 && remaining !== null && !windows.some((window) => window.scope === scope)) {
        windows.push({ kind: "month", scope, used_percent: percent((total - remaining) / total * 100), resets_at: isoTime(body["limited_user_reset_date"]) ?? resetsAt, starts_at: null });
      }
    }
    // Copilot Free reports its plan as "individual"; only the SKU tells them apart
    const plan = text(body["access_type_sku"])?.includes("free") ? "free" : text(body["copilot_plan"]);
    const login = text(body["login"]);
    // GitHub grants Copilot Free to every account: a GitHub CLI sign-in alone is no sign of
    // using Copilot. An unnamed CLI token can still answer for a known editor account.
    const editorAccount = login !== null && signIn.editorAccounts?.includes(login.toLowerCase());
    if (plan === "free" && signIn.cliOnly && !editorAccount) return null;
    return { plan, windows, account: login ? { id: login.toLowerCase(), label: login } : null };
  },
};

// ---- Grok CLI: ~/.grok/auth.json ----

const PERIOD_KINDS: Record<string, UsageWindow["kind"]> = {
  USAGE_PERIOD_TYPE_DAILY: "day", USAGE_PERIOD_TYPE_WEEKLY: "week", USAGE_PERIOD_TYPE_MONTHLY: "month",
};

const grok: UsageProvider = {
  id: "grok",
  async signIns(ctx) {
    return Object.entries(record(parseJson(readText(join(ctx.home, ".grok", "auth.json"))))).flatMap(([source, entry]): Found[] => {
      const value = record(entry);
      const token = text(value["key"]);
      // Only a provider-assigned account ID (`user_id` or `principal_id`) identifies the account across PCs;
      // a local slot name such as `default` stays place-keyed (`grok@<hash>`) so unrelated users never collide.
      const id = text(value["user_id"]) ?? text(value["principal_id"]);
      return token ? [{ source, token, expiresAt: epochMs(value["expires_at"] ?? value["expires"]), account: id ? { id, label: text(value["email"]) } : null }] : [];
    });
  },
  async read(ctx, signIn) {
    const body = await requestJson(ctx, "https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
      headers: { authorization: `Bearer ${signIn.token}`, "x-xai-token-auth": "xai-grok-cli", accept: "application/json", "user-agent": USER_AGENT },
    });
    const config = record(body["config"]);
    const period = record(config["currentPeriod"]);
    const stated = number(config["creditUsagePercent"]);
    const knownKind = PERIOD_KINDS[text(period["type"]) ?? ""];
    if (stated === null && knownKind === undefined) return { plan: null, windows: [] };
    const start = epochMs(period["start"]);
    const end = epochMs(period["end"]);
    const kind = knownKind ?? kindOf(start !== null && end !== null ? (end - start) / 1000 : null, "month");
    // proto-JSON leaves a zero out: a stated period without a percent is nothing used
    return { plan: null, windows: [{ kind, scope: null, used_percent: percent(stated ?? 0), resets_at: isoTime(period["end"]), starts_at: isoTime(period["start"]) }] };
  },
};

// ---- Antigravity (Google's Gemini and third-party model quota): its own CLI's `/usage` ----
// Antigravity's terms let other software run its unmodified CLI, not use its sign-in outside it
// (https://antigravity.google/docs/faq): its token file and keyring item are never read, nor its quota service asked.

const ANTIGRAVITY_BUCKETS: Record<string, { kind: UsageWindow["kind"]; scope: string | null }> = {
  "gemini-5h": { kind: "session", scope: null },
  "gemini-weekly": { kind: "week", scope: null },
  "3p-5h": { kind: "session", scope: "Other models" },
  "3p-weekly": { kind: "week", scope: "Other models" },
};

/** The span a bucket the table does not list names at the end of its id or in its window (`claude-opus-weekly`, `5h`). */
function antigravitySpan(named: string | null): UsageWindow["kind"] | null {
  const span = /(?:^|[-_ ])(5h|daily|day|weekly|week|monthly|month)$/i.exec(named ?? "")?.[1]?.toLowerCase();
  return span === "5h" ? "session" : span === "daily" || span === "day" ? "day" : span === "weekly" || span === "week" ? "week" : span ? "month" : null;
}

function antigravityWindows(groups: unknown): UsageWindow[] {
  const windows: UsageWindow[] = [];
  for (const group of Array.isArray(groups) ? groups : []) {
    const buckets = record(group)["buckets"];
    for (const bucket of Array.isArray(buckets) ? buckets : []) {
      const value = record(bucket);
      const id = text(value["bucketId"] ?? value["id"]);
      // a bucket of its own (a model's quota): its span from its id or window, its name as the CLI shows it
      const kind = ANTIGRAVITY_BUCKETS[id ?? ""] ? null : antigravitySpan(text(value["window"])) ?? antigravitySpan(id);
      const shape = ANTIGRAVITY_BUCKETS[id ?? ""]
        ?? (kind === null ? undefined : { kind, scope: text(value["displayName"] ?? value["display_name"]) ?? text(record(group)["displayName"] ?? record(group)["display_name"]) ?? id });
      const remaining = number(value["remainingFraction"] ?? value["remaining_fraction"]);
      // Missing fractions are unknown, not exhausted; bucket names do not state a start time.
      if (shape && remaining !== null) windows.push({ ...shape, used_percent: percent((1 - remaining) * 100), resets_at: isoTime(value["resetTime"] ?? value["reset_time"]), starts_at: null });
    }
  }
  return windows;
}

async function antigravityUsesApiKey(ctx: UsageContext): Promise<boolean> {
  return await antigravityAuthMode(ctx.home, ctx.env["ANTIGRAVITY_APP_DATA_DIR"]) === "gemini-api-key";
}

const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";
const ANTIGRAVITY_VERSION_TIMEOUT_MS = 2_000;
const ANTIGRAVITY_USAGE_TIMEOUT_MS = 23_000;

async function runAntigravityUsage(ctx: UsageContext): Promise<string | null> {
  const reported = await ctx.run(["agy", "--version"], ANTIGRAVITY_VERSION_TIMEOUT_MS);
  // switched to a Gemini API key while the version was read: no quota to ask for
  if (await antigravityUsesApiKey(ctx)) return null;
  const version = reported === null ? null : parseVersion(reported);
  // Choose before asking for quota: either version gets one read, even when signed out or timed out.
  const argv = version !== null && meetsMinVersion(version, ANTIGRAVITY_USAGE_MIN_VERSION)
    ? ["agy", "usage", "--json"]
    : ["agy", "--print", "/usage", "--output-format", "json", "--print-timeout", "20s"];
  return ctx.run(argv, ANTIGRAVITY_USAGE_TIMEOUT_MS);
}

/** The usage read in flight for a context, including the version check, is shared between reports. */
const antigravityRuns = new WeakMap<UsageContext, Promise<string | null>>();
/**
 * Per context, the `/usage` runs in a row that gave no answer since the last that gave numbers; absent until one does,
 * and again after a signed-out answer, a lookup anew (UsageService.invalidate) or too many such runs. Only while it is
 * present is a run with no answer a failure that keeps the last numbers, rather than nothing to show.
 */
const antigravityMisses = new WeakMap<UsageContext, number>();
const ANTIGRAVITY_MISSES_KEPT = 3;

const antigravity: UsageProvider = {
  id: "antigravity",
  // the CLI holds its sign-in: one place stands for it where the CLI keeps its data (only that the folder exists is
  // looked at), named by no account, its token a constant and never a credential. One set to a Gemini API key never
  // asks (UsageService.collect)
  async signIns(ctx) {
    try { statSync(ctx.env["ANTIGRAVITY_APP_DATA_DIR"] || join(ctx.home, ".gemini", "antigravity-cli")); } catch { return []; }
    return [{ source: "cli", token: "agy-cli", expiresAt: null }];
  },
  async read(ctx) {
    let run = antigravityRuns.get(ctx);
    if (!run) {
      run = runAntigravityUsage(ctx);
      antigravityRuns.set(ctx, run);
      run.then(() => antigravityRuns.delete(ctx), () => antigravityRuns.delete(ctx));
    }
    const parsed = parseJson(await run);
    // a mode switched to a Gemini API key meanwhile: whatever the run gave is no longer its
    if (await antigravityUsesApiKey(ctx)) return null;
    // no JSON answer (a CLI that is gone, timed out, signed out with an error exit, or failed): where it gave numbers
    // before, a failed read, which keeps them; elsewhere nothing to show
    if (parsed === null || typeof parsed !== "object") {
      const misses = antigravityMisses.get(ctx);
      if (misses === undefined || misses >= ANTIGRAVITY_MISSES_KEPT) { antigravityMisses.delete(ctx); return null; }
      antigravityMisses.set(ctx, misses + 1);
      throw new UsageFailed("bad_response", "Antigravity CLI usage gave no JSON answer");
    }
    const cli = record(parsed);
    // signed out, or a CLI with no /usage: nothing to show
    const windows = cli["status"] === "SUCCESS" ? antigravityWindows(record(record(cli["command"])["data"])["groups"]) : [];
    if (windows.length === 0) { antigravityMisses.delete(ctx); return null; }
    antigravityMisses.set(ctx, 0);
    return { plan: null, windows };
  },
  forget(ctx) {
    antigravityMisses.delete(ctx);
  },
};

// ---- OpenCode Go: the sign-in OpenCode 2 keeps in its own store, else <XDG data>/opencode/auth.json, else OPENCODE_API_KEY ----

/** OpenCode's service may hold the write lock for a moment; a read waits this long, never more. */
const OPENCODE_DB_BUSY_TIMEOUT_MS = 250;

const OPENCODE_ORIGIN = "https://opencode.ai";
/** the console a sign-in is for when it names none, as OpenCode 2.4.1 defaults it; it reads `console.opencode.ai` as this too */
const OPENCODE_CONSOLE = `${OPENCODE_ORIGIN}/console`;

/**
 * A device or browser sign-in to the OpenCode console: `{"type":"oauth","access":…,"expires":…}`, its
 * `metadata` naming the account (`accountID`, `email`), the workspace (`orgID`) and the console
 * (`server`). OpenCode 2.4.1 asks the Go endpoint with the access token and the workspace in
 * `x-opencode-org-id`, and asks nothing without a workspace. The token goes to opencode.ai alone:
 * a sign-in to another console is listed without limits. An account is one person in one workspace;
 * a sign-in that names neither is known by its row, and by the row's label when it names no email.
 */
function opencodeOauth(entry: Json, row: { id: string | null; label: string | null }): SignIn | null {
  const token = text(entry["access"]);
  if (!token) return null;
  const metadata = record(entry["metadata"]);
  const accountIdPart = text(metadata["accountID"]);
  const org = text(metadata["orgID"]);
  const id = [accountIdPart, org].filter(Boolean).join("__") || row.id;
  const server = (text(metadata["server"]) ?? OPENCODE_CONSOLE).replace(/^https:\/\/console\.opencode\.ai(?=\/|$)/, OPENCODE_CONSOLE);
  const origin = URL.parse(server)?.origin;
  const publicConsole = origin === OPENCODE_ORIGIN;
  // Console account and workspace IDs are local to their issuer. Keep non-public server names out of reports.
  const accountId = id && !publicConsole ? `${createHash("sha256").update(origin ?? server).digest("hex")}:${id}` : id;
  // Require both a person accountID and orgID before treating an OpenCode sign-in as cross-PC shared;
  // org-only (`wrk_1`) or local SQLite row IDs (`cred_a`) stay local-only so distinct members never collide.
  const verifiedShared = Boolean(accountIdPart && org);
  return {
    token, expiresAt: number(entry["expires"]), opencodeOrg: publicConsole ? org : null,
    account: accountId ? { id: accountId, label: text(metadata["email"]) ?? row.label, ...(!verifiedShared ? { localOnly: true } : {}) } : null,
  };
}

/**
 * OpenCode 2 keeps provider credentials itself, in the `credential` table of the store
 * `server/opencode.ts` reads: a key is `{"type":"key","key":…}`, a console sign-in an OAuth value
 * (opencodeOauth). `auth.json` is the file OpenCode 1 wrote and 2 leaves standing, holding the key
 * the service has since replaced, so reading it alone reports a signed-in CLI as expired. The Go key
 * is read first, then the Zen key: the Go endpoint takes any console key, and answers 403 for one
 * without a Go subscription. A row is chosen as OpenCode chooses it: the active one, else the newest
 * (rows it imported from `auth.json` carry no flag). An active key takes precedence over OAuth, but
 * an imported key does not hide an active sign-in. OpenCode keeps the rows of earlier OAuth sign-ins,
 * so only an active OAuth row counts. The store is OpenCode 2's when it has `session_v2`, as
 * `server/opencode.ts` tells them apart: 1.x stores have an empty `credential` table too. Null when
 * the file is not OpenCode 2's store (absent, OpenCode 1's, unreadable). A known store suppresses
 * the old auth.json even when the store has no sign-in or its credentials cannot be read.
 * A value past MAX_READ_BYTES is not read, as for the files.
 */
function opencodeStore(path: string | null): { key: string | null; oauth: SignIn | null } | null {
  if (path === null) return null;
  let db: Database | undefined;
  let known = false;
  try {
    db = new Database(path, { readonly: true, create: false });
    db.exec(`PRAGMA busy_timeout = ${OPENCODE_DB_BUSY_TIMEOUT_MS}`);
    const tables = db.query("select count(*) as n from sqlite_master where type = 'table' and name in ('session_v2', 'credential')").get() as { n: number };
    if (tables.n < 2) return null;
    known = true;
    const selected = db.query("select id, label, active, case when length(value) <= ? then value end as value from credential where integration_id = ? order by active desc, time_created desc, id desc limit 1");
    let key: { token: string; unflagged: boolean } | null = null;
    let oauth: SignIn | null = null;
    for (const provider of ["opencode-go", "opencode"]) {
      const row = selected.get(MAX_READ_BYTES, provider) as { id?: unknown; label?: unknown; active?: unknown; value?: unknown } | null;
      const entry = record(parseJson(text(row?.value ?? null)));
      const token = entry["type"] === "key" ? text(entry["key"]) : null;
      if (token) key ??= { token, unflagged: row?.active === null };
      if (entry["type"] === "oauth" && row?.active === 1) oauth ??= opencodeOauth(entry, { id: text(row.id), label: text(row.label) });
    }
    return { key: key?.token ?? null, oauth: !key || key.unflagged ? oauth : null };
  } catch {
    // no file or not a database: not a store this reader knows; OpenCode 2's store that will not
    // answer now (busy past the timeout, damaged) still holds no key its old auth.json can stand in for
    return known ? { key: null, oauth: null } : null;
  } finally {
    db?.close();
  }
}

/**
 * OpenCode keeps every sign-in in that one file, keyed by provider id; an API key is
 * `{ type: "api", key }` and names no account.
 */
function opencodeSignIn(source: string | null): SignIn | null {
  const root = record(parseJson(source));
  for (const provider of ["opencode-go", "opencode"]) {
    const entry = record(root[provider]);
    const token = entry["type"] === "api" ? text(entry["key"]) : null;
    if (token) return { token, expiresAt: null };
  }
  return null;
}

const opencode: UsageProvider = {
  id: "opencode",
  async signIns(ctx) {
    // xdg-basedir, as OpenCode resolves it: XDG_DATA_HOME, else ~/.local/share, on macOS too
    const dir = join(ctx.env["XDG_DATA_HOME"] || join(ctx.home, ".local", "share"), "opencode");
    const store = opencodeStore(opencodeDatabasePath(ctx.env, ctx.home));
    const oauth = store?.oauth;
    const found: Found[] = [];
    if (oauth) found.push({ ...oauth, source: `${dir}#oauth` });
    if (store?.key) {
      found.push({ token: store.key, expiresAt: null, source: dir });
      return found;
    }
    // OpenCode 2 imports auth.json once. The old file must not undo a sign-out in its current store.
    const file = store ? null : opencodeSignIn(readText(join(dir, "auth.json")));
    if (file) return [{ ...file, source: dir }];
    // An expired sign-in is still listed, but cannot supply limits in place of the environment key.
    const token = text(ctx.env["OPENCODE_API_KEY"]);
    if (token && (!oauth?.opencodeOrg || (oauth.expiresAt !== null && oauth.expiresAt <= ctx.now()))) {
      found.push({ token, expiresAt: null, source: "env" });
    }
    return found;
  },
  async read(ctx, signIn) {
    // a key names no account, so one without Go is not listed; an OAuth sign-in is an account,
    // signed in whether or not it has Go, or a workspace to ask about
    const signedIn: Reading | null = signIn.opencodeOrg === undefined ? null : { plan: null, windows: [] };
    if (signIn.opencodeOrg === null) return signedIn;
    let body: Json;
    try {
      body = await requestJson(ctx, `${OPENCODE_ORIGIN}/zen/go/v1/usage`, {
        ...(signIn.opencodeOrg ? { redirect: "manual" } as const : {}),
        headers: {
          authorization: `Bearer ${signIn.token}`, accept: "application/json", "user-agent": USER_AGENT,
          ...(signIn.opencodeOrg ? { "x-opencode-org-id": signIn.opencodeOrg } : {}),
        },
      });
    } catch (error) {
      if (error instanceof UsageHttpError && error.status === 403) return signedIn;
      throw error;
    }
    const usage = record(body["usage"]);
    const windows: UsageWindow[] = [];
    const rolling = record(usage["rolling"]);
    const rollingPercent = number(rolling["percent"]);
    if (rollingPercent !== null) {
      windows.push({ kind: "session", scope: null, used_percent: percent(rollingPercent), resets_at: isoTime(rolling["resetsAt"]), starts_at: null });
    }
    const weekly = record(usage["weekly"]);
    const weeklyPercent = number(weekly["percent"]);
    if (weeklyPercent !== null) {
      windows.push({ kind: "week", scope: null, used_percent: percent(weeklyPercent), resets_at: isoTime(weekly["resetsAt"]), starts_at: null });
    }
    const monthly = record(usage["monthly"]);
    const monthlyPercent = number(monthly["percent"]);
    if (monthlyPercent !== null) {
      windows.push({ kind: "month", scope: null, used_percent: percent(monthlyPercent), resets_at: isoTime(monthly["resetsAt"]), starts_at: null });
    }
    return { plan: text(body["plan"]) ?? "Go", windows };
  },
};

// ---- Devin CLI: credentials.toml under <XDG data>/devin or <Roaming AppData>/devin ----

/** Where the seat-management endpoint lives when credentials.toml names no `api_server_url`. */
const DEVIN_API_SERVER = "https://server.codeium.com";
/** the client version reported in the request's metadata, the one OpenUsage converged on */
const DEVIN_CLIENT_VERSION = "1.108.2";
const DEVIN_DAY_SECONDS = 24 * 3600;
const DEVIN_WEEK_SECONDS = 7 * 24 * 3600;

/**
 * `devin auth login` writes credentials.toml with a Windsurf-family API key
 * (`devin-session-token$…`) and the seat-management endpoint it belongs to. The sign-in names no
 * account: the GetUserStatus answer does (its email and user id).
 */
function devinSignIn(source: string | null): SignIn | null {
  let parsed: unknown;
  try { parsed = source === null ? null : Bun.TOML.parse(source); } catch { parsed = null; }
  const credentials = record(parsed);
  const token = text(credentials["windsurf_api_key"]);
  if (!token) return null;
  if (!Object.hasOwn(credentials, "api_server_url")) return { token, expiresAt: null, devinServer: DEVIN_API_SERVER };
  const base = text(credentials["api_server_url"]);
  // URL parsing alone treats https:///tenant as a host, not a missing authority.
  if (base === null || !/^https:\/\/[^/\\?#\s]/i.test(base)) return null;
  const url = URL.parse(base);
  if (url === null || url.protocol !== "https:" || url.hostname === "") return null;
  return { token, expiresAt: null, devinServer: url.origin + url.pathname.replace(/\/+$/, "") };
}

/**
 * One quota window from the seat-management answer. Devin reports the share each window has LEFT,
 * which the meter inverts into used. Proto3 JSON omits zero-valued fields, so a window whose reset
 * is present but whose share is absent has nothing left; a share present but unreadable is a schema
 * change, and the window is left out rather than reported at a made-up number.
 */
function devinWindow(planStatus: Json, remainingKey: string, resetKey: string, seconds: number, kind: UsageWindow["kind"]): UsageWindow | null {
  const resetsAt = isoTime(planStatus[resetKey]);
  const remaining = number(planStatus[remainingKey]);
  if (remaining === null && (Object.hasOwn(planStatus, remainingKey) || resetsAt === null)) return null;
  return { kind, scope: null, used_percent: percent(100 - (remaining ?? 0)), resets_at: resetsAt, starts_at: startOf(resetsAt, seconds) };
}

/**
 * The account a GetUserStatus answer names: the user id keys the row (it survives an email change),
 * the email labels it.
 */
function devinAccount(user: Json, issuer: string | undefined): Account | null {
  const email = text(user["email"]);
  const userId = text(user["userId"]);
  const legacyId = userId ?? email;
  if (legacyId === null) return null;
  const label = email ?? text(user["name"]);
  if (!issuer || !userId) return { id: legacyId, legacyId, label, localOnly: true };
  const scope = createHash("sha256").update(issuer).digest("hex");
  return { id: `${scope}:${userId}`, legacyId, label };
}

const devin: UsageProvider = {
  id: "devin",
  async signIns(ctx) {
    const data = ctx.platform === "win32"
      ? ctx.env["APPDATA"] || join(ctx.home, "AppData", "Roaming")
      : ctx.env["XDG_DATA_HOME"] || join(ctx.home, ".local", "share");
    const dir = join(data, "devin");
    const signIn = devinSignIn(readText(join(dir, "credentials.toml")));
    return signIn === null ? [] : [{ ...signIn, source: dir }];
  },
  async read(ctx, signIn) {
    // the Connect-protocol call Devin's own tooling makes for account status: the API key travels
    // inside the request's metadata envelope, not an Authorization header
    const body = await requestJson(ctx, `${signIn.devinServer ?? DEVIN_API_SERVER}/exa.seat_management_pb.SeatManagementService/GetUserStatus`, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json", "connect-protocol-version": "1", accept: "application/json", "user-agent": USER_AGENT },
      body: JSON.stringify({ metadata: {
        apiKey: signIn.token, ideName: "devin", ideVersion: DEVIN_CLIENT_VERSION,
        extensionName: "devin", extensionVersion: DEVIN_CLIENT_VERSION, locale: "en",
      } }),
    });
    const user = body["userStatus"];
    if (!isJsonObject(user)) throw new UsageFailed("bad_response", "Devin answered without a user status object");
    const planStatus = record(user["planStatus"]);
    const planInfo = record(planStatus["planInfo"]);
    const daily = devinWindow(planStatus, "dailyQuotaRemainingPercent", "dailyQuotaResetAtUnix", DEVIN_DAY_SECONDS, "day");
    const weekly = devinWindow(planStatus, "weeklyQuotaRemainingPercent", "weeklyQuotaResetAtUnix", DEVIN_WEEK_SECONDS, "week");
    // A plan that hides its daily window still meters it: with no weekly window the daily share is
    // shown as the weekly one — without its reset, which would read as the week's own.
    const hideDaily = planInfo["hideDailyQuota"] === true;
    const visibleWeekly = planInfo["hideWeeklyQuota"] === true ? null
      : weekly ?? (hideDaily && daily !== null ? { ...daily, kind: "week" as const, resets_at: null, starts_at: null } : null);
    const windows = [hideDaily ? null : daily, visibleWeekly].filter((window): window is UsageWindow => window !== null);
    // the extra-usage wallet is a dollar balance with no window: a balance in USD major units,
    // negative when the account owes (proto3 drops an absent field, so only a present one is shown)
    const micros = number(planStatus["overageBalanceMicros"]);
    return {
      plan: text(planInfo["planName"]), windows,
      credits: micros === null ? null : { kind: "balance", balance: micros / 1_000_000, unlimited: false, currency: "USD" },
      account: devinAccount(user, signIn.devinServer),
    };
  },
};

export const USAGE_PROVIDERS: readonly UsageProvider[] = [claude, codex, cursor, copilot, grok, antigravity, opencode, devin, kimiUsage];

/** Keychain services whose read hung (an access prompt nobody answered): not asked again. */
const promptedServices = new Set<string>();

async function readKeychain(service: string, account?: string): Promise<KeychainRead> {
  // the macOS keychain only: no provider reads a keychain anywhere else
  if (process.platform !== "darwin") return { status: "missing" };
  if (promptedServices.has(service)) return { status: "locked" };
  const child = Bun.spawn(["security", "find-generic-password", "-s", service, ...(account ? ["-a", account] : []), "-w"], {
    stdin: "ignore", stdout: "pipe", stderr: "ignore",
  });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, COMMAND_TIMEOUT_MS);
  try {
    const output = await readCapped(child.stdout);
    if (output === null) child.kill();
    const code = await child.exited;
    // the command is over: its timer must not fire during the login-session read below and pass for a prompt
    clearTimeout(timer);
    if (output === null) return { status: "missing" };
    if (code === 0) return { status: "found", value: output.trim() };
    // 44: errSecItemNotFound. Anything else found an item it could not read (36: a locked keychain).
    if (code === 44 && !timedOut) return { status: "missing" };
    // 36 without a prompt: this server runs outside the login (Aqua) session - started over SSH or by a
    // detached multiplexer - where the login keychain refuses any read. Ask from the login session instead.
    if (code === 36 && !timedOut) {
      const gui = await readKeychainInLoginSession(service, account);
      if (gui !== null) return { status: "found", value: gui };
    }
    if (timedOut) promptedServices.add(service);
    return { status: "locked" };
  } catch {
    return { status: "missing" };
  } finally {
    clearTimeout(timer);
  }
}

const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** launchd labels must be unique per call: concurrent reads for different config dirs can start in the same millisecond. */
let loginSessionJobs = 0;

async function launchctl(args: string[]): Promise<number> {
  const child = Bun.spawn(["launchctl", ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), COMMAND_TIMEOUT_MS);
  try { return await child.exited; } finally { clearTimeout(timer); }
}

/**
 * Reads a keychain item through a one-shot launchd job in the user's gui/<uid> domain, which runs in the
 * login session where the keychain is unlocked. The value comes back through a FIFO, never a file on disk.
 * null when not on macOS, the job cannot be loaded, or nothing came back in time.
 *
 * The FIFO is opened for reading and writing: that open never waits for the job, and since a FIFO read
 * cannot be cancelled, a newline of our own ends one the job never answers. `security -w` ends the
 * value with a newline, so the first line is the value.
 */
async function readKeychainInLoginSession(service: string, account?: string): Promise<string | null> {
  if (process.platform !== "darwin" || typeof process.getuid !== "function") return null;
  const args = ["/usr/bin/security", "find-generic-password", "-s", service, ...(account ? ["-a", account] : []), "-w"];
  const domain = `gui/${process.getuid()}`;
  const label = `dev.ovis.keychain.${process.pid}.${Date.now()}.${++loginSessionJobs}`;
  const dir = mkdtempSync(join(tmpdir(), "ovis-keychain-"));
  const fifo = join(dir, "out");
  const plist = join(dir, "job.plist");
  let pipe: FileHandle | undefined;
  try {
    // awaited, not waited for: a stalled mkfifo must not hold every other request (#1404)
    const mkfifo = Bun.spawn(["mkfifo", "-m", "600", fifo], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: COMMAND_TIMEOUT_MS, killSignal: "SIGKILL" });
    if (await mkfifo.exited !== 0) return null;
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${xml(label)}</string><key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array><key>StandardOutPath</key><string>${xml(fifo)}</string><key>StandardErrorPath</key><string>/dev/null</string><key>RunAtLoad</key><true/></dict></plist>
`, { mode: 0o600 });
    const handle = pipe = await open(fifo, "r+");
    let gaveUp = false;
    const giveUp = () => {
      gaveUp = true;
      try { writeSync(handle.fd, "\n"); } catch {}
    };
    const reading = (async () => {
      const buffer = Buffer.alloc(MAX_READ_BYTES + 1);
      let size = 0;
      let line = -1;
      while (line === -1 && size <= MAX_READ_BYTES) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0) break;
        size += bytesRead;
        line = buffer.subarray(0, size).indexOf(0x0a);
      }
      return line === -1 ? null : buffer.toString("utf8", 0, line).trim();
    })().catch(() => null);
    const timer = setTimeout(giveUp, COMMAND_TIMEOUT_MS);
    try {
      if (await launchctl(["bootstrap", domain, plist]).catch(() => -1) !== 0) giveUp();
      const value = await reading;
      return gaveUp || !value ? null : value;
    } finally { clearTimeout(timer); }
  } catch {
    return null;
  } finally {
    await launchctl(["bootout", `${domain}/${label}`]).catch(() => undefined);
    await pipe?.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function runCommand(argv: string[], timeoutMs = COMMAND_TIMEOUT_MS): Promise<string | null> {
  if (!Bun.which(argv[0]!)) return null;
  try {
    const child = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    try {
      const output = await readCapped(child.stdout);
      if (output === null) child.kill();
      const code = await child.exited;
      return code === 0 && output !== null ? output.trim() : null;
    } finally { clearTimeout(timer); }
  } catch {
    return null;
  }
}

const antigravityDetection = AGENT_CATALOG.find((entry) => entry.id === "agy")?.detect;

export function systemUsageContext(): UsageContext {
  const detector = new AgentDetector({ locate: catalogLocator({ probe: defaultLoginProbe() }) });
  const platform = catalogPlatform(process.platform);
  const agyDirs = platform === null ? [] : antigravityDetection?.install_dirs?.[platform] ?? [];
  return {
    home: homedir(),
    env: process.env,
    platform: process.platform,
    fetch: (url, init) => fetch(url, init),
    keychain: readKeychain,
    async run(argv, timeoutMs = COMMAND_TIMEOUT_MS, signal) {
      if (argv[0] !== "agy") return runCommand(argv, timeoutMs);
      const executable = await detector.executable("agy", agyDirs, platform);
      if (executable === null || !isAbsolute(executable) || signal?.aborted) return null;
      const path = detector.commandPath(executable).split(delimiter).filter(isAbsolute).join(delimiter);
      const { stdout, exitCode, timedOut } = await captureAgentCommand(executable, argv.slice(1), { timeoutMs, path, signal, stdoutBytes: MAX_READ_BYTES + 1 });
      return !timedOut && exitCode === 0 && Buffer.byteLength(stdout) <= MAX_READ_BYTES ? stdout.trim() : null;
    },
    has: (command) => Bun.which(command) !== null,
    now: Date.now,
  };
}

interface Entry {
  usage: ProviderUsage | null;
  readAt: number;
  nextAt: number;
  holder: string;
  /** when the endpoint was last asked for this account: beside a status line that stands in, once per STALE_MS (#4908) */
  askedAt: number | null;
  /** pre-upgrade key (e.g. `grok:default` or `codex:<workspace>`) for a now place-keyed local-only credential */
  legacyKey?: string;
  gone?: true;
}

interface Search {
  readAt: number;
  nextAt: number;
  sources: string[];
}

export class UsageService {
  /**
   * A local CLI login of `provider` ended: look its sign-ins up again and read them anew, preserving account
   * rate-limit backoffs. Only that provider, and not its hidden accounts while their place still holds them:
   * their credentials stay unread (#3333).
   */
  invalidate(provider: UsageProviderId): void {
    this.searches.delete(provider);
    this.providers.find((each) => each.id === provider)?.forget?.(this.ctx);
    // the hidden list as it is now: hiding an account starts no report, so the last report's may not name it yet
    const skipped = expandSkipped(this.skipped());
    for (const [source, entry] of this.entries) {
      if (source.startsWith(`${provider}|`) && !(entry.usage && skipped.has(entry.usage.key))) this.entries.delete(source);
    }
    for (const key of this.refusals.keys()) {
      if (key.startsWith(`${provider}:`) || key.startsWith(`${provider}#`)) this.refusals.delete(key);
    }
  }
  statusline(): StatuslineInstallState {
    return statuslineInstallState(this.statuslineOptions());
  }

  setStatusline(enabled: boolean): StatuslineInstallState {
    try {
      if (enabled) installStatusline(this.statuslineOptions());
      else removeStatusline(this.statuslineOptions());
    } finally {
      this.invalidate("claude");
    }
    return this.statusline();
  }

  private switchesConfigOf(source: string): boolean {
    const configured = this.ctx.env["CLAUDE_CONFIG_DIR"]?.trim();
    const defaultDir = join(this.ctx.home, ".claude");
    return resolve(source === "default" ? defaultDir : source) === resolve(configured || defaultDir);
  }

  private statuslineOptions() {
    return { home: this.ctx.home, configDir: this.ctx.env["CLAUDE_CONFIG_DIR"] };
  }
  private readonly searches = new Map<UsageProviderId, Search>();
  private readonly entries = new Map<string, Entry>();
  private readonly backoffs = new Map<string, number>();
  /** When a 403 refusal to a non-expired token fell back to a local status line, wait STALE_MS before auto-reprobing. */
  private readonly refusals = new Map<string, number>();
  private pending: Promise<UsageReport> | null = null;
  private pendingRefresh = false;
  private readonly records = new Map<RecordedSource, { readAt: number; readings: RecordedReading[] }>();
  private skipped: () => ReadonlySet<string> = () => new Set();
  private legacyExempt: () => ReadonlySet<string> = () => new Set();
  private lastSkipped: ReadonlySet<string> = new Set();
  private lastExempt: ReadonlySet<string> = new Set();
  /** Maps discovered place-keyed local-only keys (`grok@<hash>`, `codex@<hash>`) to their pre-upgrade `id:legacy` keys. */
  private readonly aliases = new Map<string, string>();
  /**
   * The hidden accounts whose kept reading was evicted (#3391), by key: their provider, whose sign-in held them
   * (holderOf) and their name. Only the reading goes: a sign-in that names no account is known as hidden again by its
   * holder, so it is never read to learn whose it is. Kept only while the hidden list names the key, so it is bounded
   * by that list and holds no numbers.
   */
  private dropped = new Map<string, { provider: UsageProviderId; holder: string; account: string | null }>();

  constructor(private readonly ctx: UsageContext = systemUsageContext(), private readonly providers: readonly UsageProvider[] = USAGE_PROVIDERS,
    private readonly additional: (refresh: boolean, skipped: ReadonlySet<string>) => Promise<readonly ProviderUsage[]> = async () => []) {}

  report(refresh = false): Promise<UsageReport> {
    if (this.pending && (!refresh || this.pendingRefresh)) return this.pending;
    const pass: Promise<UsageReport> = (this.pending ?? Promise.resolve())
      .then(() => this.collect(refresh))
      .finally(() => { if (this.pending === pass) { this.pending = null; this.pendingRefresh = false; } });
    this.pending = pass;
    this.pendingRefresh = refresh;
    return pass;
  }

  /**
   * Synchronous snapshot of readings already held in memory, without discovering credentials or
   * contacting any provider. Used by peer sync when a cold collection exceeds its fast-reply budget.
   */
  cachedReport(): UsageReport {
    const now = this.ctx.now();
    const byKey = new Map<string, ProviderUsage>();
    for (const provider of this.providers) {
      for (const source of this.searches.get(provider.id)?.sources ?? []) {
        const usage = this.entries.get(source)?.usage ?? null;
        if (!usage) continue;
        const held = byKey.get(usage.key);
        if (!held || (held.problem !== null && usage.problem === null)) byKey.set(usage.key, usage);
      }
    }
    return { server_time: new Date(now).toISOString(), providers: [...byKey.values()] };
  }

  /**
   * A provider whose every listed account is among `keys` is not searched again: hiding or removing an
   * account must stop reading its credentials, not only showing them (#3333). Its last numbers stay, so it
   * can be shown or restored. An account without the plan is never listed, so it cannot hold a provider
   * back; a provider not searched yet is searched once, whatever `keys` names, so a new account is still found.
   */
  skipAccounts(keys: () => ReadonlySet<string>, legacyExempt?: () => ReadonlySet<string>): void {
    this.skipped = keys;
    this.legacyExempt = legacyExempt ?? (() => new Set());
  }

  /** Maps discovered place-keyed local-only keys (`grok@<hash>`, `codex@<hash>`, `opencode@<hash>`) to their legacy pre-upgrade keys. */
  legacyAliases(): ReadonlyMap<string, string> { return this.aliases; }

  private isSkippedKey(key: string, legacyKey: string | undefined, skipped: ReadonlySet<string>, exempt: ReadonlySet<string>): boolean {
    if (skipped.has(key)) return true;
    return legacyKey !== undefined && !exempt.has(key) && skipped.has(legacyKey);
  }

  private isSkippedEntry(usage: ProviderUsage | null, legacyKey: string | undefined, skipped: ReadonlySet<string>, exempt: ReadonlySet<string>): boolean {
    if (usage === null) return false;
    return this.isSkippedKey(usage.key, legacyKey, skipped, exempt);
  }

  private async collect(refresh: boolean): Promise<UsageReport> {
    const now = this.ctx.now();
    // The configured mode must win over a fresh or hidden OAuth reading, not only over discovery.
    const apiKey = this.providers.some((provider) => provider.id === "antigravity") && await antigravityUsesApiKey(this.ctx);
    if (apiKey) this.invalidate("antigravity");
    const providers = apiKey ? this.providers.filter((provider) => provider.id !== "antigravity") : this.providers;
    const skipped = expandSkipped(this.skipped());
    const exempt = new Set(this.legacyExempt());
    // an account shown again is looked up and read anew now, its provider's last search no longer standing for it;
    // the provider's other accounts keep their readings, so one still hidden is not read for it
    const shownAgain = new Set([...this.lastSkipped].filter((key) => !skipped.has(key)));
    for (const [source, entry] of this.entries) {
      if (entry.usage === null) continue;
      const wasSkipped = this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt);
      const nowSkipped = this.isSkippedEntry(entry.usage, entry.legacyKey, skipped, exempt);
      if (wasSkipped && !nowSkipped) {
        this.searches.delete(entry.usage.id);
        this.entries.delete(source);
      }
    }
    // one whose kept reading was dropped (#3391) is known by its key alone, never by a prefix: a Hub account's key
    // starts with its provider's id too, and must not send a fully hidden provider to its credentials
    for (const [key, { provider }] of this.dropped) {
      const legacy = this.aliases.get(key);
      const nowSkipped = this.isSkippedKey(key, legacy, skipped, exempt);
      if (shownAgain.has(key) || !nowSkipped) this.searches.delete(provider);
      if (!nowSkipped) this.dropped.delete(key);
    }
    this.lastSkipped = skipped;
    this.lastExempt = exempt;
    const usages = await Promise.all(providers.map((provider) => {
      const entries = (this.searches.get(provider.id)?.sources ?? []).flatMap((source) => {
        const entry = this.entries.get(source);
        return entry?.usage ? [entry] : [];
      });
      return entries.length > 0 && entries.every((entry) => this.isSkippedEntry(entry.usage, entry.legacyKey, skipped, exempt))
        ? entries.map((entry) => entry.usage!)
        : this.collectProvider(provider, now, refresh);
    }));
    const byKey = new Map<string, ProviderUsage>();
    for (const usage of usages.flat()) {
      const held = byKey.get(usage.key);
      if (!held || (held.problem !== null && usage.problem === null)) byKey.set(usage.key, usage);
    }
    // No sign-in is read for a record, so a hidden account's is read as well
    for (const record of providers.flatMap((provider) => recordedUsages(provider.id, provider.recorded ?? [], this.ctx, (source) => this.recordOf(source, now)))) {
      const own = byKey.get(record.key);
      if (!own) byKey.set(record.key, record);
      else if (!ownStands(own, record, now)) byKey.set(record.key, standingIn(own, record));
    }
    const unnamed = new Map<UsageProviderId, ProviderUsage[]>();
    for (const usage of byKey.values()) if (usage.account === null) unnamed.set(usage.id, [...unnamed.get(usage.id) ?? [], usage]);
    for (const group of unnamed.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => a.key.localeCompare(b.key)).forEach((usage, i) => byKey.set(usage.key, { ...usage, account: `#${i + 1}` }));
    }
    const additional = await this.additional(refresh, skipped);
    return { server_time: new Date(this.ctx.now()).toISOString(), providers: [...byKey.values(), ...additional] };
  }

  private recordOf(source: RecordedSource, now: number): RecordedReading[] {
    const kept = this.records.get(source);
    if (kept && now - kept.readAt < MIN_REFRESH_MS) return kept.readings;
    const readings = source.read(this.ctx);
    this.records.set(source, { readAt: now, readings });
    return readings;
  }

  private async collectProvider(provider: UsageProvider, now: number, refresh: boolean): Promise<ProviderUsage[]> {
    const search = this.searches.get(provider.id);
    const forced = refresh && search !== undefined && now - search.readAt >= MIN_REFRESH_MS;
    const usages = (sources: readonly string[]) => sources.map((source) => this.entries.get(source)?.usage ?? null).filter((usage): usage is ProviderUsage => usage !== null);
    if (search && now < search.nextAt && !forced) return usages(search.sources);

    let found: Found[];
    let searched = true;
    try { found = await provider.signIns(this.ctx); } catch { found = []; searched = false; }
    const tokens = new Set<string>();
    found = found.filter((signIn) => "locked" in signIn || (!tokens.has(signIn.token) && Boolean(tokens.add(signIn.token))));
    // a hidden account its sign-in names keeps its last reading wherever it is found now, so its credentials are not used (#3333)
    const keptFor = (signIn: Found): Entry | undefined => {
      const ours = (source: string) => source.startsWith(`${provider.id}|`);
      // one that names no shared account is the hidden one whose sign-in it holds, wherever that reading is kept, so the
      // order sign-ins are judged in cannot read it before its old place lets the reading go
      if (!signIn.account || signIn.account.localOnly) {
        if ("locked" in signIn) return undefined;
        const holder = holderOf(signIn);
        return [...this.entries].find(([source, entry]) => ours(source) && entry.holder === holder && this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt))?.[1];
      }
      const key = accountKey(provider.id, signIn.account, signIn.source);
      if (!this.lastSkipped.has(key)) return undefined;
      return [...this.entries].find(([source, entry]) => ours(source) && entry.usage?.key === key)?.[1];
    };
    // which hidden account a sign-in is, from the hidden list alone, never from whether a reading of it is kept: the key
    // it names, a legacy pre-upgrade key for a now place-keyed local-only credential, or the holder of an evicted reading
    const hiddenAs = (signIn: Found): { key: string; account: string | null; legacyKey?: string } | undefined => {
      if ("locked" in signIn) return undefined;
      const own = accountKey(provider.id, signIn.account, signIn.source);
      const legacy = legacyKeyOf(provider.id, signIn);
      if (legacy !== null && own !== legacy) this.aliases.set(own, legacy);
      if (signIn.account && !signIn.account.localOnly) {
        if (this.lastSkipped.has(own)) return { key: own, account: signIn.account.label };
      } else if (legacy !== null && this.isSkippedKey(own, legacy, this.lastSkipped, this.lastExempt)) {
        return { key: own, account: signIn.account?.label ?? null, legacyKey: legacy };
      }
      const holder = holderOf(signIn);
      const evicted = [...this.dropped].find(([, drop]) => drop.provider === provider.id && drop.holder === holder);
      return evicted === undefined ? undefined : { key: evicted[0], account: evicted[1].account };
    };
    const read = await Promise.all(found.map(async (signIn): Promise<[string, Entry]> => {
      const source = `${provider.id}|${signIn.source}`;
      const legacy = legacyKeyOf(provider.id, signIn);
      const ownPlace = accountKey(provider.id, signIn.account, signIn.source);
      if (legacy !== null && ownPlace !== legacy) this.aliases.set(ownPlace, legacy);
      const kept = keptFor(signIn);
      if (kept) return [source, { usage: kept.usage, readAt: kept.readAt, nextAt: kept.nextAt, holder: kept.holder, askedAt: kept.askedAt, ...(kept.legacyKey ? { legacyKey: kept.legacyKey } : {}) }];
      const entry = this.entries.get(source);
      // Reuse a reading only for the same holder, including during its Retry-After.
      // Hidden or removed accounts keep their last reading without using their credentials (#3333).
      const hidden = this.isSkippedEntry(entry?.usage ?? null, entry?.legacyKey ?? legacy ?? undefined, this.lastSkipped, this.lastExempt);
      const locked = "locked" in signIn;
      const sameHolder = entry !== undefined && entry.holder === holderOf(signIn);
      // A temporarily locked keychain is an unreadable credential, not a confirmed replacement: keep the prior
      // account identity, numbers, and holder unless the place explicitly names a different account.
      const lockedSamePlace = locked && entry !== undefined && (!signIn.account || entry.usage?.key === ownPlace);
      const current = (sameHolder || (lockedSamePlace && hidden)) &&
        // a forced refresh reads a rate-limited one again too: its backoff keeps the endpoint unasked, and a status-line
        // reading that came meanwhile can stand in
        (hidden || (now < entry.nextAt && !forced));
      if (current) return [source, { usage: entry.usage, readAt: entry.readAt, nextAt: entry.nextAt, holder: entry.holder, askedAt: entry.askedAt, ...(entry.legacyKey ? { legacyKey: entry.legacyKey } : {}) }];
      if (hidden && entry?.usage) this.dropped.set(entry.usage.key, { provider: provider.id, holder: entry.holder, account: entry.usage.account });
      // a hidden account with no reading kept (evicted, or never read by this server) is listed unread, never read
      const as = hiddenAs(signIn);
      if (as !== undefined) {
        return [source, { usage: { id: provider.id, key: as.key, account: as.account, plan: "locked" in signIn ? null : signIn.plan ?? null, windows: [], problem: null, checked_at: null }, readAt: now, nextAt: now, holder: holderOf(signIn), askedAt: null, ...(as.legacyKey ? { legacyKey: as.legacyKey } : {}) }];
      }
      // Drop prior identity and numbers when the credential holder changed (e.g. a different token in an unnamed home like Kimi),
      // while preserving prior identity, reading, and holder across a temporarily locked keychain.
      const reuseEntry = !hidden && (sameHolder || lockedSamePlace);
      const next = await this.read(provider, signIn, reuseEntry ? entry.usage : null, reuseEntry ? entry.askedAt : null, now, forced, lockedSamePlace ? entry.holder : undefined);
      const nextLegacy = legacy ?? (next.usage ? this.aliases.get(next.usage.key) : undefined) ?? (lockedSamePlace ? entry?.legacyKey : undefined);
      return [source, nextLegacy !== undefined ? { ...next, legacyKey: nextLegacy } : next];
    }));
    // only a search that completed drops the places it did not find, a hidden one kept past invalidate (no search) included;
    // a hidden account it did not name (gone, or a lookup that failed) keeps one reading for one such search, so it is not
    // read when found again soon after; one still not named by the search after that is dropped, so gone accounts do not
    // pile up (#3391), and is read again only as a first sighting is
    if (searched) {
      const named = new Set(read.flatMap(([, entry]) => entry.usage ? [entry.usage.key] : []));
      for (const [source, entry] of this.entries) {
        if (!source.startsWith(`${provider.id}|`) || read.some(([found]) => found === source)) continue;
        const key = entry.usage?.key;
        const entrySkipped = this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt);
        if (key !== undefined && entrySkipped && !named.has(key) && entry.gone !== true) {
          named.add(key);
          entry.gone = true;
          continue;
        }
        if (key !== undefined && entrySkipped && !named.has(key)) this.dropped.set(key, { provider: provider.id, holder: entry.holder, account: entry.usage?.account ?? null });
        this.entries.delete(source);
      }
      for (const key of named) this.dropped.delete(key);
    }
    for (const [source, entry] of read) this.entries.set(source, entry);
    const sources = read.map(([source]) => source);
    const timed = read.filter(([, entry]) => !this.isSkippedEntry(entry.usage, entry.legacyKey, this.lastSkipped, this.lastExempt));
    this.searches.set(provider.id, { readAt: now, nextAt: Math.min(now + FRESH_MS, ...timed.map(([, entry]) => entry.nextAt)), sources });
    return usages(sources);
  }

  private async read(provider: UsageProvider, found: Found, previous: ProviderUsage | null, previousAskedAt: number | null, now: number, forced = false, lockedHolder?: string): Promise<Entry> {
    // an account is known by its id; one the sign-in does not name, by where it was found (hashed:
    // the key reaches the browser, the credential's path must not)
    const identity = (account: Account | null | undefined) => {
      const known = account ?? found.account ?? null;
      const key = accountKey(provider.id, known, found.source);
      if (known?.legacyId) this.aliases.set(key, `${provider.id}:${known.legacyId}`);
      return { key, account: known?.label ?? null };
    };
    // the last numbers stay, named by what went wrong since - unless the place now holds another
    // account's sign-in: those numbers and that name were someone else's
    const kept = previous !== null && (!found.account || previous.key === identity(null).key) ? previous : null;
    let askedAt = kept ? previousAskedAt : null;
    const settle = (usage: ProviderUsage | null, wait: number): Entry => ({ usage, readAt: now, nextAt: now + wait, holder: lockedHolder ?? holderOf(found), askedAt });
    const keep = (problem: UsageProblem, plan: string | null, wait: number, more: Pick<ProviderUsage, "failure" | "statusline_offer"> = {}) => settle({
      id: provider.id, ...(kept ? { key: kept.key, account: kept.account } : identity(null)),
      plan: kept?.plan ?? plan, windows: kept?.windows ?? [], ...extras(kept ?? {}), problem, ...more, checked_at: kept?.checked_at ?? null,
    }, wait);
    if ("locked" in found) return keep("locked", null, FRESH_MS);
    const signIn: SignIn = found;
    const local = provider.readLocal?.(this.ctx, signIn) ?? null;
    const localAt = local?.checkedAt ?? now;
    const keptAt = kept?.checked_at ? Date.parse(kept.checked_at) : NaN;
    const windowObservedAt = (window: UsageWindow, parentAt: number): number => {
      const own = window.checked_at ? Date.parse(window.checked_at) : NaN;
      return Number.isFinite(own) ? own : parentAt;
    };
    const fromLocal = (reading: Reading, endpoint: { windows: readonly UsageWindow[]; resets?: UsageResets | null; credits?: UsageCredits | null; checked_at?: string | null } | null = kept): Entry => {
      const readingAt = reading.checkedAt ?? now;
      const endpointAt = endpoint?.checked_at ? Date.parse(endpoint.checked_at) : NaN;
      // what the status line is not handed (a model's own week, extra usage) is as the endpoint last gave it;
      // keep an older endpoint window's own observation time when the status line is newer
      const named = (window: UsageWindow) => reading.windows.some((own) => own.kind === window.kind && own.scope === window.scope);
      const others = (endpoint?.windows ?? [])
        .filter((window) => !named(window) && (window.resets_at === null || Date.parse(window.resets_at) > now))
        .map((window): UsageWindow => {
          if (window.checked_at !== undefined) return window;
          return Number.isFinite(endpointAt) && endpointAt < readingAt
            ? { ...window, checked_at: new Date(endpointAt).toISOString() }
            : window;
        });
      const resets = [...reading.windows, ...others].flatMap((window) => window.resets_at === null ? [] : [Date.parse(window.resets_at)]);
      // read again by the time a current capture ages past FRESH_MS, a fallback ages past STALE_MS, or a window starts over
      const expiry = readingAt + (reading.current ? FRESH_MS : STALE_MS);
      const until = [...resets, expiry].map((at) => Math.max(1_000, at - now));
      return settle({ id: provider.id, ...identity(reading.account), plan: reading.plan ?? signIn.plan ?? null,
        windows: [...reading.windows, ...others], ...extras(endpoint ?? {}), problem: null, checked_at: new Date(readingAt).toISOString() }, Math.min(FRESH_MS, ...until));
    };
    // Never let an older local status line regress a newer reading already held from the live endpoint.
    // Check recency per window so an older overlapping window never disqualifies an unrelated missing window.
    const windowRegressesKept = (window: UsageWindow): boolean => {
      if (kept === null || !Number.isFinite(keptAt)) return false;
      const prior = kept.windows.find((held) => held.kind === window.kind && held.scope === window.scope);
      return prior !== undefined && windowObservedAt(prior, keptAt) > localAt;
    };
    const localRegressesKept = local !== null && local.windows.some(windowRegressesKept);
    const canStandIn = local !== null && !localRegressesKept && !(Number.isFinite(keptAt) && keptAt > localAt);
    // A status line drawn within FRESH_MS skips the endpoint while the endpoint was asked within STALE_MS
    // (for what the line is not handed: a model's own week, extra usage: #4908), unless the user forced a refresh.
    const current = canStandIn && local.current ? local : null;
    if (current && !forced && askedAt !== null && now - askedAt < STALE_MS) return fromLocal(current);
    // A fresh status line can supplement any missing window from a partial live response whose own observation is not regressed.
    const supplement = local !== null && local.current ? local : null;
    // Claude's endpoint could not give the limits but its status line can stand in: offered only where it can be turned
    // on (never on Windows, never once it is on), and only for the sign-in in the config directory the switch changes:
    // another one's status line is not wrapped
    const offer = (): Pick<ProviderUsage, "statusline_offer"> => {
      if (provider.id !== "claude") return {};
      const statusline = this.statusline();
      return statusline.supported && !statusline.installed && this.switchesConfigOf(found.source) ? { statusline_offer: true } : {};
    };
    const fallback = canStandIn ? local : null;
    if (signIn.expiresAt !== null && signIn.expiresAt <= now) return fallback ? fromLocal(fallback) : keep("expired", signIn.plan ?? null, RETRY_MS);
    const backoff = found.account && !found.account.localOnly ? `${provider.id}:${found.account.id}` : `${provider.id}#${createHash("sha256").update(signIn.token).digest("hex")}`;
    const until = this.backoffs.get(backoff);
    // looked at again within FRESH_MS though the backoff runs longer: a status-line reading may come meanwhile, and the
    // backoff still keeps the endpoint unasked
    if (until !== undefined && now < until) return fallback ? fromLocal(fallback) : keep("rate_limited", signIn.plan ?? null, Math.min(until - now, FRESH_MS), offer());
    this.backoffs.delete(backoff);
    // On a network where the endpoint refuses a live token with 403, keep falling back to the status line for STALE_MS
    // without hammering the endpoint on every poll; an explicit refresh still probes again.
    const refusedUntil = this.refusals.get(backoff);
    if (fallback && !forced && refusedUntil !== undefined && now < refusedUntil) return fromLocal(fallback);
    const keptAccount: Account | null = kept && kept.key.startsWith(`${provider.id}:`)
      ? { id: kept.key.slice(provider.id.length + 1), label: kept.account }
      : null;
    askedAt = now;
    try {
      const reading = await provider.read(this.ctx, signIn, keptAccount);
      this.refusals.delete(backoff);
      if (reading === null) return current ? fromLocal(current, kept) : settle(null, FRESH_MS);
      // A live 200 response from the endpoint is always at least as fresh as a prior local status line, so its windows win.
      // Only supplement windows the live response omitted with a fresh (`supplement`) status line, checking recency per
      // missing window and stamping each with its own older observation time so consecutive live reads still advance `checked_at`.
      if (reading.windows.length === 0) {
        if (current) return fromLocal(current, reading);
        if (supplement && !localRegressesKept) return fromLocal(supplement, reading);
      }
      const present = (window: UsageWindow) => reading.windows.some((own) => own.kind === window.kind && own.scope === window.scope);
      const supplementAt = supplement?.checkedAt ?? now;
      const missing = supplement
        ? supplement.windows
            .filter((window) => !present(window) && !windowRegressesKept(window))
            .map((window): UsageWindow => supplementAt < now ? { ...window, checked_at: new Date(supplementAt).toISOString() } : window)
        : [];
      const windows = missing.length > 0 ? [...missing, ...reading.windows] : reading.windows;
      const upcoming = missing.length > 0
        ? [...windows.flatMap((window) => window.resets_at === null ? [] : [Date.parse(window.resets_at)]), supplementAt + FRESH_MS].filter((at) => Number.isFinite(at) && at > now)
        : [];
      const wait = Math.min(FRESH_MS, ...upcoming.map((at) => Math.max(1_000, at - now)));
      return settle({
        id: provider.id, ...identity(reading.account), plan: reading.plan ?? signIn.plan ?? null, windows, ...extras(reading), problem: null, checked_at: new Date(now).toISOString(),
      }, wait);
    } catch (error) {
      const wait = Math.max(RETRY_MS, error instanceof UsageHttpError ? error.retryAfterMs ?? FRESH_MS : 0);
      if (error instanceof UsageHttpError && error.status === 429) this.backoffs.set(backoff, now + wait);
      const refused = error instanceof UsageHttpError && error.status === 403 && (signIn.expiresAt === null || signIn.expiresAt > now);
      if (refused && fallback) this.refusals.set(backoff, now + STALE_MS);
      if (fallback) return fromLocal(fallback);
      if (error instanceof UsageHttpError && (error.status === 401 || error.status === 403)) {
        // a 403 for a token that has not expired is a refusal, not an expiry: the status line can stand in
        return keep("expired", signIn.plan ?? null, RETRY_MS, refused ? offer() : {});
      }
      if (error instanceof UsageHttpError && error.status === 429) return keep("rate_limited", signIn.plan ?? null, Math.min(wait, FRESH_MS), offer());
      const failure = failureOf(error);
      console.warn(`usage: ${provider.id} could not be read${failure ? ` (${failure})` : ""}: ${error instanceof Error ? error.message : String(error)}`);
      return keep("failed", signIn.plan ?? null, RETRY_MS, { ...(failure ? { failure } : {}), ...offer() });
    }
  }
}

function ownStands(own: ProviderUsage, recorded: RecordedUsage, now: number): boolean {
  if (own.checked_at === null) return false;
  const readAt = Date.parse(own.checked_at);
  return (own.problem === null && now - readAt < FRESH_MS) || readAt >= Date.parse(recorded.checked_at);
}

function standingIn(own: ProviderUsage, record: RecordedUsage): ProviderUsage {
  return {
    id: own.id, key: own.key, account: own.account ?? record.account, plan: own.plan, windows: record.windows, problem: own.problem,
    checked_at: record.checked_at, recorded: { ...record.recorded, signed_in: true }, ...(own.failure ? { failure: own.failure } : {}),
    ...(own.statusline_offer ? { statusline_offer: true as const } : {}),
  };
}

/** Whose sign-in a place holds: the account it names, else its token, hashed (kept in memory only, never reported). */
function holderOf(found: Found): string {
  if (found.account && !found.account.localOnly) return `account:${found.account.id}`;
  if ("locked" in found) return "locked";
  const credential = found.devinServer ? JSON.stringify([found.devinServer, found.token]) : found.token;
  return `token:${createHash("sha256").update(credential).digest("hex")}`;
}

/** The key an account is listed by: its id, or, for a sign-in that names none (or is local-only), where it was found, hashed. */
function accountKey(id: UsageProviderId, account: Account | null | undefined, source: string): string {
  return account && !account.localOnly ? `${id}:${account.id}` : `${id}@${createHash("sha256").update(source).digest("hex").slice(0, 12)}`;
}

/** Pre-upgrade key for a credential that switched to a local place key (`grok:<slot>` or `codex:<workspace|user|email>`). */
function legacyKeyOf(id: UsageProviderId, found: Found): string | null {
  if (found.account?.localOnly) return `${id}:${found.account.id}`;
  if (id === "grok" && !found.account) return `grok:${found.source}`;
  return null;
}

/**
 * Before ID-less Grok slots became place-keyed (`grok@<hash>`), they were keyed as `grok:<slot>`.
 * Maps a legacy `grok:<slot>` key to its current place key so upgraded hidden and removed lists still match.
 */
export function legacyGrokPlaceKey(key: string): string | null {
  if (!key.startsWith("grok:") || key.startsWith("grok:cliproxy:")) return null;
  const slot = key.slice("grok:".length);
  return slot.length > 0 ? accountKey("grok", null, slot) : null;
}

function expandSkipped(raw: ReadonlySet<string>): Set<string> {
  const expanded = new Set<string>(raw);
  for (const key of raw) {
    const place = legacyGrokPlaceKey(key);
    if (place !== null) expanded.add(place);
  }
  return expanded;
}

/**
 * Where the Claude or Codex account listed as `key` keeps its sign-in now (its CredentialHome),
 * read from its files without asking any provider: a key is all the browser names,
 * never a place. Their reading names no account, so the key the list showed is the one its files
 * give. Null when no sign-in here has that key now: a hub's, another provider's, or one whose home
 * holds another account since. One account signed in in several homes (each its own token) is
 * `ambiguous`: the list shows it once, so which home the user meant cannot be told.
 */
export async function localSignInPlace(ctx: UsageContext, key: string): Promise<{ provider: "claude" | "codex"; home: CredentialHome } | { provider: "claude" | "codex"; ambiguous: true } | null> {
  for (const provider of [claude, codex]) {
    const id = provider.id === "claude" ? "claude" : "codex";
    if (!key.startsWith(`${id}:`) && !key.startsWith(`${id}@`)) continue;
    const tokens = new Set<string>();
    const places = (await provider.signIns(ctx))
      .filter((found) => "locked" in found || (!tokens.has(found.token) && Boolean(tokens.add(found.token))))
      .filter((found) => accountKey(id, found.account, found.source) === key);
    if (places.length > 1) return { provider: id, ambiguous: true };
    if (places[0]?.home) return { provider: id, home: places[0].home };
  }
  return null;
}

/** Whether a credential's text is JSON at all: one that is not cannot be told from a sign-in. */
function isJson(text: string): boolean {
  try { JSON.parse(text); return true; } catch { return false; }
}

/**
 * A credential file's sign-in; none when there is no file or it holds no sign-in (a Codex API key, a Claude
 * file with only MCP sign-ins); "unknown" when it will not read, is too large or is not JSON.
 */
function credentialFile(path: string, parse: (source: string | null) => SignIn | null): SignIn | "unknown" | null {
  try { statSync(path); }
  catch (error) { return error instanceof Error && "code" in error && error.code === "ENOENT" ? null : "unknown"; }
  const text = readText(path);
  return text === null || !isJson(text) ? "unknown" : parse(text);
}

/**
 * A keychain service's sign-ins, read under each account name the CLI may use: `inUse` the first that holds
 * one (as fromKeychain takes it), `all` every one found, whichever is in use; "unknown" when any item is
 * locked or is not JSON, even if another one reads.
 */
async function keychainState(ctx: UsageContext, service: string, accounts: Array<string | undefined>, parse: (value: string) => SignIn | null): Promise<{ inUse: SignIn | null; all: SignIn[] } | "unknown"> {
  const all: SignIn[] = [];
  if (ctx.platform !== "darwin") return { inUse: null, all };
  for (const account of accounts) {
    const found = await ctx.keychain(service, account);
    if (found.status === "locked") return "unknown";
    if (found.status !== "found") continue;
    if (!isJson(found.value)) return "unknown";
    const signIn = parse(found.value);
    if (signIn !== null) all.push(signIn);
  }
  return { inUse: all[0] ?? null, all };
}

const tokenDigest = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A followed sign-in's home as its CLI left it: the account as the list keys and names it, never a token or a path. */
export interface HomeSignIn {
  readonly key: string;
  readonly label: string | null;
  /** a digest of the token in use: a sign-in the CLI wrote has a token of its own, one it left keeps one from before */
  readonly digest: string;
  /** the digests of every token the home's sources hold (its file and its keychain item), the one in use among them */
  readonly digests: readonly string[];
  readonly expiresAt: number | null;
}

/**
 * The sign-in a Claude or Codex CLI keeps in `home`, read from there alone as that CLI writes it, never
 * refreshed: Claude's default home or directory, each with its keychain item; Codex's default home
 * (~/.codex, or its keychain item when that has no auth.json) or directory. Null when it holds none;
 * "unknown" when any of its sources cannot be read (a keychain item locked or not JSON, a credential file
 * that will not read, is too large or is not JSON), even when another source reads: then it can be told
 * from neither none nor another sign-in. A source that reads but holds no sign-in holds none.
 * Other homes are not looked at: their sign-ins are no login's into this one.
 */
export async function homeSignIn(ctx: UsageContext, provider: "claude" | "codex", home: CredentialHome): Promise<HomeSignIn | "unknown" | null> {
  // every source of the home is read on its own: one that cannot be read leaves the home unknown, whatever
  // another gives, and only then are they weighed as the list weighs them
  let signIn: (SignIn & { source: string }) | undefined;
  // every token a source holds, whichever one is in use: a token only moved between sources is not new
  const held: SignIn[] = [];
  if (provider === "claude") {
    const claudeAt = claudeHome(ctx, home);
    const user = ctx.env["USER"];
    const keychain = await keychainState(ctx, claudeAt.service, user ? [user, undefined] : [undefined], claudeSignIn);
    const file = credentialFile(join(claudeAt.dir, ".credentials.json"), claudeSignIn);
    if (keychain === "unknown" || file === "unknown") return "unknown";
    held.push(...keychain.all, ...(file === null ? [] : [file]));
    signIn = keychainOrFile(keychain.inUse, file, claudeAt.source, claudeAccount(claudeAt.config)).find((entry): entry is Found & SignIn => !("locked" in entry));
  } else {
    const dir = home.kind === "dir" ? home.dir : join(ctx.home, ".codex");
    const file = credentialFile(join(dir, "auth.json"), codexSignIn);
    // the default home's keychain item is read too, file or not: a file in use does not make it readable
    const keychain = home.kind === "default" ? await keychainState(ctx, "Codex Auth", [undefined], codexSignIn) : { inUse: null, all: [] };
    if (file === "unknown" || keychain === "unknown") return "unknown";
    held.push(...(file === null ? [] : [file]), ...keychain.all);
    if (file !== null) signIn = { ...file, source: dir };
    else if (keychain.inUse !== null) signIn = { ...keychain.inUse, source: "keychain" };
  }
  if (signIn === undefined) return null;
  return {
    key: accountKey(provider, signIn.account, signIn.source),
    label: signIn.account?.label ?? signIn.account?.id ?? null,
    digest: tokenDigest(signIn.token),
    digests: held.map((entry) => tokenDigest(entry.token)),
    expiresAt: signIn.expiresAt,
  };
}

export interface UsageRequestPeerOptions {
  readonly peerSync?: {
    merge(
      report: UsageReport,
      options?: {
        readonly refresh?: boolean;
        readonly includeWindowPcs?: boolean;
        readonly isEnabled?: () => boolean;
        readonly excludedKeys?: () => ReadonlySet<string> | null;
      },
    ): Promise<UsageReport>;
  };
  readonly includeWindowPcs?: boolean;
  readonly isEnabled?: () => boolean;
  readonly excludedKeys?: () => ReadonlySet<string> | null;
  readonly onReport?: (report: UsageReport) => void;
}

export async function handleUsageRequest(
  request: Request,
  url: URL,
  service: Pick<UsageService, "report"> & { reportWithStatus?(refresh?: boolean): Promise<{ readonly report: UsageReport; readonly removedReadable: boolean }> },
  peer?: UsageRequestPeerOptions,
): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET /api/usage" } }, 405, { allow: "GET" });
  const known = knownUsageProviders(url.searchParams);
  const refresh = url.searchParams.get("refresh") === "1";
  const fetched = service.reportWithStatus
    ? await service.reportWithStatus(refresh)
    : { report: await service.report(refresh), removedReadable: true };
  peer?.onReport?.(fetched.report);
  const enabledNow = peer?.isEnabled ? peer.isEnabled() : true;
  const merged = peer?.peerSync && fetched.removedReadable && enabledNow
    ? await peer.peerSync.merge(fetched.report, {
      refresh,
      includeWindowPcs: peer.includeWindowPcs,
      isEnabled: peer.isEnabled,
      excludedKeys: peer.excludedKeys,
    })
    : fetched.report;
  const { providers, removed, ...report } = merged;
  const visibleRemoved = removed?.filter(({ id }) => known.has(id));
  return jsonResponse({
    ...report,
    providers: providers.filter(({ id }) => known.has(id)),
    ...(visibleRemoved?.length ? { removed: visibleRemoved } : {}),
  } satisfies UsageReport, 200, { "cache-control": "no-store" });
}

/**
 * GET /api/usage/statusline: whether Claude's limits are read from its status line on this PC.
 * POST /api/usage/statusline `{ "enabled": boolean }`: turns that on or off. The body names nothing
 * else (no path, no command): what is installed and where is this server's own decision.
 */
export async function handleStatuslineRequest(request: Request, service: UsageService): Promise<Response> {
  if (request.method === "GET") return jsonResponse(service.statusline(), 200, { "cache-control": "no-store" });
  if (request.method !== "POST") return jsonResponse({ error: { code: "method_not_allowed", message: "Use GET or POST /api/usage/statusline" } }, 405, { allow: "GET, POST" });
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1 || typeof (body as Record<string, unknown>)["enabled"] !== "boolean") {
    return jsonResponse({ error: { code: "invalid_body", message: "Send { \"enabled\": true } or { \"enabled\": false }" } }, 400);
  }
  try {
    return jsonResponse(service.setStatusline((body as { enabled: boolean }).enabled), 200, { "cache-control": "no-store" });
  } catch (error) {
    // only the installer's own refusals are told: anything else (a settings.json that will not parse, a
    // filesystem error) could quote the user's settings, and a saved command can carry a secret
    if (error instanceof StatuslineInstallError) return jsonResponse({ error: { code: "statusline_failed", message: error.message } }, 409);
    console.warn(`usage: Claude's status line could not be changed: ${error instanceof Error ? error.message : String(error)}`);
    return jsonResponse({ error: { code: "statusline_failed", message: "Claude's status line could not be changed; the server's log says why" } }, 500);
  }
}
