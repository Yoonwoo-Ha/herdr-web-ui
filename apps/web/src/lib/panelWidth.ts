export const FILE_PANEL_DOCK_QUERY = "(min-width: 980px)";

export const sidebar = {
  key: "ovis:sidebar-width",
  property: "--sidebar-user-w",
  direction: 1,
  min: 240,
  max: (viewport: number) => Math.max(240, Math.min(520, Math.floor(viewport / 2))),
};

export const filePanel = {
  key: "ovis:file-panel-width",
  property: "--file-panel-user-w",
  direction: -1,
  min: 320,
  // Keep 320px for the terminal even if the file panel has to shrink below its minimum.
  max: (viewport: number, sidebarWidth: number) => Math.min(
    Math.max(320, Math.min(900, Math.floor(viewport * 0.6))),
    Math.floor(viewport - sidebarWidth - 320),
  ),
};

export type PanelWidth = typeof sidebar | typeof filePanel;

export function clampWidth(panel: PanelWidth, width: number, max = panel.max(Infinity, 0)): number {
  return Math.round(Math.min(max, Math.max(panel.min, width)));
}

export function storedWidth(panel: PanelWidth): number | null {
  try {
    const value = window.localStorage.getItem(panel.key);
    return value !== null && /^\d+$/.test(value) ? clampWidth(panel, Number(value)) : null;
  } catch {
    return null;
  }
}

export function storeWidth(panel: PanelWidth, width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(panel.key);
    else window.localStorage.setItem(panel.key, String(clampWidth(panel, width)));
  } catch {
    /* private mode: the width simply is not remembered */
  }
}
