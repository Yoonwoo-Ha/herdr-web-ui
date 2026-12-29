import { language } from "./words.ts";

const WORDS = {
  en: { link: "Link copied", path: "Path copied", text: "Copied", not: "Not copied: the browser did not allow it", unread: "Not copied: too long, or in a part of another site", long: "Too long to paste", prefix: "herdr prefix: press a key" },
  ja: { link: "リンクをコピーしました", path: "パスをコピーしました", text: "コピーしました", not: "コピーできませんでした。ブラウザーが許可していません。", unread: "コピーできませんでした。長すぎるか、別のサイトの部分です。", long: "長すぎて貼り付けられません", prefix: "herdr プレフィックス: キーを押してください" },
  zh: { link: "已复制链接", path: "已复制路径", text: "已复制", not: "未复制：浏览器不允许", unread: "未复制：内容过长，或属于其他网站的部分", long: "内容过长，无法粘贴", prefix: "herdr 前缀键：请按一个键" },
  ko: { link: "링크를 복사했어요", path: "경로를 복사했어요", text: "복사했어요", not: "복사하지 못했어요. 브라우저가 막았어요.", unread: "복사하지 못했어요. 너무 길거나 다른 사이트에 속한 부분이에요.", long: "너무 길어서 붙여 넣지 못했어요.", prefix: "herdr 접두키: 키를 누르세요" },
}[language];
const STANDS_MS = 2_500;

let held: keyof typeof WORDS | undefined, line: HTMLElement | undefined, timer: ReturnType<typeof setTimeout>, hidden: HTMLElement | undefined, over: AbortController | undefined;

/** On a phone what is told takes the place of the title of the page for that moment, as over it neither could be read. */
function standIn(said: HTMLElement): void {
  giveBack(said);
  // one that lies under another page, or is only for a screen reader, is not what somebody sees there
  hidden = matchMedia("(max-width: 768px)").matches ? [...document.querySelectorAll<HTMLElement>("[data-title]")].findLast((one) => one.getClientRects().length > 0 && getComputedStyle(one).visibility === "visible") : undefined;
  if (!hidden) return;
  const { top, left, width, height } = hidden.getBoundingClientRect();
  Object.assign(said.style, { inset: `${top + height / 2}px auto auto ${left}px`, margin: "0", translate: "0 -50%", maxWidth: `max(${width}px, 12rem)` });
  hidden.style.visibility = "hidden";
}
function giveBack(said: HTMLElement): void {
  if (hidden) hidden.style.visibility = "";
  hidden = undefined;
  Object.assign(said.style, { inset: "", margin: "", translate: "", maxWidth: "" });
}

/** Says it over whatever is open, for a moment. The line stands there without a word before: a screen reader reads what is said in it, and not what comes with it. */
export function tell(what: keyof typeof WORDS, /** Until `unsay`, or something else is said. */ stays = false): void {
  // a dialog that opens hides what is behind it from a screen reader, but nothing that says so of itself
  line ??= document.body.appendChild(Object.assign(document.createElement("p"), { role: "status", ariaLive: "polite", className: "pointer-events-none fixed inset-x-0 top-[calc(var(--top)+.375rem)] z-50 mx-auto w-max max-w-[90%] rounded-full border border-hair-strong bg-raised px-3 py-1.5 text-sm shadow-card empty:opacity-0" }));
  const said = line, moved = (): void => standIn(said);
  held = stays ? what : undefined;
  clearTimeout(timer);
  said.textContent = "";
  timer = setTimeout(() => {
    standIn(said);
    said.textContent = WORDS[what];
    // a phone may be turned or unfolded meanwhile
    over?.abort();
    over = new AbortController();
    addEventListener("resize", moved, { signal: over.signal });
    if (!stays) timer = setTimeout(leave, STANDS_MS);
  }, 50);
}
function leave(): void {
  clearTimeout(timer);
  over?.abort();
  held = undefined;
  if (line) { line.textContent = ""; giveBack(line); }
}
/** That is over, where it is still what is said. */
export function unsay(what: keyof typeof WORDS): void { if (held === what) leave(); }
