/**
 * A PC's preparation over SSH (MachineManager.prepare): find or choose the server it reaches there, ask for and run what
 * it needs installed or updated, start a bridge where none answers, and verify the one it keeps. The manager's state and
 * steps come through PrepareManager, read each time they are used.
 */
import { BRIDGE_PROTOCOL, type BridgeIdentity, type FoundHerdrSession, type FoundOvis, OWN_UPDATE_OFFER, REMOTE_BUNDLE_VERSION, type RemoteOvis, type SetupJob, type SetupProgress, type SetupStepCode, type SshTarget } from "../../../../packages/protocol/machines.ts";
import type { JobState, Runtime } from "./machines.ts";
import { sshClient, SshConnection } from "./ssh.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import type { ownUpdateOffer } from "./own-update.ts";
import { legacyRegistrations, detectHost, HERDR_INSTALL_CMD, type HostInspection, installLockOwner, type RemoteHost } from "./remote-host.ts";
import { BRIDGE_UNPINNED, BridgePortTaken, independentBridge, MachineActionRequired, newerBridge, newerBundle, OWN_CHECK_RUNNING, OWN_OVIS_AWAY, OWN_OVIS_GONE, OWN_OVIS_UNANSWERED, UPDATE_BRIDGE } from "./machine-setup.ts";
import { sameSshSession } from "./herdr-profiles.ts";
import { shellQuote } from "../access/machine-security.ts";
import { leftoverStopCommand, channelReady, coreSocketConfined, ownedRegistration, registeredBridge, stoppable, stopRegisteredBridge } from "./bridge-proof.ts";
import { carriesChannelBundle } from "./remote-bundle.ts";
import { remoteIdentity, remotePin } from "./bridge-pins.ts";
import { parseFoundHerdrSessions, throwawayPath, validHerdrSocket } from "../../herdr-host/herdr-discovery.ts";
import { herdrCliVersion, MIN_HERDR_VERSION, supportedHerdrVersion } from "../../herdr/version.ts";
import { isCoreAdapterSocket } from "../../herdr-core/pipe.ts";
import { installPlanFor } from "./pc-install.ts";
import { join } from "node:path";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { WAITING_FOR_WINDOWS_LOGIN } from "../../herdr-host/windows-herdr-start.ts";

/** what a verified bridge answers: its tunnel's endpoint and what it says of itself */
type VerifiedBridge = { endpoint: { url: string; token: string }; identity: BridgeIdentity };

/** What a PC's preparation asks of the manager (MachineManager.prepare): its state and steps, each read when used. */
export interface PrepareManager {
  readonly stopped: boolean;
  readonly previewProfile: boolean;
  readonly sshDir: string;
  readonly stateDir: string;
  readonly machines: ReadonlyMap<string, Runtime>;
  stage(job: JobState, phase: SetupJob["phase"], step: SetupStepCode | string): void;
  verify(ssh: SshConnection, descriptor: BridgeDescriptor, expectedSocket: string, forReplacement?: boolean, discover?: boolean): Promise<VerifiedBridge>;
  progress(job: JobState, stage: SetupProgress["stage"], done: number, total: number | null): void;
  ownOffer(ssh: SshConnection, descriptor: BridgeDescriptor, target: SshTarget, signal?: AbortSignal): ReturnType<typeof ownUpdateOffer>;
  wait(job: JobState): Promise<string>;
  runOwnUpdate(job: JobState, ssh: SshConnection, host: RemoteHost, descriptor: BridgeDescriptor, expectedSocket: string, offer: RemoteOvis): Promise<BridgeDescriptor>;
  mayManageBridge(runtime: Runtime): boolean;
  cancelJob(id: string, timedOut?: boolean, asked?: boolean): void;
  pause(signal?: AbortSignal): Promise<void>;
  /** whether this bridge slot of a PC (bridge-pins.ts remotePin) has advertised the protected channel before */
  bridgePinned(pin: string): boolean;
}

export const ACCOUNT_ADD_BRIDGE_ONLY = "That PC runs only a bridge this app started, not Ovis of its own. Install Ovis on it, then add it to your account.";

export const ACCOUNT_ADD_NO_OVIS = "Ovis is not running on that PC. Install it there, then add it to your account.";

const ACCOUNT_ADD_WINDOWS = "Adding a Windows PC to your account over SSH is not supported yet. Sign in or scan the QR code on its Ovis page instead.";

const PREVIEW_LEAVES_OWN_OVIS = "This PC runs its own Ovis, which this preview app leaves alone: it neither connects to that Ovis nor updates it. Use the released Ovis app for this PC.";

/** A PC's own Ovis offered as a choice: its loopback port and whether it is newer than this app tell apart two on one PC. */
const foundOvis = (descriptor: BridgeDescriptor, bundleVersion: unknown): FoundOvis => ({
  socket_path: descriptor.socket_path, runtime: "herdr-core",
  ...(Number.isInteger(descriptor.port) && descriptor.port >= 1 && descriptor.port <= 65535 ? { port: descriptor.port } : {}),
  ...(newerBundle(bundleVersion) ? { newer_than_app: true as const } : {}),
});

/** the chosen Ovis serves its herdr-core from a socket that is not the SSH account's own (coreSocketConfined): that socket is never used */
const OWN_OVIS_SOCKET_REFUSED = "The Ovis chosen on this PC serves herdr-core from a socket that is not this SSH account's own, so it was not used. Choose again, or start a new herdr here.";

const ownUpdateOffered = (offer: RemoteOvis): string => `${OWN_UPDATE_OFFER}${offer.version ? ` v${offer.version}` : ""}, older than this app. Update it${offer.latest_version ? ` to v${offer.latest_version}` : ""} to reconnect; it updates itself, and herdr sessions keep running.`;

