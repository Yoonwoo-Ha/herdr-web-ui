import { capturePiDeliveryAnchorRetrying, type PiDeliveryAnchor } from "../agents/pi/pi-delivery.ts";
import { piTranscriptPath, piUnwrittenHeaderId, type PiTranscriptOptions } from "../agents/pi/pi.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { AgentInfo, AgentSessionInfo } from "../../../packages/protocol/runtime-api.ts";
import { withCheck } from "../herdr/channel.ts";
import { HerdrError } from "../herdr/client.ts";
import { reportAnsweredAt, reportClock } from "../herdr/report-clock.ts";
import { samePendingIdentity, type PendingIdentity, type ReportRead } from "../panes/pending-input.ts";

type Pin = NonNullable<PendingIdentity["piSession"]>;
/** The pin one confirmed lookup makes, and the terminal of the herdr record it went by. */
type Seen = Pin & { readonly terminalId: string; readonly process?: { readonly pid: number; readonly started: number } };
/**
 * One confirmed lookup: what piTranscriptPath found, the pin it makes when it confirmed one, and every read of herdr's record it made;
 * `noExtension` when it confirmed none because the pane's one Pi has no pi extension (onNoExtension).
 */
type Look = { readonly found: Awaited<ReturnType<typeof piTranscriptPath>>; readonly seen: Seen | undefined; readonly reads: readonly ReportRead[]; readonly noExtension?: boolean };

const piChanged = (check: string) => withCheck(new HerdrError("pending_target_changed", "Pi changed conversations. Review the message before sending it again."), check);

/** herdr's own report of the pinned file: its Pi path report of the file the extension named, as Pi wrote it. */
const namesPin = (report: AgentSessionInfo, pin: Pin): boolean =>
  report.agent === "pi" && report.source === "herdr:pi" && report.kind === "path" && report.value === pin.named;

/**
 * herdr's report as evidence for a Pi pin: the one rule every read of herdr's record goes through. A read names the pinned
 * file, names nothing, or names something else. The pin keeps when the earliest read that named the file was answered
 * (`seenAt`) and when the latest read that named nothing was asked (`missedAt`). A read holds the target when it names
 * something else, when it names nothing and was asked after a read that named the file was answered, or when it names the
 * file and a read that named nothing was asked after this one was answered (a read merged late, as a send's own lookup is).
 * Reads this process cannot order, one asked before the other was answered, are never judged against each other, so a
 * report that appears is no loss. Every sighting and miss is kept, also from a read that holds, so a later send of the
 * message still requires what this one saw. Each read is judged once, when it first reaches the pin: merged again (by the
 * same attempt) it gives the same answer and changes nothing, and it is never judged against what later reads stored.
 * Returns whether any read holds.
 */
export function reportHolds(pin: Pin, reads: Iterable<ReportRead>): boolean {
  const verdicts = judged.get(pin) ?? new WeakMap<ReportRead, boolean>();
  judged.set(pin, verdicts);
  let holds = false;
  for (const read of reads) {
    let verdict = verdicts.get(read);
    if (verdict === undefined) {
      verdicts.set(read, verdict = judge(pin, read));
      // a loss found by any send's read holds every send of the message under way (lost)
      if (verdict) pin.lostAt = reportClock();
    }
    holds ||= verdict;
  }
  return holds;
}
/** A loss was found, by a read of any send of the message, after the send using `identity` arrived (or it has no arrival). */
export const piPinLost = (identity: PendingIdentity): boolean => {
  const at = identity.piSession?.lostAt;
  return at !== undefined && at > (identity.piSince ?? -Infinity);
};
/** A read written into a pinned Pi message's pin the moment it is answered. */
function keepRead(identity: PendingIdentity, read: ReportRead): void {
  if (identity.agent === "pi" && identity.piSession) reportHolds(identity.piSession, [read]);
}
const judged = new WeakMap<Pin, WeakMap<ReportRead, boolean>>();
function judge(pin: Pin, { startedAt, endedAt, report }: ReportRead): boolean {
  if (report === null) {
    pin.missedAt = Math.max(pin.missedAt ?? startedAt, startedAt);
    return pin.seenAt !== undefined && startedAt > pin.seenAt;
  }
  if (!namesPin(report, pin)) return true;
  pin.seenAt = Math.min(pin.seenAt ?? endedAt, endedAt);
  return pin.missedAt !== undefined && pin.missedAt > endedAt;
}

