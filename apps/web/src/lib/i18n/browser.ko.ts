/**
 * Korean for the keys only the browser panel files use:
 * components/BrowserPanelFacts.tsx.
 * Register and fixed terms follow ../i18n.ko.ts; a key another feature also uses goes there.
 */
export const BROWSER_KO: Record<string, string> = {
  "About this page": "이 페이지 정보",
  "Served by": "제공하는 PC",
  "{pc}, over SSH": "{pc} (SSH 연결)",
  "Shown in": "보이는 곳",
  "This window, with this browser's own cookies and sign-ins": "이 창. 이 브라우저의 쿠키와 로그인 정보를 씁니다",
  "Held by tab": "연결된 탭",
  "{tab} in {workspace}": "{workspace}의 {tab}",
  "None: this window alone shows it": "없음. 이 창에서만 보입니다",
  "Closing it": "닫으면",
  "Closes the page in this window. What serves the page keeps running.": "이 창에서 페이지를 닫습니다. 페이지를 제공하는 서버는 계속 실행됩니다.",
  "Ends the page for that tab, and closes the SSH port Ovis opened for it once nothing else shows that port. What serves the page keeps running.": "그 탭의 페이지를 끝내고, 그 포트를 쓰는 다른 페이지가 없으면 Ovis가 이 페이지를 위해 연 SSH 포트를 닫습니다. 페이지를 제공하는 서버는 계속 실행됩니다.",
  "Ends the page for that tab. What serves the page keeps running.": "그 탭의 페이지를 끝냅니다. 페이지를 제공하는 서버는 계속 실행됩니다.",
  "Opening {address} on {pc}…": "{pc}의 {address} 여는 중…",
  "This page was closed.": "이 페이지는 닫혔습니다.",
  "{pc} already keeps as many pages as Ovis shows for one PC. Close one first.": "{pc}에 열어 둔 페이지가 PC 한 대의 한도에 이르렀습니다. 먼저 하나를 닫으세요.",
  "Ovis shows pages of this PC and of PCs connected over SSH. {pc} is reached another way.": "Ovis는 이 PC와 SSH로 연결한 PC의 페이지만 보여 줍니다. {pc} PC는 다른 방식으로 연결돼 있습니다.",
  "A page on a PC's localhost cannot be shown through the relay. Open Ovis at the PC's own address.": "PC의 localhost 페이지는 릴레이로는 보여 줄 수 없습니다. PC의 자체 주소로 Ovis를 여세요.",
  "This page is forwarded to the PC that runs Ovis. Open Ovis on that PC to see it.": "이 페이지는 Ovis를 실행하는 PC로 전달됩니다. 그 PC에서 Ovis를 열면 볼 수 있습니다.",
  "Ovis could not open an SSH port to {pc} for this page.": "이 페이지를 위한 {pc} SSH 포트를 열지 못했습니다.",
  "The pane this page was opened from is closed.": "이 페이지를 연 패널이 닫혔습니다.",
  "{pc} is disconnected.": "{pc} 연결이 끊겼습니다.",
  "Only the owner's own signed-in or paired devices can open a page of an SSH PC.": "SSH PC의 페이지는 소유자가 직접 로그인했거나 페어링한 기기에서만 열 수 있습니다.",
  "Update Ovis to open pages of other PCs.": "다른 PC의 페이지를 열려면 Ovis를 업데이트하세요.",
  "The page could not be opened.": "페이지를 열지 못했습니다.",
};
