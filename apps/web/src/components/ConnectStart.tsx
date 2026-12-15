import { Fragment, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Plus, QrCode } from "lucide-react";
import { segmentedClasses } from "./ui/segmented.ts";

import { useT, type Translate } from "../lib/i18n.ts";
import { usePcWayWord, type PcWay } from "../lib/pcWay.ts";
import { callNative, hasNativeMethod, hasNativePlugin } from "../lib/nativeApp.ts";
import { isLoopbackHost, tailnetHost } from "../lib/phone.ts";
import { endPairCodeComposition, typePairCode } from "../lib/pairCodeInput.ts";
import type { KnownPc } from "../lib/account/knownPcs.ts";
import { pcRow, type PcRow as PcDisplay } from "../lib/relay/pcRow.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import { serverIdOfPath, serverScopePath } from "../lib/shellMode.ts";
import { markRemovedPc, removedPcs, type RelayFailure, type RemovedPcMark } from "../lib/relay/shellState.ts";
import { displayFinding, keptOpenFailure, onKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { removedPairingPcs, useRemovals, type PcRemoval } from "../lib/relay/removedPcs.ts";
import { StartScreenAccountMenu } from "./AccountHead.tsx";
import { followUnlessOffline, useOffline } from "../lib/useOffline.ts";
import { NameTail } from "./AccountPcs.tsx";
import { AddressForm, atDots, canScanQr, clearOutcome, offlineOpenText, OpenError, OpenStatus, OtherWayButton, sshHandoff, TailscaleOff, tailscaleOn, useAddressOpen, Way, type AddressOpen, type SavedPc } from "./RelayAddPc.tsx";
import { codeFailureText, type TypedCodeFailure } from "./codeFailureText.ts";
import { SheepMascot } from "./SheepMascot.tsx";
import { nameTails, tailedName } from "../lib/pcNames.ts";
import { pcWordText } from "./relayPcState.tsx";
import { StatusDot } from "./StatusDot.tsx";

export type ConnectWay = "relay" | "tailscale" | "ssh";
const CONNECT_WAYS: readonly ConnectWay[] = ["relay", "tailscale", "ssh"];

/** The phone app's shell plugin (apps/mobile/android HerdrShellPlugin): the PCs this phone opened, and whether Tailscale is on. */
export const SHELL = "HerdrShell";

/**
 * A PC the phone app saved, by the way it connects: at a Tailscale address, added over SSH (a loopback address on the
 * phone), or at any other address; `serverId`, the relay ID its own page told the app (HerdrShell identify), where it did.
 */
export interface PhoneSavedPc { readonly origin: string; readonly host: string; readonly name: string; readonly way: "tailscale" | "ssh" | "address"; readonly serverId?: string }

const SERVER_ID = /^[0-9a-f]{32}$/;

/**
 * The PCs the phone app opened (apps/mobile/web/shell.js `tabPcs`, the app's own lists), each by the way it connects, for My
 * PCs: a phone has no list of its tailnet's machines, only the ones opened here. A page of the app's origin
 * (`appOrigin`: the relay's, listed by the relay) and an unreadable entry are on neither. `saved`, `names` and `ids` as
 * HerdrShell's getState gives them; a MagicDNS name goes by its first label, an address by itself.
 */
export function phoneSavedPcs(saved: readonly string[], names: Readonly<Record<string, string>>, appOrigin: string, ids: Readonly<Record<string, string>> = {}): PhoneSavedPc[] {
  return saved.flatMap((origin) => {
    let url: URL;
    try { url = new URL(origin); } catch { return []; }
    if (url.origin === appOrigin) return [];
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const way = tailnetHost(host) ? "tailscale" : isLoopbackHost(host) ? "ssh" : "address";
    const short = host.toLowerCase().endsWith(".ts.net") ? host.split(".")[0]! : url.host;
    const serverId = Object.hasOwn(ids, origin) && SERVER_ID.test(ids[origin]!) ? ids[origin]! : undefined;
    return [{ origin, host: url.host, name: names[origin] || short, way, ...(serverId === undefined ? {} : { serverId }) }];
  });
}

/** One PC of My PCs: its relay row, and the ways the phone app saved it by whose own page said that PC's relay ID. */
export interface PcGroup { readonly relay?: RelayTabPc | undefined; readonly phones: readonly PhoneSavedPc[] }

/**
 * One row per PC: a way the phone app saved whose own page said its relay ID (PhoneSavedPc `serverId`) goes with the
 * relay row of that ID, else with the other saved ways of the same ID. A way with no ID is a row of its own, never put
 * with another by its name. The relay rows first, in their order, then the rest in the app's.
 */
export function onePcRows(relay: readonly RelayTabPc[], phones: readonly PhoneSavedPc[]): PcGroup[] {
  const groups: { relay?: RelayTabPc; phones: PhoneSavedPc[] }[] = relay.map((row) => ({ relay: row, phones: [] }));
  const byId = new Map(groups.map((group) => [group.relay!.server_id, group]));
  for (const pc of phones) {
    const same = pc.serverId === undefined ? undefined : byId.get(pc.serverId);
    if (same) { same.phones.push(pc); continue; }
    const own = { phones: [pc] };
    groups.push(own);
    if (pc.serverId !== undefined) byId.set(pc.serverId, own);
  }
  return groups;
}

/**
 * The way a row of several opens by. One with a relay row always opens by the relay, whose key is checked (and whose
 * connection stays on the relay unless its PC turned Direct connection on): the ways the app saved by an address only
 * put themselves on its row and its More ways, they never decide how its tap opens (null: the relay). One with none
 * opens by the saved way whose page loaded in the app last (`recent`, the app's saved list, newest first: it moves an
 * entry to the front each time its page loads), else the first.
 */
export function openWay(group: PcGroup, recent: readonly string[]): PhoneSavedPc | null {
  if (group.relay !== undefined) return null;
  const rank = (key: string): number => { const at = recent.indexOf(key); return at < 0 ? Infinity : at; };
  return [...group.phones].sort((a, b) => rank(a.origin) - rank(b.origin))[0] ?? null;
}

/** The saved way a row of several offers when opening it by `by` failed or was refused: the first of the others, or none. */
export function otherWay(group: PcGroup, by: PhoneSavedPc | null): PhoneSavedPc | null {
  return group.phones.find((pc) => pc !== by) ?? null;
}

/** A saved way's tag, as a row of My PCs and the button that opens a PC by another way (OtherWayButton) show it. */
export function savedWayTag(t: Translate, pc: Pick<PhoneSavedPc, "way">): string {
  return pc.way === "address" ? t("Address") : pc.way === "ssh" ? "SSH" : "Tailscale";
}

/** A relay PC of My PCs: this phone's own pairing (`saved`, by a QR or a code), or one of the account's. */
export interface RelayTabPc {
  readonly server_id: string; readonly name?: string | undefined; readonly display: PcDisplay; readonly saved: boolean;
}

/**
 * The relay PCs this phone is on: its own pairings, then, signed in, the account's PCs it can open (one its own page can
 * join) that are not among them, so a PC both paired here and in the account is listed once, as this phone's. What this
 * device knows itself comes before the account's word: a pairing's saved Ovis too old, or what its last check found
 * (`status`, RelayShell); an account PC's check that settled (`checked`). Then the account: too old needs an update, off
 * is off, and one it heard from in the last 15 minutes was seen recently, never on: only a check says on, which is what
 * the sidebar's rows go by too. That holds whether or not this phone is let into it yet (its own page asks for that), and
 * for a pairing of this phone's that the directory lists. A newly joined PC waits for its first finding; a PC with no
 * finding that has not joined or is not listed gets no word. One
 * that turned this phone away as removed (`removed`, shellState removedPcs) says so, never on, until this phone opens it
 * again, and is left out once forgotten from the list; one whose pairing that removal forgot is still listed, by the name
 * its removal kept (`removals`, removedPcs.removedPairingPcs). While the account cannot be read now (`unread`: no internet, or
 * the account service down), its word is no longer said: a PC is on or off only by this device's own check. `known`:
 * then, the account's PCs it listed last (knownPcs), with no state word, each that is not listed already.
 */
export function relayTabPcs(devices: readonly SavedPc[], account: readonly MyPc[] | null, removed: Readonly<Record<string, RemovedPcMark>> = {}, checked: ReadonlyMap<string, PcStatus> = new Map(), { known = [], unread = false, failed = () => undefined, removals = [] }: { readonly known?: readonly KnownPc[] | undefined; readonly unread?: boolean; readonly failed?: (serverId: string) => RelayFailure | undefined; readonly removals?: readonly PcRemoval[] } = {}): RelayTabPc[] {
  const listed = new Map((account ?? []).map((pc) => [pc.server_id, pc]));
  const own = devices.map((device): RelayTabPc => {
    const row = listed.get(device.server_id);
    return { server_id: device.server_id, name: device.name, display: pcRow({ pc: row, savedOutdated: device.outdated, removed: removed[device.server_id] === "removed", probe: checked.get(device.server_id) ?? displayFinding(device.server_id, null, undefined), failure: failed(device.server_id), unread, canRecheck: true }), saved: true };
  });
  const more = (account ?? []).filter((pc) => !pc.paired && pc.join !== undefined && !own.some((row) => row.server_id === pc.server_id))
    .map((pc): RelayTabPc => ({ server_id: pc.server_id, name: pc.name, display: pcRow({ pc, removed: removed[pc.server_id] === "removed", probe: checked.get(pc.server_id), failure: failed(pc.server_id), unread, canRecheck: true }), saved: false }));
  const gone = removedPairingPcs(removals, (id) => [...own, ...more].some((row) => row.server_id === id))
    .map((pc): RelayTabPc => ({ server_id: pc.server_id, name: pc.name, display: pcRow({ removed: true }), saved: false }));
  const rows = [...own, ...more, ...gone];
  const kept = known.filter((pc) => !rows.some((row) => row.server_id === pc.server_id) && removed[pc.server_id] !== "hidden")
    .map((pc): RelayTabPc => ({ server_id: pc.server_id, name: pc.name, display: pcRow({ removed: removed[pc.server_id] === "removed" }), saved: false }));
  return [...rows, ...kept];
}

/** One row of My PCs: one row component fed by the relay's PCs and the phone app's. */
interface PhonePc {
  readonly serverId?: string | undefined;
  readonly key: string;
  /** the name the row goes by, with its tail where it has one ("cursor · 4cf0"): what is searched, and what names it to a screen reader */
  readonly name: string;
  /** the start of its relay ID, where another row has the same name (pcNames.ts), drawn whole after the name */
  readonly tail?: string | undefined;
  readonly way: PcWay;
  /** a PC saved by several ways: each, the first `way`, which Forget PCs lists one to a line, each with its own Forget */
  readonly ways?: readonly WayLine[];
  /** a PC saved by several ways: the saved ways its tap does not open, which its More ways lists */
  readonly others?: readonly OtherLine[];
  readonly word?: PcDisplay["word"] | "in-use";
  readonly dot?: PcDisplay["dot"];
  readonly address?: string | undefined;
  /** a relay PC's own page, or what opening it does */
  readonly href?: string;
  /** a tap on `href`, which may keep the page from going there */
  readonly onLink?: (event: { preventDefault(): void }) => void;
  readonly open?: () => void;
  readonly recheck?: () => void;
  /** a PC that removed this phone: its one way back, which asks to join it again on its page (Add back) */
  readonly back?: (() => void) | undefined;
  readonly forget?: (() => void) | undefined;
  /** why a row has no Forget here, said in its place in Forget PCs: an account PC, or an SSH PC (which goes with its keys) */
  readonly kept?: "account" | "ssh" | undefined;
  readonly data?: Readonly<Record<string, string>>;
}

/**
 * One way a row of several is saved by, a line of its own in Forget PCs: its Forget (the relay's on the PC in use asks
 * once more first, `inUse`), or, where this screen forgets nothing of it, why (an account PC, an SSH PC).
 */
interface WayLine {
  readonly key: string;
  readonly way: PcWay;
  readonly address?: string | undefined;
  readonly forget?: (() => void) | undefined;
  readonly kept?: "account" | "ssh" | undefined;
  readonly inUse?: boolean;
}

/** A saved way a row's tap does not open, a line of its More ways: its tag, the host it opens and what opening it does. */
interface OtherLine {
  readonly key: string;
  readonly way: string;
  readonly host: string;
  readonly open: () => void;
}

/**
 * One row of My PCs: it opens its PC, the whole row; a row with `others` has More ways beside it, closed at first, which
 * lists them one to a line, each naming its way and its whole host and opening that way (OtherWayButton). `editing`, the
 * list's Forget PCs: it opens nothing and has no More ways, a row this phone can forget has Forget in its chevron's
 * place, one that it cannot the reason there instead, and a row of several ways lists them under it, one to a line, each
 * with its own Forget or reason. Forget on the PC in use asks once more, in the row, first (`asking`, the key of the row
 * or the line asked about).
 */
function PcRow({ pc, editing = false, asking, onAsk, onKeep }: { readonly pc: PhonePc; readonly editing?: boolean; readonly asking: string | null; readonly onAsk: (key: string) => void; readonly onKeep: () => void }) {
  const t = useT();
  const othersId = useId();
  const [more, setMore] = useState(false);
  const others = editing ? [] : pc.others ?? [];
  const tagOf = usePcWayWord();
  const tag = [...new Set((pc.ways ?? [{ way: pc.way }]).map((line) => line.way))].map(tagOf).join(" · ");
  const word = pc.word === undefined || pc.word === "unknown" ? null : pcWordText(pc.word, t);
  const dot = pc.word === "in-use" ? undefined : pc.dot;
  // the name before its tail: the part a narrow row cuts, so the tail that tells twins apart stays whole (RelayShell.css)
  const core = pc.tail === undefined ? pc.name : pc.name.slice(0, pc.name.length - ` · ${pc.tail}`.length);
  const inside = (
    <>
      <span className="my-pc-text flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="relay-add-saved-name flex min-w-0 flex-[1_1_100%] text-start wrap-anywhere [&>.relay-shell-pc-tail]:flex-none [&>.relay-shell-pc-tail]:whitespace-pre"><span className="my-pc-name min-w-0 truncate [overflow-wrap:normal]">{core}</span><NameTail tail={pc.tail} /></span>
        <span className="phone-pc-meta flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="phone-pc-tag flex-none rounded-sm border border-border px-1 text-xs text-text-dim">{tag}</span>
          {pc.address !== undefined && pc.address !== pc.name && <span className={pc.ways !== undefined ? "my-pc-address my-pc-address-more hidden min-w-0 text-xs wrap-anywhere text-text-dim min-[1024px]:[.connect-desk_&]:block min-[1024px]:[.connect-desk_&]:basis-full" : "my-pc-address min-w-0 text-xs wrap-anywhere text-text-dim"}>{atDots(pc.address)}</span>}
        </span>
        {word !== null && <span className="relay-add-saved-note my-pc-state mx-0 inline-flex min-w-0 items-baseline gap-1 text-sm whitespace-normal text-text-dim data-[pc-state=in-use]:rounded-pill data-[pc-state=in-use]:bg-accent-tint data-[pc-state=in-use]:px-2 data-[pc-state=in-use]:font-semibold data-[pc-state=in-use]:text-accent" data-pc-state={pc.word}>{dot && <StatusDot state={dot} size="inline" />}{word}</span>}
      </span>
      {!editing && <ChevronRight className="relay-shell-pc-glyph col-start-2 size-[var(--icon-size)] flex-none text-text-dim" aria-hidden="true" />}
    </>
  );
  const keptText = (kept: "account" | "ssh"): string => kept === "account" ? t("Account PC") : t("SSH PC");
  // Forget, where it asks once more first on the PC in use, then that question under it
  const forgetting = (key: string, label: string, forget: () => void, inUse: boolean): ReactNode => (
    <>
      <button type="button" className="btn btn-ghost phone-pc-forget col-start-2 me-2 h-[var(--touch-target)] px-2 text-text-dim" data-action="forget-pc" aria-label={t("Forget {name}", { name: label })} aria-expanded={inUse ? asking === key : undefined} onClick={inUse ? () => onAsk(key) : forget}>{t("Forget|this phone's PC")}</button>
      {inUse && asking === key && (
        <div className="my-pc-ask col-span-full flex flex-wrap items-center gap-x-3 gap-y-2 px-4 pt-0 pb-3 [&>.relay-shell-copy]:m-0 [&>.relay-shell-copy]:flex-[1_1_100%] [&>.relay-shell-copy]:text-start" role="group" aria-label={label} data-forget-ask="">
          <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("This is the PC in use now. Forget it?")}</p>
          <button type="button" className="btn btn-danger" onClick={forget}>{t("Forget|this phone's PC")}</button>
          <button type="button" className="btn" onClick={onKeep}>{t("Cancel")}</button>
        </div>
      )}
    </>
  );
  const lines = editing ? pc.ways : undefined;
  const savedRowBase = "relay-add-saved-pc col-start-1 grid min-h-[var(--touch-target)] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-0 bg-transparent px-4 py-3 text-start font-[inherit] text-text-strong no-underline only:col-span-full";
  return (
    <li className="my-pc col-span-full grid grid-cols-subgrid items-center [&+.my-pc]:border-t [&+.my-pc]:border-border" data-pc-way={pc.way} {...pc.data}>
      {editing ? <div className={`${savedRowBase} is-editing cursor-default`}>{inside}</div>
        : pc.href !== undefined ? <a className={`${savedRowBase} cursor-pointer`} href={pc.href} onClick={pc.onLink}>{inside}</a>
        : <button type="button" className={`${savedRowBase} cursor-pointer`} disabled={pc.open === undefined} onClick={pc.open}>{inside}</button>}
      {!editing && pc.back !== undefined && <button type="button" className="btn my-pc-back col-start-2 me-2 min-h-[var(--touch-target)] px-3 text-sm" onClick={pc.back}>{t("Add back")}</button>}
      {others.length > 0 && (
        <button type="button" className="icon-button is-outlined my-pc-more col-start-2 me-2 size-[var(--touch-target)] rounded-pill text-text-dim aria-expanded:[&>svg]:rotate-180 [&>svg]:transition-transform [&>svg]:duration-[var(--dur-fast)] [&>svg]:ease-in-out motion-reduce:[&>svg]:transition-none" data-action="more-ways" aria-expanded={more} aria-controls={othersId}
          aria-label={t("More ways to open {name}", { name: pc.name })} title={t("More ways to open {name}", { name: pc.name })} onClick={() => setMore(!more)}>
          <ChevronDown aria-hidden="true" />
        </button>
      )}
      {others.length > 0 && (
        <div className="my-pc-others col-span-full flex-col items-stretch gap-2 px-4 pt-0 pb-3 [&:not([hidden])]:flex [&>.relay-add-other-way-button]:justify-start" id={othersId} role="group" aria-label={t("More ways to open {name}", { name: pc.name })} hidden={!more}>
          {more && others.map((line) => <OtherWayButton key={line.key} way={line.way} host={line.host} onClick={line.open} />)}
        </div>
      )}
      {!editing && pc.recheck && <button type="button" className={`btn btn-ghost my-pc-check h-[var(--touch-target)] px-2 text-text-dim ${others.length > 0 ? "col-span-full ms-2 justify-self-start" : "col-start-2 me-2"}`} onClick={pc.recheck}>{t("Check again")}</button>}
      {editing && lines === undefined && (pc.forget ? forgetting(pc.key, pc.name, pc.forget, pc.word === "in-use") : pc.kept !== undefined && <span className="my-pc-kept col-start-2 me-2 px-2 text-xs whitespace-nowrap text-text-dim" data-kept={pc.kept}>{keptText(pc.kept)}</span>)}
      {lines?.map((line) => (
        <Fragment key={line.key}>
          <span className="my-pc-way col-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-4 pt-0 pb-2" data-way-line={line.way}>
            <span className="phone-pc-tag flex-none rounded-sm border border-border px-1 text-xs text-text-dim">{tagOf(line.way)}</span>
            {line.address !== undefined && <span className="my-pc-address min-w-0 text-xs wrap-anywhere text-text-dim">{atDots(line.address)}</span>}
          </span>
          {line.forget ? forgetting(line.key, `${pc.name} · ${tagOf(line.way)}`, line.forget, line.inUse === true)
            : line.kept !== undefined ? <span className="my-pc-kept col-start-2 me-2 px-2 text-xs whitespace-nowrap text-text-dim" data-kept={line.kept}>{keptText(line.kept)}</span> : <span />}
        </Fragment>
      ))}
    </li>
  );
}

