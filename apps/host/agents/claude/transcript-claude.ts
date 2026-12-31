import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { agentGet, paneProcessInfo, snapshotProcessInfo, type ProcessInfo } from "../../herdr/client.ts";
import { darwinProcess } from "../../platform/darwin-process.ts";
import { processEnviron } from "../../platform/process-env.ts";
import { claudeTranscriptFile, hintedClaudeSource, jobClaude, processClaudeProjectName, windowsShellClaude } from "./claude-store.ts";
import { AmbiguousClaudeStore, claudeAttachSession, claudeMovedSession, claudeProcessRecord, claudesAtTerminal, defaultClaudeConfigDir, isClaudeProcess, processClaudeConfigDir } from "./claude-sessions.ts";
import { coreSocket } from "../../../../packages/hc/core-socket.ts";
import { coreSocketPath } from "../../herdr-core/runtime.ts";
import { capabilities } from "../../runtime/capabilities.ts";
import { processStartedAtAsync } from "../../platform/process-start.ts";
import { descendantProcesses, type ProcessRow } from "../../platform/windows-processes.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { programName } from "../../../../packages/hc/agent-identity.ts";
import { ConversationNotStarted, ConversationUnavailable } from "../common/conversation-shared.ts";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { observeClaude } from "./claude-generation.ts";

type KnownProcesses = ProcessInfo | null | undefined;

/**
 * Carries an already-fetched snapshot pane across transcript resolution (`conversation.ts` ->
 * `transcript-paths.ts` -> `claudeTranscriptPath`) so Claude does not re-issue `agent.get`
 * (which triggers another full `sessionSnapshot()` on herdr-core).
 */
const knownClaudePaneContext = new AsyncLocalStorage<HerdrPane | undefined>();

export function withKnownClaudePane<T>(pane: HerdrPane | undefined, run: () => Promise<T>): Promise<T> {
  if (pane === undefined) return run();
  return knownClaudePaneContext.run(pane, run);
}

/**
 * Whether `pane` already carries authoritative `agent_session` state from a snapshot or caller:
 * either `agent_session` is explicitly set (`object` or `null`), or `pane` is a full snapshot row
 * (`workspace_id` + `agent_status` present, where an absent `agent_session` means herdr reported none).
 */
function hasAuthoritativeSession(pane: HerdrPane | undefined): pane is HerdrPane {
  return pane !== undefined && (
    pane.agent_session !== undefined
    || (typeof pane.workspace_id === "string" && typeof pane.agent_status === "string")
  );
}

/** Session ids are uuids; refusing anything else keeps the path traversal-free. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The local terminal an `hc attach <t>` in front shows, by the address hc itself reports for it: the
 * word typed must be that address, never a name hc resolves to another terminal, nor another
 * machine's terminal (whose pids name nothing here).
 */
function hcAttachWord(argv: readonly string[] | null | undefined): string | null {
  if (!argv || argv.length !== 3 || argv[1] !== "attach") return null;
  const program = programName(argv[0]!);
  return (program === "hc" || program === "herdr-core") && /^[A-Za-z0-9]+$/.test(argv[2]!) ? argv[2]! : null;
}

/** A process's environment as it started (Linux /proc, macOS sysctl), the first value of each name; null when it cannot be read. */
function startEnvironment(pid: number): Record<string, string> | null {
  const entries = process.platform === "linux" ? processEnviron(pid) : process.platform === "darwin" ? darwinProcess.environment(pid)?.split("\0") ?? null : null;
  const env: Record<string, string> = {};
  for (const entry of entries ?? []) {
    const at = entry.indexOf("=");
    if (at > 0 && !Object.hasOwn(env, entry.slice(0, at))) env[entry.slice(0, at)] = entry.slice(at + 1);
  }
  return Object.keys(env).length === 0 ? null : env;
}

/**
 * Whether an `hc attach` client reaches the core this server serves: a client goes to whatever core its
 * own environment names (HC_SOCKET, HC_SESSION, its runtime and config folders), where the terminal
 * numbers (t1, t2...) repeat. Its socket, found from that environment as hc finds it, must be this
 * server's core's; an environment that cannot be read follows nothing.
 */
function reachesOwnCore(client: number): boolean {
  const env = startEnvironment(client);
  if (env === null) return false;
  const theirs = coreSocket({ env }).path;
  const ours = coreSocketPath();
  if (theirs === ours) return true;
  try { return realpathSync(theirs) === realpathSync(ours); } catch { return false; }
}

