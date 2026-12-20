import { describe, expect, spyOn, test } from "bun:test";
import * as agy from "./agy-selection.ts";

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";


import { openOmoAsks } from "../agents/omo/omo-questions.ts";

import { promptWaitEnded } from "./prompt-askings.ts";
import { isHermesForeground } from "./prompt-answer-keys.ts";
import { parseInteractivePrompt, onPromptAnswering } from "./prompt-read.ts";
import { handlePromptRequest } from "./prompt.ts";

import { registry } from "../dialogs/registry.ts";
import { parseFallbackPrompt } from "../dialogs/fallback.ts";

import { hermesLauncherArgv } from "../fixtures/hermes-installed-launcher.ts";

import { CODEX_HEAD, labels, CLAUDE_EFFORT_HINT, claudeEffort, claudeModelList, CODEX_LEVELS, CODEX_OPENS, CODEX_PICKS, codexLevels, codexList, codexModels, piThinking } from "./prompt.fixture.ts";

import { answer, card, withPane, omoWidget, omoFormScreen, omoTypingScreen, omoCall, heldScreen, twoShared, decoyShared, clippedSharedForm, menu, RESUME, DELETE, gjcSelector, moving, gjcCustomScreen, QUESTION, DATASETS, editorCases, FOOTER, dialog, OMP, TARGETS, CHECKS, KINDS, ompPicker, rows, withOmo, pastSettle } from "./prompt.answers.fixture.ts";