/** HerdrShell getState as the phone app answers it (apps/mobile/android HerdrShellPlugin, apps/mobile/ios HerdrShellPlugin.swift). */
interface ShellAnswer { readonly saved?: string[]; readonly names?: Record<string, string>; readonly ids?: Record<string, string>; readonly choosing?: boolean; readonly current?: string; readonly kind?: string; readonly failure?: string }

/**
 * The PC the phone app still has open while the person chooses another: a relay PC of this app by its id, any other by
 * its origin and, for a relay PC of another origin (a self-hosted relay), its scope there.
 */
export type CurrentPc = { readonly serverId: string } | { readonly origin: string; readonly scope: string | null };

/** how long a front page that waits on what the phone app saved holds its controls back for an answer */
const READ_WAIT_MS = 1_500;

/**
 * What the phone app says it has: the PCs it saved (phoneSavedPcs), and `recent`, its whole saved list in its order (the
 * way a PC opens by, openWay); `current`, the PC it keeps open while the person
 * chooses another (HerdrShell chooseAnother: `choosing` with `current`, apps/mobile/web/connect.js showBackToPc), a relay PC by
 * its page on this app's origin and any other by its address; and `sshPort`, the address an SSH PC opens on that another
 * app on the phone took first, so the app did not open it (OvisSshPlugin.listen, getState `kind` "ssh-port").
 */
