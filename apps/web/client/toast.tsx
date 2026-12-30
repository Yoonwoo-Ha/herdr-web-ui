import { Toast } from "@base-ui/react/toast";
import { Check, LoaderCircle, TriangleAlert } from "lucide-react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { language } from "./words.ts";

/** `works`: it stays until something else is said in its place. */
export type Kind = "done" | "failed" | "works" | "plain";
const SIGN = { done: <Check size={14} className="flex-none text-done" />, failed: <TriangleAlert size={14} className="flex-none text-blocked" />, works: <LoaderCircle size={14} className="flex-none animate-spin text-dim motion-reduce:animate-none" />, plain: null };
const STANDS_MS = 2_500, /** What went wrong is read, and not only seen. */ FAILED_MS = 5_000;
/** One thing is said at a time: the next one takes its place. */
const ID = "told";
const LABEL = { en: "Notices", ja: "通知", zh: "提示", ko: "알림" }[language];

const manager = Toast.createToastManager<{ kind: Kind; n: number }>();
/** Which one was said last. */
let last = 0;

/** Says it over whatever is open, for a moment, or with `stays` until `unsay` is given the number that this returns, or the next one. This is the one place for a short word on what a press did; what an agent did or asks is a note (note.tsx). */
export function say(text: string, kind: Kind = "plain", stays = kind === "works"): number {
  manager.add({ id: ID, title: text, data: { kind, n: ++last }, timeout: stays ? 0 : kind === "failed" ? FAILED_MS : STANDS_MS });
  return last;
}
/** That one is over, where nothing else was said since. */
export function unsay(n: number): void { if (n === last) manager.close(ID); }

function Said() {
  return Toast.useToastManager<{ kind: Kind; n: number }>().toasts.map((toast) => (
    // no dialog, which keys and Back would be taken for: the list around it reads it out. A press on it takes the keyboard from nobody
    <Toast.Root key={toast.id} toast={toast} role="group" data-toast={toast.data?.kind} swipeDirection={["up", "left", "right"]} onMouseDown={(event) => event.preventDefault()}
      className="pointer-events-auto col-start-1 row-start-1 flex w-max max-w-full touch-none items-center gap-2 rounded-full border border-hair-strong bg-raised px-3 py-1.5 text-sm text-text shadow-card select-none [transform:translate(var(--toast-swipe-movement-x),var(--toast-swipe-movement-y))] transition-[transform,opacity] duration-150 motion-reduce:transition-none data-starting-style:opacity-0 data-starting-style:[transform:translateY(-.5rem)] data-ending-style:opacity-0 data-ending-style:[transform:translateY(-.5rem)]">
      {SIGN[toast.data?.kind ?? "plain"]}{/* anew each time: the same words said twice are read out twice */}<Toast.Title key={toast.data?.n} render={<p />} className="min-w-0 wrap-anywhere" />
    </Toast.Root>
  ));
}

// a root of its own: it is said over every screen, also over those without the workspaces. It listens before anything is said
flushSync(() => createRoot(document.body.appendChild(document.createElement("div"))).render(
  <Toast.Provider toastManager={manager} limit={1}>
    <Toast.Portal>
      {/* below the header of a phone, whose title and buttons stay in reach */}
      <Toast.Viewport aria-label={LABEL} className="pointer-events-none fixed inset-x-3 top-[calc(3.75rem+var(--top))] z-50 grid justify-center justify-items-center outline-none wide:top-[calc(.375rem+var(--top))]"><Said /></Toast.Viewport>
    </Toast.Portal>
  </Toast.Provider>));
