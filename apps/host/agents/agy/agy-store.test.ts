import { expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import {
  agyFreshSession,
  agyPaneProcess,
  isAgyProcessName,
  resolveAgyStore,
  windowsShellAgy,
} from "./agy-store.ts";
import { darwinLocks, processIdentity } from "./agy-presence.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import * as herdr from "../../herdr/client.ts";
import { ODD_NAME, procFiles, statLine } from "../../platform/linux-process.fake.ts";
import { holdForLife } from "../../platform/owner-guard.ts";

it("ignores unnamed macOS NPOLICY descriptors but rejects unnamed files", async () => {
  const records = ["p42", "3\ntNPOLICY\nn"];
  expect(await darwinLocks(42, async () => records)).toEqual([]);
  expect(await darwinLocks(42, async () => [...records, "4\ntREG\nn"])).toBeNull();
  expect(await darwinLocks(42, async () => ["p42", "3\nn"])).toBeNull();
});

it("recognizes the agent's process name as herdr reports it on this platform", () => {
  const win32 = process.platform === "win32";
  expect(isAgyProcessName(win32 ? "agy.exe" : "agy")).toBe(true);
  expect(isAgyProcessName("agy")).toBe(true);
  expect(isAgyProcessName("agyx")).toBe(false);
  expect(isAgyProcessName("bun")).toBe(false);
  expect(isAgyProcessName(undefined)).toBe(false);
  expect(isAgyProcessName("/usr/local/bin/agy")).toBe(win32);
});

it("recognizes the exact Antigravity foreground process alias on macOS and Linux, not on Windows", () => {
  for (const platform of ["darwin", "linux"] as const) {
    expect(isAgyProcessName("antigravity", platform)).toBe(true);
    expect(isAgyProcessName("agy", platform)).toBe(true);
    for (const name of ["Antigravity", "antigravity-helper", "antigravity.exe", "/Applications/Antigravity"]) {
      expect(isAgyProcessName(name, platform)).toBe(false);
    }
  }
  expect(isAgyProcessName("antigravity", "win32")).toBe(false);
  expect(isAgyProcessName("agy.exe", "win32")).toBe(true);
});

function processInfoAnswers() {
  type Answer = () => herdr.ProcessInfo | Promise<herdr.ProcessInfo>;
  let queue: Answer[] = [];
  let asked = 0;
  const names = (pids: number[], argv = ["agy"], name = "agy"): Answer => () => ({ pane_id: "agy-pane", foreground_processes: pids.map((pid) => ({ pid, name, argv })) });
  const spy = spyOn(herdr, "paneProcessInfo").mockImplementation(async () => {
    asked += 1;
    const answer = queue.shift();
    if (!answer) throw new Error("fixture: herdr was asked more often than it answers");
    return await answer();
  });
  return { names, answers: (...next: Answer[]) => { queue = next; asked = 0; }, asked: () => asked, restore: () => spy.mockRestore() };
}

const UNUSED_START_SCREEN = [
  "       ▄▀▀▄         Antigravity CLI 1.4.4",
  "      ▀▀▀▀▀▀        user@example.test (Demo plan    )",
  "     ▀▀▀▀▀▀▀▀       Gemini 3.8 Flash (High)",
  "    ▄▀▀     ▀▀▄      /tmp/project",
  "   ▄▀▀       ▀▀▄",
  "",
  " ────────────────────────────────────────",
  " >",
  " ────────────────────────────────────────",
  " ? for shortcuts   Gemini 3.8 Flash · high",
].join("\n");

function standInAgy(first: string | null, next: string) {
  const script = `
    const { holdForLife } = require('./apps/host/platform/owner-guard.ts');
    let release = process.env.AGY_LOCK ? holdForLife(process.env.AGY_LOCK, 'exclusive') : null;
    process.stdout.write('up\\n');
    process.stdin.on('data', () => {
      release?.();
      release = holdForLife(process.env.AGY_NEXT_LOCK, 'exclusive');
      process.stdout.write('moved\\n');
    });`;
  const child = Bun.spawn([process.execPath, "-e", script], {
    stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, AGY_LOCK: first ?? "", AGY_NEXT_LOCK: next },
  });
  const said = child.stdout.getReader();
  const says = async (): Promise<string> => new TextDecoder().decode((await said.read()).value);
  return {
    child, says,
    take: async (): Promise<string> => {
      await child.stdin.write("next\n");
      await child.stdin.flush();
      return says();
    },
  };
}

