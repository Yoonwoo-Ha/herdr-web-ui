import { MachineOffline, MachineRelay, type RelayReceiptIds } from "./machine-relay.ts";
import { AgentNews } from "./agent-news.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { socketHandler } from "../../platform/socket-handler.ts";
import { remoteFrame, remoteSnapshot } from "./remote-frames.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { LOCAL_MACHINE, pcServerId, type AccountAddTarget, type HerdrIdentity, type RemoteOvis, type Machine, type SetupStepCode, type MachineEvent, type MachineSettings, type PcInstallJob, type PcInstallRequest, type PcUpdateAll, type PcUpdateOffer, type SetupAction, type SetupJob, type SetupProgress, type SetupRequest, type SshTarget } from "../../../../packages/protocol/machines.ts";
import type { ServerMessage, SessionSnapshot, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { PushService } from "../notify/push-payload.ts";
import { alertStatus } from "../../../../packages/protocol/notify-policy.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { HerdrError, sessionSnapshot } from "../../herdr/client.ts";
import { ConnectionDiagnostics, transportFailureCode } from "../../platform/connection-diagnostics.ts";
import { FinishEpochLedger } from "../../panes/finish-epoch-ledger.ts";
import { labelOmoPanes } from "../../panes/transcript-paths.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { HerdrProfileState, herdrMachineId } from "./herdr-profile-state.ts";
import { type HerdrMachineProfile, sameSshSession } from "./herdr-profiles.ts";
import { validateTarget } from "../access/machine-security.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import { holdsDocument, readStateDocument, setAsideDamaged } from "../../platform/state-document.ts";
import { AgentChanges } from "../../panes/agent-changes.ts";
import { ANSWER_RETRY_MS, type AnswerReader, LastAnswers } from "./last-answers.ts";
import { type RemoteHost } from "./remote-host.ts";
import { discard, readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";
import { SshConnection } from "./ssh.ts";
import { SERVER_ID_PATTERN } from "../../../../packages/mux/relay-offer.ts";
import { sshCandidates, type SshCandidatesOptions } from "./ssh-candidates.ts";
import { PcInstaller, type InstallConnect } from "./pc-install.ts";
import { MachineActionRequired, setupStepWords } from "./machine-setup.ts";
import { type PrepareManager, prepareRun } from "./prepare-run.ts";
import { type OwnUpdateManager, ownUpdateOffer, runOwnUpdate } from "./own-update.ts";
import { MachineSetups, type SetupOptions, type SetupPorts } from "./machines-setup.ts";
import { closeWebForward, openWebForward, type ForwardHolder } from "./port-forward.ts";
import { leftoverStopCommand, reachBridge } from "./bridge-proof.ts";
import { BridgePins } from "./bridge-pins.ts";
import { warmSshAddresses } from "./ssh-address.ts";
import { readMoveOffer } from "./remote-move.ts";
import { MachineUpdates, type UpdateState } from "./machines-updates.ts";
import { accountTake as takeAccountOverSsh, inspectForAccount as inspectAccountOverSsh } from "./account-add-channel.ts";
import type { HcMachine, MachineBridge } from "../../herdr-core/machine-bridge.ts";
import { addressBootId, addressOrigin, AddressPcError, AddressPcRefused, checkAddressTarget, loadAddressPcToken, openAddressPcForward, pairAddressPc, removeAddressPcToken, saveAddressPcToken } from "./address-pc.ts";
import { predatesFinish, snapshotAfterStatus } from "../../../../packages/protocol/pane-status.ts";
import { RemoteFailures } from "./remote-failures.ts";
import { deleteLegacyRelayPc, readLegacyRelayPcs, readLegacyRelayPcsSnapshot, type LegacyRelayPc, type LegacyRelayPcsSnapshot } from "./legacy-relay-pcs.ts";
import { DEFAULT_SETTINGS, DEMANDED_RETRY_INTERVAL_MS, forAlerts, HC_MACHINE_MANAGED, type JobState, MOVE_OFFER_MS, olderOrderRead, OWN_CHECK_WAIT_MS, OWN_UPDATE_POLL_MS, OWN_UPDATE_START_MS, OWN_UPDATES_AT_ONCE, type Runtime, savedOrigin, SETUP_JOBS_AT_ONCE, SOURCE_CHECK_INTERVAL_MS, type SourceCheck, type SourceProof, type StoredMachine, TERMINAL, waitsOnApproval } from "./machines-parts.ts";

export { AccountAddError, accountAddTarget, actionStep, DEMANDED_RETRY_INTERVAL_MS, type JobState, olderOrderRead, OWN_UPDATE_START_MS, OWN_UPDATES_AT_ONCE, PcUpdateRefused, type Runtime, SOURCE_CHECK_INTERVAL_MS, type SourceProof } from "./machines-parts.ts";
export { AgentNews, bridgeAgentNews } from "./agent-news.ts";

const pcLabel = (): string => `Ovis on ${hostname()}`.slice(0, 64);

export class MachineManager {
  private machines = new Map<string, Runtime>();
  private jobs = new Map<string, JobState>();
  private listeners = new Map<(event: MachineEvent) => void, "internal" | "roster">();
  private stopped = false;
  private readonly bridgeWork = new Map<string, Promise<void>>();
  private localBusy = false;
  private localRefreshQueued = false;
  private localRefreshedAt?: number;
  private localRevision = 0;
  private localTimeouts = 0;
  private heardAgents = new AgentNews();
  private localTimer: ReturnType<typeof setInterval>;
  private saveTimer?: ReturnType<typeof setTimeout> | undefined;
  private readonly sshRuntimes = new WeakMap<SshConnection, Runtime>(); // the PC each SSH connection reaches (tunnel)
  private profileState: HerdrProfileState;
  private readonly agentChanges: AgentChanges;
  private statePath: string;
  private readonly pins: BridgePins; // the bridges pinned to the protected channel, apart from the list of PCs (bridge-pins.ts)
  private written: string | undefined;
  private addressStatePath: string;
  private addressWritten: string | undefined;
  private setAside: string[] = [];
  private sshDir: string;
  private local: Machine = { id: LOCAL_MACHINE, name: hostname(), kind: "local", enabled: true, state: "connecting", error: null, snapshot: null };
  private localFinishes = new FinishEpochLedger();
  private localDiagnostics = new ConnectionDiagnostics("machine.local");
  private remoteDiagnostics = new ConnectionDiagnostics("machine.remote");
  private discoveryTimer?: ReturnType<typeof setTimeout>;
  private discoveryStarted = false;
  private hcTimer?: ReturnType<typeof setTimeout>;
  private hcStart?: (machine: Pick<HcMachine, "id" | "name">, signal: AbortSignal) => Promise<MachineBridge>;
  /** Aborts the bridges still starting: stop() would otherwise wait for their start deadline. */
  private readonly stopping = new AbortController();
  private settingsPath: string;
  private preferences: MachineSettings = { ...DEFAULT_SETTINGS };
  private autoChain: Promise<void> = Promise.resolve();
  private autoQueued = new Set<string>();
  /** The updates group (machines-updates.ts): it reads this manager's state and members at the moment it needs each. */
  private readonly updates = new MachineUpdates(this.updatesState, {
    stopped: () => this.stopped, emit: () => this.emit(), settings: () => this.settings(), stateDir: () => this.stateDir, settingsPath: () => this.settingsPath, installer: () => this.installer,
    ownOfferMs: () => this.ownOfferMs, ownUpdatePollMs: () => this.ownUpdatePollMs, ownUpdateStartMs: () => this.ownUpdateStartMs, ownUpdateCheckMs: () => this.ownUpdateCheckMs,
    mayConnect: (runtime) => this.mayConnect(runtime), mayManageBridge: (runtime) => this.mayManageBridge(runtime), updateRunning: (runtime) => this.updateRunning(runtime),
    mayStartOwn: (runtime) => this.mayStartOwn(runtime), ownRunning: () => this.ownRunning(), queueOwn: (...args) => this.queueOwn(...args),
    setup: (...args) => this.setup(...args), install: (...args) => this.install(...args), cancelJob: (...args) => this.cancelJob(...args),
    updateOffer: (runtime) => this.updateOffer(runtime), updateOwn: (...args) => this.updateOwn(...args), updateBridge: (...args) => this.updateBridge(...args), nextOwn: () => this.nextOwn(),
  });
  private emitTimer?: ReturnType<typeof setTimeout> | undefined;
  private bootId?: string | undefined;
  private localFinishEpoch?: (() => string) | undefined;
  private readonly lastAnswers: LastAnswers;
  private now: () => number;
  private sourceToken = 0;
  private sourceStarts = new Map<string, number>();
  private ownUpdatePollMs: number;
  private ownUpdateStartMs: number;
  private ownUpdateCheckMs: number;
  private ownOfferMs: number;
  private ownWaiting: { id: string; shown?: string | undefined; token: symbol }[] = [];
  private ownViaSetup = new Set<string>();
  private readonly installer: PcInstaller;
  private updateQueued = new Map<string, symbol>();
  /** the setup and install group (machines-setup.ts): made with the fields, so it is there before the constructor hands `this` out */
  private readonly setups = new MachineSetups({ machines: this.machines, jobs: this.jobs, updateQueued: this.updateQueued }, this.setupPorts());
  private moveOfferMs: { idle: number; active: number };
  private serverId?: (() => string | undefined) | undefined;
  private readonly sshCandidateOptions: SshCandidatesOptions;
  /** a preview app's server (OVIS_PREVIEW_PROFILE): it leaves every PC's own Ovis alone */
  private readonly previewProfile: boolean;

  constructor(readonly stateDir: string, private push: PushService, private completions: CompletionTracker, private readLocal: () => Promise<SessionSnapshot> = () => this.completions.readSnapshot(sessionSnapshot, labelOmoPanes),
    options: { restoreReplaced?: () => boolean; installer?: string; bootId?: string | undefined; localFinishEpoch?: () => string; answerRetryMs?: number; now?: () => number; ownUpdate?: { pollMs?: number; startMs?: number; checkMs?: number; offerMs?: number }; moveOfferMs?: { idle: number; active: number }; previewProfile?: boolean; serverId?: (() => string | undefined) | undefined; sshCandidates?: SshCandidatesOptions | undefined } = {}) {
    this.bootId = options.bootId;
    this.sshCandidateOptions = options.sshCandidates ?? {};
    this.serverId = options.serverId;
    this.previewProfile = options.previewProfile === true;
    this.localFinishEpoch = options.localFinishEpoch;
    this.ownUpdatePollMs = options.ownUpdate?.pollMs ?? OWN_UPDATE_POLL_MS;
    this.ownUpdateStartMs = options.ownUpdate?.startMs ?? OWN_UPDATE_START_MS;
    this.ownUpdateCheckMs = options.ownUpdate?.checkMs ?? OWN_CHECK_WAIT_MS;
    this.ownOfferMs = options.ownUpdate?.offerMs ?? 5 * 60_000;
    this.moveOfferMs = options.moveOfferMs ?? MOVE_OFFER_MS;
    this.now = options.now ?? (() => performance.now());
    if (this.bootId) this.local.source_boot_id = this.bootId;
    this.profileState = new HerdrProfileState(stateDir);
    this.agentChanges = new AgentChanges(stateDir);
    this.lastAnswers = new LastAnswers(this.agentChanges, options.answerRetryMs ?? ANSWER_RETRY_MS, {
      stopped: () => this.stopped,
      answered: () => { if (this.local.snapshot) { this.local.snapshot = this.agentChanges.snapshot(LOCAL_MACHINE, this.local.snapshot, false); this.emit(); } },
    });
    this.statePath = join(stateDir, "machines.json");
    this.pins = new BridgePins(join(stateDir, "bridge-pins"));
    this.addressStatePath = join(stateDir, "address-pcs.json");
    this.sshDir = join(stateDir, "ssh");
    this.installer = new PcInstaller({ sshDir: this.sshDir, connect: (request) => this.installConnect(request), onChange: (job) => this.showInstall(job), restore: () => options.restoreReplaced?.() === true, bridgePinned: (pin) => this.pins.has(pin), leftRunning: (machineId, leftover) => this.leftRunning(machineId, leftover), ...(options.installer ? { installer: options.installer } : {}) });
    this.settingsPath = join(stateDir, "machine-settings.json");
    try {
      const saved: unknown = JSON.parse(readFileSync(this.settingsPath, "utf8"));
      if (saved && typeof saved === "object" && typeof (saved as MachineSettings).auto_update_bridges === "boolean") this.preferences.auto_update_bridges = (saved as MachineSettings).auto_update_bridges;
    } catch (error) {
      const cause = error instanceof SyntaxError ? "not valid JSON"
        : error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "read failed";
      if (cause !== "ENOENT") console.error(`Cannot read ${this.settingsPath}; remote PC settings start empty`, cause);
    }
    if (this.profileState.setAside !== null) this.setAside.push(basename(this.profileState.setAside));
    // bytes that are not JSON (a crash can leave the file all NULs) are moved aside and the app starts
    // without saved PCs; JSON that is not a list of PCs still refuses to start, so nothing replaces it
    for (const path of [this.statePath, this.addressStatePath]) {
      const addressPcs = path === this.addressStatePath;
      const read = readStateDocument(path);
      if (read.kind === "malformed") {
        const aside = setAsideDamaged(path);
        this.setAside.push(basename(aside));
        console.error(`${path} is not JSON; it was set aside as ${aside}, and the app starts without the PCs added here`);
      }
      if (read.kind === "json") {
        const saved = read.value;
        if (!Array.isArray(saved)) throw new Error(`Invalid ${basename(path)}; registrations were preserved`);
        for (const item of saved as StoredMachine[]) {
          if (!/^[a-f0-9-]{36}$/.test(item.id) || typeof item.name !== "string" || typeof item.enabled !== "boolean") throw new Error("Invalid machine registration");
          const common = { id: item.id, name: item.name, enabled: item.enabled, state: "disconnected" as const, snapshot: remoteSnapshot(item.snapshot ?? null), error: null };
          let machine: Machine;
          if (addressPcs) {
            if (item.kind !== "address" || !savedOrigin(item.address)) throw new Error("Invalid machine registration");
            machine = { ...common, kind: "address", address: item.address };
          } else if (item.kind === "address" || (item as { kind?: unknown }).kind === "relay") throw new Error("Invalid machine registration");
          else machine = { ...common, kind: "ssh", target: validateTarget(item.target), ...(typeof item.server_id === "string" && SERVER_ID_PATTERN.test(item.server_id) ? { server_id: item.server_id } : {}), ...(item.bridge_fallback === true ? { bridge_fallback: true as const } : {}) };
          const runtime = this.runtime(machine);
          this.machines.set(item.id, runtime);
          if (item.enabled) queueMicrotask(() => void this.reconnect(runtime));
        }
      }
    }
    void warmSshAddresses([...this.machines.values()].flatMap((runtime) => runtime.machine.kind === "ssh" && runtime.machine.target ? [runtime.machine.target] : []));
    void this.refreshLocal();
    this.localTimer = setInterval(() => {
      if (this.localBusy) return;
      if (this.localRefreshedAt !== undefined && this.now() - this.localRefreshedAt < 2_500) return;
      void this.refreshLocal();
    }, 5000);
    this.localTimer.unref();
  }
  watchHerdrProfiles(read: () => Promise<HerdrMachineProfile[]>, intervalMs = 5000): void {
    if (this.discoveryStarted || this.stopped) return;
    this.discoveryStarted = true;
    let failures = 0, previousError: string | undefined, previousSyncError: string | undefined;
    const poll = async () => {
      let profiles: HerdrMachineProfile[] | undefined;
      try {
        profiles = await read();
        failures = 0; previousError = undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : "read failed";
        if (!this.stopped && previousError !== message) console.error("Saved herdr machines could not be refreshed:", message);
        previousError = message; failures++;
      }
      if (profiles && !this.stopped) {
        try { this.syncHerdrProfiles(profiles); previousSyncError = undefined; }
        catch (error) {
          const message = error instanceof Error ? error.message : "sync failed";
          if (previousSyncError !== message) console.error("Saved herdr machines could not be reconciled:", message);
          previousSyncError = message;
        }
      }
      const delay = Math.min(300_000, intervalMs * 2 ** Math.min(failures, 10));
      if (!this.stopped) { this.discoveryTimer = setTimeout(() => void poll(), delay); this.discoveryTimer.unref(); }
    };
    void poll();
  }
  syncHerdrProfiles(profiles: HerdrMachineProfile[]): void {
    if (this.stopped) return;
    const wanted = new Set<string>();
    let changed = false;
    const errors: unknown[] = [];
    for (const profile of profiles) {
      try {
        const id = herdrMachineId(profile.id);
        this.profileState.reconcile(profile.id, profile.target, () => {
          // Stop old authority before fallible cleanup; no setup or reconnect may reuse its key.
          const runtime = this.machines.get(id);
          if (runtime) {
            runtime.machine.enabled = false; this.disconnect(runtime);
            for (const [jobId, job] of this.jobs) if (job.public.machine_id === id) this.cancelJob(jobId);
            this.dropUpdate(runtime);
            this.machines.delete(id); this.agentChanges.forget(id);
            this.emit();
          }
          this.removeKey(id);
        });
        // Manual registrations keep their identity and credentials.
        if (profile.target && [...this.machines.values()].some(({ machine }) => !machine.herdr_profile_id && machine.target && sameSshSession(profile.target!, machine.target))) continue;
        wanted.add(id);
        let runtime = this.machines.get(id);
        const enabled = profile.enabled && !!profile.target;
        const reconnect = !runtime || runtime.machine.enabled !== enabled;
        if (!runtime) {
          runtime = this.runtime({ id, herdr_profile_id: profile.id, name: profile.label, kind: "ssh", target: profile.target ?? undefined, enabled, state: "disconnected", error: null, snapshot: this.profileState.snapshot(profile.id) });
          this.machines.set(id, runtime);
          changed = true;
        } else if (reconnect) {
          this.disconnect(runtime);
          for (const [jobId, job] of this.jobs) if (job.public.machine_id === id) this.cancelJob(jobId);
          this.dropUpdate(runtime);
          changed = true;
        }
        if (runtime.machine.name !== profile.label) { runtime.machine.name = profile.label; changed = true; }
        runtime.machine.enabled = enabled;
        runtime.machine.target = profile.target ? this.profileState.target(profile.id, profile.target) : undefined;
        if (!enabled) {
          runtime.machine.action_required = null;
          runtime.machine.error = profile.target ? "Disabled in herdr" : "This saved herdr machine uses an unsupported SSH address or session.";
        } else if (!this.mayConnect(runtime)) {
          if (reconnect || (!runtime.machine.action_required && runtime.machine.state !== "error")) {
            runtime.machine.action_required = "connect";
            runtime.machine.error = null;
          }
        } else if (reconnect) void this.reconnect(runtime);
      } catch (error) { errors.push(error); }
    }
    for (const [id, runtime] of this.machines) {
      if (!runtime.machine.herdr_profile_id || wanted.has(id)) continue;
      runtime.machine.enabled = false; this.disconnect(runtime);
      for (const [jobId, job] of this.jobs) if (job.public.machine_id === id) this.cancelJob(jobId);
      this.dropUpdate(runtime);
      this.machines.delete(id); this.agentChanges.forget(id);
      changed = true;
    }
    if (changed) this.emit();
    try { this.profileState.prune(new Set(profiles.map((p) => p.id)), (profileId) => this.removeKey(herdrMachineId(profileId))); }
    catch (error) { errors.push(error); }
    this.profileState.flush();
    if (errors.length) throw new AggregateError(errors, "Some saved machine keys could not be removed; cleanup will retry");
  }
  watchHcMachines(read: () => Promise<HcMachine[]>, start: (machine: Pick<HcMachine, "id" | "name">, signal: AbortSignal) => Promise<MachineBridge>, intervalMs = 5000): void {
    if (this.hcStart || this.stopped) return;
    this.hcStart = start;
    let failures = 0, previousError: string | undefined;
    const poll = async () => {
      try {
        this.syncHcMachines(await read());
        failures = 0; previousError = undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : "read failed";
        if (!this.stopped && previousError !== message) console.error("herdr-core's machines could not be read:", message);
        previousError = message; failures++;
      }
      if (!this.stopped) { this.hcTimer = setTimeout(() => void poll(), Math.min(60_000, intervalMs * 2 ** Math.min(failures, 4))); this.hcTimer.unref(); }
    };
    void poll();
  }
  syncHcMachines(list: readonly HcMachine[]): void {
    if (this.stopped) return;
    const wanted = new Set<string>();
    let changed = false;
    for (const hc of list) {
      const id = `hc-${hc.id}`;
      wanted.add(id);
      let runtime = this.machines.get(id);
      if (!runtime) {
        runtime = this.runtime({ id, name: hc.name, kind: "hc", enabled: true, state: "disconnected", error: null, snapshot: null });
        runtime.hc = { id: hc.id, name: hc.name };
        this.machines.set(id, runtime);
        changed = true;
      }
      // its terminals are known by its name (`lab/t3`): renamed, its server starts again under the new one
      if (runtime.hc!.name !== hc.name) {
        this.disconnect(runtime);
        runtime.hc = { id: hc.id, name: hc.name };
        runtime.machine.name = hc.name;
        changed = true;
      }
      if (runtime.machine.logout_warning?.linger_user !== hc.logoutWarning?.linger_user) {
        if (hc.logoutWarning) runtime.machine.logout_warning = hc.logoutWarning;
        else delete runtime.machine.logout_warning;
        changed = true;
      }
      if (!hc.connected) {
        const error = `herdr-core cannot reach this machine (${hc.why ?? "not connected"})`;
        if (runtime.machine.state !== "disconnected" || runtime.machine.error !== error) { this.disconnect(runtime); runtime.machine.error = error; changed = true; }
      } else if (runtime.machine.state === "disconnected") {
        runtime.machine.error = null;
        void this.reconnect(runtime);
      }
    }
    for (const [id, runtime] of this.machines) {
      if (runtime.machine.kind !== "hc" || wanted.has(id)) continue;
      runtime.machine.enabled = false; this.disconnect(runtime);
      this.machines.delete(id); this.agentChanges.forget(id);
      changed = true;
    }
    if (changed) this.emit();
  }
  private mayConnect(runtime: Runtime): boolean {
    const machine = runtime.machine;
    return !machine.herdr_profile_id || !!machine.target && this.profileState.connectionApproved(machine.herdr_profile_id, machine.target);
  }
  private setupOwns(runtime: Runtime): boolean {
    return [...this.jobs.values()].some((job) => job.public.machine_id === runtime.machine.id && (!TERMINAL.has(job.public.phase) || job.closing));
  }
  private mayManageBridge(runtime: Runtime): boolean {
    const machine = runtime.machine;
    return !machine.herdr_profile_id || !!machine.target && this.profileState.approved(machine.herdr_profile_id, machine.target);
  }
  private removeKey(id: string): void {
    for (const suffix of ["", ".pub"]) try { unlinkSync(join(this.sshDir, id + suffix)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  private runtime(machine: Machine): Runtime { return { machine, attempts: 0, generation: 0, refreshing: false, refreshQueued: false, snapshotRevision: 0, terminals: new Set(), finishes: new FinishEpochLedger(machine.snapshot), failures: new RemoteFailures() }; }
  list(): Machine[] {
    const own = this.serverId?.();
    for (const runtime of this.machines.values()) {
      runtime.machine.runtime = runtime.machine.state === "connected" && runtime.machine.herdr ? runtime.machine.herdr.runtime ?? "herdr" : undefined;
      if (runtime.machine.kind !== "hc") runtime.machine.ovis_update = this.updateOffer(runtime);
      if (runtime.retry !== undefined && runtime.retryAt !== undefined) runtime.machine.retry_in_ms = Math.max(0, Math.round(runtime.retryAt - this.now()));
      else delete runtime.machine.retry_in_ms;
      if (runtime.machine.state === "reconnecting" && runtime.failingSince !== undefined) runtime.machine.failing_ms = Math.max(0, Math.round(this.now() - runtime.failingSince));
      else delete runtime.machine.failing_ms;
    }
    const machines = [own ? { ...this.local, server_id: own } : this.local, ...[...this.machines.values()].map((r) => r.machine)];
    // Serving a roster never observes changes: it can be a cached snapshot or a read between a
    // status frame and its counter. Only accepted live snapshots and status frames date changes.
    return machines.map((machine) => {
      if (!machine.snapshot) return machine;
      const snapshot = this.agentChanges.snapshot(machine.id, machine.snapshot, false);
      return snapshot === machine.snapshot ? machine : { ...machine, snapshot };
    });
  }
  /** The fields the updates group (machines-updates.ts) shares with the rest of the manager, each read from its field at every use. */
  private get updatesState(): UpdateState {
    return Object.defineProperties({}, {
      machines: { get: () => this.machines }, jobs: { get: () => this.jobs }, updateQueued: { get: () => this.updateQueued }, autoQueued: { get: () => this.autoQueued },
      ownViaSetup: { get: () => this.ownViaSetup }, ownWaiting: { get: () => this.ownWaiting }, preferences: { get: () => this.preferences },
      autoChain: { get: () => this.autoChain, set: (chain: Promise<void>) => { this.autoChain = chain; } },
    }) as UpdateState;
  }
  private updateOffer(runtime: Runtime): PcUpdateOffer | null { return this.updates.updateOffer(runtime); }
  private watchOwnOffer(runtime: Runtime, generation: number): void { this.updates.watchOwnOffer(runtime, generation); }
  finishEnded(pc: string, epoch: string): boolean {
    if (pc === LOCAL_MACHINE) {
      const current = this.localFinishEpoch?.() ?? this.local.snapshot?.finish_epoch;
      return current !== undefined && current !== epoch;
    }
    return this.machines.get(pc)?.finishes.ended(epoch) ?? false;
  }
  get rosterWatched(): boolean {
    for (const kind of this.listeners.values()) if (kind === "roster") return true;
    return false;
  }

  subscribe(listener: (event: MachineEvent) => void, { internal = false } = {}): () => void {
    this.listeners.set(listener, internal ? "internal" : "roster");
    listener({ type: "machines", machines: this.list() });
    return () => this.listeners.delete(listener);
  }
  private emit(event?: MachineEvent): void {
    if (this.stopped) return;
    if (event?.type === "machine-message" && event.message.type === "pane-status") {
      const changedAt = this.agentChanges.status(event.machine_id, event.message);
      // local patch 25: every frame names the agent's last answer this server saw, the end of a turn a snapshot showed
      // before its frame included: the browser keeps the time a frame names, so the order follows either way
      const replied = this.agentChanges.replied(event.machine_id, event.message.pane_id);
      // a remote PC's own Ovis may name a time of its clock: only this server's is told
      const { changed_at: _theirs, replied_at: _theirReply, ...message } = event.message;
      if (changedAt !== undefined || replied !== undefined || _theirs !== undefined || _theirReply !== undefined) {
        event = { ...event, message: { ...message, ...(changedAt === undefined ? {} : { changed_at: changedAt }), ...(replied === undefined ? {} : { replied_at: replied }) } };
      }
    }
    if (this.listeners.size === 0) return;
    const payload = event ?? { type: "machines", machines: this.list() };
    for (const listener of this.listeners.keys()) listener(payload);
  }
  localMessage(message: ServerMessage): void {
    if (message.type === "pane-status" && (this.localFinishes.stale(message.finish_epoch) || predatesFinish(this.local.snapshot, message))) return;
    if (["pane-status", "pane-exited"].includes(message.type)) {
      this.localRevision++;
      if (this.localBusy) this.localRefreshQueued = true;
    }
    if (message.type === "pane-exited") this.heardAgents.forget(message.pane_id);
    if (message.type === "pane-status" && this.local.snapshot) {
      this.local.snapshot = snapshotAfterStatus(this.local.snapshot, message);
      this.localFinishes.hold(message.finish_epoch, this.bootId);
    }
    if (message.type === "pane-status") queueMicrotask(() => this.lastAnswers.ask(this.local.snapshot?.panes));
    this.emit({ type: "machine-message", machine_id: LOCAL_MACHINE, message });
    if (message.type === "session-changed" || message.type === "pane-exited") void this.refreshLocal();
  }
  resetLocalPanes(): void {
    this.localRevision++;
    this.heardAgents = new AgentNews();
    this.localFinishes = new FinishEpochLedger();
    this.local.snapshot = null;
    this.agentChanges.forget(LOCAL_MACHINE);
  }

  /**
   * Which agent local panes run, as the status collector heard it: in an event (that pane), or
   * in the snapshot it reconciles from. The roster is read on a timer and patched by status
   * frames, which name no agent, so an agent herdr names anew would show up to 5 s late. A page
   * that opens the pane meanwhile takes it for a shell: it opens the terminal lens, and attaching
   * there fits the shared grid to that page. Read again now.
   */
  localAgents(panes: readonly Pick<HerdrPane, "pane_id" | "agent">[], refresh = true): boolean {
    const news = this.heardAgents.hear(panes);
    if (news && refresh) void this.refreshLocal();
    return news;
  }
  /**
   * local patch 25: reads this PC's conversations for the time of their last answer (the Last reply order). Only this
   * PC's: another PC's agents keep the time their status settled.
   */
  readAnswers(reader: AnswerReader): void {
    this.lastAnswers.start(reader, this.local.snapshot?.panes);
  }
  async refreshLocal(): Promise<void> {
    if (this.stopped) return;
    if (this.localBusy) { this.localRefreshQueued = true; return; }
    this.localBusy = true;
    try {
      do {
        this.localRefreshQueued = false;
        const revision = this.localRevision;
        const started = performance.now();
        try {
          const snapshot = await this.readLocal();
          if (this.stopped) break;
          this.localTimeouts = 0;
          if (revision !== this.localRevision) { this.localRefreshQueued = true; continue; }
          this.localDiagnostics.recovered(LOCAL_MACHINE, { operation: "snapshot", elapsed_ms: performance.now() - started });
          if (!olderOrderRead(this.local.snapshot, snapshot) && !this.localFinishes.stale(snapshot.finish_epoch)) {
            this.local.snapshot = this.agentChanges.snapshot(LOCAL_MACHINE, snapshot, true);
            this.localFinishes.settle(snapshot);
            this.lastAnswers.ask(this.local.snapshot.panes);
          }
          this.local.state = "connected"; this.local.error = null;
          this.localRefreshedAt = this.now();
          this.heardAgents.keepOnly(snapshot.panes);
        } catch (e) {
          if (this.stopped) break;
          if (revision !== this.localRevision) { this.localRefreshQueued = true; continue; }
          const code = e instanceof HerdrError ? transportFailureCode(e.code) : null;
          this.localDiagnostics.failed(LOCAL_MACHINE, code ?? "refresh_failed", { operation: "snapshot", elapsed_ms: performance.now() - started });
          this.localTimeouts = e instanceof HerdrError && e.code === "timeout" ? this.localTimeouts + 1 : 0;
          if (this.local.state !== "connected" || this.local.snapshot === null || this.localTimeouts !== 1) {
            this.local.state = "error"; this.local.error = String(e instanceof Error ? e.message : e);
          }
        }
        this.emit();
      } while (this.localRefreshQueued && !this.stopped);
    } finally { this.localBusy = false; }
  }
  private saveSoon(): void {
    if (this.saveTimer || this.stopped) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; if (!this.stopped) { try { this.persist(); } catch (e) { console.error("PC state could not be saved:", e instanceof Error ? e.message : "write failed"); } } }, 1000);
    this.saveTimer.unref();
  }
  /**
   * The registrations cannot be recomputed, so they are written durably (writePrivateState): a
   * crash after a plain rename can leave the file its old length in NULs. Every refresh of a remote
   * PC saves soon, mostly with the same snapshot, so only a document that differs from the one on
   * disk pays for the write and its fsync. `last` is for the save that adds a relay or address PC
   * (addRelay, addAddress): that kind's own file, its registration, goes last instead, so a save that
   * fails before it leaves the PC off disk, as it leaves no key or token (#2833).
   */
  private persist(last?: "address"): void {
    if (last !== "address") this.persistAddress();
    const owned = [...this.machines.values()].filter(({ machine }) => !machine.herdr_profile_id && machine.kind !== "hc").map(({ machine }) => machine);
    const data: StoredMachine[] = owned.filter((m) => m.kind !== "address").map((m) => ({ id: m.id, name: m.name, target: m.target!, ...(m.server_id ? { server_id: m.server_id } : {}), ...(m.bridge_fallback ? { bridge_fallback: true as const } : {}), enabled: m.enabled, snapshot: m.snapshot }));
    const text = JSON.stringify(data);
    // the PCs' registrations are written last: a save that fails before them leaves them as they were on disk, so a
    // PC moved to another address (setup) is saved there only when nothing else of its save can still fail (#2075)
    for (const { machine } of this.machines.values()) if (machine.herdr_profile_id) this.profileState.saveSnapshot(machine.herdr_profile_id, machine.snapshot);
    this.profileState.flush();
    if (text !== this.written || !holdsDocument(this.statePath, text)) { writePrivateState(this.statePath, data); this.written = text; }
    if (last === "address") this.persistAddress();
  }
  /** address-pcs.json: PCs a release from before them would refuse in machines.json */
  private persistAddress(): void {
    const path = this.addressStatePath;
    const pcs: StoredMachine[] = [...this.machines.values()].map(({ machine }) => machine).filter((m) => !m.herdr_profile_id && m.kind === "address")
      .map((m) => ({ id: m.id, name: m.name, kind: "address", address: m.address!, enabled: m.enabled, snapshot: m.snapshot }));
    const text = JSON.stringify(pcs);
    if (text !== this.addressWritten || !holdsDocument(path, text)) {
      if (pcs.length > 0 || this.addressWritten !== undefined || existsSync(path)) writePrivateState(path, pcs);
      this.addressWritten = text;
    }
  }
  job(id: string): SetupJob | undefined { return this.jobs.get(id)?.public; }
  /** Legacy host-stored relay PCs waiting to migrate to the browser's IndexedDB device store. */
  legacyRelayPcs(): LegacyRelayPc[] { return readLegacyRelayPcs(this.stateDir); }
  legacyRelayPcsSnapshot(): LegacyRelayPcsSnapshot { return readLegacyRelayPcsSnapshot(this.stateDir); }
  deleteLegacyRelayPc(id?: string): { readonly removed: boolean; readonly remaining: number; readonly failed?: true } { return deleteLegacyRelayPc(this.stateDir, id); }
  settings(): MachineSettings { return { ...this.preferences, ...(this.setAside.length > 0 ? { set_aside: [...this.setAside] } : {}) }; }
  updateSettings(patch: Record<string, unknown>): MachineSettings { return this.updates.updateSettings(patch); }
  updateBridge(id: string, scheduled = false, expectedRevision?: string): SetupJob { return this.updates.updateBridge(id, scheduled, expectedRevision); }
  update(id: string, shown?: string): { job_id: string } { return this.updates.update(id, shown); }
  install(request: PcInstallRequest, shown?: string): PcInstallJob { return this.setups.install(request, shown); }
  installJob(id: string): PcInstallJob | undefined { return this.installer.job(id); }
  cancelInstall(id: string): void { this.installer.cancel(id); }
  resolveFor(body: unknown): Promise<void> { return this.setups.resolveFor(body); }
  private installConnect: InstallConnect = (request) => this.setups.installConnect(request);
  /** a server an install left running (found only in the old folder): its row says so, once */
  private leftRunning(machineId: string, leftover: Pick<BridgeDescriptor, "pid" | "birth">): void {
    const runtime = this.machines.get(machineId);
    if (!runtime || runtime.machine.leftover_bridge) return;
    runtime.machine.leftover_bridge = { command: leftoverStopCommand(leftover, "posix") };
    console.warn(`ssh_bridge_left_running reason=old_folder_only machine=${runtime.machine.id}`);
    this.emit();
  }
  private showInstall(job: PcInstallJob): void { this.setups.showInstall(job); }
  updateAll(): PcUpdateAll { return this.updates.updateAll(); }
  cancelUpdate(id: string): boolean { return this.updates.cancelUpdate(id); }
  private dropUpdate(runtime: Runtime): void {
    runtime.ownJob?.abort.abort();
    const install = this.installer.runningFor(runtime.machine.id);
    if (install) this.installer.cancel(install.id);
    if (this.updateQueued.delete(runtime.machine.id)) runtime.machine.updating = null;
  }
  private updateRunning(runtime: Runtime): boolean {
    return !!runtime.ownJob || this.updateQueued.has(runtime.machine.id) || this.autoQueued.has(runtime.machine.id) || !!this.installer.runningFor(runtime.machine.id) || [...this.jobs.values()].some((j) => j.public.machine_id === runtime.machine.id && !TERMINAL.has(j.public.phase));
  }
  private mayStartOwn(runtime: Runtime): boolean {
    return this.ownRunning() < OWN_UPDATES_AT_ONCE && (runtime.machine.state === "connected" || this.ownViaSetup.size < SETUP_JOBS_AT_ONCE - 1);
  }
  private ownRunning(): number { let running = this.ownViaSetup.size; for (const runtime of this.machines.values()) if (runtime.ownJob || this.installer.runningFor(runtime.machine.id)) running++; return running; }
  private queueOwn(runtime: Runtime, shown?: string): void {
    const token = Symbol(runtime.machine.id);
    this.updateQueued.set(runtime.machine.id, token);
    this.ownWaiting.push({ id: runtime.machine.id, shown, token });
    runtime.machine.updating = { job_id: "", step: "Waiting for the PCs before it to finish updating…", progress: null, queued: true };
  }
  private nextOwn(): void { this.updates.nextOwn(); }
  private updateOwn(runtime: Runtime, shown?: string): string { return this.updates.updateOwn(runtime, shown); }
  setup(request: SetupRequest, options: SetupOptions = {}): SetupJob { return this.setups.setup(request, options); }
  /** What the setup and install group reads and calls of this manager, each when its code reads or calls it (machines-setup.ts). */
  private setupPorts(): SetupPorts {
    return {
      stopped: () => this.stopped,
      previewProfile: () => this.previewProfile,
      sshDir: () => this.sshDir,
      stateDir: () => this.stateDir,
      now: () => this.now(),
      ownUpdateCheckMs: () => this.ownUpdateCheckMs,
      ownUpdateStartMs: () => this.ownUpdateStartMs,
      installer: () => this.installer,
      profileState: () => this.profileState,
      remoteDiagnostics: () => this.remoteDiagnostics,
      setup: (...args) => this.setup(...args),
      cancelJob: (...args) => this.cancelJob(...args),
      verify: (...args) => this.verify(...args),
      stage: (...args) => this.stage(...args),
      progress: (...args) => this.progress(...args),
      wait: (...args) => this.wait(...args),
      ownOffer: (...args) => this.ownOffer(...args),
      runOwnUpdate: (...args) => this.runOwnUpdate(...args),
      mayManageBridge: (...args) => this.mayManageBridge(...args),
      pause: (...args) => this.pause(...args),
      tunnel: (...args) => this.tunnel(...args),
      step: (...args) => this.step(...args),
      showUpdate: (...args) => this.showUpdate(...args),
      updateOffer: (...args) => this.updateOffer(...args),
      updateRunning: (...args) => this.updateRunning(...args),
      updateOwn: (...args) => this.updateOwn(...args),
      nextOwn: () => this.nextOwn(),
      emit: () => this.emit(),
      runtime: (...args) => this.runtime(...args),
      disconnect: (...args) => this.disconnect(...args),
      prepare: (...args) => this.prepare(...args),
      inspectForAccount: (...args) => this.inspectForAccount(...args),
      observe: (...args) => this.observe(...args),
      publish: (...args) => this.publish(...args),
      persist: () => this.persist(),
      watchOwnOffer: (...args) => this.watchOwnOffer(...args),
      retryLater: (...args) => this.retryLater(...args),
      trackSsh: (ssh, runtime) => { this.sshRuntimes.set(ssh, runtime); },
      bridgePinned: (pin) => this.pins.has(pin),
    };
  }
  private inspectForAccount(job: JobState, ssh: SshConnection, generation: number): Promise<AccountAddTarget> { return inspectAccountOverSsh(job, ssh, generation); }
  accountTake(jobId: string, serverId: string, account: string) { return takeAccountOverSsh(this.jobs, this.machines, jobId, serverId, account); }
  /** a step by its code (its English beside it), or by words with no code: a PC's own notice */
  private step(job: JobState, step: SetupStepCode | string): void {
    job.public.step = typeof step === "string" ? step : setupStepWords(step);
    job.public.step_code = typeof step === "string" ? null : step;
  }
  private stage(job: JobState, phase: SetupJob["phase"], step: SetupStepCode | string): void {
    if (job.abort.signal.aborted) throw new Error("Setup cancelled");
    job.public.phase = phase; this.step(job, step); job.public.challenge = null; job.public.ssh_output = null;
    if (phase === "installing") clearTimeout(job.timer);
    job.public.progress = null;
    this.showUpdate(job);
  }
  private progress(job: JobState, stage: SetupProgress["stage"], done: number, total: number | null): void {
    const now = Date.now();
    if (job.public.progress?.stage !== stage) job.stageStartedAt = now;
    const elapsed = now - job.stageStartedAt;
    job.public.progress = { stage, done, total, rate: elapsed >= 500 && done > 0 ? Math.round(done / (elapsed / 1000)) : null, elapsed_ms: elapsed };
    this.showUpdate(job);
  }
  private showUpdate(job: JobState): void {
    if (!job.runtime) return;
    job.runtime.machine.updating = { job_id: job.public.id, step: job.public.step, progress: job.public.progress ?? null, ...(job.own ? { ovis: true } : {}) };
    if (!this.emitTimer) { this.emitTimer = setTimeout(() => { this.emitTimer = undefined; this.emit(); }, 250); this.emitTimer.unref(); }
  }
  private wait(job: JobState): Promise<string> {
    if (job.abort.signal.aborted) return Promise.reject(new Error("Setup cancelled"));
    return new Promise((resolve, reject) => { job.pending = { resolve, reject }; });
  }
  action(id: string, action: SetupAction): void { this.setups.action(id, action); }
  private cancelJob(id: string, timedOut = false, asked = false): void { this.setups.cancelJob(id, timedOut, asked); }
  private get prepareManager(): PrepareManager { return this.setups.prepareManager; }
  private prepare(runtime: Runtime, job?: JobState): Promise<void> {
    return prepareRun(this.prepareManager, runtime, job);
  }
  /** The bridge's endpoint for the PC this SSH connection reaches, by bridge-proof.ts bridgeTransport (reachBridge). */
  private tunnel(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<{ url: string; token: string }> { return reachBridge(ssh, descriptor, this.sshRuntimes.get(ssh), this.pins, () => { this.persist(); this.emit(); }); }
  fallbackPcs(): string[] { return [...this.machines.values()].flatMap(({ machine }) => machine.bridge_fallback ? [machine.id] : []); } // PCs reached without the channel, until remote-v61
  /** A browser's local TCP forward is separate from the bridge and belongs to this SSH connection (port-forward.ts). */
  forwardWebPort(id: string, remotePort: number, bind: string, ovisPort: number, signal: AbortSignal, holder?: ForwardHolder): Promise<number> {
    return openWebForward(this.machines.get(id), id, remotePort, bind, ovisPort, signal, holder);
  }
  /** Ends a browser panel's forward once nothing shows its port; false where there is none to end (port-forward.ts closeWebForward). */
  releaseWebPort(id: string, remotePort: number, bind: string): Promise<boolean> {
    return closeWebForward(this.machines.get(id), remotePort, bind);
  }
  private pause(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, this.ownUpdatePollMs);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
  private get ownUpdateManager(): OwnUpdateManager { return this.setups.ownUpdateManager; }
  private ownOffer(ssh: SshConnection, descriptor: BridgeDescriptor, target: SshTarget, signal?: AbortSignal): ReturnType<typeof ownUpdateOffer> {
    return ownUpdateOffer(this.ownUpdateManager, ssh, descriptor, target, signal);
  }
  private runOwnUpdate(job: JobState, ssh: SshConnection, host: RemoteHost, descriptor: BridgeDescriptor, expectedSocket: string, offer: RemoteOvis): Promise<BridgeDescriptor> {
    return runOwnUpdate(this.ownUpdateManager, job, ssh, host, descriptor, expectedSocket, offer);
  }
  private verify(ssh: SshConnection, descriptor: BridgeDescriptor, expectedSocket: string, forReplacement = false, discover = false): ReturnType<MachineSetups["verify"]> { return this.setups.verify(ssh, descriptor, expectedSocket, forReplacement, discover); }
  endpoint(id: string): { url: string; token: string } | undefined {
    const runtime = this.machines.get(id);
    return runtime?.machine.enabled && runtime.machine.state === "connected" ? runtime.endpoint : undefined;
  }
  /** Wait for the upstream before handing a socket to the browser. A failed open releases its registration. */
  async openTerminal(id: string, options: {
    readonly signal: AbortSignal;
    readonly readOnly: boolean;
    readonly browserSnapshot: (snapshot: SessionSnapshot) => SessionSnapshot;
    readonly receiptIds: RelayReceiptIds;
    readonly principal: string | undefined;
    readonly browser: string | undefined;
  }): Promise<MachineRelay | undefined> {
    const { signal } = options;
    signal.throwIfAborted();
    let relay: MachineRelay | undefined;
    const abort = () => relay?.close();
    try {
      relay = new MachineRelay(this, id, options.readOnly, options.browserSnapshot,
        (browser) => options.receiptIds.scope(id, options.principal, browser), options.browser);
      signal.addEventListener("abort", abort, { once: true });
      await relay.ready;
      signal.throwIfAborted();
      return relay;
    } catch (error) {
      relay?.close();
      if (error instanceof MachineOffline) return undefined;
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  /** how a PC of this server's is reached, without reading the roster; undefined for none of them (this PC included) */
  kindOf(id: string): Machine["kind"] | undefined { return this.machines.get(id)?.machine.kind; }
  trackTerminal(id: string, close: () => void): () => void {
    const runtime = this.machines.get(id);
    runtime?.terminals.add(close);
    return () => runtime?.terminals.delete(close);
  }
  private async readRelayHerdr(runtime: Runtime, endpoint: { url: string; token: string }, generation: number): Promise<void> {
    try {
      const r = await fetch(endpoint.url + "/api/health", { headers: { authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) { await discard(r); return; }
      const { herdr } = await readCappedJson<{ herdr?: HerdrIdentity }>(r, REMOTE_LIMITS.health);
      if (generation !== runtime.generation || this.stopped) return;
      if (typeof herdr?.version === "string" && Number.isInteger(herdr.protocol)) runtime.machine.herdr = herdr;
    } catch { }
  }
  private scheduleRefresh(runtime: Runtime, generation: number, delayMs: number): void {
    if (generation !== runtime.generation || this.stopped || !runtime.endpoint) return;
    if (runtime.refreshTimer !== undefined) return;
    runtime.refreshTimer = setTimeout(() => {
      runtime.refreshTimer = undefined;
      if (generation !== runtime.generation || this.stopped) return;
      void this.refresh(runtime).catch((e) => this.lost(runtime, generation, e));
    }, delayMs);
    runtime.refreshTimer.unref();
  }
  private async refresh(runtime: Runtime): Promise<void> {
    if (!runtime.endpoint || this.stopped) return;
    if (runtime.refreshing) { runtime.refreshQueued = true; return; }
    if (runtime.refreshTimer !== undefined) { clearTimeout(runtime.refreshTimer); runtime.refreshTimer = undefined; }
    runtime.refreshing = true;
    const endpoint = runtime.endpoint;
    const generation = runtime.generation;
    // an hc machine's own server gives up on its core at 30 s (apps/host/herdr/client.ts): its answer, not this deadline, ends a slow read
    const timeoutMs = runtime.hc ? 45_000 : 15_000;
    const maxInlineRetries = 1;
    let inlineRetries = 0;
    try {
      if ((runtime.forward || runtime.hc) && !runtime.machine.herdr) {
        await this.readRelayHerdr(runtime, endpoint, generation);
        if (generation !== runtime.generation || this.stopped) return;
      }
      do {
        runtime.refreshQueued = false;
        const revision = runtime.snapshotRevision;
        try {
          const r = await fetch(endpoint.url + "/api/session", { headers: { authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.timeout(timeoutMs) });
          if (!r.ok) { await discard(r); throw new Error(`Remote herdr unavailable (${r.status})`); }
          const snapshot = remoteSnapshot((await readCappedJson<{ snapshot?: unknown } | null>(r, REMOTE_LIMITS.sessionSnapshot))?.snapshot);
          if (snapshot === null) throw new Error("This PC sent a session this server cannot read");
          if (generation !== runtime.generation || this.stopped) return;
          if (revision !== runtime.snapshotRevision) {
            runtime.refreshQueued = true;
            if (inlineRetries < maxInlineRetries) { inlineRetries++; continue; }
            break;
          }
          if (!runtime.move) runtime.machine.error = null;
          if (this.admitRemote(runtime, snapshot)) { this.publish(runtime, snapshot, true); this.emit(); }
        } catch (e) {
          if (generation !== runtime.generation || this.stopped) return;
          if (revision !== runtime.snapshotRevision) {
            runtime.refreshQueued = true;
            if (inlineRetries < maxInlineRetries) { inlineRetries++; continue; }
            break;
          }
          throw e;
        }
      } while (runtime.refreshQueued && generation === runtime.generation && !this.stopped);
    } finally {
      runtime.refreshing = false;
      if (runtime.refreshQueued && runtime.endpoint && !this.stopped) {
        runtime.refreshQueued = false;
        if (generation !== runtime.generation) {
          const nextGeneration = runtime.generation;
          void this.refresh(runtime).catch((e) => this.lost(runtime, nextGeneration, e));
        } else {
          this.scheduleRefresh(runtime, generation, runtime.hc ? 1_500 : 250);
        }
      }
    }
  }
  private async observe(runtime: Runtime): Promise<void> {
    const generation = runtime.generation;
    await this.refresh(runtime);
    if (generation !== runtime.generation || this.stopped) throw new Error("Connection cancelled");
    runtime.machine.state = "connected"; runtime.machine.action_required = null; runtime.machine.found_herdr_sessions = undefined; runtime.machine.found_ovis = undefined; runtime.machine.remote_ovis = null; runtime.remoteRevision = undefined; runtime.installFix = undefined; runtime.attempts = 0; runtime.failingSince = undefined; runtime.updateCancelled = false;
    this.openObserver(runtime, generation);
    this.watchOwnOffer(runtime, generation);
    if (runtime.ssh) runtime.ssh.onExit = () => this.lost(runtime, generation, new Error("SSH connection ended"));
    runtime.poll = setInterval(() => void this.refresh(runtime).catch((e) => this.lost(runtime, generation, e)), runtime.hc ? 30_000 : 5000);
    runtime.poll.unref();
    if (runtime.ssh || runtime.forward) this.watchMove(runtime, generation);
  }
  private watchMove(runtime: Runtime, generation: number): void {
    const watch = runtime.moveWatch ??= { reading: false, again: false };
    if (watch.reading) { watch.again = true; return; }
    clearTimeout(watch.timer);
    watch.reading = true;
    void readMoveOffer(runtime.endpoint!).catch(() => undefined).then((offer) => {
      watch.reading = false;
      if (generation !== runtime.generation || this.stopped) return;
      if (offer !== undefined && JSON.stringify(offer) !== JSON.stringify(runtime.machine.runtime_move)) { runtime.machine.runtime_move = offer; this.emit(); }
      const state = runtime.machine.runtime_move?.status.state;
      const delay = watch.again ? 0 : state === "waiting" || state === "moving" ? this.moveOfferMs.active : this.moveOfferMs.idle;
      watch.again = false;
      watch.timer = setTimeout(() => this.watchMove(runtime, generation), delay);
      watch.timer.unref();
    });
  }
  moveOfferSoon(id: string): void {
    const runtime = this.machines.get(id);
    if (runtime?.moveWatch && runtime.machine.state === "connected" && !this.stopped) this.watchMove(runtime, runtime.generation);
  }
  /**
   * `replaced`: it takes the place of a socket of a PC still connected (`moved`). What that PC said between the two is
   * lost: its own browser panels may have changed meanwhile, so the windows here are told to read them again once the
   * new socket is open (packages/protocol/browser-panel.ts).
   */
  private openObserver(runtime: Runtime, generation: number, replaced = false): void {
    // one status socket per PC: one left open would handle every frame twice and outlive disconnect()
    const previous = runtime.observer;
    if (previous) { previous.onclose = null; previous.onerror = null; previous.onmessage = null; previous.close(); }
    const endpoint = runtime.endpoint!;
    const ws = authenticatedWebSocket(endpoint.url.replace("http:", "ws:") + "/ws", endpoint.token);
    runtime.observer = ws;
    const lost = (error: unknown) => this.lost(runtime, generation, error);
    ws.onopen = socketHandler(() => {
      if (generation !== runtime.generation || this.stopped) return;
      this.remoteDiagnostics.recovered(runtime.machine.id, { operation: "bridge", machine_id: runtime.machine.id });
      ws.send(JSON.stringify({ type: "role", mode: "observe" }));
      if (replaced) this.emit({ type: "machine-message", machine_id: runtime.machine.id, message: { type: "browser-panels" } });
    }, lost);
    ws.onmessage = socketHandler((event: MessageEvent) => {
      if (generation !== runtime.generation || this.stopped) return;
      let message = remoteFrame(String(event.data));
      if (message === null) return;
      if (message.type === "pane-status" && (runtime.finishes.stale(message.finish_epoch) || predatesFinish(runtime.machine.snapshot, message))) return;
      if (["snapshot", "pane-status", "pane-exited"].includes(message.type)) runtime.snapshotRevision++;
      if (message.type === "snapshot") {
        const snapshot = message.snapshot;
        const admitted = this.admitRemote(runtime, snapshot);
        message = { ...message, snapshot: this.agentChanges.snapshot(runtime.machine.id, snapshot, admitted) };
        if (admitted) {
          runtime.machine.snapshot = snapshot;
          runtime.failures.seed(snapshot);
          runtime.finishes.hold(snapshot.finish_epoch, snapshot.order_epoch);
          this.push.seed(forAlerts(snapshot.panes), runtime.machine.id, runtime.machine.name, pcServerId(runtime.machine), { tabs: snapshot.tabs });
          this.emit();
        }
      }
      if (message.type === "pane-status") {
        const before = runtime.machine.snapshot;
        const { pane_id: id } = message;
        if (before) {
          runtime.machine.snapshot = snapshotAfterStatus(before, message);
          runtime.finishes.hold(message.finish_epoch, runtime.acceptedEpoch);
        }
        if (runtime.candidate) runtime.candidate = snapshotAfterStatus(runtime.candidate, message);
        void this.push.onStatus(id, alertStatus(message.agent_status, message.background_wait), runtime.machine.id).catch(() => {});
        if (runtime.failures.changed(message)) void this.push.onFailed(id, runtime.machine.id).catch(() => {});
      }
      if (message.type === "pane-exited") {
        runtime.failures.forget(message.pane_id);
        void this.push.onEnded(message.pane_id, runtime.machine.id).catch(() => {});
      }
      if (message.type === "terminals-lost") void this.push.onTerminalsLost(runtime.machine.id).catch(() => {});
      this.emit({ type: "machine-message", machine_id: runtime.machine.id, message });
      // a status frame is shown as it comes (above): behind an hc machine's stream of them (its core may be across a
      // slow link) the snapshot is read once they settle
      if (runtime.hc && message.type === "pane-status") this.scheduleRefresh(runtime, generation, 2_000);
      else if (["pane-status", "pane-exited", "session-changed"].includes(message.type)) void this.refresh(runtime).catch(lost);
    }, lost);
    ws.onclose = socketHandler(() => lost(new Error(runtime.forward ? "Connection to this PC was lost" : runtime.hc ? "This machine's server connection was lost" : "SSH bridge connection interrupted")), lost);
    ws.onerror = socketHandler(() => ws.close(), lost);
  }
  private lost(runtime: Runtime, generation: number, error: unknown): void {
    if (generation !== runtime.generation || !runtime.machine.enabled || this.stopped) return;
    this.remoteDiagnostics.failed(runtime.machine.id, error instanceof MachineActionRequired ? "action_required" : "connection_lost", { operation: "bridge", machine_id: runtime.machine.id });
    const message = error instanceof Error ? error.message : String(error);
    // a session that was up and is lost may come back on the first try again; a try that failed has said something
    if (runtime.machine.state === "connected" || error instanceof MachineActionRequired) runtime.failingSince = undefined;
    else runtime.failingSince ??= this.now();
    this.disconnect(runtime);
    runtime.machine.error = message;
    // the other PC turned this one away for good (revoked it, say): trying again could only fail the same way
    if (error instanceof AddressPcRefused) {
      runtime.machine.state = "error"; runtime.machine.action_required = null;
      this.emit();
      return;
    }
    if (error instanceof MachineActionRequired && error.action !== "windows_login") {
      runtime.machine.state = "error"; runtime.machine.action_required = error.action;
      runtime.machine.found_herdr_sessions = error.foundHerdrSessions;
      runtime.machine.found_ovis = error.foundOvis;
      this.emit();
      // SSH itself just worked without a password, so the update can run unattended
      if (error.action === "update_bridge" && this.preferences.auto_update_bridges && this.mayManageBridge(runtime) && !runtime.updateCancelled) this.queueAutoUpdate(runtime.machine.id);
      return;
    }
    runtime.machine.action_required = error instanceof MachineActionRequired ? error.action : null;
    if (!(error instanceof MachineActionRequired)) waitsOnApproval(runtime, message);
    this.retryLater(runtime);
  }
  private retryLater(runtime: Runtime): void {
    runtime.machine.state = "reconnecting";
    const delay = Math.min(60_000, 1000 * 2 ** Math.min(runtime.attempts++, 6));
    runtime.retryAt = this.now() + delay;
    runtime.retry = setTimeout(() => { runtime.retry = undefined; if (!this.setupOwns(runtime)) void this.reconnect(runtime); }, delay); runtime.retry.unref();
    this.emit();
  }
  retryNow(id: string): void {
    const runtime = this.machines.get(id);
    if (!runtime || runtime.retry === undefined || this.stopped || !runtime.machine.enabled) return;
    if (runtime.triedAt !== undefined && this.now() - runtime.triedAt < DEMANDED_RETRY_INTERVAL_MS) return;
    clearTimeout(runtime.retry); runtime.retry = undefined;
    void this.reconnect(runtime);
  }
  private async reconnect(runtime: Runtime): Promise<void> {
    if (this.setupOwns(runtime)) return;
    if (!this.mayConnect(runtime)) return;
    if (this.stopped || !runtime.machine.enabled) return;
    this.disconnect(runtime);
    runtime.triedAt = this.now();
    // a PC that waits on its Tailscale approval goes on asking through the next try, which prints the new link
    runtime.machine.state = "reconnecting"; if (runtime.machine.action_required !== "tailscale_check") runtime.machine.action_required = null; this.emit();
    const generation = runtime.generation;
    if (runtime.hc) {
      const hc = runtime.hc;
      const current = () => generation === runtime.generation && !this.stopped && runtime.hc === hc;
      try {
        delete runtime.machine.herdr;
        const prior = this.bridgeWork.get(hc.id) ?? Promise.resolve();
        await this.trackBridgeWork(hc.id, prior.catch(() => undefined).then(async () => {
          if (!current()) return;
          const bridge = await this.hcStart!(hc, this.stopping.signal);
          if (!current()) { await bridge.stop(); return; }
          hc.bridge = bridge; runtime.endpoint = bridge.endpoint;
          void bridge.exited.then(() => this.lost(runtime, generation, new Error("This machine's server stopped")));
        }));
        if (!current()) return;
        await this.observe(runtime); this.emit();
      } catch (e) { this.lost(runtime, generation, e); }
      return;
    }
    if (runtime.machine.kind === "address") {
      try {
        delete runtime.machine.herdr;
        await checkAddressTarget(runtime.machine.address!);
        if (generation !== runtime.generation || this.stopped) return;
        runtime.forward = openAddressPcForward(runtime.machine.address!, loadAddressPcToken(this.addressTokenPath(runtime.machine.id)), (error) => this.lost(runtime, generation, error));
        runtime.endpoint = runtime.forward.endpoint;
        await this.observe(runtime); this.emit();
      } catch (e) { this.lost(runtime, generation, e); }
      return;
    }
    runtime.ssh = new SshConnection(runtime.machine.target!, this.sshDir, join(this.sshDir, runtime.machine.id)); this.sshRuntimes.set(runtime.ssh, runtime);
    // Tailscale holding this login for an approval is said while ssh still waits, with its link: a try after the approval gets in
    runtime.ssh.onOutput = (text) => {
      if (generation !== runtime.generation || this.stopped || (runtime.machine.action_required === "tailscale_check" && runtime.machine.error === text) || !waitsOnApproval(runtime, text)) return;
      runtime.machine.error = text;
      this.emit();
    };
    try {
      await runtime.ssh.start(); await this.prepare(runtime);
      if (generation !== runtime.generation || this.stopped) return;
      await this.observe(runtime); this.emit();
    } catch (e) { this.lost(runtime, generation, e); }
  }
  private queueAutoUpdate(id: string): void { this.updates.queueAutoUpdate(id); }
  private trackBridgeWork(id: string, work: Promise<void>): Promise<void> {
    const tracked = work.finally(() => {
      if (this.bridgeWork.get(id) === tracked) this.bridgeWork.delete(id);
    });
    this.bridgeWork.set(id, tracked);
    return tracked;
  }
  private disconnect(runtime: Runtime): void {
    if (!this.stopped && runtime.observer) this.agentChanges.disconnected(runtime.machine.id);
    runtime.generation++;
    runtime.failures.reset();
    runtime.refreshQueued = false;
    clearTimeout(runtime.retry); runtime.retry = undefined; clearInterval(runtime.poll);
    clearTimeout(runtime.refreshTimer); runtime.refreshTimer = undefined;
    clearInterval(runtime.offerTimer); runtime.offerTimer = undefined; runtime.ownOffer = undefined; runtime.offerRevision = undefined;
    runtime.abort?.abort(); runtime.abort = undefined;
    runtime.observer?.close(); runtime.observer = undefined;
    for (const close of runtime.terminals) close(); runtime.terminals.clear();
    runtime.ssh?.close(); runtime.ssh = undefined; runtime.endpoint = undefined;
    const webForwards = runtime.webForwards;
    runtime.webForwards = undefined;
    if (webForwards) {
      for (const { ssh } of webForwards.open.values()) void ssh.close().catch(() => {});
      webForwards.open.clear();
    }
    runtime.forward?.close(); runtime.forward = undefined;
    if (runtime.hc?.bridge) {
      const drain = runtime.hc.bridge.stop().catch((error) => console.warn("Could not stop the machine bridge:", error));
      void this.trackBridgeWork(runtime.hc.id, drain);
      runtime.hc.bridge = undefined;
    }
    runtime.verification?.abort.abort(); runtime.verification = undefined;
    runtime.acceptedEpoch = undefined; runtime.candidate = undefined; runtime.candidateRun = undefined; delete runtime.machine.source_boot_id;
    runtime.move = undefined;
    clearTimeout(runtime.moveWatch?.timer); runtime.moveWatch = undefined; delete runtime.machine.runtime_move;
    runtime.machine.state = "disconnected";
  }
  private admitRemote(runtime: Runtime, snapshot: SessionSnapshot): boolean {
    if (runtime.finishes.stale(snapshot.finish_epoch)) return false;
    const epoch = snapshot.order_epoch;
    if (typeof epoch !== "string" || !Number.isSafeInteger(snapshot.read_seq)) return true;
    if (epoch === runtime.acceptedEpoch) return !olderOrderRead(runtime.machine.snapshot, snapshot);
    if (!olderOrderRead(runtime.candidate, snapshot)) { runtime.candidate = snapshot; runtime.candidateRun = snapshot.finish_epoch; }
    this.sourceCheck(runtime);
    return false;
  }
  private sourceCheck(runtime: Runtime): { call: SourceCheck; fresh: boolean } | null {
    if (runtime.verification) return { call: runtime.verification, fresh: false };
    const endpoint = runtime.endpoint;
    if (!endpoint || this.stopped) return null;
    const id = runtime.machine.id;
    const now = this.now();
    const last = this.sourceStarts.get(id);
    if (last !== undefined && now - last < SOURCE_CHECK_INTERVAL_MS) return null;
    this.sourceStarts.set(id, now);
    const token = ++this.sourceToken;
    const generation = runtime.generation;
    const abort = new AbortController();
    const current = () => !this.stopped && runtime.generation === generation && runtime.endpoint === endpoint && runtime.verification?.token === token;
    const call: SourceCheck = { token, abort, promise: Promise.resolve(null) };
    runtime.verification = call;
    call.promise = (async () => {
      try {
        const response = await fetch(`${endpoint.url}/api/health`, { headers: { authorization: `Bearer ${endpoint.token}` }, signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]) });
        if (!current() || !response.ok) { await discard(response); return null; }
        const webUi = (await readCappedJson<{ web_ui?: { boot_id?: unknown; server_id?: unknown } } | null>(response, REMOTE_LIMITS.health))?.web_ui;
        const boot = webUi?.boot_id;
        if (!current() || typeof boot !== "string" || boot === "") return null;
        if (typeof webUi?.server_id === "string" && SERVER_ID_PATTERN.test(webUi.server_id) && runtime.machine.server_id !== webUi.server_id) { runtime.machine.server_id = webUi.server_id; this.saveSoon(); }
        this.proved(runtime, boot);
        return boot;
      } catch { return null; }
      finally { if (runtime.verification?.token === token) runtime.verification = undefined; }
    })();
    return { call, fresh: true };
  }
  private publish(runtime: Runtime, snapshot: SessionSnapshot, settled = false, server?: string): void {
    if (runtime.move) { runtime.move.snapshot = snapshot; runtime.move.snapshotServer = settled ? snapshot.order_epoch : server; return; }
    this.agentChanges.snapshot(runtime.machine.id, snapshot, true);
    runtime.machine.snapshot = snapshot;
    runtime.failures.seed(snapshot);
    if (settled) runtime.finishes.settle(snapshot); else runtime.finishes.hold(snapshot.finish_epoch, server);
    this.saveSoon();
    // A refresh that did not race the observer can recover status changes it missed while disconnected.
    this.push.seed(forAlerts(snapshot.panes), runtime.machine.id, runtime.machine.name, pcServerId(runtime.machine), { reconcileDeferrals: settled, tabs: snapshot.tabs });
  }
  private proved(runtime: Runtime, boot: string): void {
    runtime.machine.source_boot_id = boot;
    runtime.acceptedEpoch = boot;
    const candidate = runtime.candidate;
    const run = runtime.candidateRun;
    runtime.candidate = undefined; runtime.candidateRun = undefined;
    if (candidate?.order_epoch === boot && !olderOrderRead(runtime.machine.snapshot, candidate)) this.publish(runtime, candidate, false, candidate.finish_epoch === run ? boot : undefined);
    else if (runtime.machine.snapshot?.order_epoch !== boot) {
      const generation = runtime.generation;
      void this.refresh(runtime).catch((e) => this.lost(runtime, generation, e));
    }
    this.emit();
  }
  /**
   * GET /api/machines?verify_source_boot: the boot id of the server behind a PC, proved during this
   * request. A health call that was already running when it came is waited for but proves nothing to
   * it; the caller's abort ends only its own wait.
   */
  async verifySourceBoot(id: string, signal?: AbortSignal): Promise<SourceProof> {
    if (id === LOCAL_MACHINE) return this.bootId ? { boot_id: this.bootId } : { refused: "unverified" };
    const runtime = this.machines.get(id);
    if (!runtime) return { refused: "unknown" };
    if (!runtime.endpoint) return { refused: "unverified" };
    const generation = runtime.generation;
    const check = this.sourceCheck(runtime);
    if (!check) return { refused: "interval" };
    const aborted = signal ? new Promise<null>((resolve) => {
      if (signal.aborted) resolve(null);
      signal.addEventListener("abort", () => resolve(null), { once: true });
    }) : null;
    const boot = await (aborted ? Promise.race([check.call.promise, aborted]) : check.call.promise);
    if (!check.fresh || boot === null || signal?.aborted || this.stopped || runtime.generation !== generation) return { refused: "unverified" };
    return { boot_id: boot };
  }
  refreshAfterMove(id: string): () => void {
    const runtime = this.machines.get(id);
    const generation = runtime?.generation;
    return () => {
      if (!runtime || runtime.generation !== generation || this.stopped) return;
      void this.refresh(runtime).catch((e) => this.lost(runtime, generation!, e));
    };
  }
  patch(id: string, patch: { name?: unknown; enabled?: unknown }): void {
    const runtime = this.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.machine.herdr_profile_id) throw new Error("Rename or disable this machine in herdr");
    if (runtime.machine.kind === "hc") throw new Error(HC_MACHINE_MANAGED);
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") throw new Error("enabled must be boolean");
    if (patch.name !== undefined) { if (typeof patch.name !== "string" || !patch.name.trim() || patch.name.length > 100) throw new Error("Enter a PC name (1–100 characters)"); runtime.machine.name = patch.name.trim(); }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new Error("enabled must be boolean");
      runtime.machine.enabled = patch.enabled;
      if (!patch.enabled && (runtime.machine.action_required === "windows_login" || runtime.machine.action_required === "tailscale_check")) { runtime.machine.action_required = null; runtime.machine.error = null; }
      this.disconnect(runtime);
      for (const [id, job] of this.jobs) if (job.public.machine_id === runtime.machine.id) this.cancelJob(id);
      if (!patch.enabled) this.dropUpdate(runtime);
      // turned on again by a person: what fails from here on is a new run of failures
      if (patch.enabled) { runtime.failingSince = undefined; void this.reconnect(runtime); }
    }
    this.persist(); this.emit();
  }
  remove(id: string): void {
    const runtime = this.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.machine.herdr_profile_id) throw new Error("Remove this machine in herdr");
    if (runtime.machine.kind === "hc") throw new Error(HC_MACHINE_MANAGED);
    runtime.machine.enabled = false; this.disconnect(runtime);
    for (const [jobId, job] of this.jobs) if (job.public.machine_id === id) this.cancelJob(jobId);
    this.dropUpdate(runtime);
    // the key goes first: a registration saved without the PC must not leave its credential behind
    if (runtime.machine.kind === "address") removeAddressPcToken(this.addressTokenPath(id));
    this.machines.delete(id); this.agentChanges.forget(id); this.persist();
    for (const suffix of ["", ".pub"]) try { unlinkSync(join(this.sshDir, id + suffix)); } catch {}
    this.emit();
  }
  private addressTokenPath(id: string): string { return join(this.stateDir, "address-pcs", `${id}.json`); }
  /**
   * Add a connection → Direct, an https address: pairs with that PC's own Ovis with the six-digit code it shows, as a
   * device that drives it (apps/host/services/machines/address-pc.ts), and adds it once that pairing is saved here.
   */
  async addAddress(address: unknown, code: unknown, name?: unknown): Promise<Machine> {
    if (this.stopped) throw new Error("Server stopping");
    const origin = addressOrigin(address);
    if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) throw new AddressPcError("code");
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 100)) throw new Error("Enter a PC name (1–100 characters)");
    const added = (): boolean => [...this.machines.values()].some(({ machine }) => machine.address === origin);
    if (added()) throw new AddressPcError("added");
    await checkAddressTarget(origin);
    // a code this PC shows, typed with this PC's own address, would pair it with itself
    if (this.bootId && await addressBootId(origin) === this.bootId) throw new AddressPcError("self");
    const deviceToken = await pairAddressPc(origin, code.trim(), pcLabel());
    if (this.stopped || added()) throw new Error(this.stopped ? "Server stopping" : `That PC is already added. It now also lists ${pcLabel()} once more under Phone & devices: revoke that one there.`);
    const id = randomUUID();
    const tokenPath = this.addressTokenPath(id);
    const runtime = this.runtime({
      id, name: typeof name === "string" ? name.trim() : new URL(origin).hostname, kind: "address", address: origin,
      enabled: true, state: "connecting", error: null, snapshot: null,
    });
    const generation = runtime.generation;
    // the PC is added only once its registration is on disk: a save that fails leaves no PC, connection or token behind
    try {
      runtime.forward = openAddressPcForward(origin, deviceToken, (error) => this.lost(runtime, generation, error));
      runtime.endpoint = runtime.forward.endpoint;
      this.machines.set(id, runtime);
      saveAddressPcToken(tokenPath, deviceToken); this.persist("address");
    } catch (error) {
      this.machines.delete(id);
      runtime.machine.enabled = false; this.disconnect(runtime);
      removeAddressPcToken(tokenPath);
      throw new Error(`This PC could not be saved (${error instanceof Error ? error.message : String(error)}). That PC already lists it under Phone & devices as ${pcLabel()}: revoke it there.`, { cause: error });
    }
    this.emit();
    try { await this.observe(runtime); this.emit(); } catch (e) { this.lost(runtime, generation, e); }
    return runtime.machine;
  }

  listSshCandidates() {
    return sshCandidates(this.sshCandidateOptions);
  }

  async stop(): Promise<void> {
    this.stopped = true; this.agentChanges.flush(); clearTimeout(this.discoveryTimer); clearTimeout(this.hcTimer); clearInterval(this.localTimer); clearTimeout(this.saveTimer);
    for (const id of this.jobs.keys()) this.cancelJob(id);
    this.installer.stop();
    for (const runtime of this.machines.values()) { runtime.ownJob?.abort.abort(); this.disconnect(runtime); }
    this.listeners.clear();
    this.stopping.abort();
    await Promise.allSettled(this.bridgeWork.values());
  }
}
