import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { DeviceRoute, PairedDevice } from "./access.ts";
import type { Machine, MachineState } from "./machines.ts";
import { sshFailure, type SshFailure } from "./ssh-failure.ts";

/** Display identity across PCs. No signing key or PC-specific admission id travels in the map. */
export const pcLinksDeviceKey = (publicKey: string): string => bytesToHex(sha256(utf8ToBytes(publicKey)));

export interface PcLink {
  readonly id: string;
  readonly name: string;
  readonly kind: "ssh" | "address";
  readonly server_id?: string;
  readonly state: MachineState;
  readonly failing_ms?: number;
  readonly error_kind?: SshFailure["reason"];
}
export interface PcLinks {
  readonly v: 1;
  readonly checked_at: string;
  readonly links: readonly PcLink[];
  readonly browsers: readonly { readonly id: string; readonly label: string; readonly connected: boolean; readonly last_seen_at: string | null }[];
  readonly devices: readonly { readonly account_device_key: string; readonly connected: boolean; readonly route?: DeviceRoute }[];
}

function link(machine: Machine): PcLink[] {
  const { kind, id, target, name, server_id, state, failing_ms } = machine;
  if (kind !== "ssh" && kind !== "address") return [];
  const failure = kind === "ssh" && machine.error ? sshFailure(machine.error) : null;
  // Both kinds default their *display name* to their endpoint. A label containing it isn't safe either.
  const host = kind === "ssh" ? target?.destination.split("@").at(-1) : machine.address && URL.parse(machine.address)?.hostname;
  const privateParts = [host, target?.identity_file, target?.port?.toString(), failure?.host];
  // A profile with an unrepresentable target has only its label. Even a bare SSH alias there could be its host.
  const privateName = !host || /\S@\S|\S:\d|:\/\/\S/.test(name) || privateParts.some(part => part && name.toLowerCase().includes(part.toLowerCase()));
  return [{ id, name: privateName ? kind === "ssh" ? "SSH PC" : "Address PC" : name, kind, state,
    ...(server_id === undefined ? {} : { server_id }), ...(failing_ms === undefined ? {} : { failing_ms }),
    ...(failure ? { error_kind: failure.reason } : {}) }];
}

export function pcLinks(machines: readonly Machine[], rows: readonly PairedDevice[]): PcLinks {
  return { v: 1, checked_at: new Date().toISOString(), links: machines.flatMap(link),
    browsers: rows.flatMap(({ through_account, id, label, last_seen_at, current, connection }) =>
      through_account ? [] : [{ id, label, last_seen_at, connected: current || connection !== undefined }]),
    devices: rows.flatMap(row => {
      const key = row.account_device_key ?? row.account_key;
      return row.connection && key ? [{ account_device_key: pcLinksDeviceKey(key), connected: true, route: row.connection.route }] : [];
    }) };
}
