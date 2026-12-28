import { canAlert, inTurn, quiet } from "./alerts.ts";
import { alerts } from "./way.ts";

/** Another window may hold the turn so long before this one goes on without it, and the PC may take so long to give the address back. */
const TURN_MS = 3_000;
/**
 * Has `out` sign this browser out, once its address is given up: what an alert tells of the panes comes here no more, and the
 * PC takes the address back only from one that is still let in. No other window gets a new one in between, as it is all one
 * turn. Whether they are wanted stays, so that they are on again once it is let in.
 */
export async function without<T>(out: () => Promise<T>): Promise<T> {
  if (alerts || !canAlert() || Notification.permission !== "granted") return out();
  const end = (): Promise<void> => Promise.race([quiet(true), new Promise<void>((over) => { setTimeout(over, TURN_MS); })]).catch((error: unknown) => { console.warn(error); });
  const over = new AbortController(), late = setTimeout(() => { over.abort(); }, TURN_MS);
  let begun = false;
  try { return await inTurn(async () => { begun = true; clearTimeout(late); await end(); return out(); }, over.signal); } catch (error) { if (begun) throw error; }
  await end();
  const done = await out();
  // the window that had the turn may have got a new one meanwhile. From here on the PC takes none
  await end();
  return done;
}
