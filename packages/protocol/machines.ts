import type { AgentRowTokens } from "./pane-tokens.ts";
import type { SharedPreferences } from "./preferences.ts";
import type { HealthAuth, LogoutWarning, SecuritySummary, ServerMessage, SessionSnapshot } from "./protocol.ts";
import type { MoveStatus, MoveUnavailable } from "./runtime-move.ts";
import type { SeenFinish } from "./seen.ts";

export const LOCAL_MACHINE = "local";
/** Whether the page reading this roster drives `pc` (not a view-only PC). */
export const drivenHere = (pc: Pick<Machine, "view_only">): boolean => pc.view_only !== true;
export const BRIDGE_PROTOCOL = 1;
export interface PaneTarget { machine_id: string; pane_id: string }
export type MachineState = "connecting" | "connected" | "reconnecting" | "disconnected" | "error";
/** Why POST /api/machines/address added no PC, answered as `address_pc_<failure>`: the app words each one. */
export const ADDRESS_PC_FAILURES = ["address", "target", "code", "wrong_code", "waiting", "unreachable", "not_ovis", "added", "self"] as const;
export type AddressPcFailure = typeof ADDRESS_PC_FAILURES[number];
/** Why a PC was not added over SSH (POST /api/machines/ssh, as `ssh_pc_<failure>`), or is not reached over it (Machine.ssh): the app words each one. */
export const SSH_PC_FAILURES = ["target", "windows", "no_ssh", "host_key", "host_key_changed", "auth", "approval", "unreachable", "unsupported", "unsafe",
  "no_ovis", "not_running", "not_started", "install", "no_forward", "no_pairing", "added", "self"] as const;
export type SshPcFailure = typeof SSH_PC_FAILURES[number];
/** `said`: the last lines of ssh, the installer or the check there, as they are. `command`: what a person runs in a terminal of this PC to end it. */
export interface SshPcTrouble { failure: SshPcFailure; said?: string; command?: string }
/** A PC this server is paired with as one of its devices (relay, address, ssh): it runs its own Ovis, which it is revoked on. */
export function pairedPc(machine: Pick<Machine, "kind">): boolean { return machine.kind === "relay" || machine.kind === "address" || machine.kind === "ssh"; }
/** The PC's relay ID as far as this server knows it: a relay PC's from its pairing, any other's from its own server. */
export function pcServerId(machine: Pick<Machine, "relay" | "server_id">): string | undefined { return machine.relay?.server_id ?? machine.server_id; }
export interface Machine {
  id: string;
  name: string;
  /** hc: another machine of this PC's herdr-core (`hc machine add`), reached through that core */
  /** address: another PC's own Ovis added by its https address, paired as a device that drives it */
  /** ssh: another PC's own Ovis, reached through this PC's own ssh and paired as an address PC is */
  kind: "local" | "relay" | "hc" | "address" | "ssh";
  /** Last observation from the core's machine list, for PCs reached through hc. */
  logout_warning?: LogoutWarning;
  /** a PC added through the Ovis relay: its relay ID and the relay it is reached through */
  relay?: { server_id: string; relay: string };
  /** an address PC's origin, such as https://desk.example.ts.net */
  address?: string;
  /** an SSH PC: where ssh goes (`me@desk`, `desk:2222` or a name of its config), and why it is not reached while it is not */
  ssh?: { destination: string; trouble?: SshPcTrouble };
  /**
   * How a connected relay PC is reached now: on one of its direct carriers (its own network, or Tailscale), or
   * through the relay. Absent while it is not connected, and for other kinds of PC.
   */
  route?: "relay" | "direct";
  /** on a direct `route`, which network carries it: Tailscale's, or the PC's own (`lan`). Absent otherwise, and from an older server. */
  direct_via?: "lan" | "tailscale";
  /**
   * Connected, its roster read every few seconds instead of pushed: the PC ended or refused its event stream to this
   * device (the hosted app's other PCs, relay/otherPcs.ts). No server sends it.
   */
  polling?: true;
  /** A relay PC that devices of this server may only watch. */
  view_only?: true;
  /**
   * The PC's relay ID (apps/host/relay/identity.ts) as its own server has it: the local PC's own, an address PC's
   * from its /api/health. Absent where that server has none, or is older. What a device turns its alerts off by.
   */
  server_id?: string;
  enabled: boolean;
  state: MachineState;
  error: string | null;
  /** This saved relay pairing was explicitly refused. Older servers omit this; an unreachable PC never sets it. */
  pairing_refused?: true;
  /**
   * While the server waits to try this PC again on its own (`reconnecting`), how long until it does, as of when the
   * roster was read: a time left, not a time, since a device's clock need not match the server's. Absent while it is
   * trying, once it is connected, for a PC it does not retry, and from an older server.
   */
  retry_in_ms?: number;
  /**
   * While the server tries this PC again on its own (`reconnecting`), how long ago, as of this read, the first of the tries
   * to connect that failed in a row since its session was last up failed: a time, not a clock, as `retry_in_ms`. A session
   * that was up and was lost is not a failed try. Absent while no try has failed, once it is connected, and from an
   * older server.
   */
  failing_ms?: number;
  /** Runtime proved by the server's HerdrIdentity, absent until it answers. */
  runtime?: "herdr" | "herdr-core" | undefined;
  /** the update of this PC running right now */
  updating?: MachineUpdate | null;
  /** the PC's latest roster as its server read it, with that read's order_epoch/read_seq copied unchanged */
  snapshot: SessionSnapshot | null;
  herdr?: HerdrIdentity;
  /**
   * The boot id of the server behind this PC, as this manager last proved it: its own for the local
   * PC, a remote one only from that PC's authenticated /api/health over the current connection.
   * Absent for a restored or not yet verified PC. It is information only: nothing retires a
   * workspace-order epoch on it (only a verify_source_boot answer can, packages/protocol/protocol.ts).
   */
  source_boot_id?: string;
  /**
   * The update this PC can take from here, told without being asked (the devices list's badge): absent or null
   * when it is up to date or cannot tell yet (not connected, an older server). `POST /api/machines/:id/update`
   * runs it; `updating` shows its steps. Not for this server's own PC (Settings → Updates) or a herdr-core machine.
   */
  ovis_update?: PcUpdateOffer | null;
  /** why this PC's last update from here failed, in plain words; cleared when another one starts or it succeeds */
  update_error?: string | null;
  /**
   * A connected PC's move to herdr-core (docs/runtime-move.md, "On another PC"), as its own
   * GET /api/runtime/move tells it. Null when that PC cannot tell (an older Ovis); absent while it is not connected, not read yet, and for this PC and hc machines.
   */
  runtime_move?: PcMoveOffer | null;
}
/**
 * An update a PC can take from here: the PC runs its own Ovis (a relay PC, direct or through the relay, an address PC or an SSH PC)
 * and its own updater offers a newer release, which it installs by revision when asked from here.
 * `updatable` false: `reason` says why in plain words, and asking for it is refused with that reason.
 * Versions are releases without the v (`0.5.1`), null where the PC names none.
 */
