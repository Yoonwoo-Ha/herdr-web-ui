/** Between these an answer says which of Codex's memories it used. That is for Codex itself, and its own screen leaves it out. */
const CITES = "<oai-mem-citation>", ENDS = "</oai-mem-citation>";
/** No text has these: one stands for the tag that is asked about, the other for what was taken out, so that all around it stands as it did. */
const ASKED = "\uFDD0", GONE = "\uFDD1";
/** What is told there of a memory, in a line of its own: `MEMORY.md:3-4|note=[how to test]`. A sign of code in that is none of the words around it. */
const NOTE = /^([^`|\n]*\|note=\[).*(?=\][ \t]*$)/gm;
/** So many letters are read for one answer at most, in about a fifth of a second. One with more tags than that allows is about them: the others stay. */
const MOST = 8 * 1024 * 1024;

/** Whether that tag stands in code, as Markdown has it. */
function isInCode(text: string): boolean {
  let found = false;
  const look = (code: string): string => { found ||= code.includes(ASKED); return ""; };
  Bun.markdown.render(text.replace(NOTE, "$1"), { code: look, codespan: look });
  return found;
}

/** An answer without what it says of the memories it used. In code the same words are somebody's, and stay with all that comes after them. */
export function withoutMemories(text: string): string {
  let left = text, read = 0;
  for (let at = left.indexOf(CITES); at >= 0 && read < MOST; at = left.indexOf(CITES, at)) {
    // code among words may end on a later line of theirs, but not behind an empty one
    const rest = left.slice(at + CITES.length), over = rest.search(/\n[ \t]*\r?\n/), end = left.indexOf(ENDS, at);
    const words = left.slice(0, at) + ASKED + (over < 0 ? rest : rest.slice(0, over));
    read += words.length;
    if (isInCode(words)) at += CITES.length;
    else left = left.slice(0, at) + GONE + (end < 0 ? "" : left.slice(end + ENDS.length));
  }
  return left.replaceAll(GONE, "");
}
