import type { ControlState } from "./browser-control.ts";
import type { FapTerminalTarget } from "./fap-terminal.ts";

export const FAP_VIEWS_PATH = "/api/fap/views";
export const VIEW_LIMIT = 4;
export const VIEW_LEASE_MS = 15_000;

/** Only references cross FAP. Display media and the publisher's grant stay outside the thread. */
export interface WorkerViews {
  browser_ref?: { provider: "ovis"; instance_id: string; panel_id: string; control_id: string };
  desktop_ref?: { provider: "ovis"; share_id: string };
  artifact_ref?: { provider: "ovis"; task_id: string };
}

export interface ViewIdentity {
  bootId: string;
  hostId: string;
  thread: string;
}

export interface ViewSnapshot extends WorkerViews {
  name?: string;
  terminal: FapTerminalTarget | null;
  report?: { summary: string; artifacts: readonly string[] };
  preview?: boolean;
  local: boolean;
}

export interface BrowserSnapshot {
  state: ControlState;
}

export interface DisplayMessage {
  peer: string;
  sdp: string;
}
