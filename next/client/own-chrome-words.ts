import type { CHROME_WHYS } from "../protocol/v1.ts";
import { language, t as all } from "./words.ts";

/** The words of the person's own Chrome: to connect it, what it is used for now, and its end. */
const en = {
  title: "My Chrome", what: "An agent works in your own Chrome, with the sites you are signed in to. It may be on another computer.", connect: "Connect",
  heading: "Connect my Chrome", lead: "Which computer has your Chrome? An agent then uses the sites that you are signed in to there.",
  does: "Ovis opens a window in the Chrome there, over SSH where it is another computer. It puts nothing on that computer. You add one extension to Chrome yourself.",
  find: "Find a computer", isOn: "On now", here: "Where your agents run", rest: (n: number) => n === 1 ? "1 other computer" : `${n} other computers`,
  unlooked: "Could not look for computers.", none: (host: string) => `No Chrome was found on ${host}, and it knows no computer that it can reach over SSH.`, others: (host: string) => `Your computer is not here? It appears once ${host} can reach it over SSH. On a Mac, turn on Remote Login in System Settings → General → Sharing.`,
  reach: (pc: string) => `Connect to ${pc}`, reaches: "Connecting…",
  extension: "Add the extension", extensionHow: (pc: string) => `The Chrome on ${pc} shows its store: Playwright Extension, by Microsoft. Press “Add to Chrome”, then “Add extension”.`,
  allow: "Press “Allow”", allowHow: (pc: string) => `The Chrome on ${pc} opens a new window, in English. Choose none of the tabs in it, scroll down and press “Allow”. It does not ask again.`,
  only: (host: string) => `As you add the extension, Chrome says that it can read and change your data on all websites, and the window with “Allow” warns of the entire browser. It can, but Ovis gives an agent only the tabs that Ovis opened: no other tab, no cookies, no files. Each conversation has to ask you first. Your agents run as you on ${host}, so this is a rule that Ovis keeps, not a lock.`,
  done: (pc: string) => `The Chrome on ${pc} is connected`, next: "Now tell an agent to do something “in my Chrome”. It asks you first, once for each conversation.", stopped: "Not connected", other: "Another computer", again: "Try again", goOn: "Go on",
  ready: "Connected", away: "Does not answer now", waits: { reaching: "Connecting to that computer", extension: "Waits for the extension", allow: "Waits for “Allow” in that Chrome", stopped: "Not connected" },
  whys: (host: string): Record<typeof CHROME_WHYS[number], string> => ({
    key: `It does not take the SSH key of ${host}. Ovis can only connect a computer that ${host} gets into without a password.`,
    unknown: `${host} does not know that computer yet, or its SSH key has changed. Sign in to it once in a terminal of ${host}, then try again.`,
    silent: "No answer. It may be off or asleep, or remote login (SSH) is off there. On a Mac, that is in System Settings → General → Sharing.",
    login: "That computer is on, but its remote login (SSH) does not answer. On a Mac, turn on Remote Login in System Settings → General → Sharing. If it is on already, turn off “Block all incoming connections” in System Settings → Network → Firewall → Options.", port: "Its SSH settings do not allow port forwarding.",
    system: "Ovis can connect a Chrome on a Mac or on Linux only, so far.", none: "There is no Chrome on that computer.", screen: "Nobody is signed in at its screen. Sign in there and open Chrome, then try again.",
    closed: "The Chrome there does not answer. Open it, then try again.", without: "The extension is not in that Chrome any more. Add it once more.", old: "The extension there is too old. Update it on Chrome's page of extensions.", newer: "The extension there is newer than this Ovis. Update Ovis.",
    refused: "The connection was refused in that Chrome.", late: "Nobody pressed anything there for ten minutes.", other: "It did not work.",
  }),
  on: (pc: string, profile = "") => `Chrome on ${pc}${profile && `, profile “${profile}”`}`, nobody: "No conversation may use it now", may: "May use it", forbid: "Take back", forbidOf: (talk: string) => `Take back from ${talk}`,
  end: "Disconnect", endTitle: (pc: string) => `Disconnect the Chrome on ${pc}?`, endText: (tabs: number) => `${tabs === 0 ? "" : tabs === 1 ? "The tab that an agent has open there closes. " : `The ${tabs} tabs that agents have open there close. `}To use it again you press “Allow” there once more. The extension stays in that Chrome until you remove it there.`,
};
export type Words = typeof en;

