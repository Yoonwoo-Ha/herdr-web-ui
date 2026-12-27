import type { AccountStore } from "../../../../packages/account/store.ts";
import { serverIdOfPath } from "../shellMode.ts";

export const PC_LIST_URL = "/#my-pcs";

// This tab marker remembers navigation only. It names no PC, key or launch ticket: the tab's first front page is the one
// launch of the tab, whichever way (a saved pairing, the account key, a join) would open the PC.
export function firstTabVisit(): boolean {
  try { return !shellRoute().visited && sessionStorage.getItem("ovis-launched") === null; } catch { return false; }
}
export function markTabVisited(): void {
  if (!shellRoute().visited) setShellRoute({ visited: true });
  try { sessionStorage.setItem("ovis-launched", "1"); } catch { /* this entry still remembers the visit */ }
}

/** The command that brought the browser to this history entry, not a list of PCs or a credential.
 * A bookmark carries none of it. Back returns to the list rather than starting another launch.
 * `handoff` refers to a one-use pairing continuation in the account store; the URL never carries it.
 */
export interface ShellRoute {
  readonly visited?: true;
  readonly resume?: true;
  readonly command?: string;
  readonly launchedPc?: string;
  readonly tried?: readonly string[];
  readonly subject?: { readonly id: string; readonly serverId: string };
  readonly handoff?: string;
}

export function shellRoute(): ShellRoute {
  return window.history.state?.ovisRoute ?? {};
}

export function setShellRoute(change: Partial<{ [K in keyof ShellRoute]: ShellRoute[K] | undefined }>): void {
  const route = { ...shellRoute(), ...change };
  window.history.replaceState({ ...window.history.state, ovisRoute: route }, "");
}

type Launch = { readonly launchedPc: string } | { readonly resume: true };

/** Only live, unclaimed navigation tickets authorize a launch. Eviction costs a trip to the list,
 * never another attempt; unlike a spent-ticket blacklist, clearing the store cannot restore one. */
export async function issueLaunch(store: AccountStore, next: Launch, wanted: () => boolean = () => true): Promise<boolean> {
  const command = crypto.randomUUID();
  try {
    await store.update("launch_commands", (pending) => ({ ...Object.fromEntries(Object.entries(pending ?? {}).slice(-31)),
      [command]: "resume" in next ? "/" : next.launchedPc }));
    if (!wanted()) return false;
    setShellRoute({ resume: undefined, launchedPc: undefined, ...next, command });
    return true;
  } catch { return false; }
}

export async function takeLaunch(store: AccountStore, route: ShellRoute): Promise<boolean> {
  const id = route.command;
  if (!id) return false;
  let claimed = false;
  try {
    await store.update("launch_commands", (pending) => {
      if (!pending || !Object.hasOwn(pending, id)) return pending;
      const { [id]: target, ...rest } = pending;
      claimed = target === (route.resume ? "/" : route.launchedPc);
      return rest;
    });
  } catch { return false; }
  return claimed;
}

/**
 * Your PCs in the document that is up, at the entry the tab is on: of the page given up here nothing is left that Back or
 * a reload would start again. The launch the entry carried is withdrawn too, for a page load that began with it.
 */
export function returnToList(store: AccountStore): void {
  const given = shellRoute();
  setShellRoute({ visited: true, command: undefined, launchedPc: undefined, resume: undefined, tried: undefined, handoff: undefined });
  window.history.replaceState(window.history.state, "", "/");
  void takeLaunch(store, given);
}

/** The history entry and its command move together, including on engines without the Navigation API.
 * A same-document join keeps the current shell (and its sheet); another PC gets a new document.
 */
export function goToShell(path: string, replace: boolean): void {
  const url = new URL(path, window.location.href);
  const oldURL = window.location.href;
  const sameDocument = url.pathname === window.location.pathname && url.search === window.location.search && url.hash !== "";
  const next = { ovisRoute: shellRoute() };
  if (replace) window.history.replaceState(next, "", url);
  else {
    const fromFront = window.location.pathname === "/" && !window.location.hash;
    window.history.replaceState({ ...window.history.state, ovisRoute: { visited: true } }, "", fromFront ? PC_LIST_URL : undefined);
    window.history.pushState(next, "", url);
  }
  if (sameDocument) window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: url.href }));
  else window.location.reload();
}

let traversal: (() => void) | null = null;

/** goToShell's reload leaves the entry it left in the new document's history: Back to it (the list a launch left) or
 * Forward past it is a traversal within this document to an address it does not draw. That address loads its own page,
 * so the screen is always the address's. Every other popstate listener still hears the traversal (apps/web/src/conventions.test.ts),
 * and what they write to the entry (the address bar's replaceState) does not stop the load. `drawn`: the PC this
 * document draws now, null for the front page.
 */
export function reloadOnForeignTraversal(drawn: () => string | null): void {
  if (traversal !== null) window.removeEventListener("popstate", traversal);
  traversal = () => { if (serverIdOfPath(window.location.pathname) !== drawn()) window.location.reload(); };
  window.addEventListener("popstate", traversal);
}
