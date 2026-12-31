import { readdir, readlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Claim } from "../../../packages/agents/agent.ts";
import { agentOf } from "../../../packages/agents/index.ts";
import { codex } from "../../../packages/agents/codex/agent.ts";
import { isReadable as isDshReadable } from "../../../packages/agents/dsh-tui/records.ts";
import { isReadable } from "../../../packages/agents/grok/store.ts";
import { selected as opencodeRecord } from "../../../packages/agents/opencode/records.ts";
import type { Form, Owner, Running, Runtime } from "../../../packages/api/runtime.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { claudeForegroundSession, claudeMovedSession, claudeProcessRecord, claudeShownJobs, defaultClaudeConfigDir, ownedClaudeFile, processClaudeConfigDir } from "../agents/claude/claude-sessions.ts";
import { claudeProjectDir, claudeStoreOf, claudeTranscriptFile, hintedClaudeSource, processClaudeProjectName } from "../agents/claude/claude-store.ts";
import { claudeProcesses } from "../agents/claude/transcript-claude.ts";
import { resumedAgyRecord } from "../agents/agy/agy-resume-evidence.ts";
import { defaultCodexHome, paneProcessStore } from "../agents/codex/codex-home.ts";
import { codexProcessesOf, ownServerRollout, readHeldRollouts } from "../agents/codex/codex-processes.ts";
import { remoteServer } from "../agents/codex/codex-remote-server.ts";
import { reportedRollout } from "../agents/codex/codex-thread-owners.ts";
import { recentProcessTable } from "../agents/common/agent-processes.ts";
import { authorizedTranscript, unwrittenSession } from "../agents/common/transcript-store.ts";
import { agyStoreFromLocks, isAgyProcessName } from "../agents/agy/agy-store.ts";
import { heldPaths } from "../agents/agy/agy-presence.ts";
import { ConversationNotStarted } from "../agents/common/conversation-shared.ts";
import { processStartTicks } from "../agents/common/process-memory.ts";
import { isDshProcess, jobDsh, resolveDshTranscript } from "../agents/dsh/dsh.ts";
import { resolveGrokSession } from "../agents/grok/grok-store.ts";
import { verifiedAgyResume } from "../agents/agy/agy-resume-stream.ts";
import { defaultHermesHome, hermesBreadcrumbSession, hermesDbPath, hermesTerminal, isHermesProcess, processHermesHome } from "../agents/hermes/hermes.ts";
import { omoCrowded, omoHeldRecord, omoProcessIdentity, withOmoDescendants } from "../agents/omo/omo.ts";
import { ompHeldOpen, ompPaneRoute, ompRouteOwns, ompRouteStore, ompRouteTranscript } from "../agents/omp/omp.ts";
import { opencodeSessionOnScreen } from "../agents/opencode/opencode.ts";
import { piAskForm } from "../agents/pi/pi-ask-form.ts";
import { piTranscriptPath } from "../agents/pi/pi.ts";
import { viewerSelection } from "../approvals/codex-selection.ts";
import { launchFolder } from "../approvals/codex-server-wire.ts";
import { agentGet, type ProcessInfo } from "../herdr/client.ts";
import { optionValue } from "../herdr-core/codex-executable.ts";
import { processAlive, processStartIdentity } from "../platform/process-start.ts";
import { remember } from "../platform/remember.ts";
import { POSIX_SHELL_NAME } from "../platform/shell-quote.ts";
import { codexDisplayedThread } from "./codex-history-view.ts";
import { capabilities } from "../runtime/capabilities.ts";

/** The viewers whose app server was found on this PC, with the conversations of their home. */
const served = new Map<string, true>();
/**
 * They keep its address as long as they run, so one look is enough: a Mac lists
 * every socket for it, and Codex lets go of a lock now and then for a moment.
 */
async function servedHere(viewers: readonly { pid: number; argv?: string[] }[], home: string): Promise<boolean> {
  const born = viewers.map(({ pid }) => processStartIdentity(pid)), key = JSON.stringify([home, viewers.map(({ pid, argv }, at) => [pid, born[at], argv])]);
  if (served.has(key)) return true;
  const isHere = await remoteServer(viewers, home) === "here";
  // a number alone may be that of another one by the next look
  if (isHere && !born.includes(null)) remember(served, key, true, 256);
  return isHere;
}

/**
 * Only this terminal's foreground processes. Never pass the PID of a shared app-server
 * as if it identified a viewer. In particular, the daemon can run a hook for another TUI.
 */
