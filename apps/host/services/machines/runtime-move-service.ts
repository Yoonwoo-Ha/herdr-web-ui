import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { HerdrRuntimeFacts, RuntimeName } from "../../../../packages/protocol/machines.ts";
import type { AgentSessionInfo, PaneInfo, PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MoveEndPreviousOffer, MoveEndPreviousResponse, MovePlan, MovePlanResponse, MovePrevious, MoveReopenResponse, MoveStatus, MoveStopAllOffer, MoveUnavailable } from "../../../../packages/protocol/runtime-move.ts";
import { agentLaunch } from "../../panes/agent-launch.ts";
import { beginPersonResume, storedSessionOfLaunch } from "../../panes/session-resume.ts";
import { freeAgentName } from "../../panes/agent-name.ts";
import { type agentPrompt, HerdrError, layoutSetSplitRatio, paneGet, paneProcessInfo, paneRead, paneRename, paneSplitForMove, sessionSnapshot, tabCreate, tabRename, workspaceCreate } from "../../herdr/client.ts";
import { ovisWriter, inputController } from "../../terminal/input-ledger.ts";
import { startCoreWire } from "../../herdr-core/core-wire.ts";
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { spawnHcConnect } from "../../herdr-core/hc-connect.ts";
import { coreStartEnv, terminalEnvFor, userTerminalEnv } from "../../herdr-core/terminal-env.ts";
import { findHc } from "../../herdr-core/discovery.ts";
import { hcEnv } from "../../herdr-core/runtime.ts";
import { coreEndpoint, CoreLockRefusal, takeCoreLock } from "../../herdr-core/core-lock.ts";
import { coreSocket } from "../../../../packages/hc/core-socket.ts";
import { LAYOUT_DOC } from "../../../../packages/hc/snapshot.ts";
import { importUnavailable, moveUnavailable, planMove, REOPEN_OR_STOP, storeResume, type MoveFacts } from "./runtime-move.ts";
import { MoveLockUnsafe, moveLockPath, takeMoveLock, type MoveLockHandle } from "./runtime-move-lock.ts";
import { interruptedStatus, listCore, reopenAgents, type CoreListing, type HerdrAt, type ReopenFacts } from "./runtime-move-reopen.ts";
import { runMove, type MoveDestination, type MoveSource } from "./runtime-move-run.ts";
import { archiveJournal, journalPath, journalStatus, ownMoveIds, settleJournal, switchedMove, takeJournalLock, type JournalKey, type JournalLock, type ShownJournal } from "./runtime-move-journal.ts";
import { endableShells, endShells, hcPreviousMoveCore, lookAtCore, previousMove, type CoreLook, type PreviousMoveCore, type ShellTarget } from "./runtime-move-previous.ts";
import type { SessionHistoryOptions } from "../../panes/session-history.ts";
import { MOVE_LABEL } from "../../herdr-core/core-wire-parts.ts";
import { agyFreshSession, resolveAgyStore } from "../../agents/agy/agy-store.ts";
import { paneRunsOmo } from "../../panes/transcript-paths.ts";
import { omoSessionForPane } from "../../agents/omo/omo.ts";

const WAIT_LOOK_MS = 2_000;
const FORCE_AFTER_MS = 3_000;

export interface MoveServiceOptions {
  stateDir: string;
  port: number;
  serving: () => RuntimeName;
  facts: () => HerdrRuntimeFacts | undefined;
  stores: SessionHistoryOptions;
  holdsPending: (paneId: string) => boolean;
  lane: InputLane;
  settleAfterTyping: (paneId: string) => Promise<void>;
  inputEmpty: (paneId: string, agent: string) => Promise<boolean | null>;
  switchRuntime: () => string | null;
  accepted: () => boolean;
  switching: () => boolean;
  lock: { path: string };
  /** the herdr socket this server serves, whole: recorded with each move, so only a server of it reopens what the move ended */
  herdrSocket: string;
  installer?: HcInstaller;
  stopDeps?: PaneStopDeps;
  previousCore?: PreviousMoveCore;
  /** where a move builds: herdr-core (coreDestination) unless a test gives another */
  destination?: (stateDir: string, id: string, core: string) => Promise<MoveDestination & { close: () => void }>;
  /** this server's herdr, as a move ends and starts its agents (herdrSource) unless a test gives another */
  source?: MoveSource;
  /** herdr at a socket a reopen checked: herdrAtSocket unless a test gives another */
  reopenAt?: (endpoint: string) => HerdrAt;
  /** how an interrupted move's core is listed: straight over its socket (listCore) unless a test gives another */
  coreListing?: CoreListing;
  importFrom?: ImportFrom;
}

/**
 * The desktop app's import. `source`: herdr's own socket as discovery finds it now (null while none is on the PC); a
 * start pins the one its plan was read from, with that herdr's move lock, for the wait and the run. `core`: the core this
 * server has held since its start (runtime.ts), the only one an import looks at or builds on; null, none, and no import.
 * herdr is only read: no message is held for its panes, nothing is typed into them, and nothing there is ended or started.
 */
export interface ImportFrom {
  source: () => string | null;
  core: () => string | null;
}

/** `read_only`: an import ends nothing in herdr */
export type StopRefusal = "not_waiting" | "not_running" | "changed" | "not_tried" | "own_server" | "own_group_unknown" | "not_local" | "read_only";

interface StopAllPane { pane_id: string; command: string; shell: number; group: number }

export interface PaneStopDeps {
  snapshot: () => Promise<SessionSnapshot>;
  processInfo: (paneId: string) => Promise<PaneProcessInfo | undefined>;
  /** `guard` is asked right before herdr writes the keys: false sends nothing */
  sendKeys: (paneId: string, keys: string[], guard: () => boolean) => Promise<void>;
  signalGroup: (group: number) => void;
  ownGroup: () => Promise<number | null>;
  terminalGroup: (shell: number) => Promise<number | null>;
}

export interface HcInstaller {
  offer: () => { version: string } | null;
  install: () => Promise<void>;
}

