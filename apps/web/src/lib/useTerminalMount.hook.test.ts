import { describe, expect, it, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { act } from "react";
import { SUPPORTED_AGENT_KINDS } from "../../../../packages/protocol/supported-agents.ts";
import { SETTLE_FALLBACK_MS } from "./ghostty/settledCursor.ts";
import { viewRows } from "./terminalScreen.ts";
import { dispatchTouch, PANE, terminalMountHarness, type LayoutBox } from "./useTerminalMount.fixture.ts";
import { predictionStatus } from "./predictionStatus.ts";
import { PTY_ACK_QUIET_MS } from "./ws.ts";
import { beginLayoutResize } from "./resizeHold.ts";

describe("useTerminalMount pane geometry", () => {
  const { mountTerminal, holdTimers } = terminalMountHarness();

  // Coalesce all writes in the burst, even when parsing them takes several turns of a busy event loop.
  function quietAck() {
    const clock = holdTimers(ms => ms === PTY_ACK_QUIET_MS);
    return (frames: readonly { type: string }[]) => {
      clock.advance(PTY_ACK_QUIET_MS - 1);
      expect(frames.some(frame => frame.type === "pty-ack")).toBe(false);
      clock.advance(1);
    };
  }

  it("delivers compressed bytes through the mount and acknowledges the parsed frame before plain echo", async () => {
    const { term, ws, receivePty } = await mountTerminal({ cols: 80, rows: 24 });
    const flushAck = quietAck();
    const write = spyOn(term, "write");
    const data = new TextEncoder().encode("progress\r".repeat(80) + "\x1b[2K한글 ");
    const flow = { stream_id: "stream", offset: data.length };
    try {
      ws.receive({ type: "pty-data", pane_id: PANE, data: "", zstd: Buffer.from(Bun.zstdCompressSync(data)).toString("base64"), flow });
      expect(ws.sent.some((message) => message.type === "pty-ack")).toBe(false);
      await new Promise<void>((resolve) => term.write("", resolve));
      flushAck(ws.sent);
      expect(ws.sent.filter((message) => message.type === "pty-ack")).toEqual([{ type: "pty-ack", pane_id: PANE, ...flow }]);
      await receivePty("$");
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("한글 $");
      expect(write.mock.calls[0]?.[0]).toBeInstanceOf(Uint8Array);
      expect(write.mock.calls[0]?.[0]).toEqual(data);
    } finally {
      write.mockRestore();
    }
  });

  it("parses queued observer output on the old grid and the repaint on the new grid", async () => {
    const { term, ws, deps } = await mountTerminal({ cols: 80, rows: 24, deps: { observeRef: { current: true } } });
    const parsed: number[][] = [];
    const settled: number[] = [];
    deps.onInputRowFrameRef.current = () => settled.push(term.cols);
    await new Promise<void>((resolve) => {
      term.onWriteParsed(() => {
        parsed.push([term.cols, viewRows(term).cursorX]);
        if (parsed.length === 3) resolve();
      });
      ws.receive({ type: "pty-data", pane_id: PANE, data: "\x1b[1;70H" });
      ws.receive({ type: "pty-data", pane_id: PANE, data: "\x1b[1;75H" });
      ws.receive({ type: "pane-geometry", pane_id: PANE, cols: 40, rows: 24 });
      ws.receive({ type: "pty-data", pane_id: PANE, data: "\x1b[1;70H", replay: true });
    });
    expect(parsed).toEqual([[80, 69], [80, 74], [40, 39]]);
    expect(settled).toEqual([40]);
  });

  it.each([80, 100])("settles only fresh output after a queued observer resize and a return or promotion to %d columns", async (cols) => {
    const { term, ws, deps } = await mountTerminal({ cols: 80, rows: 24, deps: { observeRef: { current: true } } });
    const flushAck = quietAck();
    const settled: [number, boolean][] = [];
    deps.onInputRowFrameRef.current = () => settled.push([viewRows(term).cursorX, deps.frameGateRef.current.reflowing]);
    const geometry = (cols: number) => ws.receive({ type: "pane-geometry", pane_id: PANE, cols, rows: 24 });
    const paint = (column: number) => ws.receive({
      type: "pty-data", pane_id: PANE, data: `\x1b[?2026h\x1b[1;${column}H\x1b[?2026l`, flow: { stream_id: "s", offset: column },
    });
    await new Promise<void>((resolve) => {
      let writes = 0;
      term.onWriteParsed(() => { if (++writes === 5) resolve(); });
      paint(1);
      if (cols === 80) {
        paint(2);
        geometry(40);
        paint(3);
      } else {
        geometry(40);
        paint(2);
        paint(3);
        deps.fitRef.current!.fit = () => term.resize(100, 24);
        ws.receive({ type: "role-ack", mode: "interact" });
        expect(term.cols).toBe(100);
      }
      geometry(cols);
      paint(4);
      geometry(cols);
      paint(5);
    });
    flushAck(ws.sent);
    expect(ws.sent.filter(frame => frame.type === "pty-ack").map(frame => frame.offset)).toEqual([5]);
    expect(settled).toEqual([[3, true], [4, false]]);
  });

  it("does not settle old output as a redraw after a local fit and its echo", async () => {
    const { term, ws, deps } = await mountTerminal({ cols: 80, rows: 24 });
    const settled: number[] = [];
    deps.onInputRowFrameRef.current = () => settled.push(term.cols);
    await new Promise<void>((resolve) => {
      let writes = 0;
      term.onWriteParsed(() => { if (++writes === 2) resolve(); });
      ws.receive({ type: "pty-data", pane_id: PANE, data: "old" });
      ws.receive({ type: "pty-data", pane_id: PANE, data: " frame" });
      term.resize(40, 24);
      ws.receive({ type: "pane-geometry", pane_id: PANE, cols: 40, rows: 24 });
    });
    expect(settled).toEqual([]);
  });

  it("drops the queued grid with its retired output", async () => {
    const { term, ws, deps } = await mountTerminal({ cols: 80, rows: 24, deps: { observeRef: { current: true } } });
    ws.receive({ type: "pty-data", pane_id: PANE, data: "old" });
    ws.receive({ type: "pane-geometry", pane_id: PANE, cols: 40, rows: 24 });
    deps.retireOutputRef.current();
    await new Promise<void>((resolve) => term.write("", resolve));
    expect(term.cols).toBe(80);
  });
});

describe("useTerminalMount follow-cursor typing re-engagement (#3329)", () => {
  const { mountTerminal, flushRaf, triggerResize } = terminalMountHarness();

  it("immediately keeps the bottom cursor row visible when the soft keyboard shrinks the host (#3329)", async () => {
    const { host, box, term, ws, receivePty } = await mountTerminal({
      fixed: false,
      mirrorWrap: false,
      coarse: true,
      narrow: true,
      cols: 48,
      rows: 40,
      hostBox: { clientWidth: 390, clientHeight: 648, scrollWidth: 390, scrollHeight: 648 },
      screenOffsetLeft: 0,
      screenOffsetTop: 8,
    });

    // Place the prompt on the bottom row (row 39 -> cursorBottom = 8 + 40 * 16 = 648).
    await receivePty("\x1b[40;1H$ ");
    expect(host.scrollTop).toBe(0);

    // Open the soft keyboard and shrink host height without waiting for the 120 ms resize settle timer.
    const resizesBefore = ws.sent.filter((frame) => frame.type === "resize").length;
    document.documentElement.setAttribute("data-keyboard", "");
    box.clientHeight = 360;
    triggerResize(host);

    // Cursor row [632, 648] must already be inside the visible [scrollTop, scrollTop + clientHeight] window.
    expect(host.scrollTop).toBe(648 - 360);
    expect(ws.sent.filter((frame) => frame.type === "resize").length).toBe(resizesBefore);

    // Immediate typing while the keyboard is held continues keeping the cursor row visible.
    term.input("h");
    expect(host.scrollTop).toBe(648 - 360);
  });

  it("immediately keeps the cursor row visible on an adopted grid when the soft keyboard shrinks the host (#3329)", async () => {
    const { host, box, receivePty } = await mountTerminal({
      fixed: true,
      mirrorWrap: false,
      coarse: true,
      narrow: true,
      cols: 80,
      rows: 40,
      hostBox: { clientWidth: 390, clientHeight: 648, scrollWidth: 648, scrollHeight: 648 },
      screenOffsetLeft: 0,
      screenOffsetTop: 8,
    });

    await receivePty("\x1b[40;1H$ ");
    expect(host.scrollTop).toBe(0);

    document.documentElement.setAttribute("data-keyboard", "");
    box.clientHeight = 360;
    triggerResize(host);

    expect(host.scrollTop).toBe(648 - 360);
  });

  for (const fixed of [false, true]) {
    it(`keeps scrollTop steady while a stationary cursor still fits during incremental keyboard shrink (${fixed ? "adopted" : "held"}, #3329)`, async () => {
      const { host, box, term, screen, receivePty } = await mountTerminal({
        fixed,
        mirrorWrap: false,
        coarse: true,
        narrow: true,
        cols: 48,
        rows: 40,
        hostBox: { clientWidth: 390, clientHeight: 648, scrollWidth: 390, scrollHeight: 648 },
        screenOffsetLeft: 0,
        screenOffsetTop: 8,
      });

      // Row 24 (0-indexed row 23): cursor occupies [376, 392].
      await receivePty("\x1b[24;1H$ ");
      document.documentElement.setAttribute("data-keyboard", "");

      const positions: [number, number, number][] = [];
      for (const height of [400, 392, 391, 300, 272, 271, 260]) {
        box.clientHeight = height;
        triggerResize(host);
        const bottom = screen.offsetTop + (viewRows(term).cursorY + 1) * screen.offsetHeight / term.rows;
        positions.push([height, host.scrollTop, bottom - host.scrollTop]);
      }

      expect(positions).toEqual([
        [400, 0, 392],
        [392, 0, 392],
        [391, 1, 391],
        [300, 92, 300],
        [272, 120, 272],
        [271, 121, 271],
        [260, 132, 260],
      ]);
    });
  }

  it("preserves manual horizontal scrollLeft during typing and IME composition while re-engaging vertical scrollTop (#1534)", async () => {
    const { host, term, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });

    // Place cursor off-right on row 25 (col 100) so host.scrollTop > 0 and cursorX is past the 390px viewport.
    await receivePty("\x1b[26;1H" + "P".repeat(100));
    expect(viewRows(term).cursorX).toBe(100);
    const trackedTop = host.scrollTop;
    expect(trackedTop).toBeGreaterThan(0);
    expect(host.scrollLeft).toBe(0);

    // Typing at any manual horizontal pan preserves host.scrollLeft (matching windows-terminal-browser-qa.ts).
    for (const left of [0, 70, 200, 0]) {
      host.scrollLeft = left;
      term.input("x");
      expect(host.scrollLeft).toBe(left);
      await receivePty("x");
      expect(host.scrollLeft).toBe(left);
    }

    // Pan vertically up while holding a manual horizontal pan of 70px.
    host.scrollLeft = 70;
    dispatchTouch(host, "touchstart", 200, 200, 100);
    dispatchTouch(host, "touchmove", 200, 500, 120);
    dispatchTouch(host, "touchend", 200, 500, 140);
    expect(host.scrollTop).toBe(0);
    expect(host.scrollLeft).toBe(70);

    // Typing snaps vertical scrollTop back to the cursor row while leaving horizontal scrollLeft untouched.
    term.input("y");
    expect(host.scrollTop).toBe(trackedTop);
    expect(host.scrollLeft).toBe(70);

    // Pan vertically up again; IME compositionstart also re-engages vertical scrollTop and preserves scrollLeft.
    dispatchTouch(host, "touchstart", 200, 200, 200);
    dispatchTouch(host, "touchmove", 200, 500, 220);
    dispatchTouch(host, "touchend", 200, 500, 240);
    expect(host.scrollTop).toBe(0);
    expect(host.scrollLeft).toBe(70);

    term.textarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(host.scrollTop).toBe(trackedTop);
    expect(host.scrollLeft).toBe(70);
  });

  it("re-engages vertical follow-cursor on genuine typing after manual pan, while leaving mouse, focus and automatic reply sequences untouched", async () => {
    const { host, term, ws, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 50 });

    // Place cursor near the bottom on row 25 so host.scrollTop > 0.
    await receivePty("\x1b[26;1H$ ");
    expect(host.scrollTop).toBeGreaterThan(0);
    const trackedTop = host.scrollTop;

    // Manually pan up to row 0 via touch drag (sets panned = true).
    dispatchTouch(host, "touchstart", 200, 200, 100);
    dispatchTouch(host, "touchmove", 200, 500, 120);
    dispatchTouch(host, "touchend", 200, 500, 140);
    expect(host.scrollTop).toBe(0);

    // Output while panned must NOT snap the view back.
    await receivePty("y");
    expect(host.scrollTop).toBe(0);

    // Focus reports (\x1b[I / \x1b[O) must NOT reset panned.
    await receivePty("\x1b[?1004h");
    term.textarea!.dispatchEvent(new Event("focus"));
    term.textarea!.dispatchEvent(new Event("blur"));
    term.input("\x1b[I");
    term.input("\x1b[O");
    expect(host.scrollTop).toBe(0);

    // SGR and X10 mouse reports (wheel, click) must NOT reset panned.
    await receivePty("\x1b[?1000;1006h");
    term.element!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -1, deltaMode: 1, clientX: 40, clientY: 40 }));
    term.element!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 40, clientY: 40 }));
    term.input("\x1b[<64;5;5M");
    term.input("\x1b[M !#");
    expect(host.scrollTop).toBe(0);

    // Automatic terminal reply (DA1 query \x1b[c answered via reply()) must NOT reset panned.
    await receivePty("\x1b[c");
    expect(host.scrollTop).toBe(0);

    // Genuine typed input MUST clear panned and immediately snap scrollTop back to the cursor.
    const sentBefore = ws.sent.length;
    term.input("z");
    expect(ws.sent.slice(sentBefore).some((frame) => frame.type === "input" && frame.text === "z")).toBe(true);
    expect(host.scrollTop).toBe(trackedTop);

    // Subsequent echoed output moving cursor down to row 28 continues following vertically (panned stayed false).
    await receivePty("\r\n\r\n\r\nnext");
    expect(host.scrollTop).toBeGreaterThan(trackedTop);
  });

  it("follows the settled cursor, not the one a redraw parks at the top while its synchronized update is open", async () => {
    const { host, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });
    await receivePty("\x1b[26;1H$ ");
    const settledTop = host.scrollTop;
    expect(settledTop).toBeGreaterThan(0);

    // a redraw that erases, homes and repaints in parts, as agy does, with the cursor hidden until the input row
    await receivePty("\x1b[?2026h\x1b[?25l\x1b[2J\x1b[1;1H");
    expect(host.scrollTop).toBe(settledTop);
    await receivePty("\x1b[1;1Hheader\x1b[2;1Hbody");
    expect(host.scrollTop).toBe(settledTop);
    await receivePty("\x1b[26;1H$ \x1b[?25h\x1b[?2026l");
    expect(host.scrollTop).toBe(settledTop);
  });

  it("follows a cursor a program hides, once it shows it again, and anyway after a bounded wait", async () => {
    const { host, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });
    await receivePty("\x1b[26;1H$ ");
    const settledTop = host.scrollTop;
    await receivePty("\x1b[?25l\x1b[1;1Hx");
    expect(host.scrollTop).toBe(settledTop);
    await receivePty("\x1b[26;3H\x1b[?25h");
    expect(host.scrollTop).toBe(settledTop);
    // a TUI that never shows its cursor is followed after the wait
    await receivePty("\x1b[?25l\x1b[1;1Hy");
    expect(host.scrollTop).toBe(settledTop);
    const deadline = Date.now() + SETTLE_FALLBACK_MS * 5;
    while (host.scrollTop !== 0 && Date.now() < deadline) await Bun.sleep(25);
    expect(host.scrollTop).toBe(0);
  });

  it("keeps the viewport and history of the primary buffer through a full-screen erase and repaint", async () => {
    const { term, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });
    const frames = readFileSync(new URL("./fixtures-input-rows/agy/model-40.frames.jsonl", import.meta.url), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { data: string });
    await receivePty("\x1b[26;1H$ ");
    const before = viewRows(term);
    const base = { baseY: before.baseY, viewportY: before.viewportY };
    for (const frame of frames) await receivePty(frame.data);
    await receivePty("\x1b[?2026h\x1b[?25l\x1b[2J\x1b[1;1Hrepaint\x1b[26;1H$ \x1b[?25h\x1b[?2026l");
    const after = viewRows(term);
    expect({ baseY: after.baseY, viewportY: after.viewportY }).toEqual(base);
  });

  it("re-engages vertical follow-cursor when IME composition starts after a manual pan", async () => {
    const { host, term, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 30 });

    await receivePty("\x1b[26;1H$ ");
    const trackedTop = host.scrollTop;
    expect(trackedTop).toBeGreaterThan(0);

    dispatchTouch(host, "touchstart", 200, 200, 100);
    dispatchTouch(host, "touchmove", 200, 500, 120);
    dispatchTouch(host, "touchend", 200, 500, 140);
    expect(host.scrollTop).toBe(0);

    // Starting IME composition (e.g. Gboard predictive word or Korean syllable) immediately returns to the cursor row.
    term.textarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(host.scrollTop).toBe(trackedTop);
  });

  it("re-engages folded view follow-cursor on typing after panning, while ignoring focus reports", async () => {
    const { host, box, term, followCursorRef, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: true, cols: 120, rows: 20 });

    // Enable folded layout and assign vertical offsets to the folded rows so cursorBottom > clientHeight.
    followCursorRef.current();
    const foldView = host.querySelector<HTMLElement>(".terminal-fold");
    expect(foldView).not.toBeNull();
    Object.defineProperty(foldView!, "offsetTop", { configurable: true, get: () => 0 });
    const foldRows = [...foldView!.querySelectorAll<HTMLElement>(".terminal-fold-row")];
    expect(foldRows.length).toBe(20);
    for (const [index, rowEl] of foldRows.entries()) {
      Object.defineProperties(rowEl, {
        offsetTop: { configurable: true, get: () => index * 32 },
        offsetHeight: { configurable: true, get: () => 32 },
      });
    }
    box.scrollHeight = 20 * 32;

    await receivePty("\x1b[19;1Hprompt$ ");
    const expectedTop = 19 * 32 - host.clientHeight;
    expect(host.scrollTop).toBe(expectedTop);

    // Pan up to row 0 (panned = true).
    dispatchTouch(host, "touchstart", 100, 100, 100);
    dispatchTouch(host, "touchmove", 100, 500, 120);
    dispatchTouch(host, "touchend", 100, 500, 140);
    expect(host.scrollTop).toBe(0);

    // Focus report leaves folded view panned at top.
    term.input("\x1b[I");
    expect(host.scrollTop).toBe(0);

    // Genuine typed key returns folded view straight to the cursor row.
    term.input("a");
    expect(host.scrollTop).toBe(expectedTop);
  });

  it("shows a committed syllable on the folded rows until its echo comes, where the rows' own renderer is hidden under them", async () => {
    const { host, term, followCursorRef, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: true, cols: 120, rows: 20 });
    followCursorRef.current();
    await receivePty("\x1b[1;1H$ ");
    expect(host.hasAttribute("data-folded")).toBe(true);
    const textarea = term.textarea!;
    // happy-dom's CompositionEvent leaves `data` out: the composition reads it from the event, as a browser gives it
    const compose = (type: string) => textarea.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { data: "\ud55c" }));
    compose("compositionstart");
    textarea.value = "\ud55c";
    textarea.selectionStart = textarea.selectionEnd = 1;
    compose("compositionupdate");
    compose("compositionend");
    // the commit's deferred send, then the frame it asks for
    term.flushCommits();
    flushRaf();
    // what a folded view shows: its rows and what is drawn over them (the rows' renderer, .ghostty-layer, is hidden)
    const shown = () => [...host.querySelectorAll<HTMLElement>(".terminal-fold, .composition-echo")]
      .filter((element) => element.style.display !== "none").map((element) => element.textContent ?? "").join("");
    expect(shown()).toContain("\ud55c");
  });

  it("scrolls the native mobile scroller back to bottom on typing and IME composition while leaving focus and DA replies scrolled up", async () => {
    const { term, receivePty } = await mountTerminal({
      fixed: false,
      mirrorWrap: false,
      coarse: true,
      narrow: true,
      terminalHistory: true,
      cols: 40,
      rows: 10,
      hostBox: { clientWidth: 390, clientHeight: 160, scrollWidth: 390, scrollHeight: 160 },
      screenOffsetLeft: 0,
      screenOffsetTop: 0,
    });

    expect(term.nativeScrollActive).toBe(true);
    const scroller = term.element!.querySelector<HTMLElement>(".ghostty-text")!;
    const scrollerBox: LayoutBox = { clientWidth: 320, clientHeight: 160, scrollWidth: 320, scrollHeight: 160, scrollTop: 0, scrollLeft: 0 };
    Object.defineProperties(scroller, {
      clientWidth: { configurable: true, get: () => scrollerBox.clientWidth },
      clientHeight: { configurable: true, get: () => scrollerBox.clientHeight },
      scrollWidth: { configurable: true, get: () => scrollerBox.scrollWidth },
      scrollHeight: {
        configurable: true,
        get: () => {
          const spacer = scroller.querySelector<HTMLElement>(".ghostty-scroll-spacer");
          return Math.max(scrollerBox.clientHeight, Number.parseFloat(spacer?.style.height || "0") || scrollerBox.scrollHeight);
        },
      },
      scrollTop: {
        configurable: true,
        get: () => scrollerBox.scrollTop,
        set: (value: number) => {
          const max = Math.max(0, scroller.scrollHeight - scrollerBox.clientHeight);
          scrollerBox.scrollTop = Math.max(0, Math.min(max, Number(value) || 0));
        },
      },
    });
    Object.defineProperty(scroller, "scrollTo", {
      configurable: true,
      value: (opts: ScrollToOptions | number, y?: number) => {
        scroller.scrollTop = typeof opts === "number" ? (y ?? 0) : (opts.top ?? scroller.scrollTop);
      },
    });

    // Write 50 lines so scrollback accumulates and native scroller pins at bottom.
    await receivePty(Array.from({ length: 50 }, (_, i) => `line-${i}`).join("\r\n"));
    const maxScrollTop = scroller.scrollHeight - scroller.clientHeight;
    expect(maxScrollTop).toBeGreaterThan(300);
    expect(scroller.scrollTop).toBe(maxScrollTop);

    // User scrolls up into history in native scroller.
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    expect(viewRows(term).viewportY).toBeLessThan(viewRows(term).baseY);

    // Focus report and DA query must NOT pull the native scroller back to bottom.
    await receivePty("\x1b[?1004h");
    term.textarea!.dispatchEvent(new Event("focus"));
    term.textarea!.dispatchEvent(new Event("blur"));
    await receivePty("\x1b[c");
    expect(viewRows(term).viewportY).toBeLessThan(viewRows(term).baseY);
    expect(scroller.scrollTop).toBeLessThan(maxScrollTop);

    // Genuine typing snaps native scroller straight back to bottom.
    term.input("a");
    flushRaf();
    flushRaf();
    expect(viewRows(term).viewportY).toBe(viewRows(term).baseY);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);

    // Scroll up again and verify IME compositionstart also returns native scroller to bottom.
    scroller.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    scroller.scrollTop = 100;
    scroller.dispatchEvent(new Event("scroll"));
    expect(viewRows(term).viewportY).toBeLessThan(viewRows(term).baseY);
    term.textarea!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    flushRaf();
    flushRaf();
    expect(viewRows(term).viewportY).toBe(viewRows(term).baseY);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
  });

  /** a pane whose shell's line editor (bracketed paste on) echoed "l": the next key is drawn ahead of its echo */
  async function confirmedLine() {
    const mounted = await mountTerminal({ deps: { predictiveEchoRef: { current: { mode: "always", underline: true } } } });
    const { term, ws, host, receivePty } = mounted;
    const typed = () => ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text);
    const shown = () => [(host.querySelector(".ghostty-row")?.textContent ?? "").trimEnd(), [...host.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent)];
    await receivePty("\x1b[?2004h$ ");
    term.input("l");
    flushRaf();
    expect(shown()).toEqual(["$", []]);
    await receivePty("l");
    term.input("s");
    flushRaf();
    expect([typed(), shown()]).toEqual([["l", "s"], ["$ ls", ["s"]]]);
    return { ...mounted, typed, shown };
  }

  it("draws a key ahead of its echo only once it was sent, never one held in the draft, and lets go of it at the next draw once a draft is held", async () => {
    const { term, deps, typed, shown } = await confirmedLine();
    deps.draftHeldForRef.current = PANE;
    term.input("t");
    term.refresh();
    flushRaf();
    expect([typed(), shown()]).toEqual([["l", "s"], ["$ l", []]]);
  });

  it("lets go of a guess at the next draw once the pane is only watched", async () => {
    const { term, deps, shown } = await confirmedLine();
    deps.observeRef.current = true;
    term.refresh();
    flushRaf();
    expect(shown()).toEqual(["$ l", []]);
  });

  it("never draws a paste ahead of its echo", async () => {
    const { term, typed, shown, receivePty } = await confirmedLine();
    await receivePty("s");
    term.paste("q");
    flushRaf();
    expect([typed().at(-1), shown()]).toEqual(["\x1b[200~q\x1b[201~", ["$ ls", []]]);
  });

  it("a pty frame is numbered before the input readiness its arrival brings can send a held key", async () => {
    const numbered: number[] = [];
    const seen: { term: { outputReceived: number } | null } = { term: null };
    const mounted = await mountTerminal({ deps: { setInputReady: () => { numbered.push(seen.term?.outputReceived ?? -1); } } });
    seen.term = mounted.term as unknown as { outputReceived: number };
    const before = seen.term.outputReceived;
    numbered.length = 0;
    await mounted.receivePty("x");
    expect(numbered[0]).toBe(before + 1);
  });

  it("a watched frame and a capture-phase keydown taking the pane back draw no guess, in any frame", async () => {
    const { term, ws, host, deps } = await confirmedLine();
    const frames: string[][] = [];
    const record = () => frames.push([...host.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent ?? ""));
    deps.releasedRef.current = true;
    deps.watchingRef.current = true;
    ws.receive({ type: "watch-data", pane_id: PANE, data: "\x1b[?2004l\r\nPassword: " });
    term.textarea!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", keyCode: 90, bubbles: true, cancelable: true }));
    flushRaf();
    record();
    await new Promise<void>((resolve) => term.write("", resolve));
    flushRaf();
    record();
    expect(frames).toEqual([[], []]);
  });

  it("the pane made active tells its own status, though it did not change while it was inactive", async () => {
    const { term, deps } = await confirmedLine();
    deps.activeRef.current = false;
    term.refresh();
    flushRaf();
    predictionStatus.set("viewer");
    deps.activeRef.current = true;
    term.refresh();
    flushRaf();
    expect(predictionStatus.get()).toBe("active");
  });

  it("a terminal reset is a new screen: the epoch ends though the prompt and bracketed paste come back the same", async () => {
    const { term, shown, receivePty } = await confirmedLine();
    await receivePty("\x1bc\x1b[?2004h$ l");
    expect(shown()).toEqual(["$ l", []]);
    term.input("t");
    flushRaf();
    expect(shown()).toEqual(["$ l", []]);
  });

  it("input this page sent outside typing (a line, the composer) ends the epoch at the next draw", async () => {
    const { term, deps, shown } = await confirmedLine();
    deps.socketRef.current!.sendInput(PANE, "q");
    term.refresh();
    flushRaf();
    expect(shown()).toEqual(["$ l", []]);
    term.input("t");
    flushRaf();
    expect(shown()).toEqual(["$ l", []]);
  });

  it("input this page sent outside typing asks for the frame that erases a shown guess, with no output to draw", async () => {
    const { deps, shown } = await confirmedLine();
    deps.socketRef.current!.sendInput(PANE, "q");
    flushRaf();
    expect(shown()).toEqual(["$ l", []]);
  });

  it.each([
    ["predictive echo off", "off", "\x1b[?2004h$ "],
    ["predictive echo on outside a line editor", "always", "$ "],
  ] as const)("typing or sending input schedules no redraw when nothing is predicted (%s)", async (_label, mode, prompt) => {
    const { term, ws, deps, receivePty } = await mountTerminal({ deps: { predictiveEchoRef: { current: { mode, underline: true } } } });
    await receivePty(prompt);
    flushRaf();
    let renders = 0;
    const sub = term.onRender(() => { renders++; });
    try {
      term.input("a");
      deps.socketRef.current!.sendInput(PANE, "b");
      expect(ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text)).toEqual(["a", "b"]);
      flushRaf();
      expect(renders).toBe(0);
    } finally {
      sub.dispose();
    }
  });

  it("another client sizing the pane ends the epoch, and the status names the other viewer", async () => {
    const { term, ws, shown } = await confirmedLine();
    const cols = term.cols;
    await act(async () => { ws.receive({ type: "pane-geometry", pane_id: PANE, cols: cols - 10, rows: term.rows }); });
    expect(term.cols).toBe(cols);
    term.refresh();
    flushRaf();
    expect(shown()[1]).toEqual([]);
    expect(predictionStatus.get()).toBe("viewer");
  });

  it("a key sent between a masked prompt's arrival and its parse is never drawn, in any frame", async () => {
    const { term, ws, host } = await confirmedLine();
    const frames: string[][] = [];
    const record = () => frames.push([...host.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent ?? ""));
    ws.receive({ type: "pty-data", pane_id: PANE, data: "s\x1b[?2004l\r\nPassword: " });
    term.input("Z");
    flushRaf();
    record();
    await new Promise<void>((resolve) => term.write("", resolve));
    flushRaf();
    record();
    term.input("q");
    flushRaf();
    record();
    expect(frames).toEqual([[], [], []]);
  });

  it("while a prompt waits in the write queue, a confirmed line draws nothing new until the queue is parsed", async () => {
    const { term, ws, host } = await confirmedLine();
    const frames: string[][] = [];
    const record = () => frames.push([...host.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent ?? ""));
    ws.receive({ type: "pty-data", pane_id: PANE, data: "\x1b[?2004l\r\nPassword: " });
    for (const key of "Zq9") { term.input(key); flushRaf(); record(); }
    await new Promise<void>((resolve) => term.write("", resolve));
    flushRaf();
    record();
    expect(frames).toEqual([[], [], [], []]);
  });

  it("a replay of the pane's output ends the epoch and confirms nothing", async () => {
    const { term, ws, shown } = await confirmedLine();
    await act(async () => { ws.receive({ type: "pty-data", pane_id: PANE, data: "s", replay: true }); });
    await new Promise<void>((resolve) => term.write("", resolve));
    flushRaf();
    expect(shown()).toEqual(["$ ls", []]);
    term.input("t");
    flushRaf();
    expect(shown()).toEqual(["$ ls", []]);
  });

  it("makes the terminal read-only while the server says observe and once the pane ended, and types nothing then", async () => {
    const { term, ws } = await mountTerminal();
    const typed = () => ws.sent.filter((frame) => frame.type === "input").map((frame) => frame.text);
    term.input("a");
    expect(typed()).toEqual(["a"]);

    await act(async () => { ws.receive({ type: "role-ack", mode: "observe" }); });
    expect(term.options.disableStdin).toBe(true);
    expect(term.textarea!.readOnly).toBe(true);
    term.input("b");
    await act(async () => { ws.receive({ type: "role-ack", mode: "interact" }); });
    expect(term.textarea!.readOnly).toBe(false);
    term.input("c");
    expect(typed()).toEqual(["a", "c"]);

    await act(async () => { ws.receive({ type: "pty-exit", pane_id: PANE, code: 0 }); });
    expect(term.options.disableStdin).toBe(true);
    expect(term.textarea!.readOnly).toBe(true);
    term.input("d");
    expect(typed()).toEqual(["a", "c"]);
  });
});

