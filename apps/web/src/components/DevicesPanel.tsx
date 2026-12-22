import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Pencil, Trash2, X } from "lucide-react";

import "./DevicesPanel.css";

import { ApiError } from "@ovis/sdk/host";
import { blockTailnetNodes, fetchDevices, renameDevice, revokeAllDevices, revokeDevice } from "../lib/api.ts";
import { localizedError } from "../lib/host.ts";
import { useMachineSessions } from "../lib/machineSessionContext.tsx";
import { useTailnetNodes } from "../lib/useTailnetNodes.ts";
import { ownWindowHere } from "../lib/account/addThisPc.ts";
import { desktopAccount } from "../lib/account/desktop.ts";
import { shellAccountActions } from "../lib/account/hostedSignIn.ts";
import { availableFrom } from "../lib/account/methodSettling.ts";
import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { accountRowOf, refreshConnectedPcs, removableInAccount, revocableHere, unlistedAccountKeys } from "../lib/account/removeDevice.ts";
import { useAccountDevices } from "../lib/account/accountLists.ts";
import { AccountServiceError } from "../../../../packages/account/service-wire.ts";
import { methodName } from "../lib/portalAuth.ts";
import { DEVICES_CHANGED_EVENT, PAIRING_CODE_EVENT } from "../lib/useRelay.ts";
import type { HealthAuth, PairedDevice, PairingCode } from "../../../../packages/protocol/protocol.ts";
import type { TailnetNodeView } from "../../../../packages/protocol/tailnet-nodes.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { ConnectionLine } from "./ConnectionLine.tsx";
import { SettingsRow } from "./SettingsControls.tsx";
import { currentLocale, useT, type Translate } from "../lib/i18n.ts";
import { lastSeen } from "../lib/lastSeen.ts";
import { pairThisBrowser, UnconfirmedPairing } from "../lib/pairing.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { badgeClasses } from "./ui/Badge.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";
import { usePageVisible } from "../lib/visibility.ts";
import { blockInAccount, useSignInAgainToRemove, type BlockOutcome } from "./useSignInAgainToRemove.ts";

const POLL_MS = 3000;
/** a device seen this recently is not called offline, whatever its sessions: it may be in by its cookie */
const SEEN_LATELY_MS = 2 * 60_000;
const seenLately = (d: PairedDevice): boolean => !d.through_account && d.last_seen_at !== null && Date.now() - Date.parse(d.last_seen_at) < SEEN_LATELY_MS;
/** a row the account let in is last seen by the day (its UTC day, as the PC keeps it), never as a time of day */
const seenWhen = (d: PairedDevice): string => d.through_account && d.last_seen_at !== null
  ? new Date(d.last_seen_at).toLocaleDateString(currentLocale(), { timeZone: "UTC" }) : lastSeen(d.last_seen_at);
/**
 * The older sign-ins of each device the account let in, by the row of its newest: rows of one name on one system (the
 * account's word for it, else the kind this PC recorded) are one device signed in again (a reinstall, a beta, cleared
 * data), so the newest stands and the others fold under it. The newest is this device's own row, else the one the
 * account numbered last (else the one that joined here last). Two devices of one model share a name too, which is why
 * nothing here is removed without a press, and a row connected to this PC now is never folded away.
 */
