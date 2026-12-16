import { chmodSync, lstatSync, type Stats, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { basename, dirname, join } from "node:path";
import { heldStateFolderPath, type StateFolderHold } from "./state-folder.ts";

/**
 * A socket at herdr-core's address (herdr-core/pipe.ts adapterAddress) that accepts a connection and closes it at once,
 * reading and writing nothing: no protocol is spoken there. herdr-core is answered in this process (herdr/wire.ts);
 * the socket stays for what reads the address from outside: an SSH peer that checks a socket is there (`test -S`, its
 * dev:ino as the bridge's socket_id, services/machines/machines.ts) and a server of the previous version, whose start
 * probes the address (on Windows, binds the same pipe) and refuses while something holds it. One owner per state folder
 * is the folder's lock (herdr-core/runtime.ts); this keeps the older servers, which take no lock, out.
 */
export interface Presence {
  readonly path: string;
  stop: () => void;
}

export class PresenceUnsafe extends Error {}

/** Whether something accepts a connection at `path`; a socket file no one listens on is not. */
function answering(path: string): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const probe = createConnection(path);
    probe.once("connect", () => { probe.destroy(); resolve(true); });
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(false);
      else reject(error);
    });
  });
}

function entryAt(path: string): Stats | null {
  return lstatSync(path, { throwIfNoEntry: false }) ?? null;
}

/** one entry, and not another made at the name since: an inode number alone is reused as soon as it is freed */
const same = (a: Stats, b: Stats): boolean => a.dev === b.dev && a.ino === b.ino && a.ctimeMs === b.ctimeMs;

function listenAt(path: string): ReturnType<typeof Bun.listen<undefined>> {
  return Bun.listen<undefined>({ unix: path, socket: { open(socket) { socket.end(); }, data() {} } });
}

export async function holdPresence(path: string, platform: NodeJS.Platform = process.platform, held?: StateFolderHold): Promise<Presence> {
  // a Windows pipe has no file: a second holder of the name is refused by the system, and it ends with its holder
  if (platform === "win32") {
    let listener: ReturnType<typeof listenAt>;
    try { listener = listenAt(path); }
    catch (error) { throw new Error(`Another Ovis owns this state directory: ${path} is held (${error instanceof Error ? error.message : String(error)})`); }
    return { path, stop: () => listener.stop(true) };
  }
  const address = () => held ? join(heldStateFolderPath(dirname(path), held, platform), basename(path)) : path;
  const found = entryAt(address());
  if (found !== null) {
    if (await answering(address())) throw new Error("Another Ovis owns this state directory: the herdr-core socket is still listening");
    // nobody listens: a server that died left it. Only a socket of this user's, the very entry looked at, is removed
    const uid = process.getuid?.();
    if (!found.isSocket() || (uid !== undefined && found.uid !== uid)) throw new PresenceUnsafe(`${path} is not a socket of this user's: it is left as it is`);
    const now = entryAt(address());
    if (now !== null && same(now, found)) unlinkSync(address());
  }
  const listener = listenAt(address());
  let bound: Stats | null = null;
  try {
    chmodSync(address(), 0o600);
    bound = entryAt(address());
  } catch (error) {
    listener.stop(true);
    throw error;
  }
  let stopped = false;
  return {
    path,
    stop: () => {
      if (stopped) return;
      stopped = true;
      listener.stop(true);
      // only the socket this holder bound: one a later start made at the name is never removed by this stop
      try {
        const now = entryAt(address());
        if (now !== null && bound !== null && same(now, bound)) unlinkSync(address());
      } catch {}
    },
  };
}
