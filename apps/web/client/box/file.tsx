import { Code, Copy, Download, Ellipsis, ExternalLink, FileText, Folder, Link, Maximize2, Pencil, RotateCw, TableOfContents, WrapText } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { copyTold } from "../copy.ts";
import { BoxAddress } from "../chat/linked.tsx";
import { COPIES, copyPictureTold } from "../chat/copy-picture.ts";
import { asWritten, Drawn, Html, PictureAddress } from "../chat/markdown.tsx";
import { more } from "../chat/more-words.ts";
import { Stage, StageTools, useStage } from "../chat/stage.tsx";
import { Awaited } from "../awaited.tsx";
import { keep, kept, STORE_MS } from "../kept.ts";
import { later } from "../later.ts";
import { type Choice, More, usePressed } from "../more.tsx";
import { useNarrow } from "../parts.tsx";
import { settings, subscribeSettings } from "../settings.ts";
import { isLocalPage } from "./pages.ts";
import { sessionAt } from "./session.ts";
import { soon } from "../soon.ts";
import { use } from "../used.ts";
import { inOwnWindow } from "./own-window.ts";
import { download, HOME, openAlone } from "../way.ts";
import { downloadTold } from "./downloads.ts";
import { t } from "./words.ts";
import { about, addressOf, atFile, editOf, folderOf, inFolder, linkToFile, madeNow, lostBy, lostNow, nameOf, pictureOf, placed, save, shortOf, sizeOf, urlOf, wholePath } from "./files.ts";
import { Contents } from "./contents.tsx";
import { FolderBox } from "./folder.tsx";
import { BoxMenu, type BoxProps, Frame, Note, PART_OF_SWITCH, ROW, Switch, TOOL } from "./frame.tsx";
import { type Opened, read } from "./read.ts";
import { useGuarded } from "./keyboard.ts";
import { headingsOf, useParts, useReading } from "./reading.ts";
import { Source } from "./source.tsx";
import { Typed } from "./typed.tsx";
import { useAddress } from "./use-address.ts";
import { useRoom } from "./use-room.ts";
import { useOpened } from "./use-opened.ts";

type Text = Extract<Opened, { kind: "text" }>;
/** What somebody wrote over the text with `tag` and has not saved. It is kept on the device until they save it or drop it. */
interface Edit { tag: string; text: string }

/** The view over the whole window that a picture of a chat has. */
const useEnlarged = later(() => import("./enlarged.tsx"));
const usePdf = later(() => import("./pdf.tsx"));
/** In a frame Android's browsers show nothing of a PDF, and an iPhone or iPad its first page alone. */
const showsPdf = (): boolean => navigator.pdfViewerEnabled !== false && !matchMedia("(pointer: coarse)").matches;
function Pages(given: { url: string; read: Opened; name: string; otherwise: ReactNode }) {
  const part = usePdf();
  return part ? <part.Pdf {...given} /> : <div className="m-auto"><Awaited part={usePdf} /></div>;
}

/** It is shown over the whole window, the picture `own` among `all`. */
type Enlarged = Omit<Parameters<NonNullable<ReturnType<typeof useEnlarged>>["Enlarged"]>[0], "src">;
/** Its size is its own until somebody makes it larger. */
function Shown({ src, read, name, picture, otherwise, enlarged }: { enlarged: Enlarged | null; src: string; read: Opened; name: string; picture: RefObject<HTMLImageElement | null>; /** Where the browser cannot draw it. */ otherwise: ReactNode }) {
  const staged = useStage({ most: 1 }), /** By what was read, as an error may come before any effect: read again, it may be a picture. */ [broken, setBroken] = useState<Opened | null>(null), lost = broken === read;
  useEffect(() => { picture.current = staged.image.current; return () => { picture.current = null; }; }, [lost]);
  const large = useEnlarged(enlarged !== null);
  if (lost) return <Note>{t.notShown}<br />{otherwise}</Note>;
  return <div className="relative min-h-0 flex-1"><Stage of={staged} src={src} name={name} look="absolute inset-0" rests lost={() => setBroken(read)} />
    <StageTools of={staged} look="absolute right-[calc(.75rem+env(safe-area-inset-right,0px))] bottom-[calc(.75rem+env(safe-area-inset-bottom,0px))]" />
    {enlarged && (large ? <large.Enlarged src={src} {...enlarged} />
      : <div className="absolute inset-x-0 top-3 mx-auto w-fit max-w-full rounded-md border border-hair-strong bg-pop px-3 shadow-menu"><Awaited part={useEnlarged} /></div>)}</div>;
}

