import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Columns2, Copy, ExternalLink, FlaskConical, FlaskConicalOff, Folder, FolderOpen, FoldVertical, GitBranch, GitCompare, Link, RefreshCw, Rows2, Search, Square, SquareCheck } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Hunk, hunksOf } from "../../../../packages/wire/patch.ts";
import type { Changes } from "../../../../packages/wire/v1.ts";
import type { Token } from "../chat/colours.ts";
import { copyTold } from "../copy.ts";
import { Counts } from "../line-counts.tsx";
import { TOOL, useNarrow } from "../parts.tsx";
import { change, settings } from "../settings.ts";
import { use } from "../used.ts";
import { t } from "./words.ts";
import { besides, type Find, findsOf, folded, patchOfNew } from "./diff.ts";
import { Faces } from "./faces.tsx";
import { branchesOf, linkToFile, lostBy, lostNow, nameOf, patchOf, SIGNS } from "./files.ts";
import { FindBar } from "./find-bar.tsx";
import { BoxMenu, type BoxProps, Frame, Note, PART_OF_SWITCH, Switch } from "./frame.tsx";
import { keptRun, runOf } from "../run.ts";
import { LineNotes } from "./line-notes.tsx";
import { type Line, Lines, Parts } from "./lines.tsx";
import { changedIn } from "./marked.ts";
import { read } from "./read.ts";
import { TooLong, useColours, useTooLong } from "./source.tsx";
import { foldersOf, isTest, treeOf, type Twig } from "./tree.ts";
import { useChanges } from "./use-changes.ts";
import { useRoom } from "./use-room.ts";
import { useViewed } from "./viewed.ts";

type Changed = Changes["files"][number];
const why = (code: string): string => t.noFile[code as keyof typeof t.noFile] ?? t.noFile.failed;
const SCOPES = [["files", t.notCommitted], ["staged", t.staged], ["commits", t.commits], ["branch", t.branch]] as const;
/** Somebody wants to see no tests, until the page is closed. */
let withoutTests = false;
/** How somebody left the changes of a folder: they looked at a file of it or at another workspace, and come back. */
interface View { scope: (typeof SCOPES)[number][0]; commits: { base: string; head: string } | null; /** The branch it is compared with. */ base: string; /** The file whose lines are shown. */ chosen: string | null; folded: ReadonlySet<string> }
const views = new Map<string, View>();

