import { language, t as all } from "../words.ts";
import { ja } from "./words-ja.ts";
import { zh } from "./words-zh.ts";

/** The words of the chat and its composer, fetched with it. */
const en = {
  typeNumber: (range: string) => `Type ${range} to choose…`, typeNumberOrWords: (range: string) => `Type ${range} or your own reply…`, typeNumbers: "Type the numbers you choose, e.g. 1 3", typeAnswer: "Type your reply…",
  answerAbove: "Answer on the card above", allowsNothing: "Not sent: nothing typed here allows anything. Answer on the card above.", asMessage: "Send as a message", skipped: "Skipped",
  chooseFirst: (range: string) => `Choose one of the options above: type ${range}.`, seeTerminal: "See the terminal", findInChat: "Search conversation", empty: "Nothing said yet.", begins: (agent: string, folder: string) => `What should ${agent} do in ${folder}?`, older: "Show earlier messages", between: "Messages in between are left out. Show more",
  chatFailed: "The conversation could not be read.", fromScreen: "No record of this conversation was found. This is the terminal's text.", newBelow: "New below", toMine: "To my message above", toMyLast: "To my last message", isLate: "The chat is behind", workingNow: "Working…", compactsNow: "Compacting the conversation…", noPc: "Can't reach the PC. Reconnecting…",
  did: { edit: "Edited", write: "Wrote", read: "Read", search: "Searched", command: "Ran", plan: "Updated the plan", ask: "Asked you", helper: "Handed to a helper" }, does: { edit: "Editing", write: "Writing", read: "Reading", search: "Searching", command: "Running", plan: "Updating the plan", ask: "Asking you", helper: "A helper works" }, /** Of a step that waits for a yes. */ waits: { edit: "Edit", write: "Write", read: "Read", search: "Search", command: "Command", plan: "Plan", ask: "Question", helper: "Helper" },
  files: (edited: number, read: number) => { const n = edited || read; return `${n} ${n === 1 ? "file" : "files"} ${edited ? "edited" : "read"}${edited && read ? `, ${read} read` : ""}`; }, searches: (n: number) => n === 1 ? "1 search" : `${n} searches`, lookups: (n: number) => n === 1 ? "1 web lookup" : `${n} web lookups`,
  commands: (n: number) => n === 1 ? "1 command" : `${n} commands`, helpers: (n: number) => n === 1 ? "1 helper" : `${n} helpers`, times: (name: string, n: number) => `${name} ×${n}`, tools: (n: number, beside: boolean) => beside ? `${n} other tools` : `${n} tools`, inAll: (time: string, alone: boolean) => alone ? `${time} in all` : `(${time} in all)`, worked: "Worked", workedFor: (time: string) => `Worked ${time}`, thought: "Thought", filesChanged: (n: number) => n === 1 ? "1 file changed" : `${n} files changed`, failedTool: "failed",
  nothingMore: "There is nothing more.", fromSession: (name?: string) => name ? `Message from another session: ${name}` : "Message from another session", taskEnded: "Background task ended",
  noReport: "The task reported no result.", endedAs: { failed: "failed", cancelled: "cancelled" }, newerEntry: "This version of Ovis cannot show this entry. See the terminal.", stoppedHere: "Stopped", cutHere: "The answer was cut off here: its program ended, or the disk of the PC is full.", compacted: "Conversation compacted", showSummary: "Show summary", hideSummary: "Hide summary",
  requestFailed: "Request failed", triedAgain: (n: number) => n === 1 ? "A request failed, then it was tried again" : `${n} requests failed, then it was tried again`, chartOpens: "Open file", footnote: (n: number) => `Footnote ${n}`, toFootnote: (n: number) => `Back to footnote ${n} in the text`, limit: "Usage limit reached", messageTo: (name: string) => `Message ${name}…`, removeFile: (name: string) => `Remove ${name}`, image: (n: number) => `Image ${n}`, heldOnceRead: "Held once its files are read", goesOnceRead: "Goes once its files are read", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, asText: "Paste as text",
  cutOff: (n: number) => `${n.toLocaleString()} characters of the paste did not fit: a message holds 20,000.`, closeList: "Close the list", commandList: "Commands", fileList: "Files", noCommand: "No command matches. Keep typing, or change the word.", signsLeft: (n: number) => `${n} characters left`, noneLeft: (most: number) => `${most.toLocaleString()}-character limit`,
  tooMuch: (most: number) => `This does not fit: a message has ${most.toLocaleString()} characters at most.`, discard: "Discard", notHeld: "Not held: this device could not keep it.", stop: "Stop", stopping: "Stopping…", stopUnclear: "It may still be working. Look at the terminal.", notStopped: "Not stopped: the PC cannot be reached.",
  sent: "Sent", sending: "Sending…", waitsForOne: "Waits for the one before it", waitsTurn: (n: number) => n === 1 ? "Waits its turn" : `${n} messages wait their turn`, notRead: (agent: string, n: number) => n === 1 ? `${agent} has not read this yet` : `${agent} has not read ${n} messages yet`, clearAndSend: "Clear it and send", opensThere: "It goes on in the terminal.", answersThere: "Its answer is in the terminal.",
  why: {
    question: "Not sent: a question waits for an answer.", draft: "Not sent: somebody's words stand in the terminal's input line.", no_input: "Not sent: the terminal shows another view.",
    no_agent: "Not sent: no agent runs here.", conversation: "Not sent: the terminal went on to another conversation.", working: "Not done: the agent works. Try again when it rests.", failed: "Not sent.",
    not_installed: "Not sent: Collie works with Claude Code, which is not on this PC. Install it, then send this again.", signed_out: "Not sent: nobody is signed in to Claude Code on this PC. Run “claude auth login” in a terminal there, then send this again.",
    linked: "Not sent: a file that Collie reads at its start, as MEMORY.md in its folder ovis-collie, is a link or somebody else's. Put an ordinary file in its place, then send this again.",
  },
  asksCollie: "What can Collie do for you?", allowsWhat: "What Collie does without asking", allowsAbout: "This holds at once, also for what Collie asks now. It always asks where keys lie, and notes by itself what it is to remember unless it asks first.", allowsFailed: "Not changed", allowsUnsure: "Changed? Not known", allows: { ask: { name: "Asks first", label: "Ask before anything but reading" }, small: { name: "Asks if it matters", label: "Ask before changes and the web" }, all: { name: "Never asks", label: "Do everything without asking" } }, collieMay: "Choose at the shield below how much Collie does without asking. What you ask Collie to remember is still known in a new conversation (/clear).", stopUnheard: "Collie may still be working, and has not heard this yet.",
  modelAndEffort: "Model and reasoning", changeModel: "Change the model", chooseModel: "Select model", effort: (level: string) => `Reasoning effort: ${level}`,
  changing: { model: "Changing the model…", effort: "Changing the reasoning level…" }, model: "Model", reasoning: "Reasoning", searchModels: "Search models", clearSearch: "Clear model search", allModels: "All models",
  favorites: "Favorites", filterModels: "Filter models", noFavorites: "Star a model to find it here.", star: (name: string) => `Add ${name} to favorites`, unstar: (name: string) => `Remove ${name} from favorites`,
  showLess: "Show less", allLines: (n: number) => `Show all ${n} lines`, wholeMessage: "Show full message", failedOnes: (n: number) => `${n} failed`, messagesGot: (n: number) => n === 1 ? "1 message received" : `${n} messages received`, tasksEnded: (n: number) => n === 1 ? "1 background task ended" : `${n} background tasks ended`,
  thinking: "Thinking", told: { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" }, usual: "Default",
  keepsModel: (agent: string) => `${agent} may also keep what you pick as its default for new sessions.`, readingModels: "Reading the models…", modelsUnread: "Could not read the agent's models.",
  changeUnclear: "The agent has not confirmed the change. Check its terminal.",
  notChanged: {
    question: "Not changed: a question waits for an answer.", draft: "Not changed: somebody's words stand in the terminal's input line.", no_input: "Not changed: the terminal shows another view.",
    no_agent: "Not changed: no agent runs here.", conversation: "Not changed: the terminal went on to another conversation.", working: "Not changed: the agent works. Try again when it rests.", failed: "Not changed.",
  },
};
export type Words = typeof en;

const ko: Words = {
  typeNumber: (range) => `${range} 중 하나를 입력…`, typeNumberOrWords: (range) => `${range} 또는 직접 답변 입력…`, typeNumbers: "고른 번호를 입력하세요. 예: 1 3", typeAnswer: "답변 입력…",
  answerAbove: "위 카드에서 답하세요", allowsNothing: "보내지 않았어요. 여기에 쓴 글로는 아무것도 허락되지 않아요. 위 카드에서 답하세요.", asMessage: "메시지로 보내기", skipped: "건너뜀",
  chooseFirst: (range) => `위 선택지 중 하나를 고르세요. ${range}를 입력하세요.`, seeTerminal: "터미널에서 보기", findInChat: "대화 검색", empty: "아직 나눈 말이 없어요.", begins: (agent, folder) => `${folder}에서 ${agent}에게 무엇을 맡길까요?`, older: "이전 대화 보기", between: "사이의 대화는 건너뛰었어요. 이어서 보기", chatFailed: "대화를 읽지 못했어요.", fromScreen: "이 대화의 기록을 찾지 못해 터미널의 글을 보여 줘요.",
  newBelow: "새 메시지", toMine: "위의 내 말로", toMyLast: "내 마지막 메시지로", isLate: "대화가 늦게 오고 있어요", workingNow: "작업 중…", compactsNow: "대화를 압축하는 중…", did: { edit: "편집함", write: "작성함", read: "읽음", search: "검색함", command: "실행함", plan: "계획 업데이트함", ask: "질문함", helper: "도우미에게 맡김" }, does: { edit: "편집 중", write: "작성 중", read: "읽는 중", search: "검색 중", command: "실행 중", plan: "계획 업데이트 중", ask: "질문 중", helper: "도우미 작업 중" }, waits: { edit: "편집", write: "작성", read: "읽기", search: "검색", command: "명령", plan: "계획", ask: "질문", helper: "도우미" }, noPc: "PC에 닿지 않아요. 다시 연결하는 중…",
  files: (edited, read) => edited ? `파일 ${edited}개 편집${read ? `, ${read}개 읽음` : ""}` : `파일 ${read}개 읽음`, searches: (n) => `검색 ${n}회`, lookups: (n) => `웹 조회 ${n}회`, commands: (n) => `명령 ${n}개`, helpers: (n) => `도우미 ${n}명`, times: (name, n) => `${name} ${n}회`, tools: (n, beside) => `${beside ? "다른 " : ""}도구 ${n}개`, inAll: (time, alone) => alone ? `전체 ${time}` : `(전체 ${time})`, worked: "작업함", workedFor: (time) => `${time} 작업`, thought: "생각함", filesChanged: (n) => `파일 ${n}개 변경됨`, failedTool: "실패",
  nothingMore: "더 볼 것이 없어요.", fromSession: (name) => name ? `다른 세션에서 온 메시지: ${name}` : "다른 세션에서 온 메시지", taskEnded: "백그라운드 작업 끝남", noReport: "작업이 결과를 남기지 않았어요.", endedAs: { failed: "실패", cancelled: "취소됨" },
  newerEntry: "이 버전의 Ovis는 보여 줄 수 없는 항목이에요. 터미널에서 보세요.", stoppedHere: "중지됨", cutHere: "답이 여기서 끊겼어요. 프로그램이 꺼졌거나 PC의 디스크가 가득 찼어요.", compacted: "대화가 압축됨", showSummary: "요약 펼치기", hideSummary: "요약 접기", requestFailed: "요청 실패", triedAgain: (n: number) => `요청 ${n}번이 실패해 다시 시도했어요`, chartOpens: "파일 열기", footnote: (n) => `각주 ${n}`, toFootnote: (n) => `본문의 각주 ${n} 자리로 돌아가기`, limit: "사용 한도에 닿았어요", messageTo: (name) => `${name}에게 메시지…`, removeFile: (name) => `${name} 빼기`, image: (n) => `이미지 ${n}`, heldOnceRead: "파일을 다 읽으면 붙잡아 둬요", goesOnceRead: "파일을 다 읽으면 보내요", unread: (files) => `읽지 못해 빠졌어요: ${files}`, tooLarge: (files) => `너무 커서 붙이지 못했어요: ${files}. 파일 하나는 32MB까지예요.`, asText: "텍스트로 붙여넣기",
  cutOff: (n) => `붙여넣은 내용 중 ${n.toLocaleString()}자가 들어가지 않았습니다. 메시지는 20,000자까지 담을 수 있습니다.`, closeList: "목록 닫기", commandList: "명령", fileList: "파일", noCommand: "일치하는 명령이 없습니다. 계속 입력하거나 단어를 바꿔 보세요.", signsLeft: (n) => `${n}자 남음`, noneLeft: (most) => `${most.toLocaleString()}자 한도`, tooMuch: (most) => `다 들어가지 않아요. 메시지는 ${most.toLocaleString()}자까지 쓸 수 있어요.`,
  discard: "버리기", notHeld: "이 기기에 저장하지 못해 붙잡아 두지 않았어요.", stop: "멈추기", stopping: "멈추는 중…", stopUnclear: "아직 일하고 있을 수 있어요. 터미널을 보세요.", notStopped: "못 멈췄어요. PC에 연결할 수 없어요.", sent: "보냈어요", sending: "보내는 중…", waitsForOne: "앞 메시지를 기다려요", waitsTurn: (n) => n === 1 ? "차례를 기다려요" : `메시지 ${n}개가 차례를 기다려요`, notRead: (agent, n) => n === 1 ? `${agent}가 아직 읽지 않았어요` : `${agent}가 메시지 ${n}개를 아직 읽지 않았어요`, clearAndSend: "지우고 보내기", opensThere: "터미널에서 이어져요.", answersThere: "답은 터미널에 있어요.",
  why: {
    question: "못 보냈어요. 답을 기다리는 질문이 있어요.", draft: "못 보냈어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 보냈어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 보냈어요. 여기에 에이전트가 없어요.", conversation: "못 보냈어요. 터미널이 다른 대화로 넘어갔어요.", working: "못 바꿨어요. 에이전트가 일하는 중이에요. 쉴 때 다시 하세요.", failed: "못 보냈어요.",
    not_installed: "못 보냈어요. 콜리가 쓰는 Claude Code가 이 PC에 없어요. 설치한 뒤 다시 보내세요.", signed_out: "못 보냈어요. 콜리가 쓰는 Claude Code에 로그인되어 있지 않아요. 터미널에서 claude auth login을 실행한 뒤 다시 보내세요.",
    linked: "못 보냈어요. ovis-collie 폴더의 MEMORY.md처럼 콜리가 처음에 읽는 파일이 링크이거나 다른 사용자의 것이에요. 보통 파일로 바꾼 뒤 다시 보내세요.",
  },
  asksCollie: "콜리에게 무엇을 맡길까요?", allowsWhat: "콜리가 묻지 않고 하는 일", allowsAbout: "고르면 지금 묻는 것에도 바로 적용돼요. 키가 있는 곳은 늘 물어요. 기억은 ‘먼저 묻기’가 아니면 스스로 적어요.", allowsFailed: "못 바꿨어요", allowsUnsure: "바뀌었는지 몰라요", allows: { ask: { name: "먼저 묻기", label: "읽기 말고는 모두 먼저 묻기" }, small: { name: "중요할 때만", label: "바꾸는 일과 인터넷 쓰는 일만 묻기" }, all: { name: "묻지 않기", label: "묻지 않고 모두 실행" } }, collieMay: "얼마나 묻고 할지는 아래 방패에서 골라요. 기억해 달라고 한 것은 새 대화(/clear)에서도 알아요.", stopUnheard: "아직 일하고 있을 수 있어요. 콜리가 아직 못 들었어요.",
  modelAndEffort: "모델과 추론", changeModel: "모델 바꾸기", chooseModel: "모델 고르기", effort: (level) => `추론 강도: ${level}`, changing: { model: "모델 바꾸는 중…", effort: "추론 강도 바꾸는 중…" }, model: "모델", reasoning: "추론 강도",
  searchModels: "모델 검색", clearSearch: "모델 검색어 지우기", allModels: "모든 모델", favorites: "즐겨찾기", filterModels: "모델 필터", noFavorites: "모델 옆의 별표를 누르면 여기에 나와요.", star: (name) => `${name} 즐겨찾기에 추가`,
  unstar: (name) => `${name} 즐겨찾기에서 빼기`, showLess: "접기", allLines: (n) => `${n}줄 모두 보기`, wholeMessage: "전체 메시지 보기", failedOnes: (n) => `실패 ${n}개`, messagesGot: (n) => `메시지 ${n}개 받음`, tasksEnded: (n) => `백그라운드 작업 ${n}개 끝남`, thinking: "생각",
  told: { note: "참고", tip: "팁", important: "중요", warning: "경고", caution: "주의" }, usual: "기본", keepsModel: (agent) => `${agent}는 고른 값을 새 세션의 기본값으로도 저장할 수 있어요.`, readingModels: "모델 목록을 읽는 중…",
  modelsUnread: "에이전트의 모델 목록을 읽지 못했어요.", changeUnclear: "바뀌었는지 확인하지 못했어요. 터미널을 확인하세요.",
  notChanged: {
    question: "못 바꿨어요. 답을 기다리는 질문이 있어요.", draft: "못 바꿨어요. 터미널 입력 줄에 누가 쓰던 글이 있어요.", no_input: "못 바꿨어요. 터미널에 다른 화면이 떠 있어요.",
    no_agent: "못 바꿨어요. 여기에 에이전트가 없어요.", conversation: "못 바꿨어요. 터미널이 다른 대화로 넘어갔어요.", working: "못 바꿨어요. 에이전트가 일하는 중이에요. 쉴 때 다시 하세요.", failed: "못 바꿨어요.",
  },
};

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };

/** How long something took, with its seconds, or its minutes where it took hours: `2m 36s`, `1h 10m`. */
export function spent(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  return [hours && t.hours(hours), minutes % 60 && t.minutes(minutes % 60), !hours && (seconds % 60 || !minutes) && t.seconds(seconds % 60)].filter((part) => typeof part === "string").join(" ");
}
