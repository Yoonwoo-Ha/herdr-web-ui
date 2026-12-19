import type { HerdrKeys } from "./herdr-keys.ts";
import type { SignInMethod } from "./account-devices-api.ts";
export type { BackgroundTaskStart, NativeTask, TaskAssignRequest } from "./native-task.ts";
export type { PcLinks } from "./pc-links.ts";
export type { FapTerminalQuery, FapTerminalResult, FapTerminalTarget } from "./fap-terminal.ts";
/**
 * Ovis's own HTTP/WebSocket contract, shared by the Bun server and the React client.
 *
 * The runtime's wire types (panes, tabs, workspaces, agents, the session snapshot)
 * are Ovis's own, in ./runtime-api.ts, and re-exported below. Legacy herdr's are
 * generated from its schema into apps/host/herdr/legacy/herdr-api.generated.ts and
 * checked against them there, apart from the optional selection nonce Ovis adds to agent sessions.
 *
 * HTTP responses and successful WebSocket handshakes carry X-Request-Id, a fresh
 * server UUID. A client's optional X-Request-Id (1-64 ASCII letters, digits, dot,
 * underscore or hyphen) is correlation data only, never the response's identity.
 * Same-origin API calls generate a client UUID unless explicitly supplied.
 * X-Content-Type-Options: nosniff and Referrer-Policy: no-referrer are absent-only
 * defaults; route CSP, framing, MIME, caching and compression policies still win.
 */

export type {
  AgentInfo,
  AgentSessionInfo,
  AgentStatus,
  PaneInfo,
  PaneLayoutPane,
  PaneLayoutRect,
  PaneLayoutSnapshot,
  PaneReadResult,
  PaneScrollInfo,
  ReadFormat,
  ReadSource,
  TabInfo,
  WorkspaceInfo,
} from "./runtime-api.ts";

/** POST /api/account/move, from the PC's own window. Prepare persists intent before the window lists the PC. */
export interface AccountMoveRequest {
  readonly into: string;
  readonly stage?: "prepare" | "cancel";
  readonly provider?: SignInMethod;
  /** an automatic move names the account it saw gone: it moves the PC out of that account alone */
  readonly from?: string;
}
export type AccountMoveAnswer =
  | { readonly state: "prepare"; readonly pc: { readonly server_id: string; readonly public_key: string; readonly relay: string; readonly name?: string } }
  | { readonly state: "moved" | "sign_in"; readonly account: string }
  | AccountMoveAborted
  | { readonly state: "pending" };

export interface AccountMoveAborted {
  readonly state: "aborted";
  readonly account: string;
  readonly reason: "cancelled" | "relay_limit" | "list_account" | "listing_changed" | "binding_changed";
}

/** GET /api/account/move, from the PC's own window. */
export interface AccountMoveStatus {
  readonly into: string | null;
  readonly aborted?: AccountMoveAborted;
}

import type { AgentStatus, PaneInfo, SessionSnapshot as HerdrSnapshot, TabInfo, WorkspaceInfo, WorkspaceWorktreeInfo } from "./runtime-api.ts";

/** GET /api/herdr-ui: the herdr client preferences of the PC serving the web UI, never the rest of its config. */
export interface HerdrUiConfig {
  copy_on_select: boolean;
  /** its `[keys]` prefix bindings the app can run (packages/protocol/herdr-keys.ts); absent from an older server */
  keys?: HerdrKeys;
}

/**
 * A workspace's checkout as herdr reports it. herdr-core adds `git_id`, the identity of the checkout's
 * git folder this row was drawn with: Delete worktree checkout… sends it back, so a checkout added
 * again at the same path since is refused rather than deleted. Absent on herdr and older servers.
 */
export type HerdrWorkspaceWorktree = WorkspaceWorktreeInfo & { git_id?: string };
export type HerdrWorkspace = Omit<WorkspaceInfo, "worktree"> & { worktree?: HerdrWorkspaceWorktree | null };
export type HerdrTab = TabInfo;
/** What a request filled of the model's context, in tokens; `window` is null when nothing says it. */
export type PaneContext = { used: number; window: number | null };

/**
 * `background_tasks`: an OmO pane's `task` children, a Claude Code or OpenCode pane's subagents and background commands, or an agy or grok pane's background tasks, still running, counted by the server; absent when none.
 * `background_wait`: the pane is at rest while work its turn started still runs, and the turn goes on when it ends (apps/host/panes/background-wait.ts); absent when not.
 * `turn_failed`: the pane is at rest (`idle`) because its last turn ended in a failure the agent's own records name (Claude Code, Codex, OmO, GJC, Letta), until it works, asks or answers again; absent when not, and for an agent that records none. The status stays `idle`, so a client that does not know the field draws what it drew.
 * `plan`: how far the pane's agent's task list or checklist has progressed; absent when it keeps none.
 * `context`: how much of its context a Claude Code or Codex pane's last request filled, read from its transcript as the chat's ring reads it; absent before one reports it.
 *
 * What herdr-core (packages/hc/snapshot.ts) reports about the terminal, each absent where it
 * reported nothing (and always on herdr's TUI runtime):
 * `parent_pane_id`: the pane of the terminal that started this one (hc's `parent`), when that pane is shown.
 * `own_tab`: the pane is in a tab of its own terminal (in Other terminals, or a helper's under its
 * parent's tab), which herdr-core does not split.
 * `agent_kind`, `agent_message`, `agent_progress`: the program's own OSC 7501 report: what a blocked
 * agent waits for (`permission`, `question`, `auth`), its message in its own words (never
 * translated), and how far it is, 0 to 100.
 */
/** The core's own status and the source machine's epoch time when it last changed. */
export interface CoreStatusTime { state: AgentStatus; status_ms: number }

export type HerdrPane = PaneInfo & {
  core_status_time?: CoreStatusTime;
  /** Latest verified Copilot UI activity sample, for badges only. */
  copilot_processing?: boolean;
  background_tasks?: number; background_wait?: true | undefined; turn_failed?: true; plan?: PlanSummary; context?: PaneContext;
  parent_pane_id?: string;
  own_tab?: true;
  agent_kind?: string;
  agent_message?: string;
  agent_progress?: number;
  /**
   * herdr-core only: the terminal's own grid. Its layout rects are shares of a fixed area there
   * (packages/hc/layout-doc.ts), not cells, so an attach that must not resize the terminal
   * (an observer, a chat lens) starts at this size instead.
   */
  grid?: { cols: number; rows: number };
  /** This bridge's counter of transitions into displayed DONE, scoped by finish_epoch. */
  finish_id?: number;
  /**
   * When the hub server last saw this agent's state change, in its own clock (ms since the epoch,
   * apps/host/panes/agent-changes.ts). One clock for every PC, so rows of different PCs compare; absent until
   * a change is seen, and from older servers.
   */
  changed_at?: number;
};
/** This PC's core confirmed that programs stop at the last logout. */
export interface LogoutWarning { linger_user: string | null }

/** Missing finish fields on an older bridge mean no finish can be acknowledged here. */
export type SessionSnapshot = Omit<HerdrSnapshot, "panes" | "workspaces"> & {
  panes: HerdrPane[];
  workspaces: HerdrWorkspace[];
  logout_warning?: LogoutWarning;
  /** Random per bridge start and observed herdr socket/marker replacement, independently per PC. */
  finish_epoch?: string | undefined;
  /**
   * An opaque digest of the herdr this snapshot was read from (apps/host/panes/finishes.ts): the same across
   * server restarts, new once herdr itself is replaced and gives its pane IDs out again. Absent when
   * the read could not prove one herdr, and from older servers. A browser keeps each pane's drafts
   * and lens for the lifetime they were made in (apps/web/src/lib/paneLifetime.ts).
   */
  herdr_lifetime?: string;
  /**
   * Workspace-order evidence of the server that read this snapshot (apps/host/platform/order-sequence.ts):
   * `order_epoch` is that server's `web_ui.boot_id`, and `read_seq` the number of workspace moves
   * it had confirmed when this read started. Both or neither; a snapshot without them comes from an
   * older server. Relays, caches and status patches carry the pair unchanged and never make one.
   */
  order_epoch?: string;
  read_seq?: number;
};
export type { WorkspaceMoved } from "./workspace-lifecycle.ts";

