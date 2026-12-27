import { join } from "node:path";
import type { UsageCredits, UsageResets, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { USER_AGENT, type UsageContext, type Account, type SignIn, type Found, type UsageProvider, record, text, number, percent, parseJson, readText, isoTime, requestJson, siblingDirs, keychainFound, jwtClaims, jwtExpiry, kindOf, startOf, fromKeychain } from "./usage-read.ts";

// ---- Codex: auth.json under CODEX_HOME, ~/.config/codex or ~/.codex; keychain `Codex Auth` ----

const CODEX_RESETS_TIMEOUT_MS = 5_000;

export function codexSignIn(source: string | null): SignIn | null {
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
    ? { id: legacyId, label: email, ...(verifiedShared ? {} : { localOnly: true as const, ...(user || email ? { person: true as const } : {}) }) }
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

export const codex: UsageProvider = {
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
