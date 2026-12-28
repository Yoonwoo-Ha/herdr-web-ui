/**
 * The new screens (next/client) in the hosted shell and the phone apps: a page of its own at `/s/<server_id>/next/`,
 * beside today's at `/s/<server_id>/` and inside the scope of an installed app. A build has it only when it was made with
 * OVIS_NEXT_SHELL=1 (scripts/next-shell-build.ts), and says so in its first page; in every other build nothing here does anything.
 *
 * Today's page stays the way in: it pairs, signs in, updates a PC, and says what is wrong. Once it has reached a PC whose
 * Ovis has the new API it goes on to the new page, and from then on that PC opens there at once. A PC that turns out not
 * to have it, or that does not let this device in, comes back here.
 */
import { SERVER_ID_PATTERN } from "../../../packages/protocol/relay-id.ts";
import { serverIdOfPath } from "./shellMode.ts";
import { firstTabVisit, markTabVisited } from "./relay/shellRoute.ts";
import type { Transport } from "./transport.ts";
import { workerAnswers } from "./workerAnswers.ts";

export const NEXT_META = "ovis-next";
/**
 * The PCs that have the new screens: each by its id with the sign-in it was opened under last on today's page, the one
 * that was open last at the end. What today's page does for the account at each start (accountController.ts) is done for
 * these, and they open there at once. Under another sign-in it is not done yet, or could not be: null, and today's page
 * leads on once it has reached the PC.
 */
const READY = "ovis:next-ready";
/** Somebody asked for today's Ovis: in this tab, until it is closed or they are done with what it was for and go back to the new page that this names. It is read and written in newScreens.ts too. */
const STAY = "ovis:next-stay";
/** The address of a new page, of whichever PC. */
export const NEW_PAGE = /^\/s\/[0-9a-f]{32}\/next\/#\//;
/** Whoever has not seen a pane in today's screens knows no earlier ones, and is not to be told of them (next/client/screens/list.tsx). Today's page shows one of its own accord while it pairs: this is how it was before. */
const knowsEarlier = ((): boolean => { try { return localStorage.getItem("ovis:last-viewed-pane") !== null; } catch { return true; } })();
/** How often the new page of a PC led back to today's in this tab, by the PC, since it last reached that: more than twice, and the two would go round for ever. */
const BACK = "ovis:next-back:", ROUNDS = 2;
/** When the new page was opened, until it shows something. One that does not after so long, as where a file of it is missing, leaves the next start to today's. */
const OPENED = "ovis:next-opened", OPENS_MS = 10_000;
const OTHER_PC = "shell-pc-";

/** This page is on its way to the new one, which it is told to more than once while that loads; or it stays, as somebody uses it by now. */
let gone = false, stayed = false;
/** Or it stays as the new one did not show anything the last time, or as somebody asked for it in a browser that keeps nothing. The first script finds that and the app is to know, each with a copy of this file: it stands on the page. */
const FAILED = "nextFailed";

/** Whether this build has the new screens. */
export const inBuild = (): boolean => document.querySelector(`meta[name="${NEXT_META}"]`) !== null;

type Known = readonly [serverId: string, signIn: string | null];

function known(): Known[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(READY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((one): one is Known => Array.isArray(one) && one.length === 2 && typeof one[0] === "string" && (one[1] === null || typeof one[1] === "string")) : [];
  } catch { return []; }
}
const underOf = (serverId: string): string | null | undefined => known().find(([id]) => id === serverId)?.[1];

/** `signIn` is the one it was opened under, empty where nobody was signed in; null: today's page is to open it again. Without it the PC has no new screens, or lets this device see none. */
export function setReady(serverId: string, signIn?: string | null): void {
  const others = known().filter(([id]) => id !== serverId);
  try { localStorage.setItem(READY, JSON.stringify(signIn === undefined ? others : [...others, [serverId, signIn]])); } catch { /* today's page asks the PC again */ }
}

const back = (serverId: string): number => { try { return Number(sessionStorage.getItem(BACK + serverId)); } catch { return 0; } };
/** The new page of this PC leads back to today's, or has `reached` the PC. */
export function countBack(serverId: string, reached: boolean): void {
  try { sessionStorage.setItem(BACK + serverId, String(reached ? 0 : back(serverId) + 1)); } catch { /* today's page asks the PC again */ }
}

