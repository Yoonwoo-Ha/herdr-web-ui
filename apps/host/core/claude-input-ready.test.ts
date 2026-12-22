import { afterAll, expect, mock, test } from "bun:test";
import { stripVTControlCharacters } from "node:util";
import * as herdr from "../herdr/client.ts";
import { claudeInputReady } from "./claude-live-box.ts";

// A working Claude Code redraws its spinner row above the input box between any two reads. The final check before a
// Chat write's Enter reads the screen more than once: it must compare the box, not the whole screen (#7024). Comparing
// the whole screen withheld the Enter after every paste to a working Claude, and Chat showed "Not confirmed".
const { paneRead, paneScrollInfo } = herdr;
const RULE = "\u001b[0m\u001b[38;2;136;136;136m" + "─".repeat(40) + "\u001b[0m";
const SPINNER = ["✳", "✶", "✻", "✽"];
let reads = 0;
let box = "❯ hello chat text";
const screen = (frame: number) => [
  "❯ run a long task",
  "",
  `\u001b[38;2;215;119;87m${SPINNER[frame % SPINNER.length]} Working… (${frame + 3}s · esc to interrupt)\u001b[0m`,
  "",
  RULE,
  box,
  RULE,
  "  \u001b[0m\u001b[38;2;153;153;153m⏵⏵ auto mode on\u001b[0m",
].join("\r\n");

await mock.module("../herdr/client.ts", () => ({
  ...herdr,
  paneRead: async ({ format }: { format: string }) => {
    const ansi = screen(reads++);
    return { text: format === "ansi" ? ansi : stripVTControlCharacters(ansi) };
  },
  paneScrollInfo: async () => ({ offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 8 }),
}));
afterAll(async () => { await mock.module("../herdr/client.ts", () => ({ ...herdr, paneRead, paneScrollInfo })); });

test("a working Claude's spinner, redrawn between the reads, does not withhold the Enter after a paste", async () => {
  box = "❯ hello chat text";
  expect(await claudeInputReady("w1:p1", 40, { pasted: "hello chat text" })).toBe(true);
});

test("text in the box other than the paste still withholds the Enter", async () => {
  box = "❯ hello chat text and more";
  expect(await claudeInputReady("w1:p1", 40, { pasted: "hello chat text" })).toBe(false);
});
