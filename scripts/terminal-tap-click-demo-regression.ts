/**
 * A tap on a phone is the click a program that reads the mouse asked for, in the program's own mouse mode as
 * herdr-core streams it: mode 1000 alone (X10 bytes), and SGR pixels (1016), whose pixels are the ones the
 * terminal's size report gave the program (Textual reads them so), on a 3x screen.
 */
import assert from "node:assert/strict";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";

interface Frame { type: string; pane_id?: string; text?: string }
declare global { interface Window { tapFixture: { inputs: Frame[]; offset: number; finish?: () => void; output?: (text: string) => void } } }

function installTapFixture(): void {
  const modes = new URL(location.href).searchParams.get("modes") ?? "";
  const screen = `\x1b[?1049h${modes}\x1b[H\x1b[2J${Array.from({ length: 12 }, (_, i) => `TAP-ROW-${i}`).join("\r\n")}\x1b[16t`;
  const state: Window["tapFixture"] = { inputs: [], offset: 0 };
  window.tapFixture = state;
  const fetch = window.fetch.bind(window);
  window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname.endsWith("/pane/read") && url.searchParams.get("source") === "recent_unwrapped") {
      return Promise.resolve(Response.json({ read: { pane_id: url.searchParams.get("pane_id"), text: "COPY-HIT\n" + "row\n".repeat(100) + "COPY-HIT" } }));
    }
    if (!url.pathname.endsWith("/pane/scroll")) return fetch(input, init);
    if (init?.method === "POST" && typeof init.body === "string") state.offset = (JSON.parse(init.body) as { offset_from_bottom: number }).offset_from_bottom;
    return Promise.resolve(Response.json({ scroll: { offset_from_bottom: state.offset, max_offset_from_bottom: 80, viewport_rows: 20 } }));
  }, fetch);
  class Recognition {
    onaudiostart: (() => void) | null = null;
    onend: (() => void) | null = null;
    onresult?: (event: unknown) => void;
    start() { queueMicrotask(() => this.onaudiostart?.()); }
    stop() {
      state.finish = () => {
        this.onresult?.({ results: [{ 0: { transcript: "dictated" }, isFinal: true }] });
        this.onend?.();
      };
    }
    abort() { this.onend?.(); }
  }
  Object.defineProperty(window, "SpeechRecognition", { value: Recognition, configurable: true });
  const Demo = window.WebSocket;
  const Recorded = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols) as WebSocket & { push(frame: Record<string, unknown>): void };
    const push = socket.push.bind(socket);
    // the demo's own recording would draw over the fixture's screen
    socket.push = (frame) => { if (frame.type !== "pty-data" || frame.fixture === "tap") push(frame); };
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw)) as Frame;
      if (["input", "keys", "insert", "submit", "secret", "role"].includes(frame.type)) state.inputs.push(frame);
      send(raw);
      if (frame.type === "attach" && frame.pane_id) {
        state.output = (data) => socket.push({ type: "pty-data", fixture: "tap", pane_id: frame.pane_id, data });
        state.output(screen);
      }
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(Recorded, name, { value: Demo[name] });
  window.WebSocket = Recorded as unknown as typeof WebSocket;
}

