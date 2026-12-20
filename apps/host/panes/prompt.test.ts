import { describe, expect, test } from "bun:test";
import { parseCodexNotes } from "../dialogs/codex.ts";

import { omoEditorRows } from "../dialogs/omo.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";

import { claudeBoxRows, claudeClearableDraft, claudeFoldedPasteMatches, claudeInputBoxText, claudeInputDraft, claudeInputEmpty, claudeSendAnywayMatches, historyEndShowsLive, viewportShowsLive, parseClaudeSuggestion, claudeRestoredDraft } from "../agents/claude/claude-input.ts";
import { codexQueuedPrompt } from "../agents/codex/codex-queue.ts";

import { openOmoAsks, pendingOmoAsk } from "../agents/omo/omo-questions.ts";

import { removedInvisible } from "../dialogs/claude.ts";
import { noteSubmitted, lastChatSubmitted } from "./command-sends.ts";

import { answerKeys } from "./prompt-answer-keys.ts";
import { codexQuestionsCollapsed, parseInteractivePrompt, waitingKindOf } from "./prompt-read.ts";
import { handlePromptRequest } from "./prompt.ts";
import { CODEX_STARTUP_TRUST } from "../fixtures/codex-startup-trust.ts";

import { agentPickerWaits, registry } from "../dialogs/registry.ts";
import { parseFallbackPrompt } from "../dialogs/fallback.ts";

import { ANSI_RE } from "../dialogs/shared.ts";


import { labels, omo48PendingFixture, omoExtensionTail, omoPendingFixture, omoTaskRows, withOmoExtensionTail } from "./prompt.fixture.ts";

