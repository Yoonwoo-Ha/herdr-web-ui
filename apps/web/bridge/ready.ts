import { looks, says, until } from "./shown.ts";

/** So long a press waits for a connection that is being made, as after a start. */
const PRESS_MS = 5_000;

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * What a request needs before a PC can hear of it. Who only looks waits as long as they like. All else is given up
 * soon, and answered as not done: to stop an agent, or to say yes to it, is meant for what it does now.
 */
export function ready<T>(come: Promise<T>, init: RequestInit): Promise<T | Response> {
  if (looks(init)) return until(come, init.signal);
  const none = (): Response => says(503, "machine_offline");
  return new Promise((resolve) => {
    const late = setTimeout(() => { resolve(none()); }, PRESS_MS);
    void until(come, init.signal).catch(none).then(resolve).finally(() => { clearTimeout(late); });
  });
}
