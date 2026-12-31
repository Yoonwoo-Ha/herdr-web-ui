import { Laptop, Smartphone, X } from "lucide-react";
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { answerDevice, type Asks, isGone, lookAgain, oneAnswer, useAsks, wantSignIn } from "./asks.ts";
import { w } from "./asks-words.ts";
import { BTN, BTN_PRIMARY } from "./buttons.ts";
import { FRESH_MS, useMeant } from "./card.tsx";
import { TOOL, useNow } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { isOn, ownOf } from "./pcs.ts";
import { remember } from "./remember.ts";
import { use } from "./used.ts";
import { ACCOUNT, type Answered } from "./way.ts";
import { clock } from "./times.ts";
import { language, t } from "./words.ts";

/** A key goes where the focus is, unseen; a finger is aimed. */
const KEY_MS = 1_000;
const FIELD = 'input, textarea, select, iframe, embed, object, [contenteditable]:not([contenteditable="false"])';

/** One that asks, as the card shows it. `name` is that under which it is put away. */
interface Ask {
  readonly name: string; readonly title: string; readonly lines: readonly string[]; readonly warns?: string; readonly until?: number; readonly yes: string; readonly isPc: boolean; /** Whose sign-in it was shown to. */ readonly as?: string;
  readonly answer: (yes: boolean) => Promise<Answered | "locked">;
  readonly putAway: () => void;
}
function placeOf(country: string | null, city: string | null): string | null {
  if (country === null) return null;
  const name = new Intl.DisplayNames([language], { type: "region" }).of(country) ?? country;
  return city === null ? name : `${city}, ${name}`;
}
const asksOf = ({ joining, returning }: Asks): Ask[] => [
  ...returning ? [{
    name: `device:${returning.id}:${returning.asked_at}`, title: w.letIn, isPc: false, yes: w.allow,
    lines: [w.was(returning.hostname), ...returning.login === null ? [] : [w.login(returning.login)], w.node(returning.id)],
    answer: (yes: boolean) => answerDevice(returning, yes), putAway: () => {},
  }] : [],
  ...joining.map((pc): Ask => {
    const from = [pc.os, placeOf(pc.country, pc.city)].filter((part) => part !== null).join(" · ");
    return { name: pc.id, as: pc.as, title: w.addPc, isPc: true, yes: w.add, until: pc.until, warns: w.only, lines: [w.calls(pc.name), ...from ? [w.from(from)] : [], w.asked(clock(pc.at))], answer: (yes) => yes ? pc.add() : pc.refuse(), putAway: () => remember(pc.id, "1") };
  }),
];

/** Whether this device may do more than watch, as a PC has said since the page was opened: its own, or another while that is away. */
const mayAnswer = (pcs: readonly PcView[]): boolean => { const own = ownOf(pcs); return isOn(own) ? !own.watch : pcs.some((pc) => isOn(pc) && !pc.watch); };

/** Who asks to be let in, over whatever is open, one at a time. One that is being answered stays until that is over, whoever else comes. */
export function AsksCard({ pcs }: { /** None where no PC is known yet: a person's own sign-in alone is asked there then. */ pcs: readonly PcView[] | null }) {
  const asks = useAsks(), all = asksOf(asks), [held, setHeld] = useState<Ask | null>(null), waiting = pcs === null || mayAnswer(pcs) ? all.filter(({ name }) => !asks.gone.includes(name)) : [];
  // of what somebody else was asked nothing stays, though its answer is still on its way
  const ask = held && (held.as === undefined || asks.as === undefined || held.as === asks.as) ? held : waiting[0], others = waiting.filter(({ name }) => name !== ask?.name).length;
  return ask ? createPortal(<One key={ask.name} ask={ask} others={others} busy={asks.answers} leaves={pcs !== null} holds={(yes) => setHeld(yes ? ask : null)} done={() => isGone(ask.name)} />, document.body) : null;
}

