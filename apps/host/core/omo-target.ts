import type { OmoForegroundSession } from "../agents/omo/omo.ts";
import { sameProcessBirth, type PendingIdentity } from "../panes/pending-input.ts";

/**
 * Off Windows, a message for OmO is bound to the session its live foreground holder record names (omo.ts
 * omoForegroundSession), never to the display tracker's cached terminal.list discovery. Windows has no OS start time
 * to verify holder records with, so there the displayed session is compared instead (target-guard.ts stillCurrent).
 */
export const omoRequiresLivePin = (agent: string | null | undefined): boolean =>
  agent === "omo" && process.platform !== "win32";

/** `omoSession` was read from a live holder record, so losing it fails closed. */
export const hasVerifiedOmoPin = (identity: PendingIdentity): boolean =>
  identity.omoSessionHeld === true && identity.omoSession != null;

/** A message for an OmO that needs a live pin and has none: it is held, never typed. */
export const omoUnpinned = (identity: PendingIdentity): boolean =>
  omoRequiresLivePin(identity.agent) && !hasVerifiedOmoPin(identity);

/** The live holder still owns the pinned session: same session, the bound process (`pid`) if any, and its start. */
export const ownsOmoPin = (live: OmoForegroundSession, pinned: PendingIdentity, pid: number | null | undefined): boolean =>
  live.state === "held" && live.sessionId === pinned.omoSession
  && (pid == null || live.pid === pid)
  && live.started !== null
  && (pinned.processBirth == null || sameProcessBirth(pinned.processBirth, live.started));

/** An OmO session was shown (when the submit frame arrived, target-guard.ts SubmittedTarget, or by the tracker now) and is not the one read now. */
export const omoSwitchedFrom = (displayed: string | null, identity: Pick<PendingIdentity, "omoSession">): boolean =>
  displayed !== null && identity.omoSession !== displayed;
