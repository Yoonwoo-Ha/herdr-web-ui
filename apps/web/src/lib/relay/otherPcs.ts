/**
 * The current device's other PCs as trees in its sidebar (docs/guide.md, "The account's other PCs"): the page
 * opens one relay session of its own to each PC this device is paired with whose row is unfolded, with the key it holds
 * for that PC, and lists that PC's own workspaces under its row as it lists its own PC's. Nothing goes through the PC
 * whose page this is: its requests, sockets and event stream go straight to that PC (routedTransport).
 *
 * What that costs is held down: only an unfolded PC (or the one whose pane is shown) is connected, at most
 * MAX_OPEN at once (unfolding one more folds the one unfolded longest ago), a folded PC's session ends FOLD_CLOSE_MS
 * after it was folded. On a brief app switch a healthy relay can stay connected for HIDDEN_CLOSE_MS.
 * Nothing opens while the page is hidden.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { HerdrIdentity, Machine, MachineEvent } from "../../../../../packages/protocol/machines.ts";
import { predatesFinish } from "../../../../../packages/protocol/pane-status.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../account/myPcs.ts";
import type { PcOpenReason } from "./pcPick.ts";
import { ACCOUNT_SESSION_EVENT } from "../../../../../packages/account/store.ts";
import { pcName, type PcNameSources } from "../pcNames.ts";
import type { RosterStore } from "../rosterStore.ts";
import { machineWithPaneStatus } from "../snapshot.ts";
import { CarrierDownError, type EventSourceLike, type Transport, type WebSocketLike } from "../transport.ts";
import { failureOf, type RelayFailure } from "./shellState.ts";
import { forgetOfflineFinding, forgetOpenFailure, keepFinding, keepOpenFailure, keptOpenFailure } from "./keptPcFacts.ts";
import { clearPcRemoved, pcRemoval, readRemovals } from "./removedPcs.ts";
import { clearPcRefusal, onPcRefusals, pcRefusal, pcRefusals, refusePc } from "./pcRefusals.ts";
import { SecurityOfferChangedError } from "./channel.ts";
import { AccountOpenUnsupportedError } from "../../../../../packages/mux/relay-channel.ts";
import { PAGE_SLOTS as MAX_OPEN, PC_RECHECK_MS as ACCOUNT_REREAD_MS, NO_ROSTER_MS, pcOpenSlots, pcRetryDelay, reofferOnEvidence, rosterUsable } from "./pcHub.ts";
export { PAGE_SLOTS as MAX_OPEN, PC_RECHECK_MS as ACCOUNT_REREAD_MS, PAGE_RETRIES as RETRY_MS, NO_ROSTER_MS } from "./pcHub.ts";

/** A folded PC's session ends this long after it was folded: unfolding it again meanwhile opens nothing. */
export const FOLD_CLOSE_MS = 120_000;
/** Shorter than the PC's first idle ping. A brief app switch can reuse a live tree. */
export const HIDDEN_CLOSE_MS = 15_000;
/**
 * A session open NO_ROSTER_MS with no roster from its PC has failed, as one that did not open has: it is closed, its slot
 * given back, and tried again as RETRY_MS says, each try waiting one NO_ROSTER_MS longer (10, 20, 30 s), so a big
 * roster on a slow link still gets through on a later try. A roster whose own entry is not connected (herdr away or hung
 * on the PC: rosterUsable) is no roster: it waits as none does, also when a good one turns so. A PC that sent a good one
 * stays greyed while its session reconnects. A PC that failed so answers its checks all the same: only Check again
 * (retry) offers it as a tree again, never a newer check or account read.
 *
 * NoRosterError: a session that opened but brought no roster within NO_ROSTER_MS: the PC answered and did not finish connecting.
 */
class NoRosterError extends Error {
  constructor() { super("no roster within the deadline"); this.name = "NoRosterError"; }
}

/** Newer windows of this device took the session's place at the PC (pcPlace.ts): its row says so, and a press opens it again. */
class TooManyWindowsError extends Error {
  constructor() { super("other windows took this one's place at the PC"); this.name = "TooManyWindowsError"; }
}

const ID_PREFIX = "shell-pc-";

/** The sidebar row of the paired PC `serverId`: an id no PC's own server gives a machine (theirs are its own words). */
export function otherPcId(serverId: string): string {
  return `${ID_PREFIX}${serverId}`;
}

/** The relay ID of the PC a row of this list stands for, or null for any other machine. */
export function otherPcServer(machineId: string): string | null {
  return machineId.startsWith(ID_PREFIX) && machineId.length > ID_PREFIX.length ? machineId.slice(ID_PREFIX.length) : null;
}

/** The name a header gives the PC `machineId`: its own, or none for a row of this list not drawn yet (its id is no name). */
export function machineTitle(machine: { readonly name: string } | undefined, machineId: string): string {
  return machine?.name ?? (otherPcServer(machineId) === null ? machineId : "");
}

/** A PC this list may show: one of this device's pairings, with what the front page's check last found of it. */
export interface OtherPcCandidate {
  readonly server_id: string;
  readonly name: string | null;
  readonly relay: string;
  /** the last finished check's finding object: a failed open is tried again only after a newer one that answered */
  readonly check?: { readonly kind: string } | undefined;
  /** On a PC-served page only this browser sign-in and this verified directory route can open the row. */
  readonly browser?: { readonly account: string; readonly signInId: string; readonly serverPublicKey: string };
  /** A browser-saved pairing in IndexedDB (migrated from legacy host relay-pcs or paired directly), opened without an account. */
  readonly saved?: {
    readonly deviceId?: string;
    readonly publicSpki?: string;
    readonly relay?: string;
    readonly serverPublicKey: string;
    readonly direct?: readonly string[] | undefined;
  };
}

/**
 * One of the account's PCs this device has no pairing for, as the page's own account read lists it: opened by the account
 * key like a pairing (`open`: the account's way in holds for it, accountOpenablePcs), its link otherwise; `off`: the
 * account has not heard from it lately (myPcs `offline`).
 */
export interface AccountOtherPc {
  readonly server_id: string;
  readonly name: string;
  readonly relay: string;
  /** its relay key, the one its id names (myPcs `join`): what the sidebar's own check of it uses */
  readonly server_public_key: string;
  readonly open: boolean;
  readonly off: boolean;
  /** The mailbox observation for this joined PC; null means it has not checked in. */
  readonly lastSeenAt?: string | null;
  /** why it does not open by the account key (pcOpenability), on a row that does not */
  readonly reason?: PcOpenReason;
}