export type { DevicePairedEvent, DevicePairedSeenEvent, DeviceRemovedEvent, PairingIntent, RelayPairingRequest, RelayPairingsEvent, RemotePairingRequest, RemotePairingsEvent, PendingKey, PendingRedemptionsEvent, Machine, MachineEvent, MachineRoster, PaneTarget, SetupJob, SetupRequest, SetupAction, BridgeIdentity, BridgeHealth } from "./machines.ts";

/** Machine API (same token gate; mutations require X-Herdr-Machine: 1 + same origin)
 * GET /api/health?scope=bridge -> BridgeHealth, never waits for herdr (a driving owner is told herdr_runtime too)
 * GET /api/bridge -> authenticated BridgeIdentity (socket + runtime compatibility)
 * GET /api/bridge?discover=herdr -> owner/bridge-token only; also found_herdr_sessions on this account.
 * SetupRequest.own_ovis chooses a registered Ovis by socket identity, reverified over SSH each time;
 * mutually exclusive with herdr_socket/start_new_herdr. choose_herdr offers found_ovis beside sessions.
 * Machine/SetupJob.runtime names the verified runtime (herdr or herdr-core); absent until known.
 * GET /api/machines -> MachineRoster { machines: Machine[] }; GET /api/machines/events -> MachineEvent SSE
 *   `actions=` (MACHINE_ACTIONS_QUERY) names the actions the client words; an action it did not name, or every one past
 *   0.5.15's when it names none, comes as `action_required: null`, the PC then read by its state and `error` alone. A POST
 *   answering with one PC row (account open, address, relay, tailnet) takes the list as its body's `actions`.
 * GET /api/machines?verify_source_boot=:id -> MachineRoster with verified_source_boot { machine_id, boot_id }:
 *   the boot id of the server behind that PC, asked for during this request (the local one directly,
 *   a remote one by the manager's authenticated GET /api/health over its connection), never a cached
 *   answer. 400 for an empty or repeated query, 404 for an unknown PC, 503 source_unverified when no
 *   fresh proof came (failed, superseded, or a call already running when the request came), and 503
 *   with Retry-After: 1 when that PC's last health call started under a second ago. The manager runs
 *   at most one such call per PC at a time and starts them at least 1000 ms apart: that, not the
 *   client's coalescing or the 15 s deadline, is what bounds the load on a remote PC. The browser asks
 *   only after a workspace move's receipt when a roster names another epoch (apps/web/src/lib/workspaceOrder.ts).
 *   An older server ignores the query and sends no verified_source_boot, which proves nothing.
 * Machine action_required=connect: a saved herdr PC awaits explicit POST /api/machines/setup before SSH.
 * Connection permission survives successful setup; installation/startup approval remains separate.
 * SetupJob/Machine action_required=bridge_conflict: align app versions, then retry setup without update_remote.
 * POST /api/machines/setup -> SetupJob; GET/POST/DELETE /api/machines/setup/:job_id
 * PATCH /api/machines/:id { name?, enabled? }; DELETE /api/machines/:id
 * /api/machines/:id/{session,agents,pane/*,workspace/*} -> existing target-local API
 * /ws?machine_id=:id -> immutable target, unchanged role + output ACK protocol
 * Legacy paths and missing machine IDs continue to mean local.
 */

