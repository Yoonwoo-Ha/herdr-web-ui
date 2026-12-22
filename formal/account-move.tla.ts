/**
 * Formal TLA-ts model of `AccountMove` (`apps/host/account/account-move.ts`).
 *
 * Imports and drives the production `AccountMove` class directly, from a PC in account a that a window moves to account b.
 * The account service answers each request by an action of its own, so the window's asks and its Cancel, the server's own
 * retry, a removal by either account, an add back to the old one, a new relay identity and a stop of the PC fall between
 * any two requests of a move. An answer may be lost after the service did what was asked, a write of the binding or the
 * journal may be refused, and the PC may stop before any one write of a step.
 *
 * Verifies:
 * - `nothingWrongWasDone`, judged at every write, request and answer:
 *   - once the destination's admission was taken a cancel gives nothing up, and once the PC switched nothing does;
 *   - the PC switches only to the listing the service last named as admitted, with the pass asked for there before;
 *   - the journal goes only once the old account was left, the PC is back in it, or a new identity cannot leave it;
 *   - the PC never leaves the account it is in, and never turns that account's rows into pairings of its own;
 *   - an ask hears "aborted" only of a PC that is not in the destination, "moved" only of one that switched, and
 *     "pending" or "sign in" only of a move that was under way.
 * - `aMoveGoesOn`: while a journal stands, a request is under way or a retry is set, so the server finishes by itself.
 *
 * Bounds (`BOUNDS`): one move and one retry, at any moment after it is set, and each variant crosses what can fall
 * between one another: two Cancels and a lost answer (`cancels`); the window's admit, its poll and a Cancel (`polls`); a
 * refused write, a destination that drops the PC and a Cancel (`denied`); a stop of the PC and a Cancel (`stops`); a lost
 * answer, a destination that drops the PC and an add back to the old account (`returns`); a new listing in the
 * destination (`relists`); a new relay identity and a Cancel (`identity`).
 * `journal` stands for `MoveJournalFile`, `relay` for `RelayService` and `mailbox` for `AccountMailbox`, by what each says
 * it does. Left out: the sibling folder, a journal that cannot be read, another Ovis on the same folder, how long a retry
 * waits, an account service that is off, a leave still on its way as the PC is added to that account again
 * (account-move.contract.test.ts has the files and the restarts), and the relay pass on disk: the switch brings it, and
 * apps/host/relay/pass.ts asks for a new one where the PC stopped before it was kept (pass.test.ts).
 *
 * Traceability: `apps/host/account/account-move.ts`
 */
import { AccountMove, type MovePorts } from "../apps/host/account/account-move.ts";
import { AccountServiceRefusal } from "../apps/host/account/service-refusal.ts";
import type { MoveJournal } from "../apps/host/account/account-move-journal.ts";
import type { AccountMoveAborted } from "../packages/protocol/protocol.ts";

type Account = "a" | "b";
type Wide = "cancels" | "polls" | "denied" | "stops" | "returns" | "relists" | "identity";
type Spent = Record<"polls" | "cancels" | "admits" | "retries" | "fails" | "denies" | "stops" | "drops" | "returns" | "identities", number>;
const NONE: Spent = { polls: 0, cancels: 0, admits: 0, retries: 1, fails: 0, denies: 0, stops: 0, drops: 0, returns: 0, identities: 0 };
const BOUNDS: Record<Wide, Spent> = {
  cancels: { ...NONE, cancels: 2, fails: 1 },
  polls: { ...NONE, admits: 1, polls: 1, cancels: 1 },
  denied: { ...NONE, cancels: 1, denies: 1, drops: 1 },
  stops: { ...NONE, cancels: 1, stops: 1 },
  returns: { ...NONE, fails: 1, drops: 1, returns: 1 },
  relists: { ...NONE, admits: 1, drops: 1 },
  identity: { ...NONE, cancels: 1, identities: 1 },
};
/** What the disk does with the writes of one step: takes them, refuses the first, or the PC stops after so many. */
type Disk = "takes" | "refuses" | 0 | 1 | 2 | 3;

let wide: Wide | null = null;
const spent: Spent = { ...NONE, retries: 0 };
const spend = (what: keyof Spent): boolean => {
  if (wide === null || spent[what] >= BOUNDS[wide][what]) return false;
  spent[what] += 1;
  return true;
};

/** on the PC's disk */
let binding: { readonly account: Account; readonly bind_id: string; readonly listing_id?: string } | null = { account: "a", bind_id: "a1" };
let journal: MoveJournal | null = null;
let notice: { readonly id: string; readonly from: string; readonly answer: AccountMoveAborted } | null = null;
let switched = false;
let named: Account = "a";
/** the account whose rows the PC holds as that account's */
let rows: Account | null = "a";
let identity: "s1" | "s2" = "s1";

