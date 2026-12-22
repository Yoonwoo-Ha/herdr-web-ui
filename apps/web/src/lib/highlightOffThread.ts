import { LRUMap } from "lru_map";
import { canHighlight, highlightRuns, highlightsInMore, linesFromRuns, plainLines, SYNC_HIGHLIGHT_LIMIT, type Lines, type Runs } from "./highlight.ts";
import { SizedCache } from "./sizedCache.ts";
import { createOffThreadQueue, type OffThreadJob, type WorkerLike } from "./offThread.ts";

/**
 * How long a worker may take to highlight one text. Ordinary code of a megabyte takes well under a
 * second even on a phone; past this the text is shown plain and said to be too long to highlight.
 */
export const HIGHLIGHT_BUDGET_MS = 2_000;

const highlightCache = new LRUMap<string, Lines>(256);

function freezeLines(lines: Lines): Lines {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (let j = 0; j < line.length; j++) Object.freeze(line[j]);
    Object.freeze(line);
  }
  return Object.freeze(lines) as Lines;
}

/**
 * `source` (normalized) highlighted at once, on the calling thread. Never throws: a highlighter
 * error gives plain lines. Short blocks (`<= SYNC_HIGHLIGHT_LIMIT`) in registered languages are
 * remembered in a bounded, deeply-frozen LRU cache so scrolling back through a chat list does not
 * re-tokenize blocks that already ran.
 */
export function highlightNow(source: string, language: string): Lines {
  const cacheable = source.length <= SYNC_HIGHLIGHT_LIMIT && canHighlight(language);
  const key = cacheable ? `${language.length}:${language}:${source}` : "";
  const hit = cacheable ? highlightCache.get(key) : undefined;
  if (hit !== undefined) return hit;
  let lines: Lines;
  try {
    lines = linesFromRuns(source, highlightRuns(source, language));
  } catch {
    lines = plainLines(source);
  }
  if (cacheable) highlightCache.set(key, freezeLines(lines));
  return lines;
}

const workerCache = new SizedCache<Lines | null>(4 * 1024 * 1024);
const workerKey = (source: string, language: string) => `${language}\u0000${source}`;

const queue = createOffThreadQueue<{ source: string; language: string }, Runs>(
  () => new Worker(new URL("./highlight.worker.ts", import.meta.url), { type: "module" }) as WorkerLike,
  HIGHLIGHT_BUDGET_MS,
);

const moreQueue = createOffThreadQueue<{ source: string; language: string }, Runs>(
  () => new Worker(new URL("./highlightMore.worker.ts", import.meta.url), { type: "module" }) as WorkerLike,
  HIGHLIGHT_BUDGET_MS,
);
let moreAnswered = false;

export interface Highlighted {
  lines: Lines;
  tooLong: boolean;
}

export function highlightedFrom(source: string, lines: Lines | null): Highlighted {
  return lines === null ? { lines: plainLines(source), tooLong: true } : { lines, tooLong: false };
}

export function highlightKnown(source: string, language: string): Highlighted | null {
  if (source.length <= SYNC_HIGHLIGHT_LIMIT && !highlightsInMore(language)) return { lines: highlightNow(source, language), tooLong: false };
  const cached = workerCache.get(workerKey(source, language));
  return cached === undefined ? null : highlightedFrom(source, cached);
}

/** The runs alone, remembered nowhere: a text being edited is another one with every key. */
export function highlightRunsOffThread(source: string, language: string): OffThreadJob<Runs> {
  return (highlightsInMore(language) ? moreQueue : queue)({ source, language });
}

export function highlightOffThread(source: string, language: string): OffThreadJob<Lines> {
  const more = highlightsInMore(language);
  const job = highlightRunsOffThread(source, language);
  let dropped = false;
  return {
    cancel: () => {
      if (job.cancel()) dropped = true;
      return dropped;
    },
    promise: job.promise.then((runs) => {
      if (more && runs !== null) moreAnswered = true;
      // no worker yet (offline, a slow line), or a short text: not too long, so it is plain and asked for again when next shown
      if (more && runs === null && (!moreAnswered || source.length <= SYNC_HIGHLIGHT_LIMIT)) return plainLines(source);
      const lines = runs === null ? null : linesFromRuns(source, runs);
      if (!dropped) workerCache.set(workerKey(source, language), lines, source.length);
      return lines;
    }),
  };
}
