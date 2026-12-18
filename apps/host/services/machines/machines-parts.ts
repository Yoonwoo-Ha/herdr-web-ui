/**
 * MachineManager's types, constants and small helpers (machines.ts): the runtime and job state shapes, the error classes,
 * the release checks, the messages the manager shows, and the pane-status and relay-PC helpers it calls.
 */
import type { AccountAddTarget, Machine, MachineSettings, PcUpdateOffer, SetupJob, SetupStepCode, SshTarget } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { alertStatus } from "../../../../packages/protocol/notify-policy.ts";
import type { FinishEpochLedger } from "../../panes/finish-epoch-ledger.ts";
import { appBuild } from "../updates/app-revision.ts";
import { type SshConnection, waitsOnTailscale } from "./ssh.ts";
import { isWssOrigin, type RelayOffer, SERVER_ID_PATTERN } from "../../../../packages/mux/relay-offer.ts";
import type { InstallPlan } from "./pc-install.ts";
import type { WebForwards } from "./port-forward.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { AccountPcError } from "./account-pc-offer.ts";
import { RelayAdmissionTimeoutError } from "../../../../packages/mux/relay-channel.ts";
import { MuxProtocolError, PAIR_PC_INELIGIBLE } from "../../../../packages/mux/relay-mux.ts";
import { type RelayPcKey, RelayPcOutdated, RelayPcRefused, type RelayPcTunnel, type RouteProbes, type WindowRelayPcKey } from "./relay-pc.ts";
import { importPublicKey } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import type { MachineBridge } from "../../herdr-core/machine-bridge.ts";
import type { AccountAddChannel } from "./account-add-channel.ts";
import { addressOrigin, type AddressPcForward } from "./address-pc.ts";

/** a PC keeps the six-digit code in its offer for 10 minutes at most (apps/host/services/access/devices.ts) */
export const RELAY_FOUND_MS = 10 * 60_000;
/** the account service keeps an admission for 10 minutes: a key made for another PC of the account waits no longer */
export const ACCOUNT_PC_MS = 10 * 60_000;
/** shared across every tab viewing this PC: cap automatic status checks well below the relay's 30 connections/min limit */
export const ACCOUNT_PC_CHECK_WINDOW_MS = 60_000;
export const ACCOUNT_PC_CHECKS_PER_WINDOW = 8;
export const ACCOUNT_PC_NEGATIVE_CACHE_MS = 1_000;
export const ACCOUNT_PC_CHECK_CACHE_MAX = 128;

export class WindowPcError extends Error {
  constructor(readonly code: "invalid_body" | "already_listed" | "machine_unavailable" | "offer_changed", message: string) { super(message); }
}

export class WindowSignatureTimeout extends Error {
  constructor() { super("The desktop window did not sign in time."); }
}

export interface WindowChallenge { readonly id: string; readonly server_id: string; readonly nonce: string }
export interface WindowSigner { send(line: WindowChallenge | { ready: true; retained?: string[] }): void; close(): void }




/** A key this PC made for another PC of the account (startAccountPc), in memory only, and its comparison while one runs. */
export type HeldAccountPc = { offer: RelayOffer; key: RelayPcKey; id: string; name: string; at: number; running?: { comparison: AbortController; done: Promise<void> } | undefined };

export type StoredMachine = { id: string; name: string; enabled: boolean; snapshot?: SessionSnapshot | null }
  & ({ kind?: "ssh"; target: SshTarget; server_id?: string; bridge_fallback?: true } | { kind: "relay"; relay: NonNullable<Machine["relay"]> } | { kind: "address"; address: string });
