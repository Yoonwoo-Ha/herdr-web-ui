import { CircleHelp, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { Pane } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { isOn, pcOf } from "./pcs.ts";
import { BUTTON, SMALL } from "./screens/rows.tsx";
import { saved } from "./settings.ts";
import { use } from "./used.ts";
import { fetch, isReached, SERVED, today, whyAt } from "./way.ts";
import { clock } from "./times.ts";
import { ssh } from "./ssh-words.ts";
import { language, t } from "./words.ts";

// This comes after the first picture, with its words. What needs it uses useAway of why.tsx.
const en = {
  runtime: { herdr: "herdr is not running. Start it on the PC.", "herdr-core": "herdr-core is not running. Open the Herdr app on the PC." },
  pc: "No answer. Is the PC awake and Ovis on?", network: "This device seems to have no network.", relay: "Relay not reached. Check your network.", places: "Open in too many windows.", other: "It cannot be opened from here just now.",
  refused: "That PC removed this PC's access. Add it again with a new pairing link.", shut: "This device is not let in there.",
  silent: (what: string) => `${what} does not answer. Trying again.`, cut: "Disconnected", notUpdated: "Ovis there could not be updated.", lastSeen: (when: string) => `Last seen ${when}`,
  opensItself: "Open its own page", opensThere: "Until then it opens on that PC itself, or at app.ovis.sh and in the app where you added it.",
  why: "See why", check: "Check again", checking: "Checking…",
  unrestored: "herdr could not restore this terminal", folderGone: (folder: string) => `Its folder is not there: ${folder}. Close this terminal, or bring the folder back and restart herdr, which ends everything that runs in it.`,
};
const ja: typeof en = {
  runtime: { herdr: "herdr が動いていません。PC で起動してください。", "herdr-core": "herdr-core が動いていません。PC で Herdr アプリを開いてください。" },
  pc: "応答がありません。PC は起動していて、Ovis は動いていますか？", network: "このデバイスはネットワークにつながっていないようです。", relay: "リレーに接続できません。ネットワークを確認してください。", places: "ウィンドウを開きすぎています。", other: "今はここから開けません。",
  refused: "相手の PC がこの PC のアクセスを取り消しました。新しいペアリングリンクで追加し直してください。", shut: "このデバイスはその PC に入れません。",
  silent: (what) => `${what} が応答しません。もう一度試しています。`, cut: "切断されました", notUpdated: "その PC の Ovis を更新できませんでした。", lastSeen: (when) => `最終接続 ${when}`,
  opensItself: "その PC のページを開く", opensThere: "更新するまでは、その PC で直接、またはその PC を追加した app.ovis.sh やアプリで開けます。",
  why: "理由を見る", check: "もう一度確認", checking: "確認中…",
  unrestored: "herdr はこのターミナルを復元できませんでした", folderGone: (folder) => `使っていたフォルダーがありません: ${folder}。このターミナルを閉じるか、フォルダーを元に戻して herdr を再起動してください。再起動すると、herdr で動いているものはすべて終了します。`,
}
const zh: typeof en = {
  runtime: { herdr: "herdr 未运行。请在电脑上启动它。", "herdr-core": "herdr-core 未运行。请在电脑上打开 Herdr 应用。" },
  pc: "没有响应。电脑是否已唤醒，Ovis 是否在运行？", network: "此设备似乎没有网络连接。", relay: "无法连接中继。请检查网络。", places: "打开的窗口过多。", other: "现在无法从这里打开。",
  refused: "对方电脑已撤销此电脑的访问权限。请使用新的配对链接重新添加。", shut: "那台电脑不允许此设备进入。",
  silent: (what) => `${what} 没有响应。正在重试。`, cut: "已断开", notUpdated: "未能更新那台电脑上的 Ovis。", lastSeen: (when) => `上次在线 ${when}`,
  opensItself: "打开它自己的页面", opensThere: "更新之前，可以在那台电脑上直接打开，或在添加过它的 app.ovis.sh 和应用中打开。",
  why: "查看原因", check: "重新检查", checking: "正在检查…",
  unrestored: "herdr 无法恢复此终端", folderGone: (folder) => `它的文件夹不存在：${folder}。请关闭此终端，或还原该文件夹并重启 herdr；重启会结束其中运行的一切。`,
}
const ko: typeof en = {
  runtime: { herdr: "herdr가 꺼져 있어요. PC에서 herdr를 시작하세요.", "herdr-core": "herdr-core가 꺼져 있어요. PC에서 Herdr 앱을 여세요." },
  pc: "대답이 없어요. PC가 깨어 있고 Ovis가 켜져 있나요?", network: "이 기기에 네트워크가 없는 것 같아요.", relay: "릴레이에 닿지 못했어요. 네트워크를 확인하세요.", places: "창을 너무 많이 열었어요.", other: "지금은 여기서 열 수 없어요.",
  refused: "그 PC가 이 PC의 접근을 해제했어요. 새 페어링 링크로 다시 추가하세요.", shut: "그 PC에는 이 기기로 들어갈 수 없어요.",
  silent: (what) => `${what}가 대답하지 않아요. 다시 해 보는 중이에요.`, cut: "연결 끊김", notUpdated: "그 PC의 Ovis를 업데이트하지 못했어요.", lastSeen: (when) => `${when}에 마지막으로 봄`,
  opensItself: "그 PC의 화면 열기", opensThere: "업데이트하기 전에는 그 PC에서 직접, 또는 그 PC를 추가해 둔 app.ovis.sh나 앱에서 열 수 있어요.",
  why: "까닭 보기", check: "다시 확인", checking: "확인 중…",
  unrestored: "herdr가 이 터미널을 되살리지 못했어요", folderGone: (folder) => `쓰던 폴더가 없어요: ${folder}. 이 터미널을 닫거나, 폴더를 되돌리고 herdr를 다시 시작하세요. 다시 시작하면 herdr에서 돌던 것이 모두 끝나요.`,
};
export const words = { en, ko, ja, zh }[language];

/** Why what is shown of `pc` may be old, or nothing of it is, and what to do; empty while it tells all. */
export function troubleOf(pc: PcView): string {
  const { id, connection, cause, update, cut, way, why } = pc, now = pcOf(pc);
  // what was shown stays while it is read anew; where nothing is shown yet, that is said
  if (isOn(pc) && now?.reads) return pc.entities.size > 1 ? "" : t.connection.connecting;
  if (isOn(pc)) return !now?.problem ? "" : /* one this version does not know only does not answer */ now.off && Object.hasOwn(words.runtime, now.runtime) ? (words.runtime as Readonly<Record<string, string>>)[now.runtime]! : words.silent(now.runtime);
  if (cut) return words.cut;
  if (update === "runs") return t.updatesOvis;
  if (connection === "signed_out") return id === null ? t.signIn : words.shut;
  if (connection === "refused") return words.refused;
  if (connection !== "lost" && connection !== "off") return t.connection[connection];
  if (way === "ssh" && connection === "off" && why && ssh.why[why]) return ssh.why[why];
  // on the PC itself its own page needs none, and those behind it do. Some phones say that they have none while they do: what a relay has told is so
  const none = navigator.onLine === false && (SERVED && /^(?:localhost|127\.|\[::1\])/.test(location.hostname) ? id !== null : connection === "lost");
  return none && (!cause || cause === "relay") ? words.network : words[cause ?? "pc"];
}
/** The same for who looks at something there: with a PC that is lost those behind it are, of which nobody knows more. `at` is the one it is about, which is named then. */
export function troubleAt(pcs: readonly PcView[], pc: PcView): { why: string; at: PcView } {
  const { address, connection } = pc, before = (connection === "lost" || connection === "signed_out") && !isReached(address) && pcs.find((other) => address.startsWith(`${other.address}/pc/`) && other !== pc);
  if (before && !isOn(before)) return { why: `${before.name}: ${troubleOf(before)}`, at: before };
  // one that has just come back says nothing yet of those behind it: what is known of them is only that the connection was gone
  const at: PcView = before ? { ...pc, connection: "connecting" } : pc;
  return { why: troubleOf(at), at };
}

/** One press is one try, however long that takes. */
const HOLD_MS = 5_000;

/** What helps where a PC is not reached, beside the words that say why. There is nothing to press where it is tried again every few seconds. */
export function Helps({ pc, look = "min-h-7 flex-none px-1 font-medium text-accent touch:min-h-11 touch:px-2", sign }: { pc: PcView; look?: string; /** Only a sign, for want of room. */ sign?: boolean }) {
  const [checks, setChecks] = useState(false);
  useEffect(() => {
    if (!checks) return;
    const timer = setTimeout(() => setChecks(false), HOLD_MS);
    return () => clearTimeout(timer);
  }, [checks]);
  if (pc.connection === "signed_out" || (pc.connection === "lost" && pc.cause === "other")) {
    const says = pc.connection === "signed_out" && pc.id === null ? t.openOvis : words.why;
    return <a {...use("pc_why")} className={`${look} inline-flex items-center`} href={whyAt(pc.address)} aria-label={says} title={sign ? says : undefined}>{sign ? <CircleHelp size={16} /> : says}</a>;
  }
  if (pc.connection !== "lost" || !pc.again) return null;
  const says = checks ? words.checking : words.check;
  return <button type="button" {...use("pc_again")} className={look} aria-disabled={checks} aria-label={says} title={sign ? says : undefined} /* who writes in a terminal goes on there */ onMouseDown={(event) => event.preventDefault()} onClick={() => { if (!checks) { setChecks(true); pc.again!(); } }}>{sign ? <RotateCw size={16} /> : says}</button>;
}

/** Over a chat on a phone, which does not show the list: why what stands there may be old. It takes no room, or the terminal behind the chat would be made smaller, for everybody; a terminal says it itself. */
export function Trouble({ pcs, pc }: { pcs: readonly PcView[]; pc: PcView }) {
  const { why, at } = troubleAt(pcs, pc), says = at.connection !== "connecting" && why !== "";
  return <div className="relative z-10 h-0 flex-none"><div className={`absolute inset-x-0 top-0 flex items-center gap-2 px-safe-3 text-xs/normal text-notice ${says ? "border-b border-hair bg-chrome" : ""}`}>
    <p role="status" className="min-w-0 flex-1 wrap-anywhere">{says && <span className="block py-1.5">{why}{!isOn(at) && pc.seen !== null && ` · ${words.lastSeen(clock(pc.seen))}`}</span>}</p>
    {says && !isOn(at) && <Helps pc={at} />}
  </div></div>;
}

/** In place of a pane of `pc` that is not to be seen. A runtime that does not answer has not said that it is closed. */
export function None({ pcs, pc }: { pcs: readonly PcView[]; pc: PcView }) {
  const { why, at } = troubleAt(pcs, pc);
  return <>{why || (pc.connection === "live" && !pcOf(pc)?.reads ? t.gone : t.connection.connecting)} <Helps pc={at} /></>;
}

/** In place of the terminal of a pane that herdr could not bring back. */
export function Unrestored({ pane: { unrestored: why = "", folder } }: { pane: Pane }) {
  return <div role="status" className="m-auto flex max-w-110 flex-col gap-2 p-8 text-center text-dim">
    <p className="text-text">{words.unrestored}</p>
    {/* herdr says it in English; most often a folder is gone, as of a worktree that was deleted, which Linux says behind its name */}
    <p className="wrap-anywhere">{/^Saved directory/.test(why) ? words.folderGone(folder.replace(/ \(deleted\)$/, "")) : why}</p>
  </div>;
}

/** At the foot of the list: why the rows may not be what the PC the page came from shows now. It stands over what is left of the allowances, where it comes and goes without moving a row. */
export function Connection({ pc }: { pc: PcView }) {
  const { connection, brief, seen } = pc, last = connection === "lost" && !brief && seen !== null && words.lastSeen(clock(seen)), said = [troubleOf(pc), last].filter(Boolean).join(" · ");
  return <div className="connection absolute inset-0 z-1 flex items-center bg-chrome pl-1.5 text-xs/tight text-notice not-has-[span]:hidden"><p role="status" className="min-w-0 flex-1">{said && <span className="line-clamp-2" title={said}>{said}</span>}</p>
    {!isOn(pc) && <Helps pc={pc} look={`${BUTTON} text-dim aria-disabled:opacity-50`} sign />}</div>;
}

/** This device reaches it by itself, and what keeps it away is no matter of the others. */
const isAlone = ({ address, connection, cause }: PcView): boolean => isReached(address) && (connection === "signed_out" || (connection === "lost" && cause !== undefined && cause !== "relay"));

/** The pane of the PC `id` that somebody had open last in the old client, on this device. */
function lastOpen(id: string): string | undefined {
  const kept = saved("ovis:last-viewed-pane");
  return Array.isArray(kept) ? kept.find((entry): entry is [string, string] => Array.isArray(entry) && entry[0] === `pc:${id}:${id}` && typeof entry[1] === "string")?.[1] : undefined;
}

const ITSELF = /^(?:localhost$|127\.|\[::1\]$)/;
/** The way to a PC whose Ovis is too old for these screens: its own page, at the address that somebody typed for it, or in words where it has none that opens in this browser. An app brings the earlier screens along (`earlier`). `opens`: what that page is to show, as its address has it. */
export function Older({ pc: { id, address }, earlier = today(address), opens }: { pc: PcView; earlier?: string; opens?: URLSearchParams }) {
  const look = "flex-none py-1 text-accent touch:py-3", [at, setAt] = useState<string | null>();
  // asked for only where such a PC is shown: an address goes to nobody else, and stays on no disk
  useEffect(() => {
    if (!SERVED) return;
    let over = false;
    void fetch("/api/machines").then(async (answer) => answer.ok ? (await answer.json() as { machines: { id: string; kind: string; address?: string }[] }).machines.find((one) => one.id === id && one.kind === "address")?.address ?? null : null)
      .catch((error: unknown) => { console.warn(error); return null; }).then((found) => { if (!over) setAt(found); });
    return () => { over = true; };
  }, [id]);
  if (!SERVED) return <a {...use("pc_old_page")} className={look} href={earlier}>{t.openInOld}</a>;
  // one of the PC itself leads elsewhere on any other device
  if (at === undefined) return null;
  return at && (!ITSELF.test(new URL(at).hostname) || ITSELF.test(location.hostname)) ? <a {...use("pc_old_page")} className={look} href={opens ? new URL(`/?${opens}`, at).href : at} target="_blank" rel="noreferrer">{words.opensItself}</a> : <span>{words.opensThere}</span>;
}

/** Those whose update was begun from this page without a press: each once, whatever came of it. */
const begun = new Set<string>();

/** Below the name of another PC: why its rows may not be what it shows now, and what can be done about it from here. */
export function Whereabouts({ pc, away: isAway, watch }: { pc: PcView; away: boolean; /** This device may only look. */ watch: boolean }) {
  const { id, connection, seen, update, brings, renew } = pc, away = isAway || isAlone(pc);
  const [asked, setAsked] = useState<"asks" | "refused" | null>(null);
  useEffect(() => { setAsked(null); }, [update]);
  const ask = async (pressed: boolean): Promise<void> => {
    setAsked("asks");
    const taken = await (renew ? renew() : fetch(`/api/machines/${encodeURIComponent(id!)}/update`, { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1" } }).then(({ ok }) => ok, () => null));
    // nobody is told that a try they did not make was refused: another window may have begun it, or this device may not. One that did not get there is told
    if (!taken) setAsked(pressed || taken === null ? "refused" : null);
  };
  // whoever has it before them wants to see it. One this device reaches by itself is looked after on the way there (apps/web/bridge/renewal.ts)
  const begins = away && connection === "update" && !watch && !renew && update === "offered" && brings === true;
  useEffect(() => {
    if (!begins || begun.has(id!)) return;
    begun.add(id!);
    void ask(false);
  }, [begins, id]);
  const why = !away ? isOn(pc) && troubleOf(pc) : connection === "update" && (update === "failed" || asked === "refused") ? words.notUpdated : troubleOf(pc);
  const old = away && connection === "update";
  return <div role="status" className={`flex flex-wrap items-center gap-x-2 gap-y-1 pr-2 pb-1 pl-8 text-dim empty:hidden ${SMALL}`}>
    {why && <p className={old ? "w-full" : "min-w-0 flex-1"}>{why}{away && (connection === "lost" || connection === "off") && seen !== null && ` · ${words.lastSeen(clock(seen))}`}</p>}
    {away && !pc.cut && <Helps pc={pc} />}
    {old && !watch && update && update !== "runs" && <button type="button" {...use("pc_update")} aria-disabled={asked === "asks"} className="min-h-7 flex-none rounded-md border border-line-strong px-2 font-medium text-strong hover:bg-hover aria-disabled:opacity-50 touch:min-h-11" onClick={() => { if (asked !== "asks") void ask(true); }}>{t.updateOvis}</button>}
    {/* it shows that PC still, with what somebody had open there last */ old && <Older pc={pc} earlier={today(pc.address, lastOpen(id!))} />}
  </div>;
}
