import { stat } from "node:fs/promises";
import { continuedStatusSession, differentStatusSession } from "../../../../packages/protocol/agent-status.ts";
import type { AgentSessionInfo, HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { CodexTurnEnd } from "./codex-turn-end.ts";

/** how long a first look that found no rollout waits before the one more it is given */
const RETRY_MS = 2000;

export interface CodexTurnEndsDeps {
  /** how the turn of a Codex Ovis started on its own app server ended, as that server said (apps/host/approvals/codex.ts) */
  served: (paneId: string) => "running" | "answered" | "failed" | null;
  snapshot: () => Promise<SessionSnapshot>;
  /** the pane's transcript among `seen`'s panes: only a Codex rollout (`codex-transcript`) is read */
  transcript: (paneId: string, seen: SessionSnapshot) => Promise<{ source: string; path: string }>;
  lastTurnEnd: (path: string) => Promise<CodexTurnEnd>;
  /** a turn's end was read: the hub tells it, a failure once and an answer after one */
  ended: (paneId: string, end: "answered" | "failed") => void;
}

/**
 * How each Codex pane's turn ended, which herdr does not say: it calls a turn that failed DONE as it calls one that
 * answered. The end is the app server's word where Ovis started the Codex on one, and the last turn of the pane's
 * rollout otherwise, looked for once herdr reads the pane at rest. The hub (apps/host/core/status.ts) tells what is found.
 */
export class CodexTurnEnds {
  private readonly failedPanes = new Set<string>();
  /** the snapshot read under way when each failure was told (beginRead) */
  private readonly failedAt = new Map<string, number>();
  /** the rollout last looked at for the pane's turn and its size then; `null`: the pane has none to read */
  private readonly looked = new Map<string, { path: string; size: number; pending: boolean } | null>();
  private readonly looking = new Map<string, { turn: number; done: Promise<void> }>();
  private readonly retryAt = new Map<string, number>();
  /** each pane's turn herdr read at work as a Codex: its number, so a look begun for an earlier one tells nothing */
  private readonly turns = new Map<string, number>();
  private readonly sessions = new Map<string, AgentSessionInfo>();
  private turn = 0;
  private reads = 0;

  constructor(private readonly deps: CodexTurnEndsDeps) {}

  /** A snapshot read begins: a failure told from here on is newer than what that read shows (failedBefore). */
  beginRead(): number {
    return ++this.reads;
  }

  /** herdr reads the pane at work as a Codex (`began`: a turn whose end is to be read), or no Codex's turn is there. */
  working(paneId: string, began: boolean): void {
    this.failedPanes.delete(paneId);
    this.failedAt.delete(paneId);
    this.looked.delete(paneId);
    this.retryAt.delete(paneId);
    this.sessions.delete(paneId);
    if (began) this.turns.set(paneId, ++this.turn); else this.turns.delete(paneId);
  }

  /** Another Codex session in the pane than the turn began in: that turn is not the one there now. */
  noteSession(pane: HerdrPane): void {
    const session = pane.agent_session;
    if (session?.agent !== "codex" || !this.turns.has(pane.pane_id)) return;
    const before = this.sessions.get(pane.pane_id);
    if (before && differentStatusSession(before, session)) this.working(pane.pane_id, false);
    else this.sessions.set(pane.pane_id, continuedStatusSession(before, session));
  }

  turnOf(paneId: string): number | undefined {
    return this.turns.get(paneId);
  }

  failed(paneId: string): boolean {
    return this.failedPanes.has(paneId);
  }

  get anyFailed(): boolean {
    return this.failedPanes.size > 0;
  }

  /** whether the failure told of the pane, if any, was told before the snapshot read `read` began */
  failedBefore(paneId: string, read: number): boolean {
    return (this.failedAt.get(paneId) ?? -1) < read;
  }

  /** the last look found the turn still running, or is to be made once more */
  unsettled(paneId: string): boolean {
    return this.looked.get(paneId)?.pending === true || this.retryAt.has(paneId);
  }

  fail(paneId: string): void {
    this.failedPanes.add(paneId);
    this.failedAt.set(paneId, this.reads);
  }

  /** The turn answered: whether a failure was told of it, which is over. */
  answer(paneId: string): boolean {
    this.failedAt.delete(paneId);
    return this.failedPanes.delete(paneId);
  }

  rest(paneId: string, snapshot?: SessionSnapshot): Promise<void> {
    const known = this.looked.get(paneId);
    const turn = this.turns.get(paneId) ?? 0;
    // The app server knows the current turn. While it runs, even the last
    // complete record in the rollout can still belong to the previous turn.
    const served = turn === 0 ? null : this.deps.served(paneId);
    if (served !== null) {
      if (served !== "running") this.deps.ended(paneId, served);
      return Promise.resolve();
    }
    if (turn === 0 || known === null || (this.retryAt.get(paneId) ?? 0) > Date.now()) return Promise.resolve();
    const looking = this.looking.get(paneId);
    if (looking?.turn === turn) return looking.done;
    const current = (): boolean => this.turns.get(paneId) === turn && this.deps.served(paneId) === null;
    const unavailable = (): null => {
      if (!current()) return null;
      // Give a first lookup one more chance, but don't switch rollouts mid-check.
      if (known !== undefined || this.retryAt.has(paneId)) {
        this.looked.set(paneId, null);
        this.retryAt.delete(paneId);
      } else this.retryAt.set(paneId, Date.now() + RETRY_MS);
      return null;
    };
    const done = (async () => {
      let path = known?.path;
      let size = path === undefined ? -1 : await stat(path).then((file) => file.size, () => -1);
      if (path !== undefined && size < 0) return unavailable();
      if (path === undefined) {
        const seen = snapshot ?? await this.deps.snapshot().catch(() => undefined);
        if (!current()) return null;
        if (seen === undefined) return unavailable();
        const pane = seen.panes.find((pane) => pane.pane_id === paneId);
        // A snapshot can learn of a replacement before its status event arrives.
        if (pane && pane.agent !== "codex") { this.working(paneId, false); return null; }
        if (pane) this.noteSession(pane);
        if (!current()) return null;
        const transcript = await this.deps.transcript(paneId, seen).catch(() => undefined);
        if (!current()) return null;
        if (transcript === undefined) return unavailable();
        if (transcript.source !== "codex-transcript") {
          this.looked.set(paneId, null);
          this.retryAt.delete(paneId);
          return null;
        }
        path = transcript.path;
        size = await stat(path).then((file) => file.size, () => -1);
        if (size < 0) return unavailable();
      } else if (known?.size === size) return null;
      if (!current()) return null;
      this.retryAt.delete(paneId);
      const end = await this.deps.lastTurnEnd(path);
      // A bounded tail can lose the start marker before the end reaches disk.
      if (current()) this.looked.set(paneId, { path, size, pending: end === "running" || (end === null && (known?.pending ?? true)) });
      return end;
    })().then((end) => {
      if (end !== null && end !== "running" && current()) this.deps.ended(paneId, end);
    }, () => undefined).finally(() => {
      if (this.looking.get(paneId)?.turn === turn) this.looking.delete(paneId);
    });
    this.looking.set(paneId, { turn, done });
    return done;
  }

  /** An outstanding lookup checks its turn again after every asynchronous read. */
  stop(): void {
    this.turns.clear();
  }

  /** Settles once every rollout look begun so far has ended and told what it found: what a test awaits, not a turn of the event loop. */
  looks(): Promise<void> {
    return Promise.all([...this.looking.values()].map((look) => look.done)).then(() => undefined);
  }

  /** The pane goes by another ID: what is kept of its turn goes with it. */
  moved(from: string, to: string): void {
    for (const state of [this.failedAt, this.turns, this.looked, this.sessions, this.retryAt] as Map<string, unknown>[]) if (state.has(from)) { state.set(to, state.get(from)); state.delete(from); }
    if (this.failedPanes.delete(from)) this.failedPanes.add(to);
  }
}
