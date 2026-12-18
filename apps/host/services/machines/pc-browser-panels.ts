/**
 * A paired PC's own browser panels, asked through this server (packages/protocol/browser-panel.ts). A PC added through
 * the relay or by its address runs its own Ovis, and its agents open their pages there, beside their panes. This
 * server keeps no panel for such a PC: its windows read that PC's list, a panel's control with its frames, close a
 * panel for a tab, and pass on the person's input and hand-back, through `/api/machines/<id>/browser-panels`, each
 * answered by that PC in its own words. A frame crosses only for a read a window makes while it shows the panel.
 * Opening or framing a page and the agent's side of a control stay on that PC, where its agents run.
 */
import { BROWSER_REFUSALS } from "../../../../packages/protocol/browser-panel.ts";
import { pairedPc, type Machine } from "../../../../packages/protocol/machines.ts";

/** Every route of a PC's panels this server passes on, as machine-routing.ts MACHINE_PROXY_PATH names them too. */
const PANEL = /^browser-panels(?:\/([A-Za-z0-9_-]{8,64})(?:\/control(?:\/(input|hand-back))?)?)?$/;

export interface PcPanelRequest {
  /** the route as the request log names it: never a panel's ID */
  readonly route: string;
  /** the person's side of a control: only a caller that may be the person is passed on (browser-routes.ts personCaller) */
  readonly person: boolean;
  /** a read of a control, whose frame a device that only watches is never sent */
  readonly control: boolean;
}

/**
 * What a request for `path` of a PC is, as a request for that PC's panels: null for any other path, `refused` for a
 * method this server does not pass on there.
 */
export function pcPanelRequest(path: string, method: string): PcPanelRequest | "refused" | null {
  const match = PANEL.exec(path);
  if (match === null) return null;
  const [, id, person] = match;
  const control = path.endsWith("/control");
  if (id === undefined) return method === "GET" ? { route: "browser-panels", person: false, control: false } : "refused";
  if (person !== undefined) return method === "POST" ? { route: `browser-panels/:id/control/${person}`, person: true, control: false } : "refused";
  if (control) return method === "GET" ? { route: "browser-panels/:id/control", person: false, control: true } : "refused";
  return method === "GET" || method === "DELETE" ? { route: "browser-panels/:id", person: false, control: false } : "refused";
}

/** Why this server does not pass a request on to a PC's panels; null when it does. */
export function pcPanelRefusal(asked: PcPanelRequest | "refused", machine: Pick<Machine, "kind"> | undefined, person: boolean): { code: string; message: string; status: number } | null {
  if (asked === "refused") return { code: "method_not_allowed", message: "A PC's own panels are read, closed and taken over from here; its agents open and drive them there.", status: 405 };
  // a PC not found is that PC's own forward's to say (machine_offline), as for every route of a PC
  if (machine !== undefined && !pairedPc(machine)) return { code: "browser_pc_unsupported", ...BROWSER_REFUSALS.browser_pc_unsupported };
  if (asked.person && !person) return { code: "browser_control_person_only", ...BROWSER_REFUSALS.browser_control_person_only };
  return null;
}
