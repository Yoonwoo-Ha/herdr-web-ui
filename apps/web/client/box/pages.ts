/** `localhost` as this PC's own servers are named, on whatever port. */
const LOOPBACK = /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\])$/i;
/** The PC takes no longer address (`BrowserInput` in packages/wire/v1.ts). */
const MOST_LONG = 2_048;
type App = Pick<Location, "protocol" | "hostname" | "origin">;

// every word of code in a chat is asked about, and what a browser throws takes long
const read = (text: string): URL | null => { try { return text.includes(":") ? new URL(text) : null; } catch { return null; } };

/** Whether `href` is a page that a program on the PC of the text serves, and so nothing to be opened on this device as it stands. */
export function isLocalPage(href: string): boolean {
  const url = read(href);
  return url !== null && /^https?:$/.test(url.protocol) && LOOPBACK.test(url.hostname);
}

/** What somebody types for such a page: `5173`, `localhost:5173/app`, or the whole address. */
export function pageTyped(text: string): string | null {
  const typed = text.trim(), whole = /^https?:\/\//i.test(typed) ? typed : /^:?\d{1,5}(?:[/?#]|$)/.test(typed) ? `http://localhost:${typed.replace(/^:/, "")}` : `http://${typed}`;
  return isLocalPage(whole) ? read(whole)!.href : null;
}

/** What somebody types for any web page: one of this PC, a whole address, or the name of a site, which has a point in it. */
export function siteTyped(text: string): string | null {
  const typed = text.trim(), href = pageTyped(typed) ?? siteOf(typed);
  // a letter of another script takes nine there
  return href && href.length <= MOST_LONG ? href : null;
}
/** What only a browser itself, or nobody, is to open. */
const NO_SEARCH = /^(?:[a-z][a-z\d+.-]*:\/\/|(?:javascript|data|blob|file|about|chrome|edge|brave|view-source|mailto):)/i;
/** A name with its password, as an address may have them before its site. */
const SECRET = /\S:[^\s@]+@\S/;
/**
 * Where what somebody types is looked for that is no address. In a Chrome of their own that is Google, as they mostly have it there;
 * Google asks the browser of a PC, which has no window, whether it is a robot.
 */
export function searchTyped(text: string, own: boolean): string | null {
  const typed = text.trim();
  if (!typed || NO_SEARCH.test(typed) || SECRET.test(typed)) return null;
  const { href } = new URL(`${own ? "https://www.google.com/search" : "https://duckduckgo.com/"}?${new URLSearchParams({ q: typed })}`);
  return href.length <= MOST_LONG ? href : null;
}
function siteOf(typed: string): string | null {
  const whole = /^https?:\/\//i.test(typed), url = read(whole ? typed : `https://${typed}`), name = url?.hostname ?? "";
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || !(whole || /[^.]\.[^.]/.test(name) || url.port || name.startsWith("["))) return null;
  // hardly any server at home, which goes by a number or a port, has a certificate
  if (!whole && (/^[\d.]+$|^\[/.test(name) || url.port)) url.protocol = "http:";
  return url.href;
}

/**
 * Where this device finds a page of the PC that gave it Ovis: under the name it reached the PC by, as `localhost` would
 * be the device itself. `framed` is false where the browser shows no such page inside this one: http in https.
 */
export function reached(href: string, app: App): { url: string; framed: boolean } | null {
  const url = read(href);
  if (!url || !isLocalPage(href)) return null;
  url.hostname = app.hostname;
  // Ovis in Ovis: its page there would be this one, with all its rights
  if (url.origin === app.origin) return null;
  return { url: url.href, framed: !(app.protocol === "https:" && url.protocol === "http:") };
}
