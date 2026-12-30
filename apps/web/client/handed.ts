import type { Pane } from "../../../packages/wire/v1.ts";
import { BROWSER, useOpen } from "./box/open.ts";
import { usePageAt } from "./box/page-beside.ts";
import { useNarrow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkTo, showsPages, workspacesOf } from "./pcs.ts";

/** Whether the page in the PC's browser stands beside the pane on this device, and says all of itself there. */
export function useBesideIt(pc: PcView, pane: string): boolean {
  const home = workspacesOf(pc).find(({ panes }) => panes.includes(pane)), narrow = useNarrow(), open = useOpen(home ? `${pc.address}|${home.id}` : "");
  return showsPages(pc) && !narrow && open.some((box) => box.at === BROWSER && box.pane === pane);
}

/** What the pane's agent asks somebody to do in the page that it handed over, for where that page does not say it itself; and the way there, on a device that shows it. `waits`: it stands behind another page that they have beside the pane, which comes first. */
export function useHanded(pc: PcView, pane: Pane): Pane["handed"] & { href: string | undefined; waits: boolean } | null {
  const beside = useBesideIt(pc, pane.id), page = usePageAt(`${pc.address}|${pane.id}`), { handed } = pane;
  return handed && !(beside && page?.says === handed.reason) ? { ...handed, href: showsPages(pc) ? linkTo(pc, pane.id, BROWSER) : undefined, waits: beside && page?.taken === true } : null;
}
