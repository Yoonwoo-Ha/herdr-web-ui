import { useSyncExternalStore } from "react";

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
export const pageAt = (place: string): PageBeside | undefined => all.get(place);
export const usePageAt = (place: string): PageBeside | undefined => useSyncExternalStore(subscribe, () => pageAt(place));
