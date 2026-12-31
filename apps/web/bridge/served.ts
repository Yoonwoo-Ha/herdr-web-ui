import type { Handed, Way } from "../client/way.ts";
import type { Pc } from "../../../packages/wire/v1.ts";
import { appAlerts, desktopApp } from "./desktop.ts";
import type { PhonePcs } from "./pcs.ts";
import { ITSELF, looks, says, Shown, until } from "./shown.ts";
import { alertSwitch } from "./switch.ts";
import type { reach } from "./way.ts";

/**
 * On a page that a PC has served, before the new client starts. Beside that PC and those it passes on to there may be some
 * that this browser reaches by itself: by the account somebody is signed in to here, or by a pairing it keeps. Where there
 * is neither, nothing of what it takes to reach one is loaded.
 */
const shown = new Shown(null);
const warn = (error: unknown): void => { console.warn("Ovis: the PCs of this browser were not looked for", error); }, failed = (error: unknown): void => { console.warn("Ovis: the app did not do its part", error); };

// a sign-in comes back to a tab of its own (returned.ts), which does nothing else (apps/web/client/arrival.ts). Its code is taken out of the address first
const returns = location.pathname === "/callback";
if (returns) {
  const { search } = location;
  history.replaceState(null, "", location.pathname);
  import("./returned.ts").then(({ giveBack }) => { giveBack(search); }).catch((error: unknown) => { console.error("Ovis: the sign-in was not handed on", error); });
}

/** The page's PC and those it passes on to, their server ids by what it calls them; `known` once it has said it, now or on the last visit, or is silent. */
let passedOn: ReadonlyMap<string, string> = new Map(), said!: () => void;
const known = new Promise<void>((resolve) => { said = resolve; setTimeout(resolve, 5_000); });
const shows: Way["shows"] = (now) => {
  const own = now.find(({ address }) => address === "")?.entities.get("pc") as Pc | undefined;
  if (!own) return;
  const before = passedOn;
  // once it was started anew it knows an id only when that PC has answered it
  passedOn = new Map([{ ...own, id: "" }, ...own.others ?? []].flatMap(({ id, server = before.get(id) }) => server ? [[id, server]] : []));
  said();
  if ([...passedOn.values()].join() !== [...before.values()].join()) pcs?.then((all) => all.look()).catch(warn);
};

/** What reaches the PCs of this browser, there before one comes into the list. One of last time stands in it from the start: until this is there it is as one that is not connected. */
let far: ReturnType<typeof reach> | undefined, pcs: Promise<PhonePcs> | undefined;
/** Where it fails, whoever needs it next tries anew; Chrome does that only on a page that is loaded again. */
const bring = async (): Promise<NonNullable<typeof far>> => {
  const code = await import("./far.ts");
  pcs ??= known.then(() => new code.PhonePcs(shown, () => { /* the list says why it is not there */ }, undefined, () => new Set(passedOn.values())));
  return far ??= code.reach(pcs);
};

/**
 * In a phone app, and on an iPhone as an app from the home screen, a link saves no file, or leads out of the page with no way back.
 * Asked for here as `inNativeApp` does: all else of apps/web/bridge/lib/nativeApp.ts would come before the first picture with it.
 */
const inApp = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.() === true, onHome = (navigator as { standalone?: boolean }).standalone === true, linksSave = !inApp && !onHome;
if (onHome) import("./safari.ts").then(({ linksToSafari }) => { linksToSafari(); }).catch(failed);
const app = inApp ? import("./app.ts") : undefined;
/** The desktop app, and whether this is the small window of its tray: that is for the page's PC and those behind it, and takes no place at another one from the large window. */
const desktop = desktopApp(), inTray = desktop?.tray !== undefined;
app?.then(({ lookAfterAlerts, startsAnew, useAppsClipboard }) => { startsAnew(); useAppsClipboard(); lookAfterAlerts(); }).catch(failed);

