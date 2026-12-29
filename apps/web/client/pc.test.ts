import { afterEach, expect, it, setSystemTime } from "bun:test";
import type { Event, Pane, Pc } from "../../../packages/wire/v1.ts";
import { overSocket } from "./over-socket.ts";
import { isSaid, PcConnection, type PcView } from "./pc.ts";

Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });

const pane: Pane = { kind: "pane", id: "p", agent: null, status: "idle", title: "shop", folder: "/shop" };
const pc: Pc = { kind: "pc", name: "desk", runtime: "herdr", version: "1", problem: null, workspaces: [] };

let server: ReturnType<typeof Bun.serve> | undefined;
let connection: PcConnection | undefined;
afterEach(async () => { connection?.close(); setSystemTime(); await server?.stop(true); });

const opened = (address: string, retryMs: number) => {
  const pc = connection = new PcConnection({ address, id: null, name: "" }, retryMs);
  return (wanted: (view: PcView) => boolean) => new Promise<PcView>((resolve) => {
    const look = (): void => { const [own] = pc.views(); if (wanted(own!)) { stop(); resolve(own!); } };
    const stop = pc.subscribe(look);
    look();
  });
};
const line = (event: Event) => `data: ${JSON.stringify(event)}\n\n`;

it("follows the stream, keeps what it knows through a lost connection, and is told afresh by the next", async () => {
  let say!: (text: string) => void, end!: () => void;
  const stream = () => new Response(new ReadableStream({
    start(controller) { say = (text) => controller.enqueue(new TextEncoder().encode(text)); end = () => controller.close(); say(":\n\n"); },
  }));
  const status = (code: number) => () => new Response("", { status: code });
  const answers = [stream, status(502), stream];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (answers.shift() ?? status(401))() });

  const until = opened(server.url.origin, 10);
  while (say === undefined) await Bun.sleep(1);

  // an event may come in pieces, cut anywhere
  const first = line({ type: "all", entities: [pc, pane] });
  say(first.slice(0, 30));
  await Bun.sleep(5);
  say(first.slice(30) + line({ type: "change", put: [{ ...pane, status: "blocked" }], gone: ["pc"] }));
  const blocked = await until(({ entities }) => entities.size === 1);
  expect([...blocked.entities]).toEqual([["pane:p", { ...pane, status: "blocked" }]]);

  end();
  expect((await until((view) => view.connection === "lost")).entities.size).toBe(1);
  const before = say;
  while (say === before) await Bun.sleep(1);
  say(line({ type: "all", entities: [pc] }));
  expect([...(await until((view) => view.connection === "live")).entities.keys()]).toEqual(["pc"]);

  end();
  await until((view) => view.connection === "signed_out");
});

it("shows no more of what was closed here once the PC says it is done, and shows it again where the PC goes on telling of it", async () => {
  let say!: (text: string) => void;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(new ReadableStream({ start(controller) { say = (text) => controller.enqueue(new TextEncoder().encode(text)); say(":\n\n"); } })) });
  const until = opened(server.url.origin, 10), address = server.url.origin, both = { split: "right" as const, share: 0.5, first: { pane: "p" }, second: { pane: "q" } };
  while (say === undefined) await Bun.sleep(1);
  const home = { kind: "workspace" as const, id: "w", name: "shop", panes: ["p", "q", "r"], tabs: ["t", "u"] }, tab = { kind: "tab" as const, id: "t", name: null, shape: both, alone: "q" }, other = { ...tab, id: "u", shape: { pane: "r" }, alone: null };
  const now = (view: PcView): readonly unknown[] => [[...view.entities.keys()].filter((key) => /^(?:pane|tab)/.test(key)), view.entities.get("workspace:w"), view.entities.get("tab:t")];
  say(line({ type: "all", entities: [pc, home, tab, other, pane, { ...pane, id: "q" }, { ...pane, id: "r" }] }));
  await until(({ entities }) => entities.size === 7);
  connection!.drop(address, ["pane:q", "tab:u", "pane:r"]);
  const less: readonly unknown[] = [["tab:t", "pane:p"], { ...home, panes: ["p"], tabs: ["t"] }, { ...tab, shape: { pane: "p" }, alone: null }];
  expect(now(await until(() => true))).toEqual(less);
  // a word of something else does not bring it back
  say(line({ type: "change", put: [{ ...pane, title: "new" }, { ...pane, id: "q", title: "still there" }], gone: [] }));
  const later = await until(({ entities }) => (entities.get("pane:p") as Pane).title === "new");
  expect(now(later)[0]).toEqual(less[0]);
  // once it is gone there too, the next one of that name is another
  say(line({ type: "change", put: [], gone: ["pane:q"] }) + line({ type: "change", put: [{ ...pane, id: "q" }], gone: [] }));
  await until(({ entities }) => entities.has("pane:q"));
}, 1_000);

