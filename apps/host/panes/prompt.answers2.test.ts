import { describe, expect, spyOn, test } from "bun:test";

import { appendFileSync, readFileSync } from "node:fs";


import { openOmoAsks } from "../agents/omo/omo-questions.ts";

import { inputController } from "../terminal/input-ledger.ts";
import { promptWaitEnded } from "./prompt-askings.ts";

import { parseInteractivePrompt } from "./prompt-read.ts";

import { parseFallbackPrompt } from "../dialogs/fallback.ts";
import { ompCustomEditorMatches } from "../dialogs/omp.ts";
import { ANSI_RE, type TypedEditorAnswer } from "../dialogs/shared.ts";

import { claudeBackgroundApproval, labels, omoPendingFixture, omoTaskRows, withOmoExtensionTail, claudeEffort, claudeFruitQuestion, CODEX_MODELS, CODEX_OPENS, CODEX_PICKS, codexLevels, codexList } from "./prompt.fixture.ts";

import { answer, card, withPane, omoWidget, omoFormScreen, omoTypingScreen, omoCall, heldScreen, menu, RESUME, gjcSelector, moving, gjcCustomScreen, previewQuestion, editorCases, dialog, ALLOW, OMP, TARGETS, input, withOmo, pastSettle, type Pane } from "./prompt.answers.fixture.ts";

