import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as restartManager from "../../platform/windows-restart-manager.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import { statusConfigured } from "./codex-display-status.ts";
import { heldThreadIds, windowsThreadHolder } from "./codex-held-threads.ts";
import { windowsCodexHome } from "./codex-home.ts";

const id = "01a278c8-a4d8-7bb3-8f99-82628e04046f";
const platform = process.platform;
let home: string;
let holders: Map<string, number[]> | null;
let users: ReturnType<typeof spyOn>;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-codex-windows-")));
  mkdirSync(join(home, "thread-writer-locks"));
  mkdirSync(join(home, "tmp", "arg0-windows", "codex-arg0A"), { recursive: true });
  for (const name of ["state_5.sqlite", join("thread-writer-locks", `${id}.lock`), join("thread-writer-locks", ".coordination.lock"), join("tmp", "arg0-windows", "codex-arg0A", ".lock")]) {
    writeFileSync(join(home, name), "");
  }
  holders = new Map();
  users = spyOn(restartManager, "windowsFileUsers").mockImplementation((paths) =>
    holders && paths.flatMap((path) => holders!.get(path.slice(home.length + 1).replaceAll("\\", "/")) ?? [])
      .map((pid) => ({ pid, started: 11_644_473_600_001n * 10_000n + 9_999n })));
  Object.defineProperty(process, "platform", { value: "win32" });
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  users.mockRestore();
  rmSync(home, { recursive: true, force: true });
});

const row = (pid: number, commandLine: string): ProcessRow => ({ pid, parent: 1, path: commandLine.split(" ")[0]!, commandLine, started: 1 });

it("lists a store's thread locks unverified for a display lookup only, and proves the one asked for", async () => {
  const lock = `thread-writer-locks/${id}.lock`;
  const table = async () => [row(7, "C:\\codex.exe app-server --listen unix://"), row(8, "C:\\codex.exe exec hi"), row(9, "C:\\backup.exe")];
  expect(await heldThreadIds(home)).toBeNull();
  expect([...(await heldThreadIds(home, 7))!]).toEqual([[id, expect.objectContaining({ unverified: true })]]);
  // left behind by a crash: nothing holds it
  expect(await windowsThreadHolder(home, id, table)).toBeNull();
  holders!.set(lock, [7]);
  expect(await windowsThreadHolder(home, id, table)).toMatchObject({ pid: 7, exec: false });
  holders!.set(lock, [8]);
  expect(await windowsThreadHolder(home, id, table)).toMatchObject({ pid: 8, exec: true });
  for (const pids of [[9], [10], [7, 8]]) {
    holders!.set(lock, pids);
    expect(await windowsThreadHolder(home, id, table)).toBeNull();
  }
  holders = null;
  expect(await windowsThreadHolder(home, id, table)).toBeNull();
});

it.each([
  ["codex.exe --model o3 exec resume " + id, true],
  ["codex.exe --model=o3 e resume " + id, true],
  ["codex.exe --model o3 app-server --listen unix://", false],
  ["codex.exe -mo3 resume " + id, false],
  ["codex.exe -Coops -pwork -sread-only -aon-request -cfoo=123 resume " + id, false],
  ["codex.exe -mo3 exec resume " + id, true],
  ["codex.exe -mo3 prompt exec resume " + id, true],
  ["codex.exe -ipicture.png e resume " + id, true],
  ["codex.exe resume " + id + " -- --cloud", false],
  ["codex.exe -C exec resume " + id + " exec", false],
  ["codex.exe -- exec", false],
] as const)("recognizes the Windows writer command after global options in %s", async (commandLine, exec) => {
  holders!.set(`thread-writer-locks/${id}.lock`, [7]);
  expect(await windowsThreadHolder(home, id, async () => [row(7, commandLine)])).toMatchObject({ pid: 7, exec });
});

it.each([
  null, "", "codex.exe --remote=ws://host", "codex.exe --unknown exec",
  "codex.exe -mo3 --remote ws://host", "codex.exe -xfoo resume",
  "codex.exe resume --cloud " + id, "codex.exe fork --cloud " + id, "codex.exe agents --cloud",
])("rejects a Windows writer without a verified local command: %s", async commandLine => {
  holders!.set(`thread-writer-locks/${id}.lock`, [7]);
  const writer = { ...row(7, "codex.exe"), commandLine };
  expect(await windowsThreadHolder(home, id, async () => [writer])).toBeNull();
});

