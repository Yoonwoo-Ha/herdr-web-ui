import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { SERVER_ID_PATTERN } from "../../../../packages/protocol/relay-id.ts";
import { isWindowPc, pcServerId, windowPcId, type Machine } from "../../../../packages/protocol/machines.ts";
import { usePageAccountCheck, type ListedAccountPc, type AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { useBrowserTrees } from "../lib/account/browserPcs.ts";
import { useLiveAnswers } from "../lib/account/liveAnswers.ts";
import { useDesktopKeyPcs, type DesktopKeyPcs } from "../lib/account/desktopPcs.ts";
import { currentOtherPcs, otherPcId, otherPcServer, useAccountOtherPcs, useAccountPcsSettled, useOtherPcFailures, type AccountOtherPc, type OtherPcs } from "../lib/relay/otherPcs.ts";
import { accountRowFacts, pcRow, sameMachine, type PcRow, type PcRowFacts } from "../lib/relay/pcRow.ts";
import { connectedPcSessions, machineOnline, pcSession, sshRouteUp } from "../lib/relay/pcSession.ts";
import { forgetAnswer, forgetOpenFailure, keepOpenFailure, keptOpenFailure, onKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { NO_ROSTER_MS } from "../lib/relay/pcHub.ts";
import type { PcOpenReason } from "../lib/relay/pcOpenability.ts";
import { clearPcRemoved, pcRemoval, useRemovals } from "../lib/relay/removedPcs.ts";
import { reportRead, useReachedPcs } from "../lib/relay/pcLinksReach.ts";
import { usePcLinks, type Target } from "../lib/relay/pcLinks.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { serverIdOfPath, serverScopePath, shellMode } from "../lib/shellMode.ts";
import { otherPcRows, rowReach, useShellPcs, type ShellPcsView } from "./ShellPcs.tsx";
import { useT } from "../lib/i18n.ts";
import { useUnreached } from "../lib/headerConnection.ts";
import { getTransport } from "../lib/transport.ts";
import { fetchMachines, fetchSession } from "../lib/api.ts";
import type { AccountPcState } from "@ovis/sdk/host";
import { snapshotTimeoutMs } from "../lib/snapshot.ts";
import type { HerdrSocket } from "../lib/ws.ts";

interface PageFacts extends Pick<ShellPcsView, "status" | "accountOff" | "recheck"> {
  readonly relayPage: boolean;
  readonly ownPc: string | null;
  readonly reopenOwn: boolean;
  readonly desktop?: DesktopKeyPcs | undefined;
  readonly others: OtherPcs | null;
  readonly account: readonly AccountOtherPc[];
  readonly hosted: ShellPcsView;
  readonly failures: ReadonlyMap<string, RelayFailure>;
  readonly reasons: ReadonlyMap<string, PcOpenReason>;
  /** what the page's account check found of each account PC, for the key and relay the account lists now (pcRow `accountAnswer`) */
  readonly accountAnswers: ReadonlyMap<string, AccountPcState>;
  /** a device that only watches: it may read why a PC failed, and is offered no retry of it anywhere */
  readonly watching: boolean;
  /** whether this page checks and opens the PC `serverId` itself (its lists' PCs): its check and its Check again are the page's */
  readonly owns: (serverId: string) => boolean;
  /** removed here or by the PC (removedPcs): every row of it says Removed, until the removal ends */
  readonly removed: (serverId: string) => boolean;
  /** a removal the account service said of this window's own sign-in, not of one PC: its rows give that reason */
  readonly removedBy: (serverId: string) => "account" | undefined;
  /**
   * a removed PC's one way back, its rows' Add back: on the desktop, a PC removed here, which ends the removal; on the
   * hosted page, a PC that removed this device, whose own page asks to join it again (the removal ends once it lets this
   * device in)
   */
  readonly addBack: (serverId: string) => (() => void) | undefined;
  /** the PCs another PC of the account reaches live now (pcLinksReach): every row of one reads it (pcRow `reached`) */
  readonly reached: ReadonlySet<string>;
  /** this page's carrier to its host is lost: the host's roster is what it last said, no live route (sshRouteUp) */
  readonly carrierLost: boolean;
}
export interface PageAccountRow {
  readonly pc: ListedAccountPc;
  readonly row: ReturnType<typeof pagePcRow>;
}
interface PagePcsView extends PageFacts, ReturnType<typeof usePageAccountCheck> {
  readonly ownSession?: ReturnType<typeof pcSession> | undefined;
  readonly ownId: string | null;
  readonly refreshOwnId: (reset?: boolean) => void;
  readonly accountPcs: readonly PageAccountRow[];
  readonly directoryRows: ReadonlyMap<string, PageAccountRow>;
  /** a surface showing other PCs' state is on screen until the returned call (usePagePcDemand) */
  readonly addDemand: () => () => void;
}
export interface PageAccountRoster {
  readonly machines: readonly Machine[];
  readonly onAdded: (machine: Machine) => void;
}
const empty: ShellPcsView = { pcs: [], status: new Map(), found: new Map(), accountOff: new Set(), recheck: () => {} };
const PageContext = createContext<PagePcsView>({ ...empty, ownId: null, refreshOwnId: () => {}, accountPcs: [], directoryRows: new Map(), accountCheck: null, refreshAccount: () => {}, addDemand: () => () => {}, relayPage: false, ownPc: null, reopenOwn: false, hosted: empty, others: null, account: [], failures: new Map(), reasons: new Map(), accountAnswers: new Map(), watching: false, owns: () => false, removed: () => false, removedBy: () => undefined, addBack: () => undefined, reached: new Set(), carrierLost: false });
function liveWatchRoute(machine: Pick<Machine, "id" | "state"> & Partial<Pick<Machine, "kind" | "view_only">>, carrierLost: boolean): boolean {
  return !carrierLost && machine.kind === "relay" && machine.view_only === true && machineOnline(machine) && otherPcServer(machine.id) === null && !isWindowPc(machine.id);
}

const NO_ROWS: readonly Machine[] = [];
const noSubscription = () => () => {};

/** The PC page's existing owners. Settings and the sidebar share one sweep and retry the session that actually failed. */
export function PagePcs({ browserDrive = false, machines = NO_ROWS, onAdded = () => {}, desktop: supplied, desktopMode, desktopAccountVisible = true, shown, watching = false, accountSource, carrierLost = false, terminal, children }: Partial<PageAccountRoster> & { browserDrive?: boolean; desktop?: DesktopKeyPcs | undefined; desktopMode?: boolean | "links" | undefined; desktopAccountVisible?: boolean | undefined; shown: boolean; watching?: boolean; accountSource?: AccountPcsSource | undefined; carrierLost?: boolean; terminal?: HerdrSocket | undefined; children: ReactNode }) {
  const [ownPc] = useState(() => shellMode() === "relay" ? serverIdOfPath(window.location.pathname) : null);
  const relayPage = ownPc !== null;
  const subscribe = useCallback((changed: () => void) => relayPage && terminal ? terminal.on((message) => {
    if (message.type === "snapshot" || message.type === "error") changed();
  }) : noSubscription(), [relayPage, terminal]);
  const snapshotFailed = useSyncExternalStore(subscribe, () => relayPage && terminal?.snapshotFailed === true);
  const ownSession = usePagePcWorking(machines, carrierLost, ownPc, snapshotFailed);
  const reopenOwn = relayPage && carrierLost && getTransport().reconnectNow !== undefined;
  const unreached = useUnreached();
  const reached = useReachedPcs();
  const [others] = useState(currentOtherPcs);
  const browser = !relayPage && desktopMode === undefined && browserDrive ? others : null;
  const [surfaces, setSurfaces] = useState(0);
  const addDemand = useCallback(() => {
    setSurfaces(n => n + 1);
    return () => setSurfaces(n => n - 1);
  }, []);
  const listShown = shown || surfaces > 0;
  const keyed = useDesktopKeyPcs(desktopMode ?? false, listShown, undefined, machines);
  const chosen = desktopMode === undefined ? supplied : keyed;
  // a signed-out window hides the account's rows, except those of a sign-in the service said was removed: they say so
  const desktop = desktopAccountVisible || chosen?.removedSignIn !== undefined ? chosen : undefined;
  const account = useAccountOtherPcs(relayPage ? others : null, listShown);
  const settled = useAccountPcsSettled(others);
  const hosted = useShellPcs(relayPage, listShown, undefined, settled ? account : null);
  const hostedFailures = useOtherPcFailures(others);
  const kept = useKeptOpenFailures(others, [...hosted.pcs.map((pc) => pc.server_id), ...account.map((pc) => pc.server_id)], hostedFailures);
  const failures = new Map([...kept, ...(desktop?.failures ?? []), ...hostedFailures]);
  if (ownPc !== null && carrierLost) failures.set(ownPc, unreached === "pc" ? "pc-offline" : "relay-unreachable");
  const reasons = new Map(account.flatMap(pc => pc.reason === undefined ? [] : [[pc.server_id, pc.reason] as const]));
  const { accountCheck: checkedAccount, refreshAccount } = usePageAccountCheck(machines, onAdded, watching, accountSource, browser !== null);
  const accountCheck = desktopAccountVisible ? checkedAccount : null;
  const recheck = (id: string) => {
    if (id === ownPc && reopenOwn) { getTransport().reconnectNow?.(); return; }
    if (id === ownPc && terminal?.snapshotFailed) {
      void terminal.retrySnapshot(() => fetchSession()).catch(() => { /* herdr still cannot give a snapshot; keep the failure */ });
      return;
    }
    if (!hostedFailures.has(id) && desktop && (desktop.failures.has(id) || desktop.pcs.some(pc => pc.server_id === id))) { desktop.recheck(id); return; }
    others?.retry(id);
    if (browser) {
      if (browser.rows().some(row => row.id === otherPcId(id))) browser.setFolded(otherPcId(id), false);
      else refreshAccount();
      return;
    }
    hosted.recheck(id);
  };
  const owns = (id: string) => (browser !== null && accountCheck?.pcs.directory.some(pc => pc.server_id === id)) || id === ownPc || failures.has(id) || desktop?.pcs.some(pc => pc.server_id === id) === true || hosted.pcs.some(pc => pc.server_id === id);
  const removals = useRemovals();
  const accountKeyRemoved = (id: string) => desktop?.removedSignIn !== undefined &&
    (desktop.pcs.some(pc => pc.server_id === id) || machines.some(m => isWindowPc(m.id) && (m.relay?.server_id ?? m.server_id) === id));
  const browserAccount = browser ? accountCheck?.account : undefined;
  const removed = (id: string) => accountKeyRemoved(id) || pcRemoval(removals, id, desktop?.account ?? browserAccount) !== undefined;
  const removedBy = (id: string): "account" | undefined => accountKeyRemoved(id) ? "account" : undefined;
  const addBack = (id: string): (() => void) | undefined => {
    if (watching || accountKeyRemoved(id)) return undefined;
    if (browserAccount && pcRemoval(removals, id, browserAccount)) return () => clearPcRemoved(id);
    if (desktop !== undefined) return removals.some((entry) => entry.server_id === id && entry.why === "here" && entry.account === desktop.account) ? () => desktop.restore(id) : undefined;
    return relayPage && pcRemoval(removals, id, null)?.why === "revoked" ? () => window.location.assign(serverScopePath(id)) : undefined;
  };
  useSessionLossCheck(relayPage ? others : null, hosted.recheck);
  const status = new Map([...(desktop?.status ?? []), ...hosted.status]);
  if (ownPc !== null && carrierLost && unreached === "relay") status.set(ownPc, { kind: "offline", reason: "relay" });
  const facts = { desktop, relayPage, ownPc, reopenOwn, others, account, hosted, failures, reasons, recheck, watching, owns, removed, removedBy, addBack, reached, carrierLost,
    status, accountOff: new Set([...(desktop?.accountOff ?? []), ...hosted.accountOff]) };
  const rosterId = machines.find(machine => machine.kind === "local")?.server_id ?? null;
  // The relay identity can change before the live roster catches up. All surfaces use Settings' fresh read.
  const [fresh, setFresh] = useState<{ rosterId: string | null; id: string | null }>();
  const lastRead = useRef(0);
  const refreshOwnId = useCallback((reset = false) => {
    const read = ++lastRead.current;
    if (reset) setFresh({ rosterId, id: null });
    void fetchMachines().then(rows => {
      const id = rows.find(machine => machine.kind === "local")?.server_id;
      if (read === lastRead.current && id) setFresh({ rosterId, id });
    }, () => { /* no new identity is known */ });
  }, [rosterId]);
  const ownId = fresh?.rosterId === rosterId ? fresh.id : rosterId;
  useBrowserTrees(browser, accountCheck, machines, ownId, removals, listShown, refreshAccount);
  // A roster group or a link row already speaks for that PC. Only the rest need an account row on any surface.
  const self = new Set([ownId, rosterId, relayPage ? serverIdOfPath(window.location.pathname) : null]);
  const listed = new Set([...machines.flatMap(machine => [machine.server_id, machine.relay?.server_id]),
    ...pageLinks(facts, machines).map(pc => pc.server_id)]);
  const live = connectedPcSessions(machines, carrierLost);
  // Include a saved watch connection when it is still up after the browser's own open failed.
  const hostRoutes = new Set(machines.flatMap(machine => {
    const id = pcServerId(machine);
    return id && (sshRouteUp(machine, carrierLost) || liveWatchRoute(machine, carrierLost)) ? [id] : [];
  }));
  const checking = new Map(accountCheck?.pcs.pcs?.map(pc => [pc.server_id, pc]));
  // A reread makes new objects, but a changed key or relay must earn its own check.
  const checkedNow = (pc: ListedAccountPc) => {
    const target = checking.get(pc.server_id);
    return accountCheck?.joined === true && "server_public_key" in pc && target?.server_public_key === pc.server_public_key && target.relay === pc.relay;
  };
  // what the account check says of each PC it checked with the key and relay listed now; undefined while it is asking
  const checked = new Map(accountCheck?.pcs.directory.flatMap(pc => checkedNow(pc) ? [[pc.server_id, accountCheck.pcs.stateOf(pc.server_id)] as const] : []));
  // the first-check gap: a PC that took its place but never checked in, and that the account does not call off
  const gapOf = (pc: ListedAccountPc) => "last_seen_at" in pc && pc.last_seen_at === null && !pc.offline;
  const accountAnswers = useLiveAnswers(new Map(accountCheck?.pcs.directory.flatMap(pc => {
    const answer = checked.has(pc.server_id) ? accountCheck.pcs.answerOf(pc.server_id) : undefined;
    return answer !== undefined && gapOf(pc) ? [[pc.server_id, answer] as const] : [];
  })));
  const page = { ...facts, accountAnswers };
  const directory = accountCheck?.pcs.directory.filter(pc => ownId !== null && !self.has(pc.server_id)).map(pc => {
    const canAdd = !listed.has(pc.server_id);
    const session = live.get(pc.server_id);
    return { pc, row: pagePcRow(page, pc.server_id, {
      ...(session && { session }),
      ...(hostRoutes.has(pc.server_id) ? { otherRouteUp: true } : {}),
      // a PC that never checked in has the account's answer only while it stands (accountAnswers, which lapses as the
      // list's does), so this row, which the map and every route of the PC read, says what the list says after that;
      // a check still asking, or this page adding that PC now, is not a lapsed answer
      ...(checked.has(pc.server_id) && (checked.get(pc.server_id) === undefined || accountCheck.pcs.pairing?.server_id === pc.server_id
        || !gapOf(pc) || accountAnswers.has(pc.server_id))
        ? { accountCheck: { state: checked.get(pc.server_id), adding: canAdd && accountCheck.pcs.pairing?.server_id === pc.server_id }, canAdd }
        : "last_seen_at" in pc ? { pc, ...(checked.has(pc.server_id) ? { canAdd } : {}) } : {}),
    }) };
  }) ?? [];
  const directoryRows = new Map(directory.map(entry => [entry.pc.server_id, entry]));
  const accountPcs = directory.filter(({ pc }) => !listed.has(pc.server_id));
  return <PageContext.Provider value={{ ...page, ownId, ownSession, refreshOwnId, accountPcs, directoryRows, accountCheck, refreshAccount, addDemand }}>
    {/* read while any surface shows other PCs' state (the header's PC switch too), and the reader asks for nothing itself */}
    <PageLinksReader shown={listShown} machines={machines} />{children}
  </PageContext.Provider>;
}

/**
 * The opens another page of this browser saw fail (keptPcFacts), for the PCs this page lists and has no session to (a
 * folded tree, a link row): what their rows say until this page opens them itself. A PC this page has a session to, or
 * a failure of its own for, says only that.
 */
function useKeptOpenFailures(others: OtherPcs | null, ids: readonly string[], own: ReadonlyMap<string, RelayFailure>): ReadonlyMap<string, RelayFailure> {
  const rows = useSyncExternalStore(others?.subscribe ?? noSubscription, others?.rows ?? (() => NO_ROWS));
  const [, changed] = useState(0);
  useEffect(() => onKeptPcFacts(() => changed((count) => count + 1)), []);
  if (others === null) return NO_FAILURES;
  const kept = new Map<string, RelayFailure>();
  for (const serverId of new Set([...ids, ...rows.flatMap((machine) => otherPcServer(machine.id) ?? [])])) {
    if (own.has(serverId)) continue;
    const row = rows.find((machine) => otherPcServer(machine.id) === serverId);
    if (row !== undefined && !pcSession(row).resting) continue;
    const reason = keptOpenFailure(serverId);
    if (reason !== undefined) kept.set(serverId, reason);
  }
  return kept;
}
const NO_FAILURES: ReadonlyMap<string, RelayFailure> = new Map();

/**
 * A tree whose session to its PC was up and is lost: the page checks that PC at once instead of at its next sweep, so a PC
 * that went off reads Off within one check (a session only says it is trying again). Hosted page only: the desktop
 * window's server words its own lost sessions from the relay's answer.
 */
function useSessionLossCheck(others: OtherPcs | null, check: (serverId: string) => void): void {
  const rows = useSyncExternalStore(others?.subscribe ?? noSubscription, others?.rows ?? (() => NO_ROWS));
  const up = useRef(new Set<string>());
  const checkNow = useRef(check);
  checkNow.current = check;
  useEffect(() => {
    const now = new Set<string>();
    for (const row of rows) {
      const serverId = otherPcServer(row.id);
      if (serverId === null) continue;
      const word = pcRow({ session: pcSession(row) }).word;
      if (word === "on") now.add(serverId);
      else if (up.current.has(serverId) && word === "reconnecting") checkNow.current(serverId);
    }
    up.current = now;
  }, [rows]);
}

export const usePagePcs = () => useContext(PageContext);

/** A code sign-in cannot register a browser key. Send only the verified PC id to the configured Ovis app. */
export function hostedPcHref(page: PagePcsView, id: string | undefined): string | undefined {
  const app = page.accountCheck?.hostedApp;
  if (!app || !id || !SERVER_ID_PATTERN.test(id) || page.watching || page.removed(id)) return undefined;
  const pc = page.directoryRows.get(id)?.pc;
  if (!pc || !("joined" in pc) || !pc.joined || !pc.join) return undefined;
  return app + serverScopePath(id);
}

/** Register a surface only while its PC state is visible (several menus or a map may coexist). */
export function usePagePcDemand(shown: boolean): void {
  const { addDemand } = usePagePcs();
  useEffect(() => { if (shown) return addDemand(); }, [shown, addDemand]);
}


/**
 * What the page of a PC sees of that PC, for every list of this browser (keptPcFacts): working here (its own roster came,
 * its herdr connected), an open another page saw fail is over; failing here (its herdr hung or away) for as long as an open
 * waits for a roster (NO_ROSTER_MS), it is a failed open, as a tree of it on another page would have found. A session that
 * is only reconnecting says neither.
 */
export function usePagePcWorking(machines: readonly (Pick<Machine, "id" | "state"> & Partial<Pick<Machine, "error">>)[], carrierLost = false, serverId = shellMode() === "relay" ? serverIdOfPath(window.location.pathname) : null, snapshotFailed = false) {
  const own = machines.find((machine) => machine.id === "local");
  const session = own && pcSession(own);
  // The snapshot RPC's deadline (apps/host/herdr/client.ts) is time the PC already waited.
  // A refused socket during a restart supplies no such evidence.
  const waiting = serverId !== null && !carrierLost && !snapshotFailed && session?.errorState === true && snapshotTimeoutMs(own?.error) < NO_ROSTER_MS;
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!waiting) { setElapsed(false); return; }
    const timer = setTimeout(() => setElapsed(true), NO_ROSTER_MS);
    return () => clearTimeout(timer);
  }, [waiting, serverId]);
  const shown = snapshotFailed ? pcSession({ id: "local", state: "error" })
    : waiting && !elapsed ? pcSession({ id: "local", state: "reconnecting" }) : session;
  const word = shown && pcRow({ session: shown }).word;
  // the page's own connection to its PC is lost: an answer kept of it is no longer what this browser knows (a PC that died
  // reads Unknown or Checking until a check says, never On)
  useEffect(() => {
    if (carrierLost && serverId !== null) forgetAnswer(serverId);
  }, [carrierLost, serverId]);
  useLayoutEffect(() => {
    if (serverId === null || carrierLost) return;
    if (word === "on") forgetOpenFailure(serverId);
    if (word === "failed") keepOpenFailure(serverId, "pc-unresponsive");
  }, [word, serverId, carrierLost]);
  return shown;
}