/** What changed in the pane's repository: in its files, of that what is staged, between two commits or since the branch began. The files under their folders, and the lines of the one that is chosen. */
export function ChangesBox({ pc, pane, ends }: BoxProps) {
  const key = `${pc.address}|${pane.folder}`, [left, setLeft] = useState<View>(() => views.get(key) ?? { scope: "files", commits: null, base: "", chosen: null, folded: new Set() }), { scope, commits, base, chosen, folded } = left;
  const choose = (how: Partial<View>): void => { const now = { ...left, ...how }; views.set(key, now); setLeft(now); };
  const [reads, setReads] = useState(0), [hides, setHides] = useState(withoutTests);
  const waits = scope === "commits" && !commits, how = scope === "files" ? "" : String(new URLSearchParams({ of: scope, ...scope === "commits" && commits, ...scope === "branch" && base && { base } }));
  const answer = useChanges(pc, waits ? undefined : pane, how, reads), changes = answer && "files" in answer ? answer : null, all = changes?.files ?? null;
  const files = useMemo(() => all && hides ? all.filter(({ path }) => !isTest(path)) : all, [all, hides]), hidden = (all?.length ?? 0) - (files?.length ?? 0);
  const tree = useMemo(() => treeOf(files?.map(({ path }) => path) ?? []), [files]), folders = useMemo(() => foldersOf(tree), [tree]), open = !folders.some((path) => folded.has(path));
  // the first one is open at once
  const file = files?.find(({ path }) => path === chosen) ?? files?.[0];
  const main = changes?.main ?? null, viewed = useViewed([pc.address, changes?.root ?? "", main ?? "", ...changes?.to === undefined ? [] : [`${changes.from}..${changes.to}`]].join("|")), seen = files?.filter(viewed.is).length ?? 0;
  /** The next one that is not read yet is opened once this is. */
  const view = (one: Changed): void => {
    const on = !viewed.is(one), at = files!.indexOf(one);
    viewed.set(one, on, changes && !changes.cut ? all : null);
    const next = [...files!.slice(at + 1), ...files!.slice(0, at)].find((other) => !viewed.is(other));
    if (on && one === file && next) choose({ chosen: next.path });
  };
  const hide = (on: boolean): void => { withoutTests = on; setHides(on); };
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [file?.path]);
  const count = (which: "added" | "removed"): number => files?.reduce((sum, file) => sum + (file[which] ?? 0), 0) ?? 0;

  const row = (one: Changed, depth: number): ReactNode => {
    const [letter, tint] = SIGNS[one.what] ?? ["M", "text-accent"], on = one === file;
    return <li key={one.path} className={`flex items-center rounded-md ${on ? "bg-row" : "hover:bg-row-hover"}`}>
      <button type="button" {...use("changes_file")} className="flex min-h-8 min-w-0 flex-1 items-center gap-2 pr-2 text-left text-sm touch:min-h-11" style={{ paddingLeft: `${.5 + depth}rem` }} aria-label={one.path} aria-current={on || undefined} title={one.was ? `${one.was} → ${one.path}` : one.path} onClick={() => choose({ chosen: one.path })}>
        <b className={`w-3.5 flex-none text-center font-mono text-xs font-semibold ${tint}`} title={t.what[one.what as keyof typeof t.what]}>{letter}</b>
        <span className={`min-w-0 flex-1 truncate font-medium text-strong ${viewed.is(one) ? "opacity-60" : ""}`}>{one.was && <span className="font-normal text-dim">{nameOf(one.was)} → </span>}{nameOf(one.path)}</span>
        {one.added !== null && one.removed !== null && <Counts added={one.added} removed={one.removed} />}
      </button>
      {on && one.what !== "deleted" && <a {...use("changes_open_file")} className={`${TOOL} size-8 text-dim`} href={linkToFile(pc, pane.id, `${changes!.root}/${one.path}`)} aria-label={t.openFile(nameOf(one.path))} title={t.openFile(nameOf(one.path))}><ExternalLink size={14} /></a>}
      {viewed.can(one) && <button type="button" {...use("changes_viewed")} role="checkbox" className={`${TOOL} size-8 ${viewed.is(one) ? "text-done" : "text-dim"}`} aria-checked={viewed.is(one)} aria-label={t.viewedFile(one.path)} title={t.viewed} onClick={() => view(one)}>{viewed.is(one) ? <SquareCheck size={15} /> : <Square size={15} />}</button>}
    </li>;
  };
  const rows = (twigs: readonly Twig[], depth = 0): ReactNode => twigs.map((twig) => {
    if (typeof twig === "number") return row(files![twig]!, depth);
    const on = !folded.has(twig.path), Turn = on ? ChevronDown : ChevronRight, Icon = on ? FolderOpen : Folder;
    return <li key={`${twig.path}/`}>
      <button type="button" {...use("changes_fold")} className="flex min-h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-sm hover:bg-row-hover touch:min-h-11" style={{ paddingLeft: `${.5 + depth}rem` }} aria-expanded={on} onClick={() => choose({ folded: new Set(on ? [...folded, twig.path] : [...folded].filter((path) => path !== twig.path)) })}>
        <Turn size={14} className="flex-none text-dim" /><Icon size={16} className="flex-none text-dim" /><span className="min-w-0 flex-1 truncate">{twig.name}</span><small className="flex-none text-xs text-dim">{twig.files}</small></button>
      {on && <ul>{rows(twig.entries, depth + 1)}</ul>}
    </li>;
  });

  const shown = waits ? <Note>{t.nameCommit}</Note> : !answer ? <Note>{t.opening}</Note> : !changes || !files ? <Note>{why("why" in answer ? answer.why : "failed")}</Note>
    : !file ? <Note>{hidden > 0 ? t.onlyTests : t.nothingChanged}</Note> : <>
      {/* beside a phone's keyboard the search leaves room for it or for what is found */}
      <ul ref={list} className="max-h-[38%] min-h-0 flex-initial scrolls border-b border-hair px-safe-2 pb-1.5 sheet:[&:has(+div_input[type=search])]:hidden" aria-label={t.changes}>{rows(tree)}{changes.cut && <li className="p-2 text-sm text-dim">{t.andMore}</li>}</ul>
      <Patch key={JSON.stringify([changes.from, changes.to, file.was, file.path])} pc={pc} pane={pane} changes={changes} file={file} />
  </>;
  const tests = hides ? t.showTests : t.hideTests, folds = open ? t.foldAll : t.unfoldAll;
  return <Frame icon={GitCompare} is="changes" name={files?.length ? t.changedFiles(files.length) : t.changes} place={files?.length ? <Counts added={count("added")} removed={count("removed")} /> : undefined} {...ends} tools={<BoxMenu more={ends.more} />}
    said={[main !== null && t.comparedWith(main), seen > 0 && t.seenOf(seen, files!.length), hidden > 0 && t.testsHidden(hidden)].filter(Boolean).join(" · ")}>
    <div className="flex flex-none flex-wrap items-center gap-x-1 gap-y-1.5 px-safe-2 py-2">
      <Faces pc={pc} pane={pane} on="changes" />
      {/* they stay together where they go to a line of their own */}
      <span className="ml-auto flex items-center gap-x-1">
        <button type="button" {...use("changes_tests")} className={`${TOOL} text-dim aria-pressed:text-accent`} aria-pressed={hides} aria-label={tests} title={!hides && !all?.some(({ path }) => isTest(path)) ? t.noTests : tests} disabled={!hides && !all?.some(({ path }) => isTest(path))} onClick={() => hide(!hides)}>{hides ? <FlaskConicalOff size={16} /> : <FlaskConical size={16} />}</button>
        <button type="button" {...use("changes_fold")} className={`${TOOL} text-dim`} aria-label={folds} title={folds} disabled={folders.length === 0} onClick={() => choose({ folded: new Set(open ? folders : []) })}>{open ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}</button>
        <button type="button" {...use("changes_reload")} className={`${TOOL} text-dim`} aria-label={t.readAgain} title={t.readAgain} disabled={waits} onClick={() => setReads(reads + 1)}><RefreshCw size={16} /></button>
      </span>
      <Switch label={t.compare}>{SCOPES.map(([of, label]) => <button key={of} type="button" {...use("changes_scope")} className={PART_OF_SWITCH} aria-pressed={scope === of} onClick={() => choose({ scope: of })}>{label}</button>)}</Switch>
    </div>
    {scope === "commits" && <Commits asked={commits} onAsk={(commits) => choose({ commits })} />}
    {scope === "branch" && <Base pc={pc} pane={pane} asked={base} onAsk={(base) => choose({ base })} />}
    {changes && <p className="flex flex-none items-center gap-2 border-y border-hair bg-chrome px-safe-3 py-1.5 font-mono text-xs text-dim"><span className="flex max-w-1/2 flex-none items-center gap-1 rounded-full border border-hair-strong px-2 py-0.5 text-strong"><GitBranch size={12} className="flex-none" /><span className="truncate">{changes.branch ?? t.noBranch}</span></span><span className="truncate" title={changes.root}>{changes.root}</span></p>}
    {/* without an agent nobody would read a note */}
    {pane.agent && !pc.watch ? <LineNotes key={`${pc.address}|${pane.id}|${runOf(pc) ?? keptRun(pc.address)}`} pc={pc} pane={pane} ends={ends} changes={changes} path={file?.path} was={file?.was}>{shown}</LineNotes> : shown}
  </Frame>;
}

