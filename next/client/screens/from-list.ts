import { PanelRight } from "lucide-react";
import type { Choice } from "../more.tsx";
import type { PcView } from "../pc.ts";
import { paneOf, workspacesOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { canShow, onScreen, screenNow, show } from "../tiles/show.ts";
import { HOME, screenAt } from "../way.ts";
import { nameOf } from "../workspaces.ts";
import { NOWHERE } from "./draw.ts";
import type { Out } from "./lift.ts";
import { words } from "./menu-words.ts";
import { PHONE } from "./pane.tsx";
import type { Place } from "./rows.tsx";

/** What runs in a pane, by its key, and where. */
export function placeOf(pcs: readonly PcView[], key: string): Place | undefined {
  const pc = pcs.find(({ address }) => key.startsWith(`${address}|`)), pane = pc && paneOf(pc, key.slice(pc.address.length + 1)), workspace = pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  return workspace && { pc, workspace, pane };
}
export const runAt = (pcs: readonly PcView[], key: string): string | undefined => { const place = placeOf(pcs, key); return place && runOf(place.pc); };

/** The pane that a row leads to: that of its agent, or the one that a press on its workspace opens. */
function keyOf(link: HTMLAnchorElement): string | undefined {
  const [, pc, pane] = /^((?:\/pc\/[^/]+)*)\/pane\/([^/]+)(?:\/(?:chat|terminal))?$/.exec(screenAt(link.href).slice(HOME.length)) ?? [];
  return pane === undefined ? undefined : `${pc}|${decodeURIComponent(pane)}`;
}
/** In which workspace it stays, and on which PC where that is another one than on the screen; nothing where both are the same, whose tabs one sees. */
function whereIs({ pc, workspace }: Place): string | undefined {
  const here = screenNow()!.dataset["home"]!;
  return here === `${pc.address}|${workspace.id}` ? undefined : [nameOf(workspace), !here.startsWith(`${pc.address}|`) && pc.name].filter(Boolean).join(" · ");
}

/** Where a row of the list can be let go of besides: on the screen, that shows what it leads to while that stays where it is. `now` gives the PCs as they are at that moment. A phone shows one pane at a time, also where it is held on its side. */
export function ontoOf(now: () => readonly PcView[], line: HTMLElement, finger: boolean): Out | undefined {
  const key = keyOf(line.querySelector("a")!), place = key === undefined ? undefined : placeOf(now(), key);
  if (key === undefined || !place || !screenNow() || (finger && PHONE)) return undefined;
  const run = runOf(place.pc), screen = onScreen({ key, run, where: whereIs(place) }), stays = (): boolean => runAt(now(), key) === run && placeOf(now(), key) !== undefined;
  return { ...screen, stays, at: (x, y) => screen.at(...stays() ? [x, y] as const : NOWHERE) };
}
/** The same in the menu of an agent, for who draws nothing. */
export const besideOf = (pcs: readonly PcView[], key: string): Choice[] => canShow(key) ? [{ icon: PanelRight, label: words.openBeside, act: () => show(screenNow()!, { key, run: runAt(pcs, key) }) }] : [];
