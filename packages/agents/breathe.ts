/** So long at most the reading of records keeps the one thread before all else has its turn. */
const TURN_MS = 8;

const waiting: (() => void)[] = [];
let until = 0;

function wake(): void {
  until = performance.now() + TURN_MS;
  waiting.shift()!();
  if (waiting.length > 0) setImmediate(wake);
}

/**
 * For whoever goes through something long, to be asked again and again on the way: nothing while there is time left, and then
 * the promise of a turn of their own. All who read share the time, or thirty who each stop in time would hold up a key for
 * thirty times as long.
 */
export const breathe = (): Promise<void> | undefined => performance.now() < until ? undefined : new Promise((resolve) => { if (waiting.push(resolve) === 1) setImmediate(wake); });