const ownUpdateRefused = (offer: RemoteOvis): string => `${independentBridge(REMOTE_BUNDLE_VERSION)} It cannot be updated from here: ${offer.reason}`;

/**
 * One preparation's state, shared by its phases (prepareRun): what the manager hands it, then what each phase learns
 * of the PC, set by the phase that computes it. A field some paths never set (currentBridge, ownUpdate) reads as
 * undefined there, as the local it replaces did.
 */
interface PrepareContext {
  readonly manager: PrepareManager;
  readonly runtime: Runtime;
  readonly job: JobState | undefined;
  /** settles the preparation: the last phase's end, or a phase's error, in the turn it happens */
  readonly done: () => void;
  readonly fail: (error: unknown) => void;
  generation: number;
  ssh: SshConnection;
  target: SshTarget;
  session: SshTarget["session"];
  moving: boolean;
  host: RemoteHost;
  inspection: HostInspection;
  listedHere: boolean;
  platform: HostInspection["platform"];
  expectedSocket: string;
  candidates: HostInspection["descriptors"];
  asked: boolean;
  adding: boolean;
  offered: { remote_ovis: Runtime["machine"]["remote_ovis"]; installFix: Runtime["installFix"]; remoteRevision: Runtime["remoteRevision"] };
  herdrPath: HostInspection["herdrPath"];
  descriptors: HostInspection["descriptors"];
  descriptor: HostInspection["descriptors"][number] | undefined;
  stalePid: number | null;
  update: boolean;
  currentBridge: VerifiedBridge | undefined;
  ownUpdate: RemoteOvis | undefined;
  hasBundle: boolean;
  /** this app carries a bridge bundle of its own that answers the channel, for the PC's platform (carriesChannelBundle) */
  ownBundle: boolean;
  installs: string[];
  verified: VerifiedBridge;
}

/**
 * The registered bridge this preparation would update or replace, proved to be the one registered: through its tunnel
 * when it answers the proof, and what it says of itself; else (one too old to, never sent its token) on the PC, where
 * the process at its pid must be the one that registered it, and what its registration says. Null when neither holds.
 */
async function replaceable(c: PrepareContext, descriptor: BridgeDescriptor): Promise<Pick<BridgeDescriptor, "pid" | "managed_remote" | "bundle_version"> | null> {
  if (channelReady(descriptor)) return (await c.manager.verify(c.ssh, descriptor, c.expectedSocket, true)).identity;
  return await registeredBridge(c.ssh, c.host.kind, descriptor) ? descriptor : null;
}

/**
 * Whether this app replaces this bridge by itself with one that answers the channel: a bridge it started with none, a
 * channel bundle of its own for the PC's platform (carriesChannelBundle), and a stop bound to the process (stoppable). The
 * tunnel's rule reads the same answer (bridge-proof.ts bridgeTransport), so a bridge this is false for falls back instead.
 */
function channelUpdate(c: PrepareContext, d: BridgeDescriptor): boolean {
  return d.managed_remote !== false && !channelReady(d) && c.ownBundle && stoppable(d, c.host.kind, c.platform);
}

/**
 * Whether a registration is of this app's version and reachable as it is. A bridge of this app's with no protected channel
 * (bridge-channel.ts) is not, when this app can replace it by itself (channelUpdate): that bundle, whatever version number
 * it shares with the published one, is installed in its place (a v60 bridge on a build before `remote-v61` is published).
 * Otherwise it is current, and the tunnel reaches it as before the channel (bridge-proof.ts bridgeTransport's fallback).
 */
function current(c: PrepareContext, d: BridgeDescriptor): boolean {
  return d.bridge_protocol === BRIDGE_PROTOCOL && d.bundle_version === REMOTE_BUNDLE_VERSION && !channelUpdate(c, d);
}

function learnServer(c: PrepareContext, seen: Pick<BridgeDescriptor, "managed_remote">, verified = false) {
  if (c.runtime.generation !== c.generation || c.job?.abort.signal.aborted || c.manager.stopped) return;
  // A descriptor is a hint, not a transfer of an independent server's ownership.
  // Keep that server's retry guard until a managed successor actually answers.
  if (seen.managed_remote && !verified) return;
  const own = seen.managed_remote ? null : { ...c.target };
  if (c.moving) c.runtime.move!.ownOvisAt = own;
  else if (own) c.runtime.ownOvisAt = own; else delete c.runtime.ownOvisAt;
}

function ownRefused(c: PrepareContext, offer: RemoteOvis, refusal: MachineActionRequired, update: JobState) {
  const left: RemoteOvis | null = refusal.newerServer ? null : { ...offer, version: null, latest_version: null, updatable: false, reason: refusal.message };
  update.public.remote_ovis = left;
  if (c.runtime.generation === c.generation && !c.moving) c.runtime.machine.remote_ovis = left;
}

async function localSessions(c: PrepareContext) {
  let sessions: FoundHerdrSession[] = [];
  try { sessions = await c.host.discoverSessions?.(c.ssh, c.inspection) ?? []; c.listedHere = !!c.host.discoverSessions && c.inspection.bundleReady; }
  catch (error) {
    if (!(error instanceof Error) || !c.ssh.connected()) throw error;
    // A bundle that cannot run discovery, or an answer that does not parse, leaves no verified choices, but still
    // requires the owner.
    sessions = [];
  }
  if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
  return sessions;
}

async function coreUnavailable(c: PrepareContext) {
  return new MachineActionRequired(OWN_OVIS_GONE, "choose_herdr", false, await localSessions(c));
}

// the chosen Ovis is gone: a reconnect (or an update that asks nobody) waits for it, starting nothing in its place; a
// setup the user started in its dialog gets the choice at once
async function ownOvisGone(c: PrepareContext) {
  return !c.job || c.job.auto ? new Error(OWN_OVIS_GONE) : await coreUnavailable(c);
}

