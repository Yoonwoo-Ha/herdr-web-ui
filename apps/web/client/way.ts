import { TODAY } from "../../../packages/wire/first.ts";
import type { Entity } from "../../../packages/wire/v1.ts";
import { inTray } from "./desktop.ts";
import { inItsPlace, overSocket, withRoom } from "./over-socket.ts";

/**
 * A PC this device reaches by itself. `id` is what today's Ovis keeps of it on this device under; null for the one the page belongs to. `name` is what somebody called it on this device or for their account; empty: as it calls itself.
 * `cause`: why it is not reached just now, where that is known: the PC is not there, no relay was reached, newer windows of this device have its place there, or something else, which today's Ovis tells. `again` tries it at once, where one try after another waits longer.
 */
export interface Reached { readonly address: string; readonly id: string | null; readonly name: string; readonly server?: string; readonly cause?: "pc" | "relay" | "places" | "other" | undefined; readonly again?: (() => void) | undefined; /** How the update of its Ovis stands, where that is too old for these screens, and what begins it for somebody who presses: whether the PC took it on. */ readonly update?: "runs" | "failed" | undefined; readonly renew?: (() => Promise<boolean>) | undefined; /** What it sends goes through a relay just now, which is slower. */ readonly relayed?: true }

/** A PC that this page does not reach, and that the app or the browser opens in its place. `server`: its server id, where that is known. */
export interface Elsewhere { readonly id: string; readonly server?: string; readonly name: string; /** What tells it from one of the same name. */ readonly hint: string; readonly open: () => Promise<void> }

/** What came of an answer. `changed`: what it was given to waits no longer as it was shown, and nothing was done. `old_sign_in`, `other_sign_in`: whoever is signed in has to sign in anew, or on this device itself. */
export type Answered = "done" | "changed" | "expired" | "old_sign_in" | "other_sign_in" | "too_many" | "two_step" | "failed";
/**
 * A PC that waits to be added to the account, which was signed in with a code that anybody may have typed. `id` is the name under which this device keeps that it was put away.
 * `name` is only what it calls itself; the rest is what the account's service saw of it, where that is known. `until` then it can be added. An answer is for this one request alone.
 */
export interface Joining { readonly id: string; /** Whose account it waits for: the sign-in as `Way.signedInAs` names it. */ readonly as: string; readonly name: string; readonly os: string | null; readonly country: string | null; readonly city: string | null; readonly at: number; readonly until: number; readonly add: () => Promise<Answered>; readonly refuse: () => Promise<Answered> }

