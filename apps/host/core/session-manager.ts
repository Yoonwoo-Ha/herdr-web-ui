import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { HerdrError, paneClose, paneMoveToNewTab, ping, sessionSnapshot, tabClose, tabCreate, workspaceClose, workspaceCreate } from "../herdr/client.ts";
import { attachableIdentity } from "../herdr/terminal-select.ts";
import { firstCollectorRead } from "../herdr-host/collector.ts";
import { HerdrLifetime } from "../herdr-host/herdr-lifetime.ts";
import { finishHerdrIdentity, herdrLifetime } from "../panes/finishes.ts";
import { forgetPaneTranscriptState } from "../panes/transcript-state.ts";
import type { OrderSequence } from "../platform/order-sequence.ts";

export interface NewPane {
  workspaceId?: string;
  cwd?: string;
  label?: string;
  env?: Record<string, string>;
}

interface Projections {
  readonly stopped: boolean;
  readonly orderSequence: OrderSequence | undefined;
  read(current: () => boolean): Promise<SessionSnapshot>;
  delivery(snapshot: SessionSnapshot): SessionSnapshot;
  passive(snapshot: SessionSnapshot): SessionSnapshot;
  display(snapshot: SessionSnapshot): SessionSnapshot;
}

/**
 * One runtime boundary for the host's collector, attachments, input and status readers.
 * Only herdr owns the roster. A pane ID and a successful attach probe belong to one lifetime.
 */
export class SessionManager {
  readonly lifetime: HerdrLifetime;
  readonly startup = firstCollectorRead();
  private live: string | null = null;

  constructor(private readonly identify: () => string | null = finishHerdrIdentity) {
    this.lifetime = new HerdrLifetime(identify);
  }

  /** The collector confirms the socket belongs to a live server. A leftover socket alone proves nothing. */
  get herdrLive() {
    return {
      boundary: this.lifetime,
      identity: () => this.lifetime.observe(),
      onChange: (identity: string | null) => { this.live = identity; },
    };
  }

  readonly currentHerdrLifetime = (): string | undefined => {
    const identity = this.lifetime.observe();
    return identity === null || identity !== this.live ? undefined : herdrLifetime(identity);
  };

  readonly captureLifetime = () => this.lifetime.capture();

  attachSupport(override: boolean | (() => Promise<boolean>) | undefined, sidecar: boolean) {
    let probed: { supported: boolean; current: () => boolean } | undefined;
    const terminalAttachKnown = (): boolean | null => {
      if (typeof override === "boolean") return override;
      return probed?.current() ? probed.supported : null;
    };
    const terminalAttach = async (): Promise<boolean> => {
      const known = terminalAttachKnown();
      if (known !== null) return known;
      const current = this.captureLifetime();
      const supported = typeof override === "function" ? await override() : attachableIdentity(await ping(), sidecar).terminal_attach !== false;
      if (!current()) throw new HerdrError("connect_failed", "herdr changed while checking terminal support");
      probed = { supported, current };
      return supported;
    };
    return { terminalAttachKnown, terminalAttach };
  }

