/**
 * What a PC's setup tells the person and asks of them, shared by the setup in machines.ts and the PC's own update
 * (own-update.ts): the action a setup stops for, a step's words, and the few answers and limits both use.
 */
import type { BridgeDescriptor } from "./bridge.ts";
import { REMOTE_BUNDLE_VERSION, type FoundHerdrSession, type FoundOvis, type MachineAction, type SetupErrorCode, type SetupStepCode } from "../../../../packages/protocol/machines.ts";

/** an update asked for one release while the PC offers another by now: nothing of it is installed */
export const CHANGED_OFFER = "That PC offers another release now than the one shown. Look at it again, then update.";

/** A setup step's English, from its code: what SetupJob.step says for logs and older apps */
export function setupStepWords(step: SetupStepCode): string {
  const to = (target: string | null) => target ? ` to v${target}` : "";
  switch (step.code) {
    case "connecting": return "Connecting with SSH keys and ssh-agent…";
    case "fingerprint": return "Verify the server fingerprint";
    case "authentication": return "SSH authentication required";
    case "checking": return "Checking the remote environment…";
    case "review": return "Review the changes on this PC";
    case "installing": return "Installing on this PC…";
    case "install_bundle": return `Installing verified ${step.platform} bundle…`;
    case "install_herdr": return "Installing herdr with its own installer…";
    case "register_key": return "Registering the app SSH key…";
    case "restart_bridge": return "Restarting the verified remote bridge…";
    case "start_bridge": return "Starting the remote bridge…";
    case "own_update_ask": return `Asking this PC's own Ovis to update itself${to(step.target)}…`;
    case "own_update_running": return `This PC's own Ovis is updating itself${to(step.target)}: ${OWN_UPDATE_STEPS[step.stage] ?? step.stage}…`;
    case "own_update_connect": return "Connecting to this PC's updated Ovis…";
    case "headless": return "Starting without Windows sign-in…";
    case "connected": return "Connected";
    case "failed": return "Connection failed";
    case "timed_out": return "Connection timed out";
    case "cancelled": return "Cancelled";
  }
}

export const BRIDGE_ANSWER_MS = 15_000;

/**
 * What the person adding the PC is told when the request through the standing tunnel to its bridge
 * fails (#1960): ssh resets the connection when nothing listens on the PC's 127.0.0.1 at that port,
 * as with an Ovis older than this fix that runs with HOST set to another address.
 */
export function bridgeUnreachable(descriptor: BridgeDescriptor, error: unknown): string {
  const at = `127.0.0.1:${descriptor.port}`;
  if (descriptor.managed_remote) return `The bridge on this PC does not answer at ${at} through SSH. Reconnect after checking the remote bridge.`;
  if ((error as Error | null)?.name === "TimeoutError") return `This PC's Ovis did not answer at ${at} through SSH within ${BRIDGE_ANSWER_MS / 1000} seconds. Reconnect after checking that it runs.`;
  return `This PC's Ovis does not answer at ${at} through SSH. If it runs with HOST set to another address, update it or set HOST=127.0.0.1 there, restart it, then add the PC again.`;
}

/**
 * What answered the app's SSH forward on this PC gave no handshake with the bridge's key (bridge-channel.ts), so the token
 * was not sent: another program here took the forward's port, before ssh could bind it.
 */
/**
 * A path the PC's bridge registrations are read from that is a link, or that another account could write (remote-host.ts):
 * nothing there is trusted, no token goes to the bridge it names and no fallback is taken.
 */
/**
 * The home folder above ~/.ovis/bridges that another account could change (group or world write, or not this account's
 * or root's): nothing under it is trusted, no token goes to a bridge it names and no fallback is taken (remote-host.ts).
 */
export const homeUnsafe = (path: string): string => `This PC's home folder ${path} can be changed by other accounts, so Ovis did not trust it. Run chmod g-w,o-w ~ on that PC, then try again.`;
export class HomeUnsafe extends Error {
  constructor(path: string) { super(homeUnsafe(path)); }
}
export class RegistryUnsafe extends Error {
  constructor(path: string) { super(registryUnsafe(path)); }
}
export const registryUnsafe = (path: string): string => `This PC's bridge registration at ${path} is a link, or other users could change it, so Ovis did not trust it. Fix the permissions on ${path}: owned by you, not writable by group or others, and not a link.`;
/**
 * A command the check of those folders runs that the PC's shell could not find (remote-host.ts posixTools): the check
 * could not judge them, so nothing there was trusted. Told as that, never as a folder others could change (#7044).
 */
