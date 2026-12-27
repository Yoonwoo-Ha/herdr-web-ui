import { Database } from "bun:sqlite";
import { afterEach, expect, it } from "bun:test";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { UsageLoginFollowed, UsageLoginPrompt } from "../../../../packages/protocol/usage-login.ts";
import type { UsageReport } from "../../../../packages/protocol/protocol.ts";
import { createServer } from "../../index.ts";
import { DEVICE_COOKIE } from "../access/auth.ts";
import { DeviceStore } from "../access/devices.ts";
import { guardLibrary, OwnerGuardReleaseFailed } from "../../platform/owner-guard.ts";
import { UsageAccountList } from "./usage-account-list.ts";
import { UsageLoginService } from "./usage-login.ts";
import { UsageService, USAGE_PROVIDERS } from "./usage.ts";
import { FRESH_MS, type UsageContext, type UsageProvider } from "./usage-read.ts";

const newDir = tempFolders("ovis-account-list-");
const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  newDir.removeAll();
});

function fixture() {
  const root = newDir();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
import { join } from "node:path";
if (process.argv.includes("--help")) { console.log("login"); process.exit(0); }
const home = process.env.CLAUDE_CONFIG_DIR;
process.stdout.write(await Bun.file(${JSON.stringify(join(import.meta.dir, "../../fixtures/usage-login/claude.pty"))}).text());
for await (const code of console) {
  if (code === "fail") process.exit(1);
  await Bun.write(join(home, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "fixture-renewed", expiresAt: 9999999999999, subscriptionType: "max" } }));
  if (!await Bun.file(join(home, ".claude.json")).exists()) await Bun.write(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "added", emailAddress: "added@example.test" } }));
  process.exit(0);
}
`, { mode: 0o755 });
  for (const name of ["work", "home", "expired"]) {
    const dir = join(root, `.claude-${name}`);
    mkdirSync(dir);
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: name, emailAddress: `${name}@example.test` } }));
    writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: {
      accessToken: `fixture-${name}`, expiresAt: name === "expired" ? 1 : 9_999_999_999_999, subscriptionType: "max",
    } }));
  }
  const ctx: UsageContext = {
    home: root, env: {}, platform: "linux", now: () => 1_000,
    fetch: async () => Response.json({ five_hour: { utilization: 20 } }),
    keychain: async () => ({ status: "missing" }), run: async () => null, has: () => false,
  };
  const start = (token = "") => {
    const login = new UsageLoginService(root, { PATH: bin }, ctx);
    const server = createServer({
      port: 0, hostname: "127.0.0.1", token, stateDir: join(root, "state"),
      machines: false, registerBridge: false, sidecar: false, terminalAttach: false,
      herdrConfigPath: join(root, "herdr.toml"),
      usage: new UsageService(ctx, USAGE_PROVIDERS.filter((provider) => provider.id === "claude")),
      usageLogin: login,
    });
    servers.push(server);
    return { server, login, origin: `http://127.0.0.1:${server.port}` };
  };
  return { root, start };
}

it("removes only the selected account across a server restart without changing CLI credentials", async () => {
  const { root, start } = fixture();
  const credentials = ["work", "home", "expired"].map((name) => join(root, `.claude-${name}`, ".credentials.json"));
  const before = credentials.map((path) => readFileSync(path, "utf8"));
  const first = start();
  const removed = await fetch(`${first.origin}/api/usage/accounts`, {
    method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "claude:expired" }),
  });
  expect(removed.status).toBe(204);
  await first.server.stop();
  servers.splice(servers.indexOf(first.server), 1);
  const second = start();
  const report = await (await fetch(`${second.origin}/api/usage`)).json();
  expect(report.providers.map((entry: { key: string }) => entry.key).sort()).toEqual(["claude:home", "claude:work"]);
  expect(credentials.map((path) => readFileSync(path, "utf8"))).toEqual(before);
});

