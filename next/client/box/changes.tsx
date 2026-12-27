import { ChevronRight, ExternalLink, GitCompare, Square, SquareCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Hunk, hunksOf } from "../../protocol/patch.ts";
import type { Changes } from "../../protocol/v1.ts";
import type { Token } from "../chat/colours.ts";
import { Counts, TOOL } from "../parts.tsx";
import { t } from "./words.ts";
import { folderOf, linkToFile, lostBy, lostNow, nameOf, patchOf, SIGNS } from "./files.ts";
import { type BoxProps, Frame, Note, PART_OF_SWITCH, Switch } from "./frame.tsx";
import { LineNotes } from "./line-notes.tsx";
import { type Line, Lines, Parts } from "./lines.tsx";
import { changedIn } from "./marked.ts";
import { read } from "./read.ts";
import { Source, useColours } from "./source.tsx";
import { useChanges } from "./use-changes.ts";
import { useViewed } from "./viewed.ts";

type Changed = Changes["files"][number];
const why = (code: string): string => t.noFile[code as keyof typeof t.noFile] ?? t.noFile.failed;

/** What changed in the pane's repository, now or since the branch began: the files, and the lines of the one that is chosen. */
export function ChangesBox({ pc, pane, ends }: BoxProps) {
  const [branch, setBranch] = useState(false), [chosen, choose] = useState<string | null>(null);
  const changes = useChanges(pc, pane, branch), files = changes && "files" in changes ? changes.files : null;
  // the first one is open at once
  const file = files?.find(({ path }) => path === chosen) ?? files?.[0];
  const main = changes && "files" in changes ? changes.main : null, viewed = useViewed(`${pc.address}|${changes && "files" in changes ? changes.root : ""}|${main ?? ""}`), seen = files?.filter(viewed.is).length ?? 0;
  /** The next one that is not read yet is opened once this is. */
  const view = (one: Changed): void => {
    const on = !viewed.is(one), at = files!.indexOf(one);
    viewed.set(one, on, changes && "files" in changes && !changes.cut ? files : null);
    const next = [...files!.slice(at + 1), ...files!.slice(0, at)].find((other) => !viewed.is(other));
    if (on && one === file && next) choose(next.path);
  };
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" }); }, [file?.path]);
  const count = (which: "added" | "removed"): number => files?.reduce((sum, file) => sum + (file[which] ?? 0), 0) ?? 0;
  const all = !changes ? <Note>{t.opening}</Note> : !files || "why" in changes ? <Note>{why("why" in changes ? changes.why : "failed")}</Note> : !file ? <Note>{t.nothingChanged}</Note> : <>
      <ul ref={list} className="max-h-[38%] min-h-0 flex-initial scrolls border-b border-hair px-safe-2 pb-1.5" aria-label={t.changes}>{files.map((one) => {
        const [letter, tint] = SIGNS[one.what] ?? [], on = one === file, href = linkToFile(pc, pane.id, `${changes.root}/${one.path}`);
        return <li key={one.path} className={`flex items-center rounded-md ${on ? "bg-row" : "hover:bg-row-hover"}`}>
          <button type="button" className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-2 text-left text-sm touch:min-h-11" aria-current={on || undefined} onClick={() => choose(one.path)}>
            {/* a long path loses its start: the name says most */}
            <span className={`flex min-w-0 flex-1 ${viewed.is(one) ? "opacity-60" : ""}`} title={one.was ? `${one.was} → ${one.path}` : one.path}><span className="min-w-0 truncate text-dim">{folderOf(one.path)}</span><span className="max-w-full flex-none truncate font-medium text-strong">{folderOf(one.path) && <span className="font-normal text-dim">/</span>}{nameOf(one.path)}</span></span>
            {letter && <b className={`flex-none font-mono text-xs font-semibold ${tint}`} title={t.what[one.what]}>{letter}</b>}
            {one.added !== null && one.removed !== null && <Counts added={one.added} removed={one.removed} />}
          </button>
          {on && one.what !== "deleted" && <a className={`${TOOL} size-8 text-dim`} href={href} aria-label={t.openFile(nameOf(one.path))} title={t.openFile(nameOf(one.path))}><ExternalLink size={14} /></a>}
          {viewed.can(one) && <button type="button" role="checkbox" className={`${TOOL} size-8 ${viewed.is(one) ? "text-done" : "text-dim"}`} aria-checked={viewed.is(one)} aria-label={t.viewedFile(one.path)} title={t.viewed} onClick={() => view(one)}>{viewed.is(one) ? <SquareCheck size={15} /> : <Square size={15} />}</button>}
        </li>;
      })}{changes.cut && <li className="p-2 text-sm text-dim">{t.andMore}</li>}</ul>
      <Patch key={JSON.stringify([changes.from, file.was, file.path])} pc={pc} pane={pane} changes={changes} file={file} />
  </>;
  return <Frame icon={GitCompare} name={files?.length ? t.changedFiles(files.length) : t.changes} place={files?.length ? <Counts added={count("added")} removed={count("removed")} /> : undefined} {...ends}
    said={[main !== null && t.comparedWith(main), seen > 0 && t.seenOf(seen, files!.length)].filter(Boolean).join(" · ")}
    tools={<Switch label={t.changes}>{[false, true].map((of) => <button key={String(of)} type="button" className={PART_OF_SWITCH} aria-pressed={branch === of} onClick={() => setBranch(of)}>{of ? t.wholeBranch : t.notCommitted}</button>)}</Switch>}>
    {/* without an agent nobody would read a note */}
    {pane.agent && !pc.watch ? <LineNotes key={`${pc.address}|${pane.id}`} pc={pc} pane={pane} ends={ends} changes={changes && "files" in changes ? changes : null} path={file?.path} was={file?.was}>{all}</LineNotes> : all}
  </Frame>;
}

