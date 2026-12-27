import type { Token, TokenizerAndRendererExtension, Tokens } from "marked";

/** What a sentence takes from elsewhere, `[^1]`, and the line that says from where, `[^1]: …`. */
const REF = /^\[\^([^\]\s^]{1,64})\](?!\()/, NOTE = /^ {0,3}\[\^([^\]\s^]{1,64})\]:[ \t]*/;
/** A line with which something else begins: a heading, a quote, a fence, a table, a list, or where a link leads. */
const BEGINS = /^ {0,3}(?:#{1,6}[ \t]|\[[^\]]+\]:|>|`{3}|~~~|\||[-+*][ \t]|\d{1,9}[.)][ \t])/, INDENTED = /^(?: {2,4}|\t)/;
const idOf = (written: string): string => written.toLowerCase();

/** So far a note goes: over the lines right behind its first one, and over the paragraphs after it that are set in. */
function linesOf(text: string): string[] {
  const lines: string[] = [];
  let kept = 0;
  // line by line: an answer may end in thousands of notes, and each would take all the others apart
  for (let from = 0; from <= text.length;) {
    const at = text.indexOf("\n", from), line = text.slice(from, at < 0 ? text.length : at), isNext = lines.at(-1)?.trim() !== "";
    if (line.trim() !== "") {
      if (lines.length > 0 && (NOTE.test(line) || !(INDENTED.test(line) || (isNext && !BEGINS.test(line))))) break;
      kept = lines.length + 1;
    }
    lines.push(line);
    if (at < 0) break;
    from = at + 1;
  }
  return lines.slice(0, Math.max(kept, 1));
}

/** Where the next note begins in a paragraph. It is asked without the first sign of that, so the beginning of what it gets is none of a line. */
const beginOf = (text: string): number | undefined => { const at = /\n {0,3}\[\^[^\]\s^]{1,64}\]:/.exec(text)?.index; return at === undefined ? undefined : at + 1; };
/** What may be the name of a note, and is no pattern such as `[^a-z]`. */
const NAME = /^(?!(?:\w-\w)+$)[\p{L}\d_-]+$/u;
export const mayBeNote = (id: string): boolean => NAME.test(id);
/** So far an address goes that has a reference to a note right behind it; null where there is none. In others `[^` is a part of a pattern, as in `?find=[^a-z]`. */
export function beforeNote(address: string, isNote: (id: string) => boolean): string | null {
  for (const { 1: id, index } of address.matchAll(/\[\^([^\]\s^]{1,64})\]/g)) if (isNote(idOf(id!))) return address.slice(0, index);
  return null;
}
/** An address with what may be a reference in it. */
export const ADDRESS_WITH = /(?:https?:\/\/|www\.)[^\s<]*\[\^/i;

export const footnotes: TokenizerAndRendererExtension[] = [
  { name: "note", level: "block", childTokens: ["tokens"], start: beginOf, tokenizer(text) {
    const [head, id] = NOTE.exec(text) ?? [];
    if (!head) return undefined;
    const lines = linesOf(text), written = lines.join("\n"), raw = written + /^\n*/.exec(text.slice(written.length))![0];
    return { type: "note", raw, id: idOf(id!), head, tokens: this.lexer.blockTokens([lines[0]!.slice(head.length), ...lines.slice(1).map((line) => line.replace(INDENTED, ""))].join("\n"), []) };
  } },
  { name: "noteRef", level: "inline", start: (text) => { const at = text.indexOf("[^"); return at < 0 ? undefined : at; }, tokenizer(text) {
    const [raw, id] = REF.exec(text) ?? [];
    return raw ? { type: "noteRef", raw, id: idOf(id!) } : undefined;
  } },
];

export interface FootnoteNumber { n: number; isThere: boolean }
/**
 * The numbers of those that a text both names and has, in the order in which it names them. While it `grows` those whose note may still
 * come have theirs already: the notes stand at its end, and what somebody reads by then would move with each that gets shorter above it.
 * `walk` calls for each token of it.
 */
export function numbersOf(walk: (each: (token: Token) => void) => void, grows = false): ReadonlyMap<string, FootnoteNumber> {
  const named = new Set<string>(), there = new Set<string>(), inLinks = new Set<Token>();
  walk((token) => {
    // in the words of a link it leads nowhere of its own, and those of a picture are only its name
    if (token.type === "link" || token.type === "image" || inLinks.has(token)) for (const one of (token as Tokens.Generic).tokens ?? []) inLinks.add(one);
    if (token.type === "noteRef" && !inLinks.has(token)) named.add(token["id"]); else if (token.type === "note") there.add(token["id"]);
  });
  return new Map([...named].filter((id) => there.has(id) || (grows && NAME.test(id))).map((id, i) => [id, { n: i + 1, isThere: there.has(id) }]));
}