it("honors attached -c status overrides when verifying a displayed thread ID", () => {
  const status = { focus: "single", main: id } as const;
  writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
  expect(statusConfigured(home, ['-ctui.status_line=["thread-name"]'], status)).toBe(false);
  expect(statusConfigured(home, ['-ctui.status_line=[\n"thread-name"\n]'], status)).toBe(false);
  writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-name"]');
  expect(statusConfigured(home, ['-ctui.status_line=["thread-id"]'], status)).toBe(true);
});

it.each([
  ['"default"', true],
  // Codex refuses any other word, and a table names an MCP server's own line, which can print any ID
  ['"Default"', false], ['"other"', false], ['""', false], ['["default"]', false],
  ['{ server = "custom", tool = "custom" }', false],
  ['{ server = "default", tool = "default" }', false],
] as const)("reads status_line_provider = %s as Codex's own status line: %s", (provider, builtin) => {
  const status = { focus: "single", main: id } as const;
  const config = (items: string) => writeFileSync(join(home, "config.toml"), `[tui]\nstatus_line = ${items}\nstatus_line_provider = ${provider}`);
  config('["model-with-reasoning", "thread-id"]');
  expect(statusConfigured(home, [], status)).toBe(builtin);
  config('["model-with-reasoning", "thread-name"]');
  expect(statusConfigured(home, [], status)).toBe(false);
  config('["thread-id"]');
  expect(statusConfigured(home, [], { focus: "single", main: "ov#0123456789abcdef0123" })).toBe(false);
});

it("keeps the file's status line provider under a -c override of the items", () => {
  const status = { focus: "single", main: id } as const;
  const file = join(home, "config.toml");
  const overridden = () => statusConfigured(home, ["-c", 'tui.status_line=["thread-id"]'], status);
  // Codex merges its overrides key by key, so an MCP server named in the file still writes the line
  writeFileSync(file, '[tui]\nstatus_line = ["thread-id"]\nstatus_line_provider = { server = "custom", tool = "custom" }');
  expect(overridden()).toBe(false);
  for (const text of ['[tui]\nstatus_line_provider = "default"', '[tui]\nstatus_line = ["thread-name"]', 'model = "o3"', ""]) {
    writeFileSync(file, text);
    expect(overridden(), text).toBe(true);
  }
  // a file that cannot be read as settings may name another provider
  for (const text of ["[tui", "#".repeat(256 * 1024 + 1)]) {
    writeFileSync(file, text);
    let trusted = false;
    try { trusted = overridden(); } catch {}
    expect(trusted, text.slice(0, 9)).toBe(false);
  }
  rmSync(file);
  expect(overridden()).toBe(true);
  mkdirSync(file);
  let trusted = false;
  try { trusted = overridden(); } catch {}
  expect(trusted, "a folder in its place").toBe(false);
});

it("rejects a writer whose cached Codex PID belongs to another process or has no start time", async () => {
  holders!.set(`thread-writer-locks/${id}.lock`, [7]);
  const writer = row(7, "C:\\codex.exe app-server --listen unix://");
  writer.started = 2;
  expect(await windowsThreadHolder(home, id, async () => [writer])).toBeNull();
  delete writer.started;
  expect(await windowsThreadHolder(home, id, async () => [writer])).toBeNull();
});

it("rejects a different process with the home holder's PID", () => {
  holders!.set("state_5.sqlite", [21]);
  expect(windowsCodexHome(21, 2, home)).toBeNull();
});

it("places a Codex in a home only when it holds that home's database or its own launch lock", () => {
  expect(windowsCodexHome(21, 1, home)).toBeNull();
  holders!.set("state_5.sqlite", [22]);
  expect(windowsCodexHome(21, 1, home)).toBeNull();
  expect(windowsCodexHome(22, 1, home)).toBe(home);
  holders!.set("tmp/arg0-windows/codex-arg0A/.lock", [21]);
  expect(windowsCodexHome(21, 1, home)).toBe(home);
  // remembered for that process, not for another that took its number
  holders = null;
  expect(windowsCodexHome(21, 1, home)).toBe(home);
  expect(windowsCodexHome(21, 2, home)).toBeNull();
});
