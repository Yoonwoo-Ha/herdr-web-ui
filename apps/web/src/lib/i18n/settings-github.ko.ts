/**
 * Korean for the settings keys of Settings → GitHub: the rest of the settings part (./settings.ko.ts),
 * kept apart so each file stays short. All these files are the one settings part, so a key lives in
 * only one of them; ./settings.ko.ts's header lists the settings files and the register.
 */
export const SETTINGS_GITHUB_KO: Record<string, string> = {
  "GitHub": "GitHub",
  "Show pull requests": "PR 표시",
  "pull requests PR badge gh": "풀 리퀘스트 PR 배지 gh 깃허브",
  "On every device, shows the pull requests the GitHub CLI (gh) on each PC finds: a badge on each workspace in the sidebar, the Pull requests button in the header and the Pull request tab in Files. When off, Ovis stops asking gh for them.": "모든 기기에서, 각 PC의 GitHub CLI(gh)가 찾은 풀 리퀘스트를 보여 줍니다. 사이드바 워크스페이스의 배지, 헤더의 풀 리퀘스트 버튼, 파일 창의 풀 리퀘스트 탭이 여기에 해당합니다. 끄면 Ovis가 gh에 풀 리퀘스트를 묻지 않습니다.",
};
