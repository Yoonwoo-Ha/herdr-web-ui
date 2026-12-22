import { describe, expect, it } from "bun:test";
import { MAX_FIRST_MESSAGE_CHARS } from "../../../../packages/protocol/launch-rules.ts";
import { TASK_AGENTS } from "../../../../packages/protocol/native-task.ts";
import type { SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { adjacentTabPane, numberedTabPane } from "./adjacentTarget.ts";
import { cardsNote, collieLead, collieMessage, collieOffer, collieTabs, shownCollies } from "./collie.ts";
import type { Translate } from "./i18n.ts";
import { PaneLenses } from "./paneLens.ts";
import { tabsToBulkClose } from "./tabBulkClose.ts";
import { groupTabBoundary, herdrTabBoundary, movedTabOrder } from "./tabOrder.ts";
import { tabsInRow } from "./tabOverflow.ts";
import { pinnedFirst, tabPinKey } from "./tabPins.ts";

const ON = { collie: true };
const OFF = { collie: false };
const tree = (repo: string, linked: boolean) => ({ is_linked_worktree: linked, repo_key: repo, repo_name: repo, checkout_path: `/${repo}` }) as WorkspaceInfo["worktree"];

/** `places`: each workspace's tabs, one pane a tab: `w1: ["a", "b"]` is panes `a`, `b` in tabs `a:t`, `b:t`. */
function pc(places: Record<string, string[]>, collies?: string[], worktrees: Record<string, WorkspaceInfo["worktree"]> = {}): SessionSnapshot {
  const panes = Object.entries(places).flatMap(([workspace_id, ids]) => ids.map((id) => ({ pane_id: id, tab_id: `${id}:t`, workspace_id, terminal_id: `${id}:term`, revision: 1, focused: false, agent: "claude", agent_status: "idle" as const })));
  return {
    protocol: 22, version: "test", layouts: [], agents: [], panes,
    workspaces: Object.keys(places).map((id, at) => ({ workspace_id: id, label: id, active_tab_id: `${places[id]![0]}:t`, number: at + 1, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: worktrees[id] ?? null })),
    tabs: panes.map((pane, at) => ({ tab_id: pane.tab_id, workspace_id: pane.workspace_id, label: "", number: at + 1, pane_count: 1, focused: false, agent_status: "idle" })),
    ...(collies ? { collies } : {}),
  };
}
const offers = (settings: { collie: boolean }, snapshot: SessionSnapshot) => snapshot.workspaces.map((workspace) => collieOffer(settings, workspace, snapshot));

describe("what a project's menu offers", () => {
  it("offers nothing with the switch off, and nothing on a PC whose Ovis names no Collies", () => {
    expect(offers(OFF, pc({ w1: ["a"] }, ["a"]))).toEqual([undefined]);
    expect(offers(ON, pc({ w1: ["a"] }))).toEqual([undefined]);
    expect(collieOffer(ON, pc({ w1: ["a"] }).workspaces[0]!, null)).toBeUndefined();
  });

  it("offers to call one, or shows the one the project has", () => {
    expect(offers(ON, pc({ w1: ["a", "b"], w2: ["c"] }, ["b"]))).toEqual(["b", null]);
  });

  it("counts a repository and its worktrees as one project, asked for on the repository's own row", () => {
    const worktrees = { main: tree("r", false), side: tree("r", true), other: tree("s", true) };
    expect(offers(ON, pc({ main: ["a"], side: ["b"], other: ["c"] }, [], worktrees))).toEqual([null, undefined, null]);
    // the Collie may stand in a worktree: the project's row still shows it
    expect(offers(ON, pc({ main: ["a"], side: ["b"], other: ["c"] }, ["b"], worktrees))).toEqual(["b", undefined, null]);
  });

  it("does not take a pane that is gone for the project's Collie", () => {
    expect(offers(ON, pc({ w1: ["a"] }, ["gone"]))).toEqual([null]);
  });
});

it("shows no Collie on a device whose switch is off", () => {
  const snapshot = pc({ w1: ["a", "b"] }, ["b"]);
  expect(shownCollies(OFF, snapshot)).toEqual([]);
  expect(collieTabs(OFF, snapshot).size).toBe(0);
  expect(shownCollies(ON, snapshot)).toEqual(["b"]);
  expect([...collieTabs(ON, snapshot)]).toEqual(["b:t"]);
});

describe("the row with a Collie's tab first", () => {
  const tabs = ["a", "b", "c", "d", "e"].map((tab_id) => ({ tab_id }));
  const lead = new Set(["d"]);
  const pinned = new Set(["b", "e"]);
  const drawn = ["d", "b", "e", "a", "c"];

  it("draws it before the pinned tabs, once when it is pinned too", () => {
    expect(pinnedFirst(tabs, pinned, lead).map((tab) => tab.tab_id)).toEqual(drawn);
    expect(pinnedFirst(tabs, new Set(["b", "d"]), lead).map((tab) => tab.tab_id)).toEqual(["d", "b", "a", "c", "e"]);
  });

  it("is main's row for every set of pinned tabs where there is none", () => {
    for (let mask = 0; mask < 2 ** tabs.length; mask++) {
      const some = new Set(tabs.filter((_, at) => (mask >> at) & 1).map((tab) => tab.tab_id));
      expect(pinnedFirst(tabs, some)).toEqual([...tabs.filter((tab) => some.has(tab.tab_id)), ...tabs.filter((tab) => !some.has(tab.tab_id))]);
    }
  });

  it("moves every other tab inside its own group, and never the Collie's", () => {
    const order = tabs.map((tab) => tab.tab_id);
    const redrawn = (next: readonly string[]) => pinnedFirst(next.map((tab_id) => ({ tab_id })), pinned, lead).map((tab) => tab.tab_id);
    const groupOf = (id: string) => lead.has(id) ? 0 : pinned.has(id) ? 1 : 2;
    let moves = 0;
    for (const id of order) for (let boundary = 0; boundary <= order.length; boundary++) {
      const held = groupTabBoundary(drawn, 3, id, boundary, 1);
      const asked = movedTabOrder(drawn, id, held);
      const told = herdrTabBoundary(order, drawn, 3, id, held, 1);
      if (asked === null) { expect(told).toBeNull(); continue; }
      expect(asked.map(groupOf)).toEqual([0, 1, 1, 2, 2]);
      expect(redrawn(movedTabOrder(order, id, told!)!)).toEqual(asked);
      expect(id).not.toBe("d");
      moves += 1;
    }
    expect(moves).toBeGreaterThan(0);
  });

  it("keeps the pinned tabs narrow and the Collie's as wide as any", () => {
    const wide = (pins: number, first: number) => tabsInRow(6, 0, 700, 40, undefined, -1, 0, pins, first).length;
    expect(wide(2, 3)).toBe(wide(2, 2));
    expect(tabsInRow(6, 5, 700, 40, undefined, -1, 0, 0, 1)).toEqual(tabsInRow(6, 5, 700, 40));
  });

  it("goes by that row for Next tab, a tab's number and Close tabs to the right", () => {
    const snapshot = pc({ w1: ["a", "b", "c"] }, ["c"]);
    const first = collieTabs(ON, snapshot);
    const viewed = () => undefined;
    const none = new Set<string>();
    expect(numberedTabPane(snapshot, "a", 1, viewed, none, first)).toBe("c");
    expect(numberedTabPane(snapshot, "a", 1, viewed, none)).toBe("a");
    expect(adjacentTabPane(snapshot, "c", 1, viewed, none, first)).toBe("a");
    const right = (tabId: string, pins: string[] = []) => tabsToBulkClose(snapshot, "local", tabId, "right", pins, () => false, first).map((tab) => tab.tab_id);
    expect(right("a:t")).toEqual(["b:t"]);
    expect(right("c:t", [tabPinKey("local", snapshot.panes[0]!)])).toEqual(["b:t"]);
  });
});

describe("the view a Collie's pane opens in", () => {
  it("is Chat whatever the default says, and one view is kept from then on", () => {
    const lenses = new PaneLenses("terminal");
    expect(lenses.peek("local/a", true, false, true)).toBe("chat");
    expect(lenses.of("local/a", true, false, true)).toBe("chat");
    // the role ended: the pane on screen does not jump to another view
    expect(lenses.of("local/a", true, false)).toBe("chat");
  });

  it("does not turn a pane this page already shows in Terminal", () => {
    const lenses = new PaneLenses("terminal");
    expect(lenses.of("local/a", true, false)).toBe("terminal");
    expect(lenses.of("local/a", true, false, true)).toBe("terminal");
    expect(lenses.peek("local/a", true, false, true)).toBe("terminal");
  });
});

it("tells the agent what a Collie does before the person's own words, and to ask before what cannot be taken back", () => {
  const told = (words: string, agent = "codex") => collieMessage(words, agent, ((text: string) => text) as Translate);
  expect(told("")).toMatch(/^You are the Collie of this project\..*Ask me before you delete anything that loses work, deploy or spend money\.$/);
  expect(told("  Fix the login \n")).toEndWith("spend money.\n\nFix the login");
  // only an agent whose question cards work is told of them
  expect(told("Fix the login", "claude")).toMatch(/spend money\. When you ask me, use an Ovis question card, .*\n\nFix the login$/);
  for (const agent of ["codex", "agy", "pi"]) expect(told("Fix the login", agent)).not.toContain("card");
});

it("leaves room for what goes before the longest words, whichever agent is picked after they were typed", () => {
  const plain = ((text: string) => text) as Translate;
  const words = "x".repeat(MAX_FIRST_MESSAGE_CHARS - collieLead(plain));
  expect(Math.max(...TASK_AGENTS.map((agent) => collieMessage(words, agent, plain).length))).toBe(MAX_FIRST_MESSAGE_CHARS);
});

it("says which agents ask without cards: Codex cannot, and the others are not tested", () => {
  const note = (agent: string) => cardsNote(agent, agent, (text) => text);
  expect(["", "claude"].map(note)).toEqual(["", ""]);
  expect(note("codex")).toStartWith("Question cards do not work with");
  for (const agent of ["agy", "pi"]) expect(note(agent)).toStartWith("Nobody has tested question cards with");
});
