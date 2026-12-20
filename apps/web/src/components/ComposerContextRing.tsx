import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PaneContext } from "../../../../packages/protocol/protocol.ts";
import { contextLeftPercent, formatTokens } from "../lib/compose.ts";
import { modalOpen } from "../lib/focus.ts";
import { useT } from "../lib/i18n.ts";
import { cn } from "./ui/cn.ts";

/**
 * What is left of the pane's context, as a ring that draws no number: the number is its tooltip (Composer.css) and its
 * text for a screen reader. On a desktop a keyboard's focus shows the tooltip. A touch screen has no hover and no such
 * focus, so there (`pressable`) the ring is a button that a press opens (#5020).
 */
export function ContextRing({ context, pressable }: { readonly context: PaneContext; readonly pressable: boolean }) {
  const t = useT();
  const label = useId();
  const left = contextLeftPercent(context);
  if (left === null || context.window === null) return null;
  // a no-break space before the dot: where the number wraps (Composer.css), the dot ends a line and never starts one
  const number = `${t("Context {percent}% left", { percent: left })}\u00a0· ${t("{used} of {window} tokens", { used: formatTokens(context.used), window: formatTokens(context.window) })}`;
  const isLow = left <= 20;
  const isWarn = !isLow && left <= 35;
  const className = cn(
    "composer-context inline-flex flex-none items-center rounded-pill focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] [&_svg]:flex-none",
    isLow ? "is-low text-status-blocked" : isWarn ? "is-warn text-notice" : "text-text-dim",
    pressable
      ? cn(
          "static p-0 border-0 bg-transparent cursor-pointer [--context-hit:var(--pointer-target)] [@media(pointer:coarse)]:[--context-hit:var(--touch-target)]",
          !isLow && !isWarn && "hover-fine:hover:text-text-strong active:text-text-strong aria-expanded:text-text-strong",
        )
      : "relative",
  );
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const drawn = <>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle className="composer-context-track fill-none [stroke-width:2.5] stroke-[var(--border)] [.composer-pill:not(.is-bare)_&]:stroke-[var(--border-strong)]" cx="8" cy="8" r={radius} />
      <circle className="composer-context-used fill-none [stroke-width:2.5] stroke-current [stroke-linecap:round]" cx="8" cy="8" r={radius}
        strokeDasharray={`${circumference * (100 - left) / 100} ${circumference}`} transform="rotate(-90 8 8)" />
    </svg>
    <span id={label} className="visually-hidden">{number}</span>
  </>;
  return pressable
    ? <PressableRing className={className} number={number} label={label}>{drawn}</PressableRing>
    : <span className={className} tabIndex={0} data-tooltip={number} title={number}>{drawn}</span>;
}

/**
 * The press that took the number away does nothing else: the click it ends in goes no further, so what it landed on
 * (Send, a key of the phone's key row) does not act. Armed for that one press: the next press or key disarms it, so a
 * press that ended in no click (a scroll) leaves nothing behind.
 */
function swallowItsClick(): void {
  const disarm = (): void => { window.removeEventListener("click", swallow, true); window.removeEventListener("pointerdown", disarm, true); window.removeEventListener("keydown", disarm, true); };
  const swallow = (event: MouseEvent): void => { event.stopPropagation(); event.preventDefault(); disarm(); };
  window.addEventListener("click", swallow, true);
  window.addEventListener("pointerdown", disarm, true);
  window.addEventListener("keydown", disarm, true);
}

/**
 * The Escape that took the number away is still held: its repeats are that same press, so they go no further either,
 * whatever else is pressed meanwhile (a Shift). Over when that Escape is let go; a fresh Escape keeps its own meaning.
 */
function swallowItsRepeats(press: KeyboardEvent): void {
  const down = (event: KeyboardEvent): void => {
    if (event !== press && event.key === "Escape" && event.repeat) event.stopPropagation();
  };
  const up = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("keyup", up, true);
  };
  window.addEventListener("keydown", down, true);
  window.addEventListener("keyup", up, true);
}

function PressableRing({ className, number, label, children }: { readonly className: string; readonly number: string; readonly label: string; readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (): void => setOpen(false);
    const onRing = (event: Event): boolean => button.current !== null && event.composedPath().includes(button.current);
    const outside = (event: PointerEvent): void => {
      if (onRing(event)) return;
      swallowItsClick();
      close();
    };
    // Escape closes the number and goes no further: in the message box it would also stop the agent's turn. A dialog
    // that came up over the app keeps its own Escape
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (!modalOpen()) { event.stopPropagation(); swallowItsRepeats(event); }
      close();
    };
    // the press left the focus in the message box, so the ring loses none when another control takes it: the focus
    // arriving anywhere but on the ring or in that box takes the number away
    const focused = (event: FocusEvent): void => {
      if (!onRing(event) && event.target !== button.current?.closest(".composer-surface")?.querySelector(".composer-text")) close();
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("focusin", focused);
    // the number stands over the message box's last line, so typing there takes it away
    window.addEventListener("input", close);
    return () => { window.removeEventListener("pointerdown", outside); window.removeEventListener("keydown", escape, true); window.removeEventListener("focusin", focused); window.removeEventListener("input", close); };
  }, [open]);
  // named by the hidden text alone: the number drawn while open (::after) would be read into the name a second time
  return <button ref={button} type="button" className={className} aria-labelledby={label} data-tooltip={number} title={open ? undefined : number} aria-expanded={open}
    // focus stays in the text box, as for Send: a press that took it would close the soft keyboard
    onPointerDown={(event) => event.preventDefault()}
    onClick={() => setOpen(!open)}>{children}</button>;
}
