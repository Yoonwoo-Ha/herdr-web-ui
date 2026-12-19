import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type AccountAddTarget, type BridgeIdentity, type Machine, type PcInstallJob, type PcInstallRequest, type PcUpdateOffer, type SetupAction, type SetupJob, type SetupRequest, type SshTarget } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { runtimeIncompatibility } from "../../runtime/capabilities.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import type { ConnectionDiagnostics } from "../../platform/connection-diagnostics.ts";
import type { HerdrProfileState } from "./herdr-profile-state.ts";
import { samePort, sameSshSession } from "./herdr-profiles.ts";
import { appBuild } from "../updates/app-revision.ts";
import { validateTarget } from "../access/machine-security.ts";
import { readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";
import { SshConnection } from "./ssh.ts";
import { appRelease, samePc, type InstallConnect, type PcInstaller } from "./pc-install.ts";
import { BRIDGE_ANSWER_MS, bridgeUnreachable, independentBridge, MachineActionRequired, newerBridge, newerBundle, OWN_CHECK_RUNNING, OWN_OVIS_AWAY, OWN_OVIS_GONE, OWN_OVIS_UNANSWERED, setupStepWords } from "./machine-setup.ts";
import type { PrepareManager } from "./prepare-run.ts";
import type { OwnUpdateManager } from "./own-update.ts";
import { warmSshAddresses } from "./ssh-address.ts";
import { actionStep, ADDRESS_PC_UPDATES, HC_MACHINE_MANAGED, JOBS_FULL, type JobState, pastThisApp, PcUpdateRefused, PREVIEW_INSTALLS_NOTHING, PREVIEW_NO_ACCOUNT_ADD, RELAY_PC_UPDATES, type Runtime, sameRelease, SETUP_JOBS_AT_ONCE, type SetupRun, SSH_REFUSED, TERMINAL, UNREAD_RELEASE, verificationFailure, waitsOnApproval } from "./machines-parts.ts";

/** How a setup was asked for (MachineManager.setup): by the server for an update, or as an install's own connect. */
export interface SetupOptions { auto?: boolean; expectedRevision?: string; keysOnly?: boolean; fromInstall?: boolean }

/**
 * The manager's own collections this group reads and writes: the same objects MachineManager holds, never replaced, so
 * each read sees what the manager sees then. Only the writes the group makes are open to it.
 */
export interface SetupState {
  readonly machines: ReadonlyMap<string, Runtime> & Pick<Map<string, Runtime>, "set">;
  readonly jobs: ReadonlyMap<string, JobState> & Pick<Map<string, JobState>, "set" | "delete">;
  readonly updateQueued: Pick<ReadonlyMap<string, symbol>, "has">;
}

/**
 * What the setup and install group asks of the MachineManager it belongs to, each read or called when the group's code
 * reads or calls it, so a value the manager changes meanwhile and a spy on one of its members still bind.
 */
export interface SetupPorts {
  stopped(): boolean;
  previewProfile(): boolean;
  sshDir(): string;
  stateDir(): string;
  now(): number;
  ownUpdateCheckMs(): number;
  ownUpdateStartMs(): number;
  installer(): Pick<PcInstaller, "running" | "runningAt" | "runningFor" | "start">;
  profileState(): Pick<HerdrProfileState, "allowConnection" | "approve">;
  remoteDiagnostics(): Pick<ConnectionDiagnostics, "failed">;
  setup(request: SetupRequest, options?: SetupOptions): SetupJob;
  cancelJob: PrepareManager["cancelJob"];
  verify: PrepareManager["verify"];
  stage: PrepareManager["stage"];
  progress: PrepareManager["progress"];
  wait: PrepareManager["wait"];
  ownOffer: PrepareManager["ownOffer"];
  runOwnUpdate: PrepareManager["runOwnUpdate"];
  mayManageBridge: PrepareManager["mayManageBridge"];
  pause: PrepareManager["pause"];
  tunnel: OwnUpdateManager["tunnel"];
  step: OwnUpdateManager["step"];
  showUpdate: OwnUpdateManager["showUpdate"];
  updateOffer(runtime: Runtime): PcUpdateOffer | null;
  updateRunning(runtime: Runtime): boolean;
  updateOwn(runtime: Runtime, shown?: string): string;
  nextOwn(): void;
  emit(): void;
  runtime(machine: Machine): Runtime;
  disconnect(runtime: Runtime): void;
  prepare(runtime: Runtime, job?: JobState): Promise<void>;
  inspectForAccount(job: JobState, ssh: SshConnection, generation: number): Promise<AccountAddTarget>;
  observe(runtime: Runtime): Promise<void>;
  publish(runtime: Runtime, snapshot: SessionSnapshot, settled?: boolean, server?: string): void;
  persist(): void;
  watchOwnOffer(runtime: Runtime, generation: number): void;
  retryLater(runtime: Runtime): void;
  /** the PC an SSH connection reaches, for the bridge tunnel's rule (machines.ts tunnel) */
  trackSsh(ssh: SshConnection, runtime: Runtime): void;
  bridgePinned: PrepareManager["bridgePinned"];
}

/**
 * The setup and install group of MachineManager: a setup job and its run (sign in, prepare, save the PC), an install of
 * Ovis on a PC and the connect after it, the address lookups before them, a job's approve, answer and cancel, the
 * manager as a PC's preparation and its own update see it, and the bridge's verification. The manager's members of the
 * same names delegate here; this group keeps no state of its own.
 */
export class MachineSetups {
  constructor(private readonly state: SetupState, private readonly ports: SetupPorts) {}

  install(request: PcInstallRequest, shown?: string): PcInstallJob {
    if (this.ports.stopped()) throw new Error("Server stopping");
    if (this.ports.previewProfile()) throw new PcUpdateRefused(PREVIEW_INSTALLS_NOTHING);
    const name = "name" in request ? request.name : undefined;
    if (name !== undefined && (typeof name !== "string" || name.length > 100)) throw new Error("PC name must be at most 100 characters");
    if (request.machine_id !== undefined) {
      const runtime = this.state.machines.get(request.machine_id);
      if (!runtime) throw new Error("PC not found");
      const fix = runtime.installFix;
      if (runtime.machine.kind !== "ssh" || !fix || !runtime.machine.target || !sameSshSession(fix.target, runtime.machine.target)) throw new PcUpdateRefused("Nothing on that PC needs installing from here; update it with Update.");
      if (this.ports.updateRunning(runtime)) throw new PcUpdateRefused("This PC is already updating.");
      const at = runtime.machine.target;
      if (this.ports.installer().runningAt(at) || [...this.state.jobs.values()].some((job) => (!TERMINAL.has(job.public.phase) || job.closing) && samePc(job.public.target, at))) throw new PcUpdateRefused("That PC is being installed or connected already; wait for it to finish.");
      const offer = this.ports.updateOffer(runtime);
      if (offer?.how !== "install" || !offer.updatable) throw new PcUpdateRefused(offer?.reason ?? "Nothing on that PC needs installing from here; update it with Update.");
      runtime.machine.update_error = null;
      const revision = fix.mode === "restart" ? shown ?? offer.revision ?? undefined : undefined;
      if (fix.mode === "restart" && !revision) throw new PcUpdateRefused(UNREAD_RELEASE);
      return this.ports.installer().start({ target: runtime.machine.target, machine_id: runtime.machine.id, plan: { mode: fix.mode, pid: fix.pid, ...(fix.token ? { token: fix.token } : {}), ...(fix.socket ? { socket: fix.socket } : {}) }, ...(revision ? { revision } : {}) });
    }
    const target = validateTarget(request);
    if ([...this.state.machines.values()].some((runtime) => runtime.machine.target && !runtime.machine.target.session && samePc(runtime.machine.target, target, false))) throw new PcUpdateRefused("That PC is already added here; update it from its card.");
    if (this.ports.installer().runningAt(target) || [...this.state.jobs.values()].some((job) => (!TERMINAL.has(job.public.phase) || job.closing) && samePc(job.public.target, target))) throw new PcUpdateRefused("That PC is being installed or connected already; wait for it to finish.");
    return this.ports.installer().start({ target, ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}) });
  }
  /**
   * Resolves (ssh -G, in the background, 3 s at most each) the address a setup or install names and those of the jobs and
   * PCs it is checked against, so its one-job-per-PC and already-added checks compare what ssh resolves, a dotted alias
   * or an IP for a host name included. One that fails stays compared as written (a bare alias as possibly any PC).
   */
  async resolveFor(body: unknown): Promise<void> {
    const request = (typeof body === "object" && body !== null ? body : {}) as { destination?: unknown; port?: unknown; machine_id?: unknown };
    const targets: SshTarget[] = [];
    // only an address the setup would take: never anything ssh could read as an option
    if (typeof request.destination === "string") { try { targets.push(validateTarget({ destination: request.destination, ...(typeof request.port === "number" ? { port: request.port } : {}) })); } catch { } }
    const saved = typeof request.machine_id === "string" ? this.state.machines.get(request.machine_id)?.machine.target : undefined;
    if (saved) targets.push(saved);
    for (const job of this.state.jobs.values()) if (!TERMINAL.has(job.public.phase) || job.closing) targets.push(job.public.target);
    for (const job of this.ports.installer().running()) targets.push(job.target);
    for (const runtime of this.state.machines.values()) if (runtime.machine.kind === "ssh" && runtime.machine.target) targets.push(runtime.machine.target);
    await warmSshAddresses(targets);
  }
  readonly installConnect: InstallConnect = (request) => {
    // keys only, as the install itself: a PC that asks for a password or a new host key by now fails with why
    const start = (update: boolean, revision?: string) => this.ports.setup({ ...request.target, ...(request.name ? { name: request.name } : {}), ...(request.machine_id ? { machine_id: request.machine_id } : {}), ...(update ? { update_remote: true } : {}) },
      { ...(update ? { auto: true } : {}), ...(revision ? { expectedRevision: revision } : {}), keysOnly: true, fromInstall: true });
    const ended = async (job: SetupJob) => { await this.state.jobs.get(job.id)?.finished; return this.state.jobs.get(job.id)?.public ?? job; };
    let current = start(false);
    let cancelled = false;
    let followed = false;
    let own: Runtime["ownJob"];
    const finished = (async () => {
      let result = await ended(current);
      if (request.update && result.phase === "failed" && result.action_required === "update_bridge") {
        if (cancelled) return "Cancelled";
        // its update, as update-bridge asks it: never to a release newer than this app (which would then refuse it), and
        // only the release checked here: the one its card showed for a restart, else the one this connect read. Another
        // one on offer by then is refused, never installed (runOwnUpdate)
        const past = pastThisApp(result.remote_ovis ? { updatable: true, latest_version: result.remote_ovis.latest_version } : null);
        if (past) return past;
        // without a card's revision (a replacement, or a fresh install that found an older Ovis there), the release shown was
        // the one this app installs (appRelease, a release tag: a beta of this app has none of its own): its update installs
        // that release only, never another one the PC offers by now
        const shown = appRelease().slice(1);
        if (!request.revision && !sameRelease(result.remote_ovis?.latest_version, shown)) return `That PC offers another release now (${result.remote_ovis?.latest_version ? `v${result.remote_ovis.latest_version}` : "none it names"}) than the one shown (v${shown}). Look at it again, then update.`;
        // the build shown is this app's own (its revision): another build of that version the PC offers is never adopted
        const offered = this.state.jobs.get(current.id)?.offeredRevision;
        if (!offered) return UNREAD_RELEASE;
        const revision = request.revision ?? appBuild.revision();
        if (!revision) return "This app is not a release build, so it cannot tell which build of its release it showed; update that PC from its own Settings → Updates.";
        if (!request.revision && offered !== revision) return `That PC offers another build of v${shown} than this app's, the one shown. Look at it again, then update.`;
        current = start(true, revision); request.onJob?.(current.id); result = await ended(current);
        followed = true;
      }
      const runtime = request.machine_id ? this.state.machines.get(request.machine_id) : undefined;
      if (result.phase === "connected" && request.update && request.revision && !followed && !cancelled && runtime?.machine.state === "connected" && !runtime.ownJob) {
        this.ports.updateOwn(runtime, request.revision);
        own = (runtime as Pick<Runtime, "ownJob">).ownJob;
        await own?.finished;
        if (cancelled) return "Cancelled";
        if (runtime.machine.update_error) return runtime.machine.update_error;
      }
      return result.phase === "connected" ? null : result.error ?? `The connection to that PC ended: ${result.step}`;
    })();
    return { job_id: current.id, cancel: () => { cancelled = true; this.ports.cancelJob(current.id, false, true); if (own) own.asked = true; own?.abort.abort(); }, finished };
  };
  showInstall(job: PcInstallJob): void {
    const runtime = job.machine_id ? this.state.machines.get(job.machine_id) : undefined;
    if (!runtime) return;
    const ended = job.phase === "connected" || job.phase === "failed" || job.phase === "cancelled";
    if (!ended && job.phase !== "connecting_pc") runtime.machine.updating = { job_id: job.id, step: job.step, progress: null, ovis: true };
    if (ended && runtime.machine.updating?.job_id === job.id) runtime.machine.updating = null;
    if (job.phase === "failed") runtime.machine.update_error = job.error;
    this.ports.emit();
    if (ended) queueMicrotask(() => this.ports.nextOwn());
  }
  setup(request: SetupRequest, options: SetupOptions = {}): SetupJob {
    if (this.ports.stopped()) throw new Error("Server stopping");
    let target = validateTarget(request);
    if (!options.fromInstall && (this.ports.installer().runningAt(target) || request.machine_id && this.ports.installer().runningFor(request.machine_id))) throw new Error("Ovis is being installed on this PC; wait for it to finish, or cancel it.")
    const existing = request.machine_id ? this.state.machines.get(request.machine_id) : undefined;
    const name = existing?.machine.herdr_profile_id ? undefined : request.name;
    if (name !== undefined && (typeof name !== "string" || name.length > 100)) throw new Error("PC name must be at most 100 characters");
    const waiting = existing && [...this.state.jobs.values()].find((j) => j.public.machine_id === existing.machine.id && j.public.phase === "starting" && (j.public.action_required === "windows_login" || j.public.action_required === "windows_start_failed"));
    if (waiting && !request.update_remote && sameSshSession(target, waiting.public.target) && target.identity_file === waiting.public.target.identity_file) return waiting.public;
    if ([...this.state.jobs.values()].filter((j) => !["connected", "failed", "cancelled"].includes(j.public.phase)).length >= SETUP_JOBS_AT_ONCE) throw (request.update_remote ? new PcUpdateRefused(JOBS_FULL) : new Error(JOBS_FULL));
    if (request.machine_id && !existing) throw new Error("PC not found");
    const accountAdd = request.account_add === true;
    if (accountAdd && (request.update_remote || options.auto || options.fromInstall || options.keysOnly)) throw new Error("An account add is its own setup, asked in its dialog");
    if (accountAdd && (target.herdr_socket || target.start_new_herdr)) throw new Error("An account add connects to that PC's own Ovis, not to a herdr session");
    if (accountAdd && this.ports.previewProfile()) throw new Error(PREVIEW_NO_ACCOUNT_ADD);
    if (existing?.machine.kind === "relay") throw new Error(RELAY_PC_UPDATES);
    if (existing?.machine.kind === "address") throw new Error(ADDRESS_PC_UPDATES);
    if (existing?.machine.kind === "hc") throw new Error(HC_MACHINE_MANAGED);
    if (existing && [...this.state.jobs.values()].some((j) => j.public.machine_id === existing.machine.id && !["connected", "failed", "cancelled"].includes(j.public.phase))) throw new Error("A connection job for this PC is already running");
    if ([...this.state.jobs.values()].some((job) => (!TERMINAL.has(job.public.phase) || job.closing) && samePc(job.public.target, target))) throw new Error("This app is already connecting to this PC; wait for that to finish, or cancel it.");
    const id = randomUUID();
    const machineId = existing?.machine.id ?? randomUUID();
    if (existing?.machine.herdr_profile_id && (!existing.machine.enabled || !existing.machine.target || !sameSshSession(target, existing.machine.target))) throw new Error("This PC is managed by herdr; refresh its saved machine before setup");
    if (existing?.machine.herdr_profile_id) {
      if (target.identity_file) throw new Error("SSH connection details are managed by herdr; use the account's SSH config for keys");
      // SSH identity stays catalog-owned; the socket/new-start choice belongs to this web client.
      target = { ...existing.machine.target!, herdr_socket: target.herdr_socket, start_new_herdr: target.start_new_herdr, own_ovis: target.own_ovis };
    }
    const auto = options.auto === true && request.update_remote === true && (!!existing || options.fromInstall === true);
    // A saved PC set up at another SSH address stays at its own until it connects there: that address is the user's to
    // review in this dialog, and a reconnect or an update that asks nobody goes only where the PC is (#2075)
    const moving = !!existing && (!sameSshSession(target, existing.machine.target!) || target.herdr_socket !== existing.machine.target!.herdr_socket || target.own_ovis !== existing.machine.target!.own_ovis);
    const switchingSession = !!existing && moving && target.destination === existing.machine.target!.destination && samePort(target.port, existing.machine.target!.port);
    if (switchingSession) { clearTimeout(existing.retry); existing.retry = undefined; }
    const resumeRetry = existing?.machine.state === "reconnecting";
    const job: JobState = { update: request.update_remote === true, auto, public: { id, machine_id: machineId, target, phase: "connecting", step: setupStepWords({ code: "connecting" }), step_code: { code: "connecting" }, challenge: null, installations: [], error: null, ssh_output: null, progress: null }, abort: new AbortController(), timer: setTimeout(() => this.ports.cancelJob(id, true), 600_000), stageStartedAt: Date.now(), finished: Promise.resolve() };
    if (options.expectedRevision) job.expectedRevision = options.expectedRevision;
    if (options.fromInstall) job.fromInstall = true;
    if (accountAdd) job.accountAdd = {};
    if (job.update && existing) { job.runtime = existing; existing.machine.update_error = null; }
    if (job.update && existing && !auto) existing.updateCancelled = false;
    job.timer.unref();
    this.state.jobs.set(id, job);
    if (this.state.jobs.size > 40) for (const [key, j] of this.state.jobs) if (["connected", "failed", "cancelled"].includes(j.public.phase) && key !== id) { this.state.jobs.delete(key); break; }
    const runtime = switchingSession ? this.ports.runtime({ ...existing!.machine }) : existing ?? this.ports.runtime({ id: machineId, name: name?.trim() || target.destination, kind: "ssh", enabled: true, state: "connecting", target, snapshot: null, error: null });
    this.ports.disconnect(runtime);
    runtime.triedAt = this.ports.now();
    if (moving) runtime.move = {};
    // an account add vouches with the user's own keys alone: never a password, nor this app's reconnect key
    const ssh = new SshConnection(target, this.ports.sshDir(), accountAdd ? undefined : join(this.ports.sshDir(), machineId));
    ssh.publicKeyOnly = accountAdd;
    job.ssh = ssh;
    runtime.ssh = ssh; this.ports.trackSsh(ssh, runtime);
    runtime.abort = job.abort;
    const generation = ++runtime.generation;
    this.ports.showUpdate(job);
    ssh.onOutput = (text) => { if (job.public.phase === "connecting" || job.public.phase === "authentication") job.public.ssh_output = text || null; };
    job.finished = this.runSetup(job, { ssh, auto, keysOnly: options.keysOnly, runtime, generation, switchingSession, machineId, existing, target, moving, resumeRetry });
    return job.public;
  }
  /** A setup job's run (setup): sign in, prepare, save the PC, or say what failed. What setup decided comes in `run`. */
  private async runSetup(job: JobState, run: SetupRun): Promise<void> {
    const { ssh, auto, keysOnly, runtime, generation, switchingSession, machineId, existing, target, moving, resumeRetry } = run;
    let reached = false;
    try {
      // an automatic update never asks: a PC that needs a password says so and waits
      await ssh.start(auto || keysOnly ? undefined : (prompt, host) => {
        job.public.phase = "authentication";
        job.public.challenge = { id: randomUUID(), kind: host ? "host_key" : "secret", prompt };
        this.ports.step(job, { code: host ? "fingerprint" : "authentication" });
        return this.ports.wait(job);
      });
      reached = true;
      this.ports.stage(job, "checking", { code: "checking" });
      await this.ports.prepare(runtime, job);
      if (job.abort.signal.aborted || runtime.generation !== generation || this.ports.stopped()) throw new Error("Setup cancelled");
      if (job.accountAdd) job.public.account_add = await this.ports.inspectForAccount(job, ssh, generation);
      if (job.abort.signal.aborted || runtime.generation !== generation || this.ports.stopped()) throw new Error("Setup cancelled");
      runtime.machine.enabled = true;
      // the PC answered and was prepared: what fails from here on is a new run of failures
      runtime.failingSince = undefined;
      if (!switchingSession) this.state.machines.set(machineId, runtime);
      await this.ports.observe(runtime);
      if (job.abort.signal.aborted || runtime.generation !== generation || this.ports.stopped()) throw new Error("Setup cancelled");
      if (switchingSession && this.state.machines.get(machineId) !== existing) throw new Error("Setup cancelled");
      const move = runtime.move;
      runtime.move = undefined;
      const left = { target: runtime.machine.target, error: runtime.machine.error, herdr: runtime.machine.herdr, snapshot: runtime.machine.snapshot, ownOvisAt: runtime.ownOvisAt, finishes: runtime.finishes.copy() };
      try {
        // The default session chosen by its socket is saved as herdr to start there when absent, never as that socket:
        // a PC pinned to the socket would stop at "no longer running" after its reboot, and one saved with no choice
        // at all would be asked again whenever another session started there before the default one
        let saved = target;
        if (job.defaultSocket) { saved = { ...target, start_new_herdr: true }; delete saved.herdr_socket; }
        runtime.machine.target = saved;
        if (move) {
          runtime.machine.error = null;
          if (move.herdr) runtime.machine.herdr = move.herdr;
          if (move.ownOvisAt === null) delete runtime.ownOvisAt; else if (move.ownOvisAt) runtime.ownOvisAt = move.ownOvisAt;
          if (move.snapshot) this.ports.publish(runtime, move.snapshot, false, move.snapshotServer); else runtime.machine.snapshot = null;
        }
        if (runtime.machine.herdr_profile_id) {
          this.ports.profileState().allowConnection(runtime.machine.herdr_profile_id, saved);
          if (job.installationApproved) this.ports.profileState().approve(runtime.machine.herdr_profile_id, saved);
        }
        if (switchingSession) this.state.machines.set(machineId, runtime);
        this.ports.persist();
      } catch (error) {
        if (switchingSession) this.state.machines.set(machineId, existing!);
        if (move) {
          Object.assign(runtime.machine, { target: left.target, error: left.error, herdr: left.herdr, snapshot: left.snapshot });
          if (left.ownOvisAt) runtime.ownOvisAt = left.ownOvisAt; else delete runtime.ownOvisAt;
          runtime.finishes = left.finishes;
        }
        throw error;
      }
      if (switchingSession) this.ports.disconnect(existing!);
      if (move) { clearInterval(runtime.offerTimer); this.ports.watchOwnOffer(runtime, runtime.generation); }
      this.ports.stage(job, "connected", { code: "connected" });
      this.ports.emit();
    } catch (e) {
      await job.accountAdd?.channel?.close();
      const ownsRuntime = runtime.generation === generation;
      if (ownsRuntime && !this.ports.stopped() && !job.abort.signal.aborted && job.public.phase !== "cancelled") {
        this.ports.remoteDiagnostics().failed(machineId, e instanceof MachineActionRequired ? "action_required" : "connection_lost", { operation: "bridge", machine_id: machineId });
      }
      const error = e instanceof Error ? e.message : String(e);
      const unreachable = ownsRuntime && job.update && !!existing && !(e instanceof MachineActionRequired)
        && (error === OWN_OVIS_AWAY || error === OWN_OVIS_GONE || error === OWN_OVIS_UNANSWERED || error === OWN_CHECK_RUNNING || (reached ? !ssh.connected() : !SSH_REFUSED.test(error)));
      if (job.cancelling) await job.cancelling;
      if (ownsRuntime) this.ports.disconnect(runtime);
      if (job.public.phase === "cancelled" || job.timedOut) {
        if (ownsRuntime && !moving && runtime.machine.action_required === "windows_start_failed") { runtime.machine.state = "error"; this.ports.emit(); }
        else if (ownsRuntime && !switchingSession && (job.update || moving || resumeRetry || runtime.machine.action_required === "windows_login") && existing && runtime.machine.enabled && !this.ports.stopped()) {
          runtime.machine.error = null; runtime.machine.action_required = null;
          if (job.update && !moving && !job.timedOut) runtime.updateCancelled = true;
          this.ports.retryLater(runtime);
        }
        else if (ownsRuntime && runtime.machine.action_required === "windows_login") { runtime.machine.action_required = null; runtime.machine.error = null; this.ports.emit(); }
      } else {
        job.public.phase = "failed"; this.ports.step(job, { code: "failed" });
        job.public.error = error;
        job.public.error_code = e instanceof MachineActionRequired ? e.code ?? null : null;
        if (moving) { if (!switchingSession && ownsRuntime && runtime.machine.enabled && !this.ports.stopped()) { runtime.machine.error = null; runtime.machine.action_required = null; this.ports.retryLater(runtime); } }
        else if (ownsRuntime && existing && runtime.machine.enabled && !this.ports.stopped() && e instanceof MachineActionRequired && e.action === "windows_login") { runtime.machine.error = error; runtime.machine.action_required = e.action; this.ports.retryLater(runtime); }
        else if (ownsRuntime && existing && runtime.machine.enabled && !this.ports.stopped() && !(e instanceof MachineActionRequired) && (unreachable || resumeRetry || runtime.machine.action_required === "windows_login")) {
          runtime.machine.error = error;
          if (!waitsOnApproval(runtime, error)) { runtime.machine.action_required = null; runtime.failingSince ??= this.ports.now(); }
          this.ports.retryLater(runtime);
        }
        else if (ownsRuntime) { runtime.machine.state = "error"; runtime.machine.error = error; runtime.machine.action_required = e instanceof MachineActionRequired ? e.action : job.update && existing ? "update_bridge" : null; runtime.machine.found_herdr_sessions = e instanceof MachineActionRequired ? e.foundHerdrSessions : undefined; runtime.machine.found_ovis = e instanceof MachineActionRequired ? e.foundOvis : undefined; }
        job.public.action_required = e instanceof MachineActionRequired ? e.action : job.update ? "update_bridge" : null;
        job.public.found_herdr_sessions = e instanceof MachineActionRequired ? e.foundHerdrSessions : undefined;
        job.public.found_ovis = e instanceof MachineActionRequired ? e.foundOvis : undefined;
        if (ownsRuntime && job.runtime) job.runtime.machine.update_error = error;
        this.ports.emit();
      }
    } finally {
      clearTimeout(job.timer); job.public.challenge = null; job.public.ssh_output = null; job.pending = undefined; job.ssh = undefined;
      if (switchingSession && this.state.machines.get(machineId) === existing && existing!.machine.enabled && !this.ports.stopped() && existing!.machine.state === "reconnecting" && existing!.retry === undefined) this.ports.retryLater(existing!);
      if (job.runtime && !this.state.updateQueued.has(job.runtime.machine.id)) { job.runtime.machine.updating = null; this.ports.emit(); }
    }
  }
  action(id: string, action: SetupAction): void {
    const job = this.state.jobs.get(id);
    if (!job) throw new Error("Setup job not found");
    if (action.action === "cancel") { this.ports.cancelJob(id, false, true); return; }
    if (action.action === "start_headless") {
      if (job.abort.signal.aborted || job.public.phase !== "starting" || (job.public.action_required !== "windows_login" && job.public.action_required !== "windows_start_failed")) throw new Error("This PC is not waiting for Windows sign-in");
      job.public.action_required = null;
      this.ports.step(job, { code: "headless" });
      job.headlessStart = true;
      return;
    }
    if (!job.pending) throw new Error("This setup step has already changed");
    if (action.action === "approve") {
      if (job.public.phase !== "approval") throw new Error("No installation is awaiting approval");
    } else if (action.action === "answer") {
      if (!job.public.challenge || action.challenge_id !== job.public.challenge.id) throw new Error("SSH question changed; read it again");
      if (typeof action.answer !== "string" || action.answer.length > 4096 || /[\r\n\0]/.test(action.answer)) throw new Error("Invalid SSH response");
      if (job.public.challenge.kind === "host_key" && !["yes", "no"].includes(action.answer)) throw new Error("Confirm or reject the fingerprint");
    } else throw new Error("Unknown setup action");
    const pending = job.pending;
    job.pending = undefined; job.public.challenge = null;
    job.public.phase = action.action === "approve" ? "installing" : "connecting";
    this.ports.step(job, actionStep(action.action));
    pending.resolve(action.action === "answer" ? action.answer : "approved");
  }
  /** `asked`: the person cancelled it here (its Cancel, or the PC's cancel of its update): only then is that PC asked to stop its own update */
  cancelJob(id: string, timedOut = false, asked = false): void {
    const ownCancel = this.ports.stopped() || !asked ? undefined : this.state.jobs.get(id)?.ownCancel;
    const job = this.state.jobs.get(id);
    if (!job || ["connected", "failed", "cancelled"].includes(job.public.phase)) return;
    job.timedOut = timedOut;
    job.public.phase = timedOut ? "failed" : "cancelled"; this.ports.step(job, { code: timedOut ? "timed_out" : "cancelled" }); job.public.challenge = null; job.public.ssh_output = null;
    if (timedOut) job.public.error = "Connection timed out";
    job.public.action_required = null; job.headlessStart = false;
    job.abort.abort(); job.pending?.reject(new Error("Setup cancelled")); job.pending = undefined;
    void job.accountAdd?.channel?.close();
    clearTimeout(job.timer);
    if (ownCancel) { job.closing = true; job.cancelling = ownCancel().then((words) => { job.public.error = words; this.ports.emit(); }).finally(() => { job.ssh?.close(); job.closing = false; }); }
    else job.ssh?.close();
  }
  /** The manager as a PC's preparation sees it (prepare-run.ts): each value read when the preparation reads it. */
  get prepareManager(): PrepareManager {
    const manager = this.ports;
    const state = this.state;
    return {
      get stopped() { return manager.stopped(); },
      get previewProfile() { return manager.previewProfile(); },
      get sshDir() { return manager.sshDir(); },
      get stateDir() { return manager.stateDir(); },
      get machines() { return state.machines; },
      stage: (job, phase, step) => manager.stage(job, phase, step),
      verify: (ssh, descriptor, expectedSocket, forReplacement, discover) => manager.verify(ssh, descriptor, expectedSocket, forReplacement, discover),
      progress: (job, stage, done, total) => manager.progress(job, stage, done, total),
      ownOffer: (ssh, descriptor, target, signal) => manager.ownOffer(ssh, descriptor, target, signal),
      wait: (job) => manager.wait(job),
      runOwnUpdate: (job, ssh, host, descriptor, expectedSocket, offer) => manager.runOwnUpdate(job, ssh, host, descriptor, expectedSocket, offer),
      mayManageBridge: (runtime) => manager.mayManageBridge(runtime),
      bridgePinned: (pin) => manager.bridgePinned(pin),
      cancelJob: (id, timedOut, asked) => manager.cancelJob(id, timedOut, asked),
      pause: (signal) => manager.pause(signal),
    };
  }
  /** The manager as the PC's own update sees it (own-update.ts): each value read when the update reads it. */
  get ownUpdateManager(): OwnUpdateManager {
    const manager = this.ports;
    return {
      tunnel: (ssh, descriptor) => manager.tunnel(ssh, descriptor),
      pause: (signal) => manager.pause(signal),
      stage: (job, phase, step) => manager.stage(job, phase, step),
      step: (job, step) => manager.step(job, step),
      showUpdate: (job) => manager.showUpdate(job),
      get ownUpdateCheckMs() { return manager.ownUpdateCheckMs(); },
      get ownUpdateStartMs() { return manager.ownUpdateStartMs(); },
      get stopped() { return manager.stopped(); },
    };
  }
  async verify(ssh: SshConnection, descriptor: BridgeDescriptor, expectedSocket: string, forReplacement = false, discover = false): Promise<{ endpoint: { url: string; token: string }; identity: BridgeIdentity }> {
    const endpoint = await this.ports.tunnel(ssh, descriptor);
    let response: Response;
    // one deadline for the answer, its body included: a bridge that stops halfway timed out too
    const deadline = AbortSignal.timeout(BRIDGE_ANSWER_MS);
    try { response = await fetch(`${endpoint.url}/api/bridge${discover ? "?discover=herdr" : ""}`, { headers: { authorization: `Bearer ${endpoint.token}` }, signal: deadline, redirect: "manual" }); }
    catch (error) { throw new Error(bridgeUnreachable(descriptor, error), { cause: error }); }
    if (!response.ok) throw new Error(verificationFailure(response.status, await readCappedJson(response, REMOTE_LIMITS.bridgeError).catch(() => null)));
    let identity: BridgeIdentity;
    try { identity = await readCappedJson<BridgeIdentity>(response, REMOTE_LIMITS.bridgeIdentity); }
    catch (error) {
      if (deadline.aborted) throw new Error(bridgeUnreachable(descriptor, deadline.reason), { cause: error });
      throw error;
    }
    // An approved replacement only reads this stable identity endpoint. It never uses the
    // old bridge's pane protocol; the new bridge must pass the strict version check below.
    if (!forReplacement && (identity.bridge_protocol !== BRIDGE_PROTOCOL || identity.bundle_version !== REMOTE_BUNDLE_VERSION)) {
      if (identity.managed_remote === false) throw new MachineActionRequired(independentBridge(identity.bundle_version), "setup", newerBundle(identity.bundle_version));
      if (newerBundle(identity.bundle_version)) throw new MachineActionRequired(newerBridge(identity.bundle_version), "bridge_conflict", true);
      throw new MachineActionRequired("This PC runs a bridge from a different version. Update the bridge to reconnect; herdr sessions keep running.", "update_bridge");
    }
    if (identity.socket_path !== expectedSocket || typeof identity.socket_id !== "string" || !identity.socket_id) throw new Error("Remote bridge/socket is incompatible; update it explicitly");
    const problem = runtimeIncompatibility(identity.herdr, forReplacement && discover ? "discover" : "connect");
    // A peer that named an unsupported version answered. A selected Ovis must surface the
    // upgrade it needs instead of retrying as though the server were unreachable.
    if (problem) throw new MachineActionRequired(`Remote bridge/socket is incompatible. ${problem}`, "setup");
    return { endpoint, identity };
  }
}
