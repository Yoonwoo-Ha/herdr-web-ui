import { expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayConnection, relayDevice, relayFixture } from "../relay/test-helpers.ts";
import type { RelayStatus } from "../../../packages/protocol/protocol.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { PERSON_HEADER } from "../services/machines/address-pc.ts";
import { relayKeepsOut } from "./next-routes.ts";

it("lets nobody into /v1 without signing in, nor from another page, and answers a path it does not have in JSON", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, init);
  const signedIn = { authorization: "Bearer secret" };
  expect((await ask("/v1/events")).status).toBe(401);
  expect((await ask("/v1/nothing")).status).toBe(401);
  expect((await ask("/v1/nothing", { headers: signedIn })).status).toBe(404);
  expect((await ask("/v1/panes/p/message", { method: "POST", headers: { ...signedIn, origin: "https://elsewhere.example" } })).status).toBe(403);
  expect(await (await ask("/v1/alerts", { headers: signedIn })).json()).toEqual({ key: expect.stringMatching(/^[\w-]{87}$/) });
  expect((await ask("/v1/alerts", { method: "PUT", headers: signedIn, body: "{}" })).status).toBe(400);
  const events = await ask("/v1/events", { headers: signedIn });
  expect([events.status, events.headers.get("content-type")]).toEqual([200, "text/event-stream"]);
  const { value } = await events.body!.getReader().read();
  expect(new TextDecoder().decode(value)).toContain('data: {"type":"all","entities":[{"kind":"pc"');
}));

