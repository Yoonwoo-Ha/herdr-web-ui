import { afterEach, beforeEach, expect, it } from "bun:test";
import { askable, due, type Kept, read, watch } from "./first-on.ts";

const NOW = 1_000_000_000;
/** Each PC as it is kept, by itself. */
const texts = (pcs: object): Record<string, string> => Object.fromEntries(Object.entries(pcs).map(([id, one]) => [id, JSON.stringify(one)]));
const ids = Array.from({ length: 12 }, (_, i) => `pc${i}`);

it("asks eight PCs in a minute, whichever page asks, and the others after them", () => {
  let now: Kept = { starts: [], pcs: {} };
  const asked = (at: number): string[] => {
    const all: string[] = [];
    now = read(JSON.stringify(now.starts), texts(now.pcs), at);
    for (let id = due(now, ids, at); id !== undefined; id = due(now, ids, at)) { all.push(id); now = { starts: [...now.starts, [id, at]], pcs: { ...now.pcs, [id]: [at, true] } }; }
    return all;
  };
  expect(asked(NOW)).toEqual(ids.slice(0, 8));
  expect(asked(NOW + 59_999)).toEqual([]);
  expect(asked(NOW + 60_000)).toEqual([...ids.slice(8), ...ids.slice(0, 4)]);
});

it("leaves a PC at an address of its own out of the turns", () => {
  expect(askable([{ id: "https://desk.tail1.ts.net", byAddress: true }, { id: "pc0" }, { id: "https://laptop.tail1.ts.net", byAddress: true }, { id: "pc1" }])).toEqual(["pc0", "pc1"]);
});

it("gives each of many PCs its turn, however long that takes", () => {
  const many = Array.from({ length: 60 }, (_, i) => `pc${i}`), asked = new Set<string>();
  let now: Kept = { starts: [], pcs: {} };
  for (let minute = 0; minute < 8; minute++) {
    const at = NOW + minute * 60_000;
    now = read(JSON.stringify(now.starts), texts(now.pcs), at);
    for (let id = due(now, many, at); id !== undefined; id = due(now, many, at)) { asked.add(id); now = { starts: [...now.starts, [id, at]], pcs: { ...now.pcs, [id]: [at, true] } }; }
  }
  expect(asked.size).toBe(60);
});

it("takes no answer that is too old, was given after now, or is none", () => {
  const all = { on: [NOW - 1_000, true], unknown: [NOW, null], old: [NOW - 300_000, true], older: [NOW - 86_400_000, true], later: [NOW + 1, true], word: "on", other: [NOW, "on"] };
  expect(read(JSON.stringify([["a", NOW - 60_000], ["a", NOW - 59_999], ["b", NOW], ["b", NOW + 1], ["c", "now"], NOW]), texts(all), NOW)).toEqual({ starts: [["a", NOW - 59_999], ["b", NOW]], pcs: { on: [NOW - 1_000, true], unknown: [NOW, null], old: [NOW - 300_000, null] } });
  for (const text of [null, "", "[", "null", "7", "{}", "[]"]) expect(read(text, { pc0: text }, NOW)).toEqual({ starts: [], pcs: {} });
});

const names = ["window", "document", "navigator", "localStorage"] as const, before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
let kept: Map<string, string>, asked: string[], answers: ((on: boolean | null) => void)[], signals: AbortSignal[], ends: (() => void)[];
beforeEach(() => {
  [kept, asked, answers, signals, ends] = [new Map(), [], [], [], []];
  const held = new Map<string, Promise<unknown>>();
  const request = async (name: string, how: { ifAvailable?: boolean } | (() => unknown), then?: (lock: object | null) => unknown): Promise<unknown> => {
    const act = then ?? how as () => unknown;
    if (held.has(name) && typeof how === "object" && how.ifAvailable) return act(null as never);
    const before = held.get(name), mine = (async () => { await before; return act({} as never); })();
    held.set(name, mine);
    return mine.finally(() => { if (held.get(name) === mine) held.delete(name); });
  };
  const values = {
    window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false }),
    navigator: { locks: { request } },
    localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) },
  };
  for (const name of names) Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true });
});
afterEach(() => {
  for (const end of ends) end();
  for (const [name, own] of before) if (own) Object.defineProperty(globalThis, name, own); else Reflect.deleteProperty(globalThis, name);
});
const opens = (): void => { ends.push(watch(ids, (id, signal) => { asked.push(id); signals.push(signal); const { promise, resolve } = Promise.withResolvers<boolean | null>(); answers.push(resolve); return promise; }, () => {})); };
/** All that follows by itself has happened. */
const settled = (): Promise<void> => new Promise((done) => { setImmediate(done); });

