import { isAgentBusy, statusTime } from "../../../packages/protocol/agent-status.ts";
import { HerdrLifetime } from "./herdr-lifetime.ts";
import type { AgentStatus, CoreStatusTime, HerdrPane, TabInfo } from "../../../packages/protocol/protocol.ts";
import type { collectorHerdr, EventFrame, HerdrError, Subscription } from "../herdr/client.ts";

/**
 * herdr's subscription surface (verified against protocol 22):
 * - `pane.agent_status_changed` REQUIRES a pane_id, but one connection carries any
 *   number of per-pane subscriptions, so all panes share a single status connection.
 * - A second `events.subscribe` request on an already-open connection is silently
 *   ignored: when the pane set changes the status connection must be re-opened with
 *   the full set (see `reconcile`).
 * - Workspace, tab, pane and layout lifecycle events subscribe globally (no pane_id)
 *   and coalesce structure broadcasts and authoritative pane-set reconciliation.
 *   `pane.moved` changes pane IDs without emitting close/create events.
 * - `pane.focused` shares the global lifecycle subscription and fires for a tab or workspace brought to the
 *   front as well (`{event:"pane_focused", data:{type, pane_id, workspace_id}}`).
 *
 * - herdr (0.9.2+) closes a subscription that fell behind, after an `events_lost` error
 *   that never arrives when the socket's buffer is full (seen on 0.9.3): every connection
 *   here reopens itself on the close alone, and whatever it missed is read back from a
 *   snapshot taken once the new subscription has started (herdr's documented order).
 *
 * - A status that changed while no subscription was listening for the pane is never sent
 *   again: the pane set changed (a pane opened or closed elsewhere) and the status connection
 *   was being reopened with the new set, herdr refused a batch for a pane that had gone, or
 *   the server had only just started. A finish in that gap cost its done alert (#245: with
 *   panes opening and closing beside it, a pane's one status change was lost in 5 of 10
 *   runs). Such a gap is short and known, so the first snapshot after the new subscription
 *   started is measured against each pane's status as last told (by an event, or by an
 *   earlier replay), and a difference is told as that event (`replay`). Nothing else is,
 *   and no other snapshot moves what a pane was last told as: a snapshot at any other time
 *   may differ from the last event for reasons that are no change (herdr reads a finish
 *   nobody saw as `done` here and `idle` there), or be ahead of an event still on its way,
 *   and what was missed over an outage of unknown length (`events_lost`, a herdr that could
 *   not be reached) is corrected without a replay (`onResync`): web push tells a question found then, and no finish.
 *   The snapshot that shows the pane set changed is such evidence too: the connection is
 *   closed on its account, and an event herdr had sent but this side had not read yet goes
 *   with it (traced: the snapshot already showed `unknown`, the event for it never came).
 *
 * - Whatever starts or ends in such a gap is told, also when a person came to its pane in the same gap: nothing read here
 *   says which was first, and they may have gone on to a phone, which moves no focus. A missed finish costs more than a
 *   spare alert. The same holds for a finish told before the gap and seen in it, whose `idle` goes with the closed stream.
 *
 * - A pane created while this listens has no status subscription until a snapshot shows it: a question it asked or a
 *   finish in that time is the snapshot's first reading, which takes it silently. Its creation frame carries the status
 *   it began with, kept apart from what a pane was last told as (`born`): that baseline stays the snapshot's, as for any
 *   pane, and only web push is handed the creation status, to alert a first change from (`onBaseline`'s `created`).
 *
 * Status frames are flat (`{event:"pane.agent_status_changed", data:{pane_id, agent_status, ...}}`)
 * while structure frames carry a snake_case `data.type` - both shapes below parse only
 * what the live server actually sends.
 */

const RECONNECT_MIN_MS = 250;
const RECONNECT_MAX_MS = 5_000;
const BACKSTOP_INTERVAL_MS = 60_000;
const RECONCILE_DEBOUNCE_MS = 500;
const SNAPSHOT_RETRY_MS = 5_000;
/**
 * A snapshot is answered on its own connection and can overtake events herdr sent before it
 * (working, then idle, both still unread when the snapshot already said idle). What a
 * snapshot is about to replay waits this long first, and an event that came in meanwhile wins.
 */
const REPLAY_SETTLE_MS = 150;