/**
 * "Remove PC…" of a PC the desktop window opened by the account key, once the server dropped it: kept as removed here,
 * so the window does not open it again, after a restart or an update either (removedPcs; within one signs stream the
 * window does not offer a PC it opened again). Any other PC's removal is the server's own record.
 */
export function keepRemovedHere(desktop: DesktopKeyPcs | undefined, machine: Pick<Machine, "id" | "relay" | "server_id">): void {
  const serverId = machine.relay?.server_id ?? machine.server_id;
  if (desktop !== undefined && isWindowPc(machine.id) && serverId) desktop.remove(serverId);
}

/**
 * A PC this page checks and opens itself (`owns`) reads this page's check of it and its failed open, and its Check again
 * is the page's (desktop: the window's check and open; hosted: the tree offered again and a check). Any other row says
 * only what its own facts say.
 */
export function usePagePcRow() {
  const page = usePagePcs();
  return (id: string | undefined, given: PcRowFacts) => pagePcRow(page, id, given);
}

/** The page's own terminal reads the same word and has the same retry as its row, even before a roster arrives. */
export function useOwnPcRow(machineId: string) {
  const page = usePagePcs();
  return machineId === "local" && page.ownPc !== null
    ? pagePcRow(page, page.ownPc, page.ownSession ? { session: page.ownSession } : {}) : null;
}