async function completeLogin(host: ReturnType<ReturnType<typeof fixture>["start"]>, body: object, code: string) {
  const started = await fetch(`${host.origin}/api/usage/login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, follow: true }),
  });
  expect(started.status).toBe(200);
  const { login_id: id }: UsageLoginFollowed = await started.json();
  const cookie = started.headers.get("set-cookie")?.split(";")[0] ?? "";
  const prompt = async (): Promise<UsageLoginPrompt> => (await fetch(`${host.origin}/api/usage/login/prompt?login=${id}`, { headers: { cookie } })).json();
  for (;;) {
    const changed = host.login.changed(id);
    const current = await prompt();
    if (current.wants_code) break;
    if (current.ended) throw new Error("The fixture exited before accepting a code");
    await changed;
  }
  const ended = host.login.settled(id);
  const response = await fetch(`${host.origin}/api/usage/login/code`, {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ login: id, code }),
  });
  expect(response.status).toBe(204);
  await ended;
  return prompt();
}

it("re-authenticates the expired account in its own home and reports it signed in", async () => {
  const { root, start } = fixture();
  const host = start();
  const other = readFileSync(join(root, ".claude-work", ".credentials.json"), "utf8");
  const result = await completeLogin(host, { provider: "claude", account: "claude:expired" }, "success");
  expect(result.succeeded).toBe(true);
  const report: UsageReport = await (await fetch(`${host.origin}/api/usage`)).json();
  expect(report.providers.find((account) => account.key === "claude:expired")?.problem).toBeNull();
  expect(readFileSync(join(root, ".claude-work", ".credentials.json"), "utf8")).toBe(other);
});

it("adds a signed-in account after the new home's login completes", async () => {
  const host = fixture().start();
  await completeLogin(host, { provider: "claude", name: "added" }, "success");
  const report: UsageReport = await (await fetch(`${host.origin}/api/usage`)).json();
  expect(report.providers.find((account) => account.key === "claude:added")).toMatchObject({ account: "added@example.test", problem: null });
});

it("does not report a failed re-login as successful just because other accounts exist", async () => {
  const host = fixture().start();
  const result = await completeLogin(host, { provider: "claude", account: "claude:expired" }, "fail");
  expect(result.succeeded).toBe(false);
});

it("restores only the removed account whose explicit sign-in succeeds", async () => {
  const host = fixture().start();
  for (const account of ["claude:expired", "claude:work"]) {
    expect((await fetch(`${host.origin}/api/usage/accounts`, {
      method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ account }),
    })).status).toBe(204);
  }
  await completeLogin(host, { provider: "claude", account: "claude:expired" }, "success");
  const report: UsageReport = await (await fetch(`${host.origin}/api/usage`)).json();
  expect(report.providers.map((account) => account.key).sort()).toEqual(["claude:expired", "claude:home"]);
});

it("keeps the selected account order after restarting the server", async () => {
  const { start } = fixture();
  const first = start();
  const order = ["claude:work", "claude:expired", "claude:home"];
  const saved = await fetch(`${first.origin}/api/preferences`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: { usageOrder: order } }),
  });
  expect(saved.status).toBe(200);
  await first.server.stop();
  servers.splice(servers.indexOf(first.server), 1);
  const second = start();
  expect((await (await fetch(`${second.origin}/api/preferences`)).json()).settings.usageOrder).toEqual(order);
});

it("refuses account removal from a watching device", async () => {
  const { root, start } = fixture();
  const devices = new DeviceStore(join(root, "state"));
  const paired = devices.pair(devices.startPairing().code, "Watcher", "watch");
  if (!paired) throw new Error("The fixture could not pair its watcher");
  devices.match(paired.token);
  const host = start("fixture-owner");
  const response = await fetch(`${host.origin}/api/usage/accounts`, {
    method: "DELETE", headers: { "content-type": "application/json", cookie: `${DEVICE_COOKIE}=${paired.token}` },
    body: JSON.stringify({ account: "claude:expired" }),
  });
  expect(response.status).toBe(403);
});

const keys = (report: UsageReport | { providers?: readonly { key: string }[] } | undefined) => (report?.providers ?? []).map((entry) => entry.key).sort();

it("lists a removed account under removed, and POST lists it again", async () => {
  const host = fixture().start();
  const account = (method: string) => fetch(`${host.origin}/api/usage/accounts`, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "claude:work" }),
  });
  expect((await account("DELETE")).status).toBe(204);
  const hidden: UsageReport = await (await fetch(`${host.origin}/api/usage`)).json();
  expect(keys(hidden)).toEqual(["claude:expired", "claude:home"]);
  expect(hidden.removed?.map((entry) => entry.key)).toEqual(["claude:work"]);
  expect((await account("POST")).status).toBe(204);
  const restored: UsageReport = await (await fetch(`${host.origin}/api/usage`)).json();
  expect(keys(restored)).toEqual(["claude:expired", "claude:home", "claude:work"]);
  expect(restored.removed).toBeUndefined();
});

it("sets a damaged removed-accounts list aside instead of failing the usage report", async () => {
  const { root, start } = fixture();
  const state = join(root, "state");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "usage-removed.json"), "{not json");
  const host = start();
  const response = await fetch(`${host.origin}/api/usage`);
  expect(response.status).toBe(200);
  expect(keys(await response.json())).toEqual(["claude:expired", "claude:home", "claude:work"]);
  expect(readdirSync(state).filter((name) => name.startsWith("usage-removed.json.corrupt-"))).toHaveLength(1);
  expect((await fetch(`${host.origin}/api/usage/accounts`, {
    method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: "claude:work" }),
  })).status).toBe(204);
  expect(keys(await (await fetch(`${host.origin}/api/usage`)).json())).toEqual(["claude:expired", "claude:home"]);
});

it("tells what depends on the removed list of a removal written before its guard failed to let go (#3426)", async () => {
  const state = newDir();
  let told = 0;
  const listed = { id: "claude", key: "claude:work", account: "work", plan: null, windows: [], problem: null, checked_at: null } as const;
  const list = new UsageAccountList(state, { report: async () => ({ server_time: "", providers: [listed] }) }, () => { told++; });
  const LOCK_UN = 8;
  if (process.platform === "win32") guardLibrary.windows = (calls) => ({ ...calls, UnlockFileEx: (...args: Parameters<typeof calls.UnlockFileEx>) => (calls.UnlockFileEx(...args), 0) });
  else guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => (operation === LOCK_UN ? -1 : calls.flock(fd, operation)) });
  try {
    const removal = list.handle(new Request("http://localhost/api/usage/accounts", { method: "DELETE", body: JSON.stringify({ account: "claude:work" }) }));
    await expect(removal).rejects.toThrow(OwnerGuardReleaseFailed);
  } finally { delete guardLibrary.posix; delete guardLibrary.windows; }
  expect(JSON.parse(readFileSync(join(state, "usage-removed.json"), "utf8"))).toEqual({ accounts: ["claude:work"] });
  expect(told).toBe(1);
});

it("stops looking up a provider's sign-ins once its accounts are hidden in Settings or removed from Ovis", async () => {
  const root = newDir();
  let now = 1_000;
  let searches = 0;
  const copilot: UsageProvider = {
    id: "copilot",
    async signIns() {
      searches += 1;
      return ["kept", "gone"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } }));
    },
    async read() { return { plan: "pro", windows: [] }; },
  };
  const ctx: UsageContext = {
    home: root, env: {}, platform: "linux", now: () => now,
    fetch: async () => { throw new Error("no request expected"); },
    keychain: async () => ({ status: "missing" }), run: async () => null, has: () => true,
  };
  const server = createServer({
    port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state"),
    machines: false, registerBridge: false, sidecar: false, terminalAttach: false,
    herdrConfigPath: join(root, "herdr.toml"), usage: new UsageService(ctx, [copilot]),
  });
  servers.push(server);
  const origin = `http://127.0.0.1:${server.port}`;
  const json = { "content-type": "application/json" };
  expect((await fetch(`${origin}/api/usage`)).status).toBe(200);
  expect((await fetch(`${origin}/api/usage/accounts`, { method: "DELETE", headers: json, body: JSON.stringify({ account: "copilot:gone" }) })).status).toBe(204);
  expect((await fetch(`${origin}/api/preferences`, { method: "PUT", headers: json, body: JSON.stringify({ settings: { usageHidden: ["copilot:kept"] } }) })).status).toBe(200);
  const before = searches;
  now += FRESH_MS;
  const report: UsageReport = await (await fetch(`${origin}/api/usage?refresh=1`)).json();
  expect(searches).toBe(before);
  expect([report.providers.map((usage) => usage.key), report.removed?.map((usage) => usage.key)]).toEqual([["copilot:kept"], ["copilot:gone"]]);
});

