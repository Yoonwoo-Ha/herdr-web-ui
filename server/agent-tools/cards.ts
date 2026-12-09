/**
 * The card that approves a start on another PC (FAP design 5.1, stage 5): a person's approval for one such start, asked
 * each time. The card shows on the caller's own pane through the existing card surface (GET /api/pane/prompt, the prompt watch, the waiting status)
 * and is answered only by POST /api/pane/prompt/answer from the owner (access.ts ownerAccess). Its id is a fresh random
 * nonce, and it is tied to exactly what it shows: one run, one PC, one harness, folder and task, under the caller's key.
 * An answer settles that card once; a start runs at most once for it. Cards are kept on disk with their outcome, so a
 * restart neither forgets a start that went nor lets a key ask twice.
 *
 * The owner may answer "Always allow" instead (owner decision, 2026-11-30): that agent (its run) may then start on that PC
 * with no card, until he removes the pair in Settings or the run ends. Each such start is still audited, and removing
 * the pair takes effect at once, for the sessions opened under it too (hub.ts).
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { CardText, InteractivePrompt, PromptAnswer } from "../../shared/protocol.ts";
import { isRecord } from "../../shared/harness-tool.ts";
import { englishOf, own } from "../dialogs/shared.ts";
import { showable } from "../approvals/hub.ts";
import { writePrivate } from "./runs.ts";

/** how long a card waits for a person before it lapses */
export const CARD_LIFETIME_MS = 10 * 60_000;
/** cards that wait at once on this PC; a run asks one thing at a time */
export const CARDS_PENDING_MAX = 8;
/** a run whose last card was denied or lapsed asks nothing more for this long: a person is not asked over and over */
export const CARD_COOLDOWN_MS = 2 * 60_000;
/** an Allow this soon after the card showed is refused: a click meant for the card before it lands on nothing */
export const CARD_SETTLE_MS = 1_000;
/** settled cards kept so that a repeated call with the same key gets the same outcome */
const CARDS_KEPT = 256;
/** keys of cards trimmed from that list, kept so that such a key never asks or starts again */
const SPENT_KEPT = 4096;
/** the most of a task the card shows */
export const CARD_TASK_MAX = 4_000;
/** Whether the card can show this task in full: one it cannot is refused before any card is raised (hub.ts). */
export function cardShows(task: string | null): boolean { return task === null || task.length <= CARD_TASK_MAX && showable(task); }

export interface CardAsk {
  /** the run that asked, and the pane it asked from (where the card shows) */
  readonly run: string;
  readonly pane: string;
  readonly caller: string;
  readonly machine: { readonly id: string; readonly name: string; readonly kind: string; readonly server_id: string | null };
  readonly harness: string;
  readonly cwd: string | null;
  readonly task: string | null;
  readonly wire: string | null;
  readonly key: string;
}
export type CardState =
  | { readonly state: "pending" }
  | { readonly state: "approved" | "denied"; readonly by: string }
  | { readonly state: "lapsed" | "withdrawn"; readonly why: string };
export interface Card {
  readonly id: string;
  readonly ask: CardAsk;
  readonly created: number;
  state: CardState;
  /** when it stopped waiting, null while it waits */
  settledAt: number | null;
  /** the answer the start gave, once it ran: what a repeated call with the same key answers */
  outcome: object | null;
  /** the "Always allow" this card was answered with, or started under with no card shown */
  grant?: string;
  /** settles once the card is no longer pending */
  readonly decided: Promise<void>;
}
type Answered = (card: Card) => void;
/** One "Always allow": this run may start on this PC with no card. `machine.server_id` is the PC it was given for. */
export interface Grant {
  readonly id: string; readonly run: string; readonly pane: string; readonly caller: string;
  readonly machine: CardAsk["machine"]; readonly by: string; readonly at: number;
}

/** The fields a repeated ask must match for its key to stand for the same card. */
const same = (a: CardAsk, b: CardAsk) => a.machine.id === b.machine.id && a.harness === b.harness && a.cwd === b.cwd && a.task === b.task && a.wire === b.wire;

export class CrossPcCards {
  private readonly cards = new Map<string, Card>();
  private readonly settle = new Map<string, () => void>();
  private readonly listeners = new Set<Answered>();
  private readonly raised = new Set<Answered>();
  private readonly grants = new Map<string, Grant>();
  /** `<run>\0<key>` of each card trimmed, oldest first */
  private readonly spent = new Set<string>();
  private file: string | null = null;
  /** why a pending card no longer stands (its run ended, its PC went), or null: the hub tells, and such a card is withdrawn */
  stale: ((card: Card) => string | null) | null = null;
  constructor(private readonly now: () => number = Date.now) {}