export interface Runtime {
  machine: Machine;
  ssh?: SshConnection | undefined;
  webForwards?: WebForwards | undefined;
  tunnel?: RelayPcTunnel | undefined;
  windowKey?: WindowRelayPcKey;
  forward?: AddressPcForward | undefined;
  routeProbes?: RouteProbes;
  hc?: { id: string; name: string; bridge?: MachineBridge | undefined };
  endpoint?: { url: string; token: string } | undefined;
  observer?: WebSocket | undefined;
  retry?: ReturnType<typeof setTimeout> | undefined;
  /** when `retry` runs, by `now` (Machine.retry_in_ms) */
  retryAt?: number;
  triedAt?: number;
  poll?: ReturnType<typeof setInterval>;
  refreshTimer?: ReturnType<typeof setTimeout> | undefined;
  abort?: AbortController | undefined;
  attempts: number;
  /**
   * when, by `now`, the first of the tries to connect that failed in a row since the session was last up failed
   * (Machine.failing_ms); a session lost is not a failed try, nor a try that waits on a person (a Windows sign-in)
   */
  failingSince?: number | undefined;
  generation: number;
  refreshing: boolean;
  refreshQueued: boolean;
  snapshotRevision: number;
  terminals: Set<() => void>;
  acceptedEpoch?: string | undefined;
  candidate?: SessionSnapshot | undefined;
  candidateRun?: string | undefined;
  verification?: SourceCheck | undefined;
  updateCancelled?: boolean;
  /**
   * The SSH address (destination, port, session) whose socket the PC's own Ovis (an independently managed web
   * server) serves, as that PC last showed it: while none runs there, the PC waits for that server instead of
   * starting this app's bridge (prepare). A server that stops removes its descriptor, so this is all that tells a
   * restarting one from a PC without a bridge. Another address, set up in the PC's dialog, is not told by it.
   */
  ownOvisAt?: SshTarget;
  channelUpdate?: ((descriptor: BridgeDescriptor) => boolean) | undefined; // this app can replace that bridge with one answering the channel (prepare-run.ts)
  remoteIdentity?: string | undefined; // who the PC is, for its bridges' pins (bridge-pins.ts), as its last setup read it
  move?: { herdr?: Machine["herdr"]; snapshot?: SessionSnapshot; snapshotServer?: string | undefined; ownOvisAt?: SshTarget | null } | undefined;
  finishes: FinishEpochLedger;
  ownOffer?: PcUpdateOffer | null | undefined;
  /** the release that offer names (its latest_revision): an update asked for installs only that one */
  offerRevision?: string | undefined;
  /** the release an SSH PC's own Ovis, older than this app, offered at its last connect (remote_ovis): only that one is installed */
  remoteRevision?: string | undefined;
  offerTimer?: ReturnType<typeof setInterval> | undefined;
  offerReading?: number | undefined;
  ownJob?: { id: string; abort: AbortController; finished?: Promise<void>; asked?: boolean } | undefined;
  installFix?: (InstallPlan & { target: SshTarget }) | undefined;
  moveWatch?: { timer?: ReturnType<typeof setTimeout>; reading: boolean; again: boolean } | undefined;
}
export class PcUpdateRefused extends Error {}
export interface JobState {
  ownCancel?: (() => Promise<string>) | undefined;
  closing?: boolean;
  cancelling?: Promise<void>;
  update: boolean;
  /** Explicit consent for the next Windows cold-start attempt only. Never persisted. */
  headlessStart?: boolean;
  timedOut?: boolean;
  installationApproved?: boolean;
  /** started by the server for a PC whose bridge is out of date: key-only SSH, approval already given */
  auto: boolean;
  fromInstall?: boolean;
  defaultSocket?: boolean;
  public: SetupJob;
  abort: AbortController;
  pending?: { resolve(value: string): void; reject(error: Error): void } | undefined;
  ssh?: SshConnection | undefined;
  timer: ReturnType<typeof setTimeout>;
  runtime?: Runtime;
  own?: boolean;
  /** the release the person was shown: another one on offer by then is refused, never installed (runOwnUpdate) */
  expectedRevision?: string;
  offeredRevision?: string | undefined;
  stageStartedAt: number;
  finished: Promise<void>;
  /**
   * An account add over SSH (docs/account.md, "Adding a PC over SSH"): the owner's recovery socket of the PC's own Ovis as
   * its registration names it, then that socket forwarded over this job's connection and the PC it answered for. Only
   * that connection, while its PC keeps the generation it had then, takes the add (accountTake). The channel is the
   * forward's only user, and closes it after the take, on any error, and when the job fails or is cancelled.
   */
  accountAdd?: { remoteSocket?: string | undefined; channel?: AccountAddChannel; reached?: { channel: AccountAddChannel; ssh: SshConnection; generation: number; serverId: string } };
}

