import type { RelayTraffic, RelayUsage } from "../../../../packages/protocol/protocol.ts";

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function trafficOf(value: unknown): RelayTraffic | null {
  if (typeof value !== "object" || value === null) return null;
  const { sent, received } = value as Record<string, unknown>;
  return isCount(sent) && isCount(received) ? { sent, received } : null;
}

/**
 * What a PC said of its relay usage (GET /api/relay/usage), checked: a PC of another version, or a broken one, must
 * not be able to throw while Settings draws. Null when a sum the app draws is missing or is no count.
 */
export function parseRelayUsage(value: unknown): RelayUsage | null {
  if (typeof value !== "object" || value === null) return null;
  const answer = value as Record<string, unknown>;
  const session = trafficOf(answer["session"]);
  const today = trafficOf(answer["today"]);
  const week = trafficOf(answer["last_7_days"]);
  if (session === null || today === null || week === null) return null;
  const { seconds } = answer["session"] as Record<string, unknown>;
  return isCount(seconds) ? { session: { seconds, ...session }, today, last_7_days: week } : null;
}

/** Whether a PC has anything to show: one that passed nothing through the relay in this run or the last seven days has not. */
export function relayUsed(usage: RelayUsage): boolean {
  return [usage.session, usage.today, usage.last_7_days].some((sum) => sum.sent > 0 || sum.received > 0);
}
