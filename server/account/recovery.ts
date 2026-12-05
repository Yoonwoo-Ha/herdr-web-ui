/** The existing owner-only local socket carries ovis logout and SSH account-add. No recovery action can grant a device. */
import { chmodSync, lstatSync, mkdirSync, rmSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { Socket } from "bun";

export const RECOVER_DIR = "recover";
export const RECOVER_SOCKET = "recover.sock";
const REQUEST_MAX_BYTES = 64 * 1024;

export type RecoveryRefusal = "windows" | "state_dir_unsafe" | "recover_dir_unsafe" | "socket_unsafe";

const ownUid = () => process.getuid?.() ?? -1;

function stateDirSafe(stat: Stats, owner: number): boolean {
  const sticky = (stat.mode & 0o1000) !== 0;
  return stat.isDirectory() && !stat.isSymbolicLink() && (owner === ownUid() || owner === 0) && ((stat.mode & 0o022) === 0 || sticky);
}

function recoverDirSafe(stat: Stats): boolean {
  return stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === ownUid() && (stat.mode & 0o777) === 0o700;
}

function lstatOrNull(path: string): Stats | null {
  try { return lstatSync(path); } catch { return null; }
}

interface Connection { buffered: string; answered: boolean; reply?: Uint8Array }

function writeReply(socket: Socket<Connection>): void {
  const reply = socket.data.reply;
  if (reply === undefined) return;
  const written = socket.write(reply);
  if (written >= 0 && written < reply.byteLength) {
    socket.data.reply = reply.subarray(written);
    return;
  }
  socket.data.reply = undefined;
  socket.end();
}

/**
 * Opens `<stateDir>/recover/recover.sock`. Each connection sends one JSON line and gets one JSON line back from
 * `handle`; anything else is closed with no answer.
 */
export function openRecoverySocket(options: {
  stateDir: string;
  handle(request: unknown): Promise<unknown>;
  platform?: NodeJS.Platform;
  /** the state folder's owner, from its lstat unless a test says otherwise */
  ownerOf?: (stat: Stats) => number;
}): { path: string; stop(): void } | { refused: RecoveryRefusal } {
  if ((options.platform ?? process.platform) === "win32") return { refused: "windows" };
  const parent = lstatOrNull(options.stateDir);
  if (parent === null || !stateDirSafe(parent, (options.ownerOf ?? ((stat) => stat.uid))(parent))) return { refused: "state_dir_unsafe" };
  const dir = join(options.stateDir, RECOVER_DIR);
  if (lstatOrNull(dir) === null) mkdirSync(dir, { mode: 0o700 });
  const dirStat = lstatOrNull(dir);
  if (dirStat === null || !recoverDirSafe(dirStat)) return { refused: "recover_dir_unsafe" };
  const path = join(dir, RECOVER_SOCKET);
  const previous = lstatOrNull(path);
  if (previous !== null) {
    if (!previous.isSocket() || previous.uid !== ownUid()) return { refused: "socket_unsafe" };
    rmSync(path, { force: true });
  }
  const umask = process.umask(0o077);
  let listener: ReturnType<typeof Bun.listen<Connection>>;
  try {
    listener = Bun.listen<Connection>({ unix: path, socket: {
      open(socket) {
        socket.data = { buffered: "", answered: false };
        if (!stillSafe()) socket.end();
      },
      data(socket, chunk) {
        if (socket.data.answered) return;
        socket.data.buffered += chunk.toString();
        if (socket.data.buffered.length > REQUEST_MAX_BYTES) { socket.end(); return; }
        const newline = socket.data.buffered.indexOf("\n");
        if (newline < 0) return;
        socket.data.answered = true;
        void answer(socket, socket.data.buffered.slice(0, newline));
      },
      drain: writeReply,
    } });
    chmodSync(path, 0o600);
  } finally {
    process.umask(umask);
  }
  const bound = lstatSync(path);
  const stillSafe = () => {
    const nowDir = lstatOrNull(dir);
    const nowSocket = lstatOrNull(path);
    return nowDir !== null && recoverDirSafe(nowDir) && nowDir.ino === dirStat.ino
      && nowSocket !== null && nowSocket.isSocket() && nowSocket.ino === bound.ino && nowSocket.dev === bound.dev
      && nowSocket.uid === ownUid() && (nowSocket.mode & 0o777) === 0o600;
  };
  const answer = async (socket: Socket<Connection>, line: string) => {
    let request: unknown;
    try { request = JSON.parse(line); } catch { socket.end(); return; }
    let reply: unknown;
    try { reply = await options.handle(request); }
    catch (error) { reply = { error: error instanceof Error ? error.message : String(error) }; }
    socket.data.reply = new TextEncoder().encode(`${JSON.stringify(reply)}\n`);
    writeReply(socket);
  };
  return {
    path,
    stop() {
      listener.stop(true);
      const now = lstatOrNull(path);
      if (now !== null && now.ino === bound.ino) rmSync(path, { force: true });
    },
  };
}

/** One request to the recovery socket of `stateDir`, as `ovis recover` sends it. */
export function askRecovery(stateDir: string, request: unknown, timeoutSeconds?: number): Promise<unknown> {
  return askRecoverySocket(join(stateDir, RECOVER_DIR, RECOVER_SOCKET), request, timeoutSeconds);
}

/** One request to a recovery socket at `path`: this PC's own, or another PC's forwarded over SSH (server/machines.ts). */
export function askRecoverySocket(path: string, request: unknown, timeoutSeconds?: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let buffered = "";
    let settled = false;
    const settle = (error: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    Bun.connect({ unix: path, socket: {
      open(socket) {
        if (timeoutSeconds !== undefined) socket.timeout(timeoutSeconds);
        socket.write(`${JSON.stringify(request)}\n`);
      },
      data(_socket, chunk) {
        if (settled) return;
        buffered += decoder.decode(chunk, { stream: true });
        const newline = buffered.indexOf("\n");
        if (newline < 0) return;
        try { settle(null, JSON.parse(buffered.slice(0, newline))); } catch (error) { settle(error as Error); }
      },
      close() { settle(new Error("The server answered nothing on its recovery socket")); },
      timeout() { settle(new Error("The recovery socket timed out")); },
      error(_socket, error) { settle(error); },
      connectError(_socket, error) { settle(error); },
    } }).catch((error: unknown) => settle(error instanceof Error ? error : new Error(String(error))));
  });
}
