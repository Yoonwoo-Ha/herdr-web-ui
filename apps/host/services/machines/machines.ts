import { MachineOffline, MachineRelay, type RelayReceiptIds } from "./machine-relay.ts";
import { AgentNews } from "./agent-news.ts";
import { authenticatedWebSocket } from "../../platform/remote-websocket.ts";
import { socketHandler } from "../../platform/socket-handler.ts";
import { remoteFrame, remoteSnapshot } from "./remote-frames.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { LOCAL_MACHINE, pcServerId, type HerdrIdentity, type Machine, type MachineEvent, type MachineSettings, type PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import type { ServerMessage, SessionSnapshot, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { PushService } from "../notify/push-payload.ts";
import { questionMarks } from "../notify/question-book.ts";
import { alertStatus } from "../../../../packages/protocol/notify-policy.ts";
import { HerdrError, sessionSnapshot } from "../../herdr/client.ts";
import { ConnectionDiagnostics, transportFailureCode } from "../../platform/connection-diagnostics.ts";
import { FinishEpochLedger } from "../../panes/finish-epoch-ledger.ts";
import { labelOmoPanes } from "../../panes/transcript-paths.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import { holdsDocument, readStateDocument, setAsideDamaged } from "../../platform/state-document.ts";
import { AgentChanges } from "../../panes/agent-changes.ts";
import { discard, readCappedJson, REMOTE_LIMITS } from "../../platform/remote-json.ts";
import { SERVER_ID_PATTERN } from "../../../../packages/mux/relay-offer.ts";
import { sshCandidates, type SshCandidatesOptions } from "./ssh-candidates.ts";
import { readMoveOffer } from "./remote-move.ts";
import { MachineUpdates } from "./machines-updates.ts";
import type { HcMachine, MachineBridge } from "../../herdr-core/machine-bridge.ts";
import { addressBootId, addressOrigin, AddressPcError, AddressPcRefused, checkAddressTarget, knowsToken, loadAddressPcToken, openAddressPcForward, pairAddressPc, removeAddressPcToken, saveAddressPcToken } from "./address-pc.ts";
import { lastSaid, SshLink, SshPcError, sshDestination, type SshDestination } from "./ssh-link.ts";
import { openSshPc, pairSshPc, type SshPcDoor } from "./ssh-pc.ts";
import { predatesFinish, snapshotAfterStatus } from "../../../../packages/protocol/pane-status.ts";
import { RemoteFailures } from "./remote-failures.ts";
import { deleteLegacyRelayPc, readLegacyRelayPcs, readLegacyRelayPcsSnapshot, type LegacyRelayPc, type LegacyRelayPcsSnapshot } from "./legacy-relay-pcs.ts";
import { DEMANDED_RETRY_INTERVAL_MS, forAlerts, HC_MACHINE_MANAGED, MOVE_OFFER_MS, olderOrderRead, OWN_CHECK_WAIT_MS, OWN_UPDATE_POLL_MS, OWN_UPDATE_START_MS, QUICK_TRIES, type Runtime, ADDED_KINDS, type AddedKind, savedPlace, SOURCE_CHECK_INTERVAL_MS, SSH_SETTLED, SSH_SETTLED_RETRY_MS, type SourceCheck, type SourceProof, type StoredMachine } from "./machines-parts.ts";

export { DEMANDED_RETRY_INTERVAL_MS, olderOrderRead, OWN_UPDATE_START_MS, PcUpdateRefused, type Runtime, SOURCE_CHECK_INTERVAL_MS, type SourceProof } from "./machines-parts.ts";
export { AgentNews, bridgeAgentNews } from "./agent-news.ts";

