import { randomBytes } from "node:crypto";
import { logAccess } from "../platform/connection-diagnostics.ts";
import { MoveJournalFile } from "./account-move-journal.ts";
import { AccountMove, type MovePorts } from "./account-move.ts";

type Owned = "journal" | "clock" | "newId" | "switched";

/** AccountMove as this PC runs it: with the journal of its state folder, its own clock and random ids. */
export function openAccountMove({ stateDir, sibling, ...ports }: Omit<MovePorts, Owned> & { readonly stateDir: string; readonly sibling: string | null }): AccountMove {
  return new AccountMove({
    ...ports, journal: new MoveJournalFile(stateDir, sibling), newId: () => randomBytes(16).toString("hex"),
    switched: () => logAccess({ event: "account.binding.moved" }),
    clock: {
      now: () => new Date(),
      later: (retry, ms) => {
        const timer = setTimeout(retry, ms);
        timer.unref();
        return () => clearTimeout(timer);
      },
    },
  });
}
