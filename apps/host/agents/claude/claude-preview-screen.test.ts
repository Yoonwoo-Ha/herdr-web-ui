import { describe, expect, it } from "bun:test";
import { claudePreviewScreen, claudePreviewSnapshot } from "./claude-preview-screen.ts";

const rule = "─".repeat(120);
const footer = "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents";
const spinner = "✢ Schlepping… (5s · ↓ 77 tokens)";
const queued = "  ⎿  Queued · ctrl+enter to send now";
const effort = " ".repeat(100) + "◐ medium · /effort";
const box = [rule, "❯", rule, footer];
const wide = (...rows: string[]) => [...rows, "", spinner, "", effort, ...box].join("\n");

describe("Claude Code reply preview", () => {
  it("reads nothing while the fullscreen view is scrolled up, whichever pill it draws", async () => {
    const scrolled = await Bun.file(new URL("../../fixtures/claude-preview-2.1.353-scrolled-110.txt", import.meta.url)).text();
    expect(claudePreviewScreen(scrolled)).toBeNull();
    expect(claudePreviewScreen(["● An earlier answer", "  that the view scrolled back to             1 new message (ctrl+end) ↓", ...box].join("\n"))).toBeNull();
    expect(claudePreviewScreen(["● An earlier answer", "  that the view scrolled back to             2 new messages (ctrl+end) ↓", ...box].join("\n"))).toBeNull();
    expect(claudePreviewScreen(wide("● An earlier answer", "                                      Jump to bottom · fn+↓ to scroll"))).toBeNull();
    expect(claudePreviewScreen(wide("● A reply that mentions (ctrl+end) and · fn+↓ to scroll mid-line", "  ends here"))).toBe("A reply that mentions (ctrl+end) and · fn+↓ to scroll mid-line\nends here");
    expect(claudePreviewScreen(["● Move down (next) ↓", ...box].join("\n"))).toBe("Move down (next) ↓");
    expect(claudePreviewScreen(["● Press · down to scroll", ...box].join("\n"))).toBe("Press · down to scroll");
  });

  it("bounds a late watcher's first oversized frame on a UTF-8 boundary and keeps that prefix", () => {
    const prefix = "가".repeat(5461);
    const first = claudePreviewSnapshot(wide("● " + prefix + "🌿"), undefined);
    expect(first?.text.length).toBe(prefix.length);
    expect(first?.text).toBe(prefix);
    const next = claudePreviewSnapshot(wide("● " + prefix + "🌿 grows"), first!);
    expect(next?.text).toBe(prefix);
    expect(next?.tail?.endsWith("🌿 grows")).toBe(true);
  });

  it.each(["Running 1 shell command…", "Running 2 shell commands… · 12s", "Reading 3 files… · 1m 2s", "Ran 1 shell command",
    "Searched for 2 patterns, read 1 file, ran 4 shell commands", "Searching for 1 pattern, reading 2 files…"])("reads no reply from a tool group, whether its blinking dot is drawn or not: %s", group => {
    const reply = ["● All 390 rows survived.", "  Now the front end.", ""];
    expect(claudePreviewScreen(wide(...reply, "● " + group))).toBeNull();
    expect(claudePreviewScreen(wide(...reply, "  " + group))).toBeNull();
  });

  it("keeps a reply that only talks about running something", () => {
    expect(claudePreviewScreen(wide("● Running the tests now."))).toBe("Running the tests now.");
    expect(claudePreviewScreen(wide("● I will begin by", "  Running 1 shell command…"))).toBe("I will begin by\nRunning 1 shell command…");
    expect(claudePreviewScreen(wide("● Done.", "", "  Ran 3 checks: all passed."))).toBe("Done.\n\nRan 3 checks: all passed.");
    expect(claudePreviewScreen(wide("● Done.", "", "  Ran 3 checks"))).toBe("Done.\n\nRan 3 checks");
    expect(claudePreviewScreen(wide("● Done.", "", "  Read 2 files, ran 3 checks"))).toBe("Done.\n\nRead 2 files, ran 3 checks");
    expect(claudePreviewScreen(wide("● Running the tests now…"))).toBe("Running the tests now…");
  });

  it("takes just the block still growing above the spinner", () => {
    const screen = wide("❯ First question", "● First answer.", "❯ Next question", "",
      "● Amberlake opens beside a long and quiet valley where the westbound train pauses every morning. The first platform",
      "  looks out over fresh water, narrow footpaths, and the farms on the opposite bank.");
    expect(claudePreviewScreen(screen)).toBe("Amberlake opens beside a long and quiet valley where the westbound train pauses every morning. The first platform\nlooks out over fresh water, narrow footpaths, and the farms on the opposite bank.");
  });

  it("separates queued prompts, including wrapped ones, from the reply", () => {
    const screen = wide("● Current answer", "  still arriving", "", "❯ My follow-up", "  wraps here", queued)
      .replace("\n❯\n", "\n❯ Press up to edit queued messages\n");
    expect(claudePreviewScreen(screen)).toBe("Current answer\nstill arriving");
  });

  it("keeps the answer above two prompts sharing one queue marker at 40 columns", () => {
    const bar = "─".repeat(40);
    const screen = ["● 이곳은 서울에서 멀리 떨어진 작은", "  마을로 사람들은 벚꽃이 피기 시작하는", "",
      "❯ This is a very long queued followup", "  that will wrap.", "❯ second message queued for you", queued, "",
      "· Fiddle-faddling… (3s · ↓ 75 tokens)", "                    ◐ medium · /effort",
      bar, "❯ Press up to edit queued messages", bar, "  ⏵⏵ auto mode on · esc to interrupt …"].join("\n");
    expect(claudePreviewScreen(screen)).toBe("이곳은 서울에서 멀리 떨어진 작은\n마을로 사람들은 벚꽃이 피기 시작하는");
  });

  it("joins a full line split mid-word but keeps a separate paragraph", () => {
    const bar = "─".repeat(16);
    const screen = ["● 가나다라마바사", "  아자차", "", "  다음 문단", bar, "❯", bar, "  esc to interrupt"].join("\n");
    expect(claudePreviewScreen(screen)).toBe("가나다라마바사아자차\n\n다음 문단");
  });

  it("continues a scrolled reply only where it overlaps the same preview", () => {
    const previous = "First sentence\nA line that remained on screen\nAnd another line";
    const screen = wide("  A line that remained on screen", "  And another line", "  Now more.");
    expect(claudePreviewScreen(screen, previous)).toBe(previous + "\nNow more.");
    const rewrapped = wide("  A line that remained on screen", "  And", "  another line", "  Now more.");
    expect(claudePreviewScreen(rewrapped, previous)).toBe("First sentence\nA line that remained on screen\nAnd\nanother line\nNow more.");
    expect(claudePreviewScreen(wide("  word", "  another row"), "start\nword\nan")).toBeNull();
    expect(claudePreviewScreen(screen, "A different reply")).toBeNull();
    expect(claudePreviewScreen(wide("  And another line", "  Now more."), previous)).toBeNull();
    expect(claudePreviewScreen(wide("  A line that remained on screen", "  Changed line"), previous)).toBeNull();
  });

  it("keeps paragraphs, code indentation and the reply above a multiline draft", () => {
    const screen = ["⏺ First paragraph", "", "  Second paragraph", "    indented", "",
      rule, "❯ draft", "  ● More draft text", rule, footer].join("\r\n");
    expect(claudePreviewScreen(screen)).toBe("First paragraph\n\nSecond paragraph\n  indented");
  });

  it.each([
    ["the beginning is scrolled away", "  only the end remains"],
    ["unmarked prompt", "● Earlier\n❯ Just entered"],
    ["an unanswered prompt above a queue", "● Earlier\n\n❯ Just entered\n\n❯ Queued one\n" + queued],
    ["incomplete queue", "● Earlier\n" + queued],
    ["command", "● Bash(ls)"],
    ["tool call", "● plugin - search (MCP)(query)"],
    ["tool output", "● Found it\n  ⎿  List of files"],
    ["collapsed tools", "● Read 2 files (ctrl+o\n  to expand)"],
    ["a narrow tool hint", "● Searched for a pattern (ctrl+o to\n  expand)"],
    ["a picker", "● Earlier\n❯ 1. Allow"],
    ["an unknown status line", "● Earlier\n✻ Unknown"],
  ])("refuses %s", (_reason, rows) => {
    expect(claudePreviewScreen(wide(rows))).toBeNull();
  });

  it("requires the current input box and a working footer outside the draft", () => {
    expect(claudePreviewScreen(["● Answer", spinner, rule, "❯ esc to interrupt", rule, "  ? for shortcuts"].join("\n"))).toBeNull();
    expect(claudePreviewScreen(["● Answer", spinner, rule, "❯", footer].join("\n"))).toBeNull();
    expect(claudePreviewScreen(["● Answer", spinner, rule, "❯ 1. Allow", rule, "  esc to cancel"].join("\n"))).toBeNull();
  });
});
