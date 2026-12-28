import { type Account, isFreshSlow, serviceOf } from "./allowance.ts";
import { since, until } from "./times.ts";
import { language, t as all } from "./words.ts";
import { ja } from "./limits-words-ja.ts";
import { zh } from "./limits-words-zh.ts";

/** The words of the usage limits and of signing in again, fetched with it. */
const en = {
  usage: "Subscription usage", counted: (percent: string, count: "left" | "used") => count === "left" ? `${percent} left` : percent, spans: { session: "Session", day: "Daily", week: "Weekly", month: "Monthly", other: "Other limit" },
  counts: { left: "Remaining", used: "Used" }, readAgain: "Refresh", sortAccounts: "Sort accounts", sorts: { manual: "Saved order", remaining: "Most left", used: "Most used" }, readFrom: "Read usage from",
  allPcs: "All PCs", noAccounts: "No accounts yet.", resetsIn: (time: string) => `Resets in ${time}`, resetSince: "Reset since last read", modelLimits: "Model limits", noLimits: "No limits reported",
  extraUse: "Usage credits", credits: "Credits", creditsLeft: (n: string) => `${n} credits`, available: "Available", unlimited: "Unlimited", spent: (sum: string) => `${sum} spent`,
  readOn: (pc: string, when: string) => `Read on ${pc}, ${when}`, hubAccount: "Hub account", againIn: (time: string) => `Again in ${time}`, slowDownIn: (time: string) => `Asked too often; reading again in ${time}.`,
  usageProblem: { signed_out: (name: string) => `Sign-in expired. Open ${name} to renew it.`, locked: () => "The server cannot open the keychain holding this sign-in.", failed: (name: string) => `Could not read ${name}'s usage.`,
    slow_down: () => "Asked too often; reading again soon.", down: (name: string) => `${name} is busy or down. Try again later.`, timeout: (name: string) => `${name} took too long to answer.`,
    offline: (name: string) => `This PC could not connect to ${name}.`, unreadable: (name: string) => `${name} sent an answer Ovis cannot read.`,
    resting: () => "Resting: its limit is used up", hub_signed_out: () => "Sign in again in the hub.", hub_refused: () => "The hub refused the key.", hub_down: () => "Could not reach the hub.", hub: () => "Hub could not read this account." },
  parts: {} as Readonly<Record<string, string>>, spare: "Limit resets", spareLeft: (n: number) => `${n} left`, endsIn: (time: string) => `Expires in ${time}`, signInOver: "Sign-in expired.", signInAgain: "Sign in again",
  signInAgainTo: (name: string) => `Sign in again to ${name}`, signInTo: (name: string) => `Sign in to ${name}`, signInStarts: "Starting the sign-in on this PC…",
  signInPage: (name: string) => `Waiting for ${name} to show its sign-in page…`, openAndSignIn: "Open the sign-in page and sign in.", openSignInPage: "Open sign-in page", enterCode: "Enter this one-time code there:",
  copyCode: "Copy the code", waitsForPage: "Waiting for the page to approve it…", pasteCode: "Paste the code the page shows", sendCode: "Send code", codeFailed: "Could not send the code",
  codeAgain: "The sign-in asked for the code again. Paste it once more.", signInEnds: "Finishing the sign-in…", signedIn: (account: string | null) => account ? `Signed in as ${account}.` : "Signed in.",
  notSignedIn: "The sign-in ended without signing in. Try again, or sign in from a terminal.", signInFailed: "Could not start account sign-in",
  signInLost: "Could not follow the sign-in. Choose Open terminal to try there.", signInSlow: "The sign-in is taking too long. Choose Open terminal to try there.",
  onlyInTerminal: "This version signs in only in its terminal. Open it to finish.", inTerminal: "Open terminal", finish: "Done",
};
export type Words = typeof en;