const ko: Words = {
  title: "내 Chrome", what: "로그인해 둔 사이트를 에이전트가 그대로 써요. 다른 컴퓨터에 있는 Chrome도 돼요.", connect: "연결",
  heading: "내 Chrome 연결하기", lead: "내 Chrome이 어느 컴퓨터에 있나요? 거기에 로그인해 둔 사이트를 에이전트가 그대로 써요.",
  does: "연결을 누르면 Ovis가 그 컴퓨터의 Chrome에 창을 하나 열어요. 다른 컴퓨터에는 SSH로 들어가고, 아무것도 설치하지 않아요. Chrome 확장 프로그램 하나만 직접 추가해 주세요.",
  find: "컴퓨터 찾기", isOn: "지금 켜져 있는 컴퓨터", here: "에이전트가 일하는 PC", rest: (n) => `그 밖의 컴퓨터 ${n}대`,
  unlooked: "컴퓨터를 찾아보지 못했어요.", none: (host) => `${host}에서는 Chrome을 찾지 못했고, SSH로 연결할 수 있는 컴퓨터도 없어요.`, others: (host) => `찾는 컴퓨터가 없나요? ${host}에서 SSH로 연결할 수 있게 하면 여기에 나타나요. Mac에서는 시스템 설정 → 일반 → 공유에서 ‘원격 로그인’을 켜세요.`,
  reach: (pc) => `${pc}에 연결하기`, reaches: "연결하는 중…",
  extension: "확장 프로그램을 추가하세요", extensionHow: (pc) => `${pc}의 Chrome에 스토어가 열려요. Microsoft의 Playwright Extension이에요. ‘Chrome에 추가’, 이어서 ‘확장 프로그램 추가’를 누르세요.`,
  allow: "‘Allow’를 누르세요", allowHow: (pc) => `${pc}의 Chrome에 영어로 된 창이 새로 열려요. 아무 탭도 고르지 말고, 아래로 내려 ‘Allow’를 누르세요. 다음부터는 묻지 않아요.`,
  only: (host) => `확장 프로그램을 추가할 때 Chrome은 그 프로그램이 모든 사이트의 데이터를 읽고 바꿀 수 있다고 알려 줘요. ‘Allow’가 있는 창도 브라우저 전체가 열린다고 경고해요. 확장 프로그램은 그럴 수 있지만, Ovis는 에이전트에게 Ovis가 연 탭만 줘요. 다른 탭이나 쿠키, 파일은 주지 않아요. 대화마다 처음 한 번은 먼저 물어봐요. 에이전트는 ${host}에서 내 계정으로 일하므로, 이것은 잠금장치가 아니라 Ovis가 지키는 규칙이에요.`,
  done: (pc) => `${pc}의 Chrome을 연결했어요`, next: "이제 에이전트에게 ‘내 Chrome에서 해 줘’라고 말해 보세요. 대화마다 처음 한 번은 먼저 물어봐요.", stopped: "연결하지 못했어요", other: "다른 컴퓨터", again: "다시 시도", goOn: "이어서 하기",
  ready: "연결됨", away: "지금은 대답이 없어요", waits: { reaching: "그 컴퓨터에 연결하는 중", extension: "확장 프로그램을 기다리는 중", allow: "그 Chrome에서 ‘Allow’를 기다리는 중", stopped: "연결하지 못했어요" },
  whys: (host) => ({
    key: `그 컴퓨터가 ${host}의 SSH 키를 받지 않아요. ${host}에서 비밀번호 없이 들어갈 수 있는 컴퓨터만 연결할 수 있어요.`,
    unknown: `${host}에서 아직 들어간 적 없는 컴퓨터이거나, 그 컴퓨터의 SSH 키가 바뀌었어요. ${host}의 터미널에서 한 번 들어가 확인한 뒤 다시 시도하세요.`,
    silent: "대답이 없어요. 꺼져 있거나 잠자는 중이거나, 원격 로그인(SSH)이 꺼져 있을 수 있어요. Mac에서는 시스템 설정 → 일반 → 공유에서 켜요.",
    login: "그 컴퓨터는 켜져 있는데, 원격 로그인(SSH)이 대답하지 않아요. Mac에서는 시스템 설정 → 일반 → 공유에서 ‘원격 로그인’을 켜세요. 이미 켜져 있으면 시스템 설정 → 네트워크 → 방화벽 → 옵션에서 ‘들어오는 모든 연결 차단’을 끄세요.", port: "그 컴퓨터의 SSH 설정이 포트 전달을 막고 있어요.",
    system: "아직 Mac과 Linux의 Chrome만 연결할 수 있어요.", none: "그 컴퓨터에서 Chrome을 찾지 못했어요.", screen: "그 컴퓨터 화면에 로그인한 사람이 없어요. 로그인해서 Chrome을 연 뒤 다시 시도하세요.",
    closed: "그 컴퓨터의 Chrome이 대답하지 않아요. Chrome을 연 뒤 다시 시도하세요.", without: "그 Chrome에 확장 프로그램이 없어요. 다시 추가해 주세요.", old: "그 Chrome의 확장 프로그램이 오래됐어요. Chrome의 확장 프로그램 화면에서 업데이트하세요.", newer: "그 확장 프로그램이 이 Ovis보다 새로워요. Ovis를 업데이트하세요.",
    refused: "그 Chrome에서 연결을 거절했어요.", late: "10분 동안 기다렸지만 그 Chrome에서 누른 것이 없어요.", other: "연결이 되지 않았어요.",
  }),
  on: (pc, profile) => `${pc}의 Chrome${profile ? `, ‘${profile}’ 프로필` : ""}`, nobody: "지금은 허락한 대화가 없어요", may: "허락한 대화", forbid: "허락 거두기", forbidOf: (talk) => `${talk}의 허락 거두기`,
  end: "연결 끊기", endTitle: (pc) => `${pc}의 Chrome 연결을 끊을까요?`, endText: (tabs) => `${tabs ? `에이전트가 거기에 열어 둔 탭 ${tabs}개가 닫혀요. ` : ""}다시 쓰려면 거기서 ‘Allow’를 한 번 더 눌러야 해요. 확장 프로그램은 그 Chrome에서 직접 지울 때까지 남아 있어요.`,
};

