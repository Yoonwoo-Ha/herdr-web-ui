import { ClipboardCheck, ClipboardPaste, Quote, TextSelect, X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBack } from "../back.ts";
import { touch } from "../settings.ts";
import { type Use, use } from "../used.ts";
import { t } from "./words.ts";
import type { Shown, TerminalBox } from "./box.ts";
import { terminalSettings as settings } from "./settings.ts";

const Act = ({ uses, icon: Icon, act, children }: { uses: Use; icon: typeof X; act: () => void; children: ReactNode }) =>
  <button type="button" {...use(uses)} className="flex min-h-11 items-center gap-2 px-3 text-sm font-medium" onClick={act}><Icon size={16} />{children}</button>;

/** The two ends of what a finger marked, which is copied already, and what else can be done there. `into`: where a paste goes; null where none may. */
export function Marks({ box, marks: { text, at }, room, into, paste, quote, read }: { box: TerminalBox; marks: NonNullable<Shown["marks"]>; room: { current: HTMLDivElement | null }; into: string | null; paste: () => void; quote: ((text: string) => void) | null; read: () => void }) {
  const menu = useRef<HTMLDivElement>(null);
  const { start, end } = at!;
  // above the mark, or under it, or on it: wherever there is room
  useLayoutEffect(() => {
    if (!menu.current || !room.current) return;
    const { clientWidth, clientHeight } = room.current, { offsetWidth, offsetHeight, style } = menu.current;
    const above = start.y - start.height - offsetHeight - 8, below = end.y + 44;
    const top = above >= 0 ? above : below + offsetHeight <= clientHeight ? below : (clientHeight - offsetHeight) / 2;
    style.left = `${Math.max(4, Math.min(clientWidth - offsetWidth - 4, (start.x + end.x - offsetWidth) / 2))}px`;
    style.top = `${top}px`;
  });
  const then = (act: () => void) => (): void => { act(); box.unmark(); };
  return <>
    <i className="mark-end" data-mark="start" style={{ left: start.x, top: start.y }} aria-label={t.markStart} /><i className="mark-end" data-mark="end" style={{ left: end.x, top: end.y }} aria-label={t.markEnd} />
    {text && <div ref={menu} role="group" aria-label={t.selectText} className="absolute z-20 flex w-max max-w-full divide-x divide-hair-strong rounded-lg border border-hair-strong bg-raised shadow-menu" onMouseDown={(event) => event.preventDefault()}>
      <Act uses="terminal_copy" icon={ClipboardCheck} act={() => void box.copy(text)}>{t.copy}</Act>
      {into !== null && <Act uses="terminal_paste" icon={ClipboardPaste} act={then(paste)}><span className="flex flex-col leading-tight">{t.paste}<span className="text-xs font-normal text-dim">{into}</span></span></Act>}
      {quote && <Act uses="terminal_quote" icon={Quote} act={() => quote(text)}>{t.quote}</Act>}
      <Act uses="terminal_select" icon={TextSelect} act={then(read)}>{t.selectText}</Act>
    </div>}
  </>;
}

/** The terminal's text as it was, still and plain: the phone marks it with its own ends, glass and menu. A phone's back closes it. */
export function PlainText({ text, box, close }: { text: string; box: TerminalBox; close: () => void }) {
  const whole = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), [some, setSome] = useState(false);
  const chosen = (): string => { const now = getSelection(); return now && !now.isCollapsed && body.current!.contains(now.getRangeAt(0).commonAncestorContainer) ? now.toString() : ""; };
  useBack(close);
  useEffect(() => {
    body.current!.scrollTop = body.current!.scrollHeight;
    const marks = (): void => setSome(chosen() !== ""), keys = (event: KeyboardEvent): void => { if (event.key === "Escape") close(); };
    addEventListener("keydown", keys);
    document.addEventListener("selectionchange", marks);
    return () => { removeEventListener("keydown", keys); document.removeEventListener("selectionchange", marks); };
  }, []);
  // nobody types into the terminal behind it
  useEffect(() => {
    const own = whole.current!, behind = [...own.parentElement!.children].filter((other): other is HTMLElement => other instanceof HTMLElement && other !== own);
    for (const one of behind) one.inert = true;
    own.focus();
    return () => {
      for (const one of behind) one.inert = false;
      if (!touch) box.view.focus();
    };
  }, [box]);
  const BUTTON = "flex min-h-11 flex-none items-center gap-1.5 rounded-md border border-hair-strong px-3 text-sm font-medium";
  return (
    <div ref={whole} tabIndex={-1} className="absolute inset-0 z-20 flex flex-col bg-bg outline-none" role="dialog" aria-modal="true" aria-label={t.selectText}>
      <div className="flex flex-none items-center gap-2 border-b border-hair bg-raised px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-xs text-dim">{t.selectHere}</span>
        <button type="button" {...use("terminal_copy")} className={BUTTON} onClick={() => void box.copy(chosen() || text)}><ClipboardCheck size={16} />{some ? t.copy : t.copyAll}</button>
        <button type="button" className={BUTTON} onClick={close}><X size={16} />{t.close}</button>
      </div>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        <pre className="wrap-anywhere whitespace-pre-wrap select-text" style={{ fontFamily: settings.font, fontSize: box.size }}>{text}</pre>
      </div>
    </div>
  );
}