it("tells that herdr copies no mark by itself, as its own settings have it by now", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ovis-only-marks-")), config = join(folder, "config.toml");
  writeFileSync(config, "[ui]\ncopy_on_select = false\n");
  try {
    await withTestServer({ token: "secret", machines: false, herdrConfigPath: config }, async ({ port }) => {
      const first = async (): Promise<string> => {
        const { body } = await fetch(`http://127.0.0.1:${port}/v1/events`, { headers: { authorization: "Bearer secret" } }), reader = body!.getReader(), { value } = await reader.read();
        await reader.cancel();
        return new TextDecoder().decode(value);
      };
      expect(await first()).toContain('"only_marks":true');
      writeFileSync(config, "[ui]\ncopy_on_select = true\n");
      expect(await first()).not.toContain("only_marks");
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("tells who is let in which devices are new here, and nobody else, nor of another PC", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = (path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers });
  const signedIn = { authorization: "Bearer secret" };
  expect((await ask("/v1/notices")).status).toBe(401);
  // on this PC alone nobody else reaches it, and nothing puts another Ovis on it here
  expect(await (await ask("/v1/notices", signedIn)).json()).toEqual({ devices: [] });
  expect((await ask("/pc/other/v1/notices", signedIn)).status).toBe(404);
}));

it("tells why the relay lets nobody in by it, and from which day on it will not", () => {
  const now = Date.parse("2026-12-25T00:00:00Z"), later = "2027-01-05T00:00:00Z", before = "2026-12-01T00:00:00Z";
  const why = (pass: Partial<NonNullable<RelayStatus["pass"]>> | undefined, more: Partial<RelayStatus> = {}) => relayKeepsOut({ phase: "online", relay: "", app: "", sessions: 0, blocked: null, error: null, ...pass && { pass: { state: "ok", relay: "ok", enforce_at: null, refused: false, ...pass } }, ...more } as RelayStatus, now);
  const shut = { phase: "error", error_code: "pass_required" } as unknown as Partial<RelayStatus>;
  expect([why(undefined), why({}), why({ state: "no_account" }), why({ state: "limit" }), why({ state: "no_account", refused: true }, { ...shut, phase: "off" }), why({ state: "no_account", refused: true }, { ...shut, blocked: "serve_only" })]).toEqual([null, null, null, null, null, null]);
  expect([why({ state: "no_account", refused: true }, shut), why({ state: "not_listed", refused: true }, shut), why({ state: "limit", refused: true }, shut)]).toEqual([{ why: "sign_in" }, { why: "not_listed" }, { why: "pcs" }]);
  // until that day it goes on, unless the relay refused it already; not for one whose account is named
  expect([why({ state: "no_account", enforce_at: later }), why({ state: "no_account", enforce_at: later, refused: true }, shut), why({ state: "no_account", enforce_at: later }, { account_named: true }), why({ state: "no_account", enforce_at: later, relay: "missing" }, { account_named: true }), why({ state: "limit", enforce_at: later, refused: true })])
    .toEqual([{ why: "sign_in", from: Date.parse(later) }, { why: "sign_in" }, null, { why: "sign_in", from: Date.parse(later) }, null]);
  // while it is tried again before that day nobody can tell, and what was put away stays so
  expect(why({ state: "limit", enforce_at: later, refused: true }, { phase: "connecting" })).toEqual({ why: "other" });
  expect([why({ new_sessions: false, enforced: true }), why({ new_sessions: false, enforced: false, enforce_at: before }), why({ new_sessions: false, enforce_at: before }), why({ new_sessions: false, enforce_at: later })]).toEqual([{ why: "data" }, null, { why: "data" }, null]);
});

it("tells what the relay asks for to who may see to it, and to no device that only watches", () => withTestServer({ token: "secret", machines: false }, async ({ port, context: { services: { devices, relay } } }) => {
  const status = spyOn(relay, "status").mockImplementation(() => ({ phase: "error", relay: "", app: "", sessions: 0, blocked: null, error: null, error_code: "pass_required", pass: { state: "no_account", relay: "missing", enforce_at: null, refused: true } } as unknown as RelayStatus));
  try {
    const told = async (authorization: string): Promise<unknown> => ((await (await fetch(`http://127.0.0.1:${port}/v1/notices`, { headers: { authorization, "x-forwarded-for": "203.0.113.9" } })).json()) as { relay?: unknown }).relay;
    const device = (role: "drive" | "watch"): string => `Device ${devices.pair(devices.startPairing().code, role, role)!.token}`;
    expect([await told("Bearer secret"), await told(device("drive")), await told(device("watch"))]).toEqual([{ why: "sign_in" }, { why: "sign_in" }, undefined]);
  } finally { status.mockRestore(); }
}));

it("tells who signed in with the token of the devices that were let in since their page was opened", () => withTestServer({ token: "secret", machines: false }, async ({ port, context: { services: { devices } } }) => {
  const told = async (age: number): Promise<unknown[]> => ((await (await fetch(`http://127.0.0.1:${port}/v1/notices?age=${age}`, { headers: { authorization: "Bearer secret", "x-forwarded-for": "203.0.113.9" } })).json()) as { devices: { name: string }[] }).devices.map(({ name }) => name);
  devices.match(devices.pair(devices.startPairing().code, "Pixel", "drive")!.token);
  expect(await told(60_000)).toEqual(["Pixel"]);
  const deadline = Date.now() + 10_000;
  while ((await told(1)).length > 0) {
    if (Date.now() > deadline) throw new Error("a page that was opened after it is still told of it");
    await Bun.sleep(5);
  }
}));

it("connects to a terminal only who is signed in, from its own page and with an address that says who looks", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const signedIn = { authorization: "Bearer secret" };
  const first = (query: string, headers: Record<string, string>) => new Promise<unknown>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/panes/p/terminal${query}`, { headers } as never);
    socket.onmessage = ({ data }) => { resolve(JSON.parse(String(data))); socket.close(); };
    socket.onerror = () => resolve("refused");
  });
  const whole = "?viewer=v&columns=80&rows=24";
  expect(await first(whole, {})).toBe("refused");
  expect(await first(whole, { ...signedIn, origin: "https://elsewhere.example" })).toBe("refused");
  expect(await first("?viewer=v", signedIn)).toBe("refused");
  expect(await first(whole, signedIn)).toEqual({ type: "here", mark: expect.any(String), typed: null, goes_on: false, types: true });
}));

it("tells its news over a WebSocket too, a part for each message, to who is signed in and from its own page", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const signedIn = { authorization: "Bearer secret" };
  /** Its first part, or null where nobody lets it in; `leave` settles once the PC knows that it has gone. */
  const open = (headers: Record<string, string>) => new Promise<{ part: string; leave(): Promise<void> } | null>((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/events?reader=r`, { headers } as never), gone = Promise.withResolvers<void>();
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => resolve({ part: new TextDecoder().decode(data as ArrayBuffer), leave: () => { socket.close(); return gone.promise; } });
    socket.onclose = () => { gone.resolve(); resolve(null); };
  });
  expect(await open({})).toBeNull();
  expect(await open({ ...signedIn, origin: "https://elsewhere.example" })).toBeNull();
  const first = await open(signedIn);
  expect(first!.part).toContain('data: {"type":"all","entities":[{"kind":"pc"');
  // and it is the stream of that name, which is told which chats its page shows
  const look = (reader: string) => fetch(`http://127.0.0.1:${port}/v1/look`, { method: "POST", headers: signedIn, body: JSON.stringify({ reader, panes: [] }) }).then(({ status }) => status);
  expect([await look("r"), await look("another")]).toEqual([204, 404]);
  // the page comes again by that name, and only then is the first one known to be over
  const again = await open(signedIn);
  await first!.leave();
  expect(await look("r")).toBe(204);
  await again!.leave();
  expect(await look("r")).toBe(404);
}));

it("connects a phone that comes through the relay to a terminal, and to the page beside it", async () => {
  const fixture = relayFixture();
  try {
    const phone = await relayConnection(fixture, { websocket: fixture.app.context.services.core.socketHandlers });
    await phone.auth(await relayDevice(fixture));
    const said: unknown = await phone.openSocket("/v1/panes/p/terminal?viewer=v&columns=80&rows=24").until(() => true);
    expect(said).toEqual({ type: "here", mark: expect.any(String), typed: null, goes_on: false, types: true });
    const page: unknown = await phone.openSocket("/v1/panes/p/browser?viewer=v&width=390&height=700&sharpness=2.5").until(() => true);
    expect(page).toEqual({ type: "page", uses: true, page: null, tabs: [] });
  } finally { await fixture.close(); }
});

