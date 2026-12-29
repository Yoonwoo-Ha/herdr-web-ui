import { Drawer } from "@base-ui/react/drawer";
import { type ReactNode, type RefObject, useRef } from "react";
import { closeOver, drawn, openedFrom } from "./go.ts";
import { composes } from "./keys.ts";
import { EASE, isPulled, useSideFree } from "./sheet.tsx";

interface Props {
  open: boolean; label: string; popup: RefObject<HTMLDivElement | null>; children: ReactNode;
  /** As a sheet from below, which is pulled down to close it. */
  narrow: boolean;
  /** How large it is as a sheet, and in the middle of a window. */
  sheet: string; wide: string;
  /** What has the keyboard when it opens. */
  focus: () => HTMLElement | null;
  /** Nobody gets out of it for a moment, but with Back. */
  busy?: boolean;
}

/** What lies over the screen by an address of its own: a dialog over the dimmed page, and on a phone a sheet from below, as in today's Ovis. */
export function OverDialog({ open, label, popup, narrow, sheet, wide, focus, busy = false, children }: Props) {
  const over = useRef(""), close = (): void => { if (!busy) closeOver(); };
  if (open) over.current = drawn();
  // opened again on its way out it is made anew: the list of a phone may have come to the page since, and would lie over it
  const last = useRef({ open: false, leaves: false, times: 0 });
  if (open && !last.current.open && last.current.leaves) last.current.times += 1;
  if (open !== last.current.open) Object.assign(last.current, { open, leaves: !open });
  useSideFree(open && narrow);
  /** Back on what opened it, but for who went on to something else. */
  const back = (): HTMLElement | false => (drawn() === over.current && openedFrom()) || false;
  return (
    <Drawer.Root key={last.current.times} swipeDirection="down" onOpenChangeComplete={(now) => { if (!now) last.current.leaves = false; }} open={open} onOpenChange={(now, { reason, event }) => { if (!now && !(reason === "escape-key" && composes(event as KeyboardEvent))) close(); }}>
      <Drawer.Portal>
        <Drawer.Backdrop className={`fixed inset-0 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity data-starting-style:opacity-0 data-ending-style:opacity-0 ${EASE}`} />
        <Drawer.Viewport className={`fixed inset-x-0 top-0 flex h-[var(--height,100dvh)] justify-center ${narrow ? "items-end" : "items-center px-safe-4 pt-[max(1rem,var(--top))] pb-[max(1rem,env(safe-area-inset-bottom,0px))]"}`}>
          <Drawer.Popup ref={popup} aria-modal="true" aria-label={label} initialFocus={focus} finalFocus={back} onTouchEndCapture={({ currentTarget }) => { if (isPulled(currentTarget)) close(); }} {...(!narrow || busy) && { "data-base-ui-swipe-ignore": "" }}
            className={`w-full overflow-hidden bg-panel outline-none [--top:0px] ${narrow ? `${sheet} rounded-t-xl border border-b-0 border-hair-strong pb-safe shadow-drawer transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] data-starting-style:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)] ${EASE}` : `${wide} rounded-xl border border-hair-strong shadow-dialog`}`}>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
