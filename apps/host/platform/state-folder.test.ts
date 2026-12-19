import { afterEach, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { type RuntimeAgents, setRuntime, startRuntime } from "../herdr-core/runtime.ts";
import { claimServerState } from "../services/machines/machine-profile.ts";
import { Telemetry } from "../services/telemetry.ts";
import { guardLibrary, holdForLife, pinFolder } from "./owner-guard.ts";
import { claimStateFolder, holdStateFolder, StateFolderRefusal, stateFolderRefusal, stateSubfolder } from "./state-folder.ts";

let cleanup = () => {};
/** herdr-core's start points HERDR_SOCKET at its adapter: put back for the files that run after these */
const previousSocket = process.env["HERDR_SOCKET"];
afterEach(() => {
  cleanup();
  cleanup = () => {};
  setRuntime(null);
  if (previousSocket === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = previousSocket;
});

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "ovis-state-folder-"));
  cleanup = () => rmSync(dir, { recursive: true, force: true });
  return dir;
}

/** herdr-core's real start on a stand-in hc, no agents and no login shell: nothing of the developer's own is read or run */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };
const startCore = (dir: string) => {
  setRuntime("herdr-core");
  return startRuntime(dir, noAgents, async () => ({ bin: "/nonexistent/hc", version: "0.1.23" }), async () => ({}), { connect: () => new FakeHcCore({ pid: 1 }).transport() });
};

it.skipIf(process.platform === "win32")("makes a missing folder this account's alone, and claims it again as it is", () => {
  const state = join(scratch(), "a", "state");
  claimStateFolder(state, { heldHere: false })();
  expect(statSync(state).mode & 0o777).toBe(0o700);
  claimStateFolder(state, { heldHere: false })();
  expect(readdirSync(state)).toEqual([]);
});

it("refuses a link, as a Windows junction is one, and leaves what it points to as it was", () => {
  const dir = scratch();
  const target = join(dir, "target");
  mkdirSync(target);
  symlinkSync(target, join(dir, "state"), "junction");
  for (const platform of ["linux", "win32"] as const) {
    expect(() => claimStateFolder(join(dir, "state"), { heldHere: false }, platform)).toThrow(StateFolderRefusal);
  }
  expect(readdirSync(target)).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses a folder herdr-core holds, unless this server is the one serving it", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const release = holdStateFolder(state);
  try {
    expect(() => claimStateFolder(state, { heldHere: false })).toThrow(StateFolderRefusal);
    claimStateFolder(state, { heldHere: release })();
  } finally { release(); }
});

it.skipIf(process.platform === "win32")("keeps herdr-core out for as long as a server serving herdr holds its lease, and lets it in after", async () => {
  const dir = scratch();
  const lease = claimStateFolder(dir, { heldHere: false });
  await expect(startCore(dir)).rejects.toThrow(/Another Ovis owns this state directory/);
  lease();
  const core = await startCore(dir);
  if (core === null) throw new Error("herdr-core did not start");
  await core.stop();
});

it.skipIf(process.platform === "win32")("keeps a server that would serve herdr out for as long as herdr-core serves the folder", async () => {
  const dir = scratch();
  const core = await startCore(dir);
  if (core === null) throw new Error("herdr-core did not start");
  try {
    expect(() => claimStateFolder(dir, { heldHere: false })).toThrow(StateFolderRefusal);
  } finally { await core.stop(); }
  claimStateFolder(dir, { heldHere: false })();
});

it.skipIf(process.platform === "win32")("lets servers that serve herdr share their leases on one folder", () => {
  const dir = scratch();
  const first = claimStateFolder(dir, { heldHere: false });
  const second = claimStateFolder(dir, { heldHere: false });
  expect(() => holdStateFolder(dir)).toThrow(StateFolderRefusal);
  first();
  second();
});

it.skipIf(process.platform !== "win32")("on Windows too, servers that serve herdr share their leases, and a lease and herdr-core's hold keep each other out", () => {
  const state = join(scratch(), "state");
  mkdirSync(state);
  const first = claimStateFolder(state, { heldHere: false });
  const second = claimStateFolder(state, { heldHere: false });
  try { expect(() => holdStateFolder(state)).toThrow(/Another Ovis owns this state directory/); }
  finally { first(); second(); }
  const core = holdStateFolder(state);
  try { expect(() => claimStateFolder(state, { heldHere: false })).toThrow(/Another Ovis owns this state directory/); }
  finally { core(); }
  claimStateFolder(state, { heldHere: false })();
});

