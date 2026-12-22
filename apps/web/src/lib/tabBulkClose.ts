import type { HerdrTab, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { pinnedFirst, pinnedTabIds } from "./tabPins.ts";

export type TabCloseScope = "others" | "right";

/**
 * The tabs a bulk close was offered over, as they stood when its menu opened: each tab's id with the ids of the terminals
 * it held. A tab close ends the tab's processes, so a bulk close closes none but these: a tab that came, moved into
 * reach or changed its terminals since (herdr gives a new tab the id of a closed one) is not one the user chose.
 */
export type TabOffer = readonly (readonly string[])[];

type OfferedPane = { tab_id: string; terminal_id?: string | undefined };

const held = (panes: readonly OfferedPane[], tabId: string): string[] =>
  [tabId, ...panes.filter((pane) => pane.tab_id === tabId).map((pane) => pane.terminal_id ?? "").sort((a, b) => a.localeCompare(b))];

export function offeredTabs(panes: readonly OfferedPane[], tabs: readonly { tab_id: string }[]): TabOffer {
  return tabs.map((tab) => held(panes, tab.tab_id));
}

/** The tabs of `tabs` that the offer named and that hold the terminals they held then, in the order of `tabs`. */
export function stillOffered<T extends { tab_id: string }>(offer: TabOffer, panes: readonly OfferedPane[], tabs: readonly T[]): T[] {
  const named = new Set(offer.map((entry) => JSON.stringify(entry)));
  return tabs.filter((tab) => named.has(JSON.stringify(held(panes, tab.tab_id))));
}

/**
 * The tabs a bulk close takes from `tabId`, in the order the row draws them: every other tab, or the ones after it.
 * Never the tab itself, and never one `kept` holds back (a pinned tab, a tab holding a locked agent).
 */
export function bulkCloseTabs<T extends { tab_id: string }>(row: readonly T[], tabId: string, scope: TabCloseScope, kept: (tab: T) => boolean): T[] {
  const at = row.findIndex((tab) => tab.tab_id === tabId);
  if (at < 0) return [];
  return row.filter((tab, index) => (scope === "others" ? index !== at : index > at) && !kept(tab));
}

/**
 * The tabs a bulk close asked on `tabId` closes on this PC: those of its workspace's row as the tab strip draws it
 * (a Collie's, `lead`, then pinned tabs first), less the pinned ones and the ones holding a locked agent. The strip's menu and the command
 * palette both ask here, so neither offers nor closes what the other would not.
 */
export function tabsToBulkClose(snapshot: Pick<SessionSnapshot, "tabs" | "panes">, machineId: string, tabId: string, scope: TabCloseScope, pins: readonly string[], paneLocked: (paneId: string) => boolean, lead?: ReadonlySet<string>): HerdrTab[] {
  const workspaceId = snapshot.tabs.find((tab) => tab.tab_id === tabId)?.workspace_id;
  if (workspaceId === undefined) return [];
  const pinned = pinnedTabIds(pins, machineId, snapshot.panes);
  const row = pinnedFirst(snapshot.tabs.filter((tab) => tab.workspace_id === workspaceId), pinned, lead);
  return bulkCloseTabs(row, tabId, scope, (tab) => pinned.has(tab.tab_id) || snapshot.panes.some((pane) => pane.tab_id === tab.tab_id && paneLocked(pane.pane_id)));
}
