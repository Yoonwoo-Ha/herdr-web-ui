import { Dialog } from "@base-ui/react/dialog";
import { Drawer } from "@base-ui/react/drawer";
import { type MouseEvent, type ReactElement, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { closeLast, useBack } from "./back.ts";
import { pressesHastily, useMeant } from "./card.tsx";
import { go } from "./go.ts";
import { useListLive } from "./list-live.ts";
import { type Choice, partsOf, usePressed, useKeeps } from "./more.tsx";
import { Rests, UNDER } from "./parts.tsx";
import { restingAt, restingOnceGone } from "./resting.ts";
import { clear, EDGE, GOES_BACK, underFinger } from "./swipe.ts";
import { HOME } from "./way.ts";
import { t } from "./words.ts";

export const EASE = "duration-200 ease-[cubic-bezier(.32,.72,0,1)] data-swiping:duration-0";

/** So much of its height a sheet is pulled down before it goes. The drawer itself asks for half, more than a thumb likes to go. */
const PULLED = 0.3;
export const isPulled = (sheet: HTMLElement): boolean => parseFloat(getComputedStyle(sheet).getPropertyValue("--drawer-swipe-movement-y")) > sheet.offsetHeight * PULLED;

/** Base UI's Drawer calls preventDefault() on every touchmove, blocking iOS's left-edge back swipe: edge touches are kept from it while it is `shown`. */
export function useSideFree(shown: boolean): void {
  useEffect(() => {
    if (!shown || !GOES_BACK) return;
    const over = new AbortController(), opt = { capture: true, passive: true, signal: over.signal };
    let edge: number | null = null;
    window.addEventListener("touchstart", (event) => {
      const finger = event.touches.length === 1 ? event.touches[0] : undefined;
      if (finger && finger.clientX < EDGE) { edge = finger.identifier; event.stopPropagation(); } else edge = null;
    }, opt);
    window.addEventListener("touchmove", (event) => {
      if (edge !== null && [...event.touches].some(({ identifier }) => identifier === edge)) event.stopPropagation();
    }, opt);
    const end = (event: TouchEvent): void => {
      if (edge !== null && [...event.changedTouches].some(({ identifier }) => identifier === edge)) edge = null;
    };
    window.addEventListener("touchend", end, opt);
    window.addEventListener("touchcancel", end, opt);
    return () => over.abort();
  }, [shown]);
}

/** So long what comes up from below has to have stood there before a finger, a pen or a second click at one spot chooses anything in it. */
const STANDS_MS = 500;
/** It comes up under the finger that asked for it, and the second of two quick presses would choose what is there by then: with these it chooses nothing. A click elsewhere and the keys are as ever. */
export function useStood(shown: boolean): { onClickCapture: (event: MouseEvent) => void } {
  const { isMeant, anew } = useMeant(shown || undefined);
  return { onClickCapture: (event) => { if (!pressesHastily() || isMeant(STANDS_MS)) return; event.preventDefault(); event.stopPropagation(); anew(); } };
}

/** A panel that comes in over the page from below. It goes with a swipe, a tap beside it, Escape, and a phone's back. */
export function Sheet({ label, trigger, tapped, open, onClose, focus, children }: { label: string; children: ReactNode } & ({ trigger: ReactElement; tapped: boolean; open?: never; onClose?: never; focus?: never } | { trigger?: never; tapped?: never; open: true; onClose: () => void; focus: () => HTMLElement | null })) {
  const [own, setOwn] = useState(tapped === true);
  useKeeps(own);
  const shown = open ?? own, show = (now: boolean): void => { if (!open) setOwn(now); else if (!now) onClose(); };
  const stood = useStood(shown);
  useBack(() => show(false), shown);
  useSideFree(shown);
  return (
    <Drawer.Root swipeDirection="down" open={shown} onOpenChange={show}>
      {trigger && <Drawer.Trigger render={trigger} />}
      <Drawer.Portal>
        <Drawer.Backdrop className={`fixed inset-0 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className="fixed inset-0 flex items-end">
          <Drawer.Popup {...stood} {...focus && { initialFocus: () => focus() ?? true }} onTouchEndCapture={({ currentTarget: sheet }) => { if (isPulled(sheet)) show(false); }} className={`flex max-h-[calc(100%-1.5rem)] w-full flex-col rounded-t-xl border-t border-line bg-panel pb-safe shadow-drawer outline-none transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)] ${EASE}`}>
            <i className="mx-auto mt-2 mb-1 block h-1 w-9 flex-none rounded-full bg-line-strong" />
            <Drawer.Title className="sr-only">{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

/** The list of a phone: it comes in from the left under the header, over what it was opened from, also under a finger that goes to the right. It stays as it was left. Without `onClose` it has to stay. `under`: something lies over it, which a screen reader reads instead. */
export function Side({ label, open, under, width, onClose, onGone, children }: { label: string; open: boolean; under: boolean; width: string; onClose: (() => void) | undefined; onGone: () => void; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null), shade = useRef<HTMLDivElement>(null), parts = () => ({ list: list.current, shade: shade.current });
  /** A finger has it, and it may stand in no address yet. */
  const [held, setHeld] = useState(false), finger = useRef<ReturnType<typeof underFinger>>(undefined), now = useRef({ open, onClose });
  useLayoutEffect(() => { now.current = { open, onClose }; });
  useLayoutEffect(() => {
    finger.current = underFinger(parts, () => now.current.open && !now.current.onClose ? null : now.current.open, () => setHeld(true), (out) => {
      const { open, onClose } = now.current;
      if (out && !open) return go(`${HOME}/`);
      setHeld(false);
      if (!out && open) (onClose ?? (() => clear(parts())))();
    });
    return finger.current.end;
  }, []);
  useLayoutEffect(() => {
    if (!open || finger.current!.held()) return;
    // a finger may have sent it back to its side a moment ago
    clear(parts());
    setHeld(false);
  }, [open]);
  const rests = useRef({ away: !open, shown: children }), uses = useListLive(), [, goes] = useState(0);
  rests.current = restingAt(rests.current, { comes: open || held, uses, now: children });
  const leaves = open && !!onClose;
  useEffect(() => {
    // Android's back is told to the list, also where a menu lies over it, and where the list is the first place of the browser's history
    if (!leaves || !("CloseWatcher" in window) || !/Android/.test(navigator.userAgent)) return;
    const watcher = new CloseWatcher();
    watcher.addEventListener("cancel", (event) => { if (closeLast()) event.preventDefault(); else now.current.onClose?.(); });
    return () => watcher.destroy();
  }, [leaves]);
  const moves = "duration-180 ease-[cubic-bezier(.2,0,0,1)]";
  return (
    <Dialog.Root modal={!under} open={open || held} onOpenChange={(now) => { if (!now) { setHeld(false); if (open) onClose?.(); } }} onOpenChangeComplete={(now) => { if (!now) { rests.current = restingOnceGone(rests.current, open || held); goes((times) => times + 1); clear(parts()); onGone(); } }}>
      <Dialog.Portal keepMounted>
        <Dialog.Backdrop ref={shade} className={`fixed inset-0 ${UNDER} touch-none bg-scrim transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${moves}`} />
        {/* opened by the key of the search, it has its field already */}
        <Dialog.Popup ref={list} inert={under} initialFocus={!under && (() => document.querySelector<HTMLElement>(".list input[data-sought]") ?? document.querySelector<HTMLElement>(".list") ?? true)} className={`fixed bottom-0 left-0 ${UNDER} ${width} touch-pan-y shadow-drawer outline-none transition-transform [transform:translateX(0)] data-starting-style:[transform:translateX(-100%)] data-ending-style:[transform:translateX(-100%)] ${moves}`}>
          <Dialog.Title className="sr-only">{label}</Dialog.Title>
          <Rests.Provider value={rests.current.away}>{rests.current.shown}</Rests.Provider>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

interface MenuProps { head: ReactNode; choices: readonly Choice[]; row: string; inside: (choice: Choice) => ReactNode }

/** The menu of `More` on a phone; without a button that of a row a finger rested on. */
export function PhoneMenu({ label, button, onClose, tapped = false, ...rows }: { label: string } & MenuProps & ({ tapped: boolean; button: ReactElement; onClose?: never; onClickCapture?: never } | { onClose: () => void; onClickCapture: (event: MouseEvent) => void; button?: never; tapped?: never })) {
  return <Sheet label={label} {...button ? { trigger: button, tapped } : { open: true, onClose, focus: () => null }}><Rows {...rows} /></Sheet>;
}

/** Each by what it stands for. Of two that nothing tells apart both are there. */
function keyed(choices: readonly Choice[]): Map<string, Choice> {
  const all = new Map<string, Choice>();
  for (const choice of choices) {
    const own = choice.id ?? choice.label;
    let key = own;
    for (let n = 2; all.has(key); n += 1) key = `${own} ${n}`;
    all.set(key, choice);
  }
  return all;
}
/**
 * The rows as they stood when the menu was opened, and `late` those that have come since, the last one first. They stand over
 * the others: the sheet grows upwards, and in their own place they would push rows from under a finger that is on its way.
 */
function useLate(choices: readonly Choice[]): { all: ReadonlyMap<string, Choice>; late: readonly string[]; keyOf: ReadonlyMap<Choice, string> } {
  const all = keyed(choices), keys = [...all.keys()], was = useRef<readonly string[]>(keys), came = useRef<readonly string[]>([]);
  // what one row led to has rows of its own
  if (!keys.some((key) => was.current.includes(key))) { was.current = keys; came.current = []; }
  came.current = [...keys.filter((key) => !was.current.includes(key) && !came.current.includes(key)), ...came.current.filter((key) => all.has(key))];
  return { all, late: came.current, keyOf: new Map([...all].map(([key, choice]) => [choice, key])) };
}

/** All that stands in it, which goes with it: what is held here is not there when it is opened again. */
function Rows({ head, choices, row, inside, onClickCapture }: MenuProps & { onClickCapture?: (event: MouseEvent) => void }) {
  // a row that comes or goes in the middle of a press would put another one under the finger, which then gets the click. A finger may rest there for long
  const [pressed, press] = usePressed(60_000), still = useRef({ head, choices });
  if (!pressed) still.current = { head, choices };
  const { all, late, keyOf } = useLate(still.current.choices), first = still.current.choices.filter((one) => !late.includes(keyOf.get(one)!)), box = useRef<HTMLDivElement>(null), was = useRef({ late: 0, hidden: 0 });
  // where the sheet has no more room to grow into, it is scrolled by as much
  useLayoutEffect(() => {
    const hidden = box.current!.scrollHeight - box.current!.clientHeight;
    if (late.length !== was.current.late) box.current!.scrollTop += hidden - was.current.hidden;
    was.current = { late: late.length, hidden };
  });
  // a window that gets lower hides more of them too, and nothing came by that
  useLayoutEffect(() => {
    const sizes = new ResizeObserver(() => { was.current.hidden = box.current!.scrollHeight - box.current!.clientHeight; });
    sizes.observe(box.current!);
    return () => sizes.disconnect();
  }, []);
  const line = (choice: Choice, key: string): ReactNode => {
    const look = { disabled: choice.off, className: `${row} min-h-12 gap-3 disabled:opacity-50`, children: inside(choice), onClick: choice.act };
    // what leads to others to choose from leaves it open
    return choice.into ? <button key={key} type="button" {...look} /> : <Drawer.Close key={key} {...look} {...choice.uses} {...choice.href && { nativeButton: false, render: <a href={choice.href} data-replace={choice.replace} /> }} />;
  };
  return (
    <div ref={box} onClickCapture={onClickCapture} onPointerDownCapture={press} className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-5 [overflow-anchor:none]">
      {still.current.head && <p className="truncate px-2 pt-2 pb-2.5 font-mono text-xs">{still.current.head}</p>}
      {late.length > 0 && <div className="mb-1 border-b border-hair">{late.map((key) => line(all.get(key)!, key))}</div>}
      {partsOf(first).map((those, at) => <div key={at} {...those[0].part && { role: "group", "aria-label": those[0].part }} className={at > 0 ? "mt-1 border-t border-hair" : ""}>
        {those[0].part && <p aria-hidden className="px-2 pt-2 text-xs text-dim">{those[0].part}</p>}
        {those.map((choice) => line(choice, keyOf.get(choice)!))}
      </div>)}
      <Drawer.Close className="mt-2 min-h-11 w-full rounded-md border border-line-strong bg-box font-medium text-strong">{t.cancel}</Drawer.Close>
    </div>
  );
}
