import type { PageAct } from "../../../../packages/wire/v1.ts";
import { language } from "../words.ts";
import { t as all } from "./words.ts";
import { ja } from "./browser-words-ja.ts";
import { zh } from "./browser-words-zh.ts";

/** What a page did, on which PC. */
interface Did { name: string; folder: string; most: number; pc: string }

/** The words of a web page in the browser of a PC, fetched with it. */
const en = {
  address: "Address", addressSuch: "Search or type an address", pageBack: "Previous page", pageForward: "Next page", anAgent: "An agent",
  uses: (agent: string) => `${agent} is using it`, joins: "Press or type in the page to use it yourself",
  youUse: "You are using it", goesOnThen: (agent: string) => `${agent} cannot see it meanwhile, and goes on once you leave the page alone or send it a message`,
  waits: (agent: string) => `${agent} waits to go on here, and does so once you leave the page alone`, handTo: (agent: string) => `Hand it to ${agent}`,
  sayDone: (agent: string) => `When you are done, press this or just tell ${agent}. It cannot see the page until then`, goesOn: (agent: string) => `Ask in the chat, and ${agent} goes on with it`, closePage: "Close page",
  /** Of a PC with an older Ovis. */
  cannotSee: (agent: string) => `${agent} cannot see it meanwhile`, giveBack: "Give back",
  closeWindow: "Close window", backToPage: "The page opened this window. Closing it leads back there",
  says: (site: string) => `${site} says`, thisPage: "This page", yourAnswer: "Your answer", ok: "OK",
  leavesPage: "Leave this page?", mayBeLost: "What you wrote there may be lost.", stay: "Stay", leave: "Leave",
  yourChoice: "Your choice", notListed: (more: number) => `${more} more do not fit here. Close the list and type the first letters of one`,
  chooseFile: "Choose a file", chooseFiles: "Choose files", chooseFolder: "Choose a folder", noFolder: "The page wants a whole folder, which Ovis cannot give it.",
  fromDevice: "From this device…", onPc: (pc: string) => `Or one on ${pc}, by name or path`,
  uploading: "Uploading…", notUploaded: "Not uploaded. Try again.", tooLarge: (files: string) => `Too large: ${files}. A file may have 32 MB.`, onlySoMany: (n: number) => `A page can be given ${n} files at a time.`,
  did: {
    saving: ({ name }: Did) => `Saving ${name}…`, saved: ({ name, folder, pc }: Did) => `${name} is saved ${folder && `in ${folder} `}on ${pc}`, unsaved: ({ name, pc }: Did) => `${name} could not be saved on ${pc}`,
    large: ({ name, most }: Did) => `${name} is larger than ${most / 2 ** 30} GB and was not saved`, many: ({ most }: Did) => `A page may save ${most} files at a time. For more, press there again`,
    windows: ({ most }: Did) => `A page may have ${most} windows open. Close one before it opens another`, anew: ({ pc }: Did) => `The Ovis browser on ${pc} has a new profile. Sign in to your sites once more`,
    reopened: () => "Reopened after Ovis restarted. What was typed here is gone",
    near: () => "A window was closed: in your own Chrome Ovis does not open itself", warned: ({ pc }: Did) => `A window was closed: the Chrome on ${pc} warns of its site. Only you can go on there, in that Chrome itself`,
  },
  act: ({ kind, ends, why, name, chars, secret, box, down = 0, across = 0 }: PageAct): string => {
    const what = name ? `“${name}”` : "";
    const does = kind === "read" ? what ? `Read ${what}` : box ? "Read this part" : "Read the page" : kind === "screenshot" ? "Look at the whole page" : kind === "type" ? secret ? "Fill in a protected field" : `Type${chars ? ` ${chars} ${chars === 1 ? "letter" : "letters"}` : ""}${what && ` into ${what}`}`
      : kind === "hover" ? "Hover" : kind === "select" ? "Choose an option"
      : kind === "press" ? name ? `Press ${name}` : "Press a key" : kind === "scroll" ? Math.abs(across) > Math.abs(down) ? "Scroll sideways" : down < 0 ? "Scroll up" : "Scroll down" : kind === "navigate" ? name ? `Go to ${name}` : "Load the page" : kind === "close-window" ? "Close the window" : kind === "answer-dialog" ? "Answer the page" : kind === "give-files" ? what ? `Attach ${what}` : "Attach a file" : what ? `Press ${what}` : "Press here";
    return ends === "failed" ? `${does}: ${why === "missing" ? "not on the page" : why === "hidden" ? "not shown" : why === "covered" ? "something covers it" : why === "unloaded" ? "did not load" : why === "dialog" ? "the page asks something first" : "did not work"}` : ends === "stopped" ? `${does}: stopped` : does;
  },
  keyboard: "Keyboard",
  ovisBrowser: "Ovis browser", whichBrowser: "Which browser", opensIn: "Open this page in", awayNow: (pc: string) => `${pc} · does not answer`, connectChrome: "Connect my browser…", chromeSettings: "Settings of my browsers…",
  ownChrome: "My Chrome", inOwnChrome: (pc: string) => `In your own Chrome on ${pc}, as you are signed in there`, chromeAway: (pc: string) => `${pc} does not answer. It may be asleep. The page goes on once it is back.`,
  terminalClosed: "The terminal it was opened from is closed",
  ended: {
    there: (pc: string) => `This page ended in the Chrome on ${pc}: its tab was closed there, or “Cancel” was pressed. Tabs of Ovis that are left there are yours to close.`, closed: (pc: string) => `The Chrome on ${pc} was closed, and this page with it.`,
    away: (pc: string) => `${pc} did not answer for a long time, so this page is not waited for any more.`,
    warned: (pc: string) => `The Chrome on ${pc} warns of this site, as where its certificate is wrong, so the page was closed. Only you can go on there, in that Chrome itself.`,
  },
  tabs: "Open pages", newTab: "New tab", openTab: "Open a new tab", closeTab: (name: string) => `Close ${name}`, agentHas: "An agent has it", asksYou: "Waits for you", foldAway: "Fold away",
  noPage: "No page is open here yet", opensOn: (pc: string) => `Type an address or a search above, and it opens in the browser of ${pc}.`, showsToo: (agent: string) => `A page that ${agent} opens shows here, too.`,
  pageClosed: "This page is closed.", onlyWatches: "This device may only watch, and is not shown the page.",
  keysGoThere: (key: string) => `The page. What you type goes there, and ${key} leads to its address`,
  lost: "Connection lost. Coming back…",
  notStarted: (name: string) => `${name} did not start on that PC. Ovis's log there says why.`,
  failed: {
    browser: "No browser started there. Check that Chrome, Edge or Brave is installed on that PC.", full: "That PC has as many pages open as it can. Close one first.", address: "This address does not open here. One that does is example.com.",
    gone: "The page was closed.", stuck: "The page does not answer, so nothing more is sent to it just now.", file: "The page did not get that file. Check that it is there and that Ovis may open it.", chrome: "Your own Chrome does not answer just now. The settings of Ovis say why.", near: "In your own Chrome Ovis does not open itself: an agent could say yes to itself there.", failed: "That did not work. Try again.",
  },
};
export type Words = typeof en;

