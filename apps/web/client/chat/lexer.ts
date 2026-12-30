import { Marked, type Token, Tokenizer, type Tokens, type TokensList } from "marked";
import cjkFriendly from "marked-cjk-friendly";
import { cited } from "./cited.ts";
import { ADDRESS_WITH, beforeNote, footnotes, mayBeNote } from "./footnotes.ts";
import { formulas } from "./formula.ts";
import { isLined } from "./paths.ts";

/** Whether the text that is read now has a footnote of that name. */
let isNote = (_id: string): boolean => false;
/** Whether `from` begins with the label of a picture of the message that is read now: that says neither where a link leads nor is it one, whatever stands behind it. */
let isLabel = (_from: string): boolean => false;
/** Whether the text that is read now still grows. */
let isGrowing = false;
/** Code of these is written about, and may have code of its own in it. */
const HOLDS = /^(?:text|txt|plain|plaintext|prompt|markdown|md)?$/i, FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*?)[ \t]*$/;
/** Each such block looks through all that is behind it. */
const MOST_READ = 60_000;
/**
 * A prompt that an agent hands over in ```text has commands in it as ```bash, with no more backticks around the whole than around
 * these: by the rules the first ``` behind the commands ends all of it, and the end of the whole begins code that never ends. Such a block
 * goes to its own end, where that leaves no block open. Otherwise the rules hold.
 */
function holding(src: string): Tokens.Code | undefined {
  const [first = ""] = src.split("\n", 1), [, sign, info = ""] = FENCE.exec(first) ?? [];
  if (!sign || src.length > MOST_READ || !HOLDS.test(info)) return undefined;
  const open = [sign.length], lines = src.split("\n");
  let end = 0, holds = false;
  for (let at = 1; at < lines.length; at++) {
    const [, run, says = ""] = FENCE.exec(lines[at]!) ?? [];
    if (!run || run[0] !== sign[0] || (run[0] === "`" && says.includes("`"))) continue;
    if (says === "" && open.length > 0) { if (run.length >= open.at(-1)!) open.pop(); } else if (open.length === 0 || run.length >= open.at(-1)!) open.push(run.length);
    if (end === 0 && open.length === 0) { if (!holds) return undefined; end = at; } else if (end === 0) holds ||= open.length > 1;
  }
  if (!holds || (open.length > 0 && !(isGrowing && end === 0))) return undefined;
  const last = end || lines.length, indent = /^ */.exec(first)![0].length;
  const text = lines.slice(1, last).map((line) => line.slice(Math.min(indent, /^ */.exec(line)![0].length))).join("\n");
  return { type: "code", raw: lines.slice(0, last + 1).join("\n") + (last + 1 < lines.length ? "\n" : ""), lang: info, text };
}
/** So deep quotes and lists stand in each other. One with deeper ones in it stands there as it was written, all of it: in the innermost there would be room for one letter in a line. The stack ends somewhere else on each device, and what goes past it takes the whole text with it. */
const DEEPEST = 200;
let deep = 0, isDeeper = false;
/** `begins`: whether one stands here, as the reader asks that of each line. */
function within<T extends Tokens.Blockquote | Tokens.List>(begins: RegExp, src: string, reads: () => T | undefined): T | undefined {
  if (deep >= DEEPEST) { isDeeper ||= begins.test(src); return undefined; }
  if (deep === 0) isDeeper = false;
  deep += 1;
  let token: T | undefined;
  try { token = reads(); } finally { deep -= 1; }
  // no type of the reader's own: what draws it shows what it does not know as it was written
  return token && deep === 0 && isDeeper ? { type: "unread", raw: token.raw } as unknown as T : token;
}
/** Reads the text only; what is shown is made here from what it read, so nothing an agent writes becomes HTML. */
export const reader = new Marked(cjkFriendly(), { breaks: true, extensions: [...footnotes, ...formulas, cited], tokenizer: {
  // `src/__tests__/a.ts` keeps its lines: `all` has what stood before the rest of it too
  emStrong: (rest, all) => rest.startsWith("_") && isLined(all.slice(0, all.length - rest.length), rest) ? undefined : false,
  // and with Windows the sign before them, `src\__tests__\a.ts`
  escape: (rest) => /^\\__\w{1,40}?__\\/.test(rest) ? undefined : false,
  def: (from) => isLabel(from) ? undefined : false,
  link: (from) => isLabel(from) ? undefined : false,
  fences: (src) => holding(src) ?? false,
  blockquote(src) { return within(this.rules.block.blockquote, src, () => Tokenizer.prototype.blockquote.call(this as Tokenizer, src)); },
  list(src) { return within(this.rules.block.list, src, () => Tokenizer.prototype.list.call(this as Tokenizer, src)); },
  // only two strike out: with one, Korean and Japanese write from where to where ("3~6개를 300~800줄")
  del: (from) => from.startsWith("~~") ? false : undefined,
  // a footnote right behind an address is none of it
  url(src) { const run = /^(?:https?:\/\/|www\.)[^\s<]*/i.exec(src)?.[0], own = run && beforeNote(run, isNote); return own ? Tokenizer.prototype.url.call(this as Tokenizer, own) : false; },
  table(src) {
    const table = Tokenizer.prototype.table.call(this as Tokenizer, src);
    return table && whole(table, (text) => this.lexer.inline(text));
  },
} });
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
    if (!ADDRESS_WITH.test(text)) return tokens;
    void reader.walkTokens(tokens, (token: Token) => { if (token.type === "note") there.add(token["id"]); });
    if (there.size === 0) return tokens;
    isNote = (id) => there.has(id) || (grows && mayBeNote(id));
    return reader.lexer(text);
    // a few words that are read by themselves next have none of these
  } finally { isNote = isLabel = () => false; isGrowing = false; }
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