export function phoneShellState(state: ShellAnswer, appOrigin: string): { readonly pcs: PhoneSavedPc[]; readonly recent: readonly string[]; readonly current: CurrentPc | null; readonly sshPort: string | null } {
  let current: CurrentPc | null = null;
  if (state.choosing === true && state.current) {
    try {
      const url = new URL(state.current);
      const serverId = url.origin === appOrigin ? serverIdOfPath(url.pathname) : null;
      current = url.origin !== appOrigin ? { origin: url.origin, scope: serverIdOfPath(url.pathname) } : serverId === null ? null : { serverId };
    } catch { current = null; }
  }
  return { pcs: phoneSavedPcs(state.saved ?? [], state.names ?? {}, appOrigin, state.ids ?? {}), recent: state.saved ?? [], current, sshPort: state.kind === "ssh-port" && state.failure ? state.failure : null };
}

/**
 * What the phone app says it has (phoneShellState), read once, with a way to read it again (after a Forget); nothing
 * outside the app, nor from an app with no getState. `read`: the app answered, or `READ_WAIT_MS` went by (a call to a
 * method an app lacks never settles on iOS), so a screen chosen by whether any PC is saved neither flashes the other nor
 * stays blank; a late answer still lists its PCs.
 */
export function usePhoneSaved(native: boolean): ReturnType<typeof phoneShellState> & { readonly read: boolean; readonly reread: () => void } {
  const asks = native && hasNativeMethod(SHELL, "getState");
  const [shell, setShell] = useState<ReturnType<typeof phoneShellState>>({ pcs: [], recent: [], current: null, sshPort: null });
  const [read, setRead] = useState(!asks);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!asks) return;
    let live = true;
    // fixed wait: an app that does not answer holds the front page's controls back no longer than this
    const waited = setTimeout(() => { if (live) setRead(true); }, READ_WAIT_MS);
    callNative<ShellAnswer>(SHELL, "getState").then((state) => {
      if (!live) return;
      setShell(phoneShellState(state, window.location.origin));
      setRead(true);
    }, () => { if (live) setRead(true); }).finally(() => clearTimeout(waited));
    return () => { live = false; clearTimeout(waited); };
  }, [asks, round]);
  return { ...shell, read, reread: () => setRound((n) => n + 1) };
}

