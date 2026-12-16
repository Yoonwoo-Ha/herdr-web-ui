import { join } from "node:path";
import { paneStatus } from "../../../packages/protocol/agent-status.ts";
import type { PaneStatusMessage } from "../../../packages/protocol/pane-status.ts";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import type { ConversationTurn } from "../../../packages/protocol/conversation.ts";
import { readStateDocument, writeStateDocument } from "../platform/state-document.ts";

/**
 * What the hub last saw of one agent: herdr's counter, the status, and when either last changed. local patch 25:
 * `replied`, when it last saw a turn end (the status leaving `working`); `answered`, when the conversation says its
 * last answer ended (preferred, as a status can settle well after the answer); `session`, the agent and the session
 * herdr names, and `history`, the conversation the last read found (a pane herdr names no session for still tells
 * /new and /resume apart by it).
 */
interface Seen { seq?: number; status: string; at?: number; told?: true; replied?: number; answered?: number; session?: string; history?: string }

/** local patch 25: what one read of a conversation found: the end of its last finished answer, and which conversation it was */
export interface AnswerFound { answered: number | undefined; history: string }

/**
 * local patch 25: one conversation read the reply order asks for (AgentChanges.unanswered). `generation`, the pane's
 * status and conversation it was asked in: a read that lands after either changed (its read again too) is dropped.
 */
export interface AnswerAsk { paneId: string; session: string; working: boolean; ended: boolean; generation: number }

/** local patch 25: what reading an answer did (AgentChanges.answer); `behind`, a turn ended that the conversation does not show yet */
export type AnswerRead = "changed" | "same" | "behind" | "stale";

/** local patch 25: the conversation a pane shows, an agent and its session; a new one (/new, /resume, another agent) starts its times over */
const sessionOf = (pane: Pick<HerdrPane, "agent" | "agent_session">): string | undefined => pane.agent ? `${pane.agent}\n${pane.agent_session?.value ?? ""}` : undefined;

/** local patch 25: the last answer the order shows, the conversation's own time before the status's */
const replyOf = (seen: Seen | undefined): number | undefined => seen?.answered ?? seen?.replied;

/**
 * local patch 25: the conversations whose parser marks every finished answer by the agent's own word that its turn
 * completed, in every version: the pi family's `stopReason: "stop"`, Claude's `stop_reason: "end_turn"`, Agy's
 * completed planner response. Words they did not mark are never an answer, whatever the turns read show.
 */
const MARKS_EVERY_ANSWER: ReadonlySet<string> = new Set(["pi-transcript", "cmd-transcript", "omo-transcript", "omp-transcript", "gjc-transcript", "claude-transcript", "agy-transcript"]);

/**
 * local patch 25: when the last finished answer of these turns ended. A turn's end_ts is its last activity, so only a
 * turn resting on its answer dates one. An agent that marks its text answered only where a final answer ends the turn:
 * tools, thinking, commentary and the work a compaction split off are none, wherever they stand. That is the agent of
 * a `source` that marks every answer, or one whose turns show a mark (Codex copies its own phases, which older Codex
 * did not write). An agent that marks none answered where a turn rests on its words, a working agent's newest turn
 * still being written. Turns without a finished answer give none: the status's time stands.
 */
export function lastAnswer(turns: readonly Pick<ConversationTurn, "role" | "end_ts" | "parts">[], working: boolean, source?: string): number | undefined {
  const marking = source !== undefined && MARKS_EVERY_ANSWER.has(source)
    || turns.some((turn) => turn.parts.some((part) => part.kind === "text" && part.phase !== undefined));
  let index = turns.length - 1;
  if (!marking && working && turns[index]?.role === "assistant") index--;
  for (; index >= 0; index--) {
    const turn = turns[index]!;
    const tail = turn.parts.at(-1);
    if (turn.role !== "assistant" || !turn.end_ts || tail?.kind !== "text" || marking && tail.phase !== "final_answer") continue;
    const at = Date.parse(turn.end_ts);
    if (Number.isFinite(at)) return at;
  }
  return undefined;
}

/** local patch 25: a status leaving `working` is a turn's end, whatever it rests on (done, idle, a question) */
const ends = (before: string | undefined, status: string): boolean => before === "working" && status !== "working";

const FILE = "agent-changes.json";
const SAVE_DELAY_MS = 2_000;
const MAX_ENTRIES = 2_000;

