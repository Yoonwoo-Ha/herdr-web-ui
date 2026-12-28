import { expect, it, spyOn } from "bun:test";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import * as darwinProcess from "../../platform/darwin-process.ts";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { heldOmoProcess, heldRuntime, heldSessionIds, isOmoProcess, omoAgentDir, omoHeldRecord, omoHoldsNow, omoPanes, omoProcessIdentity, omoSessionFolder, omoCandidates, omoCrowded, omoTranscriptsOfCwd, selectOmoTranscript, withOmoDescendants, type OmoRuntime, type ProcessInfo } from "./omo.ts";
import * as client from "../../herdr/client.ts";
import * as directory from "../../platform/directory-entries.ts";
import * as processEnv from "../../platform/process-env.ts";
import * as processStart from "../../platform/process-start.ts";
import { holdRecord, holdSession, writeSession } from "./session.fixture.ts";
import { processStartedAt } from "../../platform/process-start.ts";
import { parseOmpTranscript } from "../common/transcript-records.ts";
import * as windowsProcesses from "../../platform/windows-processes.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import { isPiProcess } from "../pi/pi.ts";
import { processAgent } from "../../../../packages/hc/agent-identity.ts";

const runtime = (paneId: string, startedAt: number | null = 10_000, paths: string[] = [], ids: string[] = []): OmoRuntime => ({ paneId, startedAt, paths, ids });
const files = [
  { path: "/old.jsonl", id: "old-session", createdAt: 100 },
  { path: "/fresh.jsonl", id: "fresh-session", createdAt: 10_000 },
];

const OMO_AI = "/home/u/.nvm/versions/node/v24.18.0/lib/node_modules/omo-ai";