it.skipIf(process.platform === "win32")("answers a store only while the pane still names the process whose locks it reads", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "herdr-agy-recheck-")));
  const session = "00000000-0000-4000-8000-000000000001";
  const next = "00000000-0000-4000-8000-000000000002";
  const lock = (id: string) => join(root, "presence", `${id}.lock`);
  const transcript = (id: string) => join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(join(root, "presence"));
  for (const id of [session, next]) writeFileSync(lock(id), "");
  const { child: agy, says, take } = standInAgy(lock(session), lock(next));
  const pane = { pane_id: "agy-pane", agent: "agy" } as HerdrPane;
  const { names, answers, asked, restore } = processInfoAnswers();
  try {
    expect(await says()).toBe("up\n");
    answers(names([agy.pid]), names([agy.pid]));
    expect(await resolveAgyStore(pane)).toMatchObject({ root, session, pid: agy.pid, path: transcript(session) });
    expect(asked()).toBe(2);
    {
      // Report the foreground name Antigravity's package runs under (macOS and Linux) while the stand-in holds a real lock.
      const alias = names([agy.pid], ["agy"], "antigravity");
      answers(alias, alias);
      expect(await resolveAgyStore(pane)).toMatchObject({ session, pid: agy.pid, path: transcript(session) });
      expect(asked()).toBe(2);
      answers(async () => {
        const info = await alias();
        return { ...info, foreground_processes: [...(info.foreground_processes ?? []), { pid: process.pid, name: "agy", argv: ["agy"] }] };
      });
      expect(await resolveAgyStore(pane)).toBeNull();
      expect(asked()).toBe(1);
    }
    for (const now of [[process.pid], [agy.pid, process.pid], []]) {
      answers(names([agy.pid]), names(now));
      expect(await resolveAgyStore(pane)).toBeNull();
      expect(asked()).toBe(2);
    }
    for (const first of [[], [agy.pid, process.pid]]) {
      answers(names(first));
      expect(await resolveAgyStore(pane)).toBeNull();
      expect(asked()).toBe(1);
    }
    answers(names([agy.pid], ["agy", "--continue"]));
    expect(await agyFreshSession(pane, UNUSED_START_SCREEN)).toBeNull();
    expect(asked()).toBe(1);
    answers(names([process.pid]), names([process.pid]));
    expect(await resolveAgyStore(pane)).toBeNull();
    expect(asked()).toBe(2);
    answers(names([agy.pid]), names([agy.pid]));
    expect(await agyFreshSession(pane, UNUSED_START_SCREEN)).toBeNull();
    expect(asked()).toBe(2);
    let moved = "";
    answers(names([agy.pid]), async () => {
      moved = await take();
      return names([agy.pid])();
    });
    expect(await resolveAgyStore(pane)).toMatchObject({ root, session: next, pid: agy.pid, path: transcript(next) });
    expect(moved).toBe("moved\n");
    expect(asked()).toBe(2);
    answers(names([agy.pid]), async () => {
      agy.kill();
      await agy.exited;
      return names([agy.pid])();
    });
    expect(await resolveAgyStore(pane)).toBeNull();
    expect(asked()).toBe(2);
    expect(agy.killed).toBe(true);
    answers(names([agy.pid]));
    expect(await resolveAgyStore(pane)).toBeNull();
    expect(asked()).toBe(1);
  } finally {
    restore();
    agy.kill();
    await agy.exited;
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "linux")("does not greet Agy while its deleted presence lock is still open", async () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-agy-deleted-lock-"));
  const lock = join(root, "presence", "00000000-0000-4000-8000-000000000003.lock");
  mkdirSync(join(root, "presence"));
  const fd = fs.openSync(lock, "w");
  const pane = { pane_id: "agy-pane", agent: "agy" } as HerdrPane;
  const { names, answers, restore } = processInfoAnswers();
  try {
    rmSync(lock);
    expect(fs.readlinkSync(`/proc/${process.pid}/fd/${fd}`)).toEndWith(".lock (deleted)");
    answers(names([process.pid]), names([process.pid]));
    expect(await agyFreshSession(pane, UNUSED_START_SCREEN)).toBeNull();
  } finally {
    restore();
    fs.closeSync(fd);
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("greets a fresh Agy only while the pane still names the process that holds no lock", async () => {
  const screen = UNUSED_START_SCREEN;
  const pane = { pane_id: "agy-pane", agent: "agy" } as HerdrPane;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "herdr-agy-greeting-")));
  const lock = join(root, "presence", "00000000-0000-4000-8000-000000000003.lock");
  mkdirSync(join(root, "presence"));
  writeFileSync(lock, "");
  const { child: idle, says, take } = standInAgy(null, lock);
  const { names, answers, asked, restore } = processInfoAnswers();
  try {
    expect(await says()).toBe("up\n");
    answers(names([process.pid]), names([process.pid]));
    expect(await agyFreshSession(pane, screen)).toStartWith(`unwritten:agy:agy-pane:${process.pid}:`);
    expect(asked()).toBe(2);
    answers(names([idle.pid]), names([idle.pid]));
    expect(await agyFreshSession(pane, screen)).toStartWith(`unwritten:agy:agy-pane:${idle.pid}:`);
    for (const now of [names([process.pid + 1]), names([process.pid], ["agy", "--continue"])]) {
      answers(names([process.pid]), now);
      expect(await agyFreshSession(pane, screen)).toBeNull();
      expect(asked()).toBe(2);
    }
    let moved = "";
    answers(names([idle.pid]), async () => {
      moved = await take();
      return names([idle.pid])();
    });
    expect(await agyFreshSession(pane, screen)).toBeNull();
    expect(moved).toBe("moved\n");
    expect(asked()).toBe(2);
    answers(names([idle.pid]), async () => {
      idle.kill();
      await idle.exited;
      return names([idle.pid])();
    });
    expect(await agyFreshSession(pane, screen)).toBeNull();
    expect(asked()).toBe(2);
    expect(idle.killed).toBe(true);
    answers(names([idle.pid]));
    expect(await agyFreshSession(pane, screen)).toBeNull();
    expect(asked()).toBe(1);
  } finally {
    restore();
    idle.kill();
    await idle.exited;
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(process.platform !== "linux")("reads a process's locks last, between two reads of its start identity that must agree, and after herdr's second answer", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "herdr-agy-order-")));
  const session = "00000000-0000-4000-8000-000000000004";
  const lock = join(root, "presence", `${session}.lock`);
  mkdirSync(join(root, "presence"));
  writeFileSync(lock, "");
  const pane = { pane_id: "agy-pane", agent: "agy" } as HerdrPane;
  const order: string[] = [];
  const steps = ["ask", "identity", "ask", "locks", "identity"];
  let reused = false;
  const { readFileSync, opendirSync } = fs;
  const spies = [
    spyOn(fs, "readFileSync").mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
      const read = readFileSync(...args);
      if (args[0] !== `/proc/${process.pid}/stat`) return read;
      order.push("identity");
      if (!reused || order.filter((step) => step === "identity").length < 2) return read;
      // the start time is field 22 of the line, the 20th after the command's closing bracket
      const stat = String(read);
      const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
      fields[19] = String(BigInt(fields[19]!) + 1n);
      return `${stat.slice(0, stat.lastIndexOf(") ") + 2)}${fields.join(" ")}`;
    }) as typeof fs.readFileSync),
    spyOn(fs, "opendirSync").mockImplementation(((...args: Parameters<typeof fs.opendirSync>) => {
      if (args[0] === `/proc/${process.pid}/fd`) order.push("locks");
      return opendirSync(...args);
    }) as typeof fs.opendirSync),
  ];
  const { names, answers, restore } = processInfoAnswers();
  const ask = () => { order.push("ask"); return names([process.pid])(); };
  let release: (() => void) | undefined;
  try {
    answers(ask, ask);
    expect(await agyFreshSession(pane, UNUSED_START_SCREEN)).toStartWith(`unwritten:agy:agy-pane:${process.pid}:`);
    expect(order).toEqual(steps);
    reused = true;
    order.length = 0;
    answers(ask, ask);
    expect(await agyFreshSession(pane, UNUSED_START_SCREEN)).toBeNull();
    expect(order).toEqual(steps);
    reused = false;
    release = holdForLife(lock, "exclusive");
    order.length = 0;
    answers(ask, ask);
    expect(await resolveAgyStore(pane)).toMatchObject({ root, session, pid: process.pid });
    expect(order).toEqual(steps);
    reused = true;
    order.length = 0;
    answers(ask, ask);
    expect(await resolveAgyStore(pane)).toBeNull();
    expect(order).toEqual(steps);
  } finally {
    restore();
    for (const spy of spies) spy.mockRestore();
    release?.();
    rmSync(root, { recursive: true, force: true });
  }
});