it.skipIf(process.platform !== "win32")("on Windows a held state folder cannot be moved away, so no junction takes its place, until it is let go of", () => {
  const dir = scratch();
  const state = join(dir, "state");
  mkdirSync(state);
  for (const hold of [() => holdStateFolder(state), () => claimStateFolder(state, { heldHere: false })]) {
    const release = hold();
    try { expect(() => renameSync(state, join(dir, "moved"))).toThrow(); }
    finally { release(); }
  }
  renameSync(state, join(dir, "moved"));
  expect(readdirSync(dir).sort()).toEqual(["moved"]);
});

it.skipIf(process.platform !== "win32")("on Windows the pin alone keeps an empty folder from being moved away, before any file in it is open", () => {
  const dir = scratch();
  const state = join(dir, "state");
  mkdirSync(state);
  const unpin = pinFolder(state);
  try { expect(() => renameSync(state, join(dir, "moved"))).toThrow(); }
  finally { unpin(); }
  expect(readdirSync(state)).toEqual([]);
});

it.skipIf(process.platform !== "win32")("on Windows a hold is refused, writing nothing, when a junction above the folder is pointed elsewhere right after the pin", () => {
  const dir = scratch();
  const [first, second] = [join(dir, "first"), join(dir, "second")];
  for (const folder of [first, second]) mkdirSync(join(folder, "state"), { recursive: true });
  const above = join(dir, "above");
  symlinkSync(first, above, "junction");
  // the folder's own open (the pin) goes through `above` to first\state; at once `above` names second instead, where
  // every later write by that path would go
  guardLibrary.windows = (calls) => ({ ...calls, CreateFileW: (...args) => {
    const handle = calls.CreateFileW(...args);
    delete guardLibrary.windows;
    rmSync(above);
    symlinkSync(second, above, "junction");
    return handle;
  } });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.windows; restore(); };
  expect(() => holdStateFolder(join(above, "state"))).toThrow(StateFolderRefusal);
  expect({ first: readdirSync(join(first, "state")), second: readdirSync(join(second, "state")) }).toEqual({ first: [], second: [] });
});

it.skipIf(process.platform !== "win32")("on Windows a hold whose lock file cannot be read closes it, so nothing stays open in the folder", () => {
  const dir = scratch();
  const state = join(dir, "state");
  mkdirSync(state);
  let asked = 0;
  // the pin's look and the path's look pass; the lock file's own look fails
  guardLibrary.windows = (calls) => ({ ...calls, GetFileInformationByHandle: (handle, information) => (++asked === 3 ? 0 : calls.GetFileInformationByHandle(handle, information)) });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.windows; restore(); };
  expect(() => holdStateFolder(state)).toThrow();
  delete guardLibrary.windows;
  rmSync(join(state, "herdr-core.own"), { force: true });
  renameSync(state, join(dir, "moved"));
  expect(readdirSync(join(dir, "moved"))).toEqual([]);
});

/** The folder at `state` swapped for another real folder of this account's the moment its lock is taken: after every look by name, on the folder it opened. */
function swappedAtLock(state: string): void {
  let swapped = false;
  guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => {
    delete guardLibrary.posix;
    // once, as the lock is taken: the same wrapped calls let go of it later
    if (!swapped) {
      swapped = true;
      renameSync(state, `${state}.old`);
      mkdirSync(state, { mode: 0o700 });
    }
    return calls.flock(fd, operation);
  } });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.posix; restore(); };
}

it.skipIf(process.platform === "win32")("refuses a folder replaced between its check and its lease, and writes nothing in the one there now", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  swappedAtLock(state);
  expect(() => claimStateFolder(state, { heldHere: false })).toThrow(StateFolderRefusal);
  expect(readdirSync(state)).toEqual([]);
});

it.skipIf(process.platform === "win32")("refuses herdr-core's hold on a folder replaced between its check and its lock", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  swappedAtLock(state);
  expect(() => holdStateFolder(state)).toThrow(StateFolderRefusal);
});

it.skipIf(process.platform === "win32")("lets this server's own herdr-core hold pass only while the folder at that path is the one it holds", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const held = holdStateFolder(state);
  try {
    claimStateFolder(state, { heldHere: held })();
    renameSync(state, `${state}.old`);
    mkdirSync(state, { mode: 0o700 });
    expect(() => claimStateFolder(state, { heldHere: held })).toThrow(StateFolderRefusal);
  } finally { held(); }
});

it.skipIf(process.platform === "win32")("stops collecting after startup if the held state folder moves", async () => {
  const stateDir = join(scratch(), "state");
  const stateFolderHold = claimStateFolder(stateDir, { heldHere: false });
  try {
    const telemetry = new Telemetry({ stateDir, stateFolderHold, version: "1.0.0", env: {}, fetch });
    renameSync(stateDir, `${stateDir}.held`);
    mkdirSync(stateDir, { mode: 0o700 });
    await telemetry.report();
    await telemetry.active([]);
    expect(telemetry.counting()).toBe(false);
    expect(telemetry.status().enabled).toBe(false);
    expect(readdirSync(stateDir)).toEqual([]);
  } finally { stateFolderHold(); }
});

