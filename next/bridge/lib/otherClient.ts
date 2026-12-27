/**
 * The new client (next/) stands beside this one, and each writes which of the two this tab shows. So one that is
 * opened after the other knows that somebody changed over, whatever they pressed for it. Neither tells why, nor where they were.
 */
const LAST = "ovis:client";

/** Whether this tab showed the new client before; from now on it shows this one. */
export function cameFromNext(kept: () => Pick<Storage, "getItem" | "setItem"> = () => sessionStorage): boolean {
  try {
    const storage = kept(), last = storage.getItem(LAST);
    storage.setItem(LAST, "today");
    return last === "next";
  } catch { return false; }
}

/** The hosted shell and the phone apps lead from one to the other by themselves (nextShell.ts): that is no change of anybody's. */
export function nobodyChanged(): void {
  try { sessionStorage.removeItem(LAST); } catch { /* nothing was kept */ }
}
