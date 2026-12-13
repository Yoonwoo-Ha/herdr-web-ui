import { open } from "node:fs/promises";

/** A numeric loopback endpoint as Linux writes it in the server's TCP table. */
export function loopbackAddress(endpoint: string) {
  const parts = /^ws:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/?$/.exec(endpoint);
  if (!parts || Number(parts[2]) > 65535) return null;
  const port = Number(parts[2]).toString(16).padStart(4, "0").toUpperCase();
  return parts[1] === "127.0.0.1"
    ? { table: "tcp", address: `0100007F:${port}` }
    : { table: "tcp6", address: `00000000000000000000000001000000:${port}` };
}

/** The listener and both directions of its sole connection, identified in one network namespace. */
export async function codexLoopbackPeer(endpoint: string, pid: number, sockets: {
  readonly server: ReadonlySet<string>;
  readonly tui: ReadonlySet<string>;
}): Promise<string | null> {
  const target = loopbackAddress(endpoint);
  if (!target) return null;
  const file = await open(`/proc/${pid}/net/${target.table}`, "r");
  try {
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length === buffer.length) return null;
    const rows = buffer.toString("utf8", 0, length).trimEnd().split("\n").slice(1).map(line => line.trim().split(/\s+/));
    const listeners = rows.filter(row => row[1] === target.address && row[3] === "0A");
    const accepted = rows.filter(row => row[1] === target.address && row[3] === "01");
    const clients = rows.filter(row => row[2] === target.address && row[3] === "01");
    if (listeners.length !== 1 || accepted.length !== 1 || clients.length !== 1 || accepted[0]![2] !== clients[0]![1]) return null;
    const listener = listeners[0]![9], connection = accepted[0]![9], client = clients[0]![9];
    if (!listener || !connection || !client || !sockets.server.has(listener) || !sockets.server.has(connection) || !sockets.tui.has(client)) return null;
    return `${listener}:${connection}:${client}`;
  } finally { await file.close(); }
}
