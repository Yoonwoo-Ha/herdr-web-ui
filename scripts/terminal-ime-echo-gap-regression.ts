/**
 * A syllable a Korean input method commits stays on the screen until the shell's echo of it is drawn. Everything
 * the page receives comes 80 ms late here, as over a relay or a slow link. CDP composes 안녕하세요 in 2-set order
 * (Input.imeSetComposition per jamo, Input.insertText for each commit) in Direct typing, and every animation frame
 * from a commit on shows each syllable committed so far in the rows: the renderer draws what waits for its echo in its
 * cells, as the echo will. Before, each one was gone until its echo came. At a masked prompt (`read -s`) nothing sent
 * is drawn.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import { herdrRpc, paneRead, paneSendKeys, paneSendText } from "../apps/host/herdr/client.ts";
import { waitUntil } from "./browser-page.ts";
import { delayInbound } from "./delay-inbound.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRows } from "./shown-rows.ts";

const ECHO_DELAY_MS = 80;

interface Frame { t: number; rows: string }
interface EchoGap { commits: number[]; frames: Frame[]; recording: boolean }
declare global { interface Window { echoGap: EchoGap } }

/** The commits and frames recorded, from the first page load on. */
function recordCommits(): void {
  const state: EchoGap = window.echoGap = { commits: [], frames: [], recording: false };
  document.addEventListener("compositionend", () => { if (state.recording) state.commits.push(performance.now()); }, true);
}

/**
 * Records, for every animation frame, the pane's rows as they are painted, held text included: read after the frame's
 * other animation-frame callbacks (the terminal draws held text in its own) and its paint, from a message posted in it.
 * The rows change only in those callbacks, so the read is the painted frame; it is timed at the frame, since a commit
 * that comes between the paint and the read is the next frame's to show.
 */
function startRecording(rowsSelector: string): void {
  const state = window.echoGap;
  state.frames = [];
  state.commits = [];
  state.recording = true;
  const painted = new MessageChannel();
  painted.port1.onmessage = (event: MessageEvent<number>) => {
    if (state.recording) state.frames.push({ t: event.data, rows: document.querySelector(rowsSelector)?.textContent ?? "" });
  };
  const frame = (): void => {
    if (!state.recording) return;
    painted.port2.postMessage(performance.now());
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
    beforeGoto: async (_page, context) => {
      await context.addInitScript(delayInbound, ECHO_DELAY_MS);
      await context.addInitScript(recordCommits);
    },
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
      if (committed > 0 && !strip(frame.rows).includes(expected)) {
        missing.push(`${Math.round(frame.t - run.commits[0]!)}ms: wanted ${expected}, rows end ${JSON.stringify(strip(frame.rows).slice(-8))}`);
      }
    }
    const after = run.frames.filter((frame) => frame.t >= run.commits[0]!).length;
    assert.ok(after >= 10, `frames were recorded while typing (${after})`);
    const commitsAt = run.commits.map((t) => `${Math.round(t - run.commits[0]!)}ms`).join(", ");
    assert.deepEqual(missing, [], `a committed syllable was on no layer in ${missing.length} of ${after} frames at an ${ECHO_DELAY_MS} ms echo (commits at ${commitsAt})`);
    console.log(`ok ${typed}: every committed syllable shown in all ${after} frames at an ${ECHO_DELAY_MS} ms echo`);
    // once every echo is in, the rows show the shell's own line, once: no held text drawn beside or after it
    await rowsBecome("is", prompt + typed);

    // a masked prompt echoes nothing: none of what is typed there is drawn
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
    const drawn = masked.frames.filter((frame) => frame.t >= masked.commits[0]! && frame.rows.includes("\ube44"));
    assert.deepEqual(drawn.map((frame) => frame.rows.trimEnd().slice(-20)), [], "nothing typed at a masked prompt is drawn");
    await page.keyboard.press("Enter");
    await rowsBecome("includes", "read-done");
    console.log("ok masked prompt: nothing held");
    console.log(`PASS a committed Korean syllable stays shown until its ${ECHO_DELAY_MS} ms echo is drawn, and nothing is held at a masked prompt`);
  });

  const log = join(root, "codex-input.hex");
  writeFileSync(log, "");
  await paneSendText(pane, `python3 -u '${resolve("scripts/fixtures/modifier-probe.py")}' '${log}' codex`);
  await paneSendKeys(pane, ["Enter"]);
  await waitUntil(async () => (await paneRead({ paneId: pane, source: "visible" })).text.includes("PROBE READY codex"), "Codex input recorder");
  const bytes = () => Buffer.from(readFileSync(log, "utf8"), "hex").toString();
  await openPage({
    phone: true, settings: { language: "en", terminalInputMode: "direct" },
    contextOptions: { userAgent: "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/159.0.0.0 Mobile Safari/537.36" },
    storage: { [`ovis:view:${pane}`]: "terminal" },
    url: `${origin}/?pane=${encodeURIComponent(pane)}`,
  }, async ({ page, context }) => {
    await page.locator(shownRows(), { hasText: "PROBE READY codex" }).waitFor();
    await page.locator(".pane-frame.is-current .xterm-helper-textarea").focus();
    const cdp = await context.newCDPSession(page);
    const before = bytes().length;
    const key = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65 };
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await cdp.send("Input.imeSetComposition", { text: "a", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await cdp.send("Input.insertText", { text: "aq" });
    await page.keyboard.type("qq");
    await page.keyboard.press("Enter");
    await waitUntil(() => bytes().slice(before).endsWith("\r"), "Android direct typing reached the PTY");
    assert.equal(bytes().slice(before), "aqqq\r", "the first letter belongs to the IME commit and repeated keys still count");
  });
  await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "codex", state: "idle" });
  for (const phone of [false, true]) {
    await openPage({
      phone, settings: { language: "en", defaultView: "terminal", terminalInputMode: "direct" },
      url: `${origin}/?pane=${encodeURIComponent(pane)}`,
    }, async ({ page, context }) => {
      await page.locator(shownRows(), { hasText: "PROBE READY codex" }).waitFor();
      const keyboard = page.locator(".pane-frame.is-current .xterm-helper-textarea");
      await keyboard.focus();
      const cdp = await context.newCDPSession(page);
      const before = bytes().length;
      for (const [key, next] of [["Enter", "x"], ["Shift+Enter", "y"]] as const) {
        await cdp.send("Input.imeSetComposition", { text: "해줘", selectionStart: 2, selectionEnd: 2 });
        await page.keyboard.press(key);
        await page.keyboard.press(next);
      }
      await waitUntil(() => bytes().slice(before).endsWith("y"), "the key after Shift+Enter");
      const word = "\x1b[200~해줘\x1b[201~";
      assert.equal(bytes().slice(before), `${word}\rx${word}\x1b[200~\r\x1b[201~y`, "Enter submits before x and Shift+Enter stays inside the draft");
    });
  }
  console.log("PASS Codex receives an IME commit before Enter or a literal newline on desktop and phone");
});
