import { readFileSync } from "node:fs";
import type { InteractivePrompt } from "../../../packages/protocol/protocol.ts";
import type { answerKeys } from "./prompt-answer-keys.ts";

export const EARLIER_BRIDGE_CARD_ID = "cb779b7d598a";

export const labels = (prompt: InteractivePrompt | null) => prompt?.options.map((option) => option.label);
export type Choice = Parameters<typeof answerKeys>[1];
export type KeyPlan = ReturnType<typeof answerKeys>;
/** the plan that presses `keys` one after another */
export const press = (...keys: string[]): KeyPlan => keys.map((key) => ({ keys: [key] }));
// Real omo-ai 5.1.30 pane.read captures at 120 and 45 columns, with the recorded open calls.
export const omoPendingFixture = (name: string) => readFileSync(new URL(`../fixtures/omo-pending-5.1.30-${name}`, import.meta.url), "utf8");
export const omoExtensionTail = omoPendingFixture("extension-tail.txt");
// Real omo-ai 5.1.48 captures of a two-question widget at 120 and 45 columns, with the recorded call.
export const omo48PendingFixture = (name: string) => readFileSync(new URL(`../fixtures/omo-pending-5.1.48-${name}`, import.meta.url), "utf8");
export const withOmoExtensionTail = (screen: string) => screen.replace(/(❯\n─+\n)/, `$1${omoExtensionTail}`);
// OmO's omo-task widget rows under the input box, as a live pane shows them: a live row wrapped onto a
// second line, a live row, a finished row and the `+N more` line
export const omoTaskRows = ` ⠦ AdversarialVerify todo 2... · agent:omo-native-gate-reviewer(openai/gpt-6-astra:high) · turn 10 (47 tools) · $3.2103 · 26779 tok/s · running · 6m
 0s
 ⠋ Map the implementation surface · category:quick · running · 41s
 Review diff|agent:explore background completed
 +2 more
`;
export const CLAUDE_BACKGROUND_APPROVAL_FOOTER = "Esc to cancel · ctrl+x ctrl+k twice to stop background agents";
export const claudeBackgroundApproval = (selected: number, footer = CLAUDE_BACKGROUND_APPROVAL_FOOTER) => {
  const row = (index: number, label: string) => `${index === selected ? " ❯ " : "   "}${index + 1}. ${label}`;
  return [
    "✻ Waiting for 1 background agent to finish",
    "",
    "─".repeat(80),
    " Bash command · from the general-purpose agent",
    " Run shell command",
    "╌".repeat(80),
    " │ systemctl --user start demo.service",
    "╌".repeat(80),
    " │ Permission rule Bash(systemctl --user start:*) requires confirmation for this command.",
    " /permissions to update rules",
    "",
    " Do you want to proceed?",
    row(0, "Yes"),
    row(1, "Yes, and don't ask again for: systemctl --user start demo.service"),
    row(2, "No"),
    "",
    ` ${footer}`,
    "",
  ].join("\n");
};

export const PI_THINKING_HINT = "Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel";
export function piThinking(at = 1, narrow = false, levels = ["off", "medium", "max"], query = ""): string {
  return ["Thinking Level", "", "Shift+Tab cycles thinking levels in-session", "", `> ${query}`, "",
    ...levels.map((level, index) => `${index === at ? "→" : " "} ${level === "medium" ? "✓" : " "} ${level}${narrow ? "" : `    ${level === "max" ? "Maximum reasoning · default" : "Reasoning description"}`}`), "",
    narrow ? "  Enter to\nselect ·\nCtrl+S to set\nas default ·\nEscape/Ctrl+C\nto cancel" : PI_THINKING_HINT,
    "────────────────────────────", "/tmp/fictional", "0.0%/215k (auto)",
  ].join("\n");
}