it("reads usage after a Settings change only with Plan limits on, and only once an account is shown again", async () => {
  const root = newDir();
  let now = 1_000;
  let searches = 0;
  let searched = Promise.withResolvers<void>();
  const copilot: UsageProvider = {
    id: "copilot",
    async signIns() {
      searches += 1;
      searched.resolve();
      return ["a", "b"].map((id) => ({ source: id, token: `token-${id}`, expiresAt: null, account: { id, label: id } }));
    },
    async read() { return { plan: "pro", windows: [] }; },
  };
  const ctx: UsageContext = {
    home: root, env: {}, platform: "linux", now: () => now,
    fetch: async () => { throw new Error("no request expected"); },
    keychain: async () => ({ status: "missing" }), run: async () => null, has: () => true,
  };
  const server = createServer({
    port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state"),
    machines: false, registerBridge: false, sidecar: false, terminalAttach: false,
    herdrConfigPath: join(root, "herdr.toml"), usage: new UsageService(ctx, [copilot]),
  });
  servers.push(server);
  const origin = `http://127.0.0.1:${server.port}`;
  const share = (settings: Record<string, unknown>) => fetch(`${origin}/api/preferences`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings }) });
  expect((await share({ showUsage: false })).status).toBe(200);
  expect((await share({ usageHidden: ["copilot:a"] })).status).toBe(200);
  expect((await share({ usageHidden: [] })).status).toBe(200);
  expect(searches).toBe(0);
  expect((await share({ showUsage: true })).status).toBe(200);
  expect((await fetch(`${origin}/api/usage`)).status).toBe(200);
  expect(searches).toBe(1);
  now += FRESH_MS;
  expect((await share({ usageHidden: ["copilot:a"] })).status).toBe(200);
  expect(searches).toBe(1);
  searched = Promise.withResolvers<void>();
  expect((await share({ usageHidden: [] })).status).toBe(200);
  await searched.promise;
  expect(searches).toBe(2);
});

