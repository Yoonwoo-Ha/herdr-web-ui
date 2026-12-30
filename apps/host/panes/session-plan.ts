import { paneSessionKey } from "../../../packages/protocol/live-session.ts";
import type { ConversationMetadata, HerdrPane, PaneContext, PlanStep, PlanSummary } from "../../../packages/protocol/protocol.ts";
import type { ServedStatus } from "../approvals/codex-status.ts";
import { rolloutThread } from "../agents/codex/codex.ts";
import { planSummary } from "../../../packages/protocol/plans.ts";
import { planState, readPlan, type PlanSource } from "./session-plan-reader.ts";
import { plain } from "../agents/claude/claude-subagent-files.ts";
import { PIECE, piece } from "../platform/pieces.ts";
export { forgetPlans, readPlan, type PlanSource } from "./session-plan-reader.ts";

export { planSummary } from "../../../packages/protocol/plans.ts";

export interface SessionPlanDeps {
  claudePath: (paneId: string) => string | null;
  omoPath?: (paneId: string) => string | null;
  codexPath: (pane: HerdrPane) => Promise<string | null>;
  /** What the Codex server Ovis started in a pane says of its thread (approvals/codex.ts servedStatus). */
  codexServed?: (paneId: string) => ServedStatus | null;
  onChange: (paneId: string, summary: PlanSummary | null) => void;
  onContext?: (paneId: string, context: PaneContext | null) => void;
  claudeWindow?: (transcriptPath: string, model: string | null) => number | null;
  now?: () => number;
  retryMs?: number;
  relocateMs?: number;
  pollMs?: number;
}

interface Tracked {
  key: string;
  unnamedKey: string | undefined;
  at: number;
  where: { source: PlanSource; path: string } | null;
  sig: string | null;
  /** So many bytes of its record were not read at the last look. */
  unread: number;
  summary: PlanSummary | null;
  metadata: ConversationMetadata | null;
  context: PaneContext | null;
}

export class SessionPlans {
  private readonly panes = new Map<string, Tracked>();
  private readonly wanted = new Map<string, string>();
  private refreshed = false;
  private readonly looking = new Map<string, { key: string }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private due = false;
  private reading = false;
  private readonly now: () => number;

