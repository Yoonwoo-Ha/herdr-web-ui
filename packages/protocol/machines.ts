import type { AgentRowTokens } from "./pane-tokens.ts";
import type { SharedPreferences } from "./preferences.ts";
import type { HealthAuth, LogoutWarning, SecuritySummary, ServerMessage, SessionSnapshot } from "./protocol.ts";
import type { MoveStatus, MoveUnavailable } from "./runtime-move.ts";
import type { SeenFinish } from "./seen.ts";

export const LOCAL_MACHINE = "local";
/**
 * The desktop app's own window proves itself to the server it started with a secret made for each launch: the app hands
 * it to the server in this environment variable and adds it to every request its own window sends there, in this header
 * (apps/desktop/src/main.ts). Only such a request may sign for, open and drive the account PCs that window opened.
 */
export const WINDOW_SECRET_ENV = "OVIS_WINDOW_SECRET";
export const WINDOW_SECRET_HEADER = "x-ovis-window";
/** Grace for an absent window signer, also the limit on keeping it connected before the reloaded window reads its directory. */
export const WINDOW_PC_GRACE_MS = 15_000;
/** The roster ID of an account PC the own window opened: the same each time it opens it again (no other PC's starts so). */
export const windowPcId = (serverId: string): string => `account-${serverId}`;
export const isWindowPc = (machineId: string): boolean => machineId.startsWith("account-");
/**
 * Whether the page reading this roster drives `pc`: a PC it does not only watch, or one the own desktop window opened
 * with its sign-in key and drives (`own_window_drives`; every other device watches it, and only that window is shown it).
 */
