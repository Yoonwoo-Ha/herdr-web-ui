/** What the questions' book needs of the computer: a digest, a new ID, and its journal in the state folder. */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJsonOrUndefined } from "../platform/fs-json.ts";
import { writePrivateState } from "../platform/private-state.ts";
import type { AskPorts } from "./asks.ts";

/** Without a state folder nothing is kept: a restart forgets the questions. */
export function askJournal(stateDir?: string): Pick<AskPorts, "digest" | "newId" | "stored" | "store"> {
  const file = stateDir && join(stateDir, "asks-v1.json");
  return {
    digest: value => createHash("sha256").update(JSON.stringify(value)).digest("hex"),
    newId: () => crypto.randomUUID(),
    stored: () => file ? readJsonOrUndefined(file) : undefined,
    store: rows => {
      // the answer of a record that a power cut took back could be typed a second time. Windows cannot sync a folder
      if (file && !writePrivateState(file, rows).directorySynced && process.platform !== "win32") throw new Error("Could not save the questions durably");
    },
  };
}
