import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { accountLabel } from "../../../../packages/protocol/account-asker.ts";
import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { removeFromAccount } from "../lib/account/leave.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, accountSilentSince } from "../lib/account/myPcs.ts";
import { accountNow, AccountService } from "../../../../packages/account/service.ts";
import { sameSignIn, type DirectoryPc } from "../../../../packages/account/service-wire.ts";
import { indexedAccountStore, type AccountSession } from "../../../../packages/account/store.ts";
import { fetchDevices } from "../lib/api.ts";
import { useT } from "../lib/i18n.ts";
import { loadSavedPcs } from "../lib/relay/savedPcs.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { pcRow } from "../lib/relay/pcRow.ts";
import { nameTails, tailedName } from "../lib/pcNames.ts";
import { serverIdOfPath } from "../lib/shellMode.ts";
import { getTransport } from "../lib/transport.ts";
import { DEVICES_CHANGED_EVENT, inRelayShell } from "../lib/useRelay.ts";
import { NameTail, signInOfAccount } from "./AccountPcs.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { RegisteredDevices } from "./RegisteredDevices.tsx";
import type { Shown } from "../lib/account/hostedSignIn.ts";
import { pcWordText } from "./relayPcState.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { usePagePcs } from "./PagePcs.tsx";
import { pcRemovalFailure, usePcRemoval } from "./usePcRemoval.tsx";

/**
 * Whether `row` can be disconnected from every PC from here: another device of the account, and a
 * `remove` signed with this client's account key would be applied, as the PC takes one only from a
 * drive member of the account (apps/host/account/records.ts). A browser signed in on the PC's own address,
 * paired by cookie, holds a key no row has, and every PC would refuse it (`signer_not_member`).
 */
export function offersAccountRemove(devices: readonly PairedDevice[], row: PairedDevice, account: string, key: string | null): boolean {
  return key !== null && !row.current && row.account === account && row.account_key !== undefined && row.account_key !== key
    && devices.some((d) => d.account === account && d.account_key === key && d.role === "drive");
}

/**
 * Manage account's lists, for when a phone is lost or a PC is gone: the account's other devices on the PC this page
 * is on, each disconnected from every PC of the account, and the account's PCs, an offline one removed from it. One
 * line a row: a dot says how it is, a press asks once. `onLeave`: this device leaves the account (the hosted app); a
 * throw keeps its confirm up with the error. `pcHere` false: no PC is open on this page (the hosted app's start screen),
 * so no other device is read or offered, only this one's own row.
 */
/** `settling`: this sign-in's own way in was just added by its email, and the service removes none of the account's PCs for it yet. */
export function AccountManageLists({ account, watching, pcHere = true, settling = false, onLeave, onSignedOut }: { readonly account: string; readonly watching: boolean; readonly pcHere?: boolean; readonly settling?: boolean; readonly onLeave?: (shown: Shown) => Promise<void>; readonly onSignedOut?: () => void }) {
  return (
    <>
      <AccountDevices account={account} pcHere={pcHere} settling={settling} onSignedOut={onSignedOut} onLeave={onLeave} />
      <AccountPcs account={account} watching={watching} settling={settling} />
    </>
  );
}

