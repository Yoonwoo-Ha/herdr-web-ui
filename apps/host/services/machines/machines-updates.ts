import { randomUUID } from "node:crypto";
import type { PcUpdateOffer } from "../../../../packages/protocol/machines.ts";
import { isAdded, PcUpdateRefused, type Runtime } from "./machines-parts.ts";
import type { MachineManager } from "./machines.ts";
import { followOwnUpdate, offerFromStatus, OwnUpdateCancelled, readOwnStatus } from "./pc-update.ts";

/**
 * The MachineManager this group belongs to, as far as the group uses it. Each member is read or called on the manager
 * when the group's code reaches it, so a spy on the manager sees every call. Of the manager's collections only the
 * writes the group makes are open to it.
 */
export type UpdateManager = Readonly<Pick<MachineManager,
  | "stopped" | "ownOfferMs" | "ownUpdatePollMs" | "ownUpdateStartMs" | "ownUpdateCheckMs"
  | "updateRunning" | "updateOffer" | "updateOwn" | "emit">> & {
  readonly machines: ReadonlyMap<string, Runtime>;
};

/**
 * The updates group of MachineManager: the update of its own Ovis each PC is offered and who may take it, the Update tap,
 * and cancel. It holds no state of its own: the manager's public names
 * delegate here.
 */
export class MachineUpdates {
  constructor(private readonly manager: UpdateManager) {}

  updateOffer(runtime: Runtime): PcUpdateOffer | null {
    const machine = runtime.machine;
    // a disabled PC is not this app's to touch
    if (machine.kind === "hc" || !machine.enabled || machine.state !== "connected" || !runtime.ownOffer) return null;
    return { ...runtime.ownOffer, revision: runtime.offerRevision ?? null };
  }
  watchOwnOffer(runtime: Runtime, generation: number): void {
    if (!isAdded(runtime.machine.kind)) return;
    const read = async () => {
      const endpoint = runtime.endpoint;
      if (runtime.offerReading === generation || !endpoint || generation !== runtime.generation || this.manager.stopped) return;
      runtime.offerReading = generation;
      let offer: PcUpdateOffer | null = null;
      let revision: string | undefined;
      // a server too old to tell its status offers nothing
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
  update(id: string, shown?: string): { job_id: string } {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (this.manager.updateRunning(runtime)) throw new PcUpdateRefused("This PC is already updating.");
    const offer = this.manager.updateOffer(runtime);
    if (!offer) throw new PcUpdateRefused(runtime.machine.state === "connected" ? "This PC's Ovis is up to date." : "This PC is not connected; its update is offered once it is.");
    if (!offer.updatable) throw new PcUpdateRefused(offer.reason ?? "This PC cannot take its update from here.");
    // the release the person saw: one the PC offers instead since is shown first, never installed unseen
    if (shown !== undefined && typeof offer.revision === "string" && shown !== offer.revision) throw new PcUpdateRefused("That PC offers another release now than the one shown. Look at it again, then update.");
    return { job_id: this.manager.updateOwn(runtime, shown ?? offer.revision ?? undefined) };
  }
  cancelUpdate(id: string): boolean {
    const runtime = this.manager.machines.get(id);
    if (!runtime) throw new Error("PC not found");
    if (runtime.ownJob) { runtime.ownJob.asked = true; runtime.ownJob.abort.abort(); return true; }
    return false;
  }
  updateOwn(runtime: Runtime, shown?: string): string {
    const id = randomUUID();
    const abort = new AbortController();
    runtime.ownJob = { id, abort };
    runtime.machine.update_error = null;
    // a PC removed or replaced meanwhile is not asked
    const same = () => this.manager.machines.get(runtime.machine.id) === runtime;
    const revision = shown ?? runtime.offerRevision;
    const show = (step: string) => {
      if (runtime.ownJob?.id !== id) return;
      runtime.machine.updating = { job_id: id, step, ovis: true };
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
    });
    runtime.ownJob.finished = finished;
    return id;
  }
}
