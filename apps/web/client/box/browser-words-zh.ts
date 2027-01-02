import type { Words } from "./browser-words.ts";

export const zh: Words = {
  address: "地址", addressSuch: "搜索或输入地址", pageBack: "上一页", pageForward: "下一页", anAgent: "Agent",
  uses: (agent) => `${agent} 正在使用`, joins: "点按页面或直接输入，即可自己使用",
  youUse: "你正在使用", goesOnThen: (agent) => `期间 ${agent} 看不到此画面。你停手或在聊天中说一声，它就会继续`,
  waits: (agent) => `${agent} 正等着继续。你停手后，它很快就会继续`, handTo: (agent) => `交给 ${agent}`,
  sayDone: (agent) => `完成后，按此按钮或在聊天中说一声即可。在那之前 ${agent} 看不到此画面`, goesOn: (agent) => `在聊天中提出要求，${agent} 就会继续使用它`, closePage: "关闭页面",
  cannotSee: (agent) => `期间 ${agent} 看不到此画面`, giveBack: "交还",
  closeWindow: "关闭窗口", backToPage: "这是页面打开的窗口。关闭后会回到原页面",
  says: (site) => `来自 ${site} 的消息`, thisPage: "此页面", yourAnswer: "回答", ok: "确定",
  leavesPage: "要离开此页面吗？", mayBeLost: "你填写的内容可能会丢失。", stay: "留下", leave: "离开",
  yourChoice: "选择", notListed: (more) => `还有 ${more} 项未显示。请关闭列表，输入开头的文字来选择`,
  chooseFile: "选择文件", chooseFiles: "选择文件（可多选）", chooseFolder: "选择文件夹", noFolder: "页面需要整个文件夹，而 Ovis 无法提供文件夹。",
  fromDevice: "从此设备选择…", onPc: (pc) => `或输入 ${pc} 上文件的名称或路径`,
  uploading: "正在上传…", notUploaded: "未能上传。请重试。", tooLarge: (files) => `文件太大：${files}。单个文件最大 32 MB。`, onlySoMany: (n) => `一次最多可以给页面 ${n} 个文件。`,
  did: {
    saving: ({ name }) => `正在保存 ${name}…`, saved: ({ name, folder, pc }) => `${name} 已保存到 ${pc}${folder && ` 的 ${folder}`}`, unsaved: ({ name, pc }) => `无法将 ${name} 保存到 ${pc}`,
    large: ({ name, most }) => `${name} 超过 ${most / 2 ** 30} GB，未保存`, many: ({ most }) => `页面一次最多可以保存 ${most} 个文件。要继续保存，请在页面上再按一次`,
    windows: ({ most }) => `页面最多可以打开 ${most} 个窗口。要再打开，请先关闭一个`, anew: ({ pc }) => `${pc} 的 Ovis 浏览器已重新设置。之前登录过的网站，请再登录一次`,
    reopened: () => "Ovis 已重新启动，并重新打开了此页面。之前输入的内容已丢失",
    near: () => "已关闭一个窗口：在你自己的 Chrome 中不会打开 Ovis 页面", warned: ({ pc }) => `已关闭一个窗口：${pc} 上的 Chrome 对该网站发出警告。如确有需要，请直接在那个 Chrome 中打开`,
  },
  act: ({ kind, ends, why, name, chars, secret, box, down = 0, across = 0 }) => {
    const what = name ? `“${name}”` : "";
    const does = kind === "read" ? what ? `阅读${what}` : box ? "阅读这一部分" : "阅读页面" : kind === "screenshot" ? "查看整个页面" : kind === "type" ? secret ? "填写受保护的字段" : `${what && `在${what}中`}输入${chars ? ` ${chars} 个字符` : ""}`
      : kind === "hover" ? "悬停" : kind === "select" ? "选择选项"
      : kind === "press" ? name ? `按 ${name} 键` : "按键" : kind === "scroll" ? Math.abs(across) > Math.abs(down) ? "横向滚动" : down < 0 ? "向上滚动" : "向下滚动" : kind === "navigate" ? name ? `打开 ${name}` : "加载页面" : kind === "close-window" ? "关闭窗口" : kind === "answer-dialog" ? "回答页面的询问" : kind === "give-files" ? what ? `附加${what}` : "附加文件" : what ? `点按${what}` : "点按此处";
    return ends === "failed" ? `${does}：${why === "missing" ? "页面上没有" : why === "hidden" ? "未显示" : why === "covered" ? "被其他内容遮挡" : why === "unloaded" ? "未能加载" : why === "dialog" ? "页面先要求回答" : "未能成功"}` : ends === "stopped" ? `${does}：已停止` : does;
  },
  ovisBrowser: "Ovis 浏览器", whichBrowser: "用哪个浏览器打开", opensIn: "打开此页面的浏览器", awayNow: (pc) => `${pc} · 没有响应`, connectChrome: "连接我的浏览器…", chromeSettings: "我的浏览器的设置…",
  ownChrome: "我的 Chrome", inOwnChrome: (pc) => `这是你在 ${pc} 上自己的 Chrome，直接使用你已登录的状态`, chromeAway: (pc) => `${pc} 没有响应，可能正在睡眠。恢复后会继续。`,
  keyboard: "键盘",
  terminalClosed: "打开此页面的终端已关闭",
  ended: {
    there: (pc) => `${pc} 上的 Chrome 中，标签页被关闭或有人点了“取消”，所以这个页面已结束。那里留下的 Ovis 标签页可以关闭。`, closed: (pc) => `${pc} 上的 Chrome 已关闭，这个页面也随之关闭。`,
    away: (pc) => `${pc} 很久没有响应，所以不再等待这个页面。`,
    warned: (pc) => `${pc} 上的 Chrome 对此网站发出警告（例如证书有误），所以页面已关闭。如确有需要，请直接在那个 Chrome 中打开。`,
  },
  tabs: "打开的页面", newTab: "新标签页", openTab: "打开新标签页", closeTab: (name) => `关闭 ${name}`, agentHas: "Agent 正在使用", asksYou: "正在等待你", foldAway: "收起",
  noPage: "这里还没有打开页面", opensOn: (pc) => `在上方输入地址或搜索词，就会在 ${pc} 的浏览器中打开。`, showsToo: (agent) => `${agent} 打开的页面也会显示在这里。`,
  pageClosed: "此页面已关闭。", onlyWatches: "此设备只能查看，因此不显示页面。",
  keysGoThere: (key) => `页面。你的按键会发送到页面，按 ${key} 转到地址栏`,
  lost: "连接已断开。正在恢复…",
  notStarted: (name) => `无法在那台电脑上启动 ${name}。原因记录在那台电脑的 Ovis 日志中。`,
  failed: {
    browser: "无法在那台电脑上启动浏览器。请检查是否安装了 Chrome、Edge 或 Brave。", full: "那台电脑打开的页面已达上限。请先关闭一个。", address: "这不是网页地址。例如 example.com。",
    gone: "页面已关闭。", stuck: "页面没有响应，因此暂时不再向它发送内容。", file: "未能把该文件交给页面。请检查文件是否存在，以及 Ovis 是否可以打开它。", chrome: "你自己的 Chrome 暂时没有响应。原因可在 Ovis 的设置中查看。", near: "在你自己的 Chrome 中不会打开 Ovis 页面，因为 Agent 可能会在那里自己批准自己。", failed: "未能成功。请重试。",
  },
};
