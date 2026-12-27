import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as api from "./api.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { usePaneLens, usePaneLensState } from "./usePaneLens.ts";
import type { PaneView } from "./actions.ts";
import type { NotificationTarget } from "../../../../next/bridge/lib/notificationTarget.ts";
import type { TerminalPeek } from "./terminalPeek.ts";
import { clearViewStorageCache, writeStoredView } from "./viewStorageCache.ts";

const noop = () => {};

describe("usePaneLens pressPane stability", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage();
  });

  afterEach(async () => {
    await page.close();
  });

  it("keeps pressPane referentially stable across renders while reading latest lenses, viewPicks, and attachOn", async () => {
    const prefetch = spyOn(api, "prefetchPaneConversation").mockImplementation(() => {});
    const seenPress: Array<(machineId: string, paneId: string) => void> = [];
    let currentSettings: Settings = { ...DEFAULT_SETTINGS, defaultView: "terminal" };
    let currentAttach = true;
    let setPicksRef!: (next: ReadonlyMap<string, PaneView>) => void;
    let selectedPaneId: string | null = "w1:p1";

    function Probe({ tick }: { tick: number }) {
      void tick;
      const { lens, setLens, viewPicks, setViewPicks } = usePaneLensState();
      setPicksRef = setViewPicks;
      const attachOn = (_machineId: string) => currentAttach;
      const { pressPane } = usePaneLens({
        settings: currentSettings,
        selectedPaneId,
        selectedMachineId: "local",
        selectedPane: { pane_id: "w1:p1", terminal_id: "t1", workspace_id: "w1", tab_id: "w1:t1", focused: true, revision: 1, agent: "claude" } as HerdrPane,
        selectedAgent: "claude",
        terminalAttach: currentAttach,
        attachOn,
        collieAt: () => false,
        notificationViewTarget: null as NotificationTarget | null,
        setNotificationViewTarget: noop,
        lens,
        setLens,
        viewPicks,
        terminalPeek: null as TerminalPeek | null,
        setTerminalPeek: noop,
      });
      seenPress.push(pressPane);
      return null;
    }

    try {
      await page.render(createElement(Probe, { tick: 1 }));
      const first = seenPress[0]!;

      // Default view is terminal and terminal attach is available -> pressing does not prefetch chat.
      first("local", "w1:p2");
      expect(prefetch).toHaveBeenCalledTimes(0);

      // Changing defaultView to chat recreates lenses, but pressPane must keep its exact identity and read the new lenses.
      currentSettings = { ...DEFAULT_SETTINGS, defaultView: "chat" };
      await page.render(createElement(Probe, { tick: 2 }));
      expect(seenPress.at(-1)).toBe(first);
      first("local", "w1:p2");
      expect(prefetch).toHaveBeenCalledTimes(1);

      // Picking terminal view for w1:p2 keeps pressPane stable and suppresses prefetch for that pane.
      await act(async () => { setPicksRef(new Map([["w1:p2", "terminal"]])); });
      expect(seenPress.at(-1)).toBe(first);
      first("local", "w1:p2");
      expect(prefetch).toHaveBeenCalledTimes(1);

      // Disabling attachOn forces chat view even for a pane picked as terminal, using the updated closure.
      currentAttach = false;
      selectedPaneId = "w1:p2";
      await page.render(createElement(Probe, { tick: 3 }));
      expect(seenPress.at(-1)).toBe(first);
      first("local", "w1:p2");
      expect(prefetch).toHaveBeenCalledTimes(2);
    } finally {
      prefetch.mockRestore();
    }
  });

  it("caches ovis:view: reads in memory across pane switches while keeping per-slot lens state", async () => {
    const getItem = spyOn(paneLifetimes.paneStorage, "getItem");
    let currentView: PaneView = "terminal";
    let selectedPaneId: string | null = "w1:p1";

    function Probe({ paneId }: { paneId: string | null }) {
      const { lens, setLens, viewPicks } = usePaneLensState();
      const { view } = usePaneLens({
        settings: { ...DEFAULT_SETTINGS, defaultView: "terminal" },
        selectedPaneId: paneId,
        selectedMachineId: "local",
        selectedPane: paneId ? { pane_id: paneId, terminal_id: "t1", workspace_id: "w1", tab_id: "w1:t1", focused: true, revision: 1, agent: "claude" } as HerdrPane : null,
        selectedAgent: paneId ? "claude" : null,
        terminalAttach: true,
        attachOn: () => true,
        collieAt: () => false,
        notificationViewTarget: null,
        setNotificationViewTarget: noop,
        lens,
        setLens,
        viewPicks,
        terminalPeek: null,
        setTerminalPeek: noop,
      });
      currentView = view;
      return null;
    }

    try {
      await page.render(createElement(Probe, { paneId: selectedPaneId }));
      expect(currentView).toBe("terminal");
      expect(getItem).toHaveBeenCalledTimes(1);

      selectedPaneId = "w1:p2";
      await page.render(createElement(Probe, { paneId: selectedPaneId }));
      expect(getItem).toHaveBeenCalledTimes(2);

      // Switching back to w1:p1 hits the in-memory viewStorageCache without touching paneStorage.
      selectedPaneId = "w1:p1";
      await page.render(createElement(Probe, { paneId: selectedPaneId }));
      expect(getItem).toHaveBeenCalledTimes(2);
    } finally {
      getItem.mockRestore();
    }
  });

  it("opens a project's Collie in Chat on a device that never showed it, and keeps the view picked there after a reload", async () => {
    let shown = "";
    function Probe() {
      const { lens, setLens, viewPicks } = usePaneLensState();
      shown = usePaneLens({
        settings: { ...DEFAULT_SETTINGS, defaultView: "terminal" },
        selectedPaneId: "w1:p1",
        selectedMachineId: "local",
        selectedPane: { pane_id: "w1:p1", terminal_id: "t1", workspace_id: "w1", tab_id: "w1:t1", focused: true, revision: 1, agent: "claude" } as HerdrPane,
        selectedAgent: "claude",
        terminalAttach: true,
        attachOn: () => true,
        collieAt: (machineId, paneId) => machineId === "local" && paneId === "w1:p1",
        notificationViewTarget: null,
        setNotificationViewTarget: noop,
        lens,
        setLens,
        viewPicks,
        terminalPeek: null,
        setTerminalPeek: noop,
      }).view;
      return null;
    }
    await page.render(createElement(Probe));
    expect(shown).toBe("chat");
    // what a pick leaves on this device for the pane
    writeStoredView("local", "w1:p1", "terminal");
    clearViewStorageCache();
    await page.render(null);
    await page.render(createElement(Probe));
    expect(shown).toBe("terminal");
  });
});

