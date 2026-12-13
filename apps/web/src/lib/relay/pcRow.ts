import type { MyPc } from "../account/myPcs.ts";
import type { AccountPcState } from "@ovis/sdk/host";
import type { RelayFailure } from "./shellState.ts";
import type { pcSession } from "./pcSession.ts";
import { type PcOpenReason, pcOpenability, type PcOpenability, type PcOpenHere } from "./pcOpenability.ts";
import { pcReachability, type PcReachability } from "./pcReachability.ts";
import type { PcFinding, PcStatus } from "./pcStatus.ts";

type AccountFacts = Partial<Pick<MyPc, "paired" | "offline" | "outdated" | "listed" | "joined" | "last_seen_at">>;

/**
 * The account's word on a PC a page lists without a directory row of its own (a link row, a folded tree), the one way
 * every such surface builds it: not heard from lately (`accountOff`), and, from a joined account row
 * (AccountOtherPc `lastSeenAt`), its last check-in, null before its first. No `lastSeenAt` (no fresh account read) says
 * nothing of the check-in.
 */
export function accountRowFacts(accountOff: ReadonlySet<string>, pc: { readonly server_id: string; readonly lastSeenAt?: string | null | undefined }): AccountFacts {
  const offline = accountOff.has(pc.server_id);
  return pc.lastSeenAt === undefined ? { offline } : { offline, listed: true, joined: true, last_seen_at: pc.lastSeenAt };
}

export interface PcRowFacts {
  readonly pc?: AccountFacts | undefined;
  readonly session?: ReturnType<typeof pcSession>;
  readonly failure?: RelayFailure | undefined;
  readonly openReason?: PcOpenReason | undefined;
  readonly accountCheck?: { readonly state: AccountPcState | undefined; readonly adding: boolean } | undefined;
  /**
   * What the page's account check found of a PC that has never checked in (PagePcs `accountAnswers`, kept no longer than
   * this page's own answer would be): it fills only the first-check gap, a row with no finding of its own whose account
   * says nothing against it, so a first check that answered replaces Checking… on every list as on the PC's account row.
   */
  readonly accountAnswer?: AccountPcState | undefined;
  readonly canRecheck?: boolean;
  /** This page can act on a failed session: check its own PC or reopen another hosted tree. */
  readonly retrySession?: boolean;
  readonly canAdd?: boolean;
  readonly probe?: PcStatus | undefined;
  /** The desktop open expired before the server listed the tunnel; its retry has no verdict yet. */
  readonly awaitingRegistration?: boolean | undefined;
  /** A refused saved pairing is being replaced by an account-key open, not waiting for a new pairing. */
  readonly accountFallback?: boolean | undefined;
  /** A pairing's current version observation. A definitive check also outranks an older directory read of that pairing. */
  readonly savedOutdated?: boolean;
  /** removed here, or this device removed by the PC (removedPcs): the row says Removed whatever else it knows */
  readonly removed?: boolean;
  /**
   * A live session to the PC on another route than the relay open `failure` is of (an SSH or address registration of an
   * account PC): live evidence that outranks that kept failure, which then is the relay route's detail.
   */
  readonly otherRouteUp?: boolean | undefined;
  /** the account service said this window's own sign-in was removed: the removal's reason, said with the word */
  readonly removedBy?: "account" | undefined;
  /** A failed directory read keeps the names, not the directory's word about presence. */
  readonly unread?: boolean;
  /**
   * Another PC of the account holds a live link to it now, as that PC's live answer says (pcLinksReach): positive
   * presence, read as an open session of this page's own would be. Never from a kept answer.
   */
  readonly reached?: boolean | undefined;
}

type GateFacts = PcRowFacts & { readonly pc: MyPc; readonly here: PcOpenHere };
type DisplayOnly = PcRowFacts & { readonly here?: never };
export type PcRowWord = "on" | "off" | "seen" | "checking" | "unknown" | "update" | "removed" | "connecting" | "reconnecting" | "failed" | "pairing-refused" | "disconnected" | "approval";

export interface PcRow extends PcReachability {
  /** The open failure still relevant to this row, not one superseded by a definitive off check. */
  readonly failure: RelayFailure | undefined;
  readonly actions: { readonly add: boolean; readonly recheck: boolean };
  readonly word: PcRowWord;
  /** For the offline fold and candidate list: an update or removal label never changes the reach finding. */
  readonly off: boolean;
  readonly dot: "ready" | "offline" | "checking" | "needs-you" | "failed" | undefined;
  /** Evidence forwarded to a candidate: retain the last finding while rechecking, or the first pending check. */
  readonly check: PcStatus | undefined;
  readonly answer: Extract<PcFinding, { kind: "answered" }> | undefined;
  readonly checkedAt: number | undefined;
  readonly firstCheck: boolean;
  /** this host's route to an account PC, where it says other than the PC itself (sameMachine): a detail of that route */
  readonly route?: PcRowWord | undefined;
  /** which way `route` is, where it is not the row's own (a failed relay open of a PC another route reaches live) */
  readonly routeWay?: "relay" | undefined;
  /** why a Removed row is removed, where that is known beyond the word */
  readonly removedBy: "account" | undefined;
}

