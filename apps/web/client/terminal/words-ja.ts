import type { Words } from "./words.ts";

export const ja: Words = {
  inputHeld: "入力を保留中", confirmInput: "PCの入力確認を待っています…", checkInput: "ターミナルを確認してください",
  opensTerminal: "ターミナルを開いています…", comesBack: "接続が切れました。再接続中…", heldTyped: "接続がない間に入力した文字です。まだターミナルには入っていません:",
  unsureTyped: "これが入力されたか確認できません。ターミナルを確認してください:", typeNow: "今すぐ入力", drop: "破棄", notDrawn: "このターミナルを描画できませんでした。", openAgain: "もう一度開く",
  asksSecret: "入力していません。ターミナルがパスワードを求めています", notPut: "入れていません。その間に入力欄が変わりました", lineGone: "入れていません。その間に別の行になりました", lookFirst: "複数行です。確認してから送信してください", insertLine: "Enter なしで入れる", oneLine: "入れていません。複数行だと 1 行ずつ実行されます", ended: "このターミナルは閉じられました。", exited: "このターミナルのプログラムは終了しました。",
  taken: "別のアプリがこのターミナルを開いています。", openHere: "ここで開く", wantsCopy: "プログラムがこのデバイスにコピーしようとしています。", notCopied: "コピーできませんでした。ブラウザーが許可していません", partCopied: "表示されている部分だけをコピーしました",
  cannotPaste: "貼り付けできませんでした。ブラウザーが許可していません", clipboardShut: "貼り付けできませんでした。ブラウザーがこのサイトのクリップボードをブロックしています。サイトの設定で許可してください", nothingCopied: "貼り付けるものがありません。クリップボードは空です", noKey: "Ctrl・Alt の組み合わせは英語キーボードに切り替えるか、キーバーの ^C を使ってください。", uploading: "アップロード中…", unread: (files) => `読み込めなかったため外しました: ${files}`, tooLarge: (files) => `大きすぎて添付できません: ${files}。1 ファイル 32 MB までです。`, unchanged: (names) => `このブラウザーは HEIC を JPEG に変換できないため、そのまま送信します: ${names}。撮影場所の情報が残っている場合があります。`, notUploaded: "ファイルをアップロードできませんでした",
  viewOf: (command) => `${command} のために開きました`, backToChat: "チャットに戻る",
  fitHere: "ターミナルをこのウィンドウの大きさに合わせる", ownSize: "ターミナルを元の大きさに戻す", forAll: "PC でも変わります", wraps: "画面の幅で折り返す", ownWidth: "元の幅で表示", markStart: "選択の始点",
  markEnd: "選択の終点", selectText: "テキストを選択", quote: "メッセージに引用", isQuoted: "メッセージの下書きに追加しました", noQuote: "引用していません。下書きがコマンドです", tooLong: "長すぎて引用できません。メッセージか選択を短くしてください", selectHere: "ブラウザーのように長押しして選択", findInTerminal: "ターミナル内を検索", emptySearch: "検索語を消去", previousPlace: "前の一致", nextPlace: "次の一致", notFoundNow: "今は検索できません",
  inputLine: "入力欄", typeLine: "1 行入力…", password: "パスワードまたは PIN", neverKept: "保存されません", terminalKeys: "ターミナルキー", showKeyboard: "キーボードを表示", hideKeyboard: "キーボードを非表示",
  arrowPad: "方向パッド", replies: "クイック返信", noReplies: "クイック返信はまだありません。", sentBefore: "送信した行", nothingSent: "ここからこの PC のターミナルに送信した行はまだありません。", clearSent: "消去", paste: "貼り付け",
  enterKey: "Enter", clearLine: "行を消去", pressKey: (key) => `${key} を押す`, keyLocked: (key) => `${key}、ロック中`, sendText: (text) => `${text} を送信`,
  typeText: (text) => `${text} を入力`,
  startedWith: (words) => `エージェントは終了しました。起動時のメッセージ: ${words}`, copyWords: "メッセージをコピー",
  keys: { ArrowUp: "上", ArrowDown: "下", ArrowLeft: "左", ArrowRight: "右", Backspace: "バックスペース", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" },
};
