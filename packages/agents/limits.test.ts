import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import type { Account, Ask, Limits } from "./agent.ts";
import { limits as agy } from "./agy/limits.ts";
import { limits as claude } from "./claude/limits.ts";
import { limits as codex } from "./codex/limits.ts";
import { limits as copilot } from "./copilot/limits.ts";
import { limits as cursor } from "./cursor/limits.ts";
import { limits as grok } from "./grok/limits.ts";
import { eachKey, placeOf, run } from "./homes.ts";
import { limits as opencode } from "./opencode/limits.ts";

const kept = { ...process.env };
let home = "";
beforeEach(() => {
  home = mkdtempSync(join(os.homedir(), ".next-services-"));
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR", "OPENCODE_DB", "OPENCODE_API_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_APP_DATA_DIR"]) delete process.env[name];
  Object.assign(process.env, { HOME: home, PATH: `${home}/bin:/usr/bin:/bin` });
});
afterEach(() => rmSync(home, { recursive: true }));
afterAll(() => { Object.assign(process.env, kept); });

const write = (name: string, value: unknown): Promise<number> => Bun.write(join(home, name), typeof value === "string" ? value : JSON.stringify(value));
const token = (claims: unknown): string => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const database = (name: string, ...statements: string[]): void => {
  mkdirSync(join(home, name, ".."), { recursive: true });
  using store = new Database(join(home, name));
  for (const statement of statements) store.run(statement);
};
/** What a service tells of its accounts: whose they are, the key that is used, and what the maker's answer comes to. */
async function told(limits: Limits, answer: unknown, asked: unknown[] = []): Promise<unknown[]> {
  return await Promise.all((await limits.accounts()).map(async (account) => {
    const ask: Ask = async (...question) => { asked.push(question); if (answer instanceof Error) throw answer; return await Promise.resolve(answer); };
    return [account.ids[0], account.name, await account.key(), await limits.read(ask, account)];
  }));
}
const RESETS = Date.parse("2027-01-01T00:00:00Z"), ago = Object.assign(new Error("404"), { status: 404 }), refused = Object.assign(new Error("403"), { status: 403 });
// where these programs keep their things on macOS and Windows is another matter
const there = it.skipIf(process.platform !== "linux");

