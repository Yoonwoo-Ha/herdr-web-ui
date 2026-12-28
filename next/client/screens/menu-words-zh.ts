import type { Words } from "./menu-words.ts";

export const zh: Words = {
  pinWorkspace: "固定工作区", unpinWorkspace: "取消固定工作区", pinAgent: "固定 Agent", unpinAgent: "取消固定 Agent", moveToGroup: (group) => `移到 ${group}`, leaveGroup: (group) => `从 ${group} 移出`, mute: "静音提醒", unmute: "取消静音提醒", newWorkspace: "新建工作区", sortWorkspaces: "按名称排序工作区", rename: "重命名…", renamePc: "重命名电脑", pcName: "电脑名称", connect: "连接", disconnect: "断开连接", moveUp: "上移", moveDown: "下移", hidePc: "在此设备上隐藏",
  on: "已开启", cut: "已断开", byAddress: "通过地址", byRelay: "通过中继", direct: "直接连接", runtime: (name) => `运行时：${name}`,
  removePc: "移除电脑", removeWhat: (pc) => `移除电脑 ${pc}？`, removes: "仅从此电脑移除。要同时取消它的访问权限，请在那台电脑的“设置”→“电脑和设备”中撤销。", renameWorkspace: "重命名工作区", workspaceName: "工作区名称", fold: "折叠", unfold: "展开",
  closeGroup: "关闭分组", withoutWorktrees: (n) => `${n} 个工作树的工作区会保持打开。`, withWorktrees: (n) => `${n} 个工作树的工作区会一起关闭，检出的文件夹会保留。`,
  closePanes: (n) => `关闭标签页（${n} 个窗格）`, moveLeft: "向左移动标签页", moveRight: "向右移动标签页", moveOut: "移动到工作区…", moveTo: (tab) => `将 ${tab} 移动到`, swap: "与当前窗格交换位置", bring: "将窗格移到此处…", bringTo: (pane) => `移到 ${pane} 右侧的窗格`, pinTab: "固定标签页", unpinTab: "取消固定标签页", closeOthers: "关闭其他标签页", closeRight: "关闭右侧标签页",
  olderOvis: "请先更新那台电脑上的 Ovis", lockAgent: "锁定 Agent", unlockAgent: "解锁 Agent", openBeside: "在旁边打开", besideFull: "窗格旁已固定三个 Agent。请先取消固定或关闭一个。", theNames: (names, more) => `${names.join("、")}${more > 0 ? `，另有 ${more} 个` : ""}。`, endsAgents: (n) => `其中的 ${n} 个 Agent 会结束。`, closeAgents: (n) => `关闭 ${n} 个 Agent`, closeAgentsNow: (n) => `关闭 ${n} 个 Agent？`, closesAgents: "它们的窗格会关闭，其中运行的一切都会结束。", workNow: (n) => `其中 ${n} 个正在工作或等待你的回答。`, closesSpaces: (n) => `${n} 个工作区也会随之关闭。`, notAllClosed: "有些没有关闭。", pickedNow: (n) => `已选中 ${n} 个`,
  closeTabs: (n) => `关闭 ${n} 个标签页？`, closesTabs: (agents) => agents > 0 ? `其中 ${agents} 个有 Agent。里面仍在运行的所有 Agent 和命令都会结束。` : "里面仍在运行的所有命令都会结束。", closeThem: (n) => n === 1 ? "关闭标签页" : `关闭 ${n} 个标签页`,
  tabName: "标签页名称", paneName: "窗格名称", clearName: "清除窗格名称", save: "保存", openLink: "打开链接", copyLink: "复制链接", shareLink: "分享链接",
  newWorktree: "新建工作树", openWorktree: "打开工作树…", deleteWorktree: "删除工作树检出…", deleteWhat: (name) => `删除 ${name} 的检出？`,
  deletes: (folder) => `${folder} 文件夹将被删除，工作区随之关闭。分支保留。`, delete: "删除", deleting: "正在删除…", deleteAnyway: "仍然删除",
  hasChanges: "其中有未提交的更改或新文件。如果仍然删除，它们将丢失。", maybeDeleted: "电脑没有响应。它可能已被删除，请先查看列表。",
  closesAll: (n) => `其中的 ${n} 个终端，以及在里面运行的 Agent 和程序都会结束。文件和对话会保留。`, closing: "正在关闭…", maybeClosed: "电脑没有响应。它可能已经关闭。",
};