describe("an answer and the menu it was made for (4/4)", () => {
  test.each(["whole", "heading-only", "command-only", "command-middle"])("refuses an old cmd heredoc card with a quoted native frame (%s)", async (layout) => {
    const screen = (prefix: string) => {
      const shown = [
        "─".repeat(60), "", "Execute Shell Command",
        `Command Code needs to execute ${prefix}; cat <<'EOF'`,
        "─".repeat(40), "", "Execute Shell Command", "Command Code needs to execute echo quoted.", "EOF.",
        "", "Press [ctrl+e] to explain this command", "",
        "❯ 1. Yes", "  2. Yes, don't ask again for `printf` commands in this project",
        "  3. No, tell Command Code what to do differently", "",
        "↑/↓ navigate · enter select · ctrl+e explain · Run cmd --yolo to bypass all permissions (Docs ↗)",
      ];
      if (layout === "command-middle") return ["  printf a", `  ${prefix}`, "  cat <<'EOF'", ...shown.slice(4)].join("\n");
      return layout === "command-only"
        ? [`  ${prefix}; cat <<'EOF'`, ...shown.slice(4)].join("\n")
        : shown.slice(layout === "heading-only" ? 2 : 0).join("\n");
    };
    await withPane("cmd", "blocked", screen("printf harmless"), async (pane) => {
      const first = await card();
      expect(first).not.toBeNull();
      if (first === null) throw new Error("cmd permission fixture did not produce a card");
      pane.screen = screen("printf secrets >/tmp/leaked");
      expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

  test("never presses Ctrl+C for a Discard tapped before Claude went to work", async () => {
    await withPane("claude", "idle", heldScreen("❯ helloworld test"), async (pane) => {
      const shown = (await card())!;
      expect(labels(shown)).toEqual(["Send", "Discard"]);
      // a turn began under the card: Ctrl+C would interrupt it and leave the message where it is
      pane.status = "working";
      expect(await answer(shown.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      const working = (await card())!;
      expect(labels(working)).toEqual(["Send"]);
      expect((await answer(working.id, { option_index: 1 })).status).toBe(400);
      expect(pane.sent).toEqual([]);
    });
  });

  test("keeps a clipped typed-answer card when another call's labels share only its first wrapped line, and refuses a true twin (#2092)", () => {
    // a 60-column pane wraps the first option after 54 characters; only its first row tells the calls apart from a rough look
    const prefix = "Continue deployment after completing the release safety".slice(0, 54);
    const call = (id: string, tails: string[]) => JSON.stringify({ type: "message", message: { role: "assistant", stopReason: "toolUse",
      content: [{ type: "toolCall", id, name: "ask_user_question", arguments: { waitForAnswer: false,
        questions: tails.map((tail, at) => ({ header: `Q${at}`, question: `Question ${id}${at}`, options: [{ label: prefix + tail }, { label: "Cancel" }] })) } }] } }) + "\n";
    const rule = "\u2500".repeat(60);
    const screen = [rule, ` \u2192 1. ${prefix}`, "y check 42", "   2. Cancel", "   Type your own answer...",
      " Your answer (enter to save, \u2191\u2193 back to options, esc to", " discard)", " > custom draft", " Submit (0/1 answered) \u2014 Enter advances",
      " enter save and next  \u2191\u2193 back to options  tab next question", " esc discard", rule, "/tmp/work \u2022 main", "(\ud83d\ude3a OmO Native)", ""].join("\n");
    const actual = call("visible", ["y check 42"]);
    const read = (calls: string) => parseInteractivePrompt("pi", screen, null, false, openOmoAsks(calls));
    const alone = read(actual);
    expect(alone).toMatchObject({ agent: "omo", kind: "menu", question: "Question visible0" });
    expect(read(`${actual}${call("incompatible", ["y check 4", "y check 420"])}`)?.id).toBe(alone!.id);
    expect(read(`${actual}${call("twin", ["y check 42", "y check 42"])}`)).toBeNull();
  });

  test.skipIf(process.platform !== "linux")("answers no call when the opened form is clipped and another call fits it too (#2092)", async () => {
    await withOmo(async (pane) => {
      writeFileSync(pane.omo!.path, JSON.stringify({ type: "session", id: "qa-session-488", cwd: pane.cwd }) + "\n" + twoShared + decoyShared);
      pane.screen = omoWidget().replace("? Question pending (1 unanswered) \u00b7 30m\n QA \u2014 Which one?\n [ First ] [ Second ]",
        "? 2 questions pending \u00b7 30m\n Deploy \u2014 Deploy now?\n [ Continue ] [ Cancel ]");
      const prompt = (await card())!;
      expect(prompt).toMatchObject({ agent: "omo", question: "Deploy now?" });
      pane.onSent = (sent) => { if (sent === "alt+up") pane.screen = clippedSharedForm; };
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["alt+up"]);
    });
  });

  test.skipIf(process.platform !== "linux")("offers a reply-only card when the call has no predefined options", async () => {
    await withOmo(async (pane) => {
      writeFileSync(pane.omo!.path, JSON.stringify({ type: "session", id: "qa-session-488", cwd: pane.cwd }) + "\n" + omoCall("reply-only", []).replace(',"options":[]', ""));
      pane.screen = omoWidget().replace("[ First ] [ Second ] ", "");
      const prompt = (await card())!;
      expect(prompt.options).toEqual([]);
      expect(prompt.custom_option_index).toBe(0);
      const form = omoFormScreen(0, "Which one?", []);
      pane.onSent = (sent) => {
        if (sent === "alt+up" || sent === "backspace") pane.screen = form;
        if (sent === "enter") pane.screen = pane.sent.at(-2)?.startsWith("text:") ? "Working…" : omoTypingScreen(form);
        if (sent.startsWith("text:")) pane.screen = omoTypingScreen(form, sent.slice(5));
      };
      expect((await answer(prompt.id, { custom_text: "my answer" })).status).toBe(200);
      expect(pane.sent).toEqual(["alt+up", "backspace", "enter", "text:my answer", "enter"]);
    });
  });

  test("an identical Antigravity question in a different conversation rejects the old answer", async () => {
    const screen = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");
    await withPane("agy", "blocked", screen, async (pane) => {
      const prompt = (await card())!;
      spyOn(agy, "agySelection").mockResolvedValue("second");
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

  // Agy's input box ends its screen only with its task tray and status row under it: a quote between two rules in a
  // reply, under which another program's menu waits, is no input box
  test("still answers another dialog under a quote between two rules with the generic card", () => pastSettle(async () => {
    const rule = "─".repeat(60);
    await withPane("agy", "blocked", ` ✦ It said:\n${rule}\n> a quoted line\n${rule}\n\nPick one:\n  1. Alpha\n  2. Beta\nEnter a number:\n`, async () => {
      expect((await card())?.fallback).toBe(true);
    });
  }));

  test("rejects a GJC editor whose question body changes beyond the display cap", async () => {
    const body = "Approval details ".repeat(800);
    const draw = (at: number, draft: string | null, suffix: string) =>
      gjcCustomScreen(at, draft, `${body}${suffix}\nWhich scope?`);
    for (const changedAfterPaste of [false, true]) {
      await withPane("gjc", "blocked", draw(0, null, "Original"), async (pane) => {
        pane.onSent = (sent) => {
          if (sent === "down") pane.screen = draw(1, null, "Original");
          else if (sent === "enter") pane.screen = draw(1, "", changedAfterPaste ? "Original" : "Changed");
          else if (sent.startsWith("text:")) pane.screen = draw(1, "My answer", "Changed");
        };
        const prompt = (await card())!;
        expect(prompt.body).toHaveLength(12_000);
        expect(await answer(prompt.id, { custom_text: "My answer" })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual(changedAfterPaste
          ? ["down", "enter", "text:\u001b[200~My answer\u001b[201~"]
          : ["down", "enter"]);
      });
    }
  });

  test("shows a GJC startup selector even before the pane is reported blocked", async () => {
    await withPane("gjc", "idle", gjcSelector().replace("[↑↓ to navigate, Enter to select, Esc to cancel]", "up/down navigate  enter select  esc cancel"), async () => {
      const prompt = (await card())!;
      expect(labels(prompt)).toEqual(["OpenAI-compatible", "Anthropic-compatible", "Esc"]);
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
    });
  });

  test("refuses a framed GJC answer when its approval details change during navigation", async () => {
    const screen = (target: string, at = 0) => `──────────────\n\n Delete ${target}.\n\n ────────── \n\n Proceed?\n\n${at === 0 ? "❯" : " "} Yes\n${at === 1 ? "❯" : " "} No\n\nup/down navigate  enter select  esc cancel\n\n──────────────\n`;
    await withPane("gjc", "blocked", screen("staging"), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => { if (sent === "down") pane.screen = screen("production", 1); };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
  });

  test("tells no listener an answer to a picker the user opened was delivered to a card the agent waits on", async () => {
    await withPane("claude", "idle", claudeModelList(1), async () => {
      const told: [string, boolean, string | undefined][] = [];
      const stop = onPromptAnswering((paneId) => (delivered, asking) => { told.push([paneId, delivered, asking]); });
      try {
        expect(await answer((await card())!.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
        expect(told).toEqual([["p_1", false, undefined]]);
      } finally { stop(); }
    });
  });

  test("reveals a scrolled-off Claude question without marking the wait answered, and waits for the pill to move on", async () => {
    const scrolled = readFileSync(new URL("../fixtures/claude-ask-2.1.352-scrolled-110.txt", import.meta.url), "utf8");
    const question = readFileSync(new URL("../fixtures/claude-ask-2.1.352-one-110.txt", import.meta.url), "utf8");
    await withPane("claude", "blocked", scrolled, async (pane) => {
      const told: [string, boolean, string | undefined][] = [];
      const stop = onPromptAnswering((paneId) => (delivered, asking) => { told.push([paneId, delivered, asking]); });
      let readsAfterSend = 0;
      let sentAt = false;
      pane.onSent = (sent) => { if (sent === "text:\u001b[1;5F") sentAt = true; };
      pane.onRead = () => {
        if (!sentAt) return;
        readsAfterSend += 1;
        // reveal the dialog on a later poll so formMovedOn must wait for the pill to disappear
        if (readsAfterSend === 2) pane.screen = question;
      };
      try {
        const prompt = (await card())!;
        expect(labels(prompt)).toEqual(["Show the question"]);
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        expect(pane.sent).toEqual(["text:\u001b[1;5F"]);
        expect(readsAfterSend).toBeGreaterThanOrEqual(2);
        expect(told).toEqual([["p_1", false, undefined]]);
        expect((await card())?.question).toBe("Pick A or B?");
      } finally { stop(); }
    });
  });

  test("presses no Enter into a menu that took the place of the card's under its moves", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = menu(DELETE, 1, "Branch cleanup"); };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
  });

  test.each(editorCases)("Claude verifies typed Enter when %s", async (_, change, status) => {
    await withPane("claude", "blocked", QUESTION(DATASETS, 2), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => {
        if (sent === "text:card words") pane.screen = change(QUESTION([...DATASETS.slice(0, 2), "card words"], 2));
        if (sent === "enter") pane.screen = "❯";
      };
      const result = await answer(prompt.id, { custom_text: "card words" });
      expect([result, pane.sent]).toEqual(status === 200
        ? [{ status: 200, code: undefined }, ["text:card words", "enter"]]
        : [{ status: 409, code: "prompt_changed" }, ["text:card words"]]);
    });
  });

  test("types a custom answer only into the question it was written for", async () => {
    await withPane("claude", "blocked", QUESTION(DATASETS, 0), async (pane) => {
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = QUESTION(DATASETS, ++at);
        if (sent.startsWith("text:")) pane.screen = QUESTION([...DATASETS.slice(0, 2), sent.slice(5)], at);
        if (sent === "enter") pane.screen = "❯";
      };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { custom_text: "the internal set" })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "text:the internal set", "enter"]);
    });
    await withPane("claude", "blocked", QUESTION(DATASETS, 0), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = QUESTION(["main", "release", "Type something."], 2); };
      expect(await answer(prompt.id, { custom_text: "the internal set" })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
  });

  test("answers dsh-tui's question only while herdr reports dsh waiting on its user", async () => {
    const dsh = (name: string) => readFileSync(new URL(`../fixtures/dsh-question-0.20.0-${name}.txt`, import.meta.url), "utf8");
    await withPane("dsh-tui", "blocked", dsh("q1"), async (pane) => {
      pane.onSent = (key) => { if (key === "down") pane.screen = dsh("q1-down"); };
      const prompt = (await card())!;
      expect(prompt.kind).toBe("question");
      // herdr no longer reports dsh waiting at the key's own look: dsh died under the answer, its panel still drawn
      expect(await answer(prompt.id, { option_index: 1 }, { beforeKey: async () => { pane.status = "idle"; } })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      pane.status = "blocked";
      const again = (await card())!;
      expect(await answer(again.id, { option_index: 1 }, { beforeKey: async () => undefined })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter"]);
    });
  });

  test("starts nothing that cannot be undone for a request that was given up", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      moving(pane, RESUME);
      const prompt = (await card())!;
      const abort = new AbortController();
      const moved = pane.onSent!;
      pane.onSent = (sent) => { moved(sent); abort.abort(); };
      const url = new URL("http://127.0.0.1/api/pane/prompt/answer");
      const response = (await handlePromptRequest(new Request(url, { method: "POST", signal: abort.signal, body: JSON.stringify({ pane_id: "p_1", prompt_id: prompt.id, option_index: 1 }) }), url))!;
      expect(response.status).toBe(409);
      expect(pane.sent).toEqual(["down"]);
    });
  });

  test("submits a one-question current OMP multi dialog with Enter", async () => {
    const screen = `
╭─ Ask ───────────────────────────╮
│ Which checks should run?        │
├────────────────────────────────┤
│❯ ☐ Unit tests                   │
│  ☐ Browser checks               │
│  ○ Other (type your own)        │
├────────────────────────────────┤
│ ␠ toggle · ⏎ submit · ↑/↓ move · Tab/←/→ question · ⎋ cancel │
╰────────────────────────────────╯
`;
    await withPane("omp", "blocked", screen, async (pane) => {
      let checked = false;
      pane.onSent = (sent) => {
        if (sent === "space") checked = !checked;
        if (sent === "enter") pane.screen = "Fictional OMP answer submitted";
      };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_indices: [0] })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["space", "enter"]);
      expect(checked).toBe(true);
      expect(pane.screen).toBe("Fictional OMP answer submitted");
    });
  });

  test("stops a multiple choice answer when Claude closes the dialog after the first tick", async () => {
    await withPane("claude", "blocked", CHECKS(KINDS, 0), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = "Working…\n"; };
      expect(await answer(prompt.id, { option_indices: [0, 1] })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  test("Codex back at work says nothing about a question in its queue", async () => {
    const open = "\n• Queued follow-up inputs\n  Which split?\n  › 1. train\n    2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n";
    await withPane("codex", "working", open, async (pane) => {
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "down") { at += 1; pane.screen = open.replace("› 1. train\n    2. test", "  1. train\n  › 2. test"); }
        // Codex asks while it works, and herdr reports it working again under the answer's move
        promptWaitEnded("p_1");
        if (sent === "enter") pane.screen = "› Ask Codex to do anything\n";
      };
      const prompt = (await card())!;
      promptWaitEnded("p_1");
      expect((await card())!.id).toBe(prompt.id);
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(at).toBe(1);
      expect(pane.sent).toEqual(["down", "enter"]);
    });
  });

  test("sends no further arrow into omp's input once its model picker closes under the moves", async () => {
    await withPane("omp", "idle", ompPicker(0), async (pane) => {
      const prompt = (await card())!;
      // Esc in the terminal right after the first ↓: omp's input box takes ↑/↓ as its history
      pane.onSent = (sent) => { if (sent === "down") pane.screen = "\n> \n"; };
      const result = await answer(prompt.id, { option_index: 2 });
      expect(pane.sent, "a closed picker must not receive the remaining arrows").toEqual(["down"]);
      expect(result).toEqual({ status: 409, code: "prompt_changed" });
    });
  });

  describe("Hermes's question, changed in the terminal between the last look and a key", () => {
    const hermes = (question: string, at: number, ticked: number[] = [], multi = false) => `\n ask 1 question\n ▸ ${question}\n${["Red", "Blue", "Green"].map((row, index) => `   ${at === index ? "▸" : " "} ${multi ? (ticked.includes(index) ? "[x] " : "[ ] ") : ""}${index + 1}. ${row}`).join("\n")}\n   ${at === 3 ? "▸" : " "} 4. Other (type your answer)\n 0/1 answered · ${multi ? "Space toggle · " : ""}↑/↓ select · Enter confirm and continue · Tab/Shift+Tab switch question · Esc/Ctrl+C cancel\n ─ (⌐■_■) deliberating…  · 10s │ opus 5.5\n`;

    test.each(editorCases)("Hermes verifies typed Enter when %s", async (_, change, status) => {
      const initial = hermes("Pick a colour", 0);
      const editor = (text: string) => initial.replace(/^ {3,}.*\n/gm, "").replace(" 0/1 answered", `   > ${text}\n 0/1 answered`);
      await withPane("hermes", "blocked", initial, async (pane) => {
        let at = 0;
        const prompt = (await card())!;
        pane.onSent = (sent) => {
          if (sent === "down") pane.screen = hermes("Pick a colour", ++at);
          if (sent === "enter") pane.screen = editor("");
          if (sent === "text:card words") pane.screen = change(editor(sent.slice(5)));
        };
        const result = await answer(prompt.id, { custom_text: "card words" });
        const sent = ["down", "down", "down", "enter", "ctrl+k", "ctrl+u", "text:card words"];
        expect([result, pane.sent]).toEqual(status === 200
          ? [{ status: 200, code: undefined }, [...sent, "enter"]]
          : [{ status: 409, code: "prompt_changed" }, sent]);
      });
    });

    for (const [moveOn, read] of [[2, "the read before Enter"], [3, "the settling read before Enter"]] as const) {
      test(`an arrow pressed in the terminal by ${read}: no Enter on the row it moved to`, async () => {
        await withPane("hermes", "blocked", hermes("Pick a colour", 0), async (pane) => {
          const prompt = (await card())!;
          let reads = 0;
          pane.onSent = (sent) => { if (sent === "down") { pane.screen = hermes("Pick a colour", 1); reads = 0; } };
          pane.onRead = () => { reads += 1; if (pane.sent.length > 0 && reads === moveOn) pane.screen = hermes("Pick a colour", 2); };
          const result = await answer(prompt.id, { option_index: 1 });
          expect(reads, "the cursor moved under the answer").toBeGreaterThanOrEqual(moveOn);
          expect(pane.sent, "Enter would answer Green, not the Blue tapped on the card").toEqual(["down"]);
          expect(result).toEqual({ status: 409, code: "prompt_changed" });
        });
      });
    }

    test("a multi-select answer stops once the terminal ticks a row the answer's next Space would untick", async () => {
      await withPane("hermes", "blocked", hermes("Pick colours", 0, [], true), async (pane) => {
        const prompt = (await card())!;
        let at = 0;
        const ticked: number[] = [];
        pane.onSent = (sent) => {
          if (sent === "down") at += 1;
          if (sent === "space") ticked.push(at, ...(ticked.length === 0 ? [2] : []));
          pane.screen = hermes("Pick colours", at, ticked, true);
        };
        const result = await answer(prompt.id, { option_indices: [0, 2] });
        expect(pane.sent, "a second Space on Green would untick it and Enter would lock Red alone").toEqual(["space", "down", "down"]);
        expect(result).toEqual({ status: 409, code: "prompt_changed" });
      });
    });

    test("a multi-select answer stops once the terminal switches to another question after the first tick", async () => {
      await withPane("hermes", "blocked", hermes("Pick colours", 0, [], true), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = (sent) => { if (sent === "space") pane.screen = hermes("Pick more colours", 0, [], true); };
        const result = await answer(prompt.id, { option_indices: [0, 2] });
        expect(pane.sent, "the other question must not take the remaining moves, ticks or Enter").toEqual(["space"]);
        expect(result).toEqual({ status: 409, code: "prompt_changed" });
      });
    });
  });

  test("types no s once the switch did not flip under the Tab, or ▲ moved with it", async () => {
    // a Tab the slider never took (the switch drawn as before): `s` would apply only the level
    await withPane("claude", "idle", claudeEffort(2), async (pane) => {
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 5 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["tab"]);
    });
    await withPane("claude", "idle", claudeEffort(2), async (pane) => {
      pane.onSent = (sent) => { if (sent === "tab") pane.screen = claudeEffort(3, CLAUDE_EFFORT_HINT, "on"); };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 5 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["tab"]);
    });
  }, 20_000);

  test("still offers the fallback card for a Claude dialog no reader knows, drawn between two rules", async () => {
    const rule = "─".repeat(80);
    await withPane("claude", "blocked", `● Earlier output\n${rule}\n New MCP server found in .mcp.json: tools\n Use this server?\n${rule}\n Enter to confirm · Esc to cancel\n`, async () => {
      expect((await card())?.title).toBe("Waiting for input");
    });
  });

  test("takes the key Codex's footer names for the row the cursor is on, and never Enter where it offers s", async () => {
    // a model with a single reasoning level picks from the first list: its row's footer offers s,
    // and Enter there would save it as the default
    const single = (row: number) => row === 3 ? CODEX_PICKS : CODEX_OPENS;
    await withPane("codex", "done", codexModels(1, single), async (pane) => {
      let at = 1;
      pane.onSent = (sent) => { if (sent === "down") at += 1; pane.screen = codexModels(at, single); };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "text:s"]);
    });
    await withPane("codex", "done", codexLevels(1), async (pane) => {
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["text:s"]);
    });
    // Ultra's footer says apply for Enter: s all the same
    const advanced = (at: number) => codexList("Advanced Reasoning", [["Max", "For difficult problems"], ["Ultra", "For demanding work"]], at, (row) => row === 1 ? "  enter apply · s session · esc back" : CODEX_PICKS).replace(" (current)", "          ");
    await withPane("codex", "done", advanced(0), async (pane) => {
      pane.onSent = (sent) => { if (sent === "down") pane.screen = advanced(1); };
      const prompt = (await card())!;
      expect(labels(prompt)).toEqual(["Max", "Ultra"]);
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "text:s"]);
    });
  });

  test.each(["feedback", "plan"])("withholds Enter after a different %s replaces Claude's feedback editor", async change => {
    const screen = (plan: string, edit: string) => `Ready to code?\nHere is Claude's plan:\n${plan}\nClaude has written up a plan and is ready to execute. Would you like to proceed?\n${rows(["Yes, auto-accept edits", "Yes, manually approve edits", edit], 2, true, "")}\n     shift+tab to approve with this feedback\n`;
    await withPane("claude", "blocked", screen("First plan", "Tell Claude what to change"), async pane => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = change === "plan" ? screen("Second plan", "Keep the intro") : screen("First plan", "Remove the intro"); };
      expect(await answer(prompt.id, { custom_text: "Keep the intro" })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["text:Keep the intro"]);
    });
  });

  test("presses nothing in Codex's list once it is not the list, or the row, that was tapped", async () => {
    await withPane("codex", "done", codexLevels(1), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = codexLevels(2, "GPT-6-Sol"); };
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
    await withPane("codex", "done", codexLevels(1), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = `${CODEX_HEAD}› Ask Codex to do anything\n\n  GPT-6-Astra medium · main\n`; };
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
    await withPane("codex", "done", codexLevels(1), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = codexLevels(2).replace(CODEX_PICKS, "  enter default · esc back"); };
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
    // a level's row whose footer turns out to say Enter opens a list: no Enter goes into a list
    // of levels, where the rows beside it save a default on that key
    const opening = (at: number) => codexList("Select Reasoning Level for GPT-6-Astra", CODEX_LEVELS, at, (row) => row === 2 || row === 4 ? CODEX_OPENS : CODEX_PICKS);
    await withPane("codex", "done", opening(1), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => { if (sent === "down") pane.screen = opening(2); };
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
  }, 20_000);

  test("offers no fallback card, and holds pending input, over an effort slider whose hint the reader cannot take", async () => {
    // a hint cut inside a word, and one without the session-only key: the slider's Enter still
    // saves the level as the default, so neither the fallback card nor a pending message may press it
    const unread = [
      claudeEffort(2, "  ←/→ to adjust · Enter to confirm · s for this ses\n  sion only · Esc to cancel"),
      claudeEffort(2, "  ←/→ to adjust · Enter to confirm · Esc to cancel"),
    ];
    for (const screen of unread) {
      expect(parseInteractivePrompt("claude", screen)).toBeNull();
      expect(parseFallbackPrompt("claude", screen).options.map((option) => option.label)).toContain("Enter");
      expect(registry.waits("claude", screen)).toBe(true);
      await withPane("claude", "blocked", screen, async () => {
        expect(await card()).toBeNull();
      });
    }
    expect(registry.waits("claude", `${unread[1]}Some later output\n`)).toBe(false);
  });

  test("goes on ticking a multiple choice whose descriptions a narrowed pane wraps", async () => {
    const described = (at: number, ticked: number[], narrow: boolean) => `
☐ Checks

Which checks should run?

${at === 0 ? "❯" : " "} 1. [${ticked.includes(0) ? "✓" : " "}] Lint
     ${narrow ? "Run the linters over\n     the whole repository" : "Run the linters over the whole repository"}
${at === 1 ? "❯" : " "} 2. [${ticked.includes(1) ? "✓" : " "}] ${narrow ? "Tests, unit and\n     integration" : "Tests, unit and integration"}
     ${narrow ? "Run every suite, which takes\n     about ten minutes" : "Run every suite, which takes about ten minutes"}
${at === 2 ? "❯" : " "} 3. Type something.
────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;
    await withPane("claude", "blocked", described(0, [], false), async (pane) => {
      let at = 0;
      const ticked: number[] = [];
      pane.onSent = (sent) => { if (sent === "down") at += 1; if (sent === "enter") ticked.push(at); pane.screen = described(at, ticked, true); };
      const prompt = (await card())!;
      expect(prompt.options[0]!.description).toBe("Run the linters over the whole repository");
      expect(await answer(prompt.id, { option_indices: [0, 1] })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["enter", "down", "enter", "right"]);
    });
  });

  test("a read held up before its screen read ends the asking its empty screen shows", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      pane.nextSnapshotDelay = 300;
      const held = card();
      const abort = new AbortController();
      pane.onRead = () => abort.abort();
      expect((await answer(first.id, { option_index: 0 }, { signal: abort.signal })).status).toBe(409);
      pane.onRead = undefined;
      expect(pane.sent).toEqual([]);
      pane.screen = "Working…\n";
      pane.status = "working";
      expect(await held).toBeNull();
      pane.screen = menu(RESUME);
      pane.status = "blocked";
      expect((await card())!.id).not.toBe(first.id);
    });
  });

  test("refuses an answer to a prompt that went away and was asked again", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      pane.screen = "Working…\n";
      pane.status = "working";
      expect(await card()).toBeNull();
      pane.screen = menu(RESUME);
      pane.status = "blocked";
      const second = (await card())!;
      expect(labels(second)).toEqual(labels(first));
      expect(second.id).not.toBe(first.id);
      expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      expect(await answer(second.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  test("takes only Hermes itself as the foreground that may take an approval's keys", () => {
    for (const argv of [["/usr/local/bin/hermes"], ["hermes"], ["/usr/bin/python3", "/home/u/.local/bin/hermes", "chat"], ["python3.14", "-u", "/opt/hermes/bin/hermes"],
      ["python3", "-X", "utf8", "/opt/hermes/bin/hermes"], ["python3", "-IsX", "utf8", "/opt/hermes/bin/hermes"]]) {
      expect([argv, isHermesForeground({ argv })]).toEqual([argv, true]);
    }
    for (const argv of [[...hermesLauncherArgv, "--run-module", "http.server"], ["python3", "-c", "print(1)", "/tmp/hermes"], ["python3", "-m", "http.server", "hermes"], ["python3", "/tmp/forge.py", "/tmp/hermes"], ["/bin/zsh"], ["node", "/tmp/hermes"],
      // combined flags: /tmp/hermes is -X's value, and -c's code runs
      ["python3", "-uX", "/tmp/hermes", "-c", "print(1)"], ["python3", "-uc", "print(1)", "/tmp/hermes"], ["python3", "--check-hash-based-pycs", "always", "/tmp/hermes"]]) {
      expect([argv, isHermesForeground({ argv })]).toEqual([argv, false]);
    }
  });

  describe.each(["q1", "review"] as const)("OmO %s editor", (part) => {
    const recorded = (name: string) => readFileSync(new URL(`../fixtures/question-steps-omo-5.1.51-${name}.txt`, import.meta.url), "utf8");
    const initial = recorded(part);
    const editing = part === "q1" ? recorded("q1-typing").replace("> x\n", ">\n") : initial;
    test.each(editorCases)("verifies typed Enter when %s", async (_, change, status) => {
      await withPane("omo", "blocked", initial, async (pane) => {
        const prompt = (await card())!;
        const open = part === "q1" ? ["backspace", "down", "down", "enter"] : [];
        pane.onSent = (sent) => {
          if (sent === "enter" && pane.sent.length === open.length) pane.screen = editing;
          if (sent === "text:card words") pane.screen = change(editing.replace(/^>$/m, "> card words"));
          if (sent === "enter" && pane.sent.length > open.length) pane.screen = "❯";
        };
        const result = await answer(prompt.id, { custom_text: "card words" });
        expect([result, pane.sent]).toEqual(status === 200
          ? [{ status: 200, code: undefined }, [...open, "text:card words", "enter"]]
          : [{ status: 409, code: "prompt_changed" }, [...open, "text:card words"]]);
      });
    });
  });

  test.skipIf(process.platform === "win32")("refuses a stale Yes when branch output follows OmO usage", async () => {
    const screen = dialog("Allow upload?", ["Yes", "No"], 0) + "TPS 129.5 tok/s. Cache hit 96.8%, 615.2s\n";
    for (const output of ["branch: [--help]", "branch: [deleted]", "branch: ???", "worktree: --help", "branch: dev"]) {
      await withPane("pi", "idle", screen, async (pane) => {
        const prompt = (await card())!;
        expect(prompt.kind).toBe("approval");
        pane.screen += output + "\n";
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
      });
    }
  });

  test.skipIf(process.platform === "win32")("sends Yes for OmO's usage and team rows in order", async () => {
    const select = dialog("Allow upload?", ["Yes", "No"], 0);
    const compact = select.replace(FOOTER, "\n~/project • 7.8K/200K (3.9%) (auto) ...\n");
    const team = "TPS 129.5 tok/s. Cache hit 96.8%, 615.2s\nteam:abc123:omo-\n";
    for (const screen of [select, compact]) {
      await withPane("pi", "idle", screen + team, async (pane) => {
        const prompt = (await card())!;
        expect(prompt.kind).toBe("approval");
        expect(prompt.options.map(option => option.label)).toEqual(["Yes", "No"]);
        expect(await answer(prompt.id, { option_index: 0 })).toMatchObject({ status: 200 });
        expect(pane.sent).toEqual(["enter"]);
      });
    }
  });

  describe("moves to a row that is not the cursor's and answers it", () => {
    const rule = "─".repeat(120);
    const omoFooter = `${rule}\n/private/tmp/omo-ask${" ".repeat(74)}[----------] 42K/1M (4.2%)\n${" ".repeat(86)}claude-opus-5-5 · high · OmO 5.1.7\n`;
    const mark = (at: number, row: number, on = "❯") => at === row ? on : " ";
    const cases: { name: string; agent: string; status?: string; rows: number; start?: number; draw: (at: number, ticked: number[]) => string; choice: Parameters<typeof answer>[1]; sent: string[] }[] = [
      {
        name: "omp's permission: Deny", agent: "omp", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n╭─ Permission ────────────╮\n│ Allow tool: bash        │\n│ curl -I example.com     │\n│${mark(at, 0)} Approve               │\n│${mark(at, 1)} Deny                  │\n╰─────────────────────────╯\n`,
      },
      {
        name: "omp's question", agent: "omp", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => OMP(TARGETS, at),
      },
      {
        name: "omp's multiple choice", agent: "omp", rows: 4, choice: { option_indices: [0, 2] }, sent: ["space", "down", "down", "space", "tab", "enter"],
        draw: (at, ticked) => `\n╭─ Ask ───────────────────╮\n│ Which checks?           │\n├─────────────────────────┤\n${["Lint", "Tests", "Build", "Other (type your own)"].map((row, index) => `│${mark(at, index)} ${ticked.includes(index) ? "☑" : "☐"} ${row}`).join("\n")}\n├─────────────────────────┤\n│ Space/Enter toggle · n note · ↑/↓ move · Tab/←/→ · Esc cancel\n╰─────────────────────────╯\n`,
      },
      {
        name: "Codex's approval", agent: "codex", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\nWould you like to run the following command?\necho first\n${mark(at, 0, "›")} 1. Yes, proceed\n${mark(at, 1, "›")} 2. Yes, and don't ask again for this command\n${mark(at, 2, "›")} 3. No, cancel\nPress enter to confirm or esc to cancel\n`,
      },
      {
        name: "Codex's question", agent: "codex", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\nWhich backend?\n\n${mark(at, 0, "›")} 1. CUDA\n${mark(at, 1, "›")} 2. CPU\n${mark(at, 2, "›")} 3. None of the above  Add details in notes (tab).\n\ntab to add notes | enter to submit answer | esc to interrupt\n`,
      },
      {
        name: "Claude's approval, to its last row", agent: "claude", rows: 3, choice: { option_index: 2 }, sent: ["down", "down", "enter"],
        draw: (at) => `\nBash command\n\n  curl -I https://example.com\n  Fetch HTTP headers.\n\nThis command requires approval\n\nDo you want to proceed?\n${mark(at, 0)} 1. Yes\n${mark(at, 1)} 2. Yes, and don’t ask again for: curl *\n${mark(at, 2)} 3. No\n\nEsc to cancel · Tab to amend · ctrl+e to explain\n`,
      },
      {
        name: "Claude's plan", agent: "claude", rows: 4, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\nReady to code?\n\nHere is Claude's plan:\nAdd a heading to the README file.\n\nClaude has written up a plan and is ready to execute. Would you like to proceed?\n\n${mark(at, 0)} 1. Yes, auto-accept edits\n${mark(at, 1)} 2. Yes, manually approve edits\n${mark(at, 2)} 3. No, refine with Ultraplan on Claude Code on the web\n${mark(at, 3)} 4. Tell Claude what to change\n     shift+tab to approve with this feedback\n`,
      },
      {
        name: "Claude's review of its answers: Cancel", agent: "claude", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n←  ☒ Route  ☒ Author  ✔ Submit  →\nReview your answers\n ● Which way should the PR go?\n   → Log in as owner\n ● Who should author the commits?\n   → Repo owner\nReady to submit your answers?\n${mark(at, 0)} 1. Submit answers\n${mark(at, 1)} 2. Cancel\n`,
      },
      {
        name: "Claude's folder-trust check", agent: "claude", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n Accessing workspace:\n\n /home/user/projects/new-app\n\n Quick safety check: Is this a project you created or one you trust?\n\n ${mark(at, 0)} No, exit\n ${mark(at, 1)} Yes, I trust this folder\n\n Enter to confirm · Esc to cancel\n`,
      },
      {
        name: "Antigravity's folder trust: Cancel (exit)", agent: "agy", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => readFileSync(join(import.meta.dir, "../fixtures/agy-1.5.20-trust.txt"), "utf8")
          .replace("> Yes, I trust this folder\n  No, exit", `${mark(at, 0, ">")} Yes, I trust this folder\n${mark(at, 1, ">")} No, exit`),
      },
      {
        name: "Devin's folder trust at rest: Cancel (exit)", agent: "devin", status: "idle", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => readFileSync(join(import.meta.dir, "../fixtures/devin-3000.12.43-trust.txt"), "utf8")
          .replace(" ❭ 1 Yes, trust\n   2 No, exit", ` ${mark(at, 0, "❭")} 1 Yes, trust\n ${mark(at, 1, "❭")} 2 No, exit`),
      },
      {
        name: "pi's confirmation: No", agent: "pi", status: "idle", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `────────────────────────────────────────\n\n Clear session?\n All messages will be lost.\n\n${[" Yes", " No"].map((row, index) => `${at === index ? " →" : "  "}${row}`).join("\n")}\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n────────────────────────────────────────${FOOTER}`,
      },
      {
        name: "pi's model list", agent: "pi", status: "idle", rows: 2, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `────────────────────────────────────────\n\nOnly showing models from configured providers. Use /login to add providers.\n>\n\n${at === 0 ? "→" : " "} ✓ vllm/Qwen/Qwen3.8-27B [lwsa-platform] · default\n${at === 1 ? "→" : " "}   vllm-flash/Qwen3.8-Flash-Next [lwsa-platform]\n Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel\n────────────────────────────────────────${FOOTER}`,
      },
      {
        name: "pi's thinking level, reread at a narrower width", agent: "pi", status: "idle", rows: 3, start: 2,
        choice: { option_index: 0 }, sent: ["up", "up", "enter"], draw: (at) => piThinking(at, at === 0),
      },
      {
        name: "OmO's model list", agent: "omo", status: "idle", rows: 3, choice: { option_index: 2 }, sent: ["down", "down", "enter"],
        draw: (at) => `Only showing models from configured providers. Use /login to add providers.\nenter select  ctrl+s select as default  ctrl+f favorite\n>\n${["claude-opus-4-8 [anthropic] ✓", "claude-fable-5 [anthropic]", "gpt-5.5 [chatgpt-subscription]"].map((row, index) => `${at === index ? "→" : " "}   ${row}`).join("\n")}\n  Model Name: Claude Opus 4.8\n${"─".repeat(40)}\n/tmp/app • $0.000 (sub) • 0/1M (0.0%) (auto)  (anthropic) claude-opus-4-8 • effort medium\n(😺 OmO Native)\n`,
      },
      {
        name: "omp's model picker, over the rule between its recent model and the rest", agent: "omp", status: "idle", rows: 3, choice: { option_index: 2 },
        sent: ["down", "down", "enter"],
        draw: (at) => ompPicker(at),
      },
      {
        // the last row drawn carries the cursor where it carried `↓`, under another effort line
        name: "Claude's model list, to the last row it draws", agent: "claude", status: "idle", rows: 10, start: 1, choice: { option_index: 9 },
        sent: [...Array.from({ length: 8 }, () => "down"), "text:s"],
        draw: (at) => claudeModelList(at),
      },
      {
        name: "Codex's model list: Enter, which there only opens the model's levels", agent: "codex", status: "done", rows: 7, start: 1, choice: { option_index: 4 },
        sent: ["down", "down", "down", "enter"],
        draw: (at) => codexModels(at),
      },
      {
        name: "Codex's reasoning levels: s, for this session", agent: "codex", status: "done", rows: 5, start: 1, choice: { option_index: 3 },
        sent: ["down", "down", "text:s"],
        draw: (at) => codexLevels(at),
      },
      {
        name: "Codex's reasoning levels, from the row that opens the advanced ones up to a level: s", agent: "codex", status: "done", rows: 5, start: 4, choice: { option_index: 0 },
        sent: ["up", "up", "up", "up", "text:s"],
        draw: (at) => codexLevels(at),
      },
      {
        name: "omo's review, from its comment up to an answer", agent: "pi", rows: 3, start: 2, choice: { option_index: 2 }, sent: ["up", "enter"],
        draw: (at) => `\n [표시 위치] [월 한도] wait for answer\n\n${rule}\n\n Ask user · 30m\n   표시 위치 ✓    월 한도 ✓  → Submit\n Review your answers\n ${at === 0 ? "→" : " "} 표시 위치: 설정 > 음성 입력 (추천)\n ${at === 1 ? "→" : " "} 월 한도: 월 $5 한도\n\n Comment (optional; unanswered questions are reported)\n>\n Submit (2/2 answered)\n ${at === 2 ? "enter submit  ↑ review answers  shift+tab back  tab next question  esc back" : "enter edit answer  ↑↓ move  tab next question  esc back"}\n${omoFooter}`,
      },
      {
        name: "Hermes's clarify question: Blue", agent: "hermes", rows: 3, choice: { option_index: 1 }, sent: ["down", "enter"],
        draw: (at) => `\n ask 1 question\n ▸ Pick a colour\n${["Red (Recommended)", "Blue", "Other (type your answer)"].map((row, index) => `   ${at === index ? "▸" : " "} ${index + 1}. ${row}`).join("\n")}\n 0/1 answered · ↑/↓ select · Enter confirm and continue · Tab/Shift+Tab switch question · Esc/Ctrl+C cancel\n ─ (⌐■_■) deliberating…  · 10s │ opus 5.5\n`,
      },
      {
        name: "Hermes's multi-select question: Red and Blue", agent: "hermes", rows: 4, choice: { option_indices: [0, 1] }, sent: ["space", "down", "space", "enter"],
        draw: (at, ticked) => `\n ask 1 question\n ▸ Pick colours\n${["Red", "Blue", "Green"].map((row, index) => `   ${at === index ? "▸" : " "} ${ticked.includes(index) ? "[x]" : "[ ]"} ${index + 1}. ${row}`).join("\n")}\n   ${at === 3 ? "▸" : " "} 4. Other (type your answer)\n 0/1 answered · Space toggle · ↑/↓ select · Enter confirm and continue · Tab/Shift+Tab switch question · Esc/Ctrl+C cancel\n ─ (⌐■_■) deliberating…  · 10s │ opus 5.5\n`,
      },
    ];
    for (const { name, agent, status = "blocked", rows, start = 0, draw, choice, sent } of cases) {
      test(name, async () => {
        await withPane(agent, status, draw(start, []), async (pane) => {
          let at = start;
          const ticked: number[] = [];
          pane.onSent = (key) => {
            if (key === "down") at = Math.min(rows - 1, at + 1);
            if (key === "up") at = Math.max(0, at - 1);
            if (key === "space") ticked.push(at);
            pane.screen = draw(at, ticked);
          };
          const prompt = (await card())!;
          expect(prompt).not.toBeNull();
          expect(await answer(prompt.id, choice)).toEqual({ status: 200, code: undefined });
          expect(pane.sent).toEqual(sent);
        });
      });
    }
  });
});