  /** Bind the status hub's projections once. Only an active read can advance a turn or release queued input. */
  snapshots(status: Projections) {
    const { lifetime } = this;
    // A send checks the reported status and reads the screen itself. A display card can outlive its prompt.
    const deliverySnapshot = async (): Promise<SessionSnapshot> => {
      const { identity, current } = lifetime.checkpoint();
      if (identity === null && lifetime.known !== null) throw new HerdrError("connect_failed", "The previously identified herdr is unavailable");
      const order = status.orderSequence?.read();
      const snapshot = await status.read(current);
      if (!current()) return deliverySnapshot();
      const settled = status.delivery({ ...snapshot, ...(identity === null ? {} : { herdr_lifetime: herdrLifetime(identity) }) });
      return order ? { ...settled, ...order } : settled;
    };
    const clientSnapshot = async (): Promise<SessionSnapshot> => {
      const { identity, current } = lifetime.checkpoint();
      // An unidentified socket can still answer a display read, but cannot inherit local pane state or authorize input.
      if (identity === null && lifetime.known !== null) {
        const epoch = lifetime.epoch, roster = await sessionSnapshot();
        return lifetime.observe() === null && lifetime.epoch === epoch ? roster : clientSnapshot();
      }
      let raw: SessionSnapshot;
      try { raw = await this.startup.before(deliverySnapshot); }
      catch (error) { if (!current()) return clientSnapshot(); throw error; }
      return current() ? status.display(raw) : clientSnapshot();
    };
    const passiveSnapshot = async (): Promise<SessionSnapshot> => {
      if (status.stopped) throw new HerdrError("connect_failed", "The status hub stopped");
      // Sample directly. Observing a replacement would reset the pending queue on a watcher's behalf.
      const identity = this.identify(), epoch = lifetime.epoch;
      const settled = () => this.identify() === identity && identity === lifetime.known && epoch === lifetime.epoch;
      if (!settled()) return sessionSnapshot();
      const order = status.orderSequence?.read();
      const raw = await sessionSnapshot();
      if (status.stopped) throw new HerdrError("connect_failed", "The status hub stopped");
      if (!settled()) return raw;
      return status.display(status.passive({
        ...raw,
        ...(identity === null ? {} : { herdr_lifetime: herdrLifetime(identity) }),
        ...order,
      }));
    };
    return { clientSnapshot, passiveSnapshot, deliverySnapshot };
  }

  /** Never carry a newly created pane or a pending move over to a replacement runtime. */
  async create({ workspaceId, ...options }: NewPane, current = this.captureLifetime()) {
    const created = workspaceId === undefined ? await workspaceCreate(options, undefined, current) : await tabCreate({ ...options, workspaceId }, undefined, current);
    if (!current()) throw new HerdrError("connect_failed", "The previous herdr created a pane, but its IDs are no longer current");
    return { workspace_id: created.tab.workspace_id, pane_id: created.root_pane.pane_id, terminal_id: created.root_pane.terminal_id };
  }

  /** A workspace close has no per-pane exit. The collector announces pane and tab closures itself. */
  async close(target: { paneId: string } | { tabId: string } | { workspaceId: string; group: boolean; changed: () => void }): Promise<void> {
    const current = this.captureLifetime();
    if ("workspaceId" in target) {
      await workspaceClose(target.workspaceId, undefined, target.group, current);
      target.changed();
    } else if ("tabId" in target) {
      await tabClose(target.tabId, undefined, current);
    } else {
      await paneClose(target.paneId, undefined, current);
      if (current()) forgetPaneTranscriptState(target.paneId);
    }
  }

  async moveTab(tabId: string, workspaceId: string) {
    const current = this.captureLifetime();
    const snapshot = await sessionSnapshot();
    if (!current()) throw new HerdrError("connect_failed", "herdr changed while moving the tab");
    const tab = snapshot.tabs.find((candidate) => candidate.tab_id === tabId);
    if (!tab) return "tab_not_found";
    if (tab.workspace_id === workspaceId) return "same_workspace";
    const panes = snapshot.panes.filter((pane) => pane.tab_id === tabId);
    if (panes.length !== 1 || !panes[0]) return "multi_pane_tab";
    // An unnamed tab's label is its current place in the row. Leave it unnamed after the move.
    const place = snapshot.tabs.filter((candidate) => candidate.workspace_id === tab.workspace_id).indexOf(tab) + 1;
    const named = tab.label.trim();
    const label = named === "" || named === String(place) ? null : named;
    const moved = await paneMoveToNewTab(panes[0].pane_id, workspaceId, label, undefined, current);
    if (!current()) throw new HerdrError("connect_failed", "The previous herdr moved the tab, but its IDs are no longer current");
    return { pane_id: moved.pane.pane_id, tab_id: moved.pane.tab_id };
  }
}