async function rollout(info: ProcessInfo): Promise<Claim> {
  const { list } = await codexProcessesOf(info.pane_id, info);
  const first = list[0];
  if (!first || list.some(({ argv }) => argv?.includes("app-server"))) return;
  const home = (await paneProcessStore(first, defaultCodexHome()))?.home;
  if (!home) return;
  // The dedicated viewer publishes the selected thread, including after a fork,
  // independently of how many rollouts its server still has open.
  const remote = optionValue(first.argv ?? [], "--remote");
  if (remote?.startsWith("unix:///") && remote.endsWith("/view.sock")) {
    const dir = dirname(remote.slice("unix://".length));
    if (!launchFolder(dir)) return null;
    const choice = viewerSelection(dir);
    if (!choice) return null;
    const path = reportedRollout({ agent: "codex", source: "ovis:codex", kind: "id", value: choice.threadId }, home);
    // An unreadable selection or a switch while the index was read is no
    // reason to fall back to other threads loaded in the same daemon.
    if (viewerSelection(dir)?.selection !== choice.selection) return null;
    return path ?? (choice.fresh ? { begun: `${home}#${choice.threadId}` } : null);
  }
  const server = await ownServerRollout(list, home);
  if (server && server !== "unproven") return authorizedTranscript(server.path, home)?.identity === server.identity ? server.path : null;
  // A server that someone runs on this PC does not say which thread a viewer
  // shows, and any number of them may be on it, as on the daemon that all of a
  // home share: only the screen tells. One elsewhere has no records here.
  if (server || remote) return await servedHere(list, home) ? undefined : null;
  const { open, held, complete } = await readHeldRollouts(list, home);
  if (!open.size) return;
  const files = [...open].map((file) => { const found = authorizedTranscript(file, home); return found && held.get(file) === found.identity ? found.path : null; });
  if (!complete || files.includes(null)) return null;
  // after /new it keeps the rollout of before open as well, and those of its agents
  return files.length === 1 ? files[0]! : { among: files as string[] };
}

/** The process information the runtime already read, in the form used by the host. */
function foreground(pane: string, { folder, processes }: Running): ProcessInfo {
  return { pane_id: pane, foreground_processes: processes.map(({ pid, argv }) => ({ pid, argv, name: basename(argv[0] ?? ""), cwd: folder })) };
}

