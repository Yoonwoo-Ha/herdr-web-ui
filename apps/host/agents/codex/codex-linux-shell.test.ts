import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paneCodexHomePlaced } from "./codex.ts";
import { linuxShellCodex, type LinuxProcReader } from "../../herdr-core/codex-startup.ts";
import { codexProcessesOf } from "./codex-processes.ts";

interface FakeProcEntry {
  pid: number;
  name: string;
  state?: string;
  parent: number;
  group: number;
  session: number;
  tty: number;
  front: number;
  birth: number;
  cmdline?: string | undefined;
  children?: number[];
}

function statLine(entry: FakeProcEntry): string {
  const state = entry.state ?? "S";
  return `${entry.pid} (${entry.name}) ${state} ${entry.parent} ${entry.group} ${entry.session} ${entry.tty} ${entry.front} ${"0 ".repeat(13)}${entry.birth} 0`;
}

function makeFakeProc(entries: FakeProcEntry[]): {
  files: Map<string, string>;
  dirs: Map<string, string[]>;
  proc: LinuxProcReader;
  reads: string[];
} {
  const files = new Map<string, string>();
  const dirs = new Map<string, string[]>();
  const reads: string[] = [];
  for (const entry of entries) {
    files.set(`/proc/${entry.pid}/stat`, statLine(entry));
    if (entry.cmdline !== undefined) files.set(`/proc/${entry.pid}/cmdline`, entry.cmdline);
    dirs.set(`/proc/${entry.pid}/task`, [String(entry.pid)]);
    files.set(`/proc/${entry.pid}/task/${entry.pid}/children`, (entry.children ?? []).join(" "));
  }
  const proc: LinuxProcReader = {
    readFile(path: string): string {
      reads.push(path);
      const value = files.get(path);
      if (value === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return value;
    },
    readdir(path: string): string[] {
      reads.push(path);
      const value = dirs.get(path);
      if (value === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
      return value;
    },
  };
  return { files, dirs, proc, reads };
}

describe("linuxShellCodex and codexProcessesOf Linux shell_pid fallback", () => {
  it("resolves Case A: shell_pid itself is a directly launched Codex executable", async () => {
    const { proc } = makeFakeProc([
      { pid: 400, name: "codex", parent: 1, group: 400, session: 400, tty: 34817, front: 400, birth: 1000, cmdline: "/usr/local/bin/codex\0--no-alt-screen\0" },
    ]);
    const info = {
      pane_id: "direct-pane",
      shell_pid: 400,
      foreground_process_group_id: null,
      foreground_processes: [],
    };
    const resolved = await codexProcessesOf("direct-pane", info, "linux", async () => [], proc);
    expect(resolved).toEqual({
      list: [{ pid: 400, argv: ["/usr/local/bin/codex", "--no-alt-screen"] }],
      key: "400",
    });
  });

  it("resolves Case A for npm-installed node codex.js launched directly", async () => {
    const { proc } = makeFakeProc([
      { pid: 401, name: "node", parent: 1, group: 401, session: 401, tty: 34817, front: 401, birth: 1000, cmdline: "/usr/bin/node\0/opt/codex/bin/codex.js\0resume\0abc\0" },
    ]);
    const info = { pane_id: "direct-node", shell_pid: 401, foreground_process_group_id: null, foreground_processes: [] };
    expect(await codexProcessesOf("direct-node", info, "linux", async () => [], proc)).toEqual({
      list: [{ pid: 401, argv: ["/usr/bin/node", "/opt/codex/bin/codex.js", "resume", "abc"] }],
      key: "401",
    });
  });

  it("resolves Case B1: shell_pid is a shell whose foreground process group leader is Codex", async () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "my (bash)", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1050, cmdline: "/usr/bin/codex\0" },
    ]);
    const info = {
      pane_id: "shell-pane",
      shell_pid: 100,
      foreground_process_group_id: null,
      foreground_processes: [],
    };
    expect(await codexProcessesOf("shell-pane", info, "linux", async () => [], proc)).toEqual({
      list: [{ pid: 200, argv: ["/usr/bin/codex"] }],
      key: "200",
    });
  });

  it("resolves Case B2: shell_pid has a foreground wrapper whose unique child in tpgid is Codex", async () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "zsh", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/zsh\0", children: [200, 300] },
      { pid: 200, name: "node", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "node\0/usr/local/bin/continues\0", children: [201] },
      { pid: 201, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/usr/local/bin/codex\0" },
      // Background Codex in another process group must be ignored.
      { pid: 300, name: "codex", parent: 100, group: 300, session: 100, tty: 34817, front: 200, birth: 1015, cmdline: "/usr/local/bin/codex\0" },
    ]);
    const info = { pane_id: "wrapper-pane", shell_pid: 100, foreground_process_group_id: null, foreground_processes: [] };
    expect(await codexProcessesOf("wrapper-pane", info, "linux", async () => [], proc)).toEqual({
      list: [{ pid: 201, argv: ["/usr/local/bin/codex"] }],
      key: "201",
    });
  });

  it("resolves Case B2 when the tpgid leader exited and a unique direct shell child in tpgid is Codex", () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [201] },
      { pid: 201, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/usr/local/bin/codex\0" },
    ]);
    expect(linuxShellCodex(100, proc)).toEqual([{ pid: 201, argv: ["/usr/local/bin/codex"] }]);
  });

  it("does not treat an npm launcher + its native Codex child as ambiguous in Case B2", () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "sh", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "/bin/sh\0run.sh\0", children: [201] },
      { pid: 201, name: "node", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "node\0/opt/codex/bin/codex.js\0", children: [202] },
      { pid: 202, name: "codex", parent: 201, group: 200, session: 100, tty: 34817, front: 200, birth: 1030, cmdline: "/opt/codex/vendor/codex\0" },
    ]);
    expect(linuxShellCodex(100, proc)).toEqual([{ pid: 201, argv: ["node", "/opt/codex/bin/codex.js"] }]);
  });

  it("preserves the npm launcher + native Codex child case when the launcher itself leads tpgid or is shell_pid", () => {
    const { proc: shellProc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "node", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "node\0/opt/codex/bin/codex.js\0", children: [201] },
      { pid: 201, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/opt/codex/vendor/codex\0" },
    ]);
    expect(linuxShellCodex(100, shellProc)).toEqual([{ pid: 200, argv: ["node", "/opt/codex/bin/codex.js"] }]);

    const { proc: directProc } = makeFakeProc([
      { pid: 400, name: "node", parent: 1, group: 400, session: 400, tty: 34817, front: 400, birth: 1000, cmdline: "node\0/opt/codex/bin/codex.js\0", children: [401] },
      { pid: 401, name: "codex", parent: 400, group: 400, session: 400, tty: 34817, front: 400, birth: 1010, cmdline: "/opt/codex/vendor/codex\0" },
    ]);
    expect(linuxShellCodex(400, directProc)).toEqual([{ pid: 400, argv: ["node", "/opt/codex/bin/codex.js"] }]);
  });

  it("ignores a Codex app-server helper child in tpgid under a Codex leader", () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "/usr/bin/codex\0--remote\0unix:///tmp/c.sock\0", children: [201] },
      { pid: 201, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/usr/bin/codex\0app-server\0--listen\0unix:///tmp/c.sock\0" },
    ]);
    expect(linuxShellCodex(100, proc)).toEqual([{ pid: 200, argv: ["/usr/bin/codex", "--remote", "unix:///tmp/c.sock"] }]);
  });

  it("fails closed when Codex itself leads an ambiguous foreground group", () => {
    // Two independent Codex siblings in the same foreground group (e.g. pipeline `codex | codex`).
    const { proc: siblingProc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200, 201] },
      { pid: 200, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "/usr/bin/codex\0" },
      { pid: 201, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1015, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(linuxShellCodex(100, siblingProc)).toEqual([]);

    // Native Codex leader with another independent native Codex child in tpgid.
    const { proc: nestedNativeProc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "/usr/bin/codex\0", children: [201] },
      { pid: 201, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(linuxShellCodex(100, nestedNativeProc)).toEqual([]);

    // npm launcher leader alongside an unrelated sibling native Codex (not its child).
    const { proc: unrelatedSiblingProc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200, 201] },
      { pid: 200, name: "node", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "node\0/opt/codex/bin/codex.js\0" },
      { pid: 201, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1015, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(linuxShellCodex(100, unrelatedSiblingProc)).toEqual([]);

    // npm launcher leader with two native Codex children.
    const { proc: twoNativeChildrenProc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "node", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "node\0/opt/codex/bin/codex.js\0", children: [201, 202] },
      { pid: 201, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/opt/codex/vendor/codex\0" },
      { pid: 202, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1025, cmdline: "/opt/codex/vendor/codex\0" },
    ]);
    expect(linuxShellCodex(100, twoNativeChildrenProc)).toEqual([]);

    // Direct launch (Case A) with a second independent native Codex in tpgid.
    const { proc: directAmbiguousProc } = makeFakeProc([
      { pid: 400, name: "codex", parent: 1, group: 400, session: 400, tty: 34817, front: 400, birth: 1000, cmdline: "/usr/bin/codex\0", children: [401] },
      { pid: 401, name: "codex", parent: 400, group: 400, session: 400, tty: 34817, front: 400, birth: 1010, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(linuxShellCodex(400, directAmbiguousProc)).toEqual([]);
  });

  it("fails closed when the shell is at its prompt, even if a background Codex exists", () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 100, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "codex", parent: 100, group: 200, session: 100, tty: 34817, front: 100, birth: 1050, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(linuxShellCodex(100, proc)).toEqual([]);
  });

  it("fails closed on non-Codex foreground child", () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "vim", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1050, cmdline: "/usr/bin/vim\0README.md\0" },
    ]);
    expect(linuxShellCodex(100, proc)).toEqual([]);
  });

  it("fails closed when two Codex processes share the foreground process group", () => {
    const { proc } = makeFakeProc([
      { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
      { pid: 200, name: "sh", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "/bin/sh\0dual.sh\0", children: [201, 202] },
      { pid: 201, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/usr/bin/codex\0" },
      { pid: 202, name: "codex", parent: 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1025, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(linuxShellCodex(100, proc)).toEqual([]);
  });

  it.each([
    "no tty",
    "other tty",
    "owner not session leader",
    "other session",
    "stale start time",
    "wrong group",
    "wrong front",
    "zombie leader",
    "empty cmdline",
    "missing cmdline",
    "unreadable stat",
    "wrong child parent",
    "unreadable children",
    "candidate birth changed",
    "shell tpgid changed",
  ] as const)("fails closed on invalid or unstable procfs state: %s", (reason) => {
    const base: FakeProcEntry[] = reason === "wrong child parent" || reason === "unreadable children"
      ? [
        { pid: 100, name: "bash", parent: 1, group: 100, session: 100, tty: 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
        { pid: 200, name: "sh", parent: 100, group: 200, session: 100, tty: 34817, front: 200, birth: 1010, cmdline: "/bin/sh\0run.sh\0", children: [201] },
        { pid: 201, name: "codex", parent: reason === "wrong child parent" ? 999 : 200, group: 200, session: 100, tty: 34817, front: 200, birth: 1020, cmdline: "/usr/bin/codex\0" },
      ]
      : [
        { pid: 100, name: "bash", parent: 1, group: 100, session: reason === "owner not session leader" ? 99 : 100, tty: reason === "no tty" ? 0 : 34817, front: 200, birth: 1000, cmdline: "/bin/bash\0", children: [200] },
        {
          pid: 200,
          name: "codex",
          state: reason === "zombie leader" ? "Z" : "S",
          parent: 100,
          group: reason === "wrong group" ? 201 : 200,
          session: reason === "other session" ? 101 : 100,
          tty: reason === "other tty" ? 34818 : 34817,
          front: reason === "wrong front" ? 201 : 200,
          birth: reason === "stale start time" ? 999 : 1050,
          cmdline: reason === "empty cmdline" ? "" : reason === "missing cmdline" ? undefined : "/usr/bin/codex\0",
        },
      ];
    const { files, dirs, proc } = makeFakeProc(base);
    if (reason === "unreadable stat") files.delete("/proc/100/stat");
    if (reason === "unreadable children") dirs.delete("/proc/200/task");
    const wrapped: LinuxProcReader = {
      readFile(path: string): string {
        if (path === "/proc/200/cmdline") {
          if (reason === "candidate birth changed") {
            files.set("/proc/200/stat", statLine({ ...base[1]!, birth: 1099 }));
          }
          if (reason === "shell tpgid changed") {
            files.set("/proc/100/stat", statLine({ ...base[0]!, front: 100 }));
          }
        }
        return proc.readFile(path);
      },
      readdir: (path) => proc.readdir(path),
    };
    expect(linuxShellCodex(100, wrapped)).toEqual([]);
  });

  it("never reads local procfs when other_machine is true, foreground_processes is non-empty, or platform is non-linux", async () => {
    const { proc, reads } = makeFakeProc([
      { pid: 400, name: "codex", parent: 1, group: 400, session: 400, tty: 34817, front: 400, birth: 1000, cmdline: "/usr/bin/codex\0" },
    ]);
    expect(await codexProcessesOf("remote", {
      pane_id: "remote",
      other_machine: true,
      shell_pid: 400,
      foreground_process_group_id: null,
      foreground_processes: [],
    }, "linux", async () => [], proc)).toEqual({ list: [], key: "" });

    expect(await codexProcessesOf("non-empty-fg", {
      pane_id: "non-empty-fg",
      shell_pid: 400,
      foreground_process_group_id: 100,
      foreground_processes: [{ pid: 100, name: "bash", argv: ["/bin/bash"] }],
    }, "linux", async () => [], proc)).toEqual({ list: [], key: "" });

    expect(await codexProcessesOf("mac-pane", {
      pane_id: "mac-pane",
      shell_pid: 400,
      foreground_process_group_id: null,
      foreground_processes: [],
    }, "darwin", async () => [], proc)).toEqual({ list: [], key: "" });

    expect(reads).toEqual([]);
  });
});

const spawned: ReturnType<typeof Bun.spawn>[] = [];
const dirsToClean: string[] = [];

afterEach(async () => {
  for (const child of spawned.splice(0)) {
    child.kill();
    await child.exited;
  }
  for (const dir of dirsToClean.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function firstLine(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
  return text.trim();
}

describe.skipIf(process.platform !== "linux")("Linux shell_pid fallback on real PTY processes", () => {
  it("resolves a directly launched hidden Codex when foreground_processes is empty (Case A)", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-codex-linux-direct-"));
    dirsToClean.push(root);
    const home = join(root, "codex-home");
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "state_5.sqlite"), "");
    const codexArgv0 = join(root, "codex");

    const harness = Bun.spawn(["python3", "-u", "-c", [
      "import os, pty, signal, sys",
      "pid, master = pty.fork()",
      "if pid == 0:",
      "    code = '; '.join([",
      "        'import ctypes, fcntl, os, sys',",
      "        'db = open(sys.argv[1], \"r+\")',",
      "        'fcntl.lockf(db, fcntl.LOCK_SH, 510, 1073741826)',",
      "        'assert ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) == 0',",
      "        'os.write(1, b\"READY\\\\n\")',",
      "        'sys.stdin.read()',",
      "    ])",
      "    os.execv(sys.executable, [sys.argv[1], '-u', '-c', code, sys.argv[2]])",
      "buf = b''",
      "while b'READY' not in buf:",
      "    buf += os.read(master, 4096)",
      "print(pid, flush=True)",
      "try:",
      "    sys.stdin.read()",
      "finally:",
      "    try: os.kill(pid, signal.SIGKILL)",
      "    except OSError: pass",
    ].join("\n"), codexArgv0, join(home, "state_5.sqlite")], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    spawned.push(harness);

    const directPid = Number(await firstLine(harness.stdout));
    expect(Number.isSafeInteger(directPid) && directPid > 1).toBe(true);

    const processInfo = {
      pane_id: "linux-direct-codex",
      shell_pid: directPid,
      foreground_process_group_id: null,
      foreground_processes: [],
    };
    const resolved = await codexProcessesOf("linux-direct-codex", processInfo);
    expect(resolved.list.map((entry) => entry.pid)).toEqual([directPid]);
    expect(resolved.list[0]?.argv?.[0]).toBe(codexArgv0);
    expect(resolved.key).toBe(String(directPid));

    if (process.getuid?.() !== 0) {
      const prevHome = process.env["CODEX_HOME"];
      process.env["CODEX_HOME"] = home;
      try {
        expect(await paneCodexHomePlaced("linux-direct-codex", undefined, processInfo)).toEqual({ home, placed: true });
      } finally {
        if (prevHome === undefined) delete process.env["CODEX_HOME"];
        else process.env["CODEX_HOME"] = prevHome;
      }
    }
  });

  it("resolves a shell-launched hidden Codex in the terminal foreground process group (Case B)", async () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-codex-linux-shell-"));
    dirsToClean.push(root);
    const codexArgv0 = join(root, "codex");

    const harness = Bun.spawn(["python3", "-u", "-c", [
      "import os, pty, signal, sys",
      "shell_pid, master = pty.fork()",
      "if shell_pid == 0:",
      "    signal.signal(signal.SIGTTOU, signal.SIG_IGN)",
      "    child = os.fork()",
      "    if child == 0:",
      "        os.setpgid(0, 0)",
      "        os.tcsetpgrp(0, os.getpid())",
      "        code = '; '.join([",
      "            'import ctypes, os, sys',",
      "            'assert ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) == 0',",
      "            'os.write(1, f\"READY {os.getpid()}\\\\n\".encode())',",
      "            'sys.stdin.read()',",
      "        ])",
      "        os.execv(sys.executable, [sys.argv[1], '-u', '-c', code])",
      "    os.waitpid(child, 0)",
      "    os._exit(0)",
      "buf = b''",
      "while b'\\n' not in buf:",
      "    buf += os.read(master, 4096)",
      "line = buf.decode().strip()",
      "codex_pid = int(line.split()[-1])",
      "print(f'{shell_pid} {codex_pid}', flush=True)",
      "try:",
      "    sys.stdin.read()",
      "finally:",
      "    for p in (codex_pid, shell_pid):",
      "        try: os.kill(p, signal.SIGKILL)",
      "        except OSError: pass",
    ].join("\n"), codexArgv0], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    spawned.push(harness);

    const [shellPid, codexPid] = (await firstLine(harness.stdout)).split(" ").map(Number);
    expect(Number.isSafeInteger(shellPid) && shellPid! > 1).toBe(true);
    expect(Number.isSafeInteger(codexPid) && codexPid! > 1).toBe(true);

    const processInfo = {
      pane_id: "linux-shell-codex",
      shell_pid: shellPid!,
      foreground_process_group_id: null,
      foreground_processes: [],
    };
    const resolved = await codexProcessesOf("linux-shell-codex", processInfo);
    expect(resolved.list.map((entry) => entry.pid)).toEqual([codexPid!]);
    expect(resolved.list[0]?.argv?.[0]).toBe(codexArgv0);
    expect(resolved.key).toBe(String(codexPid!));
  });
});
