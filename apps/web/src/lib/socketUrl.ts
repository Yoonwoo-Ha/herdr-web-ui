/** Where HerdrSocket (ws.ts) connects: the page's own server by default, and whether that server is on this device. */
import { wsEventsPath } from "../../../../packages/protocol/machines.ts";
import { getTransport } from "../../../../next/bridge/lib/transport.ts";

/** A server on this device, reached directly, for this device's own panes: its path never crosses the network. */
export function deviceLocal(url: string): boolean {
  if (getTransport().kind !== "native") return false;
  try {
    const target = new URL(url);
    const host = target.hostname;
    return (host === "localhost" || host === "[::1]" || host.startsWith("127.")) && (target.searchParams.get("machine_id") ?? "local") === "local";
  } catch {
    return false;
  }
}

export function defaultUrl(machineId?: string, surface?: string): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${wsEventsPath(machineId, surface)}`;
}
