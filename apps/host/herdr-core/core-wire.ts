import { HerdrError, type HerdrSubscription, type SubscribeHandlers, type Subscription } from "../herdr/client.ts";
import { type HerdrWire, serveWire } from "../herdr/wire.ts";
import type { ProcessRow } from "../platform/windows-processes.ts";
import { type HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { OPENCODE_UNTITLED_TITLE, paneSession } from "../../../packages/hc/agent-identity.ts";
import { agentOfStatus, type CoreHost, coreHost, effectiveStatus, type FirstTurn, opencodeRecords, type SessionOf, type HcStatus } from "../../../packages/hc/snapshot.ts";
import { type CoreChange, coreModel, type SessionNote } from "../../../packages/hc/core-model.ts";
import { EVENT_LINE_BYTES, openEventStream } from "../../../packages/hc/event-stream.ts";
import { PanePlaces, REMOTE_PANE_READ_SNAPSHOT_MS } from "./core-wire-parts.ts";
import { createAnswers } from "./core-wire-answers.ts";

/**
 * herdr's calls, answered from herdr-core inside this process. The server talks to its runtime through
 * one client (apps/host/herdr/client.ts) whose callers read herdr's session snapshot, panes, screens and
 * status events; this wire is served under the address that client is given (HERDR_SOCKET, a name
 * nothing listens on: apps/host/herdr/wire.ts) and answers the methods a terminal view needs from hc,
 * so none of those callers learns a second runtime (the answers themselves: core-wire-answers.ts):
 *
 * - `ping`, `session.snapshot`, `pane.get`, `agent.get`, `pane.process_info` and `pane.read` from
 *   hc's terminal records, the app's layout document and `terminal.read`;
 * - `pane.send_text` as bytes typed into the terminal, over a short attach stream at the
 *   terminal's own grid (hc has no other way to type raw bytes, and a viewer at the current size
 *   resizes nothing); with `automatic` (a card's answer) as automatic input, which hc holds as no
 *   person's draft;
 * - `pane.send_keys` as those keys' bytes in the same way, or hc's `terminal.keys` for a key that
 *   only hc can encode for the program's keyboard mode; with `direct`, such a key too as the bytes hc
 *   would write (key-encoding.ts `encodeChord`), right after the caller's checks;
 * - `agent.prompt` as hc's `terminal.send` (paste and Enter, refused while the program is blocked, but for
 *   agy's plan review, whose input box takes the reply: snapshot.ts `agyPlanReview`), refused as `input_draft`
 *   once hc dropped a send it held past DRAFT_HOLD_MS (core-wire-parts.ts) for a draft typed in the terminal;
 * - `events.subscribe` from hc's own event stream: status changes per pane, and terminal and layout
 *   changes as herdr's lifecycle events.
 *
 * On a core no Herdr app arranges (its document was never written: the desktop app's own core),
 * Ovis keeps names and a pane's workspace and tab in terminal labels, and the order of workspaces
 * and tabs, each tab's splits and its zoom in a document of its own, `ovis-layout`
 * (layout-doc.ts; `ping` says which in `layout`). Where the app arranges them, they are the app's.
 * hc has no worktrees: `worktree.*` runs git itself and opens a checkout as a workspace of its own
 * (worktrees.ts). Everything else (focus, plugins) is refused as `unsupported`.
 * The live terminal itself is a stream on the server's hc connection (attach-session.ts), which the
 * server runs in place of `herdr terminal attach` (apps/host/core/terminal-process.ts).
 */

/** Ovis's subscription types that are status, not structure. */
const STATUS_EVENT = "pane.agent_status_changed";
const NOT_STRUCTURE = new Set([STATUS_EVENT, "pane.focused", "pane.output_matched"]);

export interface CoreWire {
  /** the address it is served under (wire.ts): the server's HERDR_SOCKET, a name nothing listens on */
  address: string;
  stop: (options?: { drain?: boolean }) => void | Promise<void>;
}

/**
 * `observeSeen`: told each terminal's turn and labels as the events subscription learns them, so the
 * server knows a turn some client marked seen before Ovis is told of a look (seen-label.ts SeenMarker).
 */
export type SeenObserver = (address: string, turn: number, labels: Record<string, string>) => void;

/**
 * `otherMachine`: the terminals are another machine's, reached through this PC's core (machine-scope.ts):
 * their processes and folders are not this PC's, so no process facts are told and no checkout opened,
 * and a Windows PC, which reads what runs in a pane off its own processes, starts no agent there.
 */
export interface AdapterOptions {
  otherMachine?: boolean;
  codexSession?: (paneId: string, pid: number, argv: readonly string[]) => ReturnType<SessionOf>;
  /** the OpenCode sessions whose terminal title this is (opencode.ts `opencodeSessionsTitled`); unset, no OpenCode pane shows a session */
  opencodeTitled?: (terminalTitle: string) => readonly string[];
  /**
   * of these OpenCode sessions, the store's top-level ones in this order, each with whether it has no title (opencode.ts
   * `opencodeRootSessions`); none while the OpenCode in front (`pid`, when hc names it) keeps its tabs on
   */
  opencodeRoots?: (ids: readonly string[], pid: number | null) => readonly { id: string; untitled: boolean }[];
  /** the PC this server runs on; a test names another */
  platform?: NodeJS.Platform;
  /** this PC's process table, read afresh within `timeoutMs` each time; a test stands in for it */
  processTable?: (timeoutMs: number) => Promise<ProcessRow[]>;
  /** what every shell the adapter starts runs in, over the core's own and under a call's `env` (terminal-env.ts) */
  terminalEnv?: () => Promise<Record<string, string>>;
}

/** The sessions a terminal named that it keeps as candidates, the newest last. */
const NAMED_SESSIONS = 32;
const LABEL_DRAIN_MS = 500;
/**
 * A terminal's named OpenCode sessions, space separated, kept on it through a restart of Ovis (docs/herdr-core-layout.md):
 * all of its candidates, about 1 KB at most, since the pane may still show any of them, not only the newest.
 */
export const OPENCODE_SESSIONS_LABEL = "ovis.opencode";

/**
 * Writes a terminal's named OpenCode sessions to its label when they change from what it holds, one
 * terminal's writes in order. A write that fails is tried again on the next change. Once stopped, a
 * write still queued is dropped rather than open a new line to hc after the server closed it.
 */
export function sessionLabeler(hc: Pick<HcConnection, "call">) {
  const written = new Map<string, string>();
  const queue = new Map<string, Promise<void>>();
  let accepting = true;
  let stopped = false;
  let draining: Promise<void> | undefined;
  const label = (address: string, kept: string, named: readonly string[]) => {
    const value = named.join(" ");
    if (!accepting || value === (written.get(address) ?? kept)) return;
    written.set(address, value);
    const run = (queue.get(address) ?? Promise.resolve())
      .then(async () => { if (!stopped) await hc.call("terminal.label", { terminal: address, labels: { [OPENCODE_SESSIONS_LABEL]: value } }); })
      .then(() => {}, () => { if (written.get(address) === value) written.delete(address); });
    queue.set(address, run);
    void run.then(() => { if (queue.get(address) === run) queue.delete(address); });
  };
  const stop: CoreWire["stop"] = (options) => {
    accepting = false;
    if (!options?.drain || queue.size === 0) { stopped = true; return; }
    if (stopped) return;
    draining ??= (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.all(queue.values()),
          new Promise<void>((resolve) => { timer = setTimeout(resolve, LABEL_DRAIN_MS); }),
        ]);
      } finally {
        stopped = true;
        clearTimeout(timer);
      }
    })();
    return draining;
  };
  return { label, forget: (address: string) => written.delete(address), stop };
}