it("keeps a legacy removed Grok slot key removed after upgrade and restores it cleanly", async () => {
  const root = newDir();
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "usage-removed.json"), JSON.stringify({ accounts: ["grok:default"] }));
  const placeKey = (await import("./usage.ts")).legacyGrokPlaceKey("grok:default")!;
  const stub = {
    async report(): Promise<UsageReport> {
      return { providers: [{ id: "grok", key: placeKey, account: null, plan: null, windows: [], problem: null, checked_at: null }] };
    },
    cachedReport(): UsageReport {
      return { providers: [{ id: "grok", key: placeKey, account: null, plan: null, windows: [], problem: null, checked_at: null }] };
    },
  };
  const list = new UsageAccountList(stateDir, stub);
  const before = await list.reportWithStatus();
  expect(before.removedReadable).toBe(true);
  expect(before.report.providers).toEqual([]);
  expect(before.report.removed?.map((a) => a.key)).toEqual([placeKey]);

  list.restore(placeKey);
  const after = await list.reportWithStatus();
  expect(after.report.providers.map((a) => a.key)).toEqual([placeKey]);
  expect(after.report.removed).toBeUndefined();
});

it("keeps a legacy removed workspace-only Codex key removed across sibling and future homes when restoring one home", async () => {
  const root = newDir();
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "usage-removed.json"), JSON.stringify({ accounts: ["codex:ws-shared"] }));
  const placeA = "codex@0123456789aa";
  const placeB = "codex@0123456789bb";
  const placeC = "codex@0123456789cc";
  let discovered = [placeA, placeB];
  const makeStub = () => ({
    async report(): Promise<UsageReport> {
      return { providers: discovered.map((key) => ({ id: "codex" as const, key, account: null, plan: null, windows: [], problem: null, checked_at: null })) };
    },
    cachedReport(): UsageReport {
      return { providers: discovered.map((key) => ({ id: "codex" as const, key, account: null, plan: null, windows: [], problem: null, checked_at: null })) };
    },
    legacyAliases(): ReadonlyMap<string, string> {
      return new Map(discovered.map((key) => [key, "codex:ws-shared"]));
    },
  });

  const list = new UsageAccountList(stateDir, makeStub());
  const before = await list.reportWithStatus();
  expect(before.removedReadable).toBe(true);
  expect(before.report.providers).toEqual([]);
  expect(before.report.removed?.map((a) => a.key)).toEqual([placeA, placeB]);
  expect(list.peerExcludedKeys()?.has(placeA)).toBe(true);
  expect(list.peerExcludedKeys()?.has(placeB)).toBe(true);

  // Restoring placeA MUST leave sibling placeB excluded AND keep the legacy cover for future homes
  list.restore(placeA);
  const afterRestoreA = await list.reportWithStatus();
  expect(afterRestoreA.report.providers.map((a) => a.key)).toEqual([placeA]);
  expect(afterRestoreA.report.removed?.map((a) => a.key)).toEqual([placeB]);
  expect(list.peerExcludedKeys()?.has(placeA)).toBe(false);
  expect(list.peerExcludedKeys()?.has(placeB)).toBe(true);

  // A third home discovered later in the same workspace stays excluded across restarts
  discovered = [placeA, placeB, placeC];
  const restarted = new UsageAccountList(stateDir, makeStub());
  const afterThird = await restarted.reportWithStatus();
  expect(afterThird.report.providers.map((a) => a.key)).toEqual([placeA]);
  expect(afterThird.report.removed?.map((a) => a.key)).toEqual([placeB, placeC]);
  expect(restarted.peerExcludedKeys()?.has(placeC)).toBe(true);

  // Removing placeA again puts it back into removed cleanly
  const del = await restarted.handle(new Request("http://127.0.0.1/api/usage/accounts", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account: placeA }),
  }));
  expect(del.status).toBe(204);
  const afterRemoveAgain = await restarted.reportWithStatus();
  expect(afterRemoveAgain.report.providers).toEqual([]);
  expect(afterRemoveAgain.report.removed?.map((a) => a.key)).toEqual([placeA, placeB, placeC]);
});