  /** Keeps the cards in `file`: those it holds come back settled, and one that waited is withdrawn, as no person can answer it now. */
  persist(file: string): void {
    this.file = file;
    if (!existsSync(file)) return;
    let saved: unknown;
    try { saved = JSON.parse(readFileSync(file, "utf8")); } catch { saved = null; }
    const rows = isRecord(saved) && Array.isArray(saved.cards) ? saved.cards : [];
    for (const key of isRecord(saved) && Array.isArray(saved.spent) ? saved.spent : []) if (typeof key === "string") this.spent.add(key);
    for (const grant of isRecord(saved) && Array.isArray(saved.grants) ? saved.grants : []) {
      if (isRecord(grant) && typeof grant.id === "string" && typeof grant.run === "string" && isRecord(grant.machine)) this.grants.set(grant.id, grant as unknown as Grant);
    }
    for (const row of rows) {
      if (!isRecord(row) || typeof row.id !== "string" || !isRecord(row.ask) || !isRecord(row.state) || typeof row.created !== "number" || this.cards.has(row.id)) continue;
      const state = row.state.state === "pending" ? { state: "withdrawn" as const, why: "Ovis restarted before a person answered." } : row.state as CardState;
      // a start that was under way when Ovis stopped is never made again: it may have gone through there
      const outcome = isRecord(row.outcome) ? row.outcome : state.state === "approved"
        ? { contract: "fap/1", kind: "refusal", error: { code: "unavailable", message: "Ovis restarted while starting on that PC: it may or may not have started there. Look at that PC." } } : null;
      this.cards.set(row.id, { id: row.id, ask: row.ask as unknown as CardAsk, created: row.created, state, ...(typeof row.grant === "string" && { grant: row.grant }), settledAt: typeof row.settledAt === "number" ? row.settledAt : row.created, outcome, decided: Promise.resolve() });
    }
  }
  save(): void {
    if (this.file) writePrivate(this.file, JSON.stringify({ cards: [...this.cards.values()].map(({ decided: _decided, ...card }) => card), grants: [...this.grants.values()], spent: [...this.spent] }));
  }

  /** The card this run raised under `key`; "other" when the key was used for another ask, "spent" when its card is gone from the list. */
  find(ask: CardAsk): Card | "other" | "spent" | undefined {
    this.lapse();
    if (this.spent.has(`${ask.run}\0${ask.key}`)) return "spent";
    const card = [...this.cards.values()].find(c => c.ask.run === ask.run && c.ask.key === ask.key);
    return card && !same(card.ask, ask) ? "other" : card;
  }
  /**
   * Raises a new card, or, under an "Always allow" of this run for this PC (`grant`), records the start as allowed by it
   * with no card shown.
   */
  raise(ask: CardAsk, grant?: Grant): Card | "run_waits" | "full" {
    this.lapse();
    if (grant) {
      const card: Card = { id: `fap-on.${randomBytes(16).toString("hex")}`, ask, created: this.now(), state: { state: "approved", by: `always:${grant.by}` }, settledAt: this.now(), outcome: null, decided: Promise.resolve(), grant: grant.id };
      this.cards.set(card.id, card);
      this.trim();
      this.save();
      for (const listener of this.listeners) listener(card);
      return card;
    }
    const cards = [...this.cards.values()];
    if (cards.some(c => c.ask.run === ask.run && c.state.state === "pending")) return "run_waits";
    if (cards.some(c => c.ask.run === ask.run && c.state.state !== "approved" && c.settledAt !== null && this.now() - c.settledAt < CARD_COOLDOWN_MS)) return "full";
    if (cards.filter(c => c.state.state === "pending").length >= CARDS_PENDING_MAX) return "full";
    const { promise, resolve } = Promise.withResolvers<void>();
    const card: Card = { id: `fap-on.${randomBytes(16).toString("hex")}`, ask, created: this.now(), state: { state: "pending" }, settledAt: null, outcome: null, decided: promise };
    this.cards.set(card.id, card);
    this.settle.set(card.id, resolve);
    this.trim();
    this.save();
    for (const listener of this.raised) listener(card);
    return card;
  }
  shown(pane: string): Card | undefined {
    this.lapse();
    return [...this.cards.values()].find(c => c.ask.pane === pane && c.state.state === "pending");
  }
  /** A person's answer from the card (`by`: the device that answered): 0 denies, 1 allows once, 2 always allows this run there. */
  answer(body: PromptAnswer, by: string): "answered" | "changed" | "invalid" {
    this.lapse();
    const card = this.cards.get(body.prompt_id);
    if (!card || card.ask.pane !== body.pane_id || card.state.state !== "pending") return "changed";
    const { option_index: index } = body;
    if (body.option_indices !== undefined || body.custom_text !== undefined || body.step_back !== undefined || body.step_next !== undefined
      || body.step_index !== undefined || body.draft !== undefined || (index !== 0 && index !== 1 && index !== 2)) return "invalid";
    // an Allow that came before the card could be read is a click meant for something else
    if (index !== 0 && this.now() - card.created < CARD_SETTLE_MS) return "invalid";
    if (index === 2) {
      const { run, pane, caller, machine } = card.ask;
      const grant: Grant = { id: randomBytes(8).toString("hex"), run, pane, caller, machine, by, at: this.now() };
      for (const old of this.grants.values()) if (old.run === run && old.machine.id === machine.id) this.grants.delete(old.id);
      this.grants.set(grant.id, grant);
      card.grant = grant.id;
    }
    this.decide(card, { state: index === 0 ? "denied" : "approved", by });
    return "answered";
  }
  /** Withdraws every pending card `which` names: the grant it was asked under is gone. */
  withdraw(which: (card: Card) => boolean, why: string): void {
    for (const card of this.cards.values()) if (card.state.state === "pending" && which(card)) this.decide(card, { state: "withdrawn", why });
  }
  /** The "Always allow" this run has for this PC, given for the PC that is there now (`server_id`), if any. */
  grantFor(run: string, machine: string, serverId: string | null): Grant | undefined {
    return [...this.grants.values()].find(g => g.run === run && g.machine.id === machine && g.machine.server_id === serverId);
  }
  granted(id: string): boolean { return this.grants.has(id); }
  grantList(): Grant[] { return [...this.grants.values()]; }
  /** Takes an "Always allow" back: from now on that run asks again, and the sessions it opened under it take no more tasks. */
  revoke(id: string): boolean {
    if (!this.grants.delete(id)) return false;
    this.save();
    return true;
  }
  onAnswer(listener: Answered): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  /** Told of each card as it is raised: the pane it shows on is read again at once, not at the next tick. */
  onRaise(listener: Answered): () => void { this.raised.add(listener); return () => { this.raised.delete(listener); }; }

