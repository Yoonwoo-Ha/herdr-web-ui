import { finishPrompt, own, type ParsedPrompt } from "./shared.ts";

/** An agent's folder trust as its screen shows it: the folder, the agent's words on it, and its two rows in order. */
export interface FolderTrust {
  readonly folder: string;
  readonly note: string;
  readonly labels: readonly [string, string];
  /** the row that trusts the folder; the other one quits the agent */
  readonly trustIndex: 0 | 1;
  /** the row under the agent's cursor, which Enter alone would pick */
  readonly selectedIndex: number;
}

/**
 * The trust an agent asks for at start in a new folder, as one card whichever agent asks: the question and its two
 * answers in the user's language, over the folder and the agent's own words. The rows keep the agent's order and its
 * highlight, and are answered with its arrows and Enter; a cursor moved in the terminal moves the highlight only.
 */
export function folderTrustPrompt(agent: string, responder: "agy-trust" | "devin-trust", trust: FolderTrust): ParsedPrompt {
  return finishPrompt(agent, {
    kind: "approval",
    title: own("Folder access"),
    question: own("Trust this folder?"),
    body: `${trust.folder}\n${trust.note}`,
    options: trust.labels.map((_, index) => ({ label: own(index === trust.trustIndex ? "Trust this folder" : "Cancel (exit)"), description: null })),
    multi_select: false,
    custom_option_index: null,
    default_option_index: trust.selectedIndex,
  }, {
    responder,
    menuLabels: [...trust.labels],
    selectedIndex: trust.selectedIndex,
    checkedOptionIndices: [],
    customMenuIndex: null,
    rejectWithEscapeIndex: null,
  }, { default_option_index: undefined });
}

/** The trust row and the quit row, in the screen's order, when the two rows are exactly those. */
export function trustRows(labels: readonly string[]): { labels: [string, string]; trustIndex: 0 | 1 } | null {
  if (labels.length !== 2) return null;
  const trusts = labels.map((label) => /^Yes\b.*\btrust\b/i.test(label));
  const quits = labels.map((label) => /^No\b/i.test(label));
  if (trusts[0] && quits[1]) return { labels: [labels[0]!, labels[1]!], trustIndex: 0 };
  if (quits[0] && trusts[1]) return { labels: [labels[0]!, labels[1]!], trustIndex: 1 };
  return null;
}
