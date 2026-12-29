import type { Words } from "./words.ts";

export const zh: Words = {
  at: { left: (name) => `在 ${name} 左侧显示`, right: (name) => `在 ${name} 右侧显示`, up: (name) => `在 ${name} 上方显示`, down: (name) => `在 ${name} 下方显示` },
  inPlaceOf: (name) => `在 ${name} 的位置显示`, trades: (name) => `与 ${name} 交换位置`,
  onlyShown: "只在此屏幕显示，", staysIn: (where) => `仍留在 ${where}`, tabStays: "标签页保持不变",
  full: "已显示三个。放到其中一个上即可替换它。", small: "这里空间不够",
  takeAway: "移开", fromHere: "从这里移开",
};
