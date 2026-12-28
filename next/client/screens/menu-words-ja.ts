import type { Words } from "./menu-words.ts";

export const ja: Words = {
  pinWorkspace: "ワークスペースを固定", unpinWorkspace: "ワークスペースの固定を解除", pinAgent: "エージェントを固定", unpinAgent: "エージェントの固定を解除", moveToGroup: (group) => `${group} に移動`, leaveGroup: (group) => `${group} から外す`, mute: "通知をミュート", unmute: "通知のミュートを解除", newWorkspace: "新しいワークスペース", sortWorkspaces: "ワークスペースを名前順に並べ替え", rename: "名前を変更…", renamePc: "PC の名前を変更", pcName: "PC 名", connect: "接続", disconnect: "切断", moveUp: "上へ移動", moveDown: "下へ移動", hidePc: "このデバイスで非表示",
  on: "オン", cut: "切断済み", byAddress: "アドレス経由", byRelay: "リレー経由", direct: "直接接続", runtime: (name) => `ランタイム: ${name}`,
  removePc: "PC を削除", removeWhat: (pc) => `PC ${pc} を削除しますか？`, removes: "この PC からだけ削除します。アクセスも止めるには、その PC の「設定」→「PC とデバイス」で取り消してください。", renameWorkspace: "ワークスペース名を変更", workspaceName: "ワークスペース名", fold: "折りたたむ", unfold: "展開",
  closeGroup: "グループを閉じる", withoutWorktrees: (n) => `ワークツリー ${n} 件のワークスペースは開いたままです。`, withWorktrees: (n) => `ワークツリー ${n} 件のワークスペースも一緒に閉じます。チェックアウトは残ります。`,
  closePanes: (n) => `タブを閉じる（${n} 個のペイン）`, moveLeft: "タブを左に移動", moveRight: "タブを右に移動", moveOut: "ワークスペースへ移動…", moveTo: (tab) => `${tab} の移動先`, swap: "フォーカス中のペインと入れ替え", bring: "ここにペインを移動…", bringTo: (pane) => `${pane} の右に移すペイン`, pinTab: "タブを固定", unpinTab: "タブの固定を解除", closeOthers: "ほかのタブを閉じる", closeRight: "右側のタブを閉じる",
  olderOvis: "先にその PC の Ovis を更新してください", lockAgent: "エージェントをロック", unlockAgent: "エージェントのロックを解除", openBeside: "横に開く", besideFull: "ペインの横に 3 個のエージェントが固定されています。先に 1 個の固定を解除するか閉じてください。", theNames: (names, more) => `${names.join("、")}${more > 0 ? ` ほか ${more} 個` : ""}。`, endsAgents: (n) => `中の ${n} 個のエージェントが終了します。`, closeAgents: (n) => `${n} 個のエージェントを閉じる`, closeAgentsNow: (n) => `${n} 個のエージェントを閉じますか？`, closesAgents: "ペインが閉じ、中で実行中のものはすべて終了します。", workNow: (n) => `そのうち ${n} 個は作業中か、返答を待っています。`, closesSpaces: (n) => `${n} 個のワークスペースも閉じます。`, notAllClosed: "一部は閉じられませんでした。", pickedNow: (n) => `${n} 個を選択中`,
  closeTabs: (n) => `${n} 個のタブを閉じますか？`, closesTabs: (agents) => agents > 0 ? `そのうち ${agents} 個にエージェントがいます。中のエージェントと実行中のコマンドはすべて終了します。` : "中で実行中のコマンドはすべて終了します。", closeThem: (n) => n === 1 ? "タブを閉じる" : `${n} 個のタブを閉じる`,
  tabName: "タブ名", paneName: "ペイン名", clearName: "ペイン名をクリア", save: "保存", openLink: "リンクを開く", copyLink: "リンクをコピー", shareLink: "リンクを共有",
  newWorktree: "新しいワークツリー", openWorktree: "ワークツリーを開く…", deleteWorktree: "ワークツリーのチェックアウトを削除…", deleteWhat: (name) => `${name} のチェックアウトを削除しますか？`,
  deletes: (folder) => `${folder} のフォルダーが削除され、ワークスペースが閉じます。ブランチは残ります。`, delete: "削除", deleting: "削除中…", deleteAnyway: "それでも削除",
  hasChanges: "コミットしていない変更や新しいファイルがあります。それでも削除すると失われます。", maybeDeleted: "PC から応答がありません。すでに削除された可能性があるため、先に一覧を確認してください。",
  closesAll: (n) => `中のターミナル ${n} 個と、そこで動いているエージェントやプログラムはすべて終了します。ファイルと会話は残ります。`, closing: "閉じています…", maybeClosed: "PC から応答がありません。すでに閉じている可能性があります。",
};
