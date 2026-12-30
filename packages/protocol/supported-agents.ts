/**
 * The agents a picker starts. herdr's manifests name more; any of those still runs from a pane's shell.
 * Letta Code is the one here without Chat: nothing reads its conversation, so its pane is used in Terminal.
 *
 * Its own file: the browser imports the value, and packages/protocol/protocol.ts reads `process.env` as it loads.
 */
const PICKED: Readonly<Record<string, true>> = {
  claude: true, codex: true, omp: true, omo: true, pi: true, opencode: true, grok: true, hermes: true, agy: true, devin: true, gjc: true, kimi: true, muse: true, gemini: true, letta: true, "dsh-tui": true,
};
export const SUPPORTED_AGENT_KINDS: ReadonlySet<string> = new Set(Object.keys(PICKED));

/**
 * herdr's custom agents that launch an agent Ovis reads under a name of their own: gentle-shell runs pi
 * with a home of its own and reports pi's lifecycle as `gentle-shell` (#4198). The server still proves
 * the agent from the pane's own processes, as for a pane herdr labels `pi`; the label herdr gives stays
 * the one shown.
 */
const LAUNCHER_NAMES: Readonly<Record<string, string>> = { "gentle-shell": "pi" };

/** The agent Ovis reads and drives a pane as, from the name herdr labels it with. */
export function labelledAgent<T extends string | null | undefined>(label: T): string | T {
  return label && Object.hasOwn(LAUNCHER_NAMES, label) ? LAUNCHER_NAMES[label]! : label;
}
