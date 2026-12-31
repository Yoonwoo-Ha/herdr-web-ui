import { type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import { TEXTS_MOVED } from "../../../packages/wire/texts.ts";
import type { Pane } from "../../../packages/wire/v1.ts";
import { BTN, BTN_GHOST, BTN_PRIMARY } from "./buttons.ts";
import { hashOf } from "./chat/left-open.ts";
import { copy } from "./copy.ts";
import { type Drafts, isSame } from "./drafts.ts";
import { go } from "./go.ts";
import { atOnce, STORE_MS } from "./kept.ts";
import { uuid } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { linkTo, paneOf, questionIn } from "./pcs.ts";
import { isTaken, leased, oldName, oldPane, recall, remember, SENDING, unsentIn } from "./remember.ts";
import { use } from "./used.ts";
import { screenAt } from "./way.ts";
import { runOf } from "./run.ts";
import { soon } from "./soon.ts";
import { isMine, UNSENT, written } from "./whose.ts";
import { Window } from "./window.tsx";
import { clock, since } from "./times.ts";
import { language, t } from "./words.ts";

const WORDS = {
  en: { lead: "Text that was not sent, or may not have arrived. Nothing here is sent by itself.", put: "Put in message box", here: "Put in this message box", there: "Go there and put it in", own: "Of this pane", else: "From elsewhere", of: "For:", discard: "Discard", undo: "Undo", unsure: "May have arrived already", none: "Nothing is left here.", full: "This browser has no room to keep it. Copy it first.", kinds: { message: "Message box", line: "Terminal line", held: "Held input", pending: "Held message" } },
  ja: { lead: "送信されなかったか、届いていない可能性があるテキストです。自動では送信されません。", put: "入力欄に入れる", here: "この入力欄に入れる", there: "そのペインに入れる", own: "このペインのもの", else: "ほかの場所のもの", of: "宛先:", discard: "破棄", undo: "元に戻す", unsure: "すでに届いている可能性があります", none: "ここには何も残っていません。", full: "このブラウザーに保存する空きがありません。先にコピーしてください。", kinds: { message: "入力欄", line: "ターミナルの入力行", held: "保持した入力", pending: "保留中のメッセージ" } },
  zh: { lead: "这些文本未发送，或可能没有送达。不会自动发送。", put: "放入输入框", here: "放入此输入框", there: "放入那个窗格", own: "此窗格的文本", else: "来自其他位置", of: "发往：", discard: "丢弃", undo: "撤销", unsure: "可能已经送达", none: "这里没有剩余内容。", full: "此浏览器没有空间保存它。请先复制。", kinds: { message: "输入框", line: "终端输入行", held: "保留的输入", pending: "保留的消息" } },
  ko: { lead: "보내지 못했거나 도착하지 않았을 수 있는 글이에요. 자동으로 보내지 않아요.", put: "입력창에 넣기", here: "이 입력창에 넣기", there: "그 패널에 넣기", own: "이 패널의 글", else: "다른 곳의 글", of: "받는 곳:", discard: "버리기", undo: "되돌리기", unsure: "이미 도착했을 수 있어요", none: "남은 글이 없어요.", full: "이 브라우저에 저장할 공간이 없어요. 먼저 복사해 주세요.", kinds: { message: "입력창", line: "터미널 입력 줄", held: "보관한 입력", pending: "보관한 메시지" } },
}[language];

type Kind = keyof typeof WORDS.kinds;
type Kept = Record<string, string | null>;
/** `gone`: what stands under its keys once it is taken out. null while the earlier client is sending it. */
interface Text { id: string; machine: string; pane: string; title?: string | undefined; /** What its PC ran when it was written, where that is known. */ run?: string | undefined; kind: Kind; text: string; at?: number | undefined; unsure: boolean; /** It is for an agent, and no shell is to have it. */ agentOnly: boolean; /** What stands under those keys now. */ was: Kept; gone: Kept | null }

const read = (raw: string | null): Record<string, unknown> => { try { return Object(JSON.parse(raw ?? "null")); } catch { return {}; } };
const isKind = (kind: unknown): kind is Kind => typeof kind === "string" && Object.hasOwn(WORDS.kinds, kind);

/** What left its pane, as both clients write it down (earlier.ts, and paneLifetime.ts of the earlier one). Input that was held for a terminal counts only in the form that tells no password. */
const left = (isListed: (machine: string) => boolean): Text[] => Object.keys(localStorage).filter((key) => key.startsWith(UNSENT)).flatMap((key): Text[] => {
  const raw = recall(key), { machine_id: machine, pane_id: pane, pane_title: title, run, kind, text, at, v, unsure, agent_only } = read(raw);
  if (!isMine(read(raw), isListed)) return [];
  if (typeof machine !== "string" || typeof pane !== "string" || typeof text !== "string" || typeof at !== "number" || !isKind(kind) || (kind === "held" && v !== 2)) return [];
  return [{ id: key, machine, pane, title: typeof title === "string" ? title : undefined, run: typeof run === "string" ? run : undefined, kind, text, at, unsure: unsure === true, agentOnly: agent_only === true, was: { [key]: raw }, gone: { [key]: null } }];
});

/** What the earlier client keeps by this pane: it could not send it, or was not told that it arrived. */
function waiting(chat: string, title: string): Text[] {
  const pane = oldPane(chat), draft = `ovis:composer-draft:${pane}`, of = { machine: oldName(chat.slice(0, chat.indexOf("|"))), pane: chat.slice(chat.indexOf("|") + 1), title };
  const sent = (["pending", "queue"] as const).flatMap((name): Text[] => {
    const key = `ovis:${name}:${pane}`, raw = recall(key), kept = read(raw), { messages, dismissed } = kept;
    return unsentIn(name, raw).flatMap((one): Text[] => {
      if (typeof one.text !== "string") return [];
      const { id } = one;
      // that client knows its messages by their number, and leaves out those whose number stands here
      const gone = !Array.isArray(messages) ? null : typeof id === "string" ? JSON.stringify({ ...kept, dismissed: [...Array.isArray(dismissed) ? dismissed : [], id] }) : JSON.stringify({ ...kept, messages: messages.filter((other) => Object(other).text !== one.text || Object(other).id !== undefined) });
      return [{ ...of, id: `${key} ${typeof id === "string" ? id : one.text}`, kind: "pending", text: one.text, unsure: name === "pending", agentOnly: one.agent_only === true, was: { [key]: raw }, gone: { [key]: gone } }];
    });
  });
  const text = recall(draft);
  const keys = [draft, `ovis:composer-command:${draft}`, SENDING + draft];
  return isTaken(draft) && text ? [...sent, { ...of, id: draft, kind: "message", text, unsure: true, agentOnly: recall(AGENT_ONLY + pane) !== null, was: Object.fromEntries(keys.map((key) => [key, recall(key)])), gone: leased(draft) !== null ? null : Object.fromEntries(keys.map((key) => [key, null])) }] : sent;
}

const tell = (): void => { window.dispatchEvent(new Event(TEXTS_MOVED)); };
const stands = (kept: Kept): boolean => Object.entries(kept).every(([key, value]) => recall(key) === value);
const write = (kept: Kept): boolean => { for (const [key, value] of Object.entries(kept)) remember(key, value); return stands(kept); };

/** So long it is known that one was taken out: until every window has heard of it. */
const AGENT_ONLY = "ovis:composer-agent-only:", TAKEN = "unsent-taken:", TAKEN_MS = 60_000;
/** One window hears of what another one wrote to localStorage only a moment later, also behind a lock: it is this device's store that says who was first. A browser that has none goes by the other. */
async function claim({ id, text, at }: Text): Promise<(() => void) | null> {
  // the same text may be written down there again
  const key = TAKEN + hashOf(`${id}\n${at}\n${text}`);
  // where that store fails too both may be first: a text that is offered twice is better than one that is lost, and nothing sends it
  let first = true;
  await soon(atOnce([TAKEN], (now) => {
    const over = [...now].filter(([, at]) => !(Date.now() - Number(at) < TAKEN_MS)).map(([key]) => [key, undefined] as const);
    first = !now.has(key) || over.some(([old]) => old === key);
    return new Map<string, unknown>(first ? [...over, [key, Date.now()]] : over);
  }), STORE_MS, "store");
  return first ? () => { void atOnce([key], () => new Map([[key, undefined]])); } : null;
}

/** Takes it out once, whichever window asks first: null where another one had it, or it is no more what was shown. `first` has to be done before, and says whether it is. */
async function takeOut(text: Text, first: () => Promise<boolean> = () => Promise.resolve(true)): Promise<"full" | null | (() => boolean)> {
  const act = async (): Promise<"full" | null | (() => boolean)> => {
    const release = stands(text.was) ? await claim(text) : null;
    if (!release) return null;
    const kept = await first();
    // that may have taken a while, and what was written there meanwhile stays
    if (!stands(text.was)) { release(); return null; }
    if (!kept || !write(text.gone!)) { write(text.was); release(); return "full"; }
    /** As it stood where nothing has changed there since, else among what left its pane. false: there is no room for it. */
    return () => {
      const { machine, pane, title, run, kind, text: words, unsure, agentOnly } = text;
      const back = write(stands(text.gone!) ? text.was : { [UNSENT + uuid()]: JSON.stringify({ machine_id: machine, pane_id: pane, pane_title: title, run, at: Date.now(), ...written(), kind, text: words, ...kind === "held" && { v: 2 }, ...unsure && { unsure }, ...agentOnly && { agent_only: true } }) });
      if (back) release();
      tell();
      return back;
    };
  };
  // the lock of all that moves such texts (earlier.ts)
  const done = await ("locks" in navigator ? navigator.locks.request("ovis-earlier", act) : act());
  tell();
  return done;
}

const heard = (changed: () => void): (() => void) => { for (const type of ["storage", TEXTS_MOVED]) window.addEventListener(type, changed); return () => { for (const type of ["storage", TEXTS_MOVED]) window.removeEventListener(type, changed); }; };

/** A pane that a text can go into. */
interface Into { pc: PcView; pane: Pane }
/** The texts that no box shows any more, and those the earlier client has of this pane. Nothing here is ever sent: it goes into a message box, to the clipboard, or away. */
export function Unsent({ pcs, here, drafts, onClose }: { pcs: readonly PcView[]; /** Whose box is at hand: none where the pane that is looked at is gone, or its PC. */ here: Into | undefined; drafts: Drafts; onClose: () => void }) {
  const chatOf = (into: Into): string => `${into.pc.address}|${into.pane.id}`, all = (): Text[] => [...here ? waiting(chatOf(here), here.pane.title) : [], ...left((machine) => pcs.some(({ address }) => oldName(address) === machine)).sort((a, b) => b.at! - a.at!)];
  const now = JSON.parse(useSyncExternalStore(heard, () => JSON.stringify(all()))) as Text[];
  // one that was discarded keeps its place while the window is open, and can be brought back from there
  const [out, setOut] = useState<readonly { text: Text; at: number; back: () => boolean }[]>([]), [copied, setCopied] = useState<string>(), [full, setFull] = useState<string>(), [busy, setBusy] = useState(false), taken = useRef(false);
  const rows = now.map((text) => ({ text, back: undefined as (() => boolean) | undefined }));
  for (const { at, text, back } of out) if (!rows.some((row) => row.text.id === text.id)) rows.splice(at, 0, { text, back });
  // an answer goes into that box while a question is open, and a shell has none
  const takes = ({ pc, pane }: Into): boolean => !pc.watch && pane.agent !== null && !questionIn(pc, pane.id);
  /** The pane it was written for, where that is there still. An id is given out again, so without the run nobody can tell. */
  const ownOf = ({ machine, pane: id, run }: Text): Into | undefined => {
    const there = run === undefined ? undefined : pcs.find((one) => oldName(one.address) === machine && runOf(one) === run), its = there && paneOf(there, id);
    return its && { pc: there, pane: its };
  };
  const put = async (text: Text, into: Into): Promise<void> => {
    const chat = chatOf(into), before = drafts.of(chat);
    setBusy(true);
    let put = before;
    const done = await takeOut(text, async () => {
      drafts.add(chat, { text: text.text, files: [] });
      put = drafts.of(chat);
      return await drafts.stands(chat) === true;
    }).finally(() => setBusy(false));
    // the window stays with the words while no disk has them elsewhere
    if (typeof done !== "function") {
      if (put !== before && isSame(drafts.of(chat), put)) drafts.put(chat, before);
      return setFull(done === "full" ? text.id : undefined);
    }
    // the earlier client, should somebody go back to it, types such words into no shell
    if (text.agentOnly) remember(AGENT_ONLY + oldPane(chat), "1");
    taken.current = true;
    onClose();
    // another pane, or its terminal, has another box
    const to = linkTo(into.pc, into.pane.id, "");
    if (!here || chat !== chatOf(here)) go(to); else if (screenAt(location.href).endsWith("/terminal")) go(to, true);
  };
  const discard = async (text: Text, at: number): Promise<void> => {
    const back = await takeOut(text);
    if (typeof back === "function") setOut((all) => [...all.filter((one) => one.text.id !== text.id), { at, text, back }].sort((a, b) => a.at - b.at));
    else if (back === "full") setFull(text.id);
  };
  const row = ({ text, back }: (typeof rows)[number], at: number, its: Into | undefined, isHere: boolean): ReactNode => <li key={text.id} className="flex flex-col gap-2 py-3">
    <p className="flex flex-wrap gap-x-2 text-xs text-dim">
      <span>{WORDS.of} <b className="font-medium text-text">{text.title ?? its?.pane.title ?? text.pane}</b>{[pcs.find(({ address }) => oldName(address) === text.machine)?.name ?? text.machine, WORDS.kinds[text.kind]].map((what) => ` · ${what}`)}</span>
      {text.at !== undefined && <time dateTime={new Date(text.at).toISOString()} title={clock(text.at)}>{since(text.at, Date.now())}</time>}
      {text.unsure && <span className="text-notice">{WORDS.unsure}</span>}
    </p>
    <pre tabIndex={0} className={`max-h-60 overflow-auto rounded-md bg-well px-3 py-2 text-sm whitespace-pre-wrap text-text wrap-anywhere ${text.kind === "line" || text.kind === "held" ? "font-mono" : "font-sans"} ${back ? "opacity-50" : ""}`}>{text.text}</pre>
    {full === text.id && <p role="alert" className="text-blocked">{WORDS.full}</p>}
    <div className="flex flex-wrap gap-2">
      {!back && text.gone && !isHere && its && takes(its) && <button type="button" {...use("unsent_send")} className={BTN_PRIMARY} disabled={busy} onClick={() => void put(text, its)}>{WORDS.there}</button>}
      {!back && text.gone && here && takes(here) && <button type="button" {...use("unsent_send")} className={isHere && at === 0 ? BTN_PRIMARY : BTN} disabled={busy} onClick={() => void put(text, here)}>{isHere ? WORDS.put : WORDS.here}</button>}
      <button type="button" {...use("unsent_copy")} className={BTN} onClick={() => void copy(text.text).then((done) => { if (done) setCopied(text.id); })}>{copied === text.id ? t.copied : t.copy}</button>
      {back ? <button type="button" className={BTN} onClick={() => { const kept = back(); setFull(kept ? undefined : text.id); if (kept) setOut((all) => all.filter((one) => one.text.id !== text.id)); }}>{WORDS.undo}</button>
        : text.gone && <button type="button" {...use("unsent_discard")} className={BTN_GHOST} disabled={busy} onClick={() => void discard(text, at)}>{WORDS.discard}</button>}
    </div>
  </li>;
  const known = rows.map((one, at) => {
    // what the earlier client has by this pane is of the run that is on: what is of another has left it
    const its = one.text.id.startsWith(UNSENT) ? ownOf(one.text) : here;
    return { one, at, its, isHere: its !== undefined && here !== undefined && chatOf(its) === chatOf(here) };
  });
  return (
    <Window title={t.recoverUnsent} wide busy={busy} onClose={onClose} finalFocus={() => !taken.current}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">
        <p className="text-dim">{rows.length > 0 ? WORDS.lead : WORDS.none}</p>
        {([[WORDS.own, true], [WORDS.else, false]] as const).map(([title, here]) => { const those = known.filter(({ isHere }) => isHere === here); return those.length > 0 && <section key={title} aria-label={title} className="mt-4">
          <h2 className="text-xs font-semibold text-dim">{title}</h2>
          <ul className="flex flex-col divide-y divide-hair">{those.map(({ one, at, its, isHere }) => row(one, at, its, isHere))}</ul>
        </section>; })}
      </div>
    </Window>
  );
}
