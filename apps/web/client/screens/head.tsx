import { Ellipsis, Maximize2, Minimize2, Pencil, X } from "lucide-react";
import type { ReactNode } from "react";
import type { Pane, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import { nameOf } from "../box/first.ts";
import { go } from "../go.ts";
import { isLocked, useLocks } from "../locks.ts";
import { type Choice, More } from "../more.tsx";
import { Mark, NoticePlace, SMALL, StatusSign, TO_ACTS, TO_NOTE, TO_TWO } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo } from "../pcs.ts";
import { use, usedAt } from "../used.ts";
import { t } from "../words.ts";
import { type Layout, Locked, Naming, splits, useOrder, useWhole } from "./tabs.tsx";

/** Where a pane is: its folder, unless it is called after that, and the branch where that is known, in the folder of the workspace itself. */
function placeOf({ folder, title }: Pane, { branch, folder: opened }: Workspace): string {
  const name = nameOf(folder);
  return [name !== title && name, folder === opened && branch].filter(Boolean).join(" · ");
}

/** The buttons that go last where the name has no room beside them. */
const LAST = "@max-[17rem]:hidden touch:@max-[26rem]:hidden";

/** The head of a pane on a PC when more than one stands on the screen: what it is, where, how it stands, and what is done with it. */
export function Head({ pc, workspace, tab, pane, on, status, turn, layout, asks, tell }: { /** Whom it tells where its terminal has room for a note, on a touch screen. */ tell: Parameters<typeof NoticePlace>[0]["tell"] | undefined; pc: PcView; workspace: Workspace; tab: Tab; pane: Pane; on: boolean; /** How it stands for who looks at it; null where nobody can say. */ status: Pane["status"] | null; /** To its other face. */ turn: ReactNode; layout: Layout; /** The menu of a pane is here, with all that can be done with it. */ asks: boolean }) {
  useLocks();
  const key = `pane:${pane.id}`, only = "pane" in tab.shape, whole = tab.alone !== null, place = placeOf(pane, workspace), all = useWhole(asks);
  const shapes: Choice[] = tab.fixed ? [] : [...splits(pane.id, layout), { id: "zoom", icon: whole ? Minimize2 : Maximize2, label: whole ? t.unzoomPane : t.zoomPane, uses: "pane_zoom", act: () => { if (!on) go(linkTo(pc, pane.id), true); void layout.change({ do: "alone", pane: pane.id, on: !whole }); } }];
  return (
    // a press on it takes the focus from nobody who types, and who comes to it by the keyboard is not yet in the pane
    <header className={`group/head @container flex h-8 flex-none items-center gap-1.5 border-b border-hair pr-0.75 pl-2.5 text-xs touch:h-11 ${on ? "bg-tab text-strong" : "bg-chrome text-dim"}`}
      onPointerEnter={useOrder.want} onFocus={(event) => event.stopPropagation()} onMouseDown={(event) => { if (!(event.target as Element).closest("input")) event.preventDefault(); }}>
      <Mark agent={pane.agent} size={14} />
      {tell && <NoticePlace of={pane.id} tell={tell} />}
      {layout.naming === key ? <Naming label={t.renamePane} name={pane.title} onName={(name) => { layout.name(null); if (name !== null) void layout.change({ do: "name", pane: pane.id, name }); }} /> : <>
        <a href={linkTo(pc, pane.id)} data-replace className={`flex h-full min-w-0 flex-1 items-center gap-2 ${TO_NOTE}`} onDoubleClick={layout.may ? () => { usedAt(pc.address, "pane_double_click"); layout.name(key); } : undefined}>
          <b className="truncate font-semibold tracking-tight">{pane.title}</b>{place && <small className="min-w-0 shrink-[99] truncate text-xs text-dim" title={pane.folder}>{place}</small>}</a>
        {status && <span className="mx-1 grid flex-none place-items-center empty:hidden"><StatusSign {...pane} status={status} /></span>}
        <span className={`contents ${TO_TWO}`}>{turn}</span>
        {layout.may && <span className={`flex flex-none ${TO_ACTS}`}>
          {/* the menu of a right click, with what its face offers and what else has no button here; until that has come, what has no room in the head */}
          {all ? <button type="button" {...use("pane_menu")} data-asks className={SMALL} aria-label={t.paneActions(pane.title)} title={t.paneActions(pane.title)} aria-haspopup="menu"><Ellipsis size={14} /></button> : <More label={t.paneActions(pane.title)} look={SMALL} trigger={<Ellipsis size={14} />} choices={[
            { icon: Pencil, label: t.renamePane, uses: "pane_rename", act: () => layout.name(key) }, ...only ? shapes.slice(0, 2) : shapes, { icon: X, label: t.closePane, uses: "pane_close", ends: true, act: () => layout.close(tab, pane.id) },
          ]} />}
          {shapes.map(({ icon: Icon, label, act, uses }, i) => <button key={i} type="button" {...use(uses!)} className={`${SMALL} ${i < 2 ? "@max-[26rem]:hidden" : LAST} ${only && i === 2 ? "invisible" : ""}`} aria-label={label} title={label} onClick={(event) => { if (event.detail < 2) act?.(); }}><Icon size={14} /></button>)}
          {isLocked(pc, pane) ? <Locked name={pane.title} /> : <button type="button" {...use("pane_close")} className={`${SMALL} ${LAST}`} aria-label={t.closePane} title={t.closePane} onClick={(event) => { if (event.detail < 2) layout.close(tab, pane.id); }}><X size={14} /></button>}
        </span>}
      </>}
    </header>
  );
}