/**
 * A pane snapshot as a read of herdr's report, asked at `asked`. A report counts from when herdr's answer carrying it
 * arrived (report-clock.ts), before the status projection that delivers it; unmarked, from the ask, the earliest it can
 * have been answered.
 */
export function snapshotRead(report: AgentSessionInfo | null, asked: number): ReportRead {
  const answered = report === null ? undefined : reportAnsweredAt(report);
  return { startedAt: asked, endedAt: report === null ? reportClock() : answered !== undefined && answered > asked ? answered : asked, report };
}

/**
 * One confirmed lookup ending on the extension's branch proof (piTranscriptPath). `askedAt`: when its first record was asked
 * for. `answered` is told each read as herdr answers it, before the lookup goes on.
 */
async function look(paneId: string, options: PiTranscriptOptions = {}, askedAt = reportClock(), answered?: (read: ReportRead) => void): Promise<Look> {
  const reads: ReportRead[] = [];
  let terminalId: string | undefined, roundAt = askedAt, noExtension = false;
  const found = await piTranscriptPath(paneId, undefined, { confirmExtensionSession: true, requireBranch: true, allowFresh: true, ...options,
    onRound: () => { roundAt = reportClock(); },
    onNoExtension: () => { noExtension = true; },
    onAgent: (agent) => {
      terminalId ??= agent.terminal_id;
      const read = { startedAt: reads.length === 0 ? askedAt : roundAt, endedAt: reportClock(), report: agent.agent_session ?? null };
      reads.push(read);
      answered?.(read);
    } }).catch(() => null);
  if (found && "unwritten" in found && found.fresh && terminalId !== undefined) {
    const { pid, started, named, generation } = found.fresh;
    const unwritten = { pid, started, ...(generation !== undefined ? { generation } : {}) };
    const fresh: Seen = { path: found.unwritten.path, named, fileIdentity: null, unwritten, process: { pid, started }, terminalId };
    return { found, seen: reportHolds(fresh, reads) ? undefined : fresh, reads };
  }
  if (!found || !("path" in found) || found.named === undefined || terminalId === undefined) return { found, seen: undefined, reads, noExtension };
  const seen: Seen = { path: found.path, named: found.named, fileIdentity: found.identity, selection: found.selection?.generation,
    ...(found.agentDir !== null ? { agentDir: found.agentDir } : {}), terminalId,
    ...(found.process ? { process: found.process } : {}) };
  // its own reads give the pin it makes its first evidence (piTranscriptPath already refuses reads that would hold here)
  return { found, seen: reportHolds(seen, reads) ? undefined : seen, reads };
}

/**
 * A confirmed lookup outside a send's arrival: a write check's, whose reads each go into the pin of the message it checks as
 * herdr answers them, or (no message) a roster's, which only wants the target it confirms (session-targets.ts).
 */
export async function piTarget(paneId: string, pinned?: PendingIdentity): Promise<Look> {
  // a pin made on a fresh start needs the process start of a written answer too, to upgrade
  return look(paneId, pinned?.piSession?.unwritten ? { withStart: true } : {}, undefined, pinned && ((read) => keepRead(pinned, read)));
}

/**
 * The send target of the branch a running Pi's own extension confirmed in its session file, or null: a file not
 * written yet, or one whose branch the extension did not name, is no target. The file goes in as a hash, so its
 * private path stays off the wire, and the branch beside it, as one file holds every branch.
 */
export function piBinding(pane: HerdrPane, target: Pin | undefined, lifetime: string | undefined): string | null {
  if (!target?.selection || !target.fileIdentity || pane.agent !== "pi") return null;
  const value = new Bun.CryptoHasher("sha256").update(JSON.stringify([target.path, target.fileIdentity])).digest("hex");
  return sessionBinding({ ...pane, agent_session: { agent: "pi", source: "ovis:pi", kind: "id", value, selection: target.selection } }, lifetime);
}

/**
 * The extension's live session and branch are the primary proof; herdr-core never reports a Pi session, so there they are
 * the only one. herdr's own report of the pinned file is evidence too, judged read by read (reportHolds), also the reads of
 * a lookup that then confirms nothing: what it saw is kept on the pin before it holds.
 */
