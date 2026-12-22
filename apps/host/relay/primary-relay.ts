/**
 * Which of a PC's two relay links is its primary one while it uses a regional relay (docs/relay.md "Regional relays"): the
 * relay it names to phones and in its state. Both links stay open and keep trying whichever is primary, so a change of the
 * primary ends no session: those the PC holds, or still carries, on the one it leaves go on or come back on either.
 *
 * This file loads nothing at runtime, so that formal/relay-primary.tla.ts can run it.
 */
import type { MuxClock } from "../../../packages/mux/relay-mux-engine.ts";

/** Consecutive failures to reach the regional relay, the global one online all along, before the global one is primary. */
export const REGIONAL_FAILOVER_ATTEMPTS = 3;
/** How long the regional relay is online without a break before it is primary again. */
export const REGIONAL_RETURN_MS = 60_000;

export type LinkPhase = "connecting" | "online" | "error";

export class PrimaryRelay {
  private current: "regional" | "global" = "regional";
  private regionalOnline = false;
  private globalOnline: boolean;
  private failures = 0;
  private cancelReturn: (() => void) | undefined;

  /** `changed` is called once the other link is primary; `globalOnline`: the global link is up already. */
  constructor(private readonly clock: Pick<MuxClock, "setTimeout">, private readonly changed: () => void, globalOnline = false) {
    this.globalOnline = globalOnline;
  }

  get relay(): "regional" | "global" { return this.current; }

  /** `unreachable`: an error that says the relay was not reached or the connection to it was lost, not one it refused. */
  regionalIs(phase: LinkPhase, unreachable = false): void {
    this.regionalOnline = phase === "online";
    if (this.regionalOnline) {
      this.failures = 0;
      if (this.current === "global") this.goBack();
      return;
    }
    this.stop();
    if (phase !== "error" || !unreachable || this.current === "global") return;
    // with the global link down too nothing says the regional relay is at fault, and there is no better one to change to
    this.failures = this.globalOnline ? this.failures + 1 : 0;
    if (this.failures >= REGIONAL_FAILOVER_ATTEMPTS) this.set("global");
  }

  globalIs(phase: LinkPhase): void {
    this.globalOnline = phase === "online";
    if (this.globalOnline) return;
    this.failures = 0;
    if (this.current === "global" && this.regionalOnline) this.goBack();
  }

  /** After REGIONAL_RETURN_MS, or at once while the global relay is away. */
  private goBack(): void {
    if (!this.globalOnline) { this.set("regional"); return; }
    this.cancelReturn ??= this.clock.setTimeout(() => {
      this.cancelReturn = undefined;
      this.set("regional");
    }, REGIONAL_RETURN_MS);
  }

  private set(relay: "regional" | "global"): void {
    this.stop();
    this.failures = 0;
    this.current = relay;
    this.changed();
  }

  /** No change is due any more: the regional link is down again, or the service stops. */
  stop(): void {
    this.cancelReturn?.();
    this.cancelReturn = undefined;
  }
}
