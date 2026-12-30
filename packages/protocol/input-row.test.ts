import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { drawsColour, inputRowState, readsInputRow, screenFromAnsi, typedDraft, type InputRowState, type ScreenSnapshot } from "./input-row.ts";
import { openCodeEditor } from "./opencode-input.ts";

const FIXTURES = join(import.meta.dir, "../../apps/host/fixtures/input-rows");

const EXPECTED: Record<string, Record<string, InputRowState>> = {
  codex: {
    "permissions-idle-120": "ready", "permissions-idle-40": "ready", "permissions-open-120": "gone", "permissions-open-40": "gone",
    "permissions-closed-40": "ready",
    "theme-open-120": "gone", "theme-open-40": "gone", "statusline-open-120": "gone", "statusline-open-40": "gone",
    // /rename's field has the empty composer's very cells: its footer tells it apart
    "rename-open-120": "gone", "rename-open-40": "gone", "rename-closed-40": "ready",
    // the /diff pager: Escape does nothing, q closes it
    "diff-open-120": "gone", "diff-open-40": "gone", "diff-closed-q-120": "ready", "diff-closed-q-40": "ready",
    "cd-untrusted-repo-open-120": "gone", "cd-untrusted-repo-open-40": "gone", "cd-untrusted-repo-closed-120": "ready",
    // /mention leaves `@` in the composer
    "mention-closed-120": "draft",
  },
  omp: {
    "settings-idle-119": "ready", "settings-idle-40": "ready", "settings-open-119": "gone", "settings-open-40": "gone",
    "settings-closed-40": "ready",
    // /context's `⎋ to close` box over a status bar and an editor that both stay drawn at 119 columns
    "context-open-119": "covered", "context-open-40": "gone",
    "btw-open-119": "gone", "btw-open-40": "gone", "switch-open-119": "gone",
    // /plan prints and keeps the editor: never armed, it stays manual
    "plan-open-119": "ready",
    // omp 18.14 drops the status bar's frame: the peek (18.8.7's shape) does not make it out; the draft check does
    "draft-empty-119": "gone", "draft-typed-119": "gone", "draft-lines-119": "gone", "draft-slash-119": "gone",
  },
  pi: {
    "draft-empty-119": "ready", "draft-typed-119": "draft", "draft-slash-119": "gone",
    // pi 1.5.2 with pi-powerline-footer 0.22.0, its status bar above the editor
    "powerline-draft-empty-200": "ready", "powerline-draft-typed-200": "draft", "powerline-draft-multiline-200": "draft",
    // its turn's spinner in the upper border (`── ⠸ Working ──`)
    "powerline-working-typed-200": "draft",
    "settings-idle-119": "ready", "settings-idle-40": "ready", "settings-open-119": "gone", "settings-open-40": "gone",
    "settings-closed-119": "ready", "settings-closed-40": "ready",
    "tree-open-119": "gone", "tree-open-40": "gone", "resume-open-119": "gone", "resume-open-40": "gone",
    "scoped-models-open-119": "gone", "scoped-models-open-40": "gone",
    // printed under the editor, which stays
    "hotkeys-open-119": "ready",
  },
  omo: {
    "draft-empty-119": "ready", "draft-typed-119": "draft", "draft-slash-119": "gone",
    "settings-idle-119": "ready", "settings-idle-40": "ready", "settings-open-119": "gone", "settings-open-40": "gone",
    "settings-closed-40": "ready",
    // dialogs draw a bare `>` under one rule
    "rename-open-119": "gone", "rename-open-40": "gone", "trust-open-119": "gone", "trust-open-40": "gone", "share-open-119": "gone",
    "btw-open-119": "ready", "btw-typed-autocomplete-119": "draft",
  },
  grok: {
    // before the first key the welcome card and `[stable]` footer stand: not ready
    "settings-idle-119": "covered",
    "settings-open-119": "covered", "settings-open-40": "gone", "settings-closed-119": "ready", "settings-closed-40": "ready",
    "sessions-open-119": "gone", "sessions-open-40": "gone", "history-open-119": "gone", "history-open-40": "gone",
    "help-open-119": "covered",
    // Escape leaves `/model` in the row
    "model-closed-119": "draft",
  },
};