/** The account's devices, as the PC here pairs them. */
function AccountDevices({ account, pcHere, settling, onLeave, onSignedOut }: { readonly account: string; readonly pcHere: boolean; readonly settling: boolean;
  readonly onLeave?: ((shown: Shown) => Promise<void>) | undefined; readonly onSignedOut?: (() => void) | undefined }) {
  const t = useT();
  // "failed": the PC did not answer, which says nothing of the account's devices
  const [devices, setDevices] = useState<PairedDevice[] | "failed" | null>(pcHere ? null : []);
  const [key, setKey] = useState<string | null>(null);
  const [asked, setAsked] = useState<PairedDevice | "self" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const read = useCallback(() => fetchDevices().then(setDevices, () => setDevices("failed")), []);
  useEffect(() => {
    if (!pcHere) return;
    void read();
    let live = true;
    indexedAccountStore.get("key").then((own) => { if (live) setKey(own?.public_spki ?? null); }, () => undefined);
    return () => { live = false; };
  }, [read, pcHere]);
  const others = devices === null || devices === "failed" ? devices : devices.filter((device) => offersAccountRemove(devices, device, account, key));

  /** A device of the account, gone from every PC of it: at once on this PC, from the mailbox on the others. */
  const disconnect = async (target: string, service: AccountService, here: boolean): Promise<void> => {
    const transport = getTransport();
    const hereId = serverIdOfPath(window.location.pathname);
    const { unconfirmed, queued = [] } = await removeFromAccount({ service, accountStore: indexedAccountStore, relayStore: indexedDeviceStore, key: target, account,
      ...(here ? { here: (path, init) => transport.fetch(path, init), ...(hereId !== null ? { hereId } : {}) } : {}) });
    window.dispatchEvent(new Event(DEVICES_CHANGED_EVENT));
    if (pcHere) await read();
    if (unconfirmed.length === 0 && queued.length === 0) { setNote(null); return; }
    // only this PC answered: the others are named, rather than claimed (one may have revoked this device and refuse it)
    const names = new Map((await service.listPcs().catch(() => [])).map((pc) => [pc.server_id, pc.label]));
    const named = (ids: readonly string[]) => ids.map((id) => names.get(id) ?? id.slice(0, 8)).join(", ");
    setNote([
      unconfirmed.length > 0 ? t("Not removed yet on: {pcs}. Disconnect it from a device that is in the account there.", { pcs: named(unconfirmed) }) : "",
      queued.length > 0 ? t("Sent to {pcs}: each removes it when it next comes online. If it still shows there, disconnect it from another device in the account.", { pcs: named(queued) }) : "",
    ].filter(Boolean).join(" "));
  };

  const revokePairings = async (target: string, session: AccountSession): Promise<void> => {
    const check = t("Sign-in removed. Check this device's pairings on your PCs.");
    try {
      const stored = await indexedAccountStore.get("session");
      if (!stored || !sameSignIn(stored, session)) { setNote(check); return; }
      const own = await indexedAccountStore.get("key");
      if (!own || own.public_spki === target) { setNote(check); return; }
      const devices = pcHere ? await fetchDevices().catch(() => null) : [];
      const here = devices?.some(row => row.account_key === target && offersAccountRemove(devices, row, account, own.public_spki)) === true;
      if (!here && !(await indexedDeviceStore.list()).some(row => row.account === account && row.public_spki === own.public_spki)) {
        setNote(check);
        return;
      }
      await disconnect(target, new AccountService({ store: indexedAccountStore }).forSignIn(session), here);
      if (!here) setNote(delivery => delivery ? `${delivery} ${check}` : check);
    } catch {
      // The service already confirmed removal. A PC pairing can still be disconnected on its own row.
      setNote(check);
    }
  };
  const leaveButton = onLeave && <button type="button" className="btn account-head-btn h-auto min-h-[var(--pointer-target)] px-2 py-1 text-xs" data-action="leave-account" onClick={() => setAsked("self")}>{t("Disconnect")}</button>;
  const leaveRow = leaveButton && <li className="account-manage-row flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border">
    <StatusDot state="ready" />
    <span className="account-manage-name min-w-0 flex-auto truncate">{t("This device")}</span>
    {leaveButton}
  </li>;
  const pairings = (managed: readonly string[] | null) => {
    const visible = Array.isArray(others) && managed ? others.filter(row => !managed.includes(row.account_key ?? "")) : others;
    if (managed && Array.isArray(visible) && visible.length === 0) return null;
    return (
    <section className="account-manage-part" aria-label={t("Devices")}>
      <h3 className="account-manage-h m-0 mb-1 text-xs font-semibold text-text-dim">{t("Devices")}</h3>
      <ul className="account-manage-list m-0 list-none p-0" data-testid={managed ? "account-pairings" : "account-devices"}>
        {!managed && leaveRow}
        {visible === null ? <li className="account-manage-row account-manage-dim flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border text-text-dim" role="status">{t("Loading…")}</li>
          : visible === "failed" ? <li className="account-manage-row account-manage-dim flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border text-text-dim" role="alert">{t("Devices could not be loaded.")} <button type="button" className="btn" onClick={() => { setDevices(null); void read(); }}>{t("Try again")}</button></li>
          : visible.map((device) => (
            <li key={device.id} className="account-manage-row flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border" data-device-id={device.id}>
              <StatusDot state={device.connection ? "ready" : "offline"} />
              <span className="visually-hidden">{device.connection ? t("Online") : t("Offline")}</span>
              <span className="account-manage-name min-w-0 flex-auto truncate">{device.label}</span>
              <button type="button" className="btn account-head-btn h-auto min-h-[var(--pointer-target)] px-2 py-1 text-xs" data-action="disconnect-device" onClick={() => setAsked(device)}>{t("Disconnect")}</button>
            </li>
          ))}
      </ul>
      {asked !== null && asked !== "self" && (
        <ConfirmDialog title={t("Disconnect {name}?", { name: asked.label })} body={t("{name} loses access to every PC of your account. Pairings it made outside the account stay.", { name: asked.label })}
          confirmLabel={t("Disconnect")} onClose={() => setAsked(null)}
          onConfirm={async () => {
            try { await disconnect(asked.account_key!, new AccountService({ store: indexedAccountStore }), true); } catch (error) {
              console.warn("Ovis: the device was not disconnected", error instanceof Error ? error.name : error);
              throw new Error(t("{name} could not be disconnected. Try again.", { name: asked.label }));
            }
            setAsked(null);
          }} />
      )}
    </section>
    );
  };
  return <><RegisteredDevices account={account} pcHere={pcHere} settling={settling} leaveButton={leaveButton} onSignedOut={onSignedOut} hostDevices={Array.isArray(devices) ? devices : []}
    legacy={pairings(null)} otherPairings={pairings} revokePairings={revokePairings} />
    {asked === "self" && onLeave && <ConfirmDialog title={t("Remove this device?")} body={t("Every PC of the account removes this device. QR pairings outside the account stay.")}
      confirmLabel={t("Disconnect")} onClose={() => setAsked(null)} onConfirm={async () => { await onLeave({ account }); setAsked(null); }} />}
    {note !== null && <p className="settings-condition" role="alert">{note}</p>}</>;
}

