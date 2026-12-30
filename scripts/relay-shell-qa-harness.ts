/** The two isolated hosts, local relay and hosted shell used by relay-next-shell-qa.ts. */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { startBunRelay } from "../apps/relay/bun.ts";
import type { FakePushService } from "../apps/host/services/notify/push.fake.ts";
import { decodeOffer, encodeOffer } from "../packages/mux/relay-offer.ts";
import type { RelayOffer } from "../packages/mux/relay-offer.ts";
import { watchCsp } from "./csp-violations.ts";
import type { CspWatch } from "./csp-violations.ts";
import { servePagesSite } from "./pages-static.ts";
import { relayBrowserSocket } from "./relay-browser-bridge.ts";
import type { RelayServerTree } from "./relay-browser-bridge.ts";

export function relayShellHarness(tree: RelayServerTree) {
  const { createServer, RelayService } = tree;
  const repo = join(import.meta.dir, "..");
  const shellDir = mkdtempSync(join(tmpdir(), "ovis-relay-shell-qa-site-"));
  // the hosted shell a lane built for this run and names (SHELL_DIR) is this same build: a copy of it, which the script
  // removes with its folder. Run by itself the script builds its own: a dist-shell/ left in the checkout may be old
  const laneShell = process.env["SHELL_DIR"];
  if (laneShell && existsSync(join(laneShell, "index.html"))) cpSync(laneShell, shellDir, { recursive: true });
  else {
    const built = Bun.spawnSync([process.execPath, "--bun", join(repo, "node_modules/.bin/vite"), "build", "apps/web/client", "--config", "apps/web/bridge/shell.vite.config.ts", "--outDir", shellDir, "--emptyOutDir", "--bypass-lock", "--logLevel", "warn"], { cwd: repo, stdout: "inherit", stderr: "inherit" });
    // nothing else runs yet that would have to be ended
    if (built.exitCode !== 0) {
      rmSync(shellDir, { recursive: true, force: true });
      throw new Error(`the shell build failed with exit code ${built.exitCode}`);
    }
  }

  const RELAY = "wss://relay.test";
  // Many reconnect scenarios share one loopback address and deliberately exceed production's minute budget.
  const relay = startBunRelay({ port: 0, limits: { perAddressPerMinute: 10_000, globalPerMinute: 10_000 } });
  const relayUrl = (url: string): string => {
    const { pathname, search } = new URL(url);
    return `ws://127.0.0.1:${relay.port}${pathname}${search}`;
  };

  function pc(name: string, copyOnSelect: boolean) {
    const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-shell-qa-"));
    const herdrConfigPath = join(stateDir, "config.toml");
    if (copyOnSelect) writeFileSync(herdrConfigPath, "[ui]\ncopy_on_select = true\n");
    const synced = Promise.withResolvers<void>();
    const service = new RelayService({ stateDir, relay: RELAY, connect: (url) => {
      const socket = new WebSocket(relayUrl(url));
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string" && event.data.includes('"sync"')) synced.resolve();
      });
      return socket;
    } });
    const app = createServer({
      port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service,
      pushLoopbackHttp: true, ...copyOnSelect && { herdrConfigPath },
    });
    const base = `http://127.0.0.1:${app.port}`;
    const post = async (path: string) => {
      const response = await fetch(`${base}/api/relay/${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
      const body = await response.text();
      assert.equal(response.status, 200, `${name} relay ${path}: ${body}`);
      return body;
    };
    async function start() {
      await post("start");
      const timer = setTimeout(() => synced.reject(new Error(`${name} did not sync with the relay within 20 s`)), 20_000);
      try { await synced.promise; } finally { clearTimeout(timer); }
      assert.equal(service.status().phase, "online");
    }
    async function offer(): Promise<RelayOffer> {
      const offer = decodeOffer((JSON.parse(await post("offer")) as { url: string }).url);
      assert.ok(offer, `${name} gave no offer`);
      return { ...offer, name };
    }
    return { stateDir, app, service, start, offer };
  }

  const desk = pc("Desk PC", true), laptop = pc("Laptop", false);
  const hostHeard: string[] = [];
  const site = servePagesSite(shellDir, 0, "127.0.0.1", (request) => {
    const url = new URL(request.url);
    hostHeard.push([`${request.method} ${url.pathname}${url.search}`, ...[...request.headers].map(([name, value]) => `${name}: ${value}`)].join("\n"));
  });
  const origin = `http://127.0.0.1:${site.port}`;
  const fakes: FakePushService[] = [];

  const fakePushManager = async (context: BrowserContext, subscriptions: Record<string, FakePushService["subscription"]>): Promise<void> => {
    await context.addInitScript((subscriptions) => {
      const id = /^\/s\/([0-9a-f]{32})\//.exec(location.pathname)?.[1];
      if (id === undefined || subscriptions[id] === undefined) return;
      const held = `qa-push:${id}`;
      const current = (): { endpoint: string; keys: { p256dh: string; auth: string } } => {
        const rotated = localStorage.getItem(`qa-push-json:${id}`);
        return rotated === null ? subscriptions[id]! : JSON.parse(rotated) as { endpoint: string; keys: { p256dh: string; auth: string } };
      };
      const bytes = (key: BufferSource): number[] => [...new Uint8Array(ArrayBuffer.isView(key) ? key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) : key)];
      const made = (key: number[], json = current()) => ({
        endpoint: json.endpoint, expirationTime: null,
        options: { userVisibleOnly: true, applicationServerKey: new Uint8Array(key).buffer },
        toJSON: () => ({ endpoint: json.endpoint, expirationTime: null, keys: json.keys }),
        unsubscribe: async () => { localStorage.removeItem(held); return true; },
      });
      PushManager.prototype.getSubscription = async function () {
        const key = localStorage.getItem(held);
        return (key === null ? null : made(JSON.parse(key) as number[])) as unknown as PushSubscription;
      };
      PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
        const key = bytes(options!.applicationServerKey as BufferSource);
        localStorage.setItem(held, JSON.stringify(key));
        return made(key) as unknown as PushSubscription;
      };
      const settings = JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as Record<string, unknown>;
      localStorage.setItem("ovis:settings", JSON.stringify({ ...settings, alertsOn: true }));
    }, subscriptions);
  };

  const csp: CspWatch[] = [];
  const saved = (page: Page, serverId: string): Promise<{ device_id: string | null; enrollment: string | null } | null> => page.evaluate(async (serverId) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("ovis-relay", 2);
      request.onupgradeneeded = () => {
        for (const name of ["devices", "pending-push"]) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: "server_id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<{ device_id: string | null; enrollment: string | null } | null>((resolve, reject) => {
        const request = db.transaction("devices", "readonly").objectStore("devices").get(serverId);
        request.onsuccess = () => resolve(request.result ? { device_id: request.result.device_id ?? null, enrollment: request.result.account_enrollment?.state ?? null } : null);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }, serverId);

  const open = async (browser: Browser) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", deviceScaleFactor: 2 });
    const sockets: string[] = [];
    await context.routeWebSocket(/^wss:\/\/relay\.test\//, (ws) => {
      sockets.push(ws.url());
      relayBrowserSocket(ws, () => relayUrl(ws.url()));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme: "dark" })));
    csp.push(await watchCsp(page));
    return { context, page, sockets };
  };
  const pairFrom = async (page: Page, offer: RelayOffer): Promise<void> => {
    await page.goto(encodeOffer(offer, origin));
    await page.getByRole("heading", { name: `Connect this device to “${offer.name ?? "this PC"}”?` }).waitFor();
    assert.ok(!(await page.evaluate(() => location.href)).includes("#offer"), "the offer left the address before the question");
    // nobody presses faster than they can read (useMeant)
    await page.waitForFunction((from) => performance.now() - from > 900, await page.evaluate(() => performance.now()));
    await page.getByRole("button", { name: "Connect", exact: true }).click();
  };

  return { desk, laptop, RELAY, relay, shellDir, hostHeard, site, origin, fakes, fakePushManager, csp, saved, open, pairFrom };
}
