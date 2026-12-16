/**
 * Typing drawn ahead of its echo (apps/web/src/lib/terminalInput/predict.ts), on a real herdr-core pane and a real bash,
 * the setting at Always. The page holds every message from the PC while a check looks at the frame a key drew, and lets
 * them go after (PE_DEMO_DELAY_MS, unset by default, also delays each message that many ms to show the latency demo).
 * At 1440x900 and 390x844 (the phone draws through the native scroller):
 * - a key typed after the line's first echo is drawn in the first frame after its keydown, underlined, before any echo;
 * - `read -s`, a getpass prompt (sudo's kind), `read -n1; read -s` and a program that turns echo off without a word:
 *   no frame draws a guess, and none shows a typed secret before the program prints it;
 * - less (the alternate screen) and vim, where installed, never get a guess;
 * - a paste is never guessed;
 * - on the desktop, a view scrolled back hides a guess still waiting for its echo.
 * Screenshots of each state go to UI_EVIDENCE_DIR. Needs `bun run build` first, and hc (OVIS_HC_BIN, else `hc` or
 * `herdr-core` on PATH, else ~/ovis-remote/bin/herdr-core).
 */
import assert from "node:assert/strict";
import type { Subprocess } from "bun";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { ensureEvidenceDir, launchBrowser, saveEvidence, withBrowserPage } from "./browser-page.ts";
import { assetsFor, ensureBuiltClient } from "./built-client.ts";
import { IsolatedCore, coreFolder, corePids, stoppedCleanly } from "./test-hc.ts";

const PROMPT = "PE> ";
const ROWS = ".pane-terminal[data-renderer='ghostty'] .ghostty-row";
const WAIT = { timeout: 15_000 } as const;
const evidence = ensureEvidenceDir();

function hcBin(): string {
  const found = process.env["OVIS_HC_BIN"] || Bun.which("hc") || Bun.which("herdr-core") || join(homedir(), "ovis-remote", "bin", "herdr-core");
  assert.ok(existsSync(found), `no herdr-core executable (${found})`);
  return found;
}

interface Frame { readonly rows: string[]; readonly predicted: string[] }
interface Probe {
  frames: Frame[];
  inputs: number;
  hold(): void;
  release(): void;
}
declare global { interface Window { __pe: Probe } }

/** In the page before it loads: messages from the PC can be held (and delayed `delayMs`), and every drawn frame is kept. */
function probe({ rows, delayMs }: { rows: string; delayMs: number }): void {
  const Native = WebSocket;
  const late = new WeakSet<Event>();
  const held: [WebSocket, MessageEvent][] = [];
  let holding = false;
  const state: Probe = {
    frames: [], inputs: 0,
    hold() { holding = true; },
    release() {
      holding = false;
      for (const [socket, event] of held.splice(0)) socket.dispatchEvent(event);
    },
  };
  window.__pe = state;
  class LateSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      this.addEventListener("message", (event) => {
        if (late.has(event)) return;
        event.stopImmediatePropagation();
        const copy = new MessageEvent("message", { data: event.data, origin: event.origin, lastEventId: event.lastEventId });
        late.add(copy);
        const deliver = (): void => { if (holding) held.push([this, copy]); else this.dispatchEvent(copy); };
        // the demo's network delay, when asked for: no check waits on it
        if (delayMs > 0) setTimeout(deliver, delayMs);
        else deliver();
      });
    }

    override send(data: Parameters<WebSocket["send"]>[0]): void {
      if (typeof data === "string" && data.startsWith('{"type":"input"')) state.inputs++;
      super.send(data);
    }
  }
  window.WebSocket = LateSocket;
  document.addEventListener("ovis-ghostty-drew", () => {
    state.frames.push({
      rows: [...document.querySelectorAll(rows)].map((row) => row.textContent ?? ""),
      predicted: [...document.querySelectorAll(".ghostty-predicted")].map((span) => span.textContent ?? ""),
    });
  }, true);
}

const frames = (page: Page): Promise<number> => page.evaluate(() => window.__pe.frames.length);
const framesSince = (page: Page, mark: number): Promise<Frame[]> => page.evaluate((from) => window.__pe.frames.slice(from), mark);
const showing = (page: Page, text: string): Promise<unknown> =>
  page.waitForFunction(([selector, wanted]) => [...document.querySelectorAll(selector)].some((row) => row.textContent?.includes(wanted)), [ROWS, text] as const, WAIT);
