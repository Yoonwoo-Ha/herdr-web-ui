import { countRuntime } from "../../runtime/quality.ts";
import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import type { MoveNode, MovePane, MovePlan, MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import { EXIT_COMMANDS } from "./runtime-move.ts";
import { takeJournalLock, writeHeldJournal, type JournalKey, type MoveJournal } from "./runtime-move-journal.ts";

export interface MoveSource {
  pane: (paneId: string) => Promise<{ terminal?: string | undefined; agent: string | null; status: string; session: string | null; shellInFront: boolean | null } | null>;
  holdsPending: (paneId: string) => boolean;
  inputEmpty: (paneId: string, agent: string) => Promise<boolean | null>;
  /** sends the command as a message to the agent (herdr's agent.prompt: pasted, then Enter) */
  /** Types the exit, or answers why it typed nothing. It throws only when it cannot say whether the keys went out. */
  sendExit: (paneId: string, agent: string, session: string | null, command: string, terminal?: string) => Promise<"sent" | "agent_busy" | "input_left" | "plan_changed" | `failed: ${string}`>;
  confirmRestored?: (pane: string, session: string, agent: string) => Promise<boolean>;
  runsConversation: (agent: string, session: string) => Promise<boolean>;
  start: (paneId: string, argv: readonly string[]) => Promise<void>;
}

export interface MoveDestination {
  appArranged: () => Promise<boolean>;
  createWorkspace: (move: string, cwd: string | undefined, name: string) => Promise<{ workspaceId: string; tabId: string; paneId: string }>;
  createTab: (move: string, workspaceId: string, cwd: string | undefined, name: string) => Promise<{ tabId: string; paneId: string }>;
  renameTab: (tabId: string, name: string) => Promise<void>;
  split: (move: string, paneId: string, direction: "right" | "down", cwd: string | undefined) => Promise<string>;
  setRatio: (tabId: string, path: boolean[], ratio: number) => Promise<void>;
  renamePane: (paneId: string, name: string) => Promise<void>;
  start: (paneId: string, argv: readonly string[]) => Promise<void>;
  confirmResumed: (paneId: string, sessionId: string, agent: string) => Promise<boolean>;
  endMove: (move: string) => Promise<void>;
}

export interface MoveRunOptions {
  /** asks the launcher to restart on herdr-core: null once asked, else why not. None for the desktop app's import, whose server serves the core it builds on */
  switchRuntime?: () => string | null;
  exitMs?: number;
  settleMs?: number;
  pause?: (ms: number) => Promise<void>;
  now?: () => number;
  onStep?: (status: MoveStatus) => void;
  /** the herdr-core socket the move builds on, which this server holds through the switch: recorded in the journal */
  core?: string;
  /** the herdr socket the move ends agents in, resolved to its real path: recorded, so only a server of it reopens them */
  source?: string;
}

class MoveAbort extends Error {
  constructor(message: string, readonly detail?: string) { super(message); }
}

/** How many 500 ms looks a transient busy/unknown status report gets to settle back (about 2.5 s) */
const BUSY_LOOKS = 5;

const firstPane = (node: MoveNode): string => "pane" in node ? node.pane : firstPane(node.first);

/**
 * Runs the move with its journal's lock (runtime-move-journal.ts) held from before its first save to its outcome: while
 * it runs no other server settles, sets aside or writes that journal, and the kernel frees the lock if this process dies.
 * Throws `journal_busy` (another live writer) or `journal_taken` (another move's journal is there) before anything is ended.
 * `source`: the runtime the move leaves, or null for the desktop app's import, which acts on nothing there: an agent to
 * end stops the run (`read_only`) and a rollback reopens nothing there.
 */
export async function runMove(stateDir: string, port: JournalKey, id: string, plan: MovePlan, source: MoveSource | null, destination: MoveDestination, options: MoveRunOptions): Promise<MoveJournal> {
  const lock = takeJournalLock(stateDir, port);
  if (lock === null) throw new MoveAbort("journal_busy");
  try {
    const outcome = await runHeldMove(stateDir, port, id, plan, source, destination, options);
    if (source) countRuntime(outcome.state === "committed" ? "move_committed" : "move_rolled_back");
    return outcome;
  } catch (error) {
    if (source) countRuntime("move_interrupted");
    throw error;
  } finally { lock.release(); }
}

async function runHeldMove(stateDir: string, port: JournalKey, id: string, plan: MovePlan, source: MoveSource | null, destination: MoveDestination, options: MoveRunOptions): Promise<MoveJournal> {
  const journal: MoveJournal = { id, state: "ending", ended: [], left: [], ...(options.core === undefined ? {} : { core: options.core }), ...(options.source === undefined ? {} : { source: options.source }) };
  // the first write makes the journal, only where none is; each later one only over this move's own
  let made = false;
  const save = (): void => {
    if (!writeHeldJournal(stateDir, port, journal, !made)) throw new MoveAbort("journal_taken");
    made = true;
  };
  const pause = options.pause ?? Bun.sleep;
  const clock = options.now ?? Date.now;
  const exitMs = options.exitMs ?? 10_000;
  const starts = plan.panes.filter((pane): pane is MovePane & { verdict: { kind: "resume" | "fresh" } } => pane.verdict.kind === "resume" || pane.verdict.kind === "fresh");
  const agents = starts.filter((pane) => !(pane.verdict.kind === "resume" && pane.verdict.ended));
  const step = (name: Extract<MoveStatus, { state: "moving" }>["step"], done: number, total: number) => options.onStep?.({ state: "moving", step: name, done, total });
  const placed = new Map<string, string>();
  save();
  try {
    if (!plan.ready) throw new MoveAbort("not_ready");
    if (starts.some(pane => pane.verdict.kind === "fresh" && pane.verdict.session_id !== undefined)) throw new MoveAbort("plan_changed");
    if (await destination.appArranged()) throw new MoveAbort("herdr_app");
    for (const [index, pane] of agents.entries()) {
      // no source to act on (the desktop app's import): no agent is ended there, the person closes it first
      if (source === null) throw new MoveAbort("read_only");
      step("ending_agents", index, agents.length);
      const verdict = pane.verdict;
      // an agent that took work since the plan is not typed into; sendExit reads the agent, its
      // conversation and its input box once more as the last thing before the keys
      // a pane read transiently working/unknown for a moment (a status flicker between turns) gets
      // a brief window to settle back; blocked dialogs, pending Ovis input, or an agent change abort at once
      const busyOf = (seen: Awaited<ReturnType<MoveSource["pane"]>>): { reason: string; transient: boolean } | null => !seen ? { reason: "gone", transient: false }
        : seen.agent !== verdict.agent ? { reason: `agent ${seen.agent ?? "none"}`, transient: false }
        : source.holdsPending(pane.pane_id) ? { reason: "held by Ovis (a queued message or a background task)", transient: false }
        : !isAgentAtRest(seen.status) ? { reason: `herdr ${seen.status}`, transient: seen.status === "working" || seen.status === "unknown" }
        : null;
      let now = await source.pane(pane.pane_id);
      let busy = busyOf(now);
      for (let look = 0; busy !== null && busy.transient && look < BUSY_LOOKS; look++) {
        await pause(500);
        now = await source.pane(pane.pane_id);
        busy = busyOf(now);
      }
      if (busy !== null || !now) throw new MoveAbort("agent_busy", `${pane.pane_id} ${verdict.agent}: ${busy?.reason ?? "gone"}`);
      // the conversation shown is the one ended: one switched to since (or started on a fresh pane) would be lost or reopened wrong
      const expectedSession = verdict.kind === "resume" ? verdict.session_id : (verdict.session_id ?? null);
      if ((pane.terminal_id !== undefined && now.terminal !== pane.terminal_id) || now.session !== expectedSession) throw new MoveAbort("plan_changed");
      // only into an input box read empty: unreadable is not empty
      if (await source.inputEmpty(pane.pane_id, verdict.agent) !== true) throw new MoveAbort("input_left");
      const command = EXIT_COMMANDS[verdict.agent];
      if (command === undefined) throw new MoveAbort("no_exit_command");
      journal.ended.push({ pane_id: pane.pane_id, ...(pane.terminal_id && { terminal: pane.terminal_id }), agent: verdict.agent, argv: verdict.kind === "resume" ? verdict.argv : [verdict.agent], session: verdict.kind === "resume" ? verdict.session_id : null });
      save();
      const exit = await source.sendExit(pane.pane_id, verdict.agent, expectedSession, command, pane.terminal_id);
      // refused, so nothing was typed: it was not ended and a rollback has nothing to put back there
      if (exit !== "sent") { journal.ended.pop(); throw new MoveAbort(exit, `${pane.pane_id} ${verdict.agent}: exit refused`); }
      let gone = false;
      for (const deadline = clock() + exitMs; clock() < deadline;) {
        const after = await source.pane(pane.pane_id);
        // ended only once herdr names no agent AND the shell is in front again: a report lost while the
        // process still runs would otherwise let one conversation run twice
        if (after && after.agent === null && after.shellInFront === true) { gone = true; break; }
        // it took the command as work, or turned to a question: nothing more is typed into it
        // only while herdr still names it: a pane with no agent reports `unknown`, which is no work
        if (after && after.agent !== null && !isAgentAtRest(after.status)) throw new MoveAbort("agent_busy", `${pane.pane_id} ${verdict.agent}: took the exit as work (herdr ${after.status})`);
        await pause(200);
      }
      if (!gone) throw new MoveAbort("agent_did_not_exit");
    }
    journal.state = "building";
    save();
    const cwdOf = new Map(plan.panes.map((pane) => [pane.pane_id, pane.cwd ?? undefined]));
    const tabs = plan.workspaces.reduce((count, workspace) => count + workspace.tabs.length, 0);
    let built = 0;
    const grow = async (node: MoveNode, paneId: string, tabId: string, path: boolean[]): Promise<void> => {
      if ("pane" in node) { placed.set(node.pane, paneId); return; }
      const second = await destination.split(id, paneId, node.split, cwdOf.get(firstPane(node.second)));
      await grow(node.first, paneId, tabId, [...path, false]);
      await grow(node.second, second, tabId, [...path, true]);
      await destination.setRatio(tabId, path, node.ratio);
    };
    for (const workspace of plan.workspaces) {
      let workspaceId = "";
      for (const [index, tab] of workspace.tabs.entries()) {
        step("building", built++, tabs);
        const cwd = cwdOf.get(firstPane(tab.root));
        let made: { tabId: string; paneId: string };
        if (index === 0) {
          const created = await destination.createWorkspace(id, cwd, workspace.name);
          workspaceId = created.workspaceId;
          made = created;
          await destination.renameTab(made.tabId, tab.name);
        } else {
          made = await destination.createTab(id, workspaceId, cwd, tab.name);
        }
        await grow(tab.root, made.paneId, made.tabId, []);
      }
    }
    for (const pane of plan.panes) {
      const placedId = placed.get(pane.pane_id);
      if (placedId === undefined) throw new MoveAbort("plan_changed");
      if (pane.name) await destination.renamePane(placedId, pane.name);
    }
    journal.state = "starting";
    save();
    for (const [index, pane] of starts.entries()) {
      step("starting_agents", index, starts.length);
      const target = placed.get(pane.pane_id)!;
      // named with its terminal before it starts: a server stopped from here on lists it, whether or not it was ended in
      // herdr, and looks for it in that very terminal
      (journal.moved ??= []).push({ pane_id: pane.pane_id, agent: pane.verdict.agent, terminal: target });
      save();
      await destination.start(target, pane.verdict.kind === "resume" ? pane.verdict.argv : [pane.verdict.agent]);
      // a process that came up is not yet the conversation: it may have refused the id and quit
      if (pane.verdict.kind === "resume" && !(await destination.confirmResumed(target, pane.verdict.session_id, pane.verdict.agent))) throw new MoveAbort("resume_unconfirmed");
    }
    if (options.switchRuntime !== undefined) {
      journal.state = "switching";
      save();
      step("switching", 0, 1);
      const refused = options.switchRuntime();
      if (refused !== null) throw new MoveAbort(`switch_refused: ${refused}`);
    }
  } catch (error) {
    journal.reason = error instanceof MoveAbort ? error.message : `failed: ${error instanceof Error ? error.message : String(error)}`;
    if (error instanceof MoveAbort && error.detail !== undefined) journal.detail = error.detail;
    journal.state = "rolling_back";
    // a journal that cannot be written (the reason we are here, maybe) never stops the rollback
    try { save(); } catch {}
    await rollBack(journal, source, destination, id, pause, clock, options.settleMs ?? 5_000);
    journal.state = "rolled_back";
    try { save(); } catch {}
    return journal;
  }
  journal.state = "committed";
  try { save(); } catch {}
  return journal;
}

async function rollBack(journal: MoveJournal, source: MoveSource | null, destination: MoveDestination, id: string, pause: (ms: number) => Promise<unknown>, clock: () => number, settleMs: number): Promise<void> {
  let destinationClear = true;
  try { await destination.endMove(id); } catch { destinationClear = false; }
  // what the move started there may still run, whether or not it ended anything in the source
  if (!destinationClear) journal.uncleared = true;
  // an import ends nothing in herdr (no source, nothing in `ended`): there is nothing to reopen
  if (source === null) return;
  for (const entry of journal.ended) {
    // a copy on herdr-core not proven gone, an agent back in the pane, or the conversation running in
    // another pane: starting it again could run one conversation twice, so it is left to the person
    if (!destinationClear) { journal.left.push({ pane_id: entry.pane_id, agent: entry.agent, why: "herdr_core_not_cleared" }); continue; }
    try {
      let now = await source.pane(entry.pane_id);
      for (const deadline = clock() + settleMs; now && !(now.agent === null && now.shellInFront === true) && clock() < deadline;) {
        await pause(200);
        now = await source.pane(entry.pane_id);
      }
      if (!now || (entry.terminal && entry.terminal !== now.terminal)) { journal.left.push({ pane_id: entry.pane_id, agent: entry.agent, why: "pane_gone" }); continue; }
      if (now.agent !== null || now.shellInFront !== true) { journal.left.push({ pane_id: entry.pane_id, agent: entry.agent, why: "agent_still_there" }); continue; }
      if (entry.session !== null && await source.runsConversation(entry.agent, entry.session)) { journal.left.push({ pane_id: entry.pane_id, agent: entry.agent, why: "conversation_open_elsewhere" }); continue; }
      await source.start(entry.pane_id, entry.argv);
      if (entry.session !== null && source.confirmRestored && !await source.confirmRestored(entry.pane_id, entry.session, entry.agent)) {
        journal.left.push({ pane_id: entry.pane_id, agent: entry.agent, why: "reopen_unconfirmed" });
      }
    } catch (error) {
      journal.left.push({ pane_id: entry.pane_id, agent: entry.agent, why: `start_failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  }
}

