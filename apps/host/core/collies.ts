import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../../packages/protocol/protocol.ts";

/** The processes in front of a terminal: which one is its agent's own program, and the job there (launchedInFront). */
export interface Front { readonly pids: readonly number[]; readonly agent: number | null; readonly job: number | null }

/** herdr never gives a terminal ID out again, as it does a pane ID. */
export interface CollieRow { readonly terminal: string; readonly pid: number }
interface Collie extends CollieRow { inFront: boolean }

export type Roster = Pick<SessionSnapshot, "panes" | "workspaces">;
export interface Runtime {
  roster(): Promise<Roster>;
  /** every snapshot waits for this one; undefined (it failed, was late or named none) leaves a Collie whose process runs as it was */
  front(pane: HerdrPane): Promise<Front | undefined>;
}
/** The process a launch started, with the roster its pane was found in. */
export interface Launched { readonly roster: Roster; readonly pane: HerdrPane; readonly pid: number }

/** A repository with all its worktrees, else the one workspace. */
const projectOf = (workspace: Pick<WorkspaceInfo, "workspace_id" | "worktree">): string => workspace.worktree?.repo_key ?? workspace.workspace_id;

export interface CollieCall { readonly started: (paneId: string) => Promise<void>; readonly end: () => void }

export class CollieExists extends Error {
  readonly code = "collie_exists";
  constructor() { super("This project already has a Collie. Refresh to see it."); }
}

/**
 * The agent of each project a person called as its Collie: the process it was started as, in the terminal it was started
 * in. A terminal and a process are all that is kept, and only here, so every device, a reload and a restarted server read
 * one answer. It is the Collie while herdr lists that process in front of that terminal: an agent that quit, or another one
 * started in its place, the same kind too, is none. Its project is where its tab is now, so a worktree made later, which
 * gives the workspace its repository, leaves it the Collie.
 */
export class CollieBook {
  private collies: Collie[];
  private readonly calls = new Set<{ readonly workspaceId: string }>();

  constructor(private readonly kept: { readonly rows: readonly CollieRow[]; save(rows: readonly CollieRow[]): void }, private readonly runtime: Runtime & {
    /** launchedAgent; null: no look found it */
    launched(paneId: string): Promise<Launched | null>;
    /** the PC runs no process of this number: said also where the runtime names none in front */
    gone(pid: number): boolean;
  }) {
    this.collies = kept.rows.map((row) => ({ ...row, inFront: true }));
  }

  /** The snapshot with the panes of its Collies. The field is there with none too: it says that this server can call one. */
  readonly marked = async (snapshot: SessionSnapshot): Promise<SessionSnapshot> => ({ ...snapshot, collies: await this.panesOf(snapshot) });

  /**
   * A call of this workspace's Collie, unless its project has one or gets one now: it holds the project until its `end`.
   * `started` is told in which pane the agent started as soon as it has: later on, another one can be in front there.
   * Projects are compared in one roster, as the first worktree gives a workspace another project. It is read once this call
   * and those before it are noted: one read before could miss the Collie another device called while it was on its way.
   */
  async call(workspaceId: string): Promise<CollieCall> {
    const call = { workspaceId };
    const ahead = [...this.calls];
    this.calls.add(call);
    try {
      const earlier = [...this.collies];
      const roster = await this.runtime.roster();
      const project = projectIn(roster, workspaceId);
      const live = await this.panesOf(roster);
      if (ahead.some((other) => projectIn(roster, other.workspaceId) === project)
        || roster.panes.some((pane) => live.includes(pane.pane_id) && projectIn(roster, pane.workspace_id) === project)) throw new CollieExists();
      return { started: (paneId) => this.keep(paneId, earlier), end: () => { this.calls.delete(call); } };
    } catch (error) {
      this.calls.delete(call);
      throw error;
    }
  }

  /** An agent whose process cannot be read is kept as none: bound later, another one in its terminal could be taken for it. */
  private async keep(paneId: string, earlier: readonly Collie[]): Promise<void> {
    const launched = await this.runtime.launched(paneId);
    if (!launched) return;
    const { roster, pane, pid } = launched;
    const project = projectIn(roster, pane.workspace_id);
    const placeOf = new Map(roster.panes.map((candidate) => [candidate.terminal_id, projectIn(roster, candidate.workspace_id)]));
    this.collies = [
      // one that was called after `earlier` was listed may be missing from this roster and still be there
      ...this.collies.filter((collie) => placeOf.has(collie.terminal) ? placeOf.get(collie.terminal) !== project : !earlier.includes(collie)),
      { terminal: pane.terminal_id, pid, inFront: true },
    ];
    this.kept.save(this.collies.map(({ terminal, pid: process }) => ({ terminal, pid: process })));
  }

  /** At most one of each project: where a tab was moved to a project that has its own, the one called last. */
  private async panesOf(roster: Roster): Promise<string[]> {
    if (this.collies.length === 0) return [];
    const byProject = new Map<string, string>();
    const rows = this.collies.flatMap((collie) => {
      const pane = roster.panes.find((candidate) => candidate.terminal_id === collie.terminal);
      return pane ? [{ collie, pane }] : [];
    });
    const live = await Promise.all(rows.map(({ collie, pane }) => this.inFront(collie, pane)));
    rows.forEach(({ pane }, index) => { if (live[index]) byProject.set(projectIn(roster, pane.workspace_id), pane.pane_id); });
    return [...byProject.values()];
  }

  private async inFront(collie: Collie, pane: HerdrPane): Promise<boolean> {
    const front = await this.runtime.front(pane);
    if (front) collie.inFront = front.pids.includes(collie.pid);
    else if (this.runtime.gone(collie.pid)) collie.inFront = false;
    return collie.inFront;
  }
}

/**
 * `read` with the panes of the Collies on its snapshots: what a page is sent. The status hub's own reads go without. A
 * runtime can be replaced while the Collies are looked for (`epoch` tells): its snapshot would come after the new one's.
 */
export function namingCollies(collies: Pick<CollieBook, "marked"> | undefined, read: () => Promise<SessionSnapshot>, epoch: () => string): () => Promise<SessionSnapshot> {
  return collies ? async function named(): Promise<SessionSnapshot> {
    const before = epoch(), snapshot = await collies.marked(await read());
    return epoch() === before ? snapshot : named();
  } : read;
}

function projectIn(roster: Roster, workspaceId: string): string {
  const workspace = roster.workspaces.find((candidate) => candidate.workspace_id === workspaceId);
  return workspace ? projectOf(workspace) : workspaceId;
}