const ja: Words = {
  title: "自分の Chrome", what: "サインイン済みのサイトを、エージェントがそのまま使います。別のコンピューターの Chrome でもかまいません。", connect: "接続",
  heading: "自分の Chrome を接続", lead: "自分の Chrome はどのコンピューターにありますか？そこでサインイン済みのサイトを、エージェントがそのまま使います。",
  does: "「接続」を押すと、Ovis がそのコンピューターの Chrome にウィンドウを 1 つ開きます。別のコンピューターには SSH で接続し、何もインストールしません。Chrome の拡張機能を 1 つだけ、自分で追加してください。",
  find: "コンピューターを検索", isOn: "いま起動しているコンピューター", here: "エージェントが動いている PC", rest: (n) => `ほかのコンピューター ${n} 台`,
  unlooked: "コンピューターを探せませんでした。", none: (host) => `${host} に Chrome が見つからず、SSH で接続できるコンピューターもありません。`, others: (host) => `コンピューターが見つかりませんか？${host} から SSH で接続できるようにすると、ここに表示されます。Mac では、システム設定 → 一般 → 共有で「リモートログイン」をオンにしてください。`,
  reach: (pc) => `${pc} に接続`, reaches: "接続しています…",
  extension: "拡張機能を追加してください", extensionHow: (pc) => `${pc} の Chrome にストアが開きます。Microsoft の Playwright Extension です。「Chrome に追加」、続けて「拡張機能を追加」を押してください。`,
  allow: "「Allow」を押してください", allowHow: (pc) => `${pc} の Chrome に、英語の新しいウィンドウが開きます。タブは何も選ばず、下へスクロールして「Allow」を押してください。次からは聞かれません。`,
  only: (host) => `拡張機能を追加するとき、Chrome は、それがすべてのサイトのデータを読み取り、変更できると知らせます。「Allow」のあるウィンドウも、ブラウザー全体が開放されると警告します。拡張機能にはそれができますが、Ovis がエージェントに渡すのは、Ovis が開いたタブだけです。ほかのタブや Cookie、ファイルは渡しません。会話ごとに、最初の 1 回は許可を求めます。エージェントは ${host} であなたのアカウントで動くので、これはロックではなく、Ovis が守る決まりです。`,
  done: (pc) => `${pc} の Chrome を接続しました`, next: "エージェントに「自分の Chrome でやって」と伝えてみてください。会話ごとに、最初の 1 回は許可を求めます。", stopped: "接続できませんでした", other: "別のコンピューター", again: "もう一度試す", goOn: "続ける",
  ready: "接続済み", away: "いまは応答がありません", waits: { reaching: "そのコンピューターに接続中", extension: "拡張機能を待っています", allow: "その Chrome で「Allow」を待っています", stopped: "接続できませんでした" },
  whys: (host) => ({
    key: `${host} の SSH 鍵が受け付けられません。接続できるのは、${host} からパスワードなしで入れるコンピューターだけです。`,
    unknown: `${host} がまだ知らないコンピューターか、SSH 鍵が変わっています。${host} のターミナルから一度入って確認し、もう一度試してください。`,
    silent: "応答がありません。電源が切れているか、スリープ中か、リモートログイン（SSH）がオフかもしれません。Mac では、システム設定 → 一般 → 共有にあります。",
    login: "そのコンピューターは起動していますが、リモートログイン（SSH）が応答しません。Mac では、システム設定 → 一般 → 共有で「リモートログイン」をオンにしてください。すでにオンの場合は、システム設定 → ネットワーク → ファイアウォール → オプションで「外部からの接続をすべてブロック」をオフにしてください。", port: "そのコンピューターの SSH 設定で、ポート転送が許可されていません。",
    system: "接続できるのは、いまのところ Mac と Linux の Chrome だけです。", none: "そのコンピューターに Chrome が見つかりません。", screen: "そのコンピューターの画面に誰もサインインしていません。サインインして Chrome を開いてから、もう一度試してください。",
    closed: "そのコンピューターの Chrome が応答しません。Chrome を開いてから、もう一度試してください。", without: "その Chrome に拡張機能がありません。もう一度追加してください。", old: "その Chrome の拡張機能が古すぎます。Chrome の拡張機能のページで更新してください。", newer: "拡張機能がこの Ovis より新しい版です。Ovis を更新してください。",
    refused: "その Chrome で接続が拒否されました。", late: "10 分待ちましたが、その Chrome で何も押されませんでした。", other: "接続できませんでした。",
  }),
  on: (pc, profile) => `${pc} の Chrome${profile ? `、プロフィール「${profile}」` : ""}`, nobody: "いま許可している会話はありません", may: "許可した会話", forbid: "許可を取り消す", forbidOf: (talk) => `${talk} の許可を取り消す`,
  end: "接続を切る", endTitle: (pc) => `${pc} の Chrome の接続を切りますか？`, endText: (tabs) => `${tabs ? `エージェントがそこで開いているタブ ${tabs} 個が閉じます。` : ""}もう一度使うには、そこで「Allow」をもう一度押します。拡張機能は、その Chrome で自分で削除するまで残ります。`,
};

