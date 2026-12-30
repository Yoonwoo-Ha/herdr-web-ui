import { afterEach, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWN_CHROME } from "../../../../packages/wire/v1.ts";
import type { Machine, MachineEvent } from "../../../../packages/protocol/machines.ts";
import { createNext } from "../../../../packages/api/index.ts";
import type { Runtime } from "../../../../packages/api/runtime.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { openAddressPcForward, PERSON_HEADER } from "./address-pc.ts";
import type { MachineManager } from "./machines.ts";
import { nextHost, passOn, passOnSocket } from "./next-pcs.ts";

const cleanup: (() => unknown)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
/** waits, for at most 5 s, until it is so */
const until = async (so: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 500 && !so(); tries++) await Bun.sleep(10);
};
const MIB = 1024 * 1024;

/** Another PC at the end of a line, which takes nothing that is sent to it before it `reads`, and lets in who comes only where it `answers`, or once it `opens`. */
async function pc(answers = true) {
  let line: Socket | undefined, bytes = 0, gone = false, isOpen = false, opens = (): void => undefined;
  const server = createServer((socket) => {
    line = socket.on("error", () => undefined).on("close", () => { gone = true; });
    socket.once("data", (head) => {
      socket.pause();
      const key = /sec-websocket-key: (.+)\r\n/i.exec(String(head))?.[1], accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
      opens = () => { isOpen = true; socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`); };
      if (answers && key) opens();
      socket.on("data", (part) => { bytes += part.length; }).pause();
    });
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  cleanup.push(() => { line?.destroy(); server.close(); });
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    reads: () => void line?.resume(), bytes: () => bytes, gone: () => gone, opens: () => opens(),
    // a word before the answer to its question would break the line
    says: (word: string) => { if (isOpen) line?.write(Buffer.concat([Buffer.from([0x81, word.length]), Buffer.from(word)])); },
  };
}
/** The line to it, straight or as to one that was added by its address, and what its viewer here is told. */
function line(url: string, { forwarded = false, opensMs }: { forwarded?: boolean; opensMs?: number } = {}) {
  const forward = forwarded ? openAddressPcForward(url, "fictional-device-token", () => undefined) : undefined, told: unknown[] = [], closed: (number | undefined)[] = [];
  const passed = passOnSocket({ endpoint: () => forward?.endpoint ?? { url, token: "fictional-token" } }, "b", "/v1/panes/p/terminal?viewer=v&columns=80&rows=24", false, opensMs)!;
  cleanup.push(() => { passed.close(1000); forward?.close(); });
  passed.bind({ send: (message) => told.push(message), close: (code) => { closed.push(code); } });
  return { passed, told, closed };
}

for (const forwarded of [false, true]) it(`lets a large paste wait for a PC that takes it slowly, and what is typed after it${forwarded ? ", where that one was added by its address" : ""}`, async () => {
  const slow = await pc(), { passed, told, closed } = line(slow.url, { forwarded });
  await until(() => { slow.says("here"); return told.length > 0; });
  passed.message(new Uint8Array(10 * MIB));
  passed.message(Buffer.from("\r"));
  passed.message('{"type":"there"}');
  // each has a head of its own: 14 bytes for the large one, and 6 for the others
  const all = 10 * MIB + 14 + 1 + 6 + 16 + 6;
  await until(() => { slow.reads(); return slow.bytes() >= all || closed.length > 0; });
  expect([slow.bytes(), closed]).toEqual([all, []]);
});

for (const answers of [false, true]) it(`gives up a PC that takes nothing${answers ? "" : " and does not answer"} once far more than one message waits for it, and has the viewer come again`, async () => {
  const stuck = await pc(answers), { passed, told, closed } = line(stuck.url);
  if (answers) await until(() => { stuck.says("here"); return told.length > 0; });
  let sent = 0;
  for (; sent < 20 && !closed.length; sent++) {
    passed.message(new Uint8Array(6 * MIB));
    await Bun.sleep(0);
  }
  expect(closed[0]).toBe(1012);
  // three of them are more than one message can be, and the system itself takes a part of the first one
  expect(sent).toBeGreaterThan(3);
  // and it is let go of, with all that waits for it here
  await until(() => { stuck.reads(); return stuck.gone(); });
  expect(stuck.gone()).toBe(true);
  expect(stuck.bytes()).toBeLessThan(12 * MIB);
});

it("lets the answer to a side question take longer than any other answer of a PC", async () => {
  let says = (): void => undefined;
  const there = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(new ReadableStream({ start(answer) {
    answer.enqueue(" ");
    says = () => { answer.enqueue('{"answer":"Yes"}'); answer.close(); };
  } })) }), limit = new AbortController(), limited = spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
  cleanup.push(() => there.stop(true), () => limited.mockRestore());
  const machines = { endpoint: () => ({ url: there.url.origin, token: "fictional-token" }), kindOf: () => "hc", stateOf: () => "connected", retryNow: () => undefined, subscribe: news().subscribe } satisfies Parameters<typeof passOn>[0];
  const ask = async (what: string) => {
    const answer = await passOn(machines, "b", `/v1/panes/p/${what}`, new Request("http://pc/", { method: "POST", body: "{}" }), false), reader = answer.body!.getReader();
    // the first of the blanks that go ahead of it is here
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(" ");
    return { says, rest: reader.read() };
  };
  const aside = await ask("aside"), other = await ask("message");
  const cut = other.rest.then(() => "goes on", (error: unknown) => error instanceof Error ? error.message : error);
  limit.abort(new DOMException("too long", "TimeoutError"));
  expect(await cut).toBe("too long");
  aside.says();
  expect(new TextDecoder().decode((await aside.rest).value)).toBe('{"answer":"Yes"}');
});

it("tells another PC that a person asks where that is sure, and takes nobody's own word for it", async () => {
  const heard: (string | null)[] = [], there = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ headers }) => { heard.push(headers.get(PERSON_HEADER)); return new Response(); } });
  cleanup.push(() => there.stop(true));
  const forward = openAddressPcForward(there.url.origin, "fictional-device-token", () => undefined);
  cleanup.push(() => forward.close());
  for (const endpoint of [{ url: there.url.origin, token: "fictional-token" }, forward.endpoint]) {
    const machines = { endpoint: () => endpoint, kindOf: () => "address", stateOf: () => "connected", retryNow: () => undefined, subscribe: news().subscribe } satisfies Parameters<typeof passOn>[0];
    for (const person of [true, false]) await (await passOn(machines, "b", "/v1/panes/p/message", new Request("http://pc/", { method: "POST", headers: { [PERSON_HEADER]: "1" }, body: "{}" }), false, undefined, person)).text();
    expect(heard.splice(0)).toEqual(["1", null]);
  }
});

it("passes on nothing of a program that only a person says of a Chrome of theirs: a PC that the relay reaches could not tell them apart", async () => {
  const heard: string[] = [], there = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => { heard.push(`${request.method} ${new URL(request.url).pathname} ${await request.text()}`); return new Response(); } });
  cleanup.push(() => there.stop(true));
  const machines = { endpoint: () => ({ url: there.url.origin, token: "fictional-token" }), kindOf: () => "relay", stateOf: () => "connected", retryNow: () => undefined, subscribe: news().subscribe } satisfies Parameters<typeof passOn>[0];
  const asks = async (person: boolean, method: string, path: string, body: string | null = null) => { const { status } = await passOn(machines, "b", path, new Request("http://pc/", { method, body }), false, undefined, person); return [status, heard.splice(0)]; };
  const change = '{"do":"leave","chrome":"c"}', answer = "/v1/panes/p/answer", says = (question: string): string => JSON.stringify({ request: "r", question, options: ["yes"], text: null });
  for (const [path, body] of [["/v1/chromes", change], ["/v1/chromes?", change], [answer, says(`${OWN_CHROME} 1`)]] as const) {
    expect([path, await asks(false, "POST", path, body)]).toEqual([path, [403, []]]);
    expect([path, await asks(true, "POST", path, body)]).toEqual([path, [200, [`POST ${path.replace("?", "")} ${body}`]]]);
  }
  // all else is said as it was
  expect(await asks(false, "POST", answer, says("another"))).toEqual([200, [`POST ${answer} ${says("another")}`]]);
  expect(await asks(false, "POST", "/v1/panes/p/message", "{}")).toEqual([200, ["POST /v1/panes/p/message {}"]]);
  expect(await asks(false, "GET", "/v1/chromes")).toEqual([200, ["GET /v1/chromes "]]);
});

/** Who hears of the PCs: at once how they are, and then with each `tell`. */
function news() {
  const all = new Set<(event: MachineEvent) => void>(), event: MachineEvent = { type: "machines", machines: [] };
  return { subscribe: (listener: (event: MachineEvent) => void) => { all.add(listener); listener(event); return () => { all.delete(listener); }; }, tell: () => { for (const one of [...all]) one(event); }, listens: () => all.size };
}

/** A PC that `answers` a request, and what it hears of the end of an access: the names it was told, and those of the requests. */
function hears(answers: (request: Request) => Response | Promise<Response>, deaf = 0) {
  const named: (string | null)[] = [], ended: (string | null)[] = [], ends = new Set<() => void>();
  const pcs = news();
  let tries = 0;
  const there = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    const { pathname, searchParams } = new URL(request.url), name = searchParams.get("access");
    if (pathname !== "/v1/access/ended") { named.push(name); return answers(request); }
    if (tries++ < deaf) return new Response(null, { status: 502 });
    ended.push(name);
    return new Response(null, { status: 204 });
  } });
  cleanup.push(() => there.stop(true));
  const forward = openAddressPcForward(there.url.origin, "fictional-device-token", () => undefined);
  cleanup.push(() => forward.close());
  const machines = { endpoint: () => forward.endpoint, kindOf: () => "address", stateOf: () => "connected", retryNow: () => undefined, subscribe: pcs.subscribe } satisfies Parameters<typeof passOn>[0];
  const asks = (path: string, method = "POST") => passOn(machines, "b", path, new Request("http://pc/", { method, body: method === "GET" ? null : "{}" }), false, (end) => { ends.add(end); return () => { ends.delete(end); }; }, true);
  return { named, ended, asks, pcs, tries: () => tries, listens: () => ends.size, end: () => { for (const end of [...ends]) end(); } };
}

for (const deaf of [0, 1]) it(`tells another PC that the access of who asked has ended while it still works on that${deaf ? ", again where it did not hear it" : ""}`, async () => {
  const { promise, resolve } = Promise.withResolvers<Response>(), { named, ended, asks, end, pcs, tries } = hears(() => promise, deaf);
  // a name that a device brings is not the one it goes by
  const answer = asks("/v1/panes/p/message?access=of-another-request");
  await until(() => named.length > 0);
  end();
  expect((await answer).status).toBe(502);
  // nobody asks it again and again: it is told as the PCs are heard of the next time
  await until(() => tries() > 0);
  if (deaf) expect(ended).toEqual([]);
  await until(() => { if (deaf) pcs.tell(); return ended.length > 0; });
  resolve(new Response());
  await until(() => pcs.listens() === 0);
  expect(pcs.listens()).toBe(0);
  expect(named[0]).toMatch(/^[\w-]{36}$/);
  expect(ended).toEqual([named[0]!]);
});

it("has a file kept on another PC for who still has access as it gets there, and for nobody else", async () => {
  for (const ends of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "ovis-next-pcs-")), asked = Promise.withResolvers<void>(), free = Promise.withResolvers<void>();
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }), running: async () => { asked.resolve(); await free.promise; return { folder: root, processes: [], session: null }; } } as unknown as Runtime;
    const next = createNext(runtime), over = new Set<() => void>(), done = Promise.withResolvers<void>(), told = Promise.withResolvers<void>();
    cleanup.push(() => next.stop());
    const there = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
      const isFile = new URL(request.url).pathname.endsWith("/files"), answer = await next.fetch(request, undefined, "this PC");
      (isFile ? done : told).resolve();
      return answer!;
    } });
    cleanup.push(() => there.stop(true));
    const forward = openAddressPcForward(there.url.origin, "fictional-device-token", () => undefined);
    cleanup.push(() => forward.close());
    const machines = { endpoint: () => forward.endpoint, kindOf: () => "address", stateOf: () => "connected", retryNow: () => undefined, subscribe: news().subscribe } satisfies Parameters<typeof passOn>[0];
    const answer = passOn(machines, "b", "/v1/panes/p/files?name=a.txt", new Request("http://pc/", { method: "POST", body: "one" }), false, (end) => { over.add(end); return () => { over.delete(end); }; }, true);
    await asked.promise;
    if (ends) { for (const end of over) end(); await told.promise; }
    free.resolve();
    await done.promise;
    expect([ends, (await answer).status, existsSync(join(root, ".ovis")) ? readdirSync(join(root, ".ovis")).filter((name) => name.endsWith("a.txt")).length : 0]).toEqual(ends ? [true, 502, 0] : [false, 200, 1]);
  }
});

it("goes on listening for that where the answer was lost, or something is still to come after it, and else not", async () => {
  const lost = hears(() => new Response(null, { status: 200 })), layout = hears(() => Response.json({ pane: "p" }));
  await (await lost.asks("/v1/panes/p/message")).text();
  await (await lost.asks("/v1/events", "GET")).text();
  expect([lost.listens(), lost.named]).toEqual([0, [expect.any(String), null]]);
  await (await layout.asks("/v1/layout")).text();
  expect(layout.listens()).toBe(1);
  layout.end();
  await until(() => layout.ended.length > 0);
  expect(layout.ended).toEqual(layout.named);
  const limit = new AbortController(), limited = spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal), slow = hears(() => new Promise<Response>(() => {}));
  const answer = slow.asks("/v1/panes/p/message");
  await until(() => slow.named.length > 0);
  limit.abort(new DOMException("too long", "TimeoutError"));
  expect((await answer).status).toBe(504);
  limited.mockRestore();
  slow.end();
  await until(() => slow.ended.length > 0);
  expect(slow.ended).toEqual(slow.named);
});

it("counts what keeping a message costs too, however small it is", async () => {
  const { passed, closed } = line((await pc(false)).url);
  for (let n = 0; n < 100_000 && !closed.length; n++) passed.message("");
  expect(closed[0]).toBe(1012);
});

for (const [what, message, times, all] of [["a large paste", new Uint8Array(10 * MIB), 1, 10 * MIB + 14], ["quick typing", "a", 2_000, 2_000 * (1 + 6)]] as const) it(`lets ${what} wait too while the line to a PC that was added by its address is still opening`, async () => {
  const late = await pc(false), forward = openAddressPcForward(late.url, "fictional-device-token", () => undefined), closed: number[] = [];
  const near = authenticatedWebSocket(`${forward.endpoint.url.replace("http", "ws")}/v1/panes/p/terminal`, forward.endpoint.token) as WebSocket & { ping(): void };
  cleanup.push(() => { near.close(); forward.close(); });
  let heard = false;
  near.addEventListener("pong", () => { heard = true; });
  near.onclose = ({ code }) => void closed.push(code);
  await until(() => near.readyState === WebSocket.OPEN);
  for (let n = 0; n < times; n++) near.send(message);
  near.ping();
  // all of it has come to this end of the line, before the other one is there
  await until(() => heard || closed.length > 0);
  late.opens();
  await until(() => { late.reads(); return late.bytes() >= all || closed.length > 0; });
  expect([late.bytes(), closed]).toEqual([all, []]);
});

it("gives a PC only so long for its first word, though a line on the way there has opened", async () => {
  const [silent, silentToo, slow] = [await pc(false), await pc(), await pc()];
  const lines = [line(silent.url, { opensMs: 100 }), line(silentToo.url, { opensMs: 100 }), line(silent.url, { opensMs: 100, forwarded: true })], late = line(slow.url, { opensMs: 1_000 });
  await until(() => { slow.says("here"); return late.told.length > 0; });
  await until(() => lines.every(({ closed }) => closed.length > 0));
  expect(lines.map(({ closed }) => closed[0])).toEqual([1012, 1012, 1012]);
  // whoever has said it may be silent then
  await Promise.race([Bun.sleep(1_200), until(() => late.closed.length > 0)]);
  expect(late.closed).toEqual([]);
});

it("says of a PC's update whether that PC can be seen here with it", () => {
  const offer = { how: "own", current_version: "0.5.17", updatable: true, reason: null } as const;
  const told = (more: Partial<Machine>) => {
    const list = [{ id: "b", name: "Desk", kind: "address", enabled: true, state: "connected", error: null, snapshot: null, ...more }] as Machine[];
    const [{ update, brings } = {}] = nextHost({ list: () => list } as unknown as MachineManager).others();
    return [update, brings];
  };
  expect([
    told({}), told({ ovis_update: { ...offer, latest_version: "0.5.19" } }), told({ ovis_update: { ...offer, latest_version: "0.6.0" } }),
    told({ ovis_update: { ...offer, latest_version: "0.6.0", updatable: false, reason: "Local changes" } }), told({ ovis_update: { ...offer, latest_version: "0.6.0" }, update_error: "no space" }),
  ]).toEqual([[undefined, undefined], ["offered", undefined], ["offered", true], [undefined, undefined], ["failed", true]]);
});
