import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { unitHerdrOnly } from "../../scripts/test-herdr.ts";
import { BROWSER_TOKENS_DIR } from "../../shared/browser-tools.ts";
import { createServer } from "../index.ts";
import { chromeProgram } from "./chrome.ts";

/**
 * A tab of the server's own browser watched through the server itself, as a phone or a browser does: a device of the
 * PC, one that only watches included, opens LIVE_PATH on the server's port and is sent the tab's pictures, each after
 * the one before was taken.
 */
afterAll(unitHerdrOnly());
const program = chromeProgram(process.platform, process.env);
const key = `claude-${"c".repeat(32)}`, token = "C".repeat(43);
let root: string;
let app: ReturnType<typeof createServer>;
let site: ReturnType<typeof Bun.serve>;
let agent: Browser;
let cookie: string;

/** a socket of the test's, with every message it was sent and a wait for the one it needs */
async function socket(path: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}${path}`, { headers: { cookie } } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  const got: (string | Uint8Array)[] = [];
  let heard = () => {};
  ws.onmessage = (event) => { got.push(typeof event.data === "string" ? event.data : new Uint8Array(event.data as ArrayBuffer)); heard(); };
  await new Promise((open, failed) => { ws.onopen = open; ws.onerror = failed; });
  const until = (told: () => boolean) => told() ? Promise.resolve() : new Promise<void>((done, failed) => {
    const timer = setTimeout(() => failed(new Error("not told in time")), 15_000);
    heard = () => { if (told()) { clearTimeout(timer); done(); } };
  });
  return { ws, got, until };
}

beforeAll(async () => {
  if (program === null) return;
  root = mkdtempSync(join(tmpdir(), "ovis-server-browser-live-"));
  site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<!doctype html><title>Live</title><body>live", { headers: { "content-type": "text/html" } }) });
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: root, token: "", bridgeToken: "bridge-token", tailscaleOwner: null, machines: false, sidecar: false });
  const { preferences, devices, serverBrowser } = app.context.services;
  preferences.set({ settings: { ...preferences.get().settings, builtInBrowser: true } });
  // the endpoint opens once the setting is heard (server/index.ts followBrowserSetting)
  const deadline = Date.now() + 10_000;
  while (serverBrowser?.door.address == null && Date.now() < deadline) await Bun.sleep(20);
  mkdirSync(join(root, BROWSER_TOKENS_DIR), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, BROWSER_TOKENS_DIR, `${key}.token`), token, { mode: 0o600 });
  writeFileSync(join(root, BROWSER_TOKENS_DIR, `${key}.pane`), "p1", { mode: 0o600 });
  agent = await chromium.connectOverCDP(`http://127.0.0.1:${serverBrowser!.door.address}/${token}`, { timeout: 30_000 });
  const page = await agent.contexts()[0]!.newPage();
  await page.goto(`http://a.localhost:${site.port}/`);
  await page.evaluate(() => { let n = 0; setInterval(() => { document.body.textContent = String(n++); }, 50); });
  const watcher = devices.pair(devices.startPairing().code, "Watcher", "watch");
  if (!watcher) throw new Error("Fixture pairing failed");
  cookie = `ovis_device=${watcher.token}`;
}, 60_000);

afterAll(async () => {
  if (program === null) return;
  await agent?.close();
  app.stop();
  app.context.services.serverBrowser?.stop(false);
  site.stop(true);
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(program === null)("watching a tab of the server's own browser through the server", () => {
  it("sends a watching device the tab's pictures, the next only once it took the one before", async () => {
    const listed = await (await fetch(`http://127.0.0.1:${app.port}/api/browser/tabs`, { headers: { cookie } })).json() as { tabs: { id: string }[] };
    expect(listed.tabs).toHaveLength(1);
    const { ws, got, until } = await socket(`/api/browser/live?tab=${listed.tabs[0]!.id}`);
    try {
      await until(() => got.length >= 2);
      expect(got[0]).toBe(JSON.stringify({ type: "hello", ack: true }));
      const first = got[1] as Uint8Array;
      expect([first[0], first[1]]).toEqual([0xff, 0xd8]);
      ws.send(JSON.stringify({ type: "ack" }));
      await until(() => got.length >= 3);
      expect(got[2]).toBeInstanceOf(Uint8Array);
    } finally {
      ws.close();
    }
  }, 60_000);

  it("holds a viewer a PC carried for a phone on the relay to the relay's limits: no acks", async () => {
    const listed = await (await fetch(`http://127.0.0.1:${app.port}/api/browser/tabs`, { headers: { cookie } })).json() as { tabs: { id: string }[] };
    const { ws, got, until } = await socket(`/api/browser/live?tab=${listed.tabs[0]!.id}&limits=relay`);
    try {
      await until(() => got.length >= 1);
      expect(got[0]).toBe(JSON.stringify({ type: "hello", ack: false }));
    } finally {
      ws.close();
    }
  }, 30_000);

  it("tells a viewer of a tab that is no agent's that there is nothing to watch", async () => {
    const { got, until } = await socket("/api/browser/live?tab=NOSUCHTAB");
    await until(() => got.length >= 2);
    expect(got).toEqual([JSON.stringify({ type: "hello", ack: true }), JSON.stringify({ type: "ended", reason: "none" })]);
  }, 30_000);
});
