import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import * as api from "./api.ts";
import * as clipboard from "../../../../next/bridge/lib/clipboard.ts";
import { applyToDraft, EMPTY_DRAFT, type InputDraft } from "./draft.ts";
import { TERMINAL_FAILED_EVENT } from "../../../../packages/terminal/ghostty/terminal.ts";
import * as herdrUi from "./herdrUi.ts";
import { NO_STICKY_MODIFIERS, terminalChord } from "../../../../packages/terminal/keys.ts";
import { MachineSessionRegistry } from "./machineSession.ts";
import { IDLE_RELEASE_MS } from "./paneTerminalShared.ts";
import { RESUME_HOLD_HINT_MS } from "./paneWaitList.ts";
import { readFileSync } from "node:fs";
import { TOUCH_STROKE_CLAIMED } from "./touchClaim.ts";
import { codexTranscriptRow } from "../../../../packages/terminal/codexTranscript.ts";
import { terminalScreen } from "../../../../packages/terminal/terminalScreen.ts";
import { dispatchTouch, FakeSocket, PANE, terminalMountHarness } from "./useTerminalMount.fixture.ts";
import type { TerminalPasteReview, TerminalSelectionOffer } from "./useTerminalMount.ts";
import { HerdrSocket } from "./ws.ts";

type Listener = [target: string, type: string, name: string, capture: boolean];

/** The hook's own listeners, by the target they are on: other code's listeners there (the terminal's, the socket's) are left out. */
const HANDLERS: Record<string, ReadonlySet<string>> = {
  host: new Set(["syncInputViewport", "compositionStart", "compositionEnd", "composedUnderModifier", "noteEntry", "onCopy", "onMouseDown",
    "onPaste", "onTyped", "textBegan", "plainKey", "releaseEnter", "compositionDone", "onCommandArrow", "onFilePaste", "onDragOver", "onDrop",
    "onTouchClaimed", "onTouchContextMenu", "onTouchStart", "onTouchMove", "onTouchEnd", "onGesture", "onTerminalFailed", "onWheelActivity"]),
  textarea: new Set(["keepText", "noteRefusedText"]),
  window: new Set(["onMouseMove", "onBlur", "onMouseUp", "onLinkKey", "offLinkKey", "onOnline", "onUserEvent", "back", "leave", "onPointer",
    "reclaim", "onTyping"]),
  document: new Set(["onPageTouchStart", "onVisibility"]),
};

const USER_EVENTS = ["keydown", "beforeinput", "paste", "compositionstart", "compositionend", "pointerdown"];

const ADDED: Listener[] = [
  ["host", "scroll", "syncInputViewport", false],
  ["host", "compositionstart", "compositionStart", false],
  ["host", "compositionend", "compositionEnd", false],
  ["host", "input", "composedUnderModifier", false],
  ["host", "beforeinput", "noteEntry", true],
  ["host", "copy", "onCopy", false],
  ["host", "mousedown", "onMouseDown", true],
  ["window", "mousemove", "onMouseMove", true],
  ["window", "blur", "onBlur", false],
  ["window", "mouseup", "onMouseUp", false],
  ["window", "keydown", "onLinkKey", true],
  ["window", "keyup", "onLinkKey", true],
  ["window", "mousemove", "onLinkKey", true],
  ["window", "blur", "offLinkKey", false],
  ["window", "online", "onOnline", false],
  ["textarea", "input", "noteRefusedText", true],
  ["host", "paste", "onPaste", true],
  ["host", "keydown", "onTyped", true],
  ["host", "input", "onTyped", true],
  ["host", "paste", "onTyped", true],
  ["host", "compositionstart", "textBegan", true],
  ["host", "paste", "textBegan", true],
  ["host", "keydown", "plainKey", true],
  ["host", "keyup", "releaseEnter", true],
  ["host", "blur", "releaseEnter", true],
  ["host", "compositionend", "compositionDone", true],
  ["host", "keydown", "onCommandArrow", false],
  ["host", "paste", "onFilePaste", true],
  ["host", "dragover", "onDragOver", false],
  ["host", "drop", "onDrop", false],
  ["host", TOUCH_STROKE_CLAIMED, "onTouchClaimed", true],
  ["host", "contextmenu", "onTouchContextMenu", true],
  ["host", "touchstart", "onTouchStart", true],
  ["document", "touchstart", "onPageTouchStart", true],
  ["host", "touchmove", "onTouchMove", true],
  ["host", "touchend", "onTouchEnd", true],
  ["host", "touchcancel", "onTouchEnd", true],
  ["host", "gesturestart", "onGesture", false],
  ["host", "gesturechange", "onGesture", false],
  ["host", TERMINAL_FAILED_EVENT, "onTerminalFailed", false],
  ...USER_EVENTS.map((type): Listener => ["window", type, "onUserEvent", true]),
  ["window", "focus", "back", false],
  ["window", "blur", "leave", false],
  ["window", "pointerdown", "onPointer", true],
  ["window", "keydown", "reclaim", true],
  ["window", "beforeinput", "onTyping", true],
  ["window", "paste", "onTyping", true],
  ["window", "compositionstart", "onTyping", true],
  ["host", "wheel", "onWheelActivity", true],
  ["document", "visibilitychange", "onVisibility", false],
];

const REMOVED: Listener[] = [
  ["host", "touchstart", "onTouchStart", true],
  ["document", "touchstart", "onPageTouchStart", true],
  ["host", "touchmove", "onTouchMove", true],
  ["host", "touchend", "onTouchEnd", true],
  ["host", "touchcancel", "onTouchEnd", true],
  ["host", TOUCH_STROKE_CLAIMED, "onTouchClaimed", true],
  ["host", "contextmenu", "onTouchContextMenu", true],
  ["host", "gesturestart", "onGesture", false],
  ["host", "gesturechange", "onGesture", false],
  ["host", "mousedown", "onMouseDown", true],
  ["window", "mousemove", "onMouseMove", true],
  ["window", "blur", "onBlur", false],
  ["window", "mouseup", "onMouseUp", false],
  ["window", "keydown", "onLinkKey", true],
  ["window", "keyup", "onLinkKey", true],
  ["window", "mousemove", "onLinkKey", true],
  ["window", "blur", "offLinkKey", false],
  ["window", "online", "onOnline", false],
  ["host", "copy", "onCopy", false],
  ...USER_EVENTS.map((type): Listener => ["window", type, "onUserEvent", true]),
  ["host", TERMINAL_FAILED_EVENT, "onTerminalFailed", false],
  ["window", "focus", "back", false],
  ["window", "blur", "leave", false],
  ["window", "pointerdown", "onPointer", true],
  ["window", "keydown", "reclaim", true],
  ["window", "beforeinput", "onTyping", true],
  ["window", "paste", "onTyping", true],
  ["window", "compositionstart", "onTyping", true],
  ["host", "wheel", "onWheelActivity", true],
  ["document", "visibilitychange", "onVisibility", false],
  ["host", "scroll", "syncInputViewport", false],
  ["host", "keydown", "onCommandArrow", false],
  ["host", "paste", "onPaste", true],
  ["host", "keydown", "onTyped", true],
  ["host", "input", "onTyped", true],
  ["host", "paste", "onTyped", true],
  ["host", "paste", "onFilePaste", true],
  ["host", "compositionstart", "textBegan", true],
  ["host", "paste", "textBegan", true],
  ["host", "keydown", "plainKey", true],
  ["host", "keyup", "releaseEnter", true],
  ["host", "blur", "releaseEnter", true],
  ["host", "compositionend", "compositionDone", true],
  ["host", "dragover", "onDragOver", false],
  ["host", "drop", "onDrop", false],
  ["textarea", "input", "noteRefusedText", true],
  ["host", "compositionstart", "compositionStart", false],
  ["host", "input", "composedUnderModifier", false],
  ["host", "beforeinput", "noteEntry", true],
  ["host", "compositionend", "compositionEnd", false],
];

