import { Commands } from "../../../../packages/wire/v1.ts";
import { PATIENCE_MS, within } from "../outbox.ts";
import { fetch } from "../way.ts";

/** Commands and skills as they are written, and whether each counts anywhere in a message, or only where it begins one. */
type Names = ReadonlyMap<string, boolean>;

/** Before one stands no word, path or address that it would be a part of, and behind it nothing that makes another name of it. */
const WITHIN = /[\w/.:~$@#\\-]/, GOES_ON = /^(?:[\w:/-]|\.\w)/;
/** Where `text` has one of them, from where to where. `begins`: it is the beginning of a message. */
export function calledIn(text: string, names: Names, begins = true): { from: number; to: number }[] {
  const all: { from: number; to: number }[] = [], most = Math.max(0, ...[...names.keys()].map(({ length }) => length));
  let last = 0;
  for (const { index: from } of text.matchAll(/[/$]/g)) {
    if (from < last || (from > 0 && WITHIN.test(text[from - 1]!))) continue;
    const isFirst = begins && text.slice(0, from).trim() === "";
    // `/review-pr` is not `/review`
    for (let to = Math.min(text.length, from + most); to > from; to--) {
      const anywhere = names.get(text.slice(from, to));
      if (anywhere === undefined || !(anywhere || isFirst) || GOES_ON.test(text.slice(to, to + 2))) continue;
      all.push({ from, to });
      last = to;
      break;
    }
  }
  return all;
}

/** What is marked on this page (::highlight), where the browser can; under what somebody looked for. */
const MARKED = typeof Highlight === "undefined" ? null : new Highlight();
if (MARKED) {
  MARKED.priority = -1;
  CSS.highlights.set("called", MARKED);
}
/** In what a person wrote as words: code, and what can be pressed, looks like something else already. */
function placesIn(box: HTMLElement, names: Names): Range[] {
  const all: Range[] = [], said = document.createTreeWalker(box, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
    !(node instanceof Element) ? NodeFilter.FILTER_ACCEPT : node.matches("pre, code, a, button") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP);
  while (said.nextNode()) {
    const node = said.currentNode as Text, before = document.createRange();
    before.setStart(box, 0);
    before.setEnd(node, 0);
    for (const { from, to } of calledIn(node.data, names, before.toString().trim() === "")) {
      const place = document.createRange();
      place.setStart(node, from);
      place.setEnd(node, to);
      all.push(place);
    }
  }
  return all;
}

/** By where a PC tells them, the names that it told last, and who draws by them. They hold until it has told them anew, so that a chat which is opened again has them at once. */
const told = new Map<string, { names: Names; asked: number; draws: Set<() => void> }>();
/** So long nobody asks again. */
const HOLDS_MS = 60_000;
function namesAt(at: string): { names: Names; draws: Set<() => void> } {
  const now = told.get(at) ?? { names: new Map(), asked: 0, draws: new Set() };
  told.set(at, now);
  if (Date.now() - now.asked < HOLDS_MS) return now;
  now.asked = Date.now();
  fetch(at, { signal: within(PATIENCE_MS) }).then(async (answer) => {
    // an agent without a list has none
    if (!answer.ok) return;
    now.names = new Map(Commands.parse(await answer.json()).commands.map(({ name, sign, inside }) => [(sign ?? "/") + name, inside === true]));
    for (const draw of now.draws) draw();
  }).catch(() => { now.asked = 0; });
  return now;
}

/** Marks what stands in `box` of the names that are told `at` that address, also once it is drawn anew or the names are others, until what it gives back is called. */
export function mark(box: HTMLElement, at: string): () => void {
  const known = namesAt(at);
  let places: Range[] = [];
  const clear = (): void => { for (const place of places) MARKED?.delete(place); };
  const draw = (): void => { clear(); places = placesIn(box, known.names); for (const place of places) MARKED?.add(place); };
  known.draws.add(draw);
  draw();
  const changes = new MutationObserver(draw);
  changes.observe(box, { childList: true, characterData: true, subtree: true });
  return () => { known.draws.delete(draw); changes.disconnect(); clear(); };
}
