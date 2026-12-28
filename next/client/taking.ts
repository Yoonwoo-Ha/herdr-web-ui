/**
 * Has what the PC says taken in by a part of the client that is loaded for it, the last word alone. Where that part does not come it
 * is asked for again after a while, as the PC may say nothing more for long, and at once with another word; not by itself once it
 * `isGone`, as after an update of the PC. The same word may be told many times a second, and asks for nothing. Where the PC says none any
 * more, as once it is signed out of, what was still to be taken in is not, and is asked for anew once it says it again.
 */
export function taking<T extends object>(bring: () => Promise<{ take: (told: T) => void }>, isGone: () => Promise<boolean>): (told: T | undefined) => void {
  let last: T | undefined, waits = false, asks = 0, again: ReturnType<typeof setTimeout> | undefined;
  const ask = (told: T, ms: number): void => {
    const mine = ++asks;
    clearTimeout(again);
    waits = true;
    bring().then(({ take }) => { if (mine !== asks) return; waits = false; take(told); }, async () => {
      if (mine !== asks) return;
      if (!await isGone() && mine === asks) again = setTimeout(() => ask(told, Math.min(2 * ms, 30_000)), ms);
    }).catch((error: unknown) => { console.warn(error); });
  };
  return (told) => {
    if (told === last) return;
    if (told) { last = told; ask(told, 1_000); } else if (waits) { asks += 1; clearTimeout(again); waits = false; last = undefined; }
  };
}
