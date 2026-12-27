import { join } from "node:path";
import { core } from "../../../next/server/core.ts";
import { herdr } from "../../../next/server/herdr.ts";
import { createNext, type Host, type Next } from "../../../next/server/index.ts";
import type { Runtime } from "../../../next/server/runtime.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { stateDirNames } from "../platform/update-state.ts";
import { coreSocketPath, hcMachine, openingEnv, runtime } from "./runtime.ts";

/** The new Ovis (next/) on the runtime this server runs on, or on the machine of this PC's core that it stands for (machine-entry.ts). `lost`: when this server heard last that the programs of the core's terminals ended all at once. */
export function nextOvis(stateDir: string, { lost, ...given }: Omit<Host, "kept"> & { lost?: () => number }): Next {
  // an install may have a second folder, under the name before this one
  const machine = hcMachine(), host: Host = { ...given, kept: Object.values(stateDirNames(process.env)) };
  // the accounts signed in to here are not that machine's
  if (machine) return createNext(core(coreSocketPath(), undefined, machine), stateDir, { ...host, usage: () => false });
  const own = runtime() === "herdr-core" ? core(coreSocketPath(), openingEnv, null, lost) : herdr(dialAddress(herdrSocketPath()), undefined, undefined, join(stateDir, "next-moved.json"), join(stateDir, "next-ended.json"));
  // today's Ovis knows a pane that went to another workspace by the id herdr gave it there
  const now = (pane: string): string => own.own?.(pane) ?? pane, { counts, stopped } = host;
  return createNext(own, stateDir, { ...host, muted: (pane, pc) => host.muted(pc === undefined ? now(pane) : pane, pc), finish: (pane) => host.finish(now(pane)), typed: (pane) => host.typed(now(pane)), seen: (pane) => host.seen(now(pane)), ...host.starter && { starter: (pane) => { const by = host.starter?.(now(pane)); return by === undefined || !own.told ? by : own.told(by); } }, ...host.context && { context: (pane) => host.context?.(now(pane)) }, ...host.plan && { plan: (pane) => host.plan?.(now(pane)) }, ...host.page && { page: (pane) => host.page?.(now(pane)) }, ...host.handed && { handed: (pane) => host.handed?.(now(pane)) }, ...host.plan && { plan: (pane) => host.plan?.(now(pane)) }, ...host.pages && { pages: { ...host.pages, of: (pane) => host.pages!.of(now(pane)), does: (pane, deed) => host.pages!.does(now(pane), deed), left: () => host.pages!.left().map((page) => ({ ...page, pane: own.told?.(page.pane) ?? page.pane })) } }, ...counts && { counts: { ...counts, answering: (pane) => counts.answering(now(pane)) } }, ...stopped && { stopped: stoppedAs(stopped, own) } });
}

/** The pages beside the panes, where these are told by other ids than the runtime has. */
export const pagesAs = (pages: NonNullable<Host["pages"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["pages"]> => {
  const own = (pane: string): string => runtime.own?.(pane) ?? pane;
  return { ...pages, of: (pane) => pages.of(own(pane)), does: (pane, ...what) => pages.does(own(pane), ...what), left: () => pages.left().map((page) => ({ ...page, pane: runtime.told?.(page.pane) ?? page.pane })) };
};

/** What a restart stopped, where the panes are told by other ids than the runtime has: one that went to another workspace. */
export const stoppedAs = (stopped: NonNullable<Host["stopped"]>, runtime: Pick<Runtime, "own" | "told">): NonNullable<Host["stopped"]> => ({
  offers() {
    const all = stopped.offers();
    return all && { ...all, panes: all.panes.flatMap((one) => { const pane = runtime.told ? runtime.told(one.pane) : one.pane; return pane === undefined ? [] : [{ ...one, pane }]; }) };
  },
  async again(asked) {
    const ids = new Map(asked.panes.map((pane) => [runtime.own?.(pane) ?? pane, pane])), done = await stopped.again({ ...asked, panes: [...ids.keys()] });
    return { panes: done.panes.map((one) => ({ ...one, pane: ids.get(one.pane) ?? one.pane })) };
  },
});
