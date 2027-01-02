import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { agyInterruptedAtRest, agyStatusRowAtRest, agyStartScreenCleared, agyStartScreenUnused, codexStartScreenUnused, codexUsageNotice, opencodeStartScreenUnused, promptBoxEmpty, promptBoxHintOnly, readsStartScreen, startScreenMetadata } from "./start-screen.ts";
import { isCustomAgyStatusRow } from "../../dialogs/agy.ts";

const AGY = [
  "❯ agy",
  "",
  "       ▄▀▀▄         Antigravity CLI 1.4.4",
  "      ▀▀▀▀▀▀        user@example.test (Demo plan    )",
  "     ▀▀▀▀▀▀▀▀       Gemini 3.8 Flash (High)",
  "    ▄▀▀     ▀▀▄      /tmp/test-project",
  "   ▄▀▀       ▀▀▄",
  "",
  " ⚠ Warning",
  "  ⎿   \"Gemini 3.1 Pro (Low)\" is no longer available. Using \"Gemini 3.8 Flash (High)\".",
  "",
  " ────────────────────────────────────────",
  " >",
  " ────────────────────────────────────────",
  " ? for shortcuts   Gemini 3.8 Flash · high",
].join("\n");

const CLAUDE = [
  " ▐▛███▛█   Claude Code v2.1.296",
  "▝▜██████▀  Haiku 5.5 · Claude Max",
  " ▝▝   ▝▝   ~/workspace/test-project",
  "────────────────────────────────────────",
  "❯ Try \"fix lint errors\"",
  "────────────────────────────────────────",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents",
].join("\n");

const CODEX = [
  "  >_ OpenAI Codex (v0.162.1)",
  "     /tmp/test-project",
  "  permissions: YOLO mode",
  "  /model - choose what model and reasoning effort to use",
  "› Ask Codex to do anything",
  "  GPT-6-Luna medium fast · /tmp/test-project",
  "  ← for agents · ? for shortcuts",
].join("\n");

const PI = [
  "\u2500".repeat(80),
  "",
  "\u2500".repeat(80),
  "~/code/project (main)",
  "0.0%/262k (auto)                                    zorro-davidau-3.8-flash-next \u2022 xhigh",
].join("\n");