describe("an answer and the menu it was made for (2/4)", () => {
  test("a newer read of the same Claude approval does not interrupt an answer", async () => {
    await withPane("claude", "blocked", claudeBackgroundApproval(0), async (pane) => {
      const shown = await card();
      if (!shown) throw new Error("Expected a Claude approval");
      const held = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      pane.holdRead = held.promise;
      pane.onReadHeld = started.resolve;
      const answering = answer(shown.id, { option_index: 0 });
      try {
        await started.promise;
        expect((await card())?.id).toBe(shown.id);
      } finally { held.resolve(); }
      expect((await answering).status).toBe(200);
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  for (const count of ["one", "two"]) for (const width of ["wide", "narrow"]) {
    test.skipIf(process.platform !== "linux")(`discovers the real 5.1.30 ${count}-question ${width} widget through the prompt route`, async () => {
      await withOmo(async (pane) => {
        appendFileSync(pane.omo!.path, JSON.stringify({ type: "custom", customType: "ask-user:settlement", data: { requestId: "q1" } }) + "\n" + omoPendingFixture(`${count}.jsonl`));
        pane.screen = omoPendingFixture(`${count}-${width}.txt`);
        pane.agent = "pi";
        pane.status = "blocked";
        const question = openOmoAsks(omoPendingFixture(`${count}.jsonl`))[0]!.questions[0]!;
        const prompt = await card();
        expect(prompt).toMatchObject({
          agent: "omo", kind: "question", question: question.question, options: question.options,
          multi_select: question.multiSelect, custom_option_index: question.multiSelect ? null : question.options.length,
        });
      });
    });
  }

  test.skipIf(process.platform !== "linux")("discovers a pending question with extension status below the input box", async () => {
    await withOmo(async (pane) => {
      appendFileSync(pane.omo!.path, JSON.stringify({ type: "custom", customType: "ask-user:settlement", data: { requestId: "q1" } }) + "\n" + omoPendingFixture("one.jsonl"));
      pane.screen = withOmoExtensionTail(omoPendingFixture("one-wide.txt"));
      pane.agent = "pi";
      pane.status = "blocked";
      expect(await card()).toMatchObject({ agent: "omo", kind: "question", multi_select: true });
    });
  });

  test.skipIf(process.platform !== "linux")("discovers a pending question with task rows below the input box", async () => {
    await withOmo(async (pane) => {
      appendFileSync(pane.omo!.path, JSON.stringify({ type: "custom", customType: "ask-user:settlement", data: { requestId: "q1" } }) + "\n" + omoPendingFixture("one.jsonl"));
      pane.screen = omoPendingFixture("one-wide.txt").replace(/(❯\n─+\n)/, `$1${omoTaskRows}`);
      pane.agent = "pi";
      pane.status = "blocked";
      expect(await card()).toMatchObject({ agent: "omo", kind: "question" });
    });
  });

  test("takes no grey placeholder or suggestion in Claude's empty box for a held message", async () => {
    // Claude Code 2.1.294, live: the empty box's own grey text (SGR 2), as herdr's ANSI read gives it
    const grey = (text: string) => `❯ \u001b[0m\u001b[2m${text}\u001b[0m`;
    await withPane("claude", "idle", heldScreen("❯ helloworld test"), async (pane) => {
      const shown = (await card())!;
      expect(labels(shown)).toEqual(["Send", "Discard"]);
      for (const empty of [grey('Try "how does <filepath> work?"'), grey("run the tests")]) {
        pane.screen = heldScreen(empty);
        expect(await card()).toBeNull();
        // Enter there would send Claude's suggestion, Ctrl+C would ask to leave Claude
        expect(await answer(shown.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
        expect(await answer(shown.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      }
      expect(pane.sent).toEqual([]);
      pane.screen = heldScreen("❯ run the tests");
      expect((await card())?.body).toBe("run the tests");
      // a pane scrolled into its history: the viewport's older box and its grey text say nothing
      // about the message the live screen holds
      pane.screen = heldScreen("❯ helloworld test");
      pane.viewport = heldScreen(grey("run the tests"));
      expect((await card())?.body).toBe("helloworld test");
    });
  });

  test.skipIf(process.platform !== "linux")("opens the pending OmO form, navigates to a non-default row and confirms after redraw", async () => {
    for (const box of ["❯", "❯ ", "❯\n ", "❯│"]) await withOmo(async (pane) => {
      pane.screen = omoWidget(box);
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "alt+up") pane.screen = omoFormScreen(at);
        if (sent === "down") pane.screen = omoFormScreen(++at);
        if (sent === "enter") pane.screen = "Working…";
      };
      const prompt = (await card())!;
      expect(prompt).not.toBeNull();
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["alt+up", "down", "enter"]);
    });
  });

  test.skipIf(process.platform !== "linux")("matches the call even when the full form reveals another question already answered", async () => {
    await withOmo(async (pane) => {
      const entry = JSON.parse(omoCall("q1"));
      entry.message.content[0].arguments.questions.push({ header: "Later", question: "Another?", options: [{ label: "Yes" }] });
      appendFileSync(pane.omo!.path, JSON.stringify(entry) + "\n");
      let at = 0;
      const draw = () => omoFormScreen(at).replace("→ QA    Submit", "→ QA    Later ✓    Submit").replace("0/1 answered", "1/2 answered");
      pane.onSent = (sent) => {
        if (sent === "down") at++;
        if (sent === "alt+up" || sent === "down") pane.screen = draw();
        if (sent === "enter") pane.screen = "Working…";
      };
      const prompt = (await card())!;
      expect(prompt.steps).toHaveLength(2);
      expect((await answer(prompt.id, { option_index: 1 })).status).toBe(200);
      expect(pane.sent).toEqual(["alt+up", "down", "enter"]);
    });
  });

  test.skipIf(process.platform !== "linux")("types a digit-prefixed reply only after opening the question's own answer field", async () => {
    await withOmo(async (pane) => {
      let at = 0;
      pane.onSent = (sent) => {
        if (sent === "alt+up" || sent === "backspace") pane.screen = omoFormScreen(at);
        if (sent === "down") pane.screen = omoFormScreen(++at);
        if (sent === "enter") pane.screen = pane.sent.at(-2)?.startsWith("text:") ? "Working…" : omoTypingScreen(omoFormScreen(at));
        if (sent.startsWith("text:")) pane.screen = omoTypingScreen(omoFormScreen(at), sent.slice(5));
      };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { custom_text: "2 please" })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["alt+up", "backspace", "down", "down", "enter", "text:2 please", "enter"]);
    });
  });

  test.skipIf(process.platform !== "linux")("rejects an identical replacement call before sending any key", async () => {
    await withOmo(async (pane) => {
      const first = (await card())!;
      appendFileSync(pane.omo!.path, JSON.stringify({ type: "custom", customType: "ask-user:settlement", data: { requestId: "q1" } }) + "\n" + omoCall("q2"));
      expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      expect((await card())!.id).not.toBe(first.id);
    });
  });

  test.skipIf(process.platform !== "linux")("rechecks the live OmO process before answering a cached-looking widget", async () => {
    await withOmo(async (pane) => {
      const first = (await card())!;
      pane.omo!.live = false;
      // Even an exact copy of the widget, without an obvious shell marker, is no longer owned.
      expect(await answer(first.id, { custom_text: "echo wrong target" })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      expect(await card()).toBeNull();
    });
  });

  test.skipIf(process.platform !== "linux")("sends no answer if opening the widget reveals another question", async () => {
    await withOmo(async (pane) => {
      const first = (await card())!;
      pane.onSent = () => { pane.screen = omoFormScreen(0, "Delete the workspace?"); };
      expect(await answer(first.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["alt+up"]);
    });
  });

  test.each(["editor stays open", "editor closes during the look", "editor shows the paste a read late"])("GJC submits a pasted draft only if the %s", async (state) => {
    await withPane("gjc", "blocked", gjcCustomScreen(), async (pane) => {
      let at = 0;
      let opened = false;
      let shown: string | undefined;
      pane.onSent = (sent) => {
        if (sent === "down") at++;
        if (sent === "enter") opened = true;
        const draft = sent.startsWith("text:") ? sent.slice(5).replace("\u001b[200~", "").replace("\u001b[201~", "") : "";
        // GJC redraws a paste a moment after its write (#3999 keeps the bounded wait for it)
        if (draft && state === "editor shows the paste a read late") { shown = draft; pane.screen = gjcCustomScreen(at, ""); return; }
        pane.screen = gjcCustomScreen(at, opened ? draft : null);
      };
      let reads = 0;
      pane.onRead = () => { if (shown !== undefined && ++reads === 3) { pane.screen = gjcCustomScreen(at, shown); shown = undefined; } };
      const prompt = (await card())!;
      expect(prompt.custom_option_index).toBe(1);
      const closes = state === "editor closes during the look";
      const text = "text:\u001b[200~/scope 읽기 전용\u001b[201~";
      const beforeKey = async () => { if (closes && pane.sent.at(-1) === text) pane.screen = "Ready\n\n❯ unsent draft"; };
      expect(await answer(prompt.id, { custom_text: "/scope 읽기 전용" }, { beforeKey })).toEqual(closes
        ? { status: 409, code: "prompt_changed" } : { status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter", text, ...(closes ? [] : ["enter"])]);
    });
  });

  // Antigravity tells its own question blocked (OSC 7501), so herdr can say blocked before the dialog is drawn, and a
  // read can land on a frame that holds only its tail: neither is answered by the generic keys card, which would show
  // first and give way to the question's own card a read later
  test("shows an Antigravity question's own card first, never the generic card of a frame drawn before it", () => pastSettle(async () => {
    const asked = readFileSync(new URL("../fixtures/agy-1.5.19-ask.txt", import.meta.url), "utf8");
    const rule = "─".repeat(60);
    const status = "esc to cancel                                              Gemini 3.8 Flash · low · 1 task(s) · /tasks";
    // its reply, a numbered list in it, over its own input box: the dialog is not drawn yet
    const before = ` ✦ Two places to deploy:\n  1. Staging\n  2. Production\n\n${rule}\n>\n${rule}\n${status}\n`;
    // the dialog's rows, hint and status row drawn over that reply, its header and question not yet
    const tail = ` ✦ Two places to deploy:\n\n> 1. (Recommended) Staging\n  2. Production\n  3. Write-in...\n\n  ↑/↓ Navigate · enter Select · esc Skip\n${status}\n`;
    await withPane("agy", "blocked", before, async (pane) => {
      expect(await card()).toBeNull();
      pane.screen = tail;
      expect(await card()).toBeNull();
      pane.screen = asked;
      const shown = (await card())!;
      expect(shown.fallback).toBeUndefined();
      expect(shown.question).toBe("Where would you like to deploy?");
      expect(shown.options.map((option) => option.label)).toEqual(["(Recommended) Staging", "Production"]);
    });
  }));

  test("does not submit a GJC custom draft after its editor closes or the draft changes", async () => {
    // Soft wrapping can put the space between words at the row boundary.
    for (const next of ["Ready\n\n❯ ", gjcCustomScreen(1, "Changed locally"), gjcCustomScreen(1, "Original\nchanged"), gjcCustomScreen(1, "Original  draft"), gjcCustomScreen(1, "Original")]) {
      await withPane("gjc", "blocked", gjcCustomScreen(), async (pane) => {
        pane.onSent = (sent) => {
          if (sent === "down") pane.screen = gjcCustomScreen(1);
          else if (sent === "enter") pane.screen = gjcCustomScreen(1, "");
          else if (sent.startsWith("text:")) pane.screen = next;
        };
        expect(await answer((await card())!.id, { custom_text: "Original draft" })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual(["down", "enter", "text:\u001b[200~Original draft\u001b[201~"]);
      });
    }
  });

  test("does not resume GJC text delivery after seeing its editor dismissed once", async () => {
    await withPane("gjc", "blocked", gjcCustomScreen(), async (pane) => {
      let editorReads = 0;
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = gjcCustomScreen(1);
        if (sent === "enter") pane.onRead = () => {
          editorReads++;
          pane.screen = editorReads === 1 ? "Ready\n\n❯ " : gjcCustomScreen(1, "");
        };
      };
      expect(await answer((await card())!.id, { custom_text: "Do not replay" })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down", "enter"]);
      expect(editorReads).toBe(1);
    });
  });

  test("does not confirm a changed GJC selector after moving its cursor", async () => {
    await withPane("gjc", "blocked", gjcSelector(), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => { if (sent === "down") pane.screen = gjcSelector(1, ["Resume", "Delete"]); };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
  });

  test("moves to the row and confirms it while the menu stays the card's", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      moving(pane, RESUME);
      const prompt = (await card())!;
      expect(labels(prompt)).toEqual(RESUME);
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "down", "enter"]);
    });
  });

  test("moves to a previewed option and confirms it while the box is redrawn for it", async () => {
    await withPane("claude", "blocked", previewQuestion(0), async (pane) => {
      moving(pane, ["Grid", "List"], previewQuestion);
      const prompt = (await card())!;
      expect(labels(prompt)).toEqual(["Grid", "List"]);
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter"]);
    });
  });

  test("the cursor's row is no part of what a menu says: the same card wherever it stands", () => {
    const id = (screen: string) => parseInteractivePrompt("codex", screen)!.id;
    expect(id(menu(RESUME, 2))).toBe(id(menu(RESUME, 0)));
  });

  test.each(editorCases)("Claude multi-select verifies typed Down and Enter when %s", async (_, change, status) => {
    await withPane("claude", "blocked", claudeFruitQuestion("Other"), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => {
        if (sent === "text:card words") pane.screen = change(claudeFruitQuestion("Other", "card words"));
        if (sent === "down" && pane.screen.includes("card words")) pane.screen = change(claudeFruitQuestion("Submit", "card words"));
        if (sent === "enter") pane.screen = "❯";
      };
      const result = await answer(prompt.id, { custom_text: "card words" });
      expect([result, pane.sent]).toEqual(status === 200
        ? [{ status: 200, code: undefined }, ["text:card words", "down", "enter"]]
        : [{ status: 409, code: "prompt_changed" }, ["text:card words"]]);
    });
  });

  test("sends pi's dialog no key when pi was not in front at the key's own look, though it was again by the read after it", async () => {
    await withPane("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane) => {
      const prompt = (await card())!;
      const beforeKey = async (): Promise<void> => {
        pane.piGone = true;
        pane.onRead = () => { pane.piGone = false; };
      };
      expect(await answer(prompt.id, { option_index: 0 }, { beforeKey })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

  test("presses no Enter once the asking ended under its moves, though the same menu shows again", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { promptWaitEnded("p_1"); pane.screen = menu(RESUME, 1); };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
    await withPane("pi", "idle", dialog("Allow dangerous command?", ALLOW, 0), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { promptWaitEnded("p_1"); pane.screen = dialog("Allow dangerous command?", ALLOW, 1); };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["down"]);
    });
  });

  test("omp custom editor verification accepts the real HookEditor padding and rejects lookalikes", () => {
    const screen = readFileSync(new URL("../fixtures/omp-custom-editor-18.10.4.txt", import.meta.url), "utf8");
    const prompt = { question: "Add a fictional note for the report." } as TypedEditorAnswer["prompt"];
    const answer = (text: string, shown = screen, asked = prompt) => ompCustomEditorMatches(shown, { prompt: asked, text });
    expect(answer("fictional compatibility note")).toBe(true);
    expect(answer("different note")).toBe(false);
    expect(answer("fictional compatibility note", screen, { question: "Which target?" } as TypedEditorAnswer["prompt"])).toBe(false);
    expect(answer("fictional compatibility note", screen.replace("external editor", "external edi tor"))).toBe(false);
    expect(answer("Type your answer", screen.replace("fictional compatibility note", "Type your answer"))).toBe(false);
    // HookEditor draws one spacer row: a second blank row is the answer's trailing newline, which omp would submit
    const lines = screen.split("\n");
    const at = lines.findIndex((line) => line.includes("> fictional compatibility note"));
    const newline = [...lines.slice(0, at + 1), lines[at + 1]!, ...lines.slice(at + 1)].join("\n");
    expect(answer("fictional compatibility note", newline)).toBe(false);
    expect(answer("fictional compatibility note\n", newline)).toBe(true);
  });

  test("answers pi's text dialog", async () => {
    await withPane("pi", "idle", input("Branch name?"), async (pane) => {
      pane.onSent = (sent) => { if (sent.startsWith("text:")) pane.screen = input("Branch name?", sent.slice(5)); };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { custom_text: "fix/answers" })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["ctrl+k", "ctrl+u", "text:fix/answers", "enter"]);
    });
  });

  test("sends no more of omp's answer once omp is stopped behind its shell under it", async () => {
    // The first Enter opens omp's editor. The foreground check must stop the text before the final screen check.
    await withPane("omp", "blocked", OMP(TARGETS, 2), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = () => { pane.ompStopped = true; };
      expect(await answer(prompt.id, { custom_text: "an x86 box" })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["enter"]);
    });
    await withPane("omp", "blocked", OMP(TARGETS, 2), async (pane) => {
      const prompt = (await card())!;
      pane.ompStopped = true;
      expect(await card()).toBeNull();
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
  });

  test("answers Claude's second option after redrawing its background-agent footer", async () => {
    await withPane("claude", "blocked", claudeBackgroundApproval(0), async (pane) => {
      const prompt = (await card())!;
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = claudeBackgroundApproval(1);
      };
      expect(await answer(prompt.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "enter"]);
      expect(pane.sent.some((sent) => sent.startsWith("text:") || /^\d+$/.test(sent))).toBe(false);
    });
  });

  test("sets Claude's effort with ←/→ and s only where the slider still stands over that level", async () => {
    await withPane("claude", "idle", claudeEffort(2), async (pane) => {
      let at = 2;
      pane.onSent = (sent) => {
        if (sent === "right") at = Math.min(4, at + 1);
        if (sent === "left") at = Math.max(0, at - 1);
        pane.screen = claudeEffort(at);
      };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["left", "left", "text:s"]);
    });
    await withPane("claude", "idle", claudeEffort(2), async (pane) => {
      pane.onSent = (sent) => { if (sent === "right") pane.screen = claudeEffort(4); };
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 3 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["right"]);
    });
  }, 20_000);

  test("sends no Esc to Claude's goal dialog once it shows another goal than the card's", async () => {
    const goal = (name: string) => readFileSync(new URL("../fixtures/claude-goal-2.1.304-active-120.txt", import.meta.url), "utf8").replaceAll("hello.txt", name);
    await withPane("claude", "idle", goal("hello.txt"), async (pane) => {
      let reads = 0;
      pane.onRead = () => { reads += 1; if (reads === 3) pane.screen = goal("other.txt"); };
      const prompt = (await card())!;
      expect(prompt.title).toBe("Goal active");
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
    });
    await withPane("claude", "idle", goal("hello.txt"), async (pane) => {
      const prompt = (await card())!;
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["esc"]);
    });
  });

  test("keeps waiting for Claude's next question through a failed read after answering", async () => {
    const screen = (question: string) => `←  ☐ Device  ☐ Symptoms  ✔ Submit  →\n\n${question}\n\n❯ 1. Phone\n  2. Desktop browser\n  3. Type something.\n${"─".repeat(80)}\n  4. Chat about this\n\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n`;
    await withPane("claude", "blocked", screen("Which device do you use?"), async (pane) => {
      const prompt = (await card())!;
      let reads = 0;
      pane.onSent = (sent) => {
        if (sent !== "enter") return;
        pane.onRead = () => {
          reads += 1;
          if (reads === 1) pane.nextReadFails = true;
          if (reads === 3) pane.screen = screen("Which problems do you see?");
        };
      };
      expect(await answer(prompt.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(reads).toBe(4);
      expect((await card())!.question).toBe("Which problems do you see?");
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  describe("Claude 2.1.340 answers", () => {
    const panel = (state: string) => readFileSync(new URL(`../fixtures/claude-ask-2.1.340-${state}-120.ansi`, import.meta.url), "utf8");
    const plain = (state: string) => panel(state).replace(ANSI_RE, "");
    const row = (screen: string, index: number) => screen.replace(/^  ❯ /m, "    ").replace(`    ${index}. `, `  ❯ ${index}. `);

    test("refuses an outdated Types pick after Lint was checked in the terminal before POST", async () => {
      await withPane("claude", "blocked", panel("tabs-first"), async pane => {
        const old = (await card())!;
        pane.screen = panel("tabs-ticked");
        expect(await answer(old.id, { option_indices: [1] })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
        const fresh = (await card())!;
        expect(fresh.id).not.toBe(old.id);
        pane.onSent = key => { if (key === "right") pane.screen = panel("tabs-second"); };
        expect(await answer(fresh.id, { option_indices: [0] })).toMatchObject({ status: 200 });
        expect(pane.sent).toEqual(["right"]);
      });
    });

    test("accepts a planned Types toggle while the current tab becomes answered", async () => {
      await withPane("claude", "blocked", panel("tabs-first"), async pane => {
        const prompt = (await card())!;
        pane.onSent = key => {
          if (key === "down") pane.screen = row(panel("tabs-first"), 2);
          if (key === "enter") pane.screen = row(panel("tabs-ticked"), 2).replace("[✔] Lint", "[ ] Lint").replace("[ ] Types", "[✔] Types");
          if (key === "right") pane.screen = panel("tabs-second");
        };
        expect(await answer(prompt.id, { option_indices: [1] })).toMatchObject({ status: 200 });
        expect(pane.sent).toEqual(["down", "enter", "right"]);
      });
    });

    test("refuses an old pick when the checked rows change but the tab stays answered", async () => {
      await withPane("claude", "blocked", panel("tabs-ticked"), async pane => {
        const old = (await card())!;
        pane.screen = pane.screen.replace("[✔] Lint", "[ ] Lint").replace("[ ] Unit", "[✔] Unit");
        expect(await answer(old.id, { option_indices: [1] })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
      });
    });

    test("keeps a newer write-in intact when an earlier card is answered", async () => {
      await withPane("claude", "blocked", plain("one-typed"), async pane => {
        const old = (await card())!;
        pane.screen = pane.screen.replace("only the newest month", "keep both months");
        expect(await answer(old.id, { custom_text: "old" })).toEqual({ status: 409, code: "prompt_changed" });
        expect(pane.sent).toEqual([]);
      });
    });

    test.each([true, false])("checks the question and ticks after the first toggle (replaced: %s)", async (replaced) => {
      await withPane("claude", "blocked", plain("multi"), async (pane) => {
        const prompt = (await card())!;
        const ticked = plain("multi").replace("[ ] Lint", "[✔] Lint");
        pane.onSent = () => {
          const count = pane.sent.length;
          pane.screen = count < 5 ? row(ticked, count) : count === 5 ? plain("multi-submit") : "❯";
        };
        const beforeKey = async () => { if (replaced && pane.sent.length === 5) pane.screen = panel("tabs-review"); };
        const result = await answer(prompt.id, { option_indices: [0] }, { beforeKey });
        expect(pane.sent).toEqual(["enter", "down", "down", "down", "down", ...(replaced ? [] : ["enter"])]);
        expect(result.status).toBe(replaced ? 409 : 200);
      });
    });

    test("withholds the next move when another option changes during the first toggle", async () => {
      await withPane("claude", "blocked", plain("multi"), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = () => { pane.screen = plain("multi").replace("[ ] Lint", "[✔] Lint").replace("[ ] Unit", "[✔] Unit"); };
        expect(await answer(prompt.id, { option_indices: [0] })).toMatchObject({ status: 409 });
        expect(pane.sent).toEqual(["enter"]);
      });
    });

    test("does not commit a write-in checked at the last look", async () => {
      await withPane("claude", "blocked", plain("multi-submit"), async (pane) => {
        const prompt = (await card())!;
        const beforeKey = async () => { pane.screen = plain("multi-submit").replace("[ ] Type something else", "[✔] docs"); };
        pane.onSent = () => { pane.screen = "❯"; };
        expect(await answer(prompt.id, { option_indices: [0] }, { beforeKey })).toMatchObject({ status: 409 });
        expect(pane.sent).toEqual([]);
      });
    });

    test("checks the last screen once the key reaches the input controller", async () => {
      await withPane("claude", "blocked", plain("multi-submit"), async (pane) => {
        const prompt = (await card())!;
        const send = inputController.sendKeys.bind(inputController);
        const change = spyOn(inputController, "sendKeys").mockImplementation((...args) => {
          pane.screen = panel("tabs-review");
          return send(...args);
        });
        try {
          expect(await answer(prompt.id, { option_indices: [0] })).toMatchObject({ status: 409 });
          expect(pane.sent).toEqual([]);
        } finally { change.mockRestore(); }
      });
    });

    test("a clipped review does not turn Submit answers into option zero", async () => {
      await withPane("claude", "blocked", panel("tabs-review"), async (pane) => {
        const original = (await card())!;
        pane.screen = panel("tabs-review").replace("2. Cancel", "2. Canc");
        expect(await card()).toBeNull();
        expect(await answer(original.id, { option_index: 0 })).toMatchObject({ status: 409 });
        expect(pane.sent).toEqual([]);
      });
    });

    test("a text-only answer never submits a hidden preselection", async () => {
      await withPane("claude", "blocked", panel("tabs-ticked"), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = (key) => {
          if (key === "down" && pane.sent.length === 3) pane.screen = panel("tabs-typed").replace("[✔] docs", "[ ] Type something else");
          if (key === "text:docs") pane.screen = panel("tabs-typed");
          if (key === "down" && pane.sent.length === 5) pane.screen = panel("tabs-next");
          if (key === "enter") pane.screen = panel("tabs-second");
        };
        expect(await answer(prompt.id, { custom_text: "docs" })).toMatchObject({ status: 400 });
        expect(pane.sent).toEqual([]);
      });
    });

    test("submits only the selected rows when the cursor already rests on Submit", async () => {
      await withPane("claude", "blocked", plain("multi-submit"), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = () => { pane.screen = "❯"; };
        expect(await answer(prompt.id, { option_indices: [0] })).toMatchObject({ status: 200 });
        expect(pane.sent).toEqual(["enter"]);
      });
    });

    test("types a write-in by itself and advances to the next tab", async () => {
      await withPane("claude", "blocked", panel("tabs-first"), async (pane) => {
        const prompt = (await card())!;
        const withoutLint = (state: string) => panel(state).replace("[✔] Lint", "[ ] Lint");
        pane.onSent = (key) => {
          if (key === "down") pane.screen = pane.sent.length === 5 ? withoutLint("tabs-next") : row(panel("tabs-first"), pane.sent.length + 1);
          if (key === "text:docs") pane.screen = withoutLint("tabs-typed");
          if (key === "enter") pane.screen = panel("tabs-second");
        };
        const result = await answer(prompt.id, { custom_text: "docs" });
        expect(pane.sent).toEqual(["down", "down", "down", "text:docs", "down", "enter"]);
        expect(result.status).toBe(200);
      });
    });

    test.each(["empty", "end", "middle", "changed"])("replaces a literal placeholder without appending to it (%s)", async mode => {
      await withPane("claude", "blocked", plain("one-custom"), async pane => {
        const prompt = (await card())!;
        let draft = mode === "empty" ? "" : "Type something else";
        pane.onSent = key => {
          if (key === "ctrl+k" && mode === "middle") draft = "Type some";
          if (key === "ctrl+k" && mode === "changed") draft = "different words";
          if (key === "ctrl+u") draft = "";
          if (key.startsWith("text:")) draft += key.slice(5);
          pane.screen = key === "enter" ? "❯" : plain("one-custom").replace("Type something else", draft || "Type something else");
        };
        const result = await answer(prompt.id, { custom_text: "new" });
        expect(pane.sent).toEqual(mode === "changed" ? ["ctrl+k"] : ["ctrl+k", "ctrl+u", "text:new", "enter"]);
        expect(draft).toBe(mode === "changed" ? "different words" : "new");
        expect(result.status).toBe(mode === "changed" ? 409 : 200);
      });
    });

    test("replaces a literal placeholder in a checked write-in before advancing", async () => {
      const onlyWriteIn = (state: string) => panel(state).replace("[✔] Lint", "[ ] Lint");
      const initial = onlyWriteIn("tabs-typed").replace("[✔] docs", "[✔] Type something else");
      await withPane("claude", "blocked", initial, async pane => {
        const prompt = (await card())!;
        pane.onSent = key => {
          if (key === "ctrl+u") pane.screen = row(panel("tabs-first"), 4);
          if (key === "text:docs") pane.screen = onlyWriteIn("tabs-typed");
          if (key === "down") pane.screen = onlyWriteIn("tabs-next");
          if (key === "enter") pane.screen = panel("tabs-second");
        };
        const result = await answer(prompt.id, { custom_text: "docs" });
        expect(pane.sent).toEqual(["ctrl+k", "ctrl+u", "text:docs", "down", "enter"]);
        expect(result.status).toBe(200);
      });
    });

    test.each([true, false])("clears only the original draft after Ctrl+K (another edit: %s)", async (changed) => {
      await withPane("claude", "blocked", plain("one-typed"), async (pane) => {
        const prompt = (await card())!;
        pane.onSent = (key) => {
          if (key === "ctrl+k") pane.screen = plain("one-typed").replace("only the newest month", changed ? "different words" : "only the newest");
          if (key === "ctrl+u") pane.screen = plain("one-custom");
          if (key === "enter") pane.screen = "❯";
        };
        const result = await answer(prompt.id, { custom_text: "Type something else" });
        expect(pane.sent).toEqual(changed ? ["ctrl+k"] : ["ctrl+k", "ctrl+u", "text:Type something else", "enter"]);
        expect(result.status).toBe(changed ? 409 : 200);
      });
    });

    test.each(["[ ] ", "[x] "])("withholds a paste when the original placeholder acquired a literal %s prefix", async (prefix) => {
      await withPane("claude", "blocked", panel("one-custom"), async (pane) => {
        const prompt = (await card())!;
        const beforeKey = async () => { pane.screen = panel("one-custom").replace("Type something else", prefix + "Type something else"); };
        const result = await answer(prompt.id, { custom_text: "new" }, { beforeKey });
        expect(result.status).toBe(409);
        expect(pane.sent).toEqual([]);
      });
    });

    test.each(["[ ] ", "[x] "])("keeps %s in the text of a single-select write-in", async (prefix) => {
      const text = "only the newest month";
      for (const requested of [text, prefix + text]) {
        await withPane("claude", "blocked", panel("one-custom"), async (pane) => {
          const prompt = (await card())!;
          pane.onSent = (key) => {
            if (key.startsWith("text:")) pane.screen = panel("one-typed").replace(text, prefix + text);
            if (key === "enter") pane.screen = "❯";
          };
          const result = await answer(prompt.id, { custom_text: requested });
          const matches = requested === prefix + text;
          expect(pane.sent).toEqual(["ctrl+k", "ctrl+u", `text:${requested}`, ...(matches ? ["enter"] : [])]);
          expect(result.status).toBe(matches ? 200 : 409);
        });
      }
    });

    test.each(["unchanged", "answered", "row only", "other tab", "after moving"])("rechecks Claude answer marks before each key (%s)", async (change) => {
      const initial = panel("tabs-second");
      await withPane("claude", "blocked", initial, async (pane) => {
        const prompt = (await card())!;
        const beforeKey = async () => {
          if (change === "after moving" && pane.sent.length === 1) pane.screen = row(panel("tabs-back"), 2);
          if (pane.sent.length) return;
          if (change === "answered") pane.screen = panel("tabs-back");
          if (change === "row only") pane.screen = initial.replace("1. main", "1. main ✔");
          if (change === "other tab") pane.screen = initial.replace("Checks ✔", "Checks");
        };
        pane.onSent = (key) => {
          if (key === "down") pane.screen = row(pane.screen, 2);
          if (key === "enter") pane.screen = panel("tabs-review").replace("Branch:  main", "Branch:  next");
        };
        const result = await answer(prompt.id, { option_index: 1 }, { beforeKey });
        expect(pane.sent).toEqual(change === "unchanged" ? ["down", "enter"] : change === "after moving" ? ["down"] : []);
        expect(result.status).toBe(change === "unchanged" ? 200 : 409);
      });
    });

    test.each([true, false])("verifies the entire editor before Enter (extra paragraph: %s)", async (extra) => {
      await withPane("claude", "blocked", plain("one-custom"), async (pane) => {
        const prompt = (await card())!;
        const text = "only the newest month";
        pane.onSent = (key) => {
          if (key.startsWith("text:")) pane.screen = plain("one-typed").replace(text, extra ? text + "\n\n       plus a second paragraph" : text);
          if (key === "enter") pane.screen = "❯";
        };
        const result = await answer(prompt.id, { custom_text: text });
        expect(pane.sent).toEqual(["ctrl+k", "ctrl+u", `text:${text}`, ...(extra ? [] : ["enter"])]);
        expect(result.status).toBe(extra ? 409 : 200);
      });
    });
  });

  test("answers Claude's question tabs only once the pane shows the next step, so the step answered does not come up again", async () => {
    // Claude Code 2.1.314: two questions, then the review, each drawn a moment after the key
    const rule = "─".repeat(80);
    const tabs = (device: boolean, symptoms: boolean) => `←  ${device ? "☒" : "☐"} Device  ${symptoms ? "☒" : "☐"} Symptoms  ✔ Submit  →\n\n`;
    const hint = "\nEnter to select · Tab/Arrow keys to navigate · Esc to cancel\n";
    const mark = (at: number, row: number) => at === row ? "❯" : " ";
    const device = (at: number) => `${tabs(false, false)}Which device do you use?\n\n${["Phone", "Desktop browser", "Type something."].map((row, index) => `${mark(at, index)} ${index + 1}. ${row}`).join("\n")}\n${rule}\n  4. Chat about this\n${hint}`;
    const problems = ["Answer not sent", "Wrong option sent", "Card stays open"];
    const symptoms = (at: number, ticked: number[]) => `${tabs(true, ticked.length > 0)}Which problems do you see?\n\n${problems.map((row, index) => `${mark(at, index)} ${index + 1}. [${ticked.includes(index) ? "✔" : " "}] ${row}`).join("\n")}\n${mark(at, 3)} 4. [ ] Type something\n     Submit\n${rule}\n  5. Chat about this\n${hint}`;
    const review = `${tabs(true, true)}Review your answers\n\n ● Which device do you use?\n   → Desktop browser\n ● Which problems do you see?\n   → Answer not sent, Card stays open\n\nReady to submit your answers?\n\n❯ 1. Submit answers\n  2. Cancel\n`;
    await withPane("claude", "blocked", device(0), async (pane) => {
      let at = 0;
      const ticked: number[] = [];
      pane.onSent = (sent) => {
        if (sent === "down") pane.screen = device(++at);
        if (sent === "enter") setTimeout(() => { at = 0; pane.screen = symptoms(at, ticked); }, 200);
      };
      expect(await answer((await card())!.id, { option_index: 1 })).toEqual({ status: 200, code: undefined });
      expect((await card())!.question).toBe("Which problems do you see?");

      pane.onSent = (sent) => {
        if (sent === "down") at += 1;
        if (sent === "enter" || sent === "space") ticked.push(at);
        pane.screen = symptoms(at, ticked);
        if (sent === "right") setTimeout(() => { pane.screen = `${tabs(true, true)}Review your answers\n`; }, 100);
        if (sent === "right") setTimeout(() => { pane.screen = review; }, 300);
      };
      expect(await answer((await card())!.id, { option_indices: [0, 2] })).toEqual({ status: 200, code: undefined });
      expect(ticked).toEqual([0, 2]);
      expect((await card())!.title).toBe("Review your answers");

      pane.onSent = (sent) => { if (sent === "enter") setTimeout(() => { pane.status = "working"; pane.screen = `⏺ User answered Claude's questions\n\n${rule}\n❯ \n${rule}\n`; }, 200); };
      expect(await answer((await card())!.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect(await card()).toBeNull();
    });
  });

  // #2503 review by @jpcarranza94, live on Claude Code 2.1.316
  test("with colors (steps), an answer to Claude's last question waits through a half-drawn review", async () => {
    const panel = (state: string) => readFileSync(new URL(`../fixtures/claude-tabs-2.1.312-${state}-120.ansi`, import.meta.url), "utf8");
    const draw = (pane: Pane, screen: string) => { pane.viewport = screen; pane.screen = screen.replace(ANSI_RE, ""); };
    const review = panel("review");
    const heading = review.split("\n").slice(0, 4).join("\n") + "\n";
    await withPane("claude", "blocked", "", async (pane) => {
      draw(pane, panel("second"));
      const second = (await card())!;
      expect(second.steps?.length).toBe(3);
      pane.onSent = (sent) => {
        if (sent !== "enter") return;
        setTimeout(() => draw(pane, heading), 100);
        setTimeout(() => draw(pane, review), 300);
      };
      expect(await answer(second.id, { option_index: 0 })).toEqual({ status: 200, code: undefined });
      expect((await card())!.title).toBe("Review your answers");
    });
  });

  test("offers no fallback card over a Codex list whose Enter would save a default", async () => {
    const unread = codexLevels(1).replace(`\n\n${CODEX_PICKS}`, `\n  Loading…\n${CODEX_PICKS}`);
    expect(parseInteractivePrompt("codex", unread)).toBeNull();
    expect(parseFallbackPrompt("codex", unread).options.map((option) => option.label)).toContain("Enter");
    await withPane("codex", "blocked", unread, async () => {
      expect(await card()).toBeNull();
    });
    const cut = codexLevels(1).replace(CODEX_PICKS, "  enter\n  defa\n  ult ·\n  s\n  sessi\n  on ·\n  esc\n  back");
    expect(parseInteractivePrompt("codex", cut)).toBeNull();
    await withPane("codex", "blocked", cut, async () => {
      expect(await card()).toBeNull();
    });
    await withPane("codex", "blocked", `Loading\n${CODEX_PICKS}`, async () => {
      expect(await card()).toBeNull();
    });
    await withPane("codex", "blocked", cut.replace("Select Reasoning Level for GPT-6-Astra", "Older transcript"), async () => {
      expect(await card()).toBeNull();
    });
    for (const footer of ["  enter confirm · esc back", "  tab default · s session · esc back"]) {
      const unknown = codexLevels(1).replace(CODEX_PICKS, footer);
      expect(parseInteractivePrompt("codex", unknown)).toBeNull();
      await withPane("codex", "blocked", unknown, async () => {
        expect(await card()).toBeNull();
      });
    }
    await withPane("codex", "blocked", codexList("Select Model", CODEX_MODELS, 1, () => CODEX_OPENS), async () => {
      expect(await card()).toBeNull();
    });
    await withPane("codex", "blocked", codexLevels(1), async (pane) => {
      pane.onSent = (sent) => { if (sent === "down") pane.screen = codexLevels(2); };
      const prompt = (await card())!;
      expect(prompt.fallback).toBeUndefined();
      expect(await answer(prompt.id, { option_index: 2 })).toEqual({ status: 200, code: undefined });
      expect(pane.sent).toEqual(["down", "text:s"]);
    });
  });

  test("a lookup that herdr never answers is cut off with the wait", async () => {
    const collapsed = "\n• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n";
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      pane.cwd = pane.root;
      const prompt = (await card())!;
      pane.onSent = () => { pane.agentUnanswered = true; pane.screen = collapsed; };
      const started = Date.now();
      expect((await answer(prompt.id, { option_index: 1 })).status).toBe(409);
      expect(pane.sent).toEqual(["down"]);
      expect(Date.now() - started).toBeLessThan(2_500);
    });
  }, 6_000);

  test("a key herdr may have pressed, its reply lost, has ended the asking", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      pane.replyLostOn = "enter";
      expect((await answer(first.id, { option_index: 0 })).status).not.toBe(200);
      expect(pane.sent).toEqual(["enter"]);
      pane.replyLostOn = undefined;
      expect((await card())!.id).not.toBe(first.id);
      expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual(["enter"]);
    });
  });

  test("an asking is kept however many panes ask", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      pane.more = 257;
      const first = (await card())!;
      for (let index = 2; index <= 258; index += 1) expect(await card(undefined, `p_${index}`)).not.toBeNull();
      expect((await card())!.id).toBe(first.id);
    });
  }, 20_000);

  test("refuses an answer to a prompt asked again after the agent went back to work unseen", async () => {
    await withPane("codex", "blocked", menu(RESUME), async (pane) => {
      const first = (await card())!;
      promptWaitEnded("p_1");
      expect(await answer(first.id, { option_index: 0 })).toEqual({ status: 409, code: "prompt_changed" });
      expect(pane.sent).toEqual([]);
      expect((await card())!.id).not.toBe(first.id);
    });
  });
});
