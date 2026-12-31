import { ChevronDown, ChevronUp, X } from "lucide-react";
import { TOOL } from "../parts.tsx";
import { composes } from "../keys.ts";
import { use, usedIn } from "../used.ts";
import { t } from "./words.ts";

/** Looks for words in what stands below it; `at` is the match that is shown, of `all`. Enter goes on, Shift and Enter back. */
export const FindBar = ({ words, at, all, onWords, onStep, onEnd }: { words: string; at: number; all: number; onWords: (words: string) => void; onStep: (by: 1 | -1) => void; onEnd: () => void }) => <div role="search" className="flex flex-none items-center gap-1 border-b border-hair px-safe-2 py-1.5"
  onKeyDown={(event) => { if (event.key === "Escape" && !composes(event.nativeEvent)) { event.preventDefault(); event.stopPropagation(); onEnd(); }
    // the lines below take these keys to pick one of them
    if (event.key === "Enter" || event.key.startsWith("Arrow")) event.stopPropagation(); }}>
  <input type="search" {...use("find_lines")} autoFocus value={words} aria-label={t.findInLines} placeholder={t.findInLines} maxLength={1024} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="search"
    className="h-8 min-w-0 flex-1 rounded-md border border-hair-strong bg-input px-2 text-sm text-text outline-none focus:border-accent touch:h-11 touch:text-field [&::-webkit-search-cancel-button]:hidden" onChange={({ target }) => onWords(target.value)}
    onKeyDown={(event) => { if (event.key === "Enter" && !composes(event.nativeEvent)) { event.preventDefault(); usedIn(event.currentTarget, "find_step"); onStep(event.shiftKey ? -1 : 1); } }} />
  <span role="status" className="flex-none px-1 text-xs text-dim">{!words ? "" : all === 0 ? t.noMatch : t.matchOf(at + 1, all)}</span>
  <button type="button" {...use("find_step")} className={TOOL} aria-label={t.previous} title={t.previous} disabled={all === 0} onClick={() => onStep(-1)}><ChevronUp size={16} /></button>
  <button type="button" {...use("find_step")} className={TOOL} aria-label={t.nextMatch} title={t.nextMatch} disabled={all === 0} onClick={() => onStep(1)}><ChevronDown size={16} /></button>
  <button type="button" className={TOOL} aria-label={t.closeSearch} title={t.closeSearch} onClick={onEnd}><X size={16} /></button>
</div>;