// the chosen Ovis, proven this account's and live, did not prove what it is (no answer, an HTTP error): it still runs,
// and stays the choice it was. A reconnect (or an update that asks nobody) waits for it, starting nothing: right after a
// reboot it may answer before its core adapter is ready. A setup the user started gets the choice at once
async function chosenOvisFailed(c: PrepareContext) {
  return !c.job || c.job.auto ? new Error(OWN_OVIS_UNANSWERED)
  : new MachineActionRequired(OWN_OVIS_UNANSWERED, "choose_herdr", false, await localSessions(c), [{ socket_path: c.target.own_ovis!, runtime: "herdr-core" }]);
}

// what already serves the expected socket (a live bridge registered for it, or herdr answering there) is connected as
// before: a saved PC that reconnects to it is never stopped by a choice nobody asked for.
async function servedAlready(c: PrepareContext): Promise<false | "bridge" | "herdr" | "socket"> {
  for (const d of c.inspection.descriptors) if (d.socket_path === c.expectedSocket && Number.isSafeInteger(d.pid) && d.pid > 0 && await c.host.alive(c.ssh, d.pid)) return "bridge";
  const status = await c.host.chosenSocketStatus?.(c.ssh, c.inspection, c.expectedSocket);
  if (status !== null && status !== undefined) return status === "usable" && "herdr";
  return (await c.ssh.run(`s=${shellQuote(c.expectedSocket)}; test ! -L "$s" && test -S "$s" && test "$(stat -c %u "$s" 2>/dev/null || stat -f %u "$s")" = "$(id -u)" && echo served || true`)).trim() === "served" && "socket";
}

/** The PC as SSH finds it: its host kind and inspection, and the refusals that need nothing more. */
async function detect(c: PrepareContext): Promise<void> {
  try {
    c.generation = c.runtime.generation;
    c.ssh = c.runtime.ssh!;
    c.target = c.job?.public.target ?? c.runtime.machine.target!;
    c.session = c.target.session;
    c.moving = !!c.job && (!sameSshSession(c.target, c.runtime.machine.target!) || c.target.herdr_socket !== c.runtime.machine.target!.herdr_socket || c.target.own_ovis !== c.runtime.machine.target!.own_ovis);
    ({ host: c.host, inspection: c.inspection } = await detectHost(c.ssh, c.session, c.target.herdr_socket));
    // who the PC is, for the pins of its bridges (bridge-pins.ts): read before anything is asked of a bridge
    c.runtime.remoteIdentity = remoteIdentity(c.inspection.hostKeys ?? [], c.inspection.login ?? "", `${c.target.destination}:${c.target.port ?? ""}`);
    // the old folder, only as the fallback, for the sockets this connect is for, each by its own slot's pin
    // (bridge-proof.ts legacyRegistrations)
    const identity = c.runtime.remoteIdentity;
    c.inspection.descriptors.push(...await legacyRegistrations(c.ssh, c.host, c.inspection.descriptors, [c.inspection.expectedSocket, ...(c.target.own_ovis ? [c.target.own_ovis] : [])], (socket) => c.manager.bridgePinned(remotePin(identity, socket))));
    // the owner's socket an account add needs is POSIX only (apps/host/account/recovery.ts); a Windows PC adds itself by its number
    if (c.job?.accountAdd && c.host.kind !== "posix") throw new MachineActionRequired(ACCOUNT_ADD_WINDOWS, "setup");
    if (c.job) c.job.defaultSocket = !c.session && !!c.target.herdr_socket && c.inspection.expectedSocket === c.inspection.defaultSocket;
    // the account's herdr sessions by the confined rule (apps/host/herdr-host/herdr-discovery.ts), for when no Ovis there lists them
    // listedHere: that PC could list them: only this app's runtime there applies the rule (without one, none are listed)
    c.listedHere = false;
    if (c.job && c.host.kind === "windows") c.job.public.windows_startup = c.moving || !c.manager.machines.has(c.runtime.machine.id);
    ({ platform: c.platform } = c.inspection);
    c.expectedSocket = c.inspection.expectedSocket;
    if (c.target.own_ovis && c.manager.previewProfile) throw new MachineActionRequired(PREVIEW_LEAVES_OWN_OVIS, "setup");
    if (c.target.own_ovis && c.host.kind !== "posix") throw new MachineActionRequired("Choosing this PC's Ovis server over SSH requires Linux or macOS", "setup");
    c.candidates = c.manager.previewProfile ? [] : c.inspection.descriptors.filter((d) => d?.managed_remote === false && typeof d.socket_path === "string" && d.socket_path !== c.expectedSocket);
    // The core adapter is not a TUI socket. Discover the account's own registered Ovis and prove
    // its loopback endpoint before offering it; an explicit selection is checked anew on each try.
    // Unasked, it is offered only in a setup the user started: a reconnect (or an update that asks nobody) of a PC saved
    // without an Ovis chosen connects as before, whatever runs beside it (its herdr may answer with no bridge in front yet)
    c.asked = !!c.job && !c.job.auto;
    // an account add looks for that PC's own Ovis whether or not the PC was added here before
    c.adding = c.asked && !c.job!.fromInstall && (c.job!.accountAdd !== undefined || !c.manager.machines.has(c.runtime.machine.id));
  } catch (error) {
    c.fail(error);
    return;
  }
  void chooseOwnOvis(c);
}

