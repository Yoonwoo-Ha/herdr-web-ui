import { join } from "node:path";
import { readStateDocument, writeStateDocument } from "../platform/state-document.ts";
import type { CollieRow } from "./collies.ts";

const VERSION = 1;

/** The Collies as the state folder keeps them (collies.json); without a folder, or with a newer Ovis's file, only in memory. */
export function collieFile(stateDir: string | undefined): { rows: CollieRow[]; save(rows: readonly CollieRow[]): void } {
  const memory = { rows: [], save() {} };
  if (stateDir === undefined) return memory;
  const path = join(stateDir, "collies.json");
  const said = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "error";
  const rows: CollieRow[] = [];
  let damaged = false;
  try {
    const disk = readStateDocument(path);
    if (disk.kind !== "missing") {
      const kept = disk.kind === "json" ? disk.value as { version?: unknown; collies?: unknown } | null : null;
      if (typeof kept?.version === "number" && kept.version > VERSION) return memory;
      damaged = !Array.isArray(kept?.collies);
      for (const row of Array.isArray(kept?.collies) ? kept.collies as ({ terminal?: unknown; pid?: unknown } | null)[] : []) {
        if (typeof row?.terminal === "string" && typeof row.pid === "number") rows.push({ terminal: row.terminal, pid: row.pid });
      }
    }
  } catch (error) {
    console.error(`Cannot read ${path} (${said(error)}); no agent is known as a Collie`);
    return memory;
  }
  return {
    rows,
    save(next) {
      try {
        writeStateDocument(path, JSON.stringify({ version: VERSION, collies: next }), damaged);
        damaged = false;
      } catch (error) { console.error(`Cannot write ${path} (${said(error)})`); }
    },
  };
}
