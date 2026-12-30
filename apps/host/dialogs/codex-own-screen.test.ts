import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { codexBoxShown, codexOwnScreenOpen, codexEditorOpen } from "./codex.ts";

// Screens recorded from a real Codex in an isolated herdr session (apps/host/fixtures/input-rows/README.md): 0.163.0 as
// `herdr pane read --format ansi` gave them, and 0.167.0 as the text the bridge reads before a send.
const RECORDED = join(import.meta.dir, "../fixtures/input-rows/codex");
const RECORDED_167 = join(import.meta.dir, "../fixtures/input-rows/codex-0.167.0");
const HOST_FIXTURES = join(import.meta.dir, "../fixtures");
const COMPOSER = "› Ask Codex to do anything\n  GPT-6-Astra default fast · main · Context 100% left · 0 in · 0 out\n  ← for agents · ? for shortcuts";
const under = (...rows: string[]): string => ["  >_ OpenAI Codex (v0.167.0)", "     /tmp/proj", "", ...rows].join("\n");

describe("codexOwnScreenOpen", () => {
  it("reads every recorded screen of Codex 0.163: a list, a field, the status line's editor and the pager are open, the composer is not", () => {
    const read = Object.fromEntries(readdirSync(RECORDED).filter((file) => file.endsWith(".ansi")).sort()
      .map((file) => [file.replace(/\.ansi$/, ""), codexOwnScreenOpen(stripVTControlCharacters(readFileSync(join(RECORDED, file), "utf8")))]));
    // open, at 120 and at 40 columns; Escape leaves the /diff pager unchanged, q closes it (`diff-closed-q`)
    const open = ["cd-untrusted-repo-open", "diff-open", "permissions-open", "rename-open", "statusline-open", "theme-open"].flatMap((name) => [`${name}-120`, `${name}-40`]);
    expect(Object.keys(read).filter((name) => read[name]).sort()).toEqual(open.sort());
    // the composer at rest, after each screen closed, and with a draft in it (/mention leaves `@`)
    expect(Object.keys(read).filter((name) => !read[name]).sort()).toEqual(["cd-untrusted-repo-closed-120", "diff-closed-q-120", "diff-closed-q-40", "mention-closed-120",
      "permissions-closed-40", "permissions-idle-120", "permissions-idle-40", "rename-closed-40"]);
  });

  it("reads every recorded screen of Codex 0.167, at 100 and at 40 columns", () => {
    const read: Record<string, boolean[]> = {};
    for (const file of readdirSync(RECORDED_167).filter((name) => name.endsWith(".txt")).sort()) {
      (read[file.replace(/-\d+\.txt$/, "")] ??= []).push(codexOwnScreenOpen(readFileSync(join(RECORDED_167, file), "utf8")));
    }
    const names = (open: boolean): string[] => Object.keys(read).filter((name) => read[name]!.every((value) => value === open)).sort();
    // every list, field, editor, view and pager a command or a key of Codex's opens: herdr reported Codex idle under each
    // (the folder question: blocked at 100 columns, idle at 40, and unknown, so typed into, in its first seconds)
    expect(names(true)).toEqual(["agents", "agents-cancel-ctrl", "agents-help", "diff", "experimental", "experimental-cancel-alt", "find", "history-search", "keymap",
      "keymap-capture", "keymap-edit", "model-advanced", "model-effort", "model-effort-last-row", "model-list", "permissions", "permissions-cancel-alt",
      "permissions-cancel-ctrl", "rename", "resume", "resume-cancel-alt", "review", "statusline", "theme", "trust"]);
    // `-cancel-ctrl` and `-cancel-alt`: the same screens with the lists' cancel key remapped in /keymap, which their footers
    // draw as `^q` and `alt+x`; `keymap-capture` is the view that waits for the new key, with a sentence for a footer
    // the composer: empty, with a draft, with its shortcuts shown (`? / esc close`: it still takes what is typed), with the
    // slash commands' popup over a draft, and at Ultra reasoning effort (its mark `»`, the U L T R A banner under it)
    expect(names(false)).toEqual(["composer-draft", "composer-empty", "composer-shortcuts", "composer-ultra-banner", "composer-ultra-draft", "composer-ultra-empty",
      "composer-ultra-shortcuts", "slash-popup"]);
    expect([...names(true), ...names(false)].length).toBe(Object.keys(read).length);
  });

  it("knows a footer by its keys and the one that leaves, however Codex words or wraps it", () => {
    for (const footer of [
      "  enter select · esc back",
      // the row that picks in /model: Enter there saves the row as the default for every new session
      "  enter default · s session · esc back",
      "  enter apply · s session · esc back",
      "  space toggle · ←/→ reorder · enter save · esc cancel",
      "  space toggle · ←/→ reorder · enter\n  save · esc cancel",
      "  enter submit · esc back",
      "  enter continue · esc cancel",
      // keys the user remapped: a Ctrl chord in caret form and an Alt chord with a plus, as 0.167 draws them, and the
      // hyphen its keymap and config write a chord with
      "  ctrl+j select · q back",
      "  enter select · ^q back",
      "  enter select · alt+x back",
      "  enter select · ctrl-g back",
      "  space toggle · enter save · alt-x save/close",
      "  Remap Shortcut\n  Current: esc\n  Press the new key now. Esc cancels.",
      "  Remap Shortcut\n  Current: esc\n  Press the new key now. Esc\n  cancels.",
      // Codex 0.162 and before
      "  Press enter to select · esc to go back",
      "  Press enter to confirm or esc to go back",
      " ↑/↓ to scroll · pgup/pgdn to page · home/end to jump\n q close",
      " ↑/↓ to scroll · pgup/pgdn to page · hom\n q close",
      // 0.167: items apart by spaces alone, two rows of keys, a key that does two things, wrapped inside its words
      "  ? help  esc back  ↑/↓ move  enter open  n new",
      " enter resume   esc exit   ^c exit   tab focus   ←/→ option\n ^o comfy   ^t preview   ^e exp   ↑/↓ browse",
      "  space toggle · enter save · esc save/close",
      "  space toggle · enter save · esc save/\n  close",
      "  left/right group · enter edit shortcut · * custom · - unbound · esc close",
      "  Find:\n  Type to find · full transcript · esc cancel",
      // the search through earlier prompts has no footer: its field ends the screen
      "  reverse-i-search: fix",
      // the transcript's pager, as 0.167 drew it with `[tui] fullscreen_transcript = false` (seen, not recorded)
      "^space select\n ↑/↓ to scroll · pgup/pgdn to page · home/end to jump\n q close · f3 find · esc browse prompts",
      // its prompt browser (esc in that pager), where Enter rewinds the conversation: its footer begins with a word, and a
      // narrower pane shortens it to one row instead of wrapping it, as 0.167.0 to 0.167.2 drew it at 100, 80, 60, 50,
      // 40, 30 and 20 columns (seen, not recorded)
      "Browsing transcript · ↑↓/jk scroll · ←→/hl prompts · ^t details · ↵ rewind · esc back",
      "Browsing · ↑↓/jk scroll · ←→/hl prompts · ^t details · ↵ rewind · esc back",
      "Browsing · ↑↓/jk ←→/hl · ^t details · ↵ rewind · esc back",
      "Browsing · ↑↓/jk ←→/hl · ↵ rewind · esc",
      "Browsing · ↵ rewind · esc back",
      "Browsing · esc back",
      "Browsing · esc",
    ]) expect(codexOwnScreenOpen(under("  Some list", "› 1. First", "  2. Second", footer)), footer).toBeTrue();
    expect(codexOwnScreenOpen(["› earlier prompt", "  note ·", "Browsing · esc back"].join("\n")), "under a line ending in ·").toBeTrue();
    // the same browser under the composer, the footer where the hint row was (the `prompt_navigation` snapshot in
    // Codex 0.167.1's own tests, codex-rs/tui/src/app/snapshots)
    expect(codexOwnScreenOpen(["› first question", "", "› second question", "", "› Ask Codex to do anything", "", "  gpt-test default · /tmp/project",
      "  Browsing · ↑↓/jk scroll · ←→/hl prompts · ⌃t details · ↵ rewind · esc back"].join("\n")), "under the composer").toBeTrue();
  });

  it("reads the prompt browser's label alone as its footer only on a screen as narrow as the panes Codex draws it in", () => {
    // 0.167.2 at 15 and at 10 columns (seen, not recorded): the transcript's last rows, then the label
    const at15 = ["/ T R A N S C R", "  >_ OpenAI Co…", "     …atch/proj", "› hello narrow", "  check", "■ Conversation", "interrupted -",
      "use /feedback", "if something", "went wrong", "Browsing"].join("\n");
    expect(codexOwnScreenOpen(at15)).toBeTrue();
    expect(codexOwnScreenOpen(["d - use /", "feedback", "if", "something", "went wrong", "Browsing"].join("\n"))).toBeTrue();
    // rows are measured in columns: four flags are eight of them, in sixteen code units
    expect(codexOwnScreenOpen(["› hello", "🇺🇸🇺🇸🇺🇸🇺🇸", "Browsing"].join("\n"))).toBeTrue();
    expect(codexOwnScreenOpen(under("• The view was called", "  Browsing"))).toBeFalse();
    expect(codexOwnScreenOpen(at15.replace("went wrong", "went wrong, as the log above shows"))).toBeFalse();
  });

  it("leaves the composer alone, with whatever it and the conversation above it show", () => {
    for (const [name, screen] of Object.entries({
      "at rest": under(COMPOSER),
      "with a draft, its hint row gone": under("› a draft", "  GPT-6-Astra default fast · main · Context 100% left"),
      "with only the warning beside an empty hint row": under("› @", "  GPT-6-Astra medium fast · main", "                                   ⚠ 1 warning · f2 to view"),
      "at Ultra reasoning effort": under(COMPOSER.replace("›", "»").replace("default fast", "ultra")),
      "working": under("• Working (3s • esc to interrupt)", "", COMPOSER),
      "with a message queued": under("• Messages to be submitted after next tool call (press esc to interrupt and send immediately)", "  ↳ and then", COMPOSER),
      "after one Escape": under("› Ask Codex to do anything", "  esc again to edit previous message"),
      "a status line ending in such words": under("› Ask Codex to do anything", "  GPT-6.1-Sol default · /tmp/proj · Esc cancels."),
      "a hyphenated word that begins like a chord": under("› Ask Codex to do anything", "  alt-text back"),
      "with its shortcuts shown, as 0.167 ends them": under("  /keymap customize", "› Ask Codex to do anything", "  GPT-6.1-Sol default · /tmp/proj", "  ? / esc close"),
      "at Ultra, the banner under the box": under("» Ask Codex to do anything", "                              U L T R A", "  ← for agents · ? for shortcuts"),
      // the composer as 0.167 drew it with `[tui] fullscreen_transcript = false` (seen, not recorded): one row under the box
      "in that layout, at rest": under("› Ask Codex to do anything", "", "  GPT-6.1-Sol default · /tmp/proj · ← for agents"),
      "in that layout, with its shortcuts shown": under("› Ask Codex to do anything", "", "  ? / esc close"),
      "with its shortcuts shown": under("› Ask Codex to do anything", "  / for commands                 ! for shell commands", "  shift + enter for newline      tab to queue message",
        "  esc again to edit previous message   ctrl + c to exit", "  ctrl + t to view transcript"),
      "under an answer that quotes a list's footer": under("• Run /model. You will see:", "  enter select · esc back", "", COMPOSER),
      "with a draft that quotes one": under("› the footer said", "  enter select · esc back", "  GPT-6-Astra default fast · main"),
      "with a draft of the prompt browser's footer": under("› Browsing · ↵ rewind · esc back", "  GPT-6-Astra default fast · main"),
      "a status line naming a thread like a hint": under("› Ask Codex to do anything", "  GPT-6-Astra default · main · esc back"),
      "a status line wrapped before such a name": under("› Ask Codex to do anything", "  GPT-6-Astra ultra · /fixture ·", "  esc cancel"),
      "a status line wrapped before a name that leaves nothing": under("› Ask Codex to do anything", "  GPT-6-Astra ultra · /fixture ·", "  enter save"),
      "a status line wrapped before a name like the prompt browser's footer": under("› Ask Codex to do anything", "  GPT-6-Astra ultra · /fixture ·", "  Browsing · esc back"),
      "a narrow status line wrapped before the prompt browser's label": ["› hi", "  GPT-6 ·", "  main ·", "  Browsing"].join("\n"),
      "an empty screen": "",
      "a shell prompt": "user@host:~/proj$ ",
    })) expect(codexOwnScreenOpen(screen), name).toBeFalse();
  });
});

