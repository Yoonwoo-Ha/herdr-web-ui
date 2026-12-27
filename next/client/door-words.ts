import { language } from "./words.ts";

/** What stands at the door of a PC. It comes with that. */
const en = {
  pair: "Pair this device", pairing: "Pairing…", unlock: "Unlock", unlocking: "Unlocking…",
  how: "Pair this device with a code from the PC: Settings → PCs & devices there, or the pair command in its terminal.", either: "This server requires an access token or a pairing code.",
  code: "Pairing code", short: "Enter all 6 digits of the pairing code.", wrongCode: "That code is wrong, used up or expired. Start a new pairing on the PC.",
  other: "Have an access token instead?", token: "Access token", wrongToken: "Token does not match.",
  removed: "This device was removed on the PC, so your Tailscale login no longer lets it in. Allow it on the PC's own screen, or pair it with a code.",
  someone: "Tailscale says this device belongs to someone other than this PC's owner. The owner can still let it in with a pairing code.",
  locked: "This PC is not ready to connect.", cookies: "Could not confirm this browser is paired. Check that cookies are enabled, then try again.", changePc: "Change PC", app: "Ovis app",
};
const ko: typeof en = {
  pair: "이 기기 페어링", pairing: "페어링 중…", unlock: "잠금 해제", unlocking: "잠금 해제 중…",
  how: "PC에서 받은 코드로 이 기기를 페어링하세요. 코드는 PC의 설정 → PC와 기기에서, 또는 PC 터미널의 pair 명령으로 받습니다.", either: "이 서버는 접속 토큰이나 페어링 코드가 필요합니다.",
  code: "페어링 코드", short: "페어링 코드 6자리를 모두 입력하세요.", wrongCode: "코드가 틀렸거나 이미 쓰였거나 만료되었습니다. PC에서 새 페어링을 시작하세요.",
  other: "접속 토큰이 있나요?", token: "접속 토큰", wrongToken: "토큰이 맞지 않습니다.",
  removed: "이 기기는 PC에서 제거되어 Tailscale 로그인으로는 더 이상 들어갈 수 없어요. PC 화면에서 허용하거나 코드로 페어링하세요.",
  someone: "Tailscale에 따르면 이 기기는 이 PC 주인이 아닌 다른 사람의 것입니다. 주인이 페어링 코드로 들여보낼 수는 있습니다.",
  locked: "이 PC는 아직 연결할 수 없어요.", cookies: "이 브라우저의 페어링을 확인할 수 없습니다. 쿠키가 허용되어 있는지 확인한 뒤 다시 시도하세요.", changePc: "PC 바꾸기", app: "Ovis 앱",
};
const ja: typeof en = {
  pair: "このデバイスをペアリング", pairing: "ペアリングしています…", unlock: "ロック解除", unlocking: "ロックを解除しています…",
  how: "PC から取得したコードでこのデバイスをペアリングしてください。コードは PC の 設定 → PCとデバイス、または PC のターミナルの pair コマンドで取得できます。", either: "このサーバーにはアクセストークンまたはペアリングコードが必要です。",
  code: "ペアリングコード", short: "ペアリングコードの 6 桁をすべて入力してください。", wrongCode: "コードが間違っているか、使用済みか、期限切れです。PC で新しいペアリングを開始してください。",
  other: "アクセストークンをお持ちですか?", token: "アクセストークン", wrongToken: "トークンが一致しません。",
  removed: "このデバイスは PC で削除されたため、Tailscale へのサインインでは入れなくなりました。PC 本体の画面で許可するか、コードでペアリングしてください。",
  someone: "Tailscale によると、このデバイスはこの PC の所有者以外のユーザーのものです。所有者はペアリングコードでアクセスを許可できます。",
  locked: "この PC はまだ接続できません。", cookies: "このブラウザーがペアリング済みであることを確認できませんでした。Cookie が有効か確認して、もう一度お試しください。", changePc: "PCを切り替え", app: "Ovis アプリ",
};
const zh: typeof en = {
  pair: "配对此设备", pairing: "正在配对…", unlock: "解锁", unlocking: "正在解锁…",
  how: "使用 PC 提供的代码配对此设备：在 PC 的“设置 → 电脑和设备”中获取，或在其终端中运行 pair 命令。", either: "此服务器需要访问 Token 或配对码。",
  code: "配对码", short: "请输入配对码的全部 6 位数字。", wrongCode: "该代码错误、已使用或已过期。请在 PC 上开始新的配对。",
  other: "有访问 Token？", token: "访问 Token", wrongToken: "Token 不匹配。",
  removed: "此设备已在 PC 上被移除，你的 Tailscale 登录不再能让它进入。请在 PC 本机屏幕上允许它，或用代码配对。",
  someone: "Tailscale 显示此设备属于此 PC 所有者以外的其他人。所有者仍可通过配对码让其访问。",
  locked: "这台电脑尚未准备好连接。", cookies: "无法确认此浏览器已配对。请检查是否允许 Cookie，然后重试。", changePc: "切换电脑", app: "Ovis 应用",
};
export const door: typeof en = { en, ko, ja, zh }[language];
