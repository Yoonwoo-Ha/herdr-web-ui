/**
 * Formal TLA-ts model of who may report a native task (`apps/host/core/task-worker.ts`).
 *
 * Drives the production `recipientOf` and `isRecipient` on the bindings of the production `sessionBinding`, around the
 * terminal a task was sent to. Between the assignment, the report and the same report again, any of these happen, as often
 * as they like and in any order: Ovis restarts, or a look at the pane loses its conversation; the pane moves and gets
 * another ID; its agent shows another conversation and takes up the old one; it ends, and it or another agent is started in
 * its place. What a run of Ovis makes up (`made`) is new after each of them, and Pi names its branch anew in each of its
 * processes. In every state also ask: another terminal that shows the same conversation or another one, with the ID the
 * worker's pane had once that moved, and the terminal a new runtime gives the same names.
 *
 * Verifies, of all who ask, in every state:
 * - `onlyItsConversation`: a report is taken only from the conversation that got the task, in the terminal it was in: for
 *   Pi also on its branch, and for an Antigravity without a conversation the one the task then opened.
 * - `itsReportIsTaken`: that conversation can always report. Antigravity has to be in the process that was sent the task
 *   until it reported from there, where the task opened the conversation.
 * - `anOlderOvisTakesNoOther`: neither does an older Ovis that comes back take the report of another, and what it takes this
 *   one takes too.
 *
 * Bounds: 1 task, 2 conversations. A name that is no longer the kept one is one value, whichever it is, and so is a
 * process after the first. A hash is its own text here.
 * Left out: how a binding, a process and a ledger are read (`delegation-target.ts`, `agy-selection.ts`), a task that takes
 * no report, and where the worker's pane is looked for (`native-tasks.ts`; its tests have these).
 *
 * Traceability: `apps/host/core/task-worker.ts`, `apps/host/core/native-tasks.ts` (`attach`, `report`)
 */
import { conversationIn, isRecipient, placeOf, recipientOf, type Recipient, type SeenWorker } from "../apps/host/core/task-worker.ts";
import { sessionBinding } from "../packages/protocol/live-session.ts";

type Agent = "claude" | "codex" | "pi" | "agy";
interface Pane {
  readonly runtime: "r1" | "r2";
  readonly id: "p1" | "p2" | "p3";
  readonly terminal: "t1" | "t2";
  readonly agent: Agent;
  readonly process: 1 | 2;
  /** 0: none yet */
  readonly conversation: 0 | 1 | 2;
  readonly branch: 1 | 2;
}

const TASK = "the task";

let worker: Pane | null = null;
/** what Ovis made up for the conversation it sees: as the task was sent, as the first report came, or later */
let made: 0 | 1 | 2 = 0;
/** whether this PC can tell processes apart, and whether an older Ovis wrote the record */
let hidden = false;
let older = false;
let kept: Recipient = {};
/** the agent that got the task, and its conversation: 0 until the task opened one, which it does only while it still `opens` */
let agent: Agent | null = null;
let conversation: 0 | 1 = 1;
let openedByTask = false;
let opens = false;
let reported = false;

const hash = (value: unknown): string => JSON.stringify(value);

function seen({ runtime, id, terminal, agent: front, process, conversation: shown, branch }: Pane): SeenWorker | null {
  const place = placeOf(runtime, terminal);
  const run = hidden ? null : String(process);
  const value = `c${String(shown)}`;
  if (front === "agy") {
    return { binding: JSON.stringify(["agy", runtime, id, terminal, `${String(made)}:${value}`]), place, conversation: shown === 0 ? null : value, run };
  }
  const selection = front === "pi" ? `${String(process)}:${String(branch)}` : `made:${String(made)}`;
  const binding = shown === 0 ? null : sessionBinding({ pane_id: id, terminal_id: terminal, agent: front,
    agent_session: { agent: front, kind: front === "pi" ? "path" : "id", source: `ovis:${front}`, value, selection } }, runtime);
  return binding === null ? null : { binding, place, conversation: conversationIn(binding), run };
}

/** The first request in the ledger an Antigravity shows. */
const firstOf = (pane: Pane): string | null =>
  pane.agent !== "agy" || pane.conversation === 0 ? null : pane.conversation === 1 && openedByTask ? TASK : "another";