describe("codexBoxShown", () => {
  it("finds the box on every recorded screen whose own screens are closed, and on none where one is open", () => {
    const screens = [...readdirSync(RECORDED).filter((file) => file.endsWith(".ansi")).map((file) => join(RECORDED, file)),
      ...readdirSync(RECORDED_167).filter((file) => file.endsWith(".txt")).map((file) => join(RECORDED_167, file))]
      .map((file) => stripVTControlCharacters(readFileSync(file, "utf8")));
    expect(screens.length).toBeGreaterThan(30);
    for (const screen of screens) expect(codexBoxShown(screen)).toBe(!codexOwnScreenOpen(screen));
  });

  // a text that starts with a number is drawn like the row under a list's cursor
  it("takes a row with a number for the box only while that is the text we wait for", () => {
    const status = ["", "  model · ~/work", "                    ⚠ 2 warnings · f2 to view"];
    for (const box of [["› 1. do this"], ["» 1. do this", "  2. and that"], ["› 41. step                  ↑", "  42. step"]]) {
      expect([box, codexBoxShown(under(...box, ...status)), codexBoxShown(under(...box, ...status), () => true), codexBoxShown(under(...box), () => true)]).toEqual([box, false, true, true]);
    }
    // the rows of a real one, at rest and in a turn, with a title that reads like a footer
    for (const last of ["", "  tab to queue message", "                    ⚠ 2 warnings · f2 to view"]) expect([last, codexBoxShown(under("› 1. do this", "", "  model default · C:\\work · press enter to start", last), () => true)]).toEqual([last, true]);
    // none of these is the row of a list Codex draws, whoever wrote it
    for (const box of [["› do 1. this", "  1. and that"], ["› 2) do this"], ["› look at this", "  › 1. Yes"]]) expect([box, codexBoxShown(under(...box, ...status))]).toEqual([box, true]);
  });

  it("knows the status line under the box in its second row too, whatever the conversation's title says there", () => {
    const boxes = readFileSync(join(HOST_FIXTURES, "codex-boxes-windows-80.txt"), "utf8").split(/^## /m).slice(1).filter((section) => /^ {2}(?:tab|bravo charlie…)$/m.test(section));
    expect(boxes).toHaveLength(2);
    for (const section of boxes) for (const title of ["return null on empty input", "enter submits twice", "press enter, or esc to go"]) {
      const screen = section.slice(section.indexOf("\n") + 1).trimEnd().replace(/^ {2}(?:tab|bravo charlie…)$/m, `  ${title}`), at = screen.lastIndexOf("\n› ");
      const box = (text: string) => `${screen.slice(0, at)}\n${text}${screen.slice(screen.indexOf("\n\n  stub", at))}`;
      expect([title, codexBoxShown(box("› 1. do this"), () => true), codexBoxShown(box("› 1. do this")), codexBoxShown(box("› look\n  › 1. Yes"))]).toEqual([title, true, false, true]);
    }
  });

  it("takes no recorded list or question for the box, even with our text in it and other words under it", () => {
    const lists = [...readdirSync(RECORDED).map((file) => join(RECORDED, file)), ...readdirSync(RECORDED_167).map((file) => join(RECORDED_167, file)),
      // those with "windows" or "layouts" in their name hold several screens each and have tests of their own
      ...readdirSync(HOST_FIXTURES).filter((file) => file.includes("codex") && !file.includes("windows") && !file.includes("layouts")).map((file) => join(HOST_FIXTURES, file))]
      .filter((file) => /\.(?:txt|ansi)$/.test(file)).map((file) => ({ file, rows: stripVTControlCharacters(readFileSync(file, "utf8")).trimEnd().split("\n") }))
      .filter(({ rows }) => rows.some((row) => /^\s*[›»]\s+\d+\./.test(row)));
    expect(lists.length).toBe(28);
    for (const { file, rows } of lists) {
      const foot = rows.findLastIndex((row) => row.trim() === "");
      for (const below of ["", "\n\n \n"]) expect([file, codexBoxShown(rows.join("\n") + below, () => true)]).toEqual([file, false]);
      for (const footer of ["  Enter to approve · N to deny", "  Press return to go on", "  ↵ take · ⎋ leave", "  Move with the arrows. Esc leaves"]) expect([file, codexBoxShown([...rows.slice(0, foot + 1), footer].join("\n"), () => true)]).toEqual([file, false]);
      // and with nothing under it at all
      expect([file, codexBoxShown(rows.slice(0, foot).join("\n"))]).toEqual([file, false]);
    }
  });

  it("keeps the box while it holds a message of several lines, or a list of suggestions under it", () => {
    expect(codexBoxShown(under("› first line", "  second line", "", "  model · ~/work"))).toBeTrue();
    expect(codexBoxShown(under("› /mo", "", "  /model  choose what model to use"))).toBeTrue();
    expect(codexBoxShown(under("› typed with no status line"))).toBeTrue();
  });

  // Codex 0.179.0 on Windows, recorded on Herdr 1 (0.9.3), where it frames its box
  const rule = "─".repeat(119);
  const status = ["  stub default · C:\\work", "  ← for agents · ? for shortcuts                       ⚠ 2 warnings · f2 to view"];
  it.each([
    ["an empty box", ["› Ask Codex to do anything"], status],
    ["a message of two rows", ["› hello from the queue, long enough to be broken into more than one row of the box", "  Herdr 1 for Windows, end"], status],
    ["a shell command", ["! dir"], ["  stub default · C:\\work", "                                      Shell mode · ⚠ 2 warnings · f2 to view"]],
  ])("finds it between its two rules (%s)", (_, box, status) => {
    expect(codexBoxShown(["  Worked for 1s • 4:18 PM", "", rule, ...box, rule, ...status].join("\n"))).toBeTrue();
    // a rule that frames nothing is another program's
    expect(codexBoxShown(["  Worked for 1s • 4:18 PM", "", ...box, rule, ...status].join("\n"))).toBeFalse();
    expect(codexBoxShown([rule, ...box, rule, "^G Help"].join("\n"))).toBeFalse();
  });

  it("finds it on every box recorded with herdr-core, a shell command's too", () => {
    const recorded = readFileSync(new URL("../fixtures/codex-boxes-windows-80.txt", import.meta.url), "utf8").split(/^## /m).slice(1);
    // its answer to /status has the box's place
    for (const screen of recorded) expect(codexBoxShown(screen.slice(screen.indexOf("\n") + 1).trimEnd())).toBe(!screen.startsWith("slash, sent"));
  });

  it("takes a box marked for a shell command only with Codex's label under it", () => {
    const label = (footer: string) => codexBoxShown(under("! dir", "", "  stub default · C:\\work", footer));
    // at 34 columns, over a wide row's hints, and alone
    for (const footer of ["  Shell mode · ⚠ 1 · f2", "  ← for agents · ? for shortcuts   Shell mode · ⚠ 1 warning · f2 to view", "        Shell mode"]) expect([footer, label(footer)]).toEqual([footer, true]);
    for (const footer of ["", "  ← for agents · ? for shortcuts", "Shell mode", "  Shell modes"]) expect([footer, label(footer)]).toEqual([footer, false]);
    // the label over the mark is another box's
    expect(codexBoxShown(under("        Shell mode", "! dir", "", "  stub default"))).toBeFalse();
    // a shell of another program's own, whose rows begin where Codex's do
    expect(codexBoxShown(["  output of the last command", "", "! ", "  :q to leave"].join("\n"))).toBeFalse();
  });

  // vim 9.2 and Windows' edit as Codex 0.179.0's Ctrl+G opened them on Windows, and nano's key rows
  it.each([
    ["vim", ["", "~", "~", '"/c/work/.tmpLlsj99.md" 0 lines, 0 bytes']],
    ["vim over a file with Codex's mark", ["› an earlier message", "~", "~", '"/c/work/.tmpLlsj99.md" 1 line, 22 bytes']],
    ["edit", [" 파일(F)  편집(E)  보기(V)  도움말(H)", "1 │› an earlier message", "  │", " [CRLF]  [UTF-8]  [공백:4]  1:1"]],
    ["nano", ["  GNU nano 8.3    /tmp/.tmp.md", "› an earlier message", "", "^G Help      ^O Write Out", "^X Exit      ^R Read File"]],
    ["nothing", [""]],
  ])("finds none in %s", (_editor, rows) => {
    expect(codexBoxShown(rows.join("\n"))).toBeFalse();
  });
});

describe("the editor that Codex opened with Ctrl+G", () => {
  // Codex 0.180.0, in 120 columns and in 39, with an editor that draws no screen of its own
  it.each(["editor", "editor-40"])("has the terminal in the recording %s, though the box still shows", (name) => {
    const screen = Bun.stripANSI(readFileSync(new URL(`../../../packages/agents/codex/recordings/0.180.0-${name}.ansi`, import.meta.url), "utf8"));
    const closed = screen.replace(/Save and close external.*/, "? for shortcuts");
    expect([codexEditorOpen(screen), codexEditorOpen(closed)]).toEqual([true, false]);
    // the same words in what was said, over the box
    expect(codexEditorOpen(closed.replace("say ok CONTROL", "$&\n  Save and close external editor to continue."))).toBeFalse();
  });
});
