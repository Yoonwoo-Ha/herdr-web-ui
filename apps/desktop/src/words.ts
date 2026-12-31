import type { Has } from "../../cli/setup/former.ts";

/** All that the app says itself, in the languages of its pages. What stands in an Ovis page is that page's. */
const en = {
  start: {
    opening: "Opening Ovis…",
    where: "Where do you want to work?", here: "This computer", hereNote: "Agents work here.", elsewhere: "Connect to another PC", elsewhereNote: "Open a PC that already has Ovis.",
    counts: "Send anonymous usage counts", privacy: "Privacy policy",
    setsUp: "Setting up Ovis…", updates: "Updating Ovis…", moves: "Bringing your Ovis over…", steps: { core: "Terminals", ovis: "Ovis", start: "Start" },
    ready: "Ready", isOn: "Ovis is on", atSignIn: "It starts when you sign in to this computer", notAtSignIn: "It does not start by itself when you sign in", phone: "Connect a phone", begin: "Get started",
    moved: "Everything is as you left it", kept: { account: "Your sign-in", devices: "Paired phones", settings: "Settings", terminals: "Open terminals" },
    which: "Which Ovis do you want to keep?", whichNote: "This computer has two. Nothing of the other one is deleted.", ofApp: "The one from this app", has: ({ devices, account }: Has): string => [account && "Signed in", devices === 1 ? "1 paired device" : `${devices} paired devices`].filter(Boolean).join(" · "), installed: "The one you installed yourself", version: (version: string) => `Version ${version}`,
    notSetUp: "Ovis could not be set up", notStarted: "Ovis could not start", coreOld: (version: string) => `This computer has herdr-core ${version}, which is too old for Ovis. Update herdr-core, then try again.`, carriesNone: "This build of the app has no Ovis in it. Install Ovis with the command on ovis.sh.",
    again: "Try again", log: "Show log",
  },
  waiting: (n: number) => n === 1 ? "1 agent is waiting for you" : `${n} agents are waiting for you`,
  here: "Work on This Computer", open: "Open Ovis", see: "Answer…", inBrowser: "Open in Browser", atLogin: "Open at Sign-In", quit: "Quit Ovis", file: "File", view: "View", reload: "Reload",
  update: (version: string) => `Restart to Update to ${version}`, checks: "Check for Updates…", newest: "This is the newest version.", notChecked: "The update could not be checked.", updateReady: (version: string) => `Ovis ${version} is ready`, updateNote: "Restart the app to update. Agents go on meanwhile.",
  staysHere: "Ovis stays in the tray", staysNote: "Click the sheep to answer agents or to open the window again.",
  remove: "Remove Ovis…", removes: "Remove Ovis from this computer?", removesNote: "Ovis stops and no longer starts when you sign in. Your settings and account stay, and so does herdr-core with your terminals.", yes: "Remove", cancel: "Cancel", removed: "Ovis is removed", removedNote: "Now delete the app itself.", notOurs: "You installed this Ovis yourself. The app does not remove it.", notRemoved: "Ovis could not be removed",
  menu: { about: "About Ovis", services: "Services", hide: "Hide Ovis", hideOthers: "Hide Others", unhide: "Show All", close: "Close Window", edit: "Edit", undo: "Undo", redo: "Redo", devTools: "Developer Tools", size: "Actual Size", larger: "Zoom In", smaller: "Zoom Out", fullScreen: "Full Screen", window: "Window", minimize: "Minimize", zoom: "Zoom", front: "Bring All to Front" },
  copy: "Copy", cut: "Cut", paste: "Paste", selectAll: "Select All", copyLink: "Copy Link", copyImage: "Copy Image",
  back: "You can close this tab and go back to Ovis.",
};
export type Words = typeof en;