function AccountPcs({ account, watching, settling }: { readonly account: string; readonly watching: boolean; readonly settling: boolean }) {
  const t = useT();
  const service = useMemo(() => new AccountService({ store: indexedAccountStore }), []);
  const [pcs, setPcs] = useState<readonly DirectoryPc[] | "failed" | null>(null);
  const [asked, setAsked] = useState<{ readonly pc: DirectoryPc; readonly name: string } | null>(null);
  // PCL-1: the PCs a sign-in code listed that no one added, for an app's own sign-in (a device code's removes none):
  // their card may be closed on this device, and this row still removes one
  const [unconfirmed, setUnconfirmed] = useState<readonly DirectoryPc[]>([]);
  // the PCs whose Remove was confirmed on such a row, kept from the press (a Sign in again finishes it later, after
  // reads that may no longer list the PC as waiting)
  const listingRemovals = useRef(new Set<string>());
  const removal = usePcRemoval(service, async (serverId) => {
    // a PC that was never added leaves the account only: a pairing made with it itself stays
    if (listingRemovals.current.delete(serverId)) { window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT)); return; }
    // this device's own pairing with the gone PC goes too, so no list here offers it again
    if (inRelayShell()) await (await loadSavedPcs()).forgetSavedPc(serverId).catch(() => undefined);
    window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT));
  });
  // Reads overlap: only the newest one draws, so an older answer, or an older failure, never takes the place of a newer one
  const reads = useRef(0);
  const read = useCallback(async () => {
    const mine = ++reads.current;
    let shown: readonly DirectoryPc[];
    let waiting: readonly DirectoryPc[];
    try {
      const [listed, asking] = await Promise.all([service.listPcs(), service.ownSignIn().then((own) => own ? service.listUnconfirmedPcs() : []).catch((error: unknown) => {
        console.warn("Ovis: the account's unconfirmed PCs could not be read", error instanceof Error ? error.name : error);
        return [];
      })]);
      shown = listed;
      waiting = asking;
    } catch { if (mine === reads.current) setPcs("failed"); return; }
    if (mine !== reads.current) return;
    setPcs(shown);
    setUnconfirmed(waiting);
  }, [service]);
  useEffect(() => {
    void read();
    const changed = () => { void read(); };
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    return () => { window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed); };
  }, [read]);
  const now = accountNow();
  // two PCs of one name are told apart by the start of their relay IDs (lib/pcNames.ts), in their rows and in Remove's confirm
  const tails = nameTails((Array.isArray(pcs) ? [...pcs, ...unconfirmed] : []).map((pc) => ({ key: pc.server_id, name: accountLabel(pc.label), serverId: pc.server_id })));
  // the confirm keeps the name its row had when pressed: a list read meanwhile does not change which PC it names
  const ask = (pc: DirectoryPc, label: string) => setAsked({ pc, name: tailedName(label, tails.get(pc.server_id)) });
  const shownRemoval = removal.promptFor !== null && Array.isArray(pcs)
    && (pcs.some((pc) => pc.server_id === removal.promptFor) || unconfirmed.some((pc) => pc.server_id === removal.promptFor));
  return (
    <section className="account-manage-part" aria-label={t("PCs")}>
      <h3 className="account-manage-h m-0 mb-1 text-xs font-semibold text-text-dim">{t("PCs")}</h3>
      <ul className="account-manage-list m-0 list-none p-0" data-testid="account-pcs">
        {pcs === null ? <li className="account-manage-row account-manage-dim flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border text-text-dim" role="status">{t("Loading…")}</li>
          : pcs === "failed" ? <li className="account-manage-row account-manage-dim flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border text-text-dim" role="alert">{t("PCs could not be loaded.")}</li>
          : pcs.map((pc) => {
            const prompt = removal.promptFor === pc.server_id ? removal.prompt : null;
            return <DirectoryPcRow key={pc.server_id} pc={pc} now={now} tail={tails.get(pc.server_id)} prompt={prompt}
              onRemove={watching || settling ? undefined : () => ask(pc, pc.label)} />;
          })}
        {Array.isArray(pcs) && unconfirmed.map((pc) => {
          const promptHere = removal.promptFor === pc.server_id && removal.prompt !== null;
          return (
            <li key={pc.server_id} className={promptHere ? "account-manage-row account-manage-row-prompt flex min-h-[var(--pointer-target)] flex-wrap items-center gap-2 border-b border-border pb-2" : "account-manage-row flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border"} data-pc-id={pc.server_id} data-unconfirmed-pc-row="">
              <StatusDot state="needs-you" />
              <span className="account-manage-name account-manage-pc flex min-w-0 flex-auto truncate [&>*]:min-w-0 [&>*]:truncate [&>.relay-shell-pc-tail]:flex-none [&>.relay-shell-pc-tail]:whitespace-pre [&>[data-pc-note]]:shrink-[100] [&>[data-pc-note]]:whitespace-pre"><span>{accountLabel(pc.label)}</span><NameTail tail={tails.get(pc.server_id)} /><span className="settings-hint" data-pc-note=""> · {t("Not added: listed with a sign-in code")}</span></span>
              {/* removed by its listing's ID only, so a listing replaced or added meanwhile is never the one removed */}
              {!watching && typeof pc.listing_id === "string" && <button type="button" className="btn account-head-btn h-auto min-h-[var(--pointer-target)] px-2 py-1 text-xs" data-action="remove-pc" onClick={() => ask(pc, accountLabel(pc.label))}>{t("Remove")}</button>}
              {promptHere && <div className="account-manage-prompt flex-[1_0_100%]">{removal.prompt}</div>}
            </li>
          );
        })}
      </ul>
      {removal.prompt !== null && !shownRemoval && <p className="settings-condition">{removal.prompt}</p>}
      {asked !== null && (
        <ConfirmDialog title={t("Remove {name} from your account?", { name: asked.name })}
          body={asked.pc.unconfirmed === true
            ? t("{name} was listed in your account with a sign-in code and never added. It leaves your account; to add it later, start again on {name}.", { name: asked.name })
            : t("{name} leaves your account's PCs on every device. Once {name} is online again it leaves your account too: your account's devices no longer open it, and a device paired with {name} itself still does. To use it with your account again, add it on {name}.", { name: asked.name })}
          confirmLabel={t("Remove")} onClose={() => setAsked(null)}
          onConfirm={async () => {
            // a removal that wants a fresh sign-in first closes the question: its Sign in again, below the list, removes it
            // a listing that was never added is removed by its ID (account#67), as its card's No removes it
            const listing = asked.pc.unconfirmed === true && typeof asked.pc.listing_id === "string" ? asked.pc.listing_id : undefined;
            if (listing !== undefined) listingRemovals.current.add(asked.pc.server_id);
            try { await removal.remove(await signInOfAccount(service, account), asked.pc.server_id, listing); } catch (error) {
              console.warn("Ovis: the PC was not removed from the account", error instanceof Error ? error.name : error);
              throw new Error(pcRemovalFailure(error, t, t("{name} could not be removed. Try again.", { name: asked.name })));
            }
            setAsked(null);
          }} />
      )}
    </section>
  );
}

