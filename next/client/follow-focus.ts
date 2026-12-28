import { useEffect, useRef } from "react";
import { panesIn } from "../protocol/shape.ts";
import type { Drafts } from "./drafts.ts";
import { go, overlays } from "./go.ts";
import { isOurs } from "./layout.ts";
import type { PcView } from "./pc.ts";
import { linkTo, paneOf, pcOf, tabsOf, workspacesOf } from "./pcs.ts";
import { all } from "./settings.ts";

/** Somebody types here, or something lies open: to go elsewhere would take that from them. */
const busy = (): boolean => document.hasFocus() && (overlays() > 0 || document.querySelector("[aria-modal=true], dialog[open]") !== null
  || document.activeElement?.matches("textarea, input, select, iframe, [contenteditable]:not([contenteditable=false])") === true);

/**
 * Goes to the pane that somebody brings to the front in herdr's own window, on a device that asked for it, on the PC it looks at.
 * What comes there only because the one before it has closed was brought by nobody. One that shows already, or was passed over
 * because somebody was busy here, is not gone to later. `pane`: the one that is looked at, undefined where that is none.
 */
export function useFollow(pc: PcView | undefined, pane: string | undefined, drafts: Drafts): void {
  const own = pc && pcOf(pc), front = own?.front, before = useRef<{ address: string; run: string | undefined; front: string | undefined }>(undefined);
  useEffect(() => {
    const was = before.current;
    // what changed while nobody could tell of it, or with another run of the PC, was no step of somebody's
    before.current = pc?.connection === "live" ? { address: pc.address, run: own?.run, front } : undefined;
    if (!pc || !before.current || !front || was?.address !== pc.address || was.run !== own?.run || !was.front || was.front === front) return;
    // read here, as the settings of the terminal come with that alone
    if (all["releasePaneAway"] !== true || all["followHerdrFocus"] !== true || pane === undefined || isOurs(pc.address, front) || ![pane, front, was.front].every((id) => paneOf(pc, id))) return;
    const shows = workspacesOf(pc).flatMap((workspace) => tabsOf(pc, workspace)).some(({ shape }) => { const panes = panesIn(shape); return panes.includes(pane) && panes.includes(front); })
      || [...document.querySelectorAll<HTMLElement>("[data-agent-box]")].some(({ dataset }) => dataset["agentBox"] === `${pc.address}|${front}`);
    if (front === pane || shows || busy() || (document.hasFocus() && drafts.holds(`${pc.address}|${pane}`))) return;
    go(linkTo(pc, front), true, true);
  }, [pc, own, front, pane, drafts]);
}
