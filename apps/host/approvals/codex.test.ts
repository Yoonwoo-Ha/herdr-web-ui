import { afterEach, describe, expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Server, ServerWebSocket } from "bun";

import { createHash, randomInt } from "node:crypto";
import { chmodSync, readdirSync, symlinkSync } from "node:fs";
import { createViewerSelection, onServedStatus, servedQuestions, servedStatus, servedSelection, servedTurnEnd, servedPlan, servedTurn, servedWaitsOnNone, servesCommands, servedConnection } from "./codex.ts";
import { codexAnswer, codexCard, codexDecision, launcherScript, privateChain, privateFolder, serverArgs, serverSocket, shellScript, supportsCodexServer } from "./codex-server-wire.ts";
import * as wire from "./codex-server-wire.ts";
import { CodexServers, codexSession } from "./codex-servers.ts";
import { prepareCodexShellLaunch } from "./codex-shell.ts";
import { shellHooksFor } from "../herdr-core/terminal-env.ts";
import * as rollout from "../agents/codex/codex.ts";
import * as pi from "../agents/pi/pi.ts";
import { createSubmitText } from "../core/composer.ts";
import * as runtime from "../herdr/runtime-select.ts";
import { connectionData, type Client } from "../core/connections.ts";
import { createPendingDelivery } from "../core/pending.ts";
import * as processStart from "../platform/process-start.ts";
import * as commandSends from "../panes/command-sends.ts";
import { onConversationDelta, type ConversationDeltaMessage } from "../agents/common/conversation-delta.ts";
import { ConversationMonitor } from "../panes/conversation-monitor.ts";
import { paneConversation } from "../panes/conversation.ts";
import { parsePrompt } from "../dialogs/live.ts";
import * as herdr from "../herdr/client.ts";
import { ApprovalHub } from "./hub.ts";
import { paneControl } from "../pane-models/pane-control.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";

// a command approval recorded from Codex 0.171.0 on its own app server (`codex --remote` TUI, read-only sandbox)
const RECORDED = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-approval-0.171.0.json"), "utf8")) as { id: number; method: string; params: Record<string, unknown> };

/**
 * Four commands of the shared check table (short, longer than the pane, a heredoc over lines, quotes and Korean), each
 * as Codex asked it over its app server, as its shell ran it, and its TUI's dialog for it: 0.171.0's recorded in an
 * isolated herdr-core (strace's execve, Codex's shell snapshot aside), 0.177.3's with the TUI in a PTY beside Ovis's
 * client (the shell's own BASH_EXECUTION_STRING).
 */
const commandsOf = (version: string) => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", `codex-app-server-commands-${version}.json`), "utf8")) as
  { shape: string; request: { method: string; params: Record<string, unknown> }; executed: string; screen: string }[];

/**
 * What Codex 0.171.0's server sent Ovis's connection while its real TUI, on the same server, asked a question, ran a
 * subagent and titled the thread aside: the question as resuming the thread brought it back to a client that connected
 * while it waited, then the subagent's turn inside the pane's own. Recorded in an isolated CODEX_HOME.
 */
const STATUS = readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-status-0.171.0.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
const MAIN = "01a210a7-62bd-79a2-9c7b-0c09d625d336";

const roots: string[] = [];
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root(): string {
  // short: a socket's path has at most 104 bytes on macOS
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cx-")));
  roots.push(dir);
  return dir;
}

/** Resolves when `file` holds a line `match` takes, or rejects after `ms`. */
function lineIn(file: string, match: (line: string) => boolean, ms = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const look = () => {
      const found = existsSync(file) ? readFileSync(file, "utf8").split("\n").find(match) : undefined;
      if (found === undefined) return false;
      watcher.close();
      clearTimeout(timer);
      resolve(found);
      return true;
    };
    const watcher = watch(dirname(file), () => void look());
    const timer = setTimeout(() => { watcher.close(); reject(new Error(`no such line in ${file}`)); }, ms);
    look();
  });
}

describe("the command a card shows", () => {
  it("is the script the shell runs, with Codex's /bin/bash -lc and its quoting taken off", () => {
    expect(shellScript("/bin/bash -lc 'ls -la'")).toBe("ls -la");
    expect(shellScript("/bin/bash -c 'touch am-short.flag'")).toBe("touch am-short.flag");
    expect(shellScript(`/bin/zsh -lc 'echo '"'"'Ovis'"'"' "x"'`)).toBe(`echo 'Ovis' "x"`);
    expect(shellScript("/bin/bash -lc 'cat <<'\\''EOF'\\'' > a.txt\nfirst line\n\tthird\nEOF\nwc -l a.txt'"))
      .toBe("cat <<'EOF' > a.txt\nfirst line\n\tthird\nEOF\nwc -l a.txt");
    // a backslash before a line break joins the lines, in double quotes and out of them
    expect(shellScript('/bin/bash -c "printf %s A\\\nB"')).toBe("printf %s AB");
    expect(shellScript("/bin/bash -c ab\\\ncd")).toBe("abcd");
  });

  it("is the command as it is where it is not one shell script, or where the shell would read it otherwise", () => {
    expect(shellScript("ls -la")).toBe("ls -la");
    expect(shellScript("/bin/bash -lc 'ls' extra")).toBe("/bin/bash -lc 'ls' extra");
    expect(shellScript("/bin/bash -lc \"$(evil)\"")).toBe("/bin/bash -lc \"$(evil)\"");
    expect(shellScript("/bin/bash -lc 'unclosed")).toBe("/bin/bash -lc 'unclosed");
    expect(shellScript("python3 -c 'print(1)'")).toBe("python3 -c 'print(1)'");
  });

  it.each(["0.171.0", "0.177.3"])("is, for each command Codex %s asked, what the shell ran, character for character", (version) => {
    const COMMANDS = commandsOf(version);
    expect(COMMANDS.map(({ shape }) => shape)).toEqual(["short", "long", "multi", "quote"]);
    for (const { shape, request, executed } of COMMANDS) expect(codexCard(request.method, request.params)?.command, shape).toBe(executed);
  });

  it.each(["0.171.0", "0.177.3"])("is bound to Codex %s's TUI dialog that shows it, its lines wrapped by the pane, and to no other", (version) => {
    const COMMANDS = commandsOf(version);
    const hub = new ApprovalHub(join(root(), "h"), []);
    cleanups.push(() => hub.stop());
    for (const [at, { shape, request, screen }] of COMMANDS.entries()) {
      const pane = `w1:p${at}`;
      const parsed = parsePrompt("codex", screen);
      expect(parsed?.responder, shape).toBe("codex-approval");
      expect(parsed?.approvalCommand, shape).toBeString();
      expect(parsed?.approvalKind, shape).toBe("command");
      hub.hold(pane, { kind: "codex", decision: codexDecision }, codexCard(request.method, request.params)!, () => {});
      expect(hub.shown(pane, { command: parsed!.approvalCommand!, kind: "command" })?.command, shape).toBe(codexCard(request.method, request.params)!.command);
      const other = COMMANDS[(at + 1) % COMMANDS.length]!;
      expect(hub.shown(pane, { command: parsePrompt("codex", other.screen)!.approvalCommand!, kind: "command" }), shape).toBeNull();
      expect(hub.shown(pane, { command: null, kind: "edit" }), shape).toBeNull();
    }
  });

  it("binds a dialog that does not show its command only to the one request of its kind held", () => {
    const hub = new ApprovalHub(join(root(), "h"), []);
    cleanups.push(() => hub.stop());
    const source = { kind: "codex", decision: codexDecision };
    const make = codexCard(RECORDED.method, { ...RECORDED.params, command: "/bin/bash -lc 'make check'" })!;
    hub.hold("w1:p1", source, make, () => {});
    expect(hub.shown("w1:p1", { command: null, kind: "command" })?.command).toBe("make check");
    hub.hold("w1:p1", source, codexCard(RECORDED.method, { ...RECORDED.params, command: "/bin/bash -lc 'printf innocuous'" })!, () => {});
    // a clipped `$ make…` with two held: the screen cannot say which it is
    expect(hub.shown("w1:p1", { command: null, kind: "command" })).toBeNull();
    expect(hub.shown("w1:p1", { command: "make check", kind: "command" })?.command).toBe("make check");
  });

  it("comes from the recorded request with its reason and where it runs", () => {
    expect(codexCard(RECORDED.method, RECORDED.params))
      .toEqual({ command: "ls -la", description: "Do you approve running ls -la in the workspace with escalated permissions?\nin /home/user/work", dialog: "command" });
  });

  // Each server used a read-only sandbox. On 0.178.0 a prompt rule for touch triggered the approval
  // during a second client's turn beside the TUI. Earlier recordings used on-request approvals.
  it.each(["0.172.0", "0.173.0", "0.174.0", "0.177.3", "0.178.0"])("comes the same way from Codex %s's request, and answers it the same way", (version) => {
    const recorded = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", `codex-app-server-approval-${version}.json`), "utf8")) as typeof RECORDED;
    expect(codexCard(recorded.method, recorded.params)).toEqual({ command: "touch ovis-probe.txt", description: `${String(recorded.params["reason"])}\nin /home/user/work`, dialog: "command" });
    expect(codexAnswer(recorded.method, recorded.params, "allow")).toEqual({ decision: "accept" });
    expect(codexAnswer(recorded.method, recorded.params, "deny")).toEqual({ decision: "cancel" });
  });

  it("tells two runs of one command apart by where they run and what more they may do", () => {
    const elsewhere = codexCard(RECORDED.method, { ...RECORDED.params, cwd: "/srv/other", environmentId: "remote-1", additionalPermissions: { network: { enabled: true }, fileSystem: { read: null, write: ["/srv"] } } });
    expect(elsewhere?.description).toBe("Do you approve running ls -la in the workspace with escalated permissions?\nin /srv/other\nenvironment: remote-1\nwith network: on\nwith write: /srv");
    expect(codexCard(RECORDED.method, { ...RECORDED.params, additionalPermissions: { network: null, fileSystem: { read: null, write: null, entries: [{ path: "/x" }] } } })).toBeNull();
  });

  it("leaves to the TUI a command of another kind, a network approval, and an edit whose changes were not announced", () => {
    expect(codexCard(RECORDED.method, { ...RECORDED.params, kind: "writeStdin" })).toBeNull();
    expect(codexCard(RECORDED.method, { ...RECORDED.params, networkApprovalContext: { host: "example.com" } })).toBeNull();
    expect(codexCard("item/fileChange/requestApproval", { itemId: "i1", reason: null })).toBeNull();
    expect(codexCard("item/tool/requestUserInput", RECORDED.params)).toBeNull();
  });

  it("shows an edit with its announced changes and permissions spelled out, and leaves an MCP server's form to the TUI", () => {
    const changes = new Map([["i1", [{ path: "/w/a.txt", kind: "add", diff: "+hello" }, { path: "/w/b.txt", kind: "update", diff: "-x\n+y", movePath: "/elsewhere/b.txt" }]]]);
    expect(codexCard("item/fileChange/requestApproval", { itemId: "i1", reason: "outside the workspace" }, changes))
      .toEqual({ command: "add /w/a.txt\n+hello\nupdate /w/b.txt -> /elsewhere/b.txt\n-x\n+y", description: "outside the workspace", dialog: "edit" });
    expect(codexCard("item/permissions/requestApproval", { reason: "needs the net", permissions: { network: { enabled: true }, fileSystem: { read: null, write: ["/srv"] } } }))
      .toEqual({ command: "network: on\nwrite: /srv", description: "needs the net", dialog: "grant" });
    expect(codexCard("item/permissions/requestApproval", { reason: "nothing", permissions: { network: null, fileSystem: null } })).toBeNull();
    expect(codexCard("mcpServer/elicitation/request", { mode: "form", serverName: "deploy", message: "Ship it?", requestedSchema: { type: "object", properties: {} } })).toBeNull();
  });
});

describe("a card's answer", () => {
  it("is accept for Yes, and for No what the TUI's No sends, which stops the turn", () => {
    expect(codexDecision("Yes, proceed (y)")).toBe("allow");
    expect(codexDecision("No, and tell Codex what to do differently (esc)")).toBe("deny");
    expect(codexDecision("Yes, and don't ask again for commands that start with `ls -la` (p)")).toBeNull();
    // the native answer grants for the turn: Codex 0.171.0's other grants go to the dialog as their keys
    expect(codexDecision("Yes, grant these permissions for this turn (y)")).toBe("allow");
    expect(codexDecision("Yes, grant these permissions for this session (s)")).toBeNull();
    expect(codexDecision("Yes, grant for this turn with strict auto review (r)")).toBeNull();
    expect(codexDecision("Yes, provide the requested info")).toBeNull();
    expect(codexAnswer(RECORDED.method, RECORDED.params, "allow")).toEqual({ decision: "accept" });
    expect(codexAnswer(RECORDED.method, RECORDED.params, "deny")).toEqual({ decision: "cancel" });
    expect(codexAnswer(RECORDED.method, { availableDecisions: ["accept", "decline"] }, "deny")).toEqual({ decision: "decline" });
    expect(codexAnswer("item/permissions/requestApproval", { permissions: { network: { enabled: true }, fileSystem: null } }, "allow"))
      .toEqual({ permissions: { network: { enabled: true } }, scope: "turn" });
    expect(codexAnswer("item/permissions/requestApproval", { permissions: { network: { enabled: true }, fileSystem: null } }, "deny")).toEqual({ permissions: {}, scope: "turn" });
  });
});

describe("which launches run on their own server", () => {
  it("takes only the Codex versions measured, and the arguments Ovis launches with", () => {
    expect(supportsCodexServer("0.169.0")).toBe(true);
    expect(supportsCodexServer("0.171.0")).toBe(true);
    expect(supportsCodexServer("0.172.0")).toBe(true);
    expect(supportsCodexServer("0.173.0")).toBe(true);
    expect(supportsCodexServer("0.174.0")).toBe(true);
    expect(supportsCodexServer("0.175.0")).toBe(true);
    expect(supportsCodexServer("0.176.1")).toBe(true);
    expect(supportsCodexServer("0.177.3")).toBe(true);
    expect(supportsCodexServer("0.178.0")).toBe(true);
    expect(supportsCodexServer("0.179.0")).toBe(true);
    expect(supportsCodexServer("0.168.9")).toBe(false);
    expect(supportsCodexServer("0.179.1")).toBe(false);
    // read as the server's initialize names it: a suffix neither lets a version through nor keeps one out
    expect(supportsCodexServer("0.179.1+vendor")).toBe(false);
    expect(supportsCodexServer("0.180.0-alpha.6")).toBe(false);
    expect(supportsCodexServer("0.177.0-alpha.5")).toBe(true);
    expect(serverArgs(["--sandbox", "read-only", "--ask-for-approval", "on-request", "--model", "gpt-6", "-c", "model_reasoning_effort=high", "--", "hi -c x"]))
      .toEqual({ server: ["-c", "model_reasoning_effort=high"], tui: ["--sandbox", "read-only", "--ask-for-approval", "on-request", "--model", "gpt-6", "-c", "model_reasoning_effort=high", "--", "hi -c x"] });
    expect(serverArgs(["--config=a=1", "--enable", "x"])?.server).toEqual(["--config", "a=1", "--enable", "x"]);
    expect(serverArgs(["resume", "abc"])).toBeNull();
    expect(serverArgs(["--remote", "ws://x"])).toBeNull();
    expect(serverArgs(["-c"])).toBeNull();
  });

  it("writes a launcher of this account only for a measured version, and none otherwise", () => {
    const hub = new ApprovalHub(join(root(), "h"), []);
    const servers = new CodexServers(hub, { tmp: root() });
    cleanups.push(() => servers.stop());
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => { warned.mockRestore(); });
    // versions no other run of this process has launched: the log names each once per process
    const older = `0.168.${randomInt(1_000, 1_000_000)}`, newer = `0.179.${randomInt(1_000, 1_000_000)}`;
    expect(servers.launch("w1:p1", ["--model", "m"], older)).toBeNull();
    expect(servers.launch("w1:p1", ["--model", "m"], newer)).toBeNull();
    expect(servers.launch("w1:p1", ["--model", "m"], `${newer}-alpha.1`)).toBeNull();
    expect(warned.mock.calls.map(([line]) => String(line).match(/Codex (\S+) is outside/)?.[1])).toEqual([older, newer]);
    expect(servers.launch("w1:p1", ["--model", "m"], "0.174.0")).not.toBeNull();
    expect(servers.launch("w1:p1", ["--model", "m"], "0.179.0")).not.toBeNull();
    expect(servers.launch("w1:p1", ["resume", "x"], "0.171.0")).toBeNull();
    expect(servers.launch("w1:p1", ["--model", "m"], null)).toBeNull();
    const program = servers.launch("w1:p1", ["--model", "m"], "0.171.0")!;
    expect(statSync(program).mode & 0o777).toBe(0o700);
    expect(statSync(dirname(program)).mode & 0o777).toBe(0o700);
    expect(readFileSync(program, "utf8")).toContain(`codex --remote "unix://$socket" '--model' 'm'`);
  });

  it("drops only the launch that failed: its folder, and the pane's wait while the pane is still that launch's", () => {
    const hub = new ApprovalHub(join(root(), "h"), []);
    const tmp = root();
    const servers = new CodexServers(hub, { tmp });
    cleanups.push(() => servers.stop());
    const first = servers.launch("w1:p1", [], "0.171.0")!;
    const second = servers.launch("w1:p1", [], "0.171.0")!;
    servers.abandon("w1:p1", first);
    expect(existsSync(dirname(first))).toBe(false);
    expect(existsSync(second)).toBe(true);
    // the pane is the second launch's still: its server is waited for
    writeFileSync(join(dirname(second), "elsewhere"), "");
    servers.abandon("w1:p1", join(tmp, "not-a-launch", "launch"));
    servers.abandon("w1:p1", second);
    expect(existsSync(dirname(second))).toBe(false);
  });
});

describe("where the launcher is written", () => {
  it("is a folder no other account can rename entries in", () => {
    const mine = 1000;
    const tmp = [{ uid: 0, mode: 0o755 }, { uid: 0, mode: 0o1777 }];
    expect(privateChain(tmp, mine)).toBe(true);
    expect(privateChain([{ uid: 0, mode: 0o755 }, { uid: mine, mode: 0o755 }], mine)).toBe(true);
    // writable by all or by a group, which another account may share: only a sticky one is private
    for (const mode of [0o777, 0o775, 0o770]) {
      expect(privateChain([{ uid: 0, mode: 0o755 }, { uid: mine, mode }], mine), mode.toString(8)).toBe(false);
      expect(privateChain([{ uid: 0, mode: 0o755 }, { uid: mine, mode: mode | 0o1000 }], mine), mode.toString(8)).toBe(true);
    }
    // a folder no other account can pass through shields what is under it
    expect(privateChain([{ uid: 0, mode: 0o755 }, { uid: mine, mode: 0o700 }, { uid: mine, mode: 0o777 }], mine)).toBe(true);
    // another account's folder on the way, or a writable one above a private one
    expect(privateChain([{ uid: 0, mode: 0o755 }, { uid: 1001, mode: 0o755 }, { uid: mine, mode: 0o700 }], mine)).toBe(false);
    expect(privateChain([{ uid: 0, mode: 0o755 }, { uid: mine, mode: 0o777 }, { uid: mine, mode: 0o700 }], mine)).toBe(false);

    // the path as resolved, not a link to it; none for a folder that is not there
    const dir = root();
    const real = join(dir, "real");
    mkdirSync(real, { mode: 0o700 });
    symlinkSync(real, join(dir, "link"));
    expect(privateFolder(join(dir, "link"))).toBe(real);
    expect(privateFolder(join(dir, "none"))).toBeNull();
  });
});

