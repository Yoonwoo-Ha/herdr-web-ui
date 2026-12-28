import { language, t as all } from "../words.ts";
import { ja } from "./words-ja.ts";
import { zh } from "./words-zh.ts";

/** The words of the terminal, fetched with it. */
const en = {
  inputHeld: "Input held", confirmInput: "Waiting for the PC to confirm input…", checkInput: "Check the terminal",
  opensTerminal: "Opening the terminal…", comesBack: "Connection lost. Coming back…", heldTyped: "Typed while there was no connection, and not in the terminal yet:",
  unsureTyped: "This may or may not have been typed. Look at the terminal:", typeNow: "Type it now", drop: "Drop", notDrawn: "This terminal could not be drawn.", openAgain: "Open it again",
  asksSecret: "Not typed: the terminal asks for a password", notPut: "Not put in: another field is open by now", lineGone: "Not put in: another line stands there by now", lookFirst: "Several lines: look them over, then send", insertLine: "Put in without Enter", oneLine: "Not put in: of several lines each would run", ended: "This terminal was closed.", exited: "The program in this terminal has ended.",
  taken: "Another app has this terminal open.", openHere: "Open here", wantsCopy: "The program wants to copy to this device.", notCopied: "Not copied: the browser did not allow it", partCopied: "Only what shows is copied",
  cannotPaste: "Not pasted: the browser did not allow it", clipboardShut: "Not pasted: the browser blocks the clipboard here. Allow it in this site's settings.", nothingCopied: "Nothing to paste: the clipboard is empty", noKey: "For Ctrl or Alt keys, switch to the English keyboard or use the key bar's ^C.", uploading: "Uploading…", unread: (files: string) => `Left out, as it could not be read: ${files}`, tooLarge: (files: string) => `Too large to attach: ${files}. A file can have 32 MB.`, unchanged: (names: string) => `Goes unchanged, as this browser cannot turn HEIC into JPEG: ${names}. The place a photo was taken at may still be in it.`, notUploaded: "The file did not arrive",
  viewOf: (command: string) => `Opened for ${command}`, backToChat: "Back to chat",
  fitHere: "Make the terminal as large as this window", ownSize: "Give the terminal its own size back", forAll: "on the PC too", wraps: "Wrap to screen", ownWidth: "Original width", markStart: "Start of the mark",
  markEnd: "End of the mark", selectText: "Select text", quote: "Quote in message", isQuoted: "Added to the message draft", noQuote: "Not quoted: the draft is a command", tooLong: "Too long to quote: shorten the message or the selection", selectHere: "Select text as in a browser", findInTerminal: "Find in terminal", emptySearch: "Clear search", previousPlace: "Previous match", nextPlace: "Next match", notFoundNow: "Not now",
  inputLine: "Input line", typeLine: "Type a line…", password: "Password or PIN", neverKept: "Never kept", terminalKeys: "Terminal keys", showKeyboard: "Show keyboard", hideKeyboard: "Hide keyboard",
  arrowPad: "Arrow pad", replies: "Quick replies", noReplies: "No quick replies yet.", sentBefore: "Sent before", nothingSent: "Nothing sent to this PC's terminals from here yet.", clearSent: "Clear", paste: "Paste",
  enterKey: "Enter", clearLine: "Clear the line", pressKey: (key: string) => `Press ${key}`, keyLocked: (key: string) => `${key}, locked`, sendText: (text: string) => `Send ${text}`,
  typeText: (text: string) => `Type ${text}`,
  startedWith: (words: string) => `The agent has ended. It was started with: ${words}`, copyWords: "Copy message",
  keys: { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Backspace: "Backspace", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" } as Readonly<Record<string, string>>,
};
export type Words = typeof en;

const ko: Words = {
  inputHeld: "입력 보류 중", confirmInput: "PC에서 입력을 확인하는 중…", checkInput: "터미널을 확인하세요",
  opensTerminal: "터미널을 여는 중…", comesBack: "연결이 끊겼어요. 다시 잇는 중…", heldTyped: "연결이 없을 때 친 글이에요. 아직 터미널에 넣지 않았어요.", unsureTyped: "이 글이 들어갔는지 알 수 없어요. 터미널을 보세요.", typeNow: "지금 입력", drop: "버리기",
  notDrawn: "이 터미널을 화면에 그리지 못했어요.", openAgain: "다시 열기", asksSecret: "입력하지 않았어요. 터미널이 비밀번호를 묻고 있어요.", notPut: "넣지 않았어요. 그사이 입력하는 칸이 바뀌었어요.", lineGone: "넣지 않았어요. 그사이 다른 줄을 쓰고 있어요.", lookFirst: "여러 줄이에요. 확인하고 보내세요.", insertLine: "Enter 없이 넣기", oneLine: "넣지 않았어요. 여러 줄이면 줄마다 실행돼요.", ended: "이 터미널이 닫혔어요.", exited: "이 터미널의 프로그램이 끝났어요.",
  taken: "다른 앱이 이 터미널을 열고 있어요.", openHere: "여기서 열기", wantsCopy: "프로그램이 이 기기에 복사하려고 해요.", notCopied: "복사하지 못했어요. 브라우저가 막았어요.", partCopied: "보이는 부분만 복사했어요.", cannotPaste: "붙여넣지 못했어요. 브라우저가 막았어요.", clipboardShut: "붙여넣지 못했어요. 브라우저가 이 사이트의 클립보드를 막고 있어요. 사이트 설정에서 허용하세요.", nothingCopied: "붙여넣을 것이 없어요. 클립보드가 비어 있어요.", noKey: "Ctrl·Alt 조합은 영문 자판으로 바꾸거나 키 바의 ^C를 쓰세요.",
  viewOf: (command) => `${command} 때문에 열었어요`, backToChat: "대화로 돌아가기",
  uploading: "올리는 중…", unread: (files) => `읽지 못해 빠졌어요: ${files}`, tooLarge: (files) => `너무 커서 붙이지 못했어요: ${files}. 파일 하나는 32MB까지예요.`, unchanged: (names) => `이 브라우저는 HEIC를 JPEG로 바꾸지 못해 원본 그대로 보내요: ${names}. 찍은 장소가 들어 있을 수 있어요.`, notUploaded: "파일을 올리지 못했어요.", fitHere: "터미널을 이 창 크기로 맞추기", ownSize: "터미널을 원래 크기로", forAll: "PC에서도", wraps: "화면 폭에 맞춰 줄바꿈", ownWidth: "원래 폭으로 보기", markStart: "선택 시작", markEnd: "선택 끝",
  selectText: "텍스트 선택", quote: "메시지에 인용", isQuoted: "메시지 초안에 추가했어요", noQuote: "인용하지 않았어요. 초안이 명령이에요.", tooLong: "인용하기에 너무 길어요. 메시지나 선택을 줄이세요.", selectHere: "브라우저처럼 길게 눌러 선택하세요", findInTerminal: "터미널에서 찾기", emptySearch: "검색어 지우기", previousPlace: "이전 결과", nextPlace: "다음 결과", notFoundNow: "지금은 못 찾아요", inputLine: "입력 줄", typeLine: "한 줄 입력…", password: "비밀번호 또는 PIN",
  neverKept: "저장하지 않아요", terminalKeys: "터미널 키", showKeyboard: "키보드 보이기", hideKeyboard: "키보드 숨기기", arrowPad: "방향 패드", replies: "빠른 답장", noReplies: "아직 빠른 답장이 없어요.", sentBefore: "보낸 줄",
  nothingSent: "여기서 이 PC의 터미널로 보낸 줄이 아직 없어요.", clearSent: "지우기", paste: "붙여넣기", enterKey: "Enter", clearLine: "줄 지우기", pressKey: (key) => `${key} 누르기`, keyLocked: (key) => `${key}, 고정됨`,
  startedWith: (words) => `에이전트가 끝났어요. 시작할 때 준 메시지: ${words}`, copyWords: "메시지 복사",
  sendText: (text) => `${text} 보내기`, typeText: (text) => `${text} 입력`,
  keys: { ArrowUp: "위", ArrowDown: "아래", ArrowLeft: "왼쪽", ArrowRight: "오른쪽", Backspace: "지우기", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" },
};

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };
