/**
 * Formal TLA-ts model of a question alerted for as another conversation takes the pane (`CardWaits.carry`,
 * `apps/host/panes/card-waits.ts`).
 *
 * Imports and drives the production `CardWaits` class directly, around one pane whose agent asks once a turn, always in
 * the same words. The person starts another conversation between two turns. Ovis learns of it only when it reads the
 * roster (`learns`), by when that one may have asked. `learns` keeps the order of the roster's change in
 * `apps/host/core/status.ts`, and `hears`, `alertDue` and `told` are what web push does with a status
 * (`apps/host/services/notify/push.ts`).
 *
 * Verifies:
 * - `oneAlertPerAsking`: no asking is alerted for twice.
 * - `aQuestionFoundIsAlertedFor`: once a read after the switch was learned found the other conversation's first question on
 *   screen, its alert went out or is due.
 * - `aFinishIsHeard`: once the turn ended, push takes the pane as asking only where a wait of the pane's own says so.
 * - `nothingCarriedIsShown`: what is carried is not a wait.
 * - `pushKnowsWhatIsAsked`: push takes the pane as asking exactly while it waits or its question is carried.
 *
 * Bounds: 1 pane, 2 conversations, 2 turns (3 with `--full`), 3 reads, 1 of them caught mid-repaint.
 *
 * Left out: a status told late or never (work that begins unheard is not known to be another turn), answers from a card
 * (`card-waits.tla.ts`), questions in other words, and two questions in the same words in one turn, which are one wait where
 * no read falls between them. A read that says nothing is a hub test's (`apps/host/core/status-new-conversation.test.ts`).
 * An alert counts for the asking it was scheduled for.
 *
 * Traceability: `apps/host/panes/card-waits.ts`, `apps/host/core/status.ts`, `apps/host/services/notify/push.ts`
 */
import { CardWaits, type CardRead, type Roster } from "../apps/host/panes/card-waits.ts";
import type { AgentStatus, HerdrPane } from "../packages/protocol/protocol.ts";
import { FULL } from "./bounds.ts";

const PANE = "p1";
const TURNS = FULL ? 3 : 2;
const READS = 3;

let status: AgentStatus = "working";
let turn = 1;
/** the question on screen, by the turn that asked it (0: none), and the last turn that asked */
let shown = 0;
let asked = 0;
let conversation = 1;
let known = 1;
/** the first turn of the other conversation */
let itsTurn = 0;
let ticks = 0;
let repainted = false;
let read: { readonly settle: (found: CardRead) => void; readonly saw: number; readonly under: number } | null = null;
let ticking = false;
/** the question a read returns as it settles, and the one the last read under the conversation known now returned */
let returning = 0;
let found = 0;
/** web push: the last status it heard, the question whose alert is due (0: none), and the alerts sent for each */
let heard: AgentStatus = "working";
let due = 0;
const sent = [0, 0, 0, 0];

const cards = new CardWaits(
  () => new Promise<CardRead>((settle) => { read = { settle, saw: shown, under: known }; }),
  () => { alert(); },
);

const row = (): HerdrPane => ({ pane_id: PANE, agent: "codex", agent_status: status }) as HerdrPane;
const roster: Roster = { all: () => [row()], pane: row, lifetime: () => known };

function hears(next: AgentStatus): void {
  if (next === heard) return;
  heard = next;
  due = next === "blocked" ? returning : 0;
}
function alert(): void { hears(cards.alerted(PANE, status)); }
function reports(next: AgentStatus): void {
  cards.reported(PANE, next);
  status = next;
  alert();
}

export const asks = (): void => {
  if (status !== "working" || shown !== 0 || asked === turn) return;
  asked = turn;
  shown = turn;
};

export const answeredInTheTerminal = (): void => { shown = 0; };

export const rests = (): void => {
  if (status === "working" && shown === 0) reports("idle");
};

export const works = (): void => {
  if (status === "working" || turn >= TURNS) return;
  turn += 1;
  reports("working");
};

/** The same report once more, or a resync of the subscription. */
export const repeats = (): void => { reports(status); };

/** `/new` and `/clear` wait for the turn to end. */
export const anotherConversation = (): void => {
  if (status === "working" || conversation === 2) return;
  conversation = 2;
  itsTurn = turn + 1;
};

export const learns = (): void => {
  if (known === conversation) return;
  const told = heard === "blocked" && due === 0;
  const carried = status === "working" && told && cards.carry(PANE, status);
  if (!carried) {
    due = 0;
    heard = status;
    cards.forget(PANE);
  }
  known = conversation;
  found = 0;
};

export const alertDue = (): void => {
  if (due === 0) return;
  sent[due] = sent[due]! + 1;
  due = 0;
};

export const startTick = (): void => {
  if (ticking || ticks >= READS) return;
  ticks += 1;
  ticking = true;
  void cards.tick(roster, (pane) => pane.agent_status === "working").then(() => { ticking = false; });
};

/** The read returns the screen as it was when it began, or once a repaint with no card on it. */
export const finishRead = (saw: "screen" | "repaint"): void => {
  const running = read;
  if (running === null) return;
  if (saw === "repaint" && (repainted || running.saw === 0)) return;
  if (saw === "repaint") repainted = true;
  read = null;
  returning = saw === "screen" ? running.saw : 0;
  found = known === running.under ? returning : 0;
  running.settle(returning === 0 ? null : { kind: "question", id: "words" });
};

export const oneAlertPerAsking = (): boolean => sent.every((count) => count <= 1);
export const aQuestionFoundIsAlertedFor = (): boolean =>
  ticking || known === 1 || found !== itsTurn || found !== shown || sent[found]! > 0 || due === found;
export const aFinishIsHeard = (): boolean => status === "working" || cards.waiting(PANE) || heard !== "blocked";
export const nothingCarriedIsShown = (): boolean => cards.waiting(PANE) || cards.status(PANE, status) === status;
export const pushKnowsWhatIsAsked = (): boolean => (heard === "blocked") === cards.asks(PANE);
