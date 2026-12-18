import type { SocketData } from "./connections.ts";

/**
 * The host's own connections (a delegated task's send, delegation-send.ts): no page, so no visit and no page leaving.
 * Keyed by the connection's data object, as connections.ts keys its state.
 */
const hosts = new WeakSet<SocketData>();

export function markHostConnection(data: SocketData): SocketData { hosts.add(data); return data; }
export const hostConnection = (data: SocketData): boolean => hosts.has(data);