describe("a chat that nobody left", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.close(); });

  const roster = (id: string, lifetime?: string) => [{ id, snapshot: { ...(lifetime === undefined ? {} : { herdr_lifetime: lifetime }), panes: [] } }] as unknown as Parameters<typeof paneLifetimes.observe>[0];

  /** One pane on a device that opens panes in the terminal; `link`: a link or an alert named the pane's chat */
  function opened(machineId: string, link: boolean) {
    let view: PaneView = "terminal", target: NotificationTarget | null = link ? { machine_id: machineId, pane_id: "w1:p1", view: "chat" } : null;
    const setTarget = (next: NotificationTarget | null | ((now: NotificationTarget | null) => NotificationTarget | null)): void => { target = typeof next === "function" ? next(target) : next; };
    function Probe({ paneId, agent, terminal }: { paneId: string; agent: "codex" | null; terminal: string | null; tick: number }) {
      const { lens, setLens, viewPicks } = usePaneLensState();
      view = usePaneLens({
        settings: { ...DEFAULT_SETTINGS, defaultView: "terminal" }, selectedPaneId: paneId, selectedMachineId: machineId,
        selectedPane: terminal === null ? null : { pane_id: paneId, terminal_id: terminal, workspace_id: "w1", tab_id: "w1:t1", focused: true, revision: 1, ...(agent ? { agent } : {}) } as HerdrPane, selectedAgent: agent,
        terminalAttach: true, attachOn: () => true, collieAt: () => false, notificationViewTarget: target, setNotificationViewTarget: setTarget,
        lens, setLens, viewPicks, terminalPeek: null, setTerminalPeek: noop,
      }).view;
      return null;
    }
    let tick = 0;
    return {
      shows: async (agent: "codex" | null, paneId = "w1:p1", terminal: string | null = `of ${paneId}`): Promise<PaneView> => { await page.render(createElement(Probe, { paneId, agent, terminal, tick: ++tick })); return view; },
      now: (): PaneView => view,
      link: (paneId: string) => { target = { machine_id: machineId, pane_id: paneId, view: "chat" }; },
      end: () => { target = null; },
    };
  }

  it("keeps the chat a link opened while its pane reads no agent, and gives the next pane its own view", async () => {
    const pane = opened("lens-link", true);
    expect(await pane.shows("codex")).toBe("chat");
    expect(await pane.shows(null)).toBe("chat");
    expect(await pane.shows("codex")).toBe("chat");
    expect(await pane.shows("codex", "w1:p2")).toBe("terminal");
  });

  it("opens the terminal for a link to a pane that had no agent, and its chat once an agent is there", async () => {
    const pane = opened("lens-shell", true);
    expect(await pane.shows(null)).toBe("terminal");
    // another pane's chat was kept a moment ago: that says nothing of this one
    pane.link("w1:p2");
    expect(await pane.shows("codex", "w1:p2")).toBe("chat");
    pane.link("w1:p1");
    expect(await pane.shows(null)).toBe("terminal");
    expect(await pane.shows("codex")).toBe("chat");
  });

  it("ends the link's chat with the link, as a click on the pane does", async () => {
    const pane = opened("lens-end", true);
    expect(await pane.shows("codex")).toBe("chat");
    pane.end();
    expect(await pane.shows("codex")).toBe("terminal");
  });

  it("opens the shell that took the pane's ID in the terminal, on a PC that names no herdr and after the pane had closed", async () => {
    for (const closed of [false, true]) {
      const pane = opened(`lens-again-${closed}`, true);
      expect(await pane.shows("codex")).toBe("chat");
      if (closed) await pane.shows(null, "w1:p1", null);
      expect(await pane.shows(null, "w1:p1", "another")).toBe("terminal");
    }
  });

  it("keeps a picked chat for the herdr it was picked under: a read that names none, whose panes may be another's, does not show it", async () => {
    const machineId = "lens-unnamed";
    await act(async () => { paneLifetimes.observe(roster(machineId, "herdr-a")); });
    writeStoredView(machineId, "w1:p1", "chat");
    const pane = opened(machineId, false);
    expect(await pane.shows("codex")).toBe("chat");
    await act(async () => { paneLifetimes.observe(roster(machineId)); });
    expect(pane.now()).toBe("terminal");
    await act(async () => { paneLifetimes.observe(roster(machineId, "herdr-a")); });
    expect(pane.now()).toBe("chat");
    await act(async () => { paneLifetimes.observe(roster(machineId, "herdr-b")); });
    expect(pane.now()).toBe("terminal");
  });
});
