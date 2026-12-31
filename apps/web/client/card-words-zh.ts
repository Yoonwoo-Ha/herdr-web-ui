import { OWN_CHROME } from "../../../packages/wire/v1-first.ts";
import type { Words } from "./card-words.ts";

export const zh: Words = {
  recommended: "推荐", planReady: "准备开始编码了吗？", mendPlan: "说明要修改的地方", grants: { once: "仅此一次", always: "持续允许", deny: "拒绝" }, orOwnWords: "或输入你自己的回答", inPlaceOf: (words) => `代替“${words}”`,
  wholeQuestion: "完整问题", answerInTerminal: "Ovis 无法读取这个问题。请在终端中回答。", unreadable: "Ovis 无法读取这个问题。", ownWords: "用自己的话回答", submit: "发送回答", skip: "跳过问题", sendsAll: "发送这些回答？", away: "问题在终端中不可见的位置。", bringBack: "显示问题", endsAt: (time) => `如果不回答，${time} 会自动拒绝。`, kept: "回答完最后一个问题后会一起提交。", notBack: "未能回到上一个问题。请查看终端。",
  waitsForConnection: "没有连接。15 分钟内恢复连接就会发送。", answerUnclear: "已输入，但无法确认是否被接受。请查看终端。",
  answerExpired: "15 分钟没有连接，此回答已丢弃。如果问题还在，请重新回答。", answerRefused: "未能回答。没有输入任何内容。",
  messageWaits: "没有连接。恢复连接后会立即发送。", messageWaitsBriefly: "没有连接。恢复连接后会立即发送。10 分钟后停止尝试。", messageKept: "已暂存。按“发送”后才会发送。", messageKeptBefore: "这是重启前暂存的消息。这里可能已是另一个终端。请编辑确认后再发送。", messageExpired: "10 分钟没有连接，此消息没有发送。", messageHeld: "上一条消息没有完成，此消息未发送。", messageExpiredUnsure: "10 分钟没有响应。消息可能已经送达。请查看终端。", messageUnsure: "电脑没有响应。消息可能已经送达。正在再次询问。", messageUnclear: "已输入，但无法确认是否被接受。请查看终端。", messageMissing: "未记录在对话中。如果 Agent 显示了错误，可以在终端里看到。",
  mayI: { Bash: "运行此命令？", Read: "读取此文件？", Edit: "更改此文件？", Write: "写入此文件？", NotebookEdit: "更改此笔记本？", WebFetch: "读取此网页？", WebSearch: "在网上搜索此内容？", mcp__ovis__hand_on: "把这项工作交给另一个 Agent？", [OWN_CHROME]: "在你自己的 Chrome 中打开此页面？" }, ownChrome: (pc, anew) => `直接使用你在 ${pc} 的 Chrome 中已登录的状态。${anew ? "Ovis 无法分辨这是哪个对话，所以 Agent 开始下一轮时会再问。" : "此对话不会再问，"}你可以随时在设置中收回。`, mayUse: (tool) => `使用 ${tool}？`, unheard: "还不能确定柯利是否收到。", unwritten: "未记录在对话中。柯利可能在那之前就结束了。",
  news: "其他窗格的动态", yes: "是", always: "是，始终允许", seesTabs: "查看你自己的 Chrome 中打开的标签页？", no: "否", view: "查看", others: (n) => `另外 ${n} 条`,
  ours: {
    text: { " for this session": "（仅限此会话）", Model: "模型", "Thinking level": "思考级别" }, about: { "Now: ": "当前：" },
    detail: { "It may read them for as long as it runs": "运行期间可以一直读取", "Shows first what that allows": "先显示会允许什么", " It may allow more than you see here. Answer it in the terminal.": " 可能还会允许这里没有显示的内容。请在终端中回答。" },
    label: { "Show all choices": "显示所有选项", "Allow once": "仅允许这一次", "Allow for this session": "在此会话中允许", "Allow for this project": "在此项目中允许", "Always allow": "始终允许" },
  },
};