/** Which of a long My PCs are shown: every one, the ones on (the PC in use is on) or the ones off. */
export type PcShow = "all" | "on" | "off";

/** My PCs past this many PCs offers a search by name (and on a wide screen the On and Off chips) */
const SEARCH_PAST = 8;

/**
 * The rows of My PCs whose name holds `query`, in any case, and that `show` keeps; a row with no state word only under All,
 * as is one only Seen recently: On is what a check found, the account's word alone may be up to 15 minutes old.
 */
export function pcsShown<T extends { readonly name: string; readonly word?: string | undefined }>(rows: readonly T[], query: string, show: PcShow): T[] {
  const wanted = query.trim().toLowerCase();
  const kept = (word: string | undefined): boolean => show === "all" || (show === "on" ? word === "on" || word === "in-use" : word === "off");
  return rows.filter((row) => (wanted === "" || row.name.toLowerCase().includes(wanted)) && kept(row.word));
}

/** The round Back of a connect screen, at its top start; `label` names where it goes when that is not the screen before. */
function BackButton({ onBack, label }: { readonly onBack: () => void; readonly label?: string | undefined }) {
  const t = useT();
  return <button type="button" className="relay-add-back col-start-1 grid size-[var(--touch-target)] cursor-pointer place-items-center justify-self-start rounded-pill border border-border bg-transparent p-0 text-text-dim [&>svg]:size-4" aria-label={label ?? t("Back")} onClick={onBack}><ChevronLeft aria-hidden="true" /></button>;
}

/**
 * A connect screen's sheep and title, Back at its start and the account's menu at its end where they apply; `side`: the
 * panel beside My PCs on a wide screen, under the page's own title, so no sheep and a heading one level down; `focus`:
 * counts the times the screen replaced the control that had the focus (Add PC opened it), each moving the focus to its
 * title so a keyboard keeps its place; a resize that only shows it again moves nothing.
 */
function ConnectHead({ title, onBack, backLabel, menu, side = false, focus = 0 }: { readonly title: string; readonly onBack?: (() => void) | undefined; readonly backLabel?: string | undefined; readonly menu?: ReactNode; readonly side?: boolean; readonly focus?: number }) {
  const Title = side ? "h2" : "h1";
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focus > 0) heading.current?.focus(); }, [focus]);
  return (
    <>
      {!side && <SheepMascot screen="header" size={56} />}
      <div className="connect-start-head mb-4 grid grid-cols-[1fr_auto_1fr] items-center">
        {onBack && <BackButton onBack={onBack} label={backLabel} />}
        <Title className={`relay-shell-title connect-start-title col-start-2 m-0 leading-[var(--lh-tight)] font-semibold tracking-[var(--tracking-tight)] wrap-anywhere text-text-strong ${side ? "text-display min-[1024px]:text-lg" : "text-display"}`} ref={heading} tabIndex={-1}>{title}</Title>
        {menu}
      </div>
    </>
  );
}

/** Whether the app's saved entry is the PC it keeps open: the same origin, and the same relay scope there or none. */
function isCurrent(saved: string, current: CurrentPc | null): boolean {
  if (current === null || !("origin" in current)) return false;
  try {
    const url = new URL(saved);
    return url.origin === current.origin && serverIdOfPath(url.pathname) === current.scope;
  } catch { return false; }
}

/**
 * My PCs: every PC this phone can open in one list, the relay's (this phone's pairings, then the account's) and the ones
 * the phone app saved by a Tailscale address, over SSH or at another address, each with the way it connects and, for a
 * relay PC, the word the account or its last check has for it. The PC in use now is marked so instead: `inUse`, the PC
 * whose More opened this (`/#add`), else the one the phone app keeps open while the person chooses another, whose Back
 * goes back to it where the app can; its row does the same. A row opens its PC. Forget is no row's: the ⋮ menu's Forget
 * PCs, there whenever a row can be forgotten here (an SSH PC goes with its keys, from the app's own connect screen),
 * puts Forget on those rows until Done (PcRow). Past eight PCs a search by name, and on a `wide` screen the On and Off
 * chips. `top`: what the screen says above the list (notices, a PC not answering); `empty`: what it says with nothing
 * listed. Add PC (`onAdd`, none beside the panel on a wide screen) stays at the bottom while the list scrolls.
 */
