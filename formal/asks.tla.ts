/**
 * Formal TLA-ts model of `AskBook` (`apps/host/core/asks.ts`): the record of the questions agents ask their person.
 *
 * Imports and drives the production `AskBook` class directly. A read of the runtime and a send end in a step of their own,
 * so that a press, another conversation or a restart falls between them. A restart makes a new book from the stored journal.
 *
 * Verifies, in every state:
 * - `typedAtMostOnce`: an answer is typed at most once, also over a restart and with "Send again".
 * - `typedOnlyWherePicked`: it is typed only into the conversation the person meant: the one that asked, or for "Send to
 *   this conversation" the one the page showed. A second device's other answer, and a press on an older card, do nothing.
 * - `endedStaysEnded`: an answered question never opens again, and a delivered, lost, withdrawn or expired one never changes.
 * - `noneHangs`: a press on an open question answers it, and what waits for the host has a send or a look on its way.
 * - `onlyAnEndCloses`: the host closes a question only when its terminal really ended.
 * - `thePageIsTold`: an open page has heard all that a page connecting now is told.
 *
 * Bounds: 1 terminal, 2 conversations with a question each, 1 "Send again" that finds the terminal, and 2 mishaps after the
 * first question, out of: the other conversation, the terminal's end, its runtime replaced, a restart (the terminal open or
 * closed meanwhile), a read that fails or misses the terminal, and a week, which is the last one. q2 is there for what two
 * rows do to each other: it is asked while q1 is not over, q1 is not withdrawn after that, and q2 has no "Send again", no
 * withdrawal and no lost send.
 *
 * Assumed of the ports, and left out: a send types only while the terminal shows its binding, says `refused` only when
 * nothing was typed, and ends within its deadline (`delegation-send.ts`); a pane ID names one terminal for a runtime's life,
 * as both runtimes do; a roster read while the runtime was replaced has no lifetime (`session-manager.ts`); the journal can
 * be written. A send that was lost, or on its way at a restart, counts as typed. Also left out: a moved pane, the limit of
 * two and the reused key, a conversation that cannot be verified, and who may answer (`asks.test.ts`, `ask-routes.test.ts`).
 *
 * Traceability: `apps/host/core/asks.ts`, `apps/host/routes/ask-routes.ts`, `apps/host/core/server-core.ts`
 */
import { AskBook, AskError, ASK_OPEN_MS, type AskPorts, type AskRoster } from "../apps/host/core/asks.ts";
import type { AskTarget } from "../apps/host/core/ask-target.ts";
import type { SendResult } from "../apps/host/core/delegations.ts";
import type { Ask } from "../packages/protocol/ask.ts";

type Talk = "A" | "B";
type Question = "q1" | "q2";
type Card = Pick<Ask, "id" | "state" | "rev" | "reason">;

const MISHAPS = 2;
const SENDS_AGAIN = 1;

/** the terminal: the runtime that has it, whether it still runs, and the conversation it shows */
let runtime: 1 | 2 = 1;
let alive = true;
let talk: Talk = "A";
/** the terminal showed both conversations */
let switched = false;
let clock = 0;
let mishaps = 0;
let sendsAgain = 0;
/** the journal on disk, and the questions as the page was last told */
let journal: string | null = null;
let page: readonly Card[] = [];
const asked: { [question in Question]?: { readonly runtime: 1 | 2; pick: Talk; typed: number } } = {};
let sends: { readonly ask: Question; readonly binding: string; end(result: SendResult): void }[] = [];
let reads: { readonly of: "roster" | "pane"; readonly gone: boolean; end(how: "right" | "misses" | "fails"): void }[] = [];
/** the conversation the host found when it last told that the conversation changed */
let onCard: Talk | null = null;
let naming: Question | null = null;
let strayed: string | null = null;
let untold: string | null = null;
let reopened: string | null = null;
let stuck: string | null = null;
/** a look at the runtime that began after the terminal ended failed: only then may a question of it wait for another cause */
let misread = false;

const bindingNow = (): string | null => alive ? `${talk}${String(runtime)}` : null;
/** a look that begins now is one at a terminal that is gone, or at a runtime that replaced it */
const ofAnEnd = (): boolean => !alive || runtime === 2;
const card = (question: Question): Card | undefined => page.find((ask) => ask.id === question);
const going = (question: Question): boolean => ["open", "sending", "undelivered"].includes(card(question)?.state ?? "");

/** The page hears of the book. An answered question never opens again, and one that is over changes no more. */
function tell(asks: readonly Ask[]): void {
  for (const { id, state } of page) {
    const now = asks.find((entry) => entry.id === id)?.state;
    if (now === undefined || now === state || state === "open") continue;
    if (now === "open" || (state !== "sending" && state !== "undelivered")) reopened ??= `${id}: ${state}, then ${now}`;
  }
  page = asks.map(({ id, state, rev, reason }) => ({ id, state, rev, ...(reason !== undefined && { reason }) }));
}