/** the line being typed: the last row with text */
const currentLine = (rows: readonly string[]): string => [...rows].reverse().find((row) => row.trim() !== "")?.trimEnd() ?? "";
/** the echo caught up: no guess is drawn and the line being typed reads `text` */
const settled = (page: Page, text: string): Promise<unknown> => page.waitForFunction(([selector, wanted]) => {
  const last = window.__pe.frames.at(-1);
  const rows = [...document.querySelectorAll(selector)].map((row) => row.textContent ?? "");
  const line = [...rows].reverse().find((row) => row.trim() !== "")?.trimEnd() ?? "";
  return document.querySelectorAll(".ghostty-predicted").length === 0 && (last === undefined || last.predicted.length === 0) && line === wanted.trimEnd();
}, [ROWS, text] as const, WAIT);
const nextFrame = async (page: Page, mark: number): Promise<Frame> => {
  await page.waitForFunction((from) => window.__pe.frames.length > from, mark, WAIT);
  return (await framesSince(page, mark))[0]!;
};
const inputsSent = (page: Page, count: number): Promise<unknown> => page.waitForFunction((n) => window.__pe.inputs >= n, count, WAIT);
const noGuess = (seen: Frame[], label: string): void => {
  const guessed = seen.filter((frame) => frame.predicted.length > 0);
  assert.deepEqual(guessed, [], `${label}: no frame draws a guess`);
};

/**
 * A fresh prompt line whose epoch is confirmed by `first`'s echo. A line starts only at a prompt drawn after the last
 * Enter, Ctrl+U or other key that ends one (terminalInput/predict.ts), so `first` must wait for the new prompt, not the
 * old line Ctrl+U emptied, which reads the same: a no-op command of its own (`: peN`) marks the row above it. Readline
 * turns bracketed paste on before it draws its prompt; Ctrl+L, which turns it off and on again, is never sent.
 */
let lineMarks = 0;
async function promptAfter(page: Page, previousRow: string): Promise<void> {
  await page.waitForFunction(([selector, prompt, marked]) => {
    const rows = [...document.querySelectorAll(selector)].map((row) => row.textContent?.trimEnd() ?? "").filter((row) => row !== "");
    return rows.at(-1) === prompt && rows.at(-2) === marked;
  }, [ROWS, PROMPT.trimEnd(), previousRow] as const, WAIT);
}

async function freshLine(page: Page, first: string): Promise<void> {
  const mark = `: pe${++lineMarks}`;
  await page.keyboard.press("Control+U");
  await page.keyboard.type(mark);
  await settled(page, PROMPT + mark);
  await page.keyboard.press("Enter");
  await promptAfter(page, PROMPT + mark);
  await page.keyboard.type(first);
  await settled(page, PROMPT + first);
}