export interface MoveService {
  read: () => Promise<MovePlanResponse>;
  start: (revision: string) => Promise<"plan_changed" | "unavailable" | "already_moving" | "locked" | { lock_unsafe: string } | "runtime_switching" | "previous_move_running" | "previous_move_unknown" | "core_served" | "core_not_held" | null>;
  /** The shells of this server's earlier moves a confirm may end (a plain shell in front), under a token for exactly those. */
  prepareEndPrevious: () => Promise<"unavailable" | "already_moving" | "runtime_switching" | "previous_move_unknown" | "nothing_to_end" | MoveEndPreviousOffer>;
  /**
   * Ends the shells the token was given for (endShells in runtime-move-previous.ts): under the move's lock, never while
   * a move waits or runs, and refused (`changed`) once they are no longer the ones shown.
   */
  endPrevious: (token: string) => Promise<"no_offer" | "unavailable" | "already_moving" | "locked" | { lock_unsafe: string } | "runtime_switching" | "changed" | MoveEndPreviousResponse>;
  /**
   * Reopens in herdr the agents `panes` of the interrupted move `move` as shown (runtime-move-reopen.ts reopenAgents), under
   * this herdr session's move lock and the journal's lock: `changed` once that move or those agents are no longer offered,
   * `not_owner` for a move made from another herdr socket or while this server does not serve herdr, `no_offer` while no
   * move is interrupted.
   */
  reopen: (move: string, panes: readonly string[]) => Promise<"no_offer" | "already_moving" | "locked" | { lock_unsafe: string } | "changed" | "not_owner" | MoveReopenResponse>;
  /** ends a wait, or sets aside the interrupted result whose journal id is `move` (any other id changes nothing) */
  cancel: (move?: string) => void;
  /**
   * Ends the command a shell pane runs while the move waits, as the person would: Ctrl+C in the pane's
   * input lane, or with `force`, only after that Ctrl+C left the same command running FORCE_AFTER_MS,
   * SIGTERM to the pane's foreground process group. `command`, when given, is the one the person was
   * shown: another one running there now is not ended (`changed`); so is another shell or group than
   * `expected` (End all's confirmed list).
   */
  stopPane: (paneId: string, force: boolean, command?: string, expected?: { shell: number; group: number }) => Promise<StopRefusal | null>;
  /** End all and move now, asked: the running commands it would end, under a token for exactly that list */
  prepareStopAll: () => Promise<"not_waiting" | "read_only" | MoveStopAllOffer>;
  /** End all and move now, confirmed: Ctrl+C to each, only while the list is the one the token was given for */
  stopAll: (token: string) => Promise<"no_offer" | StopRefusal | null>;
  install: () => Promise<"unavailable" | "installing" | null>;
  busy: () => boolean;
  stop: () => void;
}

export type InputLane = <T>(paneId: string, task: () => T | Promise<T>) => Promise<T>;

/** A pane as a move reads it: its agent and whether its shell is in front, at `socket` (none: the herdr this server serves). */
async function paneNow(read: (paneId: string) => Promise<Pick<PaneInfo, "agent" | "agent_status" | "agent_session">>, paneId: string, socket?: string): ReturnType<MoveSource["pane"]> {
  try {
    const pane = await read(paneId);
    const info = await paneProcessInfo(paneId, socket).catch(() => undefined);
    const shellInFront = info?.shell_pid == null || info.foreground_process_group_id == null ? null : info.foreground_process_group_id === info.shell_pid;
    return { agent: pane.agent ?? null, status: pane.agent_status, session: pane.agent_session?.value ?? null, shellInFront };
  } catch { return null; }
}

/** herdr at `socket`, every read and start of a reopen naming it (runtime-move-reopen.ts herdrOf). */
export function herdrAtSocket(socket: string): HerdrAt {
  return {
    panes: async () => (await sessionSnapshot(socket)).panes,
    source: {
      pane: (paneId) => paneNow((id) => paneGet(id, socket), paneId, socket),
      start: async (paneId, argv) => {
        const started = await agentLaunch(paneId, { kind: argv[0]!, args: argv.slice(1) }, undefined, undefined, { socket });
        if (!started.agent_started) throw new HerdrError(started.error.code, started.error.message);
      },
    },
  };
}

type Pane = SessionSnapshot["panes"][number];

/**
 * Where the move reads what herdr does not tell it: an Agy's conversation and whether it holds none, whether a pane
 * runs OmO, and OmO's session (its file, or the id it holds with nothing written yet: omo.ts omoSessionForPane).
 */
export interface AgentReaders {
  agyStore: (pane: Pane) => Promise<{ session: string | null } | null>;
  /** whether the pane's Agy is proven to have started on no conversation and to hold none yet (agyFreshSession) */
  agyFresh: (pane: Pane) => Promise<boolean>;
  runsOmo: (paneId: string) => Promise<boolean>;
  omoSessionOf: (paneId: string, cwd: string, panes: SessionSnapshot["panes"]) => Promise<{ path: string | null; pending: string | null }>;
}

const agentReaders: AgentReaders = {
  agyStore: resolveAgyStore,
  agyFresh: async (pane) => (await agyFreshSession(pane, (await paneRead({ paneId: pane.pane_id, source: "detection", format: "text" })).text)) !== null,
  runsOmo: (paneId) => paneRunsOmo(paneId),
  // held only: a transcript the chat may guess for the pane (by time, by its start arguments) is no session the move may
  // end and reopen; it reads as no file, and with no pending session either, as a session unread
  omoSessionOf: (paneId, cwd, panes) => omoSessionForPane(paneId, cwd, panes, undefined, true),
};

/**
 * A conversation a pane holds that could not be read: there is no id to reopen it by, so the move stops for it
 * (verdictOf, REOPEN_OR_STOP), and a pane planned with none that reads like this by its exit is not ended (sendExit).
 */
const unreadSession = (agent: string): AgentSessionInfo => ({ source: `ovis:${agent}`, agent, kind: "id", value: "" });

/** The first line of a session file, read in bounded chunks: its header, never the transcript behind it. */
function firstLine(path: string, limit = 4096): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(limit);
    let length = 0;
    while (length < limit) {
      const read = readSync(fd, buffer, length, Math.min(1024, limit - length), length);
      if (read === 0) break;
      const end = buffer.subarray(length, length + read).indexOf(0x0a);
      length += read;
      if (end >= 0) return buffer.subarray(0, length - read + end).toString("utf8");
    }
    return buffer.subarray(0, length).toString("utf8");
  } finally { closeSync(fd); }
}

/**
 * herdr names an OmO pane `pi` (or the agent of a child it runs) and keeps no conversation for it, as OmO's own report
 * of its session does not reach herdr. The move reads both from the pane's OmO itself, as the chat does (omo.ts
 * omoSessionForPane): the session file's header names its id. Undefined when the pane runs no OmO; null only where it
 * holds a session with nothing written yet (`pending`), a conversation with nothing in it: any lookup that fails, finds
 * no file nor such a session (several OmOs sharing a folder), or reads no header is a session unread, never none.
 */
async function omoSession(paneId: string, cwd: string | null | undefined, panes: SessionSnapshot["panes"], readers: AgentReaders): Promise<AgentSessionInfo | null | undefined> {
  if (!(await readers.runsOmo(paneId).catch(() => false))) return undefined;
  if (!cwd) return unreadSession("omo");
  const found = await readers.omoSessionOf(paneId, cwd, panes).catch(() => null);
  if (found === null) return unreadSession("omo");
  if (found.path === null) return found.pending !== null ? null : unreadSession("omo");
  try {
    const head = JSON.parse(firstLine(found.path)) as { type?: unknown; id?: unknown };
    return head.type === "session" && typeof head.id === "string" && head.id ? { source: "ovis:omo", agent: "omo", kind: "id", value: head.id } : unreadSession("omo");
  } catch { return unreadSession("omo"); }
}

/**
 * An Agy started on a conversation (`agy --conversation <id>`) tells herdr that conversation only at its next turn:
 * until then the pane names none, and the move would start it new. Its own store names it (agy-store.ts). A store not
 * read is no proof of none: only an Agy shown to have started on no conversation and to hold none is taken for one.
 */
async function agySession(pane: Pane, readers: AgentReaders): Promise<AgentSessionInfo | null> {
  if (pane.agent !== "agy" || pane.agent_session) return pane.agent_session ?? null;
  const own = await readers.agyStore(pane).catch(() => null);
  if (own?.session) return { source: "ovis:agy", agent: "agy", kind: "id", value: own.session };
  return (await readers.agyFresh(pane).catch(() => false)) ? null : unreadSession("agy");
}