const ports: AskPorts = {
  send: (order) => {
    let end!: (result: SendResult) => void;
    const done = new Promise<SendResult>((resolve) => { end = resolve; });
    sends.push({ ask: order.text.endsWith("Ask q1)") ? "q1" : "q2", binding: order.binding, end });
    return { scope: undefined, abort: () => {}, done };
  },
  publish: tell,
  now: () => clock,
  newId: () => naming ?? "send",
  digest: (value) => Array.isArray(value) ? value.join("|") : String(value),
  stored: () => journal === null ? undefined : JSON.parse(journal) as unknown,
  store: (rows) => { journal = JSON.stringify(rows); },
  roster: () => {
    const of = runtime;
    const listed = alive;
    return new Promise<AskRoster>((resolve, reject) => {
      reads.push({ of: "roster", gone: ofAnEnd(), end: (how) => {
        if (how === "fails") reject(new Error("The runtime did not answer"));
        // a runtime replaced under the read leaves the roster without a lifetime (session-manager.ts passiveSnapshot)
        else resolve({ lifetime: of === runtime ? `r${String(of)}` : undefined, panes: new Map(listed && how === "right" ? [["t", "p"]] : []) });
      } });
    });
  },
  gone: () => {
    const missing = !alive;
    return new Promise<boolean>((resolve) => { reads.push({ of: "pane", gone: ofAnEnd(), end: (how) => { resolve(how === "right" && missing); } }); });
  },
};
let book = new AskBook(ports);

/** every continuation of what this step did runs before the next step */
async function rest(): Promise<void> { for (let turn = 0; turn < TURNS; turn += 1) await Promise.resolve(); }
const TURNS = 4;

/** A page that connects now is told the same as the one already connected heard. */
function compare(): void {
  const now = book.list();
  if (now.length !== page.length || !now.every((entry, at) => entry.rev === page[at]!.rev && entry.state === page[at]!.state)) untold ??= "the page was not told";
}

function refused(run: () => unknown): boolean {
  try { run(); return false; } catch (error) { if (!(error instanceof AskError)) throw error; return true; }
}

const person = { device: null, grant: null };
/** What the route reads at a press: undefined when the runtime the question was asked in has no such terminal. */
function target(question: Question): AskTarget | undefined {
  const binding = bindingNow();
  return binding === null || asked[question]!.runtime !== runtime ? undefined : { paneId: "p", binding, conversation: binding };
}

/** The guarded send types only while the terminal still shows its binding. */
function type(send: { readonly ask: Question; readonly binding: string }): void {
  if (send.binding !== bindingNow()) return;
  const question = asked[send.ask]!;
  question.typed += 1;
  if (talk !== question.pick) strayed ??= `${send.ask} typed into ${talk}, picked for ${question.pick}`;
}

/** The agent asks: q1 in the first conversation, and q2 in the other one while q1 is not over. */
export const ask = (): void => {
  const id: Question = asked.q1 === undefined ? "q1" : "q2";
  const binding = bindingNow();
  if (binding === null || asked[id] !== undefined || (id === "q2" && (binding === "A1" || !going("q1")))) return;
  naming = id;
  book.create("o", { from: "p", key: id, question: "Q?", choices: [{ label: "Yes" }, { label: "No" }] },
    { paneId: "p", binding, conversation: binding, terminal: "t", lifetime: `r${String(runtime)}`, agent: "claude" });
  naming = null;
  asked[id] = { runtime, pick: talk, typed: 0 };
  compare();
};

/** A press that sends nothing must have started a look at the terminal, which is gone. */
function mustMove(on: Card, looking: number): void {
  if (card(on.id as Question)!.rev !== on.rev) return;
  if (alive && asked[on.id as Question]!.runtime === runtime) stuck ??= `${on.id} cannot be answered`;
  else if (reads.length > 0) misread &&= looking > 0;
  else stuck ??= `${on.id} waits in a terminal that is gone, and a press changes nothing`;
}

/** A person who wants to answer presses. A second device presses the other answer on the card it still shows. */
export const press = async (question: Question): Promise<void> => {
  const on = card(question);
  if (on === undefined) return;
  const to = target(question);
  if (on.state === "open") {
    const looking = reads.length;
    refused(() => book.answer({ id: question, rev: on.rev, choice: 0 }, to, person));
    mustMove(on, looking);
    if (to && card(question)?.reason === "conversation_changed") onCard = talk;
  }
  const flying = sends.length;
  if (!refused(() => book.answer({ id: question, rev: 1, choice: 1 }, to, person)) || sends.length > flying) strayed ??= "a second answer was taken";
  if (on.state !== "open" && card(question)?.rev === on.rev) return;
  await rest();
  compare();
};

/**
 * "Send again", or "Send to this conversation": the one the page shows. A page may still show the one before
 * (`stale`), or have no name for it (`unnamed`): then the press means the one the card was told of.
 */
