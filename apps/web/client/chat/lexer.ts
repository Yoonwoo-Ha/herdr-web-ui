import { type Lexer, Marked, type Token, Tokenizer, type TokenizerExtension, type Tokens, type TokensList } from "marked";
import { addressIn } from "../address.ts";
import { cited } from "./cited.ts";
import { footnotes, hasNoted, mayBeNote, nextNote } from "./footnotes.ts";
import { formulas } from "./formula.ts";
import { pairsOf } from "./pairs.ts";
import { isLined, pageIn } from "./paths.ts";
import { allOf, nextIn, quote, Reader, within } from "./rules.ts";

/** Whether the text that is read now has a footnote of that name. */
let isNote = (_id: string): boolean => false;
/** Whether `from` begins with the label of a picture of the message that is read now: that says neither where a link leads nor is it one, whatever stands behind it. */
let isLabel = (_from: string): boolean => false;
/** Whether the text that is read now still grows. */
let isGrowing = false;

/** Code of these is written about, and may have code of its own in it. */
const HOLDS = /^(?:text|txt|plain|plaintext|prompt|markdown|md)?$/i, FENCES = /^ {0,3}(`{3,}|~{3,})([^\n]*)/gm;
/** A fence, from `at` to `to`. As the first one that is read it begins a block: its last one is at `end` in `of`, if it has one; `holds`: it has blocks in it; `closed`: none is open behind it. */
interface Fence { at: number; to: number; many: number; says: string; of: readonly Fence[]; end: number; holds: boolean; closed: boolean }
/** By where their lines begin. */
function fencesOf(all: string): ReadonlyMap<number, Fence> {
  const kinds: Record<string, Fence[]> = { "`": [], "~": [] };
  for (const { 0: line, 1: run = "", 2: said = "", index: at } of all.matchAll(FENCES)) {
    const says = said.trim(), of = kinds[run[0]!]!;
    if (run[0] === "~" || !says.includes("`")) of.push({ at, to: at + line.length, many: run.length, says, of, end: Infinity, holds: false, closed: false });
  }
  // from the last one up: what stands in a block is known by then, and is looked at once
  for (const of of Object.values(kinds)) for (let i = of.length - 1; i >= 0; i--) {
    const fence = of[i]!;
    for (let next = i + 1; next < of.length;) {
      const { many, says, end } = of[next]!;
      if (many < fence.many) next += 1; else if (says === "") { fence.end = next; break; } else { fence.holds = true; next = end + 1; }
    }
    fence.closed = fence.end === of.length - 1 || of[fence.end + 1]?.closed === true;
  }
  return new Map(Object.values(kinds).flat().map((fence) => [fence.at, fence]));
}
/**
 * A prompt that an agent hands over in ```text has commands in it as ```bash, with no more backticks around the whole than around
 * these: by the rules the first ``` behind the commands ends all of it, and the end of the whole begins code that never ends. Such a block
 * goes to its own end, where that leaves no block open. Otherwise the rules hold.
 */