/**
 * The snapshot with each OmO pane named `omo` and bound to its own session (omoSession), and each Agy that herdr names
 * no conversation for bound to the one its store names (agySession).
 */
export async function withAgentSessions(snapshot: SessionSnapshot, readers: AgentReaders = agentReaders): Promise<SessionSnapshot> {
  const omo = new Map<string, AgentSessionInfo | null>();
  const agy = new Map<string, AgentSessionInfo>();
  await Promise.all(snapshot.panes.map(async (pane) => {
    const own = await omoSession(pane.pane_id, pane.cwd, snapshot.panes, readers);
    if (own !== undefined) { omo.set(pane.pane_id, own); return; }
    if (pane.agent !== "agy" || pane.agent_session) return;
    const session = await agySession(pane, readers);
    if (session) agy.set(pane.pane_id, session);
  }));
  if (omo.size === 0 && agy.size === 0) return snapshot;
  return {
    ...snapshot,
    panes: snapshot.panes.map((pane) => omo.has(pane.pane_id) ? { ...pane, agent: "omo", agent_session: omo.get(pane.pane_id) ?? null }
      : agy.has(pane.pane_id) ? { ...pane, agent_session: agy.get(pane.pane_id)! } : pane),
    agents: snapshot.agents.map((agent) => omo.has(agent.pane_id) ? { ...agent, agent: "omo" } : agent),
  };
}

/**
 * paneGet with an OmO or Agy bound as withAgentSessions does: what the plan read is what each step checks. The pane is
 * read after every lookup (whether it runs OmO, its session file, an Agy's store), so the status a step checks
 * (sendExit's idle check) is the pane as it is at the end of the read, not before a lookup's wait; and a session found
 * stands only while the pane still names the agent and folder it was looked up for.
 */
export async function sessionAwarePane(paneId: string, get: typeof paneGet = paneGet, readers: AgentReaders = agentReaders,
  panes: () => Promise<SessionSnapshot["panes"]> = async () => (await sessionSnapshot()).panes): Promise<Pick<PaneInfo, "agent" | "agent_status" | "agent_session">> {
  const runsOmo = await readers.runsOmo(paneId).catch(() => false);
  const before = await get(paneId);
  let omo: AgentSessionInfo | null | undefined;
  let agy: AgentSessionInfo | null = null;
  // the panes are read only for a pane that runs OmO (its session file is told by them)
  if (runsOmo) omo = await omoSession(paneId, before.cwd, await panes(), readers);
  else if (before.agent === "agy" && !before.agent_session) agy = await agySession(before, readers);
  else return before;
  const now = await get(paneId);
  const same = now.agent === before.agent && now.cwd === before.cwd;
  // a pane that changed under the lookup holds a session unread, which no step takes for none (sendExit holds a fresh
  // plan and a resumed one alike); it is still named omo only while herdr names the agent it did before
  if (omo !== undefined) return { ...now, ...(now.agent === before.agent ? { agent: "omo" } : {}), agent_session: same ? omo : unreadSession("omo") };
  // the folder and agent outrank what herdr names by now: a conversation named in another folder is no proof of the one planned
  return { ...now, agent_session: same ? now.agent_session ?? agy : unreadSession("agy") };
}

/**
 * Types `text` into the pane and presses Enter, each refused once `guard` says no; `pasted` is told once the text is in,
 * so a later failure is known to have left it in the box.
 */
async function typeLine(paneId: string, text: string, guard: () => boolean, pasted: () => void = () => {}): Promise<void> {
  await inputController.sendText(ovisWriter("agent"), paneId, text, { guard });
  pasted();
  await inputController.sendKeys(ovisWriter("agent"), paneId, ["enter"], { guard });
}

/** OmO's exit pasted into its box and its Enter not pressed: written, so no "nothing was typed" answer stands for it */
class PartlyTyped extends Error {}

export function herdrSource(
  holdsPending: (paneId: string) => boolean,
  inputEmpty: MoveSource["inputEmpty"],
  lane: InputLane,
  prompt: typeof agentPrompt = (target, text, _socketPath, guard) => inputController.promptAgent(ovisWriter("agent"), target, text, guard),
  read: (paneId: string) => Promise<Pick<PaneInfo, "agent" | "agent_status" | "agent_session">> = (paneId) => sessionAwarePane(paneId),
  type: typeof typeLine = typeLine,
): MoveSource {
  return {
    pane: (paneId) => paneNow(read, paneId),
    holdsPending,
    inputEmpty,
    // in the pane's input lane, behind anything typed or sent through Ovis before it and ahead of anything
    // after. There the input box is read again, then the agent last of all (its status is what the lane
    // wait leaves stale), and the queue is asked once more at herdr's write. Still typed into: work or a
    // draft that starts between those reads and herdr's Enter, 300 ms after its paste, from outside the
    // lane (the terminal, herdr's own clients); herdr has no call that types only
    // into an idle agent with an empty box
    sendExit: (paneId, agent, session, command) => lane(paneId, async () => {
      if (holdsPending(paneId)) return "agent_busy";
      if (await inputEmpty(paneId, agent) !== true) return "input_left";
      const now = await read(paneId).catch(() => null);
      if (now == null || now.agent !== agent || (now.agent_status !== "idle" && now.agent_status !== "done")) return "agent_busy";
      if (session !== null && now.agent_session?.value !== session) return "plan_changed";
      // planned with no conversation: one the pane holds by now, or one that cannot be read, would be lost by its end
      if (session === null && REOPEN_OR_STOP.has(agent) && now.agent_session) return "plan_changed";
      try {
        // herdr's agent.prompt refuses an OmO pane ("no longer the pane foreground process": herdr names it pi, its
        // process is omo), so OmO's exit is typed into the box read empty above, then Enter. Once the text is in, a failed
        // Enter is no refusal: the exit sits in the box, and the move must count the pane as written to
        if (agent === "omo") {
          let pasted = false;
          await type(paneId, command, () => !holdsPending(paneId), () => { pasted = true; }).catch((error: unknown) => {
            if (!pasted) throw error;
            throw new PartlyTyped(`OmO's exit was typed, its Enter not pressed: ${error instanceof Error ? error.message : String(error)}`);
          });
        } else await prompt(paneId, command, undefined, () => !holdsPending(paneId));
      } catch (error) {
        if (!(error instanceof HerdrError)) throw error;
        // nothing was typed only when this side sent nothing (the guard refused, herdr was never
        // reached) or herdr itself answered that it refused; any other error may follow the keys
        if (!error.fromReply && error.code === "cancelled") return "agent_busy";
        if (!error.fromReply && error.code === "connect_failed") return `failed: ${error.message}` as const;
        if (error.fromReply && error.code === "agent_blocked") return "agent_busy";
        if (error.fromReply && (error.code === "agent_not_found" || error.code === "agent_not_ready")) return "plan_changed";
        throw error;
      }
      return "sent";
    }),
    runsConversation: async (agent, session) => (await withAgentSessions(await sessionSnapshot())).panes.some((pane) => pane.agent === agent && pane.agent_session?.value === session),
    start: async (paneId, argv) => {
      const started = await agentLaunch(paneId, { kind: argv[0]!, args: argv.slice(1) });
      // its code says whether herdr refused it or its answer was lost (runtime-move-reopen.ts REFUSED)
      if (!started.agent_started) throw new HerdrError(started.error.code, started.error.message);
    },
  };
}

