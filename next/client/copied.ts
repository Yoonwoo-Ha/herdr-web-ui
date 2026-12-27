import { language } from "./words.ts";

const WORDS = {
  en: { link: "Link copied", path: "Path copied", text: "Copied", not: "Not copied: the browser did not allow it", unread: "Not copied: too long, or in a part of another site", long: "Too long to paste" },
  ja: { link: "リンクをコピーしました", path: "パスをコピーしました", text: "コピーしました", not: "コピーできませんでした。ブラウザーが許可していません。", unread: "コピーできませんでした。長すぎるか、別のサイトの部分です。", long: "長すぎて貼り付けられません" },
  zh: { link: "已复制链接", path: "已复制路径", text: "已复制", not: "未复制：浏览器不允许", unread: "未复制：内容过长，或属于其他网站的部分", long: "内容过长，无法粘贴" },
  ko: { link: "링크를 복사했어요", path: "경로를 복사했어요", text: "복사했어요", not: "복사하지 못했어요. 브라우저가 막았어요.", unread: "복사하지 못했어요. 너무 길거나 다른 사이트에 속한 부분이에요.", long: "너무 길어서 붙여 넣지 못했어요." },
}[language];
const STANDS_MS = 2_500;

let line: HTMLElement | undefined, timer: ReturnType<typeof setTimeout>;

/** Says it over whatever is open, for a moment. The line stands there without a word before: a screen reader reads what is said in it, and not what comes with it. */
export function tell(what: keyof typeof WORDS): void {
  // a dialog that opens hides what is behind it from a screen reader, but nothing that says so of itself
  line ??= document.body.appendChild(Object.assign(document.createElement("p"), { role: "status", ariaLive: "polite", className: "pointer-events-none fixed inset-x-0 top-[calc(var(--top)+.375rem)] z-50 mx-auto w-max max-w-[90%] rounded-full border border-hair-strong bg-raised px-3 py-1.5 text-sm shadow-card empty:opacity-0" }));
  const said = line;
  clearTimeout(timer);
  said.textContent = "";
  timer = setTimeout(() => {
    said.textContent = WORDS[what];
    timer = setTimeout(() => { said.textContent = ""; }, STANDS_MS);
  }, 50);
}
