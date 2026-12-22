import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationResponse, UsageReport } from "../../../packages/protocol/protocol.ts";
import { createServer } from "../index.ts";
import { forgetAuthAttempts } from "../services/access/auth.ts";
import { PortalService } from "../services/access/portal.ts";
import { UsageService } from "../services/usage/usage.ts";
import type { UsageContext, UsageProvider } from "../services/usage/usage-read.ts";

const OWNER = "the-owner-token-of-this-test";
const BRIDGE = "the-bridge-token-of-this-test";
const PANE = "claude:uuid-pane";
const OTHER = "claude:uuid-other";

let stateDir: string;
let server: ReturnType<typeof createServer>;
let base: string;
let callers: Record<"owner" | "watching device" | "guest" | "another PC", Record<string, string>>;

const plan = (): UsageProvider => ({
  id: "claude",
  signIns: async () => ["uuid-pane", "uuid-other"].map((id) => ({ source: id, token: id, expiresAt: null, account: { id, label: `${id}@example.com` }, plan: "max" })),
  read: async () => ({ plan: "max", windows: [{ kind: "week", scope: null, used_percent: 10, resets_at: null, starts_at: null }] }),
});
const context: UsageContext = {
  home: "/unused", env: {}, platform: "linux", now: () => Date.now(), has: () => false,
  fetch: async () => { throw new Error("no request is made here"); }, run: async () => null, keychain: async () => ({ status: "missing" }),
};

beforeEach(() => {
  forgetAuthAttempts();
  stateDir = mkdtempSync(join(tmpdir(), "ovis-account-"));
  const portal = new PortalService({ stateDir });
  spyOn(portal, "vouches").mockImplementation((proof) => proof === "proven");
  spyOn(portal, "roleFor").mockReturnValue("watch");
  server = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: OWNER, bridgeToken: BRIDGE, machines: false, sidecar: false, portal, usage: new UsageService(context, [plan()]) });
  base = `http://127.0.0.1:${server.port}`;
  spyOn(server.context.services.core.agents, "conversation").mockImplementation(async () => ({
    source: "claude-transcript", turns: [], metadata: { model: "m", reasoning_effort: null }, cursor: null, history_id: "h", version: "v1", usage_key: PANE,
  }));
  const { devices } = server.context.services;
  const watch = devices.pair(devices.startPairing().code, "Watch", "watch")!.token;
  callers = {
    owner: { authorization: `Bearer ${OWNER}` },
    "watching device": { cookie: `ovis_device=${encodeURIComponent(watch)}` },
    guest: { "x-portal-proof": "proven", "x-portal-user": "alice", "x-portal-auth": "credential", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9" },
    "another PC": { authorization: `Bearer ${BRIDGE}` },
  };
});

afterEach(async () => {
  await server.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

const read = (path: string, headers: Record<string, string>) => fetch(`${base}/api/${path}`, { headers });
const settings = (next: Record<string, unknown>) => server.context.services.preferences.set({ settings: next });
/** What each caller's answer says: its body and headers whole, so the account shows up wherever it leaks */
async function told(): Promise<Record<string, string | undefined>> {
  const found: Record<string, string | undefined> = {};
  for (const [name, headers] of Object.entries(callers)) {
    const response = await read("pane/conversation?pane_id=p1", headers);
    expect(response.status, name).toBe(200);
    const text = await response.text();
    const key = (JSON.parse(text) as ConversationResponse).metadata?.usage_key;
    if (key === undefined) expect(`${text}${JSON.stringify([...response.headers])}`, name).not.toContain("uuid-pane");
    expect(JSON.parse(text), name).not.toHaveProperty("usage_key");
    found[name] = key;
  }
  return found;
}
const everyone = (key: string | undefined) => ({ owner: key, "watching device": key, guest: key, "another PC": key });
/** The account keys each caller reads from the usage list open to it: another PC has `usage/shared` alone */
async function listed(): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {};
  for (const [name, headers] of Object.entries(callers)) {
    const response = await read(name === "another PC" ? "usage/shared?providers=claude" : "usage?providers=claude", headers);
    found[name] = response.ok ? ((await response.json()) as UsageReport).providers.map((account) => account.key) : [];
  }
  return found;
}

it("names a pane's account to each caller only once that caller's usage list holds it", async () => {
  settings({ showUsage: true });
  expect(await told()).toEqual(everyone(undefined));
  for (const [name, keys] of Object.entries(await listed())) expect(keys.sort(), name).toEqual([OTHER, PANE]);
  expect(await told()).toEqual(everyone(PANE));
});

it("names it to nobody with Plan limits off, though the list was read before", async () => {
  settings({ showUsage: true });
  await listed();
  settings({ showUsage: false });
  expect((await listed())["another PC"]).toEqual([]);
  expect(await told()).toEqual(everyone(undefined));
});

it("names a hidden account to nobody, and again once it is shown", async () => {
  settings({ showUsage: true });
  await listed();
  settings({ usageHidden: [PANE] });
  expect((await listed())["another PC"]).toEqual([OTHER]);
  expect(await told()).toEqual(everyone(undefined));
  settings({ usageHidden: [OTHER] });
  await listed();
  expect(await told()).toEqual(everyone(PANE));
});

it("names a removed account to nobody, at once", async () => {
  settings({ showUsage: true });
  await listed();
  expect(await told()).toEqual(everyone(PANE));
  const removal = await fetch(`${base}/api/usage/accounts`, { method: "DELETE", headers: { ...callers.owner, "content-type": "application/json" }, body: JSON.stringify({ account: PANE }) });
  expect(removal.status).toBe(204);
  expect(await told()).toEqual(everyone(undefined));
});

it("answers a chat it has already read anew when the account comes or goes, and 304 while nothing changed", async () => {
  settings({ showUsage: true });
  await listed();
  const first = await read("pane/conversation?pane_id=p1", callers.owner);
  const again = (etag: string | null) => read("pane/conversation?pane_id=p1", { ...callers.owner, "if-none-match": etag ?? "" });
  expect((await again(first.headers.get("etag"))).status).toBe(304);
  settings({ showUsage: false });
  const without = await again(first.headers.get("etag"));
  expect(without.status).toBe(200);
  expect((await again(without.headers.get("etag"))).status).toBe(304);
});
