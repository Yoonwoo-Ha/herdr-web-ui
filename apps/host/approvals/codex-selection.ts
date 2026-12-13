import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isObject, type Json } from "./codex-server-wire.ts";

export const VIEW_CHOICE = "selection.json";
export interface ViewerChoice { readonly threadId: string; readonly selection: string; readonly fresh: boolean }

export function parseViewerMessage(text: string): Json | null {
  try {
    const data: unknown = JSON.parse(text);
    return isObject(data) ? data : null;
  } catch { return null; }
}

export function validViewerId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

export function publishChoice(dir: string, choice: ViewerChoice | null): void {
  const tmp = join(dir, crypto.randomUUID());
  writeFileSync(tmp, JSON.stringify(choice), { flag: "wx", mode: 0o600 });
  renameSync(tmp, join(dir, VIEW_CHOICE));
}

/** A launch-local atomic record. Recheck it synchronously at the write gate
 * even when the filesystem notification is still in the event queue. */
export function viewerSelection(dir: string): ViewerChoice | null {
  let file: number | undefined;
  try {
    file = openSync(join(dir, VIEW_CHOICE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size > 512) return null;
    const choice = parseViewerMessage(readFileSync(file, "utf8"));
    if (!choice) return null;
    const { threadId, selection, fresh } = choice;
    return validViewerId(threadId) && validViewerId(selection) && typeof fresh === "boolean" ? { threadId, selection, fresh } : null;
  } catch { return null; }
  finally { if (file !== undefined) closeSync(file); }
}
