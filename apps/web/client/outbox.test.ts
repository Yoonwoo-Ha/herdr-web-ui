import { afterEach, expect, it } from "bun:test";
import { type Attached, Outbox, type Sent, within } from "./outbox.ts";
import { carry, uploadTo } from "./upload.ts";

Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });

let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await server?.stop(true); });

const FILE = 100_000;
const attached = (name = "a b.png"): Attached => ({ name, file: new File([new Uint8Array(FILE)], name) });
const message = (text: string, files: Attached[]): Sent["what"] => ({ kind: "message", text, files, conversation: null, after: null });

/** Waits for what happens and not for a time, which a busy machine does not keep to; `Date.now` stands still in some of these. `by` is done until then. */
async function until(test: () => boolean, by = (): void => {}): Promise<void> {
  for (const end = performance.now() + 20_000; !test(); await Bun.sleep(2)) { if (performance.now() > end) throw new Error(`Never came true: ${test.toString()}`); by(); }
}
const stateOf = (outbox: Outbox, pane: string): string | undefined => outbox.items().find((sent) => sent.pane === pane)?.state;

/** A PC that takes files in pieces, once `takes` lets it, and types what it is told. */
function pc(outbox: Outbox, takes: (at: number) => void = () => {}): { url: string; typed: (Sent | undefined)[] } {
  const typed: (Sent | undefined)[] = [];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname, searchParams } = new URL(request.url), at = Number(searchParams.get("at"));
    if (pathname.endsWith("/message")) {
      const { request: id } = await request.json() as { request: string };
      typed.push(outbox.items().find((sent) => sent.request === id));
      return Response.json({ request: id, result: "delivered" });
    }
    const there = at + (await request.arrayBuffer()).byteLength;
    if (searchParams.has("at")) takes(at);
    return Response.json({ there, ...there === FILE && { path: "/kept" } });
  } });
  return { url: server.url.origin, typed };
}

it("gives up a file of which no piece goes through, though the PC answers", async () => {
  let pieces = 0;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ url }) => new URL(url).searchParams.has("at") ? (pieces++, new Response("", { status: 503 })) : Response.json({ there: 0 }) });
  expect(await uploadTo(server.url.origin, [attached()], "of-one-file", () => pieces < 9, () => {})).toBe(null);
  expect(pieces).toBe(2);
});

it("says no more of how far a file is once nobody wants it, though a piece of it was on its way", async () => {
  const far: number[] = [];
  let wanted = true;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    if (new URL(request.url).searchParams.has("at")) wanted = false;
    return Response.json({ there: (await request.arrayBuffer()).byteLength });
  } });
  expect([await carry(server.url.origin, [attached()], () => wanted, (part) => far.push(part)), wanted, far]).toEqual([false, false, []]);
});

it("says how far the files are until the words go, which nobody can take back", async () => {
  const outbox = await Outbox.open(), far: (number | undefined)[] = [], { url, typed } = pc(outbox);
  outbox.subscribe(() => { far.push(outbox.items()[0]?.far); });
  await outbox.send(url, "p", message("look", [attached("a.png"), attached("b.png")]));
  expect(typed).toMatchObject([{ state: "sending", far: undefined, went: true }]);
  expect(far.filter((now) => now !== undefined)).toEqual([0, 8, 40, 50, 50, 58, 90, 100]);
  expect(outbox.items()[0]).toMatchObject({ state: "delivered" });
});

it("sends no more of what another tab has settled, and leaves it so", async () => {
  const outbox = await Outbox.open(), { url, typed } = pc(outbox, (at) => { if (at === 0) outbox.recorded({ ...outbox.items()[0]!, settled: 1 }, "entry"); });
  await outbox.send(url, "p", message("first", [attached()]));
  // goes once the one before it is done with
  await outbox.send(url, "p", message("second", []));
  expect(outbox.items()).toMatchObject([{ state: "delivered", entry: "entry" }, { state: "delivered" }]);
  expect(typed).toHaveLength(1);
});

it("keeps the entry that a message has in the record, whatever somebody says who read that before", async () => {
  const outbox = await Outbox.open(), { url } = pc(outbox);
  await outbox.send(url, "p", message("first", []));
  const before = outbox.items()[0]!;
  outbox.recorded(before);
  expect(outbox.items()).toMatchObject([{ state: "missing" }]);
  // its terminal shows it after all, until a record goes on without it: then that says no more
  outbox.showed(before);
  expect(outbox.items()).toMatchObject([{ state: "delivered", shown: true }]);
  outbox.recorded(before);
  outbox.showed(before);
  expect(outbox.items()).toMatchObject([{ state: "missing", shown: true }]);
  outbox.recorded(before, "entry");
  outbox.recorded(before);
  expect(outbox.items()).toMatchObject([{ state: "delivered", entry: "entry" }]);
});

