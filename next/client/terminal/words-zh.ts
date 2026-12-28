import type { Words } from "./words.ts";

export const zh: Words = {
  inputHeld: "输入已暂存", confirmInput: "正在等待电脑确认输入…", checkInput: "请检查终端",
  opensTerminal: "正在打开终端…", comesBack: "连接已断开。正在恢复…", heldTyped: "没有连接时输入的内容，还没有进入终端：",
  unsureTyped: "无法确认以下内容是否已输入。请查看终端：", typeNow: "立即输入", drop: "丢弃", notDrawn: "无法绘制此终端。", openAgain: "重新打开",
  asksSecret: "未输入：终端正在询问密码", notPut: "未填入：期间已切换到其他输入框", lineGone: "未填入：期间这里已换成另一行", lookFirst: "共有多行：请检查后再发送", insertLine: "填入但不按 Enter", oneLine: "未填入：多行内容会逐行执行", ended: "此终端已关闭。", exited: "此终端中的程序已结束。",
  taken: "另一个应用已打开此终端。", openHere: "在此打开", wantsCopy: "程序想要复制内容到此设备。", notCopied: "未复制：浏览器不允许", partCopied: "只复制了显示的部分",
  cannotPaste: "未粘贴：浏览器不允许", clipboardShut: "未粘贴：浏览器已阻止此网站访问剪贴板，请在网站设置中允许", nothingCopied: "没有可粘贴的内容：剪贴板为空", noKey: "Ctrl、Alt 组合键请切换到英文键盘，或使用按键栏的 ^C。", uploading: "正在上传…", unread: (files) => `无法读取，已略去：${files}`, tooLarge: (files) => `文件太大，无法附加：${files}。单个文件最大 32 MB。`, unchanged: (names) => `此浏览器无法将 HEIC 转换为 JPEG，将原样发送：${names}。其中可能仍包含拍摄地点。`, notUploaded: "未能上传文件",
  viewOf: (command) => `为 ${command} 打开`, backToChat: "返回聊天",
  fitHere: "使终端适应此窗口大小", ownSize: "恢复终端自己的大小", forAll: "电脑上也会改变", wraps: "按屏幕宽度换行", ownWidth: "按原始宽度显示", markStart: "选择起点",
  markEnd: "选择终点", selectText: "选择文本", quote: "引用到消息", isQuoted: "已添加到消息草稿", noQuote: "未引用：草稿是一条命令", tooLong: "太长，无法引用：请缩短消息或所选内容", selectHere: "像浏览器一样长按选择文本", findInTerminal: "在终端中查找", emptySearch: "清除搜索", previousPlace: "上一个匹配", nextPlace: "下一个匹配", notFoundNow: "暂时无法查找",
  inputLine: "输入框", typeLine: "输入一行…", password: "密码或 PIN", neverKept: "不会保存", terminalKeys: "终端按键", showKeyboard: "显示键盘", hideKeyboard: "隐藏键盘",
  arrowPad: "方向键盘", replies: "快捷回复", noReplies: "还没有快捷回复。", sentBefore: "发送过的内容", nothingSent: "还没有从这里向此电脑的终端发送过内容。", clearSent: "清除", paste: "粘贴",
  enterKey: "Enter", clearLine: "清除此行", pressKey: (key) => `按下 ${key}`, keyLocked: (key) => `${key}，已锁定`, sendText: (text) => `发送 ${text}`,
  typeText: (text) => `输入 ${text}`,
  startedWith: (words) => `Agent 已结束。启动时的消息：${words}`, copyWords: "复制消息",
  keys: { ArrowUp: "上", ArrowDown: "下", ArrowLeft: "左", ArrowRight: "右", Backspace: "退格键", BackTab: "Shift+Tab", "ctrl-c": "Ctrl+C", "ctrl-d": "Ctrl+D", "ctrl-z": "Ctrl+Z" },
};
