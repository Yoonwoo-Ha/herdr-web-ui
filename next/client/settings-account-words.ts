import { language } from "./words.ts";

/** What the settings say of the account. It comes with them. */
const en = {
  title: "Account", signedIn: (by: string) => `Signed in with ${by}`, id: (id: string) => `Account ID: ${id}`, out: "Sign in to use your PCs from your phone and from other PCs.", none: "This page cannot sign in. Open Ovis on the PC itself, or at app.ovis.sh.",
  with: (by: string) => `Sign in with ${by}`, signIn: "Sign in", signingIn: "Finish signing in on the page that opened.", open: "Open the sign-in page", code: "Type this code there:", signOut: "Sign out", signOutTitle: "Sign out on this device?", signOutText: "This device then reaches only the PCs it was paired with. Your PCs and other devices stay in the account.",
  loading: "Loading…", failed: "The account could not be read.", again: "Try again", devices: "Devices of the account", pcs: "PCs of the account", noDevices: "No other device yet.", noPcs: "No PC yet.",
  here: "This device", unnamed: (no: number) => `Device ${no}`, used: (day: string) => `Last used ${day}`, useUnknown: "Last use unknown", seen: (when: string) => `Last seen ${when}`, notAdded: "Not added: signed in with a code", neverSeen: "Not connected yet",
  remove: "Remove", removeOne: (name: string) => `Remove ${name}`, removeTitle: (name: string) => `Remove ${name} from your account?`, deviceText: "It is signed out, and every PC of the account lets it in no more. Pairings made with a code stay.", pcText: "Devices of your account reach it no more through the account. Pairings made with a code stay.",
  addThis: "This PC is not in your account yet.", add: "Add this PC", adding: "Adding…", waits: "Say yes on another device of your account to add this PC.", relayOff: "Turn on the relay of this PC first, then add it.", other: "This PC is in another account.", mine: "This PC is in your account.", isIn: (id: string) => `This PC is in the account ${id}.`,
  ends: { other: "That is another account than the one you were signed in to. Nothing was changed.", cancelled: "", denied: "The sign-in was cancelled or refused.", expired: "The sign-in took too long. Start again.", unreachable: "The account service cannot be reached just now.", failed: "The sign-in did not finish. Try again." },
  why: { declined: "Another device of your account said no.", expired: "Nobody said yes in time. Sign in again, then add this PC once more.", signed_out: "Your sign-in ended. Sign in again.", unreachable: "The account service cannot be reached just now.", old_sign_in: "Your sign-in is more than ten minutes old. Sign in again, then try once more.", other_sign_in: "Sign in on this device itself to do this.", new_way_in: "You signed in by a way that was only just added. Try again tomorrow.", came_back: "This PC has connected again or was added anew. Nothing was removed.", too_many: "This account has added as many PCs as it can today. Try again later.", refused: "This PC did not join. Try again.", failed: "That did not work. Try again." },
};
const ko: typeof en = {
  title: "계정", signedIn: (by) => `${by}(으)로 로그인됨`, id: (id) => `계정 ID: ${id}`, out: "휴대폰과 다른 PC에서 내 PC를 쓰려면 로그인하세요.", none: "이 페이지에서는 로그인할 수 없어요. PC에서 직접 Ovis를 열거나 app.ovis.sh를 여세요.",
  with: (by) => `${by}(으)로 로그인`, signIn: "로그인", signingIn: "열린 페이지에서 로그인을 마치세요.", open: "로그인 페이지 열기", code: "거기에 이 코드를 입력하세요:", signOut: "로그아웃", signOutTitle: "이 기기에서 로그아웃할까요?", signOutText: "이 기기는 직접 페어링한 PC에만 연결돼요. PC와 다른 기기는 계정에 그대로 남아요.",
  loading: "불러오는 중…", failed: "계정을 읽지 못했어요.", again: "다시 시도", devices: "계정의 기기", pcs: "계정의 PC", noDevices: "아직 다른 기기가 없어요.", noPcs: "아직 PC가 없어요.",
  here: "이 기기", unnamed: (no) => `기기 ${no}`, used: (day) => `마지막 사용 ${day}`, useUnknown: "마지막 사용 알 수 없음", seen: (when) => `마지막 연결 ${when}`, notAdded: "추가되지 않음: 코드로 로그인한 PC", neverSeen: "아직 연결된 적 없음",
  remove: "제거", removeOne: (name) => `${name} 제거`, removeTitle: (name) => `계정에서 ${name}을(를) 제거할까요?`, deviceText: "그 기기는 로그아웃되고, 계정의 모든 PC가 더는 들여보내지 않아요. 코드로 한 페어링은 남아요.", pcText: "계정의 기기들이 계정을 통해서는 더 이상 이 PC에 연결되지 않아요. 코드로 한 페어링은 남아요.",
  addThis: "이 PC는 아직 내 계정에 없어요.", add: "이 PC 추가", adding: "추가하는 중…", waits: "이 PC를 추가하려면 계정의 다른 기기에서 승인하세요.", relayOff: "먼저 이 PC의 릴레이를 켠 뒤 추가하세요.", other: "이 PC는 다른 계정에 있어요.", mine: "이 PC는 내 계정에 있어요.", isIn: (id) => `이 PC는 계정 ${id}에 있어요.`,
  ends: { other: "로그인되어 있던 계정과 다른 계정이에요. 바뀐 것은 없어요.", cancelled: "", denied: "로그인이 취소됐거나 거부됐어요.", expired: "로그인이 너무 오래 걸렸어요. 다시 시작하세요.", unreachable: "지금 계정 서비스에 연결할 수 없어요.", failed: "로그인을 마치지 못했어요. 다시 해 보세요." },
  why: { declined: "계정의 다른 기기에서 거절했어요.", expired: "시간 안에 승인되지 않았어요. 다시 로그인한 뒤 이 PC를 한 번 더 추가하세요.", signed_out: "로그인이 끝났어요. 다시 로그인하세요.", unreachable: "지금 계정 서비스에 연결할 수 없어요.", old_sign_in: "로그인한 지 10분이 넘었어요. 다시 로그인한 뒤 한 번 더 해 보세요.", other_sign_in: "이 기기에서 직접 로그인해야 할 수 있어요.", new_way_in: "방금 추가된 방법으로 로그인했어요. 내일 다시 해 보세요.", came_back: "이 PC가 다시 연결됐거나 새로 추가됐어요. 제거된 것은 없어요.", too_many: "오늘 이 계정에 추가할 수 있는 PC 수를 다 썼어요. 나중에 다시 해 보세요.", refused: "이 PC를 추가하지 못했어요. 다시 해 보세요.", failed: "처리하지 못했어요. 다시 해 보세요." },
};
const ja: typeof en = {
  title: "アカウント", signedIn: (by) => `${by} でサインイン済み`, id: (id) => `アカウント ID: ${id}`, out: "スマートフォンやほかの PC から自分の PC を使うには、サインインしてください。", none: "このページではサインインできません。PC 本体で Ovis を開くか、app.ovis.sh を開いてください。",
  with: (by) => `${by} でサインイン`, signIn: "サインイン", signingIn: "開いたページでサインインを完了してください。", open: "サインインページを開く", code: "そこで次のコードを入力してください:", signOut: "サインアウト", signOutTitle: "このデバイスでサインアウトしますか?", signOutText: "このデバイスは、直接ペアリングした PC にだけ接続できるようになります。PC とほかのデバイスはアカウントに残ります。",
  loading: "読み込み中…", failed: "アカウントを読み込めませんでした。", again: "もう一度試す", devices: "アカウントのデバイス", pcs: "アカウントの PC", noDevices: "ほかのデバイスはまだありません。", noPcs: "PC はまだありません。",
  here: "このデバイス", unnamed: (no) => `デバイス ${no}`, used: (day) => `最終使用 ${day}`, useUnknown: "最終使用は不明", seen: (when) => `最終接続 ${when}`, notAdded: "未追加: コードでサインインした PC", neverSeen: "まだ接続されていません",
  remove: "削除", removeOne: (name) => `${name} を削除`, removeTitle: (name) => `アカウントから ${name} を削除しますか?`, deviceText: "そのデバイスはサインアウトされ、アカウントのどの PC にも入れなくなります。コードによるペアリングは残ります。", pcText: "アカウントのデバイスは、アカウント経由ではこの PC に接続できなくなります。コードによるペアリングは残ります。",
  addThis: "この PC はまだアカウントにありません。", add: "この PC を追加", adding: "追加しています…", waits: "この PC を追加するには、アカウントのほかのデバイスで許可してください。", relayOff: "先にこの PC のリレーをオンにしてから追加してください。", other: "この PC は別のアカウントにあります。", mine: "この PC は自分のアカウントにあります。", isIn: (id) => `この PC はアカウント ${id} にあります。`,
  ends: { other: "サインインしていたアカウントとは別のアカウントです。何も変更されていません。", cancelled: "", denied: "サインインが中止されたか、拒否されました。", expired: "サインインに時間がかかりすぎました。もう一度始めてください。", unreachable: "現在、アカウントサービスに接続できません。", failed: "サインインが完了しませんでした。もう一度お試しください。" },
  why: { declined: "アカウントのほかのデバイスで拒否されました。", expired: "時間内に許可されませんでした。サインインし直してから、この PC をもう一度追加してください。", signed_out: "サインインが終了しました。もう一度サインインしてください。", unreachable: "現在、アカウントサービスに接続できません。", old_sign_in: "サインインから 10 分以上たっています。もう一度サインインしてから、やり直してください。", other_sign_in: "この操作には、このデバイスでのサインインが必要です。", new_way_in: "追加されたばかりの方法でサインインしています。明日もう一度お試しください。", came_back: "この PC は再び接続されたか、新しく追加されました。何も削除されていません。", too_many: "このアカウントに今日追加できる PC の上限に達しました。あとでもう一度お試しください。", refused: "この PC を追加できませんでした。もう一度お試しください。", failed: "処理できませんでした。もう一度お試しください。" },
};
const zh: typeof en = {
  title: "账号", signedIn: (by) => `已使用 ${by} 登录`, id: (id) => `账号 ID：${id}`, out: "登录后即可从手机和其他电脑使用你的电脑。", none: "此页面无法登录。请在电脑本机上打开 Ovis，或打开 app.ovis.sh。",
  with: (by) => `使用 ${by} 登录`, signIn: "登录", signingIn: "请在打开的页面中完成登录。", open: "打开登录页面", code: "在那里输入此代码：", signOut: "退出登录", signOutTitle: "在此设备上退出登录？", signOutText: "此设备之后只能连接直接配对过的电脑。你的电脑和其他设备仍保留在账号中。",
  loading: "正在加载…", failed: "无法读取账号。", again: "重试", devices: "账号中的设备", pcs: "账号中的电脑", noDevices: "还没有其他设备。", noPcs: "还没有电脑。",
  here: "此设备", unnamed: (no) => `设备 ${no}`, used: (day) => `上次使用 ${day}`, useUnknown: "上次使用时间未知", seen: (when) => `上次连接 ${when}`, notAdded: "未添加：通过代码登录的电脑", neverSeen: "尚未连接",
  remove: "移除", removeOne: (name) => `移除 ${name}`, removeTitle: (name) => `从你的账号中移除 ${name}？`, deviceText: "该设备将退出登录，账号中的所有电脑都不再允许它进入。通过代码完成的配对会保留。", pcText: "账号中的设备将无法再通过账号连接这台电脑。通过代码完成的配对会保留。",
  addThis: "这台电脑还不在你的账号中。", add: "添加这台电脑", adding: "正在添加…", waits: "请在账号的另一台设备上同意添加这台电脑。", relayOff: "请先开启这台电脑的中继，然后再添加。", other: "这台电脑属于另一个账号。", mine: "这台电脑在你的账号中。", isIn: (id) => `这台电脑在账号 ${id} 中。`,
  ends: { other: "这不是你之前登录的账号。未做任何更改。", cancelled: "", denied: "登录已取消或被拒绝。", expired: "登录耗时过长。请重新开始。", unreachable: "目前无法连接账号服务。", failed: "登录未完成。请重试。" },
  why: { declined: "账号中的另一台设备拒绝了请求。", expired: "未在规定时间内获得同意。请重新登录，然后再次添加这台电脑。", signed_out: "登录已失效。请重新登录。", unreachable: "目前无法连接账号服务。", old_sign_in: "你的登录已超过十分钟。请重新登录，然后再试一次。", other_sign_in: "需要在此设备上登录才能执行此操作。", new_way_in: "你使用的登录方式刚刚添加。请明天再试。", came_back: "这台电脑已重新连接或重新添加。未移除任何内容。", too_many: "此账号今天可添加的电脑数量已用完。请稍后再试。", refused: "这台电脑未能加入。请重试。", failed: "未能完成。请重试。" },
};
export const w: typeof en = { en, ko, ja, zh }[language];
/** How they are written everywhere. */
export const PROVIDERS: Readonly<Record<string, string>> = { github: "GitHub", google: "Google", apple: "Apple" };
