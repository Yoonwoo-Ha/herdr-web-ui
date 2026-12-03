import { useEffect, useRef } from "react";

/**
 * Whether the right panel's place holds the agents' tab cards alone, so a tab may take it: not over a docked file or
 * web page, and not beside the docked Files browser, where a tab's wider panel would leave the conversation no room.
 */
export function agentTabRoom(place: { cardsShown: boolean; webPage: boolean; fileDocked: boolean; filesDocked: boolean }): boolean {
  return place.cardsShown && !place.webPage && !place.fileDocked && !place.filesDocked;
}

/**
 * Shows the tab the selected pane's agent just opened in the right panel's place, as T3 Code's browser panel shows the
 * page its agent opens: an agent with no Ovis tools (one typed in a terminal, `ovis browser`) left the person a small
 * card to find. `tabs` is one browser's list (the desktop app's own, or the selected PC's server browser), `pane` the
 * selected pane on that browser's PC, `room` whether that place shows only the cards now. A tab is shown once, when it
 * first appears there: the tabs listed when the list first comes, another pane's, and one that came while a file, a
 * web page or another tab was in that place stay cards.
 */
export function useAgentTabReveal<Id>(tabs: readonly { readonly id: Id; readonly owner: string | null }[] | null, pane: string | null, room: boolean, show: (id: Id) => void): void {
  const seen = useRef<Set<Id> | null>(null);
  const latest = useRef(show);
  latest.current = show;
  useEffect(() => {
    if (tabs === null) { seen.current = null; return; }
    const first = seen.current === null;
    // every id once listed stays seen: a tab's id is never given again, and a late answer from before a tab came must
    // not make it new on the next list
    const known = seen.current ?? new Set<Id>();
    seen.current = known;
    const opened = tabs.filter((tab) => !known.has(tab.id));
    for (const tab of opened) known.add(tab.id);
    if (first || !room || pane === null) return;
    const mine = opened.filter((tab) => tab.owner === pane).at(-1);
    if (mine !== undefined) latest.current(mine.id);
  }, [tabs, pane, room]);
}