function pagePcRow(page: PageFacts, id: string | undefined, given: PcRowFacts): PcRow & { retryOpen?: () => void; addBack?: () => void } {
  const answered = id === undefined ? given : { accountAnswer: page.accountAnswers.get(id), ...given };
  const marked = id !== undefined && page.reached.has(id) ? { ...answered, reached: true } : answered;
  const facts = marked.removed === undefined && id !== undefined && page.removed(id) ? { ...marked, removed: true, removedBy: page.removedBy(id) } : marked;
  const addBack = facts.removed === true && id !== undefined ? page.addBack(id) : undefined;
  if (addBack !== undefined) return { ...pcRow(facts), addBack };
  if (id === undefined || !page.owns(id)) return pcRow(facts);
  const failure = page.failures.get(id);
  const own = id === page.ownPc;
  const reason = own ? undefined : page.reasons.get(id);
  // Another tree is opened anew; the page's own PC gets a check unless its carrier is lost.
  const retrySession = own || page.others?.rows().some((row) => otherPcServer(row.id) === id) === true;
  const canRecheck = !page.watching && (facts.canRecheck ?? true);
  const row = pcRow({ ...facts, probe: page.status.get(id) ?? facts.probe, ...(failure === undefined ? {} : { openReason: reason, failure }), canRecheck, retrySession });
  return reason === undefined && row.actions.recheck ? { ...row, retryOpen: () => page.recheck(id) } : row;
}

