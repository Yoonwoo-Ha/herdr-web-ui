import type { Words } from "./more-words.ts";

export const ja: Words = {
  selection: "選択したテキスト", quote: "引用", quoteIt: "メッセージに引用", tooLong: "長すぎて引用できません。メッセージか選択を短くしてください。", noQuote: "コマンドには引用を付けられません。",
  comment: "コメント", commentOn: "返答にコメント", addComment: "コメントを追加", cancel: "キャンセル", save: "保存", notKept: "このブラウザーにコメントを保存できませんでした。",
  commentsWait: (n) => `送信待ちのコメント ${n} 件`, comments: (n) => `コメント ${n} 件`, commentsOnReply: (n) => `返答へのコメント ${n} 件`,
  side: "サイド質問", openSide: (question) => `サイド質問を開く: ${question}`, asking: "エージェントに質問中…", retold: "要約で質問", retoldWhy: "このエージェントは会話を複製できないため、この会話の最後の部分を伝えた新しい会話に質問しました。",
  addToMessage: "メッセージに追加", fold: "折りたたむ", close: "閉じる", moreActs: "その他の操作", followUp: "続けて質問…", sendFollowUp: "続けて質問を送信", sideTooLong: "サイド質問の会話が長く、入力欄に入りきりません。",
  noSideFiles: "サイド質問にはファイルを添付できません。", noSide: "/btw の後に質問を書いてください。", longSide: "サイド質問としては長すぎます。4,000 文字までです。",
  asideFailed: { unsupported: "このエージェントはサイド質問に対応していません。", no_conversation: "質問できる保存済みの会話がまだありません。", conversation: "エージェントは別の会話に移りました。/btw でもう一度質問してください。", unsure: "エージェントが今どの会話をしているか確認できません。少し待ってからもう一度お試しください。", busy: "サイド質問が多すぎます。少し待ってからもう一度お試しください。", too_slow: "時間内に回答がありませんでした。", failed: "エージェントは回答できませんでした。", offline: "この PC に接続できませんでした。" },
  copyMarkdown: "Markdown としてコピー", copyPlain: "プレーンテキストとしてコピー", plain: "プレーンテキスト", copyMessage: "メッセージをコピー", copyTable: "表を Markdown でコピー", copyCsv: "表を CSV でコピー", notCopied: "コピーできませんでした。テキストを選択して手動でコピーしてください。", yesterdayAt: (time) => `昨日 ${time}`,
  picture: "画像", pictureOf: (n, all) => all === 1 ? "画像" : `画像 ${n}/${all}`, diagram: "図", enlarge: "図を拡大", larger: "拡大", smaller: "縮小", fit: "画面に合わせる", unchanged: (names) => `このブラウザーは HEIC を JPEG に変換できないため、そのまま送信します: ${names}。撮影場所の情報が残っている場合があります。`,
  pages: "アーティファクト", pagesOf: (n) => `アーティファクト ${n} 件`,
  plan: "計画", behind: "バックグラウンドタスク", planAndBehind: "計画とバックグラウンドタスク", doneOf: (done, all) => `${all} 件中 ${done} 件完了`, run: (n) => `バックグラウンドタスク ${n} 件`,
  noneRuns: "現在実行中のものはありません", ended: (n) => `最近終了 ${n} 件`, states: { runs: "実行中", now: "進行中", open: "待機中", done: "完了", failed: "失敗", cancelled: "キャンセル", lost: "消失", unknown: "状態不明" },
  goLater: "このメッセージではなく、次のメッセージと一緒に送られます", goFirst: "次のメッセージの先頭に、それぞれ引用として送られます", removeComments: "コメントをすべて削除", removeComment: "コメントを削除",
  allSigns: (n) => `${n.toLocaleString()} 文字すべて表示`, stepIs: { done: "完了:", now: "進行中:", open: "未着手:", dropped: "キャンセル:" }, answer: "回答:",
  findInChat: "会話を検索", findPlaceholder: "メッセージと回答を検索…", findsWhat: "自分のメッセージと回答から語を探します。以前のメッセージも含みます。", atLeast: (n) => `${n} 文字以上入力してください。`, searching: "以前のメッセージを検索中…", you: "あなた", tryAgain: "再試行",
  searchedAll: "会話全体を検索しました。", newestFinds: (n) => `最新の一致 ${n} 件を表示しています。`, noFinds: "これを含むメッセージや回答はありません。", searchFailed: "会話を検索できませんでした。", conversationGone: "検索中に会話が置き換えられました。", noRecord: "この会話は Ovis が読み取れる場所に保存されていないため、検索できません。",
  olderFind: "前の一致", newerFind: "次の一致", allFinds: "すべての一致", loadsEarlier: "以前のメッセージを読み込み中…", notThere: "このメッセージはもう会話にありません。", earlierFailed: "以前のメッセージを読み込めませんでした。",
  openedPage: "ページを開きました", usesBrowser: "ブラウザーを使用中", showInOld: "以前の Ovis で表示", copyPicture: "画像をコピー", pictureCopied: "画像をコピーしました。", pictureNotCopied: "画像をコピーできませんでした。", previousPicture: "前の画像", nextPicture: "次の画像", putAway: "閉じる",
};