/**
 * When this server saw each agent's state change, by its own clock (HerdrPane.changed_at). Each PC's
 * herdr counts its changes from an origin of its own (state_change_seq), so only a time taken here
 * orders the agents of different PCs. Kept in the state directory, so a restart or a page reload
 * keeps the order; a change made while this server was away or the PC unreachable is dated when its
 * raised counter is first seen again. herdr's own counters and order are never changed.
 */
export class AgentChanges {
  private readonly seen = new Map<string, Seen>();
  /** local patch 25: the conversation and turn end each pane's last answer was read for, so each is read once */
  private readonly asked = new Map<string, { session: string; ends: number; generation: number }>();
  /** local patch 25: the turn ends this server saw of each pane, counted (two can share a millisecond's time) */
  private readonly ends = new Map<string, number>();
  /** local patch 25: each pane's status and conversation changes, counted: a read asked before the last one is dropped */
  private readonly generations = new Map<string, number>();
  private readonly path: string | null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  /** `stateDir` null: nothing is read or written (tests, a server without a state directory). */
  constructor(stateDir: string | null, private readonly now: () => number = Date.now) {
    this.path = stateDir === null ? null : join(stateDir, FILE);
    if (this.path === null) return;
    try {
      const disk = readStateDocument(this.path);
      if (disk.kind !== "json" || typeof disk.value !== "object" || disk.value === null || Array.isArray(disk.value)) return;
      for (const [key, value] of Object.entries(disk.value as Record<string, unknown>)) {
        if (typeof value !== "object" || value === null) continue;
        const { seq, status, at, told, replied, answered, session, history } = value as Record<string, unknown>;
        if (typeof status !== "string") continue;
        this.seen.set(key, {
          status, ...(typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? { seq } : {}),
          ...(typeof at === "number" && Number.isSafeInteger(at) && at >= 0 ? { at } : {}),
          ...(told === true ? { told } : {}),
          ...(typeof replied === "number" && Number.isSafeInteger(replied) && replied >= 0 ? { replied } : {}),
          ...(typeof answered === "number" && Number.isSafeInteger(answered) && answered >= 0 ? { answered } : {}),
          ...(typeof session === "string" ? { session } : {}),
          ...(typeof history === "string" ? { history } : {}),
        });
      }
    } catch (error) {
      // the order is a convenience: an unreadable file starts it empty, and the next write replaces it
      console.error(`Cannot read ${this.path} (${(error as NodeJS.ErrnoException).code ?? "error"}); the activity order starts empty`);
    }
  }

  /**
   * A status frame: its time when it changes the agent's status, else undefined. The counter that
   * comes with the next snapshot belongs to this change and is not dated again.
   */
  status(machineId: string, frame: PaneStatusMessage): number | undefined {
    const key = keyOf(machineId, frame.pane_id);
    // A failure or background wait can start or end without a new runtime word.
    const status = paneStatus(frame);
    const before = this.seen.get(key);
    if (before?.status === status) return undefined;
    // the first word of an agent is not a change: frames also repeat a status to carry a context or a plan
    if (!before) { this.seen.set(key, { status }); this.save(); return undefined; }
    const at = this.now();
    this.seen.set(key, { ...before, status, at, told: true, ...(ends(before.status, status) ? { replied: at } : {}) });
    if (ends(before.status, status)) this.ended(key);
    this.moved(key);
    this.save();
    return at;
  }

  /** local patch 25: when the agent's last answer ended (HerdrPane.replied_at), undefined before one */
  replied(machineId: string, paneId: string): number | undefined {
    return replyOf(this.seen.get(keyOf(machineId, paneId)));
  }

  /**
   * local patch 25: the conversations whose last answer is to be read: each once, and again after a turn ends or the
   * pane shows another conversation. Opening one or sending to it ends no turn, so it reads nothing.
   */
  unanswered(machineId: string, panes: readonly HerdrPane[]): AnswerAsk[] {
    const asks: AnswerAsk[] = [];
    for (const pane of panes) {
      const key = keyOf(machineId, pane.pane_id);
      const seen = this.seen.get(key);
      if (seen?.session === undefined) continue;
      // read again at each status change: a turn's end brings an answer, and a prompt sent is where a conversation
      // switched to without one (/new, /resume) first shows
      const ask = { session: seen.session, ends: this.ends.get(key) ?? 0, generation: this.generations.get(key) ?? 0 };
      const before = this.asked.get(key);
      if (before?.session === ask.session && before.generation === ask.generation) continue;
      this.asked.set(key, ask);
      // `ended`: a turn's end this server saw, after a read of the same conversation, so the read is to show a new answer
      const ended = before?.session === ask.session && before.ends !== ask.ends;
      asks.push({ paneId: pane.pane_id, session: seen.session, working: seen.status === "working", ended, generation: ask.generation });
    }
    return asks;
  }

