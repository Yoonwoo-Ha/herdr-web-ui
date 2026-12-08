import type { MuxEngine } from "../../shared/relay-mux-engine.ts";
import { SIGN_IN_WAIT_MS } from "../account/mailbox.ts";
import type { RelaySessionOptions } from "./session.ts";

/** A refused proof or unknown ID can trigger a bounded refresh, but the refresh does not prove a key. */
export async function pullForRefusedSignIn(
  options: Pick<RelaySessionOptions, "services" | "serverId">,
  proof: { readonly deviceId: string; readonly nonce: Uint8Array; readonly signature: string },
  mux: Pick<MuxEngine, "active" | "extendSetup">,
): Promise<boolean> {
  const { devices, accountMailbox } = options.services;
  if (devices.account() === null) return true;
  const { deviceId, nonce, signature } = proof;
  if (await devices.matchRelay(deviceId, nonce, signature, options.serverId) !== null) return mux.active;
  const joined = devices.opensAll() ? await devices.matchAccountRelay(deviceId, nonce, signature, options.serverId) : null;
  if ((devices.opensAll() && !mux.active) || (joined !== null && "match" in joined)) return mux.active;
  mux.extendSetup(SIGN_IN_WAIT_MS + 10_000);
  await accountMailbox.pullForRefusedSignIn(deviceId, SIGN_IN_WAIT_MS);
  return mux.active;
}
