/**
 * An approval tells this PC first, which lets the device in here; then this device signs the `add`
 * for the account's other PCs and leaves the PCs it checked itself with this PC as the new device's
 * introduction (lib/account/join.ts).
 */
import { useEffect, useState } from "react";

import { accountLabel, type AccountAsker } from "../../shared/account-asker.ts";
import type { RemotePairingRequest } from "../../shared/protocol.ts";
import { AdmissionChangedError, approveForAccount, UnverifiedJoinError, vouchedAdmission } from "../lib/account/join.ts";
import { useT } from "../lib/i18n.ts";
import { accountServiceOf, AccountService, type Admission } from "../lib/account/service.ts";
import { indexedAccountStore } from "../lib/account/store.ts";
import { ApiError, decideRelayPairing } from "../lib/api.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { serverIdOfPath } from "../lib/shellMode.ts";
import { getTransport } from "../lib/transport.ts";
import { AccountApprovalPrompt } from "./AccountApprovalPrompt.tsx";
import { VouchedPcApproval } from "./VouchedPcApproval.tsx";

/**
 * Whether a request rests on an admission, so its card says who is asking and its approval checks that admission
 * (approveJoin): an account join, or another PC of the account vouched for. Any other request is answered on the PC only.
 */
export const restsOnAdmission = (request: RemotePairingRequest | undefined): boolean => request?.intent === "account" || request?.vouched === true;

/**
 * The name an approval card gives the PC the request came through: this device's pairing's name for it, else the
 * account's (a PC this device opens through its account has no pairing here), else the start of its id.
 */
export function approvalPcName(serverId: string, paired: readonly { readonly server_id: string; readonly name?: string | undefined }[], listed: readonly { readonly server_id: string; readonly label: string }[]): string {
  return paired.find((device) => device.server_id === serverId)?.name ?? listed.find((pc) => pc.server_id === serverId)?.label ?? serverId.slice(0, 8);
}

export function AccountApprovals({ pairings }: { pairings: readonly RemotePairingRequest[] }) {
  const request = pairings[0];
  const through = serverIdOfPath(window.location.pathname);
  if (request?.vouched && through) return <VouchedPcApproval key={JSON.stringify([through, request.id, request.key, request.proven_server_id])} request={request} through={through} />;
  return <DeviceApprovals pairings={pairings} />;
}

