/**
 * The HTML files whose scripts run as soon as a document panel shows them, because the person pressed Run scripts there
 * once: by PC and full path, in this browser alone, the last `KEPT` of them. The PC ids are the page's own (`local` is
 * the PC whose page is open), so a page hosted for one PC keeps its record apart from another's on the same origin, as
 * the order of PCs does (lib/machineOrder.ts). Stop scripts takes a file out again, and
 * so does a page that takes the keyboard by itself (lib/usePageFocusGuard.ts). It is the file that is remembered, not
 * what it said: a page an agent writes again runs its new scripts too, in the same sandbox as before.
 */
import { browserStorage } from "../../../../next/bridge/lib/firstHints.ts";
import { serverIdOfPath, shellMode } from "../../../../next/bridge/lib/shellMode.ts";

const KEY = "ovis:page-scripts";
const KEPT = 100;

function storageKey(): string {
  const server = shellMode() === "relay" ? serverIdOfPath(window.location.pathname) : null;
  return server === null ? KEY : `${KEY}:${server}`;
}

/** Null for a record this release does not read, which is then not written over. */
function files(): string[] | null {
  try {
    const kept: unknown = JSON.parse(browserStorage()?.getItem(storageKey()) ?? "[]");
    return Array.isArray(kept) && kept.every((item) => typeof item === "string") ? kept : null;
  } catch { return null; }
}
const fileKey = (machineId: string, path: string): string => `${machineId}\n${path}`;

export const scriptsKept = (machineId: string, path: string): boolean => files()?.includes(fileKey(machineId, path)) === true;

export function keepScripts(machineId: string, path: string, run: boolean): void {
  const key = fileKey(machineId, path);
  const kept = files();
  if (kept === null || (!run && !kept.includes(key))) return;
  const next = [...kept.filter((item) => item !== key), ...(run ? [key] : [])].slice(-KEPT);
  try { browserStorage()?.setItem(storageKey(), JSON.stringify(next)); } catch { /* full or blocked: the press holds for this viewer */ }
}
