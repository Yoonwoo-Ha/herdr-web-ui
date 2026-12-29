/**
 * The hosted shell and the phone apps (scripts/next-shell-build.ts) have two pages: the first one at `/` and at `/s/<server_id>/`,
 * which pairs, signs in and says what is wrong (apps/web/bridge/first.ts), and that of a PC at `/s/<server_id>/next/`, inside the
 * scope of an installed app (apps/web/bridge/boot.ts). This is what the one leaves for the other, and where a PC stands.
 */
import { SERVER_ID_PATTERN } from "../../../../packages/protocol/relay-id.ts";

/** The first page of a build says with it that the page of a PC comes too: the worker keeps the build before until both have come anew (apps/web/public/sw.js). */
export const NEXT_META = "ovis-next";
/**
 * The PCs that were reached: each by its id with the sign-in it was opened under last, the one that was open last at the end.
 * null: under another sign-in what the first page does for the account is not done yet.
 */
const READY = "ovis:next-ready";
const OTHER_PC = "shell-pc-";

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

/** The form of new work that a link asks for, after the address of its PC, with what the link says for it: the form looks at that itself (apps/web/client/new-link.ts). As in apps/web/client/earlier-link.ts, which may take nothing from here. A tab of no workspace is one of its own. null for another kind of thing. */
function newWork(want: URLSearchParams): string | null {
  const kind = want.get("new"), /* the id of a pane of herdr begins with that of its workspace */ ws = kind === "tab" ? want.get("ws") || /^([^:]+):/.exec(want.get("pane") ?? "")?.[1] : undefined, said = new URLSearchParams(["cwd", "name", "agent", "first"].flatMap((name) => want.getAll(name).map((value) => [name, value]))).toString();
  return kind === "workspace" || kind === "tab" ? `/new${ws ? `/${encodeURIComponent(ws)}` : ""}${said && `?${said}`}` : null;
}

/** Where the page of a PC shows what an address of the earlier page does; null for one that names nothing there. */
export function nextAddress(url: string, isReady: (serverId: string) => boolean): string | null {
  const place = new URL(url), id = /^\/s\/([^/]+)\/$/.exec(place.pathname)?.[1];
  // a fragment behind a query is a link to pair with or a sign-in
  if (!id || !SERVER_ID_PATTERN.test(id) || !isReady(id) || (place.search.length > 1 && place.hash.length > 1)) return null;
  const want = asked(place), pane = want.get("pane"), file = want.get("file");
  const read = want.get("read");
  if (read?.trim() && [...want.keys()].every((name) => name === "read" || name === "machine")) return `${nextHome(id)}${nextPc(id, want.get("machine") || "local")}/file/${encodeURIComponent(read)}`;
  if (want.has("new")) {
    const machine = want.get("machine") || "local", work = file || [...want.keys()].some((name) => !["machine", "ws", "pane", "view", "new", "cwd", "name", "agent", "first", "sidebar"].includes(name)) ? null : newWork(want);
    return work && nextHome(id) + nextPc(id, machine) + work;
  }
  // a link to pair with or a sign-in is the first page's own
  if ([...want.keys()].some((name) => !["machine", "ws", "pane", "view", "file", "sidebar", "picked"].includes(name)) || (file && !pane)) return null;
  return nextHome(id) + (pane ? nextPane(id, want.get("machine") ?? "local", pane, file ? null : want.get("view")) + (file ? `/file/${encodeURIComponent(file)}` : "") : "/");
}
/** The first page of the PC at `address`, or of that which passes it on: it visits that PC, and says what is wrong. Never the client of 0.5.19, which is for a PC that is as old (`todays` in way.ts). */
export const firstOf = (page: string, address: string): string => `/s/${/^\/pc\/([0-9a-f]{32})(?:\/|$)/.exec(address)?.[1] ?? page}/`;