describe("startScreenMetadata", () => {
  it("reads Claude Code's model under its title, as the id its transcript records", () => {
    expect(startScreenMetadata("claude-transcript", CLAUDE)).toEqual({ model: "claude-haiku-5-5", reasoning_effort: null });
    expect(startScreenMetadata("claude-transcript", CLAUDE.replace("Haiku 5.5", "Sonnet 5"))).toEqual({ model: "claude-sonnet-5", reasoning_effort: null });
    // 2.1.354 once an effort was picked, by /effort or --effort
    expect(startScreenMetadata("claude-transcript", CLAUDE.replace("Haiku 5.5", "Opus 5.6 with xhigh effort"))).toEqual({ model: "claude-opus-5-6", reasoning_effort: "xhigh" });
    // the last Claude started in the terminal is the one that runs
    expect(startScreenMetadata("claude-transcript", `${CLAUDE.replace("Haiku 5.5", "Opus 5.6 with xhigh effort")}\n$ claude\n${CLAUDE}`)).toEqual({ model: "claude-haiku-5-5", reasoning_effort: null });
  });

  it("names no Claude model it cannot give an id for certain", () => {
    expect(startScreenMetadata("claude-transcript", CLAUDE.replace("Haiku 5.5", "Opus 5.5 (1M context)")).model).toBeNull();
    expect(startScreenMetadata("claude-transcript", CLAUDE.replace("Haiku 5.5", "Default")).model).toBeNull();
    expect(startScreenMetadata("claude-transcript", "Accessing workspace\nIs this a project you created or one you trust?").model).toBeNull();
  });

  it("reads Codex's model and effort from the line under its composer", () => {
    expect(startScreenMetadata("codex-transcript", CODEX)).toEqual({ model: "gpt-6-luna", reasoning_effort: "medium" });
    expect(startScreenMetadata("codex-transcript", CODEX.replace("GPT-6-Luna medium fast", "GPT-5.6 xhigh"))).toEqual({ model: "gpt-5.6", reasoning_effort: "xhigh" });
  });

  it("reads the model a custom provider names in Codex's footer, as written (#3263)", () => {
    for (const [footer, model, effort] of [
      ["DeepSeek4.1flash(OpenCode) low fast", "DeepSeek4.1flash(OpenCode)", "low"],
      ["gpt-6.1-terra high", "gpt-6.1-terra", "high"],
      ["opus5.5(AG) medium", "opus5.5(AG)", "medium"],
      ["qwen3-coder:30b xhigh", "qwen3-coder:30b", "xhigh"],
    ] as const) {
      const screen = CODEX.replace("GPT-6-Luna medium fast", footer);
      expect(startScreenMetadata("codex-transcript", screen)).toEqual({ model, reasoning_effort: effort });
      expect(codexStartScreenUnused(screen)).toBeTrue();
    }
    expect(startScreenMetadata("codex-transcript", CODEX.replace("GPT-6-Luna medium fast", "DeepSeek4.1flash(OpenCode)"))).toEqual({ model: null, reasoning_effort: null });
    expect(startScreenMetadata("codex-transcript", CODEX.replace("GPT-6-Luna medium fast", "some words high"))).toEqual({ model: null, reasoning_effort: null });
    expect(codexStartScreenUnused(CODEX.replace("GPT-6-Luna medium fast", "DeepSeek4.1flash(OpenCode) low").replace("  \u2190 for agents \u00b7 ? for shortcuts", ""))).toBeFalse();
  });

  it("reads Codex's start screen at Ultra reasoning effort, where the composer's mark is » (Codex 0.164 on)", () => {
    const ultra = CODEX.replace("› Ask Codex to do anything", "» Ask Codex to do anything").replace("GPT-6-Luna medium fast", "GPT-6-Sol ultra");
    expect(startScreenMetadata("codex-transcript", ultra)).toEqual({ model: "gpt-6-sol", reasoning_effort: "ultra" });
    expect(codexStartScreenUnused(ultra)).toBeTrue();
    expect(codexStartScreenUnused(ultra.replace("» Ask Codex to do anything", "» fix the\n  build"))).toBeTrue();
    expect(codexStartScreenUnused(ultra.replace("» Ask", "› hello\n\n• Hi! What should we work on?\n\n» Ask"))).toBeFalse();
  });

  it("reads nothing of a Codex screen without its header or its status line", () => {
    expect(startScreenMetadata("codex-transcript", "  GPT-6-Luna medium fast · /tmp/test-project")).toEqual({ model: null, reasoning_effort: null });
    expect(startScreenMetadata("codex-transcript", "  >_ OpenAI Codex (v0.162.1)\n  Trust this folder?\n› 1. Trust and continue")).toEqual({ model: null, reasoning_effort: null });
  });

  it("takes the model only from the live footer, never from a quoted picker, a draft or a popup", () => {
    const header = "  >_ OpenAI Codex (v0.162.1)";
    const quoted = CODEX.replace(header, `${header}\n• Run /model. You will see:\n  Select Model\n  1. gpt-evil (current)`);
    expect(startScreenMetadata("codex-transcript", quoted)).toEqual({ model: "gpt-6-luna", reasoning_effort: "medium" });
    const draft = CODEX.replace("› Ask Codex to do anything", "› note\n  Select Model\n  1. gpt-typed (current)");
    expect(startScreenMetadata("codex-transcript", draft)).toEqual({ model: "gpt-6-luna", reasoning_effort: "medium" });
    const picker = [header, "  Select Model and Effort", "› 1. GPT-6.1-Sol (default) (current)", "  2. GPT-6-Astra", "  Press enter to select · esc to go back"].join("\n");
    expect(startScreenMetadata("codex-transcript", picker)).toEqual({ model: null, reasoning_effort: null });
    expect(startScreenMetadata("codex-transcript", `${header}\n  GPT-6-Sol high · /tmp/project`)).toEqual({ model: null, reasoning_effort: null });
  });

  it("tells a Codex start screen with nothing said yet from one with a conversation", () => {
    const header = "  >_ OpenAI Codex (v0.162.1)";
    expect(codexStartScreenUnused(CODEX)).toBeTrue();
    expect(codexStartScreenUnused(CODEX.replace("\u203a Ask Codex to do anything", "\u203a fix the\n  build"))).toBeTrue();
    const said = (cells: string) => CODEX.replace("\u203a Ask Codex to do anything", `${cells}\n\n\u203a Ask Codex to do anything`);
    expect(codexStartScreenUnused(said("\u203a hello\n\n\u2022 Hi! What should we work on?"))).toBeFalse();
    expect(codexStartScreenUnused(said("\u203a hello"))).toBeFalse();
    expect(codexStartScreenUnused(said("\u25a0 stream disconnected before completion"))).toBeFalse();
    expect(codexStartScreenUnused(CODEX.replace(header, `${header}\n\u2022 Explored\n  \u2514 Read app.ts`))).toBeFalse();
    expect(codexStartScreenUnused(CODEX.replace(header, ""))).toBeFalse();
    expect(codexStartScreenUnused(CODEX.replace("  \u2190 for agents \u00b7 ? for shortcuts", ""))).toBeFalse();
    expect(codexStartScreenUnused([header, "  Select Model and Effort", "\u203a 1. GPT-6.1-Sol (default) (current)"].join("\n"))).toBeFalse();
    expect(codexStartScreenUnused(`\u203a hello\n\n\u2022 Hi there\n\n${CODEX}`)).toBeFalse();
    expect(codexStartScreenUnused(CODEX.replace(header, "  the tail of an answer\n\u2022 OpenAI Codex (v0.163.0)"))).toBeFalse();
    // the banner boxed, as some versions draw it
    expect(codexStartScreenUnused(CODEX.replace(header, "\u2502 >_ OpenAI Codex (v0.163.0) \u2502"))).toBeTrue();
  });

  it("recognizes a first Agy 1.6 draft without the shortcut row only for the paste that made it", () => {
    const rule = "─".repeat(40);
    const screen = ["▄▀▀▄ Antigravity CLI 1.6.1", " /tmp/project", rule, "> Read the", "  file", "", "  Send the re", "  port.", rule, ""].join("\n");
    const paste = "Read the file\n\nSend the report.";
    expect(agyStartScreenUnused(screen, paste)).toBeTrue();
    expect(agyStartScreenUnused(screen)).toBeFalse();
    expect(agyStartScreenUnused(screen, paste + " More")).toBeFalse();
    expect(agyStartScreenUnused(screen + " Switch Model", paste)).toBeFalse();
    expect(agyStartScreenUnused(screen.replace("1.6.1", "1.4.4"), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen.replace("  file", "  changed"), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen.replace(rule, "✦ Answer\n" + rule), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen.replace("  port.", "> port."), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen.replace("  port.", "  port.\n  more"), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen.replace("  port.", "  port.\n"), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen + "? for shortcuts", "some other message")).toBeFalse();
    const mention = ["Antigravity CLI 1.6.1", rule, "> Read @README.md", rule].join("\n");
    expect(agyStartScreenUnused(mention, "Read @README.md ")).toBeTrue();
    expect(agyStartScreenUnused(mention, "Read @README.md extra")).toBeFalse();
    expect(agyStartScreenUnused(mention, "Read @README.md\n")).toBeFalse();
    const status = "auto · Gemini Neon · high".padStart(40);
    expect(agyStartScreenUnused(screen + status, paste)).toBeTrue();
    expect(agyStartScreenUnused(screen + status)).toBeFalse();
    expect(agyStartScreenUnused(screen + status.trim(), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen + "esc to cancel    Gemini Neon · high".padStart(40), paste)).toBeFalse();
    for (const queued of ["  Press up to edit queued messages   Gemini Neon · high", "  press ↑ to edit queued messages   Gemini Neon · high"]) {
      expect(agyStartScreenUnused(screen.replaceAll(rule, "─".repeat(queued.length)) + queued, paste)).toBeFalse();
    }
    expect(agyStartScreenUnused(screen + "Switch Model".padStart(40), paste)).toBeFalse();
    expect(agyStartScreenUnused(screen + status + "\n  Menu", paste)).toBeFalse();
  });

  it("tells an Agy start screen with nothing said yet from one with a conversation or an open panel", () => {
    expect(agyStartScreenUnused(AGY)).toBeTrue();
    // narrow layout with logo rows above the title and a multi-line draft in the composer
    const narrow = [
      "❯ agy",
      "       ▄▀▀▄",
      "      ▀▀▀▀▀▀",
      "   Antigravity CLI 1.4.4",
      "   user@example.test (Demo plan    )",
      "   Gemini 3.8 Flash (High)",
      "   /tmp/test-project",
      " ────────────────────────────────────────",
      " > fix the",
      "   build",
      " ────────────────────────────────────────",
      " ? for shortcuts   Gemini 3.8 Flash · high",
    ].join("\n");
    expect(agyStartScreenUnused(narrow)).toBeTrue();
    const said = (cells: string) => AGY.replace(" ────────────────────────────────────────\n >", `${cells}\n\n ────────────────────────────────────────\n >`);
    expect(agyStartScreenUnused(said(" > hello\n\n ✦ Hi! How can I help?"))).toBeFalse();
    expect(agyStartScreenUnused(said(" > /model\n  ⎿   Exited /model command"))).toBeFalse();
    expect(agyStartScreenUnused(said(" ● Read(README.md)"))).toBeFalse();
    // a panel open under the composer (/model, /codesearch) or a missing header/footer
    expect(agyStartScreenUnused(`${AGY}\n Switch Model`)).toBeFalse();
    expect(agyStartScreenUnused(AGY.replace(" ? for shortcuts   Gemini 3.8 Flash · high", " Code Search:\n ? for shortcuts   Gemini 3.8 Flash · high"))).toBeFalse();
    expect(agyStartScreenUnused(AGY.replace("       ▄▀▀▄         Antigravity CLI 1.4.4", ""))).toBeFalse();
    expect(agyStartScreenUnused(` > hello\n\n ✦ Hi there\n\n${AGY}`)).toBeFalse();
  });

  it("recognizes an empty Agy 1.6+ start screen when statusLine hides, replaces, or stacks under ? for shortcuts", () => {
    const rule = "─".repeat(60);
    const start = (boxRows: string[], tail: string[] = [], version = "1.6.4") => [
      ` ▄▀▀▄        Antigravity CLI ${version}`,
      " ▀▀▀▀▀▀       user@example.test (Google AI Pro)",
      "    ▀▀▀▀▀▀▀▀      Gemini Carbon (Medium)",
      "   ▄▀▀    ▀▀▄     ~/p",
      "  ▄▀▀      ▀▀▄",
      "",
      rule,
      ...boxRows,
      rule,
      ...tail,
      "",
    ].join("\n");
    const modeHint = "> Accept-edits mode: file edits auto-approved (shift+tab to cycle)";
    const wrappedHint = ["> Auto mode: edits & safe commands", "  auto-approved (shift+tab to", "  cycle)"];
    for (const tail of [
      [],
      ["Hindsight · agent-lcars::ovis"],
      ["Hindsight"],
      ["Gemini 4 Neon (High) · Auto · ctx 26% · 5h 4%"],
      ["? for shortcuts                       auto · Gemini Carbon · medium", "Hindsight · agent-lcars::ovis"],
    ]) {
      expect(agyStartScreenUnused(start([">"], tail), undefined, isCustomAgyStatusRow)).toBeTrue();
      expect(agyStartScreenUnused(start([modeHint], tail), undefined, isCustomAgyStatusRow)).toBeTrue();
      expect(agyStartScreenUnused(start(wrappedHint, tail), undefined, isCustomAgyStatusRow)).toBeTrue();
      expect(agyStartScreenUnused(start(["> hello world", "  second line"], tail), "hello world\nsecond line", isCustomAgyStatusRow)).toBeTrue();
    }
    // Without ? for shortcuts, an unverified draft, folded paste, older Agy, mismatched rules, or stale shell row fails closed.
    expect(agyStartScreenUnused(start(["> half a thought"], []), undefined, isCustomAgyStatusRow)).toBeFalse();
    expect(agyStartScreenUnused(start(["> [Pasted text #1 +18 lines]"], ["Hindsight · agent-lcars::ovis"]), undefined, isCustomAgyStatusRow)).toBeFalse();
    expect(agyStartScreenUnused(start([modeHint], [], "1.5.31"), undefined, isCustomAgyStatusRow)).toBeFalse();
    expect(agyStartScreenUnused(start([modeHint], ["main · dirty"]), undefined, isCustomAgyStatusRow)).toBeFalse();
    expect(agyStartScreenUnused(start([modeHint], ["esc to cancel", "Hindsight · agent-lcars::ovis"]), undefined, isCustomAgyStatusRow)).toBeFalse();
  });

  it("tells OpenCode's home screen, which shows no session, from a session's screen or one drawn over", () => {
    // recorded from OpenCode 2.2.2 in a herdr pane: wide, narrow ("open" over "code"), and a session after its first prompt
    const recorded = (name: string) => readFileSync(join(import.meta.dir, "../../fixtures", `${name}.txt`), "utf8");
    const home = recorded("opencode-home-2.2.2-wide");
    expect(opencodeStartScreenUnused(home)).toBeTrue();
    expect(opencodeStartScreenUnused(recorded("opencode-home-2.2.2-narrow"))).toBeTrue();
    expect(opencodeStartScreenUnused(home.replace("Ask anything\u2026 \"Fix broken tests\"", "fix the build"))).toBeTrue();
    expect(opencodeStartScreenUnused(home.replace("/update to install v2.3.0", ""))).toBeTrue();
    expect(opencodeStartScreenUnused(recorded("opencode-session-2.2.2"))).toBeFalse();
    // 2.0.32's home screen with the autocomplete drawn over the logo
    expect(opencodeStartScreenUnused(recorded("opencode-autocomplete-2.0.32-skill-wide"))).toBeFalse();
    expect(opencodeStartScreenUnused(`hello\n${home}`)).toBeFalse();
    expect(opencodeStartScreenUnused(home.replace("2.2.2", "\u250c Sessions \u2510"))).toBeFalse();
    expect(opencodeStartScreenUnused(home.replace(/\u2579\u2580+/u, ""))).toBeFalse();
    expect(opencodeStartScreenUnused(home.replace(/^ *\u2503.*$/gmu, ""))).toBeFalse();
  });

  it("reads Antigravity's status row with the background tasks marker 1.5.24 appends", () => {
    const tasks = AGY.replace("? for shortcuts   Gemini 3.8 Flash · high", "esc to cancel          auto · Gemini 4 Neon · high · 1 task(s) · /tasks");
    expect(startScreenMetadata("agy-transcript", tasks)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "high" });
    const three = AGY.replace("Gemini 3.8 Flash · high", "Gemini 3.8 Flash · high · 3 task(s) · /tasks");
    expect(startScreenMetadata("agy-transcript", three)).toEqual({ model: "Gemini 3.8 Flash", reasoning_effort: "high" });
    const crlf = AGY.replace("? for shortcuts   Gemini 3.8 Flash · high", "esc to cancel          auto · Gemini 4 Neon · high · 1 task(s) · /tasks\r");
    expect(startScreenMetadata("agy-transcript", crlf)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "high" });
  });

  it.each(["Press up to edit queued messages", "press ↑ to edit queued messages"])("keeps Agy's queue editing hint %p out of the model and leaves readiness unknown", (hint) => {
    const read = (row: string) => startScreenMetadata("agy-transcript", AGY.replace(" ? for shortcuts   Gemini 3.8 Flash · high", row));
    expect(read(`  ${hint}   Gemini Neon · high`)).toEqual({ model: "Gemini Neon", reasoning_effort: "high" });
    expect(read(`${hint}    auto · Gemini 4 Carbon · medium ▇ 82%(3h) · 2 task(s) · /tasks\r`))
      .toEqual({ model: "Gemini 4 Carbon", reasoning_effort: "medium" });
    for (const row of [`  ${hint}`, `  ${hint} · high`, `  ${hint}   Gemini Neon ·`]) {
      expect(read(row)).toEqual({ model: null, reasoning_effort: null });
    }
    expect(agyStatusRowAtRest(`  ${hint}   Gemini Neon · high`)).toBeNull();
  });

  it("reads Antigravity's status row with built-in usage indicators appended", () => {
    const quota = AGY.replace("Gemini 3.8 Flash · high", "Gemini 4 Neon · high ▇ 82%");
    expect(startScreenMetadata("agy-transcript", quota)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "high" });
    const quotaReset = AGY.replace("Gemini 3.8 Flash · high", "auto · Gemini 4 Neon · medium ▇ 82%(3h)");
    expect(startScreenMetadata("agy-transcript", quotaReset)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "medium" });
    const resetOnly = AGY.replace("Gemini 3.8 Flash · high", "Gemini 4 Neon · high resets 3h");
    expect(startScreenMetadata("agy-transcript", resetOnly)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "high" });
    const withTasks = AGY.replace("Gemini 3.8 Flash · high", "Gemini 4 Neon · high ▇ 82%(3h) · 2 task(s) · /tasks");
    expect(startScreenMetadata("agy-transcript", withTasks)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "high" });
  });

  it("tells a turn Agy shows stopped by its own row right above its composer, at rest", () => {
    const rule = "─".repeat(60);
    const status = "? for shortcuts                       auto · Gemini 4 Neon · high";
    const screen = (above: string[], box = [">"], bottom = status) => [...above, rule, ...box, rule, bottom, ""].join("\n");
    const stop = "  ⎿  Interrupted · What should Antigravity CLI do instead?";
    // stopped before any reply, and right after a tool ran; a hint or a draft in the box leaves it stopped
    expect(agyInterruptedAtRest(screen(["> check the logs again", stop]))).toBe(true);
    expect(agyInterruptedAtRest(screen(["● Ran 2 commands", "  ⎿  exit 0", "", stop, ""]))).toBe(true);
    expect(agyInterruptedAtRest(screen(["● Explored 7 files", "", stop], ["> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)"]))).toBe(true);
    expect(agyInterruptedAtRest(screen([stop], ["> half a thought", "  on two rows"]))).toBe(true);
    // a narrow pane wraps the row, at a space or within a word
    expect(agyInterruptedAtRest(screen(["  ⎿  Interrupted · What should Antigravity", "     CLI do instead?"]))).toBe(true);
    expect(agyInterruptedAtRest(screen(["  ⎿  Interrupted · What should Anti", "  gravity CLI do", "  instead?"]))).toBe(true);
    // another row: a tool's own interrupted output, a row cut short, or the stop row with more after it
    expect(agyInterruptedAtRest(screen(["● Ran 1 command", "  ⎿  Interrupted system call"]))).toBe(false);
    expect(agyInterruptedAtRest(screen(["  ⎿  Interrupted"]))).toBe(false);
    expect(agyInterruptedAtRest(screen([stop, "  and then something else"]))).toBe(false);
    expect(agyInterruptedAtRest(screen(["  Interrupted · What should Antigravity CLI do instead?"]))).toBe(false);
    // a prompt sent after it, the turn running again, or a bottom that is no composer
    expect(agyInterruptedAtRest(screen([stop, "> try again"]))).toBe(false);
    expect(agyInterruptedAtRest(screen([stop], [">"], "esc to cancel"))).toBe(false);
    expect(agyInterruptedAtRest(screen([stop], ["Run this command?", "> 1. Yes", "  2. No"]))).toBe(false);
    expect(agyInterruptedAtRest(screen([stop], [" 1. Yes"]))).toBe(false);
    expect(agyInterruptedAtRest([stop, rule, ">", rule].join("\n"))).toBe(false);
    expect(agyInterruptedAtRest([stop, ">", "? for shortcuts"].join("\n"))).toBe(false);
  });

  it("passes over a custom statusLine stacked under Agy's own status row, and only that", () => {
    const rule = "─".repeat(60);
    const status = "? for shortcuts                       auto · Gemini 4 Neon · high";
    const custom = "Gemini 4 Neon (High) · Auto · ctx 26% · 5h 4%";
    const stop = "  ⎿  Interrupted · What should Antigravity CLI do instead?";
    const screen = (...bottom: string[]) => [stop, rule, ">", rule, ...bottom, ""].join("\n");
    // stack_with_default: true draws the custom row under Agy's own, which still tells the composer at rest
    expect(agyInterruptedAtRest(screen(status, custom), isCustomAgyStatusRow)).toBe(true);
    expect(agyInterruptedAtRest(screen(status, "", custom), isCustomAgyStatusRow)).toBe(true);
    expect(agyInterruptedAtRest(screen(status), isCustomAgyStatusRow)).toBe(true);
    // with no reader of custom rows given, the stacked row is no composer's bottom
    expect(agyInterruptedAtRest(screen(status, custom))).toBe(false);
    // the custom row in place of Agy's own, or under a running turn's row, tells no rest
    expect(agyInterruptedAtRest(screen(custom), isCustomAgyStatusRow)).toBe(false);
    expect(agyInterruptedAtRest(screen("esc to cancel                         auto · Gemini 4 Neon · high", custom), isCustomAgyStatusRow)).toBe(false);
    // Agy's own running row under a resting one (a frame drawn over another) is never passed over as a custom row
    for (const running of ["esc to cancel                         auto · Gemini 4 Neon · high", "esc to cancel   auto · Gemini 4 Neon · high ▇ 82%(3h)", "esc to cancel   Gemini 4 Neon · high · 1 task(s) · /tasks"]) {
      expect(agyInterruptedAtRest(screen(status, running), isCustomAgyStatusRow)).toBe(false);
    }
    for (const hint of ["Press up to edit queued messages", "press ↑ to edit queued messages"]) {
      const queued = screen(status, `${hint}   auto · Gemini Neon · high`);
      expect(agyInterruptedAtRest(queued, isCustomAgyStatusRow)).toBe(false);
      expect(promptBoxEmpty(queued, ">", "", isCustomAgyStatusRow)).toBeNull();
    }
    // a row that is no custom status (a shell prompt after Agy exited, two of them) is none
    expect(agyInterruptedAtRest(screen(status, "user@host:~$"), isCustomAgyStatusRow)).toBe(false);
    expect(agyInterruptedAtRest(screen(status, custom, custom), isCustomAgyStatusRow)).toBe(false);
  });

  it("reads Antigravity's status row, the display name and effort, not the banner", () => {
    expect(startScreenMetadata("agy-transcript", AGY)).toEqual({ model: "Gemini 3.8 Flash", reasoning_effort: "high" });
    const working = AGY.replace("? for shortcuts   Gemini 3.8 Flash · high", "esc to cancel          Gemini 3.8 Flash · high");
    expect(startScreenMetadata("agy-transcript", working)).toEqual({ model: "Gemini 3.8 Flash", reasoning_effort: "high" });
    const panel = AGY.replace("? for shortcuts   Gemini 3.8 Flash · high", "                 Gemini 3.8 Flash · high");
    expect(startScreenMetadata("agy-transcript", panel)).toEqual({ model: "Gemini 3.8 Flash", reasoning_effort: "high" });
    const mode = AGY.replace("Gemini 3.8 Flash · high", "auto · Gemini 4 Hydrogen · medium");
    expect(startScreenMetadata("agy-transcript", mode)).toEqual({ model: "Gemini 4 Hydrogen", reasoning_effort: "medium" });
    // agy names its modes in one word (default, accept-edits, plan, auto): a longer prefix is not this row
    const hyphenated = AGY.replace("Gemini 3.8 Flash · high", "accept-edits · Gemini 4 Neon · medium");
    expect(startScreenMetadata("agy-transcript", hyphenated)).toEqual({ model: "Gemini 4 Neon", reasoning_effort: "medium" });
    const twoWords = AGY.replace("Gemini 3.8 Flash · high", "test cases · Release notes · high");
    expect(startScreenMetadata("agy-transcript", twoWords)).toEqual({ model: null, reasoning_effort: null });
    // the banner and a quoted picker are not the row; a missing row names none
    expect(startScreenMetadata("agy-transcript", AGY.replace("? for shortcuts   Gemini 3.8 Flash · high", "? for shortcuts"))).toEqual({ model: null, reasoning_effort: null });
    expect(startScreenMetadata("agy-transcript", AGY.replace("? for shortcuts   Gemini 3.8 Flash · high", "Switch Model\n> Gemini 3.1 Pro (Low)"))).toEqual({ model: null, reasoning_effort: null });
  });

  it("reads Pi's model id and thinking level from its footer's stats row", () => {
    expect(startScreenMetadata("pi-transcript", PI)).toEqual({ model: "zorro-davidau-3.8-flash-next", reasoning_effort: "xhigh" });
    // several providers: Pi names the provider in front
    expect(startScreenMetadata("pi-transcript", PI.replace("zorro", "(openrouter) zorro"))).toEqual({ model: "zorro-davidau-3.8-flash-next", reasoning_effort: "xhigh" });
    expect(startScreenMetadata("pi-transcript", PI.replace("\u2022 xhigh", "\u2022 thinking off"))).toEqual({ model: "zorro-davidau-3.8-flash-next", reasoning_effort: "off" });
    // a model that does not reason states no level
    expect(startScreenMetadata("pi-transcript", PI.replace(" \u2022 xhigh", ""))).toEqual({ model: "zorro-davidau-3.8-flash-next", reasoning_effort: null });
    expect(startScreenMetadata("pi-transcript", PI.replace("0.0%/262k (auto)", "?/1.0M"))).toEqual({ model: "zorro-davidau-3.8-flash-next", reasoning_effort: "xhigh" });
  });

  it("names no Pi model without one, or from a line that is not its footer", () => {
    expect(startScreenMetadata("pi-transcript", PI.replace("zorro-davidau-3.8-flash-next \u2022 xhigh", "no-model"))).toEqual({ model: null, reasoning_effort: null });
    expect(startScreenMetadata("pi-transcript", "about 50% of the 262k window is used by model-x")).toEqual({ model: null, reasoning_effort: null });
    // a narrow pane: Pi cut the id down to two columns after the stats, so the whole id is unknown
    expect(startScreenMetadata("pi-transcript", "~\n0.0%/262k (auto)  claude-sonnet-4-5-2025")).toEqual({ model: null, reasoning_effort: null });
  });

  it("reads only the agents whose screen it knows", () => {
    expect(readsStartScreen("codex-transcript")).toBeTrue();
    expect(readsStartScreen("opencode-transcript")).toBeFalse();
    expect(startScreenMetadata("omo-transcript", CODEX)).toEqual({ model: null, reasoning_effort: null });
    expect(startScreenMetadata("claude-transcript", CODEX)).toEqual({ model: null, reasoning_effort: null });
  });
});