function DeviceApprovals({ pairings }: { pairings: readonly RemotePairingRequest[] }) {
  const t = useT();
  const request = pairings[0];
  const serverId = serverIdOfPath(window.location.pathname);
  const [where, setWhere] = useState<{ pcName: string; pcCount: number }>({ pcName: "", pcCount: 1 });
  // who is asking, as the account service saw the device ring at this PC (never as the PC says);
  // until it is known an account join cannot be approved (AccountApprovalPrompt `asker` undefined)
  const [asker, setAsker] = useState<{ id: string; asker: AccountAsker; admission: Admission | null } | null>(null);
  // read again when the device asked anew with other details after the card was drawn
  const [reads, setReads] = useState(0);
  const checked = restsOnAdmission(request);
  const joiningId = checked ? request!.id : null;
  const joiningKey = request?.key;
  useEffect(() => {
    if (joiningId === null || joiningKey === undefined || serverId === null) return;
    let live = true;
    void (async () => {
      // nothing found, signed out or no answer: the card says the place is unknown rather than leave the line out
      let found: { asker: AccountAsker; admission: Admission | null } = { asker: { os: null, country: null, city: null }, admission: null };
      try {
        const service = new AccountService({ store: indexedAccountStore });
        if (accountServiceOf(document) !== null && await service.session() !== undefined) {
          const rang = vouchedAdmission(await service.recentAdmissions(), serverId, joiningKey, Date.now());
          if (rang !== undefined) found = { asker: { os: rang.os, country: rang.country, city: rang.city }, admission: rang };
        }
      } catch (error) { console.warn("Ovis: who is asking could not be read", error instanceof Error ? error.name : error); }
      if (live) setAsker({ id: joiningId, ...found });
    })();
    return () => { live = false; };
  }, [joiningId, joiningKey, serverId, reads]);

  const asking = request !== undefined;
  useEffect(() => {
    // only while a request is on screen: this card is mounted with none, too
    if (serverId === null || !asking) return;
    let live = true;
    void (async () => {
      // a store that does not read, and an account that cannot be read, leave the card with the PC's id for a name and
      // one PC: nothing here throws into nothing
      const paired = await indexedDeviceStore.list().catch((error: unknown) => { console.warn("Ovis: this device's pairings could not be read for the approval", error instanceof Error ? error.name : error); return []; });
      const service = accountServiceOf(document);
      let count = paired.filter((device) => device.device_id !== null).length;
      let listed: Awaited<ReturnType<AccountService["listPcs"]>> = [];
      if (service !== null) {
        try { listed = await new AccountService({ store: indexedAccountStore }).listPcs(); count = Math.max(count, listed.length); }
        catch (error) { console.warn("Ovis: the account's PCs could not be counted", error instanceof Error ? error.name : error); }
      }
      if (live) setWhere({ pcName: approvalPcName(serverId, paired, listed), pcCount: Math.max(count, 1) });
    })();
    return () => { live = false; };
  }, [serverId, asking]);

  if (request === undefined || serverId === null) return null;

  const known = asker?.id === request.id ? asker : null;
  // an account join shows the name the device gave the account service; a request for this PC only has no admission
  const deviceName = known?.admission?.label ?? (accountLabel(request.label) || t("Device"));

  const decide = async (decision: "approve" | "decline", digits?: string): Promise<void> => {
    try { await approveOrDecline(decision, digits); } catch (error) {
      // the PC cannot let this device in (an app that knows no join into a list): nothing was approved or written
      if (error instanceof ApiError && error.code === "list_unknown") throw new Error(t("{pc} cannot let {device} in: {pc} lets devices into your account by its signed list, and {device} asked as an Ovis older than 0.5.10 does. Update Ovis on {device}, then have it ask to join again.", { device: deviceName, pc: where.pcName }));
      throw error;
    }
  };
  const approveOrDecline = async (decision: "approve" | "decline", digits?: string): Promise<void> => {
    if (decision === "decline" || digits === undefined) { await decideRelayPairing(request.id, "decline"); return; }
    const service = new AccountService({ store: indexedAccountStore });
    const session = await service.session();
    // signed out here, an account join is answered on this PC only, never added to the account. A PC vouched for is
    // never approved unchecked: approveJoin cannot read the admission without a sign-in, and approves nothing
    if (!checked || (session === undefined && request.intent === "account")) { await decideRelayPairing(request.id, "approve", digits); return; }
    const transport = getTransport();
    try {
      // what the card showed, or null when it showed no admission: approveJoin takes no other
      const shown = asker?.id === request.id ? asker.admission : null;
      await approveForAccount({
        request, digits, through: serverId, service, shown,
        decide: (answer, picked) => decideRelayPairing(request.id, answer, picked),
        fetch: (path, init) => transport.fetch(path, init),
        account: session!.account, key: indexedAccountStore.key(), store: indexedAccountStore,
        paired: () => indexedDeviceStore.list(), directory: async () => (await service.listPcs()).map((pc) => pc.server_id),
      });
    } catch (error) {
      if (error instanceof UnverifiedJoinError) throw new Error(t("Could not verify this device. It was declined: approve only a device you are signing in yourself."));
      if (error instanceof AdmissionChangedError) {
        // Approve waits again until the new details are read (and the card's pick is cleared with them)
        setAsker(null);
        setReads((count) => count + 1);
        throw new Error(t("This device asked again with other details. Check them, then pick the number again."));
      }
      throw error;
    }
  };

  const shown = { ...request, label: deviceName };
  return <AccountApprovalPrompt key={request.id} request={shown} pcName={where.pcName} pcCount={where.pcCount} followsList={getTransport().followsList === true}
    asker={checked ? known?.asker : null} onDecide={decide} />;
}