it.skipIf(process.platform === "win32")("releases serve.own when the machine profile loses its folder after locking", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const moved = `${state}.held`;
  guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => {
    const result = calls.flock(fd, operation);
    if (result === 0 && operation === 6) {
      delete guardLibrary.posix;
      renameSync(state, moved);
      mkdirSync(state, { mode: 0o700 });
    }
    return result;
  } });
  try {
    expect(() => claimServerState(state)).toThrow(StateFolderRefusal);
    expect(readdirSync(state)).toEqual([]);
    expect(existsSync(join(moved, "serve.own"))).toBe(true);
    holdForLife(join(moved, "serve.own"), "exclusive")();
  } finally { delete guardLibrary.posix; }
});

it.skipIf(process.platform !== "linux")("opens telemetry's lock in the held folder even if it moves at the open", () => {
  const stateDir = join(scratch(), "state");
  const stateFolderHold = claimStateFolder(stateDir, { heldHere: false });
  const moved = `${stateDir}.held`;
  const open = fs.openSync;
  let locked: string[] = [];
  const swap = spyOn(fs, "openSync").mockImplementation((path, flags, mode) => {
    if (!String(path).endsWith("/telemetry.lock")) return open(path, flags, mode);
    renameSync(stateDir, moved);
    mkdirSync(stateDir, { mode: 0o700 });
    const fd = open(path, flags, mode);
    locked = readdirSync(moved);
    return fd;
  });
  try {
    expect(() => new Telemetry({ stateDir, stateFolderHold, version: "1.0.0", env: {}, fetch })).toThrow(StateFolderRefusal);
    expect(locked).toEqual(["telemetry.lock"]);
    expect(readdirSync(stateDir)).toEqual([]);
  } finally { swap.mockRestore(); stateFolderHold(); }
});

it.skipIf(process.platform === "win32")("never binds herdr-core's presence in a replacement folder after taking the hold", async () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  guardLibrary.posix = (calls) => ({ ...calls, flock: (fd, operation) => {
    const result = calls.flock(fd, operation);
    if (guardLibrary.posix && result === 0) {
      delete guardLibrary.posix;
      // After the synchronous check of the hold, while the runtime awaits its socket probe.
      queueMicrotask(() => {
        renameSync(state, `${state}.held`);
        mkdirSync(state, { mode: 0o700 });
      });
    }
    return result;
  } });
  try {
    const core = await startCore(state).catch((error: unknown) => error instanceof StateFolderRefusal ? null : Promise.reject(error));
    try {
      expect(existsSync(`${state}.held`)).toBe(true);
      expect(readdirSync(state)).toEqual([]);
      expect(core).toBeNull();
    } finally { await core?.stop(); }
  } finally { delete guardLibrary.posix; }
});

it.skipIf(process.platform === "win32")("changes no mode of a folder another Ovis serving herdr-core holds when its own start is refused", async () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o750);
  const other = holdStateFolder(state);
  try {
    await expect(startCore(state)).rejects.toThrow(/Another Ovis owns this state directory/);
    expect(statSync(state).mode & 0o777).toBe(0o750);
  } finally { other(); }
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a parent repairs the mode of the folder it checked alone, not of one a link puts in its place right before", () => {
  const dir = scratch();
  const state = join(dir, "state");
  const shared = join(dir, "shared");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o300);
  mkdirSync(shared, { mode: 0o700 });
  chmodSync(shared, 0o750);
  const real = fs.accessSync;
  // the look at whether the folder may be read finds it may not, and a link to another folder takes its place at once
  const swap = spyOn(fs, "accessSync").mockImplementation(((path: fs.PathLike, mode?: number) => {
    try { real(path, mode); }
    finally {
      swap.mockRestore();
      renameSync(state, `${state}.real`);
      symlinkSync(shared, state);
    }
  }) as typeof fs.accessSync);
  const restore = cleanup;
  cleanup = () => { swap.mockRestore(); chmodSync(`${state}.real`, 0o700); restore(); };
  const refused = stateFolderRefusal(state, { OVIS_STATE_DIR: state });
  expect(statSync(shared).mode & 0o777).toBe(0o750);
  expect(refused).toContain("Ovis cannot start");
});

it.skipIf(process.platform !== "win32")("on Windows a hold is refused when the folder has no identity that tells it apart", () => {
  const state = join(scratch(), "state");
  mkdirSync(state);
  // a file system that names every folder alike (no file id, an index of all zeros) proves nothing
  guardLibrary.windows = (calls) => ({
    ...calls,
    GetFileInformationByHandleEx: () => 0,
    GetFileInformationByHandle: (handle, information) => {
      const read = calls.GetFileInformationByHandle(handle, information);
      new DataView(information.buffer).setUint32(44, 0, true);
      new DataView(information.buffer).setUint32(48, 0, true);
      return read;
    },
  });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.windows; restore(); };
  expect(() => holdStateFolder(state)).toThrow(StateFolderRefusal);
  delete guardLibrary.windows;
  expect(readdirSync(state)).toEqual([]);
});

