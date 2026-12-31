/**
 * A PowerShell on native Windows in the new screens (apps/web/client): what it prints, its history under a wheel and a
 * finger, typed keys, a composed Hangul word, and the size of its console. There Ovis holds a terminal by
 * `herdr terminal session control` (packages/api/herdr-holds.ts), as Windows has no attach.
 * Never run with HERDR_TEST_LIVE=1.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { waitUntil, withBrowser, withBrowserPage, type BrowserPageOptions } from "./browser-page.ts";
import { ensureBuiltClient } from "./built-client.ts";

assert.equal(process.platform, "win32", "this regression requires native Windows");
assert.notEqual(process.env["HERDR_TEST_LIVE"], "1", "this regression requires an isolated test session");
const client = await ensureBuiltClient("windows-terminal-browser-qa");
await import("./test-herdr.ts");
const { createServer } = await import("../apps/host/index.ts");
const { workspaceCreate, workspaceClose, paneSendText, paneSendKeys, paneRead } = await import("../apps/host/herdr/client.ts");
const root = mkdtempSync(join(tmpdir(), "herdr-windows-terminal-"));
let workspace: string | undefined;
let pane = "";
let server: ReturnType<typeof createServer> | undefined;

const PROMPT = "P".repeat(100), LAST = "WIN-HISTORY-120";
/** The rows of the terminal as they are drawn, without the breaks a narrow page folds them at. */
const shown = async (page: Page): Promise<string> => (await page.locator("section.terminal").first().textContent()) ?? "";
const shows = (page: Page, text: string, label: string): Promise<void> => waitUntil(async () => (await shown(page)).includes(text), label);
/** A command that writes a value of PowerShell's into a file, which no drawing of the screen can change. */
let files = 0;
const intoFile = (value: string): { path: string; command: string } => {
  const path = join(root, `answer-${files++}.txt`);
  return { path, command: `[IO.File]::WriteAllText('${path.replaceAll("'", "''")}', ${value})` };
};
const answered = async (path: string, label: string): Promise<string> => {
  await waitUntil(() => existsSync(path) && readFileSync(path, "utf8") !== "", label)
    .catch(async (error: unknown) => { throw new Error(`${String(error)}; the terminal shows ${JSON.stringify((await paneRead({ paneId: pane, source: "visible", format: "text" })).text.slice(-900))}`); });
  return readFileSync(path, "utf8");
};
const open = (browser: Browser, options: BrowserPageOptions, run: (page: Page, context: BrowserContext) => Promise<void>): Promise<void> =>
  withBrowserPage(browser, { ...options, timeoutMs: 15_000, checkErrors: true, url: `http://127.0.0.1:${server!.port}/pane/${encodeURIComponent(pane)}/terminal` }, ({ page, context }) => run(page, context));

