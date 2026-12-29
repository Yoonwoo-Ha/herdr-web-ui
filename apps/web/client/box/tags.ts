const names = (all: string): ReadonlySet<string> => new Set(all.split(" "));
/** These are shown as they are, without what else they were given: no look, no name and nothing that runs. */
export const KEPT = names("b strong i em u s del ins mark small sub sup kbd samp var code q cite abbr dfn p blockquote ul li dl dt dd figure figcaption summary thead tbody tfoot tr caption");
/** Of these there is something to make, or only what is in them is shown. */
const KNOWN = names([...KEPT, "ol pre br hr a img video audio input h1 h2 h3 h4 h5 h6 details table td th div center section article header footer main nav aside span font big tt strike nobr picture source address time label form button"].join(" "));
/** Nobody has to close these. */
const OPEN = names("br hr img input source p li dt dd tr td th thead tbody tfoot");
/** A browser opens these again in each paragraph until they are closed. */
const LOOKS = names("b big code em font i nobr s small strike strong tt u");
/** These are gone with all that is in them, once they are closed. */
const LEFT_OUT = "script style template noscript iframe object svg math select textarea title";
const GONE = new RegExp(`<(?:(${LEFT_OUT.replaceAll(" ", "|")})\\b[^<>]*>|!--)`, "y"), OUT = names(LEFT_OUT);
/** Of such a one that is not closed Markdown gives all that follows. */
const TAKES_ALL = /^\s*<(?:(script|style|textarea|pre)\b|!--)/;
const TAG = /<(\/?)([a-z][a-z\d]*)(?:\s+[a-z:@_][\w:@.-]*(?:\s*=\s*(?:"[^"<]*"|'[^'<]*'|[^\s"'=<>`]+))?)*\s*\/?>/y;
/** More of them open at once are made to take the page down, and no README. */
const DEEPEST = 500, WRITTEN = "&lt;";

/**
 * The tags in these pieces of HTML that a page can be made of; null for a piece that is all to be shown as it was
 * written. So is all else in the others: names in angles that are no tags of HTML, and a tag that was never closed, as it
 * would take all that follows for its own.
 */
export function tagsOf(pieces: readonly (string | null)[]): (string[] | null)[] {
  const waits: { name: string; asWritten: () => void }[] = [];
  const all = pieces.map((piece) => {
    const low = piece?.replace(/[A-Z]/g, (sign) => sign.toLowerCase()) ?? "", [takes, raw] = TAKES_ALL.exec(low) ?? [];
    if (piece === null || (takes && !low.includes(raw ? `</${raw}` : "-->"))) return null;
    const made: string[] = [], lacks = new Set<string>();
    for (let at = 0; at < piece.length;) {
      const next = piece.indexOf("<", at);
      if (next !== at) { made.push(piece.slice(at, next < 0 ? undefined : next)); at = next < 0 ? piece.length : next; continue; }
      GONE.lastIndex = TAG.lastIndex = at;
      const gone = GONE.exec(low), close = gone && (gone[1] ? `</${gone[1]}` : "-->"), over = close && !lacks.has(close) ? low.indexOf(close, at) : -1;
      if (over >= 0) { at = gone![1] ? (low.indexOf(">", over) + 1 || piece.length) : over + 3; continue; }
      // it is not further on either
      if (close) lacks.add(close);
      const [tag, end, name = ""] = TAG.exec(low) ?? [], n = made.length;
      if (!tag || !(KNOWN.has(name) || OUT.has(name))) { made.push(WRITTEN); at += 1; continue; }
      const written = WRITTEN + piece.slice(at + 1, at += tag.length);
      // within a line Markdown gives each tag by itself, and the words between two of them as its own
      made.push(OUT.has(name) ? "" : LOOKS.has(name) ? `<${end}${name}>` : `<${written.slice(WRITTEN.length)}`);
      if (OPEN.has(name)) continue;
      if (!end) { if (waits.length < DEEPEST) waits.push({ name, asWritten: () => { made[n] = written; } }); else made[n] = written; continue; }
      const from = waits.findLastIndex((one) => one.name === name);
      // those that were opened in it and not closed by then are not closed at all
      if (from < 0) made[n] = written; else for (const { asWritten } of waits.splice(from).slice(1)) asWritten();
    }
    return made;
  });
  for (const { asWritten } of waits) asWritten();
  return all;
}
