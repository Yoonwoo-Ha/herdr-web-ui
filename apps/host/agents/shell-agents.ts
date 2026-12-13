/**
 * Agents herdr's agent.start cannot launch (`herdr agent start --kind` lists its
 * kinds; omo, gjc, DeepSeek Harness's dsh-tui and Command Code are not among them). The pane's shell runs the command
 * instead, and the pane's process tree, not the prompt, says when it is up.
 *
 * A Windows pane differs in three ways, each live-verified on a Windows PC (herdr 0.9.3):
 * - its shell is PowerShell or cmd: a quoted path alone is a string there, not a call;
 * - a newline in sent text is a line break in PowerShell's editor (it waits at `>>`): the
 *   command is run by the Enter key;
 * - process_info names only the shell, so the shell's children say whether the agent runs.
 */
import { isAbsolute } from "node:path";
import { HerdrError, paneProcessInfo } from "../herdr/client.ts";
import { ovisWriter, admitted, inputController } from "../terminal/input-ledger.ts";
import { SHELL_AGENT_KINDS } from "../../../packages/hc/agent-identity.ts";
import { agentDriver } from "./agent-driver.ts";
import { plainPosixShell, quote, shellCommandLine } from "../platform/shell-quote.ts";
import { descendantArgv, windowsProcessTable } from "../platform/windows-processes.ts";
import { isExecutableFile, loginShell, type LoginPathProbe, type LoginPathResult } from "../platform/login-shell.ts";
import { defaultAgentPathProbe, paneShell } from "./common/shell-agent.ts";

/** Only the fixed shell kinds may be discovered on PATH or started by typing. */
export const SHELL_AGENTS: Readonly<Record<string, (argv: readonly string[]) => boolean>> = Object.freeze(
  Object.fromEntries(SHELL_AGENT_KINDS.map(kind => [kind, agentDriver(kind).launch.process])),
);

export function isShellAgentKind(kind: string): boolean { return agentDriver(kind).launch.shell === true; }

/** Where this server finds `kind` on its own PATH; the pane's shell is herdr's child and may carry another PATH. */
export function shellAgentExecutable(kind: string, platform: string = process.platform, path: string = process.env["PATH"] ?? ""): string | null {
  if (!shellAgentOnPlatform(kind, platform)) return null;
  return Bun.which(kind, { PATH: path });
}

function shellAgentOnPlatform(kind: string, platform: string): boolean {
  const { launch } = agentDriver(kind);
  return launch.shell === true && (platform !== "win32" || launch.windows);
}

/** Only the fixed names of SHELL_AGENTS are looked up, and only absolute executable files are kept. */
export class ShellAgentLocator {
  readonly #platform: string;
  readonly #servicePath: () => string;
  readonly #probe: LoginPathProbe | null;
  readonly #ttlMs: number;
  readonly #now: () => number;
  #found = new Map<string, string>();
  #loginPath: string | null = null;
  #checkedAt: number | null = null;
  #checkedRevision = -1;
  #lookupId = 0;
  #running: Promise<void> | null = null;
  #latestLookup: Promise<void> | null = null;
  #queued: Promise<void> | null = null;
  #failure: string | null = null;
  #abort = new AbortController();
  #stopped = false;

  constructor(options: {
    platform?: string;
    servicePath?: () => string;
    probe?: LoginPathProbe | null;
    ttlMs?: number;
    now?: () => number;
  } = {}) {
    this.#platform = options.platform ?? process.platform;
    this.#servicePath = options.servicePath ?? (() => process.env["PATH"] ?? "");
    // Windows keeps its own PATH and allowlist: no Unix login shell is asked there
    const shell = this.#platform === "win32" || options.probe !== undefined ? null : loginShell();
    this.#probe = this.#platform === "win32" ? null : options.probe !== undefined ? options.probe : shell === null ? null : defaultAgentPathProbe(shell);
    this.#ttlMs = options.ttlMs ?? 60_000;
    this.#now = options.now ?? Date.now;
  }