const takes = (pane: Pane): boolean => {
  const now = seen(pane);
  return now !== null && isRecipient(kept, now, hash, firstOf(pane));
};
const olderTakes = (pane: Pane): boolean => {
  const now = seen(pane);
  return now !== null && kept.targetHash === hash(now.binding);
};

/** Whether `pane` shows the conversation that got the task. */
const isIt = (pane: Pane): boolean => pane.runtime === "r1" && pane.terminal === "t1" && pane.agent === agent
  && pane.conversation === conversation && (conversation !== 0 || opens) && (agent !== "pi" || (pane.process === 1 && pane.branch === 1));

/** Everyone who may ask to report now. */
function asking(): readonly Pane[] {
  if (worker === null) return [];
  const beside: Pane = { ...worker, terminal: "t2", id: worker.id === "p1" ? "p3" : "p1" };
  return [worker, { ...worker, runtime: "r2" }, { ...beside, conversation: 1 }, { ...beside, conversation: 2 }];
}

const nameAnew = (): void => { made = reported ? 2 : 1; };

export const isSentTheTask = (to: Agent, unused: boolean, byOlder: boolean, unseen: boolean): void => {
  // only an Antigravity shows itself without a conversation, and only then does its process count
  if (worker !== null || (unused && to !== "agy") || (unseen && (!unused || byOlder))) return;
  hidden = unseen;
  older = byOlder;
  agent = to;
  conversation = unused ? 0 : 1;
  opens = openedByTask = unused;
  worker = { runtime: "r1", id: "p1", terminal: "t1", agent: to, process: 1, conversation, branch: 1 };
  const now = seen(worker)!;
  kept = byOlder ? { targetHash: hash(now.binding) } : recipientOf(now, hash, TASK);
};

/** Ovis restarts, or a look misses the conversation and the next one makes it another selection. */
export const ovisNamesItAnew = (): void => {
  if (worker !== null) nameAnew();
};

export const paneMoves = (): void => {
  if (worker !== null) worker = { ...worker, id: "p2" };
};

/** `/new`, `/clear`, `/resume`: the same process shows another conversation, or one it showed before. */
export const showsAnother = (shown: 0 | 1 | 2): void => {
  // nothing has the first conversation before the task opened it
  if (worker === null || (shown === worker.conversation && shown !== 0) || (shown === 1 && conversation === 0)) return;
  nameAnew();
  opens = false;
  worker = { ...worker, conversation: shown };
};

/** Pi goes on from an earlier point of the same file. */
export const branches = (): void => {
  if (worker?.agent === "pi") worker = { ...worker, branch: 2 };
};

/** An unused Antigravity writes its ledger: the task it was sent is the first request, or what its person typed. */
export const opensConversation = (): void => {
  if (worker?.agent !== "agy" || worker.conversation !== 0) return;
  if (opens) conversation = 1;
  worker = { ...worker, conversation: opens ? 1 : 2 };
  opens = false;
  nameAnew();
};

/** The agent ends, and it or another one is started in its place, on that conversation or a new one. */
export const agentEnds = (another: boolean, shown: 0 | 1 | 2): void => {
  if (worker === null || agent === null || (shown === 1 && conversation === 0)) return;
  nameAnew();
  opens = false;
  worker = { ...worker, agent: another ? (agent === "claude" ? "codex" : "claude") : agent, process: 2, branch: 1, conversation: shown };
};

/** `NativeTasks.report`: one taken is remembered as the conversation is named now. */
export const reports = (): void => {
  if (worker === null || reported || !takes(worker)) return;
  reported = true;
  const now = seen(worker)!;
  const { openingHash, ...rest } = kept;
  kept = { ...rest, ...(now.conversation === null && openingHash !== undefined && { openingHash }), ...recipientOf(now, hash) };
};

export const onlyItsConversation = (): boolean => asking().every(pane => !takes(pane) || isIt(pane));
export const itsReportIsTaken = (): boolean => worker === null || older || worker.conversation === 0 || !isIt(worker)
  || (openedByTask && kept.conversationHash === undefined && (hidden || worker.process !== 1)) || takes(worker);
export const anOlderOvisTakesNoOther = (): boolean => asking().every(pane => !olderTakes(pane) || (isIt(pane) && takes(pane)));
