import { language } from "./words.ts";

/** What the card says that lets a PC or a device in. It comes with that. */
const en = {
  label: "Waiting for your answer", addPc: "Add this PC to your account?", letIn: "Let this device in again?",
  calls: (name: string) => `It calls itself “${name}”.`, from: (what: string) => `Asked from: ${what}`, asked: (time: string) => `A sign-in code brought it at ${time}.`,
  only: "Add it only if you started this yourself on that PC. If somebody gave you the code, or you started nothing, say no.",
  was: (name: string) => `“${name}” was removed on this PC and asks to come back over Tailscale.`, login: (login: string) => `Tailscale login: ${login}`, node: (id: string) => `Tailscale device: ${id}`,
  left: (minutes: number) => minutes === 1 ? "1 minute left" : `${minutes} minutes left`, over: "Its time ran out. To add this PC, start again there.",
  add: "Add", allow: "Allow", no: "No", busy: "One moment…", signIn: "Sign in again", others: (n: number) => `${n} more`,
  why: {
    old_sign_in: "Your sign-in is more than ten minutes old. Sign in again, then answer once more.", other_sign_in: "Sign in on this device itself to answer.",
    too_many: "This account has added as many PCs as it can today. Try again later.", two_step: "This account cannot add a PC here. Scan the QR code on the PC instead.",
    locked: "Unlock this PC before you let a device in.", failed: "That did not work. Try again.",
  },
};
const ko: typeof en = {
  label: "답을 기다리는 요청", addPc: "이 PC를 내 계정에 추가할까요?", letIn: "이 기기를 다시 들여보낼까요?",
  calls: (name) => `스스로 “${name}”(이)라고 해요.`, from: (what) => `요청한 곳: ${what}`, asked: (time) => `${time}에 로그인 코드로 들어온 요청이에요.`,
  only: "그 PC에서 직접 시작한 일일 때만 추가하세요. 누가 코드를 줬거나 시작한 일이 없으면 거절하세요.",
  was: (name) => `“${name}”은(는) 이 PC에서 제거된 기기예요. Tailscale로 다시 들어오려고 해요.`, login: (login) => `Tailscale 로그인: ${login}`, node: (id) => `Tailscale 기기: ${id}`,
  left: (minutes) => `${minutes}분 남음`, over: "시간이 지났어요. 이 PC를 추가하려면 그 PC에서 다시 시작하세요.",
  add: "추가", allow: "허용", no: "거절", busy: "잠시만요…", signIn: "다시 로그인", others: (n) => `외 ${n}개`,
  why: {
    old_sign_in: "로그인한 지 10분이 넘었어요. 다시 로그인한 뒤 한 번 더 답하세요.", other_sign_in: "답하려면 이 기기에서 직접 로그인하세요.",
    too_many: "오늘 이 계정에 추가할 수 있는 PC 수를 다 썼어요. 나중에 다시 해 보세요.", two_step: "이 계정은 여기서 PC를 추가할 수 없어요. 대신 PC의 QR 코드를 스캔하세요.",
    locked: "기기를 들여보내기 전에 이 PC의 잠금을 푸세요.", failed: "처리하지 못했어요. 다시 해 보세요.",
  },
};
const ja: typeof en = {
  label: "回答を待っているリクエスト", addPc: "この PC をアカウントに追加しますか?", letIn: "このデバイスのアクセスをもう一度許可しますか?",
  calls: (name) => `「${name}」と名乗っています。`, from: (what) => `リクエスト元: ${what}`, asked: (time) => `${time} にサインインコードで届いたリクエストです。`,
  only: "その PC で自分が始めた場合だけ追加してください。誰かからコードを渡された場合や、心当たりがない場合は拒否してください。",
  was: (name) => `「${name}」はこの PC で削除されたデバイスです。Tailscale からもう一度接続しようとしています。`, login: (login) => `Tailscale のアカウント: ${login}`, node: (id) => `Tailscale のデバイス: ${id}`,
  left: (minutes) => `残り ${minutes} 分`, over: "期限が切れました。この PC を追加するには、その PC でもう一度始めてください。",
  add: "追加", allow: "許可", no: "拒否", busy: "お待ちください…", signIn: "もう一度サインイン", others: (n) => `ほか ${n} 件`,
  why: {
    old_sign_in: "サインインから 10 分以上たっています。もう一度サインインしてから、あらためて回答してください。", other_sign_in: "回答するには、このデバイスでサインインしてください。",
    too_many: "このアカウントに今日追加できる PC の上限に達しました。あとでもう一度お試しください。", two_step: "このアカウントではここから PC を追加できません。代わりに PC の QR コードを読み取ってください。",
    locked: "デバイスを許可する前に、この PC のロックを解除してください。", failed: "処理できませんでした。もう一度お試しください。",
  },
};
const zh: typeof en = {
  label: "等待你回应的请求", addPc: "将这台电脑添加到你的账号？", letIn: "允许此设备重新进入？",
  calls: (name) => `它自称“${name}”。`, from: (what) => `请求来自：${what}`, asked: (time) => `该请求于 ${time} 通过登录代码发出。`,
  only: "仅当你本人在那台电脑上发起时才添加。如果代码是别人给你的，或你没有发起过，请拒绝。",
  was: (name) => `“${name}”已在这台电脑上被移除，现在请求通过 Tailscale 重新进入。`, login: (login) => `Tailscale 账号：${login}`, node: (id) => `Tailscale 设备：${id}`,
  left: (minutes) => `剩余 ${minutes} 分钟`, over: "请求已过期。要添加这台电脑，请在那台电脑上重新开始。",
  add: "添加", allow: "允许", no: "拒绝", busy: "请稍候…", signIn: "重新登录", others: (n) => `另有 ${n} 个`,
  why: {
    old_sign_in: "你的登录已超过十分钟。请重新登录，然后再次回应。", other_sign_in: "请在此设备上登录后再回应。",
    too_many: "此账号今天可添加的电脑数量已用完。请稍后再试。", two_step: "此账号无法在这里添加电脑。请改为扫描电脑上的二维码。",
    locked: "允许设备进入之前，请先解锁这台电脑。", failed: "未能完成。请重试。",
  },
};
export const w: typeof en = { en, ko, ja, zh }[language];
