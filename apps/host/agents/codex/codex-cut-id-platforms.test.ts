/** A cut thread ID on macOS and Windows, each faked on any system. The lines of the tools and the server's command line are recorded from Codex 0.179.0. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as darwin from "../../platform/darwin-process.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import * as restartManager from "../../platform/windows-restart-manager.ts";
import * as processes from "../common/agent-processes.ts";
import { loadedCodexView } from "./codex-display-store.ts";
import * as codexHome from "./codex-home.ts";

const thread = "01a29d88-1555-70c2-afc5-970e569b830e";
const twin = "01a29d88-1555-70c2-afc5-000000000000";
const cut = "01a29d88-1555-70c2-afc5-…";
const TUI = 87791, DAEMON = 87820, OTHER = 12604;
const platform = process.platform;

let home: string;
let socket: string;
let births: Map<number, number>;
/** who has a thread's lock file open, and whether it took the lock */
let locks: { id: string; pid: number; locked?: false }[];
/** happens while the store is read, once */
let meanwhile: (() => void) | undefined;
let looks: number;
let restore: (() => void)[];

const file = (id: string) => join(home, "sessions", "2026", "12", "22", `rollout-2026-12-22T20-34-31-${id}.jsonl`);
const lockFile = (id: string) => join(home, "thread-writer-locks", `${id}.lock`);
const pretend = (name: NodeJS.Platform) => Object.defineProperty(process, "platform", { value: name });

async function shown(item: string): Promise<string | null> {
  looks = 0;
  const pane = { pane_id: "t1", cwd: home, agent: "codex", agent_status: "idle" } as HerdrPane;
  const view = await loadedCodexView(home, { status: { focus: "single", main: item }, pane, hint: undefined, writers: null }, TUI);
  return view?.path ?? null;
}

beforeEach(() => {
  // a socket's path has about 100 bytes, which macOS's own temporary folder nearly fills
  home = realpathSync(mkdtempSync(join(platform === "darwin" ? "/tmp" : tmpdir(), "ovis-cut-")));
  mkdirSync(join(home, "sessions", "2026", "12", "22"), { recursive: true });
  for (const folder of ["thread-writer-locks", "app-server-control"]) mkdirSync(join(home, folder));
  socket = join(home, "app-server-control", "app-server-control.sock");
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, source TEXT, thread_source TEXT, agent_role TEXT, archived INTEGER)");
  db.query("INSERT INTO threads VALUES (?, ?, 'vscode', 'user', NULL, 0)").run(thread, file(thread));
  db.close();
  writeFileSync(file(thread), JSON.stringify({ type: "session_meta", payload: { id: thread, session_id: thread, cwd: home, source: "vscode", thread_source: "user" } }) + "\n");
  writeFileSync(lockFile(thread), "");
  births = new Map([[TUI, 1000], [DAEMON, 2000], [OTHER, 3000]]);
  locks = [{ id: thread, pid: DAEMON }];
  meanwhile = undefined;
  const open = codexHome.openCodexStore;
  const store = spyOn(codexHome, "openCodexStore").mockImplementation(folder => {
    const opened = open(folder);
    meanwhile?.();
    meanwhile = undefined;
    return opened;
  });
  restore = [() => { store.mockRestore(); pretend(platform); }];
});

afterEach(() => {
  for (const undo of restore) undo();
  rmSync(home, { recursive: true, force: true });
});

const lockCases: [string, () => void, boolean, boolean][] = [
  ["the TUI's own lock needs no server", () => { locks = [{ id: thread, pid: TUI }]; }, true, true],
  ["another Codex that is not this home's server", () => { locks = [{ id: thread, pid: OTHER }]; }, true, false],
  ["two processes with the lock file", () => { locks.push({ id: thread, pid: OTHER }); }, false, false],
  ["nobody has the lock", () => { locks = []; }, false, false],
  ["another thread starts with it", () => { writeFileSync(lockFile(twin), ""); locks.push({ id: twin, pid: DAEMON }); }, true, false],
];
const secondLook: [string, () => void][] = [
  ["the thread was closed", () => { locks = []; }],
  ["another process has it", () => { locks = [{ id: thread, pid: TUI }]; }],
  ["another process with that number has it", () => { births.set(DAEMON, 2001); }],
  ["it was closed and opened again", () => {
    const before = statSync(lockFile(thread)).ctimeMs;
    do { rmSync(lockFile(thread)); writeFileSync(lockFile(thread), ""); } while (statSync(lockFile(thread)).ctimeMs === before);
  }],
];

