/**
 * What every part of scripts/relay-shell-browser-qa.ts shares: the Bun relay, the PC servers on the isolated herdr test
 * session, the built shell served as Pages would serve it, the bridge between the browser and the relay, and the page
 * helpers. The parts read it through `relayShellHarness`; `relay`, `synced2` and `browser`, which a part replaces, are
 * read and written through the object, so that every part sees the one in use.
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { startBunRelay } from "../apps/relay/bun.ts";
import type { BunRelay } from "../apps/relay/bun.ts";
import type { FakePushService } from "../apps/host/services/notify/push.fake.ts";
import { exportPublicKey, generateKeyPair, openDaemonSecureChannel } from "../packages/mux/relay-e2ee.ts";
import type { SecureChannel, Transport } from "../packages/mux/relay-e2ee.ts";
import { encodeFrame, FrameType } from "../packages/mux/relay-mux.ts";
import { decodeOffer, encodeOffer } from "../packages/mux/relay-offer.ts";
import type { RelayOffer } from "../packages/mux/relay-offer.ts";
import { watchCsp } from "./csp-violations.ts";
import type { CspWatch } from "./csp-violations.ts";
import { loadPagesSite, servePagesSite } from "./pages-static.ts";
import { relayBrowserSocket } from "./relay-browser-bridge.ts";
import type { RelayServerTree } from "./relay-browser-bridge.ts";
import { bytesToHex } from "@noble/hashes/utils.js";
import { answerServerChallenge, deriveServerId } from "../packages/crypto/relay-server-proof.ts";

export function deferred<T>() {
  let resolve = (_value: T): void => {};
  let reject = (_error: unknown): void => {};
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export async function bounded<T>(promise: Promise<T>, what: string, ms = 20_000): Promise<T> {
  const late = deferred<T>();
  const timer = setTimeout(() => late.reject(new Error(`${what}: not within ${ms} ms`)), ms);
  try { return await Promise.race([promise, late.promise]); } finally { clearTimeout(timer); }
}

export interface BridgeSocket { url: string; assigned: Promise<string | ArrayBuffer>; pcAnswered: Promise<void>; answeredRelay: Promise<void>; answeredPc: Promise<void>; bytes: { in: number; out: number }; ended: boolean }
export class Bridge {
  mode: "carry" | "hold" | "silent" = "carry";
  release = deferred<void>();
  readonly sockets: BridgeSocket[] = [];
  private readonly waiters: ((socket: BridgeSocket) => void)[] = [];
  private readonly pending: BridgeSocket[] = [];
  private readonly watchers = new Set<() => void>();
  opened(socket: BridgeSocket): void {
    this.sockets.push(socket);
    const waiter = this.waiters.shift();
    if (waiter) waiter(socket); else this.pending.push(socket);
    this.changed();
  }
  changed(): void { for (const watcher of [...this.watchers]) watcher(); }
  /** settles once `holds` is true of the sockets, checked as each opens or ends */
  until(holds: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const check = (): void => { if (holds()) { this.watchers.delete(check); resolve(); } };
      this.watchers.add(check);
      check();
    });
  }
  next(): Promise<BridgeSocket> {
    const ready = this.pending.shift();
    return ready ? Promise.resolve(ready) : new Promise((resolve) => this.waiters.push(resolve));
  }
}
export interface Seeded { server_id: string; server_public_key: string; name: string; device_id?: string }
export interface Opened { context: BrowserContext; page: Page; bridge: Bridge }

