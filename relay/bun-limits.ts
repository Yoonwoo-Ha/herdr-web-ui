import { parsePublicOrigin, parseTrustedProxies, type PublicOrigin, type TrustedProxy } from "./address.ts";
import type { Limiters, RateLimiter } from "./core.ts";
import type { PassSettings } from "./pass.ts";

export const DEFAULT_RELAY_LIMITS = {
  perAddressPerMinute: 120,
  globalPerMinute: 600,
  maxSockets: 1024,
  maxRooms: 256,
  /** pairing rooms (pair-room.ts), counted apart so typed codes never take a PC's place */
  maxPairRooms: 256,
  maxAddresses: 4096,
  /** open sockets (waiting, connected or still upgrading) one address may hold at once */
  maxSocketsPerAddress: 64,
  /** per-socket WebSocket outbound backpressure ceiling (passed to Bun's backpressureLimit) */
  maxBackpressureBytes: 256 * 1024,
  /** total buffered outbound bytes across all open sockets before slow receivers are closed */
  maxQueuedBytes: 64 * 1024 * 1024,
  /** buffered outbound bytes one address may hold across its open sockets */
  maxQueuedPerAddressBytes: 8 * 1024 * 1024,
} as const;

export type BunRelayLimits = { readonly [K in keyof typeof DEFAULT_RELAY_LIMITS]: number };

