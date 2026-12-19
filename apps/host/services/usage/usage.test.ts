import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { UsageReport } from "../../../../packages/protocol/protocol.ts";
import { handleSharedUsageRequest, handleStatuslineRequest, handleUsageRequest, MIN_REFRESH_MS, RETRY_MS, sameAccountTag, USAGE_PROVIDERS, UsageService } from "./usage.ts";
import { runCommand } from "./usage-system.ts";
import { FRESH_MS, MAX_READ_BYTES, UsageHttpError, type KeychainRead, type UsageContext, type UsageProvider } from "./usage-read.ts";
import { installStatusline } from "../../agents/claude/statusline-install.ts";
import { STALE_MS } from "../../agents/claude/statusline.ts";
import { UsageLoginService } from "./usage-login.ts";

const NOW = Date.parse("2026-09-29T12:00:00Z");
const HOUR = 3600_000;

function jwt(claims: Record<string, unknown>): string {
  return ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
}

/** `raw`: the body as sent, in place of `body` as JSON; `error`: what fetch throws instead of answering */
type Reply = { status?: number; body?: unknown; raw?: string; error?: Error; headers?: Record<string, string>; gate?: Promise<void> };

let home: string;
let now: number;
let replies: Map<string, Reply>;
let requests: Array<{ url: string; init: RequestInit }>;
let keychain: Map<string, KeychainRead>;
let commands: Map<string, string>;
let commandCalls: string[][];
let absent: Set<string>;

function context(platform: NodeJS.Platform = "linux"): UsageContext {
  return {
    home, platform, env: { USER: "me" },
    now: () => now,
    async fetch(url, init) {
      requests.push({ url, init });
      const reply = replies.get(url);
      if (!reply) throw new Error(`unexpected request ${url}`);
      await reply.gate;
      if (reply.error) throw reply.error;
      return new Response(reply.raw ?? JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200, headers: reply.headers ?? {} });
    },
    keychain: async (service, account) => keychain.get(`${service}|${account ?? ""}`) ?? { status: "missing" },
    run: async (argv) => {
      commandCalls.push(argv);
      return commands.get(argv.join(" ")) ?? null;
    },
    has: (command) => !absent.has(command),
  };
}

function only(id: string) {
  return USAGE_PROVIDERS.filter((provider) => provider.id === id);
}

function write(path: string, value: unknown) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
}

const CODEX_USAGE = "https://chatgpt.com/backend-api/wham/usage";
const CODEX_RESETS = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const CLAUDE_USAGE = "https://api.anthropic.com/api/oauth/usage";