it("tries again at once after a cut, however short the stream was, but not twice in a row", async () => {
  const asked: number[] = [], retryMs = 1_000;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { asked.push(performance.now()); return new Response(line({ type: "all", entities: [pc] })); } });
  opened(server.url.origin, retryMs);
  while (asked.length < 3) await Bun.sleep(5);
  const [first, again, third] = asked as [number, number, number];
  expect(again - first).toBeLessThan(retryMs / 2);
  expect(third - again).toBeGreaterThan(retryMs - 50);
});

it("keeps what is known of a PC whose runtime has not answered since its Ovis was started", async () => {
  let say!: (event: Event) => void;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => new Response(new ReadableStream({ start(controller) { say = (event) => controller.enqueue(new TextEncoder().encode(line(event))); say({ type: "all", entities: [{ ...pc, workspaces: ["w"] }, pane] }); } })) });
  const until = opened(server.url.origin, 10);
  await until(({ entities }) => entities.size === 2);
  say({ type: "all", entities: [{ ...pc, version: null, problem: "no answer yet" }] });
  const { entities } = await until(({ entities }) => (entities.get("pc") as Pc).problem !== null);
  expect([...entities.values()]).toEqual([{ ...pc, version: null, problem: "no answer yet", workspaces: ["w"] }, pane]);
  say({ type: "change", put: [{ ...pc, version: null, problem: "gone" }], gone: [] });
  expect((await until(({ entities }) => (entities.get("pc") as Pc).problem === "gone")).entities.get("pc")).toMatchObject({ workspaces: ["w"] });
  // the pane was closed meanwhile
  say({ type: "all", entities: [pc] });
  expect([...(await until(({ entities }) => (entities.get("pc") as Pc).problem === null)).entities.values()]).toEqual([pc]);
});

it("connects at once when the page is looked at again, after a failure and after a stream that fell silent", async () => {
  let asked = 0;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => ++asked === 1 ? new Response("", { status: 502 }) : new Response(new ReadableStream({
    start: (controller) => { controller.enqueue(new TextEncoder().encode(line({ type: "all", entities: [{ ...pc, version: String(asked) }] }))); },
  })) });
  // an hour between two tries: whatever connects here was woken
  const until = opened(server.url.origin, 3_600_000);
  const version = (wanted: string) => until(({ connection: now, entities }) => now === "live" && (entities.get("pc") as Pc | undefined)?.version === wanted);
  await until((view) => view.connection === "lost");
  connection!.wake();
  await version("2");
  // it spoke just now
  connection!.wake();
  setSystemTime(Date.now() + 30_000);
  connection!.wake();
  await version("3");
  // the net is another one, and what it spoke over just now may be dead
  connection!.wake(true);
  await version("4");
  expect(asked).toBe(4);
});

it("asks a PC that is quiet once more beside its stream, and reads on whichever speaks first", async () => {
  const lines: { say: (text: string) => void; reader: string | null; before: string | null; cut: boolean }[] = [], looks: unknown[] = [];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: async (request) => request.method === "POST" ? new Response(null, { status: looks.push(await request.json()) && 204 }) : new Response(new ReadableStream({ start(controller) {
    const asked = new URL(request.url).searchParams, line = { say: (text: string) => controller.enqueue(new TextEncoder().encode(text)), reader: asked.get("reader"), before: asked.get("before"), cut: false };
    lines.push(line);
    request.signal.addEventListener("abort", () => { line.cut = true; });
    // the head of an answer comes with its first part
    line.say(lines.length === 1 ? data({ type: "all", entities: [pc, pane] }) : " ");
  } })) });
  const until = opened(server.url.origin, 3_600_000), shown: string[] = [], data = line, quiet = async (count: number) => { setSystemTime(Date.now() + 5_500); while (lines.length < count) await Bun.sleep(1); };
  await until((view) => view.connection === "live");
  connection!.subscribe(() => { shown.push(connection!.views()[0]!.connection); });
  await quiet(2);
  // the PC is to know the first one still
  expect(lines.map(({ before }) => before)).toEqual(["", null]);
  lines[0]!.say(":\n\n");
  while (!lines[1]!.cut) await Bun.sleep(1);
  lines[0]!.say(data({ type: "change", put: [{ ...pane, status: "blocked" }], gone: [] }));
  await until(({ entities }) => (entities.get("pane:p") as Pane).status === "blocked");
  await quiet(3);
  lines[2]!.say(`\n\n${data({ type: "all", entities: [pc] })}`);
  await until(({ entities }) => entities.size === 1);
  while (!lines[0]!.cut) await Bun.sleep(1);
  expect(new Set(shown)).toEqual(new Set(["live"]));
  expect(lines).toHaveLength(3);
  // a PC that does not know yet that the first one is over goes on telling it what the agents write
  while (!looks.length) await Bun.sleep(1);
  expect(looks).toEqual([{ reader: lines[0]!.reader, panes: [] }]);
});

