import { expect, test } from "bun:test";
import { LOCAL_MACHINE } from "../../../packages/protocol/machines.ts";
import type { SharedPreferences } from "../../../packages/protocol/preferences.ts";
import { carryPin, nextPins } from "./next-pins.ts";

test("a pin keeps its place until it is taken away, and what is gone or locked is told apart", () => {
  const kept: SharedPreferences = { revision: 1, settings: { agentLocks: true, lockedAgents: ["local:w1:p1", "local:w5:p1"] }, pins: ["far:workspace:w1", "local:w1:p1", "no pin", "local:w9:p9"] };
  const pins = nextPins({ get: () => kept, set: ({ settings, pins }) => { kept.pins = pins!; Object.assign(kept.settings, settings); } }), gone = ({ id }: { id: string }) => id === "w9:p9";
  pins.pin({ kind: "workspace", id: "w2" }, true, () => false);
  pins.pin({ kind: "pane", id: "w1:p1" }, true, gone);
  expect(pins.all()).toEqual([{ pc: "far", kind: "workspace", id: "w1" }, { kind: "pane", id: "w1:p1", locked: true }, { kind: "workspace", id: "w2" }]);
  pins.pin({ pc: "far", kind: "workspace", id: "w1" }, false, gone);
  // what this one cannot read is somebody else's
  expect(kept.pins).toEqual(["local:w1:p1", "no pin", "local:workspace:w2"]);
  // whoever has the pane w5:p1 now was never locked
  expect(kept.settings.lockedAgents).toEqual(["local:w1:p1"]);
  expect(() => { pins.pin({ kind: "pane", id: "w1:p1" }, false, gone); }).toThrow("locked");
  // one that is pinned again is not locked by what it was before
  kept.settings.agentLocks = false;
  pins.pin({ kind: "pane", id: "w1:p1" }, false, gone);
  pins.pin({ kind: "pane", id: "w1:p1" }, true, gone);
  expect([pins.all(), kept.settings.lockedAgents]).toEqual([[{ kind: "workspace", id: "w2" }, { kind: "pane", id: "w1:p1" }], []]);
});

test("one that is pinned goes before another or behind all, and only while both are", () => {
  const kept: SharedPreferences = { revision: 1, settings: { lockedAgents: ["local:w1:p1"] }, pins: ["local:workspace:w1", "no pin", "local:w1:p1", "far:workspace:w1", "local:workspace:w2"] };
  const pins = nextPins({ get: () => kept, set: ({ settings, pins }) => { kept.pins = pins!; Object.assign(kept.settings, settings); } }), here = () => false, w1 = { kind: "workspace", id: "w1" } as const, w2 = { kind: "workspace", id: "w2" } as const, far = { ...w1, pc: "far" };
  pins.pin(w2, true, here, w1);
  expect(kept.pins).toEqual(["local:workspace:w2", "local:workspace:w1", "no pin", "local:w1:p1", "far:workspace:w1"]);
  pins.pin(w1, true, here, null);
  pins.pin(w2, true, here, far);
  expect(kept.pins).toEqual(["no pin", "local:w1:p1", "local:workspace:w2", "far:workspace:w1", "local:workspace:w1"]);
  // somebody else took the one or the other away meanwhile
  expect(() => { pins.pin({ kind: "workspace", id: "w3" }, true, here, w1); }).toThrow("not pinned any more");
  expect(() => { pins.pin(w1, true, here, { kind: "workspace", id: "w3" }); }).toThrow("not pinned any more");
  expect([kept.pins, kept.settings.lockedAgents]).toEqual([["no pin", "local:w1:p1", "local:workspace:w2", "far:workspace:w1", "local:workspace:w1"], ["local:w1:p1"]]);
  // one that is closed is still on the page that names it, and goes with this
  pins.pin(w1, true, ({ id }) => id === "w2", w2);
  expect(kept.pins).toEqual(["no pin", "local:w1:p1", "local:workspace:w1", "far:workspace:w1"]);
});

test("an agent of another PC is not locked here, and its pin can be taken away with the lock that today's Ovis kept", () => {
  const kept: SharedPreferences = { revision: 1, settings: { agentLocks: true, lockedAgents: ["far:w1:p1", "local:w1:p1"] }, pins: ["far:w1:p1", "local:w1:p1"] };
  const pins = nextPins({ get: () => kept, set: ({ settings, pins }) => { if (pins) kept.pins = pins; Object.assign(kept.settings, settings); } });
  expect(pins.all()).toEqual([{ pc: "far", kind: "pane", id: "w1:p1" }, { kind: "pane", id: "w1:p1", locked: true }]);
  pins.pin({ pc: "far", kind: "pane", id: "w1:p1" }, false, () => false);
  expect([kept.pins, kept.settings.lockedAgents]).toEqual([["local:w1:p1"], ["local:w1:p1"]]);
});

test("an agent stays pinned and locked under the id it gets, and no other is by that", () => {
  const kept: SharedPreferences = { revision: 1, settings: { lockedAgents: ["local:w1:p1"] }, pins: ["local:workspace:w1", "local:w1:p1", "far:w1:p1"] };
  const carry = (pc: string, from: string, to: string) => { carryPin({ get: () => kept, set: ({ settings, pins }) => { if (pins) kept.pins = pins; Object.assign(kept.settings, settings); } }, pc, from, to); return [kept.pins, kept.settings.lockedAgents]; };
  expect(carry(LOCAL_MACHINE, "w1:p1", "w2:p5")).toEqual([["local:workspace:w1", "local:w2:p5", "far:w1:p1"], ["local:w2:p5"]]);
  expect(carry("far", "w1:p1", "w2:p5")).toEqual([["local:workspace:w1", "local:w2:p5", "far:w2:p5"], ["local:w2:p5"]]);
  // one that is not pinned takes an id that a pinned one had
  expect(carry(LOCAL_MACHINE, "w1:p2", "w2:p5")).toEqual([["local:workspace:w1", "far:w2:p5"], []]);
});

test("an agent stays in its group under another id, and keeps the one a page of today's Ovis carried before", () => {
  const kept: SharedPreferences = { revision: 1, settings: { agentGroupOf: { "local:w1:p1": "Tasks", "local:w2:p5": "Replies", "far:w1:p1": "Agents" } } };
  let writes = 0;
  const carry = (pc: string, from: string, to: string) => { carryPin({ get: () => kept, set: ({ settings }) => { writes++; Object.assign(kept.settings, settings); } }, pc, from, to); return kept.settings.agentGroupOf; };
  expect(carry(LOCAL_MACHINE, "w1:p1", "w2:p5")).toEqual({ "local:w2:p5": "Tasks", "far:w1:p1": "Agents" });
  expect([carry(LOCAL_MACHINE, "w1:p1", "w2:p5"), writes]).toEqual([{ "local:w2:p5": "Tasks", "far:w1:p1": "Agents" }, 1]);
});
