import { createHash } from "node:crypto";
import { join } from "node:path";
import type { UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { isJsonObject } from "../../platform/http.ts";
import { USER_AGENT, type Account, type SignIn, type UsageProvider, UsageFailed, type Json, record, text, number, percent, readText, isoTime, requestJson, startOf } from "./usage-read.ts";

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

export const devin: UsageProvider = {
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