/**
 * The row of a PC of the roster, as every place that shows one says it (Settings' list, the tree, the header's switch, the
 * map): its session, and this page's check and failed open of it (usePagePcRow). `facts`: what one place adds, such as
 * whether its Check again may ask. A registration of a PC of the account (SSH, address, a relay tree, one an older PC
 * forwards) is that PC: its word and dot are the account row's, its own session a detail of its route (sameMachine).
 */
export function useMachineRow() {
  const page = usePagePcs();
  const pageRow = usePagePcRow();
  return (machine: Parameters<typeof pcSession>[0] & Pick<Machine, "id" | "relay" | "server_id">, facts: Omit<PcRowFacts, "session"> = {}) => {
    const id = (machine.id === "local" ? page.ownPc : null) ?? machine.relay?.server_id ?? machine.server_id;
    const session = (machine.id === "local" ? page.ownSession : undefined) ?? pcSession(machine);
    const listed = id === undefined ? undefined : page.account.find(pc => pc.server_id === id);
    const own = pageRow(id, {
      session,
      accountFallback: page.desktop?.fallbackFor(machine.id),
      // a folded tree, or a PC the account lists, knows the account's word on it exactly as its link row does (rowReach);
      // an open session's word is its own
      ...(id !== undefined && (session.resting || listed !== undefined) ? { pc: accountRowFacts(page.accountOff, listed ?? { server_id: id }) } : {}),
      // a removal is this device's own way to the PC: a tree another PC's server holds to it is that server's connection
      ...(otherPcServer(machine.id) === null && !isWindowPc(machine.id) ? { removed: false } : {}),
      // its own session up over SSH or an address is another route than a relay open the page kept a failure of
      ...(sshRouteUp(machine, page.carrierLost) || liveWatchRoute(machine, page.carrierLost) ? { otherRouteUp: true } : {}),
      ...facts,
    });
    // this PC itself is the one machine no account row speaks for here; a PC no account row lists that another PC reaches
    // live now is present all the same (a removal of it here still words it), this route's own word a detail of it
    return machine.id === "local" || id === undefined ? own
      : sameMachine(own, page.directoryRows.get(id)?.row ?? (page.reached.has(id) && own.word !== "removed" ? pcRow({ reached: true }) : undefined));
  };
}

