import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PaneIds } from "./herdr-ids.ts";

/** What herdr says while it has these panes, each as its id and its terminal. */
const herdr = (...panes: string[]) => ({ panes: panes.map((pane) => { const [pane_id = "", terminal_id = ""] = pane.split(" "); return { pane_id, terminal_id }; }) });
let folder: string, file: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "ovis-ids-")); file = join(folder, "moved.json"); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("tells a pane by the id it had before it went to another workspace, and asks herdr for it by the one it has there", () => {
  const ids = new PaneIds(file);
  ids.of(herdr("w1:p1 a", "w1:p2 b"));
  // it went there while the server did not run, and once more from where it is
  for (const own of ["w2:p1", "w3:p1"]) expect(new PaneIds(file).of({ focused_pane_id: own, ...herdr("w1:p2 b", `${own} a`) })).toEqual({ focused_pane_id: "w1:p1", ...herdr("w1:p2 b", "w1:p1 a") });
  // the server was started anew: it knows before it has read anything
  const again = new PaneIds(file);
  expect(again.asked({ pane_id: "w1:p1", text: "w1:p1", destination: { target_pane_id: "w1:p1", split: "right" } })).toEqual({ pane_id: "w3:p1", text: "w1:p1", destination: { target_pane_id: "w3:p1", split: "right" } });
  expect([again.own("w1:p2"), again.told({ pane_id: "w3:p1", terminal_id: "a" })]).toEqual(["w1:p2", "w1:p1"]);
  // one that herdr made since is known by its own, unless that is the id of the first
  expect([again.told({ pane_id: "w1:p3", terminal_id: "c" }), again.told({ pane_id: "w1:p1", terminal_id: "d" })]).toEqual(["w1:p3", undefined]);
  // it is closed
  again.of(herdr("w1:p2 b"));
  expect(new PaneIds(file).own("w1:p1")).toBe("w1:p1");
});

it("keeps the ids once it can write again", () => {
  const ids = new PaneIds(join(folder, "new", "moved.json"));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  for (let i = 0; i < 2; i++) ids.of(herdr("w1:p1 a"));
  mkdirSync(join(folder, "new"));
  ids.of(herdr("w1:p1 a"));
  expect([warn.mock.calls.length, existsSync(join(folder, "new", "moved.json"))]).toEqual([1, true]);
  warn.mockRestore();
});

it("goes on so once herdr was started again, and takes no pane for another one when herdr gives an id again", () => {
  new PaneIds(file).of(herdr("w1:p1 a", "w2:p1 b"));
  const ids = new PaneIds(file);
  ids.of(herdr("w2:p1 b", "w3:p1 a"));
  expect(ids.of(herdr("w2:p1 c", "w3:p1 d"))).toEqual(herdr("w2:p1 c", "w1:p1 d"));
  expect(ids.of(herdr("w2:p1 c", "w3:p1 d", "w1:p1 e"))).toEqual(herdr("w2:p1 c", "w1:p1 d", "w1:p1.2 e"));
  expect([ids.own("w1:p1"), ids.own("w1:p1.2")]).toEqual(["w3:p1", "w1:p1"]);
  // the first is closed: what is still sent to it does not go to the other one
  expect(ids.of(herdr("w2:p1 c", "w1:p1 e"))).toEqual(herdr("w2:p1 c", "w1:p1.2 e"));
  expect(() => ids.asked({ pane_id: "w1:p1" })).toThrow("no such pane");
  expect(ids.asked({ pane_id: "w1:p1.2" })).toEqual({ pane_id: "w1:p1" });
});