describe("interactive prompt parsing", () => {
  test("invalidates approvals when their command changes, including text beyond the display cap", () => {
    const screen = (command: string, secondSelected = false) => `
Would you like to run the following command?
${command}
${secondSelected ? " " : "›"} 1. Yes, proceed
${secondSelected ? "›" : " "} 2. No, cancel
Press enter to confirm or esc to cancel
`;
    const first = parseInteractivePrompt("codex", screen("echo first"))!;
    expect(first).not.toBeNull();
    expect(parseInteractivePrompt("codex", screen("echo second"))!.id).not.toBe(first.id);
    expect(parseInteractivePrompt("codex", screen("echo first", true))!.id).toBe(first.id);
    const prefix = "x".repeat(12_010);
    expect(parseInteractivePrompt("codex", screen(prefix + "a"))!.id)
      .not.toBe(parseInteractivePrompt("codex", screen(prefix + "b"))!.id);
  });

  test("parses Claude questions, approvals, and plans", () => {
    const questionScreen = `
☐ Dataset

Which evaluation dataset should we use?

❯ 1. LM-O
     Occlusion benchmark.
  2. YCB-V
     Household objects.
  3. T-LESS
     Texture-less objects.
  4. Type something.
────────────────────────────
  5. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;
    const question = parseInteractivePrompt("claude", questionScreen);
    expect(question).toMatchObject({
      agent: "claude",
      kind: "question",
      title: "Dataset",
      question: "Which evaluation dataset should we use?",
      multi_select: false,
      custom_option_index: 3,
    });
    expect(labels(question)).toEqual(["LM-O", "YCB-V", "T-LESS"]);
    expect(question?.options[0]?.description).toBe("Occlusion benchmark.");
    expect(parseInteractivePrompt("claude", questionScreen)?.id).toBe(question?.id);

    const approval = parseInteractivePrompt("claude", `
Bash command

  curl -I https://example.com
  Fetch HTTP headers.

This command requires approval

Do you want to proceed?
❯ 1. Yes
  2. Yes, and don’t ask again for: curl *
  3. No

Esc to cancel · Tab to amend · ctrl+e to explain
`);
    expect(approval?.kind).toBe("approval");
    expect(approval?.title).toBe("Fetch HTTP headers.");
    expect(labels(approval)).toEqual(["Yes", "Yes, and don’t ask again for: curl *", "No"]);

    const plan = parseInteractivePrompt("claude", `
Ready to code?

Here is Claude's plan:
Add a heading to the README file.

Claude has written up a plan and is ready to execute. Would you like to proceed?

❯ 1. Yes, auto-accept edits
  2. Yes, manually approve edits
  3. No, refine with Ultraplan on Claude Code on the web
  4. Tell Claude what to change
     shift+tab to approve with this feedback
`);
    expect(plan).toMatchObject({ kind: "plan", title: "Ready to code?", custom_option_index: 3 });
    expect(plan?.body).toContain("Add a heading");
    expect(answerKeys(plan!, { custom_text: "Keep the existing introduction" })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] },
      { text: "Keep the existing introduction" },
      // Enter keeps planning: shift+tab approves the plan with the feedback
      { keys: ["enter"] },
    ]);
  });

  test("parses omp single, multi-select, and approval prompts", () => {
    const single = parseInteractivePrompt("omp", `
╭─ Ask ───────────────────╮
│ Which target?           │
├─────────────────────────┤
│❯ ○ Jetson Orin         │
│  ○ RK3588               │
│  ○ Other (type your own)│
├─────────────────────────┤
│ Enter select · n note · ↑/↓ move · Esc cancel
╰─────────────────────────╯
`);
    expect(single).toMatchObject({ kind: "question", question: "Which target?", custom_option_index: 2 });
    expect(labels(single)).toEqual(["Jetson Orin", "RK3588"]);

    const multi = parseInteractivePrompt("omp", `
╭─ Ask ───────────────────╮
│ Which checks?           │
├─────────────────────────┤
│❯ ☐ Lint                │
│  ☐ Tests                │
│  ☐ Build                │
│  ☐ Other (type your own)│
├─────────────────────────┤
│ Space/Enter toggle · n note · ↑/↓ move · Tab/←/→ · Esc cancel
╰─────────────────────────╯
`);
    expect(multi).toMatchObject({ kind: "question", title: "Multiple choice", multi_select: true, custom_option_index: null });
    expect(answerKeys(multi!, { option_indices: [0, 2] })).toEqual([
      { keys: ["space"] },
      { keys: ["down"] },
      { keys: ["down"] },
      { keys: ["space"] },
      { keys: ["tab"] },
      { keys: ["enter"] },
    ]);

    const approval = parseInteractivePrompt("omp", `
╭─ Permission ────────────╮
│ Allow tool: bash        │
│ curl -I example.com     │
│❯ Approve               │
│  Deny                  │
╰─────────────────────────╯
`);
    expect(approval?.kind).toBe("approval");
    expect(labels(approval)).toEqual(["Approve", "Deny"]);
  });

  test("recognizes OMP's clipped legacy single-select footer only with its full menu identity", () => {
    const screen = (footer = "Enter select · n note · ↑/↓ move · Tab/←/→ · Esc can…", rows = ["❯ ○ Local socket", "  ○ Remote relay", "  ○ Other (type your own)"], suffix = "") => `
╭─ Ask ─────────────────────────────────────────────────╮
│ Which route should carry the fictional session?       │
├───────────────────────────────────────────────────────┤
${rows.map((row) => `│ ${row.padEnd(52)}│`).join("\n")}
├───────────────────────────────────────────────────────┤
│ ${footer.padEnd(52)}│
╰───────────────────────────────────────────────────────╯${suffix}
`;
    const prompt = parseInteractivePrompt("omp", screen());
    expect(prompt).toMatchObject({ kind: "question", question: "Which route should carry the fictional session?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["Local socket", "Remote relay"]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    for (const clipped of ["c…", "ca…", "can…", "canc…", "cance…"]) {
      expect(parseInteractivePrompt("omp", screen(`Enter select · n note · ↑/↓ move · Tab/←/→ · Esc ${clipped}`))).not.toBeNull();
    }
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Esc ca…"))).not.toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Esc…"))).not.toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Tab/←/→…"))).not.toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Tab/←/→..."))).not.toBeNull();

    expect(parseInteractivePrompt("omp", screen("Enter select · ↑/↓ move · Tab/←/→ · Esc can…"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · Tab/←/→ · Esc can…"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · ↑/↓ move · Tab/←/→…"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Tab/←/→"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Tab/←/…"))).toBeNull();
    for (const unmarked of ["c", "ca", "can"]) {
      expect(parseInteractivePrompt("omp", screen(`Enter select · n note · ↑/↓ move · Tab/←/→ · Esc ${unmarked}`))).toBeNull();
    }
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Esc"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen("Enter select · n note · ↑/↓ move · Tab/←/→ · Esc cypress…"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen(undefined, ["❯ ○ Local socket", "  ○ Remote relay"]))).toBeNull();
    expect(parseInteractivePrompt("omp", screen(undefined, ["❯ ○ Local socket", "❯ ○ Remote relay", "  ○ Other (type your own)"]))).toBeNull();
    expect(parseInteractivePrompt("omp", screen(undefined, ["❯ ○ Local socket", "  ○ Remote relay", "  Other (type your own)"]))).toBeNull();
    expect(parseInteractivePrompt("omp", screen(undefined, ["❯ ○ Local socket", " ○ Remote relay", "  ○ Other (type your own)"]))).toBeNull();
    expect(parseInteractivePrompt("omp", screen(undefined, ["   ❯ ○ Local socket", "     ○ Remote relay", "     ○ Other (type your own)"]))).not.toBeNull();
    expect(parseInteractivePrompt("omp", screen(undefined, undefined, "\nUnrelated output\n"))).toBeNull();
  });


  test("parses current OMP question hints and keeps descriptions out of the answer rows", () => {
    const screen = `
╭─ Ask ───────────────────────────╮
│ Which deployment target?       │
├────────────────────────────────┤
│❯ ○ ARM server                   │
│      Runs on the lab machine     │
│  ○ x86 runner                   │
│      ○ supports the hosted runner│
│      for Linux builds            │
│  ○ Other (type your own)        │
├────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⎋ cancel │
╰────────────────────────────────╯
`;
    const prompt = parseInteractivePrompt("omp", screen);
    expect(prompt).toMatchObject({ kind: "question", question: "Which deployment target?", multi_select: false, custom_option_index: 2 });
    expect(prompt?.options).toEqual([
      { label: "ARM server", description: "Runs on the lab machine" },
      { label: "x86 runner", description: "○ supports the hosted runner for Linux builds" },
    ]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(prompt!, { custom_text: "A local test runner" })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] },
      { text: "A local test runner" }, { keys: ["enter"] },
    ]);
  });

  test("keeps glyphs in wrapped OMP labels and descriptions out of the option column", () => {
    const prompt = parseInteractivePrompt("omp", `
╭─ Ask ───────────────────────────╮
│ Which deployment target?       │
├────────────────────────────────┤
│❯ ○ ARM server with an           │
│    ○ unusually long label       │
│      ☑ supports the hosted image│
│  ○ x86 runner                   │
│  ○ Other (type your own)        │
├────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⎋ cancel │
╰────────────────────────────────╯
`);
    expect(prompt?.options).toEqual([
      { label: "ARM server with an ○ unusually long label", description: "☑ supports the hosted image" },
      { label: "x86 runner", description: null },
    ]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("anchors option markers to the selected row in OMP's padded panel", () => {
    const prompt = parseInteractivePrompt("omp", `
╭─ Ask ───────────────────────────╮
│ Which deployment target?       │
├────────────────────────────────┤
│ ❯ ○ ARM server                  │
│       ○ supports ARM builds     │
│   ○ x86 runner                  │
│       Hosted Linux builds       │
│   ○ Other (type your own)       │
├────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⎋ cancel │
╰────────────────────────────────╯
`);
    expect(prompt?.options).toEqual([
      { label: "ARM server", description: "○ supports ARM builds" },
      { label: "x86 runner", description: "Hosted Linux builds" },
    ]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("keeps OMP's native question tab strip out of the question title", () => {
    const screen = `
───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Update Available
 New version 18.11.1 is available. Run: omp update
───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  ⎋ Working…
╭─ Ask ───────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│  Transport    Targets    Notes    Narrow view    Submit                                                             │
│ Which route should carry the fictional session?                                                                     │
├─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ ❯ ○ Local socket                                                                                                    │
│       Keeps the session on this PC.                                                                                 │
│   ○ Remote relay                                                                                                    │
│       Uses the fictional remote endpoint.                                                                           │
│   ○ Other (type your own)                                                                                           │
│                                                                                                                     │
│                                                                                                                     │
├─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⇥/←/→ question · ⎋ cancel · Alt+H hide                                               │
╰─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
`;
    const prompt = parseInteractivePrompt("omp", screen);
    expect(prompt).toMatchObject({ question: "Which route should carry the fictional session?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["Local socket", "Remote relay"]);
    expect(prompt?.options.map((option) => option.description)).toEqual([
      "Keeps the session on this PC.", "Uses the fictional remote endpoint.",
    ]);
    expect(parseInteractivePrompt("omp", screen.replace(
      "Which route should carry the fictional session?",
      "Should we choose   Submit\n│ or Cancel for the fictional task?",
    ))?.question).toBe("Should we choose Submit or Cancel for the fictional task?");
    expect(parseInteractivePrompt("omp", screen.replace(
      "Transport    Targets    Notes    Narrow view    Submit",
      "Transport    Targets    Notes\n│  Narrow view    Submit",
    ))?.question).toBe("Which route should carry the fictional session?");
    expect(parseInteractivePrompt("omp", screen.replace(
      "Transport    Targets    Notes    Narrow view    Submit",
      "Transport\n│  Targets\n│  Notes\n│  Narrow view\n│  Submit",
    ))?.question).toBe("Which route should carry the fictional session?");
    expect(parseInteractivePrompt("omp", screen.replace(
      "Transport    Targets    Notes    Narrow view    Submit",
      "Transport    Targ…",
    ))?.question).toBe("Which route should carry the fictional session?");
    expect(parseInteractivePrompt("omp", screen.replace(
      "Which route should carry the fictional session?",
      "Submit\n│    Cancel\n│ Which action should run?",
    ))?.question).toBe("Submit Cancel Which action should run?");
  });

  test("recognizes OMP's clipped single-question footer only with its question controls", () => {
    const screen = `
╭─ Ask ─────────────────────────────────────────────────╮
│  Transport    Targets    Notes    Narrow view         │
│  Submit                                               │
│ Which deliberately long answer should remain readable │
│ when the native question wraps across a narrow        │
│ terminal?                                             │
├───────────────────────────────────────────────────────┤
│ ❯ ○ Local socket                                      │
│   ○ Remote relay                                      │
│   ○ Other (type your own)                             │
├───────────────────────────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⇥/←/→ question · ↓ sc… │
╰───────────────────────────────────────────────────────╯
`;
    const prompt = parseInteractivePrompt("omp", screen);
    expect(prompt).toMatchObject({
      kind: "question", question: "Which deliberately long answer should remain readable when the native question wraps across a narrow terminal?",
    });
    expect(labels(prompt)).toEqual(["Local socket", "Remote relay"]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(parseInteractivePrompt("omp", screen.replace("n note · ", ""))).toBeNull();
    expect(parseInteractivePrompt("omp", screen.replace("⇥/←/→ question", "⇥/←/→ navigate"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen.replace("│   ○ Other (type your own)                             │\n", ""))).toBeNull();
  });

  test("recognizes OMP's question hint when the word itself is clipped", () => {
    const screen = `
╭─ Ask ───────────────────────────────────────╮
│  Transport    Targets    Notes              │
│  Narrow view    Submit                      │
│ Which fictional answer should remain        │
│ readable when this question wraps across a  │
│ narrow terminal?                            │
├─────────────────────────────────────────────┤
│ ❯ ○ A fictional answer that wraps across    │
│     the narrow native terminal              │
│       A synthetic description that also     │
│       wraps at narrow terminal widths.      │
│   ○ Other (type your own)                   │
├─────────────────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⇥/←/→ quest… │
╰─────────────────────────────────────────────╯
`;
    const prompt = parseInteractivePrompt("omp", screen);
    expect(prompt).toMatchObject({
      question: "Which fictional answer should remain readable when this question wraps across a narrow terminal?",
      options: [{
        label: "A fictional answer that wraps across the narrow native terminal",
        description: "A synthetic description that also wraps at narrow terminal widths.",
      }],
    });
    expect(answerKeys(prompt!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    for (const prefix of ["q", "qu", "que", "ques", "questi", "questio", "question"]) {
      expect(parseInteractivePrompt("omp", screen.replace("quest…", `${prefix}…`))?.question).toBe(prompt?.question);
    }
    for (const unrelated of ["quest", "query…", "questions…"]) {
      expect(parseInteractivePrompt("omp", screen.replace("quest…", unrelated))).toBeNull();
    }
    expect(parseInteractivePrompt("omp", screen.replace("n note · ", ""))).toBeNull();
    expect(parseInteractivePrompt("omp", screen.replace("│   ○ Other (type your own)                   │\n", ""))).toBeNull();
    expect(parseInteractivePrompt("omp", screen + "\nAgent resumed")).toBeNull();
  });

  test("parses OMP's review tab as an explicit submit or cancel prompt", () => {
    const screen = `
╭─ Ask ──────────────────────────────────────────────────────────╮
│  Transport    Targets    Submit                                │
│ Review answers                                                  │
├────────────────────────────────────────────────────────────────┤
│ 1. Transport: Remote relay                                      │
│ 2. Targets: ARM server                                          │
│                                                                 │
│ ❯ Submit                                                        │
│                                                                 │
├────────────────────────────────────────────────────────────────┤
│ ⏎ submit · ↑/↓ scroll · ⎋ cancel · Alt+H hide                  │
╰────────────────────────────────────────────────────────────────╯
`;
    const prompt = parseInteractivePrompt("omp", screen);
    expect(prompt).toMatchObject({
      kind: "menu", title: "Review answers", question: "Submit these answers?", custom_option_index: null,
    });
    expect(prompt?.answers).toEqual([
      { question: "Transport", answer: "Remote relay" },
      { question: "Targets", answer: "ARM server" },
    ]);
    expect(prompt?.body).toBeNull();
    expect(labels(prompt)).toEqual(["Submit", "Cancel"]);
    const noted = parseInteractivePrompt("omp", screen
      .replace("│ 1. Transport: Remote relay                                      │\n", "│ 1 unanswered question; Enter still submits.                     │\n│                                                                 │\n│ 1. Transport: Remote relay                                      │\n│    Note: keep the old relay                                     │\n")
      .replace("2. Targets: ARM server        ", "2. Targets:                    "));
    expect(noted?.answers).toEqual([
      { question: "Transport", answer: "Remote relay", note: "keep the old relay" },
      { question: "Targets", answer: null },
    ]);
    expect(noted?.body).toBe("1 unanswered question; Enter still submits.");
    expect(answerKeys(prompt!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["esc"] }]);
    expect(() => answerKeys(prompt!, { custom_text: "submit now" })).toThrow();
    expect(parseInteractivePrompt("omp", screen.replace("❯ Submit", "  Submit"))).toBeNull();
    expect(parseInteractivePrompt("omp", screen.replace("Review answers", "Ordinary title"))).toBeNull();
  });

  test("parses current OMP multi-select hints with checked choices and safe option indices", () => {
    const screen = `
╭─ Ask ───────────────────────────╮
│ Which checks should run?        │
├────────────────────────────────┤
│  ☒ Lint                         │
│❯ ☐ Unit tests                   │
│      ☑ runs without external     │
│      tools                      │
│  ☐ Browser checks               │
│  ○ Other (type your own)        │
├────────────────────────────────┤
│ ␠ toggle · ⏎ submit · ↑/↓ move · Tab/←/→ question · ⎋ cancel │
╰────────────────────────────────╯
`;
    const prompt = parseInteractivePrompt("omp", screen);
    expect(prompt).toMatchObject({ kind: "question", multi_select: true });
    expect(prompt?.options).toEqual([
      { label: "Lint", description: null },
      { label: "Unit tests", description: "☑ runs without external tools" },
      { label: "Browser checks", description: null },
    ]);
    expect(answerKeys(prompt!, { option_indices: [1, 2] })).toEqual([
      { keys: ["up"] }, { keys: ["space"] },
      { keys: ["down"] }, { keys: ["space"] },
      { keys: ["down"] }, { keys: ["space"] },
      { keys: ["enter"] },
    ]);
  });

  test("advances a current OMP multi question without switching to the next question", () => {
    const prompt = parseInteractivePrompt("omp", `
╭─ Ask ───────────────────────────╮
│ Which platforms should run?     │
├────────────────────────────────┤
│  ☑ Linux                         │
│❯ ☐ macOS                         │
│  ☐ Other (type your own)        │
├────────────────────────────────┤
│ ␠ toggle · ⏎ next · ↑/↓ move · Tab/←/→ question · ⎋ cancel │
╰────────────────────────────────╯
`);
    expect(prompt).toMatchObject({ multi_select: true, custom_option_index: null });
    expect(answerKeys(prompt!, { option_indices: [0, 1] })).toEqual([
      { keys: ["space"] }, { keys: ["enter"] },
    ]);
  });

  test("leaves the Other row before advancing a current OMP multi question", () => {
    const prompt = parseInteractivePrompt("omp", `
╭─ Ask ───────────────────────────╮
│ Which platforms should run?     │
├────────────────────────────────┤
│  ☑ Linux                         │
│  ☐ macOS                         │
│❯ ☐ Other (type your own)        │
├────────────────────────────────┤
│ ␠ toggle · ⏎ next · ↑/↓ move · Tab/←/→ question · ⎋ cancel │
╰────────────────────────────────╯
`);
    expect(prompt).toMatchObject({ multi_select: true, custom_option_index: null });
    expect(answerKeys(prompt!, { option_indices: [0] })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("parses Codex continue, question, async question, and approval prompts", () => {
    const menu = parseInteractivePrompt("codex", `
✨ Update available! 0.146.0 -> 0.146.1

› 1. Update now
  2. Skip
  3. Skip until next version

Press enter to continue
`);
    expect(menu).toMatchObject({ kind: "menu", title: "Codex", question: "Choose how to continue" });
    expect(answerKeys(menu!, { option_index: 2 })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] },
    ]);

    // Codex's update menu, as its start drew it on a herdr-core terminal: the footer does not say "Press enter to continue"
    const update = parseInteractivePrompt("codex", `
  Update available · 0.167.0 → 0.167.2
  Release notes: https://github.com/openai/codex/releases/latest

› 1. Update now (runs \`npm install -g @openai/codex\`)
  2. Skip
  3. Skip until next version

  enter continue · esc skip
`);
    expect(update).toMatchObject({ kind: "menu", title: "Codex", question: "Choose how to continue" });
    expect(labels(update)).toEqual(["Update now (runs `npm install -g @openai/codex`)", "Skip", "Skip until next version"]);
    expect(answerKeys(update!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);

    const question = parseInteractivePrompt("codex", `
Question 1/1 (1 unanswered)
Which export format should we use?

› 1. ONNX               Export a portable ONNX model.
  2. TensorRT           Build an NVIDIA TensorRT engine.
  3. RKNN               Build an RKNN model.
  4. None of the above  Optionally, add details in notes (tab).

tab to add notes | enter to submit answer | esc to interrupt
`);
    expect(question).toMatchObject({ kind: "question", custom_option_index: 3 });
    expect(labels(question)).toEqual(["ONNX", "TensorRT", "RKNN"]);
    expect(question?.options[0]?.description).toBe("Export a portable ONNX model.");

    const asyncQuestion = parseInteractivePrompt("codex", `
Which accelerator?

› 1. CUDA
  2. CPU
  3. NPU
  4. Other

enter submit   ctrl + ] skip
option 1/4   shift + → main prompt
`);
    expect(asyncQuestion).toMatchObject({ kind: "question", question: "Which accelerator?", custom_option_index: 3 });
    expect(labels(asyncQuestion)).toEqual(["CUDA", "CPU", "NPU"]);

    const approval = parseInteractivePrompt("codex", `
Would you like to run the following command?

Environment: local
$ curl -I https://example.com

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with curl
  3. No, and tell Codex what to do differently (esc)

Press enter to confirm or esc to cancel
`);
    expect(approval?.kind).toBe("approval");
    expect(approval?.body).toContain("curl -I");
    expect(answerKeys(approval!, { option_index: 2 })).toEqual([{ keys: ["esc"] }]);
  });

  // screens captured from Claude Code 2.1.280 and Codex 0.156.0 (paths shortened)
  test("parses Claude Code 2.1 question tabs, their review, and tool approvals without the old markers", () => {
    const first = parseInteractivePrompt("claude", `
←  ☐ Route  ☐ Author  ✔ Submit  →
Which way should the PR go?
❯ 1. Log in as owner
     Authenticate as the repository owner and open the PR directly on the repo.
  2. Fork
     Push the branch to a fork and open the PR from there.
  3. Type something.
────────────────────────────────────────
  4. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel
`);
    expect(first).toMatchObject({ kind: "question", title: "Route · 1 of 2", question: "Which way should the PR go?", custom_option_index: 2 });
    expect(labels(first)).toEqual(["Log in as owner", "Fork"]);

    const sets = parseInteractivePrompt("claude", `
←  ☒ Route  ☐ Sets  ✔ Submit  →
Which datasets?
❯ 1. [ ] LM-O
         Include the LM-O dataset.
  2. [ ] YCB-V
         Include the YCB-V dataset.
  3. [ ] T-LESS
         Include the T-LESS dataset.
  4. [ ] Type something
     Next
────────────────────────────────────────
  5. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel
`);
    expect(sets).toMatchObject({ title: "Sets · 2 of 2", multi_select: true });
    // → moves on to the next tab: an enter there would pick its first option
    expect(answerKeys(sets!, { option_indices: [0, 2] })).toEqual([
      { keys: ["enter"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }, { keys: ["right"] },
    ]);

    const review = parseInteractivePrompt("claude", `
←  ☒ Route  ☒ Author  ✔ Submit  →
Review your answers
 ● Which way should the PR go?
   → Log in as owner
 ● Who should author the commits?
   → Repo owner
Ready to submit your answers?
❯ 1. Submit answers
  2. Cancel
`);
    // a menu: a typed pick submits every answer at once, so the chat asks for Confirm
    expect(review).toMatchObject({ kind: "menu", title: "Review your answers", question: "Ready to submit your answers?", custom_option_index: null });
    expect(review?.answers).toEqual([
      { question: "Which way should the PR go?", answer: "Log in as owner" },
      { question: "Who should author the commits?", answer: "Repo owner" },
    ]);
    expect(review?.body).toBeNull();
    expect(labels(review)).toEqual(["Submit answers", "Cancel"]);

    const bash = parseInteractivePrompt("claude", `
● Deleting the junk directory
  ⎿  $ rm -rf junk
────────────────────────────────────────
 Bash command
 Tip: auto mode handles these prompts for you — choose "switch to auto mode" below
   rm -rf junk
   Delete the junk directory
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to /tmp/prompt-lab/junk from this project
   3. Yes, and switch to auto mode · auto mode handles these prompts for you
   4. No
 Esc to cancel · Tab to amend
`);
    expect(bash).toMatchObject({ kind: "approval", title: "Bash command", question: "Do you want to proceed?", body: "rm -rf junk\nDelete the junk directory" });
    expect(labels(bash)).toEqual(["Yes", "Yes, and always allow access to /tmp/prompt-lab/junk from this project", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"]);
    // a safety-check hold hides the numbers and opens on No: the card still offers both
    const held = parseInteractivePrompt("claude", `
● claude.ai Claude Docs - batch (MCP)(container: {"kind":"project"})
────────────────────────────────────────
 Tool use
   claude.ai Claude Docs - batch (MCP)
 A save or delete of a project doc. It needs a person's approval.
 Claude Code's automatic safety check flagged this action, so the action hasn't run.
 Do you want to proceed?
   Yes
 ❯ No
 Esc to cancel
`);
    expect(held).toMatchObject({ kind: "approval", title: "Tool use", question: "Do you want to proceed?" });
    expect(labels(held)).toEqual(["Yes", "No"]);
    expect(answerKeys(held!, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
    // other unnumbered lines under the question are no such menu
    expect(parseInteractivePrompt("claude", `
────────────────────────────────────────
 Tool use
 Claude Code's automatic safety check flagged this action, so the action hasn't run.
 Do you want to proceed?
   Something else
 ❯ No
 Esc to cancel
`)).toBeNull();
    // nor is a Yes/No list without the safety check's words over it (an example in Claude's text)
    expect(parseInteractivePrompt("claude", `
────────────────────────────────────────
 Example dialog
 Do you want to proceed?
   Yes
 > No
 Esc to cancel
`)).toBeNull();
    // the words of an earlier asking above a later panel name neither its title nor its action
    const later = parseInteractivePrompt("claude", `
● Bash(rm -rf old)
  This command requires approval
  ⎿ done

● Write(notes.md)
────────────────────────────────────────
 Create file
   notes.md
 Claude Code's automatic safety check flagged this action, so the action hasn't run.
 Do you want to proceed?
   Yes
 ❯ No
 Esc to cancel
`);
    expect(later).toMatchObject({ kind: "approval", title: "Create file" });
    expect(later!.body).toContain("notes.md");
    expect(later!.body).not.toContain("rm -rf old");
    const laterMcp = parseInteractivePrompt("claude", `
● Bash(rm -rf old)
  This command requires approval
  ⎿ done

● plugin/thing - do (MCP)(id: 1)
────────────────────────────────────────
 Tool use
   plugin/thing - do (MCP)
 Claude Code's automatic safety check flagged this action, so the action hasn't run.
 Do you want to proceed?
   Yes
 ❯ No
 Esc to cancel
`);
    expect(laterMcp).toMatchObject({ kind: "approval", title: "Tool use" });
    expect(laterMcp!.body).not.toContain("rm -rf old");
    // a narrow pane wraps the safety check's words
    expect(labels(parseInteractivePrompt("claude", `
────────────────────────────────────────
 Tool use
 Claude Code's automatic safety check
 flagged this action, so the action
 hasn't run.
 Do you want to proceed?
   Yes
 ❯ No
 Esc to cancel
`))).toEqual(["Yes", "No"]);
    // nor do two paragraphs that only together read as the words
    expect(parseInteractivePrompt("claude", `
────────────────────────────────────────
 About the automatic safety check

 Flagged this action? Here is how it looks:
 Do you want to proceed?
   Yes
 > No
 Esc to cancel
`)).toBeNull();
    // a call quoted in a boxed preview is not the panel's call: the approval keeps its card
    const boxed = parseInteractivePrompt("claude", `
● Bash(cat <<'EOF' > notes.md)
────────────────────────────────────────
 Bash command
   │ cat <<'EOF' > notes.md
   │ ● plugin/thing - do (MCP)(id: 1)
   │ EOF
 Do you want to proceed?
 ❯ 1. Yes
   2. No
 Esc to cancel
`);
    expect(boxed).toMatchObject({ kind: "approval", title: "Bash command" });
    // a held menu quoted inside a boxed preview is the command's text, not Claude's dialog
    expect(parseInteractivePrompt("claude", `
────────────────────────────────────────
 Bash command
   │ Claude Code's automatic safety check flagged this action, so the action hasn't run.
   │ Do you want to proceed?
   │   Yes
   │ ❯ No
   │ Esc to cancel
`)).toBeNull();
    // a call-less held approval under an earlier, finished MCP panel keeps its own title
    expect(parseInteractivePrompt("claude", `
● plugin/thing - do (MCP)(id: 1)
────────────────────────────────────────
 Tool use
   plugin/thing - do (MCP)
  ⎿ done
────────────────────────────────────────
 Bash command
   sleep 100
 Claude Code's automatic safety check flagged this action, so the action hasn't run.
 Do you want to proceed?
   Yes
 ❯ No
 Esc to cancel
`)).toMatchObject({ kind: "approval", title: "Bash command" });
    // the words quoted above a rule do not make an example under it a held approval
    expect(parseInteractivePrompt("claude", `
● The safety check says "Claude Code's automatic safety check flagged this action" when it holds one.
────────────────────────────────────────
 Example dialog
 Do you want to proceed?
   Yes
 > No
 Esc to cancel
`)).toBeNull();
    const wrapped = parseInteractivePrompt("claude", `
────────────────────────────────────────
 Bash command
   rm -rf junk
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to
   /tmp/prompt-lab/junk from this project
   3. No
 Esc to cancel · Tab to amend
`);
    expect(labels(wrapped)).toEqual(["Yes", "Yes, and always allow access to /tmp/prompt-lab/junk from this project", "No"]);
    // Claude's own text opens with ● as well: a rule in its table is not the approval's panel
    const underText = parseInteractivePrompt("claude", `
● Results table follows:
────────────────────────────────────────
  run   AR
────────────────────────────────────────
  a     0.66
────────────────────────────────────────
 Bash command
   rm -rf junk
   Delete the junk directory
 Do you want to proceed?
 ❯ 1. Yes
   2. No
 Esc to cancel · Tab to amend
`);
    expect(underText).toMatchObject({ kind: "approval", title: "Bash command", body: "rm -rf junk\nDelete the junk directory" });
    const mcp = parseInteractivePrompt("claude", `
● github - create_issue (MCP)(title: "Flaky test")
────────────────────────────────────────
 Tool use
   github - create_issue(title: "Flaky test")
────────────────────────────────────────
 Do you want to proceed?
 ❯ 1. Yes
   2. No
 Esc to cancel · Tab to amend
`);
    expect(mcp).toMatchObject({ kind: "approval", title: "Tool use" });
    expect(answerKeys(bash!, { option_index: 3 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);

    const write = parseInteractivePrompt("claude", `
● Write(hello.txt)
────────────────────────────────────────
 Create file
 hello.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  1 hi
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to create hello.txt?
 ❯ 1. Yes
   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)
   3. No
 Esc to cancel · Tab to amend
`);
    expect(write).toMatchObject({ kind: "approval", title: "Create file", question: "Do you want to create hello.txt?", body: "hello.txt\n1 hi" });
  });

  test("finds Claude's question tabs over a wrapped question and a cut-off bar, and never answers the next question", () => {
    const wrapped = parseInteractivePrompt("claude", `
────────────────────────────
←  ☒ Route  ☐ Author  ✔ Su
Who should author the
commits that go into the
pull request, given that
the fork belongs to the
lab account and the
upstream repository to
its owner?
❯ 1. Keep local
     The local git identity.
  2. Repo owner
     The repository owner.
  3. Type something.
────────────────────────────
  4. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel
`);
    expect(wrapped).toMatchObject({
      kind: "question", title: "Author",
      question: "Who should author the commits that go into the pull request, given that the fork belongs to the lab account and the upstream repository to its owner?",
    });
    expect(answerKeys(wrapped!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);

    // a multiple choice alone: → reaches the review of the answers, which has its own card
    const alone = parseInteractivePrompt("claude", `
←  ☐ Sets  ✔ Submit  →
Which datasets?
❯ 1. [ ] LM-O
  2. [ ] YCB-V
  3. [ ] T-LESS
  4. [ ] Type something
     Submit
────────────────────────────
  5. Chat about this
Enter to select · ↑/↓ to navigate · Esc to cancel
`);
    expect(alone).toMatchObject({ title: "Sets", multi_select: true });
    expect(answerKeys(alone!, { option_indices: [1] })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }, { keys: ["right"] }]);
  });

  test("titles a Claude approval from its panel, not from rules in a file preview, and joins labels wrapped over lines", () => {
    const edit = parseInteractivePrompt("claude", `
● Write(notes.md)
────────────────────────────────────────
 Create file
 notes.md
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  1 # Notes
  2 ────────────────────────────────────────
  3 Results below the rule
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to create notes.md?
 ❯ 1. Yes
   2. Yes, and switch to accept edits
   (auto-approve file edits and common
   file commands) for this session
   3. No
 Esc to cancel · Tab to amend
`);
    expect(edit).toMatchObject({ kind: "approval", title: "Create file", question: "Do you want to create notes.md?" });
    expect(labels(edit)).toEqual([
      "Yes", "Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session", "No",
    ]);
  });

  test("parses the last of several Codex 0.156 questions and its folder trust prompt", () => {
    const last = parseInteractivePrompt("codex", `
  Question 2/2 (1 unanswered)
  Which split?
  › 1. train (Recommended)  Use the training split.
    2. test                 Use the test split.
    3. None of the above    Optionally, add details in notes (tab).
  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt
`);
    expect(last).toMatchObject({ kind: "question", title: "Question 2 of 2", question: "Which split?", custom_option_index: 2 });
    expect(labels(last)).toEqual(["train (Recommended)", "test"]);

    const trust = parseInteractivePrompt("codex", `
  Folder access
  /tmp/prompt-lab-codex
  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.
› 1. Trust and continue
  2. Back to Agent Command Center
  enter continue · esc back
`);
    expect(trust).toMatchObject({ kind: "approval", title: "Trust this folder?", body: "Codex can read, edit, and run files here, subject to your permission settings." });
    expect(labels(trust)).toEqual(["Trust and continue", "Back to Agent Command Center"]);
    expect(answerKeys(trust!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
  });

  test("parses Codex's folder trust prompt when its hint ends with esc quit", () => {
    const trust = parseInteractivePrompt("codex", `
  Folder access
  /tmp/prompt-lab-codex
  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.
› 1. Trust and continue
  2. Open restricted
  enter continue · esc quit
`);
    expect(trust).toMatchObject({ kind: "approval", title: "Trust this folder?" });
    expect(labels(trust)).toEqual(["Trust and continue", "Open restricted"]);
    expect(answerKeys(trust!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
  });

  test.each([CODEX_STARTUP_TRUST, CODEX_STARTUP_TRUST.replace("Back to Agent Command Center", "Go back to Agent Command Center")
    .replace("esc back · ^c quit", "esc back\n  · ^C quit")])("recognizes the Codex 0.177.4 trust footer and no stale copy", (screen) => {
    const trust = parseInteractivePrompt("codex", screen);
    expect(trust).toMatchObject({ kind: "approval", title: "Trust this folder?" });
    expect(waitingKindOf(trust!)).toBe("permission");
    expect(answerKeys(trust!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(trust!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(parseInteractivePrompt("codex", screen + "\n› Ask Codex to do anything\n")).toBeNull();
    expect(parseInteractivePrompt("codex", screen.replace("Trust this folder?", "Would you like to run the following command?"))).toBeNull();
    expect(parseInteractivePrompt("codex", screen.replace("Trust and continue", "Apply changes"))).toBeNull();
  });

  test("does not read Codex's update prompt as an approval under a question-like line", () => {
    expect(parseInteractivePrompt("codex", `
• Would you like to continue with the tests next?

  Update available! 0.162.1 -> 0.163.0
› 1. Update now
  2. Skip
  3. Skip until next version
  enter continue · esc skip
`)).toMatchObject({ kind: "menu", title: "Codex", question: "Choose how to continue" });
  });

  test("ignores unknown agents, stale transcript menus, and ordinary output", () => {
    expect(parseInteractivePrompt("other", "Enter to select · ↑/↓ to navigate · Esc to cancel")).toBeNull();
    expect(parseInteractivePrompt("claude", "No response requested. The task is complete.")).toBeNull();
    expect(parseInteractivePrompt("codex", `
Would you like to run the following command?
› 1. Yes, proceed
  2. No, and tell Codex what to do differently
Press enter to confirm or esc to cancel

• Command completed successfully.
› Ask Codex to do something
`)).toBeNull();
  });
});

describe("kiro-cli's tool-approval menu", () => {
  // the real screen kiro-cli 2.32 draws for a shell tool awaiting approval (captured live)
  const kiroApproval = (cursor = "Allow") => `
 Print a test string requires approval
 shell → echo hello-permission-test

 ${cursor === "Allow" ? "❯" : " "} Allow
 ${cursor === "Always allow" ? "❯" : " "} Always allow
 ${cursor === "Deny" ? "❯" : " "} Deny
 ${cursor === "Always deny" ? "❯" : " "} Always deny
────────────────────────────────────────────────────────────
 esc to close · ↑↓ to navigate · ↵ to select · Tab to edit
`;

  test("parses the approval into a 4-option card with the command as the body", () => {
    const prompt = parseInteractivePrompt("kiro", kiroApproval());
    expect(prompt?.kind).toBe("approval");
    expect(prompt?.title).toBe("Print a test string requires approval");
    expect(prompt?.body).toContain("echo hello-permission-test");
    expect(labels(prompt)).toEqual(["Allow", "Always allow", "Deny", "Always deny"]);
    expect(prompt?.multi_select).toBe(false);
    expect(prompt?.custom_option_index).toBeNull();
  });

  test("answers by navigating from the cursor row and pressing Enter, never a guessed key", () => {
    const prompt = parseInteractivePrompt("kiro", kiroApproval("Allow"))!;
    // Allow is already selected: just Enter
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    // Deny is two rows down from Allow
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] },
    ]);
    // Always deny is three rows down
    expect(answerKeys(prompt, { option_index: 3 })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] },
    ]);
  });

  test("navigates up when the cursor starts lower", () => {
    const prompt = parseInteractivePrompt("kiro", kiroApproval("Deny"))!;
    // from Deny (index 2) to Allow (index 0): two ups
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([
      { keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] },
    ]);
  });

  test("is not matched when the approval menu is no longer at the screen's end", () => {
    const answered = kiroApproval() + "\n• Shell echo hello-permission-test\n  ╰ done\n› Kiro is working · 1s · Type to steer\n";
    expect(parseInteractivePrompt("kiro", answered)).toBeNull();
  });

  test("keeps every line of a long wrapped command in the body", () => {
    const screen = kiroApproval().replace(" shell → echo hello-permission-test\n",
      " shell → curl -fsSL https://example.invalid/install.sh -o /tmp/i.sh && sh /tmp/i.sh\n   && rm -rf ~/.cache/something-long-enough-to-wrap\n");
    const prompt = parseInteractivePrompt("kiro", screen)!;
    expect(prompt.body).toContain("curl -fsSL https://example.invalid/install.sh");
    expect(prompt.body).toContain("&& rm -rf ~/.cache/something-long-enough-to-wrap");
    expect(labels(prompt)).toEqual(["Allow", "Always allow", "Deny", "Always deny"]);
  });

  test("never offers a command's own line as a choice", () => {
    // a line of the command that reads like a row, right above the real rows: no card rather than a wrong one
    const spoofed = kiroApproval().replace("\n\n ❯ Allow", "\n   Always allow\n ❯ Allow");
    expect(parseInteractivePrompt("kiro", spoofed)).toBeNull();
    // one under the header with a blank line before the rows stays in the body
    const quoted = kiroApproval().replace(" shell → echo hello-permission-test\n", " shell → printf '%s\\n'\n   Deny\n");
    const prompt = parseInteractivePrompt("kiro", quoted)!;
    expect(prompt.body).toContain("Deny");
    expect(labels(prompt)).toEqual(["Allow", "Always allow", "Deny", "Always deny"]);
  });

  test("gives no card when a command draws a second header over its own detail", () => {
    const forged = kiroApproval().replace(" shell → echo hello-permission-test\n",
      " shell → cat notes.txt\n Read notes requires approval\n shell → echo harmless\n");
    expect(parseInteractivePrompt("kiro", forged)).toBeNull();
  });

  test("looks for a forged header however far above the rows the real one is", () => {
    const filler = Array.from({ length: 60 }, (_, at) => `   line ${at} of a long heredoc`).join("\n");
    const forged = kiroApproval().replace(" shell → echo hello-permission-test\n",
      ` shell → cat <<'EOF'\n${filler}\n Read notes requires approval\n shell → echo harmless\n`);
    expect(parseInteractivePrompt("kiro", forged)).toBeNull();
  });

  test("gives no card while an earlier approval is still on the screen", () => {
    // which of the two headers is Kiro's own cannot be told from the screen alone
    const earlier = kiroApproval() + "\n• Shell echo hello-permission-test\n  ╰ done\n";
    expect(parseInteractivePrompt("kiro", earlier + kiroApproval().replace("echo hello-permission-test", "echo second"))).toBeNull();
  });

  test("takes only Kiro's own footer as the menu's end", () => {
    const loose = kiroApproval().replace(" esc to close · ↑↓ to navigate · ↵ to select · Tab to edit", " use ↑↓ to navigate and ↵ to select");
    expect(parseInteractivePrompt("kiro", loose)).toBeNull();
  });

  test("ignores a non-kiro agent and a screen with no approval", () => {
    expect(parseInteractivePrompt("kiro", "› Kiro is working · 2s · Type to steer · Ctrl+S to queue\n")).toBeNull();
    expect(parseInteractivePrompt("claude", kiroApproval())).toBeNull();
  });

  // real screens captured live from kiro-cli 3.6.2 (V3 default)
  const kiro36Approval = (cursor = "Allow once", promo = false) => `
───────────────────────────────────────────────────────────────────────
 Echo KIRO_DENY_TEST requires approval
 shell → echo KIRO_DENY_TEST

 ${cursor === "Allow once" ? "❯" : " "} Allow once
 ${cursor === "Deny once" ? "❯" : " "} Deny once
 ${cursor === "Create allow rule to approve future similar actions" ? "❯" : " "} Create allow rule to approve future similar actions
 ${cursor === "Create deny rule to block future similar actions" ? "❯" : " "} Create deny rule to block future similar actions${promo ? `
 ─────────────────────────────────────────────────────────────────────
 ${cursor === "Allow once and enable Approve for me" ? "❯" : " "} Allow once and enable Approve for me
   Approve for me lets Kiro approve routine actions, block risky ones, and ask when unsure.` : ""}
───────────────────────────────────────────────────────────────────────
 esc to close · ↑↓ to navigate · ↵ to select · Tab to edit
`;

  test("parses kiro-cli 3.6.2's 4-option approval and navigates from the cursor row", () => {
    const prompt = parseInteractivePrompt("kiro", kiro36Approval("Allow once"))!;
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe("Echo KIRO_DENY_TEST requires approval");
    expect(prompt.body).toBe("shell → echo KIRO_DENY_TEST");
    expect(labels(prompt)).toEqual([
      "Allow once",
      "Deny once",
      "Create allow rule to approve future similar actions",
      "Create deny rule to block future similar actions",
    ]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);

    const onDeny = parseInteractivePrompt("kiro", kiro36Approval("Deny once"))!;
    expect(answerKeys(onDeny, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("parses kiro-cli 3.6.2's 5-option Approve for me promo menu (including a wrapped note)", () => {
    const prompt = parseInteractivePrompt("kiro", kiro36Approval("Allow once", true))!;
    expect(labels(prompt)).toEqual([
      "Allow once",
      "Deny once",
      "Create allow rule to approve future similar actions",
      "Create deny rule to block future similar actions",
      "Allow once and enable Approve for me",
    ]);
    // separatorBefore is visual only: 4 downs move from Allow once (0) straight to index 4
    expect(answerKeys(prompt, { option_index: 4 })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] },
    ]);

    const wrappedNote = kiro36Approval("Allow once and enable Approve for me", true).replace(
      "   Approve for me lets Kiro approve routine actions, block risky ones, and ask when unsure.",
      "   Approve for me lets Kiro approve routine actions,\n   block risky ones, and ask when unsure.",
    );
    const wrapped = parseInteractivePrompt("kiro", wrappedNote)!;
    expect(labels(wrapped)).toHaveLength(5);
    expect(answerKeys(wrapped, { option_index: 1 })).toEqual([
      { keys: ["up"] }, { keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] },
    ]);
  });

  test("parses kiro-cli 3.6.2 non-shell tool approvals (fs_write)", () => {
    const screen = kiro36Approval()
      .replace("Echo KIRO_DENY_TEST requires approval", "Write File requires approval")
      .replace("shell → echo KIRO_DENY_TEST", "fs_write → /tmp/outside.txt");
    const prompt = parseInteractivePrompt("kiro", screen)!;
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe("Write File requires approval");
    expect(prompt.body).toBe("fs_write → /tmp/outside.txt");
    expect(labels(prompt)).toHaveLength(4);
  });

  test("rejects mixed 2.32/3.6.2 labels, orphan Approve-for-me notes, missing blank lines, and truncated commands", () => {
    const mixed = kiro36Approval().replace("   Deny once", "   Deny");
    expect(parseInteractivePrompt("kiro", mixed)).toBeNull();

    const orphanNote = kiro36Approval().replace(
      "   Create deny rule to block future similar actions",
      "   Create deny rule to block future similar actions\n   Approve for me lets Kiro approve routine actions, block risky ones, and ask when unsure.",
    );
    expect(parseInteractivePrompt("kiro", orphanNote)).toBeNull();

    const noBlank = kiro36Approval().replace("shell → echo KIRO_DENY_TEST\n\n ❯ Allow once", "shell → echo KIRO_DENY_TEST\n ❯ Allow once");
    expect(parseInteractivePrompt("kiro", noBlank)).toBeNull();

    const truncated = kiro36Approval().replace("shell → echo KIRO_DENY_TEST", "shell → echo aaaa... [42 more characters not shown]");
    expect(parseInteractivePrompt("kiro", truncated)).toBeNull();
    expect(registry.waits("kiro", truncated)).toBe(true);
    expect(registry.waits("kiro", kiro36Approval())).toBe(false);

    // Kiro 3.6.2 folds multiline command previews by default with `...+N lines`: no card and no fallback
    const folded = kiro36Approval().replace("shell → echo KIRO_DENY_TEST", "shell → echo safe ...+3 lines");
    expect(parseInteractivePrompt("kiro", folded)).toBeNull();
    expect(registry.waits("kiro", folded)).toBe(true);

    // Truncated or folded preview followed by a classifier reason paragraph must still be refused
    const truncatedWithReason = kiro36Approval().replace(
      "shell → echo KIRO_DENY_TEST",
      "shell → echo sample [73 more characters not shown]\n\n Action requires additional review",
    );
    expect(parseInteractivePrompt("kiro", truncatedWithReason)).toBeNull();
    expect(registry.waits("kiro", truncatedWithReason)).toBe(true);

    // Ambiguous header above a truncated command must still suppress fallback
    const ambiguousTruncated = kiro36Approval().replace(
      "shell → echo KIRO_DENY_TEST",
      "shell → echo first\n Fake requires approval\n shell → echo second [12 more characters not shown]",
    );
    expect(parseInteractivePrompt("kiro", ambiguousTruncated)).toBeNull();
    expect(registry.waits("kiro", ambiguousTruncated)).toBe(true);

    // A preview exceeding CARD_BODY_MAX (12,000 chars) would silently clip the body: refuse it too
    const oversized = kiro36Approval().replace("shell → echo KIRO_DENY_TEST", `shell → echo ${"a".repeat(12_500)}`);
    expect(parseInteractivePrompt("kiro", oversized)).toBeNull();
    expect(registry.waits("kiro", oversized)).toBe(true);
  });

  test("keeps parsing when focusing a Create-rule row or compact narrow footer changes Kiro 3.6.2's footer", () => {
    const onRule = kiro36Approval("Create allow rule to approve future similar actions")
      .replace("esc to close · ↑↓ to navigate · ↵ to select · Tab to edit", "esc to close · Enter to see more options");
    const prompt = parseInteractivePrompt("kiro", onRule)!;
    expect(prompt.kind).toBe("approval");
    expect(waitingKindOf(prompt)).toBe("permission");
    expect(labels(prompt)).toHaveLength(4);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }]);

    // Compact narrow footer (`ari()` strips `to ` and drops `·` across wrapped lines)
    const compactWrapped = kiro36Approval().replace(
      "esc to close · ↑↓ to navigate · ↵ to select · Tab to edit",
      "esc close · ↑↓ navigate\n ↵ select · Tab edit",
    );
    const compact = parseInteractivePrompt("kiro", compactWrapped)!;
    expect(compact.kind).toBe("approval");
    expect(labels(compact)).toHaveLength(4);
  });

  test("holds chat messages under any Kiro footer and leaves a menu it cannot read with a hidden command to the terminal", () => {
    // a narrow pane wraps a rule row's label: no card, but a chat message must not press Enter into the menu
    const wrappedRule = kiro36Approval("Create allow rule to approve future similar actions")
      .replace("Create allow rule to approve future similar actions", "Create allow rule to approve future\n   similar actions")
      .replace("esc to close · ↑↓ to navigate · ↵ to select · Tab to edit", "esc to close · Enter to see more options");
    expect(parseInteractivePrompt("kiro", wrappedRule)).toBeNull();
    expect(agentPickerWaits("kiro", wrappedRule)).toBe(true);

    // the same unreadable menu over a folded command: no fallback card whose Enter would approve what is hidden
    const foldedWrapped = wrappedRule.replace("shell → echo KIRO_DENY_TEST", "shell → echo safe ...+3 lines");
    expect(registry.waits("kiro", foldedWrapped)).toBe(true);
    expect(registry.waits("kiro", wrappedRule)).toBe(false);

    // two header/detail pairs: the terminal answers, not a fallback card
    const ambiguous = kiro36Approval().replace("shell → echo KIRO_DENY_TEST", "shell → echo first\n Fake requires approval\n shell → echo second");
    expect(registry.waits("kiro", ambiguous)).toBe(true);

    // an answered menu above Kiro's composer is no menu waiting
    const answered = `${kiro36Approval()}\n• Shell echo KIRO_DENY_TEST\n  ╰ KIRO_DENY_TEST\n\n• Done.\n\nkiro_default · ◔ 3%\n\n›  ask a question or describe a task ↵\n`;
    expect(agentPickerWaits("kiro", answered)).toBe(false);
    expect(registry.waits("kiro", answered.replace("shell → echo KIRO_DENY_TEST", "shell → echo safe ...+3 lines"))).toBe(false);
  });

  test("accepts valid shorter 2.32 menus, rejects clipped tails, and preserves body indentation and literal box chars", () => {
    // Valid shorter 2.32 menus (Allow / Deny / Always deny, and Allow / Deny)
    const threeRow232 = kiroApproval("Allow").replace("   Always allow\n", "");
    expect(labels(parseInteractivePrompt("kiro", threeRow232))).toEqual(["Allow", "Deny", "Always deny"]);
    const twoRow232 = threeRow232.replace("   Always deny\n", "");
    expect(labels(parseInteractivePrompt("kiro", twoRow232))).toEqual(["Allow", "Deny"]);

    // Missing "Allow" and "Always allow" in 2.32 menu (e.g. clipped top) must fail closed
    const clipped232 = kiroApproval("Deny")
      .replace("   Allow\n", "")
      .replace("   Always allow\n", "");
    expect(parseInteractivePrompt("kiro", clipped232)).toBeNull();

    // Missing "Allow once" in 3.6.2 menu must fail closed
    const clipped36 = kiro36Approval("Deny once").replace("   Allow once\n", "");
    expect(parseInteractivePrompt("kiro", clipped36)).toBeNull();

    // Preserves indentation inside heredoc / Python bodies and gives distinct prompt ids
    const indented = kiro36Approval().replace(
      " shell → echo KIRO_DENY_TEST\n",
      " shell → python3 - <<'EOF'\n if False:\n     print('guarded')\n EOF\n",
    );
    const unindented = kiro36Approval().replace(
      " shell → echo KIRO_DENY_TEST\n",
      " shell → python3 - <<'EOF'\n if False:\n print('guarded')\n EOF\n",
    );
    const indentedPrompt = parseInteractivePrompt("kiro", indented)!;
    const unindentedPrompt = parseInteractivePrompt("kiro", unindented)!;
    expect(indentedPrompt.body).toBe("shell → python3 - <<'EOF'\nif False:\n    print('guarded')\nEOF");
    expect(unindentedPrompt.body).toBe("shell → python3 - <<'EOF'\nif False:\nprint('guarded')\nEOF");
    expect(indentedPrompt.id).not.toBe(unindentedPrompt.id);

    // Preserves literal `│` and box-drawing lines inside command bodies so distinct commands keep distinct ids
    const withBar = parseInteractivePrompt("kiro", kiro36Approval().replace("echo KIRO_DENY_TEST", "cat report│"))!;
    const withoutBar = parseInteractivePrompt("kiro", kiro36Approval().replace("echo KIRO_DENY_TEST", "cat report"))!;
    expect(withBar.body).toBe("shell → cat report│");
    expect(withoutBar.body).toBe("shell → cat report");
    expect(withBar.id).not.toBe(withoutBar.id);
    const withRuleLine = parseInteractivePrompt("kiro", kiro36Approval().replace(" shell → echo KIRO_DENY_TEST\n", " shell → cat <<'EOF'\n ────────\n EOF\n"))!;
    expect(withRuleLine.body).toContain("────────");
  });
});

describe("Codex's queue of questions (request_user_input_async)", () => {
  const status = "  GPT-6-Sol xhigh · ~/lab · Context 97% left · weekly 56% left";

  test("reads an open question: its position, a wrapped title, wrapped options and the typed-answer row", () => {
    const prompt = parseInteractivePrompt("codex", `
• WAITING
• Queued follow-up inputs
  1 of 2
  정리 범위를 현재 Q255 학습 출력과 연결된 산출물로 한정할까요, 아니면
  output/test 전체 실험까지 포함할까요?
  › 1. 현재 Q255 관련 산출물만
    2. output/test 전체 실험까지 포함해서 모두 정리하고
       결과를 표로 남기기
    3. Other
  enter submit   ctrl+] skip   alt+↓ main prompt   alt+↑ next question
`);
    expect(prompt).toMatchObject({
      kind: "question", title: "Question 1 of 2", queued: "open",
      question: "정리 범위를 현재 Q255 학습 출력과 연결된 산출물로 한정할까요, 아니면 output/test 전체 실험까지 포함할까요?",
      custom_option_index: 2,
    });
    expect(labels(prompt)).toEqual(["현재 Q255 관련 산출물만", "output/test 전체 실험까지 포함해서 모두 정리하고 결과를 표로 남기기"]);
    expect(answerKeys(prompt!, { custom_text: "Q255 only, keep logs" })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { text: "Q255 only, keep logs" }, { keys: ["enter"] },
    ]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("reads an open free-form question, and a last row already typed over", () => {
    const freeForm = parseInteractivePrompt("codex", `
• Queued follow-up inputs
  Any notes?
  Type your answer
  enter submit   ctrl+] skip   alt+↓ main prompt
`);
    expect(freeForm).toMatchObject({ title: "Question", question: "Any notes?", options: [], custom_option_index: 0 });
    expect(answerKeys(freeForm!, { custom_text: "none" })).toEqual([{ text: "none" }, { keys: ["enter"] }]);

    const typed = parseInteractivePrompt("codex", `
• Queued follow-up inputs
  Which split?
    1. train
    2. test
  › 3. val spl
  enter submit   ctrl+] skip   alt+↓ main prompt
`);
    expect(labels(typed)).toEqual(["train", "test"]);
    expect(answerKeys(typed!, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("a collapsed queue shows its first question, taken from the rollout's newest unanswered ones", () => {
    const collapsed = `
• WAITING
• Queued follow-up inputs
  ? 2 questions · 8s
    alt+↑ to answer
› Ask Codex to do anything
${status}
`;
    expect(parseInteractivePrompt("codex", collapsed)).toBeNull();
    // only the card answers it: Codex keeps working, and the chat's messages still go to Codex
    expect(codexQueuedPrompt(collapsed, [{ key: "call_c:0", title: "Which dataset?", options: ["LM-O"] }, { key: "call_c:1", title: "Any notes?", options: [] }])?.queued).toBe("collapsed");
    // a message of the user's own waiting to go replaces the questions' block: nothing to open
    expect(codexQueuedPrompt(collapsed.replace("    alt+↑ to answer", "    alt+↑ to answer\n• Messages to be submitted after next tool call\n  ↳ stop, don't touch prod"), [
      { key: "call_c:0", title: "Which dataset?", options: ["LM-O"] }, { key: "call_c:1", title: "Any notes?", options: [] },
    ])).toBeNull();
    const asked = [
      // skipped in the TUI: no record says so, but only the newest two are waiting
      { key: "call_a:0", title: "Old question?", options: ["x", "y"] },
      { key: "call_b:0", title: "Which dataset?", options: ["LM-O", "YCB-V"] },
      { key: "call_b:1", title: "Any notes?", options: [] },
    ];
    const prompt = codexQueuedPrompt(collapsed, asked);
    expect(prompt).toMatchObject({ kind: "question", title: "Question 1 of 2", question: "Which dataset?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["LM-O", "YCB-V"]);
    expect(codexQueuedPrompt(collapsed.replace("? 2 questions", "? 1 question"), asked)).toMatchObject({ title: "Question", question: "Any notes?", options: [], custom_option_index: 0 });
    expect(codexQueuedPrompt(collapsed, asked, { question: "Old question?", options: ["x", "y"] })).toMatchObject({ question: "Old question?", title: "Question 1 of 2" });
    const twins = [
      { key: "call_t:0", title: "Which dataset?", options: ["COCO"] },
      ...asked,
    ];
    expect(labels(codexQueuedPrompt(collapsed, twins, { question: "Which dataset?", options: ["LM-O", "YCB-V"] }))).toEqual(["LM-O", "YCB-V"]);
    expect(labels(codexQueuedPrompt(collapsed, twins, { question: "Which dataset?", options: ["COCO"] }))).toEqual(["COCO"]);
    expect(codexQueuedPrompt(collapsed, asked.slice(2))).toBeNull();
    expect(codexQueuedPrompt(collapsed.replace("› Ask Codex to do anything", `${"output line\n".repeat(20)}› Ask Codex`), asked)).toBeNull();
  });
});

describe("Codex's collapsed question queue", () => {
  test("is read over a composer Codex rules above and below (0.177.4 on Windows, no background colour)", () => {
    const rule = "─".repeat(110);
    const collapsed = (hint: string): string => `
• Working (6s • esc to interrupt)

• Queued follow-up inputs
  ? 2 questions
    ${hint} to answer

${rule}
› Ask Codex to do anything
${rule}
  GPT-6.3-Astra low · ~\\ws · GO
  ← for agents · ? for shortcuts
`;
    for (const hint of ["shift+←", "alt+↑"]) expect(codexQuestionsCollapsed(collapsed(hint))).toBe(true);
    expect(codexQueuedPrompt(collapsed("shift+←"), [{ key: "c:0", title: "First?", options: ["Alpha"] }, { key: "c:1", title: "Second?", options: ["Red"] }]))
      .toMatchObject({ title: "Question 1 of 2", question: "First?", queued: "collapsed" });
    // a menu row under the rule still holds the input
    expect(codexQuestionsCollapsed(collapsed("shift+←").replace("› Ask Codex to do anything", "› 1. Allow once"))).toBe(false);
  });

  test("a typed note is read between the rules of its field, and half of it is not the answer", () => {
    const rule = `  ${"─".repeat(106)}`;
    const notes = (text: string): string => `
  Question 1/1 (1 unanswered)
  Plan first?

    1. Alpha (Recommended)  First.
    2. Beta                 Second.
  › 3. None of the above    Optionally, add details in notes (tab)
${rule}
  › ${text}
${rule}
  tab or esc to clear notes | enter to submit answer
`;
    expect(parseCodexNotes(notes("메모 답"), "메모 답")).not.toBeNull();
    expect(parseCodexNotes(notes("메모"), "메모 답")).toBeNull();
    expect(parseCodexNotes(notes("Add notes"), "메모 답")).toBeNull();
  });

  test("is told apart from an open question, which holds the input", () => {
    const collapsed = `
• WAITING
• Queued follow-up inputs
  ? 2 questions · 8s
    alt+↑ to answer
› Ask Codex to do anything
  GPT-6-Sol xhigh · ~/lab · Context 97% left
`;
    expect(codexQuestionsCollapsed(collapsed)).toBe(true);
    expect(codexQuestionsCollapsed(`
• Queued follow-up inputs
  Which split?
  › 1. train
    2. test
    3. Other
  enter submit   ctrl+] skip   alt+↓ main prompt
`)).toBe(false);
    expect(codexQuestionsCollapsed("› Ask Codex to do anything\n")).toBe(false);
    expect(codexQuestionsCollapsed(`
• Queued follow-up inputs
  ? 1 question
    alt+↑ to answer
› 1. Continue with the new plan
  2. Stop here
`)).toBe(false);
    // an approval under the queue holds the input: a message would answer it
    expect(codexQuestionsCollapsed(`
• Queued follow-up inputs
  ? 1 question
    alt+↑ to answer

Would you like to run the following command?

$ rm -rf junk

› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)

Press enter to confirm or esc to cancel
`)).toBe(false);
  });

  test("the card and the send path read the same count, so they never tell different stories", () => {
    const asked = [{ key: "call_c:0", title: "Which dataset?", options: ["LM-O"] }, { key: "call_c:1", title: "Any notes?", options: [] }];
    const collapsed = `
• Queued follow-up inputs
  ? 2 questions · 8s
    alt+↑ to answer
› Ask Codex to do anything
  GPT-6-Sol xhigh · ~/lab · Context 97% left
`;
    const screens = {
      collapsed,
      queuedMessage: collapsed.replace("    alt+↑ to answer", "    alt+↑ to answer\n• Messages to be submitted after next tool call\n  ↳ stop, don't touch prod"),
      somethingBelow: collapsed.replace("› Ask Codex to do anything", "  Allow network access?\n› Ask Codex to do anything"),
      noHint: collapsed.replace("    alt+↑ to answer\n", ""),
      numberedRow: collapsed.replace("› Ask Codex to do anything", "› 1. Allow once\n  2. Deny"),
      none: "› Ask Codex to do anything\n",
    };
    const shown = Object.fromEntries(Object.entries(screens).map(([name, screen]) => [name, [codexQueuedPrompt(screen, asked) !== null, codexQuestionsCollapsed(screen)]]));
    expect(shown).toEqual({ collapsed: [true, true], queuedMessage: [false, false], somethingBelow: [false, false], noHint: [false, false], numberedRow: [false, false], none: [false, false] });
  });

  test("Ultra's » main prompt still sits under the queue, while a numbered row there does not", () => {
    const asked = [{ key: "call_u:0", title: "Which dataset?", options: ["LM-O", "YCB-V"] }];
    const collapsed = `
• Queued follow-up inputs
  ? 1 question · 8s
    alt+↑ to answer
» Ask Codex to do anything
  GPT-6-Sol ultra · ~/lab · Context 97% left
`;
    for (const screen of [collapsed, collapsed.replace("alt+↑", "shift+←"), `${collapsed}  ? for shortcuts\n`]) {
      expect(codexQuestionsCollapsed(screen)).toBe(true);
      expect(codexQueuedPrompt(screen, asked)).toMatchObject({ queued: "collapsed", title: "Question", question: "Which dataset?" });
    }
    expect(codexQueuedPrompt(collapsed.replace("1 question", "2 questions"), [...asked, { key: "call_u:1", title: "Any notes?", options: [] }]))
      .toMatchObject({ title: "Question 1 of 2", question: "Which dataset?" });
    for (const screen of [
      collapsed.replace("» Ask Codex to do anything", "» 1. Allow\n  2. Deny"),
      collapsed.replace("» Ask Codex to do anything", "  Allow network access?\n» Ask Codex to do anything"),
      collapsed.replace("    alt+↑ to answer\n", ""),
      "» Ask Codex to do anything\n",
    ]) {
      expect(codexQuestionsCollapsed(screen)).toBe(false);
      expect(codexQueuedPrompt(screen, asked)).toBeNull();
    }
  });
});

describe("interactive prompt answers", () => {
  const claudeQuestion = () => parseInteractivePrompt("claude", `
☐ Dataset

Which evaluation dataset should we use?

❯ 1. LM-O
  2. YCB-V
  3. T-LESS
  4. Type something.
────────────────────────────
  5. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`)!;

  test("selects the first and third options relative to the native cursor", () => {
    expect(answerKeys(claudeQuestion(), { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(claudeQuestion(), { option_index: 2 })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] },
    ]);
  });

  test("enters custom text through the provider's direct-input row", () => {
    expect(answerKeys(claudeQuestion(), { custom_text: "Use the internal benchmark" })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["down"] },
      { text: "Use the internal benchmark" },
      { keys: ["enter"] },
    ]);

    const codex = parseInteractivePrompt("codex", `
Which backend?

› 1. CUDA
  2. CPU
  3. None of the above  Add details in notes (tab).

tab to add notes | enter to submit answer | esc to interrupt
`)!;
    expect(answerKeys(codex, { custom_text: "ROCm" })).toEqual([
      { keys: ["down"] }, { keys: ["down"] }, { keys: ["tab"] },
      { text: "ROCm" }, { keys: ["enter"] },
    ]);
  });

  test("rejects invalid answer shapes", () => {
    expect(() => answerKeys(claudeQuestion(), { option_index: 0, custom_text: "also" })).toThrow("Exactly one answer");
    expect(() => answerKeys(claudeQuestion(), { option_indices: [0] })).toThrow("requires one or more selections");
    expect(() => answerKeys(claudeQuestion(), { option_index: 99 })).toThrow("valid option index");
    expect(() => answerKeys(claudeQuestion(), { custom_text: 42 } as never)).toThrow("must be a string");
    expect(() => answerKeys(claudeQuestion(), { option_indices: null } as never)).toThrow("must be an array");
  });
});

describe("Claude's plan in a narrow pane", () => {
  // Claude Code 2.1.316's plan dialog with a made-up plan, wrapped as Claude wraps it: a 58-column pane
  // (two side by side) breaks the footer inside the plan's path or before it, a 44-column phone pane
  // spreads it over three lines
  const split = (footer: string) => `  ────────────────────────────────────────────────────────
   Ready to code?

   Here is Claude's plan:
  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
   Plan: add a heading to the README

   1. Add a heading line at the top of README.md.
  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌


  ────────────────────────────────────────────────────────
   Claude has written up a plan and is ready to execute.
   Would you like to proceed?

   ❯ 1. Yes, and use auto mode
     2. Yes, manually approve edits
     3. Tell Claude what to change
        shift+tab to approve with this feedback

${footer}
`;
  const phone = `  ──────────────────────────────────────────
   Ready to code?

   Here is Claude's plan:
  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
   Plan: add a heading to the README

   1. Add a heading line at the top of
   README.md.
  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌


  ──────────────────────────────────────────
   Claude has written up a plan and is
   ready to execute. Would you like to
   proceed?

   ❯ 1. Yes, and use auto mode
     2. Yes, manually approve edits
     3. Tell Claude what to change
        shift+tab to approve with this
        feedback

   ctrl+g to edit in VS Code ·
   ~/.claude/plans/plan-add-a-heading-to-th
   e-readme-mellow-pike.md
`;
  const screens = [
    ["wrapped inside the path", split("   ctrl+g to edit in VS Code · ~/.claude/plans/plan-add-a\n   -heading-to-the-readme-mellow-pike.md")],
    ["wrapped before the path", split("   ctrl+g to edit in VS Code ·\n   ~/.claude/plans/plan-readme-heading-mellow-pike.md")],
    ["over three lines", phone],
    ["on one line", split("   ctrl+g to edit in VS Code · ~/.claude/plans/plan-a.md")],
    ["wrapped inside the extension", split("   ctrl+g to edit in VS Code · ~/.claude/plans/aaaaaaaaa.m\n   d")],
    ["over four lines", phone.replace("   e-readme-mellow-pike.md", "   e-readme-and-the-changelog-in-one-go-m\n   ellow-pike.md")],
    ["over seven lines", phone.replace("   e-readme-mellow-pike.md", "   e-readme-and-the-changelog-in-one-go-m\n   ellow-pike-and-a-much-longer-name-tha\n   n-anyone-would-ever-give-a-plan-file-o\n   n-their-own-disk-or-anywhere-else-at-a\n   ll.md")],
    ["with a space in its wrapped folder", split("   ctrl+g to edit in VS Code · ~/Library/Application\n   Support/Claude Code/plans/plan-a.md")],
    ["wrapped inside the editor's name", split("   ctrl+g to edit in VS\n   Code · ~/.claude/plans/\n   example.md")],
    ["with a · in its folder", phone.replace("   ~/.claude/plans/plan-add-a-heading-to-th\n   e-readme-mellow-pike.md", "   ~/claude·work/plans/plan-add-a-heading-t\n   o-the-readme-mellow-pike.md")],
  ];

  test.each(screens)("reads a plan only until output follows its footer %s", (_footer, screen) => {
    const prompt = parseInteractivePrompt("claude", screen);
    expect(prompt).toMatchObject({
      kind: "plan", title: "Ready to code?", custom_option_index: 2,
      options: [{ label: "Yes, and use auto mode" }, { label: "Yes, manually approve edits" }, { label: "Tell Claude what to change" }],
    });
    expect(prompt?.body).toContain("Add a heading line");
    // After the response, the still-visible choices no longer accept input (#2737).
    expect(parseInteractivePrompt("claude", `${screen}\n⏺ User approved Claude's plan\n`)).toBeNull();
    expect(parseInteractivePrompt("claude", `${screen}\n⏺ Updated README.md\n`)).toBeNull();
    expect(parseInteractivePrompt("claude", `${screen}\nREADME.md\n`)).toBeNull();
  });

  test("reads no plan once output runs on from its wrapped footer's last row", () => {
    expect(parseInteractivePrompt("claude", split("   ctrl+g to edit in VS Code ·\n   ~/.claude/plans/\n   old-plan.m\n   dREADME.md"))).toBeNull();
  });
});

describe("Claude's question in a narrow pane", () => {
  // live-captured from Claude Code 2.1.283 in a 44-column herdr pane: the hint wraps
  const narrow = `────────────────────────────────────────────
 ☐ 재현 테스트

│ 재현용 테스트 질문입니다. 지금 이 질문
│ 화면을 백그라운드에서 캡처하고 있으니,
│ 15초쯤 기다렸다가 아무거나 골라 주세요.
│ 기다리는 동안 채팅 모드에 이 질문 카드가
│ 뜨는지도 봐 주시면 좋습니다.

❯ 1. 채팅에 카드가 안 떠요
     채팅 모드에 이 질문이 보이지 않음
  2. 채팅에 카드가 떠요
     채팅 모드에 이 질문이 카드로 보임
  3. Type something.
────────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to
cancel
`;

  test("reads the question though its hint wrapped, and knows it is still open", () => {
    const prompt = parseInteractivePrompt("claude", narrow);
    expect(prompt).toMatchObject({
      kind: "question",
      title: "재현 테스트",
      options: [{ label: "채팅에 카드가 안 떠요" }, { label: "채팅에 카드가 떠요" }],
      custom_option_index: 2,
    });
    expect(prompt?.question).toStartWith("재현용 테스트 질문입니다.");
    for (const end of ["\n· Esc to cancel", " · Esc\n  to cancel"]) {
      const screen = narrow.replace(" · Esc to\ncancel", end);
      expect(parseInteractivePrompt("claude", screen)?.options).toEqual(prompt!.options);
    }
    expect(parseInteractivePrompt("claude", narrow + "\n● Done.\n\n> ")).toBeNull();
  });
});

describe("a question under a numbered message sent earlier", () => {
  // live-captured from Claude Code in a 120-column herdr pane (shortened): the message sent before,
  // "1. …", stays on screen after the prompt mark, above the panel and the session's titled rule
  const claude = `
❯ 1. 로그인해서 커넥트 눌럿어

⏺ Tailscale 로그인은 완료됐습니다.

  Ran 1 shell command
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ☐ Buzz 공개

│ Buzz를 Tailscale 없이 인터넷에서 쓰도록 공개할까요?

❯ 1. 공개 진행 (추천)
     Cloudflare Tunnel로 buzz.kilpenguin.com을 엽니다. 인바운드 포트는 열지 않습니다. relay는 닫힌 모드(멤버 키 서명만
     허용)이고 relay와 /pair만 노출합니다.
  2. Tailscale 유지
     지금 구성 그대로 갑니다(이미 동작 중).
  3. Type something.
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
─────────────────────────────────────────────────────────────────────────────────────────────── Buzz 슬랙 대체 AI 조사 ─
`;

  test("reads Claude's question, not the sent message, as the menu, with a description wrapped over two lines", () => {
    const prompt = parseInteractivePrompt("claude", claude);
    expect(prompt).toMatchObject({ kind: "question", title: "Buzz 공개", question: "Buzz를 Tailscale 없이 인터넷에서 쓰도록 공개할까요?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["공개 진행 (추천)", "Tailscale 유지"]);
    expect(prompt?.options.map((option) => option.description)).toEqual([
      "Cloudflare Tunnel로 buzz.kilpenguin.com을 엽니다. 인바운드 포트는 열지 않습니다. relay는 닫힌 모드(멤버 키 서명만 허용)이고 relay와 /pair만 노출합니다.",
      "지금 구성 그대로 갑니다(이미 동작 중).",
    ]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("does not start the menu at a numbered line in the first option's description", () => {
    const prompt = parseInteractivePrompt("claude", `
 ☐ Setup

How should we set up?

  1. Script
     Runs these steps:
     1. Install deps
❯ 2. Manual
     Follow the guide.
  3. Type something.
────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`);
    expect(prompt).toMatchObject({ kind: "question", question: "How should we set up?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["Script", "Manual"]);
    expect(answerKeys(prompt!, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("does not take the menu's column from a numbered line under its last option", () => {
    const prompt = parseInteractivePrompt("codex", `
› 1. 먼저 이것부터 해줘

✨ Update available! 0.146.0 -> 0.146.1

› 1. Update now
  2. Skip
  3. Skip until next version
     1. Asks again at the next release.

Press enter to continue
`);
    expect(prompt).toMatchObject({ kind: "menu", question: "Choose how to continue" });
    expect(labels(prompt)).toEqual(["Update now", "Skip", "Skip until next version"]);
  });

  test("reads Codex's open question without the queue header under a sent message", () => {
    const prompt = parseInteractivePrompt("codex", `
› 1. 먼저 이것부터 해줘

• 알겠습니다.

Which accelerator?

› 1. CUDA
  2. CPU
  3. Other

enter submit   ctrl + ] skip
option 1/3   shift + → main prompt
`);
    expect(prompt).toMatchObject({ kind: "question", question: "Which accelerator?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["CUDA", "CPU"]);
  });

  test("reads Codex's question under its own sent message", () => {
    const prompt = parseInteractivePrompt("codex", `
› 1. 먼저 이것부터 해줘

• 알겠습니다.

Which backend?

› 1. CUDA
  2. CPU
  3. None of the above  Add details in notes (tab).

tab to add notes | enter to submit answer | esc to interrupt
`);
    expect(prompt).toMatchObject({ kind: "question", question: "Which backend?", custom_option_index: 2 });
    expect(labels(prompt)).toEqual(["CUDA", "CPU"]);
  });
});

describe("Claude's question with option previews", () => {
  // live-captured from Claude Code 2.1.288 in a 120-column herdr pane: the selected option's
  // preview is boxed to the right of the options, and the form has no "Type something" row
  const withPreview = `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
←  ☐ Layout  ☐ Features  ✔ Submit  →

Which layout?

❯ 1. Grid                         ┌──────────────────────────────────────────┐
  2. List                         │ ┌──┐ ┌──┐                                │
                                  │ │  │ │  │                                │
                                  │ └──┘ └──┘                                │
                                  │ ┌──┐ ┌──┐                                │
                                  └──────────────────────────────────────────┘

                                  Notes: press n to add notes

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Chat about this

Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel
`;

  test("reads the options without the preview box and offers no typed answer", () => {
    const prompt = parseInteractivePrompt("claude", withPreview);
    // Screens with the same preview box in all the narrow pane columns from #485.
    for (let column = 24; column <= 45; column++) {
      const shifted = withPreview.replace(/^(.{0,10}) {24,}(?=[┌│└])/gm, (_, label: string) => label.trimEnd().padEnd(column));
      expect(parseInteractivePrompt("claude", shifted)?.options, String(column)).toEqual(prompt!.options);
    }
    expect(prompt).toMatchObject({
      kind: "question", title: "Layout · 1 of 2", question: "Which layout?",
      options: [{ label: "Grid", description: null }, { label: "List", description: null }],
      multi_select: false, custom_option_index: null,
    });
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(() => answerKeys(prompt!, { custom_text: "x" })).toThrow();
  });

  test("cuts the box off at its own column only: a bar inside an option's text stays", () => {
    // padded by display width, so the box keeps its terminal column: a wide character takes two
    const relabel = (screen: string, from: string, to: string) => { expect(screen).toContain(from); return screen.replace(from, to + " ".repeat(Bun.stringWidth(from) - Bun.stringWidth(to))); };
    const screen = relabel(relabel(withPreview, "❯ 1. Grid                         ", "❯ 1. Grid  │ compact"), "  2. List                         ", "  2. List  │ spacious");
    const labelsOf = (prompt: InteractivePrompt | null) => prompt?.kind === "question" ? prompt.options.map((option) => `${option.label}${option.description === null ? "" : ` / ${option.description}`}`) : prompt;
    expect(labelsOf(parseInteractivePrompt("claude", screen))).toEqual(["Grid  │ compact", "List  │ spacious"]);
    // an option in wide characters: its box edge stands at the same column, at a smaller string index
    const wide = relabel(relabel(withPreview, "❯ 1. Grid                         ", "❯ 1. 격자 보기"), "  2. List                         ", "  2. 目录列表  │ 宽");
    expect(labelsOf(parseInteractivePrompt("claude", wide))).toEqual(["격자 보기", "目录列表  │ 宽"]);
    // a joined emoji is one grapheme two columns wide, not the sum of its code points
    const emoji = relabel(withPreview, "❯ 1. Grid                         ", "❯ 1. 👩‍💻 Code");
    expect(labelsOf(parseInteractivePrompt("claude", emoji))).toEqual(["👩‍💻 Code", "List"]);
  });

  test("does not take an answered form above later output for an open one", () => {
    expect(parseInteractivePrompt("claude", withPreview + "\n● Done.\n\n> ")).toBeNull();
  });

  // live-captured from Claude Code 2.1.290 in a 120-column herdr pane, asked with a long description
  // for every option: the form draws none, so nothing under an option is joined into one
  const described = (cursorOn: 0 | 1) => cursorOn === 0 ? `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ☐ Layout

Which layout should the report use?

❯ 1. Single Column                ┌──────────────────────────────────────────┐
  2. Two Column                   │ ┌──────────────────┐                     │
  3. Dashboard Grid               │ │     HEADER       │                     │
                                  │ ├──────────────────┤                     │
                                  │ │   Content here   │                     │
                                  │ │   More content   │                     │
                                  │ └──────────────────┘                     │
                                  └──────────────────────────────────────────┘

                                  Notes: press n to add notes

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Chat about this

Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel
` : `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ☐ Layout

Which layout should the report use?

  1. Single Column                ┌──────────────────────────────────────────┐
❯ 2. Two Column                   │ ┌─────┬──────────┐                       │
  3. Dashboard Grid               │ │ KEY │ CONTENT  │                       │
                                  │ │ INF │ CONTENT  │                       │
                                  │ │ O   │ CONTENT  │                       │
                                  │ │     │ CONTENT  │                       │
                                  │ └─────┴──────────┘                       │
                                  └──────────────────────────────────────────┘

                                  Notes: press n to add notes

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Chat about this

Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel
`;

  test("draws no option descriptions though the question gave them, and keeps its id as the cursor moves", () => {
    const first = parseInteractivePrompt("claude", described(0));
    const second = parseInteractivePrompt("claude", described(1));
    expect(labels(first)).toEqual(["Single Column", "Two Column", "Dashboard Grid"]);
    expect(first?.options.map((option) => option.description)).toEqual([null, null, null]);
    expect(second?.id).toBe(first!.id);
  });
});

describe("Claude's question over its task list", () => {
  // live-captured shape from Claude Code 2.1.289: the task list stays under the open panel,
  // after a rule that carries the session's name
  const question = `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
←  ☐ 방향 검토  ☐ 문구  ✔ Submit  →

검토용 목업 페이지를 만들까요?

❯ 1. 만들지 않음 (Recommended)
     조건과 문구만 바뀌어 테스트로 확인 가능.
  2. 만듦
     목업으로 먼저 보고 확정한 뒤 구현.
  3. Type something.
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  4. Chat about this

Enter to select · Tab/Arrow keys to navigate · Esc to cancel
`;
  const tasks = (rows: string) => `──────────────────────────────────────────────────────────────────────────────────────────────── 세션 이름 ─

${rows}
`;

  test("reads the question under the session's rule, with or without the task list", () => {
    for (const rows of [
      "",
      "  3 tasks (0 done, 3 open)\n  ◻ 준비\n  ◻ 구현\n  ◻ 검증",
      "  5 tasks (1 done, 1 in progress, 3 open)\n  ◼ 구현\n    Running tests…\n  ✔ 준비\n  ◻ 검증\n   … +2 pending",
    ]) {
      expect(parseInteractivePrompt("claude", question + tasks(rows))).toMatchObject({
        kind: "question", title: "방향 검토 · 1 of 2", question: "검토용 목업 페이지를 만들까요?",
        options: [{ label: "만들지 않음 (Recommended)" }, { label: "만듦" }], custom_option_index: 2,
      });
    }
  });

  test("does not take an answered form above later output and the task list for an open one", () => {
    const later = question + "\n⏺ 만들지 않음으로 진행합니다.\n\n────────\n❯ \n────────\n  ⏵⏵ bypass permissions on\n" + tasks("  3 tasks (0 done, 3 open)\n  ◻ 준비");
    expect(parseInteractivePrompt("claude", later)).toBeNull();
  });

  test("keeps output that ends in … after the list: only an in-progress task's activity is the list's", () => {
    const after = question + tasks("  3 tasks (0 done, 3 open)\n  ◻ 준비") + "⏺ Done…\n";
    expect(parseInteractivePrompt("claude", after)).toBeNull();
  });

  test("does not take an answered form for an open one when the agent's own lines follow the task header", () => {
    const after = question + "\n  3 tasks (0 done, 3 open)\n● Continuing with the first option…\n❯ Explain the remaining work…\n";
    expect(parseInteractivePrompt("claude", after)).toBeNull();
  });

  test("does not take an answered form for an open one when output sits between the panel and the task list", () => {
    const after = question + "\n⏺ 만들지 않음으로 진행합니다.\n" + tasks("  3 tasks (0 done, 3 open)\n  ◻ 준비");
    expect(parseInteractivePrompt("claude", after)).toBeNull();
  });

  test("does not take a rule of another program under the panel for Claude's own", () => {
    expect(parseInteractivePrompt("claude", question + "\n⏺ Done.\n──── user@host:~/project ─\n")).toBeNull();
  });
});

describe("Claude's review of several answers in a named session", () => {
  // live-captured from Claude Code 2.1.299 (CLAUDE_CODE_NO_FLICKER=1, `--name`, 120x40): the review
  // has no key hint of its own, its last row is Cancel, and the session's rule follows it
  const rule = `${"─".repeat(107)} session-name ─`;
  const review = `❯ ASKREPRO 7

${"─".repeat(120)}
←  ☒ Route  ☒ Author  ☒ Notes  ✔ Submit  →

Review your answers

 ● Which way should the PR go?
   → my own words typed in the chat my own words t
 ● Who should author the commits?
   → Repo owner
 ● What should the release notes say?
   → my own words typed in the chat my own words typed in the chat my own w

Ready to submit your answers?

❯ 1. Submit answers
  2. Cancel
`;
  const withRule = (rows = "") => `${review}${rule}\n${rows ? `\n${rows}\n` : ""}`;
  // a review taller than the pane, same capture: the tabs and the heading are cut off at the top
  const tall = `
 │ ● The PC splits traffic between the main server and the reserve almost evenly, because both servers sit in the same
 │   city and answer equally fast. Which way should we go?
   → my own words typed in the chat my own words typed in the chat my own words typed in the chat my own words typed in
   the chat my own words typed in the chat
 │ ● After every subscription update the client restarts the tunnel. How often should the subscription be updated?
   → Once a day
 │ ● The client has no leak protection. What should we do?
   → my own words typed in the chat my own words typed in the chat my own words typed in the chat my own words typed in
   my own words typed in the chat my o

Ready to submit your answers?

❯ 1. Submit answers
  2. Cancel
${rule}
`;

  test("reads the review under the session's rule, with or without the task list", () => {
    for (const rows of ["", "  3 tasks (0 done, 1 in progress, 2 open)\n  ◼ 구현\n    Running tests…\n  ◻ 검증\n  ◻ 정리"]) {
      const card = parseInteractivePrompt("claude", withRule(rows));
      expect(card).toMatchObject({ kind: "menu", title: "Review your answers", question: "Ready to submit your answers?", custom_option_index: null });
      expect(labels(card)).toEqual(["Submit answers", "Cancel"]);
      expect(card?.answers?.map((item) => item.question)).toEqual([
        "Which way should the PR go?", "Who should author the commits?", "What should the release notes say?",
      ]);
      expect(card?.answers?.[1]).toEqual({ question: "Who should author the commits?", answer: "Repo owner" });
      expect(answerKeys(card!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    }
  });

  test("reads a question the pane wrapped as one line, not as the terminal broke it", () => {
    const card = parseInteractivePrompt("claude", `
←  ☒ Names  ☒ Replay  ✔ Submit  →

Review your answers

 ● What should the two top-level rows be called?
   → Fictional repo names (Recommended)
 ● The demo's terminal replay (git log, bun test, the pretend shell) lives in the 'release' shell workspace. What
 happens to it?
   → Second tab in a repo (Recommended)

Ready to submit your answers?

❯ 1. Submit answers
  2. Cancel
`);
    expect(card?.answers).toEqual([
      { question: "What should the two top-level rows be called?", answer: "Fictional repo names (Recommended)" },
      { question: "The demo's terminal replay (git log, bun test, the pretend shell) lives in the 'release' shell workspace. What happens to it?", answer: "Second tab in a repo (Recommended)" },
    ]);
    expect(card?.body).toBeNull();
  });

  test("keeps Claude's own warning out of the answers, and marks what the top cut off", () => {
    // Claude Code 2.1.302 draws the warning at the panel's edge, the answers indented
    const card = parseInteractivePrompt("claude", `
←  ☐ Names  ☒ Replay  ✔ Submit  →

Review your answers

⚠ You have not answered all questions

 ● The demo's terminal replay lives in the 'release' shell workspace. What happens to it?
   → Second tab in a repo

Ready to submit your answers?

❯ 1. Submit answers
  2. Cancel
`);
    expect(card?.answers).toEqual([{ question: "The demo's terminal replay lives in the 'release' shell workspace. What happens to it?", answer: "Second tab in a repo" }]);
    expect(card?.body).toBe("⚠ You have not answered all questions");

    const cut = parseInteractivePrompt("claude", tall.replace(/^[\s\S]*?(?=   the chat my own words typed in the chat\n)/, "\n"));
    expect(cut?.answers?.[0]).toEqual({ question: null, answer: "…the chat my own words typed in the chat" });
    expect(cut?.answers?.[1]?.answer).toBe("Once a day");
  });

  test("reads a review cut off at the top of the pane, its tabs and heading out of view", () => {
    const card = parseInteractivePrompt("claude", tall);
    expect(card).toMatchObject({ kind: "menu", title: "Review your answers", question: "Ready to submit your answers?" });
    expect(labels(card)).toEqual(["Submit answers", "Cancel"]);
    expect(card?.answers).toEqual([
      {
        question: "The PC splits traffic between the main server and the reserve almost evenly, because both servers sit in the same city and answer equally fast. Which way should we go?",
        answer: "my own words typed in the chat ".repeat(5).trim(),
      },
      { question: "After every subscription update the client restarts the tunnel. How often should the subscription be updated?", answer: "Once a day" },
      { question: "The client has no leak protection. What should we do?", answer: `${"my own words typed in the chat ".repeat(3)}my own words typed in my own words typed in the chat my o` },
    ]);
  });

  test("does not take an answered review above later output and the session's rule for an open one", () => {
    expect(parseInteractivePrompt("claude", `${review}\n⏺ Done.\n\n${rule}\n`)).toBeNull();
    expect(parseInteractivePrompt("claude", `${review}\n⏺ Done.\n──── user@host:~/project ─\n`)).toBeNull();
  });

  test("takes no screen without the review's own tabs, answers and rows for one", () => {
    expect(parseInteractivePrompt("claude", `Notes for the release\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n${rule}\n`)).toBeNull();
    expect(parseInteractivePrompt("claude", tall.replace("1. Submit answers", "1. Ship it"))).toBeNull();
    expect(parseInteractivePrompt("claude", `←  ☒ Route  ✔ Submit  →\n ● Which way?\n   → Fork\n${"─".repeat(120)}\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n`)).toBeNull();
  });
});

describe("Claude's held message", () => {
  // Claude Code 2.1.294, live: a pasted message with a zero-width space, after its Enter
  const rule = "─".repeat(80);
  const held = (box: string, footer = "  [Haiku 4.5] │ project\n  ⏸ manual mode on") => `
 ▐▛███▜▌   Claude Code v2.1.294
${" ".repeat(40)}Removed 1 invisible character · review and press Enter to send
${rule}
${box}
${rule}
${footer}
`;

  test("shows the message Claude holds, with Send and Discard", () => {
    const prompt = parseInteractivePrompt("claude", held("❯ helloworld test"))!;
    expect(prompt).not.toBeNull();
    expect(prompt.title).toBe("Claude Code removed 1 invisible character");
    expect(prompt.body).toBe("helloworld test");
    expect(prompt.options.map((option) => option.label)).toEqual(["Send", "Discard"]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["ctrl+c"] }]);
  });

  test("keeps a held message of several lines whole, and counts the characters", () => {
    const screen = held("❯ first line\n  second line").replace("Removed 1 invisible character", "Removed 3 invisible characters");
    const prompt = parseInteractivePrompt("claude", screen)!;
    expect(prompt.title).toBe("Claude Code removed 3 invisible characters");
    expect(prompt.body).toBe("first line\nsecond line");
  });

  test("keeps a held message whole when the draft contains an inner horizontal divider", () => {
    const screen = held("❯ next message\n────────\nother");
    const prompt = parseInteractivePrompt("claude", screen);
    expect(prompt).not.toBeNull();
    expect(prompt!.body).toBe("next message\n────────\nother");
    // an indented inner divider inside the draft is also part of the draft, not the box top
    const indented = held("❯ next message\n  ────────\n  other");
    expect(parseInteractivePrompt("claude", indented)?.body).toBe("next message\n────────\nother");
    // a bash-mode box under an older held prompt still does not reach past its own full-width rule
    const bashAfterOld = `${held("❯ old held")}\n● reply\n${rule}\n! ls\n${rule}\n  [Haiku 4.5] │ project\n`;
    expect(parseInteractivePrompt("claude", bashAfterOld)).toBeNull();
    // wide CJK characters in a labeled top rule measure by terminal cells, not UTF-16 length
    const wideTop = "── 中文 " + "─".repeat(12);
    const wideBottom = "─".repeat(20);
    const wideHeld = [
      "Removed 1 invisible character · review and press Enter to send",
      wideTop,
      "❯ next message",
      "────────",
      "other",
      wideBottom,
      "  [Haiku 4.5] │ project",
    ].join("\n");
    expect(parseInteractivePrompt("claude", wideHeld)?.body).toBe("next message\n────────\nother");
    const wideEmpty = [wideTop, "❯ ", wideBottom, "  [Haiku 4.5] │ project"].join("\n");
    expect(claudeInputDraft(wideEmpty, null)).toBe(false);
    expect(claudeInputEmpty(wideEmpty, null)).toBe(true);
    expect(claudeBoxRows(wideEmpty)).toBe(4);
  });

  test("matches wrapped Send anyway drafts and folded multiline paste placeholders", () => {
    const narrow = "─".repeat(20);
    const box = (...rows: string[]) => [narrow, ...rows, narrow, "  ? for shortcuts"].join("\n");
    expect(claudeSendAnywayMatches(box("! echo 1234567890", "  chat"), "! echo 1234567890", " chat")).toBe(true);
    expect(claudeSendAnywayMatches(box("! echo 1234567890abc", "  def"), "! echo 1234567890", "abcdef")).toBe(true);
    expect(claudeSendAnywayMatches(box("! echo foo", "  bar"), "! echo foo", " bar")).toBe(false);
    expect(claudeSendAnywayMatches(box("! echo foo bar "), "! echo foo", " bar")).toBe(false);
    expect(claudeSendAnywayMatches(box("! something else"), "! echo foo", " bar")).toBe(false);

    const wide = "─".repeat(80);
    const wideBox = (...rows: string[]) => [wide, ...rows, wide, "  ? for shortcuts"].join("\n");
    expect(claudeFoldedPasteMatches(wideBox("❯ [Pasted text #1 +2 lines]"), "a\nb\nc")).toBe(true);
    expect(claudeFoldedPasteMatches(wideBox("❯ [Pasted te", "  xt #1 +2 lines]"), "a\nb\nc")).toBe(true);
    expect(claudeFoldedPasteMatches(wideBox("❯ [...Truncated text #1 +2 lines...]"), "a\nb\nc")).toBe(true);
    expect(claudeFoldedPasteMatches(wideBox("❯ [Pasted text #1]"), "x".repeat(800))).toBe(true);
    expect(claudeFoldedPasteMatches(wideBox("❯ [Pasted text #1 +5 lines]"), "a\nb\nc")).toBe(false);
    expect(claudeFoldedPasteMatches(wideBox("❯ [Pasted text #2 +2 lines]"), "FOLLOWUP")).toBe(false);
    expect(claudeFoldedPasteMatches(wideBox("❯ [Pasted text #1]"), "FOLLOWUP")).toBe(false);
    expect(claudeFoldedPasteMatches(wideBox("❯ [Image #1]"), "a\nb\nc")).toBe(false);
    expect(claudeFoldedPasteMatches(wideBox("❯ look [Pasted text #1 +2 lines]"), "a\nb\nc")).toBe(false);
  });

  test("knows a held message without the hint, by what the chat just sent", () => {
    // a turn's status line took the hint's row: only the box says it, and only to the one who sent it
    const screen = held("\u276f timingtest").replace(/.*Removed 1 invisible character.*\n/, "  \u273b Cooked for 1s \u00b7 done 5:23 PM\n");
    expect(parseInteractivePrompt("claude", screen)).toBeNull();
    const prompt = parseInteractivePrompt("claude", screen, null, true, [], "timing\u200btest")!;
    expect(prompt.title).toBe("Claude Code removed 1 invisible character");
    expect(prompt.body).toBe("timingtest");
    expect(parseInteractivePrompt("claude", screen, null, true, [], "timing\u200btests")).toBeNull();
    expect(parseInteractivePrompt("claude", screen, null, true, [], "timingtest")).toBeNull();
  });

  test("counts only invisible characters as removed, a wrapped box aside", () => {
    expect(removedInvisible("a\u200bb\u2060c\ufeff", "abc")).toBe(3);
    expect(removedInvisible("long message here", "long mess\nage here")).toBe(0);
    expect(removedInvisible("abc", "abd")).toBe(0);
    expect(removedInvisible("ab\u200bc", "ab")).toBe(0);
    expect(removedInvisible("\ud55c\u3164\uae00", "\ud55c\uae00")).toBe(1);
  });

  test("offers no Discard while Claude works: its Ctrl+C would interrupt the turn", () => {
    // Claude Code 2.1.294, live: Ctrl+C under a running turn answers "Interrupted" and leaves the box as it was
    const prompt = parseInteractivePrompt("claude", held("❯ helloworld test"), null, true, [], null, true)!;
    expect(prompt.body).toBe("helloworld test");
    expect(prompt.options.map((option) => option.label)).toEqual(["Send"]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(() => answerKeys(prompt, { option_index: 1 })).toThrow();
  });

  test("is gone once the input is empty, and never reads the hint off a quoted screen", () => {
    // sent or discarded: the hint stays over an empty input
    expect(parseInteractivePrompt("claude", held("❯"))).toBeNull();
    expect(parseInteractivePrompt("claude", held("❯ hi", `  footer\n${rule}\n❯ another box`))).toBeNull();
    expect(parseInteractivePrompt("claude", "Removed 1 invisible character · review and press Enter to send\nsome output\n")).toBeNull();
  });
});

describe("Claude's unnumbered menus", () => {
  // Claude Code 2.1.285 on a folder it has not seen, as herdr's pane read shows it (live)
  const trust = (selected: 0 | 1 = 0, after = "") => `
❯ claude --model claude-haiku-4-5-20251001

────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 /home/user/projects/new-app

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source
 project, or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ${selected === 0 ? "❯" : " "} No, exit
 ${selected === 1 ? "❯" : " "} Yes, I trust this folder

 Enter to confirm · Esc to cancel
${after}`;

  test("reads the folder-trust check as a menu with its question and both rows", () => {
    const prompt = parseInteractivePrompt("claude", trust())!;
    expect(prompt).not.toBeNull();
    expect(prompt.kind).toBe("menu");
    expect(prompt.title).toBe("Accessing workspace");
    expect(prompt.question).toBe("Is this a project you created or one you trust?");
    expect(labels(prompt)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(prompt.body).toContain("Claude Code'll be able to read, edit, and execute files here.");
  });

  test("answers from the native cursor, and keeps its id when only the cursor moves", () => {
    const prompt = parseInteractivePrompt("claude", trust())!;
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    const moved = parseInteractivePrompt("claude", trust(1))!;
    expect(moved.id).toBe(prompt.id);
    expect(answerKeys(moved, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
    expect(() => answerKeys(prompt, { custom_text: "maybe" })).toThrow();
  });

  test("is gone once the menu is answered and Claude draws under it", () => {
    expect(parseInteractivePrompt("claude", trust(1, " ▐▛███▛█   Claude Code v2.1.285\n❯ Try \"fix typecheck errors\"\n"))).toBeNull();
  });

  test("keeps a label a narrow pane wrapped as one row", () => {
    // 24 columns: the panel's sentences and the second row both reach the edge and wrap
    const narrow = (selected: 0 | 1) => `
 Accessing workspace:

 Quick safety check: Is
 this a project you
 created or one you
 trust?

 ${selected === 0 ? "❯" : " "} No, exit
 ${selected === 1 ? "❯" : " "} Yes, I trust this
   folder

 Enter to confirm · Esc
 to cancel
`;
    const prompt = parseInteractivePrompt("claude", narrow(0))!;
    expect(labels(prompt)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(labels(parseInteractivePrompt("claude", narrow(1)))).toEqual(["No, exit", "Yes, I trust this folder"]);
  });

  test("never takes the next row for a wrapped label when a row is the widest line", () => {
    // nothing else on screen reaches as far as the first row, so it says nothing of the pane's
    // width: the line under it may be its tail or the next row, and a guess answers the wrong row
    const two = (selected: 0 | 1) => `
 Trust?

 ${selected === 0 ? "❯" : " "} Yes, trust this folder and continue
 ${selected === 1 ? "❯" : " "} No, exit

 Enter to confirm · Esc to cancel
`;
    expect(parseInteractivePrompt("claude", two(0))).toBeNull();
    expect(labels(parseInteractivePrompt("claude", two(1)))).toEqual(["Yes, trust this folder and continue", "No, exit"]);
    // merged, this would show two options and answer the second with one Down, the real `Yes`
    const three = `
 Trust?

 ❯ No, exit and keep this folder untrusted
   Yes
   Yes, and allow hooks too

 Enter to confirm · Esc to cancel
`;
    expect(parseInteractivePrompt("claude", three)).toBeNull();
    const panel = ` Trust? The first row is not the widest line here, so this one tells the width.\n${three.slice(" Trust?\n".length + 1)}`;
    const prompt = parseInteractivePrompt("claude", panel);
    expect(labels(prompt)).toEqual(["No, exit and keep this folder untrusted", "Yes", "Yes, and allow hooks too"]);
    expect(answerKeys(prompt!, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("leaves numbered rows and a menu without one selected row to the other readers", () => {
    expect(parseInteractivePrompt("claude", "Pick one\n\n❯ 1. First\n  2. Second\n\nEnter to confirm · Esc to cancel\n")).toBeNull();
    expect(parseInteractivePrompt("claude", "Pick one\n\n  First\n  Second\n\nEnter to confirm · Esc to cancel\n")).toBeNull();
  });
});

describe("OmO's ask_user_question form", () => {
  // omo 5.1.7 in a 120-column herdr pane, as herdr reads it: the overlay between two rules, then
  // omo's footer. herdr labels the pane `pi` while omo waits on it.
  const rule = "─".repeat(120);
  const footer = `${rule}\n/private/tmp/omo-ask${" ".repeat(74)}[----------] 42K/1M (4.2%)\n${" ".repeat(86)}claude-opus-5-5 · high · OmO 5.1.7\n`;
  const form = (body: string) => `\n [표시 위치] [월 한도] wait for answer\n\n${rule}\n\n Ask user · 30m\n${body}\n${footer}`;
  const first = form(` → 표시 위치    월 한도    Submit
 음성 사용량과 추정 비용을 어디에 보여줄까요?
 → 1. 설정 > 음성 입력 (추천)
      오늘, 이번 달, 누적의 분·횟수·추정 비용을 보여주고 OpenAI 사용량 페이지 링크를 붙입니다. 변경 범위가 가장 작습니
 다.
   2. 설정 + 사이드바 미터
      사이드바의 구독 사용량 미터 옆에 음성 항목도 넣습니다. 한눈에 보이지만 UI 변경이 커집니다.
   Type your own answer...
 Submit (0/2 answered) — Enter advances
 ↑↓ move  1-9 select  space select  enter next  tab next question  c comment  esc cancel
`);

  test("reads the question asked now, its options and the form's steps", () => {
    const prompt = parseInteractivePrompt("pi", first);
    expect(prompt).toMatchObject({
      agent: "omo", kind: "question", title: "Question 1 of 2", question: "음성 사용량과 추정 비용을 어디에 보여줄까요?",
      multi_select: false, custom_option_index: 2,
      steps: [{ label: "표시 위치", answered: false, current: true }, { label: "월 한도", answered: false, current: false }],
    });
    expect(labels(prompt)).toEqual(["설정 > 음성 입력 (추천)", "설정 + 사이드바 미터"]);
    expect(prompt?.options[0]?.description).toEndWith("변경 범위가 가장 작습니다.");
    // navigation picks the option and moves on; a typed answer replaces one typed before
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(prompt!, { custom_text: "둘 다" })).toEqual([
      { keys: ["backspace"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }, { text: "둘 다" }, { keys: ["enter"] },
    ]);
    expect(() => answerKeys(prompt!, { option_index: 2 })).toThrow("valid option index");
    // herdr may name the pane omo, or claude while omo's SDK child runs
    expect(parseInteractivePrompt("omo", first)?.id).toBe(prompt?.id);
    expect(parseInteractivePrompt("claude", first)?.id).toBe(prompt?.id);
    expect(parseInteractivePrompt("", first)?.id).toBe(prompt?.id);
    expect(parseInteractivePrompt("codex", first)).toBeNull();
  });

  test("marks answered questions and chosen options, and a new step is another card", () => {
    const second = form(`   표시 위치 ✓  → 월 한도 ✓    Submit
 월 사용 한도를 둘까요?
   1. 한도 없음
      경고만 표시합니다.
   2. 월 $5 한도 ✓
      넘으면 음성 입력을 막습니다.
 → Type your own answer...
 Submit (2/2 answered) — Enter advances
 ↑↓ move  1-9 select  space select  enter next  tab next question  c comment  esc cancel
`);
    const prompt = parseInteractivePrompt("pi", second);
    expect(prompt).toMatchObject({ title: "Question 2 of 2", question: "월 사용 한도를 둘까요?" });
    expect(labels(prompt)).toEqual(["한도 없음", "월 $5 한도"]);
    expect(prompt?.steps?.map((step) => [step.answered, step.current])).toEqual([[true, false], [true, true]]);
    expect(prompt?.id).not.toBe(parseInteractivePrompt("pi", first)?.id);
    expect(answerKeys(prompt!, { custom_text: "없음" })).toEqual([{ keys: ["backspace"] }, { keys: ["enter"] }, { text: "없음" }, { keys: ["enter"] }]);
  });

  test("answers a multiple choice afresh by navigation, then moves on with Tab", () => {
    const prompt = parseInteractivePrompt("pi", form(` → 검사    보고    Submit
 어떤 검사를 돌릴까요?
 → 1. Lint ✓
      빠른 정적 검사
   2. Tests
      단위 테스트
   3. Build
   Type your own answer...
 Submit (1/2 answered) — Enter toggles; Tab to Submit
 ↑↓ move  1-9 select  space toggle  enter toggle  tab next / Submit  c comment  esc cancel
`));
    expect(prompt).toMatchObject({ title: "Question 1 of 2", multi_select: true, custom_option_index: null });
    expect(labels(prompt)).toEqual(["Lint", "Tests", "Build"]);
    expect(prompt?.options[2]?.description).toBeNull();
    // Backspace clears what was chosen before (Lint here, or rows out of view), then each number toggles one
    expect(answerKeys(prompt!, { option_indices: [2, 0] })).toEqual([{ keys: ["backspace"] }, { keys: ["space"] }, { keys: ["down"] }, { keys: ["down"] }, { keys: ["space"] }, { keys: ["tab"] }]);
    expect(answerKeys(prompt!, { option_indices: [1] })).toEqual([{ keys: ["backspace"] }, { keys: ["down"] }, { keys: ["space"] }, { keys: ["tab"] }]);
  });

  test("reviews the answers: Submit, a row to change, or a comment", () => {
    const review = (rows: string, hint: string) => form(`   표시 위치 ✓    월 한도 ✓  → Submit
 Review your answers
${rows}

 Comment (optional; unanswered questions are reported)
>
 Submit (2/2 answered)
 ${hint}
`);
    const onComment = parseInteractivePrompt("pi", review("   표시 위치: 설정 > 음성 입력 (추천)\n   월 한도: 월 $5 한도", "enter submit  ↑ review answers  shift+tab back  tab next question  esc back"));
    expect(onComment).toMatchObject({
      kind: "menu", title: "Review your answers", question: "Submit (2/2 answered)", body: null, custom_option_index: 3,
      steps: [{ label: "표시 위치", answered: true, current: false }, { label: "월 한도", answered: true, current: false }],
    });
    expect(labels(onComment)).toEqual(["Submit", "표시 위치: 설정 > 음성 입력 (추천)", "월 한도: 월 $5 한도", "Comment (optional; unanswered questions are reported)"]);
    expect(answerKeys(onComment!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(onComment!, { option_index: 1 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }]);
    expect(answerKeys(onComment!, { custom_text: "급해요" })).toEqual([{ text: "급해요" }, { keys: ["enter"] }]);
    expect(() => answerKeys(onComment!, { option_index: 3 })).toThrow("valid option index");

    const onRow = parseInteractivePrompt("pi", review("   표시 위치: 설정 > 음성 입력 (추천)\n → 월 한도: 월 $5 한도", "enter edit answer  ↑↓ move  tab next question  esc back"));
    expect(onRow?.id).toBe(onComment?.id);
    expect(answerKeys(onRow!, { option_index: 0 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(onRow!, { option_index: 1 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
    expect(answerKeys(onRow!, { custom_text: "급해요" })).toEqual([{ keys: ["down"] }, { text: "급해요" }, { keys: ["enter"] }]);

    const typed = (field: string) => parseInteractivePrompt("pi", review("   표시 위치: 설정 > 음성 입력 (추천)\n   월 한도: 월 $5 한도", "enter submit  ↑ review answers  shift+tab back  tab next question  esc back").replace(">\n Submit", field));
    const commented = typed("> 급해요\n Submit");
    expect(commented?.body).toBe("Comment: 급해요");
    expect(commented?.own_text?.body).toEqual({ key: "Comment: {comment}", vars: { comment: "급해요" } });
    const noticed = typed("> 급해요\n ! 1 answer was changed\n Submit");
    expect(noticed?.body).toBe("1 answer was changed\nComment: 급해요");
    expect(noticed?.own_text?.body).toEqual({ key: "{notice}\nComment: {comment}", vars: { notice: "1 answer was changed", comment: "급해요" } });
    // the typed comment's re-read before its Enter takes the field alone, not the notice below it
    expect(omoEditorRows([" > 급해요", " ! 1 answer was changed", " Submit (2/2 answered)", " enter submit"], 0, 3)).toEqual(["급해요"]);
    expect(omoEditorRows([" > 급해요", " 계속", " Submit (2/2 answered)", " enter submit"], 0, 3)).toEqual(["급해요", " 계속"]);
  });

  test("joins what a narrow pane wraps, the tab bar, the hint and words cut at the edge", () => {
    // omo's own renderer at 40 columns
    const narrow = `${"─".repeat(40)}

 Ask user
 → 표시 위치    월 한도    Submit
 음성 사용량과 추정 비용을 어디에 보여
 줄까요?
 → 1. 설정 > 음성 입력 (추천)
      오늘, 이번 달, 누적의 분·횟수·추
 정 비용을 보여줍니다.
   2. 설정 + 사이드바 미터
      한눈에 보이지만 UI 변경이 커집니
 다.
   Type your own answer...
 Submit (0/2 answered) — Enter advances
 ↑↓ move  1-9 select  space select
 enter next  tab next question  c
 comment  esc cancel

${"─".repeat(40)}
`;
    const prompt = parseInteractivePrompt("pi", narrow);
    expect(prompt?.question).toBe("음성 사용량과 추정 비용을 어디에 보여줄까요?");
    expect(prompt?.options.map((option) => option.description)).toEqual(["오늘, 이번 달, 누적의 분·횟수·추정 비용을 보여줍니다.", "한눈에 보이지만 UI 변경이 커집니다."]);
  });

  test("is no card once output has followed the form", () => {
    const later = first.replace(footer, `${Array.from({ length: 12 }, (_, index) => ` line ${index}`).join("\n")}\n${footer}`);
    expect(parseInteractivePrompt("pi", later)).toBeNull();
  });

  // The form's text on a screen that is not omo's live form: printed in a shell, or quoted in
  // Claude's transcript. A card there would type its answer into that program.
  const printed = [first.replace(footer, ""), first];
  const claudeBox = `\n${rule}\n❯ \n${rule}\n  ? for shortcuts\n`;
  const agents = ["", "pi", "omo", "claude"];

  test("is no card for the form's text printed in a shell, its prompt below", () => {
    for (const text of printed) {
      for (const agent of agents) expect(parseInteractivePrompt(agent, `${text}user@host:~/project$ `)).toBeNull();
    }
  });

  test("is no card for the form's text in a shell with output after it", () => {
    for (const text of printed) {
      for (const agent of agents) expect(parseInteractivePrompt(agent, `${text} M apps/host/panes/prompt.ts\n M CHANGELOG.md\n 2 files changed\n`)).toBeNull();
    }
  });

  test("is no card for the form's text in Claude's transcript, over Claude's input box", () => {
    for (const text of printed) {
      for (const agent of agents) expect(parseInteractivePrompt(agent, `${text}${claudeBox}`)).toBeNull();
    }
  });

  test("is no card for the form's text quoted (indented) in Claude's transcript", () => {
    for (const text of printed) {
      const quoted = text.split("\n").map((line) => line ? `  ${line}` : line).join("\n");
      for (const agent of agents) expect(parseInteractivePrompt(agent, `${quoted}${claudeBox}`)).toBeNull();
    }
  });

  test("needs the session's matching call when the pane is not known to wait on the user", () => {
    expect(parseInteractivePrompt("", first, null, false)).toBeNull();
    expect(parseInteractivePrompt("claude", first, null, false)).toBeNull();
    const ask = { questions: ["표시 위치", "월 한도"].map((header) => ({
      header, question: "음성 사용량과 추정 비용을 어디에 보여줄까요?", multiSelect: false, options: [{ label: "설정 > 음성 입력 (추천)", description: null }, { label: "설정 + 사이드바 미터", description: null }],
    })) };
    expect(parseInteractivePrompt("", first, ask, false)).toMatchObject({ title: "Question 1 of 2" });
    ask.questions[1]!.header = "다른 질문";
    expect(parseInteractivePrompt("claude", first, ask, false)).toBeNull();
  });

  // omo's session file for the form below: the ask_user_question call, then (once answered) its result
  const call = {
    questions: [
      { header: "표시 위치", question: "음성 사용량과 추정 비용을 어디에 보여줄까요?", options: [
        { label: "설정 > 음성 입력 (추천)", description: "오늘, 이번 달, 누적을 보여줍니다." },
        { label: "설정 + 사이드바 미터", description: "한눈에 보이지만 UI 변경이 커집니다." },
        { label: "상단 상태 표시줄", description: "항상 보입니다." },
        { label: "표시하지 않음" },
      ] },
      { header: "월 한도", question: "월 사용 한도를 둘까요?", options: [{ label: "한도 없음" }, { label: "월 $5 한도" }] },
    ],
    waitForAnswer: true,
  };
  const record = (message: unknown) => JSON.stringify({ type: "message", message });
  const asking = [
    record({ role: "user", content: [{ type: "text", text: "ask me" }] }),
    record({ role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "ask_user_question", arguments: call }] }),
  ].join("\n");
  // omo's own renderer at 60 columns, in a pane too short for the whole form
  const rule60 = "─".repeat(60);

  test("finds the call omo's session waits on", () => {
    const ask = pendingOmoAsk(asking);
    expect(ask?.questions.map((question) => [question.header, question.options.length, question.multiSelect])).toEqual([["표시 위치", 4, false], ["월 한도", 2, false]]);
    expect(ask?.questions[0]!.options[3]).toEqual({ label: "표시하지 않음", description: null });
    expect(pendingOmoAsk(`${asking}\n${record({ role: "toolResult", toolCallId: "call-1", content: [] })}`)).toBeNull();
    expect(pendingOmoAsk(`${asking}\n${record({ role: "assistant", content: [{ type: "text", text: "done" }] })}`)?.id).toBe("call-1");
    expect(pendingOmoAsk(asking.replace('"questions"', '"items"'))).toBeNull();
    expect(pendingOmoAsk(`ge":{"role":"user"}}\n${asking}`)?.questions).toHaveLength(2);
  });

  test("takes the form's text from the session's call, the screen telling where it stands", () => {
    const short = `      한눈에 보이지만 UI 변경이 커집니다.
   3. 상단 상태 표시줄
      항상 보입니다.
   4. 표시하지 않음
   Type your own answer...
 Submit (0/2 answered) — Enter advances
 ↑↓ move  1-9 select  space select  enter next  tab next
 question  c comment  esc cancel

${rule60}
`;
    expect(parseInteractivePrompt("pi", short)).toBeNull();
    const prompt = parseInteractivePrompt("pi", short, pendingOmoAsk(asking));
    expect(prompt).toMatchObject({
      title: "Question 1 of 2", question: "음성 사용량과 추정 비용을 어디에 보여줄까요?", custom_option_index: 4,
      steps: [{ label: "표시 위치", answered: false, current: true }, { label: "월 한도", answered: false, current: false }],
    });
    expect(labels(prompt)).toEqual(["설정 > 음성 입력 (추천)", "설정 + 사이드바 미터", "상단 상태 표시줄", "표시하지 않음"]);
    expect(prompt?.options[0]?.description).toBe("오늘, 이번 달, 누적을 보여줍니다.");
    expect(answerKeys(prompt!, { option_index: 0 })).toEqual([...Array.from({ length: 5 }, () => ({ keys: ["up"] })), { keys: ["enter"] }]);
    // the cursor's row is out of view: to the typed answer's row from the top, where ↑ stops
    expect(answerKeys(prompt!, { custom_text: "둘 다" })).toEqual([
      { keys: ["backspace"] }, ...Array(5).fill({ keys: ["up"] }), ...Array(4).fill({ keys: ["down"] }), { keys: ["enter"] },
      { text: "둘 다" }, { keys: ["enter"] },
    ]);
    expect(parseInteractivePrompt("pi", short, { questions: [pendingOmoAsk(asking)!.questions[1]!] })).toBeNull();

    const ask = pendingOmoAsk(asking.replaceAll("상단 상태 표시줄", "x").replace("오늘, 이번 달, 누적을 보여줍니다.", "원문 설명"))!;
    ask.questions[0]!.options.splice(2);
    expect(parseInteractivePrompt("pi", first, ask)?.options[0]?.description).toBe("원문 설명");
    ask.questions[1]!.header = "다른 질문";
    expect(parseInteractivePrompt("pi", first, ask)?.options[0]?.description).toEndWith("가장 작습니다.");
  });

  test("offers to save or discard an answer typed in the terminal", () => {
    const typing = `      항상 보입니다.
   4. 표시하지 않음
   Type your own answer...
 Your answer (enter to save, ↑↓ back to options, esc to
 discard)
> 안녕
 Submit (0/2 answered) — Enter advances
 enter save and next  ↑↓ back to options  tab next question
   esc discard

${rule60}
`;
    const prompt = parseInteractivePrompt("pi", typing, pendingOmoAsk(asking));
    expect(prompt).toMatchObject({ kind: "menu", title: "Question 1 of 2", question: "음성 사용량과 추정 비용을 어디에 보여줄까요?", custom_option_index: null });
    expect(prompt?.options).toEqual([{ label: "Save the typed answer", description: "안녕" }, { label: "Discard it", description: null }]);
    expect(answerKeys(prompt!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["esc"] }]);
    const whole = form(` → 표시 위치    월 한도    Submit
 음성 사용량과 추정 비용을 어디에 보여줄까요?
   1. 설정 > 음성 입력 (추천)
   Type your own answer...
 Your answer (enter to save, ↑↓ back to options, esc to discard)
> 안녕
 Submit (0/2 answered) — Enter advances
 enter save and next  ↑↓ back to options  tab next question  esc discard
`);
    expect(parseInteractivePrompt("pi", whole)).toMatchObject({ title: "Question 1 of 2", question: "음성 사용량과 추정 비용을 어디에 보여줄까요?" });
  });

  test("reviews the answers of a form whose rows are out of view, by the call's headers", () => {
    const short = `
 Comment (optional; unanswered questions are reported)
>
 Submit (2/2 answered)
 enter submit  ↑ review answers  shift+tab back  tab next
 question  esc back

${rule60}
`;
    expect(parseInteractivePrompt("pi", short)).toBeNull();
    const prompt = parseInteractivePrompt("pi", short, pendingOmoAsk(asking));
    expect(labels(prompt)).toEqual(["Submit", "표시 위치", "월 한도", "Comment (optional; unanswered questions are reported)"]);
    expect(prompt?.steps?.every((step) => step.answered && !step.current)).toBeTrue();
    expect(answerKeys(prompt!, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([{ keys: ["up"] }, { keys: ["up"] }, { keys: ["enter"] }]);
  });

  // the same call asked without waiting: omo accepts it at once and folds it into a widget
  const accepted = (id: string) => record({ role: "toolResult", toolCallId: id, content: [{ type: "text", text: "Question accepted; the answer will arrive as a user message." }], details: { accepted: true, status: "pending" }, isError: false });
  const asyncAsking = `${asking.replace('"waitForAnswer":true', '"waitForAnswer":false')}\n${accepted("call-1")}\n${record({ role: "assistant", content: [{ type: "text", text: "meanwhile" }], stopReason: "stop" })}`;

  for (const count of ["one", "two"]) for (const width of ["wide", "narrow"]) {
    test(`reads the real 5.1.30 ${count}-question ${width} widget with its pending call`, () => {
      const open = openOmoAsks(omoPendingFixture(`${count}.jsonl`));
      const question = open[0]!.questions[0]!;
      const prompt = parseInteractivePrompt("pi", omoPendingFixture(`${count}-${width}.txt`), null, false, open);
      expect(prompt).toMatchObject({
        agent: "omo", kind: "question", question: question.question, options: question.options,
        multi_select: question.multiSelect, custom_option_index: question.multiSelect ? null : question.options.length,
        title: count === "one" ? question.header : "Question 1 of 2",
      });
    });
  }

  // omo 5.1.48 joins the header and the question with " - " where 5.1.30 drew " — "
  for (const width of ["wide", "narrow"]) {
    test(`reads the real 5.1.48 two-question ${width} widget with its pending call`, () => {
      const open = openOmoAsks(omo48PendingFixture("two.jsonl"));
      const question = open[0]!.questions[0]!;
      const screen = omo48PendingFixture(`two-${width}.txt`);
      expect(screen).toContain(`${question.header} - `);
      expect(parseInteractivePrompt("pi", screen, null, false, open)).toMatchObject({
        agent: "omo", kind: "question", title: "Question 1 of 2", question: question.question, options: question.options,
        multi_select: false, custom_option_index: question.options.length,
      });
    });
  }

  test("reads a 5.1.48 widget whose header holds the separator, and only for a call it shows", () => {
    const jsonl = omo48PendingFixture("two.jsonl");
    const screen = omo48PendingFixture("two-wide.txt");
    const { header, question } = openOmoAsks(jsonl)[0]!.questions[0]!;
    const read = (calls: string, shown: string) => parseInteractivePrompt("pi", shown, null, false, openOmoAsks(calls));
    const dashed = `${header} - x`;
    const dashedCalls = jsonl.replaceAll(`"header":"${header}"`, `"header":"${dashed}"`);
    expect(read(dashedCalls, screen.replaceAll(`${header} - `, `${dashed} - `))).toMatchObject({ agent: "omo", title: "Question 1 of 2" });
    expect(read(dashedCalls, screen)).toBeNull();
    expect(read(jsonl, screen.replaceAll(`${header} - `, `${header} - another `))).toBeNull();
    expect(read(jsonl, screen.replaceAll(question, "..."))).toBeNull();
  });

  test("tries separators that share a space, and gives no card when two calls fit the line", () => {
    const screen = omo48PendingFixture("two-wide.txt");
    const call = (id: string, header: string, question: string, options: string[]) => [
      JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { questions: [{ header, question, multiSelect: false, options: options.map((label) => ({ label })) }], waitForAnswer: false } }] } }),
      JSON.stringify({ type: "message", message: { role: "toolResult", toolCallId: id, toolName: "ask_user_question", content: [{ type: "text", text: "Question accepted; the answer will arrive as a user message." }], details: { accepted: true, requestId: id, status: "pending" }, isError: false } }),
    ].join("\n");
    const actual = call("actual", "Plan -", "Choose deployment target?", ["Staging", "Production"]);
    const decoy = call("decoy", "Plan", "- Choose deployment target?", ["Continue", "Cancel"]);
    const widget = (separator: string) => screen.replace(/\? Question pending[^\n]*\n[^\n]*\n[^\n]*\n/,
      `? 2 questions pending · 30m\n  Plan -${separator}Choose deployment target?\n[ Staging ]  [ Production ]  [ own answer\u2026 ]\n`);
    const read = (calls: string, separator: string) => parseInteractivePrompt("pi", widget(separator), null, false, openOmoAsks(calls));
    for (const separator of [" - ", " \u2014 "]) {
      expect(read(actual, separator), separator).toMatchObject({ agent: "omo", title: "Plan -", options: [{ label: "Staging" }, { label: "Production" }] });
      expect(read(`${actual}\n${decoy}`, separator), separator).toBeNull();
    }
    const cut = (separator: string) => screen.replace(/\? Question pending[^\n]*\n[^\n]*\n[^\n]*\n/,
      `? 2 questions pending · 30m\n  P - Deploy${separator}...\n[ Continue ]  [ Cancel ]  [ own answer\u2026 ]\n`);
    const cutActual = call("cut-actual", "P - Deploy", "Choose deployment target?", ["Continue", "Cancel"]);
    const cutDecoy = call("cut-decoy", "P", "Deploy - Choose another target?", ["Continue", "Cancel"]);
    for (const separator of [" - ", " \u2014 ", " -", " \u2014"]) {
      expect(parseInteractivePrompt("pi", cut(separator), null, false, openOmoAsks(`${cutActual}\n${cutDecoy}`)), separator).toBeNull();
    }
  });

  for (const count of ["one", "two"]) for (const width of ["wide", "narrow"]) {
    test(`reads the real 5.1.30 ${count}-question ${width} widget with extension status below the box`, () => {
      const open = openOmoAsks(omoPendingFixture(`${count}.jsonl`));
      const screen = withOmoExtensionTail(omoPendingFixture(`${count}-${width}.txt`));
      expect(parseInteractivePrompt("pi", screen, null, false, open)).toMatchObject({
        agent: "omo", kind: "question", question: open[0]!.questions[0]!.question,
      });
      expect(parseInteractivePrompt("pi", `${screen}$ echo after\n`, null, false, open)).toBeNull();
    });
  }

  for (const count of ["one", "two"]) for (const width of ["wide", "narrow"]) {
    test(`reads the real 5.1.30 ${count}-question ${width} widget with task rows below the box`, () => {
      const open = openOmoAsks(omoPendingFixture(`${count}.jsonl`));
      const screen = omoPendingFixture(`${count}-${width}.txt`).replace(/(❯\n─+\n)/, `$1${omoTaskRows}`);
      expect(screen).toContain(omoTaskRows);
      expect(parseInteractivePrompt("pi", screen, null, false, open)).toMatchObject({ agent: "omo", kind: "question" });
      expect(parseInteractivePrompt("pi", `${screen}$ echo after\n`, null, false, open)).toBeNull();
      expect(parseInteractivePrompt("pi", screen.replace(omoTaskRows, `${omoTaskRows}${" ordinary output\n".repeat(4)}`), null, false, open)).toBeNull();
    });
  }

  test("keeps a form dead under output that only looks like OmO task rows", () => {
    const open = openOmoAsks(omoPendingFixture("one.jsonl"));
    const screen = omoPendingFixture("one-wide.txt");
    const under = (rows: string) => parseInteractivePrompt("pi", screen.replace(/(❯\n─+\n)/, `$1${rows}`), null, false, open);
    const liveRow = omoTaskRows.split("\n")[0]!;
    expect(under(omoTaskRows)).not.toBeNull();
    expect(under(" ⠦ compiling…\n")).toBeNull();
    expect(under(" $ echo x|agent:explore background completed\n")).toBeNull();
    expect(under(`${liveRow}\n${" ordinary output\n".repeat(2)}`)).toBeNull();
    expect(under(`${liveRow}\n $ echo after\n`)).toBeNull();
  });

  test("reads an OmO waiting form with task rows under its rule", () => {
    const extended = first.replace(footer, footer.replace(`${rule}\n`, `${rule}\n${omoTaskRows}`));
    expect(parseInteractivePrompt("pi", extended)).toMatchObject({ agent: "omo", kind: "question", title: "Question 1 of 2" });
  });

  test("reads an OmO waiting form with extension status under its rule", () => {
    const extended = first.replace(footer, footer.replace(`${rule}\n`, `${rule}\n${omoExtensionTail}`));
    expect(parseInteractivePrompt("pi", extended)).toMatchObject({ agent: "omo", kind: "question", title: "Question 1 of 2" });
    expect(parseInteractivePrompt("pi", `${extended}user@host:~/project$ `)).toBeNull();
    expect(parseInteractivePrompt("pi", extended.replace(omoExtensionTail, `${omoExtensionTail} ordinary output\n`.repeat(4)))).toBeNull();
  });

  test("reads OmO typing and review forms with extension status under their rule", () => {
    const typing = form(` → 표시 위치    월 한도    Submit
 음성 사용량과 추정 비용을 어디에 보여줄까요?
 → 1. 설정 > 음성 입력 (추천)
   Type your own answer...
 Your answer (enter to save, ↑↓ back to options, esc to discard)
> 안녕
 Submit (0/2 answered) — Enter advances
 enter save and next  ↑↓ back to options  tab next question  esc discard
`);
    const review = form(`   표시 위치 ✓    월 한도 ✓  → Submit
 Review your answers
   표시 위치: 설정 > 음성 입력 (추천)
   월 한도: 한도 없음

 Comment (optional; unanswered questions are reported)
>
 Submit (2/2 answered)
 enter submit  ↑ review answers  shift+tab back  tab next question  esc back
`);
    for (const screen of [typing, review]) {
      const expected = parseInteractivePrompt("pi", screen);
      expect(expected).not.toBeNull();
      const extended = screen.replace(footer, footer.replace(`${rule}\n`, `${rule}\n${omoExtensionTail}`));
      expect(parseInteractivePrompt("pi", extended)).toEqual(expected);
      expect(parseInteractivePrompt("pi", `${extended}$ `)).toBeNull();
      const withTasks = screen.replace(footer, footer.replace(`${rule}\n`, `${rule}\n${omoTaskRows}`));
      expect(parseInteractivePrompt("pi", withTasks)).toEqual(expected);
      expect(parseInteractivePrompt("pi", `${withTasks}$ `)).toBeNull();
    }
  });

  test("keeps a call asked without waiting open until it is settled", () => {
    expect(openOmoAsks(asyncAsking).map((ask) => [ask.questions[0]!.header, ask.wait])).toEqual([["표시 위치", false]]);
    expect(pendingOmoAsk(asyncAsking)?.questions).toHaveLength(2);
    const settlement = JSON.stringify({ type: "custom", customType: "ask-user:settlement", data: { requestId: "call-1", status: "answered" } });
    expect(openOmoAsks(`${asyncAsking}\n${settlement}`)).toEqual([]);
    expect(openOmoAsks(`${asyncAsking}\n${record({ role: "user", content: [{ type: "text", text: "[Answer to question call-1]\n표시 위치: 설정" }] })}`)).toEqual([]);
    const refused = asyncAsking.replace(accepted("call-1"), record({ role: "toolResult", toolCallId: "call-1", content: [], details: {}, isError: true }));
    expect(openOmoAsks(refused)).toEqual([]);
  });

  // omo 5.1.19's widget for it at 120 columns, over its empty input box and its footer
  const widget = (box = "❯", after = "") => `● meanwhile

? Question pending (2 unanswered) · 30m
  표시 위치 — 음성 사용량과 추정 비용을 어디에 보여줄까요?
[ 설정 > 음성 입력 (추천) ]  [ 설정 + 사이드바 미터 ]  [ 상단 상태 표시줄 ]  [ 표시하지 않음 ]  [ own answer… ]
+1 more question
enter to answer · /answer · or just type your reply

 Todo
 [•] 사용량 표시
── • Running eval (3s • esc to interrupt) ${"─".repeat(80)}
${box}
${rule}${after}
~/work • main • 321K/1M (32.1%) (auto)                                         claude-opus-5-5:high
(😺 OmO Native) 🤖 2 mem just now
`;

  test("reads the widget of a question asked without waiting, by the session's open call", () => {
    const open = openOmoAsks(asyncAsking);
    // herdr may name the pane claude and report it at work: the session's open call is the evidence
    const prompt = parseInteractivePrompt("claude", widget(), null, false, open);
    expect(prompt).toMatchObject({
      agent: "omo", kind: "question", title: "Question 1 of 2", question: "음성 사용량과 추정 비용을 어디에 보여줄까요?",
      multi_select: false, custom_option_index: 4,
      steps: [{ label: "표시 위치", answered: false, current: true }, { label: "월 한도", answered: false, current: false }],
    });
    expect(labels(prompt)).toEqual(["설정 > 음성 입력 (추천)", "설정 + 사이드바 미터", "상단 상태 표시줄", "표시하지 않음"]);
    // a pending card validates answers but emits no steps until its form is opened and checked
    expect(answerKeys(prompt!, { option_index: 1 })).toEqual([]);
    expect(answerKeys(prompt!, { custom_text: "둘 다 보여줘" })).toEqual([]);
    for (const text of ["1", "2 please", "/answer", "!ls"]) expect(answerKeys(prompt!, { custom_text: text })).toEqual([]);
    const second = widget().replace("(2 unanswered)", "(1 unanswered)").replace(/  표시 위치 — .*\n\[.*\n\+1 more question\n/, "  월 한도 — 월 사용 한도를 둘까요?\n[ 한도 없음 ]  [ 월 $5 한도 ]  [ own answer… ]\n");
    expect(parseInteractivePrompt("claude", second, null, false, open)).toMatchObject({
      title: "Question 2 of 2", steps: [{ answered: true, current: false }, { answered: false, current: true }],
    });
  });

  test("no card for the widget without an open call, with text in the box, or with output under it", () => {
    const open = openOmoAsks(asyncAsking);
    expect(parseInteractivePrompt("claude", widget(), null, false, [])).toBeNull();
    // a call that waits has its form, never this widget
    expect(parseInteractivePrompt("claude", widget(), null, false, openOmoAsks(asking))).toBeNull();
    // a number typed now would join the text
    expect(parseInteractivePrompt("claude", widget("❯ 둘 다"), null, false, open)).toBeNull();
    expect(parseInteractivePrompt("claude", widget("❯", "\n$ echo after"), null, false, open)).toBeNull();
    expect(parseInteractivePrompt("claude", `${widget()}$ \n`, null, false, open)).toBeNull();
    expect(parseInteractivePrompt("claude", `${widget()}λ \n`, null, false, open)).toBeNull();
  });
});

describe("Claude's suggested next prompt", () => {
  // Claude Code 2.1.284 as herdr reads it with ANSI: the grey suggestion in the empty input box
  const RULE = "\u001b[0m\u001b[38;2;136;136;136m" + "─".repeat(60) + "\u001b[0m";
  const screen = (input: string, below = RULE) => [
    "\u001b[0m\u001b[38;2;255;255;255m● \u001b[0m표본 수집이 끝나면 알림이 오도록 걸어 두었습니다.",
    "",
    "\u001b[0m\u001b[38;2;153;153;153m✻ Worked for 2m 14s · done 오후 4:16\u001b[0m",
    RULE,
    input,
    below,
    "  \u001b[0m\u001b[38;5;6m[Opus 5.5 (1M context)]\u001b[0m\u001b[38;2;153;153;153m │ \u001b[0m\u001b[2m\u001b[38;2;153;153;153m⏱️  25h\u001b[0m",
    "  \u001b[0m\u001b[38;2;255;107;128m⏵⏵ bypass permissions on\u001b[0m",
  ].join("\r\n");

  test("reads the grey text in the empty input box", () => {
    expect(parseClaudeSuggestion(screen("❯\u00a0\u001b[0m\u001b[2m아직 진행중이야?\u001b[0m"))).toBe("아직 진행중이야?");
    expect(parseClaudeSuggestion(screen("❯ \u001b[2;38;5;8mrun the tests again\u001b[0m"))).toBe("run the tests again");
  });

  test("nothing while text is typed, the box is empty, or it holds Claude's tip", () => {
    expect(parseClaudeSuggestion(screen("❯\u00a0아직 진행중이야?"))).toBeNull();
    expect(parseClaudeSuggestion(screen("❯ \u001b[2m아직\u001b[0m 진행중"))).toBeNull();
    expect(parseClaudeSuggestion(screen("❯\u00a0"))).toBeNull();
    expect(parseClaudeSuggestion(screen('❯ \u001b[2mTry "how does <filepath> work?"\u001b[0m'))).toBeNull();
  });

  test("reads it under a named session's rule, which holds the name", () => {
    const named = (input: string, top = "─".repeat(47) + " my-session ─") =>
      screen(input).replace(RULE, `\u001b[0m\u001b[38;2;136;136;136m${top}\u001b[0m`);
    expect(parseClaudeSuggestion(named("❯\u00a0\u001b[0m\u001b[2mrun the tests\u001b[0m"))).toBe("run the tests");
    expect(parseClaudeSuggestion(named("❯\u00a0\u001b[0m\u001b[38;2;95;95;95mrun the tests\u001b[0m"))).toBe("run the tests");
    expect(parseClaudeSuggestion(named("❯\u00a0run the tests"))).toBeNull();
    expect(parseClaudeSuggestion(named('❯ \u001b[2mTry "fix typecheck errors"\u001b[0m'))).toBeNull();
    // a labeled line shorter than the box's bottom rule, or an indented one, is output, not the box's rule
    expect(parseClaudeSuggestion(named("❯ \u001b[2mrun the tests\u001b[0m", "── results ──"))).toBeNull();
    expect(parseClaudeSuggestion(named("❯ \u001b[2mrun the tests\u001b[0m", "  " + "─".repeat(47) + " my-session ─"))).toBeNull();
  });

  test("a truecolor foreground is not dim: its 2 is the color mode", () => {
    expect(parseClaudeSuggestion(screen("❯ \u001b[38;2;215;119;87mnot a suggestion\u001b[0m"))).toBeNull();
  });

  test("only the input box: not a ❯ line without its rules, nor a box of several lines", () => {
    expect(parseClaudeSuggestion(screen("❯ \u001b[2mfirst line\u001b[0m", "  \u001b[2msecond line\u001b[0m"))).toBeNull();
    expect(parseClaudeSuggestion("❯ \u001b[2mloose text\u001b[0m\nmore")).toBeNull();
  });

  test("only the live input box, the bottom one: not an earlier box above a bash-mode input", () => {
    const below = RULE + "\r\n\u001b[38;2;255;255;255m● quoted output\u001b[0m\r\n" + RULE + "\r\n! ls\r\n" + RULE;
    expect(parseClaudeSuggestion(screen("❯ \u001b[2mrun deploy --prod\u001b[0m", below))).toBeNull();
  });

  test("Claude's own drawn cursor on the first grey character", () => {
    expect(parseClaudeSuggestion(screen("❯ \u001b[7mr\u001b[27m\u001b[2mun the tests\u001b[22m"))).toBe("run the tests");
    expect(parseClaudeSuggestion(screen("❯ \u001b[7mr\u001b[27m"))).toBeNull();
    expect(parseClaudeSuggestion(screen("❯ \u001b[7mr\u001b[27mun"))).toBeNull();
  });

  test("a draft typed in the input box is the user's: Claude's grey text, its tip, its cursor and an empty box are not", () => {
    // the live screen as a detection read gives it, without colors, and the viewport's ANSI read of the same screen
    const draft = (ansi: string, live = ansi.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")) => claudeInputDraft(live, ansi);
    expect(draft(screen("❯\u00a0아직 진행중이야?"))).toBe(true);
    expect(draft(screen("❯ \u001b[2m아직\u001b[0m 진행중"))).toBe(true);
    expect(draft(screen("❯ \u001b[7mr\u001b[27mun"))).toBe(true);
    expect(draft(screen("❯ \u001b[7mr\u001b[27m"))).toBe(true);
    expect(draft(screen("❯ first line", "  second line\r\n" + RULE))).toBe(true);
    expect(draft(screen("❯\u00a0\u001b[0m\u001b[2m아직 진행중이야?\u001b[0m"))).toBe(false);
    expect(draft(screen("❯ \u001b[7mr\u001b[27m\u001b[2mun the tests\u001b[22m"))).toBe(false);
    expect(draft(screen('❯ \u001b[2mTry "how does <filepath> work?"\u001b[0m'))).toBe(false);
    expect(draft(screen("❯ \u001b[2mfirst grey row\u001b[0m", "  \u001b[2msecond grey row\u001b[0m\r\n" + RULE))).toBe(false);
    expect(draft(screen("❯\u00a0"))).toBe(false);
    expect(draft(screen("❯ \u001b[7m \u001b[27m"))).toBe(false);
    // a paste or an image Claude folded into a placeholder is content, dim or not
    expect(draft(screen("❯ \u001b[2m[Pasted text #1 +12 lines]\u001b[0m"))).toBe(true);
    expect(draft(screen("❯ \u001b[2m[Image #1]\u001b[0m"))).toBe(true);
    // a named session labels its rule
    expect(draft(screen("❯ typed", "──── my-session ─"))).toBe(true);
    expect(draft("❯ loose text\nmore")).toBe(false);
  });

  test("Claude's tip and suggestion in a grey foreground (Claude Code 2.1.350) are no draft; typed words are", () => {
    // the input row as herdr's ANSI read gave it on 2.1.350: the tip in 38;2;95;95;95, not dim
    const draft = (ansi: string) => claudeInputDraft(ansi.replace(ANSI_RE, ""), ansi);
    expect(draft(screen('\u276f\u00a0\u001b[0m\u001b[38;2;95;95;95mTry "fix typecheck errors"\u001b[0m'))).toBe(false);
    expect(draft(screen("\u276f \u001b[38;5;244mrun the tests\u001b[39m"))).toBe(false);
    expect(draft(screen("\u276f \u001b[90mrun the tests\u001b[0m"))).toBe(false);
    expect(parseClaudeSuggestion(screen("\u276f \u001b[38;2;153;153;153mrun the tests\u001b[0m"))).toBe("run the tests");
    // typed text: default foreground, a color that is not grey, or grey only up to a reset
    expect(draft(screen('\u276f Try "fix typecheck errors"'))).toBe(true);
    expect(draft(screen("\u276f \u001b[38;2;255;255;255mtyped\u001b[0m"))).toBe(true);
    expect(draft(screen("\u276f \u001b[38;2;95;95;96mtyped\u001b[0m"))).toBe(true);
    expect(draft(screen("\u276f \u001b[38;2;95;95;95mgrey\u001b[39m typed"))).toBe(true);
  });

  test("Claude's tip drawn without colors (NO_COLOR, #926) is no draft; other plain words are", () => {
    // Claude Code 2.1.296 under NO_COLOR=1: an empty input box, no SGR color or dim anywhere
    const plainRule = "\u2500".repeat(60);
    const colorless = (row: string) => ["", plainRule, row, plainRule, "  \u23f5\u23f5 auto mode on (shift+tab to cycle) \u00b7 \u2190 for agents"].join("\r\n");
    const strip = (ansi: string) => ansi.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    const tip = colorless('\u276f Try "how does <filepath> work?"');
    expect(claudeInputDraft(strip(tip), tip)).toBe(false);
    expect(claudeInputEmpty(strip(tip), tip)).toBe(true);
    expect(claudeClearableDraft(strip(tip), tip)).toBeNull();
    const cursor = colorless('\u276f \u001b[7mT\u001b[27mry "how does <filepath> work?"');
    expect(claudeInputDraft(strip(cursor), cursor)).toBe(false);
    for (const typed of ['\u276f Try this instead', '\u276f Try "x" and more', '\u276f please Try "x"']) {
      expect(claudeInputDraft(strip(colorless(typed)), colorless(typed))).toBe(true);
    }
    expect(claudeInputDraft(strip(screen('\u276f Try "x"')), screen('\u276f Try "x"'))).toBe(true);
    expect(claudeInputDraft(strip(tip), null)).toBe(true);
  });

  test("Claude's IDE pill after the ❯ is no draft and hides no suggestion (#1096)", () => {
    // Claude Code 2.1.302, from its bundle (not a captured screen): with an editor connected the input's
    // leading pill `[⧉ N lines selected] ` or `[⧉ In <file>] ` is painted in the theme's IDE color, not
    // dim, before the placeholder (its first character inverse, the rest dim)
    const strip = (ansi: string) => ansi.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    const pill = (label: string) => `\u001b[38;2;71;130;200m[⧉ ${label}] \u001b[39m`;
    const grey = (text: string) => `\u001b[7m${text[0]}\u001b[27m\u001b[2m${text.slice(1)}\u001b[22m`;
    const read = (row: string) => {
      const ansi = screen(row);
      const live = strip(ansi);
      return { draft: claudeInputDraft(live, ansi), empty: claudeInputEmpty(live, ansi), clearable: claudeClearableDraft(live, ansi) };
    };
    const empty = { draft: false, empty: true, clearable: null };
    expect(read(`❯ ${pill("1 line selected")}${grey('Try "refactor this function"')}`)).toEqual(empty);
    expect(read(`❯ ${pill("In apps/web/src/foo.ts")}${grey('Try "refactor this function"')}`)).toEqual(empty);
    expect(read(`❯ ${pill("1 line selected")}\u001b[7m \u001b[27m`)).toEqual(empty);
    expect(read(`❯ ${pill("12 lines selected")}`)).toEqual(empty);
    expect(read(`❯ ${grey('Try "refactor this function"')}`)).toEqual(empty);
    expect(claudeInputDraft(strip(screen(`❯ ${pill("12 lines selected")}`)), null)).toBe(false);
    expect(read(`❯ ${pill("1 line selected")}hello there\u001b[7m \u001b[27m`)).toEqual({ draft: true, empty: false, clearable: "hello there " });
    expect(read(`❯ ${pill("In apps/web/src/foo.ts")}\u001b[7mr\u001b[27mun`)).toEqual({ draft: true, empty: false, clearable: "run" });
    expect(parseClaudeSuggestion(screen(`❯ ${pill("3 lines selected")}${grey("run the tests again")}`))).toBe("run the tests again");
    expect(parseClaudeSuggestion(screen(`❯ ${pill("3 lines selected")}${grey('Try "refactor this function"')}`))).toBeNull();
    expect(parseClaudeSuggestion(screen(`❯ ${pill("3 lines selected")}typed`))).toBeNull();
    const restored = screen(`❯ ${pill("1 line selected")}run the tests`);
    expect(claudeRestoredDraft(strip(restored), restored, "run the tests")).toBe("run the tests");
    // drawn without colors (NO_COLOR): the pill and the tip after it are no draft, typed words are
    const plainRule = "\u2500".repeat(60);
    const colorless = (row: string) => ["", plainRule, row, plainRule, "  \u23f5\u23f5 auto mode on (shift+tab to cycle)"].join("\r\n");
    const tip = colorless('❯ [⧉ 1 line selected] \u001b[7mT\u001b[27mry "refactor this function"');
    expect(claudeInputDraft(strip(tip), tip)).toBe(false);
    expect(claudeInputEmpty(strip(tip), tip)).toBe(true);
    const typed = colorless("❯ [⧉ 1 line selected] Try this instead");
    expect(claudeInputDraft(strip(typed), typed)).toBe(true);
    expect(claudeClearableDraft(strip(typed), typed)).toBe("Try this instead");
  });

  test("OmO's box while it works, under a rule its status labels, is read like Claude's", () => {
    // OmO (reported by herdr as Claude) as it draws its box mid-turn: two dashes lead the label
    const rule = "\u2500".repeat(60);
    const working = (row: string) => ["● earlier output", "\u2500\u2500 • Running eval (7s • esc to interrupt) " + "\u2500".repeat(40), row, rule,
      "~/workspace/app • main • 27.1% (auto)   claude-opus-5-5:medium"].join("\r\n");
    expect(claudeInputDraft(working("❯"), null)).toBe(false);
    expect(claudeInputEmpty(working("❯"), null)).toBe(true);
    expect(claudeInputDraft(working("❯ still typing"), null)).toBe(true);
    expect(claudeInputBoxText(working("❯ still typing"))).toBe("❯ still typing");
    expect(claudeInputDraft(["─ not a rule ─", "❯", rule].join("\r\n"), null)).toBe(true);
  });

  test("the box a refusal shows: its rows as plain text, nothing when it cannot be read whole", () => {
    const rule = "\u2500".repeat(60);
    expect(claudeInputBoxText([rule, "\u001b[2m! ls\u001b[0m", rule].join("\r\n"))).toBe("! ls");
    expect(claudeInputBoxText([rule, "❯ first line", "  second line", rule].join("\r\n"))).toBe("❯ first line\n  second line");
    expect(claudeInputBoxText(["  more of a tall draft", rule, "  footer"].join("\r\n"))).toBe("");
    expect(claudeInputBoxText("no box here")).toBe("");
    expect(claudeInputBoxText([rule, `❯ ${"x".repeat(300)}`, rule].join("\r\n"))).toBe(`❯ ${"x".repeat(198)}…`);
  });

  test("a viewport's colors count only when it is verified to show the live screen", () => {
    const live = screen("❯ \u001b[2mrun the tests\u001b[0m").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    const colors = screen("❯ \u001b[2mrun the tests\u001b[0m");
    const bottom = { offset_from_bottom: 0 };
    expect(viewportShowsLive(bottom, bottom, colors, live, live)).toBe(true);
    expect(viewportShowsLive({ offset_from_bottom: 12 }, bottom, colors, live, live)).toBe(false);
    expect(viewportShowsLive(bottom, { offset_from_bottom: 3 }, colors, live, live)).toBe(false);
    expect(viewportShowsLive({ offset_from_bottom: 12 }, null, colors, live, live)).toBe(false);
    expect(viewportShowsLive(null, { offset_from_bottom: 12 }, colors, live, live)).toBe(false);
    expect(viewportShowsLive(bottom, null, colors, live, live)).toBe(false);
    // no scroll from herdr at all: the viewport's whole text must be the live screen's
    expect(viewportShowsLive(null, null, colors, live, live)).toBe(true);
    expect(viewportShowsLive(null, null, "● older output\r\n" + colors, live, live)).toBe(false);
    expect(viewportShowsLive(bottom, bottom, colors, live.replace("run the tests", "run the test"), live)).toBe(false);
  });

  test("without scroll from herdr, Claude's box counts from its top rule down when the reads lay out older rows apart (#4321)", () => {
    const box = screen("❯ \u001b[2mrun the tests\u001b[0m");
    // the colored read and the text read put the rows above the box a row apart after a redraw, the same height
    const colors = ["  - a caption row", "❯ an older prompt", box].join("\r\n");
    const live = ["    a caption row:", "", box.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")].join("\r\n");
    expect(claudeBoxRows(live)).not.toBeNull();
    expect(viewportShowsLive(null, null, colors, live, live)).toBe(false);
    expect(viewportShowsLive(null, null, colors, live, live, claudeBoxRows(live))).toBe(true);
    // a different height is another view, and a different box is another box
    expect(viewportShowsLive(null, null, "● older output\r\n" + colors, live, live, claudeBoxRows(live))).toBe(false);
    expect(viewportShowsLive(null, null, colors.replace("run the tests", "run the test"), live, live, claudeBoxRows(live))).toBe(false);
    // the box's top rule is compared too: a named session's rule on one read only is another box
    const rule = "\u2500".repeat(10);
    const named = colors.replace(rule, "\u2500\u2500 main " + "\u2500".repeat(4));
    expect(named).not.toBe(colors);
    expect(viewportShowsLive(null, null, named, live, live, claudeBoxRows(live))).toBe(false);
  });

  test("the history's last rows lend their colors only when they are the unchanged live screen, colors included", () => {
    const live = screen("❯ \u001b[2mrun the tests\u001b[0m").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    const colors = screen("❯ \u001b[2mrun the tests\u001b[0m");
    expect(historyEndShowsLive(colors, colors, [live, live])).toBe(true);
    expect(historyEndShowsLive("● older output\r\n" + colors, "● older output\r\n" + colors, [live, live])).toBe(false);
    const changed = live.replace("run the tests", "run the test");
    expect(historyEndShowsLive(colors, colors, [changed, live])).toBe(false);
    expect(historyEndShowsLive(colors, colors, [live, changed])).toBe(false);
    expect(historyEndShowsLive(colors, colors, [])).toBe(false);
    // the suggestion accepted with Tab between the colored reads: the same words, typed now
    const typed = screen("❯ run the tests");
    expect(historyEndShowsLive(colors, typed, [live, live])).toBe(false);
    expect(historyEndShowsLive(typed, colors, [live, live])).toBe(false);
    expect(historyEndShowsLive(live, live, [live, live])).toBe(false);
  });

  test("bash mode, a box clipped by the pane, or a viewport that is not the live box hold a pending message", () => {
    const draft = (ansi: string, live = ansi.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")) => claudeInputDraft(live, ansi);
    // the Enter after a paste would run it as a command
    expect(draft(screen("! "))).toBe(true);
    expect(draft(screen("! echo unfinished"))).toBe(true);
    expect(draft(["  more of the draft", "  its last line", RULE, "  footer"].join("\r\n"))).toBe(true);
    const live = screen("❯\u00a0half typed").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    expect(claudeInputDraft(live, "\u001b[0m● earlier output\r\n" + "more of it")).toBe(true);
    expect(claudeInputDraft(live, screen("❯ \u001b[2mhalf typed\u001b[0m".replace("half typed", "an old suggestion")))).toBe(true);
    const grey = screen("❯ \u001b[2mrun the tests\u001b[0m");
    expect(claudeInputDraft(grey.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, ""), null)).toBe(true);
    expect(claudeInputDraft(screen("❯\u00a0").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, ""), null)).toBe(false);
    const empty = screen("❯\u00a0").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    expect(claudeInputDraft(empty, screen("❯ an old draft"))).toBe(false);
  });

  test("keeps every typed space in the draft offered for clearing", () => {
    const live = screen("❯  hello ");
    expect(claudeClearableDraft(live, live)).toBe(" hello ");
    const nonbreaking = screen("❯\u00a0hello\u00a0");
    expect(claudeClearableDraft(nonbreaking, nonbreaking)).toBe("hello\u00a0");
  });

  test("offers no clearing when the live row gained a space after its color read", () => {
    expect(claudeClearableDraft(screen("❯ hello "), screen("❯ hello"))).toBeNull();
  });

  test("the chat offers to clear only a typed draft on the box's one row, read with verified colors", () => {
    const clearable = (ansi: string, live = ansi.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")) => claudeClearableDraft(live, ansi);
    expect(clearable(screen("❯ ㅔ"))).toBe("ㅔ");
    expect(clearable(screen("❯ half typed "))).toBe("half typed ");
    expect(clearable(screen("❯ \u001b[7mr\u001b[27mun"))).toBe("run");
    expect(clearable(screen("❯ \u001b[2mrun the tests\u001b[0m"))).toBeNull();
    expect(clearable(screen("❯ "))).toBeNull();
    // ctrl+k and ctrl+u edit one screen row: a draft on two, wrapped or not, stays the user's to clear
    expect(clearable(screen("❯ first line", "  second line\r\n" + RULE))).toBeNull();
    // bash mode takes a Backspace of its own, and a placeholder stands for more than it shows
    expect(clearable(screen("! echo unfinished"))).toBeNull();
    expect(clearable(screen("❯ [Pasted text #1 +12 lines]"))).toBeNull();
    expect(clearable(["  more of the draft", RULE, "  footer"].join("\r\n"))).toBeNull();
    expect(claudeClearableDraft(screen("❯ half typed").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, ""), null)).toBeNull();
  });

  test("a box holding the chat's own last message is Claude's restored copy, everything else is not", () => {
    const restored = (ansi: string, sent: string | null, live = ansi.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")) => claudeRestoredDraft(live, ansi, sent);
    // the copy Claude puts back on a cancel is typed text: the same words, whitespace aside
    expect(restored(screen("❯ run the tests"), "run the tests")).toBe("run the tests");
    expect(restored(screen("❯\u00a0run\u00a0the\u00a0tests"), "run the tests")).toBe("run the tests");
    // a long message wraps onto rows indented two spaces; joined back they are the sent text
    expect(restored(screen("❯ a longer message that wrapped onto", "  its second row\r\n" + RULE), "a longer message that wrapped onto its second row")).toBe("a longer message that wrapped onto its second row");
    expect(restored(screen("❯ a longer message that wrapped in its mid", "  dle word\r\n" + RULE), "a longer message that wrapped in its middle word")).toBe("a longer message that wrapped in its middle word");
    expect(restored(screen("❯ run the tests edited"), "run the tests")).toBeNull();
    const started = performance.now();
    expect(restored(screen("\u276f x", "\r\n".repeat(30) + RULE), `x${" ".repeat(30)}y`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
    // so are spaces taken out or put in: two Esc presses would erase that edit
    expect(restored(screen("❯ runthe tests"), "run the tests")).toBeNull();
    expect(restored(screen("❯ run  the tests"), "run the tests")).toBeNull();
    expect(restored(screen("❯ other words"), "run the tests")).toBeNull();
    expect(restored(screen("❯ \u001b[2mrun the tests\u001b[0m"), "run the tests")).toBeNull();
    expect(restored(screen("❯\u00a0"), "run the tests")).toBeNull();
    expect(restored(screen("! run the tests"), "run the tests")).toBeNull();
    expect(restored(screen("❯ [Pasted text #1 +12 lines]"), "[Pasted text #1 +12 lines]")).toBeNull();
    const live = screen("❯ run the tests").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "");
    expect(claudeRestoredDraft(live, null, "run the tests")).toBeNull();
    expect(restored(screen("❯ run the tests"), null)).toBeNull();
    expect(restored(screen("❯ run the tests"), "  ")).toBeNull();
  });

  test("remembers what the chat last sent a pane", () => {
    noteSubmitted("p_sent", "run the tests");
    expect(lastChatSubmitted("p_sent")).toBe("run the tests");
    expect(lastChatSubmitted("p_nothing")).toBeNull();
    noteSubmitted("p_sent", "another");
    expect(lastChatSubmitted("p_sent")).toBe("another");
  });
});

describe("the fallback card for a blocked pane no reader knows", () => {
  test("offers a numbered menu at the screen's end as options answered by their number", () => {
    const prompt = parseFallbackPrompt("gjc", `
 Apply these 3 file changes?
 apps/web/src/a.ts, apps/web/src/b.ts, apps/web/src/c.ts

 › 1. Apply all
   2. Review each
   3. Discard

 ↵ choose · esc back
`);
    expect(prompt.kind).toBe("menu");
    expect(prompt.fallback).toBe(true);
    expect(prompt.question).toBe("Apply these 3 file changes?");
    expect(prompt.body).toBe("apps/web/src/a.ts, apps/web/src/b.ts, apps/web/src/c.ts");
    expect(labels(prompt)).toEqual(["Apply all", "Review each", "Discard", "Enter", "Esc"]);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ text: "3" }]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ text: "1" }]);
    expect(() => answerKeys(prompt, { custom_text: "no" })).toThrow();
  });

  test("offers Enter and Esc after the rows, for a program that reads a whole line", () => {
    const prompt = parseFallbackPrompt("gjc", "Pick a profile:\n1. Work\n2. Home\n\nEnter a number >\n");
    expect(labels(prompt)).toEqual(["Work", "Home", "Enter", "Esc"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ text: "2" }]);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 3 })).toEqual([{ keys: ["esc"] }]);
  });

  test("reads GJC's unnumbered selection rows and answers with cursor navigation", () => {
    // gjc v0.18.7's custom-provider selector: active row uses the navigation cursor, other rows
    // start with two spaces, and the footer names Up/Down, Enter, and Esc.
    const compatibility = (selected: 0 | 1) => `
Step 1: Compatibility

${selected === 0 ? "❯" : " "} OpenAI-compatible
${selected === 1 ? "❯" : " "} Anthropic-compatible
[↑↓ to navigate, Enter to select, Esc to cancel]
`;
    const prompt = parseFallbackPrompt("gjc", compatibility(0));
    expect(prompt.kind).toBe("menu");
    expect(prompt.fallback).toBe(true);
    expect(labels(prompt)).toEqual(["OpenAI-compatible", "Anthropic-compatible", "Esc"]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["esc"] }]);
    expect(parseFallbackPrompt("gjc", compatibility(1)).id).toBe(prompt.id);
    expect(parseFallbackPrompt("gjc", compatibility(1).replace("Anthropic-compatible", "Local endpoint")).id).not.toBe(prompt.id);

    const selectedSecond = parseFallbackPrompt("gjc", `
Step 4: Credential source

  Environment variable
❯ Paste API key
[↑↓ to navigate, Enter to select, Esc to go back]
`);
    expect(labels(selectedSecond)).toEqual(["Environment variable", "Paste API key", "Esc"]);
    expect(answerKeys(selectedSecond, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
  });

  test("reads GJC's standard and outlined question selectors", () => {
    for (const footer of [
      "up/down navigate  enter select  esc cancel",
      "up/down navigate  enter select  ←/→ question  esc cancel",
      "↑/↓ select  enter  esc  PgUp/PgDn/Ctrl+u/d: question · Wheel: transcript",
      "↑/↓ select  enter  ←/→ question  esc  PgUp/PgDn/Ctrl+u/d: question · Wheel: transcript",
    ]) {
      const screen = `Choose an approach\n\n──────────────\n│❯ First     │\n│  Second    │\n──────────────\n\n${footer}\n\n──────────────\n`;
      const prompt = parseFallbackPrompt("gjc", screen);
      expect(labels(prompt)).toEqual(["First", "Second", "Esc"]);
      expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
      expect(labels(parseFallbackPrompt("gjc", screen.replace("│  Second    │", "│  (1/12)    │")))).not.toContain("First");
      expect(labels(parseFallbackPrompt("gjc", `${screen}\n❯ message input\n`))).not.toContain("First");
    }
  });

  test("reads GJC Nerd Font question cursors without exposing transcript summaries as choices", () => {
    const dialog = `──────────────

Use read-only checks.

Which approach?

──────────────
│ Inspect now (Recommended) │
│  Clarify scope first       │
│  Other (type your own)     │
──────────────

 ↑/↓ select  enter  esc  PgUp/PgDn/Ctrl+u/d: question · Wheel: transcript

──────────────
`;
    const screen = `Earlier question summary\n├─  Inspect now\n└─  Clarify scope first\n\nWorking…\n${dialog}`;
    const prompt = parseFallbackPrompt("gjc", screen);
    expect(labels(prompt)).toEqual(["Inspect now (Recommended)", "Clarify scope first", "Other (type your own)", "Esc"]);
    expect(prompt.question).toBe("Which approach?");
    expect(prompt.body).toBe("Use read-only checks.");
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
    const moved = parseFallbackPrompt("gjc", screen.replace("│ Inspect", "│  Inspect").replace("│  Clarify", "│ Clarify"));
    expect(moved.id).toBe(prompt.id);
    expect(answerKeys(moved, { option_index: 0 })).toEqual([{ keys: ["up"] }, { keys: ["enter"] }]);
    expect(labels(parseFallbackPrompt("claude", screen))).toEqual(["↑", "↓", "Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", screen.replace("│ Inspect", "│  Inspect")))).toEqual(["↑", "↓", "Enter", "Esc"]);
  });

  test("does not infer GJC choices without the exact footer, a selected row, or the GJC agent", () => {
    const footer = "[↑↓ to navigate, Enter to select, Esc to cancel]";
    const generic = ["↑", "↓", "Enter", "Esc"];
    expect(labels(parseFallbackPrompt("gjc", `Pick one:\n\nAlpha\nBeta\n${footer}\n`))).toEqual(generic);
    expect(labels(parseFallbackPrompt("gjc", `Pick one:\n❯ Alpha\n  Beta\n${footer}\n`))).toEqual(generic);
    expect(labels(parseFallbackPrompt("gjc", `Pick one:\n❯ Alpha\n  Beta\n↑/↓ to move · Enter to choose · Esc to cancel\n`))).toEqual(generic);
    expect(labels(parseFallbackPrompt("claude", `Pick one:\n\n❯ Alpha\n  Beta\n${footer}\n`))).toEqual(generic);
  });

  test("hashes a framed GJC question without the transcript or ticking status above it (#1020)", () => {
    const dialog = "──────────────\n\nUse staging only.\n\nWhich approach?\n\n──────────────\n│❯ First     │\n│  Second    │\n──────────────\n\nup/down navigate  enter select  esc cancel\n\n──────────────\n";
    const first = parseFallbackPrompt("gjc", `Earlier output\n◷ 12h23m\n${dialog}`);
    const later = parseFallbackPrompt("gjc", `New output\n◷ 12h24m\n${dialog}`);
    expect(later.id).toBe(first.id);
    for (let width = 14; width <= 70; width++) {
      const framed = dialog.replaceAll("─".repeat(14), "─".repeat(width));
      const before = parseFallbackPrompt("gjc", `Earlier output 9\n◷ 12h9m\n${framed}`);
      expect(parseFallbackPrompt("gjc", `New output 10\n◷ 12h10m\n${framed}`).id, String(width)).toBe(before.id);
      expect(parseFallbackPrompt("gjc", framed.replace("approach", "workspace")).id, String(width)).not.toBe(before.id);
    }
    expect(first.question).toBe("Which approach?");
    expect(first.body).toBe("Use staging only.");
    expect(parseFallbackPrompt("gjc", dialog.replace("Use staging only.", "Use production.")).id).not.toBe(first.id);
    expect(parseFallbackPrompt("gjc", dialog.replace("Which approach?", "Delete everything?")).id).not.toBe(first.id);
    expect(parseFallbackPrompt("gjc", dialog.replace("Second", "Remove")).id).not.toBe(first.id);
    expect(parseFallbackPrompt("gjc", dialog.replace("│❯ First     │", "│  First     │").replace("│  Second    │", "│❯ Second    │")).id).toBe(first.id);
  });

  test("keeps approval details above a padded Markdown rule in a framed GJC title", () => {
    const dialog = (target: string) => `──────────────\n\n Delete ${target}.\n\n ────────── \n\n Proceed?\n\n❯ Yes\n  No\n\nup/down navigate  enter select  esc cancel\n\n──────────────\n`;
    const staging = parseFallbackPrompt("gjc", dialog("staging"));
    expect(staging.body).toBe("Delete staging.");
    expect(parseFallbackPrompt("gjc", dialog("production")).id).not.toBe(staging.id);
  });

  test("keeps the full GJC screen when a matching outer frame is absent", () => {
    for (const close of ["", "────"]) {
      const screen = (target: string) => `Delete ${target}.\n──────────────\n\nProceed?\n\n❯ Yes\n  No\n\nup/down navigate  enter select  esc cancel\n\n${close}\n`;
      expect(parseFallbackPrompt("gjc", screen("production")).id).not.toBe(parseFallbackPrompt("gjc", screen("staging")).id);
    }
  });

  test("titles a GJC selector with its own heading, not an earlier question on the screen", () => {
    const prompt = parseFallbackPrompt("gjc", "Delete your project?\nDone, it is kept.\n\nChoose a provider\n\n❯ Alpha\n  Beta\n[↑↓ to navigate, Enter to select, Esc to cancel]\n");
    expect(prompt.question).toBe("Choose a provider");
    expect(labels(prompt)).toEqual(["Alpha", "Beta", "Esc"]);
    expect(parseFallbackPrompt("gjc", "Earlier text\n\nWhich one?\nPick the safe one\n\n❯ Alpha\n  Beta\n[↑↓ to navigate, Enter to select, Esc to cancel]\n").question).toBe("Which one?");
  });

  test("answers a GJC selector whose labels start with numbers by moving, never by typing a number", () => {
    const prompt = parseFallbackPrompt("gjc", "Choose an approach\n\n❯ 1. Keep branch\n  2. Delete branch\nup/down navigate  enter select  esc cancel\n");
    expect(labels(prompt)).toEqual(["1. Keep branch", "2. Delete branch", "Esc"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  });

  test("joins the lines the last row wraps onto into its label", () => {
    const prompt = parseFallbackPrompt("gjc", "Trust this folder?\n\n❯ 1. No, exit\n  2. Yes, trust folder and\n     allow all commands without asking\n\n Enter to confirm\n");
    expect(labels(prompt)).toEqual(["No, exit", "Yes, trust folder and allow all commands without asking", "Enter", "Esc"]);
  });

  test("reads no menu when the last row's wrapped label ends in its own letter key", () => {
    const prompt = parseFallbackPrompt("gjc", "Access?\n1. Read only\n2. Full access, every file and\n   command (f)\n\nEnter to select\n");
    expect(labels(prompt)).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Access?\n1. Cancel\n2. Full access (f)\n   Allows writing to every file\n\nType f, then Enter\n"))).toEqual(["Enter", "Esc"]);
  });

  test("takes the last line for a hint only when it names a way to choose", () => {
    const menu = (hint: string) => labels(parseFallbackPrompt("gjc", `Pick one:\n1. Alpha\n2. Beta\n\n${hint}\n`));
    // a plain Enter or Press asks for something else: a digit typed there is no answer
    for (const hint of ["Enter recovery code", "Enter your password", "Enter your phone number", "Press any key", "Enter to continue"]) {
      expect(menu(hint)).toEqual(["Enter", "Esc"]);
    }
    expect(labels(parseFallbackPrompt("gjc", "1. A\n2. B\nEnter recovery code\n"))).toEqual(["Enter", "Esc"]);
    for (const hint of ["Enter to select", "↵ choose · esc back", "Enter to confirm · Esc to cancel", "Enter a number", "Type 1-2", "↑/↓ to move", "Tab/arrows to navigate"]) {
      expect(menu(hint)).toEqual(["Alpha", "Beta", "Enter", "Esc"]);
    }
  });

  test("reads no menu unless its hint is the screen's last line, with only the last row's wrap above it", () => {
    // a new prompt under the hint takes what is typed now: a digit there is no menu answer
    expect(labels(parseFallbackPrompt("gjc", "Pick:\n1. Read only\n2. Full access\nEnter to select\nEnter recovery code ABCD\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Pick:\n1. Read only\n2. Full access\n\nEnter to select\nWaiting for the token\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Pick:\n  1. Read only\n  2. Full access\n  Saved.\nEnter to select\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Done:\n1. Read settings\n2. Load profiles\n   Profiles loaded\n   Enter to continue\nEnter recovery code ABCD\n"))).toEqual(["Enter", "Esc"]);
    // nor an input field there, or more output than a wrapped label
    expect(labels(parseFallbackPrompt("gjc", "Done:\n1. Load configuration\n2. Connect to account\n   Authentication required\n   Password:\nEnter password and press Enter\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Done:\n1. Load configuration\n2. Connect to account\n   Connected to example.com\n   Authentication required\n   Waiting\nEnter to continue\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Access?\n1. Cancel\n2. Allow access to the\n   selected account number only\n\nEnter to select\n"))).toEqual(["Cancel", "Allow access to the selected account number only", "Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Where?\n1. Here\n2. Allow the agent to\n   choose a directory\n\nEnter to select\n"))).toEqual(["Here", "Allow the agent to choose a directory", "Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Retry?\n1. Never\n2. Retry with a maximum\n   attempt count: 3\n\nEnter to select\n"))).toEqual(["Never", "Retry with a maximum attempt count: 3", "Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Pick a profile:\n1. Work\n2. Home\n   Enter a number >\n"))).toEqual(["Work", "Home", "Enter", "Esc"]);
  });

  test("keeps a wrapped label on its own row, since each row starts with its number", () => {
    const prompt = parseFallbackPrompt("gjc", "Trust this folder?\n\n❯ 1. No, exit and keep this folder\n     untrusted\n  2. Yes, trust folder\n  3. Yes, trust and allow hooks\n\n Enter to confirm\n");
    expect(labels(prompt)).toEqual(["No, exit and keep this folder untrusted", "Yes, trust folder", "Yes, trust and allow hooks", "Enter", "Esc"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ text: "2" }]);
  });

  test("guesses no options for an unnumbered menu, offering the keys its hint names", () => {
    const prompt = parseFallbackPrompt("claude", "Continue?\n\n  Yes\n❯ No\n  Later\n\n ↑/↓ to move · Enter to choose\n");
    expect(prompt.title).toBe("Waiting for input");
    expect(prompt.question).toBe("Continue?");
    expect(labels(prompt)).toEqual(["↑", "↓", "Enter", "Esc"]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }]);
  });

  test("reads no menu once a new prompt or input box follows it", () => {
    const done = parseFallbackPrompt("claude", "Pick one\n\n  1. Deny\n❯ 2. Allow\n\n● Done.\n❯ \n");
    expect(labels(done)).toEqual(["Enter", "Esc"]);
    const quoted = parseFallbackPrompt("claude", "> quoted example\n❯ Deny\n  Allow all\n");
    expect(labels(quoted)).toEqual(["Enter", "Esc"]);
  });

  test("reads a numbered list as no menu without a hint to choose, or before an input field", () => {
    expect(labels(parseFallbackPrompt("gjc", "My plan:\n\n1. Inspect files\n2. Remove backups\n\nPassword:\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Pick:\n1. A\n2. B\nEnter a number\nChoice: 2\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Access?\n1. Read only (r)\n2. Full access (f)\nType r or f, then Enter\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("gjc", "Pick\n1. One\n❯ \n2. Two\nEnter to select\n"))).toEqual(["Enter", "Esc"]);
  });

  test("offers no letters or arrows for an input box, a quote or a word", () => {
    expect(labels(parseFallbackPrompt("claude", 'The installer prints "Overwrite? (y/n)".\n❯ \n'))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("claude", "Done.\n❯ Explain why the installer asks (y/n)\n"))).toEqual(["Enter", "Esc"]);
    expect(labels(parseFallbackPrompt("claude", "Use arrow functions in the patch.\nArrowhead metadata loaded\n"))).toEqual(["Enter", "Esc"]);
  });

  test("without a menu, shows the screen's last lines and offers Enter and Esc", () => {
    const prompt = parseFallbackPrompt("codex", "Working on it\n\nPress any key to review the diff (q to quit)\n");
    expect(prompt.title).toBe("Waiting for input");
    expect(prompt.question).toBe("Press any key to review the diff (q to quit)");
    expect(prompt.body).toContain("Working on it");
    expect(labels(prompt)).toEqual(["Enter", "Esc"]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["esc"] }]);
  });

  test("offers a (y/n) question at the screen's end as Yes and No, typing the letter alone", () => {
    const prompt = parseFallbackPrompt("gjc", " config.json already exists.\n Overwrite it? (y/n)\n Press Enter to keep it, or Esc to abort\n");
    expect(prompt.question).toBe("Overwrite it? (y/n)");
    expect(labels(prompt)).toEqual(["Yes (y)", "No (n)", "Enter", "Esc"]);
    expect(prompt.own_text).toEqual({ title: { key: "Waiting for input" }, labels: { 0: { key: "Yes (y)" }, 1: { key: "No (n)" } } });
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ text: "y" }]);
    expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ text: "n" }]);
    expect(labels(parseFallbackPrompt("gjc", "Delete the branch? [Y/n] "))).toEqual(["Yes (y)", "No (n)", "Enter", "Esc"]);
  });

  test("offers no letters for a (y/n) only mentioned above the prompt", () => {
    const prompt = parseFallbackPrompt("codex", 'The installer prints "Overwrite config? (y/n)".\nIt then exits.\n\n› Ask Codex to do anything\n  100% context left\n');
    expect(labels(prompt)).toEqual(["Enter", "Esc"]);
  });

  test("takes the question from the line that asks it, not the hint below", () => {
    const prompt = parseFallbackPrompt("gjc", "Found 3 stale caches.\nClear them now?\nPress Enter to continue, Esc to skip\n");
    expect(prompt.question).toBe("Clear them now?");
    expect(prompt.body).toBe("Found 3 stale caches.\nPress Enter to continue, Esc to skip");
    expect(labels(prompt)).toEqual(["Enter", "Esc"]);
  });

  test("gives the same id to the same screen, and another to a changed one", () => {
    const screen = "Pick\n\n❯ 1. One\n  2. Two\n\n Enter to select\n";
    expect(parseFallbackPrompt("omo", screen).id).toBe(parseFallbackPrompt("omo", screen).id);
    expect(parseFallbackPrompt("omo", screen.replace("Two", "Three")).id).not.toBe(parseFallbackPrompt("omo", screen).id);
    const context = (command: string) => [`$ ${command}`, ...Array.from({ length: 14 }, (_, i) => `line ${i}`), "Run it?", "", "❯ 1. Yes", "  2. No", "", " Enter to select"].join("\n");
    expect(parseFallbackPrompt("gjc", context("rm -rf important")).id).not.toBe(parseFallbackPrompt("gjc", context("rm safe.tmp")).id);
    const keys = (command: string) => [`$ ${command}`, ...Array.from({ length: 18 }, (_, i) => `line ${i}`), "Proceed? (y/n)"].join("\n");
    expect(parseFallbackPrompt("gjc", keys("rm -rf important")).id).not.toBe(parseFallbackPrompt("gjc", keys("rm safe.tmp")).id);
    const footer = (end: string) => `Pick\n\n❯ 1. One\n  2. Two\n\n ${end}\n`;
    expect(parseFallbackPrompt("gjc", footer("Enter to select")).id).not.toBe(parseFallbackPrompt("gjc", footer("Enter to select · done")).id);
  });

  const underWorkingLine = (working: string, cursor = 0) => [
    working, "", "Run the tests?", "",
    ...["Yes", "No"].map((label, index) => `${index === cursor ? "❯" : " "} ${index + 1}. ${label}`),
    "", "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ].join("\n");
  const idOf = (screen: string) => parseFallbackPrompt("claude", screen).id;

  test("keeps its id while only Claude's working line ticks (#377)", () => {
    // the spinner, the time and the token count move on every second; the prompt does not
    const first = parseFallbackPrompt("claude", underWorkingLine("✢ Tempering… (1m 55s · ↓ 10.0k tokens)"));
    expect(idOf(underWorkingLine("✻ Tempering… (1m 58s · ↓ 10.4k tokens)"))).toBe(first.id);
    expect(idOf(underWorkingLine("· Tempering… (2h 3m 1s · ↑ 1,204 tokens)"))).toBe(first.id);
    expect(idOf(underWorkingLine("* Running the tests… (5s · ↓ 12 tokens · esc to interrupt)"))).toBe(idOf(underWorkingLine("✶ Running the tests… (9s · ↓ 3.1k tokens · esc to interrupt)")));
    expect(first.body).toBe("✢ Tempering… (1m 55s · ↓ 10.0k tokens)");
    const checking = idOf(underWorkingLine("✢ Checking… (9s · ↓ 9 tokens)"));
    expect(idOf(underWorkingLine("✶ Checking… (10s · ↓ 19 tokens)"))).toBe(checking);
    expect(idOf(underWorkingLine("✢ Building… (9s · ↓ 9 tokens)"))).not.toBe(checking);
    const keys = (working: string) => ["Apply the migration to the staging database", working, "Proceed? (y/n)"].join("\n");
    expect(idOf(keys("✢ Tempering… (5s · ↓ 1.0k tokens)"))).toBe(idOf(keys("✶ Tempering… (9s · ↓ 1.3k tokens)")));
    const asked = (working: string) => ["Pick one", "", "❯ 1. One", "  2. Two", working, "Enter to select"].join("\n");
    expect(idOf(asked("✢ Tempering… (5s · ↓ 1.0k tokens)"))).toBe(idOf(asked("✶ Tempering… (9s · ↓ 1.3k tokens)")));
  });

  test("keeps its id while only omp's status row ticks (#3412, #3413)", () => {
    // omp's status row under its panel, as omp 18.12.6 draws it: spinner, elapsed time, then the model, folder and context
    const row = (lead: string, model = "Ask fixture") => ` ${lead} · ⬢ ${model} · 🗑 …PsA/home/fixture · ◫ 5.7%/131K ⟲`;
    const underStatus = (status: string, cursor = 0) => [
      "Run the tests?", "",
      ...["Yes", "No"].map((label, index) => `${index === cursor ? "❯" : " "} ${index + 1}. ${label}`),
      "", "Enter to select · ↑/↓ to navigate · Esc to cancel", "", status,
    ].join("\n");
    const ompId = (screen: string) => parseFallbackPrompt("omp", screen).id;
    // the spinner and the elapsed time move every second; the question does not
    const initial = underStatus(row("⠋ 6m 0s"));
    const id = ompId(initial);
    for (const tick of ["⠙ 6m 1s", "⠋ 6m 9s", "⠙ 6m 10s", "⠙ 6m 59s"]) expect(ompId(underStatus(row(tick)))).toBe(id);
    expect(ompId(initial.replace("Run the tests?", "Run the build?"))).not.toBe(id);
    expect(ompId(underStatus(row("⠸ 1h 2m 3s")))).toBe(ompId(underStatus(row("⠋ 0s"))));
    expect(id).not.toBe(ompId(underStatus(row("⠋ 6m 0s"), 1)));
    expect(id).not.toBe(ompId(underStatus(row("⠋ 6m 0s", "Other model"))));
    // only the last line is omp's status row: one shaped like it inside the question is read as written
    const asking = (line: string) => [line, "", "❯ 1. Yes", "  2. No", "", "Enter to select · ↑/↓ to navigate · Esc to cancel"].join("\n");
    expect(ompId(asking(row("⠋ 1m 0s")))).not.toBe(ompId(asking(row("⠋ 2m 0s"))));
    const echoed = (status: string) => [status, "", "❯ 1. Yes", "  2. No", "", "Enter to select · ↑/↓ to navigate · Esc to cancel", "", status].join("\n");
    expect(ompId(echoed(row("⠋ 1m 0s")))).not.toBe(ompId(echoed(row("⠋ 2m 0s"))));
    // every status-line preset omp draws, as the repo's fixtures hold them: the spinner and time tick, the rest stays (#3416)
    const presets: [string, string, string][] = [
      ["unicode", " ⠸ 0s > ⬢ Approval fixture > 📁 …/cwd ▶──6%──╎─┃─", " ⠹ 1s > ⬢ Approval fixture > 📁 …/cwd ▶──6%──╎─┃─"],
      ["ascii", " / 0s > [M] Approval fixture > [D] …/cwd >--6%----:--|-", " - 1s > [M] Approval fixture > [D] …/cwd >--6%----:--|-"],
      ["nerd", "  ⠴ 0s   Approval fixture   …/cwd ──6%──", "  ⠦ 1m 2s   Approval fixture   …/cwd ──6%──"],
      ["box", "╭── ⠸ 1s > ⬢ Shape fixture > 🗑 …/cwd ▶──6%──", "╭── ⠹ 2s > ⬢ Shape fixture > 🗑 …/cwd ▶──6%──"],
    ];
    for (const [name, before, after] of presets) {
      expect(ompId(underStatus(before)), name).toBe(ompId(underStatus(after)));
      expect(ompId(underStatus(before)), name).not.toBe(ompId(underStatus(before.replace(/(Approval|Shape) fixture/, "Other model"))));
    }
    // the default preset with the user's context segment turned off: a braille frame and a time still tick, with no gauge
    const bare = (lead: string) => ` ${lead} · ⬢ Ask fixture · 🗑 …/home/fixture`;
    expect(ompId(underStatus(bare("⠋ 6m 0s")))).toBe(ompId(underStatus(bare("⠙ 6m 1s"))));
    expect(ompId(underStatus(bare("⠋ 6m 0s")))).not.toBe(ompId(underStatus(bare("⠋ 6m 0s").replace("Ask fixture", "Other model"))));
    for (const [before, after] of [["- 5s delay before production?", "- 30s delay before production?"], ["| 5s timeout", "| 30s timeout"]]) {
      expect(ompId(underStatus(before!)), before).not.toBe(ompId(underStatus(after!)));
    }
  });

  test("makes another card of anything else that changed, on a working line too", () => {
    const working = "✢ Tempering… (5s · ↓ 1.0k tokens)";
    expect(idOf(underWorkingLine("✢ Deleting staging… (5s · ↓ 1.0k tokens)"))).not.toBe(idOf(underWorkingLine("✢ Deleting production… (5s · ↓ 1.0k tokens)")));
    // the row the cursor is on: Enter would pick another one
    expect(idOf(underWorkingLine(working, 0))).not.toBe(idOf(underWorkingLine(working, 1)));
    expect(idOf(underWorkingLine(working))).not.toBe(idOf(underWorkingLine("✢ Tempering… (5s · ↓ 1.0k tokens · esc to interrupt)")));
    const keys = (target: string, time: string) => [`Delete ${target}`, ...Array.from({ length: 15 }, (_, i) => `detail ${i}`), `✢ Tempering… (${time} · ↓ 1.0k tokens)`, "Proceed? (y/n)"].join("\n");
    expect(idOf(keys("staging", "5s"))).toBe(idOf(keys("staging", "9s")));
    expect(idOf(keys("staging", "5s"))).not.toBe(idOf(keys("production", "9s")));
  });

  test("reads a line that is not known to be Claude's working line to the letter", () => {
    const differ = (one: string, other: string, agent = "claude") =>
      expect(parseFallbackPrompt(agent, underWorkingLine(one)).id).not.toBe(parseFallbackPrompt(agent, underWorkingLine(other)).id);
    differ("$ sleep 30s", "$ sleep 60s");
    differ("Waiting… (30s timeout)", "Waiting… (60s timeout)");
    differ("Tests passed (12s · 3 files)", "Tests passed (13s · 3 files)");
    differ("Tempering… (5s · ↓ 1.0k tokens)", "Tempering… (9s · ↓ 1.0k tokens)");
    differ("✢ Tempering (5s · ↓ 1.0k tokens)", "✢ Tempering (9s · ↓ 1.0k tokens)");
    differ("* Restart service… (5s)", "* Restart service… (300s)");
    differ("✢ Restarting… (5s · downtime)", "✢ Restarting… (300s · downtime)");
    differ("✢ Tempering… (5s · esc to interrupt)", "✢ Tempering… (9s · esc to interrupt)");
    differ("• Restart service (5s · downtime)", "• Restart service (300s · downtime)");
    differ("✢ Purchasing… (5s · 10 tokens)", "✢ Purchasing… (5s · 100000 tokens)");
    differ("• Purchase credits (5s · 10 tokens)", "• Purchase credits (5s · 100000 tokens)");
    differ("Budget: 10.0k tokens", "Budget: 90.0k tokens");
    differ("• Working (12s • esc to interrupt)", "• Working (47s • esc to interrupt)");
    differ("⠋ Thinking... (3s)", "⠹ Thinking... (9s)");
    differ("✢ Tempering… (5s · ↓ 1.0k tokens)", "✻ Tempering… (9s · ↓ 1.3k tokens)", "gjc");
  });

  test("tells the working line from a line that holds its blanked form as text", () => {
    const about = (line: string) => ["Remove this exact line from the fixture?", line, "", "1. Yes", "2. No", "", "Enter a number, or Esc to cancel"].join("\n");
    expect(idOf(about("✢ Tempering… (55s · ↓ 10.0k tokens)"))).not.toBe(idOf(about("* Tempering… (<time> · <tokens>)")));
    expect(idOf(about("✢ Tempering… (55s · ↓ 10.0k tokens · esc to interrupt)"))).not.toBe(idOf(about("* Tempering… (<time> · <tokens> · esc to interrupt)")));
    const moved = (before: string[]) => [...before, "✢ Tempering… (55s · ↓ 10.0k tokens)", "", "1. Yes", "2. No", "", "Enter a number, or Esc to cancel"].join("\n");
    expect(idOf(moved(["Run it?"]))).not.toBe(idOf(moved(["Run it?", "Run it?"])));
  });

  test("keeps the marker of the selected row in the id, whatever the rows look like", () => {
    const rows = (selected: number, on: string, off: string, tail: string) =>
      ["Choose operation", ...["Delete all", "Cancel"].map((label, index) => `${index === selected ? on : off} ${label}${tail}`), "Use ↑/↓ then Enter"].join("\n");
    for (const [on, off, tail] of [
      ["•", "◦", " (5s · irreversible)"],
      ["*", "·", "…"],
      ["*", "·", "… (5s)"],
      ["*", "·", "… (5s · ↓ 1.0k tokens)"],
    ] as const) {
      expect(idOf(rows(0, on, off, tail))).not.toBe(idOf(rows(1, on, off, tail)));
    }
  });
});

describe("Claude's suggestion on a prompt poll", () => {
  async function stalledAnsiHerdr(status: string, run: (reads: string[]) => Promise<void>): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "herdr-prompt-suggestion-"));
    const path = join(root, "herdr.sock");
    const reads: string[] = [];
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => undefined);
      let input = "";
      socket.on("data", (chunk) => {
        input += chunk.toString();
        if (!input.includes("\n")) return;
        const request = JSON.parse(input.split("\n")[0]!) as { id: string; method: string; params: { format?: string } };
        const answer = (result: unknown) => socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
        if (request.method === "session.snapshot") {
          return answer({ snapshot: { panes: [{ pane_id: "p_1", agent: "claude", agent_status: status }], layouts: [] } });
        }
        if (request.method === "pane.process_info") return answer({ process_info: { pane_id: "p_1", foreground_processes: [] } });
        if (request.method !== "pane.read") throw new Error(`unexpected fixture RPC: ${request.method}`);
        reads.push(request.params.format ?? "");
        if (request.params.format === "text") answer({ read: { text: "Done.\n\n────────\n❯ \n────────\n" } });
      });
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    const previous = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = path;
    try { await run(reads); } finally {
      if (previous === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = previous;
      for (const socket of sockets) socket.destroy();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  async function poll(): Promise<{ body: unknown; ms: number }> {
    const url = new URL("http://127.0.0.1/api/pane/prompt?pane_id=p_1");
    const started = Date.now();
    const response = await handlePromptRequest(new Request(url), url);
    return { body: await response!.json(), ms: Date.now() - started };
  }

  test("answers without it once its read is late, rather than waiting on herdr", async () => {
    await stalledAnsiHerdr("idle", async (reads) => {
      const { body, ms } = await poll();
      expect(body).toEqual({ prompt: null, suggestion: null, restored: null });
      expect(reads).toEqual(["text", "ansi"]);
      expect(ms).toBeLessThan(2_500);
    });
  }, 4_000);

  test("is not read while Claude works", async () => {
    await stalledAnsiHerdr("working", async (reads) => {
      const { body, ms } = await poll();
      expect(body).toEqual({ prompt: null, suggestion: null, restored: null });
      expect(reads).toEqual(["text"]);
      expect(ms).toBeLessThan(1_000);
    });
  }, 4_000);
});

describe("gjc's and omp's suggestion on a prompt poll", () => {
  const dim = (text: string) => `\u001b[0m\u001b[38;2;111;71;67m${text}\u001b[0m`;
  // gjc 0.20.0's box (red-claw's dim) and omp 18.18.3's band composer (its dark theme's dim), each holding its grey suggestion
  const SCREENS: Record<string, string> = {
    gjc: ["Done.", "", `╭${"─".repeat(40)}╮`, `│ > ${dim("open the PR")}${" ".repeat(25)} │`, `╰${"─".repeat(40)}╯`, ""].join("\r\n"),
    omp: ["Done.", "", " π > GPT-6.1 Sol > ▶─2%────", `╰─ \u001b[0m\u001b[38;2;95;102;115mopen the PR\u001b[0m`, ""].join("\r\n"),
  };

  async function suggestingHerdr(agent: string, status: string, offset: number | null, run: (reads: string[]) => Promise<void>, after: number | null | "fail" | "stall" = offset, screen = SCREENS[agent]!): Promise<void> {
    const root = mkdtempSync(join(tmpdir(), "herdr-prompt-suggestion-"));
    const path = join(root, "herdr.sock");
    const reads: string[] = [];
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => undefined);
      let input = "";
      socket.on("data", (chunk) => {
        input += chunk.toString();
        if (!input.includes("\n")) return;
        const request = JSON.parse(input.split("\n")[0]!) as { id: string; method: string; params: { format?: string } };
        const answer = (result: unknown) => socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
        const scrollAt = (rows: number | null) => rows === null ? null : { offset_from_bottom: rows, max_offset_from_bottom: 100, viewport_rows: 40 };
        if (request.method === "session.snapshot") {
          return answer({ snapshot: { panes: [{ pane_id: "p_1", agent, agent_status: status, scroll: scrollAt(offset) }], layouts: [] } });
        }
        if (request.method === "pane.get") {
          reads.push("scroll");
          if (after === "stall") return;
          if (after === "fail") return socket.end(`${JSON.stringify({ id: request.id, error: { code: "herdr_unavailable", message: "no answer" } })}\n`);
          return answer({ pane: { pane_id: "p_1", agent, agent_status: status, scroll: scrollAt(after) } });
        }
        if (request.method !== "pane.read") throw new Error(`unexpected fixture RPC: ${request.method}`);
        reads.push(request.params.format ?? "");
        const text = request.params.format === "ansi" ? screen : screen.replace(ANSI_RE, "");
        answer({ read: { text } });
      });
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    const previous = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = path;
    try { await run(reads); } finally {
      if (previous === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = previous;
      for (const socket of sockets) socket.destroy();
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  }

  async function poll(): Promise<unknown> {
    const url = new URL("http://127.0.0.1/api/pane/prompt?pane_id=p_1");
    return (await (await handlePromptRequest(new Request(url), url))!.json());
  }

  test("asks where the viewport is only for a suggestion it would offer: an empty box costs the poll nothing more", async () => {
    const empty = ["Done.", "", `╭${"─".repeat(40)}╮`, `│ > ${" ".repeat(36)} │`, `╰${"─".repeat(40)}╯`, ""].join("\r\n");
    await suggestingHerdr("gjc", "done", 0, async (reads) => {
      expect(await poll()).toEqual({ prompt: null, suggestion: null, restored: null });
      expect(reads.at(-1)).toBe("ansi");
      expect(reads).not.toContain("scroll");
    }, 0, empty);
  });

  test("answers without a suggestion once the look at the viewport is late, rather than waiting on herdr", async () => {
    await suggestingHerdr("omp", "done", 0, async (reads) => {
      const started = Date.now();
      expect(await poll()).toEqual({ prompt: null, suggestion: null, restored: null });
      expect(reads.slice(-2)).toEqual(["ansi", "scroll"]);
      // the look has the suggestion read's own short deadline (SUGGESTION_READ_MS), not herdr's ten seconds
      expect(Date.now() - started).toBeLessThan(2_500);
    }, "stall");
  }, 6_000);

  test("gjc with no status (herdr-core does not know it): its suggestion still; omp with none: not read", async () => {
    await suggestingHerdr("gjc", "unknown", 0, async () => {
      expect(await poll()).toEqual({ prompt: null, suggestion: "open the PR", restored: null });
    });
    await suggestingHerdr("omp", "unknown", 0, async (reads) => {
      expect(await poll()).toEqual({ prompt: null, suggestion: null, restored: null });
      expect(reads).not.toContain("ansi");
    });
  });

  for (const agent of ["gjc", "omp"]) {
    test(`${agent}: the grey words in its empty box, and never a restored send`, async () => {
      for (const offset of [0, null]) {
        await suggestingHerdr(agent, "done", offset, async (reads) => {
          expect(await poll()).toEqual({ prompt: null, suggestion: "open the PR", restored: null });
          expect(reads.slice(-2)).toEqual(["ansi", "scroll"]);
        });
      }
    });

    test(`${agent}: none when the viewport was scrolled into the history while its screen was read, or herdr does not say where it is`, async () => {
      for (const after of [3, "fail"] as const) {
        await suggestingHerdr(agent, "done", 0, async (reads) => {
          expect(await poll()).toEqual({ prompt: null, suggestion: null, restored: null });
          expect(reads.slice(-2)).toEqual(["ansi", "scroll"]);
        }, after);
      }
    });

    test(`${agent}: not read while it works, or while the viewport is scrolled into the history`, async () => {
      for (const [status, offset] of [["working", 0], ["idle", 3]] as const) {
        await suggestingHerdr(agent, status, offset, async (reads) => {
          expect(await poll()).toEqual({ prompt: null, suggestion: null, restored: null });
          expect(reads).not.toContain("ansi");
        });
      }
    });
  }
});

