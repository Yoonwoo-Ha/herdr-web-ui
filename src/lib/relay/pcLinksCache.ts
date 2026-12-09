import type { PcLink, PcLinks } from "../../../shared/pc-links.ts";

export const PC_LINKS_PREFIX = "ovis:pc-links:";
const WEEK = 7 * 86_400_000;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object";
const date = (x: unknown): x is string => typeof x === "string" && Number.isFinite(Date.parse(x));
const named = <T extends string>(x: unknown, names: readonly T[]): x is T => names.some(name => x === name);

function link(x: Record<string, unknown>): PcLink | null {
  const { id, name, kind, state, server_id, failing_ms, error_kind } = x;
  if (typeof id !== "string" || typeof name !== "string" || !named(kind, ["ssh", "address"]) ||
    !named(state, ["connected", "disconnected", "connecting", "reconnecting", "error"]) ||
    (server_id !== undefined && typeof server_id !== "string") ||
    (failing_ms !== undefined && !(typeof failing_ms === "number" && Number.isFinite(failing_ms) && failing_ms >= 0)) ||
    (error_kind !== undefined && !named(error_kind, ["refused", "unreachable", "timeout", "unknown-host", "auth"]))) return null;
  return { id, name, kind, state, ...(server_id !== undefined && { server_id }), ...(failing_ms !== undefined && { failing_ms }),
    ...(error_kind !== undefined && { error_kind }) };
}

function rows<T>(x: unknown, parse: (row: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(x)) return null;
  const result: T[] = [];
  for (const row of x) {
    const known = object(row) ? parse(row) : null;
    if (known === null) return null;
    result.push(known);
  }
  return result;
}

/** Both sources cross a boundary. A later v1 PC's additions neither invalidate its answer nor travel into the cache. */
export function pcLinksAnswer(x: unknown): PcLinks | null {
  if (!object(x) || x.v !== 1 || !date(x.checked_at)) return null;
  const links = rows(x.links, link);
  const browsers = rows(x.browsers, ({ id, label, connected, last_seen_at }) =>
    typeof id === "string" && typeof label === "string" && typeof connected === "boolean" && (last_seen_at === null || date(last_seen_at))
      ? { id, label, connected, last_seen_at } : null);
  const devices = rows(x.devices, ({ account_device_key, connected, route }) =>
    typeof account_device_key === "string" && /^[a-f0-9]{64}$/.test(account_device_key) && typeof connected === "boolean" &&
    (route === undefined || named(route, ["relay", "lan", "tailscale"])) ? { account_device_key, connected, ...(route !== undefined && { route }) } : null);
  return links && browsers && devices ? { v: 1, checked_at: x.checked_at, links, browsers, devices } : null;
}

export function keepPcLinks(id: string, answer: PcLinks | null): void {
  try {
    if (answer) window.localStorage.setItem(PC_LINKS_PREFIX + id, JSON.stringify(answer));
    else window.localStorage.removeItem(PC_LINKS_PREFIX + id);
  } catch { /* storage can be unavailable; the open page still has its live answer */ }
}

export function keptPcLinks(id: string, now: number): PcLinks | null {
  try {
    const stored = window.localStorage.getItem(PC_LINKS_PREFIX + id);
    if (!stored) return null;
    const x = pcLinksAnswer(JSON.parse(stored));
    if (x) {
      const age = now - Date.parse(x.checked_at);
      if (age >= -60_000 && age < WEEK) return x;
    }
  } catch { /* no readable v1 answer */ }
  return null;
}

/** Drop aged answers even for PCs which have disappeared from the directory. */
export function prunePcLinks(now: number): void {
  try {
    const storage = window.localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(PC_LINKS_PREFIX) && !keptPcLinks(key.slice(PC_LINKS_PREFIX.length), now)) storage.removeItem(key);
    }
  } catch { /* storage can be unavailable */ }
}
