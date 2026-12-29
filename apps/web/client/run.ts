import type { Pc } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { oldName, recall } from "./remember.ts";

/**
 * A runtime that is started anew gives the ids of its panes out again. What this device keeps by a pane is worth
 * something only for the run it was kept in, and the old client writes down of which run all of that is
 * (apps/web/src/lib/paneLifetime.ts). Both clients go by it, for what one of them keeps the other shows.
 */
export const RUN = "ovis:pane-lifetime:", RUNTIME = "ovis:next-runtime:";
export const runOf = ({ entities }: PcView): string | undefined => (entities.get("pc") as Pc | undefined)?.run;
/** In which count its ids are: in another one they may be those of others. herdr counts from the first again with each run, and where that is not known nobody can tell; herdr-core goes on from where it was, also over a new start. */
export const countOf = (pc: PcView): string | undefined => (pc.entities.get("pc") as Pc | undefined)?.runtime === "herdr-core" ? "herdr-core" : runOf(pc);
/** The one that what is kept of the panes at `address` is of. */
export const keptRun = (address: string, key = RUN): string | undefined => recall(key + oldName(address)) ?? undefined;
/** Where a note on a changed line is kept while it is written: by its run too, or it would stand in a later pane of that id. Without one it is of the first that the PC tells of. */
export const noteOf = (address: string, pane: string, run?: string): string => `note:${address}|${pane}${run === undefined ? "" : `|run ${run}`}`;
/** Whether that is `run`. */
export const fits = (address: string, run: string | undefined): boolean => run !== undefined && keptRun(address) === run;
/** Whether its panes got their ids anew since `run`; not while either is not known. */
export const isAnother = (pc: PcView, run: string | undefined): boolean => { const now = runOf(pc); return run !== undefined && now !== undefined && now !== run; };