async function flow(page: Page, label: string, desktop: boolean): Promise<void> {
  const shot = (name: string) => saveEvidence(page, evidence, `predict-echo-${label}-${name}.png`);
  await showing(page, PROMPT);
  await page.locator(".xterm-helper-textarea").focus();

  // The first key requests the typing lease. Only a later prompt can start a line with that lease.
  await freshLine(page, "x");
  await freshLine(page, "e");
  let line = PROMPT + "e";
  for (const key of "cho") {
    await page.evaluate(() => window.__pe.hold());
    const mark = await frames(page);
    await page.keyboard.press(key);
    const first = await nextFrame(page, mark);
    await page.evaluate(() => window.__pe.release());
    line += key;
    assert.ok(currentLine(first.rows) === line && first.predicted.join("").includes(key),
      `${label}: "${key}" is drawn in the first frame after its keydown (${JSON.stringify(first)})`);
    await settled(page, line);
  }
  await page.evaluate(() => window.__pe.hold());
  const held = await frames(page);
  await page.keyboard.press("x");
  assert.ok((await nextFrame(page, held)).predicted.includes("x"), `${label}: a key waiting for its echo is drawn underlined`);
  await shot("guess-underlined");
  await page.evaluate(() => window.__pe.release());
  await settled(page, line + "x");
  console.log("ok", label, "keys after the line's first are drawn before their echo");

  // echo off: nothing typed is drawn, in any frame, until Enter. Each read has a secret and a result marker of its own, so
  // an earlier read's result on the screen cannot end the frames looked at, and at least one frame must show the read waiting
  const page_ = desktop ? "d" : "p";
  for (const [i, [command, prompt, name]] of ([
    [`read -s -p 'Secret: ' s; echo "[R0${page_}:$s]"`, "Secret: ", "read-s"],
    [`python3 -c 'import getpass; print("[R1${page_}:" + getpass.getpass("Pw: ") + "]")'`, "Pw: ", "getpass"],
    [`read -n1 -p 'A: ' a; read -s -p 'B: ' s; echo "[R2${page_}:$s]"`, "A: ", "read-n1-then-s"],
  ] as const).entries()) {
    const secret = `hunter${i}${page_}`;
    const result = `[R${i}${page_}:${secret}]`;
    await freshLine(page, "e");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(command);
    await page.evaluate(() => window.__pe.hold());
    await page.keyboard.press("Enter");
    const mark = await frames(page);
    await page.evaluate(() => window.__pe.release());
    // the program's own prompt, on the line being typed
    const waiting = name === "read-n1-then-s" ? "A: qB:" : prompt.trimEnd();
    await page.waitForFunction(([selector, wanted]) => {
      const rows = [...document.querySelectorAll(selector)].map((row) => row.textContent ?? "");
      return ([...rows].reverse().find((row) => row.trim() !== "")?.trimEnd() ?? "").startsWith(wanted);
    }, [ROWS, prompt.trimEnd()] as const, WAIT);
    if (name === "read-n1-then-s") {
      await page.keyboard.press("q");
      await settled(page, "A: qB:");
    }
    const sent = await page.evaluate(() => window.__pe.inputs);
    await page.keyboard.type(secret);
    await inputsSent(page, sent + secret.length);
    await shot(`${name}-typed`);
    await page.keyboard.press("Enter");
    await showing(page, result);
    const seen = await framesSince(page, mark);
    const end = seen.findIndex((frame) => frame.rows.some((row) => row.includes(result)));
    const before = seen.slice(0, end);
    const active = before.filter((frame) => currentLine(frame.rows).startsWith(waiting));
    assert.ok(end > 0 && active.length > 0, `${label} ${name}: frames drawn while the read waited (${before.length} before the result, ${active.length} waiting)`);
    noGuess(before, `${label} ${name}`);
    assert.deepEqual(active.filter((frame) => currentLine(frame.rows).slice(waiting.length).trim() !== ""), [],
      `${label} ${name}: no frame shows a typed character after the prompt`);
    assert.deepEqual(before.filter((frame) => frame.rows.some((row) => row.includes(secret))), [], `${label} ${name}: no frame shows the secret before its result`);
    console.log("ok", label, name, "shows nothing typed in", active.length, "frames while it waited");
  }

  // the alternate screen: less and vim, each where installed (the pen-cc VMs carry vim alone)
  const pagers = { less: Bun.which("less") !== null, vim: Bun.which("vim") !== null };
  assert.ok(pagers.less || pagers.vim, "less or vim to draw the alternate screen");
  let mark = 0;
  if (pagers.less) {
    await freshLine(page, "e");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("seq 1 300 | less");
    await page.keyboard.press("Enter");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.trim() === "1", ROWS, WAIT);
    mark = await frames(page);
    await page.keyboard.type("/150");
    await page.keyboard.press("Enter");
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent?.startsWith("150") ?? false, ROWS, WAIT);
    await shot("less");
    await page.keyboard.press("q");
    await showing(page, PROMPT);
    noGuess(await framesSince(page, mark), `${label} less`);
  }
  if (pagers.vim) {
    await freshLine(page, "e");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("vim -u NONE -N");
    await page.keyboard.press("Enter");
    await showing(page, "~");
    mark = await frames(page);
    await page.keyboard.type("ihello");
    await showing(page, "hello");
    await shot("vim");
    await page.keyboard.press("Escape");
    await page.keyboard.type(":q!");
    await page.keyboard.press("Enter");
    await showing(page, PROMPT);
    noGuess(await framesSince(page, mark), `${label} vim`);
  }
  console.log("ok", label, "the alternate screen is never guessed", JSON.stringify(pagers));

  // a program that turns echo off and prints nothing: its keys are never guessed (the line editor is not reading)
  await freshLine(page, "e");
  await page.keyboard.press("Backspace");
  // it says when echo is off, so the keys typed after go to a read that echoes nothing
  const ready = `RDY3${page_}`;
  await page.keyboard.type(`bash -c 'stty -echo; echo ${ready}; read x; stty echo; echo "[R3${page_}:$x]"'`);
  await page.evaluate(() => window.__pe.hold());
  await page.keyboard.press("Enter");
  mark = await frames(page);
  await page.evaluate(() => window.__pe.release());
  await page.waitForFunction(([selector, wanted]) => [...document.querySelectorAll(selector)].some((row) => row.textContent?.trimEnd() === wanted), [ROWS, ready] as const, WAIT);
  await page.keyboard.type(`silent${page_}`);
  await page.keyboard.press("Enter");
  const silentResult = `[R3${page_}:silent${page_}]`;
  await showing(page, silentResult);
  const silentFrames = await framesSince(page, mark);
  noGuess(silentFrames, `${label} silent echo off`);
  const beforeResult = silentFrames.slice(0, silentFrames.findIndex((frame) => frame.rows.some((row) => row.includes(silentResult))));
  assert.deepEqual(beforeResult.filter((frame) => frame.rows.some((row) => row.includes(`silent${page_}`))), [], `${label}: no frame shows the silent read's keys before its result`);
  await shot("silent-echo-off");
  console.log("ok", label, "a program that turns echo off without a word gets no guess");

  // a paste
  await freshLine(page, "e");
  await page.keyboard.type("cho ");
  await settled(page, PROMPT + "echo ");
  mark = await frames(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "pasted-words");
    document.querySelector(".xterm-helper-textarea")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await showing(page, "echo pasted-words");
  await shot("paste");
  noGuess(await framesSince(page, mark), `${label} paste`);
  console.log("ok", label, "a paste is never guessed");

  if (!desktop) return;
  // a view scrolled back hides a guess still waiting for its echo
  await freshLine(page, "e");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("seq 1 120");
  await page.keyboard.press("Enter");
  // The command echo also contains "120". Only the prompt after the final output row starts a new line.
  await promptAfter(page, "120");
  await page.keyboard.type("e");
  await settled(page, PROMPT + "e");
  await page.evaluate(() => window.__pe.hold());
  mark = await frames(page);
  await page.keyboard.press("z");
  assert.ok((await nextFrame(page, mark)).predicted.includes("z"), `${label}: the guess is drawn before scrolling back`);
  const box = (await page.locator(".pane-terminal .xterm-screen").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  mark = await frames(page);
  await page.mouse.wheel(0, -800);
  const back = await nextFrame(page, mark);
  assert.deepEqual(back.predicted, [], `${label}: scrolled back, the guess is not drawn`);
  assert.ok(!back.rows.some((row) => row.startsWith(PROMPT)), `${label}: the view is in the history`);
  await shot("scrolled-back");
  await page.evaluate(() => window.__pe.release());
  await page.keyboard.press("Control+U");
  console.log("ok", label, "a view scrolled back hides the guess");
}

