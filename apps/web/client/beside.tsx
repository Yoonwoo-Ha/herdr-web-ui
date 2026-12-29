import { PanelLeftOpen, Plus, Search, Terminal } from "lucide-react";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Edge, useSize } from "./edge.tsx";
import { Held } from "./held.tsx";
import { go } from "./go.ts";
import { press, useKey, written } from "./keys.ts";
import { later } from "./later.ts";
import { stands } from "./moves.ts";
import { Mark, SettingsLink, StatusSign, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { canBegin, isAway, isOn, linkTo, ownOf, panesOf, pcAt, shownOf, workspacesOf } from "./pcs.ts";
import { standOf, type ReadMarks } from "./read.ts";
import { all, subscribeSettings } from "./settings.ts";
import { use } from "./used.ts";
import { HOME } from "./way.ts";
import { t } from "./words.ts";
import type { NewSpace } from "./screens/plus.tsx";

/** Only who chose that the list comes to the mouse has it. */
const usePeek = later(() => import("./peek.tsx"));

interface StripProps { pcs: readonly PcView[]; read: ReadMarks; chosen: string | undefined }

/** The list beside the screen on a PC: as wide as somebody wants it, or folded to a strip of marks. Without a list the screen has all of it. */
export function Beside({ list, toList, folded, fold, under, newSpace, children, ...strip }: StripProps & { /** The settings or new work lie over all of it: it stays in sight, and nobody gets there. */ under: boolean; /** Where there is no room beside the screen: opens the list over it, or closes it. */ toList: () => void; folded: boolean; fold: (now: boolean) => () => void; newSpace: NewSpace; /** With `hide` it has the button that folds it away. */ list: ((hide?: () => void) => ReactNode) | null; children: ReactNode }) {
  const [width, resize] = useSize("ovis:next-list-width", "ovis:sidebar-width");
  // on the PC of what is open beside the list
  const { pcs, chosen } = strip, on = pcAt(pcs, chosen) ?? ownOf(pcs);
  const begins = canBegin(pcs, on) && on.connection !== "signed_out";
  const comes = useSyncExternalStore(subscribeSettings, () => all["sidebarPeek"] === true) && folded && list !== null && !under, peek = usePeek(comes), [peeks, setPeeks] = useState(false), wide = `min(${width ?? 300}px, 50vw)`;
  useKey("list", list ? fold(!folded) : toList);
  useKey("begin", begins ? () => go(`${HOME}${on.address}/new`) : undefined);
  useKey("settings", () => go(`${HOME}/settings`));
  const plus = begins && isOn(on) && <button type="button" className={`${TOOL} text-dim disabled:opacity-50`} disabled={newSpace.busy(on)} aria-label={t.newSpace} title={t.newSpace} onClick={() => newSpace.start(on)}><Plus size={16} /></button>;
  const open = <button type="button" data-unfolds {...use("sidebar_by_button")} className={`${TOOL} text-dim`} aria-label={t.showList} title={written("list", t.showList)} onClick={fold(false)}><PanelLeftOpen size={16} /></button>;
  return (
    <div inert={under} className="flex h-full overflow-clip bg-chrome">
      {list && (folded ? <div className={`relative flex flex-none ${peeks ? "z-40" : ""}`}>
        <Held instead={() => <div className="pt-[calc(.5rem+var(--top))]">{open}</div>}><Strip {...strip} open={open} plus={plus} unfold={fold(false)} peeks={peeks} /></Held>
        {/* beside the strip, whose button keeps it open */ comes && peek && <peek.Peek peeks={peeks} setPeeks={setPeeks} width={wide}>{list()}</peek.Peek>}
      </div> : <>
        <div ref={stands} className="flex-none border-r border-hair bg-chrome pt-safe" style={{ width: wide }}>
          {list(fold(true))}
        </div>
        {/* on the side of the screen: the list's scroll bar ends where it begins */}
        <Edge way="across" label={t.listWidth} size={width} least={240} most={(room) => Math.min(520, room / 2)} resize={resize}
          className="relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-0.5 before:w-2 after:absolute after:inset-y-0 after:-left-px after:w-px hover:after:bg-line-strong focus-visible:after:bg-accent active:after:bg-accent" />
      </>)}
      {/* what stands left of it keeps clear of the notch of a phone on its side */}
      <div className={`flex min-w-0 flex-1 flex-col ${list ? "[--beside:0px]" : ""}`}>{list && folded && !peeks && newSpace.said}<div className="min-h-0 flex-1">{children}</div></div>
    </div>
  );
}

/** Every pane as its mark, one press away. */
function Strip({ pcs, read, chosen, open, plus, unfold, peeks }: StripProps & { open: ReactNode; plus: ReactNode; unfold: () => void; /** The list is there too, and has a field to look in. */ peeks: boolean }) {
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  // the list knows how to look for something, once it is there
  const find = (): void => { flushSync(unfold); press("search"); };
  useKey("search", peeks ? undefined : find);
  const line = <hr className="my-1 h-px w-5 flex-none border-0 bg-hair" />;
  return (
    <nav className="box-content flex w-11 flex-none flex-col items-center gap-1 border-r border-hair bg-chrome pt-[calc(.5rem+var(--top))] pb-2 pl-safe touch:w-13" aria-label={t.workspaces}>
      {open}
      {plus}
      {line}
      <ul className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
        {shownOf(pcs).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace).map((pane) => {
          const key = `${pc.address}|${pane.id}`, name = [...new Set([pane.title, pane.topic, workspace.name, pc.name])].filter(Boolean).join(" · ");
          return <li key={key}><a href={linkTo(pc, pane.id)} title={name} aria-current={chosen === key ? "page" : undefined} className={`${TOOL} text-dim aria-[current]:bg-row ${isOn(pc) ? "" : "opacity-60"}`}>
            {pane.agent ? <Mark agent={pane.agent} size={16} /> : <Terminal size={16} />}<span className="sr-only">{name}</span>
            {pane.agent && !isAway(pcs, pc) && <span className="absolute right-0.5 bottom-0.5 grid h-3 min-w-3 place-items-center rounded-full bg-chrome empty:hidden"><StatusSign status={standOf(seen, key, pane)} failed={pane.failed} background={pane.background} /></span>}
          </a></li>;
        })))}
      </ul>
      {line}
      <button type="button" className={`${TOOL} text-dim`} aria-label={t.search} title={written("search", t.search)} onClick={find}><Search size={16} /></button>
      <SettingsLink size={16} on={pcs.some(({ connection }) => connection === "live")} />
    </nav>
  );
}