/** HTTP API
 *  GET    /api/health                    -> { ok: true, herdr: HerdrIdentity (packages/protocol/machines.ts; terminal_attach false on a
 *                                          Windows herdr and on a bridge that cannot run the PTY sidecar; terminal_mirror: its
 *                                          terminal lens is the pane's screen, repainted; /api/bridge tells the same herdr), auth: HealthAuth,
 *                                          web_ui: { boot_id: string, revision: string | null, server_id?: string (its relay ID,
 *                                          authenticated only, where it has one: Machine.server_id) },
 *                                          version?: string (this server's own version, package.json's, which the compiled
 *                                          binary carries from its build; authenticated only),
 *                                          security?: SecuritySummary (authenticated only, no-store),
 *                                          herdr_core?: HerdrCoreFacts (packages/protocol/machines.ts; authenticated only, absent until
 *                                          the server's first look for hc has ended), herdr_runtime?: HerdrRuntimeFacts (a driving owner
 *                                          only: which runtime this server serves and what Settings may switch it to),
 *                                          account_devices?: { unlinked: { id, label }[], own_word: { id, label }[] } (a driving
 *                                          owner only) } (boot_id: this server
 *                                          lifetime's id, the supervisor's when managed; older servers sent null unmanaged)
 *  GET    /api/session                   -> { snapshot: SessionSnapshot }
 *  POST   /api/runtime                   -> 202 { accepted: true }; body { runtime: "herdr" | "herdr-core" }, X-Herdr-Update: 1,
 *         a driving owner only (not watch, not an open install's stranger): saves the choice (runtime-<port>.json) and has
 *         the launcher restart the server on it (apps/host/herdr-core/runtime-choice.ts); 409 runtime_locked (the desktop app,
 *         OVIS_RUNTIME, no launcher, the OS), runtime_unavailable (this PC lacks it, or serves it already), runtime_switching
 *  GET    /api/herdr-ui                  -> HerdrUiConfig (this server PC's herdr [ui] copy_on_select and
 *         [keys] prefix bindings, for local and remote panes alike), no-store
 *  GET    /api/ghostty-config[?path=]    -> GhosttyConfigRead (ghostty-config.ts: this server PC's Ghostty config at
 *         path, absolute or ~/, else where Ghostty looks, with its includes and theme; the keys Ovis can take, the
 *         others by name only), no-store; 404 ghostty_config_missing (+ paths), 400 invalid_path, 403 read_only (watch)
 *  GET    /api/access                    -> RemoteAccess (how a phone can reach this server: what
 *         Tailscale on this PC already serves, or the command to run), no-store
 *  POST   /api/access/tailscale/serve    -> RemoteAccess once Tailscale serves this server (runs `tailscale serve --bg
 *         --https=<first free allowed port> http://127.0.0.1:<port>` unless it serves it already), no-store; this PC's own
 *         window only (403 local_required before anything runs), x-herdr-machine: 1. 409 tailscale_owner_unknown (this
 *         PC's Tailscale login is not known: nothing runs) / tailscale_missing /
 *         tailscale_not_running / tailscale_no_port / tailscale_serve_refused (operator: true on Linux when the refusal
 *         is for want of operator rights); the CLI's words go to the server log only
 *  POST   /api/access/tailscale/open     -> 204 once the Tailscale app is opened on this PC (macOS, Windows); this PC's own
 *         window only (403 local_required), x-herdr-machine: 1. 409 tailscale_app_unavailable (Linux, or no app)
 *  GET    /api/portal                    -> PortalStatus (an optional public HTTPS address through
 *         Portal, apps/host/services/access/portal.ts), no-store
 *  POST   /api/portal/start              -> 202 { accepted: true }; body { relay, auth? } (PortalAuth: who may
 *         open the address; unset, only the app's own token or a paired device); 400 invalid_relay /
 *         invalid_portal_auth, 409 token_required / serve_only / portal_busy / portal_state_in_use /
 *         portal_unsupported
 *  POST   /api/portal/stop               -> 202 { accepted: true }; 409 portal_unsupported
 *  POST   /api/portal/invite             -> PortalInvite, no-store; body { name, days }: a private link for `name`
 *         that lasts 1, 7, 30 or 90 days, issued while Portal runs with the private-link sign-in. 400
 *         invalid_invite / invite_name_not_listed, 409 portal_not_credential, 502 portal_invite_failed
 *         Portal POSTs require X-Herdr-Update: 1 and same-origin, like the update POSTs:
 *         403 invalid_portal_request (or invalid_origin from the outer origin gate), and 403 owner_only to a
 *         visitor Portal's own sign-in let in (see Access).
 *         Unsupported methods/actions get 405 method_not_allowed; a watch-only device gets
 *         403 read_only. Startup holds HTTP/WS requests until leftover Portal cleanup completes;
 *         unreadable saved state or unverifiable cleanup fails closed with 500 internal_error.
 *  GET    /api/relay                     -> RelayStatus, no-store; also included in authenticated
 *         /api/health and /api/access answers.
 *  GET    /api/relay/usage               -> RelayUsage, no-store: what this PC sent and received through the relay,
 *         as the PC itself counted it. To the bridge token too, by GET alone, so another PC's app reads it as
 *         /api/machines/:machine_id/relay/usage.
 *  POST   /api/relay/start               -> RelayStatus; closes an ungated tokenless device gate first
 *  POST   /api/relay/stop                -> RelayStatus; closes sessions with shutdown and WS 1001
 *  POST   /api/relay/offer               -> { url, expires_at }; an offer carrying the active one-time pairing code
 *         (the one Devices shows, else a new one, which replaces the code of the header that follows: no other
 *         offer carries that one); with x-ovis-no-account-only: 1, a code of its own made only
 *         while the PC is in no account (409 in_account otherwise) and an account is named for it (409
 *         no_account_named otherwise: RelayStatus.account_named), ended when the PC joins one; a device that
 *         pairs with that code through the relay waits to link (docs/relay.md, "Who gets in"):
 *         403 link_required for all but its account status and its link, gone after 30 s; 409 relay_off
 *         while off, relay_offline in error. With x-ovis-expect-account: <account id> (on POST /api/relay/code
 *         too), such a code made for that account, whose waiting devices are taken into it alone, answered
 *         with AccountPairing beside the fields above; the offer carries the code pending for the same account,
 *         else one of its own; 400 invalid_account, 409 in_account (docs/relay.md, "Who gets in").
 *         Either kind of code is made only with an account service (409 account_service_off), its offer carries
 *         `admission: 1`, and a link while it lives needs the account's admission (docs/relay.md, "Who gets in")
 *  POST   /api/relay/offer/keep          -> AccountPairingState; JSON { id }: such a code read by its pairing.id;
 *         400 invalid_body without one
 *  POST   /api/relay/link                -> { url, window_id }; a pairing link without a code, for pairing by comparing
 *         digits (docs/relay.md); 409 relay_off while off
 *  POST   /api/relay/link/close          -> { ok: true }; ends the current window and declines its comparisons.
 *         `x-ovis-pairing-window: <window_id>` closes only that window. A stale ID does nothing.
 *         `x-ovis-pairing-window: current` explicitly stops waiting. Both take precedence over the legacy
 *         `x-ovis-window` ID, which the desktop app overwrites with its launch secret. With neither header,
 *         the current window closes. From this PC only (403 through the relay).
 *         500 internal_error when the saved window could not be cleared (closed until a restart)
 *  POST   /api/relay/pairing             -> { ok: true }; JSON { id, decision: "approve" | "decline" } for a phone
 *         waiting with the same digits (`relay-pairings` on /api/machines/events); 400 invalid_relay_pairing,
 *         404 relay_pairing_gone once it left, was decided or ran out of time
 *  POST   /api/relay/direct              -> RelayStatus; JSON { on: boolean }: direct connections on this PC's
 *         networks while the relay is on (off unless turned on; off ends every direct session); 400 invalid_relay_direct, 409 direct_unavailable on a server without them
 *  POST   /api/relay/reset-identity      -> RelayStatus; revokes relay devices and reconnects if enabled
 *         Relay mutations require drive role, same origin and X-Herdr-Update: 1, and a direct connection
 *         (403 local_required over the relay); a Portal visitor gets 403 owner_only (see Access).
 *         Serve-only installs refuse relay start.
 *  GET    /api/updates                   -> UpdateStatus (packages/protocol/update.ts), no-store; to the bridge
 *         token (which cannot read /api/access) also `port` and `serving_url`, where it answers
 *  POST   /api/updates/check             -> 202 { accepted: true }
 *  POST   /api/updates/install           -> 202 { accepted: true, install_id }; UpdateInstallRequest JSON body
 *  POST   /api/updates/cancel            -> 202 { accepted: true }; { install_id } JSON body, as the install's 202 gave it: stops that
 *                                            install only, while it checks or builds (install_cancellable); 400 invalid_update_cancel,
 *                                            409 update_restart_required, or 409 update_not_cancellable alike for a wrong or expired
 *                                            install_id and for no update running (supervisor IPC: update-cancel-v2)
 *                                            (the bridge token may cancel only an install it asked for, by the install_id its
 *                                            202 gave: never another device's, nor one the PC's own Settings started)
 *         (at most 1 KiB): 400 invalid_update_install for a missing or malformed revision,
 *         409 update_restart_required where the supervisor does not advertise
 *         revision_bound_install, 409 update_offer_changed when the offer is no longer that
 *         revision. A release that moves after the 202 ends in UpdateStatus.error_code.
 *         Update POSTs require X-Herdr-Update: 1, same-origin browser requests,
 *         and the usual token gate. Managed starts only; status is polled during restart.
 *  POST   /api/connection-diagnostics    -> 204; ClientConnectionTrace, metadata only, same-origin
 *         and authenticated (watch devices included). 400 invalid_trace, 408 trace_timeout (the
 *         body took over 10 s to arrive), 413 trace_too_large, 429 trace_rate_limited. At most 16
 *         events and 8192 bytes; never input or credentials.
 *  GET    /api/telemetry                 -> TelemetryStatus (packages/protocol/telemetry.ts), no-store
 *  POST   /api/telemetry                 -> TelemetryStatus; TelemetryChange (packages/protocol/telemetry.ts):
 *         { enabled?, notice_seen?: true, notice_version?, settings? }. A notice acknowledgement
 *         requires the current NOTICE_VERSION. X-Herdr-Update: 1 and same-origin.
 *         404 from a server that sends no telemetry.
 *  GET    /api/agents                    -> { agents: AgentKind[] } (herdr's agent manifests: the
 *         kinds `agent.start` accepts, plus omo, gjc, dsh-tui and cmd when they are on this server's PATH,
 *         each with `installed`: whether its command is on this server's PATH; for the
 *         new-session dialog)
 *  GET    /api/agent-catalog             -> AgentCatalogResponse (packages/protocol/agent-catalog.ts: every agent
 *         Ovis can install, with this PC's platform's official commands and whether each is
 *         installed here, at which version, read from its version flag's stdout when the flag exits
 *         0 (5 s limit, longer where the entry sets detect.version_timeout_ms; kept until the
 *         executable file changes; a flag that fails, version_error "failed", or hangs, "timeout", is
 *         asked again after a minute, and such an agent does not run: agentRuns). Installed
 *         Antigravity may report state.auth_mode "gemini-api-key" from its settings. Read only,
 *         no-store; a watch device may read it. `providers` (below) controls `sign_in.provider`,
 *         which is null for providers the client does not know. A remote PC
 *         from before the endpoint answers 404 through /api/machines/<id>/agent-catalog)
 *  POST   /api/agent-catalog/install { agent, alternative? } -> { pane_id, workspace_id, command,
 *         shell } (opens a tab and types that agent's official command for this PC's platform into its
 *         shell: the catalog's primary, or alternatives[alternative]; the request never carries a
 *         command. 400 unknown_agent / invalid_alternative / unknown_field (any other field); 409
 *         no_install_command, command_refused, shell_mismatch (Windows: the method's shell is not the
 *         tab's), shell_unknown (Windows: herdr names no PowerShell or cmd.exe in the tab within 10 s);
 *         both type nothing and close the tab, as any failure after the tab opened does;
 *         install_running (one install per agent per PC while its installer runs in its tab: until
 *         the tab is back at its shell, the tab closes, no installer was seen within 2 min, or 30
 *         min pass; finding the agent installed does not end it), platform_unsupported).
 *         Mutation: a watch device gets 403 read_only; another PC's goes through the PC proxy
 *  GET    /api/integrations              -> IntegrationsResponse (herdr's `integration.list`, in
 *         herdr's order; read only: nothing here installs or removes one, Settings shows the
 *         `herdr integration install` command instead)
 *  GET    /api/plugins/actions           -> PluginActionsResponse (plugin.list + plugin.action.list:
 *         every installed plugin with its enabled state and the manifest actions this PC's
 *         platform can run; herdr lists a disabled plugin's actions too, and refuses to run them)
 *  POST   /api/plugin/action { plugin_id, action_id, pane_id? } -> PluginActionResult
 *         (plugin.action.invoke. With pane_id the action gets that pane's whole context: herdr
 *         fills a field the caller left out from its OWN focus, not from the pane named, so what
 *         the pane does not have (an agent, a git checkout, a cwd) goes as empty strings, never
 *         left out. Without pane_id herdr uses its focus throughout. herdr answers as soon as the
 *         command started, so the server waits a few seconds for its log entry: `running` means it
 *         had not ended by then, and the GET below says how it ended. A failed command is a 200
 *         with status `failed`; a refused invoke is herdr's own error: plugin_not_found,
 *         plugin_action_not_found, plugin_disabled, platform_unsupported)
 *  GET    /api/plugin/action?plugin_id=&log_id= -> PluginActionResult (plugin.log.list: where the
 *         run a POST answered `running` for stands now; `log_id` is that answer's. 404
 *         plugin_log_not_found once herdr's log no longer holds it)
 *  GET    /api/sessions/history?workspace_id=&agent=&pane_id= -> SessionHistoryResponse (earlier
 *         sessions of one agent in the workspace's folder, newest first, from the agent's own store;
 *         at most 50. First messages are prompt text: a watch-only device gets 403 read_only. 400
 *         missing_workspace_id / invalid_agent / invalid_pane_id / pane_not_in_workspace, 404
 *         workspace_not_found, 409 no_folder. Claude with `pane_id`: the store of that pane's Claude,
 *         each row's resume carrying its `source`; 409 claude_store_unknown when it cannot be told)
 *  POST   /api/sessions/resume  SessionResumeRequest -> SessionResumeResponse (a listed Claude
 *         session started in the store it was listed from, or the workspace's pane that already
 *         shows it on that store. 403 read_only; 400 invalid_agent / invalid_session_id /
 *         invalid_store_key / pane_not_in_workspace; 404 workspace_not_found / session_not_found;
 *         409 stale_source / claude_store_unknown / launch_unsupported / no_folder, each before any
 *         tab is made)
 *  GET    /api/pane/read?pane_id=&source=&format=&lines=  -> { read: PaneReadResult }
 *         (pane.read. `lines` is herdr's uint32: an integer from 0 to 4294967295 written in
 *         plain decimal digits (leading zeros allowed). Left out it is left out of the RPC, and 0
 *         is sent as 0: herdr decides what either reads, the server adds no default or cap. Any
 *         other spelling (blank, signed, fractional such as 0.99999999999999999, exponent such
 *         as 1e3, non-finite) or a larger value is 400 invalid_lines before any RPC, whatever the
 *         pane; 400 missing_pane_id / invalid_source / invalid_format; an unknown pane is herdr's
 *         pane_not_found)
 *  GET    /api/pane/scroll?pane_id=      -> { scroll: PaneScrollInfo | null } (where the
 *         viewport sits: its top row in the history is max_offset_from_bottom - offset_from_bottom)
 *  POST   /api/pane/scroll { pane_id, offset_from_bottom } -> { scroll } (pane.scroll; herdr
 *         redraws every attached terminal)
 *  POST   /api/pane/find -> PaneFindResponse; PaneFindRequest searches literal text in herdr's
 *         stored history and scrolls the shared viewport to the match, unless jump:false only
 *         reads the native match window. No copy mode is entered. The answer includes at most
 *         1024 matches around the current result and the shared scroll position; total is exact.
 *         A previous match is reused only while content_revision still matches; 409 stale_content
 *         means output or the viewport changed during the read, so the user can search again.
 *  GET    /api/pane/selection?pane_id=&anchor_row=&anchor_col=&cursor_row=&cursor_col=
 *         -> { text } (pane.selection.read: both cells inclusive, rows from the top of the
 *         history, soft-wrapped lines joined; a terminal selection that outlives one screen)
 *  POST   /api/pane/input  { pane_id, text }   -> { ok: true } (typed as given; into a plain POSIX shell in
 *         front, each line end goes as CR, the Enter a person presses)
 *  GET    /api/pane/conversation?pane_id=    -> ConversationResponse (structured agent
 *         transcript turns - claude, codex, omp, omo, gjc, pi, devin, OpenCode, hermes, grok or agy;
 *         source:"scrollback" when the pane has no recognized, readable store.
 *         Copilot page reads that fail while fresh ownership, file generation and the requested
 *         history_id (or bound cursor) still match answer 503 conversation_read_pending:
 *         retain the displayed view and retry, not fallback. A mismatched history_id answers 409.
 *         Grok requires exact live process/session evidence, Agy live process/session evidence;
 *         rewinds invalidate cursors.
 *         Grok/Agy optional activity describes the latest native turn, independently of pane status.)
 *  GET    /api/pane/conversation/search?pane_id=&q=[&before=&history_id=] -> ConversationSearchResponse
 *         (the user's messages and the agent's answers that hold q, newest first, read through the
 *         same pages; a few pages per answer, `cursor` goes on as `before` with the answer's
 *         history_id. 409 history_changed, 503 conversation_read_pending as above; a pane with no
 *         readable store answers no matches, one that loses it after a page was read 409 history_changed.)
 *  GET    /api/pane/summary?pane_id=&pane_id=... -> PaneSummaries (each pane's last words for a
 *         list row, read pane after pane within PANE_SUMMARY_DEADLINE_MS: a pane not read by then
 *         is left out, one not reached is also listed in skipped, and one with nothing said
 *         or no readable conversation is null. 400
 *         missing_pane_id, 400 too_many_panes past PANE_SUMMARY_MAX_IDS distinct ids)
 *  POST   /api/pane/close { pane_id }         -> { ok: true } (pane.close RPC; the collector's
 *         session-changed broadcast removes it from every client's sidebar)
 *  POST   /api/pane/rename { pane_id, label } -> { ok: true } (pane.rename; empty label clears it)
 *  POST   /api/pane/focus { pane_id } -> { ok: true } (pane.focus: herdr brings its workspace,
 *         tab and pane to the front, also while the tab is zoomed)
 *  POST   /api/agent/rename { pane_id, name } -> { ok: true } (agent.rename on the pane's live agent:
 *         the name other tools address it by, `herdr agent prompt <name>`; null clears it. herdr
 *         owns the rule (packages/protocol/agent-name.ts) and answers invalid_agent_name, agent_name_taken or,
 *         for a pane without a live agent, agent_not_found; the name is read back from
 *         `snapshot.agents[].name`, and pane.updated carries the change to every client)
 *  POST   /api/pane/split  { pane_id, direction: right|down, focus? } -> PaneSplit { ok: true, pane }
 *         (pane.split beside that pane, herdr's prefix+v and prefix+-: `pane` is the new one; focus
 *         false, the default, leaves herdr's focus where it is, true moves it to the new pane as --focus does)
 *  POST   /api/pane/zoom   { pane_id, mode?: toggle|on|off } -> PaneZoomed { ok: true, zoomed, changed, reason }
 *         (pane.zoom, prefix+z: the tab shows that pane alone; herdr focuses the pane it zooms; changed
 *         false names why: single_pane, already_zoomed, already_unzoomed)
 *  POST   /api/pane/swap   { pane_id, direction: left|right|up|down } OR { pane_id, target_pane_id }
 *         -> PaneSwapped { ok: true, changed, reason, target_pane_id } (pane.swap with the neighbour
 *         on that side, prefix+shift+hjkl, or an explicit pane; exactly one destination is required;
 *         changed false names no_neighbor, same_pane, cross_tab or not_found)
 *  POST   /api/pane/move   { pane_id, target_pane_id, side: left|right|up|down } -> PaneMoved { ok: true, changed, reason }
 *         (pane.move: the pane goes to that side of another pane, its terminal kept: of its own tab, its ID
 *         kept, or of another tab, which it joins in one herdr move (herdr gives a pane from another
 *         workspace a new ID, and closes a tab or workspace it leaves empty); herdr 0.9.5 moves none
 *         within a tab, so it passes through a tab of its own, and a swap puts
 *         it left of or above the target; herdr's focus stays where it was; changed false names
 *         same_pane, or cross_tab from a bridge that moves no pane between tabs, an unknown pane answers pane_not_found; a pane herdr will not
 *         bring back beside its target goes back into its tab, beside the target or another pane,
 *         and the error says so, or says it waits in a tab of its own; changed true with a reason:
 *         the swap was refused or failed, so the pane stays right of or below its target)
 *  POST   /api/pane/resize { pane_id, direction: left|right|up|down, amount? } -> PaneResized { ok: true, changed, reason }
 *         (pane.resize, herdr's resize mode: the border the pane shares with a neighbour moves that way
 *         by `amount` of the split the border belongs to, not of the tab (0 < amount <= 0.5, herdr's
 *         own cap; its 0.05 when absent); changed false, reason unchanged, when no border of the
 *         pane can move that way)
 *  POST   /api/pane/clear  { pane_id } -> { ok: true } (pane.clear: clears the pane's terminal screen)
 *  POST   /api/layout/ratio { tab_id, path: boolean[], ratio } -> { ok: true }
 *         (layout.set_split_ratio: a split in that tab, root at [], false follows the first child,
 *         true the second; finite ratio in 0.1..0.9; an absent split answers split_not_found)
 *  POST   /api/pane/image  { pane_id, content_type, data_base64, name? } -> { ok: true, path }
 *         pasted image -> file under <pane cwd>/.ovis/ (under OVIS_PASTE_DIR when the
 *         server's environment sets it), path for the prompt. An image/png, image/jpeg, image/gif or
 *         image/webp upload is named paste-<stamp>.<png|jpg|gif|webp> after the signature of its
 *         bytes, whichever of the four it claims; bytes with none of those signatures answer 400
 *         invalid_image ("file does not contain a supported raster image", never the upload's name
 *         or content) before the pane is looked up or anything is written. A signature check, not
 *         a decode. Any other type keeps its sanitised `name` (.bin without a usable extension).
 *         empty_image 400 and image_too_large 413 are checked first.
 *  GET    /api/pane/commands?pane_id=   -> { commands: SlashCommand[] } (the agent's slash
 *         commands: built-ins per agent kind + the user's and the project's custom commands)
 *  GET    /api/pane/omo-tasks?pane_id=  -> OmoActivity (the background tasks and workflows the
 *         pane's OmO session started, or a Claude Code pane's subagents (no workflows): running ones, then
 *         those that ended in the last day; empty for any other pane or one whose session is not
 *         known yet. server_time: that PC's clock, which the times are on)
 *  GET    /api/pane/artifacts?pane_id= -> { artifacts: ClaudeArtifact[] } (the pages a Claude Code
 *         pane's session published with its Artifact tool, newest first; empty for any other pane or
 *         one whose session is not known yet)
 *  GET    /api/pane/btw?pane_id=        -> OmpBtwHistory (the side conversations an OMP pane's session
 *         saved with /btw, newest first, under hard caps; `more` when a cap left some out; empty for any
 *         other pane or one without any)
 *  POST   /api/pane/side-question { pane_id, question, thread? } -> SideQuestionAnswer (a side question, the chat's
 *         `/btw`: asked of a copy of the pane's conversation (Claude Code, Codex, OmO), or through agy's own /btw; the
 *         conversation itself is not changed. `thread`: a follow-up in the side conversation an answer named.
 *         422 side_question_unsupported for an agent with no such way, 409 side_question_busy while too many are
 *         asked at once, 410 side_question_gone for a thread thrown away)
 *  POST   /api/pane/side-question/close { thread } -> { ok: true } (the card closed: its copy is thrown away)
 *  GET    /api/pane/model?pane_id=      -> PaneModelState (packages/protocol/pane-model.ts: the models and reasoning efforts
 *         the pane's agent offers and runs, read from it as data: a Codex on Ovis's own server, an OmO terminal;
 *         404 no_model_control for any other pane)
 *  POST   /api/pane/model { pane_id, model } | { pane_id, effort } -> PaneModelChanged (one of the choices the
 *         GET listed, else 400 invalid_model_choice; what the agent reports after it; 409 model_change_failed when
 *         the agent refused it or did not answer)
 *  GET    /api/pane/plan?pane_id=       -> PanePlan (the plan the pane's Claude Code, Codex or OmO session
 *         keeps: its task list or checklist, read from the transcript; null when it keeps none)
 *  GET    /api/pane/files?pane_id=&q=&limit=  -> { files: string[] } (paths relative to the pane
 *         cwd matching q, for @-mentions; git ls-files when the cwd is a repo, bounded walk otherwise)
 *  GET    /api/pane/docs?pane_id=       -> PaneDocuments (the Markdown files under the pane's folder,
 *         newest first, from the same listing; read only: Files' Documents tab, packages/protocol/files.ts)
 *  GET    /api/workspace/diff/files?pane_id=&directory=&scope=&base=&head= -> RepoDiffFileList
 *         (what changed in the git repository the pane's folder, or `directory`, is inside: read
 *         only, on the PC that owns the pane. `directory` is absolute, `~/…`, or relative to the
 *         pane's folder; one of pane_id and directory is required. scope: workspace (the default:
 *         working tree against the index, plus untracked files), staged (index against HEAD),
 *         commit (`base` against `head`, HEAD when absent; each one commit, or for `base` the
 *         empty tree's hash, which a root commit's changes are read against) or branch (the working
 *         tree, untracked files included, against the merge base of `base` and HEAD: what this
 *         branch changed, never what `base` went on to change; `base` is required, `head` is not
 *         taken). The list is capped (`limits`), and `truncated` says when it was. 400
 *         invalid_scope / invalid_revision / invalid_cwd / missing_directory, 404
 *         revision_not_found, 409 not_a_repository / unborn_head (branch: no commit to compare
 *         from) / no_common_ancestor (branch: `base` and HEAD share no history; nothing is
 *         compared in its place), 503 git_unavailable, 504 git_timeout; 403 read_only for a
 *         watching device, as a file read)
 *  GET    /api/workspace/diff/file?pane_id=&directory=&scope=&base=&head=&comparison=&path=&old_path=
 *         -> RepoDiffFilePatch (one file of that comparison as a standard `diff --git` unified
 *         patch; `path` and, for a rename, `old_path` are the list's own, relative to the
 *         repository root. The patch is whole or null: `unavailable` says why it is null, and no
 *         cut hunk is ever sent. 400 invalid_path, 404 not_found when nothing changed there. In
 *         the branch scope `comparison` carries the list's RepoBranchComparison as JSON instead of
 *         `base`: the patch is read from its pinned merge base, so a base branch that moved on
 *         changes nothing, and 409 comparison_changed says the repository or HEAD is no longer
 *         the one listed (refresh the list); 400 invalid_comparison for one of another shape)
 *  GET    /api/workspace/diff/refs?pane_id=&directory= -> RepoDiffRefs (the local and remote
 *         branches of that repository, as full refnames with their commits, for choosing a base:
 *         at most `limits.max_refs`, sorted, a remote's symbolic HEAD left out; nothing is fetched)
 *  GET    /api/workspace/git/log?pane_id=&directory=&ref=&oid=&skip=&limit= -> RepoLog
 *         (packages/protocol/repo-log.ts: a page of the history of `ref`, HEAD when absent, newest first,
 *         `limit` 1..100 commits (50 by default) from `skip`; each commit carries the branches,
 *         remote branches and tags at it by full refname. Later pages pass the first page's `oid`,
 *         so commits made in between do not shift them; `next_skip` is null on the last page. An
 *         empty page before the first commit. Read like the diff routes, with their folder
 *         resolution, errors and refusals; 400 invalid_limit / invalid_skip)
 *  GET    /api/workspace/git/branches?pane_id=&directory= -> RepoBranches (the local branches,
 *         the current one first and then by last commit, each with its upstream, how far ahead
 *         and behind it is and whether the upstream is gone; at most `limits.max_branches`)
 *  GET    /api/workspace/git/show?pane_id=&directory=&rev= -> RepoCommitDetail (one commit's
 *         whole message, up to `limits.max_message_bytes`, and the `base` its changes are read
 *         against with the diff routes in the commit scope: its first parent, or the empty tree
 *         for a root commit). The three are reached on another PC under /api/machines/<id>/,
 *         as the diff routes are
 *  GET    /api/workspace/pr?pane_id=&directory=&pr_number=&pr_repo= -> PullRequestView
 *         (packages/protocol/pull-request.ts: the pull request of the branch checked out in the
 *         pane's folder or `directory`, or the specific PR selected by `pr_number` (positive
 *         integer) and optional `pr_repo` (`owner/name` or `host/owner/name`), read through that
 *         PC's own `gh` sign-in: title, state, checks failing first with their Actions job ids,
 *         the unresolved review threads, whether GitHub would merge now and with which default
 *         method. 400 invalid_pr_number / invalid_pr_repo, 409 gh_missing / gh_signed_out /
 *         no_github_remote / not_a_repository, 404 no_pull_request, 502 gh_failed, 504 gh_timeout.
 *         A watching device is refused, as for diffs)
 *  GET    /api/workspace/pr/log?pane_id=&directory=&job_id=&host=&pr_repo= -> PullRequestCheckLog
 *         (the last lines of that Actions job's log, timestamps and colour codes removed, asked of
 *         the pull request's host: github.com when absent; optional `pr_repo` scopes the repository
 *         for fork/explicit PRs; 400 invalid_job / invalid_host / invalid_pr_repo)
 *  POST   /api/workspace/pr/merge { pane_id?, directory?, number, head_oid, base_ref, method, repo? } -> { ok: true }
 *         (`gh pr merge --<method> --match-head-commit <head_oid>`: only the head the view showed is
 *         merged, into the base it showed (read again first: 409 pull_request_changed), the branch
 *         is kept; optional `repo` targets the selected repository with `-R`; 400 invalid_body,
 *         409 merge_queue (a base merged through a merge queue, where gh would only queue it),
 *         409 merge_refused with GitHub's reason)
 *  GET    /api/pane/prompt?pane_id=     -> PanePromptResponse
 *         (the agent's TUI question/approval menu currently on screen, parsed from the visible pane
 *         text; with no menu, the next prompt Claude Code suggests, grey in its empty input box, and
 *         `restored`: the chat's last message when Claude Code put it back as typed text in that box,
 *         as it does for a send cancelled before any reply; older servers send neither)
 *  POST   /api/pane/prompt/answer { pane_id, prompt_id, option_index?, option_indices?, custom_text? }
 *         -> { ok: true } | 409 prompt_changed (the screen no longer shows that prompt)
 *  POST   /api/workspace/create { cwd?, label?, agent?: { kind, name?, args? }, env? }
 *         -> WorkspaceCreated (workspace.create, then agent.start in the root pane when `agent` is given;
 *         omo, gjc, dsh-tui and cmd, which herdr cannot start, are typed into the root pane's shell)
 *  POST   /api/tab/create { workspace_id, cwd?, label?, agent?: { kind, name?, args? }, first_message?, first_message_connection?, env? }
 *         -> TabCreated (tab.create in that workspace, then the same agent launch in the tab's root
 *         pane; without cwd herdr uses the workspace's folder, without label the tab's number)
 *         Both creates trim `label`; a blank one counts as not given, one over MAX_LABEL_CHARS
 *         (packages/protocol/labels.ts) is refused with 400 label_too_long. `env` ({ NAME: value }) is set in the
 *         new pane's shell, and so in an agent it starts: names are shell identifiers, values text
 *         without control characters, at most 64 names and 32 KiB in all (else 400 invalid_env).
 *  POST   /api/tab/rename { tab_id, label } -> { ok: true } (tab.rename; an empty label is refused:
 *         herdr would keep it as the name; over MAX_LABEL_CHARS: 400 label_too_long)
 *  POST   /api/tab/move { tab_id, insert_index } -> TabMoved
 *         (tab.move: an insertion boundary in the original workspace tab order, 0..tab count;
 *         preserves the active tab/pane and returns the authoritative workspace tab order)
 *  POST   /api/tab/move-to-workspace { tab_id, workspace_id } -> TabMovedToWorkspace (pane.move of
 *         the tab's one pane into a new tab at the end of that workspace, its label and process
 *         kept, herdr's focus unchanged; the pane gets a new ID, and the tab, or a workspace, it
 *         leaves empty closes. 409 multi_pane_tab for a split tab, 409 same_workspace)
 *  POST   /api/tab/close  { tab_id } -> { ok: true } (tab.close: every pane in the tab closes, and
 *         a workspace's last tab takes the workspace with it)
 *  POST   /api/workspace/rename { workspace_id, label } -> { ok: true } (trimmed; empty: 400
 *         missing_label, over MAX_LABEL_CHARS: 400 label_too_long)
 *  POST   /api/workspace/move   { workspace_id, insert_index } -> WorkspaceMoved (sidebar reorder; the receipt's
 *         order_epoch/moved_seq let the browser keep its order until a snapshot read after the move arrives)
 *  POST   /api/workspace/close  { workspace_id, close_group? } -> { ok: true } (close_group takes the
 *         repository's open worktree workspaces with it; without it herdr refuses: workspace_group_close_required)
 *  POST   /api/worktree/create { workspace_id, branch, base?, label?, path?, agent?: { kind, name?, args? } } -> WorktreeOpened
 *         (worktree.create: a git worktree of that workspace's repo, checked out under herdr's
 *         worktree directory unless `path` says where, and opened as a new workspace grouped with it;
 *         409 repository_without_commits when no base is named and the repository has no commit yet;
 *         both worktree routes refuse a label over MAX_LABEL_CHARS with 400 label_too_long)
 *  GET    /api/worktree/list?workspace_id= -> WorktreeListing (worktree.list: the repo's checkouts)
 *  GET    /api/worktree/inventory?workspace_id=&workspace_id=... -> WorktreeInventory (the same listing for up to
 *         MAX_INVENTORY_WORKSPACES workspaces in one read, each with its listing or the error the list route would give;
 *         400 missing_workspace_id, too_many_workspaces; a bridge from before it answers 404 not_found)
 *  POST   /api/worktree/open   { workspace_id, path | branch, label? } -> WorktreeOpened
 *         (worktree.open: an existing checkout as a workspace; already_open names the one it has)
 *  POST   /api/worktree/remove { workspace_id, force?, expected_checkout?, expected_git_id? } -> WorktreeRemoved
 *         (worktree.remove: deletes the checkout and closes its workspace, keeps the branch; a dirty checkout is
 *         refused without force: dirty_worktree_requires_force; a herdr-core server refuses a checkout other
 *         than the confirmed path and git identity: worktree_target_changed; 400 invalid_expected_checkout,
 *         invalid_expected_git_id when they are not an absolute path and a non-empty string)
 *  POST   /api/auth        { token }     -> 204 + Set-Cookie ovis_token (401 invalid_token on mismatch)
 *  DELETE /api/auth                      -> 204, clears the token and the device cookies
 *  GET    /api/devices                   -> { devices: PairedDevice[] } (the paired devices, then the account-joined ones
 *         that may sign in here, marked `through_account`; `current` marks the caller's,
 *         `connection` how one with an encrypted session up reaches the PC; `?check=1` measures their round trips first, within 3 s)
 *  POST   /api/devices/pair/start        -> PairingCode: a six-digit code good for ten minutes, replacing any pending one
 *         (X-Herdr-Machine: 1 + same origin, from a client with full access)
 *  POST   /api/devices/pair { code, label?, kind? } -> 204 + Set-Cookie ovis_device (public, like /api/auth;
 *         401 invalid_code when the code is wrong, spent after five tries, or expired, and for the code of an
 *         offer asked for with x-ovis-no-account-only, which is redeemed through the relay only). With
 *         `Accept: application/json` (a script, never the browser app): 200 DevicePairToken + the same
 *         Set-Cookie; the script then sends `Authorization: Device <token>` in place of the cookie,
 *         under the same role, last-seen and revocation
 *  PATCH  /api/devices/:id  { label }    -> PairedDevice;  DELETE /api/devices/:id -> 204 (revoked at its next request)
 *  POST   /api/devices/revoke-all        -> DevicesRevokedAll + Set-Cookie clearing ovis_device and its old name
 *         (X-Herdr-Machine: 1 + same origin, a client that can drive: 403 invalid_origin / read_only;
 *         500 internal_error when the write fails, and then nothing was revoked)
 *  GET    /api/push                      -> PushKey (the VAPID application server key)
 *  POST   /api/push/subscribe { subscription }  -> 204 (a browser PushSubscription JSON; upsert by endpoint;
 *         a browser without a stream key is issued one: "Browser stream keys" below)
 *         | 410 subscription_gone (its push service answered 404/410 for that endpoint since the server
 *         started: the browser must unsubscribe and subscribe anew; an older server never says it)
 *  DELETE /api/push/subscribe { endpoint }      -> 204
 *  POST   /api/push/test      { endpoint }      -> 204 | 404 subscription_not_found | 410 subscription_gone | 502 push_failed
 *  POST   /api/push/status    { subscription }  -> PushSubscriptionStatus: this browser's own subscription (its JSON, never an
 *         endpoint in a URL or a list); 404 subscription_not_found alike for an unknown one, another owner's
 *         and one whose keys do not match, so nothing is enumerated; 403 status_unavailable to the open LAN, which
 *         signs in as no device and so owns no record (asked before any subscription is looked at)
 *  GET    /api/usage[?refresh=1]         -> UsageReport (plan limits of the AI subscriptions signed in on this PC)
 *  POST   /api/usage/peer                -> PeerUsageSyncResponse (connected peer PC exchanges opaque hashed shared-account observations)
 *  GET    /api/usage/login              -> usage provider discovery
 *         `providers` is a comma-separated list of usage provider IDs the client knows. These routes
 *         only report IDs in that list that the server knows. Absent means the set from before Devin.
 *  DELETE /api/usage/accounts { account } -> 204 (removed from Ovis, CLI sign-in untouched) | 404 account_not_found
 *  POST   /api/usage/accounts { account } -> 204 (a removed account listed again)
 *  Errors: non-2xx with { error: { code, message } }
 *
 *  Access: every route above except /api/health, /api/auth and /api/devices/pair, plus the
 *  /ws upgrade, needs the request to be one of: from this PC itself (no proxy in front);
 *  the PC's own Tailscale login, as `tailscale serve` states it — or, where
 *  OVIS_TAILSCALE_SERVE_ONLY=1 declares serve the only ingress on a tailnet one login
 *  owns with no tagged node, a serve request that states no login; a paired device's cookie;
 *  the shared token (OVIS_TOKEN) as cookie or `Authorization: Bearer <token>`; or, where Portal runs
 *  with a sign-in of its own, a visitor it vouches for: X-Portal-User and X-Portal-Auth, believed only
 *  beside the X-Portal-Proof of the Portal this server started, so with no token asked. With a
 *  token configured, this PC and its Tailscale login stop counting: only the token, a paired device
 *  and that visitor do. That visitor drives like a paired device but leaves no standing access behind: the
 *  changes under /api/devices/ (a code redeemed at /api/devices/pair apart), POST /api/push/subscribe,
 *  POST /api/portal/* and POST /api/relay/* answer it 403 owner_only. Without a token, and while no
 *  device is paired, anything that reaches the server is let in as before (the startup
 *  warning says so). Refusals answer 401 `unauthorized` (403 `other_user` for another Tailscale
 *  login, when no token is configured); the upgrade is refused. Static files are always public.
 */
