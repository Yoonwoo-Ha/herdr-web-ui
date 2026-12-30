/** The least width of a tab, of the one in sight, of the button that lists the others, and the room between two. */
const LEAST = 120, FRONT = 160, REST = 44, GAP = 4;

/**
 * Which of `all` tabs stand in a row so `wide`, from the first to before the last; the one at `front` always does. The
 * row began at `before`, and moves no further than it has to: none goes from under the mouse when another one is chosen.
 */
export function inRow(all: number, front: number, wide: number, before = 0): readonly [from: number, to: number] {
  const fits = (room: number): number => Math.floor((room - (FRONT - LEAST) + GAP) / (LEAST + GAP));
  if (fits(wide) >= all) return [0, all];
  const some = Math.max(1, fits(wide - REST - GAP)), from = Math.max(0, Math.min(Math.max(Math.min(before, front), front - some + 1), all - some));
  return [from, from + some];
}

/** A letter as somebody sees it: a family is one sign, and is not to be torn apart. */
const letters = "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
/** A name in two parts, of which the second one is never cut: its ending with the three letters before that. A short one is whole. */
export function endOf(name: string): readonly [head: string, end: string] {
  // a Mac writes a Korean syllable in parts
  const whole = name.normalize("NFC"), all = letters ? Array.from(letters.segment(whole), ({ segment }) => segment) : Array.from(whole), dot = all.lastIndexOf("."), last = dot > 0 && all.length - dot <= 6 ? all.length - dot : 2;
  return all.length <= 12 ? [name, ""] : [all.slice(0, -(last + 3)).join(""), all.slice(-(last + 3)).join("")];
}