it("has many pages of a browser ask eight PCs together, each once and two at a time", async () => {
  for (let page = 0; page < 6; page++) opens();
  for (let i = 0; i < 20; i++) { await settled(); expect(answers.length).toBeLessThanOrEqual(2); for (const answer of answers.splice(0)) answer(true); }
  expect(asked.toSorted()).toEqual(ids.slice(0, 8).toSorted());
});

it("asks no further for a page that is put away, and lets the next page ask at once, out of the same eight", async () => {
  opens();
  await settled();
  expect(asked).toEqual(["pc0", "pc1"]);
  window.dispatchEvent(new Event("pagehide"));
  expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]);
  // its answer comes too late to say anything
  for (const answer of answers.splice(0)) answer(false);
  await settled();
  expect(asked).toEqual(["pc0", "pc1"]);
  expect([...kept.keys()].filter((key) => key.startsWith("ovis:first-on:"))).toEqual([]);
  window.dispatchEvent(new Event("pageshow"));
  await settled();
  expect(asked).toEqual(["pc0", "pc1", "pc0", "pc1"]);
  for (let i = 0; i < 10; i++) { window.dispatchEvent(new Event("pagehide")); for (const answer of answers.splice(0)) answer(null); await settled(); window.dispatchEvent(new Event("pageshow")); await settled(); }
  expect(asked).toHaveLength(8);
});

it("asks no further while nobody looks at the page, and goes on once somebody does", async () => {
  opens();
  await settled();
  const seen = (hidden: boolean): void => { Object.assign(document, { hidden }); document.dispatchEvent(new Event("visibilitychange")); };
  seen(true);
  expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]);
  for (const answer of answers.splice(0)) answer(false);
  await settled();
  expect(asked).toEqual(["pc0", "pc1"]);
  seen(false);
  await settled();
  expect(asked).toEqual(["pc0", "pc1", "pc0", "pc1"]);
});

it("says nothing of a PC whose new answer cannot be kept", async () => {
  kept.set("ovis:first-on:pc0", JSON.stringify([Date.now() - 61_000, true]));
  ends.push(watch(["pc0"], () => { const { promise, resolve } = Promise.withResolvers<boolean | null>(); answers.push(resolve); return promise; }, () => {}));
  await settled();
  expect(answers).toHaveLength(1);
  localStorage.setItem = () => { throw new Error("full"); };
  answers[0]!(false);
  await settled();
  expect(kept.has("ovis:first-on:pc0")).toBe(false);
});

it("writes back nothing but its own as a page goes, and leaves what another one has found meanwhile", async () => {
  opens();
  await settled();
  const now = JSON.stringify([Date.now(), true]);
  kept.set("ovis:first-on:pc5", now);
  window.dispatchEvent(new Event("pagehide"));
  expect([...kept].filter(([key]) => key.startsWith("ovis:first-on:"))).toEqual([["ovis:first-on:pc5", now]]);
});

it("counts what a page of 0.5.19 asked in this minute, and writes down its own so that one reads it", async () => {
  kept.set("ovis-pc-check-opened", JSON.stringify(ids.slice(0, 7).map((id) => [id, Date.now() - 1_000])));
  opens();
  await settled();
  // and asks none of those again
  expect(asked).toEqual(["pc7"]);
  expect(JSON.parse(kept.get("ovis-pc-check-opened")!).at(-1)).toEqual(["next:pc7", expect.any(Number)]);
});

it("lets somebody who waits for a seat have it after one PC", async () => {
  opens();
  await settled();
  let has = false;
  void navigator.locks.request("ovis-pc-check-opened:0", async () => { has = true; });
  await settled();
  expect(has).toBe(false);
  for (const answer of answers.splice(0)) answer(true);
  await settled();
  expect(has).toBe(true);
});

it("asks nobody where nothing can be kept", async () => {
  localStorage.setItem = () => { throw new Error("full"); };
  opens();
  await settled();
  expect(asked).toEqual([]);
});

it("asks nobody where the pages cannot take turns", async () => {
  Object.assign(navigator, { locks: undefined });
  opens();
  await settled();
  expect(asked).toEqual([]);
});