/** Why something of the account was not done. `new_way_in`: the way somebody signed in by was only just added to it. */
export type AccountRefusal = "signed_out" | "unreachable" | "old_sign_in" | "other_sign_in" | "new_way_in" | "too_many" | "came_back" | "renews" | "newer_device" | WayRefusal | "failed";
/** Of a way to sign in. `in_use`: another account has it. */
export type WayRefusal = "in_use" | "has_it" | "last_way" | "two_step" | "two_step_unknown" | "denied";
export type SignInEnd = "done" | "leaves" | "cancelled" | "denied" | "expired" | "unreachable" | "other" | "failed";
type Removes = { readonly remove?: () => Promise<AccountRefusal | null> };
/** One without `remove` cannot be removed from here. */
export interface AccountDevice extends Removes { readonly id: string; readonly name: string; readonly no: number; readonly os: string | null; readonly lastUse: string | null; readonly current: boolean }
export interface AccountPc extends Removes { readonly id: string; readonly name: string; readonly seen: number | null; /** It was signed in with a code, and nobody has added it. */ readonly waits: boolean }
/** Whoever is signed in: what is asked and done by it is so for this sign-in alone. */
export interface SignedIn {
  readonly provider: string; readonly account: string; /** This very sign-in, as `Way.signedInAs` names it. */ readonly as: string;
  /** null: the service does not tell. */
  readonly devices: () => Promise<readonly AccountDevice[] | null>; readonly pcs: () => Promise<readonly AccountPc[]>;
  readonly signOut: () => Promise<void>;
  /** By whom one signs in to the account, null where the service does not say. One without `remove` is the only one, or the one of this very sign-in. */
  readonly ways: () => Promise<SignInWaysNow | null>;
  /** What ends more than this sign-in, each only once somebody has said yes to it. `elsewhere`: not by a sign-in made with a code; `later`: not yet by a way of signing in that was only just added. */
  readonly ends: () => Promise<{ readonly signOutEverywhere: () => Promise<AccountRefusal | null>; readonly deleteAccount: () => Promise<AccountRefusal | null> } | "elsewhere" | "later">;
  /** Brings the PC of this page into the account. Where another device has to say yes, `taken` asks whether one has, for this very request. Not where no PC has served the page. */
  readonly addThisPc?: () => Promise<"done" | "relay_off" | "refused" | AccountRefusal | { readonly taken: () => Promise<"done" | "waits" | "expired" | "declined" | "stopped" | "refused"> }>;
}
export interface SignInWaysNow {
  readonly ways: readonly ({ readonly provider: string } & Removes)[];
  /** Those that can be added from here: `leaves` where the page goes to their own. null: from this page none is. */ readonly adds: readonly { readonly provider: string; readonly add: () => Promise<"done" | "leaves" | AccountRefusal | null> }[] | null;
  /** Until when nothing of this may be changed, as the way of this sign-in was only just added. */ readonly settles: number | null;
  /** The latest first. */ readonly changes: readonly { readonly kind: "add" | "remove" | "merge_in"; readonly provider: string; readonly how?: "email" | "not_me" | "fold" | undefined; readonly at: number; readonly device: number | null }[];
}
export interface Account {
  /** By whom one signs in here; `ovis` is a page of the service's own that asks. */ readonly ways: readonly string[];
  readonly who: () => Promise<SignedIn | null>;
  readonly follow: (changed: () => void) => () => void;
  /** `shows` is told of the page to open where that did not open by itself, and the code that is typed there. In the press itself: a browser opens no tab later. */
  readonly signIn: (way: string, signal: AbortSignal, shows: (step: { page: string; code: string | null }) => void) => Promise<SignInEnd>;
}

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
  /** A page with no persistent preferences carries the chosen language in its address across a reload. */
  reloadLanguage?: (language: string) => void;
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
  /** The address of the document in which an HTML file is drawn as a page (packages/wire/page.ts), by whoever hands out this client. */
  readonly drawsIn: string;
  /** Puts a file among the downloads of this device and tells what became of it: `again`, where another press hands it on, null where the device shows that itself. Without it a link to its `url` does. */
  download?: (url: string) => Promise<"saved" | "again" | "too_large" | "update" | "failed" | null>;
  /** Is told what the PCs show, whenever that is something else: alerts of them that stand on this device may be over. */
  shows?: (pcs: readonly { readonly address: string; readonly connection: string; readonly entities: ReadonlyMap<string, Entity> }[]) => void;
  /** Why the alerts somebody wants do not reach this device: it has no address for them, or the last one was refused. undefined: that is not known yet. Without it these screens look after them themselves. */
  troubled?: () => Promise<"unmade" | "refused" | null | undefined>;
  /**
   * Turns them on and off and tries them, where that is not this page's own to do: the PC did not hand it out. `can`: whether this device
   * gets any. `phone`: an app asks its phone whether it may, and no browser. `on` makes an address and tells the PC, `anew` in place of the
   * one there was; false where none came of it. `off` gives it up. `stay`: what is wished for is otherwise now. What the settings say is written before.
   */
  alerts?: {
    readonly can: boolean; readonly phone?: { now: () => NotificationPermission; ask: () => Promise<NotificationPermission> };
    on: () => Promise<boolean>; anew: () => Promise<boolean>; off: () => Promise<void>; stay: () => Promise<void>; test: () => Promise<Tried>;
  };
  /** Leads to the PCs that the app keeps, of which this page shows only its own and those it reaches: there somebody opens another one. */
  choosePc?: () => void;
  /** The PCs that only another page reaches, as this device has them now. */
  elsewhere?: () => Promise<readonly Elsewhere[]>;
  /** The address of the page with every PC of this browser, where no app has one. */
  allPcs?: () => Promise<string>;
  /** The page on which somebody connects another PC, where these screens have one of their own: then there are no earlier ones. */
  door?: string;
  /** The PCs that wait to be added to the account somebody is signed in to here. Without it nobody asks. */
  joins?: () => Promise<readonly Joining[]>;
  /** Who is signed in on this device, or null. */
  signedInAs?: () => Promise<string | null>;
  /** The account of whoever uses this device, or null where this page cannot sign in. Without it these screens have none. */
  accountPage?: () => Promise<Account | null>;
  /** The sign-in to an account that is over here though nobody signed out, or because the account `removed` this device: by the name under which this device keeps that its notice was put away. */
  ended?: () => Promise<{ readonly id: string; readonly removed: boolean } | null>;
  /** The account somebody is signed in to on this device, null for none, undefined while that is not known yet; a change comes as a `storage` event. Without it there are none here, as on the page of a PC. */
  account?: () => string | null | undefined;
  /** Shows a file in a tab of its own. Without it that is not offered. */
  openAlone?: (url: string) => void;
  /** The address of a pane in today's Ovis; without one, of today's list with that PC in it, and without a PC of today's Ovis as it was left. */
  today: (pc?: string, pane?: string, view?: string) => string;
  /** The address where a PC that this device does not reach is tried again and says why. Without it that is the page of the PCs and devices. */
  why?: (pc: string) => string;
  /** The address of the earlier settings, at one of their pages and a `section` of that; without a page, of today's Ovis itself for something that only it does. Closing them leads to the screen `back`, which is what stands after `home`. Without it these screens do not come before today's in the app. */
  settings?: (back: string, page?: string, section?: string) => string;
}

/** What became of an alert to try them: `missing`: the PC or this browser has no address for this device. `gone`: its push service has given that address up. */
export type Tried = "sent" | "missing" | "gone" | "watch" | "failed";

