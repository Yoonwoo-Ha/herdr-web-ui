import type { Pc } from "../protocol/v1.ts";
import type { PcView } from "./pc.ts";
import { oldName, recall } from "./remember.ts";

/**
 * A runtime that is started anew gives the ids of its panes out again. What this device keeps by a pane is worth
 * something only for the run it was kept in, and the old client writes down of which run all of that is
 * (apps/web/src/lib/paneLifetime.ts). Both clients go by it, for what one of them keeps the other shows.
 */
export const RUN = "ovis:pane-lifetime:", RUNTIME = "ovis:next-runtime:";
export const runOf = ({ entities }: PcView): string | undefined => (entities.get("pc") as Pc | undefined)?.run;
/** The one that what is kept of the panes at `address` is of. */
export const keptRun = (address: string, key = RUN): string | undefined => recall(key + oldName(address)) ?? undefined;
/** Whether that is `run`. */
export const fits = (address: string, run: string | undefined): boolean => run !== undefined && keptRun(address) === run;
/** Whether its panes got their ids anew since `run`; not while either is not known. */
export const isAnother = (pc: PcView, run: string | undefined): boolean => { const now = runOf(pc); return run !== undefined && now !== undefined && now !== run; };