/** Why an account add over SSH could not finish (accountTake). */
export class AccountAddError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AccountAddError";
  }
}

/** A PC's own word on itself for an account add, kept only when its ID is its key's and its relay is a wss origin. */
export function accountAddTarget(value: unknown): AccountAddTarget | null {
  if (value === null || typeof value !== "object") return null;
  const { server_id, public_key, relay, label, account } = value as Record<string, unknown>;
  if (typeof server_id !== "string" || !SERVER_ID_PATTERN.test(server_id) || typeof public_key !== "string" || typeof relay !== "string" || !isWssOrigin(relay)) return null;
  if (typeof label !== "string" || label.length > 48 || (account !== null && (typeof account !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(account)))) return null;
  let key: Uint8Array;
  try { key = importPublicKey(public_key); } catch { return null; }
  return deriveServerId(key) === server_id ? { server_id, public_key, relay, label, account } : null;
}

export const ACCOUNT_ADD_OLD_OVIS = "That PC's Ovis is too old to be added over SSH. Update it there, then try again.";
export const DEFAULT_SETTINGS: MachineSettings = { auto_update_bridges: true };
export const INSTALL_FROM_CARD = "This PC needs Ovis installed again over SSH, which changes more on it than an update: read what it does first, then start it for this PC alone.";
export const OWN_UPDATES_AT_ONCE = 4;
export const TERMINAL = new Set<SetupJob["phase"]>(["connected", "failed", "cancelled"]);
export const RELAY_PC_UPDATES = "A PC added through the relay runs its own Ovis, which updates itself: use Update on its card.";
export const ADDRESS_PC_UPDATES = "A PC added by its address runs its own Ovis, which updates itself: use Update on its card.";
export function savedOrigin(value: unknown): value is string {
  try { return addressOrigin(value) === value; } catch { return false; }
}
export const JOBS_FULL = "Finish or cancel the current connection jobs first";
export const SETUP_JOBS_AT_ONCE = 4;
export const DEFAULT_SESSION_ONLY = "Installing from here sets Ovis up for herdr's default session only, and this PC is added with a named session. Install it on that PC, or add it without a session.";
export const UNREAD_RELEASE = "That PC's Ovis did not tell which release it would install, so it was not updated from here. Reconnect it, then try again.";
const NEWER_THAN_APP = "That release is newer than this app, which would then refuse to connect to that PC: update this app first, then this PC.";
const UNKNOWN_RELEASE = "That PC offers a release that does not tell its version, so this app cannot check that it would still connect to that PC: update it on that PC.";
const releaseRank = (version: string): number[] | null => {
  const parts = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-beta\.(\d{1,6}))?$/.exec(version);
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3]), parts[4] === undefined ? Infinity : Number(parts[4])] : null;
};
export function sameRelease(a: string | null | undefined, b: string): boolean {
  const [x, y] = [a ? releaseRank(a.replace(/^v/, "").replace(/\+.*$/, "")) : null, releaseRank(b.replace(/^v/, "").replace(/\+.*$/, ""))];
  return !!x && !!y && x.every((part, i) => part === y[i]);
}
function newerThanThisApp(version: string | null | undefined): boolean {
  if (!version) return false;
  const [a, b] = [releaseRank(version), releaseRank(appBuild.version())];
  if (!a || !b) return true;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}
/** why an offered own update may not be started from here: a release past this app (which would then refuse that PC), or one it cannot check */
export function pastThisApp(offer: { updatable: boolean; latest_version: string | null } | null | undefined): string | null {
  if (!offer?.updatable) return null;
  return !offer.latest_version ? UNKNOWN_RELEASE : newerThanThisApp(offer.latest_version) ? NEWER_THAN_APP : null;
}
// A preview app (the Mac staging profile) runs its own Ovis in a home of its own, so the Ovis it finds on a PC over SSH
// is always another, released one: it never connects to that one, updates it or takes it into the preview's account
export const PREVIEW_INSTALLS_NOTHING = "A preview app installs and starts no Ovis on another PC: install it on that PC itself.";
export const PREVIEW_NO_ACCOUNT_ADD = "A preview app adds no PC to its account over SSH: it would take that PC's own Ovis into the preview's test account.";
export const NOT_CONNECT_APPROVED = "Connect this PC first: it was added from herdr, and connecting it here was not approved yet.";
export const NOT_BRIDGE_APPROVED = "Review the bridge update in this PC's dialog first: it was added from herdr without approving this app's bridge.";
/**
 * how often a PC's move badge is read again: every minute, and every 5 s while its move waits or runs.
 * Each read has that PC build its whole plan, so not more often.
 */