describe("Agy's status row", () => {
  const rule = "─".repeat(60);
  it("reads Agy back at its prompt at rest, a background task running or not, and a running turn at work", () => {
    expect(agyStatusRowAtRest(["answer", rule, ">", rule, "  ● [00:21:42] python3 -u run.py running", rule, "? for shortcuts            auto · Gemini 4 Neon · high · 1 task(s) · /tasks", ""].join("\n"))).toBe(true);
    expect(agyStatusRowAtRest(["⠋ Thinking", rule, ">", rule, "esc to cancel              auto · Gemini 4 Neon · high · 1 task(s) · /tasks"].join("\n"))).toBe(false);
    // a dialog's keys, or nothing: not read either way
    expect(agyStatusRowAtRest(["Run this command?", "> 1. Yes", "  ↑/↓ Navigate · tab Amend"].join("\n"))).toBeNull();
    expect(agyStatusRowAtRest("\n\n")).toBeNull();
  });
});

describe("Agy's input box, as the move reads it", () => {
  const rule = "─".repeat(60);
  const screen = (row: string) => ["● answer", "", rule, row, rule, "? for shortcuts                       auto · Gemini 4 Neon · high", ""].join("\n");
  const paint = (row: string, color = "38;5;8") => screen(row).replace("? for shortcuts", `\x1b[${color}m? for shortcuts\x1b[0m`);

  it("reads empty only when the prompt mark stands alone in it", () => {
    expect(promptBoxEmpty(screen(">"), ">")).toBe(true);
    expect(promptBoxEmpty(screen("> half a thought"), ">")).toBe(false);
    expect(promptBoxEmpty(screen("> first line\n  second line"), ">")).toBe(false);
    // a dialog under the box, or no box at the end: unread, never empty
    expect(promptBoxEmpty(screen(">") + "Run this command?\n> 1. Yes\n  2. No\n  ↑/↓ Navigate\nesc to cancel\n", ">")).toBeNull();
    expect(promptBoxEmpty("● answer\n  more output\n", ">")).toBeNull();
  });

  it("requires Agy's resting footer even when its input line is blank", () => {
    const idle = screen(">");
    for (const row of ["esc to cancel", "? for shortcuts · 1 task(s) · /tasks", "Confirm action", ""]) {
      expect(promptBoxEmpty(idle.replace(/\? for shortcuts.*/, row), ">")).toBeNull();
    }
    expect(promptBoxEmpty(idle + "esc to cancel   auto · Gemini 4 Neon · high", ">")).toBeNull();
  });

  it("takes a fresh Agy's grey hint for an empty box, and typed text for a draft", () => {
    const hint = screen("> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)");
    expect(promptBoxEmpty(hint, ">")).toBe(false);
    expect(promptBoxHintOnly(hint, paint("\x1b[0m\x1b[38;5;12m> \x1b[0m\x1b[38;5;8mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[0m\r"), ">")).toBe(true);
    expect(promptBoxHintOnly(screen("> typed draft"), paint("\x1b[0m\x1b[38;5;12m> \x1b[0mtyped draft\r"), ">")).toBe(false);
    expect(promptBoxHintOnly(screen("> hint typed"), paint("\x1b[38;5;12m> \x1b[0m\x1b[38;5;8mhint\x1b[0m typed"), ">")).toBe(false);
    // the colors dropped (herdr's detection read): no grey seen, so not taken for empty
    expect(promptBoxHintOnly(hint, hint, ">")).toBe(false);
  });

  it("requires the muted shortcut text on the same screen, even for palette grey", () => {
    const hint = screen("> hint"), row = "> \x1b[38;5;8mhint";
    expect(promptBoxHintOnly(hint, screen(row), ">")).toBe(false);
    expect(promptBoxHintOnly(hint, paint(row, "38;2;95;99;104"), ">")).toBe(false);
    expect(promptBoxHintOnly(hint, paint(row).replace("shortcuts", "choices"), ">")).toBe(false);
    expect(promptBoxHintOnly(hint, paint(row).replace("shortcuts", "\x1b[39mshortcuts"), ">")).toBe(false);
    expect(promptBoxHintOnly(hint, paint(row) + screen("> hint"), ">")).toBe(false);
    expect(promptBoxHintOnly(hint, paint("> \x1b[38;2;86;93;101mhint", "38;2;86;93;101"), ">")).toBe(true);
  });

  it("ends the grey at the default foreground or another color, and reads an extended color whole", () => {
    // text typed after the hint whose grey a default-foreground reset (39) ended, not a full reset
    expect(promptBoxHintOnly(screen("> hint typed"), paint("\x1b[38;5;12m> \x1b[38;5;8mhint\x1b[39m typed"), ">")).toBe(false);
    // green from the 256-color palette (38;5;2): its 2 is no dim code
    expect(promptBoxHintOnly(screen("> green"), paint("\x1b[38;5;12m> \x1b[38;5;2mgreen\x1b[0m"), ">")).toBe(false);
    expect(promptBoxHintOnly(screen("> green"), paint("\x1b[38;5;12m> \x1b[38;2;0;200;0mgreen\x1b[0m"), ">")).toBe(false);
    // bright black, dim, and grey set together with a background, stay grey
    expect(promptBoxHintOnly(screen("> hint"), paint("\x1b[38;5;12m> \x1b[90mhint\x1b[0m", "90"), ">")).toBe(true);
    expect(promptBoxHintOnly(screen("> hint"), paint("\x1b[38;5;12m> \x1b[0;2mhint\x1b[0m", "2"), ">")).toBe(true);
    expect(promptBoxHintOnly(screen("> hint"), paint("\x1b[38;5;12m> \x1b[2mhint\x1b[0m", "2"), ">")).toBe(false);
    expect(promptBoxHintOnly(screen("> hint"), paint("\x1b[38;5;12m> \x1b[48;5;2;38;5;8mhint\x1b[0m"), ">")).toBe(true);
  });
});

