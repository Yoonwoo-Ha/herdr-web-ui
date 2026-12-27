import { Changed } from "../protocol/v1-first.ts";
import type { Change } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { refused } from "./refused.ts";
import { fetch, isOwn, SERVED } from "./way.ts";
import { t } from "./words.ts";

/** What became of a change: the pane it made, or why it was not done. `unsure`: it may have been done. */
export type Outcome = { pane: string | null } | { failed: string; /** Of a worktree, why git refused. */ code?: string } | { unsure: true };

/** A new terminal may take ten seconds until something can be typed into it. */
const PATIENCE_MS = 30_000;
/** Git writes a large checkout, or deletes one, as long as a PC lets one request take. */
const GIT_MS = 60_000;

/** Why a change is not even asked for, or null. */
let refuses = (_address: string, _wanted: Change): string | null => null;
export const guardWith = (by: typeof refuses): void => { refuses = by; };

/** Asks a PC for a change to its workspaces. It is never sent again by itself: the list tells what was done. */
export async function change(address: string, wanted: Change): Promise<Outcome> {
  // whichever way it was asked for
  const why = refuses(address, wanted);
  if (why !== null) return { failed: why };
  try {
    const answer = await fetch(`${address}/v1/layout`, { method: "POST", body: JSON.stringify(wanted), signal: within(wanted.do.endsWith("_worktree") || "base" in wanted ? GIT_MS : PATIENCE_MS) });
    // no PC has heard of it
    if (answer.status === 503) return { failed: t.connection.lost };
    const said: unknown = await answer.json();
    if (answer.ok) return Changed.parse(said);
    // what stands before a PC may have lost it with the change on its way, and a PC the program that makes it
    const { code, message } = await refused(said);
    // the PC that serves the page knows all that the page asks for
    if (code === "invalid" && !(SERVED && isOwn(address))) return { failed: t.tooOld };
    return answer.status >= 500 && code !== "machine_refused" ? { unsure: true } : { failed: message, code };
  } catch { return { unsure: true }; }
}
