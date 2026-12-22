/**
 * Formal TLA-ts model of `CollieBook` (`apps/host/core/collies.ts`).
 *
 * Imports and drives the production `CollieBook` class directly, around two devices that call the Collie of one project,
 * or of two. A read of the roster answers with what was open as it began, in any order, so the other device's call, a
 * start, an agent that quits, another one started in its place and the first worktree, which makes one project of `w1` and
 * the new `w2`, land in the middle of a call.
 *
 * Verifies:
 * - `nothingWrongWasSeen`, judged at every start, refusal and snapshot:
 *   - an agent is never started as the Collie of a project where one is starting, or where the Collie still runs;
 *   - a call is refused only where another one was under way, or one ran, since the call was made;
 *   - a snapshot never names a terminal whose agent is not the one that was called, also while the runtime does not say;
 *   - a snapshot read once an agent was kept names it while it runs.
 *   An agent whose process the runtime never said during its call is no Collie.
 * - `everyCallIsAnswered`: once nothing is under way, no call waits.
 *
 * Bounds: 2 calls of 1 project or of 2, and 1 agent that quits or is replaced; or 1 call with 1 time the runtime does
 * not say what runs and such an agent; or 2 calls of 1 project with 1 such time; or 2 calls of `w1` or its first
 * worktree. With `--full` the quits, replacements and silences are in all of them. Left out: the file and a restarted
 * server, a tab moved to another project, a failed start, and the further looks of `launchedAgent` for an agent that does
 * not stand in front yet (`apps/host/core/collies.test.ts`); an agent that quits before the host read which process it is;
 * two projects with a Collie each that a worktree makes one.
 *
 * Traceability: `apps/host/core/collies.ts`, `apps/host/routes/workspace-routes.ts`
 */
import { CollieBook, type Front } from "../apps/host/core/collies.ts";
import type { HerdrPane, SessionSnapshot } from "../packages/protocol/protocol.ts";
import { FULL } from "./bounds.ts";

type Project = "w1" | "w2";
interface Tab { readonly project: Project; readonly id: string; readonly called: number; pid: number; answered: boolean; kept: boolean }

type Wide = "ends" | "silence" | "refusal" | "worktree";
const BOUNDS = {
  ends: { calls: 2, projects: 2, ends: 1, silences: 0, worktree: false },
  silence: { calls: 1, projects: 1, ends: 1, silences: 1, worktree: false },
  refusal: { calls: 2, projects: 1, ends: 0, silences: 1, worktree: false },
  worktree: { calls: 2, projects: 2, ends: 0, silences: 0, worktree: true },
} as const satisfies Record<Wide, unknown>;
let bounds: (typeof BOUNDS)[Wide] | { calls: 2; projects: 2; ends: 1; silences: 1; worktree: boolean } | null = null;
const tabs: Tab[] = [];
const reads: { readonly answer: (roster: SessionSnapshot) => void; readonly saw: number; readonly joined: boolean }[] = [];
const starts: { readonly tab: Tab; readonly started: (paneId: string) => Promise<void>; readonly done: () => void }[] = [];
/** the calls not answered yet, each with whether a refusal is due: one was starting or running at some time since */
const waiting: { readonly project: Project; taken: boolean }[] = [];
/** `w2` is there, as the first worktree of `w1`'s repository */
let joined = false;
let calls = 0;
let ended = 0;
let silent = false;
let silences = 0;
let violation: string | null = null;

const runs = (tab: Tab): boolean => tab.pid === tab.called;
const same = (one: Project, other: Project): boolean => joined || one === other;
const startingIn = (project: Project): boolean => tabs.some((tab) => same(tab.project, project) && !tab.answered);
const takenIn = (project: Project): boolean => startingIn(project) || tabs.some((tab) => same(tab.project, project) && tab.kept && runs(tab));
/** a call is under way in the project beside this one: the first of them holds the project */
const besides = (project: Project): boolean => waiting.filter((call) => same(call.project, project)).length > 1;

/** as it was with its first `count` tabs: a tab keeps its place, and what its agent is by now does not matter to a read */
function roster(count: number, one: boolean): SessionSnapshot {
  const worktree = one && { worktree: { repo_key: "r" } };
  return {
    workspaces: [{ workspace_id: "w1", ...worktree }, { workspace_id: "w2", ...worktree }],
    panes: tabs.slice(0, count).map((tab) => ({ pane_id: tab.id, terminal_id: tab.id, workspace_id: tab.project, agent: tab.pid === 0 ? null : "claude" })),
  } as unknown as SessionSnapshot;
}

