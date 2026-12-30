import { concealed } from "../../../packages/wire/secrets.ts";
import { alertsNow } from "./alerts.ts";
import { saidOf } from "./ends.ts";
import { type Item, type News, waits } from "./news.ts";
import type { PcView } from "./pc.ts";
import { type Pcs, showsPages } from "./pcs.ts";
import { language, t } from "./words.ts";
import { worker } from "./worker.ts";

const WORDS = { en: { done: "Finished.", failed: "Stopped on an error", asks: "Waits for an answer" }, ja: { done: "完了しました。", failed: "エラーで停止しました", asks: "回答を待っています" }, zh: { done: "已完成。", failed: "因错误停止", asks: "正在等待回答" }, ko: { done: "다 끝났어요.", failed: "오류로 멈췄어요", asks: "답을 기다려요" } }[language];
const MOST = 200, TAG = "alone ";
/** As one that a PC sends (packages/api/alerts.ts): who sits there has answered by then, or seen that it is done. */
const SHORT_MS = 10_000, LONG_MS = 60_000;
/** Held by each window of Ovis that is in sight. */
const SEEN = "ovis-next-seen";

/** By its tag, what is shown or is about to be. */
const up = new Map<string, { item: Item; timer: ReturnType<typeof setTimeout>; shown: boolean }>();
/** One after the other: what closes one would close another that has taken its place meanwhile. */
let last = Promise.resolve();
const inTurn = (next: () => Promise<void>): void => { last = last.then(next).catch((error: unknown) => { console.warn(error); }); };
// the one that is there does: to look for a newer one takes the PC, which may be away
const workerNow = async (): Promise<ServiceWorkerRegistration> => { const one = await navigator.serviceWorker.getRegistration("/"); return one?.active ? one : worker(); };
const close = async (tag?: string): Promise<void> => { for (const one of await (await workerNow()).getNotifications(tag === undefined ? {} : { tag })) if (one.tag.startsWith(TAG)) one.close(); };

let begun = false;
/**
 * A page shows alerts by itself while nobody sees Ovis, where the browser lets no push bring one, as Brave does until
 * somebody allows that there. They look like those, and the same worker opens the pane on a tap (sw.js).
 */
export function begin(news: News, pcs: Pcs): void {
  if (begun) return;
  begun = true;
  let leave: (() => void) | undefined;
  const look = (): void => {
    if (document.hidden) { leave?.(); leave = undefined; return; }
    if (leave) return;
    const held = new Promise<void>((resolve) => { leave = resolve; });
    void navigator.locks.request(SEEN, { mode: "shared" }, () => held);
  };
  document.addEventListener("visibilitychange", look);
  look();
  // those of a page that is gone, which nobody takes back: whoever opens this one sees in it what waits
  if (!document.hidden) inTurn(() => close());

  news.unseen = (item) => {
    if (alertsNow() !== "page") return;
    const tag = `${TAG}${item.address}|${item.pane?.id ?? ""}`, one = { item, shown: false, timer: setTimeout(() => inTurn(async () => {
      if (up.get(tag) !== one || alertsNow() !== "page" || (await navigator.locks.query()).held?.some(({ name }) => name === SEEN)) return;
      one.shown = true;
      await show(item, tag, pcs.views().find(({ address }) => address === item.address));
      if (up.get(tag) === one) news.reached(item);
    }), waits(item) || (!item.ends && item.pane.failed) ? SHORT_MS : LONG_MS) };
    clearTimeout(up.get(tag)?.timer);
    up.set(tag, one);
  };
  pcs.subscribe(() => {
    for (const [tag, { item, timer, shown }] of up) if (news.isOver(item)) {
      clearTimeout(timer);
      up.delete(tag);
      if (shown) inTurn(() => close(tag));
    }
  });
}

async function show(item: Item, tag: string, of: PcView | undefined): Promise<void> {
  const { key, address } = item, pc = /^\/pc\/(.+)$/.exec(address)?.[1];
  // nothing is left to open, so a press only leads to Ovis
  if (item.ends) return put([pc !== undefined || !item.pane ? of?.name : undefined, item.pane?.title].filter(Boolean).join(" · ") || "Ovis", saidOf(item), { kind: "call", mark: key, tag, language });
  const { pane, question } = item, title = pane.title || pane.agent?.name || "Ovis", handed = question ? undefined : pane.handed, page = handed && of && showsPages(of);
  const words = question ? [question.text, question.about].filter(Boolean).join("\n") || WORDS.asks : handed ? [`“${handed.reason}”`, !page && !of?.watch && t.atComputer].filter(Boolean).join("\n") : pane.said ?? WORDS[pane.failed ? "failed" : "done"];
  await put(pc === undefined || !of?.name ? title : `${of.name} · ${title}`, words, { kind: "call", mark: key, tag, language, title, pane: pane.id, ...page && { page }, ...pc !== undefined && { pc: decodeURIComponent(pc) } });
}
/** Neither has a secret in it: the PC takes them out of the alerts that it sends (packages/api/alerts.ts). */
async function put(title: string, said: string, data: { tag: string } & Record<string, unknown>): Promise<void> {
  const words = concealed(said, MOST);
  await (await workerNow()).showNotification(concealed(title), {
    icon: "/icons/icon-192.png?v=sheep2", badge: "/icons/badge-96.png?v=sheep2", tag: data.tag, renotify: true, body: words.length > MOST ? `${words.slice(0, MOST)}…` : words, data,
  } as NotificationOptions);
}
