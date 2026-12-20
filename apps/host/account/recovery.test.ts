/** The local socket used by the PC owner: directory, peer access and request boundaries. */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bounded } from "../../../packages/protocol/time.test-helpers.ts";
import {
  RECOVER_DIR, RECOVER_SOCKET, askRecovery, openRecoverySocket,
} from "./recovery.ts";

const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0).reverse()) end(); });

function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ovis-recover-"));
  chmodSync(dir, 0o700);
  ends.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const echo = async (request: unknown) => ({ heard: request });
const unix = process.platform !== "win32";

function opened(dir: string, handle: (request: unknown) => Promise<unknown> = echo) {
  const socket = openRecoverySocket({ stateDir: dir, handle });
  if ("refused" in socket) throw new Error(`The recovery socket did not open: ${socket.refused}`);
  ends.push(() => socket.stop());
  return socket;
}

test.if(unix)("R11: the recovery socket is in a folder only this PC's user may enter, and answers its user", async () => {
  const dir = stateDir();
  const socket = opened(dir);
  expect(statSync(join(dir, RECOVER_DIR)).mode & 0o777).toBe(0o700);
  expect(statSync(socket.path).mode & 0o777).toBe(0o600);
  expect(socket.path).toBe(join(dir, RECOVER_DIR, RECOVER_SOCKET));
  expect(await bounded(askRecovery(dir, { act: "list" }))).toEqual({ heard: { act: "list" } });
});

test.if(unix)("R11: the recovery socket delivers a complete reply larger than its send buffer", async () => {
  const dir = stateDir();
  const reply = { rows: "x".repeat(2 * 1024 * 1024) };
  opened(dir, async () => reply);
  expect(await bounded(askRecovery(dir, { act: "list" }))).toEqual(reply);
});

test.if(unix)("R11: the recovery client preserves UTF-8 device labels across socket chunks", async () => {
  const dir = stateDir();
  const label = "Téléphone€".repeat(80_000);
  opened(dir, async () => ({ label }));
  const result = await bounded(askRecovery(dir, { act: "list" }));
  if (typeof result !== "object" || result === null || !("label" in result) || typeof result.label !== "string") {
    throw new Error("The response did not contain a label");
  }
  expect(result.label.includes("\ufffd")).toBe(false);
  expect(result.label === label).toBe(true);
});

test.if(unix)("R11: a recovery folder another user may enter is refused", () => {
  const dir = stateDir();
  mkdirSync(join(dir, RECOVER_DIR), { mode: 0o700 });
  chmodSync(join(dir, RECOVER_DIR), 0o755);
  expect(openRecoverySocket({ stateDir: dir, handle: echo })).toHaveProperty("refused");
});

test.if(unix)("R11: a recovery folder that is a symlink is refused", () => {
  const dir = stateDir();
  const elsewhere = mkdtempSync(join(tmpdir(), "ovis-recover-elsewhere-"));
  chmodSync(elsewhere, 0o700);
  ends.push(() => rmSync(elsewhere, { recursive: true, force: true }));
  symlinkSync(elsewhere, join(dir, RECOVER_DIR));
  expect(openRecoverySocket({ stateDir: dir, handle: echo })).toHaveProperty("refused");
});

for (const { kind, create } of [
  { kind: "directory", create: (path: string) => mkdirSync(path) },
  { kind: "file", create: (path: string) => writeFileSync(path, "leave this alone") },
]) {
  test.if(unix)(`R11: an existing ${kind} at the socket path is refused and preserved`, () => {
    const dir = stateDir();
    mkdirSync(join(dir, RECOVER_DIR), { mode: 0o700 });
    const path = join(dir, RECOVER_DIR, RECOVER_SOCKET);
    create(path);
    const result = openRecoverySocket({ stateDir: dir, handle: echo });
    if ("stop" in result) ends.push(() => result.stop());
    expect(result).toEqual({ refused: "socket_unsafe" });
    expect(kind === "directory" ? statSync(path).isDirectory() : statSync(path).isFile()).toBe(true);
  });
}

