import { FileText, Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MOST_GIVEN } from "../../../../packages/wire/v1.ts";
import { composes } from "../keys.ts";
import type { Attached } from "../outbox.ts";
import { carry, fitting } from "../upload.ts";
import { use } from "../used.ts";
import { Asks, FIRST, PLAIN, type Takes } from "./browser-asks.tsx";
import type { Page } from "./browser-line.ts";
import { t } from "./browser-words.ts";
import { inFolder, nameOf, placeIn, WHOLE } from "./files.ts";
import type { BoxProps } from "./frame.tsx";
import { useNamed } from "./use-named.ts";

type Of = Pick<BoxProps, "pc" | "pane">;
interface Wanted extends Of {
  file: NonNullable<Page["file"]>;
  /** With the paths of what they chose, or none. */
  gives: (files: string[]) => void;
  /** The PC says that the page has none of the last ones. */
  failed: boolean;
  /** Its terminal is closed: nobody says then what lies in the folder of that. */
  isLeft: boolean;
  takes: Takes;
  /** The keyboard is the page's again. */
  back: () => void;
  lost: boolean;
  /** A dialog is open. What they have chosen goes on its way all the same. */
  hidden: boolean;
}

/**
 * A field of the page asks for a file. Its own browser would have one picked on the screen of its PC, where nobody may sit: so it is
 * picked here, among those of this device or of that PC.
 */
export function PageFile({ file: { from, takes: kinds, many, folder }, pc, pane, gives, failed, isLeft, takes, back, lost, hidden }: Wanted) {
  const [part, setPart] = useState<number | null>(null), [why, setWhy] = useState(""), picker = useRef<HTMLInputElement>(null), cancel = useRef<HTMLButtonElement>(null), /** The upload that somebody waits for. */ turn = useRef({});
  useEffect(() => () => { turn.current = {}; }, []);
  useEffect(() => { if (failed) setPart(null); }, [failed]);
  async function upload(files: readonly File[]): Promise<void> {
    if (files.length === 0) return;
    // all that they picked, or nothing: the page is not to have some of them only
    const { large } = fitting(files), no = large ? t.tooLarge(large) : files.length > MOST_GIVEN ? t.onlySoMany(MOST_GIVEN) : "";
    setWhy(no);
    if (no) return;
    const mine = turn.current = {}, wanted = (): boolean => turn.current === mine, all: Attached[] = files.map((file) => ({ name: file.name, file }));
    setPart(0);
    cancel.current!.focus({ preventScroll: true });
    const done = await carry(`${pc.address}/v1/panes/${encodeURIComponent(pane.id)}/browser`, all, wanted, setPart, (file) => file).catch(() => false);
    if (!wanted()) return;
    if (done) return gives(all.map(({ path }) => path!));
    setPart(null);
    setWhy(t.notUploaded);
  }
  const none = (): void => { turn.current = {}; setPart(null); gives([]); };
  return <Asks role="dialog" site={from || t.thisPage} no={none} takes={takes} back={back} hidden={hidden}>
    <p className="font-semibold text-strong">{folder ? t.chooseFolder : many ? t.chooseFiles : t.chooseFile}</p>
    {folder ? <p>{t.noFolder}</p> : part !== null ? <p role="status">{t.uploading} {Math.floor(part * 100)} %</p> : <>
      <button data-first type="button" {...use("browser_file_from_device")} disabled={lost} className={FIRST} onClick={() => picker.current!.click()}>{t.fromDevice}</button>
      <input ref={picker} type="file" hidden accept={kinds} multiple={many} onChange={({ target }) => { void upload([...target.files ?? []]); target.value = ""; }} />
      {!isLeft && <OfPc pc={pc} pane={pane} gives={(path) => { if (lost) return; setWhy(""); gives([path]); }} />}
    </>}
    {(why || failed && part === null) && <p role="alert" className="text-blocked">{why || t.failed.file}</p>}
    <button ref={cancel} data-first={folder || part !== null ? "" : undefined} type="button" disabled={lost} className={`${PLAIN} self-end`} onClick={none}>{t.cancel}</button>
  </Asks>;
}

/** The files of the PC that the page is on, by their name, or by a path from anywhere on it. */
function OfPc({ pc, pane, gives }: Of & { gives: (path: string) => void }) {
  const id = useId(), list = useRef<HTMLUListElement>(null), [typed, setTyped] = useState(""), [at, setAt] = useState(0), words = typed.trim(), cut = Math.max(words.lastIndexOf("/"), words.lastIndexOf("\\")) + 1;
  const [folder, name] = cut > 0 && WHOLE.test(words) ? [words.slice(0, cut), words.slice(cut)] : [pane.folder, words], found = useNamed(pc, pane.id, folder, name, true);
  const isKnown = found?.of === name && found.folder === folder, files = name && found && typeof found.files !== "string" ? found.files.map((path) => inFolder(found.folder, path)) : [];
  // one whose name nobody is told, as Git passes over it, has a path all the same
  const written = inFolder(pane.folder, words), all = cut > 0 && cut < words.length && !files.includes(written) ? [...files, written] : files;
  useLayoutEffect(() => { list.current?.querySelector("[data-at]")?.scrollIntoView({ block: "nearest" }); }, [at]);
  function onKeyDown(event: KeyboardEvent): void {
    if (composes(event.nativeEvent)) return;
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (by === 0 && event.key !== "Enter") return;
    event.preventDefault();
    if (by !== 0) setAt(Math.max(0, Math.min(all.length - 1, at + by)));
    // what goes to a page is what somebody has written or read here, and nothing found for the words of before
    else if (all[at] !== undefined && (isKnown || all[at] === written)) gives(all[at]);
  }
  return <>
    <label className="flex h-8 flex-none items-center gap-2 rounded-md border border-hair-strong bg-input px-2 text-dim focus-within:border-accent"><Search size={14} className="flex-none" />
      <input type="search" value={typed} aria-label={t.onPc(pc.name)} placeholder={t.onPc(pc.name)} role="combobox" aria-expanded={all.length > 0} aria-controls={id} aria-activedescendant={all.length > 0 ? `${id}${at}` : undefined} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} className="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-faint"
        onChange={({ target }) => { setTyped(target.value); setAt(0); }} onKeyDown={onKeyDown} />
    </label>
    {name && isKnown && all.length === 0 && <p className="text-dim">{typeof found.files === "string" ? t.noFile[found.files as keyof typeof t.noFile] ?? t.noFile.failed : t.noneNamed}</p>}
    <ul ref={list} id={id} role="listbox" aria-label={t.onPc(pc.name)} className="-mx-2 min-h-0 overflow-y-auto overscroll-contain empty:hidden">{all.map((path, i) => <li key={path} {...use("browser_file_from_pc")} id={`${id}${i}`} role="option" aria-selected={i === at} data-at={i === at ? "" : undefined} title={path} className="flex min-h-7.5 cursor-default items-center gap-2 rounded-md px-2 data-at:bg-hover" onPointerMove={() => { if (i !== at) setAt(i); }} onClick={() => gives(path)}>
      <FileText size={15} className="flex-none text-dim" /><span className="max-w-full flex-none truncate">{nameOf(path)}</span><small className="min-w-0 truncate text-xs text-dim">{placeIn(pane, path)}</small></li>)}</ul>
  </>;
}