/** By its process, the conversation that a DeepSeek Harness had open last. */
const dshHad = new Map<string, string>();
/** It holds the lock of a conversation while something happens in it, and lets go after a while without: then the screen tells whether it is still in that one. */
async function dshLog(processes: Running["processes"]): Promise<Claim> {
  const front = processes.filter(({ argv }) => isDshProcess(argv)), all = front.length > 0 ? front : (await Promise.all(processes.map(({ pid }) => jobDsh(pid)))).flat();
  if (process.platform !== "linux" || all.length === 0) return;
  const key = all.map(({ pid }) => `${pid}:${processStartTicks(pid)}`).join();
  try {
    const { path } = await resolveDshTranscript({ foreground_processes: [...all] });
    if (dshHad.size > 200) dshHad.clear();
    dshHad.set(key, path);
    return await isDshReadable(path) ? path : null;
  } catch (error) {
    if (error instanceof ConversationNotStarted) return;
    const open = (await Promise.all(all.map(async ({ pid }) => Promise.all((await readdir(`/proc/${pid}/fd`)).map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")))))).flat();
    if (open.some((path) => basename(path) === "session.lock")) return null;
    const had = dshHad.get(key);
    return had && await isDshReadable(had) ? { among: [had] } : undefined;
  }
}

type Reader = (pane: string, running: Running, kind: Runtime["kind"], fresh: boolean) => Claim | Promise<Claim>;

const readers: Readonly<Record<string, Reader>> = {
  async agy(_, { processes }) {
    if (process.platform !== "linux") return;
    const jobs = processes.filter(({ argv }) => isAgyProcessName(basename(argv[0] ?? "")));
    const job = jobs[0];
    if (!job || !job.argv.slice(1).some(arg => /^(?:--conversation|--resume|-r)(?:=|$)/.test(arg))) return;
    if (jobs.length !== 1) return null;
    const verified = await verifiedAgyResume(job.pid, async old => agyStoreFromLocks(await heldPaths(old) ?? []));
    // Do not let terminal text override a failed resume check. Pin each
    // message to this visit even if the process is restarted on the same ID.
    return verified ? { path: verified.path, as: JSON.stringify([verified.path, verified.resume]) } : null;
  },
  omo: (_, { folder, processes }, _kind, fresh) => omoHeldRecord(folder, processes, undefined, !fresh),
  codex: (pane, running) => rollout(foreground(pane, running)),
  async claude(pane, running) {
    const { folder, processes } = running;
    // herdr-core names the first process of a job alone, and Windows the shell of the pane: its Claude is looked for behind that
    const all = await claudeProcesses(pane, { ...foreground(pane, running), shell_pid: processes[0]?.pid ?? null });
    if (all.length > 1) return null;
    const only = all[0];
    if (!only) return;
    const { pid, argv = [] } = only, home = userHome();
    const dir = await processClaudeConfigDir(pid, argv, home) || defaultClaudeConfigDir(home), project = await processClaudeProjectName(pid, argv, home);
    const at = (id: string, cwd = folder): string => join(dir, "projects", project ?? claudeProjectDir(cwd), `${id}.jsonl`);
    // The live session is already known. In the usual folder, only stat
    // that file. Do not read its tail or scan unrelated project directories.
    const written = async (id: string): Promise<string | null> => await ownedClaudeFile(at(id)).catch(() => false) ? at(id) : claudeTranscriptFile(home, id, [folder], dir, { selected: id }, undefined, project);
    const id = await claudeForegroundSession([only]), path = id && await written(id);
    if (path) return path;
    const note = await claudeProcessRecord(home, pid, dir), begun = id ? { begun: at(id, note?.cwd ?? folder) } : undefined;
    if (!note?.parkedJobId) return begun;
    // It moved to the background: the note stays on the one before, whatever its terminal shows since. That one holds all
    // that was said until the job writes something of its own.
    const moved = await claudeMovedSession(dir, pid, note);
    if (begun) return moved?.begun && await written(note.sessionId) || begun;
    const jobs = await claudeShownJobs(dir, pid, note.parkedJobId);
    if (jobs === null) return null;
    const shown = jobs?.map(({ sessionId }) => sessionId) ?? (moved ? [moved.session] : []);
    const found = await Promise.all([...shown.map(written), claudeTranscriptFile(home, note.sessionId, [folder], dir, null, undefined, project)].map((path) => path.catch(() => null)));
    const among = [...new Set(found.filter((path) => path !== null))];
    return among.length ? { among, moves: true } : null;
  },
  async pi(pane, running, _kind, fresh) {
    const session = await piTranscriptPath(pane, undefined, { processInfo: foreground(pane, running), confirmExtensionSession: fresh, allowFresh: true });
    if (session) return "path" in session ? session.path : { begun: session.unwritten.path };
    // what herdr reports of it was looked into and does not hold. Without a report there was nothing to look into
    return running.report ? null : undefined;
  },
  async omp(pane, running) {
    const route = await ompPaneRoute(pane, foreground(pane, running));
    if (route === "unproved") return null;
    if (!route) return;
    const active = await ompHeldOpen(route, capabilities().spawner === "core");
    const file = ompRouteTranscript(active, running.folder);
    if (file) {
      const checked = authorizedTranscript(file, active.layout.sessions);
      return checked && (!active.heldIdentityOf || checked.identity === active.heldIdentityOf(file)) ? checked.path : null;
    }
    const path = running.session, store = path && ompRouteStore(route, path);
    if (!path || !store) return;
    const empty = unwrittenSession(path, store);
    if (empty) return { begun: empty.path };
    const found = authorizedTranscript(path, store);
    return found && ompRouteOwns(route, found.path, running.folder) ? found.path : null;
  },
  async hermes(_, { folder, processes, report }) {
    const all = processes.filter(isHermesProcess);
    if (all.length > 1) return null;
    const only = all[0];
    if (!only) return;
    const terminal = hermesTerminal(only.pid);
    if (terminal?.startedAt == null) return;
    const home = await processHermesHome(only.pid, only.argv) ?? defaultHermesHome();
    const id = hermesBreadcrumbSession(home, terminal.id, folder, terminal.startedAt);
    if (id && report?.kind === "id" && report.value !== id) return null;
    if (id) return `${hermesDbPath(home)}#${id}`;
    return;
  },
  async grok(pane, running) {
    const found = await resolveGrokSession({ pane_id: pane, agent: "grok", agent_session: running.report ?? null });
    // the store of a version that writes it in another way leaves the terminal's text
    if (found) return found.grokDatabase && !isReadable(found.path) ? null : found.path;
    return;
  },
  "dsh-tui": (_, { processes }) => dshLog(processes),
  async opencode(pane, running) {
    // The core exposes the TUI's plugin report through the host. Its
    // "last seen" session, or just a title shared by several tabs, is a hint.
    const report = running.report ?? (capabilities().spawner === "core" ? (await agentGet(pane).catch(() => null))?.agent_session : null);
    const id = opencodeSessionOnScreen({ agent_session: report ?? null });
    return id ? opencodeRecord(running, id) : undefined;
  },
};

/**
 * An OmO of which no command in front tells. One that a launcher runs under a name of its own notes which conversation it has
 * open, with its process and since when that runs. On Windows herdr names the shell alone: OmO runs below that, and is the
 * pane's own unless another agent has started it.
 */
export const omoIn: Owner = async ({ folder, shell, processes }) => {
  const seen = { process_info: { shell_pid: shell, foreground_processes: processes.map(({ pid, argv }) => ({ pid, argv: [...argv] })) } };
  const all = (process.platform === "win32" ? withOmoDescendants(seen, await recentProcessTable(), processAlive) : seen)?.process_info?.foreground_processes ?? [];
  // most panes have only a shell there, which is none
  return all.some((one) => !POSIX_SHELL_NAME.test(basename(one.argv?.[0] ?? "")) && omoProcessIdentity(one, folder, userHome(), undefined, undefined, true)) ? "omo" : undefined;
};

/** What an extension of the agent asks in a form of its own. */
const forms: Readonly<Record<string, (pane: string) => Promise<Form | null>>> = { pi: piAskForm };

/** A missing reader leaves the decision to the program's own integration. */
export async function heldBy(agent: string, pane: string, running: Running, kind: Runtime["kind"], fresh: boolean): Promise<Claim> {
  if (!Object.hasOwn(readers, agent)) return undefined;
  // what stands there of the agent that ran before says nothing of this one
  const { report, ...rest } = running;
  return readers[agent]!(pane, report?.agent === agent ? running : rest, kind, fresh);
}

/** By agent, whether a command around it is among these processes, as herdr is told of one, that has the agent keep its conversations where one without it does. */
const wrappers: Readonly<Record<string, (processes: Running["processes"]) => Promise<boolean>>> = {
  async claude(processes) {
    // where two of them differ, or one of them hides itself, either may
    const around = await hintedClaudeSource(processes, { requireReadable: false }).catch(() => undefined);
    if (!around) return around === undefined;
    const [store, usual] = await Promise.all([claudeStoreOf(around.source, around.home), claudeStoreOf(null)]);
    return !store || store.place === usual?.place;
  },
};

/** A resumed AGY may read the same database while its former job is stopped with the presence lock. */
async function agyDisplay(own: Runtime, pane: string) {
  if (process.platform !== "linux" || own.elsewhere) return null;
  const owner = async () => (await own.running(pane)).processes.filter(({ argv }) => isAgyProcessName(basename(argv[0] ?? "")));
  const first = await owner();
  if (first.length !== 1 || !Number.isSafeInteger(first[0]!.pid) || first[0]!.pid <= 1) return null;
  const pid = first[0]!.pid;
  const read = () => resumedAgyRecord(pid, async (old) => agyStoreFromLocks(await heldPaths(old) ?? []), true);
  const before = await read();
  if (!before) return null;
  const current = await owner();
  if (current.length !== 1 || current[0]!.pid !== pid) return null;
  const after = await read();
  return after && after.started === before.started && after.prior === before.prior && after.path === before.path
    && after.ledgerIdentity && after.ledgerIdentity === before.ledgerIdentity
    ? { path: after.path, identity: after.ledgerIdentity, owner: `${pid}:${after.started}:${after.prior}`, closed: before.closed || after.closed } : null;
}

/** Make the host's process and store checks available to the reader of this pane only. */
export const proving = (own: Runtime): Runtime => ({
  ...own,
  async displayed(pane, agent, pid) {
    return agentOf(agent) === codex ? codexDisplayedThread(own.own?.(pane) ?? pane, pid) : undefined;
  },
  agyDisplay: (pane) => agyDisplay(own, pane),
  form: async (pane, agent) => Object.hasOwn(forms, agent) ? forms[agent]!(own.own?.(pane) ?? pane) : null,
  async running(pane) {
    const running = await own.running(pane);
    return {
      ...running,
      held: (agent = "omo", fresh = false) => heldBy(agent, own.own?.(pane) ?? pane, running, own.kind, fresh),
      crowded: () => omoCrowded(running.folder, running.processes),
      wrapped: async (agent) => Object.hasOwn(wrappers, agent) && await wrappers[agent]!(running.processes),
    };
  },
});
