import { useContext, useState, useSyncExternalStore } from "react";
import { type Entry, limitIn } from "../../../../packages/wire/v1.ts";
import { useRead } from "../card.tsx";
import { act, uuid } from "../outbox.ts";
import { useNow } from "../parts.tsx";
import { clock, until } from "../times.ts";
import { type Use, use } from "../used.ts";
import { language, t as words } from "../words.ts";
import { Limits, RULED } from "./notes.tsx";
import { undone } from "./undone.ts";
import { t } from "./words.ts";

const WORDS = {
  en: {
    opens: (at: string) => `Resets ${at}`, left: (left: string) => ` · in ${left}`, over: (at: string) => `Reset ${at}`, itself: (at: string) => `Goes on by itself once it resets ${at}`, kept: (at: string) => `Goes on ${at}, once it has reset`, at: (time: string) => `at ${time}`,
    goOnThen: "Go on when it resets", goOn: "Go on", otherModel: "Another model", cancel: "Cancel", stays: "Don't go on by itself",
  },
  ja: {
    opens: (at: string) => `${at} にリセット`, left: (left: string) => ` · あと ${left}`, over: (at: string) => `${at} にリセットされました`, itself: (at: string) => `${at} にリセットされると、自動で続けます`, kept: (at: string) => `リセット後、${at} に続けます`, at: (time: string) => time,
    goOnThen: "リセットされたら続ける", goOn: "続ける", otherModel: "別のモデルで続ける", cancel: "キャンセル", stays: "自動で続けない",
  },
  zh: {
    opens: (at: string) => `${at} 重置`, left: (left: string) => ` · 还有 ${left}`, over: (at: string) => `已于 ${at} 重置`, itself: (at: string) => `${at} 重置后会自动继续`, kept: (at: string) => `重置后将于 ${at} 继续`, at: (time: string) => time,
    goOnThen: "重置后继续", goOn: "继续", otherModel: "换用其他模型", cancel: "取消", stays: "不自动继续",
  },
  ko: {
    opens: (at: string) => `${at}에 풀려요`, left: (left: string) => ` · ${left} 뒤`, over: (at: string) => `${at}에 풀렸어요`, itself: (at: string) => `${at}에 풀리면 저절로 이어서 해요`, kept: (at: string) => `한도가 풀리면 ${at}에 이어서 해요`, at: (time: string) => time,
    goOnThen: "풀리면 이어 하기", goOn: "이어 하기", otherModel: "다른 모델로", cancel: "취소", stays: "저절로 이어 하지 않기",
  },
}[language];

/** The day too where it is another one: a week's limit is over days later. */
function when(at: number, now: number): string {
  const time = { hour: "numeric", minute: "2-digit" } as const, said = (how: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(language, how).format(at);
  return new Date(at).toDateString() === new Date(now).toDateString() ? WORDS.at(said(time)) : said({ weekday: "short", month: "short", day: "numeric", ...time });
}

const BUTTON = "min-h-8.5 rounded-full border px-4 text-sm font-semibold aria-disabled:opacity-50 touch:min-h-11", FIRST = `${BUTTON} border-transparent bg-primary text-on-primary`, OTHER = `${BUTTON} border-line-strong text-strong hover:bg-hover`;
const NEVER = (): (() => void) => () => {};

/** What the account may use up is used up: when that is over and what can be done till then, where the chat ends with it, and else a line. */
export function Limit({ note: { id, text, at }, opens }: { note: Extract<Entry, { type: "note" }>; opens: number | null }) {
  const { reader, live, ways } = useContext(Limits) ?? {}, listen = reader?.subscribe ?? NEVER, view = useSyncExternalStore(listen, () => reader?.view() ?? null), knows = useSyncExternalStore(listen, () => reader?.heard() && !reader.failed()) && live, now = useNow();
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<{ of: string; words: string } | null>(null), later = view?.later;
  // what the device kept may tell of what is long over
  const is = opens === null ? "untold" : opens <= now && (later === undefined || (!knows && (later ?? opens) <= now)) ? "over" : later === undefined ? "ahead" : later === null ? "itself" : "kept";
  const { fresh, isMeant } = useRead(is), held = busy || fresh || !knows || ways?.busy;
  // it was told of what stood there then
  if (trouble && trouble.of !== is) setTrouble(null);
  if (!view || limitIn(view.entries)?.id !== id) return <p className={RULED}><span className="min-w-0 text-center">{t.limit}{at !== null && <> · <span className="tabular-nums">{clock(at)}</span></>}</span></p>;

  const ask = async (wish: object, isDone: () => boolean): Promise<void> => {
    setBusy(true);
    setTrouble(null);
    const receipt = await act(ways!.at, { request: uuid(), ...wish }).catch(() => null);
    await reader!.read();
    // the chat tells what became of it, whatever the receipt says
    if (reader!.failed() || (receipt?.result !== "delivered" && !isDone())) setTrouble({ of: is, words: undone(receipt) });
    setBusy(false);
  };
  const goOn = async (): Promise<void> => {
    setBusy(true);
    setTrouble(null);
    // after a cut it may have gone on already, and nobody has read that yet
    await reader!.read();
    const now = reader!.view();
    if (reader!.failed()) setTrouble({ of: is, words: undone(null) }); else if (now?.later === undefined && limitIn(now?.entries ?? [])?.id === id) await ways!.say();
    setBusy(false);
  };
  const keep = (): Promise<void> => ask({ conversation: view.conversation, entry: id, text: ways!.word }, () => reader!.view()?.later !== undefined), off = (): Promise<void> => ask({ off: true }, () => reader!.view()?.later === undefined);
  const button = (uses: Use, look: string, label: string, act: () => unknown) => <button type="button" {...use(uses)} className={look} aria-disabled={held} onClick={() => { if (!held && isMeant()) void act(); }}>{label}</button>;
  const other = ways?.models && button("limit_other_model", OTHER, WORDS.otherModel, ways.models), said = { untold: text, ahead: WORDS.opens(when(opens!, now)), over: WORDS.over(when(opens!, now)), itself: WORDS.itself(when(opens!, now)), kept: WORDS.kept(when(later!, now)) }[is];
  return (
    <section className="my-2 rounded-xl border border-hair-strong bg-raised px-4 py-3.5" aria-label={t.limit}>
      <p className="font-semibold text-strong">{t.limit}</p>
      {/* the time left goes on, which nobody wants to hear each minute */}
      <p className="mt-0.5 text-sm break-words whitespace-pre-wrap text-dim tabular-nums"><span role="status">{said}</span>{is === "ahead" && <span aria-hidden="true">{WORDS.left(until(opens!, now))}</span>}</p>
      {ways && is !== "untold" && <div className="mt-3 flex flex-wrap gap-2">
        {is === "kept" ? button("limit_cancel", OTHER, WORDS.cancel, off) : is === "itself" ? button("limit_cancel", OTHER, WORDS.stays, off) : is === "over" ? button("limit_go_on", FIRST, WORDS.goOn, goOn) : button("limit_go_on_then", FIRST, WORDS.goOnThen, keep)}
        {(is === "ahead" || is === "itself") && other}
      </div>}
      {/* until the chat can be read again nobody knows */}
      {trouble && <p className="mt-2 text-sm text-blocked" role="alert">{knows ? trouble.words : words.connection.lost}</p>}
    </section>
  );
}
