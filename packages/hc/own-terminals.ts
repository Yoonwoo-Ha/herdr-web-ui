/** The live terminals of the PC a core runs on, read without waiting for the other machines added to that core. */

import type { HcConnection } from "./connection.ts";
import { heldTerminals } from "./event-stream.ts";
import type { TerminalRead } from "./layout-ops.ts";
import { onOtherMachine } from "./snapshot.ts";

/**
 * hc answers `terminal.list` once every machine added to the core has answered too, or after 3 s for one that does not,
 * and none of their terminals is a pane of this PC. So once a list has named other machines, each read takes the
 * terminals the core holds at that moment instead (heldTerminals), which waits for none of them. Nothing of an answer is
 * kept for the next read: a caller that ends a tab's terminals or removes a checkout sees a terminal another client has
 * just started. That answer holds finished terminals as well (hc keeps up to 500), so a core with no other machine is
 * listed as before.
 */
export function ownTerminals(hc: Pick<HcConnection, "call" | "open">): TerminalRead {
  let linked = false;
  return () => {
    if (linked) return heldTerminals(hc).then((held) => ({ terminals: held.filter((terminal) => terminal.state === "live" && !onOtherMachine(terminal.address)) }));
    const list = hc.call("terminal.list", {});
    void list.then(({ machines }) => { linked = machines !== undefined && machines.length > 0; }, () => {});
    return list;
  };
}
