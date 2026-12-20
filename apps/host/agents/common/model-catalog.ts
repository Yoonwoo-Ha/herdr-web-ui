import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { Stats } from "node:fs";

export type ModelCatalogStat = Pick<Stats, "mtimeMs" | "ctimeMs" | "size">;

/** The fingerprint shared by catalog readers and transcript-version checks. */
export function modelCatalogFingerprint(stat: ModelCatalogStat): string {
  return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
}

/**
 * Read a regular catalog file without blocking on a FIFO or accepting a file larger than its
 * caller's limit. The extra byte detects a file that grew after fstat.
 */
export function readModelCatalogText(path: string, maxBytes: number): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes) + 1);
    let length = 0;
    for (let count = 1; count > 0 && length < buffer.length; length += count) {
      count = readSync(fd, buffer, length, buffer.length - length, null);
    }
    return length > stat.size ? null : buffer.subarray(0, length).toString("utf8");
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/** Project a catalog's flat `{ id, contextWindow }` entries to valid, positive windows. */
export function flatModelWindows(list: unknown): Map<string, number> {
  const models = new Map<string, number>();
  if (!Array.isArray(list)) return models;
  for (const value of list) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
    const model = value as { id?: unknown; contextWindow?: unknown };
    if (typeof model.id !== "string") continue;
    const window = model.contextWindow;
    if (typeof window !== "number" || !Number.isFinite(window) || window <= 0) continue;
    models.set(model.id, window);
  }
  return models;
}
