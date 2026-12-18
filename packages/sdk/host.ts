import { createHostHttp, type HostHttpOptions } from "./host-http.ts";
import { createSettingsRequests } from "./host-settings.ts";
import { createAccessRequests } from "./host-access.ts";
import { createMachinesRequests } from "./host-machines.ts";
import { createPanesRequests } from "./host-panes.ts";
import { createFilesRequests } from "./host-files.ts";
import { createWorkspacesRequests } from "./host-workspaces.ts";
import { browserRequests } from "./browser-requests.ts";
import { machinePath } from "../protocol/machines.ts";

export type { OvisTransport } from "./transport.ts";
export { ApiError, routeMissing, createHostHttp, type HostHttpOptions } from "./host-http.ts";
export { rosterPath } from "./roster.ts";
export { PreferencesConflictError } from "./host-settings.ts";
export { conversationUrl, type ConversationPage } from "./session-requests.ts";
export type { PushRegistration, TailscaleServed, RelayOffer, RelayCode, HealthInfo } from "./host-access.ts";
export type { SshCandidate, TailnetPc, AccountPcEntry, AccountPcSignLine, AccountPcState } from "./host-machines.ts";
export type { PaneTextPoint } from "./host-panes.ts";
export type { RepoDiffQuery, PullRequestTarget } from "./host-files.ts";

/** The host-level API accepts machine IDs on the operations that can target a connected PC. */
export function createHostClient(options: HostHttpOptions) {
  const http = createHostHttp(options);
  return {
    http,
    settings: createSettingsRequests(http),
    access: createAccessRequests(http),
    machines: createMachinesRequests(http),
    panes: createPanesRequests(http),
    files: createFilesRequests(http),
    workspaces: createWorkspacesRequests(http),
    browser: browserRequests(http.getJson),
    /** the browser panels a paired PC's own Ovis keeps (relay, address), asked through this server in that PC's own words */
    pcBrowser: (machineId: string) => browserRequests(http.getJson, machinePath(machineId, "browser-panels")),
  };
}
