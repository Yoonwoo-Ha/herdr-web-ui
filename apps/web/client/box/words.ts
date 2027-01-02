import { language, t as all } from "../words.ts";
import { megabytes } from "./megabytes.ts";
import { ja } from "./words-ja.ts";
import { zh } from "./words-zh.ts";

/** The words of the boxes: files, what changed, a page of the PC, fetched with it. */
const en = {
  marks: { new: "New file", changed: "Changed since the last commit" },
  show: "Show", files: "Files", changesTab: "Changes", documents: "Documents", documentsOnly: "Documents only", noDocuments: "No Markdown files in this folder.", firstDocuments: (n: number) => `Only the first ${n} documents were looked at. The others are found from a folder further down.`, homeFolder: "Home folder", readAgain: "Read the list again", openFiles: "Open files", closeFile: (name: string) => `Close ${name}`,
  compare: "Compare", staged: "Staged", commits: "Commits", branch: "Branch", fromCommit: "From commit", toCommit: "To commit", baseBranch: "Compare with branch", mainBranch: "Main branch", foldAround: "One line around each change", nameCommit: "Say which commit to begin with, then press Compare.", noBranch: "No branch", hideTests: "Hide test files", showTests: "Show test files", noTests: "No test files among these", testsHidden: (n: number) => `${n} test ${n === 1 ? "file" : "files"} hidden`, onlyTests: "Only test files changed here.",
  foldAll: "Close all folders", unfoldAll: "Open all folders", oneColumn: "One below the other", twoColumns: "Side by side", noRoom: "Side by side needs a wider box", findInLines: "Find in these lines", previous: "Previous match", nextMatch: "Next match", closeSearch: "Close the search", noMatch: "No matches", matchOf: (n: number, all: number) => `${n} of ${all}`, copyPatch: "Copy patch", emptyFile: "This file is empty.",
  findFile: "Find a file by its name", newFile: "New file", newFolder: "New folder", make: "Make", nameOfNew: "Name, or folder/name", showHidden: "Show hidden files", hideHidden: "Hide hidden files", onlyHidden: "Only hidden files",
  notMade: "This could not be made.", noneNamed: "No matching files.", severalNamed: (name: string, isFolder: boolean) => `Several ${isFolder ? "folders" : "files"} are named ${name}:`, moreNamed: "There are more.", bestNamed: (n: number) => `Only the best ${n} are looked at. Type more of the name.`, emptyFolder: "Empty",
  openFile: (name: string) => `Open ${name}`, notCommitted: "Working tree", comparedWith: (main: string) => `Compared with ${main}`, viewed: "Viewed", viewedFile: (name: string) => `Viewed: ${name}`, seenOf: (n: number, all: number) => `${n} of ${all} viewed`, nothingChanged: "Nothing has changed.", reading: "Read", source: "Source", contents: "Contents", longToRead: "This text takes too long to lay out, so its source is shown.", noWrap: "Do not wrap lines",
  page: "Page", scriptsOff: "Scripts in this page are off.", scriptsSend: "While they run, this page can send out what is in it and in files of its folder.", runScripts: "Run scripts", tookKeyboard: "This page took the keyboard, so its scripts are off again.",
  longToColour: "This is too long to be shown in colours.",
  onlyBeginning: (here: number, all: number) => `Only the first ${megabytes(here, Math.round)} of ${megabytes(all, Math.ceil)} are shown. Download the file to read all of it.`,
  noLine: (line: number, all: number) => `This file has ${all} ${all === 1 ? "line" : "lines"}; there is no line ${line}.`, notShownHere: (line: number) => `Line ${line} is not in the part shown here.`,
  pageOf: (n: number, all: number) => `Page ${n} of ${all}`, goToPage: (n: number) => `Go to page ${n}`, firstPages: (n: number) => `Only the first ${n} pages are shown.`, pictureLeftOut: "A picture on this page is too large to be shown.", pageNotShown: "This page cannot be shown.",
  copyPath: "Copy path", download: "Download", openAlone: "Open in a tab of its own", openRaw: "Open raw file", copyLink: "Copy link", large: "Show on the whole page", besidePane: "Show beside the pane", reopenBox: "Reopen what was closed last", notShown: "Ovis cannot show this file.", unchanged: (n: number) => `${n} unchanged ${n === 1 ? "line" : "lines"}`,
  downloading: "Downloading…",
  downloaded: { saved: "Saved to Downloads.", again: "The file is here. Press Download once more.", too_large: "Too large to save on the phone. Download it on the PC.", update: "Update the Ovis app to download files.", failed: "Could not save the file." },
  lineAt: { added: (n: number) => `Added line ${n}`, removed: (n: number) => `Removed line ${n}`, unchanged: (n: number) => `Unchanged line ${n}` }, pickLine: "Pick a line to add a note.",
  pickByKeys: "Arrow keys pick one, Enter writes.", addNote: "Add a note", note: "Note", aboutThisLine: "What should the agent know about this line?", addToMessage: "Add to next message",
  noteAdded: (chat: string) => `Note added. It goes first in your next message to “${chat}”.`, noteNotKept: "This note could not be saved on this device.", viewLarger: "View larger", onItsOwn: "Show on its own below", closeAll: "Close all", pin: "Keep it here", unpin: "Do not keep it here",
  widthOfBoxes: "Width of the boxes. Drag it, or double-click to put it back", heightOfBoxes: "Height of these two boxes. Drag it, or double-click to make them even", reload: "Load again", whichPage: "Address on this PC", onlyLocalPages: "Only a page this PC serves opens here, such as localhost:5173.",
  notFramed: "This page comes over http, and a browser does not show it inside Ovis, which came over https.", onOtherPc: (name: string) => `Only ${name} itself reaches this page.`, inBrowserOf: (name: string) => `Open it in the browser of ${name}`, showsNoPage: (name: string) => `The Ovis of ${name} is too old to show web pages here. Update it there first.`, save: "Save", saving: "Saving…",
  notSaved: "Not saved.", dropEdit: "Drop what you changed?", changedMeanwhile: "This file has changed on the PC meanwhile. Which one shall stay?", yours: "Yours", onThePc: "On the PC",
  fromLine: (n: number) => `from line ${n}`, putMine: "Save mine over it", takeTheirs: "Take the PC's, drop mine", goOnEditing: "Go on editing", helper: "Helper",
  folderAbove: "Folder above", andMore: "There are more.",
  noFile: {
    connection: "No connection.", failed: "This could not be read.", not_found: "There is no such file.", secret: "Ovis does not open keys, passwords and its own records.", too_large: "This text is too long to show here.",
    not_allowed: "The PC does not allow it.", exists: "Something of this name is there already.", invalid: "This is no name for a file or a folder.", linked: "This file has a second name on the disk, so Ovis does not open it.", older: "The Ovis on this PC is too old to compare these. Update it there first.", no_commit: "This repository has no such commit.", no_file: "This is no ordinary file.", moved: "The file was replaced just now. Try again.",
    outside: "Only a file below this terminal's folder can be edited.", git_unavailable: "git is not installed on this PC.", no_repository: "This folder is in no Git repository.", not_trusted: "Git does not trust this folder, as it belongs to another user.", no_base: "This repository has no main branch to compare with.", no_shared: "That branch shares no history with this one.", too_slow: "Git did not answer in time.", read_only: "This device may only watch.", drive_only: "Only a device that is signed in may do this.", elsewhere: "This PC is reached through herdr-core: this cannot be done with its files here.",
    ovis_missing: "The PC with this file is reached through herdr-core: its files open here only if Ovis runs there too, and none was found.", ovis_off: "Ovis does not run on the PC with this file. Start it there to open its files here.", ovis_old: "The Ovis on the PC with this file is too old to open its files here. Update it there first.",
  },
};
export type Words = typeof en;