export interface ApiError {
  error: { code: string; message: string };
}

export type { PaneFindMatch, PaneFindRequest, PaneFindResponse } from "./find.ts";

export type { UsageProviderId, UsageWindow, UsageResets, UsageCredits, UsageProblem, UsageFailure, UsageRecorder, UsageRecorded, ProviderUsage, PeerUsageWindow, PeerUsageObservation, PeerUsageOffer, PeerUsageSyncRequest, PeerUsageMatch, PeerUsageSyncResponse, UsageReport, MissingCommand, StatuslineState } from "./usage.ts";

export type { CLIProxyStatus, CLIProxyProvider, CLIProxyLogin, CLIProxyLoginStatus } from "./cliproxy.ts";

export type { AccessVia, AccessRefusal, DeviceKind, DeviceRole, HealthAuth, LanExposure, DirectExposure, BindScope, ObservedIngress, SecuritySummary, PairedDevice, DeviceConnection, DeviceRoute, PairingCode, AccountPairing, AccountPairingEnd, AccountPairingLink, AccountPairingState, AccountPairingTurnedAway, PortalLogin, TailscaleAccess } from "./access.ts";
/** Older servers and the Tailscale-only builder omit relay state. */
export type RemoteAccess = import("./access.ts").RemoteAccess & { readonly relay?: RelayStatus };

