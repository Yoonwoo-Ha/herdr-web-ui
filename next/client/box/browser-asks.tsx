import { Globe } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { Page } from "./browser-line.ts";
import { t } from "./browser-words.ts";

type Dialog = NonNullable<Page["dialog"]>;
/** Gives what stands over the page the keyboard, if the page had that: somebody who writes elsewhere stays there. Whether it has it. */
export type Takes = (one: HTMLElement) => boolean;

const BUTTON = "flex h-8 items-center rounded-md px-3.5 text-xs font-semibold disabled:opacity-50";

/**
 * A dialog that the page has open: its words, and whose they are. It lies over the page alone, which stands still behind it.
 * `answers` is null for whoever does not have the page: they read what it asks.
 */
export function PageDialog({ dialog: { kind, from, says, value = "" }, answers, takes, lost }: { dialog: Dialog; answers: ((accept: boolean, text?: string) => void) | null; takes: Takes; lost: boolean }) {
  const id = useId(), over = useRef<HTMLDivElement>(null), [text, setText] = useState(value), asks = kind === "prompt", leaves = kind === "leave", site = from || t.thisPage;
  useLayoutEffect(() => { if (answers) takes(over.current!.querySelector<HTMLElement>("input, [type=submit]")!); }, [answers === null]);
  const button = (label: string, look: string, does?: () => void) => <button type={does ? "button" : "submit"} disabled={lost} className={`${BUTTON} ${look}`} onClick={does}>{label}</button>;
  return <div ref={over} className="absolute inset-0 flex items-start justify-center overflow-hidden bg-scrim/40 p-4" onKeyDown={(event) => {
    event.stopPropagation();
    // one that is held down since before it came answers nothing
    if (event.repeat && /^(?:Enter| )$/.test(event.key)) event.preventDefault();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) answers?.(false);
  }}>
    <div role="alertdialog" aria-labelledby={`${id}from`} aria-describedby={`${id}says`} className="flex max-h-full w-96 max-w-full rounded-xl border border-hair-strong bg-pop p-4 text-sm shadow-menu">
      <form className="flex min-w-0 flex-1 flex-col gap-3" onSubmit={(event) => { event.preventDefault(); answers?.(true, asks ? text : undefined); }}>
        <p id={`${id}from`} className="flex flex-none items-center gap-1.5 text-xs text-dim"><Globe size={13} className="flex-none" aria-hidden /><span className="min-w-0 truncate" title={site}>{leaves ? site : t.says(site)}</span></p>
        <p id={`${id}says`} className="min-h-0 overflow-y-auto whitespace-pre-wrap text-strong wrap-anywhere empty:hidden">{leaves ? <><b className="font-semibold">{t.leavesPage}</b>{"\n"}{t.mayBeLost}</> : says}</p>
        {asks && <input className="h-8 flex-none rounded-md border border-hair-strong bg-input px-2.5 text-strong outline-none focus:border-accent" aria-label={t.yourAnswer} autoComplete="off" readOnly={!answers} value={text} onChange={({ target }) => setText(target.value)} onFocus={({ target }) => target.select()} />}
        {answers && <div className="flex flex-none justify-end gap-2">
          {kind !== "alert" && button(leaves ? t.stay : t.cancel, "border border-hair-strong bg-key text-text hover:text-strong", () => answers(false))}
          {button(leaves ? t.leave : t.ok, "bg-primary text-on-primary hover:opacity-90")}
        </div>}
      </form>
    </div>
  </div>;
}
