/**
 * The way from these screens to the new ones (next/client), on a page that a PC serves. That PC says in its
 * page whether it opens the new ones first (next/protocol/first.ts); where it does not, nothing here does anything.
 * In the hosted shell and the phone apps nextShell.ts leads there, for each PC that has them; the way back, and that of
 * whoever came for something only today's have, are the same.
 */
import { goTo, inBuild, NEW_PAGE, newHere, nextAddress, nextHome } from "../../../../next/bridge/lib/nextShell.ts";

/** As the new screens name them (next/protocol/first.ts). */
export const NAMES = { FIRST: "ovis-new-first", VISIT: "ovis:next-stay", TODAY: "today" } as const;
const { FIRST, VISIT, TODAY } = NAMES;

const served = (): boolean => document.querySelector(`meta[name="${FIRST}"]`) !== null;
export const newFirst = (): boolean => served() || newHere() !== null;
/** The new screen of the pane that this page shows, or their list. On the page of a PC they read such an address themselves (next/client/earlier-link.ts). */
function there(): string {
  const id = newHere();
  if (id === null) {
    // what only this page has would lead back to it
    const here = new URLSearchParams(location.search), pane = new URLSearchParams(["machine", "ws", "pane", "view"].flatMap((name) => here.has(name) ? [[name, here.get(name)!]] : [])).toString();
    return `/${pane && `?${pane}`}`;
  }
  return nextAddress(location.href, () => true) ?? `${nextHome(id)}/`;
}
const kept = (storage: () => Storage, key: string): string | null => { try { return storage().getItem(key); } catch { return null; } };
const keep = (storage: () => Storage, key: string, value: string | null): void => {
  try { if (value === null) storage().removeItem(key); else storage().setItem(key, value); } catch { /* until the page is closed */ }
};
const tab = (): Storage => sessionStorage;
/** What this page was opened for from the new screens: the one of them to go back to, or that it is to stay here. A browser that keeps nothing has it on the page, which each load is told anew. */
const visit = (): string | null => kept(tab, VISIT) ?? document.documentElement.dataset["visit"] ?? null;
function setVisit(to: string | null): void {
  keep(tab, VISIT, to);
  if (to === null) delete document.documentElement.dataset["visit"]; else document.documentElement.dataset["visit"] = to;
}

/** Keeps what this page was opened for, and takes it off the address: whoever loads the page again has the new screens. */
export function begin(): void {
  // the shell has its own (openNext)
  if (inBuild()) return;
  const want = new URLSearchParams(location.search), wanted = want.get(TODAY);
  if (wanted === null) return;
  setVisit(wanted || "1");
  want.delete(TODAY);
  const rest = want.toString();
  history.replaceState(history.state, "", `${location.pathname}${rest && `?${rest}`}${location.hash}`);
}

/** The new screen that somebody came from for something, and goes back to when that is done. In the shell its page may be that of another PC. */
function cameFrom(): string | null {
  if (served()) {
    const to = visit();
    if (!to?.startsWith("/")) return null;
    // anybody may have made the address that this comes from, and a browser reads more than `//` as another site: what it makes of it counts
    try { const { origin, pathname, search, hash } = new URL(to, location.href); return origin === location.origin && !pathname.startsWith("//") ? pathname + search + hash : null; } catch { return null; }
  }
  const to = inBuild() ? visit() : null;
  return to !== null && NEW_PAGE.test(to) ? to : null;
}
export const visiting = (): boolean => cameFrom() !== null;
/** Somebody who came for something goes on here with something else. */
export function stayHere(): void { if (visiting()) setVisit("1"); }
/** A pane on the new screens, as the visit is kept. */
function visitTo(want: Record<string, string>): string | null {
  const search = `?${new URLSearchParams(want).toString()}`;
  return served() ? `/${search}` : nextAddress(location.origin + location.pathname + search, () => true);
}
/** What they came for goes on in this pane, as a sign-in does: its terminal is where they go back to. False where nobody came from there. */
export function leadTo(machine: string, pane: string): boolean {
  if (!visiting()) return false;
  const to = visitTo({ machine, pane, view: "terminal" });
  if (to) setVisit(to);
  return Boolean(to);
}
/** The guide of the first run was opened from what this page was opened for: its end is the end of that. */
let guides = false;
export function toGuide(): void { guides = visiting(); }

/** What this page was opened for is done: back to the new screens, to the one it was opened from. */
export function endVisit(leave = (to: string): void => { goTo(to, true); }): void {
  const from = cameFrom();
  if (from === null && !newFirst()) return;
  const to = from ?? there();
  setVisit(null);
  // nobody changed over by a press, which is what is counted (next/bridge/lib/otherClient.ts)
  keep(tab, "ovis:client", null);
  leave(to);
}

/**
 * Somebody came here for the setup guide, which is over, or saw no need to
 * open: back to the new screens, to where it began, or to the `pane` it made; null for the one that is shown here now.
 * Not where a link was opened in this window since.
 */
export function guided(pane?: string | null, leave?: (to: string) => void): void {
  if (!visiting() || holds && !guides || opened?.searchParams.has("pane")) return;
  guides = false;
  if (pane !== undefined) setVisit(pane && visitTo({ machine: "local", pane }));
  endVisit(leave);
}

const opened = "location" in globalThis ? new URL(location.href) : null;
/** Whether this page was opened to let a device in, or had to do that first. */
let lets = opened?.hash.startsWith("#auth=") === true;
if (opened !== null) { opened.searchParams.delete("pair"); if (lets) opened.hash = ""; }
// an alert was tapped while this page stands: its worker names a new screen for it (next/client/sw.js)
if (opened !== null) navigator.serviceWorker?.addEventListener("message", ({ data }: MessageEvent<{ open?: unknown } | null>) => { if (served() && typeof data?.open === "string") location.assign(data.open); });
// Back from the new screens may show this page as it was left: its boxes have words then that were sent or changed there
if (opened !== null) window.addEventListener("pageshow", ({ persisted }) => { if (persisted && newFirst()) location.reload(); });
// Pairing and sign-in can finish after this page has rewritten the address. What it was opened for stays until somebody closes it.
const holds = opened !== null && (opened.pathname !== "/" || opened.search !== "");
/** This page was opened to pair, and has: back to the new screens, unless it was opened for something else as well. */
export function paired(): void { if (!holds && (visit() === null || visiting())) endVisit(); }
/** Called with every word of whether this device is let in, and whether that word is the PC's (`confirmed`): once it is, that was all this page was for. */
export function heardLocked(locked: boolean | null, confirmed: boolean): void {
  if (locked) lets = true;
  else if (locked === false && confirmed && lets) { lets = false; paired(); }
}
