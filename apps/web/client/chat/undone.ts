import type { Receipt } from "../../../../packages/wire/v1.ts";
import { language } from "../words.ts";

const WORDS = {
  en: { failed: "Not done. Try again.", question: "Not done: a question waits for an answer.", draft: "Not done: somebody's words stand in the terminal's input line.", no_input: "Not done: the terminal shows another view.", unclear: "Not sure that was done. Look at the terminal." },
  ja: { failed: "実行できませんでした。もう一度お試しください。", question: "実行できませんでした。回答待ちの質問があります。", draft: "実行できませんでした。ターミナルの入力行に書きかけの文があります。", no_input: "実行できませんでした。ターミナルに別の画面が表示されています。", unclear: "実行されたか確認できませんでした。ターミナルを見てください。" },
  zh: { failed: "未执行。请重试。", question: "未执行：有问题在等待回答。", draft: "未执行：终端输入行里有未发送的文字。", no_input: "未执行：终端正显示其他画面。", unclear: "无法确定是否已执行。请查看终端。" },
  ko: { failed: "하지 못했어요. 다시 눌러 주세요.", question: "하지 못했어요. 답을 기다리는 질문이 있어요.", draft: "하지 못했어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "하지 못했어요. 터미널에 다른 화면이 열려 있어요.", unclear: "됐는지 확인하지 못했어요. 터미널을 확인하세요." },
}[language];

/** What is known of a press whose answer was lost on the way. */
export const LOST: Receipt = { request: "", result: "unclear" };
/** Why nothing came of a press, by what the PC said of it; null where it was not reached. */
export function undone(receipt: Receipt | null): string {
  const why = receipt?.result === "refused" ? receipt.why : receipt?.result === "unclear" ? "unclear" : "failed";
  return why === "question" || why === "draft" || why === "no_input" || why === "unclear" ? WORDS[why] : WORDS.failed;
}
