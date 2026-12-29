import { language } from "../client/words.ts";
import { carriesReturn, handOverReturn } from "./lib/account/ownWindow.ts";

/** In a tab of its own, where a sign-in that a window of this PC began comes back to (lib/account/ownWindow.ts). It gives that window what came, and goes. */

/** How long the window has to take it before it is said to be gone. */
const TAKES_MS = 5_000;
const WORDS = {
  en: { finishing: "Finishing the sign-in in the Ovis tab that started it…", taken: "Signed in. Close this tab and go back to Ovis.", gone: "The Ovis tab that started this sign-in is gone. Close this tab and sign in again there.", nothing: "Nothing to finish here. Close this tab and go back to Ovis." },
  ko: { finishing: "로그인을 시작한 Ovis 탭에서 마무리하는 중…", taken: "로그인했습니다. 이 탭을 닫고 Ovis로 돌아가세요.", gone: "이 로그인을 시작한 Ovis 탭이 없습니다. 이 탭을 닫고 그 탭에서 다시 로그인하세요.", nothing: "여기서 마칠 로그인이 없습니다. 이 탭을 닫고 Ovis로 돌아가세요." },
  ja: { finishing: "サインインを始めた Ovis のタブで仕上げています…", taken: "サインインしました。このタブを閉じて Ovis に戻ってください。", gone: "このサインインを始めた Ovis のタブが見つかりません。このタブを閉じて、そちらでもう一度サインインしてください。", nothing: "ここで仕上げるサインインはありません。このタブを閉じて Ovis に戻ってください。" },
  zh: { finishing: "正在发起登录的 Ovis 标签页中完成登录…", taken: "已登录。请关闭此标签页并返回 Ovis。", gone: "发起此登录的 Ovis 标签页已不在。请关闭此标签页，在那里重新登录。", nothing: "这里没有要完成的登录。请关闭此标签页并返回 Ovis。" },
}[language];

/** `params`: what stood behind the ? of the address. */
export function giveBack(params: string): void {
  document.documentElement.lang = language;
  const line = document.createElement("p");
  line.className = "p-8 text-center text-dim";
  line.setAttribute("role", "status");
  document.getElementById("root")!.replaceChildren(line);
  if (!carriesReturn(params)) { line.textContent = WORDS.nothing; return; }
  line.textContent = WORDS.finishing;
  const late = setTimeout(() => { line.textContent = WORDS.gone; }, TAKES_MS);
  handOverReturn(params, () => { clearTimeout(late); line.textContent = WORDS.taken; window.close(); });
}