export function MyPcs({ devices, accountPcs = null, knownPcs, accountUnread = false, checked, phone, onForget, onCheckPc, inUse = null, onBack, onAdd, focusAdd = 0, accountMenu = false, top, empty, wide = false, hidden = false }: {
  readonly devices: readonly SavedPc[];
  /** signed in, the account's PCs, which the list adds to this phone's own pairings (relayTabPcs) */
  readonly accountPcs?: readonly MyPc[] | null;
  /** the account unread now: the account's PCs it listed last (relayTabPcs) */
  readonly knownPcs?: readonly KnownPc[] | undefined;
  /** the account's last read failed: no row says on or off by its word (relayTabPcs) */
  readonly accountUnread?: boolean;
  /** what this device's own checks settled of the account's PCs (relayTabPcs) */
  readonly checked?: ReadonlyMap<string, PcStatus> | undefined;
  /** counts the times Add a PC's Back, the control with the focus, came back here: each gives Add PC the focus again */
  readonly focusAdd?: number;
  readonly phone: ReturnType<typeof usePhoneSaved>;
  /** forgets one of this phone's pairings */
  readonly onForget?: ((serverId: string) => void) | undefined;
  readonly onCheckPc?: ((serverId: string, reopen?: boolean) => void) | undefined;
  readonly inUse?: string | null;
  readonly onBack?: (() => void) | undefined;
  readonly onAdd?: (() => void) | undefined;
  /** signed in: the ⋮ menu holds the account's items too (StartScreenAccountMenu) */
  readonly accountMenu?: boolean;
  readonly top?: ReactNode;
  readonly empty?: ReactNode;
  readonly wide?: boolean;
  /** kept mounted but not shown (Add a PC stands in its place on a phone): what it holds survives the switch back */
  readonly hidden?: boolean;
}) {
  const t = useT();
  const open = useAddressOpen("list");
  // what a tap said with no network on this device is over once it is back
  const offline = useOffline();
  const { setError } = open;
  const wasOffline = useRef(offline);
  useEffect(() => {
    if (wasOffline.current && !offline) { setError(null); clearOutcome(); }
    wasOffline.current = offline;
  }, [offline, setError]);
  const [query, setQuery] = useState("");
  const [show, setShow] = useState<PcShow>("all");
  // the PCs that turned this phone away as removed (relayTabPcs), read again once one is forgotten from the list
  const [forgotten, setForgotten] = useState(removedPcs);
  // every removal this device keeps (removedPcs.ts), the front page's own Forget (`hidden`) over it
  const removals = useRemovals();
  const removed: Readonly<Record<string, RemovedPcMark>> = { ...Object.fromEntries(removals.map((removal) => [removal.server_id, "removed" as const])), ...forgotten };
  // an open another page of this browser saw fail is said on its row (relayTabPcs `failed`), drawn again as that changes
  const [, keptChanged] = useState(0);
  useEffect(() => onKeptPcFacts(() => keptChanged((count) => count + 1)), []);
  const current = inUse === null ? phone.current : null;
  /** How an account PC's row opens that is not this phone's own pairing: its page. */
  const accountWay = (pc: RelayTabPc): Pick<PhonePc, "href" | "onLink"> => ({ href: serverScopePath(pc.server_id), onLink: offlineLink(serverScopePath(pc.server_id)) });
  // Forget PCs: the rows this phone can forget have Forget, and the PC in use's asks once more first (`asking`, its key)
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (focusAdd > 0) addButton.current?.focus(); }, [focusAdd]);
  // Done, or the last PC to forget gone, takes the Done button away: Add PC, in its place, takes the focus
  const wasEditing = useRef(false);
  useEffect(() => { if (wasEditing.current && !editing) addButton.current?.focus(); wasEditing.current = editing; }, [editing]);
  // the app keeps a PC open while the person chooses another: Back goes back to it, where the app can (an app built
  // before backToCurrent opens no page while choosing)
  const backToCurrent = onBack === undefined && current !== null && hasNativeMethod(SHELL, "backToCurrent")
    ? () => { open.setError(null); callNative(SHELL, "backToCurrent").catch(open.failed); } : undefined;
  // the PC in use is open already: its row goes back to it as Back does, rather than opening it again
  const goBack = onBack ?? backToCurrent;
  // a relay PC's row says so when the device has no network (followUnlessOffline), instead of going there
  const offlineLink = (href: string) => followUnlessOffline(href, () => open.setError(offlineOpenText(t)));
  const forgetSaved = (pc: PhoneSavedPc) => () => { open.setError(null); callNative(SHELL, "forget", { url: pc.origin }).then(phone.reread, open.failed); };
  // a saved Tailscale PC asks the app first whether Tailscale is on: off, Open Tailscale takes over (TailscaleOff)
  // `other`: a saved way the open offers by name when this one fails or is refused (a row of several)
  const openSaved = (pc: PhoneSavedPc, other: PhoneSavedPc | null = null): void => open.take(new URL(pc.origin), {
    askTailscale: pc.way === "tailscale",
    ...(other === null ? {} : { other: { way: savedWayTag(t, other), host: other.host, run: () => openSaved(other) } }),
  });
  // a saved way, as its own row opens it: the PC the app keeps open goes back to it, any other opens with its checks
  const openOf = (pc: PhoneSavedPc): (() => void) => isCurrent(pc.origin, current) && goBack ? goBack : () => openSaved(pc);
  const otherLine = (pc: PhoneSavedPc): OtherLine => ({ key: pc.origin, way: savedWayTag(t, pc), host: pc.host, open: openOf(pc) });
  const fromPhone = (pc: PhoneSavedPc): PhonePc => ({
    key: pc.origin, serverId: pc.serverId, name: pc.name, way: pc.way, address: pc.host, ...(pc.way === "tailscale" ? { data: { "data-tailnet-pc": pc.origin } } : {}),
    ...(isCurrent(pc.origin, current) ? { word: "in-use" as const } : {}),
    open: openOf(pc),
    forget: pc.way === "ssh" ? undefined : forgetSaved(pc),
    ...(pc.way === "ssh" ? { kept: "ssh" as const } : {}),
  });
  // a PC that removed this phone: Add back goes to its page, which asks to join it again (by the account's key, or a new
  // pairing); the row says Removed until the PC lets this phone in
  const addBack = (pc: RelayTabPc): (() => void) | undefined => pc.display.word !== "removed" ? undefined : () => {
    const href = serverScopePath(pc.server_id);
    let held = false;
    offlineLink(href)({ preventDefault: () => { held = true; } });
    if (!held) window.location.assign(href);
  };
  const relayUsed = (pc: RelayTabPc): boolean => pc.server_id === inUse || (current !== null && "serverId" in current && current.serverId === pc.server_id);
  // this phone's own pairing is forgotten as a pairing, removed or not; an account PC that removed it is hidden from the list
  const forgetRelay = (pc: RelayTabPc): (() => void) | undefined => pc.saved ? (onForget ? () => onForget(pc.server_id) : undefined)
    : pc.display.word === "removed" ? () => { markRemovedPc(pc.server_id, "hidden"); setForgotten(removedPcs()); } : undefined;
  // an account PC this device has no pairing for: nothing here forgets it
  const relayKept = (pc: RelayTabPc): "account" | undefined => pc.saved || pc.display.word === "removed" ? undefined : "account";
  const fromRelay = (pc: RelayTabPc): PhonePc => {
    const used = relayUsed(pc);
    return {
      key: pc.server_id, serverId: pc.server_id, name: pc.name ?? t("Unnamed PC"), way: "relay", ...(used && goBack ? { open: goBack } : accountWay(pc)),
      dot: pc.display.dot, word: used ? "in-use" : pc.display.word, forget: forgetRelay(pc), kept: relayKept(pc), back: used ? undefined : addBack(pc),
      ...(!used && pc.display.actions.recheck && onCheckPc ? { recheck: () => onCheckPc(pc.server_id, pc.display.failure === "pc-unresponsive") } : {}),
    };
  };
  const phoneLine = (pc: PhoneSavedPc): WayLine => ({ key: pc.origin, way: pc.way, address: pc.host, forget: pc.way === "ssh" ? undefined : forgetSaved(pc), kept: pc.way === "ssh" ? "ssh" : undefined, inUse: isCurrent(pc.origin, current) });
  // one PC saved by several ways (onePcRows), on one row with every way's tag. With a relay row it is that row: its name,
  // its word, its tap opened by the relay; the ways saved by an address show themselves there, never name it or state
  // it, and open only from its More ways, a line each that shows the host it opens. With none, the saved way that loaded
  // last opens it, offering another when that fails, and gives its name and address; More ways lists the others. Forget
  // PCs lists the ways, one to a line, each forgotten on its own
  const together = (group: PcGroup): PhonePc => {
    const { relay, phones } = group;
    const by = openWay(group, phone.recent);
    const lines: WayLine[] = [
      ...(relay === undefined ? [] : [{ key: `${relay.server_id} relay`, way: "relay" as const, forget: forgetRelay(relay), kept: relayKept(relay), inUse: relayUsed(relay) }]),
      ...phones.map(phoneLine),
    ];
    const tailnet = phones.find((pc) => pc.way === "tailscale");
    const data = { "data-pc-ways": [...new Set(lines.map((line) => line.way))].join(" "), ...(tailnet ? { "data-tailnet-pc": tailnet.origin } : {}) };
    if (relay !== undefined) {
      return { ...fromRelay(relay), ways: lines, others: phones.map(otherLine), data };
    }
    // the way the app keeps open, where one is: the row's tap goes back to it, so the row shows it and More ways the rest
    const kept = phones.find((pc) => isCurrent(pc.origin, current));
    const shown = kept ?? by ?? phones[0]!;
    const used = kept !== undefined;
    return {
      key: shown.serverId ?? shown.origin, serverId: shown.serverId, name: shown.name, way: shown.way, ways: lines, others: phones.filter((pc) => pc !== shown).map(otherLine), address: shown.host, ...(used ? { word: "in-use" as const } : {}),
      open: used && goBack ? goBack : () => openSaved(shown, otherWay(group, shown)), data,
    };
  };
  const tailscaleFirst = [...phone.pcs.filter((pc) => pc.way === "tailscale"), ...phone.pcs.filter((pc) => pc.way !== "tailscale")];
  const grouped: PhonePc[] = onePcRows(relayTabPcs(devices, accountPcs, removed, checked, { known: knownPcs, unread: accountUnread, failed: keptOpenFailure, removals }), tailscaleFirst).map((group) =>
    group.phones.length === 0 && group.relay ? fromRelay(group.relay) : group.relay === undefined && group.phones.length === 1 ? fromPhone(group.phones[0]!) : together(group));
  const tails = nameTails(grouped.map((pc) => ({ key: pc.key, name: pc.name, serverId: pc.serverId })));
  const rows = grouped.map((pc) => ({ ...pc, name: tailedName(pc.name, tails.get(pc.key)), tail: tails.get(pc.key) }));
  // what Forget PCs can forget here: a row's own Forget, or a line's of a row of several
  const forgets = rows.flatMap((row) => row.ways === undefined ? (row.forget ? [row.key] : []) : row.ways.flatMap((line) => line.forget ? [line.key] : []));
  const forgettable = forgets.length > 0;
  if (editing && !forgettable) setEditing(false);
  if (asking !== null && !forgets.includes(asking)) setAsking(null);
  const stopEditing = (): void => { setEditing(false); setAsking(null); };
  const currentName = rows.find((row) => row.word === "in-use")?.name ?? t("this PC");
  const searchable = rows.length > SEARCH_PAST;
  const shown = searchable ? pcsShown(rows, query, wide ? show : "all") : rows;
  const label: Record<PcShow, string> = { all: t("All"), on: pcWordText("on", t), off: pcWordText("off", t) };
  return (
    <div className="my-pcs flex flex-1 flex-col data-[hidden]:hidden [&[hidden]]:hidden [&>.account-error]:m-0 [&>.account-error]:mb-4 [&>.account-notice]:m-0 [&>.account-notice]:mb-4 [&>.connect-tailscale-off]:m-0 [&>.connect-tailscale-off]:mb-4 [&>.relay-add-opening]:m-0 [&>.relay-add-opening]:mb-4 [&>.relay-shell-copy]:m-0 [&>.relay-shell-copy]:mb-4 [&>.relay-shell-none-online]:m-0 [&>.relay-shell-none-online]:mb-4 [&>.sheep-mascot]:mb-2 [&>.sheep-mascot]:self-center min-[1024px]:[.connect-desk>&]:max-h-full min-[1024px]:[.connect-desk>&]:min-h-0 min-[1024px]:[.connect-desk>&]:overflow-y-auto" data-view="my-pcs" hidden={hidden || undefined}>
      <ConnectHead title={t("Your PCs")} onBack={onBack ?? backToCurrent} backLabel={backToCurrent ? t("Back to {name}", { name: currentName }) : undefined} menu={<StartScreenAccountMenu account={accountMenu} onForgetPcs={forgettable ? () => setEditing(true) : undefined} />} />
      {top}
      {!hidden && <OpenStatus view="list" anyView={!wide} />}
      <OpenError open={open} />
      {phone.sshPort !== null && <p className="account-error" role="alert">{t("Another app on this phone took the address the SSH PC opens on ({address}), so the app did not open it: that app would have answered in its place. Close or uninstall the app you do not know, or restart the phone, then open the PC again.", { address: phone.sshPort })}</p>}
      {searchable && (
        <div className="my-pcs-find mb-3 flex flex-wrap gap-2">
          <input type="search" className="input my-pcs-search min-w-0 flex-auto" aria-label={t("Search PC names")} placeholder={t("Search PC names")} value={query} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setQuery(event.currentTarget.value)} />
          {wide && (
            <div className={segmentedClasses("my-pcs-chips flex-none")} role="group" aria-label={t("Filter PCs")}>
              {(["all", "on", "off"] as const).map((each) => <button key={each} type="button" aria-pressed={show === each} data-show={each} onClick={() => setShow(each)}>{label[each]}</button>)}
            </div>
          )}
        </div>
      )}
      {shown.length > 0 ? <ul className="my-pcs-list m-0 grid flex-none list-none grid-cols-[minmax(0,1fr)_auto] overflow-hidden rounded-md border border-border bg-panel p-0">{shown.map((pc) => <PcRow key={pc.key} pc={pc} editing={editing} asking={asking} onAsk={setAsking} onKeep={() => setAsking(null)} />)}</ul>
        : rows.length > 0 ? <p className="relay-shell-copy my-pcs-none m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty" role="status">{t("No PC matches.")}</p> : empty}
      {editing ? <div className="my-pcs-add sticky bottom-0 mt-auto bg-bg pt-4 pb-[calc(var(--space-4)+env(safe-area-inset-bottom,0px))] [&>.btn]:w-full [&>.btn]:gap-2 [&>.btn>svg]:size-[var(--icon-size)]"><button type="button" className="btn btn-primary" data-action="forget-done" onClick={stopEditing}>{t("Done")}</button></div>
        : onAdd && <div className="my-pcs-add sticky bottom-0 mt-auto bg-bg pt-4 pb-[calc(var(--space-4)+env(safe-area-inset-bottom,0px))] [&>.btn]:w-full [&>.btn]:gap-2 [&>.btn>svg]:size-[var(--icon-size)]"><button ref={addButton} type="button" className="btn btn-primary" data-action="add-pc" onClick={onAdd}><Plus aria-hidden="true" />{t("Add PC")}</button></div>}
    </div>
  );
}