export const CLAUDE_MODELS: [name: string, said: string][] = [
  ["Default (recommended)", "Fable 5.1"], ["Opus 5.5", "For complex work and everyday tasks"], ["Fable 5.1", "For your toughest challenges"],
  ["Sonnet 5.5", "Most efficient for simpler tasks"], ["Haiku 4.5", "Fastest for quick answers"], ["Sonnet 5", "Efficient for routine tasks"],
  ["Opus 5", "Best for everyday, complex tasks"], ["Fable 5", "Most capable for your hardest and longest-running tasks"],
  ["Opus 4.8", "Best for everyday, complex tasks"], ["Opus 4.7", "Best for everyday, complex tasks"], ["Opus 4.6", "Best for everyday, complex tasks"],
];
export const CLAUDE_MODEL_HINT = "  Enter to set as default · s to use this session only · Esc to cancel";
/** after Esc in the terminal: Claude says what it kept and has its input box back */
export const CLAUDE_MODEL_CLOSED = `❯ /model\n  ⎿  Kept model as Opus 5.5\n\n${"─".repeat(60)}\n❯ \n${"─".repeat(60)}\n  [Opus 5.5] │ app git:(main)\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents\n`;
/**
 * The cursor's column holds `↑` or `↓` on the window's first and last row when the
 * list goes on beyond it, and the effort line under the rows follows the cursor.
 */
export function claudeModelList(at: number, from = 0, shown = 10, hint = CLAUDE_MODEL_HINT): string {
  const window = CLAUDE_MODELS.slice(from, from + shown);
  const below = 12 - from - window.length;
  const rows = window.map(([name, said], index) => {
    const row = from + index;
    const mark = row === at ? "❯" : index === 0 && from > 0 ? "↑" : index === window.length - 1 && below > 0 ? "↓" : " ";
    return `  ${mark} ${`${row + 1}.`.padEnd(3)} ${`${name}${row === 1 ? " ✔" : ""}`.padEnd(21)}  ${said}`;
  });
  return [
    "❯ /model", "", "─".repeat(120), "  Select model",
    "  Switch between Claude models. Your pick becomes the default for new sessions. For other/previous model names,",
    "  specify with --model.", "", ...rows, ...(below > 0 ? [`     … +${below} model${below === 1 ? "" : "s"}`] : []), "",
    at === 4 ? "  ○ Effort not supported for Haiku 4.5" : at === 2 ? "  ● High effort (default) ←/→ to adjust" : "  ◐ Medium effort (default) ←/→ to adjust",
    "", hint, "",
  ].join("\n");
}

export const CODEX_OPENS = "  enter select · esc back";
export const CODEX_PICKS = "  enter default · s session · esc back";
export const CODEX_MODELS: [name: string, said: string][] = [
  ["GPT-6.1-Sol (default)", "Latest workhorse model for coding and everyday work."], ["GPT-6-Astra", "Frontier intelligence for the most demanding work."],
  ["GPT-6-Sol", "Previous generation workhorse model."], ["GPT-6-Luna", "Fast and affordable model for easier tasks."],
  ["GPT-5.6-Sol", "Older generation workhorse model."], ["GPT-5.6-Terra", "Older balanced model for straightforward work."],
  ["GPT-5.6-Luna", "Older fast and efficient model."],
];
export const CODEX_LEVELS: [name: string, said: string][] = [
  ["Low", "Fast responses with lighter reasoning"], ["Medium (default)", "Balances speed and reasoning depth for everyday tasks"],
  ["High", "Greater reasoning depth for complex problems"], ["Extra high", "Extra high reasoning depth for complex problems"],
  ["More reasoning…", "Max and Ultra consume usage limits faster"],
];
export const CODEX_HEAD = "\n  >_ OpenAI Codex (v0.160.1)\n     ~/app\n  permissions: YOLO mode\n\n  Hello, you. Got an idea?\n\n";
/**
 * One of Codex's lists with its cursor on row `at` and `(current)` on the second: the names in one
 * column, what a row says in the next, and under them the footer of the row the cursor is on.
 */
