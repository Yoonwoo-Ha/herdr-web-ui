import { join } from "node:path";

/**
 * Monochrome sheep icon variant for desktop system trays and menu bars:
 * - "light": off-white glyph (#f4f6fa) on transparent, for dark taskbars and panels
 * - "dark": dark charcoal glyph (#1f2430) on transparent, for light taskbars, panels and macOS template trays
 */
export type DesktopIconTone = "light" | "dark";

export const APP_ICON_FILE = {
  packaged: "icon.png",
  development: "icon-only.png",
} as const;

export const MONO_ICON_FILES: Record<DesktopIconTone, string> = {
  light: "icon-mono-light.png",
  dark: "icon-mono-dark.png",
};

/**
 * Parses `reg query HKCU\...\Themes\Personalize /v SystemUsesLightTheme` output.
 * Windows separates the taskbar/shell theme (`SystemUsesLightTheme`) from app chrome (`AppsUseLightTheme`),
 * so reading it keeps the taskbar and tray icons legible under Windows Custom mode.
 */
export function parseWindowsSystemLightTheme(stdout: string): boolean | null {
  const match = /\bSystemUsesLightTheme\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/i.exec(stdout);
  if (!match) return null;
  const value = Number.parseInt(match[1]!, match[1]!.toLowerCase().startsWith("0x") ? 16 : 10);
  if (!Number.isFinite(value)) return null;
  return value !== 0;
}

export function desktopIconTone(state: {
  platform: NodeJS.Platform;
  systemLightTheme: boolean | null;
  shouldUseDarkColors: boolean;
}): DesktopIconTone {
  if (state.platform === "darwin") return "dark";
  if (state.platform === "win32" && state.systemLightTheme !== null) {
    return state.systemLightTheme ? "dark" : "light";
  }
  return state.shouldUseDarkColors ? "light" : "dark";
}

/**
 * Wraps a theme refresh so only the newest call applies its answer: the startup refresh and
 * the `nativeTheme` "updated" refreshes overlap, and an older `reg.exe` answer that arrives late
 * must not put back the tone a newer one replaced.
 */
export function latestRefresh<T>(read: () => Promise<T>, apply: (value: T) => void): () => Promise<void> {
  let generation = 0;
  return async () => {
    const mine = ++generation;
    const value = await read();
    if (mine === generation) apply(value);
  };
}

/** Full-color Ovis app icon for window frames, taskbars and Linux desktop notifications. */
export function desktopAppIconPath(state: {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
}): string {
  return state.packaged ? join(state.resourcesPath, APP_ICON_FILE.packaged) : join(state.appPath, "assets", APP_ICON_FILE.development);
}

/** Monochrome sheep icon for the system tray / menu bar. */
export function desktopIconPath(state: {
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  tone: DesktopIconTone;
}): string {
  const file = MONO_ICON_FILES[state.tone];
  return state.packaged ? join(state.resourcesPath, file) : join(state.appPath, "assets", file);
}

export function trayIconSize(platform: NodeJS.Platform): number {
  return platform === "darwin" ? 18 : 24;
}

export function isTemplateTrayIcon(platform: NodeJS.Platform): boolean {
  return platform === "darwin";
}