try {
  const created = await workspaceCreate({ cwd: root, label: "ovis-test-windows-terminal" });
  workspace = created.workspace.workspace_id;
  pane = created.root_pane.pane_id;
  server = createServer({ distDir: client, port: 0, hostname: "127.0.0.1", token: "", stateDir: join(root, "state") });
  await paneSendText(pane, 'function prompt { ("P" * 100) + "> " }; 1..120 | ForEach-Object { Write-Output ("WIN-HISTORY-{0:D3}" -f $_) }');
  await paneSendKeys(pane, ["Enter"]);
  await waitUntil(async () => (await paneRead({ paneId: pane, source: "visible", format: "text" })).text.includes(LAST), "PowerShell output");

  await withBrowser(undefined, async (browser) => {
    await open(browser, { viewport: { width: 1440, height: 900 } }, async (page) => {
      const canvas = page.locator("section.terminal .pane-canvas").first(), newest = page.getByRole("button", { name: "To the newest" });
      await shows(page, LAST, "the PC page draws the output");
      await canvas.hover();
      await page.mouse.wheel(0, -700);
      await waitUntil(async () => !(await shown(page)).includes(LAST), "the wheel reads back in the history");
      await newest.click();
      await shows(page, LAST, "the way back to the newest line");
      console.log("PASS a wheel reads PowerShell's history and the button leads back");

      const typed = intoFile('"typed-" + "here"');
      await canvas.click();
      await page.keyboard.type(typed.command);
      await page.keyboard.press("Enter");
      assert.equal(await answered(typed.path, "PowerShell runs what was typed"), "typed-here");
      console.log("PASS typed keys and Enter reach PowerShell");

      const columns = async (label: string): Promise<number> => {
        const size = intoFile("[string][Console]::WindowWidth");
        await page.keyboard.type(size.command);
        await page.keyboard.press("Enter");
        return Number(await answered(size.path, label));
      };
      const wide = await columns("the console's width in a wide window");
      await page.setViewportSize({ width: 900, height: 900 });
      let narrow = wide;
      await waitUntil(async () => (narrow = await columns("the console's width in a narrow window")) < wide, "the console follows the window's size");
      console.log(`PASS the console follows the window (${wide} and ${narrow} columns)`);
    });

    await open(browser, { phone: true }, async (page, context) => {
      const canvas = page.locator("section.terminal .pane-canvas").first(), cdp = await context.newCDPSession(page);
      await shows(page, `${PROMPT}> `, "a phone draws all of a prompt that is wider than it");
      const { x, y, width, height } = (await canvas.boundingBox())!, at = { x: x + width / 2, y: y + height / 3 };
      const before = (await paneRead({ paneId: pane, source: "visible", format: "text" })).text;
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", down?: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: down === undefined ? [] : [{ x: at.x, y: at.y + down }] });
      const newest = page.getByRole("button", { name: "To the newest" });
      // a swipe first moves the part of the screen that does not fit on the phone, and only then the history
      const hidden = (): Promise<number> => page.locator("section.terminal").first().evaluate((section) => Math.max(0, ...[...section.querySelectorAll("*")].map((element) => element.scrollTop)));
      const passed = [await hidden()];
      for (let swipes = 0; swipes < 4 && !await newest.isVisible(); swipes++) {
        await touch("touchStart", 0);
        for (let step = 1; step <= 10; step++) await touch("touchMove", step * 25);
        await touch("touchEnd");
        await newest.waitFor({ timeout: 2_000 }).catch(() => undefined);
        passed.push(await hidden());
      }
      console.log(`the screen's hidden part above, before and after each swipe: ${passed.join(", ")} px`);
      await newest.waitFor();
      await newest.tap();
      await newest.waitFor({ state: "detached" });
      await waitUntil(async () => (await paneRead({ paneId: pane, source: "visible", format: "text" })).text === before, "PowerShell's screen is as it was before the swipe");
      // what a swipe had typed would be echoed a moment later
      for (const until = Date.now() + 1_500; Date.now() < until; await Bun.sleep(150)) assert.equal((await paneRead({ paneId: pane, source: "visible", format: "text" })).text, before, "a swipe types nothing into PowerShell");
      console.log("PASS a finger reads PowerShell's history and types nothing");

      // PSReadLine itself fails at the first key on a long prompt that was drawn for another width: it gets a short one first
      const short = async (): Promise<boolean> => /(?:^|\n)>\s*$/u.test((await paneRead({ paneId: pane, source: "visible", format: "text" })).text);
      for (let tries = 0; tries < 3 && !await short(); tries++) {
        await paneSendText(pane, 'function prompt { "> " }; Clear-Host');
        await paneSendKeys(pane, ["Enter"]);
        await waitUntil(short, "a short prompt", 5_000).catch(() => undefined);
      }
      await waitUntil(short, "PowerShell draws a short prompt");

      const word = "\ud55c\uae00\uc785\ub825", composed = intoFile(`'${word}'`), [start, end] = composed.command.split(word) as [string, string];
      await canvas.tap();
      await page.locator("textarea.xterm-helper-textarea:focus").waitFor({ state: "attached" });
      await page.keyboard.insertText(start);
      for (let length = 1; length <= word.length; length++) await cdp.send("Input.imeSetComposition", { text: word.slice(0, length), selectionStart: length, selectionEnd: length });
      await cdp.send("Input.insertText", { text: word });
      // the engine sends a finished word a moment later, and a keyboard names a key before what follows it, which insertText does not
      await page.locator("section.terminal [data-commits-pending]").waitFor({ state: "detached" });
      await page.keyboard.insertText(end);
      await page.keyboard.press("Enter");
      assert.equal(await answered(composed.path, "PowerShell runs the composed line"), word);
      console.log("PASS a composed Hangul word reaches PowerShell once");
    });
  });
} catch (error) {
  // a failing cleanup below would otherwise replace this error
  console.error(error);
  throw error;
} finally {
  await server?.stop();
  if (workspace) await workspaceClose(workspace);
  // the closed pane's PowerShell holds its folder (EBUSY) until it has exited
  await waitUntil(async () => {
    try {
      rmSync(root, { recursive: true, force: true });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EBUSY") return false;
      throw error;
    }
  }, "the closed pane's shell lets go of the test folder");
}