/** Scan a QR code, where the phone app can scan: what it read opens as a typed address would (`open`). */
function ScanWay({ open, failed, disabled = false, onScan }: { readonly open: AddressOpen; readonly failed: (cause: unknown) => void; readonly disabled?: boolean; readonly onScan?: () => void }) {
  const t = useT();
  return <Way icon={QrCode} title={t("Scan a QR code")} sub={t("The QR on the PC's screen")} action="scan-qr" disabled={disabled} onClick={() => { onScan?.(); open.startScan(failed); }} />;
}

function RelayPairingWays({ code, disabled = false }: { readonly code: CodeWays; readonly disabled?: boolean }) {
  const t = useT(), id = useId();
  const open = useAddressOpen("add");
  const [shown, setShown] = useState<"code" | "link" | null>(null);
  const { dismiss } = open;
  useEffect(() => {
    dismiss();
    setShown((field) => field === "link" ? null : field);
  }, [code.closed, dismiss]);
  const toggle = (field: "code" | "link"): void => {
    if (code.state.active) code.cancel();
    dismiss();
    setShown(shown === field ? null : field);
  };
  // the lookup this field started ended (a PC found, or Cancel): the field closes
  const [wasActive, setWasActive] = useState(false);
  if (code.state.active !== wasActive) {
    setWasActive(code.state.active);
    if (!code.state.active && shown === "code") setShown(null);
  }
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!code.state.looking) code.submit((event.currentTarget.elements.namedItem("code") as HTMLInputElement).value);
  };
  return (
    <>
      {canScanQr() && <ScanWay open={open} failed={code.start} disabled={disabled} onScan={() => { if (shown === "link") setShown(null); }} />}
      <button type="button" className="connect-address-link min-h-[var(--touch-target)] self-start cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-sm text-text-dim underline underline-offset-[0.15em] forced-colors:border" data-action="add-code" disabled={disabled} aria-expanded={shown === "code"} onClick={() => toggle("code")}>{t("Pair with a code")}</button>
      {shown === "code" && (
        <form className="relay-shell-code-form mt-3 flex flex-col gap-2" data-code-form="" onSubmit={submit}>
          <label className="relay-shell-field-label block text-start text-sm font-medium text-text-strong" htmlFor={`${id}-code`}>{t("Code from the PC")}</label>
          <input id={`${id}-code`} name="code" className="input relay-shell-code-input h-[var(--touch-target)] min-h-[var(--touch-target)] w-full rounded-md border border-border bg-input px-3 text-center font-mono text-[length:var(--fs-input)] tracking-[var(--tracking-code)] text-text-strong uppercase focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]" placeholder="XXXXX-XXXXX" disabled={disabled} readOnly={code.state.looking} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} maxLength={32} required autoFocus onInput={typePairCode} onCompositionEnd={endPairCodeComposition} />
          {code.state.failure !== null && <p className="account-error" role="alert">{codeFailureText(t, code.state.failure)}</p>}
          <div className="relay-shell-actions mt-5 flex flex-col gap-2 [&_.btn]:h-auto [&_.btn]:min-h-[var(--touch-target)] [&_.btn]:w-full [&_.btn]:min-w-0 [&_.btn]:py-2 [&_.btn]:text-center [&_.btn]:leading-[var(--lh-tight)] [&_.btn]:whitespace-normal [&_.btn]:wrap-anywhere">
            <button type="submit" className="btn btn-primary" disabled={disabled || code.state.looking} aria-busy={code.state.looking || undefined}>{code.state.looking ? t("Looking for the PC…") : t("Pair")}</button>
            {code.state.active && <button type="button" className="btn" onClick={code.cancel}>{t("Cancel")}</button>}
          </div>
        </form>
      )}
      <button type="button" className="connect-address-link min-h-[var(--touch-target)] self-start cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-sm text-text-dim underline underline-offset-[0.15em] forced-colors:border" data-action="add-link" disabled={disabled} aria-expanded={shown === "link" && !disabled} onClick={() => toggle("link")}>{t("Paste pairing link")}</button>
      {shown === "link" && !disabled && <AddressForm kind="pairing-link" label={t("Pairing link")} placeholder="https://…/s/…/#offer=…" submit={t("Connect")} autoFocus />}
      <OpenError open={open} />
    </>
  );
}

