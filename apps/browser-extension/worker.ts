/**
 * This extension, for as long as Chrome has it awake: every Ovis that this Chrome is connected to, with what each has open here. Chrome
 * ends it after 30 s in which it hears of nothing, and wakes it for whatever it listens to.
 */
import "./jitless.ts";
import { aside, inTime } from "../../packages/browser/cdp.ts";
import { forgetsKey, has, keeps, keyFor, left, ovises } from "./keep.ts";
import { whereIs } from "./near.ts";
import { type Known, Ovis } from "./ovis.ts";
import type { Failed, FromWindow, FromWorker } from "./said.ts";
import { clears, type Standing, theirTabs } from "./tabs.ts";
import { Visit } from "./visit.ts";

/** An Ovis that is not reached is tried again as often, also where Chrome has ended this meanwhile. */
const WAKES = "goes", WAKES_MINUTES = 1;
/** What an earlier one of these has left, and does not close, keeps this one so long from what else it is there for. */
const CLOSES_MS = 5_000;

/** by the key of each, and what stands open here for them, by the visit that it is of: one may be closing still as the next one opens */
const all = new Map<string, Ovis>(), visits = new Map<object, { /** none any more, where an earlier one of these has left it */ readonly of?: Ovis; readonly tabs: readonly Standing[] }>();
/** the windows behind the button that are open */
const windows = new Set<chrome.runtime.Port>();
/** Those that are being connected: where one of before is over with that, what is kept of it stays. `left`: their person has disconnected it meanwhile. */
const coming = new Map<string, { left: boolean }>();
let updates = false, telling = false;
/** What Chrome was told last by each of these names: it is told again only of what is another by now. */
const told = new Map<string, string>();
function only(name: string, value: unknown, does: () => Promise<unknown>): void {
  const now = JSON.stringify(value);
  if (told.get(name) === now) return;
  told.set(name, now);
  aside(() => does().catch((error: unknown) => {
    // it is told again with whatever is next
    if (told.get(name) === now) told.delete(name);
    throw error;
  }));
}

/**
 * Chrome gives an extension without a document the least of the processor. Where the computer is busy, this would answer an agent seconds later, or not in
 * time. An empty document, which nobody sees, has Chrome treat it as any page, for as long as an Ovis is connected.
 */
const weighs = (is: boolean): Promise<void> => (is
  ? chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["WORKERS"], justification: "Keeps the extension's worker answering the person's own Ovis while the computer is busy." })
  : chrome.offscreen.closeDocument())
  // an earlier one of these has left it there, or there is none
  .catch((error: unknown) => { if (!/offscreen document/i.test(error instanceof Error ? error.message : "")) throw error; });

/** The one that keeps the window is none of them. */
const pagesOf = (ovis: Ovis): number => [...visits.values()].flatMap(({ of, tabs }) => of === ovis ? tabs.filter(({ keeps }) => !keeps) : []).length;
const shown = (): FromWorker => ({ ovises: [...all.values()].map((ovis) => ({ at: ovis.known.at, key: ovis.known.key, name: ovis.known.name, as: ovis.known.as, is: ovis.is, ...ovis.why && { why: ovis.why }, ...ovis.isFar && { isFar: true as const }, pages: pagesOf(ovis) })) });

/** Something is another, that is kept or shown. Much of it changes at once. */
function tells(): void {
  if (telling) return;
  telling = true;
  queueMicrotask(() => {
    telling = false;
    const pages = [...all.values()].reduce((sum, ovis) => sum + pagesOf(ovis), 0), known = [...all.values()].map((ovis) => ovis.known), tabs = [...visits.values()].flatMap((one) => one.tabs);
    only("known", known, () => keeps(known));
    only("tabs", tabs, () => has(tabs));
    only("pages", pages, () => chrome.action.setBadgeText({ text: pages > 0 ? String(pages) : "" }));
    only("wakes", known.length > 0, () => known.length > 0 ? chrome.alarms.create(WAKES, { periodInMinutes: WAKES_MINUTES }) : chrome.alarms.clear(WAKES));
    only("weighs", known.length > 0, () => weighs(known.length > 0));
    for (const window of windows) window.postMessage(shown());
    // a newer one of this would close the pages of an agent that is at work
    if (!updates || visits.size > 0) return;
    updates = false;
    chrome.runtime.reload();
  });
}

