import { basename, dirname, join } from "node:path";
import { Collies } from "../../../packages/api/collie.ts";
import { core } from "../../../packages/api/core.ts";
import { herdr } from "../../../packages/api/herdr.ts";
import { createNext, type Host, type Next } from "../../../packages/api/index.ts";
import type { Owner, Runtime } from "../../../packages/api/runtime.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { leaveOut } from "../herdr/left-out.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { holdFolderForLife, OwnerGuardBusy } from "../platform/owner-guard.ts";
import { processStartIdentity } from "../platform/process-start.ts";
import { stateSubfolder } from "../platform/state-folder.ts";
import { stateDirNames } from "../platform/update-state.ts";
import { coreSocketPath, hcMachine, openingEnv, runtime } from "./runtime.ts";

/** The new Ovis (next/) on the runtime this server runs on, or on the machine of this PC's core that it stands for (machine-entry.ts). `lost`: when this server heard last that the programs of the core's terminals ended all at once. `proving`: the same runtime, which can also tell what the program in a pane is proven to hold (panes/next-held.ts), and `owner` who has a pane where herdr cannot see that. `shows`: which of the values that herdr's plugins attached to a pane its own list has. */
export function nextOvis(stateDir: string, { lost, proving = (own) => own, owner, shows, ...given }: Omit<Host, "kept"> & { lost?: () => number; proving?: (own: Runtime) => Runtime; owner?: Owner; shows?: Parameters<typeof herdr>[6] }): Next {
  // an install may have a second folder, under the name before this one
  const machine = hcMachine(), host: Host = { ...given, kept: Object.values(stateDirNames(process.env)) };
  // the accounts signed in to here are not that machine's
  if (machine) return createNext(core(coreSocketPath(), undefined, machine), stateDir, { ...host, usage: () => false });
  const own = proving(runtime() === "herdr-core" ? core(coreSocketPath(), openingEnv, null, lost, join(stateDir, "next-widths.json")) : herdr(dialAddress(herdrSocketPath()), undefined, undefined, join(stateDir, "next-moved.json"), join(stateDir, "next-ended.json"), owner, shows));
  // today's Ovis knows a pane that went to another workspace by the id herdr gave it there
  const now = (pane: string): string => own.own?.(pane) ?? pane, { counts, stopped } = host;
  const collie = collieOn(own, stateDir, host.kept);
  if (collie) leaveOut(collie.runsIn);
  return createNext(collie?.runtime ?? own, stateDir, { ...host, muted: (pane, pc) => (pc === undefined && collie?.isQuiet(pane)) || host.muted(pc === undefined ? now(pane) : pane, pc), finish: (pane) => host.finish(now(pane)), typed: (pane) => host.typed(now(pane)), ...host.said && { said: (pane) => host.said?.(now(pane)) }, seen: (pane) => host.seen(now(pane)), ...host.starter && { starter: (pane) => { const by = host.starter?.(now(pane)); return by === undefined || !own.told ? by : own.told(by); } }, ...host.tasks && { tasks: tasksAs(host.tasks, own) }, ...host.context && { context: (pane) => host.context?.(now(pane)) }, ...host.plan && { plan: (pane) => host.plan?.(now(pane)) }, ...host.page && { page: (pane) => host.page?.(now(pane)) }, ...host.handed && { handed: (pane) => host.handed?.(now(pane)) }, ...host.pages && { pages: pagesAs(host.pages, own) }, ...host.chromes && { chromes: chromesAs(host.chromes, own) }, ...counts && { counts: { ...counts, answering: (pane) => counts.answering(now(pane)) } }, ...stopped && { stopped: stoppedAs(stopped, own) } }, collie?.chats, collie?.questions, undefined, collie);
}

/**
 * Collie, where it is wanted. It works beside the state folder and not in it: that one is closed to it. It needs a named pipe,
 * which Windows has otherwise, and one Ovis alone: servers on herdr may share a state folder, and two would write into one pipe.
 */