describe("the server's socket", () => {
  const listen = (path: string) => {
    const listener = Bun.listen({ unix: path, socket: { data() {} } });
    cleanups.push(() => listener.stop(true));
  };

  it("is the socket itself, or a link to the socket named for its path in a folder of this account only", () => {
    const dir = root();
    listen(join(dir, "own.sock"));
    expect(serverSocket(join(dir, "own.sock"))).toBe(true);
    const rendezvous = join(dir, "r");
    mkdirSync(rendezvous, { mode: 0o700 });
    const link = join(dir, "codex.sock");
    const target = join(rendezvous, createHash("sha256").update(link).digest("hex"));
    listen(target);
    symlinkSync(target, link);
    expect(serverSocket(link)).toBe(true);
  });

  it("is no link elsewhere, no folder others can write in, and no file", () => {
    const dir = root();
    const open = join(dir, "open");
    mkdirSync(open, { mode: 0o700 });
    const elsewhere = join(dir, "elsewhere.sock");
    const misnamed = join(open, "someone-else");
    listen(misnamed);
    symlinkSync(misnamed, elsewhere);
    expect(serverSocket(elsewhere)).toBe(false);
    const shared = join(dir, "shared.sock");
    const target = join(open, createHash("sha256").update(shared).digest("hex"));
    listen(target);
    symlinkSync(target, shared);
    chmodSync(open, 0o777);
    expect(serverSocket(shared)).toBe(false);
    writeFileSync(join(dir, "file.sock"), "");
    expect(serverSocket(join(dir, "file.sock"))).toBe(false);
    expect(serverSocket(join(dir, "none.sock"))).toBe(false);
  });
});

describe("the launcher", () => {
  /** A `codex` that logs how it was run; as `app-server` it listens on its socket until stopped, unless told to fail. */
  function stubCodex(dir: string): { bin: string; log: string } {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const log = join(dir, "codex.log");
    writeFileSync(join(bin, "stub.ts"), `
import { appendFileSync } from "node:fs";
const log = (line: string) => appendFileSync(${JSON.stringify(log)}, line + "\\n");
const args = process.argv.slice(2);
log(JSON.stringify(args));
if (args[0] === "app-server" && process.env.STUB_NO_SOCKET !== "1") {
  const path = args[args.indexOf("--listen") + 1]!.slice("unix://".length);
  const server = Bun.listen({ unix: path, socket: { data() {} } });
  process.on("SIGTERM", () => { log("server stopped"); server.stop(true); process.exit(0); });
}
`);
    writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} --no-env-file ${JSON.stringify(join(bin, "stub.ts"))} "$@"\n`, { mode: 0o755 });
    return { bin, log };
  }

  async function run(dir: string, env: Record<string, string> = {}, viewer?: readonly string[]) {
    const { bin, log } = stubCodex(dir);
    const folder = join(dir, "run");
    mkdirSync(folder, { mode: 0o700 });
    const program = join(folder, "launch");
    writeFileSync(program, launcherScript(folder, ["-c", "a=1"], ["--model", "m", "-c", "a=1", "--", "it's ok"], ["--model", "m", "-c", "a=1", "--", "it's ok"], viewer), { mode: 0o700 });
    // a session of its own, as a pane's shell gives it its own terminal: its job control must not take the test runner's
    const launcher = Bun.spawn([program], { env: { PATH: `${bin}:/usr/bin:/bin`, ...env }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    return { folder, log, exited: await launcher.exited };
  }

  it("starts the server on a socket in its folder, the TUI on it, then stops the server and removes the folder", async () => {
    const dir = root();
    const { folder, log, exited } = await run(dir);
    expect(exited).toBe(0);
    await lineIn(log, (line) => line === "server stopped");
    const runs = readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("[")).map((line) => JSON.parse(line) as string[]);
    expect(runs).toEqual([
      ["app-server", "-c", "a=1", "--listen", `unix://${folder}/codex.sock`],
      ["--remote", `unix://${folder}/codex.sock`, "--model", "m", "-c", "a=1", "--", "it's ok"],
    ]);
    expect(existsSync(folder)).toBe(false);
  });

  it("removes the folder though its viewer still writes there once it is told to stop", async () => {
    const dir = root();
    const viewer = join(dir, "viewer.ts");
    writeFileSync(viewer, `import { mkdirSync, writeFileSync } from "node:fs";
const folder = process.argv[2]!;
process.on("SIGTERM", () => {
  // each write lands while rm empties the folder, so its rmdir finds one more
  try { for (let at = 0, end = Date.now() + 200; Date.now() < end; at++) mkdirSync(folder + "/late-" + at); } catch {}
  process.exit(0);
});
setInterval(() => {}, 1000);
writeFileSync(folder + "/viewing", "");
`);
    const { folder, exited } = await run(dir, {}, [process.execPath, "--no-env-file", viewer]);
    expect(exited).toBe(0);
    expect(existsSync(folder)).toBe(false);
  });

  it("starts plain codex with the launch's arguments when the server does not come up", async () => {
    const dir = root();
    const { folder, log, exited } = await run(dir, { STUB_NO_SOCKET: "1" });
    expect(exited).toBe(0);
    const runs = readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("[")).map((line) => JSON.parse(line) as string[]);
    expect(runs).toEqual([["app-server", "-c", "a=1", "--listen", `unix://${folder}/codex.sock`], ["--model", "m", "-c", "a=1", "--", "it's ok"]]);
    expect(existsSync(folder)).toBe(false);
  });
});

