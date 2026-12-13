import { expect, it } from "bun:test";
import { act } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { openPage, reactProps } from "../lib/page.fixture.ts";
import { paneContentKey, paneContentPresented } from "../lib/panePresentation.ts";
import { RosterContext } from "../lib/rosterStore.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { machineWithPaneStatus } from "../lib/snapshot.ts";
import { useRosterState } from "../lib/useMachineRoster.ts";
import { useSelectedPane } from "../lib/useSelection.ts";
import { AgentSidebar } from "./AgentSidebar.tsx";
import { TabStrip } from "./TabStrip.tsx";

function roster(count: number): Machine {
  const panes = Array.from({ length: count }, (_, i): HerdrPane => ({
    workspace_id: "w", pane_id: `p${i}`, tab_id: `t${i}`, terminal_id: `term${i}`,
    revision: 1, focused: i === 0, agent: "codex", agent_status: "idle", title: `Row ${i}`,
  }));
  return { id: "local", name: "This PC", kind: "local", state: "connected", enabled: true, error: null, snapshot: {
    protocol: 22, version: "test", layouts: [], agents: [], panes,
    workspaces: [{ workspace_id: "w", number: 1, label: "Test", active_tab_id: "t0", tab_count: count, pane_count: count, focused: true, agent_status: "idle" }],
    tabs: panes.map((pane, i) => ({ tab_id: pane.tab_id, workspace_id: "w", label: "", number: i + 1, pane_count: 1, focused: pane.focused, agent_status: "idle" })),
  } };
}

it("matches only the selected pane's new finish to its recovered terminal screen", async () => {
  const page = openPage();
  let update!: ReturnType<typeof useRosterState>["setMachines"];
  let key: string | undefined;
  let renders = 0;
  function Selection() {
    const { machines, store, setMachines } = useRosterState();
    update = setMachines;
    const machine = machines[0];
    const { selectedPane } = useSelectedPane({ store, selectedMachineId: "local", snapshot: machine?.snapshot ?? null, selectedPaneId: "p0" });
    key = paneContentKey(machine, selectedPane, "terminal");
    renders++;
    return <div />;
  }
  try {
    const initial = roster(2);
    await page.render(<Selection />);
    await act(async () => update([initial]));
    const screen = page.one("div");
    screen.setAttribute("data-pane-content", key!);
    expect(paneContentPresented(key)).toBe(true);

    renders = 0;
    const other = machineWithPaneStatus(initial, { type: "pane-status", pane_id: "p1", agent_status: "done", finish_id: 100 });
    await act(async () => update([other]));
    const working = machineWithPaneStatus(other, { type: "pane-status", pane_id: "p0", agent_status: "working" });
    await act(async () => update([working]));
    expect(renders).toBe(0);

    const done = machineWithPaneStatus(working, { type: "pane-status", pane_id: "p0", agent_status: "done", finish_id: 101 });
    await act(async () => update([done]));
    expect(paneContentPresented(key)).toBe(false);
    screen.setAttribute("data-pane-content", paneContentKey(done, done.snapshot!.panes[0]!, "terminal")!);
    expect(paneContentPresented(key)).toBe(true);
  } finally {
    await page.close();
  }
});