/** at the account service */
let listedInA = true;
let listing: { readonly id: "l1" | "l2"; admission: "waiting" | "taken" } | null = null;
let lastNamed: string | null = null;

interface Process { alive: boolean }
interface Request { readonly what: string; readonly settle: (how: "yes" | "no" | "lost") => void }
let requests: Request[] = [];
let retries: (() => void)[] = [];
let disk: Disk = "takes";
let violation: string | null = null;

const me = (): MovePorts["relay"] extends { currentIdentity(): infer I } ? I : never => ({ server_id: identity }) as never;

function portsOf(process: Process): MovePorts {
  /** One write: refused, never made as the PC stops before it, or made. */
  const write = (make: () => void): void => {
    if (disk === "refuses") { disk = "takes"; throw new Error("EPERM"); }
    if (disk === 0) { disk = "takes"; process.alive = false; }
    if (!process.alive) throw new Error("the PC stopped");
    if (disk !== "takes") disk -= 1;
    make();
  };
  const asks = <T>(what: string, does: () => T, refused?: T): Promise<T> => new Promise((resolve, reject) => {
    if (!process.alive) return;
    requests.push({ what, settle: (how) => {
      if (how === "yes") { try { resolve(does()); } catch (error) { reject(error as Error); } return; }
      if (how === "lost") { try { does(); } catch { /* it is not heard either */ } }
      if (refused === undefined) reject(new Error("503")); else resolve(refused);
    } });
  });
  let brought: string | null = null;
  return {
    newId: () => "m1",
    switched: () => {},
    clock: {
      now: () => ({ toISOString: () => "now" }) as Date,
      later: (retry) => {
        if (process.alive) retries.push(retry);
        return () => { retries = retries.filter((other) => other !== retry); };
      },
    },
    journal: {
      read: () => journal,
      aborted: (id) => notice !== null && (id === undefined || notice.id === id) ? notice : null,
      begin: (intent) => {
        if (journal === null) write(() => { journal = intent; });
        return journal;
      },
      commit: (intent, work) => journal?.id !== intent.id || notice?.id === intent.id ? undefined : work(),
      remove: (intent, mayRemove, reason) => {
        if (journal?.id !== intent.id || !mayRemove()) return false;
        if (reason === "cancelled" && listing?.admission === "taken" && notice === null) violation ??= "a move whose admission was taken was cancelled";
        if (reason !== undefined && switched) violation ??= "a move that switched was given up";
        if (reason !== undefined) write(() => { notice = { id: intent.id, from: intent.from.account, answer: { state: "aborted", account: intent.into, reason } }; });
        write(() => {
          journal = null;
          if (switched && listedInA && binding?.account !== "a" && identity === "s1") violation ??= "the journal went before the old account was left";
        });
        return true;
      },
    },
    devices: {
      failsClosed: false,
      revokeAllError: null,
      account: () => binding?.account ?? null,
      standingAccountBinding: () => binding,
      accountClears: () => switched ? [{ bind_id: "a1", reason: "unlisted", by: "move", moved: { from: "a", into: "b", at: "now" } }] : [],
      rebindAccount: (from, next) => {
        if (binding?.bind_id !== from) throw new Error("the binding to move no longer stands");
        if (next.listing_id !== lastNamed) violation ??= "the PC switched to a listing that was not the one admitted";
        write(() => { binding = { account: "b", bind_id: "b1", listing_id: next.listing_id }; switched = true; });
        if (brought !== "b") violation ??= "the switch asked for a second pass";
      },
      settleMovedRows: ({ from }) => {
        if (rows !== from) return;
        if (binding?.account === from) violation ??= "rows of the account the PC is in became pairings of its own";
        write(() => { rows = null; });
      },
    },
    relay: {
      publicFields: () => ({ server_id: identity, public_key: "key", relay: "relay" }),
      currentIdentity: me,
      switchWithPass: (_answer, account, change) => { brought = account; try { change(); } finally { brought = null; } },
      savedRelayAccount: () => named,
      setRelayAccount: (account) => { write(() => { named = account as Account; }); return true; },
    },
    mailbox: {
      serviceOff: () => false,
      admission: () => asks("admission", () => {
        if (listing === null) return null;
        listing = { id: listing.id, admission: "taken" };
        return { account: "b", new_until: "later", listing_id: listing.id };
      }),
      moveListing: () => asks("listing", () => {
        const admitted = listing?.admission === "taken";
        lastNamed = admitted ? listing!.id : null;
        return { listing: listing?.id ?? null, admitted };
      }),
      moveRelayPass: () => asks("pass", () => {
        if (listing === null) throw new AccountServiceRefusal(403, "not_listed", "/v1/pc/relay-pass");
        return { pass: "b" };
      }),
      // what the old account says of the PC is read first: a removal there ends the binding, and the switch with it
      commitMove: (from, work) => asks("switch", () => {
        if (!listedInA && binding?.account === "a") binding = null;
        return binding?.bind_id === from ? work() : undefined;
      }, null).then((outcome) => outcome ?? undefined),
      complete: (_account, listingId) => asks("complete", () => { if (listing?.id !== listingId) binding = null; }, undefined).catch(() => undefined),
      leaveMovedAccount: () => {
        if (binding?.account === "a") violation ??= "the PC left the account it is in";
        return asks("leave", () => { listedInA = false; });
      },
    },
  };
}