it("takes omo from the program a process runs: its own binary, or the script of node or bun", () => {
  // argv as herdr 0.9.0's pane.process_info reported them for omo 5.1.7 and its MCP child
  expect(isOmoProcess(["/home/u/.bun/bin/bun", `${OMO_AI}/node_modules/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", `${OMO_AI}/plugin`])).toBeTrue();
  expect(isOmoProcess(["/home/u/.bun/bin/bun", `${OMO_AI}/plugin/runtime/ast-grep-mcp/cli.js`, "mcp"])).toBeTrue();
  expect(isOmoProcess(["node", "/home/u/.nvm/versions/node/v24.18.0/bin/omo"])).toBeTrue();
  expect(isOmoProcess(["node", "--enable-source-maps", `${OMO_AI}/bin/omo.js`, "--session-id", "abcdefgh"])).toBeTrue();
  expect(isOmoProcess(["omo"])).toBeTrue();
  expect(isOmoProcess(["bun", `${OMO_AI}/bin/omo.js`])).toBeTrue();
  expect(isOmoProcess(["/home/u/.local/bin/omo", "--session-id", "abcdefgh"])).toBeTrue();
  expect(isOmoProcess([`${OMO_AI}/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude`, "--output-format", "stream-json"])).toBeTrue();
});

it("reads a Windows PC's process words: bun.exe, backslashes, and a drive's colon", () => {
  const modules = "C:\\Users\\me\\.bun\\install\\global\\node_modules";
  expect(isOmoProcess(["C:\\Users\\me\\.bun\\bin\\bun.exe", `${modules}\\@code-yeongyu\\senpi\\dist\\bundle\\cli.js`, "--extension", `${modules}\\omo-ai\\plugin`])).toBeTrue();
  expect(isOmoProcess(["bun.exe", `${modules}\\omo-ai\\plugin\\runtime\\ast-grep-mcp\\cli.js`, "mcp"])).toBeTrue();
  expect(isOmoProcess(["node.exe", "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\omo-ai\\bin\\omo.js"])).toBeTrue();
  expect(isOmoProcess(["C:\\Users\\me\\AppData\\Roaming\\npm\\omo.cmd"])).toBeTrue();
  expect(isOmoProcess(["bun.exe", "C:\\work\\app\\server.js"])).toBeFalse();
  expect(isOmoProcess(["bun.exe", "C:\\a\\omo-ai\\bin;D:\\b"])).toBeFalse();
  expect(isOmoProcess(["/bin/sh", "-c", "a:/x/omo-ai/bin"])).toBeFalse();
});

it("takes the engine a global bun install hoists next to omo-ai for omo when it loads omo-ai's plugin", () => {
  const modules = "/home/u/.bun/install/global/node_modules";
  // omo-ai 5.1.6 installed with `bun add -g omo-ai`: senpi is not under omo-ai
  expect(isOmoProcess(["/home/u/.bun/bin/bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", `${modules}/omo-ai/plugin`])).toBeTrue();
  expect(isOmoProcess(["bun", `${modules}/@code-yeongyu/senpi/dist/cli.js`, "--extension", `${modules}/omo-ai/plugin`, "--model", "anthropic/claude-opus-4-1", "--thinking", "medium"])).toBeTrue();
  expect(isOmoProcess(["bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`])).toBeFalse();
  expect(isOmoProcess(["bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", "/home/u/ext/other"])).toBeFalse();
  expect(isOmoProcess(["bun", "/home/u/tools/watch.js", "--extension", `${modules}/omo-ai/plugin`])).toBeFalse();
  expect(isOmoProcess(["bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, `${modules}/omo-ai/plugin`])).toBeFalse();
  expect(isOmoProcess([`${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", `${modules}/omo-ai/plugin`])).toBeFalse();
  // words after `--` are the prompt: senpi loads no extension from them
  expect(isOmoProcess(["bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--", "Explain", "--extension", `${modules}/omo-ai/plugin`])).toBeFalse();
  expect(isOmoProcess(["bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", `${modules}/omo-ai/plugin`, "--", "Explain"])).toBeTrue();
});

it("does not take an omo path given to another program for omo", () => {
  expect(isOmoProcess(["grep", "-q", `${OMO_AI}/x`])).toBeFalse();
  const executable = "/home/u123/.nvm/versions/node/v24.18.0/bin/omo";
  expect(isOmoProcess([executable])).toBeTrue();
  for (const argv of [["cat"], ["ls", "-d"], ["node", "/opt/watcher.js"], ["bun", "/opt/watcher.ts"]]) {
    expect(isOmoProcess([...argv, executable])).toBeFalse();
  }
  for (const program of ["/home/u/.local/bin/claude", "omp"]) expect(isOmoProcess([program])).toBeFalse();
  expect(isOmoProcess(["node", "/home/u/omo-tools/watch.js"])).toBeFalse();
  for (const script of ["/home/u/app/dist/cli.js", "/home/u/senpi/dist/bundle/cli.js", "/home/u/senpi/cli.js"]) {
    expect(isOmoProcess(["bun", script])).toBeFalse();
    expect(isOmoProcess(["bun", script, "--extension", `${OMO_AI}/plugin`])).toBeFalse();
  }
  for (const path of [`/usr/bin:${executable}`, `/home/u/.local/bin:${OMO_AI}/node_modules/.bin:/usr/bin`]) {
    expect(isOmoProcess(["printf", "%s\\n", path])).toBeFalse();
  }
  expect(isOmoProcess(["ls", "omo"])).toBeFalse();
  expect(isOmoProcess(["node", "/home/u/tools/watch.js", `${OMO_AI}/plugin`])).toBeFalse();
  expect(isOmoProcess(["bun", "--version"])).toBeFalse();
  expect(isOmoProcess(["/home/u/omo-ai-tools/bun", "/home/u/x.js"])).toBeFalse();
  expect(isOmoProcess([])).toBeFalse();
});

it("uses only a unique session created during the sole runtime, never cwd recency", () => {
  expect(selectOmoTranscript("a", files, [runtime("a")], 20_000)).toBe("/fresh.jsonl");
  expect(selectOmoTranscript("a", files, [runtime("a"), runtime("b", 11_000)], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", files, [runtime("a"), runtime("unreadable", null)], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", files, [runtime("a", null)], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", files, [runtime("a", 10_000, [], ["missing-session"])], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", files, [runtime("a", 30_000)], 40_000)).toBeNull();
  expect(selectOmoTranscript("a", files, [runtime("a")], 5_000)).toBeNull();
  expect(selectOmoTranscript("a", [...files, { path: "/second.jsonl", id: "second", createdAt: 11_000 }], [runtime("a")], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", [{ ...files[1]!, createdAt: null }], [runtime("a")], 20_000)).toBeNull();
});

it("binds explicit sessions independently in one cwd but rejects conflicting claims", () => {
  expect(selectOmoTranscript("a", files, [runtime("a", 20_000, [], ["old-session"]), runtime("b", 20_000, ["/fresh.jsonl"])] )).toBe("/old.jsonl");
  expect(selectOmoTranscript("b", files, [runtime("a", 20_000, [], ["old-session"]), runtime("b", 20_000, ["/fresh.jsonl"])] )).toBe("/fresh.jsonl");
  expect(selectOmoTranscript("a", files, [runtime("a", 20_000, ["/fresh.jsonl"]), runtime("b", 20_000, [], ["fresh-session"])] )).toBeNull();
  expect(selectOmoTranscript("a", files, [runtime("a", 20_000, ["/fresh.jsonl"], ["old-session"])] )).toBeNull();
});

it("reads session identity from bounded headers and rejects foreign cwd and escaped paths", () => {
  // candidates come back canonical; macOS's tmpdir is a symlink into /private
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-omo-candidates-")));
  try {
    const dir = join(home, ".omo", "agent", "sessions", "--project--");
    mkdirSync(dir, { recursive: true });
    const session = (path: string, cwd: string) => writeFileSync(path, JSON.stringify({ type: "session", id: "session-1", cwd, timestamp: "2026-09-27T00:00:00Z" }) + "\n");
    session(join(dir, "valid.jsonl"), "/project");
    session(join(dir, "foreign.jsonl"), "/elsewhere");
    session(join(home, "outside.jsonl"), "/project");
    symlinkSync(join(home, "outside.jsonl"), join(dir, "escaped.jsonl"));
    writeFileSync(join(dir, "broken.jsonl"), "{");
    expect(omoCandidates("/project", home).files).toEqual([{ path: join(dir, "valid.jsonl"), id: "session-1", createdAt: Date.parse("2026-09-27T00:00:00Z"), store: join(home, ".omo", "agent", "sessions"), identity: expect.any(String) }]);
    expect(omoCandidates("/missing", home).files).toEqual([]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("reads only the live process's own holder records, never a reused pid's leftovers", () => withTempDir("herdr-omo-holders-", (dir) => {
  const hold = (id: string, pid: number, processStartedAtMs: number) =>
    holdRecord(dir, id, pid, { pid, bootAtMs: 0, processStartedAtMs, cwd: "/project" });
  hold("current", 42, 10_000);
  hold("crashed-earlier", 42, 2_000);
  hold("another-process", 7, 10_000);
  hold("odd/id", 43, 10_000);
  expect(heldSessionIds(dir, 42, 10_900)).toEqual(["current"]);
  expect(heldSessionIds(dir, 42, null).sort()).toEqual(["crashed-earlier", "current"]);
  expect(heldSessionIds(dir, 43, 10_000)).toEqual(["odd/id"]);
  expect(heldSessionIds(dir, 99, 10_000)).toEqual([]);
  expect(heldSessionIds(join(dir, "missing"), 42, 10_000)).toEqual([]);
}));

it("keeps a holder whose runtime came up seconds after the kernel started its process (#2281)", () => withTempDir("herdr-omo-holders-", (dir) => {
  const boot = 50_000;
  const hold = (id: string, pid: number, processStartedAtMs: number, bootAtMs?: number) => {
    const holders = join(dir, "session-holders", encodeURIComponent(id));
    mkdirSync(holders, { recursive: true });
    writeFileSync(join(holders, `${pid}.json`), JSON.stringify({ pid, bootAtMs, processStartedAtMs, cwd: "/project" }));
  };
  // the kernel started each pid at 100s; omo's own clock read its start later on a busy machine
  hold("late-3500", 51, 103_500, boot);
  hold("late-6958", 52, 106_958, boot + 1000);
  hold("far-too-late", 53, 220_000, boot);
  hold("reused-pid", 54, 96_500, boot);
  hold("other-host", 55, 106_958, boot + 600_000);
  hold("no-boot", 56, 106_958);
  hold("no-boot-in-time", 57, 102_000);
  hold("drifted-boot", 58, 109_300, boot - 3700); // personal build: a long-running Mac's boot estimate drifts
  expect(heldSessionIds(dir, 51, 100_000, undefined, boot)).toEqual(["late-3500"]);
  expect(heldSessionIds(dir, 52, 100_000, "/project", boot)).toEqual(["late-6958"]);
  expect(heldSessionIds(dir, 52, 100_000, "/elsewhere", boot)).toEqual([]);
  expect(heldSessionIds(dir, 53, 100_000, undefined, boot)).toEqual([]);
  expect(heldSessionIds(dir, 54, 100_000, undefined, boot)).toEqual([]);
  expect(heldSessionIds(dir, 55, 100_000, undefined, boot)).toEqual([]);
  expect(heldSessionIds(dir, 56, 100_000, undefined, boot)).toEqual([]);
  expect(heldSessionIds(dir, 57, 100_000, undefined, boot)).toEqual(["no-boot-in-time"]);
  const days = (n: number) => 100_000 + n * 86_400_000;
  expect(heldSessionIds(dir, 58, 100_000, undefined, boot, days(5))).toEqual(["drifted-boot"]);
  // a process that started a minute ago: 3.7 s apart is a clock step or another host, not drift
  expect(heldSessionIds(dir, 58, 100_000, undefined, boot, 160_000)).toEqual([]);
  hold("boot-15s-off", 59, 109_300, boot + 15_000);
  expect(heldSessionIds(dir, 59, 100_000, undefined, boot, days(5))).toEqual([]);
  expect(heldSessionIds(dir, 59, 100_000, undefined, boot, days(60))).toEqual(["boot-15s-off"]);
  expect(heldSessionIds(dir, 52, 100_000, undefined, null)).toEqual([]);
  expect(heldSessionIds(dir, 57, 100_000, undefined, null)).toEqual(["no-boot-in-time"]);
}));

it("shows no earlier conversation after /new, while the session held now has no file yet", () => {
  const afterNew = heldRuntime(runtime("a"), ["new-session"], files);
  expect(selectOmoTranscript("a", files, [runtime("a")], 20_000)).toBe("/fresh.jsonl");
  expect(selectOmoTranscript("a", files, [afterNew], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", files, [heldRuntime(runtime("a", 10_000, [], ["fresh-session"]), ["new-session"], files)], 20_000)).toBeNull();
  const written = [...files, { path: "/new.jsonl", id: "new-session", createdAt: 15_000 }];
  expect(selectOmoTranscript("a", written, [heldRuntime(runtime("a"), ["new-session"], written)], 20_000)).toBe("/new.jsonl");
  expect(heldRuntime(runtime("a", 10_000, ["/old.jsonl"]), [], files)).toEqual(runtime("a", 10_000, ["/old.jsonl"]));
});

it("does not pin a launch session id after a new unclaimed session appears", () => {
  const newer = [...files, { path: "/new.jsonl", id: "new-session", createdAt: 15_000 }];
  expect(selectOmoTranscript("a", newer, [runtime("a", 10_000, [], ["old-session"])], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", newer, [runtime("a", 10_000, ["/old.jsonl"], ["old-session"])], 20_000)).toBe("/old.jsonl");
  expect(selectOmoTranscript("a", newer, [runtime("a", 10_000, [], ["old-session"]), runtime("b", 14_000, ["/new.jsonl"])], 20_000)).toBe("/old.jsonl");
});

it("finds omo's agent directory where the process's environment moved it", () => {
  expect(omoAgentDir(null, "/home/u", "/project")).toBe("/home/u/.omo/agent");
  expect(omoAgentDir(["PATH=/bin"], "/home/u", "/project")).toBe("/home/u/.omo/agent");
  expect(omoAgentDir(["OMO_CODING_AGENT_DIR=/state/omo/agent"], "/home/u", "/project")).toBe("/state/omo/agent");
  // the brand's own prefix first, then senpi's and pi's, as senpi reads them
  expect(omoAgentDir(["PI_CODING_AGENT_DIR=/pi", "SENPI_CODING_AGENT_DIR=/senpi"], "/home/u", "/project")).toBe("/senpi");
  expect(omoAgentDir(["SENPI_CODING_AGENT_DIR=/senpi", "OMO_CODING_AGENT_DIR=/omo"], "/home/u", "/project")).toBe("/omo");
  expect(omoAgentDir(["OMO_CODING_AGENT_DIR=~/.local/state/omo"], "/home/u", "/project")).toBe("/home/u/.local/state/omo");
  expect(omoAgentDir(["OMO_CODING_AGENT_DIR=rel/agent"], "/home/u", "/project")).toBe("/project/rel/agent");
  // set but empty: senpi keeps its default and looks no further
  expect(omoAgentDir(["OMO_CODING_AGENT_DIR=", "SENPI_CODING_AGENT_DIR=/senpi"], "/home/u", "/project")).toBe("/home/u/.omo/agent");
});

it("falls back to the pane cwd when the OS process cwd is unavailable", () => {
  const env = () => ["OMO_CODING_AGENT_DIR=relative-agent"];
  expect(omoProcessIdentity({ pid: 2 ** 30, argv: ["omo"] }, "/pane", "/home/u", env)?.agentDir)
    .toBe("/pane/relative-agent");
  expect(omoProcessIdentity({ pid: 2 ** 30, argv: ["omo"], cwd: "/reported" }, "/pane", "/home/u", env)?.agentDir)
    .toBe("/reported/relative-agent");
});

it("binds an omo pane whose launcher moved its agent directory out of ~/.omo", () => withTempDir("herdr-omo-agent-dir-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const agentDir = join(root, "state", "profile", ".omo", "agent");
  mkdirSync(join(home, ".omo", "agent", "sessions"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const dir = join(agentDir, "sessions", `-${cwd.replaceAll("/", "-")}--`);
  const id = "01a0fd83-0000-7000-8000-000000000001";
  const pid = process.pid;
  mkdirSync(join(dir, "session-holders", id), { recursive: true });
  writeFileSync(join(dir, "session-holders", id, `${pid}.json`), JSON.stringify({ pid, processStartedAtMs: processStartedAt(pid) ?? 0, cwd }));
  // the record shapes of a real omo 5.1.10 session, contents replaced
  const path = join(dir, `2026-10-02T16-47-10-905Z_${id}.jsonl`);
  writeFileSync(path, [
    { type: "session", version: 3, id, timestamp: "2026-10-02T16:47:10.905Z", cwd },
    { type: "model_change", id: "m1", parentId: null, timestamp: "2026-10-02T16:47:11.562Z", provider: "anthropic-subscription", modelId: "model" },
    { type: "thinking_level_change", id: "t1", parentId: "m1", timestamp: "2026-10-02T16:47:11.563Z", thinkingLevel: "medium" },
    { type: "message", id: "u1", parentId: "t1", timestamp: "2026-10-02T16:47:20.000Z", message: { role: "user", content: [{ type: "text", text: "research the direction" }], timestamp: 1 } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-10-02T16:47:30.000Z", message: { role: "assistant", content: [{ type: "text", text: "here is the direction" }], stopReason: "stop", timestamp: 2 } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n");

  const pane = { pane_id: "w1:p1", cwd } as HerdrPane;
  const argv = ["/usr/bin/bun", "/opt/omo/node_modules/@code-yeongyu/senpi/dist/bundle/cli.js", "--extension", "/opt/omo/node_modules/omo-ai/plugin"];
  const infos = new Map([[pane.pane_id, { process_info: { foreground_processes: [{ pid, argv, cwd }] } }]]);
  const moved = () => ["HOME=" + home, `OMO_CODING_AGENT_DIR=${agentDir}`];

  expect(omoTranscriptsOfCwd(cwd, [pane], infos, home, () => ["HOME=" + home]).get(pane.pane_id)?.path).toBeNull();
  const bound = omoTranscriptsOfCwd(cwd, [pane], infos, home, moved).get(pane.pane_id)?.path;
  expect(bound).toBe(path);
  expect(parseOmpTranscript(readFileSync(bound!, "utf8")).map((turn) => turn.role)).toEqual(["user", "assistant"]);
  expect(omoCandidates(cwd, home).files).toEqual([]);
  expect(omoCandidates(cwd, home, [], [join(home, ".omo", "agent"), agentDir]).files.map((file) => file.path)).toEqual([path]);
}));

it("names a cwd's session folder as omo's engine does, a Windows cwd included", () => {
  expect(omoSessionFolder("/home/u/dev/app")).toBe("--home-u-dev-app--");
  expect(omoSessionFolder("C:\\Users\\me\\dev\\app")).toBe("--C--Users-me-dev-app--");
  expect(omoSessionFolder("C:/Users/me/app")).toBe("--C--Users-me-app--");
});

// herdr on Windows names the pane's launcher, not what the launcher starts (windows-processes.ts)
const launcherInfo: ProcessInfo = { process_info: { shell_pid: 10, foreground_processes: [{ pid: 11, argv: ["C:\\tools\\pi.exe"] }] } };
const launcherRows: ProcessRow[] = [
  { pid: 10, parent: 1, path: "C:\\pwsh.exe", commandLine: "pwsh.exe" },
  { pid: 11, parent: 10, path: "C:\\tools\\pi.exe", commandLine: "pi.exe" },
  { pid: 12, parent: 11, path: "C:\\bun.exe", commandLine: 'bun.exe "C:\\node_modules\\omo-ai\\bin\\cli.js" --session-id session-123' },
  { pid: 13, parent: 2, path: "C:\\bun.exe", commandLine: 'bun.exe "C:\\node_modules\\omo-ai\\bin\\cli.js" --session-id other-session' },
];

it("finds the OmO a Windows launcher started below the pane's shell, with its session arguments", () => {
  const processes = withOmoDescendants(launcherInfo, launcherRows)?.process_info?.foreground_processes ?? [];
  expect(processes.map((entry) => entry.pid)).toEqual([11, 12]);
  expect(isOmoProcess(processes[1]!.argv!)).toBeTrue();
  expect(processes[1]!.argv).toContain("session-123");
  expect(launcherInfo?.process_info?.foreground_processes).toHaveLength(1);
});

it("does not turn an ordinary pi into OmO or borrow another pane's OmO", () => {
  expect(withOmoDescendants(launcherInfo, launcherRows.filter((entry) => entry.pid !== 12))).toEqual(launcherInfo);
  expect(withOmoDescendants(launcherInfo, [])).toEqual(launcherInfo);
  expect(withOmoDescendants({ process_info: { foreground_processes: [] } }, launcherRows)).toEqual({ process_info: { foreground_processes: [] } });
  expect(withOmoDescendants(null, launcherRows)).toBeNull();
});

it("takes an OmO a shell or package runner started, not one another agent started as its tool", () => {
  const shellOnly: ProcessInfo = { process_info: { shell_pid: 10, foreground_processes: [{ pid: 10, argv: ["C:\\pwsh.exe"] }] } };
  const shell = { pid: 10, parent: 1, path: "C:\\pwsh.exe", commandLine: "pwsh.exe" };
  const omo = (pid: number, parent: number): ProcessRow => ({ pid, parent, path: "C:\\node.exe", commandLine: 'node.exe "C:\\npm\\node_modules\\omo-ai\\bin\\omo.js"' });
  const added = (rows: ProcessRow[]): number[] =>
    (withOmoDescendants(shellOnly, rows)?.process_info?.foreground_processes ?? []).map((entry) => entry.pid).filter((pid) => pid !== 10);
  expect(added([shell, { pid: 20, parent: 10, path: "C:\\Windows\\System32\\cmd.exe", commandLine: 'cmd.exe /d /s /c "omo.cmd"' }, omo(21, 20)])).toEqual([21]);
  expect(added([shell, { pid: 30, parent: 10, path: "C:\\node.exe", commandLine: 'node.exe "C:\\npm\\node_modules\\npm\\bin\\npx-cli.js" omo-ai' }, omo(31, 30)])).toEqual([31]);
  expect(added([shell, { pid: 40, parent: 10, path: "C:\\claude.exe", commandLine: "claude.exe" }, { pid: 41, parent: 40, path: "C:\\Windows\\System32\\cmd.exe", commandLine: "cmd.exe /c omo --print hi" }, omo(42, 41)])).toEqual([]);
  expect(added([shell, { pid: 50, parent: 10, path: "C:\\node.exe", commandLine: 'node.exe "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"' }, omo(51, 50)])).toEqual([]);
  // `Start-Process omo` from the pane's shell: the OmO runs in a console window of its own
  const host = (pid: number, parent: number): ProcessRow => ({ pid, parent, path: "C:\\WINDOWS\\system32\\conhost.exe", commandLine: "\\??\\C:\\WINDOWS\\system32\\conhost.exe 0xffffffff -ForceV1" });
  expect(added([shell, omo(60, 10), host(61, 60)])).toEqual([]);
  expect(added([shell, { pid: 70, parent: 10, path: "C:\\Windows\\System32\\cmd.exe", commandLine: "cmd.exe /c start omo" }, host(71, 70), omo(72, 70)])).toEqual([]);
  expect(added([shell, omo(80, 10), { pid: 81, parent: 80, path: null, commandLine: "\\??\\C:\\WINDOWS\\system32\\conhost.exe 0x4" }])).toEqual([]);
  expect(added([shell, omo(90, 10)])).toEqual([90]);
  // a host left by an earlier process that held the OmO's number is not the OmO's own console
  expect(added([shell, { ...omo(95, 10), started: 2000 }, { ...host(96, 95), started: 1000 }])).toEqual([95]);
  // herdr naming another agent as the pane's program does not make the OmO it runs as a tool the pane's
  const claudeNamed: ProcessInfo = { process_info: { shell_pid: 10, foreground_processes: [{ pid: 40, argv: ["C:\\claude.exe"] }] } };
  const rows = [shell, { pid: 40, parent: 10, path: "C:\\claude.exe", commandLine: "claude.exe" }, { pid: 41, parent: 40, path: "C:\\Windows\\System32\\cmd.exe", commandLine: "cmd.exe /c omo" }, omo(42, 41)];
  expect(withOmoDescendants(claudeNamed, rows)).toEqual(claudeNamed);
});

it("does not list an OmO process twice when herdr already names it", () => {
  const once = withOmoDescendants(launcherInfo, launcherRows);
  expect(withOmoDescendants(once, launcherRows)).toEqual(once);
});

it("proves an OmO started by the launcher herdr names, and not one with a standalone Pi beside it (#7039)", () => withTempDir("omo-holds-now-", async (home) => {
  // the launcher fixture above, at numbers no Linux test box hands out (nothing of theirs is read from /proc), each
  // process with the start a fresh Windows table gives it
  const far = (pid: number): number => pid >= 10 ? 2_147_483_000 + pid : pid;
  const started = 1_792_000_000_000;
  const tree = launcherRows.filter((row) => row.pid !== 13).map((row) => ({ ...row, pid: far(row.pid), parent: far(row.parent), started }));
  const piBeside = { pid: far(14), parent: far(10), path: "C:\\tools\\pi.exe", commandLine: "pi.exe", started };
  holdRecord(join(home, ".omo", "agent", "sessions", omoSessionFolder("C:\\work")), "session-123", far(12), { pid: far(12), processStartedAtMs: started, cwd: "C:\\work" });
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  let rows: ProcessRow[] = tree;
  const spies = [
    spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: far(10), foreground_processes: [{ pid: far(11), argv: ["C:\\tools\\pi.exe"] }] } as never),
    spyOn(windowsProcesses, "tryWindowsProcessTable").mockImplementation(async () => rows),
    spyOn(processStart, "processAlive").mockReturnValue(true),
    spyOn(processEnv, "processEnviron").mockReturnValue(null),
  ];
  const agentProgram = (argv: readonly string[]) => isPiProcess(argv) || processAgent(argv, "windows") !== null;
  const pane = { pane_id: "p", cwd: "C:\\work" } as HerdrPane;
  try {
    windowsProcesses.forgetWindowsProcessTable();
    expect(await omoHoldsNow(pane, "session-123", agentProgram, home)).toBeTrue();
    rows = [...tree, piBeside];
    expect(await omoHoldsNow(pane, "session-123", agentProgram, home)).toBeFalse();
  } finally {
    Object.defineProperty(process, "platform", platform);
    for (const spy of spies) spy.mockRestore();
    windowsProcesses.forgetWindowsProcessTable();
  }
}));

it("reads an OmO holder's chat when sidecars outnumber the session scan limit (#4499)", () => withTempDir("herdr-omo-sidecars-", (rawFolder) => {
  const home = realpathSync(rawFolder);
  const cwd = join(home, "project");
  const agentDir = join(home, ".omo", "agent");
  const dir = join(agentDir, "sessions", omoSessionFolder(cwd));
  const id = "held-session";
  const path = writeSession(dir, id, cwd);
  for (let index = 0; index < 4096; index++) writeFileSync(join(dir, `${index}.jsonl.claude-sdk-oauth-binding.json`), "");
  const pid = process.pid;
  holdSession(dir, id, pid, cwd);
  const pane = { pane_id: "w:p1", cwd, agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path } } as HerdrPane;
  const infos = new Map([[pane.pane_id, { process_info: { foreground_processes: [{ pid, argv: ["omo"], cwd }] } }]]);
  expect(omoTranscriptsOfCwd(cwd, [pane], infos, home, () => [`OMO_CODING_AGENT_DIR=${agentDir}`]).get(pane.pane_id)?.path).toBe(path);
}));

it("finds written and pending OmO holder sessions without Node", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-omo-no-node-")));
  const which = Bun.which;
  const node = spyOn(Bun, "which").mockImplementation((name, options) => name === "node" ? null : which(name, options));
  try {
    const cwd = join(home, "project");
    const agentDir = join(home, ".omo", "agent");
    const dir = join(agentDir, "sessions", omoSessionFolder(cwd));
    const id = "held-session";
    const path = writeSession(dir, id, cwd);
    const pid = process.pid;
    holdSession(dir, id, pid, cwd);
    const pane = { pane_id: "w:p1", cwd } as HerdrPane;
    const infos = new Map([[pane.pane_id, { process_info: { foreground_processes: [{ pid, argv: ["omo"], cwd }] } }]]);
    const select = () => omoTranscriptsOfCwd(cwd, [pane], infos, home, () => [`OMO_CODING_AGENT_DIR=${agentDir}`]).get(pane.pane_id);
    const written = select();
    rmSync(path);
    const pending = select();
    expect([written?.path, pending?.pending]).toEqual([path, id]);
  } finally {
    node.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});

it("caps all session-directory entries and does not scan again for a pending holder (#4499)", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-omo-bounded-")));
  const cwd = join(home, "project");
  const agentDir = join(home, ".omo", "agent");
  const store = join(agentDir, "sessions");
  const dir = join(store, omoSessionFolder(cwd));
  const entries = directory.directoryEntries;
  const list = fs.readdirSync;
  const counts: number[] = [];
  let bulk = 0;
  const reader = spyOn(directory, "directoryEntries").mockImplementation(function* (path) {
    if (path !== dir) { yield* entries(path); return; }
    let count = 0;
    try {
      for (const entry of entries(path)) { count++; yield entry; }
    } finally { counts.push(count); }
  });
  const bulkReader = spyOn(fs, "readdirSync").mockImplementation(((path: Parameters<typeof list>[0], options?: unknown) => {
    const entries = Reflect.apply(list, fs, [path, options]);
    if (path === dir) bulk += entries.length;
    return entries;
  }) as typeof list);
  try {
    const id = "unwritten-session";
    const pid = process.pid;
    holdSession(dir, id, pid, cwd);
    for (let i = 0; i < 32_768; i++) writeFileSync(join(dir, `${i}.jsonl.binding.json`), "");

    const { capped } = omoCandidates(cwd, home);
    expect({ capped: capped.has(store), counts, bulk }).toEqual({ capped: true, counts: [8192], bulk: 0 });

    counts.length = 0; bulk = 0;
    const pane = { pane_id: "w:p1", cwd } as HerdrPane;
    const infos = new Map([[pane.pane_id, { process_info: { foreground_processes: [{ pid, argv: ["omo"], cwd }] } }]]);
    const selected = omoTranscriptsOfCwd(cwd, [pane], infos, home, () => [`OMO_CODING_AGENT_DIR=${agentDir}`]).get(pane.pane_id);
    expect({ pending: selected?.pending, path: selected?.path, counts, bulk }).toEqual({ pending: null, path: null, counts: [8192], bulk: 0 });
  } finally {
    reader.mockRestore();
    bulkReader.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);

it("does not pin a launch id to a second store when its own transcript scan was capped (#4499)", () => withTempDir("herdr-omo-incomplete-", (rawFolder) => {
  const home = realpathSync(rawFolder);
  const cwd = join(home, "project");
  const storeA = join(home, "agent-a");
  const storeB = join(home, "agent-b");
  const dirA = join(storeA, "sessions", omoSessionFolder(cwd));
  const dirB = join(storeB, "sessions", omoSessionFolder(cwd));
  const id = "resumed-session";
  writeSession(dirA, id, cwd);
  writeSession(dirB, id, cwd);
  for (let i = 0; i < 4096; i++) writeFileSync(join(dirA, `other-${i}.jsonl`), "");
  const pane = { pane_id: "w:p1", cwd } as HerdrPane;
  const pidA = 2147483646, pidB = 2147483647;
  const infos = new Map([[pane.pane_id, { process_info: { foreground_processes: [
    { pid: pidA, argv: ["omo", "--session-id", id], cwd }, { pid: pidB, argv: ["omo"], cwd },
  ] } }]]);
  expect(omoTranscriptsOfCwd(cwd, [pane], infos, home, (pid) => [`OMO_CODING_AGENT_DIR=${pid === pidA ? storeA : storeB}`]).get(pane.pane_id)?.path).toBeNull();
}));

it("identifies an argv-silent omo runtime only through verified native holders", () => withTempDir("herdr-omo-custom-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const agentDir = join(root, "state", "custom", "agent");
  const dir = join(agentDir, "sessions", omoSessionFolder(cwd));
  mkdirSync(dir, { recursive: true });
  const pid = process.pid;
  const neutral = ["/opt/team-ai/bin/run", "--profile", "work"];
  const env = [`OMO_CODING_AGENT_DIR=${agentDir}`];
  holdSession(dir, "sess-1", pid, cwd);
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => env))
    .toEqual({ agentDir, heldIds: ["sess-1"], custom: true, held: true });
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, "", home, () => env)?.custom).toBeTrue();
  const defaultDir = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  holdSession(defaultDir, "home-sess", pid, cwd);
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => ["PATH=/bin"]))
    .toEqual({ agentDir: join(home, ".omo", "agent"), heldIds: ["home-sess"], custom: true, held: true });
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => [`SENPI_CODING_AGENT_DIR=${agentDir}`])).toBeNull();
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => [`PI_CODING_AGENT_DIR=${agentDir}`])).toBeNull();
  const legacy = omoProcessIdentity({ pid, argv: ["node", `${OMO_AI}/bin/omo.js`], cwd }, cwd, home, () => null);
  expect(legacy?.custom).toBeFalse();
  expect(legacy?.agentDir).toBe(join(home, ".omo", "agent"));
  const modules = "/home/u/.bun/install/global/node_modules";
  expect(omoProcessIdentity({ pid, argv: ["bun", `${modules}/@code-yeongyu/senpi/dist/bundle/cli.js`, "--extension", `${modules}/omo-ai/plugin`], cwd }, cwd, home, () => null)?.custom).toBeFalse();
}));

it("counts an omo's holder as held only while the process's start is readable", () => withTempDir("herdr-omo-held-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const pid = process.pid;
  const start = spyOn(processStart, "processStartedAt").mockReturnValue(1_792_000_000_000);
  try {
    holdRecord(join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd)), "sess-1", pid, { pid, processStartedAtMs: 1_792_000_000_000, cwd });
    expect(omoProcessIdentity({ pid, argv: ["omo"], cwd }, cwd, home, () => null)).toMatchObject({ heldIds: ["sess-1"], held: true });
    // no readable start (Windows, a gone pid): the record may name a reused pid, so nothing is held
    start.mockReturnValue(null);
    expect(omoProcessIdentity({ pid, argv: ["omo"], cwd }, cwd, home, () => null)).toMatchObject({ custom: false, held: false });
  } finally { start.mockRestore(); }
}));

it("never takes an env marker, an argv mention, a wrong cwd or a stale start for a custom omo", () => withTempDir("herdr-omo-refuse-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const agentDir = join(root, "state", "agent");
  const dir = join(agentDir, "sessions", omoSessionFolder(cwd));
  mkdirSync(dir, { recursive: true });
  const pid = process.pid;
  const neutral = ["/opt/team-ai/bin/run"];
  const env = [`OMO_CODING_AGENT_DIR=${agentDir}`];
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => env)).toBeNull();
  // a holder another pid wrote, a foreign cwd and a start that is not this
  // process's own each fail closed
  holdRecord(dir, "other-pid", pid, { pid: pid + 1, processStartedAtMs: processStartedAt(pid), cwd });
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => env)).toBeNull();
  rmSync(join(dir, "session-holders", "other-pid"), { recursive: true });
  holdRecord(dir, "foreign", pid, { pid, processStartedAtMs: processStartedAt(pid), cwd: "/elsewhere" });
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => env)).toBeNull();
  rmSync(join(dir, "session-holders", "foreign"), { recursive: true });
  holdRecord(dir, "stale", pid, { pid, processStartedAtMs: (processStartedAt(pid) ?? 0) - 60_000, cwd });
  expect(omoProcessIdentity({ pid, argv: neutral, cwd }, cwd, home, () => env)).toBeNull();
  rmSync(join(dir, "session-holders", "stale"), { recursive: true });
  expect(omoProcessIdentity({ pid: 2 ** 30, argv: neutral }, cwd, home, () => env)).toBeNull();
  expect(omoProcessIdentity({ pid, argv: ["grep", "-q", `${OMO_AI}/x`], cwd }, cwd, home, () => env)).toBeNull();
  expect(omoProcessIdentity({ pid: 2 ** 30, argv: neutral }, "", home, () => env)).toBeNull();
}));

it("binds same-id sessions in different stores to the pane that owns each store", () => withTempDir("herdr-omo-stores-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  mkdirSync(join(home, ".omo", "agent", "sessions"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const storeA = join(root, "a", "agent");
  const storeB = join(root, "b", "agent");
  const dirA = join(storeA, "sessions", omoSessionFolder(cwd));
  const dirB = join(storeB, "sessions", omoSessionFolder(cwd));
  const pidA = process.pid;
  const pidB = process.ppid;
  holdSession(dirA, "dup", pidA, cwd);
  holdSession(dirB, "dup", pidB, cwd);
  const fileA = writeSession(dirA, "dup", cwd);
  const panes = [{ pane_id: "w:p1", cwd } as HerdrPane, { pane_id: "w:p2", cwd } as HerdrPane];
  const launcher = ["/opt/team-ai/bin/run"];
  const infos = new Map([
    ["w:p1", { process_info: { foreground_processes: [{ pid: pidA, argv: launcher, cwd }] } }],
    ["w:p2", { process_info: { foreground_processes: [{ pid: pidB, argv: launcher, cwd }] } }],
  ]);
  const envOf = (pid: number) => pid === pidA ? [`OMO_CODING_AGENT_DIR=${storeA}`] : pid === pidB ? [`OMO_CODING_AGENT_DIR=${storeB}`] : null;
  const first = omoTranscriptsOfCwd(cwd, panes, infos, home, envOf);
  expect(first.get("w:p1")?.path).toBe(realpathSync(fileA));
  expect(first.get("w:p2")?.path).toBeNull();
  expect(first.get("w:p2")?.pending).toBe("dup");
  const fileB = writeSession(dirB, "dup", cwd);
  const second = omoTranscriptsOfCwd(cwd, panes, infos, home, envOf);
  expect(second.get("w:p1")?.path).toBe(realpathSync(fileA));
  expect(second.get("w:p2")?.path).toBe(realpathSync(fileB));
  // an escaped symlink inside a store is still no candidate
  const outside = join(root, "outside.jsonl");
  writeFileSync(outside, JSON.stringify({ type: "session", id: "dup", cwd, timestamp: "2026-10-02T16:47:10.905Z" }) + "\n");
  symlinkSync(outside, join(dirB, "escaped.jsonl"));
  const third = omoTranscriptsOfCwd(cwd, panes, infos, home, envOf);
  expect(third.get("w:p2")?.path).toBe(realpathSync(fileB));
}));

it("returns a custom pane's pending session and nothing once its holder is gone", () => withTempDir("herdr-omo-pending-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  const dir = join(agentDir, "sessions", omoSessionFolder(cwd));
  const pid = process.pid;
  const pane = { pane_id: "w:p1", cwd } as HerdrPane;
  const infos = new Map([[pane.pane_id, { process_info: { foreground_processes: [{ pid, argv: ["/opt/team-ai/run"], cwd }] } }]]);
  const env = () => [`OMO_CODING_AGENT_DIR=${agentDir}`];
  const run = () => omoTranscriptsOfCwd(cwd, [pane], infos, home, env);
  writeSession(dir, "older-session", cwd);
  expect(run().has(pane.pane_id)).toBeFalse();
  holdSession(dir, "first-session", pid, cwd);
  const pending = run().get(pane.pane_id);
  expect(pending?.path).toBeNull();
  expect(pending?.pending).toBe("first-session");
  const written = writeSession(dir, "first-session", cwd);
  expect(run().get(pane.pane_id)?.path).toBe(realpathSync(written));
  rmSync(join(dir, "session-holders", "first-session"), { recursive: true });
  holdSession(dir, "after-new", pid, cwd);
  const afterNew = run().get(pane.pane_id);
  expect(afterNew?.path).toBeNull();
  expect(afterNew?.pending).toBe("after-new");
  rmSync(join(dir, "session-holders", "after-new"), { recursive: true });
  expect(run().has(pane.pane_id)).toBeFalse();
}));

it("keeps a scoped runtime's inference and launch-id guard inside its own store", () => {
  const a = { ...runtime("a"), stores: ["/a/sessions"] };
  const foreignFresh = { path: "/b/fresh.jsonl", id: "fresh", createdAt: 10_000, store: "/b/sessions" };
  const ownFresh = { path: "/a/fresh.jsonl", id: "fresh", createdAt: 10_000, store: "/a/sessions" };
  expect(selectOmoTranscript("a", [foreignFresh], [a], 20_000)).toBeNull();
  expect(selectOmoTranscript("a", [ownFresh], [a], 20_000)).toBe("/a/fresh.jsonl");
  expect(selectOmoTranscript("a", [{ path: "/unstored.jsonl", id: "fresh", createdAt: 10_000 }], [a], 20_000)).toBeNull();
  // the /new ambiguity guard of a launch-id hint looks only inside the owned store:
  // a newer foreign file leaves the hint alone, a newer own one unsettles it
  const hinted = { ...a, ids: ["old-session"] };
  const old = { path: "/a/old.jsonl", id: "old-session", createdAt: 1_000, store: "/a/sessions" };
  const foreignNewer = { path: "/b/new.jsonl", id: "new", createdAt: 15_000, store: "/b/sessions" };
  const ownNewer = { path: "/a/new.jsonl", id: "new", createdAt: 15_000, store: "/a/sessions" };
  expect(selectOmoTranscript("a", [old, foreignNewer], [hinted], 20_000)).toBe("/a/old.jsonl");
  expect(selectOmoTranscript("a", [old, ownNewer], [hinted], 20_000)).toBeNull();
});

it("fails closed on distinct holder claims while duplicates of one claim still bind", () => {
  const a = { ...runtime("a"), stores: ["/a/sessions"] };
  const fileA = { path: "/a/one.jsonl", id: "one", createdAt: 10_000, store: "/a/sessions" };
  const contested = heldRuntime(a, [{ id: "one", store: "/a/sessions" }, { id: "two", store: "/a/sessions" }], [fileA]);
  expect(contested.ambiguous).toBeTrue();
  expect(selectOmoTranscript("a", [fileA], [contested], 20_000)).toBeNull();
  expect(heldRuntime(a, [{ id: "one", store: "/a/sessions" }, { id: "one", store: "/b/sessions" }], [fileA]).ambiguous).toBeTrue();
  expect(heldRuntime(a, ["one", "two"], [fileA]).ambiguous).toBeTrue();
  for (const held of [[{ id: "one", store: "/a/sessions" }, { id: "one", store: "/a/sessions" }], ["one", "one"]] as const) {
    const claimed = heldRuntime(a, held, [fileA]);
    expect(claimed.ambiguous).not.toBeTrue();
    expect(selectOmoTranscript("a", [fileA], [claimed], 20_000)).toBe("/a/one.jsonl");
  }
  const pending = heldRuntime({ ...a, stores: ["/b/sessions"] }, [{ id: "one", store: "/b/sessions" }], [fileA]);
  expect(pending.paths).toEqual([]);
  expect(pending.ids).toEqual([]);
  expect(pending.claims).toEqual([{ id: "one", store: "/b/sessions" }]);
  expect(selectOmoTranscript("a", [fileA], [pending], 20_000)).toBeNull();
});

it("opens a record of another project in its folder once, and one that is still being written until it can be read", () => withTempDir("omo-held-cost-", async (rawFolder) => {
  const home = realpathSync(rawFolder), cwd = process.cwd(), dir = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd)), held = () => omoHeldRecord(cwd, [{ pid: process.pid, argv: ["omo"] }], home);
  const mine = writeSession(dir, "mine", cwd), foreign = writeSession(dir, "foreign", "/another/project"), late = join(dir, "late.jsonl"), header = JSON.stringify({ type: "session", id: "mine-too", cwd });
  writeFileSync(late, header.slice(0, 20));
  holdSession(dir, "mine", process.pid, cwd);
  expect(held()).toBe(mine);
  const opens = spyOn(fs, "openSync"), opened = (path: string): number => opens.mock.calls.filter(([one]) => one === path).length;
  try {
    // one that was written just now is opened until its next change would show, and then no more
    for (const end = Date.now() + 5_000; ; await Bun.sleep(5)) {
      opens.mockClear();
      expect(held()).toBe(mine);
      if (opened(foreign) === 0) break;
      expect(Date.now()).toBeLessThan(end);
    }
    expect([opened(foreign), opened(late)]).toEqual([0, 1]);
    writeFileSync(late, `${header}\n`);
    rmSync(join(dir, "session-holders", "mine"), { recursive: true });
    holdSession(dir, "mine-too", process.pid, cwd);
    expect(held()).toMatchObject({ path: late });
    // one of this project comes in the place of the other one's, under its name
    rmSync(join(dir, "session-holders", "mine-too"), { recursive: true });
    holdSession(dir, "moved-here", process.pid, cwd);
    expect(held()).toMatchObject({ begun: expect.any(String) });
    writeFileSync(`${foreign}.new`, `${JSON.stringify({ type: "session", id: "moved-here", cwd })}\n`);
    renameSync(`${foreign}.new`, foreign);
    expect(held()).toMatchObject({ path: foreign });
    // or it is written over that one, as long as it was wherever this runs, and the time of its words is put back
    const over = writeSession(dir, "over", `/another${cwd}`), { size } = fs.statSync(over), when = new Date(1_790_000_000_000), put = JSON.stringify({ type: "session", id: "over-here", cwd });
    fs.utimesSync(over, when, when);
    rmSync(join(dir, "session-holders", "moved-here"), { recursive: true });
    holdSession(dir, "over-here", process.pid, cwd);
    expect(held()).toMatchObject({ begun: expect.any(String) });
    writeFileSync(over, `${put.padEnd(size - 1)}\n`);
    fs.utimesSync(over, when, when);
    expect(fs.statSync(over).size).toBe(size);
    expect(held()).toMatchObject({ path: over });
  } finally { opens.mockRestore(); }
}));

it("proves the one record a pane's OmO holds, and nothing where anything about it is open", () => withTempDir("omo-held-record-", async (rawFolder) => {
  const home = realpathSync(rawFolder), cwd = process.cwd(), dir = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  const omo = { pid: process.pid, argv: ["/opt/omo"] }, held = (...more: { pid: number; argv: string[] }[]) => omoHeldRecord(cwd, [omo, ...more], home), leave = (id: string) => rmSync(join(dir, "session-holders", id), { recursive: true });
  const mine = writeSession(dir, "mine", cwd), other = writeSession(dir, "other", cwd);
  expect(held()).toBeUndefined();
  holdSession(dir, "mine", omo.pid, cwd);
  expect(held()).toBe(mine);
  // its number was an earlier process's, which left its note behind
  holdRecord(dir, "mine", omo.pid, { pid: omo.pid, processStartedAtMs: processStartedAt(omo.pid)! - 60_000, cwd });
  expect(held()).toBeUndefined();
  // between two conversations it may hold both
  holdSession(dir, "mine", omo.pid, cwd);
  holdSession(dir, "other", omo.pid, cwd);
  expect(held()).toBeUndefined();
  leave("mine");
  expect(held()).toBe(other);
  // another live process writes into the same one; one that has ended does not
  holdRecord(dir, "other", 2 ** 30, { pid: 2 ** 30, processStartedAtMs: 1, cwd });
  expect(held()).toBe(other);
  holdSession(dir, "other", process.ppid, cwd);
  expect(held()).toBeUndefined();
  leave("other");
  // begun, and nothing written: no file of before stands in for it
  holdSession(dir, "fresh", omo.pid, cwd);
  expect(held()).toEqual({ begun: join(dir, "0000-00-00T00-00-00-000Z_fresh.jsonl") });
  const fresh = writeSession(dir, "fresh", "/another/folder");
  expect(held()).toBeUndefined();
  writeFileSync(fresh, "");
  expect(held()).toBeUndefined();
  writeSession(dir, "fresh", cwd);
  expect(held()).toBe(fresh);
  writeFileSync(join(dir, "copy_fresh.jsonl"), readFileSync(fresh));
  expect(held()).toBeUndefined();
  leave("fresh");
  // a file of the person's own name is known by its header
  const named = join(dir, "notes.jsonl");
  writeFileSync(named, readFileSync(mine));
  rmSync(mine);
  holdSession(dir, "mine", omo.pid, cwd);
  expect(held()).toEqual({ path: named, as: join(dir, "0000-00-00T00-00-00-000Z_mine.jsonl") });
  // a file may be called by another session than its header names
  const misnamed = join(dir, "2026-10-02T16-47-10-905Z_01a2b859-656c-7267-8ec9-d6b36f1dca4a.jsonl");
  renameSync(named, misnamed);
  expect(held()).toMatchObject({ path: misnamed });
  renameSync(misnamed, named);
  // two that differ by the time in their names alone, each with a session of its own in its header: these are two conversations
  const twins = (["02", "03"] as const).map((day) => join(dir, `2026-11-${day}T14-40-01-192Z_twin.jsonl`)), as = (id: string): string => join(dir, `0000-00-00T00-00-00-000Z_${id}.jsonl`);
  for (const [at, id] of ["mine", "elsewhere"].entries()) writeFileSync(twins[at]!, JSON.stringify({ type: "session", id, cwd, timestamp: "2026-11-02T14:40:01.192Z" }) + "\n");
  rmSync(named);
  expect(held()).toEqual({ path: twins[0]!, as: as("mine") });
  leave("mine");
  holdSession(dir, "elsewhere", omo.pid, cwd);
  expect(held()).toEqual({ path: twins[1]!, as: as("elsewhere") });
  leave("elsewhere");
  holdSession(dir, "mine", omo.pid, cwd);
  renameSync(twins[0]!, named);
  // the same conversation in the store of another profile is another one
  await using moved = Bun.spawn([process.execPath, "-e", "console.log(1); setInterval(() => {}, 1000)"], { cwd, env: { ...process.env, OMO_CODING_AGENT_DIR: join(home, "profile") }, stdout: "pipe" });
  await moved.stdout.getReader().read();
  holdSession(dir, "other", moved.pid, cwd);
  if (process.platform === "linux") expect(omoHeldRecord(cwd, [{ pid: moved.pid, argv: ["omo"] }], home)).toBeUndefined();
  expect(omoHeldRecord(cwd, [{ pid: omo.pid, argv: ["omo"] }, { pid: moved.pid, argv: ["omo"] }], home)).toEqual(process.platform === "linux" ? { path: named, as: as("mine") } : undefined);
}));

it("knows that several conversations are open in a folder, but not of one that the pane's launcher started", () => withTempDir("omo-crowded-", (rawFolder) => {
  const home = realpathSync(rawFolder), cwd = process.cwd(), dir = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd)), crowded = (pid: number, program = "omo") => omoCrowded(cwd, [{ pid, argv: [program] }], home);
  expect(crowded(process.pid)).toBe(false);
  // its own folder for them, where nobody looks
  expect(omoCrowded(cwd, [{ pid: process.pid, argv: ["omo", "--session-dir", "/other"] }], home)).toBe(true);
  // or its settings name one: once the last one here has ended, no folder of holders is left to tell
  mkdirSync(join(home, ".omo", "agent"), { recursive: true });
  for (const [name, said, is] of [["settings.json", { theme: "dark" }, false], ["settings.jsonc", { sessionDir: "~/sessions" }, true]] as const) {
    writeFileSync(join(home, ".omo", "agent", name), JSON.stringify(said));
    expect(crowded(process.pid)).toBe(is);
    rmSync(join(home, ".omo", "agent", name));
  }
  holdSession(dir, "mine", process.pid, cwd);
  holdRecord(dir, "ended", 2 ** 30, { pid: 2 ** 30, processStartedAtMs: 1, cwd });
  // an OmO notes what it holds here, and omoHeldRecord could not say which file that is; a launcher notes nothing
  expect([crowded(process.pid), crowded(process.ppid, "launcher")]).toEqual([true, false]);
  rmSync(join(dir, "session-holders", "mine"), { recursive: true });
  holdSession(dir, "theirs", process.ppid, cwd);
  if (process.platform !== "win32") expect(crowded(process.pid)).toBe(true);
  holdSession(dir, "mine", process.pid, cwd);
  expect(crowded(process.pid)).toBe(true);
}));

it("names the OmO process holding a session, not the bundled SDK child beside it (#1545)", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "herdr-omo-held-pid-")));
  const cwd = join(root, "project");
  const agentDir = join(root, "agent");
  // above any pid_max (Linux allows none over 2 ** 22): the pane's directory places these two only while
  // /proc/<pid>/cwd answers for neither, and a live process of this host at a small pid would answer
  const pid = 2 ** 22 + 41001;
  const start = spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1_792_000_000_000);
  const environ = spyOn(processEnv, "processEnviron").mockReturnValue([`OMO_CODING_AGENT_DIR=${agentDir}`]);
  try {
    holdRecord(join(agentDir, "sessions", omoSessionFolder(cwd)), "sess-1", pid, { pid, processStartedAtMs: 1_792_000_000_000, cwd });
    // an argv-silent custom OmO, known by its holder alone, and the SDK child it runs a turn in; herdr gives no
    // per-process cwd (macOS), so the pane's own directory places them
    const pane = { pane_id: "p", cwd } as HerdrPane;
    const parent = { pid, argv: ["/opt/team-ai/bin/run"] };
    const sdk = { pid: pid + 1, argv: [`${OMO_AI}/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude`] };
    expect(await heldOmoProcess(pane, [parent, sdk], root)).toEqual({ pid, started: 1_792_000_000_000 });
    expect(await heldOmoProcess(pane, [sdk, parent], root)).toEqual({ pid, started: 1_792_000_000_000 });
    expect(await heldOmoProcess(pane, [sdk], root)).toBeNull();
    expect(await heldOmoProcess({ ...pane, cwd: join(root, "elsewhere") }, [parent, sdk], root)).toBeNull();
  } finally { start.mockRestore(); environ.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

it("reads OmO panes' process starts from the kernel on macOS, with no ps child", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "darwin" });
  const home = mkdtempSync(join(tmpdir(), "omo-darwin-starts-"));
  const pane = { pane_id: "omo-darwin", workspace_id: "w", tab_id: "t", terminal_id: "term", focused: false, revision: 0,
    agent: "pi", agent_status: "idle", cwd: home } as HerdrPane;
  spyOn(client, "herdrRpc").mockImplementation((async () => ({ process_info: { pane_id: pane.pane_id,
    foreground_processes: [{ pid: 4242, name: "node", argv: ["node", `${OMO_AI}/bin/omo`], cwd: home }] } })) as unknown as typeof client.herdrRpc);
  const blocking = spyOn(Bun, "spawnSync");
  const kernel = spyOn(darwinProcess, "darwinStartTime").mockReturnValue(1_000_000n);
  const awaited = spyOn(Bun, "spawn");
  try {
    expect((await omoPanes([pane], home)).get(pane.pane_id)?.startedAt).toBe(1_000);
    expect(kernel).toHaveBeenCalledWith(4242);
    expect(awaited).not.toHaveBeenCalled();
    expect(blocking).not.toHaveBeenCalled();
  } finally {
    awaited.mockRestore();
    blocking.mockRestore();
    kernel.mockRestore();
    (client.herdrRpc as unknown as { mockRestore(): void }).mockRestore();
    Object.defineProperty(process, "platform", platform);
    rmSync(home, { recursive: true, force: true });
  }
});
