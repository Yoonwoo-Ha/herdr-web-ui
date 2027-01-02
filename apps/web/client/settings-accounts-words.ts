import { language } from "./words.ts";
import { ja } from "./settings-accounts-words-ja.ts";
import { zh } from "./settings-accounts-words-zh.ts";

/** What only the accounts and their hub say in the settings, in today's words. */
const EN = {
  which: "Agents shown", accounts: "Accounts", signedIn: "Signed in", expired: "Expired", failed: "Failed", ofHub: "Hub", loading: "Loading…", unlisted: "Could not read this PC's accounts.", tryAgain: "Try again", changed: "It was changed meanwhile, so nothing was removed. This is how it stands now.", limitsOff: "They are listed here while the plan limits are shown.",
  hidden: "Hidden in the usage", showOf: (name: string) => `Show ${name} in the usage`, upOf: (name: string) => `Move ${name} up`, downOf: (name: string) => `Move ${name} down`,
  removeOf: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name}?`, remove: "Remove",
  removeBody: "Remove this account from Ovis? Its CLI sign-in and credentials stay on this PC, and Restore under Removed from Ovis brings it back.",
  removed: "Removed from Ovis", restore: "Restore", restoreOf: (name: string) => `Restore ${name}`,
  others: "Other accounts", add: "Add account", addHelp: "Another Claude or Codex account on this PC. Any other program signs in with its own command in a terminal, and is then listed here.",
  provider: "Provider", name: "Account name", nameRule: "Lowercase letters, numbers and hyphens", showsHere: "The sign-in page, and the code it asks for, show here in the browser.", start: "Start sign-in",
  hub: "Hub", hubHelp: "Import accounts from CLIProxyAPI", connected: "Connected", check: "Check the hub connection", hubUnread: "Could not read this PC's hub.", keyUnsure: "No answer from the PC, so it is not known whether it saved the new key. Enter the key and connect again.", edit: "Edit", connect: "Connect", connecting: "Connecting…",
  hubSign: { method: "How do you want to sign in?", onPc: "On this PC", through: "Through the hub", hubFirst: "Connect a hub first", waits: "Waiting for sign-in…", again: "Open sign-in again", elsewhere: "On another device? Paste the address you landed on.", submit: "Submit", slow: "Sign-in timed out. Try again." },
  hubTitle: "Connect a hub", keyStays: "The key stays on this PC.", url: "Hub URL", key: "Management key", keepsKey: "Blank keeps the saved key",
  hubRemove: "Remove hub", hubRemoveTitle: "Remove hub?", hubRemoveBody: (url: string) => `The accounts of ${url} disappear from this list. The hub itself is not changed.`,
};

export type Words = typeof EN;

const KO: Words = {
  which: "표시할 에이전트", accounts: "계정", signedIn: "로그인됨", expired: "만료됨", failed: "실패", ofHub: "허브", loading: "불러오는 중…", unlisted: "이 PC의 계정을 읽지 못했어요.", tryAgain: "다시 시도", changed: "그사이 바뀌어서 제거하지 않았어요. 지금 상태를 다시 읽었어요.", limitsOff: "요금제 한도를 표시하는 동안 여기에 나옵니다.",
  hidden: "사용량에서 숨김", showOf: (name) => `사용량에 ${name} 표시`, upOf: (name) => `${name} 위로 이동`, downOf: (name) => `${name} 아래로 이동`,
  removeOf: (name) => `${name} 제거`, removeTitle: (name) => `${name} 계정을 제거할까요?`, remove: "제거",
  removeBody: "Ovis에서 이 계정을 제거할까요? CLI 로그인과 인증 정보는 이 PC에 그대로 남고, \"Ovis에서 제거됨\"의 복원으로 되돌릴 수 있습니다.",
  removed: "Ovis에서 제거됨", restore: "복원", restoreOf: (name) => `${name} 복원`,
  others: "다른 계정", add: "계정 추가", addHelp: "이 PC에 Claude나 Codex 계정을 하나 더 추가합니다. 다른 프로그램은 터미널에서 자체 명령으로 로그인하면 여기에 나옵니다.",
  provider: "제공업체", name: "계정 이름", nameRule: "영문 소문자, 숫자, 하이픈", showsHere: "로그인 페이지와 거기서 요구하는 코드가 이 브라우저에 표시됩니다.", start: "로그인 시작",
  hub: "허브", hubHelp: "CLIProxyAPI 계정 가져오기", connected: "연결됨", check: "허브 연결을 확인하세요", hubUnread: "이 PC의 허브를 읽지 못했어요.", keyUnsure: "PC가 답하지 않아 새 키가 저장됐는지 알 수 없어요. 키를 다시 입력하고 연결하세요.", edit: "수정", connect: "연결", connecting: "연결 중…",
  hubSign: { method: "어떻게 로그인할까요?", onPc: "이 PC", through: "허브", hubFirst: "먼저 허브를 연결하세요", waits: "로그인 기다리는 중…", again: "로그인 다시 열기", elsewhere: "다른 기기라면 이동한 주소를 붙여넣으세요.", submit: "제출", slow: "로그인 시간이 지났어요. 다시 시도하세요." },
  hubTitle: "허브 연결", keyStays: "키는 이 PC에만 저장돼요.", url: "허브 URL", key: "관리 키", keepsKey: "비워 두면 기존 키 유지",
  hubRemove: "허브 제거", hubRemoveTitle: "허브를 제거할까요?", hubRemoveBody: (url) => `${url}의 계정이 목록에서 사라져요. 허브 자체는 그대로예요.`,
};
export const cw = language === "ko" ? KO : language === "ja" ? ja : language === "zh" ? zh : EN;