const ko: Words = {
  start: {
    opening: "Ovis를 여는 중…",
    where: "어디에서 일할까요?", here: "이 컴퓨터", hereNote: "에이전트가 여기에서 일해요.", elsewhere: "다른 PC에 연결", elsewhereNote: "이미 Ovis가 있는 PC를 열어요.",
    counts: "익명 사용 횟수 보내기", privacy: "개인정보 처리방침",
    setsUp: "Ovis를 준비하는 중…", updates: "Ovis를 업데이트하는 중…", moves: "쓰던 Ovis를 옮기는 중…", steps: { core: "터미널", ovis: "Ovis", start: "켜기" },
    ready: "준비됐어요", isOn: "Ovis가 켜져 있어요", atSignIn: "이 컴퓨터에 로그인하면 자동으로 켜져요", notAtSignIn: "로그인할 때 자동으로 켜지지는 않아요", phone: "휴대폰 연결", begin: "시작하기",
    moved: "쓰던 그대로 옮겼어요", kept: { account: "로그인", devices: "연결된 휴대폰", settings: "설정", terminals: "열려 있던 터미널" },
    which: "어느 Ovis를 계속 쓸까요?", whichNote: "이 컴퓨터에 Ovis가 두 개 있어요. 고르지 않은 쪽도 지우지 않아요.", ofApp: "이 앱에서 쓰던 것", has: ({ devices, account }) => [account && "로그인됨", `연결된 기기 ${devices}개`].filter(Boolean).join(" · "), installed: "직접 설치한 것", version: (version) => `버전 ${version}`,
    notSetUp: "Ovis를 준비하지 못했어요", notStarted: "Ovis를 켜지 못했어요", coreOld: (version) => `이 컴퓨터의 herdr-core ${version}은 Ovis가 쓰기에 오래됐어요. herdr-core를 업데이트한 뒤 다시 해 보세요.`, carriesNone: "이 앱에는 Ovis가 들어 있지 않아요. ovis.sh의 명령으로 설치하세요.",
    again: "다시 해 보기", log: "기록 보기",
  },
  waiting: (n) => `에이전트 ${n}개가 답을 기다려요`,
  here: "이 컴퓨터에서 일하기", open: "Ovis 열기", see: "답하기…", inBrowser: "브라우저에서 열기", atLogin: "로그인할 때 열기", quit: "Ovis 종료", file: "파일", view: "보기", reload: "새로 고침",
  update: (version) => `다시 시작해서 ${version}로 업데이트`, checks: "업데이트 확인…", newest: "최신 버전이에요.", notChecked: "업데이트를 확인하지 못했어요.", updateReady: (version) => `Ovis ${version}이 준비됐어요`, updateNote: "앱을 다시 시작하면 업데이트돼요. 에이전트는 그동안에도 계속 일해요.",
  staysHere: "Ovis는 트레이에 있어요", staysNote: "양을 누르면 에이전트에게 답하거나 창을 다시 열 수 있어요.",
  remove: "Ovis 제거…", removes: "이 컴퓨터에서 Ovis를 제거할까요?", removesNote: "Ovis가 꺼지고, 로그인할 때도 켜지지 않아요. 설정과 계정, herdr-core와 터미널은 그대로 남아요.", yes: "제거", cancel: "취소", removed: "Ovis를 제거했어요", removedNote: "이제 앱을 지우세요.", notOurs: "직접 설치한 Ovis라서 앱이 제거하지 않아요.", notRemoved: "Ovis를 제거하지 못했어요",
  menu: { about: "Ovis에 관하여", services: "서비스", hide: "Ovis 가리기", hideOthers: "기타 가리기", unhide: "모두 보기", close: "윈도우 닫기", edit: "편집", undo: "실행 취소", redo: "실행 복귀", devTools: "개발자 도구", size: "실제 크기", larger: "확대", smaller: "축소", fullScreen: "전체 화면", window: "윈도우", minimize: "최소화", zoom: "확대/축소", front: "모두 앞으로 가져오기" },
  copy: "복사", cut: "잘라내기", paste: "붙여넣기", selectAll: "모두 선택", copyLink: "링크 복사", copyImage: "이미지 복사",
  back: "이 탭을 닫고 Ovis로 돌아가세요.",
};