/** Whether a name ends in a consonant as Korean says it, which the word behind it goes by: of the agents' English names hardly one does. */
const closes = (name: string): boolean => { const last = name.charCodeAt(name.length - 1) - 0xac00; return last >= 0 && last < 11_172 ? last % 28 > 0 : /(?:cline|copilot)$/i.test(name); };
const does = (name: string): string => name + (closes(name) ? "이" : "가"), is = (name: string): string => name + (closes(name) ? "은" : "는");

const ko: Words = {
  address: "주소", addressSuch: "검색어나 주소", pageBack: "이전 페이지", pageForward: "다음 페이지", anAgent: "에이전트",
  uses: (agent) => `${does(agent)} 쓰는 중`, joins: "화면을 누르거나 글자를 치면 바로 직접 쓸 수 있어요",
  youUse: "내가 쓰는 중", goesOnThen: (agent) => `그동안 ${is(agent)} 이 화면을 보지 못해요. 손을 떼거나 대화로 말하면 이어서 해요`,
  waits: (agent) => `${does(agent)} 이어서 하려고 기다려요. 화면에서 손을 떼면 곧 이어서 해요`, handTo: (agent) => `${agent}에게 넘기기`,
  sayDone: (agent) => `다 하면 이 버튼을 누르거나 대화로 말해 주세요. 그때까지 ${is(agent)} 이 화면을 보지 못해요`, goesOn: (agent) => `대화에서 시키면 ${does(agent)} 이어서 써요`, closePage: "페이지 닫기",
  cannotSee: (agent) => `그동안 ${is(agent)} 이 화면을 보지 못해요`, giveBack: "돌려주기",
  closeWindow: "창 닫기", backToPage: "페이지가 연 창이에요. 닫으면 원래 페이지로 돌아가요",
  says: (site) => `${site}의 메시지`, thisPage: "이 페이지", yourAnswer: "답", ok: "확인",
  leavesPage: "이 페이지에서 나갈까요?", mayBeLost: "적어 둔 내용이 사라질 수 있어요.", stay: "머무르기", leave: "나가기",
  yourChoice: "고르기", notListed: (more) => `${more}개가 더 있어요. 목록을 닫고 앞 글자를 입력해 고르세요`,
  chooseFile: "파일 고르기", chooseFiles: "파일 고르기(여러 개도 돼요)", chooseFolder: "폴더 고르기", noFolder: "페이지가 폴더를 통째로 달라고 해요. Ovis는 폴더를 줄 수 없어요.",
  fromDevice: "이 기기에서…", onPc: (pc) => `또는 ${pc}에 있는 파일의 이름이나 경로`,
  uploading: "올리는 중…", notUploaded: "올리지 못했어요. 다시 해 보세요.", tooLarge: (files) => `너무 커요: ${files}. 파일 하나는 32MB까지예요.`, onlySoMany: (n) => `페이지에 한 번에 ${n}개까지 줄 수 있어요.`,
  did: {
    saving: ({ name }) => `${name} 파일을 저장하는 중…`, saved: ({ name, folder, pc }) => `${name} 파일을 ${pc}${folder && `의 ${folder}`}에 저장했어요`, unsaved: ({ name, pc }) => `${name} 파일을 ${pc}에 저장하지 못했어요`,
    large: ({ name, most }) => `${name} 파일은 ${most / 2 ** 30}GB보다 커서 저장하지 않았어요`, many: ({ most }) => `페이지는 파일을 한 번에 ${most}개까지 저장할 수 있어요. 더 받으려면 페이지에서 다시 눌러 주세요`,
    windows: ({ most }) => `페이지는 창을 ${most}개까지 열 수 있어요. 더 열려면 먼저 하나를 닫아 주세요`, anew: ({ pc }) => `${pc}의 Ovis 브라우저를 새로 만들었어요. 로그인해 둔 사이트에는 한 번 더 로그인해 주세요`,
    reopened: () => "Ovis가 다시 시작돼 페이지를 다시 열었어요. 적던 내용은 사라졌어요",
    near: () => "창 하나를 닫았어요. 내 Chrome에서 Ovis 화면은 열지 않아요", warned: ({ pc }) => `${pc}의 Chrome이 경고한 사이트라서 창 하나를 닫았어요. 꼭 필요하면 그 Chrome에서 직접 열어 주세요`,
  },
  act: ({ kind, ends, why, name, chars, secret, box, down = 0, across = 0 }) => {
    const what = name ? `‘${name}’` : "";
    const does = kind === "read" ? what ? `${what} 읽기` : box ? "이 부분 읽기" : "페이지 읽기" : kind === "screenshot" ? "페이지 전체 보기" : kind === "type" ? secret ? "보호된 칸 채우기" : `${what && `${what}에 `}${chars ? `${chars}자 ` : ""}입력`
      : kind === "hover" ? "마우스 올리기" : kind === "select" ? "옵션 선택하기"
      : kind === "press" ? name ? `${name} 키 누르기` : "키 누르기" : kind === "scroll" ? Math.abs(across) > Math.abs(down) ? "옆으로 스크롤" : down < 0 ? "위로 스크롤" : "아래로 스크롤" : kind === "navigate" ? name ? `${name} 열기` : "페이지 불러오기" : kind === "close-window" ? "창 닫기" : kind === "answer-dialog" ? "페이지의 질문에 답하기" : kind === "give-files" ? what ? `${what} 첨부하기` : "파일 첨부하기" : what ? `${what} 누르기` : "여기 누르기";
    return ends === "failed" ? `${does}: ${why === "missing" ? "페이지에 없어요" : why === "hidden" ? "보이지 않아요" : why === "covered" ? "다른 것에 가려져 있어요" : why === "unloaded" ? "불러오지 못했어요" : why === "dialog" ? "페이지가 먼저 답을 기다려요" : "하지 못했어요"}` : ends === "stopped" ? `${does}: 멈춤` : does;
  },
  keyboard: "키보드",
  ovisBrowser: "Ovis 브라우저", whichBrowser: "어느 브라우저에서 열지", opensIn: "이 페이지를 열 브라우저", awayNow: (pc) => `${pc} · 대답 없음`, connectChrome: "내 브라우저 연결…", chromeSettings: "내 브라우저 설정…",
  ownChrome: "내 Chrome", inOwnChrome: (pc) => `${pc}에 있는 내 Chrome이에요. 로그인해 둔 그대로 써요`, chromeAway: (pc) => `${pc}에서 대답이 없어요. 잠자는 중일 수 있어요. 돌아오면 이어서 해요.`,
  terminalClosed: "이 페이지를 연 터미널은 닫혔어요",
  ended: {
    there: (pc) => `${pc}의 Chrome에서 탭을 닫거나 ‘취소’를 눌러서 이 페이지가 끝났어요. 거기 남아 있는 Ovis 탭은 닫아도 돼요.`, closed: (pc) => `${pc}의 Chrome이 닫혀서 이 페이지도 닫혔어요.`,
    away: (pc) => `${pc}에서 오래 대답이 없어서 이 페이지는 더 기다리지 않아요.`,
    warned: (pc) => `${pc}의 Chrome이 이 사이트를 경고해서(인증서가 잘못된 경우 등) 페이지를 닫았어요. 꼭 필요하면 그 Chrome에서 직접 열어 주세요.`,
  },
  tabs: "열린 페이지", newTab: "새 탭", openTab: "새 탭 열기", closeTab: (name) => `${name} 닫기`, agentHas: "에이전트가 쓰고 있어요", asksYou: "내 답을 기다려요", foldAway: "접기",
  noPage: "아직 열린 페이지가 없어요", opensOn: (pc) => `위에 주소나 검색어를 적으면 ${pc}의 브라우저에서 열려요.`, showsToo: (agent) => `${does(agent)} 여는 페이지도 여기에 보여요.`,
  pageClosed: "닫힌 페이지예요.", onlyWatches: "이 기기는 보기만 할 수 있어서 페이지를 보여 주지 않아요.",
  keysGoThere: (key) => `페이지. 누르는 키는 페이지로 가고, ${key}은 주소로 가요`,
  lost: "연결이 끊겼어요. 다시 잇는 중…",
  notStarted: (name) => `그 PC에서 ${name} 브라우저를 시작하지 못했어요. 이유는 그 PC의 Ovis 로그에 있어요.`,
  failed: {
    browser: "그 PC에서 브라우저를 시작하지 못했어요. Chrome, Edge, Brave 중 하나가 설치되어 있는지 확인해 주세요.", full: "그 PC에서 열 수 있는 페이지를 다 썼어요. 먼저 다른 페이지를 닫아 주세요.", address: "여기서는 열 수 없는 주소예요. 예: example.com",
    gone: "페이지가 닫혔어요.", stuck: "페이지가 대답하지 않아서 지금은 더 보내지 않아요.", file: "페이지에 그 파일을 주지 못했어요. 파일이 있는지, Ovis가 열 수 있는 파일인지 확인해 주세요.", chrome: "내 Chrome이 지금 대답하지 않아요. 왜 그런지는 Ovis 설정에 있어요.", near: "내 Chrome에서 Ovis 화면은 열지 않아요. 에이전트가 거기서 스스로 허락할 수 있어서예요.", failed: "하지 못했어요. 다시 해 보세요.",
  },
};

export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };
