import type { Shape } from "../../../../packages/wire/v1.ts";
import { panesIn } from "../../../../packages/wire/shape.ts";
import { change } from "../box/change.ts";
import { SHOWN } from "../box/open.ts";
import { draw, type Onto } from "../screens/draw.ts";
import { HOME, screenAt } from "../way.ts";
import { aim, type There } from "./aim.ts";
import { follow, likeness, makesWay } from "./likeness.ts";
import { type Ran, shown } from "./record.ts";
import { words } from "./words.ts";

/** What is drawn over the screen, to be shown there. */
export interface Named extends Ran {
  /** What goes with the mouse, but for one that does so already (screens/lift.ts). */
  name?: string; sign?: Element | null | undefined;
  /** Where it goes to another place too, and a line shows which: nothing goes with the mouse there. */
  among?: Element;
  /** The workspace it stays in; nothing where that is the one on the screen, in whose row its tab stays. */
  where?: string | undefined;
}
/** The pane that a link leads to, by `address|pane`, and with which of its faces; nothing for any other link. */
export function named(href: string): { key: string; face: string } | undefined {
  const [, pc, pane, face = ""] = /^((?:\/pc\/[^/]+)*)\/pane\/([^/]+)(?:\/(?:chat|(terminal)))?$/.exec(screenAt(href).slice(HOME.length)) ?? [];
  return pane === undefined ? undefined : { key: `${pc}|${decodeURIComponent(pane)}`, face };
}
/** The screen that can show something around the tab in front (screens/split.tsx), how all of it stands there, and what the tab has itself. */
export const screenNow = (): HTMLElement | null => document.querySelector<HTMLElement>("[data-around]");
const shapeOn = (screen: HTMLElement): Shape => JSON.parse(screen.dataset["around"]!) as Shape;
const isIn = (screen: HTMLElement, key: string): boolean => screen.dataset["panes"]!.split("\n").includes(key);
/** Whether it can be, and is not there yet. */
export const canShow = (key: string): boolean => { const screen = screenNow(); return screen !== null && !isIn(screen, key) && !panesIn(shapeOn(screen)).includes(key); };
/** Shows it there, or at the right of the tab for who draws nothing. */
export const show = (screen: HTMLElement, one: Ran, there: There | null = null): void => change(SHOWN, (all) => shown(all, one, there, panesIn(shapeOn(screen))));

/** What the head of a place says, or the tab in the row. */
const nameAt = (key: string): string => {
  const at = key ? document.querySelector(`[data-agent-box="${CSS.escape(key)}"]`)?.closest("section") : document.querySelector("[data-tab][data-on] a[title], [data-pane][data-in-use]");
  return at?.getAttribute("title") ?? at?.getAttribute("aria-label") ?? "";
};
/** It may be the title of somebody's work, and as long as that. */
export const short = (name: string): string => name.length > 40 ? `${name.slice(0, 39)}…` : name;
/** A line; what is `whole` in it goes to the next one as it is where there is no room for it beside the rest. */
const line = (look: string, text: string, whole = ""): HTMLElement => {
  const one = Object.assign(document.createElement("p"), { textContent: text, className: `max-w-full rounded-sm bg-pop px-2 py-1 shadow-menu ${look}` });
  one.append(Object.assign(document.createElement("span"), { textContent: whole, className: "inline-block max-w-full" }));
  return one;
};