export interface StatusCollectorHandlers {
  /** `replay.askedAt`: when the snapshot the replayed status was read from was asked for (`Date.now()`) */
  onStatus: (paneId: string, status: AgentStatus, agent: string | null, replay?: { before: AgentStatus; agent: string | null; askedAt?: number }, time?: CoreStatusTime) => void;
  /**
   * `newer`: panes with an event or an exit since the snapshot was asked for, whose reading here is older than that.
   * `askedAt`: when it was asked for (`Date.now()`).
   * `created`: the status each pane this snapshot reads first began with, from its creation frame, for web push alone
   * (the panes' baseline is this snapshot's, as for any pane)
   * `tabs`: the windows those panes are in, whose names web push adds to an alert (packages/protocol/notify-policy.ts)
   */
  onBaseline: (panes: readonly HerdrPane[], newer: ReadonlySet<string>, askedAt: number, created: ReadonlyMap<string, AgentStatus>, tabs: readonly TabInfo[]) => void;
  onResync?: (panes: readonly HerdrPane[], newer: ReadonlySet<string>, askedAt: number) => void;
  onReconciled?: (panes: readonly HerdrPane[], refreshed?: boolean) => boolean | void;
  onPaneEnded: (paneId: string) => void;
  /**
   * A pane closed with no exit frame (herdr's `pane.close`, hc's `terminal.kill`): what it held goes,
   * but nothing ended by itself, so no "terminal ended" alert. It can follow `onPaneEnded` for a
   * program that ended and whose pane then closed.
   */
  onPaneClosed?: (paneId: string) => void;
  onPaneMoved?: (previousPaneId: string, paneId: string, status: AgentStatus) => void;
  /** Activity queued under the old name before a move can date the next finish.
   * It cannot identify a live agent, answer a question or release input there. */
  onMovedWork?: (previousPaneId: string, status: "working" | "blocked") => void;
  /**
   * herdr-core's holder died and took every terminal's program with it (an OOM killer, hc 0.1.23): each
   * terminal also closes or comes back as a shell, without a "terminal ended" alert of its own. Told once
   * per terminal it ended, in one burst.
   */
  onHolderLost?: () => void;
  onStructureChange: () => void;
  /**
   * A herdr that died closes it, while its socket file can stay behind; a file replaced meanwhile names none.
   */
  herdrLive?: { boundary?: HerdrLifetime; identity: () => string | null; onChange: (identity: string | null) => void };
  onFocus?: (paneId: string, passing: boolean) => void;
}

/** How the collector reaches herdr: client.ts's `collectorHerdr`, given by the caller so that this file loads no runtime code and formal/status-collector.tla.ts can run it. */
export interface CollectorHerdr {
  subscribe: (typeof collectorHerdr)["subscribe"];
  snapshot: () => Promise<{ panes: HerdrPane[]; tabs?: readonly TabInfo[] }>;
}

export interface StatusCollectorDeps extends CollectorHerdr {
  /** Whether a focus is one herdr gives only for a moment, while a pane moves. None: every focus is a person's. */
  focusFromMove: (paneId: string) => boolean;
  reconnectMinMs: number;
  reconnectMaxMs: number;
  backstopMs: number;
  debounceMs: number;
  snapshotRetryMs: number;
  replaySettleMs: number;
  clock: CollectorClock;
}

/** The collector's time; `after` and `every` return what cancels them. formal/status-collector.tla.ts gives its own. */
export interface CollectorClock { now(): number; after(ms: number, run: () => void): () => void; every(ms: number, run: () => void): () => void }

const realClock: CollectorClock = {
  now: () => Date.now(),
  after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  every: (ms, run) => { const timer = setInterval(run, ms); return () => clearInterval(timer); },
};

const DEFAULT_DEPS: Omit<StatusCollectorDeps, keyof CollectorHerdr> = {
  focusFromMove: () => false,
  reconnectMinMs: RECONNECT_MIN_MS,
  reconnectMaxMs: RECONNECT_MAX_MS,
  backstopMs: BACKSTOP_INTERVAL_MS,
  debounceMs: RECONCILE_DEBOUNCE_MS,
  snapshotRetryMs: SNAPSHOT_RETRY_MS,
  replaySettleMs: REPLAY_SETTLE_MS,
  clock: realClock,
};

export interface StatusCollector {
  ready: Promise<void>;
  structureReady: Promise<void>;
  focusReady: Promise<void>;
  trackPane: (paneId: string) => void;
  refresh: () => void;
  stop: () => void;
}

/**
 * Start each client read after the first collector attempt settles, without sharing its result or awaiting subscriptions.
 * This is only for host startup: after a herdr replacement, the collector resyncs and tells clients to read again.
 */
