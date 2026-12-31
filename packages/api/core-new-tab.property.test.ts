import { expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { fc } from "../protocol/property.test-helpers.ts";
import { arrange } from "./core.ts";
import { changeCore, type Seen } from "./core-change.ts";
import { appLayout, ownLayout, tabId } from "./core-layout.ts";
import type { Change } from "../wire/v1.ts";

/** The app placed a terminal in a workspace other than the one in its old labels. */
function desk(workspace: string, schema = 1) {
  const root = tmpdir(), calls: string[] = [];
  const terminal = (address: string, labels: Record<string, string>) => ({ address, state: "live", cwd: root, labels, records: {} });
  const terminals = [terminal("a", { "herdr.space": "old", "herdr.tab": "old-tab" }), terminal("b", {})];
  const tab = (id: string) => ({ id, name: id, root: { type: "block", content: { terminal: id } } });
  const layout = appLayout({ spaces: [{ id: workspace, name: "Shop", tabs: [tab("b"), tab("a")] }] }, () => true);
  const document = { version: 3, value: { schema, workspaces: [] } };
  const look = (): Seen => ({ ...arrange(terminals, layout, ownLayout(document.value)), terminals, byApp: true, document });
  const change = (wanted: Change) => changeCore(async (method, params) => {
    calls.push(method);
    if (method !== "terminal.run") throw new Error(method);
    const address = `new-${calls.length}`;
    terminals.push(terminal(address, (params as { labels: Record<string, string> }).labels));
    return { address };
  }, async () => look(), async () => ({}), wanted);
  return { change, look, terminals, calls };
}

it("adds tabs by label to the requested Herdr app workspace without rearranging it or writing either document (#8502)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("shop", "work:here", "가게"), fc.integer({ min: 1, max: 5 }), async (workspace, count) => {
    const { look, change, calls, terminals } = desk(workspace);
    const before = look().tabs;
    for (let i = 1; i <= count; i++) {
      const name = `Logs ${i}`;
      expect(await change({ do: "new_tab", workspace, name })).toBe(`new-${i}`);
      const labels = terminals.at(-1)!.labels;
      expect(labels).toMatchObject({ "herdr.space": workspace, "ovis.workspace": "Shop", "ovis.tab": name });
      const shown = look(), added = shown.tabs.at(-1)!;
      expect(added).toMatchObject({ id: tabId(workspace, labels["herdr.tab"]!), name, shape: { pane: `new-${i}` }, fixed: true });
      expect(shown.tabs.slice(0, before.length)).toEqual(before);
      expect(shown.workspaces).toHaveLength(1);
      expect(shown.workspaces[0]!.tabs).toHaveLength(before.length + i);
    }
    expect(calls).toEqual(Array(count).fill("terminal.run"));
  }), { numRuns: 18, examples: [["shop", 2]] });
});

it("starts nothing for missing workspaces, unsupported layouts or a split in an app tab (#8502)", async () => {
  const app = desk("shop"), newer = desk("shop", 2);
  await expect(app.change({ do: "new_tab", workspace: "old" })).rejects.toThrow("There is no workspace");
  await expect(app.change({ do: "split", pane: "a", to: "right" })).rejects.toThrow("The Herdr app arranges");
  await expect(newer.change({ do: "new_tab", workspace: "shop" })).rejects.toThrow("A newer Ovis arranges");
  expect([...app.calls, ...newer.calls]).toEqual([]);
});
