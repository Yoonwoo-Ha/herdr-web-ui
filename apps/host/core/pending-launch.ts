import { HerdrError, type ProcessInfo } from "../herdr/client.ts";
import { samePendingIdentity, type PendingIdentity } from "../panes/pending-input.ts";
import { TARGET_CHANGED } from "./pending-dispatch.ts";
import type { PendingItem } from "./pending.ts";
import { piSnapshotHolds } from "./pi-target.ts";

export const LAUNCH_GONE = { code: "first_message_launch_ended", message: "The agent started for this message has ended; review the message before sending it" };

type Entry = { name?: string | null; argv0?: string | null; argv?: readonly string[] | null };
type Read = { identity: PendingIdentity; shellPid: number | null; processes: ProcessInfo | undefined; held: { pid: number; started: number | null } | null };

/**
 * A created pane's first message and the agent launched for it (pending.ts queueFirstMessage): what each launch snapshot
 * teaches the message, and when one holds it. Every snapshot is a read of herdr's report too, kept on the message's Pi pin
 * before anything else is decided from it (currentIdentity's `pinned`, pi-target.ts).
 */
export function createLaunchBinding({ launchBound, launchedNames, launchBoundIn, holdFor, processName, currentIdentity, runsOtherProgram, omoRequiresLivePin, hasVerifiedOmoPin }: {
  launchBound: WeakSet<PendingItem>;
  launchedNames: WeakMap<PendingItem, string>;
  launchBoundIn: (paneId: string) => PendingItem[];
  holdFor: (item: PendingItem, fault: { code: string; message: string }) => void;
  processName: (processes: ProcessInfo | undefined, pid: number | null | undefined) => string | undefined;
  currentIdentity: (paneId: string, bound: number | null, kind: string | null, pinned?: PendingIdentity) => Promise<Read>;
  runsOtherProgram: (entry: Entry, agent: string | null) => boolean;
  omoRequiresLivePin: (agent: string | null | undefined) => boolean;
  hasVerifiedOmoPin: (identity: PendingIdentity) => boolean;
}) {
  const read = (item: PendingItem, paneId = item.paneId): Promise<Read> =>
    currentIdentity(paneId, item.identity.processPid ?? null, item.identity.agent === "pi" ? "pi" : null, item.identity);
  /**
   * The first agent seen there is the launched one, and a part once learned is
   * never replaced, so a later session or process of the same kind is another; pendingContext holds the
   * message for it with pending_target_changed. True when the snapshot held the message.
   */
  function learn(item: PendingItem, identity: PendingIdentity, shellPid: number | null, processes: ProcessInfo | undefined, held: { pid: number } | null = null): boolean {
    // judged before anything is learned from it: a session it names is never kept when it holds the message
    if (launchReportLost(item, identity)) return true;
    if (identity.terminalId !== item.identity.terminalId || identity.agent !== item.identity.agent || !samePendingIdentity(item.identity, identity)) return false;
    item.identity.session ??= identity.session;
    if (item.identity.codexSelection === undefined) item.identity.codexSelection = identity.codexSelection;
    item.identity.agySelection ??= identity.agySelection;
    if (identity.processPid !== shellPid) {
      const foreground = (processes?.foreground_processes ?? []).filter((entry) => entry.pid !== shellPid);
      const entry = foreground.find((candidate) => candidate.pid === identity.processPid);
      if (identity.processPid == null || held?.pid === identity.processPid
        || (entry !== undefined && (foreground.length === 1 || !runsOtherProgram(entry, item.identity.agent)))) {
        item.identity.processPid ??= identity.processPid;
        item.identity.processBirth ??= identity.processBirth;
      }
      const name = identity.processPid === item.identity.processPid ? processName(processes, identity.processPid) : undefined;
      if (name) launchedNames.set(item, name);
    }
    if (!omoRequiresLivePin(item.identity.agent)) {
      item.identity.omoSession ??= identity.omoSession;
    } else if (launchBound.has(item) && item.identity.omoSession == null && hasVerifiedOmoPin(identity)) {
      item.identity.omoSession = identity.omoSession;
      item.identity.omoSessionHeld = true;
    }
    item.identity.claudeSession ??= identity.claudeSession;
    return false;
  }
  // Losing ownership at either automatic lookup ends this attempt even if the
  // same selection returns before the next drain. Only an explicit retry may send it.
  function holdChangedLaunch(item: PendingItem, error: unknown): null {
    if (!(error instanceof HerdrError) || error.code !== TARGET_CHANGED.code) throw error;
    holdFor(item, TARGET_CHANGED);
    return null;
  }
  async function learnLaunched(paneId: string): Promise<void> {
    const items = launchBoundIn(paneId);
    if (items.length === 0) return;
    for (const item of items) {
      const current = await read(item, paneId).catch(error => holdChangedLaunch(item, error));
      if (!current) continue;
      const { identity, shellPid, processes, held } = current;
      if (launchGone(item, identity, shellPid, processes)) holdFor(item, LAUNCH_GONE);
      else if (launchReportLost(item, identity)) continue;
      else if (targetChanged(item, identity)) holdFor(item, TARGET_CHANGED);
      // nothing is learned from a read that could not tell the process's start
      else if (!birthUnread(item, identity)) learn(item, identity, shellPid, processes, held);
    }
  }
  async function bindLaunched(item: PendingItem): Promise<"bound" | "wait" | "ended"> {
    if (!launchBound.has(item)) return "bound";
    const { identity, shellPid, processes, held } = await read(item);
    if (launchGone(item, identity, shellPid, processes)) return "ended";
    // A mismatch here must end the attempt, not just prevent learn() from overwriting the original.
    if (item.identity.agySelection !== undefined && item.identity.agySelection !== identity.agySelection) {
      throw new HerdrError(TARGET_CHANGED.code, TARGET_CHANGED.message);
    }
    if (learn(item, identity, shellPid, processes, held)) throw new HerdrError(TARGET_CHANGED.code, TARGET_CHANGED.message);
    if (identity.terminalId === item.identity.terminalId && identity.agent === null) return "wait";
    // another Pi target is no binding: the send would otherwise go on with what an earlier read learned (a cold Claude
    // first message still differs here until Send now adopts its selection)
    if (item.identity.agent === "pi" && targetChanged(item, identity)) throw new HerdrError(TARGET_CHANGED.code, TARGET_CHANGED.message);
    return "bound";
  }
  function launchReportLost(item: PendingItem, identity: PendingIdentity): boolean {
    if (!piSnapshotHolds(item.identity, identity)) return false;
    holdFor(item, TARGET_CHANGED);
    return true;
  }
  const birthUnread = (item: PendingItem, identity: PendingIdentity): boolean =>
    identity.processBirth == null && item.identity.processBirth != null && identity.processPid === item.identity.processPid;
  /**
   * Another terminal, agent, session or process than the one learned. A process start that could not be read this time
   * leaves only that start open: the same process may still be there, but another terminal or agent is another target.
   */
  function targetChanged(item: PendingItem, identity: PendingIdentity): boolean {
    const seen = birthUnread(item, identity) ? { ...identity, processBirth: item.identity.processBirth } : identity;
    return seen.terminalId !== item.identity.terminalId || (seen.agent !== null && !samePendingIdentity(item.identity, seen));
  }
  /**
   * Whether the agent launched for a first message came up and left: the process learned for it is no longer
   * the one in front, and herdr names no agent in its terminal, or still names the launched kind while the
   * pane's shell itself is back in front (herdr's name can outlast the process). An exec keeps the shell's
   * pid, so the process there counts as the shell only under a name other than the launched agent's.
   */
  function launchGone(item: PendingItem, identity: PendingIdentity, shellPid: number | null, processes: ProcessInfo | undefined): boolean {
    const launched = item.identity.processPid;
    if (launched == null || identity.terminalId !== item.identity.terminalId) return false;
    const front = processName(processes, identity.processPid);
    const launchedName = launchedNames.get(item);
    const shellBack = shellPid !== null && identity.processPid === shellPid && identity.agent === item.identity.agent
      && front !== undefined && launchedName !== undefined && front !== launchedName;
    if (identity.agent !== null && !shellBack) return false;
    return identity.processPid !== launched
      || (item.identity.processBirth != null && identity.processBirth != null
        && Math.abs(identity.processBirth - item.identity.processBirth) > (process.platform === "darwin" ? 1000 : 0));
  }
  return { learn, holdChangedLaunch, learnLaunched, bindLaunched };
}
