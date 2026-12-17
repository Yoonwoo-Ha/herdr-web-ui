/**
 * Japanese for the keys only the browser panel files use:
 * components/BrowserPanelFacts.tsx.
 * Register and fixed terms follow ../i18n.ja.ts; a key another feature also uses goes there.
 */
export const BROWSER_JA: Record<string, string> = {
  "About this page": "このページについて",
  "Served by": "提供元の PC",
  "{pc}, over SSH": "{pc}（SSH 接続）",
  "Shown in": "表示先",
  "This window, with this browser's own cookies and sign-ins": "このウィンドウ。このブラウザーの Cookie とサインイン情報を使います",
  "Held by tab": "ひも付くタブ",
  "{tab} in {workspace}": "{workspace} の {tab}",
  "None: this window alone shows it": "なし。このウィンドウだけに表示されます",
  "Closing it": "閉じると",
  "Closes the page in this window. What serves the page keeps running.": "このウィンドウでページを閉じます。ページを提供しているサーバーは動き続けます。",
  "Ends the page for that tab, and closes the SSH port Ovis opened for it once nothing else shows that port. What serves the page keeps running.": "そのタブのページを終了し、そのポートを使うページがほかになければ、Ovis がこのページのために開いた SSH ポートを閉じます。ページを提供しているサーバーは動き続けます。",
  "Ends the page for that tab. What serves the page keeps running.": "そのタブのページを終了します。ページを提供しているサーバーは動き続けます。",
  "Opening {address} on {pc}…": "{pc} の {address} を開いています…",
  "This page was closed.": "このページは閉じられました。",
  "{pc} already keeps as many pages as Ovis shows for one PC. Close one first.": "{pc} で開いているページが、1 台の PC の上限に達しています。先に 1 つ閉じてください。",
  "Ovis shows pages of this PC and of PCs connected over SSH. {pc} is reached another way.": "Ovis が表示できるのは、この PC と SSH で接続した PC のページです。{pc} は別の方法で接続されています。",
  "A page on a PC's localhost cannot be shown through the relay. Open Ovis at the PC's own address.": "PC の localhost のページはリレー経由では表示できません。PC 自身のアドレスで Ovis を開いてください。",
  "This page is forwarded to the PC that runs Ovis. Open Ovis on that PC to see it.": "このページは Ovis を実行している PC に転送されます。その PC で Ovis を開くと表示できます。",
  "Ovis could not open an SSH port to {pc} for this page.": "このページのための {pc} への SSH ポートを開けませんでした。",
  "The pane this page was opened from is closed.": "このページを開いたペインは閉じられています。",
  "{pc} is disconnected.": "{pc} との接続が切れています。",
  "Only the owner's own signed-in or paired devices can open a page of an SSH PC.": "SSH PC のページを開けるのは、所有者自身がサインインまたはペアリングしたデバイスだけです。",
  "Update Ovis to open pages of other PCs.": "ほかの PC のページを開くには Ovis をアップデートしてください。",
  "The page could not be opened.": "ページを開けませんでした。",
};