/** A file that the browser shows by itself. */
function Media({ opened, kind, url, name, picture, otherwise, enlarged }: { enlarged: Enlarged | null; otherwise: ReactNode; opened: Opened; kind: "image" | "video" | "audio" | "pdf"; url: string; name: string; picture: RefObject<HTMLImageElement | null> }) {
  const src = useAddress(url, opened), frame = useGuarded();
  return !src ? <Note>{src === null ? t.noFile.connection : t.opening}</Note>
    : kind === "image" ? <Shown src={src} read={opened} name={name} picture={picture} otherwise={otherwise} enlarged={enlarged} />
    : kind === "video" ? <video className="min-h-0 w-full flex-1" src={src} controls playsInline />
    : kind === "audio" ? <audio className="m-auto w-4/5" src={src} controls />
    : <iframe ref={frame} className="min-h-0 w-full flex-1 bg-[#fff]" src={src} title={name} />;
}

/** What puts the whole file at `path` on this device. */
function wholeOf(pc: string, pane: string, path: string): { act: () => void } | { href: string } {
  const href = urlOf(pc, pane, path, { download: "" });
  return download ? { act: () => void downloadTold(href) } : { href };
}

/** A file of the PC, or a folder, as `at` names it. `named`: as a text of the pane wrote it, who may have left out folders. */
export function FileBox({ pc, pane, at, named, ends }: BoxProps & { at: string; named?: string | undefined }) {
  const { path, line } = placed(at), key = editOf(pc, pane, path);
  /** Undefined until the device has told what it kept: nothing is written over that unseen. */
  const [edit, setEdit] = useState<Edit | null>(), [late, setLate] = useState(false), [reads, setReads] = useState(0), again = (): void => setReads(reads + 1);
  const [found, setOpened] = useOpened(pc, pane, path, reads, named), whole = wholeOf(pc.address, pane.id, path), picture = useRef<HTMLImageElement>(null), [isLarge, setLarge] = useState(false);
  // its head is drawn anew with what comes, and a press on it in that moment would be lost: that comes first
  const [pressed, press] = usePressed(), opened = pressed ? null : found;
  // what else its name may mean, but for a file that somebody has written over here
  const none = opened?.kind === "none" ? opened : null, among = none && edit === null ? none.files?.filter((one) => one !== wholePath(pane, path)) ?? [] : [];
  const meant = among.length === 1 ? among[0] : undefined, goOn = (to: string): void => ends.show(atFile(to, line), true);
  // once something was shown the box is that file's, and no other takes its place while it is away. Each time: one that lies under the list of a phone goes on once it is in sight
  useEffect(() => { if (meant !== undefined) goOn(meant); else if (named !== undefined && opened && !none) ends.show(atFile(at, null)); });
  // the same name was pressed again
  useEffect(() => { if (named !== undefined && none) setReads(reads + 1); }, [named]);
  // Safari closes a database under a page that slept: the file is there to read all the same
  useEffect(() => { void soon(kept<Edit>(key).catch(() => undefined).then((edit) => setEdit(edit ?? null)), STORE_MS, "store").then(() => setLate(true)); }, [key]);
  const write = useCallback((edit: Edit): void => { setEdit(edit); void keep(key, edit); }, [key]);
  /** Puts `edit` in the place of the kept one, or nothing, while that is still `text`: another box on this file may have kept its own since. */
  const settle = useCallback((text: string, edit?: Edit | null): void => { void keep(key, edit ?? undefined, (now) => (now as Edit | undefined)?.text === text); }, [key]);

  useEffect(() => { if (opened?.kind === "text" && edit !== undefined && madeNow.delete(key) && !edit && !opened.text) setEdit({ tag: opened.tag, text: "" }); }, [opened, edit, key]);
  // where nobody has typed yet, what is written there meanwhile is what stands there
  const last = useRef<Text | null>(null);
  useEffect(() => {
    if (opened?.kind !== "text") return;
    const before = last.current;
    last.current = opened;
    if (!before || before.tag === opened.tag || edit?.tag !== before.tag || edit.text !== before.text) return;
    // a key that is pressed just now comes first
    setEdit((now) => now === edit ? { tag: opened.tag, text: opened.text } : now);
    void keep(key, undefined, (now) => (now as Edit | undefined)?.text === edit.text && (now as Edit).tag === edit.tag);
  }, [opened]);

  const given = { pc, pane, path, ends, again };
  // a file that is gone, or is none that can be read here any more, takes nothing from whoever writes in it: behind that stands what was read last. Without it nobody knows how its lines end, and it is not saved
  if (edit && opened && opened.kind !== "text" && edit.text !== last.current?.text) return <Editor {...given} opened={last.current ?? { kind: "text", text: "", size: 0, tag: edit.tag, ends: "\n", editable: false }} gone={none?.why ?? "failed"} edit={edit} write={write} settle={settle} setEdit={setEdit} onSaved={setOpened} />;
  if (opened?.kind === "folder") return <FolderBox key={opened.folder.path} pc={pc} pane={pane} path={path} ends={ends} folder={opened.folder} takes={opened.takes} reads={reads} again={again} />;
  // until it is known whether somebody has written over it, it can be read alone
  if (opened?.kind === "text" && edit === undefined && late) return <TextFile {...given} opened={{ ...opened, editable: false }} line={line} onEdit={() => {}} />;
  if (opened?.kind === "text" && edit !== undefined) return edit ? <Editor {...given} opened={opened} edit={edit} write={write} settle={settle} setEdit={setEdit} onSaved={setOpened} /> : <TextFile {...given} opened={opened} line={line} onEdit={() => setEdit({ tag: opened.tag, text: opened.text })} />;
  const url = (more?: Record<string, string>): string => urlOf(pc.address, pane.id, path, more);
  const name = nameOf(path), Sign = path.endsWith("/") ? Folder : FileText, shown = opened && "tag" in opened && opened.kind !== "text" ? url({ v: opened.tag }) : null;
  const opening = !opened || opened.kind === "text" || meant !== undefined || (none?.files?.length && edit === undefined);
  const own = { id: ends.pictures?.id ?? 0, pane, path };
  const copy = (): void => { if (picture.current) void copyPictureTold(picture.current); };
  const fetched = "act" in whole ? <button type="button" {...use("file_download")} className="text-accent" onClick={whole.act}>{t.download}</button> : <a {...use("file_download")} className="text-accent" href={whole.href} download>{t.download}</a>;
  return <Frame icon={FileText} name={name} {...opened && opened.kind !== "none" && opened.kind !== "text" && { is: `file_${opened.kind}` as const }} {...about(pane, path, opened && "size" in opened ? opened.size : undefined)} {...ends} onPointerDown={opening ? press : undefined} tools={/* one that is pressed before the file is there would lack what the file has */ opening ? undefined : shown === null ? <BoxMenu more={ends.more} /> : <>{opened?.kind === "image" && COPIES && <button type="button" {...use("picture_copy")} className={TOOL} aria-label={more.copyPicture} title={more.copyPicture} onClick={copy}><Copy size={16} /></button>}{opened?.kind === "image" && <button type="button" {...use("picture_open")} className={TOOL} aria-label={t.viewLarger} title={t.viewLarger} aria-haspopup="dialog" onClick={() => setLarge(true)}><Maximize2 size={16} /></button>}<Tools ends={opened?.kind === "image" ? { ...ends, large: undefined } : ends} size={opened && "size" in opened ? opened.size : undefined} pane={pane} path={path} whole={whole} again={again} choices={opened?.kind === "other" && !inOwnWindow() ? [] : alone(pc, pane, path, null, shown)} /></>}>
    {opening ? <Note>{t.opening}</Note>
      : among.length > 0 ? <div className="min-h-0 flex-1 overflow-y-auto px-safe-2 py-3">
        <p className="px-2 pb-2 text-sm text-dim wrap-anywhere">{t.severalNamed(name, path.endsWith("/"))}</p>
        <ul>{among.map((one) => <li key={one}><button type="button" {...use("file_choose")} className={`${ROW} pl-2`} onClick={() => goOn(one)}><Sign size={16} className="flex-none text-dim" /><span className="min-w-0 wrap-anywhere">{shortOf(pane, one)}</span></button></li>)}</ul>
        {none?.more && <p className="px-2 pt-2 text-sm text-dim">{t.moreNamed}</p>}</div>
      : opened.kind === "none" ? <Note>
        <span role="alert">{t.noFile[opened.why as keyof typeof t.noFile] ?? t.noFile.failed}<span className="block pt-2 font-mono text-xs wrap-anywhere">{pane.folder ? wholePath(pane, path) : path}</span></span>
        <button type="button" {...use("trouble_again")} className="mt-2 min-h-11 px-3 font-medium text-accent" onClick={() => { setOpened(null); again(); }}>{t.tryAgain}</button></Note>
      : opened.kind === "other" ? <Note>{t.notShown}<br />{fetched}</Note>
      : opened.kind === "pdf" && !showsPdf() ? <Pages url={shown!} read={opened} name={name} otherwise={fetched} />
      : <Media opened={opened} kind={opened.kind} url={shown!} name={name} picture={picture} otherwise={fetched} enlarged={isLarge ? { pc, own, all: ends.pictures?.all ?? [own], close: (last) => { setLarge(false); if (last.id !== own.id) ends.pictures?.bring(last.id); } } : null} />}
  </Frame>;
}

