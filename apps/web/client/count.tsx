import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { NOTICE, SHOWN } from "../../../packages/wire/counted.ts";
import type { Counting, Told } from "../../../packages/wire/v1.ts";
import { within } from "./outbox.ts";
import { TOOL } from "./parts.tsx";
import { came, namesOf, shown, used, uses } from "./used.ts";
import { APP, fetch, NARROW, width } from "./way.ts";
import { language } from "./words.ts";

/** Tells this PC what was used here (used.ts), by name alone, and shows once what is counted. It comes after everything somebody waits for. */

const WORDS = {
  en: { told: "Which settings you changed, which screens and features are used and other anonymous usage counts are sent to improve Ovis.", what: "What is sent", off: "Turn off", failed: "Couldn't turn the counts off. Try again.", dismiss: "Dismiss", label: "Anonymous usage counts" },
  ja: { told: "Ovis の改善のため、変更した設定や使った画面・機能などの匿名の利用統計を送信します。", what: "送信内容", off: "オフにする", failed: "オフにできませんでした。もう一度お試しください。", dismiss: "閉じる", label: "匿名の利用統計" },
  zh: { told: "Ovis 会发送更改过的设置、使用过的界面和功能等匿名使用统计，用于改进产品。", what: "发送的内容", off: "关闭统计", failed: "未能关闭统计。请重试。", dismiss: "关闭", label: "匿名使用统计" },
  ko: { told: "Ovis는 더 나아지기 위해 바꾼 설정, 쓴 화면과 기능 등 익명 사용 집계를 보냅니다.", what: "사용 통계에 포함되는 항목", off: "끄기", failed: "끄지 못했습니다. 다시 시도하세요.", dismiss: "닫기", label: "익명 사용 집계" },
}[language];
const WHAT = "https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#anonymous-usage-counts";

/** What stood here for less than this was hardly seen. */
const LOOK_MS = 5_000;
/** After so many looks the PC is told. */
const LOOKS = 12;

