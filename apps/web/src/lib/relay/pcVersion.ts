import { AccountOpenUnsupportedError, serverOf, withServer } from "../../../../../packages/mux/relay-channel.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { RelayDeviceStore } from "./device.ts";
import type { openRelayTransport } from "./transport.ts";

/** The PC answered this device a moment ago: one that does not name its version in this long is taken as not having said. */
const PC_VERSION_WAIT_MS = 5_000;

/** This device as one the PC does not know: such an open ends at the PC's WELCOME, before any credential (openRelayChannel). */
const UNKNOWN_DEVICE: RelayDeviceStore = {
  get: () => Promise.resolve(undefined), list: () => Promise.resolve([]), remove: () => Promise.resolve(),
  update: () => Promise.reject(new Error("A question about a PC's version saves no pairing")),
};

/**
 * A PC that turned the account's sign-in down (`error`) is in no account, or runs an Ovis from before that sign-in: its
 * version tells them apart (skew.ts takesAccountOpen). One that refused before it named its version (a PC from 0.5.18 on,
 * and an older one while its QR code is open) is asked for it alone, on a connection that requires nothing and signs in
 * as no one. Any other error, or a version already known, asks nothing; no answer leaves the version unknown. The question
 * ends with the attempt it is asked for (`signal`).
 */
export async function askRefusingPcVersion(error: unknown, offer: RelayOffer, open: typeof openRelayTransport, signal: AbortSignal): Promise<void> {
  if (!(error instanceof AccountOpenUnsupportedError) || serverOf(error) !== undefined || signal.aborted) return;
  const { code: _code, ...codeless } = offer;
  const late = AbortSignal.timeout(PC_VERSION_WAIT_MS);
  try {
    (await open(codeless, { store: UNKNOWN_DEVICE, signal: AbortSignal.any([signal, late]) })).close();
  } catch (answered) {
    const server = serverOf(answered);
    if (server !== undefined) withServer(error, server);
  }
}
