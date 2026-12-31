import { afterAll, afterEach, beforeAll, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { limits as codex } from "../agents/codex/limits.ts";
import { placeOf } from "../agents/homes.ts";
import { createNext } from "./index.ts";
import { Limits } from "./limits.ts";
import { List } from "./list.ts";
import type { Runtime } from "./runtime.ts";

const home = mkdtempSync(join(os.homedir(), ".next-limits-")), state = join(home, "ovis");
const kept = { ...process.env };
const HOUR = 3_600_000, real = Date.now;
let later = 0;

/** What was asked: whose key, which address or what the hub was given; and what is answered. */
let asked: string[] = [], answers: (url: string) => Response = () => Response.json({});
const maker = spyOn(globalThis, "fetch").mockImplementation((async (url: string, { headers, body }: { headers: Record<string, string>; body?: string }) => {
  asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${body ?? url}`);
  return answers(url);
}) as typeof fetch);
const now = spyOn(Date, "now").mockImplementation(() => real() + later);

const write = (name: string, value: unknown): Promise<number> => Bun.write(join(home, name), JSON.stringify(value));
const token = (claims: unknown): string => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const claude = async (folder: string, id: string, email: string, key: string, expiresAt = Date.now() + HOUR): Promise<void> => {
  await write(folder === ".claude" ? ".claude.json" : `${folder}/.claude.json`, { oauthAccount: { accountUuid: id, emailAddress: email } });
  await write(`${folder}/.credentials.json`, { claudeAiOauth: { accessToken: key, expiresAt } });
};
/** What is known after the makers have answered. */
async function read(limits: Limits): Promise<string[]> {
  return (await limits.whole()).map(({ id, windows, problem }) => [id, ...windows.map(({ span, of, used }) => [span, of, used].filter((part) => part !== null).join(" ")), ...problem ? [problem] : []].join(", ")).sort();
}

beforeAll(() => { mkdirSync(state); process.env["HOME"] = process.env["USERPROFILE"] = home; for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR", "OPENCODE_DB", "OPENCODE_API_KEY", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTIGRAVITY_APP_DATA_DIR"]) delete process.env[name]; });
afterEach(() => { asked = []; later = 0; rmSync(join(state, "next-limits.json"), { force: true }); });
afterAll(() => { for (const spy of [maker, now]) spy.mockRestore(); Object.assign(process.env, kept); rmSync(home, { recursive: true }); });

const USAGE = { five_hour: { utilization: 25, resets_at: "2027-01-01T00:00:00Z" }, seven_day: { utilization: 60, resets_at: null }, limits: [{ kind: "weekly_all", percent: 60 }, { kind: "weekly_scoped", group: "weekly", percent: 5, scope: { model: { display_name: "Fable" } } }, { kind: "weekly_scoped", percent: 9 }] };
const OTHER = { rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_at: 1_800_000_000 }, secondary_window: { used_percent: 10, limit_window_seconds: 604_800 } }, plan_type: "pro" };
// on macOS the keychain of whoever runs this would be asked
const there = it.skipIf(process.platform === "darwin");

it("sends the key of Devin in what is asked alone, as its maker looks for it there", async () => {
  await Bun.write(join(home, ".local/share/devin/credentials.toml"), 'windsurf_api_key = "key-devin"\n');
  const sent: { url: string; headers: Record<string, string>; body: string }[] = [], before = maker.getMockImplementation()!;
  maker.mockImplementation((async (url: string, { headers, body }: { headers: Record<string, string>; body: string }) => {
    sent.push({ url, headers, body });
    return Response.json({ userStatus: { email: "me@example.com", userId: "u1", planStatus: { planInfo: { planName: "Pro" }, dailyQuotaRemainingPercent: 75, dailyQuotaResetAtUnix: 1_800_000_000 } } });
  }) as unknown as typeof fetch);
  try {
    expect((await new Limits(state, () => new Set()).whole()).map(({ agent, account, plan, windows }) => [agent, account, plan, windows.map(({ span, used }) => [span, used])])).toEqual([["devin", "me@example.com", "Pro", [["day", 0.25]]]]);
    expect(sent.map(({ url, headers, body }) => [url, "authorization" in headers, JSON.parse(body).metadata.apiKey])).toEqual([["https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus", false, "key-devin"]]);
  } finally { maker.mockImplementation(before); rmSync(join(home, ".local"), { recursive: true }); }
});

there("reads each account that is signed in here, not a hidden one, and not again before five minutes are over", async () => {
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  await claude(".claude-work", "two", "two@example.com", "key-two");
  await claude(".claude-old", "three", "three@example.com", "key-three", Date.now() - 1);
  const codex = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: codex, account_id: "shop" } });
  answers = (url) => Response.json(url.includes("anthropic") ? USAGE : OTHER);
  const hidden = new Set(["claude:two"]), sorted: string[] = [], limits = new Limits(state, () => hidden, () => sorted);
  const all = ["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05", "claude|three@example.com|, signed_out", "codex|me@example.com|shop, session 0.4, week 0.1"];
  expect(await read(limits)).toEqual(all);
  expect(asked.map((ask) => ask.split(" ")[0]!).sort()).toEqual(["key-one", codex].sort());
  expect(limits.now().flatMap(({ renew }) => renew ?? [])).toEqual(["claude:three"]);
  expect(limits.now().find(({ agent }) => agent === "codex")).toMatchObject({ plan: "pro", windows: [{ resets: 1_800_000_000_000 }, { resets: null }] });

  asked = [];
  later = 2 * 60_000;
  expect(await read(limits)).toEqual(all);
  expect(asked).toEqual([]);
  // in the order somebody chose, the others after them as they were
  expect(limits.now().map(({ agent }) => agent)).toEqual(["claude", "claude", "codex"]);
  sorted.push("claude:gone", "codex:me__shop", "claude:three");
  expect(limits.now().map(({ account }) => account)).toEqual(["me@example.com", "three@example.com", "one@example.com"]);
  // hidden now, it is gone at once; and with all of them off nobody is asked
  hidden.add("claude:one");
  expect(limits.now().map(({ id }) => id)).not.toContain("claude|one@example.com|");
  expect(await read(new Limits(state, () => null))).toEqual([]);
  expect(asked).toEqual([]);
});

there("keeps the last numbers when the maker does not answer, and waits as long as it says", async () => {
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => Response.json(USAGE);
  const limits = new Limits(state, () => new Set(["claude:two", "claude:three", "codex:me__shop"]));
  await read(limits);
  answers = () => new Response("", { status: 429, headers: { "retry-after": new Date(real() + 16 * 60_000).toUTCString() } });
  later = 6 * 60_000;
  expect(await read(limits)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05, slow_down"]);
  asked = [];
  later = 15 * 60_000;
  await read(limits);
  expect(asked).toEqual([]);
  later = 17 * 60_000;
  await read(limits);
  expect(asked).toHaveLength(1);
});

there("asks at once for somebody who wants to know now, but not whom it asked a moment ago or who wants to hear no more", async () => {
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => Response.json(USAGE);
  const limits = new Limits(state, () => new Set(["claude:two", "claude:three", "codex:me__shop"]));
  // it waits for what the maker says
  await limits.again();
  expect(limits.now()).toMatchObject([{ account: "one@example.com", problem: null }]);
  await limits.again();
  expect(asked).toHaveLength(1);
  later = 31_000;
  answers = () => new Response("", { status: 429, headers: { "retry-after": "600" } });
  // two people at once are one question
  await Promise.all([limits.again(), limits.again()]);
  expect(asked).toHaveLength(2);
  later = 5 * 60_000;
  await limits.again();
  expect(asked).toHaveLength(2);
  // one that has trouble itself may say how long as well
  later = 11 * 60_000;
  answers = () => new Response("", { status: 503, headers: { "retry-after": "600" } });
  await limits.again();
  later = 16 * 60_000;
  await limits.again();
  expect(asked).toHaveLength(3);
  later = 22 * 60_000;
  answers = () => Response.json(USAGE);
  await limits.again();
  expect(asked).toHaveLength(4);
  expect(limits.now()).toMatchObject([{ problem: null }]);
});

there("shows what the status line said last while the maker does not answer, and no longer than that", async () => {
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  const limits = new Limits(state, () => new Set(["claude:two", "claude:three", "codex:me__shop"])), all = "claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05";
  answers = () => Response.json(USAGE);
  expect(await read(limits)).toEqual([all]);
  answers = () => new Response("", { status: 503 });
  later = 6 * 60_000;
  expect(await read(limits)).toEqual([`${all}, down`]);
  // it is of now, as the file is written now
  const line = (id: string): Promise<number> => write(".herdr/statusline-last.json", { rate_limits: { five_hour: { used_percentage: 90, resets_at: (Date.now() + HOUR) / 1000 } }, _herdr: { account: { id } } });
  await line("another");
  later = 8 * 60_000;
  expect(await read(limits)).toEqual([`${all}, down`]);
  await line("one");
  later = 10 * 60_000;
  // the file's own time is the real one, which is behind the later one of this test
  utimesSync(join(home, ".herdr/statusline-last.json"), Date.now() / 1000, Date.now() / 1000);
  expect(await read(limits)).toEqual(["claude|one@example.com|, session 0.9, week 0.6, week Fable 0.05"]);
  // the week is not newer than it was; without the line, down shows again without stepping back to older numbers
  expect(limits.now()[0]!.windows.map(({ span, read }) => [span, (read ?? Infinity) < limits.now()[0]!.read!])).toEqual([["session", false], ["week", true], ["week", true]]);
  rmSync(join(home, ".herdr"), { recursive: true });
  later = 12 * 60_000;
  expect(await read(limits)).toEqual(["claude|one@example.com|, session 0.9, week 0.6, week Fable 0.05, down"]);
  answers = () => Response.json(USAGE);
  later = 18 * 60_000;
  expect(await read(limits)).toEqual([all]);
});

there("where nobody turned it on or off for all devices, tells a device that shows it, no other, and the log how it stands", async () => {
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => Response.json(USAGE);
  let on: boolean | null = null;
  const said: string[] = [], log = spyOn(console, "warn").mockImplementation((text: string) => { said.push(text); });
  const none = (): never => { throw new Error("only the list is read"); };
  const runtime: Runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none };
  const next = createNext(runtime, state, { usage: () => on, hidden: () => new Set(["claude:two", "claude:three", "codex:me__shop"]), order: () => [], kept: [], run: () => undefined, access: () => null, finish: () => undefined, typed: () => {}, seen: () => {}, mute: () => {}, muted: () => false, server: () => undefined, others: () => [], ask: async () => new Response(null, { status: 404 }) });
  /** The accounts that are told within `ms`. */
  const told = async (path: string, ms: number): Promise<string[]> => {
    const reader = (await next.fetch(new Request(`http://pc${path}`)))!.body!.getReader(), over = Bun.sleep(ms).then(() => null);
    const names = new Set<string>();
    for (let part; (part = await Promise.race([reader.read(), over])) && !part.done && names.size === 0;) for (const [, name] of new TextDecoder().decode(part.value).matchAll(/"kind":"limit".*?"account":"([^"]+)"/g)) names.add(name!);
    await reader.cancel();
    return [...names];
  };
  try {
    expect(await told("/v1/events", 1_500)).toEqual([]);
    expect(asked).toEqual([]);
    expect(said.join()).toContain("none is read");
    expect(await told("/v1/events?usage", 8_000)).toContain("one@example.com");
    expect(said.join()).toContain("on this PC");
    expect(said.join()).not.toContain("example.com");
    // said for all: it holds for each
    on = true;
    expect(await told("/v1/events", 8_000)).toContain("one@example.com");
    on = false;
    expect(await told("/v1/events?usage", 1_500)).toEqual([]);
    // of what goes away a device without them hears no name either
    on = null;
    const quiet = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
    let heard = "";
    const listening = (async () => { for (let part; !(part = await quiet.read()).done;) heard += new TextDecoder().decode(part.value); })();
    expect(await told("/v1/events?usage", 8_000)).toContain("one@example.com");
    await Bun.sleep(1_500);
    expect(heard).toContain('"type":"change"');
    expect(heard).not.toContain("example.com");
    // turned on for all, it comes to who is there already
    on = true;
    for (let tries = 0; tries < 80 && !heard.includes("one@example.com"); tries += 1) await Bun.sleep(100);
    expect(heard).toContain("one@example.com");
    await quiet.cancel();
    await listening;
  } finally { log.mockRestore(); }
}, 30_000);

there("has the hub ask where this PC cannot, one account once, and stops at a refused key", async () => {
  for (const name of [".claude", ".claude-work", ".claude-old", ".codex"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "One@example.com", "key-one", Date.now() - 1);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "claude:cliproxy:before.json": ["index:claude:7"] }, keys: ["claude:cliproxy:before.json"], blind: false });
  const files: Record<string, unknown>[] = [
    { provider: "claude", auth_index: "1", name: "one.json", email: "one@example.com" }, { provider: "codex", auth_index: "2", name: "two.json", email: "two@example.com", id_token: { chatgpt_account_id: "shop" } },
    { provider: "claude", auth_index: "3", name: "off.json", disabled: true }, { provider: "gemini", auth_index: "4" }, { provider: "claude", auth_index: "7", name: "now.json", email: "hidden@example.com" },
  ];
  // the hub's calls go out side by side: what each one asks is in its own body
  maker.mockImplementation((async (url: string, { headers, body }: { headers: Record<string, string>; body?: string }) => {
    asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${body ?? url}`);
    return Response.json(body ? { status_code: 200, body: JSON.stringify(body.includes("anthropic") ? USAGE : OTHER) } : { files });
  }) as typeof fetch);
  const hidden = (): Set<string> => new Set(["claude:cliproxy:before.json"]);
  expect(await read(new Limits(state, hidden))).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05", "codex|two@example.com|shop, session 0.4, week 0.1"]);
  expect(asked.every((ask) => ask.startsWith("hub-key "))).toBe(true);
  expect(asked.filter((ask) => ask.includes('"auth_index":"7"'))).toEqual([]);
  expect(asked.find((ask) => ask.includes('"auth_index":"2"'))).toContain('"chatgpt-account-id":"shop","authorization":"Bearer $TOKEN$"');

  // which account a hidden one was is lost: it may be any
  asked = [];
  rmSync(join(state, "next-limits.json"), { force: true });
  expect(await read(new Limits(state, () => new Set(["claude:cliproxy:before.json", "codex:cliproxy:gone.json"])))).toEqual(["claude|one@example.com|, signed_out"]);
  expect(asked).toEqual([]);

  // hidden by its workspace, whatever else it is called now
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "codex:cliproxy:before.json": [JSON.stringify(["codex", JSON.stringify(["two@example.com", "shop"])])] }, keys: ["codex:cliproxy:before.json"], blind: false });
  expect(await read(new Limits(state, () => new Set(["codex:cliproxy:before.json"])))).toEqual(["hidden", "one"].map((name) => `claude|${name}@example.com|, session 0.25, week 0.6, week Fable 0.05`));
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "claude:cliproxy:before.json": ["index:claude:7"] }, keys: ["claude:cliproxy:before.json"], blind: false });

  // what a maker says of when to ask again comes through the hub too
  asked = [];
  rmSync(join(state, "next-limits.json"), { force: true });
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (body) asked.push(body);
    return Response.json(body ? { status_code: 429, body: "", header: { "Retry-After": ["3600"] } } : { files: files.slice(1, 2) });
  }) as typeof fetch);
  const waiting = new Limits(state, hidden);
  expect(await read(waiting)).toEqual(["claude|one@example.com|, signed_out", "codex|two@example.com|shop, slow_down"]);
  later = 50 * 60_000;
  await waiting.again();
  expect(asked).toHaveLength(1);
  // another hub, which does not answer, has not those accounts
  later = 70 * 60_000;
  await write("ovis/cliproxy.json", { url: "http://other", management_key: "hub-key" });
  maker.mockImplementation((async () => { throw new Error("offline"); }) as unknown as typeof fetch);
  expect(await read(waiting)).toEqual(["claude|one@example.com|, signed_out"]);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  later = 0;

  maker.mockImplementation((async (url: string) => { asked.push(url); return new Response("", { status: 401 }); }) as unknown as typeof fetch);
  asked = [];
  const limits = new Limits(state, hidden);
  await read(limits);
  later = 10 * 60_000;
  await read(limits);
  expect(asked).toEqual(["http://hub/v8/management/credentials"]);
});

there("leaves a maker alone also after an account was hidden, and gives nobody the numbers of somebody else", async () => {
  for (const name of [".codex", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  maker.mockImplementation((async (url: string, { headers }: { headers: Record<string, string> }) => { asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${url}`); return answers(url); }) as typeof fetch);
  const hidden = new Set<string>(), limits = new Limits(state, () => hidden), all = "claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05";
  answers = () => Response.json(USAGE);
  expect(await read(limits)).toEqual([all]);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "3600" } });
  later = 6 * 60_000;
  expect(await read(limits)).toEqual([`${all}, slow_down`]);
  hidden.add("claude:one");
  later = 8 * 60_000;
  expect(await read(limits)).toEqual([]);
  hidden.clear();
  later = 10 * 60_000;
  await limits.again();
  expect(asked).toHaveLength(2);
  // the same address, and another account
  answers = () => new Response("", { status: 500 });
  await claude(".claude", "new", "one@example.com", "key-new");
  later = 12 * 60_000;
  expect(await read(limits)).toEqual(["claude|one@example.com|, down"]);
  expect(asked.at(-1)).toStartWith("key-new ");
  // and one that is known by its key alone
  answers = () => new Response("", { status: 429, headers: { "retry-after": "3600" } });
  for (const key of ["key-a", "key-b"]) {
    await write(".grok/auth.json", { place: { key } });
    later += 2 * 60_000;
    await read(limits);
    expect(asked.at(-1)).toStartWith(`${key} `);
  }
  rmSync(join(home, ".grok"), { recursive: true });
});

