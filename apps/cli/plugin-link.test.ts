import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { FakeAccountService } from "../../packages/mux/account-service-fake.ts";
import { accountOsOfPlatform } from "../../packages/protocol/account-asker.ts";
import { generateKeyPair, importPublicKey } from "../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../packages/crypto/relay-server-proof.ts";
import { encodeOffer } from "../../packages/mux/relay-offer.ts";
import { DEFAULT_ACCOUNT_SERVICE } from "../../packages/protocol/web-policy.ts";
import { loadRelayIdentity } from "../host/relay/identity.ts";
import { updateStateDir } from "../host/platform/update-state.ts";
import { link, openedListing } from "./plugin-link.ts";
import { askLine, linkSettings, localApi } from "./plugin-link-local.ts";
import { pairWithRelay } from "./plugin-pair.ts";
import { COMMAND_ALIASES } from "./plugin-runtime.ts";

const ORIGIN = "http://127.0.0.1:7317";
const CLOSING = "The sign-in was only for this and ends with it; nothing of it is kept on this PC.\nCheck: ovis status      Undo: ovis logout\n";
const FINISHED = `Added. Open old-desktop from My PCs.\n${CLOSING}`;
const SERVICE = "https://account.test";
const RELAY = "wss://relay.test";

const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function identity() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-link-"));
  scratch.push(dir);
  return loadRelayIdentity(dir);
}

function relayFields(pc: ReturnType<typeof identity>, extra: Record<string, unknown> = {}) {
  return { phase: "online", blocked: null, server_id: pc.server_id, public_key: pc.public_key, relay: RELAY, name: "old-desktop", ...extra };
}

function localPc(route: (request: Request, path: string) => Response | Promise<Response | undefined> | undefined) {
  const calls: { method: string; path: string; headers: Headers; body: string }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    // as real fetch does: a call made with an aborted signal never leaves
    init?.signal?.throwIfAborted();
    const request = new Request(input, init);
    const url = new URL(request.url);
    calls.push({ method: request.method, path: url.pathname, headers: request.headers, body: request.method === "GET" ? "" : await request.clone().text() });
    if (url.origin !== ORIGIN) throw new TypeError(`unexpected address ${url.origin}`);
    return await route(request, url.pathname) ?? Response.json({ error: { code: "not_found" } }, { status: 404 });
  };
  return { fetch, calls };
}