describe("inputRowState on recorded screens", () => {
  for (const [agent, screens] of Object.entries(EXPECTED)) {
    test(`${agent}: the recorded input rows are recognized`, () => {
      for (const [name, expected] of Object.entries(screens)) {
        const file = `${name}.ansi`;
        const text = readFileSync(join(FIXTURES, agent, file), "utf8");
        expect(inputRowState(agent, screenFromAnsi(text)), file).toBe(expected);
      }
    });
  }

  test("Grok 1.0.112 shows Ctrl+x:shortcuts on a working and queued prompt but a modal still covers it", () => {
    for (const [file, expected] of [
      ["grok-1.0.77/working-119.txt", "ready"], ["grok-1.0.77/queued-1-119.txt", "ready"],
      ["grok/settings-open-119.ansi", "covered"],
    ] as const) {
      const screen = readFileSync(join(FIXTURES, file), "utf8").replace("Ctrl+.:shortcuts", "Ctrl+x:shortcuts");
      expect(inputRowState("grok", screenFromAnsi(screen))).toBe(expected);
    }
  });

  test("every recorded screen is listed above", () => {
    const listed = Object.entries(EXPECTED).flatMap(([agent, screens]) => Object.keys(screens).map((name) => `${agent}/${name}.ansi`)).sort();
    const files = readdirSync(FIXTURES).filter((agent) => readsInputRow(agent)).flatMap((agent) =>
      readdirSync(join(FIXTURES, agent)).filter((file) => file.endsWith(".ansi")).map((file) => `${agent}/${file}`)).sort();
    expect(files).toEqual(listed);
  });

  test("Codex at Ultra reasoning effort marks its composer »: the same row, read the same way", () => {
    const ultra = (name: string) => screenFromAnsi(readFileSync(join(FIXTURES, "codex-0.167.0", `${name}.ansi`), "utf8"));
    expect(inputRowState("codex", ultra("composer-ultra-empty-100"))).toBe("ready");
    expect(inputRowState("codex", ultra("composer-ultra-empty-40"))).toBe("ready");
    expect(inputRowState("codex", ultra("composer-ultra-draft-100"))).toBe("draft");
    const swapped = readFileSync(join(FIXTURES, "codex", "permissions-open-120.ansi"), "utf8").replace("›", "»");
    expect(inputRowState("codex", screenFromAnsi(swapped))).toBe("gone");
  });

  test("Codex 0.179's composer is free under the hints that stand in for `? for shortcuts`, and under no other screen's", () => {
    const read = (name: string): string => readFileSync(join(FIXTURES, "codex-0.179.0", `${name}.ansi`), "utf8");
    for (const [name, expected] of [
      // an answer streams: `← for agents · esc to interrupt`
      ["composer-streaming-120", "ready"],
      // a narrow pane keeps `← for agents` alone
      ["composer-empty-53", "ready"],
      ["model-list-120", "gone"],
    ] as const) {
      const screen = screenFromAnsi(read(name));
      expect(inputRowState("codex", screen), name).toBe(expected);
      expect(typedDraft("codex", screen), name).toBeFalse();
    }
    const titled = (title: string, row: string, ...hints: string[]): InputRowState | null =>
      inputRowState("codex", screenFromAnsi([row, "", `  stub default · ~/work · ${title}`, ...hints].join("\n")));
    const under = (row: string, ...hints: string[]): InputRowState | null => titled("a talk", row, ...hints);
    const empty = "› \u001b[2mAsk Codex to do anything\u001b[0m";
    // the narrowest rows leave one blank between the hint and the warnings, as recorded on Windows
    expect(under(empty, "  ← for agents ⚠ 1 · f2")).toBe("ready");
    expect(under(empty, "  ← for agents", "  ctrl+x to interrupt")).toBe("ready");
    expect(under("› typed", "  tab to queue message · esc to interrupt")).toBe("draft");
    // a draft whose first row is blank looks empty there: `esc to interrupt` stands over a draft too, and the talk's
    // title, its first message, ends the row above in any words
    expect(under("›", "  esc to interrupt")).toBe("covered");
    for (const title of ["skills for agents", "UI for agents", "how to interrupt", "← for agents"]) {
      expect(titled(title, "›\n  second row"), title).toBe("covered");
      expect(titled(title, "›\n  second row", "  tab to queue message · esc to interrupt"), title).toBe("covered");
      expect(titled(title, empty, "  reverse-i-search:"), title).toBe("covered");
    }
    // the search through earlier prompts takes what is typed
    expect(under(empty, "  reverse-i-search:  enter accept · esc cancel")).toBe("gone");
    expect(under(empty, "  reverse-i-search:")).toBe("covered");
    // a question's hints, and its own text field, which would take the message as the answer
    expect(under(empty, "  tab to add notes | enter to submit answer | esc to interrupt")).toBe("covered");
    expect(under("  › \u001b[2mType your answer (optional)\u001b[0m", "  esc to interrupt")).toBe("gone");
  });

  test("a blank screen says nothing, and an agent without a recognizer is not read", () => {
    const blank = screenFromAnsi("");
    expect(inputRowState("codex", blank)).toBe("unknown");
    expect(inputRowState("opencode", blank)).toBeNull();
    expect(inputRowState(null, blank)).toBeNull();
    expect(readsInputRow("opencode")).toBe(false);
    expect(readsInputRow("toString")).toBe(false);
    for (const agent of Object.keys(EXPECTED)) expect(readsInputRow(agent)).toBe(true);
  });
});