export const toolMissing = (commands: string): string => `Ovis could not check this PC's home folder and ~/.ovis/bridges, so it did not trust them: ${commands} cannot be found on that PC. Install ${commands} there, then try again.`;
export class ToolMissing extends Error {
  constructor(commands: readonly string[]) { super(toolMissing(commands.join(", "))); }
}

export const BRIDGE_PORT_TAKEN = "Another program on this computer answered on the port Ovis opened for its SSH connection to this PC, so Ovis did not send it this PC's access key. Reconnect to try another port; if this keeps happening, close that program.";
export class BridgePortTaken extends Error {
  constructor() { super(BRIDGE_PORT_TAKEN); }
}

/**
 * a PC whose bridge advertised the protected channel before (bridge-pins.ts) and whose registration now names none: a
 * forged registration or a rolled-back bridge, never reached without the channel (bridge-proof.ts bridgeTransport)
 */
/**
 * A registration read only from the folder older releases used that names a protected channel: the old folder is the
 * fallback for bridges too old for the channel, so one offering it there was not written by such a bridge. Refused, its
 * token never sent.
 */
export const BRIDGE_LEGACY_CHANNEL = "This PC's bridge registration in the folder older releases used offers a protected connection, which only Ovis's own folder may do, so Ovis did not send it its key. Update Ovis on that PC, and check what runs there if you did not change it.";
export const BRIDGE_CHANNEL_GONE = "This PC's bridge used a protected connection before and now offers none, so Ovis did not send it its key. Update Ovis on that PC, and check what runs there if you did not change it.";

/**
 * a bridge this app started that would have to be stopped to update it, but that is not stoppable (bridge-proof.ts): no
 * start time this PC can read back tells it from a process that took its pid, or the PC has no handle to stop it through
 * (a Mac), so it is not stopped
 */
export const BRIDGE_UNPINNED = "Ovis cannot stop this PC's older bridge safely from here, because it cannot be sure the program it would stop is that bridge. Stop that bridge on the PC, then reconnect; herdr sessions keep running.";

/** the words for a bridge this app started that runs another version: it is updated through the setup */
export const UPDATE_BRIDGE = "This PC runs a bridge from a different version. Update the bridge to reconnect; herdr sessions keep running.";

/** A bundle newer than this app's: never this app's to replace, whichever app started it. */
export function newerBundle(version: unknown): boolean {
  return typeof version === "string" && /^\d+$/.test(version) && Number(version) > Number(REMOTE_BUNDLE_VERSION);
}

export const OWN_UPDATE_STEPS: Record<string, string> = { download: "downloading", dependencies: "installing dependencies", typecheck: "type-checking", build: "building", restart: "restarting" };

export const OWN_CHECK_RUNNING = "That PC's Ovis is still checking for updates; this PC tries again shortly.";

export class MachineActionRequired extends Error {
  constructor(message: string, readonly action: MachineAction, readonly newerServer = false, readonly foundHerdrSessions?: FoundHerdrSession[], readonly foundOvis?: FoundOvis[], readonly code?: SetupErrorCode) { super(message); }
}

export const newerBridge = (version: string): string => `This PC uses a newer bridge (v${version}); this app requires v${REMOTE_BUNDLE_VERSION}. Update this app, then reconnect. The remote bridge was left running.`;

/**
 * An independently managed web server (Ovis run on that PC, not a bridge this app started) is never
 * this app's to update. Whichever side is behind is the one to update: that server through its own
 * Settings, or this app when that server is the newer one.
 */
export const independentBridge = (version: string): string => newerBundle(version)
  ? `This socket uses an independently managed web server of a newer version (v${version}); this app requires v${REMOTE_BUNDLE_VERSION}. Update this app in Settings → Updates, then reconnect; that server was left running.`
  : "This socket uses an independently managed web server. Update it through its own Settings, then reconnect; it was left running.";

export const OWN_OVIS_AWAY = "This PC's own Ovis is not running; this PC tries again until it is back. If it stays away, start it on that PC.";

/** a choice offered for a live Ovis of this account's that cannot answer right now: nothing is started in its place */
export const OWN_OVIS_UNANSWERED = "Ovis on this PC is running but not answering right now. Try it again in a moment, or start a new herdr here.";

/**
 * The Ovis chosen for this PC is gone (no registration, or its process not running). A reconnect waits for it as for an
 * own Ovis that is away (#2047): after a reboot SSH answers before that Ovis has started. A setup in its dialog asks.
 */
export const OWN_OVIS_GONE = "Start Ovis on that PC, or start a new herdr here";
