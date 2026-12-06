import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { ssInode } from "./unix-peer.ts";

const exec = promisify(execFile);

/**
 * The kernel's one established stream from the TUI to this listener, or no proof. A kernel built without
 * CONFIG_UNIX_DIAG names no socket's peer (`ss` prints 0 for each), so there the listener's one stream is taken as the
 * TUI's only when `launched`: Ovis's launcher started this server for that one TUI (approvals/codex.ts launchFolder),
 * and the TUI holds a connected stream of its own, which the kernel cannot say is this one (#5517).
 */
export async function codexUnixPeer({ path, server, tui, launched }: {
  readonly path: string;
  readonly server: ReadonlySet<string>;
  readonly tui: ReadonlySet<string>;
  readonly launched: boolean;
}): Promise<string | null> {
  try {
    const [sockets, peers] = await Promise.all([
      readFile("/proc/net/unix", "utf8"),
      exec("ss", ["-xHn", "state", "established"], { timeout: 1000, maxBuffer: 2 * 1024 * 1024 }),
    ]);
    const listeners: string[] = [];
    const accepted: string[] = [];
    let tuiConnected = false;
    for (const line of sockets.split("\n")) {
      const stream = /^\S+:\s+\S+\s+\S+\s+\S+\s+0001\s+03\s+(\d+)/.exec(line);
      if (stream !== null && tui.has(stream[1]!)) tuiConnected = true;
      const hit = /^\S+:\s+\S+\s+\S+\s+(\S+)\s+0001\s+(\S+)\s+(\d+)\s+(\/.*)$/.exec(line);
      if (hit === null) continue;
      const [, flags = "", state, inode = "", name] = hit;
      if (name !== path) continue;
      if ((Number.parseInt(flags, 16) & 0x10000) !== 0) listeners.push(inode);
      else if (state === "03" && server.has(inode)) accepted.push(inode);
    }
    const [listener] = listeners;
    const [connection] = accepted;
    if (listeners.length !== 1 || listener === undefined || !server.has(listener)) return null;
    if (accepted.length !== 1 || connection === undefined) return null;
    // `ss` gives the peer inode that /proc/net/unix lacks. Require an unnamed client endpoint
    // so its address column cannot be mistaken for an inode (Unix paths may contain spaces).
    let named = false;
    let listed = false;
    for (const line of peers.stdout.split("\n")) {
      const pair = /^u_str\s+\d+\s+\d+\s+(.*)\s+(-?\d+)\s+\*\s+(-?\d+)\s*$/.exec(line);
      if (pair === null) continue;
      const client = ssInode(pair[3]!);
      if (client !== "0") named = true;
      if (pair[1]?.trimEnd() !== path || ssInode(pair[2]!) !== connection) continue;
      listed = true;
      if (tui.has(client)) {
        return `${listener}:${connection}:${client}`;
      }
    }
    return !named && listed && launched && tuiConnected ? `${listener}:${connection}:launch` : null;
  } catch { return null; }
}
