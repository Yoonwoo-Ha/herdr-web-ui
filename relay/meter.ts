/**
 * Optional per-PC monthly byte metering and control/metered channel separation for self-hosted
 * relays (relay/bun.ts). Disabled by default (`maxBytesPerPc = 0`).
 *
 * When enabled:
 * - Metered client/data traffic counts bidirectional bytes per PC (`server_id`) per UTC month.
 * - Control-channel traffic (`?channel=control`) draws from a small free token bucket per PC
 *   (default 32 MiB burst, 8 KiB/s refill) so lightweight approvals/status survive an over-cap;
 *   sustained overflow past the control bucket spills into metered bytes.
 * - Optional disk persistence (`statePath`) fails closed on corrupt JSON, invalid schema, or a
 *   state file dated in a future UTC month so counters are never silently reset to zero.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ClientChannel, RoomMeter } from "./core.ts";

export const DEFAULT_CONTROL_BURST_BYTES = 32 * 1024 * 1024;
export const DEFAULT_CONTROL_RATE_BYTES_PER_SEC = 8 * 1024;
const MAX_TRACKED_PCS = 65_536;
const HEX32 = /^[0-9a-f]{32}$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface RelayMeterOptions {
  /** Monthly metered byte cap per PC (`0` disables metering). */
  readonly maxBytesPerPc: number;
  /** Free burst capacity for `?channel=control` sockets per PC (bytes). */
  readonly controlBurstBytes?: number;
  /** Free sustained refill rate for `?channel=control` sockets per PC (bytes/sec). */
  readonly controlRateBytesPerSec?: number;
  /** Optional path to persist monthly byte counts; fails closed on corrupt or future-dated files. */
  readonly statePath?: string;
  readonly now?: () => number;
}

interface MeterStateFile {
  readonly v: 1;
  readonly month: string;
  readonly pcs: Record<string, number>;
}

interface ControlBucket {
  tokens: number;
  at: number;
}

export function utcMonth(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function parseNonNegativeInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${flag} must be a non-negative safe integer`);
  return value;
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${flag} must be a positive safe integer`);
  return value;
}

/** Parses optional metering settings from CLI flags or environment; returns undefined when metering is off. */
export function relayMeterFromArgs(args: readonly string[], env: Readonly<Record<string, string | undefined>>): RelayMeterOptions | undefined {
  const read = (flag: string, variable: string): string | undefined => {
    const index = args.indexOf(`--${flag}`);
    if (index >= 0 && args[index + 1] === undefined) throw new Error(`--${flag} needs a value`);
    return index >= 0 ? args[index + 1] : env[variable];
  };
  const capRaw = read("max-bytes-per-pc", "RELAY_MAX_BYTES_PER_PC");
  const burstRaw = read("control-burst-bytes", "RELAY_CONTROL_BURST_BYTES");
  const rateRaw = read("control-rate-bytes-per-sec", "RELAY_CONTROL_RATE_BYTES_PER_SEC");
  const statePath = read("meter-state", "RELAY_METER_STATE")?.trim() || undefined;
  const maxBytesPerPc = capRaw === undefined ? 0 : parseNonNegativeInt(capRaw, "maxBytesPerPc");
  if (maxBytesPerPc === 0 && statePath === undefined) return undefined;
  return {
    maxBytesPerPc,
    controlBurstBytes: burstRaw === undefined ? DEFAULT_CONTROL_BURST_BYTES : parsePositiveInt(burstRaw, "controlBurstBytes"),
    controlRateBytesPerSec: rateRaw === undefined ? DEFAULT_CONTROL_RATE_BYTES_PER_SEC : parsePositiveInt(rateRaw, "controlRateBytesPerSec"),
    ...(statePath ? { statePath } : {}),
  };
}

export class RelayMeter implements RoomMeter {
  readonly maxBytesPerPc: number;
  readonly controlBurstBytes: number;
  readonly controlRateBytesPerSec: number;
  readonly statePath: string | undefined;
  private month: string;
  private readonly counts = new Map<string, number>();
  private readonly controlBuckets = new Map<string, ControlBucket>();
  private dirty = false;

