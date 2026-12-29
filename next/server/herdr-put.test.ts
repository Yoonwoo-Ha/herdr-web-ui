import { expect, it } from "bun:test";
import { isBeside, panesIn } from "../protocol/shape.ts";
import type { Edge, Shape } from "../protocol/v1.ts";
import { putAt } from "./core-layout.ts";
import { type Fault, Model, without } from "./herdr-model.fixture.ts";
import { ANEW, BACK, GONE, MOVED, ownTab, PART, put, WAITS } from "./herdr-put.ts";

const SIDES: readonly Edge[] = ["left", "right", "up", "down"];
/** mulberry32: the same seed gives the same tries. */
const chance = (seed: number) => (): number => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
const round = (shape: Shape): unknown => "pane" in shape ? shape.pane : [shape.split, Math.round(shape.share * 1e6), round(shape.first), round(shape.second)];
const leaf = (pane: string): Shape => ({ pane }), row = (first: string, second: string, share = .5): Shape => ({ split: "right", share, first: leaf(first), second: leaf(second) });

/** Up to three workspaces with up to three tabs of up to four panes, some with one alone in front, and somebody at one of them in herdr's own window. */
function world(rnd: () => number): Model {
  const model = new Model(), upTo = (n: number): number => 1 + Math.floor(rnd() * n);
  let panes = 0;
  const shape = (n: number): Shape => { if (n === 1) return leaf(`p${++panes}`); const first = upTo(n - 1); return { split: rnd() < .5 ? "right" : "down", share: [.3, .5, .6][upTo(3) - 1]!, first: shape(first), second: shape(n - first) }; };
  for (let left = upTo(3); left > 0; left--) model.space(...Array.from({ length: upTo(3) }, () => shape(upTo(4))));
  for (const tab of model.tabs()) { const all = panesIn(tab.shape); tab.focused = all[upTo(all.length) - 1]!; tab.zoomed = all.length > 1 && rnd() < .2; }
  model.choose(model.tabs()[upTo(model.tabs().length) - 1]!.focused);
  return model;
}

it("puts a pane to any side of another one, in its tab or from another, and leaves all else as it was; what goes wrong loses none and is said as it is", async () => {
  const rnd = chance(276), pick = <One>(all: readonly One[]): One => all[Math.floor(rnd() * all.length)]!, seen = new Set<string>();
  for (let n = 0; n < 12_000; n++) {
    const model = world(rnd), all = model.all().sort();
    if (all.length < 2) continue;
    const pane = pick(all), beside = pick(all.filter((id) => id !== pane)), side = pick(SIDES), share = pick([.3, .5, .6]), [, home] = model.at(pane)!, [, target] = model.at(beside)!, front = model.front();
    const old = JSON.stringify([home, target]), was = isBeside(target.shape, [pane], beside, side, share), wanted = was ? target.shape : putAt(without(target.shape, pane)!, beside, leaf(pane), side, share);
    // a third of them with up to three calls that fail
    let left = n % 3 === 0 ? 1 + Math.floor(rnd() * 3) : 0, failed = false;
    model.fault = (): Fault => { if (left === 0 || rnd() > .3) return null; left--; failed = true; return pick(["never", "lost", "late"]); };
    const said = await put(model, { do: "put", pane, beside, side, share, from: home.id, in: target.id }).then(() => null, (error: Error) => error.message);
    model.settle();
    const tell = JSON.stringify({ n, pane, beside, side, said, calls: model.calls }), done = JSON.stringify(round(target.shape)) === JSON.stringify(round(wanted)), waits = home === target && model.at(pane)![1] !== target;
    expect(model.all().sort(), tell).toEqual(all);
    if (failed) {
      if (said === null) expect(done, tell).toBe(true);
      // one that waits in a tab of its own is said to
      else if (!/may have been done/.test(said)) { expect(waits, tell).toBe(said === WAITS); if (!done && ![WAITS, BACK].includes(said) && !said.startsWith("It went")) expect(JSON.stringify([round(home.shape), round(target.shape)]), tell).toBe(JSON.stringify((JSON.parse(old) as { shape: Shape }[]).map(({ shape }) => round(shape)))); }
      seen.add(said ?? "done");
      continue;
    }
    expect([said, done], tell).toEqual([null, true]);
    if (home === target || front !== pane) expect(model.front(), tell).toBe(front);
  }
  // each end was met
  expect([...seen]).toEqual(expect.arrayContaining(["done", BACK]));
}, 60_000);