/** A session to one PC: what routedTransport sends that PC's requests through. */
export type OtherPcTransport = Transport & {
  close(): void;
  readonly role?: "watch" | "drive" | undefined;
  readonly answeredRoute?: "relay" | "lan" | "tailscale" | undefined;
  readonly activeRelay?: string | undefined;
  readonly rttMs?: number | undefined;
  onLatencyChange?(listener: () => void): () => void;
};

export interface OtherPcEvents {
  /** the PC's roster pushed, or read again (its own entry is this row's) */
  machines(machines: readonly Machine[]): void;
  /** one of its machines' messages; only its own (`local`) concerns this row */
  message(event: Extract<MachineEvent, { type: "machine-message" }>): void;
  /** the event stream is up (true) or lost (false) */
  live(up: boolean): void;
  /** the roster comes from reads every few seconds, in place of a stream the PC ended or refused (true), or from the stream again (false) */
  polling(on: boolean): void;
}

export interface OtherPcsDeps {
  /**
   * Opens a session with this device's saved key for the PC; rejects when it cannot (off, revoked, gone). `fatal`: the
   * PC turned this device away after it was in, so no later attempt can do better.
   */
  open(serverId: string, signal: AbortSignal, fatal: (error: Error) => void, candidate: OtherPcCandidate): Promise<OtherPcTransport>;
  /** subscribes to the PC's machine events over its session, for the row `machineId` */
  events(machineId: string, transport: OtherPcTransport, events: OtherPcEvents): () => void;
  readonly hidden: () => boolean;
  readonly now?: () => number;
  onVisibility(listener: () => void): () => void;
  readonly setTimeout: (run: () => void, ms: number) => () => void;
  readonly storage: Pick<Storage, "getItem" | "setItem"> | null;
  /** where folds are kept: one key per PC row, under the page's own PC */
  foldKey(machineId: string): string;
  /**
   * the account's PCs with no pairing here, read again by `read` (signed out: none); `read` says whether its answer is
   * the one `rows` now holds (false: a newer read, or a sign-in change, overtook it and its answer was dropped)
   */
  readonly account?: { rows(): readonly AccountOtherPc[]; pagePc?(): PcNameSources | null; discardEnded?(): boolean; read(): Promise<boolean> };
}

interface Connection {
  readonly abort: AbortController;
  opening?: Promise<OtherPcTransport>;
  transport: OtherPcTransport | null;
  stopEvents: (() => void) | null;
  stopRoute?: () => void;
  /** the PC's own entry of its roster, once its event stream sent one */
  self: Machine | null;
  live: boolean;
  /** a roster came since the event stream was last (re)opened: until then what it shows is what it was */
  fresh: boolean;
  /** pending close of a folded PC */
  cancelClose: (() => void) | null;
  /** Independent of the fold timer, which may already be about to expire. */
  hiddenClose?: { until: number; cancel: () => void };
  /** the wait for the first roster (NO_ROSTER_MS), while it runs */
  cancelRoster: (() => void) | null;
  polling: boolean;
}

export type MachineMessageListener = (event: Extract<MachineEvent, { type: "machine-message" }>) => void;

export class OtherPcs {
  private candidates: readonly OtherPcCandidate[] = [];
  private readonly folds = new Map<string, boolean>();
  /** unfolded PCs, the one unfolded longest ago first */
  private readonly unfolded: string[] = [];
  /** the rows the person folded on this page (and has not unfolded since): theirs to keep when the PC comes into use */
  private readonly foldedByPerson = new Set<string>();
  private readonly connections = new Map<string, Connection>();
  private latency = new Map<string, number>();
  /** The map can read local measurements without changing the roster on each pong. */
  latencies = (): ReadonlyMap<string, number> => this.latency;

  private setLatency(id: string, ms: number | undefined): void {
    if (this.latency.get(id) === ms) return;
    this.latency = new Map(this.latency);
    if (ms === undefined) this.latency.delete(id);
    else this.latency.set(id, ms);
    for (const listener of this.listeners) listener();
  }
  /** what each PC last showed, kept while its session is closed: a folded row draws nothing of it, an unfolded one greys it */
  private readonly lastSelf = new Map<string, Machine>();
  /** each PC's herdr as its own /api/health named it (its roster's own row does not): what the app's layout and header read */
  private readonly herdrOf = new Map<string, HerdrIdentity>();
  /** the PCs that admitted this device only to watch, as their own /api/health says */
  private readonly watched = new Set<string>();
  private readonly pushListeners = new Set<(row: Machine) => void>();
  /** PCs whose open failed, with the check that was current then: offered again after a newer one that answered */
  private readonly failed = new Map<string, OtherPcCandidate["check"]>();
  /** reads of the account started so far, and the count when each PC failed: only a read begun after its failure re-offers it */
  private readsStarted = 0;
  private readonly failedAtRead = new Map<string, number>();
  /** why each of them failed, as its link row says it (failures) */
  private failedWhy: ReadonlyMap<string, RelayFailure> = new Map();
  /** failedWhy with every PC refused for a changed offer (pcRefusals), as failures gives it: made again only when either changes */
  private failuresShown: { readonly own: ReadonlyMap<string, RelayFailure>; readonly refused: ReturnType<typeof pcRefusals>; readonly all: ReadonlyMap<string, RelayFailure> } | undefined;
  /** failed as removed by what this device kept (removedPcs), not by a try on this page: only Check again tries them */
  private readonly kept = new Set<string>();
  /** opens of a row that failed in a row, and the pending try after the last */
  private readonly retries = new Map<string, { count: number; cancel: (() => void) | null; away?: Machine | undefined }>();
  private inUse: string | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly messageListeners = new Set<MachineMessageListener>();
  private shown: readonly Machine[] = [];
  private accountShown: readonly AccountOtherPc[] = [];
  private own: PcNameSources | null = null;
  pagePc = (): PcNameSources | null => this.own;
  /** the account's PCs were read once (a read that failed too: it shows what the account controller holds) */
  private accountRead = false;
  private disposed = false;
  private readonly stopVisibility: () => void;
  private readonly stopRefusals: () => void;

