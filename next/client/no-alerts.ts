import { alertsNow, appAlerts, canAlert, turnsHere } from "./alerts.ts";
import { SERVED } from "./way.ts";
import { language, t } from "./words.ts";

/** Why no alerts come, and what helps. */
const WHY = {
  en: {
    https: "Alerts need an address with https, and this one has none. Settings > PCs & devices has one through Tailscale.",
    home: "On an iPhone or iPad alerts come only to the app on the Home Screen: Share > Add to Home Screen, and turn them on there.",
    browser: "This browser cannot get alerts.",
    page: "Alerts come only while this page is open: ", none: "This device gets no alerts: ",
    push: "its push subscription could not be made. Check that push messaging is allowed in its settings, then try again.",
    brave: "Brave would not make a push subscription. Turn on Use Google services for push messaging in Brave's privacy settings, then try again.",
  },
  ja: {
    https: "通知には https のアドレスが必要ですが、このアドレスは https ではありません。設定 > PC とデバイス から、Tailscale で https のアドレスを使えます。",
    home: "iPhone と iPad では、ホーム画面に追加したアプリにだけ通知が届きます。共有 > ホーム画面に追加 の順にタップし、そのアプリで通知をオンにしてください。",
    browser: "このブラウザーは通知を受け取れません。",
    page: "通知が届くのは、このページを開いている間だけです。", none: "このデバイスには通知が届きません。",
    push: "プッシュ通知の登録を作成できませんでした。デバイスの設定でプッシュ通知が許可されているか確認してから、もう一度お試しください。",
    brave: "Brave がプッシュ通知の登録を作成しませんでした。Brave のプライバシー設定で「Use Google services for push messaging」をオンにしてから、もう一度お試しください。",
  },
  zh: {
    https: "提醒需要 https 地址，而当前地址不是 https。可在 设置 > 电脑和设备 中通过 Tailscale 获得 https 地址。",
    home: "在 iPhone 和 iPad 上，只有添加到主屏幕的应用才能收到提醒：点按 共享 > 添加到主屏幕，然后在该应用中开启提醒。",
    browser: "此浏览器无法接收提醒。",
    page: "只有在此页面打开时才会收到提醒。", none: "此设备收不到提醒。",
    push: "无法创建推送订阅。请检查设备设置中是否允许推送消息，然后重试。",
    brave: "Brave 未创建推送订阅。请在 Brave 的隐私设置中开启“Use Google services for push messaging”，然后重试。",
  },
  ko: {
    https: "알림은 https 주소에서만 켤 수 있는데, 이 주소에는 https가 없어요. 설정 > PC와 기기에서 Tailscale로 https 주소를 받을 수 있어요.",
    home: "iPhone과 iPad에서는 홈 화면에 추가한 앱에만 알림이 와요. 공유 > 홈 화면에 추가를 누르고, 거기서 켜세요.",
    browser: "이 브라우저는 알림을 받을 수 없어요.",
    page: "이 페이지가 열려 있는 동안에만 알림이 와요. ", none: "이 기기에는 알림이 오지 않아요. ",
    push: "푸시 구독을 만들지 못했어요. 기기 설정에서 푸시 메시지가 허용됐는지 확인하고 다시 시도하세요.",
    brave: "Brave가 푸시 구독을 만들지 않았어요. Brave 개인정보 설정에서 \"Use Google services for push messaging\"을 켜고 다시 시도하세요.",
  },
}[language];

export function whyNone(): string {
  // where another page looks after them, that one knows no more than this
  if (appAlerts) return WHY.none + WHY.push;
  if (alertsNow() === "page" || (!SERVED && (canAlert() || !turnsHere))) return (SERVED ? WHY.page : WHY.none) + ("brave" in navigator ? WHY.brave : WHY.push);
  if (canAlert()) return t.alertsFailed;
  if (!isSecureContext) return WHY.https;
  const { userAgent, maxTouchPoints } = navigator;
  return (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) && !matchMedia("(display-mode: standalone)").matches ? WHY.home : WHY.browser;
}