/** A PC with an Ovis of its own and no socket chosen yet: that Ovis is chosen, or the person is asked. */
async function chooseOwnOvis(c: PrepareContext): Promise<void> {
  try {
    if (c.host.kind === "posix" && !c.target.herdr_socket && !c.target.start_new_herdr && (c.target.own_ovis || c.asked && c.candidates.length > 0 && (c.adding || !await servedAlready(c)))) {
      const found: FoundOvis[] = [];
      const sessions = new Map<string, FoundHerdrSession>();
      let answered = false, unlisted = false, named = false;
      // why a candidate of this account's gave no proof it holds its token (bridge-proof.ts provenTunnel): another program on
      // this PC answered its forward, or it is too old to prove itself. Either is told as it is, never as "not answering"
      let refusal: BridgePortTaken | MachineActionRequired | undefined;
      if (c.target.own_ovis) {
        const chosen = c.inspection.descriptors.find((d) => d?.managed_remote === false && d.socket_path === c.target.own_ovis);
        if (!chosen || !Number.isSafeInteger(chosen.pid) || chosen.pid <= 0 || !await c.host.alive(c.ssh, chosen.pid)) throw await ownOvisGone(c);
      }
      for (const candidate of c.inspection.descriptors) {
        if (candidate?.managed_remote !== false || typeof candidate.socket_path !== "string") continue;
        if (c.target.own_ovis && candidate.socket_path !== c.target.own_ovis) continue;
        if (!c.target.own_ovis && candidate.socket_path === c.expectedSocket) continue;
        let owned = false;
        try {
          owned = await ownedRegistration(c.ssh, candidate);
          if (!owned) continue;
          const proved = await c.manager.verify(c.ssh, candidate, candidate.socket_path, true, true);
          if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
          if (proved.identity.pid !== candidate.pid || proved.identity.managed_remote !== false || proved.identity.herdr.runtime !== "herdr-core") continue;
          found.push(foundOvis(candidate, proved.identity.bundle_version));
          answered = true;
          const listed = proved.identity.found_herdr_sessions;
          if (listed === undefined) unlisted = true;
          else { if (listed.length) for (const row of parseFoundHerdrSessions(listed, c.inspection.home)) sessions.set(row.socket_path, row); named = true; }
        } catch (error) {
          if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw error;
          if (owned && (error instanceof BridgePortTaken || error instanceof MachineActionRequired)) refusal ??= error;
          // A stale or inaccessible registration grants no connection and no permission to start anything. A live one of
          // this account's whose identity could not be established right now (no answer, an HTTP error) stays a choice: it
          // is neither dropped nor replaced by a new herdr. Only one proven not owned or not live is dropped (above).
          // Unasked, its runtime is told by its socket: a TUI herdr's ends in /herdr.sock, the core adapter's never does.
          // Only the core adapter's own name (isCoreAdapterSocket) is one: any other could never be connected to
          if (owned && !validHerdrSocket(candidate.socket_path) && isCoreAdapterSocket(candidate.socket_path)) { found.push(foundOvis(candidate, candidate.bundle_version)); unlisted = true; }
        }
      }
      if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
      const offer = async (message: string) => {
        if (unlisted) for (const row of await localSessions(c)) sessions.set(row.socket_path, row);
        return new MachineActionRequired(message, "choose_herdr", false, [...sessions.values()], found);
      };
      if (c.target.own_ovis) {
        if (!found.length) throw await coreUnavailable(c);
        if (!answered) throw refusal ?? (!c.job || c.job.auto ? new Error(OWN_OVIS_UNANSWERED) : await offer(OWN_OVIS_UNANSWERED));
        c.expectedSocket = c.target.own_ovis;
      } else if (c.adding && answered && found.length === 1 && !c.session) {
        // A PC added beside its one answering Ovis connects to it, whatever else runs there, with nothing to choose: a herdr
        // session instead is named under the dialog's advanced settings
        c.target.own_ovis = found[0]!.socket_path;
        c.expectedSocket = c.target.own_ovis;
      } else if (found.length) {
        const choice = answered ? "Choose this PC's Ovis server or a running herdr session." : refusal?.message ?? OWN_OVIS_UNANSWERED;
        const served = c.adding && await servedAlready(c);
        if (!served) throw await offer(choice);
        if (unlisted) { for (const row of await localSessions(c)) sessions.set(row.socket_path, row); unlisted = false; }
        if (served === "socket" && !sessions.has(c.expectedSocket)) {
          if (named) throw await offer(choice);
          // Not beside an Ovis that does not answer: that PC connects as before. Nor for a session named in the dialog: only
          // the default session's socket is saved as herdr to start (job.defaultSocket), so the named one's row would save
          // the PC with that socket, and after that PC restarts its bridge would say the session no longer runs instead of
          // starting it by its name
          if (!c.session && answered && !c.listedHere) {
            // the default session is asked about too, though a throwaway one is not listed
            if (!throwawayPath(c.expectedSocket, c.inspection.home)) sessions.set(c.expectedSocket, { socket_path: c.expectedSocket, label: "Default session" });
            throw await offer(choice);
          }
        }
        if (sessions.has(c.expectedSocket)) throw await offer(choice);
      }
    }
  } catch (error) {
    c.fail(error);
    return;
  }
  void findBridge(c);
}

