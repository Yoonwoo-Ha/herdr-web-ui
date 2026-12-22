/**
 * On herdr-core an agent's status is what it reports (OSC 7501), and some ask without saying so: Codex keeps
 * `working` while its question waits, Claude Code reports nothing at its folder-trust prompt. The server
 * checks for missed Claude or Codex prompts on herdr too. When a live screen shows such a question
 * (prompt-read.ts `waitingCard`), the terminal waits for its user: blocked,
 * with the card's kind where the agent's own report gives none. Read, never guessed: only a card a reader returns
 * for that terminal counts, and a terminal no agent runs in is never read. The agent's own `blocked` stands over
 * it, kind and words included. The wait is only what is shown and alerted: what the agent reported stays what the
 * turn is counted from (apps/host/core/status.ts).
 *
 * A wait ends when reads find no card: at the first such read after an answer from a card (`answer`), else at the
 * second in a row, so a screen caught mid-repaint does not end it and raise a second alert. A read that says
 * nothing (it raced a change, or failed) changes nothing; ten of them in a row end the wait rather than keep a
 * terminal stuck in it. A terminal whose agent is gone (it exited at its card), or whose status a tracker of its own
 * tells from now on (`owned`), ends its wait at once, and a terminal forgotten while its screen is read, or waits to
 * be (closed, or its agent gone), drops that read. The same card redrawn is the same wait. Another card in its
 * place is the next wait: the first one ends and that one begins, alerted as any other. No wait is kept across a
 * restart of the server. A question alerted for before it is `restore`d as a carried one (below).
 *
 * A read and a wait are one agent's (`Asker`): the screen read for Codex says nothing of the Claude Code that runs in
 * the terminal once the read comes back. So each pane is asked for anew (`Roster`) right before its read starts and
 * when it returns, and a wait whose agent is no longer the terminal's ends. A terminal that changed hands and back
 * while its screen was read looks the same before and after, so the caller counts every change of its agent or
 * session it is told (`Roster.lifetime`): a read begun under an earlier count is dropped, and a wait ends.
 *
 * An answer is one asking's: it carries the wait it began under (`generation`, if one existed) and the server's
 * per-asking identity (`asking`, from `apps/host/panes/prompt-askings.ts`), bound to the pane's `lifetime`. An answer delivered while a
 * wait is active ends that wait at its next post-delivery read without a card; an answer delivered before any periodic
 * read sighted the card is remembered for that exact asking and lifetime so a subsequent read catching it still tearing
 * down starts no spurious wait or alert, and so is each of several, in whatever order their answers are told. A form
 * answered field by field is one wait throughout, whatever its last field's card is; a later asking in the same words has
 * a distinct asking identity and is never suppressed or ended by an earlier answer.
 *
 * A wait ends at once when another conversation is read in its pane, as the card may be the former one's. It may also be
 * the new one's: the question is found on the screen before the roster names who runs there. So a question already
 * alerted for is `carried`: neither shown nor answered as a wait, but still the last thing web push heard of the pane
 * (`alerted`), until a read under the new conversation tells. The same card is then a wait again, with no second alert.
 * Another card, none at two reads in a row, or another status reported since ends it (told as a wait's end), and what the
 * pane asks after that is alerted for. A question is not carried once it was answered from a card or a turn began under it.
 */
import { agentSessionKey } from "../../../packages/protocol/live-session.ts";
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";

export type WaitingKind = "permission" | "question" | null;
/** what one read found: the agent's asking (its kind, content id, and per-asking identity), none (null), or nothing to go by (undefined) */
export type CardRead = { kind: WaitingKind; id: string; asking?: string } | null | undefined;

/** reads in a row that find no card before a wait ends, unless an answer went to the pane */
const EMPTY_READS_END = 2;
/** reads in a row that say nothing before a wait ends */
const FAILED_READS_END = 10;
const READS_AT_ONCE = 4;
/** answered askings kept for a pane until a read tells which are gone; the reads of some agents never do */
const ANSWERS_KEPT = 8;