const zh: Words = {
  title: "我的 Chrome", what: "Agent 直接使用你已登录的网站，也可以是另一台电脑上的 Chrome。", connect: "连接",
  heading: "连接我的 Chrome", lead: "你的 Chrome 在哪台电脑上？Agent 会直接使用你在那里已登录的网站。",
  does: "点“连接”后，Ovis 会在那台电脑的 Chrome 中打开一个窗口；如果是另一台电脑，就通过 SSH 连接。不会在那台电脑上安装任何东西，只需要你自己给 Chrome 添加一个扩展程序。",
  find: "查找电脑", isOn: "现在开着的电脑", here: "Agent 所在的电脑", rest: (n) => `其他 ${n} 台电脑`,
  unlooked: "无法查找电脑。", none: (host) => `没有在 ${host} 上找到 Chrome，它也没有可以通过 SSH 连接的电脑。`, others: (host) => `没有找到你的电脑？让 ${host} 能通过 SSH 连接它，它就会出现在这里。在 Mac 上，请在系统设置 → 通用 → 共享中打开“远程登录”。`,
  reach: (pc) => `连接 ${pc}`, reaches: "正在连接…",
  extension: "添加扩展程序", extensionHow: (pc) => `${pc} 上的 Chrome 会打开应用商店：Microsoft 的 Playwright Extension。请点“添加至 Chrome”，再点“添加扩展程序”。`,
  allow: "点“Allow”", allowHow: (pc) => `${pc} 上的 Chrome 会打开一个英文的新窗口。不要选择任何标签页，向下滚动，点“Allow”。以后不会再问。`,
  only: (host) => `添加扩展程序时，Chrome 会提示它可以读取和更改你在所有网站上的数据，有“Allow”的窗口也会警告整个浏览器都会开放。它确实可以，但 Ovis 只把自己打开的标签页交给 Agent，不会交出其他标签页、Cookie 或文件。每个对话第一次都会先问你。Agent 在 ${host} 上以你的账号运行，所以这不是一道锁，而是 Ovis 遵守的规则。`,
  done: (pc) => `${pc} 上的 Chrome 已连接`, next: "现在可以对 Agent 说“在我的 Chrome 里做”。每个对话第一次都会先问你。", stopped: "没有连接成功", other: "换一台电脑", again: "重试", goOn: "继续",
  ready: "已连接", away: "现在没有响应", waits: { reaching: "正在连接那台电脑", extension: "正在等待扩展程序", allow: "正在等待你在那个 Chrome 中点“Allow”", stopped: "没有连接成功" },
  whys: (host) => ({
    key: `它不接受 ${host} 的 SSH 密钥。只能连接 ${host} 不用密码就能进入的电脑。`,
    unknown: `${host} 还不认识它，或者它的 SSH 密钥变了。请先在 ${host} 的终端里进入一次并确认，然后重试。`,
    silent: "没有响应。它可能关机了、正在睡眠，或者没有打开远程登录（SSH）。在 Mac 上，它在系统设置 → 通用 → 共享中。",
    login: "那台电脑开着，但它的远程登录（SSH）没有响应。在 Mac 上，请在系统设置 → 通用 → 共享中打开“远程登录”。如果已经打开，请在系统设置 → 网络 → 防火墙 → 选项中关闭“阻止所有传入连接”。", port: "它的 SSH 设置不允许端口转发。",
    system: "目前只能连接 Mac 和 Linux 上的 Chrome。", none: "那台电脑上没有找到 Chrome。", screen: "那台电脑的屏幕前没有人登录。请登录并打开 Chrome 后重试。",
    closed: "那台电脑上的 Chrome 没有响应。请打开 Chrome 后重试。", without: "那个 Chrome 中已没有该扩展程序。请重新添加。", old: "那个 Chrome 的扩展程序太旧了。请在 Chrome 的扩展程序页面更新它。", newer: "扩展程序比这个 Ovis 新。请更新 Ovis。",
    refused: "连接在那个 Chrome 中被拒绝了。", late: "等了十分钟，那个 Chrome 中没有人点任何按钮。", other: "没有连接成功。",
  }),
  on: (pc, profile) => `${pc} 上的 Chrome${profile ? `，个人资料“${profile}”` : ""}`, nobody: "现在没有获准使用的对话", may: "获准使用的对话", forbid: "收回许可", forbidOf: (talk) => `收回 ${talk} 的许可`,
  end: "断开连接", endTitle: (pc) => `要断开 ${pc} 上的 Chrome 吗？`, endText: (tabs) => `${tabs ? `Agent 在那里打开的 ${tabs} 个标签页会关闭。` : ""}要再次使用，需要在那里再点一次“Allow”。扩展程序会留在那个 Chrome 中，直到你自己在那里移除它。`,
};

export const t = { ...all, ...{ en, ko, ja, zh }[language] };