it("marks the removed list unreliable across restarts and routine removals until the corrupt backup is cleared", async () => {
  const root = newDir();
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "usage-removed.json"), "{not-json");
  const stub = {
    async report(): Promise<UsageReport> {
      return {
        providers: [
          { id: "claude", key: "claude:acct-1", account: "a@b.c", plan: null, windows: [], problem: null, checked_at: null },
          { id: "claude", key: "claude:acct-2", account: "b@b.c", plan: null, windows: [], problem: null, checked_at: null },
        ],
      };
    },
    cachedReport(): UsageReport {
      return {
        providers: [
          { id: "claude", key: "claude:acct-1", account: "a@b.c", plan: null, windows: [], problem: null, checked_at: null },
          { id: "claude", key: "claude:acct-2", account: "b@b.c", plan: null, windows: [], problem: null, checked_at: null },
        ],
      };
    },
  };
  const first = new UsageAccountList(stateDir, stub);
  const r1 = await first.reportWithStatus();
  // Local recovery still lists the accounts, while the removed list stays unreliable
  expect(r1.report.providers.map((a) => a.key)).toEqual(["claude:acct-1", "claude:acct-2"]);
  expect(r1.removedReadable).toBe(false);
  expect(first.peerExcludedKeys()).toBeNull();

  // Even after a server restart (fresh instance seeing missing usage-removed.json + .corrupt-* backup), stays unreliable
  const restarted = new UsageAccountList(stateDir, stub);
  expect((await restarted.reportWithStatus()).removedReadable).toBe(false);
  expect(restarted.peerExcludedKeys()).toBeNull();

  // Removing an unrelated account writes a valid usage-removed.json, yet corruption protection MUST stay active
  // while the quarantined .corrupt-* backup remains on disk
  const del = await restarted.handle(new Request("http://127.0.0.1/api/usage/accounts", {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account: "claude:acct-2" }),
  }));
  expect(del.status).toBe(204);
  expect((await restarted.reportWithStatus()).removedReadable).toBe(false);
  expect(restarted.peerExcludedKeys()).toBeNull();
  const restartedAfterDelete = new UsageAccountList(stateDir, stub);
  expect((await restartedAfterDelete.reportWithStatus()).removedReadable).toBe(false);
  expect(restartedAfterDelete.peerExcludedKeys()).toBeNull();

  // Only explicitly clearing the quarantined .corrupt-* backup makes the list reliable again
  const backups = readdirSync(stateDir).filter((name) => name.startsWith("usage-removed.json.corrupt-"));
  expect(backups.length).toBeGreaterThan(0);
  for (const name of backups) rmSync(join(stateDir, name));
  expect((await restartedAfterDelete.reportWithStatus()).removedReadable).toBe(true);
  expect(restartedAfterDelete.peerExcludedKeys()).toEqual(new Set(["claude:acct-2"]));
});