/** the agent a read or a wait is for: its name, and its session where the pane says one */
interface Asker { readonly agent: string; readonly session: string | undefined }
interface Wait { readonly kind: WaitingKind; readonly id: string; asking: string | undefined; readonly generation: number; readonly lifetime: number; asker: Asker; empty: number; failed: number; status: AgentStatus; turned: boolean }
/** a question alerted for under the pane's former conversation, by its card's id and the status the pane reported at the switch */
interface Carried { readonly id: string; readonly status: AgentStatus; empty: number; failed: number }
/** the answer to an asking, delivered before a wait for it existed: the pane's lifetime and the read count at delivery */
interface AnsweredAsking { readonly lifetime: number; readonly atRead: number }
/** one pane picked for a read: whose it was, and under which count of its agents, as the tick began */
interface Picked { readonly pane: HerdrPane; readonly asker: Asker; readonly lifetime: number }
/**
 * The panes as their agents' reports and the newest snapshot make them now: all of them once a tick, and one again
 * around its own read. `lifetime`: how many times the pane's agent, or its session, was told to be another so far,
 * a change back to the one before counted too.
 */
export interface Roster { all(): HerdrPane[]; pane(paneId: string): HerdrPane | undefined; lifetime(paneId: string): number }

/** The agent told for a pane and its session; the host also passes undefined for an agent it has not been told. */
type Hands = { agent?: HerdrPane["agent"] | undefined; agent_session?: HerdrPane["agent_session"] };

function askerOf(pane: Hands): Asker | null {
  return pane.agent ? { agent: pane.agent, session: pane.agent_session?.agent === pane.agent ? agentSessionKey(pane.agent_session) ?? undefined : undefined } : null;
}
/** another name is another agent, and so is another session of it; a session not known on one side tells nothing */
function sameAsker(one: Asker, other: Asker): boolean {
  return one.agent === other.agent && (one.session === undefined || other.session === undefined || one.session === other.session);
}

export class CardWaits {
  private readonly waits = new Map<string, Wait>();
  /** panes a card's answer went to since their last read that found no card, at the read count when delivered */
  private readonly answered = new Map<string, number>();
  /**
   * per pane, the newest askings answered before any wait for them existed, so a later read of one starts no wait. They
   * are told in any order: an answer whose form had yet to move on comes after the next card's
   */
  private readonly answeredAskings = new Map<string, Map<string, AnsweredAsking>>();
  /**
   * panes picked for a read under way or still queued, that still count, with the last status each reported: forgetting a
   * pane drops its read (ticks never overlap: the caller runs one at a time)
   */
  private readonly reading = new Map<string, AgentStatus>();
  private readonly carried = new Map<string, Carried>();
  private generations = 0;
  /** monotonic count of reads begun, so a read begun before `answer()` never ends an answered wait on a pre-answer repaint */
  private reads = 0;

  constructor(
    private readonly read: (pane: HerdrPane, panes: HerdrPane[]) => Promise<CardRead>,
    /** a wait began (true), or it or a carried question ended (false) */
    private readonly changed: (paneId: string, waiting: boolean) => void,
    private readonly sidebar?: (snapshot: SessionSnapshot) => SessionSnapshot,
  ) {}

  waiting(paneId: string): boolean {
    return this.waits.has(paneId);
  }

  /** Waiting, or its question is carried: what it asks is not known to be over. */
  asks(paneId: string): boolean {
    return this.waits.has(paneId) || this.carried.has(paneId);
  }

  kindOf(paneId: string): WaitingKind | undefined {
    return this.waits.get(paneId)?.kind;
  }

  /** The wait the pane is in, for an answer that begins now to hand back once it was delivered (`answer`). */
  generation(paneId: string): number | undefined {
    return this.waits.get(paneId)?.generation;
  }

  /** The per-asking identity of the wait the pane is in, if any. */
  askingOf(paneId: string): string | undefined {
    return this.waits.get(paneId)?.asking;
  }

