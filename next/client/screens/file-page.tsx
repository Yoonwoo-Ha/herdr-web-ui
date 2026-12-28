import { ChevronLeft } from "lucide-react";
import { useCallback, useRef } from "react";
import { Awaited } from "../awaited.tsx";
import { isIn, placed, WHOLE } from "../box/first.ts";
import { thingAt } from "../box/open.ts";
import { cameFrom, go } from "../go.ts";
import type { ScreenProps } from "../main.tsx";
import { TOOL, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { goneOf, lastLooked, linkTo, paneOf, panesOf, workspacesOf } from "../pcs.ts";
import { HOME, today } from "../way.ts";
import { None, useAway } from "../why.tsx";
import { t } from "../words.ts";
import { useBoxes } from "./pane.tsx";
import type { Pane } from "../../protocol/v1.ts";

/**
 * The pane that the file at `path` belongs to: the one whose folder it is in, the nearest, and of several there or where none
 * is the one that was looked at last. A PC without any, and a path that begins nowhere, have one that stands for none: what may be read is the same with each.
 */
function homeOf(pc: PcView, path: string): Pane {
  const all = workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace));
  const last = lastLooked([pc], false), wasLast = ({ id }: Pane): boolean => last !== undefined && `${last}/`.startsWith(`${linkTo(pc, id, "")}/`);
  const near = all.filter(({ folder }) => isIn(folder, path)).sort((a, b) => b.folder.length - a.folder.length || Number(wasLast(b)) - Number(wasLast(a)));
  return WHOLE.test(path) ? near[0] ?? all.find(wasLast) ?? all[0] ?? goneOf("") : goneOf("");
}

/** The path, and the line behind it, in such an address. */
export const fileIn = (at: string): string => decodeURIComponent(thingAt(at).slice("file/".length));

/** A file in a page of its own, as a link of the earlier client names one (earlier-link.ts): by its PC and its path alone. Each has a pane of its own to go back to. */
export const FilePage = (given: ScreenProps) => <Page key={`${given.at["pc"]}|${placed(fileIn(given.path.slice(given.at["pc"]!.length + 1))).path}`} {...given} />;
function Page({ pcs, at, path: own, covered }: ScreenProps) {
  // as a box is named, with what a text called the file behind it
  const pc = pcs.find(({ address }) => address === at["pc"]), boxes = useBoxes(), why = useAway(), file = own.slice(at["pc"]!.length + 1), { path } = placed(fileIn(file)), held = useRef<string>(undefined);
  // as long as that pane is there it stays the same one, wherever it goes
  const pane = pc?.connection === "live" || held.current !== undefined ? pc && (held.current !== undefined && paneOf(pc, held.current) || homeOf(pc, path)) : undefined;
  held.current = pane?.id || undefined;
  const narrow = useNarrow(), workspace = pc && pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id));
  const address = at["pc"]!, linkFor = useCallback((at: string): string => `${HOME}${address}/${at}`, [address]);
  const read = new URLSearchParams({ read: fileIn(file) });
  if (!pc || !pane || !boxes) return <main className="grid h-full place-items-center bg-panel p-8 text-center text-dim">{pane ? <Awaited part={useBoxes} /> : <span><None pcs={pcs} pc={pc} />{/* its Ovis is from before these screens, and shows the file in its own */ pc?.connection === "update" && why && <> <why.Older pc={pc} earlier={`${today(pc.address)}&${read}`} opens={read} /></>}</span>}</main>;
  return <main className="h-full min-w-0 bg-panel wide:pt-safe"><boxes.Box pc={pc} pane={pane} at={file} covered={covered} ends={{
    before: <a className={`back ${TOOL}`} href={cameFrom() ?? (pane.id ? linkTo(pc, pane.id) : `${HOME}/`)} aria-label={t.back} title={t.back}><ChevronLeft size={20} /></a>,
    after: !narrow && workspace && <boxes.ToSide pc={pc} pane={pane} workspace={workspace.id} at={file} covered={covered} />,
    linkFor, show: (at) => { if (!covered) go(linkFor(at), true); },
  }} /></main>;
}