/**
 * Browser stream keys: how the server tells one browser from another without a credential, so a
 * device a browser pairs itself is not announced back to it (`DevicePairedEvent`, and the push
 * "New device paired" notice).
 *
 * - Issuance: an answer to GET /api/machines/events or POST /api/push/subscribe that is served
 *   (2xx) to a request carrying no valid key adds one: `Set-Cookie: ovis_stream_<key>=1;
 *   Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` (plus `Secure` over https), `<key>` 32
 *   lowercase hex characters from 16 random bytes. A request that carries one is issued nothing.
 * - Format: the key is in the cookie's NAME and the value is always `1`. Tabs that open at once,
 *   before the browser held a key, each get one; since the names differ the browser keeps them
 *   all, and every later request carries every key. At most eight are read from one request. A
 *   cookie with the prefix whose key is not 32 lowercase hex, or whose value is not `1`, is not a
 *   key and is ignored (never refused); a request with none is treated as a browser without one.
 * - Lifetime: one year, like the device cookie, so a push subscription and the browser that made
 *   it keep matching. Nothing revokes a key: it names a browser and grants nothing.
 * - No authority: a key never lets a request in, never selects an owner or a role, and is not read
 *   by the gate. Losing one only means that browser may hear of its own next pairing.
 * - Role in POST /api/devices/pair: the keys the pairing request carries are the enrollment's
 *   origin (kept with a first-pair credential until its first return). The `device-paired` event
 *   then skips every machines event stream opened with one of those keys, and the push notice
 *   skips every subscription registered with one, whatever access it came through (token, this
 *   PC, Tailscale or a paired device).
 */