  constructor(private readonly deps: OtherPcsDeps) {
    this.stopVisibility = deps.onVisibility(() => this.reconcile());
    // a refusal another opener of this app recorded, or a press cleared, changes what failures says
    this.stopRefusals = onPcRefusals(() => { for (const listener of [...this.listeners]) listener(); });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** The rows to list, after the page's own PC's: one per PC this device may show, connected or not. */
  rows = (): readonly Machine[] => this.shown;

  /** Each roster a PC pushed, as its row once applied: what the app's pane and session bookkeeping reads, as for the page PC's own. */
  onPush(listener: (row: Machine) => void): () => void {
    this.pushListeners.add(listener);
    return () => { this.pushListeners.delete(listener); };
  }

  onMachineMessage(listener: MachineMessageListener): () => void {
    this.messageListeners.add(listener);
    return () => { this.messageListeners.delete(listener); };
  }

  /** The account's PCs this device has no pairing for, as last read (readAccount). */
  accountPcs = (): readonly AccountOtherPc[] => this.accountShown;

  /** Whether accountPcs is the account's word yet: read once, or there is no account to read. */
  accountSettled = (): boolean => this.deps.account === undefined || this.accountRead;

  /** Reads the account's PCs again, then tells the subscribers if they changed; settles once that is done (a failed read changes nothing). */
  readAccount(): Promise<void> {
    const account = this.deps.account;
    if (account === undefined) return Promise.resolve();
    const started = ++this.readsStarted;
    if (account.discardEnded?.() === true) {
      // Its links and trees leave together, even if the directory read below is held up by the ended sign-in.
      const ended = new Set(this.accountShown.map((pc) => pc.server_id));
      this.accountShown = [];
      this.own = account.pagePc?.() ?? null;
      this.setCandidates(this.candidates.filter((pc) => !ended.has(pc.server_id)));
      for (const listener of this.listeners) listener();
    }
    const show = (retry: boolean): void => {
      // a read that ends after the list was disposed opens nothing again
      if (this.disposed) return;
      const rows = account.rows();
      // a newer read of the account is a newer look an account PC that failed to open gets, as a newer check that answered is
      let retried = false;
      // (one begun before the failure, or one a newer read overtook, whose rows are older ones, says nothing newer than it)
      for (const row of rows) {
        const newer = retry && started > (this.failedAtRead.get(row.server_id) ?? 0);
        retried = (this.reoffers(row.server_id, newer) && this.forgetFailure(row.server_id)) || retried;
      }
      if (retried) this.reconcile();
      const before = this.accountShown, first = !this.accountRead;
      this.accountRead = true;
      const own = account.pagePc?.() ?? null;
      const sameName = own?.serverId === this.own?.serverId && own?.pairingName === this.own?.pairingName && own?.accountLabel === this.own?.accountLabel;
      if (!sameName) this.own = own;
      if (!first && rows.length === before.length && rows.every((row, index) => sameAccountPc(row, before[index]!))) {
        if (sameName) return;
      } else this.accountShown = rows;
      for (const listener of this.listeners) listener();
    };
    // a read that failed still shows what the account's rows are now (none of an account signed out since)
    return account.read().then((applied) => show(applied), (error: unknown) => {
      console.warn("Ovis: the account's PCs could not be read for the sidebar", error instanceof Error ? error.name : error);
      show(false);
    });
  }

  /** Why each PC that could not be opened as a tree failed, by its relay ID: what its link row says. A new map on each change. */
  // a refusal any opener of this app recorded is said here too, before this list's own open met it
  failures = (): ReadonlyMap<string, RelayFailure> => {
    const refused = pcRefusals();
    if (refused.size === 0) return this.failedWhy;
    if (this.failuresShown?.own !== this.failedWhy || this.failuresShown.refused !== refused) {
      const all = new Map(this.failedWhy);
      for (const serverId of refused.keys()) if (!all.has(serverId)) all.set(serverId, "offer-changed");
      this.failuresShown = { own: this.failedWhy, refused, all };
    }
    return this.failuresShown.all;
  };

  failure(serverId: string): RelayFailure | undefined {
    return this.failures().get(serverId);
  }

  /**
   * Check again on a PC that failed, or on one whose tree has brought no good roster yet (its herdr away or hung, its tries
   * still going): offered as a tree once more, opened now, its tries counted from the first. A tree whose PC sent a good
   * roster is left to its session.
   */
  retry(serverId: string): void {
    // a press is the one thing that opens a PC refused for a changed security offer again (pcRefusals)
    const refused = pcRefusal(serverId) !== undefined;
    clearPcRefusal(serverId);
    const machineId = otherPcId(serverId);
    const connection = this.connections.get(machineId);
    const trying = this.retries.has(machineId) || (connection !== undefined && !rosterUsable(connection.self));
    // a failure another page of this browser kept, on a tree folded here with nothing open or waiting: the press opens it
    // here, and that open's outcome, not the press, replaces what was kept (a press that opens nothing leaves it said)
    if (connection === undefined && !trying && !this.failed.has(serverId) && this.listed(machineId) && keptOpenFailure(serverId) !== undefined) {
      this.setFolded(machineId, false);
      return;
    }
    if (!this.forgetFailure(serverId) && !trying && !refused) return;
    this.retries.get(machineId)?.cancel?.();
    this.retries.delete(machineId);
    if (connection !== undefined && !rosterUsable(connection.self)) this.close(machineId);
    this.reconcile();
  }

  /** The session requests for the row `machineId` go through, while it has one. */
  transportOf = (machineId: string): OtherPcTransport | undefined => this.connections.get(machineId)?.transport ?? undefined;

  /** A notification may borrow an existing tree or wait for the list's own open. It never
   * unfolds a row, consumes a slot, retries a failure or closes the list's connection. */
  async openingTransport(machineId: string): Promise<OtherPcTransport | undefined> {
    const connection = this.connections.get(machineId);
    if (!connection || connection.transport) return connection?.transport ?? undefined;
    if (!this.wanted().has(machineId)) return undefined;
    const transport = await connection.opening;
    return this.connections.get(machineId) === connection ? transport : undefined;
  }


  /** Whether a row is folded: a PC's row is folded until it is unfolded here (and stays as it was left). */
  folded = (machineId: string, savedId = machineId): boolean => {
    const known = this.folds.get(machineId);
    if (known !== undefined) return known;
    let stored: string | null = null;
    try {
      stored = this.deps.storage?.getItem(this.deps.foldKey(machineId)) ?? null;
      if (stored === null && machineId !== savedId) stored = this.deps.storage?.getItem(this.deps.foldKey(savedId)) ?? null;
    } catch { /* no storage: folded */ }
    const folded = stored !== "0";
    this.folds.set(machineId, folded);
    if (!folded) this.unfolded.push(machineId);
    return folded;
  };

  setFolded(machineId: string, folded: boolean): void {
    if (folded) this.foldedByPerson.add(machineId); else this.foldedByPerson.delete(machineId);
    if (this.folded(machineId) === folded && (folded || this.unfolded.at(-1) === machineId)) return;
    this.keepFold(machineId, folded);
    this.reconcile();
    // a fold that changes no row (a PC still connected, folded again) is told to the headers all the same
    for (const listener of this.listeners) listener();
  }

  /**
   * The PC whose pane the page shows: kept connected while it is, and unfolded unless the person folded its row on this
   * page, so its workspaces show under it as the page's own PC's do (a fold the limit made, or one kept from an earlier
   * page, gives way to showing the PC picked).
   */
  setInUse(machineId: string | null): void {
    const next = machineId !== null && otherPcServer(machineId) !== null ? machineId : null;
    if (next === this.inUse) return;
    this.inUse = next;
    if (next !== null && !this.foldedByPerson.has(next) && this.folded(next)) {
      this.folds.set(next, false);
      this.unfolded.push(next);
    }
    this.reconcile();
    for (const listener of this.listeners) listener();
  }

  /** The PCs this device may list as trees: the front page's off ones stay its links, as do ones that failed to open. */
  setCandidates(candidates: readonly OtherPcCandidate[]): void {
    const sameSaved = (a: OtherPcCandidate["saved"], b: OtherPcCandidate["saved"], open: boolean): boolean => {
      if (a === undefined && b === undefined) return true;
      if (a === undefined || b === undefined) return false;
      // an open under way or done here may write the relay it came through into its own pairing (relay-channel.ts): the
      // same pairing still, whose open is not cut and made again. With nothing open, a new address is worth a new try
      return a.deviceId === b.deviceId && a.publicSpki === b.publicSpki
        && a.serverPublicKey === b.serverPublicKey && (open || a.relay === b.relay);
    };
    // Never carry a browser's transport, retry or cached terminal roster across sign-ins, unlisting,
    // or removal/replacement of a saved pairing (including a saved fallback beneath an account candidate).
    for (const prior of this.candidates) {
      if (!prior.browser && !prior.saved) continue;
      const next = candidates.find(pc => pc.server_id === prior.server_id);
      const browserSame = prior.browser === undefined
        ? next?.browser === undefined
        : next?.browser?.signInId === prior.browser.signInId && next.browser.account === prior.browser.account
          && next.browser.serverPublicKey === prior.browser.serverPublicKey && next.relay === prior.relay;
      const id = otherPcId(prior.server_id);
      const savedSame = sameSaved(prior.saved, next?.saved, this.connections.has(id));
      const liveAccountWithoutSaved = prior.saved === undefined && this.connections.get(id)?.transport !== undefined;
      if (browserSame && (savedSame || liveAccountWithoutSaved)) continue;
      this.lastSelf.delete(id);
      this.herdrOf.delete(id);
      this.watched.delete(id);
      this.retries.get(id)?.cancel?.();
      this.retries.delete(id);
      this.close(id);
      this.forgetFailure(prior.server_id);
    }
    for (const [serverId, check] of this.failed) {
      const now = candidates.find((candidate) => candidate.server_id === serverId)?.check;
      // a PC that sent no roster answers its checks all the same: only Check again offers it again
      if (this.reoffers(serverId, now?.kind === "answered" && now !== check)) this.forgetFailure(serverId);
    }
    // a PC that turned this device away as removed, on this page or an earlier one (an update included), is its link row
    // saying so from the start: nothing opens it by itself (removedPcs)
    const removals = readRemovals();
    for (const candidate of candidates) {
      const id = candidate.server_id;
      if (this.failed.has(id) || this.connections.has(otherPcId(id)) || pcRemoval(removals, id, null) === undefined) continue;
      this.failed.set(id, candidate.check);
      this.failedAtRead.set(id, this.readsStarted);
      this.failedWhy = new Map([...this.failedWhy, [id, "revoked"]]);
      this.kept.add(id);
    }
    this.candidates = candidates;
    // a fold kept from an earlier page is read before anything is connected for it
    for (const candidate of candidates) this.folded(otherPcId(candidate.server_id));
    this.reconcile();
  }

  dispose(): void {
    this.disposed = true;
    this.stopVisibility();
    this.stopRefusals();
    for (const id of [...this.connections.keys()]) this.close(id);
    for (const retry of this.retries.values()) retry.cancel?.();
    this.retries.clear();
    this.listeners.clear();
    this.messageListeners.clear();
    this.pushListeners.clear();
  }

  private keepFold(machineId: string, folded: boolean): void {
    this.folds.set(machineId, folded);
    const at = this.unfolded.indexOf(machineId);
    if (at >= 0) this.unfolded.splice(at, 1);
    if (!folded) this.unfolded.push(machineId);
    try { this.deps.storage?.setItem(this.deps.foldKey(machineId), folded ? "1" : "0"); } catch { /* not kept past this page */ }
  }

  private listed(machineId: string): boolean {
    const serverId = otherPcServer(machineId);
    return serverId !== null && !this.failed.has(serverId) && this.candidates.some((candidate) => candidate.server_id === serverId);
  }

  /** The rows to connect: the one in use first, then the unfolded ones from the latest, MAX_OPEN in all. */
  private wanted(): Set<string> {
    if (this.deps.hidden()) return new Set();
    return pcOpenSlots({ adapter: "page", active: this.inUse, unfolded: this.unfolded },
      (id) => this.listed(id) && !this.refused(id) && (!this.folded(id) || id === this.inUse));
  }

  /** The PC of the row `machineId` refused for a changed security offer (pcRefusals): nothing here opens or closes it. */
  private refused(machineId: string): boolean {
    const serverId = otherPcServer(machineId);
    return serverId !== null && pcRefusal(serverId) !== undefined;
  }

  private reconcile(): void {
    const wanted = this.wanted();
    const hidden = this.deps.hidden();
    // an unfolded row past the limit (unfolded longest ago, or the one in use took its place) folds: an unfolded row
    // always has its session
    if (!hidden) for (const id of [...this.unfolded]) if (this.listed(id) && !this.refused(id) && !wanted.has(id)) this.keepFold(id, true);
    const lingering: string[] = [];
    for (const [id, connection] of this.connections) {
      if (!hidden && connection.hiddenClose) {
        const { until, cancel } = connection.hiddenClose;
        cancel();
        delete connection.hiddenClose;
        // The OS may have frozen the page before the timer ran.
        if ((this.deps.now ?? Date.now)() >= until && !this.refused(id)) { this.close(id); continue; }
      }
      if (wanted.has(id)) { connection.cancelClose?.(); connection.cancelClose = null; continue; }
      // a session of a PC refused for a changed offer, its one direct try maybe still under way, ends only by its transport,
      // while the list still has it: one gone from the list (the account ended) closes as any other
      if (this.refused(id) && this.listed(id)) continue;
      if (hidden && this.listed(id) && connection.transport?.route === "relay" && connection.live
          && connection.fresh && !connection.polling && rosterUsable(connection.self)) {
        connection.hiddenClose ??= {
          until: (this.deps.now ?? Date.now)() + HIDDEN_CLOSE_MS,
          cancel: this.deps.setTimeout(() => {
            if (this.connections.get(id) === connection && this.deps.hidden() && !this.refused(id)) this.close(id);
          }, HIDDEN_CLOSE_MS),
        };
        continue;
      }
      // A hidden page never keeps a pending open or a session waiting for its roster.
      if (hidden || !this.listed(id) || !this.folded(id)) { this.close(id); continue; }
      connection.cancelClose ??= this.deps.setTimeout(() => { connection.cancelClose = null; if (!this.refused(id)) this.close(id); }, FOLD_CLOSE_MS);
      lingering.push(id);
    }
    // a folded PC's grace counts toward the limit: a newly wanted PC ends the oldest of them first
    const newcomers = [...wanted].filter((id) => !this.connections.has(id)).length;
    let over = this.connections.size + newcomers - MAX_OPEN;
    for (const id of lingering) { if (over <= 0) break; this.close(id); over--; }
    // a try left for a row no longer wanted (folded, hidden, gone), its session closed above included, is called off: a
    // later want starts from the first try, and says nothing of what those tries found
    for (const [id, retry] of [...this.retries]) if (!wanted.has(id) && !this.connections.has(id)) { retry.cancel?.(); this.retries.delete(id); }
    for (const id of wanted) if (!this.connections.has(id) && this.retries.get(id)?.cancel == null) this.connect(id);
    this.publish();
  }

  private connect(machineId: string): void {
    const serverId = otherPcServer(machineId)!;
    const connection: Connection = { abort: new AbortController(), transport: null, stopEvents: null, self: null, live: false, fresh: false, cancelClose: null, cancelRoster: null, polling: false };
    this.connections.set(machineId, connection);
    const failed = (error: unknown, fatal: boolean): void => {
      if (this.connections.get(machineId) !== connection) return;
      // the roster this try ended on, when it said the PC's herdr is away: what the tries go on saying until the next one
      const away = error instanceof NoRosterError && connection.self !== null && !rosterUsable(connection.self) ? connection.self : undefined;
      this.close(machineId);
      const retry = this.retries.get(machineId) ?? { count: 0, cancel: null };
      retry.away = away;
      // a changed security offer is final, never tried again by a timer (DESIGN 2.3, the guard on 4012)
      // a refusal for a changed offer is recorded for every opener, whoever's open said it (pcRefusals)
      if (error instanceof SecurityOfferChangedError) refusePc(serverId, error);
      const wait = fatal || pcRefusal(serverId) !== undefined ? undefined : pcRetryDelay(retry.count);
      if (wait !== undefined) {
        retry.count += 1;
        retry.cancel = this.deps.setTimeout(() => { retry.cancel = null; this.reconcile(); }, wait);
        this.retries.set(machineId, retry);
        // its row says it is tried again, not that it rests
        this.publish();
        return;
      }
      this.retries.delete(machineId);
      console.warn("Ovis: another PC could not be opened in the sidebar", error instanceof Error ? error.name : error);
      // its link row comes back with the reason, which opens its own page; a check newer than the one current now offers the tree again
      this.failed.set(serverId, this.candidates.find((candidate) => candidate.server_id === serverId)?.check);
      this.failedAtRead.set(serverId, this.readsStarted);
      const why: RelayFailure = error instanceof NoRosterError ? "pc-unresponsive" : error instanceof TooManyWindowsError ? "too-many-windows" : failureOf(error, { code: false, paired: true });
      this.failedWhy = new Map([...this.failedWhy, [serverId, why]]);
      // a PC that answered and did not open: another page, whose folded tree opens nothing, says so too (keptPcFacts)
      if (why === "pc-unresponsive") keepOpenFailure(serverId, why);
      this.reconcile();
      for (const listener of this.listeners) listener();
    };
    const candidate = this.candidates.find(pc => pc.server_id === serverId)!;
    connection.opening = this.deps.open(serverId, connection.abort.signal, (error) => failed(error, true), candidate);
    connection.opening.then((transport) => {
      if (this.connections.get(machineId) !== connection) { transport.close(); return; }
      connection.transport = transport;
      const measured = () => {
        if (this.connections.get(machineId) === connection) this.setLatency(machineId, transport.route && transport.rttMs);
      };
      const stopRoute = transport.onRouteChange?.(() => {
        if (this.connections.get(machineId) !== connection) return;
        if (transport.unreached === "places") { failed(new TooManyWindowsError(), true); return; }
        measured();
        this.publish();
      });
      const stopLatency = transport.onLatencyChange?.(measured);
      connection.stopRoute = () => { stopRoute?.(); stopLatency?.(); };
      measured();
      // the PC let this device in again: no longer removed (removedPcs)
      if (pcRemoval(readRemovals(), serverId, null) !== undefined) clearPcRemoved(serverId);
      // an open session the PC sends nothing over holds a slot for good: it fails as one that did not open
      const awaitRoster = () => {
        connection.cancelRoster ??= this.deps.setTimeout(() => {
          connection.cancelRoster = null;
          if (this.connections.get(machineId) === connection && !rosterUsable(connection.self) && !this.refused(machineId)) failed(new NoRosterError(), false);
        }, NO_ROSTER_MS * ((this.retries.get(machineId)?.count ?? 0) + 1));
      };
      awaitRoster();
      void transport.fetch("/api/health").then(async (response) => {
        if (!response.ok) return;
        const health = (await response.json()) as { herdr?: HerdrIdentity; auth?: { role?: string } };
        // asked once the body is in: a connection closed while it came (its row reopened) says nothing of the new one
        if (this.connections.get(machineId) !== connection) return;
        if (health.auth?.role === "watch") this.watched.add(machineId);
        else if (health.auth?.role === "drive") this.watched.delete(machineId);
        const herdr = health.herdr;
        if (typeof herdr?.version === "string" && Number.isInteger(herdr.protocol)) this.herdrOf.set(machineId, herdr);
        this.publish();
      }).catch(() => undefined);
      connection.stopEvents = this.deps.events(machineId, transport, {
        machines: (machines) => {
          const self = machines.find((machine) => machine.id === "local");
          if (self === undefined || this.connections.get(machineId) !== connection) return;
          // a session counts as opened once its PC's good roster came, not when it merely opened: one that never sends one fails for good after RETRY_MS
          if (rosterUsable(self)) {
            connection.cancelRoster?.(); connection.cancelRoster = null;
            this.retries.delete(machineId);
            // what every page of this browser may say of it meanwhile: it answered, and it opened (a direct carrier's way,
            // Wi-Fi or Tailscale, is the check's to name)
            if (transport.route === "relay") keepFinding(serverId, { kind: "answered", route: "relay", rttMs: 0 }, null);
            else if (transport.route === "direct") forgetOfflineFinding(serverId);
            forgetOpenFailure(serverId);
          } else awaitRoster();
          connection.self = self;
          connection.fresh = true;
          this.lastSelf.set(machineId, self);
          this.publish();
          const row = this.shown.find((shown) => shown.id === machineId);
          if (row !== undefined) for (const listener of this.pushListeners) listener(row);
        },
        message: (event) => {
          if (event.machine_id !== "local" || this.connections.get(machineId) !== connection) return;
          const message = event.message;
          if (message.type === "pane-status" && connection.self !== null) {
            // This connection can be ahead of the last roster React painted.
            // Discard a superseded alert before telling any page listener.
            if (predatesFinish(connection.self.snapshot, message)) return;
            const shown = machineWithPaneStatus(connection.self, message);
            if (shown !== connection.self) { connection.self = shown; this.lastSelf.set(machineId, shown); }
          }
          // told as this row's: the app's alerts, its focus following and its reads handle it as any PC's
          for (const listener of this.messageListeners) listener({ ...event, machine_id: machineId });
          this.publish();
        },
        live: (up) => {
          if (this.connections.get(machineId) !== connection || connection.live === up) return;
          connection.live = up;
          connection.fresh = false;
          if (!up && connection.hiddenClose && this.deps.hidden() && !this.refused(machineId)) {
            this.close(machineId);
            return;
          }
          this.publish();
        },
        polling: (on) => {
          if (this.connections.get(machineId) !== connection || connection.polling === on) return;
          connection.polling = on;
          this.publish();
        },
      });
      this.publish();
      // its session is there for what reads it (useOtherPcSecurity), even when no row it draws changed
      for (const listener of this.listeners) listener();
      // no account sign-in is the PC's answer, not a miss: the same in a few seconds, and its row says why at once
    }, (error: unknown) => failed(error, error instanceof AccountOpenUnsupportedError));
  }

  private close(machineId: string): void {
    const connection = this.connections.get(machineId);
    if (connection === undefined) {
      // a try still waiting is called off too: what wants it again opens it anew
      const retry = this.retries.get(machineId);
      retry?.cancel?.();
      this.retries.delete(machineId);
      return;
    }
    this.connections.delete(machineId);
    connection.stopRoute?.();
    this.setLatency(machineId, undefined);
    connection.hiddenClose?.cancel();
    connection.cancelClose?.();
    connection.cancelRoster?.();
    connection.abort.abort();
    connection.stopEvents?.();
    connection.transport?.close();
    this.publish();
  }

  private publish(): void {
    // Hosted pages fall back to their link on failure. A PC-served page keeps retry and removal on the same tree (both account and saved pairings).
    const rows = this.candidates.filter((candidate) => candidate.browser || candidate.saved || this.listed(otherPcId(candidate.server_id))).map((candidate): Machine => {
      const id = otherPcId(candidate.server_id);
      const connection = this.connections.get(id);
      const self = connection?.self ?? this.lastSelf.get(id) ?? null;
      const up = connection !== undefined && connection.self !== null && connection.live && connection.fresh && connection.transport?.route !== undefined;
      const via = up && connection.transport?.route === "direct" ? connection.transport.answeredRoute : undefined;
      // tried again on its own: a session closed for a try to come is not a resting one
      const retrying = connection === undefined && this.retries.get(id)?.cancel != null;
      // a PC whose roster says its herdr is away goes on saying so while its tries go on, not Connecting ⇄ Disconnected: this
      // session's own roster, else the one the last try ended on (a tree opened anew later, its tries called off, has none)
      const away = connection?.self != null ? (rosterUsable(connection.self) ? undefined : connection.self) : this.retries.get(id)?.away;
      const unusable = !up && away !== undefined;
      return {
        id, name: candidate.name ?? self?.name ?? candidate.server_id.slice(0, 8), kind: "relay",
        relay: { server_id: candidate.server_id, relay: connection?.transport?.activeRelay ?? candidate.relay }, server_id: candidate.server_id,
        enabled: true,
        // reached, the PC says how its own herdr is (an error keeps its last workspaces, greyed)
        error: up ? self!.error : unusable ? away!.error : null,
        state: up ? self!.state : unusable ? "error" : connection === undefined ? (retrying ? "connecting" : "disconnected") : connection.self !== null ? "reconnecting" : "connecting",
        ...(connection?.transport?.role === "watch" || this.watched.has(id) ? { view_only: true as const } : {}),
        snapshot: self?.snapshot ?? null,
        ...(this.herdrOf.has(id) ? { herdr: this.herdrOf.get(id)! } : self?.herdr === undefined ? {} : { herdr: self.herdr }),
        ...(self?.runtime === undefined ? {} : { runtime: self.runtime }),
        ...(up && connection.transport?.route !== undefined ? { route: connection.transport.route } : {}),
        ...(via === "lan" || via === "tailscale" ? { direct_via: via } : {}),
        ...(up && connection.polling ? { polling: true as const } : {}),
      };
    });
    const before = this.shown;
    if (rows.length === before.length && rows.every((row, index) => sameRow(row, before[index]!))) return;
    this.shown = rows;
    for (const listener of this.listeners) listener();
  }

  /** a newer answer offers a failed PC again, but not one only a kept removal failed: nothing opens that by itself */
  private reoffers(serverId: string, newer: boolean): boolean {
    return !this.kept.has(serverId) && pcRefusal(serverId) === undefined && reofferOnEvidence(this.failedWhy.get(serverId), newer);
  }

  /** Forgets that `serverId` failed (a newer check answered, the account was read again, Check again): whether it had. */
  private forgetFailure(serverId: string): boolean {
    this.kept.delete(serverId);
    if (!this.failed.delete(serverId)) return false;
    this.failedAtRead.delete(serverId);
    const why = new Map(this.failedWhy);
    why.delete(serverId);
    this.failedWhy = why;
    for (const listener of this.listeners) listener();
    return true;
  }
}

/** The page PC's own roster without an ID of this list: such a row never stands in for one of these PCs. */
export function pageRoster<T extends { readonly id: string }>(list: T[]): T[] {
  const kept = list.filter((machine) => otherPcServer(machine.id) === null);
  return kept.length === list.length ? list : kept;
}

/** `list` (the page PC's roster) with the other PCs' rows after it, as the app lists them. */
export function withOtherPcs(list: Machine[], others = installed?.rows() ?? NO_ROWS, pagePc = installed?.pagePc() ?? null): Machine[] {
  if (pagePc !== null) {
    const own = list.find((pc) => pc.id === "local");
    if (own !== undefined) {
      const name = pcName({ ...pagePc, ownName: own.name });
      if (name !== own.name) list = list.map((pc) => pc === own ? { ...pc, name } : pc);
    }
  }
  return others.length === 0 ? list : [...list, ...others];
}

let installed: OtherPcs | null = null;
const NO_ROWS: readonly Machine[] = [];
const noSubscription = (): (() => void) => () => {};

/** Browser-owned PC trees, installed before the app renders. */
export function installOtherPcs(pcs: OtherPcs | null): void {
  if (installed !== pcs) installed?.dispose();
  installed = pcs;
}

export function currentOtherPcs(): OtherPcs | null {
  return installed;
}

/** Other PCs opened by this browser, desktop window or phone. */
export function useOtherPcRows(store: RosterStore) {
  const [pcs] = useState(currentOtherPcs);
  useEffect(() => {
    if (!pcs) return;
    const sync = () => store.setOthers(pcs.rows());
    const stop = pcs.subscribe(sync);
    sync();
    return stop;
  }, [pcs, store]);
  return useSyncExternalStore(pcs?.subscribe ?? noSubscription, pcs?.pagePc ?? (() => null));
}

/**
 * The suite of the session to the other PC `machineId` and its downgrade notice (Transport.security), drawn again as its
 * session or carrier changes; undefined for no other PC, or none open.
 */
export function useOtherPcSecurity(machineId: string | null): Transport["security"] {
  const [pcs] = useState(currentOtherPcs);
  const transport = useSyncExternalStore(pcs?.subscribe ?? noSubscription, () => machineId === null ? undefined : pcs?.transportOf(machineId));
  const subscribe = useCallback((listener: () => void) => transport?.onRouteChange?.(listener) ?? (() => {}), [transport]);
  return useSyncExternalStore(subscribe, () => transport?.security);
}

const NO_ACCOUNT_PCS: readonly AccountOtherPc[] = [];
const NO_FAILURES: ReadonlyMap<string, RelayFailure> = new Map();

/** Why each PC the list could not open as a tree failed (OtherPcs.failures): what its link row says. */
export function useOtherPcFailures(pcs: OtherPcs | null): ReadonlyMap<string, RelayFailure> {
  return useSyncExternalStore(pcs?.subscribe ?? noSubscription, pcs?.failures ?? (() => NO_FAILURES));
}

/**
 * The account's PCs with no pairing on this device (OtherPcs.accountPcs): read as the page opens, the list folded away
 * too (the PC whose pane is shown may be one of them), then again each time the list comes into sight and when the
 * account's PCs or the sign-in change, or the window is back (another tab may have signed out), and each
 * ACCOUNT_REREAD_MS while the list is in sight in a shown window, as the front page reads its directory: the account's
 * word that a PC is off (no pull for 15 minutes) is never older than that on a list left open.
 */
export function useAccountOtherPcs(pcs: OtherPcs | null, shown: boolean): readonly AccountOtherPc[] {
  const rows = useSyncExternalStore(pcs?.subscribe ?? noSubscription, pcs?.accountPcs ?? (() => NO_ACCOUNT_PCS));
  const read = useRef(false);
  useEffect(() => {
    if (pcs === null || (read.current && !shown)) return;
    read.current = true;
    void pcs.readAccount();
  }, [pcs, shown]);
  useEffect(() => {
    if (pcs === null || !shown) return;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void pcs.readAccount(); }, ACCOUNT_REREAD_MS);
    return () => clearInterval(timer);
  }, [pcs, shown]);
  useEffect(() => {
    if (pcs === null) return;
    const changed = (): void => { void pcs.readAccount(); };
    // back to this window (a tab or app switch fires both blur and hidden, then focus and visible): read once, as the
    // sign-in may have changed in another tab, whose session event this window does not get
    // a page opened in a background tab, or in a window without the focus, is away until it is back
    let away = document.visibilityState === "hidden" || !document.hasFocus();
    const left = (): void => { away = true; };
    const back = (): void => {
      if (document.visibilityState === "hidden") { away = true; return; }
      if (!away) return;
      away = false;
      changed();
    };
    // the account's PCs changed, or the sign-in did here (a sign-out, another account): read again
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    window.addEventListener(ACCOUNT_SESSION_EVENT, changed);
    window.addEventListener("blur", left);
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, changed);
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [pcs]);
  return rows;
}