describe("OmO's input box, as the move reads it", () => {
  const rule = "─".repeat(60);
  const screen = (row: string) => ["answer", "", rule, row, rule, "~/proj • main • 71K/1M (7.1%) (auto)        (team) claude:medium", "(OmO) mem:proj done", ""].join("\n");

  it("reads empty only when its mark stands alone in it", () => {
    expect(promptBoxEmpty(screen("❯"), "❯")).toBe(true);
    expect(promptBoxEmpty(screen("❯ draft"), "❯")).toBe(false);
    // another agent's mark is no OmO box
    expect(promptBoxEmpty(screen("❯"), ">")).toBeNull();
  });
});

/**
 * A Codex 0.177 start screen as it stands when its account is low on a limit (a pane seen 2026-12-16, its folder and model
 * replaced): under the session header, the warning a usage read adds, then the notice drawn right above the composer. Codex
 * wraps the warning at the pane's width onto lines indented two columns, and the notice shortens until it fits half the row.
 */
function codexWarned({ width = 200, headsUp = "⚠ Heads up, you have less than 25% of your weekly limit left. Run /status for a breakdown.",
  notice = "⚠ weekly limit: 14% left · resets at 10:10 AM on 22 Dec · /status", yolo = false, above = [], said = [], header = null, bordered = false }: {
  width?: number; headsUp?: string | null; notice?: string | null; yolo?: boolean; above?: string[]; said?: string[];
  /** what stands at the top in place of the session header, a /status card's own banner and rows */
  header?: string[] | null;
  /** the composer boxed by its rules (Codex 0.174 on, with no background set), the notice right on the top one */
  bordered?: boolean;
} = {}): string {
  const wrap = (text: string): string[] => {
    const rows: string[] = [];
    let row = "";
    for (const word of text.split(" ")) {
      const next = row === "" ? word : `${row} ${word}`;
      if (next.length > width && row !== "") { rows.push(row); row = `  ${word}`; } else row = next;
    }
    return [...rows, row];
  };
  return [
    ...above,
    "",
    ...(header ?? ["  >_ OpenAI Codex (v0.177.4)", "     ~/projects/demo", ...(yolo ? ["  permissions: YOLO mode"] : [])]),
    "",
    ...(headsUp === null ? [] : wrap(headsUp)),
    ...Array<string>(6).fill(""),
    ...said,
    ...(notice === null ? [] : [notice.padStart(width - 1)]),
    ...(bordered ? ["─".repeat(width), "› Ask Codex to do anything", "─".repeat(width)] : ["", "› Ask Codex to do anything"]),
    "",
    "  GPT-6-Luna high · ~/projects/demo · Context 100% left · weekly 14% left",
    "  ← for agents · ? for shortcuts".padEnd(width - 26) + "⚠ 1 warning · f2 to view",
  ].join("\n");
}

