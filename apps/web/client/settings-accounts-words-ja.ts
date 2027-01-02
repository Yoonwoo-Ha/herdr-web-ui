import type { Words } from "./settings-accounts-words.ts";

export const ja: Words = {
  which: "表示するエージェント", accounts: "アカウント", signedIn: "サインイン済み", expired: "期限切れ", failed: "失敗", ofHub: "ハブ", loading: "読み込み中…", unlisted: "この PC のアカウントを読み取れませんでした。", tryAgain: "再試行", changed: "その間に変更されたため、何も削除していません。現在の状態はこのとおりです。", limitsOff: "プランの使用量を表示している間、ここに一覧が表示されます。",
  hidden: "使用量に表示しない", showOf: (name) => `使用量に ${name} を表示`, upOf: (name) => `${name} を上へ移動`, downOf: (name) => `${name} を下へ移動`,
  removeOf: (name) => `${name} を削除`, removeTitle: (name) => `${name} を削除しますか？`, remove: "削除",
  removeBody: "このアカウントを Ovis から削除しますか？CLI のサインインと認証情報はこの PC に残り、「Ovis から削除済み」の「復元」で戻せます。",
  removed: "Ovis から削除済み", restore: "復元", restoreOf: (name) => `${name} を復元`,
  others: "その他のアカウント", add: "アカウントを追加", addHelp: "この PC に Claude または Codex の別のアカウントを追加します。ほかのプログラムは、ターミナルでそれぞれのコマンドからサインインすると、ここに表示されます。",
  provider: "プロバイダー", name: "アカウント名", nameRule: "英小文字、数字、ハイフン", showsHere: "サインインページと、そこで求められるコードはこのブラウザーに表示されます。", start: "サインインを開始",
  hub: "ハブ", hubHelp: "CLIProxyAPI からアカウントを取り込む", connected: "接続済み", check: "ハブの接続を確認してください", hubUnread: "この PC のハブを読み取れませんでした。", keyUnsure: "PC から応答がなく、新しいキーが保存されたか分かりません。キーを入力してもう一度接続してください。", edit: "編集", connect: "接続", connecting: "接続中…",
  hubSign: { method: "サインイン方法を選択", onPc: "この PC", through: "ハブ経由", hubFirst: "先にハブを接続してください", waits: "サインインを待機中…", again: "サインインを再度開く", elsewhere: "別のデバイスの場合は、移動先のアドレスを貼り付けてください。", submit: "送信", slow: "サインインがタイムアウトしました。再試行してください。" },
  hubTitle: "ハブを接続", keyStays: "キーはこの PC にのみ保存されます。", url: "ハブの URL", key: "管理キー", keepsKey: "空欄なら保存済みのキーを使用",
  hubRemove: "ハブを削除", hubRemoveTitle: "ハブを削除しますか？", hubRemoveBody: (url) => `${url} のアカウントがこの一覧から消えます。ハブ自体は変わりません。`,
};
