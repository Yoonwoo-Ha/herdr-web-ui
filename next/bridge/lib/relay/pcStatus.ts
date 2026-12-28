import type { DeviceRoute } from "../../../../packages/protocol/access.ts";
import { probePc } from "../../../../packages/mux/relay-channel.ts";
import type { PcProbe, RelaySocket } from "../../../../packages/mux/relay-channel.ts";
import type { RelayDevice } from "../../../../packages/mux/relay-device.ts";
import type { RelayOffer } from "../../../../packages/mux/relay-offer.ts";
import { isTailnetCarrier } from "../../../../packages/mux/relay-mux.ts";
import { relayFallbacks } from "../../../../packages/protocol/relay-regions.ts";
import { keyIdOf } from "./shellState.ts";

export type PcStatus =
  /** `previous`: what the last finished check found, which the row keeps showing while this one runs */
  | { readonly kind: "checking"; readonly previous?: PcFinding }
  /** the PC finished the encrypted handshake on `route`; the check stops before signing in, so this device's own admission is not known */
  | { readonly kind: "answered"; readonly route: DeviceRoute; readonly relay?: string; readonly rttMs: number }
  /**
   * `pc`: the relay had nobody for it; `refused`: the relay turned this device away; `relay`: no relay was reached, or one
   * failed saying nothing. `at`: when the check ended (epoch ms), which the row says; absent where no check ran.
   */
  | { readonly kind: "offline"; readonly reason: "pc" | "refused" | "relay"; readonly at?: number; /** Some relays answered without the PC while another route was unreachable. */ readonly relayAnswered?: true; /** A relay said that the PC is connected, and it did not answer in time: nobody knows whether it is on. */ readonly pcOnline?: true };

/** What a check needs of a PC: a saved pairing, or an account PC's directory row (its verified key and relay). */
export type ProbeTarget = Pick<RelayDevice, "server_id" | "server_public_key" | "relay" | "direct" | "name">;

/** Primary relay plus Ovis-owned fallback relays (global <-> regional); self-hosted stays single-relay. */
export function probeRelays(relay: string): readonly string[] {
  return [relay, ...relayFallbacks(relay)];
}

/** Where a check of `device` goes (its key and every carrier): a check of another route says nothing of this one. */
export function targetRouteKey(device: ProbeTarget): string {
  const candidates = probeRelays(device.relay);
  const direct = device.direct?.join(",") ?? "";
  return `${device.server_id}\0${device.server_public_key}\0${candidates.join(",")}\0${direct}`;
}

/** A finished check's result. */
export type PcFinding = Exclude<PcStatus, { kind: "checking" }>;

/** Every direct carrier together gets this long, as a connection gives them (transport.ts DIRECT_BUDGET_MS). */
export const DIRECT_PROBE_MS = 1_500;
export const RELAY_PROBE_MS = 8_000;
/**
 * How long the last relay is still given once it says no PC is connected (`pc_online: false`): a PC that lost its
 * socket when the relay restarted is usually back within it. Any earlier relay that says so is left at once.
 */
export const OFFLINE_GRACE_MS = 2_000;

export interface PcCheckSockets {
  readonly signal?: AbortSignal;
  readonly relay: (url: string) => RelaySocket;
  readonly direct?: (url: string) => RelaySocket;
}

/**
 * The saved PCs one sweep probes: paired ones whose key is the one their id names (a mismatch is the
 * identity-changed screen's to handle), at most `max`, starting at `cursor` so that past `max` every
 * PC gets its turn. The rows marked as being checked are exactly these.
 */
export function sweepOf(devices: readonly RelayDevice[], cursor: number, max: number): RelayDevice[] {
  const paired = devices.filter((device) => device.device_id !== null && keyIdOf(device.server_public_key) === device.server_id);
  const start = paired.length > max && Number.isSafeInteger(cursor) && cursor >= 0 ? cursor % paired.length : 0;
  return [...paired.slice(start), ...paired.slice(0, start)].slice(0, max);
}

export async function checkDirectPc(device: ProbeTarget, sockets: PcCheckSockets, probe: typeof probePc = probePc): Promise<PcFinding | undefined> {
  const offer: RelayOffer = { v: 1, server_id: device.server_id, server_public_key: device.server_public_key, relay: device.relay };
  const carriers = sockets.direct ? device.direct ?? [] : [];
  const deadline = Date.now() + DIRECT_PROBE_MS;
  for (const [index, direct] of carriers.entries()) {
    const found = await probe(offer, { direct }, sockets.direct!, Math.max(0, deadline - Date.now()) / (carriers.length - index), sockets.signal);
    if (found.kind === "answered") return { kind: "answered", route: isTailnetCarrier(direct) ? "tailscale" : "lan", rttMs: found.ms };
  }
  return undefined;
}

export async function checkPc(device: ProbeTarget, sockets: PcCheckSockets, probe: typeof probePc = probePc): Promise<PcFinding> {
  const offer: RelayOffer = { v: 1, server_id: device.server_id, server_public_key: device.server_public_key, relay: device.relay };
  if (sockets.direct && device.direct?.length) {
    const direct = await checkDirectPc(device, sockets, probe);
    if (direct) return direct;
  }
  const candidates = probeRelays(device.relay);
  let allSilent = candidates.length > 0;
  let someSilent = false;
  let refused = false;
  let pcOnline = false;
  for (const [index, relay] of candidates.entries()) {
    const offlineGraceMs = index === candidates.length - 1 ? OFFLINE_GRACE_MS : 0;
    const found: PcProbe = await probe(offer, { relay, offlineGraceMs }, sockets.relay, RELAY_PROBE_MS, sockets.signal);
    if (found.kind === "answered") return { kind: "answered", route: "relay", relay, rttMs: found.ms };
    if (found.kind === "silent") {
      someSilent = true;
      pcOnline ||= found.pcOnline === true;
    }
    else {
      allSilent = false;
      if (found.kind === "refused") refused = true;
    }
  }
  return { kind: "offline", reason: allSilent ? "pc" : refused ? "refused" : "relay", at: Date.now(),
    ...(!allSilent && !refused && someSilent ? { relayAnswered: true as const } : {}), ...pcOnline && { pcOnline: true as const } };
}
