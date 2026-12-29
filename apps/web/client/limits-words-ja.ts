import type { Words } from "./limits-words.ts";

export const ja: Words = {
  usage: "サブスクリプション使用量", counted: (percent, count) => count === "left" ? `残り ${percent}` : percent, spans: { session: "セッション", day: "日次", week: "週次", month: "月次", other: "その他の上限" },
  counts: { left: "残量", used: "使用量" }, readAgain: "更新", sortAccounts: "アカウントの並び順", sorts: { manual: "保存順", remaining: "残量が多い順", used: "使用量が多い順" }, readFrom: "使用量の取得元 PC",
  allPcs: "すべての PC", noAccounts: "まだアカウントがありません。", resetsIn: (time) => `${time}後にリセット`, resetSince: "前回の読み取り後にリセット済み", modelLimits: "モデル別上限", noLimits: "上限の報告なし",
  extraUse: "使用クレジット", credits: "クレジット", creditsLeft: (n) => `${n} クレジット`, available: "利用可能", unlimited: "無制限", spent: (sum) => `${sum} 使用済み`,
  readOn: (pc, when) => `${pc} で読み取り、${when}`, hubAccount: "ハブのアカウント", againIn: (time) => `${time}後に再開`, slowDownIn: (time) => `問い合わせが多すぎたため、${time}後に読み直します。`,
  usageProblem: { signed_out: (name) => `サインインの有効期限が切れました。${name} を開いて更新してください。`, locked: () => "このサインイン情報を保存したキーチェーンをサーバーが開けません。", failed: (name) => `${name} の使用量を読み取れませんでした。`,
    slow_down: () => "問い合わせが多すぎたため、しばらくして読み直します。", down: (name) => `${name} が混雑しているか停止しています。しばらくしてからもう一度お試しください。`, timeout: (name) => `${name} からの応答がタイムアウトしました。`,
    offline: (name) => `この PC から ${name} に接続できませんでした。`, unreadable: (name) => `${name} から Ovis が読み取れない応答が返りました。`,
    resting: () => "上限に達したため休止中", hub_signed_out: () => "ハブでもう一度サインインしてください。", hub_refused: () => "ハブがキーを拒否しました。", hub_down: () => "ハブに接続できませんでした。", hub: () => "ハブがこのアカウントを読み取れませんでした。" },
  parts: { "Cursor models": "Cursor モデル", "Other models": "その他のモデル" }, spare: "上限のリセット", spareLeft: (n) => `残り ${n} 回`, endsIn: (time) => `${time}後に期限切れ`, signInOver: "サインインの有効期限が切れました。", signInAgain: "もう一度サインイン",
  signInAgainTo: (name) => `${name} にもう一度サインイン`, signInTo: (name) => `${name} にサインイン`, signInStarts: "この PC でサインインを開始しています…",
  signInPage: (name) => `${name} がサインインページを表示するのを待っています…`, openAndSignIn: "サインインページを開いてサインインしてください。", openSignInPage: "サインインページを開く", enterCode: "そのページにこのワンタイムコードを入力してください:",
  copyCode: "コードをコピー", waitsForPage: "ページでの承認を待っています…", pasteCode: "ページに表示されたコードを貼り付けてください", sendCode: "コードを送信", codeFailed: "コードを送信できませんでした",
  codeAgain: "コードをもう一度求められました。再度貼り付けてください。", signInEnds: "サインインを完了しています…", signedIn: (account) => account ? `${account} でサインインしました。` : "サインインしました。",
  notSignedIn: "サインインせずに終了しました。もう一度試すか、ターミナルからサインインしてください。", signInFailed: "アカウントのサインインを開始できませんでした",
  signInLost: "サインインの進行を確認できません。「ターミナルを開く」を選んで、そこで試してください。", signInSlow: "サインインに時間がかかっています。「ターミナルを開く」を選んで、そこで試してください。",
  onlyInTerminal: "このバージョンはターミナルでのみサインインできます。ターミナルを開いて完了してください。", inTerminal: "ターミナルを開く", finish: "完了",
};