describe("desktop wheel travel in a mouse-reporting terminal", () => {
  const { mountTerminal } = terminalMountHarness();

  async function fullscreen(agent: string, terminalHistory: boolean) {
    const { term, ws, cellH, deps, receivePty } = await mountTerminal({ terminalHistory, deps: { agentRef: { current: agent } } });
    await receivePty("\x1b[?1049h\x1b[?1000h\x1b[?1006h");
    const wheel = (deltaY: number, options: WheelEventInit = {}, trusted = true): string => {
      const start = ws.sent.length;
      const event = new MouseEvent("wheel", { bubbles: true, cancelable: true, clientX: 40, clientY: 40, ...options });
      Object.defineProperties(event, { isTrusted: { value: trusted }, deltaY: { value: deltaY }, deltaMode: { value: options.deltaMode ?? 0 } });
      term.element!.dispatchEvent(event);
      return ws.sent.slice(start).filter(frame => frame.type === "input").map(frame => frame.text).join("");
    };
    return { wheel, cellH, deps, receivePty, ws };
  }

  const up = "\x1b[<64;5;3M";
  const down = "\x1b[<65;5;3M";
  for (const terminalHistory of [false, true]) {
    it(`scrolls each agent on ${terminalHistory ? "herdr-core" : "herdr"} at the selected speed without scaling touch steps`, async () => {
      const { wheel, deps } = await fullscreen("claude", terminalHistory);
      // A pane can change agents without remounting its terminal.
      for (const agent of [...SUPPORTED_AGENT_KINDS, "gentle-shell"]) {
        deps.agentRef.current = agent;
        const reports = terminalHistory && ["codex", "claude", "pi", "gentle-shell"].includes(agent) ? 3 : 1;
        expect(wheel(-120), agent).toBe(up.repeat(reports));
        deps.wheelStateRef.current.speed = 2;
        expect(wheel(120), agent).toBe(down.repeat(reports * 2));
        expect(wheel(-1, { deltaMode: 1 }, false), agent).toBe(up);
        deps.wheelStateRef.current.speed = 1;
      }
    });
  }

  it("scrolls herdr history while reading without reporting a wheel to the program", async () => {
    const { wheel, deps } = await fullscreen("codex", false);
    const lines: number[] = [];
    deps.lineScroll.current = (count) => lines.push(count);
    deps.hostRef.current!.dataset.reading = "";
    expect(wheel(-120)).toBe("");
    expect(wheel(120)).toBe("");
    expect(wheel(120, { ctrlKey: true })).toBe("");
    expect(wheel(120, { shiftKey: true })).toBe("");
    expect(wheel(0)).toBe("");
    deps.observeRef.current = true;
    expect(wheel(-120)).toBe("");
    deps.observeRef.current = false;
    expect(lines).toEqual([3, -3]);
    delete deps.hostRef.current!.dataset.reading;
    expect(wheel(-120)).toBe(up);
  });

  it("leaves the local scrollback to the terminal when reading a shell on herdr-core", async () => {
    const { wheel, deps, receivePty } = await fullscreen("codex", true);
    const lines: number[] = [];
    deps.lineScroll.current = (count) => lines.push(count);
    deps.hostRef.current!.dataset.reading = "";
    await receivePty("\x1b[?1049l\x1b[?1000l");
    expect(wheel(-120)).toBe("");
    expect(lines).toEqual([]);
  });

  it("keeps wheel modifiers separate from plain line and page events", async () => {
    const { wheel } = await fullscreen("codex", true);
    expect(wheel(1, { deltaMode: 1 })).toBe(down.repeat(3));
    expect(wheel(-1, { deltaMode: 2 })).toBe(up.repeat(3));
    expect(wheel(120, { shiftKey: true })).toBe("");
    expect(wheel(120, { ctrlKey: true })).toBe("\x1b[<81;5;3M");
    expect(wheel(120, { altKey: true })).toBe("\x1b[<73;5;3M");
  });

  it("keeps the selected speed for X10 arrow steps without the fullscreen report multiplier", async () => {
    const { wheel, deps, receivePty, ws } = await fullscreen("codex", true);
    await receivePty("\x1b[?1000l\x1b[?9h");
    deps.wheelStateRef.current.speed = 2;
    wheel(-120);
    wheel(1, { deltaMode: 1 }, false);
    expect(ws.sent.filter(frame => frame.type === "keys").flatMap(frame => frame.keys)).toEqual(["up", "up", "down"]);
  });

  it("keeps fractional trackpad travel and follows an application leaving the alternate screen", async () => {
    const { wheel, cellH, receivePty } = await fullscreen("codex", true);
    expect(wheel(cellH / 2)).toBe("");
    expect(wheel(cellH / 2)).toBe(down);
    expect(wheel(cellH * 2)).toBe(down.repeat(2));
    await receivePty("\x1b[?1049l\x1b[?1000h\x1b[?1006h");
    expect(wheel(120)).toBe(down);
  });
});