/** herdr-core's answers to herdr's calls, served nowhere yet: `startCoreWire` serves them under an address. */
export function coreWire(hc: HcConnection, observeSeen?: SeenObserver, options: AdapterOptions = {}): { wire: HerdrWire; stop: CoreWire["stop"] } {
  // the turn each terminal had when this server first saw it: without `herdr.seen`, a turn that
  // ended since is done, in the snapshot and the events alike (snapshot.ts `shownStatusOf`)
  const firstTurns = new Map<string, number>();
  const places = new PanePlaces(options.otherMachine ? REMOTE_PANE_READ_SNAPSHOT_MS : null);
  const firstTurn = (terminal: { address: string; turn?: number }): number => {
    if (!firstTurns.has(terminal.address)) firstTurns.set(terminal.address, terminal.turn ?? 0);
    return firstTurns.get(terminal.address)!;
  };
  // the OpenCode sessions each terminal named while they were pending (snapshot.ts `opencodeRecords`),
  // in every snapshot and status event, so a turn that ended between two snapshots is still one. A
  // terminal first seen running OpenCode starts from the sessions its `ovis.opencode` label kept, so
  // one that rests through a restart of Ovis still shows its session; an empty entry is a terminal
  // seen without OpenCode, whose label is cleared and never read again.
  const sessions = new Map<string, string[]>();
  // terminals whose last records named several sessions at once (OpenCode's tabs on): none of them is known to be on
  // screen until a single one is named again
  const severalNamed = new Set<string>();
  const sessionLabels = sessionLabeler(hc);
  const noteSession = (address: string, status: HcStatus | null | undefined, records: unknown, labels: Readonly<Record<string, string>> | undefined): readonly string[] => {
    const kept = labels?.[OPENCODE_SESSIONS_LABEL] ?? "";
    if (agentOfStatus(status) !== "opencode") {
      sessions.set(address, []);
      severalNamed.delete(address);
      sessionLabels.label(address, kept, []);
      return [];
    }
    const pending = opencodeRecords(records);
    if (pending.length > 1) severalNamed.add(address);
    else if (pending.length === 1) severalNamed.delete(address);
    const before = sessions.get(address) ?? kept.split(" ").filter((id) => id !== "");
    const named = [...before.filter((id) => !pending.includes(id)), ...pending].slice(-NAMED_SESSIONS);
    sessions.set(address, named);
    sessionLabels.label(address, kept, named);
    return named;
  };
  // the sessions a terminal named and those whose title it shows, decided in agent-identity.ts `paneSession`
  const sessionOf: SessionOf = (terminal) => {
    const front = terminal.foreground;
    if (!options.otherMachine && options.codexSession) {
      const selected = options.codexSession(terminal.address, front?.pid ?? 0, front?.argv ?? []);
      if (selected) return selected;
    }
    const status = effectiveStatus(terminal.status, terminal.records);
    const named = noteSession(terminal.address, status, terminal.records, terminal.labels);
    const titled = named.length === 0 || !terminal.title || !options.opencodeTitled ? [] : options.opencodeTitled(terminal.title);
    const ambiguous = terminal.title === OPENCODE_UNTITLED_TITLE || titled.length > 1;
    const roots = ambiguous && named.length > 0 && !severalNamed.has(terminal.address) && options.opencodeRoots
      ? options.opencodeRoots(named, front?.pid ?? null) : [];
    return paneSession(agentOfStatus(status), { named, titled, pending: opencodeRecords(terminal.records), roots });
  };
  const forgetTurns = (live: ReadonlySet<string>) => {
    for (const address of firstTurns.keys()) if (!live.has(address)) firstTurns.delete(address);
    for (const address of sessions.keys()) {
      if (live.has(address)) continue;
      sessions.delete(address);
      severalNamed.delete(address);
      sessionLabels.forget(address);
    }
  };
  // every events subscription open now, told when the layout changed without an hc event
  const layoutWatchers = new Set<() => void>();
  const answers = createAnswers(hc, firstTurn, forgetTurns, options, () => { for (const watcher of layoutWatchers) watcher(); }, places, sessionOf);
  const host = coreHost(options.otherMachine, options.platform);
  // every subscription open now: a stop ends each one, its hc side closed and its subscriber told once, as the
  // socket's close told every client it held, a focus-only one with no hc stream of its own too
  const open = new Set<() => void>();
  return {
    wire: {
      call: (method, params, handOff, beforeWrite) => answers({ method, params, handOff, beforeWrite }),
      subscribe: (subscriptions, handlers) => {
        let ended = false;
        let inner: Subscription | null = null;
        const end = () => {
          if (ended) return;
          ended = true;
          open.delete(stopOne);
          handlers.onClose?.();
        };
        const stopOne = () => { inner?.close(); end(); };
        open.add(stopOne);
        inner = subscribe(hc, subscriptions, { ...handlers, onClose: end }, firstTurn, host, layoutWatchers, places, observeSeen, noteSession);
        if (ended) inner.close();
        return { close: () => { if (ended) return; ended = true; open.delete(stopOne); inner?.close(); } };
      },
    },
    stop: (options) => {
      for (const stopOne of [...open]) stopOne();
      return sessionLabels.stop(options);
    },
  };
}