/** The bridge registered for the socket this PC uses, and what refuses it before anything is installed. */
async function findBridge(c: PrepareContext): Promise<void> {
  try {
    c.offered = { remote_ovis: c.runtime.machine.remote_ovis, installFix: c.runtime.installFix, remoteRevision: c.runtime.remoteRevision };
    if (!c.moving) { c.runtime.machine.remote_ovis = null; c.runtime.remoteRevision = undefined; c.runtime.installFix = undefined; }
    ({ herdrPath: c.herdrPath } = c.inspection);
    if (c.herdrPath && !c.target.own_ovis) {
      const installed = herdrCliVersion(await c.host.herdrVersion(c.ssh, c.herdrPath));
      if (!supportedHerdrVersion(installed)) throw new Error(`The installed herdr is incompatible. Update it to ${MIN_HERDR_VERSION} or newer before connecting. It was left unchanged.`);
    }
    c.ownBundle = await carriesChannelBundle(c.platform);
    // what the tunnel's rule reads for this PC (bridge-proof.ts bridgeTransport): a bridge this build can update is never
    // reached without the channel
    c.runtime.channelUpdate = (d) => channelUpdate(c, d);
    c.descriptors = c.inspection.descriptors.filter((d) => d.socket_path === c.expectedSocket);
    c.descriptor = c.descriptors.find((d) => current(c, d)) ?? c.descriptors[0];
    // a descriptor whose bridge is gone (a crash, a reboot, a Windows kill): the next bridge
    // replaces it, but until then it is still the first one listed
    c.stalePid = null;
    if (c.descriptor) {
      if (!Number.isInteger(c.descriptor.pid) || c.descriptor.pid < 1) throw new Error("Invalid bridge process identity");
      learnServer(c, c.descriptor);
      if (!(await c.host.alive(c.ssh, c.descriptor.pid))) { c.stalePid = c.descriptor.pid; c.descriptor = undefined; }
    }
    // a live bridge for a chosen socket is reused only once the PC verifies that socket by the rule its bridge applies
    // (this account's, a socket and no link, inside its herdr dirs, answering). Otherwise it is never taken: the bridge
    // started below checks the socket again and says why
    if (c.descriptor && c.target.herdr_socket && c.host.kind !== "windows" && await c.host.chosenSocketStatus?.(c.ssh, c.inspection, c.target.herdr_socket) !== "usable") {
      c.stalePid = c.descriptor.pid;
      c.descriptor = undefined;
    }
    if (c.target.own_ovis && !c.descriptor) throw await ownOvisGone(c);
    if (c.manager.previewProfile && c.descriptor && !c.descriptor.managed_remote) throw new MachineActionRequired(PREVIEW_LEAVES_OWN_OVIS, "setup");
    // an account add lands only on that PC's own Ovis: never on a bridge this app runs there, nor one it would install
    // or start in its place (nothing below installs or starts anything for it)
    if (c.job?.accountAdd && c.descriptor?.managed_remote !== false) {
      throw c.descriptor !== undefined || c.inspection.descriptors.some((d) => d.managed_remote === true)
        ? new MachineActionRequired(ACCOUNT_ADD_BRIDGE_ONLY, "setup")
        : new MachineActionRequired(ACCOUNT_ADD_NO_OVIS, "install_ovis");
    }
    // The PC's own Ovis is away (#2047): the PC waits for it, as for a PC that cannot be reached, and nothing of this
    // app's is installed or started in its place, by a reconnect or by an update that asks nobody. Only a setup the
    // user reviews in its dialog may start this app's bridge there.
    if (!c.descriptor && c.runtime.ownOvisAt && sameSshSession(c.runtime.ownOvisAt, c.target) && (!c.job || c.job.auto)) {
      if (!c.moving && c.offered.installFix) { c.runtime.machine.remote_ovis = c.offered.remote_ovis ?? null; c.runtime.installFix = c.offered.installFix; c.runtime.remoteRevision = c.offered.remoteRevision; }
      throw new Error(OWN_OVIS_AWAY);
    }
  } catch (error) {
    c.fail(error);
    return;
  }
  void decideUpdate(c);
}

/** Whether the bridge found is updated, by this app or by the PC's own Ovis. */
async function decideUpdate(c: PrepareContext): Promise<void> {
  try {
    c.update = c.job?.update === true;
    if (c.descriptor && c.update && current(c, c.descriptor)) {
      try { c.currentBridge = await c.manager.verify(c.ssh, c.descriptor, c.expectedSocket); }
      catch (error) {
        if (c.target.own_ovis && !(error instanceof MachineActionRequired || error instanceof BridgePortTaken)) throw await chosenOvisFailed(c);
        if (error instanceof MachineActionRequired && error.action === "update_bridge") {
          throw new MachineActionRequired("The running bridge is incompatible with this app. Another app may have reconnected with a different version. Update or disconnect the other app, then reconnect here. The remote bridge was left running.", "bridge_conflict");
        }
        throw error;
      }
      c.update = false;
    }
    // Automatic updates can install the bundle before the later stop/replacement
    // verification. A managed descriptor cannot grant those writes over a remembered
    // independent server: verify the live successor first, without discarding its guard.
    if (c.runtime.ownOvisAt && sameSshSession(c.runtime.ownOvisAt, c.target) && c.descriptor?.managed_remote
      && (c.update || !current(c, c.descriptor))) {
      const owner = await replaceable(c, c.descriptor);
      if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
      if (owner?.managed_remote === false) throw new MachineActionRequired(independentBridge(owner.bundle_version), "setup", newerBundle(owner.bundle_version));
      if (owner?.managed_remote !== true || owner.pid !== c.descriptor.pid) throw new Error("Bridge process verification failed; no update was authorized");
      if (newerBundle(owner.bundle_version)) throw new MachineActionRequired(newerBridge(owner.bundle_version), "bridge_conflict", true);
    }
    if (c.descriptor && c.descriptor.managed_remote && newerBundle(c.descriptor.bundle_version)) throw new MachineActionRequired(newerBridge(c.descriptor.bundle_version), "bridge_conflict");
    // a bridge of this app's that this update would stop, but that cannot be told from a process that took its pid, or
    // stopped through a handle bound to it (a Mac): never stopped from here, and nothing is installed for it first. A person
    // stops it there (no update repeats on its own for this)
    if (c.update && c.descriptor?.managed_remote && !c.descriptor.legacy && !stoppable(c.descriptor, c.host.kind, c.platform)) {
      throw new MachineActionRequired(BRIDGE_UNPINNED, "setup");
    }
    if (c.descriptor && (c.update || !current(c, c.descriptor))) {
      if (!c.descriptor.managed_remote) {
        if (newerBundle(c.descriptor.bundle_version)) throw new MachineActionRequired(independentBridge(c.descriptor.bundle_version), "setup");
        const { revision: offeredRevision, fix, ...offer } = await c.manager.ownOffer(c.ssh, c.descriptor, c.target, c.job?.abort.signal);
        if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
        if (!c.moving) { c.runtime.machine.remote_ovis = offer; c.runtime.remoteRevision = offeredRevision; c.runtime.installFix = installPlanFor(fix, c.host.kind, c.descriptor.pid, c.target, c.descriptor.token, c.descriptor.socket_path); }
        if (c.job) { c.job.public.remote_ovis = offer; c.job.offeredRevision = offeredRevision; }
        if (!offer.updatable) throw offer.reason === OWN_CHECK_RUNNING ? new Error(OWN_CHECK_RUNNING) : new MachineActionRequired(ownUpdateRefused(offer), "setup");
        if (!c.update) throw new MachineActionRequired(ownUpdateOffered(offer), "update_bridge", false, undefined, undefined, { code: "own_ovis_older", version: offer.version, target: offer.latest_version });
        c.ownUpdate = offer;
        c.update = false;
        if (c.job) c.job.own = true;
      } else if (!c.update) throw new MachineActionRequired(UPDATE_BRIDGE, "update_bridge");
    }
  } catch (error) {
    c.fail(error);
    return;
  }
  void approveInstalls(c);
}