/**
 * How the relay tab's code goes on: `start` opens the code screen (a scanner that could not run); `submit` looks up a
 * code typed in the tab's own field, whose lookup (`state`: under way, `looking` now, the `failure` it ended on) shows
 * there until it finds its PC; `cancel` ends it (the connect screen owns it, and ends it too when the person leaves).
 */
export interface CodeWays {
  /** Each Back to My PCs clears the paste field and ends a scan, leaving an unfinished code in place. */
  readonly closed: number;
  readonly start: () => void;
  readonly submit: (code: string) => void;
  readonly cancel: () => void;
  readonly state: { readonly active: boolean; readonly looking: boolean; readonly failure: TypedCodeFailure | null };
}

export function SignedOutRelayPanel({ signIn, signingIn, code }: { readonly signIn: ReactNode; readonly signingIn: boolean; readonly code: CodeWays }) {
  const t = useT();
  return (
    <>
      <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("Reach your PCs from anywhere with your Ovis account")}</p>
      {signIn}
      <p className="relay-shell-first-time mt-4 mb-0 text-center text-md text-text-dim">{t("First time? Your account is made right away.")}</p>
      <RelayPairingWays code={code} disabled={signingIn} />
      <p className="relay-shell-detail mt-3 mb-0 text-xs wrap-anywhere text-text-dim">{t("Tailscale and SSH need no sign-in.")}</p>
    </>
  );
}

export function AccountRelayPanel({ code }: { readonly code: CodeWays }) {
  const t = useT();
  return (
    <>
      <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("Turn on Ovis on the PC and sign in with the same account.")}</p>
      <RelayPairingWays code={code} />
    </>
  );
}

export function AccountlessRelayPanel({ code }: { readonly code: CodeWays }) {
  const t = useT();
  return (
    <>
      <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("On the PC, open Settings → PCs & devices → Add a connection → Ovis relay and scan the QR code.")}</p>
      <RelayPairingWays code={code} />
    </>
  );
}

/**
 * My PCs with no network on this device (useOffline): one line that says so, naming the phone in the phone app, and Try
 * again, which reads what the screen shows once more (as the network coming back does by itself).
 */