it("opens no WebSocket for what was given up before, and none after the first until the PC answers", async () => {
  let opened = 0;
  const open = (): never => { opened += 1; throw new Error("Refused"); };
  expect(await overSocket(open, async () => {}, AbortSignal.abort())).toBeNull();
  await expect(overSocket(open, () => Promise.reject(new Error("The PC is off")), new AbortController().signal)).rejects.toThrow("The PC is off");
  expect(opened).toBe(0);
  expect(await overSocket(open, async () => {}, new AbortController().signal)).toBeNull();
  expect(opened).toBe(1);
});

it("shows each PC behind the first as that one tells of it, and only a longer loss", async () => {
  let say!: (event: Event) => void;
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: ({ url }) => {
    expect(new URL(url).searchParams.has("others")).toBe(true);
    return new Response(new ReadableStream({ start: (controller) => { say = (event) => controller.enqueue(new TextEncoder().encode(line(event))); say({ type: "all", entities: [{ ...pc, others: [{ id: "b", name: "far" }, { id: "c", name: "old" }] }] }); } }));
  } });
  const until = opened(server.url.origin, 10), far = () => connection!.views().slice(1).map(({ address, connection, brief, entities }) => [address.slice(server!.url.origin.length), connection, brief, entities.size]);
  await until((view) => view.connection === "live");
  expect(far()).toEqual([["/pc/b", "connecting", false, 0], ["/pc/c", "connecting", false, 0]]);
  const told = async (event: Event) => { const change = new Promise<void>((resolve) => { const stop = connection!.subscribe(() => { stop(); resolve(); }); }); say(event); await change; return far(); };
  await told({ type: "all", pc: "b", entities: [pc, pane] });
  expect(await told({ type: "away", pc: "c", why: "update" })).toEqual([["/pc/b", "live", false, 2], ["/pc/c", "update", false, 0]]);
  // it is gone only just now, and is back before anybody is told
  expect((await told({ type: "away", pc: "b", why: "off" }))[0]).toEqual(["/pc/b", "off", true, 2]);
  expect((await told({ type: "all", pc: "b", entities: [pc] }))[0]).toEqual(["/pc/b", "live", false, 1]);
});

it("tells at once that a PC was disconnected without waiting out BRIEF_MS, in either event order", async () => {
  let say!: (event: Event) => void;
  const others = (bCut?: true, cCut?: true) => [{ id: "b", name: "far", ...bCut && { cut: true as const } }, { id: "c", name: "side", ...cCut && { cut: true as const } }];
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => new Response(new ReadableStream({ start(controller) { say = (event) => controller.enqueue(new TextEncoder().encode(line(event))); say({ type: "all", entities: [{ ...pc, others: others() }] }); } })) });
  const until = opened(server.url.origin, 10);
  await until((view) => view.connection === "live");
  const told = async (event: Event) => { const change = new Promise<void>((resolve) => { const stop = connection!.subscribe(() => { stop(); resolve(); }); }); say(event); await change; };
  const of = (id: string) => connection!.views().find((view) => view.id === id)!;
  await told({ type: "all", pc: "b", entities: [pc, pane] });
  await told({ type: "all", pc: "c", entities: [pc, pane] });
  // order 1: cut arrives before away
  await told({ type: "change", put: [{ ...pc, others: others(true) }], gone: [] });
  await told({ type: "away", pc: "b", why: "off" });
  expect([of("b").connection, of("b").cut, of("b").brief, isSaid(of("b"))]).toEqual(["off", true, false, true]);
  // order 2: away arrives before cut (starts brief, then cut clears it immediately)
  await told({ type: "away", pc: "c", why: "off" });
  expect(of("c").brief).toBe(true);
  await told({ type: "change", put: [{ ...pc, others: others(true, true) }], gone: [] });
  expect([of("c").connection, of("c").cut, of("c").brief, isSaid(of("c"))]).toEqual(["off", true, false, true]);
});
