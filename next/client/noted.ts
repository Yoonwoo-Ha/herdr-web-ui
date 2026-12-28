import type { Own } from "./drafts.ts";
import { uuid } from "./outbox.ts";
import { recall, remember } from "./remember.ts";

/**
 * What the store does not have yet of a draft stands here until it has: a write that waits there goes with the page, and with it
 * the words that somebody saw in their box. The words alone: a file is too large for this place. By `idOf` in drafts.ts.
 */
const AT_ONCE = "ovis:next-draft-words:";
/** `n` grows with each change of a draft, here and in the store: the higher one is the later one. Without `is` the draft is gone. */
export interface Note { raw: string; id: string; n: number; is?: { text?: string | undefined; to?: string | undefined; /** Of a draft with pictures: which ones they are, as in drafts.ts, and its words with their names for where the store has others. */ set?: string; named?: string | undefined } }

/** The draft that a key is of, for whoever hears that it has changed. */
export const notedIn = (key: string | null): string | undefined => key?.startsWith(AT_ONCE) ? key.slice(AT_ONCE.length) : undefined;
/** All of them, or that of one draft. */
export function noted(id?: string): Note[] {
  let ids: string[];
  try { ids = id === undefined ? Object.keys(localStorage).flatMap((key) => notedIn(key) ?? []) : [id]; } catch { return []; }
  return ids.flatMap((id) => {
    const raw = recall(AT_ONCE + id);
    try { return raw === null ? [] : [{ ...JSON.parse(raw) as Pick<Note, "n" | "is">, raw, id }]; } catch { return []; }
  });
}

/** Lays them over `all`, but for what the store has by now. */
export function lay(all: Map<string, Own>, notes: readonly Note[]): void {
  for (const { id, n, is } of notes) {
    const was = all.get(id), files = was?.files ?? [];
    if (was?.n !== undefined && was.n >= n) continue;
    // pictures are there with the store alone too, and a label is worth something only beside its own
    const { pictures, set } = is?.set !== undefined && was?.pictures ? was : {}, text = set === is?.set ? is?.text : is?.named;
    if (is && (text || files.length > 0 || pictures?.size)) all.set(id, { files, ...pictures && { pictures, set }, to: is.to, n, ...text && { text } }); else all.delete(id);
  }
}

/**
 * Notes what a draft `is` now. Where there is no room for it the words before stay, until the store has the new ones; but where no
 * words are left they go, as they may have been sent. Answers what was written, and what to do once the store has it.
 */
export function note(id: string, n: number, is: Note["is"]): { raw: string; done: () => void } {
  const key = AT_ONCE + id, raw = JSON.stringify({ n, one: uuid(), is });
  remember(key, raw);
  // a write that is refused leaves what stood there
  const stands = recall(key);
  if (stands !== raw && !is?.text) remember(key, null);
  return { raw, done: () => { if (stands !== null && recall(key) === stands) remember(key, null); } };
}