  async #fresh(probe: LoginPathProbe, checkProfile: boolean): Promise<void> {
    const wanted = checkProfile && probe.profileRevision !== undefined ? await probe.profileRevision() : null;
    if (this.#stopped) return Promise.resolve();
    const changed = wanted !== null && wanted > this.#checkedRevision;
    if (!changed && this.#running !== null) return this.#running;
    if (!changed && this.#checkedAt !== null && this.#now() - this.#checkedAt < this.#ttlMs) return;
    const run: Promise<void> = this.#startLookup(probe, wanted).finally(() => { if (this.#running === run) this.#running = null; });
    this.#running = run;
    return run;
  }

  #startLookup(probe: LoginPathProbe, wanted: number | null): Promise<void> {
    const lookup = this.#lookup(probe, wanted);
    this.#latestLookup = lookup;
    return lookup;
  }

  async #lookup(probe: LoginPathProbe, wanted: number | null): Promise<void> {
    const id = ++this.#lookupId;
    if (wanted !== null) this.#checkedRevision = Math.max(this.#checkedRevision, wanted);
    const missing = Object.keys(SHELL_AGENTS).filter((kind) => shellAgentOnPlatform(kind, this.#platform) && shellAgentExecutable(kind, this.#platform, this.#servicePath()) === null);
    const found = new Map<string, string>();
    const result = missing.length === 0 ? null : await probe(this.#abort.signal, wanted).catch((error: unknown): LoginPathResult => ({ path: null, reason: `the login shell probe failed: ${error instanceof Error ? error.message : String(error)}` }));
    if (this.#stopped) return;
    // Follow only a newer lookup, not the scheduling promise, which can still wrap this lookup.
    if (id !== this.#lookupId) return this.#latestLookup ?? undefined;
    // only absolute entries: a relative one (`./node_modules/.bin`, common in .zshrc) would make
    // whatever is in this server's working folder an agent
    const loginPath = result?.path ? result.path.split(":").filter((entry) => isAbsolute(entry)).join(":") || null : null;
    if (loginPath !== null) {
      for (const kind of missing) {
        const executable = Bun.which(kind, { PATH: loginPath });
        if (executable !== null && isAbsolute(executable) && isExecutableFile(executable)) found.set(kind, executable);
      }
    }
    this.#found = found;
    this.#loginPath = loginPath;
    this.#checkedAt = this.#now();
    if (result === null) return;
    const failure = result.path === null ? result.reason : null;
    if (failure !== null && failure !== this.#failure) console.warn(`shell agents: no login-shell PATH (${failure}); shell-started agents are looked up on this server's PATH alone`);
    this.#failure = failure;
  }

  async executable(kind: string, checkProfile = true): Promise<string | null> {
    if (!shellAgentOnPlatform(kind, this.#platform)) return null;
    const own = shellAgentExecutable(kind, this.#platform, this.#servicePath());
    if (own !== null || this.#probe === null) return own;
    await this.#fresh(this.#probe, checkProfile);
    const found = this.#found.get(kind);
    if (found !== undefined) return isExecutableFile(found) ? found : null;
    const late = this.#loginPath === null ? null : Bun.which(kind, { PATH: this.#loginPath });
    if (late === null || !isAbsolute(late) || !isExecutableFile(late)) return null;
    this.#found.set(kind, late);
    return late;
  }

  refresh(interactive = true): Promise<void> {
    if (this.#probe === null || this.#stopped) return Promise.resolve();
    if (interactive) this.#probe.reread?.();
    if (this.#queued !== null) return this.#queued;
    const probe = this.#probe;
    const run: Promise<void> = (this.#running ?? Promise.resolve()).then(async () => {
      if (this.#queued === run) this.#queued = null;
      const wanted = probe.profileRevision === undefined ? null : await probe.profileRevision();
      return this.#startLookup(probe, wanted);
    }).finally(() => { if (this.#running === run) this.#running = null; });
    this.#queued = run;
    this.#running = run;
    return run;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#abort.abort();
    await Promise.all([this.#running, this.#latestLookup]);
  }
}

const servicePathOnly = new ShellAgentLocator({ probe: null });

const processInfo = (paneId: string) => paneProcessInfo(paneId).catch(() => null);

/**
 * Types the agent's absolute path and args into the pane's shell and resolves once
 * `kind` is its foreground process, with that process's pid; null on Windows, where it is
 * found among the shell's descendants and not in front. The path comes from the same
 * `locator` `/api/agents` asked, so the offer and the start agree whatever the pane shell's
 * PATH says.
 */
export async function startShellAgent(kind: string, paneId: string, args: string[] = [], options: { command?: string; timeoutMs?: number; locator?: ShellAgentLocator; env?: Record<string, string>; guard?: (() => boolean) | undefined } = {}): Promise<number | null> {
  const { launch } = agentDriver(kind);
  if (!launch.shell) throw new Error(`${kind} is not a shell-started agent`);
  const isProcess = launch.process;
  const { guard } = options;
  const windows = process.platform === "win32";
  if (options.command !== undefined || !windows) {
    let command = options.command;
    if (command === undefined) {
      const executable = await (options.locator ?? servicePathOnly).executable(kind);
      if (!executable) throw new Error(`${kind} is not on this server's PATH or its login shell's`);
      command = shellCommandLine("posix", executable, []);
    }
    // through env(1), as the herdr-core adapter does: the shell's own `NAME=value` syntax differs between shells
    const env = options.env ? [shellCommandLine("posix", "/usr/bin/env", Object.entries(options.env).map(([name, value]) => `${name}=${value}`))] : [];
    // the look at the shell runs once the pane's write gate admitted the line, held until it is typed: a typing lease's
    // holder could start a program in that shell meanwhile (apps/host/terminal/input-ledger.ts)
    await admitted(paneId, ovisWriter("agent"), async () => {
      if (!launch.mod) return undefined;
      // Looking up the executable can run a login shell. Read the pane after that wait, just before writing.
      const info = await processInfo(paneId);
      const shellPid = info?.shell_pid;
      const processes = info?.foreground_processes ?? [];
      const [front] = processes;
      if (shellPid == null || shellPid !== info?.foreground_process_group_id || processes.length !== 1
        || front?.pid !== shellPid || !plainPosixShell(front.argv ?? [])) {
        throw new HerdrError("agent_pane_busy", `pane ${paneId} has no idle shell in front`);
      }
      return undefined;
    // ended by the Enter a person presses (CR), as the herdr-core adapter's own start line is: herdr-core reads a line
    // typed without it as a person's unsent draft, and holds every send behind it for up to a minute (`draft_wait`)
    }, () => inputController.sendText(ovisWriter("agent"), paneId, `${[...env, command, ...args.map(quote)].join(" ")}\r`, { guard }));
  } else {
    const executable = await (options.locator ?? servicePathOnly).executable(kind);
    if (!executable) throw new Error(`${kind} is not on this server's PATH`);
    let shell: ReturnType<typeof paneShell> | null = null;
    await admitted(paneId, ovisWriter("agent"), async () => {
      shell = paneShell((await processInfo(paneId))?.foreground_processes?.[0]?.argv?.[0] ?? "powershell.exe");
      return undefined;
    }, async () => {
      await inputController.sendText(ovisWriter("agent"), paneId, shellCommandLine(shell!, executable, args), { guard });
      await inputController.sendKeys(ovisWriter("agent"), paneId, ["Enter"], { guard });
    });
  }
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    const info = await processInfo(paneId);
    if (guard && !guard()) throw new HerdrError("socket_error", "herdr changed after the launch command was sent");
    const started = info?.foreground_processes?.find((entry) => launch.foreground?.(entry) ?? isProcess(entry.argv ?? []));
    if (started) return started.pid;
    const shellPid = info?.shell_pid;
    if (windows && typeof shellPid === "number" && descendantArgv(await windowsProcessTable(Math.max(500, Math.min(10_000, deadline - Date.now()))), shellPid).some(isProcess)) return null;
    await Bun.sleep(250);
  }
  throw new Error(`${kind} did not start in the pane`);
}