  /**
   * An answer begun under the wait `generation` (undefined if no wait existed yet) was delivered to `asking` in pane
   * `lifetime`:
   * - Where `generation` is still the pane's wait, its next post-delivery read without a card ends it; if the answered
   *   `asking` differs from that wait's asking (e.g. an unread replacement card), remember it too so catching it still
   *   tearing down ends the stale wait without starting a new one.
   * - Where no wait existed at answer start (or a different card's wait was active and ended meanwhile), a wait begun in
   *   flight for this exact `asking` in the same `lifetime` is marked answered, or else `asking` is remembered so a
   *   subsequent periodic read of that same asking starts no spurious wait or alert.
   * - A wait begun after `generation` ended for the same asking, or any later asking with a distinct `asking` id, is
   *   never marked answered by it.
   */
  answer(paneId: string, generation: number | undefined, asking?: string, lifetime?: number, beganAsking?: string): void {
    const wait = this.waits.get(paneId);
    if (generation !== undefined && wait?.generation === generation) {
      this.answered.set(paneId, this.reads);
      if (asking !== undefined && lifetime !== undefined && wait.asking !== undefined && wait.asking !== asking) {
        this.remember(paneId, asking, lifetime);
      }
      return;
    }
    if (asking === undefined || lifetime === undefined) return;
    const sameWait = generation !== undefined && (beganAsking === undefined || beganAsking === asking);
    if (sameWait) return;
    if (wait?.asking === asking && wait.lifetime === lifetime) this.answered.set(paneId, this.reads);
    else this.remember(paneId, asking, lifetime);
  }

  private remember(paneId: string, asking: string, lifetime: number): void {
    const kept = [...this.answeredAskings.get(paneId) ?? []].slice(1 - ANSWERS_KEPT);
    this.answeredAskings.set(paneId, new Map(kept).set(asking, { lifetime, atRead: this.reads }));
  }

  /** Forgets the pane's answered askings that `gone` picks. */
  private letGo(paneId: string, gone: (answer: AnsweredAsking, asking: string) => boolean): void {
    const answers = this.answeredAskings.get(paneId);
    if (!answers) return;
    for (const [asking, answer] of answers) if (gone(answer, asking)) answers.delete(asking);
    if (answers.size === 0) this.answeredAskings.delete(paneId);
  }

  /** The pane is gone, or what is reported next tells its status: what it waited on goes, told to nobody. */
  forget(paneId: string): void {
    this.waits.delete(paneId);
    this.answered.delete(paneId);
    this.answeredAskings.delete(paneId);
    this.reading.delete(paneId);
    this.carried.delete(paneId);
  }

  /**
   * Another conversation runs in the pane, which reports `status`, and the question it waits on was alerted for: forgets
   * the pane but for that question. False where the wait itself shows that a card found next is another asking.
   */
  carry(paneId: string, status: AgentStatus): boolean {
    const wait = this.waits.get(paneId);
    if (!wait || wait.turned || this.answered.has(paneId)) return false;
    this.forget(paneId);
    this.carried.set(paneId, { id: wait.id, status, empty: wait.empty, failed: wait.failed });
    return true;
  }

  /** The content id of the question the pane waits on, or of the one carried there. */
  cardOf(paneId: string): string | undefined {
    return this.waits.get(paneId)?.id ?? this.carried.get(paneId)?.id;
  }

  /** A question the server's last run told web push of, by its card, under the `status` the pane reports now: carried until a read tells whether it is still asked. */
  restore(paneId: string, id: string, status: AgentStatus): void {
    if (!this.waits.has(paneId)) this.carried.set(paneId, { id, status, empty: 0, failed: 0 });
  }

  /** The pane's address goes: the status its agent reports, where a question was carried there, for push to hear in its place. */
  uncarry(paneId: string): AgentStatus | undefined {
    const status = this.carried.get(paneId)?.status;
    this.carried.delete(paneId);
    return status;
  }

  /**
   * The agent reported `status`. Work after anything else is another turn, whose question is its own: a read begun
   * before it may have seen the last turn's, and is dropped. So is one that may still show a carried question that ended.
   */
  reported(paneId: string, status: AgentStatus): void {
    const read = this.reading.get(paneId);
    if (read !== undefined && read !== "working" && status === "working") this.reading.delete(paneId);
    else if (read !== undefined) this.reading.set(paneId, status);
    const wait = this.waits.get(paneId);
    if (wait) {
      if (status === "working" && wait.status !== "working") wait.turned = true;
      wait.status = status;
    }
    const carried = this.carried.get(paneId);
    if (carried && carried.status !== status) {
      this.reading.delete(paneId);
      this.drop(paneId);
    }
  }