it("puts all of a tab beside a pane of another one, and as a tab of its own into another workspace, as it stands", async () => {
  const rnd = chance(7), pick = <One>(all: readonly One[]): One => all[Math.floor(rnd() * all.length)]!;
  for (let n = 0; n < 4_000; n++) {
    const model = world(rnd), all = model.all().sort(), tabs = model.tabs();
    if (tabs.length < 2) continue;
    const from = pick(tabs), to = pick(tabs.filter((tab) => tab !== from)), beside = pick(panesIn(to.shape)), side = pick(SIDES), shape = structuredClone(from.shape), pane = pick(panesIn(shape)), others = model.spaces.filter(({ tabs }) => !tabs.includes(from));
    let left = n % 3 === 0 ? 3 : 0;
    model.fault = (): Fault => left > 0 && rnd() < .15 ? (left--, pick(["never", "lost", "late"])) : null;
    const own = others.length > 0 && n % 2 === 0, wanted = own ? shape : putAt(to.shape, beside, shape, side, .5), before = own ? pick([...others[0]!.tabs.map(({ id }) => id), null]) : null;
    const said = await (own ? ownTab(model, { do: "own_tab", pane, all: true, workspace: others[0]!.id, before, from: from.id }, () => "Logs") : put(model, { do: "put", pane, all: true, beside, side, from: from.id, in: to.id })).then(() => null, (error: Error) => error.message);
    model.settle();
    const tell = JSON.stringify({ n, own, said, calls: model.calls }), [space, tab] = model.at(panesIn(shape)[0]!)!;
    expect(model.all().sort(), tell).toEqual(all);
    if (said === null) expect(round(tab.shape), tell).toEqual(round(wanted));
    else expect(n % 3, `${tell} ${said === PART}`).toBe(0);
    if (own && said === null) expect(space.tabs[space.tabs.indexOf(tab) + 1]?.id ?? null, tell).toBe(before);
  }
}, 60_000);

it("does nothing where somebody has moved one of the two since, or ended it, or the device may not any more, and says so", async () => {
  const start = (): Model => { const model = new Model(); model.space(row("a", "b"), leaf("c")); return model; }, said = (model: Model, more: object = {}) => put(model, { do: "put", pane: "c", beside: "a", side: "left", from: "w1:t2", in: "w1:t1", ...more }).then(() => null, (error: Error) => error.message);
  for (const [more, why] of [[{ from: "w1:t9" }, MOVED], [{ in: "w1:t9" }, MOVED], [{ pane: "x" }, GONE], [{ beside: "x" }, GONE]] as const) {
    const model = start();
    expect([await said(model, more), model.calls]).toEqual([why, ["session.snapshot"]]);
  }
  const model = start();
  model.mayFirst = false;
  expect([await said(model), model.all()]).toEqual(["revoked", ["a", "b", "c"]]);
  // it stands there already, whoever put it there
  const done = start();
  expect([await said(done), await said(done), round(done.tabs()[0]!.shape)]).toEqual([null, null, ["right", 500_000, ["right", 500_000, "c", "a"], "b"]]);
  // one call that never came there is made again
  const again = start();
  again.fault = (_, method) => method === "pane.move" && again.calls.filter((call) => call === method).length === 1 ? "never" : null;
  expect([await said(again, { side: "right" }), round(again.tabs()[0]!.shape)]).toEqual([null, ["right", 500_000, ["right", 500_000, "a", "c"], "b"]]);
  // out of its tab, and herdr takes it in nowhere any more
  const alone = start();
  alone.fault = (_, method) => method === "pane.move" && alone.calls.filter((call) => call === method).length > 1 ? "never" : null;
  expect([await said(alone, { pane: "b", from: "w1:t1" }), alone.tabs().map(({ shape }) => round(shape))]).toEqual([WAITS, ["a", "c", "b"]]);
  // and between two calls
  const later = start();
  later.meanwhile = (call) => { if (call === 1) { later.tab(later.spaces[0]!, leaf("a")); later.tabs()[0]!.shape = leaf("b"); } };
  expect([await said(later), later.all().sort()]).toEqual([MOVED, ["a", "b", "c"]]);
});

