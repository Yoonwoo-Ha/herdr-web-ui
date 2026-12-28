import { afterEach, expect, it } from "bun:test";
import type { Event, Pane, Pc } from "../protocol/v1.ts";
import { createNext, type Host, type Next } from "./index.ts";
import { until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";

const runtime = { kind: "herdr", read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }) } as unknown as Runtime;
const quiet: Host = { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, typed: () => {}, seen: () => {}, mute: () => {}, muted: () => false, server: () => undefined, others: () => [], ask: async () => Response.json({}, { status: 404 }) };
const desk: Pc = { kind: "pc", name: "far", runtime: "herdr", version: "1", problem: null, workspaces: [] };

const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0)) end(); });

/** What somebody who reads the stream is told, as it comes. */
async function reads(next: Next, query = "?others"): Promise<Event[]> {
  const told: Event[] = [], leave = new AbortController();
  const { body } = (await next.fetch(new Request(`http://pc/v1/events${query}`), (end) => { leave.signal.addEventListener("abort", end); return () => {}; }))!;
  ends.push(() => leave.abort());
  void (async () => {
    let text = "";
    for await (const part of body!) {
      const lines = (text + new TextDecoder().decode(part)).split("\n\n");
      text = lines.pop()!;
      told.push(...lines.filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice("data: ".length)) as Event));
    }
  })();
  return told;
}

/** Another PC whose stream the test writes. */
function far() {
  const asked: string[] = [];
  let say: ((event: Event) => void) | undefined, cut = (): void => {};
  type Say = NonNullable<typeof say>;
  const answer = (path: string, signal: AbortSignal): Response => {
    asked.push(path);
    return new Response(new ReadableStream<Uint8Array>({ start(stream) {
      say = (event) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
      cut = () => { say = undefined; stream.close(); };
      signal.addEventListener("abort", () => { try { cut(); } catch { /* it was cut before */ } });
    } }));
  };
  return { asked, answer, say: async (event: Event) => (await until(() => say) as Say)(event), cut: () => cut(), read: () => say !== undefined };
}

it("tells of every PC on one stream, asks each once for all who read, and only while somebody does", async () => {
  const there = far(), next = createNext(runtime, null, { ...quiet, others: () => [{ id: "b", name: "far" }], ask: async (_, path, signal) => there.answer(path, signal) });
  const [one, two, alone] = await Promise.all([reads(next), reads(next), reads(next, "")]);
  await there.say({ type: "all", entities: [desk] });
  await there.say({ type: "change", put: [{ ...desk, version: "2" }], gone: [] });
  const ofB = (told: Event[]) => told.filter(({ pc }) => pc === "b");
  await until(() => ofB(one!).length >= 2 && ofB(two!).length >= 2);
  expect(ofB(one!).at(-1)).toEqual({ type: "change", pc: "b", put: [{ ...desk, version: "2" }], gone: [] });
  // who comes later is told what is known, and a PC that is asked by another one tells of itself only
  expect(ofB(await until(async () => { const late = await reads(next); await until(() => ofB(late).length); return late; }))).toEqual([{ type: "all", pc: "b", entities: [{ ...desk, version: "2" }] }]);
  expect(alone!.every(({ pc }) => pc === undefined)).toBe(true);
  expect(there.asked).toEqual(["/v1/events"]);
  for (const end of ends.splice(0)) end();
  await until(() => !there.read());
});

it("says of a PC at once that it is away and why, and that it is back, while the others go on", async () => {
  const there = far();
  const next = createNext(runtime, null, { ...quiet, others: () => ["b", "off", "old", "slow"].map((id) => ({ id, name: id })), ask: async (pc, path, signal) => {
    if (pc === "b") return there.answer(path, signal);
    if (pc === "slow") return new Promise<Response>((_, fail) => signal.addEventListener("abort", fail));
    return Response.json({ error: { code: pc === "old" ? "pc_update_required" : "machine_offline" } }, { status: 503 });
  } });
  const told = await reads(next);
  await there.say({ type: "all", entities: [desk] });
  await until(() => told.length >= 4);
  there.cut();
  await until(() => told.length >= 5);
  await there.say({ type: "all", entities: [desk] });
  await until(() => told.length >= 6);
  expect(told.slice(0, 4).map((event) => event.type === "away" ? `${event.pc} ${event.why}` : event.pc ?? "own").sort()).toEqual(["b", "off off", "old update", "own"]);
  expect(told.slice(4)).toEqual([{ type: "away", pc: "b", why: "off" }, { type: "all", pc: "b", entities: [desk] }]);
});

