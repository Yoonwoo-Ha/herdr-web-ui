/**
 * The new client (next/) stands beside this one, and each writes which of the two this tab shows. So one that is
 * opened after the other knows that somebody changed over, whatever they pressed for it. Neither tells why, nor where they were.
 */
const LAST = "ovis:client";

/** The hosted shell and the phone apps lead from one to the other by themselves (nextShell.ts): that is no change of anybody's. */
export function nobodyChanged(): void {
  try { sessionStorage.removeItem(LAST); } catch { /* nothing was kept */ }
}