it("expires a message without a known conversation or to a gone PC after 10 minutes, leaving known conversations waiting", async () => {
  const outbox = await Outbox.open(), typed: string[] = [], recovered: Sent[] = [];
  let status = 503;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    if (status !== 200) return new Response("", { status });
    const { request: id, text } = await request.json() as { request: string; text: string };
    typed.push(text);
    return Response.json({ request: id, result: "delivered" });
  } });
  const origin = server.url.origin;
  outbox.onGone = async (sent) => { recovered.push(sent); return true; };
  outbox.know(new Set([origin]));
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  try {
    void outbox.send(origin, "p1", message("No record", []));
    void outbox.send(origin, "p2", { kind: "message", text: "Known chat", files: [], conversation: "c1", after: "e1" });
    void outbox.send(origin, "p3", { kind: "message", text: "Gone pc", files: [], conversation: "c2", after: "e2" });
    await until(() => outbox.items().length === 3 && outbox.items().every(({ state }) => state === "waiting"));
    // p1 & p2 stay on a known PC, while p3's PC leaves the list before the 10 minutes are up
    clock += 10 * 60_000 + 1_000;
    outbox.know(new Set([origin]));
    status = 200;
    outbox.wake();
    await until(() => stateOf(outbox, "p1") === "expired" && stateOf(outbox, "p2") === "delivered" && typed.length === 2);
    // they are for two panes, and neither waits for the other
    expect(typed.toSorted()).toEqual(["Gone pc", "Known chat"]);
    // now send one to a PC that leaves the list while offline, and verify it expires and is recovered once
    status = 503;
    const before = clock;
    void outbox.send(origin, "p4", { kind: "message", text: "Removed pc", files: [], conversation: "c4", after: "e4" });
    await until(() => stateOf(outbox, "p4") === "waiting");
    clock = before + 10 * 60_000 + 1_000;
    status = 200;
    outbox.know(new Set([""]));
    await until(() => outbox.items().find(({ pane }) => pane === "p4")?.left === true);
    expect(stateOf(outbox, "p4")).toBe("expired");
    expect(recovered.map(({ what }) => what.kind === "message" ? what.text : "")).toEqual(["No record", "Removed pc"]);
    // calling know again does not recover already-left messages a second time, as all that were say below
    outbox.know(new Set([""]));
    // before the live list arrives after a reload, a >10m message to another PC waits for know() instead of sending blindly
    status = 503;
    const start = clock;
    void outbox.send(origin, "p5", { kind: "message", text: "Wait for list", files: [], conversation: "c5", after: "e5" });
    await until(() => stateOf(outbox, "p5") === "waiting");
    outbox.know(null);
    clock = start + 10 * 60_000 + 1_000;
    status = 200;
    // it says that it waits once more, or has begun to go
    let told = 0;
    const end = outbox.subscribe(() => { told += 1; });
    outbox.wake();
    await until(() => told > 0);
    end();
    expect(stateOf(outbox, "p5")).toBe("waiting");
    outbox.know(new Set([""]));
    await until(() => outbox.items().find(({ pane }) => pane === "p5")?.left === true);
    expect(stateOf(outbox, "p5")).toBe("expired");
    expect(recovered.map(({ what }) => what.kind === "message" ? what.text : "")).toEqual(["No record", "Removed pc", "Wait for list"]);
    expect(typed.toSorted()).toEqual(["Gone pc", "Known chat"]);
  } finally {
    Date.now = now;
  }
}, 60_000);

it("says that an expired message may have arrived only where a try of it got no answer, whatever a later one got", async () => {
  const outbox = await Outbox.open();
  let calls = 0, status = 504;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch() { calls += 1; return new Response("", { status }); } });
  const origin = server.url.origin;
  outbox.know(new Set([origin]));
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  try {
    // nobody knows of the first try, and that the second one surely did not arrive says nothing of that
    void outbox.send(origin, "p-unsure", message("Maybe arrived", []));
    await until(() => stateOf(outbox, "p-unsure") === "waiting");
    expect(outbox.items().find(({ pane }) => pane === "p-unsure")).toMatchObject({ unsure: true });
    status = 503;
    outbox.wake();
    await until(() => calls > 1);
    clock += 10 * 60_000 + 1_000;
    // the answer to the second try may still be on its way, and nothing waits to be woken before that
    await until(() => stateOf(outbox, "p-unsure") === "expired", () => { outbox.wake(); });
    expect(outbox.items().find(({ pane }) => pane === "p-unsure")).toMatchObject({ state: "expired", unsure: true });
    const tried = calls;
    // one that never left is surely not there
    const staleNow = clock;
    clock = staleNow - 11 * 60_000;
    const sending = outbox.send(origin, "p-late", message("Never left", []));
    clock = staleNow;
    await sending;
    await until(() => stateOf(outbox, "p-late") === "expired");
    const late = outbox.items().find(({ pane }) => pane === "p-late");
    expect([late?.state, late?.unsure]).toEqual(["expired", undefined]);
    expect(calls).toBe(tried);
  } finally {
    Date.now = now;
  }
}, 60_000);