/** A tab of its own for a file, at `url`; the app that somebody installed would open another window of it, and copies the address of its page in place of that, which is the same whichever way the PC is reached. */
const alone = (pc: BoxProps["pc"], pane: BoxProps["pane"], path: string, line: number | null, url: string | null): readonly Choice[] => {
  const own = `${HOME}${pc.address}/${atFile(wholePath(pane, path), line)}`;
  return !openAlone ? [] : inOwnWindow() ? [{ icon: Link, label: t.copyLink, uses: "file_copy_link", act: () => void copyTold(new URL(own, location.href).href, "link") }]
    : [{ icon: ExternalLink, label: t.openAlone, uses: "file_open_alone", act: () => { if (url === null) window.open(own, "_blank", "noopener"); else openAlone?.(url); } }];
};

interface Given extends BoxProps { path: string; again: () => void }

function Tools({ pane, path, whole, again, ends, size, choices }: Omit<Given, "pc"> & { size: number | undefined; whole: ReturnType<typeof wholeOf>; choices: readonly Choice[] }) {
  const { large, rail, more = [] } = ends, head = rail ? <>{size !== undefined && <span className="block text-strong">{sizeOf(size)}</span>}{wholePath(pane, path)}</> : path;
  return <More label={t.more} head={head} look={TOOL} trigger={<Ellipsis size={18} />} choices={[
    ...large ? [{ icon: Maximize2, label: t.large, uses: "file_large" as const, act: large }] : [], ...choices, { icon: Link, label: t.copyPath, uses: "file_copy_path", act: () => void copyTold(wholePath(pane, path), "path") }, { icon: RotateCw, label: t.reload, uses: "file_reload", act: again }, { icon: Download, label: t.download, uses: "file_download", ...whole }, ...more,
  ]} />;
}

