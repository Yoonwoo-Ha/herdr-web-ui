import { describe, expect, it } from "bun:test";
import { codexPreviewScreen } from "./codex-preview-screen.ts";
import { activeExchange } from "./codex-display-screen.ts";
import { codexDisplayStatus } from "./codex-display-status.ts";

const rule = "─".repeat(119);
const model = "  gpt-5.4 default · /tmp/work · Warmup-8893";
const working = "  ← for agents · esc to interrupt                          ⚠ 2 warnings · f2 to view";
const box = [rule, "› Ask Codex to do anything", rule, model, working];
const prompt = "primary-check-4098";
const screen = (...rows: string[]) => ["› Warmup-8893", "", "• Overview", "", "  Worked for <1s • 07:09",
  "", "", "› " + prompt, "", "", ...rows, "", ...box].join("\n");

describe("Codex reply preview", () => {
  it("recognizes an unambiguous first question before and during streaming above a ruled editor", () => {
    const text = [
      { type: "event_msg", payload: { type: "task_started", turn_id: "turn" } },
      { type: "event_msg", payload: { type: "item_completed", turn_id: "turn", item: { type: "UserMessage", content: [{ type: "text", text: prompt }] } } },
    ].map(row => JSON.stringify(row)).join("\n");
    const own = { path: "one", text };
    for (const row of ["◦ Working (3s • esc to interrupt)", "• Text arriving"]) {
      const first = ["› " + prompt, "", row, "", ...box].join("\n");
      expect(activeExchange(first, [own])?.path).toBe("one");
      expect(activeExchange(first, [own, { path: "two", text }])).toBeNull();
      expect(activeExchange(first.replace(prompt, "different"), [own])).toBeNull();
    }
    const pinned = ["› " + prompt, "  a line of the same answer", "  another line", "", ...box].join("\n");
    expect(activeExchange(pinned, [own])?.path).toBe("one");
    expect(codexPreviewScreen(pinned, prompt)).toBeNull();
    expect(activeExchange(pinned, [own, { path: "two", text }])).toBeNull();
    expect(activeExchange(pinned, [own, { path: "two", text: text.replace(prompt, prompt + " continued") }])).toBeNull();
    expect(activeExchange(pinned.replace("› ", "› different "), [own])).toBeNull();
    const progress = ["› " + prompt, "• Checking now.", "• Working (3s • esc to interrupt)", "", ...box].join("\n");
    expect(activeExchange(progress, [own])?.path).toBe("one");
    expect(activeExchange(progress, [own, { path: "two", text: text.replace(prompt, prompt + " continued") }])).toBeNull();
  });

  it("keeps the status ID bound to a matching pair of rules while the reply streams", () => {
    const main = "01980000-0000-7000-8000-000000000000";
    const shown = [rule, "› Ask Codex to do anything", rule, "  " + main, working].join("\n");
    expect(codexDisplayStatus(shown, null)).toEqual({ focus: "single", main });
    expect(codexDisplayStatus(shown.slice(1), null)).toBeNull();
    expect(codexDisplayStatus(shown.replace("Ask Codex to do anything", "a draft"), null)).toBeNull();
  });

  const statusId = "01a278c8-a4d8-7bb3-8f99-82628e04046f";
  const statusScreen = (footer: string) => [rule, "› Ask Codex to do anything", rule, `${model} · ${statusId}`, `  ← for agents${footer}`].join("\n");

  it("reads the status ID beside a right-aligned goal state or warning", () => {
    for (const right of [
      "Pursuing goal", "Pursuing goal (3s)", "Pursuing goal (12.5K / 50K)", "Pursuing goal (1h) · ⚠ 1 warning · f2 to view",
      "Goal paused (/goal resume)", "Goal stalled (/goal resume)", "Goal hit usage limits (/goal resume)",
      "Goal achieved", "Goal achieved (15m)", "Goal achieved (10h 12m)", "Goal achieved (1d 0h 0m)", "Goal achieved (40K tokens)",
      "Goal unmet (63.9K / 50K tokens)", "Goal abandoned", "∞ Persistent", "∞ Persistent (2h 03m 09s)", "∞ Sleeping",
      "⚠ 2 warnings · f2 to view",
    ]) {
      const shown = statusScreen(` · ? for shortcuts      ${right}`);
      expect(codexDisplayStatus(shown, null), right).toEqual({ focus: "single", main: statusId });
    }
    expect(codexDisplayStatus(statusScreen(" and more"), null)).toBeNull();
  });

  it.each([
    "01980000-0000-7000-8000-000000000000",
    "Press enter to confirm",
    "Pursuing goal (Press enter to confirm)",
    "Goal achieved (15m) · Press enter to confirm",
    "Goal achieved (15m) · ⚠ 01980000-0000-7000-8000-000000000000",
    "Goal achieved (15m) · ⚠ Press enter to confirm",
  ])("rejects a status ID when the shortcuts row also shows %s", right => {
    expect(codexDisplayStatus(statusScreen(` · ? for shortcuts      ${right}`), null)).toBeNull();
  });

  it("reads just the current answer with its paragraph breaks and wraps", () => {
    const text = screen("• Amberlake is a small village on a river. The first ferry leaves at dawn with the morning papers. The train stops at",
      "  the bridge before the tracks turn south.", "", "  Here is the timetable, in local time.", "", "  1. The northbound train leaves at 7 AM.");
    expect(codexPreviewScreen(text, prompt)).toBe("Amberlake is a small village on a river. The first ferry leaves at dawn with the morning papers. The train stops at\nthe bridge before the tracks turn south.\n\nHere is the timetable, in local time.\n\n1. The northbound train leaves at 7 AM.");
    expect(codexPreviewScreen(text, "Warmup-8893")).toBeNull();
    expect(codexPreviewScreen(text, prompt.slice(0, -1))).toBeNull();
    expect(codexPreviewScreen(text, "")).toBeNull();
  });

  it("recognizes a wrapped question, unruled Ultra editor and CRLF", () => {
    const text = ["› 서울 날씨를", "  알려줘", "", "• 맑습니다.", "", "» Ask Codex to do anything", "", model, working].join("\r\n");
    expect(codexPreviewScreen(text, "서울 날씨를 알려줘")).toBe("맑습니다.");
    expect(codexPreviewScreen(text, "서울 날씨를")).toBeNull();
  });

  it("leaves a ruled draft and Codex's queued follow-ups out of the answer", () => {
    const draft = screen("• Current answer").replace("› Ask Codex to do anything", "› • draft text")
      .replace(working, "  tab to queue message · esc to interrupt");
    expect(codexPreviewScreen(draft, prompt)).toBe("Current answer");
    const queued = screen("• Current answer", "", "• Queued follow-up inputs", "  ↳ draft entry", "    ↳ pasted continuation", "    shift+← edit last queued message");
    expect(codexPreviewScreen(queued, prompt)).toBe("Current answer");
  });

  it("accepts a new answer below tool output", () => {
    expect(codexPreviewScreen(screen("• Ran ls", "  └ secret.txt", "", "• Found one file."), prompt)).toBe("Found one file.");
  });

  it.each([
    ["an unanswered prompt", ""],
    ["working status", "• Working (2s • esc to interrupt)"],
    ["a status update", "• Reconnecting… (2s • esc to interrupt)"],
    ["a menu", "› 1. Yes"],
    ["a tool call", "• Ran ls -al"],
    ["an edit summary", "• Edited abc.ts (+1 -1)"],
    ["a plan update", "• Updated Plan\n  ✓ Write tests"],
    ["a rejected steering panel", "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)"],
    ["a folded tool group", "• I will check\n    ▸ Edited file.ts"],
    ["a tool result", "• I will check\n  └ secret.txt"],
    ["a work summary", "• Done\n\n  Worked for 2s • 12:03"],
    ["a quoted dialog", "• Done\n  answer: private"],
    ["a question panel", "• Queued follow-up inputs\n  ? 1 question · 4s\n    alt+↑ to answer"],
    ["a queue alone", "• Queued follow-up inputs\n  ↳ private\n    shift+← edit last queued message"],
    ["a later prompt", "• Old answer\n\n› Different prompt\n\n• New answer"],
    ["a later turn that repeated the prompt", "• Old answer\n\n› " + prompt],
    ["tool activity after prose", "• Previous answer\n\n• Running ls"],
    ["an unrecognized panel", "• Previous answer\n\nUnexpected status"],
  ])("withholds %s", (_reason, rows) => {
    expect(codexPreviewScreen(screen(rows), prompt)).toBeNull();
  });

  it("requires an unambiguous working footer and one editor", () => {
    const text = screen("• Response");
    for (const other of [
      text.replace(working, "  ← for agents · ? for shortcuts"),
      text.replace(working, "  tab to add notes | enter to submit answer | esc to interrupt"),
      text.replace(working, "  gpt-5.4 default · /tmp · esc to interrupt"),
      text.replace("› Ask Codex to do anything", "› 1. Approve"),
      text.replace("› Ask Codex to do anything", "› Ask Codex to do anything │ ›"),
      text.replace(working, "  Side from main thread · esc to interrupt"),
      text.replace("• Response", "• Response │ • Side answer"),
      text.replace("› " + prompt, "  clipped"),
      text.replace(rule, ""),
    ]) expect(codexPreviewScreen(other, prompt)).toBeNull();
  });
});
