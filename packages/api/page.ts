import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** As today's Ovis: so many files may be named, so large is one at most, and so large all of them together. One that is named again and again is put in as often, and no page grows by more than `MOST_PUT` letters. */
const MOST_NAMED = 1_000, MOST_ONE = 8 * 1024 * 1024, MOST_ALL = 32 * 1024 * 1024, MOST_PUT = 48 * 1024 * 1024;

/** What takes a file, where it names it, and of which kinds: the page's scripts can read what is put into it, so nothing else is, whatever it is called there. */
const TAKES: readonly [element: string, attribute: "src" | "href" | "poster", kind: RegExp][] = [
  ["img", "src", /^image\//], ["video", "poster", /^image\//], ["video", "src", /^video\//], ["audio", "src", /^audio\//], ["source", "src", /^(?:video|audio)\//],
  ["script", "src", /^text\/javascript$/], ['link[rel~="stylesheet" i]', "href", /^text\/css$/],
];
/** One of these kinds is played by parts, as it comes. */
const isFilm = (kind: RegExp): boolean => kind.test("video/") || kind.test("audio/");
/** A film or sound as a page names it. `file`: which one on the disk that is, null for one in the page's folder that a person may not open, and for any elsewhere. */
export interface Film { readonly name: string; readonly file: string | null }
/** Where the films and sounds of a page play from that are too large to be put into it, for whoever has it drawn. */
export interface Films {
  /** The folder of all their addresses. */
  readonly at: string;
  /**
   * An address for each of those that the page at `page` names, null for one that it may not play: any without a `file` plays only from where the owner of this PC
   * lets every page play what is there. `tag` is another one once the file is. They answer once `keep` is called, which gives all of them one name.
   */
  of(page: string, named: readonly Film[]): Promise<{ films: readonly ({ address: string; tag: string } | null)[]; keep: () => string }>;
  /** Whether each of those that were given this name still answers whoever asks. */
  plays(name: string): boolean;
}
const isHidden = (path: string): boolean => path.split(sep).some((name) => name.startsWith("."));
/** Whether an address leads to another server, to the root of this one or into the page itself. */
const isElsewhere = (address: string): boolean => /^(?:[a-z][a-z\d+.-]*:|[/\\#?]|$)/i.test(address.trim());

/** Where an address in the page at `page` leads: in the page's folder or below, and nothing hidden there. null for any other. */
export function besideOf(page: string, address: string): string | null {
  if (isElsewhere(address)) return null;
  let path: string;
  try { path = decodeURIComponent(address.trim().replace(/[?#][^]*$/, "")); } catch { return null; }
  // on Windows it may lead to another PC, which is asked as soon as somebody looks whether it is there
  return isAbsolute(path) || /^[\\/]|^[a-z]:|\p{Cc}/iu.test(path) ? null : within(page, resolve(dirname(page), path));
}
/** `path`, if it is one that the page at `page` may have, by its name. */
export function within(page: string, path: string): string | null {
  const way = relative(dirname(page), path);
  return way === "" || way === ".." || isAbsolute(way) || isHidden(way) ? null : path;
}

/**
 * The page at `page`, whose text is `html`, with what it shows from its own folder put into it: the frame that draws it asks
 * nobody for anything but its films (packages/wire/page.ts). `read` gives a file that a person may open, and says of one with
 * more than so many bytes only which one that is; null for all that they may not. A film that is not put in plays from where
 * `films` has it; anything else stays as it is named, and is not there. A link that leads out of the page is for another window,
 * which it cannot open: in this one it would leave a fault of the browser in place of the page. `same` is another text once
 * somebody would see another page, and `keep` is called where this one is to be drawn: null where no film plays from elsewhere.
 */
export async function whole(html: string, page: string, read: (path: string, most: number) => Promise<Uint8Array | string | null>, films: Films | null = null): Promise<{ html: string; same: string; keep: (() => string) | null }> {
  const named = new Map<string, { path: string; type: string }>(), data = new Map<string, string>(), plays = new Set<string>();
  const typeOf = (path: string): string => Bun.file(path).type.split(";")[0]!, written = (address: string): string => address.replaceAll("&amp;", "&");
  const look = new HTMLRewriter();
  for (const [element, attribute, kind] of TAKES) look.on(`${element}[${attribute}]`, { element: (one) => {
    // "a&b.png" is written so there
    const address = one.getAttribute(attribute)!, path = named.size < MOST_NAMED && !named.has(address) ? besideOf(page, written(address)) : null;
    if (path !== null && kind.test(typeOf(path))) named.set(address, { path, type: typeOf(path) });
    if (isFilm(kind) && plays.size < MOST_NAMED && !isElsewhere(address)) plays.add(address);
  } });
  look.transform(html);
  let left = MOST_ALL;
  // one after the other: each may have what the ones before it have left
  for (const [address, { path, type }] of named) {
    const bytes = await read(path, Math.min(MOST_ONE, left));
    if (!bytes || typeof bytes === "string") continue;
    data.set(address, `data:${type};base64,${Buffer.from(bytes).toString("base64")}`);
    left -= bytes.length;
  }
  const rest = films ? [...plays].filter((address) => !data.has(address)) : [], asked: Film[] = [];
  for (const address of rest) {
    // whatever its name says: a link may lead to a film
    const path = besideOf(page, written(address)), file = path === null ? null : await read(path, 0);
    asked.push({ name: written(address), file: typeof file === "string" ? file : null });
  }
  const given = asked.length > 0 ? await films?.of(page, asked).catch(() => null) : null;
  const draw = (by: "address" | "tag"): string => {
    const at = new Map(given?.films.flatMap((film, n) => film ? [[rest[n]!, film[by]] as const] : []));
    let room = MOST_PUT;
    const put = new HTMLRewriter();
    for (const [element, attribute, kind] of TAKES) put.on(`${element}[${attribute}]`, { element: (one) => {
      const address = one.getAttribute(attribute)!, found = data.get(address);
      if (isFilm(kind) && at.has(address)) one.setAttribute(attribute, at.get(address)!);
      if (found === undefined || found.length > room || !kind.test(named.get(address)!.type)) return;
      room -= found.length;
      one.setAttribute(attribute, found);
      // a sharper one for this screen would be asked for in its place
      if (element === "img") one.removeAttribute("srcset");
    } });
    // the browser takes what one of these names, though it is not there, and not the picture after it
    put.on("picture source[srcset]", { element: (one) => { if (!/^\s*data:/i.test(one.getAttribute("srcset")!)) one.removeAttribute("srcset"); } });
    // Safari and Firefox go to such an address though no script runs, so somebody there would hear that the page was opened. A sign of a word may be written as "&#99;" too
    put.on("link[rel][href]", { element: (one) => { if (/preconnect|dns-prefetch|&/i.test(one.getAttribute("rel")!)) one.removeAttribute("href"); } });
    put.on("a[href], area[href]", { element: (one) => { if (!one.getAttribute("href")!.trim().startsWith("#")) one.setAttribute("target", "_blank"); } });
    return put.transform(html);
  };
  const drawn = draw("address"), keep = given?.films.some(Boolean) ? given.keep : null;
  return { html: drawn, same: keep ? draw("tag") : drawn, keep };
}
