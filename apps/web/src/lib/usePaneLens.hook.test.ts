import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as api from "./api.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { usePaneLens, usePaneLensState } from "./usePaneLens.ts";
import type { PaneView } from "./actions.ts";
import type { NotificationTarget } from "./notificationTarget.ts";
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