/** What is installed or updated, shown and approved before any of it runs. */
async function approveInstalls(c: PrepareContext): Promise<void> {
  try {
    c.hasBundle = c.inspection.bundleReady;
    if (!c.descriptor && !c.hasBundle && c.inspection.bundleOlder && !c.job) throw new MachineActionRequired("This PC has the bridge runtime of a different version. Update the bridge to reconnect; herdr sessions keep running.", "update_bridge");
    c.installs = [];
    if (c.ownUpdate) c.installs.push(`Ask this PC's own Ovis to install its update${c.ownUpdate.latest_version ? ` v${c.ownUpdate.latest_version}` : ""} through its own updater, then reconnect (herdr sessions keep running)`);
    if (c.update) c.installs.push(c.descriptor?.legacy
      ? "Download and verify the bridge runtime, then start a new bridge beside the older one, which is left running (herdr sessions keep running)"
      : "Download and verify the bridge runtime, then restart this bridge (herdr sessions keep running)");
    if (!c.descriptor && !c.hasBundle) c.installs.push(c.host.bundleDescription);
    if (!c.descriptor && !c.herdrPath) c.installs.push(c.host.installHerdr ? `herdr 0.9.3 through its own installer (${HERDR_INSTALL_CMD})` : "Bundled herdr 0.9.3 (existing installations are preserved)");
    if (!c.descriptor && c.job) c.installs.push("Start the loopback bridge and, only if absent, the herdr daemon");
    // an account add enrolls no key of this app's on that PC
    if (c.ssh.usedSecret && !c.job?.accountAdd) c.installs.push("Register a dedicated SSH public key for automatic reconnection");
    if (c.installs.length) {
      if (!c.job) throw new MachineActionRequired("Remote setup needs approval. Use Reconnect / setup on this PC.", "setup");
      c.job.public.installations = c.installs;
      // an automatic bridge update was approved by the app update (or the tap that started it)
      if (!c.job.auto) {
        c.manager.stage(c.job, "approval", { code: "review" });
        await c.manager.wait(c.job);
      }
      c.job.installationApproved = c.update || !c.descriptor;
      if (c.update || !c.descriptor && !c.hasBundle) { c.manager.stage(c.job, "installing", { code: "install_bundle", platform: c.platform }); await c.host.installBundle(c.ssh, c.platform, c.job.abort.signal, { cacheDir: join(c.manager.stateDir, "bundles"), owner: installLockOwner(c.manager.stateDir, c.target), onProgress: (stage, done, total) => c.manager.progress(c.job!, stage, done, total) }); }
      if (!c.descriptor && !c.herdrPath && c.host.installHerdr) { c.manager.stage(c.job, "installing", { code: "install_herdr" }); c.herdrPath = await c.host.installHerdr(c.ssh); }
      if (c.ssh.usedSecret && !c.job.accountAdd) {
        c.manager.stage(c.job, "installing", { code: "register_key" });
        const path = join(c.manager.sshDir, c.runtime.machine.id);
        if (!existsSync(path)) {
          // Generate privately until the job still owns this destination. A cancelled job
          // must neither publish a late key nor delete a replacement job's credentials.
          const directory = mkdtempSync(join(c.manager.sshDir, "keygen-"));
          const temporary = join(directory, "key");
          try {
            const keygen = Bun.spawn([sshClient().keygen, "-q", "-t", "ed25519", "-N", "", "-C", `ovis:${c.runtime.machine.id}`, "-f", temporary], { stdout: "ignore", stderr: "pipe" });
            if (await keygen.exited !== 0) throw new Error("Could not generate the dedicated SSH key");
            if (c.job.abort.signal.aborted || c.runtime.generation !== c.generation || c.manager.stopped) throw new Error("Setup cancelled");
            renameSync(temporary + ".pub", path + ".pub");
            renameSync(temporary, path);
          } finally { rmSync(directory, { recursive: true, force: true }); }
        }
        chmodSync(path, 0o600);
        const publicKey = readFileSync(path + ".pub", "utf8").trim();
        await c.host.authorizeKey(c.ssh, "no-agent-forwarding,no-X11-forwarding,no-pty " + publicKey);
        // A separate master proves the new key actually works without a password.
        const proof = new SshConnection({ ...c.target, identity_file: path }, c.manager.sshDir, path, true);
        try { await proof.start(); await (c.host.kind === "windows" ? proof.runPowerShell("Write-Output ok") : proof.run("true")); } finally { proof.close(); }
      }
    }
  } catch (error) {
    c.fail(error);
    return;
  }
  void runUpdates(c);
}

