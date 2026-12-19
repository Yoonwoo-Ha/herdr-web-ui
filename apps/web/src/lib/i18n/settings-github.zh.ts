/**
 * Chinese for the settings keys of Settings → GitHub: the rest of the settings part (./settings.zh.ts),
 * kept apart so each file stays short. All these files are the one settings part, so a key lives in
 * only one of them; ./settings.zh.ts's header lists the settings files and the register.
 */
export const SETTINGS_GITHUB_ZH: Record<string, string> = {
  "GitHub": "GitHub",
  "Show pull requests": "显示拉取请求",
  "pull requests PR badge gh": "拉取请求 PR 徽标 gh",
  "On every device, shows the pull requests the GitHub CLI (gh) on each PC finds: a badge on each workspace in the sidebar, the Pull requests button in the header and the Pull request tab in Files. When off, Ovis stops asking gh for them.": "在所有设备上，显示每台 PC 上的 GitHub CLI（gh）找到的拉取请求：侧边栏中每个工作区的徽标、标题栏的拉取请求按钮，以及文件中的拉取请求标签页。关闭后，Ovis 不再向 gh 查询拉取请求。",
};
