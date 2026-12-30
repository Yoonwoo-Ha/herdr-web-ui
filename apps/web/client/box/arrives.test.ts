import { expect, test } from "bun:test";
import type { Open } from "./open.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), window: globalThis.window ?? globalThis });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { meet, metOf } = await import("./arrives.ts"), { withPage } = await import("./with-open.ts"), { change } = await import("./change.ts"), { boxesOf, KEPT, written } = await import("./open.ts");

const url = "https://example.com/", uses = (at: number) => ({ page: { url, at, driven: "p" } }), hands = (at: number) => ({ handed: { at, reason: "Sign in" } });

test("a page is news once as its agent begins to use it or hands it over, and not where it was there before", () => {
  let met: ReturnType<typeof metOf> | undefined;
  const isNews = (pane: Parameters<typeof metOf>[1], place = "|p"): boolean => { const next = meet(met, metOf(place, pane)); met = next.met; return next.isNews; };
  expect([isNews(uses(5)), isNews(uses(5))]).toEqual([false, false]);
  // one that it only opened is told in the chat
  expect([isNews({}), isNews({ page: { url, at: 6 } })]).toEqual([false, false]);
  expect([isNews(uses(7)), isNews(uses(7))]).toEqual([true, false]);
  expect([isNews({ ...uses(7), ...hands(9) }), isNews({ ...uses(7), ...hands(9) }), isNews(uses(7))]).toEqual([true, false, false]);
  // one from before the last that is known comes to light as that one ends
  expect([isNews(uses(6)), isNews(hands(8)), isNews(hands(10))]).toEqual([false, false, true]);
  expect([isNews(uses(20), "|q"), isNews(uses(21)), isNews(uses(21))]).toEqual([false, false, false]);
});

test("a page that comes by itself takes the place of another agent's, and of nothing that a person has", () => {
  const box = (id: number, at: string, pane = "p"): Open => ({ id, at, pane, was: [] }), ids = (all: readonly Open[]) => all.map(({ id, at, pane }) => `${id} ${pane} ${at}`);
  expect(ids(withPage([box(1, "file/a"), box(2, "web/x")], "p", () => true))).toEqual(["1 p file/a", "2 p web/x", "3 p web/-"]);
  const other = [box(1, "web/-", "q")], came = withPage(other, "p", () => true);
  expect([ids(came), came[0]!.was]).toEqual([["1 p web/-"], [{ pane: "q", at: "web/-" }]]);
  expect(ids(withPage(other, "p", () => false))).toEqual(["1 q web/-", "2 p web/-"]);
  expect(withPage(came, "p", () => true)).toBe(came);
});

test("a page that comes by itself keeps what another window has saved, and what this one has where none is saved any more", () => {
  const all = new Map<string, string>(), had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => all.get(key) ?? null, setItem: (key: string, value: string) => { all.set(key, value); } } });
  try {
    const file = (name: string): Open => ({ id: 1, pane: "p", at: `file/${name}`, was: [] }), saved = (): string[] => written(KEPT).get("|w")?.map(({ at }) => at) ?? [], comes = (): void => change("|w", (boxes) => withPage(boxes, "p", () => true), (boxes) => withPage(boxes, "p", () => false));
    change("|w", () => [file("mine")]);
    all.set(KEPT, JSON.stringify([["|w", [file("theirs")]]]));
    comes();
    expect([saved(), boxesOf("|w").map(({ at }) => at)]).toEqual([["file/theirs", "web/-"], ["file/mine", "web/-"]]);
    change("|w", () => [file("mine")]);
    all.set(KEPT, "[]");
    comes();
    expect(saved()).toEqual(["file/mine", "web/-"]);
  } finally { if (had) Object.defineProperty(globalThis, "localStorage", had); else Reflect.deleteProperty(globalThis, "localStorage"); }
});
