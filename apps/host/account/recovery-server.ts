import { AccountDevicesApiError, parseRecoveryAction } from "../../../packages/protocol/account-devices-api.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { forgetPageMedia } from "../services/files/file-page.ts";
import type { RelayService } from "../relay/service.ts";
import type { AccountMailbox } from "./mailbox.ts";
import { openRecoverySocket } from "./recovery.ts";

/** Keep the existing local socket address for logout. */
export function openPcAccountSocket(options: { readonly stateDir: string; readonly devices: DeviceStore;
  readonly relay: RelayService; readonly accountMailbox: AccountMailbox }) {
  const { stateDir, devices, relay, accountMailbox } = options;
  const currentAccountBinding = () => devices.opensAll() ? devices.standingAccountBinding() : { account: devices.account(), bind_id: null };
  const stillRevoked = (bindingId: string | null): boolean => {
    if (currentAccountBinding()?.account != null) return false;
    if (bindingId === null) return true;
    const clear = devices.accountClears().at(-1);
    return clear?.bind_id === bindingId && clear.reason === "revoke_all" && clear.by === "pc";
  };
  let pendingProof: { account: string; server_id: string; bindingId: string | null } | undefined;
  const opened = openRecoverySocket({ stateDir, async handle(request) {
    let action;
    try { action = parseRecoveryAction(request); } catch (error) {
      if (error instanceof AccountDevicesApiError) return { error: error.message };
      throw error;
    }
    switch (action.act) {
      case "account_status": {
        const serverId = relay.currentIdentity()?.server_id;
        const account = currentAccountBinding()?.account ?? null;
        return { account, members: devices.accountRows().members, ...(serverId ? { server_id: serverId } : {}) };
      }
      case "revoke_all": {
        const binding = currentAccountBinding();
        if (binding?.account !== action.account || relay.currentIdentity()?.server_id !== action.server_id) {
          return { error: "The PC or account changed. Run ovis logout again to confirm." };
        }
        pendingProof = undefined;
        const bindingId = binding.bind_id;
        const { removed, cleared } = devices.revokeAllForLogout(bindingId);
        for (const id of removed) forgetPageMedia({ device: id });
        if ((bindingId !== null && !cleared) || !stillRevoked(bindingId)) {
          return { error: "The account changed while devices were being revoked. Check this PC's current account." };
        }
        pendingProof = { account: action.account, server_id: action.server_id, bindingId };
        return { revoked: removed.length, ...(devices.failsClosed ? { closed: devices.accountError } : {}) };
      }
      case "pc_proof": {
        if (pendingProof?.account !== action.account || pendingProof.server_id !== action.server_id) {
          return { error: "This PC did not revoke the confirmed account." };
        }
        const { bindingId } = pendingProof;
        pendingProof = undefined;
        const changed = { error: "This PC's account changed after revocation." };
        if (!stillRevoked(bindingId)) return changed;
        try {
          const proof = await accountMailbox.listingProof(action.server_id);
          return stillRevoked(bindingId) ? proof : changed;
        } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
      }
      case "admit": case "lift": case "list": case "release": case "remove": case "undo":
      default: return { error: "This PC no longer supports recovery commands" };
    }
  } });
  if ("refused" in opened) {
    if (opened.refused !== "windows") console.error(`Local account socket unavailable: ${opened.refused}`);
    return null;
  }
  return opened;
}