  private drop(paneId: string): void {
    if (this.carried.delete(paneId)) this.changed(paneId, false);
  }

  /** What a read under the new conversation says of the question carried into it. */
  private settleCarried(paneId: string, read: CardRead): void {
    const carried = this.carried.get(paneId);
    if (!carried) return;
    if (read === undefined && ++carried.failed < FAILED_READS_END) return;
    if (read === null && ++carried.empty < EMPTY_READS_END) return;
    // answered from its alert since the switch, it is only still drawn
    const answered = read?.asking !== undefined && this.answeredAskings.get(paneId)?.has(read.asking);
    if (read?.id === carried.id && !answered) this.carried.delete(paneId);
    else this.drop(paneId);
  }

  /**
   * One read of each pane of `roster` that `reads` picks (`only`: of those panes alone), and of each pane that waits. A
   * pane no longer listed is forgotten, and a waiting pane ends its wait once no agent runs in it, another one does or
   * did since (`Roster.lifetime`), or a tracker of its own tells its status (`owned`). Such a pane is never read: not
   * when it became one while it waited its turn behind the panes read before it, and a read of it under way then
   * counts for nothing.
   */
  async tick(roster: Roster, reads: (pane: HerdrPane) => boolean, owned: (paneId: string) => boolean = () => false, only?: ReadonlySet<string>): Promise<void> {
    const panes = roster.all();
    const listed = new Set(panes.map((pane) => pane.pane_id));
    for (const paneId of [...this.waits.keys()]) if (!listed.has(paneId)) this.forget(paneId);
    for (const paneId of [...this.carried.keys()]) if (!listed.has(paneId)) this.forget(paneId);
    for (const paneId of [...this.answeredAskings.keys()]) if (!listed.has(paneId)) this.answeredAskings.delete(paneId);
    for (const pane of panes) {
      this.letGo(pane.pane_id, ({ lifetime }) => askerOf(pane) === null || owned(pane.pane_id) || lifetime !== roster.lifetime(pane.pane_id));
      const asker = askerOf(pane);
      // no read of its screen will tell
      if (asker === null || owned(pane.pane_id) || !reads(pane)) this.drop(pane.pane_id);
      const wait = this.waits.get(pane.pane_id);
      if (!wait) continue;
      if (asker === null || owned(pane.pane_id) || !sameAsker(wait.asker, asker) || wait.lifetime !== roster.lifetime(pane.pane_id)) this.end(pane.pane_id);
      else if (wait.asker.session === undefined) wait.asker = asker;
    }
    const candidates = panes.flatMap((pane): Picked[] => {
      const asker = askerOf(pane);
      return asker !== null && !owned(pane.pane_id) && (only === undefined || only.has(pane.pane_id)) && (this.waits.has(pane.pane_id) || reads(pane))
        ? [{ pane, asker, lifetime: roster.lifetime(pane.pane_id) }] : [];
    });
    for (const { pane } of candidates) this.reading.set(pane.pane_id, pane.agent_status);
    /** the pane is still this read's: not forgotten since it was picked, in the same lifetime, and the same agent's with no tracker of its own as it is now */
    const still = ({ pane, asker, lifetime }: Picked): boolean => {
      const current = roster.pane(pane.pane_id);
      const runs = current ? askerOf(current) : null;
      return this.reading.has(pane.pane_id) && roster.lifetime(pane.pane_id) === lifetime && runs !== null && sameAsker(asker, runs) && !owned(pane.pane_id);
    };
    for (let at = 0; at < candidates.length; at += READS_AT_ONCE) {
      const picked = candidates.slice(at, at + READS_AT_ONCE);
      const batch = picked.filter(still);
      const started: number[] = [];
      const found = await Promise.all(batch.map(({ pane }, index) => {
        started[index] = ++this.reads;
        return this.read(pane, panes).catch((): CardRead => undefined);
      }));
      batch.forEach((candidate, index) => { if (still(candidate)) this.settle(candidate, found[index], started[index]!); });
      for (const { pane } of picked) this.reading.delete(pane.pane_id);
    }
  }

