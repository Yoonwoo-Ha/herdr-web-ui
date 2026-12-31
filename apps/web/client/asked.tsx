import { type MouseEvent as Press, type ReactNode, useEffect, useRef, useState } from "react";
import { asksMenu } from "./keys.ts";
import { onMarked } from "./early.ts";
import { type Choice, inside, row, useMenu, useSheet } from "./more.tsx";
import { useNarrow } from "./parts.tsx";
import { usedIn } from "./used.ts";

/** A finger that rests as long on a row as in today's Ovis asks for its menu, and one that went this far scrolls. */
export const RESTS_MS = 450, SLOP = 8;
/** Two presses that are closer are one double press. */
const DOUBLE_MS = 400;

/** A menu somebody asked for: over what (its `data-menu`, the agent whose row that is as well, and the very element), where, and by what. It is kept once it is closed, for what the menu began. */
export interface Asked { key: string; agent?: string | undefined; on: Element; x: number; y: number; by: "mouse" | "finger" | "keys"; open: boolean }

/** A finger rests at a place for as long as a menu takes. Whoever keeps this from going on has it, and calls for the `menu` or not (screens/order-rows.ts). */
export const RESTS = "ovis:rests";
export interface Rests { x: number; y: number; menu: () => void }

/**
 * The menu that is asked for over an element whose `data-menu` begins with one of `kinds`: by the right button, by the
 * menu key or Shift+F10, by a press on a button with `data-asks` in it, and on a row, but not in a pane, by a finger that rests. Where one types, and over marked text,
 * the browser's own comes. The program in a terminal hears nothing of that button.
 */
export function useAsked(...kinds: readonly string[]): [asked: Asked | null, close: () => void] {
  const [asked, ask] = useState<Asked | null>(null), before = useRef<Element | null>(null);
  useEffect(() => {
    const stop = new AbortController(), { signal } = stop, early = { capture: true, signal };
    let by: Asked["by"] = "mouse", marked = false, rests: ReturnType<typeof setTimeout> | undefined, down: Touch | undefined, held = false, pressed: number | null = null;
    /** What has the menu there. */
    const over = (target: EventTarget | null): HTMLElement | null => {
      const field = target instanceof Element && target.closest("input, textarea, [contenteditable]"), on = target instanceof Element && target.closest<HTMLElement>("[data-menu]");
      // the terminal reads the keys with a field nobody sees
      return on && kinds.some((kind) => on.dataset["menu"]!.startsWith(`${kind}:`)) && (!field || field.matches(".xterm-helper-textarea")) ? on : null;
    };
    const open = (on: HTMLElement, target: EventTarget | null, x: number, y: number): void => { before.current = document.activeElement; usedIn(on, `menu_by_${by}`); ask({ key: on.dataset["menu"]!, agent: on.dataset["agent"], on: target as Element, x, y, by, open: true }); };
    /** The menu that comes lies under the finger that asked for it. iOS marks words half a second after that went down, and the first press beside them would only take the mark away. */
    const hold = (is: boolean): void => { held = is; document.documentElement.style.webkitUserSelect = is ? "none" : ""; };
    const rest = (on: HTMLElement, target: EventTarget | null, x: number, y: number): void => {
      const menu = (): void => { by = "finger"; open(on, target, x, y); };
      hold(true);
      if (target!.dispatchEvent(new CustomEvent<Rests>(RESTS, { bubbles: true, cancelable: true, detail: { x, y, menu } }))) menu();
    };
    const isPane = (on: HTMLElement): boolean => on.dataset["menu"]!.startsWith("pane:");
    const button = (event: MouseEvent): void => {
      if (event.type === "mousedown") {
        pressed = null;
        if (!asksMenu(event) || !over(event.target)) return;
        marked = onMarked(event);
        if (marked) return;
        pressed = event.button;
      } else if (event.button !== pressed) return;
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("pointerdown", ({ pointerType }) => { by = pointerType === "mouse" ? "mouse" : "finger"; hold(false); }, early);
    document.addEventListener("mousedown", button, early);
    document.addEventListener("mouseup", button, early);
    document.addEventListener("contextmenu", (event) => {
      const on = over(event.target);
      // a finger marks text in a pane, and Android says that with this too
      if (!on || isPane(on) && (by === "finger" || marked)) return;
      event.preventDefault();
      event.stopPropagation();
      if (held) return;
      // the sheet of another menu leads here (early.ts): whatever was pressed there, a sheet takes its place
      if ((event as PointerEvent).pointerType === "touch") by = "finger";
      // Android may say so before the finger has rested as long as it has to here
      if (down) { clearTimeout(rests); return rest(on, event.target, event.clientX, event.clientY); }
      open(on, event.target, event.clientX, event.clientY);
    }, early);
    document.addEventListener("click", (event) => {
      const button = event.target instanceof Element ? event.target.closest("[data-asks]") : null, on = button && over(button);
      if (!on) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.detail === 0) by = "keys";
      const { left, bottom } = button.getBoundingClientRect();
      open(on, button, left, bottom);
    }, early);
    document.addEventListener("keydown", (event) => {
      const on = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey) ? over(event.target) : null;
      if (!on || event.defaultPrevented) return;
      event.preventDefault();
      by = "keys";
      // below what has the focus, as far as that is in sight
      const { left, bottom } = (event.target as Element).getBoundingClientRect(), box = on.getBoundingClientRect(), within = (at: number, from: number, to: number) => Math.min(Math.max(at, from), to);
      open(on, event.target, within(left, box.left, box.right), within(bottom, box.top, box.bottom));
    }, { signal });
    const lift = (): void => { clearTimeout(rests); if (held) hold(false); down = undefined; };
    document.addEventListener("touchstart", ({ target, touches }) => {
      lift();
      const on = over(target);
      if (!on || isPane(on) || touches.length > 1) return;
      down = touches[0]!;
      // a row that is taken away meanwhile stands in no page, and only itself hears of the finger's end
      for (const type of ["touchend", "touchcancel"]) target!.addEventListener(type, lift, { signal, passive: true });
      rests = setTimeout(() => rest(on, target, down!.clientX, down!.clientY), RESTS_MS);
    }, { ...early, passive: true });
    document.addEventListener("touchmove", ({ touches: [now] }) => { if (down && now && Math.hypot(now.clientX - down.clientX, now.clientY - down.clientY) > SLOP) clearTimeout(rests); }, { ...early, passive: true });
    // what it rested on is not pressed as well
    document.addEventListener("touchend", (event) => { if (held) event.preventDefault(); lift(); }, { ...early, passive: false });
    document.addEventListener("touchcancel", lift, early);
    // a page that is put aside may never hear that the finger was lifted
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") lift(); }, early);
    return () => { lift(); stop.abort(); };
  }, []);
  const close = (): void => {
    // once: a menu says that it closes again when what it began takes the focus
    const last = before.current as HTMLElement | null, back = (): void => last?.focus({ preventScroll: true });
    before.current = null;
    back();
    // the press beside it that closed it takes the focus from everything
    setTimeout(() => { if (document.activeElement === document.body) back(); });
    ask((now) => now && { ...now, open: false });
  };
  return [asked, close];
}