it("resolves a Windows agy.exe child under shell_pid when foreground_processes only reports the shell", async () => {
  const rows: ProcessRow[] = [
    { pid: 1001, parent: 500, path: "C:\\Program Files\\PowerShell\\pwsh.exe", commandLine: "pwsh.exe -NoExit", started: 100 },
    { pid: 1002, parent: 1001, path: "C:\\Windows\\System32\\conhost.exe", commandLine: "conhost.exe", started: 110 },
    { pid: 1003, parent: 1001, path: "C:\\Users\\oliver\\AppData\\Local\\Google\\agy.exe", commandLine: "\"C:\\Users\\oliver\\AppData\\Local\\Google\\agy.exe\" -c", started: 120 },
    { pid: 2001, parent: 500, path: "C:\\Program Files\\PowerShell\\pwsh.exe", commandLine: "pwsh.exe -NoExit", started: 100 },
    { pid: 2002, parent: 2001, path: "C:\\Users\\oliver\\AppData\\Local\\Google\\agy.exe", commandLine: "agy.exe", started: 120 },
  ];
  const { answers, restore } = processInfoAnswers();
  try {
    answers(() => ({
      pane_id: "agy-pane",
      shell_pid: 1001,
      foreground_processes: [{ pid: 1001, name: "pwsh.exe", argv: ["pwsh.exe", "-NoExit"] }],
    }));
    const owner = await agyPaneProcess("agy-pane", "win32", async () => rows);
    expect(owner?.pid).toBe(1003);
    expect(owner?.argv?.[0]).toBe("C:\\Users\\oliver\\AppData\\Local\\Google\\agy.exe");

    let nonWindowsTableCalls = 0;
    answers(() => ({
      pane_id: "agy-pane",
      shell_pid: 1001,
      foreground_processes: [{ pid: 1001, name: "pwsh.exe", argv: ["pwsh.exe"] }],
    }));
    expect(await agyPaneProcess("agy-pane", "linux", async () => { nonWindowsTableCalls += 1; return rows; })).toBeNull();
    expect(nonWindowsTableCalls).toBe(0);
  } finally {
    restore();
  }
});