there("Cursor: the app's sign-in, all of the plan and its two parts", async () => {
  const key = token({ sub: "auth0|me" }), asked: unknown[] = [];
  database(".config/Cursor/User/globalStorage/state.vscdb", "CREATE TABLE ItemTable (key TEXT, value TEXT)", `INSERT INTO ItemTable VALUES ('cursorAuth/accessToken', '${key}'), ('cursorAuth/cachedEmail', 'me@example.com'), ('cursorAuth/stripeMembershipType', 'pro')`);
  const answer = { billingCycleEnd: String(RESETS), planUsage: { limit: "2000", remaining: "1500", autoPercentUsed: 10, apiPercentUsed: 40 } };
  expect(await told(cursor, answer, asked)).toEqual([["cursor:auth0|me", "me@example.com", { key, plan: "pro" }, { plan: null, extra: null, windows: [
    { span: "month", of: null, used: .25, resets: RESETS }, { span: "month", of: "Cursor models", used: .1, resets: RESETS }, { span: "month", of: "Other models", used: .4, resets: RESETS },
  ] }]]);
  expect(asked).toMatchObject([[expect.stringMatching(/^https:\/\/api2\.cursor\.sh\//), {}, {}]]);
});

there("GitHub Copilot: who uses it in an editor, and who only has GitHub's program", async () => {
  await write(".config/github-copilot/apps.json", { "github.com:Iv1": { user: "Me", oauth_token: "from-editor" } });
  await write(".config/gh/hosts.yml", "github.com:\n    user: me\n    users:\n        me:\n        other:\n");
  await write("bin/gh", "#!/bin/sh\necho key-of-$6\n");
  chmodSync(join(home, "bin/gh"), 0o755);
  const free = { access_type_sku: "free_limited_copilot", copilot_plan: "individual", limited_user_quotas: { chat: 40, completions: 1000 }, monthly_quotas: { chat: 50, completions: 4000 }, limited_user_reset_date: "2027-01-01T00:00:00Z" };
  const read = { plan: "free", extra: null, windows: [{ span: "month", of: "Chat", used: .2, resets: RESETS }, { span: "month", of: "Completions", used: .75, resets: RESETS }] };
  // everybody has the free plan: without an editor it says nothing
  expect(await told(copilot, free)).toEqual([
    ["copilot:me", "Me", { key: "from-editor", as: "token" }, read], ["copilot:me", "me", { key: "key-of-me", as: "token" }, read], ["copilot:other", "other", { key: "key-of-other", as: "token" }, null],
  ]);
  const paid = { copilot_plan: "business", quota_reset_date: "2027-01-01", quota_snapshots: { premium_interactions: { entitlement: 300, percent_remaining: 25 }, chat: { unlimited: true, entitlement: 0, percent_remaining: 100 } } };
  expect((await told(copilot, paid))[2]).toMatchObject(["copilot:other", "other", {}, { plan: "business", windows: [{ span: "month", of: "Premium", used: .75, resets: RESETS }] }]);
  expect((await told(copilot, ago)).map((account) => (account as unknown[])[3])).toEqual([null, null, null]);
  // GitHub's program keeps names that are signed in no more
  await write(".config/github-copilot/apps.json", {});
  expect((await told(copilot, refused)).map((account) => (account as unknown[])[3])).toEqual([null, null]);
  await write(".config/github-copilot/apps.json", { "github.com:Iv1": { oauth_token: "one" }, "github.com:Iv2": { oauth_token: "two" }, "github.com.example.org": { oauth_token: "elsewhere" } });
  await write(".config/github-copilot/hosts.json", { "github.com": { oauth_token: "one" } });
  expect((await copilot.accounts()).slice(0, -2).map(({ ids }) => ids[0])).toEqual([placeOf("copilot", "github#1"), placeOf("copilot", "github#2")]);
  // whose the first one is, GitHub says; from then on it may be hidden by that
  const [first] = await copilot.accounts();
  await first!.key();
  expect(await copilot.read(() => Promise.resolve({ ...paid, login: "Alice" }), first!)).toMatchObject({ name: "Alice", ids: ["copilot:alice"] });
  expect((await copilot.accounts()).slice(0, 2).map(({ ids }) => ids.slice(1))).toEqual([["copilot:alice"], []]);
  expect((await copilot.accounts()).slice(0, 2).map(({ name, workspace, here }) => [name, workspace, here])).toEqual([["Alice", null, undefined], ["GitHub", "2", true]]);
});

there("Grok: each sign-in, one without a name by its place, and nothing used where it names only the time", async () => {
  await write(".grok/auth.json", { default: { key: "one", user_id: "u1", email: "me@example.com" }, second: { key: "two", expires_at: "2020-01-01T00:00:00Z" } });
  const read = { plan: null, extra: null, windows: [{ span: "week", of: null, used: 0, resets: RESETS }] };
  expect(await told(grok, { config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: "2027-01-01T00:00:00Z" } } })).toEqual([["grok:u1", "me@example.com", { key: "one" }, read], [placeOf("grok", "second"), "second", { none: "signed_out" }, read]]);
  expect((await grok.accounts()).map(({ here }) => here)).toEqual([undefined, true]);
  // one key in two places is one account, by the names of both; an empty name is none
  await write(".grok/auth.json", { default: { key: "one", user_id: "", principal_id: "p" }, a: { key: "two" }, b: { key: "two" } });
  expect((await grok.accounts()).map(({ ids }) => ids)).toEqual([["grok:p"], [placeOf("grok", "a"), "grok:a", placeOf("grok", "b"), "grok:b"]]);
  // another key in its place is somebody else's, as far as anybody can tell
  const [, nameless] = await grok.accounts();
  await write(".grok/auth.json", { a: { key: "three" } });
  expect(await nameless!.key()).toEqual({ none: "signed_out" });
});

there("Antigravity: by its own program alone, and not with a key of the API", async () => {
  mkdirSync(join(home, ".gemini/antigravity-cli"), { recursive: true });
  const usage = { status: "SUCCESS", command: { data: { groups: [{ buckets: [{ bucketId: "gemini-5h", remainingFraction: .75, resetTime: "2027-01-01T00:00:00Z" }, { bucketId: "opus-weekly", displayName: "Opus", remainingFraction: .5 }, { bucketId: "3p-5h" }] }] } } };
  const program = async (text: string): Promise<void> => { await write("bin/agy", `#!/bin/sh\ncase "$1" in --version) echo 1.6.2;; usage) echo '${text}';; login) echo 'Signed in as me@example.com (Google OAuth).';; esac\n`); chmodSync(join(home, "bin/agy"), 0o755); };
  // one that never answered is not signed in
  await program("not JSON");
  expect(await told(agy, null)).toMatchObject([[placeOf("antigravity", "cli"), "Antigravity", {}, null]]);
  await program(JSON.stringify(usage));
  const asked: unknown[] = [];
  expect((await told(agy, null, asked)).map((account) => (account as unknown[])[3])).toEqual([{ name: "me@example.com", plan: null, extra: null, windows: [{ span: "session", of: null, used: .25, resets: RESETS }, { span: "week", of: "Opus", used: .5, resets: null }] }]);
  expect(asked).toEqual([]);
  await program("not JSON");
  await expect(told(agy, null)).rejects.toThrow("did not answer");
  await write(".gemini/antigravity-cli/settings.json", { modelProvider: "gemini" });
  expect(await agy.accounts()).toEqual([]);
});

there("OpenCode: the key and the console's sign-in it uses, not one of before nor one of another console", async () => {
  const answer = { usage: { rolling: { percent: 30, resetsAt: "2027-01-01T00:00:00Z" }, monthly: { percent: 5 } } }, folder = join(home, ".local/share/opencode"), asked: unknown[] = [];
  const read = { plan: "Go", extra: null, windows: [{ span: "session", of: null, used: .3, resets: RESETS }, { span: "month", of: null, used: .05, resets: null }] };
  await write(".local/share/opencode/auth.json", { opencode: { type: "api", key: "old" } });
  expect(await told(opencode, answer)).toEqual([[placeOf("opencode", folder), "OpenCode Go", { key: "old" }, read]]);
  // a key without the plan is no account
  expect((await told(opencode, refused)).map((account) => (account as unknown[])[3])).toEqual([null]);
  const [before] = await opencode.accounts();
  await write(".local/share/opencode/auth.json", { opencode: { type: "api", key: "new" } });
  expect(await before!.key()).toEqual({ none: "signed_out" });
  // wherever its database is, it is known by the folder
  process.env["OPENCODE_DB"] = join(home, "other/store.db");
  expect((await opencode.accounts()).map(({ ids }) => ids)).toEqual([[placeOf("opencode", folder)]]);
  delete process.env["OPENCODE_DB"];
  const signIn = (server?: string): string => JSON.stringify({ type: "oauth", access: "console", expires: RESETS * 10, metadata: { accountID: "me", orgID: "team", email: "me@example.com", server } });
  database(".local/share/opencode/opencode.db", "CREATE TABLE session_v2 (id TEXT)", "CREATE TABLE credential (id TEXT, integration_id TEXT, label TEXT, active INTEGER, value TEXT, time_created INTEGER)", `INSERT INTO credential VALUES ('a', 'opencode', NULL, 1, '${signIn()}', 1)`);
  expect(await told(opencode, answer, asked)).toEqual([["opencode:me__team", "me@example.com", { key: "console" }, read]]);
  expect(asked).toEqual([["https://opencode.ai/zen/go/v1/usage", { "x-opencode-org-id": "team" }]]);
  database(".local/share/opencode/opencode.db", `UPDATE credential SET value = '${signIn("https://console.elsewhere.example")}'`);
  asked.length = 0;
  expect((await told(opencode, answer, asked)).map((account) => (account as unknown[])[3])).toEqual([{ plan: null, windows: [], extra: null }]);
  expect(asked).toEqual([]);
});

there("Claude and Codex: by every name they may have been hidden by", async () => {
  await write(".claude.json", { oauthAccount: { accountUuid: "me", emailAddress: "me@example.com" }, more: "x".repeat(1 << 20) });
  // a folder without a key is nobody's
  await write(".claude/.credentials.json", {});
  expect(await claude.accounts()).toEqual([]);
  await write(".claude/.credentials.json", { claudeAiOauth: { accessToken: "key" } });
  expect((await claude.accounts()).map(({ ids, renew }) => [ids, renew])).toEqual([[["claude:me", placeOf("claude", "default")], placeOf("claude", "default")]]);
  const tokens = { access_token: token({ "https://api.openai.com/auth": { chatgpt_user_id: "u", chatgpt_account_id: "w" } }), account_id: "" };
  await write(".codex/auth.json", { tokens });
  await write(".codex-two/auth.json", { tokens: { access_token: "same", account_id: "w" } });
  await write(".codex-work/auth.json", { tokens: { access_token: "same", account_id: "w" } });
  expect((await codex.accounts()).map(({ ids }) => ids)).toEqual([["codex:u__w", "codex:w"], [placeOf("codex", join(home, ".codex-two")), "codex:w", placeOf("codex", join(home, ".codex-work"))]]);
});

it("Codex: how often its limit may be started anew, also where it does not say until when", async () => {
  const usage = { plan_type: "pro", rate_limit_reset_credits: { available_count: "2" }, credits: { unlimited: true } }, ask = (more: () => unknown): Ask => async (url) => await Promise.resolve(url.endsWith("/usage") ? usage : more());
  const account = { ids: [], name: "me", workspace: null };
  expect(await codex.read(ask(() => ({ credits: [{ status: "available", expires_at: "2027-02-01T00:00:00Z" }, { status: "used", expires_at: "2026-01-01T00:00:00Z" }, { status: "available", expires_at: "2027-01-01T00:00:00Z" }] })), account))
    .toMatchObject({ spare: { count: 2, ends: RESETS }, extra: { unlimited: true } });
  expect(await codex.read(ask(() => { throw refused; }), account)).toMatchObject({ spare: { count: 2, ends: null } });
  expect(await codex.read(ask(() => ({ credits: null })), account)).toMatchObject({ spare: { count: 2, ends: null } });
  const none = { plan_type: "pro", rate_limit: { primary_window: { used_percent: 50, limit_window_seconds: 0 }, secondary_window: { used_percent: 20, limit_window_seconds: 604_800 } }, rate_limit_reset_credits: { available_count: 0 } };
  expect(await codex.read(async () => await Promise.resolve(none), account)).toMatchObject({ windows: [{ span: "week", used: .2 }], spare: { count: 0, ends: null } });
});

it("reads a key from the next place that has it where the first is locked", async () => {
  const at = (id: string, key: Awaited<ReturnType<Account["key"]>>): Account => ({ ids: [id], name: "me", workspace: null, key: async () => await Promise.resolve(key) });
  const all = eachKey([["same", at("one", { none: "locked" })], ["same", at("two", { key: "two" })], ["same", at("three", { key: "three" })]]);
  expect(all.map(({ ids }) => ids)).toEqual([["one", "two", "three"]]);
  expect(await all[0]!.key()).toEqual({ key: "two" });
  // and it is signed in to again where any of them can be
  expect(eachKey([["same", at("one", { none: "locked" })], ["same", { ...at("two", { key: "two" }), renew: "two" }]])[0]!.renew).toBe("two");
});

there("waits for no program that does not end, also where it does not listen", async () => {
  await Bun.write(join(home, ".local/bin/stubborn"), "#!/bin/sh\ntrap '' TERM\nwhile :; do sleep .1; done\n");
  chmodSync(join(home, ".local/bin/stubborn"), 0o755);
  const began = Date.now();
  expect(await run(["stubborn"], 100)).toBeNull();
  expect(Date.now() - began).toBeLessThan(4_000);
  // nor for what it started, and tells it no key that is not its own
  await Bun.write(join(home, ".local/bin/stubborn"), "#!/bin/sh\nsleep 30 &\n");
  expect(await run(["stubborn"], 100)).toBeNull();
  expect(Date.now() - began).toBeLessThan(8_000);
  process.env["SOME_API_KEY"] = "secret";
  await Bun.write(join(home, ".local/bin/stubborn"), "#!/bin/sh\necho \"$HOME:$SOME_API_KEY\"\n");
  expect(await run(["stubborn"])).toBe(`${home}:`);
  delete process.env["SOME_API_KEY"];
});