export const STREAM_COOKIE_PREFIX = "ovis_stream_";

export type { PortalAuth, PortalAuthMethod, PortalInvite, PortalSignIn, PortalStatus } from "./portal.ts";

/**
 * Why the relay is not online, as a fixed code a client puts in its own words (RelayStatus.error_code;
 * docs/relay.md, "Why it is not online"). Each says whether the PC tries again by itself:
 * - `start_failed`: the relay did not start; starting it again may work.
 * - `identity_unreadable`: this PC's relay identity cannot be read (`blocked` says so too); nothing retries.
 * - `relay_unreachable`: the relay did not answer or the connection dropped; the PC tries again.
 * - `server_key_refused`: the relay refused this PC's key for good; the PC does not try again.
 * - `pass_required`: an Ovis relay needs a relay pass and no account names this PC: sign in on it and add it.
 * - `pass_not_listed`: the account this PC names does not list it: add it to that account.
 * - `pass_limit`: that account has as many PCs on the Ovis relay as it may: remove one from it.
 * - `pass_unavailable`: the relay needs a pass the account service has not given yet; the PC keeps asking.
 * - `pass_refused`: the relay refused the pass this PC holds (a key it does not trust, a PC it revoked); the PC asks
 *   for another now and then.
 * - `pass_unsupported`: the relay needs a pass and this PC asks no account service for one (turned off or
 *   unusable, or a relay that is not Ovis's): waiting brings none; use the same Wi-Fi, Tailscale or another relay.
 */
