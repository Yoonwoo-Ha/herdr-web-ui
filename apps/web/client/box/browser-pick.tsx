import { Check } from "lucide-react";
import { type CSSProperties, Fragment, type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { touch } from "../settings.ts";
import { use, usedIn } from "../used.ts";
import type { Takes } from "./browser-asks.tsx";
import type { Page } from "./browser-line.ts";
import { t } from "./browser-words.ts";

type Pick = NonNullable<Page["pick"]>;
interface Picks { pick: Pick; takes: Takes; /** With what they choose, or without a value once it closes. Whether the page is told of it: without a connection it is not. */ picks: (value?: string) => boolean; /** The keyboard is the page's again. */ back: () => void }

const LOOK = "absolute border border-hair-strong bg-pop text-sm outline-none", parts = (part: number): string => `${part * 100}%`;
/** Letters that follow each other within that time are of one word. */
const WORD_MS = 1_000;
/** So many rows a list goes on by at once. */
const ROWS = 8;

/** It has the keyboard for as long as it stands there, if the page had that; `had` is told so. It closes as that goes elsewhere here, and not with this window: a palette may be a window of its own. */
function useKeys(one: RefObject<HTMLElement | null>, { takes, picks, back }: Picks, had?: () => void): () => void {
  useLayoutEffect(() => {
    const mine = one.current!;
    if (takes(mine)) had?.();
    return () => { if (document.activeElement === mine) back(); };
  }, []);
  return () => { if (document.hasFocus()) picks(); };
}

/** With a finger it stands below the page and is as large as that needs, however large the page is shown. */
const BELOW: CSSProperties = { left: 8, right: 8, bottom: 8, maxHeight: "60%" };

/** What a field of the page would open. Its browser shows that in a window of its own, which is in no picture: so it stands here, where the field is, over the picture that it lies in. */
export function PagePick({ picks, ...given }: Picks) {
  const [over, setOver] = useState(false), done = useRef(false), ends = (value?: string): boolean => {
    // it stays there for whoever chooses while there is no connection
    if (done.current || !picks(value)) return false;
    done.current = true;
    setOver(true);
    return true;
  };
  return over ? null : given.pick.kind === "list" ? <List {...given} picks={ends} /> : <Field {...given} picks={(value) => value === undefined ? ends() : picks(value)} />;
}

/** A date, a time or a colour, as the browser of this device has one chosen. The page gets each that is whole, as it would there. */
function Field(given: Picks) {
  const { pick: { kind, value, min, max, step, x, y, width, height }, picks, back } = given, input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    let has = value;
    // what the page is not told of is not shown as if it had it
    const field = input.current!, chosen = (): void => { if (picks(field.value)) has = field.value; else field.value = has; };
    field.addEventListener("change", chosen);
    return () => field.removeEventListener("change", chosen);
  }, []);
  const leaves = useKeys(input, given, () => {
    // Safari opens nothing over a field that has no place yet, says so nowhere, and takes their press as used: it is asked for that first
    input.current!.getBoundingClientRect();
    // too long after they pressed something a browser does not open it by itself: then they press its sign
    try { input.current!.showPicker(); } catch { /* it stands there all the same */ }
  });
  return <input ref={input} type={kind} aria-label={t.yourChoice} defaultValue={value} min={min} max={max} step={step} className={`${LOOK} min-h-7 rounded-md px-1.5 text-strong focus:border-accent touch:text-field`} style={touch ? { ...BELOW, height: 48 } : { left: parts(x), top: parts(y), minWidth: parts(width), height: parts(height) }}
    onBlur={leaves} onKeyDown={(event) => { event.stopPropagation(); if (event.key !== "Escape" && event.key !== "Enter") return; event.preventDefault(); back(); }} />;
}

