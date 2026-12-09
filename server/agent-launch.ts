import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { freeAgentName } from "./agent-name.ts";
import { launchedAgents } from "./launched-agents.ts";
import { isShellAgentKind, shellAgentExecutable, startShellAgent, type ShellAgentLocator } from "./shell-agent.ts";
import { cmdLauncher } from "./approvals/cmd.ts";
import { agentStart, HerdrError, paneGet, sessionSnapshot } from "./herdr/client.ts";
import { requestFault } from "./http.ts";
import { agentStartArgs } from "./claude-settings-file.ts";
import type { ApprovalHub } from "./approvals/hub.ts";
import type { CodexServers } from "./approvals/codex.ts";
import { DSH_EFFORTS, launchArgsFault } from "../shared/launch-rules.ts";
import { hcMachine } from "./herdr-core/runtime.ts";
import { capabilities } from "./runtime/capabilities.ts";
import { userHome } from "./user-home.ts";
import { beginPersonResume, forgetLocalRun, launchHarnessTool, markLocalAgentLaunch } from "./agent-tools/launch.ts";
import { storedSessionOfLaunch, type ResumeLock } from "./session-resume.ts";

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

/**
 * A dsh-tui launch's arguments without `--effort <level>`, which dsh-tui 0.20.0 has no flag for, and the level they
 * named. Read as launchArgsFault reads them: only before `--` (what follows is passed on as it is), and a level
 * outside DSH_EFFORTS is no level, so nothing the check would refuse is ever saved.
 */
export function dshEffortArgs(args: readonly string[]): { args: string[]; effort: string | undefined } {
  const rest: string[] = [];
  let effort: string | undefined;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") { rest.push(...args.slice(at)); break; }
    let value: string | undefined;
    if (arg === "--effort") value = args[++at] ?? "";
    else if (arg.startsWith("--effort=")) value = arg.slice("--effort=".length);
    else { rest.push(arg); continue; }
    effort = (DSH_EFFORTS as readonly string[]).includes(value) ? value : undefined;
  }
  return { args: rest, effort };
}

/**
 * Starts dsh-tui with its `--effort <level>` saved to `<home>/.dsh-tui/effort.json` instead, the file dsh-tui's own
 * `/effort <id>` writes and its boot reads (lib/types/effortPrefs.js), so the session starts on it and later ones
 * keep it, as after `/effort`; a /settings "default reasoning effort" set in dsh-tui still outranks it there. The
 * file is written just before the command is typed, since dsh-tui reads it as it boots, and put back as it was when
 * the start fails, unless something else wrote it meanwhile (even the same level). One file serves every dsh-tui and
 * none takes a level of its own, so two launches at about the same time may both start on the later level. With no
 * home a chosen level cannot be saved, so dsh-tui is not started.
 */
