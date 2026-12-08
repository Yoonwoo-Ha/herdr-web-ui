/**
 * A pane open on a desktop and a phone: coming back to the desktop sends its size, and the program's redraw is drawn
 * whole. The program here redraws as agy 1.5.25 does after a resize: a synchronized update that erases its screen and
 * closes, a clear 140 ms later, then the redraw. Everything the desktop page receives comes 80 ms late. Every animation
 * frame of the desktop from its return on shows the program's 13 rows; before, it showed the erased screen for ~150 ms.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { herdrRpc } from "../server/herdr/client.ts";
import { delayInbound } from "./delay-inbound.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRow, shownRows } from "./shown-rows.ts";

const DELAY_MS = 80;
const ROWS = 13;

/** agy's redraw after a resize, in its parts and with its gaps (term-input-flicker lane, evidence/resize-flash.json) */
const PROGRAM = String.raw`
import os, signal, time
def screen(label):
    return "\r\n".join(f"{label} row {i}" for i in range(${ROWS})).encode()
os.write(1, b"\x1b[2J\x1b[3J\x1b[H" + screen("start"))
pending = 0
def winch(*_):
    global pending
    pending += 1
signal.signal(signal.SIGWINCH, winch)
done = 0
while True:
    if pending == done:
        signal.pause()
        continue
    done = pending
    os.write(1, b"\x1b[?2026h\x1b[?25l\r\x1b[12A\x1b[J\x1b[A\x1b[20Cstatus\r\x1b[?2026l")
    time.sleep(0.14)
    os.write(1, b"\x1b[2J\x1b[3J\x1b[H")
    time.sleep(0.01)
    os.write(1, screen(f"redraw-{done}"))
`;

interface Frame { t: number; filled: number; first: string }
interface Arrival { t: number; size: number; zstd: boolean }
declare global { interface Window { redrawFrames: { frames: Frame[]; recording: boolean }; sentSizes: [number, number][]; ptyArrivals: Arrival[] } }

/**
 * An init script, after delayInbound: when each pane output message reaches the page's handlers (its size and whether it
 * came compressed), for a failure to say whether the program's output paused longer than the redraw hold (#5454).
 */
function recordPtyArrivals(): void {
  const arrivals: Arrival[] = window.ptyArrivals = [];
  const Base = window.WebSocket;
  window.WebSocket = class extends Base {
    constructor(...args: ConstructorParameters<typeof WebSocket>) {
      super(...args);
      this.addEventListener("message", (event) => {
        const data = (event as MessageEvent).data;
        if (typeof data === "string" && data.startsWith('{"type":"pty-data"')) arrivals.push({ t: performance.now(), size: data.length, zstd: data.includes('"zstd":') });
      });
    }
  };
}

/** An init script: the sizes the page's sockets send for a pane (an attach's or a resize's), in order. */
function recordSentSizes(): void {
  const sizes: [number, number][] = window.sentSizes = [];
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (this: WebSocket, data: Parameters<WebSocket["send"]>[0]) {
    if (typeof data === "string" && /"type":"(attach|resize)"/.test(data)) {
      const { cols, rows } = JSON.parse(data) as { cols: number; rows: number };
      sizes.push([cols, rows]);
    }
    send.call(this, data);
  };
}

