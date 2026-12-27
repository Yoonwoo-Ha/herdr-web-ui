import { FIRST, SCREENS, TODAY } from "../protocol/first.ts";
import type { Entity } from "../protocol/v1.ts";
import { inItsPlace, overSocket } from "./over-socket.ts";
import { remember } from "./remember.ts";

/**
 * A PC this device reaches by itself. `id` is what today's Ovis keeps of it on this device under; null for the one the page belongs to. `name` is what somebody called it on this device or for their account; empty: as it calls itself.
 * `cause`: why it is not reached just now, where that is known: the PC is not there, no relay was reached, newer windows of this device have its place there, or something else, which today's Ovis tells. `again` tries it at once, where one try after another waits longer.
 */
export interface Reached { readonly address: string; readonly id: string | null; readonly name: string; readonly server?: string; readonly cause?: "pc" | "relay" | "places" | "other" | undefined; readonly again?: (() => void) | undefined; /** What it sends goes through a relay just now, which is slower. */ readonly relayed?: true }

/**
 * The way from this client to its PCs, and the only one: whatever asks a PC for something goes through here. On a page
 * that a PC has served it is the browser's own. The phone apps and app.ovis.sh carry this client themselves and reach a
 * PC otherwise. They hand theirs in as `ovisWay` before it starts, or what makes it of the browser's, so a new way is one file there and no change here.
 *
 * A `url` begins at the root of a PC: `/v1/…` is of the one the page belongs to, `/pc/:id/v1/…` of another.
 */
export interface Way {
  /**
   * What the address of every screen of this client begins with, without the slash after it. With a `#` in it the screens
   * stand behind that, which a browser sends to nobody: where somebody else hands out the page, what a PC's panes and
   * files are called is not theirs to read. What is kept on the device is kept by the address of its PC, and not by this.
   */
  readonly home: string;
  /** The app this client stands in, as the counts name its screens (`ios-app`). A browser's page has none, and tells itself what it is. */
  readonly app?: string;
  /** A PC hands out this page: its worker brings the alerts, and a page that a program there serves is under the same name. */
  readonly served: boolean;
  /** The PC the page belongs to, by the name today's Ovis adds to what it keeps on this device for that page alone; null where each PC has an origin of its own. */
  readonly page: string | null;
  /** As the browser's own. The body is read while it still comes: that of `/v1/events` has no end. An answer 503 says that no PC was reached, and that none has heard of it. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  openSocket: (url: string) => WebSocket;
  /** Every PC this device reaches by itself, the one the page belongs to first: `list` is a new one whenever there is another or one less. Without it there is that one alone, at no address, and names the others. */
  pcs?: { list: () => readonly Reached[]; follow: (changed: () => void) => void };
  /** Where the browser finds a file of a PC, for a picture, a player or a frame, until `signal`. Without it, at its `url`. */
  address?: (url: string, signal: AbortSignal) => Promise<string>;
  /** The address of the document in which an HTML file is drawn as a page (next/protocol/page.ts), by whoever hands out this client. */
  readonly drawsIn: string;
  /** Puts a file among the downloads of this device and tells what became of it: `again`, where another press hands it on, null where the device shows that itself. Without it a link to its `url` does. */
  download?: (url: string) => Promise<"saved" | "again" | "too_large" | "update" | "failed" | null>;
  /** Is told what the PCs show, whenever that is something else: alerts of them that stand on this device may be over. */
  shows?: (pcs: readonly { readonly address: string; readonly connection: string; readonly entities: ReadonlyMap<string, Entity> }[]) => void;
  /** Why the alerts somebody wants do not reach this device: it has no address for them, or the last one was refused. undefined: that is not known yet. Without it these screens look after them themselves. */
  troubled?: () => Promise<"unmade" | "refused" | null | undefined>;
  /** Leads to the PCs that the app keeps, of which this page shows only its own and those it reaches: there somebody opens another one. */
  choosePc?: () => void;
  /** The PCs that wait to be added to the account somebody is signed in to here, or were with a code that anybody may have typed: each by the name under which this device keeps that its notice was put away. Without it nobody asks. */
  joins?: () => Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** The sign-in to an account that is over here though nobody signed out, or because the account `removed` this device: by the name under which this device keeps that its notice was put away. */
  ended?: () => Promise<{ readonly id: string; readonly removed: boolean } | null>;
  /** Shows a file in a tab of its own. Without it that is not offered. */
  openAlone?: (url: string) => void;
  /** The address of a pane in today's Ovis; without one, of today's list with that PC in it, and without a PC of today's Ovis as it was left. */
  today: (pc?: string, pane?: string, view?: string) => string;
  /** The address of the earlier settings, at one of their pages and a `section` of that; without a page, of today's Ovis itself for something that only it does. Closing them leads to the screen `back`, which is what stands after `home`. Without it these screens do not come before today's in the app. */
  settings?: (back: string, page?: string, section?: string) => string;
}