export function firstCollectorRead() {
  let started = false;
  let pending: Promise<void> | undefined;
  return {
    track<T>(read: Promise<T>): Promise<T> {
      if (!started) {
        started = true;
        const settled = () => { pending = undefined; };
        pending = read.then(settled, settled);
      }
      return read;
    },
    before<T>(read: () => Promise<T>): Promise<T> {
      return pending?.then(read) ?? read();
    },
  };
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

type StatusFields = { pane_id?: unknown; agent_status?: unknown; agent?: unknown };

/** Both live events and structure frames carry the same open status vocabulary. */
function statusData(data: StatusFields | undefined) {
  if (!nonempty(data?.pane_id) || !nonempty(data.agent_status)) return null;
  if (data.agent != null && !nonempty(data.agent)) return null;
  return { paneId: data.pane_id, status: data.agent_status, agent: data.agent ?? null };
}

/**
 * `displayAgent` is the line a plugin reports for the agent (`report-metadata --display-agent`), absent from the frame when none is.
 */
export function parseStatusFrame(frame: EventFrame): { paneId: string; status: AgentStatus; agent: string | null; displayAgent: string | null; time?: CoreStatusTime } | null {
  if (frame.event !== "pane.agent_status_changed") return null;
  const data = frame.data as StatusFields & { display_agent?: unknown; core_status_time?: { state?: unknown; status_ms?: unknown } | null } | undefined;
  const status = statusData(data);
  if (!status || !data) return null;
  const time = statusTime(data.core_status_time?.state, data.core_status_time?.status_ms);
  return { ...status, displayAgent: typeof data.display_agent === "string" ? data.display_agent : null, ...(time ? { time } : {}) };
}

export type StructureEvent =
  | { kind: "pane-ended"; paneId: string }
  | { kind: "holder-lost" }
  | { kind: "structure-changed"; closed?: string; moved?: { previousPaneId: string; paneId: string; status: AgentStatus; agent: string | null }; created?: { paneId: string; status: AgentStatus }; scopedClose?: true };

export function parseFocusFrame(frame: EventFrame): string | null {
  const data = frame.data as { type?: unknown; pane_id?: unknown } | undefined;
  return data?.type === "pane_focused" && nonempty(data.pane_id) ? data.pane_id : null;
}

export function parseStructureFrame(frame: EventFrame): StructureEvent | null {
  const data = frame.data as { type?: unknown; pane_id?: unknown; previous_pane_id?: unknown; pane?: StatusFields } | undefined;
  switch (data?.type) {
    case "pane_exited":
      return nonempty(data.pane_id) ? { kind: "pane-ended", paneId: data.pane_id } : null;
    case "holder_lost":
      return { kind: "holder-lost" };
    case "pane_closed":
      return nonempty(data.pane_id) ? { kind: "structure-changed", closed: data.pane_id } : { kind: "structure-changed" };
    case "pane_moved": {
      const status = statusData(data.pane);
      return nonempty(data.previous_pane_id) && status
        ? { kind: "structure-changed", moved: { previousPaneId: data.previous_pane_id, ...status } }
        : { kind: "structure-changed" };
    }
    case "pane_created": {
      // herdr-core names only the ID here, so only legacy herdr can supply a baseline.
      const status = statusData(data.pane);
      return status ? { kind: "structure-changed", created: { paneId: status.paneId, status: status.status } } : { kind: "structure-changed" };
    }
    case "pane_updated":
    case "workspace_created":
    case "workspace_updated":
    case "workspace_metadata_updated":
    case "workspace_renamed":
    case "workspace_moved":
    case "workspace_reordered":
    case "worktree_created":
    case "worktree_opened":
    case "tab_created":
    case "tab_renamed":
    case "tab_moved":
    case "layout_updated":
      return { kind: "structure-changed" };
    case "workspace_closed":
    case "worktree_removed":
    case "tab_closed":
      return { kind: "structure-changed", scopedClose: true };
    default:
      return null;
  }
}

/** An acknowledgement names no herdr. If the socket changed between the attempt and
 * its answer, close even a healthy connection and reopen rather than guess its peer. */
function collectorLifetime(connect: CollectorHerdr["subscribe"], boundary: HerdrLifetime) {
  const streams = new Map<() => void, string | null>();
  function current() {
    const now = boundary.observe();
    // Anonymous from startup can work unnamed. A formerly identified server going
    // unreadable cannot authenticate its queued frames until it is identified again.
    for (const [lose, opened] of streams) if ((now === null && boundary.known !== null) || opened !== now) lose();
    return now;
  }
  function subscribe(requests: Parameters<typeof connect>[0], handlers: Parameters<typeof connect>[1], onLive?: (identity: string | null) => void) {
    const opened = current();
    const batch = boundary.frameBatch();
    const live = () => { current(); return streams.has(lose); };
    const connection = connect(requests, {
      ...handlers,
      onStarted: () => { if (live()) { onLive?.(opened ?? null); handlers.onStarted?.(); } },
      onEvent: (frame) => batch(() => { if (live()) handlers.onEvent(frame); }),
      onClose: () => { if (streams.delete(lose)) handlers.onClose?.(); },
    });
    function lose() {
      streams.delete(lose);
      connection.close();
      handlers.onClose?.();
    }
    streams.set(lose, opened);
    return { close() { streams.delete(lose); connection.close(); } };
  }
  return { current, subscribe };
}

function resilientSubscription(
  deps: Pick<StatusCollectorDeps, "reconnectMinMs" | "reconnectMaxMs" | "clock"> & Pick<ReturnType<typeof collectorLifetime>, "subscribe">,
  subscriptions: Parameters<CollectorHerdr["subscribe"]>[0],
  onEvent: (frame: EventFrame) => void,
  onRestart: () => void,
  isStopped: () => boolean,
  onFirstStart?: () => void,
  onLive?: (identity: string | null) => void,
  onLost?: () => void,
): { close: () => void } {
  let subscription: Subscription | null = null;
  let cancelRetry: (() => void) | null = null;
  let delay = deps.reconnectMinMs;
  let attempted = false;

  const open = (): void => {
    cancelRetry = null;
    if (isStopped()) return;
    const retry = attempted;
    attempted = true;
    subscription = deps.subscribe(subscriptions, {
      onEvent,
      onStarted: () => {
        delay = deps.reconnectMinMs;
        if (retry) onRestart();
        else onFirstStart?.();
      },
      onError: logSubscriptionError,
      onClose: () => {
        subscription = null;
        onLive?.(null);
        onLost?.();
        if (isStopped()) return;
        cancelRetry = deps.clock.after(delay, open);
        delay = Math.min(delay * 2, deps.reconnectMaxMs);
      },
    }, onLive);
  };
  open();

  return {
    close() {
      cancelRetry?.();
      cancelRetry = null;
      const current = subscription;
      subscription = null;
      current?.close();
      onLive?.(null);
    },
  };
}

function codeOf(error: Error): string {
  return error.name === "HerdrError" ? (error as HerdrError).code : "error";
}

function logSubscriptionError(error: Error): void {
  const code = codeOf(error);
  if (code === "connect_failed" || code === "socket_error") return;
  console.error(`herdr events: ${code}: ${error.message}`);
}

export function startStatusCollector(handlers: StatusCollectorHandlers, given: CollectorHerdr & Partial<StatusCollectorDeps>): StatusCollector {
  const deps: StatusCollectorDeps = { ...DEFAULT_DEPS, ...given };
  const ready = Promise.withResolvers<void>();
  const structureStarted = Promise.withResolvers<void>();
  let stopped = false;
  let statusSubscription: Subscription | null = null;
  let subscribedPaneIds = new Set<string>();
  // Lifecycle and status streams can overtake one another. Only a new
  // subscription can vouch for a reused ID. A move can still carry activity.
  const retired = new Map<string, "closed" | "moved">();
  let reconciling = false;
  let reconcilePending = false;
  let cancelReconcile: (() => void) | null = null;
  let cancelStructure: (() => void) | null = null;
  let recovering = false;
  let replacementBaseline = false;
  let statusGeneration = 0;
  let resyncFor: number | null = null;
  let statusEvents = 0;
  const lastEventOf = new Map<string, number>();
  const heard = new Map<string, { status: AgentStatus; agent: string | null }>();
  const actedOn = new Map<string, number>();
  const trackedPanes = new Map<string, number>();
  const exitedAt = new Map<string, number>();
  const focusedAt = new Map<string, number>();
  /** what each pane created while this listens began as, and when its frame was read, until a snapshot reads it */
  const born = new Map<string, { status: AgentStatus; seq: number }>();
  /**
   * when a pane may last have gone with no frame naming it: a workspace, worktree or tab closed (such a close names none
   * of its panes), or the lifecycle connection was lost
   */
  let unnamedCloseAt = 0;
  let gap = false;
  let replayFor: number | null = null;
  let statusStarted = false;
  /** whether the lifecycle subscription's first start came yet, and a snapshot was read before it came */
  let structureLive = false;
  let haveBaseline = false;
  let refreshPending = false;
  let reconnectAfterReplacement = false;
  // Keep the first roster throughout the unobserved window: each pane's terminal and place. A move inside one
  // workspace keeps the pane ID and changes only its tab, so the post-start roster compares the place too.
  let beforeStructure: Map<string, string> | null = null;
  const placeOf = (pane: HerdrPane): string => `${pane.terminal_id}\0${pane.workspace_id}\0${pane.tab_id}`;
  let deferredDiscovery = false;
  /**
   * each pane's `display_agent` as last heard. A plugin's new line for an agent comes only as a
   * status event, of the same status (live, herdr 0.9.3), and no lifecycle event says it
   */
  const displayAgents = new Map<string, string | null>();

  const onFocus = handlers.onFocus;
  const subscriptions = [
    { type: "workspace.created" },
    { type: "workspace.updated" },
    { type: "workspace.metadata_updated" },
    { type: "workspace.renamed" },
    { type: "workspace.moved" },
    { type: "workspace.reordered" },
    { type: "workspace.closed" },
    { type: "worktree.created" },
    { type: "worktree.opened" },
    { type: "worktree.removed" },
    { type: "tab.created" },
    { type: "tab.closed" },
    { type: "tab.renamed" },
    { type: "tab.moved" },
    { type: "pane.created" },
    { type: "pane.closed" },
    { type: "pane.exited" },
    { type: "pane.updated" },
    { type: "pane.moved" },
    { type: "layout.updated" },
    ...(onFocus ? [{ type: "pane.focused" }] : []),
  ];

  function closeStatusSubscription(): void {
    statusStarted = false;
    subscribedPaneIds = new Set();
    retired.clear();
    statusSubscription?.close();
    statusSubscription = null;
  }

  const boundary = handlers.herdrLive?.boundary ?? new HerdrLifetime(handlers.herdrLive?.identity ?? (() => null));
  const lifetime = collectorLifetime(deps.subscribe, boundary);
  const unbind = boundary.onReplace(() => {
    closeStatusSubscription();
    recovering = false; // Work observed after replacement is a normal short gap, not an outage.
    replacementBaseline = true;
    reconnectAfterReplacement = true;
    beforeStructure = null;
    deferredDiscovery = false;
    replayFor = resyncFor = null;
    for (const history of [heard, lastEventOf, actedOn, exitedAt, focusedAt, born, displayAgents]) history.clear();
    // A replacement is not a pane exit. The native verification is retired by its owner.
    trackedPanes.clear();
  });
  const streams = { ...deps, subscribe: lifetime.subscribe };

  function openStatusSubscription(paneIds: readonly string[]): void {
    if (stopped || paneIds.length === 0) return;
    subscribedPaneIds = new Set(paneIds);
    const generation = ++statusGeneration;
    let started = false;
    let refused = false;
    gap = true;
    const subscription = lifetime.subscribe(
      paneIds.map((paneId) => ({ type: "pane.agent_status_changed", pane_id: paneId })),
      {
        onEvent: (frame) => {
          if (statusSubscription !== subscription) return;
          const parsed = parseStatusFrame(frame);
          if (!parsed || !subscribedPaneIds.has(parsed.paneId)) return;
          if (retired.get(parsed.paneId) === "moved" && isAgentBusy(parsed.status)) handlers.onMovedWork?.(parsed.paneId, parsed.status);
          if (retired.has(parsed.paneId)) return;
          lastEventOf.set(parsed.paneId, ++statusEvents);
          heard.set(parsed.paneId, { status: parsed.status, agent: parsed.agent });
          born.delete(parsed.paneId);
          handlers.onStatus(parsed.paneId, parsed.status, parsed.agent, undefined, parsed.time);
          const shown = displayAgents.get(parsed.paneId);
          displayAgents.set(parsed.paneId, parsed.displayAgent);
          if (shown !== undefined && shown !== parsed.displayAgent) scheduleStructureChange();
        },
        // herdr's contract: subscribe, wait until it started, then snapshot. The snapshot
        // that chose these panes came before: one more closes the gap it leaves.
        onStarted: () => {
          started = true;
          if (statusSubscription !== subscription) return;
          statusStarted = true;
          if (recovering) resyncFor = generation;
          else if (gap) replayFor = generation;
          void reconcile();
        },
        onError: (error) => {
          const code = codeOf(error);
          refused = code !== "connect_failed" && code !== "socket_error" && code !== "timeout" && code !== "error";
          logSubscriptionError(error);
        },
        // herdr answers a bad batch (e.g. a pane that vanished between snapshot and
        // subscribe) with an error frame and closes the socket, and closes a subscriber
        // that fell behind (`events_lost`): the whole set is re-subscribed from a fresh
        // snapshot, now rather than after the debounce, and what was missed is resynced.
        // One herdr refused before it started lost no events of its own: the gap it leaves
        // is the short one between two subscriptions. One that could not connect says
        // nothing of how long nobody listened, and recovers like a lost one
        onClose: () => {
          if (statusSubscription !== subscription || stopped) return;
          closeStatusSubscription();
          if (started || !refused) recovering = true;
          void reconcile();
        },
      },
    );
    statusSubscription = subscription;
  }

  async function reconcile(): Promise<void> {
    if (stopped) return;
    if (reconciling) {
      reconcilePending = true;
      return;
    }
    reconciling = true;
    const identity = lifetime.current();
    // as HerdrLifetime.checkpoint: a herdr can be replaced and become unreadable again while a read is out
    const epoch = boundary.epoch;
    const stale = (): boolean => identity !== lifetime.current() || epoch !== boundary.epoch;
    const askedBeforeStructure = !structureLive;
    const resync = resyncFor;
    resyncFor = null;
    const replay = replayFor;
    replayFor = null;
    const askedAt = statusEvents;
    const askedTime = deps.clock.now();
    try {
      if (identity === null && boundary.known !== null) throw new Error("previously identified herdr is unavailable");
      const snapshot = await deps.snapshot();
      if (stopped) return;
      if (stale()) { reconcilePending = true; return; }
      // an exit since the snapshot was asked for is newer than it too. A focus is not: work that
      // ended during a loss is still to be settled, or it would read as going on for good
      const newer = new Set([...lastEventOf, ...actedOn].filter(([, seq]) => seq > askedAt).map(([paneId]) => paneId));
      const paneIds = snapshot.panes.map((pane) => pane.pane_id);
      // A client can already have read a pane created or moved, unheard, before the structure subscription started.
      // Refresh once for the batch, without treating any pane's first status as a transition.
      const previousRoster = beforeStructure;
      const missedChange = !askedBeforeStructure && previousRoster !== null && snapshot.panes.some((pane) => {
        const before = previousRoster.get(pane.pane_id);
        return before === undefined ? !born.has(pane.pane_id) : before !== placeOf(pane);
      });
      beforeStructure = askedBeforeStructure ? previousRoster ?? new Map(snapshot.panes.map(pane => [pane.pane_id, placeOf(pane)])) : null;
      // a snapshot asked for before then may list a new pane that went (or, after a herdr started again, another pane
      // under its ID), and the snapshot asked for after may come after the alert's wait: it tells no first change, as for
      // any pane
      const closedSince = unnamedCloseAt > askedAt;
      const created = new Map<string, AgentStatus>();
      for (const paneId of paneIds) {
        const began = born.get(paneId);
        if (began === undefined || newer.has(paneId)) continue;
        if (!closedSince) created.set(paneId, began.status);
        born.delete(paneId);
      }
      for (const [paneId, began] of born) if (began.seq <= askedAt && !paneIds.includes(paneId)) born.delete(paneId);
      handlers.onBaseline(snapshot.panes, newer, askedTime, created, snapshot.tabs ?? []);
      for (const pane of snapshot.panes) if (!displayAgents.has(pane.pane_id)) displayAgents.set(pane.pane_id, pane.display_agent ?? null);
      // Seed the hub from the replacement's first reading, not its post-subscribe
      // reading. A frame or a replay can then finish work in this lifetime.
      // After a stream loss even an empty roster can answer a pre-start request.
      const resynced = replacementBaseline
        || resync !== null && resync === statusGeneration && statusSubscription !== null;
      if (resynced) {
        recovering = false;
        handlers.onResync?.(snapshot.panes, newer, askedTime);
        for (const pane of snapshot.panes) if (!newer.has(pane.pane_id)) displayAgents.set(pane.pane_id, pane.display_agent ?? null);
      }
      const refreshed = resynced || missedChange || refreshPending || (!askedBeforeStructure && deferredDiscovery);
      refreshPending = false;
      haveBaseline = true;
      replacementBaseline = false;
      for (const [paneId, seq] of trackedPanes) {
        if (seq <= askedAt && !paneIds.includes(paneId)) {
          trackedPanes.delete(paneId);
          actedOn.set(paneId, ++statusEvents);
          heard.delete(paneId);
          handlers.onPaneEnded(paneId);
        }
      }
      const sameSet =
        retired.size === 0 && paneIds.length === subscribedPaneIds.size && paneIds.every((id) => subscribedPaneIds.has(id));
      const leaving = !sameSet && statusStarted && !recovering && !resynced;
      const afterGap = !resynced && !recovering && replay !== null && replay === statusGeneration && statusSubscription !== null;
      const replaying = afterGap || leaving;
      if (resynced || afterGap) gap = false;
      const newerThan = (paneId: string, seq: number): boolean => Math.max(lastEventOf.get(paneId) ?? 0, actedOn.get(paneId) ?? 0, focusedAt.get(paneId) ?? 0) > seq;
      const replays: HerdrPane[] = [];
      for (const pane of snapshot.panes) {
        const focusOnly = resynced && Math.max(lastEventOf.get(pane.pane_id) ?? 0, actedOn.get(pane.pane_id) ?? 0) <= askedAt;
        if (newerThan(pane.pane_id, askedAt) && !focusOnly) continue;
        const before = heard.get(pane.pane_id);
        if (before === undefined || resynced) heard.set(pane.pane_id, { status: pane.agent_status, agent: pane.agent ?? null });
        else if (replaying && before.status !== pane.agent_status) replays.push(pane);
      }
      if (replays.length > 0 || leaving) {
        const generation = statusGeneration;
        await new Promise<void>((resolve) => { deps.clock.after(deps.replaySettleMs, resolve); });
        if (stopped) return;
        if (stale()) { reconcilePending = true; return; }
        const still = !recovering && generation === statusGeneration && statusSubscription !== null;
        for (const pane of still ? replays : []) {
          const before = heard.get(pane.pane_id);
          if (newerThan(pane.pane_id, askedAt) || before === undefined || before.status === pane.agent_status) continue;
          const agent = pane.agent ?? null;
          heard.set(pane.pane_id, { status: pane.agent_status, agent });
          handlers.onStatus(pane.pane_id, pane.agent_status, agent, { before: before.status, agent: before.agent, askedAt: askedTime }, pane.core_status_time);
        }
      }
      // A focus since the ask outranks this snapshot, not the change it shows: one asked for after the focus tells it.
      if (afterGap && snapshot.panes.some(({ pane_id, agent_status }) => (focusedAt.get(pane_id) ?? 0) > askedAt
        && Math.max(lastEventOf.get(pane_id) ?? 0, actedOn.get(pane_id) ?? 0) <= askedAt
        && (heard.get(pane_id)?.status ?? agent_status) !== agent_status)) {
        replayFor = statusGeneration;
        reconcilePending = true;
      }
      const discovered = handlers.onReconciled?.(snapshot.panes.filter((pane) => !newerThan(pane.pane_id, askedAt)), refreshed || askedBeforeStructure);
      if (refreshed || (discovered && !askedBeforeStructure)) {
        deferredDiscovery = false;
        handlers.onStructureChange();
      } else if (discovered) deferredDiscovery = true;
      for (const [paneId, seq] of lastEventOf) if (seq <= askedAt && !paneIds.includes(paneId)) lastEventOf.delete(paneId);
      for (const paneId of [...heard.keys()]) if (!paneIds.includes(paneId) && (lastEventOf.get(paneId) ?? 0) <= askedAt) heard.delete(paneId);
      for (const [paneId, seq] of actedOn) if (seq <= askedAt && !paneIds.includes(paneId)) actedOn.delete(paneId);
      for (const [paneId, seq] of exitedAt) if (seq <= askedAt && paneIds.includes(paneId)) exitedAt.delete(paneId);
      for (const [paneId, seq] of focusedAt) if (seq <= askedAt && !paneIds.includes(paneId)) focusedAt.delete(paneId);
      for (const paneId of [...displayAgents.keys()]) if (!paneIds.includes(paneId) && (lastEventOf.get(paneId) ?? 0) <= askedAt) displayAgents.delete(paneId);
      if (sameSet) {
        // A new status stream always asks again at start. An unchanged (including
        // empty) set needs its own follow-up when structure started during this read.
        if (askedBeforeStructure && structureLive) reconcilePending = true;
      } else {
        closeStatusSubscription();
        openStatusSubscription(paneIds);
        if (paneIds.length === 0) gap = false;
      }
      // Ready once caught up: the stream is live and the read its start owes was answered, not only one asked for
      // before it started. An empty roster needs no stream, also once the one that held its last pane is closed.
      if (paneIds.length === 0 || (statusStarted && !gap)) ready.resolve();
    } catch {
      if (!haveBaseline) refreshPending = true;
      if (identity !== lifetime.current()) { reconcilePending = true; return; }
      if (resync !== null && resyncFor === null) resyncFor = resync;
      if (replay !== null && replayFor === null) replayFor = replay;
      if (gap && !recovering) {
        recovering = true;
        replayFor = null;
        if (statusStarted) resyncFor = statusGeneration;
      }
      if (!stopped && cancelReconcile === null) {
        cancelReconcile = deps.clock.after(deps.snapshotRetryMs, () => {
          cancelReconcile = null;
          void reconcile();
        });
      }
    } finally {
      reconciling = false;
      if (reconcilePending && !stopped) {
        reconcilePending = false;
        void reconcile();
      }
    }
  }

  function scheduleStructureChange(): void {
    // Separate from snapshot retry timers: an unreachable herdr must not delay
    // the browser's invalidation, and a continuous burst must not starve it.
    if (stopped || cancelStructure !== null) return;
    cancelStructure = deps.clock.after(deps.debounceMs, () => {
      cancelStructure = null;
      handlers.onStructureChange();
      void reconcile();
    });
  }

  const lifecycleSubscription = resilientSubscription(
    streams,
    subscriptions,
    (frame) => {
      const paneId = parseFocusFrame(frame);
      if (paneId !== null && onFocus) {
        const passing = deps.focusFromMove(paneId);
        if (!passing) focusedAt.set(paneId, ++statusEvents);
        onFocus(paneId, passing);
        return;
      }
      const parsed = parseStructureFrame(frame);
      if (!parsed) return;
      if (parsed.kind === "pane-ended") {
        if (subscribedPaneIds.has(parsed.paneId)) retired.set(parsed.paneId, "closed");
        trackedPanes.delete(parsed.paneId);
        actedOn.set(parsed.paneId, ++statusEvents);
        exitedAt.set(parsed.paneId, statusEvents);
        heard.delete(parsed.paneId);
        born.delete(parsed.paneId);
        handlers.onPaneEnded(parsed.paneId);
      }
      else if (parsed.kind === "holder-lost") handlers.onHolderLost?.();
      else {
        // a move inside one workspace keeps the pane ID: its subscription and status history stay as they are
        if (parsed.moved !== undefined && parsed.moved.previousPaneId !== parsed.moved.paneId) {
          const { previousPaneId, paneId, status, agent } = parsed.moved;
          if (subscribedPaneIds.has(previousPaneId) && !retired.has(previousPaneId)) retired.set(previousPaneId, "moved");
          // Verification was for the old address. Its absence after a move
          // cannot be used as evidence that the program exited.
          trackedPanes.delete(previousPaneId);
          // The lifecycle connection can overtake a queued working/blocked event
          // on the old status connection. The move's active payload advances a
          // resting baseline; a resting payload must not erase unfinished work.
          const before = heard.get(previousPaneId);
          heard.delete(previousPaneId);
          heard.set(paneId, before === undefined || isAgentBusy(status) ? { status, agent } : before);
          // a new pane moved before a snapshot read it is handled from here as any pane is
          born.delete(previousPaneId);
          actedOn.set(previousPaneId, ++statusEvents);
          lastEventOf.set(paneId, statusEvents);
          handlers.onPaneMoved?.(previousPaneId, paneId, status);
        }
        if (parsed.closed !== undefined) {
          if (subscribedPaneIds.has(parsed.closed)) retired.set(parsed.closed, "closed");
          const exited = exitedAt.get(parsed.closed);
          exitedAt.delete(parsed.closed);
          const cleaned = exited !== undefined && Math.max(lastEventOf.get(parsed.closed) ?? 0, trackedPanes.get(parsed.closed) ?? 0) < exited;
          trackedPanes.delete(parsed.closed);
          actedOn.set(parsed.closed, ++statusEvents);
          heard.delete(parsed.closed);
          born.delete(parsed.closed);
          if (!cleaned) handlers.onPaneClosed?.(parsed.closed);
        }
        // a frame read after a snapshot or a subscription already had the pane is older than what they told
        if (parsed.created !== undefined && !heard.has(parsed.created.paneId) && !subscribedPaneIds.has(parsed.created.paneId)) {
          born.set(parsed.created.paneId, { status: parsed.created.status, seq: ++statusEvents });
        }
        if (parsed.scopedClose) unnamedCloseAt = ++statusEvents;
      }
      scheduleStructureChange();
    },
    () => {
      structureLive = true; // The first attempt may have closed without ever starting.
      structureStarted.resolve();
      refreshPending ||= !reconnectAfterReplacement;
      reconnectAfterReplacement = false;
      void reconcile();
    },
    () => stopped,
    // herdr's contract, as for the status subscription: subscribe, wait until it started, then snapshot. A snapshot read
    // before this started cannot tell of a pane made after it and before the start (a tab opened right after the
    // server started), whose creation frame came to no subscription: read the panes again
    () => {
      structureLive = true;
      structureStarted.resolve();
      if (beforeStructure !== null || trackedPanes.size > 0) void reconcile();
    },
    handlers.herdrLive?.onChange,
    // a close or an exit may have gone unheard meanwhile, and a herdr started again reuses pane IDs: no creation frame
    // read before can be told which pane a later snapshot lists under its ID
    () => {
      structureLive = false;
      born.clear();
      unnamedCloseAt = ++statusEvents;
    },
  );

  void reconcile();
  const cancelBackstop = deps.clock.every(deps.backstopMs, () => void reconcile());

  return {
    ready: ready.promise,
    structureReady: structureStarted.promise,
    focusReady: onFocus ? structureStarted.promise : Promise.resolve(),
    trackPane(paneId) {
      lifetime.current();
      trackedPanes.set(paneId, ++statusEvents);
      void reconcile();
    },
    refresh() { void reconcile(); },
    stop() {
      stopped = true;
      unbind();
      cancelReconcile?.();
      cancelStructure?.();
      cancelBackstop();
      lifecycleSubscription.close();
      closeStatusSubscription();
    },
  };
}