describe("a committed syllable held in a writable fixed pane across folding", () => {
  const { mountTerminal, flushRaf } = terminalMountHarness();

  for (const mode of ["off", "always"] as const) {
    it(`draws it once, in the rows or over the folded rows, as wrapping goes on, off and on before its echo (predictive echo ${mode})`, async () => {
      const { host, term, deps, followCursorRef, receivePty } = await mountTerminal({
        fixed: true, mirrorWrap: false, cols: 120, rows: 20, deps: { predictiveEchoRef: { current: { mode, underline: true } } },
      });
      const fold = (on: boolean) => { deps.mirrorWrapRef.current = on; followCursorRef.current(); flushRaf(); expect(host.hasAttribute("data-folded")).toBe(on); };
      fold(false);
      await receivePty("\x1b[1;1H$ ");
      const textarea = term.textarea!;
      const fire = (type: string) => textarea.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { data: "\ud55c" }));
      fire("compositionstart");
      textarea.value += "\ud55c";
      textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
      fire("compositionupdate");
      fire("compositionend");
      term.flushCommits();
      flushRaf();
      const echo = host.querySelector<HTMLElement>(".composition-echo")!;
      // what each layer shows: the rows' renderer, the folded rows, and the held text's own view over them
      const shown = () => ({
        grid: host.querySelector(".ghostty-row")?.textContent?.trimEnd(),
        folded: host.querySelector(".terminal-fold-row")?.textContent?.trimEnd() ?? null,
        overlay: echo.style.display === "none" ? "" : echo.textContent,
      });
      expect(shown()).toEqual({ grid: "$ \ud55c", folded: null, overlay: "" });
      fold(true);
      expect(shown()).toEqual({ grid: "$ \ud55c", folded: "$", overlay: "\ud55c" });
      // back to the grid as it is, with no resize or scroll: the rows draw it, and the view over them no more
      fold(false);
      expect(shown()).toEqual({ grid: "$ \ud55c", folded: null, overlay: "" });
      fold(true);
      expect(shown().overlay).toBe("\ud55c");
      await receivePty("\ud55c");
      flushRaf();
      expect(shown()).toEqual({ grid: "$ \ud55c", folded: "$ \ud55c", overlay: "" });
    });
  }
});

