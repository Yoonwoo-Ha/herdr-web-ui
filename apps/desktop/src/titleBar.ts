/**
 * Integrates the macOS traffic lights into the web header bar (apps/web/src/styles.css
 * `:root[data-mac-title-bar]` and `:root[data-window-controls]`) so the desktop window has
 * no separate OS title bar strip, and drops the left inset while the window is full screen.
 */

export const MAC_TITLE_BAR_HEIGHT = 42;
export const MAC_TRAFFIC_LIGHT_POSITION = { x: 14, y: 14 } as const;
/** Right edge of the three 12pt traffic lights (x=14 + 52pt span); styles.css adds --space-3 after it. */
export const MAC_TITLE_BAR_INSET = 66;

export interface MacTitleBarState {
  readonly height: number;
  readonly inset: number;
  readonly showControls: boolean;
}

export interface MacTitleBarRoot {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  toggleAttribute(name: string, force?: boolean): boolean;
  readonly style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): void;
  };
}

export function macTitleBarWindowOptions(platform: NodeJS.Platform): { titleBarStyle: "hiddenInset"; trafficLightPosition: { x: number; y: number } } | Record<string, never> {
  if (platform !== "darwin") return {};
  return {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: MAC_TRAFFIC_LIGHT_POSITION.x, y: MAC_TRAFFIC_LIGHT_POSITION.y },
  };
}

export function macTitleBarState(platform: NodeJS.Platform, fullScreen: boolean): MacTitleBarState | null {
  if (platform !== "darwin") return null;
  return {
    height: MAC_TITLE_BAR_HEIGHT,
    inset: MAC_TITLE_BAR_INSET,
    showControls: !fullScreen,
  };
}

export function isMacTitleBarState(value: unknown): value is MacTitleBarState {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record["height"] === "number" && Number.isFinite(record["height"]) && record["height"] > 0
    && typeof record["inset"] === "number" && Number.isFinite(record["inset"]) && record["inset"] >= 0
    && typeof record["showControls"] === "boolean";
}

const ARGUMENT_PREFIX = "--ovis-titlebar=";

/** the window's starting state for its preload (webPreferences.additionalArguments), so loading a page never waits on a synchronous IPC */
export function macTitleBarArgument(state: MacTitleBarState | null): string[] {
  return state === null ? [] : [`${ARGUMENT_PREFIX}${JSON.stringify(state)}`];
}

export function macTitleBarFromArgv(argv: readonly string[]): MacTitleBarState | null {
  const raw = argv.find((arg) => arg.startsWith(ARGUMENT_PREFIX));
  if (raw === undefined) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw.slice(ARGUMENT_PREFIX.length)); } catch { return null; }
  return isMacTitleBarState(parsed) ? parsed : null;
}

export function scaledInset(inset: number, zoomFactor = 1): number {
  const safeZoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  return Math.ceil(inset / safeZoom);
}

export function applyMacTitleBar(root: MacTitleBarRoot, state: MacTitleBarState | null, zoomFactor = 1): void {
  if (state === null) {
    root.removeAttribute("data-mac-title-bar");
    root.removeAttribute("data-window-controls");
    root.style.removeProperty("--mac-title-bar-h");
    root.style.removeProperty("--mac-title-bar-inset");
    return;
  }
  root.setAttribute("data-mac-title-bar", "");
  root.style.setProperty("--mac-title-bar-h", `${state.height}px`);
  root.style.setProperty("--mac-title-bar-inset", `${scaledInset(state.inset, zoomFactor)}px`);
  root.toggleAttribute("data-window-controls", state.showControls);
}
