import { attemptReached, relayHintOf } from "../../../../../packages/mux/relay-resume.ts";
import type { AttemptReport, ClientResumeAttempt, RelayHint } from "../../../../../packages/mux/relay-resume.ts";
import type { Unreached } from "../transport.ts";

/** What one reconnect heard so far: a fresh attempt's, or a resume attempt's. */
export interface Heard {
  /** the PC itself: a resume's answer or refusal, a direct carrier's `assigned` (the PC sends it), its first frame on a fresh open */
  readonly pc: boolean;
  /** what the relay's `assigned` said of the PC (relayHintOf) */
  readonly relay: RelayHint | undefined;
}

/**
 * The one rule for the PC row's cause: the PC heard is none; a relay that has nobody for it is `pc`; any other word of a
 * relay is none; and only a reconnect that is over with nothing heard is `relay`. Null while nothing is heard: the cause
 * stays as it is.
 */
export function causeOf(heard: Heard, over: boolean): "pc" | "relay" | undefined | null {
  if (heard.pc) return undefined;
  if (heard.relay !== undefined) return heard.relay === "absent" ? "pc" : undefined;
  return over ? "relay" : null;
}

/** What a resume attempt heard, with what its report says once it is over (a direct lane that opened reached the PC). */
export function attemptHeard(attempt: ClientResumeAttempt, report?: AttemptReport): Heard {
  return { pc: attempt.pcAnswered || attempt.directAssigned || (report !== undefined && attemptReached(report)), relay: attempt.relayHint };
}

/** What reconnecting found so far while no carrier is up, as RelayTransport.unreached tells it. */
export class ReachCause {
  private found: Unreached | undefined;
  /** what the fresh attempt under way heard */
  private heard: Heard = { pc: false, relay: undefined };

  constructor(private readonly routeChanged: () => void) {}

  get unreached(): Unreached | undefined { return this.found; }

  /** A carrier is up: no cause, told with the route, and what a later attempt hears is its own. */
  up(): void { this.found = undefined; this.fresh(); }

  fresh(): void { this.heard = { pc: false, relay: undefined }; }

  /**
   * A relay of the fresh attempt answered, saying this of the PC (undefined: nothing, as an older relay's assignment or a
   * relay's refusal): kept for the attempt's end, told only by relayAnswered.
   */
  relayHeard(pcOnline: boolean | undefined): void {
    this.heard = { ...this.heard, relay: relayHintOf(this.heard.relay, pcOnline) };
  }

  /** The fresh attempt's relay assignment, told now (the race holds one back while a direct lane may still answer). */
  relayAnswered(pcOnline: boolean | undefined): void {
    this.relayHeard(pcOnline);
    this.tell(this.heard, false);
  }

  pcHeard(): void {
    this.heard = { ...this.heard, pc: true };
    this.tell(this.heard, false);
  }

  /** The fresh attempt failed: `pcAway`, a relay held it for a PC that never answered there, which the PC's word on another lane outweighs. */
  failed(pcAway: boolean): void { this.tell(pcAway ? { pc: this.heard.pc, relay: "absent" } : this.heard, true); }

  tell(heard: Heard, over: boolean): void {
    const cause = causeOf(heard, over);
    if (cause !== null) this.unreachedNow(cause);
  }

  unreachedNow(found: Unreached | undefined): void {
    if (this.found === found) return;
    this.found = found;
    this.routeChanged();
  }
}
