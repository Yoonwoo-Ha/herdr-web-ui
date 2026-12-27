import { Bot, ChevronLeft, Pin, X } from "lucide-react";
import { type RefObject, useCallback, useRef } from "react";
import type { Pane } from "../../protocol/v1.ts";
import { Broken } from "../broken.tsx";
import { Edge } from "../edge.tsx";
import { Held } from "../held.tsx";
import { later } from "../later.ts";
import { stands } from "../moves.ts";
import { CARD } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { goneOf, isHeld, paneOf } from "../pcs.ts";
import { t } from "./words.ts";
import { FileBox } from "./file.tsx";
import { fixed } from "./files.ts";
import { ChangesBox } from "./changes.tsx";
import { Awaited } from "../awaited.tsx";
import { type BoxProps, Frame, Note, TOOL } from "./frame.tsx";
import { withBack, withNext } from "./back.ts";
import { boxWidth, BROWSER, change, type Open, type Place, thingAt } from "./open.ts";
import { WebBox } from "./web.tsx";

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

/** The boxes beside a pane, one under the other, and the edge between them and it. `size`: how wide that one is to be. */
export function Boxes({ pc, pane: beside, workspace, boxes, busy, size, resize }: { pc: PcView; pane: Pane; workspace: string; boxes: readonly Open[]; busy: RefObject<Set<number>>; size: number | null; resize: (size: number | null) => void }) {
  return <>
    <Edge way="across" label={t.widthOfBoxes} size={size} least={(room) => room / 4} most={(room) => room * 3 / 4} resize={resize}
      className="peer pointer-events-auto relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-1 before:w-2 after:absolute after:top-1/2 after:-left-0.5 after:h-9 after:w-1 after:-translate-y-1/2 after:rounded-full hover:after:bg-accent focus-visible:after:bg-accent active:after:bg-accent" />
    {/* a page in a box would take the pointer from the edge */}
    <div style={{ width: boxWidth(size) }} className="pointer-events-auto flex flex-none flex-col overflow-x-hidden overflow-y-auto bg-chrome peer-active:pointer-events-none">
      {boxes.map((box) => <OneBox key={`${workspace} ${box.id}`} pc={pc} pane={paneOf(pc, box.pane) ?? (isHeld(pc, box.pane) ? goneOf(box.pane) : beside)} workspace={workspace} box={box} busy={busy} />)}
    </div>
  </>;
}

function OneBox({ pc, pane, workspace, box, busy }: { pc: PcView; pane: Pane; workspace: string; box: Open; busy: RefObject<Set<number>> }) {
  const { id, at, pinned, was } = box;
  const editing = useCallback((on: boolean): void => { if (on) busy.current.add(id); else busy.current.delete(id); }, [id]);
  const pin = pinned ? t.unpin : t.pin, leaves = useRef<(() => void) | null>(null);
  const after = <>
    <button type="button" className={`${TOOL} aria-pressed:text-accent`} aria-label={pin} title={pin} aria-pressed={!!pinned} onClick={() => change(workspace, (all) => all.map((box) => box.id === id ? { ...box, pinned: !pinned } : box))}><Pin size={16} className={pinned ? "fill-current" : ""} /></button>
    <button type="button" className={TOOL} aria-label={t.close} title={t.close} onClick={() => { leaves.current?.(); change(workspace, (all) => all.filter((box) => box.id !== id)); }}><X size={18} /></button>
  </>;
  return <div ref={stands} data-box={id} className="flex min-h-48 flex-1 basis-0 flex-col rounded-md p-0.75">
    <Held of={nameOf({ at, pc, pane })} instead={(again, error) => <section className={`box h-full ${CARD}`}><div className="flex justify-end p-0.75">{after}</div><Broken again={again} error={error} /></section>}><Box pc={pc} pane={pane} at={at} ends={{
      editing, leaves: (does) => { leaves.current = does; }, show: (to, meant) => change(workspace, (all) => withNext(all, box, to, meant)),
      before: was.length > 0 && <button type="button" className={`${TOOL} -ml-1.5`} aria-label={t.back} title={t.back} onClick={() => change(workspace, (all) => withBack(all, id))}><ChevronLeft size={18} /></button>,
      after,
    }} /></Held>
  </div>;
}