function holding(lexer: Lexer, src: string): Tokens.Code | undefined {
  if (!/^ {0,3}(?:```|~~~)/.test(src)) return undefined;
  const { all, at, once } = allOf(lexer, src), fence = once("fences", () => fencesOf(all)).get(at);
  if (!fence?.holds || !HOLDS.test(fence.says) || !(fence.closed || (isGrowing && fence.end === Infinity))) return undefined;
  const last = fence.of[fence.end], indent = /^ */.exec(src)![0].length;
  const text = src.slice(fence.to + 1 - at, last && last.at - 1 - at).split("\n").map((line) => line.slice(Math.min(indent, /^ */.exec(line)![0].length))).join("\n");
  return { type: "code", raw: src.slice(0, last && last.to + 1 - at), lang: fence.says, text };
}

/** So many words with a look of their own stand in each other. */
const DEEPEST = 16;
let inside = 0;
/** Where a name in a path ends that has such lines around it, as in `src/__tests__/a.ts`; 0 where none begins at `at`. */
function nameEnd(all: string, at: number): number {
  const rest = all.slice(at), [name] = /^__?[^\W_]\w{0,39}?__/.exec(rest) ?? [];
  return name && isLined(all.slice(0, at), rest) ? at + name.length : 0;
}
/** Words that are strong, slanted or struck out, where `rest` begins with some. `line`: all of the text, with something else in the places of code and links. */
function spanned(lexer: Lexer, rest: string, line: string): Tokens.Generic | undefined {
  const { all, at, once } = allOf(lexer, rest), pair = inside < DEEPEST ? once("pairs", () => pairsOf(line, (at) => nameEnd(all, at))).get(at) : undefined;
  if (!pair) return undefined;
  const raw = rest.slice(0, pair.to - at), text = raw.slice(pair.size, -pair.size);
  inside += 1;
  try { return { type: raw.startsWith("~") ? "del" : pair.size > 1 ? "strong" : "em", raw, text, tokens: lexer.inlineTokens(text) }; } finally { inside -= 1; }
}

const CLOSES: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "“": "”", "‘": "’" };
/** So far the address goes that `text` begins with: a bracket that closes what stands around it ends it, where no more of an address follows, as in `(…/대한민국)에서` and `{…/three}`. */
function unwrapped(text: string): string {
  const open: (string | undefined)[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const sign = text[i]!;
    if (sign in CLOSES) open.push(CLOSES[sign]); else if (/[)\]}”’]/.test(sign) && open.pop() !== sign && !/^[\w/?#&=%~+@-]/.test(text.slice(i + 1, i + 2))) return text.slice(0, i);
  }
  return text;
}
/** What `own` begins with as an address, without what goes on right behind it: the sentence or the bracket that it stands in. */
function addressAt(tokenizer: Tokenizer, own: string): Tokens.Link | undefined {
  for (let token = tokenizer.url(own), rounds = 0; ; rounds += 1) {
    if (!token || token.href.startsWith("mailto:")) return token;
    const { raw } = token, less = addressIn(unwrapped(raw));
    // what is left of it may end in a sign of its sentence again, but in no sentence so often
    if (less === raw || rounds > 20) return { ...token, href: raw.replace(/^www\./i, "https://$&") };
    token = tokenizer.url(less);
  }
}
/** Nor is a footnote a part of it, or another address that is not in its path, its query or behind its `#`. */
const NONE_OF_IT = /[\s<>"`]/g, ANOTHER = /[^/=?#&](?=https?:\/\/)/gi, WWW = /www\.(?=[\w-]+\.[a-z])/gi, address: TokenizerExtension = { name: "link", level: "inline", start(text) {
  // also behind a quotation mark or another bracket than `(`, where the reader's own rule sees none
  return nextIn(this.lexer, text, WWW, ({ index, input }) => /[\w/.@-]/.test(input[index - 1] ?? "") ? undefined : index);
}, tokenizer(text) {
  const { state, tokenizer } = this.lexer, [raw] = /^(?:https?:\/\/|www\.)/i.exec(text) ?? [];
  if (!raw || state.inLink) return undefined;
  const end = Math.min(text.length, nextNote(this.lexer, text, isNote), nextIn(this.lexer, text, NONE_OF_IT), nextIn(this.lexer, text.slice(1), ANOTHER) + 2);
  // thousands of them may stand in one word, each with all the others behind it: most end soon
  for (let most = 200; ; most *= 8) {
    const token = addressAt(tokenizer, text.slice(0, Math.min(end, most)));
    // the reader's own rule would take all that is behind it for one
    if (most >= end || (token ? token.raw.length : 0) < most / 2) return token ?? { type: "text", raw, text: raw };
  }
} };
/** Marked removes backslashes from destinations. Keep an escaped ampersand literal when the page
 * later reads character references, including in a definition used by several links. */
function pageOf({ rules }: Tokenizer, { raw, href, type }: Tokens.Link | Tokens.Image | Tokens.Def): string {
  if (href.includes("&") && raw.includes("\\&")) {
    const source = (type === "def" ? rules.block.def : rules.inline.link).exec(raw)?.[2]?.replace(rules.other.hrefBrackets, "$1");
    if (source?.replace(rules.inline.anyPunctuation, "$1") === href) {
      return pageIn(source.replace(rules.inline.anyPunctuation, (_, sign: string) => sign === "&" ? "&amp;" : sign));
    }
  }
  return pageIn(href);
}

/** Blanks that no line ends with. The reader asks at each of them whether one does. */
const BLANKS = / {50,}/g, blanks: TokenizerExtension = { name: "text", level: "inline", start(text) { return nextIn(this.lexer, text, BLANKS); }, tokenizer(text) { const raw = /^ {50,}(?=[^ \n]|$)/.exec(text)?.[0]; return raw ? { type: "text", raw, text: raw } : undefined; } };
/** A line that makes a heading of those above it, and what ends these before that, as the reader has it. */
const UNDER = /\n {0,3}(?:=+|-+)[ \t]*(?:\n|$)/g;
let ends: RegExp | undefined;
/** By how many signs begin a piece of code, what ends it. */
const WORD = /\S/g, CODE_ENDS = new Map<number, RegExp>(), codeEnd = (many: number): RegExp => { if (!CODE_ENDS.has(many)) CODE_ENDS.set(many, new RegExp(`[^\`]\`{${many}}(?!\`)`, "g")); return CODE_ENDS.get(many)!; };
/** Reads the text only; what is shown is made here from what it read, so nothing an agent writes becomes HTML. */
export const reader = Object.assign(new Marked({ breaks: true, extensions: [...footnotes, ...formulas, cited, address, blanks], tokenizer: {
  emStrong(rest, line) { return /^[*_]/.test(rest) ? spanned(this.lexer, rest, line) as Tokens.Em | undefined : undefined; },
  del(rest, line) { return rest.startsWith("~~") ? spanned(this.lexer, rest, line) as Tokens.Del | undefined : undefined; },
  // and with Windows the sign before them, `src\__tests__\a.ts`
  escape: (rest) => /^\\__\w{1,40}?__\\/.test(rest) ? undefined : false,
  codespan(rest) { const run = /^`+/.exec(rest)?.[0]; return run && nextIn(this.lexer, rest.slice(run.length), codeEnd(run.length)) < Infinity ? false : undefined; },
  // not behind the last words
  br(rest) { const raw = /^(?: *|\\)\n[ \t]*/.exec(rest)?.[0]; return raw && nextIn(this.lexer, rest.slice(raw.length), WORD) < Infinity ? { type: "br", raw } : undefined; },
  def(from) { const token = isLabel(from) ? undefined : Tokenizer.prototype.def.call(this, from); return token && { ...token, href: pageOf(this, token) }; },
  link(from) { const token = isLabel(from) ? undefined : Tokenizer.prototype.link.call(this, from); return token && { ...token, href: pageOf(this, token) }; },
  fences(src) { return holding(this.lexer, src) ?? false; },
  // a tag alone on its line ends no paragraph: by its own rule the reader goes through all lines behind it first, and that at each of them
  html(src) { return /^(?:paragraph|text)$/.test(this.lexer.state.lastToken?.type ?? "") && !this.rules.other.htmlBeginRegex(4).test(src) ? undefined : false; },
  blockquote(src) { return within(this.rules.block.blockquote, src, () => quote(this, src)); },
  list(src) { return within(this.rules.block.list, src, () => Tokenizer.prototype.list.call(this, src)); },
  // each line of a point asks anew whether one far below makes a heading of them all
  lheading(src) {
    const under = nextIn(this.lexer, src, UNDER);
    return under < Infinity && under <= nextIn(this.lexer, src, ends ??= new RegExp(this.rules.other.lheadingContInterrupt, "g")) ? false : undefined;
  },
  table(src) {
    const table = Tokenizer.prototype.table.call(this, src);
    return table && whole(table, (text) => this.lexer.inline(text));
  },
} }), { lexer: (text: string): TokensList => new Reader(reader.defaults).lex(text) });
/** What a few words in a line are. */
export const wordsOf = (text: string): Token[] => new Reader(reader.defaults).inlineTokens(text.replace(/\r\n?/g, "\n"));
/** What a row has beyond its head, as `git log | head` that nobody escaped, stands in its last cell: the reader drops it, and half a command looks like a whole one. */
function whole(table: Tokens.Table, tokensOf: (text: string) => Token[]): Tokens.Table {
  const count = table.header.length;
  table.raw.split("\n").slice(2, 2 + table.rows.length).forEach((line, at) => {
    // where the reader takes a line apart: at each `|` but one with an odd number of `\` before it
    const signs: number[] = [];
    for (let i = 0, slashes = 0; i < line.length; i += 1) {
      if (line[i] === "|" && slashes % 2 === 0) signs.push(i);
      slashes = line[i] === "\\" ? slashes + 1 : 0;
    }
    const isBlank = (from: number, to?: number): boolean => line.slice(from, to).trim() === "", first = signs.length > 0 && isBlank(0, signs[0]) ? 1 : 0;
    let last = signs.length;
    while (last > first && isBlank(signs[last - 1]! + 1, signs[last])) last -= 1;
    if (last - first + 1 <= count) return;
    // as it was written, with its blanks and also where nothing stands between two of them
    const from = first + count - 2, text = line.slice(from < 0 ? 0 : signs[from]! + 1, signs[last]).trim().replaceAll("\\|", "|");
    Object.assign(table.rows[at]![count - 1]!, { text, tokens: text.length > MOST_CELL ? [{ type: "text", raw: text, text }] : tokensOf(text) });
  });
  return table;
}
/** Nobody reads a longer one, and to look for signs in it takes long. */
const MOST_CELL = 10_000;

/** Reads all of a text. Where an address ends may hang on the notes, which stand behind it: then it is read twice. While it `grows` they may still come. `opens` gives null for a number that no picture of it has. */
export function tokensOf(text: string, grows = false, opens: (n: number) => unknown = () => null): TokensList {
  try {
    isGrowing = grows;
    isLabel = (from) => { const n = /^ {0,3}\[Image #(\d+)\]/.exec(from)?.[1]; return n !== undefined && opens(Number(n)) !== null; };
    isNote = (id) => grows && mayBeNote(id);
    const tokens = reader.lexer(text), there = new Set<string>();
    if (!hasNoted(text)) return tokens;
    void reader.walkTokens(tokens, (token: Token) => { if (token.type === "note") there.add(token["id"]); });
    if (there.size === 0) return tokens;
    isNote = (id) => there.has(id) || (grows && mayBeNote(id));
    return reader.lexer(text);
    // a few words that are read by themselves next have none of these
  } finally { isNote = isLabel = () => false; isGrowing = false; }
}

/** A name as the reader compares it with others: `Größe` and `GRÖSSE` are one. */
const tagOf = (name: string): string => name.trim().replace(/[ \t\r\n]+/g, " ").toLowerCase().split("ı").map((part) => part.toUpperCase().toLowerCase()).join("ı");
/** The names under which a text says where its links lead, of those that a link takes: `[words][name]`, `[name][]` or `[name]`. */
export function takenOf(tokens: readonly Token[]): ReadonlySet<string> {
  const taken = new Set<string>();
  if (tokens.some(({ type }) => type === "def")) void reader.walkTokens([...tokens], ({ type, raw }: Token) => {
    const [, words, name] = type === "link" || type === "image" ? /^!?\[([^]*?)\](?:\[((?:\\[^]|[^\\[\]])*)\])?$/.exec(raw) ?? [] : [], own = name || words;
    if (own) taken.add(tagOf(own));
  });
  return taken;
}
export const isHtml = ({ type }: Token): boolean => type === "html";
/** Tags that nothing has to close. */
const ALONE = /^(?:area|br|col|embed|hr|img|input|link|meta|source|track|wbr|li|dt|dd|tr|td|th|thead|tbody|tfoot|option)$/i;
/** How many more tags this opens than it closes. */
const opens = (html: string): number => [...html.replace(/<!--[^]*?-->/g, "").matchAll(/<(\/?)([a-z][a-z\d-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/gi)].reduce((sum, [, ends, name, alone]) => ALONE.test(name!) || alone ? sum : sum + (ends ? -1 : 1), 0);
/** The parts of a text that are drawn one after the other: `size` blocks at most, or from a tag to where it is closed, with all between them. One that is never closed holds nothing. */
export function partsOf(tokens: readonly Token[], size: number): { from: number; to: number; html: boolean }[] {
  if (size === Infinity) return [{ from: 0, to: tokens.length, html: tokens.some(isHtml) }];
  let sum = 0;
  const parts: { from: number; to: number; html: boolean }[] = [], open = tokens.map((token) => sum += isHtml(token) ? opens(token.raw) : 0), least = [...open];
  for (let i = least.length - 2; i >= 0; i--) least[i] = Math.min(least[i]!, least[i + 1]!);
  for (let from = 0, to = 0; from < tokens.length; from = to) {
    const html = isHtml(tokens[from]!);
    if (html) {
      const before = open[from - 1] ?? 0;
      if (least[from]! <= before) while (open[to]! > before) to++;
      to++;
    } else while (to < tokens.length && to - from < size && !isHtml(tokens[to]!)) to++;
    parts.push({ from, to, html });
  }
  return parts;
}
