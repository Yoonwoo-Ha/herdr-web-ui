import { afterEach, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { FakeHcCore } from "../../../packages/hc/core.fake.ts";
import { type AclReader, macAclGrantsWrite } from "./discovery.ts";
import { type CoreEndpoint, coreEndpoint, CoreLockRefusal, parseServer, readServer, refusalText, SERVER_DOC, ServerRecord, serverUrl, takeCoreLock, userFileLock } from "./core-lock.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function folder(base = tmpdir()): string {
  const dir = realpathSync(mkdtempSync(join(base, "core-lock-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function line(core: FakeHcCore): HcConnection {
  const hc = new HcConnection(() => core.transport());
  cleanups.push(() => hc.close());
  return hc;
}

const posix = process.platform !== "win32";

it.skipIf(!posix)("names one endpoint for every spelling of one socket: through a folder link, or a link to the socket itself, the socket not made yet included", () => {
  const dir = folder();
  mkdirSync(join(dir, "run"));
  symlinkSync(join(dir, "run"), join(dir, "linked"));
  const socket = join(dir, "run", "hc.sock");
  symlinkSync(socket, join(dir, "alias.sock"));
  const spellings = [socket, join(dir, "linked", "hc.sock"), join(dir, "alias.sock")];
  expect(new Set(spellings.map((spelling) => coreEndpoint(spelling, "linux").path))).toEqual(new Set([socket]));
  expect(new Set(spellings.map((spelling) => coreEndpoint(spelling, "linux").key)).size).toBe(1);
  expect(coreEndpoint(join(dir, "alias.sock"), "linux").path).toBe(socket);
});

it.skipIf(!posix)("reads `..` as a lookup does, after a folder link the parent of where it points, in a path given or in a link's target", () => {
  const dir = folder();
  mkdirSync(join(dir, "real", "a", "b"), { recursive: true });
  symlinkSync(join(dir, "real", "a", "b"), join(dir, "up"));
  // a join would make both of these <dir>/hc.sock; the filesystem reaches real/a/hc.sock
  symlinkSync("up/../hc.sock", join(dir, "linked.sock"));
  for (const spelling of [`${dir}/up/../hc.sock`, `${dir}/./up/../hc.sock`, join(dir, "linked.sock")]) {
    expect({ spelling, path: coreEndpoint(spelling, "linux").path }).toEqual({ spelling, path: join(dir, "real", "a", "hc.sock") });
  }
});

it.skipIf(!posix)("refuses a path that goes through a file as if it were a folder, in a path given or in a link's target", () => {
  const dir = folder();
  mkdirSync(join(dir, "Run"));
  writeFileSync(join(dir, "Run", "marker"), "");
  // a lookup fails there (ENOTDIR): a join would make it <dir>/Run/hc.sock, another core than the one named
  symlinkSync("Run/marker/../hc.sock", join(dir, "linked.sock"));
  for (const spelling of [`${dir}/Run/marker/../hc.sock`, `${dir}/Run/marker/hc.sock`, join(dir, "linked.sock")]) {
    expect({ spelling, refused: (() => { try { coreEndpoint(spelling, "linux"); return false; } catch (error) { return error instanceof CoreLockRefusal; } })() }).toEqual({ spelling, refused: true });
  }
});

it.skipIf(!posix)("refuses a socket named with a trailing slash, which only a folder can have, in a path given or in a link's target", () => {
  const dir = folder();
  mkdirSync(join(dir, "Run"));
  writeFileSync(join(dir, "Run", "hc.sock"), "");
  symlinkSync("Run/hc.sock/", join(dir, "linked.sock"));
  symlinkSync("Run/gone.sock/", join(dir, "linked-gone.sock"));
  for (const spelling of [`${dir}/Run/hc.sock/`, `${dir}/Run/gone.sock/`, join(dir, "linked.sock"), join(dir, "linked-gone.sock")]) {
    expect({ spelling, refused: (() => { try { coreEndpoint(spelling, "linux"); return false; } catch (error) { return error instanceof CoreLockRefusal; } })() }).toEqual({ spelling, refused: true });
  }
});

it.skipIf(!posix)("makes a folder not there yet before a `..` after it, as a lookup then follows it", () => {
  const dir = folder();
  symlinkSync("gone/../hc.sock", join(dir, "linked.sock"));
  for (const spelling of [`${dir}/gone/../hc.sock`, join(dir, "linked.sock")]) expect({ spelling, path: coreEndpoint(spelling, "linux").path }).toEqual({ spelling, path: join(dir, "hc.sock") });
});

it.skipIf(!posix)("names the socket of a core not started yet through the folders it makes for it", () => {
  const dir = folder();
  symlinkSync(dir, join(dir, "linked"));
  const socket = join(dir, "linked", "not-yet", "herdr-core", "s.sock");
  expect(coreEndpoint(socket, "linux").path).toBe(join(dir, "not-yet", "herdr-core", "s.sock"));
  expect(existsSync(join(dir, "not-yet", "herdr-core"))).toBe(true);
});

it("names a Windows pipe as Windows opens it, one key for every case and spelling of its name", () => {
  const plain = coreEndpoint("\\\\.\\pipe\\herdr-core-u-default.sock", "win32");
  expect(plain.path).toBe("\\\\.\\pipe\\herdr-core-u-default.sock");
  for (const spelling of ["\\\\.\\PIPE\\Herdr-Core-U-Default.sock", "\\\\.\\pipe\\x\\..\\herdr-core-u-default.sock"]) expect(coreEndpoint(spelling, "win32").key).toBe(plain.key);
});

/** a child that holds the endpoint's lock until it is killed: resolves once it says it holds it */
async function heldElsewhere(endpoint: CoreEndpoint): Promise<{ kill: () => Promise<void> }> {
  const child = Bun.spawn([process.execPath, "-e", `const { takeCoreLock } = await import(${JSON.stringify(join(import.meta.dir, "core-lock.ts"))});\nconsole.log(takeCoreLock(${JSON.stringify(endpoint)}) === null ? "busy" : "held");\nfor await (const _ of Bun.stdin.stream()) {}`], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const kill = async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await child.exited; };
  cleanups.push(kill);
  const reader = child.stdout.getReader();
  let said = "";
  while (!said.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    said += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  expect(said).toBe("held\n");
  return { kill };
}

const endpoint = (name: string): CoreEndpoint => ({ path: name, key: `${name}-${process.pid}-${Math.random()}` });

it("lets one holder have the core's lock at a time, in this process or another, and the next take it once the holder let go or was killed", async () => {
  const here = endpoint("/run/here.sock");
  const release = takeCoreLock(here);
  expect(release).not.toBeNull();
  expect(takeCoreLock(here)).toBeNull();
  release!();
  takeCoreLock(here)!();

  const there = endpoint("/run/there.sock");
  const child = await heldElsewhere(there);
  expect(takeCoreLock(there)).toBeNull();
  await child.kill();
  const after = takeCoreLock(there);
  expect(after).not.toBeNull();
  after!();
}, 30_000);

it.skipIf(!posix)("holds a file lock only in a folder no other account can change, all the way up, and changes no folder's mode", () => {
  // the user's own home, whose folders up to / are this user's or root's and closed to others
  const safe = folder(homedir());
  const key = `k-${process.pid}`;
  const release = userFileLock(join(safe, "locks"), key);
  expect(release).not.toBeNull();
  expect(userFileLock(join(safe, "locks"), key)).toBeNull();
  release!();
  const open = join(safe, "open");
  mkdirSync(open, { mode: 0o700 });
  chmodSync(open, 0o770);
  expect(() => userFileLock(join(open, "locks"), key)).toThrow(CoreLockRefusal);
  expect(existsSync(join(open, "locks"))).toBe(false);
  // the shared temporary folder is writable by every account
  expect(() => userFileLock(join(folder("/tmp"), "locks"), key)).toThrow(CoreLockRefusal);
});

it.skipIf(!posix)("checks every directory leading to a lock, including a link inside another link's target", () => {
  const safe = folder(homedir());
  const shared = join(safe, "shared");
  mkdirSync(shared, { mode: 0o700 });
  symlinkSync("../locks", join(shared, "inner"));
  symlinkSync("shared/inner", join(safe, "outer"));
  const locks = join(safe, "locks");
  mkdirSync(locks, { mode: 0o700 });
  const alias = join(safe, "outer");
  const release = userFileLock(alias, "core");
  expect(release).not.toBeNull();
  try { expect(userFileLock(locks, "core")).toBeNull(); }
  finally { release!(); }
  chmodSync(shared, 0o770);
  expect(() => userFileLock(alias, "other")).toThrow(CoreLockRefusal);
  expect(existsSync(join(locks, "other"))).toBe(false);
});

it.skipIf(!posix)("refuses a macOS ACL grant along the original or followed lock path, but allows a read grant and a deny", () => {
  const safe = folder(homedir());
  const original = join(safe, "original"), target = join(safe, "target");
  mkdirSync(original, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  const alias = join(original, "alias");
  symlinkSync(target, alias);
  const locks = join(alias, "locks");
  const rules = new Map<string, string>();
  const acl: AclReader = {
    darwin: true,
    masks: () => false,
    grantsWrite: at => macAclGrantsWrite(rules.get(at) ?? "", "me"),
  };
  rules.set(original, " 0: group:everyone deny delete\n 1: group:staff allow list,search\n");
  userFileLock(locks, "allowed", acl)!();
  for (const at of [original, alias, target, join(target, "locks")]) {
    rules.set(at, " 0: group:staff inherited allow add_file,delete_child\n");
    expect(() => userFileLock(locks, "blocked", acl)).toThrow(CoreLockRefusal);
    rules.delete(at);
  }
  expect(existsSync(join(locks, "blocked"))).toBe(false);
});

it.skipIf(process.platform !== "darwin")("reads the lock directory's macOS ACL even when its mode excludes group writes", () => {
  const safe = folder(homedir());
  const parent = join(safe, "parent");
  mkdirSync(parent, { mode: 0o700 });
  const locks = join(parent, "locks");
  userFileLock(locks, "before")!();
  expect(Bun.spawnSync(["/bin/chmod", "+a", "everyone allow add_file,delete_child", parent]).exitCode).toBe(0);
  try { expect(() => userFileLock(locks, "after")).toThrow(CoreLockRefusal); }
  finally { Bun.spawnSync(["/bin/chmod", "-N", parent]); }
  expect(existsSync(join(locks, "after"))).toBe(false);
});

it("says which Ovis holds the core and where to open it, or how to go on when its record names none", () => {
  expect(refusalText({ pid: 7, state: "/s", desktop: true, url: "http://[::1]:7420" }, "/run/hc.sock"))
    .toBe("Another Ovis already serves this herdr-core (/run/hc.sock): the Ovis app (pid 7, state folder /s), open at http://[::1]:7420. Close it to serve the core from this one, or open that one");
  expect(refusalText(null, "/run/hc.sock")).toBe("Another Ovis already serves this herdr-core (/run/hc.sock): close it to serve the core from this one, or open that one");
});

it("opens a server listening on a wildcard at loopback, and an IPv6 address in brackets", () => {
  expect([serverUrl("0.0.0.0", 1), serverUrl("::", 2), serverUrl("::1", 3), serverUrl("fd7a::5", 4), serverUrl("127.0.0.1", 5)])
    .toEqual(["http://127.0.0.1:1", "http://127.0.0.1:2", "http://[::1]:3", "http://[fd7a::5]:4", "http://127.0.0.1:5"]);
});

it.skipIf(!posix)("reads the holder's record over the core's socket itself, and names none where no core listens", async () => {
  const dir = folder();
  const socket = join(dir, "hc.sock");
  expect(await readServer(socket)).toBeNull();
  const core = new FakeHcCore();
  core.docs.set(SERVER_DOC, { value: { pid: 9, state: "/s", desktop: false, url: null }, version: 1 });
  const listening = await core.listen(socket);
  cleanups.push(() => listening.close());
  expect(await readServer(socket)).toEqual({ pid: 9, state: "/s", desktop: false, url: null });
});

it("publishes this server's record over one a killed server left, with its URL once it listens, and clears it at the end", async () => {
  const core = new FakeHcCore();
  core.docs.set(SERVER_DOC, { value: { pid: 1, state: "/old", desktop: false, url: "http://127.0.0.1:1" }, version: 3 });
  const record = new ServerRecord(line(core), { pid: 2, state: "/s", desktop: false });
  await record.publish(null);
  await record.publish("http://127.0.0.1:7420");
  expect(parseServer(core.docs.get(SERVER_DOC)?.value)).toEqual({ pid: 2, state: "/s", desktop: false, url: "http://127.0.0.1:7420" });
  await record.clear();
  expect(core.docs.get(SERVER_DOC)?.value).toBeNull();
});

it("writes nothing more, and says nothing, once its server began to clear its record (a start refused or stopping)", async () => {
  const core = new FakeHcCore();
  const record = new ServerRecord(line(core), { pid: 2, state: "/s", desktop: false });
  const warned: unknown[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { warned.push(args); };
  cleanups.push(() => { console.warn = warn; });
  const cleared = record.clear();
  await record.publish("http://127.0.0.1:7420");
  await cleared;
  expect({ record: core.docs.get(SERVER_DOC)?.value ?? null, warned }).toEqual({ record: null, warned: [] });
});

it("leaves a later writer's record when it clears its own", async () => {
  const core = new FakeHcCore();
  const record = new ServerRecord(line(core), { pid: 2, state: "/s", desktop: false });
  await record.publish(null);
  const later = new ServerRecord(line(core), { pid: 3, state: "/t", desktop: false });
  await later.publish(null);
  await record.clear();
  expect(parseServer(core.docs.get(SERVER_DOC)?.value)?.pid).toBe(3);
});