it("holds younger messages behind an expired one for the same conversation so they never go alone", async () => {
  const outbox = await Outbox.open(), typed: string[] = [];
  let status = 503;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    if (status !== 200) return new Response("", { status });
    const { request: id, text } = await request.json() as { request: string; text: string };
    typed.push(text);
    return Response.json({ request: id, result: "delivered" });
  } });
  const origin = server.url.origin;
  outbox.know(new Set([origin]));
  const now = Date.now;
  let clock = now();
  Date.now = () => clock;
  try {
    void outbox.send(origin, "p-seq", message("Copy the backup", []));
    await until(() => stateOf(outbox, "p-seq") === "waiting");
    // 8 minutes later, user writes a follow-up for the same conversation
    clock += 8 * 60_000;
    void outbox.send(origin, "p-seq", message("and then delete it", []));
    await until(() => outbox.items().length === 2);
    // at 10m+1s, the first message expires while the second is only 2m old
    clock += 2 * 60_000 + 1_000;
    status = 200;
    outbox.wake();
    await until(() => outbox.items().every(({ state }) => state === "expired"));
    const items = outbox.items().filter(({ pane }) => pane === "p-seq");
    expect(items.map(({ state, unsure, held }) => ({ state, unsure, held }))).toEqual([
      { state: "expired", unsure: undefined, held: undefined },
      { state: "expired", unsure: undefined, held: true },
    ]);
    expect(typed).toEqual([]);
    // forgetting/editing the first does not let the second fire alone
    outbox.forget(items[0]!.request);
    // a fresh message written afterwards goes normally, and would come behind that one
    await outbox.send(origin, "p-seq", message("Fresh message", []));
    expect(typed).toEqual(["Fresh message"]);
  } finally {
    Date.now = now;
  }
}, 60_000);

it("tries again by itself to keep the words of a message to a gone PC, where there was no room for them", async () => {
  const outbox = await Outbox.open(), { setTimeout: later } = globalThis, now = Date.now;
  let clock = now(), room = false, asked = 0;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("", { status: 503 }) });
  outbox.onGone = async () => { asked += 1; return room; };
  Date.now = () => clock;
  // ten seconds are over at once
  globalThis.setTimeout = ((act: () => void, ms?: number) => later(act, ms === 10_000 ? 20 : ms)) as typeof setTimeout;
  try {
    void outbox.send(server.url.origin, "p", message("Save this note", []));
    await until(() => stateOf(outbox, "p") === "waiting");
    clock += 10 * 60_000 + 1_000;
    outbox.know(new Set([""]));
    await until(() => asked > 1);
    expect(outbox.items()[0]).toMatchObject({ state: "expired" });
    expect(outbox.items()[0]!.left).toBeUndefined();
    room = true;
    await until(() => outbox.items()[0]?.left === true);
    expect(outbox.items()[0]).toMatchObject({ state: "expired" });
    const had = asked;
    await Bun.sleep(100);
    expect(asked).toBe(had);
  } finally {
    Date.now = now;
    globalThis.setTimeout = later;
  }
}, 60_000);

it("keeps nothing of a request at what ends all of them, once it has had its time", async () => {
  const listening = new Set<unknown>();
  class Counted extends EventTarget {
    override addEventListener(...args: Parameters<EventTarget["addEventListener"]>): void { listening.add(args[1]); super.addEventListener(...args); }
    override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>): void { listening.delete(args[1]); super.removeEventListener(...args); }
  }
  const all = new Counted() as AbortSignal;
  const short = within(5, all), long = within(60_000, all);
  expect(listening.size).toBe(2);
  await Bun.sleep(50);
  expect([short.aborted, long.aborted, listening.size]).toEqual([true, false, 1]);
  all.dispatchEvent(new Event("abort"));
  expect([long.aborted, listening.size]).toEqual([true, 0]);
});