/** The card /status draws (codex-rs/tui status snapshots): it starts with the same banner as a session header. */
const CODEX_STATUS_CARD = [
  "  >_ OpenAI Codex (v0.177.4)",
  "",
  "  Visit https://chatgpt.com/codex/settings/usage for up-to-date",
  "  information on rate limits and credits",
  "",
  "  Model:           gpt-6-luna (reasoning high, summaries auto)",
  "  Directory:       ~/projects/demo",
  "  Permissions:     Workspace write, Ask for approval",
  "  Agents.md:       <none>",
  "",
  "  Token usage:     1.2K total  (800 input + 400 output)",
  "  Context window:  100% left (1.2K used / 272K)",
  "  Weekly limit:    [███░░░░░░░░░░░░░░░░░] 14% left (resets 10:10 on 22 Dec)",
];
const boxed = (rows: string[]): string[] => rows.map((row) => `│ ${row.padEnd(76)} │`);

describe("Codex's start screen under its usage notices", () => {
  it("is a start screen with nothing said, in the default and YOLO modes, at any width", () => {
    expect(codexStartScreenUnused(codexWarned())).toBeTrue();
    expect(codexStartScreenUnused(codexWarned({ yolo: true }))).toBeTrue();
    // the notice shortens to fit (usage_notice.rs first_fitting_line), the warning wraps
    for (const [width, notice] of [
      [80, "⚠ weekly limit: 14% left · resets at 10:10 AM on 22 Dec · /status"],
      [60, "⚠ weekly limit: 14% left · /status"],
      [40, "⚠ weekly limit: 14% left"],
      [24, "⚠ weekly 14% left"],
    ] as const) {
      expect(codexStartScreenUnused(codexWarned({ width, notice }))).toBeTrue();
      expect(codexStartScreenUnused(codexWarned({ width, notice, yolo: true }))).toBeTrue();
    }
  });

  it("takes every limit, share and reset Codex words, and a wrap the terminal makes mid-word", () => {
    for (const notice of [
      "⚠ weekly limit: 9% left · resets at 9:05 PM · /status",
      "⚠ weekly limit: 9% left · resets at 21:05 · /status",
      "⚠ weekly limit: 9% left · resets at 07:08 on 7 May · /status",
      "⚠ 5h limit: only 4% left · /status",
      "⚠ 5h limit: <1% left",
      "⚠ monthly spend limit: 12% left · resets at 12:00 AM on 1 Jan · /status",
      "⚠ daily 30% left",
    ]) expect(codexStartScreenUnused(codexWarned({ notice }))).toBeTrue();
    for (const headsUp of [
      "⚠ Heads up, you have less than 50% of your 5h limit left. Run /status for a breakdown.",
      "⚠ Heads up, you have less than 5% of your monthly limit left.",
    ]) expect(codexStartScreenUnused(codexWarned({ headsUp }))).toBeTrue();
    expect(codexStartScreenUnused(codexWarned({ notice: null, headsUp: null }))).toBeTrue();
    const reflowed = codexWarned().replace("· /status", "· /sta\ntus").replace("less than 25%", "less th\n  an 25%");
    expect(codexStartScreenUnused(reflowed)).toBeTrue();
  });

  it("is no start screen once a message is sent under the warning, or another cell is drawn there", () => {
    expect(codexStartScreenUnused(codexWarned({ said: ["› hello", "", "• Hi! What should we work on?", ""] }))).toBeFalse();
    expect(codexStartScreenUnused(codexWarned({ said: ["› hello", ""] }))).toBeFalse();
    for (const cell of [
      ["⚠ MCP server docs failed to start: handshake timed out"],
      ["⚠ Heads up, you have less than 25% of your weekly limit left. Run /status to continue."],
      ["⚠ Heads up, you have less than 25% of your weekly limit left.", "  Ask your admin for more."],
      ["⚠ hourly limit: 14% left · /status"],
      ["⚠ weekly limit: 101% left · /status"],
      ["• Explored", "  └ Read app.ts"],
      ["• Ran ls", "  └ app.ts"],
      ["■ stream disconnected before completion"],
    ]) {
      expect(codexStartScreenUnused(codexWarned({ said: [...cell, ""] }))).toBeFalse();
      expect(codexStartScreenUnused(codexWarned({ headsUp: null, notice: null, said: [...cell, ""] }))).toBeFalse();
    }
  });

  it("is no start screen for a resumed conversation, or a /new or /status card under one, with the notices", () => {
    const conversation = ["› fix the build", "", "• Fixed: the import was missing.", ""];
    // a resume draws the header, then the conversation it replays
    expect(codexStartScreenUnused(codexWarned({ said: conversation }))).toBeFalse();
    // a /new draws a new header under the conversation; a /status card starts with the same banner line
    expect(codexStartScreenUnused(codexWarned({ above: conversation }))).toBeFalse();
    const status = ["", "  Visit https://chatgpt.com/codex/settings/usage for up-to-date", "  information on rate limits and credits", "", "  Context window:  100% left (1.2K used / 272K)"];
    expect(codexStartScreenUnused(codexWarned({ above: conversation, headsUp: null, said: status }))).toBeFalse();
  });

  it("takes a notice right above the composer's own top rule, when the same rule closes it below, and no other rule", () => {
    expect(codexStartScreenUnused(codexWarned({ bordered: true }))).toBeTrue();
    expect(codexStartScreenUnused(codexWarned({ bordered: true, yolo: true }))).toBeTrue();
    expect(codexStartScreenUnused(codexWarned({ bordered: true, width: 60, notice: "⚠ weekly limit: 14% left · /status" }))).toBeTrue();
    expect(codexStartScreenUnused(codexWarned({ bordered: true, headsUp: null }))).toBeTrue();
    const shown = codexWarned({ bordered: true });
    const rule = "─".repeat(200);
    // a rule above with no matching one below, or a shorter one below, is no border of the composer
    expect(codexStartScreenUnused(shown.replace(`› Ask Codex to do anything\n${rule}`, "› Ask Codex to do anything"))).toBeFalse();
    expect(codexStartScreenUnused(shown.replace(`› Ask Codex to do anything\n${rule}`, `› Ask Codex to do anything\n${"─".repeat(199)}`))).toBeFalse();
    // a rule under a notice that is not the composer's
    expect(codexStartScreenUnused(codexWarned().replace("· /status\n", `· /status\n${rule}\n`))).toBeFalse();
    // something said, or another warning, right on the top rule
    expect(codexStartScreenUnused(codexWarned({ bordered: true, said: ["› hello", "", "• Hi! What should we work on?"] , notice: null }))).toBeFalse();
    expect(codexStartScreenUnused(codexWarned({ bordered: true, notice: "⚠ MCP server docs failed to start: handshake timed out" }))).toBeFalse();
    expect(codexStartScreenUnused(codexWarned({ bordered: true, notice: "• Ran ls" }))).toBeFalse();
  });

  it("is no start screen when the last header is a /status card alone, the conversation scrolled away above it", () => {
    for (const header of [CODEX_STATUS_CARD, boxed(CODEX_STATUS_CARD)]) {
      expect(codexStartScreenUnused(codexWarned({ header }))).toBeFalse();
      expect(codexStartScreenUnused(codexWarned({ header, headsUp: null, notice: null }))).toBeFalse();
      expect(codexStartScreenUnused(codexWarned({ header, bordered: true }))).toBeFalse();
      // a new session that ran /status with nothing said yet: its own header is on screen above the card
      expect(codexStartScreenUnused(codexWarned({ said: header }))).toBeTrue();
      expect(codexStartScreenUnused(codexWarned({ said: [...header, "", ...header] }))).toBeTrue();
      // a conversation between that header and the card
      expect(codexStartScreenUnused(codexWarned({ said: ["› fix the build", "", "• Fixed.", "", ...header] }))).toBeFalse();
    }
  });

  it("tells Codex's notices whole, and nothing else", () => {
    expect(codexUsageNotice(["⚠ weekly limit: 14% left · resets at 10:10 AM on 22 Dec · /status"])).toBe("limit");
    expect(codexUsageNotice(["⚠ Heads up, you have less than 25% of your weekly", "  limit left. Run /status for a breakdown."])).toBe("heads-up");
    expect(codexUsageNotice(["⚠ Heads up, you have less than 25% of your weekly"])).toBeNull();
    expect(codexUsageNotice(["⚠ weekly limit: 14% left · resets soon · /status"])).toBeNull();
    expect(codexUsageNotice(["⚠ weekly limit: 14% left · /status · /status"])).toBeNull();
    expect(codexUsageNotice(["• weekly limit: 14% left · /status"])).toBeNull();
  });
});

describe("agyStartScreenCleared", () => {
  const footer = "? for shortcuts          Gemini Neon · high", rule = "─".repeat(44);
  it.each(["", "\n \n", footer, `$ agy\n\n${footer}\n`, `> agy\n${footer}`])("is a start screen not drawn again yet (%#)", (screen) => {
    expect(agyStartScreenCleared(screen)).toBeTrue();
  });
  it.each([`Antigravity CLI 1.6.2\n${rule}\n>\n${rule}\n${footer}`, "$ agy", "esc to cancel", `${footer}\nSwitch Model`,
    "Keyboard: ↑/↓ Navigate  esc Close\n          Gemini Neon · high"])("is no other screen (%#)", (screen) => {
    expect(agyStartScreenCleared(screen)).toBeFalse();
  });
  it("is none of Agy's recorded questions", () => {
    const folder = join(import.meta.dir, "../../fixtures");
    const names = readdirSync(folder).filter((name) => /^agy-1\..*\.txt$/u.test(name));
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => agyStartScreenCleared(readFileSync(join(folder, name), "utf8")))).toEqual([]);
  });
});
