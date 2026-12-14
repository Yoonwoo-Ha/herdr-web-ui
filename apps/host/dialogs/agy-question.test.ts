import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { answerKeys } from "../panes/prompt-answer-keys.ts";
import { parseInteractivePrompt } from "../panes/prompt-read.ts";
import { finishPrompt, parsedByPublicPrompt, publicPrompt } from "./shared.ts";
import { agyCardPending, agyCustomEditorMatches, agyWriteInWaits } from "./agy.ts";

// Antigravity 1.5.6's ask_question, one question asked alone, as it drew it at 120 columns: its hint names Enter "Select"
const screen = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");

test("reads Antigravity 1.5.6's single question, whose hint names Enter Select", () => {
  const prompt = parseInteractivePrompt("agy", screen)!;
  expect(prompt.question).toBe("Which file would you like to create?");
  expect(prompt.options.map((option) => option.label)).toEqual(["(Recommended) hello.txt", "bye.txt"]);
  expect(prompt.custom_option_index).toBe(2);
  expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
});

// A question Antigravity left on the screen when it exited, a shell's prompt under it: its keys would go to the shell
test.each(["agy-1.5.6-ask", "agy-1.5.6-ask-multi"])("reads no question once other output stands under %s's key hint", (name) => {
  const recorded = readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");
  expect(parseInteractivePrompt("agy", recorded)).not.toBeNull();
  expect(parseInteractivePrompt("agy", `${recorded.replace(/\s+$/, "")}\nuser@host:~$ echo pending\n`)).toBeNull();
  // Antigravity's own status row is the one row its screens keep there
  expect(recorded.replace(/\s+$/, "").split("\n").at(-1)).toMatch(/^esc to cancel\b/);
});

test("takes the write-in field for open only while it ends the screen", () => {
  const editor = "Question 1/1: Which environment?\n\n  1. Staging\n▸ 2. Write-in...\n\n  Your answer:\n  > \n\nenter Submit · esc Back\n";
  expect(agyWriteInWaits(editor)).toBe(true);
  expect(agyWriteInWaits(`${editor}user@host:~$ echo pending\n`)).toBe(false);
});

// Antigravity 1.5.19 draws the open write-in field with no `> `: empty rows, then the answer indented on every row it wraps onto
test("reads Antigravity 1.5.19's write-in field, which marks no row", () => {
  const fixture = (name: string) => readFileSync(new URL(`../fixtures/agy-1.5.19-${name}.txt`, import.meta.url), "utf8");
  const question = parsedByPublicPrompt.get(parseInteractivePrompt("agy", fixture("ask"))!)!;
  const answer = "a long answer that should wrap across more than one row of the pane so we can see how agy 1.5.19 draws the continuation rows of its write-in field ok";
  const empty = fixture("writein-empty"), long = fixture("writein-long");
  expect(agyWriteInWaits(empty)).toBe(true);
  expect(agyCustomEditorMatches(empty, question, new Set(), answer, true)).toBe(true);
  expect(agyCustomEditorMatches(long, question, new Set(), answer)).toBe(true);
  expect(agyCustomEditorMatches(long, question, new Set(), "another answer")).toBe(false);
  expect(agyWriteInWaits(`${long.trimEnd()}\nuser@host:~$ echo pending\n`)).toBe(false);
  // an answer that starts with `>` is drawn as 1.5.6 drew its mark
  const quoted = long.replace(/  a long answer[^\n]*\n  continuation[^\n]*\n/, "  > quoted answer\n");
  expect(agyCustomEditorMatches(quoted, question, new Set(), "> quoted answer")).toBe(true);
  expect(agyCustomEditorMatches(quoted, question, new Set(), "quoted answer")).toBe(true);
  // rows of mixed indent are no field this reader knows
  expect(agyWriteInWaits(long.replace("\n  continuation", "\n continuation"))).toBe(false);
});

test("accepts an aligned Antigravity model footer, not indented output", () => {
  const question = screen.trimEnd().split("\n").slice(0, -1).join("\n");
  expect(parseInteractivePrompt("agy", `${question}\n                    Gemini 3.8 Flash · high\n`)).not.toBeNull();
  expect(parseInteractivePrompt("agy", `${question}\n                    auto · Gemini 4 Hydrogen · medium\n`)).not.toBeNull();
  expect(parseInteractivePrompt("agy", `${question}\nesc to cancel          Gemini 4 Neon · high ▇ 82%(3h)\n`)).not.toBeNull();
  expect(parseInteractivePrompt("agy", `${question}\n                    Gemini 4 Neon · high resets 3h\n`)).not.toBeNull();
  expect(parseInteractivePrompt("agy", `${question}\n                    $ echo unexpected\n`)).toBeNull();
  expect(parseInteractivePrompt("agy", `${question}\n                    $ echo unexpected · high\n`)).toBeNull();
});