/**
 * Only Manage counts from addition until the first check-in when deciding whether removal is offered. The PC's word and dot
 * are the page's row of it (PagePcs directoryRows), the one the list, the sidebar and the map say; the directory alone
 * words it only where the page has no row of it.
 */
export function DirectoryPcRow({ pc, now, tail, prompt, onRemove }: { pc: DirectoryPc; now: number; tail?: string | undefined; prompt: ReactNode; onRemove?: (() => void) | undefined }) {
  const t = useT();
  const shared = usePagePcs().directoryRows.get(pc.server_id)?.row;
  const offline = accountSilentSince(pc.last_seen_at ?? pc.added_at, now);
  const row = shared ?? pcRow({ pc: { ...pc, offline, listed: true } });
  const dot = shared !== undefined ? row.dot : row.dot ?? (row.word === "seen" ? "ready" : undefined);
  return <li className={prompt ? "account-manage-row account-manage-row-prompt flex min-h-[var(--pointer-target)] flex-wrap items-center gap-2 border-b border-border pb-2" : "account-manage-row flex min-h-[var(--pointer-target)] items-center gap-2 border-b border-border"} data-pc-id={pc.server_id}>
    {dot && <StatusDot state={dot} />}
    <span className="visually-hidden">{pcWordText(row.word, t)}</span>
    <span className="account-manage-name account-manage-pc flex min-w-0 flex-auto truncate [&>*]:min-w-0 [&>*]:truncate [&>.relay-shell-pc-tail]:flex-none [&>.relay-shell-pc-tail]:whitespace-pre [&>[data-pc-note]]:shrink-[100] [&>[data-pc-note]]:whitespace-pre"><span>{pc.label}</span><NameTail tail={tail} /></span>
    {offline && onRemove && <button type="button" className="btn account-head-btn h-auto min-h-[var(--pointer-target)] px-2 py-1 text-xs" data-action="remove-pc" onClick={onRemove}>{t("Remove")}</button>}
    {prompt && <div className="account-manage-prompt flex-[1_0_100%]">{prompt}</div>}
  </li>;
}
