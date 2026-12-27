import { X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { Notices } from "../protocol/v1.ts";
import { alertTrouble, appAlerts, TURNED, turnOn, turnOnAnew } from "./alerts.ts";
import { useMeant } from "./card.tsx";
import { settingsLink, TOOL } from "./parts.tsx";
import { whyNone } from "./no-alerts.ts";
import { newerPage, pageIsThere } from "./page.ts";
import type { PcView } from "./pc.ts";
import { pcOf, shownOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { saved } from "./settings.ts";
import { APP, devicesAt, ended, fetch, HOME, joins, leaveFor, PAGE, SERVED, today, visitAt } from "./way.ts";
import { clock, language, t } from "./words.ts";

const WORDS = {
  en: {
    open: (address: string) => `Anyone who can reach ${address} on your network can type into every pane: no access token is set and no device is paired yet.`,
    joined: (name: string, time: string, by?: string) => by === undefined ? `A new device was paired at ${time}: ${name}. If that was not you, revoke it.` : `A new device joined at ${time}: ${name}, approved on ${by}. If that was not you, revoke it.`,
    waits: (name: string) => `${name}, a device that was removed here, asks to be let in again.`, answer: "Answer",
    joins: (name: string) => `A PC that calls itself “${name}” waits to be added to your account. If you did not start this, say no.`,
    ended: "Your sign-in ended. Sign in again to see every PC of your account.", removed: "This device was removed from your account. Sign in again to connect to your other PCs.",
    relay: {
      sign_in: "The Ovis relay needs an Ovis account: devices reach this PC only over the same Wi-Fi or Tailscale.", not_listed: "This PC is not in your Ovis account: devices reach it only over the same Wi-Fi or Tailscale.",
      pcs: "Your account has as many PCs as the Ovis relay takes: devices reach this one only over the same Wi-Fi or Tailscale.", data: "Your account has used up its data on the Ovis relay: new devices reach this PC only over the same Wi-Fi or Tailscale.",
      soon: (day: string) => `From ${day} on the Ovis relay needs an Ovis account.`, due: "The Ovis relay needs an Ovis account by now. Without one devices will soon reach this PC only over the same Wi-Fi or Tailscale.",
    }, signIn: "Sign in", account: "Account",
    lost: (time: string) => `Terminals stopped all at once at ${time}, likely out of memory.`,
    logout: "Agents and terminals stop when the last login to this account ends. To keep them, run on the PC: ",
    refused: "The push service refused the last alert to this device. Turn alerts on again to get another address there.",
    version: (name: string | null) => name === null ? "An Ovis update is available." : `Ovis v${name} is available.`,
    install: { ios: "To get alerts on this device, add Ovis to its Home Screen: Share > Add to Home Screen.", android: "Install Ovis as an app, with alerts and a window of its own: browser menu > Install app." },
    older: "Ovis was updated. This page is still the old version.", reload: "Load again",
    devices: "Connect devices", again: "Turn alerts on again", turning: "Turning alerts on…", alerts: "Alerts", news: "What's new",
    before: "New screens. ", back: "The earlier ones", after: " are also in the ⋯ menu at the top right.", dismiss: "Dismiss",
  },
  ja: {
    open: (address: string) => `同じネットワークで ${address} に接続できる人は誰でも、すべてのペインに入力できます。アクセストークンが設定されておらず、ペアリング済みのデバイスもまだありません。`,
    joined: (name: string, time: string, by?: string) => by === undefined ? `${time} に新しいデバイスがペアリングされました: ${name}。心当たりがなければ、取り消してください。` : `${time} に新しいデバイスが ${by} の承認で追加されました: ${name}。心当たりがなければ、取り消してください。`,
    waits: (name: string) => `ここから削除したデバイス ${name} が、もう一度アクセスの許可を求めています。`, answer: "回答する",
    joins: (name: string) => `「${name}」と名乗る PC が、アカウントへの追加を待っています。自分で始めたことでなければ、拒否してください。`,
    ended: "サインインが終了しました。アカウントのすべての PC を表示するには、もう一度サインインしてください。", removed: "このデバイスはアカウントから削除されました。ほかの PC に接続するには、もう一度サインインしてください。",
    relay: {
      sign_in: "Ovis リレーには Ovis アカウントが必要です。今は同じ Wi-Fi か Tailscale からだけこの PC に接続できます。", not_listed: "この PC は Ovis アカウントにありません。同じ Wi-Fi か Tailscale からだけ接続できます。",
      pcs: "アカウントの PC が Ovis リレーの上限に達しています。この PC には同じ Wi-Fi か Tailscale からだけ接続できます。", data: "アカウントの Ovis リレーのデータ量を使い切りました。新しいデバイスは同じ Wi-Fi か Tailscale からだけこの PC に接続できます。",
      soon: (day: string) => `${day}から、Ovis リレーには Ovis アカウントが必要になります。`, due: "Ovis リレーには Ovis アカウントが必要になりました。ないと、まもなく同じ Wi-Fi か Tailscale からしかこの PC に接続できなくなります。",
    }, signIn: "サインイン", account: "アカウント",
    lost: (time: string) => `${time} にターミナルが一斉に停止しました。メモリ不足の可能性があります。`,
    logout: "このアカウントの最後のログインが終わると、エージェントとターミナルも停止します。動かし続けるには、PC で次を実行してください: ",
    refused: "このデバイスへの前回の通知が、プッシュサービスに拒否されました。通知をもう一度オンにすると、新しい宛先が登録されます。",
    version: (name: string | null) => name === null ? "Ovis の更新があります。" : `Ovis v${name} が公開されました。`,
    install: { ios: "このデバイスで通知を受け取るには、Ovis をホーム画面に追加してください: 共有 > ホーム画面に追加。", android: "Ovis をアプリとしてインストールすると、通知を受け取れ、専用のウィンドウで使えます: ブラウザーのメニュー > アプリをインストール。" },
    older: "Ovis は更新されましたが、このページはまだ古いバージョンです。", reload: "再読み込み",
    devices: "デバイスを接続", again: "通知をもう一度オンにする", turning: "通知をオンにしています…", alerts: "通知", news: "更新内容",
    before: "新しい画面です。", back: "以前の画面", after: "は、右上の ⋯ メニューからも開けます。", dismiss: "閉じる",
  },
  zh: {
    open: (address: string) => `同一网络上任何能访问 ${address} 的人都可以向所有窗格输入内容：尚未设置访问 Token，也没有已配对的设备。`,
    joined: (name: string, time: string, by?: string) => by === undefined ? `${time} 有新设备完成配对：${name}。如果不是你本人操作，请撤销它。` : `${time} 有新设备经 ${by} 批准加入：${name}。如果不是你本人操作，请撤销它。`,
    waits: (name: string) => `已在此移除的设备 ${name} 请求重新进入。`, answer: "回应",
    joins: (name: string) => `一台自称“${name}”的电脑正在等待加入你的账号。如果不是你发起的，请拒绝。`,
    ended: "登录已失效。请重新登录以查看账号中的所有电脑。", removed: "此设备已从你的账号中移除。请重新登录以连接你的其他电脑。",
    relay: {
      sign_in: "使用 Ovis 中继需要 Ovis 账号：设备目前只能通过同一 Wi-Fi 或 Tailscale 连接此电脑。", not_listed: "此电脑不在你的 Ovis 账号中：设备只能通过同一 Wi-Fi 或 Tailscale 连接它。",
      pcs: "你账号中的电脑数量已达到 Ovis 中继的上限：设备只能通过同一 Wi-Fi 或 Tailscale 连接此电脑。", data: "你账号的 Ovis 中继流量已用完：新设备只能通过同一 Wi-Fi 或 Tailscale 连接此电脑。",
      soon: (day: string) => `从${day}起，使用 Ovis 中继需要 Ovis 账号。`, due: "现在使用 Ovis 中继需要 Ovis 账号。没有账号的话，设备很快将只能通过同一 Wi-Fi 或 Tailscale 连接此电脑。",
    }, signIn: "登录", account: "账号",
    lost: (time: string) => `终端在 ${time} 全部同时停止，可能是内存不足。`,
    logout: "此账户的最后一个登录会话结束时，Agent 和终端都会停止。要让它们继续运行，请在电脑上执行：",
    refused: "推送服务拒绝了发往此设备的上一条提醒。请重新开启提醒以获取新的推送地址。",
    version: (name: string | null) => name === null ? "Ovis 有可用更新。" : `Ovis v${name} 已发布。`,
    install: { ios: "要在此设备上接收提醒，请将 Ovis 添加到主屏幕：共享 > 添加到主屏幕。", android: "将 Ovis 安装为应用，即可接收提醒并在独立窗口中使用：浏览器菜单 > 安装应用。" },
    older: "Ovis 已更新，但此页面仍是旧版本。", reload: "重新加载",
    devices: "连接设备", again: "重新开启提醒", turning: "正在开启提醒…", alerts: "提醒", news: "更新内容",
    before: "这是新版界面。", back: "旧版界面", after: "也可以从右上角的 ⋯ 菜单打开。", dismiss: "关闭",
  },
  ko: {
    open: (address: string) => `같은 네트워크에서 ${address}에 닿는 사람은 누구나 모든 패널에 입력할 수 있어요. 접속 토큰도, 페어링된 기기도 아직 없어요.`,
    joined: (name: string, time: string, by?: string) => by === undefined ? `${time}에 새 기기가 페어링됐어요: ${name}. 본인이 아니라면 폐기하세요.` : `${time}에 새 기기가 ${by}의 승인으로 들어왔어요: ${name}. 본인이 아니라면 폐기하세요.`,
    waits: (name: string) => `여기서 지운 기기 ${name}이(가) 다시 들어오게 해 달라고 해요.`, answer: "답하기",
    joins: (name: string) => `스스로를 “${name}”(이)라고 하는 PC가 내 계정에 추가되기를 기다려요. 직접 시작한 일이 아니라면 거절하세요.`,
    ended: "로그인이 끝났어요. 계정의 PC를 모두 보려면 다시 로그인하세요.", removed: "이 기기가 계정에서 제거됐어요. 다른 PC에 연결하려면 다시 로그인하세요.",
    relay: {
      sign_in: "Ovis 릴레이를 쓰려면 Ovis 계정이 필요해요. 지금은 같은 Wi-Fi나 Tailscale로만 이 PC에 닿아요.", not_listed: "이 PC가 Ovis 계정에 없어요. 지금은 같은 Wi-Fi나 Tailscale로만 닿아요.",
      pcs: "계정에서 Ovis 릴레이로 쓸 수 있는 PC 수가 다 찼어요. 이 PC에는 같은 Wi-Fi나 Tailscale로만 닿아요.", data: "계정의 Ovis 릴레이 데이터를 다 썼어요. 새 기기는 같은 Wi-Fi나 Tailscale로만 이 PC에 닿아요.",
      soon: (day: string) => `${day}부터 Ovis 릴레이를 쓰려면 Ovis 계정이 필요해요.`, due: "이제 Ovis 릴레이를 쓰려면 Ovis 계정이 필요해요. 없으면 곧 같은 Wi-Fi나 Tailscale로만 이 PC에 닿아요.",
    }, signIn: "로그인", account: "계정",
    lost: (time: string) => `${time}에 터미널이 한꺼번에 멈췄어요. 메모리가 부족했던 것 같아요.`,
    logout: "이 계정의 마지막 로그인이 끝나면 에이전트와 터미널이 모두 멈춰요. 멈추지 않게 하려면 PC에서 실행하세요: ",
    refused: "푸시 서비스가 이 기기로 보낸 마지막 알림을 거부했어요. 알림을 다시 켜면 새 주소를 받아요.",
    version: (name: string | null) => name === null ? "Ovis 업데이트가 있어요." : `Ovis v${name}이 나왔어요.`,
    install: { ios: "이 기기에서 알림을 받으려면 Ovis를 홈 화면에 추가하세요: 공유 > 홈 화면에 추가.", android: "Ovis를 앱으로 설치하면 알림을 받고 따로 열어 쓸 수 있어요: 브라우저 메뉴 > 앱 설치." },
    older: "Ovis가 업데이트됐는데 이 화면은 아직 그 전 버전이에요.", reload: "다시 불러오기",
    devices: "기기 연결", again: "알림 다시 켜기", turning: "알림을 켜는 중…", alerts: "알림", news: "업데이트 내용",
    before: "새 화면이에요. ", back: "이전 화면", after: "은 오른쪽 위 ⋯ 메뉴에도 있어요.", dismiss: "닫기",
  },
}[language];

/** What asks this PC's own window to let it in gives up after two minutes. */
const HERE = SERVED && /^(?:localhost|127\.|\[::1\])/.test(location.hostname);
const ASK_MS = HERE ? 15_000 : 60_000, SEEN_MS = 2_000, LOST_MS = 24 * 3_600_000;
/** What was put away on this device, by the names of its lines: each for as long as it is so, and told again when it comes back. */
const AWAY = `ovis:next-put-away${PAGE === null ? "" : `:${PAGE}`}`, NEW = "new", TOLD = "ovis:next-told";
const putAway = (): string[] => { const kept = saved(AWAY); return Array.isArray(kept) ? kept : []; };

type Found = Notices & { alerts: Awaited<ReturnType<typeof alertTrouble>> };
/** The account's service is asked for them no sooner than this page has shown what somebody came to see, then so often, and not again at once by who comes and goes. */
const JOINS_FIRST_MS = 2_000, JOINS_MS = 120_000, JOINS_AGAIN_MS = 20_000;
interface OfAccount { waiting: Awaited<ReturnType<NonNullable<typeof joins>>>; over: Awaited<ReturnType<NonNullable<typeof ended>>> }
/** The PCs that wait to be added to the account, and whether the sign-in to it is over. It is no matter of the PC shown, which may be off, and that service may take long: nothing else waits for it, and what it told last stays while it does not answer. */
function useAccount(): OfAccount {
  const [told, setTold] = useState<OfAccount>({ waiting: [], over: null });
  useEffect(() => {
    if (!joins && !ended) return;
    let over = false, asks = false, last = 0;
    const look = (): void => {
      if (document.hidden || asks || Date.now() - last < JOINS_AGAIN_MS) return;
      [asks, last] = [true, Date.now()];
      const tell = (now: Partial<OfAccount>): void => { if (!over) setTold((before) => ({ ...before, ...now })); };
      // a sign-in may turn out to be over only as they are asked for
      void Promise.resolve(joins?.()).then((waiting = []) => tell({ waiting }), (error: unknown) => { console.warn(error); })
        .then(() => ended?.()).then((over = null) => tell(over ? { over, waiting: [] } : { over }), (error: unknown) => { console.warn(error); }).finally(() => { asks = false; });
    };
    const first = setTimeout(look, JOINS_FIRST_MS), timer = setInterval(look, JOINS_MS);
    document.addEventListener("visibilitychange", look);
    return () => { over = true; clearTimeout(first); clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, []);
  return told;
}
interface Line { name: string; text: ReactNode; does?: ReactNode; /** The device it is about. */ device?: string; /** Nobody puts it away: it goes once it is so no longer. */ stays?: true }

/** Under today's name: a phone was told how Ovis comes to its home screen, and is not told again, there or here. */
const INSTALL = "install", HINTED = "ovis:install-hint-dismissed";
/** Which phone it is whose browser shows this, over https, which alerts need; null for an app, one from the home screen too. */
function phone(): "ios" | "android" | null {
  const { userAgent, maxTouchPoints } = navigator;
  if (APP || "Capacitor" in window || !isSecureContext || matchMedia("(display-mode: standalone), (display-mode: minimal-ui)").matches || recall(HINTED) !== null) return null;
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1) ? "ios" : /Android/.test(userAgent) ? "android" : null;
}

/** Whether the new page is on its way. The worker (sw.js) shows the page it keeps where the PC takes long, and that is this one still. */
async function loadAnew(): Promise<boolean> {
  if (!await pageIsThere()) return false;
  await globalThis.caches?.open("ovis-next").then((all) => all.delete(`${HOME}/`)).catch(() => {});
  location.reload();
  return true;
}

const inShell = (word: string): string => /^[\w.-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
const LINK = "relative font-medium text-accent touch:before:absolute touch:before:-inset-x-1 touch:before:-inset-y-3.5";

/**
 * What whoever uses this PC or this device ought to know and no row of the list tells: one line at its foot, the
 * weightiest first, and the next one once that is put away. That this PC is open to its network stays above it. `newHere`: they know the earlier screens, and not yet that these are new.
 */
export function Notice({ pc, pcs, newHere }: { pc: PcView; pcs: readonly PcView[]; newHere: boolean }) {
  const { address } = pc, live = pc.connection === "live", account = useAccount();
  const [found, setFound] = useState<Found | null>(null), [away, setAway] = useState(() => newHere && recall(TOLD) === null ? putAway() : [...putAway(), NEW]);
  const [turning, setTurning] = useState(false), [newer, setNewer] = useState<string>(), [loading, setLoading] = useState(false), [asked, ask] = useState(0);
  useEffect(() => {
    if (!live) return;
    let over = false, begun = 0, shown = 0;
    const look = async (): Promise<void> => {
      if (document.hidden) return;
      const which = ++begun;
      // that page may be long on its way, and nothing waits for it
      void newerPage().then((now) => { if (!over) setNewer(now); });
      const [answer, alerts] = await Promise.all([fetch(`${address}/v1/notices?age=${Math.round(performance.now())}`), alertTrouble()]);
      // an Ovis from before these has none to tell, or none to who may only watch
      if (!answer.ok && answer.status !== 404 && answer.status !== 403) return;
      const now: Found = { ...answer.ok ? await answer.json() as Notices : { devices: [] }, alerts };
      // what a later look found stands already
      if (over || which < shown) return;
      shown = which;
      setFound(now);
      // what is so no longer is told again if it comes back
      const told = new Set(linesOf(now).map(({ name }) => name)), kept = putAway();
      // nobody can tell just now why the relay keeps out, or whether it does.
      // A device and a version come once. Another window may not be told of that device, and while a newer one is looked for there is none; a PC may be away, and does not always say which page it has
      const holds = (name: string): boolean => told.has(name) || /^(?:device|version|lost|logout|join|ended|older):/.test(name) || (alerts === undefined && name.startsWith("alerts:")) || (now.relay?.why === "other" && name.startsWith("relay:")), still = kept.filter(holds);
      if (still.length < kept.length) remember(AWAY, JSON.stringify(still));
      setAway((put) => [...new Set([...still, ...put.filter((name) => name === NEW || name === INSTALL || holds(name))])]);
    };
    const looks = (): void => { look().catch((error: unknown) => { console.warn(error); }); }, timer = setInterval(looks, ASK_MS);
    looks();
    document.addEventListener("visibilitychange", looks);
    // at the start it is known only a moment after the first look whether this device gets an address for its alerts
    window.addEventListener(TURNED, looks);
    return () => { over = true; clearInterval(timer); document.removeEventListener("visibilitychange", looks); window.removeEventListener(TURNED, looks); };
  }, [live, address, asked]);

  const putDown = ({ name, device }: Pick<Line, "name" | "device">): void => {
    if (name === NEW) return remember(TOLD, "1");
    if (name === INSTALL) return remember(HINTED, "1");
    // today's screens keep it so too
    if (/^(?:join|ended):/.test(name)) return remember(name.slice(name.indexOf(":") + 1), "1");
    remember(AWAY, JSON.stringify([...putAway(), name]));
    // looked at here is looked at everywhere; a device that may only watch puts it away for itself
    if (device !== undefined) void fetch(`${address}/api/devices/joins/seen`, { method: "POST", keepalive: true, headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify({ event_id: device }) }).catch(() => {});
  };
  // a PC whose programs would stay now is told of again should that change
  const stay = pcs.map((one) => one.connection === "live" && pcOf(one)?.problem === null && !pcOf(one)?.logout ? `logout:${one.address}` : "").filter((name) => away.includes(name)).join(" ");
  useEffect(() => {
    if (!stay) return;
    const others = (names: readonly string[]): string[] => names.filter((name) => !stay.split(" ").includes(name));
    remember(AWAY, JSON.stringify(others(putAway())));
    setAway(others);
  }, [stay]);
  const close = (line: Line): void => { setAway((put) => [...put, line.name]); putDown(line); };
  // the line stays until one is back: another one in its place would take the link along before the browser follows it
  const settings = (words: string, page: string, line?: Omit<Line, "text">, section?: string): ReactNode => {
    // A PC has these pages here. The app and the account sign-in still use the earlier settings.
    const here = SERVED && !section && !(page === "alerts" && appAlerts), { href, onClick } = here ? { href: page === "environments" ? devicesAt() : `${HOME}/settings/${page}`, onClick: () => {} } : settingsLink(live, page, section);
    // over these screens that page is only laid, and the line would stand under it still
    return <a className={LINK} href={href} onClick={(event) => { if (line) { putDown(line); if (here) setTimeout(() => setAway((put) => [...put, line.name])); } onClick(event); }}>{words}</a>;
  };
  // where another page looks after the alerts, that is where they are turned on
  const again = (turn: () => Promise<boolean>): ReactNode => SERVED && !appAlerts ? <button type="button" className={LINK} disabled={turning} onClick={() => {
    setTurning(true);
    turn().catch((error: unknown) => { console.warn(error); }).finally(() => { setTurning(false); ask((n) => n + 1); });
  }}>{turning ? WORDS.turning : WORDS.again}</button> : settings(WORDS.alerts, "alerts");
  /** Both are asked by a card that only today's screens have. */
  const answer = <a className={LINK} {...settingsLink(live, undefined, undefined, visitAt())}>{WORDS.answer}</a>;
  const earlier = (words: string): ReactNode => <a className={LINK} href={today()} onClick={(event) => { event.preventDefault(); leaveFor(event.currentTarget.href); }}>{words}</a>;
  const shown = shownOf(pcs), whose = ({ name }: PcView): string => shown.length > 1 ? `${name}: ` : "";
  function linesOf({ open, devices, waits, relay, version, alerts }: Found): Line[] {
    return [
      ...open !== undefined ? [{ name: "open", stays: true as const, text: WORDS.open(open), does: settings(WORDS.devices, "environments") }] : [],
      ...waits ? [{ name: `waits:${waits.id}`, text: WORDS.waits(waits.name), does: answer }] : [],
      ...account.waiting.map(({ id, name }) => ({ name: `join:${id}`, text: WORDS.joins(name), does: answer })),
      ...account.over ? [{ name: `ended:${account.over.id}`, text: account.over.removed ? WORDS.removed : WORDS.ended, does: settings(WORDS.signIn, "environments", undefined, "account") }] : [],
      ...devices.map(({ id, name, at, by }) => { const line = { name: `device:${id}`, device: id }; return { ...line, text: WORDS.joined(name, clock(at), by), does: settings(WORDS.devices, "environments", line) }; }),
      ...shown.flatMap((one) => { const lost = pcOf(one)?.lost; return lost === undefined || Date.now() - lost > LOST_MS ? [] : [{ name: `lost:${one.address}:${lost}`, text: whose(one) + WORDS.lost(clock(lost)) }]; }),
      ...shown.flatMap((one) => { const ends = pcOf(one)?.logout; return ends ? [{ name: `logout:${one.address}`, text: <>{whose(one)}{WORDS.logout}<code className="font-mono select-all">sudo loginctl enable-linger -- {ends.user === null ? "<user>" : inShell(ends.user)}</code></> }] : []; }),
      ...relay && relay.why !== "other" ? [{ name: `relay:${relay.why}${relay.from === undefined ? "" : ":soon"}`, text: relay.from !== undefined ? relay.from < Date.now() ? WORDS.relay.due : WORDS.relay.soon(new Date(relay.from).toLocaleDateString(language, { month: "long", day: "numeric" })) : WORDS.relay[relay.why], does: settings(relay.why === "sign_in" ? WORDS.signIn : WORDS.account, "environments", undefined, "account") }] : [],
      ...alerts === "unmade" ? [{ name: "alerts:unmade", text: whyNone(), does: again(turnOn) }] : [],
      ...alerts === "refused" ? [{ name: "alerts:refused", text: WORDS.refused, does: again(turnOnAnew) }] : [],
      ...newer && live ? [{ name: `older:${newer}`, text: WORDS.older, does: <button type="button" className={LINK} disabled={loading} onClick={() => { setLoading(true); void loadAnew().then(setLoading); }}>{loading ? t.opening : WORDS.reload}</button> }] : [],
      // nothing here puts it on: that is asked for where one reads what it brings
      ...version ? [{ name: `version:${version.id}`, text: WORDS.version(version.name), does: settings(WORDS.news, "about") }] : [],
    ];
  }

  const [kind] = useState(phone);
  // that these screens are new waits until it is known that nothing weightier is there. This PC says nothing while it is away, and others may
  const all: Line[] = found ? [...linesOf(found), { name: NEW, text: <>{WORDS.before}{earlier(WORDS.back)}{WORDS.after}</> }, ...kind ? [{ name: INSTALL, text: WORDS.install[kind] }] : []] : live ? [] : linesOf({ devices: [], alerts: null });
  const open = all.find(({ stays }) => stays), line = all.find(({ name, stays }) => !stays && !away.includes(name)), { isMeant } = useMeant(line?.name);
  // once it has stood there for a moment it does not come again
  const isNew = line?.name === NEW;
  useEffect(() => {
    if (!isNew) return;
    const timer = setInterval(() => { if (!document.hidden) { remember(TOLD, "1"); clearInterval(timer); } }, SEEN_MS);
    return () => clearInterval(timer);
  }, [isNew]);
  // a press meant for the line before it does not put this one away unread; the button is at the foot, where it stays though the next line is shorter
  return <>{open && <p role="status" className="flex-none border-t border-hair px-3 py-2 text-xs/normal text-dim wrap-anywhere">{open.text} {open.does}</p>}{line && <p role="status" className="flex flex-none items-end gap-2 border-t border-hair px-3 py-1 text-xs/normal text-dim" onClickCapture={(event) => { if (!isMeant()) { event.preventDefault(); event.stopPropagation(); } }}>
    <span className="min-w-0 flex-1 self-center py-1 wrap-anywhere">{line.text}{line.does && <> {line.does}</>}</span>
    <button type="button" className={`${TOOL} text-dim`} aria-label={WORDS.dismiss} title={WORDS.dismiss} onClick={() => close(line)}><X size={14} /></button>
  </p>}</>;
}
