import type { Lexer, TokenizerExtension } from "marked";
import { chartOf } from "./charts.ts";
import { nextIn } from "./rules.ts";

/** Whether it makes words of its own for others: a line of them is enough for a million signs. */
export const isWild = (tex: string): boolean => /\\(?:[egx]?def|(?:re)?newcommand|providecommand|(?:future)?let)(?![A-Za-z])/.test(tex);

/** From the start of a line to the end of one, over several lines, none of them empty. A longer one is not set. */
const BLOCK = /^ {0,3}(?:\$\$((?:(?!\$\$|\n[ \t]*\n)[^]){1,4000})\$\$|\\\[((?:(?!\\\]|\n[ \t]*\n)[^]){1,4000})\\\])[ \t]*(?:\n+|$)/;
/** In a line. Sums of money (`$5 and $10`), and names in a shell (`$HOME/$USER`), are none. */
const INLINE = /^(?:\\\(([^`\n]{1,2000}?)\\\)|(?!\$\d[\d.,]*\s+\p{L})\$([^\s$\\`]|[^\s$`][^\n$`]*[^\s$\\`])\$(?![A-Za-z\d_${#@*(`]))/u;
const BLOCKS = /\n {0,3}(?:\$\$|\\\[)/g, EMPTY = /\n[ \t]*\n/g, ENDS: Readonly<Record<string, RegExp>> = { $$: /\$\$/g, "\\[": /\\\]/g, "\\(": /\\\)/g };
/** Whether what begins here has an end near enough: each that has none would be read as far as one may go. */
function ends(lexer: Lexer, text: string, most: number): boolean {
  const [head, sign] = /^ {0,3}(\$\$|\\[[(])/.exec(text) ?? [], end = sign ? nextIn(lexer, text.slice(head!.length), ENDS[sign]!) : Infinity;
  return end <= most && end <= nextIn(lexer, text, EMPTY);
}

/** What a formula says. It is copied so: of several lines only the empty ones around it are left out, and a blank or the end of a line behind a `\` is a sign of its own. */
function texOf(said: string): string {
  const tex = said.includes("\n") ? said.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "") : said.trim();
  return /(?:^|[^\\])(?:\\\\)*\\$/.test(tex) && !said.endsWith(tex) ? `${tex} ` : tex;
}
/** A formula with signs by which it is read again as the same one: what cannot stand between two `$` goes between `\(` and `\)`. Those of a block have lines of their own where its lines or blanks count, or where a comment, `% so`, would take the last one in. */
export function sourceOf(tex: string, isBlock: boolean): string {
  const short = `$${tex}$`;
  if (isBlock) return /\n|^\s|\s$|(?:^|[^\\])(?:\\\\)*%/.test(tex) ? `$$\n${tex}\n$$` : `$${short}$`;
  return INLINE.exec(short)?.[0] === short ? short : `\\(${tex}\\)`;
}
/** A link or an address between two of them is none. */
const formula = (found: RegExpExecArray | null) => found && !/:\/\/|\]\(\S*[./]/.test(found[0]) ? { type: "maths", raw: found[0], text: texOf((found[1] ?? found[2])!) } : undefined;
const DOLLAR = /\$/g, LETTER = /[A-Za-z\d]/, CHARTS = /\n\uE200visualize\uE202[^\n]*/g;
export const formulas: TokenizerExtension[] = [
  { name: "maths", level: "block", start(text) { return nextIn(this.lexer, text, BLOCKS) + 1; }, tokenizer(text) { return ends(this.lexer, text, 4_000) ? formula(BLOCK.exec(text)) : undefined; } },
  // the page that Codex made and names in a line of its own. Only a whole one: at each that is none the paragraph would be cut and put together again
  { name: "chart", level: "block", start(text) { return nextIn(this.lexer, text, CHARTS, ({ 0: line, index }) => chartOf(line) ? index : undefined) + 1; }, tokenizer: (text) => {
    const raw = /^[^\n]*\n*/.exec(text)![0], chart = chartOf(raw);
    return chart ? { type: "chart", raw, ...chart } : undefined;
  } },
  // a `$` right after a word begins none, nor does `$$` in a line, and whoever reads the next `$` no longer sees that: the words before end where that word begins
  { name: "text", level: "inline", start(text) {
    return nextIn(this.lexer, text, DOLLAR, ({ index, input }, from) => { let at = index; while (at > from && LETTER.test(input[at - 1]!)) at--; return at; });
  }, tokenizer: (text) => { const raw = /^(?:[A-Za-z\d]+\$|\$\$+)/.exec(text)?.[0]; return raw ? { type: "text", raw, text: raw } : undefined; } },
  // the words before `\(` end there by themselves
  { name: "maths", level: "inline", tokenizer(text) { return text.startsWith("$") || ends(this.lexer, text, 2_000) ? formula(INLINE.exec(text)) : undefined; } },
];