const DOT: Readonly<Record<PcRowWord, PcRow["dot"]>> = {
  disconnected: "offline", connecting: "checking", reconnecting: "checking", failed: "failed", "pairing-refused": "failed",
  on: "ready", off: "offline", checking: "checking", update: "needs-you", approval: "needs-you", seen: undefined, unknown: undefined, removed: undefined,
};

const REACHED = { resting: false, state: "connected", away: null, approval: false } as const;

/** The directory sort, independent of a check changing while someone is reading the list. */
export function pcRowRank(pc: AccountFacts): number {
  return pc.outdated ? 1 : pc.offline ? 3 : pc.paired ? 0 : 2;
}

/** The PC refused the saved pairing, and no account-key open is replacing it. */
function refusalShown(facts: PcRowFacts): boolean {
  return facts.session?.pairingRefused === true && facts.accountFallback !== true;
}

function rowWord(facts: PcRowFacts, reach: PcReachability["reach"], firstCheck: boolean, failure: RelayFailure | undefined): PcRowWord {
  // Removed > update > the PC's refusal of the saved pairing > failure > session > check/directory: a refusal also
  // outranks a check that found the PC off, unless the account key is reopening the PC (accountFallback), whose session
  // word (after any reason the server knows) is the newer fact. None of these words grants admission.
  if (facts.removed) return "removed";
  if (facts.savedOutdated || failure === "needs-update" || facts.session?.update || facts.accountCheck?.state === "outdated") return "update";
  // `pc.outdated` is this device's own record of a version it saw too old (shell.tsx), not the directory's word: it
  // gives way only to a newer observation on the pairing itself (`savedOutdated` false) that the check confirms
  if (facts.pc?.outdated && (facts.savedOutdated === undefined || reach.kind === "unknown" || (reach.kind === "off" && reach.reason === "account"))) return "update";
  if (refusalShown(facts)) return "pairing-refused";
  if (facts.failure && !facts.openReason) {
    // A newer definitive off check can replace the open failure even when a stale roster still says connected.
    return failure === undefined || failure === "pc-offline" ? "off" : "failed";
  }
  // a session closed on purpose (a folded tree) says nothing of the PC: its word is what a check found, and before any
  // check the not-yet-known word a link row says in that state (Checking…, Unknown), never Disconnected
  // a check that reached the relay and found no PC outranks an account check's earlier "ready", so a stopped PC is never
  // kept On by an answer older than that check; a live link another PC holds to it now is live evidence of its own
  const foundOff = reach.kind === "off" && reach.reason === "pc";
  const session = facts.session && !facts.session.resting ? facts.session : facts.reached ? REACHED : undefined;
  if (session) {
    // A session that is not up says only that it is trying; a check that reached the relay and found no PC says the PC is
    // off, however long the session goes on trying (a stale reconnect never hides a fresh pc_online=false).
    if (session.state !== "connected" && reach.kind === "off" && reach.reason === "pc") return "off";
    // its login waits on the person's approval: neither a failure nor a try that is still under way
    if (session.approval && session.state !== "connected") return "approval";
    if (session.away) return session.away === "off" ? "off" : "failed";
    // after the server's own reason: the account key's try replaces only the refused pairing's error, never a reason it knows
    if (facts.accountFallback && session.state !== "connected") return "reconnecting";
    switch (session.state) {
      case "connected": return "on";
      case "disconnected": return "disconnected";
      case "error": return "failed";
      case "connecting": case "reconnecting": return session.state;
    }
  }
  // an account check that could not be made (an older PC's server fails the request) says nothing of the PC: the row
  // words what it would with no account check at all, this page's own check and the directory's word
  if (facts.accountCheck && facts.accountCheck.state !== "unreachable") {
    if (facts.accountCheck.adding) return "connecting";
    switch (facts.accountCheck.state) {
      case "ready": return foundOff ? "off" : "on";
      case "offline": return "off";
      case undefined: return "checking";
    }
  }
  switch (reach.kind) {
    case "on": return facts.awaitingRegistration ? "connecting" : "on";
    case "off": return "off";
    case "unknown":
      if (reach.reason !== "unchecked") return "failed";
      if (!facts.unread && facts.pc?.listed) {
        if (facts.pc.last_seen_at != null) return "seen";
        // An added PC that has never checked in is waiting for its first finding, even before the sweep starts.
        if (facts.pc.joined && facts.pc.last_seen_at === null) return "checking";
      }
      return firstCheck ? "checking" : "unknown";
    default: return reach satisfies never;
  }
}

/**
 * One machine, one word: a route of this host's to a PC of the account (an SSH or address registration, a link row)
 * says what the account's row of that PC says (`machine`, which has every live session to it and every live reach from
 * another PC). The route's own word, where it differs, is a detail of the route (`route`), never a second state of the
 * machine; its session, failure and actions stay the route's own. A viewer's removal of the PC never words the host's
 * own route (#5715 r1 HIGH-2). A saved pairing the PC refused is that route's own fact: a detail of it while something
 * live says the PC is on, and the row's word otherwise, never hidden behind a word that knows less (Checking…, Seen).
 */
