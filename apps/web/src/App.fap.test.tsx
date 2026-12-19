import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { App } from "./App.tsx";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { fapSocketPath } from "./lib/fap/link.ts";
import { canShowFapPane, useFapSurface } from "./lib/useFapSurface.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { holdIntervals, openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

const baseSnapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [
    { workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
    { workspace_id: "w2", label: "Beta", active_tab_id: "t2", number: 2, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null },
  ],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "Alpha tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w2", label: "Beta tab", number: 1, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", cwd: "/work/alpha", restore_error: "No test terminal" },
    { pane_id: "p2", workspace_id: "w2", tab_id: "t2", terminal_id: "term2", revision: 1, focused: false, agent_status: "idle", cwd: "/work/beta", restore_error: "No test terminal" },
  ],
};

interface FakeFapWire {
  readonly sent: Record<string, unknown>[];
  readonly waiters: Array<(frame: Record<string, unknown>) => void>;
  answer(frame: object): void;
  next(): Promise<Record<string, unknown>>;
}

function waitForDom<T>(
  win: Page["window"],
  check: () => T | null | undefined,
  label: string,
  timeoutMs = 5_000,
): Promise<T> {
  const initial = check();
  if (initial !== null && initial !== undefined) return Promise.resolve(initial);
  return new Promise<T>((resolve, reject) => {
    const observer = new win.MutationObserver(() => {
      const found = check();
      if (found !== null && found !== undefined) {
        clearTimeout(timer);
        observer.disconnect();
        resolve(found);
      }
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out waiting for ${label}`));
    }, timeoutMs);
    observer.observe(win.document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    const after = check();
    if (after !== null && after !== undefined) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(after);
    }
  });
}

const HELLO_FULL = {
  link: 1,
  wire: 1,
  ops: [
    "thread_list",
    "thread_create",
    "thread_send",
    "thread_interrupt",
    "thread_set_model",
    "thread_set_reasoning",
    "harnesses",
    "models",
    "request_answer",
    "entity_cancel",
  ],
  access: "operate",
  preset_ceiling: "auto",
  vocabularies: [1, 2],
};

describe("App FAP surface integration", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage("http://localhost:4884/");
    holdIntervals(page.window);
  });

  afterEach(async () => {
    await page.close();
  });

  async function mountApp(
    url: string,
    check: (ctx: {
      readonly fapSockets: FakeFapWire[];
      readonly nextFapSocket: (timeoutMs?: number) => Promise<FakeFapWire>;
    }) => Promise<void>,
    options?: {
      readonly extraMachines?: readonly Record<string, unknown>[];
      readonly initialMachineId?: string;
      readonly initialPaneId?: string;
      readonly dock?: boolean;
    },
  ): Promise<void> {
    await page.close();
    page = openPage(url);
    holdIntervals(page.window);

    const undo: Array<() => void> = [];
    const install = (key: string, value: unknown): void => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      undo.push(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    };

    const fapSockets: FakeFapWire[] = [];
    const socketWaiters: Array<(wire: FakeFapWire) => void> = [];
    let nextSocketIndex = 0;
    const nextFapSocket = (timeoutMs = 5_000): Promise<FakeFapWire> => {
      if (nextSocketIndex < fapSockets.length) {
        return Promise.resolve(fapSockets[nextSocketIndex++]!);
      }
      return new Promise<FakeFapWire>((resolve, reject) => {
        const onSocket = (wire: FakeFapWire) => {
          clearTimeout(timer);
          resolve(wire);
        };
        const timer = setTimeout(() => {
          const idx = socketWaiters.indexOf(onSocket);
          if (idx >= 0) socketWaiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for agent socket #${nextSocketIndex}`));
        }, timeoutMs);
        socketWaiters.push(onSocket);
      });
    };

    const agentSocketPath = fapSocketPath();

    class MixedWebSocket extends DeviceNoticeWire {
      readonly CONNECTING = 0 as const;
      readonly OPEN = 1 as const;
      readonly CLOSING = 2 as const;
      readonly CLOSED = 3 as const;
      bufferedAmount = 0;
      binaryType: BinaryType = "blob";
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onclose: ((event: CloseEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;

      readonly #isAgentSocket: boolean;
      readonly #wire?: FakeFapWire;

      constructor(targetUrl: string) {
        super(targetUrl);
        this.#isAgentSocket = targetUrl.includes(agentSocketPath);
        if (this.#isAgentSocket) {
          const sent: Record<string, unknown>[] = [];
          const waiters: Array<(frame: Record<string, unknown>) => void> = [];
          const wire: FakeFapWire = {
            sent,
            waiters,
            answer: (frame: object) => {
              const event = new MessageEvent("message", { data: JSON.stringify(frame) });
              this.onmessage?.(event);
              this.dispatchEvent(event);
            },
            next: () =>
              sent.length > 0
                ? Promise.resolve(sent.shift()!)
                : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve)),
          };
          this.#wire = wire;
          fapSockets.push(wire);
          const waiter = socketWaiters.shift();
          if (waiter) {
            nextSocketIndex += 1;
            waiter(wire);
          }
          queueMicrotask(() => {
            if (this.readyState === 0) {
              this.readyState = 1;
              const event = new Event("open");
              this.onopen?.(event);
              this.dispatchEvent(event);
            }
          });
        }
      }

      override close(): void {
        this.readyState = 3;
        const event = new CloseEvent("close", { code: 1000 });
        this.onclose?.(event);
        this.dispatchEvent(event);
      }

      override send(data: string): void {
        if (!this.#isAgentSocket || this.#wire === undefined) {
          super.send(data);
          return;
        }
        const frame = JSON.parse(data) as Record<string, unknown>;
        const waiter = this.#wire.waiters.shift();
        if (waiter) waiter(frame);
        else this.#wire.sent.push(frame);
      }
    }

    try {
      const { window } = page;
      const matchesQuery = (query: string): boolean => query === "(min-width: 769px)" || query === "(hover: hover) and (pointer: fine)" || (options?.dock === true && query === "(min-width: 980px)");
      const matchMedia = (query: string) => Object.assign(new EventTarget(), { matches: matchesQuery(query), media: query });
      Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
      window.happyDOM.setViewport({ width: 1440, height: 900 });
      Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
      Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
      install("localStorage", window.localStorage);
      install("sessionStorage", window.sessionStorage);
      install("location", window.location);
      install("history", window.history);
      Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
      install("matchMedia", matchMedia);
      install("HTMLElement", window.HTMLElement);
      install("HTMLInputElement", window.HTMLInputElement);
      install("HTMLTextAreaElement", window.HTMLTextAreaElement);
      install("Element", window.Element);
      install("Node", window.Node);
      install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
      install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
      install("MutationObserver", class { observe() {} disconnect() {} });
      install("ResizeObserver", class { observe() {} disconnect() {} });
      install("WebSocket", MixedWebSocket);
      install("EventSource", class extends EventTarget { close() {} });
      install("__HERDR_TEST_HOOKS__", false);

      const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
      undo.push(() => terminal.mockRestore());
      const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
      undo.push(() => account.mockRestore());
      const fetch = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async (input: RequestInfo | URL) => {
            const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            const { pathname } = new URL(rawUrl, window.location.href);
            if (pathname === "/api/health") {
              return Response.json({
                auth: { required: false, authenticated: true, role: "drive" },
                herdr: { version: "0.9.5", protocol: 22 },
                web_ui: { boot_id: "boot-fap-test", revision: "test" },
              });
            }
            if (pathname === "/api/machines") {
              return Response.json({
                machines: [
                  {
                    id: "local",
                    name: "Test PC",
                    kind: "local",
                    enabled: true,
                    state: "connected",
                    error: null,
                    snapshot: baseSnapshot,
                  },
                  ...(options?.extraMachines ?? []),
                ],
              });
            }
            return new Response(null, { status: 404 });
          },
          { preconnect: globalThis.fetch.preconnect },
        ),
      );
      undo.push(() => fetch.mockRestore());

      window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
      storeSelection(options?.initialMachineId ?? "local", options?.initialPaneId ?? "p1");
      await page.render(<SettingsProvider><App /></SettingsProvider>);
      try {
        await check({
          fapSockets,
          nextFapSocket,
        });
      } finally {
        await page.render(null);
      }
    } finally {
      for (const step of undo.reverse()) step();
    }
  }

  async function completeThreadMount(wire: FakeFapWire): Promise<void> {
    const threadHello = await wire.next();
    await act(async () => {
      wire.answer({ jsonrpc: "2.0", id: threadHello["id"], result: HELLO_FULL });
    });

    const nextFrames: Record<string, unknown>[] = [
      await wire.next(),
      await wire.next(),
      await wire.next(),
    ];
    const modelsCall = nextFrames.find((f) => f["method"] === "call");
    const subCall = nextFrames.find((f) => f["method"] === "subscribe")!;
    const subId = subCall["id"] as number;

    await act(async () => {
      if (modelsCall) {
        wire.answer({ jsonrpc: "2.0", id: modelsCall["id"], result: { kind: "ok", models: ["claude-sonnet-4-5"] } });
      }
      wire.answer({ jsonrpc: "2.0", id: subId, result: { sub: subId } });
      wire.answer({
        jsonrpc: "2.0",
        method: "event",
        params: {
          sub: subId,
          event: {
            kind: "message",
            v: 2,
            seq: 1,
            turn_id: "t1",
            at: "2026-12-11T00:00:00Z",
            message_id: "m1",
            role: "assistant",
            content: [{ type: "text", text: "Live thread ready!" }],
          },
        },
      });
    });
  }

  it("refuses a worker hidden by zoom or missing from the layout without rejecting a visible worker", () => {
    const pane = { ...baseSnapshot.panes[0]!, restore_error: null };
    const rect = { x: 0, y: 0, width: 80, height: 24 };
    const layout = { workspace_id: "w1", tab_id: "t1", focused_pane_id: "other", zoomed: true,
      area: rect, panes: [{ pane_id: "p1", rect, focused: false }], splits: [] };
    const snapshot = { ...baseSnapshot, panes: [pane], layouts: [layout] };
    expect(canShowFapPane(snapshot, "p1", "new", "term1")).toBe(false);
    expect(canShowFapPane(snapshot, "p1", "new", undefined, "w1")).toBe(false);
    layout.zoomed = false;
    expect(canShowFapPane(snapshot, "p1", "new", "term1")).toBe(true);
    expect(canShowFapPane(snapshot, "p1", "new", undefined, "w1")).toBe(true);
    expect(canShowFapPane(snapshot, "p1", "new", undefined, "w2")).toBe(false);
    expect(canShowFapPane(snapshot, "p1", "old", "term1")).toBe(false);
    expect(canShowFapPane(snapshot, "p1", "new", "replaced")).toBe(false);
    layout.panes[0]!.pane_id = "other";
    expect(canShowFapPane(snapshot, "p1", "new", "term1")).toBe(false);
  });

  it("keeps an unbound deep link until landing and clears a bound thread when the last workspace closes", async () => {
    let tabs!: ReturnType<typeof useFapSurface>;
    function Probe({ scope }: { scope?: string }) {
      tabs = useFapSurface(scope, false);
      return null;
    }
    page.window.history.replaceState({}, "", "/?fap_thread=first&other=1");
    await page.render(<Probe />);
    expect(tabs.open).toBe(true);
    await page.render(<Probe scope="first-workspace" />);
    expect(tabs.tabs[0]?.id).toBe("first");
    await page.render(<Probe />);
    expect(tabs.open).toBe(false);
    expect(tabs.tabs).toEqual([]);
    expect(page.window.location.search).toBe("?other=1");
  });

  it("preserves titles and siblings on same-workspace history navigation and isolates a new workspace landing", async () => {
    let tabs!: ReturnType<typeof useFapSurface>;
    function Probe({ scope }: { scope: string }) {
      tabs = useFapSurface(scope, false);
      return null;
    }
    await page.render(<Probe scope="one" />);
    await act(async () => { tabs.toggle(); tabs.navigate("a", "agy", "First"); tabs.navigate("b", "claude", "Second"); });
    await act(async () => { tabs.pop("?pane=second&fap_thread=b"); });
    expect(tabs.tabs.map(tab => tab.title)).toEqual(["First", "Second"]);
    await act(async () => { tabs.pop("?pane=first&fap_thread=a"); });
    expect(tabs.link.threadId).toBe("a");
    expect(tabs.tabs.map(tab => tab.title)).toEqual(["First", "Second"]);
    await act(async () => { tabs.pop("?pane=third&fap_thread=c"); await page.render(<Probe scope="two" />); });
    expect(tabs.open).toBe(true);
    expect(tabs.tabs.map(tab => tab.id)).toEqual(["c"]);
  });

  it("offers threads without connecting until opened, and routes FAP popstate through useAddressBar", async () => {
    await mountApp("http://localhost:4884/", async ({ fapSockets, nextFapSocket }) => {
      await waitForDom(
        page.window,
        () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Alpha"]'),
        "normal Alpha tab strip",
      );
      expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="fap-toggle-btn"]')?.getAttribute("aria-pressed")).toBe("false");
      expect(fapSockets).toHaveLength(0);

      // Ordinary Back/Forward between panes must keep FAP unmounted and open no agent sockets.
      await act(async () => {
        page.window.history.pushState({}, "", "/?pane=p2");
        page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
      });
      await waitForDom(
        page.window,
        () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]'),
        "Beta tab strip after ordinary popstate",
      );
      expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();
      expect(fapSockets).toHaveLength(0);

      // Popstate into ?fap=1 activates and mounts FAP via useAddressBar's listener.
      const launcherWirePromise = nextFapSocket();
      await act(async () => {
        page.window.history.pushState({}, "", "/?fap=1");
        page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
      });
      await waitForDom(
        page.window,
        () => document.body.querySelector('[data-testid="fap-launcher"]'),
        "FAP launcher after popstate into ?fap=1",
      );
      await launcherWirePromise;

      // Popstate back out of ?fap=1 closes FAP cleanly.
      await act(async () => {
        page.window.history.pushState({}, "", "/?pane=p1");
        page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: {} }));
      });
      await waitForDom(
        page.window,
        () => (document.body.querySelector('[data-testid="fap-surface"]') === null ? true : null),
        "FAP surface closed after popstate out",
      );
    });
  });

  it("opens from the header beside the same native pane and lets the user expand or dismiss the panel", async () => {
    await mountApp("http://localhost:4884/?pane=p1", async ({ fapSockets, nextFapSocket }) => {
      const toggle = await waitForDom(page.window, () => document.querySelector<HTMLButtonElement>('[data-testid="fap-toggle-btn"]'), "background button");
      const pane = await waitForDom(page.window, () => document.querySelector(".pane-split"), "native pane");
      expect(fapSockets).toHaveLength(0);
      await act(async () => { toggle.click(); });
      await nextFapSocket();
      const dock = await waitForDom(page.window, () => document.querySelector<HTMLButtonElement>('[data-testid="fap-dock"]'), "expand button");
      expect(document.querySelector(".pane-split")).toBe(pane);
      expect(document.querySelector('[data-testid="fap-surface"]')?.getAttribute("data-docked")).toBe("true");
      expect(page.window.location.search).toContain("fap=1");
      await act(async () => { dock.click(); });
      expect(document.querySelector('[data-testid="fap-surface"]')?.getAttribute("data-docked")).toBe("false");
      expect(document.querySelector(".pane-split")).toBe(pane);
      expect((pane as HTMLElement).style.display).toBe("none");
      await act(async () => { dock.click(); });
      expect(document.querySelector(".pane-split")).toBe(pane);
      expect((pane as HTMLElement).style.display).not.toBe("none");
      expect(fapSockets).toHaveLength(1);
      await act(async () => { toggle.click(); });
      expect(document.querySelector('[data-testid="fap-surface"]')).toBeNull();
      expect(page.window.location.search).not.toContain("fap=");
      expect(document.querySelector(".pane-split")).not.toBeNull();
    }, { dock: true });
  });

  it("opens the local task journal directly without probing the optional agent host", async () => {
    await mountApp("http://localhost:4884/?pane=p1&fap=tasks", async ({ fapSockets }) => {
      const tasks = await waitForDom(page.window, () => document.querySelector<HTMLButtonElement>('[data-testid="fap-tasks-tab"]'), "task tab");
      expect(tasks.getAttribute("aria-pressed")).toBe("true");
      expect(fapSockets).toHaveLength(0);
      expect(document.querySelector('[data-testid="fap-launcher"]')).toBeNull();
    });
  });

  it("switches between open thread views, closes a tab without closing its agent and forgets tabs on workspace changes", async () => {
    await mountApp("http://localhost:4884/?pane=p1&fap_thread=alpha", async ({ nextFapSocket, fapSockets }) => {
      const click = async (selector: string) => {
        const button = await waitForDom(page.window, () => document.querySelector<HTMLButtonElement>(selector), selector);
        await act(async () => { button.click(); });
      };
      await nextFapSocket();
      await click('[data-testid="fap-directory-tab"]');
      const directory = await nextFapSocket();
      const hello = await directory.next();
      await act(async () => { directory.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_FULL }); });
      const calls = [await directory.next(), await directory.next()];
      await act(async () => {
        for (const item of calls) {
          const list = (item["params"] as { op: string }).op === "thread_list";
          directory.answer({ jsonrpc: "2.0", id: item["id"], result: list
            ? { kind: "ok", threads: [{ thread: "review", name: "Review", harness: "claude" }] }
            : { kind: "ok", harnesses: ["claude"] } });
        }
      });
      await click('[data-thread-id="review"]');
      expect(document.querySelector('[data-thread-tab="review"]')?.textContent).toBe("Review");
      expect(page.window.location.search).toContain("fap_thread=review");
      await click('[data-thread-tab="alpha"]');
      expect(page.window.location.search).toContain("fap_thread=alpha");
      await click('[aria-label="Close alpha tab"]');
      expect(page.window.location.search).toContain("fap_thread=review");
      expect(document.querySelectorAll("[data-thread-tab]")).toHaveLength(1);
      await click('[data-pane="p2"]');
      await waitForDom(page.window, () => document.querySelector('[role="tablist"][aria-label="Tabs of Beta"]'), "new workspace");
      await click('[data-testid="fap-toggle-btn"]');
      expect(document.querySelectorAll("[data-thread-tab]")).toHaveLength(0);
      expect(page.window.location.search).not.toContain("fap_thread=");
      expect(fapSockets.some(wire => JSON.stringify(wire.sent).includes("thread_close"))).toBe(false);
    });
  });

  it("lazily mounts FapThreadView on ?fap=1, creates a thread, toggles back to terminals, and closes when picking a pane", async () => {
    await mountApp(
      "http://localhost:4884/?fap=1&fap_harness=claude&fap_cwd=/work/demo",
      async ({ nextFapSocket }) => {
        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-launcher"]'), "FAP launcher");
        expect(document.body.querySelector('[data-testid="fap-toggle-btn"]')).not.toBeNull();

        const launcherWire = await nextFapSocket();
        const hello = await launcherWire.next();
        await act(async () => {
          launcherWire.answer({ jsonrpc: "2.0", id: hello["id"], result: HELLO_FULL });
        });

        const initCallA = await launcherWire.next();
        const initCallB = await launcherWire.next();
        const listCall = [initCallA, initCallB].find((f) => (f["params"] as { op?: string })?.op === "thread_list")!;
        const harnessCall = [initCallA, initCallB].find((f) => (f["params"] as { op?: string })?.op === "harnesses")!;
        await act(async () => {
          launcherWire.answer({ jsonrpc: "2.0", id: listCall["id"], result: { kind: "ok", threads: [] } });
          launcherWire.answer({ jsonrpc: "2.0", id: harnessCall["id"], result: { kind: "ok", harnesses: ["claude", "codex"] } });
        });

        const createBtn = await waitForDom(
          page.window,
          () => {
            const btn = document.body.querySelector<HTMLButtonElement>('[data-testid="fap-new-thread-btn"]');
            return btn && !btn.disabled ? btn : null;
          },
          "enabled New Thread button",
        );

        await act(async () => {
          createBtn.click();
        });

        const createCall = await launcherWire.next();
        expect(createCall).toMatchObject({
          method: "call",
          params: { op: "thread_create", params: { harness: "claude", cwd: "/work/demo", permission_preset: "read-only", requests: "wait" } },
        });
        const threadWirePromise = nextFapSocket();
        await act(async () => {
          launcherWire.answer({
            jsonrpc: "2.0",
            id: createCall["id"],
            result: { kind: "ok", thread: "thr-e2e-1", harness: "claude" },
          });
        });

        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-thread-view"]'), "live FapThreadView");
        expect(page.window.location.search).toContain("fap_thread=thr-e2e-1");

        const threadWire = await threadWirePromise;
        await completeThreadMount(threadWire);

        await waitForDom(
          page.window,
          () => (document.body.textContent?.includes("Live thread ready!") ? true : null),
          "assistant message in FapThreadView",
        );

        // Close via "Back to Terminals", then toggle back via "Agent Link" button.
        const closeBtn = await waitForDom(
          page.window,
          () => document.body.querySelector<HTMLButtonElement>('[data-testid="fap-close-btn"]'),
          "Back to Terminals button",
        );
        await act(async () => {
          closeBtn.click();
        });
        expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();

        const toggleBtn = document.body.querySelector<HTMLButtonElement>('[data-testid="fap-toggle-btn"]')!;
        await act(async () => {
          toggleBtn.click();
        });
        await waitForDom(page.window, () => document.body.querySelector('[data-testid="fap-surface"]'), "FAP surface reopened");

        // Selecting a pane from the sidebar closes the FAP surface and focuses that pane.
        const betaBtn = await waitForDom(
          page.window,
          () => document.body.querySelector<HTMLElement>('[data-pane="p2"]'),
          "Beta sidebar row",
        );
        await act(async () => {
          betaBtn.click();
        });
        expect(document.body.querySelector('[data-testid="fap-surface"]')).toBeNull();
        await waitForDom(
          page.window,
          () => document.body.querySelector('[role="tablist"][aria-label="Tabs of Beta"]'),
          "Beta tab strip focused after sidebar pick",
        );
      },
    );
  });

  it("inherits cwd only from a local pane and never from a remote PC pane on local FAP launch", async () => {
    const remoteSnapshot: SessionSnapshot = {
      ...NOTICE_SNAPSHOT,
      workspaces: [
        { workspace_id: "rw1", label: "Remote", active_tab_id: "rt1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
      ],
      tabs: [
        { tab_id: "rt1", workspace_id: "rw1", label: "Remote tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
      ],
      panes: [
        { pane_id: "rp1", workspace_id: "rw1", tab_id: "rt1", terminal_id: "rterm1", revision: 1, focused: true, agent_status: "idle", cwd: "/remote/secret-project", restore_error: "No test terminal" },
      ],
    };
    const remoteMachine = {
      id: "remote-pc",
      name: "Remote Box",
      kind: "ssh",
      enabled: true,
      state: "connected",
      error: null,
      snapshot: remoteSnapshot,
    };

    // With a remote PC pane active, launching local FAP view must NOT prefill the remote pane's cwd.
    await mountApp(
      "http://localhost:4884/?machine=remote-pc&pane=rp1&fap=1",
      async ({ nextFapSocket }) => {
        await waitForDom(
          page.window,
          () => document.body.querySelector('[data-pane="rp1"]'),
          "remote pane loaded in sidebar",
        );
        const cwdInput = await waitForDom(
          page.window,
          () => document.body.querySelector<HTMLInputElement>('[data-testid="fap-cwd-input"]'),
          "FAP launcher cwd input (remote pane active)",
        );
        await nextFapSocket();
        expect(cwdInput.value).toBe("");
        // launched from another PC's pane, the launcher names the PC the thread will run on
        expect(document.body.querySelector(".fap-thread-title")?.textContent).toBe("Agent Link on Test PC");
      },
      { extraMachines: [remoteMachine], initialMachineId: "remote-pc", initialPaneId: "rp1" },
    );

    // With a local pane active, launching local FAP view DOES prefill the local pane's cwd.
    await mountApp(
      "http://localhost:4884/?pane=p1&fap=1",
      async ({ nextFapSocket }) => {
        await waitForDom(
          page.window,
          () => document.body.querySelector('[data-pane="p1"]'),
          "local pane loaded in sidebar",
        );
        const cwdInput = await waitForDom(
          page.window,
          () => {
            const el = document.body.querySelector<HTMLInputElement>('[data-testid="fap-cwd-input"]');
            return el && el.value === "/work/alpha" ? el : null;
          },
          "FAP launcher cwd input prefilled with local pane cwd",
        );
        await nextFapSocket();
        expect(cwdInput.value).toBe("/work/alpha");
      },
      { extraMachines: [remoteMachine], initialMachineId: "local", initialPaneId: "p1" },
    );
  });
});
