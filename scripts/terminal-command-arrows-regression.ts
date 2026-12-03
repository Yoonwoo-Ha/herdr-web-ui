import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paneRead, paneSendKeys } from "../server/herdr/client.ts";
import { ensureEvidenceDir, saveEvidence, waitUntil, withBrowserPage } from "./browser-page.ts";
import { withLiveBrowser } from "./live-browser-harness.ts";
import { shownRows } from "./shown-rows.ts";

export async function checkCommandArrows(browser: Browser, origin: string, paneId: string): Promise<void> {
  const evidence = ensureEvidenceDir();
  for (const platform of ["MacIntel", "Linux x86_64", "Win32"]) {
    const inputs: Array<{ pane_id: string; text: string }> = [];
    let ready = false;
    await withBrowserPage(browser, {
      viewport: { width: 1100, height: 650 },
      language: "en",
      storage: { [`ovis:view:${paneId}`]: "terminal" },
      url: `${origin}/?pane=${encodeURIComponent(paneId)}`,
      beforeGoto: async (page, context) => {
        await context.addInitScript((p) => { Object.defineProperty(navigator, "platform", { get: () => p }); }, platform);
        page.on("websocket", (socket) => {
          socket.on("framereceived", ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.type === "input-ready" && message.pane_id === paneId) ready = message.ready !== false;
          });
          socket.on("framesent", ({ payload }) => {
            const message = JSON.parse(String(payload));
            if (message.type === "input") inputs.push({ pane_id: message.pane_id, text: message.text });
          });
        });
      },
    }, async ({ page }) => {
      await waitUntil(() => ready, "owned terminal must accept input", 10_000);
      const input = page.locator(".xterm-helper-textarea");
      const check = async (action: () => Promise<unknown>, expected: string[], label: string) => {
        const before = inputs.length;
        await action();
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await input.press("Control+g");
        await waitUntil(() => inputs.slice(before).some(({ text }) => text === "\x07"), "input marker must arrive", 10_000);
        assert.deepEqual(inputs.slice(before), [...expected, "\x07"].map((text) => ({ pane_id: paneId, text })), label);
      };
      const mac = platform === "MacIntel";
      for (const [key, code, sequence] of [["ArrowLeft", 37, "\x01"], ["ArrowRight", 39, "\x05"]] as const) {
        const final = key === "ArrowLeft" ? "D" : "C";
        await check(() => input.press(`Meta+${key}`), mac ? [sequence] : [], `${platform} Cmd+${key}`);
        // Ctrl+arrow is the pane's own key on every platform: tmux and editors bind it
        await check(() => input.press(`Control+${key}`), [`\x1b[1;5${final}`], `${platform} Ctrl+${key} reaches the pane as itself`);
        if (!mac) continue;
        for (const modifier of ["Shift", "Alt", "Control"]) {
          await check(() => input.press(`Meta+${modifier}+${key}`), [], `Cmd+${modifier}+${key} stays native`);
        }
        for (const [modifier, modifiers] of [["Shift", 6], ["Alt", 7]] as const) {
          await check(() => input.press(`Control+${modifier}+${key}`), [`\x1b[1;${modifiers}${final}`], `Ctrl+${modifier}+${key} stays native`);
        }
        for (const composition of [{ isComposing: true, keyCode: code }, { isComposing: false, keyCode: 229 }]) {
          await check(() => input.dispatchEvent("keydown", {
            key, code: key, metaKey: true, ...composition, bubbles: true, cancelable: true,
          }), [], "active IME keys retain xterm's behavior without remapping");
        }
        await check(() => input.evaluate(async (element, { key, code }) => {
          const textarea = element as HTMLTextAreaElement;
          textarea.value = "";
          textarea.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          textarea.value = "한";
          textarea.dispatchEvent(new CompositionEvent("compositionupdate", { data: "한", bubbles: true }));
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          textarea.dispatchEvent(new CompositionEvent("compositionend", { data: "한", bubbles: true }));
          const event = { key, code: key, keyCode: code, which: code, metaKey: true, bubbles: true, cancelable: true };
          textarea.dispatchEvent(new KeyboardEvent("keydown", event));
          textarea.dispatchEvent(new KeyboardEvent("keyup", event));
        }, { key, code }), ["한", sequence], "pending IME text must precede cursor movement exactly once");
        await check(() => input.evaluate((element, { key, code }) => {
          const event = new KeyboardEvent("keydown", {
            key, code: key, keyCode: code, which: code, metaKey: true, repeat: true, bubbles: true, cancelable: true,
          });
          element.dispatchEvent(event);
          if (!event.defaultPrevented) throw new Error("Cmd+arrow must prevent the browser's navigation default");
        }, { key, code }), [sequence], "held Cmd+arrow repeats once per keydown");
      }
      if (!mac) { console.log(`PASS ${platform} Meta/Ctrl+arrows stay native`); return; }

      const fixture = mkdtempSync(join(tmpdir(), "herdr-command-arrows-"));
      const result = join(fixture, "cursor.json");
      const script = join(fixture, "readline.cjs");
      writeFileSync(script, `const fs = require("node:fs");
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on("SIGINT", () => process.exit(0));
process.stdout.write("\\x1b[2J\\x1b[HOwned macOS Cmd+Left / Cmd+Right test\\r\\n");
process.stdin.on("data", (data) => {
  if (data.includes(7)) fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify({ line: rl.line, cursor: rl.cursor }));
});
`);
      try {
        // Keep cleanup and launch behind the earlier browser keystrokes on the same input stream.
        // Those left text on the prompt line: Cmd+Right and Cmd+Backspace (Ctrl+E, Ctrl+U) empty it as
        // keys, read in order with the command. Ctrl+C is a signal: when the command is there before
        // bash handles it, bash runs the line without its first byte.
        await input.press("Meta+ArrowRight");
        await input.press("Meta+Backspace");
        await input.pressSequentially(`node '${script.replaceAll("'", "'\\''")}'`);
        await input.press("Enter");
        await waitUntil(async () => (await paneRead({ paneId, source: "visible" })).text.includes("Owned macOS Cmd+Left"), "readline fixture must start", 10_000);
        const probe = async (line: string, cursor: number) => {
          await input.press("Control+g");
          await waitUntil(() => {
            if (!existsSync(result)) return false;
            try { const actual = JSON.parse(readFileSync(result, "utf8")); return actual.line === line && actual.cursor === cursor; }
            catch { return false; }
          }, `readline must contain ${JSON.stringify(line)} with cursor ${cursor}`, 10_000);
        };
        await input.pressSequentially("middle");
        await probe("middle", 6);
        await input.press("Meta+ArrowLeft");
        await probe("middle", 0);
        await input.pressSequentially("start ");
        await probe("start middle", 6);
        await input.press("Meta+ArrowRight");
        await probe("start middle", 12);
        await input.pressSequentially(" end");
        await probe("start middle end", 16);
        if (evidence) {
          await page.locator(shownRows(), { hasText: "start middle end" }).waitFor();
          await saveEvidence(page, evidence, "macos-command-arrows.png");
        }
        await input.press("ArrowLeft"); await probe("start middle end", 15);
        await input.press("ArrowRight"); await probe("start middle end", 16);
        await input.press("Alt+ArrowLeft"); await probe("start middle end", 13);
        await input.press("Alt+ArrowRight"); await probe("start middle end", 16);
        await input.press("Control+ArrowLeft"); await probe("start middle end", 13);
        await input.press("Control+ArrowLeft"); await probe("start middle end", 6);
        await input.press("Control+ArrowLeft"); await probe("start middle end", 0);
        await input.press("Control+ArrowRight"); await probe("start middle end", 6);
        await input.press("Control+ArrowRight"); await probe("start middle end", 13);
        await input.press("Control+ArrowRight"); await probe("start middle end", 16);
      } finally {
        await paneSendKeys(paneId, ["ctrl+c"]);
        rmSync(fixture, { recursive: true, force: true });
      }
      console.log("PASS macOS Cmd+Left/Right moves to readline boundaries; normal and word arrows still work");
      console.log("PASS Cmd+arrows preserve IME order and modifiers, suppress browser navigation and handle repeats; Ctrl+arrows reach the pane unchanged");
    });
  }
}

if (import.meta.main) {
  await withLiveBrowser({ tempPrefix: "herdr-command-arrows-qa-" }, async ({ root, browser, origin, createWorkspace }) => {
    const made = await createWorkspace({ cwd: root, label: "ovis-test-command-arrows" });
    await checkCommandArrows(browser, origin, made.root_pane.pane_id);
  });
}
