import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Later } from "./later.ts";
import { Receipts } from "./receipts.ts";
import { Turns } from "./turns.ts";

const OPENS = Date.parse("2026-12-24T19:24:00Z"), DUE = OPENS + 120_000;
const folder = mkdtempSync(join(tmpdir(), "next-later-")), file = join(folder, "next-later.json");
const open: Later[] = [];
afterEach(() => { for (const later of open.splice(0)) later.stop(); rmSync(file, { force: true }); });

/** A pane whose chat ends with a limit, `is` what is different there. `left`: what its file held in the moment the agent was told. */
function pane(is: Partial<{ conversation: string; entry: string; opens: number | null; itself: boolean }> = {}, may: (owner: string | null) => boolean = () => true, path = file) {
  const said: string[] = [], left: string[] = [], told: number[] = [], put: boolean[] = [], turns = new Turns(), at = { limit: { conversation: "c", entry: "e", opens: OPENS as number | null, itself: false, ...is } as object | null | Error, since: undefined as string | undefined, deaf: false };
  const chats = { later: new Map<string, { at: number }>(), limit: async (_: string, since?: string) => { at.since = since; await Bun.sleep(1); if (at.limit instanceof Error) throw at.limit; return at.limit; } };
  const talk = { goOn: async (_: string, given: { text: string; conversation: string }) => { left.push(readFileSync(path, "utf8")); told.push(chats.later.size); if (at.deaf) return { result: "refused", why: "failed" }; said.push(`${given.conversation}: ${given.text}`); return { result: "delivered" }; }, staysPut: async (_: string, enough: boolean) => { put.push(enough); return { result: "delivered" }; } };
  const later = new Later(chats as never, talk as never, new Receipts(null), turns, path, may);
  open.push(later);
  const wish = async (what: object, owner: string | null = null): Promise<string> => { const receipt = await later.wish("p", { request: crypto.randomUUID(), ...what } as never, owner); return "why" in receipt ? receipt.why : receipt.result; };
  return { said, left, told, put, at, later, chats, talk, turns, keep: (owner?: string | null) => wish({ conversation: "c", entry: "e", text: "Go on" }, owner), off: () => wish({ off: true }) };
}

it("says it once, when the limit is over, and forgets it before that", async () => {
  const { keep, later, said, left, told, chats } = pane();
  expect(await keep()).toBe("delivered");
  expect([...chats.later].map(([name, { at }]) => [name, at])).toEqual([["p", DUE]]);
  await later.look(DUE - 1);
  expect(said).toEqual([]);
  await Promise.all([later.look(DUE), later.look(DUE), later.look(DUE + 15_000)]);
  await later.look(DUE + 30_000);
  // while it is being said the chat still tells of it
  expect([said, left, told, chats.later.size]).toEqual([["c: Go on"], ["{}"], [1], 0]);
});

it("goes on telling of one that is being said while that of another pane is done", async () => {
  const { keep, later, chats, talk } = pane();
  await keep();
  await later.wish("other", { request: crypto.randomUUID(), conversation: "c", entry: "e", text: "Go on" } as never, null);
  const over = Promise.withResolvers<void>(), told: string[][] = [], goOn = talk.goOn;
  talk.goOn = async (name, given) => { if (name === "other") await over.promise; return goOn(name, given); };
  const all = later.look(DUE);
  await Bun.sleep(20);
  told.push([...chats.later.keys()]);
  over.resolve();
  await all;
  expect([...told, [...chats.later.keys()]]).toEqual([["other"], []]);
});

it("looks at the clock as long as it keeps something", async () => {
  const clocks = new Map<unknown, () => void>(), set = spyOn(globalThis, "setInterval").mockImplementation(((act: () => void) => { const one = {}; clocks.set(one, act); return one; }) as never), clear = spyOn(globalThis, "clearInterval").mockImplementation((one) => { clocks.delete(one); });
  try {
    const { keep, off, later, said } = pane({ opens: Date.now() - 180_000 }), counts: number[] = [clocks.size];
    for (const act of [keep, off, keep]) { await act(); counts.push(clocks.size); }
    for (const tick of clocks.values()) tick();
    while (said.length === 0) await Bun.sleep(1);
    counts.push(clocks.size);
    await keep();
    later.stop();
    expect([...counts, clocks.size]).toEqual([0, 1, 0, 1, 0, 0]);
  } finally { set.mockRestore(); clear.mockRestore(); }
});

it("knows it again after a new start, also long after the time, and says it once", async () => {
  await pane().keep();
  const next = pane();
  await Promise.all([next.later.look(DUE + 86_400_000), next.later.look(DUE + 86_400_000)]);
  const third = pane();
  await third.later.look(DUE + 86_400_000);
  expect([next.said, third.said]).toEqual([["c: Go on"], []]);
});

it("leaves it to the next Ovis where this one ends just then", async () => {
  const { keep, later, said } = pane();
  await keep();
  const look = later.look(DUE);
  later.stop();
  await look;
  const next = pane();
  await next.later.look(DUE);
  expect([said, next.said]).toEqual([[], ["c: Go on"]]);
});

it("is taken back with one press, which also keeps the program from going on by itself", async () => {
  const { keep, off, later, said, put, chats, at } = pane();
  expect([await keep(), await off(), await off(), put]).toEqual(["delivered", "delivered", "delivered", [true, false]]);
  // it met the limit again meanwhile and is about to go on by itself, or nobody can say: then the wish alone is not all
  for (const now of [{ conversation: "c", entry: "f", opens: OPENS, itself: true }, new Error("deaf")]) {
    const before = at.limit;
    await keep();
    at.limit = now;
    await off();
    expect([put.at(-1), chats.later.size]).toEqual([false, 0]);
    at.limit = before;
  }
  // one that comes while the wish is still being kept
  await Promise.all([keep(), off()]);
  expect(chats.later.size).toBe(0);
  await later.look(DUE);
  expect(said).toEqual([]);
});