describe("Ovis on the pane's Codex server", () => {
  type Message = Record<string, unknown>;

  /** A Codex app server of `version` on the launch's socket: what Ovis sends comes in order, and the test sends as Codex. */
  function codexServer(program: string, version = "0.171.0", loaded: string[] = [], threads: Record<string, Message | (() => Message)> = {}) {
    const received: Message[] = [];
    const waiting: { match: (message: Message) => boolean; resolve: (message: Message) => void }[] = [];
    let client: ServerWebSocket<undefined> | null = null;
    const connected = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    const resumeErrors = new Set<string>();
    const resumed = new Map<string, Message>();
    const server: Server<undefined> = Bun.serve({
      unix: join(dirname(program), "codex.sock"),
      fetch: (request, bun) => bun.upgrade(request) ? undefined : new Response("no", { status: 400 }),
      websocket: {
        open(socket) { client = socket; connected.resolve(); },
        close() { closed.resolve(); },
        message(socket, data) {
          const message = JSON.parse(String(data)) as Message;
          received.push(message);
          for (const wait of [...waiting]) if (wait.match(message)) { waiting.splice(waiting.indexOf(wait), 1); wait.resolve(message); }
          const params = (message["params"] ?? {}) as Message;
          if (message["method"] === "initialize") socket.send(JSON.stringify({ id: message["id"], result: { userAgent: `ovis/${version} (Ubuntu; x86_64) xterm (ovis; 0)` } }));
          if (message["method"] === "thread/loaded/list") socket.send(JSON.stringify({ id: message["id"], result: { data: loaded, nextCursor: null } }));
          if (message["method"] === "thread/read") {
            const entry = threads[String(params["threadId"])];
            const read = typeof entry === "function" ? entry() : entry;
            socket.send(JSON.stringify(read === undefined ? { id: message["id"], error: { code: -32600, message: "thread not loaded" } } : { id: message["id"], result: read }));
          }
          if (message["method"] === "thread/resume") {
            const refused = resumeErrors.delete(String(params["threadId"]));
            socket.send(JSON.stringify(refused ? { id: message["id"], error: { code: -32600, message: "no rollout found" } } : { id: message["id"], result: resumed.get(String(params["threadId"])) ?? {} }));
          }
        },
      },
    });
    cleanups.push(() => server.stop(true));
    return {
      received, connected: connected.promise, closed: closed.promise,
      send: (message: Message) => client!.send(JSON.stringify(message)),
      next: (match: (message: Message) => boolean) => new Promise<Message>((resolve) => {
        const found = received.find(match);
        if (found) resolve(found);
        else waiting.push({ match, resolve });
      }),
      refuseResume: (threadId: string) => resumeErrors.add(threadId),
      /** What resuming `threadId` answers: the thread as Codex describes it. */
      resumeWith: (threadId: string, thread: Message, settings: Message = {}) => resumed.set(threadId, { ...settings, thread }),
      drop: () => client!.close(),
    };
  }

  it("polls until Codex connects when macOS reports only the launch file, then stops", async () => {
    const hub = new ApprovalHub(join(root(), "h"), []);
    let watching = true;
    const servers = new CodexServers(hub, {
      tmp: root(),
      watchLaunch: (_dir, changed) => {
        changed("launch");
        return () => { watching = false; };
      },
    });
    cleanups.push(() => { servers.stop(); hub.stop(); });
    const looked = spyOn(wire, "serverSocket");
    jest.useFakeTimers();
    let codex: ReturnType<typeof codexServer>;
    try {
      const program = servers.launch("w1:p1", [], "0.171.0")!;
      jest.advanceTimersByTime(wire.SOCKET_LOOK_MS);
      expect(looked).toHaveBeenCalledTimes(1);
      expect(servers.connection("w1:p1")).toBeNull();
      codex = codexServer(program);
      jest.advanceTimersByTime(wire.SOCKET_LOOK_MS);
      expect(servers.connection("w1:p1")).not.toBeNull();
      expect(watching).toBe(false);
      jest.advanceTimersByTime(3 * wire.SOCKET_LOOK_MS);
      expect(looked).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
      looked.mockRestore();
    }
    await codex.connected;
  });

  function launched(version = "0.171.0", loaded: string[] = [], threads: Record<string, Message | (() => Message)> = {}) {
    const waiting: (() => void)[] = [];
    const settling: (() => void)[] = [];
    const failures: (string | null)[] = [];
    const hub = new ApprovalHub(join(root(), "h"), [], { onHeld: () => waiting.shift()?.(), onSettled: () => settling.shift()?.(),
      onTurn: (_pane, _kind, event) => { if ("failed" in event && event.failed) failures.push(event.prompt); } });
    const servers = new CodexServers(hub, { tmp: root() });
    cleanups.push(() => { servers.stop(); hub.stop(); });
    const program = servers.launch("w1:p1", ["--model", "m"], "0.171.0")!;
    const codex = codexServer(program, version, loaded, threads);
    const held = () => new Promise<void>((resolve) => waiting.push(resolve));
    const settled = () => new Promise<void>((resolve) => settling.push(resolve));
    return { hub, servers, codex, held, settled, failures, program };
  }

  /** Codex runs thread `id`: Ovis subscribes to it. */
  async function running(codex: ReturnType<typeof codexServer>, id = "t1") {
    await codex.next((message) => message["method"] === "thread/loaded/list");
    codex.send({ method: "thread/started", params: { thread: { id, parentThreadId: null, ephemeral: false } } });
    codex.send({ method: "thread/status/changed", params: { threadId: id, status: { type: "active", activeFlags: [] } } });
    await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === id);
  }

  it("subscribes to a thread as it runs, again where Codex refused it before its first turn, and to none twice", async () => {
    const { codex } = launched();
    await codex.next((message) => message["method"] === "thread/loaded/list");
    codex.refuseResume("t1");
    codex.send({ method: "thread/status/changed", params: { threadId: "t1", status: { type: "active", activeFlags: [] } } });
    const first = await codex.next((message) => message["method"] === "thread/resume");
    expect(first["params"]).toEqual({ threadId: "t1", excludeTurns: true });
    codex.send({ method: "thread/status/changed", params: { threadId: "t1", status: { type: "active", activeFlags: ["waitingOnApproval"] } } });
    await codex.next((message) => message["method"] === "thread/resume" && message !== first);
    codex.send({ method: "thread/status/changed", params: { threadId: "t1", status: { type: "active", activeFlags: [] } } });
    codex.send({ method: "thread/status/changed", params: { threadId: "t2", status: { type: "active", activeFlags: [] } } });
    await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === "t2");
    expect(codex.received.filter((message) => message["method"] === "thread/resume").map((message) => (message["params"] as Message)["threadId"])).toEqual(["t1", "t1", "t2"]);
  });

  it("holds an approval as its card and answers Yes as accept", async () => {
    const { hub, codex, held } = launched();
    await running(codex);
    const holding = held();
    codex.send({ ...RECORDED, params: { ...RECORDED.params, threadId: "t1" } });
    await holding;
    const [card] = hub.held("w1:p1");
    expect(card).toMatchObject({ kind: "codex", command: "ls -la", description: "Do you approve running ls -la in the workspace with escalated permissions?\nin /home/user/work" });
    expect(hub.settle("w1:p1", card!.id, "allow")).toBe(true);
    expect(await codex.next((message) => message["id"] === RECORDED.id && "result" in message)).toEqual({ id: RECORDED.id, result: { decision: "accept" } });
  });

  it("requires a fresh answer for a Codex 0.179.0 retry outside the sandbox, even for the same command item", async () => {
    const { first, retry, firstScreen, retryScreen } = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-retry-0.179.0.json"), "utf8")) as
      { first: typeof RECORDED; retry: typeof RECORDED; firstScreen: string; retryScreen: string };
    const { hub, codex, held } = launched("0.179.0");
    await running(codex, String(first.params["threadId"]));
    const show = async (request: typeof RECORDED, screen: string) => {
      const waiting = held();
      codex.send(request);
      await waiting;
      const parsed = parsePrompt("codex", screen);
      expect(parsed?.responder).toBe("codex-approval");
      expect(parsed?.approvalCommand).toBe("touch ovis-probe.txt");
      const dialog = { command: parsed!.approvalCommand!, kind: "command" };
      return { dialog, card: hub.shown("w1:p1", dialog)! };
    };
    const initial = await show(first, firstScreen);
    expect(hub.answer("w1:p1", initial.dialog, initial.card.id, "allow")).toBe(true);
    expect(await codex.next((message) => message["id"] === first.id && "result" in message)).toEqual({ id: first.id, result: { decision: "accept" } });
    codex.send({ method: "serverRequest/resolved", params: { threadId: first.params["threadId"], requestId: first.id } });
    const again = await show(retry, retryScreen);
    expect(again.card.description).toContain("retry without sandbox?");
    expect(hub.answer("w1:p1", again.dialog, initial.card.id, "allow")).toBe(false);
    expect(hub.answer("w1:p1", again.dialog, again.card.id, "deny")).toBe(true);
    expect(await codex.next((message) => message["id"] === retry.id && "result" in message)).toEqual({ id: retry.id, result: { decision: "cancel" } });
  });

  it("answers No as the TUI's No, which stops the turn", async () => {
    const { hub, codex, held } = launched();
    await running(codex);
    const holding = held();
    codex.send({ ...RECORDED, params: { ...RECORDED.params, threadId: "t1" } });
    await holding;
    hub.settle("w1:p1", hub.held("w1:p1")[0]!.id, "deny");
    expect(await codex.next((message) => message["id"] === RECORDED.id && "result" in message)).toEqual({ id: RECORDED.id, result: { decision: "cancel" } });
  });

  it("releases a card the TUI answered first, and sends nothing for it", async () => {
    const { hub, codex, held } = launched();
    await running(codex);
    const holding = held();
    codex.send({ ...RECORDED, params: { ...RECORDED.params, threadId: "t1" } });
    await holding;
    const { id } = hub.held("w1:p1")[0]!;
    codex.send({ method: "serverRequest/resolved", params: { threadId: "t1", requestId: RECORDED.id } });
    // a request Ovis sends after the notification is read after it
    codex.send({ method: "thread/status/changed", params: { threadId: "t9", status: { type: "active", activeFlags: [] } } });
    await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === "t9");
    expect(hub.held("w1:p1")).toEqual([]);
    expect(hub.settle("w1:p1", id, "allow")).toBe(false);
    expect(codex.received.filter((message) => message["id"] === RECORDED.id)).toEqual([]);
  });

  it("answers no other request, and releases what it holds when the server goes", async () => {
    const { hub, codex, held, settled } = launched();
    await running(codex);
    codex.send({ id: 7, method: "item/tool/requestUserInput", params: { threadId: "t1", questions: [] } });
    const holding = held();
    codex.send({ ...RECORDED, params: { ...RECORDED.params, threadId: "t1" } });
    await holding;
    expect(hub.held("w1:p1")).toHaveLength(1);
    const released = settled();
    codex.drop();
    await released;
    expect(hub.held("w1:p1")).toEqual([]);
    expect(codex.received.filter((message) => message["id"] === 7 || message["id"] === RECORDED.id)).toEqual([]);
  });

  it("tells each turn's end as the server says it, its subagents' turns aside", async () => {
    const { codex } = launched();
    await running(codex);
    let subagents = 0;
    // a subagent's thread runs: Ovis subscribes to it too, and reads it after what came before
    const subagentRuns = async () => {
      const id = `s${++subagents}`;
      codex.send({ method: "thread/started", params: { thread: { id, parentThreadId: "t1", ephemeral: false } } });
      codex.send({ method: "thread/status/changed", params: { threadId: id, status: { type: "active", activeFlags: [] } } });
      codex.send({ method: "turn/completed", params: { threadId: id, turn: { id: `${id}u`, status: "completed", error: null } } });
      await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === id);
    };
    expect(servedTurnEnd("w1:p1")).toBe("running");
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "failed", error: { message: "usage limit" } } } });
    await subagentRuns();
    expect(servedTurnEnd("w1:p1")).toBe("failed");
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u2" } } });
    await subagentRuns();
    expect(servedTurnEnd("w1:p1")).toBe("running");
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u2", status: "completed", error: null } } });
    await subagentRuns();
    expect(servedTurnEnd("w1:p1")).toBe("answered");
  });

  /** Resolves once Ovis has read everything sent before: it subscribes to a subagent's thread only after reading it. */
  let barriers = 0;
  async function read(codex: ReturnType<typeof codexServer>) {
    const id = `b${++barriers}`;
    codex.send({ method: "thread/started", params: { thread: { id, parentThreadId: "x", ephemeral: false } } });
    codex.send({ method: "thread/status/changed", params: { threadId: id, status: { type: "active", activeFlags: [] } } });
    await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === id);
  }

  it("keeps late fragments and completions out of the current Chat reply", async () => {
    const { codex } = launched("0.179.0");
    await running(codex);
    await read(codex);
    const frames: ConversationDeltaMessage[] = [];
    cleanups.push(onConversationDelta(frame => { if (frame.pane_id === "w1:p1") frames.push(frame); }));
    const turn = (method: string, id: string) => codex.send({ method, params: { threadId: "t1", turn: { id, status: "completed" } } });
    const delta = (method: string, turnId: string, delta: string) => codex.send({ method, params: { threadId: "t1", turnId, itemId: turnId, delta } });
    turn("turn/started", "first");
    turn("turn/completed", "first");
    delta("item/agentMessage/delta", "first", "late text");
    delta("item/reasoning/textDelta", "first", "late thought");
    turn("turn/started", "second");
    delta("item/agentMessage/delta", "second", "new");
    delta("item/agentMessage/delta", "earlier", "out of order");
    turn("turn/completed", "first");
    codex.send({ method: "thread/status/changed", params: { threadId: "t1", status: { type: "idle" } } });
    turn("turn/completed", "earlier");
    await read(codex);
    const whileRunning = servedTurnEnd("w1:p1");
    delta("item/reasoning/summaryTextDelta", "first", "late summary");
    delta("item/agentMessage/delta", "second", " reply");
    turn("turn/completed", "second");
    await read(codex);
    expect(frames.map(frame => frame.delta).join("")).toBe("new reply");
    expect(frames.filter(frame => frame.final)).toHaveLength(2);
    expect(whileRunning).toBe("running");
    expect(servedTurnEnd("w1:p1")).toBe("answered");
  });

  it("does not advertise a writable target for a legacy TUI whose loaded threads are ambiguous", async () => {
    const { servers, program, codex } = launched("0.177.3", ["first", "second"]);
    await running(codex, "second");
    expect(servers.foreground("w1:p1", 11, ["codex", "--remote", `unix://${dirname(program)}/codex.sock`])).toBeNull();
    expect(servers.connection("w1:p1")).not.toBeNull();
  });

  it("only reports the selection to the exact pane, foreground PID and private Codex TUI", async () => {
    const { servers, program, codex } = launched();
    await running(codex);
    const viewer = createViewerSelection(dirname(program));
    viewer.request(JSON.stringify({ method: "thread/start", id: 1, params: { threadSource: "user" } }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: "t1" } } }));
    const argv = ["codex", "--remote", `unix://${dirname(program)}/view.sock`];
    expect(servers.foreground("w1:p1", 11, argv)).toMatchObject({ agent: "codex", source: "ovis:codex", value: "t1", selection: expect.any(String) });
    expect(servers.foreground("w1:p1", 12, argv)).toBeNull();
    expect(servedSelection("w1:p1")).toBeNull();
    expect(servers.connection("w1:p1")).toBeNull();
    expect(servers.foreground("other", 11, argv)).toBeNull();
    expect(servers.foreground("w1:p1", 11, ["echo", ...argv])).toBeNull();
    expect(servers.foreground("w1:p1", 11, ["codex", "--", ...argv])).toBeNull();
  });

  it("adopts a marked shell launch once, refusing a second pane on the same socket", async () => {
    const enabled = process.env["OVIS_CODEX_SHELL"];
    const { servers } = launched();
    const host = crypto.randomUUID();
    const program = prepareCodexShellLaunch([], "0.177.3", root(), host)!;
    const view = join(dirname(program), "view.sock");
    const listener = Bun.serve({ unix: view, fetch: () => new Response(null, { status: 403 }) });
    cleanups.push(() => listener.stop(true));
    const viewer = createViewerSelection(dirname(program));
    viewer.request(JSON.stringify({ method: "thread/start", id: 1, params: { threadSource: "user" } }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: "shell-thread" } } }));
    const argv = ["codex", "--remote", `unix://${view}`];
    const codex = codexServer(program);
    try {
      process.env["OVIS_CODEX_SHELL"] = "0";
      expect(servers.foreground("other", 12, argv, host)).toBeNull();
      expect(servers.launchedHere("other")).toBe(false);
      process.env["OVIS_CODEX_SHELL"] = "1";
      expect(servers.foreground("other", 12, argv, host)).toBeNull();
      await running(codex, "shell-thread");
      const selection = servers.foreground("other", 12, argv, host);
      expect(selection).toMatchObject({ source: "ovis:codex", value: "shell-thread" });
      expect(servers.foreground("other", 12, argv, host)).toEqual(selection);
      expect(servers.foreground("third", 13, argv, host)).toBeNull();
      expect(servers.launchedHere("third")).toBe(false);
    } finally {
      if (enabled === undefined) delete process.env["OVIS_CODEX_SHELL"];
      else process.env["OVIS_CODEX_SHELL"] = enabled;
    }
  });

  it("recovers the viewer's selection after a shell host restart only in the same state folder", async () => {
    const hooks = join(root(), "shell");
    const previous = Bun.spawnSync([process.execPath, "--no-env-file", "-e", `
      import { shellHooksFor, writeShellHooks } from "./terminal-env.ts";
      const hooks = shellHooksFor(process.argv.at(-1), { OVIS_CODEX_SHELL: "1" });
      writeShellHooks(hooks.dir, hooks.codexHost);
    `, hooks], { cwd: join(import.meta.dir, "../herdr-core") });
    expect(previous.exitCode).toBe(0);
    const host = /OVIS_CODEX_HOST=(\S+)/.exec(readFileSync(join(hooks, "codex.sh"), "utf8"))![1]!;
    const program = prepareCodexShellLaunch([], "0.177.3", root(), host)!;
    const view = join(dirname(program), "view.sock");
    const listener = Bun.serve({ unix: view, fetch: () => new Response(null, { status: 403 }) });
    cleanups.push(() => listener.stop(true));
    const viewer = createViewerSelection(dirname(program));
    viewer.request(JSON.stringify({ method: "thread/resume", id: 1, params: { threadId: "chosen" } }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: "chosen" } } }));
    const codex = codexServer(program, "0.177.3", ["other", "chosen"]);
    const argv = ["codex", "--remote", `unix://${view}`];
    const hub = new ApprovalHub(join(root(), "h"), []);
    const servers = new CodexServers(hub);
    cleanups.push(() => { servers.stop(); hub.stop(); });
    const enabled = process.env["OVIS_CODEX_SHELL"];
    process.env["OVIS_CODEX_SHELL"] = "1";
    try {
      const restart = (dir: string) => codexSession(shellHooksFor(dir, process.env).codexHost);
      const unrelated = restart(join(root(), "shell"));
      expect(unrelated("pane", 12, argv)).toBeNull();
      expect(servers.launchedHere("pane")).toBe(false);
      const recover = async () => {
        const session = restart(hooks);
        expect(session("pane", 12, argv)).toBeNull();
        expect(servers.launchedHere("pane")).toBe(true);
        await codex.next(message => message["method"] === "thread/loaded/list");
        await read(codex);
        const selected = session("pane", 12, argv);
        expect(selected).toMatchObject({ source: "ovis:codex", value: "chosen", selection: expect.any(String) });
        return selected?.selection;
      };
      const before = await recover();
      servers.forget("pane");
      await codex.closed;
      codex.received.length = 0;
      expect(await recover()).not.toBe(before);
    } finally {
      if (enabled === undefined) delete process.env["OVIS_CODEX_SHELL"];
      else process.env["OVIS_CODEX_SHELL"] = enabled;
    }
  });

  it("keeps the selected parent conversation when a child sends it a message", async () => {
    const { servers, program, codex } = launched("0.179.0", ["main", "child"], {
      main: { thread: { id: "main", path: "main.jsonl", status: { type: "active" } } },
      child: { thread: { id: "child", path: "child.jsonl", parentThreadId: "main" } },
    });
    const dir = dirname(program);
    const viewer = createViewerSelection(dir);
    const argv = ["codex", "--remote", `unix://${dir}/view.sock`];
    viewer.request(JSON.stringify({ method: "thread/start", id: 1, params: { threadSource: "user" } }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: "main" } } }));
    servers.foreground("w1:p1", 123, argv);
    await request(codex, "thread/resume");
    const selected = servedSelection("w1:p1");
    expect(selected?.threadId).toBe("main");
    const conversation = [{ threadId: "main", path: "main.jsonl", running: true }];
    expect(await servers.conversations("w1:p1", argv)).toEqual(conversation);
    codex.send({ method: "turn/started", params: { threadId: "main", turn: { id: "turn" } } });
    codex.send({ method: "item/started", params: { threadId: "main",
      item: { type: "subAgentActivity", kind: "started", agentThreadId: "child", agentPath: "/root/child" } } });
    codex.resumeWith("child", { id: "child", parentThreadId: "main", ephemeral: false });
    codex.send({ method: "thread/status/changed", params: { threadId: "child", status: { type: "active" } } });
    await codex.next(message => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === "child");
    await read(codex);
    expect(servedSelection("w1:p1")).toEqual(selected);
    const frames: ConversationDeltaMessage[] = [];
    cleanups.push(onConversationDelta(frame => { if (frame.pane_id === "w1:p1") frames.push(frame); }));
    codex.send({ method: "item/started", params: { threadId: "child",
      item: { type: "subAgentActivity", kind: "interacted", agentThreadId: "main", agentPath: "/root" } } });
    codex.send({ method: "item/agentMessage/delta", params: { threadId: "child", turnId: "sub", delta: "private" } });
    codex.send({ method: "item/agentMessage/delta", params: { threadId: "main", turnId: "turn", delta: "reply" } });
    await read(codex);
    expect(await servers.conversations("w1:p1", argv)).toEqual(conversation);
    expect(servedSelection("w1:p1")).toEqual(selected);
    codex.send({ method: "turn/completed", params: { threadId: "main", turn: { id: "turn", status: "completed" } } });
    await read(codex);
    expect(frames.map(frame => frame.delta).join("")).toBe("reply");
    expect(servedTurnEnd("w1:p1")).toBe("answered");
    viewer.request(JSON.stringify({ method: "thread/resume", id: 2, params: { threadId: "other" } }));
    expect(servedSelection("w1:p1")).toBeNull();
    expect(await servers.conversations("w1:p1", argv)).toBe("unknown");
  });

  it("reads only the viewer-selected rollout and revokes its target before a pending resume returns", async () => {
    const { servers, program, codex } = launched("0.177.3", ["one", "two"], {
      one: { thread: { id: "one", path: "one.jsonl" } },
      two: { thread: { id: "two", path: "two.jsonl" } },
    });
    const dir = dirname(program);
    const viewer = createViewerSelection(dir);
    const argv = ["codex", "--remote", `unix://${dir}/view.sock`];
    viewer.request(JSON.stringify({ method: "thread/resume", id: 1, params: { threadId: "two" } }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: "two" } } }));
    await codex.next(message => message["method"] === "thread/loaded/list");
    await read(codex);
    servers.foreground("w1:p1", 123, argv);
    expect((await servers.conversations("w1:p1", argv))).toEqual([{ threadId: "two", path: "two.jsonl", running: false }]);
    expect(servedSelection("w1:p1")?.threadId).toBe("two");
    expect(await servedTurn("w1:p1", "two", "stay here", crypto.randomUUID(), () => false)).toBe("unsent");
    viewer.request(JSON.stringify({ method: "thread/resume", id: 2, params: { threadId: "one" } }));
    expect(servedSelection("w1:p1")).toBeNull();
    expect(await servedTurn("w1:p1", "two", "stay here", crypto.randomUUID(), () => false)).toBe("changed");
    expect(await servers.conversations("w1:p1", argv)).toBe("unknown");
  });

  it.each(["background", "selected"])("rechecks the selected thread when the %s thread unloads during a Chat read", async removed => {
    const loaded = ["selected", "background"];
    const { servers, program, codex } = launched("0.177.4", loaded, {
      selected: () => {
        loaded.splice(loaded.indexOf(removed), 1);
        return { thread: { id: "selected", path: "chosen.jsonl", status: { type: "active" } } };
      },
    });
    const dir = dirname(program);
    const viewer = createViewerSelection(dir);
    viewer.request(JSON.stringify({ method: "thread/resume", id: 1, params: { threadId: "selected" } }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: "selected" } } }));
    const argv = ["codex", "--remote", `unix://${dir}/view.sock`];
    servers.foreground("w1:p1", 12, argv);
    await request(codex, "thread/resume");
    expect(await servers.conversations("w1:p1", argv)).toEqual(removed === "selected"
      ? "unknown" : [{ threadId: "selected", path: "chosen.jsonl", running: true }]);
  });

  async function droppedShellObserver(options?: ConstructorParameters<typeof CodexServers>[1]) {
    const enabled = process.env["OVIS_CODEX_SHELL"];
    const hub = new ApprovalHub(join(root(), "h"), []);
    const servers = new CodexServers(hub, options);
    cleanups.push(() => {
      servers.stop();
      hub.stop();
      if (enabled === undefined) delete process.env["OVIS_CODEX_SHELL"];
      else process.env["OVIS_CODEX_SHELL"] = enabled;
    });
    process.env["OVIS_CODEX_SHELL"] = "1";
    const host = crypto.randomUUID();
    const program = prepareCodexShellLaunch([], "0.177.3", root(), host)!;
    const dir = dirname(program);
    const marker = readdirSync(dir).find(name => name !== "launch")!;
    const view = join(dir, "view.sock");
    const listener = Bun.serve({ unix: view, fetch: () => new Response(null, { status: 403 }) });
    cleanups.push(() => listener.stop(true));
    const codex = codexServer(program, "0.177.3", ["one", "two"], {
      one: { thread: { id: "one", path: "one.jsonl" } },
      two: { thread: { id: "two", path: "two.jsonl" } },
    });
    const viewer = createViewerSelection(dir);
    const select = (threadId: string) => {
      viewer.request(JSON.stringify({ method: "thread/resume", id: 1, params: { threadId } }));
      viewer.response(JSON.stringify({ id: 1, result: { thread: { id: threadId } } }));
    };
    select("one");
    const argv = ["codex", "--remote", `unix://${view}`];
    const foreground = () => servers.foreground("shell", 12, argv, host);
    expect(foreground()).toBeNull();
    await request(codex, "thread/resume");
    const first = foreground();
    expect(first).toMatchObject({ value: "one", selection: expect.any(String) });
    const target = servers.steerTarget("shell", argv)!;
    const drop = async () => {
      const closed = Promise.withResolvers<void>();
      const stop = onServedStatus(id => { if (id === "shell" && !servedSelection(id)) closed.resolve(); });
      try { codex.drop(); await closed.promise; } finally { stop(); }
      codex.received.length = 0;
    };
    await drop();
    return { codex, servers, argv, host, first, target, foreground, select, dir, marker, drop };
  }

  it.each(["one", "two"])("recovers only the viewer-selected thread %s after the shell observer drops", async threadId => {
    const { codex, servers, argv, host, first, target, foreground, select } = await droppedShellObserver();
    if (threadId === "two") select(threadId);
    expect(servers.foreground("other", 13, argv, host)).toBeNull();
    expect(servers.launchedHere("other")).toBe(false);
    expect(foreground()).toBeNull();
    expect(foreground()).toBeNull();
    await Promise.race([request(codex, "thread/resume"), Bun.sleep(1_000)]);
    const current = foreground();
    expect(current).toMatchObject({ value: threadId, selection: expect.any(String) });
    expect(current!.selection).not.toBe(first!.selection);
    expect(await servers.conversations("shell", argv)).toEqual([{ threadId, path: `${threadId}.jsonl`, running: false }]);
    expect(codex.received.filter(message => message["method"] === "initialize")).toHaveLength(1);
    expect(await target.send("late", crypto.randomUUID(), async () => {}, () => { throw new Error("unexpected write"); })).toBe("changed");
  });

  it.each(["opt-in", "view.sock", "codex.sock", "launch", "marker"])("does not reclaim a dropped shell observer without %s", async missing => {
    const { codex, servers, foreground, dir, marker } = await droppedShellObserver();
    if (missing === "opt-in") process.env["OVIS_CODEX_SHELL"] = "0";
    else rmSync(join(dir, missing === "marker" ? marker : missing));
    expect(foreground()).toBeNull();
    expect(servers.connection("shell")).toBeNull();
    expect(codex.received).toEqual([]);
  });

  it("does not reconnect a dropped observer on a different foreground PID", async () => {
    const { servers, argv, host } = await droppedShellObserver();
    expect(servers.foreground("shell", 13, argv, host)).toBeNull();
    expect(servers.foreground("shell", 13, argv, host)).toBeNull();
    expect(servers.connection("shell")).toBeNull();
    expect(servers.foreground("other", 13, argv, host)).toBeNull();
    expect(servers.launchedHere("other")).toBe(false);
  });

  it("can observe an existing shell without a launch watch and limits repeated retries to foreground checks", async () => {
    const { codex, servers, foreground, drop } = await droppedShellObserver({ watchLaunch: () => { throw new Error("watch failed"); } });
    const now = Date.now();
    using clock = spyOn(Date, "now").mockReturnValue(now);
    foreground();
    await request(codex, "thread/resume");
    await drop();
    foreground();
    expect(servers.connection("shell")).toBeNull();
    clock.mockReturnValue(now + 5_000);
    expect(servers.connection("shell")).toBeNull();
    foreground();
    await request(codex, "thread/resume");
    expect(foreground()?.value).toBe("one");
  });

  it("ignores a late approval for another conversation", async () => {
    const { hub, codex } = launched();
    await running(codex, RECORDED.params["threadId"] as string);
    await running(codex, "new-thread");
    codex.send(RECORDED);
    await read(codex);
    expect(hub.held("w1:p1")).toEqual([]);
    expect(codex.received.some(message => message["id"] === RECORDED.id && "result" in message)).toBe(false);
  });

  it("retires the old approval even if the same Codex thread returns before the next snapshot", async () => {
    const { hub, codex, held } = launched();
    const thread = RECORDED.params["threadId"] as string;
    await running(codex, thread);
    const holding = held();
    codex.send(RECORDED);
    await holding;
    const [card] = hub.held("w1:p1");
    const first = servedSelection("w1:p1");
    expect(first?.threadId).toBe(thread);
    await running(codex, "other");
    codex.send({ method: "thread/started", params: { thread: { id: thread } } });
    await read(codex);
    expect(servedSelection("w1:p1")?.threadId).toBe(thread);
    expect(servedSelection("w1:p1")?.selection).not.toBe(first!.selection);
    expect(hub.settle("w1:p1", card!.id, "allow")).toBe(false);
    expect(codex.received.some(message => message["id"] === RECORDED.id && "result" in message)).toBe(false);
  });

  it("does not publish an initial guess or rotate on a duplicate notification or a subagent turn", async () => {
    const { codex, servers, program } = launched("0.177.3", ["t1"]);
    codex.resumeWith("t1", { id: "t1", status: { type: "idle" } });
    await codex.next(message => message["method"] === "thread/resume");
    await read(codex);
    expect(servedStatus("w1:p1")?.threadId).toBe("t1");
    expect(servedSelection("w1:p1")).toBeNull();
    expect(servedStatus("w1:p1", "message")).toBeNull();
    expect(servers.steerTarget("w1:p1", ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`])).toBeNull();
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u" } } });
    await read(codex);
    const original = servedSelection("w1:p1");
    expect(original?.selection).toBeTruthy();
    codex.send({ method: "thread/started", params: { thread: { id: "t1" } } });
    codex.send({ method: "turn/started", params: { threadId: "s", turn: { id: "v", rootTurnId: "u" } } });
    await read(codex);
    expect(servedSelection("w1:p1")).toEqual(original);
    servers.forget("w1:p1");
    expect(servedSelection("w1:p1")).toBeNull();
  });

  it("reports a terminal usage limit on a resumed main thread whose turn started before attachment", async () => {
    const { codex, failures } = launched("0.171.0", ["t1"]);
    codex.resumeWith("t1", { id: "t1", parentThreadId: null, ephemeral: false, status: { type: "active", activeFlags: [] } });
    await codex.next((message) => message["method"] === "thread/resume");
    await read(codex);
    expect(servedStatus("w1:p1")?.threadId).toBe("t1");
    codex.send({ method: "error", params: { threadId: "t1", turnId: "u1", willRetry: false,
      error: { message: "Usage limit reached", codexErrorInfo: "usageLimitExceeded" } } });
    await read(codex);
    expect(failures).toEqual(["u1"]);
  });

  it("tells a terminal usage-limit error before completion and tells the turn's failure only once", async () => {
    const { codex, failures } = launched();
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u1" } } });
    // codex-cli 0.171.0 generated v2/ErrorNotification.json and TurnCompletedNotification.json.
    const error = { message: "Usage limit reached", codexErrorInfo: "usageLimitExceeded" };
    const notice = { error, threadId: "t1", turnId: "u1", willRetry: false };
    for (const params of [{ ...notice, willRetry: true }, { ...notice, threadId: "other" }, { ...notice, turnId: "old" }]) {
      codex.send({ method: "error", params });
    }
    await read(codex);
    expect(failures).toEqual([]);
    expect(servedTurnEnd("w1:p1")).toBe("running");

    codex.send({ method: "error", params: notice });
    await read(codex);
    expect(servedTurnEnd("w1:p1")).toBe("running");
    expect(failures).toEqual(["u1"]);
    const failedTurn = { status: "failed", items: [], error };
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { ...failedTurn, id: "u1" } } });
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u2" } } });
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { ...failedTurn, id: "u1" } } });
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { ...failedTurn, id: "u2" } } });
    await read(codex);
    expect(failures).toEqual(["u1", "u2"]);
  });

  it("follows the pane's own thread as its server tells it, the side threads and a subagent's turn aside", async () => {
    const { codex } = launched();
    await codex.next((message) => message["method"] === "thread/loaded/list");
    const subagentEnds = STATUS.findIndex((message) => message["method"] === "turn/completed" && (message["params"] as Message)["threadId"] !== MAIN);
    const asked = STATUS.findIndex((message) => message["method"] === "item/tool/requestUserInput");
    for (const message of STATUS.slice(0, asked + 1)) codex.send(message);
    await read(codex);
    expect(servedQuestions("w1:p1")).toMatchObject([{ key: "1", threadId: MAIN, questions: [{ id: "size", header: "Size", question: "Pick a size", isOther: true, isSecret: false, options: [{ label: "Small (Recommended)" }, { label: "Large" }] }] }]);
    for (const message of STATUS.slice(asked + 1, subagentEnds + 1)) codex.send(message);
    await read(codex);
    expect(servedQuestions("w1:p1")).toEqual([]);
    expect(servedTurnEnd("w1:p1")).toBe("running");
    expect(servedStatus("w1:p1")).toEqual({ threadId: MAIN, context: { used: 12_844, window: 475_000 }, model: null });
    for (const message of STATUS.slice(subagentEnds + 1)) codex.send(message);
    await read(codex);
    expect(servedTurnEnd("w1:p1")).toBe("answered");
    expect(servedStatus("w1:p1")).toEqual({ threadId: MAIN, context: { used: 12_955, window: 475_000 }, model: null });
  });

  it("forgets a thread's turn end, questions and figures when the pane runs another thread", async () => {
    const { codex } = launched();
    await running(codex);
    codex.send({ id: 4, method: "item/tool/requestUserInput", params: { threadId: "t1", turnId: "u1", itemId: "i", isBlocking: false, questions: [{ id: "q", header: "Q", question: "Which?", options: null }] } });
    codex.send({ method: "thread/tokenUsage/updated", params: { threadId: "t1", turnId: "u1", tokenUsage: { last: { totalTokens: 500 }, total: { totalTokens: 900 }, modelContextWindow: 1000 } } });
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "failed", error: null } } });
    await read(codex);
    expect(servedTurnEnd("w1:p1")).toBe("failed");
    expect(servedQuestions("w1:p1")).toHaveLength(1);
    codex.send({ method: "thread/started", params: { thread: { id: "t2", parentThreadId: null, ephemeral: false } } });
    await read(codex);
    expect([servedTurnEnd("w1:p1"), servedQuestions("w1:p1"), servedStatus("w1:p1")]).toEqual([null, [], { threadId: "t2", context: null, model: null }]);
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "completed", error: null } } });
    codex.send({ method: "thread/tokenUsage/updated", params: { threadId: "t1", turnId: "u1", tokenUsage: { last: { totalTokens: 600 }, total: { totalTokens: 900 }, modelContextWindow: 1000 } } });
    await read(codex);
    expect([servedTurnEnd("w1:p1"), servedStatus("w1:p1")?.context]).toEqual([null, null]);
  });

  it("takes no subagent's turn for the pane's own, also when it starts before the parent tells of it", async () => {
    const { codex } = launched();
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u1", rootTurnId: "u1" } } });
    codex.send({ method: "turn/started", params: { threadId: "s1", turn: { id: "v1", rootTurnId: "u1" } } });
    codex.send({ method: "turn/completed", params: { threadId: "s1", turn: { id: "v1", status: "completed", error: null } } });
    await read(codex);
    expect([servedTurnEnd("w1:p1"), servedStatus("w1:p1")?.threadId]).toEqual(["running", "t1"]);
  });

  it("takes, of the threads loaded as it connects, one that runs over an idle one", async () => {
    const { codex } = launched("0.171.0", ["a", "b"]);
    codex.resumeWith("a", { id: "a", parentThreadId: null, ephemeral: false, status: { type: "idle" } });
    codex.resumeWith("b", { id: "b", parentThreadId: null, ephemeral: false, status: { type: "active", activeFlags: [] } });
    await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === "b");
    await read(codex);
    expect(servedStatus("w1:p1")?.threadId).toBe("b");
  });

  it("names the model Codex moved a turn to until the next turn, and forgets all with the server", async () => {
    const { codex } = launched();
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u1" } } });
    codex.send({ method: "model/rerouted", params: { threadId: "t1", turnId: "u1", fromModel: "m", toModel: "m-safe", reason: "highRiskCyberActivity" } });
    codex.send({ method: "model/rerouted", params: { threadId: "t2", turnId: "v1", fromModel: "m", toModel: "other", reason: "highRiskCyberActivity" } });
    codex.send({ id: 3, method: "item/tool/requestUserInput", params: { threadId: "t1", turnId: "u1", itemId: "i", isBlocking: true, questions: [{ id: "q", header: "Q", question: "Which?", options: null }] } });
    await read(codex);
    expect(servedStatus("w1:p1")).toEqual({ threadId: "t1", context: null, model: "m-safe" });
    expect(servedQuestions("w1:p1")).toHaveLength(1);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u2" } } });
    // a late reroute of the turn before names no model of this one
    codex.send({ method: "model/rerouted", params: { threadId: "t1", turnId: "u1", fromModel: "m", toModel: "m-safe", reason: "highRiskCyberActivity" } });
    await read(codex);
    expect(servedStatus("w1:p1")?.model).toBeNull();
    const told = new Promise<string>((resolve) => { const stop = onServedStatus((paneId) => { stop(); resolve(paneId); }); });
    codex.drop();
    expect(await told).toBe("w1:p1");
    expect(servedStatus("w1:p1")).toBeNull();
    expect(servedQuestions("w1:p1")).toEqual([]);
  });

  function chatRollouts(session?: HerdrPane["agent_session"]) {
    const paneId = "w1:p1";
    const dir = root();
    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({
      protocol: 1, version: "test", workspaces: [], tabs: [], layouts: [], agents: [],
      panes: [{ pane_id: paneId, workspace_id: "w1", tab_id: "w1:t1", terminal_id: paneId, cwd: dir, agent: "codex", agent_status: "idle", revision: 0, focused: true, ...(session && { agent_session: session }) }],
    });
    const processInfo = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: paneId, foreground_processes: [] });
    const transcript = spyOn(rollout, "codexTranscriptPath").mockResolvedValue(null);
    cleanups.push(() => { transcript.mockRestore(); processInfo.mockRestore(); snapshot.mockRestore(); });
    const show = (threadId: string) => {
      const path = join(dir, `rollout-2026-11-26T00-00-00-${threadId}.jsonl`);
      writeFileSync(path, [
        { type: "session_meta", payload: { id: threadId, cwd: dir } },
        { type: "turn_context", payload: { model: "gpt-6.2-sol", effort: "low" } },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      transcript.mockResolvedValue({ path, how: "inferred" });
    };
    return { paneId, dir, show, conversation: () => paneConversation(paneId, dir) };
  }

  it.each(["empty", "working", "previously used"])("checks a saved thread/start choice against the live thread before treating it as new: %s", async state => {
    const thread = { id: MAIN, ephemeral: false, parentThreadId: null, model: "gpt-5.4", preview: state === "previously used" ? "old prompt" : "",
      status: { type: state === "working" ? "active" : "idle" } };
    const { servers, program, codex } = launched("0.177.4", [MAIN], { [MAIN]: { thread } });
    const dir = dirname(program);
    const viewer = createViewerSelection(dir);
    viewer.request(JSON.stringify({ method: "thread/start", id: 1, params: {} }));
    viewer.response(JSON.stringify({ id: 1, result: { thread: { id: MAIN } } }));
    codex.refuseResume(MAIN);
    const argv = ["codex", "--remote", `unix://${dir}/view.sock`];
    servers.foreground("w1:p1", 12, argv);
    await request(codex, "thread/resume");
    await read(codex);
    await read(codex);
    const selected = servers.foreground("w1:p1", 12, argv);
    expect(selected?.value).toBe(MAIN);
    const { conversation } = chatRollouts(selected!);
    let eligible = false;
    await servedTurn("w1:p1", MAIN, "first", crypto.randomUUID(), () => { eligible = true; return false; });
    expect(eligible).toBe(state === "empty");
    if (state === "empty") {
      expect(await conversation()).toMatchObject({ source: "codex-transcript", turns: [], history_id: `unwritten:codex:${MAIN}` });
      viewer.request(JSON.stringify({ method: "thread/resume", id: 2, params: { threadId: "other" } }));
    }
    await expect(conversation()).rejects.toThrow("no_session_path");
  });

  it("refreshes chat model, effort and Plan mode from its own Codex thread without a rollout write", async () => {
    const { codex } = launched();
    const { paneId, dir, show, conversation } = chatRollouts();
    show(MAIN);
    let update = Promise.withResolvers<string>();
    const monitor = new ConversationMonitor((_, signature) => update.resolve(signature), dir);
    cleanups.push(() => monitor.stop());

    // A fixture from Codex 0.171.0's generated ThreadSettingsUpdatedNotification and ThreadSettings.
    const settings = (threadId: string, effort: string | null, mode: "plan" | "default", model = "gpt-6.2-sol") => ({
      method: "thread/settings/updated",
      params: { threadId, threadSettings: {
        disabledPluginIds: [], cwd: dir, approvalPolicy: "on-request", approvalsReviewer: "user",
        sandboxPolicy: { type: "readOnly", networkAccess: false }, activePermissionProfile: null,
        model, modelProvider: "openai", serviceTier: null, effort, summary: null,
        collaborationMode: { mode, settings: { model, reasoning_effort: effort, developer_instructions: null } },
        personality: null,
      } },
    });
    await running(codex, MAIN);
    monitor.watch(paneId);
    const beforeSignature = await update.promise;
    const before = await conversation();
    expect(before.metadata).toEqual({ model: "gpt-6.2-sol", reasoning_effort: "low" });

    update = Promise.withResolvers<string>();
    codex.send(settings(MAIN, "high", "plan", "gpt-6.2-astra"));
    codex.send(settings("another-thread", "medium", "default"));
    await read(codex);
    const planned = await conversation();
    expect(planned.metadata).toEqual({ model: "gpt-6.2-astra", reasoning_effort: "high", permission_mode: "plan" });
    expect(planned.version).not.toBe(before.version);
    expect(await update.promise).not.toBe(beforeSignature);

    codex.send({ method: "turn/started", params: { threadId: MAIN, turn: { id: "turn" } } });
    codex.send({ method: "model/rerouted", params: { threadId: MAIN, turnId: "turn", toModel: "rerouted" } });
    codex.send({ method: "turn/completed", params: { threadId: MAIN, turn: { status: "completed" } } });
    await read(codex);
    expect((await conversation()).metadata.model).toBe("rerouted");
    codex.send(settings(MAIN, null, "default"));
    await read(codex);
    expect((await conversation()).metadata).toEqual(before.metadata);
  });

  it("shows start settings, then picks up a greeting's unsent Plan change on the first successful resume", async () => {
    const { codex } = launched();
    const { paneId, show, conversation } = chatRollouts();
    const active = { method: "thread/status/changed", params: { threadId: MAIN, status: { type: "active", activeFlags: [] } } };
    await codex.next((message) => message["method"] === "thread/loaded/list");
    codex.send({ method: "thread/started", params: { thread: { id: MAIN, parentThreadId: null, status: { type: "idle" }, model: "gpt-6.2-sol", reasoningEffort: "low" } } });
    await read(codex);
    expect(servedStatus(paneId)).toMatchObject({ settings: { model: "gpt-6.2-sol", effort: "low", plan: null } });

    // Observed on 0.171.0: the greeting sends no settings notification to the observer, and
    // even an early subscription is refused until the rollout exists.
    codex.refuseResume(MAIN);
    codex.send(active);
    await read(codex);
    codex.resumeWith(MAIN, { id: MAIN, parentThreadId: null, status: { type: "active" } }, {
      model: "gpt-6.2-astra", reasoningEffort: "high",
      collaborationMode: { mode: "plan", settings: { model: "gpt-6.2-astra", reasoning_effort: "high", developer_instructions: null } },
    });
    show(MAIN);
    codex.send(active);
    await read(codex);
    expect((await conversation()).metadata).toEqual({ model: "gpt-6.2-astra", reasoning_effort: "high", permission_mode: "plan" });
  });

  it("follows the chat's verified idle resume without taking another loaded thread's settings", async () => {
    const other = "01a210a7-62bd-79a2-9c7b-0c09d625d337";
    const loaded = [MAIN];
    const { codex } = launched("0.171.0", loaded);
    const { paneId, show, conversation } = chatRollouts();
    await running(codex, MAIN);
    show(MAIN);
    expect((await conversation()).metadata.reasoning_effort).toBe("low");

    // Loading B in the TUI broadcasts idle, not thread/started or turn/started. A remains loaded.
    loaded.push(other);
    codex.resumeWith(other, { id: other, parentThreadId: null, status: { type: "idle" } }, {
      model: "gpt-6.2-astra", reasoningEffort: "medium", collaborationMode: { mode: "default" },
    });
    codex.send({ method: "thread/status/changed", params: { threadId: other, status: { type: "idle" } } });
    await read(codex);
    expect(servedStatus(paneId)?.threadId).toBe(MAIN);
    const followed = Promise.withResolvers<void>();
    const stop = onServedStatus((pane) => {
      if (pane === paneId && servedStatus(pane)?.threadId === other) followed.resolve();
    });
    const timer = setTimeout(() => followed.reject(new Error("Ovis did not follow the verified idle rollout")), 1_000);
    try {
      show(other);
      await conversation();
      await followed.promise;
      codex.send({ method: "thread/settings/updated", params: { threadId: MAIN, threadSettings: { model: "other-model", effort: "high", collaborationMode: { mode: "plan" } } } });
      await read(codex);
      expect((await conversation()).metadata).toEqual({ model: "gpt-6.2-astra", reasoning_effort: "medium" });
    } finally {
      clearTimeout(timer);
      stop();
    }
  });

  const request = (codex: ReturnType<typeof codexServer>, method: string) => codex.next((message) => message["method"] === method);
  const idle = (codex: ReturnType<typeof codexServer>) => codex.send({ method: "thread/status/changed", params: { threadId: "t1", status: { type: "idle" } } });

  it.each([
    { when: "before drain", change: "disconnect", kind: "id" },
    { when: "before drain", change: "switch", kind: "path" },
    { when: "after list", change: "disconnect", kind: "path" },
    { when: "after list", change: "switch", kind: "id" },
    { when: "after list", change: "return", kind: "id" },
    { when: "confirm paste", change: "silent load", kind: "id" },
    { when: "confirm Enter", change: "silent load", kind: "path" },
    { when: "before paste", change: "switch", kind: "path" },
    { when: "before Enter", change: "disconnect", kind: "id" },
    { when: "at list", change: "second loaded", kind: "id" },
    { when: "after list", change: "none", kind: "path" },
  ])("keeps queued text on its herdr:codex $kind target after $change $when", async ({ when, change, kind }) => {
    const paneId = "w1:p1", loaded = ["t1"];
    const { codex, servers, program } = launched("0.177.4", loaded);
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u" } } });
    await read(codex);
    const argv = ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`];
    servers.foreground(paneId, 41001, argv);
    expect(servedSelection(paneId)?.threadId).toBe("t1");

    // Herdr keeps reporting the original session and PID across every switch.
    const session = { agent: "codex", source: "herdr:codex", kind, value: kind === "id" ? "t1" : join(dirname(program), "rollout-t1.jsonl") };
    const pane: HerdrPane = { pane_id: paneId, terminal_id: paneId, workspace_id: "w1", tab_id: "w1:t1", agent: "codex",
      agent_status: "working", agent_session: session, focused: true, revision: 0 };
    let changed = false;
    const changeTarget = async () => {
      changed = true;
      if (change === "disconnect") {
        const closed = Promise.withResolvers<void>();
        const stop = onServedStatus(id => { if (id === paneId && !servedSelection(id)) closed.resolve(); });
        try { codex.drop(); await closed.promise; } finally { stop(); }
      } else {
        for (const id of change === "return" ? ["t2", "t1"] : ["t2"]) {
          loaded[0] = id;
          codex.send({ method: "thread/started", params: { thread: { id, status: { type: "idle" } } } });
          await read(codex);
        }
      }
    };
    const writes: string[] = [];
    const write = async (data: string, guard?: () => boolean, confirm?: () => Promise<boolean>) => {
      const step = data === "Enter" ? "Enter" : "paste";
      if (when === `confirm ${step}`) { loaded.push("t2"); changed = true; }
      const confirmed = !confirm || await confirm();
      if (when === `before ${step}`) await changeTarget();
      if (!confirmed || (guard && !guard())) throw new herdr.HerdrError("cancelled", "stale target");
      writes.push(data);
      pane.agent_status = "idle";
    };
    let steerAt = Infinity;
    const spies = [
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000),
      spyOn(rollout, "paneCodexHomePlaced").mockResolvedValue({ home: dirname(program), placed: false }),
      spyOn(commandSends, "noteSubmitted").mockImplementation(() => {}),
      spyOn(herdr, "paneGet").mockImplementation(async () => ({ ...pane })),
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: paneId, shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv }] }),
      spyOn(herdr, "paneRead").mockImplementation(async () => {
        // End-of-turn fallback does a fresh screen read after the steer target's loaded list.
        if (when === "after list" && change !== "none" && !changed && codex.received.slice(steerAt).some(m => m["method"] === "thread/loaded/list")) await changeTarget();
        return { text: "› Ask Codex to do anything\n" } as Awaited<ReturnType<typeof herdr.paneRead>>;
      }),
      spyOn(herdr, "paneSendText").mockImplementation((_pane, text, _socket, guard, confirm) => write(text, guard, confirm)),
      spyOn(herdr, "paneSendKeys").mockImplementation((_pane, keys, _socket, guard, confirm) => write(keys.join(","), guard, confirm)),
    ];
    cleanups.push(() => { for (const spy of spies) spy.mockRestore(); });
    const page: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, send: () => 1, close: () => {} };
    page.data.attached.set(paneId, { keepSize: false });
    let tail: Promise<unknown> = Promise.resolve();
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0, codexServers: servers }, clients: new Set([page]), attachments: new Map(), lastTyped: new Map(),
      serialize: (_pane, run) => { const next = tail.then(run); tail = next; return next; },
      sight: () => ({ origin: page, pty: pane, claim: page, write: () => {}, facts: () => ({ attached: true, origin: true, sameAttachment: true,
        samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }) }),
      authorizeSocket: () => {}, submitText: async () => { throw new Error("unexpected immediate send"); },
      clientSnapshot: async () => ({ protocol: 1, version: "test", workspaces: [], tabs: [], layouts: [], agents: [], panes: [{ ...pane }] }),
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    });
    const text = "for original only";
    await delivery.pendingFrames.submit(page, { type: "submit", id: 1, pane_id: paneId, text, payload: text, delivery: "queue" });
    const [row] = delivery.pending.list(page, paneId);
    expect(row?.state).toBe("queued");
    codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u", status: "completed" } } });
    await read(codex);
    if (when === "before drain") {
      await changeTarget();
      pane.agent_status = "idle";
      delivery.pending.status(paneId, "idle");
      delivery.drainPending(paneId);
      await tail;
    } else {
      if (change === "second loaded") loaded.push("t2");
      steerAt = codex.received.length;
      await delivery.pendingFrames["pending-action"](page, { type: "pending-action", id: 2, pane_id: paneId, pending_id: row!.id, action: "steer" });
    }
    if (change !== "none" && change !== "second loaded") expect(changed).toBe(true);
    expect(codex.received.filter(m => m["method"] === "turn/steer" || m["method"] === "turn/start")).toEqual([]);
    const paste = `\u001b[200~${text}\u001b[201~`;
    if (change === "none") {
      expect(writes).toEqual([paste, "Enter"]);
      expect(delivery.pending.list(page, paneId)).toEqual([]);
    } else {
      const pasted = when.endsWith("Enter");
      expect(writes).toEqual(pasted ? [paste] : []);
      expect(delivery.pending.list(page, paneId)).toMatchObject([{ id: row!.id, text, state: pasted ? "uncertain" : "held",
        error: { code: pasted ? "submit_changed" : "pending_target_changed" } }]);
    }
  });

  it.each([
    { route: "queue", at: "stable", expected: ["t1:paste", "t1:Enter"] },
    { route: "queue", at: "paste", expected: [] },
    { route: "queue", at: "disconnect", expected: [] },
    { route: "queue", at: "Enter", expected: ["t1:paste"] },
    { route: "Send now", at: "paste", expected: [] },
    { route: "Send now", at: "Enter", expected: ["t1:paste"] },
    { route: "Send now", at: "Escape", expected: ["t1:paste", "t1:Enter"] },
    { route: "immediate", at: "stable", expected: ["t1:prompt"] },
    { route: "immediate", at: "prompt", expected: [] },
    { route: "immediate", at: "paste", expected: [] },
    { route: "immediate", at: "Enter", expected: ["t1:paste"] },
  ])("rechecks the Codex selection after the final foreground read ($route, $at)", async ({ route, at, expected }) => {
    const paneId = "w1:p1", loaded = ["t1"];
    const { codex, servers, program } = launched("0.177.4", loaded);
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u" } } });
    await read(codex);
    const argv = ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`];
    servers.foreground(paneId, 41001, argv);
    expect(servedSelection(paneId)?.threadId).toBe("t1");

    let status = "working", active = "", changed = false;
    const pane = (): HerdrPane => {
      const selected = servedSelection(paneId);
      return { pane_id: paneId, terminal_id: paneId, workspace_id: "w1", tab_id: "w1:t1", agent: "codex",
        agent_status: status, focused: true, revision: 0, agent_session: selected && {
          agent: "codex", source: "ovis:codex", kind: "id", value: selected.threadId, selection: selected.selection,
        } };
    };
    const writes: string[] = [];
    const address = join(root(), "herdr.sock");
    const previous = process.env.HERDR_SOCKET;
    const listener = Bun.listen<string>({ unix: address, socket: {
      open(socket) { socket.data = ""; },
      data(socket, chunk) {
        socket.data += chunk.toString();
        if (!socket.data.includes("\n")) return;
        const { id, method, params } = JSON.parse(socket.data) as { id: string; method: string; params: { keys?: string[] } };
        active = "";
        if (method === "agent.prompt" && (at === "paste" || at === "Enter")) {
          socket.end(JSON.stringify({ id, error: { code: "agent_not_ready", message: "force fallback" } }) + "\n");
          return;
        }
        const action = method === "agent.prompt" ? "prompt" : method === "pane.send_text" ? "paste" : params.keys?.join(",");
        writes.push(`${servedSelection(paneId)?.threadId ?? "none"}:${action}`);
        if (at !== "Escape") status = "idle";
        socket.end(JSON.stringify({ id, result: {} }) + "\n");
      },
    } });
    process.env.HERDR_SOCKET = address;
    const discovery = Promise.withResolvers<null>();
    const call = runtime.callRuntime;
    const spies = [
      spyOn(pi, "piTranscriptPath").mockReturnValue(discovery.promise),
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000),
      spyOn(rollout, "paneCodexHomePlaced").mockResolvedValue({ home: dirname(program), placed: false }),
      spyOn(commandSends, "noteSubmitted").mockImplementation(() => {}),
      spyOn(herdr, "paneGet").mockImplementation(async () => pane()),
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: paneId, shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "codex", argv }] }),
      spyOn(herdr, "paneRead").mockImplementation(async () => ({
        text: at === "Escape" && writes.length === 2
          ? "• Working (2s • esc to interrupt)\n• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n  ↳ for original only\n› Ask Codex to do anything\n"
          : "› Ask Codex to do anything\n",
      }) as Awaited<ReturnType<typeof herdr.paneRead>>),
      // Observe the connection. The real socket runs confirmation, guard and write without a test callback between them.
      spyOn(runtime, "callRuntime").mockImplementation((...args) => {
        const connected = args[7];
        args[7] = () => {
          connected();
          if (args[0] !== address) return;
          active = args[2] === "agent.prompt" ? "prompt" : args[2] === "pane.send_text" ? "paste" : writes.length === 2 ? "Escape" : "Enter";
        };
        return call(...args);
      }),
    ];
    cleanups.push(() => {
      discovery.resolve(null);
      for (const spy of spies) spy.mockRestore();
      listener.stop(true);
      if (previous === undefined) delete process.env.HERDR_SOCKET;
      else process.env.HERDR_SOCKET = previous;
    });

    const replies: Message[] = [];
    const page: Client = { data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN,
      getBufferedAmount: () => 0, send: value => { replies.push(JSON.parse(value) as Message); return 1; }, close: () => {} };
    page.data.attached.set(paneId, { keepSize: false });
    let tail: Promise<unknown> = Promise.resolve();
    const common = { options: { submitDelayMs: 0, codexServers: servers }, attachments: new Map(), lastTyped: new Map(),
      SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0 };
    const delivery = createPendingDelivery({
      ...common, clients: new Set([page]), authorizeSocket: () => {}, omo: { sessionOf: () => null },
      submitText: createSubmitText({ ...common, terminalAttach: async () => true, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 1 }),
      serialize: (_pane, run) => { const next = tail.then(run); tail = next; return next; },
      sight: () => ({ origin: page, pty: pane, claim: page, write: () => {}, facts: () => ({ attached: true, origin: true, sameAttachment: true,
        samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }) }),
      clientSnapshot: async () => {
        if (!changed && active === (at === "disconnect" ? "paste" : at)) {
          changed = true;
          if (at === "disconnect") {
            const closed = Promise.withResolvers<void>();
            const stop = onServedStatus(id => { if (id === paneId && !servedSelection(id)) closed.resolve(); });
            try { codex.drop(); await closed.promise; } finally { stop(); }
          } else {
            loaded.push("t2");
            codex.send({ method: "thread/started", params: { thread: { id: "t2", status: { type: "idle" } } } });
            await read(codex);
          }
        }
        return { protocol: 1, version: "test", workspaces: [], tabs: [], layouts: [], agents: [], panes: [pane()] };
      },
    });
    const immediate = route === "immediate";
    const text = route === "queue" ? "for original only /tmp/probe.png" : "for original only";
    await delivery.pendingFrames.submit(page, { type: "submit", id: 1, pane_id: paneId, text, payload: text, delivery: immediate ? "immediate" : "queue" });
    discovery.resolve(null);
    if (!immediate) {
      const [row] = delivery.pending.list(page, paneId);
      expect(row?.state).toBe("queued");
      codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u", status: "completed" } } });
      await read(codex);
      if (route === "Send now") {
        await delivery.pendingFrames["pending-action"](page, { type: "pending-action", id: 2, pane_id: paneId, pending_id: row!.id, action: "steer" });
      } else {
        status = "idle";
        delivery.pending.status(paneId, "idle");
        delivery.drainPending(paneId);
        await tail;
      }
    }
    expect(changed).toBe(at !== "stable");
    expect(codex.received.filter(m => m["method"] === "turn/steer" || m["method"] === "turn/start")).toEqual([]);
    expect(writes).toEqual([...expected]);
    if (immediate) {
      const reply = replies.find(frame => frame["type"] === "submit-result");
      expect(reply).toMatchObject(at === "stable" ? { ok: true }
        : { ok: false, code: at === "Enter" ? "submit_partial" : "pending_target_changed" });
    } else {
      const rows = delivery.pending.list(page, paneId);
      if (at === "stable") expect(rows).toEqual([]);
      else expect(rows).toMatchObject([{ state: expected.length ? "uncertain" : "held" }]);
    }
  });

  it.each(["other thread loaded during pane checks", "parent with a loaded subagent"])("checks the steer target at the write: %s", async (scenario) => {
    const loaded = ["t1"];
    const { codex, servers, program } = launched("0.171.0", loaded);
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "turn" } } });
    if (scenario === "parent with a loaded subagent") {
      codex.send({ method: "thread/started", params: { thread: { id: "child", parentThreadId: "t1" } } });
      loaded.push("child");
    }
    await read(codex);
    const target = servers.steerTarget("w1:p1", ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`])!;
    const result = target.send("message", crypto.randomUUID(), async () => {
      if (scenario === "other thread loaded during pane checks") loaded.push("t2");
    }, () => {});
    const outcome = await Promise.race([result, request(codex, "turn/steer")]);
    if (scenario === "other thread loaded during pane checks") expect(outcome).toBe("changed");
    else {
      expect(outcome).toMatchObject({ method: "turn/steer" });
      codex.send({ id: (outcome as Message).id, result: { turnId: "turn" } });
      expect(await result).toBe("accepted");
    }
  });

  it.each(["matching reply", "wrong turn", "lost reply"])("attributes a Send now to its own turn/steer request: %s", async (reply) => {
    const { codex, servers, program } = launched("0.171.0", ["t1"]);
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "turn" } } });
    await read(codex);
    expect(servers.steerTarget("w1:p1", ["codex"])).toBeNull();
    const target = servers.steerTarget("w1:p1", ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`])!;
    const id = crypto.randomUUID();
    const result = target.send("repeat", id, async () => {}, () => {});
    const steer = await request(codex, "turn/steer");
    expect(steer.params).toEqual({ threadId: "t1", expectedTurnId: "turn", clientUserMessageId: id, input: [{ type: "text", text: "repeat", text_elements: [] }] });
    codex.send({ id: -1, result: { turnId: "turn" } });
    if (reply === "lost reply") codex.drop();
    else codex.send({ id: steer.id, result: { turnId: reply === "matching reply" ? "turn" : "other" } });
    expect(await result).toBe(reply === "matching reply" ? "accepted" : "unknown");
  });

  it.each<[string, "changed" | "unknown"]>([
    ["expected active turn id `turn` but found `turn-b`", "changed"],
    ["no active turn to steer", "changed"],
    ["failed to steer turn: internal", "unknown"],
    ["no active turn to steer: internal", "unknown"],
    ["expected active turn id missing from response", "unknown"],
    ["expected active turn id `other` but found `turn-b`", "unknown"],
    ["expected active turn id `turn` but found `turn`", "unknown"],
    ["expected active turn id `turn` but found ``", "unknown"],
    ["expected active turn id `turn` but found `turn-b` and failed", "unknown"],
  ])("distinguishes a refused steer from an unconfirmed one: %s", async (message, outcome) => {
    const { codex, servers, program } = launched("0.177.4", ["t1"]);
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "turn" } } });
    await read(codex);
    const target = servers.steerTarget("w1:p1", ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`])!;
    const result = target.send("late", crypto.randomUUID(), async () => {}, () => {});
    const steer = await request(codex, "turn/steer");
    codex.send({ id: steer.id, error: { code: -32600, message } });
    expect(await result).toBe(outcome);
  });

  it.each(["connection closed", "only original loaded", "another loaded", "another selected"])("checks a captured steer target after the turn ends: %s", async scenario => {
    const loaded = ["t1"];
    const { codex, servers, program } = launched("0.177.4", loaded);
    await running(codex);
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "turn" } } });
    await read(codex);
    const target = servers.steerTarget("w1:p1", ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`])!;
    if (scenario === "connection closed") {
      const turn = await servedTurn("w1:p1", "t1", "x", crypto.randomUUID(), () => false);
      if (typeof turn === "string") throw new Error(`no running turn: ${turn}`);
      codex.drop();
      expect(await turn.over).toBe(false);
    } else {
      codex.send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "turn", status: "completed" } } });
      if (scenario === "another loaded") loaded.push("t2");
      if (scenario === "another selected") codex.send({ method: "thread/started", params: { thread: { id: "t2" } } });
      await read(codex);
    }
    const result = await target.send("late", crypto.randomUUID(), async () => {}, () => { throw new Error("unexpected write"); });
    expect(result).toBe(scenario === "only original loaded" ? "unsent" : "changed");
    expect(codex.received.some(message => message["method"] === "turn/steer")).toBe(false);
  });

  describe("a chat message as a new turn of the pane's own thread", () => {
    /**
     * Codex 0.171.0's turn/start as a second client sent it on the idle thread of a real TUI (codex --remote) whose
     * input box held a draft, and its answer: the TUI drew the message and its answer and kept the draft, and the
     * thread's user message carried the client's id. Recorded in an isolated CODEX_HOME.
     */
    const TURN = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-turn-start-0.171.0.json"), "utf8")) as
      { request: { threadId: string; clientUserMessageId: string; input: { text: string }[] }; response: Message };
    const THREAD = TURN.request.threadId;
    const TURN_ID = String((TURN.response["turn"] as Message)["id"]);

    /**
     * What Codex's server told the client that started a turn, up to that turn's end: one interrupted, one whose model
     * request was refused. Recorded from `codex app-server` in an isolated CODEX_HOME: 0.171.0's with no model behind it,
     * 0.177.3's with a stub model provider that held the stream open or refused it.
     */
    const endsOf = (version: string) => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", `codex-app-server-turn-ends-${version}.json`), "utf8")) as
      Record<"interrupted" | "failed", { threadId: string; response: Message; told: Message[] }>;
    const turnStartOf = (version: string) => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", `codex-app-server-turn-start-${version}.json`), "utf8")) as
      { request: { threadId: string; clientUserMessageId: string; input: { text: string }[] }; response: Message };

    /** The first of `loaded` is the pane's own thread, at rest, on a server that names itself Codex `version`. */
    async function atRest(loaded: string[] = [THREAD], version = "0.171.0") {
      const { codex } = launched(version, loaded);
      await running(codex, loaded[0]);
      codex.send({ method: "thread/status/changed", params: { threadId: loaded[0], status: { type: "idle" } } });
      await read(codex);
      return codex;
    }
    const send = (mayWrite = () => true) => servedTurn("w1:p1", THREAD, TURN.request.input[0]!.text, TURN.request.clientUserMessageId, mayWrite);
    /** `send()` as Codex took it: the turn its recorded answer names. */
    async function taken(codex: ReturnType<typeof codexServer>) {
      const sent = send();
      const start = await request(codex, "turn/start");
      codex.send({ id: start["id"], result: TURN.response });
      const turn = await sent;
      if (typeof turn === "string" || turn.turn !== "started") throw new Error(`turn/start was not taken: ${JSON.stringify(turn)}`);
      return turn;
    }
    /** What `over` has settled as by now, once everything sent before was read. */
    async function soFar<T>(codex: ReturnType<typeof codexServer>, over: Promise<T>): Promise<T | "pending"> {
      let settled: T | "pending" = "pending";
      void over.then((told) => { settled = told; });
      await read(codex);
      return settled;
    }
    const ends = (turn: string, status = "completed", threadId = THREAD) => ({ method: "turn/completed", params: { threadId, turn: { id: turn, status, error: null } } });

    it.each(["0.171.0", "0.177.3", "0.178.0", "0.179.0"])("starts it as Codex %s took it from a second client, and takes the turn it answers as sent", async (version) => {
      const recorded = turnStartOf(version);
      const codex = await atRest([recorded.request.threadId], version);
      const sent = servedTurn("w1:p1", recorded.request.threadId, recorded.request.input[0]!.text, recorded.request.clientUserMessageId, () => true);
      const start = await request(codex, "turn/start");
      expect(start["params"]).toEqual(recorded.request);
      codex.send({ id: start["id"], result: recorded.response });
      expect(await sent).toMatchObject({ turn: "started" });
    });

    describe("while Codex 0.177.4 reviews the pane's own thread", () => {
      /** What Codex's server told a subscribed client while a review ran, started by another client and by that client. */
      const REVIEW = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-review-0.177.4.json"), "utf8")) as {
        byOther: { request: { threadId: string }; heard: Message[] };
        startedHere: { request: { threadId: string }; response: Message; heard: Message[] };
      };
      /** `heard` as far as the turn Codex starts for the reviewer, and what it told after. */
      const aroundReviewer = (heard: Message[]): [Message[], Message[]] => {
        const at = heard.findIndex((message) => message["method"] === "turn/started") + 1;
        return [heard.slice(0, at), heard.slice(at)];
      };

      it("keeps the thread the pane's own through a review started in its terminal, and tells the review's end as the turn's", async () => {
        const { request: { threadId }, heard } = REVIEW.byOther;
        const codex = await atRest([threadId], "0.177.4");
        const chosen = servedSelection("w1:p1");
        expect(chosen?.threadId).toBe(threadId);
        const [toReviewer, after] = aroundReviewer(heard);
        for (const message of toReviewer) codex.send(message);
        await read(codex);
        // the reviewer's turn names the review's as its root, as a subagent's names its parent's
        expect(servedSelection("w1:p1")).toBe(chosen);
        const behind = await servedTurn("w1:p1", threadId, "next", crypto.randomUUID(), () => true);
        if (typeof behind === "string" || behind.turn !== "running") throw new Error(`the review was not met as a running turn: ${JSON.stringify(behind)}`);
        expect(await soFar(codex, behind.over)).toBe("pending");
        for (const message of after) codex.send(message);
        expect(await behind.over).toBe(true);
        expect(servedSelection("w1:p1")).toBe(chosen);
        expect(servedTurnEnd("w1:p1")).toBe("answered");
        expect(codex.received.filter((message) => message["method"] === "turn/start")).toEqual([]);
      });

      it("keeps a thread's review apart from one another thread enters meanwhile", async () => {
        const { request: { threadId }, heard } = REVIEW.byOther;
        const codex = await atRest([threadId], "0.177.4");
        const chosen = servedSelection("w1:p1");
        expect(chosen?.threadId).toBe(threadId);
        const [toReviewer] = aroundReviewer(heard);
        for (const message of toReviewer.slice(0, -1)) codex.send(message);
        codex.send({ method: "item/started", params: { threadId: "another-thread", turnId: "its-review", item: { type: "enteredReviewMode", id: "its-item" } } });
        codex.send(toReviewer.at(-1)!);
        await read(codex);
        expect(servedSelection("w1:p1")).toBe(chosen);
      });

      it("has the queue wait for the whole of a review Chat started, sends no steer into it, and keeps the thread after it", async () => {
        const { request: recorded, response, heard } = REVIEW.startedHere;
        const codex = await atRest([recorded.threadId], "0.177.4");
        const connection = servedConnection("w1:p1")!;
        const chosen = connection.selection();
        const sent = connection.command({ agent: "codex", kind: "review", instructions: "look at the tests" }, () => true);
        const review = await request(codex, "review/start");
        expect(review["params"]).toEqual(recorded);
        codex.send({ id: review["id"], result: response });
        const answer = await sent;
        if (typeof answer === "string" || "refused" in answer || answer.over === undefined) throw new Error(`the review was not taken: ${JSON.stringify(answer)}`);
        const [toReviewer, after] = aroundReviewer(heard);
        for (const message of toReviewer) codex.send(message);
        expect(await soFar(codex, answer.over)).toBe("pending");
        // Codex steers no review (the fixture's steer.reviewTurn): a Send now is the terminal's, as on a thread at rest
        expect(await connection.steer(recorded.threadId, "now", crypto.randomUUID(), async () => {}, () => {})).toBe("unsent");
        expect(codex.received.filter((message) => message["method"] === "turn/steer")).toEqual([]);
        for (const message of after) codex.send(message);
        expect(await answer.over).toBe(true);
        expect(connection.selection()).toBe(chosen);
      });
    });

    async function fresh() {
      const { codex } = launched("0.171.0", [THREAD]);
      codex.refuseResume(THREAD);
      await codex.next((message) => message["method"] === "thread/loaded/list");
      codex.send({ method: "thread/started", params: { thread: { id: THREAD, parentThreadId: null, ephemeral: false, status: { type: "idle" }, turns: [] } } });
      await read(codex);
      return codex;
    }
    const thread = (status: string) => ({ id: THREAD, parentThreadId: null, ephemeral: false, status: { type: status, activeFlags: [] } });

    it("starts the first turn of a thread Codex just started idle", async () => {
      const codex = await fresh();
      const sent = send();
      const start = await Promise.race([request(codex, "turn/start"), sent.then((answer) => { throw new Error(`nothing went: ${JSON.stringify(answer)}`); })]);
      codex.send({ id: start["id"], result: TURN.response });
      expect(await sent).toMatchObject({ turn: "started" });
    });

    it.each(["its idle status", "a first resume answered idle"])("tells that first turn's end by %s where Ovis did not follow the thread, as Codex told its turn/completed to no one Ovis", async (by) => {
      const codex = await fresh();
      const turn = await taken(codex);
      if (by === "its idle status") codex.refuseResume(THREAD);
      else codex.resumeWith(THREAD, thread("idle"));
      const before = codex.received.length;
      codex.send({ method: "thread/status/changed", params: { threadId: THREAD, status: { type: "active", activeFlags: [] } } });
      // the server answers the resume this starts as it takes it: whatever is sent after comes behind that answer
      await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === THREAD && codex.received.indexOf(message) >= before);
      if (by === "its idle status") {
        expect(await soFar(codex, turn.over)).toBe("pending");
        codex.send({ method: "thread/status/changed", params: { threadId: THREAD, status: { type: "idle" } } });
      }
      expect(await soFar(codex, turn.over)).toBe(true);
    });

    it("sends no second turn on the announced thread after a first that named no turn back", async () => {
      const codex = await fresh();
      const sent = send();
      const start = await request(codex, "turn/start");
      codex.send({ id: start["id"], error: { code: -32603, message: "internal error" } });
      expect(await sent).toBe("unknown");
      expect(await send()).toBe("unsent");
      expect(codex.received.filter((message) => message["method"] === "turn/start")).toHaveLength(1);
    });

    it("takes no late idle announcement over the turn the thread was since heard to run", async () => {
      const { codex } = launched("0.171.0", [THREAD]);
      codex.resumeWith(THREAD, thread("active"));
      await codex.next((message) => message["method"] === "thread/resume");
      codex.send({ method: "turn/started", params: { threadId: THREAD, turn: { id: "u1" } } });
      codex.send({ method: "thread/started", params: { thread: { ...thread("idle"), turns: [] } } });
      await read(codex);
      expect(await send()).toMatchObject({ turn: "running" });
      expect(codex.received.some((message) => message["method"] === "turn/start")).toBe(false);
    });

    it("does not tell question cards that none waits on a thread it never followed", async () => {
      await fresh();
      expect(servedWaitsOnNone("w1:p1")).toBe(false);
    });

    it.each<[string, "changed" | "unsent"]>([["another thread is loaded", "changed"], ["the sender may no longer write", "unsent"]])("sends nothing when %s", async (scenario, outcome) => {
      const codex = await atRest(scenario === "another thread is loaded" ? [THREAD, "other"] : [THREAD]);
      const sent = send(() => scenario !== "the sender may no longer write");
      expect(await sent).toBe(outcome);
      expect(codex.received.some((message) => message["method"] === "turn/start")).toBe(false);
    });

    it("starts no second turn on one it took whose turn/started has not come yet, and names that turn as the one that runs", async () => {
      const codex = await atRest();
      const first = await taken(codex);
      // nor once the end of the turn before is told, behind the answer that named this one
      codex.send(ends("u0"));
      await read(codex);
      const second = await send();
      expect(second).toMatchObject({ turn: "running" });
      expect(codex.received.filter((message) => message["method"] === "turn/start")).toHaveLength(1);
      codex.send(ends(TURN_ID));
      expect(await Promise.all([first.over, typeof second === "string" ? null : second.over])).toEqual([true, true]);
    });

    it("tells the end of the turn it started by that turn's own turn/completed, not by a subagent's or an earlier turn's, nor by the thread reading idle", async () => {
      const codex = await atRest();
      const turn = await taken(codex);
      codex.send({ method: "turn/started", params: { threadId: THREAD, turn: { id: TURN_ID, rootTurnId: TURN_ID } } });
      // a subagent's turn names the parent's as its root and ends on its own thread (codex-app-server-status-0.171.0.jsonl)
      codex.send({ method: "turn/started", params: { threadId: "sub", turn: { id: "v1", rootTurnId: TURN_ID } } });
      codex.send(ends("v1", "completed", "sub"));
      // nor is the end of the turn before, told late
      codex.send(ends("u0"));
      // and the thread reads idle before its turn/completed comes, as recorded there
      codex.send({ method: "thread/status/changed", params: { threadId: THREAD, status: { type: "idle" } } });
      expect(await soFar(codex, turn.over)).toBe("pending");
      codex.send(ends(TURN_ID));
      codex.send(ends(TURN_ID, "failed"));
      expect(await turn.over).toBe(true);
      expect(turn.task?.id).toBe(TURN_ID);
      expect(await turn.task?.outcome).toBe("finished");
    });

    it.each([["interrupted", "0.171.0"], ["failed", "0.171.0"], ["interrupted", "0.177.3"], ["failed", "0.177.3"]] as const)("takes a turn that ended %s as ended by its own turn/completed, as Codex %s told it", async (how, version) => {
      const { threadId, response, told } = endsOf(version)[how];
      const codex = await atRest([threadId], version);
      const sent = servedTurn("w1:p1", threadId, "first", crypto.randomUUID(), () => true);
      const start = await request(codex, "turn/start");
      codex.send({ id: start["id"], result: response });
      const turn = await sent;
      if (typeof turn === "string" || turn.turn !== "started") throw new Error(`turn/start was not taken: ${JSON.stringify(turn)}`);
      // the thread stops running the turn first: it reads idle, or systemError for a turn that failed
      for (const message of told.slice(0, -1)) codex.send(message);
      expect(await soFar(codex, turn.over)).toBe("pending");
      codex.send(told.at(-1)!);
      expect(await turn.over).toBe(true);
      expect(await turn.task?.outcome).toBe(how === "interrupted" ? "cancelled" : "failed");
    });

    it("takes a turn whose end came before its answer as ended", async () => {
      const codex = await atRest();
      const sent = send();
      const start = await request(codex, "turn/start");
      codex.send(ends(TURN_ID));
      codex.send({ id: start["id"], result: TURN.response });
      const turn = await sent;
      expect(turn).toMatchObject({ turn: "started" });
      expect(typeof turn === "string" ? null : await turn.over).toBe(true);
      expect(typeof turn === "string" || turn.turn !== "started" ? null : await turn.task?.outcome).toBe("finished");
    });

    const begins = (turn: string) => ({ method: "turn/started", params: { threadId: THREAD, turn: { id: turn, rootTurnId: turn } } });

    it("ends a turn as its own turn/completed says, whatever a subagent's turn under it ended as", async () => {
      const codex = await atRest();
      const turn = await taken(codex);
      codex.send(begins(TURN_ID));
      codex.send({ method: "turn/started", params: { threadId: "sub", turn: { id: "v1", rootTurnId: TURN_ID } } });
      codex.send(ends("v1", "failed", "sub"));
      expect(await soFar(codex, turn.task!.outcome)).toBe("pending");
      codex.send(ends(TURN_ID));
      expect(await turn.task!.outcome).toBe("finished");
    });

    it("does not infer success when another turn opens the queue without a completion", async () => {
      const codex = await atRest();
      const turn = await taken(codex);
      codex.send(begins("next"));
      expect(await turn.over).toBe(true);
      expect(await turn.task?.outcome).toBe("outcome_unknown");
    });

    it("takes no turn/completed that names no turn for the end of the turn it waits for: that end can no longer be told", async () => {
      const codex = await atRest();
      const turn = await taken(codex);
      codex.send({ method: "turn/completed", params: { threadId: THREAD, turn: { status: "completed", error: null } } });
      expect(await soFar(codex, turn.over)).toBe(false);
    });

    it("takes a turn as over when its answer comes after its end and a later turn's", async () => {
      const codex = await atRest();
      const sent = send();
      const start = await request(codex, "turn/start");
      for (const message of [ends(TURN_ID), begins("u9"), ends("u9")]) codex.send(message);
      codex.send({ id: start["id"], result: TURN.response });
      const turn = await sent;
      if (typeof turn === "string") throw new Error(`turn/start was not taken: ${turn}`);
      expect(await soFar(codex, turn.over)).toBe(true);
    });

    it("takes a turn as over once a later turn of the thread starts, its own end never told", async () => {
      const codex = await atRest();
      const turn = await taken(codex);
      codex.send(begins("u9"));
      expect(await soFar(codex, turn.over)).toBe(true);
    });

    it("waits for the end of a turn the TUI started first, which Codex steered with the message and answered with", async () => {
      const codex = await atRest();
      const sent = send();
      const start = await request(codex, "turn/start");
      codex.send(begins("uB"));
      codex.send({ id: start["id"], result: { turn: { id: "uB", rootTurnId: "uB", status: "inProgress" } } });
      const turn = await sent;
      if (typeof turn === "string") throw new Error(`turn/start was not taken: ${turn}`);
      expect(turn.turn).toBe("started");
      expect(await soFar(codex, turn.over)).toBe("pending");
      codex.send(ends("uB"));
      expect(await turn.over).toBe(true);
    });

    it("holds a send when a second main thread is loaded while the first runs", async () => {
      const codex = await atRest([THREAD, "other"]);
      codex.send(begins("u1"));
      await read(codex);
      expect(await send()).toBe("changed");
      expect(codex.received.filter((message) => message["method"] === "turn/start")).toHaveLength(0);
    });

    it.each(["the connection ends", "the thread changes"])("holds a bound message if %s before turn/start", async scenario => {
      const codex = await atRest();
      if (scenario === "the connection ends") {
        codex.drop();
        await codex.closed;
      } else {
        codex.send({ method: "thread/started", params: { thread: { id: "other" } } });
        await read(codex);
      }
      let asked = false;
      expect(await send(() => { asked = true; return true; })).toBe("changed");
      expect(asked).toBe(false);
    });

    it("allows a typed fallback on its own thread while a question waits", async () => {
      const codex = await atRest();
      codex.send({ id: 41, method: "item/tool/requestUserInput", params: { threadId: THREAD, turnId: "u1", itemId: "i", isBlocking: true, questions: [{ id: "q", header: "Q", question: "Which?", options: null }] } });
      await read(codex);
      expect(await send()).toBe("unsent");
    });

    it.each(["the connection ends", "the pane runs another thread"])("can no longer tell a turn's end once %s", async (scenario) => {
      const codex = await atRest();
      const turn = await taken(codex);
      if (scenario === "the connection ends") codex.drop();
      else codex.send({ method: "thread/started", params: { thread: { id: "t2", parentThreadId: null, ephemeral: false } } });
      expect(await turn.over).toBe(false);
    });

    it("sends nothing into a turn the TUI started, and tells that turn's end, a subagent's turn under it aside", async () => {
      const { codex } = launched("0.171.0", [MAIN]);
      await codex.next((message) => message["method"] === "thread/loaded/list");
      const completed = (own: boolean, from: number) => STATUS.findIndex((message, at) => at >= from && message["method"] === "turn/completed" && ((message["params"] as Message)["threadId"] === MAIN) === own);
      const subagentEnds = completed(false, STATUS.findIndex((message) => message["method"] === "turn/started"));
      const mainEnds = completed(true, subagentEnds);
      // as recorded: the pane's thread runs a turn, and a subagent's turn under it has started
      for (const message of STATUS.slice(0, subagentEnds)) codex.send(message);
      await read(codex);
      const sent = await servedTurn("w1:p1", MAIN, "next", crypto.randomUUID(), () => true);
      if (typeof sent === "string") throw new Error(`the server named no turn: ${sent}`);
      expect(sent.turn).toBe("running");
      expect(codex.received.some((message) => message["method"] === "turn/start")).toBe(false);
      // the subagent's turn ends, then the pane's thread reads idle: neither is the end of the pane's own turn
      for (const message of STATUS.slice(subagentEnds, mainEnds)) codex.send(message);
      expect(await soFar(codex, sent.over)).toBe("pending");
      codex.send(STATUS[mainEnds]!);
      expect(await sent.over).toBe(true);
    });

    it("tells the end of a turn it was not told the start of by the thread reading idle", async () => {
      const { codex } = launched("0.171.0", [THREAD]);
      // as for a thread's first turn: Ovis is subscribed once it runs, after its turn/started went out
      await running(codex, THREAD);
      await read(codex);
      const sent = await send();
      if (typeof sent === "string") throw new Error(`the server named no turn: ${sent}`);
      expect(sent.turn).toBe("running");
      expect(await soFar(codex, sent.over)).toBe("pending");
      codex.send({ method: "thread/status/changed", params: { threadId: THREAD, status: { type: "idle" } } });
      expect(await sent.over).toBe(true);
    });

    it.each(["the connection ends", "Codex answers an error"])("does not know it went when %s before a turn comes back", async (scenario) => {
      const codex = await atRest();
      const sent = send();
      const start = await request(codex, "turn/start");
      if (scenario === "the connection ends") codex.drop();
      else codex.send({ id: start["id"], error: { code: -32603, message: "internal error" } });
      expect(await sent).toBe("unknown");
    });

    it("runs async confirm after thread/loaded/list and revalidates loaded threads on idle /resume in startTurn and plan", async () => {
      const OTHER = "01a210a7-62bd-79a2-9c7b-0c09d625d337";
      const loaded = [THREAD];
      const { codex } = launched("0.171.0", loaded);
      await running(codex, THREAD);
      codex.send({ method: "thread/status/changed", params: { threadId: THREAD, status: { type: "idle" } } });
      await read(codex);

      // 1. startTurn: confirm returns false after thread/loaded/list -> returns "changed", no turn/start
      let writes = 0;
      const beforeLists = codex.received.filter((m) => m["method"] === "thread/loaded/list").length;
      const refusedTurn = await servedTurn("w1:p1", THREAD, "hello", crypto.randomUUID(), () => { writes++; return true; }, async () => {
        expect(codex.received.filter((m) => m["method"] === "thread/loaded/list").length).toBeGreaterThan(beforeLists);
        return false;
      });
      expect(refusedTurn).toBe("changed");
      expect(writes).toBe(0);

      // 2. startTurn: idle /resume loads OTHER during confirm -> post-confirm thread/loaded/list catches it
      const resumedTurn = await servedTurn("w1:p1", THREAD, "must not hit A", crypto.randomUUID(), () => { writes++; return true; }, async () => {
        loaded.push(OTHER);
        codex.send({ method: "thread/status/changed", params: { threadId: OTHER, status: { type: "idle" } } });
        await read(codex);
        return true;
      });
      expect(resumedTurn).toBe("changed");
      expect(writes).toBe(0);
      expect(codex.received.some((m) => m["method"] === "turn/start")).toBe(false);

      // 3. plan: idle /resume loads OTHER during confirm -> returns "changed", no thread/settings/update
      loaded.splice(1);
      codex.send({ method: "thread/settings/updated", params: { threadId: THREAD, threadSettings: { model: "m" } } });
      await read(codex);
      const planSent = servedPlan("w1:p1", THREAD, () => { writes++; return true; }, async () => {
        loaded.push(OTHER);
        codex.send({ method: "thread/status/changed", params: { threadId: OTHER, status: { type: "idle" } } });
        await read(codex);
        return true;
      });
      codex.send({ id: (await request(codex, "collaborationMode/list"))["id"], result: { data: [{ name: "Plan", mode: "plan", reasoning_effort: "medium" }] } });
      codex.send({ id: (await request(codex, "config/read"))["id"], result: { config: {} } });
      expect(await planSent).toBe("changed");
      expect(writes).toBe(0);
      expect(codex.received.some((m) => m["method"] === "thread/settings/update")).toBe(false);
    });

    it("re-checks pane and loaded threads before sending turn/steer", async () => {
      const loaded = ["t1"];
      const { codex: steerCodex, servers, program } = launched("0.171.0", loaded);
      await running(steerCodex);
      steerCodex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "turn" } } });
      await read(steerCodex);
      const target = servers.steerTarget("w1:p1", ["codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`])!;
      let checks = 0;
      let writes = 0;
      const outcome = await target.send("steer-msg", crypto.randomUUID(), async () => {
        checks++;
        if (checks === 2) {
          loaded.push("t2");
          steerCodex.send({ method: "thread/status/changed", params: { threadId: "t2", status: { type: "idle" } } });
          await read(steerCodex);
        }
      }, () => { writes++; });
      expect(outcome).toBe("changed");
      expect(checks).toBe(2);
      expect(writes).toBe(0);
      expect(steerCodex.received.some((m) => m["method"] === "turn/steer")).toBe(false);
    });
  });


  describe("the conversation its own server holds for the TUI", () => {
    /**
     * What Codex's server answered a second client: 0.171.0's while its real TUI (codex --remote) ran, the threads loaded
     * after one exchange (the pane's and the one Codex titles it in, aside) and after a /new; 0.177.3's with Ovis's client
     * alone, after one exchange and after a second thread. Each as thread/read describes it, and the rollout of the first.
     * Recorded in an isolated CODEX_HOME.
     */
    const RECORDINGS = {
      "0.171.0": { text: readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-conversations-0.171.0.json"), "utf8"), first: "01a2196f-48d2-7353-b50a-04524b6d1886" },
      "0.177.3": { text: readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-conversations-0.177.3.json"), "utf8"), first: "01a26a3d-1b85-7000-a3a8-9da04361f631" },
    };
    const FIRST = RECORDINGS["0.171.0"].first;
    const NEW = "01a2196f-f948-7c51-9c2d-9790944fe6d6";

    type Reads = (recorded: { read: Record<string, Message> }, loaded: string[]) => Record<string, Message | (() => Message)>;
    function pane(at: "afterFirstAnswer" | "afterNew", screen: string, { reads, version = "0.171.0" }: { reads?: Reads; version?: keyof typeof RECORDINGS } = {}) {
      const home = join(root(), "codex");
      const recorded = JSON.parse(RECORDINGS[version].text.replaceAll("<codex-home>", home).replaceAll("<cwd>", dirname(home))) as
        { loaded: Record<"afterFirstAnswer" | "afterNew", { data: string[] }>; read: Record<string, Message>; rollout: Message[] };
      const first = String(((recorded.read[RECORDINGS[version].first]!)["thread"] as Message)["path"]);
      mkdirSync(dirname(first), { recursive: true });
      writeFileSync(first, recorded.rollout.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      const loaded = [...recorded.loaded[at].data];
      const { codex, program } = launched(version, loaded, reads?.(recorded, loaded) ?? recorded.read);
      const tui = { pid: 2147483647, name: "codex", argv: ["/usr/bin/codex", "--remote", `unix://${join(dirname(program), "codex.sock")}`] };
      const spies = [
        spyOn(herdr, "agentGet").mockResolvedValue({ pane_id: "w1:p1", agent: "codex", cwd: dirname(home) } as Awaited<ReturnType<typeof herdr.agentGet>>),
        spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "w1:p1", foreground_processes: [tui] }),
        spyOn(herdr, "paneRead").mockResolvedValue({ text: screen } as Awaited<ReturnType<typeof herdr.paneRead>>),
      ];
      cleanups.push(() => { for (const spy of spies) spy.mockRestore(); });
      const proofs = new Map<string, string>();
      const lookup = async () => {
        // Ovis subscribes to the threads loaded as it connected once it is ready
        await codex.next((message) => message["method"] === "thread/resume");
        return await rollout.codexTranscriptPath("w1:p1", dirname(home), home, undefined, false, false, proofs);
      };
      return { first, home, proofs, lookup, codex, recorded };
    }

    it.each(["0.171.0", "0.177.3"] as const)("reads the one Codex %s holds, with no screen or folder evidence, and proves its file", async (version) => {
      const { first, home, proofs, lookup } = pane("afterFirstAnswer", "\u203a Ask Codex to do anything", { version });
      expect(await lookup()).toEqual({ path: first, how: "served" });
      const file = statSync(first, { bigint: true });
      expect(proofs.get(first)).toBe(`${file.dev}:${file.ino}`);
      expect(await rollout.codexOpenRollout("w1:p1", null, home)).toBe(first);
    });

    const said = (path: string, id: string, answer: string, asked = "Explain it") => writeFileSync(path, [
      { type: "session_meta", payload: { id, cwd: dirname(dirname(path)), originator: "codex-tui", cli_version: "0.171.0", source: "vscode" } },
      { type: "event_msg", payload: { type: "user_message", message: asked } },
      { type: "event_msg", payload: { type: "agent_message", message: answer } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n", { flag: "a" });

    it("after a /new and a /resume of the first, still loaded, tells the TUI's among the server's own by the screen", async () => {
      const answer = "The first conversation explains how the launcher keeps its app server beside the terminal it serves.";
      const { first, lookup, recorded } = pane("afterNew", `>_ OpenAI Codex (v0.171.0)\n\n\u203a Explain it\n\n\u2022 ${answer}\n\n\u203a Ask Codex to do anything`);
      said(first, FIRST, answer);
      const next = String(((recorded.read[NEW]!)["thread"] as Message)["path"]);
      said(next, NEW, "The second conversation answers something else entirely, about a thread that was started anew.");
      expect(await lookup()).toEqual({ path: first, how: "inferred" });
    });

    it("after a /new, tells the new one by short answers the screen shows under their prompts", async () => {
      const { lookup, recorded } = pane("afterNew", ">_ OpenAI Codex (v0.171.0)\n\n\u203a What colour is the sky?\n\n\u2022 The sky is usually a clear bright blue by day.\n\n"
        + "\u203a And at sunset?\n\n\u2022 At sunset it turns orange, pink and deep red.\n\n\u203a Ask Codex to do anything");
      const next = String(((recorded.read[NEW]!)["thread"] as Message)["path"]);
      said(next, NEW, "The sky is usually a clear bright blue by day.", "What colour is the sky?");
      writeFileSync(next, [
        { type: "event_msg", payload: { type: "user_message", message: "And at sunset?" } },
        { type: "event_msg", payload: { type: "agent_message", message: "At sunset it turns orange, pink and deep red." } },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n", { flag: "a" });
      expect(await lookup()).toEqual({ path: next, how: "inferred" });
    });

    // The first holds a long answer no other gave, then commands in fenced blocks, which Codex draws without the fence lines;
    // the other gave the last of them in plain text. The screen as read binds the first, as origin/main does: no reading
    // without the tip under the last reply may stand in for that (it runs only where the first binds none).
    const twins = {
      "a hook row quoted in the last prompt": { asked: "Print the command for this hook:", shownAsked: ["› Print the command for this hook:", "  ↳ Hook · Stop completed"],
        recordedAsked: "Print the command for this hook:\n↳ Hook · Stop completed", command: "bun test apps/host", twinCommand: "bun test apps/host" },
      "a plain-text twin of the last two answers": { asked: "Which command runs the tests?", shownAsked: ["› Which command runs the tests?"],
        recordedAsked: "Which command runs the tests?", command: "bun test apps/host --watch", twinCommand: "bun test apps/host" },
    };
    for (const [shape, { asked, shownAsked, recordedAsked, command, twinCommand }] of Object.entries(twins)) it(`binds the one whose earlier long answer the screen shows above a Codex tip, with ${shape} (#5564)`, async () => {
      const answer = "The first conversation explains how the launcher keeps its app server beside the terminal it serves.";
      const run = (line: string, fenced: boolean) => `Run this from the repository root:\n\n${fenced ? `\x60\x60\x60bash\n${line}\n\x60\x60\x60` : line}`;
      const { first, lookup, recorded } = pane("afterNew", [">_ OpenAI Codex (v0.171.0)", "", "› Explain it", "", `• ${answer}`, "",
        "› Which command checks it?", "", "• Run this from the repository root:", "", "  bun run check fast", "", ...shownAsked, "", "• Run this from the repository root:", "",
        `  ${command}`, "  └ Tip: Use /fork to branch the current chat into a new one.", "", "  Worked for 2s • 7:02 PM", "", "› Ask Codex to do anything", "",
        "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n"));
      const records = (turns: [asked: string, reply: string][]) => turns.flatMap(([asked, reply]) => [
        { type: "event_msg", payload: { type: "user_message", message: asked } },
        { type: "event_msg", payload: { type: "agent_message", message: reply } },
      ]).map((entry) => JSON.stringify(entry)).join("\n") + "\n";
      said(first, FIRST, answer);
      writeFileSync(first, records([["Which command checks it?", run("bun run check fast", true)], [recordedAsked, run(command, true)]]), { flag: "a" });
      const next = String(((recorded.read[NEW]!)["thread"] as Message)["path"]);
      said(next, NEW, run("bun run check fast", false), "Which command checks it?");
      writeFileSync(next, records([[asked, run(twinCommand, false)]]), { flag: "a" });
      expect(await lookup()).toEqual({ path: first, how: "inferred" });
    });

    it("takes none when an answer the screen shows was given in another of them too, as in a fork", async () => {
      // the new one forked the first: the long answer both hold, then short replies of its own the match cannot weigh
      const answer = "The first conversation explains how the launcher keeps its app server beside the terminal it serves.";
      const replies = Array.from({ length: 8 }, (_, at) => `ok ${at}`);
      const { first, lookup, recorded } = pane("afterNew", `>_ OpenAI Codex (v0.171.0)\n\n\u203a Explain it\n\n\u2022 ${answer}\n\n`
        + replies.map((reply) => `\u203a Again\n\n\u2022 ${reply}\n\n`).join("") + "\u203a Ask Codex to do anything");
      said(first, FIRST, answer);
      const next = String(((recorded.read[NEW]!)["thread"] as Message)["path"]);
      said(next, NEW, answer);
      for (const reply of replies) said(next, NEW, reply, "Again");
      expect(await lookup()).toBeNull();
    });

    it("takes none when the server loads another thread while Ovis reads them, as a /new does", async () => {
      const { lookup } = pane("afterFirstAnswer", "\u203a Ask Codex to do anything", { reads: (recorded, loaded) => ({
        ...recorded.read, [FIRST]: () => { if (!loaded.includes(NEW)) loaded.push(NEW); return recorded.read[FIRST]!; },
      }) });
      expect(await lookup()).toBeNull();
    });

    it("takes none when the path the server names leads to another thread's file", async () => {
      const { first, lookup, recorded } = pane("afterFirstAnswer", "\u203a Ask Codex to do anything");
      // another thread's own rollout, in the same store
      const other = join(dirname(first), "rollout-2026-11-27T05-00-00-01a21970-0000-7000-8000-000000000000.jsonl");
      rmSync(first);
      said(other, "01a21970-0000-7000-8000-000000000000", "Another conversation entirely.");
      symlinkSync(other, first);
      expect(await lookup()).toBeNull();
      expect(recorded.read[FIRST]).toBeDefined();
    });

    describe("among several, takes none", () => {
      const answer = "The first conversation explains how the launcher keeps its app server beside the terminal it serves.";
      const resumedFirst = `>_ OpenAI Codex (v0.171.0)\n\n\u203a Explain it\n\n\u2022 ${answer}\n\n\u203a Ask Codex to do anything`;
      const written = (recorded: { read: Record<string, Message> }, first: string, other = "The second conversation answers something else entirely, about a thread that was started anew.") => {
        said(first, FIRST, answer);
        const next = String(((recorded.read[NEW]!)["thread"] as Message)["path"]);
        said(next, NEW, other);
        return next;
      };

      it("while another of them runs a turn, whose answer may not be written yet", async () => {
        const { first, lookup, recorded } = pane("afterNew", resumedFirst, { reads: (recorded) => ({
          ...recorded.read, [NEW]: { thread: { ...(recorded.read[NEW]!["thread"] as Message), status: { type: "active", activeFlags: [] } } },
        }) });
        written(recorded, first);
        expect(await lookup()).toBeNull();
      });

      it("when one of them is too long to be weighed whole", async () => {
        const { first, lookup, recorded } = pane("afterNew", resumedFirst);
        const next = written(recorded, first);
        writeFileSync(next, JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "x".repeat(1024 * 1024) } }) + "\n", { flag: "a" });
        expect(await lookup()).toBeNull();
      });

      it("when the server loads another thread while the screen is read", async () => {
        let reads = 0;
        const { first, lookup, recorded } = pane("afterNew", resumedFirst, { reads: (recorded, loaded) => ({
          ...recorded.read, [FIRST]: () => { if (++reads === 2 && !loaded.includes("01a21970-0000-7000-8000-000000000001")) loaded.push("01a21970-0000-7000-8000-000000000001"); return recorded.read[FIRST]!; },
        }) });
        written(recorded, first);
        expect(await lookup()).toBeNull();
        expect(reads).toBeGreaterThanOrEqual(2);
      });
    });

    it("after a /new not written yet, takes none, though the previous conversation is still in the history above", async () => {
      const answer = "The first conversation explains how the launcher keeps its app server beside the terminal it serves.";
      const { first, lookup, codex } = pane("afterNew", `>_ OpenAI Codex (v0.171.0)\n\n\u203a Explain it\n\n\u2022 ${answer}\n\n  Worked for 2s\n\n`
        + ">_ OpenAI Codex (v0.171.0)\n\n\u203a Ask Codex to do anything");
      said(first, FIRST, answer);
      expect(await lookup()).toBeNull();
      expect(codex.received.some((message) => message["method"] === "thread/read" && (message["params"] as Message)["threadId"] === NEW)).toBe(true);
    });
  });

  describe("a Chat command for the pane's own thread", () => {
    /** A thread at rest, and Ovis's connection to its server. */
    async function atRest(threads: Parameters<typeof launched>[2] = {}, loaded = ["t1"]) {
      const { codex } = launched("0.177.4", loaded, threads);
      await running(codex);
      idle(codex);
      await read(codex);
      return { codex, connection: servedConnection("w1:p1")! };
    }
    const sentOf = (codex: ReturnType<typeof codexServer>, method: string) => codex.received.filter((message) => message["method"] === method);

    it("starts a skill's turn as the TUI does, with the path Codex lists for the thread's own folder, and has the next message wait for it", async () => {
      const cwd = root();
      const { codex, connection } = await atRest({ t1: { thread: { id: "t1", cwd } } });
      const sent = connection.command({ agent: "codex", kind: "skill", input: "$probe hello", name: "probe" }, () => true);
      const list = await request(codex, "skills/list");
      expect(list["params"]).toEqual({ cwds: [cwd], forceReload: true });
      const path = join(cwd, "probe", "SKILL.md");
      codex.send({ id: list["id"], result: { data: [{ cwd, errors: [], skills: [{ name: "probe", enabled: true, path }] }] } });
      const turn = await request(codex, "turn/start");
      expect(turn["params"]).toMatchObject({ threadId: "t1", input: [
        { type: "text", text: "$probe hello", text_elements: [] }, { type: "skill", name: "probe", path },
      ] });
      codex.send({ id: turn["id"], result: { turn: { id: "skill-turn" } } });
      expect(await sent).toHaveProperty("over");
      expect(await servedTurn("w1:p1", "t1", "next", crypto.randomUUID(), () => true)).toMatchObject({ turn: "running" });
      expect(sentOf(codex, "turn/start")).toHaveLength(1);
    });

    it("leaves a skill two enabled paths share to the terminal", async () => {
      const cwd = root();
      const { codex, connection } = await atRest({ t1: { thread: { id: "t1", cwd } } });
      const sent = connection.command({ agent: "codex", kind: "skill", input: "$probe", name: "probe" }, () => true);
      const list = await request(codex, "skills/list");
      const skills = ["a", "b"].map((dir) => ({ name: "probe", enabled: true, path: join(cwd, dir, "SKILL.md") }));
      codex.send({ id: list["id"], result: { data: [{ cwd, errors: [], skills }] } });
      expect(await sent).toBe("unsent");
      expect(sentOf(codex, "turn/start")).toEqual([]);
    });

    it("holds a skill when Codex starts another thread while its skills are listed", async () => {
      const cwd = root();
      const { codex, connection } = await atRest({ t1: { thread: { id: "t1", cwd } } });
      const sent = connection.command({ agent: "codex", kind: "skill", input: "$probe", name: "probe" }, () => true);
      const list = await request(codex, "skills/list");
      codex.send({ method: "thread/started", params: { thread: { id: "t2", parentThreadId: null, ephemeral: false } } });
      codex.send({ id: list["id"], result: { data: [{ cwd, errors: [], skills: [{ name: "probe", enabled: true, path: join(cwd, "SKILL.md") }] }] } });
      expect(await sent).toBe("changed");
      expect(sentOf(codex, "turn/start")).toEqual([]);
    });

    it("starts a review as a turn of the thread, only while it is at rest, and has the next message wait for it", async () => {
      const { codex } = launched("0.177.4", ["t1"]);
      await running(codex);
      await read(codex);
      const connection = servedConnection("w1:p1")!;
      // running(): the thread runs a turn, where the TUI refuses /review too
      expect(await connection.command({ agent: "codex", kind: "review", instructions: "" }, () => true)).toBe("unsent");
      expect(sentOf(codex, "review/start")).toEqual([]);
      idle(codex);
      await read(codex);
      let asked = 0;
      const sent = connection.command({ agent: "codex", kind: "review", instructions: "look at the tests" }, () => { asked++; return true; });
      const review = await request(codex, "review/start");
      expect(review["params"]).toEqual({ threadId: "t1", target: { type: "custom", instructions: "look at the tests" }, delivery: "inline" });
      expect(asked).toBe(1);
      codex.send({ id: review["id"], result: { turn: { id: "review-turn", status: "inProgress" }, reviewThreadId: "t1" } });
      expect(await sent).toHaveProperty("over");
      expect(await servedTurn("w1:p1", "t1", "next", crypto.randomUUID(), () => true)).toMatchObject({ turn: "running" });
      expect(sentOf(codex, "review/start")).toHaveLength(1);
      expect(sentOf(codex, "turn/start")).toEqual([]);
    });

    it("counts a review Codex answers for another thread as not confirmed", async () => {
      const { codex, connection } = await atRest();
      const sent = connection.command({ agent: "codex", kind: "review", instructions: "" }, () => true);
      const review = await request(codex, "review/start");
      expect(review["params"]).toEqual({ threadId: "t1", target: { type: "uncommittedChanges" }, delivery: "inline" });
      codex.send({ id: review["id"], result: { turn: { id: "elsewhere" }, reviewThreadId: "t2" } });
      expect(await sent).toBe("unknown");
    });

    it("counts a review Codex answers with an error as refused, with Codex's reason", async () => {
      const { codex, connection } = await atRest();
      const sent = connection.command({ agent: "codex", kind: "review", instructions: "" }, () => true);
      const review = await request(codex, "review/start");
      // review_start answers an error only before the review starts (codex-rs turn_processor.rs at rust-v0.177.4)
      codex.send({ id: review["id"], error: { code: -32600, message: "thread not found: t1" } });
      expect(await sent).toEqual({ refused: "thread not found: t1" });
    });

    it("renames by Codex's own answer, leaves a refusal to the terminal, and never types a rename whose answer was lost", async () => {
      let name: string | null = null;
      const { codex, connection } = await atRest({ t1: () => ({ thread: { id: "t1", name } }) });
      const rename = { agent: "codex", kind: "rename", name: "mine" } as const;
      // a sender that may no longer type: nothing goes
      expect(await connection.command(rename, () => false)).toBe("unsent");
      expect(sentOf(codex, "thread/name/set")).toEqual([]);
      const nth = (count: number) => codex.next(() => sentOf(codex, "thread/name/set").length === count).then(() => sentOf(codex, "thread/name/set")[count - 1]!);
      const refused = connection.command(rename, () => true);
      codex.send({ id: (await nth(1))["id"], error: { code: -32600, message: "thread is read only" } });
      expect(await refused).toBe("unsent");
      const taken = connection.command(rename, () => true);
      const set = await nth(2);
      expect(set["params"]).toEqual({ threadId: "t1", name: "mine" });
      name = "mine";
      codex.send({ id: set["id"], result: {} });
      expect(await taken).toEqual({ text: expect.stringContaining("mine") });
      const lost = connection.command(rename, () => true);
      await nth(3);
      codex.drop();
      expect(await lost).toBe("unknown");
    });

    it("holds a rename when another main thread loads while the sender is asked again", async () => {
      const loaded = ["t1"];
      const { codex, connection } = await atRest({}, loaded);
      const sent = connection.command({ agent: "codex", kind: "rename", name: "renamed" }, () => true, async () => {
        loaded.push("t2");
        return true;
      });
      expect(await sent).toBe("changed");
      expect(sentOf(codex, "thread/name/set")).toEqual([]);
    });
  });

  it("runs a bare /plan as the TUI does: Plan mode with Plan's own effort and the thread's model as it is then", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "gpt-6.2-astra", effort: "low" } } });
    idle(codex);
    await read(codex);
    const sent = servedPlan("w1:p1", "t1", () => true);
    const modes = await request(codex, "collaborationMode/list");
    const config = await request(codex, "config/read");
    // the user switched models while Ovis looked Plan up: the update keeps the new one
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "gpt-6.2-sol" } } });
    await read(codex);
    codex.send({ id: modes["id"], result: { data: [{ name: "Plan", mode: "plan", model: null, reasoning_effort: "medium" }, { name: "Default", mode: "default", model: null, reasoning_effort: null }] } });
    codex.send({ id: config["id"], result: { config: {} } });
    const update = await request(codex, "thread/settings/update");
    expect(update["params"]).toEqual({ threadId: "t1", collaborationMode: { mode: "plan", settings: { model: "gpt-6.2-sol", reasoning_effort: "medium", developer_instructions: null } } });
    codex.send({ id: update["id"], result: {} });
    expect(await sent).toBe("applied");
  });

  it("takes Plan's effort from Codex's config where it sets one", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "m" } } });
    idle(codex);
    await read(codex);
    const sent = servedPlan("w1:p1", "t1", () => true);
    codex.send({ id: (await request(codex, "collaborationMode/list"))["id"], result: { data: [{ name: "Plan", mode: "plan", reasoning_effort: "medium" }] } });
    codex.send({ id: (await request(codex, "config/read"))["id"], result: { config: { plan_mode_reasoning_effort: "high" } } });
    const update = await request(codex, "thread/settings/update");
    expect((update["params"] as { collaborationMode: { settings: { reasoning_effort: string } } }).collaborationMode.settings.reasoning_effort).toBe("high");
    codex.send({ id: update["id"], result: {} });
    expect(await sent).toBe("applied");
  });

  it("sends no /plan while a turn runs or may run, for another thread, before the model is known, or once the sender is revoked", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    // running(): the thread is active, so not idle
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "m" } } });
    await read(codex);
    expect(await servedPlan("w1:p1", "t1", () => true)).toBe("unsent");
    idle(codex);
    await read(codex);
    expect(await servedPlan("w1:p1", "t2", () => true)).toBe("unsent");
    expect(await servedPlan("w9:p9", "t1", () => true)).toBe("unsent");
    const revoked = servedPlan("w1:p1", "t1", () => false);
    codex.send({ id: (await request(codex, "collaborationMode/list"))["id"], result: { data: [{ name: "Plan", mode: "plan", reasoning_effort: "medium" }] } });
    codex.send({ id: (await request(codex, "config/read"))["id"], result: { config: {} } });
    expect(await revoked).toBe("unsent");
    codex.send({ method: "turn/started", params: { threadId: "t1", turn: { id: "u1" } } });
    await read(codex);
    expect(await servedPlan("w1:p1", "t1", () => true)).toBe("unsent");
    expect(codex.received.filter((message) => message["method"] === "thread/settings/update")).toEqual([]);
    expect(servesCommands("w1:p1")).toBe(true);
    expect(servesCommands("w9:p9")).toBe(false);
  });

  it("calls a /plan whose server went before it answered unknown, and one it refused unsent", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "m" } } });
    idle(codex);
    await read(codex);
    const answerLookups = async () => {
      codex.send({ id: (await codex.next((message) => message["method"] === "collaborationMode/list" && !answered.has(message)))["id"], result: { data: [{ name: "Plan", mode: "plan", reasoning_effort: "medium" }] } });
      codex.send({ id: (await codex.next((message) => message["method"] === "config/read" && !answered.has(message)))["id"], result: { config: {} } });
      for (const message of codex.received) if (message["method"] === "collaborationMode/list" || message["method"] === "config/read") answered.add(message);
    };
    const answered = new Set<Record<string, unknown>>();
    const refused = servedPlan("w1:p1", "t1", () => true);
    await answerLookups();
    const first = await request(codex, "thread/settings/update");
    codex.send({ id: first["id"], error: { code: -32600, message: "no" } });
    expect(await refused).toBe("unsent");
    const dropped = servedPlan("w1:p1", "t1", () => true);
    await answerLookups();
    await codex.next((message) => message["method"] === "thread/settings/update" && message !== first);
    codex.drop();
    expect(await dropped).toBe("unknown");
  });

  it("sends no /plan when Codex's config cannot be read, which may set Plan's effort", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "m" } } });
    idle(codex);
    await read(codex);
    const sent = servedPlan("w1:p1", "t1", () => true);
    codex.send({ id: (await request(codex, "collaborationMode/list"))["id"], result: { data: [{ name: "Plan", mode: "plan", reasoning_effort: "medium" }] } });
    codex.send({ id: (await request(codex, "config/read"))["id"], error: { code: -32603, message: "unreadable" } });
    expect(await sent).toBe("unsent");
    expect(codex.received.filter((message) => message["method"] === "thread/settings/update")).toEqual([]);
  });

  it("sends no /plan while another thread is loaded, which the TUI may show after a /resume or /new", async () => {
    const { codex } = launched("0.171.0", ["t1", "t9"]);
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "m" } } });
    idle(codex);
    await read(codex);
    const sent = servedPlan("w1:p1", "t1", () => true);
    codex.send({ id: (await request(codex, "collaborationMode/list"))["id"], result: { data: [{ name: "Plan", mode: "plan", reasoning_effort: "medium" }] } });
    codex.send({ id: (await request(codex, "config/read"))["id"], result: { config: {} } });
    expect(await sent).toBe("unsent");
    expect(codex.received.filter((message) => message["method"] === "thread/settings/update")).toEqual([]);
  });

  // model/list as Codex 0.171.0 answered it in an isolated CODEX_HOME (two of its models, one hidden one added)
  const MODELS = { data: [
    { id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", hidden: false, defaultReasoningEffort: "low",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"].map((reasoningEffort) => ({ reasoningEffort, description: "" })) },
    { id: "gpt-5.5", model: "gpt-5.5", displayName: "GPT-5.5", hidden: false, defaultReasoningEffort: "medium",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"].map((reasoningEffort) => ({ reasoningEffort, description: "" })) },
    { id: "codex-auto-review", model: "codex-auto-review", displayName: "Auto review", hidden: true, defaultReasoningEffort: "low", supportedReasoningEfforts: [] },
  ], nextCursor: null };

  it("lists the models Codex offers, its hidden ones aside, with the efforts of the one the pane's thread runs and that model's default marked", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "gpt-5.5", effort: "high" } } });
    await read(codex);
    const listed = servedConnection("w1:p1")!.modelState();
    codex.send({ id: (await request(codex, "model/list"))["id"], result: MODELS });
    expect(await listed).toEqual({
      via: "codex", models: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" }, { id: "gpt-5.5", label: "GPT-5.5" }],
      efforts: [{ id: "low", label: "low" }, { id: "medium", label: "medium", default: true }, { id: "high", label: "high" }, { id: "xhigh", label: "xhigh" }],
      current: { model: "gpt-5.5", effort: "high" },
    });
    // ordinary reads share the connection's list
    await servedConnection("w1:p1")!.modelState();
    expect(codex.received.filter((message) => message["method"] === "model/list")).toHaveLength(1);
  });

  it("refreshes a cached Codex catalog before a pane pick can reach thread/settings/update", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    idle(codex);
    await read(codex);
    using _pane = spyOn(herdr, "paneGet").mockResolvedValue({ pane_id: "w1:p1", terminal_id: "term-1", agent: "codex", agent_status: "idle" } as HerdrPane);
    const control = (await paneControl("w1:p1", (_id, run) => run()))!;
    const choices = control.read();
    const first = await request(codex, "model/list");
    codex.send({ id: first["id"], result: MODELS });
    expect((await choices)?.models.map(model => model.id)).toContain("gpt-5.5");
    const changing = control.change({ model: "gpt-5.5" });
    const again = await codex.next(message => message["method"] === "model/list" && message["id"] !== first["id"]);
    codex.send({ id: again["id"], result: { ...MODELS, data: MODELS.data.slice(0, 1) } });
    const refusal = await changing.catch((error: unknown) => error);
    expect(refusal).toMatchObject({ message: "That choice is not one the agent offers now." });
    expect(codex.received.filter(message => message["method"] === "thread/settings/update")).toEqual([]);
    expect((await control.read())?.models.map(model => model.id)).toEqual(["gpt-6.2-sol"]);
  });

  it("sets a model for the thread's next turns as /model does, and answers with the settings Codex reads back", async () => {
    const thread = { id: "t1", parentThreadId: null, ephemeral: false, model: "gpt-6.2-sol", reasoningEffort: "low" };
    const { codex } = launched("0.171.0", ["t1"], { t1: () => ({ thread }) });
    await running(codex);
    codex.send({ method: "thread/settings/updated", params: { threadId: "t1", threadSettings: { model: "gpt-6.2-sol", effort: "low" } } });
    idle(codex);
    await read(codex);
    const changed = servedConnection("w1:p1")!.changeSettings("t1", { model: "gpt-5.5" });
    const update = await request(codex, "thread/settings/update");
    expect(update["params"]).toEqual({ threadId: "t1", model: "gpt-5.5" });
    // Codex moves to the model's own default effort with it: what it reads back is shown, not what was asked
    Object.assign(thread, { model: "gpt-5.5", reasoningEffort: "medium" });
    codex.send({ id: update["id"], result: {} });
    expect(await changed).toBe("applied");
    expect(servedStatus("w1:p1")?.settings).toMatchObject({ model: "gpt-5.5", effort: "medium" });
  });

  it("reads back a change to a thread with no turn yet, which Codex subscribes Ovis to and tells nothing of", async () => {
    // measured on 0.171.0 with the TUI and Ovis as two clients: before its first turn the thread has no rollout, so
    // Ovis's thread/resume is refused and thread/settings/updated goes to the TUI alone; thread/read says the settings
    const thread = { id: "t1", parentThreadId: null, ephemeral: false, status: { type: "idle" }, model: "gpt-6.2-astra", reasoningEffort: "low" };
    const { codex } = launched("0.171.0", ["t1"], { t1: () => ({ thread }) });
    await codex.next((message) => message["method"] === "thread/loaded/list");
    codex.refuseResume("t1");
    codex.send({ method: "thread/started", params: { thread } });
    await read(codex);
    const listed = servedConnection("w1:p1")!.modelState();
    codex.send({ id: (await request(codex, "model/list"))["id"], result: MODELS });
    expect((await listed)?.current).toEqual({ model: "gpt-6.2-astra", effort: "low" });
    for (const [change, settings] of [[{ effort: "medium" }, { reasoningEffort: "medium" }], [{ model: "gpt-6.2-sol" }, { model: "gpt-6.2-sol" }]] as const) {
      const changed = servedConnection("w1:p1")!.changeSettings("t1", change);
      const update = await codex.next((message) => message["method"] === "thread/settings/update" && JSON.stringify(message["params"]) === JSON.stringify({ threadId: "t1", ...change }));
      Object.assign(thread, settings);
      codex.send({ id: update["id"], result: {} });
      expect(await changed).toBe("applied");
    }
    expect((await servedConnection("w1:p1")!.modelState())?.current).toEqual({ model: "gpt-6.2-sol", effort: "medium" });
    expect(servedStatus("w1:p1")?.settings).toMatchObject({ model: "gpt-6.2-sol", effort: "medium" });
  });

  describe("as Codex 0.177.3 took a change from a second client beside its TUI", () => {
    /**
     * Recorded on 0.177.3 with its real TUI (codex --remote) holding the thread and a second client beside it, in an
     * isolated CODEX_HOME with a stub model provider: before the thread's first turn Codex refused that client's
     * thread/resume, took an effort with `{}` and told it nothing; after one turn (which loaded an ephemeral thread
     * aside) and an idle resume it answered each update `{}` and told the client the thread's settings, and thread/read
     * said them. The TUI's next turn asked the model provider for the model and effort set (nextTurn).
     */
    type Change = { request: Message; response: Message; notifications: Message[]; read: { request: Message; response: Message } };
    const SETTINGS = JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", "codex-app-server-settings-0.177.3.json"), "utf8")) as {
      started: Message[]; models: Message; beforeFirstTurn: { effort: Change }; aside: Record<string, Message>;
      resume: { request: Message; response: Message }; model: Change; effort: Change;
    };
    const [PANE, ASIDE] = SETTINGS.started.map((message) => String(((message["params"] as Message)["thread"] as Message)["id"])) as [string, string];

    it("sets an effort before the first turn and a model and an effort after it, each as thread/read reads it back", async () => {
      const loaded: string[] = [];
      let current: Message = { thread: (SETTINGS.started[0]!["params"] as Message)["thread"] };
      const { codex } = launched("0.177.3", loaded, { [PANE]: () => current, [ASIDE]: SETTINGS.aside[ASIDE]! });
      await codex.next((message) => message["method"] === "thread/loaded/list");
      loaded.push(PANE);
      codex.send(SETTINGS.started[0]!);
      await read(codex);
      const sent = new Set<Message>();
      // replays one recorded change: Ovis's request, Codex's answer and readback, then what Codex told the client
      const apply = async (recorded: Change, change: { model: string } | { effort: string }) => {
        const changed = servedConnection("w1:p1")!.changeSettings(PANE, change);
        const update = await codex.next((message) => message["method"] === "thread/settings/update" && !sent.has(message));
        sent.add(update);
        expect(update["params"]).toEqual(recorded.request);
        current = recorded.read.response;
        codex.send({ id: update["id"], result: recorded.response });
        expect(await changed).toBe("applied");
        expect(codex.received.filter((message) => message["method"] === "thread/read").at(-1)?.["params"]).toEqual(recorded.read.request);
        const readBack = servedStatus("w1:p1")?.settings;
        for (const told of recorded.notifications) codex.send(told);
        await read(codex);
        expect(servedStatus("w1:p1")?.settings).toEqual(readBack);
        return readBack;
      };
      expect(await apply(SETTINGS.beforeFirstTurn.effort, { effort: "high" })).toMatchObject({ model: "stub-model", effort: "high" });
      // the first turn: Codex loads an ephemeral thread aside, and Ovis's resume of the thread now takes
      const { thread, ...resumed } = SETTINGS.resume.response;
      codex.resumeWith(PANE, thread as Message, resumed);
      loaded.push(ASIDE);
      codex.send(SETTINGS.started[1]!);
      codex.send({ method: "thread/status/changed", params: { threadId: PANE, status: { type: "active", activeFlags: [] } } });
      const resume = await codex.next((message) => message["method"] === "thread/resume" && (message["params"] as Message)["threadId"] === PANE);
      expect(resume["params"]).toEqual(SETTINGS.resume.request);
      codex.send({ method: "thread/status/changed", params: { threadId: PANE, status: { type: "idle" } } });
      await read(codex);
      const listed = servedConnection("w1:p1")!.modelState();
      codex.send({ id: (await request(codex, "model/list"))["id"], result: SETTINGS.models });
      const state = await listed;
      expect(state?.models.map(({ id }) => id)).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol",
        "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"]);
      expect(state?.current).toEqual({ model: "stub-model", effort: "high" });
      // unlike the 0.171.0 case above, the effort set before stays with the new model
      expect(await apply(SETTINGS.model, { model: "gpt-6.3-astra" })).toMatchObject({ model: "gpt-6.3-astra", effort: "high" });
      expect(await apply(SETTINGS.effort, { effort: "medium" })).toMatchObject({ model: "gpt-6.3-astra", effort: "medium" });
      expect(await servedConnection("w1:p1")!.modelState()).toMatchObject({
        efforts: [{ id: "low", label: "low", default: true }, ...["medium", "high", "xhigh", "max", "ultra", "persistent"].map((id) => ({ id, label: id }))],
        current: { model: "gpt-6.3-astra", effort: "medium" },
      });
    });
  });

  it("sends no change while another thread is loaded, and calls one Codex refused refused", async () => {
    const other = launched("0.171.0", ["t1", "t9"]);
    await running(other.codex);
    expect(await servedConnection("w1:p1")!.changeSettings("t1", { effort: "high" })).toBe("unsent");
    expect(await servedConnection("w1:p1")!.changeSettings("t2", { effort: "high" })).toBe("unsent");
    expect(other.codex.received.filter((message) => message["method"] === "thread/settings/update")).toEqual([]);
    other.servers.stop();
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    const refused = servedConnection("w1:p1")!.changeSettings("t1", { effort: "bogus" });
    codex.send({ id: (await request(codex, "thread/settings/update"))["id"], error: { code: -32600, message: "unknown variant" } });
    expect(await refused).toBe("refused");
  });

  it("asks its gate once, right before the update goes: never for a change it does not send, once for one Codex refuses or never answers", async () => {
    const other = launched("0.171.0", ["t1", "t9"]);
    await running(other.codex);
    let asked = 0;
    expect(await servedConnection("w1:p1")!.changeSettings("t1", { effort: "high" }, () => { asked++; return true; })).toBe("unsent");
    expect(asked).toBe(0);
    other.servers.stop();
    for (const reply of ["refused", "lost"] as const) {
      const { codex, servers } = launched("0.171.0", ["t1"]);
      await running(codex);
      let gate = 0;
      const changing = servedConnection("w1:p1")!.changeSettings("t1", { effort: "high" }, () => { gate++; return true; });
      const update = await request(codex, "thread/settings/update");
      // asked before the request went, and once, while its answer is still out
      expect([gate, Bun.peek.status(changing)]).toEqual([1, "pending"]);
      if (reply === "refused") codex.send({ id: update["id"], error: { code: -32600, message: "unknown variant" } });
      else codex.drop();
      expect(await changing).toBe(reply === "refused" ? "refused" : "unknown");
      expect(gate).toBe(1);
      servers.stop();
    }
  });

  it("records a model change from the chat in the pane's input ledger when its update goes, before Codex answers", async () => {
    const { codex } = launched("0.171.0", ["t1"]);
    await running(codex);
    idle(codex);
    await read(codex);
    using _pane = spyOn(herdr, "paneGet").mockResolvedValue({ pane_id: "w1:p1", terminal_id: "term-1", agent: "codex", agent_status: "idle" } as HerdrPane);
    const control = (await paneControl("w1:p1", (_paneId, task) => task()))!;
    const before = inputLedger.mark("w1:p1");
    const changing = control.change({ effort: "high" });
    const update = await request(codex, "thread/settings/update");
    expect(inputLedger.mark("w1:p1")).toBe(before + 1);
    codex.send({ id: update["id"], result: {} });
    await changing;
    expect(inputLedger.mark("w1:p1")).toBe(before + 1);
  });

  it("leaves a server of a version not measured to the TUI and the screen", async () => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => { warned.mockRestore(); });
    const version = `0.179.${randomInt(1_000, 1_000_000)}`;
    const { hub, codex } = launched(version);
    await codex.connected;
    await codex.closed;
    expect(codex.received.map((message) => message["method"])).toEqual(["initialize"]);
    expect(warned.mock.calls.some(([line]) => String(line).includes(`Codex ${version} is outside`))).toBeTrue();
    expect(hub.held("w1:p1")).toEqual([]);
    expect(servedTurnEnd("w1:p1")).toBeNull();
  });
});