/** The kind of screen this is, as today's client tells them apart. */
function kindOfScreen(): string {
  const { userAgent, maxTouchPoints } = navigator;
  if (APP) return APP;
  if (/\bOvisMac\//.test(userAgent)) return "mac-app";
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  const installed = ["standalone", "minimal-ui", "window-controls-overlay"].some((mode) => matchMedia(`(display-mode: ${mode})`).matches) || (navigator as { standalone?: boolean }).standalone === true;
  return installed ? phone ? "mobile-pwa" : "pwa" : phone ? "mobile-browser" : "browser";
}
const SCREEN = kindOfScreen();

/** The counting that what is gathered here belongs to; null while nothing is counted, or until the PC has said whether it is. */
let since: number | null = null;
/** One more each time that becomes another: what the PC answered to a question from before says nothing about now. */
let turn = 0;
/** How wide the window is that what is gathered here was done in. */
let at = width();
/** The PC has answered once. Until then it is asked again. */
let heard = false;
/** The PC takes nothing from this device, or has nobody who counts. */
let over = false;
/** Somebody has to see the notice still, as far as the PC knows. */
let untold = false;
/** What the PC knows to have been shown today, on this width. */
let known = new Set<string>(), knownFor = "";

/** Of which day and width `known` is. */
const knownNow = (): string => `${new Date().toISOString().slice(0, 10)} ${at}`;

/** What was shown and the PC does not know of. */
const newly = (): string[] => [...shown].filter((name) => SHOWN.some((other) => other === name) && !known.has(name));

/** What stands on the page now and does not always stand there. */
function look(): void {
  for (const element of document.querySelectorAll<HTMLElement>("[data-shown], [data-use]")) {
    if (element.closest("[data-away], [data-own]")?.matches("[data-away]") || element.getClientRects().length === 0) continue;
    for (const name of namesOf(element)) shown.add(name);
  }
}

/** What is told and not answered is not told again: once too few is better than twice. */
async function tell(more: Pick<Told, "seen" | "off"> = {}): Promise<boolean> {
  if (over) return false;
  if (at === width()) look();
  const day = knownNow(), asked = turn;
  if (day !== knownFor) { known = new Set(); knownFor = day; }
  // nothing from before the notice, or from while the counts are off, is ever told
  if (since === null) { uses.length = 0; shown.clear(); }
  const now = newly(), knows = known;
  const body: Told = { opened: SCREEN, ...since !== null && { since, used: uses.splice(0, 100), shown: now }, ...more };
  shown.clear();
  const answer = await fetch("/v1/counts", { method: "POST", headers: { "x-ovis-screen": at }, body: JSON.stringify(body), keepalive: true, signal: within(20_000) }).catch(() => null);
  // a device that may do nothing here, or a PC from before this
  if (answer?.status === 403 || answer?.status === 404) over = true;
  const counting = answer?.ok ? await answer.json().catch(() => null) as Counting | null : null;
  if (!counting) return false;
  if (asked !== turn && !more.off) return true;
  const before = since;
  since = counting.since;
  if (before !== since || more.off) turn++;
  heard = true;
  if (before === since) { for (const name of now) knows.add(name); } else { uses.length = 0; shown.clear(); known.clear(); }
  if (came.over && since !== null && more.seen === undefined) used("to_next");
  came.over = false;
  untold = counting.untold;
  if (untold) show();
  // it took nothing that came with the old one
  return before !== null && since !== null && before !== since ? tell() : true;
}

let box: HTMLElement | null = null;
/** Behind the page and before the panels that come over it, which then hide it as they hide the page. */
function show(): void {
  if (box) return;
  box = document.createElement("div");
  document.getElementById("root")!.after(box);
  createRoot(box).render(<Notice />);
}

/** What is counted, said before anything is. It counts as seen only once all of it stood where somebody looks, with nothing over it. While somebody is asked something it is not there: it must hide no word of that. */
function Notice() {
  const line = useRef<HTMLElement>(null), [closed, setClosed] = useState(false), [failed, setFailed] = useState(false), [asks, setAsks] = useState(false);
  useEffect(() => {
    if (closed) return;
    let sent = false;
    const timer = setInterval(() => {
      const { left, right, top, bottom, width } = line.current!.getBoundingClientRect(), inset = 12;
      const free = width > 0 && [[left + inset, top + inset], [right - inset, top + inset], [left + inset, bottom - inset], [right - inset, bottom - inset], [(left + right) / 2, (top + bottom) / 2]].every(([x, y]) => line.current!.contains(document.elementFromPoint(x!, y!)));
      if (sent || !free || document.hidden) return;
      sent = true;
      void tell({ seen: NOTICE }).then((heard) => { if (heard && !untold) clearInterval(timer); else sent = false; });
    }, 1_000);
    return () => clearInterval(timer);
  }, [closed]);
  if (closed) return null;
  const off = async (): Promise<void> => {
    setAsks(true);
    const heard = await tell({ off: true });
    setAsks(false);
    setFailed(!heard);
    setClosed(heard);
  };
  return (
    <section ref={line} role="status" aria-label={WORDS.label} className="fixed inset-x-3 [body:has(.note,.card)_&]:hidden top-[calc(4rem+var(--top))] mx-auto max-w-99 rounded-xl border border-hair-strong bg-pop py-2 pr-2 pl-4 text-sm text-text shadow-menu">
      <div className="flex items-start gap-2"><p className="flex-1 py-1.5" role={failed ? "alert" : undefined}>{failed ? WORDS.failed : WORDS.told}</p>
        <button type="button" className={`${TOOL} text-dim`} aria-label={WORDS.dismiss} title={WORDS.dismiss} onClick={() => setClosed(true)}><X size={16} /></button></div>
      <div className="flex items-center gap-4"><a className="flex min-h-8.5 items-center text-accent touch:min-h-11" href={WHAT} target="_blank" rel="noreferrer">{WORDS.what}</a>
        <button type="button" className="min-h-8.5 text-dim hover:text-text touch:min-h-11" disabled={asks} onClick={() => void off()}>{WORDS.off}</button></div>
    </section>
  );
}

document.addEventListener("visibilitychange", () => void tell());
// what was done in a narrow window is told as that
const turned = (): void => { if (at !== width()) { void tell(); at = width(); } };
window.addEventListener("resize", turned);
// a browser may say that the window has another size before its media queries know, and nothing after that
matchMedia(NARROW).addEventListener("change", turned);
let looks = 0;
setInterval(() => {
  if (document.hidden || over) return;
  // while nothing is counted nothing is kept
  if (since === null) { uses.length = 0; shown.clear(); } else look();
  if (++looks % LOOKS === 0 && (!heard || uses.length > 0 || newly().length > 0 || knownFor !== knownNow())) void tell();
}, LOOK_MS);
void tell();
