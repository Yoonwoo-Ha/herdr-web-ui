/**
 * A syllable a Korean input method commits stays on the screen until the shell's echo of it is drawn. Everything
 * the page receives comes 80 ms late here, as over a relay or a slow link. CDP composes 안녕하세요 in 2-set order
 * (Input.imeSetComposition per jamo, Input.insertText for each commit) in Direct typing, and every animation frame
 * from a commit on shows each syllable committed so far, in the rows or in the input layer's view of what waits for
 * its echo. Before, each one was gone until its echo came. At a masked prompt (`read -s`) nothing sent is drawn.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import { herdrRpc } from "../server/herdr/client.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRows } from "./shown-rows.ts";

const ECHO_DELAY_MS = 80;

interface Frame { t: number; rows: string; echo: string }
interface EchoGap { commits: number[]; frames: Frame[]; recording: boolean }
declare global { interface Window { echoGap: EchoGap } }

/** Every message the page's sockets receive is handed on `delay` ms late, in order. */
function delayInbound(delay: number): void {
  const Real = window.WebSocket;
  const late = new WeakMap<EventListenerOrEventListenerObject, EventListener>();
  const wrap = (listener: EventListenerOrEventListenerObject): EventListener => {
    let wrapped = late.get(listener);
    if (!wrapped) {
      wrapped = function (this: WebSocket, event: Event) {
        setTimeout(() => typeof listener === "function" ? listener.call(this, event) : listener.handleEvent(event), delay);
      };
      late.set(listener, wrapped);
    }
    return wrapped;
  };
  class Delayed extends Real {
    override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
      if (listener) super.addEventListener(type, type === "message" ? wrap(listener) : listener, options);
    }
    override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
      if (listener) super.removeEventListener(type, type === "message" ? late.get(listener) ?? listener : listener, options);
    }
    override set onmessage(listener: ((event: MessageEvent) => void) | null) {
      super.onmessage = listener ? wrap(listener as EventListener) as (event: MessageEvent) => void : null;
    }
    override get onmessage(): ((event: MessageEvent) => void) | null { return super.onmessage; }
  }
  window.WebSocket = Delayed;
  const state: EchoGap = window.echoGap = { commits: [], frames: [], recording: false };
  document.addEventListener("compositionend", () => { if (state.recording) state.commits.push(performance.now()); }, true);
}