function clock() {
  let now = Date.parse("2026-11-06T12:00:00Z");
  const waits: number[] = [];
  const due: (() => void)[] = [];
  return {
    now: () => now,
    waits,
    pass: (ms: number) => { now += ms; },
    after: (act: () => void) => { due.push(act); },
    wait: async (ms: number, signal: AbortSignal) => {
      signal.throwIfAborted();
      waits.push(ms);
      await new Promise((resolve) => setTimeout(resolve, 0));
      now += ms;
      const acts = due.splice(0);
      for (const act of acts) act();
      if (acts.length > 0) await new Promise((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
    },
  };
}

async function* answers(...lines: string[]): AsyncGenerator<string> { for (const line of lines) yield line; }

function keyboard() {
  let reader: ((line: IteratorResult<string>) => void) | null = null;
  const kept: string[] = [];
  let begun = "";
  let discards = 0;
  let ended = false;
  const lines: AsyncIterator<string> = {
    next: () => {
      const line = kept.shift();
      if (line !== undefined) return Promise.resolve({ value: line, done: false });
      return ended ? Promise.resolve({ value: undefined, done: true }) : new Promise((resolve) => { reader = resolve; });
    },
  };
  return {
    lines,
    type: (rest: string) => { const line = begun + rest; begun = ""; const resolve = reader; reader = null; if (resolve === null) kept.push(line); else resolve({ value: line, done: false }); },
    begin: (text: string) => { begun += text; },
    discard: () => { discards++; begun = ""; kept.length = 0; return true; },
    end: () => { ended = true; const resolve = reader; reader = null; resolve?.({ value: undefined, done: true }); },
    discards: () => discards,
  };
}

/**
 * A QR code drawn in the terminal, whatever it carries: its three finder squares, top left, top right and
 * bottom left. The rest of the code follows its random payload, so no other run of blocks is certain.
 */
function expectQrCode(text: string): void {
  const rows = text.split("\n");
  const finder = ["█ █▀▀▀█ █", "█ █   █ █", "█ ▀▀▀▀▀ █"];
  const top = rows.findIndex((row) => row.startsWith(finder[0]!));
  // the quiet zone under the code: two module rows to a line, so its last line is all upper halves
  const bottom = rows.findIndex((row, index) => index > top && /^▀+$/.test(row));
  expect(top).toBeGreaterThan(0);
  expect(bottom).toBeGreaterThan(top);
  expect(rows.slice(top, top + 3).map((row) => [row.slice(0, 9), row.slice(-9)])).toEqual(finder.map((line) => [line, line]));
  expect(rows.slice(bottom - 3, bottom).map((row) => row.slice(0, 9))).toEqual(finder);
}

describe("ovis pair --relay", () => {
  it("refuses a server that is not on this machine, before asking it anything", async () => {
    const pc = localPc(() => Response.json({}));
    const out: string[] = [];
    for (const origin of ["http://192.168.0.10:7317", "http://100.64.0.2:7317", "https://pc.example.ts.net"]) {
      const code = await pairWithRelay({ origin, headers: {}, fetch: pc.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: null });
      expect(code).toBe(1);
    }
    expect(pc.calls).toEqual([]);
    expect(out.join("")).toContain("not on a loopback address");
  });

  it("shows the relay link, this PC's ID and the QR code via POST /api/relay/offer only, renewing when it runs out and cancelling on stop", async () => {
    const pc = identity();
    const time = clock();
    const stop = new AbortController();
    let offers = 0;
    const cancels: unknown[] = [];
    const local = localPc(async (request, path) => {
      if (path === "/api/relay" && request.method === "GET") return Response.json({ phase: "online", blocked: null });
      if (path === "/api/relay/offer") {
        expect(request.headers.get("x-ovis-pairing")).toBe("new");
        if (++offers === 2) stop.abort();
        return Response.json({ url: encodeOffer({ v: 1, server_id: pc.server_id, server_public_key: pc.public_key, relay: RELAY, code: String(100000 + offers) }, "https://app.ovis.sh"), expires_at: new Date(time.now() + 600_000).toISOString() });
      }
      if (path === "/api/devices/pair/cancel") { cancels.push(await request.json()); return Response.json({ ok: true }); }
      return undefined;
    });
    const out: string[] = [];
    const code = await pairWithRelay({ origin: ORIGIN, headers: { authorization: "Bearer t0k3n" }, fetch: local.fetch, out: (text) => out.push(text), signal: stop.signal, now: time.now, wait: time.wait, lines: answers(), accountService: null });
    expect(code).toBe(0);
    const text = out.join("");
    expect(text).toContain("https://app.ovis.sh/s/");
    expect(text).toContain(pc.server_id.match(/.{4}/g)!.join(" "));
    expectQrCode(text);
    expect(time.waits).toEqual([600_000]);
    expect(cancels).toEqual([{ code: "100002" }]);
    expect(local.calls.some((call) => call.path === "/api/relay/code" || call.path === "/api/relay/code/cancel")).toBe(false);
    for (const call of local.calls.filter((entry) => entry.method === "POST")) {
      expect(call.headers.get("x-herdr-update")).toBe("1");
      expect(call.headers.get("origin")).toBe(ORIGIN);
      expect(call.headers.get("authorization")).toBe("Bearer t0k3n");
    }
  });

  it("takes the pairing back on an error during renewal too, not only on Ctrl+C", async () => {
    const pc = identity();
    const time = clock();
    let offers = 0;
    const cancels: unknown[] = [];
    const local = localPc(async (request, path) => {
      if (path === "/api/relay" && request.method === "GET") return Response.json({ phase: "online", blocked: null });
      if (path === "/api/relay/offer") {
        if (++offers === 2) return Response.json({ error: { code: "internal_error", message: "internal error (x)" } }, { status: 500 });
        return Response.json({ url: encodeOffer({ v: 1, server_id: pc.server_id, server_public_key: pc.public_key, relay: RELAY, code: "111111" }, "https://app.ovis.sh"), expires_at: new Date(time.now() + 600_000).toISOString(), pairing: { id: "p1" } });
      }
      if (path === "/api/devices/pair/cancel") { cancels.push(await request.json()); return Response.json({ ok: true }); }
      return undefined;
    });
    const out: string[] = [];
    expect(await pairWithRelay({ origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: new AbortController().signal, now: time.now, wait: time.wait, lines: answers(), accountService: null })).toBe(1);
    expect(cancels).toEqual([{ code: "111111", id: "p1" }]);
    expect(out.join("")).toContain("Could not pair through the Ovis relay");
  });

  it("turns the relay on first when it is off, and waits until it is online to ask for an offer", async () => {
    const pc = identity();
    const time = clock();
    const stop = new AbortController();
    let phase = "off";
    const local = localPc((request, path) => {
      if (path === "/api/relay" && request.method === "GET") {
        const current = phase;
        if (phase === "connecting") phase = "online";
        return Response.json({ phase: current, blocked: null });
      }
      if (path === "/api/relay/start") { phase = "connecting"; return Response.json({ phase, blocked: null }); }
      if (path === "/api/relay/offer") {
        stop.abort();
        return Response.json({ url: encodeOffer({ v: 1, server_id: pc.server_id, server_public_key: pc.public_key, relay: RELAY, code: "123456" }, "https://app.ovis.sh"), expires_at: new Date(Date.now() + 600_000).toISOString() });
      }
      if (path === "/api/devices/pair/cancel") return Response.json({ ok: true });
      return undefined;
    });
    const out: string[] = [];
    expect(await pairWithRelay({ origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: stop.signal, now: time.now, wait: time.wait, lines: answers(), accountService: null })).toBe(0);
    expect(local.calls.map((call) => `${call.method} ${call.path}`).slice(0, 5)).toEqual(["GET /api/relay", "POST /api/relay/start", "GET /api/relay", "GET /api/relay", "POST /api/relay/offer"]);
    expectQrCode(out.join(""));
  });

  it("on a machine profile says that it takes devices through its account, and makes and takes back nothing", async () => {
    const local = localPc((request, path) => {
      if (path === "/api/relay" && request.method === "GET") return Response.json({ phase: "online", blocked: null });
      if (path === "/api/relay/offer") return Response.json({ error: { code: "machine_profile", message: "A machine takes devices through its account." } }, { status: 409 });
      if (path === "/api/devices/pair/cancel") return Response.json({ ok: true });
      return undefined;
    });
    const out: string[] = [];
    expect(await pairWithRelay({ origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: null })).toBe(1);
    expect(out.join("")).toBe("This PC runs the machine profile, which takes devices through its Ovis account, not with a code. Run ovis add to add this machine to your Ovis account; every device of that account can then use it.\n");
    expect(local.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual(["/api/relay/offer"]);
  });

  it("takes nothing back when the offer was refused before anything was minted", async () => {
    const local = localPc((request, path) => {
      if (path === "/api/relay" && request.method === "GET") return Response.json({ phase: "online", blocked: null });
      if (path === "/api/relay/offer") return Response.json({ error: { code: "relay_offline", message: "The relay is not reachable." } }, { status: 409 });
      if (path === "/api/devices/pair/cancel") return Response.json({ ok: true });
      return undefined;
    });
    const out: string[] = [];
    expect(await pairWithRelay({ origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: null })).toBe(1);
    expect(local.calls.filter((call) => call.method === "POST").map((call) => call.path)).toEqual(["/api/relay/offer"]);
    expect(out.join("")).not.toContain("Stopped");
  });

  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    it.skipIf(process.platform === "win32")(`takes its offer back when ${signal} ends it, not only on Ctrl+C`, async () => {
      const scratchDir = mkdtempSync(join(tmpdir(), "ovis-pair-signal-"));
      scratch.push(scratchDir);
      const pc = identity();
      const root = join(import.meta.dir, "../..");
      const cancels: unknown[] = [];
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/api/health") return Response.json({ ok: true, herdr: { version: "0.9.5", protocol: 1 }, auth: { required: false, authenticated: true } });
        if (path === "/api/relay") return Response.json({ phase: "online", blocked: null });
        if (path === "/api/relay/offer") {
          return Response.json({ url: encodeOffer({ v: 1, server_id: pc.server_id, server_public_key: pc.public_key, relay: RELAY, code: "123456" }, "https://app.ovis.sh"), expires_at: new Date(Date.now() + 600_000).toISOString() });
        }
        if (path === "/api/devices/pair/cancel") { cancels.push(await request.json()); return Response.json({ ok: true }); }
        return new Response(null, { status: 404 });
      } });
      try {
        mkdirSync(join(scratchDir, "config"));
        writeFileSync(join(scratchDir, "config", ".env"), `PORT=${server.port}\n`);
        const child = Bun.spawn([process.execPath, "apps/cli/plugin.ts", "pair", "--relay"], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: {
          ...process.env, HOST: "127.0.0.1", HERDR_PLUGIN_ROOT: root, HERDR_PLUGIN_CONFIG_DIR: join(scratchDir, "config"),
          HERDR_PLUGIN_STATE_DIR: join(scratchDir, "plugin-state"), OVIS_STATE_DIR: join(scratchDir, "app-state"), OVIS_TOKEN: "",
        } });
        const reader = child.stdout.getReader();
        const decoder = new TextDecoder();
        let stdout = "";
        while (!stdout.includes("Press Ctrl+C to stop")) {
          const chunk = await reader.read();
          if (chunk.done) break;
          stdout += decoder.decode(chunk.value, { stream: true });
        }
        // twice, as a process group and a checkout's handOn passing it on deliver it: the second must not cut the clean-up short
        child.kill(signal);
        child.kill(signal);
        const [stderr, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
        expect(cancels, stderr).toEqual([{ code: "123456" }]);
        expect(exit).toBe(0);
      } finally { await server.stop(true); }
    });
  }
});