/** The page with every PC of this browser: this PC may name another one than ours for it. One that says nothing keeps nobody here. */
async function allPcs(near: Way): Promise<string> {
  const late = AbortSignal.timeout(3_000);
  const { app: at } = await until(near.fetch("/api/relay", { signal: late }).then((answer) => answer.ok ? answer.json() : {}), late).catch(() => ({})) as { app?: unknown };
  return `${typeof at === "string" && /^https:\/\/[^/?#]+\/?$/.test(at) ? at.replace(/\/$/, "") : "https://app.ovis.sh"}/#pcs`;
}

const isItself = (url: string): boolean => ITSELF.test(url);
/** As one that is refused: whoever opened it tries again. */
function none(): WebSocket {
  const socket = { readyState: WebSocket.CLOSED, onclose: null as (() => void) | null, send: () => {}, close: () => {} };
  queueMicrotask(() => { socket.onclose?.(); });
  return socket as unknown as WebSocket;
}

async function seek(): Promise<void> {
  if (far || inTray || document.hidden) return;
  if (shown.list().length > 1 || await (await import("./reaches.ts")).reachesAny()) await bring();
}
if (!returns) {
  // one of last time is asked for at once, and brings it; to look for others comes after what somebody came to see
  setTimeout(() => {
    seek().catch(warn);
    import("./lib/account/leftovers.ts").then(({ tidyUp }) => tidyUp()).catch(failed);
  }, 1_000);
  // somebody signs in on today's page, and comes back
  document.addEventListener("visibilitychange", () => { seek().catch(warn); });
}

// a way that somebody handed in before goes first
(globalThis as { ovisWay?: Handed }).ovisWay ??= (near) => ({
  ...near,
  ...!inTray && { pcs: shown },
  ...desktop && appAlerts(desktop),
  ...app ? { shows: (now) => { shows(now); app.then(({ appHears }) => { appHears(now); }).catch(failed); }, troubled: async () => (await app).troubledHere(), alerts: alertSwitch(true, async () => (await app).pcHere(), async () => (await app).stayAnew()), choosePc: () => { app.then(({ chooseAnotherPc }) => chooseAnotherPc()).catch(failed); }, elsewhere: async () => (await import("./elsewhere.ts")).savedInApp(true) } : { shows, allPcs: () => allPcs(near) },
  fetch: async (url, init = {}) => {
    if (!isItself(url)) return await near.fetch(url, init);
    if (!far && !looks(init)) return says(503, "machine_offline");
    return await (far ?? await until(bring(), init.signal)).fetch(url, init);
  },
  openSocket: (url) => isItself(url) ? far?.openSocket(url) ?? none() : near.openSocket(url),
  openAlone: (url) => { (isItself(url) ? far : near)?.openAlone?.(url); },
  address: async (url, signal) => isItself(url) ? await (await until(bring(), signal)).address(url, signal) : url,
  download: async (url) => {
    // way.ts asks for the same part. It is named here because the page's worker keeps what this file names (apps/web/client/sw.js)
    if (isItself(url)) return await Promise.all([bring(), import("./files.ts")]).then(([there]) => there.download(url), () => "failed");
    if (!linksSave) return await import("./files.ts").then(({ download }) => download({ candidate: { server_id: "" }, fetch: near.fetch, address: async (url) => url }, url)).catch((error: unknown) => { failed(error); return "failed"; });
    Object.assign(document.createElement("a"), { href: url, download: "" }).click();
    return null;
  },
  // where nobody is signed in and no pairing is kept, nothing is loaded to ask
  joins: async () => await (await import("./reaches.ts")).reachesAny() ? await (await import("./joins.ts")).joins() : [],
  signedInAs: async () => await (await import("./joins.ts")).signedInAs(),
  ended: async () => { const { ended, hearOthers } = await import("./reaches.ts"); hearOthers(); return ended(); },
  accountPage: async () => await (await import("./account.ts")).account(async (act) => { await (await pcs)?.each(act); }),
  // today's Ovis keeps such a PC under a name of its own (shown.ts)
  today: (pc = "", ...pane) => near.today(isItself(`${pc}/`) ? pc.replace("/pc/", "/pc/shell-pc-") : pc, ...pane),
});