there("asks nobody to sign in again where Claude's maker refuses the numbers of a sign-in that holds, as a company's", async () => {
  for (const name of [".codex", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  const codex = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: codex, account_id: "shop" } });
  let said = "Your organization does not allow this";
  maker.mockImplementation((async () => Response.json({ error: { message: said } }, { status: 403 })) as unknown as typeof fetch);
  const now = async (): Promise<unknown> => { const limits = new Limits(state, () => new Set()); return [await read(limits), limits.now().flatMap(({ agent, renew }) => renew ? [agent] : [])]; };
  expect(await now()).toEqual([["claude|one@example.com|, failed", "codex|me@example.com|shop, signed_out"], ["codex"]]);
  said = "OAuth token has been revoked. Please obtain a new token or refresh your existing token.";
  expect(await now()).toEqual([["claude|one@example.com|, signed_out", "codex|me@example.com|shop, signed_out"], ["claude", "codex"]]);
});

there("uses no key that was hidden while it was read, and the one that Codex has now", async () => {
  for (const name of [".claude", ".claude-work", ".claude-old", ".claude.json", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  // it says no more than the workspace
  const of = (key: string): string => token({ key, "https://api.openai.com/auth": { chatgpt_account_id: "team" } });
  const sign = (key: string): Promise<number> => write(".codex/auth.json", { tokens: { access_token: of(key) } });
  await sign("first");
  const [account] = await codex.accounts();
  await sign("second");
  expect(await account!.key()).toEqual({ key: of("second") });
  await write(".codex/auth.json", { tokens: { access_token: of("other"), id_token: token({ email: "other@example.com" }) } });
  expect(await account!.key()).toEqual({ none: "signed_out" });
  await sign("second");
  maker.mockImplementation((async (url: string) => { asked.push(url); return Response.json(OTHER); }) as unknown as typeof fetch);
  let looks = 0;
  await read(new Limits(state, () => new Set(looks++ < 5 ? [] : ["codex:team"])));
  // the last look is after the key was read
  expect([asked, looks > 5]).toEqual([[], true]);
  expect(await read(new Limits(state, () => new Set()))).toEqual([expect.stringMatching(/^codex\|.*\|team, session 0\.4, week 0\.1$/)]);
});

there("tells two keys without a name at one place apart, and knows a hidden one at another place", async () => {
  for (const name of [".codex", ".claude", ".claude.json"]) rmSync(join(home, name), { recursive: true, force: true });
  const sign = (folder: string, key: string): Promise<number> => write(`${folder}/auth.json`, { tokens: { access_token: token({ key, "https://api.openai.com/auth": { chatgpt_account_id: "team" } }) } });
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as unknown as typeof fetch);
  const hidden = new Set<string>(), limits = new Limits(state, () => hidden), of = (folder: string): string => `codex|${join(home, folder).toLowerCase()}|team`;
  answers = () => Response.json(OTHER);
  await sign(".codex", "mine");
  expect(await read(limits)).toEqual([`${of(".codex")}, session 0.4, week 0.1`]);
  answers = () => new Response("", { status: 500 });
  await sign(".codex", "yours");
  later = 2 * 60_000;
  expect(await read(limits)).toEqual([`${of(".codex")}, down`]);
  hidden.add(placeOf("codex", join(home, ".codex")));
  later = 4 * 60_000;
  expect(await read(limits)).toEqual([]);
  asked = [];
  rmSync(join(home, ".codex"), { recursive: true });
  await sign(".codex-b", "yours");
  later = 6 * 60_000;
  expect(await read(limits)).toEqual([]);
  expect(asked).toEqual([]);
});

there("keeps the last numbers and quiet time over a restart by digest only, and asks nobody before the time", async () => {
  for (const name of [".codex", ".codex-b", ".claude", ".claude.json", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  maker.mockImplementation((async (url: string, { headers }: { headers: Record<string, string> }) => { asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${url}`); return answers(url); }) as typeof fetch);
  answers = () => Response.json(USAGE);
  const all = "claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05";
  const first = new Limits(state, () => new Set());
  expect(await read(first)).toEqual([all]);
  const readAt = first.now()[0]!.read!;
  // persisted file has mode 0600 and holds no address, account id or key
  const savedPath = join(state, "next-limits.json"), raw = readFileSync(savedPath, "utf8");
  // Windows keeps no such mode
  if (process.platform !== "win32") expect(statSync(savedPath).mode & 0o777).toBe(0o600);
  for (const secret of ["one@example.com", "key-one", "claude:one", "http://"]) expect(raw).not.toContain(secret);

  // restart within FRESH_MS: serves saved numbers without asking
  asked = [];
  later = 2 * 60_000;
  const second = new Limits(state, () => new Set());
  expect(await read(second)).toEqual([all]);
  expect(second.now()[0]!.read).toBe(readAt);
  expect(asked).toEqual([]);

  // restart after FRESH_MS, maker answers 429: numbers and age stand there, quiet time is saved
  later = 6 * 60_000;
  answers = () => new Response("", { status: 429, headers: { "retry-after": "900" } });
  const third = new Limits(state, () => new Set());
  expect(await read(third)).toEqual([`${all}, slow_down`]);
  expect(third.now()[0]).toMatchObject({ read: readAt, problem: "slow_down" });
  expect(Math.abs(third.now()[0]!.until! - (Date.now() + 900_000))).toBeLessThan(2_000);
  expect(asked).toHaveLength(1);

  // restart before retry-after expires: asks nobody (not even on Refresh)
  asked = [];
  later = 12 * 60_000;
  const fourth = new Limits(state, () => new Set());
  expect(await read(fourth)).toEqual([`${all}, slow_down`]);
  await fourth.again();
  expect(fourth.now()[0]).toMatchObject({ read: readAt, problem: "slow_down" });
  expect(asked).toEqual([]);

  // after retry-after expires: asks again and recovers
  later = 22 * 60_000;
  answers = () => Response.json(USAGE);
  expect(await read(fourth)).toEqual([all]);
  expect(asked).toHaveLength(1);

  // another owner at the same address does not inherit the saved numbers or wait
  await claude(".claude", "other", "one@example.com", "key-other");
  answers = () => new Response("", { status: 500 });
  later = 23 * 60_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, down"]);
});

there("tells hub resting, sign-in refused, unknown unavailable, hub down, and passive hub quota signals apart", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b"]) rmSync(join(home, name), { recursive: true, force: true });
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: {}, keys: [], blind: false });
  const retryAt = new Date(Date.now() + 2 * HOUR).toISOString(), observed = new Date(Date.now() - 2 * 60_000).toISOString();
  const futureSec = String(Math.floor((Date.now() + 3 * HOUR) / 1000)), futureWeek = String(Math.floor((Date.now() + 24 * HOUR) / 1000)), pastSec = String(Math.floor((Date.now() - 5 * 60_000) / 1000));
  const files: Record<string, unknown>[] = [
    // resting on quota, still readable through /requests/api-call
    { provider: "claude", auth_index: "1", name: "rest.json", email: "rest@example.com", unavailable: true, status: "error", status_message: "quota exhausted", next_retry_after: retryAt, cooldowns: [{ scope: "credential", reason: "credential_quota", retry_at: retryAt }] },
    // resting on quota, api-call fails -> falls back to hub's passive quota.signals while staying resting; 1.05 clamps to 1 (not 1%) and expired 5h stays
    { provider: "claude", auth_index: "2", name: "rest-sig.json", email: "rest-sig@example.com", unavailable: true, cooldowns: [{ scope: "credential", reason: "quota", retry_at: retryAt }], quota: { observed_at: observed, signals: { "Anthropic-Ratelimit-Unified-5h-Utilization": "1.05", "Anthropic-Ratelimit-Unified-5h-Reset": pastSec, "Anthropic-Ratelimit-Unified-7d-Utilization": "0.53", "Anthropic-Ratelimit-Unified-7d-Reset": futureWeek } } },
    // codex passive quota.signals stand in when api-call fails with 503; a 0-minute window is left out
    { provider: "codex", auth_index: "3", name: "codex-sig.json", email: "codex-sig@example.com", quota: { observed_at: observed, signals: { "X-Codex-Plan-Type": "pro", "X-Codex-Primary-Used-Percent": "42", "X-Codex-Primary-Window-Minutes": "300", "X-Codex-Primary-Reset-At": futureSec, "X-Codex-Secondary-Used-Percent": "18", "X-Codex-Secondary-Window-Minutes": "10080" } } },
    // sign-in refused in hub: do not call api-call
    { provider: "claude", auth_index: "4", name: "auth.json", email: "auth@example.com", unavailable: true, status_message: "unauthorized (refresh token invalid)", cooldowns: [{ scope: "credential", reason: "unauthorized", retry_at: retryAt }] },
    // unavailable with no known reason: do not fabricate a cause
    { provider: "claude", auth_index: "5", name: "mystery.json", email: "mystery@example.com", unavailable: true, status_message: "", cooldowns: [] },
    // hidden hub account: must not reappear when hub is down at startup
    { provider: "claude", auth_index: "6", name: "secret.json", email: "secret@example.com" },
  ];
  const calls: string[] = [];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (!body) return Response.json({ files });
    const { auth_index } = JSON.parse(body) as { auth_index: string };
    calls.push(auth_index);
    if (auth_index === "1") return Response.json({ status_code: 200, body: JSON.stringify({ five_hour: { utilization: 100, resets_at: "2027-01-01T00:00:00Z" }, seven_day: { utilization: 70, resets_at: null } }) });
    if (auth_index === "2") return Response.json({ status_code: 429, body: "" });
    if (auth_index === "3") return Response.json({ status_code: 503, body: "" });
    if (auth_index === "5") return new Response("upstream error", { status: 502 });
    return Response.json({ status_code: 401, body: "" });
  }) as typeof fetch);

  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "claude:cliproxy:secret.json": ["email:claude:secret@example.com"] }, keys: ["claude:cliproxy:secret.json"], blind: false });
  const hidden = () => new Set(["claude:cliproxy:secret.json"]);
  const limits = new Limits(state, hidden);
  expect(await read(limits)).toEqual([
    "claude|auth@example.com|, hub_signed_out",
    "claude|mystery@example.com|, hub",
    "claude|rest-sig@example.com|, session 1, week 0.53, resting",
    "claude|rest@example.com|, session 1, week 0.7, resting",
    "codex|codex-sig@example.com|, session 0.42, week 0.18",
  ]);
  expect(calls.sort()).toEqual(["1", "2", "3", "5"]);
  expect(limits.now().find(({ account }) => account === "rest@example.com")).toMatchObject({ problem: "resting", until: Date.parse(retryAt) });
  expect(limits.now().find(({ account }) => account === "rest-sig@example.com")).toMatchObject({ problem: "resting", until: Date.parse(retryAt), windows: [{ span: "session", used: 1, resets: Number(pastSec) * 1000 }, { span: "week", used: 0.53 }] });
  expect(limits.now().find(({ account }) => account === "codex-sig@example.com")).toMatchObject({ plan: "pro", problem: null });

  // when the stand-in source goes quiet and the maker answers 429, previous stand-in numbers stay in memory and on disk
  later = 6 * 60_000;
  files[2] = { provider: "codex", auth_index: "3", name: "codex-sig.json", email: "codex-sig@example.com", quota: null };
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (!body) return Response.json({ files });
    const { auth_index } = JSON.parse(body) as { auth_index: string };
    if (auth_index === "3") return Response.json({ status_code: 429, body: "", header: { "Retry-After": ["900"] } });
    if (auth_index === "1") return Response.json({ status_code: 200, body: JSON.stringify({ five_hour: { utilization: 100, resets_at: "2027-01-01T00:00:00Z" }, seven_day: { utilization: 70, resets_at: null } }) });
    if (auth_index === "2") return Response.json({ status_code: 429, body: "" });
    if (auth_index === "5") return new Response("upstream error", { status: 502 });
    return Response.json({ status_code: 401, body: "" });
  }) as typeof fetch);
  expect(await read(limits)).toContain("codex|codex-sig@example.com|, session 0.42, week 0.18, slow_down");

  // restart with the hub down from the start: persisted hub accounts still appear under a neutral name with hub_down, never hidden ones
  maker.mockImplementation((async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
  const atStartupDown = new Limits(state, hidden);
  const shownDown = (await atStartupDown.whole()).map(({ agent, account, windows, problem }) => [agent, account, windows.map(({ span, used }) => `${span} ${used}`), problem]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  expect(shownDown).toEqual([
    ["claude", "", ["session 1", "week 0.53"], "hub_down"],
    ["claude", "", ["session 1", "week 0.7"], "hub_down"],
    ["codex", "", ["session 0.42", "week 0.18"], "hub_down"],
  ]);

  // restart with the hub refusing the management key: own hub_refused problem, distinct from hub_down
  maker.mockImplementation((async () => new Response("", { status: 401 })) as unknown as typeof fetch);
  const atStartupRefused = new Limits(state, hidden);
  expect((await atStartupRefused.whole()).map(({ problem }) => problem)).toEqual(["hub_refused", "hub_refused", "hub_refused"]);

  // hub blip during a long 429 shows hub_down, then once hub answers again the earlier slow_down + until return without re-asking
  const afterBlipCalls: string[] = [];
  maker.mockImplementation((async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
  later = 9 * 60_000;
  expect(await read(limits)).toContain("codex|codex-sig@example.com|, session 0.42, week 0.18, hub_down");
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (!body) return Response.json({ files: [files[2]] });
    afterBlipCalls.push(body);
    return Response.json({ status_code: 200, body: JSON.stringify(OTHER) });
  }) as typeof fetch);
  later = 11 * 60_000;
  expect(await read(limits)).toEqual(["codex|codex-sig@example.com|, session 0.42, week 0.18, slow_down"]);
  expect(limits.now()[0]!.until).toBeGreaterThan(Date.now());
  expect(afterBlipCalls).toEqual([]);
  // placeholders from startup-down vanish with zero duplicates once the hub answers
  expect(await read(atStartupDown)).toEqual(["codex|codex-sig@example.com|, session 0.42, week 0.18, slow_down"]);

  // one slow api-call reports timeout on that account alone, not hub_down for all; 0-minute codex quota signal is dropped
  rmSync(join(state, "next-limits.json"), { force: true });
  later = 0;
  const pair = [
    { provider: "claude", auth_index: "10", name: "slow.json", email: "slow@example.com" },
    { provider: "codex", auth_index: "11", name: "fast.json", email: "fast@example.com", quota: { observed_at: new Date(Date.now() - 60_000).toISOString(), signals: { "X-Codex-Primary-Used-Percent": "50", "X-Codex-Primary-Window-Minutes": "0", "X-Codex-Secondary-Used-Percent": "20", "X-Codex-Secondary-Window-Minutes": "10080" } } },
  ];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (!body) return Response.json({ files: pair });
    const { auth_index } = JSON.parse(body) as { auth_index: string };
    if (auth_index === "10") throw new DOMException("timed out", "TimeoutError");
    return Response.json({ status_code: 503, body: "" });
  }) as typeof fetch);
  expect(await read(new Limits(state, () => new Set()))).toEqual([
    "claude|slow@example.com|, timeout",
    "codex|fast@example.com|, week 0.2",
  ]);
});

there("reads Codex's own rollout records passively when the maker does not answer or before polling again", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  const key = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop", chatgpt_account_id: "shop", chatgpt_user_id: "me" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: key, account_id: "shop" } });
  const resets = Math.floor((Date.now() + 2 * HOUR) / 1000), pastReset = Math.floor((Date.now() - 60_000) / 1000), weekResets = Math.floor((Date.now() + 48 * HOUR) / 1000);
  const big = "x".repeat(25_000);
  const rollout = async (name: string, lines: unknown[], offsetMs = 0): Promise<void> => {
    const file = join(home, `.codex/sessions/2026/12/26/${name}`);
    await Bun.write(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    const at = (Date.now() + offsetMs) / 1000;
    utimesSync(file, at, at);
  };
  // >20 KB first line with another workspace is skipped, non-openai is skipped, missing creator is skipped, null limits fall through
  await rollout("rollout-2026-12-26T05-05-00-other-big.jsonl", [
    { type: "session_meta", payload: { base_instructions: big, model_provider: "openai", creator_account_id: "other-shop" } },
    { timestamp: new Date(Date.now()).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 99, window_minutes: 300, resets_at: resets } } } },
  ], 5_000);
  await rollout("rollout-2026-12-26T05-04-00-non-openai.jsonl", [
    { type: "session_meta", payload: { model_provider: "proxy", creator_account_id: "shop", creator_user_id: "me" } },
    { timestamp: new Date(Date.now()).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 88, window_minutes: 300, resets_at: resets } } } },
  ], 4_000);
  await rollout("rollout-2026-12-26T05-03-00-no-creator.jsonl", [
    { type: "session_meta", payload: { model_provider: "openai" } },
    { timestamp: new Date(Date.now()).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 77, window_minutes: 300, resets_at: resets } } } },
  ], 3_000);
  await rollout("rollout-2026-12-26T05-02-00-empty.jsonl", [
    { type: "session_meta", payload: { model_provider: "openai", creator_account_id: "shop" } },
    { timestamp: new Date(Date.now()).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: null, secondary: null } } },
  ], 2_000);
  // >20 KB first line with positive match + expired primary window (stays!) + 0-minute window (dropped!)
  await rollout("rollout-2026-12-26T05-01-00-real.jsonl", [
    { type: "session_meta", payload: { base_instructions: big, model_provider: "openai", creator_account_id: "shop", creator_user_id: "me" } },
    { timestamp: new Date(Date.now()).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "zero", limit_name: "Zero", primary: { used_percent: 50, window_minutes: 0, resets_at: resets } } } },
    { timestamp: new Date(Date.now()).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 35, window_minutes: 300, resets_at: pastReset }, secondary: { used_percent: 12, window_minutes: 10080, resets_at: weekResets } } } },
  ], 1_000);

  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "600" } });
  const limits = new Limits(state, () => new Set());
  expect(await read(limits)).toEqual(["codex|me@example.com|shop, session 0.35, week 0.12"]);
  expect(limits.now()[0]!.windows[0]!.resets).toBe(pastReset * 1000);

  // after a real read, a fresher rollout skips an unnecessary usage API poll, and an expired window omitted by stand-in stays
  later = 11 * 60_000;
  answers = () => Response.json({ rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_at: pastReset }, secondary_window: { used_percent: 10, limit_window_seconds: 604_800, reset_at: weekResets } }, plan_type: "pro" });
  expect(await read(limits)).toEqual(["codex|me@example.com|shop, session 0.4, week 0.1"]);
  asked = [];
  later = 17 * 60_000;
  await rollout("rollout-2026-12-26T05-17-00-fresh.jsonl", [
    { type: "session_meta", payload: { model_provider: "openai", creator_account_id: "shop" } },
    { timestamp: new Date(Date.now() - 30_000).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: null, secondary: { used_percent: 15, window_minutes: 10080, resets_at: weekResets } } } },
  ], 0);
  expect(await read(limits)).toEqual(["codex|me@example.com|shop, week 0.15, session 0.4"]);
  expect(asked).toEqual([]);
});

there("keeps hidden Copilot accounts hidden over a restart, merges two servers on one folder, tolerates broken entries, and caps retry-after at a day", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".config/github-copilot", "ovis/cliproxy.json"]) rmSync(join(home, name), { recursive: true, force: true });
  // Item 8: anonymous Copilot sign-in gets login "Alice" on read, hidden as "copilot:alice", stays hidden after restart without asking
  await write(".config/github-copilot/apps.json", { "github.com:Iv1": { oauth_token: "cop-tok" } });
  const copilotBody = { copilot_plan: "business", login: "Alice", quota_reset_date: "2027-01-01", quota_snapshots: { premium_interactions: { entitlement: 300, percent_remaining: 25 } } };
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => Response.json(copilotBody);
  const first = new Limits(state, () => new Set());
  expect(await read(first)).toEqual([`copilot|github|1|${os.hostname()}, month Premium 0.75`]);
  const savedPath = join(state, "next-limits.json");
  expect(readFileSync(savedPath, "utf8")).not.toContain("alice");
  asked = [];
  later = 2 * 60_000;
  expect(await read(new Limits(state, () => new Set(["copilot:alice"])))).toEqual([]);
  expect(asked).toEqual([]);

  // Item 10: one broken entry in next-limits.json does not discard valid entries
  rmSync(join(home, ".config/github-copilot"), { recursive: true, force: true });
  rmSync(savedPath, { force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => Response.json(USAGE);
  later = 0;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  const rawSaved = JSON.parse(readFileSync(savedPath, "utf8")) as Record<string, unknown>;
  rawSaved["broken-entry"] = { whose: 123, windows: "not-an-array" };
  await Bun.write(savedPath, JSON.stringify(rawSaved));
  asked = [];
  later = 2 * 60_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  expect(asked).toEqual([]);

  // Item 9: two servers sharing one state folder keep both accounts and keep the newer reading (never overwrite newer with older)
  const codexKey = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: codexKey, account_id: "shop" } });
  later = 6 * 60_000;
  const serverB = new Limits(state, () => new Set());
  answers = (url) => Response.json(url.includes("anthropic") ? { five_hour: { utilization: 25, resets_at: "2027-01-01T00:00:00Z" } } : OTHER);
  await read(serverB);
  // serverA reads a newer Claude (80%) at t=12m and writes it to disk
  later = 12 * 60_000;
  const serverA = new Limits(state, () => new Set(["codex:me__shop"]));
  answers = () => Response.json({ five_hour: { utilization: 80, resets_at: "2027-01-01T00:00:00Z" } });
  await read(serverA);
  // serverB (still holding older Claude 25% in memory, while Claude fails on B and Codex succeeds) saves at t=13m -> disk keeps A's newer Claude 80% AND B's Codex 40%
  later = 13 * 60_000;
  answers = (url) => url.includes("anthropic") ? new Response("", { status: 500 }) : Response.json(OTHER);
  await read(serverB);
  asked = [];
  later = 14 * 60_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, session 0.8", "codex|me@example.com|shop, session 0.4, week 0.1"]);
  expect(asked).toEqual([]);

  // Item 11: retry-after is capped at a day (24h)
  rmSync(join(home, ".codex"), { recursive: true, force: true });
  rmSync(savedPath, { force: true });
  later = 0;
  answers = () => new Response("", { status: 429, headers: { "retry-after": String(100 * 86_400) } });
  const capped = new Limits(state, () => new Set());
  await read(capped);
  expect(capped.now()[0]!.until! - Date.now()).toBeLessThanOrEqual(24 * HOUR + 1_000);
  asked = [];
  later = 23 * HOUR;
  await read(capped);
  expect(asked).toEqual([]);
  later = 25 * HOUR;
  answers = () => Response.json(USAGE);
  expect(await read(capped)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  expect(asked).toHaveLength(1);
});

there("never mixes two owners across restarts when the key or account at an address changes", async () => {
  const savedPath = join(state, "next-limits.json");
  const clear = (): void => {
    for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
    rmSync(savedPath, { force: true });
    asked = [];
    later = 0;
  };
  clear();

  // A (forward): owner 1 reads numbers -> owner 2 replaces at same address and gets 429 -> restart must not show owner 1's numbers
  maker.mockImplementation((async (url: string, { headers }: { headers: Record<string, string> }) => { asked.push(`${headers["authorization"]!.slice("Bearer ".length)} ${url}`); return answers(url); }) as typeof fetch);
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => Response.json(USAGE);
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  await claude(".claude", "two", "one@example.com", "key-two", Date.now() + 48 * HOUR);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "900" } });
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, slow_down"]);
  asked = [];
  later = 2 * 60_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, slow_down"]);
  expect(asked).toEqual([]);
  // switching back to owner 1 after restart must not inherit owner 2's 429 wait
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => new Response("", { status: 500 });
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, down"]);
  expect(asked).toHaveLength(1);

  // A (reverse): owner 1 gets 429 -> owner 2 gets 200 -> switch back to owner 1 + restart must not show owner 2's numbers
  clear();
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "900" } });
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, slow_down"]);
  await claude(".claude", "two", "one@example.com", "key-two", Date.now() + 48 * HOUR);
  answers = () => Response.json(USAGE);
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  answers = () => new Response("", { status: 500 });
  later = 2 * 60_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, down"]);

  // A (nameless slot): anonymous Codex key swapped -> 429 -> restart must not show the previous owner's numbers
  clear();
  const sign = (key: string): Promise<number> => write(".codex/auth.json", { tokens: { access_token: token({ key, "https://api.openai.com/auth": { chatgpt_account_id: "team" } }) } });
  const nameless = `codex|${join(home, ".codex").toLowerCase()}|team`;
  await sign("mine");
  answers = () => Response.json(OTHER);
  expect(await read(new Limits(state, () => new Set()))).toEqual([`${nameless}, session 0.4, week 0.1`]);
  await sign("yours");
  answers = () => new Response("", { status: 429, headers: { "retry-after": "900" } });
  expect(await read(new Limits(state, () => new Set()))).toEqual([`${nameless}, slow_down`]);
  later = 2 * 60_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual([`${nameless}, slow_down`]);
});

there("keeps saved hub numbers when hidden matching is unknown or the hub lists no accounts", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: {}, keys: [], blind: false });
  const hubFiles = [{ provider: "codex", auth_index: "1", name: "keep.json", email: "keep@example.com" }];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => Response.json(body ? { status_code: 200, body: JSON.stringify(OTHER) } : { files: hubFiles })) as typeof fetch);
  expect(await read(new Limits(state, () => new Set()))).toEqual(["codex|keep@example.com|, session 0.4, week 0.1"]);
  // advance past SOON_MS so entry.soonest <= Date.now()
  later = 2 * 60_000;
  // unknown(): hidden key cannot be matched -> returns [] without deleting saved hub entries
  expect(await read(new Limits(state, () => new Set(["claude:cliproxy:gone.json"])))).toEqual([]);
  maker.mockImplementation((async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
  expect((await new Limits(state, () => new Set()).whole()).map(({ agent, windows, problem }) => [agent, windows.map(({ span, used }) => `${span} ${used}`), problem])).toEqual([["codex", ["session 0.4", "week 0.1"], "hub_down"]]);
  // empty list from hub ({ files: [] }) -> also does not delete saved hub entries
  later = 4 * 60_000;
  maker.mockImplementation((async () => Response.json({ files: [] })) as unknown as typeof fetch);
  expect(await read(new Limits(state, () => new Set()))).toEqual([]);
  maker.mockImplementation((async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
  expect((await new Limits(state, () => new Set()).whole()).map(({ agent, windows, problem }) => [agent, windows.map(({ span, used }) => `${span} ${used}`), problem])).toEqual([["codex", ["session 0.4", "week 0.1"], "hub_down"]]);
});

there("keeps hub note stand-in numbers when a hub outage or resting state ends without fresh notes", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: {}, keys: [], blind: false });
  const observed = new Date(Date.now() - 60_000).toISOString(), retryAt = new Date(Date.now() + 2 * HOUR).toISOString(), futureSec = String(Math.floor((Date.now() + 3 * HOUR) / 1000));
  let noteFiles: Record<string, unknown>[] = [
    { provider: "codex", auth_index: "1", name: "note.json", email: "note@example.com", quota: { observed_at: observed, signals: { "X-Codex-Primary-Used-Percent": "42", "X-Codex-Primary-Window-Minutes": "300", "X-Codex-Primary-Reset-At": futureSec, "X-Codex-Secondary-Used-Percent": "18", "X-Codex-Secondary-Window-Minutes": "10080" } } },
    { provider: "claude", auth_index: "2", name: "rest.json", email: "rest@example.com", unavailable: true, cooldowns: [{ scope: "credential", reason: "quota", retry_at: retryAt }], quota: { observed_at: observed, signals: { "Anthropic-Ratelimit-Unified-5h-Utilization": "1.0", "Anthropic-Ratelimit-Unified-5h-Reset": futureSec, "Anthropic-Ratelimit-Unified-7d-Utilization": "0.53" } } },
  ];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (!body) return Response.json({ files: noteFiles });
    const { auth_index } = JSON.parse(body) as { auth_index: string };
    return Response.json(auth_index === "1" ? { status_code: 429, body: "", header: { "Retry-After": ["900"] } } : { status_code: 503, body: "" });
  }) as typeof fetch);
  const noted = new Limits(state, () => new Set());
  expect(await read(noted)).toEqual([
    "claude|rest@example.com|, session 1, week 0.53, resting",
    "codex|note@example.com|, session 0.42, week 0.18",
  ]);
  // hub goes down, then comes back without its in-memory quota notes, and resting ends on rest@example.com
  maker.mockImplementation((async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch);
  later = 2 * 60_000;
  expect(await read(noted)).toEqual([
    "claude|rest@example.com|, session 1, week 0.53, hub_down",
    "codex|note@example.com|, session 0.42, week 0.18, hub_down",
  ]);
  noteFiles = [
    { provider: "codex", auth_index: "1", name: "note.json", email: "note@example.com", quota: null },
    { provider: "claude", auth_index: "2", name: "rest.json", email: "rest@example.com", unavailable: false, cooldowns: [], quota: null },
  ];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => Response.json(body ? { status_code: 503, body: "" } : { files: noteFiles })) as typeof fetch);
  later = 4 * 60_000;
  expect(await read(noted)).toEqual([
    "claude|rest@example.com|, session 1, week 0.53, down",
    "codex|note@example.com|, session 0.42, week 0.18, slow_down",
  ]);
});

there("keeps hub note stand-in numbers when resting ends within the fresh window", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: {}, keys: [], blind: false });
  const observed2 = new Date(Date.now() - 60_000).toISOString(), retryAt2 = new Date(Date.now() + 2 * HOUR).toISOString(), futureSec2 = String(Math.floor((Date.now() + 3 * HOUR) / 1000));
  let restFiles: Record<string, unknown>[] = [
    { provider: "claude", auth_index: "2", name: "rest.json", email: "rest@example.com", unavailable: true, cooldowns: [{ scope: "credential", reason: "quota", retry_at: retryAt2 }], quota: { observed_at: observed2, signals: { "Anthropic-Ratelimit-Unified-5h-Utilization": "1.0", "Anthropic-Ratelimit-Unified-5h-Reset": futureSec2, "Anthropic-Ratelimit-Unified-7d-Utilization": "0.53" } } },
  ];
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => Response.json(body ? { status_code: 503, body: "" } : { files: restFiles })) as typeof fetch);
  const restingOnly = new Limits(state, () => new Set());
  expect(await read(restingOnly)).toEqual(["claude|rest@example.com|, session 1, week 0.53, resting"]);
  restFiles = [{ provider: "claude", auth_index: "2", name: "rest.json", email: "rest@example.com", unavailable: false, cooldowns: [], quota: null }];
  later = 2 * 60_000;
  expect(await read(restingOnly)).toEqual(["claude|rest@example.com|, session 1, week 0.53"]);
  expect(restingOnly.now()[0]).toMatchObject({ problem: null, until: undefined });
});

there("keeps newer stand-in numbers during a quiet wait instead of stepping back to older maker numbers", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => Response.json(USAGE);
  const keptNewer = new Limits(state, () => new Set());
  expect(await read(keptNewer)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "900" } });
  later = 6 * 60_000;
  expect(await read(keptNewer)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05, slow_down"]);
  later = 8 * 60_000;
  await write(".herdr/statusline-last.json", { rate_limits: { five_hour: { used_percentage: 90, resets_at: (Date.now() + HOUR) / 1000 } }, _herdr: { account: { id: "one" } } });
  utimesSync(join(home, ".herdr/statusline-last.json"), Date.now() / 1000, Date.now() / 1000);
  expect(await read(keptNewer)).toEqual(["claude|one@example.com|, session 0.9, week 0.6, week Fable 0.05"]);
  asked = [];
  rmSync(join(home, ".herdr"), { recursive: true });
  later = 10 * 60_000;
  expect(await read(keptNewer)).toEqual(["claude|one@example.com|, session 0.9, week 0.6, week Fable 0.05, slow_down"]);
  expect(asked).toEqual([]);
});

there("keeps newer general windows when a Codex rollout mixes an older general event with a newer model event", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  const tok = token({ exp: real() / 1000 + 3600, "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop", chatgpt_user_id: "me", chatgpt_account_id: "shop" }, "https://api.openai.com/profile": { email: "me@example.com" } });
  await write(".codex/auth.json", { tokens: { access_token: tok, account_id: "shop" } });
  const resets = Math.floor((Date.now() + 2 * HOUR) / 1000);
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => Response.json({ rate_limit: { primary_window: { used_percent: 80, limit_window_seconds: 18_000, reset_at: resets } }, plan_type: "pro" });
  later = 5 * 60_000;
  const fullReadAt = Date.now();
  const limits = new Limits(state, () => new Set());
  expect(await read(limits)).toEqual(["codex|me@example.com|shop, session 0.8"]);
  asked = [];
  later = 11 * 60_000;
  const file = join(home, ".codex/sessions/2026/12/26/rollout-2026-12-26T05-20-00-mixed.jsonl");
  await Bun.write(file, [
    { type: "session_meta", payload: { model_provider: "openai", creator_account_id: "shop", creator_user_id: "me" } },
    { timestamp: new Date(real() + 2 * 60_000).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "codex", primary: { used_percent: 20, window_minutes: 300, resets_at: resets } } } },
    { timestamp: new Date(real() + 11 * 60_000).toISOString(), type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id: "spark", limit_name: "Spark", primary: { used_percent: 30, window_minutes: 300, resets_at: resets } } } },
  ].map((line) => JSON.stringify(line)).join("\n") + "\n");
  utimesSync(file, Date.now() / 1000, Date.now() / 1000);
  expect(await read(limits)).toEqual(["codex|me@example.com|shop, session Spark 0.3, session 0.8"]);
  expect(asked).toEqual([]);
  const general = limits.now()[0]!.windows.find(({ of }) => of === null)!;
  expect(general.read).toBeLessThanOrEqual(fullReadAt + 1_000);
});

there("preserves a later 429 cooldown across concurrent instances sharing a folder", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  const a = new Limits(state, () => new Set()), b = new Limits(state, () => new Set());
  // b loads an empty disk first (gets 500, nothing persisted), then a succeeds at 360s, then b hits 429 Retry-After: 60 at 370s
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => new Response("", { status: 500 });
  await read(b);
  later = 360_000;
  answers = () => Response.json(USAGE);
  expect(await read(a)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05"]);
  later = 370_000;
  answers = () => new Response("", { status: 429, headers: { "retry-after": "60" } });
  expect(await read(b)).toEqual(["claude|one@example.com|, slow_down"]);
  // restart at 400s (still 30s before 430s Retry-After expires): Refresh must not ask the maker early
  asked = [];
  later = 400_000;
  const restarted = new Limits(state, () => new Set());
  await restarted.again();
  expect(asked).toEqual([]);
  expect(restarted.now()[0]).toMatchObject({ problem: "slow_down" });
  expect(restarted.now()[0]!.windows.length).toBeGreaterThan(0);
});

there("restores the local sign-in target on the cached signed-out path after a restart", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => Response.json(USAGE);
  const first = new Limits(state, () => new Set());
  await read(first);
  later = 6 * 60_000;
  answers = () => new Response("", { status: 401 });
  expect(await read(first)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05, signed_out"]);
  expect(first.now()[0]!.renew).toBe("claude:one");
  // restart while before.next > Date.now(): cached signed_out must still carry renew so the Sign in again button shows
  asked = [];
  later = 8 * 60_000;
  const restarted = new Limits(state, () => new Set());
  expect(await read(restarted)).toEqual(["claude|one@example.com|, session 0.25, week 0.6, week Fable 0.05, signed_out"]);
  expect(asked).toEqual([]);
  expect(restarted.now()[0]!.renew).toBe("claude:one");
});

there("persists an empty 429 whose maker-requested Retry-After is 30 seconds or less, but not an empty 500", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  maker.mockImplementation((async (url: string) => { asked.push(url); return answers(url); }) as typeof fetch);
  answers = () => new Response("", { status: 429, headers: { "retry-after": "20" } });
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, slow_down"]);
  asked = [];
  later = 5_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, slow_down"]);
  expect(asked).toEqual([]);
  // an empty 500 without Retry-After is still not persisted
  rmSync(join(state, "next-limits.json"), { force: true });
  answers = () => new Response("", { status: 500 });
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, down"]);
  asked = [];
  later = 10_000;
  expect(await read(new Limits(state, () => new Set()))).toEqual(["claude|one@example.com|, down"]);
  expect(asked).toHaveLength(1);
});

there("surfaces hub_signed_out even when the hub still carries a fresh quota note", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: {}, keys: [], blind: false });
  const futureSec = String(Math.floor((Date.now() + 3 * HOUR) / 1000));
  let hubFiles: Record<string, unknown>[] = [{ provider: "codex", auth_index: "1", name: "auth.json", email: "auth@example.com" }];
  let apiCalls = 0;
  maker.mockImplementation((async (_url: string, { body }: { body?: string }) => {
    if (!body) return Response.json({ files: hubFiles });
    apiCalls++;
    return Response.json({ status_code: 200, body: JSON.stringify(OTHER) });
  }) as typeof fetch);
  const limits = new Limits(state, () => new Set());
  expect(await read(limits)).toEqual(["codex|auth@example.com|, session 0.4, week 0.1"]);
  expect(apiCalls).toBe(1);
  // past next (6m), hub marks the account unavailable/unauthorized while retaining a fresh quota note (4m)
  later = 6 * 60_000;
  apiCalls = 0;
  hubFiles = [{
    provider: "codex", auth_index: "1", name: "auth.json", email: "auth@example.com",
    unavailable: true, status_message: "unauthorized",
    quota: { observed_at: new Date(real() + 4 * 60_000).toISOString(), signals: { "X-Codex-Primary-Used-Percent": "55", "X-Codex-Primary-Window-Minutes": "300", "X-Codex-Primary-Reset-At": futureSec } },
  }];
  expect(await read(limits)).toEqual(["codex|auth@example.com|, session 0.55, week 0.1, hub_signed_out"]);
  expect(apiCalls).toBe(0);
});

there("tells a page of the accounts here while the hub still takes its time, of the hub's on the same line once it has answered, and keeps what their makers said", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr", "ovis/cliproxy.json", "ovis/cliproxy-hidden.json"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: {}, keys: [], blind: false });
  const { promise: listed, resolve: lists } = Promise.withResolvers<void>();
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (url.endsWith("/credentials")) await listed;
    return Response.json(url.endsWith("/credentials") ? { files: [{ provider: "codex", auth_index: "1", name: "two.json", email: "two@example.com" }] } : body ? { status_code: 200, body: JSON.stringify(OTHER) } : USAGE);
  }) as typeof fetch);
  const none = (): never => { throw new Error("only the list is read"); }, limits = new Limits(state, () => new Set());
  const runtime: Runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none };
  const next = createNext(runtime, null, null, undefined, undefined, new List(runtime, "pc", 10, undefined, undefined, undefined, limits));
  const reader = (await next.fetch(new Request("http://pc/v1/events?usage")))!.body!.pipeThrough(new TextDecoderStream()).getReader(), again = next.fetch(new Request("http://pc/v1/limits"));
  let heard = "";
  const hears = async (name: string): Promise<void> => { while (!heard.includes(name)) heard += (await reader.read()).value!; };
  try {
    await hears("one@example.com");
    expect(heard).not.toContain("two@example.com");
    // whoever ends Ovis now need not ask that maker again
    expect(Object.keys(JSON.parse(readFileSync(join(state, "next-limits.json"), "utf8")) as object)).toHaveLength(1);
    lists();
    await hears("two@example.com");
    expect((await again)!.status).toBe(204);
  } finally { lists(); await reader.cancel(); await next.stop(); }
});

there("keeps out who is hidden by the row of the hub while that does not answer, says what it waits for of who may be, and goes on resting while it is asked", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "One@example.com", "key-one", Date.now() + 48 * HOUR);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  const key = "claude:cliproxy:one.json", hides = (marks: string[]): Promise<number> => write("ovis/cliproxy-hidden.json", { hub: null, accounts: marks.length > 0 ? { [key]: marks } : {}, keys: [key], blind: false });
  const started = async (hidden: string[]): Promise<string[]> => (await new Limits(state, () => new Set(hidden)).whole()).map(({ account, problem }) => `${account} ${problem}`);
  maker.mockImplementation((async (url: string, { headers }: { headers: Record<string, string> }) => { asked.push(headers["authorization"]!); if (url.startsWith("http://hub")) throw new Error("ECONNREFUSED"); return Response.json(USAGE); }) as typeof fetch);
  // its address stood there as it was hidden, also in the form of an earlier Ovis
  for (const mark of ["email:claude:one@example.com", JSON.stringify(["claude", JSON.stringify(["one@example.com", null])])]) {
    await hides([mark, "index:claude:1"]);
    expect(await started([key])).toEqual([]);
  }
  // nobody knows any more whom that key was of
  await hides([]);
  expect(await started([key])).toEqual([" hub_down"]);
  expect(asked).not.toContain("Bearer key-one");
  // nor whether that is all that was written of it
  for (const lost of [key, "*"]) {
    await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { [key]: ["email:claude:someone@example.com"] }, keys: [key], blind: false, partial: [lost] });
    expect(await started([key])).toEqual([" hub"]);
  }
  expect(asked).not.toContain("Bearer key-one");
  // another one
  await hides(["email:claude:someone@example.com"]);
  expect(await started([key])).toEqual(["One@example.com null"]);
  // the same address, whose other workspace it may have been
  await write(".codex/auth.json", { tokens: { access_token: token({ "https://api.openai.com/auth": { chatgpt_account_user_id: "me__shop" }, "https://api.openai.com/profile": { email: "me@example.com" } }), account_id: "shop" } });
  await write("ovis/cliproxy-hidden.json", { hub: null, accounts: { "codex:cliproxy:me.json": ["email:codex:me@example.com"] }, keys: ["codex:cliproxy:me.json"], blind: false });
  expect(await started(["codex:cliproxy:me.json"])).toEqual(["One@example.com null", " hub_down"]);
  rmSync(join(home, ".codex"), { recursive: true });

  // the hub has set it aside, and takes its time at the next look
  rmSync(join(state, "next-limits.json"), { force: true });
  let lists: (() => void) | undefined, waits: Promise<void> | undefined;
  const files = [{ provider: "claude", auth_index: "1", name: "one.json", email: "one@example.com", unavailable: true, cooldowns: [{ reason: "quota", retry_at: new Date(Date.now() + 2 * HOUR).toISOString() }] }];
  maker.mockImplementation((async (url: string) => { if (url.endsWith("/credentials")) await waits; return Response.json(url.endsWith("/credentials") ? { files } : USAGE); }) as unknown as typeof fetch);
  const limits = new Limits(state, () => new Set()), now = (): unknown[] => limits.now().map(({ problem }) => problem);
  await limits.whole();
  later = 61_000;
  await limits.whole();
  expect(now()).toEqual(["resting"]);
  ({ promise: waits, resolve: lists } = Promise.withResolvers<void>());
  later = 122_000;
  const over = limits.whole();
  await Bun.sleep(50);
  expect(now()).toEqual(["resting"]);
  lists();
  await over;
  expect(now()).toEqual(["resting"]);
});

there("knows an account of the hub by the names it has there last, and takes no answer of a hub that another one has replaced", async () => {
  for (const name of [".claude", ".claude.json", ".codex", ".codex-b", ".herdr"]) rmSync(join(home, name), { recursive: true, force: true });
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  await write("ovis/cliproxy.json", { url: "http://hub", management_key: "hub-key" });
  const hides = (key: string): Promise<number> => write("ovis/cliproxy-hidden.json", { hub: null, accounts: { [key]: ["email:claude:someone@example.com"] }, keys: [key], blind: false });
  const file = (name: string, email: string): object => ({ provider: "claude", auth_index: name, name, email }), lists = (...files: object[]): void => { maker.mockImplementation((async (url: string, { body }: { body?: string }) => Response.json(url.endsWith("/credentials") ? { files } : body ? { status_code: 200, body: JSON.stringify(USAGE) } : USAGE)) as typeof fetch); };
  const names = async (limits: Limits): Promise<string[]> => (await limits.whole()).map(({ account }) => account);
  // it had the file at first in which another one is hidden now
  for (const name of ["a.json", "b.json"]) { lists(file(name, "one@example.com")); expect(await names(new Limits(state, () => new Set()))).toEqual(["one@example.com"]); later += 6 * 60_000; }
  await hides("claude:cliproxy:a.json");
  maker.mockImplementation((async (url: string) => { if (url.startsWith("http://hub")) throw new Error("ECONNREFUSED"); return Response.json(USAGE); }) as unknown as typeof fetch);
  expect(await names(new Limits(state, () => new Set(["claude:cliproxy:a.json"])))).toEqual(["one@example.com"]);
  // whoever has that address now, its maker is left alone as it has said, after a start and with a hub that does not answer
  maker.mockImplementation((async (url: string) => url.endsWith("/credentials") ? Response.json({ files: [file("b.json", "one@example.com")] }) : new Response("", { status: 429, headers: { "retry-after": "3600" } })) as unknown as typeof fetch);
  later += 6 * 60_000;
  await names(new Limits(state, () => new Set()));
  await claude(".claude", "other", "one@example.com", "key-other", Date.now() + 48 * HOUR);
  maker.mockImplementation((async (url: string, { headers }: { headers: Record<string, string> }) => { asked.push(headers["authorization"]!); if (url.startsWith("http://hub")) throw new Error("ECONNREFUSED"); return Response.json(USAGE); }) as typeof fetch);
  later += 6 * 60_000;
  expect((await new Limits(state, () => new Set()).whole()).map(({ account, problem }) => `${account} ${problem}`)).toEqual(["one@example.com slow_down"]);
  expect(asked).not.toContain("Bearer key-other");
  later += HOUR;
  await claude(".claude", "one", "one@example.com", "key-one", Date.now() + 48 * HOUR);
  // and it has the number that a hidden one had in another hub
  await write("ovis/cliproxy-hidden.json", { hub: "another", accounts: { "claude:cliproxy:c.json": ["index:claude:b.json"] }, keys: ["claude:cliproxy:c.json"], blind: false });
  lists(file("b.json", "one@example.com"));
  expect(await names(new Limits(state, () => new Set(["claude:cliproxy:c.json"])))).toEqual(["one@example.com"]);

  const { promise: waits, resolve: answers } = Promise.withResolvers<void>(), limits = new Limits(state, () => new Set());
  maker.mockImplementation((async (url: string, { body }: { body?: string }) => {
    if (url === "http://hub/v8/management/credentials") await waits;
    return Response.json(url.endsWith("/credentials") ? { files: [file("c.json", url.startsWith("http://hub/") ? "former@example.com" : "new@example.com")] } : body ? { status_code: 200, body: JSON.stringify(USAGE) } : USAGE);
  }) as typeof fetch);
  const before = limits.whole();
  await Bun.sleep(50);
  await write("ovis/cliproxy.json", { url: "http://other", management_key: "hub-key" });
  await limits.again();
  answers();
  await before;
  expect(limits.now().map(({ account }) => account)).toEqual(["one@example.com", "new@example.com"]);
});