export interface PcUpdateOffer {
  how: "own";
  current_version: string | null;
  latest_version: string | null;
  updatable: boolean;
  reason: string | null;
  /** the release on offer (its commit), which an update asked for may name; only that release is installed */
  revision?: string | null;
}
/**
 * POST /api/machines/:id/update: the update started; its steps show on the PC's `updating`. This is
 * this PC's owner's only (403 `forbidden` otherwise), and need the `X-Herdr-Update: 1` header.
 */
export interface PcUpdateStarted { job_id: string }
/**
 * Where another PC stands on the move to herdr-core. `serving: "herdr"` with `offered` is the "not moved
 * yet" badge. `offered`: the move can start there, or herdr-core can be installed there first (`reason`
 * is then "no_herdr_core"); otherwise `reason` says why not. `status` is the progress of its move.
 */
export interface PcMoveOffer {
  serving: "herdr" | "herdr-core";
  offered: boolean;
  reason: MoveUnavailable | null;
  status: PcMoveStatus;
}
/**
 * A PC's move status as every roster (a watching device's too) may carry it: where it is and how far,
 * and how many agents a move that could not finish left. Its reasons name folders and agents' words, so
 * they stay in the plan answer (GET /api/machines/:id/runtime/move), which only a driving device reads.
 */
export type PcMoveStatus =
  | { state: "idle" | "waiting" | "done" }
  | Extract<MoveStatus, { state: "moving" }>
  | { state: "rolled_back" | "interrupted"; left: number };
export function pcAlertKey(machine: Pick<Machine, "name" | "relay" | "server_id">): string {
  return machine.relay?.server_id ?? machine.server_id ?? machine.name;
}

/** GET /api/machines: with ?verify_source_boot=<id>, also that PC's freshly proved boot id */
export interface MachineRoster { machines: Machine[]; verified_source_boot?: { machine_id: string; boot_id: string } }

/**
 * The herdr behind a PC, as its bridge can serve it. terminal_attach is false on a Windows
 * host: herdr has no `terminal attach` there yet (herdrdev/herdr#4821), and it is false on
 * any bridge whose runtime cannot run the PTY sidecar (the win32 bundle ships none). Such a
 * PC's panes have the chat lens and a mirrored terminal (terminal_mirror). Absent on older
 * bridges, which are never Windows.
 */
