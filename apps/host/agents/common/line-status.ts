/**
 * The line status engine: the status of an agent pane read from the session file the agent appends to, one record a
 * line, through the agent's own reducer (`turnAfter`). OmO, GJC and Letta Code each compose it with their identity,
 * reducer and background count (omo-status.ts, gjc-status.ts, letta-status.ts).
 */
import { closeSync, fstatSync, openSync } from "node:fs";
import { basename } from "node:path";

import { paneSessionKey } from "../../../../packages/protocol/live-session.ts";
import { continuedStatusSession, differentStatusSession } from "../../../../packages/protocol/agent-status.ts";
import { readOmoLinesCooperatively, type OmoLine } from "./omo-records.ts";

import type { AgentStatus, HerdrPane, OmoTask, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { OmoAsks } from "./omo-ask.ts";
import type { OmoDetachedCell } from "./omo-detached.ts";
import { omoJobCount, omoJobTasks, type OmoJobs } from "./omo-jobs.ts";

export interface OmoTurn {
  status: "working" | "idle" | null;
  failed?: boolean;
  unreadable?: boolean;
  at: number | null;
  asks: OmoAsks;
  detached?: readonly OmoDetachedCell[] | undefined;
  jobs?: OmoJobs | undefined;
}

export const noTurn = (): OmoTurn => ({ status: null, at: null, asks: [] });

export type OmoPaneStatus = "working" | "idle" | "blocked";

export type OmoRest = "failed" | "failed-before" | "answered";

export function omoSessionId(path: string): string | null {
  return basename(path).match(/_([A-Za-z0-9-]{8,128})\.jsonl$/)?.[1] ?? null;
}

export interface OmoPane { path: string | null; startedAt: number | null }

export interface OmoFile {
  stat: (path: string) => { size: number; id: string } | null;
  lines: (path: string, from: number, size: number, each: (line: OmoLine) => void, current: () => boolean) => number | Promise<number>;
}

export interface OmoStatusDeps {
  discover: (panes: HerdrPane[]) => Promise<Map<string, OmoPane>>;
  snapshot: () => Promise<SessionSnapshot>;
  onChange: (paneId: string, status: AgentStatus, background: number, turn: boolean, rest?: OmoRest) => void;
  onFound?: (paneId: string, again: boolean) => void;
  /** discovery no longer finds the agent's process in a pane it held: none there, or another (both starts known) */
  onLost?: (paneId: string) => void;
  agent: string;
  aliases: readonly string[];
  turnAfter: (turn: OmoTurn, line: OmoLine) => OmoTurn;
  ready?: (tracked: { status: OmoPaneStatus; turn: OmoTurn; available: boolean; complete: boolean }) => boolean;
  staleIsFailure?: boolean;
  file?: OmoFile;
  background: (cwd: string) => Map<string, number>;
  moveBackground?: (cwd: string) => Map<string, number> | null;
  pollMs?: number;
  refreshKey?: (pane: HerdrPane) => string;
  refreshMs?: number;
  now?: () => number;
}

interface Owner {
  terminal: string | undefined;
  agent: HerdrPane["agent"];
  session: HerdrPane["agent_session"];
}

interface Tracked extends OmoPane {
  owner: Owner;
  cwd: string;
  sessionCwd?: string;
  sessionId?: string;
  offset: number;
  size: number;
  id: string;
  retell: boolean;
  turn: OmoTurn;
  status: OmoPaneStatus;
  failed: boolean;
  failedAt: number | null;
  history: boolean;
  background: number;
  detached: readonly OmoDetachedCell[];
  available: boolean;
  complete: boolean;
  polled: boolean;
  authoritative: boolean;
}

/** What survives a temporary gap in discovery. The next read must establish its own file position. */
type Prior = Pick<Tracked, "owner" | "startedAt" | "status" | "failed" | "failedAt" | "background" | "detached"> & { path: string };

const FILES: OmoFile = {
  stat: (path) => { try { const fd = openSync(path, "r"); try { const stat = fstatSync(fd); return { size: stat.size, id: `${stat.dev}:${stat.ino}` }; } finally { closeSync(fd); } } catch { return null; } },
  lines: (path, from, size, each, current) => {
    let fd: number;
    try { fd = openSync(path, "r"); } catch { return from; }
    try {
      const read = readOmoLinesCooperatively(fd, from, size, each, current);
      if (read instanceof Promise) return read.catch(() => from).finally(() => closeSync(fd));
      closeSync(fd);
      return read;
    } catch { closeSync(fd); return from; }
  },
};

const STALE_TURN_MS = 2000;
/** The longest the file's rest is held after a run told began: OmO's retries came 2 to 9 s apart (approvals/omo.ts). */
const RUN_HOLD_MS = 60_000;

export class OmoStatus {
  private readonly panes = new Map<string, Tracked>();
  private readonly last = new Map<string, Prior>();
  /**
   * Panes whose OmO's extension told a run began (approvals/omo.ts): the session file it was told for, whether that file
   * has read the turn running since, when it first read rest since the latest run began, and where the file was when the
   * run's end was told.
   */
  private readonly running = new Map<string, { path: string | null; ran: boolean; restSince: number | null; expired?: boolean; endedAt: { id: string; size: number } | null }>();
  private refreshedAt = -Infinity;
  private refreshedFor: string | null = null;
  private requested: string | null = null;
  private refreshing: Promise<void> | null = null;
  private readonly reading = new Map<Tracked, Promise<void>>();
  private generation = 0;
  private readGeneration = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private ticks = 0;
  private readonly file: OmoFile;
  private readonly background: NonNullable<OmoStatusDeps["background"]>;
  private readonly now: () => number;
  private readonly refreshMs: number;
  private readonly agent: string;
  private readonly aliases: readonly string[];
  private readonly turnAfter: NonNullable<OmoStatusDeps["turnAfter"]>;
  private readonly ready: NonNullable<OmoStatusDeps["ready"]>;
  private readonly staleIsFailure: boolean;

  constructor(private readonly deps: OmoStatusDeps) {
    this.file = deps.file ?? FILES;
    this.background = deps.background;
    this.now = deps.now ?? Date.now;
    this.refreshMs = deps.refreshMs ?? 5000;
    this.agent = deps.agent;
    this.aliases = deps.aliases;
    this.turnAfter = deps.turnAfter;
    this.ready = deps.ready ?? (() => true);
    this.staleIsFailure = deps.staleIsFailure ?? false;
  }

  /** Watches with no browser connected too: web push depends on it. */
  start(): void {
    this.stopped = false;
    if (this.timer !== null) return;
    const pollMs = this.deps.pollMs ?? 1000;
    const every = Math.max(1, Math.round(this.refreshMs / pollMs));
    this.timer = setInterval(() => {
      void this.poll();
      const generation = this.generation;
      if (++this.ticks % every === 0) void this.deps.snapshot().then((snapshot) => {
        if (generation === this.generation) return this.refresh(snapshot.panes);
      }).catch(() => undefined);
    }, pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.generation += 1;
    this.readGeneration += 1;
  }

  private authoritative(tracked: Tracked): boolean {
    return tracked.path !== null && this.ready(tracked);
  }

  tracks(paneId: string): boolean {
    const tracked = this.panes.get(paneId);
    return tracked !== undefined && this.authoritative(tracked);
  }

  runs(paneId: string): boolean {
    return this.panes.has(paneId);
  }

  backgroundOf(paneId: string): number {
    return this.panes.get(paneId)?.background ?? 0;
  }

  /** A move needs a complete read of the session its holder verified, even during the discovery cache window. */
  async moveStatus(paneId: string, path: string | null, pending?: string | null, identity?: string): Promise<OmoPaneStatus | null> {
    const tracked = this.panes.get(paneId);
    if (this.stopped || !tracked || tracked.path !== path) return null;
    if (path !== null) {
      await this.poll(paneId);
      if (this.stopped || this.panes.get(paneId) !== tracked || !tracked.available || !tracked.complete || !tracked.authoritative) return null;
      if (tracked.status !== "idle") return tracked.status;
      if (tracked.turn.status === "working" || tracked.turn.unreadable) return null;
    }
    const session = path === null ? pending : tracked.sessionId;
    const cwd = tracked.sessionCwd ?? tracked.cwd;
    if (!session || !cwd) return null;
    // A start hook can precede the first write. The UI waits for that write before showing RUN.
    if (this.running.has(paneId) || tracked.background > 0) return "working";
    const tasks = (this.deps.moveBackground ?? this.background)(cwd);
    if (tasks === null) return null;
    if (path !== null) {
      const file = this.file.stat(path);
      if (!file || file.id !== tracked.id || file.size !== tracked.offset || (identity !== undefined && identity !== file.id)) return null;
    }
    return (tasks.get(session) ?? 0) > 0 ? "working" : "idle";
  }

  jobsOf(paneId: string): OmoTask[] {
    const tracked = this.panes.get(paneId);
    return tracked === undefined ? [] : omoJobTasks(tracked.turn.jobs, tracked.startedAt);
  }

  /** The pane's open detached work (a GJC session's background jobs) its background count was last read from, as running tasks. */
  detachedOf(paneId: string): OmoTask[] {
    return (this.panes.get(paneId)?.detached ?? []).map((cell) => ({
      id: cell.id, title: cell.id, category: /^bg_\d+$/.test(cell.id) ? "bash" : "subagent", model: null, status: "running",
      started_at: new Date(cell.at).toISOString(), ended_at: null, turns: null, tool_calls: null, tokens: null, detail_kind: null,
    }));
  }

  pathOf(paneId: string): string | null {
    return this.panes.get(paneId)?.path ?? null;
  }

  /** the session a pane's agent holds and when its process started, while discovery finds it there */
  lifeOf(paneId: string): { path: string | null; startedAt: number | null } | undefined {
    const tracked = this.panes.get(paneId);
    return tracked && { path: tracked.path, startedAt: tracked.startedAt };
  }

  sessionOf(paneId: string): { cwd: string; sessionId: string } | null {
    const tracked = this.panes.get(paneId);
    const sessionId = tracked?.path == null ? null : omoSessionId(tracked.path);
    const cwd = tracked?.sessionCwd ?? tracked?.cwd;
    return cwd && sessionId !== null ? { cwd, sessionId } : null;
  }

  /** A passive read may arrive before discovery sees a terminal or program change.
   * A wrapper can legitimately run a provider under another name. */
  private matches(owner: Owner, pane: HerdrPane): boolean {
    if (owner.terminal && pane.terminal_id && owner.terminal !== pane.terminal_id) return false;
    if (pane.agent !== owner.agent && pane.agent !== this.agent && !this.aliases.includes(pane.agent ?? "")) return false;
    const session = pane.agent_session;
    return !owner.session || session?.agent !== this.agent || !differentStatusSession(owner.session, session);
  }

  async refresh(panes: HerdrPane[]): Promise<void> {
    if (this.stopped) return;
    const key = JSON.stringify(panes.map(pane => [
      pane.pane_id, paneSessionKey(pane), pane.cwd, pane.foreground_cwd, this.deps.refreshKey?.(pane),
    ]));
    // Coalesce equal requests. A changed roster retires an unfinished lookup,
    // even if the pane IDs change back before the lookup returns.
    if (this.requested !== key) {
      this.requested = key;
      this.generation++;
    }
    const generation = this.generation;
    if (key === this.refreshedFor && this.now() - this.refreshedAt < this.refreshMs) {
      await Promise.all(this.reading.values());
      return;
    }
    if (this.refreshing) {
      await this.refreshing;
      if (this.stopped || generation !== this.generation) return;
      if (key !== this.refreshedFor) return this.refresh(panes);
      await this.poll();
      return;
    }
    this.refreshing = (async () => {
      const found = await this.deps.discover(panes);
      if (this.stopped || generation !== this.generation) return;
      const rows = new Map(panes.map(pane => [pane.pane_id, pane]));
      for (const [paneId, gone] of this.panes) {
        if (found.has(paneId)) continue;
        this.remember(paneId, gone);
        this.panes.delete(paneId);
        this.deps.onLost?.(paneId);
      }
      for (const paneId of [...this.last.keys()]) if (!rows.has(paneId)) this.last.delete(paneId);
      for (const [id, pane] of found) this.adopt(id, pane, rows.get(id));
      this.refreshedFor = key;
      this.refreshedAt = this.now();
    })().finally(() => { this.refreshing = null; });
    await this.refreshing;
    if (generation === this.generation) await this.poll();
  }

  /** Bind discovery to a terminal before deciding which transcript evidence can continue. */
  private adopt(id: string, pane: OmoPane, row: HerdrPane | undefined): void {
    let before = this.panes.get(id);
    let previous = before?.owner ?? this.last.get(id)?.owner;
    if (previous && row && !this.matches(previous, row)) {
      this.panes.delete(id);
      this.last.delete(id);
      this.running.delete(id);
      if (before) this.deps.onLost?.(id);
      before = undefined;
      previous = undefined;
    }
    const reported = row?.agent_session;
    const owner: Owner = {
      terminal: row?.terminal_id || previous?.terminal,
      agent: row?.agent,
      session: continuedStatusSession(previous?.session, reported?.agent === this.agent ? reported : undefined),
    };
    if (!before) this.deps.onFound?.(id, this.last.has(id));
    const restarted = before?.startedAt != null && pane.startedAt !== null && pane.startedAt !== before.startedAt;
    if (restarted) this.deps.onLost?.(id);
    if (before && before.path === pane.path) {
      before.owner = owner;
      before.startedAt = pane.startedAt ?? before.startedAt;
    } else {
      if (before) this.remember(id, before);
      const prior = this.last.get(id);
      const same = prior !== undefined && prior.path === pane.path;
      const startedAt = pane.startedAt ?? before?.startedAt ?? (same ? prior.startedAt : null);
      this.panes.set(id, {
        ...pane, owner, startedAt, cwd: row?.cwd ?? "",
        offset: -1, size: -1, id: "", history: false, turn: noTurn(),
        retell: prior !== undefined, status: prior?.status ?? "idle",
        failed: same && prior.failed, failedAt: same ? prior.failedAt : null,
        background: same && !restarted ? prior.background : 0,
        detached: same && !restarted ? prior.detached : [],
        available: false, complete: false, authoritative: false,
        polled: this.deps.ready !== undefined && (before?.polled === true || prior !== undefined),
      });
    }
    if (pane.path !== null) this.last.delete(id);
  }

  private remember(id: string, tracked: Tracked): void {
    const { path, owner, startedAt, status, failed, failedAt, background, detached } = tracked;
    if (path !== null) this.last.set(id, { path, owner, startedAt, status, failed, failedAt, background, detached });
  }

  named(paneId: string, agent: string | null): boolean {
    if (agent === null || agent === this.agent || this.aliases.includes(agent)) return false;
    this.running.delete(paneId);
    const held = this.panes.delete(paneId);
    const remembered = this.last.delete(paneId);
    if (!held && !remembered) return false;
    this.generation += 1;
    this.refreshedFor = null;
    return true;
  }

  /** What the extension of an OmO Ovis started in `paneId` told of its run. */
  told(paneId: string, turn: "began" | "ended"): void {
    const run = this.running.get(paneId);
    const tracked = this.panes.get(paneId);
    if (turn === "began") {
      // a retry's run goes on with the turn as it is, its minute of rest counted from its start. One told after the
      // file published the turn's rest, the file not written since (its relay was late), holds nothing until the file
      // reads a turn running
      if (run !== undefined && !run.expired && run.endedAt === null && run.path === (tracked?.path ?? null)) { run.restSince = null; return; }
      const file = tracked?.path == null ? null : this.file.stat(tracked.path);
      const written = file !== null && (file.id !== tracked!.id || file.size > tracked!.offset);
      this.running.set(paneId, { path: tracked?.path ?? null, ran: tracked !== undefined && (tracked.status !== "idle" || written), restSince: null, endedAt: null });
      return;
    }
    // held until a read of the file covers what it held when the end was told: a read begun before has not seen it
    const file = tracked?.path == null ? null : this.file.stat(tracked.path);
    if (run === undefined || file === null) this.running.delete(paneId);
    else run.endedAt = file;
  }

  /**
   * Whether the file's rest is held for a run told began, which the file read running: until a read covers the file
   * as it was when its end was told, and for RUN_HOLD_MS of rest since the latest run began at most. A run told for
   * another session file (OmO started anew in the pane) holds nothing.
   */
  private holds(paneId: string, tracked: Tracked): boolean {
    const run = this.running.get(paneId);
    if (run === undefined) return false;
    if (run.path !== null && run.path !== tracked.path) { this.running.delete(paneId); return false; }
    run.path ??= tracked.path;
    const read = run.endedAt !== null && (tracked.id !== run.endedAt.id || tracked.offset >= run.endedAt.size);
    run.restSince ??= this.now();
    if (read) { this.running.delete(paneId); return false; }
    // Expiry releases the display, but a move still needs the extension's end.
    if (this.now() - run.restSince >= RUN_HOLD_MS) run.expired = true;
    return !run.expired && run.ran;
  }

  ended(paneId: string): void {
    this.running.delete(paneId);
    this.panes.delete(paneId);
    this.last.delete(paneId);
    this.generation += 1;
    this.refreshedFor = null;
  }

  poll(only?: string): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const counts = new Map<string, Map<string, number>>();
    const pending: Promise<void>[] = [];
    for (const [paneId, tracked] of this.panes) {
      if (only !== undefined && only !== paneId) continue;
      const reading = this.reading.get(tracked);
      if (reading) { pending.push(reading); continue; }
      if (tracked.path === null) { this.noteAuthority(tracked); continue; }
      const path = tracked.path;
      const stat = this.file.stat(path);
      tracked.available = stat !== null;
      if (stat === null) { tracked.complete = false; this.noteAuthority(tracked); continue; }
      const { size } = stat;
      const generation = this.readGeneration;
      const current = () => generation === this.readGeneration && this.panes.get(paneId) === tracked;
      let invalidated = false;
      const readable = () => {
        if (!current() || invalidated) return false;
        const latest = this.file.stat(path);
        invalidated = latest === null || latest.id !== stat.id || latest.size < size;
        return !invalidated;
      };
      const next = { ...tracked };
      let offset: number | Promise<number> = tracked.offset;
      if (tracked.offset <= 0 || size < tracked.offset || stat.id !== tracked.id) offset = this.readFrom(next, path, size, readable);
      // also what a read that failed left unread
      else if (size !== tracked.size || tracked.offset < size) offset = this.file.lines(path, tracked.offset, size, (line) => { next.turn = this.turnAfter(next.turn, line); }, readable);
      const publish = (offset: number, latest = stat) => {
        if (!current()) return;
        tracked.turn = next.turn;
        tracked.history = next.history;
        if (next.sessionCwd === undefined) delete tracked.sessionCwd;
        else tracked.sessionCwd = next.sessionCwd;
        if (next.sessionId === undefined) delete tracked.sessionId;
        else tracked.sessionId = next.sessionId;
        tracked.offset = offset;
        tracked.size = size;
        tracked.id = stat.id;
        tracked.complete = offset >= latest.size;
        this.publish(paneId, tracked, counts);
      };
      if (offset instanceof Promise) {
        tracked.complete = false;
        if (tracked.polled) this.noteAuthority(tracked);
        const reading = offset.then((offset) => {
          if (!current()) return;
          const latest = this.file.stat(path);
          if (invalidated || latest === null || latest.id !== stat.id || latest.size < size) {
            tracked.offset = -1;
            tracked.available = false;
            tracked.complete = false;
            this.noteAuthority(tracked);
            return;
          }
          publish(offset, latest);
        }).finally(() => { this.reading.delete(tracked); });
        this.reading.set(tracked, reading);
        pending.push(reading);
      } else publish(offset);
    }
    return Promise.all(pending).then(() => undefined);
  }

  private publish(paneId: string, tracked: Tracked, counts: Map<string, Map<string, number>>): void {
    if (tracked.turn.status === null && tracked.offset < tracked.size) { this.noteAuthority(tracked); return; }
    const stale = tracked.turn.status === "working" && tracked.turn.at !== null && tracked.startedAt !== null && tracked.turn.at < tracked.startedAt - STALE_TURN_MS;
    if (this.staleIsFailure && stale && tracked.turn.asks.length > 0) tracked.turn = { ...tracked.turn, asks: [] };
    const read: OmoPaneStatus = tracked.turn.asks.length > 0 ? "blocked" : tracked.turn.status === "working" && !stale ? "working" : "idle";
    const run = this.running.get(paneId);
    if (read !== "idle" && run !== undefined) { run.ran = true; run.restSince = null; }
    const status: OmoPaneStatus = read === "idle" && this.holds(paneId, tracked) ? "working" : read;
    const sessionId = tracked.path === null ? null : omoSessionId(tracked.path);
    const cwd = tracked.sessionCwd ?? tracked.cwd;
    if (!counts.has(cwd)) counts.set(cwd, cwd ? this.background(cwd) : new Map());
    const detached = tracked.turn.detached?.filter((cell) => tracked.startedAt === null || cell.at >= tracked.startedAt) ?? [];
    const background = (sessionId ? counts.get(cwd)!.get(sessionId) ?? 0 : 0) + detached.length + omoJobCount(tracked.turn.jobs, tracked.startedAt);
    const failed = status === "idle" && (tracked.turn.failed === true || (this.staleIsFailure && stale));
    const answered = tracked.failed && tracked.failedAt !== null && status === "idle" && !failed && tracked.turn.status === "idle"
      && tracked.turn.at !== null && tracked.turn.at > tracked.failedAt;
    const rest: OmoRest | undefined = failed ? (tracked.history ? "failed-before" : "failed") : answered ? "answered" : undefined;
    const turn = status !== tracked.status || failed !== tracked.failed || (tracked.retell && status !== "idle");
    tracked.retell = false;
    const changed = turn || background !== tracked.background;
    tracked.status = status;
    tracked.failed = failed;
    tracked.failedAt = failed ? tracked.turn.at : null;
    tracked.history = false;
    tracked.background = background;
    tracked.detached = detached;
    const regained = this.noteAuthority(tracked);
    if ((changed || regained) && this.ready(tracked)) this.deps.onChange(paneId, status, background, turn || regained, rest);
  }

  private noteAuthority(tracked: Tracked): boolean {
    const authoritative = this.authoritative(tracked);
    const regained = tracked.polled && authoritative && !tracked.authoritative;
    tracked.authoritative = authoritative;
    tracked.polled = true;
    return regained;
  }

  private readFrom(tracked: Tracked, path: string, size: number, current: () => boolean): number | Promise<number> {
    tracked.turn = noTurn();
    tracked.history = true;
    delete tracked.sessionCwd;
    delete tracked.sessionId;
    let first = true;
    return this.file.lines(path, 0, size, (line) => {
      if (first && "text" in line) {
        try {
          const header = JSON.parse(line.text) as { type?: unknown; cwd?: unknown; id?: unknown };
          if (header?.type === "session" && typeof header.id === "string") tracked.sessionId = header.id;
          if (header?.type === "session" && typeof header.cwd === "string" && header.cwd.trim()) tracked.sessionCwd = header.cwd;
        } catch { /* a torn header leaves the pane cwd as the fallback */ }
      }
      first = false;
      tracked.turn = this.turnAfter(tracked.turn, line);
    }, current);
  }

  apply<T extends { panes: HerdrPane[]; agents?: SessionSnapshot["agents"] }>(snapshot: T): T {
    if (this.panes.size === 0) return snapshot;
    // The legacy agent row may omit its terminal or session. Decide from the pane once.
    const eligible = new Map<string, Tracked>();
    for (const pane of snapshot.panes) {
      const tracked = this.panes.get(pane.pane_id);
      if (tracked && this.matches(tracked.owner, pane)) eligible.set(pane.pane_id, tracked);
    }
    if (eligible.size === 0) return snapshot;
    const own = <P extends { pane_id: string; agent_status: AgentStatus }>(entry: P): P => {
      const tracked = eligible.get(entry.pane_id);
      if (!tracked) return entry;
      return { ...entry, agent: this.agent, ...(this.authoritative(tracked) ? { agent_status: tracked.status } : {}) };
    };
    return { ...snapshot, panes: snapshot.panes.map(own), ...(snapshot.agents ? { agents: snapshot.agents.map(own) } : {}) };
  }
}
