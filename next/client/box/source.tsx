import { useCallback, useEffect, useMemo, useState } from "react";
import { coloured, type Token } from "../chat/colours.ts";
import { nameOf } from "./files.ts";
import { byLine, type Line, Lines, Parts } from "./lines.tsx";
import { t } from "./words.ts";

export const languageOf = (path: string): string => { const name = nameOf(path).toLowerCase(); return name.includes(".") ? name.split(".").at(-1)! : name; };

/** The lines of each text in the colours of what `path` is; null until they are here, and for a language nobody knows or a long text. */
export function useColours(path: string, texts: readonly string[]): Token[][][] | null {
  const [done, setDone] = useState<{ of: readonly string[]; lines: Token[][][] } | null>(null);
  useEffect(() => {
    let here = true;
    Promise.all(texts.map((text) => coloured(text, languageOf(path)))).then((all) => {
      const lines = all.flatMap((tokens) => tokens ? [byLine(tokens)] : []);
      if (here && lines.length === texts.length) setDone({ of: texts, lines });
    }, () => {});
    return () => { here = false; };
  }, [path, texts]);
  return done?.of === texts ? done.lines : null;
}

/** A text with the numbers of its lines, which are not copied with it. */
export function Source({ path, text, wrap, line: mark, part = false }: { path: string; text: string; wrap: boolean; line: number | null; /** There is more of it than this. */ part?: boolean }) {
  const plain = useMemo(() => text.replace(/\n$/, "").split("\n"), [text]), colours = useColours(path, useMemo(() => [text], [text]))?.[0];
  const line = useCallback((at: number): Line => ({ n: at + 1, text: colours?.[at] ?? plain[at]! }), [plain, colours]);
  return <>
    {mark !== null && mark > plain.length && <p role="status" className="flex-none border-b border-hair px-4 py-2 text-sm text-dim">{part ? t.notShownHere(mark) : t.noLine(mark, plain.length)}</p>}
    <Lines most={plain.length} mark={mark} wrap={wrap} label={nameOf(path)}><Parts count={plain.length} line={line} mark={mark} /></Lines>
  </>;
}