export const drivenHere = (pc: Pick<Machine, "view_only" | "own_window_drives">): boolean => pc.view_only !== true || pc.own_window_drives === true;
export const BRIDGE_PROTOCOL = 1;
export const REMOTE_BUNDLE_VERSION = "61";
export interface PaneTarget { machine_id: string; pane_id: string }
export type MachineState = "connecting" | "connected" | "reconnecting" | "disconnected" | "error";
export interface SshTarget {
  destination: string;
  port?: number;
  identity_file?: string;
  session?: string | undefined;
  herdr_socket?: string | undefined;
  /** Socket identity of this account's own Ovis registration; reverified over SSH on every connection. */
  own_ovis?: string | undefined;
  /** Explicitly chosen on this PC; permits starting its configured session when absent. */
  start_new_herdr?: boolean | undefined;
}
/** Why POST /api/machines/address added no PC, answered as `address_pc_<failure>`: the app words each one. */
export const ADDRESS_PC_FAILURES = ["address", "target", "code", "wrong_code", "waiting", "unreachable", "not_ovis", "added", "self"] as const;
export type AddressPcFailure = typeof ADDRESS_PC_FAILURES[number];
/** A PC this server is paired with as one of its devices (relay, address): it runs its own Ovis, which it is revoked on. */
export function pairedPc(machine: Pick<Machine, "kind">): boolean { return machine.kind === "relay" || machine.kind === "address"; }
/** The PC's relay ID as far as this server knows it: a relay PC's from its pairing, any other's from its own server. */
export function pcServerId(machine: Pick<Machine, "relay" | "server_id">): string | undefined { return machine.relay?.server_id ?? machine.server_id; }
export interface Machine {
  /** Read-only identity inherited from the local herdr catalog. */
  herdr_profile_id?: string;
  id: string;
  name: string;
  /** hc: another machine of this PC's herdr-core (`hc machine add`), reached through that core */
  /** address: another PC's own Ovis added by its https address, paired as a device that drives it */
  kind: "local" | "ssh" | "relay" | "hc" | "address";
  /** Last observation from the core's machine list, for PCs reached through hc. */
  logout_warning?: LogoutWarning;
  target?: SshTarget | undefined;
  /** a PC added through the Ovis relay (no SSH): its relay ID and the relay it is reached through */
  relay?: { server_id: string; relay: string };
  /** an address PC's origin, such as https://desk.example.ts.net */
  address?: string;
  /**
   * How a connected relay PC is reached now: on one of its direct carriers (its own network, or Tailscale), or
   * through the relay. Absent while it is not connected, and for other kinds of PC.
   */
  route?: "relay" | "direct";
  /** on a direct `route`, which network carries it: Tailscale's, or the PC's own (`lan`). Absent otherwise, and from an older server. */
  direct_via?: "lan" | "tailscale";
  /**
   * A connected relay PC's carrier runs a weaker suite than this server had with that PC (DESIGN 2.3): `pc_older`, it runs
   * older Ovis; `pc_suite_off`, its owner turned the stronger suite off, used up once a device showed it
   * (POST /api/machines/:id/security-notice-seen). Absent with no downgrade, while not connected, and from an older server.
   */
  security_notice?: "pc_older" | "pc_suite_off";
  /**
   * The carrier that names `security_notice`, with it: each carrier the server installs gets its own. A device keys its
   * OK by it, and names it when it tells the server the notice was seen, so an OK never uses up a later carrier's.
   */
  security_carrier?: string;
  /**
   * Connected, its roster read every few seconds instead of pushed: the PC ended or refused its event stream to this
   * device (the hosted app's other PCs, relay/otherPcs.ts). No server sends it.
   */
  polling?: true;
  /** A relay PC that devices of this server may only watch. */
  view_only?: true;
  /**
   * The own desktop window drives this relay PC with its sign-in key. Absent when that PC admitted the key only to watch.
   * Such a PC is listed to the own window alone (apps/host/services/machines/machine-events.ts).
   */
  own_window_drives?: true;
  /**
   * The PC's relay ID (apps/host/relay/identity.ts) as its own server has it: the local PC's own, an SSH PC's
   * from its /api/health. Absent where that server has none, or is older. What a device turns its alerts off by.
   */
  server_id?: string;
  /**
   * An SSH PC reached without the protected channel: its bridge is too old for it and this app cannot update it. Its row
   * asks the person to update Ovis there. Saved with the PC until its bridge opens the channel.
   */
  bridge_fallback?: true;
  /**
   * An older bridge of this app's, found only in the folder older releases used, left running on this SSH PC beside the
   * new one (the app never stops a process it knows from that folder alone). `command` stops only it on that PC, by its
   * pid once its start time and command line still match; null when none can be told, and a restart of that PC stops it.
   */
  leftover_bridge?: { command: string | null };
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
   * that was up and was lost is not a failed try, nor a try that waits on a Windows sign-in. Absent while no try has
   * failed, once it is connected, and from an older server.
   */
  failing_ms?: number;
  /**
   * Attention needed; windows_login retries, windows_start_failed waits for a startup decision, tailscale_check waits on
   * the person approving the SSH login in Tailscale (`error` holds ssh's lines with the link).
   */
  action_required?: MachineAction | null;
  /** herdr daemons found on the PC before this bridge was started */
  found_herdr_sessions?: FoundHerdrSession[] | undefined;
  found_ovis?: FoundOvis[] | undefined;
  /** Runtime proved by the server's HerdrIdentity, absent until it answers. */
  runtime?: "herdr" | "herdr-core" | undefined;
  /** a bridge update running for this PC right now (in the background, or from its dialog) */
  updating?: MachineUpdate | null;
  /** the PC's latest roster as its server read it, with that read's order_epoch/read_seq copied unchanged */
  snapshot: SessionSnapshot | null;
  herdr?: HerdrIdentity;
  /**
   * The boot id of the server behind this PC, as this manager last proved it: its own for the local
   * PC, a remote one only from that bridge's authenticated /api/health over the current connection.
   * Absent for a restored or not yet verified PC. It is information only: nothing retires a
   * workspace-order epoch on it (only a verify_source_boot answer can, packages/protocol/protocol.ts).
   */
  source_boot_id?: string;
  /**
   * The PC's own Ovis (an independently managed web server, not a bridge this app started) when it
   * is older than this app, as its own updater told it over SSH; null or absent otherwise, and from
   * an older server. With `updatable`, `action_required` is "update_bridge" and that update asks it
   * to install its own update; without, it is "setup" and `reason` says why.
   */
  remote_ovis?: RemoteOvis | null;
  /**
   * The update this PC can take from here, told without being asked (the devices list's badge): absent or null
   * when it is up to date or cannot tell yet (not connected, an older server). `POST /api/machines/:id/update`
   * runs it; `updating` shows its steps. Not for this server's own PC (Settings → Updates) or a herdr-core machine.
   */
  ovis_update?: PcUpdateOffer | null;
  /** why this PC's last update from here failed, in plain words; cleared when another one starts or it succeeds */
  update_error?: string | null;
  /**
   * A connected SSH or relay PC's move to herdr-core (docs/runtime-move.md, "On another PC"), as its own
   * GET /api/runtime/move tells it. Null when that PC cannot tell (an older Ovis, or a bridge with no
   * runtime to switch); absent while it is not connected, not read yet, and for this PC and hc machines.
   */
  runtime_move?: PcMoveOffer | null;
}
/**
 * An update a PC can take from here.
 * - `bridge`: this app's bridge on an SSH PC is of another version; the bridge update replaces it (approved setup).
 * - `own`: the PC runs its own Ovis (a relay PC, direct or through the relay, or an SSH PC's own server) and its own
 *   updater offers a newer release, which it installs by revision when asked from here.
 * - `install`: an SSH PC's own Ovis cannot update itself from here (started by hand, or a supervisor too old to
 *   install by revision): this app does it over SSH (PcInstallJob), as `steps` says, then updates it.
 * `updatable` false: `reason` says why in plain words, and asking for it is refused with that reason.
 * Versions are releases without the v (`0.5.1`), null where the PC names none (a bridge).
 */