it("removes only the account that was confirmed, also where another one signed in to the same folder since", async () => {
  const root = newDir(), codexHome = join(root, ".codex");
  mkdirSync(codexHome);
  // an account that names its workspace alone is listed by its folder
  const signIn = (email: string, workspace: string, renewed = 0) => writeFileSync(join(codexHome, "auth.json"), JSON.stringify({ tokens: {
    access_token: `h.${Buffer.from(JSON.stringify({ exp: 9_999_999_999 + renewed, "https://api.openai.com/auth": { chatgpt_plan_type: "plus" }, "https://api.openai.com/profile": { email } })).toString("base64url")}.s`, account_id: workspace,
  } }));
  signIn("first@example.test", "ws-1");
  let now = 1_000, meanwhile: (() => void) | null = null;
  const usage: UsageService = new UsageService({
    home: root, env: {}, platform: "linux", now: () => now, fetch: async () => {
      const does = meanwhile;
      meanwhile = null;
      does?.();
      return Response.json({ rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18_000 } } });
    },
    keychain: async () => ({ status: "missing" }), run: async () => null, has: () => false,
  }, USAGE_PROVIDERS.filter((provider) => provider.id === "codex"));
  const state = join(root, "state");
  mkdirSync(state);
  const list = new UsageAccountList(state, usage);
  /** Who the list names, and `whose` as it goes back with a removal. */
  const told = async (refresh = false) => (await list.report(refresh)).providers.map(({ key, account, whose }) => ({ key, account, whose }))[0]!;
  const remove = async (body: unknown) => {
    const response = await list.handle(new Request("http://127.0.0.1/api/usage/accounts", { method: "DELETE", body: JSON.stringify(body) }));
    return response.status === 204 ? 204 : [response.status, (await response.json()).error.code];
  };
  const first = await told(), account = first.key;
  expect(first).toEqual({ key: expect.stringMatching(/^codex@[0-9a-f]{12}$/), account: "first@example.test", whose: expect.stringMatching(/^[0-9a-f]{16}$/) });

  // somebody else of the same workspace
  signIn("second@example.test", "ws-1");
  expect(await remove({ account, shown: first.whose })).toEqual([409, "account_changed"]);
  expect(list.removed()).toEqual([]);
  // and the list says at once who is there
  const second = await told();
  expect(second).toMatchObject({ key: account, account: "second@example.test" });

  // the same email in another workspace is another account, also where the list was read again before the answer
  signIn("second@example.test", "ws-3");
  expect(await remove({ account, shown: second.whose })).toEqual([409, "account_changed"]);
  signIn("second@example.test", "ws-4");
  now += 60 * 60_000;
  const third = await told();
  expect(third.account).toBe("second@example.test");
  expect(await remove({ account, shown: second.whose })).toEqual([409, "account_changed"]);
  for (const shown of [null, 3]) expect(await remove({ account, shown })).toEqual([400, "invalid_account"]);
  expect(list.removed()).toEqual([]);

  // a token that was renewed is the same account's
  signIn("second@example.test", "ws-4", 1);
  expect(await told(true)).toEqual(third);
  signIn("second@example.test", "ws-4", 2);
  expect(await remove({ account, shown: third.whose })).toBe(204);
  expect(list.removed()).toEqual([account]);

  // somebody else signs in while the numbers of the one that was confirmed are read, and is there by the end; also where
  // another report has found them by then
  list.restore(account);
  for (const [email, then] of [["third@example.test", () => {}], ["fourth@example.test", () => { void usage.report(true); }]] as const) {
    const { whose } = await told();
    now += 60 * 60_000;
    meanwhile = () => { signIn(email, "ws-4"); then(); };
    expect(await remove({ account, shown: whose })).toEqual([409, "account_changed"]);
    expect(meanwhile).toBeNull();
    expect(list.removed()).toEqual([]);
    expect(await told()).toMatchObject({ key: account, account: email });
  }

  // a page from before names none
  expect(await remove({ account })).toBe(204);
  expect(list.removed()).toEqual([account]);
});