const FIELD = "mt-1 block h-8 w-full rounded-md border border-hair-strong bg-input px-2 font-mono text-sm text-text outline-none focus:border-accent touch:h-11 touch:text-field", ASK = "h-8 flex-none rounded-md bg-primary px-3 text-sm font-semibold text-on-primary disabled:opacity-50 touch:h-11";
/** Which two commits are compared, by any name Git has for them. */
function Commits({ asked, onAsk }: { asked: { base: string; head: string } | null; onAsk: (commits: { base: string; head: string }) => void }) {
  const [base, setBase] = useState(asked?.base ?? ""), [head, setHead] = useState(asked?.head ?? "");
  const ask = (event: FormEvent): void => { event.preventDefault(); if (base.trim()) onAsk({ base: base.trim(), head: head.trim() }); };
  return <form className="flex flex-none items-end gap-2 px-safe-2 pb-2" onSubmit={ask}>
    {([[t.fromCommit, base, setBase, "HEAD~1"], [t.toCommit, head, setHead, "HEAD"]] as const).map(([label, value, set, usual]) => <label key={label} className="min-w-0 flex-1 text-xs text-dim">{label}
      <input value={value} placeholder={usual} maxLength={200} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} className={FIELD} onChange={({ target }) => set(target.value)} /></label>)}
    <button type="submit" {...use("commit_compare")} className={ASK} disabled={!base.trim()}>{t.compare}</button>
  </form>;
}