/** A PC of the list with no session: what a relay transport answers while its carrier is down. */
class UnreachablePc implements Transport {
  readonly kind = "relay";
  fetch(): Promise<Response> { return Promise.reject(new CarrierDownError()); }
  openSocket(): WebSocketLike { return new LostSocket(3) as unknown as WebSocketLike; }
  openEventSource(): EventSourceLike { return new LostSocket(2) as unknown as EventSourceLike; }
  resourceUrl(): Promise<string> { return Promise.reject(new CarrierDownError()); }
}

/** A socket or event stream that fails as a lost network does, once its listeners are set. `closed`: its CLOSED (3 for a socket, 2 for a stream). */
class LostSocket extends EventTarget {
  readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSING = 2; readonly CLOSED = 3;
  readyState = 0;
  readonly bufferedAmount = 0;
  binaryType: BinaryType = "arraybuffer";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  constructor(private readonly closed: number) {
    super();
    queueMicrotask(() => {
      this.readyState = closed;
      const error = new Event("error");
      this.onerror?.(error);
      this.dispatchEvent(error);
      const ended = Object.assign(new Event("close"), { code: 1006, reason: "", wasClean: false }) as CloseEvent;
      this.onclose?.(ended);
      this.dispatchEvent(ended);
    });
  }
  send(): void { throw new DOMException("The socket is not open", "InvalidStateError"); }
  close(): void { this.readyState = this.closed; }
}