/**
 * Where a move builds: the herdr-core at `core`, the one the move reserved. Every `hc connect` of it, reconnects
 * included, runs with HC_SOCKET=`core`, so the copies start where the journal records them, whatever hc's settings say
 * by then.
 */
export async function coreDestination(stateDir: string, id: string, core: string): Promise<MoveDestination & { close: () => void }> {
  const env = { ...(hcEnv() ?? process.env), HC_SOCKET: core };
  const [found, terminalEnv] = await Promise.all([findHc(), userTerminalEnv(env)]);
  if (found === null) throw new Error("no herdr-core found");
  const hc = new HcConnection(() => spawnHcConnect(found.bin, coreStartEnv(env, terminalEnv)));
  // the address the move's calls name (apps/host/herdr/wire.ts): served in this process, nothing listens there
  const socket = join(stateDir, `move-${id.slice(0, 8)}.sock`);
  const wire = startCoreWire(hc, socket, undefined, { terminalEnv: terminalEnvFor(hc, terminalEnv, env) });
  return {
    appArranged: async () => { const doc = await hc.call("doc.get", { name: LAYOUT_DOC }); return doc.value !== null && doc.value !== undefined; },
    createWorkspace: async (move, cwd, name) => {
      // a pane whose folder is gone starts home: never in another pane's folder, which hc would hand down
      const made = await workspaceCreate({ cwd: cwd ?? homedir(), label: name, move }, socket);
      return { workspaceId: made.workspace.workspace_id, tabId: made.tab.tab_id, paneId: made.root_pane.pane_id };
    },
    createTab: async (move, workspaceId, cwd, name) => {
      const made = await tabCreate({ workspaceId, cwd: cwd ?? homedir(), label: name, move }, socket);
      return { tabId: made.tab.tab_id, paneId: made.root_pane.pane_id };
    },
    renameTab: (tabId, name) => tabRename(tabId, name, socket),
    split: async (move, paneId, direction, cwd) => (await paneSplitForMove(paneId, direction, { cwd: cwd ?? homedir(), move }, socket)).pane_id,
    setRatio: (tabId, path, ratio) => layoutSetSplitRatio(tabId, path, ratio, socket),
    renamePane: (paneId, name) => paneRename(paneId, name, socket),
    start: async (paneId, argv) => {
      // a shell started a moment ago may not be up yet (`agent_pane_busy`), as agent-launch.ts waits for it
      const [kind, ...plain] = argv;
      if (kind === undefined) throw new Error("The move has no agent to start.");
      const session = storedSessionOfLaunch(kind, plain);
      const resume = session ? await beginPersonResume(kind, session, () => sessionSnapshot(socket)) : null;
      if (resume && "error" in resume) throw new HerdrError(resume.error.code, resume.error.message);
      try {
        for (const deadline = Date.now() + 10_000; ;) {
          const names = (await sessionSnapshot(socket)).agents.map((agent) => agent.name);
          try {
            await inputController.startAgent(ovisWriter("agent"), { name: freeAgentName(kind, names), kind, paneId, args: plain, timeoutMs: 60_000 }, socket);
            return;
          } catch (error) {
            if (!(error instanceof HerdrError && error.code === "agent_pane_busy" && Date.now() < deadline)) {
              throw error;
            }
            await Bun.sleep(250);
          }
        }
      } finally { resume?.lock[Symbol.dispose](); }
    },
    confirmResumed: async (paneId, sessionId) => {
      // the process naming the conversation in its arguments, the same one still up 3 s later: an agent that
      // refuses an id (gone, another store) quits within that once it has come up
      let seen: { pid: number; at: number } | null = null;
      for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
        const info = await paneProcessInfo(paneId, socket).catch(() => undefined);
        const runs = info?.foreground_processes?.find((entry) => (entry.argv ?? []).includes(sessionId));
        if (!runs) {
          if (seen !== null) return false;
        } else if (seen === null || seen.pid !== runs.pid) {
          seen = { pid: runs.pid, at: Date.now() };
        } else if (Date.now() - seen.at >= 3_000) {
          return true;
        }
        await Bun.sleep(250);
      }
      return false;
    },
    endMove: async (move) => {
      // a killed terminal may take a moment to be listed as finished: look again until none is live
      for (const deadline = Date.now() + 10_000; ;) {
        const { terminals } = await hc.call("terminal.list", { labels: { [MOVE_LABEL]: move }, all: true });
        const live = terminals.filter((terminal) => terminal.state === "live");
        if (live.length === 0) return;
        if (Date.now() > deadline) throw new Error("terminals of the move are still running on herdr-core");
        await Promise.all(live.map((terminal) => hc.call("terminal.kill", { terminal: terminal.address }).catch(() => undefined)));
        await Bun.sleep(200);
      }
    },
    close: () => { void wire.stop(); hc.close(); },
  };
}

/**
 * The herdr-core a move builds on and switches to, held for this server (its lock, core-lock.ts): its release, or why it
 * cannot be held (another Ovis serves it, or its lock cannot be taken at all). Held from go() on, no other server can
 * start on that core while the move ends agents here and builds there, nor before the server the switch starts takes
 * it as this one ends.
 */
function reserveCore(): { release: () => void; core: string } | { refused: string } {
  let endpoint: ReturnType<typeof coreEndpoint>;
  let release: (() => void) | null;
  try {
    endpoint = coreEndpoint(coreSocket({ env: hcEnv() ?? process.env }).path);
    release = takeCoreLock(endpoint);
  } catch (error) {
    if (error instanceof CoreLockRefusal) return { refused: error.message };
    throw error;
  }
  if (release === null) return { refused: `Another Ovis already serves this herdr-core (${endpoint.path}): close it, or open that one, then move` };
  return { release, core: endpoint.path };
}

/** Whether another Ovis serves the core at `core` now: its lock is held (taken and let go of at once when it is free). */
function coreServedByAnother(core: string): boolean {
  try {
    const release = takeCoreLock(coreEndpoint(core));
    release?.();
    return release === null;
  } catch { return false; }
}

/** This server's own process group where the system tells it (Linux /proc), else null. */
function procGroup(): number | null {
  try {
    // after the command name's closing parenthesis: state, ppid, pgrp
    const group = Number(readFileSync("/proc/self/stat", "utf8").replace(/^.*\) /s, "").split(" ")[2]);
    return Number.isSafeInteger(group) && group > 0 ? group : null;
  } catch { return null; }
}

