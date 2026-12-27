import type { ResumeNotice } from "../../../../next/bridge/lib/transport.ts";

/**
 * Reconnect delay for the browser's WebSocket. `step` is `min(5000, 250 * 2 ** retries)`. The first four
 * steps (0.25, 0.5, 1, 2 s) stay fixed: the pane hides a drop for RECONNECT_GRACE_MS (reconnectGrace.ts),
 * sized to them so that a server restart of up to 3.75 s is never shown, and stretching them would show it.
 * From the 4 s step on the delay is `step * (0.5 + random)`: centred on the step, it keeps the number of
 * attempts while spreading them, so tabs no longer retry in lockstep while the server stays down.
 */
export function backoffDelay(retries: number): number {
  const step = Math.min(5000, 250 * 2 ** retries);
  return retries < 4 ? step : step * (0.5 + Math.random());
}

/**
 * Where the connection stands. `connected` and the input checks still read the socket itself:
 * a frozen page's socket can turn CLOSED before any event updates this.
 * - idle: connect() was never called
 * - connecting: an attempt has not opened yet
 * - open: open, and no liveness probe in flight
 * - probing: open, a ping sent and its pong not back yet; terminal input is refused (it goes to the
 *   held draft) and submits, pending actions and secrets wait for the answer before they are sent
 * - waiting: no socket, a reconnect waits out its backoff
 * - stopped: output stopped (4008); only an attach reconnects (PaneTerminal attaches again on its
 *   own once when the stop came while the page was hidden, see stoppedWhileHidden)
 * - closed: close() was called
 */
export type ConnectionState = "idle" | "connecting" | "open" | "probing" | "waiting" | "stopped" | "closed";

/** What HerdrSocket tells a pane of the relay carrier under it: back up after a resume, or a resume's notice (DESIGN 2.5, Q23). */
export type CarrierNotice = ResumeNotice | { readonly state: "up" };