function pageLinks(page: Pick<PageFacts, "hosted" | "desktop">, listed: readonly Pick<Machine, "server_id" | "relay" | "view_only">[]) {
  return otherPcRows(page.hosted.pcs, page.desktop?.pcs ?? [], listed, serverIdOfPath(window.location.pathname));
}

/**
 * The other PCs this page opens itself that no PC of `listed` stands for: the sidebar's link rows (otherPcRows), each
 * with the row every list says of it (rowReach: this page's check, why it could not open it). The sidebar and the map
 * draw these.
 */
export function useLinkPcs(listed: readonly Pick<Machine, "server_id" | "relay" | "view_only">[]) {
  const page = usePagePcs();
  const view = {
    pcs: pageLinks(page, listed),
    status: page.status, accountOff: page.accountOff, accountAnswers: page.accountAnswers, recheck: page.recheck, removed: page.removed, removedBy: page.removedBy, addBack: page.addBack, awaitingRegistration: page.desktop?.awaitingRegistration, reached: page.reached,
    accountRowOf: (serverId: string) => page.directoryRows.get(serverId)?.row,
  };
  const byId = new Map(view.pcs.map(pc => [pc.server_id, pc]));
  return { ...view, rowOf: (serverId: string): PcRow => rowReach(view, byId.get(serverId) ?? { server_id: serverId }, page.failures.get(serverId), page.reasons.get(serverId)) };
}