const ja: Words = {
  start: {
    opening: "Ovis を開いています…",
    where: "どこで作業しますか？", here: "このコンピューター", hereNote: "エージェントはここで動きます。", elsewhere: "別の PC に接続", elsewhereNote: "すでに Ovis がある PC を開きます。",
    counts: "匿名の使用回数を送信", privacy: "プライバシーポリシー",
    setsUp: "Ovis を準備しています…", updates: "Ovis を更新しています…", moves: "お使いの Ovis を引き継いでいます…", steps: { core: "ターミナル", ovis: "Ovis", start: "起動" },
    ready: "準備ができました", isOn: "Ovis は起動しています", atSignIn: "このコンピューターにサインインすると自動で起動します", notAtSignIn: "サインイン時に自動では起動しません", phone: "スマートフォンを接続", begin: "始める",
    moved: "これまでどおり使えます", kept: { account: "サインイン", devices: "ペアリング済みのスマートフォン", settings: "設定", terminals: "開いていたターミナル" },
    which: "どちらの Ovis を使い続けますか？", whichNote: "このコンピューターには Ovis が 2 つあります。選ばなかったほうも削除されません。", ofApp: "このアプリで使っていたもの", has: ({ devices, account }) => [account && "サインイン済み", `ペアリング済みのデバイス ${devices} 台`].filter(Boolean).join(" · "), installed: "自分でインストールしたもの", version: (version) => `バージョン ${version}`,
    notSetUp: "Ovis を準備できませんでした", notStarted: "Ovis を起動できませんでした", coreOld: (version) => `このコンピューターの herdr-core ${version} は Ovis には古すぎます。herdr-core を更新してから、もう一度お試しください。`, carriesNone: "このアプリには Ovis が含まれていません。ovis.sh のコマンドでインストールしてください。",
    again: "もう一度試す", log: "ログを表示",
  },
  waiting: (n) => `${n} 件のエージェントが回答を待っています`,
  here: "このコンピューターで作業", open: "Ovis を開く", see: "回答する…", inBrowser: "ブラウザーで開く", atLogin: "サインイン時に開く", quit: "Ovis を終了", file: "ファイル", view: "表示", reload: "再読み込み",
  update: (version) => `再起動して ${version} に更新`, checks: "アップデートを確認…", newest: "最新のバージョンです。", notChecked: "アップデートを確認できませんでした。", updateReady: (version) => `Ovis ${version} の準備ができました`, updateNote: "アプリを再起動すると更新されます。その間もエージェントは動き続けます。",
  staysHere: "Ovis はトレイにあります", staysNote: "羊をクリックすると、エージェントに回答したり、ウィンドウをもう一度開いたりできます。",
  remove: "Ovis を削除…", removes: "このコンピューターから Ovis を削除しますか？", removesNote: "Ovis は停止し、サインイン時にも起動しなくなります。設定とアカウント、herdr-core とターミナルは残ります。", yes: "削除", cancel: "キャンセル", removed: "Ovis を削除しました", removedNote: "続けてアプリを削除してください。", notOurs: "ご自身でインストールした Ovis のため、アプリからは削除しません。", notRemoved: "Ovis を削除できませんでした",
  menu: { about: "Ovis について", services: "サービス", hide: "Ovis を非表示", hideOthers: "ほかを非表示", unhide: "すべてを表示", close: "ウインドウを閉じる", edit: "編集", undo: "取り消す", redo: "やり直す", devTools: "デベロッパーツール", size: "実際のサイズ", larger: "拡大", smaller: "縮小", fullScreen: "フルスクリーン", window: "ウインドウ", minimize: "しまう", zoom: "拡大／縮小", front: "すべてを手前に移動" },
  copy: "コピー", cut: "切り取り", paste: "貼り付け", selectAll: "すべて選択", copyLink: "リンクをコピー", copyImage: "画像をコピー",
  back: "このタブを閉じて Ovis に戻ってください。",
};