/** Whether the list's account PCs were read yet (OtherPcs.accountSettled): until then an empty list is not the account's word. */
export function useAccountPcsSettled(pcs: OtherPcs | null): boolean {
  return useSyncExternalStore(pcs?.subscribe ?? noSubscription, pcs?.accountSettled ?? (() => false));
}

/** What a row's word reads of the check-in: none read, none yet, or one (its time changes no word: `off` carries lateness). */
const checkInOf = (pc: AccountOtherPc): "unread" | "never" | "seen" => pc.lastSeenAt === undefined ? "unread" : pc.lastSeenAt === null ? "never" : "seen";

function sameAccountPc(a: AccountOtherPc, b: AccountOtherPc): boolean {
  return a.server_id === b.server_id && a.name === b.name && a.relay === b.relay && a.server_public_key === b.server_public_key && a.open === b.open && a.off === b.off && checkInOf(a) === checkInOf(b) && a.reason === b.reason;
}

function sameRow(a: Machine, b: Machine): boolean {
  return a.id === b.id && a.name === b.name && a.state === b.state && a.error === b.error && a.view_only === b.view_only && a.snapshot === b.snapshot
    && a.route === b.route && a.direct_via === b.direct_via && a.relay?.relay === b.relay?.relay && a.polling === b.polling && a.herdr === b.herdr && a.runtime === b.runtime;
}

