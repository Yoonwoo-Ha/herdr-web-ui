import { type ReactNode, useCallback } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { addressOf, linkToFile, pictureOf } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import type { PcView } from "../pc.ts";
import { BoxAddress } from "./linked.tsx";
import { Live, PictureAddress } from "./markdown.tsx";

/** What is said in a pane leads to its files and pages. A device that may only watch is given no files. */
export function Reaches({ pc, pane: { id }, children }: { pc: PcView; pane: Pane; children: ReactNode }) {
  const { address, watch } = pc;
  const box = useCallback((named: string, whole?: boolean): string | null => watch && (whole || !isLocalPage(named)) ? null : (whole ? linkToFile : addressOf)(pc, id, named), [address, id, watch]);
  const picture = useCallback((named: string): string | null => watch ? null : pictureOf(address, id, named), [address, id, watch]);
  return <BoxAddress.Provider value={box}><PictureAddress.Provider value={picture}><Live.Provider value={pc.connection === "live"}>{children}</Live.Provider></PictureAddress.Provider></BoxAddress.Provider>;
}
