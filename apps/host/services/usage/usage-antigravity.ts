import { statSync } from "node:fs";
import { join } from "node:path";
import { meetsMinVersion, parseVersion } from "../../../../packages/protocol/agent-catalog.ts";
import { antigravityAuthMode } from "../../panes/agent-catalog-detect.ts";
import type { UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { type UsageContext, type UsageProvider, UsageFailed, record, text, number, percent, parseJson, isoTime } from "./usage-read.ts";

// ---- Antigravity (Google's Gemini and third-party model quota): its own CLI's `/usage` ----
// Antigravity's terms let other software run its unmodified CLI, not use its sign-in outside it
// (https://antigravity.google/docs/faq): its token file and keyring item are never read, nor its quota service asked.
// The account's email is what the same CLI prints for `agy login --status`.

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

export async function antigravityUsesApiKey(ctx: UsageContext): Promise<boolean> {
  return await antigravityAuthMode(ctx.home, ctx.env["ANTIGRAVITY_APP_DATA_DIR"]) === "gemini-api-key";
}

const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";
const ANTIGRAVITY_VERSION_TIMEOUT_MS = 2_000;
const ANTIGRAVITY_USAGE_TIMEOUT_MS = 23_000;
const ANTIGRAVITY_STATUS_MIN_VERSION = "1.6.1";
const ANTIGRAVITY_STATUS_TIMEOUT_MS = 2_000;
const ANTIGRAVITY_SIGNED_IN = /^Signed in as ([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+) \(Google OAuth\)\.$/;
const EMAIL_MAX_LENGTH = 254;

async function runAntigravityUsage(ctx: UsageContext) {
  const reported = await ctx.run(["agy", "--version"], ANTIGRAVITY_VERSION_TIMEOUT_MS);
  // switched to a Gemini API key while the version was read: no quota to ask for
  if (await antigravityUsesApiKey(ctx)) return null;
  const version = reported === null ? null : parseVersion(reported);
  // Choose before asking for quota: either version gets one read, even when signed out or timed out.
  const argv = version !== null && meetsMinVersion(version, ANTIGRAVITY_USAGE_MIN_VERSION)
    ? ["agy", "usage", "--json"]
    : ["agy", "--print", "/usage", "--output-format", "json", "--print-timeout", "20s"];
  const parsed = parseJson(await ctx.run(argv, ANTIGRAVITY_USAGE_TIMEOUT_MS));
  // Only ask a CLI known to support non-interactive status, after a successful quota read.
  if (record(parsed)["status"] !== "SUCCESS" || version === null || !meetsMinVersion(version, ANTIGRAVITY_STATUS_MIN_VERSION)
    || await antigravityUsesApiKey(ctx)) return { parsed, email: null };
  const status = await ctx.run(["agy", "login", "--status"], ANTIGRAVITY_STATUS_TIMEOUT_MS).catch(() => null);
  const email = ANTIGRAVITY_SIGNED_IN.exec(status?.trim() ?? "")?.[1];
  return { parsed, email: email && email.length <= EMAIL_MAX_LENGTH ? email : null };
}

/** The usage read in flight for a context, including the version check, is shared between reports. */
const antigravityRuns = new WeakMap<UsageContext, ReturnType<typeof runAntigravityUsage>>();
/**
 * Per context, the `/usage` runs in a row that gave no answer since the last that gave numbers; absent until one does,
 * and again after a signed-out answer, a lookup anew (UsageService.invalidate) or too many such runs. Only while it is
 * present is a run with no answer a failure that keeps the last numbers, rather than nothing to show.
 */
const antigravityMisses = new WeakMap<UsageContext, number>();
const ANTIGRAVITY_MISSES_KEPT = 3;

export const antigravity: UsageProvider = {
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
    const result = await run;
    const parsed = result?.parsed ?? null;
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
    // A display label only. Preserve the device-local key used by hidden and removed lists.
    const account = result?.email ? { id: "cli", label: result.email, localOnly: true as const } : null;
    return { plan: null, windows, ...(account ? { account } : {}) };
  },
  forget(ctx) {
    antigravityMisses.delete(ctx);
  },
};