export function OfflineLine({ onRetry }: { readonly onRetry: () => void }) {
  const t = useT();
  return (
    <p className="account-error my-pcs-offline" role="alert" data-offline="">
      {hasNativePlugin(SHELL) ? t("This phone is not connected to the internet.") : t("This device is not connected to the internet.")}
      {" "}<button type="button" className="account-link mt-2 inline-flex h-auto min-h-[var(--touch-target)] w-full min-w-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent px-3 py-2 text-center font-[inherit] text-sm leading-[var(--lh-tight)] font-medium whitespace-normal wrap-anywhere tabular-nums text-text-dim underline underline-offset-[0.15em] hover:enabled:text-text-strong disabled:cursor-default disabled:opacity-55 forced-colors:border" onClick={onRetry}>{t("Try again")}</button>
    </p>
  );
}

/**
 * The Tailscale tab: a PC's Tailscale address in one field, and in the phone app its QR scan; with Tailscale off on the
 * phone a tailnet address opens nothing, so one line and Open Tailscale come first (TailscaleOff), the field still under
 * it for an address on the home network. It asks the app while it is on screen (`shown`): as it comes into view and when
 * the app comes back (from Tailscale). An app that cannot tell draws it as on. `status`: the connect screen's open, at
 * the panel's end.
 */
function TailscalePanel({ shown, status }: { readonly shown: boolean; readonly status: ReactNode }) {
  const t = useT();
  const open = useAddressOpen("add");
  const native = hasNativePlugin(SHELL);
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!native || !shown) return;
    let live = true;
    const check = (): void => { void tailscaleOn().then((now) => { if (live) setOn(now); }); };
    check();
    const visible = (): void => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", visible);
    return () => { live = false; document.removeEventListener("visibilitychange", visible); };
  }, [native, shown]);
  return (
    <div className="connect-start-panel flex flex-col gap-3 text-start [&>p]:m-0" data-tab-panel="tailscale">
      {!on && <TailscaleOff />}
      <AddressForm open={open} labelShown label={t("Tailscale address")} placeholder="my-pc.tailnet.ts.net" submit={t("Connect")} />
      {on && <p className="relay-shell-detail mt-3 mb-0 text-xs wrap-anywhere text-text-dim">{t("The phone needs the Tailscale app turned on too.")}</p>}
      {canScanQr() && <ScanWay open={open} failed={open.failed} />}
      {status}
      <OpenError open={open} />
    </div>
  );
}

/**
 * The SSH tab: in the phone app SSH's user@host first, which opens the app's own SSH screen with it filled in
 * (sshHandoff); then Add by address, a text link that opens a field for a PC's https address. `status`: the connect
 * screen's open, at the panel's end.
 */
function SshPanel({ status }: { readonly status: ReactNode }) {
  const t = useT();
  const open = useAddressOpen("add");
  const ssh = sshHandoff();
  const [byAddress, setByAddress] = useState(false);
  return (
    <div className="connect-start-panel flex flex-col gap-3 text-start [&>p]:m-0" data-tab-panel="ssh">
      {ssh && <AddressForm open={open} labelShown kind="ssh" label="SSH" placeholder="user@host" submit={t("Connect")} />}
      <button type="button" className="connect-address-link min-h-[var(--touch-target)] self-start cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-sm text-text-dim underline underline-offset-[0.15em] forced-colors:border" aria-expanded={byAddress} onClick={() => { open.setError(null); setByAddress((shown) => !shown); }}>{t("Add by address")}</button>
      {byAddress && <AddressForm open={open} labelShown label={t("PC address")} placeholder="https://my-pc.example.com" submit={t("Connect")} autoFocus />}
      {status}
      <OpenError open={open} />
    </div>
  );
}

/**
 * Add a PC: the desktop's Add a connection tabs in its order, the Ovis relay chosen, holding only the ways to add or
 * open a PC, no list; on a wide screen always open beside My PCs. `relay`: that tab's way in (signed out its sign-in, signed in what to do on the PC); `title`:
 * Connect a PC where this is the front page, Add PC behind My PCs (`onBack`). A browser cannot see the tailnet or reach
 * SSH, so Tailscale and SSH each take a PC's address (RelayAddPc's AddressForm, which opens that PC's own Ovis); the
 * phone app adds what it knows.
 */
export function AddPcTabs({ title, relay, way, onWay, away, notice, onBack, layout = "page", focus = 0, hidden = false }: {
  readonly title: string; readonly relay: ReactNode; readonly onBack?: (() => void) | undefined;
  /** the chosen tab, which the connect screen keeps (leaving the relay tab ends a code it looks up) */
  readonly way: ConnectWay; readonly onWay: (way: ConnectWay) => void;
  /** what the relay tab says that stays in view on the other tabs: a sign-in that ended */
  readonly away?: ReactNode;
  /** what the front page says under its title on every tab: a browser that cleared what was saved here */
  readonly notice?: ReactNode;
  /** `front`: the front page itself (a centred card on a wide screen); `side`: the panel beside My PCs on a wide screen */
  readonly layout?: "page" | "front" | "side";
  /** counts the times My PCs' Add PC opened this: each moves the focus to its title (ConnectHead) */
  readonly focus?: number;
  /** kept mounted but not shown (My PCs stands in its place on a phone): its tab and what is typed survive the switch */
  readonly hidden?: boolean;
}) {
  const t = useT();
  const label: Record<ConnectWay, string> = { relay: t("Ovis relay"), tailscale: "Tailscale", ssh: "SSH" };
  // in the pane on screen only; beside My PCs, why an open started there did not go is said there, on its own here
  const status = hidden ? null : <OpenStatus view="add" anyView={layout !== "side"} />;
  const cardLayout = layout === "page" ? "" : ` connect-add-${layout} min-[1024px]:rounded-md min-[1024px]:border min-[1024px]:border-border min-[1024px]:bg-panel min-[1024px]:p-5 ${layout === "side" ? "min-[1024px]:[.connect-desk>&]:max-h-full min-[1024px]:[.connect-desk>&]:min-h-0 min-[1024px]:[.connect-desk>&]:overflow-y-auto" : ""}`;
  return (
    <div className={`connect-add flex flex-col [&[hidden]]:hidden [&>.sheep-mascot]:mb-2 [&>.sheep-mascot]:self-center ${cardLayout}`} data-view="add-pc" hidden={hidden || undefined}>
      <ConnectHead title={title} onBack={onBack} side={layout === "side"} focus={focus} />
      {notice}
      <div className={segmentedClasses("connect-start-tabs mb-5 self-stretch [&>button]:flex-1", { display: "flex" })} role="group" aria-label={t("How to connect")}>
        {CONNECT_WAYS.map((each) => <button key={each} type="button" aria-pressed={way === each} data-tab={each} onClick={() => onWay(each)}>{label[each]}</button>)}
      </div>
      {way !== "relay" && away}
      {way === "relay" && <div className="connect-start-panel flex flex-col gap-3 text-start [&>p]:m-0" data-tab-panel="relay">{relay}{status}</div>}
      {way === "tailscale" && <TailscalePanel shown={!hidden} status={status} />}
      {way === "ssh" && <SshPanel status={status} />}
    </div>
  );
}
