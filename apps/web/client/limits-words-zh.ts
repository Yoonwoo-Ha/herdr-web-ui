import type { Words } from "./limits-words.ts";

export const zh: Words = {
  usage: "订阅用量", counted: (percent, count) => count === "left" ? `剩余 ${percent}` : percent, spans: { session: "会话", day: "每日", week: "每周", month: "每月", other: "其他限额" },
  counts: { left: "剩余", used: "已用" }, readAgain: "刷新", sortAccounts: "账号排序", sorts: { manual: "默认顺序", remaining: "剩余最多", used: "用量最高" }, readFrom: "用量来源电脑",
  allPcs: "所有电脑", noAccounts: "尚无账号。", resetsIn: (time) => `${time}后重置`, resetSince: "上次读取后已重置", modelLimits: "模型限额", noLimits: "未报告限额",
  extraUse: "额外用量", credits: "额度", creditsLeft: (n) => `${n} 额度`, available: "可用", unlimited: "无限制", spent: (sum) => `已用 ${sum}`,
  readOn: (pc, when) => `在 ${pc} 读取，${when}`, hubAccount: "中心账号", againIn: (time) => `${time}后恢复`, slowDownIn: (time) => `查询过于频繁，${time}后重新读取。`,
  usageProblem: { signed_out: (name) => `登录已过期。请打开 ${name} 续期。`, locked: () => "服务器无法打开保存此登录信息的钥匙串。", failed: (name) => `无法读取 ${name} 的用量。`,
    slow_down: () => "查询过于频繁，稍后重新读取。", down: (name) => `${name} 繁忙或已停止服务。请稍后重试。`, timeout: (name) => `${name} 响应超时。`,
    offline: (name) => `此电脑无法连接到 ${name}。`, unreadable: (name) => `${name} 返回了 Ovis 无法读取的响应。`,
    resting: () => "限额已用完，暂停中", hub_signed_out: () => "请在中心重新登录。", hub_refused: () => "中心拒绝了密钥。", hub_down: () => "无法连接到中心。", hub: () => "中心无法读取此账号。" },
  parts: { "Cursor models": "Cursor 模型", "Other models": "其他模型" }, spare: "限额重置", spareLeft: (n) => `剩余 ${n} 次`, endsIn: (time) => `${time}后过期`, signInOver: "登录已过期。", signInAgain: "重新登录",
  signInAgainTo: (name) => `重新登录 ${name}`, signInTo: (name) => `登录 ${name}`, signInStarts: "正在此电脑上开始登录…",
  signInPage: (name) => `正在等待 ${name} 显示登录页面…`, openAndSignIn: "请打开登录页面并登录。", openSignInPage: "打开登录页面", enterCode: "在该页面输入这个一次性代码：",
  copyCode: "复制代码", waitsForPage: "正在等待页面批准…", pasteCode: "粘贴页面显示的代码", sendCode: "发送代码", codeFailed: "无法发送代码",
  codeAgain: "登录再次要求输入代码。请再粘贴一次。", signInEnds: "正在完成登录…", signedIn: (account) => account ? `已登录为 ${account}。` : "已登录。",
  notSignedIn: "登录流程已结束，但未登录成功。请重试，或在终端中登录。", signInFailed: "无法开始账号登录",
  signInLost: "无法跟踪登录进度。请选择“打开终端”，在终端中重试。", signInSlow: "登录耗时过长。请选择“打开终端”，在终端中重试。",
  onlyInTerminal: "此版本只能在终端中登录。请打开终端完成登录。", inTerminal: "打开终端", finish: "完成",
};
