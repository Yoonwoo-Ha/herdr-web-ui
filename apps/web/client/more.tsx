import { Check } from "lucide-react";
import { type ComponentType, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { later } from "./later.ts";
import { TOOL, useNarrow } from "./parts.tsx";
import { type Use, use } from "./used.ts";
import { t } from "./words.ts";

export const useSheet = later(() => import("./sheet.tsx"));
export const useMenu = later(() => import("./menu.tsx"));

/** One thing a menu does: go somewhere, with `replace` as to another face of the same place, or `act`. */
export interface Choice { /** What it stands for, where its words are somebody's own or change: two agents may have one name. */ id?: string; icon: ComponentType<{ size?: number; className?: string }>; label: string; hint?: string; /** How it stands, as one small sign. */ sign?: ReactNode; /** Whether it is the one of several that holds now. */ on?: boolean; /** Another part of the menu begins with it, under this name if it has one. */ part?: string; /** It cannot be done now; the hint says why. */ off?: boolean; /** The key that does it too. */ keys?: string | undefined; href?: string; replace?: boolean; act?: () => void; /** What there is to choose from then, in place of these. */ into?: { title: string; choices: readonly Choice[] }; /** It ends something. */ ends?: true; /** What it is counted as; null where that is done elsewhere, or there is nothing to do. */ uses: Use | null }

/** The entries of each part of a menu; its first one has the name. */
export const partsOf = (choices: readonly Choice[]): (readonly [Choice, ...Choice[]])[] => choices.reduce<[Choice, ...Choice[]][]>((parts, choice) => {
  const last = parts.at(-1);
  if (!last || choice.part !== undefined) parts.push([choice]); else last.push(choice);
  return parts;
}, []);

export const countsAs = ({ uses }: Choice) => uses === null ? {} : use(uses);

/** What closes or deletes gets a part of its own among the others, in the order they have. */
export const apart = (choices: readonly Choice[]): Choice[] => choices.map((choice, at) => at > 0 && choice.part === undefined && choice.ends !== choices[at - 1]!.ends ? { ...choice, part: "" } : choice);

/** A button with a list of things to do: a menu at the button with a mouse, a sheet from below on a phone. */
export const More = (props: MoreProps) => useNarrow() ? <OnPhone {...props} /> : <OnPc {...props} />;

interface MoreProps { label: string; head?: ReactNode; /** None: they are still to come. */ choices: readonly Choice[]; trigger: ReactNode; /** How the button looks, where it is not a tool among others. */ look?: string; /** With which side of the button the menu lines up. */ align?: "start" | "end" | undefined }

export const row = "flex w-full items-center rounded-md px-2 text-left text-text outline-none";
export const inside = ({ icon: Icon, label, hint, sign, on, keys, ends }: Choice): ReactNode => <><Icon size={18} className={`flex-none wide:size-4 ${ends ? "text-blocked" : "text-dim"}`} /><span className={`min-w-0 flex-1 max-wide:line-clamp-3 max-wide:leading-tight max-wide:wrap-break-word wide:truncate ${ends ? "text-blocked" : ""}`}>{label}</span>{sign}{hint && <small className="ml-3 max-w-1/2 flex-none truncate text-xs text-dim">{hint}</small>}{keys && <kbd className="ml-4 font-sans text-xs text-dim max-wide:hidden">{keys}</kbd>}{on !== undefined && <span className="ml-1 grid w-4 flex-none place-items-center">{on && <Check size={14} className="text-accent" role="img" aria-label={t.chosen} />}</span>}</>;

/** Whether somebody presses what tells `press` of it, for `most` at the longest. So long it is not drawn anew: a press that ends on another button is none. */
export function usePressed(most = 3_000): [pressed: boolean, press: (event: PointerEvent) => void] {
  const [pressed, setPressed] = useState(false), over = useRef<ReturnType<typeof setTimeout>>(undefined), listens = useRef<AbortController>(undefined);
  const endIn = (ms: number): void => { clearTimeout(over.current); over.current = setTimeout(() => { listens.current?.abort(); setPressed(false); }, ms); };
  useEffect(() => () => { clearTimeout(over.current); listens.current?.abort(); }, []);
  return [pressed, ({ button, isPrimary, pointerId }) => {
    // a second finger beside the one that presses clicks nothing
    if (button !== 0 || !isPrimary) return;
    listens.current?.abort();
    const { signal } = listens.current = new AbortController();
    setPressed(true);
    // nothing tells of the end of one over a page within this one, or in a menu of the browser
    endIn(most);
    const end = (event: { pointerId: number }): void => {
      if (event.pointerId !== pointerId) return;
      // the click of a finger comes a moment after it has left, and with it the press is over
      endIn(500);
      addEventListener("click", () => endIn(0), { signal });
    };
    for (const kind of ["pointerup", "pointercancel"] as const) addEventListener(kind, end, { signal });
    document.addEventListener("visibilitychange", () => endIn(0), { signal });
  }];
}

/** The button until its menu is here and there is something in it, which then opens for a tap that came before. */
export function useEarly({ label, trigger, look = TOOL }: MoreProps) {
  const [tapped, setTapped] = useState(false), [pressed, press] = usePressed();
  return { tapped, held: pressed && !tapped, button: <button type="button" className={look} aria-label={label} title={label}>{trigger}</button>, early: <button type="button" className={look} aria-label={label} title={label} aria-busy={tapped} onPointerDown={press} onClick={() => setTapped(true)}>{trigger}</button> };
}

/** How many buttons keep a press until their menu is here. */
let keeping = 0;
const heard = new Set<() => void>(), keep = (by: 1 | -1): void => { keeping += by; for (const tell of heard) tell(); };
const hear = (tell: () => void): (() => void) => { heard.add(tell); return () => { heard.delete(tell); }; };
/** Whether a button keeps a press, or its menu is open: another one in its place would lose that. */
export const useKept = (): boolean => useSyncExternalStore(hear, () => keeping > 0);
export function useKeeps(keeps: boolean): void { useLayoutEffect(() => { if (!keeps) return; keep(1); return () => { keep(-1); }; }, [keeps]); }
/** A press is kept until its menu is here, which goes on with that while it is open, or could not be had. */
const waitsFor = ({ held, tapped }: { held: boolean; tapped: boolean }, { choices }: MoreProps, isHere: boolean, isLost: boolean): boolean => choices.length > 0 && (held || (tapped && !isHere && !isLost));

function OnPhone(props: MoreProps) {
  const sheet = useSheet(), { label, head, choices } = props, press = useEarly(props), { tapped, held, button, early } = press;
  useKeeps(waitsFor(press, props, sheet !== null, useSheet.useFailed()));
  return sheet && choices.length > 0 && !held ? <sheet.PhoneMenu {...{ label, head, button, choices, row, inside, tapped }} /> : early;
}

function OnPc(props: MoreProps) {
  const menu = useMenu(), { choices, align, head } = props, press = useEarly(props), { tapped, held, button, early } = press;
  useKeeps(waitsFor(press, props, menu !== null, useMenu.useFailed()));
  return menu && choices.length > 0 && !held ? <menu.PcMenu {...{ button, choices, row, inside, tapped, align, head }} /> : early;
}