function signInCodex(exp = NOW / 1000 + HOUR / 1000, dir = ".codex", user = "user-1", email = "me@example.com") {
  write(join(home, dir, "auth.json"), {
    tokens: {
      access_token: jwt({ exp, "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_user_id: `${user}__acct-1` }, "https://api.openai.com/profile": { email } }),
      account_id: "acct-1", refresh_token: "r",
    },
  });
}

function codexReply(used = 77): Reply {
  return {
    body: {
      plan_type: "pro",
      rate_limit: {
        primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: NOW / 1000 + 3600 },
        secondary_window: { used_percent: used, limit_window_seconds: 604_800, reset_after_seconds: 7200 },
      },
    },
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "herdr-usage-"));
  now = NOW;
  replies = new Map();
  requests = [];
  keychain = new Map();
  commands = new Map();
  commandCalls = [];
  absent = new Set();
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("providers", () => {
  it("lists nothing when no CLI is signed in, and asks no one", async () => {
    const report = await new UsageService(context("darwin")).report();
    expect(report).toEqual({ server_time: expect.any(String), providers: [] });
    expect(requests).toEqual([]);
  });

  it("reads Codex windows with the account header and names them by length", async () => {
    signInCodex();
    replies.set(CODEX_USAGE, codexReply());
    const report = await new UsageService(context(), only("codex")).report();
    expect(report.providers).toEqual([{
      id: "codex", key: "codex:user-1__acct-1", account: "me@example.com", plan: "pro", problem: null, checked_at: new Date(NOW).toISOString(),
      windows: [
        { kind: "session", scope: null, used_percent: 12, resets_at: new Date(NOW + HOUR).toISOString(), starts_at: new Date(NOW - 4 * HOUR).toISOString() },
        { kind: "week", scope: null, used_percent: 77, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: new Date(NOW + 2 * HOUR - 7 * 24 * HOUR).toISOString() },
      ],
    }]);
    const headers = requests[0]!.init.headers as Record<string, string>;
    expect(headers["authorization"]).toStartWith("Bearer ");
    expect(headers["chatgpt-account-id"]).toBe("acct-1");
  });

  it("prefers the Claude keychain item on macOS and reads the scoped weekly limits", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR, subscriptionType: "max" } }) });
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "file", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { body: {
      five_hour: { utilization: 42, resets_at: "2026-09-29T14:00:00.000Z" },
      seven_day: { utilization: 63.44, resets_at: "2026-10-03T00:00:00Z" },
      seven_day_opus: null,
      seven_day_sonnet: { utilization: 5, resets_at: null },
    } });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer k");
    expect(usage!.plan).toBe("max");
    expect(usage!.windows).toEqual([
      { kind: "session", scope: null, used_percent: 42, resets_at: "2026-09-29T14:00:00.000Z", starts_at: "2026-09-29T09:00:00.000Z" },
      { kind: "week", scope: null, used_percent: 63.4, resets_at: "2026-10-03T00:00:00.000Z", starts_at: "2026-09-26T00:00:00.000Z" },
      { kind: "week", scope: "Sonnet", used_percent: 5, resets_at: null, starts_at: null },
    ]);
  });

  it("names a Claude Max 20x sign-in Ultra by its tier, and keeps every other plan as signed in", async () => {
    // Max 20x was renamed Ultra on 2026-10-30, but the sign-in still says "max": only the tier tells
    replies.set(CLAUDE_USAGE, { body: {} });
    const cases: Array<[string | undefined, string | undefined, string | null]> = [
      ["max", "default_claude_max_20x", "ultra"],
      ["max", "default_claude_max_5x", "max"],
      ["max", undefined, "max"],
      ["team", "default_claude_max_5x", "team"],
      ["ultra", undefined, "ultra"],
    ];
    for (const [subscriptionType, rateLimitTier, plan] of cases) {
      write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR, subscriptionType, rateLimitTier } });
      const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
      expect(usage!.plan, `${subscriptionType} ${rateLimitTier}`).toBe(plan);
    }
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR, subscriptionType: "max", rateLimitTier: "default_claude_max_20x" } }) });
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "file", expiresAt: NOW + HOUR } });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect(usage!.plan).toBe("ultra");
  });

  it("reads Claude's extra usage in its currency, against its monthly cap", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { body: {
      five_hour: { utilization: 42, resets_at: null },
      extra_usage: { is_enabled: true, monthly_limit: 1539, used_credits: 1219, utilization: 79.2, currency: "EUR" },
    } });
    const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(requests.map((request) => request.url)).toEqual([CLAUDE_USAGE]);
    expect(usage!.credits).toEqual({ kind: "spend", currency: "EUR", used: 12.19, limit: 15.39, used_percent: 79.2 });
    expect(usage).not.toHaveProperty("resets");
  });

  it("lists no Claude credits when extra usage is off", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { body: {
      five_hour: { utilization: 42, resets_at: null },
      extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
    } });
    const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(usage).not.toHaveProperty("credits");
  });

  it("reads Claude's uncapped extra usage as spend with no limit, in yen without cents", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { body: { extra_usage: { is_enabled: true, monthly_limit: null, used_credits: 830, utilization: null, currency: "JPY" } } });
    const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(usage!.credits).toEqual({ kind: "spend", currency: "JPY", used: 830, limit: null, used_percent: null });
  });

  it("reads Codex's credit balance and its limit resets with the soonest expiry", async () => {
    signInCodex();
    const reply = codexReply();
    replies.set(CODEX_USAGE, { body: { ...(reply.body as object), credits: { has_credits: true, unlimited: false, balance: "31.84" }, rate_limit_reset_credits: { available_count: 2 } } });
    replies.set(CODEX_RESETS, { body: { available_count: 2, credits: [
      { id: "r1", reset_type: "codex_rate_limits", status: "available", granted_at: "2026-09-20T00:00:00Z", expires_at: new Date(NOW + 30 * HOUR).toISOString() },
      { id: "r2", reset_type: "codex_rate_limits", status: "available", granted_at: "2026-09-21T00:00:00Z", expires_at: new Date(NOW + 8 * HOUR).toISOString() },
      { id: "r3", reset_type: "codex_rate_limits", status: "redeemed", granted_at: "2026-09-19T00:00:00Z", expires_at: new Date(NOW + HOUR).toISOString() },
    ] } });
    const [usage] = (await new UsageService(context(), only("codex")).report()).providers;
    expect(usage!.credits).toEqual({ kind: "balance", balance: 31.84, unlimited: false });
    expect(usage!.resets).toEqual({ available: 2, expires_at: new Date(NOW + 8 * HOUR).toISOString() });
    expect((requests[1]!.init.headers as Record<string, string>)["chatgpt-account-id"]).toBe("acct-1");
  });

  it("keeps Codex's reset count when the list of resets cannot be read, and asks for it only when one is left", async () => {
    signInCodex();
    const reply = codexReply();
    replies.set(CODEX_USAGE, { body: { ...(reply.body as object), credits: { has_credits: false, unlimited: true, balance: null }, rate_limit_reset_credits: { available_count: 1 } } });
    replies.set(CODEX_RESETS, { status: 500 });
    const service = new UsageService(context(), only("codex"));
    const [usage] = (await service.report()).providers;
    expect(usage!.problem).toBeNull();
    expect(usage!.credits).toEqual({ kind: "balance", balance: null, unlimited: true });
    expect(usage!.resets).toEqual({ available: 1, expires_at: null });
    requests.length = 0;
    now += FRESH_MS;
    replies.set(CODEX_USAGE, { body: { ...(reply.body as object), credits: { has_credits: false, unlimited: false, balance: "0" }, rate_limit_reset_credits: { available_count: 0 } } });
    const [later] = (await service.report()).providers;
    expect(requests.map((request) => request.url)).toEqual([CODEX_USAGE]);
    expect(later).not.toHaveProperty("credits");
    expect(later).not.toHaveProperty("resets");
  });

  it("keeps a fresh Codex reading when its list of resets answers 429", async () => {
    signInCodex();
    const reply = codexReply();
    replies.set(CODEX_USAGE, { body: { ...(reply.body as object), rate_limit_reset_credits: { available_count: 1 } } });
    replies.set(CODEX_RESETS, { status: 429, headers: { "retry-after": "3600" } });
    const [usage] = (await new UsageService(context(), only("codex")).report()).providers;
    expect(usage!.problem).toBeNull();
    expect(usage!.windows.map((window) => window.used_percent)).toEqual([12, 77]);
    expect(usage!.resets).toEqual({ available: 1, expires_at: null });
  });

  it("keeps the last credits and resets through a failed read, as it keeps the windows", async () => {
    signInCodex();
    const reply = codexReply();
    replies.set(CODEX_USAGE, { body: { ...(reply.body as object), credits: { has_credits: true, unlimited: false, balance: "12" }, rate_limit_reset_credits: { available_count: 1 } } });
    replies.set(CODEX_RESETS, { body: { available_count: 1, credits: [] } });
    const service = new UsageService(context(), only("codex"));
    await service.report();
    now += FRESH_MS;
    replies.set(CODEX_USAGE, { status: 500 });
    const warn = console.warn;
    console.warn = () => {};
    try {
      const [usage] = (await service.report()).providers;
      expect(usage!.problem).toBe("failed");
      expect(usage!.credits).toEqual({ kind: "balance", balance: 12, unlimited: false });
      expect(usage!.resets).toEqual({ available: 1, expires_at: null });
    } finally {
      console.warn = warn;
    }
  });

  it("reads Claude's windows from the status line Claude's own payload keeps, asking an endpoint that refuses only once", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR, subscriptionType: "max" } }) });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "uuid-1" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "uuid-1" } }, session_id: "s", model: { display_name: "Opus 5.5" }, rate_limits: {
      five_hour: { used_percentage: 17, resets_at: (NOW + 2 * HOUR) / 1000 },
      seven_day: { used_percentage: 64, resets_at: (NOW + 48 * HOUR) / 1000 },
    } });
    utimesSync(path, new Date(NOW), new Date(NOW));
    // the endpoint answers 403 from some networks: the line's numbers stand, and it is not asked again for STALE_MS
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const service = new UsageService(context("darwin"), only("claude"));
    const [usage] = (await service.report()).providers;
    expect(requests).toHaveLength(1);
    now += FRESH_MS;
    expect((await service.report()).providers[0]).toMatchObject({ problem: null, windows: [{ used_percent: 17 }, { used_percent: 64 }] });
    expect(requests).toHaveLength(1);
    expect(usage!.problem).toBeNull();
    expect(usage!.plan).toBe("max");
    expect(usage!.windows).toEqual([
      { kind: "session", scope: null, used_percent: 17, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: new Date(NOW + 2 * HOUR - 5 * HOUR).toISOString() },
      { kind: "week", scope: null, used_percent: 64, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: new Date(NOW + 48 * HOUR - 7 * 24 * HOUR).toISOString() },
    ]);
  });

  it("uses only the captured account's local limits when falling back or between endpoint asks, never for other or unknown accounts", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "personal", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "personal" } });
    write(join(home, ".claude-work", ".credentials.json"), { claudeAiOauth: { accessToken: "work", expiresAt: NOW + HOUR } });
    write(join(home, ".claude-work", ".claude.json"), { oauthAccount: { accountUuid: "work" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "work" } }, rate_limits: { five_hour: { used_percentage: 17 } } });
    utimesSync(path, new Date(NOW), new Date(NOW));
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const refused = await new UsageService(context(), only("claude")).report();
    // only the matched work account takes its local status line; the personal quota request failed
    expect(refused.providers.map((usage) => [usage.key, usage.problem, usage.windows[0]?.used_percent])).toEqual([
      ["claude:personal", "failed", undefined],
      ["claude:work", null, 17],
    ]);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer personal", "Bearer work"]);
    requests.length = 0;
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 42 } } });
    write(path, { rate_limits: { five_hour: { used_percentage: 99 } } });
    utimesSync(path, new Date(NOW), new Date(NOW));
    expect((await new UsageService(context(), only("claude")).report()).providers.map((usage) => usage.windows[0]?.used_percent)).toEqual([42, 42]);
    expect(requests).toHaveLength(2);
  });

  it("falls back to the Claude endpoint when every captured usage window has reset", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 99, resets_at: NOW / 1000 } } });
    utimesSync(path, new Date(NOW - 60_000), new Date(NOW - 60_000));
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1 } } });
    const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(usage?.windows[0]?.used_percent).toBe(1);
    expect(requests).toHaveLength(1);
  });

  it("invalidates a cached local reading at its reset instead of waiting for the report TTL", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 99, resets_at: (NOW + 60_000) / 1000 } } });
    utimesSync(path, new Date(NOW), new Date(NOW));
    replies.set(CLAUDE_USAGE, { status: 500 });
    const service = new UsageService(context(), only("claude"));
    expect((await service.report()).providers[0]?.windows[0]?.used_percent).toBe(99);
    expect(requests).toHaveLength(1);
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1 } } });
    now += 60_000;
    expect((await service.report()).providers[0]?.windows[0]?.used_percent).toBe(1);
    expect(requests).toHaveLength(2);
  });

  it("accepts matched local Claude limits with an expired token but never sends that token", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "expired", expiresAt: NOW - HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 17 } } });
    utimesSync(path, new Date(NOW), new Date(NOW));
    const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(usage?.problem).toBeNull();
    expect(usage?.windows[0]?.used_percent).toBe(17);
    rmSync(path);
    const [missing] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(missing?.problem).toBe("expired");
    expect(requests).toEqual([]);
  });

  it("prefers the live endpoint over an hours-old capture, and falls back to the capture when the endpoint refuses", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    const taken = NOW - 4 * HOUR;
    const capture = (fiveHourResets: number) => {
      write(path, { _herdr: { account: { id: "a" } }, rate_limits: {
        five_hour: { used_percentage: 17, resets_at: fiveHourResets / 1000 }, seven_day: { used_percentage: 30, resets_at: (NOW + 48 * HOUR) / 1000 },
      } });
      utimesSync(path, new Date(taken), new Date(taken));
    };
    capture(NOW + HOUR);
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 42 }, seven_day: { utilization: 55 } } });
    // an hours-old capture does not override a live 200 answer (e.g. after activity on another PC)
    const [live] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(live).toMatchObject({ problem: null, checked_at: new Date(NOW).toISOString(), windows: [{ used_percent: 42 }, { used_percent: 55 }] });
    expect(requests).toHaveLength(1);
    // when the endpoint refuses, the hours-old capture still stands in with both standing windows
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const [standing] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(standing).toMatchObject({ problem: null, checked_at: new Date(taken).toISOString(), windows: [{ used_percent: 17 }, { used_percent: 30 }] });
    expect(requests).toHaveLength(2);
    // once its five hours have started over, only the standing week falls back on 403
    capture(NOW - 60_000);
    const [refused] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(refused).toMatchObject({ problem: null, checked_at: new Date(taken).toISOString(), windows: [{ used_percent: 30 }] });
    expect(requests).toHaveLength(3);
    // even a capture a minute old is not taken once a window it named has started over
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 42 } } });
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 17, resets_at: (NOW - 1000) / 1000 }, seven_day: { used_percentage: 30, resets_at: (NOW + 48 * HOUR) / 1000 } } });
    utimesSync(path, new Date(NOW - 60_000), new Date(NOW - 60_000));
    expect((await new UsageService(context(), only("claude")).report()).providers[0]?.windows[0]?.used_percent).toBe(42);
    expect(requests).toHaveLength(4);
  });

  it("lets an explicit refresh bypass a fresh status line and never regresses a newer live reading to an older capture", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 8 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 20, resets_at: new Date(NOW + 4 * HOUR).toISOString() } } });
    const service = new UsageService(context(), only("claude"));
    expect((await service.report()).providers[0]?.windows[0]?.used_percent).toBe(20);
    expect(requests).toHaveLength(1);
    // a new status line is drawn on this PC at NOW + 5m: fresh (< FRESH_MS), so automatic poll skips the endpoint
    now += FRESH_MS;
    const drawnAt = now;
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 35, resets_at: (now + 3 * HOUR) / 1000 } } });
    utimesSync(path, new Date(drawnAt), new Date(drawnAt));
    expect((await service.report()).providers[0]?.windows[0]?.used_percent).toBe(35);
    expect(requests).toHaveLength(1);
    // meanwhile another PC burns usage to 82%; manual refresh past MIN_REFRESH_MS asks the endpoint and takes 82%
    now += MIN_REFRESH_MS;
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 82, resets_at: new Date(now + 3 * HOUR).toISOString() } } });
    expect((await service.report(true)).providers[0]?.windows[0]?.used_percent).toBe(82);
    expect(requests).toHaveLength(2);
    // even if a subsequent live ask fails, the older status line (drawnAt < checked_at) never overwrites 82%
    now += FRESH_MS;
    replies.set(CLAUDE_USAGE, { status: 500 });
    const warn = console.warn;
    console.warn = () => {};
    try {
      const kept = (await service.report()).providers[0];
      expect(kept).toMatchObject({ problem: "failed", windows: [{ used_percent: 82 }] });
    } finally { console.warn = warn; }
  });

  it("throttles automatic endpoint probes to once per STALE_MS when a 403 network falls back to a status line", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 24 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 25, resets_at: (NOW + 4 * HOUR) / 1000 } } });
    utimesSync(path, new Date(NOW - 10 * 60_000), new Date(NOW - 10 * 60_000));
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const service = new UsageService(context(), only("claude"));
    expect((await service.report()).providers[0]).toMatchObject({ problem: null, windows: [{ used_percent: 25 }] });
    expect(requests).toHaveLength(1);
    // subsequent polls over the next hour keep serving the fallback without hammering the 403 endpoint
    for (let step = 0; step < 6; step++) {
      now += FRESH_MS;
      expect((await service.report()).providers[0]).toMatchObject({ problem: null, windows: [{ used_percent: 25 }] });
    }
    expect(requests).toHaveLength(1);
    // an explicit refresh past MIN_REFRESH_MS still probes to detect network recovery
    now += MIN_REFRESH_MS;
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 61, resets_at: new Date(NOW + 4 * HOUR).toISOString() } } });
    expect((await service.report(true)).providers[0]).toMatchObject({ problem: null, windows: [{ used_percent: 61 }] });
    expect(requests).toHaveLength(2);
  });

  it("shows a status-line reading that comes during a 429's backoff, without asking the endpoint, and keeps the offer meanwhile", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 2 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    replies.set(CLAUDE_USAGE, { status: 429, headers: { "retry-after": "3600" } });
    const service = new UsageService(context(), only("claude"));
    expect((await service.report()).providers[0]).toMatchObject({ problem: "rate_limited", statusline_offer: true });
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers[0]).toMatchObject({ problem: "rate_limited", statusline_offer: true });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 37, resets_at: (NOW + HOUR) / 1000 } } });
    utimesSync(path, new Date(now), new Date(now));
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers[0]).toMatchObject({ problem: null, windows: [{ used_percent: 37 }] });
    expect(requests).toHaveLength(1);
  });

  it("asks the endpoint over a capture whose window names no reset once it is minutes old", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 96 } } });
    utimesSync(path, new Date(NOW - 30 * 60_000), new Date(NOW - 30 * 60_000));
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 4 } } });
    expect((await new UsageService(context(), only("claude")).report()).providers[0]?.windows[0]?.used_percent).toBe(4);
    expect(requests).toHaveLength(1);
  });

  it("reads again when a fallback capture grows too old, and keeps what only the endpoint gives beside it", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 8 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    replies.set(CLAUDE_USAGE, { body: { seven_day: { utilization: 20, resets_at: new Date(NOW + 48 * HOUR).toISOString() }, seven_day_opus: { utilization: 100, resets_at: new Date(NOW + 48 * HOUR).toISOString() },
      extra_usage: { is_enabled: true, monthly_limit: 2000, used_credits: 1321, utilization: 66, currency: "USD" } } });
    const service = new UsageService(context(), only("claude"));
    await service.report();
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { seven_day: { used_percentage: 17, resets_at: (NOW + 48 * HOUR) / 1000 } } });
    // six hours later the capture was taken 1 minute after the initial read (newer than kept.checked_at, 5h59m old now)
    now += 6 * HOUR;
    const taken = now - (6 * HOUR - 60_000);
    utimesSync(path, new Date(taken), new Date(taken));
    replies.set(CLAUDE_USAGE, { status: 500 });
    const [merged] = (await service.report()).providers;
    expect(merged!.windows.map((window) => [window.scope, window.used_percent])).toEqual([[null, 17], ["Opus", 100]]);
    expect(merged!.credits).toMatchObject({ kind: "spend", used: 13.21 });
    expect(requests).toHaveLength(2);
    // a minute later the capture is six hours old: no longer a reading, so the endpoint is asked though FRESH_MS has not passed
    replies.set(CLAUDE_USAGE, { body: { seven_day: { utilization: 20, resets_at: new Date(NOW + 48 * HOUR).toISOString() } } });
    now += 61_000;
    expect((await service.report()).providers[0]!.windows[0]!.used_percent).toBe(20);
    expect(requests).toHaveLength(3);
  });

  it("asks the endpoint beside a fresh status line for a model's own week, once and again once STALE_MS has passed (#4908)", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 24 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    // a session Ovis started keeps the status line fresh, from the server's start on
    const capture = (fiveHour: number) => {
      write(path, { _herdr: { account: { id: "a" } }, rate_limits: {
        five_hour: { used_percentage: fiveHour, resets_at: (now + HOUR) / 1000 }, seven_day: { used_percentage: 64, resets_at: (NOW + 96 * HOUR) / 1000 },
      } });
      utimesSync(path, new Date(now), new Date(now));
    };
    const fable = (percent: number, fiveHour = 17): Reply => ({ body: { five_hour: { utilization: fiveHour }, seven_day: { utilization: 64 },
      limits: [{ kind: "weekly_scoped", percent, resets_at: new Date(NOW + 96 * HOUR).toISOString(), scope: { model: { display_name: "Fable" } } }] } });
    replies.set(CLAUDE_USAGE, fable(79, 99));
    capture(17);
    const service = new UsageService(context(), only("claude"));
    const windows = async () => (await service.report()).providers[0]!.windows.map((window) => [window.scope, window.used_percent]);
    // when the endpoint answers 200, its live five-hour and weekly numbers win alongside the model's own week
    expect(await windows()).toEqual([[null, 99], [null, 64], ["Fable", 79]]);
    expect(requests).toHaveLength(1);
    // once a fresh capture is drawn within FRESH_MS, the endpoint stays unasked for STALE_MS while keeping Fable
    now += FRESH_MS;
    capture(18);
    expect(await windows()).toEqual([[null, 18], [null, 64], ["Fable", 79]]);
    expect(requests).toHaveLength(1);
    // once STALE_MS has passed, the endpoint is asked again for all limits including Fable
    now = NOW + STALE_MS;
    capture(19);
    replies.set(CLAUDE_USAGE, fable(81, 22));
    expect(await windows()).toEqual([[null, 22], [null, 64], ["Fable", 81]]);
    expect(requests).toHaveLength(2);
  });

  it("drops a model's own week the endpoint gave beside a fresh status line once that week starts over", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 24 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: {
      five_hour: { used_percentage: 17, resets_at: (NOW + HOUR) / 1000 }, seven_day: { used_percentage: 64, resets_at: (NOW + 96 * HOUR) / 1000 },
    } });
    utimesSync(path, new Date(NOW), new Date(NOW));
    replies.set(CLAUDE_USAGE, { body: { limits: [{ kind: "weekly_scoped", percent: 99, resets_at: new Date(NOW + 60_000).toISOString(), scope: { model: { display_name: "Fable" } } }] } });
    const service = new UsageService(context(), only("claude"));
    const scopes = async () => (await service.report()).providers[0]!.windows.map((window) => window.scope);
    expect(await scopes()).toEqual([null, null, "Fable"]);
    now += 60_000;
    expect(await scopes()).toEqual([null, null]);
    expect(requests).toHaveLength(1);
  });

  it("keeps a supplemental status-line window's older timestamp while advancing live checked_at across consecutive partial Claude refreshes", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 24 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    const statuslineAt = NOW - 2 * 60_000;
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 20, resets_at: (NOW + HOUR) / 1000 } } });
    utimesSync(path, new Date(statuslineAt), new Date(statuslineAt));
    const service = new UsageService(context(), only("claude"));

    // First live read omits five_hour -> supplemented from the 2-minute-old status line with its own checked_at
    replies.set(CLAUDE_USAGE, { body: { limits: [{ kind: "weekly_scoped", percent: 40, resets_at: new Date(NOW + 48 * HOUR).toISOString(), scope: { model: { display_name: "Fable" } } }] } });
    const first = (await service.report()).providers[0]!;
    expect(first.checked_at).toBe(new Date(NOW).toISOString());
    expect(first.windows.map((w) => [w.scope, w.used_percent, w.checked_at])).toEqual([
      [null, 20, new Date(statuslineAt).toISOString()],
      ["Fable", 40, undefined],
    ]);

    // Second forced live refresh 30s later changes Fable 40% -> 80% with the same unchanged status-line capture
    now += 30_000;
    replies.set(CLAUDE_USAGE, { body: { limits: [{ kind: "weekly_scoped", percent: 80, resets_at: new Date(NOW + 48 * HOUR).toISOString(), scope: { model: { display_name: "Fable" } } }] } });
    const second = (await service.report(true)).providers[0]!;
    expect(second.checked_at).toBe(new Date(now).toISOString());
    expect(second.checked_at).not.toBe(first.checked_at);
    expect(second.windows.map((w) => [w.scope, w.used_percent, w.checked_at])).toEqual([
      [null, 20, new Date(statuslineAt).toISOString()],
      ["Fable", 80, undefined],
    ]);
  });

  it("keeps a fresh supplemental session window on the second partial Claude refresh even when the status line also holds an older overlapping week window", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 24 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    const statuslineAt = NOW - 60_000;
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: {
      five_hour: { used_percentage: 25, resets_at: (NOW + HOUR) / 1000 },
      seven_day: { used_percentage: 30, resets_at: (NOW + 48 * HOUR) / 1000 },
    } });
    utimesSync(path, new Date(statuslineAt), new Date(statuslineAt));
    const service = new UsageService(context(), only("claude"));

    replies.set(CLAUDE_USAGE, { body: { seven_day: { utilization: 40, resets_at: new Date(NOW + 48 * HOUR).toISOString() } } });
    const first = (await service.report()).providers[0]!;
    expect(first.windows.map((w) => [w.kind, w.used_percent, w.checked_at])).toEqual([
      ["session", 25, new Date(statuslineAt).toISOString()],
      ["week", 40, undefined],
    ]);

    now += 30_000;
    replies.set(CLAUDE_USAGE, { body: { seven_day: { utilization: 80, resets_at: new Date(NOW + 48 * HOUR).toISOString() } } });
    const second = (await service.report(true)).providers[0]!;
    expect(second.checked_at).toBe(new Date(now).toISOString());
    expect(second.windows.map((w) => [w.kind, w.used_percent, w.checked_at])).toEqual([
      ["session", 25, new Date(statuslineAt).toISOString()],
      ["week", 80, undefined],
    ]);
  });

  it("names what a failed Claude read ran into, and offers the status line for it and for a 429", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    const read = async (reply: Reply) => {
      replies.set(CLAUDE_USAGE, reply);
      return (await new UsageService(context(), only("claude")).report()).providers[0];
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await read({ status: 529, body: { type: "error", error: { type: "overloaded_error" } } })).toMatchObject({ problem: "failed", failure: "upstream", statusline_offer: true });
      expect(await read({ raw: "<!DOCTYPE html><title>Just a moment...</title>" })).toMatchObject({ problem: "failed", failure: "bad_response", statusline_offer: true });
      expect(await read({ error: new DOMException("The operation timed out.", "TimeoutError") })).toMatchObject({ problem: "failed", failure: "timeout" });
      expect(await read({ error: Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" }) })).toMatchObject({ problem: "failed", failure: "network" });
      const notFound = await read({ status: 404 });
      expect(notFound).toMatchObject({ problem: "failed", statusline_offer: true });
      expect(notFound).not.toHaveProperty("failure");
      expect(await read({ status: 429, headers: { "retry-after": "60" } })).toMatchObject({ problem: "rate_limited", statusline_offer: true });
      installStatusline({ home });
      expect(await read({ status: 529 })).not.toHaveProperty("statusline_offer");
    } finally { console.warn = warn; }
  });

  it("offers the status line for a 403 to a token that has not expired, never for a real expiry or once it is on", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const read = async () => (await new UsageService(context(), only("claude")).report()).providers[0];
    expect(await read()).toMatchObject({ problem: "failed", statusline_offer: true });
    replies.set(CLAUDE_USAGE, { status: 401, body: {} });
    expect(await read()).toMatchObject({ problem: "expired" });
    expect(await read()).not.toHaveProperty("statusline_offer");
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    installStatusline({ home });
    expect(await read()).not.toHaveProperty("statusline_offer");
    expect((await read())?.problem).toBe("failed");
  });

  it("caps retry wait at the token's expiry after a refused Claude 403 so real expiry surfaces promptly", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 10_000 } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const service = new UsageService(context(), only("claude"));
    expect((await service.report()).providers[0]).toMatchObject({ problem: "failed", statusline_offer: true });
    expect(requests).toHaveLength(1);
    now += 5_000;
    expect((await service.report()).providers[0]).toMatchObject({ problem: "failed", statusline_offer: true });
    expect(requests).toHaveLength(1);
    // Once the token's expiry passes (well before RETRY_MS), the cached refusal lapses and reports expired without another network call
    now += 5_000;
    const expired = (await service.report()).providers[0];
    expect(expired).toMatchObject({ problem: "expired" });
    expect(expired).not.toHaveProperty("statusline_offer");
    expect(requests).toHaveLength(1);
  });

  it("reports expired instead of failed when a Claude token expires while a 403 request is in flight", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 5_000 } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const base = context();
    const slowCtx: UsageContext = {
      ...base,
      fetch: async () => {
        now += 6_000;
        return new Response(JSON.stringify({ error: { message: "Request not allowed" } }), { status: 403, headers: { "content-type": "application/json" } });
      },
    };
    const [usage] = (await new UsageService(slowCtx, only("claude")).report()).providers;
    expect(usage).toMatchObject({ problem: "expired" });
    expect(usage).not.toHaveProperty("statusline_offer");
  });

  it("offers the status line only for the sign-in whose config directory the switch changes", async () => {
    write(join(home, ".claude-work", ".credentials.json"), { claudeAiOauth: { accessToken: "work", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const [elsewhere] = (await new UsageService(context(), only("claude")).report()).providers;
    expect(elsewhere).toMatchObject({ problem: "failed" });
    expect(elsewhere).not.toHaveProperty("statusline_offer");
    const configured = { ...context(), env: { ...context().env, CLAUDE_CONFIG_DIR: join(home, ".claude-work") } };
    const [switched] = (await new UsageService(configured, only("claude")).report()).providers;
    expect(switched).toMatchObject({ problem: "failed", statusline_offer: true });
  });

  it("takes a CLAUDE_CONFIG_DIR named default as a path, not as the default ~/.claude", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const [usage] = (await new UsageService({ ...context(), env: { ...context().env, CLAUDE_CONFIG_DIR: "default" } }, only("claude")).report()).providers;
    expect(usage).toMatchObject({ problem: "failed" });
    expect(usage).not.toHaveProperty("statusline_offer");
  });

  it("offers the status line when CLAUDE_CONFIG_DIR names the default ~/.claude, however it is spelled", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    for (const spelled of [join(home, ".claude"), `${join(home, ".claude")}/`]) {
      const [usage] = (await new UsageService({ ...context(), env: { ...context().env, CLAUDE_CONFIG_DIR: spelled } }, only("claude")).report()).providers;
      expect(usage).toMatchObject({ problem: "failed", statusline_offer: true });
    }
  });

  it("answers a failed switch without quoting Claude's settings or a command saved in them", async () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    const service = new UsageService(context(), only("claude"));
    const post = () => handleStatuslineRequest(new Request("http://x/api/usage/statusline", { method: "POST", body: JSON.stringify({ enabled: true }) }), service);
    expect((await post()).status).toBe(200);
    // a command that runs the installed wrapper behind a secret of its own is refused, not wrapped
    const wrapper = join(home, ".claude", "herdr-statusline", "statusline-tee.sh");
    write(join(home, ".claude", "settings.json"), { statusLine: { type: "command", command: `API_KEY=FAKE_SECRET_FOR_TEST sh ${wrapper}` } });
    const refused = await post();
    expect(refused.status).toBe(409);
    expect(await refused.text()).not.toContain("FAKE_SECRET_FOR_TEST");
    writeFileSync(join(home, ".claude", "settings.json"), "{ \"statusLine\": API_KEY=FAKE_SECRET_FOR_TEST");
    const broken = await post();
    expect(broken.status).toBe(500);
    expect(await broken.text()).not.toContain("FAKE_SECRET_FOR_TEST");
  });

  it("answers a turn-off it could only do in part as refused, not as off", async () => {
    mkdirSync(join(home, ".claude"), { recursive: true });
    const service = new UsageService(context(), only("claude"));
    const post = (enabled: boolean) => handleStatuslineRequest(new Request("http://x/api/usage/statusline", { method: "POST", body: JSON.stringify({ enabled }) }), service);
    expect((await post(true)).status).toBe(200);
    const wrapper = join(home, ".claude", "herdr-statusline", "statusline-tee.sh");
    write(join(home, ".claude", "settings.json"), { statusLine: { type: "command", command: `sh ${wrapper}` } });
    const kept = await post(false);
    expect(kept.status).toBe(409);
    expect(existsSync(wrapper)).toBe(true);
  });

  it("never offers the status line where it cannot run", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const [usage] = (await new UsageService(context(), only("claude")).report()).providers;
      expect(usage).toMatchObject({ problem: "failed" });
      expect(usage).not.toHaveProperty("statusline_offer");
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("keeps a newer endpoint answer over an older capture when a later refresh is refused", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "k", expiresAt: NOW + 2 * HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "a" } });
    const path = join(home, ".herdr", "statusline-last.json");
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 42 } } });
    // a capture whose five hours started over is not taken before the endpoint
    write(path, { _herdr: { account: { id: "a" } }, rate_limits: { five_hour: { used_percentage: 17, resets_at: (NOW - 60_000) / 1000 }, seven_day: { used_percentage: 30 } } });
    utimesSync(path, new Date(NOW - 10 * 60_000), new Date(NOW - 10 * 60_000));
    const service = new UsageService(context(), only("claude"));
    expect((await service.report()).providers[0]).toMatchObject({ problem: null, windows: [{ used_percent: 42 }] });
    now += 6 * 60_000;
    replies.set(CLAUDE_USAGE, { status: 403, body: { error: { message: "Request not allowed" } } });
    expect((await service.report()).providers[0]).toMatchObject({ problem: "failed", checked_at: new Date(NOW).toISOString(), windows: [{ used_percent: 42 }] });
    expect(requests).toHaveLength(2);
  });

  it("reads Claude's other per-model weekly limits from `limits`, after the flat fields", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR, subscriptionType: "max" } }) });
    replies.set(CLAUDE_USAGE, { body: {
      five_hour: { utilization: 42, resets_at: "2026-09-29T14:00:00.000Z" },
      seven_day_sonnet: { utilization: 5, resets_at: null },
      limits: [
        { kind: "session", group: "session", percent: 42, resets_at: "2026-09-29T14:00:00.000Z", scope: null },
        { kind: "weekly_scoped", group: "weekly", percent: 30.04, resets_at: "2026-10-11T19:59:00Z", scope: { model: { display_name: "Fable" } } },
        { kind: "weekly_scoped", group: "weekly", percent: 9, resets_at: null, scope: { model: { display_name: "Sonnet" } } },
        { kind: "weekly_scoped", group: "weekly", percent: 12, resets_at: null, scope: { model: null } },
      ],
    } });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect(usage!.windows).toEqual([
      { kind: "session", scope: null, used_percent: 42, resets_at: "2026-09-29T14:00:00.000Z", starts_at: "2026-09-29T09:00:00.000Z" },
      { kind: "week", scope: "Sonnet", used_percent: 5, resets_at: null, starts_at: null },
      { kind: "week", scope: "Fable", used_percent: 30, resets_at: "2026-10-11T19:59:00.000Z", starts_at: null },
    ]);
  });

  it("reads the Claude credentials file when Claude Code refreshed it but not the keychain item", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "stale", expiresAt: NOW - HOUR } }) });
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "file", expiresAt: NOW + 8 * HOUR } });
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer file");
    expect(usage!.problem).toBeNull();
  });

  it("keeps the Claude keychain item when the credentials file is older", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + 8 * HOUR } }) });
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "old", expiresAt: NOW - HOUR } });
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    await new UsageService(context("darwin"), only("claude")).report();
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer k");
  });

  it("reads the later of two unexpired Claude sign-ins, and keeps a keychain item that names no expiry", async () => {
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } }) });
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "file", expiresAt: NOW + 8 * HOUR } });
    await new UsageService(context("darwin"), only("claude")).report();
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer file");

    requests.length = 0;
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k" } }) });
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "old", expiresAt: NOW - HOUR } });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer k");
    expect(usage!.problem).toBeNull();
  });

  it("reads Claude's surface limits, and its plan-wide rows from `limits` when the flat fields are absent", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "k", expiresAt: NOW + HOUR } }) });
    replies.set(CLAUDE_USAGE, { body: { limits: [
      { kind: "session", group: "session", percent: 20, resets_at: "2026-09-29T14:00:00Z", scope: null },
      { kind: "weekly_all", group: "weekly", percent: 35, resets_at: "2026-10-04T00:00:00Z", scope: null },
      { kind: "weekly_scoped", group: "weekly", percent: 61, resets_at: "2026-10-04T00:00:00Z", scope: { model: null, surface: { display_name: "Claude Design" } } },
      { kind: "weekly_scoped", group: "weekly", percent: 61, resets_at: null, scope: { surface: { display_name: "Claude Design" } } },
      { kind: "overage", group: "overage", percent: 50, resets_at: null, scope: null },
    ] } });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect(usage!.windows).toEqual([
      { kind: "session", scope: null, used_percent: 20, resets_at: "2026-09-29T14:00:00.000Z", starts_at: null },
      { kind: "week", scope: null, used_percent: 35, resets_at: "2026-10-04T00:00:00.000Z", starts_at: null },
      { kind: "week", scope: "Claude Design", used_percent: 61, resets_at: "2026-10-04T00:00:00.000Z", starts_at: null },
    ]);
  });

  it("reads a Codex model's own limits from `additional_rate_limits`, named as Codex names them", async () => {
    signInCodex();
    replies.set(CODEX_USAGE, { body: { ...codexReply().body as object, additional_rate_limits: [
      { limit_name: "GPT-5.3-Codex-Spark", metered_feature: "codex_bengalfox", rate_limit: { allowed: true, limit_reached: false,
        primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_after_seconds: 1800, reset_at: NOW / 1000 + 1800 },
        secondary_window: { used_percent: 8, limit_window_seconds: 604_800, reset_after_seconds: 86_400, reset_at: NOW / 1000 + 86_400 } } },
      { limit_name: "GPT-5.5-Mini", metered_feature: "codex_other", rate_limit: null },
    ] } });
    const [usage] = (await new UsageService(context(), only("codex")).report()).providers;
    expect(usage!.windows.slice(2)).toEqual([
      { kind: "session", scope: "GPT-5.3-Codex-Spark", used_percent: 40, resets_at: new Date(NOW + 1800_000).toISOString(), starts_at: new Date(NOW + 1800_000 - 5 * HOUR).toISOString() },
      { kind: "week", scope: "GPT-5.3-Codex-Spark", used_percent: 8, resets_at: new Date(NOW + 24 * HOUR).toISOString(), starts_at: new Date(NOW - 6 * 24 * HOUR).toISOString() },
    ]);
    expect(usage!.windows.slice(0, 2).map((window) => window.scope)).toEqual([null, null]);
  });

  it("lists each Codex account once, from ~/.codex and a ~/.codex-* sibling", async () => {
    signInCodex(NOW / 1000 + 3600, ".codex", "user-1", "work@example.com");
    signInCodex(NOW / 1000 + 7200, ".codex-personal", "user-2", "me@example.com");
    signInCodex(NOW / 1000 + 5400, ".codex-copy", "user-1", "work@example.com");
    replies.set(CODEX_USAGE, codexReply());
    const report = await new UsageService(context(), only("codex")).report();
    expect(report.providers.map((usage) => [usage.key, usage.account])).toEqual([
      ["codex:user-1__acct-1", "work@example.com"],
      ["codex:user-2__acct-1", "me@example.com"],
    ]);
  });

  it.skipIf(process.platform === "win32")("lists a Codex account whose ~/.codex-* dir is the user's own link to their folder", async () => {
    signInCodex(NOW / 1000 + 3600, ".codex", "user-1", "work@example.com");
    signInCodex(NOW / 1000 + 7200, "dotfiles-codex", "user-2", "me@example.com");
    symlinkSync(join(home, "dotfiles-codex"), join(home, ".codex-personal"), "dir");
    replies.set(CODEX_USAGE, codexReply());
    const report = await new UsageService(context(), only("codex")).report();
    expect(report.providers.map((usage) => [usage.key, usage.account])).toEqual([
      ["codex:user-1__acct-1", "work@example.com"],
      ["codex:user-2__acct-1", "me@example.com"],
    ]);
  });

  it("keeps workspace-only Codex credentials without a user ID place-keyed so different team members never collide", async () => {
    const tokenFor = (email: string) => jwt({ exp: NOW / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_plan_type: "team" }, "https://api.openai.com/profile": { email } });
    write(join(home, ".codex", "auth.json"), { tokens: { access_token: tokenFor("alice@team.test"), account_id: "ws-shared" } });
    write(join(home, ".codex-bob", "auth.json"), { tokens: { access_token: tokenFor("bob@team.test"), account_id: "ws-shared" } });
    replies.set(CODEX_USAGE, codexReply());
    const report = await new UsageService(context(), only("codex")).report();
    expect(report.providers).toHaveLength(2);
    expect(report.providers.map((u) => u.account).sort()).toEqual(["alice@team.test", "bob@team.test"]);
    expect(new Set(report.providers.map((u) => u.key)).size).toBe(2);
    for (const usage of report.providers) {
      expect(usage.key).toMatch(/^codex@[0-9a-f]{12}$/);
    }
  });

  it("preserves the last known Codex account and reading when macOS Keychain temporarily locks, yet replaces it on a real switch", async () => {
    const codexCred = (user: string, email: string) => JSON.stringify({
      tokens: {
        access_token: jwt({ exp: NOW / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_user_id: `${user}__acct-1` }, "https://api.openai.com/profile": { email } }),
        account_id: "acct-1",
      },
    });
    keychain.set("Codex Auth|", { status: "found", value: codexCred("user-1", "alice@example.com") });
    replies.set(CODEX_USAGE, { body: { plan_type: "plus", rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_at: NOW / 1000 + 3600 } } } });
    const service = new UsageService(context("darwin"), only("codex"));

    const first = (await service.report()).providers[0]!;
    expect(first).toMatchObject({ key: "codex:user-1__acct-1", account: "alice@example.com", problem: null, windows: [{ used_percent: 42 }] });

    // Keychain locks temporarily: preserve account identity, reading, and original timestamp with problem: "locked"
    now += FRESH_MS;
    keychain.set("Codex Auth|", { status: "locked" });
    const locked = (await service.report()).providers[0]!;
    expect(locked).toMatchObject({
      key: "codex:user-1__acct-1",
      account: "alice@example.com",
      problem: "locked",
      windows: [{ used_percent: 42 }],
      checked_at: first.checked_at,
    });

    // Keychain unlocks holding a different account: drops Alice's numbers cleanly
    now += FRESH_MS;
    keychain.set("Codex Auth|", { status: "found", value: codexCred("user-2", "bob@example.com") });
    replies.set(CODEX_USAGE, { body: { plan_type: "pro", rate_limit: { primary_window: { used_percent: 9, limit_window_seconds: 18000, reset_at: NOW / 1000 + 3600 } } } });
    const unlocked = (await service.report()).providers[0]!;
    expect(unlocked).toMatchObject({ key: "codex:user-2__acct-1", account: "bob@example.com", problem: null, windows: [{ used_percent: 9 }] });
  });

  it("finds a second Claude account in a ~/.claude-* config dir, named by its .claude.json", async () => {
    const credentials = (token: string) => JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: NOW + HOUR } });
    const dir = join(home, ".claude-work");
    keychain.set("Claude Code-credentials|me", { status: "found", value: credentials("personal") });
    keychain.set(`Claude Code-credentials-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}|me`, { status: "found", value: credentials("work") });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "uuid-1", emailAddress: "me@example.com" } });
    write(join(dir, ".claude.json"), { oauthAccount: { accountUuid: "uuid-2", emailAddress: "work@example.com" } });
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    const report = await new UsageService(context("darwin"), only("claude")).report();
    expect(report.providers.map((usage) => [usage.key, usage.account])).toEqual([["claude:uuid-1", "me@example.com"], ["claude:uuid-2", "work@example.com"]]);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer personal", "Bearer work"]);
  });

  it.skipIf(process.platform === "win32")("finds a second Claude account whose ~/.claude-* config dir is the user's own link, keyed by the link's path", async () => {
    const credentials = (token: string) => JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: NOW + HOUR } });
    // a second config dir that links back to ~/.claude: Claude Code keeps that account's .claude.json in ~/.claude and
    // names its keychain item after the link's path, as CLAUDE_CONFIG_DIR gave it
    const link = join(home, ".claude-work");
    write(join(home, ".claude", ".claude.json"), { oauthAccount: { accountUuid: "uuid-2", emailAddress: "work@example.com" } });
    symlinkSync(join(home, ".claude"), link, "dir");
    keychain.set("Claude Code-credentials|me", { status: "found", value: credentials("personal") });
    keychain.set(`Claude Code-credentials-${createHash("sha256").update(link).digest("hex").slice(0, 8)}|me`, { status: "found", value: credentials("work") });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "uuid-1", emailAddress: "me@example.com" } });
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    const report = await new UsageService(context("darwin"), only("claude")).report();
    expect(report.providers.map((usage) => [usage.key, usage.account])).toEqual([["claude:uuid-1", "me@example.com"], ["claude:uuid-2", "work@example.com"]]);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer personal", "Bearer work"]);
  });

  it.skipIf(process.platform === "win32")("reads a sign-in once where a ~/.claude-* link and the default home share ~/.claude's credentials file", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "shared", expiresAt: NOW + HOUR } });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "uuid-1", emailAddress: "me@example.com" } });
    symlinkSync(join(home, ".claude"), join(home, ".claude-work"), "dir");
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    const report = await new UsageService(context("linux"), only("claude")).report();
    expect(report.providers.map((usage) => [usage.key, usage.account])).toEqual([["claude:uuid-1", "me@example.com"]]);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer shared"]);
  });

  it.skipIf(process.platform === "win32")("skips a ~/.claude-* link that is not the user's own, leads to a folder not theirs, or names no folder", async () => {
    const credentials = (token: string) => JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: NOW + HOUR } });
    const linkTo = (name: string, target: string) => {
      const link = join(home, name);
      symlinkSync(join(home, target), link);
      keychain.set(`Claude Code-credentials-${createHash("sha256").update(link).digest("hex").slice(0, 8)}|me`, { status: "found", value: credentials(name) });
      return link;
    };
    write(join(home, "theirs", ".claude.json"), { oauthAccount: { accountUuid: "uuid-3" } });
    write(join(home, "plain.json"), {});
    const foreignLink = linkTo(".claude-foreign-link", "theirs");
    const foreignTarget = linkTo(".claude-foreign-target", "theirs");
    linkTo(".claude-gone", "nowhere");
    linkTo(".claude-file", "plain.json");
    keychain.set("Claude Code-credentials|me", { status: "found", value: credentials("personal") });
    write(join(home, ".claude.json"), { oauthAccount: { accountUuid: "uuid-1", emailAddress: "me@example.com" } });
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    // another user's link, and an own link whose folder is another user's
    const foreign = <T extends (...args: never[]) => fs.Stats | fs.BigIntStats | undefined>(original: T, path: string): T => ((...args: Parameters<T>) => {
      const info = Reflect.apply(original, fs, args) as fs.Stats | undefined;
      if (info && args[0] === path) info.uid += 1;
      return info;
    }) as T;
    const { lstatSync, statSync } = fs;
    const lstat = spyOn(fs, "lstatSync").mockImplementation(foreign(lstatSync, foreignLink));
    const stat = spyOn(fs, "statSync").mockImplementation(foreign(statSync, foreignTarget));
    try {
      const report = await new UsageService(context("darwin"), only("claude")).report();
      expect(report.providers.map((usage) => usage.key)).toEqual(["claude:uuid-1"]);
      expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer personal"]);
    } finally {
      lstat.mockRestore();
      stat.mockRestore();
    }
  });

  it("reads the Claude credentials file where there is no keychain", async () => {
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "file", expiresAt: NOW + HOUR } });
    replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } } });
    await new UsageService(context("linux"), only("claude")).report();
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer file");
  });

  it("reads Cursor's plan usage from the app's state database", async () => {
    const path = join(home, ".config", "Cursor", "User", "globalStorage", "state.vscdb");
    mkdirSync(join(path, ".."), { recursive: true });
    const db = new Database(path);
    db.run("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
    db.run("INSERT INTO ItemTable VALUES ('cursorAuth/accessToken', ?), ('cursorAuth/stripeMembershipType', 'pro')", [jwt({ exp: NOW / 1000 + 3600 })]);
    db.close();
    replies.set("https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", { body: {
      billingCycleEnd: "1790812800000",
      planUsage: { limit: 40000, remaining: 32000, autoPercentUsed: 12.5, apiPercentUsed: 7.5 },
    } });
    const [usage] = (await new UsageService(context("linux"), only("cursor")).report()).providers;
    const resets_at = new Date(1790812800000).toISOString();
    expect(usage).toMatchObject({ plan: "pro", windows: [
      { kind: "month", scope: null, used_percent: 20, resets_at },
      { kind: "month", scope: "Cursor models", used_percent: 12.5, resets_at },
      { kind: "month", scope: "Other models", used_percent: 7.5, resets_at },
    ] });
    expect(requests[0]!.init.method).toBe("POST");
  });

  it("reads Copilot Free from an editor sign-in and leaves unlimited quotas out", async () => {
    write(join(home, ".config", "github-copilot", "hosts.json"), { "github.com": { oauth_token: "gho_x" } });
    replies.set("https://api.github.com/copilot_internal/user", { body: {
      copilot_plan: "individual", access_type_sku: "free_limited_copilot", quota_reset_date: "2026-10-01",
      quota_snapshots: {
        chat: { entitlement: 200, percent_remaining: 100, unlimited: false },
        completions: { entitlement: 2000, percent_remaining: 97.8, unlimited: false },
        premium_interactions: { entitlement: 0, percent_remaining: 0, unlimited: false },
      },
    } });
    const [usage] = (await new UsageService(context(), only("copilot")).report()).providers;
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("token gho_x");
    expect(usage).toMatchObject({
      plan: "free",
      windows: [
        { kind: "month", scope: "Chat", used_percent: 0, resets_at: "2026-10-01T00:00:00.000Z" },
        { kind: "month", scope: "Completions", used_percent: 2.2, resets_at: "2026-10-01T00:00:00.000Z" },
      ],
    });
  });

  it("tries the GitHub CLI's token when an old editor sign-in is refused, and lists the account once", async () => {
    write(join(home, ".config", "github-copilot", "hosts.json"), { "github.com": { oauth_token: "gho_stale", user: "me" } });
    commands.set("gh auth token --hostname github.com", "gho_live");
    const url = "https://api.github.com/copilot_internal/user";
    const service = new UsageService({ ...context(), async fetch(target, init) {
      requests.push({ url: target, init });
      const live = (init.headers as Record<string, string>)["authorization"] === "token gho_live";
      return new Response(JSON.stringify(live ? { login: "me", copilot_plan: "individual", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 90 } } } : {}), { status: live ? 200 : 401 });
    } }, only("copilot"));
    const { providers } = await service.report();
    const [usage] = providers;
    // a CLI too old to name its account: the answer names it, and the refused sign-in of the same login gives way
    expect(providers).toHaveLength(1);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["token gho_stale", "token gho_live"]);
    expect(requests.every((request) => request.url === url)).toBe(true);
    expect(usage).toMatchObject({ problem: null, windows: [{ kind: "month", scope: "Chat", used_percent: 10 }] });
  });

  it("tries the next Copilot token after a 404, an account without Copilot", async () => {
    write(join(home, ".config", "github-copilot", "hosts.json"), { "github.com": { oauth_token: "gho_other_account" } });
    commands.set("gh auth token --hostname github.com", "gho_with_copilot");
    const service = new UsageService({ ...context(), async fetch(target, init) {
      requests.push({ url: target, init });
      const found = (init.headers as Record<string, string>)["authorization"] === "token gho_with_copilot";
      return new Response(JSON.stringify(found ? { copilot_plan: "individual", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 50 } } } : {}), { status: found ? 200 : 404 });
    } }, only("copilot"));
    const [usage] = (await service.report()).providers;
    expect(requests).toHaveLength(2);
    expect(usage).toMatchObject({ problem: null, windows: [{ scope: "Chat", used_percent: 50 }] });
  });

  it("reads every GitHub CLI account with its own token, trying the editor's first, and skips one gh found broken", async () => {
    write(join(home, ".config", "github-copilot", "apps.json"), { "github.com:Iv1.x": { oauth_token: "gho_editor", user: "Alice" } });
    commands.set("gh auth status --hostname github.com --json hosts", JSON.stringify({ hosts: { "github.com": [
      { state: "success", login: "alice" }, { state: "success", login: "bob" }, { state: "error", login: "carol" },
    ] } }));
    commands.set("gh auth token --hostname github.com --user alice", "gho_alice");
    commands.set("gh auth token --hostname github.com --user bob", "gho_bob");
    commands.set("gh auth token --hostname github.com --user carol", "gho_carol");
    const service = new UsageService({ ...context(), async fetch(target, init) {
      const token = (init.headers as Record<string, string>)["authorization"];
      requests.push({ url: target, init });
      if (token === "token gho_editor") return new Response("{}", { status: 401 });
      const login = token === "token gho_alice" ? "alice" : "Bob";
      return new Response(JSON.stringify({ login, copilot_plan: "individual", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 50 } } }));
    } }, only("copilot"));
    const report = await service.report();
    expect(report.providers.map((usage) => [usage.key, usage.account, usage.problem])).toEqual([["copilot:alice", "alice", null], ["copilot:bob", "Bob", null]]);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["token gho_editor", "token gho_bob", "token gho_alice"]);
  });

  it("leaves out Copilot Free found only through the GitHub CLI, but shows a paid plan there", async () => {
    commands.set("gh auth token --hostname github.com", "gho_cli");
    const free = { login: "me", copilot_plan: "individual", access_type_sku: "free_limited_copilot", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 100 } } };
    replies.set("https://api.github.com/copilot_internal/user", { body: free });
    expect((await new UsageService(context(), only("copilot")).report()).providers).toEqual([]);
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("token gho_cli");
    replies.set("https://api.github.com/copilot_internal/user", { body: { ...free, access_type_sku: "plus_monthly_subscriber", copilot_plan: "individual" } });
    const [paid] = (await new UsageService(context(), only("copilot")).report()).providers;
    expect(paid).toMatchObject({ key: "copilot:me", plan: "individual" });
  });

  it("shows Copilot Free when the same account is also signed in to Copilot in an editor", async () => {
    write(join(home, ".config", "github-copilot", "apps.json"), { "github.com:Iv1.x": { oauth_token: "gho_editor", user: "me" } });
    commands.set("gh auth status --hostname github.com --json hosts", JSON.stringify({ hosts: { "github.com": [{ state: "success", login: "me" }] } }));
    commands.set("gh auth token --hostname github.com --user me", "gho_cli");
    replies.set("https://api.github.com/copilot_internal/user", { body: { login: "me", copilot_plan: "individual", access_type_sku: "free_limited_copilot", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 90 } } } });
    const [usage] = (await new UsageService(context(), only("copilot")).report()).providers;
    expect(usage).toMatchObject({ key: "copilot:me", plan: "free" });
  });

  it("keeps Copilot Free from an unnamed CLI sign-in when it answers for an expired editor account", async () => {
    write(join(home, ".config", "github-copilot", "hosts.json"), { "github.com": { oauth_token: "gho_stale", user: "Me" } });
    commands.set("gh auth token --hostname github.com", "gho_cli");
    const service = new UsageService({ ...context(), async fetch(target, init) {
      requests.push({ url: target, init });
      const live = (init.headers as Record<string, string>)["authorization"] === "token gho_cli";
      return new Response(JSON.stringify(live ? { login: "me", copilot_plan: "individual", access_type_sku: "free_limited_copilot", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 90 } } } : {}), { status: live ? 200 : 401 });
    } }, only("copilot"));
    expect((await service.report()).providers).toMatchObject([{ key: "copilot:me", plan: "free", problem: null, windows: [{ scope: "Chat", used_percent: 10 }] }]);
    expect(requests).toHaveLength(2);
  });

  it("still leaves out an unnamed CLI's Copilot Free when its account differs from the editor's", async () => {
    write(join(home, ".config", "github-copilot", "hosts.json"), { "github.com": { oauth_token: "gho_editor", user: "alice" } });
    commands.set("gh auth token --hostname github.com", "gho_cli");
    const service = new UsageService({ ...context(), async fetch(target, init) {
      requests.push({ url: target, init });
      const editor = (init.headers as Record<string, string>)["authorization"] === "token gho_editor";
      return new Response(JSON.stringify({ login: editor ? "alice" : "bob", copilot_plan: "individual", access_type_sku: "free_limited_copilot", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 90 } } }));
    } }, only("copilot"));
    expect((await service.report()).providers).toMatchObject([{ key: "copilot:alice", plan: "free" }]);
    expect(requests).toHaveLength(2);
  });

  it("says expired when every Copilot token is refused", async () => {
    write(join(home, ".config", "github-copilot", "hosts.json"), { "github.com": { oauth_token: "gho_stale" } });
    replies.set("https://api.github.com/copilot_internal/user", { status: 401 });
    const [usage] = (await new UsageService(context(), only("copilot")).report()).providers;
    expect(usage!.problem).toBe("expired");
    expect(requests).toHaveLength(1);
  });

  it("leaves a GitHub account without Copilot out of the report", async () => {
    commands.set("gh auth token --hostname github.com", "gho_x");
    replies.set("https://api.github.com/copilot_internal/user", { status: 404 });
    expect((await new UsageService(context(), only("copilot")).report()).providers).toEqual([]);
  });

  it("reads Grok's credit period, keeping a slot without user_id or principal_id place-keyed", async () => {
    write(join(home, ".grok", "auth.json"), { default: { key: "g", expires_at: new Date(NOW + HOUR).toISOString() } });
    replies.set("https://cli-chat-proxy.grok.com/v1/billing?format=credits", { body: {
      config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-09-25T00:00:00Z", end: "2026-10-02T00:00:00Z" } },
    } });
    const [usage] = (await new UsageService(context(), only("grok")).report()).providers;
    expect(usage!.key).toMatch(/^grok@[0-9a-f]{12}$/);
    expect(usage!.windows).toEqual([{ kind: "week", scope: null, used_percent: 0, resets_at: "2026-10-02T00:00:00.000Z", starts_at: "2026-09-25T00:00:00.000Z" }]);
  });

  it("keeps a previously hidden legacy Grok slot key unread after upgrading to place keys", async () => {
    write(join(home, ".grok", "auth.json"), { default: { key: "g", expires_at: new Date(NOW + HOUR).toISOString() } });
    replies.set("https://cli-chat-proxy.grok.com/v1/billing?format=credits", { body: { config: { creditUsagePercent: 55, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" } } } });
    const service = new UsageService(context(), only("grok"));
    service.skipAccounts(() => new Set(["grok:default"]));
    const [usage] = (await service.report()).providers;
    expect(requests).toHaveLength(0);
    expect(usage).toMatchObject({ id: "grok", windows: [], checked_at: null, problem: null });
    expect(usage!.key).toMatch(/^grok@[0-9a-f]{12}$/);
  });

  it("reads every Grok account signed in", async () => {
    write(join(home, ".grok", "auth.json"), {
      "https://auth.x.ai::a": { key: "ga", user_id: "u-a", email: "a@example.com" },
      "https://auth.x.ai::b": { key: "gb", user_id: "u-b", email: "b@example.com" },
    });
    replies.set("https://cli-chat-proxy.grok.com/v1/billing?format=credits", { body: { config: { creditUsagePercent: 5, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" } } } });
    const report = await new UsageService(context(), only("grok")).report();
    expect(report.providers.map((usage) => [usage.key, usage.account])).toEqual([["grok:u-a", "a@example.com"], ["grok:u-b", "b@example.com"]]);
  });

  it("shows no Grok limit for an answer that states no period and no percent", async () => {
    write(join(home, ".grok", "auth.json"), { default: { key: "g" } });
    replies.set("https://cli-chat-proxy.grok.com/v1/billing?format=credits", { body: { error: "invalid_token" } });
    const [usage] = (await new UsageService(context(), only("grok")).report()).providers;
    expect(usage).toMatchObject({ problem: null, windows: [] });
  });

  const AGY_VERSION = ["agy", "--version"];
  const AGY_USAGE_SUBCOMMAND = ["agy", "usage", "--json"];
  const AGY_USAGE = ["agy", "--print", "/usage", "--output-format", "json", "--print-timeout", "20s"];
  const agyData = () => mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  const agyUsage = (buckets: object[]) => JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ buckets }] } } });

  it.each([
    ["1.5.21", AGY_USAGE],
    ["agy 1.5.22", AGY_USAGE_SUBCOMMAND],
    ["1.6.0", AGY_USAGE_SUBCOMMAND],
    ["unrecognized version", AGY_USAGE],
  ] as const)("selects one supported Antigravity quota command for %s", async (version, argv) => {
    agyData();
    commands.set(AGY_VERSION.join(" "), version);
    commands.set(argv.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    const report = await new UsageService(context(), only("antigravity")).report();
    expect(report.providers).toMatchObject([{ problem: null, windows: [{ kind: "week", used_percent: 25 }] }]);
    expect(commandCalls).toEqual([AGY_VERSION, argv]);
    expect(requests).toEqual([]);
  });

  it("does not retry via print mode when the Antigravity usage subcommand cannot read quota", async () => {
    agyData();
    commands.set(AGY_VERSION.join(" "), "1.5.22");
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    expect((await new UsageService(context(), only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([AGY_VERSION, AGY_USAGE_SUBCOMMAND]);
  });

  it.each(["linux", "darwin", "win32"] as const)("reads Antigravity's limits from its own CLI's /usage alone, never its sign-in (%s)", async (platform) => {
    // a sign-in in every place the CLI keeps one: none of them is read, and its quota service is not asked
    const credential = JSON.stringify({ token: { access_token: "ya29", expiry: new Date(NOW + HOUR).toISOString() }, id_token: jwt({ sub: "s", email: "a@example.com" }) });
    write(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), credential);
    keychain.set("gemini|antigravity", { status: "found", value: credential });
    commands.set("secret-tool lookup service gemini username antigravity", credential);
    commands.set(AGY_USAGE.join(" "), agyUsage([
      { id: "gemini-weekly", remaining_fraction: 0.712, reset_time: "2026-10-04T00:00:00Z" },
      { id: "gemini-5h", remaining_fraction: 1, reset_time: "2026-09-29T16:00:00Z" },
      { bucketId: "3p-weekly", remainingFraction: 0.5 },
      { id: "3p-5h", remaining_fraction: 0 },
      { id: "gemini-5h" },
      { id: "unknown", remaining_fraction: 0.5 },
    ]));
    const keychainReads: string[] = [];
    const ctx: UsageContext = { ...context(platform), keychain: async (service) => { keychainReads.push(service); return { status: "missing" }; } };
    const report = await new UsageService(ctx, only("antigravity")).report();
    expect(report.providers).toMatchObject([{ id: "antigravity", account: null, problem: null, windows: [
      { kind: "week", scope: null, used_percent: 28.8, resets_at: "2026-10-04T00:00:00.000Z", starts_at: null },
      { kind: "session", scope: null, used_percent: 0, resets_at: "2026-09-29T16:00:00.000Z", starts_at: null },
      { kind: "week", scope: "Other models", used_percent: 50, resets_at: null, starts_at: null },
      { kind: "session", scope: "Other models", used_percent: 100, resets_at: null, starts_at: null },
    ] }]);
    expect(report.missing_commands).toBeUndefined();
    expect(commandCalls).toEqual([AGY_VERSION, AGY_USAGE]);
    expect(keychainReads).toEqual([]);
    expect(requests).toEqual([]);
  });

  it.each([
    JSON.stringify({ status: "ERROR" }),
    JSON.stringify({ status: "SUCCESS", command: { data: { groups: [] } } }),
    JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ buckets: [{ id: "gemini-5h" }] }] } } }),
  ])("lists no Antigravity limits when its CLI is signed out or answers nothing usable: %s", async (output) => {
    agyData();
    commands.set(AGY_USAGE.join(" "), output);
    expect((await new UsageService(context(), only("antigravity")).report()).providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("reads an Antigravity bucket of a model's own by the span its window or id names", async () => {
    agyData();
    commands.set(AGY_USAGE.join(" "), JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ displayName: "Claude models", buckets: [
      { bucketId: "gemini-5h", remainingFraction: 0.9 },
      { bucketId: "claude-opus-weekly", displayName: "Claude Opus", remainingFraction: 0.25, resetTime: "2026-10-04T00:00:00Z" },
      { bucketId: "claude-sonnet", window: "5h", remainingFraction: 0.5 },
      { bucketId: "claude-haiku", remainingFraction: 0.5 },
    ] }] } } }));
    const [usage] = (await new UsageService(context(), only("antigravity")).report()).providers;
    expect(usage!.windows).toEqual([
      { kind: "session", scope: null, used_percent: 10, resets_at: null, starts_at: null },
      { kind: "week", scope: "Claude Opus", used_percent: 75, resets_at: "2026-10-04T00:00:00.000Z", starts_at: null },
      { kind: "session", scope: "Claude models", used_percent: 50, resets_at: null, starts_at: null },
    ]);
  });

  it("never runs Antigravity's CLI on a PC where it keeps no data", async () => {
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.5 }]));
    expect((await new UsageService(context(), only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([]);
  });

  it.each([null, "not json"])("shows nothing for Antigravity when its CLI never answered here (gone with its folder left, or signed out with an error exit): %s", async (output) => {
    agyData();
    if (output !== null) commands.set(AGY_USAGE.join(" "), output);
    expect((await new UsageService(context(), only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([AGY_VERSION, AGY_USAGE]);
  });

  it.each([null, "not json"])("keeps the last Antigravity numbers, marked failed, when its CLI gives no usable answer: %s", async (output) => {
    agyData();
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    const service = new UsageService(context(), only("antigravity"));
    expect((await service.report()).providers).toMatchObject([{ problem: null, windows: [{ used_percent: 25 }] }]);
    if (output === null) commands.delete(AGY_USAGE.join(" ")); else commands.set(AGY_USAGE.join(" "), output);
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers).toMatchObject([{ problem: "failed", windows: [{ used_percent: 25 }] }]);
  });

  it("lets an Antigravity meter go once its CLI gave no answer three times in a row", async () => {
    agyData();
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    const service = new UsageService(context(), only("antigravity"));
    expect((await service.report()).providers).toMatchObject([{ problem: null }]);
    commands.delete(AGY_USAGE.join(" "));
    for (let miss = 0; miss < 3; miss++) {
      now += RETRY_MS;
      expect((await service.report(true)).providers).toMatchObject([{ problem: "failed", windows: [{ used_percent: 25 }] }]);
    }
    now += RETRY_MS;
    expect((await service.report(true)).providers).toEqual([]);
  });

  it.each(["signed out", "looked up anew"])("shows nothing for an Antigravity CLI with no answer once it was %s", async (how) => {
    agyData();
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    const service = new UsageService(context(), only("antigravity"));
    expect((await service.report()).providers).toMatchObject([{ problem: null }]);
    if (how === "signed out") {
      commands.set(AGY_USAGE.join(" "), JSON.stringify({ status: "ERROR" }));
      now += MIN_REFRESH_MS;
      expect((await service.report(true)).providers).toEqual([]);
    } else service.invalidate("antigravity");
    commands.delete(AGY_USAGE.join(" "));
    now += RETRY_MS;
    expect((await service.report(true)).providers).toEqual([]);
  });

  it("starts one /usage at a time: a report asked while one runs waits on it", async () => {
    agyData();
    const { promise: answered, resolve: answer } = Promise.withResolvers<string>();
    const ctx: UsageContext = { ...context(), run: async (argv) => { commandCalls.push(argv); return argv[1] === "--version" ? null : answered; } };
    const service = new UsageService(ctx, only("antigravity"));
    const first = service.report();
    now += MIN_REFRESH_MS;
    const second = service.report(true);
    answer(agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.5 }]));
    for (const report of await Promise.all([first, second])) expect(report.providers).toMatchObject([{ windows: [{ used_percent: 50 }] }]);
    expect(commandCalls).toEqual([AGY_VERSION, AGY_USAGE]);
  });

  it("drops the last Antigravity numbers when a /usage run that gave no answer ran across a switch to a Gemini API key", async () => {
    agyData();
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    const ctx = context();
    const service = new UsageService(ctx, only("antigravity"));
    expect((await service.report()).providers).toMatchObject([{ windows: [{ used_percent: 25 }] }]);
    ctx.run = async (argv) => {
      commandCalls.push(argv);
      if (argv[1] === "--version") return null;
      write(join(home, ".gemini", "antigravity-cli", "settings.json"), { modelProvider: "gemini" });
      return null;
    };
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers).toEqual([]);
  });

  it("drops the numbers of a /usage run when the CLI was switched to a Gemini API key while it ran", async () => {
    agyData();
    const ctx: UsageContext = { ...context(), run: async (argv) => {
      commandCalls.push(argv);
      if (argv[1] === "--version") return null;
      write(join(home, ".gemini", "antigravity-cli", "settings.json"), { modelProvider: "gemini" });
      return agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.5 }]);
    } };
    expect((await new UsageService(ctx, only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([AGY_VERSION, AGY_USAGE]);
  });

  it("does not ask for quota when the CLI was switched to a Gemini API key while its version was read", async () => {
    agyData();
    const ctx: UsageContext = { ...context(), run: async (argv) => {
      commandCalls.push(argv);
      write(join(home, ".gemini", "antigravity-cli", "settings.json"), { modelProvider: "gemini" });
      return "1.5.22";
    } };
    expect((await new UsageService(ctx, only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([AGY_VERSION]);
  });

  it("does not ask Antigravity's CLI when it uses a Gemini API key", async () => {
    write(join(home, ".gemini", "antigravity-cli", "settings.json"), { modelProvider: "gemini" });
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.5 }]));
    expect((await new UsageService(context(), only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([]);
  });

  it.each([false, true])("does not reuse cached Antigravity limits after switching to API-key mode (hidden: %s)", async (hidden) => {
    const dir = join(home, ".gemini", "antigravity-cli");
    agyData();
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.75 }]));
    const service = new UsageService(context("win32"), only("antigravity"));
    const initial = (await service.report()).providers;
    expect(initial).toMatchObject([{ windows: [{ used_percent: 25 }] }]);
    if (hidden) service.skipAccounts(() => new Set(initial.map(({ key }) => key)));
    write(join(dir, "settings.json"), { modelProvider: "gemini" });
    expect((await service.report(true)).providers).toEqual([]);
    expect(commandCalls).toEqual([AGY_VERSION, AGY_USAGE]);
  });

  it("reads the Antigravity mode from ANTIGRAVITY_APP_DATA_DIR", async () => {
    const dir = join(home, "agy-data");
    write(join(dir, "settings.json"), { modelProvider: "gemini" });
    commands.set(AGY_USAGE.join(" "), agyUsage([{ id: "gemini-weekly", remaining_fraction: 0.5 }]));
    expect((await new UsageService({ ...context("linux"), env: { USER: "me", ANTIGRAVITY_APP_DATA_DIR: dir } }, only("antigravity")).report()).providers).toEqual([]);
    expect(commandCalls).toEqual([]);
  });

  it("reads no other CLI's Windows Credential Manager item", async () => {
    keychain.set("Claude Code-credentials|me", { status: "found", value: JSON.stringify({ claudeAiOauth: { accessToken: "wincred-claude" } }) });
    const report = await new UsageService(context("win32"), only("claude")).report();
    expect(report.providers).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  it("reads OpenCode Go usage windows from ~/.local/share/opencode/auth.json", async () => {
    write(join(home, ".local", "share", "opencode", "auth.json"), {
      "opencode-go": { type: "api", key: "oc_sk_test" },
    });
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: {
      usage: {
        rolling: { status: "ok", percent: 10, resetsAt: "2026-09-29T16:00:00Z" },
        weekly: { status: "ok", percent: 45, resetsAt: "2026-10-05T00:00:00Z" },
        monthly: { status: "ok", percent: 20, resetsAt: "2026-10-27T00:00:00Z" },
      },
    } });
    const [usage] = (await new UsageService(context("linux"), only("opencode")).report()).providers;
    expect(usage).toMatchObject({
      id: "opencode",
      plan: "Go",
      windows: [
        { kind: "session", scope: null, used_percent: 10, resets_at: "2026-09-29T16:00:00.000Z", starts_at: null },
        { kind: "week", scope: null, used_percent: 45, resets_at: "2026-10-05T00:00:00.000Z", starts_at: null },
        { kind: "month", scope: null, used_percent: 20, resets_at: "2026-10-27T00:00:00.000Z", starts_at: null },
      ],
    });
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer oc_sk_test");
  });

  /**
   * OpenCode 2's own credential store, the `credential` table of the DB `apps/host/agents/opencode/opencode.ts` reads;
   * `v1` leaves out `session_v2`, as in a 1.x store, whose `credential` table stays empty.
   */
  function opencodeStore(rows: Array<{ id?: string; integration?: string; label?: string; value: unknown; active?: number | null; updated?: number }>, dir = join(home, ".local", "share", "opencode"), v1 = false) {
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, "opencode.db"));
    db.exec("create table credential (id text primary key, integration_id text, label text, value text, active integer, time_created integer, time_updated integer)");
    if (!v1) db.exec("create table session_v2 (id text primary key)");
    const insert = db.query("insert into credential values (?, ?, ?, ?, ?, ?, ?)");
    rows.forEach((row, i) => insert.run(row.id ?? `cred_${i}`, row.integration ?? "opencode-go", row.label ?? "OpenCode Go", JSON.stringify(row.value), row.active === undefined ? 1 : row.active, i, row.updated ?? i));
    db.close();
  }

  // OpenCode 2 stopped writing auth.json but left it standing, holding the key it replaced: that
  // file alone reports a CLI signed in and working as expired, so the store answers first
  it("reads OpenCode 2's own credential store ahead of the auth.json it left behind", async () => {
    write(join(home, ".local", "share", "opencode", "auth.json"), { "opencode-go": { type: "api", key: "oc_sk_replaced" } });
    opencodeStore([{ value: { type: "key", key: "oc_sk_live" } }]);
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 30 } } } });
    const [usage] = (await new UsageService(context("linux"), only("opencode")).report()).providers;
    expect(usage).toMatchObject({ id: "opencode", problem: null, windows: [{ kind: "week", scope: null, used_percent: 30 }] });
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer oc_sk_live");
  });

  it("takes OpenCode's active credential row, its Go row before its Zen row", async () => {
    opencodeStore([
      { integration: "opencode-go", value: { type: "key", key: "oc_sk_go_old" }, active: 0, updated: 5 },
      { integration: "opencode-go", value: { type: "key", key: "oc_sk_go_active" }, active: 1, updated: 1 },
      { integration: "opencode", value: { type: "key", key: "oc_sk_zen" }, active: 1, updated: 9 },
    ]);
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 5 } } } });
    const [usage] = (await new UsageService(context("linux"), only("opencode")).report()).providers;
    expect(usage).toMatchObject({ id: "opencode", windows: [{ kind: "week", scope: null, used_percent: 5 }] });
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer oc_sk_go_active");
  });

  // OpenCode 2 imports auth.json once, when it takes over a 1.x store, and leaves the file standing:
  // signed out of OpenCode 2, or signed in by OAuth, the file's key is one OpenCode no longer uses
  it("leaves out the auth.json OpenCode 2 no longer reads when its store holds no key", async () => {
    opencodeStore([{ value: { type: "oauth", methodID: "browser", refresh: "rt" }, active: null }]);
    write(join(home, ".local", "share", "opencode", "auth.json"), { "opencode-go": { type: "api", key: "oc_sk_signed_out" } });
    expect((await new UsageService(context("linux"), only("opencode")).report()).providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  /** A device sign-in as OpenCode 2 stores it: the console account and workspace in `metadata`, both tokens beside it. */
  const opencodeOauth = (metadata: Record<string, unknown> | null = { server: "https://console.opencode.ai", accountID: "acc_1", email: "me@example.com", orgID: "wrk_1", orgName: "Personal" }, expires = NOW + 24 * HOUR) =>
    ({ type: "oauth", methodID: "device", refresh: "oc_refresh", access: "oc_access", expires, ...(metadata ? { metadata } : {}) });
  const OPENCODE_USAGE = "https://opencode.ai/zen/go/v1/usage";

  it("reads the Go limits of OpenCode 2's active OAuth sign-in as OpenCode asks for them", async () => {
    opencodeStore([
      { integration: "opencode", label: "Personal", value: { ...opencodeOauth(), access: "oc_access_old" }, active: 0 },
      { integration: "opencode", label: "Personal", value: opencodeOauth(), active: 1 },
    ]);
    replies.set(OPENCODE_USAGE, { body: { usage: { weekly: { percent: 12 } } } });
    const report = await new UsageService(context("linux"), only("opencode")).report();
    expect(report.providers).toMatchObject([{ id: "opencode", key: "opencode:acc_1__wrk_1", account: "me@example.com", plan: "Go", problem: null, windows: [{ kind: "week", scope: null, used_percent: 12 }] }]);
    expect(requests.map((request) => request.init.headers)).toMatchObject([{ authorization: "Bearer oc_access", "x-opencode-org-id": "wrk_1" }]);
    expect(requests[0]?.init.redirect).toBe("manual");
    expect(JSON.stringify(report)).not.toMatch(/oc_access|oc_refresh/);
  });

  // a key names no account, so one without Go is not listed; an OAuth sign-in is an account, signed in either way (#4683)
  it("lists an OpenCode OAuth sign-in without Go as signed in, with no limits", async () => {
    opencodeStore([{ integration: "opencode", label: "Personal", value: opencodeOauth(), active: 1 }]);
    replies.set(OPENCODE_USAGE, { status: 403 });
    const { providers } = await new UsageService(context("linux"), only("opencode")).report();
    expect(providers).toMatchObject([{ id: "opencode", account: "me@example.com", plan: null, windows: [], problem: null }]);
  });

  it("still leaves out an OpenCode key without Go", async () => {
    opencodeStore([{ value: { type: "key", key: "oc_sk_zen_only" } }]);
    replies.set(OPENCODE_USAGE, { status: 403 });
    expect((await new UsageService(context("linux"), only("opencode")).report()).providers).toEqual([]);
  });

  it("keeps OpenCode environment-key limits alongside a sign-in without a workspace", async () => {
    opencodeStore([{ integration: "opencode", value: opencodeOauth({ accountID: "acc_1", email: "me@example.com" }) }]);
    replies.set(OPENCODE_USAGE, { body: { usage: { weekly: { percent: 7 } } } });
    const { providers } = await new UsageService({ ...context(), env: { OPENCODE_API_KEY: "oc_sk_env" } }, only("opencode")).report();
    expect(providers).toHaveLength(2);
    expect(providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ account: "me@example.com", windows: [] }),
      expect.objectContaining({ plan: "Go", windows: [expect.objectContaining({ kind: "week", used_percent: 7 })] }),
    ]));
    expect(requests.map((request) => new Headers(request.init.headers).get("authorization"))).toEqual(["Bearer oc_sk_env"]);
  });

  it("keeps the OpenCode OAuth account visible when an imported key has no Go subscription", async () => {
    opencodeStore([
      { integration: "opencode-go", value: { type: "key", key: "oc_sk_imported" }, active: null },
      { integration: "opencode", value: opencodeOauth() },
    ]);
    replies.set(OPENCODE_USAGE, { status: 403 });
    const { providers } = await new UsageService(context(), only("opencode")).report();
    expect(providers).toMatchObject([{ account: "me@example.com", windows: [], problem: null }]);
    expect(requests.map((request) => new Headers(request.init.headers).get("authorization"))).toEqual(
      expect.arrayContaining(["Bearer oc_sk_imported", "Bearer oc_access"]),
    );
  });

  it("keeps OpenCode environment-key limits when the OAuth workspace sign-in is expired", async () => {
    opencodeStore([{ integration: "opencode", value: opencodeOauth(undefined, NOW - HOUR) }]);
    replies.set(OPENCODE_USAGE, { body: { usage: { weekly: { percent: 7 } } } });
    const { providers } = await new UsageService({ ...context(), env: { OPENCODE_API_KEY: "oc_sk_env" } }, only("opencode")).report();
    expect(providers).toHaveLength(2);
    expect(providers).toEqual(expect.arrayContaining([
      expect.objectContaining({ account: "me@example.com", problem: "expired", windows: [] }),
      expect.objectContaining({ plan: "Go", problem: null, windows: [expect.objectContaining({ kind: "week", used_percent: 7 })] }),
    ]));
    expect(requests.map((request) => new Headers(request.init.headers).get("authorization"))).toEqual(["Bearer oc_sk_env"]);
  });

  it("does not carry OpenCode usage across consoles with matching account and workspace IDs", async () => {
    opencodeStore([{ integration: "opencode", value: opencodeOauth() }]);
    replies.set(OPENCODE_USAGE, { body: { usage: { weekly: { percent: 12 } } } });
    const service = new UsageService(context(), only("opencode"));
    const first = await service.report();
    expect(first.providers).toMatchObject([{ account: "me@example.com", windows: [{ used_percent: 12 }] }]);
    rmSync(join(home, ".local", "share", "opencode"), { recursive: true, force: true });
    opencodeStore([{ integration: "opencode", value: opencodeOauth({
      server: "https://console.example.com", accountID: "acc_1", orgID: "wrk_1", email: "other@example.com",
    }, NOW - HOUR) }]);
    now += MIN_REFRESH_MS;
    const second = await service.report(true);
    expect(second.providers).toMatchObject([{ account: "other@example.com", windows: [], problem: "expired" }]);
    expect(second.providers[0]?.key).not.toBe(first.providers[0]?.key);
    expect(requests).toHaveLength(1);
  });

  it("keeps OpenCode rate-limit backoff with its issuing console after a credential switch", async () => {
    opencodeStore([{ integration: "opencode", value: opencodeOauth() }]);
    replies.set(OPENCODE_USAGE, { body: { usage: { weekly: { percent: 12 } } } });
    const service = new UsageService(context(), only("opencode"));
    expect((await service.report()).providers).toMatchObject([{ account: "me@example.com", windows: [{ used_percent: 12 }] }]);

    now += MIN_REFRESH_MS;
    replies.set(OPENCODE_USAGE, { status: 429, headers: { "retry-after": "3600" } });
    expect((await service.report(true)).providers).toMatchObject([{ account: "me@example.com", problem: "rate_limited", windows: [{ used_percent: 12 }] }]);

    rmSync(join(home, ".local", "share", "opencode"), { recursive: true, force: true });
    opencodeStore([{ integration: "opencode", value: opencodeOauth({
      server: "https://console.example.com", accountID: "acc_1", orgID: "wrk_1", email: "other@example.com",
    }) }]);
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers).toMatchObject([{ account: "other@example.com", problem: null, windows: [] }]);

    rmSync(join(home, ".local", "share", "opencode"), { recursive: true, force: true });
    opencodeStore([{ integration: "opencode", value: opencodeOauth() }]);
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers).toMatchObject([{ account: "me@example.com", problem: "rate_limited", windows: [] }]);
    expect(requests).toHaveLength(2);
  });

  it("names an OpenCode OAuth sign-in by its row's label and asks nothing when it names no workspace or another server", async () => {
    for (const metadata of [null, { accountID: "acc_1", orgID: "wrk_1", server: "https://console.example.com" }]) {
      rmSync(join(home, ".local", "share", "opencode"), { recursive: true, force: true });
      opencodeStore([{ id: "cred_a", integration: "opencode", label: "Personal", value: opencodeOauth(metadata), active: 1 }]);
      const { providers } = await new UsageService(context("linux"), only("opencode")).report();
      expect(providers).toMatchObject([{ id: "opencode", account: "Personal", plan: null, windows: [], problem: null }]);
    }
    expect(requests).toEqual([]);
  });

  it("reports an OpenCode OAuth sign-in whose access token ran out as expired, asking nothing", async () => {
    opencodeStore([{ integration: "opencode", label: "Personal", value: opencodeOauth(undefined, NOW - HOUR), active: 1 }]);
    const { providers } = await new UsageService(context("linux"), only("opencode")).report();
    expect(providers).toMatchObject([{ id: "opencode", account: "me@example.com", problem: "expired", windows: [] }]);
    expect(requests).toEqual([]);
  });

  it("reads an OpenCode key ahead of an OAuth sign-in, and the row OpenCode has active within one integration", async () => {
    replies.set(OPENCODE_USAGE, { body: { usage: { weekly: { percent: 5 } } } });
    opencodeStore([
      { integration: "opencode", label: "Personal", value: opencodeOauth(), active: 1 },
      { integration: "opencode-go", value: { type: "key", key: "oc_sk_go" }, active: 1 },
    ]);
    expect((await new UsageService(context("linux"), only("opencode")).report()).providers).toMatchObject([{ id: "opencode", account: null, plan: "Go" }]);
    rmSync(join(home, ".local", "share", "opencode"), { recursive: true, force: true });
    opencodeStore([
      { integration: "opencode", label: "Personal", value: opencodeOauth(), active: 0 },
      { integration: "opencode", value: { type: "key", key: "oc_sk_zen" }, active: 1 },
    ]);
    expect((await new UsageService(context("linux"), only("opencode")).report()).providers).toMatchObject([{ id: "opencode", account: null, plan: "Go" }]);
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer oc_sk_go", "Bearer oc_sk_zen"]);
  });

  it("takes an OpenCode OAuth row that is not active for no sign-in", async () => {
    opencodeStore([{ integration: "opencode", label: "Personal", value: opencodeOauth(), active: 0 }]);
    expect((await new UsageService(context("linux"), only("opencode")).report()).providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  // known to be OpenCode 2's, a store that will not answer now (busy past the timeout, damaged)
  // still leaves the file's key one OpenCode no longer uses; the variable it reads still answers
  it("keeps OpenCode 2's old auth.json out when its credential cannot be read, and reads OPENCODE_API_KEY", async () => {
    const dir = join(home, ".local", "share", "opencode");
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, "opencode.db"));
    db.exec("create table session_v2 (id text primary key); create table credential (id text primary key, integration_id text, value text)");
    db.close();
    write(join(dir, "auth.json"), { "opencode-go": { type: "api", key: "oc_sk_signed_out" } });
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 3 } } } });
    await new UsageService({ ...context("linux"), env: { USER: "me", OPENCODE_API_KEY: "oc_sk_env" } }, only("opencode")).report();
    expect(requests.map((request) => (request.init.headers as Record<string, string>)["authorization"])).toEqual(["Bearer oc_sk_env"]);
  });

  it("does not read an OpenCode 2 credential over MAX_READ_BYTES", async () => {
    opencodeStore([{ value: { type: "key", key: "oc_sk_big", pad: "x".repeat(MAX_READ_BYTES) } }]);
    expect((await new UsageService(context("linux"), only("opencode")).report()).providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("reads auth.json beside an OpenCode 1 store", async () => {
    opencodeStore([], undefined, true);
    write(join(home, ".local", "share", "opencode", "auth.json"), { "opencode-go": { type: "api", key: "oc_sk_file" } });
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 7 } } } });
    const [usage] = (await new UsageService(context("linux"), only("opencode")).report()).providers;
    expect(usage).toMatchObject({ id: "opencode", windows: [{ kind: "week", scope: null, used_percent: 7 }] });
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer oc_sk_file");
  });

  // OpenCode keeps every sign-in in one file, <XDG data>/opencode/auth.json (xdg-basedir: on macOS
  // too), keyed by provider; it has no keychain item, and the file names no account
  it("reads OpenCode's auth.json under XDG_DATA_HOME, its Go key before its Zen key", async () => {
    const data = join(home, "data");
    write(join(data, "opencode", "auth.json"), {
      opencode: { type: "api", key: "oc_sk_zen" },
      "opencode-go": { type: "api", key: "oc_sk_go" },
    });
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 5 } } } });
    const [usage] = (await new UsageService({ ...context("linux"), env: { USER: "me", XDG_DATA_HOME: data } }, only("opencode")).report()).providers;
    expect(usage).toMatchObject({ id: "opencode", account: null, windows: [{ kind: "week", scope: null, used_percent: 5 }] });
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer oc_sk_go");
  });

  it("looks for OpenCode nowhere else: no keychain, no config directory, no other provider's key", async () => {
    keychain.set("opencode|", { status: "found", value: JSON.stringify({ "opencode-go": { type: "api", key: "oc_sk_keychain" } }) });
    const custom = join(home, "custom-opencode");
    for (const dir of [custom, join(home, ".config", "opencode"), join(home, "Library", "Application Support", "opencode")]) {
      write(join(dir, "auth.json"), { "opencode-go": { type: "api", key: "oc_sk_elsewhere" } });
    }
    write(join(home, ".local", "share", "opencode", "auth.json"), { anthropic: { type: "api", key: "oc_sk_not_opencode" } });
    const report = await new UsageService({ ...context("darwin"), env: { USER: "me", OPENCODE_CONFIG_DIR: custom, OPENCODE_GO_API_KEY: "oc_sk_unknown_variable" } }, only("opencode")).report();
    expect(report.providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("reads OpenCode from OPENCODE_API_KEY environment variable", async () => {
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 8 } } } });
    const [usage] = (await new UsageService({ ...context("linux"), env: { USER: "me", OPENCODE_API_KEY: "oc_sk_env" } }, only("opencode")).report()).providers;
    expect(usage).toMatchObject({ id: "opencode", windows: [{ kind: "week", scope: null, used_percent: 8 }] });
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("Bearer oc_sk_env");
  });

  it("treats HTTP 403 from OpenCode Go as null usage for accounts without a Go subscription", async () => {
    write(join(home, ".local", "share", "opencode", "auth.json"), { opencode: { type: "api", key: "oc_sk_no_sub" } });
    replies.set("https://opencode.ai/zen/go/v1/usage", { status: 403, body: { type: "error", error: { type: "EntitlementError", message: "OpenCode Go subscription required." } } });
    const report = await new UsageService(context("linux"), only("opencode")).report();
    expect(requests).toHaveLength(1);
    expect(report.providers).toEqual([]);
  });

  // Devin CLI keeps one sign-in in credentials.toml, with a Windsurf-family key the
  // seat-management endpoint takes inside the request's metadata envelope.
  const DEVIN_STATUS = "https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus";
  const devinPublicKey = `devin:${createHash("sha256").update("https://server.codeium.com").digest("hex")}:user-1`;

  function signInDevin(extra = "", dir = join(home, ".local", "share", "devin")) {
    write(join(dir, "credentials.toml"), `windsurf_api_key = "devin-session-token$test"\n${extra}`);
  }

  function devinReply(planStatus: Record<string, unknown>, user: Record<string, unknown> = {}): Reply {
    return { body: { userStatus: { email: "me@example.com", userId: "user-1", name: "Me", planStatus, ...user } } };
  }

  it("reads Devin's daily and weekly windows, its plan, account and extra-usage balance", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({
      planInfo: { planName: "Pro" },
      dailyQuotaRemainingPercent: 68, dailyQuotaResetAtUnix: "1795766400",
      weeklyQuotaRemainingPercent: "11", weeklyQuotaResetAtUnix: "1795939200",
      overageBalanceMicros: "-318375",
    }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage).toEqual({
      id: "devin", key: devinPublicKey, account: "me@example.com", plan: "Pro", problem: null,
      windows: [
        { kind: "day", scope: null, used_percent: 32, resets_at: "2026-11-27T08:00:00.000Z", starts_at: "2026-11-26T08:00:00.000Z" },
        { kind: "week", scope: null, used_percent: 89, resets_at: "2026-11-29T08:00:00.000Z", starts_at: "2026-11-22T08:00:00.000Z" },
      ],
      credits: { kind: "balance", balance: -0.318375, unlimited: false, currency: "USD" },
      checked_at: new Date(NOW).toISOString(),
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(DEVIN_STATUS);
    expect(requests[0]!.init.method).toBe("POST");
    expect(new Headers(requests[0]!.init.headers).get("connect-protocol-version")).toBe("1");
    expect(JSON.parse(String(requests[0]!.init.body))).toEqual({ metadata: {
      apiKey: "devin-session-token$test", ideName: "devin", ideVersion: "1.108.2",
      extensionName: "devin", extensionVersion: "1.108.2", locale: "en",
    } });
    // the key is a bearer secret: the report must never carry it
    expect(JSON.stringify((await new UsageService(context("linux"), only("devin")).report()))).not.toMatch(/devin-session-token/);
  });

  it("keeps the configured Devin seat endpoint's tenant path, without the query or hash", async () => {
    signInDevin('api_server_url = "https://seat.example.com/tenant/api/?query=value#fragment"');
    replies.set("https://seat.example.com/tenant/api/exa.seat_management_pb.SeatManagementService/GetUserStatus", devinReply({ weeklyQuotaRemainingPercent: 50 }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage).toMatchObject({ id: "devin", windows: [{ kind: "week", used_percent: 50 }] });
  });

  it("names Devin accounts by both issuer path and user across credential locations", async () => {
    const readTenant = async (tenant: string, location: string) => {
      const issuer = `https://seat.example.com/${tenant}`;
      const data = join(home, location);
      signInDevin(`api_server_url = "${issuer}/"`, join(data, "devin"));
      replies.set(`${issuer}/exa.seat_management_pb.SeatManagementService/GetUserStatus`, devinReply({}));
      const service = new UsageService({ ...context("linux"), env: { XDG_DATA_HOME: data } }, only("devin"));
      const [row] = (await service.report()).providers;
      return row!.key;
    };
    const first = await readTenant("one", "first");
    expect(await readTenant("two", "second")).not.toBe(first);
    expect(await readTenant("one", "third")).toBe(first);
  });

  it("keeps Devin's email-only identity local and honors its previous removal key", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({}, { userId: null }));
    const service = new UsageService(context("linux"), only("devin"));
    const [row] = (await service.report()).providers;
    expect(row?.key).toMatch(/^devin@[0-9a-f]{12}$/);
    expect(service.legacyAliases().get(row!.key)).toBe("devin:me@example.com");
  });

  it.each(['"http://seat.example.com"', '"garbage"', '""', '"https://"', '"https:///tenant"', "123"])("never sends the Devin key with an unusable configured endpoint: %s", async (endpoint) => {
    signInDevin(`api_server_url = ${endpoint}`);
    replies.set(DEVIN_STATUS, devinReply({ weeklyQuotaRemainingPercent: 50 }));
    const report = await new UsageService(context("linux"), only("devin")).report();
    expect(requests.map(({ url }) => url)).toEqual([]);
    expect(report.providers).toEqual([]);
  });

  it("refuses redirects on the Devin seat-status POST", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, { status: 307 });
    await new UsageService(context("linux"), only("devin")).report();
    expect(requests.map(({ init }) => init.redirect)).toEqual(["error"]);
  });

  it.each([
    ["", false], ["?providers=codex,devin,future", true], ["?providers=codex,future", false], ["?providers=", false],
  ] as const)("lists Devin in usage and sign-in discovery only when the client knows it (%s)", async (query, known) => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({ overageBalanceMicros: 1_000_000 }));
    const ctx = context("linux");
    const service = new UsageService(ctx, only("devin"));
    const login = new UsageLoginService(home, { PATH: "" }, ctx);
    const url = new URL(`http://localhost/api/usage${query}`);
    const report: UsageReport = await (await handleUsageRequest(new Request(url), url, service)).json();
    const discovery: { providers: { id: string }[] } = await (await login.handle(new Request(`http://localhost/api/usage/login${query}`))).json();
    expect({ usage: report.providers.map(({ id }) => id), discovery: discovery.providers.some(({ id }) => id === "devin") })
      .toEqual({ usage: known ? ["devin"] : [], discovery: known });
  });

  it("shows Devin's daily share as the weekly one on a plan that hides it, without its own reset", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({
      planInfo: { planName: "Max", hideDailyQuota: true },
      dailyQuotaRemainingPercent: 40, dailyQuotaResetAtUnix: "1795766400", weeklyQuotaResetAtUnix: "1795939200",
    }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    // the weekly window reports only a reset (proto3 drops a zero share): it wins over the daily one
    expect(usage!.windows).toEqual([
      { kind: "week", scope: null, used_percent: 100, resets_at: "2026-11-29T08:00:00.000Z", starts_at: "2026-11-22T08:00:00.000Z" },
    ]);

    replies.set(DEVIN_STATUS, devinReply({
      planInfo: { planName: "Max", hideDailyQuota: true },
      dailyQuotaRemainingPercent: 40, dailyQuotaResetAtUnix: "1795766400",
    }));
    const service = new UsageService(context("linux"), only("devin"));
    now += MIN_REFRESH_MS;
    const [again] = (await service.report(true)).providers;
    expect(again!.windows).toEqual([{ kind: "week", scope: null, used_percent: 60, resets_at: null, starts_at: null }]);
  });

  it("reads a Devin window whose share is absent but reset is present as exhausted", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({ dailyQuotaResetAtUnix: "1795766400" }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage!.windows).toEqual([
      { kind: "day", scope: null, used_percent: 100, resets_at: "2026-11-27T08:00:00.000Z", starts_at: "2026-11-26T08:00:00.000Z" },
    ]);
  });

  it("drops a Devin quota window with an unreadable share even when its reset is valid", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({
      dailyQuotaRemainingPercent: "unavailable", dailyQuotaResetAtUnix: "1795766400",
      weeklyQuotaRemainingPercent: 40,
    }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage?.windows.map(({ kind, used_percent }) => ({ kind, used_percent }))).toEqual([{ kind: "week", used_percent: 60 }]);
  });

  it.each([false, true])("keeps hidden Devin weekly quota out of the report (daily hidden: %s)", async (hideDailyQuota) => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({
      planInfo: { hideWeeklyQuota: true, hideDailyQuota },
      dailyQuotaRemainingPercent: 40, weeklyQuotaRemainingPercent: 50,
    }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage?.windows.map(({ kind }) => kind)).toEqual(hideDailyQuota ? [] : ["day"]);
  });

  it.each([{}, { userStatus: null }, { userStatus: [] }])("reports bad_response for a Devin answer without a userStatus object (%j)", async (body) => {
    signInDevin();
    replies.set(DEVIN_STATUS, { body });
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage).toMatchObject({ id: "devin", problem: "failed", failure: "bad_response", windows: [] });
  });

  it("lists a signed-in Devin account whose plan reports no quota", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, devinReply({ planInfo: { planName: "Pro" } }));
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage).toMatchObject({ id: "devin", key: devinPublicKey, account: "me@example.com", plan: "Pro", windows: [], problem: null });
  });

  it("lists no Devin account without a key, whatever else the credentials file says", async () => {
    write(join(home, ".local", "share", "devin", "credentials.toml"), 'api_server_url = "https://server.codeium.com"');
    write(join(home, ".local", "share", "devin", "credentials.toml.bak"), 'windsurf_api_key = "devin-session-token$old"');
    expect((await new UsageService(context("linux"), only("devin")).report()).providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("reads Devin's credentials.toml under XDG_DATA_HOME on Linux", async () => {
    signInDevin("", join(home, "xdg", "devin"));
    replies.set(DEVIN_STATUS, devinReply({ weeklyQuotaRemainingPercent: 25 }));
    const [usage] = (await new UsageService({ ...context("linux"), env: { XDG_DATA_HOME: join(home, "xdg") } }, only("devin")).report()).providers;
    expect(usage).toMatchObject({ id: "devin", problem: null });
  });

  it.each([true, false])("reads Devin's Windows credentials from Roaming AppData (APPDATA set: %s)", async (configured) => {
    const appData = join(home, "custom-roaming");
    const env = { APPDATA: configured ? appData : undefined, XDG_DATA_HOME: join(home, "xdg") };
    signInDevin("", join(configured ? appData : join(home, "AppData", "Roaming"), "devin"));
    replies.set(DEVIN_STATUS, devinReply({ weeklyQuotaRemainingPercent: 25 }));
    const [usage] = (await new UsageService({ ...context("win32"), env }, only("devin")).report()).providers;
    expect(usage).toMatchObject({ id: "devin", problem: null });
  });

  it("says the Devin sign-in expired when the seat endpoint refuses its key", async () => {
    signInDevin();
    replies.set(DEVIN_STATUS, { status: 401 });
    const [usage] = (await new UsageService(context("linux"), only("devin")).report()).providers;
    expect(usage).toMatchObject({ id: "devin", problem: "expired", windows: [] });
  });
});

it.skipIf(process.platform === "win32")("runs Antigravity usage from an absolute PATH and stops its command at the deadline", async () => {
  const relativeBin = join(home, "relative-bin");
  const absoluteBin = join(home, "absolute-bin");
  const stub = (dir: string, script: string) => {
    const file = join(dir, "agy");
    write(file, `#!/bin/sh\n${script}\n`);
    chmodSync(file, 0o700);
  };
  stub(relativeBin, "echo relative");
  stub(absoluteBin, `if [ "$1" != "--print" ]; then exit 1; fi
if [ "$2" = "/usage" ]; then echo absolute; exit 0; fi
trap '' TERM
/bin/sleep 0.4
echo past-deadline`);
  const child = Bun.spawn([process.execPath, "-e", `
    import { systemUsageContext } from ${JSON.stringify(join(import.meta.dir, "usage-system.ts"))};
    const ctx = systemUsageContext();
    const answer = await ctx.run(["agy", "--print", "/usage"]);
    const late = await ctx.run(["agy", "--print", "/usage-test-timeout"], 100);
    console.log(JSON.stringify({ answer, late }));
  `], {
    cwd: home, env: { PATH: ["relative-bin", absoluteBin].join(delimiter), HOME: home, ANTIGRAVITY_APP_DATA_DIR: home },
    stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  const output = await new Response(child.stdout).json();
  expect(await child.exited).toBe(0);
  expect(output).toEqual({ answer: "absolute", late: null });
});

it.skipIf(process.platform === "win32")("runs Antigravity usage from the catalog's install folder when it is off PATH", async () => {
  const executable = join(home, ".local", "bin", "agy");
  write(executable, '#!/bin/sh\n[ "$1" = "--print" ] && [ "$2" = "/usage" ] && echo "installed outside PATH"\n');
  chmodSync(executable, 0o700);
  const child = Bun.spawn([process.execPath, "-e", `
    import { systemUsageContext } from ${JSON.stringify(join(import.meta.dir, "usage-system.ts"))};
    console.log(JSON.stringify(await systemUsageContext().run(["agy", "--print", "/usage"])));
  `], {
    cwd: home, env: { PATH: join(home, "empty-path"), HOME: home, SHELL: "/bin/false" },
    stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  const output = await new Response(child.stdout).json();
  expect(await child.exited).toBe(0);
  expect(output).toBe("installed outside PATH");
});

it.skipIf(process.platform === "win32")("reads Antigravity limits through the installed CLI's usage subcommand", async () => {
  const bin = join(home, "bin");
  const executable = join(bin, "agy");
  write(executable, `#!/bin/sh
case "$*" in
  --version) echo 'agy 1.5.22' ;;
  'usage --json') echo '{"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[{"id":"gemini-weekly","remaining_fraction":0.75}]}]}}}' ;;
  *) exit 1 ;;
esac
`);
  chmodSync(executable, 0o700);
  const child = Bun.spawn([process.execPath, "-e", `
    import { UsageService, USAGE_PROVIDERS } from ${JSON.stringify(join(import.meta.dir, "usage.ts"))};
    import { systemUsageContext } from ${JSON.stringify(join(import.meta.dir, "usage-system.ts"))};
    const service = new UsageService(systemUsageContext(), USAGE_PROVIDERS.filter((provider) => provider.id === "antigravity"));
    console.log(JSON.stringify((await service.report()).providers));
  `], {
    cwd: home, env: { PATH: bin, HOME: home, ANTIGRAVITY_APP_DATA_DIR: home },
    stdin: "ignore", stdout: "pipe", stderr: "inherit",
  });
  const output = await new Response(child.stdout).json();
  expect(await child.exited).toBe(0);
  expect(output).toMatchObject([{ id: "antigravity", problem: null, windows: [{ kind: "week", used_percent: 25 }] }]);
});

describe("the service", () => {
  it("never sends an expired token, and says the sign-in expired", async () => {
    signInCodex(NOW / 1000 - 60);
    const [usage] = (await new UsageService(context(), only("codex")).report()).providers;
    expect(usage).toEqual({ id: "codex", key: "codex:user-1__acct-1", account: "me@example.com", plan: "plus", windows: [], problem: "expired", checked_at: null });
    expect(requests).toEqual([]);
  });

  it("names a keychain it cannot read instead of hiding the provider", async () => {
    keychain.set("Claude Code-credentials|me", { status: "locked" });
    const [usage] = (await new UsageService(context("darwin"), only("claude")).report()).providers;
    expect(usage).toMatchObject({ id: "claude", problem: "locked", windows: [] });
    expect(requests).toEqual([]);
  });

  it("answers from its cache until FRESH_MS, and a forced refresh only after MIN_REFRESH_MS", async () => {
    signInCodex(NOW / 1000 + 24 * 3600);
    replies.set(CODEX_USAGE, codexReply());
    const service = new UsageService(context(), only("codex"));
    await service.report();
    now += MIN_REFRESH_MS - 1;
    await service.report(true);
    expect(requests).toHaveLength(1);
    now += 1;
    await service.report(true);
    expect(requests).toHaveLength(2);
    now += FRESH_MS - 1;
    await service.report();
    expect(requests).toHaveLength(2);
    now += 1;
    await service.report();
    expect(requests).toHaveLength(3);
  });

  it("shares one pass between concurrent callers", async () => {
    signInCodex();
    replies.set(CODEX_USAGE, codexReply());
    const service = new UsageService(context(), only("codex"));
    const [a, b] = await Promise.all([service.report(), service.report()]);
    expect(a).toBe(b);
    expect(requests).toHaveLength(1);
  });

  it("runs a refresh that arrives during a plain pass after it, so a cached provider is asked again", async () => {
    signInCodex(NOW / 1000 + 24 * 3600);
    write(join(home, ".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "c", expiresAt: NOW + 24 * HOUR } });
    replies.set(CODEX_USAGE, codexReply());
    replies.set(CLAUDE_USAGE, { status: 500 });
    const service = new UsageService(context(), [...only("claude"), ...only("codex")]);
    const warn = console.warn;
    console.warn = () => {};
    try {
      await service.report();
      now += RETRY_MS;
      let open!: () => void;
      replies.set(CLAUDE_USAGE, { body: { five_hour: { utilization: 1, resets_at: null } }, gate: new Promise((resolve) => { open = resolve; }) });
      const plain = service.report();
      const forced = service.report(true);
      expect(forced).not.toBe(plain);
      open();
      await plain;
      await forced;
      expect(requests.filter((request) => request.url === CODEX_USAGE)).toHaveLength(2);
    } finally { console.warn = warn; }
  });

  it("keeps the last numbers through a refused token and a rate limit, and waits out Retry-After", async () => {
    signInCodex(NOW / 1000 + 24 * 3600);
    replies.set(CODEX_USAGE, codexReply(50));
    const service = new UsageService(context(), only("codex"));
    const first = (await service.report()).providers[0]!;

    now += FRESH_MS;
    replies.set(CODEX_USAGE, { status: 401 });
    expect((await service.report()).providers[0]).toEqual({ ...first, problem: "expired" });

    now += RETRY_MS;
    replies.set(CODEX_USAGE, { status: 429, headers: { "retry-after": "600" } });
    expect((await service.report()).providers[0]).toEqual({ ...first, problem: "rate_limited" });
    const asked = requests.length;
    now += 599_000;
    await service.report(true);
    expect(requests).toHaveLength(asked);

    now += 1000;
    replies.set(CODEX_USAGE, codexReply(60));
    const recovered = (await service.report()).providers[0]!;
    expect(recovered.problem).toBeNull();
    expect(recovered.windows[1]!.used_percent).toBe(60);
  });

  it("drops an account whose sign-in is gone, and finds a new one at the next search", async () => {
    signInCodex(NOW / 1000 + 24 * 3600);
    replies.set(CODEX_USAGE, codexReply());
    const service = new UsageService(context(), only("codex"));
    expect((await service.report()).providers).toHaveLength(1);
    rmSync(join(home, ".codex"), { recursive: true });
    signInCodex(NOW / 1000 + 24 * 3600, ".codex-other", "user-2", "other@example.com");
    now += FRESH_MS;
    expect((await service.report()).providers.map((usage) => usage.account)).toEqual(["other@example.com"]);
  });

  it("stops looking up a provider's sign-ins once every account it lists is hidden or removed, until one is shown again", async () => {
    let searches = 0;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() {
        searches += 1;
        return ["a", "b", "none"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } }));
      },
      async read(_ctx, signIn) { return signIn.token === "token-none" ? null : { plan: "pro", windows: [] }; },
    };
    let skipped = new Set(["copilot:a"]);
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => skipped);
    await service.report();
    now += FRESH_MS;
    await service.report();
    expect(searches).toBe(2);

    skipped = new Set(["copilot:a", "copilot:b"]);
    now += FRESH_MS;
    const report = await service.report(true);
    expect(searches).toBe(2);
    expect(report.providers.map((usage) => usage.key)).toEqual(["copilot:a", "copilot:b"]);

    skipped = new Set(["copilot:a"]);
    await service.report(true);
    expect(searches).toBe(3);
  });

  it("still finds a provider's accounts the first time, whatever the hidden list names", async () => {
    let searches = 0;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { searches += 1; return [{ source: "new", token: "token-new", expiresAt: null, account: { id: "new", label: "new" } }]; },
      async read() { return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => new Set(["copilot:old"]));
    expect((await service.report()).providers.map((usage) => usage.key)).toEqual(["copilot:new"]);
    expect(searches).toBe(1);
  });

  it("keeps a fully hidden Copilot unread when another provider's sign-in ends", async () => {
    commands.set("gh auth status --hostname github.com --json hosts", JSON.stringify({ hosts: { "github.com": [{ state: "success", login: "alice" }] } }));
    commands.set("gh auth token --hostname github.com --user alice", "gho_alice");
    replies.set("https://api.github.com/copilot_internal/user", { body: { login: "alice", copilot_plan: "individual", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 50 } } } });
    let claudeSearches = 0;
    const claude: UsageProvider = { id: "claude", async signIns() { claudeSearches += 1; return []; }, async read() { return null; } };
    const service = new UsageService(context(), [...only("copilot"), claude]);
    service.skipAccounts(() => new Set(["copilot:alice"]));
    const tokenReads = () => commandCalls.filter((argv) => argv.slice(0, 3).join(" ") === "gh auth token").length;
    await service.report();
    expect(tokenReads()).toBe(1);
    service.invalidate("claude");
    await service.report();
    expect([tokenReads(), claudeSearches]).toEqual([1, 2]);
  });

  it("asks the usage endpoint nothing for a provider's hidden accounts when its own sign-in ends", async () => {
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return ["a", "b"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } })); },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => new Set(["copilot:a"]));
    await service.report();
    service.invalidate("copilot");
    const report = await service.report();
    // a hidden account is listed but never read, not even by the first report (#3423)
    expect(reads).toEqual(["token-b", "token-b"]);
    expect(report.providers.map((usage) => usage.key)).toEqual(["copilot:a", "copilot:b"]);
  });

  it("asks the usage endpoint nothing for an account hidden since the last report when its provider's sign-in ends", async () => {
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return ["a", "b"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } })); },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    let skipped = new Set<string>();
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => skipped);
    await service.report();
    skipped = new Set(["copilot:a"]);
    service.invalidate("copilot");
    await service.report();
    expect(reads).toEqual(["token-a", "token-b", "token-b"]);
  });

  it.each([
    ["fails", () => { throw new Error("gh did not answer"); }],
    ["leaves the hidden account out", () => ["b"]],
  ])("asks the usage endpoint nothing for a hidden account after its provider's search %s once", async (_name, failed) => {
    const reads: string[] = [];
    let failing = false;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return (failing ? failed() : ["a", "b"]).map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } })); },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => new Set(["copilot:a"]));
    await service.report();
    service.invalidate("copilot");
    failing = true;
    await service.report();
    failing = false;
    now += FRESH_MS;
    const report = await service.report();
    expect(reads.filter((token) => token === "token-a")).toEqual([]);
    expect(report.providers.map((usage) => usage.key)).toEqual(["copilot:a", "copilot:b"]);
  });

  it("asks the usage endpoint nothing for a hidden account found at a new place, keeping one entry for it", async () => {
    let place = 0;
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return [{ source: `place-${place}`, token: `token-${place}`, expiresAt: null, account: { id: "a", label: "a" } }]; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => new Set(["copilot:a"]));
    await service.report();
    for (place = 1; place <= 3; place++) {
      service.invalidate("copilot");
      await service.report();
    }
    expect(reads).toEqual([]);
    expect([...service["entries"].keys()]).toEqual(["copilot|place-3"]);
  });

  it("drops a hidden account's kept reading once a search has not found it for a report (#3391)", async () => {
    let account = 0;
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return [{ source: `place-${account}`, token: `token-${account}`, expiresAt: null, account: { id: `a${account}`, label: `a${account}` } }]; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const hidden = new Set<string>();
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => hidden);
    await service.report();
    for (account = 1; account <= 50; account++) {
      hidden.add(`copilot:a${account - 1}`);
      service.invalidate("copilot");
      await service.report();
    }
    expect(reads).toHaveLength(51);
    expect([...service["entries"].keys()].sort()).toEqual(["copilot|place-49", "copilot|place-50"]);
  });

  it("keeps a hidden account unread when it is found again the search after it went missing", async () => {
    let present = true;
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return present ? [{ source: "a", token: "token-a", expiresAt: null, account: { id: "a", label: "a" } }] : []; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    await service.report();
    service.skipAccounts(() => new Set(["copilot:a"]));
    present = false;
    service.invalidate("copilot");
    await service.report();
    present = true;
    service.invalidate("copilot");
    await service.report();
    present = false;
    service.invalidate("copilot");
    await service.report();
    present = true;
    service.invalidate("copilot");
    await service.report();
    expect(reads).toEqual(["token-a"]);
  });

  it("keeps a hidden sign-in that names no account unread when it comes back the search after it went missing", async () => {
    let present = true;
    const reads: string[] = [];
    const opencode: UsageProvider = {
      id: "copilot",
      async signIns() { return present ? [{ source: "auth", token: "token-auth", expiresAt: null }] : []; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [opencode]);
    const [first] = (await service.report()).providers;
    service.skipAccounts(() => new Set([first!.key]));
    for (const found of [false, true, false, true]) {
      present = found;
      service.invalidate("copilot");
      await service.report();
    }
    expect(reads).toEqual(["token-auth"]);
  });

  it("looks a provider up at once when an account it dropped while hidden is shown again", async () => {
    let present = true;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() {
        const visible = { source: "b", token: "token-b", expiresAt: null, account: { id: "b", label: "b" } };
        return present ? [{ source: "a", token: "token-a", expiresAt: null, account: { id: "a", label: "a" } }, visible] : [visible];
      },
      async read() { return { plan: "pro", windows: [] }; },
    };
    let skipped = new Set(["copilot:a"]);
    const service = new UsageService(context(), [copilot]);
    await service.report();
    service.skipAccounts(() => skipped);
    present = false;
    for (let round = 0; round < 2; round++) {
      service.invalidate("copilot");
      await service.report();
    }
    expect([...service["entries"].keys()]).toEqual(["copilot|b"]);
    present = true;
    skipped = new Set();
    now += MIN_REFRESH_MS;
    expect((await service.report()).providers.map((usage) => usage.account).sort()).toEqual(["a", "b"]);
  });

  it.each([
    ["names its account", true],
    ["names no account (the reading does)", false],
  ])("never reads a hidden account that returns after another took its place, when the sign-in %s", async (_name, named) => {
    const people = { alice: { token: "token-alice", id: "alice" }, bob: { token: "token-bob", id: "bob" } };
    let at: keyof typeof people = "alice";
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() {
        const person = people[at];
        return [{ source: "place", token: person.token, expiresAt: null, ...(named ? { account: { id: person.id, label: person.id } } : {}) }];
      },
      async read(_ctx, signIn) {
        reads.push(signIn.token);
        const person = Object.values(people).find((candidate) => candidate.token === signIn.token)!;
        return { plan: "pro", windows: [], account: { id: person.id, label: person.id } };
      },
    };
    const service = new UsageService(context(), [copilot]);
    await service.report();
    service.skipAccounts(() => new Set(["copilot:alice"]));
    let report: UsageReport | undefined;
    for (const next of ["bob", "alice", "bob", "alice"] as const) {
      at = next;
      service.invalidate("copilot");
      report = await service.report();
    }
    expect(reads).toEqual(["token-alice", "token-bob", "token-bob"]);
    expect(report!.providers.map((usage) => [usage.key, usage.checked_at])).toEqual([["copilot:alice", null]]);
  });

  it("reads another sign-in found at a hidden place when neither names an account", async () => {
    let token = "token-alice";
    const reads: string[] = [];
    const opencode: UsageProvider = {
      id: "opencode",
      async signIns() { return [{ source: "x", token, expiresAt: null }]; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [opencode]);
    const [alice] = (await service.report()).providers;
    service.skipAccounts(() => new Set([alice!.key]));
    token = "token-bob";
    service.invalidate("opencode");
    await service.report();
    expect(reads).toEqual(["token-alice", "token-bob"]);
  });

  it("never reads a hidden account that names none when it moves as another takes its old place", async () => {
    let round = 0;
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return round === 0 ? [{ source: "x", token: "token-alice", expiresAt: null }] : [{ source: "y", token: "token-alice", expiresAt: null }, { source: "x", token: "token-bob", expiresAt: null }]; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [], account: { id: signIn.token, label: signIn.token } }; },
    };
    const service = new UsageService(context(), [copilot]);
    await service.report();
    service.skipAccounts(() => new Set(["copilot:token-alice"]));
    round = 1;
    service.invalidate("copilot");
    await service.report();
    expect(reads).toEqual(["token-alice", "token-bob"]);
  });

  it("never reads an account the hidden list names, even with no reading kept for it", async () => {
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return [{ source: "a", token: "token-a", expiresAt: null, account: { id: "a", label: "a" } }, { source: "b", token: "token-b", expiresAt: null, account: { id: "b", label: "b" } }]; },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => new Set(["copilot:a"]));
    expect((await service.report()).providers.map((usage) => usage.key).sort()).toEqual(["copilot:a", "copilot:b"]);
    expect(reads).toEqual(["token-b"]);
  });

  it("does not look a fully hidden provider up when an account of the same name elsewhere is shown again", async () => {
    let searches = 0;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { searches += 1; return [{ source: "a", token: "token-a", expiresAt: null, account: { id: "a", label: "a" } }]; },
      async read() { return { plan: "pro", windows: [] }; },
    };
    let skipped = new Set(["copilot:a", "copilot:cliproxy:hub"]);
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => skipped);
    await service.report();
    skipped = new Set(["copilot:a"]);
    now += MIN_REFRESH_MS;
    await service.report();
    expect(searches).toBe(1);
  });

  it("looks a provider up again and reads it anew as soon as one of its accounts is shown again", async () => {
    let searches = 0;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { searches += 1; return [{ source: "a", token: "token-a", expiresAt: null, account: { id: "a", label: "a" } }]; },
      async read() { return { plan: "pro", windows: [] }; },
    };
    let skipped = new Set(["copilot:a"]);
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => skipped);
    await service.report();
    skipped = new Set();
    now += MIN_REFRESH_MS;
    const [shown] = (await service.report()).providers;
    expect(searches).toBe(2);
    expect(shown!.checked_at).toBe(new Date(now).toISOString());
  });

  it("reads only the account shown again, not its provider's accounts still hidden", async () => {
    const reads: string[] = [];
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return ["a", "b"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } })); },
      async read(_ctx, signIn) { reads.push(signIn.token); return { plan: "pro", windows: [] }; },
    };
    let skipped = new Set(["copilot:a", "copilot:b"]);
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => skipped);
    await service.report();
    skipped = new Set(["copilot:b"]);
    now += FRESH_MS;
    await service.report();
    expect(reads).toEqual(["token-a"]);
  });

  it("searches a provider with one hidden and one visible account once per FRESH_MS", async () => {
    let searches = 0;
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { searches++; return ["a", "b"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } })); },
      async read() { return { plan: "pro", windows: [] }; },
    };
    let skipped = new Set<string>();
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => skipped);
    await service.report();
    skipped = new Set(["copilot:a"]);
    now += FRESH_MS;
    await service.report();
    now += 1000;
    await service.report();
    now += 1000;
    await service.report();
    expect(searches).toBe(2);
  });

  it("reads a hidden account's place anew once it holds another account's sign-in", async () => {
    const holders = new Map([["x", "alice"], ["y", "carol"]]);
    const copilot: UsageProvider = {
      id: "copilot",
      async signIns() { return [...holders].map(([source, id]) => ({ source, token: `token-${id}`, expiresAt: null, account: { id, label: `${id}@example.test` } })); },
      async read() { return { plan: "pro", windows: [] }; },
    };
    const service = new UsageService(context(), [copilot]);
    service.skipAccounts(() => new Set(["copilot:alice"]));
    await service.report();
    holders.set("x", "bob");
    now += FRESH_MS;
    const report = await service.report();
    expect(report.providers.map((usage) => usage.account)).toEqual(["bob@example.test", "carol@example.test"]);
  });

  it("marks a failed request and asks again after RETRY_MS", async () => {
    signInCodex(NOW / 1000 + 24 * 3600);
    replies.set(CODEX_USAGE, { status: 500 });
    const service = new UsageService(context(), only("codex"));
    const warn = console.warn;
    console.warn = () => {};
    try {
      const [failed] = (await service.report()).providers;
      expect(failed).toMatchObject({ problem: "failed", failure: "upstream" });
      expect(failed).not.toHaveProperty("statusline_offer");
      now += RETRY_MS;
      replies.set(CODEX_USAGE, codexReply());
      expect((await service.report()).providers[0]!.problem).toBeNull();
    } finally { console.warn = warn; }
  });
});

