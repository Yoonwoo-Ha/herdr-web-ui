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
  "GitHub CLI sign-in": "GitHub CLI 로그인",
  "Couldn't read gh on this PC.": "이 PC의 gh를 읽지 못했습니다.",
  "GitHub CLI (gh) is not installed.": "GitHub CLI(gh)가 설치되어 있지 않습니다.",
  "Not signed in to GitHub.": "GitHub에 로그인되어 있지 않습니다.",
  "gh auth login sign in account": "gh auth login 로그인 계정 깃허브",
  "Sign in opens a terminal tab on this PC that runs gh auth login. Follow its steps there: it shows a code to enter at github.com/login/device.": "로그인을 누르면 이 PC에 gh auth login을 실행하는 터미널 탭이 열립니다. 그 탭의 안내를 따라 주세요. 표시되는 코드를 github.com/login/device에 입력하면 됩니다.",
  "Couldn't open the sign-in tab.": "로그인 탭을 열지 못했습니다.",
  "Install gh": "gh 설치",
};