it("tells what the pages are that a person has to a window of Ovis alone, and to no program that asks for them", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = (headers: Record<string, string>, method = "POST") => fetch(`http://127.0.0.1:${port}/v1/pages`, { method, headers: { authorization: "Bearer secret", ...headers } }).then(async (answer) => [answer.status, await answer.json()] as const);
  const window = { origin: `http://127.0.0.1:${port}` };
  expect(await ask({})).toMatchObject([403, { error: { code: "browser_control_person_only" } }]);
  expect((await ask({ origin: "https://elsewhere.example" }))[0]).toBe(403);
  expect(await ask(window)).toEqual([200, { pages: [] }]);
  expect((await ask(window, "PUT"))[0]).toBe(405);
}));

it("lets a window of Ovis alone hand over a file for a web page, and no program", () => withTestServer({ token: "secret", machines: false }, async ({ port, context: { services: { devices } } }) => {
  const send = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/v1/panes/p/browser/pieces?${new URLSearchParams({ name: "cv.pdf", of: "of-one-file", by: "w", size: "3", at: "0" })}`, { method: "POST", headers: { authorization: "Bearer secret", ...headers }, body: "one" }).then(async (answer) => [answer.status, await answer.json()] as const);
  const window = { origin: `http://127.0.0.1:${port}` };
  for (const program of [{}, { ...window, "x-ovis-client": "sdk" }]) expect(await send(program)).toMatchObject([403, { error: { code: "browser_control_person_only" } }]);
  expect(await send({ ...window, authorization: `Device ${devices.pair(devices.startPairing().code, "Viewer", "watch")!.token}` })).toMatchObject([403, { error: { code: "read_only" } }]);
  // this PC shows no pages
  expect(await send(window)).toMatchObject([404, { error: { code: "not_found" } }]);
}));

it("knows a person by their window, here or at another Ovis that says so, and no program that signs in as they do", () => withTestServer({ token: "secret", machines: false }, async ({ port, context: { services: { devices, next } } }) => {
  const fetched = spyOn(next, "fetch"), connected = spyOn(next, "socket"), window = { origin: `http://127.0.0.1:${port}` }, owner = { authorization: "Bearer secret" }, says = { [PERSON_HEADER]: "1" };
  const device = (role: "drive" | "watch"): Record<string, string> => ({ authorization: `Device ${devices.pair(devices.startPairing().code, role, role)!.token}` }), other = device("drive");
  const person = async (headers: Record<string, string>, method = "POST"): Promise<unknown> => {
    fetched.mockClear();
    await (await fetch(`http://127.0.0.1:${port}/v1/chromes`, { method, headers, ...method === "POST" && { body: "{}" } })).text();
    return fetched.mock.calls.map((given) => given[4]).join();
  };
  try {
    expect([await person({ ...owner, ...window }), await person({ ...other, ...window }), await person({ ...other, ...says })]).toEqual(["true", "true", "true"]);
    // the other Ovis says nothing where a program of its PC asks. An agent of this PC may write what it wants
    expect([await person(owner), await person({ ...owner, ...says }), await person({ ...owner, ...window, "x-ovis-client": "sdk" }), await person(other)]).toEqual(["false", "false", "false", "false"]);
    // whoever may only watch does not come so far
    for (const method of ["POST", "GET"]) expect(await person({ ...device("watch"), ...window }, method)).toBe("");
    // at a terminal too: what they say to its agent there is theirs, and an agent of this PC says nothing in their place
    const types = async (headers: Record<string, string>): Promise<unknown> => {
      connected.mockClear();
      await (await fetch(`http://127.0.0.1:${port}/v1/panes/p/terminal`, { headers })).text();
      return connected.mock.calls[0]?.[4];
    };
    expect([await types({ ...owner, ...window }), await types({ ...other, ...window }), await types(other)]).toEqual([true, true, true]);
    expect([await types(owner), await types({ ...owner, ...window, "x-ovis-client": "sdk" }), await types({ ...device("watch"), ...window })]).toEqual([false, false, false]);
  } finally { fetched.mockRestore(); connected.mockRestore(); }
}));

it("says in words that a line is one, and that a PC without a browser of its own shows no page", () => withTestServer({ token: "secret", machines: false }, async ({ port }) => {
  const ask = async (what: string): Promise<unknown[]> => {
    const answer = await fetch(`http://127.0.0.1:${port}/v1/panes/p/${what}`, { headers: { authorization: "Bearer secret" } });
    return [answer.status, ((await answer.json()) as { error: { code: string } }).error.code];
  };
  expect([await ask("terminal"), await ask("browser")]).toEqual([[426, "upgrade_required"], [404, "not_found"]]);
}));