describe("bounded reads", () => {
  it("treats a credential file over MAX_READ_BYTES as no sign-in", async () => {
    write(join(home, ".codex", "auth.json"), JSON.stringify({ tokens: { access_token: jwt({ exp: NOW / 1000 + 3600 }) }, pad: "x".repeat(MAX_READ_BYTES) }));
    expect((await new UsageService(context(), only("codex")).report()).providers).toEqual([]);
    expect(requests).toEqual([]);
  });

  it("reads an answer over MAX_READ_BYTES as a failure, not a report", async () => {
    signInCodex();
    replies.set(CODEX_USAGE, { body: { plan_type: "pro", pad: "x".repeat(MAX_READ_BYTES) } });
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect((await new UsageService(context(), only("codex")).report()).providers[0]).toMatchObject({ problem: "failed", failure: "bad_response" });
    } finally { console.warn = warn; }
  });

  it("bounds commands by their supplied timeout and keeps successful output", async () => {
    expect(await runCommand([process.execPath, "-e", "setInterval(() => {}, 1000)"], 100)).toBeNull();
    expect(await runCommand([process.execPath, "-e", "console.log('ok')"], 5000)).toBe("ok");
  });

  it("gives up on a command whose output passes MAX_READ_BYTES", async () => {
    expect(await runCommand([process.execPath, "-e", `process.stdout.write(Buffer.alloc(${MAX_READ_BYTES + 1}))`])).toBeNull();
    expect(await runCommand([process.execPath, "-e", "process.stdout.write(Buffer.alloc(3))"])).toBe("\0\0\0");
  });
});

