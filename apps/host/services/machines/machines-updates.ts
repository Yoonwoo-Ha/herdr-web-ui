import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import type { MachineSettings, PcUpdateAll, PcUpdateOffer, SetupJob } from "../../../../packages/protocol/machines.ts";
import { sameSshSession } from "./herdr-profiles.ts";
import { CHANGED_OFFER, MachineActionRequired } from "./machine-setup.ts";
import { ADDRESS_PC_UPDATES, DEFAULT_SESSION_ONLY, HC_MACHINE_MANAGED, INSTALL_FROM_CARD, type JobState, NOT_BRIDGE_APPROVED, NOT_CONNECT_APPROVED, OWN_UPDATES_AT_ONCE, pastThisApp, PcUpdateRefused, type Runtime, TERMINAL } from "./machines-parts.ts";
import type { MachineManager } from "./machines.ts";
import { appRelease, INSTALLER } from "./pc-install.ts";
import { followOwnUpdate, offerFromStatus, OwnUpdateCancelled, readOwnStatus } from "./pc-update.ts";

/**
 * The MachineManager this group belongs to, as far as the group uses it. Each member is read or called on the manager
 * when the group's code reaches it, so a spy on the manager sees every call. Of the manager's collections only the
 * writes the group makes are open to it.
 */
export type UpdateManager = Readonly<Pick<MachineManager,
  | "stopped" | "stateDir" | "settingsPath" | "preferences" | "installer" | "ownOfferMs" | "ownUpdatePollMs" | "ownUpdateStartMs" | "ownUpdateCheckMs"
  | "updateQueued" | "autoQueued" | "ownViaSetup" | "ownWaiting"
  | "mayConnect" | "mayManageBridge" | "updateRunning" | "mayStartOwn" | "ownRunning" | "queueOwn" | "nextOwn"
  | "setup" | "install" | "cancelJob" | "updateOffer" | "updateOwn" | "updateBridge" | "settings" | "emit">> & {
  readonly machines: ReadonlyMap<string, Runtime>;
  readonly jobs: ReadonlyMap<string, JobState>;
  autoChain: MachineManager["autoChain"];
};

/**
 * The updates group of MachineManager: what each PC is offered (its own Ovis's update, a reinstall over SSH, a bridge
 * update) and who may take it, the Update tap and Update all, the queue of own updates and of bridge updates, automatic
 * bridge updates, their setting, and cancel. It holds no state of its own: the manager's public names delegate here.
 */
export class MachineUpdates {
  constructor(private readonly manager: UpdateManager) {}

