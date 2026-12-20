import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { RelayDevice, ShellDeviceStore } from "./device.ts";

export class MemoryDeviceStore implements ShellDeviceStore {
  readonly devices = new Map<string, RelayDevice>();
  async get(id: string): Promise<RelayDevice | undefined> { return this.devices.get(id); }
  async update(id: string, change: (device: RelayDevice | undefined) => RelayDevice): Promise<RelayDevice> {
    const next = change(this.devices.get(id));
    this.devices.set(id, next);
    return next;
  }
  async list(): Promise<RelayDevice[]> { return [...this.devices.values()]; }
  async remove(id: string): Promise<void> { this.devices.delete(id); }
  async removeRow(id: string, deviceId: string | null, publicSpki?: string | null): Promise<boolean> {
    const row = this.devices.get(id);
    if (row?.device_id !== deviceId) return false;
    if (publicSpki != null && row.public_spki !== publicSpki) return false;
    this.devices.delete(id);
    return true;
  }
}

export function testOffer(): RelayOffer {
  return { v: 1, server_id: "12".repeat(16), server_public_key: exportPublicKey(generateKeyPair().publicKey), relay: "wss://relay.example" };
}