/** The new page shows something. */
export function nextShows(): void { try { localStorage.removeItem(OPENED); } catch { /* it was not written down either */ } }
function open(next: string): void {
  gone = true;
  try { localStorage.setItem(OPENED, String(Date.now())); } catch { /* nobody will know */ }
  goTo(next, true);
}
/** To the new page, also from today's in its place, as the worker shows that where there is no network: there only the fragment is another, which loads nothing. */
export function goTo(next: string, replace: boolean): void {
  const here = location.pathname + location.search;
  if (replace) location.replace(next); else location.assign(next);
  const { pathname, search, hash } = new URL(next, location.href);
  if (hash && pathname + search === here) location.reload();
}

/** Today's page shows its PC. From the first press on it is in use, and not taken from under somebody's hands: the new one opens at the next start. */
export function stayOnceUsed(): void {
  if (!inBuild()) return;
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, () => { stayed = true; }, { capture: true, once: true });
}

/** The new page of this PC is open: it is the last one now, unless somebody has signed in or out since today's page opened it. */
export function stillReady(serverId: string, signIn?: string): void {
  const under = underOf(serverId);
  if (under !== undefined) setReady(serverId, signIn === undefined || signIn === under ? under : null);
}

/** The address of a PC as the new client has it: `machine` is as today's Ovis names it on the page of `serverId`. */
export const nextPc = (serverId: string, machine: string): string =>
  machine.startsWith(OTHER_PC) ? `/pc/${machine.slice(OTHER_PC.length)}` : `/pc/${serverId}${machine === "local" || !machine ? "" : `/pc/${encodeURIComponent(machine)}`}`;

/** And of a pane there, after its `home`. */
export function nextPane(serverId: string, machine: string, pane: string, view?: string | null): string {
  return `${nextPc(serverId, machine)}/pane/${encodeURIComponent(pane)}${view === "terminal" ? "/terminal" : ""}`;
}

/** That a changed security offer kept this device from a PC goes along to the page that says so, which does not try again by itself (docs/relay.md). */
const BLOCKED = "ovis:next-blocked:";
export function leaveBlocked(serverId: string, by: "relay" | "network"): void { try { sessionStorage.setItem(BLOCKED + serverId, by); } catch { /* it is tried once more there */ } }
export function takeBlocked(serverId: string): "relay" | "network" | null {
  try {
    const by = sessionStorage.getItem(BLOCKED + serverId);
    sessionStorage.removeItem(BLOCKED + serverId);
    return by === "relay" || by === "network" ? by : null;
  } catch { return null; }
}

export const nextHome = (serverId: string): string => `/s/${serverId}/next/#`;

const asked = ({ search, hash }: Pick<URL, "search" | "hash">): URLSearchParams => new URLSearchParams(search.length > 1 ? search : hash.slice(1));

/** Whether today's page, which loads this before it shows anything, was opened for a pane; null once it has reached its PC, from when on the pane it shows is the one somebody looks at. */
let forPane: boolean | null = "location" in globalThis && asked(location).has("pane");

/** The form of new work that a link asks for, after the address of its PC, with what the link says for it: the form looks at that itself (next/client/new-link.ts). As in next/client/earlier-link.ts, which may take nothing from here. A tab of no workspace is one of its own. null for another kind of thing. */
function newWork(want: URLSearchParams): string | null {
  const kind = want.get("new"), /* the id of a pane of herdr begins with that of its workspace */ ws = kind === "tab" ? want.get("ws") || /^([^:]+):/.exec(want.get("pane") ?? "")?.[1] : undefined, said = new URLSearchParams(["cwd", "name", "agent", "first"].flatMap((name) => want.getAll(name).map((value) => [name, value]))).toString();
  return kind === "workspace" || kind === "tab" ? `/new${ws ? `/${encodeURIComponent(ws)}` : ""}${said && `?${said}`}` : null;
}

/** Whether today's page keeps a form for new work on that `machine`, half filled in in this tab, by the server it was typed for: whoever wrote there goes on there. */
const drafted = (serverId: string, machine: string): boolean => { try { return Object.keys(sessionStorage).some((key) => key.startsWith(`ovis:new-session-draft:${serverId}\n${machine}\n`)); } catch { return false; } };