/** A longer one is shown as it is written. A page is given whole by its PC up to this, also where one line of it, a picture for example, is too long to show. */
const MOST_READ = 300_000, MOST_PAGE = 8 * 1024 * 1024;
/** Room before a heading that stands below another one. */
const DEPTHS = [0, 1, 2, 3, 4, 5].map((depth) => () => <i aria-hidden className="flex-none" style={{ width: `${depth * .75}rem` }} />);
const useHtml = later(() => import("./html.tsx")), usePage = later(() => import("./page.tsx"));
function TextFile({ opened, line, onEdit, ...given }: Given & { opened: Text; line: number | null; onEdit: () => void }) {
  const { pc, pane, path, ends, again } = given, narrow = useNarrow(), whole = wholeOf(pc.address, pane.id, path);
  const isPage = /\.html?$/i.test(path) && (opened.of?.[1] ?? 0) <= MOST_PAGE, reads = isPage || (/\.(?:md|markdown)$/i.test(path) && opened.text.length < MOST_READ);
  const [read, setRead] = useState(reads && line === null), [wrap, setWrap] = useState(settings.wraps || narrow && /\.(?:md|markdown|txt|log)$/i.test(path));
  const tagged = read && !isPage && /<[a-z!]/i.test(opened.text), html = useHtml(tagged), failed = useHtml.useFailed(), page = usePage(read && isPage), [tries, setTries] = useState(0);
  // whoever asks for it once more after it was given up waits for it
  const [givenUp, setGivenUp] = useState(false), scroller = useRef<HTMLDivElement>(null);
  const tokens = useReading(read && !isPage ? opened.text : null, givenUp, () => { setGivenUp(true); setRead(false); }), headings = useMemo(() => tokens ? headingsOf(tokens) : [], [tokens]), isReady = !tagged || html !== null || failed, { drawing, goTo } = useParts(isReady ? tokens : null, scroller);
  // where there is room they stand beside it, until somebody puts them away
  const split = useRef<HTMLDivElement>(null), hasRoom = useRoom(split, 760, read && tokens !== null), [listed, setListed] = useState(true);
  // a link in it is from where the file stands
  const target = useSyncExternalStore(subscribeSettings, () => settings.webLinks);
  const from = useCallback((named: string, whole?: boolean): string | null => {
    if (whole) return linkToFile(pc, pane.id, inFolder(folderOf(path), named), ends.linkFor);
    if (target === "tab" && isLocalPage(named)) return sessionAt(named, pc.address);
    return addressOf(pc, pane.id, named, folderOf(path), ends.linkFor);
  }, [pc.address, pane.id, path, ends.linkFor, target]);
  const picture = useCallback((named: string): string | null => pictureOf(pc.address, pane.id, named, folderOf(path)), [pc.address, pane.id, path]);
  // also one that is too long to be read here has its page, and its raw file beside that
  const raw = urlOf(pc.address, pane.id, path, { v: opened.tag }), isDocument = /\.(?:md|markdown|html?)$/i.test(path);
  return <Frame icon={FileText} name={nameOf(path)} is={!read ? "file_text" : isPage ? "file_page" : "file_markdown"} {...about(pane, path, opened.size)} {...ends} tools={<>
    {reads && <Switch label={nameOf(path)}>{[true, false].map((as) => <button key={String(as)} type="button" {...use(as ? "file_read" : "file_source")} className={PART_OF_SWITCH} aria-pressed={read === as} onClick={() => setRead(as)}>{!as ? t.source : isPage ? t.page : t.reading}</button>)}</Switch>}
    {headings.length > 1 && hasRoom && <button type="button" {...use("file_contents")} className={`${TOOL} aria-expanded:text-accent`} aria-label={t.contents} title={t.contents} aria-expanded={listed} onClick={() => setListed(!listed)}><TableOfContents size={16} /></button>}
    {headings.length > 1 && !hasRoom && <More label={t.contents} trigger={<TableOfContents size={16} />} choices={headings.map(({ at, depth, text }) => ({ id: String(at), icon: DEPTHS[depth]!, label: text, uses: "file_contents" as const, act: () => goTo(at) }))} />}
    {opened.editable && <button type="button" {...use("file_edit")} className={TOOL} aria-label={t.edit} title={t.edit} onClick={onEdit}><Pencil size={16} /></button>}
    <Tools ends={ends} size={opened.size} pane={pane} path={path} whole={whole} again={() => { again(); setTries(tries + 1); }} choices={[...read ? [] : [{ id: "wraps", icon: WrapText, label: wrap ? t.noWrap : t.wrap, uses: "file_wrap" as const, act: () => setWrap(!wrap) }], ...opened.of ? [] : [{ icon: Copy, label: t.copyAll, uses: "file_copy_all" as const, act: () => void copyTold(opened.text, "text") }], ...alone(pc, pane, path, line, isDocument ? null : raw),
      ...isDocument && openAlone && !inOwnWindow() ? [{ icon: Code, label: t.openRaw, uses: "file_open_raw" as const, act: () => openAlone?.(raw) }] : []]} />
  </>}>
    {opened.of && !(read && isPage) && <p className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{t.onlyBeginning(...opened.of)}</p>}
    {givenUp && !read && <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{t.longToRead}</p>}
    {read && isPage ? page ? <page.Page key={`${pc.address} ${pane.id} ${path} ${tries}`} {...{ pc, pane, path }} text={opened.text} cut={!!opened.of} /> : <Awaited part={usePage} />
      : read && !tokens ? <Note>{t.opening}</Note>
      : read ? <div ref={split} className="flex min-h-0 flex-1"><div ref={scroller} className="min-w-0 flex-1 overflow-y-auto overscroll-contain"><article className="says of-file mx-auto max-w-184 px-safe-4 py-4"><BoxAddress.Provider value={from}><PictureAddress.Provider value={picture}><Html.Provider value={html?.withHtml ?? asWritten}>{isReady ? <Drawn {...drawing} /> : <Awaited part={useHtml} />}</Html.Provider></PictureAddress.Provider></BoxAddress.Provider></article></div>
        {headings.length > 1 && hasRoom && listed && <Contents headings={headings} scroller={scroller} drawn={drawing} goTo={goTo} />}</div>
      : <Source path={path} text={opened.text} wrap={wrap} line={line} part={!!opened.of} />}
  </Frame>;
}

