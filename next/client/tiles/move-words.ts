import { language } from "../words.ts";

/** The words in the light where a program really moves, and of what became of it. They come with the first that is drawn. */
const en = {
  at: { left: (name: string) => `Left of ${name}`, right: (name: string) => `Right of ${name}`, up: (name: string) => `Above ${name}`, down: (name: string) => `Under ${name}` },
  into: (name: string) => `Right of ${name}, in this tab`, trades: (name: string) => `Change places with ${name}`,
  ownTab: "A tab of its own", ownTabIn: (space: string) => `A tab of its own in ${space}`,
  everywhere: "Moves on all your devices", keepsIn: (folder: string) => `It keeps working in ${folder}`,
  empties: (space: string) => `${space} has nothing else in it and leaves the list. Its folder stays.`,
  staysOnPc: "A running program stays on its PC", fixed: "The Herdr app arranges this tab", small: "No room here",
  isIn: (name: string, space: string) => `${name} is in ${space} now`, moved: (name: string) => `${name} was moved`,
  undo: "Undo", there: "Go there", dismiss: "Dismiss",
};
export type MoveWords = typeof en;
const ko: MoveWords = {
  at: { left: (name) => `${name} 왼쪽으로 옮기기`, right: (name) => `${name} 오른쪽으로 옮기기`, up: (name) => `${name} 위로 옮기기`, down: (name) => `${name} 아래로 옮기기` },
  into: (name) => `이 탭의 ${name} 오른쪽으로 옮기기`, trades: (name) => `${name} 자리와 바꾸기`,
  ownTab: "따로 탭으로 만들기", ownTabIn: (space) => `${space}의 새 탭으로 옮기기`,
  everywhere: "모든 기기에서 옮겨져요", keepsIn: (folder) => `작업은 계속 ${folder} 폴더에서 해요`,
  empties: (space) => `${space}에 남는 것이 없어 목록에서 사라져요. 폴더는 그대로예요.`,
  staysOnPc: "실행 중인 프로그램은 다른 PC로 옮길 수 없어요", fixed: "이 탭의 배치는 Herdr 앱이 정해요", small: "여기는 자리가 좁아요",
  isIn: (name, space) => `${name} · 이제 ${space}에 있어요`, moved: (name) => `${name} 옮김`,
  undo: "되돌리기", there: "거기로 가기", dismiss: "닫기",
};
const ja: MoveWords = {
  at: { left: (name) => `${name} の左に移動`, right: (name) => `${name} の右に移動`, up: (name) => `${name} の上に移動`, down: (name) => `${name} の下に移動` },
  into: (name) => `このタブの ${name} の右に移動`, trades: (name) => `${name} と場所を入れ替え`,
  ownTab: "独立したタブにする", ownTabIn: (space) => `${space} の新しいタブに移動`,
  everywhere: "すべてのデバイスで移動します", keepsIn: (folder) => `作業フォルダーは ${folder} のままです`,
  empties: (space) => `${space} は空になり、一覧から消えます。フォルダーは残ります。`,
  staysOnPc: "実行中のプログラムは別の PC に移動できません", fixed: "このタブの配置は Herdr アプリが決めます", small: "ここには十分な広さがありません",
  isIn: (name, space) => `${name} は ${space} に移動しました`, moved: (name) => `${name} を移動しました`,
  undo: "元に戻す", there: "そこへ移動", dismiss: "閉じる",
};
const zh: MoveWords = {
  at: { left: (name) => `移到 ${name} 左侧`, right: (name) => `移到 ${name} 右侧`, up: (name) => `移到 ${name} 上方`, down: (name) => `移到 ${name} 下方` },
  into: (name) => `移到此标签页中 ${name} 右侧`, trades: (name) => `与 ${name} 交换位置`,
  ownTab: "单独成为标签页", ownTabIn: (space) => `移到 ${space} 的新标签页`,
  everywhere: "所有设备上都会移动", keepsIn: (folder) => `仍在 ${folder} 文件夹中工作`,
  empties: (space) => `${space} 将变空并从列表中消失，文件夹会保留。`,
  staysOnPc: "正在运行的程序无法移到其他电脑", fixed: "此标签页由 Herdr 应用排列", small: "这里空间不足",
  isIn: (name, space) => `${name} 现在位于 ${space}`, moved: (name) => `已移动 ${name}`,
  undo: "撤销", there: "前往", dismiss: "关闭",
};
export const words: MoveWords = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;