export function relayLimits(overrides: Partial<BunRelayLimits> = {}): BunRelayLimits {
  const limits = { ...DEFAULT_RELAY_LIMITS, ...overrides };
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${key} must be a positive safe integer`);
  }
  return limits;
}

/** CLI flags override environment; invalid or missing values fail closed at startup. */
export function relayLimitsFromArgs(args: readonly string[], env: Readonly<Record<string, string | undefined>>): BunRelayLimits {
  const value = (flag: string, variable: string, fallback: number) => {
    const index = args.indexOf(`--${flag}`);
    const input = index >= 0 ? args[index + 1] : env[variable];
    if (index >= 0 && input === undefined) throw new Error(`--${flag} needs a value`);
    return input === undefined ? fallback : Number(input);
  };
  return relayLimits({
    perAddressPerMinute: value("per-address-per-minute", "RELAY_PER_ADDRESS_PER_MINUTE", DEFAULT_RELAY_LIMITS.perAddressPerMinute),
    globalPerMinute: value("global-per-minute", "RELAY_GLOBAL_PER_MINUTE", DEFAULT_RELAY_LIMITS.globalPerMinute),
    maxSockets: value("max-sockets", "RELAY_MAX_SOCKETS", DEFAULT_RELAY_LIMITS.maxSockets),
    maxRooms: value("max-rooms", "RELAY_MAX_ROOMS", DEFAULT_RELAY_LIMITS.maxRooms),
    maxPairRooms: value("max-pair-rooms", "RELAY_MAX_PAIR_ROOMS", DEFAULT_RELAY_LIMITS.maxPairRooms),
    maxAddresses: value("max-addresses", "RELAY_MAX_ADDRESSES", DEFAULT_RELAY_LIMITS.maxAddresses),
    maxSocketsPerAddress: value("max-sockets-per-address", "RELAY_MAX_SOCKETS_PER_ADDRESS", DEFAULT_RELAY_LIMITS.maxSocketsPerAddress),
    maxBackpressureBytes: value("max-backpressure-bytes", "RELAY_MAX_BACKPRESSURE_BYTES", DEFAULT_RELAY_LIMITS.maxBackpressureBytes),
    maxQueuedBytes: value("max-queued-bytes", "RELAY_MAX_QUEUED_BYTES", DEFAULT_RELAY_LIMITS.maxQueuedBytes),
    maxQueuedPerAddressBytes: value("max-queued-per-address-bytes", "RELAY_MAX_QUEUED_PER_ADDRESS_BYTES", DEFAULT_RELAY_LIMITS.maxQueuedPerAddressBytes),
  });
}

/** The relay pass settings (pass.ts) from `--pass-mode`, `--pass-enforce-at`, `--pass-keys` and `--pass-revoked`, else the environment. */
export function relayPassFromArgs(args: readonly string[], env: Readonly<Record<string, string | undefined>>): PassSettings {
  const value = (flag: string, variable: keyof PassSettings) => {
    const index = args.indexOf(`--${flag}`);
    if (index >= 0 && args[index + 1] === undefined) throw new Error(`--${flag} needs a value`);
    return index >= 0 ? args[index + 1] : env[variable];
  };
  return {
    RELAY_PASS_MODE: value("pass-mode", "RELAY_PASS_MODE"),
    RELAY_PASS_ENFORCE_AT: value("pass-enforce-at", "RELAY_PASS_ENFORCE_AT"),
    RELAY_PASS_KEYS: value("pass-keys", "RELAY_PASS_KEYS"),
    RELAY_PASS_REVOKED: value("pass-revoked", "RELAY_PASS_REVOKED"),
  };
}

/** Trusted reverse proxies (`--trusted-proxy` / `RELAY_TRUSTED_PROXY`): empty by default, ignoring forwarding headers. */
export function relayTrustedProxiesFromArgs(args: readonly string[], env: Readonly<Record<string, string | undefined>>): TrustedProxy[] {
  const index = args.indexOf("--trusted-proxy");
  if (index >= 0 && args[index + 1] === undefined) throw new Error("--trusted-proxy needs a value");
  const raw = index >= 0 ? args[index + 1] : env["RELAY_TRUSTED_PROXY"];
  return raw === undefined ? [] : parseTrustedProxies(raw);
}

/** Optional expected public origin (`--public-origin` / `RELAY_PUBLIC_ORIGIN`) enforced pre-upgrade with 421. */
export function relayPublicOriginFromArgs(args: readonly string[], env: Readonly<Record<string, string | undefined>>): PublicOrigin | undefined {
  const index = args.indexOf("--public-origin");
  if (index >= 0 && args[index + 1] === undefined) throw new Error("--public-origin needs a value");
  const raw = index >= 0 ? args[index + 1] : env["RELAY_PUBLIC_ORIGIN"];
  return raw === undefined || raw.trim() === "" ? undefined : parsePublicOrigin(raw);
}

/** Token buckets refill continuously; full idle buckets are forgotten lazily, active ones never evicted. */
export function memoryLimiters(limits: BunRelayLimits, now: () => number = Date.now): Limiters {
  const bucket = (capacity: number, maxKeys: number): RateLimiter => {
    const entries = new Map<string, { tokens: number; at: number }>();
    let lastPrune = -Infinity;
    const prune = (time: number): void => {
      for (const [address, entry] of entries) {
        if (time - entry.at >= 60_000) entries.delete(address);
      }
      lastPrune = time;
    };
    return {
      async limit({ key }) {
        const time = now();
        let entry = entries.get(key);
        // Amortized O(1): only sweep the map when full or once per window instead of on every request.
        if ((!entry && entries.size >= maxKeys) || time - lastPrune >= 60_000) {
          prune(time);
          entry = entries.get(key);
        }
        if (!entry && entries.size >= maxKeys) return { success: false };
        const tokens = entry ? Math.min(capacity, entry.tokens + Math.max(0, time - entry.at) * capacity / 60_000) : capacity;
        const success = tokens >= 1;
        entries.set(key, { tokens: success ? tokens - 1 : tokens, at: time });
        return { success };
      },
    };
  };
  return {
    perAddress: bucket(limits.perAddressPerMinute, limits.maxAddresses),
    global: bucket(limits.globalPerMinute, 1),
    // once its address's budget is spent, a PC whose relay pass holds gets one of its own (core.ts Limiters.perPc)
    perPc: bucket(limits.perAddressPerMinute, limits.maxAddresses),
    passChecks: bucket(limits.perAddressPerMinute, limits.maxAddresses),
  };
}
