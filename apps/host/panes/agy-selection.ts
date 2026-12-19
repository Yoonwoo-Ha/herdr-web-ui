import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { paneRead } from "../herdr/client.ts";
import { writtenSessions } from "./transcript-state.ts";
import { FileBusyError } from "../platform/file-pool.ts";
import { agyCatalogOffThread, agyDatabasePath, AgyUnavailable } from "../agents/agy/agy.ts";
import { agyFreshSession, agyVisit, resolveAgyStore, sameAgyStore } from "../agents/agy/agy-store.ts";

/** An opaque send guard. A stale transcript or a runtime's last session report is insufficient. */
export function agyBinding(pane: Pick<HerdrPane, "pane_id" | "agent" | "terminal_id">, selection: string | undefined | null, lifetime?: string): string | null {
  return pane.agent === "agy" && pane.terminal_id && lifetime && selection && !process.env["OVIS_HC_MACHINE"]
    ? JSON.stringify(["agy", lifetime, pane.pane_id, pane.terminal_id, selection]) : null;
}

/** Private generation for pane writes and card IDs. Not a session-addressable transport. */
export async function agySelection(paneId: string): Promise<string | null> {
  const pane = { agent: "agy", pane_id: paneId };
  const store = await resolveAgyStore(pane);
  const visit = agyVisit(paneId);
  if (store) {
    const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false, bigint: true });
    const transcript = stat(store.path);
    const path = transcript ? store.path : agyDatabasePath(store.path);
    const file = transcript ?? stat(path);
    if (!file?.isFile() || file.nlink !== 1n) return null;
    if (!transcript) {
      // Before the first turn only the empty catalog has a file identity. Recheck
      // the owner and both paths after reading the SQLite snapshot off-thread.
      try {
        if ((await agyCatalogOffThread(store.path)).indices.size !== 0) return null;
      } catch (error) {
        if (error instanceof AgyUnavailable || error instanceof FileBusyError) return null;
        throw error;
      }
      if (!sameAgyStore(store, await resolveAgyStore(pane)) || visit !== agyVisit(paneId) || stat(store.path)
        || writtenSessions.has(`agy-transcript\0${store.path}`)) return null;
      const current = stat(path);
      if (current?.dev !== file.dev || current.ino !== file.ino) return null;
    }
    return createHash("sha256").update(JSON.stringify([
      visit, store.pid, store.started, store.session, path, String(file.dev), String(file.ino),
    ])).digest("hex");
  }
  // A proven unused process may accept its first message, but never inherit a queued
  // message or answer from a conversation whose lock just disappeared.
  const screen = await paneRead({ paneId, source: "detection", format: "text" });
  const fresh = await agyFreshSession(pane, screen.text);
  return fresh && visit === agyVisit(paneId) ? `${fresh}:${visit}` : null;
}