/** Records, at the start of every animation frame, the pane's rows and the input layer's held text as they are painted. */
function startRecording(rowsSelector: string): void {
  const state = window.echoGap;
  state.frames = [];
  state.commits = [];
  state.recording = true;
  const shown = (element: HTMLElement | null): string => element && element.style.display !== "none" ? element.textContent ?? "" : "";
  const frame = (): void => {
    if (!state.recording) return;
    state.frames.push({
      t: performance.now(),
      rows: document.querySelector(rowsSelector)?.textContent ?? "",
      echo: shown(document.querySelector<HTMLElement>(".composition-echo")),
    });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const stopRecording = (page: Page) => page.evaluate(() => {
  window.echoGap.recording = false;
  return { frames: window.echoGap.frames, commits: window.echoGap.commits };
});

const animationFrames = (page: Page, count: number): Promise<void> => page.evaluate((count) => new Promise<void>((done) => {
  let left = count;
  const next = (): void => { if (--left <= 0) done(); else requestAnimationFrame(next); };
  requestAnimationFrame(next);
}), count);

/** 2-set Korean: each syllable's jamo compose it, and the next syllable's first jamo commits it. */
async function typeKorean(page: Page, cdp: CDPSession, syllables: readonly (readonly string[])[]): Promise<void> {
  for (const steps of syllables) {
    for (const preedit of steps) {
      await cdp.send("Input.imeSetComposition", { text: preedit, selectionStart: preedit.length, selectionEnd: preedit.length });
      await animationFrames(page, 3);
    }
    await cdp.send("Input.insertText", { text: steps[steps.length - 1]! });
    await animationFrames(page, 3);
  }
}

const strip = (text: string): string => text.replace(/\s+/g, "");

await withLiveBrowser({ tempPrefix: "ovis-ime-echo-gap-" }, async ({ root, origin, createWorkspace, openPage, evidence }) => {
  const ws = await createWorkspace({ cwd: root, label: "ovis-test-ime-echo-gap" });
  const pane = ws.root_pane.pane_id;
  await openPage({
    viewport: { width: 1280, height: 900 },
    settings: { language: "en", terminalInputMode: "direct" },
    url: `${origin}/?pane=${encodeURIComponent(pane)}`,
    beforeGoto: async (_page, context) => { await context.addInitScript(delayInbound, ECHO_DELAY_MS); },
  }, async ({ page, context }) => {
    const rows = shownRows();
    await page.locator(rows).first().waitFor({ timeout: 30_000 });
    const keyboard = page.locator(".xterm-helper-textarea").first();
    await keyboard.focus();
    const cdp = await context.newCDPSession(page);
    const rowsNow = () => page.evaluate((rows) => document.querySelector(rows)?.textContent?.replace(/\s+/g, "") ?? "", rows);
    const rowsBecome = (test: string, text: string) => page.waitForFunction(([rows, test, text]) => {
      const now = document.querySelector(rows)?.textContent?.replace(/\s+/g, "") ?? "";
      return test === "ends" ? now.endsWith(text) : test === "is" ? now === text : now.includes(text);
    }, [rows, test, text] as const, { timeout: 15_000 }).catch(async (error: unknown) => {
      throw new Error(`the rows never ${test} ${JSON.stringify(text)}; they end ${JSON.stringify((await rowsNow()).slice(-60))}`, { cause: error });
    });

    // the shell takes input once a key typed comes back: x, then Backspace; the echo of x shows the delay is on
    await page.waitForFunction((rows) => /\S/.test(document.querySelector(rows)?.textContent ?? ""), rows, { timeout: 30_000 });
    const prompt = await rowsNow();
    const typedAt = Date.now();
    await page.keyboard.press("x");
    await rowsBecome("ends", `${prompt}x`.slice(-12));
    assert.ok(Date.now() - typedAt >= ECHO_DELAY_MS, `the echo came at least ${ECHO_DELAY_MS} ms late (${Date.now() - typedAt})`);
    await page.keyboard.press("Backspace");
    await rowsBecome("is", prompt);

    await page.evaluate(startRecording, rows);
    const syllables = [["ㅇ", "아", "안"], ["ㄴ", "녀", "녕"], ["ㅎ", "하"], ["ㅅ", "세"], ["ㅇ", "요"]] as const;
    await typeKorean(page, cdp, syllables);
    const typed = syllables.map((steps) => steps[steps.length - 1]).join("");
    await rowsBecome("includes", typed);
    await animationFrames(page, 3);
    const run = await stopRecording(page);
    if (evidence) writeFileSync(join(evidence, "ime-echo-gap-frames.json"), JSON.stringify(run, null, 1));
    assert.equal(run.commits.length, syllables.length, `every syllable was committed (${run.commits.length})`);
    const missing: string[] = [];
    for (const frame of run.frames) {
      const committed = run.commits.filter((t) => t <= frame.t).length;
      const expected = typed.slice(0, committed);
      if (committed > 0 && !(strip(frame.rows) + strip(frame.echo)).includes(expected)) {
        missing.push(`${Math.round(frame.t - run.commits[0]!)}ms: wanted ${expected}, rows end ${JSON.stringify(strip(frame.rows).slice(-8))} held ${JSON.stringify(frame.echo)}`);
      }
    }
    const after = run.frames.filter((frame) => frame.t >= run.commits[0]!).length;
    assert.ok(after >= 10, `frames were recorded while typing (${after})`);
    assert.deepEqual(missing, [], `a committed syllable was on no layer in ${missing.length} of ${after} frames at an ${ECHO_DELAY_MS} ms echo`);
    assert.equal(run.frames.at(-1)!.echo, "", "nothing is held once every echo is drawn");
    console.log(`ok ${typed}: every committed syllable shown in all ${after} frames at an ${ECHO_DELAY_MS} ms echo`);

    // a masked prompt echoes nothing: the input layer draws none of what is typed there
    // the line typed above is cleared through the page, the command goes to herdr directly: it waits for the clear
    await page.keyboard.press("Control+U");
    await rowsBecome("is", prompt);
    await herdrRpc("pane.send_text", { pane_id: pane, text: "read -s -p 'Password: ' answer; echo; echo read-done\r" });
    await rowsBecome("ends", "Password:");
    await keyboard.focus();
    await page.evaluate(startRecording, rows);
    await typeKorean(page, cdp, [["ㅂ", "비"]]);
    await animationFrames(page, 30);
    const masked = await stopRecording(page);
    assert.equal(masked.commits.length, 1, "the syllable at the masked prompt was committed");
    const drawn = masked.frames.filter((frame) => frame.t >= masked.commits[0]! && frame.echo !== "");
    assert.deepEqual(drawn.map((frame) => frame.echo), [], "nothing typed at a masked prompt is drawn by the input layer");
    await page.keyboard.press("Enter");
    await rowsBecome("includes", "read-done");
    console.log("ok masked prompt: nothing held");
    console.log(`PASS a committed Korean syllable stays shown until its ${ECHO_DELAY_MS} ms echo is drawn, and nothing is held at a masked prompt`);
  });
});
