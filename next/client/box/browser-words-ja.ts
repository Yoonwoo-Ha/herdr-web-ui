import type { Words } from "./browser-words.ts";

export const ja: Words = {
  address: "アドレス", addressSuch: "example.com または localhost:5173", pageBack: "前のページ", pageForward: "次のページ", anAgent: "エージェント",
  uses: (agent) => `${agent} が使用中`, used: (agent) => `${agent} が使っていたページ`, takeOver: "引き継ぐ",
  youHave: "自分が使用中", cannotSee: (agent) => `その間 ${agent} はこの画面を見られません`, giveBack: "返す", handDone: "完了",
  youOpened: "自分が開いたページ", handTo: (agent) => `${agent} に任せる`,
  nobodyUses: "今は誰も使っていません", goesOn: (agent) => `チャットで頼むと、${agent} が続けて使います`, useIt: "自分で使う", closePage: "ページを閉じる",
  closeWindow: "ウィンドウを閉じる", backToPage: "ページが開いたウィンドウです。閉じると元のページに戻ります",
  says: (site) => `${site} からのメッセージ`, thisPage: "このページ", yourAnswer: "回答", ok: "OK",
  leavesPage: "このページを離れますか？", mayBeLost: "入力した内容が失われる可能性があります。", stay: "とどまる", leave: "離れる",
  yourChoice: "選択", notListed: (more) => `ほかに ${more} 件あります。リストを閉じ、先頭の文字を入力して選んでください`,
  terminalClosed: "このページを開いたターミナルは閉じています",
  noPage: "まだ開いているページはありません", opensOn: (pc) => `上にアドレスを入力すると、${pc} のブラウザーで開きます。`, showsToo: (agent) => `${agent} が開いたページもここに表示されます。`,
  pageClosed: "このページは閉じています。", onlyWatches: "このデバイスは閲覧のみのため、ページは表示されません。",
  keysGoThere: (key) => `ページ。入力したキーはページに届き、${key} でアドレス欄に移ります`,
  lost: "接続が切れました。再接続中…",
  failed: {
    browser: "その PC でブラウザーを起動できませんでした。Chrome、Edge、Brave のいずれかがインストールされているか確認してください。", full: "その PC で開けるページ数の上限です。先に 1 つ閉じてください。", address: "ウェブページのアドレスではありません。例: example.com",
    gone: "ページは閉じられました。", stuck: "ページが応答しないため、今は何も送っていません。", failed: "うまくいきませんでした。もう一度お試しください。",
  },
};