test.if(unix)("R11: a state folder others may write without the sticky bit is refused", () => {
  const dir = stateDir();
  chmodSync(dir, 0o777);
  expect(openRecoverySocket({ stateDir: dir, handle: echo })).toHaveProperty("refused");
  chmodSync(dir, 0o1777);
  const socket = openRecoverySocket({ stateDir: dir, handle: echo });
  if ("stop" in socket) socket.stop();
  expect(socket).not.toHaveProperty("refused");
});

test.if(unix)("R11: a state folder owned by another user is refused", () => {
  const dir = stateDir();
  expect(openRecoverySocket({ stateDir: dir, handle: echo, ownerOf: () => (process.getuid?.() ?? 0) + 1 })).toEqual({ refused: "state_dir_unsafe" });
  const socket = openRecoverySocket({ stateDir: dir, handle: echo, ownerOf: () => 0 });
  if ("stop" in socket) socket.stop();
  expect(socket).not.toHaveProperty("refused");
});

test.if(unix)("R11: a socket whose mode was widened after it was bound answers nothing", async () => {
  const dir = stateDir();
  const socket = opened(dir);
  chmodSync(socket.path, 0o666);
  await expect(bounded(askRecovery(dir, { act: "list" }))).rejects.toThrow("The server answered nothing on its recovery socket");
});

test.if(unix)("R11: a socket swapped for another after it was bound answers nothing", async () => {
  const dir = stateDir();
  const socket = opened(dir);
  const other = mkdtempSync(join(tmpdir(), "ovis-recover-other-"));
  chmodSync(other, 0o700);
  ends.push(() => rmSync(other, { recursive: true, force: true }));
  const impostor = openRecoverySocket({ stateDir: other, handle: async () => ({ impostor: true }) });
  if ("refused" in impostor) throw new Error(impostor.refused);
  ends.push(() => impostor.stop());
  rmSync(socket.path);
  renameSync(impostor.path, socket.path);
  await expect(bounded(askRecovery(dir, { act: "list" }))).rejects.toThrow("The server answered nothing on its recovery socket");
});

test.if(unix)("R11: a recovery folder whose mode was widened after the socket was bound answers nothing", async () => {
  const dir = stateDir();
  opened(dir);
  chmodSync(join(dir, RECOVER_DIR), 0o711);
  await expect(bounded(askRecovery(dir, { act: "list" }))).rejects.toThrow("The server answered nothing on its recovery socket");
});

test.skipIf(process.platform !== "linux" || process.getuid?.() !== 0)("R11: another user cannot connect (needs Linux root to switch user)", async () => {
  const dir = stateDir();
  const socket = opened(dir);
  const run = Bun.spawn(["setpriv", "--reuid=65534", "--regid=65534", "--clear-groups", process.execPath, "-e", `
    import { createConnection } from "node:net";
    const socket = createConnection(process.argv[1]);
    socket.on("connect", () => { console.log("connected"); socket.destroy(); });
    socket.on("error", (error) => { console.log(JSON.stringify({ uid: process.getuid(), code: error.code })); });
  `, socket.path], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env });
  ends.push(() => { if (run.exitCode === null) run.kill(); });
  const [exit, stdout, stderr] = await bounded(Promise.all([
    run.exited, new Response(run.stdout).text(), new Response(run.stderr).text(),
  ]));
  expect(exit, stderr).toBe(0);
  expect(JSON.parse(stdout)).toEqual({ uid: 65534, code: "EACCES" });
});

test.if(unix)("R11: an HTTP request on the socket gets no HTTP answer", async () => {
  const dir = stateDir();
  const socket = opened(dir);
  const answer = await bounded(fetch("http://localhost/api/devices", { unix: socket.path }).then((response) => response.status, () => "refused"));
  expect(answer).toBe("refused");
});

test("R11: no recovery socket opens on Windows", () => {
  const dir = stateDir();
  expect(openRecoverySocket({ stateDir: dir, handle: echo, platform: "win32" })).toEqual({ refused: "windows" });
  expect(existsSync(join(dir, RECOVER_DIR))).toBe(false);
});
