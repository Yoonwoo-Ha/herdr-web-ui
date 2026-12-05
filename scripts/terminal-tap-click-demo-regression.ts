/**
 * A tap on a phone is the click a program that reads the mouse asked for, in the program's own mouse mode as
 * herdr-core streams it: mode 1000 alone (X10 bytes), and SGR pixels (1016), whose pixels are the ones the
 * terminal's size report gave the program (Textual reads them so), on a 3x screen.
 */
import assert from "node:assert/strict";
import panes from "../site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";

interface Frame { type: string; pane_id?: string; text?: string }
declare global { interface Window { tapFixture: { inputs: Frame[] } } }

function installTapFixture(): void {
  const modes = new URL(location.href).searchParams.get("modes") ?? "";
  const screen = `\x1b[?1049h${modes}\x1b[H\x1b[2J${Array.from({ length: 12 }, (_, i) => `TAP-ROW-${i}`).join("\r\n")}\x1b[16t`;
  const state: Window["tapFixture"] = { inputs: [] };
  window.tapFixture = state;
  const Demo = window.WebSocket;
  const Recorded = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols) as WebSocket & { push(frame: Record<string, unknown>): void };
    const push = socket.push.bind(socket);
    // the demo's own recording would draw over the fixture's screen
    socket.push = (frame) => { if (frame.type !== "pty-data" || frame.fixture === "tap") push(frame); };
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw)) as Frame;
      if (frame.type === "input") state.inputs.push(frame);
      send(raw);
      if (frame.type === "attach" && frame.pane_id) socket.push({ type: "pty-data", fixture: "tap", pane_id: frame.pane_id, data: screen });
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
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "line", alertsOn: false })));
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
    } finally {
      await context.close();
    }
  }
});
