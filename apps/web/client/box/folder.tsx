import { ChevronDown, ChevronRight, Ellipsis, Eye, EyeOff, FilePlus, FileText, Folder as FolderIcon, FolderOpen, FolderPlus, House, Link, RefreshCw, Search, Undo2, X } from "lucide-react";
import { type ReactNode, type RefObject, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Folder } from "../../../../packages/wire/v1.ts";
import { copyTold } from "../copy.ts";
import { composes } from "../keys.ts";
import { More } from "../more.tsx";
import { Clear, SEARCH, TOOL, useNarrow } from "../parts.tsx";
import { since } from "../times.ts";
import { use } from "../used.ts";
import { language } from "../words.ts";
import { t } from "./words.ts";
import { along, firstRow } from "./along.ts";
import { oneWay } from "./first.ts";
import { type Face, Faces, next } from "./faces.tsx";
import { alike, editOf, folderOf, linkToFile, lostBy, lostNow, madeNow, MOST_NAMED, make, nameOf, sizeOf } from "./files.ts";
import { type BoxProps, Frame, OpenFiles, ROW } from "./frame.tsx";
import { FileSign } from "./kinds.tsx";
import { wasOpened } from "./with-open.ts";
import { useChanges } from "./use-changes.ts";
import { useNamed } from "./use-named.ts";
import { useOpened } from "./use-opened.ts";

/** How somebody left a folder: a file was opened from it, and they come back. */
interface View { words: string; /** Only its documents, from all folders below it. */ documents: boolean; /** The folders that stand open in it, the one opened last at the end. */ open: readonly string[]; /** How far down it was read. */ top: number }
const views = new Map<string, View>();
/** Somebody wants to see what begins with a dot, in every folder until the page is closed. */
let dots = false;

const why = (code: string, otherwise = t.noFile.failed): string => t.noFile[code as keyof typeof t.noFile] ?? otherwise;
const signOf = (folder: string): string => folder.includes("\\") ? "\\" : "/";
/** `path` from this folder on, which may be written with slashes on Windows too. */
const joined = (folder: string, path: string): string => `${folder.replace(/[\\/]$/, "")}${signOf(folder)}${path.replace(/\//g, signOf(folder))}`;
/** `path` and the folders on the way to it, from `folder` on. */
function wayTo(folder: string, path: string): string[] {
  const sign = signOf(folder), names = path.slice(joined(folder, "").length).split(sign);
  return names.map((_, at) => joined(folder, names.slice(0, at + 1).join(sign)));
}

/** Which files are not as in the last commit, by their whole path. Where Git says nothing, none is marked: this is a list of files first. */
function useMarks(pc: BoxProps["pc"], pane: BoxProps["pane"], reads: number): (path: string) => "new" | "changed" | undefined {
  const changes = useChanges(pc, pane, "", reads);
  const marks = useMemo(() => new Map(changes && "files" in changes ? changes.files.flatMap(({ path, what }) => what === "deleted" ? [] : [[alike(`${changes.root}/${path}`), what === "new" || what === "added" ? "new" : "changed"] as const]) : []), [changes]);
  return (path) => marks.get(alike(path));
}
/** Tells that a folder which stands there has other files now. During a turn what changed is looked at now and then anyway. */
function useNews(folder: Folder | null, pane: BoxProps["pane"], tell: () => void): void {
  const last = useRef(folder);
  useEffect(() => {
    if (last.current && folder && last.current !== folder && pane.status !== "working") tell();
    last.current = folder ?? last.current;
  }, [folder]);
}
const Dot = ({ mark }: { mark: "new" | "changed" | undefined }) => mark && <i role="img" aria-label={t.marks[mark]} title={t.marks[mark]} className={`size-1.5 wide:ml-auto flex-none rounded-full ${mark === "new" ? "bg-done" : "bg-notice"}`} />;

