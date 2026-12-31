import type { Told } from "./jsonl.ts";

/**
 * What herdr-core types into an agent's line by itself: the report or the task of another terminal (`<hc from="t7 review">…</hc>`),
 * or its own word on terminals that cannot report, a line each. null for everything else, as somebody may quote one.
 * A report may hold such tags itself, so several of which one names a sender are none.
 */
export function typedByCore(text: string): Pick<Extract<Told, { type: "note" }>, "of" | "title" | "text">[] | null {
  const notes: { from: string | undefined; text: string }[] = [];
  let depth = 0, begins = 0, after = 0, from: string | undefined;
  for (const { 0: all, 1: closes, 2: about = "", index } of text.matchAll(/<(\/?)hc(\s[^<>]*)?>/g)) {
    if (closes ? --depth > 0 : depth++ > 0) continue;
    if (depth < 0 || (!closes && text.slice(after, index).trim())) return null;
    if (closes) notes.push({ from, text: text.slice(begins, index).trim() });
    else from = /\sfrom="([^"]*)"/.exec(about)?.[1]?.trim();
    begins = after = index + all.length;
  }
  if (depth !== 0 || text.slice(after).trim() || notes.length === 0 || notes.some((note) => !note.text) || (notes.length > 1 && notes.some((note) => note.from))) return null;
  return notes.map((note) => ({ of: "session", title: note.from || "herdr-core", text: note.text }));
}