/** Which branch this one is compared with, picked or typed; without a name the one it goes into, or the main one. An older PC knows only that, and is not asked for another. */
function Base({ pc, pane, asked, onAsk }: Pick<BoxProps, "pc" | "pane"> & { asked: string; onAsk: (base: string) => void }) {
  const [branches, setBranches] = useState<readonly string[] | null>(null), [base, setBase] = useState(asked), list = useId();
  useEffect(() => {
    const over = new AbortController();
    branchesOf(pc.address, pane.id, over.signal).then(setBranches, () => {});
    return () => over.abort();
  }, [pc.address, pane.id, pane.folder]);
  if (!branches) return null;
  return <form className="flex flex-none items-end gap-2 px-safe-2 pb-2" onSubmit={(event) => { event.preventDefault(); onAsk(base.trim()); }}>
    <label className="min-w-0 flex-1 text-xs text-dim">{t.baseBranch}
      <input {...use("changes_base")} value={base} list={list} placeholder={t.mainBranch} maxLength={200} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} className={FIELD} onChange={({ target }) => { setBase(target.value); if (branches.includes(target.value) || !target.value) onAsk(target.value); }} /></label>
    <datalist id={list}>{branches.map((name) => <option key={name} value={name} />)}</datalist>
    <button type="submit" {...use("changes_base")} className={ASK}>{t.compare}</button>
  </form>;
}

/** The lines of one file that came and went. A long one is folded: what is cut off at the right is lost to whoever reads. */
function Patch({ pc, pane, changes, file }: Pick<BoxProps, "pc" | "pane"> & { changes: Changes; file: Changed }) {
  const [found, setFound] = useState<{ patch: string } | { why: string } | null>(null), [again, setAgain] = useState(0), path = `${changes.root}/${file.path}`;
  const whole = useCallback(async (signal?: AbortSignal, raw = false): Promise<string | null> => { const now = await read(pc.address, pane.id, path, { raw, ...signal && { signal } }); return now.kind === "text" && !now.of ? now.text : null; }, [pc.address, pane.id, path]);
  useEffect(() => {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Git knows no lines of a file it was never told of: all of them are new, and end in a copied patch as they do in the file
    const asked = file.what === "new" ? whole(stop.signal, true).then((text) => text === null ? { why: "" } : { patch: patchOfNew(file.path, text) }) : patchOf(pc.address, pane.id, changes, file, stop.signal).then((patch) => ({ patch }));
    asked.then((now) => { if (!stop.signal.aborted) setFound(now); }, (error: Error) => {
      if (stop.signal.aborted) return;
      if (error.message !== "connection" && error.message in t.noFile) return setFound({ why: error.message });
      // it was lost on its way: as with the list, what was read stands, and is asked for again
      setFound((before) => before && "patch" in before ? before : { why: lostBy(pc, error) });
      if (pc.connection === "live") timer = setTimeout(() => setAgain((n) => n + 1), 15_000);
    });
    return () => { stop.abort(); clearTimeout(timer); };
    // read anew with each list, as the number of its lines may be the same after another change
  }, [changes, whole, again]);
  if (!found) return <Note>{t.opening}</Note>;
  if ("why" in found) return <Note>{found.why ? why(lostNow(pc, found.why)) : t.notShown}</Note>;
  // what is staged or lies between two commits is not the file as it stands there now
  return <Hunks path={file.path} patch={found.patch} whole={file.what === "deleted" || changes.to !== undefined ? null : whole} />;
}