describe("GET /api/usage", () => {
  it("answers the report uncached and refuses other methods", async () => {
    signInCodex();
    replies.set(CODEX_USAGE, codexReply());
    const service = new UsageService(context(), only("codex"));
    const response = await handleUsageRequest(new Request("http://x/api/usage"), new URL("http://x/api/usage"), service);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(((await response.json()) as UsageReport).providers[0]!.id).toBe("codex");
    const refused = await handleUsageRequest(new Request("http://x/api/usage", { method: "POST" }), new URL("http://x/api/usage"), service);
    expect(refused.status).toBe(405);
  });
});

describe("accounts across reads (review fixes)", () => {
  function fake(found: () => Array<Record<string, unknown>>, answer: (token: string) => unknown): UsageProvider {
    return {
      id: "codex",
      signIns: async () => found() as never,
      read: async (_ctx, signIn) => {
        const reply = answer(signIn.token);
        if (reply instanceof Error) throw reply;
        return reply as never;
      },
    };
  }
  const window = (used: number) => ({ kind: "session" as const, scope: "5h", used_percent: used, resets_at: null, starts_at: null });

  it("does not show the previous account's numbers when the same place now holds another account's failing sign-in", async () => {
    let signIn = { source: "/home/me/.codex", token: "alice-token", expiresAt: null, account: { id: "alice", label: "alice@example.com" } };
    const service = new UsageService(context(), [fake(() => [signIn], (token) => token === "alice-token" ? { plan: "plus", windows: [window(40)] } : new UsageHttpError(401, null))]);
    expect((await service.report()).providers.map((u) => [u.key, u.account])).toEqual([["codex:alice", "alice@example.com"]]);
    signIn = { source: "/home/me/.codex", token: "bob-token", expiresAt: null, account: { id: "bob", label: "bob@example.com" } };
    now += FRESH_MS;
    const [usage] = (await service.report(true)).providers;
    expect(usage).toMatchObject({ key: "codex:bob", account: "bob@example.com", problem: "expired", windows: [], plan: null });
  });

  it("keeps a 429's wait for the account when its sign-in moves to another place", async () => {
    let place = "/home/me/.codex";
    let asked = 0;
    const service = new UsageService(context(), [fake(() => [{ source: place, token: "t", expiresAt: null, account: { id: "acct", label: null } }], () => {
      asked++;
      return new UsageHttpError(429, HOUR);
    })]);
    expect((await service.report()).providers[0]!.problem).toBe("rate_limited");
    place = "/home/me/.codex-work";
    now += MIN_REFRESH_MS;
    expect((await service.report(true)).providers[0]!.problem).toBe("rate_limited");
    expect(asked).toBe(1);
  });

  it("numbers sign-ins of one provider that name no account, and never shows where they were found", async () => {
    const service = new UsageService(context(), [fake(() => [
      { source: "/home/me/.codex-a", token: "a", expiresAt: null },
      { source: "/home/me/.codex-b", token: "b", expiresAt: null },
    ], () => ({ plan: null, windows: [window(10)] }))]);
    const { providers } = await service.report();
    expect(providers.map((u) => u.account).sort()).toEqual(["#1", "#2"]);
    expect(JSON.stringify(providers)).not.toContain("/home/me");
  });

  it("reads a GitHub CLI sign-in that comes from GH_TOKEN without a per-user lookup", async () => {
    const status = JSON.stringify({ hosts: { "github.com": [{ state: "success", login: "alice", tokenSource: "GH_TOKEN" }] } });
    commands.set("gh auth status --hostname github.com --json hosts", status);
    commands.set("gh auth status --json hosts", status);
    commands.set("gh auth token --hostname github.com", "gho_env");
    replies.set("https://api.github.com/copilot_internal/user", { body: { login: "alice", copilot_plan: "individual", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 50 } } } });
    const report = await new UsageService(context(), only("copilot")).report();
    expect(report.providers.map((u) => [u.key, u.problem])).toEqual([["copilot:alice", null]]);
    expect((requests[0]!.init.headers as Record<string, string>)["authorization"]).toBe("token gho_env");
  });

  it("asks each editor token of no known login on its own", async () => {
    write(join(home, ".config", "github-copilot", "apps.json"), {
      "github.com:Iv1.a": { oauth_token: "gho_a" }, "github.com:Iv1.b": { oauth_token: "gho_b" },
    });
    const service = new UsageService({ ...context(), async fetch(target, init) {
      requests.push({ url: target, init });
      const login = (init.headers as Record<string, string>)["authorization"] === "token gho_a" ? "alice" : "bob";
      return new Response(JSON.stringify({ login, copilot_plan: "individual", quota_snapshots: { chat: { entitlement: 50, percent_remaining: 50 } } }));
    } }, only("copilot"));
    const keys = (await service.report()).providers.map((u) => u.key).sort();
    expect(keys).toEqual(["copilot:alice", "copilot:bob"]);
  });

  it("keeps a workspace-only Codex credential local-only while honoring its legacy codex:<workspace> skip key before polling", async () => {
    write(join(home, ".codex", "auth.json"), {
      tokens: {
        access_token: jwt({ exp: NOW / 1000 + HOUR / 1000, "https://api.openai.com/auth": { chatgpt_plan_type: "team", chatgpt_account_id: "ws-shared" } }),
        account_id: "ws-shared",
        refresh_token: "r",
      },
    });
    replies.set(CODEX_USAGE, codexReply());
    const service = new UsageService(context(), only("codex"));
    service.skipAccounts(() => new Set(["codex:ws-shared"]));
    const skippedReport = await service.report();
    expect(requests).toEqual([]);
    expect(skippedReport.providers).toHaveLength(1);
    const placeKey = skippedReport.providers[0]!.key;
    expect(placeKey).toMatch(/^codex@[0-9a-f]{12}$/);
    expect(skippedReport.providers[0]!.windows).toEqual([]);
    expect(service.legacyAliases().get(placeKey)).toBe("codex:ws-shared");

    // Once un-skipped, the place-scoped account reads normally without claiming a shared user identity
    service.skipAccounts(() => new Set());
    now += FRESH_MS;
    const activeReport = await service.report(true);
    expect(requests).toHaveLength(1);
    expect(activeReport.providers[0]?.key).toBe(placeKey);
    expect(activeReport.providers[0]?.windows.length).toBeGreaterThan(0);
  });

  it("keeps org-only and row-only OpenCode OAuth sign-ins local-only so distinct organization members never collide", async () => {
    const dir = join(home, ".local", "share", "opencode");
    const setupDb = (metadata: Record<string, unknown> | null, token: string, rowId = "cred_row_1") => {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const db = new Database(join(dir, "opencode.db"));
      db.exec("create table session_v2 (id text primary key); create table credential (id text primary key, integration_id text, label text, active integer, time_created integer, value text)");
      db.query("insert into credential (id, integration_id, label, active, time_created, value) values (?, 'opencode', ?, 1, 1, ?)")
        .run(rowId, "Work", JSON.stringify({ type: "oauth", access: token, expires: NOW + HOUR, metadata }));
      db.close();
    };
    const { isSharedUsageKey, isPeerDiscoverableUsageKey } = await import("../../../../packages/protocol/usage.ts");
    replies.set("https://opencode.ai/zen/go/v1/usage", { body: { usage: { weekly: { percent: 15 } } } });

    // Member 1: orgID present, accountID missing -> MUST be place-scoped (`opencode@...`), never shared `opencode:wrk_1`
    setupDb({ orgID: "wrk_1", email: "alice@example.com" }, "oc_alice");
    const svc1 = new UsageService(context("linux"), only("opencode"));
    const [alice] = (await svc1.report()).providers;
    expect(alice?.key).toMatch(/^opencode@[0-9a-f]{12}$/);
    expect(alice?.account).toBe("alice@example.com");
    expect(isSharedUsageKey(alice!)).toBe(false);
    expect(isPeerDiscoverableUsageKey(alice!)).toBe(false);
    expect(svc1.legacyAliases().get(alice!.key)).toBe("opencode:wrk_1");

    // Member 2: different email, same orgID, accountID missing -> also place-scoped & non-shared
    setupDb({ orgID: "wrk_1", email: "bob@example.com" }, "oc_bob");
    const svc2 = new UsageService(context("linux"), only("opencode"));
    const [bob] = (await svc2.report()).providers;
    expect(bob?.key).toMatch(/^opencode@[0-9a-f]{12}$/);
    expect(isSharedUsageKey(bob!)).toBe(false);
    expect(isPeerDiscoverableUsageKey(bob!)).toBe(false);

    // Row-id-only credential (no accountID, no orgID) -> also place-scoped & non-shared
    setupDb(null, "oc_row", "cred_local_only");
    const svc3 = new UsageService(context("linux"), only("opencode"));
    const [rowOnly] = (await svc3.report()).providers;
    expect(rowOnly?.key).toMatch(/^opencode@[0-9a-f]{12}$/);
    expect(isSharedUsageKey(rowOnly!)).toBe(false);

    // Verified person-in-org credential (both accountID and orgID) -> shared `opencode:acc_1__wrk_1`
    setupDb({ accountID: "acc_1", orgID: "wrk_1", email: "alice@example.com" }, "oc_verified");
    const svc4 = new UsageService(context("linux"), only("opencode"));
    const [verified] = (await svc4.report()).providers;
    expect(verified?.key).toBe("opencode:acc_1__wrk_1");
    expect(isSharedUsageKey(verified!)).toBe(true);
    expect(isPeerDiscoverableUsageKey(verified!)).toBe(true);
  });

  it("tags matching local and hub accounts with the same opaque same_account hash and omits it when unmatched", async () => {
    expect(sameAccountTag("codex", "Me@Example.com", "acct-1")).toBe(sameAccountTag("codex", "me@example.com", "acct-1"));
    expect(sameAccountTag("codex", "me@example.com", "acct-1")).not.toBe(sameAccountTag("codex", "me@example.com", "acct-2"));
    expect(sameAccountTag("codex", "me@example.com", null)).toBeNull();
    expect(sameAccountTag("claude", "Me@Example.com")).toBe(sameAccountTag("claude", "me@example.com"));
    expect(sameAccountTag("claude", "not-an-email")).toBeNull();
    expect(sameAccountTag("grok", "me@example.com")).toBeNull();

    // Local Codex sign-in (me@example.com + acct-1), expired locally, with a matching Hub row and a different-workspace Hub row
    signInCodex(NOW / 1000 - 60);
    const matchedTag = sameAccountTag("codex", "me@example.com", "acct-1")!;
    const otherWorkspaceTag = sameAccountTag("codex", "me@example.com", "acct-2")!;
    const service = new UsageService(context(), only("codex"), async () => [
      {
        id: "codex", key: "codex:cliproxy:codex-same.json", account: "me@example.com", plan: "pro",
        windows: [{ kind: "week", scope: null, used_percent: 12, resets_at: new Date(NOW + HOUR).toISOString(), starts_at: null }],
        problem: null, checked_at: new Date(NOW).toISOString(), same_account: matchedTag,
      },
      {
        id: "codex", key: "codex:cliproxy:codex-team.json", account: "me@example.com", plan: "team",
        windows: [{ kind: "week", scope: null, used_percent: 55, resets_at: new Date(NOW + HOUR).toISOString(), starts_at: null }],
        problem: null, checked_at: new Date(NOW).toISOString(), same_account: otherWorkspaceTag,
      },
    ]);
    const report = await service.report();
    const local = report.providers.find((entry) => entry.key === "codex:user-1__acct-1");
    const sameHub = report.providers.find((entry) => entry.key === "codex:cliproxy:codex-same.json");
    const teamHub = report.providers.find((entry) => entry.key === "codex:cliproxy:codex-team.json");
    expect(local?.problem).toBe("expired");
    expect(local?.same_account).toBe(matchedTag);
    expect(sameHub?.same_account).toBe(matchedTag);
    // Different workspace under the same email must never receive a shared tag
    expect(teamHub?.same_account).toBeUndefined();
  });

  it("handleSharedUsageRequest enforces consent and removal-list reliability, filters hidden rows, orders accounts, and strips local management fields", async () => {
    let reportCalls = 0;
    const sampleReport: UsageReport = {
      server_time: new Date(NOW).toISOString(),
      providers: [
        {
          id: "antigravity", key: "antigravity@abcdef012345", account: null, plan: null, problem: null,
          checked_at: new Date(NOW).toISOString(),
          windows: [{ kind: "week", scope: null, used_percent: 61, resets_at: new Date(NOW + HOUR).toISOString(), starts_at: null }],
        },
        {
          id: "claude", key: "claude:acct-visible", account: "visible@example.com", plan: "max", problem: null,
          checked_at: new Date(NOW).toISOString(), statusline_offer: true,
          windows: [{ kind: "session", scope: null, used_percent: 25, resets_at: new Date(NOW + HOUR).toISOString(), starts_at: null }],
        },
        {
          id: "claude", key: "claude:acct-hidden", account: "hidden@example.com", plan: "pro", problem: null,
          checked_at: new Date(NOW).toISOString(),
          windows: [{ kind: "session", scope: null, used_percent: 90, resets_at: new Date(NOW + HOUR).toISOString(), starts_at: null }],
        },
      ],
      removed: [{ id: "codex", key: "codex:removed", account: "removed@example.com", plan: null, problem: null, checked_at: null, windows: [] }],
      missing_commands: [{ provider: "antigravity", command: "secret-tool" }],
    };
    const service = {
      report: async () => { reportCalls += 1; return sampleReport; },
      reportWithStatus: async () => { reportCalls += 1; return { report: sampleReport, removedReadable: true }; },
    };

    // Non-GET refused without reading credentials
    const postRes = await handleSharedUsageRequest(new Request("http://x/api/usage/shared", { method: "POST" }), new URL("http://x/api/usage/shared"), service, {
      isEnabled: () => true, excludedKeys: () => new Set(),
    });
    expect(postRes.status).toBe(405);
    expect(reportCalls).toBe(0);

    // Plan limits disabled -> 403 usage_disabled without reading credentials
    const offRes = await handleSharedUsageRequest(new Request("http://x/api/usage/shared"), new URL("http://x/api/usage/shared?providers=claude,antigravity"), service, {
      isEnabled: () => false, excludedKeys: () => new Set(),
    });
    expect(offRes.status).toBe(403);
    expect(await offRes.json()).toMatchObject({ error: { code: "usage_disabled" } });
    expect(reportCalls).toBe(0);

    // Corrupt removal list -> 503 usage_unavailable without reading credentials
    const corruptRes = await handleSharedUsageRequest(new Request("http://x/api/usage/shared"), new URL("http://x/api/usage/shared?providers=claude,antigravity"), service, {
      isEnabled: () => true, excludedKeys: () => null,
    });
    expect(corruptRes.status).toBe(503);
    expect(await corruptRes.json()).toMatchObject({ error: { code: "usage_unavailable" } });
    expect(reportCalls).toBe(0);

    // Enabled -> excludes hidden/removed, orders by saved order, strips removed/missing_commands/statusline_offer, preserves place-keyed Antigravity
    const okRes = await handleSharedUsageRequest(new Request("http://x/api/usage/shared"), new URL("http://x/api/usage/shared?providers=claude,antigravity"), service, {
      isEnabled: () => true,
      excludedKeys: () => new Set(["claude:acct-hidden"]),
      order: () => ["claude:acct-visible", "antigravity@abcdef012345"],
    });
    expect(okRes.status).toBe(200);
    expect(reportCalls).toBe(1);
    const body = (await okRes.json()) as UsageReport;
    expect(body.providers.map((p) => p.key)).toEqual(["claude:acct-visible", "antigravity@abcdef012345"]);
    expect(body.providers[0]).not.toHaveProperty("statusline_offer");
    expect(body.removed).toBeUndefined();
    expect(body.missing_commands).toBeUndefined();

    // Consent disabled while peerSync.merge is in flight -> 403 usage_disabled
    let enabled = true;
    const disabledMidMerge = await handleSharedUsageRequest(new Request("http://x/api/usage/shared"), new URL("http://x/api/usage/shared?providers=claude,antigravity"), service, {
      isEnabled: () => enabled,
      excludedKeys: () => new Set(),
      peerSync: { merge: async (report) => { enabled = false; return report; } },
    });
    expect(disabledMidMerge.status).toBe(403);

    // Account hidden while peerSync.merge is in flight -> filtered out with fresh exclusions
    let hidden: ReadonlySet<string> | null = new Set();
    const hiddenMidMerge = await handleSharedUsageRequest(new Request("http://x/api/usage/shared"), new URL("http://x/api/usage/shared?providers=claude,antigravity"), service, {
      isEnabled: () => true,
      excludedKeys: () => hidden,
      peerSync: { merge: async (report) => { hidden = new Set(["claude:acct-visible", "claude:acct-hidden"]); return report; } },
    });
    expect(hiddenMidMerge.status).toBe(200);
    expect(((await hiddenMidMerge.json()) as UsageReport).providers.map((p) => p.key)).toEqual(["antigravity@abcdef012345"]);

    // Removal list becomes unreliable while peerSync.merge is in flight -> 503 usage_unavailable
    let reliableExclusions: ReadonlySet<string> | null = new Set();
    const corruptMidMerge = await handleSharedUsageRequest(new Request("http://x/api/usage/shared"), new URL("http://x/api/usage/shared?providers=claude,antigravity"), service, {
      isEnabled: () => true,
      excludedKeys: () => reliableExclusions,
      peerSync: { merge: async (report) => { reliableExclusions = null; return report; } },
    });
    expect(corruptMidMerge.status).toBe(503);
  });
});