await withDemoBrowser({ tempPrefix: "terminal-tap-click-demo-", afterTransport: `\n<script>(${installTapFixture.toString()})()</script>` }, async ({ newContext, baseUrl }) => {
  for (const [name, modes] of [["mode 1000 (X10 bytes)", "\x1b[?1000h"], ["SGR pixels (1016)", "\x1b[?1000h\x1b[?1006h\x1b[?1016h"]] as const) {
    const context = await newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    try {
      await context.addInitScript(() => {
        localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "line", alertsOn: false, voiceInput: "on" }));
        localStorage.setItem("ovis:voice-engine", JSON.stringify("browser"));
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&modes=${encodeURIComponent(modes)}`);
      await page.locator(".pane-frame.is-current .xterm.enable-mouse-events").waitFor();
      const target = page.locator(".pane-frame.is-current .ghostty-row", { hasText: "TAP-ROW-5" }).first();
      await target.waitFor();
      const screen = await page.locator(".pane-frame.is-current .xterm-screen").boundingBox();
      const row = await target.boundingBox();
      const cellWidth = await target.evaluate((el) => el.getBoundingClientRect().width / Math.max(1, (el.textContent ?? "").length));
      assert.ok(screen, "the terminal grid");
      assert.ok(row, "the tapped row");
      const line = Math.round((row.y - screen.y) / row.height);
      const typed = () => page.evaluate(() => window.tapFixture.inputs.map((frame) => frame.text ?? "").join(""));
      const cdp = await context.newCDPSession(page);
      const at = { x: row.x + cellWidth * 4.5, y: row.y + row.height / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      if (modes === "\x1b[?1000h") {
        const press = `\x1b[M ${String.fromCharCode(32 + 5, 32 + line + 1)}`;
        await page.waitForFunction((press) => window.tapFixture.inputs.some((frame) => frame.text === press), press).catch(() => undefined);
        assert.ok((await typed()).includes(press), `${name}: the tap is a press on the tapped cell (sent ${JSON.stringify(await typed())})`);
        assert.ok((await typed()).includes(`\x1b[M#${String.fromCharCode(32 + 5, 32 + line + 1)}`), `${name}: the tap's release follows its press`);
      } else {
        await page.waitForFunction(() => /\x1b\[<0;\d+;\d+m/.test(window.tapFixture.inputs.map((frame) => frame.text ?? "").join(""))).catch(() => undefined);
        const told = /\x1b\[6;(\d+);(\d+)t/.exec(await typed());
        const pressed = /\x1b\[<0;(\d+);(\d+)M/.exec(await typed());
        assert.ok(told, `${name}: the terminal answered the size report (${JSON.stringify(await typed())})`);
        assert.ok(pressed, `${name}: a press (${JSON.stringify(await typed())})`);
        assert.ok((await typed()).includes(`\x1b[<0;${pressed[1]};${pressed[2]}m`), `${name}: the tap's release follows its press at the same pixels (${JSON.stringify(await typed())})`);
        const [, cellHeight, cellPixels] = told.map(Number);
        assert.deepEqual([Math.floor(Number(pressed[1]) / cellPixels!), Math.floor(Number(pressed[2]) / cellHeight!)], [4, line],
          `${name}: the press's pixels name the tapped cell in the pixels the size report gave`);
      }
      console.log(`PASS ${name}: a tap on a 3x phone reaches the program on the tapped cell`);
      const draft = page.getByRole("textbox", { name: "Terminal input line" });
      await draft.fill("unfinished");
      const paste = "row1\nrow2";
      const field = page.locator(".pane-frame.is-current .xterm-helper-textarea");
      await field.focus();
      const prior = await typed();
      await field.evaluate((el, text) => {
        const data = new DataTransfer();
        data.setData("text/plain", text);
        el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
      }, paste);
      const review = page.getByRole("alertdialog");
      await review.waitFor();
      assert.equal(await typed(), prior, "grid paste waits for review even with the input line open");
      await review.getByRole("button", { name: "Paste", exact: true }).tap();
      await page.waitForFunction(() => window.tapFixture.inputs.some((frame) => frame.text?.includes("row2")));
      assert.equal((await typed()).slice(prior.length), "row1\rrow2", "only the grid receives the approved paste");
      assert.equal(await draft.inputValue(), "unfinished");
      await draft.fill("");
      const read = page.getByRole("button", { name: "Reading mode", exact: true });
      const arrows = page.locator('.key-bar [data-key="panel:arrows"]');
      const toggle = page.locator('.key-bar [data-key="direct"]');
      for (const owner of [".terminal-input", ".key-bar-mic"]) {
        const mic = page.locator(`${owner} .voice-mic`);
        await mic.tap();
        for (const phase of ["recording", "transcribing"]) {
          await page.locator(`${owner} .voice-mic-wrap[data-state="${phase}"]`).waitFor();
          await arrows.tap();
          assert.ok(await read.isDisabled(), `${owner}: reading cannot discard a ${phase} take`);
          assert.ok(await toggle.isDisabled(), `${owner}: switching editors cannot discard a ${phase} take`);
          await arrows.tap();
          if (phase === "recording") await mic.tap();
        }
        await page.evaluate(() => window.tapFixture.finish?.());
        if (owner === ".terminal-input") await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>(".terminal-input-text")?.value === "dictated");
        else await page.waitForFunction(() => window.tapFixture.inputs.some((frame) => frame.type === "insert" && frame.text === "dictated"));
        await toggle.tap();
      }
      await draft.fill("unsent");
      await arrows.tap();
      const before = await page.evaluate(() => window.tapFixture.inputs.length);
      await read.tap();
      const exit = page.getByRole("button", { name: "Exit reading mode" });
      await exit.waitFor();
      await page.getByRole("button", { name: "Read a copy" }).tap();
      const copy = page.getByRole("dialog", { name: "Read a copy" });
      await copy.getByRole("searchbox").fill("COPY-HIT");
      await copy.getByRole("button", { name: "Next match" }).tap();
      assert.equal(await copy.getByRole("status").innerText(), "2 of 2");
      assert.ok(await copy.locator(".terminal-select-body").evaluate(body => body.scrollTop > 0));
      await copy.getByRole("button", { name: "Done" }).tap();
      await exit.waitFor();
      assert.equal(await draft.count(), 0);
      assert.equal(await page.evaluate(() => window.tapFixture.offset), 0);
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, -120);
      await page.waitForFunction(() => window.tapFixture.offset > 0);
      await page.touchscreen.tap(at.x, at.y);
      await page.keyboard.press("ArrowUp");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: at.y + 60 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.locator(".pane-frame.is-current .xterm-helper-textarea").evaluate((field: HTMLTextAreaElement) => {
        field.focus();
        const data = new DataTransfer();
        data.setData("text/plain", "unsent paste");
        field.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
        field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
        window.tapFixture.output?.("\x1b[HReading still receives output");
      });
      await page.locator(".ghostty-row", { hasText: "Reading still receives output" }).first().waitFor();
      assert.equal(await page.evaluate(() => document.activeElement instanceof HTMLTextAreaElement), false);
      assert.deepEqual(await page.evaluate((index) => window.tapFixture.inputs.slice(index), before), [], "reading sends no keys, mouse reports, paste or drop");
      await exit.tap();
      assert.equal(await draft.inputValue(), "unsent");
      await page.touchscreen.tap(at.x, at.y);
      await page.waitForFunction((index) => window.tapFixture.inputs.length > index, before);
      console.log(`PASS ${name}: reading preserves the draft and live output, and exiting restores input`);
    } finally {
      await context.close();
    }
  }
});
