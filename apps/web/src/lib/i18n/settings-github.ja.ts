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
};
