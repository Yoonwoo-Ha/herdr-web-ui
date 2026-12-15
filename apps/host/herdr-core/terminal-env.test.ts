import { afterAll, expect, it } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { codexShellHook } from "./codex-shell-hook.ts";
import { coreEnvironment, lacksLoginEnv, coreStartEnv, envAfterCommand, forCore, loginTerminalEnv, shellHooksFor, terminalEnvFor, userTerminalEnv, withShellHook, withTerminalCommand, writeShellHooks } from "./terminal-env.ts";
import { encodeFrame, FRAME_DATA, HcConnection, type HcTransport, makeFrameReader } from "../../../packages/hc/connection.ts";

it("puts the desktop app's ovis command first on its terminals' PATH, once, and names it in full in OVIS_CLI", () => {
  const list = (...folders: string[]) => folders.join(delimiter);
  const folder = join("/", "Application Support", "Ovis", "cli");
  const OVIS_CLI = join(folder, process.platform === "win32" ? "ovis.cmd" : "ovis");
  const base = { PATH: list("/usr/bin", "/bin"), OVIS_TERMINAL_COMMAND_DIR: folder };
  expect(withTerminalCommand({ PATH: list("/home/me/bin", "/usr/bin") }, base)).toEqual({ PATH: list(folder, "/home/me/bin", "/usr/bin"), OVIS_CLI });
  expect(withTerminalCommand({}, base)).toEqual({ PATH: list(folder, "/usr/bin", "/bin"), OVIS_CLI });
  expect(withTerminalCommand({ PATH: list("/usr/bin", folder) }, base)).toEqual({ PATH: list(folder, "/usr/bin"), OVIS_CLI });
  if (delimiter === ":") expect(coreStartEnv({ PATH: "/home/me/bin:/usr/bin", OVIS_TERMINAL_COMMAND_DIR: folder }, { PATH: "/usr/bin" })["PATH"]).toBe(`${folder}:/usr/bin:/home/me/bin`);
  // an empty entry (the current folder) stays where it was
  if (delimiter === ":") expect(withTerminalCommand({ PATH: ":/usr/bin" }, base)["PATH"]).toBe(`${folder}::/usr/bin`);
  expect(withTerminalCommand({ TERM: "x" }, { PATH: "/bin" })).toEqual({ TERM: "x" });
  expect(withTerminalCommand({ TERM: "x" }, { PATH: "/bin", OVIS_TERMINAL_COMMAND_DIR: "relative/cli" })).toEqual({ TERM: "x" });
});

it.skipIf(process.platform === "win32")("names install.sh's ovis in OVIS_CLI, and puts its folder last where the PATH lacks it, but no other ovis there", () => {
  const home = mkdtempSync(join(dir, "installed-"));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const base = { HOME: home, PATH: "/usr/bin:/bin" };
  writeFileSync(join(bin, "ovis"), "#!/bin/sh\n# someone's own ovis\n");
  expect(withTerminalCommand({ PATH: "/usr/bin" }, base)).toEqual({ PATH: "/usr/bin" });
  writeFileSync(join(bin, "ovis"), "#!/bin/sh\n# ovis launcher, written by install.sh\n");
  expect(withTerminalCommand({ PATH: "/usr/bin" }, base)).toEqual({ PATH: `/usr/bin:${bin}`, OVIS_CLI: join(bin, "ovis") });
  expect(withTerminalCommand({ PATH: `/opt/x:${bin}:/usr/bin` }, base)).toEqual({ PATH: `/opt/x:${bin}:/usr/bin`, OVIS_CLI: join(bin, "ovis") });
  // the desktop app's own wins: its terminals belong to its server
  expect(withTerminalCommand({ PATH: "/usr/bin" }, { ...base, OVIS_TERMINAL_COMMAND_DIR: "/app/cli" })).toEqual({ PATH: "/app/cli:/usr/bin", OVIS_CLI: "/app/cli/ovis" });
  // deleting the launcher invalidates the cache
  rmSync(join(bin, "ovis"));
  expect(withTerminalCommand({ PATH: "/usr/bin" }, base)).toEqual({ PATH: "/usr/bin" });
});

it.skipIf(process.platform === "win32")("takes no FIFO in ovis's place for install.sh's launcher, and reads none", async () => {
  const home = mkdtempSync(join(dir, "fifo-"));
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  expect(await Bun.spawn(["mkfifo", join(home, ".local", "bin", "ovis")]).exited).toBe(0);
  expect(withTerminalCommand({ PATH: "/usr/bin" }, { HOME: home })).toEqual({ PATH: "/usr/bin" });
});

it.skipIf(process.platform === "win32")("gives a terminal whose login set no PATH the core's, with the command, not the server's", async () => {
  const running = { call: async () => ({}) } as never;
  const env = terminalEnvFor(running, {}, { PATH: "/usr/bin", OVIS_TERMINAL_COMMAND_DIR: "/app/cli" }, async () => ({ PATH: "/opt/core-only/bin:/usr/bin" }));
  expect(await env()).toEqual({ PATH: "/app/cli:/opt/core-only/bin:/usr/bin", OVIS_CLI: "/app/cli/ovis" });
});

