import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Find } from "../../../../packages/wire/old-lines.ts";
import { useBack } from "../back.ts";
import { composes } from "../keys.ts";
import { onceWhole } from "../once-whole.ts";
import { TOOL } from "../parts.tsx";
import { touch } from "../settings.ts";
import { use, usedIn } from "../used.ts";
import { t } from "./words.ts";
import type { TerminalBox } from "./box.ts";

/** The line one types in what to find. `over`: it lies over the keys, and so over no line of the terminal. `asked`: how often it was asked for, each of which leads into it. */
export function FindBar({ box, over, asked, close }: { box: TerminalBox; over: boolean; asked: number; close: () => void }) {
  const [text, setText] = useState(""), { found } = useSyncExternalStore(box.subscribe, box.shown);
  // on a PC it goes to the other end of what it lies over, where the terminal has no more lines to move the place away by
  const bar = useRef<HTMLFormElement>(null), [low, setLow] = useState(false);
  useEffect(() => {
    const own = bar.current!.getBoundingClientRect(), marks = [...bar.current!.parentElement!.querySelectorAll("[data-strong]")].map((mark) => mark.getBoundingClientRect());
    if (marks.some(({ left, right, top, bottom }) => left < own.right && right > own.left && top < own.bottom && bottom > own.top)) setLow((was) => !was);
  }, [found]);
  useBack(close, touch);
  useEffect(() => () => box.unfind(), [box]);
  useEffect(() => { bar.current!.querySelector("input")!.select(); }, [asked]);
  const go = (to: Find["to"]): void => { if (text && found !== "looking") box.find(text, to); };
  const said = found === null ? "" : found === "looking" ? "…" : found === "failed" ? t.notFoundNow : found.total === 0 ? t.nothingFound : `${found.number || "–"}/${found.total}`;
  const change = (text: string): void => { setText(text); box.unfind(); };
  const button = (label: string, Icon: typeof X, act: () => void, off = false) =>
    <button type="button" {...use("find_step")} disabled={off} className={`${TOOL} disabled:pointer-events-none disabled:opacity-40`} aria-label={label} title={label} onMouseDown={(event) => event.preventDefault()} onClick={act}><Icon size={16} /></button>;
  return (
    <form ref={bar} role="search" aria-label={t.findInTerminal} className={`absolute z-10 flex items-center gap-0.5 border-hair-strong bg-raised p-1 pl-3 ${over ? "inset-x-0 bottom-0 min-h-full border-t" : `${low ? "bottom-12" : "top-2"} right-2 w-100 max-w-[calc(100%-1rem)] rounded-lg border shadow-card`}`}
      // the newest first, and then older ones. A phone's keyboard may send the form and name no key
      onSubmit={(event) => { event.preventDefault(); usedIn(event.currentTarget, "find_step"); go("up"); }} onKeyDown={(event) => { if (event.key === "Escape" && !composes(event.nativeEvent)) close(); }}>
      <Search size={14} className="flex-none text-dim" />
      <span className="mx-1 flex min-w-0 flex-1 items-center rounded-md outline-accent focus-within:outline-2">
      <input autoFocus type="search" {...use("find_terminal")} enterKeyHint="search" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={1024} value={text} placeholder={t.findInTerminal} aria-label={t.findInTerminal}
        className="h-8.5 min-w-0 flex-1 bg-transparent px-1.5 text-sm text-text outline-none [&::-webkit-search-cancel-button]:hidden touch:h-11 touch:text-[16px]"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (composes(event.nativeEvent)) onceWhole(event.nativeEvent); else { usedIn(event.currentTarget, "find_step"); go(event.shiftKey ? "down" : "up"); }
        }}
        onChange={({ target }) => change(target.value)} />
      {text && <button type="button" className="grid size-7 flex-none place-items-center rounded-sm text-dim hover:text-strong touch:size-11" aria-label={t.emptySearch} title={t.emptySearch} onMouseDown={(event) => event.preventDefault()} onClick={() => { change(""); bar.current!.querySelector("input")!.focus(); }}><X size={14} /></button>}
      </span>
      <span className="flex-none text-xs text-dim tabular-nums" role="status">{said}</span>
      {button(t.previousPlace, ArrowUp, () => go("up"), !text)}{button(t.nextPlace, ArrowDown, () => go("down"), !text)}{button(t.close, X, close)}
    </form>
  );
}