  /** local patch 25: a read's last answer, kept while the pane shows the conversation it was read from */
  answer(machineId: string, ask: AnswerAsk, { answered, history }: AnswerFound): AnswerRead {
    const key = keyOf(machineId, ask.paneId);
    const seen = this.seen.get(key);
    // asked before the pane's status or conversation changed: what it found may be the next turn's work
    if (seen?.session !== ask.session || (this.generations.get(key) ?? 0) !== ask.generation) return "stale";
    if (seen.history !== undefined && seen.history !== history) {
      // another conversation than the one read before (/new, /resume): nothing kept was its answer, but a turn's end
      // seen since the read before was its own
      const { answered: _theirs, replied, ...rest } = seen;
      this.seen.set(key, { ...rest, history, ...(answered === undefined ? {} : { answered }), ...(ask.ended && replied !== undefined ? { replied } : {}) });
      this.save();
      return "changed";
    }
    // an answer never moves back in the same conversation: a working agent's turns can still show one written before
    if (answered === undefined || seen.answered !== undefined && answered <= seen.answered) {
      if (seen.history === undefined) { this.seen.set(key, { ...seen, history }); this.save(); }
      return ask.ended ? "behind" : "same";
    }
    this.seen.set(key, { ...seen, answered, history });
    this.save();
    return "changed";
  }

  /**
   * A PC's snapshot with each agent's changed_at. From a connected PC (`live`), a raised counter or
   * another status than the one last seen is a change now; an agent seen for the first time has no
   * time, as nothing says when it last changed; a lower counter is a new herdr run, which starts the
   * agent over; agents the snapshot no longer has are forgotten. A roster that is not live (one
   * cached in machines.json, a PC away) may be older than the times kept: it only shows them.
   */
  snapshot(machineId: string, snapshot: SessionSnapshot, live: boolean): SessionSnapshot {
    // a partial roster (an older bridge's) says nothing of its agents: nothing is dated or forgotten
    if (!Array.isArray(snapshot.panes)) return snapshot;
    const seqs = live ? new Map((snapshot.agents ?? []).map((agent) => [agent.pane_id, agent.state_change_seq] as const)) : undefined;
    let changed = false;
    let panesChanged = false;
    const panes = snapshot.panes.map((pane) => {
      const key = keyOf(machineId, pane.pane_id);
      const before = this.seen.get(key);
      let at = before?.at;
      let replied = replyOf(before);
      if (seqs) {
        const next = this.observe(before, seqs.get(pane.pane_id), paneStatus(pane), sessionOf(pane));
        if (!sameSeen(before, next)) { this.seen.set(key, next); changed = true; }
        if (ends(before?.status, next.status)) this.ended(key);
        if (before !== undefined && (before.status !== next.status || before.session !== next.session)) this.moved(key);
        at = next.at;
        replied = replyOf(next);
      }
      // a remote PC's own Ovis may name a time of its clock: only this server's is told
      if (pane.changed_at === at && pane.replied_at === replied) return pane;
      panesChanged = true;
      const { changed_at: _theirs, replied_at: _theirReply, ...own } = pane;
      return { ...own, ...(at === undefined ? {} : { changed_at: at }), ...(replied === undefined ? {} : { replied_at: replied }) };
    });
    if (live) {
      const open = new Set(snapshot.panes.map((pane) => keyOf(machineId, pane.pane_id)));
      const prefix = keyOf(machineId, "");
      for (const key of this.seen.keys()) if (key.startsWith(prefix) && !open.has(key)) { this.seen.delete(key); this.asked.delete(key); this.ends.delete(key); this.generations.delete(key); changed = true; }
    }
    if (changed) this.save();
    return panesChanged ? { ...snapshot, panes } : snapshot;
  }

