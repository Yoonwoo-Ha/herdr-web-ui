import type { Records } from "../agents/agent.ts";
import { type Finds, isSaid } from "../wire/v1.ts";

/** One answer reads on so long, and has so many; its `before` goes on from there. */
const LONG_MS = 400, MANY = 50;
/** So much of the text stands before the words that were found, and after them. */
const LEAD = 32, REST = 160;

/** What a reader sees of Markdown, on one line: of code all of it. */
function prose(text: string): string {
  let fence: string | null = null;
  return text.split("\n").map((line) => {
    const mark = /^[ \t]*(```+|~~~+)(.*)$/.exec(line);
    if (fence !== null) {
      if (!mark || !mark[1]!.startsWith(fence) || mark[2]!.trim()) return line;
      fence = null;
      return "";
    }
    if (mark && !mark[2]!.includes("`")) { fence = mark[1]!; return ""; }
    return line.replace(/^ {0,3}(?:#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]+/, "").replace(/!?\[([^[\]]*)\]\([^()]*\)/g, "$1")
      // of code between the words only its signs go
      .split(/(`+)(.+?)\1(?!`)/).map((part, i) => i % 3 === 1 ? "" : i % 3 === 2 ? part : part.replace(/\*\*|`/g, "").replace(/(?<![\p{L}\p{N}*_])([*_])(?=[^\s*_])([^*_]*[^\s*_])\1(?![\p{L}\p{N}*_])/gu, "$2")).join("");
  }).join(" ").replace(/\s+/g, " ").trim();
}

/** The newest first of what somebody wrote, of what came from another agent and of the answers that hold `words`, in this order and whatever blanks are between them. */
export async function search(records: Records, record: string, words: string, before?: string): Promise<Omit<Finds, "conversation">> {
  const pattern = new RegExp(words.trim().split(/\s+/).map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join(" "), "iu");
  const finds: Finds["finds"] = [], ends: string[] = [], until = Date.now() + LONG_MS;
  for (let at = before; ;) {
    const page = await records.read(record, at === undefined ? {} : { before: at });
    if (at !== undefined) ends.push(at);
    for (const entry of (page?.entries ?? []).toReversed()) {
      if (!isSaid(entry) || (entry.type === "text" && entry.update)) continue;
      // what a person wrote stands there as they wrote it
      const text = entry.type !== "text" ? entry.text.replace(/\s+/g, " ").trim() : prose(entry.text), found = pattern.exec(text);
      if (!found) continue;
      const { index, 0: { length } } = found, end = index + length;
      const lead = index <= LEAD ? text.slice(0, index) : `…${text.slice(index - LEAD, index).replace(/^\S*\s/, "")}`;
      finds.push({ entry: entry.id, mine: entry.type === "user", at: entry.at, end: at ?? null, lead, words: text.slice(index, end), rest: text.slice(end, end + REST) });
    }
    if (!page || page.before === null || page.before === at) return { finds, ends, before: null };
    at = page.before;
    if (finds.length >= MANY || Date.now() > until) return { finds, ends, before: at };
  }
}
