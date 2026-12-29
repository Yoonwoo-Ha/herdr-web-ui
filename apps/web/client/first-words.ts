import { language } from "./words.ts";

/** What stands where no PC is known yet. */
const en = {
  title: "Connect your PC", pcs: "Your PCs", account: "Sign in to reach every PC of your account.", noPcs: "No PC is in this account yet. On your PC open Ovis, then Settings → PCs & devices → Account.",
  shut: "Your account has PCs, but this device cannot open them yet. Sign in again.",
  mayClear: "Add to Home Screen to stay paired: Safari may clear this page's storage after a week without a visit.",
  cleared: "This browser no longer has your Ovis sign-in or pairings: browsers sometimes clear a site's data. Your PCs and their sessions are untouched, so sign in or pair again.",
  forgetOne: (name: string) => `Forget ${name}`, forgetTitle: (name: string) => `Forget ${name}?`, forget: "Forget", forgetText: "This device's key for it is deleted here, and the PC keeps listing this device until it is removed there. Pairing again takes a new QR code from the PC.",
  link: "Link or address of a PC", how: "On your PC open Settings → PCs & devices → Add a connection. Scan the QR code with this phone's camera, or paste its link here. For a six-digit code open the address of the PC, which asks for it.",
  howApp: "On your PC open Settings → PCs & devices → Add a connection, and scan the QR code. For a six-digit code type the address of the PC, which asks for it.",
  open: "Open", on: "On", off: "Off", scan: "Scan a QR code", point: "Point at the QR code on the PC's screen", others: "Other PCs",
  pair: (name: string) => `Connect this device to “${name}”?`, pcId: (id: string) => `PC ID: ${id}`, only: "Go on only if you made this link or QR code yourself, or know who did. This device can then use the PC as you do there.",
  alone: "This device gets a key of its own for that PC.", needsAccount: "This PC joins an Ovis account with it. Sign in first.", toAccount: (by: string, id: string) => `The PC and this device join your account: ${by}, ${id}.`, yes: "Connect", pairing: "Connecting…",
  blocked: {
    relay: { title: "Connection blocked: the relay changed the security offer", text: (name: string) => `This device did not connect to ${name}: the relay edited the security offer on its way, and no direct path to ${name} connected either. No session was opened on this connection. Try again later, or from another network.` },
    network: { title: "Connection blocked: the network changed the security offer", text: (name: string) => `This device did not connect to ${name}: something on this network edited the security offer on its way. No session was opened on this connection. Try again from another network.` },
  },
  store: "Open the store",
  why: {
    off: "The PC does not answer. See that it is on and online, and that Ovis runs there.", relay: "The Ovis relay cannot be reached just now. Check your connection.", older: "Ovis on the PC and here do not fit together. Update both.", pc_older: "Ovis on that PC is too old for these screens. Update it there.", app_older: "This app is too old for that PC. Update the app.",
    unknown: "This device does not know that PC. Sign in to its account, or connect it with a QR code.", removed: "That PC has removed this device. Connect it again with a new QR code.", not_in: "That PC does not let this device in. Sign in to its account, or connect it with a new QR code.",
    code: "The code is used up or expired. Make a new one on the PC.", damaged: "This link cannot be read. Make a new one on the PC.", forged: "The key in this link is not that PC's. Do not use it, and make a new one on the PC itself.", foreign: "This pairing link is not on Ovis's own address, so it is not opened.",
    sign_in: "Sign in again to go on.", changed: "Somebody else is signed in now. Look again, then go on.", account: "The account did not take it just now. The code was not used: try again.", link: "The PC did not join the account. Make a new QR code there.", full: "The PC takes no more devices just now. Close Ovis on another one, or look at the account.",
    no_address: "That is no address or link of a PC.", sign_in_code: "That QR code signs a PC in to an account. Scan it with the phone's camera app instead.", plain: "That address is not encrypted, and leads across the internet. Use one with https.", no_pc: "No Ovis answered there. Check the address.", camera: "The camera cannot be used. Allow it in the phone's settings.", failed: "That did not work. Try again.",
  },
};
const ko: typeof en = {
  title: "내 PC 연결", pcs: "내 PC", account: "로그인하면 계정의 모든 PC에 연결할 수 있어요.", noPcs: "아직 이 계정에 PC가 없어요. PC에서 Ovis를 열고 설정 → PC와 기기 → 계정으로 가세요.",
  shut: "계정에 PC가 있지만 이 기기에서 아직 열 수 없어요. 다시 로그인하세요.",
  mayClear: "페어링을 유지하려면 홈 화면에 추가하세요. Safari는 일주일 동안 방문하지 않은 페이지의 저장 데이터를 지울 수 있습니다.",
  cleared: "이 브라우저에 Ovis 로그인과 페어링이 더 이상 없어요. 브라우저가 사이트 데이터를 지우기도 해요. PC와 세션은 그대로이니 다시 로그인하거나 페어링하세요.",
  forgetOne: (name) => `${name} 지우기`, forgetTitle: (name) => `${name}을(를) 지울까요?`, forget: "지우기", forgetText: "이 기기에서 해당 키를 삭제합니다. PC에서는 제거하기 전까지 이 기기가 목록에 남습니다. 다시 페어링하려면 PC의 새 QR 코드가 필요합니다.",
  link: "PC의 링크나 주소", how: "PC에서 설정 → PC와 기기 → 연결 추가를 여세요. QR 코드를 휴대폰 카메라로 스캔하거나 링크를 여기에 붙여 넣으세요. 6자리 코드는 PC 주소를 열면 물어봐요.",
  howApp: "PC에서 설정 → PC와 기기 → 연결 추가를 열고 QR 코드를 스캔하세요. 6자리 코드가 있으면 PC 주소를 입력하세요. 그 화면에서 물어봐요.",
  open: "열기", on: "켜짐", off: "꺼짐", scan: "QR 코드 스캔", point: "PC 화면의 QR 코드를 비추세요", others: "다른 PC",
  pair: (name) => `이 기기를 “${name}”에 연결할까요?`, pcId: (id) => `PC ID: ${id}`, only: "직접 만든 링크나 QR 코드이거나, 누가 만들었는지 알 때만 계속하세요. 연결하면 이 기기에서 그 PC를 똑같이 쓸 수 있어요.",
  alone: "이 기기에 그 PC용 키가 따로 만들어져요.", needsAccount: "이 PC는 연결하면서 Ovis 계정에 추가돼요. 먼저 로그인하세요.", toAccount: (by, id) => `PC와 이 기기가 내 계정에 추가돼요: ${by}, ${id}.`, yes: "연결", pairing: "연결하는 중…",
  blocked: {
    relay: { title: "연결 차단: 릴레이가 보안 협상 내용을 바꿨어요", text: (name) => `이 기기는 ${name} PC에 연결하지 않았어요. 릴레이가 오가는 길에 보안 협상 내용을 고쳤고, ${name} PC로 가는 직접 경로도 연결되지 않았어요. 이 연결에서는 세션이 열리지 않았어요. 나중에 다시 시도하거나 다른 네트워크에서 시도하세요.` },
    network: { title: "연결 차단: 네트워크가 보안 협상 내용을 바꿨어요", text: (name) => `이 기기는 ${name} PC에 연결하지 않았어요. 이 네트워크의 무언가가 오가는 길에 보안 협상 내용을 고쳤어요. 이 연결에서는 세션이 열리지 않았어요. 다른 네트워크에서 다시 시도하세요.` },
  },
  store: "스토어 열기",
  why: {
    off: "PC가 응답하지 않아요. PC가 켜져 있고 인터넷에 연결됐는지, Ovis가 실행 중인지 확인하세요.", relay: "지금 Ovis 릴레이에 연결할 수 없어요. 인터넷 연결을 확인하세요.", older: "PC와 여기의 Ovis 버전이 서로 맞지 않아요. 둘 다 업데이트하세요.", pc_older: "그 PC의 Ovis가 오래돼서 이 화면을 쓸 수 없어요. PC에서 업데이트하세요.", app_older: "이 앱이 오래돼서 그 PC에 연결할 수 없어요. 앱을 업데이트하세요.",
    unknown: "이 기기가 모르는 PC예요. 그 PC의 계정으로 로그인하거나 QR 코드로 연결하세요.", removed: "그 PC에서 이 기기를 제거했어요. 새 QR 코드로 다시 연결하세요.", not_in: "그 PC가 이 기기를 들여보내지 않아요. 그 PC의 계정으로 로그인하거나 새 QR 코드로 연결하세요.",
    code: "이미 쓰였거나 만료된 코드예요. PC에서 새로 만드세요.", damaged: "링크를 읽을 수 없어요. PC에서 새로 만드세요.", forged: "이 링크의 키가 그 PC의 것이 아니에요. 쓰지 말고 PC에서 직접 새로 만드세요.", foreign: "Ovis 주소의 페어링 링크가 아니어서 열지 않았어요.",
    sign_in: "계속하려면 다시 로그인하세요.", changed: "로그인한 계정이 바뀌었어요. 다시 확인한 뒤 계속하세요.", account: "지금 계정에서 처리하지 못했어요. 코드는 아직 쓰이지 않았으니 다시 해 보세요.", link: "PC를 계정에 추가하지 못했어요. PC에서 새 QR 코드를 만드세요.", full: "그 PC가 지금은 기기를 더 받지 않아요. 다른 기기의 Ovis를 닫거나 계정을 확인하세요.",
    no_address: "PC의 주소나 링크가 아니에요.", sign_in_code: "PC를 계정에 로그인시키는 QR 코드예요. 휴대폰 카메라 앱으로 스캔하세요.", plain: "암호화되지 않은 인터넷 주소예요. https 주소를 쓰세요.", no_pc: "그 주소에서 Ovis가 응답하지 않아요. 주소를 확인하세요.", camera: "카메라를 쓸 수 없어요. 휴대폰 설정에서 허용하세요.", failed: "처리하지 못했어요. 다시 해 보세요.",
  },
};
const ja: typeof en = {
  title: "PC を接続", pcs: "自分の PC", account: "サインインすると、アカウントのすべての PC に接続できます。", noPcs: "このアカウントにはまだ PC がありません。PC で Ovis を開き、設定 → PCとデバイス → アカウント に進んでください。",
  shut: "アカウントに PC がありますが、このデバイスではまだ開けません。もう一度サインインしてください。",
  mayClear: "ペアリングを保つにはホーム画面に追加してください。Safariは1週間アクセスのないページの保存データを消すことがあります。",
  cleared: "このブラウザーにはOvisのサインインとペアリングが残っていません。ブラウザーはサイトのデータを消すことがあります。PCとセッションはそのままなので、もう一度サインインするかペアリングしてください。",
  forgetOne: (name) => `${name} を削除`, forgetTitle: (name) => `${name} を削除しますか?`, forget: "削除", forgetText: "このデバイス側のキーを削除します。PC側ではそこで削除するまでこのデバイスが一覧に残ります。再度ペアリングするにはPCの新しいQRコードが必要です。",
  link: "PC のリンクまたはアドレス", how: "PC で 設定 → PCとデバイス → 接続を追加 を開きます。QR コードをスマートフォンのカメラで読み取るか、リンクをここに貼り付けてください。6 桁のコードは、PC のアドレスを開くと入力できます。",
  howApp: "PC で 設定 → PCとデバイス → 接続を追加 を開き、QR コードを読み取ってください。6 桁のコードがある場合は PC のアドレスを入力してください。開いた画面で入力できます。",
  open: "開く", on: "オン", off: "オフ", scan: "QR コードを読み取る", point: "PC の画面の QR コードに向けてください", others: "ほかの PC",
  pair: (name) => `このデバイスを「${name}」に接続しますか?`, pcId: (id) => `PC の ID: ${id}`, only: "自分で作ったリンクや QR コード、または作った人がわかる場合だけ続けてください。接続すると、このデバイスからその PC を同じように使えます。",
  alone: "このデバイスに、その PC 専用の鍵が作られます。", needsAccount: "この PC は接続と同時に Ovis アカウントに追加されます。先にサインインしてください。", toAccount: (by, id) => `PC とこのデバイスがアカウントに追加されます: ${by}、${id}。`, yes: "接続", pairing: "接続しています…",
  blocked: {
    relay: { title: "接続をブロック: リレーがセキュリティのネゴシエーション内容を変更しました", text: (name) => `このデバイスは ${name} に接続しませんでした。リレーが途中でセキュリティのネゴシエーション内容を書き換え、${name} への直接経路もつながりませんでした。この接続ではセッションは開かれていません。しばらくしてから、または別のネットワークから再試行してください。` },
    network: { title: "接続をブロック: ネットワークがセキュリティのネゴシエーション内容を変更しました", text: (name) => `このデバイスは ${name} に接続しませんでした。このネットワーク上の何かが途中でセキュリティのネゴシエーション内容を書き換えました。この接続ではセッションは開かれていません。別のネットワークから再試行してください。` },
  },
  store: "ストアを開く",
  why: {
    off: "PC が応答しません。PC の電源とネットワーク、Ovis が動いているかを確認してください。", relay: "現在、Ovis リレーに接続できません。ネットワークを確認してください。", older: "PC とこちらの Ovis のバージョンが合いません。両方を更新してください。", pc_older: "その PC の Ovis は古く、この画面を使えません。PC で更新してください。", app_older: "このアプリは古く、その PC に接続できません。アプリを更新してください。",
    unknown: "このデバイスが知らない PC です。その PC のアカウントでサインインするか、QR コードで接続してください。", removed: "その PC でこのデバイスが削除されました。新しい QR コードで接続し直してください。", not_in: "その PC はこのデバイスを許可していません。その PC のアカウントでサインインするか、新しい QR コードで接続してください。",
    code: "コードは使用済みか期限切れです。PC で新しく作成してください。", damaged: "リンクを読み取れません。PC で新しく作成してください。", forged: "このリンクの鍵はその PC のものではありません。使わずに、PC 本体で新しく作成してください。", foreign: "Ovis のアドレスのペアリングリンクではないため、開きませんでした。",
    sign_in: "続けるには、もう一度サインインしてください。", changed: "サインイン中のアカウントが変わりました。確認してから続けてください。", account: "アカウントで処理できませんでした。コードはまだ使われていません。もう一度お試しください。", link: "PC をアカウントに追加できませんでした。PC で新しい QR コードを作成してください。", full: "その PC は今、これ以上デバイスを受け付けません。ほかのデバイスの Ovis を閉じるか、アカウントを確認してください。",
    no_address: "PC のアドレスまたはリンクではありません。", sign_in_code: "PC をアカウントにサインインさせる QR コードです。スマートフォンのカメラアプリで読み取ってください。", plain: "暗号化されていないインターネット上のアドレスです。https のアドレスを使ってください。", no_pc: "そのアドレスで Ovis が応答しません。アドレスを確認してください。", camera: "カメラを使えません。スマートフォンの設定で許可してください。", failed: "処理できませんでした。もう一度お試しください。",
  },
};
const zh: typeof en = {
  title: "连接你的电脑", pcs: "你的电脑", account: "登录后可连接账号中的所有电脑。", noPcs: "此账号中还没有电脑。请在电脑上打开 Ovis，进入 设置 → 电脑和设备 → 账号。",
  shut: "你的账号中有电脑，但此设备还无法打开。请重新登录。",
  mayClear: "添加到主屏幕以保持配对：Safari 可能会清除一周未访问页面的存储数据。",
  cleared: "此浏览器中已没有你的 Ovis 登录和配对：浏览器有时会清除网站数据。你的电脑和会话都未受影响，请重新登录或配对。",
  forgetOne: (name) => `移除 ${name}`, forgetTitle: (name) => `移除 ${name}？`, forget: "移除", forgetText: "此设备上的对应密钥将被删除；在电脑上移除之前，它仍会列出此设备。重新配对需要电脑上新的二维码。",
  link: "电脑的链接或地址", how: "在电脑上打开 设置 → 电脑和设备 → 添加连接。用手机相机扫描二维码，或将链接粘贴到此处。如果是六位代码，请打开电脑的地址，那里会要求输入。",
  howApp: "在电脑上打开 设置 → 电脑和设备 → 添加连接，然后扫描二维码。如果是六位代码，请输入电脑的地址，那里会要求输入。",
  open: "打开", on: "在线", off: "离线", scan: "扫描二维码", point: "对准电脑屏幕上的二维码", others: "其他电脑",
  pair: (name) => `将此设备连接到“${name}”？`, pcId: (id) => `电脑 ID：${id}`, only: "仅当链接或二维码是你自己创建的，或你知道是谁创建的，才继续。连接后，此设备可以像你在那里一样使用那台电脑。",
  alone: "此设备会获得一个专用于那台电脑的密钥。", needsAccount: "这台电脑会在连接时加入 Ovis 账号。请先登录。", toAccount: (by, id) => `这台电脑和此设备将加入你的账号：${by}，${id}。`, yes: "连接", pairing: "正在连接…",
  blocked: {
    relay: { title: "连接已阻止：中继篡改了安全协商内容", text: (name) => `此设备未连接到 ${name}：中继在途中篡改了安全协商内容，到 ${name} 的直连路径也未能连接。此连接上没有打开会话。请稍后重试，或换一个网络再试。` },
    network: { title: "连接已阻止：网络篡改了安全协商内容", text: (name) => `此设备未连接到 ${name}：此网络中的某个环节在途中篡改了安全协商内容。此连接上没有打开会话。请换一个网络再试。` },
  },
  store: "打开应用商店",
  why: {
    off: "电脑没有响应。请确认它已开机并联网，且 Ovis 正在运行。", relay: "目前无法连接 Ovis 中继。请检查网络。", older: "电脑和这里的 Ovis 版本不匹配。请都更新。", pc_older: "那台电脑上的 Ovis 版本过旧，无法使用此界面。请在电脑上更新。", app_older: "此应用版本过旧，无法连接那台电脑。请更新应用。",
    unknown: "此设备不认识那台电脑。请登录它的账号，或用二维码连接。", removed: "那台电脑已移除此设备。请用新的二维码重新连接。", not_in: "那台电脑不允许此设备进入。请登录它的账号，或用新的二维码连接。",
    code: "代码已使用或已过期。请在电脑上重新生成。", damaged: "无法读取此链接。请在电脑上重新生成。", forged: "此链接中的密钥不属于那台电脑。请勿使用，并在电脑本机上重新生成。", foreign: "这不是 Ovis 地址上的配对链接，因此没有打开。",
    sign_in: "请重新登录以继续。", changed: "当前登录的账号已改变。请确认后再继续。", account: "账号目前未能处理。代码尚未使用，请重试。", link: "电脑未能加入账号。请在电脑上生成新的二维码。", full: "那台电脑目前不再接受更多设备。请关闭其他设备上的 Ovis，或检查账号。",
    no_address: "这不是电脑的地址或链接。", sign_in_code: "这是让电脑登录账号的二维码。请改用手机的相机应用扫描。", plain: "这是未加密的互联网地址。请使用 https 地址。", no_pc: "该地址没有 Ovis 响应。请检查地址。", camera: "无法使用相机。请在手机设置中允许。", failed: "未能完成。请重试。",
  },
};
export const w: typeof en = { en, ko, ja, zh }[language];
