import { language } from "../words.ts";
import { ja } from "./words-ja.ts";
import { zh } from "./words-zh.ts";

/** The words in the light where something would go, and of what is only shown. */
const en = {
  at: { left: (name: string) => `Left of ${name}`, right: (name: string) => `Right of ${name}`, up: (name: string) => `Above ${name}`, down: (name: string) => `Under ${name}` },
  inPlaceOf: (name: string) => `In place of ${name}`, trades: (name: string) => `Change places with ${name}`,
  onlyShown: "Only shown here, ", staysIn: (where: string) => `it stays in ${where}`, tabStays: "its tab stays",
  full: "Three are shown already. Let go on one of them to take its place.", small: "No room here",
  takeAway: "Take away", fromHere: "Take away from here",
};
export type Words = typeof en;
const ko: Words = {
  at: { left: (name) => `${name} 왼쪽에서 보기`, right: (name) => `${name} 오른쪽에서 보기`, up: (name) => `${name} 위에서 보기`, down: (name) => `${name} 아래에서 보기` },
  inPlaceOf: (name) => `${name} 자리에서 보기`, trades: (name) => `${name} 자리와 바꾸기`,
  onlyShown: "이 화면에서만 보여요. ", staysIn: (where) => `${where}에 그대로 있어요`, tabStays: "탭은 그대로 있어요",
  full: "이미 셋이 보여요. 그중 하나 위에 놓으면 그 자리에서 보여요.", small: "여기는 자리가 좁아요",
  takeAway: "치우기", fromHere: "여기서 치우기",
};
export const words: Words = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;