const zh: Words = {
  start: {
    opening: "正在打开 Ovis…",
    where: "你想在哪里工作？", here: "这台电脑", hereNote: "Agent 在这里工作。", elsewhere: "连接另一台电脑", elsewhereNote: "打开一台已经装有 Ovis 的电脑。",
    counts: "发送匿名使用次数", privacy: "隐私政策",
    setsUp: "正在准备 Ovis…", updates: "正在更新 Ovis…", moves: "正在迁移你的 Ovis…", steps: { core: "终端", ovis: "Ovis", start: "启动" },
    ready: "准备好了", isOn: "Ovis 已启动", atSignIn: "登录这台电脑时会自动启动", notAtSignIn: "登录时不会自动启动", phone: "连接手机", begin: "开始使用",
    moved: "一切照旧", kept: { account: "登录状态", devices: "已配对的手机", settings: "设置", terminals: "打开的终端" },
    which: "你想继续使用哪一个 Ovis？", whichNote: "这台电脑上有两个 Ovis。未选择的那一个也不会被删除。", ofApp: "此应用里使用的", has: ({ devices, account }) => [account && "已登录", `已配对设备 ${devices} 台`].filter(Boolean).join(" · "), installed: "你自己安装的", version: (version) => `版本 ${version}`,
    notSetUp: "无法准备 Ovis", notStarted: "无法启动 Ovis", coreOld: (version) => `这台电脑上的 herdr-core ${version} 对 Ovis 来说太旧了。请更新 herdr-core 后重试。`, carriesNone: "此应用中不包含 Ovis。请使用 ovis.sh 上的命令安装。",
    again: "重试", log: "查看日志",
  },
  waiting: (n) => `${n} 个 Agent 正在等你回答`,
  here: "在这台电脑上工作", open: "打开 Ovis", see: "回答…", inBrowser: "在浏览器中打开", atLogin: "登录时打开", quit: "退出 Ovis", file: "文件", view: "显示", reload: "重新加载",
  update: (version) => `重新启动以更新到 ${version}`, checks: "检查更新…", newest: "已是最新版本。", notChecked: "无法检查更新。", updateReady: (version) => `Ovis ${version} 已准备好`, updateNote: "重新启动应用即可更新。期间 Agent 会继续工作。",
  staysHere: "Ovis 在托盘中", staysNote: "点击小羊即可回答 Agent，或重新打开窗口。",
  remove: "移除 Ovis…", removes: "要从这台电脑上移除 Ovis 吗？", removesNote: "Ovis 会停止，登录时也不再启动。设置和账号，以及 herdr-core 和终端都会保留。", yes: "移除", cancel: "取消", removed: "Ovis 已移除", removedNote: "现在请删除应用本身。", notOurs: "这个 Ovis 是你自己安装的，应用不会移除它。", notRemoved: "无法移除 Ovis",
  menu: { about: "关于 Ovis", services: "服务", hide: "隐藏 Ovis", hideOthers: "隐藏其他", unhide: "全部显示", close: "关闭窗口", edit: "编辑", undo: "撤销", redo: "重做", devTools: "开发者工具", size: "实际大小", larger: "放大", smaller: "缩小", fullScreen: "全屏幕", window: "窗口", minimize: "最小化", zoom: "缩放", front: "前置全部窗口" },
  copy: "复制", cut: "剪切", paste: "粘贴", selectAll: "全选", copyLink: "复制链接", copyImage: "复制图片",
  back: "请关闭此标签页并返回 Ovis。",
};

const ALL = { en, ko, ja, zh };
export type Language = keyof typeof ALL;
export const languageOf = (locale: string): Language => { const [language = ""] = locale.toLowerCase().split(/[-_]/); return language in ALL ? language as Language : "en"; };
export const wordsIn = (language: Language): Words => ALL[language];
