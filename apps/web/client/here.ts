import { within } from "./outbox.ts";
import { fetch } from "./way.ts";

/** So long after the last touch or key somebody still counts as here, as in the old client; the PC is told again so often. */
const USED_MS = 2 * 60_000, HERE_MS = 30_000, AGAIN_MS = 5_000;
/** A page that loads is no person: it also does by itself, after an update of its PC or when the browser starts. */
let used = -Infinity, told = -Infinity, /** The PC may count somebody here, also where it did not answer the last time. */ counts = false, timer: ReturnType<typeof setTimeout> | undefined, left: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
/** By it the PC knows this page from others that are in use, on this device or another. */
const PAGE_HERE = `/v1/here?page=${Math.random().toString(36).slice(2, 12)}`;

/** Whether this is the page in front of whoever sits there, with somebody there or nobody. */
export const inFront = (): boolean => !document.hidden && document.hasFocus();
/** Whether somebody uses this page. */
export const isHere = (): boolean => inFront() && Date.now() - used <= USED_MS;
/** `listener` hears of each touch and key in the page, once it counts. */
export const onUse = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** Somebody came here by something outside of the page, as a tap on an alert. What they see is what that leads to, and not what stands here yet. */
export function arrive(): void {
  used = Date.now();
  if (timer === undefined) tell();
}
function use(): void {
  arrive();
  if (inFront()) for (const listener of listeners) listener();
}

function tell(): void {
  timer = undefined;
  if (!isHere()) return;
  const wait = told + HERE_MS - Date.now();
  if (wait <= 0) {
    told = Date.now();
    const at = told;
    // after the word that nobody is, which else could come last and count. Whoever has gone again meanwhile is not here
    void left.then(() => told === at ? (counts = true, fetch(PAGE_HERE, { method: "POST" })) : null).then((answer) => !answer || answer.status < 500, () => false).then((heard) => {
      if (heard || told !== at) return;
      told = -Infinity;
      clearTimeout(timer);
      timer = setTimeout(tell, AGAIN_MS);
    });
  }
  timer = setTimeout(tell, wait > 0 ? wait : HERE_MS);
}

/** The page is out of sight, as when a phone is locked: what waited for that need not wait for its time to run out. */
function leave(): void {
  clearTimeout(timer);
  timer = undefined;
  told = -Infinity;
  if (!counts) return;
  counts = false;
  // the page may be frozen or gone the next moment
  left = fetch(PAGE_HERE, { method: "DELETE", keepalive: true, signal: within(AGAIN_MS) }).catch(() => {});
}

/** Tells the PC while somebody uses this page: alerts wait meanwhile, on every device. */
export function tellHere(): void {
  // who comes back within the time is here still, before any touch
  const back = (): void => { if (document.hidden) leave(); else if (timer === undefined) tell(); };
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", back);
  window.addEventListener("pagehide", leave);
  for (const kind of ["keydown", "pointerdown", "pointermove", "wheel"]) window.addEventListener(kind, (event) => {
    // a page that moves under a pointer that lies still says so too
    if (event instanceof PointerEvent && event.type === "pointermove" && !event.movementX && !event.movementY) return;
    use();
  }, { capture: true, passive: true });
}
