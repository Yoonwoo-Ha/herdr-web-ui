import { Lexer, type MarkedOptions, type Token, Tokenizer, type Tokens, type TokensList } from "marked";

/** A text that is read now, where in it that is what each of these looked for last, and what was made of all of it. */
interface Text { all: string; found: Map<RegExp, number>; made: Map<string, unknown> }
const texts = new WeakMap<Lexer, Text>(), begun = (all: string): Text => ({ all, found: new Map(), made: new Map() });
function through<T>(lexer: Lexer, all: string, reads: () => T): T {
  const around = texts.get(lexer);
  texts.set(lexer, begun(all));
  try { return reads(); } finally { if (around) texts.set(lexer, around); else texts.delete(lexer); }
}

type Rules = Tokenizer["rules"];
/** The rule that finds code in a line, and signs with a `\` before them. At each sign that begins no code it looks to the end of the line for one that ends some: here each looks up the next of its kind. */
function codeIn({ source, flags }: RegExp): RegExp {
  const others = new RegExp(source.slice(source.indexOf("|`+|") + 1), flags);
  return Object.assign(new RegExp(source, flags), { [Symbol.replace](line: string, by: (all: string, code?: string, sign?: string) => string): string {
    const runs = new Map<number, number[]>(), past = new Map<number, number>();
    for (const { 0: { length }, index } of line.matchAll(/`+/g)) if (runs.has(length)) runs.get(length)!.push(index); else runs.set(length, [index]);
    let said = "", at = 0;
    others.lastIndex = 0;
    for (let found = others.exec(line); found; found = others.exec(line)) {
      const { 0: { length }, 1: sign, index } = found, all = sign === undefined ? runs.get(length) ?? [] : [];
      let next = past.get(length) ?? 0;
      while (all[next]! <= index) next += 1;
      past.set(length, next);
      const end = (all[next] ?? index) + length, whole = line.slice(index, end);
      said += line.slice(at, index) + (all[next] === undefined ? by(whole, undefined, sign) : by(whole, whole.slice(0, length)));
      at = others.lastIndex = end;
    }
    return said + line.slice(at);
  } });
}
/**
 * The reader's own rules, but for a `.` in them, which stops at signs that end no line of Markdown, such as U+2028, and for the search of links by their names, which looks
 * far ahead from each bracket behind a `\` as well, though none of these opens a link. And `many` for a line with many brackets or signs of code.
 */
let mended: { rules: Rules; many: Rules["inline"] } | undefined;
function mend({ block, inline: own, other }: Rules): { rules: Rules; many: Rules["inline"] } {
  const whole = ({ source, flags }: RegExp): RegExp => new RegExp(source.replace(/\\.|\[(?:\\.|[^\]\\])*\]|\./g, (one) => one === "." ? "[^\\n]" : one), flags);
  const { source, flags } = own.reflinkSearch, inline = { ...own, reflinkSearch: new RegExp(`\\\\[^]|${source}`, flags) };
  return { rules: { block: Object.fromEntries(Object.entries(block).map(([name, rule]) => [name, whole(rule)])) as Rules["block"], inline, other: { ...other, tableHeader: whole(other.tableHeader) } }, many: { ...inline, anyPunctuationOutsideCode: codeIn(inline.anyPunctuationOutsideCode) } };
}
/** From so many on: the reader's own rule is faster where there are few. */
const MANY = 100;
/** The reader of Markdown, which has the whole of what it reads: its rules get only what is left of it. */
export class Reader extends Lexer {
  constructor(options: MarkedOptions) {
    super(options);
    Object.assign(this.tokenizer.rules, (mended ??= mend(this.tokenizer.rules)).rules);
  }
  override blockTokens(src: string, tokens?: Token[], clipped?: boolean): Token[];
  override blockTokens(src: string, tokens?: TokensList, clipped?: boolean): TokensList;
  override blockTokens(src: string, tokens: Token[] = [], clipped = false): Token[] { return through(this, src, () => super.blockTokens(src, tokens, clipped)); }
  override inlineTokens(src: string, tokens: Token[] = []): Token[] {
    this.tokenizer.rules.inline = src.split(/[[`]/, MANY).length < MANY ? mended!.rules.inline : mended!.many;
    return through(this, src, () => super.inlineTokens(src, tokens));
  }
}
/** All of the text of which `rest` is left, where that begins in it, and what is made once of it, by its name. */
export function allOf(lexer: Lexer, rest: string): { all: string; at: number; once: <T>(name: string, make: () => T) => T } {
  const { all, made } = texts.get(lexer) ?? begun(rest);
  return { all, at: all.length - rest.length, once: (name, make) => { if (!made.has(name)) made.set(name, make()); return made.get(name) as ReturnType<typeof make>; } };
}
/**
 * Where in `rest` the next of these (`g`) begins, or Infinity. A rule asks that at each step it takes: where none is left, or the next one is far
 * away, a long text would be looked through thousands of times. `begins`: where one does that is found here, or that it is none.
 */
export function nextIn(lexer: Lexer, rest: string, wanted: RegExp, begins: (one: RegExpExecArray, from: number) => number | undefined = ({ index }) => index): number {
  const { all, found } = texts.get(lexer) ?? begun(rest), from = all.length - rest.length;
  let at = found.get(wanted) ?? -1;
  if (at < from) {
    let one: RegExpExecArray | null;
    wanted.lastIndex = from;
    for (at = Infinity; at === Infinity && (one = wanted.exec(all));) at = begins(one, from) ?? Infinity;
    found.set(wanted, at);
  }
  return at - from;
}

/** So deep quotes, lists and notes stand in each other. One with deeper ones in it stands there as it was written, all of it: in the innermost there would be room for one letter in a line. The stack ends somewhere else on each device, and what goes past it takes the whole text with it. */
const DEEPEST = 200;
/** A line in which more of them begin: to go down to where they are too deep takes seconds. */
const DEEPER = new RegExp(`^(?:[ \\t]*(?:>|(?:[-+*]|\\d{1,9}[.)]|\\[\\^[^\\]\\s^]{1,64}\\]:)(?=[ \\t]))){${DEEPEST + 1}}`), LINES = /^[^\n]+(?:\n(?![ \t]*(?:\n|$))[^\n]+)*/;
let deep = 0, isDeeper = false;
/** `begins`: whether one stands here, as the reader asks that of each line. */
export function within<T extends Tokens.Generic>(begins: RegExp, src: string, reads: () => T | undefined): T | undefined {
  if (deep >= DEEPEST) { isDeeper ||= begins.test(src); return undefined; }
  if (deep === 0) isDeeper = false;
  let token: T | undefined;
  if (DEEPER.test(src) && begins.test(src)) {
    isDeeper = true;
    token = { type: "unread", raw: LINES.exec(src)![0] } as Tokens.Generic as T;
  } else { deep += 1; try { token = reads(); } finally { deep -= 1; } }
  // no type of the reader's own: what draws it shows what it does not know as it was written
  return token && deep === 0 && isDeeper ? { type: "unread", raw: token.raw } as Tokens.Generic as T : token;
}
/** What begins something of its own below any words, also with nothing between them; a list that begins with 2, or a row such as `|---|---|`, goes on with them or makes a heading of them by what comes below it. */
const BEGINS = /^ {0,3}> {0,4}(?:(?:[-+*]|1[.)]) +[^ ]|#{1,6}(?: |$)|```|~~~|>)/;
/** The last part of a quote before which all is done, whatever comes behind these `lines`: which of its `tokens` that is, and `from` where. Undefined where nobody can tell. */
function lastOf(lines: string, { raw, tokens }: Tokens.Blockquote): { n: number; from: number } | undefined {
  // each begins on a line of its own, which the one before may have left a blank of
  const rows = lines.split("\n"), begin: number[] = [];
  let at = 0, isWhole = true;
  for (const { raw } of tokens) {
    if (!isWhole && !/^[ \t]*\n/.test(raw)) at += 1;
    begin.push(at);
    at += raw.split("\n").length - 1;
    isWhole = raw.endsWith("\n");
  }
  if ((isWhole ? at : at + 1) !== raw.split("\n").length) return undefined;
  for (let n = tokens.length - 1; n > 0; n -= 1) {
    const row = begin[n]!;
    if (tokens[n]!.type !== "space" && /^ {0,3}>/.test(rows[row]!) && (/^(?:heading|hr)$/.test(tokens[n - 1]!.type) || /^ {0,3}> *$/.test(rows[row - 1]!) || BEGINS.test(rows[row]!))) return { n, from: rows.slice(0, row).join("\n").length + 1 };
  }
  return undefined;
}
/** All that is in these, at whatever depth. */
function* allIn(of: unknown): Generator<object> {
  if (typeof of !== "object" || of === null) return;
  yield of;
  for (const one of Object.values(of)) yield* allIn(one);
}
/** What is told by something far behind it, or far before it: a formula by its end, and how wide a tab is. */
const AFAR = /\t|^[ >\d.)*+-]*(?:\$\$|\\\[)/m;
/** And the place where a link leads, by its title and by all links that take it, and a block of code with a fence of another one in it, by whether one is open behind them. */
const isAfar = (one: object): boolean => "type" in one && (one.type === "def" || (one.type === "code" && /\n {0,3}(?:```|~~~)[`~]*[ \t]*[^\s`~]/.test((one as Tokens.Code).raw)));
/**
 * A quote by the reader's own rule. That takes apart all that may go on with it, before it finds that it ends behind its first line, and again behind each
 * list in it that goes on without a sign. So it gets a few lines, of which all but the last part is done, and more of them only where that is all there is.
 */
function inParts(tokenizer: Tokenizer, src: string): Tokens.Blockquote | undefined {
  const { lexer } = tokenizer, { inlineQueue, tokens: { links } } = lexer, before = inlineQueue.length, done: Token[] = [];
  for (let rest = src, most = 1_000; ;) {
    const queued = inlineQueue.length, some = rest.slice(0, rest.indexOf("\n", most) + 1 || undefined);
    // what looks like the place of a link may be none once more is read
    lexer.tokens.links = Object.create(links) as typeof links;
    const token = Tokenizer.prototype.blockquote.call(tokenizer, some), named = Object.entries(lexer.tokens.links);
    lexer.tokens.links = links;
    if (!token || some.length === rest.length || token.raw.length < some.length - 1) {
      if (!token || done.length === 0) { Object.assign(links, Object.fromEntries(named)); return token; }
      const raw = src.slice(0, src.length - rest.length + token.raw.length);
      if (!AFAR.test(raw) && ![...allIn(done), ...allIn(token.tokens)].some(isAfar)) return { ...token, raw, text: raw.replace(/^ {0,3}> ?/gm, ""), tokens: done.concat(token.tokens) };
      inlineQueue.length = before;
      return Tokenizer.prototype.blockquote.call(tokenizer, src);
    }
    const asks = inlineQueue.splice(queued), last = lastOf(some, token);
    if (!last) { most *= 16; continue; }
    const tokens = token.tokens.slice(0, last.n), own = new Set(allIn(tokens));
    for (const one of asks) if (own.has(one.tokens)) inlineQueue.push(one);
    for (const one of tokens) done.push(one);
    rest = rest.slice(last.from);
    most = 1_000;
  }
}
let parted = 0;
export function quote(tokenizer: Tokenizer, src: string): Tokens.Blockquote | undefined {
  // each of those around it that is read in parts may read it twice; and in a list with tabs the rule knows a line by how much is left behind it
  if (parted > 2 || tokenizer.lexer.state.lineColumn) return Tokenizer.prototype.blockquote.call(tokenizer, src);
  parted += 1;
  try { return inParts(tokenizer, src); } finally { parted -= 1; }
}