/** What the menu says of the thing it is of, and does with it. */
export interface Subject { title: string; /** Where it is, under its name. */ place?: ReactNode; /** How it stands, in place of that, a line each. */ stands?: readonly string[]; choices: readonly Choice[]; /** Desktop right-click omits the top header box; a phone's sheet and a sub-menu keep it. */ bare?: true }

/** That menu: at the pointer, and for a finger on a phone from below. It closes where there is no `subject` any more, or nothing to do with it. */
export function AskedMenu({ asked, subject, onClose }: { asked: Asked; subject: Subject | null; onClose: () => void }) {
  const below = useNarrow() && asked.by === "finger", sheet = useSheet(below), menu = useMenu(!below);
  const over = !subject || subject.choices.length === 0;
  useEffect(() => { if (over) onClose(); }, [over]);
  /** The entry whose own choices are shown in place of all. */
  const [chosen, choose] = useState<{ asked: Asked; label: string } | null>(null), into = chosen?.asked === asked ? subject?.choices.find(({ label }) => label === chosen.label)?.into : undefined;
  // the second press of a double one is none on what has come under it
  const since = useRef(0), onClickCapture = (event: Press): void => { if (event.detail > 0 && performance.now() - since.current < DOUBLE_MS) { event.preventDefault(); event.stopPropagation(); } };
  if (over) return null;
  const { title } = into ?? subject, choices = (into ?? subject).choices.map((choice) => choice.into ? { ...choice, act: () => { since.current = performance.now(); choose({ asked, label: choice.label }); } } : choice);
  const stands = into ? undefined : subject.stands?.map((line) => <span key={line} className="block truncate">{line}</span>), place = stands ?? (into ? null : subject.place);
  if (below) return sheet && <sheet.PhoneMenu label={title} head={<>{/* it may rise under the finger that asked for it, which rests there still: an iPhone would mark it */}<span className="font-sans text-sm font-medium text-strong select-none [-webkit-touch-callout:none]">{title}</span>{place && <span className="block font-sans whitespace-normal text-dim wrap-anywhere">{place}</span>}</>} {...{ choices, row, inside, onClose, onClickCapture }} />;
  return menu && <menu.PointMenu key={`${asked.x} ${asked.y} ${into ? 1 : 0}`} x={asked.x} y={asked.y} keys={into !== undefined || asked.by === "keys"} headed={into !== undefined || !subject.bare} {...{ title, place, choices, row, inside, onClose, onClickCapture }} />;
}