function made(known: Known): Ovis {
  const ovis: Ovis = new Ovis(known, {
    dials: (address) => new WebSocket(address), keys: () => keyFor(known.key),
    about: async () => ({ chrome: /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? "", version: chrome.runtime.getManifest().version, mac: (await chrome.runtime.getPlatformInfo()).os === "mac" }),
    visits: (options) => {
      const its = {};
      // from its first moment on, though it has no window yet
      visits.set(its, { of: ovis, tabs: [] });
      return new Visit({
        ...options, homes: [new URL(known.at).hostname],
        has: (tabs) => {
          if (tabs.length > 0) visits.set(its, { of: ovis, tabs }); else visits.delete(its);
          tells();
        },
      });
    },
    lists: () => theirTabs(new Set([...visits.values()].flatMap(({ tabs }) => tabs.map(({ id }) => id)))),
    changed: tells,
    over: () => {
      if (all.get(known.key) !== ovis) return;
      all.delete(known.key);
      if (!coming.has(known.key)) aside(() => forgetsKey(known.key));
      tells();
    },
  });
  return ovis;
}

/** The person connects the Ovis that was offered at that address. A site of the internet cannot have itself connected. */
async function connects({ offer: { key, secret, name }, at, as }: FromWindow & { do: "connect" }): Promise<Failed | null> {
  const where = await whereIs(at);
  if (where !== "near") return where;
  if (coming.has(key)) return "late";
  const its = { left: false };
  coming.set(key, its);
  try {
    const ovis = made({ at, key, name, as }), said = await ovis.begins(secret);
    if (said !== "welcome") return said;
    if (its.left) {
      // it has let this one in, and is to hear of it as well
      await ovis.leaves();
      return "late";
    }
    const before = all.get(key);
    all.set(key, ovis);
    before?.ends();
    tells();
    return null;
  } finally {
    coming.delete(key);
    if (!all.has(key)) aside(() => forgetsKey(key));
  }
}

/** What is known from before: whatever was open for it is over, and each is gone to. */
async function begins(): Promise<void> {
  aside(() => chrome.action.setBadgeBackgroundColor({ color: "#8c5000" }));
  // all of it is read before anything is written: what is told from here on is what is known
  const its = {}, [tabs, before] = await Promise.all([left(), ovises()]);
  for (const known of before) all.set(known.key, made(known));
  if (tabs.length > 0) visits.set(its, { tabs });
  await inTime(clears(tabs).then(() => {
    visits.delete(its);
    tells();
  }), CLOSES_MS).catch(() => undefined);
  for (const ovis of all.values()) ovis.goes();
  tells();
}
let beginning: Promise<void> | undefined;
/** Over once that is done. Where Chrome could not read or write just then, the next one that waits for it has it tried again. */
const begun = (): Promise<void> => beginning ??= begins().catch((error: unknown) => {
  beginning = undefined;
  throw error;
});
const each = (does: (ovis: Ovis) => void): void => {
  aside(async () => {
    await begun();
    for (const ovis of all.values()) does(ovis);
    // and what could not be written down may be by now
    tells();
  });
};
const goes = (): void => { each((ovis) => { ovis.goes(); }); };
goes();

// with each of these Chrome wakes this, and has it go on
chrome.runtime.onStartup.addListener(goes);
chrome.runtime.onInstalled.addListener(goes);
chrome.alarms.onAlarm.addListener(goes);
// it is in a network again, which may be another one
addEventListener("online", () => { each((ovis) => { ovis.moves(); }); });
chrome.runtime.onUpdateAvailable.addListener(() => {
  updates = true;
  aside(async () => { await begun(); tells(); });
});
chrome.runtime.onConnect.addListener((window) => {
  windows.add(window);
  window.onDisconnect.addListener(() => { windows.delete(window); });
  /** Where this one cannot begin it lets go of that window, which comes again a moment later, and hears so of what it has asked. */
  const does = (what: () => unknown): void => {
    aside(async () => {
      await begun().catch((error: unknown) => {
        windows.delete(window);
        window.disconnect();
        throw error;
      });
      await what();
    });
  };
  window.onMessage.addListener((said) => {
    const wanted = said as FromWindow;
    does(async () => {
      if (wanted.do !== "connect") {
        const ovis = all.get(wanted.key), its = coming.get(wanted.key);
        if (wanted.do === "stop") return ovis?.stops();
        if (its) its.left = true;
        return ovis?.leaves();
      }
      const connected = await connects(wanted).catch((error: unknown): Failed => {
        console.error(error);
        return "silent";
      });
      if (windows.has(window)) window.postMessage({ connected } satisfies FromWorker);
    });
  });
  does(() => { if (windows.has(window)) window.postMessage(shown()); });
  goes();
});