/** Records, at the start of every animation frame, how many of the pane's rows show text, and its first row. */
function startRecording(rowSelector: string): void {
  const state = window.redrawFrames = { frames: [] as Frame[], recording: true };
  const frame = (): void => {
    if (!state.recording) return;
    const rows = [...document.querySelectorAll(rowSelector)].map((row) => row.textContent ?? "").filter((text) => /\S/.test(text));
    state.frames.push({ t: performance.now(), filled: rows.length, first: rows[0]?.trim() ?? "" });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const rowsInclude = (page: Page, rows: string, text: string) => page.waitForFunction(
  ([rows, text]) => document.querySelector(rows)?.textContent?.includes(text) ?? false, [rows, text] as const, { timeout: 30_000 },
).catch(async (error: unknown) => {
  const now = await page.evaluate((rows) => document.querySelector(rows)?.textContent?.replace(/\s+/g, " ") ?? "(no rows)", rows);
  throw new Error(`the rows never showed ${JSON.stringify(text)}; they show ${JSON.stringify(now.slice(-300))}`, { cause: error });
});

/** the program's screen once it has not changed for half a second: which redraw it shows (0 before any) */
async function settledRedraw(page: Page, rows: string): Promise<number> {
  await rowsInclude(page, rows, ` row ${ROWS - 1}`);
  const label = await page.evaluate((rows) => new Promise<string>((done) => {
    const read = () => document.querySelector(rows)?.textContent?.match(/(start|redraw-\d+) row 0/)?.[1] ?? "";
    let last = read();
    let since = performance.now();
    const frame = (): void => {
      const now = read();
      if (now !== last) { last = now; since = performance.now(); }
      if (last && performance.now() - since >= 500) done(last);
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }), rows);
  return label === "start" ? 0 : Number(label.slice("redraw-".length));
}

await withLiveBrowser({ tempPrefix: "ovis-resize-redraw-" }, async ({ root, origin, createWorkspace, openPage, evidence }) => {
  writeFileSync(join(root, "agy-like.py"), PROGRAM);
  const ws = await createWorkspace({ cwd: root, label: "ovis-test-resize-redraw" });
  const pane = ws.root_pane.pane_id;
  const url = `${origin}/?pane=${encodeURIComponent(pane)}`;
  const rows = shownRows();
  await openPage({
    viewport: { width: 1280, height: 900 },
    settings: { language: "en" },
    url,
    beforeGoto: async (_page, context) => {
      await context.addInitScript(delayInbound, DELAY_MS);
      await context.addInitScript(recordSentSizes);
      await context.addInitScript(recordPtyArrivals);
    },
  }, async ({ page: desktop }) => {
    await desktop.locator(rows).first().waitFor({ timeout: 30_000 });
    // the program starts once the pty has the desktop's size: herdr's own repaint of the old screen then comes
    // before the program's erase on the resize below, as on a slow runner (it once opened the hold and spent it)
    const sent = await desktop.waitForFunction(() => window.sentSizes.at(-1) ?? null, null, { timeout: 30_000 });
    const [cols, height] = await sent.jsonValue() as [number, number];
    await herdrRpc("pane.send_text", { pane_id: pane, text: `until [ "$(stty size)" = "${height} ${cols}" ]; do sleep 0.05; done; python3 -u agy-like.py\r` });
    const first = await settledRedraw(desktop, rows);

    // the phone opens the pane: the pty takes its size, and the program redraws for it
    await openPage({ phone: true, settings: { language: "en" }, url }, async ({ page: phone }) => {
      await rowsInclude(desktop, rows, `redraw-${first + 1} row ${ROWS - 1}`);
      const before = await settledRedraw(desktop, rows);
      if (evidence) await desktop.screenshot({ path: join(evidence, "resize-redraw-desktop-before.png") });

      // back on the desktop: its window takes the focus, it sends its size, the program redraws in parts
      await desktop.evaluate(startRecording, shownRow());
      await desktop.bringToFront();
      await desktop.evaluate(() => window.dispatchEvent(new Event("focus")));
      await rowsInclude(desktop, rows, `redraw-${before + 1} row ${ROWS - 1}`);
      await desktop.evaluate(() => new Promise<void>((done) => { let left = 10; const next = () => (--left <= 0 ? done() : requestAnimationFrame(next)); requestAnimationFrame(next); }));
      const frames = await desktop.evaluate(() => { window.redrawFrames.recording = false; return window.redrawFrames.frames; });
      if (evidence) {
        writeFileSync(join(evidence, "resize-redraw-frames.json"), JSON.stringify(frames, null, 1));
        await desktop.screenshot({ path: join(evidence, "resize-redraw-desktop-after.png") });
        await phone.screenshot({ path: join(evidence, "resize-redraw-phone.png") });
      }
      const partial = frames.filter((frame) => frame.filled < ROWS);
      assert.ok(frames.length >= 10, `frames were recorded (${frames.length})`);
      assert.ok(frames.some((frame) => frame.first.startsWith(`redraw-${before + 1}`)), "the redraw was drawn");
      const start = frames[0]!.t;
      const arrivals = partial.length === 0 ? [] : (await desktop.evaluate(() => window.ptyArrivals))
        .filter((arrival) => arrival.t >= start - 100 && arrival.t <= partial.at(-1)!.t + 300)
        .map((arrival) => `${Math.round(arrival.t - start)}ms ${arrival.size}${arrival.zstd ? " zstd" : ""}`);
      assert.deepEqual(partial.map((frame) => `${Math.round(frame.t - start)}ms: ${frame.filled} rows, ${JSON.stringify(frame.first)}`), [],
        `the desktop showed the program's erased screen in ${partial.length} of ${frames.length} frames at an ${DELAY_MS} ms delay; pane output reached the page at ${JSON.stringify(arrivals)}`);
      console.log(`ok ${frames.length} frames, every one with the program's ${ROWS} rows`);
    });
  });
  console.log(`PASS a redraw after a resize this viewer sent is drawn whole, never the screen the program erased first (${DELAY_MS} ms delay)`);
});