/** An app's own way, or what makes one of the browser's, on a page that a PC has served. */
export type Handed = Way | ((browsers: Way) => Way);
const handed = (globalThis as { readonly ovisWay?: Handed }).ovisWay, app = typeof handed === "function" ? undefined : handed;
/** The PC that has served this page, or the app, opens these screens before today's. Today's are then somebody's choice, or opened for a moment for what only those have, and an address of them has to say so. */
export const FIRST_HERE = app ? app.settings !== undefined : typeof document !== "undefined" && document.querySelector(`meta[name="${FIRST}"]`) !== null;
const stay = FIRST_HERE ? { [TODAY]: "1" } : {};

/**
 * Over HTTP/1.1, which is all there is without https, a browser opens six connections to one address for all its windows
 * together. The news of a PC keeps one for as long as its window is open, and with six windows nothing else went out of
 * any of them. WebSockets are counted apart. Over https the news stays on the one connection that carries everything.
 */
const areFew = (): boolean => location.protocol === "http:" || (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol === "http/1.1";

const browsers: Way = {
  home: "/next",
  served: true,
  page: null,
  fetch: async (url, init) => {
    if (!init?.signal || !url.startsWith("/v1/events?") || !areFew()) return globalThis.fetch(url, init);
    // where the PC is off, what stands before it answers in its place
    const isThere = async (): Promise<void> => { const { status } = await globalThis.fetch("/api/health?scope=bridge", init); if (status >= 500) throw new Error(`No PC is there: ${status}`); };
    return await overSocket(() => browsers.openSocket(url), isThere, init.signal) ?? globalThis.fetch(url, { ...init, signal: inItsPlace(init.signal) });
  },
  openSocket: (url) => new WebSocket(location.origin.replace("http", "ws") + url),
  openAlone: (url) => { window.open(url, "_blank", "noopener"); },
  // with the workspace of the pane, today's Ovis has somewhere to go if the pane is closed; without it, it shows nothing
  today: (pc = "", pane, view = "") => pc === "" && pane === undefined ? FIRST_HERE ? `/?${TODAY}=1` : "/" : `/?${new URLSearchParams({ machine: decodeURIComponent(pc.slice("/pc/".length)) || "local", ...pane === undefined ? { sidebar: "shown" } : { ws: pane.split(":")[0]!, pane, view }, ...stay })}`,
  drawsIn: "/v1/page",
};

const way = typeof handed === "function" ? handed(browsers) : app ?? browsers;
export const { home: HOME, app: APP, served: SERVED, page: PAGE, pcs: reached, openSocket, address, choosePc, download, shows, openAlone, today, troubled, joins, ended } = way;
/** A visit to the earlier settings. Where these screens come first, closing them leads back to the one that is open now. */
export const settingsAt = (page = "menu", section?: string): string => {
  const at = { settings: page, ...section && { section } };
  return FIRST_HERE ? way.settings?.(backHere(), page, section) ?? `/?${new URLSearchParams({ ...at, [TODAY]: backHere() })}` : page === "menu" ? today() : `${today()}${today().includes("?") ? "&" : "?"}${new URLSearchParams(at)}`;
};
/** The PCs and the devices. In an app, which brings its own PCs, only today's settings have all of that. */
export const devicesAt = (): string => SERVED ? `${HOME}/settings/devices` : settingsAt("environments");
/** Today's Ovis for one thing that only it asks, by a card of its own, and not from then on: another window opens as before. */
export const visitAt = (): string => FIRST_HERE ? way.settings?.(backHere()) ?? `/?${new URLSearchParams({ [TODAY]: backHere() })}` : today();
const backHere = (): string => (screenAt(location.href).slice(HOME.length) || "/") + location.search;
const ASKED = "ovis:next-unlock", WHILE_MS = 30_000;
/** To today's Ovis for something that only it does, which then leads back here. */
export const visit = (back = backHere()): void => location.replace(`/?${new URLSearchParams({ [TODAY]: back })}`);
/** Where it lets this device in. Not again at once: where something before the PC refuses these screens alone, it would lead back without end. */
export function unlock(back?: string): void {
  try {
    if (Date.now() - Number(sessionStorage.getItem(ASKED)) < WHILE_MS) return;
    sessionStorage.setItem(ASKED, String(Date.now()));
  } catch { /* then it is asked for each time */ }
  visit(back);
}
/** Whoever sits here ended what let this device in: on to where it is let in again, at once and each time. */
export const letOut = (): void => location.replace(visitAt());
export const { drawsIn } = way;
/** Somebody wants today's screens on this device from now on, and this one of them first. */
export const leaveFor = (href: string): void => { remember(SCREENS, "today"); location.assign(href); };
/** Every request of the client, whichever way it goes: what all of them say belongs here. */
export const fetch: Way["fetch"] = (url, init) => way.fetch(url, init?.method ? { ...init, headers: { "x-ovis-screen": width(), ...init.headers as Record<string, string> } } : init);
/** A page as whoever handed out this one, a PC or app.ovis.sh, has it now (page.ts). */
export const askPage = (path: string, signal: AbortSignal): Promise<Response> => globalThis.fetch(path, { signal });
/**
 * What stands in a style file of this client. Where an `import` failed once, Chrome before 156 never asks again; and while a style sheet is on its way Safari draws nothing of the page.
 * It is asked for as the page's own link for it does (vite.config.ts), or Safari fetches it twice.
 */
export async function styleIn(file: string): Promise<string> {
  const answer = await globalThis.fetch(file, { mode: "no-cors", credentials: "include", headers: { accept: "text/css" } });
  // an Ovis from before has a page for whatever it does not know
  if (!answer.ok || !answer.headers.get("content-type")?.includes("text/css")) throw new Error(`${file}: ${answer.status}`);
  return answer.text();
}
/** What is done is counted by how wide the window is (`Told` in next/protocol/v1.ts), and as today's client measures it. */
export const NARROW = "(max-width: 640px)";
export const width = (): "narrow" | "wide" => matchMedia(NARROW).matches ? "narrow" : "wide";

/** The address of the screen that `href` leads to, which begins with HOME; `location.href` has that of the one shown. */
export function screenAt(href: string): string {
  const { pathname, hash } = new URL(href, location.href);
  return HOME.includes("#") ? pathname + (hash || "#/") : pathname;
}

/** Where the PC stands that the page belongs to. */
export const ownAddress = (): string => reached?.list()[0]?.address ?? "";
/** Whether the PC at `address` is that one: it alone hears what is used here (count.tsx). */
export const isOwn = (address: string): boolean => address === ownAddress();
/** Whether this device reaches the PC at `address` by itself. */
export const isReached = (address: string): boolean => reached?.list().some((pc) => pc.address === address) ?? address === "";
/** Whether what the PC at `address` sends goes through a relay, its own or that of the PC it stands behind. */
export const isRelayed = (address: string): boolean => reached?.list().filter((pc) => address === pc.address || address.startsWith(`${pc.address}/pc/`)).sort((a, b) => b.address.length - a.address.length)[0]?.relayed ?? false;
/** Whether the PC at `address` stands behind one that is not asked for others here: the page of that one shows it, and what is kept of it is not forgotten here. */
export const isElsewhere = (address: string): boolean => reached?.list().some((pc) => pc.id !== null && address.startsWith(`${pc.address}/`)) ?? false;
/** The address of the PC that the path of a screen begins with. One that this device reaches by itself may have another behind it. */
export const pcIn = (path: string): string => /^(?:\/pc\/[^/]+)*/.exec(path)![0];