  private decide(card: Card, state: CardState): void {
    card.state = state;
    card.settledAt = this.now();
    this.settle.get(card.id)?.();
    this.settle.delete(card.id);
    this.save();
    if (state.state === "approved" || state.state === "denied") for (const listener of this.listeners) listener(card);
  }
  private lapse(): void {
    for (const card of this.cards.values()) {
      if (card.state.state !== "pending") continue;
      if (this.now() - card.created >= CARD_LIFETIME_MS) { this.decide(card, { state: "lapsed", why: "No person answered in time." }); continue; }
      const why = this.stale?.(card);
      if (why) this.decide(card, { state: "withdrawn", why });
    }
  }
  private trim(): void {
    for (const card of this.cards.values()) {
      if (this.cards.size <= CARDS_KEPT) return;
      if (card.state.state !== "pending") {
        this.cards.delete(card.id);
        this.spent.add(`${card.ask.run}\0${card.ask.key}`);
        if (this.spent.size > SPENT_KEPT) this.spent.delete(this.spent.values().next().value!);
      }
    }
  }
}

const TITLE = own("Start an agent on another PC");
const ALLOW = own("Allow once");
const DENY = own("Deny");

/** The card as the chat draws it: who asks, which PC, which agent, the folder and the task; Deny first, Allow once, Always allow. */
export function crossPcCard(card: Card): InteractivePrompt {
  const { ask } = card;
  const reach = own(ask.machine.kind === "hc" ? "no Ovis there: the terminal only" : "its own Ovis runs it");
  const body: CardText = own("Asked by: {caller}\nPC: {pc} ({reach})\nAgent: {harness}\nFolder: {folder}\nTask: {task}\n\nAllowing opens one session there; what the agent sends it later needs no card.", {
      caller: ask.caller, pc: ask.machine.name, reach, harness: ask.wire ? `${ask.harness} (${ask.wire})` : ask.harness,
      folder: ask.cwd ?? own("the PC's home folder"), task: ask.task ?? own("(none)") });
  const question = own("Start {harness} on {pc}?", { harness: ask.harness, pc: ask.machine.name });
  const options = [DENY, ALLOW, own("Always allow this agent on {pc}", { pc: ask.machine.name })];
  return {
    id: card.id, agent: "ovis", kind: "approval", title: englishOf(TITLE), question: englishOf(question), body: englishOf(body),
    options: options.map(label => ({ label: englishOf(label), description: null })), multi_select: false, custom_option_index: null,
    own_text: { title: TITLE, question, body, labels: Object.fromEntries(options.map((label, i) => [i, label])) },
  };
}

export const crossPcCards = new CrossPcCards();
