import { use } from "./used.ts";
import { language, t } from "./words.ts";

const WORDS = {
  en: {
    left: (n: number) => n === 1 ? "A message from the earlier screens may not have arrived. " : `${n} messages from the earlier screens may not have arrived. `,
    gone: "What you had not sent before the terminals were restarted is kept.",
    cut: "The connection was lost as you left a terminal. What you typed there last may not have arrived. It is kept.",
    unkept: "The connection was lost as you left a terminal. What you typed there last may not have arrived. It was not kept, as it may have been a password.",
    gonePc: "A message to a PC that is no longer in the list was not sent. It is kept.",
    gonePcUnsure: "A message to a PC that is no longer in the list may already have arrived. A copy of its text is kept.",
    gonePcMixed: "Messages to a PC that is no longer in the list stopped trying; one may already have arrived. Their text is kept.",
    gonePcFiles: " Attached files are kept only by name.", close: "Dismiss",
  },
  ja: {
    left: (n: number) => `以前の画面から送ったメッセージ ${n} 件が、届いていない可能性があります。 `,
    gone: "ターミナルが再起動する前に送っていなかったテキストは残っています。",
    cut: "ターミナルを離れたときに接続が切れました。最後に入力したテキストは届いていない可能性があります。テキストは残っています。",
    unkept: "ターミナルを離れたときに接続が切れました。最後に入力した内容は届いていない可能性があります。パスワードかもしれないため、残していません。",
    gonePc: "一覧にない PC へのメッセージは送信されませんでした。テキストは残っています。",
    gonePcUnsure: "一覧にない PC へのメッセージは、すでに届いている可能性があります。テキストの控えは残っています。",
    gonePcMixed: "一覧にない PC へのメッセージの送信を中止しました。一部はすでに届いている可能性があります。テキストは残っています。",
    gonePcFiles: "添付ファイルは名前だけが残っています。", close: "閉じる",
  },
  zh: {
    left: (n: number) => `从旧版界面发送的 ${n} 条消息可能没有送达。 `,
    gone: "终端重启前你尚未发送的文本已保留。",
    cut: "你离开终端时连接已断开。最后输入的文本可能没有送达，已为你保留。",
    unkept: "你离开终端时连接已断开。最后输入的内容可能没有送达。它可能是密码，因此没有保留。",
    gonePc: "发往一台已不在列表中的电脑的消息没有发送。文本已保留。",
    gonePcUnsure: "发往一台已不在列表中的电脑的消息可能已经送达。文本副本已保留。",
    gonePcMixed: "发往一台已不在列表中的电脑的消息已停止发送，其中可能有些已经送达。文本已保留。",
    gonePcFiles: "附件只保留了文件名。", close: "关闭",
  },
  ko: {
    left: (n: number) => `이전 화면에서 보낸 메시지 ${n}개가 도착했는지 알 수 없어요. `,
    gone: "터미널이 다시 시작되기 전에 보내지 않은 글은 남아 있어요.",
    cut: "터미널을 떠날 때 연결이 끊겨 있었어요. 거기서 마지막에 친 글이 도착하지 않았을 수 있어요. 글은 남아 있어요.",
    unkept: "터미널을 떠날 때 연결이 끊겨 있었어요. 거기서 마지막에 친 것이 도착하지 않았을 수 있어요. 비밀번호일 수 있어 남기지 않았어요.",
    gonePc: "목록에 없는 PC로 보내려던 메시지를 보내지 않았어요. 글은 남아 있어요.",
    gonePcUnsure: "목록에 없는 PC로 보낸 메시지가 이미 도착했을 수도 있어요. 글 사본은 남아 있어요.",
    gonePcMixed: "목록에 없는 PC로 보낸 메시지의 전송을 멈췄어요. 일부는 이미 도착했을 수도 있어요. 글은 남아 있어요.",
    gonePcFiles: " 첨부 파일은 이름만 남아 있어요.", close: "닫기",
  },
}[language];

const goneText = (kind: string): string => {
  const whys = kind.split(" ").flatMap((why) => why === "restarted" ? [WORDS.gone] : why === "cut" || why === "unkept" ? [WORDS[why]] : []);
  if (whys.length > 0) return whys.join(" ");
  const base = kind.includes("u") ? (kind.includes("s") ? WORDS.gonePcMixed : WORDS.gonePcUnsure) : WORDS.gonePc;
  return kind.includes("f") ? base + WORDS.gonePcFiles : base;
};

/** Says that messages of the old client wait. Nobody knows what became of them, so none is sent again by itself. */
export const Left = ({ many, look }: { many: number; look: () => void }) =>
  <p className="px-3 pb-2 text-xs text-notice">{WORDS.left(many)}<button type="button" {...use("unsent_look")} className="relative text-accent touch:before:absolute touch:before:-inset-x-1 touch:before:-inset-y-3" onClick={look}>{t.recoverUnsent}</button></p>;

/** Says where the words went that were written for terminals of an earlier run or a PC no longer in the list. */
export const Gone = ({ kind = "restarted", look, close }: { kind?: string; look: () => void; close: () => void }) =>
  <div role="status" className="flex flex-none flex-wrap items-center gap-x-1 border-b border-hair bg-panel px-3 py-1.5 text-sm text-text">
    <span className="min-w-0 flex-1 basis-60">{goneText(kind)}</span>
    {kind !== "unkept" && <button type="button" {...use("unsent_look")} className="flex min-h-8 items-center px-2 text-accent touch:min-h-11" onClick={look}>{t.recoverUnsent}</button>}
    <button type="button" className="min-h-8 px-2 text-dim touch:min-h-11" onClick={close}>{WORDS.close}</button>
  </div>;
