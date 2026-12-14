import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { withoutTabTwins } from "../lib/paneCanvas.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BACK_QUERY } from "../lib/sheetHistory.ts";
import { useLayoutNotice } from "../lib/useLayoutNotice.ts";
import { DeviceRemovedNotice } from "./DevicePairedNotice.tsx";
import { NoticeSlot } from "./NoticeSlot.tsx";
import { PaneCanvas, type PaneActions } from "./PaneCanvas.tsx";
import { PendingKeys } from "./PendingKeys.tsx";
import { RelayPairingPrompt } from "./RelayPairingPrompt.tsx";
import { SecurityNotice } from "./SecurityNotice.tsx";
import { UnconfirmedPcNotices } from "./UnconfirmedPcNotices.tsx";

const stylesCss = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const paneCanvasCss = readFileSync(new URL("./PaneCanvas.css", import.meta.url), "utf8");
const noticeSlotCss = readFileSync(new URL("./NoticeSlot.css", import.meta.url), "utf8");
const relayPairingCss = readFileSync(new URL("./RelayPairingPrompt.css", import.meta.url), "utf8");
const updateControlsCss = readFileSync(new URL("./UpdateControls.css", import.meta.url), "utf8");
const pushHealthCss = readFileSync(new URL("./PushHealthNotice.css", import.meta.url), "utf8");
const devicePairedCss = readFileSync(new URL("./DevicePairedNotice.css", import.meta.url), "utf8");
const securityNoticeCss = readFileSync(new URL("./SecurityNotice.css", import.meta.url), "utf8");
const pendingKeysCss = readFileSync(new URL("./PendingKeys.css", import.meta.url), "utf8");
const appTsx = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });

const makePane = (id: string, label?: string): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: "t1", terminal_id: `${id}:term`, revision: 1, focused: id === "p1", agent_status: "idle", label }) as HerdrPane;

const singleSnapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" }],
  panes: [makePane("p1", "solo")],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } }],
    splits: [],
  }],
};

const splitSnapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 2, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 2, focused: true, agent_status: "idle" }],
  panes: [makePane("p1", "left"), makePane("p2", "right")],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [
      { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } },
      { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 40 } },
    ],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } }],
  }],
};

