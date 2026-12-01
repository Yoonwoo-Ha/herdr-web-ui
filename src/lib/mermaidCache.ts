/**
 * Diagrams Mermaid drew, by theme and source, so one the chat list mounts again (scrolled back to)
 * is drawn at once at its own height instead of as code for as long as a new render takes. Kept
 * apart from lib/mermaid.ts, which loads Mermaid itself. Capped by count and by size: the diagram
 * drawn or shown longest ago goes first.
 */
const MAX_DIAGRAMS = 64;
const MAX_BYTES = 4 * 1024 * 1024;

type Drawn = { svg: string; ids: RegExp | null; bytes: number };
const drawn = new Map<string, Drawn>();
let bytes = 0;
let copies = 0;

const keyOf = (source: string, dark: boolean): string => `${dark ? "dark" : "light"}\n${source}`;
// UTF-16, as the page holds the strings
const sizeOf = (key: string, svg: string): number => 2 * (key.length + svg.length);
const TAGS = /<style[^>]*>[\s\S]*?<\/style>|<[^>]*>/g;

/** Every id the markup's tags define, where its tags and styles name it: `#id`, `url(#id)`, `"id"`. */
function idNames(svg: string): RegExp | null {
  const ids = new Set<string>();
  for (const [tag] of svg.matchAll(TAGS)) for (const [, id] of tag.matchAll(/\sid="([^"]+)"/g)) ids.add(id!);
  if (ids.size === 0) return null;
  const names = [...ids].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`([#"(\\s])(${names})(?=[\\s"'),.:;{>\\[]|$)`, "g");
}

/**
 * Each copy gets ids of its own: its arrowheads and fills point at its definitions by id, and a
 * copy in a hidden pane earlier in the page would otherwise lend the shown one its hidden markers.
 * Only tags and styles are renamed, never the text of a label.
 */
export function drawnMermaid(source: string, dark: boolean): string | null {
  const key = keyOf(source, dark);
  const entry = drawn.get(key);
  if (entry === undefined) return null;
  drawn.delete(key);
  drawn.set(key, entry);
  const { ids } = entry;
  if (ids === null) return entry.svg;
  const copy = ++copies;
  return entry.svg.replace(TAGS, (markup) => markup.replace(ids, (_, before: string, id: string) => `${before}${id}-${copy}`));
}

export function keepMermaid(source: string, dark: boolean, svg: string): void {
  // a Gantt chart draws today's line and fits the page's width as it is drawn: it is drawn anew each time
  if (/^\s*gantt\b/m.test(source)) return;
  const key = keyOf(source, dark);
  const size = sizeOf(key, svg);
  if (size > MAX_BYTES) return;
  const before = drawn.get(key);
  if (before !== undefined) {
    drawn.delete(key);
    bytes -= before.bytes;
  }
  drawn.set(key, { svg, ids: idNames(svg), bytes: size });
  bytes += size;
  for (const [oldest, entry] of drawn) {
    if (drawn.size <= MAX_DIAGRAMS && bytes <= MAX_BYTES) break;
    drawn.delete(oldest);
    bytes -= entry.bytes;
  }
}
