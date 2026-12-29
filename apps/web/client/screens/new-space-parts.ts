import type { Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";

/** Folder a new workspace starts in, as in the Herdr app: the focused pane's folder when on the same PC, else home. */
export function folderFor(pc: PcView, chosen: string | undefined): string {
  const prefix = `${pc.address}|`;
  if (chosen?.startsWith(prefix)) {
    const pane = pc.entities.get(`pane:${chosen.slice(prefix.length)}`) as Pane | undefined;
    if (pane?.folder) return pane.folder;
  }
  return "~";
}