export function olderSignIns(devices: readonly PairedDevice[], accountRow: (d: PairedDevice) => Pick<RegisteredDevice, "no" | "os"> | null): Map<string, PairedDevice[]> {
  const groups = new Map<string, PairedDevice[]>();
  for (const d of devices) {
    if (d.through_account !== true) continue;
    const key = `${d.label}\0${accountRow(d)?.os ?? d.kind ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const newer = (a: PairedDevice, b: PairedDevice): number => {
    const [first, second] = [accountRow(a), accountRow(b)];
    return Number(b.current) - Number(a.current) || (first !== null && second !== null ? second.no - first.no : Date.parse(b.created_at) - Date.parse(a.created_at));
  };
  const folds = new Map<string, PairedDevice[]>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [newest, ...rest] = [...group].sort(newer);
    const older = rest.filter((d) => d.connection === undefined);
    if (older.length > 0) folds.set(newest!.id, older);
  }
  return folds;
}

/**
 * A device the account let in is last used on the latest day any PC of the account saw it, which the account keeps (this
 * PC's own day is one it reports), so a device used only on another PC is never "last seen never" here; null: no PC saw it.
 */
export function usedWhen(d: Pick<PairedDevice, "last_seen_at">, row: Pick<RegisteredDevice, "lastUse">): string | null {
  const day = [row.lastUse, d.last_seen_at?.slice(0, 10) ?? null].filter((each): each is string => each !== null).sort().at(-1);
  return day === undefined ? null : new Date(`${day}T00:00:00.000Z`).toLocaleDateString(currentLocale(), { timeZone: "UTC" });
}
const NONE_PAIRED: readonly PairedDevice[] = [];
/**
 * What the list says of its devices while it has no paired device to draw: before they are read, that it is reading;
 * once read with none paired, that none is, or, where this browser came in through the open gate (`openGate`), what
 * the list says of this browser instead, which it draws as the name of this browser's own row. One function for every
 * such state, so the connection map over the list, which says the same while it has nothing to count (RelayOrbitParts
 * `orbitSummary`, `orbitNothing`), never words one of them differently. Null once a device is paired.
 */
export function deviceListWords(devices: null, t: Translate): string;
export function deviceListWords(devices: readonly PairedDevice[] | null, t: Translate, openGate: boolean): string | null;
export function deviceListWords(devices: readonly PairedDevice[] | null, t: Translate, openGate = false): string | null {
  if (devices === null) return t("Loading…");
  if (devices.length > 0) return null;
  return openGate ? `${t("This device")} · ${t("Not paired")}` : t("No devices paired yet.");
}
const REFRESH_MS = 30_000;
/** a Tailscale device of the owner's login seen this recently is offered in the removal dialog */
const TAILNET_RECENT_MS = 30 * 24 * 60 * 60_000;

export interface DevicesPanelProps {
  readonly accountList?: ReturnType<typeof useAccountDevices> | undefined;
  onDevicePaired?: () => void;
  auth: HealthAuth | null;
  onPaired?: () => void;
  onRevokedAll?: () => void;
  /**
   * each list this one reads that differs from the one before, for the connection map, which draws what this list says;
   * an empty one when the first read fails, so the map does not wait for devices that are not coming
   */
  onDevices?: (devices: readonly PairedDevice[]) => void;
  /** the device picked in the connection map: its row is drawn as picked */
  selectedDeviceId?: string | null;
  kindOf?: (label: string) => string | null;
  currentAction?: ReactNode;
  more?: HTMLElement | null;
  /** the end of this PC's own row (MyPcRows), where Check now sits beside the PC that asks every device again; without one, a line above the list */
  checkSlot?: HTMLElement | null;
}



export function DevicesPanel({ accountList, onDevicePaired, auth, onPaired, onRevokedAll, onDevices, selectedDeviceId = null, kindOf, currentAction = null, more = null, checkSlot = null }: DevicesPanelProps) {
  const t = useT();
  const [devices, setDevices] = useState<PairedDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; label: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [revokedAll, setRevokedAll] = useState(false);
  const [justPaired, setJustPaired] = useState<string | null>(null);
  const [pairingSelf, setPairingSelf] = useState(false);
  // the Tailscale devices a removal keeps out, read and blocked from this PC's own window only (apps/host/services/access/tailnet-nodes.ts)
  const [tailnetAgain, setTailnetAgain] = useState(0);
  const tailnet = useTailnetNodes(ownWindowHere(auth) && auth?.role !== "watch", tailnetAgain, useMachineSessions() ?? undefined);
  const [removing, setRemoving] = useState<{ id: string | null; label: string } | null>(null);
  const [alsoBlock, setAlsoBlock] = useState<ReadonlySet<string>>(new Set());
  // a device the account let in, asked about in a dialog that says where it is removed from: the account, or this PC
  const [leaving, setLeaving] = useState<PairedDevice | null>(null);
  // the devices whose older sign-ins are shown, and the older sign-ins one press is about to remove
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(new Set());
  const [pruning, setPruning] = useState<{ readonly newest: PairedDevice; readonly older: readonly PairedDevice[] } | null>(null);
  const [removedNote, setRemovedNote] = useState<string | null>(null);
  // the account's own word on its devices, for this browser's sign-in: where a row is removed from, and when it was used
  const ownList = useAccountDevices(accountList === undefined && auth?.role !== "watch" && auth?.via !== "portal");
  const { devices: account, reread: rereadAccount, settled: accountRead } = accountList ?? ownList;
  const canManage = !!shellAccountActions() || desktopAccount() !== null;
  // a device added before this one goes after a fresh sign-in of this device's own, as in My devices; `signInLink`: the
  // sign-in page a browser would not open by itself
  const signInToRemove = useSignInAgainToRemove();
  const [signInLink, setSignInLink] = useState<string | null>(null);
  // a removal under way, called off when the panel goes: a sign-in that ends after it removes nothing
  const removal = useRef<AbortController | null>(null);
  useEffect(() => () => removal.current?.abort(), []);
  const accountRow = (d: PairedDevice): RegisteredDevice | null => account === null ? null : accountRowOf(d, account.rows);
  // a row the account let in after its list was read here (a device that signed in since this page opened): the
  // account's list is read again, once for each such set of keys, so the row is said of by the account's word too
  const unknownKeys = account === null || devices === null ? "" : unlistedAccountKeys(devices, account.rows);
  const askedFor = useRef("");
  useEffect(() => {
    if (unknownKeys === "" || unknownKeys === askedFor.current) return;
    askedFor.current = unknownKeys;
    rereadAccount();
  }, [unknownKeys]);
  const offered = (tailnet?.nodes ?? []).filter((node) => !node.blocked && (node.rows.length > 0 || (node.seen_at !== null && Date.now() - Date.parse(node.seen_at) < TAILNET_RECENT_MS)));
  const known = useRef(new Set<string>());
  const loaded = useRef(false);
  const generation = useRef(0);
  const pairingSelfLock = useRef(false);
  const reads = useRef({ started: 0, landed: 0 });
  const inFlight = useRef(0);
  const tellDevices = useRef(onDevices);
  tellDevices.current = onDevices;
  const told = useRef<string | null>(null);
  // a list that was read is shown here and, when it is not the one read before, told to the page: a poll that finds
  // nothing new tells it nothing, and a read that failed leaves it with the last one that did not
  const tell = useCallback((list: readonly PairedDevice[]) => {
    const text = JSON.stringify(list);
    if (text === told.current) return;
    told.current = text;
    tellDevices.current?.(list);
  }, []);
  const show = useCallback((list: PairedDevice[]) => {
    setDevices(list);
    tell(list);
  }, [tell]);

  const load = useCallback(async ({ quiet = false, check = false } = {}) => {
    const started = generation.current;
    const read = ++reads.current.started;
    const stale = () => started !== generation.current || read < reads.current.landed;
    inFlight.current++;
    try {
      const list = await fetchDevices(check);
      if (stale()) return;
      reads.current.landed = read;
      show(list);
      if (!quiet) setError(null);
      // a device the account's list let in spent no code here: the PC's own banner tells of it, and a code shown stays
      const fresh = list.filter((d) => !d.through_account && !known.current.has(d.id));
      if (loaded.current && fresh.length > 0) {
        for (const d of fresh) { setJustPaired(d.label); setCode(null); setRevokedAll(false); }
        onDevicePaired?.();
      }
      known.current = new Set(list.map((d) => d.id));
      loaded.current = true;
    } catch (e) {
      if (quiet || stale()) return;
      reads.current.landed = read;
      setDevices([]);
      // nothing was ever read: the page hears that there is none, as this list now shows
      if (told.current === null) tell([]);
      setError(e instanceof ApiError && e.status === 404 ? t("Devices are managed on a real server.") : e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current--;
    }
  }, [t, onDevicePaired, show, tell]);
  const pageVisible = usePageVisible();
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!pageVisible) return;
    // never over a read still on its way: a later quiet read landing first would make a Check now's answer stale
    if (loaded.current && inFlight.current === 0) void load({ quiet: true });
    const timer = setInterval(() => { if (inFlight.current === 0) void load({ quiet: true }); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, pageVisible]);
  const [checking, setChecking] = useState(false);
  const checkNow = async (): Promise<void> => {
    setChecking(true);
    try { await load({ check: true }); } finally { setChecking(false); }
  };

  useEffect(() => {
    const onChanged = () => void load({ quiet: true });
    window.addEventListener(DEVICES_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DEVICES_CHANGED_EVENT, onChanged);
  }, [load]);

  useEffect(() => {
    const onCode = (event: Event) => {
      setJustPaired(null);
      setRevokedAll(false);
      setCode((event as CustomEvent<PairingCode>).detail);
    };
    window.addEventListener(PAIRING_CODE_EVENT, onCode);
    return () => window.removeEventListener(PAIRING_CODE_EVENT, onCode);
  }, []);

  useEffect(() => {
    if (code === null || !pageVisible) return;
    const tick = () => {
      if (Date.parse(code.expires_at) - Date.now() <= 0) setCode(null);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    const poll = window.setInterval(() => void load(), POLL_MS);
    return () => { window.clearInterval(timer); window.clearInterval(poll); };
  }, [code, load, pageVisible]);

  /** an "open" browser pairs itself: a code, used at once, so the gate closes to everyone else */
  const pairSelf = async () => {
    if (pairingSelfLock.current) return;
    pairingSelfLock.current = true;
    setPairingSelf(true);
    setError(null);
    try {
      const list = await pairThisBrowser();
      show(list);
      known.current = new Set(list.map((device) => device.id));
      setJustPaired(list.find((device) => device.current)!.label);
      onPaired?.();
    } catch (e) {
      if (e instanceof UnconfirmedPairing) {
        setError(t("Could not confirm this browser is paired. Check that cookies are enabled, then try again."));
        void fetchDevices().then((list) => { show(list); known.current = new Set(list.map((device) => device.id)); }, () => undefined);
      } else setError(e instanceof Error ? e.message : String(e));
    }
    finally {
      pairingSelfLock.current = false;
      setPairingSelf(false);
    }
  };
  const rename = async () => {
    if (!renaming) return;
    try { await renameDevice(renaming.id, renaming.label); setRenaming(null); await load(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const revoke = async (id: string) => {
    const device = devices?.find((d) => d.id === id);
    // the dialog says where the device goes, which the account's read under way decides: it opens once that has landed
    if (device?.through_account && !device.current) { await accountRead(); setLeaving(device); return; }
    // one the PC does not let this device remove: the dialog says where it is done, and no press is armed
    if (device !== undefined && !revocableHere(device, watching)) { setLeaving(device); return; }
    // this PC's own window asks in a dialog that lists the Tailscale devices the removal keeps out
    if (offered.length > 0) { setAlsoBlock(new Set()); setRemoving({ id, label: devices?.find((d) => d.id === id)?.label ?? "" }); return; }
    if (confirming !== id) { setConfirming(id); window.setTimeout(() => setConfirming((c) => (c === id ? null : c)), 4000); return; }
    setConfirming(null);
    setRevokedAll(false);
    try { await revokeDevice(id); await load(); } catch (e) { setError(removalFailed(device?.label ?? "", e).message); }
  };
  /** a refusal the app has words for reads as it is; any other failure of a removal is told in the app's words, never the PC's */
  const removalFailed = (name: string, error: unknown): Error =>
    new Error(error instanceof ApiError && localizedError(error) ? error.detail : t("{name} could not be removed. Try again.", { name }));
  /**
   * Removes a device the account let in from the account, then here at once.
   * Every other PC drops it and closes its sessions when it next reads the account:
   * the PCs this one is connected to are asked to read it now, the others read it within five minutes.
   */
  /**
   * Removes `row` from the account with this device's sign-in as stored now. An older account service can still ask
   * for a fresh sign-in, told in the app's words. An old policy refusal keeps the service's explanation. A removal called off
   * (the panel went) removes nothing more: "cancelled"; "left": the page left to sign in.
   */
  const removeFromAccount = async (row: RegisteredDevice, failed: Error, signal: AbortSignal): Promise<"blocked" | "left" | "cancelled"> => {
    // the account's list went meanwhile, with its sign-in: this row is no one's to remove from here any more
    if (account === null) throw failed;
    let outcome: BlockOutcome;
    try { outcome = await blockInAccount(account.session.account, row, { signInAgain: signInToRemove, signal, blocked: setSignInLink }); }
    catch (error) {
      if (error instanceof AccountServiceError) {
        if (error.code === "reauth_required" || error.code === "session_not_fresh") throw new Error(t("To remove it from your account, sign in again in Settings → Account → Manage account → My devices."));
        if (error.code === "older_device_removal_disabled") throw error;
        if (error.code === "two_step_required") throw new Error(t("Use a Google sign-in that confirms two-step verification to remove an older device."));
        if (error.code === "method_settling" && error.until !== null) throw new Error(availableFrom(t, currentLocale(), error.until));
        // the account's list as read here is stale (another device removed it, or the service's rules moved): read again
        if (error.code === "unknown_target" || error.code === "signer_not_member") rereadAccount();
      }
      throw failed;
    } finally { setSignInLink(null); }
    if (outcome === "signed-out") { rereadAccount(); throw failed; }
    if (outcome === "sign-in-failed") throw new Error(t("The sign-in did not finish. Try again."));
    return outcome;
  };
  /** One press's removal, called off when the panel goes or another press starts: every row it removes checks it. */
  const startRemoval = (): AbortSignal => {
    removal.current?.abort();
    const controller = new AbortController();
    removal.current = controller;
    return controller.signal;
  };
  const removeEverywhere = async (d: PairedDevice, row: RegisteredDevice): Promise<void> => {
    const signal = startRemoval();
    const outcome = await removeFromAccount(row, new Error(t("{name} could not be removed. Try again.", { name: d.label })), signal);
    // the panel went meanwhile: the account's removal stands, and this PC follows it at its next read
    if (outcome === "cancelled" || signal.aborted) return;
    if (outcome === "left") { setLeaving(null); return; }
    // the account let it go, which every PC follows: this PC's own revoke is only sooner, so its failure (a PC that read
    // the account first and dropped the row, a caller this PC lets revoke nothing) says nothing against the removal
    await revokeDevice(d.id).catch((error: unknown) => { console.warn("Ovis: the device was removed from the account; this PC lets it go at its next read", error instanceof Error ? error.name : error); });
    void refreshConnectedPcs();
    setLeaving(null);
    setRevokedAll(false);
    setRemovedNote(t("{name} was removed from your account. Every PC of your account lets it go within 5 minutes.", { name: d.label }));
    rereadAccount();
    await load();
  };
  /** Whether this sign-in can ask to remove `row` from the account, as in My devices. */
  const accountRemoves = (row: RegisteredDevice | null): row is RegisteredDevice =>
    row !== null && account !== null && removableInAccount(row, account, canManage);
  /** The older sign-ins this sign-in may remove from the account (then from every PC); the others go from this PC only. */
  const everywhereRows = (older: readonly PairedDevice[]): PairedDevice[] => older.filter((d) => accountRemoves(accountRow(d)));
  /** whether this device may remove a row at all: from the account, or from this PC as the PC's verdict allows */
  const removable = (d: PairedDevice): boolean => everywhereRows([d]).length > 0 || revocableHere(d, watching);
  /**
   * One press for a device's older sign-ins: each is removed as its own trash removes it, from the account where this
   * sign-in may (then from this PC), from this PC alone otherwise; the PCs this one is connected to are asked to read the
   * account once, after the last. A failure part-way says that some went, and leaves the dialog with the rest.
   */
  const removeOlder = async (newest: PairedDevice, older: readonly PairedDevice[]): Promise<void> => {
    const failed = new Error(t("{name} could not be removed. Try again.", { name: newest.label }));
    const inAccount = new Set(everywhereRows(older).map((d) => d.id));
    const signal = startRemoval();
    const done: PairedDevice[] = [];
    let blocked = 0;
    try {
      for (const d of older) {
        if (signal.aborted) return;
        const row = accountRow(d);
        if (inAccount.has(d.id) && row !== null) {
          // the first one added before this device signs in again; the rest go with that sign-in, as stored by then
          const outcome = await removeFromAccount(row, failed, signal);
          if (outcome === "cancelled" || signal.aborted) return;
          if (outcome === "left") { setPruning(null); return; }
          blocked += 1;
          // the account let it go, which every PC follows: this PC's own revoke is only sooner (as removeEverywhere's)
          await revokeDevice(d.id).catch((error: unknown) => { console.warn("Ovis: an older sign-in was removed from the account; this PC lets it go at its next read", error instanceof Error ? error.name : error); });
        } else await revokeDevice(d.id).catch((error: unknown) => { if (!(error instanceof ApiError && error.status === 404)) throw removalFailed(d.label, error); });
        done.push(d);
      }
    } catch (error) {
      if (done.length === 0) throw error;
      if (blocked > 0) void refreshConnectedPcs();
      setPruning({ newest, older: older.filter((d) => !done.includes(d)) });
      rereadAccount();
      void load();
      throw new Error(`${t("Some of the older sign-ins were removed before one could not be.")} ${error instanceof Error ? error.message : ""}`.trim());
    }
    if (blocked > 0) void refreshConnectedPcs();
    setPruning(null);
    setRevokedAll(false);
    setRemovedNote(blocked === older.length ? t("The older sign-ins were removed from your account. Every PC of your account lets them go within 5 minutes.")
      : blocked === 0 ? t("The older sign-ins were removed from this PC only.")
      : t("The older sign-ins were removed: {here} of them from this PC only.", { here: older.length - blocked }));
    rereadAccount();
    await load();
  };
  const removeHere = async (d: PairedDevice): Promise<void> => {
    await revokeDevice(d.id).catch((error: unknown) => { throw removalFailed(d.label, error); });
    setLeaving(null);
    setRevokedAll(false);
    await load();
  };
  const confirmRemoval = async (): Promise<void> => {
    if (removing === null) return;
    const chosen = [...alsoBlock];
    if (removing.id === null && chosen.length === 0) throw new Error(t("Choose a device to keep out."));
    if (removing.id !== null) {
      await revokeDevice(removing.id).catch((error: unknown) => { throw removalFailed(removing.label, error); });
      // the row is gone: a press again only keeps the chosen Tailscale devices out
      if (chosen.length > 0) { setRemoving({ id: null, label: "" }); void load(); }
    }
    if (chosen.length > 0) await blockTailnetNodes(chosen).catch((error: unknown) => {
      const why = error instanceof ApiError && localizedError(error) ? error.detail : null;
      throw new Error(removing.id !== null ? [t("{name} was revoked, but the Tailscale devices could not be kept out. Try again.", { name: removing.label }), why].filter(Boolean).join(" ")
        : why ?? t("The Tailscale devices could not be kept out. Try again."));
    });
    setRemoving(null);
    setRevokedAll(false);
    setTailnetAgain((count) => count + 1);
    await load();
  };
  /**
   * One request ends every pairing, this browser's included (the server clears its device cookie).
   * A failure stays in the dialog; after a success nothing is asked of the server again from here:
   * a browser that was in as a device is out now, and the app finds that out through `onRevokedAll`.
   */
  const revokeAll = async () => {
    try { await revokeAllDevices(); } catch (e) {
      // no answer from the server (the connection dropped, the answer did not parse): the write may have
      // happened, so nothing is promised; the list is read again to show what is still paired
      if (!(e instanceof ApiError)) {
        void load();
        throw new Error(t("The PC did not answer, so it is not known whether the devices were revoked. Check the list, and try again if they are still there."));
      }
      // the dialog shows this: what did not happen, why in words, and what to do next; a server fault
      // carries its log reference (`internal error (<id>)`), never a file name or a stack
      const detail = e.detail;
      const reference = e.code === "internal_error" ? /^internal error \(([^()]+)\)$/.exec(detail)?.[1] : undefined;
      throw new Error(reference !== undefined
        ? t("Nothing was revoked: the PC could not save the change. Try again; if it keeps failing, look up {reference} in the server's log on the PC.", { reference })
        : localizedError(e) ? t("Nothing was revoked ({reason}). Try again.", { reason: detail }) : t("Nothing was revoked. Try again."));
    }
    generation.current += 1;
    setConfirmingAll(false);
    show([]);
    known.current = new Set();
    setCode(null);
    setJustPaired(null);
    setError(null);
    setRevokedAll(true);
    onRevokedAll?.();
  };
  /** a watching device reads this page and changes nothing on it */
  const watching = auth?.role === "watch";
  /** so does a visitor Portal's own sign-in let in: the server refuses it every change here */
  const guest = auth?.via === "portal";
  /** this browser came in through the open gate: nothing is paired with this PC, this browser included */
  const openGate = auth?.via === "open";

  const elsewhere = (
    <div className="devices-more">
      {auth?.portal !== undefined && <p className="settings-description devices-portal [overflow-wrap:anywhere]">{t("Signed in as {name} with {method}.", { name: auth.portal.user, method: methodName(auth.portal.method) })}</p>}
      {guest && <p className="settings-hint">{t("A sign-in through Portal can read this list. Pairing and revoking devices are for the access token or a paired device.")}</p>}
      {revokedAll && <p className="settings-hint" role="status">{t("Every paired device was revoked, and the Tailscale devices this PC has seen are kept out. The access token and this PC get in as before.")}</p>}
      {offered.length > 0 && !guest && !watching && (
        <SettingsRow label={t("Keep a Tailscale device out")} description={t("For a device of yours that gets in by your Tailscale login and has no pairing here to revoke.")}>
          <button type="button" className="btn" onClick={() => { setAlsoBlock(new Set()); setRemoving({ id: null, label: "" }); }}>{t("Choose…")}</button>
        </SettingsRow>
      )}
      {/* the account's own devices alone are no reason for Revoke all: each has its own Revoke */}
      {devices !== null && devices.some((d) => !d.through_account) && !guest && (
        <div className="devices-revoke-all pt-3 border-t border-border-hairline">
          <SettingsRow label={t("Revoke every device")} description={t(watching
            ? "Every paired device, this one included, would lose its pairing access at once. A device that only watches cannot do it: use the PC or a device that can drive."
            : "Every paired device, this one included, loses its pairing access at once, and every Tailscale device this PC has seen is kept out until you allow it here. The access token and this PC are not affected.")}>
            {!watching && <button type="button" className="btn" onClick={() => setConfirmingAll(true)}>{t("Revoke all")}</button>}
          </SettingsRow>
        </div>
      )}
    </div>
  );
  const check = devices !== null && devices.some((d) => d.via_relay) && !watching && !guest
    ? <button type="button" className="btn" onClick={() => void checkNow()} disabled={checking}>{checking ? t("Checking…") : t("Check now")}</button>
    : null;
  /** One device's row; `older`: an older sign-in of the device above it, shown while its fold is open. */
  const deviceRow = (d: PairedDevice, older = false) => (
    <li key={d.id} data-device={d.id} {...(older ? { "data-older-signin": "" } : {})} className={`devices-row${older ? " pl-4" : ""}${!d.connection && d.via_relay && !watching && !guest && !seenLately(d) ? " is-away" : ""}${selectedDeviceId === d.id ? " is-orbit-selected" : ""}`}>
      {renaming?.id === d.id ? (
        <form className="devices-rename flex flex-1 min-w-0 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
          <input className="input flex-1 min-w-0" value={renaming.label} maxLength={48} autoFocus aria-label={t("Device name")} onChange={(e) => setRenaming({ id: d.id, label: e.target.value })} />
          <button type="submit" className="icon-button" aria-label={t("Save name")}><Check /></button>
          <button type="button" className="icon-button" aria-label={t("Cancel")} onClick={() => setRenaming(null)}><X /></button>
        </form>
      ) : (
        <>
          <div className="devices-name">
            <span className="settings-label">{d.label}{kindOf?.(d.label) != null && <span className={badgeClasses("devices-kind ml-[var(--space-2)] align-middle", { tone: "neutral" })}>{kindOf(d.label)}</span>}{d.through_account && <span className={badgeClasses("devices-kind ml-[var(--space-2)] align-middle", { tone: "neutral" })}>{t("Through your account")}</span>}{d.current && <span className={badgeClasses("devices-current max-w-full [&.devices-current]:whitespace-normal ml-[var(--space-2)] align-middle", { tone: "accent" })}>{t("This device now")}</span>}</span>
            {d.connection
              ? <ConnectionLine state={{ kind: "connected", here: true, route: d.connection.route, ...(d.connection.relay === undefined ? {} : { relay: d.connection.relay }), rttMs: d.connection.rtt_ms }} />
              // a device the account let in may be connected to another PC of the account right now: no reason is guessed
              // (the account's list is read again for a row it does not name yet: meanwhile its day here stands)
              : d.through_account && account !== null && !watching && !guest
                ? <ConnectionLine state={{ kind: "offline", text: ((when) => when === null ? t("Not connected to this PC") : t("Not connected to this PC · last used {when}", { when }))(usedWhen(d, accountRow(d) ?? { lastUse: null })) }} />
              // a device with a relay key connects through an encrypted session, which the PC sees come and go; a browser's cookie does not
              // a device that watches, or a Portal visitor, is not told how the others are connected: for them no row says offline
              // nor one seen in the last minutes, which may be reaching this PC another way (its browser cookie)
              : d.via_relay && !watching && !guest && !seenLately(d)
                ? <ConnectionLine state={{ kind: "offline", text: t("Offline · last seen {when}", { when: seenWhen(d) }) }} reason={t("The app is closed, or its network is off.")} />
                : <span className="settings-description">{t("Last seen {when}", { when: seenWhen(d) })}</span>}
            {d.not_me_waiting && <span className="settings-description" role="status">{t("Not me is waiting. Revoke this device to stop its access now.")}</span>}
          </div>
          {/* this device's action rides with Rename and Revoke: on a narrow row the three drop below the name together */}
          {((d.current && currentAction !== null) || !guest) && (
            <div className="devices-actions">
              {d.current && currentAction}
              {!guest && <>
                <button type="button" className="icon-button" aria-label={t("Rename {name}", { name: d.label })} onClick={() => setRenaming({ id: d.id, label: d.label })}><Pencil /></button>
                <button type="button" className={confirming === d.id ? "btn btn-danger" : "icon-button"} aria-label={confirming === d.id ? undefined : d.through_account && !d.current ? t("Remove {name}", { name: d.label }) : t("Remove {name} from this PC", { name: d.label })} onClick={() => void revoke(d.id)}>
                  <Trash2 aria-hidden="true" />{confirming === d.id && t("Remove from this PC?")}
                </button>
              </>}
            </div>
          )}
        </>
      )}
    </li>
  );
  const folds = devices === null ? new Map<string, PairedDevice[]>() : olderSignIns(devices, accountRow);
  const folded = new Set([...folds.values()].flat().map((d) => d.id));
  // a device picked on the connection map that is an older sign-in opens its fold, so its row is there to see
  const foldOfPicked = selectedDeviceId === null ? null : [...folds].find(([, older]) => older.some((d) => d.id === selectedDeviceId))?.[0] ?? null;
  useEffect(() => {
    if (foldOfPicked !== null) setOpenFolds((now) => now.has(foldOfPicked) ? now : new Set([...now, foldOfPicked]));
  }, [foldOfPicked]);
  /** Under the newest sign-in of a device: how many older ones it has, which open on a press, and one press to remove them. */
  const foldOf = (d: PairedDevice) => {
    const older = folds.get(d.id);
    if (older === undefined) return [];
    const open = openFolds.has(d.id);
    return [
      <li key={`${d.id}-older`} className="devices-row devices-older pl-4" data-older-of={d.id}>
        <button type="button" className="btn btn-ghost devices-older-toggle gap-1 pl-0 text-text-dim" aria-expanded={open} onClick={() => setOpenFolds((now) => { const next = new Set(now); if (!next.delete(d.id)) next.add(d.id); return next; })}>
          <ChevronRight aria-hidden="true" className={`devices-older-chevron w-[var(--icon-size-md)] h-[var(--icon-size-md)] transition-transform duration-[var(--dur-fast)] ease-in-out ${open ? "rotate-90" : ""}`} />
          {older.length === 1 ? t("1 older sign-in of this device") : t("{n} older sign-ins of this device", { n: older.length })}
        </button>
        {!guest && !watching && older.every(removable) && <button type="button" className="btn" onClick={() => { void accountRead().then(() => setPruning({ newest: d, older })); }}>{t("Remove older sign-ins")}</button>}
      </li>,
      ...(open ? older.map((each) => deviceRow(each, true)) : []),
    ];
  };
  /** the row an open removal dialog asks about, as the list reads it now: a verdict that changed under it is the one it follows */
  const leavingNow = leaving === null ? null : devices?.find((d) => d.id === leaving.id) ?? leaving;
  const pruningNow = pruning === null ? null : { ...pruning, older: pruning.older.map((each) => devices?.find((d) => d.id === each.id) ?? each) };
  return (
    <div className="devices-panel flex flex-col gap-3">
      {devices === null ? <p className="settings-hint" role="status">{deviceListWords(devices, t)}</p> : devices.length === 0 ? (
        // through the open gate what the list says of no paired device is the name of this browser's own row below
        openGate ? null : <p className="settings-hint">{deviceListWords(devices, t, openGate)}</p>
      ) : (
        <>
        {check !== null && (checkSlot !== null ? createPortal(check, checkSlot) : <div className="devices-check flex justify-end">{check}</div>)}
        <UiFrame>
          <UiFramePanel className="overflow-hidden">
            <ul className="devices-list divide-y divide-border-hairline">
              {[...devices].sort((a, b) => Number(b.current) - Number(a.current)).filter((d) => !folded.has(d.id)).flatMap((d) => [deviceRow(d), ...foldOf(d)])}
            </ul>
          </UiFramePanel>
        </UiFrame>
        </>
      )}
      {justPaired !== null && <p className="settings-hint" role="status">{t("Paired: {name}.", { name: justPaired })}</p>}
      {removedNote !== null && <p className="settings-hint" role="status">{removedNote}</p>}
      {currentAction !== null && devices !== null && !devices.some((d) => d.current) && (
        <UiFrame className="devices-self">
          <UiFramePanel className="overflow-hidden">
            <div className="devices-row">
              <div className="devices-name"><span className="settings-label">{t("This device")}</span></div>
              {currentAction}
            </div>
          </UiFramePanel>
        </UiFrame>
      )}
      {/* nothing paired yet: one row for this browser, named by what the list says of no paired device through the open gate */}
      {openGate && (
        <UiFrame className="devices-self">
          <UiFramePanel className="overflow-hidden">
            <div className="devices-row">
              <div className="devices-name">
                <span className="settings-label">{deviceListWords(NONE_PAIRED, t, openGate)}</span>
                {/* why this browser is in, and what the press changes for everyone else, where it is pressed and seen */}
                <span className="settings-description">{t("Anyone who can reach this address gets in until a device is paired.")}</span>
              </div>
              <button type="button" className="btn btn-primary" onClick={() => void pairSelf()} disabled={pairingSelf}>{t("Pair this device now")}</button>
            </div>
          </UiFramePanel>
        </UiFrame>
      )}
      {more !== null ? createPortal(elsewhere, more) : elsewhere}
      {confirmingAll && (
        <ConfirmDialog title={t("Revoke every paired device?")}
          body={t("Every paired device loses its pairing access, this one included, and needs a new code to get back in. Every Tailscale device this PC has seen is kept out too, until you allow it on this PC. The access token and this PC still get in.")}
          confirmLabel={t("Revoke all")} onClose={() => setConfirmingAll(false)} onConfirm={revokeAll} />
      )}
      {leavingNow !== null && ((leaving, row) => accountRemoves(row)
        ? <ConfirmDialog title={t("Remove {name} from your account and every PC?", { name: leaving.label })}
            body={t("It is signed out and removed from every PC of your account.")}
            confirmLabel={t("Remove")} onClose={() => setLeaving(null)} onConfirm={() => removeEverywhere(leaving, row)}>
            {signInLink !== null && <ExternalLink kind="sign-in" href={signInLink}>{t("Open the sign-in page")}</ExternalLink>}
          </ConfirmDialog>
        // the PC refuses this device the removal (apps/host/services/access/devices.ts remoteRevoke): no press it would refuse is offered
        : !revocableHere(leaving, watching) ? <ConfirmDialog title={t("{name} can't be removed from this device", { name: leaving.label })} onClose={() => setLeaving(null)}
            body={watching || leaving.remote_revoke === "read_only" ? t("This device can only watch. Remove it on that PC, or from a device that can drive.")
              : leaving.remote_revoke === "older" ? t("Remove it on that PC, or from a device that was added to that PC before it.") : t("Remove it on that PC itself.")} />
        : <ConfirmDialog title={t("Remove {name} from this PC?", { name: leaving.label })}
            body={t("It stays in your account and on your other PCs. To remove it everywhere, open Settings → Account → Manage account on a device signed in to your account.")}
            confirmLabel={t("Remove from this PC")} onClose={() => setLeaving(null)} onConfirm={() => removeHere(leaving)} />)(leavingNow, accountRow(leavingNow))}
      {pruningNow !== null && (!pruningNow.older.every(removable)
        // one of them the PC refuses this device since the dialog opened: nothing it would refuse is offered
        ? <ConfirmDialog title={t("Remove the older sign-ins of {name}?", { name: pruningNow.newest.label })} onClose={() => setPruning(null)}
            body={t("Remove them on that PC, or from a device that was added to that PC before them.")} />
        : ((pruning) => <ConfirmDialog title={t("Remove the older sign-ins of {name}?", { name: pruning.newest.label })}
          body={((everywhere) => everywhere === pruning.older.length ? t("Each is signed out and removed from every PC of your account.")
            : everywhere > 0 ? t("{everywhere} of them are signed out and removed from every PC of your account. The others are removed from this PC only.", { everywhere })
            : t("They are removed from this PC only and stay in your account and on your other PCs. To remove them everywhere, open Settings → Account → Manage account on a device signed in to your account."))(everywhereRows(pruning.older).length)}
          confirmLabel={t("Remove")}
          onClose={() => setPruning(null)} onConfirm={() => removeOlder(pruning.newest, pruning.older)}>
          {signInLink !== null && <ExternalLink kind="sign-in" href={signInLink}>{t("Open the sign-in page")}</ExternalLink>}
        </ConfirmDialog>)(pruningNow)
      )}
      {removing !== null && (
        <ConfirmDialog title={removing.id === null ? t("Keep Tailscale devices out?") : t("Revoke {name}?", { name: removing.label })}
          body={removing.id === null ? t("The devices you choose get nothing by your Tailscale login until you allow them again on this PC.") : t("It loses its pairing access, and the Tailscale devices it came from are kept out too.")}
          confirmLabel={removing.id === null ? t("Keep out") : t("Revoke")} onClose={() => setRemoving(null)} onConfirm={confirmRemoval}>
          <TailnetChoices nodes={offered} row={removing.id} chosen={alsoBlock}
            onToggle={(id) => setAlsoBlock((chosen) => { const next = new Set(chosen); if (!next.delete(id)) next.add(id); return next; })} />
        </ConfirmDialog>
      )}
      {error !== null && <p className="settings-hint" role="alert">{error}</p>}
    </div>
  );
}

/**
 * The Tailscale devices a removal keeps out: the ones the row's own credential came from, always, and any other device of
 * the owner's login seen lately, when ticked (a phone that only ever came in by the login has no row to remove). A device
 * this PC has never seen still gets in by the login: the tailnet's admin console is where that one is removed.
 */
function TailnetChoices({ nodes, row, chosen, onToggle }: { nodes: readonly TailnetNodeView[]; row: string | null; chosen: ReadonlySet<string>; onToggle: (id: string) => void }) {
  const t = useT();
  const own = row === null ? [] : nodes.filter((node) => node.rows.includes(row));
  const others = nodes.filter((node) => !own.includes(node));
  return (
    <div className="devices-tailnet flex flex-col gap-2 mt-3" data-testid="devices-tailnet">
      {own.length > 0 && <p className="settings-description">{t("Kept out over Tailscale too: {names}", { names: own.map((node) => node.hostname).join(", ") })}</p>}
      {others.length > 0 && (
        <fieldset className="devices-tailnet-others flex flex-col gap-1 m-0 p-0 border-0">
          <legend className="settings-description">{t("Also keep out a Tailscale device of yours:")}</legend>
          {others.map((node) => (
            <label key={node.id} className="devices-tailnet-node flex items-baseline flex-wrap gap-2">
              <input type="checkbox" checked={chosen.has(node.id)} onChange={() => onToggle(node.id)} />
              <span className="settings-label">{node.hostname}</span>
              <span className="settings-description">{[node.login, node.seen_at === null ? null : t("Last seen {when}", { when: lastSeen(node.seen_at) })].filter((part) => part !== null).join(" · ")}</span>
            </label>
          ))}
        </fieldset>
      )}
      <p className="settings-hint">{t("A Tailscale device this PC has not seen yet still gets in by your login. To keep it out of your tailnet too, remove it in Tailscale's admin console.")}</p>
    </div>
  );
}
