import { describe, expect, test } from "bun:test";

import { readFileSync } from "node:fs";

import { join } from "node:path";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";

import { openOmoAsks } from "../agents/omo/omo-questions.ts";

import { promptWaitEnded } from "./prompt-askings.ts";
import { answerKeys } from "./prompt-answer-keys.ts";
import { parseInteractivePrompt, onPromptAnswering } from "./prompt-read.ts";

import { parseFallbackPrompt } from "../dialogs/fallback.ts";

import { ANSI_RE } from "../dialogs/shared.ts";
import { hermesLauncherArgv } from "../fixtures/hermes-installed-launcher.ts";

import { labels, CLAUDE_EFFORT_HINT, CLAUDE_MODEL_CLOSED, CLAUDE_MODEL_HINT, CLAUDE_ULTRACODE_SET, claudeEffort, claudeFruitQuestion, claudeModelList, codexModels, piThinking } from "./prompt.fixture.ts";

import { answer, card, withPane, heldScreen, twoShared, decoyShared, clippedSharedForm, menu, RESUME, gjcSelector, moving, gjcCustomScreen, openCodeEditorCases, dialog, ALLOW, rows, input, CHECKS, KINDS, ompPicker, pastSettle, type Pane } from "./prompt.answers.fixture.ts";

describe("an answer and the menu it was made for (3/4)", () => {
  // #2106 review: omp 18.13's approval menu on a terminal without extended key reporting, where Ctrl+J and Ctrl+M arrive
  // as LF and CR and Ctrl+Enter and Shift+Enter as CR, all read as Enter, which takes the highlighted row (Approve when the
  // panel opens); Ctrl+H and Ctrl+I arrive as Backspace and Tab. omp matches what arrives against its bindings: approve
  // first, then deny, then the arrows, then Enter
  test.each([
    ["Ctrl+J", "ctrl+j"], ["Ctrl+M", "ctrl+m"], ["Ctrl+\u23ce", "ctrl+enter"], ["\u21e7\u23ce", "shift+enter"], ["Ctrl+I", "ctrl+i"], ["\u238b", "esc"],
  ] as const)("denies when omp's Deny is bound to %s, on a terminal that delivers it as another key", async (deny, denyName) => {
    // two actions never share a binding: with Deny on Ctrl+\u23ce, Approve keeps only Ctrl+Q
    const approveDrawn = denyName === "ctrl+enter" ? "Ctrl+Q" : "Ctrl+\u23ce/Ctrl+Q";
    const approveNames = denyName === "ctrl+enter" ? ["ctrl+q"] : ["ctrl+enter", "ctrl+q"];
    const shown = readFileSync(new URL("../fixtures/omp-approval-18.13.2-unicode-wide.txt", import.meta.url), "utf8")
      .replace("Ctrl+\u23ce/Ctrl+Q approve \u00b7 \u238b deny \u00b7", `${approveDrawn} approve \u00b7 ${deny} deny \u00b7`);
    expect(shown).toContain(`${approveDrawn} approve \u00b7 ${deny} deny`);
    const rows = ["approved", "approved for the session", "denied"];
    const legacy = (key: string): string => /^(?:ctrl\+[jm]|(?:ctrl|shift)\+enter)$/.test(key) ? "enter"
      : key === "ctrl+h" ? "backspace" : key === "ctrl+i" ? "tab" : key;
    /** what omp 18.13 does with the keys the bridge sent, as a legacy terminal delivers them */
    const outcome = (sent: string[]): string => {
      let cursor = 0;
      for (const key of sent) {
        const received = legacy(key);
        if (approveNames.includes(received)) return "approved";
        if (received === denyName) return "denied";
        if (received === "up") cursor = (cursor + rows.length - 1) % rows.length;
        else if (received === "down") cursor = (cursor + 1) % rows.length;
        else if (received === "enter") return rows[cursor]!;
      }
      return "waiting";
    };
    // omp redraws its cursor as the arrows arrive, which the bridge reads back before it selects
    const lines = shown.split("\n");
    const top = lines.findIndex((line) => line.startsWith("\u2502 \u276f Approve "));
    expect(top).toBeGreaterThan(0);
    const drawn = (cursor: number) => lines.map((line, index) => index < top || index > top + 2 ? line
      : `\u2502 ${index - top === cursor ? "\u276f" : " "} ${line.slice(4)}`).join("\n");
    expect(drawn(0)).toBe(shown);
    for (const [option, expected] of [[2, "denied"], [0, "approved"], [1, "approved for the session"]] as const) {
      await withPane("omp", "blocked", shown, async (pane) => {
        let cursor = 0;
        pane.onSent = (key) => {
          if (key === "up") cursor = (cursor + rows.length - 1) % rows.length;
          else if (key === "down") cursor = (cursor + 1) % rows.length;
          pane.screen = drawn(cursor);
        };
        const shownCard = await card();
        expect(shownCard?.options.map((row) => row.label)).toEqual(["Approve", "Approve bash for this session", "Deny"]);
        expect(await answer(shownCard!.id, { option_index: option })).toEqual({ status: 200, code: undefined });
        expect(outcome(pane.sent), `${deny} option ${option}: ${pane.sent.join(",")}`).toBe(expected);
      });
    }
  });

  test("sends Claude's held message only as the card showed it: a box edited in the terminal refuses the answer", async () => {
    await withPane("claude", "idle", heldScreen("❯ helloworld test"), async (pane) => {
      const shown = (await card())!;
      expect(shown.body).toBe("helloworld test");
      pane.screen = heldScreen("❯ helloworld test and more");
      expect(await answer(shown.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      // sent from the terminal meanwhile: the hint lingers over an empty input
      pane.screen = heldScreen("❯");
      expect(await answer(shown.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(await answer(shown.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      pane.screen = heldScreen("❯ helloworld test");
      const again = (await card())!;
      expect(await answer(again.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  test("names no call for a clipped form that one open call fits twice and a decoy call once (#2092)", () => {
    expect(parseInteractivePrompt("pi", clippedSharedForm, null, false, openOmoAsks(decoyShared))).toMatchObject({ agent: "omo", kind: "question" });
    expect(parseInteractivePrompt("pi", clippedSharedForm, null, false, openOmoAsks(twoShared))).toBeNull();
    expect(parseInteractivePrompt("pi", clippedSharedForm, null, false, openOmoAsks(`${twoShared}${decoyShared}`))).toBeNull();
    const twoMulti = twoShared.replaceAll('"question":"Proceed', '"multiSelect":true,"question":"Proceed');
    expect(openOmoAsks(twoMulti)[0]!.questions.every((question) => question.multiSelect)).toBe(true);
    expect(parseInteractivePrompt("pi", clippedSharedForm, null, false, openOmoAsks(`${twoMulti}${decoyShared}`))).toMatchObject({ question: "Deploy now?" });
  });

  test.each([
    ["editor stays open", "notes.txt", "notes.txt", true],
    ["editor closes during the look", "notes.txt", "notes.txt", false],
    ["editor redraws a read late", "notes.txt", "", true],
    ["editor redraws a prefix first", "notes.txt", "not", true],
    ["editor changes whitespace", "notes.txt", "notes .txt", false],
    ["editor adds a nonbreaking space at a wrap", "notes.txt", "notes.\u00a0\ntxt", false],
    ["editor adds plain spaces at a wrap", "notes.txt", "notes.  \ntxt", false],
    ["editor wraps at a word", "new notes.txt", "new\nnotes.txt", true],
    ["editor wraps inside a word", "notes.txt", "notes.\ntxt", true],
  ] as const)("Antigravity write-in: %s", async (state, draft, drawn, submits) => {
    const initial = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");
    const selected = initial.replace("> 1. (Recommended) hello.txt", "  1. (Recommended) hello.txt").replace("  3. Write-in...", "> 3. Write-in...");
    const editor = (text: string) => selected.replace(/  ↑\/↓ Navigate[\s\S]*$/, `  Your answer:\n  > ${text}\n\nenter Submit · esc Back\n`);
    await withPane("agy", "blocked", initial, async (pane) => {
      const prompt = (await card())!;
      const text = `text:${draft}`;
      let reads = 0;
      if (state.startsWith("editor redraws")) {
        pane.onRead = () => { if (pane.sent.at(-1) === text && ++reads === 3) pane.screen = editor(draft); };
      }
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = pane.sent.length === 1
          ? initial.replace("> 1. (Recommended) hello.txt", "  1. (Recommended) hello.txt").replace("  2. bye.txt", "> 2. bye.txt") : selected;
        if (sent === "enter" && pane.sent.length === 3) pane.screen = editor("");
        if (sent === text) pane.screen = editor(drawn);
      };
      const beforeKey = async () => { if (state === "editor closes during the look" && pane.sent.at(-1) === text) pane.screen = "❯ unsent draft"; };
      expect(await answer(prompt.id, { custom_text: draft }, { beforeKey })).toEqual(submits
        ? { status: 200, code: undefined } : { status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down", "down", "enter", text, ...(submits ? ["enter"] : [])]);
    });
  });

  // a question taller than the pane, its header scrolled off, is never read whole: once a frame drawn in part would be
  // whole, the generic card answers it as before
  test("answers an Antigravity question no read takes whole with the generic card once a frame in part would be whole", () => pastSettle(async (advance) => {
    const cut = readFileSync(new URL("../fixtures/agy-1.5.19-ask.txt", import.meta.url), "utf8").split("\n").slice(3).join("\n");
    await withPane("agy", "blocked", cut, async () => {
      expect(await card()).toBeNull();
      advance(1_499);
      expect(await card()).toBeNull();
      advance(1);
      const shown = (await card())!;
      expect(shown.fallback).toBe(true);
      expect(shown.options.map((option) => option.label)).toContain("Enter");
    });
  }));

  test.each([
    ["Original draft", "Original\ndraft"],
    ["Original draft", "Orig\ninal draft"],
    ["Original > draft", "Original\n> draft"],
    ["Original  draft", "Original \n draft"],
  ])("submits soft-wrapped GJC draft %s from the live drawing while the viewport shows history", async (text, draft) => {
    await withPane("gjc", "blocked", gjcCustomScreen(), async (pane) => {
      pane.visibleScreen = "Earlier output\n\n❯ ";
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = gjcCustomScreen(1);
        else if (sent === "enter") pane.screen = gjcCustomScreen(1, "");
        else if (sent.startsWith("text:")) pane.screen = gjcCustomScreen(1, draft);
      };
      expect(await answer((await card())!.id, { custom_text: text })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter", `text:\u001b[200~${text}\u001b[201~`, "enter"]);
    });
  });

  test("recognizes numbered GJC Other before the clarification row and refuses control characters", () => {
    const prompt = parseFallbackPrompt("gjc", gjcCustomScreen().replace("Other (type your own)", "2. Other (type your own)"));
    expect(prompt.custom_option_index).toBe(1);
    expect(() => answerKeys(prompt, { option_index: 1 })).toThrow();
    expect(() => answerKeys(prompt, { custom_text: "bad\u001b[201~input" })).toThrow();
    expect(() => answerKeys(prompt, { custom_text: "Use\nthe terminal" })).toThrow();
  });

  test("answers a framed GJC question across unrelated output and status redraws", async () => {
    const screen = (at: number, tick: number) => `Output ${tick}\n◷ 12h${tick}m\n──────────────\n\n${gjcSelector(at)}\n──────────────\n`;
    await withPane("gjc", "blocked", screen(0, 23), async (pane) => {
      const prompt = (await card())!;
      pane.screen = screen(0, 24);
      pane.onSent = (sent) => { if (sent === "down") pane.screen = screen(1, 25); };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter"]);
    });
  });

  test("tells its listeners as an answer begins, before any key, and once it was delivered to a card the agent waits on", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      moving(pane, RESUME);
      const told: string[] = [];
      const stop = onPromptAnswering((paneId) => {
        told.push(`${paneId} begins after ${pane.sent.length} keys`);
        return (delivered) => { told.push(`${delivered ? "delivered" : "not delivered"} after ${pane.sent.length} keys`); };
      });
      try {
        expect(await answer((await card())!.id, { option_index: 2 })).toEqual({ status: 200, code: undefined });
        expect(told).toEqual(["p_1 begins after 0 keys", "delivered after 3 keys"]);
      } finally { stop(); }
    });
  });

  test("waits out a screen caught half drawn after a move", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const prompt = (await card())!;
      // the ↓ clears the menu before it draws it again: a read in between finds no menu at all
      pane.onSent = (sent) => {
        if (sent !== "down") return;
        pane.screen = "";
        setTimeout(() => { pane.screen = menu(RESUME, 1); }, 80);
      };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter"]);
    });
  });

  test.each(openCodeEditorCases)("OpenCode v1 verifies typed Enter when %s", async (_, change, status, text) => {
    const initial = readFileSync(new URL("../fixtures/opencode-question-1.2.27-single-wide.txt", import.meta.url), "utf8");
    // OpenCode's question.tsx draws the textarea under the last option, indented like a description.
    const editor = (text: string) => initial.replace("┃  3. Type your own answer\n", `┃  3. Type your own answer\n  ┃     ${text}\n`);
    await withPane("opencode", "blocked", initial, async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => {
        if (sent === "text:3") pane.screen = editor("Type your own answer");
        if (sent === `text:${text}`) pane.screen = change(editor(sent.slice(5)));
      };
      const result = await answer(prompt.id, { custom_text: text });
      const sent = ["text:3", `text:${text}`];
      expect([result, pane.sent]).toEqual(status === 200
        ? [{ status: 200, code: undefined }, [...sent, "enter"]]
        : [{ status: 409, code: "prompt_changed" }, sent]);
    });
  });

  test("Claude multi-select sends no Enter when the question closes during the look after Down", async () => {
    await withPane("claude", "blocked", claudeFruitQuestion("Other"), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => {
        if (sent === "text:Kiwi") pane.screen = claudeFruitQuestion("Other", "Kiwi");
        if (sent === "down") pane.screen = claudeFruitQuestion("Submit", "Kiwi");
      };
      const beforeKey = async () => { if (pane.sent.at(-1) === "down") pane.screen = "❯ an unsent composer draft"; };
      expect(await answer(prompt.id, { custom_text: "Kiwi" }, { beforeKey })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["text:Kiwi", "down"]);
    });
  });

  test("sends pi's dialog no key when pi left the front after the read right before it", async () => {
    await withPane("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane) => {
      const prompt = (await card())!;
      // the read right before the key looks at the foreground once; the next look is the last before the key
      const beforeKey = async (): Promise<void> => {
        pane.onRead = () => {
          let looks = 0;
          pane.onProcessInfo = () => { if (++looks === 2) pane.piGone = true; };
        };
      };
      expect(await answer(prompt.id, { option_index: 0 }, { beforeKey })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      pane.piGone = false;
      pane.onRead = undefined;
      pane.onProcessInfo = undefined;
      const again = (await card())!;
      expect(await answer(again.id, { option_index: 0 }, { beforeKey: async () => undefined })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  test("a read by another device while the answer redraws the menu ends no asking", async () => {
    await withPane("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane) => {
      const prompt = (await card())!;
      let at = 0;
      let polled: Promise<InteractivePrompt | null> | undefined;
      pane.onSent = (sent) => {
        if (sent === "down") at += 1;
        pane.screen = dialog("Allow dangerous command?", ALLOW, at);
        polled ??= card();
      };
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "enter"]);
      expect(await polled).toBeNull();
    });
  });

  test("advances only the active question in a current OMP multi-question dialog", async () => {
    const render = (question: number, cursor: number, checked: number[]) => question === 0 ? `
╭─ Ask ───────────────────────────╮
│ Which platforms should run?     │
├────────────────────────────────┤
${["Linux", "macOS", "Other (type your own)"].map((label, index) => `│${cursor === index ? "❯ " : "  "}${index === 2 ? "○" : checked.includes(index) ? "☑" : "☐"} ${label}`).join("\n")}
├────────────────────────────────┤
│ ␣ toggle · ⏎ next · ↑/↓ move · Tab/←/→ question · ⎋ cancel │
╰────────────────────────────────╯
` : `
╭─ Ask ───────────────────────────╮
│ Which build should run?         │
├────────────────────────────────┤
│❯ ○ Debug                        │
│  ○ Release                      │
│  ○ Other (type your own)        │
├────────────────────────────────┤
│ ⏎ select · n note · ↑/↓ move · Tab/←/→ question · ⎋ cancel │
╰────────────────────────────────╯
`;
    await withPane("omp", "blocked", render(0, 0, []), async (pane) => {
      let question = 0;
      let cursor = 0;
      const checked = new Set<number>();
      pane.onSent = (sent) => {
        if (sent === "down") cursor = Math.min(2, cursor + 1);
        else if (sent === "space") { if (checked.has(cursor)) checked.delete(cursor); else checked.add(cursor); }
        else if (sent === "tab") question = 1;
        else if (sent === "enter" && question === 0) { question = 1; cursor = 0; }
        else if (sent === "enter" && question === 1) question = 2;
        pane.screen = question === 2 ? "Fictional OMP answers submitted" : render(question, cursor, [...checked]);
      };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_indices: [1] })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "space", "enter"]);
      expect(question).toBe(1);
      expect(checked).toEqual(new Set([1]));
    });
  });

  test("ticks a multiple choice row by row", async () => {
    await withPane("claude", "blocked", CHECKS(KINDS, 0), async (pane) => {
      let at = 0;
      const ticked: number[] = [];
      pane.onSent = (sent) => { if (sent === "down") at += 1; if (sent === "enter") ticked.push(at); pane.screen = CHECKS(KINDS, at, ticked); };
      const prompt = (await card())!;
      expect(prompt.multi_select).toBe(true);
      expect(await answer(prompt.id, { option_indices: [0, 1] })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["enter", "down", "enter", "right"]);
    });
  });

  test("leaves Codex's queue alone while the question just answered is still on the screen", async () => {
    const open = "\n• Queued follow-up inputs\n  Which split?\n  › 1. train\n    2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n";
    await withPane("codex", "working", open, async (pane) => {
      pane.onSent = (sent) => { if (sent === "enter") setTimeout(() => { pane.screen = "› Ask Codex to do anything\n"; }, 150); };
      const prompt = (await card())!;
      expect(prompt.queued).toBe("open");
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  test("picks Claude's model with s only where the list still shows that model under the cursor", async () => {
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["text:s"]);
    });
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      const prompt = (await card())!;
      let at = 1;
      pane.onSent = (sent) => { if (sent === "down") at += 1; pane.screen = claudeModelList(at, 0, 5); };
      expect(parseInteractivePrompt("claude", claudeModelList(3, 0, 5))!.id).not.toBe(parseInteractivePrompt("claude", claudeModelList(3))!.id);
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "text:s"]);
    });
  });

  describe("picker cancellation matches the parent move boundaries", () => {
    const providerList = (agent: "pi" | "omo", at: number) => {
      const rows = ["gpt-5.5", "gpt-6-sol", "gpt-6-astra"].map((name, row) =>
        `${at === row ? "→" : " "}   ${name} [chatgpt-subscription]`).join("\n");
      return agent === "omo"
        ? `enter select  ctrl+s select as default  ctrl+f favorite\n>\n${rows}\n${"─".repeat(40)}\n/tmp/fixture\n(OmO Native)\n`
        : `>\n${rows}\nEnter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel\n${"─".repeat(40)}\n/tmp/fixture\n0.0%/215k (auto)\n`;
    };
    const cases = [
      { id: "omo-model", agent: "omo", move: "down", rereadMoves: false, draw: (at: number) => providerList("omo", at) },
      { id: "pi-model", agent: "pi", move: "down", rereadMoves: false, draw: (at: number) => providerList("pi", at) },
      { id: "pi-thinking", agent: "pi", move: "down", rereadMoves: false, draw: piThinking },
      { id: "claude-model", agent: "claude", move: "down", rereadMoves: true, draw: claudeModelList },
      { id: "claude-effort", agent: "claude", move: "right", rereadMoves: true, draw: claudeEffort },
      { id: "codex-model", agent: "codex", move: "down", rereadMoves: true, draw: codexModels },
      { id: "omp-model", agent: "omp", move: "down", rereadMoves: true, draw: ompPicker },
    ];
    for (const fixture of cases) for (const during of ["first move", "next read", "commit read", "asking ended"]) {
      test(`${fixture.id} preserves parent navigation when cancelled during ${during}`, async () => {
        await withPane(fixture.agent, "idle", fixture.draw(0), async (pane) => {
          const prompt = (await card())!;
          const abort = new AbortController();
          let at = 0;
          pane.onSent = (sent) => {
            if (sent !== fixture.move) return;
            at += 1;
            pane.screen = fixture.draw(at);
            if (at === 1 && during === "first move") abort.abort();
            if (at === 1 && during === "asking ended") promptWaitEnded("p_1");
          };
          pane.onRead = () => {
            if ((at > 0 && during === "next read") || (at === 2 && during === "commit read")) abort.abort();
          };
          const result = await answer(prompt.id, { option_index: 2 }, { signal: abort.signal });
          const moves = during === "asking ended" || (during === "first move" && fixture.rereadMoves)
            || (during === "next read" && fixture.agent === "claude") ? 1 : 2;
          expect(pane.sent, `${fixture.id} must keep the parent's reversible keys without a commit`).toEqual(Array.from({ length: moves }, () => fixture.move));
          expect(result).toEqual({ status: 409, code: "prompt_changed" });
        });
      });
    }
  });

  describe("Letta's /model search, typed a key at a time", () => {
    // letta-code 0.34.31's picker on its Recents tab, with what the search line shows
    const recents = readFileSync(new URL("../fixtures/letta/model-recents-0.34.31.txt", import.meta.url), "utf8");
    const lettaModels = (search: string) => search === "" ? recents : recents.replace("(type to filter)", search);

    test("types the search into the picker while it shows each key", async () => {
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        let search = "";
        pane.onSent = (sent) => { if (sent.startsWith("text:")) search += sent.slice(5); pane.screen = lettaModels(search); };
        expect(await answer(prompt.id, { custom_text: "son" })).toEqual({ status: 200, code: undefined });
        expect(pane.sent).toEqual(["text:s", "text:o", "text:n"]);
      });
    });

    test("types on into a picker whose search matches nothing", async () => {
      // letta-code's empty list: no rows and no footer, only its line saying so
      const noMatch = (search: string) => `${lettaModels(search).slice(0, lettaModels(search).indexOf("Claude Opus 5.5 · Anthropic")).replace(/\n[^\n]*$/, "")}\n  No models match your search.\n`;
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        let search = "";
        pane.onSent = (sent) => { search += sent.slice(5); pane.screen = search.includes("x") ? noMatch(search) : lettaModels(search); };
        expect(await answer(prompt.id, { custom_text: "xyz" })).toEqual({ status: 200, code: undefined });
        expect(pane.sent).toEqual(["text:x", "text:y", "text:z"]);
      });
    });

    test("serves no second model card for a pick while Letta redraws after it", async () => {
      const effort = readFileSync(new URL("../fixtures/letta/effort-0.34.31.txt", import.meta.url), "utf8");
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        let reads = -1;
        pane.onSent = (sent) => { if (sent === "enter") reads = 0; };
        pane.onRead = () => { if (reads >= 0 && ++reads === 5) pane.screen = effort; };
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        // the card read right after the answer: a model list again would take a second tap's Enter
        expect((await card())?.question ?? "").not.toStartWith("Select model");
        pane.screen = effort;
        expect((await card())?.question).toStartWith("Select reasoning level");
      });
    });

    test("serves no fresh card for a picked model list until the screen changes", async () => {
      const effort = readFileSync(new URL("../fixtures/letta/effort-0.34.31.txt", import.meta.url), "utf8");
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        const again = await card();
        expect(again, "a card for the unchanged list would take a second Enter").toBeNull();
        expect(pane.sent).toEqual(["enter"]);
        pane.screen = effort;
        expect((await card())?.question).toStartWith("Select reasoning level");
        pane.screen = lettaModels("");
        expect((await card())?.question).toStartWith("Select model");
      });
    });

    test("holds the picked list when Letta redraws it with other counts before the next step", async () => {
      const effort = readFileSync(new URL("../fixtures/letta/effort-0.34.31.txt", import.meta.url), "utf8");
      const refreshed = lettaModels("").replace("Recommended [12]", "Recommended [13]");
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        let reads = 0;
        pane.onRead = () => { if (++reads === 2) pane.screen = refreshed; };
        expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
        expect(pane.sent).toEqual(["enter"]);
        expect(await card(), "the list the Enter went to, redrawn, is no new asking").toBeNull();
        pane.screen = effort;
        expect((await card())?.question).toStartWith("Select reasoning level");
      });
    });

    test("stops a search once the picker shows another tab", async () => {
      const recommended = readFileSync(new URL("../fixtures/letta/model-recommended-0.34.31.txt", import.meta.url), "utf8");
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = (sent) => { if (sent === "text:a") pane.screen = recommended.replace("(type to filter)", "a"); };
        const result = await answer(prompt.id, { custom_text: "abc" });
        expect(pane.sent, "another tab must not take the rest of the search").toEqual(["text:a"]);
        expect(result).toEqual({ status: 409, code: "prompt_changed" });
      });
    });

    test("refuses a search with a control character before any key", async () => {
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        // Enter would pick the top row, Esc close the picker and leave the rest to Letta's input
        for (const text of ["son\rnet", "so\u001bhi", "a\tb", "a\u007fb", "a\u0085b"]) {
          expect(await answer(prompt.id, { custom_text: text })).toEqual({ status: 400, code: "invalid_answer" });
        }
        expect(pane.sent).toEqual([]);
      });
    });

    test("sends no further key into Letta's input once the picker closes under the search", async () => {
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = (sent) => { if (sent === "text:a") pane.screen = "\n> \n"; };
        const result = await answer(prompt.id, { custom_text: "abc" });
        expect(pane.sent, "a closed picker must not receive the remaining keys").toEqual(["text:a"]);
        expect(result).toEqual({ status: 409, code: "prompt_changed" });
      });
    });

    test("sends no further key into Letta's input when the picker closes during the look before it", async () => {
      await withPane("letta", "idle", lettaModels(""), async (pane) => {
        const prompt = (await card())!;
        let search = "";
        pane.onSent = (sent) => { search += sent.slice(5); pane.screen = lettaModels(search); };
        const beforeKey = async (): Promise<void> => { if (pane.sent.length === 1) pane.screen = "\n> \n"; };
        const result = await answer(prompt.id, { custom_text: "abc" }, { beforeKey });
        expect(pane.sent, "a closed picker must not receive the remaining keys").toEqual(["text:a"]);
        expect(result).toEqual({ status: 409, code: "prompt_changed" });
      });
    });
  });

  test("turns Claude's Ultracode on from the effort card with Tab, then s once the slider shows it flipped (#2232)", async () => {
    await withPane("claude", "idle", claudeEffort(2), async (pane) => {
      pane.onSent = (sent) => {
        if (sent === "tab") pane.screen = claudeEffort(2, CLAUDE_EFFORT_HINT, "on");
        if (sent === "text:s") pane.screen = CLAUDE_ULTRACODE_SET;
      };
      const prompt = (await card())!;
      expect(labels(prompt)?.at(-1)).toBe("Turn Ultracode on");
      expect(await answer(prompt.id, { option_index: 5 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["tab", "text:s"]);
    });
    await withPane("claude", "idle", claudeEffort(4, CLAUDE_EFFORT_HINT, "on"), async (pane) => {
      pane.onSent = (sent) => { if (sent === "tab") pane.screen = claudeEffort(4); };
      const prompt = (await card())!;
      expect(labels(prompt)?.at(-1)).toBe("Turn Ultracode off");
      expect(await answer(prompt.id, { option_index: 5 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["tab", "text:s"]);
    });
  });

  // live on Claude Code 2.1.316: herdr says blocked a moment before Claude draws its permission panel, and for a
  // moment after it closes; a poll then got a "Waiting for input" card [Enter, Esc] made of Claude's own input box
  test("shows no fallback card while Claude's own input box is still the screen", async () => {
    const rule = "─".repeat(80);
    const box = `\n\n                                     Tip: run /help for help\n${rule}\n❯ Use the Bash tool to run touch made.txt\n${rule}\n  user@host /tmp/garden\n  ⏸ manual mode on\n`;
    await withPane("claude", "blocked", box, async (pane) => {
      const first = await card();
      expect(first === null ? null : { title: first.title, question: first.question, options: first.options.map((option) => option.label) }).toBeNull();
      pane.screen = `● Bash(touch made.txt)\n${rule}\n Bash command\n   touch made.txt\n   Create the file\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n`;
      expect((await card())?.title).toBe("Bash command");
    });
  });

  test("types no s, and no further arrow, once Claude's model list is not the one that was tapped", async () => {
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      let reads = 0;
      pane.onRead = () => { reads += 1; if (reads === 3) pane.screen = CLAUDE_MODEL_CLOSED; };
      const prompt = (await card())!;
      expect(reads).toBe(1);
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(reads).toBeGreaterThanOrEqual(3);
      expect(pane.sent).toEqual([]);
    });
    // closed in the terminal under the first move: no second arrow into Claude's own prompt,
    // where it would walk the prompt's history, and no letter
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.screen = CLAUDE_MODEL_CLOSED; };
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      const prompt = (await card())!;
      let at = 1;
      pane.onSent = (sent) => { if (sent === "down") at += at === 1 ? 2 : 1; pane.screen = claudeModelList(at); };
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
    await withPane("claude", "idle", claudeModelList(1), async (pane) => {
      const prompt = (await card())!;
      let at = 1;
      pane.onSent = (sent) => {
        if (sent === "down") at += 1;
        pane.screen = at === 3 ? claudeModelList(at).replace("Most efficient for simpler tasks", "Sonnet 5 · Efficient for routine tasks") : claudeModelList(at);
      };
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down", "down"]);
    });
  }, 20_000);

  test.each([
    ["a tool approval", (at: number) => `● Bash(touch made.txt)\n${"─".repeat(80)}\n Bash command\n   touch made.txt\n   Create the file\n Do you want to proceed?\n${rows(["Yes", "Yes, and always allow access to /tmp/x from this project", "No"], at, true)}\n Esc to cancel · Tab to amend\n`, { option_index: 0 }],
    ["the folder-trust check", (at: number) => ` Accessing workspace:\n\n /tmp/garden\n\n Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source\n project, or work from your team).\n\n${rows(["No, exit", "Yes, I trust this folder"], at, false)}\n\n Enter to confirm · Esc to cancel\n`, { option_index: 1 }],
    ["a plan, with feedback", (at: number, typed = "Tell Claude what to change") => `Ready to code?\n\nHere is Claude's plan:\nAdd a heading to the README file.\n\nClaude has written up a plan and is ready to execute. Would you like to proceed?\n\n${rows(["Yes, auto-accept edits", "Yes, manually approve edits", typed], at, true, "")}\n     shift+tab to approve with this feedback\n`, { custom_text: "Keep the intro" }],
  ] as const)("answers %s only once Claude has closed it, so the read right after gets no card", async (_name, dialog, choice) => {
    await withPane("claude", "blocked", dialog(0), async (pane) => {
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = dialog(++at);
        if (sent.startsWith("text:")) pane.screen = dialog(at, sent.slice(5));
        if (sent === "enter" || sent === "shift+tab") setTimeout(() => { pane.screen = `✻ Working… (esc to interrupt)\n${"─".repeat(80)}\n❯ \n${"─".repeat(80)}\n`; }, 200);
      };
      const before = (await card())!;
      expect(await answer(before.id, choice)).toEqual({ status: 200, code: undefined });
      const after = await card();
      expect(after === null ? null : { title: after.title, options: after.options.map((option) => option.label), sameId: after.id === before.id }).toBeNull();
    });
  });

  test("goes back between Claude's question tabs with ← only as the pane shows each tab, and stops when it does not", async () => {
    // Claude Code 2.1.312 at 120 columns, colors kept: the active tab is drawn on a background (#2465)
    const panel = (state: string) => readFileSync(new URL(`../fixtures/claude-tabs-2.1.312-${state}-120.ansi`, import.meta.url), "utf8");
    const states: Record<string, string> = {
      review: panel("review"), symptoms: panel("review-back"),
      device: panel("first-answered").replace("☐ Symptoms", "☒ Symptoms"),
    };
    const show = (pane: Pane, state: string) => { pane.viewport = states[state]!; pane.screen = states[state]!.replace(ANSI_RE, ""); };
    const order = ["device", "symptoms", "review"];
    const press = (pane: Pane, skip = false) => {
      let at = 2;
      pane.onSent = (sent) => {
        if (sent !== "left") return;
        at = Math.max(0, at - (skip ? 2 : 1));
        setTimeout(() => show(pane, order[at]!), 100);
      };
    };
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      const review = (await card())!;
      expect(review).toMatchObject({ title: "Review your answers", can_step_back: true });
      expect(review.steps?.map((step) => step.can_navigate ?? false)).toEqual([true, true, false]);
      for (const choice of [{ step_index: 2 }, { step_index: 3 }, { step_index: -1 }, { step_back: true, step_index: 0 }, { step_back: true, option_index: 0 }]) {
        expect((await answer(review.id, choice)).status).toBe(400);
      }
      expect(pane.sent).toEqual([]);
      press(pane);
      expect(await answer(review.id, { step_back: true })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left"]);
      expect(await card()).toMatchObject({ question: "Which problems do you see?", can_step_back: true });
    });
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      press(pane);
      expect(await answer((await card())!.id, { step_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left", "left"]);
      const device = (await card())!;
      expect(device).toMatchObject({ title: "Device · 1 of 2", question: "Which device do you use?" });
      expect(device.can_step_back).toBeUndefined();
    });
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      pane.onSent = (sent) => {
        if (sent !== "left") return;
        pane.viewport = states.symptoms!.replace(ANSI_RE, "");
        pane.screen = states.symptoms!.replace(ANSI_RE, "");
        setTimeout(() => show(pane, "symptoms"), 150);
      };
      expect(await answer((await card())!.id, { step_back: true })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left"]);
    });
    // → lights the next tab a moment before the question under it is redrawn: that frame is no
    // finished move, so the second → waits for the question too
    await withPane("claude", "blocked", "", async (pane) => {
      const bar = (lit: number) => "← " + [" ☒ Device ", " ☒ Symptoms ", " ✔ Submit "]
        .map((tab, at) => at === lit ? `\u001b[38;2;0;0;0m\u001b[48;2;177;185;249m${tab}\u001b[0m` : tab).join("") + " →";
      const lit = (screen: string, at: number) => screen.split("\n").map((line) => line.replace(ANSI_RE, "").startsWith("←") ? bar(at) : line).join("\n");
      const draw = (screen: string) => { pane.viewport = screen; pane.screen = screen.replace(ANSI_RE, ""); };
      draw(states.device!);
      let at = 0;
      const under: string[] = [];
      pane.onSent = (sent) => {
        if (sent !== "right") return;
        under.push(pane.screen.includes("Which problems do you see?") ? "symptoms" : "device");
        at += 1;
        const next = order[at]!;
        draw(lit(at === 1 ? states.device! : states.symptoms!, at));
        setTimeout(() => show(pane, next), 150);
      };
      expect(await answer((await card())!.id, { step_index: 2 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["right", "right"]);
      expect(under).toEqual(["device", "symptoms"]);
      expect((await card())!.title).toBe("Review your answers");
    });
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      const review = (await card())!;
      const held = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      pane.onSent = (sent) => {
        if (sent !== "left") return;
        if (pane.sent.length === 1) {
          show(pane, "symptoms");
          pane.holdRead = held.promise;
          pane.onReadHeld = started.resolve;
        } else {
          show(pane, "device");
        }
      };
      const navigating = answer(review.id, { step_index: 0 });
      try {
        await started.promise;
        expect(await card()).toMatchObject({ question: "Which problems do you see?" });
      } finally {
        held.resolve();
      }
      expect(await navigating).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left", "left"]);
      expect(await card()).toMatchObject({ question: "Which device do you use?" });
    });
    // a poll while a step is on its way reads the tab it moves to: that card's id still answers once
    // the step is done, so the next tap on a step is not refused (#2503 review by @jpcarranza94)
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      let polled: InteractivePrompt | null = null;
      pane.onSent = (sent) => {
        if (sent !== "left") return;
        const next = pane.sent.filter((key) => key === "left").length === 1 ? "symptoms" : "device";
        show(pane, next);
        if (next === "symptoms") pane.holdSend = card().then((shown) => { polled = shown; });
      };
      expect(await answer((await card())!.id, { step_back: true })).toEqual({ status: 200, code: undefined });
      expect(polled!).toMatchObject({ question: "Which problems do you see?" });
      expect(await answer(polled!.id, { step_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left", "left"]);
      expect((await card())!.question).toBe("Which device do you use?");
    });
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      const before = (await card())!;
      pane.onSent = (sent) => { if (sent === "left") show(pane, "symptoms"); if (sent === "right") show(pane, "review"); };
      expect(await answer(before.id, { step_back: true })).toEqual({ status: 200, code: undefined });
      expect(await answer((await card())!.id, { step_index: 2 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left", "right"]);
      expect((await card())!.title).toBe("Review your answers");
      expect(await answer(before.id, { step_back: true })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["left", "right"]);
    });
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      const review = (await card())!;
      let release = () => {};
      let late: Promise<InteractivePrompt | null> = Promise.resolve(null);
      pane.onSent = (sent) => {
        if (sent !== "left") return;
        pane.holdRead = new Promise<void>((resolve) => { release = resolve; });
        pane.holdSend = new Promise<void>((resolve) => { pane.onReadHeld = () => { pane.onReadHeld = undefined; show(pane, "symptoms"); resolve(); }; });
        late = card();
      };
      expect(await answer(review.id, { step_back: true })).toEqual({ status: 200, code: undefined });
      const reached = (await card())!;
      expect(reached.question).toBe("Which problems do you see?");
      release();
      await late;
      expect((await card())!.id).toBe(reached.id);
      pane.onSent = (sent) => { if (sent === "left") show(pane, "device"); };
      expect(await answer(reached.id, { step_back: true })).toEqual({ status: 200, code: undefined });
    });
    await withPane("claude", "blocked", "", async (pane) => {
      show(pane, "review");
      press(pane, true);
      expect(await answer((await card())!.id, { step_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["left"]);
    });
    await withPane("claude", "blocked", states.review!.replace(ANSI_RE, ""), async (pane) => {
      const review = (await card())!;
      expect(review.steps).toBeUndefined();
      expect((await answer(review.id, { step_back: true })).status).toBe(400);
      expect(pane.sent).toEqual([]);
    });
  });

  test("offers no fallback card over Claude's model list, whose Enter would save a default", async () => {
    const unread = claudeModelList(1).replace("  ↓ 10. Opus 4.7               Best for everyday, complex tasks", "  ↓ 10. Opus\n        4.7                    Best for everyday, complex tasks");
    expect(parseInteractivePrompt("claude", unread)).toBeNull();
    expect(parseFallbackPrompt("claude", unread).options.map((option) => option.label)).toContain("Enter");
    await withPane("claude", "blocked", unread, async () => {
      expect(await card()).toBeNull();
    });
    const narrow = unread.replace(CLAUDE_MODEL_HINT, "  Enter to set as\n  default · s to use\n  this session\n  only · Esc to\n  cancel");
    await withPane("claude", "blocked", narrow, async () => {
      expect(await card()).toBeNull();
    });
    await withPane("claude", "blocked", claudeModelList(1), async (pane) => {
      let at = 1;
      pane.onSent = (sent) => { if (sent === "down") at += 1; pane.screen = claudeModelList(at); };
      const prompt = (await card())!;
      expect(prompt.fallback).toBeUndefined();
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "text:s"]);
    });
  });

  test("answers pi's text dialog on a herdr whose screen reads take 400 ms", async () => {
    await withPane("pi", "idle", input("Branch name?"), async (pane) => {
      pane.onSent = (sent) => { if (sent.startsWith("text:")) pane.screen = input("Branch name?", sent.slice(5)); };
      const prompt = (await card())!;
      pane.readDelay = 400;
      expect(await answer(prompt.id, { custom_text: "fix/answers" })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["ctrl+k", "ctrl+u", "text:fix/answers", "enter"]);
    });
  }, 10_000);

  test("a key that never reached herdr has ended nothing", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      const socket = process.env["HERDR_SOCKET"]!;
      pane.onRead = () => { process.env["HERDR_SOCKET"] = join(pane.root, "gone.sock"); };
      try {
        expect((await answer(first.id, { option_index: 0 })).status).toBe(502);
      } finally { process.env["HERDR_SOCKET"] = socket; }
      pane.onRead = undefined;
      expect(pane.sent).toEqual([]);
      expect((await card())!.id).toBe(first.id);
    });
  });

  test("a prompt keeps its id from read to read while it waits", async () => {
    await withPane("codex", "blocked", menu(RESUME), async () => {
      const first = (await card())!;
      expect((await card())!.id).toBe(first.id);
      expect(first.id).not.toBe(parseInteractivePrompt("codex", menu(RESUME))!.id);
    });
  });

  // #857: Hermes's dangerous-command approval (dialogs/hermes-approval.test.ts), answered with its own arrows and Enter
  test("answers Hermes's approval by moving to the row picked, seen there before the Enter", async () => {
    const hermes = (name: string) => readFileSync(new URL(`../fixtures/hermes-approval/${name}.txt`, import.meta.url), "utf8");
    const labels = ["Allow once", "Allow for this session", "Add to permanent allowlist", "Deny"];
    const at = (row: number) => hermes("once-120").split("\n").map((line) => {
      const index = labels.findIndex((label) => line.includes(`. ${label} `));
      return index < 0 ? line : `│ ${index === row ? "❯" : " "}${line.slice(3)}`;
    }).join("\n");
    await withPane("hermes", "blocked", at(0), async (pane) => {
      let cursor = 0;
      pane.onSent = (sent) => { if (sent === "down") pane.screen = at(++cursor); };
      const prompt = (await card())!;
      expect(prompt.kind).toBe("approval");
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "down", "enter"]);
    });
    // the cursor moved away under the arrows (a key pressed in the terminal meanwhile): the read before Enter sees
    // it off the row picked, and no Enter is pressed
    await withPane("hermes", "blocked", at(0), async (pane) => {
      let cursor = 0;
      pane.onSent = (sent) => { if (sent === "down") { cursor += 1; pane.screen = at(cursor === 3 ? 1 : cursor); } };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down", "down", "down"]);
    });
    // another command asked meanwhile: nothing is pressed
    await withPane("hermes", "blocked", at(0), async (pane) => {
      const prompt = (await card())!;
      pane.screen = at(0).replace("│ rm -rf ./scratch  ", "│ rm -rf ./other    ");
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
    // a panel that cut its command is left to the terminal, with no generic card of raw keys either
    await withPane("hermes", "blocked", hermes("cut-38"), async (pane) => {
      expect(await card()).toBeNull();
      expect(pane.sent).toEqual([]);
    });
    // the panel's text in a shell that Hermes was suspended behind (Ctrl+Z), herdr still naming the pane hermes: no card
    await withPane("hermes", "idle", at(0), async (pane) => {
      pane.hermesStopped = true;
      expect(await card()).toBeNull();
    });
    await withPane("hermes", "blocked", at(0), async (pane) => {
      const prompt = (await card())!;
      pane.hermesStopped = true;
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

  test.skipIf(process.platform === "win32")("serves the installer-launched Hermes approval through the prompt route (#4572)", async () => {
    const screen = readFileSync(new URL("../fixtures/hermes-approval/once-120.txt", import.meta.url), "utf8");
    await withPane("hermes", "blocked", screen, async (pane) => {
      pane.hermesArgv = hermesLauncherArgv;
      const prompt = await card();
      expect(prompt?.kind).toBe("approval");
      expect(labels(prompt)).toEqual(["Allow once", "Allow for this session", "Add to permanent allowlist", "Deny"]);
    });
  });
});