it("fails closed when the Windows process table cannot be read or multiple agy.exe run in one shell", async () => {
  const { answers, restore } = processInfoAnswers();
  try {
    expect(await windowsShellAgy(1001, async () => [])).toBeNull();

    answers(() => ({
      pane_id: "agy-pane",
      shell_pid: 1001,
      foreground_processes: [{ pid: 1001, name: "pwsh.exe", argv: ["pwsh.exe"] }],
    }));
    expect(await agyPaneProcess("agy-pane", "win32", async () => [])).toBeNull();

    const ambiguousRows: ProcessRow[] = [
      { pid: 1001, parent: 500, path: "pwsh.exe", commandLine: "pwsh.exe", started: 100 },
      { pid: 1003, parent: 1001, path: "C:\\bin\\agy.exe", commandLine: "agy.exe", started: 110 },
      { pid: 1004, parent: 1003, path: "C:\\bin\\agy.exe", commandLine: "agy.exe --worker", started: 120 },
    ];
    answers(() => ({
      pane_id: "agy-pane",
      shell_pid: 1001,
      foreground_processes: [{ pid: 1001, name: "pwsh.exe", argv: ["pwsh.exe"] }],
    }));
    expect(await agyPaneProcess("agy-pane", "win32", async () => ambiguousRows)).toBeNull();
  } finally {
    restore();
  }
});

it.skipIf(process.platform !== "linux")("greets an Agy herdr named without arguments only by its live command line, its empty arguments left out", async () => {
  const pane = { pane_id: "agy-pane", agent: "agy" } as HerdrPane;
  const { names, answers, restore } = processInfoAnswers();
  const greeted = async (cmdline: string | { code: string }) => {
    using _files = procFiles({ [`/proc/${process.pid}/cmdline`]: cmdline });
    answers(names([process.pid], []), names([process.pid], []));
    return await agyFreshSession(pane, UNUSED_START_SCREEN) !== null;
  };
  try {
    for (const cmdline of ["agy\0", "agy\0\0", "\0agy\0--model\0x\0"]) expect(await greeted(cmdline), JSON.stringify(cmdline)).toBe(true);
    for (const cmdline of ["agy\0\0--continue\0", "", "\0", "\0\0", { code: "ENOENT" }, { code: "EACCES" }]) expect(await greeted(cmdline), JSON.stringify(cmdline)).toBe(false);
  } finally { restore(); }
});

it.skipIf(process.platform !== "linux")("names an Agy by the start after the last ') ' of its name, and says why one cannot be read", () => {
  const identity = (stat: string | { code: string }) => {
    using _files = procFiles({ "/proc/2147483640/stat": stat, "/proc/sys/kernel/random/boot_id": "boot\n" });
    try { return processIdentity(2147483640); } catch (error) { return (error as { code: string }).code; }
  };
  for (const name of ["agy", ODD_NAME]) expect(identity(statLine({ name })), name).toEqual({ started: "boot:4242" });
  for (const stat of ["", "7 (agy) S 1 7\n", statLine({ start: "4x" })]) expect(identity(stat)).toBeNull();
  // agyOwnsPane lets a pane go only for a process that is gone
  for (const code of ["ENOENT", "ESRCH", "EACCES"]) expect(identity({ code })).toBe(code);
});