async function startDshTui(paneId: string, args: string[], options: { locator?: ShellAgentLocator }, home: string): Promise<number | null> {
  const { args: rest, effort } = dshEffortArgs(args);
  if (effort === undefined) return startShellAgent("dsh-tui", paneId, rest, options);
  if (home === "") throw new Error("the effort level could not be saved to ~/.dsh-tui/effort.json: this server has no home folder (HOME is not set)");
  const file = join(home, ".dsh-tui", "effort.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const written = JSON.stringify({ effort }, null, 2);
  mkdirSync(join(home, ".dsh-tui"), { recursive: true });
  writeFileSync(file, written);
  const same = (stats: Stats, then: Stats): boolean => stats.ino === then.ino && stats.size === then.size && stats.mtimeMs === then.mtimeMs && stats.ctimeMs === then.ctimeMs;
  const ours = statSync(file);
  try {
    return await startShellAgent("dsh-tui", paneId, rest, options);
  } catch (error) {
    try {
      if (existsSync(file) && same(statSync(file), ours) && readFileSync(file, "utf8") === written) {
        if (before === null) rmSync(file);
        else writeFileSync(file, before);
      }
    } catch (restoreError) {
      console.warn(`dsh-tui effort: ${file} could not be put back (${restoreError instanceof Error ? restoreError.message : String(restoreError)})`);
    }
    throw error;
  }
}

type Probe = (kind: string) => Promise<{ version: string | null; executable?: string | null } | null>;
let approvals: { hub: ApprovalHub; probe: Probe; codex: CodexServers | null } | null = null;

/**
 * What an agent this server starts asks its approvals through (server/approvals/hub.ts), and how its installed version
 * is read, which decides whether it gets the hook; and where a Codex gets its own app server (server/approvals/codex.ts).
 */
export function useApprovalHub(hub: ApprovalHub | null, probe: Probe = async () => null, codex: CodexServers | null = null): void {
  approvals = hub === null ? null : { hub, probe, codex };
}

/**
 * The launcher a Codex starts through on its own app server, or undefined for one that starts as before: only where the
 * runtime can run a launcher (herdr-core), on this PC, never on Windows, and for the versions it was measured on.
 */
async function codexLauncher(kind: string, paneId: string, args: string[] | undefined, platform: string): Promise<string | undefined> {
  if (kind !== "codex" || approvals?.codex == null || !capabilities().launcher || hcMachine() !== null || platform === "win32") return undefined;
  return approvals.codex.launch(paneId, args, (await approvals.probe(kind))?.version ?? null) ?? undefined;
}

let aliasOf: (kind: string) => Promise<string | null> = async () => null;

/** Where a kind found only as an alias of the user's interactive shell is read, as the file it names (AgentDetector.aliasTarget). */
export function readAgentAliases(read: (kind: string) => Promise<string | null>): void {
  aliasOf = read;
}

export async function agentLaunch(paneId: string, agent: AgentPayload, launched?: (pid: number) => void, locator?: ShellAgentLocator, options: { platform?: string; settingsDir?: string; home?: string; resumeLock?: ResumeLock } = {}): Promise<{ agent_started: true } | { agent_started: false; error: { code: string; message: string } }> {
  let program: string | undefined;
  let tool: ReturnType<typeof launchHarnessTool> = null;
  let resumeLock: ResumeLock | undefined;
  try {
    const kind = agent.kind as string;
    const plain = agent.args as string[] | undefined;
    const shell = isShellAgentKind(kind);
    const coreCmd = kind === "cmd" && capabilities().launcher;
    // another machine of the core: its path would be this PC's, and its start is never seen there (no pids)
    if (shell && hcMachine() !== null) return { agent_started: false, error: { code: "other_machine", message: `${kind} starts only on the PC that runs Ovis` } };
    const session = storedSessionOfLaunch(kind, plain ?? []);
    const resume = session && !options.resumeLock?.matches(kind, session) ? await beginPersonResume(kind, session, sessionSnapshot) : null;
    if (resume && "error" in resume) return resume;
    resumeLock = resume?.lock;
    const coreCmdProgram = !coreCmd ? null
      : locator === undefined ? shellAgentExecutable(kind, options.platform) : await locator.executable(kind);
    if (coreCmd && coreCmdProgram === null) return { agent_started: false, error: { code: "agent_start_failed", message: `${kind} is not on this server's PATH or its login shell's` } };
    // an agent another machine of the core starts could not reach this PC's hub
    // a Claude's status line is the one its project's settings set, above the user's (server/approvals/claude.ts)
    const paneCwd = (): Promise<string | null> => kind === "claude" ? paneGet(paneId).then((pane) => pane.cwd ?? null, () => null) : Promise.resolve(null);
    let args = plain;
    if (approvals !== null && approvals.hub.handles(kind) && hcMachine() === null) {
      const probe = await approvals.probe(kind);
      const cmdPath = capabilities().launcher && (options.platform ?? process.platform) !== "win32" ? probe?.executable : null;
      args = approvals.hub.launchArgs(kind, paneId, plain, kind !== "cmd" || cmdPath ? probe?.version ?? null : null, await paneCwd());
      if (kind === "cmd" && cmdPath && args?.[0] === "--mod" && args[1] && args.length === (plain?.length ?? 0) + 2) {
        program = cmdLauncher(args[1], cmdPath, plain ?? []);
      }
    }
    await markLocalAgentLaunch(paneId, options.platform ?? process.platform);
    if (shell && !coreCmd) {
      const shellOptions = locator ? { locator } : {};
      const platform = options.platform ?? process.platform;
      tool = kind === "dsh-tui" ? null : launchHarnessTool(paneId, kind, { args, platform });
      const env: Record<string, string> = tool ? { OVIS_AGENT_SOCKET: tool.socket, OVIS_AGENT_TOKEN_FILE: tool.tokenFile } : {};
      const pid = kind === "dsh-tui" && args !== undefined
        ? await startDshTui(paneId, args, shellOptions, options.home ?? userHome())
        : await startShellAgent(kind, paneId, tool?.args ?? args, Object.keys(env).length > 0 ? { ...shellOptions, env } : shellOptions);
      if (pid !== null) launched?.(pid);
      await tool?.confirmed();
    }
    else {
      const given = typeof agent.name === "string" && agent.name.length > 0 ? agent.name : null;
      // on Windows a Claude Code's inline JSON --settings goes as a file's path (server/claude-settings-file.ts)
      const platform = options.platform ?? process.platform;
      tool = launchHarnessTool(paneId, kind, { args, platform });
      const launchArgs = tool?.args ?? args;
      const startArgs = launchArgs === undefined ? undefined : agentStartArgs(kind, launchArgs, { platform: options.platform, dir: options.settingsDir });
      // an agent only an alias names (#3727) starts by that file where the start line quotes the name, which no shell
      // expands as an alias; herdr types the name as it is. Without the Codex launcher, which starts `codex` by name.
      const aliased = program === undefined && coreCmdProgram === null && capabilities().launcher && hcMachine() === null ? await aliasOf(kind) : null;
      if (aliased === null) program ??= await codexLauncher(kind, paneId, startArgs, options.platform ?? process.platform);
      // a Command Code started with the Ovis mod runs through its launcher (cmdLauncher) above
      const executable = program ?? coreCmdProgram ?? undefined;
      // herdr refuses a name another agent holds. Two creations at once can pick the same
      // free one: the refused one picks again. It also refuses a pane whose shell is not up
      // yet (`agent_pane_busy`, herdr 0.9.3), which a pane made a moment ago can be.
      const shellDeadline = Date.now() + 10_000;
      for (let attempt = 1; ; ) {
        try {
          await agentStart({
            name: given ?? freeAgentName(kind, (await sessionSnapshot()).agents.map((running) => running.name)),
            kind,
            paneId,
            ...(startArgs === undefined ? {} : { args: startArgs }),
            ...(executable === undefined ? {} : { program: executable }),
            ...(aliased === null ? {} : { agentProgram: aliased }),
            ...(tool ? { toolDoor: { socket: tool.socket, tokenFile: tool.tokenFile } } : {}),
            timeoutMs: 60_000,
          });
          await tool?.confirmed();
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
    forgetLocalRun(paneId, tool?.id);
    launchedAgents.launched(paneId, kind);
    return { agent_started: true };
  } catch (error) {
    // a launcher that never ran: its folder goes, and Ovis stops waiting for its server
    tool?.cancel();
    if (program !== undefined && agent.kind === "codex") approvals?.codex?.abandon(paneId, program);
    if (program !== undefined && agent.kind === "cmd") approvals?.hub.forget(paneId);
    return {
      agent_started: false,
      error: requestFault(error, "agent_start_failed"),
    };
  } finally {
    resumeLock?.[Symbol.dispose]();
  }
}
