/**
 * The questions the Collies ask their person (packages/protocol/ask.ts). The book owns each one from its creation to its end:
 * it pins the asking conversation once, takes the first answer, and sends it once through the guarded Chat send that
 * delegated tasks use. An answer only goes to the conversation that asked. When the terminal shows another one by then,
 * nothing is typed, and only a person's own press (`resend`) picks the conversation it shows now. Kept in the state
 * folder with the question's text, since a card outlives a host restart. The conversation is kept only as a digest.
 */
import { ASK_OPEN_MAX, askAnswerText, askWaits, type Ask, type AskAnswer, type AskCreate } from "../../../packages/protocol/ask.ts";
import type { TaskAgent } from "../../../packages/protocol/native-task.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import type { AskTarget } from "./ask-target.ts";
import type { Sending } from "./delegations.ts";

/** How long an ended ask stays listed, and how long an open one waits. */
export const ASK_KEEP_MS = 24 * 60 * 60_000;
export const ASK_OPEN_MS = 7 * 24 * 60 * 60_000;
const MAX_RECORDS = 256;

export class AskError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409, readonly ask?: Ask) { super(message); }
}

/** Who answered: the paired device, or null for this PC itself, and the grant its press came with, which the send carries. */
export interface AskPerson { readonly device: string | null; readonly label?: string | undefined; readonly grant: unknown }
/** The terminals the runtime lists now. One read while the runtime was replaced has no lifetime: it says nothing of either. */
export interface AskRoster { readonly lifetime: string | undefined; readonly panes: ReadonlyMap<string, string> }

export interface AskPorts {
  send(order: { readonly id: string; readonly paneId: string; readonly text: string; readonly binding: string; readonly grant: unknown }): Sending;
  publish(asks: readonly Ask[]): void;
  now(): number;
  newId(): string;
  /** One-way: what the book keeps of a conversation, a runtime, a key and a request. */
  digest(value: unknown): string;
  /** The journal as the last host left it; undefined for none. */
  stored(): unknown;
  store(rows: readonly unknown[]): void;
  roster(): Promise<AskRoster>;
  /** Whether the runtime itself says that it has no such pane. */
  gone(paneId: string): Promise<boolean>;
}

interface Row {
  ask: Ask;
  readonly key: string;
  readonly request: string;
  readonly terminal: string;
  /** The runtime the terminal is one of: a replaced runtime can give its IDs out again. */
  readonly lifetime: string;
  /** The conversation the answer is for (ask-target.ts), as a digest. */
  conversation: string;
  /** The other conversation the terminal showed when the card was last told of a change, as a digest. */
  found?: string;
  /** Which device answered: null for this PC itself. */
  answered?: { readonly device: string | null; readonly label?: string | undefined };
}

const isRow = (row: Partial<Row> | null): row is Row => !!row && typeof row.key === "string" && typeof row.request === "string"
  && typeof row.terminal === "string" && typeof row.lifetime === "string" && typeof row.conversation === "string"
  && typeof row.ask?.id === "string" && Number.isSafeInteger(row.ask.rev) && Number.isSafeInteger(row.ask.updatedAt);

export class AskBook {
  private rows: Row[] | undefined;
  private settling: Promise<void> | undefined;
  private unsettled = false;

  constructor(private readonly ports: AskPorts) {}

  private load(): Row[] {
    let changed = false;
    if (!this.rows) {
      const stored = this.ports.stored();
      if (stored !== undefined && (!Array.isArray(stored) || !stored.every(isRow))) throw new Error("Unreadable ask journal");
      this.rows = (stored ?? []) as Row[];
      // an answer the last host was sending may have been typed: never sent again
      for (const row of this.rows) if (row.ask.state === "sending") {
        this.patch(row, { state: "unknown", reason: "host_restarted" });
        changed = true;
      }
    }
    const now = this.ports.now();
    const old = this.rows.filter(({ ask }) => askWaits(ask) && ask.createdAt + ASK_OPEN_MS <= now);
    for (const row of old) this.patch(row, { state: "expired" });
    const kept = this.rows.filter(({ ask }) => askWaits(ask) || ask.state === "sending" || ask.updatedAt + ASK_KEEP_MS > now);
    changed ||= old.length > 0 || kept.length < this.rows.length;
    this.rows = kept;
    if (changed) this.record();
    return this.rows;
  }

  private save(): void {
    if (this.rows) this.ports.store(this.rows);
  }

  /** A reason belongs to the state it came with. */
  private patch(row: Row, change: Partial<Omit<Ask, "id" | "rev">>): Ask {
    const { reason: _before, ...ask } = row.ask;
    row.ask = { ...ask, ...change, rev: ask.rev + 1, updatedAt: Math.max(this.ports.now(), ask.updatedAt + 1) };
    return row.ask;
  }

