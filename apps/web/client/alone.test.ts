import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import type { Pane, Question } from "../../../packages/wire/v1.ts";
import type { Shows } from "./alone.ts";
import { leadsTo } from "./desktop.ts";
import type { Item, News } from "./news.ts";
import type { PcView } from "./pc.ts";
import type { Pcs } from "./pcs.ts";
import { settingsPage } from "./settings.fixture.ts";

settingsPage();
const { bring } = await import("./alone.ts");
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });
afterAll(() => { jest.useRealTimers(); });

const pane = (id: string, more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "blocked", title: "Fix the cart", folder: "/shop", ...more });
const asks = (of: Pane): Question => ({ kind: "question", id: `${of.id}-q`, pane: of.id, text: "May I run this?", about: "git push", options: [{ id: "yes", label: "Yes" }] }) as unknown as Question;
const item = (address: string, of: Pane, question?: Question): Item => ({ key: `${address}|${of.id}`, address, pane: of, question });
/** One who shows them, and what becomes of each. */
function shower(isSeen = false) {
  const said: string[] = [], over = new Set<Item>(), told: Item[] = [];
  let hears = (): void => {};
  const news = { unseen: undefined, reached: (one: Item) => { told.push(one); }, isOver: (one: Item) => over.has(one) } as unknown as News;
  const pcs = { views: () => [{ address: "", name: "Studio" }, { address: "/pc/mini", name: "Mini" }] as PcView[], subscribe: (heard: () => void) => { hears = heard; return () => {}; } } as unknown as Pcs;
  const by: Shows = { mine: () => true, isSeen: async () => isSeen, put: async (title, words, data) => { said.push(`${title}: ${words} -> ${leadsTo(data)}`); }, close: async (tag) => { said.push(`closed ${tag}`); } };
  bring(news, pcs, by);
  const pass = async (ms: number): Promise<void> => { jest.advanceTimersByTime(ms); for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { news, said, told, pass, ends: (one: Item) => { over.add(one); hears(); } };
}

it("tells of a question once it has stood unanswered for a while, with where a press leads, also behind another PC", async () => {
  const { news, said, told, pass } = shower(), here = pane("t1"), there = pane("w1:p2");
  news.unseen!(item("", here, asks(here)));
  news.unseen!(item("/pc/mini", there, asks(there)));
  await pass(9_000);
  expect(said).toEqual([]);
  await pass(2_000);
  expect(said).toEqual(["Fix the cart: May I run this?\ngit push -> /pane/t1", "Mini · Fix the cart: May I run this?\ngit push -> /pc/mini/pane/w1%3Ap2"]);
  expect(told).toHaveLength(2);
});

it("says nothing to whoever sits at Ovis, nor of a question that was answered in time", async () => {
  const seen = shower(true), quick = shower(), of = pane("t1"), one = item("", of, asks(of));
  seen.news.unseen!(one);
  quick.news.unseen!(one);
  quick.ends(one);
  await seen.pass(11_000);
  await quick.pass(11_000);
  expect([seen.said, seen.told, quick.said]).toEqual([[], [], []]);
});

it("takes one back once its question is answered, wherever that was", async () => {
  const { news, said, pass, ends } = shower(), of = pane("t1"), one = item("", of, asks(of));
  news.unseen!(one);
  await pass(11_000);
  ends(one);
  await pass(0);
  expect(said.at(-1)).toBe("closed alone |t1");
});

it("leads to the list, to a pane, or to the page that an agent handed over", () => {
  expect([leadsTo({}), leadsTo({ pane: "t 1/2" }), leadsTo({ pane: "t1", page: true }), leadsTo({ pane: "t1", pc: "my pc" })]).toEqual(["/", "/pane/t%201%2F2", "/pane/t1/web/-", "/pc/my%20pc/pane/t1"]);
});