function waitFor<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function sentFrame(ws: FakeSocket, match: (frame: FakeSocket["sent"][number]) => boolean): Promise<FakeSocket["sent"][number]> {
  const found = ws.sent.find(match);
  if (found) return Promise.resolve(found);
  const next = waitFor<FakeSocket["sent"][number]>();
  const send = ws.send.bind(ws);
  ws.send = (data: string): void => {
    send(data);
    const frame = ws.sent.at(-1)!;
    if (match(frame)) next.resolve(frame);
  };
  return next.promise;
}

describe("useTerminalMount input controllers", () => {
  const { mountTerminal, page, flushRaf, holdTimers } = terminalMountHarness();
  const spies: { mockRestore(): void }[] = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  /** Where a press or touch lands in a cell of the fixture's grid (8 x 16 px cells, 8 px in from the host). */
  const at = (col: number, row: number): { clientX: number; clientY: number } => ({ clientX: 8 + col * 8 + 2, clientY: 8 + row * 16 + 4 });
  const trusted = <E extends Event>(event: E): E => {
    Object.defineProperty(event, "isTrusted", { value: true });
    return event;
  };
  const mouse = (type: string, point: { clientX: number; clientY: number }, buttons: number): MouseEvent =>
    trusted(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons, ...point }));

  it("adds its listeners in order and removes them in order", async () => {
    const added: Listener[] = [];
    const removed: Listener[] = [];
    const label = (target: EventTarget): string | null => {
      const window = page().window;
      if (target as unknown === window) return "window";
      if (target as unknown === window.document) return "document";
      if (target instanceof window.HTMLTextAreaElement) return "textarea";
      if (target instanceof window.HTMLElement && (target as unknown as HTMLElement).classList.contains("pane-terminal")) return "host";
      return null;
    };
    const record = (into: Listener[]) => (target: EventTarget, type: string, listener: unknown, options: unknown): void => {
      const where = label(target);
      const name = typeof listener === "function" ? listener.name : "";
      if (where === null || !HANDLERS[where]!.has(name)) return;
      into.push([where, type, name, typeof options === "boolean" ? options : (options as { capture?: boolean } | undefined)?.capture === true]);
    };
    const owners = new Set<EventTarget>();
    for (const start of [page().window, page().window.document, page().window.document.createElement("textarea")] as unknown as EventTarget[]) {
      let owner: object | null = start;
      while (owner && !Object.prototype.hasOwnProperty.call(owner, "addEventListener")) owner = Object.getPrototypeOf(owner);
      if (owner) owners.add(owner as EventTarget);
    }
    for (const owner of owners) {
      const add = owner.addEventListener;
      const remove = owner.removeEventListener;
      const addRecord = record(added);
      const removeRecord = record(removed);
      spies.push(spyOn(owner, "addEventListener").mockImplementation(function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
        addRecord(this, type, listener, options);
        return add.call(this, type, listener, options);
      }));
      spies.push(spyOn(owner, "removeEventListener").mockImplementation(function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
        removeRecord(this, type, listener, options);
        return remove.call(this, type, listener, options);
      }));
    }

    await mountTerminal();
    expect(added).toEqual(ADDED);
    expect(removed).toEqual([]);
    await page().render(null);
    expect(removed).toEqual(REMOVED);
  });

  describe("touch scrolling in a fullscreen terminal", () => {
    async function fullscreen(agent: string, history: "core" | "herdr" | "empty" = "core") {
      // Happy DOM's WheelEvent extends UIEvent and drops the pointer coordinates.
      class PositionedWheel extends WheelEvent {
        constructor(type: string, init: WheelEventInit = {}) {
          super(type, init);
          Object.defineProperties(this, { clientX: { value: init.clientX }, clientY: { value: init.clientY } });
        }
      }
      Object.defineProperty(globalThis, "WheelEvent", { configurable: true, value: PositionedWheel });
      const { screen, ws, receivePty, deps } = await mountTerminal({
        cols: 39, rows: 11, narrow: true, coarse: true, terminalHistory: history === "core",
        deps: { agentRef: { current: agent }, emptyHistoryRef: { current: history === "empty" } },
      });
      await receivePty("\x1b[?1049h\x1b[?1003h\x1b[?1006h");
      const inputs = () => ws.sent.filter(frame => frame.type === "input").map(frame => frame.text).join("");
      const swipe = (to: number) => {
        const start = at(4, 4), end = at(4, to);
        dispatchTouch(screen, "touchstart", start.clientX, start.clientY, 100);
        dispatchTouch(screen, "touchmove", end.clientX, end.clientY, 200);
        dispatchTouch(screen, "touchend", end.clientX, end.clientY, 300);
        flushRaf();
        return inputs();
      };
      return { screen, inputs, swipe, ws, receivePty, socket: deps.socketRef.current! };
    }

    // At 39×11 Codex 0.179+ can place a top bar on row 1 and the pinned prompt on row 2 while rows 6–11 hold the composer and footer.
    // Swipes must land in rows 3–5 to clear both a 2-row header and the composer.
    const transcriptWheels = (button: 64 | 65) => [3, 4, 5].map(row => `\x1b[<${button};5;${row}M`.repeat(4));

    it("targets the transcript band below Codex's top bar and pinned prompt and above its composer across layouts", () => {
      // Blank fallback grid sizes
      expect(codexTranscriptRow(1)).toBeNull();
      expect(codexTranscriptRow(2)).toBeNull();
      expect(codexTranscriptRow(3)).toBe(2);
      expect(codexTranscriptRow(11)).toBe(3);
      expect(codexTranscriptRow(24)).toBe(9);
      expect(codexTranscriptRow(120)).toBe(57);

      const mockScreen = (rows: number, lines: Record<number, { text: string; bg?: number }>) => ({
        length: rows,
        baseY: 0,
        viewportY: 0,
        cursorX: 0,
        cursorY: 0,
        getNullCell: () => ({
          getChars: () => " ", getWidth: () => 1, isBold: () => 0, isDim: () => 0, isItalic: () => 0,
          isUnderline: () => 0, isStrikethrough: () => 0, isOverline: () => 0, isInverse: () => 0, isInvisible: () => 0,
          isFgDefault: () => true, isBgDefault: () => true, isFgRGB: () => false, isBgRGB: () => false, getFgColor: () => 0, getBgColor: () => 0,
        }),
        getLine: (y: number) => {
          const entry = lines[y];
          return {
            isWrapped: false,
            length: 50,
            translateToString: () => entry?.text ?? "",
            getCell: () => ({
              getChars: () => entry?.text[0] ?? " ", getWidth: () => 1, isBold: () => 0, isDim: () => 0, isItalic: () => 0,
              isUnderline: () => 0, isStrikethrough: () => 0, isOverline: () => 0, isInverse: () => 0, isInvisible: () => 0,
              isFgDefault: () => true, isBgDefault: () => entry?.bg === undefined, isFgRGB: () => false, isBgRGB: () => entry?.bg !== undefined,
              getFgColor: () => 0, getBgColor: () => entry?.bg ?? 0,
            }),
          };
        },
      });

      // Top bar on row 0 + wrapped 4-row pinned prompt (rows 1–4, shared bg) + composer at row 18
      const wrappedHeader = mockScreen(24, {
        0: { text: "                                             ‹" },
        1: { text: "› wrapped prompt line 1", bg: 0x3c3c3c },
        2: { text: "  wrapped prompt line 2", bg: 0x3c3c3c },
        3: { text: "  wrapped prompt line 3", bg: 0x3c3c3c },
        4: { text: "  wrapped prompt line 4", bg: 0x3c3c3c },
        18: { text: "› Ask Codex to do anything" },
      });
      const wrappedRow = codexTranscriptRow(24, wrappedHeader);
      expect(wrappedRow).not.toBeNull();
      expect(wrappedRow!).toBeGreaterThanOrEqual(5);
      expect(wrappedRow!).toBeLessThan(18);

      // Tall 12-line multiline draft puts composer prompt at row 9 on a 24-row screen
      const tallDraft = mockScreen(24, {
        0: { text: "                                             ‹" },
        1: { text: "› pinned user prompt", bg: 0x3c3c3c },
        9: { text: "› multiline draft line 1" },
      });
      const draftRow = codexTranscriptRow(24, tallDraft);
      expect(draftRow).not.toBeNull();
      expect(draftRow!).toBeGreaterThanOrEqual(2);
      expect(draftRow!).toBeLessThan(9);

      // Real Codex Ultra fixture (40-col screen with `» Ask Codex to do anything` at row 11, rows 0..10 transcript)
      const ultraLines = readFileSync(new URL("../../../host/fixtures/input-rows/codex-0.167.0/composer-ultra-empty-40.txt", import.meta.url), "utf8").split("\n");
      const ultraRecord: Record<number, { text: string }> = {};
      ultraLines.forEach((text, i) => { ultraRecord[i] = { text }; });
      const ultraComposerRow = ultraLines.findIndex((line) => line.startsWith("» "));
      expect(ultraComposerRow).toBeGreaterThan(2);
      const ultraRow = codexTranscriptRow(40, mockScreen(40, ultraRecord));
      expect(ultraRow).not.toBeNull();
      expect(ultraRow!).toBeGreaterThanOrEqual(1);
      expect(ultraRow!).toBeLessThan(ultraComposerRow);

      // Markdown blockquotes (`> quote`) and numbered picker rows (`› 1.` over a picker hint) must not masquerade as the composer
      const markdownTranscript = mockScreen(24, {
        0: { text: "‹" },
        1: { text: "› pinned user prompt", bg: 0x3c3c3c },
        5: { text: "> quoted markdown text" },
        12: { text: "› 1. First choice" },
        19: { text: "› Ask Codex to do anything" },
      });
      const mdRow = codexTranscriptRow(24, markdownTranscript);
      expect(mdRow).not.toBeNull();
      expect(mdRow!).toBeGreaterThanOrEqual(2);
      expect(mdRow!).toBeLessThan(19);

      // A numbered picker over `enter select · esc back` is skipped rather than treated as the composer
      const numberedPicker = mockScreen(24, {
        0: { text: "‹" },
        1: { text: "› pinned user prompt", bg: 0x3c3c3c },
        12: { text: "› 1. Allow once" },
        14: { text: "  enter select · esc back" },
      });
      expect(codexTranscriptRow(24, numberedPicker)).toBe(9);

      // A real numbered draft in the composer (`› 1. ...` with model/footer below, no picker hint) IS recognized as the composer
      const numberedDraft = mockScreen(24, {
        0: { text: "‹" },
        1: { text: "› pinned user prompt", bg: 0x3c3c3c },
        9: { text: "› 1. First step in draft" },
        10: { text: "  2. Second step in draft" },
        22: { text: "  GPT-6.3-Astra · Context 95% left" },
        23: { text: "  ← for agents · ? for shortcuts" },
      });
      const numberedDraftRow = codexTranscriptRow(24, numberedDraft);
      expect(numberedDraftRow).not.toBeNull();
      expect(numberedDraftRow!).toBeGreaterThanOrEqual(2);
      expect(numberedDraftRow!).toBeLessThan(9);

      // No-transcript screen: wrapped header meets composer with zero rows between
      const noTranscript = mockScreen(10, {
        0: { text: "‹" },
        1: { text: "› pinned line 1", bg: 0x3c3c3c },
        2: { text: "  pinned line 2", bg: 0x3c3c3c },
        3: { text: "› composer filling remaining rows" },
      });
      expect(codexTranscriptRow(10, noTranscript)).toBeNull();
    });

    it("clears a 2-row top bar + pinned prompt header and stays inside the transcript on a real Codex screen and fling", async () => {
      const { screen, receivePty, inputs } = await fullscreen("codex");
      // Draw a Codex 0.179-style screen: row 1 top bar, row 2 pinned prompt with bg, rows 3–5 transcript, row 6 composer.
      await receivePty("\x1b[1;37H‹\x1b[2;1H\x1b[48;2;60;60;60m› pinned prompt   \x1b[0m\x1b[3;1Hline A\x1b[4;1Hline B\x1b[5;1Hline C\x1b[6;1H› Ask Codex");
      // Simulate an adopted/scrolled host shifting .xterm-screen above the viewport top.
      const rect = screen.getBoundingClientRect();
      spies.push(spyOn(screen, "getBoundingClientRect").mockReturnValue({
        left: rect.left, right: rect.right, width: rect.width, height: rect.height, x: rect.x,
        top: rect.top - 120, bottom: rect.bottom - 120, y: rect.y - 120, toJSON: () => ({}),
      } as DOMRect));
      const start = at(4, 4), end = at(4, 8);
      dispatchTouch(screen, "touchstart", start.clientX, start.clientY, 100);
      dispatchTouch(screen, "touchmove", end.clientX, end.clientY, 125);
      dispatchTouch(screen, "touchend", end.clientX, end.clientY, 130);
      flushRaf();
      const reports = inputs().split("\x1b[<64;").slice(1).map((part) => Number(part.match(/^\d+;(\d+)M/)?.[1]));
      expect(reports.length).toBeGreaterThanOrEqual(4);
      for (const row of reports) {
        expect(row).toBeGreaterThanOrEqual(3);
        expect(row).toBeLessThanOrEqual(5);
      }
    });

    it("drops synthetic Codex wheels when the visible grid has no transcript row between header and composer", async () => {
      const { receivePty, swipe } = await fullscreen("codex");
      // Fill rows 1–2 with header and start composer immediately at row 3.
      await receivePty("\x1b[1;1H‹\x1b[2;1H\x1b[48;2;60;60;60m› pinned prompt\x1b[0m\x1b[3;1H› multiline draft");
      expect(swipe(8)).toBe("");
    });

    it("recomputes the Codex transcript row as queued touch wheels emit after a composer redraw", async () => {
      const { screen, receivePty, inputs } = await fullscreen("codex");
      // Start with transcript on rows 3–8 (0-indexed 2..7) and composer at row 9 (1-indexed midpoint row 5).
      await receivePty("\x1b[1;1H‹\x1b[2;1H\x1b[48;2;60;60;60m› pinned prompt\x1b[0m\x1b[3;1Hline A\x1b[9;1H› Ask Codex");
      // Swipe 10 rows so TouchWheelPacer emits 6 reports on the first frame and queues 4 for the next.
      const start = at(4, 1), end = at(4, 11);
      dispatchTouch(screen, "touchstart", start.clientX, start.clientY, 100);
      dispatchTouch(screen, "touchmove", end.clientX, end.clientY, 180);
      dispatchTouch(screen, "touchend", end.clientX, end.clientY, 260);
      flushRaf();
      const beforeRedraw = inputs().split("\x1b[<64;").slice(1).map((part) => Number(part.match(/^\d+;(\d+)M/)?.[1]));
      expect(beforeRedraw.length).toBe(6);
      for (const row of beforeRedraw) expect(row).toBe(5);

      // Before the queued tail drains, Codex expands its composer up to row 5 (leaving rows 3–4, midpoint row 3).
      await receivePty("\x1b[2J\x1b[1;1H‹\x1b[2;1H\x1b[48;2;60;60;60m› pinned prompt\x1b[0m\x1b[3;1Hline A\x1b[5;1H› expanded draft");
      flushRaf();
      const allReports = inputs().split("\x1b[<64;").slice(1).map((part) => Number(part.match(/^\d+;(\d+)M/)?.[1]));
      const tailReports = allReports.slice(beforeRedraw.length);
      expect(tailReports.length).toBe(4);
      for (const row of tailReports) expect(row).toBe(3);
    });

    for (const { gesture, row, move, lift, reconnectBeforeLift } of [
      { gesture: "swipe", row: 8, move: 200, lift: 300, reconnectBeforeLift: false },
      { gesture: "flick", row: 8, move: 120, lift: 125, reconnectBeforeLift: false },
      { gesture: "partial step", row: 6, move: 200, lift: 300, reconnectBeforeLift: true },
    ]) {
      it(`does not replay a disconnected ${gesture} when the pane reconnects before the next frame`, async () => {
        const { screen, ws, socket } = await fullscreen("claude", "herdr");
        let now = performance.now();
        spies.push(spyOn(performance, "now").mockImplementation(() => now));
        ws.lose();
        const start = at(4, 4), end = at(4, row);
        dispatchTouch(screen, "touchstart", start.clientX, start.clientY, 100);
        dispatchTouch(screen, "touchmove", end.clientX, end.clientY, move);
        if (!reconnectBeforeLift) dispatchTouch(screen, "touchend", end.clientX, end.clientY, lift);

        socket.wake();
        const next = FakeSocket.all.at(-1)!;
        next.open();
        next.receive({ type: "features", features: ["input-receipt"] });
        next.receive({ type: "input-ready", pane_id: PANE, ready: true });
        expect(socket.canInput(PANE)).toBe(true);
        if (reconnectBeforeLift) dispatchTouch(screen, "touchend", end.clientX, end.clientY, lift);
        now += 25;
        flushRaf();
        flushRaf();
        expect(next.sent.filter(frame => frame.type === "input")).toEqual([]);
      });
    }

    it("ignores the first wheel delta after a touch began without input readiness", async () => {
      const { screen, ws, inputs } = await fullscreen("claude", "herdr");
      const start = at(4, 4), end = at(4, 8);
      ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
      dispatchTouch(screen, "touchstart", start.clientX, start.clientY, 100);
      ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      dispatchTouch(screen, "touchmove", end.clientX, end.clientY, 200);
      dispatchTouch(screen, "touchend", end.clientX, end.clientY, 300);
      flushRaf();
      expect(inputs()).toBe("");
    });

    it("keeps all four rows of travel when a swipe reaches the Codex composer", async () => {
      const { swipe } = await fullscreen("codex");
      expect(transcriptWheels(64)).toContain(swipe(8));
    });

    it("keeps all four rows of travel when a swipe reaches the pinned Codex prompt", async () => {
      const { swipe } = await fullscreen("codex");
      expect(transcriptWheels(65)).toContain(swipe(0));
    });

    it("sends one report per row when herdr has no history and forwards the swipe to Codex", async () => {
      const { swipe } = await fullscreen("codex", "empty");
      expect(transcriptWheels(64)).toContain(swipe(8));
    });

    it("keeps herdr's three-row steps when it scrolls an inline Codex pane", async () => {
      const { swipe } = await fullscreen("codex", "herdr");
      expect(swipe(8)).toBe("\x1b[<64;5;9M");
    });

    it("keeps the finger's coordinates for Claude Code", async () => {
      const { swipe } = await fullscreen("claude");
      expect(swipe(8)).toBe("\x1b[<64;5;9M".repeat(4));
    });

    it("keeps the pointer's coordinates for a real Codex wheel", async () => {
      const { screen, inputs } = await fullscreen("codex");
      screen.dispatchEvent(trusted(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaMode: 1, deltaY: -1, ...at(4, 8) })));
      expect(inputs()).toBe("\x1b[<64;5;9M".repeat(3));
    });
  });

  describe("touch selection", () => {
    /** A long press on "hello world"'s first cell, its hold run as its timer would, a drag to its fifth, and the lift. */
    async function pressAndDrag() {
      const quotes: (TerminalSelectionOffer | null)[] = [];
      const handles: unknown[] = [];
      const holds: (() => void)[] = [];
      const window = page().window;
      const setTimeout = window.setTimeout.bind(window);
      spies.push(spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
        if (ms !== 450) return setTimeout(run, ms);
        holds.push(run);
        return -holds.length;
      }) as typeof window.setTimeout));
      const noteClipboard = mock((_note: string): void => {});
      const mounted = await mountTerminal({
        deps: {
          setSelectionQuote: (value) => { quotes.push(typeof value === "function" ? value(quotes.at(-1) ?? null) : value); },
          setTouchHandles: (value) => { handles.push(value); },
          noteClipboard,
        },
      });
      await mounted.receivePty("hello world");
      dispatchTouch(mounted.screen, "touchstart", at(0, 0).clientX, at(0, 0).clientY, 100);
      expect(holds.length).toBe(1);
      holds[0]!();
      expect(terminalScreen(mounted.term).hasSelection()).toBe(true);
      expect(quotes.at(-1)).toBeNull();
      dispatchTouch(mounted.screen, "touchmove", at(4, 0).clientX, at(4, 0).clientY, 120);
      dispatchTouch(mounted.screen, "touchend", at(4, 0).clientX, at(4, 0).clientY, 140);
      return { ...mounted, quotes, handles, noteClipboard };
    }

    it("a long press selects, a drag extends it, and the lift offers the selection to quote or copy", async () => {
      spies.push(spyOn(herdrUi, "copyOnSelect").mockReturnValue(false));
      const { quotes, term } = await pressAndDrag();
      expect(terminalScreen(term).getSelection()).toBe("hello");
      expect(quotes.at(-1)).toEqual({ pane: PANE, text: "hello", range: null, action: "copy" });
    });

    it("the lift copies the selection where herdr copies on select", async () => {
      spies.push(spyOn(herdrUi, "copyOnSelect").mockReturnValue(true));
      const copied = Promise.resolve(true);
      const copy = spyOn(clipboard, "copyText").mockReturnValue(copied);
      spies.push(copy);
      const { noteClipboard } = await pressAndDrag();
      expect(copy.mock.calls).toEqual([["hello"]]);
      await copied;
      expect(noteClipboard).toHaveBeenCalledTimes(1);
    });

    it("a handle drag moves the selection's end, and a cancel clears it", async () => {
      spies.push(spyOn(herdrUi, "copyOnSelect").mockReturnValue(false));
      const { deps, quotes, handles, term } = await pressAndDrag();
      const drag = deps.touchHandleDragRef.current!;
      drag("end", "start");
      drag("end", "move", at(10, 0));
      drag("end", "end");
      expect(terminalScreen(term).getSelection()).toBe("hello world");
      expect(quotes.at(-1)).toEqual({ pane: PANE, text: "hello world", range: null, action: "copy" });
      deps.cancelTouchRef.current();
      expect(terminalScreen(term).hasSelection()).toBe(false);
      expect(handles.at(-1)).toBeNull();
      expect(quotes.at(-1)).toBeNull();
    });

    it("keeps tracking drag and lift even when the touched row node detaches mid-gesture", async () => {
      spies.push(spyOn(herdrUi, "copyOnSelect").mockReturnValue(false));
      const quotes: (TerminalSelectionOffer | null)[] = [];
      const holds: (() => void)[] = [];
      const window = page().window;
      const setTimeout = window.setTimeout.bind(window);
      spies.push(spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
        if (ms !== 450) return setTimeout(run, ms);
        holds.push(run);
        return -holds.length;
      }) as typeof window.setTimeout));
      const mounted = await mountTerminal({
        deps: {
          setSelectionQuote: (value) => { quotes.push(typeof value === "function" ? value(quotes.at(-1) ?? null) : value); },
        },
      });
      await mounted.receivePty("hello world");
      const child = document.createElement("span");
      mounted.screen.appendChild(child);
      dispatchTouch(child, "touchstart", at(0, 0).clientX, at(0, 0).clientY, 100);
      expect(holds.length).toBe(1);
      holds[0]!();
      // Simulate streaming output replacing/detaching the node that received touchstart
      child.remove();
      dispatchTouch(child, "touchmove", at(10, 0).clientX, at(10, 0).clientY, 120);
      dispatchTouch(child, "touchend", at(10, 0).clientX, at(10, 0).clientY, 140);
      expect(terminalScreen(mounted.term).getSelection()).toBe("hello world");
      expect(quotes.at(-1)).toEqual({ pane: PANE, text: "hello world", range: null, action: "copy" });
    });
  });

  describe("mouse selection", () => {
    it("a drag over a program that reads the mouse selects as Shift does, and quotes herdr's own text for the range", async () => {
      spies.push(spyOn(herdrUi, "copyOnSelect").mockReturnValue(false));
      const scroll = Promise.resolve({ offset_from_bottom: 0, max_offset_from_bottom: 40 } as Awaited<ReturnType<typeof api.fetchPaneScroll>>);
      const readScroll = spyOn(api, "fetchPaneScroll").mockReturnValue(scroll);
      const readSelection = spyOn(api, "fetchPaneSelection").mockResolvedValue("hello from herdr");
      spies.push(readScroll, readSelection);
      const quotes: (TerminalSelectionOffer | null)[] = [];
      const fromHerdr = waitFor<TerminalSelectionOffer>();
      const { screen, term, receivePty } = await mountTerminal({
        deps: {
          setSelectionQuote: (value) => {
            const quote = typeof value === "function" ? value(quotes.at(-1) ?? null) : value;
            quotes.push(quote);
            if (quote?.text === "hello from herdr") fromHerdr.resolve(quote);
          },
        },
      });
      await receivePty("\x1b[?1000;1006hhello world");
      const down = mouse("mousedown", at(0, 0), 1);
      screen.dispatchEvent(down);
      expect(down.shiftKey).toBe(true);
      expect(readScroll.mock.calls).toEqual([[PANE, "local"]]);
      await scroll;
      window.dispatchEvent(mouse("mousemove", at(4, 0), 1));
      // the selection the terminal's own drag makes
      term.select(0, 0, 5);
      window.dispatchEvent(mouse("mouseup", at(4, 0), 0));
      expect(quotes.at(-1)).toEqual({ pane: PANE, text: "hello", range: null });
      expect(await fromHerdr.promise).toEqual({ pane: PANE, text: "hello from herdr", range: { start: 40, end: 40 } });
      expect(readSelection.mock.calls).toEqual([[PANE, { row: 40, col: 0 }, { row: 40, col: 4 }, "local"]]);
    });

    it("a press with no program reading the mouse is not forced into a selection", async () => {
      const { screen, receivePty } = await mountTerminal();
      await receivePty("hello world");
      const down = mouse("mousedown", at(0, 0), 1);
      screen.dispatchEvent(down);
      expect(down.shiftKey).toBe(false);
    });

    it("a drag in Codex is Codex's own, and letting go says how to copy it", async () => {
      const noteClipboard = mock((_note: string): void => {});
      const { screen, term, receivePty } = await mountTerminal({ deps: { agentRef: { current: "codex" }, codexDragRef: { current: true }, noteClipboard } });
      await receivePty("\x1b[?1000;1006hhello world");
      term.select(0, 0, 3);
      const down = mouse("mousedown", at(0, 0), 1);
      screen.dispatchEvent(down);
      expect(down.shiftKey).toBe(false);
      expect(terminalScreen(term).hasSelection()).toBe(false);
      window.dispatchEvent(mouse("mouseup", at(0, 0), 0));
      expect(noteClipboard).toHaveBeenCalledTimes(0);
      screen.dispatchEvent(mouse("mousedown", at(0, 0), 1));
      window.dispatchEvent(mouse("mousemove", at(5, 0), 1));
      window.dispatchEvent(mouse("mouseup", at(5, 0), 0));
      expect(noteClipboard).toHaveBeenCalledTimes(1);
    });
  });

  describe("typing", () => {
    describe("Codex direct typing", () => {
      async function codex() {
        const { term, ws, deps, receivePty } = await mountTerminal({ deps: { agentRef: { current: "codex" } } });
        const field = term.textarea!;
        const enter = (shiftKey = false, isComposing = false, code = 13) => {
          const event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", shiftKey, isComposing, bubbles: true, cancelable: true });
          Object.defineProperties(event, { keyCode: { value: code }, isComposing: { value: isComposing } });
          field.dispatchEvent(event);
        };
        const compose = (data: string) => {
          field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          field.value = data;
          const update = new CompositionEvent("compositionupdate", { bubbles: true });
          Object.defineProperty(update, "data", { value: data });
          field.dispatchEvent(update);
        };
        const inputs = () => ws.sent.filter(frame => frame.type === "input" && !frame.automatic).map(frame => frame.text);
        return { term, ws, deps, receivePty, enter, compose, inputs };
      }

      it("ends a keyboard word before Enter and sends the next key after it without waiting", async () => {
        const { term, receivePty, enter, compose, inputs } = await codex();
        await receivePty("\x1b[?2004h");
        compose("해줘");
        enter(false, true);
        term.input("x");
        term.input("abc");
        enter();
        expect(inputs()).toEqual(["\x1b[200~해줘\x1b[201~", "\r", "x", "\x1b[200~abc\x1b[201~", "\r"]);
      });

      it("inserts a literal newline with Shift+Enter during a composition, leaving normal Shift+Enter alone", async () => {
        const { receivePty, enter, compose, inputs } = await codex();
        await receivePty("\x1b[?2004h");
        compose("줘");
        enter(true, true, 229);
        expect(inputs()).toEqual([]);
        enter(true, true);
        enter(true);
        expect(inputs()).toEqual(["줘", "\x1b[200~\r\x1b[201~", "\x1b\r"]);
      });

      it("separates rapidly committed syllables but not ordinary typing or single ASCII keys", async () => {
        const { term, receivePty, enter, inputs } = await codex();
        await receivePty("\x1b[?2004h");
        let now = performance.now();
        spies.push(spyOn(performance, "now").mockImplementation(() => now));
        term.input("해");
        now += 5;
        term.input("줘");
        enter();
        term.input("다");
        now += 80;
        term.input("음");
        term.input("x");
        term.input("y");
        expect(inputs()).toEqual(["해", "\x1b[200~줘\x1b[201~", "\r", "다", "음", "x", "y"]);
      });

      it("does not join syllables across a change of input readiness or terminal", async () => {
        const { term, ws, receivePty, inputs, deps } = await codex();
        await receivePty("\x1b[?2004h");
        spies.push(spyOn(performance, "now").mockReturnValue(performance.now()));
        term.input("해");
        await act(async () => {
          ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
          ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
        });
        term.input("줘");
        deps.outputTargetRef.current = JSON.stringify([PANE, "replacement"]);
        term.input("다");
        expect(inputs()).toEqual(["해", "줘", "다"]);
      });

      it("retains the original word while offline and never sends the draft on reconnect", async () => {
        let draft = EMPTY_DRAFT;
        const { term, ws, receivePty } = await mountTerminal({ deps: {
          agentRef: { current: "codex" },
          setDraft: (update) => { draft = typeof update === "function" ? update(draft) : update; },
        } });
        await receivePty("\x1b[?2004h");
        await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: false }); });
        term.input("해줘");
        term.input("\r");
        await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: true }); });
        expect(draft).toEqual(applyToDraft(EMPTY_DRAFT, "해줘\r"));
        expect(ws.sent.filter(frame => frame.type === "input")).toEqual([]);
      });

      it.each(["unchanged", "mode", "agent", "terminal", "masked"])("rechecks a delayed literal newline on resume (%s)", async (change) => {
        let notice!: Parameters<HerdrSocket["onCarrier"]>[0];
        spies.push(spyOn(HerdrSocket.prototype, "onCarrier").mockImplementation((listener) => {
          notice = listener;
          return () => {};
        }));
        const { deps, ws, receivePty, enter, inputs } = await codex();
        await receivePty("\x1b[?2004h");
        ws.readyState = FakeSocket.CLOSING;
        notice({ state: "provisional", attempt: 1, deadline: 1000, now: () => 1 });
        enter(true, true);
        expect(inputs()).toEqual([]);
        if (change === "mode") await receivePty("\x1b[?2004l");
        if (change === "agent") deps.agentRef.current = null;
        if (change === "terminal") deps.outputTargetRef.current = JSON.stringify([PANE, "replacement"]);
        if (change === "masked") deps.secretRef.current = "Password:";
        ws.readyState = FakeSocket.OPEN;
        notice({ state: "proven", attempt: 1 });
        expect(inputs()).toEqual(change === "unchanged" ? ["\x1b[200~\r\x1b[201~"] : []);
      });

      it("leaves other programs, mirrors, secret input, real pastes and controls alone", async () => {
        const { term, deps, receivePty, inputs, enter } = await codex();
        term.input("모드");
        enter(true, true);
        await receivePty("\x1b[?2004h");
        deps.agentRef.current = "claude";
        term.input("다른");
        deps.agentRef.current = null;
        term.input("셸에서");
        deps.agentRef.current = "codex";
        deps.mirroredRef.current = true;
        term.input("미러");
        deps.mirroredRef.current = false;
        deps.secretRef.current = "Password:";
        term.input("secret");
        enter(true, true);
        deps.secretRef.current = null;
        term.paste("one\ntwo");
        term.input("\x01");
        term.input("/help");
        expect(inputs()).toEqual(["모드", "\r", "다른", "셸에서", "미러", "secret", "\r", "\x1b[200~one\rtwo\x1b[201~", "\x01", "/help"]);
      });
    });

    it("a key under the key bar's Ctrl goes as its chord, and letting go of it spends the modifier", async () => {
      const ctrl = { ...NO_STICKY_MODIFIERS, ctrl: true };
      const consumeModifiers = mock((): void => {});
      const { term, ws } = await mountTerminal({ deps: { modifiersRef: { current: ctrl }, consumeModifiers } });
      const chord = terminalChord("c", ctrl)!;
      const keys = sentFrame(ws, (frame) => frame.type === "keys");
      term.textarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC", bubbles: true, cancelable: true }));
      // numbered for its receipt: this socket has not heard what the bridge takes yet (keys-receipt)
      expect(await keys).toEqual({ type: "keys", pane_id: PANE, keys: [chord], id: 1 });
      expect(consumeModifiers).toHaveBeenCalledTimes(0);
      term.textarea!.dispatchEvent(new KeyboardEvent("keyup", { key: "c", code: "KeyC", bubbles: true, cancelable: true }));
      expect(consumeModifiers).toHaveBeenCalledTimes(1);
    });

    it("Shift+Enter goes as the newline chord", async () => {
      const { term, ws } = await mountTerminal();
      const enter = sentFrame(ws, (frame) => frame.type === "input");
      const key = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", shiftKey: true, bubbles: true, cancelable: true });
      // the encoder reads the legacy keyCode, which happy-dom leaves at 0
      Object.defineProperty(key, "keyCode", { value: 13 });
      term.textarea!.dispatchEvent(key);
      expect((await enter).text).toBe("\x1b\r");
    });

    it.each([
      ["claude", "\x1b[13;5u"],
      [null, "\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_"],
    ])("Ctrl+Enter on Herdr 1's Windows control session goes in the form its program reads (%s)", async (agent, bytes) => {
      const { term, ws } = await mountTerminal({ deps: { agentRef: { current: agent } } });
      await act(async () => { ws.receive({ type: "pane-geometry", pane_id: PANE, cols: 120, rows: 30, fixed: false, windows_fit: true }); });
      const enter = sentFrame(ws, (frame) => frame.type === "input");
      const key = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(key, "keyCode", { value: 13 });
      term.textarea!.dispatchEvent(key);
      expect((await enter).text).toBe(bytes);
    });

    it("typing the pane cannot take is held in the draft, and what follows joins it", async () => {
      let draft: InputDraft = EMPTY_DRAFT;
      const draftHeldForRef = { current: null as string | null };
      const { term, ws } = await mountTerminal({
        deps: { draftHeldForRef, setDraft: (value) => { draft = typeof value === "function" ? value(draft) : value; } },
      });
      await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: false }); });
      const sent = ws.sent.length;
      term.input("q");
      expect(draft).toEqual(applyToDraft(EMPTY_DRAFT, "q"));
      expect(draftHeldForRef.current).toBe(PANE);
      await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: true }); });
      term.input("w");
      expect(draft).toEqual(applyToDraft(EMPTY_DRAFT, "qw"));
      expect(ws.sent.slice(sent).filter((frame) => frame.type === "input" || frame.type === "keys")).toEqual([]);
    });

    it("a Korean letter typed under the key bar's Ctrl is refused, and nothing is sent", async () => {
      const setInputError = mock((_error: unknown): void => {});
      const { term, ws } = await mountTerminal({
        coarse: true,
        deps: { modifiersRef: { current: { ...NO_STICKY_MODIFIERS, ctrl: true } }, setInputError },
      });
      const sent = ws.sent.length;
      term.textarea!.dispatchEvent(new InputEvent("beforeinput", { data: "한", inputType: "insertText", bubbles: true, cancelable: true }));
      term.input("한");
      expect(setInputError).toHaveBeenCalledTimes(1);
      expect(ws.sent.slice(sent).filter((frame) => frame.type === "input" || frame.type === "keys")).toEqual([]);
    });

    it("a single Korean 2-set jamo typed under the key bar's Ctrl sends its QWERTY chord and spends the modifier", async () => {
      const consumeModifiers = mock((): void => {});
      const setInputError = mock((_error: unknown): void => {});
      const { term, ws } = await mountTerminal({
        coarse: true,
        deps: { modifiersRef: { current: { ...NO_STICKY_MODIFIERS, ctrl: true } }, consumeModifiers, setInputError },
      });
      const keys = sentFrame(ws, (frame) => frame.type === "keys");
      term.textarea!.dispatchEvent(new InputEvent("beforeinput", { data: "ㅊ", inputType: "insertText", bubbles: true, cancelable: true }));
      term.input("ㅊ");
      expect(await keys).toEqual({ type: "keys", pane_id: PANE, keys: ["ctrl+c"], id: 1 });
      expect(consumeModifiers).toHaveBeenCalledTimes(1);
      expect(setInputError).toHaveBeenCalledTimes(0);
    });

    it("offers a one-tap copy fallback when an OSC 52 clipboard write is blocked by the browser", async () => {
      const offers: [string, string][] = [];
      spies.push(spyOn(clipboard, "writeOsc52Clipboard").mockReturnValue(Promise.resolve(false)));
      const { receivePty } = await mountTerminal({
        deps: {
          osc52AllowedRef: { current: true },
          offerClipboardCopy: (pane, text) => { offers.push([pane, text]); },
        },
      });
      const encoded = Buffer.from("hello from osc52").toString("base64");
      await receivePty(`\x1b]52;c;${encoded}\x07`);
      await Promise.resolve();
      expect(offers).toEqual([[PANE, "hello from osc52"]]);
    });

    it("holds a phone paste through the final Enter until the user confirms once", async () => {
      const offers: TerminalPasteReview[] = [];
      const { deps, ws, term, receivePty } = await mountTerminal({ coarse: true, deps: { reviewPaste: (offer) => offers.push(offer) } });
      const inputs = () => ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text);
      const paste = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(paste, "clipboardData", { value: { getData: () => "echo 한글\n" } });
      term.textarea!.dispatchEvent(paste);
      expect(inputs()).toEqual([]);
      expect(paste.defaultPrevented).toBe(true);
      expect(offers).toHaveLength(1);
      offers[0]!.confirm();
      offers[0]!.confirm();
      expect(inputs()).toEqual(["echo 한글\r"]);
      deps.gridPasteRef.current("alpha\r\nbeta");
      expect(inputs()).toEqual(["echo 한글\r"]);
      expect(offers).toHaveLength(2);
      offers[1]!.confirm();
      expect(inputs()).toEqual(["echo 한글\r", "alpha\rbeta"]);
      deps.gridPasteRef.current("single");
      await receivePty("\x1b[?2004h");
      deps.gridPasteRef.current("line\n");
      expect(inputs().slice(2)).toEqual(["single", "\x1b[200~line\r\x1b[201~"]);
      expect(offers).toHaveLength(2);
    });

    it("reviews a phone keyboard clipboard containing just a line break", async () => {
      const offers: TerminalPasteReview[] = [];
      const { term, ws } = await mountTerminal({ coarse: true, deps: { reviewPaste: (offer) => offers.push(offer) } });
      const field = term.textarea!;
      const before = new InputEvent("beforeinput", { inputType: "insertText", data: "\n", bubbles: true, cancelable: true });
      field.dispatchEvent(before);
      expect(before.defaultPrevented).toBe(true);
      field.value = "\n";
      field.dispatchEvent(new InputEvent("input", { inputType: "insertText", data: "\r", bubbles: true }));
      expect(field.value).toBe("");
      expect(offers.map(({ text }) => text)).toEqual(["\n", "\r"]);
      expect(ws.sent.filter((frame) => frame.type === "input")).toEqual([]);
      offers[1]!.confirm();
      expect(ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text)).toEqual(["\r"]);
    });

    it("leaves a phone Enter with the keyboard without exempting a later paste", async () => {
      const offers: TerminalPasteReview[] = [];
      const { term, ws } = await mountTerminal({ coarse: true, deps: { reviewPaste: (offer) => offers.push(offer) } });
      const field = term.textarea!;
      const down = (key: string, code: string, keyCode: number, isComposing = false) => {
        const event = new KeyboardEvent("keydown", { key, code, isComposing, bubbles: true, cancelable: true });
        Object.defineProperty(event, "keyCode", { value: keyCode });
        field.dispatchEvent(event);
      };
      const insert = (inputType = "insertText") => field.dispatchEvent(
        new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true, data: "\n" }),
      );
      down("Enter", "Enter", 13);
      expect(ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text)).toEqual(["\r"]);
      field.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
      expect(insert()).toBe(false);
      down("Enter", "", 229);
      expect(insert()).toBe(true);
      expect(insert("insertFromPaste")).toBe(false);
      down("Unidentified", "NumpadEnter", 229);
      expect(insert()).toBe(true);
      down("Process", "", 229, true);
      expect(insert()).toBe(true);
      field.dispatchEvent(new Event("blur"));
      expect(insert()).toBe(false);
      expect(offers.map(({ text }) => text)).toEqual(["\n", "\n", "\n"]);
    });

    it("keeps keyboard clipboard insertions out of the input buffer when there was no paste event", async () => {
      const offers: TerminalPasteReview[] = [];
      const { term, ws, deps } = await mountTerminal({ coarse: true, deps: { reviewPaste: (offer) => offers.push(offer) } });
      const field = term.textarea!;
      const before = (data: string, cancelable: boolean) => field.dispatchEvent(
        new InputEvent("beforeinput", { inputType: "insertText", bubbles: true, cancelable, data }),
      );
      const key = { key: "a\nb", keyCode: 0, bubbles: true, cancelable: true };
      field.dispatchEvent(new KeyboardEvent("keydown", key));
      const press = new KeyboardEvent("keypress", key);
      Object.defineProperty(press, "charCode", { value: 97 });
      field.dispatchEvent(press);
      expect(before("a\nb", true)).toBe(false);
      field.dispatchEvent(new KeyboardEvent("keyup", key));
      field.value = "cmd\n";
      field.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true, data: field.value }));
      expect(field.value).toBe("");
      before("x\ny", false);
      for (const data of ["x", null, "y"]) {
        field.value = "x\ny";
        field.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true, data }));
      }
      expect(field.value).toBe("");
      deps.gridPasteRef.current("run\x1b[A\n");
      deps.gridPasteRef.current("echo first\n\techo second");
      deps.gridPasteRef.current("echo \u202etext\n");
      deps.gridPasteRef.current("echo \u2066text\u2069\n");
      expect(offers.map((offer) => offer.text)).toEqual(["a\nb", "cmd\n", "x\ny"]);
      expect(ws.sent.filter((frame) => frame.type === "input")).toEqual([]);
    });

    it("discards a paste superseded by new typing and leaves desktop paste direct", async () => {
      const offers: TerminalPasteReview[] = [];
      const { deps, ws, term } = await mountTerminal({ coarse: true, deps: { reviewPaste: (offer) => offers.push(offer) } });
      deps.gridPasteRef.current("one\ntwo");
      term.input("x");
      offers[0]!.confirm();
      deps.coarseRef.current = false;
      deps.gridPasteRef.current("a\nb");
      expect(offers).toHaveLength(1);
      expect(ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text)).toEqual(["x", "a\rb"]);
    });

    it("never sends a reviewed paste after the input lease changed or the prompt became private", async () => {
      const offers: TerminalPasteReview[] = [];
      const { deps, ws, receivePty } = await mountTerminal({ coarse: true, deps: { reviewPaste: (offer) => offers.push(offer) } });
      deps.gridPasteRef.current("a\r");
      await act(async () => {
        ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
        ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      });
      offers[0]!.confirm();
      deps.gridPasteRef.current("b\n");
      await receivePty("\x1b[?2004h");
      offers[1]!.confirm();
      await receivePty("\x1b[?2004l");
      deps.gridPasteRef.current("c\n");
      deps.secretRef.current = "Password";
      offers[2]!.confirm();
      expect(ws.sent.filter((frame) => frame.type === "input")).toEqual([]);
    });

    it("the key bar's Paste types into the grid", async () => {
      const { deps, ws } = await mountTerminal();
      const pasted = sentFrame(ws, (frame) => frame.type === "input");
      expect(deps.gridPasteRef.current("pasted text")).toBe(true);
      expect((await pasted).text).toBe("pasted text");
    });

    function idleClock(start: number, held: (delay: number) => boolean) {
      const clock = holdTimers(held, start);
      spies.push(spyOn(performance, "now").mockImplementation(() => clock.now()));
      return (ms: number) => clock.advance(ms);
    }

    async function takeBackIdlePane() {
      const advance = idleClock(10_000, ms => ms === IDLE_RELEASE_MS || ms === RESUME_HOLD_HINT_MS || ms === 5_000);
      const traceCalls: Array<[string, Record<string, unknown>, boolean]> = [];
      spies.push(spyOn(HerdrSocket.prototype, "recordResumeHold").mockImplementation((kind, detail, incident) => {
        traceCalls.push([kind, detail ?? {}, incident ?? false]);
      }));
      const releasedRef = { current: false };
      const watchingRef = { current: false };
      const resumeHeldEvents: boolean[] = [];
      let draft = EMPTY_DRAFT;
      const { host, term, ws } = await mountTerminal({
        deps: {
          releaseAwayRef: { current: true },
          idleReleaseRef: { current: true },
          releasedRef,
          watchingRef,
          setReleased: (next) => { releasedRef.current = next; },
          setWatching: (next) => { watchingRef.current = next; },
          setResumeHeld: (held) => { resumeHeldEvents.push(held); },
          setDraft: (next) => { draft = typeof next === "function" ? next(draft) : next; },
        },
      });
      document.body.appendChild(host);
      // Confirm "watch" via snapshot so idle release activates, then re-send input-ready to arm the idle timer.
      await act(async () => {
        ws.receive({
          type: "snapshot",
          snapshot: { protocol: 22, version: "test", agents: [], workspaces: [], tabs: [], panes: [], layouts: [] },
          features: ["input-ready", "input-receipt", "watch"],
        });
        ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
        ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      });
      advance(IDLE_RELEASE_MS);
      expect(releasedRef.current).toBe(true);
      expect(ws.sent.some((frame) => frame.type === "detach" && frame.pane_id === PANE)).toBe(true);

      // First keydown takes the idle pane back and arms the wait list; keys typed before input-ready are held.
      const before = ws.sent.length;
      term.textarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", code: "ArrowLeft", bubbles: true, cancelable: true }));
      expect(releasedRef.current).toBe(false);
      expect(ws.sent.slice(before).some((frame) => frame.type === "attach" && frame.pane_id === PANE)).toBe(true);
      return { term, ws, before, advance, resumeHeldEvents, traceCalls, draft: () => draft };
    }

    it("holds text typed as the socket closes in order with the keys waiting for an idle pane", async () => {
      const { term, ws, draft } = await takeBackIdlePane();
      term.input("a");
      expect(draft().text).toBe("");
      ws.readyState = FakeSocket.CLOSING;
      term.input("b");
      expect(draft().text).toBe("ab");
      ws.lose();
      expect(draft().text).toBe("ab");
      expect(ws.sent.filter(frame => frame.type === "input")).toEqual([]);
    });

    it("records resume_held and resume_released and shows the holding hint only past the grace delay on idle take-back", async () => {
      const { term, ws, before, advance, resumeHeldEvents, traceCalls } = await takeBackIdlePane();
      term.input("\x1b[D");
      term.input("\x1b[D");
      expect(ws.sent.slice(before).filter((frame) => frame.type === "input" || frame.type === "keys")).toEqual([]);
      expect(resumeHeldEvents).toEqual([]);
      expect(traceCalls).toEqual([["resume_held", { pending: 1 }, false]]);

      advance(RESUME_HOLD_HINT_MS - 1);
      expect(resumeHeldEvents).toEqual([]);
      advance(1);
      expect(resumeHeldEvents).toEqual([true]);

      advance(3_000);
      await act(async () => {
        ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      });
      expect(resumeHeldEvents).toEqual([true, false]);
      expect(ws.sent.slice(before).filter((frame) => frame.type === "keys")).toHaveLength(2);
      expect(traceCalls).toEqual([
        ["resume_held", { pending: 1 }, false],
        ["resume_released", { elapsed_ms: RESUME_HOLD_HINT_MS + 3_000, pending: 2, result: "ok" }, true],
      ]);
    });

    it("records resume_held once per unready stretch when typing is retained directly outside the wait list", async () => {
      const traceCalls: Array<[string, Record<string, unknown>, boolean]> = [];
      spies.push(spyOn(HerdrSocket.prototype, "recordResumeHold").mockImplementation((kind, detail, incident) => {
        traceCalls.push([kind, detail ?? {}, incident ?? false]);
      }));
      let draft: InputDraft = EMPTY_DRAFT;
      const draftHeldForRef = { current: null as string | null };
      const { term, ws } = await mountTerminal({
        deps: { draftHeldForRef, setDraft: (value) => { draft = typeof value === "function" ? value(draft) : value; } },
      });
      await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: false }); });
      term.input("a");
      term.input("b");
      expect(traceCalls).toEqual([["resume_held", { pending: 1, result: "refused" }, true]]);
      await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: true }); });
      draft = EMPTY_DRAFT;
      draftHeldForRef.current = null;
      await act(async () => { ws.receive({ type: "input-ready", pane_id: PANE, ready: false }); });
      term.input("c");
      expect(traceCalls).toEqual([
        ["resume_held", { pending: 1, result: "refused" }, true],
        ["resume_held", { pending: 1, result: "refused" }, true],
      ]);
    });

    it("records a fresh resume_held for a second brief offline stretch even when readiness polls miss the gap", async () => {
      const traceCalls: Array<[string, Record<string, unknown>, boolean]> = [];
      spies.push(spyOn(HerdrSocket.prototype, "recordResumeHold").mockImplementation((kind, detail, incident) => {
        traceCalls.push([kind, detail ?? {}, incident ?? false]);
      }));
      let online = true;
      const originalOnLine = Object.getOwnPropertyDescriptor(page().window.navigator, "onLine");
      Object.defineProperty(page().window.navigator, "onLine", { configurable: true, get: () => online });
      const sharedSessions = new MachineSessionRegistry();
      // Connect the shared session first so HerdrSocket's online listener runs before useTerminalMount's onOnline.
      sharedSessions.get("remote-pc").connect();
      try {
        const { term } = await mountTerminal({ deps: { machineId: "remote-pc", machineSessions: sharedSessions } });
        // 1st brief offline stretch (no "ping" feature, so link drops without probing and without a poll).
        online = false;
        term.input("\x1b[D");
        term.input("\x1b[D");
        expect(traceCalls).toEqual([["resume_held", { pending: 1, result: "refused" }, true]]);

        // Link recovers via browser online event before any 1s poll runs; inputWasReady stays true throughout.
        online = true;
        globalThis.window.dispatchEvent(new Event("online"));

        // 2nd brief offline stretch must record its own refused resume_held event.
        online = false;
        term.input("\x1b[D");
        expect(traceCalls).toEqual([
          ["resume_held", { pending: 1, result: "refused" }, true],
          ["resume_held", { pending: 1, result: "refused" }, true],
        ]);
      } finally {
        sharedSessions.closeAll();
        if (originalOnLine) Object.defineProperty(page().window.navigator, "onLine", originalOnLine);
        else Reflect.deleteProperty(page().window.navigator, "onLine");
      }
    });

    it("refreshes idle activity on window focus and does not idle-release before server features confirm watch", async () => {
      const advance = idleClock(20_000, ms => ms > 0 && ms <= IDLE_RELEASE_MS && ms !== 1_000);
      const releasedRef = { current: false };
      const { ws } = await mountTerminal({
        deps: {
          releaseAwayRef: { current: true },
          idleReleaseRef: { current: true },
          releasedRef,
          setReleased: (next) => { releasedRef.current = next; },
        },
      });
      // Before a trusted features/snapshot frame arrives, idleCheck must not release an active pane.
      advance(IDLE_RELEASE_MS);
      expect(releasedRef.current).toBe(false);

      await act(async () => {
        ws.receive({
          type: "snapshot",
          snapshot: { protocol: 22, version: "test", agents: [], workspaces: [], tabs: [], panes: [], layouts: [] },
          features: ["input-ready", "input-receipt", "watch"],
        });
        ws.receive({ type: "input-ready", pane_id: PANE, ready: false });
        ws.receive({ type: "input-ready", pane_id: PANE, ready: true });
      });
      // Advance 8s, then focus returns to the window: idle clock must reset instead of detaching 2s later.
      advance(8_000);
      globalThis.window.dispatchEvent(new Event("focus"));
      advance(4_000);
      expect(releasedRef.current).toBe(false);
      // Full idle window past the focus event still releases as configured for alongside-herdr mode.
      advance(6_000);
      expect(releasedRef.current).toBe(true);
    });
  });
});
