import { afterEach, expect, it } from "bun:test";
import type { SessionSnapshot } from "../../../packages/protocol/runtime-api.ts";
import { leaveOut, withoutLeftOut } from "./left-out.ts";

afterEach(() => leaveOut(null));

it("leaves out a workspace with all that is in it, and the focus that is there, and hands on the very same without one", () => {
  const workspaces = [{ workspace_id: "a", label: "Shop" }, { workspace_id: "b", label: "Collie" }], of = (id: string): object[] => workspaces.map(({ workspace_id }) => ({ workspace_id, [id]: `${workspace_id}1` }));
  const snapshot = { workspaces, tabs: of("tab_id"), layouts: of("tab_id"), agents: of("pane_id"), panes: [{ workspace_id: "a", pane_id: "a1" }, { workspace_id: "b", pane_id: "b1" }], focused_workspace_id: "b", focused_tab_id: "b1", focused_pane_id: "b1" } as unknown as SessionSnapshot;
  expect(withoutLeftOut(snapshot)).toBe(snapshot);
  leaveOut((name, panes) => name === "Collie" && panes.join() === "b1");
  const { focused_workspace_id, focused_tab_id, focused_pane_id, ...left } = withoutLeftOut(snapshot);
  expect([focused_workspace_id, focused_tab_id, focused_pane_id]).toEqual([null, null, null]);
  expect(Object.entries(left).map(([what, all]) => [what, (all as unknown as { workspace_id: string }[]).map((one) => one.workspace_id)])).toEqual(["workspaces", "tabs", "layouts", "agents", "panes"].map((what) => [what, ["a"]]));
  leaveOut(() => false);
  expect(withoutLeftOut(snapshot)).toBe(snapshot);
});