describe("useTerminalMount deferred layout resize refit", () => {
  const { mountTerminal, flushRaf } = terminalMountHarness();

  it("never fits or sends PTY dimensions for discarded preview geometry on cancel or pending pointer-up", async () => {
    const observers: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class CapturingResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.cb = cb; }
      observe(): void { observers.push(this.cb); }
      unobserve(): void {}
      disconnect(): void {
        const idx = observers.indexOf(this.cb);
        if (idx !== -1) observers.splice(idx, 1);
      }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: CapturingResizeObserver });
    const timers = new Map<number, () => void>();
    let nextTimerId = 1;
    const origSetTimeout = window.setTimeout;
    const origClearTimeout = window.clearTimeout;
    let interceptTimers = false;
    Object.defineProperty(window, "setTimeout", {
      configurable: true,
      value: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if (!interceptTimers) return Reflect.apply(origSetTimeout, window, [fn, delay, ...args]);
        const id = nextTimerId++;
        timers.set(id, () => fn(...args));
        return id;
      },
    });
    Object.defineProperty(window, "clearTimeout", {
      configurable: true,
      value: (id?: number) => {
        if (id !== undefined && timers.delete(id)) return;
        origClearTimeout.call(window, id);
      },
    });
    try {
      const { term, ws, deps } = await mountTerminal({ cols: 80, rows: 24 });
      let targetCols = 80;
      deps.fitRef.current!.fit = () => term.resize(targetCols, 24);
      const resizes = () => ws.sent
        .filter((msg): msg is { type: "resize"; pane_id: string; cols: number; rows: number } => msg.type === "resize")
        .map((msg) => [msg.cols, msg.rows]);
      const baselineCount = resizes().length;
      const newResizes = () => resizes().slice(baselineCount);
      const fireResize = () => {
        for (const cb of [...observers]) cb([], {} as ResizeObserver);
      };
      const flushTimers = () => {
        while (timers.size > 0) {
          const pending = [...timers.entries()];
          timers.clear();
          for (const [, run] of pending) run();
        }
      };

      interceptTimers = true;

      // 1) Cancelled drag (Escape): hold releases before React restores 80 cols; 40-col preview must never reach PTY.
      const releaseCancel = beginLayoutResize();
      targetCols = 40;
      fireResize();
      expect(newResizes()).toEqual([]);
      releaseCancel();
      expect(newResizes()).toEqual([]);
      // React commits restored 80 cols and ResizeObserver fires before the deferred frame runs.
      targetCols = 80;
      fireResize();
      flushRaf();
      flushTimers();
      expect(newResizes()).toEqual([]);

      // 2) Pointer-up with pending rAF + overlapping second drag: only final 60-col geometry reaches PTY once.
      const releaseFirst = beginLayoutResize();
      targetCols = 40;
      fireResize();
      releaseFirst();
      expect(newResizes()).toEqual([]);
      // Final geometry commits to 60 cols, and a second drag starts before the deferred refit runs.
      targetCols = 60;
      const releaseSecond = beginLayoutResize();
      flushRaf();
      flushTimers();
      expect(newResizes()).toEqual([]);
      // Second drag ends without moving further; deferred refit runs once at final 60 cols.
      releaseSecond();
      flushRaf();
      flushTimers();
      expect(newResizes()).toEqual([[60, 24]]);
    } finally {
      Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: OriginalResizeObserver });
      Object.defineProperty(window, "setTimeout", { configurable: true, value: origSetTimeout });
      Object.defineProperty(window, "clearTimeout", { configurable: true, value: origClearTimeout });
    }
  });

  it("preserves a user pan made during the resize settle window on an adopted grid, while still re-following a pre-resize pan", async () => {
    const observers: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class CapturingResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) { this.cb = cb; }
      observe(): void { observers.push(this.cb); }
      unobserve(): void {}
      disconnect(): void {
        const idx = observers.indexOf(this.cb);
        if (idx !== -1) observers.splice(idx, 1);
      }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: CapturingResizeObserver });
    const timers = new Map<number, () => void>();
    let nextTimerId = 1;
    const origSetTimeout = window.setTimeout;
    const origClearTimeout = window.clearTimeout;
    let interceptTimers = false;
    Object.defineProperty(window, "setTimeout", {
      configurable: true,
      value: (fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
        if (!interceptTimers) return Reflect.apply(origSetTimeout, window, [fn, delay, ...args]);
        const id = nextTimerId++;
        timers.set(id, () => fn(...args));
        return id;
      },
    });
    Object.defineProperty(window, "clearTimeout", {
      configurable: true,
      value: (id?: number) => {
        if (id !== undefined && timers.delete(id)) return;
        origClearTimeout.call(window, id);
      },
    });
    try {
      const { host, followCursorRef, receivePty } = await mountTerminal({ fixed: true, mirrorWrap: false, cols: 120, rows: 50 });
      await receivePty("\x1b[26;1H$ ");
      const trackedTop = host.scrollTop;
      expect(trackedTop).toBeGreaterThan(0);

      const fireResize = () => {
        for (const cb of [...observers]) cb([], {} as ResizeObserver);
      };
      const flushTimers = () => {
        while (timers.size > 0) {
          const pending = [...timers.entries()];
          timers.clear();
          for (const [, run] of pending) run();
        }
      };

      interceptTimers = true;

      // 1) Resize schedules a settle timer; font refit calls followCursorRef, then user pans before timer fires.
      fireResize();
      followCursorRef.current();
      expect(host.scrollTop).toBe(trackedTop);
      dispatchTouch(host, "touchstart", 200, 200, 100);
      dispatchTouch(host, "touchmove", 200, 500, 120);
      dispatchTouch(host, "touchend", 200, 500, 140);
      expect(host.scrollTop).toBe(0);

      // Pending settle timer fires later and new PTY output arrives: user's post-resize pan stays intact.
      flushTimers();
      expect(host.scrollTop).toBe(0);
      await receivePty("Q");
      expect(host.scrollTop).toBe(0);

      // 2) A subsequent host resize while already panned still brings the cursor back into view on settle.
      fireResize();
      flushTimers();
      expect(host.scrollTop).toBe(trackedTop);
    } finally {
      Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: OriginalResizeObserver });
      Object.defineProperty(window, "setTimeout", { configurable: true, value: origSetTimeout });
      Object.defineProperty(window, "clearTimeout", { configurable: true, value: origClearTimeout });
    }
  });

  it("pans sideways in original-width display mode and folds rows in wrap-to-screen mode without resizing the PTY", async () => {
    const { host, box, ws, followCursorRef, receivePty, deps } = await mountTerminal({
      keepWidth: true,
      mirrorWrap: false,
      cols: 120,
      rows: 20,
      hostBox: { clientWidth: 360, clientHeight: 400 },
    });

    await receivePty("0123456789".repeat(12) + "\r\n");
    followCursorRef.current();
    expect(host.hasAttribute("data-adopted-grid")).toBe(true);
    expect(host.hasAttribute("data-folded")).toBe(false);
    expect(ws.sent.some((frame) => frame.type === "resize")).toBe(false);

    // Sideways touch drag pans host.scrollLeft in Original width mode even when grid fits vertically.
    box.scrollHeight = box.clientHeight;
    dispatchTouch(host, "touchstart", 280, 120, 100);
    dispatchTouch(host, "touchmove", 180, 122, 120);
    dispatchTouch(host, "touchend", 180, 122, 140);
    expect(host.scrollLeft).toBeGreaterThan(0);

    // With mouse reporting on (e.g. herdr attach), horizontal wheel pans keep native scrolling (not canceled),
    // while vertical wheels at the grid boundary still forward mouse wheel reports.
    await receivePty("\x1b[?1000h\x1b[?1006h");
    const wheelTarget = host.querySelector<HTMLElement>(".xterm") ?? host;
    const horiz = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 40, deltaY: 0, clientX: 40, clientY: 40 });
    wheelTarget.dispatchEvent(horiz);
    expect(horiz.defaultPrevented).toBe(false);
    const vert = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 0, deltaY: -40, clientX: 40, clientY: 40 });
    wheelTarget.dispatchEvent(vert);
    expect(vert.defaultPrevented).toBe(true);

    // Switching to Wrap to screen folds wide rows onto the screen width without resizing the PTY.
    deps.mirrorWrapRef.current = true;
    followCursorRef.current();
    expect(host.hasAttribute("data-folded")).toBe(true);
    expect(host.scrollLeft).toBe(0);
    expect(ws.sent.some((frame) => frame.type === "resize")).toBe(false);
  });

  it("mounts GhosttyTerminal with default lineHeight scale, cursorBlink enabled, and scrollback 0", async () => {
    const { term } = await mountTerminal({ cols: 80, rows: 24 });
    expect(term.options.scrollback).toBe(0);
    expect(term.options.cursorBlink).toBe(true);
    expect(term.options.lineHeight).toBe(1.1);

    const custom = await mountTerminal({ cols: 80, rows: 24, deps: { terminalLineHeight: 1.35 } });
    expect(custom.term.options.lineHeight).toBe(1.35);
    custom.deps.fitRef.current?.fit();
    expect(custom.term.options.lineHeight).toBe(1.35);
  });
});
