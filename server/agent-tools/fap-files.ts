import { appendFileSync, existsSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { privateDir, writePrivate } from "./runs.ts";

/**
 * A child's FAP files (spec: Receipts and watching): `events.ndjson`, one line per event as the face tells it, and each turn's
 * `result.json`, written once when the turn ends. Kept in the agent tools' private folder until the child is closed.
 */
/** the most one child's events file holds: past it, its lines are no longer kept (the stream still tells them) */
const EVENTS_BYTES = 1024 * 1024;
export class FapFiles {
  constructor(private readonly dir: string) {}
  private folder(session: string): string { return join(this.dir, encodeURIComponent(session)); }
  paths(session: string, turn: string): { result_path: string; events_path: string } {
    const folder = this.folder(session);
    return { result_path: join(folder, "turns", encodeURIComponent(turn), "result.json"), events_path: join(folder, "events.ndjson") };
  }
  event(session: string, line: object): void {
    privateDir(this.folder(session));
    const file = join(this.folder(session), "events.ndjson");
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= EVENTS_BYTES) return;
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  }
  result(session: string, turn: string, view: object): void {
    const path = this.paths(session, turn).result_path;
    if (existsSync(path)) return;
    privateDir(dirname(path));
    writePrivate(path, JSON.stringify(view));
  }
  drop(session: string): void { rmSync(this.folder(session), { recursive: true, force: true }); }
}