/** The files of a folder, each folder in it opens in its place; those of a name that is typed, from all folders below it. `again` reads it anew, and `reads` says how often that was. */
export function FolderBox({ pc, pane, path, ends, folder, takes, reads, again }: BoxProps & { /** As its address names it. */ path: string; folder: Folder; /** New ones may be made in it. */ takes: boolean; reads: number; again: () => void }) {
  const key = `${pc.address}|${folder.path}`, [view, setView] = useState<View>(() => { const { face } = next, view = { ...views.get(key) ?? { words: "", documents: false, open: [], top: 0 }, ...face && { words: "", documents: face === "documents" } }; next.face = null; views.set(key, view); return view; }), now = useRef(view), [hidden, setHidden] = useState(dots);
  const leave = (how: Partial<View>): void => { now.current = { ...now.current, ...how }; views.set(key, now.current); };
  const change = (how: Partial<View>): void => { leave(how); setView(now.current); };
  const show = (all: boolean): void => { dots = all; setHidden(all); };
  const [naming, setNaming] = useState<"file" | "folder" | null>(null);
  const field = useRef<HTMLInputElement>(null), found = useRef<HTMLUListElement>(null), entered = useRef(""), list = useRef<HTMLDivElement>(null);
  const above = parentOf(folder.path), words = view.words.trim();
  const narrow = useNarrow(), [news, setNews] = useState(0), tell = (): void => setNews((news) => news + 1), markOf = useMarks(pc, pane, reads + news);
  useNews(folder, pane, tell);
  // whoever asked for the files on a PC can look for one at once
  useEffect(() => { if (!narrow && wasOpened(field.current!)) field.current!.focus(); }, []);
  // its folders are read one after the other: it is as long as it was once they are there
  useEffect(() => {
    const box = list.current!, { top } = view;
    if (top === 0) return;
    const grown = new ResizeObserver(() => { box.scrollTop = top; }), end = (): void => grown.disconnect(), late = setTimeout(end, 3_000), own = ["pointerdown", "wheel", "keydown"] as const;
    grown.observe(box.firstElementChild!);
    for (const kind of own) addEventListener(kind, end, { passive: true, capture: true });
    return () => { clearTimeout(late); end(); for (const kind of own) removeEventListener(kind, end, { capture: true }); };
  }, []);
  const turn = (path: string): void => { const { open } = now.current; change({ open: open.includes(path) ? open.filter((other) => other !== path) : [...open, path] }); };
  const { documents } = view, face = (to: Face): void => { setNaming(null); change({ documents: to === "documents" }); };
  // a link leads to a box that stands there already as well, which nothing else tells which of the two lists was meant
  useEffect(() => {
    const tell = (of: string, at: string): void => { if (next.face && of === pane.id && at === path) { setNaming(null); change({ words: "", documents: next.face === "documents" }); next.face = null; } };
    next.tell.add(tell);
    return () => { next.tell.delete(tell); };
  }, [pane.id, path]);
  const name = (what: "file" | "folder"): void => { change({ words: "", documents: false }); setNaming(what); };
  /** Where a new one is likely meant: in the folder that was opened last, of those in sight. */
  const last = view.open.filter((path) => wayTo(folder.path, path).every((one) => view.open.includes(one))).at(-1);
  return <Frame icon={FolderOpen} name={nameOf(folder.path)} is="folder" {...ends} tools={<More label={t.more} head={folder.path} trigger={<Ellipsis size={18} />} choices={[
    ...takes ? [{ icon: FilePlus, label: t.newFile, uses: "folder_new_file" as const, act: () => name("file") }, { icon: FolderPlus, label: t.newFolder, uses: "folder_new_folder" as const, act: () => name("folder") }] : [],
    { icon: FileText, label: t.documentsOnly, uses: "files_documents", on: documents, act: () => face(documents ? "files" : "documents") },
    { id: "hidden", icon: hidden ? EyeOff : Eye, label: hidden ? t.hideHidden : t.showHidden, uses: "folder_hidden", act: () => show(!hidden) },
    { icon: Link, label: t.copyPath, uses: "folder_copy_path", act: () => void copyTold(folder.path, "path") },
    { icon: RefreshCw, label: t.readAgain, uses: "folder_reload", act: again },
    ...ends.reopen ? [{ icon: Undo2, label: t.reopenBox, uses: "box_reopen" as const, act: ends.reopen }] : [], ...ends.more ?? [],
  ]} />}>
    <div className="flex flex-none px-safe-2 pt-2"><Faces pc={pc} pane={pane} on={documents ? "documents" : "files"} turn={face} /></div>
    <div className="flex-none px-safe-2 pt-2"><label className="flex h-8 items-center gap-2 rounded-md border border-hair-strong bg-input px-2 text-dim focus-within:border-accent touch:h-11"><Search size={16} className="flex-none" />
      <input ref={field} type="search" {...use("folder_find")} value={view.words} aria-label={t.findFile} placeholder={t.findFile} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="go" className={`min-w-0 flex-1 bg-transparent text-sm text-text outline-none touch:text-field ${SEARCH}`}
        onChange={({ target }) => { entered.current = ""; setNaming(null); change({ words: target.value }); }}
        onKeyDown={(event) => {
          if (composes(event.nativeEvent)) return;
          if (event.key === "ArrowDown" && !(words || documents)) { event.preventDefault(); firstRow(list.current!)?.focus(); }
          if (!(words || documents)) return;
          const known = found.current?.dataset["of"] === words, first = known ? found.current!.querySelector("a") : null;
          if (event.key === "Enter") { if (known) first?.click(); else entered.current = words; }
          if (event.key === "ArrowDown" && first) { event.preventDefault(); first.focus(); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); change({ words: "" }); }
        }} />
      {view.words && <Clear act={() => { entered.current = ""; change({ words: "" }); field.current?.focus(); }} />}
    </label></div>
    {naming && <NewOne key={naming} pc={pc} pane={pane} ends={ends} folder={folder.path} what={naming} into={last ? `${last.slice(joined(folder.path, "").length)}${signOf(folder.path)}` : ""} onEnd={(path) => {
      setNaming(null);
      if (path === undefined) return field.current?.focus();
      const way = wayTo(folder.path, path);
      if (way.some((one) => nameOf(one).startsWith("."))) show(true);
      if (naming === "file") way.pop();
      change({ open: [...now.current.open.filter((one) => !way.includes(one)), ...way] });
      again();
    }} />}
    <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-safe-2 py-2 pb-safe" onKeyDown={along} onScroll={({ currentTarget }) => leave({ top: currentTarget.scrollTop })}><div>
      {words || documents ? <Found key={`${hidden} ${documents}`} documents={documents} reads={reads} pc={pc} pane={pane} folder={folder} words={words} hidden={hidden} list={found} entered={entered} markOf={markOf} /> : <>
        <div className="flex">{above && <a {...use("folder_up")} data-within className={`${ROW} pl-2 text-dim`} href={linkToFile(pc, pane.id, above)}><FolderIcon size={16} className="flex-none" />{t.folderAbove}</a>}
          <a {...use("folder_home")} data-within className={`${TOOL} ml-auto size-7 text-dim touch:size-11`} href={linkToFile(pc, pane.id, "~")} aria-label={t.homeFolder} title={t.homeFolder}><House size={16} /></a></div>
        <Entries pc={pc} pane={pane} folder={folder} depth={0} open={view.open} hidden={hidden} reads={reads} turn={turn} markOf={markOf} tell={tell} />
      </>}
    </div></div>
  </Frame>;
}