export interface PcUpdateOffer {
  how: "bridge" | "own" | "install";
  current_version: string | null;
  latest_version: string | null;
  updatable: boolean;
  reason: string | null;
  /**
   * `own`, and an `install` that restarts its Ovis and then updates it: the release on offer (its commit), which an
   * update asked for may name; only that release is installed
   */
  revision?: string | null;
  /** `install` only: what it does on that PC, in plain words, for the person to read before they start it */
  steps?: string[];
}
/**
 * POST /api/machines/install: install Ovis on a PC over SSH with the official installer, pinned to this app's
 * release (docs/remote-pcs.md). `machine_id` names a PC added here whose own Ovis cannot update itself (its offer's
 * `how: "install"`); without one, the PC is added once Ovis answers there.
 */
export type PcInstallRequest = { machine_id: string } | (SshTarget & { name?: string; machine_id?: undefined });
/** why an install over SSH stopped, for the words to show (`error` carries them in English) */
export type PcInstallFailure = "ssh_refused" | "ssh_host_key" | "ssh_unreachable" | "unsupported" | "missing_tool" | "disk" | "permission"
  | "bridge_there" | "ovis_there" | "changed" | "not_stopped" | "installer_failed" | "no_launcher" | "not_started" | "connect_failed";
/**
 * An install over SSH (GET /api/machines/install/:id). `mode`: `install` on a PC without Ovis; `replace` stops the
 * Ovis server started by hand there, then installs; `restart` restarts an Ovis whose supervisor is too old through
 * its own launcher, then updates it. `connect_job`: the setup job (GET /api/machines/setup/:id) that connects the PC.
 * SSH uses keys only (BatchMode): nothing asks for a password.
 */