describe.skipIf(platform === "win32")("on macOS", () => {
  let listening: { stop: (close: boolean) => void };
  /** every unix socket: `bound` ones have a vnode, and an accepted one carries its listener's path */
  let sockets: { address: string; pid: number; path: string; bound: boolean }[];
  let failing: string | undefined;

  function printed(command: string[]): { text: string; code: number } {
    const [tool] = command;
    if (failing && command.includes(failing)) return { text: "", code: 1 };
    const only = command.includes("-p") ? command[command.indexOf("-p") + 1]!.split(",").map(Number) : null;
    if (tool === "/bin/ps") return { text: only!.map(pid => `${pid} /opt/codex app-server --listen unix://\n`).join(""), code: 0 };
    if (tool === "/usr/sbin/netstat") {
      const row = (address: string, vnode: string, path: string) => `${address.padStart(16)} stream      0      0 ${vnode.padStart(16)}                0                0                0 ${path}\n`;
      return { code: 0, text: "Active LOCAL (UNIX) domain sockets\nAddress          Type   Recv-Q Send-Q            Inode             Conn             Refs          Nextref Addr\n"
        + "76aad1c7ad7e1cd5 dgram       0      0                0 3cd0d5d5cd1a4d40 3cd0d5d5cd1a4d40                0\n"
        + sockets.map(({ address, bound, path }) => row(address, bound ? "3bdab5f22f814260" : "0", path)).join("") };
    }
    if (command.includes("-U")) {
      const own = sockets.filter(({ pid }) => only!.includes(pid));
      const text = own.map(({ address, path }, at) => `f${32 + at}\nd0x${address}\nn${path}\n`).join("");
      return { text: `p${only![0]}\nf7\nd0xdcc5c38921f50d1f\nn->0xcdc807755f122f00\n${text}`, code: 0 };
    }
    const held = locks.filter(({ pid }) => !only || only.includes(pid));
    looks++;
    // lsof answers 1 for +d even when it lists what it found
    return { code: 1, text: held.map(({ id, pid, locked }, at) => `p${pid}\nf${42 + at}\nG${locked === false ? "0x3" : "0x4003"};0x2\nn${lockFile(id)}\n`).join("") };
  }

  beforeEach(() => {
    listening = Bun.listen({ unix: socket, socket: { data() {} } });
    sockets = [
      { address: "47beabfd93b87959", pid: DAEMON, path: socket, bound: false },
      { address: "6dcdc029a24e225a", pid: DAEMON, path: socket, bound: true },
      { address: "86f4d9949f82a5", pid: OTHER, path: "/private/tmp/codex-daemon-501/840d1876", bound: true },
    ];
    failing = undefined;
    const spawned = spyOn(Bun, "spawn").mockImplementation(((command: string[]) => {
      const { text, code } = printed(command);
      return { stdout: new Response(text).body, exited: Promise.resolve(code), kill() {} };
    }) as unknown as typeof Bun.spawn);
    const born = spyOn(darwin, "darwinStartTime").mockImplementation(pid => births.has(pid) ? BigInt(births.get(pid)!) * 1000n : null);
    restore.unshift(() => { spawned.mockRestore(); born.mockRestore(); listening.stop(true); });
    pretend("darwin");
  });

  it("finds the thread its home's server holds, by a cut ID as by a whole one", async () => {
    expect(await shown(thread)).toBe(file(thread));
    expect(await shown(cut)).toBe(file(thread));
    expect(looks, "the locks are looked at again after the store").toBe(2);
    expect(await shown(thread.slice(0, 17) + "…")).toBeNull();
  });

  it.each(lockCases)("%s", async (_name, arrange, whole, start) => {
    arrange();
    expect(await shown(thread) !== null).toBe(whole);
    expect(await shown(cut) !== null).toBe(start);
  });

  it("does not take a process that only opened the lock file for its holder", async () => {
    locks = [{ id: thread, pid: DAEMON }, { id: thread, pid: OTHER, locked: false }];
    expect(await shown(cut)).toBe(file(thread));
    locks = [{ id: thread, pid: DAEMON, locked: false }];
    expect(await shown(cut)).toBeNull();
    expect(await shown(thread)).toBeNull();
  });

  it.each([
    ["only a connection from the listener", () => { sockets = sockets.filter(({ bound, pid }) => !bound || pid === OTHER); }],
    ["the listener is another process's", () => { sockets[1]!.pid = OTHER; }],
    ["two listeners at one path", () => { sockets.push({ address: "1111", pid: OTHER, path: socket, bound: true }); }],
    ["it listens somewhere else", () => { sockets[1]!.path = socket + ".old"; }],
    ["no socket file", () => { listening.stop(true); rmSync(socket, { force: true }); }],
    ["netstat fails", () => { failing = "/usr/sbin/netstat"; }],
    ["lsof cannot read the server", () => { failing = "-U"; }],
  ] as const)("refuses a cut ID, not a whole one: %s", async (_name, arrange) => {
    arrange();
    expect(await shown(cut)).toBeNull();
    expect(await shown(thread)).toBe(file(thread));
  });

  it.each(secondLook)("looks again after the store was read: %s", async (_name, change) => {
    for (const item of [thread, cut]) {
      births.set(DAEMON, 2000);
      locks = [{ id: thread, pid: DAEMON }];
      meanwhile = change;
      expect(await shown(item), item).toBeNull();
    }
  });

  it("refuses a cut ID when its server listens on another socket by the second look", async () => {
    meanwhile = () => { sockets[1]!.address = "6dcdc029a24e225b"; };
    expect(await shown(cut)).toBeNull();
    expect(await shown(cut)).toBe(file(thread));
  });
});

