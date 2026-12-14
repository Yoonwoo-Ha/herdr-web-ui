import { createHash } from "node:crypto";
import { join } from "node:path";
import { readStatusline, type StatuslinePayload } from "../../agents/claude/statusline.ts";
import type { UsageCredits, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { gjcRecorded } from "./usage-recorded-gjc.ts";
import { ompRecorded } from "./usage-recorded-omp.ts";
import { FRESH_MS, USER_AGENT, type UsageContext, type Account, type SignIn, type Found, type CredentialHome, type UsageProvider, record, text, number, percent, parseJson, readText, isoTime, requestJson, siblingDirs, keychainOrFile, startOf, fromKeychain } from "./usage-read.ts";

// ---- Claude Code: keychain `Claude Code-credentials` on macOS, else ~/.claude/.credentials.json ----

const FIVE_HOURS = 5 * 3600;
const SEVEN_DAYS = 7 * 86400;

/** the account a Claude Code config file says is signed in: `oauthAccount` in .claude.json */
export function claudeAccount(path: string): Account | null {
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

export function claudeHome(ctx: UsageContext, home: CredentialHome): ClaudeHome {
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

/**
 * The plan a Claude Code sign-in names. Max 20x was renamed Ultra (and Max 5x plain Max) on
 * 2026-10-30, but the sign-in still says "max" for both: only its rate-limit tier tells them apart.
 * Only "max" is looked at, since a Team premium seat shares a Max tier; any other value is kept.
 */
function claudePlan(subscriptionType: string | null, rateLimitTier: string | null): string | null {
  return subscriptionType === "max" && rateLimitTier === "default_claude_max_20x" ? "ultra" : subscriptionType;
}

export function claudeSignIn(source: string | null): SignIn | null {
  const oauth = record(record(parseJson(source))["claudeAiOauth"]);
  const token = text(oauth["accessToken"]);
  return token ? { token, expiresAt: number(oauth["expiresAt"]), plan: claudePlan(text(oauth["subscriptionType"]), text(oauth["rateLimitTier"])) } : null;
}

/** `seconds`: the window's length, which Claude names in the key (`five_hour`, `seven_day`) */
function claudeWindow(value: unknown, kind: UsageWindow["kind"], scope: string | null, seconds: number): UsageWindow | null {
  const window = record(value);
  const used = number(window["utilization"]);
  const resetsAt = isoTime(window["resets_at"]);
  return used === null ? null : { kind, scope, used_percent: percent(used), resets_at: resetsAt, starts_at: startOf(resetsAt, seconds) };
}

/**
 * Claude's windows from the payload its own status line draws (apps/host/agents/claude/statusline.ts): the five-hour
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

export const claude: UsageProvider = {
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