const dir = mkdtempSync(join(tmpdir(), "ovis-terminal-env-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const win = process.platform === "win32";

it.skipIf(win)("starts zsh in the hook's ZDOTDIR with the person's own passed on, and gives bash the hook before their PROMPT_COMMAND", () => {
  const env = { PATH: "/app/cli:/usr/bin", OVIS_CLI: "/app/cli/ovis" };
  expect(withShellHook({ ...env, SHELL: "/bin/zsh" }, {}, "/s/zsh")).toEqual({ ...env, SHELL: "/bin/zsh", ZDOTDIR: "/s/zsh" });
  expect(withShellHook(env, { SHELL: "/bin/zsh", ZDOTDIR: "/home/me/.config/zsh" }, "/s/zsh")).toEqual({ ...env, ZDOTDIR: "/s/zsh", OVIS_ZDOTDIR: "/home/me/.config/zsh" });
  const bash = withShellHook({ ...env, SHELL: "/bin/bash", PROMPT_COMMAND: "history -a" }, {}, "/s/zsh");
  expect(bash["PROMPT_COMMAND"]).toEndWith("; history -a");
  expect(withShellHook({ ...env, SHELL: "/usr/bin/fish" }, {}, "/s/zsh")).toEqual({ ...env, SHELL: "/usr/bin/fish" });
  // no command named, no hook
  expect(withShellHook({ PATH: "/usr/bin", SHELL: "/bin/zsh" }, {}, "/s/zsh")).toEqual({ PATH: "/usr/bin", SHELL: "/bin/zsh" });
});

it.skipIf(win)("writes the shell hooks only as the first terminal opens, never at the server's start", async () => {
  const hooks = join(mkdtempSync(join(dir, "state-")), "shell");
  const env = terminalEnvFor({ call: async () => ({}) } as never, {}, { PATH: "/usr/bin", SHELL: "/bin/zsh", OVIS_TERMINAL_COMMAND_DIR: "/app/cli" }, async () => null, shellHooksFor(hooks, {}));
  expect(existsSync(hooks)).toBe(false);
  expect(await env()).toMatchObject({ ZDOTDIR: hooks, OVIS_CLI: "/app/cli/ovis" });
  expect(existsSync(join(hooks, ".zshenv"))).toBe(true);
  expect(existsSync(join(hooks, "codex-host"))).toBe(false);
});

it.skipIf(win)("keeps the original shell identity when a rolled-back server rewrites codex.sh", async () => {
  const starter = { OVIS_CODEX_SHELL: "1", SHELL: "/bin/bash" };
  const hooks = join(mkdtempSync(join(dir, "state-")), "shell");
  const started = shellHooksFor(hooks, starter);
  expect(existsSync(hooks)).toBe(false);
  await terminalEnvFor({} as never, {}, starter, async () => null, started)();
  const file = join(hooks, "codex.sh");
  const rollback = codexShellHook(crypto.randomUUID());
  writeFileSync(file, rollback);
  expect(shellHooksFor(hooks, {}).codexHost).toBeUndefined();
  const recovered = shellHooksFor(hooks, starter);
  expect(recovered.codexHost).toBe(started.codexHost);
  expect(readFileSync(file, "utf8")).toBe(rollback);
  await terminalEnvFor({} as never, {}, starter, async () => null, recovered)();
  expect(readFileSync(file, "utf8")).toBe(codexShellHook(started.codexHost!));
});

it.skipIf(win)("pins the previous shell identity before a new terminal refreshes the helper path", async () => {
  const starter = { OVIS_CODEX_SHELL: "1", SHELL: "/bin/bash" };
  const hooks = mkdtempSync(join(dir, "shell-"));
  const host = crypto.randomUUID();
  const file = join(hooks, "codex.sh");
  const current = codexShellHook(host);
  writeFileSync(file, current.replace(process.execPath, "/old/ovis-server"), { mode: 0o600 });
  expect(shellHooksFor(hooks, {}).codexHost).toBeUndefined();
  const started = shellHooksFor(hooks, starter);
  expect(started.codexHost).toBe(host);
  expect(existsSync(join(hooks, "codex-host"))).toBe(false);
  writeFileSync(file, current.replace(host, crypto.randomUUID()));
  await terminalEnvFor({} as never, {}, starter, async () => null, started)();
  expect(readFileSync(file, "utf8")).toBe(current);
  expect(readFileSync(join(hooks, "codex-host"), "utf8")).toBe(host);
});

it.skipIf(win)("refuses an invalid or linked Codex identity even with a valid legacy hook", () => {
  const hooks = mkdtempSync(join(dir, "shell-"));
  const host = crypto.randomUUID();
  const file = join(hooks, "codex-host");
  const linked = join(hooks, "linked");
  writeFileSync(join(hooks, "codex.sh"), codexShellHook(host), { mode: 0o600 });
  const refused = () => expect(shellHooksFor(hooks, { OVIS_CODEX_SHELL: "1" }).codexHost).toBeUndefined();
  for (const text of ["bad-id", `v2 ${host}`]) {
    writeFileSync(file, text, { mode: 0o600 });
    refused();
    writeShellHooks(hooks, host);
    expect(readFileSync(file, "utf8")).toBe(text);
  }
  writeFileSync(file, host);
  chmodSync(file, 0o644);
  refused();
  chmodSync(file, 0o600);
  linkSync(file, linked);
  refused();
  rmSync(file);
  symlinkSync(linked, file);
  refused();
});

it.skipIf(win)("rejects a malformed, shared or linked Codex hook as proof of a previous launch", () => {
  const state = mkdtempSync(join(dir, "state-"));
  const hooks = join(state, "shell");
  const host = crypto.randomUUID();
  mkdirSync(hooks, { mode: 0o700 });
  const file = join(hooks, "codex.sh");
  const script = codexShellHook(host);
  writeFileSync(file, script, { mode: 0o600 });
  const recovered = (dir = hooks) => shellHooksFor(dir, { OVIS_CODEX_SHELL: "1" }).codexHost;
  expect(recovered()).toBe(host);
  for (const text of [script.replace(host, "bad-id"), script + "false\n", script.replace(process.execPath, "x".repeat(20_000))]) {
    writeFileSync(file, text);
    expect(recovered()).not.toBe(host);
  }
  writeFileSync(file, script);
  chmodSync(file, 0o644);
  expect(recovered()).not.toBe(host);
  chmodSync(file, 0o600);
  const alias = join(state, "alias");
  symlinkSync(hooks, alias);
  expect(recovered(alias)).toBeUndefined();
  const linked = join(state, "linked");
  linkSync(file, linked);
  expect(recovered()).not.toBe(host);
  rmSync(file);
  symlinkSync(linked, file);
  expect(recovered()).not.toBe(host);
});

/** what an interactive login shell prints for `typed` in a terminal of its own (a PTY), started in `env` */
async function shellSays(argv: string[], env: Record<string, string>, typed: string): Promise<string> {
  let out = "";
  const decoder = new TextDecoder();
  const home = env["HOME"];
  const child = Bun.spawn(argv, { env, ...(home === undefined ? {} : { cwd: home }), timeout: 10_000, killSignal: "SIGKILL", terminal: { cols: 200, rows: 24, data(_terminal, bytes) { out += decoder.decode(bytes, { stream: true }); } } });
  try {
    child.terminal!.write(`${typed}\nexit\n`);
    await child.exited;
  } finally { child.terminal?.close(); }
  return out.replaceAll("\r", "");
}

it.skipIf(win || !Bun.which("zsh"))("puts the ovis folder back after a .zshrc that sets PATH afresh, and zsh runs the person's files from their own ZDOTDIR", async () => {
  const home = mkdtempSync(join(dir, "zsh-home-"));
  const own = join(home, "own zdotdir");
  mkdirSync(own);
  for (const folder of [home, own]) writeFileSync(join(folder, ".zshrc"), `export PATH=/usr/bin:/bin\nRAN=${folder === own ? "own" : "home"}\n`);
  const cli = join(home, "app cli");
  const hooks = writeShellHooks(join(home, "hooks"));
  const base = { HOME: home, PATH: "/usr/bin:/bin", TERM: "dumb", SHELL: Bun.which("zsh")! };
  const typed = 'print -r -- "P=[$PATH] RAN=[$RAN] Z=[${ZDOTDIR-none}]"';
  for (const [given, ran, zdotdir] of [[{}, "home", "none"], [{ ZDOTDIR: own }, "own", own]] as const) {
    const env = withShellHook(withTerminalCommand({}, { ...base, OVIS_TERMINAL_COMMAND_DIR: cli }), { ...base, ...given }, hooks);
    expect(await shellSays([base.SHELL, "-l", "-i"], { ...base, ...env }, typed)).toContain(`P=[/usr/bin:/bin:${cli}] RAN=[${ran}] Z=[${zdotdir}]`);
  }
});

it.skipIf(win || !Bun.which("bash"))("puts the ovis folder back after a .bashrc that sets PATH afresh, keeping the last status for the person's prompt code", async () => {
  const home = mkdtempSync(join(dir, "bash-home-"));
  writeFileSync(join(home, ".bash_profile"), ". ~/.bashrc\n");
  // the person's prompt code runs after what PROMPT_COMMAND had, as many .bashrc files add theirs
  writeFileSync(join(home, ".bashrc"), 'export PATH=/usr/bin:/bin\nPROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND; }seen=\\$?"\n');
  const cli = join(home, "app cli");
  const base = { HOME: home, PATH: "/usr/bin:/bin", TERM: "dumb", SHELL: Bun.which("bash")! };
  const env = withShellHook(withTerminalCommand({}, { ...base, OVIS_TERMINAL_COMMAND_DIR: cli }), base, join(home, "unused"));
  expect(await shellSays([base.SHELL, "-l", "-i"], { ...base, ...env }, '(exit 7)\necho "P=[$PATH] SEEN=[$seen]"')).toContain(`P=[/usr/bin:/bin:${cli}] SEEN=[7]`);
});
/** A shell that finds Codex only on the PATH its own startup files set. */
async function codexShell(shell: "bash" | "zsh", typed: string, options: { enabled?: boolean; setup?: string; version?: string; noServer?: boolean } = {}) {
  const home = mkdtempSync(join(dir, "codex-"));
  const bin = join(home, "my tools");
  mkdirSync(bin);
  const log = join(home, "runs");
  writeFileSync(log, "");
  writeFileSync(join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" --no-env-file "$HOME/stub.ts" "$@"\n`, { mode: 0o700 });
  writeFileSync(join(home, "stub.ts"), `
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "--version") console.log("codex-cli ${options.version ?? "0.171.0"}");
else if (args[0] === "app-server" && ${!options.noServer}) {
  Bun.listen({ unix: args.at(-1).slice(7), socket: { data() {} } });
} else process.exit(7);
`);
  writeFileSync(join(home, shell === "bash" ? ".bashrc" : ".zshrc"), `export PATH="$HOME/my tools:/usr/bin:/bin"\n${options.setup ?? ""}\n`);
  const base = { HOME: home, SHELL: Bun.which(shell)!, PATH: "/usr/bin:/bin", TERM: "dumb", TMPDIR: tmpdir() };
  const starter = { ...base, OVIS_CODEX_SHELL: options.enabled === false ? "0" : "1" };
  const env = terminalEnvFor({} as never, {}, starter, async () => null, shellHooksFor(join(home, "hooks"), starter));
  const output = await shellSays([base.SHELL, "-i"], { ...base, ...await env() }, typed);
  const runs = readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]);
  return { output, runs };
}

for (const shell of ["bash", "zsh"] as const) {
  const test = it.skipIf(win || !Bun.which(shell));
  test(`an opted-in ${shell} starts bare Codex on a private server and keeps its status`, async () => {
    const { runs, output } = await codexShell(shell, 'codex\necho "result=$?"');
    const socket = runs[1]?.at(-1) ?? "";
    expect(runs).toEqual([["--version"], ["app-server", "--listen", socket], ["--remote", socket]]);
    expect(socket).toMatch(/^unix:\/\/\/.*\/ovis-codex-[a-zA-Z0-9]+\/codex\.sock$/);
    expect(existsSync(join(socket.slice(7), ".."))).toBe(false);
    expect(output).toContain("result=7");
  });

  test(`an opted-in ${shell} leaves subcommands, existing remotes, unrecognized flags and redirected calls alone`, async () => {
    const { runs } = await codexShell(shell, [
      "codex exec 'a b'", "codex resume", "codex fork", "codex --remote unix:///own", "codex --other 'a b'",
      "codex </dev/null", "codex >/dev/null", "command codex", '"$SHELL" -c codex',
    ].join("\n"));
    expect(runs).toEqual([["exec", "a b"], ["resume"], ["fork"], ["--remote", "unix:///own"], ["--other", "a b"], [], [], [], []]);
  }, 15_000);

  test(`a ${shell} user's own Codex alias or function wins and the host must opt in`, async () => {
    for (const setup of ["alias codex='echo from-alias'", "codex() { echo from-function; }"]) {
      const { runs, output } = await codexShell(shell, "codex", { setup });
      expect(output).toContain(setup.startsWith("alias") ? "from-alias" : "from-function");
      expect(runs).toEqual([]);
    }
    expect((await codexShell(shell, "codex", { enabled: false })).runs).toEqual([[]]);
  });
}

it.skipIf(win)("takes the Codex opt-in only from the Ovis host and only for local Bash and zsh hooks", async () => {
  const hooks = join(dir, "host-shell");
  const core = async () => ({ OVIS_CODEX_SHELL: "1", SHELL: "/bin/bash" });
  expect(await terminalEnvFor({} as never, {}, {}, core, shellHooksFor(hooks, {}))()).toEqual({});
  expect(existsSync(hooks)).toBe(false);
  const enabled = { OVIS_CODEX_SHELL: "1" };
  expect(await terminalEnvFor({} as never, {}, enabled, core)()).toEqual({});
  expect(await terminalEnvFor({} as never, { SHELL: "/bin/fish" }, enabled, core, shellHooksFor(hooks, enabled))()).toEqual({ SHELL: "/bin/fish" });
});

it.skipIf(win || !Bun.which("bash"))("runs the original command once for unmeasured Codex or when the private server fails", async () => {
  const typed = "codex -m 'a b' -c 'x=1'";
  const plain = ["-m", "a b", "-c", "x=1"];
  expect((await codexShell("bash", typed, { version: "0.100.0" })).runs).toEqual([["--version"], plain]);
  const { runs } = await codexShell("bash", typed, { noServer: true });
  expect(runs).toEqual([["--version"], ["app-server", "-c", "x=1", "--listen", expect.stringMatching(/^unix:\/\//)], plain]);
});

/** hello of a core older than hc 0.1.20, which takes no environment on a restart */
const noRestart = async () => ({ features: [] });

function homeWith(profile: string): string {
  const home = mkdtempSync(join(dir, "home-"));
  writeFileSync(join(home, ".profile"), profile);
  return home;
}

const fromAgent = (home: string) => ({
  HOME: home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh", LANG: "C.UTF-8", SSH_AUTH_SOCK: join(dir, "agent.sock"),
  TERM: "dumb", COLORTERM: "", NO_COLOR: "1", AGENT_SESSION_VAR: "agent",
  PORT: "7317", OVIS_TOKEN: "secret", HERDR_PANE_ID: "w1:p1", HC_TERMINAL_ID: "t9",
});

it.skipIf(win)("gives a terminal the login shell's environment in colour, without the agent's or Ovis's own variables", async () => {
  // regression: a core an agent's shell started gave every pane its NO_COLOR, and none of the tokens the profile exports
  const env = await loginTerminalEnv({ env: fromAgent(homeWith("export GH_TOKEN=from-profile\n")), shell: "/bin/sh" });
  expect(env).toMatchObject({ GH_TOKEN: "from-profile", TERM: "xterm-256color", COLORTERM: "truecolor" });
  for (const name of ["NO_COLOR", "SSH_AUTH_SOCK", "AGENT_SESSION_VAR", "PORT", "OVIS_TOKEN", "HERDR_PANE_ID", "HC_TERMINAL_ID", "PWD", "OLDPWD", "SHLVL", "_"]) expect(env).not.toHaveProperty(name);
});

it.skipIf(win)("never hands a terminal BUN_BE_BUN, which the compiled server sets to run its own probe as Bun", async () => {
  const env = await loginTerminalEnv({ env: fromAgent(homeWith("export BUN_BE_BUN=1 GH_TOKEN=from-profile\n")), shell: "/bin/sh" });
  expect(env).not.toHaveProperty("BUN_BE_BUN");
  expect(env["GH_TOKEN"]).toBe("from-profile");
});

it.skipIf(win)("keeps NO_COLOR when the user's own login sets it", async () => {
  const env = await loginTerminalEnv({ env: fromAgent(homeWith("export NO_COLOR=yes\n")), shell: "/bin/sh" });
  expect(env["NO_COLOR"]).toBe("yes");
});

it.skipIf(win)("still asks for colour when the login shell gives nothing", async () => {
  expect(await loginTerminalEnv({ env: fromAgent(homeWith("exit 3\n")), shell: "/bin/sh" })).toEqual({ TERM: "xterm-256color", COLORTERM: "truecolor" });
});

it("turns NO_COLOR off only on a core that has one, and keeps the core's PATH folders after the login's", () => {
  const terminal = { PATH: "/login/bin:/usr/bin", GH_TOKEN: "t" };
  expect(forCore(terminal, { PATH: "/usr/bin:/core/tools" })).toEqual({ PATH: "/login/bin:/usr/bin:/core/tools", GH_TOKEN: "t" });
  expect(forCore(terminal, { NO_COLOR: "1" })).toEqual({ ...terminal, NO_COLOR: "" });
  expect(forCore({ NO_COLOR: "yes" }, { NO_COLOR: "1" })).toEqual({ NO_COLOR: "yes" });
  expect(forCore({ GH_TOKEN: "t" }, { PATH: "/core/tools" })).toEqual({ GH_TOKEN: "t" });
});

it.skipIf(process.platform !== "linux")("fits the terminals to the running core's own environment, else to the one that starts it", async () => {
  const core = Bun.spawn(["/bin/sh", "-c", "echo started; read _"], { env: { PATH: "/usr/bin:/core/tools", NO_COLOR: "1" }, stdin: "pipe", stdout: "pipe" });
  try {
    // a pid is known before its program runs, and until then /proc shows the test's own environment; a real core
    // has answered by the time it is read, so this one is read once it has said something too
    await core.stdout.getReader().read();
    const running = { hello: noRestart, call: async () => ({ pid: core.pid, holder: null, holders: [] }) } as never;
    expect(await coreEnvironment(running)).toMatchObject({ PATH: "/usr/bin:/core/tools", NO_COLOR: "1" });
    expect(await terminalEnvFor(running, { PATH: "/login" }, { PATH: "/starter" })()).toEqual({ PATH: "/login:/usr/bin:/core/tools", NO_COLOR: "" });
  } finally { core.kill(); await core.exited; }
  const unreadable = { hello: noRestart, call: async () => { throw new Error("no core"); } } as never;
  expect(await terminalEnvFor(unreadable, { PATH: "/login" }, { PATH: "/starter", NO_COLOR: "1" })()).toEqual({ PATH: "/login:/starter", NO_COLOR: "" });
});

it("reads the environment the core's holder has, which starts its shells", async () => {
  // regression: on macOS the core itself is a launchd job with launchd's environment; its holder has the starter's
  const read: number[] = [];
  const hc = { hello: noRestart, call: async () => ({ pid: 10, holder: { pid: 11 }, holders: [{ pid: 11 }] }) } as never;
  await coreEnvironment(hc, async (pid) => { read.push(pid); return {}; });
  expect(read).toEqual([11]);
  // no terminal yet, so no holder: Linux's core has the starter's environment, macOS's has launchd's and is not read
  const fresh = { hello: noRestart, call: async () => ({ pid: 10, holder: null, holders: [] }) } as never;
  await coreEnvironment(fresh, async (pid) => { read.push(pid); return {}; }, "linux");
  expect(await coreEnvironment(fresh, async (pid) => { read.push(pid); return {}; }, "darwin")).toBeNull();
  expect(read).toEqual([11, 10]);
  const draining = { hello: noRestart, call: async () => ({ pid: 10, holder: null, holders: [{ pid: 12, current: false }] }) } as never;
  await coreEnvironment(draining, async (pid) => { read.push(pid); return {}; }, "linux");
  expect(await coreEnvironment(draining, async (pid) => { read.push(pid); return {}; }, "darwin")).toBeNull();
  expect(read).toEqual([11, 10, 10]);
});

it("asks a macOS core with no holder yet for the environment it runs programs in", async () => {
  const calls: string[] = [];
  const printed = (stdout: string, more: Record<string, unknown> = {}) => ({
    hello: noRestart,
    call: async (method: string, params: { argv?: string[] }) => {
      calls.push(method === "machine.exec" ? `${method} ${params.argv?.join(" ")}` : method);
      return method === "server.status" ? { pid: 10, holder: null, holders: [] } : { code: 0, timed_out: false, truncated: false, stdout: Buffer.from(stdout).toString("base64"), ...more };
    },
  }) as never;
  const core = printed("PATH=/usr/bin:/core/tools\0NO_COLOR=1\0MULTI=a\nb=c\0");
  expect(await coreEnvironment(core, async () => { throw new Error("no pid is read"); }, "darwin")).toEqual({ PATH: "/usr/bin:/core/tools", NO_COLOR: "1", MULTI: "a\nb=c" });
  expect(calls).toEqual(["server.status", "machine.exec /usr/bin/env -0"]);
  expect(await terminalEnvFor(core, { PATH: "/login" }, { PATH: "/starter" }, (hc) => coreEnvironment(hc, async () => null, "darwin"))()).toEqual({ PATH: "/login:/usr/bin:/core/tools", NO_COLOR: "" });
  for (const failed of [{ code: 1 }, { timed_out: true }, { truncated: true }]) expect(await coreEnvironment(printed("NO_COLOR=1\0", failed), async () => null, "darwin")).toBeNull();
});

it("fits each terminal to the core as it is then, so a core restarted with another environment is read again", async () => {
  const answers: (Record<string, string> | null)[] = [null, { NO_COLOR: "1" }, {}];
  const env = terminalEnvFor({ call: async () => ({}) } as never, { PATH: "/login" }, {}, async () => answers.shift() ?? null);
  expect(await env()).toEqual({ PATH: "/login" });
  expect(await env()).toEqual({ PATH: "/login", NO_COLOR: "" });
  expect(await env()).toEqual({ PATH: "/login" });
});

it("reads the variables macOS's ps -wwE prints after the command line", () => {
  const command = "/Users/u/Library/Application Support/Ovis/bin/herdr-core hold --socket /tmp/x.sock\n";
  const withEnv = `${command.trimEnd()} HOME=/Users/u NO_COLOR=1 PATH=/usr/bin:/Users/u/My Tools/bin TMPDIR=/var/folders/T/\n`;
  expect(envAfterCommand(command, withEnv)).toEqual({ HOME: "/Users/u", NO_COLOR: "1", PATH: "/usr/bin:/Users/u/My Tools/bin", TMPDIR: "/var/folders/T/" });
  expect(envAfterCommand(command, command)).toEqual({});
  expect(envAfterCommand(command, "/bin/zsh HOME=/x\n")).toBeNull();
  // a value holding " PATH=" reads as a second PATH: which one is the core's cannot be told
  expect(envAfterCommand(command, `${command} PATH=/core/bin OPTIONS=debug PATH=/other\n`)).toBeNull();
});

it.skipIf(win)("runs no bunfig.toml preload of the home folder it reads in", async () => {
  // regression: started in the home folder, the probe's bun ran a ~/bunfig.toml preload, which could change what it printed
  const home = homeWith("");
  writeFileSync(join(home, "preload.ts"), "process.env.FROM_BUNFIG = \"ran\";\n");
  writeFileSync(join(home, "bunfig.toml"), `preload = ["${join(home, "preload.ts")}"]\n`);
  expect(await loginTerminalEnv({ env: fromAgent(home), shell: "/bin/sh" })).not.toHaveProperty("FROM_BUNFIG");
});

it.skipIf(win)("reads a zsh user's settings where ZDOTDIR says", async () => {
  // regression: ZDOTDIR was not passed to the login shell, so $ZDOTDIR/.zprofile was never read
  const zdot = mkdtempSync(join(dir, "zdot-"));
  writeFileSync(join(zdot, ".zprofile"), "export GH_TOKEN=from-zprofile\n");
  const env = await loginTerminalEnv({ env: { ...fromAgent(homeWith("")), ZDOTDIR: zdot }, shell: standInShell('. "$ZDOTDIR/.zprofile"') });
  expect(env["GH_TOKEN"]).toBe("from-zprofile");
  expect(env).not.toHaveProperty("ZDOTDIR");
});

it.skipIf(win)("reads an exported bash function and a value holding newlines as what they are", async () => {
  // regression: read line by line, the function's body went into PATH and a value's `API_TOKEN=…` line became a variable
  // the profile changes PATH itself, so it is sent whatever the host's /etc/profile does
  const home = homeWith("greet() { echo hi; }\nexport -f greet\nexport MULTI='first\nAPI_TOKEN=inside-a-value'\nexport PATH=\"/fn-test:$PATH\"\n");
  const env = await loginTerminalEnv({ env: { ...fromAgent(home), SHELL: "/bin/bash" }, shell: "/bin/bash" });
  expect(env["MULTI"]).toBe("first\nAPI_TOKEN=inside-a-value");
  expect(env["PATH"]).toStartWith("/fn-test:");
  expect(env["PATH"]).not.toContain("\n");
  expect(env).not.toHaveProperty("API_TOKEN");
  expect(Object.keys(env).filter((name) => name.includes("greet"))).toEqual([]);
});

it.skipIf(win)("keeps the probe's own agent, tty and session out of the panes", async () => {
  // regression: `eval $(ssh-agent)` in the profile gave every pane the probe's keyless agent, GPG_TTY read "not a tty"
  const home = homeWith(`export SSH_AUTH_SOCK=${join(dir, "probe.sock")} SSH_AGENT_PID=123 GPG_TTY='not a tty' DISPLAY=:9 GH_TOKEN=from-profile\n`);
  const env = await loginTerminalEnv({ env: fromAgent(home), shell: "/bin/sh" });
  expect(env["GH_TOKEN"]).toBe("from-profile");
  for (const name of ["SSH_AUTH_SOCK", "SSH_AGENT_PID", "GPG_TTY", "DISPLAY"]) expect(env).not.toHaveProperty(name);
});

function standInShell(setup: string): string {
  const shell = join(mkdtempSync(join(dir, "shell-")), "sh");
  writeFileSync(shell, `#!/bin/sh\n${setup}\nexec /bin/sh -c "$3"\n`);
  chmodSync(shell, 0o755);
  return shell;
}

it.skipIf(win)("gives no value the login shell left as this server had it, so a pane keeps the core's own", async () => {
  const env = fromAgent(homeWith(""));
  const unchanged = await loginTerminalEnv({ env, shell: standInShell("") });
  for (const name of ["PATH", "LANG", "HOME", "SHELL"]) expect(unchanged).not.toHaveProperty(name);
  const changed = await loginTerminalEnv({ env, shell: standInShell("export PATH=/user/tools:$PATH LANG=ko_KR.UTF-8") });
  expect(changed).toMatchObject({ PATH: "/user/tools:/usr/bin:/bin", LANG: "ko_KR.UTF-8" });
});

it.skipIf(win)("reads no .env of the folder this server runs in", async () => {
  // regression: the probe's `bun -e` loaded the server folder's .env into what every pane got
  const folder = mkdtempSync(join(dir, "checkout-"));
  writeFileSync(join(folder, ".env"), "FROM_DOT_ENV=leaked\n");
  const before = process.cwd();
  process.chdir(folder);
  try {
    expect(await loginTerminalEnv({ env: fromAgent(homeWith("")), shell: standInShell("") })).not.toHaveProperty("FROM_DOT_ENV");
  } finally { process.chdir(before); }
});

it.skipIf(win)("reads the login shell again after it gave nothing, and keeps what it gave once it did", async () => {
  const home = homeWith(`[ -e "$HOME/ready" ] || exit 3\nexport GH_TOKEN="$(cat "$HOME/ready")"\n`);
  const env = { ...fromAgent(home), SHELL: "/bin/sh" };
  expect(await userTerminalEnv(env)).not.toHaveProperty("GH_TOKEN");
  writeFileSync(join(home, "ready"), "first");
  expect((await userTerminalEnv(env))["GH_TOKEN"]).toBe("first");
  writeFileSync(join(home, "ready"), "second");
  expect((await userTerminalEnv(env))["GH_TOKEN"]).toBe("first");
});

it("starts a core in the terminal environment, found where the server's own variables say", () => {
  const server = { HOME: "/home/u", HC_SESSION: "s", HC_SOCKET: "/r/hc.sock", XDG_RUNTIME_DIR: "/r", XDG_STATE_HOME: "/st", NO_COLOR: "1", PATH: "/a" };
  // the profile's XDG_CONFIG_HOME, which the server has none of, would point hc at another core's settings (hc then defaults it from HOME)
  const terminal = { HOME: "/elsewhere", XDG_RUNTIME_DIR: "/x", XDG_STATE_HOME: "/y", XDG_CONFIG_HOME: "/z", HC_SESSION: "other", NO_COLOR: "", PATH: "/b", GH_TOKEN: "from-profile" };
  expect(coreStartEnv(server, terminal)).toEqual({ ...server, NO_COLOR: "", PATH: "/b:/a", GH_TOKEN: "from-profile" });
});

it("finds a running core short of the login environment only where it hands its terminals a NO_COLOR the login does not set", () => {
  const login = { PATH: "/home/u/.local/bin:/usr/bin", EDITOR: "vim" };
  // an agent's `hc server start`: its NO_COLOR
  expect(lacksLoginEnv({ PATH: "/usr/bin", NO_COLOR: "1", HOME: "/home/u" }, login)).toBe(true);
  // a PATH alone counts for nothing: the login's can differ at every read (fnm), and forCore covers Ovis's panes
  expect(lacksLoginEnv({ PATH: "/usr/bin", HOME: "/home/u" }, login)).toBe(false);
  // the login's own NO_COLOR is the person's choice
  expect(lacksLoginEnv({ PATH: "/usr/bin", NO_COLOR: "1" }, { ...login, NO_COLOR: "1" })).toBe(false);
});

it("asks a core that takes an environment on a restart, never its holder, which a restart keeps", async () => {
  const calls: string[] = [];
  const restartable = {
    hello: async () => ({ features: ["restart_environment"] }),
    call: async (method: string) => { calls.push(method); return method === "machine.exec" ? { code: 0, timed_out: false, truncated: false, stdout: Buffer.from("PATH=/usr/bin\0").toString("base64") } : { pid: 10, holder: { pid: 11 }, holders: [{ pid: 11 }] }; },
  } as never;
  expect(await coreEnvironment(restartable, async () => { throw new Error("no pid is read"); }, "linux")).toEqual({ PATH: "/usr/bin" });
  expect(calls).toEqual(["machine.exec"]);
});

it("caches a core's environment for the connection line, deduplicates concurrent reads, retries failures, and reads again after a reconnect or restart", async () => {
  let hello = { version: "0.1.23", core: { id: "c1", name: "pc" }, methods: [], features: ["restart_environment"] };
  let execs = 0;
  let answer: { code: number; stdout: string } | "throw" = "throw";
  let gate: PromiseWithResolvers<void> | null = null;
  const hc = {
    hello: async () => hello,
    call: async (method: string) => {
      if (method !== "machine.exec") throw new Error(`unexpected ${method}`);
      execs++;
      if (gate) await gate.promise;
      if (answer === "throw") throw new Error("transient");
      return { code: answer.code, timed_out: false, truncated: false, stdout: Buffer.from(answer.stdout).toString("base64") };
    },
  } as never;
  // A failed read is never cached: both throws and non-zero exits retry on the next call.
  expect(await coreEnvironment(hc, processEnvStub, "linux")).toBeNull();
  answer = { code: 1, stdout: "NO_COLOR=1\0" };
  expect(await coreEnvironment(hc, processEnvStub, "linux")).toBeNull();
  expect(execs).toBe(2);
  // Concurrent callers on the same connection line share one machine.exec, and later calls hit the cache.
  gate = Promise.withResolvers<void>();
  answer = { code: 0, stdout: "PATH=/usr/bin\0NO_COLOR=1\0" };
  const first = coreEnvironment(hc, processEnvStub, "linux");
  const second = coreEnvironment(hc, processEnvStub, "linux");
  gate.resolve();
  gate = null;
  expect(await Promise.all([first, second])).toEqual([{ PATH: "/usr/bin", NO_COLOR: "1" }, { PATH: "/usr/bin", NO_COLOR: "1" }]);
  expect(await coreEnvironment(hc, processEnvStub, "linux")).toEqual({ PATH: "/usr/bin", NO_COLOR: "1" });
  expect(execs).toBe(3);
  // A new connection line (reconnect or server.restart) produces a new hello object and invalidates the cache.
  hello = { version: "0.1.23", core: { id: "c1", name: "pc" }, methods: [], features: ["restart_environment"] };
  answer = { code: 0, stdout: "PATH=/usr/bin:/fresh\0" };
  expect(await coreEnvironment(hc, processEnvStub, "linux")).toEqual({ PATH: "/usr/bin:/fresh" });
  expect(await coreEnvironment(hc, processEnvStub, "linux")).toEqual({ PATH: "/usr/bin:/fresh" });
  expect(execs).toBe(4);
});

it("drops the cached core environment when an HcConnection line closes and reconnects", async () => {
  let generation = 0;
  let execs = 0;
  let dropLine: (() => void) | null = null;
  let lineEnded = Promise.withResolvers<void>();
  const hc = new HcConnection((): HcTransport => {
    const gen = ++generation;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let plain = true;
    const exited = Promise.withResolvers<void>();
    const onFrame = makeFrameReader((frame) => {
      if (frame.channel !== 0 || frame.kind !== FRAME_DATA) return;
      const msg = JSON.parse(new TextDecoder().decode(frame.payload)) as { id: number; method: string };
      if (msg.method !== "machine.exec") throw new Error(`unexpected ${msg.method}`);
      execs++;
      const stdout = Buffer.from(`PATH=/usr/bin:/gen-${gen}\0`).toString("base64");
      controller.enqueue(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { code: 0, timed_out: false, truncated: false, stdout } })));
    }, () => {});
    const close = () => { try { controller.close(); } catch {} exited.resolve(); };
    dropLine = close;
    return {
      readable: new ReadableStream({ start(c) { controller = c; } }),
      exited: exited.promise,
      kill: close,
      write(bytes) {
        if (!plain) { onFrame(bytes); return; }
        plain = false;
        controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ id: 0, jsonrpc: "2.0", result: { generation: 1, framed: true, version: "0.1.23", core: { id: "c1", name: "pc" }, methods: ["machine.exec"], features: ["restart_environment"] } })}\n`));
      },
    };
  }, { onEnd: () => lineEnded.resolve() });
  try {
    const env = terminalEnvFor(hc, { PATH: "/login" }, { PATH: "/starter" }, (conn) => coreEnvironment(conn, processEnvStub, "linux"));
    expect(await env()).toEqual({ PATH: "/login:/usr/bin:/gen-1" });
    expect(await env()).toEqual({ PATH: "/login:/usr/bin:/gen-1" });
    expect(execs).toBe(1);
    // Simulate hc server.restart dropping the hc connect line; next call reconnects and re-reads.
    lineEnded = Promise.withResolvers<void>();
    dropLine!();
    await lineEnded.promise;
    expect(await env()).toEqual({ PATH: "/login:/usr/bin:/gen-2" });
    expect(await env()).toEqual({ PATH: "/login:/usr/bin:/gen-2" });
    expect(execs).toBe(2);
  } finally {
    hc.close();
  }
});

const processEnvStub = async (): Promise<Record<string, string> | null> => { throw new Error("no pid is read"); };