/** `/api/machines/<id>/<rest>` of a row of this list: that PC's own `/api/<rest>`. */
function routedPath(path: string): { machineId: string; path: string } | null {
  const match = /^\/api\/machines\/([^/?#]+)\/([^?#]*)(.*)$/.exec(path);
  if (match === null) return null;
  let machineId: string;
  try { machineId = decodeURIComponent(match[1]!); } catch { return null; }
  return otherPcServer(machineId) === null ? null : { machineId, path: `/api/${match[2]!}${match[3]!}` };
}

/**
 * The forwarding PCs a socket for `machine_id` passes, by where routedTransport sends it: none for this PC's own panes
 * and for a row of this list (opened on that PC's own session, as its `local`), one for another machine this PC
 * reaches (MachineRelay).
 */
export function forwardersTo(machineId: string | null): number {
  return machineId === null || machineId === "local" || otherPcServer(machineId) !== null ? 0 : 1;
}

/** `…/ws?machine_id=<id>` (or an event stream with one) of a row of this list: that PC's own, for its `local`. */
function routedQuery(url: URL): string | null {
  const machineId = url.searchParams.get("machine_id");
  if (machineId === null || otherPcServer(machineId) === null) return null;
  url.searchParams.set("machine_id", "local");
  return machineId;
}

/**
 * The page's transport with the rows of `pcs` reached on their own sessions: their requests, sockets, event streams and
 * resources go to that PC, as `local` there. An ID of this list with no session now (folded and closed, the page hidden,
 * or a PC gone back to its link) is a carrier that is down, never the page's own PC, so its sockets try again as over a
 * lost relay.
 */
export function routedTransport(base: Transport, pcs: Pick<OtherPcs, "transportOf">): Transport {
  const down = new UnreachablePc();
  const pick = (machineId: string): Transport => pcs.transportOf(machineId) ?? down;
  const resolve = (input: string): { transport: Transport; target: string } => {
    const url = new URL(input, "https://ovis.invalid");
    const byPath = routedPath(url.pathname + url.search + url.hash);
    if (byPath !== null) return { transport: pick(byPath.machineId), target: byPath.path };
    const queried = new URL(url);
    const machineId = routedQuery(queried);
    if (machineId !== null) return { transport: pick(machineId), target: input.startsWith("/") ? queried.pathname + queried.search + queried.hash : queried.href };
    return { transport: base, target: input };
  };
  const socketTarget = (input: string): { transport: Transport; target: string } => {
    const url = new URL(input, "https://ovis.invalid");
    const machineId = routedQuery(url);
    return machineId === null ? { transport: base, target: input } : { transport: pick(machineId), target: url.href };
  };
  return {
    kind: base.kind,
    usesRelay: (path) => resolve(path).transport.kind === "relay",
    get route() { return base.route; },
    get unreached() { return base.unreached; },
    get security() { return base.security; },
    ...(base.onRouteChange ? { onRouteChange: (listener: () => void) => base.onRouteChange!(listener) } : {}),
    ...(base.reconnectNow ? { reconnectNow: () => base.reconnectNow?.() } : {}),
    fetch(input, init) {
      const href = input instanceof Request ? input.url : String(input);
      const { transport, target } = resolve(href);
      if (transport === base) return base.fetch(input, init);
      return transport.fetch(input instanceof Request ? new Request(target, input) : target, init);
    },
    openSocket(url): WebSocketLike {
      const { transport, target } = socketTarget(url);
      return transport.openSocket(target);
    },
    carrierFor(url): Transport {
      const { transport, target } = socketTarget(url);
      return transport.carrierFor?.(target) ?? transport;
    },
    openEventSource(url): EventSourceLike {
      const { transport, target } = resolve(url);
      return transport.openEventSource(target);
    },
    resourceUrl(path, signal) {
      const { transport, target } = resolve(path);
      return transport.resourceUrl(target, signal);
    },
  };
}