  updateOffer(runtime: Runtime): PcUpdateOffer | null {
    const machine = runtime.machine;
    // a disabled PC is not this app's to touch: updating it would connect it again (setup enables what it connects)
    if (machine.kind === "hc" || !machine.enabled) return null;
    if (machine.state === "connected") {
      if (!runtime.ownOffer) return null;
      const offer = { ...runtime.ownOffer, revision: runtime.offerRevision ?? null };
      // an SSH PC on a release newer than this app is refused by it (a newer bridge): updating it would cut it off from here
      const past = machine.kind === "ssh" ? pastThisApp(offer) : null;
      return past ? { ...offer, updatable: false, reason: past } : offer;
    }
    const own = machine.remote_ovis;
    const fix = runtime.installFix;
    if (machine.kind === "ssh" && own && !own.updatable && fix && machine.target && sameSshSession(fix.target, machine.target)) {
      const release = appRelease();
      // it ends with this app's setup there, which needs the same approvals as an update
      // a restart then updates it to the release its own Ovis offers: never one newer than this app
      const unapproved = (machine.target.session ? DEFAULT_SESSION_ONLY : null) ?? (fix.mode === "restart" ? pastThisApp({ updatable: true, latest_version: own.latest_version }) : null) ?? (!this.manager.mayConnect(runtime) ? NOT_CONNECT_APPROVED : !this.manager.mayManageBridge(runtime) ? NOT_BRIDGE_APPROVED : null);
      return { how: "install", current_version: own.version, latest_version: fix.mode === "replace" ? release.slice(1) : own.latest_version, updatable: !unapproved, reason: unapproved,
        ...(fix.mode === "restart" ? { revision: runtime.remoteRevision ?? null } : {}),
        steps: fix.mode === "replace"
          ? [`Stop the Ovis server started by hand on that PC (process ${fix.pid}); its settings and data stay.`, `Install Ovis ${release} there with its official installer (install.sh at ${release}, as ${INSTALLER} gives it), as a herdr plugin that updates itself; an Ovis already installed there is started and updated instead.`, "As when it is run by hand, the installer adds what is missing for this account only (herdr, Bun 1.5 or newer, which may add itself to the shell's startup file), and serves Ovis to the tailnet when Tailscale runs there. Where herdr is not running, it starts it and has a user service start it again (ovis-herdr on Linux, only where this account's lingering is on or it can turn it on without a password; a LaunchAgent on a Mac).", "Start it and connect to it. herdr and its sessions keep running."]
          : [`Restart that PC's Ovis (process ${fix.pid}) through its own launcher (its herdr plugin or user service), so it runs the supervisor that installs updates.`, `Then have it install its update${own.latest_version ? ` v${own.latest_version}` : ""}. herdr and its sessions keep running.`] };
    }
    if (machine.kind === "ssh" && own) {
      // its own update runs through this app's setup there, which needs the same approvals as a bridge update
      const unapproved = !own.updatable ? null : pastThisApp(own) ?? (!this.manager.mayConnect(runtime) ? NOT_CONNECT_APPROVED : !this.manager.mayManageBridge(runtime) ? NOT_BRIDGE_APPROVED : null);
      return { how: "own", current_version: own.version, latest_version: own.latest_version, updatable: own.updatable && !unapproved, reason: unapproved ?? own.reason, revision: runtime.remoteRevision ?? null };
    }
    if (machine.kind === "ssh" && machine.action_required === "update_bridge") {
      if (!this.manager.mayConnect(runtime)) return { how: "bridge", current_version: null, latest_version: null, updatable: false, reason: NOT_CONNECT_APPROVED };
      const approved = this.manager.mayManageBridge(runtime);
      return { how: "bridge", current_version: null, latest_version: null, updatable: approved, reason: approved ? null : NOT_BRIDGE_APPROVED };
    }
    return null;
  }
  watchOwnOffer(runtime: Runtime, generation: number): void {
    const target = runtime.machine.target;
    const own = runtime.machine.kind === "address" || runtime.machine.kind === "ssh" && !!target && !!runtime.ownOvisAt && sameSshSession(runtime.ownOvisAt, target);
    if (!own) return;
    const read = async () => {
      const endpoint = runtime.endpoint;
      if (runtime.offerReading === generation || !endpoint || generation !== runtime.generation || this.manager.stopped) return;
      runtime.offerReading = generation;
      let offer: PcUpdateOffer | null = null;
      let revision: string | undefined;
      // a server too old to answer the bridge token here offers nothing
      try {
        const status = await readOwnStatus(endpoint);
        offer = offerFromStatus(status);
        if (offer && typeof status?.latest_revision === "string") revision = status.latest_revision;
      } catch { }
      finally { if (runtime.offerReading === generation) runtime.offerReading = undefined; }
      if (generation !== runtime.generation || this.manager.stopped) return;
      runtime.offerRevision = revision;
      if (JSON.stringify(offer) !== JSON.stringify(runtime.ownOffer ?? null)) { runtime.ownOffer = offer; this.manager.emit(); }
    };
    void read();
    runtime.offerTimer = setInterval(() => void read(), this.manager.ownOfferMs);
    runtime.offerTimer.unref();
  }
  updateSettings(patch: Record<string, unknown>): MachineSettings {
    if (patch["auto_update_bridges"] !== undefined) {
      if (typeof patch["auto_update_bridges"] !== "boolean") throw new Error("auto_update_bridges must be boolean");
      this.manager.preferences.auto_update_bridges = patch["auto_update_bridges"];
    }
    mkdirSync(this.manager.stateDir, { recursive: true, mode: 0o700 });
    const tmp = this.manager.settingsPath + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.manager.preferences), { mode: 0o600 });
    renameSync(tmp, this.manager.settingsPath);
    return this.manager.settings();
  }
  /**
   * Update a PC's bridge now, without a dialog: the tap (or the app update) is the approval,
   * and SSH uses the PC's saved key only. A PC that needs a password fails with the reason,
   * and its dialog stays the way in.
   */
  updateBridge(id: string, scheduled = false, expectedRevision?: string): SetupJob {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.machine.kind === "address") throw new Error(ADDRESS_PC_UPDATES);
    if (runtime.machine.kind === "hc") throw new Error(HC_MACHINE_MANAGED);
    // its own Ovis updating itself: a bridge update would disconnect it and take over its progress
    if (runtime.ownJob) throw new PcUpdateRefused("This PC is already updating.");
    if (!this.manager.mayConnect(runtime)) throw new MachineActionRequired("Connect this machine first", "connect");
    // A saved herdr machine connected without bridge approval reviews the update in its dialog;
    // an unattended update would also record that approval for later automatic updates.
    if (!this.manager.mayManageBridge(runtime)) throw new MachineActionRequired("Review the bridge update for this machine", "update_bridge");
    if (!scheduled) runtime.updateCancelled = false;
    const past = pastThisApp(runtime.machine.remote_ovis);
    if (past) throw new PcUpdateRefused(past);
    const revision = expectedRevision ?? runtime.remoteRevision;
    return this.manager.setup({ ...runtime.machine.target!, machine_id: id, update_remote: true }, { auto: true, ...(revision ? { expectedRevision: revision } : {}) });
  }
  update(id: string, shown?: string): { job_id: string } {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (this.manager.updateRunning(runtime)) throw new PcUpdateRefused("This PC is already updating.");
    const offer = this.manager.updateOffer(runtime);
    if (!offer) throw new PcUpdateRefused(runtime.machine.state === "connected" ? "This PC's Ovis is up to date." : "This PC is not connected; its update is offered once it is.");
    if (!offer.updatable) throw new PcUpdateRefused(offer.reason ?? "This PC cannot take its update from here.");
    // the release the person saw: one the PC offers instead since is shown first, never installed unseen
    if (shown !== undefined && typeof offer.revision === "string" && shown !== offer.revision) throw new PcUpdateRefused("That PC offers another release now than the one shown. Look at it again, then update.");
    if (offer.how === "install") return { job_id: this.manager.install({ machine_id: id }, shown ?? offer.revision ?? undefined).id };
    if (runtime.machine.state === "connected") return { job_id: this.manager.updateOwn(runtime, shown ?? offer.revision ?? undefined) };
    return { job_id: this.manager.updateBridge(id, false, shown ?? offer.revision ?? undefined).id };
  }
  updateAll(): PcUpdateAll {
    const result: PcUpdateAll = { started: [], queued: [], skipped: [] };
    for (const runtime of this.manager.machines.values()) {
      const id = runtime.machine.id;
      const offer = this.manager.updateOffer(runtime);
      if (!offer) continue;
      if (this.manager.updateRunning(runtime)) { result.skipped.push({ machine_id: id, reason: "This PC is already updating." }); continue; }
      if (!offer.updatable) { result.skipped.push({ machine_id: id, reason: offer.reason ?? "This PC cannot take its update from here." }); continue; }
      // an install over SSH changes more on that PC than an update (its steps say what): its card starts it, once read
      if (offer.how === "install") { result.skipped.push({ machine_id: id, reason: INSTALL_FROM_CARD }); continue; }
      const own = runtime.machine.state === "connected" || offer.how === "own";
      const shown = offer.revision ?? undefined;
      try {
        if (own && this.manager.mayStartOwn(runtime)) { result.started.push({ machine_id: id, job_id: this.startOwn(runtime, shown) }); continue; }
        if (own) this.manager.queueOwn(runtime, shown); else this.queueUpdate(runtime);
        result.queued.push(id);
      } catch (error) { result.skipped.push({ machine_id: id, reason: error instanceof Error ? error.message : String(error) }); }
    }
    this.manager.emit();
    return result;
  }
  cancelUpdate(id: string): boolean {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.ownJob) { runtime.ownJob.asked = true; runtime.ownJob.abort.abort(); return true; }
    const install = this.manager.installer.runningFor(id);
    if (install) { this.manager.installer.cancel(install.id); return true; }
    if (this.manager.updateQueued.delete(id)) { runtime.machine.updating = null; this.manager.emit(); return true; }
    const job = [...this.manager.jobs.values()].find((j) => j.runtime === runtime && j.update && !TERMINAL.has(j.public.phase));
    if (job) { this.manager.cancelJob(job.public.id, false, true); return true; }
    if (this.manager.autoQueued.has(id)) { runtime.updateCancelled = true; return true; }
    return false;
  }
  private startOwn(runtime: Runtime, shown?: string): string {
    if (runtime.machine.state === "connected") return this.manager.updateOwn(runtime, shown);
    const id = runtime.machine.id;
    this.manager.ownViaSetup.add(id);
    const release = () => { this.manager.ownViaSetup.delete(id); this.manager.nextOwn(); };
    try {
      const job = this.manager.updateBridge(id, false, shown);
      void (this.manager.jobs.get(job.id)?.finished ?? Promise.resolve()).finally(release);
      return job.id;
    } catch (error) { release(); throw error; }
  }
  nextOwn(): void {
    for (let i = 0; !this.manager.stopped && this.manager.ownRunning() < OWN_UPDATES_AT_ONCE && i < this.manager.ownWaiting.length;) {
      const { id, shown, token } = this.manager.ownWaiting[i]!;
      const runtime = this.manager.machines.get(id);
      if (runtime && this.manager.updateQueued.get(id) === token && !this.manager.mayStartOwn(runtime)) { i++; continue; }
      this.manager.ownWaiting.splice(i, 1);
      if (this.manager.updateQueued.get(id) !== token || !runtime) continue;
      this.manager.updateQueued.delete(id);
      runtime.machine.updating = null;
      const offer = this.manager.updateOffer(runtime);
      if (!offer?.updatable || this.manager.updateRunning(runtime) || offer.how === "install" || !(runtime.machine.state === "connected" || offer.how === "own")) continue;
      // the release it was queued for: another one on offer by its turn is told, never installed unseen
      if (shown !== undefined && typeof offer.revision === "string" && offer.revision !== shown) { runtime.machine.update_error = CHANGED_OFFER; continue; }
      try { this.startOwn(runtime, shown); } catch (error) { runtime.machine.update_error = error instanceof Error ? error.message : String(error); }
    }
    this.manager.emit();
  }
  private queueUpdate(runtime: Runtime): void {
    const id = runtime.machine.id;
    const shown = this.manager.updateOffer(runtime)?.revision ?? undefined;
    const token = Symbol(id);
    this.manager.updateQueued.set(id, token);
    runtime.machine.updating = { job_id: "", step: "Waiting for the PCs before it to finish updating…", progress: null, queued: true };
    this.manager.autoChain = this.manager.autoChain.then(async () => {
      if (this.manager.updateQueued.get(id) !== token || this.manager.stopped || this.manager.machines.get(id) !== runtime) return;
      this.manager.updateQueued.delete(id);
      runtime.machine.updating = null;
      const offer = this.manager.updateOffer(runtime);
      if (!offer?.updatable || runtime.machine.state === "connected" || this.manager.updateRunning(runtime)) { this.manager.emit(); return; }
      if (shown !== undefined && typeof offer.revision === "string" && offer.revision !== shown) { runtime.machine.update_error = CHANGED_OFFER; this.manager.emit(); return; }
      try { const job = this.manager.updateBridge(id, false, shown); await this.manager.jobs.get(job.id)?.finished; }
      catch (error) { runtime.machine.update_error = error instanceof Error ? error.message : String(error); this.manager.emit(); }
    });
  }
  updateOwn(runtime: Runtime, shown?: string): string {
    const id = randomUUID();
    const abort = new AbortController();
    runtime.ownJob = { id, abort };
    runtime.machine.update_error = null;
    // only this PC, at the address it had when asked: a PC removed, replaced or moved meanwhile is not asked
    const target = runtime.machine.target;
    const same = () => this.manager.machines.get(runtime.machine.id) === runtime && (!target || !!runtime.machine.target && sameSshSession(target, runtime.machine.target));
    const revision = shown ?? runtime.offerRevision;
    const show = (step: string) => {
      if (runtime.ownJob?.id !== id) return;
      runtime.machine.updating = { job_id: id, step, progress: null, ovis: true };
      this.manager.emit();
    };
    show("Asking this PC's own Ovis to update itself…");
    const finished = followOwnUpdate({
      cancelled: () => !this.manager.stopped && runtime.ownJob?.asked === true,
      endpoint: () => same() && runtime.machine.enabled && runtime.machine.state === "connected" ? runtime.endpoint : undefined,
      revision,
      refused: () => !same() ? "This PC was removed or moved to another address, so its update is no longer followed." : runtime.machine.state === "error" ? runtime.machine.error ?? "This PC stopped reconnecting." : null,
      signal: abort.signal, onStep: show,
      pollMs: this.manager.ownUpdatePollMs, startMs: this.manager.ownUpdateStartMs, checkMs: this.manager.ownUpdateCheckMs,
    }).then(() => {
      if (runtime.offerRevision === revision) { runtime.ownOffer = null; runtime.offerRevision = undefined; }
    }, (error: unknown) => {
      if (!this.manager.stopped && (!abort.signal.aborted || (error instanceof OwnUpdateCancelled && error.there !== "none"))) runtime.machine.update_error = error instanceof Error ? error.message : String(error);
    }).finally(() => {
      if (runtime.ownJob?.id !== id) return;
      runtime.ownJob = undefined;
      runtime.machine.updating = null;
      this.manager.emit();
      this.manager.nextOwn();
    });
    runtime.ownJob.finished = finished;
    return id;
  }
  queueAutoUpdate(id: string): void {
    if (this.manager.autoQueued.has(id)) return;
    this.manager.autoQueued.add(id);
    this.manager.autoChain = this.manager.autoChain.then(async () => {
      const runtime = this.manager.machines.get(id);
      if (this.manager.stopped || !runtime?.machine.enabled || runtime.machine.action_required !== "update_bridge" || runtime.updateCancelled || !this.manager.mayManageBridge(runtime) || !this.manager.preferences.auto_update_bridges) return;
      if ([...this.manager.jobs.values()].some((j) => j.public.machine_id === id && !["connected", "failed", "cancelled"].includes(j.public.phase))) return;
      const job = this.manager.updateBridge(id, true);
      await this.manager.jobs.get(job.id)?.finished;
    }).catch((e) => { console.error("Automatic bridge update failed:", e instanceof Error ? e.message : String(e)); })
      .finally(() => { this.manager.autoQueued.delete(id); });
  }
}