export function codexList(title: string, rows: [string, string][], at: number, footer: (row: number) => string): string {
  const width = Math.max(...rows.map(([name], row) => name.length + (row === 1 ? " (current)".length : 0)));
  return `${CODEX_HEAD}  ${title}\n\n\n${rows.map(([name, said], row) => `${row === at ? "›" : " "} ${row + 1}. ${`${name}${row === 1 ? " (current)" : ""}`.padEnd(width)}  ${said}`).join("\n")}\n\n${footer(at)}\n`;
}
export const codexModels = (at: number, footer: (row: number) => string = () => CODEX_OPENS) => codexList("Select Model and Effort", CODEX_MODELS, at, footer);
/** the levels of a model: every level picks, and the last row opens the list of the advanced ones */
export const codexLevels = (at: number, model = "GPT-6-Astra") => codexList(`Select Reasoning Level for ${model}`, CODEX_LEVELS, at, (row) => row === 4 ? CODEX_OPENS : CODEX_PICKS);

// Claude Code 2.1.294's `/effort` slider with ▲ over level `at` (low, medium, high, xhigh, max),
// as it draws it under the command that opened it. 2.1.311 draws the same with Ultracode's switch
// on: "Ultracode  on", and its line under the names (null: no switch, as for a model without it)
export const CLAUDE_EFFORT_ARROW = [0, 10, 20, 30, 41];
export const CLAUDE_EFFORT_HINT = "  ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel";
export function claudeEffort(at: number, hint = CLAUDE_EFFORT_HINT, ultracode: "on" | "off" | null = "off", key = "Tab"): string {
  // without the switch's column the slider stands further right
  const pad = " ".repeat(ultracode === null ? 39 : 29);
  const track = `${"─".repeat(CLAUDE_EFFORT_ARROW[at]!)}▲${"─".repeat(41 - CLAUDE_EFFORT_ARROW[at]!)}`;
  const names = "low     medium     high     xhigh      max";
  if (ultracode === null) return `❯ /effort\n${"─".repeat(120)}\n  Effort\n\n${pad}Faster${" ".repeat(29)}Smarter\n${pad}${track}\n${pad}${names}\n\n${hint}\n`;
  const under = ultracode === "on" ? `${pad}Ultracode: dynamic workflows on every task` : "";
  return `❯ /effort\n${"─".repeat(120)}\n  Effort\n\n${pad}Faster${" ".repeat(29)}Smarter\n${pad}${track}      Ultracode  ${ultracode}\n${pad}${names}      ${key} to toggle\n${under}\n\n${hint}\n`;
}
// what the slider leaves once `s` applied the switch alone (Claude Code 2.1.311)
export const CLAUDE_ULTRACODE_SET = `❯ /effort\n  ⎿  Ultracode on (this session only): dynamic workflows on every task. Effort stays high.\n${"─".repeat(105)} ultracode ─\n❯\n${"─".repeat(120)}\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents\n`;
// what the slider leaves once `s` picked a level
export const CLAUDE_EFFORT_SET = `❯ /effort\n  ⎿  Set effort level to medium (this session only): Balanced approach with standard implementation and testing\n${"─".repeat(120)}\n❯\n${"─".repeat(120)}\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents\n`;


export function claudeFruitQuestion(at: "Manzana" | "Other" | "Submit", draft = ""): string {
  return [
    "←  ☐ Frutas  ✔ Submit  →",
    "¿Qué frutas?",
    `${at === "Manzana" ? "❯" : " "} 1. [ ] Manzana`,
    "         Manzana",
    "  2. [ ] Pera",
    "         Pera",
    `${at === "Other" ? "❯" : " "} 3. ${draft ? `[✔] ${draft}` : "[ ] Type something"}`,
    `${at === "Submit" ? "❯" : " "}    Submit`,
    "─".repeat(119),
    "  4. Chat about this",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ].join("\n");
}