const ko: Words = {
  marks: { new: "새 파일", changed: "마지막 커밋 뒤에 바뀜" },
  show: "보기", files: "파일", changesTab: "변경 사항", documents: "문서", documentsOnly: "문서만", noDocuments: "이 폴더에 Markdown 문서가 없어요.", firstDocuments: (n) => `문서가 많아 앞의 ${n}개만 찾아봤어요. 나머지는 하위 폴더를 열어 찾아보세요.`, homeFolder: "홈 폴더", readAgain: "목록 새로 고침", openFiles: "열린 파일", closeFile: (name) => `${name} 닫기`,
  compare: "비교", staged: "스테이징됨", commits: "커밋", branch: "브랜치", fromCommit: "시작 커밋", toCommit: "끝 커밋", baseBranch: "비교할 브랜치", mainBranch: "메인 브랜치", foldAround: "바뀐 곳 주위는 한 줄만", nameCommit: "시작 커밋을 적고 비교를 누르세요.", noBranch: "브랜치 없음", hideTests: "테스트 파일 숨기기", showTests: "테스트 파일 보기", noTests: "여기에는 테스트 파일이 없어요", testsHidden: (n) => `테스트 파일 ${n}개 숨김`, onlyTests: "테스트 파일만 바뀌었어요.",
  foldAll: "폴더 모두 접기", unfoldAll: "폴더 모두 펼치기", oneColumn: "위아래로 보기", twoColumns: "나란히 보기", noRoom: "나란히 보려면 상자가 더 넓어야 해요", findInLines: "바뀐 줄에서 찾기", previous: "이전 결과", nextMatch: "다음 결과", closeSearch: "찾기 닫기", noMatch: "결과 없음", matchOf: (n, all) => `${all}개 중 ${n}번째`, copyPatch: "패치 복사", emptyFile: "빈 파일이에요.",
  findFile: "파일 이름으로 찾기", newFile: "새 파일", newFolder: "새 폴더", make: "만들기", nameOfNew: "이름, 또는 폴더/이름", showHidden: "숨김 파일 보기", hideHidden: "숨김 파일 숨기기", onlyHidden: "숨김 파일만 있음", notMade: "만들지 못했어요.", noneNamed: "맞는 파일이 없어요.", severalNamed: (name, isFolder) => `이름이 ${name}인 ${isFolder ? "폴더가" : "파일이"} 여러 개예요:`, moreNamed: "더 있어요.",
  bestNamed: (n) => `가장 잘 맞는 ${n}개까지만 봐요. 이름을 더 적어 보세요.`, emptyFolder: "비어 있음", openFile: (name) => `${name} 열기`, notCommitted: "작업 트리", comparedWith: (main) => `비교 기준: ${main}`, viewed: "확인함", viewedFile: (name) => `확인함: ${name}`, seenOf: (n, all) => `${all}개 중 ${n}개 확인`, nothingChanged: "바뀐 것이 없어요.", reading: "읽기", source: "원문", contents: "목차", longToRead: "글이 길어서 정리해 보여 주는 데 오래 걸려요. 그래서 원문을 보여 줘요.",
  page: "페이지", scriptsOff: "이 페이지의 스크립트는 꺼져 있어요.", scriptsSend: "실행되는 동안에는 이 페이지가 자기 내용과 폴더에 있는 파일을 밖으로 보낼 수 있어요.", runScripts: "스크립트 실행", tookKeyboard: "이 페이지가 키보드를 가져가서 스크립트를 다시 껐어요.",
  longToColour: "너무 길어서 색 없이 보여 줘요.",
  onlyBeginning: (here, all) => `전체 ${megabytes(all, Math.ceil)} 중 처음 ${megabytes(here, Math.round)}만 보여요. 모두 읽으려면 파일을 내려받으세요.`,
  noLine: (line, all) => `이 파일은 ${all}줄이에요. ${line}번째 줄은 없어요.`, notShownHere: (line) => `여기 보이는 부분에는 ${line}번째 줄이 없어요.`,
  pageOf: (n, all) => `${all}쪽 중 ${n}쪽`, goToPage: (n) => `${n}쪽으로 가기`, firstPages: (n) => `처음 ${n}쪽만 보여요.`, pictureLeftOut: "이 쪽에 있는 그림이 너무 커서 보여 줄 수 없어요.", pageNotShown: "이 쪽은 보여 줄 수 없어요.",
  noWrap: "줄 바꿈 끄기", copyPath: "경로 복사", download: "내려받기", openAlone: "새 탭에서 열기", openRaw: "원본 파일 열기", copyLink: "링크 복사", large: "크게 보기", besidePane: "패널 옆에 보기", reopenBox: "방금 닫은 것 다시 열기", notShown: "Ovis가 보여 줄 수 없는 파일이에요.", unchanged: (n) => `그대로인 줄 ${n}개`, downloading: "내려받는 중…",
  downloaded: { saved: "다운로드 폴더에 저장했어요.", again: "파일을 받았어요. 내려받기를 한 번 더 눌러 주세요.", too_large: "휴대폰에 저장하기에는 너무 커요. PC에서 내려받으세요.", update: "Ovis 앱을 업데이트하면 파일을 내려받을 수 있어요.", failed: "파일을 저장하지 못했어요." },
  lineAt: { added: (n) => `추가된 줄 ${n}`, removed: (n) => `삭제된 줄 ${n}`, unchanged: (n) => `변경 없는 줄 ${n}` }, pickLine: "메모할 줄을 선택하세요.", pickByKeys: "화살표 키로 고르고 Enter로 씁니다.", addNote: "메모 추가", note: "메모",
  aboutThisLine: "이 줄에 대해 에이전트가 알아야 할 점은?", addToMessage: "다음 메시지에 추가", noteAdded: (chat) => `메모를 추가했습니다. “${chat}”에 보내는 다음 메시지 맨 앞에 들어갑니다.`, noteNotKept: "이 기기에 메모를 저장할 수 없습니다.", viewLarger: "크게 보기", onItsOwn: "아래에 따로 보기", closeAll: "모두 닫기", pin: "여기에 고정", unpin: "고정 풀기",
  widthOfBoxes: "상자 너비. 끌어서 바꾸고, 두 번 누르면 처음대로", heightOfBoxes: "위아래 상자 높이. 끌어서 바꾸고, 두 번 누르면 반반으로", reload: "다시 불러오기", whichPage: "이 PC에서의 주소", onlyLocalPages: "이 PC가 띄운 페이지만 여기서 열려요. 예: localhost:5173", notFramed: "http로 오는 페이지라서, https로 연 Ovis 안에는 브라우저가 보여 주지 않아요.",
  onOtherPc: (name) => `${name}에서만 열리는 페이지예요.`, inBrowserOf: (name) => `${name}의 브라우저에서 열기`, showsNoPage: (name) => `${name}의 Ovis가 이전 버전이라 여기서 웹 페이지를 보여 주지 못해요. 먼저 그 PC의 Ovis를 업데이트해 주세요.`, save: "저장", saving: "저장하는 중…", notSaved: "저장하지 못했어요.", dropEdit: "고친 내용을 버릴까요?", changedMeanwhile: "그사이 PC에서 이 파일이 바뀌었어요. 어느 쪽을 남길까요?", yours: "내가 고친 것",
  onThePc: "PC에 있는 것", fromLine: (n) => `${n}번째 줄부터`, putMine: "내 것으로 저장", takeTheirs: "PC의 것을 쓰고 내 것은 버리기", goOnEditing: "계속 고치기", helper: "도우미",
  folderAbove: "위 폴더", andMore: "더 있어요.",
  noFile: {
    connection: "연결이 없어요.", failed: "읽지 못했어요.", not_found: "그런 파일이 없어요.", secret: "키, 비밀번호, Ovis의 기록은 열지 않아요.", too_large: "여기서 보기에는 너무 긴 글이에요.",
    not_allowed: "PC가 허락하지 않아요.", exists: "같은 이름이 이미 있어요.", invalid: "파일이나 폴더에 쓸 수 없는 이름이에요.", linked: "디스크에 이름이 둘인 파일이라 Ovis가 열지 않아요.", older: "이 PC의 Ovis가 이전 버전이라 비교하지 못해요. 먼저 그 PC의 Ovis를 업데이트해 주세요.", no_commit: "이 저장소에 그런 커밋이 없어요.", no_file: "보통 파일이 아니에요.", moved: "파일이 방금 다른 것으로 바뀌었어요. 다시 해 보세요.",
    outside: "이 터미널의 폴더 아래에 있는 파일만 고칠 수 있어요.", git_unavailable: "이 PC에 git이 설치되어 있지 않아요.", no_repository: "Git 저장소가 아닌 폴더예요.", not_trusted: "다른 사용자의 폴더라서 Git이 믿지 않아요.", no_base: "견주어 볼 메인 브랜치가 없어요.", no_shared: "그 브랜치는 지금 브랜치와 공유하는 이력이 없어요.", too_slow: "Git이 제때 대답하지 않았어요.", read_only: "이 기기는 보기만 할 수 있어요.", drive_only: "로그인한 기기만 할 수 있어요.", elsewhere: "herdr-core로 연결된 PC라서 여기서는 그 PC의 파일로 이 일을 할 수 없어요.",
    ovis_missing: "이 파일은 herdr-core로 연결된 PC에 있어요. 그 PC에도 Ovis가 실행 중이어야 여기서 열 수 있는데, 설치된 Ovis를 찾지 못했어요.", ovis_off: "이 파일이 있는 PC에서 Ovis가 실행되고 있지 않아요. 그 PC에서 Ovis를 시작하면 열 수 있어요.", ovis_old: "이 파일이 있는 PC의 Ovis가 이전 버전이라 여기서 열지 못해요. 먼저 그 PC의 Ovis를 업데이트해 주세요.",
  },
};

/** Every word this part says: its own, and those all of Ovis has. */
export const t = { ...all, ...language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en };
