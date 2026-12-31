import { askedIn, onlyForPage } from "../../../packages/wire/plain.ts";
import type { Question } from "../../../packages/wire/v1-first.ts";
import { canAlert, stayOn } from "./alerts.ts";
import { desktop } from "./desktop.ts";
import type { PcView } from "./pc.ts";
import { paneOf, pcOf, type Pcs, questionIn } from "./pcs.ts";
import { speaks, subscribeSettings } from "./settings.ts";
import { SERVED } from "./way.ts";
import { language } from "./words.ts";

/** What the tag of an alert begins with that a page showed by itself (alone.ts). */
export const ALONE = "alone ";
/** What the worker keeps with an alert that a PC sent (`Alert` in packages/wire/v1.ts), under another `shown` each time (sw.js). Words that stand in for one that is over have none. */
interface Kept { shown?: string; mark: string; pc?: string; pane?: string; question?: string }

/** A PC says something every three seconds: what one that is silent for longer said last may be old, as after this page slept. */
const SILENT_MS = 4_000;
/** Some questions a PC sees only at its second look, once its Ovis was started anew. */
const LOOKS_MS = 2_000;
/** An iPhone closes no alert within half a minute after it came, and says nothing of that. */
const REFUSES_MS = 30_000;

const markOf = async (question: Question): Promise<string> => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(askedIn(question))), 0, 12))).replaceAll("+", "-").replaceAll("/", "_");

/** Whether what it told of stands no more in `view`. Where that does not say so for certain it stands. */
async function isOver({ mark, pane: id = "", question: asks }: Kept, view: PcView): Promise<boolean> {
  const pane = paneOf(view, id), question = questionIn(view, id), isPage = mark.startsWith("page ");
  // a terminal that ended is news, whose pane is always gone
  if (asks === undefined && !isPage && mark !== "finished" && mark !== "failed") return false;
  if (!pane?.agent) return true;
  if (pane.status === "unknown") return false;
  // its screen may only be read just now
  if (asks !== undefined) return question ? await markOf(question) !== mark : pane.status !== "blocked" || onlyForPage(pane);
  return isPage ? mark !== `page ${pane.handed?.at}` : mark === "failed" ? !pane.failed : pane.status !== "done" || pane.failed === true;
}

/**
 * Closes the alerts of this device that are over, wherever that happened: their question was answered on another device, their agent
 * works on, or their pane is gone. Only some browsers let a push take one back (alerts.ts), and none does for work that is finished; an
 * open page may do it in all of them.
 */
export function tidy(pcs: Pcs): void {
  // the desktop app has them itself, and they are taken back there (alone.ts)
  if (!SERVED || desktop || !canAlert()) return;
  /** By its address, since when each PC tells what it has. */
  let since = new Map<string, number>(), said = "", timer: ReturnType<typeof setTimeout> | undefined, due = Infinity;
  const warn = (error: unknown): void => { console.warn(error); };
  const alerts = async (): Promise<readonly Notification[]> => await (await navigator.serviceWorker.getRegistration("/"))?.getNotifications() ?? [];
  const isHeard = ({ address, seen }: PcView): boolean => Date.now() - (since.get(address) ?? Infinity) >= LOOKS_MS && Date.now() - (seen ?? 0) < SILENT_MS;
  const look = async (): Promise<void> => {
    const over = new Set<string | undefined>();
    for (const { data } of await alerts()) {
      const kept = data as Kept | null, views = pcs.latest(), view = views.find(({ address }) => address === (kept?.pc === undefined ? "" : `/pc/${encodeURIComponent(kept.pc)}`));
      // of a PC that was taken out of the list nothing waits
      if (kept?.shown && (view ? isHeard(view) && await isOver(kept, view) : views.some((own) => own.address === "" && isHeard(own)))) over.add(kept.shown);
    }
    // they are asked for once more: one from before may close what has come under its tag since
    if (over.size > 0) for (const one of await alerts()) if (over.has((one.data as Kept | null)?.shown)) one.close();
    if (over.size > 0) later(REFUSES_MS);
    if (pcs.latest().some((view) => since.has(view.address) && !isHeard(view))) later(LOOKS_MS);
  };
  const later = (ms: number): void => {
    if (Date.now() + ms >= due) return;
    clearTimeout(timer);
    due = Date.now() + ms;
    timer = setTimeout(() => { due = Infinity; look().catch(warn); }, ms);
  };
  const hear = (): void => {
    const before = since, tells = pcs.latest().filter((view) => { const pc = pcOf(view); return view.connection === "live" && pc && pc.version !== null && !pc.problem; });
    since = new Map(tells.map(({ address }) => [address, before.get(address) ?? Date.now()]));
    const now = JSON.stringify(tells.map(({ address, entities }) => [address, ...[...entities.values()].flatMap((one) => one.kind === "pane" ? [one.id, one.agent?.id, one.status, one.failed, one.handed?.at] : one.kind === "question" ? one.id : [])]));
    if (now === said) return;
    said = now;
    later(0);
  };
  pcs.subscribe(hear);
  hear();
  // one that was long on its way may be over as it comes. Closed at once a push would leave nothing to see, which some browsers take amiss
  navigator.serviceWorker.addEventListener("message", () => { later(LOOKS_MS); });
  // those of a page that is gone, which nobody takes back: whoever opens this one sees in it what waits
  if (!document.hidden) alerts().then((all) => { for (const one of all) if (one.tag.startsWith(ALONE)) one.close(); }).catch(warn);
}

/** So long after the PC did not take it, as it was away, it is told again. */
const AGAIN_MS = 30_000;
/** Tells the PC when this device speaks another language: an open page keeps the words it began with, but its alerts are read without it. */
export function followLanguage(): void {
  let told: string = language, again: ReturnType<typeof setTimeout> | undefined;
  const hear = (): void => {
    const now = speaks();
    if (now === told) return;
    told = now;
    clearTimeout(again);
    // only its answer may have been lost: nobody knows which one it has by then
    stayOn().catch((error: unknown) => { console.warn(error); again = setTimeout(() => { told = ""; hear(); }, AGAIN_MS); });
  };
  subscribeSettings(hear);
  addEventListener("languagechange", hear);
  hear();
}
