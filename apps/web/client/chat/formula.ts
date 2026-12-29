import type { TokenizerAndRendererExtension } from "marked";
import { chartOf } from "./charts.ts";

/** Whether it makes words of its own for others: a line of them is enough for a million signs. */
export const isWild = (tex: string): boolean => /\\(?:[egx]?def|(?:re)?newcommand|providecommand|(?:future)?let)(?![A-Za-z])/.test(tex);

/** From the start of a line to the end of one, over several lines, none of them empty. A longer one is not set: each that has no end would be read to the end of the text. */
const BLOCK = /^ {0,3}(?:\$\$((?:(?!\$\$|\n[ \t]*\n)[^]){1,4000})\$\$|\\\[((?:(?!\\\]|\n[ \t]*\n)[^]){1,4000})\\\])[ \t]*(?:\n+|$)/;
/** In a line. Sums of money (`$5 and $10`), and names in a shell (`$HOME/$USER`), are none. */
const INLINE = /^(?:\\\(([^`\n]{1,2000}?)\\\)|(?!\$\d[\d.,]*\s+\p{L})\$([^\s$\\`]|[^\s$`][^\n$`]*[^\s$\\`])\$(?![A-Za-z\d_${#@*(`]))/u;

/** A link or an address between two of them is none. */
const formula = (found: RegExpExecArray | null) => found && !/:\/\/|\]\(\S*[./]/.test(found[0]) ? { type: "maths", raw: found[0], text: (found[1] ?? found[2])!.trim() } : undefined;
/** Where the word right before the first `$` begins. */
function wordBefore(text: string): number | undefined {
  const at = text.indexOf("$");
  let from = at;
  while (from > 0 && /[A-Za-z\d]/.test(text[from - 1]!)) from--;
  return from < at || text[at + 1] === "$" ? from : undefined;
}
/** Where a line that names a page begins. Only a whole one: at each that is none the paragraph would be cut and put together again, which takes seconds for a few hundred. */
const chartIn = (text: string): number | undefined => [...text.matchAll(/^\uE200visualize\uE202.*$/gm)].find(([line]) => chartOf(line))?.index;
export const formulas: TokenizerAndRendererExtension[] = [
  { name: "maths", level: "block", start: (text) => /^ {0,3}(?:\$\$|\\\[)/m.exec(text)?.index, tokenizer: (text) => formula(BLOCK.exec(text)) },
  // the page that Codex made and names in a line of its own
  { name: "chart", level: "block", start: chartIn, tokenizer: (text) => {
    const raw = /^.*(?:\n+|$)/.exec(text)![0], chart = chartOf(raw);
    return chart ? { type: "chart", raw, ...chart } : undefined;
  } },
  // a `$` right after a word begins none, nor does `$$` in a line, and whoever reads the next `$` no longer sees that
  { name: "text", level: "inline", start: wordBefore, tokenizer: (text) => { const raw = /^(?:[A-Za-z\d]+\$|\$\$+)/.exec(text)?.[0]; return raw ? { type: "text", raw, text: raw } : undefined; } },
  { name: "maths", level: "inline", start: (text) => /\\\(|\$/.exec(text)?.index, tokenizer: (text) => formula(INLINE.exec(text)) },
];
