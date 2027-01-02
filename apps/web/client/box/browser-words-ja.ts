import type { Words } from "./browser-words.ts";

export const ja: Words = {
  address: "アドレス", addressSuch: "検索またはアドレスを入力", pageBack: "前のページ", pageForward: "次のページ", anAgent: "エージェント",
  uses: (agent) => `${agent} が使用中`, joins: "画面を押すか入力すると、そのまま自分で使えます",
  youUse: "自分が使用中", goesOnThen: (agent) => `その間 ${agent} はこの画面を見られません。手を離すか、チャットで伝えると続けます`,
  waits: (agent) => `${agent} が続きを待っています。画面から手を離すと、まもなく続けます`, handTo: (agent) => `${agent} に任せる`,
  sayDone: (agent) => `終わったら、このボタンを押すか、チャットで伝えてください。それまで ${agent} はこの画面を見られません`, goesOn: (agent) => `チャットで頼むと、${agent} が続けて使います`, closePage: "ページを閉じる",
  cannotSee: (agent) => `その間 ${agent} はこの画面を見られません`, giveBack: "返す",
  closeWindow: "ウィンドウを閉じる", backToPage: "ページが開いたウィンドウです。閉じると元のページに戻ります",
  says: (site) => `${site} からのメッセージ`, thisPage: "このページ", yourAnswer: "回答", ok: "OK",
  leavesPage: "このページを離れますか？", mayBeLost: "入力した内容が失われる可能性があります。", stay: "とどまる", leave: "離れる",
  yourChoice: "選択", notListed: (more) => `ほかに ${more} 件あります。リストを閉じ、先頭の文字を入力して選んでください`,
  chooseFile: "ファイルを選択", chooseFiles: "ファイルを選択（複数可）", chooseFolder: "フォルダーを選択", noFolder: "ページがフォルダー全体を求めていますが、Ovis はフォルダーを渡せません。",
  fromDevice: "このデバイスから…", onPc: (pc) => `または ${pc} にあるファイルの名前かパス`,
  uploading: "アップロード中…", notUploaded: "アップロードできませんでした。もう一度お試しください。", tooLarge: (files) => `大きすぎます: ${files}。1 ファイル 32 MB までです。`, onlySoMany: (n) => `ページに一度に渡せるファイルは ${n} 件までです。`,
  did: {
    saving: ({ name }) => `${name} を保存中…`, saved: ({ name, folder, pc }) => `${name} を ${pc} ${folder && `の ${folder} `}に保存しました`, unsaved: ({ name, pc }) => `${name} を ${pc} に保存できませんでした`,
    large: ({ name, most }) => `${name} は ${most / 2 ** 30} GB を超えるため保存しませんでした`, many: ({ most }) => `ページが一度に保存できるファイルは ${most} 件までです。続けて保存するには、ページでもう一度押してください`,
    windows: ({ most }) => `ページが開けるウィンドウは ${most} 個までです。さらに開くには、先に 1 つ閉じてください`, anew: ({ pc }) => `${pc} の Ovis ブラウザーを新しくしました。サインインしていたサイトには、もう一度サインインしてください`,
    reopened: () => "Ovis が再起動したため、ページを開き直しました。入力中の内容は消えました",
    near: () => "ウィンドウを 1 つ閉じました。自分の Chrome で Ovis の画面は開きません", warned: ({ pc }) => `${pc} の Chrome が警告したサイトのため、ウィンドウを 1 つ閉じました。必要な場合は、その Chrome で直接開いてください`,
  },
  act: ({ kind, ends, why, name, chars, secret, box, down = 0, across = 0 }) => {
    const what = name ? `「${name}」` : "";
    const does = kind === "read" ? what ? `${what}を読む` : box ? "この部分を読む" : "ページを読む" : kind === "screenshot" ? "ページ全体を見る" : kind === "type" ? secret ? "保護された欄に入力" : `${what && `${what}に`}${chars ? ` ${chars} 文字` : ""}入力`
      : kind === "hover" ? "ポインターを合わせる" : kind === "select" ? "項目を選択"
      : kind === "press" ? name ? `${name} キーを押す` : "キーを押す" : kind === "scroll" ? Math.abs(across) > Math.abs(down) ? "横にスクロール" : down < 0 ? "上にスクロール" : "下にスクロール" : kind === "navigate" ? name ? `${name} を開く` : "ページを読み込む" : kind === "close-window" ? "ウィンドウを閉じる" : kind === "answer-dialog" ? "ページの確認に答える" : kind === "give-files" ? what ? `${what}を添付` : "ファイルを添付" : what ? `${what}を押す` : "ここを押す";
    return ends === "failed" ? `${does}: ${why === "missing" ? "ページにありません" : why === "hidden" ? "表示されていません" : why === "covered" ? "ほかの要素に隠れています" : why === "unloaded" ? "読み込めませんでした" : why === "dialog" ? "ページが先に回答を求めています" : "できませんでした"}` : ends === "stopped" ? `${does}: 中断` : does;
  },
  ovisBrowser: "Ovis のブラウザー", whichBrowser: "どのブラウザーで開くか", opensIn: "このページを開くブラウザー", awayNow: (pc) => `${pc} · 応答なし`, connectChrome: "自分のブラウザーを接続…", chromeSettings: "自分のブラウザーの設定…",
  ownChrome: "自分の Chrome", inOwnChrome: (pc) => `${pc} にある自分の Chrome です。サインイン済みの状態のまま使います`, chromeAway: (pc) => `${pc} が応答しません。スリープ中かもしれません。戻ると続きから使えます。`,
  keyboard: "キーボード",
  terminalClosed: "このページを開いたターミナルは閉じています",
  ended: {
    there: (pc) => `${pc} の Chrome でタブが閉じられたか、「キャンセル」が押されたため、このページは終了しました。残っている Ovis のタブは閉じてかまいません。`, closed: (pc) => `${pc} の Chrome が閉じられたため、このページも閉じました。`,
    away: (pc) => `${pc} から長い間応答がないため、このページを待つのをやめました。`,
    warned: (pc) => `${pc} の Chrome がこのサイトを警告したため（証明書の問題など）、ページを閉じました。必要な場合は、その Chrome で直接開いてください。`,
  },
  tabs: "開いているページ", newTab: "新しいタブ", openTab: "新しいタブを開く", closeTab: (name) => `${name} を閉じる`, agentHas: "エージェントが使っています", asksYou: "あなたの返答を待っています", foldAway: "折りたたむ",
  noPage: "まだ開いているページはありません", opensOn: (pc) => `上にアドレスか検索語を入力すると、${pc} のブラウザーで開きます。`, showsToo: (agent) => `${agent} が開いたページもここに表示されます。`,
  pageClosed: "このページは閉じています。", onlyWatches: "このデバイスは閲覧のみのため、ページは表示されません。",
  keysGoThere: (key) => `ページ。入力したキーはページに届き、${key} でアドレス欄に移ります`,
  lost: "接続が切れました。再接続中…",
  notStarted: (name) => `その PC で ${name} を起動できませんでした。理由はその PC の Ovis のログにあります。`,
  failed: {
    browser: "その PC でブラウザーを起動できませんでした。Chrome、Edge、Brave のいずれかがインストールされているか確認してください。", full: "その PC で開けるページ数の上限です。先に 1 つ閉じてください。", address: "ウェブページのアドレスではありません。例: example.com",
    gone: "ページは閉じられました。", stuck: "ページが応答しないため、今は何も送っていません。", file: "ページにそのファイルを渡せませんでした。ファイルがあるか、Ovis が開けるファイルか確認してください。", chrome: "自分の Chrome がいま応答しません。理由は Ovis の設定で確認できます。", near: "自分の Chrome で Ovis の画面は開きません。エージェントがそこで自分に許可を出せてしまうためです。", failed: "うまくいきませんでした。もう一度お試しください。",
  },
};
