import { describe, expect, it } from "bun:test";

import { codexTerminalMessages, toTranscriptMessages } from "./transcript.ts";

const CLAUDE_READ = [
  "  미리보기를 보시고 어색한 부분을 알려주시면 이어서 작업하겠습니다.",
  "",
  "──────────────────────────────────────────",
  "❯ 작업은 하고있는",
  "──────────────────────────────────────────",
  "  [Fable 5.1] │ ea git:(main)",
  "  Context ███░░░░░░░ 34% │ Usage █░░░░░░░░░ 6%",
  "  ⏵⏵ bypass permissions on · 1 shell",
].join("\n");

describe("toTranscriptMessages", () => {
  it("splits a Claude Code read into agent prose, the user prompt and dimmed chrome", () => {
    const messages = toTranscriptMessages(CLAUDE_READ);
    expect(messages).toEqual([
      { role: "agent", text: "  미리보기를 보시고 어색한 부분을 알려주시면 이어서 작업하겠습니다." },
      { role: "user", text: "작업은 하고있는" },
      { role: "status", text: "  [Fable 5.1] │ ea git:(main)\n  Context ███░░░░░░░ 34% │ Usage █░░░░░░░░░ 6%\n  ⏵⏵ bypass permissions on · 1 shell" },
    ]);
  });

  it("splits agent output into paragraph bubbles on blank lines", () => {
    const messages = toTranscriptMessages("first line\nsecond line\n\nthird line");
    expect(messages).toEqual([
      { role: "agent", text: "first line\nsecond line" },
      { role: "agent", text: "third line" },
    ]);
  });
  it("drops rule separators between turns instead of rendering them", () => {
    expect(toTranscriptMessages("──────\nhello\n──────")).toEqual([{ role: "agent", text: "hello" }]);
  });

  it("dims turn metadata (✳ Brewed, ※ recap) as status, not bubbles", () => {
    const brewed = toTranscriptMessages("✳ Brewed for 17s · done");
    const recap = toTranscriptMessages("※ recap: 3 lines");
    expect(brewed[0]?.role).toBe("status");
    expect(recap[0]?.role).toBe("status");
  });

  it("keeps an empty prompt as nothing rather than an empty user bubble", () => {
    expect(toTranscriptMessages("❯")).toEqual([]);
  });

  it("degrades unknown output to agent bubbles instead of guessing a speaker", () => {
    expect(toTranscriptMessages("$ ls\nfile.txt")).toEqual([
      { role: "agent", text: "$ ls\nfile.txt" },
    ]);
  });

  it("returns nothing for an empty read", () => {
    expect(toTranscriptMessages("")).toEqual([]);
    expect(toTranscriptMessages("\n\n")).toEqual([]);
  });

  it("does not let leading or trailing blank lines leak into a bubble", () => {
    expect(toTranscriptMessages("\n\n  output\n\n")).toEqual([{ role: "agent", text: "  output" }]);
  });
});

describe("codexTerminalMessages", () => {
  it("keeps wrapped prompts and replies but leaves out tools, tips, queued messages and the draft", () => {
    const text = [
      "$ echo old", "› Previous", "• Old reply", "  >_ OpenAI Codex (v0.178.0)", "  ~/repo", "",
      "› 첫 번째", "  질문", "", "• 첫 줄", "  둘째 줄", "", "  다음 단락", "    ▸ Ran 4 commands",
      "  Worked for 1m 2s • 12:03", "", "» Continue", "• Ran cat example", "  └ output", "    › wrong",
      "• In progress", "• Working (1m 15s • esc to interrupt)", "  └ Tip: Try this",
      "• Queued follow-up inputs", "  ↳ queued", "", "──────────", "» Draft", "  not sent", "──────────",
      "  GPT-6.3-Astra xhigh fast · folder", "  ← for agents · ? for shortcuts",
    ].join("\r\n");
    expect(codexTerminalMessages(text)).toEqual([
      { role: "user", text: "첫 번째\n질문" },
      { role: "agent", text: "첫 줄\n둘째 줄\n\n다음 단락" },
      { role: "user", text: "Continue" },
      { role: "agent", text: "In progress" },
    ]);
  });

  it("does not attribute shell output, an empty editor or two split editors to a conversation", () => {
    expect(codexTerminalMessages("$ ls\nfile.txt")).toEqual([]);
    expect(codexTerminalMessages("› Ask Codex to do anything\n  ? for shortcuts")).toEqual([]);
    expect(codexTerminalMessages("› Main │ › Side\n• A    │ • B\n›      │ › Ask a follow-up question")).toEqual([]);
  });

  it("keeps a pinned prompt separate from the unmarked tail of a streaming answer", () => {
    const text = [
      "› primary-check-4098", "  a line of the same answer", "  another line", "",
      "──────────", "› Ask Codex to do anything", "──────────", "  gpt-5.4 default · /tmp/work", "  ← for agents · esc to interrupt",
    ].join("\n");
    expect(codexTerminalMessages(text)).toEqual([
      { role: "user", text: "primary-check-4098" },
      { role: "terminal", text: "a line of the same answer\nanother line" },
    ]);
  });

  it("does not show a highlighted slash command as a sent message", () => {
    const text = "› Hello\n• Hi!\n\n› /model  choose what model and\n          reasoning effort to use\n\n› /mo\n\n  GPT-6.1-Sol default · folder";
    expect(codexTerminalMessages(text)).toEqual([{ role: "user", text: "Hello" }, { role: "agent", text: "Hi!" }]);
  });
});
