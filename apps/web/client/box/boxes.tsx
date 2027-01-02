import { Bot, ChevronLeft, CopyX, PanelRight, Pin, SquareSplitVertical, X } from "lucide-react";
import { type MouseEvent, type RefObject, type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { Broken } from "../broken.tsx";
import { Edge } from "../edge.tsx";
import { enter, go, placeNow } from "../go.ts";
import { Held } from "../held.tsx";
import { useKey } from "../keys.ts";
import { later } from "../later.ts";
import { stands } from "../moves.ts";
import { slides } from "../slides.ts";
import { CARD } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { goneOf, isHeld, linkTo, paneOf, pcAt } from "../pcs.ts";
import { PHONE } from "../screens/pane.tsx";
import { use, useWhose } from "../used.ts";
import { HOME } from "../way.ts";
import { t } from "./words.ts";
import { FileBox } from "./file.tsx";
import { oneWay } from "./first.ts";
import { fixed, placed, wholePath } from "./files.ts";
import { ChangesBox } from "./changes.tsx";
import { Awaited } from "../awaited.tsx";
import { type BoxProps, type Ends, Frame, type Neighbour, Note, OpenFiles, Rail, TOOL } from "./frame.tsx";
import { Arrives } from "./arrives.ts";
import { withBack, withNext } from "./back.ts";
import { change } from "./change.ts";
import { LEAST_PX, orderOf, partsOf, withHeights } from "./heights.ts";
import { boxesOf, boxWidth, BROWSER, isPage, type Open, type Place, SHOWN, thingAt } from "./open.ts";
import { canReopen, close, reopen } from "./closed.ts";
import { found, frontOf, openBy as opens, isFile, tabsIn, toSide, visibleFolder, withFront } from "./with-open.ts";
import { Tabs } from "./rail.tsx";
import { WebBox } from "./web.tsx";
import { AgentBox, type Beside } from "./agent.tsx";
import { Leads as Lead } from "../tiles/lead.ts";
import { back, shared, without1 } from "../tiles/record.ts";
import { drawHead, inHead } from "../tiles/show.ts";
import { TAB } from "../tiles/around.ts";
import { words } from "../tiles/words.ts";

const useHelper = later(() => import("../chat/helper.tsx"));
/** It comes with all that shows a chat, which a file needs nothing of. */
function HelperBox(given: BoxProps & { at: string }) {
  const helper = useHelper();
  return helper ? <helper.HelperBox {...given} /> : <Frame icon={Bot} name={t.helper} {...given.ends}><Note><Awaited part={useHelper} /></Note></Frame>;
}

/** Each stands for one thing alone: what it holds is not to be taken for that of another. */
const nameOf = ({ at, pc, pane }: Pick<BoxProps, "pc" | "pane"> & Pick<Place, "at">): string => [pc.address, thingAt(fixed(pane, at)), at === "changes" ? pane.folder : (at.startsWith("helper/") || at === BROWSER) && pane.id].join("|");
/** What stands at a place: a file or a folder, what changed, a page, or what a helper says. */
export function Box({ at, ...given }: BoxProps & Pick<Place, "at">) {
  const [kind, name = ""] = at.split("/"), [what = "", named] = name.split(";").map(decodeURIComponent);
  const key = nameOf({ at, ...given });
  return kind === "file" ? <FileBox key={key} {...given} at={what} named={named} /> : kind === "web" ? <WebBox key={key} {...given} at={what} /> : kind === "helper" ? <HelperBox key={key} {...given} at={what} /> : <ChangesBox key={key} {...given} />;
}

export { canReopen, reopen, toSide };
/** Opens what a link leads to. `stands`: the boxes were in sight as it was pressed, and then the button of a folder closes the one that is, unless somebody writes in it. */
export function openBy(link: HTMLElement, pc: PcView, home: string, place: Place, busy: ReadonlySet<number>, large: boolean, stands: boolean): void {
  const pane = paneOf(pc, place.pane), folder = pane && stands && !large && link.dataset["toggleFolder"] !== undefined ? visibleFolder(boxesOf(home), { pane: pane.id, at: fixed(pane, place.at) }) : undefined;
  if (folder && !busy.has(folder.id)) close(home, folder.id); else opens(link, pc, home, place, busy, large);
}
/** What goes on by itself beside the pane of the address, `front`: who goes where from what is shown there, the key that opens again what was closed last, and that the page an agent uses comes beside its pane. A phone on its side is wide, and has no room for that all the same. */
export function Leads({ home, covered, known, busy, sight, sees, ...given }: Parameters<typeof Lead>[0] & Pick<Parameters<typeof Arrives>[0], "covered" | "known" | "sight"> & { home: string; busy: RefObject<Set<number>>; sees: (box: Place) => boolean }) {
  const { pcs, front } = given, pc = pcAt(pcs, front), pane = pc && paneOf(pc, front.slice(pc.address.length + 1));
  useKey("reopen", !covered && pc && canReopen(home, sees) ? () => reopen(home, (id) => paneOf(pc, id) !== undefined, [...busy.current], sees) : undefined);
  return <><Lead {...given} />{pc && pane && home && !PHONE && <Arrives {...{ pcs, pc, sight, covered, known }} />}</>;
}
/** Takes a file from its page to a box beside its pane; what was closed last opens there too. */
export function ToSide({ pc, pane, workspace, at, covered }: Pick<BoxProps, "pc" | "pane"> & Pick<Place, "at"> & { workspace: string; covered: boolean }) {
  const home = `${pc.address}|${workspace}`, any = `${pc.address}|`;
  useKey("reopen", !covered && canReopen(any) ? () => { const beside = reopen(any, (id) => paneOf(pc, id) !== undefined); if (beside !== undefined) go(linkTo(pc, beside)); } : undefined);
  return <button type="button" {...use("file_beside")} className={TOOL} aria-label={t.besidePane} title={t.besidePane} onClick={() => toSide(pc, home, { pane: pane.id, at })}><PanelRight size={16} /></button>;
}

/** What is only shown around the tab, under a head by which it goes elsewhere there, and by a click on which one is in it. To put it away ends nothing in it. `stays` says of one that stood there before whether it can come back. */
export function Shown({ box, beside, stays }: { box: Open; beside: Beside; stays: (was: Place) => boolean }) {
  const { id, was } = box, { key, pane, where } = beside, whose = useWhose();
  // whoever was in it and pressed that goes on in the tab; with a key they have it still, and the next one is not for a terminal
  const leave = ({ detail }: MouseEvent): void => { change(SHOWN, (all) => without1(all, id)); if (placeNow() === key) enter(TAB, detail === 0); };
  const away = <button type="button" {...use("box_away")} className="flex h-6.5 flex-none items-center rounded-sm px-2 text-xs text-dim hover:bg-hover hover:text-strong touch:h-11 touch:px-3" aria-label={words.fromHere} title={words.fromHere} onClick={leave}>{words.takeAway}</button>;
  const ends: Ends = { show: () => {}, after: away, before: was.length > 0 && <button type="button" {...use("box_back")} className={`${TOOL} -ml-1.5`} aria-label={t.back} title={t.back} onClick={() => change(SHOWN, (all) => back(all, id, stays))}><ChevronLeft size={18} /></button> };
  // it has no number as the boxes have, for a link in it opens nothing in the place of one of them
  return <div ref={stands} {...whose} data-box="" className="flex min-w-0 flex-1 p-0.75 data-drawn:opacity-55" onMouseDown={(event) => { if (inHead(event.target as Element)) event.preventDefault(); }} onClick={({ target, currentTarget }) => { if (/* a mouse is held by all of the box, whatever it pressed */ target === currentTarget || (inHead(target as Element) && !(target as Element).closest("button"))) enter(key); }}
    onPointerDown={({ nativeEvent, currentTarget }) => drawHead(nativeEvent, { key, run: box.run, name: pane.title, sign: currentTarget.querySelector(".mark"), where })}>
    <Held of={key} instead={(again, error) => <section className={`box h-full min-h-0 flex-1 ${CARD}`}><div className="flex justify-end p-0.75">{away}</div><Broken again={again} error={error} /></section>}><AgentBox beside={beside} ends={ends} /></Held>
  </div>;
}
/** Where it is drawn in the `column` of the boxes. */
const boxOf = (column: HTMLElement, box: Open | undefined): HTMLElement | null => box ? column.querySelector(`[data-box="${box.id}"]`) : null;
/** The line between two of those was drawn aside. */
export const share = (between: readonly [string, string], share: number): void => change(SHOWN, (all) => shared(all, between, share));

/** The boxes beside a pane, one under the other with an edge between each two, and the edge between them and it. What nobody `sees` by now, as the page of another tab, goes on out of sight. `size`: how wide that one is to be. */
export function Boxes({ pc, pane: beside, workspace, boxes, sees, busy, size, resize }: { pc: PcView; pane: Pane; workspace: string; boxes: readonly Open[]; sees: (box: Place) => boolean; busy: RefObject<Set<number>>; size: number | null; resize: (size: number | null) => void }) {
  const tabs = tabsIn(boxes), front = frontOf(boxes), parts = partsOf(boxes.filter((box) => tabs.includes(box) || sees(box)));
  const open = useMemo(() => {
    const all = new Map<string, boolean>();
    for (const box of boxes) {
      const thing = thingAt(box.at);
      if (!thing.startsWith("file/")) continue;
      // one file may stand in two of them, by two of its names or for two panes
      const pane = paneOf(pc, box.pane) ?? beside, path = oneWay(wholePath(pane, placed(decodeURIComponent(thing.slice("file/".length))).path), pane.folder);
      all.set(path, all.get(path) || box === front || !tabs.includes(box));
    }
    return all;
  }, [boxes]);
  const column = useRef<HTMLDivElement>(null), now = useRef({ tabs, front });
  now.current = { tabs, front };
  /** The tabs are on their way to the side, over the place of the one in sight. */
  const [way, setWay] = useState<Pick<CSSProperties, "top" | "height"> | null>(null), row = useRef<ReturnType<typeof slides>>(null);
  useEffect(() => {
    const on = column.current!;
    row.current = slides(on, {
      uses: "box_swipe", all: () => now.current.tabs.length, at: () => now.current.tabs.indexOf(now.current.front!),
      go: (at) => { const next = now.current.tabs[at]; if (next) change(workspace, (all) => withFront(all, next.id)); },
      may: (at) => at.closest<HTMLElement>("[data-box]")?.dataset["box"] === String(now.current.front?.id),
      part: (at) => boxOf(on, now.current.tabs[at])?.querySelector("[data-card]") ?? null,
      moves: (are) => { const front = boxOf(on, now.current.front); setWay(are && front ? { top: front.offsetTop, height: front.offsetHeight } : null); },
    });
    return () => { row.current!.stop(); row.current = null; };
  }, [workspace]);
  /** The line between these two: the upper one is to be so high, and the lower one has the rest of their `room`. */
  const draws = (upper: Open, lower: Open, size: number, room: number): void => {
    const heights = new Map(parts.map(({ box }) => [box.id, box === upper ? size : box === lower ? room - size : boxOf(column.current!, box)!.getBoundingClientRect().height]));
    change(workspace, (all) => withHeights(all, heights));
  };
  useLayoutEffect(() => row.current?.follow(), [tabs.map(({ id }) => id).join(), front?.id, way]);
  return <OpenFiles.Provider value={open}>
    <Edge uses="box_resize" way="across" label={t.widthOfBoxes} size={size} least={(room) => room / 4} most={(room) => room * 3 / 4} resize={resize}
      className="peer pointer-events-auto relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-1 before:w-2 after:absolute after:top-1/2 after:-left-0.5 after:h-9 after:w-1 after:-translate-y-1/2 after:rounded-full hover:after:bg-accent focus-visible:after:bg-accent active:after:bg-accent" />
    {/* a page in a box would take the pointer from the edge */}
    <div ref={column} style={{ width: boxWidth(size) }} className="pointer-events-auto relative flex flex-none flex-col overflow-x-hidden overflow-y-auto bg-chrome peer-active:pointer-events-none">
      {/* they stand before all boxes, which an edge in use lets nothing get to; `order` brings each to its place */}
      {parts.slice(1).map(({ box, part }, at) => { const above = parts[at]!, both = above.part + part; return <Edge key={tabs.includes(box) ? "tabs" : box.id} uses="box_resize_height" way="down" label={t.heightOfBoxes} size={Math.round(above.part / both * 100)} /* in parts of a hundred, unlike the least */ least={() => LEAST_PX} most={(room) => room - LEAST_PX}
        between={() => [boxOf(column.current!, above.box), boxOf(column.current!, box)]} resize={(size, room) => draws(above.box, box, size ?? room / 2, room)} style={{ order: orderOf(boxes, box) }}
        className="peer relative z-10 h-0 flex-none cursor-row-resize outline-none before:absolute before:inset-x-0 before:-top-1 before:h-2 after:absolute after:-top-0.5 after:left-1/2 after:h-1 after:w-9 after:-translate-x-1/2 after:rounded-full hover:after:bg-accent focus-visible:after:bg-accent active:after:bg-accent touch:before:inset-x-[calc(50%-3rem)] touch:before:-top-6 touch:before:h-7 touch:after:bg-line-strong" />; })}
      {boxes.map((box) => <OneBox key={`${workspace} ${box.id}`} pc={pc} pane={paneOf(pc, box.pane) ?? (isHeld(pc, box.pane) ? goneOf(box.pane) : beside)} workspace={workspace} box={box} sees={sees} busy={busy}
        tabs={tabs.includes(box) ? tabs : null} on={tabs.includes(box) ? box === front : sees(box)} way={box !== front && Math.abs(tabs.indexOf(box) - tabs.indexOf(front!)) === 1 && tabs.includes(box) ? way : null} order={orderOf(boxes, box)} part={parts.find((one) => one.box === box)?.part} />)}
    </div>
  </OpenFiles.Provider>;
}

/** What a browser draws as a picture, by its ending: a tab that nobody has looked at yet was not read. */
const PICTURE = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;

/** `tabs`: those it shares its place with, null where it has one alone; `on`: it is in sight; `way`: where it comes into sight from the side, beside the one that is; `part`: of the height, where it is in sight. */
function OneBox({ pc, pane, workspace, box, sees, busy, tabs, on, way, order, part }: { pc: PcView; pane: Pane; workspace: string; box: Open; sees: (box: Place) => boolean; busy: RefObject<Set<number>>; tabs: readonly Open[] | null; on: boolean; way: CSSProperties | null; order: number; part: number | undefined }) {
  // what nobody has looked at since the page came is not read
  const met = useRef(false);
  if (on || way) met.current = true;
  const { id, at, pinned, was } = box;
  const editing = useCallback((on: boolean): void => { if (on) busy.current.add(id); else busy.current.delete(id); }, [id]);
  const pin = pinned ? t.unpin : t.pin, leaves = useRef<(() => void) | null>(null);
  const file = isFile(box), keep = (): void => change(workspace, (all) => all.map((box) => box.id === id ? { ...box, pinned: !pinned, tall: undefined } : box));
  const pins = <button type="button" {...use("box_pin")} className={`${TOOL} aria-pressed:text-accent`} aria-label={pin} title={pin} aria-pressed={!!pinned} onClick={keep}><Pin size={16} className={pinned ? "fill-current" : ""} /></button>;
  // a file has its cross on its tab, and a pin only where it stands on its own
  const after = file ? pinned && pins : <>{!isPage(box) && pins}
    <button type="button" className={TOOL} aria-label={t.close} title={t.close} onClick={() => { leaves.current?.(); close(workspace, id); }}><X size={18} /></button>
  </>;
  const rail: Ends["rail"] = file ? (shown) => <Tabs workspace={workspace} tabs={tabs ?? [box]} box={box} {...shown && { shown }} /> : undefined;
  const more: Ends["more"] = file && !pinned ? [{ icon: SquareSplitVertical, label: t.onItsOwn, uses: "box_pin", part: "", act: keep }, ...tabs && tabs.length > 1 ? [{ icon: CopyX, label: t.closeAll, uses: "file_close_all" as const, part: "", ends: true as const, act: () => { for (const { id } of tabs) close(workspace, id); } }] : []] : [];
  if (!met.current) return null;
  const ends: Ends = {
    editing, leaves: (does) => { leaves.current = does; }, show: (to, meant) => { change(workspace, (all) => withNext(all, box, to, meant)); found(workspace, id, { pane: box.pane, at: to }); },
    before: was.length > 0 && <button type="button" {...use("box_back")} className={`${TOOL} -ml-1.5`} aria-label={t.back} title={t.back} onClick={() => change(workspace, (all) => withBack(all, id))}><ChevronLeft size={18} /></button>,
    pictures: tabs ? { id, bring: (id) => change(workspace, (all) => withFront(all, id)), all: tabs.flatMap((one): Neighbour[] => {
      const thing = thingAt(one.at), path = thing.startsWith("file/") ? placed(decodeURIComponent(thing.slice("file/".length))).path : "", of = one === box ? pane : paneOf(pc, one.pane);
      return of && (one === box || PICTURE.test(path)) ? [{ id: one.id, pane: of, path }] : [];
    }) } : undefined,
    after, rail, more, large: at.startsWith("file/") ? () => go(`${HOME}${pc.address}/${fixed(pane, at)}`) : undefined, reopen: canReopen(workspace, sees) ? () => reopen(workspace, (id) => paneOf(pc, id) !== undefined, [...busy.current], sees) : undefined,
  };
  return <div ref={stands} data-box={id} hidden={!on && !way} inert={way !== null} data-way={way ? "" : undefined} style={{ order, /* from nothing: a card on its way has more padding, which would count in any other basis (moving.ts) */ flexGrow: part, ...way && { ...way, position: "absolute", left: 0, right: 0 } }} className="flex min-h-48 flex-1 basis-0 flex-col rounded-md p-0.75 peer-active:pointer-events-none [&[hidden]]:hidden data-way:[&>section>header]:invisible">
    <Held of={nameOf({ at, pc, pane })} instead={(again, error) => rail ? <section className="box flex h-full min-h-0 flex-1 flex-col"><Rail tabs={rail()} after={after} /><div data-card className={CARD}><Broken again={again} error={error} /></div></section> : <section className={`box h-full min-h-0 flex-1 ${CARD}`}><div className="flex justify-end p-0.75">{after}</div><Broken again={again} error={error} /></section>}><Box pc={pc} pane={pane} at={at} ends={ends} /></Held>
  </div>;
}
