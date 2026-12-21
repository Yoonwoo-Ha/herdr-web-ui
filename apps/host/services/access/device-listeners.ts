/**
 * Who a DeviceStore tells (devices.ts): the gate closing to strangers (closeGate, onGateClosed, endWithGate), a durable
 * enrollment (onPaired, announce), an account row that may be listed no more (onListedChange), and the end of a row's
 * authority (onRevoke). The revocation listeners stay in the store's state, which the revoke group reads too; the others
 * live here alone.
 */
import { randomBytes } from "node:crypto";
import type { DevicePairedEvent } from "../../../../packages/protocol/protocol.ts";
import type { StoredDevice } from "./device-registry.ts";
import { describe } from "./device-removals.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceStoreState } from "./device-store-parts.ts";

/**
 * The listener group of DeviceStore: it holds who hears of the gate closing, of each enrollment and of a listed change,
 * closes the gate, and registers the end of a row's authority on the store's own state object.
 */
export class DeviceListeners {
  private readonly gateListeners = new Set<() => void>();
  private readonly pairings = new Set<(event: DevicePairedEvent, origin: readonly string[]) => void>();
  private readonly listedChanges = new Set<() => void>();

  constructor(private readonly state: Pick<DeviceStoreState, "devices" | "gateClosedAt" | "pending" | "revocations" | "unconfirmedFirstPairs">, private readonly core: DeviceStoreCore) {}

  /**
   * Hears of the gate closing to strangers (`gated` turning true): the first device's cookie came back, or the
   * relay was turned on. Told once, right after the call that closed it (save). Whoever the open LAN let in has
   * no access from then on, and neither a later device nor a revoke opens the gate again. Never told of a gate
   * that is closed already: endWithGate.
   */
  onGateClosed(listener: () => void): () => void {
    this.gateListeners.add(listener);
    return () => { this.gateListeners.delete(listener); };
  }

  /** The end of what the open LAN alone let in: `close` when the gate closes, at once when it is closed already. */
  endWithGate(close: () => void): () => void {
    if (this.core.rawGated) { close(); return () => {}; }
    return this.onGateClosed(close);
  }

  /** Relay opt-in closes open LAN access before any outbound connection is made. */
  /** Closes the registry's own gate; closing a closed gate does nothing. */
  closeGate(): void {
    // a registry that could not be read is closed already (rawGated): nothing to write, and nothing to throw
    if (this.core.rawGated) return;
    this.core.assertWritable();
    const gate = new Date().toISOString();
    this.core.save(this.state.devices, gate);
    this.state.gateClosedAt = gate;
    // the code's end is told to the pairing-end listeners in this turn, before this returns; only the gate's are told later
    this.core.pairing.voidPending();
    this.state.unconfirmedFirstPairs = [];
  }

  /**
   * Ends stale authority on revocation or role changes, never a label-only update. Called immediately for an already-revoked identity.
   * `waiting`: the row that went had paired with a code made for a PC in no account and not linked (dropProvisional).
   */
  onRevoke(id: string, close: (waiting?: true) => void): () => void {
    // a row that waits to link has sessions too: they end when it goes, as a device's do when it is revoked
    if (!this.state.devices.some((device) => device.id === id) && this.state.pending?.waiting?.rows.has(id) !== true && (this.core.joinedRows?.row(id) ?? null) === null) { close(); return () => {}; }
    const listeners = this.state.revocations.get(id) ?? new Set<(waiting?: true) => void>();
    listeners.add(close);
    this.state.revocations.set(id, listeners);
    return () => {
      listeners.delete(close);
      if (listeners.size === 0) this.state.revocations.delete(id);
    };
  }

  /**
   * Hears of every durable enrollment: a gated pairing, or a first-pair cookie confirmed. Never an
   * unconfirmed credential, a last-seen write or a failed one.
   */
  onPaired(listener: (event: DevicePairedEvent, origin: readonly string[]) => void): () => void {
    this.pairings.add(listener);
    return () => { this.pairings.delete(listener); };
  }

  /** Hears that an account row may have stopped being listed: after a write of either file, a refusal, a safety change. */
  onListedChange(listener: () => void): () => void {
    this.listedChanges.add(listener);
    return () => { this.listedChanges.delete(listener); };
  }

  listedChanged(): void {
    for (const listener of [...this.listedChanges]) {
      try { listener(); } catch (error) { console.warn(`[devices] a listed-row listener failed: ${describe(error)}`); }
    }
  }

  /**
   * After the registry write that made `device` durable, and only then. `enrolledAt` is that write's
   * moment, not the credential's issue: a first-pair cookie confirmed later is enrolled when it returns.
   */
  announce(device: StoredDevice, enrolledAt: number, origin: readonly string[]): void {
    const approver = device.added_by === undefined ? undefined : this.state.devices.find((d) => d.id === device.added_by);
    const event: DevicePairedEvent = {
      type: "device-paired", event_id: randomBytes(8).toString("hex"), device_id: device.id, label: device.label, enrolled_at: new Date(enrolledAt).toISOString(),
      ...(approver ? { approved_by: { device_id: approver.id, label: approver.label } } : {}),
    };
    // a listener that throws fails the pairing
    for (const listener of this.pairings) listener(event, origin);
  }

  /**
   * The write that closes the gate (DeviceStore.save): onGateClosed, told in a later turn, once the caller has set the
   * store's own fields. Each on its own: one that throws ends neither the others nor the pairing that closed the gate.
   */
  tellGateClosed(): void {
    queueMicrotask(() => {
      for (const listener of [...this.gateListeners]) {
        try { listener(); } catch (error) { console.warn(`[devices] ending what the open LAN let in failed: ${error instanceof Error ? error.message : String(error)}`); }
      }
    });
  }
}
