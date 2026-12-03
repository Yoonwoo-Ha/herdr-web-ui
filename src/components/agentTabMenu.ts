import { Bot, Folder, FolderInput, Pencil, X } from "lucide-react";
import type { HerdrWorkspace } from "../../shared/protocol.ts";
import type { RowMenuItem } from "./RowMenu.tsx";

/**
 * The tab items of a sidebar agent row's menu (#4250), the same in the Agents list and under a workspace, in the tab
 * row's order: Move to workspace…, New tab with agent…, Rename tab and Close tab, so an agent seen in the sidebar is
 * moved, renamed or closed without opening it first. A null action leaves its item out; `watching` shows them
 * disabled, as Mute alerts is, and leaves Close out. Move tab left / right stay in the tab row: outside it they have
 * no meaning.
 */
export function agentTabMenuItems({ move, newTab, rename, close, panes, watching, divided, t }: {
  /** opens the menu's second level, the workspaces (agentTabMoveItems); null for a split tab, as herdr moves a tab only as its one pane */
  move: (() => void) | null;
  newTab: (() => void) | null;
  rename: (() => void) | null;
  /** null for a tab holding a locked agent, as the tab row leaves its Close out */
  close: (() => void) | null;
  /** the tab's panes: a split tab closes as a whole, and its Close says how many go */
  panes: number;
  watching: boolean;
  /** the agent's own items stand above: a divider sets the tab's apart */
  divided: boolean;
  t: (key: string, vars?: Record<string, string | number>) => string;
}): RowMenuItem[] {
  const items: RowMenuItem[] = [
    ...(move === null ? [] : [{ id: "move-workspace", label: t("Move to workspace…"), icon: FolderInput, disabled: watching, run: move }]),
    ...(newTab === null ? [] : [{ id: "new-agent-tab", label: t("New tab with agent…"), icon: Bot, disabled: watching, run: newTab }]),
    ...(rename === null ? [] : [{ id: "rename-tab", label: t("Rename tab"), icon: Pencil, disabled: watching, run: rename }]),
    ...(close === null || watching ? [] : [{ id: "close-tab", label: panes > 1 ? t("Close tab ({n} panes)", { n: panes }) : t("Close tab"), icon: X, danger: true, run: close }]),
  ];
  return divided ? items.map((item, index) => index === 0 ? { ...item, divider: true } : item) : items;
}

/** the second level of Move to workspace…: one item per workspace the tab can go to, as the tab row lists them */
export function agentTabMoveItems(destinations: readonly HerdrWorkspace[], move: (workspaceId: string) => void): RowMenuItem[] {
  return destinations.map((entry) => ({ id: `workspace:${entry.workspace_id}`, label: entry.label, icon: Folder, run: () => move(entry.workspace_id) }));
}
