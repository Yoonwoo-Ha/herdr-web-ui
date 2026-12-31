import { Check, Copy, WrapText } from "lucide-react";
import { createContext, memo, useContext, useEffect, useRef, useState } from "react";
import { copy } from "../copy.ts";
import { Kind, Language } from "../kind.tsx";
import { SMALL } from "../parts.tsx";
import { use } from "../used.ts";
import { t } from "./words.ts";
import { coloured, MOST, onceUnmarked, type Token } from "./colours.ts";
import { later } from "../later.ts";
import { isDrawing } from "./drawing.tsx";
import { Linked } from "./linked.tsx";
import { Answer, hashOf, press, pressed } from "./left-open.ts";
import { upTo } from "./scroll.ts";

/** A copy of `text`, by its sign alone. */
export function CopyButton({ text, look = "" }: { text: string; look?: string }) {
  const [copied, setCopied] = useState(false), Sign = copied ? Check : Copy;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return <button type="button" {...use("chat_copy_code")} className={`${SMALL} ${look}`} aria-label={copied ? t.copied : t.copy} title={t.copy} onClick={() => { void copy(text).then(setCopied); }}><Sign size={14} className={copied ? "text-done" : ""} /></button>;
}

const usePicture = later(() => import("./picture.tsx"));
const isPicture = (code: string, language: string): boolean => code.length <= MOST && /^(?:svg|xml|html)?$/.test(language) && /^\s*(?:<\?xml\s[^?]*\?>\s*)?<svg[\s>][^]*<\/svg>\s*$/.test(code);

/** What stands here is still being written, or is to be read to its end: long code is not folded. */
export const Unfolded = createContext(false);
/** Nothing is drawn of what stands here: its terminal shows it as it was written, and somebody answers that. */
export const Undrawn = createContext(false);

/** `title`: the file it is of, where the agent says so. */
interface Written { code: string; language: string; title?: string | undefined }
/** Of code with more lines than this so many are shown; a picture drawn with boxes is cut only when it is taller. */
const LONG = 30, HEAD = 20, WHOLE = 60;

/** Code, or the picture that somebody drew as SVG. */
export const Code = memo(function Code(written: Written) {
  const drawn = !useContext(Undrawn) && isPicture(written.code, written.language), part = usePicture(drawn), plain = <Listing {...written} />;
  return drawn && part ? <part.Figure code={written.code}>{plain}</part.Figure> : plain;
});

/** Whether long code is open is kept by its answer and its first lines, for whoever comes back: what they read below it would have moved. Once it is written, by all of it, as a file before a change and after it begin with the same lines. */
function Listing({ code: whole, language, title }: Written) {
  const lines = whole.replace(/\n$/, "").split("\n"), long = lines.length > (/[┌╭╔][─━═]/.test(whole) ? WHOLE : LONG), head = lines.slice(0, HEAD).join("\n");
  // what somebody sees being written is not folded under their eyes
  const unfolded = useContext(Unfolded), answer = useContext(Answer), name = long ? `${answer}|${hashOf(head)}` : "", own = unfolded || !long ? name : `${answer}|${hashOf(whole)}`, [open, setOpen] = useState(() => pressed.get(own) ?? pressed.get(name) ?? unfolded), code = long && !open ? head : whole, box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!long || !answer || !(open || pressed.has(name) || pressed.has(own))) return;
    press(own, open);
    // its record may have it a line longer than it was seen being written
    if (pressed.has(name)) press(name, open);
  }, [long, answer, name, own, open]);
  const fold = (): void => { setOpen(!open); if (open) upTo(box.current!); };
  const [done, setDone] = useState<{ code: string; tokens: Token[] } | null>(null);
  const drawn = isDrawing(code);
  // what is still being written keeps its colours, and the rest gets them a moment later
  const tokens = !drawn && done && code.startsWith(done.code) ? [...done.tokens, { text: code.slice(done.code.length), type: undefined }] : null;
  const [wrap, setWrap] = useState(false);
  useEffect(() => {
    if (!language || drawn) return;
    const over = new AbortController();
    coloured(code, language).then((tokens) => {
      // a language it does not know stays plain
      if (tokens) onceUnmarked(() => box.current, over, () => { setDone({ code, tokens }); });
    }).catch(() => {});
    return () => { over.abort(); };
  }, [code, language, drawn]);
  return (
    <figure ref={box} className="overflow-hidden rounded-lg bg-code forced-colors:border">
      <figcaption className="flex min-h-8 items-center gap-1.5 pt-1 pr-1 pl-3 text-xs text-dim select-none touch:pt-0">
        {title ? <><Kind of={title} other={language && !title.toLowerCase().endsWith(language) ? <Language of={language} /> : undefined} /><span className="truncate font-mono text-text">{title}</span></> : language && <Language of={language} />}
        <button type="button" {...use("chat_wrap_code")} className={`${SMALL} ml-auto aria-pressed:text-accent`} aria-label={t.wrap} title={t.wrap} aria-pressed={wrap} onClick={() => setWrap(!wrap)}><WrapText size={14} /></button><CopyButton text={whole} />
      </figcaption>
      <pre className={`overflow-x-auto overscroll-x-contain px-3 pt-0.5 pb-3 text-sm/[1.6] ${wrap ? "break-words whitespace-pre-wrap" : ""}`}><code><Linked text={code} {...tokens && { tokens }} /></code></pre>
      {long && <button type="button" {...use("chat_unfold_code")} className="block min-h-8.5 w-full px-3 text-left text-xs text-dim select-none hover:bg-hover hover:text-text touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : t.allLines(lines.length)}</button>}
    </figure>
  );
}