/**
 * The Claude processes in a pane's foreground (`known`: herdr's answer already read); none when herdr cannot say.
 * On Windows herdr and herdr-core name only the shell in front, even while Claude runs in it, and
 * herdr-core reports no session for it: the Claude below the shell is taken from the process table (#2896).
 * Elsewhere herdr-core names only the first process of the foreground job, where herdr names them all: the one
 * Claude below it in the job (a launcher's child), or, in a tab running `hc attach <t>`, the Claude of the
 * terminal it shows (#3009). `viewed`: the terminal such a tab shows, which is followed no further.
 * `table`: the Windows process table to look in, by default the one shared for a few seconds.
 */
export async function claudeProcesses(paneId: string, known?: KnownProcesses, viewed = false, table?: () => Promise<ProcessRow[]>): Promise<{ pid: number; name?: string; argv0?: string; argv?: string[] }[]> {
  let info: KnownProcesses;
  if (known !== undefined) info = known;
  else {
    try {
      info = (await paneProcessInfo(paneId)) ?? null;
    } catch { return []; }
  }
  const front = claudesAtTerminal((info?.foreground_processes ?? []).map(({ pid, name, argv0, argv }) => ({
    pid, name, ...(typeof argv0 === "string" ? { argv0 } : {}), ...(Array.isArray(argv) ? { argv } : {}),
  })).filter(isClaudeProcess));
  if (viewed && info?.pane_id !== paneId) return [];
  if (front.length > 0) return front;
  const shell = info?.shell_pid;
  if (process.platform === "win32") return typeof shell === "number" ? (await windowsShellClaude(shell, table).catch(() => null)) ?? [] : [];
  const leader = info?.foreground_processes?.[0];
  if (capabilities().foreground !== "leader" || leader === undefined || typeof leader.pid !== "number") return [];
  const word = viewed ? null : hcAttachWord(leader.argv);
  if (word !== null) return reachesOwnCore(leader.pid) ? claudeProcesses(word, undefined, true) : [];
  return (await jobClaude(leader.pid)) ?? [];
}

/**
 * The command line of the pane's one Claude (`known`: herdr's answer already read), and on Windows also those of the Claudes
 * that started it: the session can run in a child claude.exe (windowsShellClaude). None where there is not exactly one.
 */
export async function claudeCommandLines(paneId: string, known?: KnownProcesses, table: () => Promise<ProcessRow[]> = recentProcessTable): Promise<(readonly string[])[]> {
  const front = await claudeProcesses(paneId, known, false, table);
  if (front.length !== 1) return [];
  const { pid, argv = [] } = front[0]!, shell = known?.shell_pid;
  if (process.platform !== "win32" || typeof shell !== "number") return [argv];
  const rows = await table();
  const above = descendantProcesses(rows, shell).filter((entry) => isClaudeProcess(entry) && descendantProcesses(rows, entry.pid).some((below) => below.pid === pid));
  return [argv, ...above.map((entry) => entry.argv)];
}

export async function claudePanePid(pane: HerdrPane): Promise<number | null> {
  const processes = await claudeProcesses(pane.pane_id);
  return processes.length === 1 ? processes[0]!.pid : null;
}

