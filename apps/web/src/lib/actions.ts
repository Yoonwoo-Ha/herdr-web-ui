import type { SplitPaneDirection } from "../../../../packages/protocol/protocol.ts";
import type { ZoomMode } from "./layoutMap.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { TelemetryAction, TelemetryActionSource, TelemetryViewSource } from "../../../../packages/protocol/telemetry.ts";

/** `machine_id`: the PC saved here at that address, which the add reaches again rather than saving a second one */
export interface AddPcPreset { destination: string; name?: string; machine_id?: string }

export type PaneView = "chat" | "terminal";

export interface PaneControls {
  focusInput: () => void;
  scrollPage: (direction: -1 | 1) => void;
}

export interface AppActions {
  selectPane: (paneId: string, focusInput?: boolean) => void;
  selectAdjacentPane: (direction: -1 | 1) => void;
  selectAdjacentTab: (direction: -1 | 1) => void;
  selectTabNumber: (number: number) => void;
  selectAdjacentWorkspace: (direction: -1 | 1) => void;
  /** the agent before or after the open one in the Agents list's order, on any PC it shows */
  selectAdjacentAgent: (direction: -1 | 1) => void;
  setView: (view: PaneView, source: TelemetryViewSource | null) => void;
  toggleView: (source: TelemetryViewSource) => void;
  counted?: (action: TelemetryAction, source: TelemetryActionSource) => void;
  focusInput: () => void;
  scrollPage: (direction: -1 | 1) => void;
  openNewSession: () => void;
  /** `collie`: the agent it starts is called as the project's Collie (lib/collie.ts) */
  openNewTab: (target?: { machineId: string; workspaceId: string; collie?: boolean }) => void;
  renameTab: () => void;
  openTerminalTab: (target?: { machineId: string; workspaceId: string }) => Promise<void>;
  moveTabToWorkspace: (target: { machineId: string; tabId: string; workspaceId: string; notice?: boolean }) => Promise<void>;
  openSessionHistory: (target?: { machineId: string; workspaceId: string; agent?: string | null | undefined; scope?: "pane" | "workspace"; paneId?: string }) => void;
  openWorktree?: (mode: "create" | "open") => void;
  openPalette: (query?: string) => void;
  agentStarted: (machineId: string, paneId: string) => void;
  openFind: () => void;
  openSettings: () => void;
  openAddPc: (preset?: AddPcPreset) => void;
  /** a PC's setup (`update`: its bridge's update), or a paired PC selected */
  connectPc: (machine: Machine, update?: boolean) => void;
  toggleSidebar: () => void;
  openSidebarFilter: () => void;
  /**
   * Sort workspaces by name: herdr's own workspace order on the PC rewritten once, A to Z with the pinned ones first
   * (lib/workspaceOrder.ts nameSortedOrder), so herdr's sidebar shows it too. null on a watching device; the caller
   * offers it only where the PC's layout lets Ovis arrange workspaces (LayoutOffer `arrange`)
   */
  sortWorkspacesByName: ((machineId: string) => void) | null;
  toggleTheme: () => void;
  /** Sign out of token/device authentication; null for automatic local/Tailscale access. */
  lock: (() => Promise<void>) | null;
  enableNotifications: (() => void) | null;
  refresh: () => void;
  openFiles: (() => void) | null;
  reopenPanel?: (() => void) | null;
  openLocalPage: ((url: string) => void) | null;
  searchConversation: (() => void) | null;
  /**
   * herdr's split beside the selected pane (its prefix+v and prefix+-), null without a pane. The
   * selection stays on this pane, as herdr's --no-focus keeps its focus, unless `focus` asks for
   * the new pane: then herdr focuses it and the app opens it.
   */
  splitPane: ((direction: SplitPaneDirection, focus?: boolean) => void) | null;
  zoomPane: ((mode: ZoomMode) => void) | null;
  toggleZoom: (() => void) | null;
  /**
   * The Close pane shortcut and palette row: the selected pane's own menu's Close (PaneCanvas), with
   * its confirmation for a busy pane or a workspace's last one, and nothing for a locked pane. null
   * without a pane and on a watching device
   */
  closePane: (() => void) | null;
  /**
   * The Close tab shortcut and palette row: the open tab's own Close, as its row's menu has it (TabStrip), or the
   * pane's menu where the tab has no row (PaneCanvas), with the same confirmation, and nothing for a tab holding a
   * locked pane. null without a pane and on a watching device
   */
  closeTab: (() => void) | null;
  /**
   * The palette's Close other tabs and Close tabs to the right: the open tab's own bulk closes, as its row's menu has
   * them (TabStrip), with the same question, and the same tabs left open: a pinned tab, a tab holding a locked agent.
   * null where Close tab is
   */
  closeOtherTabs: (() => void) | null;
  closeTabsToRight: (() => void) | null;
  /**
   * A sidebar agent row's Rename tab and Close tab: they select the row's pane, then ask its tab row (or the pane's
   * menu where the tab has no row) as the palette's Rename tab and Close tab do, with the same inline rename,
   * confirmation and lock check. null where that cannot be asked: a watching device or during the setup guide
   */
  renameTabOf: ((target: { machineId: string; paneId: string }) => void) | null;
  closeTabOf: ((target: { machineId: string; paneId: string }) => void) | null;
}
