import type { Words } from "./browser-words.ts";

export const zh: Words = {
  address: "地址", addressSuch: "example.com 或 localhost:5173", pageBack: "上一页", pageForward: "下一页", anAgent: "Agent",
  uses: (agent) => `${agent} 正在使用`, used: (agent) => `${agent} 之前在使用`, takeOver: "接管",
  youHave: "你正在使用此页面", cannotSee: (agent) => `期间 ${agent} 看不到此画面`, giveBack: "交还", handDone: "完成",
  youOpened: "你打开的页面", handTo: (agent) => `交给 ${agent}`,
  nobodyUses: "现在没有人在使用", goesOn: (agent) => `在聊天中提出要求，${agent} 就会继续使用它`, useIt: "自己使用", closePage: "关闭页面",
  closeWindow: "关闭窗口", backToPage: "这是页面打开的窗口。关闭后会回到原页面",
  says: (site) => `来自 ${site} 的消息`, thisPage: "此页面", yourAnswer: "回答", ok: "确定",
  leavesPage: "要离开此页面吗？", mayBeLost: "你填写的内容可能会丢失。", stay: "留下", leave: "离开",
  yourChoice: "选择", notListed: (more) => `还有 ${more} 项未显示。请关闭列表，输入开头的文字来选择`,
  terminalClosed: "打开此页面的终端已关闭",
  noPage: "这里还没有打开页面", opensOn: (pc) => `在上方输入地址，就会在 ${pc} 的浏览器中打开。`, showsToo: (agent) => `${agent} 打开的页面也会显示在这里。`,
  pageClosed: "此页面已关闭。", onlyWatches: "此设备只能查看，因此不显示页面。",
  keysGoThere: (key) => `页面。你的按键会发送到页面，按 ${key} 转到地址栏`,
  lost: "连接已断开。正在恢复…",
  failed: {
    browser: "无法在那台电脑上启动浏览器。请检查是否安装了 Chrome、Edge 或 Brave。", full: "那台电脑打开的页面已达上限。请先关闭一个。", address: "这不是网页地址。例如 example.com。",
    gone: "页面已关闭。", stuck: "页面没有响应，因此暂时不再向它发送内容。", failed: "未能成功。请重试。",
  },
};
