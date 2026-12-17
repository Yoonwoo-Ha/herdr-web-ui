import { freeAgentName } from "./agent-name.ts";
import { launchedAgents } from "./launched-agents.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { usesLocalCodexStatusLine } from "../agents/codex/codex-resume-argv.ts";
import { ensureCodexThreadIdOnce } from "../agents/codex/codex-statusline-setup.ts";
import { shellAgentExecutable, startShellAgent, type ShellAgentLocator } from "../agents/shell-agents.ts";
import { HerdrError, paneGet, sessionSnapshot } from "../herdr/client.ts";
import { ovisWriter, inputController } from "../terminal/input-ledger.ts";
import { requestFault } from "../herdr/worded-errors.ts";
import type { ApprovalHub } from "../approvals/hub.ts";
import type { CodexServers } from "../approvals/codex-servers.ts";
import { launchArgsFault } from "../../../packages/protocol/launch-rules.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { beginPersonResume, storedSessionOfLaunch, type ResumeLock } from "./session-resume.ts";

export type AgentPayload = { kind?: unknown; name?: unknown; args?: unknown };

export function agentFault(agent: AgentPayload | undefined): string | null {
  if (agent === undefined) return null;
  if (typeof agent !== "object" || typeof agent.kind !== "string" || agent.kind.length === 0) return "agent.kind is required";
  if ((agent.name !== undefined && typeof agent.name !== "string")
    || (agent.args !== undefined && (!Array.isArray(agent.args) || !agent.args.every((arg) => typeof arg === "string")))) {
    return "agent.name must be a string and agent.args must be an array of strings";
  }
  // the dialog's model, effort and Codex prompt, checked as the dialog checks them: a client is not trusted to
  return agent.args === undefined ? null : launchArgsFault(agent.kind, agent.args as string[]);
}

type Probe = (kind: string) => Promise<{ version: string | null; executable?: string | null } | null>;
let approvals: { hub: ApprovalHub; probe: Probe; codex: CodexServers | null } | null = null;

/**
 * What an agent this server starts asks its approvals through (apps/host/approvals/hub.ts), and how its installed version
 * is read, which decides whether it gets the hook; and where a Codex gets its own app server (apps/host/approvals/codex.ts).
 */
export function useApprovalHub(hub: ApprovalHub | null, probe: Probe = async () => null, codex: CodexServers | null = null): void {
  // A private server forces --remote and disables Codex's own /rc. Only the host can opt in.
  approvals = hub === null ? null : { hub, probe, codex: process.env["OVIS_CODEX_APP_SERVER"] === "1" ? codex : null };
}

let aliasOf: (kind: string) => Promise<string | null> = async () => null;

/** Where a kind found only as an alias of the user's interactive shell is read, as the file it names (AgentDetector.aliasTarget). */
export function readAgentAliases(read: (kind: string) => Promise<string | null>): void {
  aliasOf = read;
}

/**
 * `socket`: the herdr every call of this launch goes to, in place of the one the server serves (a reopen bound to the herdr
 * it checked, runtime-move-reopen.ts); a shell-started agent, whose start cannot name a socket, is refused there.
 */