export interface HerdrIdentity {
  version: string;
  protocol: number;
  terminal_attach?: boolean;
  /** without attach, the terminal lens shows the pane's screen repainted a few times a second (apps/host/terminal/mirror.ts) */
  terminal_mirror?: boolean;
  /**
   * `herdr-core`: the PC's terminals are herdr-core's (OVIS_RUNTIME=herdr-core), which has no
   * workspaces, tabs or splits of its own: the layout calls and the worktree actions are offered
   * only as `layout` says. Absent: herdr's TUI server.
   */
  runtime?: "herdr-core";
  /** herdr-core only: which layout calls it answers (HerdrCoreLayout); absent, none */
  layout?: HerdrCoreLayout;
  /**
   * herdr-core only: this PC's own core (hc 0.1.23 or later, Linux or macOS) takes the shared `restoreLostScreen`
   * setting, which the server writes into hc's settings file. Absent: the setting does nothing here.
   */
  restore_screen?: true;
}

/**
 * What a herdr-core PC lets Ovis do with its workspaces, tabs and splits. On a core no Herdr app
 * arranges (its `herdr-app` document was never written) Ovis keeps
 * names and places in terminal labels (`rename`, `move` a one-pane tab to another workspace) and
 * splits, ratios, zoom, swap and order in its own `ovis-layout` document (`split`, `arrange`: only
 * where the core writes documents). `worktrees`: Ovis runs git's worktree commands itself and opens
 * a checkout as a workspace it places. Where the Herdr app arranges them, they are the app's, and
 * none is offered.
 */
export interface HerdrCoreLayout {
  rename: boolean;
  split: boolean;
  move: boolean;
  arrange: boolean;
  worktrees: boolean;
}
export const HC_OTHER_WORKSPACE_ID = "hc-other";
/**
 * A runtime a server can be asked to serve: herdr's TUI server or herdr-core (the Herdr app's core).
 */
export type RuntimeName = "herdr" | "herdr-core";
/** where this server's runtime came from: OVIS_RUNTIME, the choice saved from Settings, or what the PC has */
export type RuntimeSource = "env" | "saved" | "detected";
/** why Settings cannot switch the runtime: OVIS_RUNTIME decides, the server was not started by Ovis's launcher, or herdr-core is not served on this OS */
export type RuntimeLock = "env" | "unmanaged" | "platform";
/**
 * Which runtime this server serves and what Settings may switch it to (GET /api/health, a driving
 * owner only). `switch_to`: the other runtime when this PC has it and nothing locks the choice.
 * `fallback`: herdr-core was chosen but herdr is served: the saved choice found no herdr-core
 * (`no_herdr_core`), or a herdr-core found here or saved in Settings did not start (`herdr_core_failed`;
 * the server's log names the error). Clients ignore a value they do not know. `default_runtime`: the runtime this
 * server picks by itself: the one OVIS_RUNTIME names, else what this PC's facts pick with the saved choice left out
 * (apps/host/herdr-core/runtime-choice.ts chooseRuntime); a server started on a saved choice reads those facts as they
 * were before its start, once it is up, and leaves this out until then; absent from older servers.
 */
export type RuntimeFallback = "no_herdr_core" | "herdr_core_failed";
export interface HerdrRuntimeFacts {
  serving: RuntimeName;
  source: RuntimeSource;
  tui: { installed: boolean; running: boolean };
  app_installed: boolean;
  switch_to: RuntimeName | null;
  locked: RuntimeLock | null;
  fallback?: RuntimeFallback;
  default_runtime?: RuntimeName;
}
/**
 * What this PC has of herdr-core, the Herdr app's runtime, whichever runtime the server serves
 * (GET /api/health, authenticated only). `version`: the hc the server found and would run
 * (apps/host/herdr-core/discovery.ts), null when none answers as hc. `running`: the core's socket file
 * is there for `session`; nothing connects to it, since any hc command but `--version` starts a core.
 * `session` is null when HC_SESSION is not a plain name (hc refuses such names), so no path is told.
 * `login_env_missing`: the core hands the terminals it starts by itself an environment the login does not have
 * (an agent's NO_COLOR); they get the login's the next time the core starts.
 */
export interface HerdrCoreFacts {
  version: string | null;
  session: string | null;
  running: boolean;
  login_env_missing?: true;
}
/** `ovis`: the PC's own Ovis updates itself */
export interface MachineUpdate {
  /** what cancels it: DELETE /api/machines/:id/update */
  job_id: string;
  step: string;
  ovis?: boolean;
}
/** GET /api/machines/settings */
export interface MachineSettings {
  /**
   * The Host's saved-PC files (address-pcs.json, ssh-pcs.json) of which one was not JSON as this server started, by the name it was
   * moved to beside it; absent when none was moved.
   */
  set_aside?: string[];
}
/**
 * A device lost its access: revoked on this PC (`by` "pc", or the device that revoked it; docs/relay.md, "Ending access"),
 * or removed by an account record (`by` the member that signed it; docs/account.md, "Remove is the one control").
 * Told to driving streams only.
 */