export function collieOn(own: Runtime, stateDir: string, kept: readonly string[]): Collies | null {
  if (process.env["OVIS_COLLIE"] !== "1" || process.platform === "win32") return null;
  let leave: (() => void) | undefined;
  try {
    const folder = stateSubfolder(stateDir, "collie"), homes = `${basename(stateDir)}-collies`;
    leave = holdFolderForLife(folder);
    return new Collies(own, { folder, home: stateSubfolder(dirname(stateDir), `${basename(stateDir)}-collie`), closed: [stateDir, ...kept], born: processStartIdentity }, leave, {
      list: join(folder, "collies.json"), homes: join(dirname(stateDir), homes), home: (id) => join(dirname(stateDir), homes, id),
      make: (id) => ({ folder: stateSubfolder(stateSubfolder(stateDir, "collies"), id), home: stateSubfolder(stateSubfolder(dirname(stateDir), homes), id) }),
    });
  } catch (error) {
    leave?.();
    console.error(`Ovis runs without Collie: ${error instanceof OwnerGuardBusy ? "another one that runs on the same state folder has it" : error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** The pages beside the panes, where these are told by other ids than the runtime has. */
export const pagesAs = (pages: NonNullable<Host["pages"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["pages"]> => {
  const own = (pane: string): string => runtime.own?.(pane) ?? pane;
  return { ...pages, of: (pane) => pages.of(own(pane)), ...pages.tabs && { tabs: (pane) => pages.tabs!(own(pane)) }, ended: (pane) => pages.ended?.(own(pane)), shows: (panes) => pages.shows?.(() => new Map([...panes()].map(([pane, fails]) => [own(pane), fails]))), does: (pane, ...what) => pages.does(own(pane), ...what), gives: (pane, ...what) => pages.gives(own(pane), ...what), left: () => pages.left().map((page) => ({ ...page, pane: runtime.told?.(page.pane) ?? page.pane })) };
};

/** The Chromes of the person's own, and whom they let into one, likewise. */
export const chromesAs = (chromes: NonNullable<Host["chromes"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["chromes"]> => {
  const own = (pane: string): string => runtime.own?.(pane) ?? pane, told = (pane: string): string => runtime.told?.(pane) ?? pane;
  return {
    browsers: chromes.browsers,
    shown: () => chromes.shown().map((one) => ({ ...one, panes: one.panes.map(told) })), forbids: (id, pane) => chromes.forbids(id, own(pane)),
    asked(pane) { const asked = chromes.asked(own(pane)); return asked && { ...asked, pane }; },
    answers: (question, said) => chromes.answers(question, said), computers: () => chromes.computers(), begins: (...what) => chromes.begins(...what), extension: chromes.extension, offers: () => chromes.offers(), withdraws: (id) => chromes.withdraws(id), again: (id) => chromes.again(id), pauses: (id, on) => chromes.pauses(id, on), opens: (id, on) => chromes.opens(id, on), leaves: (id) => chromes.leaves(id),
  };
};

/** The tasks that agents hand to each other, likewise. One whose other pane is gone keeps the id it had. */
export const tasksAs = (tasks: NonNullable<Host["tasks"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["tasks"]> => {
  const own = (pane: string): string => runtime.own?.(pane) ?? pane;
  return { of: (pane) => tasks.of(own(pane)).map((task) => ({ ...task, pane: runtime.told?.(task.pane) ?? task.pane })), takeBack: (pane, task) => tasks.takeBack(own(pane), task) };
};

/** What a restart stopped, where the panes are told by other ids than the runtime has: one that went to another workspace. */
export const stoppedAs = (stopped: NonNullable<Host["stopped"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["stopped"]> => ({
  offers() {
    const all = stopped.offers();
    return all && { ...all, panes: all.panes.flatMap((one) => { const pane = runtime.told ? runtime.told(one.pane) : one.pane; return pane === undefined ? [] : [{ ...one, pane }]; }) };
  },
  async again(asked, access) {
    const ids = new Map(asked.panes.map((pane) => [runtime.own?.(pane) ?? pane, pane])), done = await stopped.again({ ...asked, panes: [...ids.keys()] }, access);
    return { panes: done.panes.map((one) => ({ ...one, pane: ids.get(one.pane) ?? one.pane })) };
  },
});