export const sendAgain = async (what: "named" | "stale" | "unnamed"): Promise<void> => {
  const on = card("q1");
  if (on?.state !== "undelivered" || (what === "stale" && !switched)) return;
  const to = target("q1");
  if (to && sendsAgain >= SENDS_AGAIN) return;
  const other = talk === "A" ? "B" : "A";
  const saw = what === "named" ? talk : what === "stale" ? other : undefined;
  const entry = asked.q1!;
  const { pick } = entry;
  if (on.reason === "conversation_changed") entry.pick = saw ?? onCard!;
  const flying = sends.length;
  const looking = reads.length;
  if (!refused(() => book.resend("q1", on.rev - 1, to, person, talk))) strayed ??= "a press on an older card was taken";
  const taken = !refused(() => book.resend("q1", on.rev, to, person, saw === undefined ? undefined : `${saw}${String(runtime)}`));
  mustMove(on, looking);
  // also one that types nothing: each such press gives the card a new rev, so the states would never end
  if (to) sendsAgain += 1;
  if (sends.length === flying) entry.pick = pick;
  if (taken && card("q1")?.reason === "conversation_changed") onCard = talk;
  await rest();
  compare();
};

/** "Not needed", or the agent closes its own question. */
export const withdraw = (): void => {
  if (card("q1") === undefined || asked.q2 !== undefined) return;
  refused(() => book.withdraw("q1"));
  compare();
};

/** A send ends within its deadline (DELEGATION_SEND_MS). Lost: nobody knows whether it was typed, so here it was. */
export const endSend = async (what: "q1 sent" | "q1 refused" | "q1 lost" | "q2 as it can"): Promise<void> => {
  const send = sends.find((entry) => entry.ask === (what === "q2 as it can" ? "q2" : "q1"));
  const shown = send?.binding === bindingNow();
  if (send === undefined || (what === "q1 sent" && !shown)) return;
  const how = what === "q1 lost" ? "lost" : what === "q1 refused" || !shown ? "refused" : "sent";
  sends = sends.filter((entry) => entry !== send);
  if (how !== "refused") type(send);
  send.end(how === "sent" ? { sent: true } : how === "lost" ? { unknown: true } : { refused: { code: "refused", message: "" } });
  await rest();
  compare();
};

/** A read of the runtime ends, with what was true when it was asked. A mishap: it misses the terminal, or fails. */
export const endRead = async (how: "right" | "misses" | "fails"): Promise<void> => {
  const read = reads[0];
  if (read === undefined || (how !== "right" && mishaps >= MISHAPS) || (how === "misses" && read.of === "pane")) return;
  if (how !== "right") { mishaps += 1; misread ||= read.gone; }
  reads = reads.slice(1);
  read.end(how);
  await rest();
  compare();
};

/** The mishaps: `/clear` or a resume, the terminal's end or its runtime's, a restart of the host, a week without an answer. */
export const mishap = async (what: "other conversation" | "closed" | "runtime replaced" | "host restarts" | "closed while no host ran" | "a week"): Promise<void> => {
  if (asked.q1 === undefined || mishaps >= MISHAPS || (what !== "host restarts" && what !== "a week" && !alive) || (what === "runtime replaced" && runtime === 2) || (what === "a week" && clock > 0)) return;
  mishaps += 1;
  if (what === "other conversation") {
    talk = talk === "A" ? "B" : "A";
    switched = true;
  } else if (what === "closed") {
    alive = false;
    book.observe({ type: "pane-exited", pane_id: "p" });
  } else if (what === "runtime replaced") {
    runtime = 2;
    book.runtimeReplaced();
  } else if (what === "a week") {
    clock = ASK_OPEN_MS;
    mishaps = MISHAPS;
  } else {
    // what the host was sending may have been typed
    for (const send of sends) type(send);
    sends = [];
    reads = [];
    misread = false;
    if (what === "closed while no host ran") alive = false;
    book = new AskBook(ports);
    tell(book.list());
    void book.settle();
  }
  await rest();
  compare();
};

const ended = (question: Question): boolean => !alive || asked[question]?.runtime !== runtime;
const both = (holds: (question: Question) => boolean): boolean => holds("q1") && holds("q2");

export const typedAtMostOnce = (): boolean => both((question) => (asked[question]?.typed ?? 0) <= 1);
export const typedOnlyWherePicked = (): boolean => strayed === null;
export const endedStaysEnded = (): boolean => reopened === null;
export const onlyAnEndCloses = (): boolean => both((question) => card(question)?.reason !== "terminal_ended" || ended(question));
export const thePageIsTold = (): boolean => untold === null;

/**
 * What a waiting question waits for is on its way, so none hangs: a send that ends, or a look at a terminal that is gone.
 * Only after a look at that end failed it takes one more change of the layout, or a press (mustMove).
 */
export const noneHangs = (): boolean => stuck === null && both((question) => {
  const state = card(question)?.state;
  if (state === "sending") return sends.some((send) => send.ask === question);
  return (state !== "open" && state !== "undelivered") || !ended(question) || misread || reads.length > 0;
});
