import { SocketListeners } from "../lib/socketListeners.fixture.ts";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import type { PaneControls, PaneView } from "../lib/actions.ts";
import { appLayoutOf, AppLayoutContext, MachineContext } from "../lib/machineContext.tsx";
import { MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider, TERMINAL_DOUBLE_TAP_PASTE_STORAGE_KEY } from "../lib/settings.ts";
import type { TerminalPeek } from "../lib/terminalPeek.ts";
import { otherPcId } from "../lib/relay/otherPcs.ts";
import { withPausedPc } from "../lib/relay/pausedPc.fixture.ts";
import { getTransport, setTransport } from "../lib/transport.ts";
import { EMPTY_DRAFT } from "../lib/draft.ts";
import { PaneFindContext } from "./PaneCanvas.tsx";
import { PagePcs } from "./PagePcs.tsx";
import { PaneTerminal, type PaneTerminalProps } from "./PaneTerminal.tsx";
import { PaneTerminalBanners, type PaneTerminalBannersProps } from "./PaneTerminalBanners.tsx";

// A socket that never opens: these tests pin what PaneTerminal draws and wires before a connection.
class IdleSocket extends SocketListeners {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = IdleSocket.CONNECTING;
  constructor(readonly url: string) { super(); }
  send(): void {}
  close(): void { this.readyState = IdleSocket.CLOSED; }
}

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const COLORS = { background: "#000000", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#333333" };

describe("PaneTerminal parts (characterisation)", () => {
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetchSpy: ReturnType<typeof spyOn> | null = null;
  let coarse = false;

  beforeEach(() => {
    coarse = false;
    page = openPage();
    sessions = new MachineSessionRegistry();
    const raf = () => 1;
    const caf = () => {};
    const matchMedia = (query: string) => ({ matches: coarse && query === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} });
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: matchMedia });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: raf });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: caf });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    page.setGlobals({
      WebSocket: IdleSocket,
      requestAnimationFrame: raf,
      cancelAnimationFrame: caf,
      localStorage: page.window.localStorage,
      sessionStorage: page.window.sessionStorage,
      HTMLElement: page.window.HTMLElement,
      HTMLDivElement: page.window.HTMLDivElement,
      MutationObserver: page.window.MutationObserver,
      HTMLInputElement: page.window.HTMLInputElement,
      HTMLTextAreaElement: page.window.HTMLTextAreaElement,
      Element: page.window.Element,
      Node: page.window.Node,
      Event: page.window.Event,
      dispatchEvent: page.window.dispatchEvent.bind(page.window),
      addEventListener: page.window.addEventListener.bind(page.window),
      removeEventListener: page.window.removeEventListener.bind(page.window),
      CustomEvent: page.window.CustomEvent,
      KeyboardEvent: page.window.KeyboardEvent,
      MouseEvent: page.window.MouseEvent,
      PointerEvent: page.window.PointerEvent,
      ResizeObserver: page.window.ResizeObserver,
    });
    const realFetch = globalThis.fetch;
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("file:")) return realFetch(input, init);
      return Promise.resolve(new Response(JSON.stringify({ commands: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    }) as typeof fetch);
  });

  afterEach(async () => {
    await page.render(null);
    sessions.closeAll();
    await page.close();
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  type Props = Partial<PaneTerminalProps> & { paneId: string | null };
  const pane = (props: Props) => <PaneTerminal key={props.paneId ?? "none"} view={"terminal" as PaneView} terminalFontSize={13}
    terminalWheelSpeed={1} terminalFontFamily="monospace" colors={COLORS} {...props} />;
  const draw = async (children: ReactNode, wrap: (node: ReactNode) => ReactNode = (node) => node) => {
    await page.render(
      <SettingsProvider>
        <AppLayoutContext.Provider value={TUI}>
          <MachineSessionsProvider machineIds={["local"]} sessions={sessions}>
            {wrap(<div className="terminal-host">{children}</div>)}
          </MachineSessionsProvider>
        </AppLayoutContext.Provider>
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); });
  };
  const text = (selector: string) => [...page.container.querySelectorAll(selector)].map((node) => node.textContent ?? "");
  const waitForText = async (selector: string, expected: string): Promise<void> => {
    if (text(selector).includes(expected)) return;
    await new Promise<void>((resolve, reject) => {
      let observer: MutationObserver;
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(new Error(`Timed out waiting for ${expected} in ${selector}`));
      }, 4_000);
      const finish = () => {
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      };
      observer = new MutationObserver(() => {
        if (!text(selector).includes(expected)) return;
        finish();
      });
      observer.observe(page.container, { childList: true, subtree: true, characterData: true });
    });
  };

  it("draws the empty and the restore-error placeholders without a pane", async () => {
    await draw(pane({ paneId: null }));
    expect(text(".terminal-placeholder")).toEqual(["Select a pane to open its terminal"]);
    await draw(pane({ paneId: null, restoreError: "no terminal left" }));
    expect(text(".terminal-placeholder.is-restore-error")).toEqual(["herdr could not restore this pane" + "no terminal left"]);
    expect(page.container.querySelectorAll(".terminal-placeholder").length).toBe(1);
  });

  it("says it is connecting before the first connection, and view only for an observer", async () => {
    await draw(pane({ paneId: "p1" }));
    expect(text(".terminal-banner-warning")).toContain("Connecting to Ovis…");
    expect(page.container.querySelector(".terminal-banner-observe")).toBeNull();
    await draw(pane({ paneId: "p1", role: "observe" }));
    expect(text(".terminal-banner-observe")).toEqual(["View only"]);
    await draw(pane({ paneId: "p1", role: "observe", findRequest: 1 }));
    expect(page.one(".terminal-banners").firstElementChild).toBe(page.one(".find-bar"));
    expect(text(".terminal-banner-observe")).toEqual(["View only"]);
  });

  it("draws the composer on a chat pane, and takes it away once the pane ended", async () => {
    const sockets: LiveSocket[] = [];
    class LiveSocket extends SocketListeners {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = LiveSocket.CONNECTING;
      constructor(readonly url: string) { super(); sockets.push(this); }
      send(): void {}
      close(): void { this.readyState = LiveSocket.CLOSED; }
      emit(type: string, event: unknown): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
    }
    Object.defineProperty(globalThis, "WebSocket", { configurable: true, value: LiveSocket });
    await draw(pane({ paneId: "p1", view: "chat" }));
    expect(page.container.querySelectorAll(".composer-text").length).toBe(1);
    const socket = sockets[0]!;
    await act(async () => {
      socket.readyState = LiveSocket.OPEN;
      socket.emit("open", {});
      socket.emit("message", { data: JSON.stringify({ type: "features", features: ["input-ready"] }) });
      socket.emit("message", { data: JSON.stringify({ type: "pty-exit", pane_id: "p1", code: 0 }) });
    });
    expect(page.container.querySelectorAll(".composer-text").length).toBe(0);
  });

  it("offers namespaced skills for a Gemini transcript even when herdr reports no agent", async () => {
    const before = getTransport();
    setTransport({ ...before, fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("pane/conversation?")) return Response.json({ source: "gemini-transcript", turns: [] });
      if (url.includes("pane/model?")) return Response.json({ error: { code: "no_model_control" } }, { status: 404 });
      if (url.includes("pane/commands?")) return Response.json({ commands: [
        { name: "superpowers:brainstorming", source: "skill", origin: "plugin", description: "Brainstorm ideas" },
      ] });
      return Response.json({ prompt: null });
    } });
    try {
      await draw(pane({ paneId: "unlabeled-gemini", view: "chat" }));
      const box = page.one<HTMLTextAreaElement>("textarea.composer-text");
      await page.type(box, "/superpowers:");
      await waitForText(".composer-menu .menu-item-main", "/superpowers:brainstorming");
      expect(text(".composer-menu .menu-item-main")).toEqual(["/superpowers:brainstorming"]);
    } finally { setTransport(before); }
  });

  it("counts the key bar class on the shared terminal host across split panes", async () => {
    const host = () => page.container.querySelector(".terminal-host")!;
    await draw(<>{pane({ paneId: "p1" })}{pane({ paneId: "p2", active: false })}</>);
    expect(page.container.querySelectorAll(".key-bar").length).toBe(2);
    expect(host().classList.contains("has-key-bar")).toBe(true);
    await draw(<>{pane({ paneId: "p1" })}{pane({ paneId: null })}</>);
    expect(host().classList.contains("has-key-bar")).toBe(true);
    await draw(<>{pane({ paneId: null })}</>);
    expect(host().classList.contains("has-key-bar")).toBe(false);
    expect(host().classList.contains("has-composer")).toBe(false);
  });

  it("hands App the pane controls while active and takes them back after", async () => {
    const controls: { current: PaneControls | null } = { current: null };
    await draw(pane({ paneId: "p1", controls }));
    const given = controls.current;
    expect(given).not.toBeNull();
    expect(typeof given?.focusInput).toBe("function");
    expect(typeof given?.scrollPage).toBe("function");
    await draw(pane({ paneId: "p1", controls, active: false }));
    expect(controls.current).toBeNull();
    await draw(pane({ paneId: "p1", controls }));
    expect(controls.current).not.toBeNull();
    expect(controls.current).not.toBe(given);
    await draw(null);
    expect(controls.current).toBeNull();
  });

  it("reports an open find bar to the canvas and its close", async () => {
    const reports: [string, boolean][] = [];
    const report = (paneId: string, open: boolean) => { reports.push([paneId, open]); };
    const wrap = (node: ReactNode) => <PaneFindContext.Provider value={report}>{node}</PaneFindContext.Provider>;
    await draw(pane({ paneId: "p1", findRequest: 0 }), wrap);
    expect(reports).toEqual([]);
    await draw(pane({ paneId: "p1", findRequest: 1 }), wrap);
    expect(reports).toEqual([["p1", true]]);
    expect(page.container.querySelectorAll(".find-bar, [role=search]").length).toBeGreaterThan(0);
    await draw(pane({ paneId: "p1", findRequest: 1, view: "chat" }), wrap);
    expect(reports).toEqual([["p1", true], ["p1", false]]);
  });

  it("names the peek's command and ends it from its banner", async () => {
    const peek: TerminalPeek = { command: "/usage", text: "/usage", knownOutcomeIds: null, auto: false, watch: null, inputRowSeen: false, slot: "main", machineId: "local", paneId: "p1" };
    const ended = mock((_: TerminalPeek) => {});
    await draw(pane({ paneId: "p1", view: "chat", peek, onEndPeek: ended }));
    const banner = page.one(".terminal-banner-command");
    expect(banner.textContent).toContain("/usage ran");
    const back = [...banner.querySelectorAll("button")].find((button) => button.textContent === "Back to Chat")!;
    await act(async () => back.click());
    expect(ended).toHaveBeenCalledWith(peek);
    await draw(pane({ paneId: "p1", view: "chat", peek: { ...peek, paneId: "p2" }, onEndPeek: ended }));
    expect(page.container.querySelector(".terminal-banner-command")).toBeNull();
  });

  it("pastes on a double tap of the grid when the setting is on, and only on the second tap", async () => {
    coarse = true;
    page.window.localStorage.setItem(TERMINAL_DOUBLE_TAP_PASTE_STORAGE_KEY, "true");
    await draw(pane({ paneId: "p1" }));
    const grid = page.one(".pane-terminal");
    const touch = (type: string, ended: boolean, at: number) => {
      const event = new page.window.Event(type, { bubbles: true, cancelable: true }) as unknown as Event;
      const point = [{ clientX: 10, clientY: 10 }];
      // the recognizer reads each tap's timeStamp: fixed times, well inside its press and gap limits
      Object.defineProperty(event, "timeStamp", { value: at });
      Object.defineProperty(event, "touches", { value: ended ? [] : point });
      Object.defineProperty(event, "changedTouches", { value: point });
      grid.dispatchEvent(event);
      return event;
    };
    touch("touchstart", false, 1000);
    expect(touch("touchend", true, 1050).defaultPrevented).toBe(false);
    touch("touchstart", false, 1150);
    let second!: Event;
    await act(async () => { second = touch("touchend", true, 1200); });
    expect(second.defaultPrevented).toBe(true);
    // the paste ran: with no connection, nothing reaches the pane and a banner says why
    expect(text(".terminal-banner").some((words) => /clipboard|Not pasted/.test(words))).toBe(true);
  });

  const base: PaneTerminalBannersProps = {
    paneId: "p1", chatView: false, presented: true, shown: true, noticesDocked: false,
    held: false, observing: false, viewOnly: false, canTakeOver: false, onOpenHere: () => {},
    unsupported: false, outputError: null, reattachRef: { current: () => {} },
    inputError: null, setInputError: () => {}, connected: true, connectedBefore: true,
    connectionShown: true, inputReady: false, ended: false, released: false,
    watching: false, idleView: false, resumeHeld: false, draft: EMPTY_DRAFT,
    sendDraft: () => {}, discardDraft: () => {}, secretActive: false,
    peek: null, autoPeek: null, clipboardNote: null, selectionRow: null,
  };

  it("does not say it is reconnecting in a window that lost its place at the PC, but keeps what is held", async () => {
    const before = getTransport();
    const dropped = { ...base, connected: false, connectionShown: false };
    try {
      setTransport({ ...before, unreached: "relay" });
      await draw(<PaneTerminalBanners {...dropped} />);
      expect(text(".terminal-banner")).toEqual(["Reconnecting to Ovis…"]);
      await draw(null);
      setTransport({ ...before, unreached: "places" });
      await draw(<PaneTerminalBanners {...dropped} />);
      expect(text(".terminal-banner")).toEqual([]);
      await draw(<PaneTerminalBanners {...dropped} draft={{ ...EMPTY_DRAFT, text: "ls" }} />);
      expect(text(".terminal-banner").map((words) => words.trim())).toEqual(["Input held: “ls”"]);
      // another PC has its own connection, with its own places
      await draw(<MachineContext value={otherPcId("0123456789abcdef0123456789abcdef")}><PaneTerminalBanners {...dropped} /></MachineContext>);
      expect(text(".terminal-banner")).toEqual(["Reconnecting to Ovis…"]);
    } finally { setTransport(before); }
  });

  it("says it and offers the way back in the pane of another PC where this window lost its place", async () => {
    const dropped = { ...base, connected: false, connectionShown: false };
    await withPausedPc(async (machineId, opens) => {
      const banner = (chatView: boolean) => draw(<MachineContext value={machineId}><PaneTerminalBanners {...dropped} chatView={chatView} /></MachineContext>);
      for (const chatView of [true, false]) {
        await banner(chatView);
        expect(text(".terminal-banner")).toEqual(["Open in too many windowsUse this window"]);
      }
      expect(opens()).toBe(1);
      await act(async () => { page.one(".terminal-banner button").click(); });
      expect([opens(), text(".terminal-banner")]).toEqual([2, ["Reconnecting to Ovis…"]]);
      // the page's own PC has its own connection
      await draw(<PaneTerminalBanners {...dropped} />);
      expect(text(".terminal-banner")).toEqual(["Reconnecting to Ovis…"]);
    });
  });

  it("offers no check of the PC in a window that lost its place there", async () => {
    const before = getTransport();
    page.window.history.replaceState({}, "", `/s/${"a".repeat(32)}/`);
    page.window.document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
    const lost = async (unreached: "relay" | "places"): Promise<string[]> => {
      await draw(null);
      setTransport({ ...before, unreached, reconnectNow: () => {} });
      await draw(<PagePcs shown={false} carrierLost><PaneTerminalBanners {...base} connected={false} /></PagePcs>);
      return text(".terminal-banner button");
    };
    try {
      expect(await lost("relay")).toEqual(["Check again"]);
      expect(await lost("places")).toEqual([]);
    } finally { setTransport(before); }
  });

  it("announces held resume keys politely and preserves the generic waiting banner when no keys are held", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    const raf = (cb: FrameRequestCallback) => { rafQueue.push(cb); return rafQueue.length; };
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: raf });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: raf });
    await draw(<PaneTerminalBanners {...base} />);
    await act(async () => { for (const cb of rafQueue.splice(0)) cb(0); });
    expect(text(".terminal-banner")).toEqual(["Waiting for terminal input…"]);

    await draw(<PaneTerminalBanners {...base} resumeHeld />);
    expect(text(".terminal-banner")).toEqual(["Holding keys until the terminal is ready…"]);
    expect(page.one('.terminal-banner [role="status"]').getAttribute("aria-live")).toBe("polite");

    // Also visible during a provisional relay resume when inputReady is still true.
    await draw(<PaneTerminalBanners {...base} inputReady resumeHeld />);
    expect(text(".terminal-banner")).toEqual(["Holding keys until the terminal is ready…"]);

    // Clears immediately once keys flush.
    await draw(<PaneTerminalBanners {...base} inputReady resumeHeld={false} />);
    expect(text(".terminal-banner")).toEqual([]);
  });

  it("renders FindBar as a compact floating bar with accessible sync hint and preserves required ARIA roles", async () => {
    await draw(pane({ paneId: "p1", findRequest: 0 }));
    await draw(pane({ paneId: "p1", findRequest: 1 }));
    const form = page.one<HTMLFormElement>('.find-bar[role="search"]');
    expect(form.getAttribute("aria-label")).toBe("Find in terminal");
    const input = page.one<HTMLInputElement>(".find-bar input.find-bar-input");
    expect(input.type).toBe("search");
    expect(input.title).toBe("Search moves the pane for every client.");
    const hintId = input.getAttribute("aria-describedby");
    expect(hintId).toBeTruthy();
    const hint = page.window.document.getElementById(hintId!);
    expect(hint?.classList.contains("visually-hidden")).toBe(true);
    expect(hint?.textContent).toBe("Search moves the pane for every client.");
    expect(page.one(".find-bar-count").getAttribute("role")).toBe("status");
    expect(page.container.querySelector('button[aria-label="Previous match"]')).not.toBeNull();
    expect(page.container.querySelector('button[aria-label="Next match"]')).not.toBeNull();
    expect(page.container.querySelector('button[aria-label="Close search"]')).not.toBeNull();
  });

  it("wraps placeholder icons in an elevated badge without altering placeholder text or span count", async () => {
    await draw(pane({ paneId: null }));
    expect(page.container.querySelectorAll(".terminal-placeholder-badge svg").length).toBe(1);
    expect(page.container.querySelectorAll(".terminal-placeholder-inner span").length).toBe(1);
    await draw(pane({ paneId: null, restoreError: "no terminal left" }));
    expect(page.container.querySelectorAll(".terminal-placeholder.is-restore-error .terminal-placeholder-badge svg").length).toBe(1);
  });

  it("defines compact terminal padding, crisp underline/kerning rules, modern cursor styles, and frosted glass overlays in CSS", () => {
    const paneTerminalCss = readFileSync(new URL("./PaneTerminal.css", import.meta.url), "utf8");
    const stylesCss = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

    expect(stylesCss).toMatch(/body\s*\{[^}]*-moz-osx-font-smoothing:\s*grayscale;/);
    expect(paneTerminalCss).toMatch(/\.pane-terminal\s+\.xterm\s*\{[^}]*padding:\s*var\(--space-2\);/);
    expect(paneTerminalCss).toMatch(/\.terminal-fold\s*\{[^}]*padding:\s*var\(--space-2\);/);
    expect(paneTerminalCss).toMatch(/@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*?\.pane-terminal\s+\.xterm\s*\{[^}]*padding:\s*calc\(var\(--space-2\)\s*\+\s*var\(--space-half\)\)\s+var\(--space-2\)\s+var\(--space-2\);/);

    expect(paneTerminalCss).toContain("font-variant-ligatures: none;");
    expect(paneTerminalCss).toContain('font-feature-settings: "calt" 0, "liga" 0;');
    expect(paneTerminalCss).toContain("font-kerning: none;");
    expect(paneTerminalCss).toContain("text-underline-offset: 2px;");
    expect(paneTerminalCss).toContain("text-decoration-thickness: 1px;");
    expect(paneTerminalCss).toContain("text-decoration-skip-ink: auto;");
    expect(paneTerminalCss).toMatch(/\.pane-terminal\s+\.ghostty-link-line\s*\{/);

    expect(paneTerminalCss).toContain("var(--ghostty-cursor-color, var(--term-cursor, currentColor))");
    expect(paneTerminalCss).toContain('.ghostty-cursor[data-style="bar"]');
    expect(paneTerminalCss).toContain('.ghostty-cursor[data-style="block"]');
    expect(paneTerminalCss).toContain('.ghostty-cursor[data-style="underline"]');
    expect(paneTerminalCss).toContain('.ghostty-cursor[data-style="hollow"]');
    expect(paneTerminalCss).toContain(".terminal.xterm:not(.focus) .ghostty-cursor");
    expect(paneTerminalCss).toContain('.terminal.xterm.focus .ghostty-cursor[data-blink="true"]');
    expect(paneTerminalCss).toContain("color-mix(in srgb, var(--ghostty-cursor-color, var(--term-cursor)) 28%, transparent)");

    expect(paneTerminalCss).toMatch(/\.terminal-banners\s*\{[^}]*position:\s*absolute;[^}]*flex-direction:\s*column;/);
    expect(paneTerminalCss).toMatch(/\.terminal-banners\s*>\s*\.find-bar\s*\{[^}]*background:\s*var\(--card-glass\);[^}]*backdrop-filter:\s*var\(--glass-blur\);/);
    expect(paneTerminalCss).toMatch(/\.terminal-banner\s*\{[^}]*background:\s*var\(--card-glass\);[^}]*backdrop-filter:\s*var\(--glass-blur\);/);
    expect(paneTerminalCss).toMatch(/\.terminal-font-size\s*\{[^}]*background:\s*var\(--card-glass\);[^}]*backdrop-filter:\s*var\(--glass-blur\);/);
    expect(paneTerminalCss).toMatch(/\.terminal-selection-menu\s*\{[^}]*background:\s*var\(--card-glass\);[^}]*backdrop-filter:\s*var\(--glass-blur\);/);
    expect(paneTerminalCss).toContain("@media (prefers-contrast: more)");
  });
});