/** An app's own way, or what makes one of the browser's, on a page that a PC has served. */
export type Handed = Way | ((browsers: Way) => Way);
const handed = (globalThis as { readonly ovisWay?: Handed }).ovisWay, app = typeof handed === "function" ? undefined : handed;
/** Whoever hands out this page opens these screens before today's, which are opened for a moment for what only those have. */
export const FIRST_HERE = app?.settings !== undefined || app === undefined;

/**
 * Over HTTP/1.1, which is all there is without https, a browser opens six connections to one address for all its windows
 * together. The news of a PC keeps one for as long as its window is open, and with six windows nothing else went out of
 * any of them. WebSockets are counted apart. Over https the news stays on the one connection that carries everything.
 */
const areFew = (): boolean => globalThis.location?.protocol === "http:" || (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol === "http/1.1";

const browsers: Way = {
  home: "",
  served: true,
  page: null,
  fetch: async (url, init) => {
    if (!areFew()) return globalThis.fetch(url, init);
    if (!init?.signal || !url.startsWith("/v1/events?")) return withRoom(() => globalThis.fetch(url, init));
    // where the PC is off, what stands before it answers in its place
    const isThere = async (): Promise<void> => { const { status } = await globalThis.fetch("/api/health?scope=bridge", init); if (status >= 500) throw new Error(`No PC is there: ${status}`); };
    return await overSocket(() => browsers.openSocket(url), isThere, init.signal) ?? globalThis.fetch(url, { ...init, signal: inItsPlace(init.signal) });
  },
  openSocket: (url) => new WebSocket(location.origin.replace("http", "ws") + url),
  openAlone: (url) => { window.open(url, "_blank", "noopener"); },
  // with the workspace of the pane, today's Ovis has somewhere to go if the pane is closed; without it, it shows nothing
  today: (pc = "", pane, view = "") => pc === "" && pane === undefined ? `/?${TODAY}=1` : `/?${new URLSearchParams({ machine: decodeURIComponent(pc.slice("/pc/".length)) || "local", ...pane === undefined ? { sidebar: "shown" } : { ws: pane.split(":")[0]!, pane, view }, [TODAY]: "1" })}`,
  drawsIn: "/v1/page",
};

const way = typeof handed === "function" ? handed(browsers) : app ?? browsers;
export const { home: HOME, app: APP, served: SERVED, page: PAGE, pcs: reached, openSocket, address, choosePc, elsewhere, allPcs, door: DOOR, download, shows, openAlone, today, troubled, alerts, joins, signedInAs, ended, account, accountPage } = way;
/** Where these screens stood on the page of a PC before they came first. */
export const FORMER = "/next";
/** Whether `href`, as a link has it, leads to one of these screens and not to a file or to today's. */
export const leadsIn = (href: string): boolean => HOME ? href.startsWith(`${HOME}/`) : /^\/(?:pc\/[^/?#]+\/)*(?:(?:pane|file|settings|new)(?=[/?#]|$)|(?=#|$))(?!.*[?&]today=)/.test(href);
/** A visit to the earlier settings. Where these screens come first, closing them leads back to the one that is open now. */
export const settingsAt = (page = "menu", section?: string): string => {
  const at = { settings: page, ...section && { section } };
  return FIRST_HERE ? way.settings?.(backHere(), page, section) ?? `/?${new URLSearchParams({ ...at, [TODAY]: backHere() })}` : page === "menu" ? today() : `${today()}${today().includes("?") ? "&" : "?"}${new URLSearchParams(at)}`;
};
/** Where somebody signs in to their account, and looks after it. */
export const ACCOUNT = `${HOME}/settings/account`;
/** The PCs and the devices. In an app, which brings its own PCs, only today's settings have all of that. */
export const devicesAt = (): string => SERVED ? `${HOME}/settings/devices` : settingsAt("environments");
/** Where it is said why the PC at `address` lets this device in no more, or is not reached for a reason of its own. */
export const whyAt = (address: string): string => way.why?.(address) ?? devicesAt();
/** Today's Ovis for one thing that only it asks, by a card of its own, and not from then on: another window opens as before. */
export const visitAt = (): string => FIRST_HERE ? way.settings?.(backHere()) ?? `/?${new URLSearchParams({ [TODAY]: backHere() })}` : today();
const backHere = (): string => (screenAt(location.href).slice(HOME.length) || "/") + location.search;
export const { drawsIn } = way;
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
/** What is done is counted by how wide the window is (`Told` in packages/wire/v1.ts), and as today's client measures it. The small window of the desktop app goes with the large one. */
export const NARROW = "(max-width: 640px)";
export const width = (): "narrow" | "wide" => !inTray && matchMedia(NARROW).matches ? "narrow" : "wide";

export const reloadLanguage = way.reloadLanguage ?? (() => location.reload());

/** The address of the screen that `href` leads to, which begins with HOME; `location.href` has that of the one shown. */
export function screenAt(href: string): string {
  const { pathname, search, hash } = new URL(href, location.href);
  // what a link says of new work stands behind a `?` there too (new-link.ts)
  return HOME.includes("#") ? pathname + (HOME.includes("?") ? search : "") + (hash.replace(/\?.*$/, "") || "#/") : pathname;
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