const parentOf = (path: string): string | null => /^(.*[\\/])[^\\/]+[\\/]?$/.exec(path)?.[1] ?? null;
const Line = ({ depth = 0, children }: { depth?: number; children: ReactNode }) => <p className="py-1 text-sm text-dim" style={{ paddingLeft: `${.5 + depth}rem` }}>{children}</p>;

/** What has `words` in its name below the folder, the likeliest first; of its `documents` all that have them in their path. `entered`: the words that Enter was pressed for before this was known. */
function Found({ pc, pane, folder, words, documents, reads, hidden, list, entered, markOf }: Pick<BoxProps, "pc" | "pane"> & { markOf: Tree["markOf"]; folder: Folder; words: string; documents: boolean; reads: number; hidden: boolean; list: RefObject<HTMLUListElement | null>; entered: RefObject<string> }) {
  const open = useStands(), found = useNamed(pc, pane.id, folder.path, words, !hidden, documents, folder, reads);
  useEffect(() => {
    if (!words || found?.of !== words || entered.current !== words) return;
    entered.current = "";
    list.current?.querySelector("a")?.click();
  }, [found]);
  if (found === null) return <Line>{t.opening}</Line>;
  const { of } = found, files = typeof found.files === "string" ? [] : found.files;
  return <>
    {files.length === 0 && <Line>{typeof found.files === "string" ? why(lostNow(pc, found.files)) : documents && !words ? t.noDocuments : t.noneNamed}</Line>}
    <ul ref={list} data-of={of}>{files.map((path) => <li key={path}><a {...use("folder_open_file")} className={`${ROW} ${OPEN} pl-2`} href={linkToFile(pc, pane.id, joined(folder.path, path))} title={path} {...open(joined(folder.path, path))}><FileSign name={nameOf(path)} /><span className="min-w-0 truncate">{nameOf(path)}</span><small className="min-w-0 shrink-[9999] truncate text-xs text-dim">{folderOf(path)}</small>{found.changed?.has(path) && <time className="ml-auto flex-none text-xs text-dim" dateTime={new Date(found.changed.get(path)!).toISOString()} title={new Date(found.changed.get(path)!).toLocaleString(language)}>{since(found.changed.get(path)!, Date.now())}</time>}<Dot mark={markOf(joined(folder.path, path))} /></a></li>)}</ul>
    {found.first !== undefined && <Line>{t.firstDocuments(found.first)}</Line>}
    {!documents && files.length >= MOST_NAMED && <Line>{t.bestNamed(MOST_NAMED)}</Line>}
  </>;
}