/** Lights a part of the window, with what letting go there does in words beside the hand, each line in a box of its own; what is `whole` in the second one goes to the next as it is. It is `lit` where something would come of it. */
export function lamp(): { at: (area: { left: number; top: number; width: number; height: number }, y: number, lit: boolean, says: string, also?: readonly (readonly [text: string, whole?: string])[]) => void; waits: () => void; off: () => void } {
  let light: HTMLElement | undefined, said = "";
  return {
    at: ({ left, top, width, height }, y, lit, says, also = []) => {
      light ??= document.body.appendChild(Object.assign(document.createElement("div"), { role: "status", className: "pointer-events-none fixed z-40 grid place-content-center justify-items-center gap-1 rounded-md border-2 border-transparent p-3 text-center text-xs text-strong data-lit:border-accent data-lit:bg-accent-soft data-waits:animate-pulse" }));
      light.toggleAttribute("data-lit", lit);
      Object.assign(light.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      const now = [says, ...also.flat()].join("\n");
      if (said !== now) light.replaceChildren(line("text-sm font-semibold text-balance", says), ...also.map(([text, whole]) => line("text-dim", text, whole)));
      said = now;
      const by = makesWay(y, top + height / 2, innerHeight);
      for (const one of light.children) (one as HTMLElement).style.translate = `0 ${by}px`;
    },
    waits: () => light?.toggleAttribute("data-waits", true),
    off: () => { light?.remove(); light = undefined; said = ""; },
  };
}

/**
 * Where `one` would be shown is lit while somebody draws it over the screen: the part of it that it would have, and in
 * words beside what that is, and that it stays where it is. Where it cannot go it says why.
 */
export function onScreen(one: Named): Onto {
  const typed = document.activeElement as HTMLElement | null;
  let took: Element | null | undefined, like: HTMLElement | undefined, there: There | null = null;
  const light = lamp();
  // that is who has it right after the press, and not whoever is given it before the mouse goes
  setTimeout(() => { took ??= document.activeElement; });
  const dark = (): void => { light.off(); there = null; };
  const goes = (x: number, y: number, on: Element | undefined): void => {
    if (one.name === undefined) return;
    if (x < 0 || one.among?.contains(on ?? null)) { like?.remove(); like = undefined; return; }
    like ??= likeness(...one.sign ? [one.sign.cloneNode(true)] : [], Object.assign(document.createElement("span"), { className: "min-w-0 truncate", textContent: one.name }));
    follow(like, x, y);
  };
  return {
    at: (x, y) => {
      took ??= document.activeElement;
      const all = document.elementsFromPoint(x, y), screen = screenNow();
      goes(x, y, all[0]);
      // the list that is folded away lies over it
      if (!screen || !all.includes(screen) || all[0]!.closest("[data-peek]") || isIn(screen, one.key)) { dark(); return undefined; }
      const shape = shapeOn(screen), { left, top, width, height } = screen.getBoundingClientRect(), it = aim(shape, one.key, (x - left) / width, (y - top) / height, { width, height }, there);
      if (!it) { dark(); return undefined; }
      there = "there" in it ? it.there : null;
      const at = "there" in it ? short(nameAt(it.there.at)) : "", says = "why" in it ? words[it.why] : it.there.side ? words.at[it.there.side](at) : (panesIn(shape).includes(one.key) ? words.trades : words.inPlaceOf)(at);
      const { area } = it, also = "why" in it ? [] : [[words.onlyShown, one.where === undefined ? words.tabStays : words.staysIn(short(one.where))] as const];
      light.at({ left: left + area.left * width, top: top + area.top * height, width: area.width * width, height: area.height * height }, y, there !== null, says, also);
      return there ? screen : undefined;
    },
    put: (screen) => { if (there) show(screen, one, there); },
    off: () => {
      dark();
      like?.remove();
      // the press took the keyboard, and what is drawn takes it from nobody: what is typed next goes to who had it, unless somebody else has it by now
      if ([took, document.body].includes(document.activeElement)) typed?.focus({ preventScroll: true });
    },
  };
}
/** The head of a box or a pane, and none in what it shows. */
export const inHead = (on: Element): boolean => on.closest("[data-box], [data-pane]")?.querySelector("header")?.contains(on) === true;
/** The head of what is shown takes it to another place. */
export function drawHead(press: PointerEvent, one: Named): void {
  const on = press.target as Element, box = on.closest<HTMLElement>("[data-box]");
  if (!box || press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || !inHead(on) || on.closest("button")) return;
  // nothing in it is pressed but the buttons, so it has the mouse at once: a quick hand is over a page in a box before it is heard of
  box.setPointerCapture(press.pointerId);
  draw(press, box, { way: "x", scrolls: box, room: box, peers: () => ({ peers: [], last: undefined }), put: () => {}, onto: onScreen(one) });
}