/** `gone`: why the file is not there now. */
function Editor({ opened, gone, edit, write, settle, setEdit, onSaved, ...given }: Given & { opened: Text; gone?: string; edit: Edit; write: (edit: Edit) => void; settle: (text: string, edit?: Edit | null) => void; setEdit: (edit: Edit | null) => void; onSaved: (opened: Text) => void }) {
  const { pc, pane, path, ends, again } = given, narrow = useNarrow();
  const [state, setState] = useState<"saving" | { why: string } | null>(null), [theirs, setTheirs] = useState<Text | null>(null);
  const changed = edit.text !== opened.text, { editing } = ends;
  useEffect(() => { editing?.(true); return () => editing?.(false); }, [editing]);

  /** null once this box is closed, which stops no save. */
  const latest = useRef<Edit | null>(edit);
  useEffect(() => { latest.current = edit; return () => { latest.current = null; }; }, [edit]);
  const done = (text: string, tag: string, there?: Text): void => {
    if (!latest.current) return settle(text);
    const { text: now } = latest.current;
    // what was typed while this was on its way is an edit of its own
    const more = now === text ? null : { tag, text: now };
    setEdit(more);
    settle(now, more);
    setState(null);
    onSaved({ ...opened, text, tag, size: new TextEncoder().encode(text.replace(/\n/g, opened.ends)).length, ...there });
  };
  async function store(tag: string): Promise<void> {
    if (state === "saving") return;
    const { text } = edit;
    setState("saving");
    setTheirs(null);
    try {
      const result = await save(pc.address, pane.id, path, text.replace(/\n/g, opened.ends), tag);
      if ("tag" in result) return done(text, result.tag);
      const now = result.why === "changed" ? await read(pc.address, pane.id, path) : null;
      // the answer to a save before this one was lost: it is there
      if (now?.kind === "text" && now.text === text) return done(text, now.tag, now);
      if (now?.kind === "text") setTheirs(now);
      setState(now?.kind === "text" ? null : result);
    } catch (error) { setState({ why: lostBy(pc, error) === "connection" ? "connection" : "" }); }
  }
  // what stands there may have changed without a word since
  const drop = (): void => { setEdit(null); settle(edit.text); again(); };

  return <Frame icon={Pencil} name={nameOf(path)} {...about(pane, path, opened.size)} {...ends} tools={<>
    <button type="button" className="h-8.5 flex-none rounded-md px-3 text-sm text-dim hover:bg-hover touch:h-11" onClick={() => { if (!changed || confirm(t.dropEdit)) drop(); }}>{t.cancel}</button>
    <button type="button" className="h-8.5 flex-none rounded-md bg-primary px-3 text-sm font-semibold text-on-primary disabled:opacity-50 touch:h-9" disabled={state === "saving" || !changed || (gone !== undefined && !opened.editable)} onClick={() => void store(edit.tag)}>{state === "saving" ? t.saving : t.save}</button>
    <BoxMenu more={ends.more} />
  </>}>
    {state && state !== "saving" ? <p role="alert" className="flex-none border-b border-hair bg-blocked-soft px-4 py-2 text-sm">{t.notSaved} {t.noFile[lostNow(pc, state.why) as keyof typeof t.noFile] ?? ""}</p>
      : gone !== undefined && <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{t.noFile[gone as keyof typeof t.noFile] ?? t.noFile.failed}</p>}
    {theirs && <Both mine={edit.text} theirs={theirs.text} onMine={() => void store(theirs.tag)} onTheirs={() => { drop(); onSaved(theirs); }} onBack={() => setTheirs(null)} />}
    <Typed path={path} wrap={narrow} hidden={theirs !== null} aria-label={nameOf(path)} autoFocus={!narrow} value={edit.text} onChange={({ target }) => write({ tag: edit.tag, text: target.value })}
      onKeyDown={(event) => { if (event.key === "s" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (changed && (gone === undefined || opened.editable)) void store(edit.tag); } }} />
  </Frame>;
}

