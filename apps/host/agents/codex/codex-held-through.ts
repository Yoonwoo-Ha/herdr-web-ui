import type { HeldThread } from "./codex-held-threads.ts";

/** One look at who holds the threads a screen names. */
export interface Look {
  /** the same at two looks only while the same processes hold the same threads (`holderKey`) */
  readonly key: string;
}

/** A process by its number and its start, which no later process with that number shares, and since when it has the thread. */
export const holderKey = (holder: Pick<HeldThread, "pid" | "loadedAt">, born: number | bigint): string => [holder.pid, born, holder.loadedAt].join(":");

/**
 * What `read` finds in Codex's store, if the same processes hold the same threads before and after it. The locks and the
 * store are read at different moments, and between them Codex can close a thread and another process can open it.
 */
export async function heldThrough<L extends Look, Found>(look: (first?: L) => Promise<L | null>, read: (held: L) => Found | null): Promise<Found | null> {
  const first = await look();
  const found = first && read(first);
  if (!first || found === null) return null;
  return (await look(first))?.key === first.key ? found : null;
}