describe("the chat send's draft check", () => {
  const typed = (agent: string, file: string): boolean => typedDraft(agent, screenFromAnsi(readFileSync(join(FIXTURES, file), "utf8")));

  test("Codex distinguishes drafts and mentions from the empty composer", () => {
    expect(typed("codex", "codex-0.167.0/composer-ultra-draft-100.ansi")).toBeTrue();
    expect(typed("codex", "codex/mention-closed-120.ansi")).toBeTrue();
    expect(typed("codex", "codex-0.167.0/composer-ultra-empty-100.ansi")).toBeFalse();
  });

  test("pi's editor drawn by pi-powerline-footer, its status bar above it, is read as pi's own", () => {
    const screen = (name: string): ScreenSnapshot => screenFromAnsi(readFileSync(join(FIXTURES, `pi/powerline-${name}-200.ansi`), "utf8"));
    // a chat message pasted over a typed `2` was sent and recorded as `2…`, so its receipt never matched
    expect(typedDraft("pi", screen("draft-typed"))).toBeTrue();
    expect(typedDraft("pi", screen("draft-multiline"))).toBeTrue();
    expect(typedDraft("pi", screen("draft-empty"))).toBeFalse();
    // Left moves pi's cursor onto the `2`, which its editor then draws inverse: still typed text
    const onCursor = readFileSync(join(FIXTURES, "pi/powerline-draft-typed-200.ansi"), "utf8").replace(" 2\u001b[0m\u001b[7m\u001b[0m", " \u001b[7m2\u001b[0m");
    expect(typedDraft("pi", screenFromAnsi(onCursor))).toBeTrue();
    // after the first prompt the extension draws it under the editor (`powerline-last-prompt`, on by default), as
    // its renderLastPromptLines does
    const lastPrompt = (name: string, rows: string): ScreenSnapshot => screenFromAnsi(`${readFileSync(join(FIXTURES, `pi/powerline-${name}-200.ansi`), "utf8").replace(/\n$/, "")}\n${rows}\n`);
    const arrow = " \u001b[38;2;102;102;102m↳\u001b[0m \u001b[38;2;102;102;102mwhat does this repo do?\u001b[0m";
    const withPrompt = lastPrompt("draft-typed", arrow);
    expect(inputRowState("pi", withPrompt)).toBe("draft");
    expect(typedDraft("pi", withPrompt)).toBeTrue();
    expect(inputRowState("pi", lastPrompt("draft-empty", arrow))).toBe("ready");
    // anything else under the editor (its autocomplete list) still fails safe
    expect(inputRowState("pi", lastPrompt("draft-typed", `   /model  Select model\n${arrow}`))).toBe("gone");
    // while pi works its upper border carries the spinner: a send then queues, and would join a typed `how`
    expect(typedDraft("pi", screen("working-typed"))).toBeTrue();
    const workingEmpty = readFileSync(join(FIXTURES, "pi/powerline-working-typed-200.ansi"), "utf8").replace(">\u001b[0m how\u001b[0m", ">\u001b[0m\u001b[0m");
    expect(inputRowState("pi", screenFromAnsi(workingEmpty))).toBe("ready");
    // pi 1.5.2 draws that border (CustomEditor.renderTopBorder) with the dashes the row leaves, one where its status fills
    // the row, and ` ↑ 2 more ` in it where the editor scrolls: each is still the box's upper border
    const accent = (text: string): string => `\u001b[38;2;111;164;201m${text}\u001b[0m`;
    const workingBox = (border: string, rows: string[]): ScreenSnapshot => screenFromAnsi([" status", ` ${accent(border)}`,
      ...rows.map((row, index) => index > 0 ? `   ${row}` : ` \u001b[38;2;200;200;200m>\u001b[0m${row === "" ? "" : ` ${row}`}\u001b[0m\u001b[7m\u001b[0m`),
      ` ${accent("─".repeat(border.length))}`].join("\n"));
    for (const border of ["── ⠸ Working ───────", "── ⠸ Auto-compacting... (esc to ─", "── ⠸ Working ──────── ↑ 2 more ─────────────"]) {
      expect(typedDraft("pi", workingBox(border, ["how"]))).toBeTrue();
      expect(typedDraft("pi", workingBox(border, ["line3", "line4", "line5", "line6", "line7"]))).toBeTrue();
      expect(inputRowState("pi", workingBox(border, [""]))).toBe("ready");
    }
  });

  test("pi's editor holding a line typed with leading spaces is a draft to the send, still a dialog's row to the peek", () => {
    const original = readFileSync(join(FIXTURES, "pi/draft-typed-119.ansi"), "utf8");
    const indented = screenFromAnsi(original.replace("leftover draft", "  indented snippet"));
    expect(typedDraft("pi", indented)).toBeTrue();
    expect(inputRowState("pi", indented)).toBe("gone");
    const typedRow = (row: string): boolean => typedDraft("pi", screenFromAnsi(original.replace("leftover draft", row)));
    expect(typedRow("> please retain this quote")).toBeTrue();
    expect(typedRow("→ note to self")).toBeTrue();
    expect(typedRow("> sea\r\n\u001b[38;2;167;152;215m→ Auto-compact\u001b[0m")).toBeFalse();
    expect(typedRow("> quoted\r\n→ an arrow line")).toBeTrue();
  });

  test("a read whose escapes carry no colour or style (bold, resets) proves nothing", () => {
    const original = readFileSync(join(FIXTURES, "pi/draft-typed-119.ansi"), "utf8");
    const colourless = original.split("\u001b[").map((part, at) => at === 0 ? part : part.replace(/^[0-9;:]*m/, "0m\u001b[1m")).join("\u001b[");
    expect(drawsColour(colourless)).toBeFalse();
    expect(drawsColour(original)).toBeTrue();
  });

  test("loads and reads a screen where the runtime has no Intl.Segmenter (Safari 14, Firefox before 125)", async () => {
    const script = `delete Intl.Segmenter;
      const shared = await import(${JSON.stringify(join(import.meta.dir, "input-row.ts"))});
      console.log(shared.screenFromAnsi("\\u276f typed").rows[0].text);`;
    const child = Bun.spawn([process.execPath, "-e", script], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(await child.exited, err).toBe(0);
    expect(out.trim()).toBe("\u276f typed");
  });

  test.each([
    // `/mo` stays in the box, or moves the box (pi, omo, dsh-tui).
    ["qwen", true], ["cline", true], ["dsh-tui", false],
    ["letta", true], ["maki", true], ["kilo", true], ["opencode", true],
    ["pi", false], ["omo", false], ["omp", true],
  ])("%s, recorded in the agent lab: typed text is a draft, its empty box and placeholder are not", (agent, slash) => {
    expect(typed(agent, `${agent}/draft-typed-119.ansi`)).toBeTrue();
    expect(typed(agent, `${agent}/draft-empty-119.ansi`)).toBeFalse();
    expect(typed(agent, `${agent}/draft-slash-119.ansi`)).toBe(slash);
  });

  test("a Qwen draft whose second row starts with Qwen's own mark is still its box's draft (#3769)", () => {
    const rows = readFileSync(join(FIXTURES, "qwen/draft-typed-119.ansi"), "utf8").split("\n");
    const at = rows.findIndex((row) => row.includes("leftover draft"));
    rows.splice(at + 1, 0, "> quoted line\r");
    expect(typedDraft("qwen", screenFromAnsi(rows.join("\n")))).toBeTrue();
  });

  test("omp 18.14 recognizes multiline drafts and ignores unfamiliar editor colours", () => {
    expect(typed("omp", "omp/draft-lines-119.ansi")).toBeTrue();
    // 18.8.7's framed editor reports no cells: never refused
    expect(typed("omp", "omp/settings-idle-119.ansi")).toBeFalse();
    const themed = readFileSync(join(FIXTURES, "omp/draft-typed-119.ansi"), "utf8").replace("\u001b[38;5;254mleftover", "\u001b[38;5;250mleftover");
    expect(typedDraft("omp", screenFromAnsi(themed))).toBeFalse();
  });

  test("omp 18.14's draft is read past an empty first row, an indented row and an empty row between, and as typed when it is the hint's words", () => {
    const lines = readFileSync(join(FIXTURES, "omp/draft-lines-119.ansi"), "utf8");
    expect(typedDraft("omp", screenFromAnsi(lines.replace("leftover draft", "").replace("second line", "    indented")))).toBeTrue();
    const rows = lines.replace("leftover draft", "").split("\n");
    rows.splice(rows.findIndex((row) => row.includes("second line")), 0, "\r");
    expect(typedDraft("omp", screenFromAnsi(rows.join("\n")))).toBeTrue();
    expect(typedDraft("omp", screenFromAnsi(readFileSync(join(FIXTURES, "omp/draft-typed-119.ansi"), "utf8").replace("leftover draft", "⇧⇥ to change thinking effort")))).toBeTrue();
  });

  test.each(["kilo", "opencode"])("%s's box in a session, under its first answer, reads as on its home screen", (agent) => {
    expect(typed(agent, `${agent}/draft-session-typed-119.ansi`)).toBeTrue();
    expect(typed(agent, `${agent}/draft-session-empty-119.ansi`)).toBeFalse();
    expect(typed(agent, `${agent}/draft-session-slash-119.ansi`)).toBeTrue();
  });

  test("recognizes the 2.2.2 OpenCode draft both as ANSI and as a plain live frame", () => {
    const ansi = readFileSync(join(FIXTURES, "opencode/draft-session-typed-120.ansi"), "utf8");
    const screen = screenFromAnsi(ansi);
    expect(typedDraft("opencode", screen)).toBeTrue();
    expect(openCodeEditor(screen.rows.map(row => row.text))?.state).toBe("draft");
  });

  test("reads a framed OpenCode editor without relying on colours, and keeps hints separate from drafts", () => {
    const editor = (...lines: string[]) => ["previous output", " ┃", ...lines.map(line => (" ┃  " + line).trimEnd()),
      " ┃", " ┃  Build · Stub", " ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀", " ctrl+p commands"];
    expect(openCodeEditor(editor(""))).toEqual({ state: "empty", model: "Build · Stub" });
    expect(openCodeEditor(editor('Ask anything… "Fix a T'))?.state).toBe("hint");
    expect(openCodeEditor(editor('Run a command… "pwd"'))?.state).toBe("hint");
    expect(openCodeEditor(editor("first", "", "마지막"))?.state).toBe("draft");
    expect(openCodeEditor(editor("draft", "", ""))?.state).toBe("draft");
    expect(openCodeEditor(editor("draft").slice(2))).toBeNull();
    expect(openCodeEditor(editor("draft").map(line => line === " ┃" ? "   ┃" : line))).toBeNull();
    expect(openCodeEditor([" ┃  old message", " ╹▀▀▀▀▀▀▀▀▀▀"])).toBeNull();
  });

  test("Kilo's empty editor does not include the previous message across blank screen rows", () => {
    const rows = readFileSync(join(FIXTURES, "kilo/draft-session-empty-119.ansi"), "utf8").split("\n");
    rows.fill("", 4, 33);
    expect(typedDraft("kilo", screenFromAnsi(rows.join("\n")))).toBeFalse();
  });

  test("a Pi draft can consist of a single private-use glyph", () => {
    const screen = readFileSync(join(FIXTURES, "pi/draft-typed-119.ansi"), "utf8");
    expect(typedDraft("pi", screenFromAnsi(screen.replace("leftover draft", "\uE0B0")))).toBeTrue();
  });

  test("Letta's inverse cursor cell can contain the only typed character", () => {
    const screen = readFileSync(join(FIXTURES, "letta/draft-typed-119.ansi"), "utf8");
    expect(typedDraft("letta", screenFromAnsi(screen.replace("leftover draft", "\u001b[7mx\u001b[27m")))).toBeTrue();
  });

  test("a character that draws nothing (Letta pads its empty box with zero-width spaces) is no typed text", () => {
    const rule = "\u2500".repeat(60);
    expect(typedDraft("letta", screenFromAnsi([rule, "\u203a \u001b[7m \u001b[0m\u200b\u200b\u200b", rule].join("\n")))).toBeFalse();
    expect(typedDraft("letta", screenFromAnsi([rule, "\u203a typed", rule].join("\n")))).toBeTrue();
  });

  test("only typed-looking cells count: the same words dim, grey or italic are no draft", () => {
    const omo = readFileSync(join(FIXTURES, "omo/draft-typed-119.ansi"), "utf8");
    const styled = (sgr: string) => typedDraft("omo", screenFromAnsi(omo.replace(" leftover draft", ` \u001b[${sgr}mleftover draft\u001b[0m`)));
    expect(styled("0")).toBeTrue();
    expect(styled("2")).toBeFalse();
    expect(styled("3")).toBeFalse();
    expect(styled("38;5;244")).toBeFalse();
    expect(styled("38:2::90:90:90")).toBeFalse();
    expect(typedDraft("claude", screenFromAnsi(["\u2500".repeat(40), "\u276f still typing", "\u2500".repeat(40)].join("\n")))).toBeFalse();
    expect(typedDraft("letta", screenFromAnsi(omo))).toBeFalse();
    // a Codex `›` row with no model line under it is one of the history's messages, not the composer
    expect(typedDraft("codex", screenFromAnsi("› an earlier message"))).toBeFalse();
    expect(typedDraft("codex", screenFromAnsi("› typed\n\n  GPT-6.1-Sol default · ~/work"))).toBeTrue();
    // Codex's placeholder drawn undimmed (NO_COLOR) keeps its `? for shortcuts` hint, which typed text takes away
    expect(typedDraft("codex", screenFromAnsi("› Ask Codex to do anything\n\n  GPT-6.1-Sol default · ~/work\n  ← for agents · ? for shortcuts"))).toBeFalse();
  });
});