function Hunks({ path, patch, whole }: { path: string; patch: string; whole: (() => Promise<string | null>) | null }) {
  const [words, setWords] = useState<string | null>(null), [folds, setFolds] = useState(false), box = useRef<HTMLDivElement>(null), room = useRoom(box, 640), narrow = useNarrow();
  // whoever looks for words finds them in all that is here
  const all = useMemo(() => hunksOf(patch), [patch]), isFolded = folds && !words, hunks = useMemo(() => isFolded ? folded(all) : all, [all, isFolded]);
  const texts = useMemo(() => hunks.flatMap(({ lines }) => (["-", "+"] as const).map((but) => lines.filter(({ sign }) => sign !== but).map(({ text }) => text).join("\n"))), [hunks]);
  const own = useRef<HTMLPreElement>(null), colours = useColours(path, texts, own), isLong = useTooLong(path, texts), [two, setTwo] = useState(settings.besides), beside = two && room && !narrow;
  const [nth, setNth] = useState(0), finds = useMemo(() => findsOf(hunks, words ?? ""), [hunks, words]), found = finds[Math.min(nth, finds.length - 1)];
  const ends = (): void => { setWords(null); box.current?.querySelector<HTMLElement>(".lines")?.focus({ preventScroll: true }); };
  const layout = beside ? t.oneColumn : t.twoColumns;
  return <div ref={box} className="flex min-h-0 flex-1 flex-col" onKeyDown={(event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") { event.preventDefault(); setWords(words ?? ""); box.current?.querySelector<HTMLInputElement>("input[type=search]")?.select(); }
  }}>
    {/* on a phone a name that has no room beside the signs stands above them */}
    <div className={`flex flex-none items-center border-b border-hair bg-chrome px-safe-3 text-dim ${narrow ? "flex-wrap" : ""}`}><span className={`min-w-0 truncate font-mono text-xs ${narrow ? "flex-auto pt-1" : "flex-1"}`} title={path}>{path}</span><div className="ml-auto flex flex-none items-center gap-0.5">
      {!narrow && <button type="button" {...use("changes_layout")} className={TOOL} aria-label={layout} title={room ? layout : t.noRoom} disabled={!room} onClick={() => { setTwo(!beside); change({ diffStyle: beside ? "unified" : "split" }); }}>{beside ? <Rows2 size={15} /> : <Columns2 size={15} />}</button>}
      <button type="button" {...use("changes_fold_around")} className={`${TOOL} aria-pressed:text-accent`} aria-label={t.foldAround} title={t.foldAround} aria-pressed={folds} disabled={all.length === 0} onClick={() => setFolds(!folds)}><FoldVertical size={15} /></button>
      <button type="button" {...use("changes_find")} className={`${TOOL} aria-pressed:text-accent`} aria-label={t.findInLines} title={t.findInLines} aria-pressed={words !== null} disabled={hunks.length === 0} onClick={() => { if (words === null) setWords(""); else ends(); }}><Search size={15} /></button>
      <button type="button" {...use("changes_copy_path")} className={TOOL} aria-label={t.copyPath} title={t.copyPath} onClick={() => void copyTold(path, "path")}><Link size={15} /></button>
      <button type="button" {...use("changes_copy_patch")} className={TOOL} aria-label={t.copyPatch} title={t.copyPatch} onClick={() => void copyTold(patch, "text")}><Copy size={15} /></button>
    </div></div>
    {isLong && <TooLong />}
    {words !== null && <FindBar words={words} at={found ? finds.indexOf(found) : -1} all={finds.length} onWords={(words) => { setWords(words); setNth(0); }} onStep={(by) => { if (found) setNth((finds.indexOf(found) + by + finds.length) % finds.length); }} onEnd={ends} />}
    {hunks.length === 0 ? <Note>{/^new file mode/m.test(patch) && !patch.includes("Binary files") ? t.emptyFile : t.notShown}</Note> : <Lines own={own} most={Math.max(...hunks.map(({ after }) => after))} go={found ? `${found.hunk} ${found.line} ${found.from} ${beside}` : null} wrap label={nameOf(path)}>
      {hunks.map((hunk, i) => <OneHunk key={`${hunks[i - 1]?.after} ${hunk.from}`} hunk={hunk} before={hunks[i - 1]?.after ?? 1} now={colours?.[2 * i]} old={colours?.[2 * i + 1]} whole={whole} beside={beside} found={found?.hunk === i ? found : undefined} />)}
    </Lines>}
  </div>;
}

