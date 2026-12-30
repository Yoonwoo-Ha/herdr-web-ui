import { CONVERSATION_DELTA_MAX_BYTES, previewPrefix } from "../common/conversation-delta.ts";
import { findLastIndex, plainLines, SOLID_RULE_RE } from "../../dialogs/shared.ts";

const working = /^[·✢✳✶✻✽*] \S.*…(?: \(.*\))?$/u;
const queue = /^  ⎿ +Queued · ctrl\+enter to send now$/u;
const tool = /^(?:[\w.:/-]+|\S.* \(MCP\))\(/u;
/**
 * A group of tool calls on a row of its own, with no ⎿ below it: "Running 1 shell command…", "Reading 2 files… · 3s",
 * then "Read 1 file, ran 4 shell commands". Its dot blinks while it runs, so every other frame draws it indented
 * like one more paragraph of the reply above. A finished group counts only what tools act on, so a reply's own
 * "Ran 3 checks" stays.
 */
const groupStep = String.raw`(?:ran|read|searched for|edited|listed|created) (?:\d+|an?) (?:shell commands?|files?|patterns?|director(?:y|ies))`;
const toolGroup = new RegExp(String.raw`^(?:[A-Z][a-z]+ing (?:for )?(?:\d+|an?) .*…(?: · (?:\d+[hms] ?)+)?|(?=[A-Z])(?i:${groupStep})(?:, ${groupStep})*)$`, "u");
const cjk = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
/** The pill Claude's fullscreen view draws over its last row while scrolled up: "Jump to bottom · fn+↓ to scroll", "1 new message (ctrl+end) ↓" */
const scrolledPill = /(?:^|\s{2,})(?:Jump to bottom · \S+ to scroll|\d+ new messages? \(\S+\) ↓)$/u;

function above(rows: string[], end: number): number {
  let index = end - 1;
  while (index >= 0 && !rows[index]) index--;
  return index;
}

/** The reply being drawn, including an earlier prefix only when the viewport overlaps it. */
export function claudePreviewScreen(screen: string, previous?: string): string | null {
  const rows = plainLines(screen, true);
  const bottom = findLastIndex(rows, row => SOLID_RULE_RE.test(row));
  if (bottom < 2 || !rows.slice(bottom + 1).some(row => /\besc to interrupt\b/iu.test(row))) return null;
  const top = findLastIndex(rows, (row, i) => i < bottom && (SOLID_RULE_RE.test(row) || /^─{2,} .+─$/u.test(row)));
  if (top < 1 || !/^❯(?:\s|$)/u.test(rows[top + 1]!)) return null;

  let end = above(rows, top);
  // scrolled up, the view shows an earlier part of the conversation, not the reply being drawn
  if (scrolledPill.test(rows[end] ?? "")) return null;
  if (/^ +\S+ \S+ · \/effort$/u.test(rows[end] ?? "")) end = above(rows, end);
  if (working.test(rows[end] ?? "")) end = above(rows, end);
  if (queue.test(rows[end] ?? "")) {
    // Claude marks a group of consecutive prompts once, below its last wrapped row.
    for (let i = end - 1; i >= 0; i--) {
      if (rows[i]!.startsWith("  ")) continue;
      if (!/^❯\s/u.test(rows[i]!)) break;
      end = above(rows, i);
    }
  }
  if (scrolledPill.test(rows[end] ?? "")) return null;
  // Only a row of its own: after a blank one, or behind its own dot.
  if (toolGroup.test((rows[end] ?? "").slice(2)) && (/^[●⏺] /u.test(rows[end]!) || !rows[end - 1])) return null;
  let start = end;
  while (start >= 0 && (!rows[start] || rows[start]!.startsWith("  "))) start--;
  const scrolled = start < 0;
  if (scrolled) {
    start = 0;
    while (start < end && !rows[start]) start++;
    if (start >= end) return null;
  }
  const first = scrolled ? rows[start]!.slice(2) : /^[●⏺]\s+(.+)$/u.exec(rows[start]!)?.[1];
  if (!first || tool.test(first) || /^\s*⎿/u.test(first)) return null;
  const width = rows[bottom]!.length;
  let text = first;
  let anchorEnd = 0;
  for (let i = start + 1; i <= end; i++) {
    const line = rows[i]!.slice(2);
    if (/^\s*⎿/u.test(line)) return null;
    const before = rows[i - 1]!;
    const wrapped = cjk.test(before.at(-1) ?? "") && cjk.test(line[0] ?? "") && Bun.stringWidth(before) >= width - 1;
    text += wrapped ? line : "\n" + line;
    if (scrolled && !anchorEnd && line.trim()) anchorEnd = text.length;
  }
  if (/\(ctrl\+o\s+to\s+expand\)/iu.test(text)) return null;
  if (!scrolled) return text;
  if (!previous || !anchorEnd) return null;
  // Claude rewraps earlier words as it scrolls. Replacing each newline with one space preserves offsets.
  const before = previous.replaceAll("\n", " ");
  const visible = text.replaceAll("\n", " ");
  const anchor = visible.slice(0, anchorEnd);
  const at = before.indexOf(anchor);
  if (at < 0 || before.indexOf(anchor, at + 1) >= 0 || !visible.startsWith(before.slice(at))) return null;
  return previous.slice(0, at) + text;
}

export interface ClaudePreview {
  text: string;
  tail?: string;
}

export function claudePreviewSnapshot(screen: string, previous?: ClaudePreview): ClaudePreview | null {
  const text = claudePreviewScreen(screen, previous?.tail ?? previous?.text);
  if (!text) return null;
  if (previous?.tail === undefined && Buffer.byteLength(text) <= CONVERSATION_DELTA_MAX_BYTES) return { text };
  // Keep the prefix on screen and a rolling tail to recognize the next scroll.
  const prefix = previous?.text ?? previewPrefix(text);
  return { text: prefix, tail: text.slice(-CONVERSATION_DELTA_MAX_BYTES) };
}
