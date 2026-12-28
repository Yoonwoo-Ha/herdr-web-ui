import { expect, it } from "bun:test";
import { PageActs, siteOf } from "./page-acts.ts";

function acts() {
  let clock = 0, told = 0, count = 0;
  const all = new PageActs(() => clock, () => { told += 1; }, () => ++count);
  return { all, told: () => told, later: (ms: number): void => { clock += ms; } };
}

it("tells of an act as something is known of it, and again once it is over", () => {
  const { all, later } = acts(), act = all.begins("click");
  expect(all.all).toEqual([]);
  later(5);
  act.knows({ name: "Go" });
  const [begun] = all.all;
  act.ends("done");
  expect([begun, all.all]).toEqual([{ n: 1, kind: "click", at: 0, name: "Go" }, [{ n: 1, kind: "click", at: 0, name: "Go", ends: "done" }]]);
});

it("leaves one that a person has cut short as it was then", () => {
  const { all } = acts(), act = all.begins("type");
  act.ends("stopped");
  act.knows({ chars: 5 });
  act.ends("failed", "covered");
  expect(all.all).toEqual([{ n: 1, kind: "type", at: 0, ends: "stopped", secret: true }]);
});

it("keeps the last ten", () => {
  const { all } = acts();
  for (let n = 0; n < 13; n++) all.did("click", {});
  expect([all.all.length, all.all[0]?.n, all.all.at(-1)?.n]).toEqual([10, 4, 13]);
});

it("tells nobody how many letters come one by one", () => {
  const { all, told } = acts(), letter = (): void => { const act = all.begins("type", true); act.knows({ secret: true }); act.ends("done"); };
  letter();
  const before = told();
  for (let n = 0; n < 7; n++) letter();
  all.did("type", { secret: true, chars: 9 });
  for (let n = 0; n < 3; n++) all.did("press", { secret: true, name: "Backspace" });
  expect([all.all.length, told()]).toEqual([1, before]);
  all.did("click", {});
  letter();
  expect(all.all.map(({ kind }) => kind)).toEqual(["type", "click", "type"]);
});

it("tells nobody of the letters in a secret field that grows with them, and tells where the next one comes to nothing", () => {
  const { all } = acts(), letter = (width: number): void => { const act = all.begins("type", true); act.knows({ box: { x: 0, y: 0, width, height: .1 }, secret: true }); act.ends("done"); };
  for (const width of [.1, .2, .3]) letter(width);
  const first = { n: 1, kind: "type", at: 0, box: { x: 0, y: 0, width: .1, height: .1 }, secret: true } as const;
  expect(all.all).toEqual([{ ...first, ends: "done" }]);
  const last = all.begins("type");
  last.knows({ secret: true, chars: 1 });
  last.ends("failed", "covered");
  expect(all.all).toEqual([{ ...first, ends: "failed", why: "covered" }]);
});

it("tells of a secret field where it is and no more, whatever is known of the act, and whenever that it is one", () => {
  const { all } = acts(), box = { x: .1, y: .2, width: .3, height: .1 }, bare = { kind: "type", at: 0, box, front: "page", document: "d1", ends: "done", secret: true } as const;
  const more = { box, front: "page", document: "d1", name: "Password", chars: 7, across: 1, down: 2, seen: [box] };
  all.did("type", { ...more, secret: true });
  const late = all.begins("type");
  late.knows({ ...more, document: "d2" });
  late.knows({ secret: true });
  late.knows({ name: "Password", chars: 7, secret: undefined });
  late.ends("done");
  expect(all.all).toEqual([{ ...bare, n: 1 }, { ...bare, n: 2, document: "d2" }]);
});

it("takes a field for a secret one until it is known which that is", () => {
  const { all } = acts(), one = all.begins("type");
  one.ends("done");
  expect([one.secret, all.all]).toEqual([true, []]);
  one.knows({ name: "City", chars: 5 });
  expect([one.secret, all.all]).toEqual([false, [{ n: 1, kind: "type", at: 0, name: "City", chars: 5, ends: "done" }]]);
  all.begins("press").ends("failed", "dialog");
  expect(all.all.at(-1)).toEqual({ n: 2, kind: "press", at: 0, secret: true, ends: "failed", why: "dialog" });
});

it("takes a wheel that goes on for one act", () => {
  const { all, later } = acts();
  for (let n = 0; n < 5; n++) { all.did("scroll", { down: 100, front: "page" }); later(300); }
  all.did("scroll", { down: 100, front: "window" });
  expect(all.all.map(({ at, front }) => [at, front])).toEqual([[0, "page"], [1_200, "page"], [1_500, "window"]]);
});

it("names of an address only its site", () => {
  expect([siteOf("https://example.com:8080/reset?token=abc"), siteOf("about:blank"), siteOf("nothing")]).toEqual([{ name: "example.com:8080" }, {}, {}]);
});