/** The list of one provider that signs in under `root`. `told`: its one account, `anew` once the reading is old. */
function placed(id: "codex" | "opencode", root: string) {
  let now = 1_000;
  const usage = new UsageService({
    home: root, env: {}, platform: "linux", now: () => now, fetch: async () => Response.json({ rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18_000 } }, usage: { weekly: { percent: 12 } } }),
    keychain: async () => ({ status: "missing" }), run: async () => null, has: () => false,
  }, USAGE_PROVIDERS.filter((provider) => provider.id === id));
  const state = join(root, "state");
  mkdirSync(state);
  const list = new UsageAccountList(state, usage);
  return {
    list,
    told: async (anew = false) => {
      if (anew) now += 60 * 60_000;
      const { providers } = await list.report();
      expect(providers).toHaveLength(1);
      const { key, account, whose } = providers[0]!;
      return { key, account, whose: whose! };
    },
    remove: async (account: string, shown: string) => (await list.handle(new Request("http://127.0.0.1/api/usage/accounts", { method: "DELETE", body: JSON.stringify({ account, shown }) }))).status,
  };
}

/** Another sign-in comes to the same place under the same name: before the list is read again, and after. */
async function takesOthersForOthers({ list, told, remove }: ReturnType<typeof placed>, signIn: (token: string) => void, account: string | null) {
  signIn("one");
  const first = await told(), { key } = first, whose = expect.stringMatching(/^[0-9a-f]{16}$/);
  expect(first).toEqual({ key, account, whose });
  signIn("two");
  expect(await remove(key, first.whose)).toBe(409);
  const second = await told();
  expect(second).toEqual({ key, account, whose });
  signIn("three");
  const third = await told(true);
  expect(third).toEqual({ key, account, whose });
  expect(new Set([first.whose, second.whose, third.whose]).size).toBe(3);
  expect(await remove(key, second.whose)).toBe(409);
  expect(list.removed()).toEqual([]);
  expect(await remove(key, third.whose)).toBe(204);
  expect(list.removed()).toEqual([key]);
}

it("takes another Codex sign-in to the same workspace for another account where neither says which person it is", async () => {
  const root = newDir();
  mkdirSync(join(root, ".codex"));
  await takesOthersForOthers(placed("codex", root), (token) => writeFileSync(join(root, ".codex", "auth.json"), JSON.stringify({ tokens: {
    access_token: `h.${Buffer.from(JSON.stringify({ exp: 9_999_999_999, jti: token, "https://api.openai.com/auth": { chatgpt_plan_type: "team" } })).toString("base64url")}.s`, account_id: "ws-1",
  } })), null);
});

it("takes another OpenCode sign-in to the same workspace for another account where only what its row is called names it", async () => {
  const root = newDir(), dir = join(root, ".local", "share", "opencode");
  mkdirSync(dir, { recursive: true });
  await takesOthersForOthers(placed("opencode", root), (token) => {
    rmSync(join(dir, "opencode.db"), { force: true });
    const db = new Database(join(dir, "opencode.db"));
    db.exec("create table session_v2 (id text primary key); create table credential (id text primary key, integration_id text, label text, active integer, time_created integer, value text)");
    db.query("insert into credential (id, integration_id, label, active, time_created, value) values (?, 'opencode', 'Work', 1, 1, ?)")
      .run(`cred_${token}`, JSON.stringify({ type: "oauth", access: token, expires: 9_999_999_999_999, metadata: { orgID: "wrk_1" } }));
    db.close();
  }, "Work");
});