/** The PC's own update, or the restart of this app's bridge on the newer bundle. */
async function runUpdates(c: PrepareContext): Promise<void> {
  try {
    if (c.ownUpdate && c.job && c.descriptor) {
      try { c.descriptor = await c.manager.runOwnUpdate(c.job, c.ssh, c.host, c.descriptor, c.expectedSocket, c.ownUpdate); }
      catch (error) {
        if (error instanceof MachineActionRequired) ownRefused(c, c.ownUpdate, error, c.job);
        throw error;
      }
    }
    // an older bridge found only in the old folder is never stopped from here: a process known from that folder alone may
    // be one planted there. A new bridge starts beside it (its own folder, its own ports), and the PC's row says the older
    // one is still running, once, with the one command that stops only it
    if (c.update && c.job && c.descriptor?.legacy && c.descriptor.managed_remote) {
      if (!c.runtime.machine.leftover_bridge) {
        c.runtime.machine.leftover_bridge = { command: leftoverStopCommand(c.descriptor, c.host.kind) };
        console.warn(`ssh_bridge_left_running reason=old_folder_only machine=${c.runtime.machine.id}`);
      }
      // the older one is still registered there: never taken for the bridge started below
      c.stalePid = c.descriptor.pid;
      c.descriptor = undefined;
    }
    if (c.update && c.job && c.descriptor) {
      if (!c.descriptor.managed_remote) throw new Error("This socket uses an independently managed web server. Update it through its own Settings; it was left running.");
      const running = await replaceable(c, c.descriptor);
      if (running?.managed_remote !== true || running.pid !== c.descriptor.pid) throw new Error("Bridge process verification failed; no process was stopped");
      if (newerBundle(running.bundle_version)) throw new MachineActionRequired(newerBridge(running.bundle_version), "bridge_conflict");
      if (c.job.abort.signal.aborted || c.runtime.generation !== c.generation || c.manager.stopped) throw new Error("Setup cancelled");
      c.manager.stage(c.job, "starting", { code: "restart_bridge" });
      c.manager.progress(c.job, "restart", 0, null);
      if (!await stopRegisteredBridge(c.ssh, c.host.kind, c.descriptor, c.platform)) throw new Error("Bridge process verification failed; no process was stopped");
      const deadline = Date.now() + 10_000;
      while (await c.host.alive(c.ssh, c.descriptor.pid)) {
        if (c.job.abort.signal.aborted || c.manager.stopped) throw new Error("Setup cancelled");
        if (Date.now() >= deadline) throw new Error("The old bridge did not stop; retry the update after checking it on the PC");
        await Bun.sleep(100);
      }
      c.stalePid = c.descriptor.pid;
      c.descriptor = undefined;
    }
  } catch (error) {
    c.fail(error);
    return;
  }
  void startBridge(c);
}

/** No bridge answers: the bundle and herdr installed where needed, and a bridge started. */
async function startBridge(c: PrepareContext): Promise<void> {
  try {
    if (!c.descriptor && !c.manager.mayManageBridge(c.runtime) && !c.job) throw new MachineActionRequired("The saved herdr machine needs a web bridge. Set it up here; the SSH address and session are already filled in.", "setup");
    if (!c.descriptor) {
      if (c.job?.abort.signal.aborted || c.runtime.generation !== c.generation || c.manager.stopped) throw new Error("Setup cancelled");
      if (c.job) c.manager.stage(c.job, "starting", { code: "start_bridge" });
      let notice: string | null = null;
      let waitingForLogin = false;
      do {
        if (c.job?.abort.signal.aborted || c.runtime.generation !== c.generation || c.manager.stopped) throw new Error("Setup cancelled");
        const headless = c.job?.headlessStart === true;
        if (c.job) c.job.headlessStart = false;
        await c.host.start(c.ssh, { session: c.session, herdrPath: c.herdrPath, inspection: c.inspection, ...(headless ? { headless: true } : {}), ...(c.target.herdr_socket ? { herdr_socket: c.target.herdr_socket } : {}), ...(c.target.start_new_herdr ? { start_new_herdr: true } : {}) });
        notice = null;
        // Windows allows 30 seconds for the desktop launcher, then 30 for herdr
        // readiness. Leave a further ten seconds for bridge registration.
        const pollLimit = c.host.kind === "windows" ? 280 : 40;
        for (let i = 0; i < pollLimit; i++) {
          if (c.job?.abort.signal.aborted || c.runtime.generation !== c.generation || c.manager.stopped) throw new Error("Setup cancelled");
          const strict = await c.host.descriptors(c.ssh);
          const identity = c.runtime.remoteIdentity;
          c.descriptor = [...strict, ...await legacyRegistrations(c.ssh, c.host, strict, [c.expectedSocket], (socket) => identity === undefined || c.manager.bridgePinned(remotePin(identity, socket)))]
            .find((d) => d.socket_path === c.expectedSocket && d.pid !== c.stalePid);
          // A fresh bridge writes ~/.ovis/bridges before the legacy folder; re-read strict once if it raced between the two calls.
          if (c.descriptor?.legacy) {
            const retry = (await c.host.descriptors(c.ssh)).find((d) => d.socket_path === c.expectedSocket && d.pid !== c.stalePid);
            if (retry) c.descriptor = retry;
          }
          // a PC's own Ovis that registered there meanwhile is not the bridge started here: a preview leaves it alone
          if (c.descriptor && c.manager.previewProfile && !c.descriptor.managed_remote) throw new MachineActionRequired(PREVIEW_LEAVES_OWN_OVIS, "setup");
          if (c.descriptor) break;
          const found = await c.host.foundSessions?.(c.ssh, c.inspection);
          if (found?.gone) throw new MachineActionRequired("The herdr session chosen for this PC is no longer running. Start it on that PC and reconnect, or choose again.", "choose_herdr", false, found.sessions);
          // a startup the PC stopped for sessions found there: those it may offer (none, past the test sessions) or a new herdr
          if (found) throw new MachineActionRequired("A herdr session is already running on this PC. Choose it, or start a new one.", "choose_herdr", false, found.sessions);
          if (!headless) notice = await c.host.startupNotice?.(c.ssh, c.session) ?? null;
          if (notice) break;
          await Bun.sleep(250);
        }
        if (!c.descriptor && !headless && !notice) notice = await c.host.startupNotice?.(c.ssh, c.session) ?? null;
        const startupAction = notice === WAITING_FOR_WINDOWS_LOGIN ? "windows_login" : "windows_start_failed";
        if (notice && c.job?.auto && c.job.update) throw new MachineActionRequired(notice, startupAction);
        if (notice && c.job) {
          if (!waitingForLogin) {
            waitingForLogin = true;
            clearTimeout(c.job.timer);
            c.job.timer = setTimeout(() => c.manager.cancelJob(c.job!.public.id, true), 600_000);
            c.job.timer.unref();
          }
          if (!c.job.headlessStart) {
            c.job.public.action_required = startupAction;
            if (!c.moving) { c.runtime.machine.action_required = startupAction; c.runtime.machine.error = notice; }
            c.manager.stage(c.job, "starting", notice);
          }
          do {
            await c.manager.pause(c.job.abort.signal);
            if (c.job.abort.signal.aborted || c.runtime.generation !== c.generation || c.manager.stopped) throw new Error("Setup cancelled");
          } while (c.job.public.action_required === "windows_start_failed");
        }
      } while (!c.descriptor && notice && c.job);
      if (!c.descriptor) {
        if (notice) throw new MachineActionRequired(notice, notice === WAITING_FOR_WINDOWS_LOGIN ? "windows_login" : "windows_start_failed");
        throw new Error(`Bridge did not start. Check ${c.host.logHint} on the PC.`);
      }
      if (c.job?.public.action_required === "windows_login" || c.job?.public.action_required === "windows_start_failed") c.job.public.action_required = null;
      if (c.runtime.machine.action_required === "windows_login" || c.runtime.machine.action_required === "windows_start_failed") c.runtime.machine.action_required = null;
    }
  } catch (error) {
    c.fail(error);
    return;
  }
  void verifyAndPublish(c);
}

