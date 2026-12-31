/** `ovis://open?…`, by which something else on this PC shows a pane in Ovis. */
export const LINK_SCHEME = "ovis";

/** What such a link may name: the place of a pane, and nothing that opens a file, a dialog or the settings. */
const NAMES = ["machine", "ws", "pane", "view"] as const;
/** The ids of herdr and the name of a PC are short. */
const LONGEST = 256;
const isControl = (sign: string): boolean => sign < " " || sign === "\u007f";

/**
 * Where `ovis://open?machine=…&ws=…&pane=…&view=…` leads, as an address of the page, which reads those names itself; null where it
 * is no such link: of another scheme or host, with a user, a port or a path, with no pane, or with a value that is too long or has
 * a control character in it. A link never sends the window to an address of its own choosing.
 */
export function leadsTo(link: string): string | null {
  let url: URL;
  try { url = new URL(link); } catch { return null; }
  if (url.protocol !== `${LINK_SCHEME}:` || url.hostname.toLowerCase() !== "open" || url.username || url.password || url.port || !["", "/"].includes(url.pathname)) return null;
  const query = new URLSearchParams();
  for (const name of NAMES) {
    const named = url.searchParams.get(name)?.trim();
    if (!named) continue;
    if (named.length > LONGEST || Array.from(named).some(isControl)) return null;
    query.set(name, named);
  }
  return query.has("pane") ? `/?${query.toString()}` : null;
}

/** The link that a start of the app was handed: Windows and Linux open one by starting the app with it, as its last word. */
export const linkIn = (words: readonly string[]): string | null => {
  const link = words.findLast((word) => word.toLowerCase().startsWith(`${LINK_SCHEME}:`));
  return link === undefined ? null : leadsTo(link);
};

/** The page `at` a place of the Ovis at `url`; that alone where `at` leads out of it, as `//` does. */
export function placeIn(url: string, at: string | null): string {
  if (at === null) return url;
  const to = new URL(at, url);
  return to.origin === new URL(url).origin ? to.href : url;
}

/** What the app hands to the browser or the mail program of the system, and never a scheme that runs something else. */
export function goesOutside(url: string): boolean {
  try { return ["http:", "https:", "mailto:"].includes(new URL(url).protocol); } catch { return false; }
}