/** What changed at one place, and above it what stands unchanged since the place before, once somebody wants to see that. */
function OneHunk({ hunk: { from, was, lines }, before, now, old, whole, beside, found }: { beside: boolean; /** The words somebody looks for, in one of its lines. */ found: Find | undefined; hunk: Hunk; before: number; now: Token[][] | undefined; old: Token[][] | undefined; whole: (() => Promise<string | null>) | null }) {
  const [between, setBetween] = useState<readonly string[] | null>(null);
  const pairs = useMemo(() => beside ? besides(lines) : null, [beside, lines]);
  const line = useMemo(() => {
    const marks = changedIn(lines);
    let isNow = 0, wasOld = 0;
    const all = lines.map(({ text, ...line }, i): Line => {
      const at = { now: isNow, old: wasOld };
      if (line.sign !== "-") isNow++;
      if (line.sign !== "+") wasOld++;
      return { ...line, text: (line.sign === "-" ? old?.[at.old] : now?.[at.now]) ?? text, mark: found?.line === i ? [found.from, found.to] : marks.get(i), sought: found?.line === i };
    });
    if (!pairs) return (at: number) => all[at]!;
    // what did not change has another number at the left, by how many lines came and went before it
    let gone = was;
    const left = pairs.map(([at]) => at === null ? null : { ...all[at]!, n: gone++, old: true });
    return (at: number) => [left[at]!, pairs[at]![1] === null ? null : all[pairs[at]![1]!]!] as const;
  }, [lines, now, old, pairs, found, was]);
  const mark = !found ? null : pairs ? pairs.findIndex((pair) => pair.includes(found.line)) + 1 : found.line + 1;
  const above = useCallback((at: number) => { const line: Line = { n: before + at, text: between?.[at] ?? "" }; return beside ? [{ ...line, n: line.n - from + was, old: true }, line] as const : line; }, [between, before, beside, from, was]);
  return <>
    {between ? <Parts count={between.length} line={above} /> : whole && from > before && <button type="button" {...use("changes_between")} className="my-1 flex h-7 w-full items-center gap-2 bg-chrome px-3 font-sans text-xs text-dim hover:text-text touch:h-11" onClick={() => { whole().then((text) => {
      const all = text?.split("\n"), now = lines.flatMap(({ sign, text }) => sign === "-" ? [] : [text]);
      // written again since: its lines stand elsewhere now, and the list is about to tell
      if (all && now.every((line, i) => all[from - 1 + i] === line)) setBetween(all.slice(before - 1, from - 1));
    }, () => {}); }}><ChevronRight size={13} />{t.unchanged(from - before)}</button>}
    <Parts count={pairs?.length ?? lines.length} line={line} mark={mark} />
  </>;
}
