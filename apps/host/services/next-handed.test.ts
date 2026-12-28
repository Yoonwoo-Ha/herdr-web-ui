import { expect, it } from "bun:test";
import type { Delegation } from "../../../packages/protocol/delegation.ts";
import { tasksAs } from "../herdr-core/next.ts";
import { nextTasks } from "./next-handed.ts";

const task: Delegation = { id: "d1", from: "w1:p1", from_agent: "claude", to: "w1:p2", to_agent: "codex", summary: "Write the export", state: "working", created_at: 1_000, updated_at: 4_000 };

it("tells a task to both of its panes, each about the other one, and when it ended only once it has", () => {
  const all = [task, { ...task, id: "d2", state: "accepted" as const, waiting: true as const }, { ...task, id: "d3", state: "released" as const }], tasks = nextTasks({ list: () => all, get: () => undefined, cancel: async () => task });
  expect(tasks.of("w1:p1")).toMatchObject([{ id: "d1", out: true, pane: "w1:p2", agent: { id: "codex", name: "Codex" }, state: "runs", began: 1_000, ended: null }, { state: "asks", ended: null }, { state: "released", ended: 4_000 }]);
  expect(tasks.of("w1:p2")[0]).toMatchObject({ out: false, pane: "w1:p1", agent: { id: "claude", name: "Claude Code" } });
});

it("takes a task back for the pane alone that gave it away, also where that is told by another id", async () => {
  const cancelled: string[] = [], tasks = nextTasks({ list: () => [task], get: (id) => id === "d1" ? task : undefined, cancel: async (id) => { cancelled.push(id); return task; } });
  expect([await tasks.takeBack("w1:p2", "d1"), await tasks.takeBack("w1:p1", "d9")]).toEqual([false, false]);
  expect(cancelled).toEqual([]);
  const told = tasksAs(tasks, { own: (pane) => pane === "moved" ? "w1:p1" : pane, told: (own) => own === "w1:p2" ? "other" : undefined });
  expect(told.of("moved")).toMatchObject([{ out: true, pane: "other" }]);
  expect(await told.takeBack("moved", "d1")).toBe(true);
  expect(cancelled).toEqual(["d1"]);
});