export interface PcInstallJob {
  id: string;
  machine_id: string | null;
  target: SshTarget;
  mode: "install" | "replace" | "restart";
  phase: "connecting" | "checking" | "stopping" | "installing" | "starting" | "connecting_pc" | "connected" | "failed" | "cancelled";
  step: string;
  error: string | null;
  error_code: PcInstallFailure | null;
  connect_job: string | null;
}
/**
 * POST /api/machines/:id/update: the update started; its steps show on the PC's `updating`. This and update-all are
 * this PC's owner's only (403 `forbidden` otherwise), and need the `X-Herdr-Update: 1` header.
 */
export interface PcUpdateStarted { job_id: string }
/**
 * POST /api/machines/update-all: every PC with an update it can take. `started`: running now (own updates run side
 * by side); `queued`: bridge updates, which run one after another (they share one bundle download) and show
 * `updating.queued` until their turn; `skipped`: an update is offered but cannot run, with why. Up-to-date PCs are
 * not listed.
 */
export interface PcUpdateAll {
  started: { machine_id: string; job_id: string }[];
  queued: string[];
  skipped: { machine_id: string; reason: string }[];
}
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
/**
 * Its 202 answer: the PCs whose move started (each waits for its own busy panes), why the others did not,
 * and those whose answer never came: the start may have reached them, so their move status says.
 */
export interface MoveAllResponse {
  started: string[];
  refused: { machine_id: string; code: string; message: string }[];
  unknown: { machine_id: string; message: string }[];
}
/**
 * What a PC's own Ovis says of its own update (GET /api/updates there, read through the SSH tunnel).
 * Every field is that server's word, shown as text, apart from `url`, an https address only.
 */
export interface RemoteOvis {
  /** its running version and the release its updater offers, without the v; null when it names none */
  version: string | null;
  latest_version: string | null;
  /** it can install its offered update itself, asked by this app */
  updatable: boolean;
  /** why it cannot, in that server's words or this app's; null when it can */
  reason: string | null;
  /** where it answers: the SSH host and its own port, to open on that PC or through its own tailnet address */
  address: string;
  /** the HTTPS address it says Tailscale already serves it at, when it says so */
  url: string | null;
}
export const OWN_UPDATE_OFFER = "This PC runs its own Ovis";
/** A setup failure the app words in its own language from a code and its parameters (versions without the v). */
export type SetupErrorCode = { code: "own_ovis_older"; version: string | null; target: string | null };
/** A setup step the app words in its own language from a code and its parameters (versions without the v; stage as that PC's Ovis names it). */
export type SetupStepCode =
  | { code: "connecting" | "fingerprint" | "authentication" | "checking" | "review" | "installing" | "install_herdr" | "register_key" | "restart_bridge" | "start_bridge" | "own_update_connect" | "headless" | "connected" | "failed" | "timed_out" | "cancelled" }
  | { code: "install_bundle"; platform: string }
  | { code: "own_update_ask"; target: string | null }
  | { code: "own_update_running"; target: string | null; stage: string };
export function pcAlertKey(machine: Pick<Machine, "name" | "relay" | "server_id">): string {
  return machine.relay?.server_id ?? machine.server_id ?? machine.name;
}

/** GET /api/machines: with ?verify_source_boot=<id>, also that PC's freshly proved boot id */
export interface MachineRoster { machines: Machine[]; verified_source_boot?: { machine_id: string; boot_id: string } }

/** POST /api/machines/:machine_id/forward: one TCP port on the SSH PC's localhost. */
export interface MachineForwardRequest { readonly port: number; readonly bind?: string | undefined }
/** The listener on the requested local loopback address (default 127.0.0.1), not a public URL. */
export interface MachineForwardResponse { readonly url: string }

