import type { Ends } from "./news.ts";
import { language } from "./words.ts";

/** As the earlier screens said it, and as an alert of a PC does (packages/protocol/notify-policy.ts). */
const [ONE, ALL] = {
  en: ["Terminal ended", "All terminals stopped, likely out of memory"],
  ja: ["ターミナルが終了しました", "すべてのターミナルが停止しました(メモリ不足の可能性)"],
  zh: ["终端已结束", "所有终端已停止(可能是内存不足)"],
  ko: ["터미널 종료됨", "모든 터미널이 멈춤 (메모리 부족 추정)"],
}[language] as [string, string];
export const saidOf = ({ pane }: Ends): string => pane ? ONE : ALL;