  private publish(): void {
    this.ports.publish(this.list());
  }

  /** Records the change before anything acts on it or hears of it. A failed write leaves the ask as it was. */
  private commit(row: Row, change: Partial<Omit<Ask, "id" | "rev">>, next: Partial<Pick<Row, "conversation" | "found" | "answered">> = {}): Ask {
    const before = { answered: undefined, found: undefined, ...row };
    const ask = this.patch(row, change);
    Object.assign(row, next);
    try { this.save(); } catch (error) { Object.assign(row, before); throw error; }
    this.publish();
    return ask;
  }

  /** A change that no person or agent asked for: it stands even when it cannot be written, and never fails what told of it. */
  private record(): void {
    try { this.save(); } catch { console.warn("Could not record a change to a question"); }
    this.publish();
  }

  private follow(row: Row, change: Partial<Omit<Ask, "id" | "rev">>): void {
    this.patch(row, change);
    this.record();
  }

  /** Reading changes nothing: a roster that misses a terminal once closes no question (settle). */
  list(): Ask[] { return this.load().map(row => row.ask); }

  private row(id: string): Row {
    const row = this.load().find(entry => entry.ask.id === id);
    if (!row) throw new AskError("ask_missing", "This PC has no record of the question.", 404);
    return row;
  }

  get(id: string): Ask { return this.row(id).ask; }
  /** The pane the asking terminal is in now; undefined when this roster does not have it. */
  paneOf(id: string, roster: AskRoster): string | undefined {
    const { lifetime, terminal } = this.row(id);
    return roster.lifetime !== undefined && this.ports.digest(roster.lifetime) === lifetime ? roster.panes.get(terminal) : undefined;
  }

  create(owner: string, input: AskCreate, source: AskTarget & { readonly terminal: string; readonly lifetime: string; readonly agent: TaskAgent }): Ask {
    const rows = this.load();
    const conversation = this.ports.digest(source.conversation);
    const key = this.ports.digest([owner, conversation, input.key]);
    const request = this.ports.digest([input.question, input.why ?? null, input.choices.map(({ label }) => label)]);
    const old = rows.find(row => row.key === key);
    if (old) {
      if (old.request !== request) throw new AskError("ask_key_reused", "Use a new key for a different question.");
      return old.ask;
    }
    if (rows.filter(row => row.conversation === conversation && askWaits(row.ask)).length >= ASK_OPEN_MAX) {
      throw new AskError("ask_limit", `This conversation already has ${ASK_OPEN_MAX} questions waiting. Withdraw one, or wait for an answer.`);
    }
    if (rows.length >= MAX_RECORDS) throw new AskError("ask_full", "This PC keeps no more questions right now.", 429);
    const now = this.ports.now();
    const ask: Ask = { id: this.ports.newId(), rev: 1, from: source.paneId, agent: source.agent, state: "open", question: input.question,
      ...(input.why !== undefined && { why: input.why }), choices: input.choices.map(({ label }) => ({ label })), createdAt: now, updatedAt: now };
    rows.push({ ask, key, request, terminal: source.terminal, lifetime: this.ports.digest(source.lifetime), conversation });
    try { this.save(); } catch (error) { rows.pop(); throw error; }
    this.publish();
    return ask;
  }

  /**
   * The first press wins. The same press again answers what it did; any other late one gets the ask as it is now. `now`: the
   * conversation in the asking terminal, null when it could not be verified, undefined when the terminal was not listed.
   */
  answer({ id, rev, choice }: AskAnswer, now: AskTarget | null | undefined, person: AskPerson): Ask {
    const row = this.row(id);
    const { ask } = row;
    if (ask.state !== "open" && ask.choice === choice) return ask;
    if (ask.state !== "open" || ask.rev !== rev) throw new AskError("ask_changed", "This question was already answered or closed.", 409, ask);
    if (!ask.choices[choice]) throw new AskError("invalid_ask", "Pick one of the offered answers.", 400);
    const answered = { device: person.device, ...(person.label !== undefined && { label: person.label }) };
    return this.deliver(row, now, person, row.conversation, { choice, ...(person.label !== undefined && { answeredBy: person.label }) }, { answered });
  }

  /**
   * A person sends an answer that was not typed. Only a card that already says the conversation changed offers another one
   * ("Send to this conversation"): the one the page showed at the press (`shown`), or, when the page has no name for it, the
   * one the card was told of. Any other goes to the conversation that asked. A terminal that shows another one by now gets
   * nothing, and the card says so again.
   */
  resend(id: string, rev: number, now: AskTarget | null | undefined, person: AskPerson, shown?: string): Ask {
    const row = this.row(id);
    if (row.ask.state !== "undelivered" || row.ask.rev !== rev) throw new AskError("ask_changed", "This answer is not waiting to be sent.", 409, row.ask);
    if (now === null) throw new AskError("ask_target_required", "Ovis cannot verify the conversation in this terminal. Use Terminal.", 409, row.ask);
    const other = shown === undefined ? row.found : this.ports.digest(shown);
    return this.deliver(row, now, person, row.ask.reason === "conversation_changed" && other !== undefined ? other : row.conversation);
  }

