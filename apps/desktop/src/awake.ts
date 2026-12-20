/**
 * The server the app runs writes how many agents work (apps/host/services/desktop-activity.ts); while the setting
 * is on, the server runs and one works, the app holds off system sleep (Electron's powerSaveBlocker,
 * `prevent-app-suspension`: the display may still turn off).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { desktopText, type TextKey } from "./text.ts";

export { DESKTOP_ACTIVITY_FILE } from "../../host/services/desktop-activity.ts";

export interface AwakeSettings {
  whileWorking: boolean;
  onBattery: boolean;
}

/** Until the user chooses: hold the computer awake while an agent works, on power only. */
const DEFAULTS: AwakeSettings = { whileWorking: true, onBattery: false };

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

export function readAwakeSettings(path: string): AwakeSettings {
  const saved = readJson(path) as Partial<Record<keyof AwakeSettings, unknown>> | null;
  return {
    whileWorking: typeof saved?.whileWorking === "boolean" ? saved.whileWorking : DEFAULTS.whileWorking,
    onBattery: typeof saved?.onBattery === "boolean" ? saved.onBattery : DEFAULTS.onBattery,
  };
}

export function writeAwakeSettings(path: string, settings: AwakeSettings): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(settings));
  renameSync(temporary, path);
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export interface DesktopActivitySnapshot {
  readonly working: number;
  readonly blocked: number;
}

export function readDesktopActivity(path: string): DesktopActivitySnapshot {
  const saved = readJson(path) as { working?: unknown; blocked?: unknown } | null;
  return {
    working: nonNegativeInt(saved?.working),
    blocked: nonNegativeInt(saved?.blocked),
  };
}

export function readWorking(path: string): number {
  return readDesktopActivity(path).working;
}

export function badgeText(blocked: number): string {
  if (!Number.isSafeInteger(blocked) || blocked <= 0) return "";
  return blocked > 99 ? "99+" : String(blocked);
}

export function waitingLabel(blocked: number, text: (key: TextKey, values?: Record<string, number>) => string = desktopText("en")): string {
  return blocked === 1 ? text("1 agent waiting for you") : text("{count} agents waiting for you", { count: blocked });
}

export function holdAwake({ settings, working, onBattery, serverRunning }: { settings: AwakeSettings; working: number; onBattery: boolean; serverRunning: boolean }): boolean {
  return settings.whileWorking && serverRunning && working > 0 && (!onBattery || settings.onBattery);
}

export function awakeLabel(working: number, text: (key: TextKey, values?: Record<string, number>) => string = desktopText("en")): string {
  return working === 1 ? text("Keeping this computer awake: 1 agent working") : text("Keeping this computer awake: {count} agents working", { count: working });
}