it("asks a PC that was away again as soon as this one says that it is back", async () => {
  const there = far(), hear: ((pc: string) => void)[] = [];
  let on = false;
  const next = createNext(runtime, null, { ...quiet, others: () => [{ id: "b", name: "far" }], onBack: (listener) => { hear.push(listener); }, ask: async (_, path, signal) => on ? there.answer(path, signal) : new Response(null, { status: 503 }) });
  const told = await reads(next);
  await until(() => told.some(({ type }) => type === "away"));
  on = true;
  for (const listener of hear) listener("b");
  await Bun.sleep(0);
  expect(there.asked).toEqual(["/v1/events"]);
});

it("tells whether a pane there is muted here, as soon as it is, and not whether it is there", async () => {
  const there = far(), muted = new Set<string>(), pane: Pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "", folder: "/" };
  const next = createNext(runtime, null, { ...quiet, muted: (pane, pc) => muted.has(`${pc} ${pane}`), mute: (pane, on, pc) => { if (on) muted.add(`${pc} ${pane}`); else muted.delete(`${pc} ${pane}`); }, others: () => [{ id: "b", name: "far" }], ask: async (_, path, signal) => there.answer(path, signal) }), told = await reads(next);
  const last = () => told.findLast(({ pc }) => pc === "b");
  await there.say({ type: "all", entities: [desk, { ...pane, quiet: true }] });
  await until(last);
  expect(last()).toEqual({ type: "all", pc: "b", entities: [desk, pane] });
  muted.add("b p");
  await there.say({ type: "change", put: [], gone: [] });
  await until(() => JSON.stringify(last()).includes('"quiet":true'));
  const answer = await next.fetch(new Request("http://pc/v1/mute", { method: "POST", body: JSON.stringify({ pane: "p", pc: "b", on: false }) }));
  expect(answer!.status).toBe(204);
  await until(() => !JSON.stringify(last()).includes('"quiet":true'));
});

it("tells of a terminal there that ended whether it is muted here, by the id today's Ovis has for it", async () => {
  const there = far(), ended = [{ id: "p", own: "w2:p", at: 1, title: "Logs", agent: null }, { id: "q", at: 2, title: "Fix", agent: null, quiet: true }];
  const next = createNext(runtime, null, { ...quiet, muted: (pane, pc) => `${pc} ${pane}` === "b w2:p", others: () => [{ id: "b", name: "far" }], ask: async (_, path, signal) => there.answer(path, signal) }), told = await reads(next);
  await there.say({ type: "all", entities: [{ ...desk, ended }] });
  expect(await until(() => told.findLast(({ pc }) => pc === "b"))).toMatchObject({ entities: [{ kind: "pc", ended: [{ id: "p", quiet: true }, { id: "q", title: "Fix" }] }] });
  expect(JSON.stringify(told).split('"quiet":true').length).toBe(2);
});

it("tells of the others also while the runtime of this PC does not answer", async () => {
  const there = far(), hangs = { ...runtime, read: () => new Promise(() => {}) } as unknown as Runtime;
  const told = await reads(createNext(hangs, null, { ...quiet, others: () => [{ id: "b", name: "far" }], ask: async (_, path, signal) => there.answer(path, signal) }));
  await there.say({ type: "all", entities: [desk] });
  const own = await until(() => told.find(({ pc }) => pc === undefined));
  expect(own).toMatchObject({ type: "all", entities: [{ kind: "pc", problem: expect.any(String), others: [{ id: "b", name: "far" }] }] });
  expect(told[0]!.pc).toBe("b");
});