/** A process's group as `ps` reports it (macOS has no /proc), or null when ps cannot tell. */
export async function psProcessGroup(pid: number): Promise<number | null> {
  try {
    const ps = Bun.spawn(["ps", "-o", "pgid=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
    const group = Number(out.trim());
    return code === 0 && Number.isSafeInteger(group) && group > 0 ? group : null;
  } catch { return null; }
}

let knownOwnGroup: number | null = null;
async function ownGroup(): Promise<number | null> {
  knownOwnGroup ??= procGroup() ?? await psProcessGroup(process.pid);
  return knownOwnGroup;
}

/**
 * `socket`: herdr's, for the desktop app's import, which reads its panes from there; undefined, the runtime this server
 * serves. Stop keys go only to this server's runtime (an import is read-only: its stops answer `read_only` before any
 * key), as the server's own write, told to its ledger.
 */
const herdrStopDeps = (socket: () => string | undefined): PaneStopDeps => ({
  snapshot: () => sessionSnapshot(socket()),
  processInfo: async (paneId) => { try { return await paneProcessInfo(paneId, socket()); } catch { return undefined; } },
  sendKeys: (paneId, keys, guard) => inputController.sendKeys(ovisWriter("agent"), paneId, keys, { guard }),
  signalGroup: (group) => {
    try { process.kill(-group, "SIGTERM"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  },
  ownGroup,
  terminalGroup,
});

function commandName(info: PaneProcessInfo | undefined, front: { shell: number }): string {
  return info?.foreground_processes?.find((entry) => entry.pid !== front.shell)?.name ?? "?";
}

export async function terminalGroup(shell: number): Promise<number | null> {
  try {
    // after the command name's closing parenthesis: state, ppid, pgrp, session, tty_nr, tpgid
    const group = Number(readFileSync(`/proc/${shell}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[5]);
    return Number.isSafeInteger(group) && group > 0 ? group : null;
  } catch { /* no /proc (macOS), or no such process: ask ps */ }
  try {
    const ps = Bun.spawn(["ps", "-o", "tpgid=", "-p", String(shell)], { stdout: "pipe", stderr: "ignore" });
    const [out, code] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
    const group = Number(out.trim());
    return code === 0 && Number.isSafeInteger(group) && group > 0 ? group : null;
  } catch { return null; }
}

function commandGroup(info: PaneProcessInfo | undefined): { shell: number; group: number } | null {
  const shell = info?.shell_pid;
  const group = info?.foreground_process_group_id;
  if (shell == null || group == null || group === shell || group <= 1) return null;
  return { shell, group };
}

export function moveService(given: MoveServiceOptions): MoveService {
  const importFrom = given.importFrom;
  const importing = importFrom !== undefined;
  /**
   * herdr's socket where it really is, behind any link in its path (a linked config folder): the one identity a plan's
   * reads, its revision and its lock name. A link that later leads elsewhere leads to another herdr session.
   */
  const identityOf = (socket: string): string => realpathSync(socket);
  /** the import's herdr (its real path), pinned with its lock from a start through the wait and the run: discovery is never followed meanwhile */
  let pinned: string | null = null;
  /** herdr's socket for the import: the pinned one, else where discovery finds it now; refused while none is on the PC */
  const herdrAt = (): string | undefined => {
    if (importFrom === undefined) return undefined;
    if (pinned !== null) return pinned;
    const socket = importFrom.source();
    if (socket === null) throw new HerdrError("connect_failed", "herdr is not running on this PC");
    try { return identityOf(socket); } catch { throw new HerdrError("connect_failed", "herdr's socket is gone from this PC"); }
  };
  /**
   * discovery now finds the import's herdr elsewhere than the one pinned. None found, or one whose path cannot be
   * resolved, is herdr gone, not moved: the wait ends as unavailable instead
   */
  const sourceMoved = (): boolean => {
    if (importFrom === undefined || pinned === null) return false;
    const socket = importFrom.source();
    if (socket === null) return false;
    try { return identityOf(socket) !== pinned; } catch { return false; }
  };
  // herdr's panes are not this server's: it holds no message for them, and an input box it cannot read is never empty,
  // so every agent there waits for the person
  const options: MoveServiceOptions = importing ? { ...given, holdsPending: () => false, inputEmpty: async () => null } : given;
  // the app may come back on another port; its state folder and core stay
  const key: JournalKey = importing ? "import" : options.port;
  const unavailable = (): MoveUnavailable | null => importFrom !== undefined ? importUnavailable(importFrom.source()) : moveUnavailable(options.serving(), options.facts());
  /** an import waits on the move lock of the herdr it pinned, the one an Ovis serving that herdr moves under */
  const lockPath = (): string => pinned === null ? options.lock.path : moveLockPath(pinned);
  /** the core a move builds on: an import's is the one this server has held since its start (hc's settings are never read again), or none */
  const reserve = (): { release: () => void; core: string } | { refused: string } => {
    if (importFrom === undefined) return reserveCore();
    const core = importFrom.core();
    return core === null ? { refused: "core_not_held" } : { release: () => {}, core };
  };
  /** the journal the status was shown from, which setting it aside must still find there; null where none */
  let shown: ShownJournal | null = null;
  /**
   * the result shown from a journal another writer held, or one no longer on disk, which the next read settles again: only
   * while that very result is the state, never over a wait or move this server started since
   */
  let pendingFor: MoveStatus | null = null;
  const settle = (): MoveStatus => {
    pendingFor = null;
    shown = null;
    if (options.serving() === "herdr-core" && !options.accepted() && switchedMove(options.stateDir, key)) return { state: "moving", step: "switching", done: 0, total: 1 };
    const settled = settleJournal(options.stateDir, key, options.serving(), coreServedByAnother);
    switch (settled.kind) {
      case "none": return { state: "idle" };
      // kept as it is and shown as a result: a new move sets it aside, never deleted
      case "unreadable": shown = { id: null, state: "unreadable" }; return { state: "interrupted", reason: "journal_unreadable", left: [] };
      case "pending": pendingFor = settled.status; shown = settled.shown; return settled.status;
      case "move": {
        const { journal } = settled;
        if (journal) shown = { id: journal.id, state: journal.state };
        return journalStatus(journal) ?? { state: "idle" };
      }
    }
  };
  let status: MoveStatus = settle();
  /** the herdr socket this server serves, resolved to its real path: null when it cannot be, and then it owns no move */
  const sourceEndpoint = (): string | null => { try { return realpathSync(resolve(options.herdrSocket)); } catch { return null; } };
  /** the core a move that asked to switch holds until this process ends: the server the switch starts takes it then */
  let keptCore: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let starting = false;
  let ending = false;
  let stopped = false;
  let generation = 0;
  let confirmed: MovePlan | null = null;
  const tries = new Map<string, { shell: number; group: number; at: number }>();
  const deps = options.stopDeps ?? herdrStopDeps(herdrAt);
  const facts: MoveFacts = {
    findResume: storeResume(options.stores),
    processInfo: deps.processInfo,
    inputEmpty: options.inputEmpty,
    holdsPending: options.holdsPending,
  };
  const plan = async (): Promise<MovePlan> => {
    const at = herdrAt();
    // one plan reads one herdr: its snapshot and every pane's process at the address taken for it, never looked up again
    const reads = at === undefined || options.stopDeps !== undefined ? deps : herdrStopDeps(() => at);
    const current = await planMove(await withAgentSessions(await reads.snapshot()), { ...facts, processInfo: reads.processInfo });
    // an import's plan names the herdr it was read from: the same panes read from another herdr are another plan
    return at === undefined ? current : { ...current, revision: Bun.hash(`${current.revision}\0${at}`).toString(36) };
  };
  const source = options.source ?? herdrSource(options.holdsPending, options.inputEmpty, options.lane);
  const reopenFacts: ReopenFacts = { owner: () => options.serving() === "herdr" ? sourceEndpoint() : null, listing: options.coreListing ?? listCore, at: options.reopenAt ?? herdrAtSocket };
  const earlier = options.previousCore ?? hcPreviousMoveCore();
  const build = options.destination ?? coreDestination;
  let unasked: string | null = null;
  /** What earlier moves left on herdr-core. One that could not be asked is not known, and holds every move back. */
  /** `at`: the core a move reserved, looked at as it is; none, the one hc's settings name now */
  const lookAtEarlier = async (at?: string): Promise<CoreLook> => {
    const look = await lookAtCore(earlier, at);
    if (look.state === "unknown" && look.why !== unasked) console.warn(`Ovis: herdr-core could not be asked for an earlier move's terminals, so no move starts until it can be: ${look.why}`);
    unasked = look.state === "unknown" ? look.why : null;
    return look;
  };
  const refusalOf = (look: CoreLook): "previous_move_running" | "previous_move_unknown" | null => look.state === "left" ? "previous_move_running" : look.state === "unknown" ? "previous_move_unknown" : null;
  const ownMoves = (): Set<string> => ownMoveIds(options.stateDir, key);
  /** the shells End was confirmed for: one offer at a time, used once */
  let endOffer: { token: string; targets: ShellTarget[] } | null = null;
  let held: MoveLockHandle | null = null;
  const release = (): void => { const handle = held; held = null; pinned = null; handle?.release(); };
  const go = async (current: MovePlan): Promise<void> => {
    running = true;
    const id = randomUUID();
    // this attempt: the wait it came from and the lock it holds. A cancel or a stop while it awaits moves the generation
    // on and lets go of that lock; then it says and does nothing more, and never works without the lock it checked
    const attempt = generation;
    const lock = held;
    const abandoned = (): boolean => stopped || attempt !== generation || lock === null || held !== lock;
    let destination: Awaited<ReturnType<typeof build>> | null = null;
    let reserved: (() => void) | null = null;
    try {
      // under the move's lock, before its first wait, any agent ended or anything built: the core is held from here on,
      // and refused when another Ovis took it since the move was asked for
      const reservation = reserve();
      if ("refused" in reservation) { status = { state: "rolled_back", reason: importing ? reservation.refused : `failed: ${reservation.refused}`, left: [] }; return; }
      reserved = reservation.release;
      const core = reservation.core;
      if (!(await lock?.holds())) { if (!abandoned()) status = { state: "rolled_back", reason: "locked", left: [] }; return; }
      if (abandoned()) return;
      // under the lock, before any agent is ended or anything built: the start's look may be old, a wait's older,
      // and another server may have built its copy there since. On the core it reserved, not the one the settings name now
      const refused = refusalOf(await lookAtEarlier(core));
      if (abandoned()) return;
      if (refused !== null) { status = { state: "rolled_back", reason: refused, left: [] }; return; }
      status = { state: "moving", step: "ending_agents", done: 0, total: 0 };
      destination = await build(options.stateDir, id, core);
      if (abandoned()) return;
      if (options.switching()) { status = { state: "rolled_back", reason: "runtime_switching", left: [] }; return; }
      const now = await plan();
      if (abandoned()) return;
      if (now.revision !== current.revision) { status = { state: "rolled_back", reason: "plan_changed", left: [] }; return; }
      if (sourceMoved()) { status = { state: "rolled_back", reason: "source_changed", left: [] }; return; }
      const from = sourceEndpoint();
      // an import acts on nothing in herdr: no source to type into or start agents in
      const journal = await runMove(options.stateDir, key, id, current, importing ? null : source, destination, {
        ...importing ? {} : { switchRuntime: options.switchRuntime },
        onStep: (step) => { status = step; },
        core,
        // an import ends nothing in herdr, so it names no source a reopen could act on
        ...(importing || from === null ? {} : { source: from }),
      });
      // the switch was asked for: the core stays this server's until it ends and the next server takes it
      if (journal.state === "committed") { keptCore = reserved; reserved = null; }
      status = journalStatus(journal) ?? { state: "idle" };
      shown = { id: journal.id, state: journal.state };
    } catch (error) {
      // another move's journal at its name, or another writer holding it: that one is read and settled, never a result
      // with nothing shown
      const taken = error instanceof Error && (error.message === "journal_taken" || error.message === "journal_busy");
      if (!abandoned()) status = taken ? settle() : { state: "rolled_back", reason: `failed: ${error instanceof Error ? error.message : String(error)}`, left: [] };
    } finally {
      reserved?.();
      destination?.close();
      running = false;
      // a cancel let go of this attempt's lock already, and another attempt may hold one since
      if (held === lock) release();
    }
  };
  /** the plan a wait dropped for a moved herdr was confirmed on: told with that result until a new start, never one read from the moved herdr */
  let droppedPlan: MovePlan | null = null;
  /** an import's wait ended before anything was built: its lock let go, the reason said */
  const endWait = (reason: "source_changed" | "herdr_stopped"): void => {
    if (reason === "source_changed") droppedPlan = confirmed;
    generation++;
    if (timer) clearTimeout(timer);
    timer = null;
    confirmed = null;
    tries.clear();
    status = { state: "rolled_back", reason, left: [] };
    release();
  };
  /** a waiting import whose herdr discovery now finds elsewhere: dropped, never followed there */
  const dropMovedSource = (): void => {
    if (status.state === "waiting" && sourceMoved()) endWait("source_changed");
  };
  const look = async (wait: number): Promise<void> => {
    timer = null;
    if (wait !== generation || status.state !== "waiting") return;
    dropMovedSource();
    if (status.state !== "waiting") return;
    try {
      if (unavailable() !== null || options.switching()) { status = { state: "idle" }; release(); return; }
      const current = await plan();
      if (wait !== generation || status.state !== "waiting") return;
      if (current.ready) {
        // only what was shown moves: a pane, tab or conversation that is new or changed asks again, except
        // that a pane shown busy or needing the person may since hold any conversation of its own agent, or a shell
        if (confirmed && !sameShape(confirmed, current)) { status = { state: "rolled_back", reason: "plan_changed", left: [] }; release(); return; }
        await go(current);
        return;
      }
    } catch (error) {
      // herdr died and left its socket: the import's wait ends, and its lock is let go of
      if (importing && error instanceof HerdrError && wait === generation && status.state === "waiting") { endWait("herdr_stopped"); return; }
    }
    if (wait === generation && status.state === "waiting") timer = setTimeout(() => void look(wait), WAIT_LOOK_MS);
  };
  const stillWaiting = (wait: number): boolean => !stopped && wait === generation && status.state === "waiting";
  const stopPane: MoveService["stopPane"] = async (paneId, force, command, expected) => {
    // an import only reads herdr: what runs there is the person's to end there
    if (importing) return "read_only";
    if (stopped || status.state !== "waiting") return "not_waiting";
    const wait = generation;
    // fail closed: without this server's own group, a signal could reach the server or its launcher
    const own = await deps.ownGroup();
    if (own === null) return "own_group_unknown";
    const verdict = (await plan()).panes.find((pane) => pane.pane_id === paneId)?.verdict;
    if (verdict?.kind !== "busy" || verdict.reason !== "command_running") return "not_running";
    const info = await facts.processInfo(paneId);
    const front = commandGroup(info);
    if (front === null) return "not_running";
    // the command shown and the group ended come from one look: a job started since is not the one shown
    if (command !== undefined && commandName(info, front) !== command) return "changed";
    if (expected !== undefined && (expected.shell !== front.shell || expected.group !== front.group)) return "changed";
    // this server (or the launcher it runs under) in front of that shell: ending it would end the move
    if (front.group === own || info?.foreground_processes?.some((entry) => entry.pid === process.pid || entry.pid === process.ppid)) return "own_server";
    if (!stillWaiting(wait)) return "not_waiting";
    if (!force) {
      const sent = await options.lane(paneId, async (): Promise<"not_waiting" | "not_running" | "changed" | null> => {
        // keys typed into the pty just before still on their way: Ctrl+C must not overtake them
        await options.settleAfterTyping(paneId);
        const last = await facts.processInfo(paneId);
        const now = commandGroup(last);
        // after the last await: a cancel that came while herdr answered sends nothing
        if (!stillWaiting(wait)) return "not_waiting";
        if (now === null || now.group !== front.group || now.shell !== front.shell) return "not_running";
        // the same group may run another program by now (exec): only the command shown is interrupted
        if (command !== undefined && commandName(last, now) !== command) return "changed";
        // and herdr asks again right before it writes the keys
        try { await deps.sendKeys(paneId, ["ctrl+c"], () => stillWaiting(wait)); } catch (error) {
          if (error instanceof HerdrError && error.code === "cancelled") return "not_waiting";
          throw error;
        }
        return null;
      });
      if (sent !== null) return sent;
      if (stillWaiting(wait)) tries.set(paneId, { ...front, at: Date.now() });
      return null;
    }
    const tried = tries.get(paneId);
    if (tried && (tried.group !== front.group || tried.shell !== front.shell)) tries.delete(paneId);
    if (!tried || tried.group !== front.group || tried.shell !== front.shell || Date.now() - tried.at < FORCE_AFTER_MS) return "not_tried";
    // herdr's ids must be this PC's: the shell's terminal here must report that group in front, read
    // last, or Ovis and herdr see different pid spaces (a container) and nothing is signalled
    const local = await deps.terminalGroup(front.shell);
    if (local !== front.group) return "not_local";
    if (!stillWaiting(wait)) return "not_waiting";
    // Not atomic: a process group has no pidfd to hold, so between that last look and this kill the
    // group can end and its id be handed to a new group. The gap is the look's return and these few
    // synchronous lines; a reused id would need the PC's pid space to wrap within them.
    deps.signalGroup(front.group);
    return null;
  };
  const untriedCommands = async (): Promise<StopAllPane[]> => {
    const panes: StopAllPane[] = [];
    for (const pane of (await plan()).panes) {
      const { verdict } = pane;
      if (verdict.kind !== "busy" || verdict.reason !== "command_running") continue;
      const info = await facts.processInfo(pane.pane_id);
      const front = commandGroup(info);
      if (front === null) continue;
      const tried = tries.get(pane.pane_id);
      if (tried && tried.shell === front.shell && tried.group === front.group) continue;
      panes.push({ pane_id: pane.pane_id, command: commandName(info, front), ...front });
    }
    return panes;
  };
  /** the list End all and move now was confirmed for: one offer at a time, used once */
  let offer: { token: string; wait: number; panes: StopAllPane[] } | null = null;
  const prepareStopAll: MoveService["prepareStopAll"] = async () => {
    if (importing) return "read_only";
    if (stopped || status.state !== "waiting") return "not_waiting";
    const wait = generation;
    const panes = await untriedCommands();
    if (!stillWaiting(wait)) return "not_waiting";
    offer = { token: randomUUID(), wait, panes };
    return { token: offer.token, panes: panes.map(({ pane_id, command }) => ({ pane_id, command })) };
  };
  const stopAll: MoveService["stopAll"] = async (token) => {
    if (importing) return "read_only";
    const held = offer;
    if (held === null || held.token !== token) return "no_offer";
    offer = null;
    if (!stillWaiting(held.wait)) return "not_waiting";
    // a pane added, gone, or running another command or group since the person confirmed: ask again
    if (JSON.stringify(await untriedCommands()) !== JSON.stringify(held.panes)) return "changed";
    for (const pane of held.panes) {
      // another device may have cancelled and started a new wait meanwhile: this confirm was for the old one
      if (!stillWaiting(held.wait)) return "not_waiting";
      const refused = await stopPane(pane.pane_id, false, pane.command, { shell: pane.shell, group: pane.group });
      if (refused !== null) return refused;
    }
    return null;
  };
  let installing = false;
  const installOffer = (): { version: string } | null => {
    if (importing) return null;
    const facts = options.facts();
    if (moveUnavailable(options.serving(), facts) !== "no_herdr_core" || facts?.app_installed !== false) return null;
    return options.installer?.offer() ?? null;
  };
  return {
    read: async () => {
      // a journal another live writer held, or a switch that has had its time: settled again now
      // or a journal an idle server finds there now (a writer that came and died since): read and settled
      const found = status.state === "idle" && existsSync(journalPath(options.stateDir, key));
      if (!running && (status === pendingFor || found || (status.state === "moving" && status.step === "switching"))) status = settle();
      // a wait dropped for a moved herdr, here or by the wait's own timer, is told with the plan it waited on
      dropMovedSource();
      if (droppedPlan !== null && status.state === "rolled_back") return { available: true, plan: droppedPlan, status, mode: "import" };
      const mode = importing ? { mode: "import" as const } : {};
      // an interrupted move's agents, each as the core it went to lists it now, and the ones Ovis may reopen in herdr: this
      // read's answer only, never the move's state. `asked` is the state it was read for: a state that changed meanwhile
      // (set aside, a new move) is shown instead, and a journal that is no longer that move is settled again next read
      const asked = status;
      let view: MoveStatus = status;
      if (status.state === "interrupted" && !running && shown?.id) {
        const fresh = await interruptedStatus(options.stateDir, key, reopenFacts, shown.id);
        if (fresh === null && status === asked) pendingFor = status;
        view = fresh ?? status;
      }
      const answer = (): MoveStatus => status === asked ? view : status;
      const reason = unavailable();
      if (reason !== null) {
        const install = reason === "no_herdr_core" ? installOffer() : null;
        return { available: false, reason, ...(install ? { install } : {}), status: answer(), ...mode };
      }
      let current: MovePlan;
      try { current = await plan(); } catch (error) {
        // herdr died and left its socket entry: the import's own result (an interrupted one, say) needs no plan, and no
        // new import is offered until one can be read
        if (importing && error instanceof HerdrError) {
          // a wait cannot go on without herdr: it ends, so its lock is let go of and Cancel is no longer needed
          if (status.state === "waiting") endWait("herdr_stopped");
          return { available: false, reason: "no_herdr_tui", status, ...mode };
        }
        throw error;
      }
      // an earlier import's terminals are the person's work in the app: never offered to end; a new import refuses beside them
      if (importing) return { available: true, plan: current, status: answer(), ...mode };
      if (status.state !== "waiting" && status.state !== "moving") {
        const look = await lookAtEarlier();
        const previous: MovePrevious | null = look.state === "unknown" ? { checked: false } : look.state === "left" ? previousMove(look.terminals, ownMoves()) : null;
        return { available: true, plan: current, ...(previous ? { previous } : {}), status: answer() };
      }
      if (status.state !== "waiting" || tries.size === 0) return { available: true, plan: current, status };
      for (const [paneId, tried] of tries) {
        const front = commandGroup(await facts.processInfo(paneId));
        if (front === null || front.group !== tried.group || front.shell !== tried.shell) tries.delete(paneId);
      }
      const stopping = [...tries].filter(([paneId]) => {
        const verdict = current.panes.find((pane) => pane.pane_id === paneId)?.verdict;
        return verdict?.kind === "busy" && verdict.reason === "command_running";
      }).map(([paneId, tried]) => ({ pane_id: paneId, force: Date.now() - tried.at >= FORCE_AFTER_MS }));
      return { available: true, plan: current, status: stopping.length === 0 ? status : { ...status, stopping } };
    },
    stopPane,
    prepareStopAll,
    stopAll,
    start: async (revision) => {
      if (unavailable() !== null) return "unavailable";
      if (options.switching()) return "runtime_switching";
      if (starting || ending || running || status.state === "moving" || status.state === "waiting") return "already_moving";
      starting = true;
      try {
        // a core another Ovis serves: this server could not switch to it. Held under the lock from go() on
        // an import's core is the one this server holds, and none is not one
        const probe = reserve();
        if ("refused" in probe) return importing ? "core_not_held" : "core_served";
        probe.release();
        // a second copy beside what an earlier move left running there: the person ends that first. Looked at again under the lock (go)
        const refused = refusalOf(await lookAtEarlier(importing ? probe.core : undefined));
        if (refused !== null) return refused;
        // the herdr the plan is read from now is the one the wait and the run keep, with its lock
        if (importFrom !== undefined) {
          const found = importFrom.source();
          if (found === null) return "unavailable";
          try { pinned = identityOf(found); } catch { return "unavailable"; }
        }
        const current = await plan();
        if (current.revision !== revision) return "plan_changed";
        // a new start after a move that ended or stopped (a finished import's included, its terminals all gone, as the look
        // above found): only once the start is good, set aside, never deleted. Only the journal shown, under its lock: one
        // a live writer holds is a move in progress, another one there now is looked at again
        if (status.state === "interrupted" || status.state === "rolled_back" || status.state === "done") {
          const aside = shown === null ? "archived" : archiveJournal(options.stateDir, key, shown);
          if (aside === "busy") return "already_moving";
          if (aside === "changed") { pendingFor = status; return "plan_changed"; }
          status = { state: "idle" };
          shown = null;
          droppedPlan = null;
        }
        if (stopped) return "unavailable";
        try {
          held = await takeMoveLock(lockPath());
          if (!held) return "locked";
          if (stopped) { release(); return "unavailable"; }
        } catch (error) {
          if (error instanceof MoveLockUnsafe) return { lock_unsafe: error.message };
          throw error;
        }
        if (current.ready) { void go(current); return null; }
        confirmed = current;
        tries.clear();
        offer = null;
        const wait = ++generation;
        status = { state: "waiting", revision };
        timer = setTimeout(() => void look(wait), WAIT_LOOK_MS);
        return null;
      } finally {
        starting = false;
        // a start that holds no lock keeps no herdr pinned
        if (held === null) pinned = null;
      }
    },
    prepareEndPrevious: async () => {
      if (importing || unavailable() !== null) return "unavailable";
      if (options.switching()) return "runtime_switching";
      if (starting || ending || running || status.state === "moving" || status.state === "waiting") return "already_moving";
      const look = await lookAtEarlier();
      if (look.state === "unknown") return "previous_move_unknown";
      const targets = look.state === "left" ? endableShells(look.terminals, ownMoves()) : [];
      if (targets.length === 0) return "nothing_to_end";
      endOffer = { token: randomUUID(), targets };
      return { token: endOffer.token, shells: targets.map(({ cwd }) => ({ cwd })) };
    },
    endPrevious: async (token) => {
      const offered = endOffer;
      if (offered === null || offered.token !== token) return "no_offer";
      endOffer = null;
      if (importing || unavailable() !== null) return "unavailable";
      if (options.switching()) return "runtime_switching";
      if (starting || ending || running || status.state === "moving" || status.state === "waiting") return "already_moving";
      ending = true;
      let lock: MoveLockHandle | null = null;
      try {
        // a move of this herdr session builds under this lock: none of its terminals is ended while it holds it
        try { lock = await takeMoveLock(options.lock.path); } catch (error) {
          if (error instanceof MoveLockUnsafe) return { lock_unsafe: error.message };
          throw error;
        }
        if (!lock) return "locked";
        return await endShells(earlier, offered.targets, ownMoves());
      } finally {
        lock?.release();
        ending = false;
      }
    },
    reopen: async (move, panes) => {
      if (starting || ending || running || status.state === "moving" || status.state === "waiting") return "already_moving";
      if (status.state !== "interrupted") return "no_offer";
      ending = true;
      let lock: MoveLockHandle | null = null;
      let journal: JournalLock | null = null;
      try {
        // agents start in this herdr session under its move lock, and the journal's own lock is held from the look to the
        // last outcome written, whichever herdr session a server serves: no other writer sets it aside, settles it or
        // starts a move over it meanwhile, and a click on two servers sharing the state folder starts none twice. The
        // move's state stays as it is: a read shows what was reopened
        try {
          lock = await takeMoveLock(options.lock.path);
          if (lock) journal = takeJournalLock(options.stateDir, key);
        } catch (error) {
          if (error instanceof MoveLockUnsafe) return { lock_unsafe: error.message };
          throw error;
        }
        if (!lock || !journal) return "locked";
        return await reopenAgents(options.stateDir, key, move, panes, reopenFacts);
      } finally {
        journal?.release();
        lock?.release();
        ending = false;
      }
    },
    install: async () => {
      if (installing) return "installing";
      if (installOffer() === null || options.installer === undefined) return "unavailable";
      installing = true;
      try { await options.installer.install(); } finally { installing = false; }
      return null;
    },
    cancel: (move) => {
      if (status.state === "interrupted") {
        // set aside, never deleted: it names the agents and terminals the person may still want back. Only the result the
        // device showed (its journal id), and that journal under its lock: one a live writer holds stays, and another one
        // there now is looked at again
        if (move === undefined || shown?.id !== move) return;
        const aside = archiveJournal(options.stateDir, key, shown);
        if (aside === "changed") pendingFor = status;
        if (aside !== "archived") return;
        status = { state: "idle" };
        shown = null;
        return;
      }
      if (status.state !== "waiting") return;
      generation++;
      if (timer) clearTimeout(timer);
      timer = null;
      confirmed = null;
      tries.clear();
      offer = null;
      status = { state: "idle" };
      release();
    },
    busy: () => starting || ending || running || status.state === "waiting" || status.state === "moving",
    stop: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      stopped = true;
      generation++;
      offer = null;
      if (!running) release();
      keptCore?.();
      keptCore = null;
    },
  };
}

export function sameShape(shown: MovePlan, now: MovePlan): boolean {
  if (JSON.stringify(shown.workspaces) !== JSON.stringify(now.workspaces)) return false;
  const before = new Map(shown.panes.map((pane) => [pane.pane_id, pane]));
  return now.panes.length === shown.panes.length && now.panes.every((pane) => {
    const was = before.get(pane.pane_id);
    if (!was || was.cwd !== pane.cwd || was.name !== pane.name) return false;
    const agentOf = (verdict: typeof pane.verdict): string | null => verdict.kind === "shell" ? null : verdict.kind === "busy" ? verdict.agent : verdict.agent;
    if (was.verdict.kind === "busy" || was.verdict.kind === "needs_you") return pane.verdict.kind === "shell" || agentOf(was.verdict) === agentOf(pane.verdict);
    return JSON.stringify(was.verdict) === JSON.stringify(pane.verdict);
  });
}
