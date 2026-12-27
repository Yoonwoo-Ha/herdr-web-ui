import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { keptOpenFailure } from "./keptPcFacts.ts";
import { accountLaunchOff } from "../../../../../next/bridge/lib/relay/pcOpenability.ts";
import type { PcFinding, PcStatus } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import type { RelayShellState } from "../../../../../next/bridge/lib/relay/shellState.ts";

type Checks = ReadonlyMap<string, PcStatus>;

/** What the last check of the PC found; undefined where none ended, or its answer lapsed. */
function foundOf(checks: Checks, serverId: string): PcFinding | undefined {
  const now = checks.get(serverId);
  return now?.kind === "checking" ? now.previous : now;
}
const isOff = (found: PcFinding | undefined): boolean => found?.kind === "offline" && found.reason === "pc";

/**
 * A front page that says no PC is on, said only while that is known. `noneOnline` stands when every PC the launch
 * asked (`asked`) and the page still lists is off by its own check, or did not open on a page of this browser; `waitPc`
 * when every PC of the account waiting here is off by its check or by the account's own word. A check that never reached
 * the relay, that the relay turned away, or that did not run says nothing of the PC: the page then lists the PCs alone.
 */
export function saidOff(state: RelayShellState, asked: readonly string[], checks: Checks): RelayShellState {
  if (state.kind !== "list" && state.kind !== "empty") return state;
  const pcs: readonly MyPc[] = state.account?.kind === "signed-in" ? state.account.pcs ?? [] : [];
  const listed = new Set([...(state.kind === "list" ? state.devices : []), ...pcs].map((pc) => pc.server_id));
  let said: RelayShellState = state;
  if (said.noneOnline && asked.some((id) => listed.has(id) && keptOpenFailure(id) === undefined && !isOff(foundOf(checks, id)))) {
    const { noneOnline: _unknown, ...rest } = said;
    said = rest;
  }
  if (said.kind === "empty" && said.waitPc && pcs.some((pc) => {
    if (pc.paired) return false;
    const found = foundOf(checks, pc.server_id);
    return !isOff(found) && (found?.kind === "answered" || !accountLaunchOff(pc));
  })) {
    const { waitPc: _unknown, offPc: _name, ...rest } = said;
    said = rest;
  }
  return said;
}
