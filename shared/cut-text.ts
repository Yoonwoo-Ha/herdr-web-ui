/** Made on first use, where the runtime has one: a browser this module is bundled for may not (Safari 14, Firefox before 125). */
let graphemes: Intl.Segmenter | undefined;

function characters(text: string): Iterable<string> {
  if (typeof Intl.Segmenter === "function") graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return graphemes ? Array.from(graphemes.segment(text), ({ segment }) => segment) : text;
}

/**
 * `text` in at most `max` UTF-16 units, cut between graphemes where the runtime has Intl.Segmenter (an emoji sequence
 * or a letter with its combining marks is kept whole or left out), else between code points (never half a surrogate pair).
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const character of characters(text)) {
    if (end + character.length > max) break;
    end += character.length;
  }
  return text.slice(0, end);
}