  constructor(private readonly deps: SessionPlanDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.stopped = false;
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      if (this.reading) this.due = true;
      else if (this.poll()) void this.catchUp();
    }, this.deps.pollMs ?? 2000);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.looking.clear();
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  summaryOf(paneId: string): PlanSummary | null {
    return this.panes.get(paneId)?.summary ?? null;
  }

  contextOf(paneId: string): PaneContext | null {
    return this.panes.get(paneId)?.context ?? null;
  }

  planOf(pane: HerdrPane | undefined): PlanStep[] | null {
    const where = pane !== undefined && this.known(pane) ? this.panes.get(pane.pane_id)?.where : null;
    return where ? readPlan(where.source, where.path, { left: 0 }) : null;
  }

  known(pane: HerdrPane): boolean {
    const tracked = this.panes.get(pane.pane_id);
    if (tracked?.where == null) return false;
    const key = keyOf(pane);
    if (tracked.key === key) return true;
    // herdr-core's own row names no Claude session, only the roster's does: a row without one is
    // the tracked pane while its terminal, agent and folder are the same. Tracking it again under
    // its own key made the roster's row lose its plan each time an open plan list was read.
    return pane.agent_session == null && tracked.unnamedKey === key;
  }

  /** Omission retains details on the wire. Explicitly clear them on a handoff,
   * but send no status on a retired address after a move or close. */
  forget(paneId: string, mode: "handoff" | "retired" = "handoff"): void {
    const previous = this.panes.get(paneId);
    this.wanted.delete(paneId);
    this.looking.delete(paneId);
    this.panes.delete(paneId);
    if (!previous || mode === "retired") return;
    if (previous.summary !== null) this.deps.onChange(paneId, null);
    if (previous.context !== null) this.deps.onContext?.(paneId, null);
  }

  async refresh(panes: HerdrPane[]): Promise<void> {
    if (this.stopped) return;
    this.wanted.clear();
    this.refreshed = true;
    for (const pane of panes) if (pane.agent === "claude" || pane.agent === "codex" || pane.agent === "omo") this.wanted.set(pane.pane_id, keyOf(pane));
    for (const [id, read] of this.looking) if (this.wanted.get(id) !== read.key) this.looking.delete(id);
    for (const id of this.panes.keys()) if (!this.wanted.has(id)) this.forget(id);
    await Promise.all(panes.map((pane) => this.ensure(pane)));
  }

  async ensure(pane: HerdrPane, asked = false): Promise<void> {
    if (this.stopped) return;
    if (pane.agent !== "claude" && pane.agent !== "codex" && pane.agent !== "omo") return;
    const key = keyOf(pane);
    if (pane.agent === "omo") {
      const path = this.deps.omoPath?.(pane.pane_id) ?? null;
      this.track(pane.pane_id, key, path === null ? null : { source: "omo-session", path });
      return;
    }
    if (pane.agent === "claude") {
      const path = this.deps.claudePath(pane.pane_id);
      this.track(pane.pane_id, key, path === null ? null : { source: "claude-transcript", path }, keyOf({ ...pane, agent_session: null }));
      return;
    }
    const tracked = this.panes.get(pane.pane_id);
    const due = !tracked || tracked.key !== key || this.now() - tracked.at >= (tracked.where === null ? this.deps.retryMs ?? 15_000 : this.deps.relocateMs ?? 30_000);
    if (!due || this.looking.get(pane.pane_id)?.key === key) return;
    const read = { key };
    this.looking.set(pane.pane_id, read);
    try {
      const path = await this.deps.codexPath(pane).catch(() => null);
      if (this.stopped || this.looking.get(pane.pane_id) !== read || (!asked && this.refreshed && this.wanted.get(pane.pane_id) !== key)) return;
      this.track(pane.pane_id, key, path === null ? null : { source: "codex-transcript", path });
    } finally {
      if (this.looking.get(pane.pane_id) === read) this.looking.delete(pane.pane_id);
    }
  }

  private track(paneId: string, key: string, where: { source: PlanSource; path: string } | null, unnamedKey?: string): void {
    const current = this.panes.get(paneId);
    const same = current !== undefined && current.where?.path === where?.path && current.where?.source === where?.source;
    const sameSession = same && current.key === key;
    this.panes.set(paneId, { key, unnamedKey, at: this.now(), where, sig: sameSession ? current.sig : null, unread: same ? current.unread : 0, summary: same ? current.summary : null, metadata: sameSession ? current.metadata : null, context: sameSession ? current.context : null });
    if (current && !same && current.summary !== null) this.deps.onChange(paneId, null);
    if (current && !sameSession && current.context !== null) this.deps.onContext?.(paneId, null);
  }

  /**
   * What a look left unread, a piece after the other: after a start that is every transcript from its beginning. Nobody waits
   * for it, so it rests after each for as long as that took, and holds up nobody else who reads.
   */
  private async catchUp(): Promise<void> {
    this.reading = true;
    try {
      for (let more = true; (more || this.due) && !this.stopped;) {
        more = await piece(() => {
          if (this.stopped) return false;
          // while a long one is read, the others are looked at as often as ever
          const on = !this.due;
          this.due = false;
          return this.poll(on);
        }, true);
      }
    } finally { this.reading = false; }
  }

  /** Reads a piece of what is new, the least first, and says whether there is more. `on`: only goes on with what the last looks found. */
  poll(on = false): boolean {
    const budget = { left: PIECE };
    let more = false;
    for (const [paneId, tracked] of [...this.panes].sort(([, a], [, b]) => a.unread - b.unread)) {
      if (on && (tracked.where === null || tracked.sig !== null)) continue;
      if (on && budget.left <= 0) return true;
      if (tracked.where === null) {
        tracked.metadata = null;
        this.tellSummary(paneId, tracked, null);
      } else {
        const stat = plain(tracked.where.path);
        const sig = stat === null ? null : `${stat.id}:${stat.size}`;
        if (sig === null || sig !== tracked.sig) {
          const read = planState(tracked.where.source, tracked.where.path, budget);
          tracked.unread = read.unread;
          tracked.sig = read.behind ? null : sig;
          // one that cannot be read now is tried at the next look
          if (read.behind && budget.left < PIECE) more = true;
          if (read.steps !== null || !read.behind) {
            tracked.metadata = read.metadata;
            this.tellSummary(paneId, tracked, planSummary(read.steps));
          }
        }
      }
      this.tellContext(paneId, tracked);
    }
    return more;
  }

  private tellSummary(paneId: string, tracked: Tracked, summary: PlanSummary | null): void {
    if (JSON.stringify(summary) === JSON.stringify(tracked.summary)) return;
    tracked.summary = summary;
    this.deps.onChange(paneId, summary);
  }

  /** The Codex server of `paneId` said something new of its thread: its context is told at once. */
  servedChanged(paneId: string): void {
    const tracked = this.panes.get(paneId);
    if (tracked !== undefined) this.tellContext(paneId, tracked);
  }

  private tellContext(paneId: string, tracked: Tracked): void {
    const read = tracked.metadata?.context ?? null;
    const window = read !== null && tracked.where?.source === "claude-transcript" ? this.deps.claudeWindow?.(tracked.where.path, tracked.metadata?.model ?? null) ?? null : null;
    const context = this.servedContext(paneId, tracked) ?? (read === null ? null : window === null ? read : { ...read, window });
    if (JSON.stringify(context) === JSON.stringify(tracked.context)) return;
    tracked.context = context;
    this.deps.onContext?.(paneId, context);
  }

  /** The context the pane's Codex server said, while the rollout read is that thread's (its name carries the thread). */
  private servedContext(paneId: string, tracked: Tracked): PaneContext | null {
    if (tracked.where?.source !== "codex-transcript") return null;
    const served = this.deps.codexServed?.(paneId) ?? null;
    return served !== null && rolloutThread(tracked.where.path) === served.threadId.toLowerCase() ? served.context : null;
  }
}

const keyOf = (pane: HerdrPane): string => `${paneSessionKey(pane)}\0${pane.cwd ?? ""}`;
