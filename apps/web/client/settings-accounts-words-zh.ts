import type { Words } from "./settings-accounts-words.ts";

export const zh: Words = {
  which: "显示的 Agent", accounts: "账号", signedIn: "已登录", expired: "已过期", failed: "失败", ofHub: "中心", loading: "正在加载…", unlisted: "无法读取此电脑的账号。", tryAgain: "重试", changed: "期间内容已被更改，因此没有移除任何账号。这是现在的状态。", limitsOff: "显示套餐用量时，账号会列在这里。",
  hidden: "未在用量中显示", showOf: (name) => `在用量中显示 ${name}`, upOf: (name) => `上移 ${name}`, downOf: (name) => `下移 ${name}`,
  removeOf: (name) => `移除 ${name}`, removeTitle: (name) => `移除 ${name}？`, remove: "移除",
  removeBody: "要从 Ovis 移除此账号吗？CLI 登录状态和凭据会保留在此电脑上，可在“已从 Ovis 移除”中点击“恢复”找回。",
  removed: "已从 Ovis 移除", restore: "恢复", restoreOf: (name) => `恢复 ${name}`,
  others: "其他账号", add: "添加账号", addHelp: "在此电脑上再添加一个 Claude 或 Codex 账号。其他程序在终端中用各自的命令登录后，也会列在这里。",
  provider: "提供商", name: "账号名称", nameRule: "小写字母、数字和连字符", showsHere: "登录页面及其要求的代码会显示在这个浏览器中。", start: "开始登录",
  hub: "中心", hubHelp: "从 CLIProxyAPI 导入账号", connected: "已连接", check: "请检查中心连接", hubUnread: "无法读取此电脑的中心设置。", keyUnsure: "电脑没有响应，不确定新密钥是否已保存。请输入密钥并重新连接。", edit: "编辑", connect: "连接", connecting: "正在连接…",
  hubSign: { method: "选择登录方式", onPc: "本机", through: "通过中心", hubFirst: "请先连接中心", waits: "等待登录…", again: "重新打开登录页面", elsewhere: "使用其他设备？请粘贴跳转后的地址。", submit: "提交", slow: "登录超时，请重试。" },
  hubTitle: "连接中心", keyStays: "密钥仅保存在此电脑上。", url: "中心 URL", key: "管理密钥", keepsKey: "留空保留原密钥",
  hubRemove: "移除中心", hubRemoveTitle: "移除中心？", hubRemoveBody: (url) => `${url} 的账号会从此列表中消失。中心本身不会改变。`,
};