it("commits only the changed address in a 22-tab roster and still follows structural changes", async () => {
  const page = openPage();
  Object.assign(page.window, { requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
  let update!: ReturnType<typeof useRosterState>["setMachines"];
  let renders = 0;
  function Tree() {
    renders++;
    const { machines, store, setMachines } = useRosterState();
    update = setMachines;
    const snapshot = machines[0]?.snapshot;
    if (!snapshot) return null;
    return <RosterContext.Provider value={store}>
      <TabStrip snapshot={snapshot} workspace={snapshot.workspaces[0]!} selectedPane={snapshot.panes[0]!}
        onSelectPane={() => {}} onNewTab={() => {}} onNewTerminal={async () => {}} />
      <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId="p0" stateWord={(machine) => machine.state} onSelect={() => {}} />
    </RosterContext.Provider>;
  }
  try {
    await page.render(<SettingsProvider><Tree /></SettingsProvider>);
    await act(async () => update([roster(22)]));
    const buttons = (selector: string) => [...page.container.querySelectorAll(selector)];
    const committed = (selector: string) => {
      const before = new Map(buttons(selector).map((button) => [button, reactProps(button)]));
      expect(before.size).toBe(22);
      return () => buttons(selector).filter((el) => reactProps(el) !== before.get(el)).length;
    };
    const tab = page.one('[data-tab-id="t7"]');
    const row = page.one('[data-pane="p7"]');
    const tabs = committed('[role="tab"]');
    const agents = committed(".agent-select");
    renders = 0;
    await act(async () => update((list) => list.map((m) => machineWithPaneStatus(m, { type: "pane-status", pane_id: "p7", agent_status: "working" }))));
    expect(tab.querySelector('[data-status="working"]')).not.toBeNull();
    expect(row.querySelector('[data-status="working"]')).not.toBeNull();
    expect({ tree: renders, tabs: tabs(), agents: agents() }).toEqual({ tree: 0, tabs: 1, agents: 1 });

    const next = roster(22);
    next.snapshot!.panes[7]!.agent_status = "working";
    next.snapshot!.panes[7]!.title = "Review build";
    const titles = committed('[role="tab"]');
    await act(async () => update([next]));
    expect(tab.title).toContain("Review build");
    expect(row.textContent).toContain("Review build");
    expect(titles()).toBe(1);
    expect(renders).toBe(0);

    await act(async () => update((list) => list.map((m) => machineWithPaneStatus(m, { type: "pane-status", pane_id: "p9", agent_status: "blocked" }))));
    expect(tab.title).toContain("Review build");
    expect(row.querySelector('[data-status="working"]')).not.toBeNull();
    expect(page.one('[data-tab-id="t9"] [data-status="blocked"]')).toBeDefined();
    expect(renders).toBe(0);
    await act(async () => update([roster(7)]));
    expect(buttons('[role="tab"]')).toHaveLength(7);
    expect(row.isConnected).toBe(false);
  } finally { await page.close(); }
});

it("keeps matching pane IDs on different machines separate through a move and ID reuse", async () => {
  const page = openPage();
  let update!: ReturnType<typeof useRosterState>["setMachines"];
  function Tree() {
    const { machines, store, setMachines } = useRosterState();
    update = setMachines;
    return <RosterContext.Provider value={store}>
      <AgentSidebar machines={machines} selectedMachineId="local" selectedPaneId="p0" stateWord={(machine) => machine.state} onSelect={() => {}} />
    </RosterContext.Provider>;
  }
  const peer = { ...roster(2), id: "peer", name: "Other PC" };
  try {
    await page.render(<SettingsProvider><Tree /></SettingsProvider>);
    await act(async () => update([roster(2), peer]));
    const local = page.one('[data-machine="local"][data-pane="p1"] .agent-select');
    const before = reactProps(local);
    await act(async () => update((list) => list.map((m) => m.id === "peer"
      ? machineWithPaneStatus(m, { type: "pane-status", pane_id: "p1", agent_status: "working" }) : m)));
    expect(page.one('[data-machine="peer"][data-pane="p1"] [data-status="working"]')).toBeDefined();
    expect(reactProps(local) === before).toBe(true);
    await act(async () => update((list) => {
      const next = structuredClone(list);
      const pane = next[1]!.snapshot!.panes[1]!;
      expect(pane.agent_status).toBe("working");
      pane.pane_id = "moved";
      return next;
    }));
    expect(page.one('[data-pane="moved"] [data-status="working"]')).toBeDefined();
    const next = structuredClone(peer);
    next.snapshot!.panes[1]!.terminal_id = "replacement";
    await act(async () => update([roster(2), next]));
    expect(page.one('[data-machine="peer"][data-pane="p1"]').querySelector('[data-status="working"]')).toBeNull();
  } finally { await page.close(); }
});