const runtime = {
  roster: () => new Promise<SessionSnapshot>((answer) => { reads.push({ answer, saw: tabs.length, joined }); }),
  front: (pane: HerdrPane): Promise<Front | undefined> => {
    const pid = tabs.find((tab) => tab.id === pane.pane_id)!.pid;
    return Promise.resolve(silent ? undefined : { pids: pid === 0 ? [] : [pid], agent: pid === 0 ? null : pid, job: null });
  },
};
const book = new CollieBook({ rows: [], save: () => {} }, {
  ...runtime,
  launched: async (paneId) => {
    const now = await runtime.roster();
    const pane = now.panes.find(({ pane_id }) => pane_id === paneId)!;
    const pid = (await runtime.front(pane))?.agent ?? null;
    return pid === null ? null : { roster: now, pane, pid };
  },
  gone: (pid) => !tabs.some((tab) => tab.pid === pid),
});

function noteTaken(): void {
  for (const call of waiting) if (takenIn(call.project) || besides(call.project)) call.taken = true;
}

export const explore = (wide: Wide): void => { bounds ??= FULL ? { calls: 2, projects: 2, ends: 1, silences: 1, worktree: BOUNDS[wide].worktree } : BOUNDS[wide]; };

export const deviceCalls = (project: Project): void => {
  if (bounds === null || calls >= bounds.calls || (project === "w2" && (bounds.worktree ? !joined : bounds.projects < 2))) return;
  calls += 1;
  const call = { project, taken: false };
  waiting.push(call);
  noteTaken();
  const over = (): void => { waiting.splice(waiting.indexOf(call), 1); };
  const run = async (): Promise<void> => {
    const { started, end } = await book.call(project);
    if (startingIn(project)) violation ??= "two agents started at once as the Collie of one project";
    if (takenIn(project)) violation ??= "an agent started while the Collie of the project runs";
    const id = `t${String(tabs.length + 1)}`;
    const tab: Tab = { project, id, called: 10 * (tabs.length + 1), pid: 0, answered: false, kept: false };
    tabs.push(tab);
    const { promise, resolve } = Promise.withResolvers<void>();
    starts.push({ tab, started, done: resolve });
    noteTaken();
    await promise;
    end();
  };
  void run().then(over, () => {
    if (!call.taken) violation ??= "a call was refused where no Collie was";
    over();
  });
};

export const rosterRead = (which: "older" | "newer"): void => {
  if (reads.length < (which === "older" ? 1 : 2)) return;
  const read = (which === "older" ? reads.shift() : reads.pop())!;
  read.answer(roster(read.saw, read.joined));
};

export const agentStarted = (): void => {
  const start = starts.shift();
  if (!start) return;
  const { tab } = start;
  tab.pid = tab.called;
  noteTaken();
  void start.started(tab.id).then(() => {
    tab.answered = true;
    // the last read of its process keeps it: one that said nothing keeps no Collie
    tab.kept = !silent;
    start.done();
  });
};

export const firstWorktree = (): void => {
  if (!bounds?.worktree || joined) return;
  joined = true;
  noteTaken();
};

/** The agent quits, or another one of its kind is started in its terminal. */
export const agentEnds = (replaced: boolean): void => {
  const tab = tabs.find(({ answered, pid }) => answered && pid !== 0);
  if (bounds === null || ended >= bounds.ends || !tab) return;
  ended += 1;
  tab.pid = replaced ? tab.called + 1 : 0;
};

export const processesUnread = (): void => {
  if (bounds === null || silences >= bounds.silences) return;
  silences += 1;
  silent = true;
};
export const processesRead = (): void => { silent = false; };

export const snapshotRead = async (): Promise<void> => {
  const known = tabs.filter(({ kept }) => kept).map(({ id }) => id);
  const { collies = [] } = await book.marked(roster(tabs.length, joined));
  for (const tab of tabs) {
    const named = collies.includes(tab.id);
    if (named && !(tab.kept && runs(tab))) violation ??= "a snapshot named an agent that was not called";
    if (!named && runs(tab) && known.includes(tab.id)) violation ??= "a snapshot left out the Collie";
  }
};

export const nothingWrongWasSeen = (): boolean => violation === null;
export const everyCallIsAnswered = (): boolean => reads.length > 0 || starts.length > 0 || waiting.length === 0;