/** The lines that differ, with two before and after: what is alike at both ends is left out. */
function apart(one: string, other: string): { from: number; lines: string[] }[] {
  const texts = [one.split("\n"), other.split("\n")] as const, [a, b] = texts, most = Math.min(a.length, b.length);
  let head = 0, tail = 0;
  while (head < most && a[head] === b[head]) head++;
  while (tail < most - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const from = Math.max(0, head - 2);
  return texts.map((lines) => ({ from, lines: lines.slice(from, lines.length - Math.max(0, tail - 2)) }));
}

/** Somebody else wrote the file meanwhile: both are shown, and nothing is written before the person says which. */
function Both({ mine, theirs, onMine, onTheirs, onBack }: { mine: string; theirs: string; onMine: () => void; onTheirs: () => void; onBack: () => void }) {
  const [own, other] = apart(mine, theirs) as [ReturnType<typeof apart>[number], ReturnType<typeof apart>[number]];
  const button = "min-h-8.5 rounded-md border border-hair-strong px-3 text-sm hover:bg-hover touch:min-h-11";
  return <div role="alertdialog" aria-modal={false} aria-label={t.changedMeanwhile} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
    <p className="font-semibold text-strong">{t.changedMeanwhile}</p>
    {([[t.yours, own, "bg-done-soft"], [t.onThePc, other, "bg-blocked-soft"]] as const).map(([label, { from, lines }, tint]) => <figure key={label} className="flex-none overflow-hidden rounded-lg border border-hair-strong bg-code">
      <figcaption className="border-b border-hair px-3 py-1.5 text-xs text-dim">{label} · {t.fromLine(from + 1)}</figcaption>
      <pre className={`max-h-60 overflow-auto px-3 py-2 text-sm/5 ${tint}`}>{lines.join("\n") || " "}</pre>
    </figure>)}
    <div className="flex flex-wrap gap-2"><button type="button" {...use("file_conflict")} className={button} onClick={onMine}>{t.putMine}</button><button type="button" {...use("file_conflict")} className={button} onClick={onTheirs}>{t.takeTheirs}</button><button type="button" className={`${button} border-transparent text-dim`} onClick={onBack}>{t.goOnEditing}</button></div>
  </div>;
}