/** The lines of one file that came and went. A long one is folded: what is cut off at the right is lost to whoever reads. */
function Patch({ pc, pane, changes, file }: Pick<BoxProps, "pc" | "pane"> & { changes: Changes; file: Changed }) {
  const [found, setFound] = useState<{ patch: string } | { whole: string } | { why: string } | null>(null), path = `${changes.root}/${file.path}`;
  /** Git knows no lines of a file it was never told of: all of them are new. */
  const whole = useCallback(async (signal?: AbortSignal): Promise<string | null> => { const now = await read(pc.address, pane.id, path, signal && { signal }); return now.kind === "text" && !now.of ? now.text : null; }, [pc.address, pane.id, path]);
  useEffect(() => {
    const stop = new AbortController();
    const asked = file.what === "new" ? whole(stop.signal).then((text) => text === null ? { why: "" } : { whole: text }) : patchOf(pc.address, pane.id, changes.from, file, stop.signal).then((patch) => ({ patch }));
    asked.then(setFound, (error: Error) => { if (!stop.signal.aborted) setFound({ why: error.message in t.noFile ? error.message : lostBy(pc, error) }); });
    return () => stop.abort();
    // read anew with each list, as the number of its lines may be the same after another change
  }, [changes, whole]);
  if (!found) return <Note>{t.opening}</Note>;
  if ("why" in found) return <Note>{found.why ? why(lostNow(pc, found.why)) : t.notShown}</Note>;
  return "whole" in found ? <Source path={file.path} text={found.whole} wrap line={null} added /> : <Hunks path={file.path} patch={found.patch} whole={file.what === "deleted" ? null : whole} />;
}

function Hunks({ path, patch, whole }: { path: string; patch: string; whole: (() => Promise<string | null>) | null }) {
  const hunks = useMemo(() => hunksOf(patch), [patch]);
  const texts = useMemo(() => hunks.flatMap(({ lines }) => (["-", "+"] as const).map((but) => lines.filter(({ sign }) => sign !== but).map(({ text }) => text).join("\n"))), [hunks]);
  const colours = useColours(path, texts);
  if (hunks.length === 0) return <Note>{t.notShown}</Note>;
  return <Lines most={Math.max(...hunks.map(({ after }) => after))} wrap label={nameOf(path)}>
    {hunks.map((hunk, i) => <OneHunk key={`${hunks[i - 1]?.after} ${hunk.from}`} hunk={hunk} before={hunks[i - 1]?.after ?? 1} now={colours?.[2 * i]} old={colours?.[2 * i + 1]} whole={whole} />)}
  </Lines>;
}

/** What changed at one place, and above it what stands unchanged since the place before, once somebody wants to see that. */
function OneHunk({ hunk: { from, lines }, before, now, old, whole }: { hunk: Hunk; before: number; now: Token[][] | undefined; old: Token[][] | undefined; whole: (() => Promise<string | null>) | null }) {
  const [between, setBetween] = useState<readonly string[] | null>(null);
  const line = useMemo(() => {
    const marks = changedIn(lines);
    let isNow = 0, wasOld = 0;
    const all = lines.map(({ text, ...line }, i): Line => {
      const at = { now: isNow, old: wasOld };
      if (line.sign !== "-") isNow++;
      if (line.sign !== "+") wasOld++;
      return { ...line, text: (line.sign === "-" ? old?.[at.old] : now?.[at.now]) ?? text, mark: marks.get(i) };
    });
    return (at: number): Line => all[at]!;
  }, [lines, now, old]);
  const above = useCallback((at: number): Line => ({ n: before + at, text: between?.[at] ?? "" }), [between, before]);
  return <>
    {between ? <Parts count={between.length} line={above} /> : whole && from > before && <button type="button" className="my-1 flex h-7 w-full items-center gap-2 bg-chrome px-3 font-sans text-xs text-dim hover:text-text touch:h-11" onClick={() => { whole().then((text) => {
      const all = text?.split("\n"), now = lines.flatMap(({ sign, text }) => sign === "-" ? [] : [text]);
      // written again since: its lines stand elsewhere now, and the list is about to tell
      if (all && now.every((line, i) => all[from - 1 + i] === line)) setBetween(all.slice(before - 1, from - 1));
    }, () => {}); }}><ChevronRight size={13} />{t.unchanged(from - before)}</button>}
    <Parts count={lines.length} line={line} />
  </>;
}
