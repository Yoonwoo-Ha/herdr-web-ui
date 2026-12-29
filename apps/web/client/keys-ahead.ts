import { composes } from "./keys.ts";
import { later } from "./later.ts";
import { screenAt } from "./way.ts";

/** What is typed while a terminal is made is taken from the press on, by a field out of sight. All that goes on with it (typed-ahead.ts) comes after the first picture, and has the field from the moment it is here. */
export interface Taken { field: HTMLTextAreaElement; /** Who had the keyboard before. */ before: Element | null; composes: boolean; /** A menu it was chosen in may still hand the keyboard back to where it was. */ closes: () => boolean; over: AbortController }
type Part = Pick<typeof import("./typed-ahead.ts"), "typeAhead" | "letGo" | "leadTo" | "leave"> & { taking: () => string | undefined };

/** So long at most a menu that closes hands the keyboard on by itself. */
const CLOSES_MS = 500;
const usePart = later(() => import("./typed-ahead.ts"));
let part: Part | undefined, waits: { as: string; taken: Taken; leads?: readonly [pane: string, to: string] } | undefined;
/** Fetches the rest, for a screen from which a terminal can be made. */
export const bringKeys = (): void => usePart.want();

export function takeKeys(): Taken {
  const field = document.createElement("textarea"), over = new AbortController(), { signal } = over, before = document.activeElement, began = performance.now();
  // whoever presses or clicks something since may go elsewhere with it
  let used = false;
  const taken: Taken = { field, before, composes: false, over, closes: () => !used && performance.now() - began <= CLOSES_MS };
  field.className = "fixed size-px opacity-0";
  // the keyboard of a touch screen stays if it is there, and else none comes
  field.inputMode = before instanceof HTMLTextAreaElement ? before.inputMode : "none";
  for (const [name, value] of [["autocapitalize", "none"], ["autocorrect", "off"], ["spellcheck", "false"]] as const) field.setAttribute(name, value);
  for (const type of ["keydown", "pointerdown"]) document.addEventListener(type, () => { used = true; }, { capture: true, signal });
  for (const type of ["compositionstart", "compositionend"]) field.addEventListener(type, () => { taken.composes = type === "compositionstart"; });
  // it would lead out of the field
  field.addEventListener("keydown", (event) => { if (event.key !== "Tab" || composes(event) || waits?.taken !== taken) return; event.preventDefault(); field.setRangeText("\t", field.selectionStart, field.selectionEnd, "end"); });
  // each line of it would be a command at once, that nobody has seen there
  field.addEventListener("paste", (event) => { if (/[\r\n]/.test(event.clipboardData?.getData("text/plain") ?? "")) event.preventDefault(); });
  // a window that comes to the front again gives it back here
  field.addEventListener("blur", () => {
    if (!document.hasFocus()) return;
    if (taken.closes()) queueMicrotask(() => { if (field.isConnected) { taken.before = document.activeElement; field.focus({ preventScroll: true }); } });
    // somebody went on elsewhere before there was anything to lead to
    else if (waits?.taken === taken && !waits.leads) giveUp();
  });
  document.body.append(field);
  field.focus({ preventScroll: true });
  return taken;
}

/** What was typed goes nowhere, and who has typed nothing has the keyboard where it was. */
export function dropKeys({ field, over }: Taken, before: Element | null): void {
  const back = field.value === "" && document.activeElement === field;
  over.abort();
  field.remove();
  if (back) (before as HTMLElement | null)?.focus({ preventScroll: true });
}

function giveUp(before: Element | null = null): void { const own = waits; waits = undefined; if (own) dropKeys(own.taken, before); }

/** The rest is here. Whoever has gone on elsewhere since keeps the keyboard there. */
export function takesOver(now: Part): void {
  const own = waits;
  part = now;
  waits = undefined;
  if (!own) return;
  if (!own.leads && document.activeElement !== own.taken.field) return dropKeys(own.taken, null);
  now.typeAhead(own.as, own.taken);
  if (own.leads) now.leadTo(own.leads[0], own.as, own.leads[1]);
}

/** These are those of typed-ahead.ts, also while that is on its way. */
export function typeAhead(as: string): void {
  if (part) return part.typeAhead(as);
  giveUp();
  waits = { as, taken: takeKeys() };
  bringKeys();
}
/** Somebody has asked for another one since, and types for that: this one leads them nowhere. */
export const isPassed = (as: string): boolean => { const now = waits?.as ?? part?.taking(); return now !== undefined && now !== as; };
export function letGo(as: string): void {
  if (waits?.as !== as) return part?.letGo(as);
  if (!waits.leads) giveUp(waits.taken.before);
}
export function leadTo(pane: string, as: string, to: string): boolean {
  if (waits?.as === as) {
    const own = waits, { signal } = own.taken.over;
    own.leads = [pane, to];
    // the rest may never come, nor the terminal, which needs it too: what was typed waits for as long as somebody stays there
    let looks = 0;
    // it is led there a moment from now, and may have left again before the first look, or before the rest came and had the field
    const look = setInterval(() => { looks += 1; if (screenAt(location.href) === to) looks = 10; else if (looks >= 10) { if (waits === own) giveUp(); else part?.leave(pane); } }, 100);
    signal.addEventListener("abort", () => clearInterval(look));
  }
  return part?.leadTo(pane, as, to) ?? true;
}
