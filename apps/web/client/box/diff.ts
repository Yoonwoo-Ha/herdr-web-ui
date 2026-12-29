import type { Hunk } from "../../../../packages/wire/patch.ts";

type Row = Hunk["lines"][number];
const ESCAPES: Readonly<Record<string, string>> = { "\x07": "a", "\b": "b", "\t": "t", "\n": "n", "\v": "v", "\f": "f", "\r": "r", '"': '"', "\\": "\\" };
/** A name as Git writes it in a patch: in quotes where a sign in it would end the line or the name. */
const quoted = (name: string): string => /[\p{Cc}"\\]/u.test(name) ? `"${name.replace(/[\p{Cc}"\\]/gu, (sign) => sign > "\x7f" ? sign : `\\${ESCAPES[sign] ?? sign.charCodeAt(0).toString(8).padStart(3, "0")}`)}"` : name;
/** What Git would write of a file that is all new, and which it was never told of. */
export function patchOfNew(path: string, text: string): string {
  const head = `diff --git ${quoted(`a/${path}`)} ${quoted(`b/${path}`)}\nnew file mode 100644\n`;
  if (!text) return head;
  const ended = text.endsWith("\n"), lines = (ended ? text.slice(0, -1) : text).split("\n");
  return `${head}--- /dev/null\n+++ ${quoted(`b/${path}`)}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}\n`).join("")}${ended ? "" : "\\ No newline at end of file\n"}`;
}

/** The same with no more than one line around each change: where more stands between two, they are two parts. */
export const folded = (hunks: readonly Hunk[]): Hunk[] => hunks.flatMap(({ from, was, lines }) => {
  const parts: Hunk[] = [];
  let part: Hunk | null = null, now = from, old = was;
  lines.forEach((line, at) => {
    if (!line.sign && !lines[at - 1]?.sign && !lines[at + 1]?.sign) part = null;
    else {
      if (!part) parts.push(part = { from: now, was: old, after: now, lines: [] });
      part.lines.push(line);
    }
    if (line.sign !== "-") now++;
    if (line.sign !== "+") old++;
    if (part) part.after = now;
  });
  return parts;
});

/** Where the words stand: in which part, which line of it, and from which sign of it to which. */
export interface Find { hunk: number; line: number; from: number; to: number }
export function findsOf(hunks: readonly Hunk[], words: string): Find[] {
  const finds: Find[] = [];
  if (words) hunks.forEach(({ lines }, hunk) => lines.forEach(({ text }, line) => {
    for (let from = text.indexOf(words); from >= 0; from = text.indexOf(words, from + words.length)) finds.push({ hunk, line, from, to: from + words.length });
  }));
  return finds;
}

/** The lines as they stand beside each other, by their places: what went at the left, and at the right what came for it. */
export function besides(lines: readonly Row[]): (readonly [was: number | null, now: number | null])[] {
  const rows: (readonly [number | null, number | null])[] = [];
  for (let at = 0; at < lines.length;) {
    if (!lines[at]!.sign) { rows.push([at, at]); at++; continue; }
    const gone: number[] = [], came: number[] = [];
    for (; lines[at]?.sign === "-"; at++) gone.push(at);
    for (; lines[at]?.sign === "+"; at++) came.push(at);
    for (let i = 0; i < Math.max(gone.length, came.length); i++) rows.push([gone[i] ?? null, came[i] ?? null]);
  }
  return rows;
}
