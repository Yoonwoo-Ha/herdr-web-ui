import { describe, expect, it } from "bun:test";
import type { HerdrWorkspace } from "../../shared/protocol.ts";
import { agentTabMenuItems, agentTabMoveItems } from "./agentTabMenu.ts";

const t = (key: string, vars: Record<string, string | number> = {}) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name]));
const run = () => {};
const build = (overrides: Partial<Parameters<typeof agentTabMenuItems>[0]> = {}) =>
  agentTabMenuItems({ move: run, newTab: run, rename: run, close: run, panes: 1, watching: false, divided: false, t, ...overrides });
const shape = (items: ReturnType<typeof build>) => items.map((item) => [item.id, item.label, item.disabled === true, item.divider === true]);

describe("agentTabMenuItems (#4250)", () => {
  it("lists a one-pane tab's items in the tab row's order", () => {
    expect(shape(build())).toEqual([
      ["move-workspace", "Move to workspace…", false, false],
      ["new-agent-tab", "New tab with agent…", false, false],
      ["rename-tab", "Rename tab", false, false],
      ["close-tab", "Close tab", false, false],
    ]);
  });

  it("says how many panes a split tab's Close takes, and offers no Move where its caller has none", () => {
    expect(shape(build({ move: null, panes: 3 }))).toEqual([
      ["new-agent-tab", "New tab with agent…", false, false],
      ["rename-tab", "Rename tab", false, false],
      ["close-tab", "Close tab (3 panes)", false, false],
    ]);
  });

  it("shows a watching device the items disabled, with no Close", () => {
    expect(shape(build({ watching: true }))).toEqual([
      ["move-workspace", "Move to workspace…", true, false],
      ["new-agent-tab", "New tab with agent…", true, false],
      ["rename-tab", "Rename tab", true, false],
    ]);
  });

  it("leaves Close out of a tab holding a locked agent, and Rename out where the layout does not rename", () => {
    expect(build({ close: null, rename: null }).map((item) => item.id)).toEqual(["move-workspace", "new-agent-tab"]);
  });

  it("sets the tab's items apart from the agent's own with a divider on the first", () => {
    expect(build({ move: null, divided: true }).map((item) => item.divider === true)).toEqual([true, false, false]);
  });

  it("lists the workspaces of the second level, each moving the tab there", () => {
    const moved: string[] = [];
    const workspaces = [{ workspace_id: "w2", label: "web" }, { workspace_id: "w3", label: "docs" }] as HerdrWorkspace[];
    const items = agentTabMoveItems(workspaces, (id) => moved.push(id));
    expect(items.map((item) => [item.id, item.label])).toEqual([["workspace:w2", "web"], ["workspace:w3", "docs"]]);
    items[1]!.run();
    expect(moved).toEqual(["w3"]);
  });
});
