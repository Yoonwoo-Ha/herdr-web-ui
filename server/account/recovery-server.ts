import { AccountDevicesApiError, parseRecoveryAction } from "../../shared/account-devices-api.ts";
import type { DeviceStore } from "../devices.ts";
import { forgetPageMedia } from "../file-view.ts";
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
  const opened = openRecoverySocket({ stateDir, async handle(request) {
    let action;
    try { action = parseRecoveryAction(request); } catch (error) {
      if (error instanceof AccountDevicesApiError) return { error: error.message };
      throw error;
    }
    switch (action.act) {
      case "account_status": return { account: devices.account(), members: devices.accountRows().members };
      case "revoke_all": {
        const removed = devices.revokeAll();
        for (const id of removed) forgetPageMedia({ device: id });
        return { revoked: removed.length };
      }
      case "account_add_inspect": case "account_add_take": {
        const result = action.act === "account_add_inspect" ? accountAdd.inspect() : await accountAdd.take(action.account, action.server_id);
        return "refused" in result ? { error: result.refused, code: result.code } : result;
      }
      default: return { error: "This PC no longer supports recovery commands" };
    }
  } });
  if ("refused" in opened) {
    if (opened.refused !== "windows") console.error(`Local account socket unavailable: ${opened.refused}`);
    return null;
  }
  return opened;
}
