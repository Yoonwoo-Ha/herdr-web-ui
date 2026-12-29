import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Awaited } from "../awaited.tsx";
import { closeOver, drawn, openedFrom } from "../go.ts";
import type { Later } from "../later.ts";

const focus = (box: HTMLElement | null): void => box?.focus();

/** What lies over the screen by an address of its own, loaded when it is opened. */
export function OverScreen<T>({ part: usePart, open, label, children }: { part: Later<T>; open: boolean; label: string; children: (part: T) => ReactNode }) {
  const part = usePart(open), waits = useRef("");
  // whoever does not wait for it has the keyboard back where it was
  useEffect(() => {
    if (!open && waits.current === drawn()) openedFrom()?.focus();
    waits.current = open && !part ? drawn() : "";
  });
  return part ? children(part) : open && createPortal(<div role="dialog" aria-modal aria-label={label} tabIndex={-1} ref={focus} className="fixed inset-0 grid place-items-center bg-scrim outline-none" onKeyDown={({ key }) => { if (key === "Escape") closeOver(); }} onClick={({ target, currentTarget }) => { if (target === currentTarget) closeOver(); }}>
    <div className="rounded-xl bg-panel p-8"><Awaited part={usePart} /></div>
  </div>, document.body);
}