describe("on Windows", () => {
  let commandLines: Map<number, string>;

  beforeEach(() => {
    writeFileSync(socket, "");
    commandLines = new Map([[TUI, "codex.exe"], [DAEMON, String.raw`"\\?\C:\Users\me\.codex\packages\app-server-daemon\releases\0.179.0-x86_64-pc-windows-msvc\bin\codex.exe" app-server --listen unix:// --analytics-default-enabled --managed-daemon`], [OTHER, "codex.exe app-server"]]);
    const filetime = (pid: number) => BigInt(births.get(pid)! + 11_644_473_600_000) * 10_000n;
    const users = spyOn(restartManager, "windowsFileUsers").mockImplementation(paths => {
      looks++;
      return locks.filter(({ id }) => paths.includes(lockFile(id))).map(({ pid }) => ({ pid, started: filetime(pid) }));
    });
    const table = spyOn(processes, "recentProcessTable").mockImplementation(async () => [...commandLines].map(([pid, commandLine]): ProcessRow =>
      ({ pid, parent: 1, path: "C:\\codex\\codex.exe", commandLine, started: births.get(pid)! })));
    restore.unshift(() => { users.mockRestore(); table.mockRestore(); });
    pretend("win32");
  });

  it("finds the thread its home's server has, by a cut ID as by a whole one", async () => {
    expect(await shown(thread)).toBe(file(thread));
    expect(await shown(cut)).toBe(file(thread));
    expect(looks, "the locks are looked at again after the store").toBe(2);
    expect(await shown(thread.slice(0, 17) + "…")).toBeNull();
  });

  it.each(lockCases)("%s", async (_name, arrange, whole, start) => {
    arrange();
    expect(await shown(thread) !== null).toBe(whole);
    expect(await shown(cut) !== null).toBe(start);
  });

  it.each([
    ["a server for another program's pipes", () => { commandLines.set(DAEMON, "codex.exe app-server"); }],
    ["a server on a socket of its own", () => { commandLines.set(DAEMON, "codex.exe app-server --listen unix:///C:/other.sock"); }],
    ["a server on a port", () => { commandLines.set(DAEMON, "codex.exe app-server --listen ws://127.0.0.1:4500"); }],
    ["another TUI", () => { commandLines.set(DAEMON, "codex.exe resume --last"); }],
    ["the words in another TUI's prompt", () => { commandLines.set(DAEMON, 'codex.exe -- "app-server --listen unix://"'); }],
    ["no control socket", () => { rmSync(socket); }],
  ] as const)("refuses a cut ID, not a whole one: %s", async (_name, arrange) => {
    arrange();
    expect(await shown(cut)).toBeNull();
    expect(await shown(thread)).toBe(file(thread));
  });

  it.each(secondLook)("looks again after the store was read: %s", async (_name, change) => {
    for (const item of [thread, cut]) {
      births.set(DAEMON, 2000);
      locks = [{ id: thread, pid: DAEMON }];
      meanwhile = change;
      expect(await shown(item), item).toBeNull();
    }
  });
});
