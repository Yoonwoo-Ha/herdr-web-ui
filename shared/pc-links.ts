import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { DeviceRoute, PairedDevice } from "./access.ts";
import type { Machine, MachineAction, MachineState } from "./machines.ts";
import { sshAway, sshFailure, type SshAway, type SshFailure } from "./ssh-failure.ts";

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
  /** an SSH link's failure as this PC reads it (sshAway), so another device words it as this PC's sidebar does */
  readonly away?: SshAway | null;
  /** what the PC waits on a person for (an update, a sign-in), which its own sidebar words instead of a failure */
  readonly action_required?: MachineAction;
}
export interface PcLinks {
  readonly v: 1;
  readonly checked_at: string;
  readonly links: readonly PcLink[];
  /**
   * Its code-paired browsers. One that is also a device of the account names it by `account_device_key`, and the one the
   * reader itself is (the answer is read over its own session) says `current`: the map draws such a browser as that
   * device, never twice. `route`: how this PC reaches it now.
   */
  readonly browsers: readonly { readonly id: string; readonly label: string; readonly connected: boolean; readonly last_seen_at: string | null;
    readonly account_device_key?: string; readonly current?: true; readonly route?: DeviceRoute }[];
  /**
   * The account's devices this PC has a row of: whether it has each connected now, and the day it last saw it used, the
   * later of its own and the account's (server/devices.ts joinedAsPaired), so every device words one date alike.
   */
  readonly devices: readonly { readonly account_device_key: string; readonly connected: boolean; readonly route?: DeviceRoute; readonly last_used_day?: string }[];
}

function link(machine: Machine): PcLink[] {
  const { kind, id, target, name, server_id, state, failing_ms, action_required } = machine;
  if (kind !== "ssh" && kind !== "address") return [];
  const failure = kind === "ssh" && machine.error ? sshFailure(machine.error) : null;
  // Both kinds default their *display name* to their endpoint. A label containing it isn't safe either.
  const host = kind === "ssh" ? target?.destination.split("@").at(-1) : machine.address && URL.parse(machine.address)?.hostname;
  const privateParts = [host, target?.identity_file, target?.port?.toString(), failure?.host];
  // A profile with an unrepresentable target has only its label. Even a bare SSH alias there could be its host.
  const privateName = !host || /\S@\S|\S:\d|:\/\/\S/.test(name) || privateParts.some(part => part && name.toLowerCase().includes(part.toLowerCase()));
  return [{ id, name: privateName ? kind === "ssh" ? "SSH PC" : "Address PC" : name, kind, state,
    ...(server_id === undefined ? {} : { server_id }), ...(failing_ms === undefined ? {} : { failing_ms }),
    ...(failure ? { error_kind: failure.reason } : {}), ...(kind === "ssh" ? { away: sshAway(machine) } : {}),
    ...(action_required ? { action_required } : {}) }];
}

export function pcLinks(machines: readonly Machine[], rows: readonly PairedDevice[]): PcLinks {
  return { v: 1, checked_at: new Date().toISOString(), links: machines.flatMap(link),
    browsers: rows.flatMap(row => {
      const { through_account, id, label, last_seen_at, current, connection } = row;
      const key = row.account_device_key ?? row.account_key;
      return through_account ? [] : [{ id, label, last_seen_at, connected: current || connection !== undefined,
        ...(key === undefined ? {} : { account_device_key: pcLinksDeviceKey(key) }), ...(current ? { current: true as const } : {}),
        ...(connection ? { route: connection.route } : {}) }];
    }),
    devices: rows.flatMap(row => {
      const key = row.account_device_key ?? row.account_key;
      const day = row.last_seen_at?.slice(0, 10);
      return key ? [{ account_device_key: pcLinksDeviceKey(key), connected: row.connection !== undefined, ...(row.connection ? { route: row.connection.route } : {}),
        ...(day !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(day) ? { last_used_day: day } : {}) }] : [];
    }) };
}
