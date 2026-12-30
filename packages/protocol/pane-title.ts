const PATH_TITLE = /^(?:~(?=$|[\\/])|\/|[A-Za-z]:[\\/])/;

export function shortPathTitle(title: string): string {
  const trimmed = title.trim();
  return PATH_TITLE.test(trimmed) ? folderName(trimmed) : title;
}

/** A path's last folder, split on either platform's separator: "C:\\work\\api" is "api" as "/work/api" is. */
export function folderName(path: string): string {
  const last = path.split(/[\\/]+/).filter((part) => part !== "").at(-1);
  if (last === undefined) return path;
  return /^[A-Za-z]:$/.test(last) ? `${last}${path[2] ?? "\\"}` : last;
}

/**
 * Codex titles its terminal "<thread> | <project folder>" (0.162: "Respond to greeting |
 * worktree-rapid-valley..."). The row already says where under the title, in full, so the title
 * keeps the thread alone. A title that is only the place is left as it is.
 */
export function codexThreadTitle(title: string): string {
  const at = title.lastIndexOf(" | ");
  return at > 0 && title.slice(0, at).trim() !== "" ? title.slice(0, at) : title;
}

export const SHELL_PREFIX = /^[^:@\s]+@[^:@\s]+:/;
/** Herdr's agent glyph and spinner are already represented by the row mark and badge. */
export const AGENT_CHROME = /^π\s*[^\p{L}\p{N}\s]?\s*/u;
/** What Antigravity puts before the conversation's name, or in its place: how many need somebody ("1 needs you · <name>"), and its own name on herdr. */
const AGY_CHROME = /^(?:⚑\s*)?(?:\d+\s+needs?\s+you(?:\s*·\s*|$))?(?:Antigravity CLI(?:\s*·\s*|$))?/u;

const conversationChrome = new Map<string, RegExp>([["agy", AGY_CHROME]]);

/** The reported title belongs to the chat for agents that keep their shell title in the terminal. */
export function reportedPaneTitle(agent: string | null | undefined, title: unknown): string | undefined {
  return agent && conversationChrome.has(agent) && typeof title === "string" ? title.trim() || undefined : undefined;
}

/**
 * A pane's live title without what is drawn beside it: a shell's `user@host:`, an agent's glyph and
 * spinner, what Antigravity says before its conversation, and the folder Codex adds after its thread.
 */
export function stripPaneChrome(title: string, agent: string | null | undefined, whole = false): string {
  const shellStripped = title.replace(SHELL_PREFIX, "");
  if (!agent) return shellStripped;
  const marked = shellStripped.replace(AGENT_CHROME, "");
  const chrome = conversationChrome.get(agent);
  if (chrome) return marked.replace(chrome, "");
  return agent === "codex" && !whole ? codexThreadTitle(marked) : marked;
}