export async function agentLaunch(paneId: string, agent: AgentPayload, launched?: (pid: number) => void, locator?: ShellAgentLocator, options: {
  platform?: string; settingsDir?: string; home?: string; codexStatuslineHome?: (() => string) | undefined; resumeLock?: ResumeLock; socket?: string; guard?: () => boolean; cwd?: string | null;
  /**
   * local patch 26: the agent started as it ran before, for a conversation a person resumes (resume-candidates.ts): this
   * `program` (absolute) with exactly these args, no approval hook or launcher added, and `env` (a store's path, never
   * a secret) set for it alone through `/usr/bin/env`
   */
  exact?: { program: string; env?: Readonly<Record<string, string>> };
} = {}): Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }> {
  const kind = agent.kind as string;
  const { launch } = agentDriver(kind);
  let launcher: { program: string; abandon(): void } | undefined;
  let resumeLock: ResumeLock | undefined;
  try {
    const plain = agent.args as string[] | undefined;
    // The core adapter can already start the npm launcher without waiting for a Gemini label.
    const shell = launch.shell && !(kind === "gemini" && capabilities().launcher);
    const mod = launch.shell && launch.mod;
    const coreCmd = mod && capabilities().launcher;
    // another machine of the core: its path would be this PC's, and its start is never seen there (no pids)
    if (shell && hcMachine() !== null) return { agent_started: false, error: { code: "other_machine", message: `${kind} starts only on the PC that runs Ovis` } };
    const exact = options.exact;
    if (exact !== undefined && (shell || !capabilities().launcher || hcMachine() !== null)) return { agent_started: false, error: { code: "agent_pane_unsupported", message: `${kind} is resumed as it ran only in this PC's herdr-core` } };
    if (shell && !coreCmd && options.socket !== undefined) return { agent_started: false, error: { code: "agent_pane_unsupported", message: `${kind} starts only in the herdr this server serves` } };
    const { socket, guard } = options;
    const checkRuntime = () => { if (guard && !guard()) throw new HerdrError("cancelled", "herdr changed before the agent could start"); };
    checkRuntime();
    const session = storedSessionOfLaunch(kind, plain ?? []);
    const resume = session && !options.resumeLock?.matches(kind, session) ? await beginPersonResume(kind, session, () => sessionSnapshot(socket)) : null;
    if (resume && "error" in resume) return resume;
    resumeLock = resume?.lock;
    const coreCmdProgram = !coreCmd ? null
      : locator === undefined ? shellAgentExecutable(kind, options.platform) : await locator.executable(kind);
    if (coreCmd && coreCmdProgram === null) return { agent_started: false, error: { code: "agent_start_failed", message: `${kind} is not on this server's PATH or its login shell's` } };
    // an agent another machine of the core starts could not reach this PC's hub
    // a Claude's status line is the one its project's settings set, above the user's (apps/host/approvals/claude.ts)
    const local = hcMachine() === null;
    const hasLauncher = capabilities().launcher;
    const platform = options.platform ?? process.platform;
    const needsApproval = exact === undefined && approvals !== null && approvals.hub.handles(kind) && local;
    const needsCodexLauncher = exact === undefined && !shell && !launch.shell && Boolean(launch.program) && Boolean(approvals?.codex) && hasLauncher && local && platform !== "win32";
    const needsAlias = exact === undefined && (!shell || coreCmd) && !mod && coreCmdProgram === null && hasLauncher && local;
    const given = typeof agent.name === "string" && agent.name.length > 0 ? agent.name : null;
    const needsPreSnapshot = (!shell || coreCmd) && given === null && !hasLauncher;
    let probePromise: ReturnType<Probe> | undefined;
    const readProbe = (): ReturnType<Probe> => probePromise ??= approvals!.probe(kind);
    const paneCwd = (): Promise<string | null> => {
      if (launch.shell || !launch.projectSettings) return Promise.resolve(null);
      if (options.cwd !== undefined) return Promise.resolve(options.cwd);
      return paneGet(paneId, socket).then((pane) => pane.cwd ?? null, () => null);
    };
    const [probe, cwd, preAliased, preSnapshot] = await Promise.all([
      needsApproval || needsCodexLauncher ? readProbe() : Promise.resolve(null),
      needsApproval ? paneCwd() : Promise.resolve(null),
      needsAlias ? aliasOf(kind) : Promise.resolve(null),
      needsPreSnapshot ? sessionSnapshot(socket).catch(() => null) : Promise.resolve(null),
    ]);
    let args = plain;
    if (needsApproval) {
      const cmdPath = hasLauncher && platform !== "win32" ? probe?.executable : null;
      checkRuntime();
      args = approvals!.hub.launchArgs(kind, paneId, plain, !mod || cmdPath ? probe?.version ?? null : null, cwd);
      if (mod && cmdPath) launcher = mod(approvals!.hub, paneId, cmdPath, args, plain);
    }
    if (shell && !coreCmd) {
      checkRuntime();
      const shellOptions = { ...(locator && { locator }), guard };
      const start = (params: string[] | undefined) => startShellAgent(kind, paneId, params, shellOptions);
      const pid = launch.start && args !== undefined ? await launch.start(args, options.home ?? userHome(), start) : await start(args);
      if (pid !== null && (!guard || guard())) launched?.(pid);
    }
    else {
      // on Windows a Claude Code's inline JSON --settings goes as a file's path (apps/host/agents/claude/claude-settings-file.ts)
      const ownArgs = !launch.shell && launch.args && args && exact === undefined ? launch.args(kind, args, { platform: options.platform, dir: options.settingsDir }) : args;
      // local patch 26: the program that ran, given its store's path on the same line: `/usr/bin/env CODEX_HOME=… <codex> …`
      const envPairs = exact?.env === undefined ? [] : Object.entries(exact.env).map(([name, value]) => `${name}=${value}`);
      const startArgs = exact === undefined ? ownArgs : envPairs.length > 0 ? [...envPairs, exact.program, ...(ownArgs ?? [])] : ownArgs;
      // an agent only an alias names (#3727) starts by that file where the start line quotes the name, which no shell
      // expands as an alias; herdr types the name as it is. Without the Codex launcher, which starts `codex` by name.
      const aliased = exact !== undefined ? (envPairs.length > 0 ? "/usr/bin/env" : exact.program)
        : launcher === undefined && coreCmdProgram === null && hasLauncher && local
          ? (needsAlias ? preAliased : await aliasOf(kind))
          : null;
      if (needsCodexLauncher && aliased === null && !launch.shell && launch.program && approvals?.codex) {
        const version = (probe ?? await readProbe())?.version ?? null;
        checkRuntime();
        launcher = launch.program(approvals.codex, paneId, startArgs, version);
      }
      // a Command Code started with the Ovis mod runs through its launcher (cmdLauncher) above
      const executable = launcher?.program ?? coreCmdProgram ?? undefined;
      if (kind === "codex" && options.codexStatuslineHome && local && socket === undefined && !executable && !aliased
        && (platform === "linux" || platform === "darwin") && usesLocalCodexStatusLine(startArgs ?? [])) {
        checkRuntime();
        ensureCodexThreadIdOnce(options.codexStatuslineHome());
      }
      // herdr refuses a name another agent holds. Two creations at once can pick the same
      // free one: the refused one picks again. It also refuses a pane whose shell is not up
      // yet (`agent_pane_busy`, herdr 0.9.3), which a pane made a moment ago can be.
      const shellDeadline = Date.now() + 10_000;
      let cachedSnapshot = preSnapshot;
      for (let attempt = 1; ; ) {
        checkRuntime();
        try {
          let name: string;
          if (given !== null) name = given;
          else if (hasLauncher && attempt === 1) name = kind;
          else {
            const roster = cachedSnapshot ?? await sessionSnapshot(socket);
            cachedSnapshot = null;
            name = freeAgentName(kind, roster.agents.map((running) => running.name));
          }
          await inputController.startAgent(ovisWriter("agent"), {
            name,
            kind,
            paneId,
            ...(startArgs === undefined ? {} : { args: startArgs }),
            ...(executable === undefined ? {} : { program: executable }),
            ...(aliased === null ? {} : { agentProgram: aliased }),
            timeoutMs: 60_000,
          }, socket, guard);
          break;
        } catch (error) {
          if (!(error instanceof HerdrError)) throw error;
          if (error.code === "agent_pane_busy" && Date.now() < shellDeadline) {
            await Bun.sleep(100);
            continue;
          }
          if (given !== null || attempt === 3 || error.code !== "agent_name_taken") throw error;
          attempt += 1;
        }
      }
    }
    // A confirmed start belongs to the old runtime even if its pane ID has since been reused.
    if (!guard || guard()) launchedAgents.launched(paneId, kind);
    return { agent_started: true };
  } catch (error) {
    // a launcher that never ran: its folder goes, and Ovis stops waiting for its server
    launcher?.abandon();
    return {
      agent_started: false,
      error: requestFault(error, "agent_start_failed"),
    };
  } finally {
    resumeLock?.[Symbol.dispose]();
  }
}