it("keeps nothing where the chat has gone on, nobody knows the time, or the program goes on by itself", async () => {
  for (const [is, why] of [[{ conversation: "d" }, "conversation"], [{ entry: "f" }, "conversation"], [{ opens: null }, "failed"], [{ itself: true }, "working"]] as const) expect([is, await pane(is).keep(), existsSync(file)]).toEqual([is, why, false]);
  const gone = pane();
  gone.at.limit = null;
  expect(await gone.keep()).toBe("conversation");
  // what cannot be written down could be forgotten
  expect(await pane({}, undefined, join(folder, "none", "x.json")).keep()).toBe("failed");
});

it("says nothing where somebody has said something since, another chat is there, the limit lasts longer, or the program goes on by itself", async () => {
  for (const limit of [null, { conversation: "d", entry: "e", opens: OPENS, itself: false }, { conversation: "c", entry: "f", opens: DUE + 60_000, itself: false }, { conversation: "c", entry: "f", opens: null, itself: false }, { conversation: "c", entry: "e", opens: OPENS, itself: true }]) {
    const { keep, later, said, at } = pane();
    await keep();
    at.limit = limit;
    await later.look(DUE);
    expect(at.since).toBe("e");
    at.limit = { conversation: "c", entry: "e", opens: OPENS, itself: false };
    await later.look(DUE + 60_000);
    expect([limit, said]).toEqual([limit, []]);
  }
});

it("lets a message that is just going in go first, and says nothing after it", async () => {
  const { keep, later, said, at, turns } = pane();
  await keep();
  const { promise: typed, resolve: enter } = Promise.withResolvers<void>();
  const message = turns.take("p", async () => { await typed; at.limit = null; }), look = later.look(DUE);
  await Bun.sleep(5);
  enter();
  await Promise.all([message, look]);
  expect(said).toEqual([]);
});

it("drops it with a word of somebody that the record does not have yet", async () => {
  const { keep, later, said, chats } = pane();
  await keep();
  later.drop("p");
  later.drop("q");
  expect([chats.later.size, readFileSync(file, "utf8")]).toEqual([0, "{}"]);
  await later.look(DUE);
  expect(said).toEqual([]);
});

it("does not say it after a longer limit that it met since then, however late that is looked at", async () => {
  const { keep, later, said, at } = pane();
  await keep();
  at.limit = { conversation: "c", entry: "f", opens: DUE + 86_400_000, itself: false };
  await later.look(DUE + 2 * 86_400_000);
  expect(said).toEqual([]);
});

it("says nothing for a device that may type no more by then", async () => {
  const let_in = new Set(["ann"]), { keep, later, said } = pane({}, (owner) => let_in.has(owner!));
  await keep("ann");
  let_in.clear();
  await later.look(DUE);
  expect(said).toEqual([]);
});

it("waits some looks for a runtime that does not answer, however long the PC slept, and says it then", async () => {
  const { keep, later, said, at, chats } = pane(), { limit } = at;
  await keep();
  at.limit = new Error("No herdr");
  await later.look(DUE);
  await later.look(DUE + 86_400_000);
  at.limit = limit;
  await later.look(DUE + 86_415_000);
  expect(said).toEqual(["c: Go on"]);
  await keep();
  at.limit = new Error("No herdr");
  for (let looks = 0; looks < 40; looks++) await later.look(DUE);
  expect(chats.later.size).toBe(1);
  await later.look(DUE);
  expect([said.length, chats.later.size]).toEqual([1, 0]);
  // it tells of the chat, and then nothing of its screen
  at.limit = limit;
  at.deaf = true;
  await keep();
  await later.look(DUE);
  expect(chats.later.size).toBe(1);
  at.deaf = false;
  await later.look(DUE);
  expect([said.length, chats.later.size]).toEqual([2, 0]);
});

it("begins with none where its file cannot be read", async () => {
  writeFileSync(file, "{");
  const { later, said } = pane();
  await later.look(DUE);
  expect(said).toEqual([]);
});

it("tells it to nobody where the access of who wished it ends in the moment it is said, and does not try again", async () => {
  const chats = pane(), said: (boolean | undefined)[] = [], over: string[] = [];
  let ends = (): void => {};
  const talk = { ...chats.talk, goOn: async (_: string, __: unknown, access?: AbortSignal) => { ends(); said.push(access?.aborted); return { result: "refused", why: "failed" }; } };
  const later = new Later(chats.chats as never, talk as never, new Receipts(null), new Turns(), file, () => true, (owner, end) => { ends = end; return () => { over.push(String(owner)); }; });
  open.push(later);
  await later.wish("p", { request: crypto.randomUUID(), conversation: "c", entry: "e", text: "Go on" }, "phone");
  await later.look(DUE);
  await later.look(DUE + 15_000);
  expect([said, over, readFileSync(file, "utf8"), chats.chats.later.size]).toEqual([[true], ["phone"], "{}", 0]);
});

it("keeps no wish of who has no access any more by the time it could", async () => {
  const { later, chats } = pane(), access = new AbortController(), wish = later.wish("p", { request: crypto.randomUUID(), conversation: "c", entry: "e", text: "Go on" }, "phone", access.signal);
  access.abort();
  expect([await wish, chats.later.size, existsSync(file)]).toMatchObject([{ result: "refused", why: "failed" }, 0, false]);
});
