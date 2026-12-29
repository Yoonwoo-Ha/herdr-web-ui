import { flushSync } from "react-dom";

/** All that is marked as found on this page (::highlight), where the browser can. */
const MARKED = typeof Highlight === "undefined" ? null : new Highlight();
if (MARKED) CSS.highlights.set("found", MARKED);

/** So many are marked in one row. And so much of the chat's height is taken by what stands above its beginning, by a line, and by what lies over the end. */
const MOST = 200, AROUND = 180;

/** What stands in a row beside what was said: who said it, and the line of what is folded, which has words that it hides a second time. */
const BESIDE = "[data-who], .foot, .sr-only, button, summary";

/** Of a path or an address that stands there short, its name is all that one sees. */
function seenOf(place: Range): Range {
  const whole = place.endContainer.parentElement!.closest(".whole"), name = whole?.nextElementSibling;
  if (name) place.setEnd(name, name.childNodes.length); else if (whole) place.setStartBefore(whole.previousElementSibling ?? whole);
  return place;
}

/** Where `words` stand in a row as it is on the page: also over what is bold or a link, and whatever blanks part them. */
function placesIn(row: HTMLElement, words: string): Range[] {
  const nodes: { node: Text; from: number }[] = [], said = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    !(node instanceof Element) || node.tagName === "BR" ? NodeFilter.FILTER_ACCEPT : node.matches(BESIDE) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
  let text = "", block: Element | null = null;
  while (said.nextNode()) {
    const node = said.currentNode;
    // a line that ends within its paragraph
    if (!(node instanceof Text)) { text += "\n"; continue; }
    const own = node.parentElement!.closest("p, li, td, th, h3, h4, h5, h6, div");
    // no sign of its own parts one paragraph from the next
    if (own !== block) text += "\n";
    block = own;
    nodes.push({ node, from: text.length });
    text += node.data;
  }
  const at = (index: number): { node: Text; from: number } => nodes.findLast(({ from }) => from <= index)!;
  const pattern = new RegExp(words.split(/\s+/).map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("\\s+"), "giu");
  return [...text.matchAll(pattern)].slice(0, MOST).map(({ index, 0: { length } }) => {
    const first = at(index), last = at(index + length - 1), place = document.createRange();
    place.setStart(first.node, index - first.from);
    place.setEnd(last.node, index + length - last.from);
    return seenOf(place);
  });
}

/** What hides the words until it is pressed: the line of a note, or what shows all of a long message. Its last line fades away. */
function foldOf(place: Range): HTMLElement | null {
  const words = place.startContainer.parentElement!, note = words.closest("details:not([open])"), message = words.closest(".me > .says"), more = message?.nextElementSibling;
  if (note) return note.querySelector("summary");
  const { bottom, height } = place.getBoundingClientRect();
  return more?.matches("button[aria-expanded=false]") && bottom + height > message!.getBoundingClientRect().bottom ? more as HTMLElement : null;
}

/** How far below the chat's upper edge a row stands for its words to be seen, once nothing hides them any more: nothing is said where its beginning leaves them room. */
export function below(row: HTMLElement, words: string): number | undefined {
  // of what was never on the screen the browser only guesses where it stands
  row.classList.add("drawn");
  let [first] = placesIn(row, words);
  // of long code only the beginning is on the page, also in what is folded itself
  for (const pressed = new Set<HTMLElement>(); ;) {
    const fold = first ? foldOf(first) : row.querySelector<HTMLElement>("figure > button[aria-expanded=false]");
    if (!fold || pressed.has(fold)) break;
    pressed.add(fold);
    flushSync(() => fold.click());
    [first] = placesIn(row, words);
  }
  if (!first) return undefined;
  const at = first.getBoundingClientRect().top - row.getBoundingClientRect().top, { clientHeight } = row.closest(".scroller")!;
  return at + AROUND < clientHeight ? undefined : clientHeight / 3 - at;
}

/** Marks the words in a row, also once it is drawn anew, until what it gives back is called. */
export function mark(row: HTMLElement, words: string): () => void {
  let places: Range[] = [];
  const clear = (): void => { for (const place of places) MARKED?.delete(place); };
  const draw = (): void => { clear(); places = placesIn(row, words); for (const place of places) MARKED?.add(place); };
  draw();
  // a long line of code or of a drawing goes on beside what is seen of it
  const first = places[0], wide = first?.startContainer.parentElement!.closest<HTMLElement>(".overflow-x-auto, .overflow-auto");
  if (first && wide) {
    const { left, right } = first.getBoundingClientRect(), box = wide.getBoundingClientRect();
    if (left < box.left || right > box.right) wide.scrollLeft += left - box.left - box.width / 3;
  }
  const changes = new MutationObserver(draw);
  changes.observe(row, { childList: true, characterData: true, subtree: true });
  return () => { changes.disconnect(); clear(); };
}
