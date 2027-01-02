import { megabytes } from "./megabytes.ts";
import type { Words } from "./words.ts";

export const ja: Words = {
  marks: { new: "新しいファイル", changed: "最後のコミット以降に変更あり" },
  show: "表示", files: "ファイル", changesTab: "変更", documents: "ドキュメント", documentsOnly: "ドキュメントのみ", noDocuments: "このフォルダーに Markdown ファイルはありません。", firstDocuments: (n) => `最初の ${n} 件のドキュメントだけを調べました。残りは下のフォルダーを開くと見つかります。`, homeFolder: "ホームフォルダー", readAgain: "一覧を更新", openFiles: "開いているファイル", closeFile: (name) => `${name} を閉じる`,
  compare: "比較", staged: "ステージ済み", commits: "コミット", branch: "ブランチ", fromCommit: "比較元のコミット", toCommit: "比較先のコミット", baseBranch: "比較するブランチ", mainBranch: "メインブランチ", foldAround: "変更箇所の前後を1行だけ表示", nameCommit: "比較元のコミットを入力して「比較」を押してください。", noBranch: "ブランチなし", hideTests: "テストファイルを隠す", showTests: "テストファイルを表示", noTests: "ここにテストファイルはありません", testsHidden: (n) => `テストファイル ${n} 件を非表示`, onlyTests: "変更されたのはテストファイルのみです。",
  foldAll: "すべてのフォルダーを閉じる", unfoldAll: "すべてのフォルダーを開く", oneColumn: "上下に並べる", twoColumns: "左右に並べる", noRoom: "左右に並べるには、もっと広い枠が必要です", findInLines: "この行の中を検索", previous: "前の一致", nextMatch: "次の一致", closeSearch: "検索を閉じる", noMatch: "一致なし", matchOf: (n, all) => `${n} / ${all}`, copyPatch: "パッチをコピー", emptyFile: "空のファイルです。",
  findFile: "ファイル名で検索", newFile: "新しいファイル", newFolder: "新しいフォルダー", make: "作成", nameOfNew: "名前、またはフォルダー/名前", showHidden: "隠しファイルを表示", hideHidden: "隠しファイルを非表示", onlyHidden: "隠しファイルのみ",
  notMade: "作成できませんでした。", noneNamed: "一致するファイルはありません。", severalNamed: (name, isFolder) => `${name} という名前の${isFolder ? "フォルダー" : "ファイル"}が複数あります:`, moreNamed: "ほかにもあります。", bestNamed: (n) => `一致度の高い ${n} 件だけを調べています。名前をもっと入力してください。`, emptyFolder: "空",
  openFile: (name) => `${name} を開く`, notCommitted: "作業ツリー", comparedWith: (main) => `${main} との比較`, viewed: "確認済み", viewedFile: (name) => `確認済み: ${name}`, seenOf: (n, all) => `${all} 件中 ${n} 件を確認済み`, nothingChanged: "変更はありません。", reading: "読む", source: "ソース", contents: "目次", longToRead: "レイアウトに時間がかかりすぎるため、ソースを表示しています。", noWrap: "行を折り返さない",
  page: "ページ", scriptsOff: "このページのスクリプトはオフです。", scriptsSend: "実行中は、このページがその内容やフォルダー内のファイルを外部に送信できます。", runScripts: "スクリプトを実行", tookKeyboard: "このページがキーボード入力を奪ったため、スクリプトを再びオフにしました。",
  longToColour: "長すぎるため、色を付けずに表示しています。",
  onlyBeginning: (here, all) => `${megabytes(all, Math.ceil)} のうち最初の ${megabytes(here, Math.round)} だけを表示しています。すべて読むにはファイルをダウンロードしてください。`,
  noLine: (line, all) => `このファイルは ${all} 行です。${line} 行目はありません。`, notShownHere: (line) => `${line} 行目は、ここに表示されている部分にはありません。`,
  pageOf: (n, all) => `${n}/${all} ページ`, goToPage: (n) => `${n} ページへ移動`, firstPages: (n) => `最初の ${n} ページだけを表示しています。`, pictureLeftOut: "このページの画像は大きすぎて表示できません。", pageNotShown: "このページは表示できません。",
  copyPath: "パスをコピー", download: "ダウンロード", openAlone: "新しいタブで開く", openRaw: "元のファイルを開く", copyLink: "リンクをコピー", large: "大きく表示", besidePane: "ペインの横に表示", reopenBox: "最後に閉じたものを再度開く", notShown: "Ovis では表示できないファイルです。", unchanged: (n) => `変更のない ${n} 行`,
  downloading: "ダウンロード中…",
  downloaded: { saved: "ダウンロードに保存しました。", again: "ファイルを受け取りました。もう一度「ダウンロード」を押してください。", too_large: "大きすぎてスマートフォンに保存できません。PC でダウンロードしてください。", update: "ファイルをダウンロードするには Ovis アプリを更新してください。", failed: "ファイルを保存できませんでした。" },
  lineAt: { added: (n) => `追加行 ${n}`, removed: (n) => `削除行 ${n}`, unchanged: (n) => `未変更行 ${n}` }, pickLine: "メモする行を選んでください。",
  pickByKeys: "矢印キーで選び、Enter で書きます。", addNote: "メモを追加", note: "メモ", aboutThisLine: "この行についてエージェントに伝えることは？", addToMessage: "次のメッセージに追加",
  noteAdded: (chat) => `メモを追加しました。「${chat}」への次のメッセージの先頭に入ります。`, noteNotKept: "このデバイスにメモを保存できませんでした。", viewLarger: "拡大して表示", onItsOwn: "下に分けて表示", closeAll: "すべて閉じる", pin: "ここに固定", unpin: "固定を解除",
  widthOfBoxes: "枠の幅。ドラッグで変更、ダブルクリックで元に戻す", heightOfBoxes: "上下の枠の高さ。ドラッグで変更、ダブルクリックで半分ずつ", reload: "再読み込み", whichPage: "この PC でのアドレス", onlyLocalPages: "ここで開けるのは、localhost:5173 のようにこの PC が提供するページだけです。",
  notFramed: "このページは http のため、https で開いた Ovis の中にはブラウザーが表示しません。", onOtherPc: (name) => `このページは ${name} からしか開けません。`, inBrowserOf: (name) => `${name} のブラウザーで開く`, showsNoPage: (name) => `${name} の Ovis が古いため、ここにウェブページを表示できません。先にその PC の Ovis を更新してください。`, save: "保存", saving: "保存中…",
  notSaved: "保存できませんでした。", dropEdit: "変更を破棄しますか？", changedMeanwhile: "その間に PC でこのファイルが変更されました。どちらを残しますか？", yours: "自分の変更", onThePc: "PC の内容",
  fromLine: (n) => `${n} 行目から`, putMine: "自分の変更で上書き", takeTheirs: "PC の内容を使い、自分の変更を破棄", goOnEditing: "編集を続ける", helper: "ヘルパー",
  folderAbove: "上のフォルダー", andMore: "ほかにもあります。",
  noFile: {
    connection: "接続がありません。", failed: "読み取れませんでした。", not_found: "そのファイルはありません。", secret: "Ovis は鍵、パスワード、自身の記録を開きません。", too_large: "テキストが長すぎて、ここには表示できません。",
    not_allowed: "PC が許可していません。", exists: "同じ名前のものがすでにあります。", invalid: "ファイルやフォルダーに使えない名前です。", linked: "このファイルはディスク上に別の名前も持つため、Ovis は開きません。", older: "この PC の Ovis が古いため、比較できません。先に更新してください。", no_commit: "このリポジトリにそのコミットはありません。", no_file: "通常のファイルではありません。", moved: "ファイルがちょうど置き換えられました。もう一度お試しください。",
    outside: "編集できるのは、このターミナルのフォルダーの中にあるファイルだけです。", git_unavailable: "この PC に git がインストールされていません。", no_repository: "このフォルダーは Git リポジトリではありません。", not_trusted: "ほかのユーザーのフォルダーのため、Git が信頼していません。", no_base: "このリポジトリには比較できるメインブランチがありません。", no_shared: "そのブランチは、このブランチと共通の履歴がありません。", too_slow: "Git が時間内に応答しませんでした。", read_only: "このデバイスは閲覧のみできます。", drive_only: "サインインしたデバイスだけができます。", elsewhere: "herdr-core 経由で接続している PC のため、そのファイルに対してここではこの操作ができません。",
    ovis_missing: "このファイルは herdr-core 経由で接続している PC にあります。開くには、その PC でも Ovis が動作している必要がありますが、見つかりませんでした。", ovis_off: "このファイルがある PC で Ovis が動作していません。その PC で起動すると開けます。", ovis_old: "このファイルがある PC の Ovis が古いため、ここでは開けません。先にその PC の Ovis を更新してください。",
  },
};
