import { GitBranch, Monitor, PanelLeftOpen, Plus, Search, Terminal } from "lucide-react";
import { Fragment, type ReactNode, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Edge, useSize } from "./edge.tsx";
import { Held } from "./held.tsx";
import { go } from "./go.ts";
import { press, useKey, written } from "./keys.ts";
import { later } from "./later.ts";
import { stands } from "./moves.ts";
import { Mark, SettingsLink, StatusSign, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { canBegin, isAway, isOn, linkTo, ownOf, pcAt } from "./pcs.ts";
import { placings } from "./placing.ts";
import { standOf, type ReadMarks } from "./read.ts";
import { all, subscribeSettings } from "./settings.ts";
import { stripPcs } from "./strip-groups.ts";
import { awayAt, use } from "./used.ts";
import { HOME } from "./way.ts";
import { t } from "./words.ts";
import { nameOf, tagOf } from "./workspaces.ts";
import type { Standing } from "./screens/pauses.ts";
import type { NewSpace } from "./screens/plus.tsx";

/** Only who chose that the list comes to the mouse has it. */
const usePeek = later(() => import("./peek.tsx"));

interface StripProps { pcs: readonly PcView[]; stand: Standing; read: ReadMarks; chosen: string | undefined }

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
  const plus = begins && isOn(on) && <button type="button" {...use("list_new")} className={`${TOOL} text-dim disabled:opacity-50`} disabled={newSpace.busy(on)} aria-label={t.newSpace} title={t.newSpace} onClick={() => newSpace.start(on)}><Plus size={16} /></button>;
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
        <Edge uses="list_resize" way="across" label={t.listWidth} size={width} least={240} most={(room) => Math.min(520, room / 2)} resize={resize}
          className="relative z-10 w-0 flex-none cursor-col-resize outline-none before:absolute before:inset-y-0 before:-left-0.5 before:w-2 after:absolute after:inset-y-0 after:-left-px after:w-px hover:after:bg-line-strong focus-visible:after:bg-accent active:after:bg-accent" />
      </>)}
      {/* what stands left of it keeps clear of the notch of a phone on its side */}
      <div className={`flex min-w-0 flex-1 flex-col ${list ? "[--beside:0px]" : ""}`}>{list && folded && !peeks && newSpace.said}<div className="min-h-0 flex-1">{children}</div></div>
    </div>
  );
}

/** Every pane as its mark, grouped by project, one press away. */
function Strip({ pcs, stand, read, chosen, open, plus, unfold, peeks }: StripProps & { open: ReactNode; plus: ReactNode; unfold: () => void; /** The list is there too, and has a field to look in. */ peeks: boolean }) {
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  useSyncExternalStore(placings.subscribe, placings.now);
  // the list knows how to look for something, once it is there
  const find = (): void => { flushSync(unfold); press("search"); };
  useKey("search", peeks ? undefined : find);
  const line = <hr className="my-1 h-px w-5 flex-none border-0 bg-hair" />;
  const groups = stripPcs(pcs, chosen), many = groups.length > 1 || (groups[0] !== undefined && groups[0].pc.id !== null);
  return (
    <nav className="box-content flex w-13 flex-none flex-col items-center gap-1 border-r border-hair bg-chrome pt-[calc(.5rem+var(--top))] pb-2 pl-safe touch:w-15" aria-label={t.workspaces}>
      {open}
      {plus}
      {line}
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto px-1.25 py-0.5 [scrollbar-width:none] touch:px-1">
        {groups.map(({ pc, projects }, index) => (
          <Fragment key={pc.address}>
            {many && <div title={pc.name} className={`flex w-full items-center justify-center gap-0.5 text-faint ${index > 0 ? "mt-0.5 border-t border-hair pt-2" : ""} ${isOn(pc) ? "" : "opacity-60"}`}>
              <Monitor size={10} className="flex-none" aria-hidden />
              <span className="min-w-0 truncate text-[calc(.5625rem*var(--ui))] leading-tight font-medium">{pc.name}</span>
            </div>}
            {projects.map(({ workspace, items }) => {
              const title = nameOf(workspace), label = [title, many && pc.name].filter(Boolean).join(" · ");
              const hint = [title, many && pc.name, workspace.folder].filter(Boolean).join(" · ");
              const active = items.some(({ key }) => chosen === key);
              return (
                <section key={`${pc.address}|${workspace.id}`} aria-label={label || t.workspaces} className={`flex w-full flex-col items-center gap-0.5 rounded-lg bg-row-hover p-1 ${isOn(pc) ? "" : "opacity-60"}`}>
                  <div title={hint || undefined} className="-mx-0.5 flex w-[calc(100%+0.25rem)] flex-col items-center gap-1 pt-0.5 pb-1">
                    {workspace.repo?.linked
                      ? <GitBranch size={11} className="flex-none text-dim" aria-hidden />
                      : <i aria-hidden className="block h-0.75 w-4 flex-none rounded-full" style={{ background: tagOf(workspace.id) }} />}
                    {title && <span aria-hidden className={`w-full truncate text-center text-[calc(.625rem*var(--ui))] leading-tight tracking-tight ${active ? "font-semibold text-strong" : "font-medium text-dim"}`}>{title}</span>}
                  </div>
                  <ul className="flex w-full flex-col items-center gap-0.5">
                    {items.map(({ workspace: own, pane, key }) => {
                      const name = [...new Set([pane.title, pane.topic, nameOf(own), title, pc.name])].filter(Boolean).join(" · "), { shown } = stand.get(key)!;
                      return (
                        <li key={key}>
                          <a {...awayAt(pc.address)} {...use("list_folded_row")} href={linkTo(pc, pane.id)} title={name} aria-current={chosen === key ? "page" : undefined} className="group/pane relative grid size-8.5 flex-none place-items-center rounded-md text-dim hover:bg-hover hover:text-strong aria-[current]:bg-row aria-[current]:text-strong aria-[current]:shadow-control aria-[current]:hover:bg-row touch:size-11">
                            {pane.agent ? <Mark agent={pane.agent} size={16} tint="text-text" /> : <Terminal size={16} />}
                            <span className="sr-only">{name}</span>
                            {pane.agent && !isAway(pcs, pc) && <span className="absolute right-0.5 bottom-0.5 grid h-3 min-w-3 place-items-center rounded-full bg-chrome bg-[linear-gradient(var(--row-hover),var(--row-hover))] group-hover/pane:bg-hover group-hover/pane:bg-none group-aria-[current]/pane:bg-row group-aria-[current]/pane:bg-none group-aria-[current]/pane:group-hover/pane:bg-row empty:hidden"><StatusSign {...shown} status={standOf(seen, key, shown)} /></span>}
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </Fragment>
        ))}
      </div>
      {line}
      <button type="button" {...use("list_folded_search")} className={`${TOOL} text-dim`} aria-label={t.search} title={written("search", t.search)} onClick={find}><Search size={16} /></button>
      <SettingsLink size={16} />
    </nav>
  );
}