const sshSettled = ({ machine: { ssh } }: Runtime): boolean => ssh?.trouble !== undefined && SSH_SETTLED.has(ssh.trouble.failure);
interface SshAdding { readonly link: SshLink; readonly done: Promise<Machine>; said(): string }
/** So long the end of an add over SSH is kept for whoever asks for it again. */
const SSH_TOLD_MS = 30_000;
const SSH_HEARD_CHARS = 16_384;
const pcLabel = (): string => `Ovis on ${hostname()}`.slice(0, 64);

/**
 * The PCs this server knows and their connections. A member marked @internal is not private only because the manager's
 * updates group (machines-updates.ts) reaches it: nothing else may use it.
 */
export class MachineManager {
  /** @internal */ readonly machines = new Map<string, Runtime>();
  private listeners = new Map<(event: MachineEvent) => void, "internal" | "roster">();
  /** @internal */ stopped = false;
  private readonly bridgeWork = new Map<string, Promise<void>>();
  private localBusy = false;
  private localRefreshQueued = false;
  private localRefreshedAt?: number;
  private localRevision = 0;
  private localTimeouts = 0;
  private heardAgents = new AgentNews();
  private localTimer: ReturnType<typeof setInterval>;
  private saveTimer?: ReturnType<typeof setTimeout> | undefined;
  private readonly agentChanges: AgentChanges;
  /** what each file of added PCs holds, once this server has written it */
  private readonly written = new Map<AddedKind, string>();
  /** The PCs that are being added over SSH, by where ssh goes. One that is done stays until who asked has heard of it. */
  private readonly addingSsh = new Map<string, SshAdding>();
  /** The boot ids of those that are being paired with: two names may lead to one PC at the same time. */
  private readonly pairingSsh = new Set<string>();
  private setAside: string[] = [];
  private local: Machine = { id: LOCAL_MACHINE, name: hostname(), kind: "local", enabled: true, state: "connecting", error: null, snapshot: null };
  private localFinishes = new FinishEpochLedger();
  private localDiagnostics = new ConnectionDiagnostics("machine.local");
  /** @internal */ readonly remoteDiagnostics = new ConnectionDiagnostics("machine.remote");
  private hcTimer?: ReturnType<typeof setTimeout>;
  private hcStart?: (machine: Pick<HcMachine, "id" | "name">, signal: AbortSignal) => Promise<MachineBridge>;
  /** Aborts the bridges still starting: stop() would otherwise wait for their start deadline. */
  private readonly stopping = new AbortController();
  /** The updates group (machines-updates.ts): it reads this manager's state and members at the moment it needs each. */
  private readonly updates = new MachineUpdates(this);
  private bootId?: string | undefined;
  private localFinishEpoch?: (() => string) | undefined;
  /** @internal */ readonly now: () => number;
  private sourceToken = 0;
  private sourceStarts = new Map<string, number>();
  /** @internal */ readonly ownUpdatePollMs: number;
  /** @internal */ readonly ownUpdateStartMs: number;
  /** @internal */ readonly ownUpdateCheckMs: number;
  /** @internal */ readonly ownOfferMs: number;
  private moveOfferMs: { idle: number; active: number };
  private serverId?: (() => string | undefined) | undefined;
  private readonly sshCandidateOptions: SshCandidatesOptions;

