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