export const MOVE_OFFER_MS = { idle: 60_000, active: 5000 };
export const HC_MACHINE_MANAGED = "This PC is a machine of herdr-core: add, rename or remove it with `hc machine` or in the Herdr app.";
export const SOURCE_CHECK_INTERVAL_MS = 1000;
export const DEMANDED_RETRY_INTERVAL_MS = 5000;
export interface SourceCheck { token: number; promise: Promise<string | null>; abort: AbortController }
export type SourceProof = { boot_id: string } | { refused: "unknown" | "interval" | "unverified" };

export function olderOrderRead(cached: SessionSnapshot | null | undefined, incoming: SessionSnapshot): boolean {
  return !!cached && typeof cached.order_epoch === "string" && cached.order_epoch === incoming.order_epoch
    && Number.isSafeInteger(cached.read_seq) && Number.isSafeInteger(incoming.read_seq) && incoming.read_seq! < cached.read_seq!;
}

export function actionStep(action: "approve" | "answer"): SetupStepCode {
  return { code: action === "approve" ? "installing" : "connecting" };
}


/**
 * Why a bridge refused verification, read from its error envelope. Only the code is trusted:
 * the bridge's own message carries paths of that PC and is never shown.
 */
export function verificationFailure(status: number, body: unknown): string {
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  // a bridge older than `socket_missing` answers a missing socket with 500 internal_error and stat's ENOENT
  if (error?.code === "socket_missing" || error?.code === "internal_error" && typeof error.message === "string" && error.message.startsWith("ENOENT")) return "herdr is not running for this session on the PC (its socket is missing). Start herdr there, then reconnect.";
  if (error?.code === "connect_failed") return "herdr is not answering on the PC (its socket is there, but nothing listens). Restart herdr there, then reconnect.";
  return `Bridge verification failed (${status}). Reconnect after checking the remote bridge.`;
}


/**
 * ssh's refusals: the PC answered, and only a password or a new host key gets past them. The
 * remote denial reads "user@host: Permission denied (publickey,…)."; a local key file ssh cannot
 * read ("Identity file … not accessible: Permission denied.") is only a warning before it connects.
 */
