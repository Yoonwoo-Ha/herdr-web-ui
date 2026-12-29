import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { coloured, hasColours, MOST, onceUnmarked, type Token } from "../chat/colours.ts";
import { nameOf } from "./files.ts";
import { byLine, type Line, Lines, Parts } from "./lines.tsx";
import { t } from "./words.ts";

export const languageOf = (path: string): string => { const name = nameOf(path).toLowerCase(); return name.includes(".") ? name.split(".").at(-1)! : name; };

/** The lines of each text in the colours of what `path` is; null until they are here, and for a language nobody knows or a long text. `own` is where they are drawn. */
export function useColours(path: string, texts: readonly string[], own: RefObject<HTMLElement | null>): Token[][][] | null {
  const [done, setDone] = useState<{ of: readonly string[]; lines: Token[][][] } | null>(null);
  useEffect(() => {
    const over = new AbortController();
    Promise.all(texts.map((text) => coloured(text, languageOf(path)))).then((all) => {
      const lines = all.flatMap((tokens) => tokens ? [byLine(tokens)] : []);
      if (lines.length === texts.length) onceUnmarked(() => own.current, over, () => { setDone({ of: texts, lines }); });
    }).catch(() => {});
    return () => { over.abort(); };
  }, [path, texts]);
  return done?.of === texts ? done.lines : null;
}

/** Whether one of these texts would have its colours and is only too long for them. */
export function useTooLong(path: string, texts: readonly string[]): boolean {
  const long = texts.find((text) => text.length > MOST), [found, setFound] = useState<string>();
  useEffect(() => {
    if (long === undefined) return;
    let here = true;
    hasColours(long, languageOf(path)).then((has) => { if (here && has) setFound(long); }, () => {});
    return () => { here = false; };
  }, [path, long]);
  return long !== undefined && found === long;
}
export const TooLong = () => <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{t.longToColour}</p>;

/** A text with the numbers of its lines, which are not copied with it. */
export function Source({ path, text, wrap, line: mark, part = false }: { path: string; text: string; wrap: boolean; line: number | null; /** There is more of it than this. */ part?: boolean }) {
  const own = useRef<HTMLPreElement>(null), plain = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]), texts = useMemo(() => [text], [text]), colours = useColours(path, texts, own)?.[0], isLong = useTooLong(path, texts);
  const line = useCallback((at: number): Line => ({ n: at + 1, text: colours?.[at] ?? plain[at]! }), [plain, colours]);
  return <>
    {mark !== null && mark > plain.length && <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{part ? t.notShownHere(mark) : t.noLine(mark, plain.length)}</p>}
    {isLong && <TooLong />}
    <Lines own={own} most={plain.length} mark={mark} wrap={wrap} label={nameOf(path)}><Parts count={plain.length} line={line} mark={mark} /></Lines>
  </>;
}
