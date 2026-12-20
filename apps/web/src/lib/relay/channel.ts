import { openRelayChannel as openSharedChannel } from "../../../../../packages/mux/relay-channel.ts";
import type { RelayChannel, RelayChannelOptions as SharedChannelOptions } from "../../../../../packages/mux/relay-channel.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { thisDeviceKind } from "../phone.ts";
import { indexedDeviceStore } from "./device.ts";
import type { RelayDeviceStore } from "./device.ts";

export { ADMISSION_MS, ASSIGNMENT_MS, PC_ANSWER_MS, RelayAdmissionTimeoutError, RelayNewSessionsRefusedError, RelayPcOfflineError, RelayRefusedError, RelayUnreachableError, SecurityOfferChangedError, UnsafeRelayDestinationError } from "../../../../../packages/mux/relay-channel.ts";
export type { RelayChannel, RelayServerInfo, RelaySocket } from "../../../../../packages/mux/relay-channel.ts";

/** In the hosted app a PC's key is kept in this browser's IndexedDB unless another store is given. */
export type RelayChannelOptions = Omit<SharedChannelOptions, "store"> & { readonly store?: RelayDeviceStore };

/** Resolves only after protected Noise, WELCOME and device admission all succeeded. Never retries. */
export function openRelayChannel(offer: RelayOffer, options: RelayChannelOptions = {}): Promise<RelayChannel> {
  const kind = options.kind ?? thisDeviceKind();
  return openSharedChannel(offer, { ...options, ...(kind === undefined ? {} : { kind }), store: options.store ?? indexedDeviceStore });
}