  constructor(options: RelayMeterOptions) {
    if (!Number.isSafeInteger(options.maxBytesPerPc) || options.maxBytesPerPc < 0) throw new Error("maxBytesPerPc must be a non-negative safe integer");
    this.maxBytesPerPc = options.maxBytesPerPc;
    this.controlBurstBytes = options.controlBurstBytes ?? DEFAULT_CONTROL_BURST_BYTES;
    this.controlRateBytesPerSec = options.controlRateBytesPerSec ?? DEFAULT_CONTROL_RATE_BYTES_PER_SEC;
    if (!Number.isSafeInteger(this.controlBurstBytes) || this.controlBurstBytes < 1) throw new Error("controlBurstBytes must be a positive safe integer");
    if (!Number.isSafeInteger(this.controlRateBytesPerSec) || this.controlRateBytesPerSec < 1) throw new Error("controlRateBytesPerSec must be a positive safe integer");
    this.statePath = options.statePath;
    this.month = utcMonth((options.now ?? Date.now)());
    if (this.statePath) this.load(this.statePath);
  }

  private roll(now: number): void {
    const current = utcMonth(now);
    // Monotonic forward rollover only: a clock stepping backwards never resets or zeroes usage.
    if (current > this.month) {
      this.month = current;
      this.counts.clear();
      this.dirty = true;
    }
  }

  private load(path: string): void {
    if (!existsSync(path)) return;
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(path, "utf8")); }
    catch (error) { throw new Error(`Meter state file is unreadable or corrupt: ${error instanceof Error ? error.message : String(error)}`); }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Invalid meter state file");
    const state = parsed as Partial<MeterStateFile>;
    if (state.v !== 1 || typeof state.month !== "string" || !MONTH_PATTERN.test(state.month) || typeof state.pcs !== "object" || state.pcs === null || Array.isArray(state.pcs)) {
      throw new Error("Invalid meter state schema");
    }
    if (state.month > this.month) {
      throw new Error(`Meter state month (${state.month}) is ahead of system clock (${this.month})`);
    }
    if (state.month < this.month) {
      // Past month: cleanly rolls forward to the current month.
      this.dirty = true;
      return;
    }
    for (const [serverId, bytes] of Object.entries(state.pcs)) {
      if (!HEX32.test(serverId) || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) {
        throw new Error(`Invalid meter state entry for ${serverId}`);
      }
      if (this.counts.size >= MAX_TRACKED_PCS) throw new Error("Meter state exceeds maximum tracked PCs");
      if (bytes > 0) this.counts.set(serverId, bytes);
    }
  }

  /** Atomically writes monthly meter counts when dirty (or when `force` is true). */
  save(force = false): void {
    if (!this.statePath || (!this.dirty && !force)) return;
    const pcs: Record<string, number> = {};
    for (const [serverId, bytes] of this.counts) if (bytes > 0) pcs[serverId] = bytes;
    const body: MeterStateFile = { v: 1, month: this.month, pcs };
    mkdirSync(dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
    renameSync(tmp, this.statePath);
    this.dirty = false;
  }

  usedBytes(serverId: string, now = Date.now()): number {
    this.roll(now);
    return this.counts.get(serverId) ?? 0;
  }

  isOverCap(serverId: string, now: number): boolean {
    if (this.maxBytesPerPc <= 0) return false;
    this.roll(now);
    if (!this.counts.has(serverId) && this.counts.size >= MAX_TRACKED_PCS) return true;
    return (this.counts.get(serverId) ?? 0) >= this.maxBytesPerPc;
  }

  charge(serverId: string, bytes: number, channel: ClientChannel, now: number): { readonly overCap: boolean; readonly controlOverflow: boolean } {
    if (this.maxBytesPerPc <= 0 || bytes <= 0) return { overCap: false, controlOverflow: false };
    this.roll(now);
    let meteredBytes = bytes;
    let controlOverflow = false;
    if (channel === "control") {
      const existing = this.controlBuckets.get(serverId);
      const elapsedSec = existing ? Math.max(0, (now - existing.at) / 1000) : 0;
      const available = existing
        ? Math.min(this.controlBurstBytes, existing.tokens + elapsedSec * this.controlRateBytesPerSec)
        : this.controlBurstBytes;
      if (available >= bytes) {
        this.controlBuckets.set(serverId, { tokens: available - bytes, at: now });
        return { overCap: false, controlOverflow: false };
      }
      // Control bucket spent: spill the excess into metered bytes.
      meteredBytes = Math.ceil(bytes - available);
      controlOverflow = true;
      this.controlBuckets.set(serverId, { tokens: 0, at: now });
    }
    if (!this.counts.has(serverId) && this.counts.size >= MAX_TRACKED_PCS) {
      return { overCap: true, controlOverflow };
    }
    const next = (this.counts.get(serverId) ?? 0) + meteredBytes;
    this.counts.set(serverId, next);
    this.dirty = true;
    return { overCap: next >= this.maxBytesPerPc, controlOverflow };
  }
}