/** Where the new screens show what today's address `url` does; null where today's page is the one to open. */
export function nextAddress(url: string, isReady: (serverId: string) => boolean): string | null {
  const place = new URL(url), id = /^\/s\/([^/]+)\/$/.exec(place.pathname)?.[1];
  // a fragment behind a query is a link to pair with or a sign-in
  if (!id || !SERVER_ID_PATTERN.test(id) || !isReady(id) || (place.search.length > 1 && place.hash.length > 1)) return null;
  const want = asked(place), pane = want.get("pane"), file = want.get("file");
  const read = want.get("read");
  if (read?.trim() && [...want.keys()].every((name) => name === "read" || name === "machine")) return `${nextHome(id)}${nextPc(id, want.get("machine") || "local")}/file/${encodeURIComponent(read)}`;
  if (want.has("new")) {
    const machine = want.get("machine") || "local", work = file || drafted(id, machine) || [...want.keys()].some((name) => !["machine", "ws", "pane", "view", "new", "cwd", "name", "agent", "first", "sidebar"].includes(name)) ? null : newWork(want);
    return work && nextHome(id) + nextPc(id, machine) + work;
  }
  // a link to pair with, a sign-in or a setting is today's page's own
  if ([...want.keys()].some((name) => !["machine", "ws", "pane", "view", "file", "sidebar", "picked"].includes(name)) || (file && !pane)) return null;
  return nextHome(id) + (pane ? nextPane(id, want.get("machine") ?? "local", pane, file ? null : want.get("view")) + (file ? `/file/${encodeURIComponent(file)}` : "") : "/");
}

const stays = (): boolean => { try { return sessionStorage.getItem(STAY) !== null; } catch { return false; } };

/** The PC of this page of today's, where it has the new screens. */
export function newHere(): string | null {
  const id = "location" in globalThis ? serverIdOfPath(location.pathname) : null;
  return id !== null && inBuild() && underOf(id) !== undefined ? id : null;
}

/** For the first script of today's page: goes on to the new one before anything else of today's is loaded. */
export function openNext(): void {
  if (!inBuild()) return;
  const today = new URLSearchParams(location.hash.slice(1));
  if (today.has("today")) {
    const from = today.get("today")!;
    try { sessionStorage.setItem(STAY, NEW_PAGE.test(from) ? from : "1"); } catch { document.documentElement.dataset[FAILED] = "1"; }
    today.delete("today");
    const rest = today.toString();
    history.replaceState(history.state, "", location.pathname + (rest && `#${rest}`));
    return;
  }
  if (stays()) return;
  const opened = (() => { try { return Number(localStorage.getItem(OPENED)); } catch { return 0; } })();
  if (opened && Date.now() - opened > OPENS_MS) { nextShows(); document.documentElement.dataset[FAILED] = "1"; return; }
  const ready = known().filter(([, signIn]) => signIn !== null).map(([id]) => id), last = ready.at(-1);
  // a launch opens the PC that was open last, and shows the others beside it, whether that one is on or not
  const next = location.href === `${location.origin}/` && last !== undefined && firstTabVisit() ? `${nextHome(last)}/` : nextAddress(location.href, (id) => ready.includes(id));
  if (next === null) return;
  markTabVisited();
  open(next);
}

/**
 * For today's page once it has reached the PC: whether its Ovis has the new API is asked of the PC itself, and the page
 * goes on if so. `signIn` as in setReady: null where something for the account is left to do, which the next start tries again.
 */
export async function goOnToNext(serverId: string, pc: Pick<Transport, "fetch">, signIn: string | null): Promise<void> {
  if (!inBuild()) return;
  const over = new AbortController();
  // undefined where the line broke first, as it does once after pairing: the next one asks again
  const has = await pc.fetch("/v1/events", { signal: over.signal }).then(({ ok, headers }) => ok && headers.get("content-type")?.startsWith("text/event-stream") === true, () => undefined);
  over.abort();
  const worker = has ? (await navigator.serviceWorker?.getRegistration())?.active : null;
  // a worker from before the new page would keep that as today's; the one of this build takes its place before long
  if (worker && !await workerAnswers(worker, NEXT_META)) return;
  const round = back(serverId) >= ROUNDS;
  // where the line broke, it is as it was
  setReady(serverId, has ? round ? null : signIn : has === undefined && underOf(serverId) !== undefined ? null : undefined);
  const next = stays() || round || gone || stayed || document.documentElement.dataset[FAILED] ? null : nextAddress(location.href, () => has === true), picked = forPane === false && !asked(location).has("new");
  if (has !== undefined) forPane = null;
  if (next === null) return;
  if (!knowsEarlier) try { localStorage.setItem("ovis:next-told", "1"); } catch { /* nothing is told there either */ }
  // the pane that today's page picked by itself while it came up is nobody's wish: the list is
  open(picked ? `${nextHome(serverId)}/` : next);
}
