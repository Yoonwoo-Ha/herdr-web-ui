import { later } from "./later.ts";
import type { PcView } from "./pc.ts";
import { ownOf, pcOf } from "./pcs.ts";
import { t } from "./words.ts";

/** Why a PC is not reached, and what helps. It comes right after the first picture, and is here before a connection is lost. */
export const useAway = later(() => import("./away.tsx"), "first");

/** In place of a pane of `pc` that is not to be seen. Without one its address is of a PC that is not in the list, which is known once that is here. */
export function None({ pcs, pc: named }: { pcs: readonly PcView[]; pc: PcView | undefined }) {
  const away = useAway(), pc = named ?? ownOf(pcs);
  if (!named && pc.seen !== null) return t.noPc;
  return away ? <away.None pcs={pcs} pc={pc} /> : pc.connection !== "live" ? t.connection[pc.brief ? "connecting" : pc.connection] : pcOf(pc)?.reads ? t.connection.connecting : !pcOf(pc)?.problem && t.gone;
}