export type RelayErrorCode = "start_failed" | "identity_unreadable" | "relay_unreachable" | "server_key_refused"
  | "pass_required" | "pass_not_listed" | "pass_limit" | "pass_unavailable" | "pass_refused" | "pass_unsupported";

/**
 * A firewall on this PC that keeps phones off the direct carrier's port (apps/host/relay/firewall.ts): `blocked` when its
 * own rules say so, `maybe` when it is on and its rules cannot be read or do not settle it. `command` opens the port:
 * the person runs it on this PC (in an administrator PowerShell on Windows).
 */
export interface DirectFirewall {
  readonly state: "blocked" | "maybe";
  readonly port: number;
  readonly command: string;
}

/** GET /api/relay; relay and app are configured secure origins, never pairing credentials. */
export interface RelayStatus {
  readonly phase: "off" | "connecting" | "online" | "error";
  readonly relay: string;
  readonly app: string;
  readonly sessions: number;
  readonly blocked: null | "serve_only" | "identity_unreadable";
  readonly error: string | null;
  /** GET /api/relay opt-in to the sidebar's automatic account-PC linking. Absent means manual only. */
  readonly sidebar_auto_link_account_pcs?: true;
  /** why, as a fixed code, whenever `error` says something (null otherwise); absent from an older server */
  readonly error_code?: RelayErrorCode | null;
  /**
   * Whether an account was named for this PC (`POST /api/account/relay-account`: its signed-in owner added it on
   * its own page, or ran `ovis add`). The relay tab's QR code is made only once one is (`POST /api/relay/offer`
   * with `x-ovis-no-account-only`). Absent from an older server.
   */
  readonly account_named?: boolean;
  /** This PC's relay ID (null before it has one), to this PC's own window and CLI only; absent elsewhere and from an older server. */
  readonly server_id?: string | null;
  /** The account named for this PC (`account_named`), to its own window and CLI only, as `server_id`. */
  readonly relay_account?: string | null;
  /**
   * Direct connections on this PC's networks (docs/relay.md): whether they are on, and the carriers
   * listened on now (none while the relay is off). Absent from a server without them. `firewall` while this PC's
   * firewall keeps phones off the port listened on, as far as the PC can tell, until a phone on its home network
   * has come in directly; absent from an older server.
   */
  readonly direct?: { readonly on: boolean; readonly carriers: readonly string[]; readonly firewall?: DirectFirewall };
  /**
   * This PC's relay pass, on Ovis's own relays only (docs/relay.md, "Relay pass"): `state` is where
   * getting one stands (apps/host/relay/pass.ts), `relay` what the relay last said of it (null before it
   * said anything, or on a relay that asks for none) and `enforce_at` from when it will be needed.
   */
  readonly pass?: {
    readonly state: "ok" | "no_account" | "not_listed" | "limit" | "unavailable";
    readonly relay: "ok" | "missing" | "invalid" | "expired" | null;
    readonly enforce_at: string | null;
    /** the relay refused this PC for its pass (4402) and it has not been let in since */
    readonly refused: boolean;
    /**
     * Whether the relay enforces passes now, as the PC knows it: its last `sync` said `enforce`, or an `enforce_at`
     * that has passed by the PC's clock, or it refused this PC for its pass. While it does, and the PC is on the relay
     * with `new_sessions: false`, the PC refuses a device new to it. Absent from a server that does not say (one that
     * refuses no device either).
     */
    readonly enforced?: boolean;
    /** false while the pass the relay holds this PC to says new client sessions to it are not allowed and the relay says it holds; absent otherwise */
    readonly new_sessions?: false;
  };
}