/** herdr-core's answers served under `address` in this process (apps/host/herdr/wire.ts), until `stop`. */
export function startCoreWire(hc: HcConnection, address: string, observeSeen?: SeenObserver, options: AdapterOptions = {}): CoreWire & { wire: HerdrWire } {
  const core = coreWire(hc, observeSeen, options);
  const unserve = serveWire(address, core.wire);
  return {
    address,
    wire: core.wire,
    stop: (options) => {
      unserve();
      return core.stop(options);
    },
  };
}

/** herdr's lifecycle event, and its `type`, for each change of a terminal or the layout. */
const LIFECYCLE = {
  created: ["pane.created", "pane_created"],
  exited: ["pane.exited", "pane_exited"],
  closed: ["pane.closed", "pane_closed"],
  updated: ["pane.updated", "pane_updated"],
  layout: ["layout.updated", "layout_updated"],
  // herdr has none: herdr-core alone has a holder whose loss ends every terminal at once
  holder_lost: ["server.holder_lost", "holder_lost"],
} as const;

/**
 * An events subscription: `onStarted` once hc's own stream is open, so nothing that happens after the
 * server's next snapshot is missed, then herdr's events for what hc reports. A subscriber that fell
 * behind on hc (`missed`), or a line to hc that ended, ends it (`onClose`): the status collector
 * subscribes again and reads what it missed from a fresh snapshot.
 */