/** The shared servers, relay, built shell and page helpers, started in the order the checks rely on. */
/** `next`: the shell has the new screens and their first page in it (OVIS_NEXT_SHELL=1, OVIS_NEXT_DOOR=1), which the one that a lane built has not. */
export async function relayShellHarness(tree: RelayServerTree, { next = false }: { next?: boolean } = {}) {
  const { createServer, RelayService } = tree;
  const repo = join(import.meta.dir, "..");
  const evidence = process.env["UI_EVIDENCE_DIR"] || null;
  if (evidence) mkdirSync(evidence, { recursive: true });
  const keep = (name: string, text: string): void => { if (evidence) writeFileSync(join(evidence, name), text); };
  const shot = async (page: Page, name: string): Promise<void> => { if (evidence) await page.screenshot({ path: join(evidence, `task-16-${name}.png`) }); };

  const shellDir = mkdtempSync(join(tmpdir(), "ovis-relay-shell-qa-site-"));
  // the hosted shell a lane built for this run and names (SHELL_DIR) is this same build: a copy of it, which the script
  // removes with its folder. Run by itself the script builds its own: a dist-shell/ left in the checkout may be old
  const laneShell = process.env["SHELL_DIR"];
  if (!next && laneShell && existsSync(join(laneShell, "index.html"))) cpSync(laneShell, shellDir, { recursive: true });
  else {
    const built = Bun.spawnSync([process.execPath, "--bun", join(repo, "node_modules/.bin/vite"), "build", "apps/web", "--mode", "shell", "--outDir", shellDir, "--emptyOutDir", "--bypass-lock", "--logLevel", "warn"], { cwd: repo, stdout: "inherit", stderr: "inherit", env: { ...process.env, ...next && { OVIS_NEXT_SHELL: "1", OVIS_NEXT_DOOR: "1" } } });
    // nothing else runs yet that would have to be ended
    if (built.exitCode !== 0) {
      rmSync(shellDir, { recursive: true, force: true });
      throw new Error(`the shell build failed with exit code ${built.exitCode}`);
    }
  }

  const RELAY = "wss://relay.test";
  const OTHER_KEY = generateKeyPair().publicKey;
  const OTHER_ID = deriveServerId(OTHER_KEY);


  // Many reconnect scenarios share one loopback address and deliberately exceed production's minute budget.
  const relayOptions = { port: 0, limits: { perAddressPerMinute: 10_000, globalPerMinute: 10_000 } };
  let relay: BunRelay | null = startBunRelay(relayOptions);
  let relayPort = relay.port;
  const relayUrl = (url: string): string => { const target = new URL(url); return `ws://127.0.0.1:${relayPort}${target.pathname}${target.search}`; };
  let synced = deferred<void>();
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-relay-shell-qa-"));
  const herdrConfigPath = join(stateDir, "config.toml");
  writeFileSync(herdrConfigPath, "[ui]\ncopy_on_select = true\n");
  const dataSockets = new Set<WebSocket>();
  const socketsChanged = new EventTarget();
  const service = new RelayService({ stateDir, relay: RELAY, connect: (url) => {
    const socket = new WebSocket(relayUrl(url));
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string" && event.data.includes('"sync"')) synced.resolve();
    });
    const counted = (): void => {
      dataSockets.add(socket);
      socketsChanged.dispatchEvent(new Event("change"));
      socket.addEventListener("close", () => { dataSockets.delete(socket); socketsChanged.dispatchEvent(new Event("change")); });
    };
    if (new URL(url).searchParams.has("connection_id")) counted();
    // a warm socket is a phone's connection from the moment the relay binds it to one
    else if (new URL(url).searchParams.has("warm")) {
      socket.addEventListener("message", (event) => { if (typeof event.data === "string" && event.data.includes('"bound"')) counted(); });
    }
    return socket;
  } });
  const pcConnections = (count: number, what: string): Promise<void> => bounded(new Promise<void>((resolve) => {
    const check = (): void => { if (dataSockets.size === count) { socketsChanged.removeEventListener("change", check); resolve(); } };
    socketsChanged.addEventListener("change", check);
    check();
  }), what);
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, sidecar: false, relay: service, pushLoopbackHttp: true, herdrConfigPath });
  const base = `http://127.0.0.1:${app.port}`;
  const devices = app.context.services.devices;
  const relayApi = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1" } });
  const startPcRelay = async (): Promise<void> => {
    synced = deferred<void>();
    const response = await relayApi("/start");
    const body = await response.text();
    assert.equal(response.status, 200, `relay start: ${body}`);
    await bounded(synced.promise, "the PC's control socket synced with the relay");
    assert.equal(service.status().phase, "online");
  };
  const stopPcRelay = async (): Promise<void> => {
    assert.equal((await relayApi("/stop")).status, 200);
    assert.equal(service.status().phase, "off");
  };
  const restartRelay = async (): Promise<void> => {
    synced = deferred<void>();
    relay = startBunRelay(relayOptions);
    relayPort = relay.port;
    await bounded(synced.promise, "the PC reconnected to the restarted relay", 45_000);
  };

  const hostRequests: string[] = [];
  /** The same with all of their headers. */
  const hostHeard: string[] = [];
  const site = servePagesSite(shellDir, 0, "127.0.0.1", (request) => {
    const url = new URL(request.url);
    const referer = request.headers.get("referer");
    hostRequests.push(`${request.method} ${url.pathname}${url.search}${referer ? ` referer=${referer}` : ""}`);
    hostHeard.push([`${request.method} ${url.pathname}${url.search}`, ...[...request.headers].map(([name, value]) => `${name}: ${value}`)].join("\n"));
  });
  const origin = `http://127.0.0.1:${site.port}`;
  const pages = loadPagesSite(shellDir);

  const serverOffer = async (name = "Desk PC"): Promise<RelayOffer> => {
    const response = await relayApi("/offer");
    const body = await response.text();
    assert.equal(response.status, 200, `offer: ${body}`);
    const offer = decodeOffer((JSON.parse(body) as { url: string }).url);
    if (!offer) throw new Error("the PC gave no offer");
    return { ...offer, name };
  };
  const offerUrl = (offer: RelayOffer): string => encodeOffer(offer, origin);
  const scopeOf = (serverId: string): string => `${origin}/s/${serverId}/`;


  async function bridgeRelay(context: BrowserContext, bridge: Bridge): Promise<void> {
    await context.routeWebSocket(/^wss:\/\/relay\.test\//, (ws) => {
      const assigned = deferred<string | ArrayBuffer>();
      const pcAnswered = deferred<void>();
      const answeredRelay = deferred<void>();
      const answeredPc = deferred<void>();
      const socket: BridgeSocket = { url: ws.url(), assigned: assigned.promise, pcAnswered: pcAnswered.promise, answeredRelay: answeredRelay.promise, answeredPc: answeredPc.promise, bytes: { in: 0, out: 0 }, ended: false };
      bridge.opened(socket);
      if (bridge.mode === "silent") return;
      let frames = 0;
      let sent = 0;
      relayBrowserSocket(ws, () => relayUrl(ws.url()), (bytes, data) => {
        frames += 1;
        socket.bytes.in += bytes;
        if (frames === 1) assigned.resolve(data); else pcAnswered.resolve();
      }, bridge.mode === "hold" ? bridge.release.promise : undefined, (bytes) => {
        sent += 1;
        socket.bytes.out += bytes;
        if (sent === 1) answeredRelay.resolve(); else answeredPc.resolve();
      }, () => { socket.ended = true; bridge.changed(); });
    });
  }

  async function scriptedPc(behaviour: "refuse" | "stall", name: string) {
    const keys = generateKeyPair();
    const serverId = deriveServerId(keys.publicKey);
    const proofQuery = `proof=1&public_key=${bytesToHex(keys.publicKey)}`;
    const sockets: WebSocket[] = [];
    const dataFor = (connectionId: string): void => {
      const socket = new WebSocket(`ws://127.0.0.1:${relayPort}/v1/ws?server_id=${serverId}&role=server&connection_id=${connectionId}&v=1&${proofQuery}`);
      socket.binaryType = "arraybuffer";
      sockets.push(socket);
      const transport: Transport = {
        onmessage: null, onclose: null, onerror: null,
        send: (data) => { socket.send(data); }, close: (code, reason) => socket.close(code, reason),
      };
      let proved = false;
      socket.onmessage = (event) => {
        if (!proved) {
          const answer = answerServerChallenge(event.data, keys.secretKey, { server_id: serverId, role: "data", connection_id: connectionId });
          assert.ok(answer, "scripted PC received its proof challenge");
          proved = true;
          socket.send(answer);
          return;
        }
        transport.onmessage?.({ data: event.data as string | ArrayBuffer, isBinary: typeof event.data !== "string" });
      };
      socket.onclose = (event) => transport.onclose?.(event.code, event.reason);
      let channel: SecureChannel | undefined;
      let incoming = Promise.resolve();
      const opening = openDaemonSecureChannel(transport, { daemonKeyPair: keys, events: {
        onmessage: () => {
          if (behaviour === "stall") return;
          incoming = incoming.then(async () => {
            await opening;
            await channel?.send(encodeFrame({ type: FrameType.SESSION_ERROR, flags: 0, stream_id: 0,
              payload: { code: "unsupported_version", message: "This PC speaks another relay protocol" } }).slice().buffer);
          }).catch(() => socket.close());
        },
      } }).then((opened) => { channel = opened; return opened; });
      opening.catch(() => socket.close());
    };
    const control = new WebSocket(`ws://127.0.0.1:${relayPort}/v1/ws?server_id=${serverId}&role=server&v=1&${proofQuery}`);
    sockets.push(control);
    control.onmessage = (event) => {
      const answer = answerServerChallenge(event.data, keys.secretKey, { server_id: serverId, role: "control", connection_id: null });
      if (answer) { control.send(answer); return; }
      const value = JSON.parse(String(event.data)) as { type: string; connection_id?: string; connection_ids?: string[] };
      if (value.type === "sync") for (const id of value.connection_ids ?? []) dataFor(id);
      else if (value.type === "connected" && value.connection_id) dataFor(value.connection_id);
    };
    await bounded(new Promise<void>((resolve, reject) => { control.onopen = () => resolve(); control.onerror = () => reject(new Error("scripted PC: relay refused")); }), "scripted PC control socket");
    const offer: RelayOffer = { v: 1, server_id: serverId, server_public_key: exportPublicKey(keys.publicKey), relay: RELAY, code: "123456", name };
    return { offer, serverId, stop: () => { for (const socket of sockets) socket.close(); } };
  }

  const stateDir2 = mkdtempSync(join(tmpdir(), "ovis-relay-shell-qa-2-"));
  let synced2 = deferred<void>();
  const service2 = new RelayService({ stateDir: stateDir2, relay: RELAY, connect: (url) => {
    const socket = new WebSocket(relayUrl(url));
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string" && event.data.includes('"sync"')) synced2.resolve();
    });
    return socket;
  } });
  const app2 = createServer({ port: 0, hostname: "127.0.0.1", stateDir: stateDir2, token: "", tailscaleOwner: null, sidecar: false, relay: service2, pushLoopbackHttp: true });
  const base2 = `http://127.0.0.1:${app2.port}`;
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

  let browser: Browser | undefined;
  const csp: CspWatch[] = [];
  const report: string[] = [];
  const started = Date.now();
  const note = (line: string): void => { report.push(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`); };

  /** Saved PCs, written as next/bridge/lib/relay/device.ts writes them, with a real non-extractable key. */
  const seed = async (page: Page, entries: Seeded[]): Promise<void> => {
    await page.evaluate(async (entries) => {
      const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("ovis-relay", 2);
        request.onupgradeneeded = () => {
          for (const name of ["devices", "pending-push"]) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: "server_id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("devices", "readwrite");
        for (const entry of entries) {
          tx.objectStore("devices").put({ ...entry, relay: "wss://relay.test", device_id: entry.device_id ?? "stale-device", private_key: keys.privateKey, public_spki: "spki", label: "QA phone" });
        }
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    }, entries);
  };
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

  const open = async (options: { width?: number; height?: number; theme?: "dark" | "light"; clock?: boolean; mode?: Bridge["mode"] } = {}): Promise<Opened> => {
    if (!browser) throw new Error("no browser");
    const mobile = (options.width ?? 390) < 600;
    const context = await browser.newContext({ viewport: { width: options.width ?? 390, height: options.height ?? 844 }, colorScheme: options.theme ?? "dark", deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
    const bridge = new Bridge();
    bridge.mode = options.mode ?? "carry";
    await bridgeRelay(context, bridge);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    if (options.clock) {
      const time = new Date("2026-10-30T00:00:00Z");
      await page.clock.install({ time });
      await page.clock.pauseAt(new Date(time.getTime() + 1000));
    }
    // a test that sets qa-language in the tab's sessionStorage reloads in that language
    await page.addInitScript((theme) => localStorage.setItem("ovis:settings", JSON.stringify({ language: sessionStorage.getItem("qa-language") ?? "en", theme })), options.theme ?? "dark");
    csp.push(await watchCsp(page));
    return { context, page, bridge };
  };
  const state = (page: Page, name: string) => page.locator(`main[data-relay-state="${name}"]`);
  const inApp = async (page: Page): Promise<void> => {
    await page.locator(".app").waitFor();
    assert.equal(await page.locator("main[data-relay-state]").count(), 0, "the shell's screen is gone once the app is up");
  };
  const pairedStraightIn = async (page: Page): Promise<void> => {
    await page.locator(".app").waitFor();
    assert.equal(await page.locator('[role=dialog][data-add-pc-phase="ready"]').count(), 0, "no Ready checkpoint stands before the app after a pairing");
  };
  const pairFrom = async (page: Page, offer: RelayOffer): Promise<void> => {
    await page.goto(offerUrl(offer));
    if (next) {
      await page.getByRole("heading", { name: `Connect this device to “${offer.name ?? "this PC"}”?` }).waitFor();
      assert.ok(!(await page.evaluate(() => location.href)).includes("#offer"), "the offer left the address before the question");
      // a press counts only once the question could be read (useMeant)
      await page.waitForFunction((from) => performance.now() - from > 900, await page.evaluate(() => performance.now()));
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      return;
    }
    await state(page, "confirm").waitFor();
    await page.getByRole("heading", { name: `Pair with ${offer.name ?? "this PC"}?` }).waitFor();
    assert.ok(!(await page.evaluate(() => location.href)).includes("#offer"), "the offer left the address before the question");
    await page.getByRole("button", { name: "Pair", exact: true }).click();
    await state(page, "connecting").waitFor();
  };


  return {
    tree, createServer, RelayService, repo, evidence, keep, shot, RELAY, OTHER_KEY, OTHER_ID, relayUrl, synced, stateDir, herdrConfigPath, service, pcConnections, app, base, devices, startPcRelay, stopPcRelay, restartRelay, shellDir, hostRequests, hostHeard, site, origin, pages, serverOffer, offerUrl, scopeOf, bridgeRelay, scriptedPc, stateDir2, service2, app2, base2, fakes, fakePushManager, csp, report, started, note, seed, saved, open, state, inApp, pairedStraightIn, pairFrom,
    get relay(): BunRelay | null { return relay; },
    set relay(value: BunRelay | null) { relay = value; },
    get synced2() { return synced2; },
    set synced2(value: ReturnType<typeof deferred<void>>) { synced2 = value; },
    get browser(): Browser | undefined { return browser; },
    set browser(value: Browser | undefined) { browser = value; },
  };
}

export type RelayShellHarness = Awaited<ReturnType<typeof relayShellHarness>>;
