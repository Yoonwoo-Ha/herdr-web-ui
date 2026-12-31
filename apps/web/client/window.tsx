import { Drawer } from "@base-ui/react/drawer";
import { X } from "lucide-react";
import { type ComponentProps, type ReactNode, type RefObject, useRef } from "react";
import { handy, useBack } from "./back.ts";
import { matching, TOOL } from "./parts.tsx";
import { EASE, isPulled, useSideFree, useStood } from "./sheet.tsx";
import { useWhose } from "./used.ts";
import { NARROW } from "./way.ts";
import { t } from "./words.ts";

const useNarrow = matching(NARROW);

/** A window over what is open, which it darkens: in the middle of a PC's screen, and on a phone from below, as in today's Ovis. It goes with Escape, a tap beside it, a swipe and a phone's back; not while it is `busy`. */
export function Window({ title, asks, wide = false, busy = false, finalFocus, before, tools, foot, onClose, children }: {
  title: string; /** It is a question, and this its button that says no: it has the keyboard, and stands in for the ×. */ asks?: RefObject<HTMLButtonElement | null>; wide?: boolean; busy?: boolean;
  finalFocus?: ComponentProps<typeof Drawer.Popup>["finalFocus"]; /** Beside its title: what leads back in it, and what it can do. */ before?: ReactNode; tools?: ReactNode; foot?: ReactNode; onClose: () => void; children: ReactNode;
}) {
  const narrow = useNarrow(), popup = useRef<HTMLDivElement>(null), leave = (): void | false => { if (busy) return false; onClose(); };
  useBack(leave, handy());
  useSideFree(narrow);
  const { isSecond, onClickCapture } = useStood(asks !== undefined), whose = useWhose();
  return (
    <Drawer.Root swipeDirection="down" open onOpenChange={(open, details) => {
      // the second of two quick presses on what asks lands beside the question, which would be gone before anybody saw it
      if (!open && (details.reason === "outside-press" && isSecond() || leave() === false)) details.cancel();
    }}>
      <Drawer.Portal {...whose}>
        {/* Base UI leaves it out where another window is open below */}
        <Drawer.Backdrop forceRender className={`fixed inset-0 z-20 bg-scrim transition-opacity starting:opacity-0 ${EASE}`} />
        {/* a press beside a question leaves the keyboard on its no */}
        <Drawer.Viewport onMouseDown={(event) => { if (asks && event.target === event.currentTarget) event.preventDefault(); }} className={`fixed inset-x-0 top-0 z-20 flex h-[var(--height,100dvh)] justify-center ${narrow ? "items-end pt-[max(1.5rem,var(--top))]" : "items-center p-4"}`}>
          <Drawer.Popup ref={popup} {...asks && { onClickCapture }} role={asks ? "alertdialog" : "dialog"} aria-modal="true" initialFocus={asks ?? popup} finalFocus={finalFocus} {...(!narrow || busy) && { "data-base-ui-swipe-ignore": "" }} onTouchEndCapture={({ currentTarget }) => { if (narrow && isPulled(currentTarget)) leave(); }}
            className={`flex max-h-full w-full min-w-0 flex-col overflow-hidden border-hair-strong bg-panel text-sm text-text outline-none ${narrow ? `rounded-t-xl border-t pb-safe shadow-drawer transition-transform [transform:translateY(var(--drawer-swipe-movement-y))] starting:[transform:translateY(100%)] data-ending-style:[transform:translateY(100%)] ${EASE}` : `rounded-xl border shadow-dialog ${wide ? "max-w-130" : "max-w-105"}`}`}>
            {narrow && <i className="mx-auto mt-2 block h-1 w-9 flex-none rounded-full bg-line-strong" />}
            <header className={`flex flex-none items-center justify-between gap-2 pr-3 pl-5 ${asks ? "pt-4 pb-1" : "py-2"}`}>
              {before}<Drawer.Title className="min-w-0 flex-1 text-title font-semibold text-strong wrap-anywhere">{title}</Drawer.Title>
              {tools}{!asks && <Drawer.Close className={`${TOOL} text-dim`} disabled={busy} aria-label={t.close}><X size={18} aria-hidden="true" /></Drawer.Close>}
            </header>
            {children}
            {foot && <footer className="flex flex-none items-center justify-end gap-2 border-t border-hair bg-well px-5 py-3">{foot}</footer>}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