/** Bytes a PC sent to, and received from, the devices that reached it through the relay. */
export interface RelayTraffic {
  readonly sent: number;
  readonly received: number;
}

/**
 * GET /api/relay/usage: what this PC sent and received through the relay, counted by the PC on its own relay
 * connections (apps/host/relay/usage.ts): the frames passed on between it and a device, as the relay counts them
 * (apps/relay/README.md, "Usage counters"), so neither keepalives nor anything a device sent it directly (the same
 * Wi-Fi, Tailscale). `session`: since this PC's server started, `seconds` ago (a time passed, not a clock: a device's
 * need not match the PC's). `today`: the PC's own calendar day so far. `last_7_days`: that day and the six before it.
 * All zero on a PC that has not used the relay in that time.
 */
export interface RelayUsage {
  readonly session: RelayTraffic & { readonly seconds: number };
  readonly today: RelayTraffic;
  readonly last_7_days: RelayTraffic;
}

/**
 * The account service's GET /v1/account/limits, as Settings → Account reads it: the account's plan
 * name, PC slot limit, and optional relay data allowance as reported by the account service.
 */
export interface AccountLimits {
  readonly plan: string;
  readonly pcs_max: number;
  readonly pcs_used?: number;
  readonly data_cap_bytes?: number;
  readonly data_used_bytes?: number | null;
  readonly until?: number | null;
}

/** POST /api/devices/pair's answer to a request that accepts JSON: the device's own credential. */
export interface DevicePairToken {
  readonly token: string;
}

/**
 * POST /api/devices/revoke-all: every paired device lost its pairing access in one durable write,
 * the caller's own included (its device cookie is cleared by the answer). Only pairing ends: the
 * access token, this PC itself and the PC's Tailscale login get in as before, and the gate stays
 * closed to strangers.
 */
export interface DevicesRevokedAll {
  /** how many devices were paired before */
  readonly revoked: number;
}

export type { PushAction, PushDeliveryFailure, PushKey, PushPayload, PushSubscriptionStatus } from "./push.ts";

export type { ConversationTurn, SkillActivity, ConversationPart, GoalWaitSources, OmoTaskResult, ConversationMetadata, ClaudeArtifact, OmpBtwExchange, OmpBtwTopic, OmpBtwHistory, SideQuestionRequest, SideQuestionAnswer, ConversationResponse } from "./conversation.ts";

export type { OmoTask, OmoRunNode, OmoRun, OmoActivity, PaneBackgroundAgentDetail } from "./tasks.ts";

export type { PlanStep, PanePlan } from "./plans.ts";

export type { ConversationSearchMatch, ConversationSearchResponse } from "./conversation-search.ts";

export type { PaneSummary, PaneSummaries } from "./pane-summary.ts";

/** How far a pane's plan has got, for the sidebar: `current` names the step in progress. */
export interface PlanSummary {
  done: number;
  total: number;
  current: string | null;
}

export type { PluginActionContext, PluginAction, PluginActions, PluginActionsResponse, PluginActionRequest, PluginActionResult } from "./plugins.ts";

export type { DirectoryListing, CreateDirectoryRequest, DirectoryCreated } from "./directories.ts";

export type { FileKind, FileInfo, MarkdownDocument, PaneDocuments, ProjectFavicon } from "./files.ts";

export type { RepoDiffScope, RepoBranchComparison, RepoDiffRefs, RepoDiffStatus, RepoDiffRepository, RepoDiffFile, RepoDiffFileList, RepoDiffFilePatch } from "./repo-diff.ts";
export type { RepoPerson, RepoCommit, RepoLog, RepoBranch, RepoBranches, RepoCommitDetail } from "./repo-log.ts";

export type { AgentKind } from "./agents.ts";

export type { AgentIntegration, IntegrationsResponse } from "./integrations.ts";

export type { CreateWorkspaceRequest, MoveTabRequest, TabMoved, MoveTabToWorkspaceRequest, TabMovedToWorkspace, CreateTabRequest, CreateWorktreeRequest, OpenWorktreeRequest, WorktreeOpened, RemoveWorktreeRequest, WorktreeRemoved, WorktreeEntry, WorktreeListing, WorktreeInventory, WorktreeInventoryEntry, WorkspaceCreated, TabCreated } from "./workspace-lifecycle.ts";

/** POST /api/agent/rename: the live name of the agent in the pane; null clears it. */
export interface AgentRenameRequest {
  pane_id: string;
  name: string | null;
}

export type { SplitPaneDirection, PaneDirection, SplitPaneRequest, PaneSplit, ZoomPaneRequest, PaneZoomed, FocusPaneRequest, SwapPaneRequest, PaneSwapped, MovePaneRequest, PaneMoved, ResizePaneRequest, PaneResized, SetSplitRatioRequest } from "./pane-layout.ts";

export type { SlashCommand, CommandForm, CommandOutcome } from "./slash-commands.ts";
export type { PanePromptResponse, InteractivePrompt, CardText, InteractivePromptStep, InteractivePromptAnswer, InteractivePromptOption, PromptAnswer } from "./pane-prompt.ts";

export type { ClientRole, PendingRemoval, PendingMessage, ClientMessage, ClientConnectionEventKind, ClientConnectionEvent, ClientConnectionTrace, ServerFeature, MachineEventsFallback, ServerMessage } from "./socket-frames.ts";

/** POST /api/updates/install: the full commit id of the release the person was offered (UpdateStatus.latest_revision). */
export interface UpdateInstallRequest {
  expected_revision: string;
}

export type { SessionHistoryAgent, SessionResumeSource, SessionHistoryRow, SessionResumeRequest, SessionResumeResponse, SessionHistoryResponse } from "./session-history.ts";

export const DEFAULT_PORT = 7317;
