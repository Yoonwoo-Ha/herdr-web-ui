/** Device-plane decisions only. No key, clock, timer, session or roster belongs to the hub. */
import { AccountOpenUnsupportedError } from "../../../../../packages/mux/relay-channel.ts";
import { keyRefused } from "../../../../../packages/mux/relay-mux.ts";
export { keyRefused } from "../../../../../packages/mux/relay-mux.ts";

export const PC_RECHECK_MS = 60_000;

/**
 * change 8: whether a finished pairing here takes over an open the account key made first, once: the PC turned the account
 * key down (an old PC without the account's way, or a refusal at sign-in), so it opens the way it opened before. A PC
 * that could not be reached, or a session that failed, is not that: the account key's own retry goes on.
 */
export function pairingTakesOver(error: unknown): boolean {
  return error instanceof AccountOpenUnsupportedError || keyRefused(error);
}