test("reads Antigravity dialogs with a custom statusLine command, alone or stacked below the default footer", () => {
  const question = screen.trimEnd().split("\n").slice(0, -1).join("\n");
  const customDot = "Gemini 4 Neon (High) · Auto · ctx 26% · 5h 4% · 7d 3% · bilby";
  const customPipe = "\u001b[32mREADY\u001b[0m | Gemini 4 Argon (Medium) | 1.0% | git";
  const nativeFooter = "esc to cancel                                              Gemini 4 Neon · high";

  expect(parseInteractivePrompt("agy", `${question}\n${customDot}\n`)?.question).toBe("Which file would you like to create?");
  expect(parseInteractivePrompt("agy", `${question}\n${customPipe}\n`)?.question).toBe("Which file would you like to create?");
  // stack_with_default: true renders the built-in footer above the custom statusLine
  expect(parseInteractivePrompt("agy", `${question}\n${nativeFooter}\n${customDot}\n`)?.question).toBe("Which file would you like to create?");

  // write-in editor and folder trust share agyHintEndsScreen
  const editor = "Question 1/1: Which environment?\n\n  1. Staging\n▸ 2. Write-in...\n\n  Your answer:\n  > \n\nenter Submit · esc Back\n";
  expect(agyWriteInWaits(`${editor}${customDot}\n`)).toBe(true);
  expect(agyWriteInWaits(`${editor}${nativeFooter}\n${customPipe}\n`)).toBe(true);

  const trust = readFileSync(new URL("../fixtures/agy-1.5.6-trust.txt", import.meta.url), "utf8");
  const trustBody = trust.trimEnd().split("\n").slice(0, -1).join("\n");
  expect(parsedByPublicPrompt.get(parseInteractivePrompt("agy", `${trustBody}\n${customDot}\n`)!)?.responder).toBe("agy-trust");
  expect(parsedByPublicPrompt.get(parseInteractivePrompt("agy", `${trustBody}\n${nativeFooter}\n${customPipe}\n`)!)?.responder).toBe("agy-trust");

  // agyCardPending under the composer box with custom or stacked statusLine
  const box = "────────────────────────────────────────\n> \n────────────────────────────────────────\n";
  expect(agyCardPending(`${box}${customDot}\n`)).toBe("box");
  expect(agyCardPending(`${box}${nativeFooter}\n${customPipe}\n`)).toBe("box");
});

test("still rejects stale Antigravity dialogs when shell prompts, transcript output, or errors appear under the hint", () => {
  const question = screen.trimEnd().split("\n").slice(0, -1).join("\n");
  const nativeFooter = "esc to cancel                                              Gemini 4 Neon · high";
  const customDot = "Gemini 4 Neon (High) · Auto · ctx 26%";

  for (const staleTail of [
    "user@host:~$ echo a · b",
    "root@box:/tmp# status | 10%",
    "user@host ~/proj % ls | wc",
    "PS C:\\Users\\dev> echo a | b",
    "$ echo a · b",
    "> next prompt · 10%",
    "❯ next prompt | 10%",
    "● Read(README.md) · 10%",
    "✦ Next reply | 10%",
    "  indented output · 10%",
    "zsh: killed agy",
    "Error: connection lost",
    "Error: connection lost at 10%",
    `${nativeFooter}\nError: connection lost at 10%`,
    `${nativeFooter}\nError: connection lost · retrying`,
    `${nativeFooter}\nuser@host:~$ echo a · b`,
    `${customDot}\nuser@host:~$`,
    `${customDot}\n${customDot}`,
    `${nativeFooter}\n${customDot}\nuser@host:~$`,
  ]) {
    expect(parseInteractivePrompt("agy", `${question}\n${staleTail}\n`)).toBeNull();
  }
});

test("does not read the folder-trust picker as a question", () => {
  const trust = parseInteractivePrompt("agy", readFileSync(new URL("../fixtures/agy-1.5.6-trust.txt", import.meta.url), "utf8"))!;
  expect(parsedByPublicPrompt.get(trust)?.responder).toBe("agy-trust");
});

test("ticks rows and types a write-in in one answer on Antigravity 1.5.6's multiple choice", () => {
  const prompt = parseInteractivePrompt("agy", readFileSync(new URL("../fixtures/agy-1.5.6-ask-multi.txt", import.meta.url), "utf8"))!;
  expect(prompt.multi_select).toBe(true);
  expect(prompt.checks_with_text).toBe(true);
  expect(prompt.options.map((option) => option.label)).toEqual(["(Recommended) Desktop", "Mobile", "Web"]);
  // Mobile ticked, then down to Write-in..., Enter opens its field, the text, Enter submits (sent to Antigravity 1.5.6: it answered "Mobile, TV")
  expect(answerKeys(prompt, { option_indices: [1], custom_text: "TV" })).toEqual([...["down", "space", "down", "down", "enter"].map((key) => ({ keys: [key] })), { text: "TV" }, { keys: ["enter"] }]);
});

test("gives a multiple choice a new card when its ticks change in the terminal", () => {
  const multi = readFileSync(new URL("../fixtures/agy-1.5.6-ask-multi.txt", import.meta.url), "utf8");
  const desktop = parseInteractivePrompt("agy", multi.replace("[ ] (Recommended) Desktop", "[x] (Recommended) Desktop"))!;
  const mobile = parseInteractivePrompt("agy", multi.replace("[ ] Mobile", "[x] Mobile"))!;
  expect(desktop.default_option_indices).toEqual([0]);
  expect(mobile.default_option_indices).toEqual([1]);
  // a card already shown with the first ticks would otherwise stay, and its answer would undo the terminal's
  expect(mobile.id).not.toBe(desktop.id);
});

test("refuses ticks with typed text for a card whose own steps cannot take both", () => {
  const parsed = finishPrompt("pi", { kind: "question", title: "Question", question: "Which?", body: null, options: [{ label: "A", description: null }, { label: "B", description: null }], multi_select: true, checks_with_text: true, custom_option_index: 2 },
    { responder: "pi-ask-question", menuLabels: ["A", "B", "Other"], selectedIndex: 0, checkedOptionIndices: [], customMenuIndex: 2, rejectWithEscapeIndex: null });
  expect(() => answerKeys(publicPrompt(parsed), { option_indices: [0], custom_text: "C" })).toThrow("This prompt does not take ticks and typed text together.");
});