export function CheckOpenAgain({ retry }: { retry: (() => void) | undefined }) {
  const t = useT();
  return retry ? <button type="button" className="btn shell-pc-check min-h-[var(--touch-target)] px-3 text-sm" onClick={retry}>{t("Check again")}</button> : null;
}

/** A removed PC's one way back (PagePcs.addBack): the window opens it again, or its page asks to join it again. */
export function AddBack({ run }: { run: (() => void) | undefined }) {
  const t = useT();
  return run ? <button type="button" className="btn shell-pc-check min-h-[var(--touch-target)] px-3 text-sm" onClick={run}>{t("Add back")}</button> : null;
}

/**
 * The one reader of a page (PagePcs mounts it, reading while any surface shows other PCs' state): every On PC's answer
 * over the sessions this page already has, one request per PC a minute, which the list, the sidebar and the map all read (reached, usePageLinksRead).
 */
export function PageLinksReader({ shown, machines }: { readonly shown: boolean; readonly machines: readonly Machine[] }) {
  const read = useMapPcLinks(shown, machines, null);
  useEffect(() => { reportRead(read); }, [read]);
  useEffect(() => () => reportRead(null), []);
  return null;
}

/**
 * The map supplies its roster and this device's pcLinksDeviceKey. Only the viewing device's own sessions are read. The
 * map's own PC is not read: its roster is its answer (orbitInventory projects it with pcLinks, as its server would).
 */
export function useMapPcLinks(shown: boolean, machines: readonly Machine[], selfDeviceKey: string | null) {
  const page = usePagePcs(), rowOf = useMachineRow(), links = useLinkPcs(machines);
  const own = page.ownPc ?? page.ownId;
  const ids = new Set([...page.account, ...(page.desktop?.pcs ?? []), ...(page.accountCheck?.pcs.directory ?? [])].map(pc => pc.server_id));
  ids.delete(own ?? "");
  const targets: Target[] = [];
  for (const id of ids) {
    const machineId = page.others ? otherPcId(id) : windowPcId(id);
    const machine = machines.find(m => m.id === machineId);
    const listed = machine ?? machines.find(m => pcServerId(m) === id);
    const row = listed ? rowOf(listed) : page.accountPcs.find(item => item.pc.server_id === id)?.row ?? links.rowOf(id);
    targets.push({ server_id: id, word: row.word, machineId: machine ? machineId : null });
  }
  return usePcLinks(shown, targets, selfDeviceKey);
}
