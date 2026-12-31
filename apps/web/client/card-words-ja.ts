import { OWN_CHROME } from "../../../packages/wire/v1-first.ts";
import type { Words } from "./card-words.ts";

export const ja: Words = {
  recommended: "推奨", planReady: "コーディングを始めますか？", mendPlan: "直してほしい点を書く", grants: { once: "今回のみ", always: "今後も許可", deny: "拒否" }, orOwnWords: "または回答を直接入力", inPlaceOf: (words) => `「${words}」の代わりに`,
  wholeQuestion: "質問の全文", answerInTerminal: "Ovis が読み取れない質問です。ターミナルで回答してください。", unreadable: "Ovis が読み取れない質問です。", ownWords: "自分の言葉で回答", submit: "回答を送信", skip: "質問をスキップ", sendsAll: "これらの回答を送信しますか？", away: "質問はターミナルの見えない位置にあります。", bringBack: "質問を表示", endsAt: (time) => `回答がなければ、${time} に自動で拒否されます。`, kept: "最後の質問に答えると、まとめて送信されます。", notBack: "前の質問に戻れませんでした。ターミナルを確認してください。",
  waitsForConnection: "接続がありません。15 分以内につながれば送信します。", answerUnclear: "入力しましたが、受け付けられたか確認できません。ターミナルを確認してください。",
  answerExpired: "15 分間接続がなかったため、この回答は破棄しました。質問がまだ残っていれば、もう一度回答してください。", answerRefused: "回答できませんでした。何も入力していません。",
  messageWaits: "接続がありません。つながりしだい送信します。", messageWaitsBriefly: "接続がありません。つながりしだい送信します。10 分たつと送信をやめます。", messageKept: "保留しています。「送信」を押すと送信します。", messageKeptBefore: "再起動の前に保留したメッセージです。別のターミナルになっている可能性があります。編集して確認してから送信してください。", messageExpired: "10 分間接続がなかったため、このメッセージは送信しませんでした。", messageHeld: "前のメッセージが終わらなかったため、送信していません。", messageExpiredUnsure: "10 分間応答がありません。すでに届いている可能性があります。ターミナルを確認してください。", messageUnsure: "PC から応答がありません。すでに届いている可能性があります。もう一度確認しています。", messageUnclear: "入力しましたが、受け付けられたか確認できません。ターミナルを確認してください。", messageMissing: "会話に記録されていません。エージェントがエラーを出した場合はターミナルにあります。",
  mayI: { Bash: "このコマンドを実行しますか？", Read: "このファイルを読みますか？", Edit: "このファイルを変更しますか？", Write: "このファイルを書き込みますか？", NotebookEdit: "このノートブックを変更しますか？", WebFetch: "このウェブページを読みますか？", WebSearch: "これをウェブで検索しますか？", mcp__ovis__hand_on: "この作業を別のエージェントに任せますか？", [OWN_CHROME]: "自分の Chrome でこのページを開きますか？" }, ownChrome: (pc, anew) => `${pc} の Chrome でサインイン済みの状態のまま使います。${anew ? "どの会話か Ovis には分からないため、エージェントの次のターンでまた聞きます。" : "この会話ではもう聞きません。"}設定でいつでも取り消せます。`, mayUse: (tool) => `${tool} を使いますか？`, unheard: "コリーに届いたかどうか、まだ分かりません。", unwritten: "会話に記録されていません。コリーがその前に終了した可能性があります。",
  news: "ほかのペインからのお知らせ", yes: "はい", always: "はい、常に許可", seesTabs: "自分の Chrome で開いているタブを見てもよいですか？", no: "いいえ", view: "表示", others: (n) => `ほか ${n} 件`,
  ours: {
    text: { " for this session": "（このセッションのみ）", Model: "モデル", "Thinking level": "思考レベル" }, about: { "Now: ": "現在：" },
    detail: { "It may read them for as long as it runs": "実行中はいつでも読み取れます", "Shows first what that allows": "許可される内容を先に表示します", " It may allow more than you see here. Answer it in the terminal.": " ここに表示されていないものも許可する場合があります。ターミナルで回答してください。" },
    label: { "Show all choices": "すべての選択肢を表示", "Allow once": "今回のみ許可", "Allow for this session": "このセッションで許可", "Allow for this project": "このプロジェクトで許可", "Always allow": "常に許可" },
  },
};
