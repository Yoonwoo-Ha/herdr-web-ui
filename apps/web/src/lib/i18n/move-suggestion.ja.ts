/**
 * Japanese for the keys only the one-time move suggestion uses: components/MoveSuggestion.tsx.
 * Register and fixed terms follow ../i18n.ja.ts; a key another feature also uses goes there.
 */
export const MOVE_SUGGESTION_JA: Record<string, string> = {
  "Use herdr-core for independent scrolling on each device. Review what would move from herdr.": "herdr-core なら端末ごとにスクロールできます。herdr から移せる内容を確認してください。",
  "Review the move in Settings → Runtime.": "設定 → ランタイムで移行を確認してください。",
  "Install and review": "インストールして確認",
  "Move…|move suggestion": "移す…",
  "herdr-core is installed, but the move is not offered yet. Try it from Settings → Runtime.": "herdr-core はインストールされましたが、まだ移せません。設定 → ランタイムから試してください。",
  "Move to herdr-core?": "herdr-core に移しますか？",
  "Moves": "移るもの",
  "Workspaces, tabs and splits": "ワークスペース、タブ、分割",
  "Your terminals and agents, recreated on herdr-core": "ターミナルとエージェントを herdr-core に作り直します",
  "Stays behind": "移らないもの",
  "Scrollback (earlier output)": "スクロールバック（過去の出力）",
  "Programs running in a shell": "シェルで動いているプログラム",
  "Agents at work or waiting for you, and running commands: the move waits for them.": "作業中またはあなたの返答を待っているエージェントと、実行中のコマンド: 終わるまで待ってから移します。",
  "Agents with input Ovis can't see is empty, or that Ovis can't close: clear or send the draft, or close the agent, and the move goes on.": "入力欄が空か Ovis が確かめられない、または Ovis が閉じられないエージェント: 書きかけを消すか送信するか、エージェントを閉じれば移動が続きます。",
  "Settings → Runtime shows the wait.": "設定 → ランタイムで待機状態を見られます。",
  "First installs herdr-core {version} into ~/.local/bin.": "先に herdr-core {version} を ~/.local/bin にインストールします。",
  "To go back, switch to herdr in Settings → Runtime. That changes which engine Ovis shows: it does not move terminals back or reopen the agents the move closed.": "元に戻すには、設定 → ランタイムで herdr に切り替えてください。切り替わるのは Ovis が表示するエンジンだけで、ターミナルを戻したり、移動で閉じたエージェントを開き直したりはしません。",
  "Move to herdr-core": "herdr-core に移す",

  "herdr on this PC has work open. Bring its workspaces, terminals and agents into the app?": "この PC の herdr に開いている作業があります。ワークスペース、ターミナル、エージェントをアプリに取り込みますか？",
  "Bring in…|move suggestion": "取り込む…",
  "Bring herdr's work into the app?": "herdr の作業をアプリに取り込みますか？",
  "Agents at work and running commands in herdr: the import waits for them.": "herdr で作業中のエージェントと実行中のコマンド：終わるまで待ってから取り込みます。",
  "Close each agent in herdr yourself once it is done: the import then goes on and reopens its conversation in the app.": "エージェントは作業が終わったら herdr で手動で閉じてください。取り込みが続き、アプリで同じ会話を開き直します。",
  "herdr keeps running as it is: its shells stay open there, and nothing switches. Agents you close in herdr for the import stay closed there.": "herdr はそのまま動き続けます。シェルも開いたまま残り、何も切り替わりません。取り込みのために herdr で閉じたエージェントは、herdr では閉じたままです。",
  "Bring it in": "取り込む",
};
