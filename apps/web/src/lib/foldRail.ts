/**
 * The foldable iPhone ("iPhone Duo") draws its status bar and Dynamic Island in a wide safe-area band: a
 * column at one side on the closed cover display and on the open display turned to landscape, a tall band
 * at the top of the open display in portrait. The app puts its header controls into that band instead of
 * laying a header row beside it (styles.css, `:root[data-fold-rail]`), and the room that frees goes to the
 * tabs and the transcript. Nothing else changes on any other device.
 *
 * The band is told from facts, never from the device's size: the safe area the page reads, and in the
 * phone app the window's width size class (OvisLayout, apps/mobile/ios/App/App/OvisLayoutPlugin.swift). A column
 * stands at one side only, where every other iPhone held sideways keeps the same inset at both sides for
 * its island; a top band only counts on a regular width window, which an iPhone held upright is not and
 * an iPad's short status bar never fills.
 */

import { callNative, hasNativePlugin, onIos } from "../../../../next/bridge/lib/nativeApp.ts";

export type FoldRail = { side: "left" | "right" | "top"; band: number; cover: boolean };
type Insets = { top: number; right: number; bottom: number; left: number };

const LAYOUT_PLUGIN = "OvisLayout";
/** a button (44px) must fit in it */
const MIN_BAND = 44;

/**
 * Where the status bar's band is, or null. `wide`: the app's word that the window is of the regular width
 * size class; null where no app says it (a browser, or an app built before OvisLayout), which leaves the
 * top band out and tells the closed display by the window standing upright.
 */
export function foldRailOf(insets: Insets, wide: boolean | null, upright: boolean): FoldRail | null {
  const sideBand = Math.max(insets.left, insets.right);
  if (sideBand >= MIN_BAND && Math.min(insets.left, insets.right) === 0 && sideBand >= insets.top) {
    return { side: insets.left > insets.right ? "left" : "right", band: sideBand, cover: wide === null ? upright : !wide };
  }
  if (wide === true && insets.top >= MIN_BAND && insets.left === 0 && insets.right === 0) return { side: "top", band: insets.top, cover: false };
  return null;
}

/**
 * Whether a band can be the status bar's here: iOS's, on a touch screen. Android hands a page its camera
 * cutout or its button bar at one side in landscape too, which is no place for the header.
 */
export function foldRailPlatform(env: { userAgent: string; maxTouchPoints: number }): boolean {
  return env.maxTouchPoints > 0 && onIos(env);
}

function measureInsets(): Insets {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;inset:0 auto auto 0;width:0;height:0;"
    + "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const insets = { top: parseFloat(style.paddingTop) || 0, right: parseFloat(style.paddingRight) || 0, bottom: parseFloat(style.paddingBottom) || 0, left: parseFloat(style.paddingLeft) || 0 };
  probe.remove();
  return insets;
}

async function nativeWide(): Promise<boolean | null> {
  if (!hasNativePlugin(LAYOUT_PLUGIN)) return null;
  try {
    return (await callNative<{ wide?: unknown }>(LAYOUT_PLUGIN, "get")).wide === true;
  } catch {
    return null;
  }
}

let asked = 0;

async function apply(): Promise<void> {
  const ask = ++asked;
  const wide = await nativeWide();
  // a later resize asked again: its answer is the one that counts
  if (ask !== asked) return;
  const root = document.documentElement;
  const rail = foldRailOf(measureInsets(), wide, window.innerHeight > window.innerWidth);
  if (rail === null) {
    delete root.dataset.foldRail;
    delete root.dataset.foldCover;
    root.style.removeProperty("--fold-rail-band");
    return;
  }
  root.dataset.foldRail = rail.side;
  // the cover display is narrow: the whole header goes into the side strip, not just its trailing controls
  if (rail.cover) root.dataset.foldCover = "";
  else delete root.dataset.foldCover;
  root.style.setProperty("--fold-rail-band", `${rail.band}px`);
}

export function startFoldRail(): void {
  if (!foldRailPlatform(navigator)) return;
  let frame = 0;
  let later: ReturnType<typeof setTimeout> | undefined;
  const run = (): void => { void apply(); };
  const schedule = (): void => {
    cancelAnimationFrame(frame);
    clearTimeout(later);
    // iOS reports the new safe area a moment after the rotation's resize
    frame = requestAnimationFrame(() => { run(); later = setTimeout(run, 300); });
  };
  if (document.body) run();
  else document.addEventListener("DOMContentLoaded", run, { once: true });
  // a home-screen app reports its safe area a moment after it starts too: measure again
  window.addEventListener("load", schedule, { once: true });
  for (const delay of [250, 1000, 2500]) setTimeout(schedule, delay);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) schedule(); });
  window.addEventListener("resize", schedule);
  window.addEventListener("orientationchange", schedule);
}
