import type { Runtime } from "../../../next/server/runtime.ts";
import { omoCrowded, omoHeldRecord } from "../agents/omo/omo.ts";

/** The same runtime, which also says what a pane's OmO is proven to hold. */
export const proving = (own: Runtime): Runtime => ({ ...own, running: async (pane) => { const running = await own.running(pane); return { ...running, held: () => omoHeldRecord(running.folder, running.processes), crowded: () => omoCrowded(running.folder, running.processes) }; } });
