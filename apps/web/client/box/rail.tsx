import { ChevronDown, FileText, Folder, GitCompare, type LucideIcon, X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Choice, More } from "../more.tsx";
import { SMALL } from "../parts.tsx";
import { use } from "../used.ts";
import { change } from "./change.ts";
import { close } from "./closed.ts";
import { nameOf, placed } from "./files.ts";
import type { InSight } from "./frame.tsx";
import { type Open, thingAt } from "./open.ts";
import { endOf, inRow } from "./rail-fits.ts";
import { withFront } from "./with-open.ts";
import { t } from "./words.ts";

const known = ({ at }: Open): { name: string; icon: LucideIcon } => {
  if (at === "changes") return { name: t.changesTab, icon: GitCompare };
  const { path } = placed(decodeURIComponent(thingAt(at).slice("file/".length)));
  return { name: nameOf(path), icon: path.endsWith("/") ? Folder : FileText };
};

/** A name that is cut in its middle where it has no room: files that begin alike are told apart by how they end. */
function Name({ name }: { name: string }): ReactNode {
  const [head, end] = endOf(name);
  return <span className="flex min-w-0 whitespace-pre"><span className="truncate">{head}</span>{end && <span className="flex-none">{end}</span>}</span>;
}

/** Which tab begins the row of each workspace, and how wide that was: every box draws the row anew, and it is to stand as it stood, with all of its tabs from the first moment on. */
const begins = new Map<string, number>(), wide = new Map<string, number>();

const TAB = "group relative flex h-7.25 max-w-56 shrink items-center rounded-sm border text-sm tracking-tight touch:h-11", PRESS = "flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left";
/** The files that stand in one place, as the tabs of the workspace stand above them; `box` is the one in sight, and `shown` what it says of itself. Those without room are in a list. */
export function Tabs({ workspace, tabs, box, shown }: { workspace: string; tabs: readonly Open[]; box: Open; shown?: InSight }) {
  const row = useRef<HTMLDivElement>(null), [width, setWidth] = useState(() => wide.get(workspace) ?? 0), measure = (): void => setWidth(row.current!.clientWidth);
  const [from, to] = inRow(tabs.length, tabs.indexOf(box), width, begins.get(workspace)), rest = tabs.filter((_, at) => at < from || at >= to), front = (id: number): void => change(workspace, (all) => withFront(all, id));
  // one that was out of sight had no width
  useLayoutEffect(measure);
  // a pinned one has a row of its own. And until this one is measured the width is that of the one before, by which none of its tabs goes out of sight
  useLayoutEffect(() => { if (width > 0 && width === row.current!.clientWidth && !box.pinned && /* one behind it, or on its way into sight, is not there */ !row.current!.closest("[data-way], [hidden]")) { begins.set(workspace, from); wide.set(workspace, width); } });
  useEffect(() => { const sizes = new ResizeObserver(measure); sizes.observe(row.current!); return () => sizes.disconnect(); }, []);
  return <div ref={row} role="navigation" aria-label={t.openFiles} className="flex min-w-0 flex-1 items-center gap-1">
    {tabs.slice(from, to).map((one) => {
      const { id } = one, { name, icon: Icon } = id === box.id && shown ? shown : known(one);
      return id === box.id ? <div key={id} data-on data-file={id} className={`${TAB} ${/* alone beside the list it gives way to that */ to - from > 1 ? "min-w-40" : "min-w-0"} border-hair-strong bg-tab font-semibold text-strong shadow-edge`}>
        <h2 data-title className="flex h-full min-w-0 flex-1"><button type="button" className={PRESS} aria-current aria-label={shown?.count ? undefined : name} title={shown?.title ?? name}><Icon size={14} className="flex-none" aria-hidden />{shown?.count ? <span className="truncate">{name}</span> : <Name name={name} />}{shown?.count && <small className="flex-none text-xs font-normal">{shown.count}</small>}</button></h2>
        <button type="button" {...use("file_close_tab")} className={SMALL} aria-label={t.close} title={t.close} onClick={(event) => { /* the second press of a double one could close the next tab */ if (event.detail < 2) close(workspace, id); }}><X size={14} /></button>
      </div> : <div key={id} data-file={id} className={`${TAB} min-w-30 border-transparent text-dim hover:bg-row-hover`}>
        <button type="button" {...use("file_tab")} className={`${PRESS} pr-2`} aria-label={name} title={name} onClick={() => front(id)}><Icon size={14} className="flex-none" aria-hidden /><Name name={name} /></button>
        {/* over the end of the name: a tab that got wider under the mouse would push the next one from under it */}
        <span className="absolute inset-y-0 right-0 flex w-0 items-center overflow-hidden rounded-sm bg-chrome bg-linear-to-r from-row-hover to-row-hover group-hover:w-auto focus-within:w-auto"><button type="button" {...use("file_close_tab")} className={SMALL} aria-label={t.closeFile(name)} title={t.closeFile(name)} onClick={(event) => { if (event.detail < 2) close(workspace, id); }}><X size={14} /></button></span>
      </div>;
    })}
    {rest.length > 0 && <More label={t.moreTabs(rest.length)} look="flex h-7.25 flex-none items-center gap-0.5 rounded-sm px-1.5 text-xs text-dim tabular-nums hover:bg-hover hover:text-strong aria-expanded:bg-hover touch:h-11" trigger={<><ChevronDown size={14} />{rest.length}</>}
      choices={rest.map((one): Choice => { const { name, icon } = known(one); return { id: String(one.id), icon, label: name, uses: "file_tab", act: () => front(one.id) }; })} />}
  </div>;
}
