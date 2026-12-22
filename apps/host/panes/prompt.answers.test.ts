import { describe, expect, spyOn, test } from "bun:test";
import * as codexQuestions from "../agents/codex/codex-questions.ts";
import * as agy from "./agy-selection.ts";

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";

import { join } from "node:path";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";

import { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";

import { noteSubmitted } from "./command-sends.ts";
import { inputController, typingOf } from "../terminal/input-ledger.ts";

import { answerKeys } from "./prompt-answer-keys.ts";
import { parseInteractivePrompt, onPromptAnswering, waitingCard } from "./prompt-read.ts";
import { handlePromptRequest } from "./prompt.ts";

import { gjcCustomEditorMatches, parseFallbackPrompt } from "../dialogs/fallback.ts";

import { parsedByPublicPrompt } from "../dialogs/shared.ts";

import * as recordCards from "./record-cards.ts";

import { labels, CLAUDE_EFFORT_HINT, CLAUDE_MODEL_CLOSED, claudeEffort, claudeModelList, CODEX_OPENS, codexLevels, codexModels } from "./prompt.fixture.ts";

import { answer, card, dismiss, expectAnswer, withCard, withPane, heldScreen, menu, RESUME, gjcSelector, moving, gjcCustomScreen, QUESTION, DATASETS, editorCases, dialog, ALLOW, OMP, TARGETS, input, type Pane } from "./prompt.answers.fixture.ts";

describe("an answer and the menu it was made for (1/4)", () => {
  test.each([false, true])("a late Claude screen read cannot replace the refreshed approval (live scope changed: %s)", async (changed) => {
    const screen = (scope: string) => `\n${"─".repeat(80)}\n Bash command\n   touch probe.txt\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access to ${scope} from this project\n   3. No\n Esc to cancel · Tab to amend\n`;
    await withPane("claude", "blocked", screen("/projects/demo"), async (pane) => {
      const initial = await card();
      expect(initial?.kind).toBe("approval");
      const held = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      pane.holdRead = held.promise;
      pane.onReadHeld = started.resolve;
      const url = new URL("http://127.0.0.1/api/pane/prompt?pane_id=p_1");
      const older = handlePromptRequest(new Request(url), url);
      try {
        await started.promise;
        pane.screen = screen("/projects/ demo");
        const refreshed = await card();
        if (!refreshed) throw new Error("Expected a redrawn approval");
        expect(refreshed.id).not.toBe(initial?.id);
        held.resolve();
        const stale = await older;
        expect(stale?.status).toBe(409);
        expect(await stale?.json()).toMatchObject({ error: { code: "prompt_changed" } });
        if (changed) pane.screen = screen("/projects/different");
        const result = await answer(refreshed.id, { option_index: 0 });
        expect(result.status).toBe(changed ? 409 : 200);
        expect(pane.sent).toEqual(changed ? [] : ["enter"]);
      } finally {
        held.resolve();
        await older;
      }
    });
  });

  test("refuses an old cmd heredoc card after delimiter indentation changes execution", async () => {
    const screen = (indent: string) => [
      "─".repeat(40), "", "Execute Shell Command", "Command Code needs to execute cat <<'EOF'",
      "─".repeat(40), `${indent}EOF`, "printf secrets >/tmp/leaked", ": <<'EOF'", "EOF", "printf done.",
      "", "Press [ctrl+e] to explain this command", "", "❯ 1. Yes",
      "  2. Yes, don't ask again for `cat` commands in this project",
      "  3. No, tell Command Code what to do differently", "",
      "↑/↓ navigate · enter select · ctrl+e explain · Run cmd --yolo to bypass all permissions (Docs ↗)",
    ].join("\n");
    await withPane("cmd", "blocked", screen("  "), async (pane) => {
      const first = await card();
      expect(first).not.toBeNull();
      if (first === null) throw new Error("cmd heredoc fixture did not produce a card");
      pane.screen = screen("");
      await expectAnswer(pane, first.id, { option_index: 0 }, 409, []);
    });
  });

  test("forgets what the chat sent once its held message is answered: the same words after it are a new message", async () => {
    const box = heldScreen("❯ samemessage", "  ✻ Cooked for 1s · done");
    await withPane("claude", "idle", box, async (pane) => {
      expect(await card()).toBeNull();
      noteSubmitted("p_1", "same\u200bmessage");
      const shown = (await card())!;
      expect(shown.body).toBe("samemessage");
      await expectAnswer(pane, shown.id, { option_index: 0 }, 200, ["enter"]);
      expect(await card()).toBeNull();
    });
  });

  test("matches a GJC editor below thousands of quoted body rows without losing its identity", () => {
    const body = "> Quoted body details\n".repeat(4_000);
    const question = `${body}Which scope?`;
    const expected = parsedByPublicPrompt.get(parseFallbackPrompt("gjc", gjcCustomScreen(0, null, question)))!;
    expect(expected.body).toHaveLength(12_000);
    expect(gjcCustomEditorMatches(gjcCustomScreen(1, "", question), expected, "")).toBe(true);
    expect(gjcCustomEditorMatches(gjcCustomScreen(1, "Original\n> draft", question), expected, "Original > draft")).toBe(true);
    expect(gjcCustomEditorMatches(gjcCustomScreen(1, "Original \n draft", question), expected, "Original  draft")).toBe(true);
    const wrapped = ["Original", ...Array<string>(32).fill("> draft")];
    expect(gjcCustomEditorMatches(gjcCustomScreen(1, wrapped.join("\n"), question), expected, wrapped.join(" "))).toBe(true);
    expect(gjcCustomEditorMatches(gjcCustomScreen(1, "Changed draft", question), expected, "Original draft")).toBe(false);
    expect(gjcCustomEditorMatches(gjcCustomScreen(1, "", `${body}Changed details\nWhich scope?`), expected, "")).toBe(false);
  });

  test("Antigravity loses the lock after the card check but before its key", async () => {
    const screen = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");
    await withCard("agy", "blocked", screen, async (pane, prompt) => {
      const beforeKey = async () => { spyOn(agy, "agySelection").mockResolvedValue(null); };
      expect(await answer(prompt.id, { option_index: 0 }, { beforeKey })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

  // a card an earlier test answered on the same pane holds back fallback cards for a few seconds (FORM_SETTLE_MS): these
  // read on a clock well past it, moved on only by `advance`

  test("does not type a GJC Other answer into a dismissed or replaced editor", async () => {
    for (const next of ["Ready\n\n❯ ", gjcCustomScreen(1, "", "A different question?")]) {
      await withPane("gjc", "blocked", gjcCustomScreen(), async (pane) => {
        pane.onSent = (sent) => { pane.screen = sent === "down" ? gjcCustomScreen(1) : next; };
        expect(await answer((await card())!.id, { custom_text: "Never send this to the composer" })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual(["down", "enter"]);
      });
    }
  });

  test("never uses a historical GJC editor when the live drawing has closed", async () => {
    await withPane("gjc", "blocked", gjcCustomScreen(), async (pane) => {
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = gjcCustomScreen(1);
        else if (sent === "enter") {
          pane.screen = "Ready\n\n❯ ";
          pane.visibleScreen = gjcCustomScreen(1, "");
        } else if (sent.startsWith("text:")) pane.visibleScreen = gjcCustomScreen(1, "Do not send");
      };
      expect(await answer((await card())!.id, { custom_text: "Do not send" })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down", "enter"]);
    });
  });

  test("answers GJC's unnumbered selector after confirming its moved cursor", async () => {
    await withPane("gjc", "blocked", gjcSelector(), async (pane) => {
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "down") at = Math.min(1, at + 1);
        if (sent === "up") at = Math.max(0, at - 1);
        pane.screen = gjcSelector(at);
      };
      const prompt = (await card())!;
      expect(prompt.fallback).toBe(true);
      expect(labels(prompt)).toEqual(["OpenAI-compatible", "Anthropic-compatible", "Esc"]);
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 200, ["down", "enter"]);
    });
  });

  test("checks a GJC selector after each move and stops once it is gone", async () => {
    const rows = ["First", "Second", "Third", "Fourth"];
    await withPane("gjc", "blocked", gjcSelector(0, rows), async (pane) => {
      let at = 0;
      pane.onSent = (sent) => { if (sent === "down") pane.screen = gjcSelector(++at, rows); };
      expect(await answer((await card())!.id, { option_index: 3 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "down", "enter"]);
    });
    await withCard("gjc", "blocked", gjcSelector(0, rows), async (pane, prompt) => {
      pane.onSent = (sent) => { if (sent === "down") pane.screen = "Ready\n\n❯ \n"; };
      await expectAnswer(pane, prompt.id, { option_index: 3 }, 409, ["down"]);
    });
  });

  test("shares per-asking identity between onPromptAnswering and waitingCard while keeping duplicate answers refused and later askings distinct", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      const delivered: [boolean, string | undefined][] = [];
      const stop = onPromptAnswering(() => (ok, asking) => { delivered.push([ok, asking]); });
      try {
        const snap = { pane_id: "p_1", workspace_id: "w1", tab_id: "w1:t1", agent: "codex", agent_status: "working" as const, cwd: pane.root } as never;
        const readOpts = { openCodeState: new OpenCodePromptState(), ompLookups: new Map() };
        const before = await waitingCard(snap, [snap], readOpts);
        expect(before?.asking).toBeDefined();
        expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        expect(delivered).toEqual([[true, before!.asking]]);
        // While the answered card is still tearing down on screen, waitingCard recognizes the exact same asking
        const tearingDown = await waitingCard(snap, [snap], readOpts);
        expect(tearingDown?.asking).toBe(before!.asking);
        // A duplicate POST with the old prompt_id is still refused, and reading the card anew mints a distinct asking
        expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        const second = (await card())!;
        expect(second.id).not.toBe(first.id);
        const afterNewRead = await waitingCard(snap, [snap], readOpts);
        expect(afterNewRead?.asking).toBeDefined();
        expect(afterNewRead?.asking).not.toBe(before!.asking);
        // An empty screen read also clears teardown matching so a subsequent identical screen mints a new asking
        expect(await answer(second.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        pane.screen = "Working…\n";
        expect(await waitingCard(snap, [snap], readOpts)).toBeNull();
        pane.screen = menu(RESUME);
        const afterEmpty = await waitingCard(snap, [snap], readOpts);
        expect(afterEmpty?.asking).toBeDefined();
        expect(afterEmpty?.asking).not.toBe(afterNewRead!.asking);
      } finally { stop(); }
    });
  });

  /** Claude's question with option previews, its cursor on `at`: the box is redrawn for the option under it */

  test("presses no Enter on a row an arrow key typed in the terminal moved the cursor to", async () => {
    await withCard("codex", "blocked", menu(RESUME), async (pane, prompt) => {
      pane.onSent = () => { pane.screen = menu(RESUME, 2); };
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 409, ["down"]);
    });
  });

  test.each(editorCases)("bare Claude question verifies typed Enter when %s", async (_, change, status) => {
    const initial = readFileSync(new URL("../fixtures/claude-question-words-2.1.311-120.txt", import.meta.url), "utf8")
      .replace(/^ ☐ Fix\n/m, "").replace("❯ 1. Patch", "  1. Patch").replace("  3. Type something.", "❯ 3. Type something.");
    await withCard("claude", "blocked", initial, async (pane, prompt) => {
      pane.onSent = (sent) => {
        if (sent === "text:card words") pane.screen = change(initial.replace("Type something.", "card words"));
        if (sent === "enter") dismiss(pane);
      };
      const result = await answer(prompt.id, { custom_text: "card words" });
      expect([result, pane.sent]).toEqual(status === 200
        ? [{ status: 200, code: undefined }, ["text:card words", "enter"]]
        : [{ status: 409, code: "prompt_changed", answerTyped: true }, ["text:card words"]]);
    });
  });

  test("offers no card and sends no key once pi has ended under its dialog's last screen", async () => {
    // pi's last dialog stays on the screen with one line of whatever came next under its footer, which reads
    // like an extension's status line: only pi holding the pane's input tells them apart
    for (const after of ["Killed", "host%", "user@host:~/app$ rm -rf build", "progress 90%"]) {
      await withCard("pi", "idle", `${dialog("Allow dangerous command?", ALLOW, 0)}${after}\n`, async (pane, prompt) => {
        expect(prompt).not.toBeNull();
        pane.piGone = true;
        expect(await card()).toBeNull();
        await expectAnswer(pane, prompt.id, { option_index: 2 }, 409, []);
      });
    }
    await withPane("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane) => {
      moving(pane, ALLOW, (at) => dialog("Allow dangerous command?", ALLOW, at));
      const prompt = (await card())!;
      pane.onSent = () => { pane.piGone = true; };
      await expectAnswer(pane, prompt.id, { option_index: 2 }, 409, ["down"]);
    });
  });

  test("answers pi's dialog once its cursor is on the row, and no other dialog in its place", async () => {
    // pi stays idle while a dialog waits, and a dialog with its cursor off the first row has no card
    await withPane("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane) => {
      moving(pane, ALLOW, (at) => dialog("Allow dangerous command?", ALLOW, at));
      const prompt = (await card())!;
      await expectAnswer(pane, prompt.id, { option_index: 2 }, 200, ["down", "down", "enter"]);
    });
    await withCard("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane, prompt) => {
      pane.onSent = () => { pane.screen = dialog("Delete the session?", ["Keep it", "Delete it"], 1); };
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 409, ["down"]);
    });
  });

  test.each(editorCases)("omp verifies typed Enter when %s", async (_, change, status) => {
    // omp's Ask opens a HookEditor panel titled "Custom answer: <question>".
    const editor = (text: string) => [
      "╭─ Custom answer: Which target? ──────────────────────────────╮",
      "│                                                             │",
      `│ > ${`${text}▏`.padEnd(57)} │`,
      "│                                                             │",
      "│ ⏎ or Ctrl+Q submit  ⎋ cancel  Ctrl+G external editor         │",
      "│                                                             │",
      "╰─────────────────────────────────────────────────────────────╯",
    ].join("\n");
    await withPane("omp", "blocked", OMP(TARGETS, 0), async (pane) => {
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = OMP(TARGETS, ++at);
        if (sent === "enter" && pane.sent.length === 3) pane.screen = editor("");
        if (sent === "text:card words") pane.screen = change(editor(sent.slice(5)));
      };
      const prompt = (await card())!;
      const result = await answer(prompt.id, { custom_text: "card words" });
      const sent = ["down", "down", "enter", "text:card words"];
      expect([result, pane.sent]).toEqual(status === 200
        ? [{ status: 200, code: undefined }, [...sent, "enter"]]
        : [{ status: 409, code: "prompt_changed", answerTyped: true }, sent]);
    });
  });

  test("moves through OMP questions, refuses stale or typed review answers, then submits once", async () => {
    const questions = [
      { title: "Which route should carry the fictional session?", options: ["Local socket", "Remote relay"] },
      { title: "Which target should receive it?", options: ["ARM server", "x86 runner"] },
    ];
    const drawQuestion = (question: number, cursor: number) => `
╭─ Ask ──────────────────────────────────────────────────────────╮
│  Transport    Targets    Submit                                │
│ ${questions[question]!.title}
├────────────────────────────────────────────────────────────────┤
${questions[question]!.options.map((label, index) => `│  ${cursor === index ? "❯ " : "  "}○ ${label}`).join("\n")}
│    ○ Other (type your own)
├────────────────────────────────────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · ⇥/←/→ question · ⎋ cancel       │
╰────────────────────────────────────────────────────────────────╯
`;
    const drawReview = (target = "ARM server") => `
╭─ Ask ──────────────────────────────────────────────────────────╮
│  Transport    Targets    Submit                                │
│ Review answers                                                  │
├────────────────────────────────────────────────────────────────┤
│ 1. Transport: Remote relay                                      │
│ 2. Targets: ${target.padEnd(50)}│
│                                                                 │
│ ❯ Submit                                                        │
│                                                                 │
├────────────────────────────────────────────────────────────────┤
│ ⏎ submit · ↑/↓ scroll · ⎋ cancel · Alt+H hide                  │
╰────────────────────────────────────────────────────────────────╯
`;

    await withPane("omp", "blocked", drawQuestion(0, 0), async (pane) => {
      let activeQuestion = 0;
      let cursor = 0;
      let submitted = false;
      pane.onSent = (sent) => {
        if (sent === "down") cursor = Math.min(1, cursor + 1);
        if (sent === "enter" && activeQuestion === 0) {
          activeQuestion = 1;
          cursor = 0;
          pane.screen = drawQuestion(activeQuestion, cursor);
        } else if (sent === "enter" && activeQuestion === 1) {
          pane.screen = drawReview();
        } else if (sent === "enter" && activeQuestion === 2) {
          submitted = true;
          pane.screen = "Fictional OMP answers submitted";
        } else if (activeQuestion < 2) {
          pane.screen = drawQuestion(activeQuestion, cursor);
        }
      };

      const first = (await card())!;
      expect(first.question).toBe(questions[0]!.title);
      expect(await answer(first.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(activeQuestion).toBe(1);
      expect(pane.sent).toEqual(["down", "enter"]);

      const second = (await card())!;
      expect(second.question).toBe(questions[1]!.title);
      expect(await answer(second.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.screen).toContain("Review answers");

      const review = (await card())!;
      expect(labels(review)).toEqual(["Submit", "Cancel"]);
      pane.screen = drawReview("Changed target");
      await expectAnswer(pane, review.id, { option_index: 0 }, 409, ["down", "enter", "enter"]);

      const refreshedReview = (await card())!;
      expect(await answer(refreshedReview.id, { custom_text: "ordinary text" })).toEqual({ status: 400, code: "invalid_answer" });
      expect(pane.sent).toEqual(["down", "enter", "enter"]);

      activeQuestion = 2;
      expect(await answer(refreshedReview.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(submitted).toBe(true);
      expect(pane.sent).toEqual(["down", "enter", "enter", "enter"]);
      expect(pane.screen).toBe("Fictional OMP answers submitted");
    });
  });

  test("a redraw after the first committing key still lets the answer send its remaining unguarded steps", async () => {
    const cases: { agent: string; status: string; screen: string; choice: Parameters<typeof answer>[1]; verifiesEditor?: true }[] = [
      { agent: "claude", status: "blocked", screen: QUESTION(DATASETS, 2), choice: { custom_text: "the internal set" }, verifiesEditor: true },
      { agent: "pi", status: "idle", screen: input("Branch name?"), choice: { custom_text: "fix/answers" } },
      { agent: "omp", status: "blocked", screen: OMP(TARGETS, 2), choice: { custom_text: "an x86 box" }, verifiesEditor: true },
    ];
    for (const { agent, status, screen, choice, verifiesEditor } of cases) {
      await withPane(agent, status, screen, async (pane) => {
        const keys = answerKeys(parseInteractivePrompt(agent, screen)!, choice).flatMap((step) => step.keys ?? [`text:${step.text}`]);
        expect(keys.length).toBeGreaterThan(1);
        const prompt = (await card())!;
        pane.onSent = () => { pane.screen = "Working…\n"; };
        const result = await answer(prompt.id, choice);
        expect(result).toEqual(verifiesEditor ? { status: 409, code: "prompt_changed", answerTyped: true } : { status: 200, code: undefined });
        expect(pane.sent).toEqual(verifiesEditor ? keys.slice(0, -1) : keys);
      });
    }
  });

  test("sends nothing for a request given up before its turn, even to the row the cursor is on", async () => {
    await withCard("codex", "blocked", menu(RESUME), async (pane, prompt) => {
      const abort = new AbortController();
      abort.abort();
      expect((await answer(prompt.id, { option_index: 0 }, { signal: abort.signal })).status).toBe(409);
      expect(pane.sent).toEqual([]);
    });
    await withCard("gjc", "blocked", "Which environment?\n\n  1. Staging\n  2. Production\n\nEnter a number, or Esc to cancel\n", async (pane, prompt) => {
      expect(prompt.fallback).toBe(true);
      const abort = new AbortController();
      abort.abort();
      expect((await answer(prompt.id, { option_index: 0 }, { signal: abort.signal })).status).toBe(409);
      expect(pane.sent).toEqual([]);
    });
  });

  /** omp's session-only model picker, a rule between its recent model and the rest, which ↑/↓ step over */

  test("an interaction plan sends no commit when Claude's highlight moves past the requested model", async () => {
    await withCard("claude", "idle", claudeModelList(1), async (pane, prompt) => {
      pane.onSent = (sent) => { if (sent === "down") pane.screen = claudeModelList(3); };
      const result = await answer(prompt.id, { option_index: 2 });
      expect(pane.sent, "a changed highlight must not receive the session commit s").toEqual(["down"]);
      expect(result).toEqual({ status: 409, code: "prompt_changed" });
    });
  });

  test("sets Claude's effort while Ultracode is on, and only while the switch still shows it so", async () => {
    await withPane("claude", "idle", claudeEffort(2, CLAUDE_EFFORT_HINT, "on"), async (pane) => {
      let at = 2;
      pane.onSent = (sent) => {
        if (sent === "left") at = Math.max(0, at - 1);
        if (sent === "text:s") dismiss(pane); else pane.screen = claudeEffort(at, CLAUDE_EFFORT_HINT, "on");
      };
      const prompt = (await card())!;
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 200, ["left", "text:s"]);
    });
    // a Tab pressed in the terminal under the move: `s` would turn Ultracode off with the level
    await withPane("claude", "idle", claudeEffort(2, CLAUDE_EFFORT_HINT, "on"), async (pane) => {
      pane.onSent = (sent) => { if (sent === "left") pane.screen = claudeEffort(1); };
      const prompt = (await card())!;
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 409, ["left"]);
    });
  }, 20_000);

  test.each([
    ["its options between two rules", `● Earlier output\n Some new Claude dialog\n${"─".repeat(80)}\n ❯ 1. Allow\n   2. Deny\n${"─".repeat(80)}\n Enter to confirm · Esc to cancel\n`],
    ["drawn under an input box", `● Earlier output\n${"─".repeat(80)}\n❯ \n${"─".repeat(80)}\n Some new dialog under the box\n ❯ 1. Allow\n   2. Deny\n Enter to confirm · Esc to cancel\n`],
  ])("still offers the fallback card for a Claude dialog no reader knows, %s", async (_name, screen) => {
    await withPane("claude", "blocked", screen, async () => {
      expect((await card())?.options.map((option) => option.label)).toEqual(["Allow", "Deny", "Enter", "Esc"]);
    });
  });

  test("answers a model list only once the pane shows what follows it, so its card does not come up again", async () => {
    await withPane("codex", "done", codexModels(1), async (pane) => {
      pane.onSent = (sent) => { if (sent === "enter") setTimeout(() => { pane.screen = codexLevels(1); }, 200); };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect((await card())!.question).toBe("Select reasoning level for GPT-6-Astra for this session (currently Medium). More levels are listed in the terminal.");
    });
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      pane.onSent = (sent) => { if (sent === "text:s") setTimeout(() => { pane.screen = CLAUDE_MODEL_CLOSED; }, 200); };
      const prompt = (await card())!;
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 200, ["text:s"]);
      expect(await card()).toBeNull();
    });
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      let at = 1;
      pane.onSent = (sent) => {
        if (sent === "down") at += 1;
        pane.screen = claudeModelList(at, 0, 5);
        if (sent === "text:s") setTimeout(() => { pane.screen = CLAUDE_MODEL_CLOSED; }, 200);
      };
      const prompt = (await card())!;
      await expectAnswer(pane, prompt.id, { option_index: 2 }, 200, ["down", "text:s"]);
      expect(await card()).toBeNull();
    });
  });

  test("an answer to a Claude approval that does not close waits about a second, however slow the reads", async () => {
    const approval = `● Bash(touch made.txt)\n${"─".repeat(80)}\n Bash command\n   touch made.txt\n   Create the file\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n`;
    // The one-second deadline starts after the key. Slow reads before the key do not spend it.
    for (const readMs of [100, 150]) {
      await withCard("claude", "blocked", approval, async (pane, prompt) => {
        const started = Date.now();
        let sentAt: number | undefined;
        let elapsed = 0;
        const reads: number[] = [];
        using poll = spyOn(Bun, "sleep");
        pane.onSent = () => {
          sentAt = elapsed;
          poll.mockImplementation(async ms => { elapsed += Number(ms); });
        };
        pane.onRead = () => {
          if (sentAt !== undefined) reads.push(elapsed - sentAt);
          elapsed += readMs;
        };
        using _now = spyOn(Date, "now").mockImplementation(() => started + elapsed);
        await expectAnswer(pane, prompt.id, { option_index: 0 }, 200, ["enter"]);
        // A read already in flight may finish after the deadline, but none may start at the deadline.
        expect(reads).toEqual(readMs === 100 ? [50, 200, 350, 500, 650, 800, 950] : [50, 250, 450, 650, 850]);
        expect(elapsed).toBeLessThan(2_000);
      });
    }
  });

  test("keeps fallback cards when a model title is only transcript text or belongs to another agent", async () => {
    const unknown = "Advanced Reasoning\nThis section explains the tradeoff.\n\nChoose a deployment target:\n  1. Staging\n  2. Production\n\nEnter a number, or Esc to cancel\n";
    for (const agent of ["claude", "omp", "codex"]) {
      await withPane(agent, "blocked", unknown, async () => {
        expect((await card())?.fallback).toBe(true);
      });
    }
    // a pi pane gets no generic card at all: its keys would be guessed into pi, which may show
    // pi-ask's form (it takes no typed keys); the terminal answers what no reader knows
    await withPane("pi", "blocked", unknown, async () => {
      expect(await card()).toBeNull();
    });
    await withPane("codex", "blocked", `${codexModels(1)}\nContinue deployment?\n${CODEX_OPENS}\n`, async () => {
      expect((await card())?.fallback).toBe(true);
    });
    await withPane("codex", "blocked", codexModels(1).replace(CODEX_OPENS, `Continue deployment\n${CODEX_OPENS}`), async () => {
      expect((await card())?.fallback).toBe(true);
    });
    await withPane("pi", "blocked", codexLevels(1), async () => {
      expect(await card()).toBeNull();
    });
    const other = `Advanced Reasoning\n\nSelect Deployment Target\n\n› 1. Staging\n  2. Production\n\n${CODEX_OPENS}\n`;
    for (const screen of [other, other.replace("Select Deployment Target", "Choose a deployment target:"), other.replace("\n\nSelect Deployment Target", "\nSelect Deployment Target")]) {
      await withPane("codex", "blocked", screen, async () => {
        expect((await card())?.fallback).toBe(true);
      });
    }
  });

  test("a screen read that comes back after the wait authorises no key", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      moving(pane, RESUME);
      const prompt = (await card())!;
      const moved = pane.onSent!;
      pane.onSent = (sent) => { moved(sent); pane.readDelay = 1_800; };
      const started = Date.now();
      await expectAnswer(pane, prompt.id, { option_index: 1 }, 409, ["down"]);
      expect(Date.now() - started).toBeLessThan(1_790);
    });
  }, 6_000);

  test("answers a question of Codex's collapsed queue, and opens no queue for a request given up", async () => {
    // the conversation's earlier answer on screen ties the pane to its rollout (herdr's report alone does not)
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    const collapsed = `\n\u2022 ${said}\n` + "\n• WAITING\n• Queued follow-up inputs\n  ? 2 questions · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n";
    const open = (at: number) => `\n• Queued follow-up inputs\n  1 of 2\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    const item = (payload: unknown) => `${JSON.stringify({ type: "response_item", payload })}\n`;
    const ask = (call: string, count = 1) => item({ type: "function_call", name: "request_user_input_async", call_id: call, arguments: JSON.stringify({ questions: Array.from({ length: count }, () => ({ title: "Which split?", options: ["train", "test"] })) }) });
    await withPane("codex", "working", collapsed, async (pane) => {
      const home = join(pane.root, "codex");
      mkdirSync(join(home, "sessions"), { recursive: true });
      pane.rollout = join(home, "sessions", "rollout.jsonl");
      pane.cwd = pane.root;
      writeFileSync(pane.rollout, `${JSON.stringify({ type: "session_meta", payload: { id: "t", source: "cli" } })}\n${item({ type: "message", role: "assistant", content: [{ type: "output_text", text: said }] })}${ask("call_1", 2)}`);
      const queued = (await card(home))!;
      expect(queued.queued).toBe("collapsed");
      let reads = 0;
      pane.onRead = () => { reads += 1; if (reads === 2) pane.screen = open(0); };
      expect(await answer(queued.id, { option_index: 1 }, { codexHome: home })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      pane.screen = collapsed;
      pane.onRead = undefined;
      expect((await card(home))!.id).toBe(queued.id);
      const abort = new AbortController();
      reads = 0;
      pane.onRead = () => { reads += 1; if (reads === 2) abort.abort(); };
      expect((await answer(queued.id, { option_index: 1 }, { signal: abort.signal, codexHome: home })).status).toBe(409);
      expect(pane.sent).toEqual([]);
      pane.onRead = undefined;
      expect((await card(home))!.id).toBe(queued.id);
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "alt+up") pane.screen = `• ${said}\n` + open(0);
        if (sent === "down") {
          at += 1;
          pane.screen = `• ${said}\n` + open(at);
        }
        if (sent === "enter") {
          appendFileSync(pane.rollout!, ask("call_2"));
          pane.screen = "› Ask Codex to do anything\n";
        }
      };
      expect(await answer(queued.id, { option_index: 1 }, { codexHome: home })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["alt+up", "down", "enter"]);

      pane.sent.length = 0;
      pane.screen = collapsed;
      const later = (await card(home))!;
      const other = `• ${said}\n` + open(0).replace("Which split?", "Which metric?");
      pane.replyLostOn = "alt+down";
      pane.onSent = (sent) => { pane.screen = sent === "alt+up" || sent === "alt+down" ? other : pane.screen; };
      expect((await answer(later.id, { option_index: 0 }, { codexHome: home })).status).not.toBe(200);
      expect(pane.sent).toEqual(["alt+up", "alt+down"]);
    });
  });

  test.each(["option", "custom"])("answers a queued Codex question while Codex works on, its clocks redrawn and its rollout written each read: %s", async scenario => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    let seconds = 40;
    const working = () => `• Working (${seconds}s • esc to interrupt) · 1 background terminal running\n`;
    const collapsed = () => `• ${said}\n${working()}• Queued follow-up inputs\n  ? 1 question · ${seconds - 5}s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    const open = (at: number, draft = "Other") => `• ${said}\n${working()}• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. ${draft}\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    await withPane("codex", "working", collapsed(), async pane => {
      const home = join(pane.root, "codex");
      pane.cwd = pane.root;
      mkdirSync(join(home, "sessions"), { recursive: true });
      const path = join(home, "sessions", "rollout.jsonl");
      writeFileSync(path, [
        { type: "session_meta", payload: { id: "original", source: "cli" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
        { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "first", arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      pane.rollout = path;
      const queued = (await card(home))!;
      let at = 0, draft = "Other", shown: "collapsed" | "open" | "answered" = "collapsed";
      const redraw = () => { pane.screen = shown === "collapsed" ? collapsed() : shown === "open" ? open(at, draft) : `${working()}› Ask Codex to do anything\n`; };
      // every read sees a second later, and Codex has written more of its own bookkeeping into the rollout
      pane.onRead = () => {
        seconds += 1;
        appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: seconds * 100 } } } }) + "\n");
        redraw();
      };
      pane.onSent = key => {
        if (key === "alt+up") shown = "open";
        if (key === "down") at += 1;
        if (key === "text:private") draft = "private";
        if (key === "enter") shown = "answered";
        redraw();
      };
      const response = await answer(queued.id, scenario === "custom" ? { custom_text: "private" } : { option_index: 1 }, { codexHome: home });
      expect(response.status).toBe(200);
      expect(pane.sent).toEqual(scenario === "custom" ? ["alt+up", "down", "down", "text:private", "enter"] : ["alt+up", "down", "enter"]);
    });
  });

  test("a numbered choice goes once when Codex appends to its rollout while the check reads its questions", async () => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    const working = "• Working (40s • esc to interrupt) · 1 background terminal running\n";
    const collapsed = `• ${said}\n${working}• Queued follow-up inputs\n  ? 1 question · 35s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    const open = (at: number) => `• ${said}\n${working}• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    await withPane("codex", "working", collapsed, async pane => {
      const home = join(pane.root, "codex");
      pane.cwd = pane.root;
      mkdirSync(join(home, "sessions"), { recursive: true });
      const path = join(home, "sessions", "rollout.jsonl");
      writeFileSync(path, [
        { type: "session_meta", payload: { id: "original", source: "cli" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
        { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "first", arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      pane.rollout = path;
      const queued = (await card(home))!;
      let at = 0;
      pane.onSent = key => {
        if (key === "alt+up") pane.screen = open(at);
        if (key === "down") pane.screen = open(at += 1);
        if (key === "enter") pane.screen = `${working}› Ask Codex to do anything\n`;
      };
      // the answer reads the card once more (the first read of its questions), then checks it: Codex writes its token
      // count once, during the check's first read of the questions (the second read)
      const real = codexQuestions.unansweredCodexQuestions;
      let reads = 0, written = false;
      using _ = spyOn(codexQuestions, "unansweredCodexQuestions").mockImplementation(async (file: string) => {
        reads += 1;
        if (reads === 2) {
          appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: null } }) + "\n");
          written = true;
        }
        return await real(file);
      });
      const response = await answer(queued.id, { option_index: 1 }, { codexHome: home });
      expect(written).toBe(true);
      expect(response.status).toBe(200);
      expect(pane.sent).toEqual(["alt+up", "down", "enter"]);
    });
  });

  test.each([
    ["bookkeeping only", "none", 200],
    ["a reply to the question", "reply", 409],
    ["a new question", "question", 409],
  ] as const)("a numbered choice on a queued Codex question goes once, or not at all: %s lands while the question is checked", async (_name, lands, status) => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    let seconds = 40;
    const working = () => `• Working (${seconds}s • esc to interrupt) · 1 background terminal running\n`;
    const collapsed = () => `• ${said}\n${working()}• Queued follow-up inputs\n  ? 1 question · ${seconds - 5}s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    const open = (at: number) => `• ${said}\n${working()}• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    await withPane("codex", "working", collapsed(), async pane => {
      const home = join(pane.root, "codex");
      pane.cwd = pane.root;
      mkdirSync(join(home, "sessions"), { recursive: true });
      const path = join(home, "sessions", "rollout.jsonl");
      const ask = (id: string) => JSON.stringify({ type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: id, arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } }) + "\n";
      writeFileSync(path, [
        { type: "session_meta", payload: { id: "original", source: "cli" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n" + ask("first"));
      pane.rollout = path;
      const queued = (await card(home))!;
      let at = 0, shown: "collapsed" | "open" | "answered" = "collapsed", reads = 0;
      const redraw = () => { pane.screen = shown === "collapsed" ? collapsed() : shown === "open" ? open(at) : `${working()}› Ask Codex to do anything\n`; };
      pane.onRead = () => {
        seconds += 1;
        reads += 1;
        appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: seconds * 100 } } } }) + "\n");
        // once the card is opened, its check finds Codex's own line under it
        if (shown === "open" && reads === 3 && lands === "reply") appendFileSync(path, JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text",
          text: `<send_user_message_question_reply>${JSON.stringify([{ questionItemId: JSON.stringify(["request_user_input_async", "first", 0]) }])}</send_user_message_question_reply>` }] } }) + "\n");
        if (shown === "open" && reads === 3 && lands === "question") appendFileSync(path, ask("second"));
        redraw();
      };
      pane.onSent = key => {
        if (key === "alt+up") { shown = "open"; reads = 0; }
        if (key === "down") at += 1;
        if (key === "enter") shown = "answered";
        redraw();
      };
      const response = await answer(queued.id, { option_index: 1 }, { codexHome: home });
      expect(response.status).toBe(status);
      expect(pane.sent.filter(key => key === "enter")).toHaveLength(status === 200 ? 1 : 0);
      if (status === 200) expect(pane.sent).toEqual(["alt+up", "down", "enter"]);
    });
  });

  test("closes the next queued Codex question while Codex keeps appending rollout bookkeeping on every read", async () => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    let seconds = 40;
    const working = () => `• Working (${seconds}s • esc to interrupt) · 1 background terminal running\n`;
    const collapsed = (count: number) => `• ${said}\n${working()}• Queued follow-up inputs\n  ? ${count} question${count === 1 ? "" : "s"} · ${seconds - 5}s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    const open = (title: string, at: number, pos?: string) => `• ${said}\n${working()}• Queued follow-up inputs\n${pos ? `  ${pos}\n` : ""}  ${title}\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    await withPane("codex", "working", collapsed(2), async pane => {
      const home = join(pane.root, "codex");
      pane.cwd = pane.root;
      mkdirSync(join(home, "sessions"), { recursive: true });
      const path = join(home, "sessions", "rollout.jsonl");
      writeFileSync(path, [
        { type: "session_meta", payload: { id: "original", source: "cli" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
        { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "first", arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } },
        { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "second", arguments: JSON.stringify({ questions: [{ title: "Which seed?", options: ["train", "test"] }] }) } },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      pane.rollout = path;
      const queued = (await card(home))!;
      let at = 0, shown: "collapsed2" | "open1" | "open2" | "collapsed1" = "collapsed2";
      const redraw = () => {
        pane.screen = shown === "collapsed2" ? collapsed(2)
          : shown === "open1" ? open("Which split?", at, "1 of 2")
          : shown === "open2" ? open("Which seed?", 0)
          : collapsed(1);
      };
      pane.onRead = () => {
        seconds += 1;
        appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: seconds * 100 } } } }) + "\n");
        redraw();
      };
      pane.onSent = key => {
        if (key === "alt+up") shown = "open1";
        if (key === "down") at += 1;
        if (key === "enter") shown = "open2";
        if (key === "alt+down") shown = "collapsed1";
        redraw();
      };
      const response = await answer(queued.id, { option_index: 1 }, { codexHome: home });
      expect(response.status).toBe(200);
      expect(pane.sent).toEqual(["alt+up", "down", "enter", "alt+down"]);
    });
  });

  test.each([
    ["two lines", "line one\nline two", ["line one", "       line two"], 200],
    ["Korean, a blank line, spaces before one", "첫 줄\n\n  둘째 줄", ["첫 줄", "", "         둘째 줄"], 200],
    ["a line Codex wrapped", "line one line two", ["line one", "       line two"], 409],
    ["a person's line added under it", "line one\nline two", ["line one", "       line two", "       zz"], 409],
    ["a line ending in spaces", "line one  \nline two", [], 400],
    ["a later line like an option", "pick\n4. test", [], 400],
    ["a carriage return", "line one\rline two", [], 400],
    // the terminal 40 columns wide, the field at column 7: a line of 34 letters, or 17 wide Korean ones, cannot fit
    ["a line wider than the field", `fits\n${"x".repeat(34)}`, [], 400, 40],
    ["Korean wider than the field", "한".repeat(17), [], 400, 40],
    ["a line that fits the field", `fits\n${"x".repeat(33)}`, ["fits", `       ${"x".repeat(33)}`], 200, 40],
  ] as const)("types a Codex queued answer of several lines once, its Enter only after the field reads it back: %s", async (...row) => {
    // the row spread: a fifth parameter would be taken for a done callback
    const [, text, drawn, status, cols] = row as unknown as [string, string, readonly string[], number, number | undefined];
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    const collapsed = `• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    const open = (at: number, rows: readonly string[] = ["Other"]) => `• ${said}\n• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. ${rows.join("\n")}\n\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    await withPane("codex", "working", collapsed, async pane => {
      const home = join(pane.root, "codex");
      pane.cwd = pane.root;
      if (cols !== undefined) pane.grid = { cols, rows: 40 };
      mkdirSync(join(home, "sessions"), { recursive: true });
      const path = join(home, "sessions", "rollout.jsonl");
      writeFileSync(path, [
        { type: "session_meta", payload: { id: "original", source: "cli" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
        { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "first", arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      pane.rollout = path;
      const queued = (await card(home))!;
      let at = 0;
      pane.onSent = key => {
        if (key === "alt+up") pane.screen = open(0);
        if (key === "down") pane.screen = open(++at);
        if (key === `text:${text}`) pane.screen = open(at, drawn);
        if (key === "enter") pane.screen = "› Ask Codex to do anything\n";
      };
      const response = await answer(queued.id, { custom_text: text }, { codexHome: home });
      expect(response.status).toBe(status);
      const typed = pane.sent.filter(key => key.startsWith("text:"));
      // refused before a letter is typed: the queue it opened is closed again, nothing of the answer went
      if (status === 400) expect(pane.sent).toEqual(["alt+up", "alt+down"]);
      else expect(typed).toEqual([`text:${text}`]);
      expect(pane.sent.filter(key => key === "enter")).toHaveLength(status === 200 ? 1 : 0);
      if (status === 409) expect(response).toEqual({ status: 409, code: "prompt_changed", answerTyped: true });
    });
  });

  test.each([
    ["three lines", "first note\n두 번째\n  third", ["  first note", "  두 번째", "    third"], 200],
    ["one line", "one note", ["  one note"], 200],
    ["a row of its own above the answer", "first note\nsecond", ["  zz", "  first note", "  second"], 409],
  ] as const)("types a free-form Codex queued answer of several lines once, read at the question's column: %s", async (_, text, drawn, status) => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    const collapsed = `• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    // as Codex 0.178 draws it (isolated herdr-core): the field at the question's column, a blank row between them once typed in
    const open = (rows: readonly string[]) => `• ${said}\n• Queued follow-up inputs\n  Any note?\n\n${rows.join("\n")}\n\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    await withPane("codex", "working", collapsed, async pane => {
      const home = join(pane.root, "codex");
      pane.cwd = pane.root;
      mkdirSync(join(home, "sessions"), { recursive: true });
      const path = join(home, "sessions", "rollout.jsonl");
      writeFileSync(path, [
        { type: "session_meta", payload: { id: "original", source: "cli" } },
        { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
        { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "first", arguments: JSON.stringify({ questions: [{ title: "Any note?" }] }) } },
      ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
      pane.rollout = path;
      const queued = (await card(home))!;
      expect(queued.question).toBe("Any note?");
      pane.onSent = key => {
        if (key === "alt+up") pane.screen = open(["  Type your answer"]);
        if (key === `text:${text}`) pane.screen = open(drawn);
        if (key === "enter") pane.screen = "› Ask Codex to do anything\n";
      };
      const response = await answer(queued.id, { custom_text: text }, { codexHome: home });
      expect(response.status).toBe(status);
      expect(pane.sent.filter(key => key.startsWith("text:"))).toEqual([`text:${text}`]);
      expect(pane.sent.filter(key => key === "enter")).toHaveLength(status === 200 ? 1 : 0);
    });
  });

  test.each(["cursor", "same-label skip", "custom", "edited input", "unpainted arrow key"])(
    "verifies the Codex menu after the final conversation lookup: %s", async scenario => {
      const said = "The training data is split by date, so the evaluation never sees a later example.";
      const collapsed = `• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
      const open = (at: number, draft = "Other") => `• ${said}\n• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. ${draft}\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
      await withPane("codex", "working", collapsed, async pane => {
        const home = join(pane.root, "codex");
        pane.cwd = pane.root;
        mkdirSync(join(home, "sessions"), { recursive: true });
        const path = join(home, "sessions", "rollout.jsonl");
        const ask = (id: string) => ({ type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: id,
          arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } });
        writeFileSync(path, [
          { type: "session_meta", payload: { id: "original", source: "cli" } },
          { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
          ask("first"),
        ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
        pane.rollout = path;
        const queued = (await card(home))!;
        expect(queued.question).toBe("Which split?");
        const custom = scenario === "custom" || scenario === "edited input";
        let at = 0;
        pane.onSent = key => {
          if (key === "alt+up") pane.screen = open(0);
          if (key === "down") pane.screen = open(++at);
          if (key === "text:private") pane.screen = open(at, "private");
          if (key === "enter") pane.screen = "› Ask Codex to do anything\n";
        };
        let typed = false;
        const beforeKey = async () => {
          if (!pane.sent.includes(custom ? "text:private" : "down")) return;
          pane.onProcessInfo = () => {
            pane.onProcessInfo = undefined;
            // Another browser has sent Up, but Codex has not repainted the menu yet.
            if (scenario === "unpainted arrow key") typed = inputController.attached(typingOf("other"), "p_1", { write: () => true }, "\x1b[A");
            if (scenario === "cursor") pane.screen = open(0);
            if (scenario === "same-label skip") appendFileSync(path, JSON.stringify(ask("replacement")) + "\n");
            if (scenario === "edited input") pane.screen = open(at, "different");
          };
        };
        const response = await answer(queued.id, custom ? { custom_text: "private" } : { option_index: 1 }, { codexHome: home, beforeKey });
        if (scenario === "unpainted arrow key") expect(typed).toBe(true);
        expect(response.status).toBe(scenario === "custom" ? 200 : 409);
        // the refusal says whether the answer's own text went to Codex first: only after it was typed, the code unchanged
        if (response.status === 409) expect(response).toEqual({ status: 409, code: "prompt_changed", answerTyped: scenario === "edited input" ? true : undefined });
        const expected = custom ? ["alt+up", "down", "down", "text:private"] : ["alt+up", "down"];
        if (scenario === "custom") expected.push("enter");
        expect(pane.sent).toEqual(expected);
      });
    },
  );

  test("returns 409 prompt_changed with answer_typed when sendText loses its reply on a Codex queued question, and keeps 502 before typing", async () => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    const collapsed = `• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
    const open = (at: number, draft = "Other") => `• ${said}\n• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. ${draft}\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
    const ask = (id: string) => ({ type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: id,
      arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } });
    for (const lostOn of ["text:private", "down"] as const) {
      await withPane("codex", "working", collapsed, async pane => {
        const home = join(pane.root, "codex");
        pane.cwd = pane.root;
        mkdirSync(join(home, "sessions"), { recursive: true });
        const path = join(home, "sessions", "rollout.jsonl");
        writeFileSync(path, [
          { type: "session_meta", payload: { id: "original", source: "cli" } },
          { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
          ask("first"),
        ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
        pane.rollout = path;
        const queued = (await card(home))!;
        let at = 0;
        pane.replyLostOn = lostOn;
        pane.onSent = key => {
          if (key === "alt+up") pane.screen = open(0);
          if (key === "down") pane.screen = open(++at);
          if (key === "text:private") pane.screen = open(at, "private");
        };
        const response = await answer(queued.id, { custom_text: "private" }, { codexHome: home });
        if (lostOn === "text:private") {
          expect(response).toEqual({ status: 409, code: "prompt_changed", answerTyped: true });
          expect(pane.sent).toEqual(["alt+up", "down", "down", "text:private", "alt+down"]);
        } else {
          expect(response.status).toBe(502);
          expect(response.answerTyped).toBeUndefined();
          expect(pane.sent).toEqual(["alt+up", "down", "alt+down"]);
        }
      });
    }
  });

  test.each(["replacement call", "call during open", "call after move", "switch after moving", "switch before typing", "switch before Enter", "missing history"])(
    "refuses a stale collapsed Codex answer with identical labels: %s", async scenario => {
      const said = "The training data is split by date, so the evaluation never sees a later example.";
      const collapsed = `\n• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n`;
      const open = (at: number) => `${scenario === "missing history" ? "" : "• " + said}\n• Queued follow-up inputs\n  Which split?\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n  ${at === 2 ? "›" : " "} 3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
      await withPane("codex", "working", collapsed, async pane => {
        const home = join(pane.root, "codex");
        pane.cwd = pane.root;
        mkdirSync(join(home, "sessions"), { recursive: true });
        const ask = (id: string) => ({ type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: id,
          arguments: JSON.stringify({ questions: [{ title: "Which split?", options: ["train", "test"] }] }) } });
        const path = (id: string) => join(home, "sessions", `rollout-${id}.jsonl`);
        for (const id of ["a", "b"]) writeFileSync(path(id), [
          { type: "session_meta", payload: { id, source: "cli" } },
          { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
          ask("same"),
        ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
        pane.rollout = path("a");
        const queued = (await card(home))!;
        expect(queued.question).toBe("Which split?");
        if (scenario === "replacement call") appendFileSync(pane.rollout, JSON.stringify(ask("new")) + "\n");
        const custom = scenario === "switch before typing";
        const move = scenario === "switch after moving" || scenario === "call after move";
        let at = 0;
        pane.onSent = key => {
          if (key === "alt+up") {
            pane.screen = open(0);
            if (scenario === "call during open") appendFileSync(path("a"), JSON.stringify(ask("new")) + "\n");
          }
          if (key === "down") {
            pane.screen = open(++at);
            if (scenario === "call after move") {
              const reply = [{ questionItemId: JSON.stringify(["request_user_input_async", "same", 0]) }];
              const text = `<send_user_message_question_reply>${JSON.stringify(reply)}</send_user_message_question_reply>`;
              const item = { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } };
              appendFileSync(path("a"), JSON.stringify(item) + "\n" + JSON.stringify(ask("new")) + "\n");
            }
            if (scenario === "switch after moving" || (custom && at === 2)) pane.rollout = path("b");
          }
          if (key === "enter") pane.screen = "› Ask Codex to do anything\n";
        };
        const beforeKey = async () => { if (scenario === "switch before Enter") pane.rollout = path("b"); };
        const choice = custom ? { custom_text: "private answer" } : { option_index: move ? 1 : 0 };
        const refused = await answer(queued.id, choice, { codexHome: home, beforeKey });
        expect(refused).toEqual({ status: 409, code: "prompt_changed" });
        // refused before its text was written: nothing of it can be in the editor, and the refusal does not say it may be
        expect(refused.answerTyped).toBeUndefined();
        expect(pane.sent).toEqual(scenario === "replacement call" ? [] : move ? ["alt+up", "down"]
          : custom ? ["alt+up", "down", "down"] : ["alt+up"]);
      });
    },
  );

  test.each([false, true])("corrects a hidden Codex queue only after the same conversation returns (switched: %s)", async switched => {
    const said = "The training data is split by date, so the evaluation never sees a later example.";
    const collapsed = `\n• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 2 questions · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n`;
    const opened = "\n• Queued follow-up inputs\n  1 of 2\n  Which metric?\n  › 1. train\n    2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n";
    await withPane("codex", "working", collapsed, async pane => {
      pane.cwd = pane.root;
      const home = join(pane.root, "codex");
      mkdirSync(join(home, "sessions"), { recursive: true });
      const questions = ["Which split?", "Which metric?"].map(title => ({ title, options: ["train", "test"] }));
      for (const id of ["a", "b"]) {
        writeFileSync(join(home, "sessions", `rollout-${id}.jsonl`), [
          { type: "session_meta", payload: { id, source: "cli" } },
          { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
          { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: id, arguments: JSON.stringify({ questions }) } },
        ].map(row => JSON.stringify(row)).join("\n") + "\n");
      }
      pane.rollout = join(home, "sessions", "rollout-a.jsonl");
      const queued = (await card(home))!;
      expect(queued.question).toBe("Which split?");
      pane.onSent = key => {
        if (key === "alt+up") pane.screen = `• ${said}\n` + opened;
        if (key === "alt+down") {
          pane.screen = collapsed;
          if (switched) pane.rollout = join(home, "sessions", "rollout-b.jsonl");
        }
      };
      expect(await answer(queued.id, { option_index: 1 }, { codexHome: home })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["alt+up", "alt+down"]);
      expect((await card(home))?.question).toBe(switched ? "Which split?" : "Which metric?");
    });
  });

  test("a collapsed queue without a selected thread follows the store now in front", async () => {
    await withPane("codex", "working", "", async pane => {
      pane.cwd = pane.root;
      for (const store of ["first", "second"]) {
        const home = join(pane.root, store);
        const said = `The ${store} orchard has more varieties of fruit than the others in the survey, and most of its fruit ripens in summer.`;
        pane.screen = `\n• ${said}\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n`;
        mkdirSync(join(home, "sessions"), { recursive: true });
        pane.rollout = join(home, "sessions", "rollout.jsonl");
        const title = `Which ${store} dataset?`;
        const args = JSON.stringify({ questions: [{ title, options: ["train", "test"] }] });
        writeFileSync(pane.rollout, [
          { type: "session_meta", payload: { id: store, source: "cli" } },
          { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
          { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: store, arguments: args } },
        ].map(row => JSON.stringify(row)).join("\n") + "\n");
        expect((await card(home))?.question).toBe(title);
      }
    });
  });

  test("a read that began under an answer and comes back after it changes nothing", async () => {
    await withCard("pi", "idle", input("Branch name?"), async (pane, prompt) => {
      let late: Promise<InteractivePrompt | null> | undefined;
      pane.onSent = (sent) => {
        if (sent === "ctrl+k") { pane.nextRead = { text: "", delay: 400 }; late = card(); }
        if (sent.startsWith("text:")) pane.screen = input("Branch name?", sent.slice(5));
        if (sent === "enter") pane.screen = input("Delete which branch?");
      };
      expect(await answer(prompt.id, { custom_text: "fix/answers" })).toEqual({ status: 200, code: undefined });
      const next = (await card())!;
      expect(next.question).toBe("Delete which branch?");
      expect(await late!).toBeNull();
      expect((await card())!.id).toBe(next.id);
      pane.onSent = undefined;
      expect((await answer(next.id, { custom_text: "old/one" })).status).toBe(200);
    });
  });

  test("refuses a second answer to the id of a prompt already answered, the same one asked again", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      await expectAnswer(pane, first.id, { option_index: 0 }, 409, ["enter"]);
      expect((await card())!.id).not.toBe(first.id);
    });
  });

  test("logs prompt answer requests with pane_id, prompt_matched and outcome", async () => {
    const logged: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
    try {
      await withPane("codex", "blocked", menu(RESUME), async (_pane) => {
        const prompt = (await card())!;
        logged.length = 0;
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        expect(logged.some((line) => line.includes("[prompt/answer]") && line.includes("pane=\"p_1\"") && line.includes("prompt_matched=true") && line.includes("outcome=ok"))).toBe(true);
        logged.length = 0;
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        expect(logged.some((line) => line.includes("[prompt/answer]") && line.includes("pane=\"p_1\"") && line.includes("prompt_matched=false") && line.includes("outcome=prompt_changed"))).toBe(true);
        // the pane id is the client's until the snapshot has checked it: no newline or escape of it reaches the log
        logged.length = 0;
        const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
        const forged = "p_1\nFORGED \u001b[2J prompt_matched=true outcome=ok";
        const response = (await handlePromptRequest(new Request(url, { method: "POST", body: JSON.stringify({ pane_id: forged, prompt_id: prompt.id, option_index: 0 }) }), url, {}))!;
        expect(response.ok).toBe(false);
        const line = logged.find((entry) => entry.includes("[prompt/answer]"));
        expect(line).toBeDefined();
        expect(line!.includes("\n")).toBe(false);
        expect(line!.includes("\u001b")).toBe(false);
        // the forged fields stay inside the quoted id; the line's own fields follow it
        if (!line!.includes(`pane=${JSON.stringify(forged)} prompt_matched=false outcome=`)) throw new Error(`unexpected log line: ${line}`);
      });
    } finally { console.log = originalLog; }
  });

  // Kiro V3's approval bound to the request its messages.jsonl holds open: after the record lookup right before the
  // key, the live screen is read again and the bound file itself is checked
  describe("Kiro's approval bound to its session record", () => {
    const kiroApproval = (cursor: number) => [
      "─".repeat(71),
      " Echo KIRO_DENY_TEST requires approval",
      " shell → echo KIRO_DENY_TEST",
      "",
      ...["Allow once", "Deny once", "Create allow rule to approve future similar actions", "Create deny rule to block future similar actions"]
        .map((label, index) => ` ${index === cursor ? "❯" : " "} ${label}`),
      "─".repeat(71),
      " esc to close · ↑↓ to navigate · ↵ to select · Tab to edit",
      "",
    ].join("\n");
    const pendingLine = JSON.stringify({ payload: { type: "pending_interaction", interactionType: "tool_approval", toolCallId: "tool-1",
      _meta: { kiro: { askId: "ask-1", consent: { capability: "shell" }, command: "echo KIRO_DENY_TEST" } } } });
    const resolvedLine = JSON.stringify({ payload: { type: "interaction_resolved", toolCallId: "tool-1", _meta: { kiro: { askId: "ask-1" } } } });

    async function withKiroRecord(run: (pane: Pane, record: { file: string; lookups: () => number; onLookup: (look: (n: number) => void) => void }) => Promise<void>): Promise<void> {
      await withPane("kiro", "blocked", kiroApproval(0), async (pane) => {
        const file = join(pane.root, "messages.jsonl");
        writeFileSync(file, `${pendingLine}\n`);
        const { dev, ino } = statSync(file, { bigint: true });
        const id = `${file}\0${dev}:${ino}\0tool-1\0ask-1`;
        let lookups = 0;
        let look = (_n: number): void => undefined;
        const records = spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, agent) => {
          if (agent !== "kiro") return null;
          look(++lookups);
          return { id, command: "echo KIRO_DENY_TEST" };
        });
        pane.onSent = (key) => { if (key === "down") pane.screen = kiroApproval(1); };
        try { await run(pane, { file, lookups: () => lookups, onLookup: (next) => { look = next; } }); } finally { records.mockRestore(); }
      });
    }

    test("answers while the record still holds the request open", async () => {
      await withKiroRecord(async (pane) => {
        const shown = await card();
        expect(shown?.body).toBe("echo KIRO_DENY_TEST");
        expect(await answer(shown!.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
        expect(pane.sent).toEqual(["down", "enter"]);
      });
    });

    test("sends no key once the record file says the request was answered", async () => {
      await withKiroRecord(async (pane, record) => {
        const shown = await card();
        expect(shown?.body).toBe("echo KIRO_DENY_TEST");
        appendFileSync(record.file, `${resolvedLine}\n`);
        expect(await answer(shown!.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
      });
    });

    test("sends no key when the cursor moved during the record lookup right before it", async () => {
      await withKiroRecord(async (pane, record) => {
        const shown = await card();
        expect(shown?.body).toBe("echo KIRO_DENY_TEST");
        const before = record.lookups();
        // the answer's first read and the read before its key each bind the card; the next lookup is the check right before the key
        record.onLookup((n) => { if (n === before + 3) pane.screen = kiroApproval(1); });
        expect(await answer(shown!.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
      });
    });
  });
});