export function sameMachine<R extends PcRow>(own: R, machine: PcRow | undefined): R {
  if (machine === undefined || machine.word === "removed" || machine.word === own.word) return own;
  if (own.word === "pairing-refused" && machine.word !== "on") return own;
  // a route that knows nothing yet (Unknown, Checking…, Seen recently) has no fact of its own to add to the PC's word
  const known = own.word !== "on" && own.word !== "unknown" && own.word !== "checking" && own.word !== "seen";
  return { ...own, word: machine.word, dot: machine.dot, off: machine.off, ...(known ? { route: own.word } : {}) };
}

/**
 * A PC is On, as every place that shows it says: its row's word, the one its dot is drawn from (DOT). A folded tree has no
 * session and is On when a check found it on; a session's own panes and runtime are the session's (rowSessionUp).
 */
export function rowOnline(row: Pick<PcRow, "word">): boolean {
  return row.word === "on";
}

/**
 * What only an open session has (its panes' agents, the runtime it runs) is shown while that session is up and its row
 * says nothing against it: a kept open failure or a check that found the PC off hides a stale session's panes.
 */
export function rowSessionUp(machine: { readonly state: string }, row: Pick<PcRow, "failure" | "word">): boolean {
  return machine.state === "connected" && row.failure === undefined && row.word !== "off" && row.word !== "removed";
}

/** A healthy row can show the check's measured time; a session's synthetic zero only proves reachability. */
export function pcRowLatency(row: Pick<PcRow, "word" | "answer">): number | null {
  const ms = row.answer?.rttMs;
  return row.word === "on" && ms !== undefined && ms > 0 ? ms : null;
}

/** A display observation never grants admission. Only a complete MyPc and local key facts can ask the separate gate. */
export function pcRow(facts: GateFacts): PcRow & { readonly open: PcOpenability };
export function pcRow(facts: DisplayOnly): PcRow;
export function pcRow(facts: GateFacts | DisplayOnly): PcRow | (PcRow & { readonly open: PcOpenability }) {
  const status = pcReachability({ probe: facts.probe, accountOff: !facts.unread && facts.pc?.offline === true });
  const found = facts.probe?.kind === "checking" ? facts.probe.previous : facts.probe;
  const firstCheck = status.checking && status.reach.kind === "unknown" && status.reach.reason === "unchecked";
  // live evidence of the PC (a session up on another route, a live link another PC holds to it) outranks a kept failed
  // relay open: that failure is the relay route's, a detail of it, never the machine's word
  const live = facts.otherRouteUp === true || facts.reached === true;
  const outranked = live && facts.failure !== undefined && facts.openReason === undefined;
  // A saved pairing's explicit refusal or a check that found no PC supersedes a kept open failure; an account hint does not.
  const failure = outranked || refusalShown(facts) || facts.openReason !== undefined || (status.reach.kind === "off" && status.reach.reason === "pc") ? undefined : facts.failure;
  const gap = status.reach.kind === "unknown" && status.reach.reason === "unchecked";
  const accountCheck = facts.accountCheck ?? (gap && facts.accountAnswer !== undefined ? { state: facts.accountAnswer, adding: false } : undefined);
  // a removed PC's Add is the way back to it: offered when the PC is ready, as for any other
  const known = rowWord({ ...facts, accountCheck, removed: false, ...(outranked ? { failure: undefined } : {}) }, status.reach, firstCheck, failure);
  const word = facts.removed ? "removed" : known;
  // a newly joined PC says Checking… before its first finding on every list, but no check of it may be under way (the
  // sweep's budget, a relay that refused it, no shared locks, an account check that could not be made): then nothing
  // spins and the person can start one
  const idle = word === "checking" && !status.checking && (accountCheck === undefined || accountCheck.state === "unreachable");
  const row: PcRow = {
    failure,
    actions: {
      add: facts.canAdd === true && known === "on",
      recheck: facts.canRecheck === true && ((facts.failure !== undefined && facts.openReason === undefined) || !facts.session || facts.session.away !== null || ((word === "off" || facts.retrySession === true) && facts.session.state !== "connected")) && (word === "off" || word === "failed" || word === "unknown" || idle || (word === "update" && failure === "needs-update"))
        // a folded tree nothing is known of yet waits for the page's check, which comes by itself: no line, no button
        && !(facts.session?.resting === true && word === "unknown"),
    },
    ...status, off: status.reach.kind === "off", firstCheck, word, dot: idle ? undefined : DOT[word], check: found ?? facts.probe,
    removedBy: facts.removed ? facts.removedBy : undefined,
    answer: found?.kind === "answered" ? found : undefined,
    checkedAt: found?.kind === "offline" ? found.at : undefined,
    ...(outranked && word === "on" ? { route: "failed" as const, routeWay: "relay" as const } : {}),
  };
  return facts.here === undefined ? row : { ...row, open: pcOpenability(facts.pc, facts.here) };
}