export interface DeviceRemovedEvent {
  type: "device-removed";
  event_id: string;
  device_id: string;
  label: string;
  removed_at: string;
  by?: { device_id: string; label: string } | "pc";
}
/**
 * A device was durably enrolled (apps/host/services/access/devices.ts): its registry write succeeded, whether at a
 * gated pairing or when a first-pair cookie came back. Never for an unconfirmed credential, a
 * last-seen write or a failed write. Sent to every stream of this server but the new device's
 * own; `event_id` is what a browser deduplicates by. Carries nothing a credential could be
 * made from: the label is the normalized one (at most 48 characters), the id the public one.
 */
export interface DevicePairedEvent {
  type: "device-paired";
  event_id: string;
  device_id: string;
  label: string;
  enrolled_at: string;
  /** the account member that approved it from another device (docs/account.md, "Another device can approve a new one, if you like"); absent when approved on this PC or by a code */
  approved_by?: { device_id: string; label: string };
}
/**
 * A join is told to every window of this PC that opens until one window marks it seen (POST /api/devices/joins/seen):
 * then every window drops it.
 */
export interface DevicePairedSeenEvent {
  type: "device-paired-seen";
  event_id: string;
}

export type MachineEvent = { type: "machines"; machines: Machine[] } | { type: "machine-message"; machine_id: string; message: ServerMessage }
  /** `preferences`: what every browser of this server shares changed (packages/protocol/preferences.ts) */
  | { type: "preferences"; preferences: SharedPreferences }
  /** the browser panels this server keeps changed (packages/protocol/browser-panel.ts): a window that shows them reads them again */
  | { type: "browser-panels" }
  /** the `$name` tokens herdr's `[ui.sidebar.agents]` rows draw on this server's PC, for every PC's agent rows (apps/host/herdr-host/herdr-sidebar.ts) */
  | { type: "herdr-sidebar"; agents: AgentRowTokens | null }
  /** finishes a browser of this server presented (packages/protocol/seen.ts): every record when the stream opens, then each change */
  | { type: "seen"; finishes: SeenFinish[] }
  | DevicePairedEvent
  | DevicePairedSeenEvent
  | DeviceRemovedEvent;
/**
 * `security`: authenticated requests only, absent from an older server (packages/protocol/protocol.ts SecuritySummary).
 * `web_ui.boot_id`: this server lifetime's id, as in the full health answer. `runtime`: the runtime it
 * serves. `accepted`: its launcher took it as its own past the startup check (absent when no launcher
 * runs it). All three absent from older servers.
 */
/**
 * `own_window`: this request came from this PC's own window (its screen, loopback and not forwarded), with the port this
 * server listens on; absent for every other window and from older servers.
 */
export interface BridgeHealth { ok: true; auth: HealthAuth; bridge_protocol: number; own_window?: { port: number }; security?: SecuritySummary; web_ui?: { boot_id: string }; runtime?: RuntimeName; accepted?: boolean; /** a driving owner only, as on the whole answer */ herdr_runtime?: HerdrRuntimeFacts }
export function paneStorageId(machineId: string, paneId: string): string {
  return machineId === LOCAL_MACHINE ? paneId : `remote:${encodeURIComponent(machineId)}:${encodeURIComponent(paneId)}`;
}

/** The roster and already scoped routes belong to the machine manager, even with a query. */
export function isMachinePath(path: string): boolean {
  return /^\/api\/machines(?:[/?#]|$)/.test(path);
}

/** A suffix is relative to the selected PC, even for its own machines/... routes.
 * Only an explicit /api/machines path addresses the manager directly. */
export function machinePath(machineId: string, path: string): string {
  const apiPath = path.startsWith("/") ? path : `/api/${path}`;
  if (machineId === LOCAL_MACHINE || !apiPath.startsWith("/api/") || isMachinePath(path)) return apiPath;
  return `/api/machines/${encodeURIComponent(machineId)}/${apiPath.slice("/api/".length)}`;
}

/** Browsers name even the local machine. An unscoped SDK socket omits the query. */
export function wsEventsPath(machineId?: string, surface?: string): string {
  if (machineId === undefined) return "/ws";
  return `/ws?machine_id=${encodeURIComponent(machineId)}${surface === undefined ? "" : `&surface=${encodeURIComponent(surface)}`}`;
}
