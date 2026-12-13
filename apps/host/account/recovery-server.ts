import { AccountDevicesApiError, parseRecoveryAction } from "../../../packages/protocol/account-devices-api.ts";
import type { DeviceStore } from "../services/access/devices.ts";
import { forgetPageMedia } from "../services/files/file-page.ts";
import { RelayIdentityError } from "../relay/identity.ts";
import type { RelayService } from "../relay/service.ts";
import type { AccountMailbox } from "./mailbox.ts";
import { takeForAccount } from "./one-press.ts";
import { openRecoverySocket } from "./recovery.ts";

/** Keep the existing local socket address for logout and adding a PC over SSH. */
export function openPcAccountSocket(options: { readonly stateDir: string; readonly devices: DeviceStore;
  readonly relay: RelayService; readonly accountMailbox: AccountMailbox; readonly addedRelayOnlineMs?: number | undefined }) {
  const { stateDir, devices, relay, accountMailbox } = options;
  // a bridge this app started on another PC's behalf is never that PC's own Ovis: it is not added to an account
  const managed = () => process.env["OVIS_REMOTE"] === "1";
  const accountAdd = {
    inspect: () => {
      if (managed()) return { refused: "This is a bridge another PC started, not this PC's own Ovis", code: "managed" };
      // an SSH install skips the first browser visit: the add itself makes the missing identity, never a damaged one's
      try { relay.ensureIdentity(); }
      catch (error) {
        if (error instanceof RelayIdentityError) return { refused: "This PC's relay identity cannot be read", code: "identity_unreadable" };
        throw error;
      }
      const fields = relay.publicFields();
      if (fields === null) return { refused: "This PC has no relay identity yet", code: "no_identity" };
      const { name, ...shown } = fields;
      return { ...shown, label: (name ?? fields.server_id.slice(0, 8)).slice(0, 48), account: devices.account() };
    },
    take: async (account: string, serverId: string) => {
      if (managed()) return { refused: "This is a bridge another PC started, not this PC's own Ovis", code: "managed" };
      const taken = await takeForAccount({ devices, relay, accountMailbox }, account, serverId, options.addedRelayOnlineMs);
      return "refused" in taken ? { refused: taken.refused.message, code: taken.refused.code } : taken;
    },
  };
  const currentAccount = (): string | null => devices.opensAll() ? devices.standingAccountBinding()?.account ?? null : devices.account();
  let pendingProof: { account: string; server_id: string; lastClear: string | undefined } | undefined;
  const opened = openRecoverySocket({ stateDir, async handle(request) {
    let action;
    try { action = parseRecoveryAction(request); } catch (error) {
      if (error instanceof AccountDevicesApiError) return { error: error.message };
      throw error;
    }
    switch (action.act) {
      case "account_status": {
        const serverId = relay.currentIdentity()?.server_id;
        return { account: currentAccount(), members: devices.accountRows().members, ...(serverId ? { server_id: serverId } : {}) };
      }
      case "revoke_all": {
        if (currentAccount() !== action.account || relay.currentIdentity()?.server_id !== action.server_id) {
          return { error: "The PC or account changed. Run ovis logout again to confirm." };
        }
        pendingProof = undefined;
        const removed = devices.revokeAll();
        for (const id of removed) forgetPageMedia({ device: id });
        if (currentAccount() !== null) return { error: "The account changed while devices were being revoked. Check this PC's current account." };
        pendingProof = { account: action.account, server_id: action.server_id, lastClear: devices.accountClears().at(-1)?.bind_id };
        return { revoked: removed.length };
      }
      case "pc_proof": {
        if (pendingProof?.account !== action.account || pendingProof.server_id !== action.server_id) {
          return { error: "This PC did not revoke the confirmed account." };
        }
        const { lastClear } = pendingProof;
        pendingProof = undefined;
        if (currentAccount() !== null || devices.accountClears().at(-1)?.bind_id !== lastClear) {
          return { error: "This PC's account changed after revocation." };
        }
        try { return await accountMailbox.listingProof(action.server_id); }
        catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
      }
      case "account_add_inspect": case "account_add_take": {
        const result = action.act === "account_add_inspect" ? accountAdd.inspect() : await accountAdd.take(action.account, action.server_id);
        return "refused" in result ? { error: result.refused, code: result.code } : result;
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