async function transcriptSource(paneId: string, known?: KnownProcesses, onProcess?: (pid: number, attach: boolean) => void, pane?: HerdrPane) {
  const scoped = knownClaudePaneContext.getStore();
  const knownPane = pane ?? (scoped?.pane_id === paneId ? scoped : undefined);
  let session: string | null | undefined = hasAuthoritativeSession(knownPane)
    ? knownPane.agent_session?.value
    : (await agentGet(paneId)).agent_session?.value;
  const home = userHome();
  const fromSnapshot = knownPane !== undefined ? snapshotProcessInfo(knownPane) : undefined;
  const facts: KnownProcesses = known !== undefined ? known
    : fromSnapshot !== undefined ? fromSnapshot
    : await paneProcessInfo(paneId).then((info) => info ?? null, () => null);
  const processes = await claudeProcesses(paneId, facts);
  if (processes.length > 1) throw new ConversationUnavailable("no_session_id");
  const only = processes.length === 1 ? processes[0] : undefined;
  let processDir: string | null = null;
  // the config dir proven to be the pane's own, which names its account: processDir can be another one's
  let store: string | undefined;
  // the folder under projects/ the process's CLAUDE_CODE_PROJECT_DIR_NAME names, read with its store
  let projectName: string | null = null;
  try {
    // no Claude in the whole job herdr names: a wrapper's hint may name its store, and the session is then only the
    // one reported (#3931). herdr-core names the leader alone, and an empty jobClaude may be two Claudes: no hint there
    if (only) {
      const argv = only.argv ?? [only.argv0 ?? only.name ?? ""];
      processDir = await processClaudeConfigDir(only.pid, argv, home, undefined, undefined, (dir) => { store = dir; });
      projectName = await processClaudeProjectName(only.pid, argv, home);
    } else if (processes.length === 0 && capabilities().foreground === "job") {
      const hinted = await hintedClaudeSource(facts?.foreground_processes ?? []);
      processDir = hinted?.legacy ?? null;
      store = processDir ?? undefined;
      projectName = hinted?.source.state === "override" ? hinted.source.project ?? null : null;
    }
  } catch (error) {
    // two stores claim the process: ~/.claude would be a guess, maybe another account's session (#586)
    if (error instanceof AmbiguousClaudeStore) throw new ConversationUnavailable("no_session_id");
    throw error;
  }
  const configDir = processDir || defaultClaudeConfigDir(home);
  const attach = only ? await claudeAttachSession(configDir, only.pid, only.argv) : null;
  if (only) onProcess?.(only.pid, attach !== null);
  // the session the process's own PID record names, also beside the hook's: a /branch can leave the hook's behind (#2020);
  const reported = typeof session === "string" && SESSION_ID.test(session);
  const record = attach === null && only
    ? await (reported ? claudeProcessRecord(home, only.pid, configDir).catch(() => null) : claudeProcessRecord(home, only.pid, configDir))
    : null;
  if (only && record !== null && record.parkedJobId !== null) {
    const moved = await claudeMovedSession(configDir, only.pid, record);
    // the pane shows another job than the one its conversation went on in: neither is this pane's to show
    if (moved?.shown.shows === "another") throw new ConversationUnavailable("no_session_id");
    const at = moved?.session ?? record.sessionId;
    // until the job's first message its transcript is not written, and the one it goes on from holds everything
    const before = moved?.begun === true ? record.sessionId : null;
    return { home, session: at, live: at, before, configDir, store, projectName, pid: only.pid, foreground: moved?.shown.shows === "job" ? at : null };
  }
  const live = record?.sessionId ?? null;
  if (attach !== null) {
    // only the job's state names what the attach shows: a session an earlier Claude in this pane
    // reported through the hook can still be herdr's, and a job with none (a shell command) keeps the terminal
    session = attach.session;
  } else if (!reported) {
    session = live;
  }
  return { home, session, live, before: null, configDir, store, projectName, pid: only?.pid, foreground: attach === null ? live : attach.session };
}

/**
 * Claude's transcript: Herdr's hook, or a unique live Claude's native PID record, in the config dir
 * of the pane's Claude process (a launcher can give each environment its own CLAUDE_CONFIG_DIR). A
 * `claude attach <id|name>` keeps no PID record: only the state of the job it opened, found as Claude
 * finds it, names the session it shows, never the hook's. A Claude whose conversation moved to a background job stays on
 * the old session in both: the one the job is in is shown (claudeMovedSession).
 * `onStore`: the config dir the pane's own process proved, undefined where another one stands in for it.
 */
export async function claudeTranscriptPath(paneId: string, cwds: readonly (string | null | undefined)[], onProcess?: (pid: number, attach: boolean) => void, known?: KnownProcesses, proofs?: Map<string, string>, pane?: HerdrPane, onStore?: (dir: string | undefined) => void): Promise<string> {
  const observe = observeClaude(paneId);
  const { home, session, live, before, configDir, store, projectName, pid, foreground } = await transcriptSource(paneId, known, onProcess, pane).catch(error => {
    observe(undefined, null);
    throw error;
  });
  observe(pid, foreground);
  onStore?.(store);
  if (typeof session !== "string" || !SESSION_ID.test(session)) throw new ConversationUnavailable("no_session_id");
  const path = await claudeTranscriptFile(home, session, cwds, configDir, { selected: live }, proofs, projectName)
    ?? (before === null ? null : await claudeTranscriptFile(home, before, cwds, configDir, { selected: before }, proofs, projectName));
  // Claude writes the file with its first message: until then the session it reports holds nothing
  if (!path) throw new ConversationNotStarted(live ?? session, "claude-transcript", live ?? session, store);
  return path;
}

export async function claudePaneSession(pane: HerdrPane): Promise<{ path: string; startedAt: number | null; pid: number | null } | null> {
  let pid: number | null = null;
  let attach = false;
  try {
    const path = await claudeTranscriptPath(pane.pane_id, [pane.cwd, pane.foreground_cwd], (found, attached) => { pid = found; attach = attached; }, undefined, undefined, pane);
    // an attach client starts after the job it shows: its start would leave the job's earlier background work lost (#1645)
    return { path, startedAt: pid === null || attach ? null : await processStartedAtAsync(pid), pid };
  } catch (error) {
    if (error instanceof ConversationUnavailable) return null;
    throw error;
  }
}