function List(given: Picks) {
  const { pick: { options = [], more, value, x, y, width, height }, picks } = given, id = useId(), list = useRef<HTMLUListElement>(null), chosen = value === "" ? -1 : Number(value), [at, setAt] = useState(chosen), [above, setAbove] = useState(false), word = useRef({ letters: "", at: 0 });
  const leaves = useKeys(list, given);
  useLayoutEffect(() => {
    const { scrollHeight, clientHeight } = list.current!;
    if (scrollHeight > clientHeight && y > 1 - y - height) setAbove(true);
  }, []);
  useLayoutEffect(() => { list.current!.querySelector("[data-at]")?.scrollIntoView({ block: "nearest" }); }, [at, above]);
  const choose = (index?: number): void => {
    if (index !== undefined && options[index]?.off) return;
    picks(index === undefined || !options[index] || index === chosen ? undefined : String(index));
  };
  /** The first one from there on that can be had, where there is one. */
  const go = (from: number, by: 1 | -1): void => {
    for (let to = Math.max(0, Math.min(options.length - 1, from)); options[to]; to += by) if (!options[to]!.off) return setAt(to);
  };
  /** The next one that begins with what is written: with the same letter again and again, one after the other. */
  function find(letters: string): void {
    const same = letters === letters[0]!.repeat(letters.length), begins = same ? letters[0]! : letters, from = Math.max(0, at + (same ? 1 : 0));
    const found = [...options.keys()].map((n) => (n + from) % options.length).find((n) => !options[n]!.off && options[n]!.label.toLowerCase().startsWith(begins));
    if (found !== undefined) setAt(found);
  }
  function onKeyDown(event: KeyboardEvent): void {
    event.stopPropagation();
    const { key, repeat } = event, { letters, at: last } = word.current, writes = letters !== "" && Date.now() - last < WORD_MS;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const to: Partial<Record<string, [number, 1 | -1]>> = { ArrowDown: [at + 1, 1], ArrowUp: [at - 1, -1], PageDown: [at + ROWS, 1], PageUp: [at - ROWS, -1], Home: [0, 1], End: [options.length - 1, -1] };
    // the key that opened it may be down still
    if (key === "Escape") choose();
    else if (key === "Enter" || key === "Tab" || (key === " " && !writes)) { if (!repeat) { usedIn(list.current!, "browser_pick"); choose(at); } }
    else if (to[key]) go(...to[key]);
    else if (/^.$/u.test(key)) {
      word.current = { letters: (writes ? letters : "") + key.toLowerCase(), at: Date.now() };
      find(word.current.letters);
    }
  }
  const place: CSSProperties = touch ? BELOW : {
    minWidth: parts(width), ...x + width / 2 > 0.5 ? { right: parts(1 - x - width), maxWidth: parts(x + width) } : { left: parts(x), maxWidth: parts(1 - x) },
    ...above ? { bottom: parts(1 - y), maxHeight: parts(y) } : { top: parts(y + height), maxHeight: parts(1 - y - height) },
  };
  return <>
    {/* a press on the field closes it, as in any browser */}
    <i className="absolute touch:hidden" style={{ left: parts(x), top: parts(y), width: parts(width), height: parts(height) }} onMouseDown={(event) => { event.preventDefault(); choose(); }} />
    <ul ref={list} role="listbox" tabIndex={-1} aria-label={t.yourChoice} aria-activedescendant={at < 0 ? undefined : `${id}${at}`} className={`${LOOK} overflow-y-auto overscroll-contain rounded-lg p-1 text-text shadow-menu [scrollbar-width:thin]`} style={place} onKeyDown={onKeyDown} onBlur={leaves}>
      {options.map(({ label, group, off }, i) => <Fragment key={i}>
        {group !== undefined && group !== options[i - 1]?.group && <li role="presentation" className="truncate px-2 pt-2 pb-1 text-xs font-semibold text-dim">{group}</li>}
        <li {...use("browser_pick")} id={`${id}${i}`} role="option" aria-selected={i === chosen} aria-disabled={off} data-at={i === at ? "" : undefined} className="flex min-h-7.5 touch:min-h-11 touch:text-base cursor-default items-center gap-1.5 rounded-sm pr-3 pl-1.5 aria-disabled:opacity-50 aria-selected:font-semibold aria-selected:text-strong data-at:bg-hover" onPointerMove={() => { if (!off && i !== at) setAt(i); }} onClick={() => choose(i)}>
          <Check size={14} className={`flex-none text-accent ${i === chosen ? "" : "invisible"}`} aria-hidden /><span className="truncate" title={label}>{label || "\u00a0"}</span></li>
      </Fragment>)}
      {more && <li role="presentation" className="px-2 py-1.5 text-xs text-dim">{t.notListed(more)}</li>}
    </ul>
  </>;
}
