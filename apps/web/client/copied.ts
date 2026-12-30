import { say, unsay as end } from "./toast.tsx";
import { language } from "./words.ts";

const WORDS = {
  en: { link: "Link copied", path: "Path copied", text: "Copied", picture: "Image copied", not: "Not copied: the browser did not allow it", unread: "Not copied: too long, or in a part of another site", noPicture: "The image could not be copied", long: "Too long to paste", prefix: "herdr prefix: press a key" },
  ja: { link: "リンクをコピーしました", path: "パスをコピーしました", text: "コピーしました", picture: "画像をコピーしました", not: "コピーできませんでした。ブラウザーが許可していません。", unread: "コピーできませんでした。長すぎるか、別のサイトの部分です。", noPicture: "画像をコピーできませんでした", long: "長すぎて貼り付けられません", prefix: "herdr プレフィックス: キーを押してください" },
  zh: { link: "已复制链接", path: "已复制路径", text: "已复制", picture: "已复制图片", not: "未复制：浏览器不允许", unread: "未复制：内容过长，或属于其他网站的部分", noPicture: "无法复制图片", long: "内容过长，无法粘贴", prefix: "herdr 前缀键：请按一个键" },
  ko: { link: "링크를 복사했어요", path: "경로를 복사했어요", text: "복사했어요", picture: "이미지를 복사했어요", not: "복사하지 못했어요. 브라우저가 막았어요.", unread: "복사하지 못했어요. 너무 길거나 다른 사이트에 속한 부분이에요.", noPicture: "이미지를 복사하지 못했어요", long: "너무 길어서 붙여 넣지 못했어요.", prefix: "herdr 접두키: 키를 누르세요" },
}[language];
type What = keyof typeof WORDS;
const FAILED = new Set<What>(["not", "unread", "noPicture", "long"]);

let held: { what: What; n: number } | undefined;

/** Says what became of a press, for a moment, or with `stays` until `unsay`. */
export function tell(what: What, stays = false): void {
  const n = say(WORDS[what], FAILED.has(what) ? "failed" : what === "prefix" ? "plain" : "done", stays);
  held = stays ? { what, n } : undefined;
}
/** That is over, where it is still what is said. */
export function unsay(what: What): void { if (held?.what === what) { end(held.n); held = undefined; } }