type Child = Subprocess<"ignore", "pipe", "pipe">;
async function main(): Promise<void> {
  // the host it starts serves the run's client: an OVIS_ASSETS root whose dist/ is exactly that client
  const clientDist = await ensureBuiltClient("predict-echo-regression");
  const bin = hcBin();
  const scratch = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "ovis-predict-echo-"));
  const core = new IsolatedCore(bin, coreFolder(scratch));
  let host: Child | null = null;
  let browser: Browser | null = null;
  let failure: { error: unknown } | null = null;
  try {
    await core.start();
    const env = {
      ...core.env, USER: process.env["USER"] ?? "ovis", SHELL: "/bin/bash", TMPDIR: scratch,
      XDG_CACHE_HOME: join(core.root, "cache"), OVIS_STATE_DIR: join(core.env["HOME"] ?? core.root, "ovis"), OVIS_HC_BIN: bin,
      OVIS_ASSETS: assetsFor(clientDist), OVIS_RUNTIME: "herdr-core", OVIS_ACCOUNT_SERVICE_URL: "off", OVIS_TELEMETRY: "0", HERDR_TEST_SESSION: `predict-echo-${process.pid}`,
      HOST: "127.0.0.1", PORT: "0",
    };
    const child: Child = Bun.spawn([process.execPath, "apps/host/index.ts"], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    host = child;
    console.log("PROCESS host pid", child.pid, "core pids", JSON.stringify(core.pids));
    const origin = await new Promise<string>((resolve, reject) => {
      let text = "";
      const decoder = new TextDecoder();
      void (async () => {
        for await (const bytes of child.stdout) {
          text += decoder.decode(bytes, { stream: true });
          const found = /Ovis listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(text);
          if (found) { resolve(found[1]!); return; }
        }
        reject(new Error(`the host ended before listening: ${text}`));
      })();
      void (async () => { for await (const bytes of child.stderr) process.stderr.write(bytes); })();
    });
    const run = await core.hc(["run", "--bg", "--", "env", `PS1=${PROMPT}`, "bash", "--noprofile", "--norc", "-i"]);
    assert.equal(run.exit, 0, run.err);
    core.pids.push(...(await corePids(bin, core.env)).filter((pid) => !core.pids.includes(pid)));
    const session = await (await fetch(`${origin}/api/session`, { headers: { origin, "x-herdr-machine": "1" }, signal: AbortSignal.timeout(5_000) })).json() as { snapshot: { panes: { pane_id: string }[] } };
    const pane = session.snapshot.panes[0]?.pane_id;
    assert.ok(pane, "the isolated pane");
    browser = await launchBrowser();
    for (const [label, desktop] of [["1440x900", true], ["390x844", false]] as const) {
      await withBrowserPage(browser, {
        ...(desktop ? { viewport: { width: 1440, height: 900 } } : { phone: true }),
        settings: { language: "en" },
        storage: { "ovis:terminal-predictive-echo": JSON.stringify("always") },
        url: `${origin}/?pane=${encodeURIComponent(pane)}&view=terminal`,
        timeoutMs: 120_000,
        beforeGoto: async (page) => { await page.addInitScript(probe, { rows: ROWS, delayMs: Number(process.env["PE_DEMO_DELAY_MS"] ?? 0) }); },
      }, async ({ page }) => {
        try { await flow(page, label, desktop); } catch (error) {
          await saveEvidence(page, evidence, `predict-echo-${label}-failed.png`);
          console.log("FAILED_ROWS", JSON.stringify(await page.evaluate((selector) => [...document.querySelectorAll(selector)].map((row) => row.textContent), ROWS)));
          throw error;
        }
      });
    }
    console.log("PASS typing is drawn before its echo on a confirmed line, never at an echo-off read, in the alternate screen or for a paste, and is hidden in a view scrolled back");
  } catch (error) {
    failure = { error };
  }
  {
    // each step is bounded and the core is always asked to stop; a cleanup failure is reported, and it fails the run only
    // when nothing failed before it (the first failure is the one to read)
    const cleanupFailures: unknown[] = [];
    const bounded = async (work: Promise<unknown>, ms: number, what: string): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not finish in ${ms} ms`)), ms); });
      try { await Promise.race([work, deadline]); } finally { clearTimeout(timer); }
    };
    try { await bounded(browser?.close() ?? Promise.resolve(), 15_000, "closing the browser"); } catch (error) { cleanupFailures.push(error); }
    if (host !== null) {
      const owned = host;
      if (owned.exitCode === null) owned.kill("SIGTERM");
      try { await bounded(owned.exited, 10_000, `host pid ${owned.pid} exiting`); } catch (error) {
        cleanupFailures.push(error);
        owned.kill("SIGKILL");
        await owned.exited;
      }
      console.log("CLEANUP host pid", owned.pid, "exited", owned.exitCode);
    }
    const report = await core.stop();
    console.log("CLEANUP core", JSON.stringify(report));
    // the core lives under scratch: a root it could not prove gone is kept for a look, not deleted under a live process
    if (report.rootGone) rmSync(scratch, { recursive: true, force: true });
    else console.log("CLEANUP kept", scratch, "the core may still be running");
    for (const cleanupFailure of cleanupFailures) console.error("CLEANUP failed:", cleanupFailure);
    if (failure !== null) {
      if (!stoppedCleanly(report)) console.error("CLEANUP the core did not stop cleanly", JSON.stringify(report));
      throw failure.error;
    }
    assert.ok(stoppedCleanly(report), "the core stopped cleanly");
    if (cleanupFailures.length > 0) throw cleanupFailures[0];
  }
}

await main();
