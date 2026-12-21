/**
 * Chinese for the keys only the one-time move suggestion uses: components/MoveSuggestion.tsx.
 * Register and fixed terms follow ../i18n.zh.ts; a key another feature also uses goes there.
 */
export const MOVE_SUGGESTION_ZH: Record<string, string> = {
  "Use herdr-core for independent scrolling on each device. Review what would move from herdr.": "herdr-core 支持各设备独立滚动。查看可以从 herdr 迁移的内容。",
  "Review the move in Settings → Runtime.": "请在设置 → 运行时中查看迁移计划。",
  "Install and review": "安装并查看迁移计划",
  "Move…|move suggestion": "迁移…",
  "herdr-core is installed, but the move is not offered yet. Try it from Settings → Runtime.": "herdr-core 已安装，但暂时还不能迁移。请在设置 → 运行时中再试。",
  "Move to herdr-core?": "迁移到 herdr-core？",
  "Moves": "会迁移",
  "Workspaces, tabs and splits": "工作区、标签页和分屏",
  "Your terminals and agents, recreated on herdr-core": "终端和 Agent 会在 herdr-core 上重新创建",
  "Stays behind": "不会迁移",
  "Scrollback (earlier output)": "滚动记录（之前的终端输出）",
  "Programs running in a shell": "Shell 中运行的程序",
  "Agents at work or waiting for you, and running commands: the move waits for them.": "正在工作或等你回复的 Agent，以及正在运行的命令：迁移会等它们结束。",
  "Agents with input Ovis can't see is empty, or that Ovis can't close: clear or send the draft, or close the agent, and the move goes on.": "Ovis 无法确认输入框为空、或无法关闭的 Agent：清空或发送草稿，或关闭该 Agent，迁移就会继续。",
  "Settings → Runtime shows the wait.": "可在设置 → 运行时中查看等待状态。",
  "First installs herdr-core {version} into ~/.local/bin.": "先将 herdr-core {version} 安装到 ~/.local/bin。",
  "To go back, switch to herdr in Settings → Runtime. That changes which engine Ovis shows: it does not move terminals back or reopen the agents the move closed.": "要撤回，请在设置 → 运行时中切换到 herdr。这只会改变 Ovis 显示的引擎，不会把终端移回去，也不会重新打开迁移时关闭的 Agent。",
  "Move to herdr-core": "迁移到 herdr-core",

  "herdr on this PC has work open. Bring its workspaces, terminals and agents into the app?": "这台电脑的 herdr 里有打开的工作。要把它的工作区、终端和 Agent 导入应用吗？",
  "Bring in…|move suggestion": "导入…",
  "Bring herdr's work into the app?": "把 herdr 的工作导入应用？",
  "Agents at work and running commands in herdr: the import waits for them.": "herdr 中正在工作的 Agent 和正在运行的命令：导入会等它们结束。",
  "Close each agent in herdr yourself once it is done: the import then goes on and reopens its conversation in the app.": "Agent 完成后请在 herdr 中手动关闭，导入随后继续，并在应用中重新打开它的对话。",
  "herdr keeps running as it is: its shells stay open there, and nothing switches. Agents you close in herdr for the import stay closed there.": "herdr 保持原样运行：它的 Shell 仍然打开，也不会切换任何东西。为导入而在 herdr 中关闭的 Agent 在 herdr 中保持关闭。",
  "Bring it in": "导入",
};