/** An explicit local listener address, never a name to resolve or a wildcard. */
export function isForwardBind(host: string): boolean {
  return host === "[::1]" || /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host);
}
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
 * arranges (its `herdr-app` document was never written, as on the desktop app's own core) Ovis keeps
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
/** why Settings cannot switch the runtime: the desktop app always serves its own herdr-core, OVIS_RUNTIME decides, the server was not started by Ovis's launcher, or herdr-core is not served on this OS */
export type RuntimeLock = "desktop" | "env" | "unmanaged" | "platform";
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
 * `bundled_unused`: the desktop app's own hc did not answer, and `version` is another hc's found in its place.
 * `newer_waiting`: the desktop app has a newer hc than its own core runs, used the next time that core starts.
 * `login_env_missing`: the core hands the terminals it starts by itself an environment the login does not have
 * (an agent's NO_COLOR); they get the login's the next time the core starts.
 */
export interface HerdrCoreFacts {
  version: string | null;
  session: string | null;
  running: boolean;
  bundled_unused?: true;
  newer_waiting?: true;
  login_env_missing?: true;
}
export interface FoundHerdrSession { socket_path: string; session?: string; label: string }
/**
 * `port`: the loopback port it answers on, to tell two on one PC apart (absent from a record saved before it was sent).
 * `newer_than_app`: it runs a newer release than this app, which must be updated before it can connect.
 */
export interface FoundOvis { socket_path: string; runtime: "herdr-core"; port?: number; newer_than_app?: true }
/**
 * `install_ovis`: an account add over SSH found no Ovis of that PC's own there; installing Ovis there (PcInstallJob) is the way on.
 * `tailscale_check`: Tailscale SSH in check mode holds the PC's login until the person approves it in a browser.
 */
const LEGACY_MACHINE_ACTIONS = ["connect", "update_bridge", "setup", "bridge_conflict", "windows_login", "windows_start_failed", "choose_herdr", "install_ovis"] as const;
export const MACHINE_ACTIONS = [...LEGACY_MACHINE_ACTIONS, "tailscale_check"] as const;
export type MachineAction = typeof MACHINE_ACTIONS[number];
/** A roster read's `actions=`: the actions this client words (a client that names none knows LEGACY_MACHINE_ACTIONS). A POST
 * whose answer carries a PC row takes MACHINE_ACTIONS as its body's `actions` instead: a managing POST takes no query. */
export const MACHINE_ACTIONS_QUERY = `actions=${MACHINE_ACTIONS.join(",")}`;

/**
 * The actions a client named (`actions=` of a roster read, a POST body's or the machine-events frame's `actions`). One
 * that names none, or an empty list, is from before the list (0.5.15 and older) and words any other action as "needs web
 * access setup".
 */
export function knownMachineActions(named: unknown): ReadonlySet<MachineAction> {
  const listed: readonly unknown[] = typeof named === "string" ? named.split(",").filter(Boolean) : Array.isArray(named) ? named : [];
  if (listed.length === 0) return new Set(LEGACY_MACHINE_ACTIONS);
  return new Set(MACHINE_ACTIONS.filter((action) => listed.includes(action)));
}
/** `ovis`: the PC's own Ovis updates itself (Machine.remote_ovis); absent for a bridge this app installs */
export interface MachineUpdate {
  /** what cancels it: DELETE /api/machines/:id/update (any update), or a setup job's cancel; empty while `queued` */
  job_id: string;
  step: string;
  progress: SetupProgress | null;
  ovis?: boolean;
  /** waiting for the bridge updates of Update all before it to finish */
  queued?: boolean;
}
/**
 * Where a bridge install is. download (the web server fetching the bundle) and upload (the
 * bundle going to the PC over SSH) count bytes; install and restart have no size.
 * rate is bytes per second over the stage so far; elapsed_ms is how long the stage has run.
 */
export interface SetupProgress { stage: "download" | "upload" | "install" | "restart"; done: number; total: number | null; rate: number | null; elapsed_ms: number }
/** Server-side PC preferences (machine-settings.json in the state directory). */
export interface MachineSettings {
  auto_update_bridges: boolean;
  /**
   * The Host's saved-PC files (machines.json, herdr-profile-state.json) that were not JSON when
   * this server started, by the name each was moved to beside them; absent when none was. Read
   * only: a PATCH ignores it.
   */
  set_aside?: string[];
}
/**
 * `account_add`: the setup also adds that PC to this PC's account (docs/account.md, "Adding a PC over SSH"): public-key SSH
 * only, a host key known or confirmed here, and that PC's own Ovis only, never a bridge this app starts.
 */
export interface SetupRequest extends SshTarget { name?: string; machine_id?: string; update_remote?: boolean; account_add?: boolean }
/** What a PC's own Ovis told an account add over SSH of itself: its public relay fields, and the account it is in. */
export interface AccountAddTarget { server_id: string; public_key: string; relay: string; label: string; account: string | null }
/**
 * That PC's relay when it answered the take of an account add over SSH: it turns the relay on and waits a while for it to
 * come online (docs/account.md, "Adding a PC over SSH"). `blocked`: why it may not run there.
 */
export interface AccountAddRelay { phase: "off" | "connecting" | "online" | "error"; blocked: "serve_only" | "identity_unreadable" | null }
/**
 * POST /api/account/ssh-add's answer: that PC is in `account`; `relay` is null where its Ovis did not say (one from before
 * this), or where the take's answer was lost and a second inspect found that PC in the account (`unanswered`).
 */
export interface AccountAddTaken { account: string; server_id: string; relay: AccountAddRelay | null; unanswered?: true }

const RELAY_PHASES: readonly unknown[] = ["off", "connecting", "online", "error"];
const RELAY_BLOCKS: readonly unknown[] = ["serve_only", "identity_unreadable", null];

/** A relay word as an account add's take passes it on, or null for anything else. */
export function accountAddRelay(value: unknown): AccountAddRelay | null {
  if (value === null || typeof value !== "object") return null;
  const { phase, blocked } = value as Record<string, unknown>;
  return RELAY_PHASES.includes(phase) && RELAY_BLOCKS.includes(blocked) ? { phase, blocked } as AccountAddRelay : null;
}
export type SetupPhase = "connecting" | "authentication" | "checking" | "approval" | "installing" | "starting" | "connected" | "failed" | "cancelled";
export interface SetupChallenge { id: string; kind: "host_key" | "secret"; prompt: string }
export interface SetupJob {
  found_herdr_sessions?: FoundHerdrSession[] | undefined;
  found_ovis?: FoundOvis[] | undefined;
  runtime?: "herdr" | "herdr-core";
  id: string;
  machine_id: string;
  phase: SetupPhase;
  step: string;
  /** step's code and parameters where the app words it itself; step keeps the server's English. Null for a PC's own notice */
  step_code?: SetupStepCode | null;
  challenge: SetupChallenge | null;
  installations: string[];
  error: string | null;
  /** error's code and parameters where the app words it itself; error keeps the server's English */
  error_code?: SetupErrorCode | null;
  /** An unsaved Windows destination may wait for login; its setup must stay in the current dialog. */
  windows_startup?: boolean;
  /**
   * set on a failed job when retrying as-is cannot connect: the user has to update the
   * bridge or approve setup. The dialog turns "update_bridge" into its update-and-connect
   * button, which a PC that was never registered cannot get from the sidebar.
   */
  action_required?: MachineAction | null;
  /**
   * ssh's latest stderr lines while the connection is being made, null otherwise. Some of them
   * ask the user to act while ssh keeps waiting (Tailscale SSH's browser check URL).
   */
  ssh_output: string | null;
  target: SshTarget;
  progress?: SetupProgress | null;
  /** the PC's own Ovis, when it is older than this app (Machine.remote_ovis): a first connect has no PC to carry it */
  remote_ovis?: RemoteOvis | null;
  /** an account add's connected job: the PC it reached, for the window to list and admit (POST /api/account/ssh-add next) */
  account_add?: AccountAddTarget;
}
export type SetupAction = { action: "answer"; challenge_id: string; answer: string } | { action: "approve" } | { action: "cancel" } | { action: "start_headless" };
/**
 * A device lost its access: revoked on this PC (`by` "pc", or the device that revoked it; docs/relay.md, "Ending access"),
 * or removed by an account record (`by` the member that signed it; docs/account.md, "Disconnect is the one control").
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
/** What a comparison asks for (docs/relay.md, "Who gets in"): pairing this PC only, or joining the account. */
export type PairingIntent = "pc" | "account";
/**
 * An account join taken outside the pairing window, as this PC's own window lists it (GET /api/relay/joins): never its
 * digits, which the owner types from the new device's screen (POST /api/relay/join). `digits`: a first join, asked while
 * the PC had no member to approve it, which the owner compares and allows or declines by a tap there.
 */
export interface OwnJoinRequest {
  id: string;
  label: string;
  asked_at: string;
  left_ms: number;
  digits?: string;
}
/**
 * A phone asking to pair through the relay by comparing digits (docs/relay.md): the six digits its
 * screen shows too, waiting for the owner to approve it until `expires_at`.
 */
export interface RelayPairingRequest {
  id: string;
  label: string;
  digits: string;
  expires_at: string;
  /** absent from an older server: `pc` */
  intent?: PairingIntent;
  /**
   * Asked while this PC waited to be added to an account (docs/account.md, "Adding a PC"): the device
   * added from shows no digits, its person types this PC's there. It follows the PC's window, so a
   * device that came by an ordinary link meanwhile has it too and shows digits to compare.
   * Absent from an older server, or when false.
   */
  local_only?: boolean;
  /**
   * How long the request still waits, counted by the PC when it told this list: a window counts down
   * from when it heard, since its own clock need not match the PC's `expires_at`. Absent from an older server.
   */
  left_ms?: number;
}
/**
 * The same request as an account member connected through the relay sees it: three candidates
 * instead of the digits, one of them the new device's, which the approver must pick
 * (`POST /api/relay/pairing` with `digits`).
 */
export interface RemotePairingRequest {
  id: string;
  label: string;
  intent: PairingIntent;
  /** empty only from an older PC, for another PC of the account, which no device approves any more: nothing to show */
  choices: [] | [string, string, string];
  expires_at: string;
  /** the new device's key (P-256 SPKI, base64url) from PAIR_REQUEST, bound by its commitment and the digits: what the approver signs an `add` for */
  key: string;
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
  | DeviceRemovedEvent
  | RelayPairingsEvent
  | RemotePairingsEvent
  | PendingRedemptionsEvent;
/**
 * A device that redeemed a code and proved its key, waiting for this PC's screen to approve that key (device table S31,
 * T71). `label` is what the device says about itself; `fingerprint` is what its own screen shows for the same key.
 */
export interface PendingKey {
  id: string;
  label: string;
  fingerprint: string;
  via: "relay" | "address";
  redeemed_at: string;
  slots: { used: number; of: number };
}
/** every device waiting for this PC's screen, after each change; to streams that may drive (approving stays on the screen) */
export interface PendingRedemptionsEvent { type: "pending-redemptions"; pending: PendingKey[] }
/** every relay pairing waiting for approval, after each change; only to the PC's own windows that may approve one */
export interface RelayPairingsEvent { type: "relay-pairings"; pairings: RelayPairingRequest[] }
/** every relay pairing waiting for approval, after each change; only to drive account members connected through the relay */
export interface RemotePairingsEvent { type: "remote-pairings"; pairings: RemotePairingRequest[] }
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
export interface BridgeIdentity {
  /** Only on an authenticated /api/bridge?discover=herdr request. */
  found_herdr_sessions?: FoundHerdrSession[];
  pid: number;
  managed_remote: boolean;
  bridge_protocol: number;
  bundle_version: string;
  socket_path: string;
  socket_id: string;
  herdr: HerdrIdentity;
}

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