export function checkPiTarget(pinned: PendingIdentity, { seen, reads }: Pick<Look, "seen" | "reads">): void {
  const pin = pinned.piSession;
  if (!pin || reportHolds(pin, reads) || piPinLost(pinned) || !seen || seen.path !== pin.path || seen.terminalId !== pinned.terminalId) {
    throw piChanged("pi-pin-lost");
  }
  if (pin.unwritten) {
    // the same process (pid and start) and the same path: still unwritten, or written since by that process
    const now = seen.process;
    if (!now || now.pid !== pin.unwritten.pid || now.started !== pin.unwritten.started) throw piChanged("pi-pin-lost");
    if (seen.unwritten) {
      if (pin.unwritten.generation !== undefined && seen.unwritten.generation !== pin.unwritten.generation) throw piChanged("pi-pin-lost");
      return;
    }
    // The file now exists and the extension names a branch: the pin upgrades once, in place (every copy of the message
    // shares it), to what a lookup of a written session pins.
    if (seen.fileIdentity === null || seen.selection === undefined || seen.named !== pin.named) throw piChanged("pi-pin-lost");
    if (pin.unwritten.generation !== undefined && seen.selection !== pin.unwritten.generation) throw piChanged("pi-pin-lost");
    delete pin.unwritten;
    pin.fileIdentity = seen.fileIdentity;
    pin.selection = seen.selection;
    return;
  }
  if (seen.unwritten || seen.selection !== pin.selection || (pin.fileIdentity !== null && seen.fileIdentity !== pin.fileIdentity)) {
    throw piChanged("pi-pin-lost");
  }
}

/**
 * Pin what a send's own lookup saw, with the pane snapshot it was admitted on (`reportRead`), or check both against the pin
 * already held. False when the lookup confirmed no target; a pin already held keeps what that lookup saw all the same. The
 * admission snapshot is merged once: a later send of the message judges its own reads, never that old one again.
 */
export function pinPiTarget(identity: PendingIdentity, { seen, reads }: Look): boolean {
  if (!identity.piSession && seen) {
    const { terminalId: _terminalId, process: _process, ...pin } = seen;
    identity.piSession = pin;
  }
  if (!identity.piSession) return false;
  const all = identity.reportRead === undefined ? reads : [identity.reportRead, ...reads];
  delete identity.reportRead;
  if (seen) checkPiTarget(identity, { seen, reads: all });
  else if (reportHolds(identity.piSession, all) || piPinLost(identity)) throw piChanged("pi-report-lost");
  return seen !== undefined;
}

/**
 * A pane snapshot read on the way is a read of herdr's report too: a Pi pin judges it (true: it holds the target, as does a
 * loss another send of the message found meanwhile), and an unpinned Pi message keeps the latest for the pin a Send now makes.
 */
export function piSnapshotHolds(identity: PendingIdentity, snapshot: PendingIdentity): boolean {
  if (identity.agent !== "pi") return false;
  if (identity.piSession) return (snapshot.reportRead !== undefined && reportHolds(identity.piSession, [snapshot.reportRead])) || piPinLost(identity);
  if (snapshot.reportRead !== undefined) identity.reportRead = snapshot.reportRead;
  return false;
}

/**
 * A saved copy sent again goes only where its held message was pinned: the check a steer of the held row makes
 * (pendingContext), the same agent, terminal, session and process with herdr's report kept, then the held Pi pin, which
 * the resend's own capture can only strengthen (pinPiTarget).
 */
export function adoptHeldPiPin(current: PendingIdentity, held: PendingIdentity): void {
  if (!samePendingIdentity(held, current) || (held.session != null && current.session == null)) throw piChanged("pi-held-pin-changed");
  if (!held.piSession) return;
  current.piSession = held.piSession;
  if (held.piSince !== undefined) current.piSince = held.piSince;
}

/**
 * A receipt lookup after the paste that cannot confirm the pinned target (no answer, another file, branch, agent,
 * terminal or report) marks the target changed, so the Enter is withheld even if all is back by the next check.
 */
async function receiptLookup(paneId: string, identity: PendingIdentity) {
  const looked = await piTarget(paneId, identity);
  try { checkPiTarget(identity, looked); } catch {
    identity.piConflict = true;
    return null;
  }
  return looked.found;
}