/** The name of a new file or folder. `onEnd` is told what was made, or nothing where somebody thought better of it; a file is opened to be written. */
function NewOne({ pc, pane, ends: { editing }, folder, what, into, onEnd }: BoxProps & { folder: string; what: "file" | "folder"; into: string; onEnd: (path?: string) => void }) {
  const [name, setName] = useState(into), [state, setState] = useState<"making" | { why: string } | null>(null), link = useRef<HTMLAnchorElement>(null);
  const path = joined(folder, name.trim().replace(/[\\/]+$/, "")), label = what === "file" ? t.newFile : t.newFolder;
  // no other box takes its place meanwhile
  useEffect(() => { editing?.(true); return () => editing?.(false); }, [editing]);
  async function store(): Promise<void> {
    if (state === "making" || !name.trim() || name.trim() === into) return;
    setState("making");
    const failed = await make(pc.address, pane.id, path, what === "folder").catch((error: unknown) => lostBy(pc, error) === "connection" ? "connection" : "");
    // whoever has gone elsewhere stays there
    if (!link.current) return;
    if (failed !== null) return setState({ why: failed });
    editing?.(false);
    onEnd(path);
    if (what === "folder") return;
    // the keys stay with whoever writes elsewhere meanwhile: it is only shown then
    const { activeElement: at } = document;
    if (!at || at === document.body || link.current.parentElement!.contains(at)) madeNow.add(editOf(pc, pane, path));
    link.current.click();
  }
  return <form className="flex-none px-safe-2 pt-2" onSubmit={(event) => { event.preventDefault(); void store(); }}>
    <div className="flex items-center gap-2 pl-2 text-dim">{what === "file" ? <FilePlus size={16} className="flex-none" /> : <FolderPlus size={16} className="flex-none" />}
      <input autoFocus value={name} readOnly={state === "making"} aria-label={label} placeholder={t.nameOfNew} maxLength={1000} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
        className="h-7 min-w-0 flex-1 rounded-sm border border-line-strong bg-input px-1.5 text-sm text-strong outline-none focus:border-accent touch:h-11 touch:text-field"
        onChange={({ target }) => { setName(target.value); setState(null); }} onKeyDown={(event) => { if (event.key === "Escape" && !composes(event.nativeEvent)) { event.stopPropagation(); onEnd(); } }} />
      <button type="button" className={TOOL} aria-label={t.cancel} title={t.cancel} onClick={() => onEnd()}><X size={16} /></button>
    </div>
    <a ref={link} hidden href={linkToFile(pc, pane.id, path)}>{label}</a>
    {state && state !== "making" && <p role="alert" className="py-1 pl-8 text-sm text-blocked">{why(lostNow(pc, state.why), t.notMade)}</p>}
  </form>;
}

