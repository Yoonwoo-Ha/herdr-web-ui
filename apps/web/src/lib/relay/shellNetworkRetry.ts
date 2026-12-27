import type { RelayShellState } from "../../../../../next/bridge/lib/relay/shellState.ts";

export interface NetworkRetryPorts {
  /** the page shows a failure that this device's own network makes (failedByNetwork) */
  readonly failed: () => boolean;
  /** the page is on screen: a hidden one tries once it is shown again */
  readonly shown: () => boolean;
  /** the page's own Try again */
  readonly retry: () => void;
}

/** The failures a device with no network lands on: the relay, or the account service, was not reached from here. */
export function failedByNetwork(state: RelayShellState | null): boolean {
  return state?.kind === "failed" && !state.pairing && (state.failure === "relay-unreachable" || state.failure === "account-silent");
}

/**
 * Presses Try again for the person when this device's network comes back: a PC's page that failed for want of it opens
 * the PC again by itself. One try for each return of the network, and none for one that an attempt already began on; a
 * failure drawn after the network came back, of an attempt begun without it, gets its try too.
 */
export class NetworkRetry {
  private back = false;

  constructor(private readonly ports: NetworkRetryPorts) {}

  /** the network came back */
  online(): void { this.back = true; this.step(); }

  /** the network went: a return not used yet is over */
  offline(): void { this.back = false; }

  /** an attempt begins: it has the network as it is now */
  began(): void { this.back = false; }

  /** a screen was drawn, or the page came back on screen */
  step(): void {
    if (!this.back || !this.ports.shown() || !this.ports.failed()) return;
    this.back = false;
    this.ports.retry();
  }
}
