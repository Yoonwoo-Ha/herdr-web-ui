import { language } from "./words.ts";

const WORDS = {
  en: {
    left: (n: number) => n === 1 ? "A message from the earlier screens may not have arrived. " : `${n} messages from the earlier screens may not have arrived. `, look: "Look there",
    gone: "What you had not sent before the terminals were restarted is kept in the earlier screens: “Recover unsent text” in the menu of a pane.",
    gonePc: "A message to a PC that is no longer in the list was not sent. It is kept in the earlier screens: “Recover unsent text” in the menu of a pane.",
    gonePcUnsure: "A message to a PC that is no longer in the list may already have arrived. A copy of its text is kept in the earlier screens: “Recover unsent text” in the menu of a pane.",
    gonePcMixed: "Messages to a PC that is no longer in the list stopped trying; one may already have arrived. Their text is kept in the earlier screens: “Recover unsent text” in the menu of a pane.",
    gonePcFiles: " Attached files are kept only by name.", close: "Dismiss",
  },
  ja: {
    left: (n: number) => `以前の画面から送ったメッセージ ${n} 件が、届いていない可能性があります。 `, look: "そちらで見る",
    gone: "ターミナルが再起動する前に送っていなかったテキストは、以前の画面に残っています。ペインのメニューの「未送信のテキストを復元」から取り戻せます。",
    gonePc: "一覧にない PC へのメッセージは送信されませんでした。以前の画面で、ペインのメニューの「未送信のテキストを復元」から取り戻せます。",
    gonePcUnsure: "一覧にない PC へのメッセージは、すでに届いている可能性があります。テキストの控えは以前の画面にあり、ペインのメニューの「未送信のテキストを復元」から取り戻せます。",
    gonePcMixed: "一覧にない PC へのメッセージの送信を中止しました。一部はすでに届いている可能性があります。テキストは以前の画面にあり、ペインのメニューの「未送信のテキストを復元」から取り戻せます。",
    gonePcFiles: "添付ファイルは名前だけが残っています。", close: "閉じる",
  },
  zh: {
    left: (n: number) => `从旧版界面发送的 ${n} 条消息可能没有送达。 `, look: "去那里查看",
    gone: "终端重启前你尚未发送的文本保存在旧版界面中：可在窗格菜单的“恢复未发送的文本”中找回。",
    gonePc: "发往一台已不在列表中的电脑的消息没有发送。它保存在旧版界面中：可在窗格菜单的“恢复未发送的文本”中找回。",
    gonePcUnsure: "发往一台已不在列表中的电脑的消息可能已经送达。文本副本保存在旧版界面中：可在窗格菜单的“恢复未发送的文本”中找回。",
    gonePcMixed: "发往一台已不在列表中的电脑的消息已停止发送，其中可能有些已经送达。文本保存在旧版界面中：可在窗格菜单的“恢复未发送的文本”中找回。",
    gonePcFiles: "附件只保留了文件名。", close: "关闭",
  },
  ko: {
    left: (n: number) => `이전 화면에서 보낸 메시지 ${n}개가 도착했는지 알 수 없어요. `, look: "거기서 보기",
    gone: "터미널이 다시 시작되기 전에 보내지 않은 글은 이전 화면에 있어요. 패널 메뉴의 ‘보내지 않은 글 복구’에서 되찾을 수 있어요.",
    gonePc: "목록에 없는 PC로 보내려던 메시지를 보내지 않았어요. 이전 화면의 패널 메뉴 ‘보내지 않은 글 복구’에서 되찾을 수 있어요.",
    gonePcUnsure: "목록에 없는 PC로 보낸 메시지가 이미 도착했을 수도 있어요. 글 사본은 이전 화면의 패널 메뉴 ‘보내지 않은 글 복구’에 있어요.",
    gonePcMixed: "목록에 없는 PC로 보낸 메시지의 전송을 멈췄어요. 일부는 이미 도착했을 수도 있어요. 글은 이전 화면의 패널 메뉴 ‘보내지 않은 글 복구’에 있어요.",
    gonePcFiles: " 첨부 파일은 이름만 남아 있어요.", close: "닫기",
  },
}[language];

const goneText = (kind: string): string => {
  if (kind === "restarted") return WORDS.gone;
  const base = kind.includes("u") ? (kind.includes("s") ? WORDS.gonePcMixed : WORDS.gonePcUnsure) : WORDS.gonePc;
  return kind.includes("f") ? base + WORDS.gonePcFiles : base;
};

/** Says that messages wait in the old client. Only that one knows what became of them, and sends none of them twice. */
export const Left = ({ many, href }: { many: number; href: string }) =>
  <p className="px-3 pb-2 text-xs text-notice">{WORDS.left(many)}<a className="relative text-accent touch:before:absolute touch:before:-inset-x-1 touch:before:-inset-y-3" href={href}>{WORDS.look}</a></p>;

/** Says where the words went that were written for terminals of an earlier run or a PC no longer in the list. */
export const Gone = ({ kind = "restarted", href, close }: { kind?: string; href: string; close: () => void }) =>
  <div role="status" className="flex flex-none flex-wrap items-center gap-x-1 border-b border-hair bg-panel px-3 py-1.5 text-sm text-text">
    <span className="min-w-0 flex-1 basis-60">{goneText(kind)}</span>
    <a className="flex min-h-8 items-center px-2 text-accent touch:min-h-11" href={href}>{WORDS.look}</a>
    <button type="button" className="min-h-8 px-2 text-dim touch:min-h-11" onClick={close}>{WORDS.close}</button>
  </div>;