it("asks once more for a change of places that never came there, and gives a pane that stands there another share", async () => {
  const model = new Model();
  model.space(row("a", "b"), leaf("c"));
  model.fault = (_, method) => method === "pane.swap" && model.calls.filter((call) => call === method).length === 1 ? "never" : null;
  await put(model, { do: "put", pane: "c", beside: "a", side: "left", from: "w1:t2", in: "w1:t1" });
  expect(round(model.tabs()[0]!.shape)).toEqual(["right", 500_000, ["right", 500_000, "c", "a"], "b"]);
  model.fault = () => null;
  await put(model, { do: "put", pane: "c", beside: "a", side: "left", share: .3, from: "w1:t1", in: "w1:t1" });
  expect(round(model.tabs()[0]!.shape)).toEqual(["right", 500_000, ["right", 300_000, "c", "a"], "b"]);
});

it("takes no other pane along to where somebody else has put the first one of its tab", async () => {
  const model = new Model();
  model.space(row("a", "b"));
  model.space(leaf("c"));
  model.space(leaf("d"));
  const [, till, rest] = model.spaces;
  model.fault = (_, method) => method === "pane.move" && model.calls.filter((call) => call === method).length === 1 ? "never" : null;
  model.meanwhile = (_, method) => { if (method !== "pane.move" || model.at("a")![0] === rest) return; model.tabs()[0]!.shape = leaf("b"); model.tabs()[0]!.focused = "b"; model.tab(rest!, leaf("a")); };
  expect(await ownTab(model, { do: "own_tab", pane: "a", all: true, workspace: till!.id, before: null, from: "w1:t1" }, () => null).then(() => null, (error: Error) => error.message)).toBe(MOVED);
  expect([model.at("a")![0].id, model.at("b")![0].id]).toEqual(["w3", "w1"]);
});

it("does not take it for done where somebody else gave it another share", async () => {
  const model = new Model();
  model.space(row("a", "b"), leaf("c"));
  model.fault = (_, method) => method === "pane.move" ? "never" : null;
  model.meanwhile = (_, method) => { if (method === "pane.move" && model.tabs().length > 1) { model.tabs()[0]!.shape = putAt(model.tabs()[0]!.shape, "a", leaf("c"), "right", .7); model.spaces[0]!.tabs.pop(); } };
  expect(await put(model, { do: "put", pane: "c", beside: "a", side: "right", share: .3, from: "w1:t2", in: "w1:t1" }).then(() => null, (error: Error) => error.message)).toBe(MOVED);
});

it("says that only a part of a tab went where somebody took one on right after the last came", async () => {
  for (const wanted of ["put", "own_tab"] as const) {
    const model = new Model();
    model.space(row("a", "b"));
    model.space(leaf("c"));
    const third = model.space(leaf("d"));
    model.meanwhile = (_, method) => {
      if (method !== "session.snapshot" || model.at("a")![0].id !== "w2" || model.at("b")![0].id !== "w2") return;
      model.at("a")![1].shape = without(model.at("a")![1].shape, "a")!;
      model.tab(third, leaf("a"));
    };
    const done = wanted === "put" ? put(model, { do: "put", pane: "a", all: true, beside: "c", side: "right", from: "w1:t1", in: "w2:t2" }) : ownTab(model, { do: "own_tab", pane: "a", all: true, workspace: "w2", before: null, from: "w1:t1" }, () => null);
    expect(await done.then(() => null, (error: Error) => error.message)).toBe(PART);
  }
});

it("shows the pane alone again that did so, also where the other one only came back", async () => {
  const model = new Model();
  model.space(row("a", "b"));
  Object.assign(model.tabs()[0]!, { zoomed: true, focused: "a" });
  model.fault = (_, method) => { const moves = model.calls.filter((call) => call === "pane.move").length; return method === "pane.move" && (moves === 2 || moves === 3) ? "never" : null; };
  expect(await put(model, { do: "put", pane: "b", beside: "a", side: "left", from: "w1:t1", in: "w1:t1" }).then(() => null, (error: Error) => error.message)).toBe(BACK);
  expect(model.tabs()).toHaveLength(1);
  expect(model.tabs()[0]).toMatchObject({ zoomed: true, focused: "a" });
});