export const SSH_REFUSED = /Permission denied \(|Host key verification failed|IDENTIFICATION HAS CHANGED|Too many authentication failures/i;

export const OWN_UPDATE_POLL_MS = 2000;
export const OWN_UPDATE_START_MS = 60_000;
export const OWN_CHECK_WAIT_MS = 30_000;



/** What a setup decided before its job runs (MachineManager.setup -> runSetup). */
export interface SetupRun {
  readonly ssh: SshConnection;
  readonly auto: boolean;
  readonly keysOnly: boolean | undefined;
  readonly runtime: Runtime;
  readonly generation: number;
  readonly switchingSession: boolean;
  readonly machineId: string;
  readonly existing: Runtime | undefined;
  readonly target: SshTarget;
  readonly moving: boolean;
  readonly resumeRetry: boolean;
}

/**
 * A try Tailscale held for the person's approval (Tailscale SSH in check mode): the PC waits on them, as on a sign-in, so no
 * failed try is counted, and the try after it comes at once, since the approval is the person's and lets the next try in.
 */
export function waitsOnApproval(runtime: Runtime, message: string): boolean {
  if (runtime.machine.kind !== "ssh" || !waitsOnTailscale(message)) return false;
  runtime.machine.action_required = "tailscale_check"; runtime.failingSince = undefined; runtime.attempts = 0;
  return true;
}

export function paneAfterStatus(p: HerdrPane, message: Extract<ServerMessage, { type: "pane-status" }>): HerdrPane {
  const { background_tasks: before, background_wait: _waited, turn_failed: _failed, plan: planBefore, context: contextBefore, finish_id: _finish, copilot_processing: processing, core_status_time: oldTime, ...pane } = p;
  const tasks = message.background_tasks === undefined ? before : message.background_tasks > 0 ? message.background_tasks : undefined;
  const plan = message.plan === undefined ? planBefore : message.plan ?? undefined;
  const context = message.context === undefined ? contextBefore : message.context ?? undefined;
  const started = message.agent_status === "working" && p.agent_status !== "working";
  const sample = started && processing === false ? undefined : processing;
  const time = message.core_status_time ?? (message.agent_status === p.agent_status ? oldTime : undefined);
  return { ...pane, agent_status: message.agent_status, ...(time ? { core_status_time: time } : {}), ...(sample === undefined ? {} : { copilot_processing: sample }), ...(message.finish_id === undefined ? {} : { finish_id: message.finish_id }), ...(tasks === undefined ? {} : { background_tasks: tasks }), ...(message.background_wait ? { background_wait: true } : {}), ...(message.turn_failed ? { turn_failed: true } : {}), ...(plan === undefined ? {} : { plan }), ...(context === undefined ? {} : { context }) };
}

export function snapshotAfterStatus(snapshot: SessionSnapshot, message: Extract<ServerMessage, { type: "pane-status" }>): SessionSnapshot {
  return { ...snapshot, finish_epoch: message.finish_epoch, panes: snapshot.panes.map((pane) => {
    if (pane.pane_id === message.pane_id) return paneAfterStatus(pane, message);
    if (snapshot.finish_epoch === message.finish_epoch) return pane;
    const { finish_id: _finish, ...rest } = pane;
    return rest;
  }) };
}

export function accountPcFailure(error: unknown, { confirmationSent, aborted }: { confirmationSent: boolean; aborted: boolean }): AccountPcError {
  if (aborted) return new AccountPcError("cancelled", "Cancelled. Nothing was added.", { cause: error });
  if (error instanceof RelayPcOutdated) return new AccountPcError("outdated", error.message, { cause: error });
  if (confirmationSent) {
    for (let at: unknown = error; at instanceof Error; at = at.cause) {
      if (at instanceof MuxProtocolError && at.code === "resource_exhausted") {
        return new AccountPcError("throttled", "Too many connections right now. Try again shortly.", { cause: error });
      }
      if (at instanceof RelayAdmissionTimeoutError || (at instanceof MuxProtocolError && at.code === "timeout")) {
        return new AccountPcError("unanswered", "That PC did not finish adding this one in time. Nothing was added.", { cause: error });
      }
      if (at instanceof MuxProtocolError && (at.code === "auth_failed" || at.code === "auth_revoked")) {
        if (at.code === "auth_failed" && at.message === PAIR_PC_INELIGIBLE) {
          return new AccountPcError("refused", "That PC can no longer accept the connection. Check account access and try again.", { cause: error });
        }
        return new AccountPcError("declined", "That PC did not let this one in. Nothing was added.", { cause: error });
      }
    }
  }
  if (error instanceof RelayPcRefused) return new AccountPcError("refused", "That PC did not take the request. Check account access and the Ovis version on that PC.", { cause: error });
  return new AccountPcError("offline", `That PC could not be reached through the relay: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}

/** A PC that admitted this one only to watch says so, so no device here is offered writes that PC refuses. */
export function viewOnlyFrom(runtime: Runtime, tunnel: RelayPcTunnel): void {
  const { machine } = runtime;
  if (runtime.windowKey) {
    // a PC the own window opened: everyone else here watches it, and the window drives it only if that PC lets its key
    machine.view_only = true;
    if (tunnel.role === "drive") machine.own_window_drives = true; else delete machine.own_window_drives;
    return;
  }
  if (tunnel.role === "watch") machine.view_only = true; else delete machine.view_only;
}

export function forAlerts(panes: readonly HerdrPane[]): HerdrPane[] {
  return panes.map((pane) => pane.background_wait ? { ...pane, agent_status: alertStatus(pane.agent_status, true) } : pane);
}