function subscribe(hc: HcConnection, subscriptions: readonly HerdrSubscription[], handlers: SubscribeHandlers, firstTurn: FirstTurn, host: CoreHost, layoutWatchers: Set<() => void>, places: PanePlaces, observeSeen?: SeenObserver, noteSession?: SessionNote): Subscription {
  let closed = false;
  let unsubscribe: (() => void) | null = null;
  void stream();
  return {
    close() {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      unsubscribe = null;
    },
  };

  async function stream(): Promise<void> {
    const statusPanes = new Set(subscriptions.flatMap((entry) => entry["type"] === STATUS_EVENT && typeof entry["pane_id"] === "string" ? [entry["pane_id"]] : []));
    const structure = subscriptions.some((entry) => typeof entry["type"] === "string" && !NOT_STRUCTURE.has(entry["type"]));
    const ack = () => { if (!closed) handlers.onStarted?.(); };
    if (statusPanes.size === 0 && !structure) {
      // focus only: hc has no focus to report, and the subscription stays open as herdr's does
      ack();
      return;
    }
    let acknowledged = false;
    const queued: { event: string; data: Record<string, unknown> }[] = [];
    let ended = false;
    const emit = (event: string, data: Record<string, unknown>) => {
      if (closed) return;
      if (acknowledged) handlers.onEvent({ event, data });
      else queued.push({ event, data });
    };
    /** Ends the subscription on both sides: hc's stream goes, and the subscriber hears the end once, after any failure. */
    const end = (failure?: HerdrError) => {
      if (ended) return;
      ended = true;
      unsubscribe?.();
      unsubscribe = null;
      if (closed) return;
      closed = true;
      if (failure) handlers.onError?.(failure);
      handlers.onClose?.();
    };
    const lifecycle = (change: Exclude<CoreChange, { type: "status" }>) => {
      const [event, type] = LIFECYCLE[change.type];
      if (structure) emit(event, { type, ...("terminal" in change && change.terminal ? { pane_id: change.terminal } : {}) });
    };
    const tell = (change: Extract<CoreChange, { type: "status" }>) => {
      if (statusPanes.has(change.terminal)) emit(STATUS_EVENT, { pane_id: change.terminal, agent_status: change.shown, agent: change.agent, core_status_time: change.core_status_time });
    };
    const deliver = (changes: readonly CoreChange[]) => {
      for (const change of changes) {
        if (change.type === "status") tell(change);
        else lifecycle(change);
      }
    };
    const model = coreModel({ firstTurn, host, observeSeen, noteSession });
    try {
      await hc.hello();
      // closed while hc said hello (a stop of the wire, or the subscriber's own close): no stream is opened for it
      if (ended || closed) { end(); return; }
      const { result, channel } = await openEventStream(hc, {
        event: (event) => {
          places.hear(event);
          if (!ended) deliver(model.event(event));
        },
        resync: () => end(),
        tooLong: () => end(new HerdrError("bad_frame", `hc event line exceeds ${EVENT_LINE_BYTES} bytes`, true)),
      });
      deliver(model.seed(result.terminals));
      // the subscriber went, or hc's stream did (`missed` can come with the answer), before the
      // acknowledgement: nothing is started, and hc's stream goes too
      if (ended || closed) {
        void channel.close();
        end();
        return;
      }
      // a change hc has no event for (a late git answer): the rows refresh as for a label
      const layoutChanged = () => lifecycle({ type: "layout" });
      if (structure) layoutWatchers.add(layoutChanged);
      places.hearingChanged(true);
      let hearing = true;
      unsubscribe = () => {
        if (hearing) places.hearingChanged(false);
        hearing = false;
        layoutWatchers.delete(layoutChanged);
        void channel.close();
      };
      ack();
      acknowledged = true;
      for (const frame of queued) emit(frame.event, frame.data);
      queued.length = 0;
    } catch (error) {
      // whatever kept hc's stream from opening, the collector retries as it does for a herdr it cannot reach
      const message = error instanceof HcError ? error.message : "herdr-core could not open its event stream";
      if (!(error instanceof HcError)) console.error("herdr-core wire: events.subscribe failed:", error);
      end(new HerdrError("connect_failed", message, true));
    }
  }
}