/** The transcript position a pinned Pi message's receipt starts from, read after its paste; null leaves it unconfirmed. */
export async function piReceiptAnchor(paneId: string, identity: PendingIdentity): Promise<PiDeliveryAnchor | null> {
  const found = await receiptLookup(paneId, identity);
  if (found === null) return null;
  if (!("unwritten" in found)) return capturePiSelectedAnchor(paneId, found, identity);
  // Pi 1.3 names a prospective file `<UTC timestamp>_<session UUID>.jsonl`; its header
  // carries only that UUID. Anything outside the exact contract is confirmation-unavailable.
  const expected = piUnwrittenHeaderId(found.unwritten.path);
  if (expected === null) return null;
  const anchor = await capturePiDeliveryAnchorRetrying(found.unwritten.path, true, expected);
  if (anchor === null) return null;
  const generation = found.fresh?.generation ?? identity.piSession?.unwritten?.generation;
  return generation === undefined ? anchor : { ...anchor, generation };
}

/**
 * An append can land during capture backoff or after the offset was taken, so pair the offset
 * only with a leaf that was selected on both sides of it. Another branch (a new generation) is null.
 */
async function capturePiSelectedAnchor(paneId: string, found: Extract<NonNullable<Awaited<ReturnType<typeof piTranscriptPath>>>, { path: string }>, pinned: PendingIdentity): Promise<PiDeliveryAnchor | null> {
  let selection = found.selection;
  for (let attempt = 0; attempt < 3; attempt++) {
    const anchor = await capturePiDeliveryAnchorRetrying(found.path);
    if (!anchor || !selection) return anchor;
    const current = await receiptLookup(paneId, pinned);
    if (!current || !("path" in current) || !current.selection) return null;
    if (current.selection.leaf === selection.leaf) return { ...anchor, ...selection };
    selection = current.selection;
  }
  return null;
}

/** Keep the foreground evidence available while the slower branch check is still running. */
export function submittedPi(paneId: string, atArrival?: Promise<AgentInfo | null>) {
  let foreground = false, settled = false, openCode = false;
  let writer: PendingIdentity | undefined;
  const observed = () => {
    foreground = true;
    if (writer) writer.piConflict = true;
  };
  // the arrival record was asked for in the caller's turn, just before this: the send's arrival
  const askedAt = reportClock();
  // each read, as herdr answers it, goes into the pin of every message this send is registered with (into)
  const answered: ReportRead[] = [], messages = new Set<PendingIdentity>();
  const keep = (read: ReportRead) => {
    answered.push(read);
    for (const identity of messages) keepRead(identity, read);
  };
  const looked = atArrival ? atArrival.then(agent => {
    openCode = agent?.agent === "opencode";
    if (openCode && writer && writer.agent !== "opencode") writer.piConflict = true;
    return look(paneId, { onForegroundPi: observed, agent }, askedAt, keep);
  }) : look(paneId, { onForegroundPi: observed }, askedAt, keep);
  void looked.then(({ seen }) => {
    if (seen) observed();
    settled = true;
  });
  return {
    looked,
    target: looked.then(({ seen }) => seen),
    /** When this send arrived: a loss any send of its message finds after that holds it (PendingIdentity.piSince). */
    since: askedAt,
    /**
     * Registers the message this send is for, from the send's arrival: its pin takes each of this lookup's reads as herdr
     * answers it (those answered already at once), also while the send waits for the pane or after it was refused.
     */
    into(identity: PendingIdentity | undefined) {
      if (!identity || messages.has(identity)) return;
      messages.add(identity);
      for (const read of answered) keepRead(identity, read);
    },
    watchNonPi(identity: PendingIdentity) {
      if (openCode && identity.agent !== "opencode") throw withCheck(new HerdrError("pending_target_changed", "OpenCode was in front when the message was submitted."), "opencode-in-front");
      if (foreground) throw withCheck(new HerdrError("pending_target_changed", "Pi was in front when the message was submitted."), "pi-in-front-submitted");
      if (!settled) {
        writer = identity;
        // Finishing discovery later cannot excuse a lost foreground match between paste and Enter.
        writer.requireProgram = true;
      }
    },
  };
}
