import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { paneRead } from "../herdr/client.ts";
import { writtenSessions } from "./transcript-state.ts";
import { FileBusyError } from "../platform/file-pool.ts";
import { agyCatalogOffThread, agyDatabasePath, AgyUnavailable } from "../agents/agy/agy.ts";
import { agyFreshSession, agyOpeningVisit, agyVisit, agyVisitStore, resolveAgyStore, sameAgyStore, type AgyStore } from "../agents/agy/agy-store.ts";
import { agyFirstRequest } from "../agents/agy/agy-delivery.ts";

/** An opaque send guard. A stale transcript or a runtime's last session report is insufficient. */
export function agyBinding(pane: Pick<HerdrPane, "pane_id" | "agent" | "terminal_id">, selection: string | undefined | null, lifetime?: string): string | null {
  return pane.agent === "agy" && pane.terminal_id && lifetime && selection && !process.env["OVIS_HC_MACHINE"]
    ? JSON.stringify(["agy", lifetime, pane.pane_id, pane.terminal_id, selection]) : null;
}

function fileSelection(visit: string | undefined, store: AgyStore, path: string, file: { dev: bigint; ino: bigint }) {
  return createHash("sha256").update(JSON.stringify([
    visit, store.pid, store.started, store.session, path, String(file.dev), String(file.ino),
  ])).digest("hex");
}

/** What a conversation was selected as before its first turn: the unused process it began in, and its empty catalog. */
function agyOrigins(id: string, store: AgyStore, visit: string) {
  const empty = agyOpeningVisit(id);
  const path = agyDatabasePath(store.path);
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return {
    unused: empty ? `unwritten:agy:${id}:${store.pid}:${store.started}:${empty}` : null,
    catalog: file?.isFile() && file.nlink === 1n ? fileSelection(visit, store, path, file) : null,
  };
}

/**
 * Whether the conversation bound as `now` is the one bound as `before`, which Agy has since given its empty catalog or its
 * first turn. An unused Agy that shows a conversation with turns may have resumed any: that proves nothing.
 */
export async function agySameConversation(pane: HerdrPane, lifetime: string, before: string, now: string): Promise<boolean> {
  const id = pane.pane_id;
  const store = await resolveAgyStore(pane);
  const visit = agyVisit(id);
  if (!store || !visit || agyBinding(pane, await agySelection(id), lifetime) !== now || agyVisit(id) !== visit) return false;
  const { unused, catalog } = agyOrigins(id, store, visit);
  const used = lstatSync(store.path, { throwIfNoEntry: false }) !== undefined;
  return agyBinding(pane, used ? catalog : unused, lifetime) === before;
}

/**
 * The ledger of the conversation `binding` selected, also one Agy has not written yet. Unlike the visit in that binding
 * it is Agy's own, so another run of Ovis reads the same. Null for an Agy with no conversation, and once a later look saw another.
 */
export function agyLedger(paneId: string, binding: string): string | null {
  const store = agyVisitStore(paneId);
  if (!store) return null;
  const [, , , , selection] = JSON.parse(binding) as string[];
  const selected = [store.path, agyDatabasePath(store.path)].some(path => {
    const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    return file && fileSelection(agyVisit(paneId), store, path, file) === selection;
  });
  return selected ? store.path : null;
}

/** The first request in the ledger `binding` selected: what an Agy that had no conversation was sent, if it was sent that. */
export async function agyFirstTask(pane: HerdrPane, lifetime: string, binding: string): Promise<string | null> {
  const id = pane.pane_id;
  const store = await resolveAgyStore(pane);
  const visit = agyVisit(id);
  if (!store?.ledgerIdentity || !visit) return null;
  const request = await agyFirstRequest(store);
  if (!request || agyBinding(pane, await agySelection(id), lifetime) !== binding || agyVisit(id) !== visit) return null;
  return request;
}

/** Private generation for pane writes and card IDs. Not a session-addressable transport. */
export async function agySelection(paneId: string, pasted?: string): Promise<string | null> {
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
    return fileSelection(visit, store, path, file);
  }
  // A proven unused process may accept its first message, but never inherit a queued
  // message or answer from a conversation whose lock just disappeared.
  const screen = await paneRead({ paneId, source: "detection", format: "text" });
  const fresh = await agyFreshSession(pane, screen.text, pasted);
  return fresh && visit === agyVisit(paneId) ? `${fresh}:${visit}` : null;
}
