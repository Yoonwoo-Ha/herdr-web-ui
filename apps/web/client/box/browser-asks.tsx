import { Globe } from "lucide-react";
import { type ComponentProps, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { use } from "../used.ts";
import type { Page } from "./browser-line.ts";
import { t } from "./browser-words.ts";

type Dialog = NonNullable<Page["dialog"]>;
/** Gives what stands over the page the keyboard, if the page had that: somebody who writes elsewhere stays there. Whether it has it. */
export type Takes = (one: HTMLElement) => boolean;

const BUTTON = "flex h-8 flex-none items-center justify-center rounded-md px-3.5 text-xs font-semibold disabled:opacity-50 touch:h-11 touch:text-sm";
export const FIRST = `${BUTTON} bg-primary text-on-primary hover:opacity-90`, PLAIN = `${BUTTON} border border-hair-strong bg-key text-text hover:text-strong`;

/**
 * What the page asks of whoever has it. It lies over the page alone, which stands still behind it, and says first whose it is. The
 * keyboard goes to the part with `data-first`, and Escape is `no`, which is null for whoever does not have the page: they only read it.
 * It is `hidden` while something else comes before it. It may go without their word, as the page does or somebody answers elsewhere:
 * the keyboard is the page's again then.
 */
export function Asks({ site, says = site, no, takes, back, hidden = false, children, ...its }: { site: string; says?: string; no: (() => void) | null; takes: Takes; back: () => void; hidden?: boolean; children: ReactNode } & Pick<ComponentProps<"div">, "role" | "aria-describedby">) {
  const id = useId(), over = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (no) takes(over.current!.querySelector<HTMLElement>("[data-first]")!); }, [no === null, hidden]);
  useLayoutEffect(() => {
    const asks = over.current!;
    return () => { if (asks.contains(document.activeElement)) back(); };
  }, []);
  return <div ref={over} hidden={hidden} className="absolute inset-0 flex items-start justify-center overflow-hidden bg-scrim/40 p-4" onKeyDown={(event) => {
    event.stopPropagation();
    // one that is held down since before it came answers nothing
    if (event.repeat && /^(?:Enter| )$/.test(event.key)) event.preventDefault();
    if (event.key === "Escape" && !event.repeat && !event.nativeEvent.isComposing) no?.();
  }}>
    <div {...its} aria-labelledby={id} className="flex max-h-full w-96 max-w-full flex-col gap-3 rounded-xl border border-hair-strong bg-pop p-4 text-sm shadow-menu">
      <p id={id} className="flex flex-none items-center gap-1.5 text-xs text-dim"><Globe size={13} className="flex-none" aria-hidden /><span className="min-w-0 truncate" title={site}>{says}</span></p>
      {children}
    </div>
  </div>;
}

/** A dialog that the page has open: its words, and whose they are. */
export function PageDialog({ dialog: { kind, from, says, value = "" }, answers, takes, back, lost }: { dialog: Dialog; answers: ((accept: boolean, text?: string) => void) | null; takes: Takes; back: () => void; lost: boolean }) {
  const id = useId(), [text, setText] = useState(value), asks = kind === "prompt", leaves = kind === "leave", site = from || t.thisPage;
  return <Asks role="alertdialog" aria-describedby={id} site={site} says={leaves ? site : t.says(site)} no={answers && (() => answers(false))} takes={takes} back={back}>
    <form className="contents" onSubmit={(event) => { event.preventDefault(); answers?.(true, asks ? text : undefined); }}>
      <p id={id} className="min-h-0 overflow-y-auto whitespace-pre-wrap text-strong wrap-anywhere empty:hidden">{leaves ? <><b className="font-semibold">{t.leavesPage}</b>{"\n"}{t.mayBeLost}</> : says}</p>
      {asks && <input data-first className="h-8 flex-none rounded-md border border-hair-strong bg-input px-2.5 text-strong outline-none focus:border-accent touch:h-11 touch:text-field" aria-label={t.yourAnswer} autoComplete="off" readOnly={!answers} value={text} onChange={({ target }) => setText(target.value)} onFocus={({ target }) => target.select()} />}
      {answers && <div className="flex flex-none justify-end gap-2">
        {kind !== "alert" && <button type="button" disabled={lost} className={PLAIN} onClick={() => answers(false)}>{leaves ? t.stay : t.cancel}</button>}
        <button data-first type="submit" {...use("browser_dialog")} disabled={lost} className={FIRST}>{leaves ? t.leave : t.ok}</button>
      </div>}
    </form>
  </Asks>;
}
