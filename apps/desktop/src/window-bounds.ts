/**
 * Remembers the desktop window's last size, position and maximized state across restarts,
 * keeping a restored window reachable when a display has been disconnected or resized.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const WINDOW_BOUNDS_FILE = "window-bounds.json";
export const DEFAULT_WINDOW_WIDTH = 1280;
export const DEFAULT_WINDOW_HEIGHT = 820;
export const MIN_WINDOW_WIDTH = 420;
export const MIN_WINDOW_HEIGHT = 480;

const MIN_VISIBLE_WIDTH = 120;
const MIN_VISIBLE_HEIGHT = 60;

export interface DisplayRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WindowBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly maximized: boolean;
  /** Of the page that it showed, which is there before the next one is drawn. */
  readonly color?: string;
}

function finiteInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function clampSize(value: number, min: number, max: number | undefined): number {
  const capped = max !== undefined && max > 0 ? Math.min(value, max) : value;
  return Math.max(min, capped);
}

export function readWindowBounds(path: string): WindowBounds | null {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const width = finiteInt(record["width"]);
  const height = finiteInt(record["height"]);
  if (width === null || height === null || width < MIN_WINDOW_WIDTH || height < MIN_WINDOW_HEIGHT) return null;
  const x = finiteInt(record["x"]);
  const y = finiteInt(record["y"]);
  const hasPosition = x !== null && y !== null;
  const maximized = record["maximized"] === true, color = record["color"];
  return { ...(hasPosition ? { x, y } : {}), width, height, maximized, ...(typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color) ? { color } : {}) };
}

export function writeWindowBounds(path: string, bounds: WindowBounds): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, JSON.stringify(bounds));
  renameSync(temporary, path);
}

function visibleOn(bounds: { x: number; y: number; width: number; height: number }, area: DisplayRect): boolean {
  const overlapX = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
  const overlapY = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
  const titleBarReachable = bounds.y >= area.y - 16 && bounds.y <= area.y + area.height - MIN_VISIBLE_HEIGHT;
  return overlapX >= MIN_VISIBLE_WIDTH && overlapY >= MIN_VISIBLE_HEIGHT && titleBarReachable;
}

export function resolveWindowBounds(saved: WindowBounds | null, workAreas: readonly DisplayRect[]): WindowBounds {
  const primary = workAreas[0];
  if (saved === null) {
    return {
      width: clampSize(DEFAULT_WINDOW_WIDTH, MIN_WINDOW_WIDTH, primary?.width),
      height: clampSize(DEFAULT_WINDOW_HEIGHT, MIN_WINDOW_HEIGHT, primary?.height),
      maximized: false,
    };
  }
  if (saved.x !== undefined && saved.y !== undefined && workAreas.length > 0) {
    const match = workAreas.find((area) => visibleOn({ x: saved.x!, y: saved.y!, width: saved.width, height: saved.height }, area));
    if (match) {
      const width = clampSize(saved.width, MIN_WINDOW_WIDTH, match.width);
      const height = clampSize(saved.height, MIN_WINDOW_HEIGHT, match.height);
      const y = Math.max(match.y, saved.y);
      if (visibleOn({ x: saved.x, y, width, height }, match)) {
        return { x: saved.x, y, width, height, maximized: saved.maximized };
      }
    }
    return {
      width: clampSize(saved.width, MIN_WINDOW_WIDTH, primary?.width),
      height: clampSize(saved.height, MIN_WINDOW_HEIGHT, primary?.height),
      maximized: saved.maximized,
    };
  }
  return {
    ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    width: clampSize(saved.width, MIN_WINDOW_WIDTH, primary?.width),
    height: clampSize(saved.height, MIN_WINDOW_HEIGHT, primary?.height),
    maximized: saved.maximized,
  };
}
