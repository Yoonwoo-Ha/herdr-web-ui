import { language } from "./words.ts";

/** What stands in the place of something that could not be drawn. It comes with that. */
const en = { part: "This part could not be shown.", page: "Ovis stopped on a mistake of its own.", reload: "Load again", runs: "Your agents and terminals keep running.", details: "Copy details", copied: "Copied", not: "Could not be copied" };
const ja: typeof en = { part: "この部分を表示できませんでした。", page: "Ovis に問題が起き、画面が停止しました。", reload: "再読み込み", runs: "エージェントとターミナルは動き続けています。", details: "詳細をコピー", copied: "コピーしました", not: "コピーできませんでした" };
const zh: typeof en = { part: "无法显示此部分。", page: "Ovis 自身出错，页面已停止。", reload: "重新加载", runs: "Agent 和终端仍在运行。", details: "复制详细信息", copied: "已复制", not: "未能复制" };
export const broken: typeof en = language === "ko" ? { part: "이 부분을 보여 주지 못했어요.", page: "Ovis에 문제가 생겨 화면이 멈췄어요.", reload: "다시 불러오기", runs: "에이전트와 터미널은 계속 돌고 있어요.", details: "자세한 내용 복사", copied: "복사했어요", not: "복사하지 못했어요" } : language === "ja" ? ja : language === "zh" ? zh : en;
