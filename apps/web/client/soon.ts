import type { Late } from "../../../packages/wire/v1.ts";
import { fetch } from "./way.ts";

/** Time counts in such steps, and none of it while the page sleeps with its phone. */
const STEP_MS = 500;
/** When each was told last: one cause makes several late at once. */
const told = new Map<Late["what"], number>(), TOLD_MS = 60_000;

/**
 * What `asked` gives; undefined where that is nothing within `ms`. A browser may leave its page without any answer: it
 * waits as long as an app that hands out a file, as a phone's gallery that was put to sleep. No message may wait for
 * that. The PC writes `what` into its log, as nobody sees the one of a phone.
 */
export async function soon<T>(asked: Promise<T>, ms: number, what: Late["what"]): Promise<T | undefined> {
  let timer: ReturnType<typeof setInterval> | undefined, left = ms;
  const over = new Promise<undefined>((resolve) => { timer = setInterval(() => { if ((left -= STEP_MS) <= 0) resolve(undefined); }, STEP_MS); });
  try { return await Promise.race([asked, over]); } finally {
    clearInterval(timer);
    if (left <= 0 && Date.now() - (told.get(what) ?? 0) > TOLD_MS) {
      told.set(what, Date.now());
      void fetch("/v1/late", { method: "POST", body: JSON.stringify({ what, ms } satisfies Late) }).catch(() => {});
    }
  }
}