/** A file that stands open beside is told from the others, and the one in sight from those. */
const OPEN = "data-open:text-strong aria-[current]:bg-row aria-[current]:font-medium";
function useStands(): (path: string) => { "data-open"?: ""; "aria-current"?: true } {
  const all = useContext(OpenFiles);
  return (path) => { const inSight = all.size > 0 ? all.get(oneWay(path)) : undefined; return inSight === undefined ? {} : { "data-open": "", ...inSight && { "aria-current": true } }; };
}

type Tree = Pick<BoxProps, "pc" | "pane"> & { open: readonly string[]; hidden: boolean; reads: number; turn: (path: string) => void; depth: number; markOf: ReturnType<typeof useMarks>; tell: () => void };

function Entries({ folder: { path, entries, cut }, ...tree }: Tree & { folder: Folder }) {
  const { pc, pane, hidden, depth, markOf } = tree, stands = useStands(), shown = hidden ? entries : entries.filter(({ name }) => !name.startsWith("."));
  if (shown.length === 0 && !cut) return <Line depth={depth}>{entries.length > 0 ? t.onlyHidden : t.emptyFolder}</Line>;
  return <ul>{shown.map(({ name, folder, size }) => {
    const whole = joined(path, name);
    return <li key={name}>{folder ? <Branch {...tree} path={whole} /> : <a {...use("folder_open_file")} className={`${ROW} ${OPEN}`} style={{ paddingLeft: `${.5 + depth}rem` }} href={linkToFile(pc, pane.id, whole)} {...stands(whole)}><i className="w-3.5 flex-none" /><FileSign name={name} /><span className="truncate">{name}</span><small className="ml-auto flex-none text-xs text-dim wide:hidden">{sizeOf(size)}</small><Dot mark={markOf(whole)} /></a>}</li>;
  })}{cut && <li><Line depth={depth}>{t.andMore}</Line></li>}</ul>;
}

/** A folder that opens in its place. */
function Branch({ path, ...tree }: Tree & { path: string }) {
  const { pc, pane, turn, depth, reads } = tree, open = tree.open.includes(path), [opened] = useOpened(pc, pane, open ? path : null, reads);
  useNews(opened?.kind === "folder" ? opened.folder : null, pane, tree.tell);
  const Turn = open ? ChevronDown : ChevronRight, Icon = open ? FolderOpen : FolderIcon;
  return <>
    <button type="button" {...use("folder_turn")} className={ROW} style={{ paddingLeft: `${.5 + depth}rem` }} aria-expanded={open} onClick={() => turn(path)}><Turn size={14} className="flex-none text-dim" /><Icon size={16} className="flex-none text-dim" /><span className="truncate">{nameOf(path)}</span></button>
    {open && opened && (opened.kind === "folder" ? <Entries {...tree} folder={opened.folder} depth={depth + 1} /> : <Line depth={depth + 1}>{why(opened.kind === "none" ? opened.why : "failed")}</Line>)}
  </>;
}