function One({ ask, others, busy, leaves, holds, done }: { ask: Ask; others: number; /** An answer is on its way, this card's or one that somebody gave before. */ busy: boolean; /** To sign in anew is on another page. */ leaves: boolean; holds: (yes: boolean) => void; done: () => void }) {
  const [why, setWhy] = useState<keyof typeof w.why | null>(null), [ended, setEnded] = useState(false);
  useNow(5_000);
  const over = ended || (ask.until !== undefined && Date.now() > ask.until), minutes = ask.until === undefined ? 0 : Math.min(10, Math.max(1, Math.ceil((ask.until - Date.now()) / 60_000)));
  // all that somebody has to have read before they say yes, and where the buttons stand
  const { isMeant, anew } = useMeant(JSON.stringify([ask.title, ask.lines, over, why])), box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const { activeElement: active } = document, inDialog = active instanceof HTMLElement && active.closest("[role=dialog], [role=alertdialog]") !== null;
    // never out of a field, where a key that is on its way already would come to an answer
    if (active !== null && active !== document.body && (!inDialog || active.matches(FIELD))) return;
    const card = box.current!;
    card.focus({ preventScroll: true });
    return () => {
      const { activeElement: now } = document;
      // whoever has gone on elsewhere meanwhile stays there
      if (inDialog && active.isConnected && (now === null || now === document.body || card.contains(now))) active.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => { if (over) setWhy(null); }, [over]);

  const answer = async (yes: boolean): Promise<void> => {
    const what = await oneAnswer(async () => { holds(true); setWhy(null); return ask.answer(yes).catch(() => "failed" as const); });
    if (what === null) return;
    holds(false);
    if (what === "expired") return setEnded(true);
    if (what !== "done" && what !== "changed") return setWhy(what);
    done();
    lookAgain();
  };
  /** By a key `detail` is 0, and by the second press of a double one 2. */
  const press = (event: MouseEvent, act: () => void): void => { if (event.detail > 1 || !isMeant(event.detail === 0 ? KEY_MS : FRESH_MS)) return anew(); act(); };
  const Sign = ask.isPc ? Laptop : Smartphone;
  return (
    // read out at once, and left alone by a window that is open below: that makes all else on the page deaf
    <div aria-live="assertive" className="pointer-events-none fixed inset-x-3 top-[calc(.75rem+var(--top))] z-50 flex justify-center">
      <section ref={box} role="group" aria-label={w.label} tabIndex={-1} data-ask={ask.isPc ? "pc" : "device"} onMouseDown={(event) => event.preventDefault()} onFocus={({ currentTarget, relatedTarget }) => { if (!currentTarget.contains(relatedTarget)) anew(); }}
        className="pointer-events-auto flex max-h-[calc(var(--height,100dvh)-1.5rem-var(--top))] w-full max-w-105 flex-col rounded-xl border border-hair-strong bg-raised text-sm text-text shadow-dialog outline-none">
        <header className="flex flex-none items-center gap-2.5 pt-2 pr-2 pl-4">
          <Sign size={18} className="flex-none text-accent" aria-hidden="true" />
          <h2 className="min-w-0 flex-1 py-1.5 font-semibold text-strong wrap-anywhere">{ask.title}</h2>
          {others > 0 && <span className="flex-none rounded-full bg-hover px-2 text-xs/5 text-dim">{w.others(others)}</span>}
          <button type="button" className={`${TOOL} text-dim`} disabled={busy} aria-label={t.close} title={t.close} onClick={(event) => press(event, () => { ask.putAway(); done(); })}><X size={16} aria-hidden="true" /></button>
        </header>
        <div className="flex min-h-0 flex-col gap-1 overflow-y-auto overscroll-contain px-4 pb-3 wrap-anywhere">
          {ask.lines.map((line, i) => <p key={line} className={i === 0 ? "text-strong" : "text-xs text-dim"}>{line}</p>)}
          {!over && ask.until !== undefined && <p className="text-xs text-notice">{w.left(minutes)}</p>}
          {(over || ask.warns) && <p className="mt-1.5 text-xs/normal">{over ? w.over : ask.warns}</p>}
          {why && <p role="alert" className="mt-1 text-xs/normal text-blocked">{w.why[why]}</p>}
        </div>
        <footer className="flex flex-none flex-wrap items-center justify-end gap-2 border-t border-hair px-4 py-3">
          {(why === "old_sign_in" || why === "other_sign_in") && <a {...use("ask_sign_in")} className={`${BTN} mr-auto`} href={ACCOUNT} onClick={(event) => { if (!leaves) event.preventDefault(); wantSignIn(true); }}>{w.signIn}</a>}
          <button type="button" {...use("ask_no")} className={BTN} disabled={busy} onClick={(event) => press(event, () => void answer(false))}>{w.no}</button>
          {!over && <button type="button" {...use("ask_yes")} className={BTN_PRIMARY} disabled={busy} onClick={(event) => press(event, () => void answer(true))}>{busy ? w.busy : ask.yes}</button>}
        </footer>
      </section>
    </div>
  );
}
