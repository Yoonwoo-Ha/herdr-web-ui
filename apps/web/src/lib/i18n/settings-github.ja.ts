/**
 * Japanese for the settings keys of Settings → GitHub: the rest of the settings part (./settings.ja.ts),
 * kept apart so each file stays short. All these files are the one settings part, so a key lives in
 * only one of them; ./settings.ja.ts's header lists the settings files and the register.
 */
export const SETTINGS_GITHUB_JA: Record<string, string> = {
  "GitHub": "GitHub",
  "Show pull requests": "プルリクエストを表示",
  "pull requests PR badge gh": "プルリクエスト PR バッジ gh",
  "On every device, shows the pull requests the GitHub CLI (gh) on each PC finds: a badge on each workspace in the sidebar, the Pull requests button in the header and the Pull request tab in Files. When off, Ovis stops asking gh for them.": "すべてのデバイスで、各 PC の GitHub CLI（gh）が見つけたプルリクエストを表示します。サイドバーの各ワークスペースのバッジ、ヘッダーのプルリクエストボタン、ファイルのプルリクエストタブです。オフにすると、Ovis は gh にプルリクエストを問い合わせません。",
  "GitHub CLI sign-in": "GitHub CLI のサインイン",
  "Couldn't read gh on this PC.": "この PC の gh を読み取れませんでした。",
  "GitHub CLI (gh) is not installed.": "GitHub CLI（gh）がインストールされていません。",
  "Not signed in to GitHub.": "GitHub にサインインしていません。",
  "gh auth login sign in account": "gh auth login サインイン アカウント",
  "Sign in opens a terminal tab on this PC that runs gh auth login. Follow its steps there: it shows a code to enter at github.com/login/device.": "サインインを押すと、この PC で gh auth login を実行するターミナルタブが開きます。その手順に従ってください。表示されるコードを github.com/login/device に入力します。",
  "Couldn't open the sign-in tab.": "サインイン用のタブを開けませんでした。",
  "Install gh": "gh をインストール",
};