  private settle({ pane: { pane_id: paneId, agent_status: begun }, asker, lifetime }: Picked, read: CardRead, readStarted: number): void {
    const wait = this.waits.get(paneId);
    this.letGo(paneId, (answer) => answer.lifetime !== lifetime);
    this.settleCarried(paneId, read);
    if (read === undefined) {
      if (wait && ++wait.failed >= FAILED_READS_END) this.end(paneId);
      return;
    }
    // a read begun after an answer, with another card or none on screen, saw that asking gone
    this.letGo(paneId, ({ atRead }, asking) => asking !== read?.asking && readStarted > atRead);
    if (read === null) {
      if (!wait) return;
      wait.failed = 0;
      const answeredAt = this.answered.get(paneId);
      if ((answeredAt !== undefined && readStarted > answeredAt) || ++wait.empty >= EMPTY_READS_END) this.end(paneId);
      return;
    }
    if (read.asking !== undefined && this.answeredAskings.get(paneId)?.has(read.asking)) {
      // in the same words as the wait's, it is still another card where the wait's asking is known
      if (wait && wait.id === read.id && wait.asking === undefined) {
        wait.empty = 0;
        wait.failed = 0;
        return;
      }
      if (wait) this.end(paneId);
      return;
    }
    const sameAsking = wait !== undefined && wait.id === read.id
      && !(this.answered.has(paneId) && wait.asking !== undefined && read.asking !== undefined && wait.asking !== read.asking);
    if (sameAsking) {
      if (!this.answered.has(paneId) && read.asking !== undefined) wait.asking = read.asking;
      wait.empty = 0;
      wait.failed = 0;
      return;
    }
    // another card where one was waited on (its answer brought the next asking before a read found the screen
    // without a card): that wait is over, an answer to it with it, and this card's begins
    if (wait) this.end(paneId);
    this.waits.set(paneId, { kind: read.kind, id: read.id, asking: read.asking, generation: ++this.generations, lifetime, asker, empty: 0, failed: 0, status: this.reading.get(paneId) ?? begun, turned: false });
    this.changed(paneId, true);
  }

  private end(paneId: string): void {
    this.waits.delete(paneId);
    this.answered.delete(paneId);
    this.changed(paneId, false);
  }

  /** What a status shows as while its pane waits on a card: blocked, unless the agent said so itself. */
  status(paneId: string, reported: AgentStatus): AgentStatus {
    return this.waits.has(paneId) && reported !== "blocked" ? "blocked" : reported;
  }

  /** What web push hears of a status: blocked too while the pane's question is carried, so that it is not news again. */
  alerted(paneId: string, reported: AgentStatus): AgentStatus {
    return this.carried.has(paneId) ? "blocked" : this.status(paneId, reported);
  }

  /** A snapshot with each waiting pane blocked, its card's kind where the agent's own report gives none. */
  apply(raw: SessionSnapshot, applies?: (pane: HerdrPane) => boolean): SessionSnapshot {
    const snapshot = this.withCards(raw, applies);
    return this.sidebar?.(snapshot) ?? snapshot;
  }

  private withCards(snapshot: SessionSnapshot, applies?: (pane: HerdrPane) => boolean): SessionSnapshot {
    if (this.waits.size === 0) return snapshot;
    const blocked = new Set<string>();
    const panes = snapshot.panes.map((pane) => {
      const wait = this.waits.get(pane.pane_id);
      if (!wait || pane.agent_status === "blocked" || applies?.(pane) === false) return pane;
      const asker = askerOf(pane);
      if (!asker || !sameAsker(wait.asker, asker)) return pane;
      blocked.add(pane.pane_id);
      const { turn_failed: _failure, ...rest } = pane;
      return { ...rest, agent_status: "blocked" as const, ...(wait.kind ? { agent_kind: wait.kind } : {}) };
    });
    if (!blocked.size) return snapshot;
    return { ...snapshot, panes, agents: snapshot.agents.map(agent => blocked.has(agent.pane_id) ? { ...agent, agent_status: "blocked" } : agent) };
  }
}