let running: Process = { alive: true };
let move = new AccountMove(portsOf(running));

/** Whether a move was under way as this step began: an answer worked out in it may be heard after the move's end. */
let stood = false;
const quiet = (): void => { disk = "takes"; stood = journal !== null; };

/** An ask of the window, its answer judged as it comes. */
function ask(stage?: "prepare" | "cancel"): void {
  const by = running;
  void move.order(stage === undefined ? { into: "b" } : { into: "b", stage }).then((answer) => {
    if (!by.alive || "error" in answer) return;
    if (answer.state === "aborted" && binding?.account === "b") violation ??= "the window heard that the PC did not move, and it did";
    if (answer.state === "moved" && !switched) violation ??= "the window heard that the PC moved, and it did not";
    if ((answer.state === "pending" || answer.state === "sign_in") && !stood) violation ??= `the window heard ${answer.state} of a move that ended`;
  });
}

/** The window's first ask, before it lists the PC in the destination; where no `admits` is to come it did so at once. */
export const begins = (more: Wide): void => {
  if (wide !== null) return;
  wide = more;
  if (more === "relists" || BOUNDS[more].admits === 0) listing = { id: "l1", admission: "waiting" };
  quiet();
  ask("prepare");
};

/** The window lists the PC in the destination and admits it there. */
export const windowAdmits = (): void => {
  if (listing !== null || identity !== "s1" || !spend("admits")) return;
  listing = { id: wide === "relists" ? "l2" : "l1", admission: "waiting" };
};

export const windowPolls = (): void => {
  if (!running.alive || !spend("polls")) return;
  quiet();
  ask();
};

export const windowCancels = (): void => {
  if (!running.alive || !spend("cancels")) return;
  quiet();
  ask("cancel");
};

const answers = (how: "yes" | "no" | "lost", takes: Disk): void => {
  const [request] = requests;
  if (request === undefined) return;
  quiet();
  disk = takes;
  requests = requests.slice(1);
  request.settle(how);
};

export const serviceAnswers = (): void => { answers("yes", "takes"); };

/** An answer that never comes, of a request the service did (`done`) or not. */
export const serviceFails = (done: boolean): void => {
  if (requests.length > 0 && spend("fails")) answers(done ? "lost" : "no", "takes");
};

/** The service answers, and the disk refuses the first write of what follows. */
export const writeIsRefused = (): void => {
  if (requests.some(({ what }) => what === "switch" || what === "leave" || what === "listing") && spend("denies")) answers("yes", "refuses");
};

/** The service answers, and the PC stops after so many writes of what follows. */
export const stopsAfter = (writes: 0 | 1 | 2 | 3): void => {
  if (requests.some(({ what }) => what === "switch" || what === "leave" || what === "listing") && spend("stops")) answers("yes", writes);
};

export const retryFires = (): void => {
  const [retry] = retries;
  if (retry === undefined || !spend("retries")) return;
  quiet();
  retries = retries.slice(1);
  retry();
};

/** The PC stops between two steps. */
export const stops = (): void => {
  if (wide === null || !running.alive || !spend("stops")) return;
  running.alive = false;
};

/** The PC starts again: nothing of the stopped server goes on. */
export const starts = (): void => {
  if (running.alive) return;
  quiet();
  requests = [];
  retries = [];
  running = { alive: true };
  move = new AccountMove(portsOf(running));
  move.resume();
};

/** The destination drops the PC. */
export const destinationDrops = (): void => {
  if (listing === null || !spend("drops")) return;
  listing = null;
};

/** The PC reads its account's mailbox: one that lists it no more lets it go. */
export const pcReads = (): void => {
  if (!running.alive || binding?.account !== "b" || listing !== null) return;
  binding = null;
};

/** A person adds the PC to its old account again. */
export const addedAgain = (): void => {
  if (!running.alive || binding !== null || requests.some(({ what }) => what === "leave") || identity !== "s1" || !spend("returns")) return;
  listedInA = true;
  binding = { account: "a", bind_id: "a2" };
  named = "a";
  rows = "a";
};

/** The relay identity is reset: the PC leaves its account, and is another PC to the service. */
export const newIdentity = (): void => {
  if (!running.alive || !spend("identities")) return;
  binding = null;
  identity = "s2";
};

export const nothingWrongWasDone = (): boolean => violation === null;
export const aMoveGoesOn = (): boolean => !running.alive || journal === null || requests.length > 0 || retries.length > 0;
