/** Room for a panel beside a pane (components/DocPanel.tsx). */
export const DOC_PANEL_QUERY = "(min-width: 980px)";

export const sidebar = {
  key: "ovis:sidebar-width",
  property: "--sidebar-user-w",
  min: 240,
  max: (viewport: number) => Math.max(240, Math.min(520, Math.floor(viewport / 2))),
};

export type PanelWidth = typeof sidebar;

export function clampWidth(panel: PanelWidth, width: number, max = panel.max(Infinity)): number {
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
