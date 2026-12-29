import type { Words } from "./words.ts";

export const ja: Words = {
  at: { left: (name) => `${name} の左に表示`, right: (name) => `${name} の右に表示`, up: (name) => `${name} の上に表示`, down: (name) => `${name} の下に表示` },
  inPlaceOf: (name) => `${name} の場所に表示`, trades: (name) => `${name} と場所を入れ替え`,
  onlyShown: "この画面に表示するだけです。", staysIn: (where) => `${where} にそのまま残ります`, tabStays: "タブはそのまま残ります",
  full: "すでに 3 つ表示しています。どれかの上で放すと、その場所に表示します。", small: "ここには場所が足りません",
  takeAway: "外す", fromHere: "ここから外す",
};