it.skipIf(process.platform !== "win32")("on Windows a hold is refused when a junction above the folder is pointed elsewhere as its lock is taken", () => {
  const dir = scratch();
  const [first, second] = [join(dir, "first"), join(dir, "second")];
  for (const folder of [first, second]) mkdirSync(join(folder, "state"), { recursive: true });
  const above = join(dir, "above");
  symlinkSync(first, above, "junction");
  // the pin and its look by path pass on first\state; then, as the lock is taken, `above` names second instead
  let moved = false;
  guardLibrary.windows = (calls) => ({ ...calls, LockFileEx: (...args) => {
    if (!moved) { moved = true; rmSync(above); symlinkSync(second, above, "junction"); }
    return calls.LockFileEx(...args);
  } });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.windows; restore(); };
  expect(() => holdStateFolder(join(above, "state"))).toThrow(StateFolderRefusal);
  delete guardLibrary.windows;
  expect(readdirSync(join(second, "state"))).toEqual([]);
});

it.skipIf(process.platform !== "win32")("on Windows a hold is refused when the folder's full file id cannot be read for another reason than not being kept", () => {
  const state = join(scratch(), "state");
  mkdirSync(state);
  // access denied (5), not "not supported": the 64-bit index is no stand-in then
  guardLibrary.windows = (calls) => ({ ...calls, GetFileInformationByHandleEx: () => 0, GetLastError: () => 5 });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.windows; restore(); };
  expect(() => holdStateFolder(state)).toThrow(StateFolderRefusal);
  delete guardLibrary.windows;
  expect(readdirSync(state)).toEqual([]);
});

it.skipIf(process.platform !== "win32")("on Windows a hold is refused when the folder's file id is NTFS's index that names no one file", () => {
  const state = join(scratch(), "state");
  mkdirSync(state);
  // FILE_ID_INFO: volume serial, then the 128-bit id holding a 64-bit index of all ones and zeros above it
  guardLibrary.windows = (calls) => ({ ...calls, GetFileInformationByHandleEx: (handle, infoClass, information, size) => {
    const read = calls.GetFileInformationByHandleEx(handle, infoClass, information, size);
    information.fill(0xff, 8, 16);
    information.fill(0, 16, 24);
    return read;
  } });
  const restore = cleanup;
  cleanup = () => { delete guardLibrary.windows; restore(); };
  expect(() => holdStateFolder(state)).toThrow(StateFolderRefusal);
  delete guardLibrary.windows;
  expect(readdirSync(state)).toEqual([]);
});

it.skipIf(process.platform === "win32")("makes no folder in the place of the one this server holds, when that one was moved away", () => {
  const state = join(scratch(), "state");
  mkdirSync(state, { mode: 0o700 });
  const held = holdStateFolder(state);
  try {
    renameSync(state, `${state}.old`);
    expect(() => claimStateFolder(state, { heldHere: held })).toThrow(StateFolderRefusal);
    expect(existsSync(state)).toBe(false);
  } finally { held(); }
});

it.skipIf(process.platform !== "win32")("on Windows this server's own herdr-core hold passes only while the folder at that path is the one it holds", () => {
  const dir = scratch();
  const state = join(dir, "state");
  mkdirSync(state);
  const held = holdStateFolder(state);
  try {
    claimStateFolder(state, { heldHere: held })();
    // another real folder at the path: the held one pinned elsewhere cannot be moved, so the path is pointed away by
    // a junction above it
    const above = join(dir, "above");
    const other = join(dir, "other");
    mkdirSync(join(other, "state"), { recursive: true });
    symlinkSync(other, above, "junction");
    expect(() => claimStateFolder(join(above, "state"), { heldHere: held })).toThrow(StateFolderRefusal);
  } finally { held(); }
});

it("stateSubfolder rejects colons, path separators and dot segments, and makes plain subfolders", () => {
  const parent = join(scratch(), "state");
  mkdirSync(parent, { mode: 0o700 });
  for (const bad of ["", ".", "..", "a/b", "a\\b", "net:0123456789abcdef", "c:drive", "foo:stream"]) {
    expect(() => stateSubfolder(parent, bad)).toThrow(StateFolderRefusal);
  }
  const ok = stateSubfolder(parent, "core-abc_123");
  expect(ok).toBe(join(parent, "core-abc_123"));
  expect(statSync(ok).isDirectory()).toBe(true);
});
