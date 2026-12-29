import { Changed } from "../../../packages/wire/v1-first.ts";
import type { Change } from "../../../packages/wire/v1.ts";
import { uuid, within } from "./outbox.ts";
import { refused } from "./refused.ts";
import { fetch, isOwn, SERVED } from "./way.ts";
import { t } from "./words.ts";

/** What became of a change: the pane it made, or why it was not done. `unsure`: it may have been done. */
export type Outcome = { pane: string | null } | { failed: string; /** Of a worktree, why git refused. */ code?: string; /** It stands open all the same: only nothing was started in it. */ open?: string } | { unsure: true };

/** A new terminal may take ten seconds until something can be typed into it. */
const PATIENCE_MS = 30_000;
/** Git writes a large checkout, or deletes one, as long as a PC lets one request take. */
const GIT_MS = 60_000;
/** So often a move is asked for again, a second apart, where no answer came. */
const AGAIN = 8;

/** The changes that are on their way from this window, each by its PC, and the panes that they made not long ago. */
const asked: string[] = [], made = new Set<string>();
/** Whether `pane` of that PC may be in front in herdr's own window because of what was asked for here, whose answer leads there itself (follow-focus.ts). */
export const isOurs = (address: string, pane: string): boolean => asked.includes(address) || made.has(`${address}|${pane}`);

/** Why a change is not even asked for, or null. */
let refuses = (_address: string, _wanted: Change): string | null => null;
export const guardWith = (by: typeof refuses): void => { refuses = by; };

/** Asks a PC for a change to its workspaces. It has a number: a browser may send it again by itself where the line breaks, and it is done once. */
export async function change(address: string, wanted: Change): Promise<Outcome> {
  // whichever way it was asked for
  const why = refuses(address, wanted);
  if (why !== null) return { failed: why };
  asked.push(address);
  const outcome = await request(address, wanted), ends = (): void => void asked.splice(asked.indexOf(address), 1);
  // the PC may do it yet
  if ("unsure" in outcome) setTimeout(ends, 10_000); else ends();
  if ("pane" in outcome && outcome.pane !== null) {
    const pane = `${address}|${outcome.pane}`;
    made.add(pane);
    setTimeout(() => made.delete(pane), 10_000);
  }
  return outcome;
}

async function request(address: string, wanted: Change): Promise<Outcome> {
  const body = JSON.stringify({ request: uuid(), ...wanted }), signal = within(wanted.do.endsWith("_worktree") || "base" in wanted ? GIT_MS : PATIENCE_MS);
  for (let left = AGAIN; ; left--) try {
    const answer = await fetch(`${address}/v1/layout`, { method: "POST", body, signal });
    // no PC has heard of it
    if (answer.status === 503) return { failed: t.connection.lost };
    const said: unknown = await answer.json();
    if (answer.ok) return Changed.parse(said);
    // what stands before a PC may have lost it with the change on its way, and a PC the program that makes it
    const { code, message, pane } = await refused(said);
    // the PC that serves the page knows all that the page asks for
    if (code === "invalid" && !(SERVED && isOwn(address))) return { failed: t.tooOld };
    // the PC itself does not know, and would say so again
    if (code === "unsure") return { unsure: true };
    if (answer.status < 500 || code === "machine_refused") return { failed: message, code, ...pane !== undefined && { open: pane } };
    throw new Error(message);
  } catch {
    // a PC that knows such a move knows its number too, and does not do it twice: asked again, it says what became of it
    if (!("from" in wanted) || left === 0 || signal.aborted) return { unsure: true };
    await new Promise((go) => { setTimeout(go, 1_000); });
  }
}