/** The bridge kept is verified, and its endpoint and herdr published to the runtime. */
async function verifyAndPublish(c: PrepareContext): Promise<void> {
  try {
    learnServer(c, c.descriptor!);
    try { c.verified = c.currentBridge ?? await c.manager.verify(c.ssh, c.descriptor!, c.expectedSocket); }
    catch (error) {
      if (c.ownUpdate && c.job && error instanceof MachineActionRequired) ownRefused(c, c.ownUpdate, error, c.job);
      if (c.target.own_ovis && !(error instanceof MachineActionRequired || error instanceof BridgePortTaken)) throw await chosenOvisFailed(c);
      throw error;
    }
    if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
    if (c.target.own_ovis) {
      try {
        if (c.verified.identity.pid !== c.descriptor!.pid || c.verified.identity.managed_remote !== false || c.verified.identity.herdr.runtime !== "herdr-core" || !await ownedRegistration(c.ssh, c.descriptor!)) throw await coreUnavailable(c);
      } catch (error) {
        if (error instanceof MachineActionRequired) throw error;
        throw await coreUnavailable(c);
      }
      // right before it is used, on every path here (a fresh try, a live server reused, a retry): the very socket it
      // reported is this account's own, in its own herdr-core folder. This app starts nothing for a chosen Ovis: that
      // server reaches its socket by this path itself, and since only the account (or root) can change a folder on it,
      // the socket checked here (its device and inode, as the server reported them just before) stays the one it uses
      if (!await coreSocketConfined(c.ssh, c.target.own_ovis, c.verified.identity.socket_id)) throw new MachineActionRequired(OWN_OVIS_SOCKET_REFUSED, "choose_herdr", false, await localSessions(c));
      if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
    }
    if (c.verified.identity.pid !== c.descriptor!.pid) throw new Error("Bridge process verification failed; ownership was not changed");
    if (c.runtime.generation !== c.generation || c.manager.stopped || c.job?.abort.signal.aborted) throw new Error("Setup cancelled");
    learnServer(c, c.verified.identity, true);
    if (c.job?.accountAdd) {
      // proved over its own credential just now: the process registered there is that PC's own Ovis, not a bridge
      if (c.verified.identity.managed_remote !== false || c.descriptor!.managed_remote !== false) throw new MachineActionRequired(ACCOUNT_ADD_BRIDGE_ONLY, "setup");
      c.job.accountAdd.remoteSocket = c.descriptor!.recover_socket;
    }
    c.runtime.endpoint = c.verified.endpoint;
    if (c.moving) c.runtime.move!.herdr = c.verified.identity.herdr; else c.runtime.machine.herdr = c.verified.identity.herdr;
    if (c.job) c.job.public.runtime = c.verified.identity.herdr.runtime ?? "herdr";
  } catch (error) {
    c.fail(error);
    return;
  }
  c.done();
}

export function prepareRun(manager: PrepareManager, runtime: Runtime, job?: JobState): Promise<void> {
  // Each phase starts the next as its last step, and the last one settles the preparation: no phase boundary adds a
  // turn of the event loop, and the caller resumes right after the last step or the throw, as it did before the split.
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  void detect({ manager, runtime, job, done: resolve, fail: reject } as PrepareContext);
  return promise;
}
