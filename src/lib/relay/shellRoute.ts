import type { AccountStore } from "../account/store.ts";

export const PC_LIST_URL = "/#my-pcs";

// These two tab markers remember navigation only. Neither names a PC, a key or a launch ticket.
export function firstTabVisit(): boolean {
  try { return !shellRoute().visited && sessionStorage.getItem("ovis-launched") === null; } catch { return false; }
}
export function markTabVisited(): void {
  if (!shellRoute().visited) setShellRoute({ visited: true });
  try { sessionStorage.setItem("ovis-launched", "1"); } catch { /* this entry still remembers the visit */ }
}
export function keepFrontChosen(chosen: boolean): void {
  setShellRoute({ list: chosen || undefined });
  try {
    if (chosen) sessionStorage.setItem("ovis-front-chosen", "1"); else sessionStorage.removeItem("ovis-front-chosen");
  } catch { /* the explicit list address survives reload without storage */ }
}
export function frontChosen(): boolean {
  if (shellRoute().list) return true;
  // An unreadable tab mark is not permission to leave the list for an account PC.
  try { return sessionStorage.getItem("ovis-front-chosen") !== null; } catch { return true; }
}

/** The command that brought the browser to this history entry, not a list of PCs or a credential.
 * A bookmark carries none of it. Back returns to the list rather than starting another launch.
 * `handoff` refers to a one-use pairing continuation in the account store; the URL never carries it.
 */
export interface ShellRoute {
  readonly visited?: true;
  readonly list?: true;
  readonly resume?: true;
  readonly command?: string;
  readonly launchedPc?: string;
  readonly tried?: readonly string[];
  readonly join?: string;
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
    window.history.replaceState({ ...window.history.state, ovisRoute: { visited: true, list: true } }, "", fromFront ? PC_LIST_URL : undefined);
    window.history.pushState(next, "", url);
  }
  if (sameDocument) window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL, newURL: url.href }));
  else window.location.reload();
}
