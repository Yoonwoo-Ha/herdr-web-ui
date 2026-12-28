import { useState } from "react";
import { later } from "./later.ts";
import type { PcView } from "./pc.ts";
import { shownOf, stoppedIn } from "./pcs.ts";

const useStopped = later(() => import("./stopped.tsx"), "first");

/** What a restart ended, to be started again: of all PCs, or of one terminal. It stays for what is to be said once nothing is offered any more. */
export function Restarted({ pcs, pane, inList }: { pcs: readonly PcView[]; pane?: string; inList?: boolean }) {
  const some = shownOf(pcs).flatMap(stoppedIn).some((one) => pane === undefined || one.pane === pane), [stood, setStood] = useState(some);
  if (some && !stood) setStood(true);
  return stood && <Part pcs={pcs} pane={pane} inList={inList} />;
}

function Part({ pcs, pane, inList }: { pcs: readonly PcView[]; pane: string | undefined; inList: boolean | undefined }) {
  const part = useStopped();
  return part && (pane === undefined ? <part.StoppedAll pcs={pcs} inList={inList} /> : <part.StoppedHere pc={pcs[0]!} pane={pane} />);
}
