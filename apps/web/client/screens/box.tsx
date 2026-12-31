import { ChevronLeft } from "lucide-react";
import { useEffect, useRef } from "react";
import { Awaited } from "../awaited.tsx";
import { fixed } from "../box/first.ts";
import { BROWSER, placeOf } from "../box/open.ts";
import { cameFrom, go } from "../go.ts";
import type { ScreenProps } from "../main.tsx";
import { TOOL, useNarrow } from "../parts.tsx";
import { goneOf, linkTo, paneOf, showsPages, workspacesOf } from "../pcs.ts";
import { settings } from "../settings.ts";
import { awayAt, Whose } from "../used.ts";
import { HOME } from "../way.ts";
import { None } from "../why.tsx";
import { t } from "../words.ts";
import { useBoxes } from "./pane.tsx";

/** The box that its address names: alone on a phone, and on a PC beside its pane, whose address it then takes. */
export function BoxScreen({ pcs, at, path, covered }: ScreenProps) {
  const pc = pcs.find(({ address }) => address === at["pc"]), place = placeOf(HOME + path), boxes = useBoxes(), narrow = useNarrow();
  // a person may have the page of a pane that is gone, by which alone it is found then
  const isGone = pc?.connection === "live" && !paneOf(pc, at["pane"]!), pane = pc && (paneOf(pc, at["pane"]!) ?? (isGone && place?.at === BROWSER && showsPages(pc) ? goneOf(at["pane"]!) : undefined));
  // the file it was opened for, wherever the pane goes: a save must not reach one of the same name in its next folder.
  // Where the pane is now is known only of a PC that is connected
  const there = place && pane && fixed(pane, place.at), whole = there === place?.at || pc?.connection === "live" ? there : undefined;
  const workspace = pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id)), beside = !narrow && place && whole && workspace && `${pc.address}|${workspace.id}`;
  // the file it was when it was asked for, though its pane goes to another folder before the box is here
  const asked = useRef<typeof whole>(undefined);
  useEffect(() => { if (beside) asked.current = whole; }, [beside, path]);
  // a file whose place is the whole page, by whichever link somebody came
  const large = beside && settings.opensLarge && whole.startsWith("file/") ? `${HOME}${pc.address}/${whole}` : null;
  useEffect(() => {
    if (large) return go(large, true);
    if (!beside || !boxes) return;
    boxes.toSide(pc, beside, { pane: pane.id, at: asked.current ?? whole });
  }, [beside, boxes, large]);
  useEffect(() => { if (narrow && !covered && pc && place && whole && whole !== place.at) go(linkTo(pc, place.pane, whole), true); }, [narrow, covered, whole]);
  if (!place || !pc || !pane || !boxes || beside) return <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim">{!place ? t.gone : pc && pane ? <Awaited part={useBoxes} /> : <span><None pcs={pcs} pc={pc} /></span>}</main>;
  // back to what was there before: the chat, or the folder it was opened from
  const before = cameFrom() ?? (isGone ? `${HOME}/` : linkTo(pc, pane.id));
  return <Whose address={pc.address}><main {...awayAt(pc.address)} className="h-full min-w-0 bg-panel wide:pt-safe"><boxes.Box pc={pc} pane={pane} at={whole ?? place.at} covered={covered} ends={{
    before: <a className={`back ${TOOL}`} href={before} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a>, back: () => go(before), show: (at) => { if (!covered) go(linkTo(pc, pane.id, at), true); },
  }} /></main></Whose>;
}
