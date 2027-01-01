import { createContext, useContext, useSyncExternalStore } from "react";
import type { Pane } from "../../../packages/wire/v1.ts";
import { BROWSER, useOpen } from "./box/open.ts";
import { useNarrow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkTo, showsPages, workspacesOf } from "./pcs.ts";

/** The page that a box shows from the browser of a PC. `taken`: a person has it. `says`: what its agent asks for there, in the words that stand over it. */
export interface PageBeside { readonly taken: boolean; readonly says: string | undefined }
/** By `address|pane`, of each box that stands here and has heard from the PC; of any other nobody knows. */
const all = new Map<string, PageBeside>(), changed = new Set<() => void>();
const tell = (): void => { for (const each of changed) each(); };
const subscribe = (hear: () => void): (() => void) => { changed.add(hear); return () => { changed.delete(hear); }; };

/** The box at `place` shows that from now on, until what this gives is called. */
export function stands(place: string, page: PageBeside): () => void {
  all.set(place, page);
  tell();
  return () => { if (all.get(place) === page) { all.delete(place); tell(); } };
}
const usePageAt = (place: string): PageBeside | undefined => useSyncExternalStore(subscribe, () => all.get(place));

/** The panes in sight of the tab in front, by `address|pane`, one in a line: no page stands beside any other, as one that is only shown around that tab. */
export const InTab = createContext("");
/** Whether the page in the PC's browser stands beside the pane on this device, and says all of itself there. */
export function useBesideIt(pc: PcView, pane: string): boolean {
  const home = workspacesOf(pc).find(({ panes }) => panes.includes(pane)), narrow = useNarrow(), open = useOpen(home ? `${pc.address}|${home.id}` : ""), isThere = useContext(InTab).split("\n").includes(`${pc.address}|${pane}`);
  return isThere && showsPages(pc) && !narrow && open.some((box) => box.at === BROWSER && box.pane === pane);
}

/** What the pane's agent asks somebody to do in the page that it handed over, for where that page does not say it itself; and the way there, on a device that shows it. `waits`: it stands behind another page that they have beside the pane, which comes first. */
export function useHanded(pc: PcView, pane: Pane): Pane["handed"] & { href: string | undefined; waits: boolean } | null {
  const beside = useBesideIt(pc, pane.id), page = usePageAt(`${pc.address}|${pane.id}`), { handed } = pane;
  return handed && !(beside && page?.says === handed.reason) ? { ...handed, href: showsPages(pc) ? linkTo(pc, pane.id, BROWSER) : undefined, waits: beside && page?.taken === true } : null;
}
