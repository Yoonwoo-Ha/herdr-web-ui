/**
 * Which conversation got a native task, kept so that it can still report once Ovis restarted or its pane moved.
 *
 * A send's binding cannot say it. It names the pane's ID too, which a move changes on Herdr, and what this run of Ovis
 * made up to tell one look at the pane from the next (Claude Code's and Codex's selection, Antigravity's visit), which a
 * restart makes anew. What stays is what the agent itself names, in the terminal the task was sent to:
 * - Claude Code and Codex: the session ID;
 * - Pi: the session file, and the branch its extension names for as long as that Pi runs;
 * - Antigravity: the ledger its process holds locked. One that had no conversation yet is known by its process, and by the
 *   task as the first request of the ledger it then made.
 * The terminal keeps its name across moves and belongs to one lifetime of the runtime, so a pane ID or a terminal given out
 * again is another place.
 */

/** A pane's agent as this host sees it now. */
export interface SeenWorker {
  /** what a send to it is bound to (delegation-target.ts) */
  readonly binding: string;
  readonly place: string;
  /** what names its conversation there, whoever asks and whenever. `null`: it has none yet, or none can be told */
  readonly conversation: string | null;
  /** its process. `null`: it cannot be looked at */
  readonly run: string | null;
}

/**
 * What a task's record keeps of the one it was sent to, hashed: never an input grant, nor the conversation itself. An Ovis
 * from before the last three keeps them in the file and goes by `targetHash`, which a record of its own has alone.
 */
export interface Recipient {
  targetHash?: string;
  placeHash?: string;
  conversationHash?: string;
  /** an agent without a conversation: its process, and the task it was sent */
  openingHash?: string;
}

type Hash = (value: unknown) => string;

export const placeOf = (lifetime: string, terminal: string): string => JSON.stringify([lifetime, terminal]);

/**
 * What names the conversation in an agent's session. The selection of Claude Code and Codex is made up by this run of
 * Ovis. Pi's is the branch, which its own extension names: one session file holds every branch.
 */
const NAMED_BY: ReadonlyMap<string, (value: string, selection: string | undefined) => readonly (string | undefined)[]> = new Map([
  ["claude", value => [value]],
  ["codex", value => [value]],
  ["pi", (value, selection) => [value, selection]],
]);

/** The conversation a Claude Code, Codex or Pi binding names. `null`: it names none that outlasts this run of Ovis. */
export function conversationIn(binding: string): string | null {
  try {
    const [, , occupant] = JSON.parse(binding) as [string, string, string];
    const [, , key] = JSON.parse(occupant) as [string, string, string];
    const [agent, kind, , value, selection] = JSON.parse(key) as string[];
    const names = agent && kind && value ? NAMED_BY.get(agent)?.(value, selection) : undefined;
    return names ? JSON.stringify([agent, kind, ...names]) : null;
  } catch { return null; }
}

/** What to keep of `seen`. `sent`: the task it is sent now, which an agent without a conversation is known by later. */
export function recipientOf({ binding, place, conversation, run }: SeenWorker, hash: Hash, sent?: string): Recipient {
  return { targetHash: hash(binding), placeHash: hash(place),
    ...(conversation !== null && { conversationHash: hash([place, conversation]) }),
    ...(conversation === null && run !== null && sent !== undefined && { openingHash: hash([place, run, sent]) }) };
}

/** Whether `seen` is the conversation the task was sent to. `first`: the first request in its own ledger, where that was read. */
export function isRecipient(kept: Recipient, { binding, place, conversation, run }: SeenWorker, hash: Hash, first: string | null = null): boolean {
  if (kept.targetHash === hash(binding)) return true;
  if (conversation === null) return false;
  return kept.conversationHash === hash([place, conversation])
    || (first !== null && run !== null && kept.openingHash === hash([place, run, first]));
}