  /** After losing the stream, a raised counter can include unseen changes, not just the last frame. */
  disconnected(machineId: string): void {
    const prefix = keyOf(machineId, "");
    let changed = false;
    for (const [key, seen] of this.seen) {
      if (!seen.told || !key.startsWith(prefix)) continue;
      const { told: _told, ...completed } = seen;
      this.seen.set(key, completed);
      changed = true;
    }
    if (changed) this.save();
  }

  /** A PC removed from this server: its agents' times go with it. */
  forget(machineId: string): void {
    const prefix = keyOf(machineId, "");
    let changed = false;
    for (const key of this.seen.keys()) if (key.startsWith(prefix)) { this.seen.delete(key); this.asked.delete(key); this.ends.delete(key); this.generations.delete(key); changed = true; }
    if (changed) this.save();
  }

  /** Writes a pending change now, and nothing after it (a stopping server). */
  flush(): void {
    this.stopped = true;
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.write();
  }

  private observe(before: Seen | undefined, seq: number | undefined, status: string, session: string | undefined): Seen {
    const named = session === undefined ? {} : { session };
    if (!before) return { ...(seq === undefined ? {} : { seq }), status, ...named };
    // local patch 25: another conversation (/new, /resume, another agent) did not give the answers kept; a time kept
    // before conversations were told apart stays with the one the pane shows now
    const answers = before.session !== undefined && before.session !== session ? {}
      : { ...(before.replied === undefined ? {} : { replied: before.replied }), ...(before.answered === undefined ? {} : { answered: before.answered }), ...(before.history === undefined ? {} : { history: before.history }) };
    // a new herdr run starts the agent over, its last answer kept: the conversation it showed is still the one answered
    if (seq !== undefined && before.seq !== undefined && seq < before.seq) return { seq, status, ...answers, ...named };
    const raised = seq !== undefined && (before.seq === undefined || seq > before.seq);
    // a raised counter after a status frame is that frame's change, already dated; the first counter
    // of an agent first seen in a frame is where it starts, not a change
    const fresh = before.status !== status || before.seq !== undefined && raised && !before.told;
    // Older or partial snapshots can leave the counter out; only an observed value can replace it.
    const counter = seq ?? before.seq;
    const next: Seen = { ...(counter === undefined ? {} : { seq: counter }), status, ...(fresh ? { at: this.now() } : before.at === undefined ? {} : { at: before.at }) };
    // local patch 25: a turn's end seen in a snapshot (a status frame missed) is dated with it
    const replied = ends(before.status, status) ? next.at : answers.replied;
    if (replied !== undefined) next.replied = replied;
    if (answers.answered !== undefined) next.answered = answers.answered;
    if (answers.history !== undefined) next.history = answers.history;
    if (session !== undefined) next.session = session;
    // the frame's counter may come in a later snapshot than the next one
    if (before.told && !raised && before.status === status) next.told = true;
    return next;
  }

  private ended(key: string): void {
    this.ends.set(key, (this.ends.get(key) ?? 0) + 1);
  }

  private moved(key: string): void {
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
  }

  private save(): void {
    if (this.path === null || this.timer !== null || this.stopped) return;
    this.timer = setTimeout(() => { this.timer = null; this.write(); }, SAVE_DELAY_MS);
    this.timer.unref?.();
  }

  private write(): void {
    if (this.path === null) return;
    // the newest first, so a full table drops the agents that changed longest ago
    const entries = [...this.seen].sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MAX_ENTRIES)
      // `told` too: a restart between a frame and its counter must not date that change again
      .map(([key, { seq, status, at, told, replied, answered, session, history }]) => [key, { seq, status, at, told, replied, answered, session, history }] as const);
    try { writeStateDocument(this.path, JSON.stringify(Object.fromEntries(entries)), false); }
    catch (error) { console.error(`Cannot write ${this.path} (${(error as NodeJS.ErrnoException).code ?? "error"})`); }
  }
}

const keyOf = (machineId: string, paneId: string): string => `${machineId}\n${paneId}`;
const sameSeen = (a: Seen | undefined, b: Seen): boolean =>
  a !== undefined && a.seq === b.seq && a.status === b.status && a.at === b.at && a.told === b.told && a.replied === b.replied
  && a.answered === b.answered && a.session === b.session && a.history === b.history;