describe("header and banner diet", () => {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;

  beforeEach(() => {
    page = openPage();
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({
      matches: query === BACK_QUERY ? false : false, addEventListener() {}, removeEventListener() {},
    }) });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const [key, value] of Object.entries({
      localStorage: page.window.localStorage,
      sessionStorage: page.window.sessionStorage,
      HTMLElement: page.window.HTMLElement,
      Node: page.window.Node,
      Element: page.window.Element,
      MutationObserver: page.window.MutationObserver,
    })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  it("renders no header on a single pane even when headInMore is false", async () => {
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: singleSnapshot, pane: singleSnapshot.panes[0]!, selectedPaneId: "p1", headInMore: false, onSelect: () => {}, onChanged: () => {}, renderPane: () => null }))));
    expect(page.container.querySelectorAll(".pane-frame-head")).toHaveLength(0);
  });

  it("uses one 28px header row on split panes", async () => {
    expect(stylesCss).toContain("--pane-bar-h: 28px;");
    expect(paneCanvasCss).toMatch(/\.pane-frame-head\s*\{[^}]*height:\s*var\(--pane-bar-h\)/);

    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: splitSnapshot, pane: splitSnapshot.panes[0]!, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => {}, renderPane: () => null }))));
    expect(page.container.querySelectorAll(".pane-frame-head")).toHaveLength(2);
  });

  it("keeps actionable PC and pairing requests outside NoticeSlot and folds only passive notices in App.tsx", () => {
    const slotMatch = appTsx.match(/<NoticeSlot>([\s\S]*?)<\/NoticeSlot>/);
    expect(slotMatch).not.toBeNull();
    const insideSlot = slotMatch![1]!;
    for (const actionable of ["<RelayPairingPrompt", "<RemotePairingPrompt", "<PendingKeys", "<UnconfirmedPcNotices", "<MachineActionBanner"]) {
      expect(appTsx).toContain(actionable);
      expect(insideSlot).not.toContain(actionable);
    }
  });

  it("folds multiple active notices into one toast/status slot and lets the user cycle or expand all", async () => {
    // 0 active notices -> collapsed to data-count="0"
    await page.render(createElement(SettingsProvider, null, createElement(NoticeSlot, null, null, false)));
    expect(page.container.querySelector(".notice-slot")?.getAttribute("data-count")).toBe("0");
    expect(page.container.querySelector(".notice-slot-controls")).toBeNull();

    // 1 active notice -> visible, no pager needed
    await page.render(createElement(SettingsProvider, null, createElement(NoticeSlot, null,
      createElement("div", { className: "n1" }, "Only notice"),
    )));
    expect(page.container.querySelector(".notice-slot")?.getAttribute("data-count")).toBe("1");
    expect(page.container.querySelector(".n1")?.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.container.querySelector(".notice-slot-controls")).toBeNull();

    // 3 active notices -> only 1 shown at a time; Next cycles; Show all expands all 3
    await page.render(createElement(SettingsProvider, null, createElement(NoticeSlot, null,
      createElement("div", { className: "n1" }, "First notice"),
      createElement("div", { className: "n2" }, "Second notice"),
      createElement("div", { className: "n3" }, "Third notice"),
    )));
    expect(page.container.querySelector(".notice-slot")?.getAttribute("data-count")).toBe("3");
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("1 / 3");
    expect(page.container.querySelector(".n1")?.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.container.querySelector(".n2")?.hasAttribute("data-notice-folded")).toBe(true);
    expect(page.container.querySelector(".n3")?.hasAttribute("data-notice-folded")).toBe(true);

    await act(async () => {
      page.container.querySelector<HTMLButtonElement>('button[aria-label="Next notice"]')!.click();
    });
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 3");
    expect(page.container.querySelector(".n1")?.hasAttribute("data-notice-folded")).toBe(true);
    expect(page.container.querySelector(".n2")?.hasAttribute("data-notice-folded")).toBe(false);

    await act(async () => {
      page.container.querySelector<HTMLButtonElement>(".notice-slot-toggle")!.click();
    });
    expect(page.container.querySelector(".notice-slot")?.getAttribute("data-expanded")).toBe("true");
    expect(page.container.querySelector(".n1")?.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.container.querySelector(".n2")?.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.container.querySelector(".n3")?.hasAttribute("data-notice-folded")).toBe(false);
  });

  it("renders actionable RelayPairingPrompt, PendingKeys, and UnconfirmedPcNotices (null/absent deadlines and concurrent live PCs) directly outside NoticeSlot without folding", async () => {
    const style = page.window.document.createElement("style");
    style.textContent = `${relayPairingCss}\n${updateControlsCss}\n${devicePairedCss}\n${pendingKeysCss}\n${noticeSlotCss}`;
    page.window.document.head.appendChild(style);

    const events = ["A", "B"].map((label) => ({ type: "device-removed" as const, device_id: `dev-${label}`, label, event_id: label, removed_at: new Date().toISOString() }));
    const pairing = { id: "incoming", digits: "123456", label: "Tablet", left_ms: 30_000, expires_at: new Date(Date.now() + 30_000).toISOString() };
    const now = Date.now();
    const row = (ch: string, deltaMs: number, asking?: string | null) => ({
      server_id: ch.repeat(32),
      listing_id: ch.repeat(32),
      label: `PC ${ch}`,
      unconfirmed: true,
      added_at: new Date(now + deltaMs - 600_000).toISOString(),
      ...(asking === undefined ? { asking_until: new Date(now + deltaMs).toISOString() } : asking === null ? { asking_until: null } : {}),
    });
    // Covers: expired + live, two concurrent live PCs (245s & 30s), null asking_until, and omitted asking_until.
    const pcs = [
      row("a", 245_000),
      row("b", 30_000),
      row("c", 30_000, null),
      { server_id: "d".repeat(32), listing_id: "d".repeat(32), label: "PC d", unconfirmed: true, added_at: new Date(now + 30_000 - 600_000).toISOString() },
    ];
    for (const width of [390, 1280]) {
      const loaded = Promise.withResolvers<void>();
      const service = {
        session: async () => ({ account: "fixture", provider: "github" as const }),
        forSignIn: () => ({
          ownSignIn: async () => true,
          listUnconfirmedPcs: async () => { loaded.resolve(); return pcs; },
        }),
      };
      page.window.happyDOM.setViewport({ width, height: width === 390 ? 610 : 800 });
      await page.render(createElement(SettingsProvider, null, createElement("div", { className: "pane-column" },
        createElement(RelayPairingPrompt, { pairings: [pairing] }),
        createElement(PendingKeys, {
          pending: [{ id: "k1", label: "Phone", fingerprint: "ABC", via: "relay" as const, redeemed_at: new Date().toISOString(), slots: { used: 1, of: 5 } }],
          onDecline: () => {},
        }),
        createElement(UnconfirmedPcNotices, { service: service as never, enabled: true, now: () => now }),
        createElement(NoticeSlot, null,
          createElement(DeviceRemovedNotice, { events, onDismiss: () => {} }),
        ),
      )));
      await act(async () => { await loaded.promise; });

      // All actionable requests sit outside NoticeSlot and remain simultaneously visible with live action buttons.
      const layer = page.container.querySelector<HTMLElement>(".relay-pairing-layer")!;
      expect(layer.closest(".notice-slot") === null).toBe(true);
      expect(layer.hasAttribute("data-notice-folded")).toBe(false);
      expect(page.window.getComputedStyle(layer as never).display).not.toBe("none");
      expect(page.window.getComputedStyle(layer as never).position).toBe("static");

      const pk = page.container.querySelector<HTMLElement>(".pending-keys")!;
      expect(pk.closest(".notice-slot") === null).toBe(true);
      expect(pk.hasAttribute("data-notice-folded")).toBe(false);
      expect(page.window.getComputedStyle(pk as never).display).not.toBe("none");

      const pcCards = [...page.container.querySelectorAll<HTMLElement>("[data-unconfirmed-pc]")];
      expect(pcCards).toHaveLength(4);
      for (const card of pcCards) {
        expect(card.closest(".notice-slot") === null).toBe(true);
        expect(card.hasAttribute("data-notice-folded")).toBe(false);
        expect(page.window.getComputedStyle(card as never).display).not.toBe("none");
        const addButton = [...card.querySelectorAll("button")].find((button) => button.textContent === "Add");
        expect(addButton !== undefined).toBe(true);
      }

      // Passive notices fold cleanly inside NoticeSlot (only the 2 DeviceRemovedNotice items).
      expect(page.container.querySelector(".notice-slot")?.getAttribute("data-count")).toBe("2");
      expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("1 / 2");

      await page.render(null);
    }
  });

  it("promotes a newly arrived layout alert and never auto-expires it while folded", async () => {
    const style = page.window.document.createElement("style");
    style.textContent = noticeSlotCss;
    page.window.document.head.appendChild(style);

    const pendingTimers: Array<() => void> = [];
    const origSetTimeout = page.window.setTimeout.bind(page.window);
    Object.defineProperty(page.window, "setTimeout", {
      configurable: true,
      value: (fn: () => void, ms?: number, ...args: unknown[]) => {
        if (ms === 6000) {
          pendingTimers.push(fn);
          return pendingTimers.length + 10_000;
        }
        return origSetTimeout(fn, ms, ...args);
      },
    });

    let notify: (msg: string | null) => void = () => {};
    function Harness() {
      const { layoutNotice, setLayoutNotice } = useLayoutNotice();
      notify = setLayoutNotice;
      return createElement(NoticeSlot, null,
        createElement("div", { className: "update-notice" }, "Update ready"),
        layoutNotice && createElement("p", { className: "pane-notice", role: "alert" }, layoutNotice),
      );
    }

    await page.render(createElement(SettingsProvider, null, createElement(Harness)));
    await act(async () => { notify("Move failed: different tabs"); });

    const alert = page.container.querySelector<HTMLElement>(".pane-notice")!;
    expect(alert).not.toBeNull();
    expect(alert.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.window.getComputedStyle(alert as never).display).not.toBe("none");
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 2");

    // Fold the alert by stepping back to PendingKeys; firing the 6s timer while folded must not clear it.
    await act(async () => {
      page.container.querySelector<HTMLButtonElement>('button[aria-label="Previous notice"]')!.click();
    });
    expect(alert.getAttribute("data-notice-folded")).toBe("true");
    expect(pendingTimers.length).toBeGreaterThan(0);
    await act(async () => { pendingTimers.shift()!(); });
    expect(page.container.querySelector(".pane-notice")).not.toBeNull();

    // Once unfolded again, the rescheduled 6s timer clears it cleanly.
    await act(async () => {
      page.container.querySelector<HTMLButtonElement>('button[aria-label="Next notice"]')!.click();
    });
    expect(page.container.querySelector(".pane-notice")?.hasAttribute("data-notice-folded")).toBe(false);
    expect(pendingTimers.length).toBeGreaterThan(0);
    await act(async () => { pendingTimers.shift()!(); });
    expect(page.container.querySelector(".pane-notice")).toBeNull();
  });

  it("keeps New terminal and New tab with agent in More on a cramped 390x610 phone with one tab and one pane", async () => {
    page.window.happyDOM.setViewport({ width: 390, height: 610 });
    Object.defineProperty(page.window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("max-height: 640px") || query.includes("max-width: 768px"),
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const actionsRef: { current: PaneActions | null } = { current: null };
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, {
        snapshot: singleSnapshot,
        pane: singleSnapshot.panes[0]!,
        selectedPaneId: "p1",
        actionsRef,
        tabsInHeader: false,
        headInMore: true,
        onNewTab: () => {},
        onNewTerminal: async () => {},
        onSelect: () => {},
        onChanged: () => {},
        renderPane: () => null,
      }))));
    const items = actionsRef.current!(singleSnapshot.panes[0]!, { includeTabRow: true });
    const ids = withoutTabTwins(items, items, true).map((item) => item.id);
    expect(ids).toContain("new-terminal");
    expect(ids).toContain("new-agent-tab");
  });

  it("hides a folded failed PushHealthNotice on phone widths despite PushHealthNotice.css display:grid", async () => {
    page.window.happyDOM.setViewport({ width: 390, height: 610 });
    const style = page.window.document.createElement("style");
    style.textContent = `${updateControlsCss}\n${pushHealthCss}\n${noticeSlotCss}`;
    page.window.document.head.appendChild(style);

    await page.render(createElement(SettingsProvider, null, createElement(NoticeSlot, null,
      createElement("div", { className: "update-notice" }, "notice"),
      createElement("div", { className: "update-notice is-line is-alerts is-failure" }, "failed"),
    )));
    const failed = page.container.querySelector<HTMLElement>(".is-failure")!;
    expect(failed.getAttribute("data-notice-folded")).toBe("true");
    expect(page.window.getComputedStyle(failed as never).display).toBe("none");
  });

  it("promotes passive alerts arriving on an existing folded node (security downgrade and new layout alert)", async () => {
    const style = page.window.document.createElement("style");
    style.textContent = `${updateControlsCss}\n${devicePairedCss}\n${securityNoticeCss}\n${noticeSlotCss}`;
    page.window.document.head.appendChild(style);

    const events = ["A", "B"].map((label) => ({ type: "device-removed" as const, device_id: `dev-${label}`, label, event_id: label, removed_at: new Date().toISOString() }));
    const devices = createElement(DeviceRemovedNotice, { events, onDismiss: () => {} });

    // 1. SecurityNotice: quiet fallback -> user pages away -> downgrade warning on same DOM node promotes
    const selectRow = (row: { id: string; bridge_fallback?: true; security_notice?: "pc_suite_off"; security_carrier?: string }) =>
      page.render(createElement(SettingsProvider, null, createElement(NoticeSlot, null,
        createElement(SecurityNotice, { machineId: row.id, pc: row.id, row }),
        devices,
      )));

    await selectRow({ id: "Desk", bridge_fallback: true });
    await act(async () => {
      page.container.querySelector<HTMLButtonElement>('button[aria-label="Next notice"]')!.click();
    });
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 3");
    await selectRow({ id: "Lab", security_notice: "pc_suite_off", security_carrier: "b" });
    const sec = page.container.querySelector<HTMLElement>("[data-security-notice]")!;
    expect(sec.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.window.getComputedStyle(sec as never).display).not.toBe("none");
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("1 / 3");

    await page.render(null);

    // 2. Layout alert: folded first error -> replaced by a different error on same DOM node promotes
    let notify: (msg: string | null) => void = () => {};
    function AlertHarness() {
      const { layoutNotice, setLayoutNotice } = useLayoutNotice();
      notify = setLayoutNotice;
      return createElement(NoticeSlot, null,
        createElement("div", { className: "update-notice" }, "Update ready"),
        layoutNotice && createElement("p", { role: "alert", className: "pane-notice" }, layoutNotice),
      );
    }
    await page.render(createElement(SettingsProvider, null, createElement(AlertHarness)));
    await act(async () => { notify("Move failed: first"); });
    await act(async () => {
      page.container.querySelector<HTMLButtonElement>('button[aria-label="Previous notice"]')!.click();
    });
    expect(page.container.querySelector(".pane-notice")?.getAttribute("data-notice-folded")).toBe("true");
    await act(async () => { notify("Pane swap was refused: second"); });
    const alert = page.container.querySelector<HTMLElement>(".pane-notice")!;
    expect(alert.hasAttribute("data-notice-folded")).toBe(false);
    expect(page.window.getComputedStyle(alert as never).display).not.toBe("none");
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 2");
  });

  it("does not undo manual paging when countdown digits tick beside an adjacent button with no whitespace", async () => {
    const draw = (minutes: number) =>
      page.render(createElement(SettingsProvider, null, createElement(NoticeSlot, null,
        createElement("div", { className: "update-notice is-failure", role: "alert" },
          createElement("span", null, `Expires in ${minutes} min`),
          createElement("button", { type: "button" }, "Retry"),
        ),
        createElement("div", { className: "update-notice" }, "Second passive notice"),
      )));

    await draw(3);
    await act(async () => {
      page.container.querySelector<HTMLButtonElement>('button[aria-label="Next notice"]')!.click();
    });
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 2");

    // Adjacent spans/buttons concatenate to "Expires in 2 minRetry" in textContent; ticking must not hijack 2 / 2.
    await draw(2);
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 2");
    await draw(1);
    expect(page.container.querySelector(".notice-slot-counter")?.textContent).toBe("2 / 2");
  });
});
