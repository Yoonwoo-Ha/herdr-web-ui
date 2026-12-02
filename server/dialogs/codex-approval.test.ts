import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseInteractivePrompt } from "../prompt.ts";

test("keeps the exact command prefix in a wrapped Codex approval option", () => {
  // Codex 0.171.0 in a 55-column PTY: prose, path and key hint wrap independently.
  const screen = readFileSync(new URL("../fixtures/codex-wrapped-approval-0.171.0.txt", import.meta.url), "utf8");
  const approval = parseInteractivePrompt("codex", screen);
  expect(approval?.options.map(({ label }) => label)).toEqual([
    "Yes, proceed (y)",
    "Yes, and don't ask again for commands that start with `touch /var/tmp/fix-chat-agents-codex/outside-approvals/records/single-file-scope.txt` (p)",
    "No, and tell Codex what to do differently (esc)",
  ]);
});

test("joins a file name Codex wrapped inside the word, with no slash in it", () => {
  // Codex 0.171.0, recorded with the app-server commands: `cat am-` / `quote-cst-quote-70112.txt` is one word
  const recorded = JSON.parse(readFileSync(new URL("../fixtures/codex-app-server-commands-0.171.0.json", import.meta.url), "utf8")) as Record<string, { screen?: string }>;
  const screen = Object.values(recorded).map((entry) => entry.screen ?? "").find((text) => text.includes("cat am-\n"))!;
  expect(parseInteractivePrompt("codex", screen)?.options[1]?.label).toEndWith("&& cat am-quote-cst-quote-70112.txt` (p)");
});