describe("openedListing via GET /api/relay", () => {
  it("reads server_id, public_key, relay and name from GET /api/relay and converts public_key to hex", async () => {
    const pc = identity();
    const local = localPc((_request, path) => path === "/api/relay" ? Response.json(relayFields(pc)) : undefined);
    const api = localApi({ origin: ORIGIN, headers: {}, fetch: local.fetch, out: () => undefined, signal: new AbortController().signal, lines: answers(), accountService: SERVICE });
    const listing = await openedListing(api);
    expect(listing.serverId).toBe(pc.server_id);
    expect(listing.entry.label).toBe("old-desktop");
    expect(listing.entry.relay).toBe(RELAY);
    expect(listing.entry.public_key).toBe(Buffer.from(importPublicKey(pc.public_key)).toString("hex"));
    expect(local.calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /api/relay"]);
  });

  it("falls back to server_id prefix when name is absent or null, and refuses missing identity fields", async () => {
    const pc = identity();
    const nameless = localPc((_request, path) => path === "/api/relay" ? Response.json(relayFields(pc, { name: null })) : undefined);
    const listing = await openedListing(localApi({ origin: ORIGIN, headers: {}, fetch: nameless.fetch, out: () => undefined, signal: new AbortController().signal, lines: answers(), accountService: SERVICE }));
    expect(listing.entry.label).toBe(pc.server_id.slice(0, 8));

    const missingKey = localPc((_request, path) => path === "/api/relay" ? Response.json({ phase: "online", blocked: null, server_id: pc.server_id, relay: RELAY }) : undefined);
    await expect(openedListing(localApi({ origin: ORIGIN, headers: {}, fetch: missingKey.fetch, out: () => undefined, signal: new AbortController().signal, lines: answers(), accountService: SERVICE }))).rejects.toThrow("relay identity");
  });
});

describe("askLine dwell and discard", () => {
  it("drops a line typed too soon and drops the first line when terminal input cannot be emptied", async () => {
    const time = clock();
    const keys = keyboard();
    const out: string[] = [];
    const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
    const reading = askLine({ lines: keys.lines, discard: () => false, out: (text) => out.push(text), signal: new AbortController().signal, now: time.now }, "Confirm: ");
    // first line dropped because discard() returned false
    time.pass(2_000);
    keys.type("yes");
    await flush();
    // second line dropped because dwell < 1500ms
    time.pass(500);
    keys.type("yes");
    await flush();
    // third line accepted once dwell elapsed
    time.pass(2_000);
    keys.type("yes");
    expect(await reading).toBe("yes");
    expect(out.join("")).toContain("this terminal's input could not be emptied");
    expect(out.join("")).toContain("came before the question could be read");
  });
});

describe("ovis link / ovis login, on the PC itself", () => {
  it("refuses a server that is not on this machine, before asking it anything", async () => {
    const pc = localPc(() => Response.json({}));
    const out: string[] = [];
    for (const origin of ["http://192.168.0.10:7317", "http://100.64.0.2:7317", "https://pc.example.ts.net"]) {
      const code = await link([], { origin, headers: {}, fetch: pc.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: SERVICE });
      expect(code).toBe(1);
    }
    expect(pc.calls).toEqual([]);
    expect(out.join("")).toContain("not on a loopback address");
  });

  async function pressing(options: {
    args?: string[];
    settings?: Record<string, string | undefined>;
    terminal?: boolean;
    isTty?: boolean;
    service?: string;
    openBrowser?: (url: string) => boolean;
    approve?: (service: FakeAccountService, code: string) => void;
    /** a device of the account presses Add right after that ask (1-based); unset leaves nobody pressing Add */
    pressAfter?: number;
    /** Ctrl+C on that ask (1-based) */
    stopAt?: number;
    /** what is typed at "Is this your account? Type yes": "yes" by default, false types nothing */
    confirm?: string | false;
    /** Ctrl+C once this PC is in an account: as the ask that bound it answers, or as the relay is waited for after it */
    stopWhenBound?: "take" | "relay";
    /** Ctrl+C as this PC is named for its listing's account, before the wait set up anything */
    stopWhenNamed?: boolean;
    /** a device of the account chooses No on the card right after that ask: its own fresh sign-in removes the listing */
    noAfter?: number;
    answer?: (asks: number, state: { account: string | null }) => Response | undefined;
    prepare?: (service: FakeAccountService, pc: ReturnType<typeof identity>, time: ReturnType<typeof clock>) => Promise<void> | void;
    relay?: (state: { account: string | null; named: unknown[] }) => string;
    serviceFetch?: (request: Request, pass: () => Promise<Response>) => Promise<Response>;
  } = {}) {
    const pc = identity();
    const time = clock();
    const serviceUrl = options.service ?? SERVICE;
    const service = new FakeAccountService(time.now);
    service.opensAll = true;
    await options.prepare?.(service, pc, time);
    const stop = new AbortController();
    const state = { account: null as string | null };
    const askedAt: number[] = [];
    const pressed: unknown[] = [];
    const named: unknown[] = [];
    let token = "";
    const pressAdd = async (): Promise<void> => {
      const own = service.issueToken("acct_1");
      const admitted = await service.fetch(new Request(`${serviceUrl}/v1/pcs/${pc.server_id}/admit`, { method: "POST", headers: { authorization: `Bearer ${own}`, "content-type": "application/json" }, body: "{}" }));
      expect(admitted.ok).toBe(true);
    };
    const refuse = (code: string, message: string, status: number) => Response.json({ error: { code, message } }, { status });
    const local = localPc(async (request, path) => {
      if (path === "/api/account/status") return Response.json({ account: state.account, enrolling: false, unlinked: [], removals: [], adds: [], blocked: [] });
      if (path === "/api/relay" && request.method === "GET") {
        if (options.stopWhenBound === "relay" && state.account !== null) stop.abort();
        const phase = options.relay?.({ account: state.account, named }) ?? (state.account === null ? "connecting" : "online");
        return Response.json(relayFields(pc, { phase }));
      }
      if (path === "/api/account/relay-account") {
        named.push((await request.json() as { account?: unknown }).account);
        if (options.stopWhenNamed === true) stop.abort();
        return new Response(null, { status: 204 });
      }
      if (path === "/api/account/one-press") {
        const body = await request.json() as { account?: unknown };
        if (typeof body.account !== "string") return refuse("invalid_account", "Name the account", 400);
        askedAt.push(time.now());
        pressed.push(body.account);
        const asks = askedAt.length;
        if (asks === options.stopAt) { stop.abort(); return refuse("no_admission", "The account service did not admit this PC in one press", 404); }
        const answer = options.answer?.(asks, state) ?? (() => {
          if (state.account !== null) return refuse("in_account", "This PC is already in an account", 409);
          const listed = service.pcs(body.account as string).find((entry) => entry.server_id === pc.server_id);
          if (listed?.admitted_at == null) return refuse("no_admission", "The account service did not admit this PC in one press", 404);
          state.account = body.account as string;
          return Response.json({ account: state.account });
        })();
        if (asks === options.pressAfter) await pressAdd();
        if (options.stopWhenBound === "take" && state.account !== null) stop.abort();
        if (asks === options.noAfter) {
          const removed = await service.fetch(new Request(`${serviceUrl}/v1/pcs/${pc.server_id}`, { method: "DELETE", headers: { authorization: `Bearer ${service.issueToken("acct_1")}` } }));
          expect(removed.status).toBe(204);
        }
        return answer;
      }
      return undefined;
    });
    const out: string[] = [];
    const keys = keyboard();
    const code = await link(options.args ?? [], {
      origin: ORIGIN, headers: {}, fetch: local.fetch, now: time.now, wait: time.wait, signal: stop.signal,
      accountService: serviceUrl, lines: keys.lines, discard: keys.discard, terminal: options.terminal ?? true, isTty: options.isTty ?? true,
      ...options.openBrowser === undefined ? {} : { openBrowser: options.openBrowser },
      ...linkSettings(options.settings ?? {}),
      serviceFetch: async (input, init) => {
        const request = new Request(input, init);
        const pass = () => service.fetch(request);
        const answer = options.serviceFetch ? await options.serviceFetch(request, pass) : await pass();
        if (new URL(request.url).pathname === "/v1/token" && answer.ok) token = (await answer.clone().json() as { access_token: string }).access_token;
        return answer;
      },
      out: (text) => {
        out.push(text);
        const shown = /code:? ([A-Z0-9-]{4,16})\b/.exec(text);
        if (shown) {
          if (options.approve) options.approve(service, shown[1]!);
          else service.approveDevice(shown[1]!, "acct_1");
        }
        // typed once the question could be read
        if (text.includes("Is this your account? Type yes") && options.confirm !== false) { time.pass(2_000); keys.type(options.confirm ?? "yes"); }
      },
    });
    const listed = () => service.pcs("acct_1").filter((entry) => entry.server_id === pc.server_id);
    // the sign-in ends with the run, whatever ended it
    const signedOut = (await service.fetch(new Request(`${serviceUrl}/v1/session`, { headers: { authorization: `Bearer ${token}` } }))).status === 401;
    return { code, out, text: out.join(""), askedAt, pressed, named, service, pc, listed, signedOut, paths: local.calls.map((call) => `${call.method} ${call.path}`) };
  }

  // the id first, with where to compare it; the PCs as what that account lists, which a decoy account can copy
  const ASKED = [
    "     Ovis account acct_1 (signed in with GitHub).",
    "     Compare this ID with Settings → Manage account → Account ID in your",
    "     Ovis app, or with ovis status on a PC you already use.",
    "     That account lists no PCs yet.",
    "     Is this your account? Type yes to add this PC to it: ",
  ].join("\n");
  const LISTED_AND_NAMED = "     This PC is listed in your account as old-desktop.\n\n2/2  Press Add on a device of your account\n     Open Ovis on your phone or another PC and press Add for old-desktop.\n";
  const NO_TERMINAL = "Not run in a terminal, so nobody here can confirm the account that signs in. Run ovis add --account <your account id> (ovis status on a PC already in your account shows the id, and so does Manage account in Settings), or run ovis add in a terminal.\n";

  it("asks whether the account is yours, reads relay identity from GET /api/relay, waits for Add, takes admission, and comes online", async () => {
    const run = await pressing({ pressAfter: 2 });
    expect(run.code).toBe(0);
    // the account is named and confirmed before anything is listed in it
    expect(run.text).toContain(ASKED);
    expect(run.text).toContain(`${LISTED_AND_NAMED}     Waiting… (up to 10:00, Ctrl+C to stop)\n`);
    expect(run.text.endsWith(FINISHED)).toBe(true);
    // asked every six seconds, each time for the account that signed in, until the admission was there
    expect(run.pressed).toEqual(["acct_1", "acct_1", "acct_1"]);
    expect(run.askedAt.map((at) => at - run.askedAt[0]!)).toEqual([0, 6_000, 12_000]);
    // never calls deleted relay routes
    expect(run.paths.filter((path) => [
      "POST /api/relay/offer", "POST /api/relay/code", "POST /api/relay/link", "POST /api/relay/link/close",
      "GET /api/relay/pairings", "GET /api/relay/joins", "POST /api/relay/join",
    ].includes(path))).toEqual([]);
    expect(run.text).not.toContain("QR code");
    expect(run.text).not.toContain("ovis approve");
    // listed, named for its relay pass, and named again once added, which asks for the pass the account now gives
    expect(run.named).toEqual(["acct_1", "acct_1"]);
    expect(run.paths.lastIndexOf("POST /api/account/relay-account")).toBeGreaterThan(run.paths.lastIndexOf("POST /api/account/one-press"));
    expect(run.listed().map((entry) => entry.listed_by_device)).toEqual([false]);
    expect(run.signedOut).toBe(true);
  });

  it("lists this PC with the system it runs, which the card on a device of the account shows while it asks", async () => {
    let fake: FakeAccountService | undefined;
    const seen: unknown[] = [];
    const run = await pressing({
      pressAfter: 1,
      prepare: (service) => { fake = service; },
      answer: (asks) => { if (asks === 1) seen.push(...fake!.pcs("acct_1").map((entry) => entry.asking?.os)); return undefined; },
    });
    expect(run.code).toBe(0);
    expect(seen).toEqual([accountOsOfPlatform(process.platform)]);
  });

  it("names six of the account's PCs in its question, and how many more it lists", async () => {
    const run = await pressing({ confirm: "", prepare: async (service) => {
      for (let index = 1; index <= 7; index++) {
        const other = generateKeyPair().publicKey;
        const put = await service.fetch(new Request(`${SERVICE}/v1/pcs/${deriveServerId(other)}`, { method: "PUT", headers: { authorization: `Bearer ${service.issueToken("acct_1")}`, "content-type": "application/json" },
          body: JSON.stringify({ label: `Desk ${index}`, public_key: Buffer.from(other).toString("hex"), relay: RELAY }) }));
        expect(put.ok).toBe(true);
      }
    } });
    expect(run.text.match(/ {7}- Desk \d/g)).toHaveLength(6);
    expect(run.text).toContain("       and 1 more\n");
  });

  it("lists nothing, and asks this PC nothing, unless yes is typed at the account it names", async () => {
    for (const answer of ["y", "", "no", "yes please"]) {
      const run = await pressing({ confirm: answer });
      expect([answer, run.code]).toEqual([answer, 1]);
      expect(run.text.endsWith("This PC was not listed in that account. Run ovis add again and sign in with your own account.\n")).toBe(true);
      expect(run.listed()).toEqual([]);
      expect(run.pressed).toEqual([]);
      expect(run.paths).not.toContain("POST /api/account/relay-account");
      expect(run.signedOut).toBe(true);
    }
    // the account's own PCs are named in the question, and yes may be typed in any case, full-width too
    const named = await pressing({ confirm: "ＹＥＳ", pressAfter: 1, prepare: async (service) => {
      const other = generateKeyPair().publicKey;
      const put = await service.fetch(new Request(`${SERVICE}/v1/pcs/${deriveServerId(other)}`, { method: "PUT", headers: { authorization: `Bearer ${service.issueToken("acct_1")}`, "content-type": "application/json" },
        body: JSON.stringify({ label: "Desk", public_key: Buffer.from(other).toString("hex"), relay: RELAY }) }));
      expect(put.ok).toBe(true);
    } });
    expect(named.code).toBe(0);
    expect(named.text).toContain(`     Ovis app, or with ovis status on a PC you already use.\n     That account lists:\n       - Desk (added ${new Date(Date.parse("2026-11-06T12:00:00Z")).toISOString().slice(0, 10)})\n     Is this your account?`);
    // every line of the question fits 80 columns
    const question = named.text.slice(named.text.indexOf("     Ovis account acct_1"), named.text.indexOf("Type yes to add this PC to it: ") + 31);
    expect(question.split("\n").every((line) => line.length <= 80)).toBe(true);
  });

  it("refuses before the sign-in where it is not run in a terminal and no --account names the account, in one plain line", async () => {
    for (const [terminal, isTty] of [[false, false], [true, false], [false, true]] as const) {
      const run = await pressing({ terminal, isTty });
      expect([terminal, isTty, run.code]).toEqual([terminal, isTty, 1]);
      expect(run.text).toBe(NO_TERMINAL);
      expect(run.paths).toEqual(["GET /api/account/status", "POST /api/account/one-press"]);
      expect(run.service.requests.filter((line) => line.includes("/signin/") || line.includes("/v1/token"))).toEqual([]);
    }
  });

  it("with --account and no terminal, asks nothing when the account that signed in is that one, and adds the PC in plain lines", async () => {
    for (const args of [["--account", "acct_1"], ["--account=acct_1"]]) {
      const run = await pressing({ args, terminal: false, isTty: false, pressAfter: 1 });
      expect([args, run.code]).toEqual([args, 0]);
      expect(run.text).not.toContain("Is this your account?");
      expect(run.text).toContain("     Ovis account acct_1 (signed in with GitHub) is the one --account names.\n");
      expect(run.text.endsWith(FINISHED)).toBe(true);
      expect(run.text).not.toContain("\x1b");
    }
  });

  it("with --account naming another account than the one that signed in, lists nothing and says so", async () => {
    const run = await pressing({ args: ["--account", "acct_someone_else"], terminal: false, isTty: false, pressAfter: 1 });
    expect(run.code).toBe(1);
    expect(run.text.endsWith("Signed in to Ovis account acct_1, not the one --account names (acct_someone), so this PC was not listed in it. Run ovis add again and sign in with that account.\n")).toBe(true);
    expect(run.listed()).toEqual([]);
    expect(run.pressed).toEqual([]);
    expect(run.signedOut).toBe(true);
    // a start shorter than ovis status shows names no account
    const short = await pressing({ args: ["--account", "acct"], terminal: false, isTty: false });
    expect(short.code).toBe(1);
    expect(short.listed()).toEqual([]);
  });

  it("under the fleet preview, takes the press only at a terminal, and asks there even with --account", async () => {
    const refused = await pressing({ settings: { OVIS_PREVIEW: "fleet" }, args: ["--account", "acct_1"], terminal: false, isTty: false });
    expect(refused.code).toBe(1);
    expect(refused.text).toBe("Adding this PC needs a terminal: there it asks whether the account that signed in is yours. Run ovis add in a terminal (over ssh, run ssh -t).\n");
    expect(refused.paths).toEqual(["GET /api/account/status", "POST /api/account/one-press"]);
    const asked = await pressing({ settings: { OVIS_PREVIEW: "fleet" }, args: ["--account", "acct_1"], pressAfter: 1 });
    expect(asked.code).toBe(0);
    expect(asked.text).toContain(ASKED);
    const declined = await pressing({ settings: { OVIS_PREVIEW: "fleet" }, args: ["--account", "acct_1"], confirm: "" });
    expect(declined.code).toBe(1);
    expect(declined.listed()).toEqual([]);
  });

  it("says why and fails before sign-in when this PC does not take one-press add (owner_only or older)", async () => {
    for (const [status, code, expected] of [
      [403, "owner_only", "does not count this terminal as the PC itself"],
      [404, "not_found", "cannot take an Add pressed on your phone"],
    ] as const) {
      const local = localPc((_request, path) => {
        if (path === "/api/account/status") return Response.json({ account: null, enrolling: false });
        if (path === "/api/account/one-press") return Response.json({ error: { code, message: code } }, { status });
        return undefined;
      });
      const out: string[] = [];
      const exit = await link([], { origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: SERVICE, terminal: true, isTty: true });
      expect([code, exit]).toEqual([code, 1]);
      expect(out.join("")).toContain(expected);
      expect(local.calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /api/account/status", "POST /api/account/one-press"]);
    }
  });

  it("says this PC is in the account, and how to undo it, when Ctrl+C comes as the ask that bound it answers or while the relay is waited for", async () => {
    for (const when of ["take", "relay"] as const) {
      const run = await pressing({ pressAfter: 1, stopWhenBound: when, relay: () => "connecting" });
      expect([when, run.code]).toEqual([when, 0]);
      expect(run.text.endsWith("Stopped. This PC is in Ovis account acct_1 all the same: your devices can open old-desktop from My PCs once its relay is online. If that is not your account, run ovis logout now.\n")).toBe(true);
      expect(run.text).not.toContain("in no account");
      expect(run.listed().map((entry) => entry.listed_by_device)).toEqual([false]);
    }
  });

  it("as the ten minutes end, finds a bind whose answer was lost, and takes an Add the last ask found this PC in the account by", async () => {
    const lost = await pressing({ pressAfter: 100, answer: (asks, state) => {
      if (asks !== 101) return undefined;
      state.account = "acct_1";
      return Response.json({ error: { code: "account_unavailable", message: "fetch failed" } }, { status: 503 });
    } });
    expect(lost.code).toBe(0);
    expect(lost.text).not.toContain("Nobody pressed Add");
    expect(lost.text.endsWith(FINISHED)).toBe(true);

    const joined = await pressing({ pressAfter: 101, prepare: (service) => { service.pcAddProofs = false; }, answer: (asks, state) => {
      if (asks !== 102) return undefined;
      state.account = "acct_1";
      return Response.json({ error: { code: "in_account", message: "This PC is already in an account" } }, { status: 409 });
    } });
    expect(joined.code).toBe(0);
    expect(joined.text.endsWith(FINISHED)).toBe(true);
  });

  it("stops after the ten minutes Add is offered for, takes this PC off the account's list, and says it is in no account", async () => {
    const run = await pressing();
    expect(run.code).toBe(1);
    expect(run.askedAt.at(-1)! - run.askedAt[0]!).toBe(600_000);
    expect(run.text).toContain("Nobody pressed Add for old-desktop within 10 minutes of its listing. This PC was taken off your account's list; it is in no account. Run ovis add to try again.\n");
    expect(run.listed()).toEqual([]);
    expect(run.signedOut).toBe(true);
  });

  it("takes the admission of an Add pressed as the ten minutes ran out, rather than calling it not added", async () => {
    const run = await pressing({ pressAfter: 101, prepare: (service) => { service.pcAddProofs = false; } });
    expect(run.code).toBe(0);
    expect(run.pressed).toHaveLength(102);
    expect(run.text).not.toContain("Nobody pressed Add");
    expect(run.text.endsWith(FINISHED)).toBe(true);
  });

  it("Ctrl+C while it waits takes this PC off the account's list, says it is in no account, and ends the sign-in", async () => {
    const run = await pressing({ stopAt: 2 });
    expect(run.code).toBe(1);
    expect(run.text.endsWith("Stopped. This PC was taken off your account's list; it is in no account. Run ovis add to try again.\n")).toBe(true);
    expect(run.listed()).toEqual([]);
    expect(run.signedOut).toBe(true);
  });

  it("Ctrl+C as the wait is set up, right after the listing, takes this PC off the account's list too", async () => {
    const run = await pressing({ stopWhenNamed: true });
    expect(run.code).toBe(1);
    expect(run.pressed).toEqual([]);
    expect(run.text.endsWith("Stopped. This PC was taken off your account's list; it is in no account. Run ovis add to try again.\n")).toBe(true);
    expect(run.listed()).toEqual([]);
    expect(run.signedOut).toBe(true);
  });

  it("Ctrl+C after a device pressed Add leaves the listing that device admitted, and says to run add again to finish", async () => {
    const run = await pressing({ pressAfter: 1, stopAt: 2 });
    expect(run.code).toBe(1);
    expect(run.text.endsWith("Stopped. This PC is in no account yet, but your account still lists it. A device may have pressed Add just now. Run ovis add again to finish adding it.\n")).toBe(true);
    expect(run.listed().map((entry) => entry.admitted_at !== null)).toEqual([true]);
  });

  /** an earlier run listed this PC with a sign-in of its own, `ago` before this run */
  const listedEarlier = (ago: number) => async (service: FakeAccountService, pc: ReturnType<typeof identity>, time: ReturnType<typeof clock>): Promise<void> => {
    const token = service.issueToken("acct_1", { device: true });
    const put = await service.fetch(new Request(`${SERVICE}/v1/pcs/${pc.server_id}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "old-desktop", public_key: Buffer.from(importPublicKey(pc.public_key)).toString("hex"), relay: RELAY }) }));
    expect(put.ok).toBe(true);
    time.pass(ago);
  };

  it("waits only for what is left of an earlier run's ten minutes, and says the listing it could not take off is still there", async () => {
    const run = await pressing({ prepare: listedEarlier(4 * 60_000) });
    expect(run.code).toBe(1);
    const [, minutes, seconds] = /Waiting… \(up to (\d+):(\d\d), Ctrl\+C to stop\)/.exec(run.text) ?? [];
    expect(Number(minutes)).toBe(5);
    expect(run.askedAt.at(-1)! - run.askedAt[0]!).toBe((5 * 60 + Number(seconds)) * 1000);
    expect(run.text).toContain("Nobody pressed Add for old-desktop within 10 minutes of its listing. This PC is in no account yet, but your account still lists it. On a device of your account, choose No or Remove from my account on its card, then run ovis add again.\n");
    expect(run.listed()).toHaveLength(1);
  });

  it("waits for nothing when an earlier run's listing is past its ten minutes, and says how to start over", async () => {
    const run = await pressing({ prepare: listedEarlier(11 * 60_000) });
    expect(run.code).toBe(1);
    expect(run.pressed).toEqual([]);
    expect(run.text).toContain("more than 10 minutes ago, so your devices no longer offer Add for it. On a device of your account, choose No or Remove from my account on its card, then run ovis add again.\n");
    expect(run.text).not.toContain("2/2");
  });

  it("says how to re-add a PC its account lists as its own already, with no Add waiting for it and no --approve hint", async () => {
    const run = await pressing({ prepare: async (service, pc, time) => {
      const put = await service.fetch(new Request(`${SERVICE}/v1/pcs/${pc.server_id}`, { method: "PUT", headers: { authorization: `Bearer ${service.issueToken("acct_1")}`, "content-type": "application/json" },
        body: JSON.stringify({ label: "old-desktop", public_key: Buffer.from(importPublicKey(pc.public_key)).toString("hex"), relay: RELAY }) }));
      expect(put.ok).toBe(true);
      time.pass(5 * 60_000);
    } });
    expect(run.code).toBe(1);
    expect(run.pressed).toEqual(["acct_1"]);
    expect(run.text).toContain("Your account lists this PC already, so your devices offer no Add for it, and no Add pressed in the last 10 minutes waits for it. Remove this PC from your account in Ovis on another device, then run ovis add again.\n");
    expect(run.text).not.toContain("--approve");
    expect(run.listed()).toHaveLength(1);
  });

  it("says so when a device of the account chose No for this PC", async () => {
    const run = await pressing({ noAfter: 2 });
    expect(run.code).toBe(1);
    expect(run.text).toContain("Nobody pressed Add for old-desktop within 10 minutes of its listing. Your account no longer lists this PC (a device chose No); it is in no account. Run ovis add to try again.\n");
  });

  it("says which other account this PC joined meanwhile, and takes it off the list of the one that signed in", async () => {
    const run = await pressing({ answer: (asks, state) => { if (asks === 2) state.account = "acct_other0000"; return undefined; } });
    expect(run.code).toBe(1);
    expect(run.text).toContain("This PC joined another Ovis account (acct_other00), not the one you signed in to (acct_1). It is not on the list of the account you signed in to. If that was not you, open Settings → PCs & devices on this PC and choose Revoke all.\n");
    expect(run.listed()).toEqual([]);
  });

  it("waits longer between asks while the account service does not answer this PC, says so once, and still takes the admission", async () => {
    const run = await pressing({ pressAfter: 2, answer: (asks) => asks <= 2 ? Response.json({ error: { code: "account_unavailable", message: "fetch failed" } }, { status: 503 }) : undefined });
    expect(run.code).toBe(0);
    expect(run.text.split("The account service did not answer this PC just now. Still waiting…").length).toBe(2);
    expect(run.askedAt.map((at) => at - run.askedAt[0]!)).toEqual([0, 15_000, 30_000]);
  });

  it("says why when this PC refuses the admission, and takes it off the account's list", async () => {
    const run = await pressing({ answer: () => Response.json({ error: { code: "identity_changed", message: "This PC's relay identity was reset while it was being added. Add it again." } }, { status: 409 }) });
    expect(run.code).toBe(1);
    expect(run.text.endsWith("Could not add this PC: This PC's relay identity was reset while it was being added. Add it again. This PC was taken off your account's list; it is in no account. Run ovis add to try again.\n")).toBe(true);
    expect(run.listed()).toEqual([]);
  });

  it("says this PC is added even when its relay does not come online in time", async () => {
    const run = await pressing({ pressAfter: 1, relay: () => "connecting" });
    expect(run.code).toBe(0);
    expect(run.text).toContain(`Added: this PC is in your account (acct_1), but its Ovis relay did not come online within 30 seconds. Your devices can open old-desktop from My PCs once it does (ovis status says when).\n${CLOSING}`);
    expect(run.text).not.toContain("ovis approve");
  });

  it("links a PC whose Ovis relay asks for a pass: it signs in and names its account before waiting for the relay", async () => {
    const run = await pressing({ pressAfter: 1, relay: ({ named }) => named.length === 0 ? "error" : "online" });
    expect([run.code, run.named]).toEqual([0, ["acct_1", "acct_1"]]);
    expect(run.text.endsWith(FINISHED)).toBe(true);
  });

  it("shows the Ovis link page and its code, with a QR code, when the account service has it", async () => {
    const run = await pressing({
      pressAfter: 1,
      prepare: (service) => service.offerLinkPage(["github", "google"]),
      approve: (service, shown) => service.approveOnLinkPage(shown, "acct_1", "google"),
    });
    expect(run.code).toBe(0);
    expect(run.text).toContain(`${SERVICE}/link`);
    expect(run.text).not.toContain("github.com/login/device");
    expectQrCode(run.text);
    expect(run.listed()).toHaveLength(1);
  });

  it("opens the link page with its code filled in where this PC's desktop has a browser, and says which code to check", async () => {
    const opened: string[] = [];
    const run = await pressing({
      pressAfter: 1,
      prepare: (service) => service.offerLinkPage(["github", "google"]),
      approve: (service, shown) => service.approveOnLinkPage(shown, "acct_1", "google"),
      openBrowser: (url) => { opened.push(url); return true; },
    });
    expect(run.code).toBe(0);
    expect(opened).toHaveLength(1);
    const page = new URL(opened[0]!);
    expect(`${page.origin}${page.pathname}`).toBe(`${SERVICE}/link`);
    expect(run.text).toContain(`  ${opened[0]}`);
    expect(run.text).not.toContain("Or scan this");
  });

  it("without a browser, shows the address and the code to type, with the QR code of the filled-in page", async () => {
    const run = await pressing({
      pressAfter: 1,
      prepare: (service) => service.offerLinkPage(["github", "google"]),
      approve: (service, shown) => service.approveOnLinkPage(shown, "acct_1", "google"),
      openBrowser: () => false,
    });
    expect(run.code).toBe(0);
    expect(run.text).toContain(`1. On any device, open: ${SERVICE}/link`);
    expectQrCode(run.text);
  });

  it("names the sign-ins of the link page only at the real account service: a test copy may ask for another", async () => {
    for (const [service, named] of [[SERVICE, false], [DEFAULT_ACCOUNT_SERVICE, true]] as const) {
      const run = await pressing({
        service, pressAfter: 1,
        prepare: (fake) => fake.offerLinkPage(["github", "google"]),
        approve: (fake, shown) => fake.approveOnLinkPage(shown, "acct_1", "google"),
      });
      expect(run.code).toBe(0);
      expect(run.text).toContain(`${service}/link`);
      expect([run.text.includes("Then continue with GitHub or Google there."), run.text.includes("Then sign in there.")]).toEqual([named, !named]);
    }
  });

  it("uses GitHub's device page when the link page refuses with 429", async () => {
    const run = await pressing({
      pressAfter: 1,
      prepare: (service) => service.offerLinkPage(["github", "google"]),
      serviceFetch: (request, pass) => new URL(request.url).pathname === "/v1/signin/ovis/device"
        ? Promise.resolve(Response.json({ error: { code: "rate_limited", message: "" } }, { status: 429 }))
        : pass(),
    });
    expect(run.code).toBe(0);
    expect(run.text).toContain("https://github.com/login/device");
  });

  it("--github and --google keep the provider's own device page, even where the link page exists", async () => {
    const run = await pressing({
      args: ["--google"], pressAfter: 1,
      prepare: (service) => service.offerLinkPage(["github", "google"]),
    });
    expect(run.code).toBe(0);
    expect(run.text).toContain("https://www.google.com/device");
  });

  it("uses the device page the service offers when it has no link page", async () => {
    const run = await pressing({
      pressAfter: 1,
      prepare: (service) => service.offerSignIns(["google"], ["google"]),
    });
    expect(run.code).toBe(0);
    expect(run.text).toContain("https://www.google.com/device");
  });

  it("says how to make room when the account service refuses the listing with 409 directory_full, and keeps every other refusal's text", async () => {
    const refusing = (code: string) => pressing({
      serviceFetch: (request, pass) => new URL(request.url).pathname.startsWith("/v1/pcs/") && request.method === "PUT"
        ? Promise.resolve(Response.json({ error: { code, message: "no room" } }, { status: 409 }))
        : pass(),
    });
    const full = await refusing("directory_full");
    expect(full.code).toBe(1);
    expect(full.out.at(-1)).toStartWith("Could not link this PC: ");
    expect(full.out.at(-1)).toContain("ovis add again");
    expect(full.text).not.toContain("directory_full");
    const other = await refusing("conflict");
    expect(other.code).toBe(1);
    expect(other.out.at(-1)).toBe("Could not link this PC: The account service answered 409 (conflict)\n");
  });

  it("run again while the account's other devices are still coming in, it waits for them without a sign-in", async () => {
    const time = clock();
    let looks = 0;
    let until = 4;
    const local = localPc((_request, path) => path === "/api/account/status" ? Response.json({ account: "acct_1", enrolling: ++looks < until, unlinked: [], removals: [], adds: [], blocked: [] }) : undefined);
    const out: string[] = [];
    const base = { origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text: string) => out.push(text), signal: new AbortController().signal, lines: answers(), now: time.now, wait: time.wait, accountService: SERVICE,
      serviceFetch: () => { throw new Error("no sign-in is needed to wait"); } };
    expect(await link([], base)).toBe(0);
    expect(looks).toBe(4);
    expect(out[0]).toContain("its account's other devices are not in yet");
    expect(out.at(-1)).toBe("This PC is in an Ovis account (acct_1): every device of that account can use it.\n");
    out.length = 0;
    until = Infinity;
    expect(await link([], base)).toBe(1);
    expect(out.at(-1)).toBe("Stopped waiting after 30 minutes: this PC is in the account, but its other devices are not in yet. Open the Ovis app on the phone that added it, then run this again.\n");
    expect(local.calls.every((call) => call.path === "/api/account/status")).toBe(true);
  });

  it("with --account naming another account than the one this PC is in, fails and names the way out, never switching it", async () => {
    const account = "acct_0123456789abcdef";
    const local = localPc((_request, path) => path === "/api/account/status" ? Response.json({ account, unlinked: [], removals: [], adds: [], blocked: [] }) : undefined);
    const run = async (args: string[]) => {
      const out: string[] = [];
      const code = await link(args, { origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: SERVICE, terminal: false, isTty: false });
      return { code, text: out.join("") };
    };
    for (const other of ["acct_2", "acct_0123456789abcdeX", "acct_0123456789ab_"]) {
      const refused = await run(["--account", other]);
      expect([other, refused.code]).toEqual([other, 1]);
      expect(refused.text).toBe("This PC is in another Ovis account (acct_0123456). Run ovis logout to take it out of that one first, then run ovis add again.\n");
    }
    for (const same of [account, account.slice(0, 12)]) expect(await run(["--account", same])).toEqual({ code: 0, text: "This PC is already in an Ovis account (acct_0123456).\n" });
    expect(local.calls.map((call) => call.path).every((path) => path === "/api/account/status")).toBe(true);
  });

  it("does not sign in when this PC is already in an account, or when the account service is off", async () => {
    let account: string | null = "acct_1";
    const local = localPc((_request, path) => path === "/api/account/status" ? Response.json({ account, unlinked: [], removals: [], adds: [], blocked: [] }) : undefined);
    const out: string[] = [];
    const base = { origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text: string) => out.push(text), signal: new AbortController().signal, lines: answers() };
    expect(await link([], { ...base, accountService: SERVICE })).toBe(0);
    expect(out.join("")).toBe("This PC is already in an Ovis account (acct_1).\n");
    out.length = 0;
    account = null;
    expect(await link([], { ...base, accountService: null })).toBe(1);
    expect(out.join("")).toContain("pair --relay");
    expect(local.calls.map((call) => call.path)).toEqual(["/api/account/status", "/api/account/status"]);
  });

  it("does not wait for the account's other devices when this PC says they are in (enrolling: false)", async () => {
    const local = localPc((_request, path) => path === "/api/account/status" ? Response.json({ account: "acct_1", enrolling: false, unlinked: [], removals: [], adds: [], blocked: [] }) : undefined);
    const out: string[] = [];
    const time = clock();
    const code = await link([], { origin: ORIGIN, headers: {}, fetch: local.fetch, now: time.now, wait: time.wait, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: SERVICE });
    expect(code).toBe(0);
    expect(out.join("")).toBe("This PC is already in an Ovis account (acct_1).\n");
    expect(time.waits).toEqual([]);
  });

  it("says the Ovis on this PC is too old for link, rather than failing on an unknown route", async () => {
    const local = localPc((_request, path) => path === "/api/account/status" ? Response.json({ error: { code: "not_found", message: "unknown endpoint /api/account/status" } }, { status: 404 }) : undefined);
    const out: string[] = [];
    expect(await link([], { origin: ORIGIN, headers: {}, fetch: local.fetch, out: (text) => out.push(text), signal: new AbortController().signal, lines: answers(), accountService: SERVICE })).toBe(1);
    expect(out.join("")).toContain("Settings → Updates");
  });

  it("runs the copy of link and pair --relay the app updated to, as phone-setup does", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "ovis-link-release-"));
    scratch.push(scratchDir);
    const root = join(import.meta.dir, "../..");
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => new URL(request.url).pathname === "/api/health"
      ? Response.json({ ok: true, herdr: { version: "0.9.5", protocol: 1 }, auth: { required: false, authenticated: true } })
      : new Response(null, { status: 404 }) });
    try {
      const updates = updateStateDir(root, server.port!, join(scratchDir, "app-state"));
      const release = join(updates, "release-test");
      mkdirSync(join(release, "scripts"), { recursive: true });
      writeFileSync(join(release, "scripts", "plugin.ts"), 'console.log("active release", process.argv.slice(2).join(" "));');
      const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, windowsHide: true }).stdout.toString().trim();
      writeFileSync(join(updates, "current.json"), JSON.stringify({ source_revision: revision, directory: release }));
      mkdirSync(join(scratchDir, "config"));
      writeFileSync(join(scratchDir, "config", ".env"), `PORT=${server.port}\n`);
      for (const [args, expected] of [
        [["login", "--no-browser"], "active release link --no-browser"],
        [["pair", "--relay"], "active release pair --relay"],
      ] as const) {
        const child = Bun.spawn([process.execPath, "apps/cli/plugin.ts", ...args], { cwd: root, windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: {
          ...process.env, HOST: "127.0.0.1", HERDR_PLUGIN_ROOT: root, HERDR_PLUGIN_CONFIG_DIR: join(scratchDir, "config"),
          HERDR_PLUGIN_STATE_DIR: join(scratchDir, "plugin-state"), OVIS_STATE_DIR: join(scratchDir, "app-state"),
        } });
        const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        expect(exit, stderr).toBe(0);
        expect(stdout).toContain(expected);
      }
    } finally { await server.stop(true); }
  });

  it("add refuses non-terminal under the fleet preview, set in its environment or in the plugin's settings file", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "ovis-link-preview-"));
    scratch.push(scratchDir);
    const root = join(import.meta.dir, "../..");
    const paths: string[] = [];
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => {
      const path = new URL(request.url).pathname;
      paths.push(`${request.method} ${path}`);
      if (path === "/api/health") return Response.json({ ok: true, herdr: { version: "0.9.5", protocol: 1 }, auth: { required: false, authenticated: true } });
      if (path === "/api/account/status") return Response.json({ account: null, enrolling: false, unlinked: [], removals: [], adds: [], blocked: [] });
      if (path === "/api/account/one-press") return Response.json({ error: { code: "invalid_account", message: "Name the account" } }, { status: 400 });
      return new Response(null, { status: 404 });
    } });
    try {
      mkdirSync(join(scratchDir, "config"));
      const run = async (preview: string | undefined, args: string[], settings = ""): Promise<[string, number]> => {
        paths.length = 0;
        writeFileSync(join(scratchDir, "config", ".env"), `PORT=${server.port}\n${settings}`);
        const environment: Record<string, string | undefined> = {
          ...process.env, HOST: "127.0.0.1", HERDR_PLUGIN_ROOT: root, HERDR_PLUGIN_CONFIG_DIR: join(scratchDir, "config"),
          HERDR_PLUGIN_STATE_DIR: join(scratchDir, "plugin-state"), OVIS_STATE_DIR: join(scratchDir, "app-state"), OVIS_TOKEN: "",
          OVIS_ACCOUNT_SERVICE_URL: "https://account.test", OVIS_PREVIEW: preview, OVIS_CLI_NAME: "",
        };
        if (preview === undefined) delete environment["OVIS_PREVIEW"];
        const child = Bun.spawn([process.execPath, "apps/cli/plugin.ts", ...args], { cwd: root, windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: environment });
        const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        expect(stderr).toBe("");
        return [stdout, exit];
      };
      const fleetRefusal = "Adding this PC needs a terminal: there it asks whether the account that signed in is yours. Run ovis add in a terminal (over ssh, run ssh -t).\n";
      for (const args of [["add"], ["login"], ["add", "--account", "acct_1"]]) {
        expect([args, ...await run("fleet", args)]).toEqual([args, fleetRefusal, 1]);
        expect(paths).toEqual(["GET /api/health", "GET /api/account/status", "POST /api/account/one-press"]);
      }
      expect(await run("", ["add"])).toEqual([NO_TERMINAL, 1]);
      expect(await run(undefined, ["add"])).toEqual([NO_TERMINAL, 1]);
      expect(await run(undefined, ["add"], "OVIS_PREVIEW=fleet\n")).toEqual([fleetRefusal, 1]);
      expect(await run("other", ["add"], "OVIS_PREVIEW=fleet\n")).toEqual([fleetRefusal, 1]);
      expect(await run(undefined, ["add"], "OVIS_PREVIEW=fleet\nOVIS_CLI_NAME=/opt/wrapper/bin/ovis-wrapper\n")).toEqual([fleetRefusal.replace("Run ovis add", "Run /opt/wrapper/bin/ovis-wrapper add"), 1]);
      expect(await run("fleet", ["add"], "OVIS_PREVIEW=\n")).toEqual([NO_TERMINAL, 1]);
    } finally { await server.stop(true); }
  });

  it("add and login are names of link", () => {
    expect(COMMAND_ALIASES).toEqual({ add: "link", login: "link" });
  });

  it.skipIf(process.platform === "win32")("passes a SIGTERM on to the copy of pair --relay the app updated to, so it can take its offer back", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "ovis-link-release-term-"));
    scratch.push(scratchDir);
    const root = join(import.meta.dir, "../..");
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 404 }) });
    try {
      const updates = updateStateDir(root, server.port!, join(scratchDir, "app-state"));
      const release = join(updates, "release-test");
      mkdirSync(join(release, "scripts"), { recursive: true });
      writeFileSync(join(release, "scripts", "plugin.ts"), 'process.on("SIGTERM", () => { console.log("release took its code back"); process.exit(0); }); console.log("release ready"); setTimeout(() => process.exit(3), 10_000);');
      const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, windowsHide: true }).stdout.toString().trim();
      writeFileSync(join(updates, "current.json"), JSON.stringify({ source_revision: revision, directory: release }));
      mkdirSync(join(scratchDir, "config"));
      writeFileSync(join(scratchDir, "config", ".env"), `PORT=${server.port}\n`);
      const child = Bun.spawn([process.execPath, "apps/cli/plugin.ts", "pair", "--relay"], { cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe", env: {
        ...process.env, HOST: "127.0.0.1", HERDR_PLUGIN_ROOT: root, HERDR_PLUGIN_CONFIG_DIR: join(scratchDir, "config"),
        HERDR_PLUGIN_STATE_DIR: join(scratchDir, "plugin-state"), OVIS_STATE_DIR: join(scratchDir, "app-state"),
      } });
      const decoder = new TextDecoder();
      let stdout = "";
      const reader = child.stdout.getReader();
      while (!stdout.includes("release ready")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        stdout += decoder.decode(chunk.value, { stream: true });
      }
      child.kill("SIGTERM");
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        stdout += decoder.decode(chunk.value, { stream: true });
      }
      expect(stdout).toContain("release took its code back");
      expect(await child.exited).toBe(0);
    } finally { await server.stop(true); }
  });
});