it("does not change two back that somebody else has set right before it asks again", async () => {
  const model = new Model();
  model.space(row("a", "b"), leaf("c"));
  model.fault = (_, method) => method === "pane.swap" ? "never" : null;
  let looks = 0;
  model.meanwhile = (_, method) => {
    if (method !== "session.snapshot" || !model.calls.includes("pane.swap") || ++looks !== 2) return;
    model.fault = () => null;
    model.tabs()[0]!.shape = JSON.parse(JSON.stringify(model.tabs()[0]!.shape).replace(/"[ac]"/g, (one) => one === '"a"' ? '"c"' : '"a"')) as Shape;
  };
  await put(model, { do: "put", pane: "c", beside: "a", side: "left", from: "w1:t2", in: "w1:t1" });
  expect(isBeside(model.tabs()[0]!.shape, ["c"], "a", "left")).toBe(true);
  expect(model.calls.filter((call) => call === "pane.swap")).toHaveLength(1);
});

it("does not say that one has a tab of its own which ended or was taken on before that was seen", async () => {
  for (const [ends, says] of [[true, GONE], [false, MOVED]] as const) {
    const model = new Model();
    model.space(row("a", "b"));
    model.space(leaf("c"));
    model.space(leaf("d"));
    model.meanwhile = (_, method) => {
      if (method !== "session.snapshot" || !model.calls.includes("pane.move") || model.at("a")?.[0].id !== "w2") return;
      const [space, tab] = model.at("a")!;
      space.tabs.splice(space.tabs.indexOf(tab), 1);
      if (!ends) model.tab(model.spaces[2]!, leaf("a"));
    };
    expect(await ownTab(model, { do: "own_tab", pane: "a", workspace: "w2", before: null, from: "w1:t1" }, () => null).then(() => null, (error: Error) => error.message)).toBe(says);
  }
});

it("takes what somebody chose for theirs, also where herdr refused the call that would have chosen it", async () => {
  const model = new Model();
  model.space(row("a", "b"), leaf("c"));
  model.choose("a");
  const does = model.ask.bind(model);
  model.ask = async (method, params, first) => { if (method === "pane.swap") { model.choose("c"); throw new Error("refused"); } return does(method, params, first); };
  await put(model, { do: "put", pane: "c", beside: "b", side: "left", from: "w1:t2", in: "w1:t1" }).catch(() => {});
  expect(model.front()).toBe("c");
});

it("goes on no further once herdr began anew in the middle, and says so", async () => {
  const model = new Model();
  model.space(row("a", "b"));
  model.meanwhile = (_, method) => { if (method === "pane.move") model.run = 2; };
  expect(await put(model, { do: "put", pane: "b", beside: "a", side: "left", from: "w1:t1", in: "w1:t1" }).then(() => null, (error: Error) => error.message)).toBe(ANEW);
  expect(model.calls.filter((call) => call === "pane.move")).toHaveLength(1);
  // also after its last call, which may have moved another one's
  const last = new Model();
  last.space(row("a", "b"), leaf("c"));
  last.meanwhile = (_, method) => { if (method === "pane.move") last.run = 2; };
  expect(await put(last, { do: "put", pane: "c", beside: "a", side: "right", from: "w1:t2", in: "w1:t1" }).then(() => null, (error: Error) => error.message)).toBe(ANEW);
});

it("leaves herdr's own window where somebody has gone meanwhile", async () => {
  const model = new Model();
  model.space(row("a", "b"), row("c", "d"));
  model.choose("a");
  model.meanwhile = (_, method) => { if (method === "pane.swap") model.choose("d"); };
  await put(model, { do: "put", pane: "b", beside: "a", side: "left", from: "w1:t1", in: "w1:t1" });
  // it went on from there, by a call of ours
  expect([round(model.tabs()[0]!.shape), model.calls.at(-1)]).toEqual([["right", 500_000, "b", "a"], "session.snapshot"]);
  const other = new Model();
  other.space(row("a", "b"), row("c", "d"));
  other.choose("a");
  other.meanwhile = (call) => { if (call === 2) other.choose("d"); };
  await put(other, { do: "put", pane: "b", beside: "a", side: "right", from: "w1:t1", in: "w1:t1" });
  await put(other, { do: "put", pane: "b", beside: "a", side: "left", from: other.at("b")![1].id, in: "w1:t1" });
  expect(other.front()).toBe("d");
});
