/** The messages and terminal states scripts/send-conformance.ts sends through Chat. */

export type CaseState =
  /** The agent idle with an empty box. */
  | "idle"
  /** A draft typed in the terminal's box before the send. */
  | "draft"
  /** The agent working on an earlier turn. */
  | "busy"
  /** The agent waiting at its approval dialog for a shell command. */
  | "approval"
  /** Right after a finished turn, when an agent may show a dim suggestion in its box. */
  | "after-reply"
  /** Claude Code's box holding one typed space, which herdr's read drops: Ovis sees the box empty. */
  | "unseen-space";

export interface SendCase {
  readonly name: string;
  readonly text: string;
  readonly state: CaseState;
  /** Pasted into the box, where a long text becomes a file: sent as that, or put back into the box as text. The others are typed. */
  readonly pasted?: "file" | "text";
}

const words = (count: number): string => Array.from({ length: count }, (_, index) => `word${index}`).join(" ");

/**
 * Words to `length` characters, ending in a letter, so an agent wraps it between words wherever its edge is. `from` sets
 * its letters: Ovis knows a message on the screen by its first and last 40 letters, so no two cases share those.
 */
function edge(length: number, from: number): string {
  let text = `edge ${from}`;
  for (let at = from * 4; text.length < length; at++) text += ` ${"abcdefghijklmnopqrstuvwxyz"[at % 26]}`;
  text = text.slice(0, length);
  return text.endsWith(" ") ? `${text.slice(0, -1)}x` : text;
}

/**
 * The text cases for an agent in a pane `columns` wide. Each text is sent with the agent idle and its box empty. The edge
 * cases end one to six columns short of the pane's width, so one of them meets the agent's own wrap column, wherever its
 * prompt and margins put it.
 */
export function textCases(columns: number): SendCase[] {
  const cases: Array<[string, string]> = [
    ["plain", "hello from chat"],
    ["trailing space", "a phone keyboard adds a space "],
    ["trailing spaces", "two spaces after  "],
    ["leading spaces", "   indented start"],
    ["trailing tab", "a tab at the end\t"],
    ["trailing newlines", "two newlines after\n\n"],
    ["multiple lines", "first line\nsecond line\nthird line"],
    ["backslash at end", "a path that ends in C:\\Users\\"],
    ["mention at end", "please read @README.md"],
    ["wide characters", "日本語のテキスト 🎉👍🏽 and 한국어"],
    ...[1, 2, 3, 4, 5, 6].map((short): [string, string] => [`row edge -${short}`, edge(columns - short, short)]),
    ["short words across rows", edge(3 * columns - 1, 7)],
    ["one word longer than a row", `see ${"/segment".repeat(Math.ceil(columns / 8) + 2)}.txt`],
    ["wraps", words(60)],
  ];
  return [...cases.map(([name, text]) => ({ name, text, state: "idle" as const })), { name: "long paste as text", text: `${words(700)} as text`, state: "idle", pasted: "text" }, { name: "long paste as a file", text: `${words(700)} as a file`, state: "idle", pasted: "file" }];
}

/** The terminal-state cases, each with a short text. */
export const STATE_CASES: readonly SendCase[] = [
  { name: "leftover draft in the box", text: "sent over a draft", state: "draft" },
  { name: "agent busy", text: "sent while busy", state: "busy" },
  { name: "approval dialog open", text: "sent at a dialog", state: "approval" },
  { name: "dim suggestion after a reply", text: "sent after a reply", state: "after-reply" },
  { name: "a space nobody sees in the box", text: "sent behind a space", state: "unseen-space" },
];

/** The cases a 40-column pane runs: the ones whose text meets the box's edge. */
export const NARROW_CASE_NAMES: ReadonlySet<string> = new Set(["plain", "trailing space", "multiple lines", "wide characters", "row edge -1", "row edge -2", "row edge -3", "row edge -4", "row edge -5", "row edge -6", "short words across rows", "one word longer than a row", "wraps", "backslash at end"]);

export const DRAFT_TEXT = "leftover draft";