  /** `picked`: the conversation the person means, as a digest. */
  private deliver(row: Row, to: AskTarget | null | undefined, person: AskPerson, picked: string, change: Partial<Ask> = {}, next: Partial<Pick<Row, "answered">> = {}): Ask {
    if (to === undefined) {
      // the terminal may be gone, and the look at its end may have failed: this one closes the card
      void this.settle();
      throw new AskError("ask_unavailable", "Ovis cannot see this terminal right now. Nothing was sent. Try again.", 503, row.ask);
    }
    if (to === null) return this.commit(row, { ...change, state: "undelivered", reason: "conversation_unverified" }, next);
    const found = this.ports.digest(to.conversation);
    if (found !== picked) return this.commit(row, { ...change, state: "undelivered", reason: "conversation_changed" }, { ...next, found });
    // on disk before it is typed: a host that stops here never types it a second time
    const ask = this.commit(row, { ...change, state: "sending" }, { ...next, conversation: picked });
    const ended = (end: Partial<Ask>): void => {
      if (row.ask.state !== "sending") return;
      this.follow(row, end);
      // it waits for the person again, and its terminal may have ended while it did not
      if (askWaits(row.ask)) void this.settle();
    };
    this.ports.send({ id: this.ports.newId(), paneId: to.paneId, text: askAnswerText(ask, ask.choices[ask.choice!]!.label), binding: to.binding, grant: person.grant })
      .done.then(result => ended("sent" in result ? { state: "delivered" }
        : "refused" in result ? { state: "undelivered", reason: result.refused.code } : { state: "unknown", reason: "delivery_unknown" }),
      () => ended({ state: "unknown", reason: "delivery_unknown" }));
    return ask;
  }

  /** `terminal`: the asking agent's own; a person's page names none. */
  withdraw(id: string, terminal?: string): Ask {
    const row = this.row(id);
    if (terminal !== undefined && terminal !== row.terminal) throw new AskError("ask_access", "Only the pane that asked, or a person, can close this question.", 403);
    if (row.ask.state === "withdrawn") return row.ask;
    if (!askWaits(row.ask)) throw new AskError("ask_changed", "This question was already answered or closed.", 409, row.ask);
    return this.commit(row, { state: "withdrawn", reason: terminal === undefined ? "person" : "agent" });
  }

  /** What the host tells its pages: a moved pane takes its cards along, and any other change of the layout may have ended one. */
  observe(message: ServerMessage): void {
    if (message.type === "pane-moved") {
      for (const row of this.rows ?? []) if (row.ask.from === message.from) this.follow(row, { from: message.to });
    } else if (message.type === "session-changed" || message.type === "pane-exited") void this.settle();
  }

  /** The runtime was replaced: no terminal of it is left to answer. */
  runtimeReplaced(): void {
    for (const row of this.rows ?? []) if (askWaits(row.ask)) this.follow(row, { state: "withdrawn", reason: "terminal_ended" });
  }

  /**
   * Closes the questions whose terminal ended, and finds the ones that moved unseen. One roster proves no end, since one read
   * while a runtime reconnects can miss a terminal: the runtime must say that the pane is gone, and the next roster agree.
   */
  settle(): Promise<void> {
    this.unsettled = true;
    return this.settling ??= (async () => {
      while (this.unsettled) {
        this.unsettled = false;
        try { await this.look(); }
        catch { /* the runtime or the journal could not be read: the next change of the layout asks again, or one that came meanwhile */ }
      }
      this.settling = undefined;
    })();
  }

  private async look(): Promise<void> {
    const waiting = () => this.load().filter(row => askWaits(row.ask));
    if (waiting().length === 0) return;
    const roster = await this.ports.roster();
    if (roster.lifetime === undefined) return;
    const suspects: Row[] = [];
    for (const row of waiting()) {
      if (row.lifetime !== this.ports.digest(roster.lifetime)) { this.follow(row, { state: "withdrawn", reason: "terminal_ended" }); continue; }
      const paneId = roster.panes.get(row.terminal);
      if (paneId === undefined) suspects.push(row);
      else if (paneId !== row.ask.from) this.follow(row, { from: paneId });
    }
    for (const row of suspects) {
      const { from } = row.ask;
      if (!await this.ports.gone(from)) continue;
      const again = await this.ports.roster();
      if (again.lifetime === roster.lifetime && !again.panes.has(row.terminal) && askWaits(row.ask) && row.ask.from === from) {
        this.follow(row, { state: "withdrawn", reason: "terminal_ended" });
      }
    }
  }
}