const ko: Words = {
  usage: "구독 사용량", counted: (percent, count) => count === "left" ? `${percent} 남음` : percent, spans: { session: "세션", day: "일간", week: "주간", month: "월간", other: "다른 한도" },
  counts: { left: "남은 양", used: "사용량" }, readAgain: "새로 고침", sortAccounts: "계정 정렬", sorts: { manual: "기본 순서", remaining: "여유 순", used: "사용량 순" }, readFrom: "사용량 출처 PC", allPcs: "모든 PC", noAccounts: "아직 계정이 없어요.",
  resetsIn: (time) => `${time} 후 초기화`, resetSince: "마지막 확인 뒤 초기화됨", modelLimits: "모델별 한도", noLimits: "보고된 한도 없음", extraUse: "사용 크레딧", credits: "크레딧", creditsLeft: (n) => `${n} 크레딧`, available: "사용 가능", unlimited: "무제한",
  spent: (sum) => `${sum} 사용`, readOn: (pc, when) => `${pc}에서 읽음, ${when}`, hubAccount: "허브 계정", againIn: (time) => `${time} 후 다시`, slowDownIn: (time) => `방금 많이 물어봐서 ${time} 뒤에 다시 읽어요`,
  usageProblem: { signed_out: (name) => `로그인이 만료되었습니다. 갱신하려면 ${name}에서 다시 로그인하세요.`, locked: () => "서버가 이 로그인 정보가 든 키체인을 열 수 없습니다.", failed: (name) => `${name} 사용량을 읽지 못했습니다.`,
    slow_down: () => "방금 많이 물어봐서 잠시 뒤에 다시 읽어요", down: (name) => `${name} 서버가 바쁘거나 멈췄습니다. 잠시 뒤 다시 시도하세요.`, timeout: (name) => `${name} 응답 시간이 초과되었습니다.`,
    offline: (name) => `이 PC에서 ${name}에 연결하지 못했습니다.`, unreadable: (name) => `${name}에서 Ovis가 읽을 수 없는 응답이 왔습니다.`,
    resting: () => "한도를 다 써서 쉬는 중", hub_signed_out: () => "허브에서 다시 로그인해야 해요", hub_refused: () => "허브 키가 거부되었어요", hub_down: () => "허브에 연결하지 못했어요", hub: () => "허브에서 이 계정을 읽지 못했습니다." },
  parts: { "Cursor models": "Cursor 모델", "Other models": "기타 모델" }, spare: "한도 초기화권", spareLeft: (n) => `${n}회 남음`, endsIn: (time) => `${time} 후 만료`, signInOver: "로그인이 만료되었습니다.", signInAgain: "다시 로그인",
  signInAgainTo: (name) => `${name}에 다시 로그인`, signInTo: (name) => `${name}에 로그인`, signInStarts: "이 PC에서 로그인을 시작하는 중…", signInPage: (name) => `${name}이(가) 로그인 페이지를 보여 주기를 기다리는 중…`, openAndSignIn: "로그인 페이지를 열고 로그인하세요.",
  openSignInPage: "로그인 페이지 열기", enterCode: "그 페이지에 이 일회용 코드를 입력하세요:", copyCode: "코드 복사", waitsForPage: "페이지에서 승인하기를 기다리는 중…", pasteCode: "페이지에 표시된 코드를 붙여 넣으세요", sendCode: "코드 보내기", codeFailed: "코드를 보내지 못했습니다",
  codeAgain: "로그인에서 코드를 다시 요청했습니다. 한 번 더 붙여 넣으세요.", signInEnds: "로그인을 마무리하는 중…", signedIn: (account) => account ? `${account}(으)로 로그인했습니다.` : "로그인했습니다.", notSignedIn: "로그인하지 않은 채 끝났습니다. 다시 시도하거나 터미널에서 로그인하세요.",
  signInFailed: "계정 로그인을 시작하지 못했습니다", signInLost: "로그인 진행 상황을 따라갈 수 없습니다. 터미널 열기를 선택해 그곳에서 시도하세요.", signInSlow: "로그인이 너무 오래 걸립니다. 터미널 열기를 선택해 그곳에서 시도하세요.", onlyInTerminal: "이 버전은 터미널에서만 로그인합니다. 터미널을 열어 마무리하세요.",
  inTerminal: "터미널 열기", finish: "완료",
};

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };

const STALE_AGE_MS = 10 * 60_000;

/** Hub-wide issues shown once at the top of the card and once in the strip, never repeated per account. */
export const hubProblemsOf = (services: readonly [string, readonly Account[]][]): ("hub_refused" | "hub_down")[] =>
  (["hub_refused", "hub_down"] as const).filter((kind) => services.some(([, accounts]) => accounts.some(({ problem }) => problem === kind)));

/** The reading's age when a card is older than ten minutes and not already showing it. */
export const ageOf = ({ read, off, pc, problem }: Account, now: number): string | null =>
  read !== null && now - read >= STALE_AGE_MS && !(off && pc !== null) && problem !== "slow_down" ? since(read, now) : null;

/** One status line for an account, shared by the card and the strip. `quiet`: soft colour, nothing red. */
export function noteOf(account: Account, now: number): { text: string; quiet: boolean } | null {
  const { problem, agent, read, until: at, renew } = account;
  if (!problem || problem === "hub_down" || problem === "hub_refused") return null;
  const wait = at && at > now ? until(at, now) : null;
  if (problem === "resting") return { text: wait ? `${t.usageProblem.resting()} · ${t.againIn(wait)}` : t.usageProblem.resting(), quiet: true };
  if (problem === "slow_down") {
    if (isFreshSlow(account, now)) return { text: since(read!, now), quiet: true };
    const text = wait ? t.slowDownIn(wait) : t.usageProblem.slow_down();
    return { text: read !== null ? `${text.replace(/\.$/, "")} · ${since(read, now)}` : text, quiet: true };
  }
  return { text: renew && problem === "signed_out" ? t.signInOver : t.usageProblem[problem](serviceOf(agent)), quiet: problem === "locked" };
}