  constructor(readonly stateDir: string, private push: PushService, private completions: CompletionTracker, private readLocal: () => Promise<SessionSnapshot> = () => this.completions.readSnapshot(sessionSnapshot, labelOmoPanes),
    options: { bootId?: string | undefined; localFinishEpoch?: () => string; now?: () => number; ownUpdate?: { pollMs?: number; startMs?: number; checkMs?: number; offerMs?: number }; moveOfferMs?: { idle: number; active: number }; serverId?: (() => string | undefined) | undefined; sshCandidates?: SshCandidatesOptions | undefined } = {}) {
    this.bootId = options.bootId;
    this.sshCandidateOptions = options.sshCandidates ?? {};
    this.serverId = options.serverId;
    this.localFinishEpoch = options.localFinishEpoch;
    this.ownUpdatePollMs = options.ownUpdate?.pollMs ?? OWN_UPDATE_POLL_MS;
    this.ownUpdateStartMs = options.ownUpdate?.startMs ?? OWN_UPDATE_START_MS;
    this.ownUpdateCheckMs = options.ownUpdate?.checkMs ?? OWN_CHECK_WAIT_MS;
    this.ownOfferMs = options.ownUpdate?.offerMs ?? 5 * 60_000;
    this.moveOfferMs = options.moveOfferMs ?? MOVE_OFFER_MS;
    this.now = options.now ?? (() => performance.now());
    if (this.bootId) this.local.source_boot_id = this.bootId;
    this.agentChanges = new AgentChanges(stateDir);
    // bytes that are not JSON (a crash can leave the file all NULs) are moved aside and the app starts
    // without saved PCs; JSON that is not a list of PCs still refuses to start, so nothing replaces it
    for (const kind of ADDED_KINDS) {
      const path = this.registrations(kind);
      const read = readStateDocument(path);
      if (read.kind === "malformed") {
        const aside = setAsideDamaged(path);
        this.setAside.push(basename(aside));
        console.error(`${path} is not JSON; it was set aside as ${aside}, and the app starts without the PCs added here`);
      }
      if (read.kind !== "json") continue;
      const saved = read.value;
      if (!Array.isArray(saved)) throw new Error(`Invalid ${basename(path)}; registrations were preserved`);
      for (const item of saved as StoredMachine[]) {
        const place = savedPlace(kind, item);
        if (!/^[a-f0-9-]{36}$/.test(item.id) || typeof item.name !== "string" || typeof item.enabled !== "boolean" || !place) throw new Error("Invalid machine registration");
        const runtime = this.runtime({ id: item.id, name: item.name, enabled: item.enabled, state: "disconnected", snapshot: remoteSnapshot(item.snapshot ?? null), error: null, kind, ...place });
        if (item.kind === "ssh" && typeof item.slot === "string") runtime.slot = item.slot;
        this.machines.set(item.id, runtime);
        if (item.enabled) queueMicrotask(() => void this.reconnect(runtime));
      }
    }
    void this.refreshLocal();
    this.localTimer = setInterval(() => {
      if (this.localBusy) return;
      if (this.localRefreshedAt !== undefined && this.now() - this.localRefreshedAt < 2_500) return;
      void this.refreshLocal();
    }, 5000);
    this.localTimer.unref();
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
  /** @internal */ updateOffer(runtime: Runtime): PcUpdateOffer | null { return this.updates.updateOffer(runtime); }
  /** @internal */ watchOwnOffer(runtime: Runtime, generation: number): void { this.updates.watchOwnOffer(runtime, generation); }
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
  /** @internal */ emit(event?: MachineEvent): void {
    if (this.stopped) return;
    if (event?.type === "machine-message" && event.message.type === "pane-status") {
      const changedAt = this.agentChanges.status(event.machine_id, event.message);
      // a remote PC's own Ovis may name a time of its clock: only this server's is told
      const { changed_at: _theirs, ...message } = event.message;
      if (changedAt !== undefined || _theirs !== undefined) event = { ...event, message: changedAt === undefined ? message : { ...message, changed_at: changedAt } };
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
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; if (this.stopped) return; for (const kind of ADDED_KINDS) try { this.persist([kind]); } catch (e) { console.error("PC state could not be saved:", e instanceof Error ? e.message : "write failed"); } }, 1000);
    this.saveTimer.unref();
  }
  /**
   * address-pcs.json and ssh-pcs.json. The registrations cannot be recomputed, so they are written durably (writePrivateState): a
   * crash after a plain rename can leave the file its old length in NULs. Every refresh of a remote
   * PC saves soon, mostly with the same snapshot, so only a document that differs from the one on
   * disk pays for the write and its fsync.
   */
  private persist(kinds: readonly AddedKind[] = ADDED_KINDS): void {
    for (const kind of kinds) {
      const path = this.registrations(kind);
      const pcs: StoredMachine[] = [...this.machines.values()].filter(({ machine }) => machine.kind === kind)
        .map(({ machine: { id, name, enabled, snapshot, address, ssh }, slot }) => ({ id, name, ...(kind === "address" ? { kind, address: address! } : { kind, destination: ssh!.destination, ...(slot === undefined ? {} : { slot }) }), enabled, snapshot }));
      const text = JSON.stringify(pcs);
      if (text === this.written.get(kind) && holdsDocument(path, text)) continue;
      if (pcs.length > 0 || this.written.has(kind) || existsSync(path)) writePrivateState(path, pcs);
      this.written.set(kind, text);
    }
  }
  private registrations(kind: AddedKind): string { return join(this.stateDir, `${kind}-pcs.json`); }
  /** Legacy host-stored relay PCs waiting to migrate to the browser's IndexedDB device store. */
  legacyRelayPcs(): LegacyRelayPc[] { return readLegacyRelayPcs(this.stateDir); }
  legacyRelayPcsSnapshot(): LegacyRelayPcsSnapshot { return readLegacyRelayPcsSnapshot(this.stateDir); }
  deleteLegacyRelayPc(id?: string): { readonly removed: boolean; readonly remaining: number; readonly failed?: true } { return deleteLegacyRelayPc(this.stateDir, id); }
  settings(): MachineSettings { return this.setAside.length > 0 ? { set_aside: [...this.setAside] } : {}; }
  update(id: string, shown?: string): { job_id: string } { return this.updates.update(id, shown); }
  cancelUpdate(id: string): boolean { return this.updates.cancelUpdate(id); }
  private dropUpdate(runtime: Runtime): void {
    runtime.ownJob?.abort.abort();
  }
  /** @internal */ updateRunning(runtime: Runtime): boolean { return !!runtime.ownJob; }
  /** @internal */ updateOwn(runtime: Runtime, shown?: string): string { return this.updates.updateOwn(runtime, shown); }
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
  stateOf(id: string): Machine["state"] | undefined { return this.machines.get(id)?.machine.state; }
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
      if (!runtime.machine.herdr) {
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
          runtime.machine.error = null;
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
    runtime.machine.state = "connected"; runtime.attempts = 0; runtime.failingSince = undefined;
    delete runtime.machine.ssh?.trouble;
    this.openObserver(runtime, generation);
    this.watchOwnOffer(runtime, generation);
    runtime.poll = setInterval(() => void this.refresh(runtime).catch((e) => this.lost(runtime, generation, e)), runtime.hc ? 30_000 : 5000);
    runtime.poll.unref();
    if (runtime.forward) this.watchMove(runtime, generation);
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
  private openObserver(runtime: Runtime, generation: number): void {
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
    }, lost);
    ws.onmessage = socketHandler((event: MessageEvent) => {
      if (generation !== runtime.generation || this.stopped) return;
      let message = remoteFrame(String(event.data));
      if (message === null) return;
      if (message.type === "pane-status" && (runtime.finishes.stale(message.finish_epoch) || predatesFinish(runtime.machine.snapshot, message))) return;
      if (["snapshot", "pane-status", "pane-exited", "pane-moved"].includes(message.type)) runtime.snapshotRevision++;
      if (message.type === "snapshot") {
        const snapshot = message.snapshot;
        const admitted = this.admitRemote(runtime, snapshot);
        message = { ...message, snapshot: this.agentChanges.snapshot(runtime.machine.id, snapshot, admitted) };
        if (admitted) {
          runtime.machine.snapshot = snapshot;
          runtime.failures.seed(snapshot);
          runtime.finishes.hold(snapshot.finish_epoch, snapshot.order_epoch);
          this.tellAlerts(runtime, snapshot, false);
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
        const finish = runtime.machine.snapshot?.panes.find((pane) => pane.pane_id === message.pane_id)?.finish_alert;
        void this.push.onEnded(message.pane_id, runtime.machine.id, finish).catch(() => {});
      }
      // no status comes with a move: what the pane asks, or finished, goes on under its new ID
      if (message.type === "pane-moved") this.push.moved(message.from, message.to, "unknown", runtime.machine.id);
      if (message.type === "terminals-lost") void this.push.onTerminalsLost(runtime.machine.id).catch(() => {});
      this.emit({ type: "machine-message", machine_id: runtime.machine.id, message });
      // a status frame is shown as it comes (above): behind an hc machine's stream of them (its core may be across a
      // slow link) the snapshot is read once they settle
      if (runtime.hc && message.type === "pane-status") this.scheduleRefresh(runtime, generation, 2_000);
      else if (["pane-status", "pane-exited", "session-changed"].includes(message.type)) void this.refresh(runtime).catch(lost);
    }, lost);
    ws.onclose = socketHandler(() => lost(new Error(runtime.forward ? "Connection to this PC was lost" : "This machine's server connection was lost")), lost);
    ws.onerror = socketHandler(() => ws.close(), lost);
  }
  private lost(runtime: Runtime, generation: number, error: unknown): void {
    if (generation !== runtime.generation || !runtime.machine.enabled || this.stopped) return;
    this.remoteDiagnostics.failed(runtime.machine.id, "connection_lost", { operation: "bridge", machine_id: runtime.machine.id });
    const message = error instanceof Error ? error.message : String(error);
    // a session that was up and is lost may come back on the first try again; a try that failed has said something
    if (runtime.machine.state === "connected") runtime.failingSince = undefined;
    else runtime.failingSince ??= this.now();
    this.disconnect(runtime);
    runtime.machine.error = message;
    // the other PC turned this one away for good (revoked it, say): trying again could only fail the same way
    if (error instanceof AddressPcRefused) {
      delete runtime.machine.ssh?.trouble;
      runtime.machine.state = "error";
      this.emit();
      return;
    }
    if (runtime.machine.ssh) {
      if (error instanceof SshPcError) runtime.machine.ssh.trouble = error.trouble;
      else delete runtime.machine.ssh.trouble;
    }
    this.retryLater(runtime, sshSettled(runtime) ? SSH_SETTLED_RETRY_MS : 0);
  }
  private retryLater(runtime: Runtime, atLeastMs = 0): void {
    runtime.machine.state = "reconnecting";
    const delay = Math.max(atLeastMs, Math.min(60_000, 1000 * 2 ** Math.max(0, ++runtime.attempts - QUICK_TRIES)));
    runtime.retryAt = this.now() + delay;
    runtime.retry = setTimeout(() => { runtime.retry = undefined; void this.reconnect(runtime); }, delay); runtime.retry.unref();
    this.emit();
  }
  retryNow(id: string): void {
    const runtime = this.machines.get(id);
    if (!runtime || runtime.retry === undefined || this.stopped || !runtime.machine.enabled || sshSettled(runtime)) return;
    if (runtime.triedAt !== undefined && this.now() - runtime.triedAt < DEMANDED_RETRY_INTERVAL_MS) return;
    clearTimeout(runtime.retry); runtime.retry = undefined;
    void this.reconnect(runtime);
  }
  private async reconnect(runtime: Runtime): Promise<void> {
    // a PC that a build of main before 0.6 reached over keep/tailcat-line: it stays in the list, and nothing leads there
    if (this.stopped || !runtime.machine.enabled || runtime.machine.address?.endsWith(".tunnel.invalid")) return;
    this.disconnect(runtime);
    runtime.triedAt = this.now();
    runtime.machine.state = "reconnecting"; this.emit();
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
    try {
      delete runtime.machine.herdr;
      let origin = runtime.machine.address!, socket: string | undefined;
      const token = loadAddressPcToken(this.tokenPath(runtime.machine));
      if (runtime.machine.ssh) {
        const ask = runtime.asked ? "start" : "look";
        runtime.asked = false;
        this.holdLink(runtime, new SshLink(sshDestination(runtime.machine.ssh.destination)), generation);
        const door = await openSshPc(runtime.link!, ask, runtime.slot);
        ({ origin, socket } = door);
        runtime.boot = door.boot;
        // another Ovis of that account, while the one that knows this PC is away
        if (door.slot !== runtime.slot) {
          if (!await knowsToken(origin, token, socket)) throw new SshPcError("not_running");
          if (generation === runtime.generation) { runtime.slot = door.slot; this.saveSoon(); }
        }
      } else await checkAddressTarget(origin);
      if (generation !== runtime.generation || this.stopped) return;
      runtime.forward = openAddressPcForward(origin, token, (error) => this.lost(runtime, generation, error), socket);
      runtime.endpoint = runtime.forward.endpoint;
      await this.observe(runtime); this.emit();
    } catch (e) { this.lost(runtime, generation, e); }
  }
  /** The connection goes with whatever else this one has (`disconnect`), and that goes with it. */
  private holdLink(runtime: Runtime, link: SshLink, generation: number): void {
    runtime.link = link;
    link.onLost = (error) => this.lost(runtime, generation, error);
  }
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
    runtime.observer?.close(); runtime.observer = undefined;
    for (const close of runtime.terminals) close(); runtime.terminals.clear();
    runtime.endpoint = undefined;
    runtime.forward?.close(); runtime.forward = undefined;
    runtime.link?.close(); runtime.link = undefined;
    if (runtime.hc?.bridge) {
      const drain = runtime.hc.bridge.stop().catch((error) => console.warn("Could not stop the machine bridge:", error));
      void this.trackBridgeWork(runtime.hc.id, drain);
      runtime.hc.bridge = undefined;
    }
    runtime.verification?.abort.abort(); runtime.verification = undefined;
    runtime.acceptedEpoch = undefined; runtime.candidate = undefined; runtime.candidateRun = undefined; delete runtime.machine.source_boot_id;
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
    this.agentChanges.snapshot(runtime.machine.id, snapshot, true);
    runtime.machine.snapshot = snapshot;
    runtime.failures.seed(snapshot);
    if (settled) runtime.finishes.settle(snapshot); else runtime.finishes.hold(snapshot.finish_epoch, server);
    this.saveSoon();
    this.tellAlerts(runtime, snapshot, settled);
  }
  /**
   * A PC's roster for web push. A refresh that did not race the observer (`settled`) can recover what was missed while
   * disconnected: a question asked or answered then, a pane that closed. Any other one may be older than a frame, so
   * what its panes ask waits for the next.
   */
  private tellAlerts(runtime: Runtime, snapshot: SessionSnapshot, settled: boolean): void {
    this.push.seed(forAlerts(snapshot.panes), runtime.machine.id, runtime.machine.name, pcServerId(runtime.machine), {
      reconcileDeferrals: settled, tabs: snapshot.tabs,
      ...(settled ? { unheard: runtime.alertsRead !== runtime.generation, marks: questionMarks(snapshot, snapshot.herdr_lifetime) }
        : { newer: new Set(snapshot.panes.map((pane) => pane.pane_id)) }),
    });
    if (settled) runtime.alertsRead = runtime.generation;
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
    if (runtime.machine.kind === "hc") throw new Error(HC_MACHINE_MANAGED);
    if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") throw new Error("enabled must be boolean");
    if (patch.name !== undefined) { if (typeof patch.name !== "string" || !patch.name.trim() || patch.name.length > 100) throw new Error("Enter a PC name (1–100 characters)"); runtime.machine.name = patch.name.trim(); }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== "boolean") throw new Error("enabled must be boolean");
      runtime.machine.enabled = patch.enabled;
      this.disconnect(runtime);
      delete runtime.machine.ssh?.trouble;
      if (!patch.enabled) this.dropUpdate(runtime);
      // turned on again by a person: what fails from here on is a new run of failures
      if (patch.enabled) { runtime.failingSince = undefined; runtime.asked = true; void this.reconnect(runtime); }
    }
    this.persist(); this.emit();
  }
  remove(id: string): void {
    const runtime = this.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.machine.kind === "hc") throw new Error(HC_MACHINE_MANAGED);
    runtime.machine.enabled = false; this.disconnect(runtime);
    this.dropUpdate(runtime);
    // the key goes first: a registration saved without the PC must not leave its credential behind
    removeAddressPcToken(this.tokenPath(runtime.machine));
    this.machines.delete(id); this.agentChanges.forget(id); this.persist();
    // nobody is to be told of its panes any more, nor by the next run of this server
    this.push.seed([], id, undefined, undefined, { reconcileDeferrals: true });
    this.emit();
  }
  private tokenPath({ id, kind }: Pick<Machine, "id" | "kind">): string { return join(this.stateDir, `${kind}-pcs`, `${id}.json`); }
  /**
   * Add a connection → Address, an https address: pairs with that PC's own Ovis with the six-digit code it shows, as a
   * device that drives it (apps/host/services/machines/address-pc.ts), and adds it once that pairing is saved here.
   * Without a code, that PC adds this one only if it lets it in by its own Tailscale login (pairAddressPc).
   */
  async addAddress(address: unknown, code: unknown, name?: unknown): Promise<Machine> {
    if (this.stopped) throw new Error("Server stopping");
    const origin = addressOrigin(address);
    const typed = typeof code === "string" ? code.trim() : code;
    if (typed !== undefined && typed !== "" && (typeof typed !== "string" || !/^\d{6}$/.test(typed))) throw new AddressPcError("code");
    if (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 100)) throw new Error("Enter a PC name (1–100 characters)");
    const added = (): boolean => [...this.machines.values()].some(({ machine }) => machine.address === origin);
    if (added()) throw new AddressPcError("added");
    await checkAddressTarget(origin);
    // a code this PC shows, typed with this PC's own address, would pair it with itself
    if (this.bootId && await addressBootId(origin) === this.bootId) throw new AddressPcError("self");
    const deviceToken = await pairAddressPc(origin, typed || undefined, pcLabel());
    if (this.stopped || added()) throw new Error(this.stopped ? "Server stopping" : `That PC is already added. It now also lists ${pcLabel()} once more under Phone & devices: revoke that one there.`);
    return await this.added({ kind: "address", name: typeof name === "string" ? name.trim() : new URL(origin).hostname, address: origin }, deviceToken, origin);
  }
  /** Saves a PC that has let this one in, and connects to it. */
  private async added(place: Pick<Machine, "name" | "address" | "ssh"> & { kind: AddedKind }, deviceToken: string, origin: string, over?: { link: SshLink; door: SshPcDoor }): Promise<Machine> {
    const id = randomUUID();
    const runtime = this.runtime({ id, ...place, enabled: true, state: "connecting", error: null, snapshot: null });
    runtime.slot = over?.door.slot; runtime.boot = over?.door.boot;
    const tokenPath = this.tokenPath(runtime.machine);
    const generation = runtime.generation;
    // the PC is added only once its registration is on disk: a save that fails leaves no PC, connection or token behind
    try {
      this.machines.set(id, runtime);
      // its own file alone: one that failed for the other kind would leave this PC saved, and its token taken back
      saveAddressPcToken(tokenPath, deviceToken); this.persist([place.kind]);
    } catch (error) {
      this.machines.delete(id);
      runtime.machine.enabled = false; this.disconnect(runtime);
      removeAddressPcToken(tokenPath);
      throw new Error(`This PC could not be saved (${error instanceof Error ? error.message : String(error)}). That PC already lists it under Phone & devices as ${pcLabel()}: revoke it there.`, { cause: error });
    }
    this.emit();
    // it has let this one in: whatever is in the way now is tried again
    try {
      if (over) this.holdLink(runtime, over.link, generation);
      runtime.forward = openAddressPcForward(origin, deviceToken, (error) => this.lost(runtime, generation, error), over?.door.socket);
      runtime.endpoint = runtime.forward.endpoint;
      await this.observe(runtime); this.emit();
    } catch (e) { this.lost(runtime, generation, e); }
    return runtime.machine;
  }

  /**
   * Add PC, by SSH: signs in to that PC as `ssh` on this one does, finds its Ovis, starts it or, where `installs`,
   * installs it, and pairs with it. That may take minutes: this waits `waitMs` for it, and answers with what was said so
   * far where it goes on. Whoever asks again for the same place hears of the same try, and of its end once.
   */
  async addSsh(value: unknown, installs: boolean, waitMs: number): Promise<{ machine: Machine } | { said: string }> {
    if (this.stopped) throw new Error("Server stopping");
    const to = sshDestination(value);
    let adding = this.addingSsh.get(to.text);
    if (!adding) {
      const link = new SshLink(to), heard = { text: "" };
      adding = { link, said: () => heard.text ? lastSaid(heard.text) : link.said(), done: this.pairOverSsh(to, link, installs, (text) => { heard.text = (heard.text + text).slice(-SSH_HEARD_CHARS); }) };
      this.addingSsh.set(to.text, adding);
      const mine = adding, forget = (): void => { setTimeout(() => { if (this.addingSsh.get(to.text) === mine) this.addingSsh.delete(to.text); }, SSH_TOLD_MS).unref(); };
      adding.done.then(forget, forget);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const machine = await Promise.race([adding.done, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); })]);
      if (machine === null) return { said: adding.said() };
      this.addingSsh.delete(to.text);
      return { machine };
    } catch (error) {
      this.addingSsh.delete(to.text);
      throw error;
    } finally { clearTimeout(timer); }
  }
  private async pairOverSsh(to: SshDestination, link: SshLink, installs: boolean, heard: (text: string) => void): Promise<Machine> {
    const isAdded = (is: (runtime: Runtime) => boolean): boolean => [...this.machines.values()].some(is);
    try {
      if (isAdded(({ machine: { ssh } }) => ssh?.destination === to.text)) throw new SshPcError("added");
      const door = await openSshPc(link, installs ? "install" : "start", undefined, heard);
      if (door.boot === this.bootId) throw new SshPcError("self");
      // by another name, or by its address
      if (this.pairingSsh.has(door.boot) || isAdded(({ boot, machine: { source_boot_id } }) => [boot, source_boot_id].includes(door.boot))) throw new SshPcError("added");
      this.pairingSsh.add(door.boot);
      const token = await pairSshPc(link, door, pcLabel()).finally(() => this.pairingSsh.delete(door.boot));
      if (this.stopped) throw new Error("Server stopping");
      return await this.added({ kind: "ssh", name: to.host, ssh: { destination: to.text } }, token, door.origin, { link, door });
    } catch (error) { link.close(); throw error; }
  }

  listSshCandidates() {
    return sshCandidates(this.sshCandidateOptions);
  }

  async stop(): Promise<void> {
    this.stopped = true; this.agentChanges.flush(); clearTimeout(this.hcTimer); clearInterval(this.localTimer); clearTimeout(this.saveTimer);
    for (const { link } of this.addingSsh.values()) link.close();
    for (const runtime of this.machines.values()) { runtime.ownJob?.abort.abort(); this.disconnect(runtime); }
    this.listeners.clear();
    this.stopping.abort();
    await Promise.allSettled(this.bridgeWork.values());
  }
}
