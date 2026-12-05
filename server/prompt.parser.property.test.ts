import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseInteractivePrompt } from "./prompt.ts";

const choice = fc.integer({ min: 1, max: 99 });
const rule = "─".repeat(60);
const menu = (value: number, hint: string, earlier = "") => [
  earlier, rule, " ☐ Setup", "", "│ Which setup?", "", `❯ 1. Variant ${value}`, "     Use the prepared script.",
  "  2. Manual setup", "  3. Type something.", rule, "  4. Chat about this", "", hint,
].join("\n");

test("unrelated numbered messages above a Claude menu cannot supply its choices (#517)", () => {
  fc.assert(fc.property(choice, fc.integer(), (value, prior) => {
    const screen = menu(value, "Enter to select · ↑/↓ to navigate · Esc to cancel", `❯ 1. Prior request ${prior}\n\n⏺ Already done.\n`);
    expect(parseInteractivePrompt("claude", screen)?.options.map(({ label }) => label)).toEqual([`Variant ${value}`, "Manual setup"]);
  }));
});

test("a wrap in the Claude menu's navigation hint keeps the question actionable (commit cf07f34b22)", () => {
  fc.assert(fc.property(choice, fc.constantFrom(" · Esc to\ncancel", "\n· Esc to cancel", " · Esc\n  to cancel"), (value, end) => {
    const screen = menu(value, `Enter to select · ↑/↓ to navigate${end}`);
    expect(parseInteractivePrompt("claude", screen)).toMatchObject({
      kind: "question", options: [{ label: `Variant ${value}` }, { label: "Manual setup" }],
    });
  }));
});

test("an aligned Claude preview panel never becomes part of the selectable options (#485)", () => {
  fc.assert(fc.property(choice, fc.integer({ min: 24, max: 45 }), (value, column) => {
    const row = (label: string, preview: string) => label.padEnd(column, " ") + preview;
    const screen = [
      rule, "←  ☐ Layout  ☐ Features  ✔ Submit  →", "", "Which layout?", "",
      row(`❯ 1. Grid ${value}`, "┌─────────────┐"), row("  2. List │ wide", "│  A preview  │"),
      row("", "│             │"), row("", "└─────────────┘"), "", row("", "Notes: press n to add notes"), "",
      rule, "  Chat about this", "",
      "Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions · Esc to cancel",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)?.options).toEqual([
      { label: `Grid ${value}`, description: null }, { label: "List │ wide", description: null },
    ]);
  }));
});

test("a plan stays actionable when its footer wraps inside the filename extension (#2737)", () => {
  fc.assert(fc.property(choice, (value) => {
    const screen = [
      rule, "   Ready to code?", "", "   Here is Claude's plan:", "╌".repeat(60),
      `   Plan: update file ${value}`, "", "   1. Add a heading.", "╌".repeat(60), "", rule,
      "   Claude has written up a plan and is ready to execute. Would you like to proceed?", "",
      "   ❯ 1. Yes, and use auto mode", "     2. Yes, manually approve edits", "     3. Tell Claude what to change",
      "        shift+tab to approve with this feedback", "",
      `   ctrl+g to edit in VS Code · ~/.claude/plans/plan-${value}.m`, "   d",
    ].join("\n");
    expect(parseInteractivePrompt("claude", screen)?.kind).toBe("plan");
    expect(parseInteractivePrompt("claude", `${screen}\n⏺ Updated file`)).toBeNull();
  }));
});

test("one extension status row under Pi's footer leaves its dialog options intact (#2639)", () => {
  fc.assert(fc.property(choice, (value) => {
    const screen = [
      rule, "", " Which mode?", "", ` → Mode ${value}`, "   Leave unchanged",
      " ↑↓ navigate  enter select  escape/ctrl+c cancel", rule, rule,
      "/tmp/app", "0.0%/215k (auto)                      some-model • medium", `worktree: main · usage ${value}%`,
    ].join("\n");
    expect(parseInteractivePrompt("pi", screen)?.options.map(({ label }) => label)).toEqual([`Mode ${value}`, "Leave unchanged"]);
    expect(parseInteractivePrompt("pi", `${screen}\nSome later output\nMore output`)).toBeNull();
  }));
});
