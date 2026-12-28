import { afterEach, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { OWN_CHROME } from "../../../../next/protocol/v1.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { openAddressPcForward, PERSON_HEADER } from "./address-pc.ts";
import { passOn, passOnSocket } from "./next-pcs.ts";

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
  const machines = { endpoint: () => ({ url: there.url.origin, token: "fictional-token" }), kindOf: () => "hc", stateOf: () => "connected", retryNow: () => undefined } satisfies Parameters<typeof passOn>[0];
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
    const machines = { endpoint: () => endpoint, kindOf: () => "address", stateOf: () => "connected", retryNow: () => undefined } satisfies Parameters<typeof passOn>[0];
    for (const person of [true, false]) await (await passOn(machines, "b", "/v1/panes/p/message", new Request("http://pc/", { method: "POST", headers: { [PERSON_HEADER]: "1" }, body: "{}" }), false, undefined, person)).text();
    expect(heard.splice(0)).toEqual(["1", null]);
  }
});

it("passes on nothing of a program that only a person says of a Chrome of theirs: a PC that the relay reaches could not tell them apart", async () => {
  const heard: string[] = [], there = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => { heard.push(`${request.method} ${new URL(request.url).pathname} ${await request.text()}`); return new Response(); } });
  cleanup.push(() => there.stop(true));
  const machines = { endpoint: () => ({ url: there.url.origin, token: "fictional-token" }), kindOf: () => "relay", stateOf: () => "connected", retryNow: () => undefined } satisfies Parameters<typeof passOn>[0];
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
