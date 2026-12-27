import type { Words } from "./more-words.ts";

export const zh: Words = {
  selection: "所选文本", quote: "引用", quoteIt: "引用到消息中", tooLong: "太长，无法引用：请缩短消息或所选内容。", noQuote: "命令中不能加入引用。",
  comment: "评论", commentOn: "评论回复", addComment: "添加评论", cancel: "取消", save: "保存", notKept: "此浏览器无法保存评论。",
  commentsWait: (n) => `${n} 条评论待发送`, comments: (n) => `${n} 条评论`, commentsOnReply: (n) => `对回复的 ${n} 条评论`,
  side: "旁支问题", openSide: (question) => `打开旁支问题：${question}`, asking: "正在询问 Agent…", retold: "通过摘要提问", retoldWhy: "此 Agent 无法复制自己的对话，因此改为询问一个新对话，其中包含了此对话的结尾部分。",
  addToMessage: "添加到消息", fold: "折叠", close: "关闭", moreActs: "更多操作", followUp: "继续追问…", sendFollowUp: "发送追问", sideTooLong: "旁支对话太长，输入框放不下。",
  noSideFiles: "旁支问题不能附带文件。", noSide: "请在 /btw 后写下问题。", longSide: "旁支问题太长：最多 4,000 个字符。",
  asideFailed: { unsupported: "此 Agent 不支持旁支问题。", no_conversation: "还没有可询问的已保存对话。", conversation: "Agent 已转到其他对话。请用 /btw 重新提问。", unsure: "无法确定 Agent 现在处于哪个对话。请稍后重试。", busy: "同时提出的旁支问题太多。请稍后再试。", too_slow: "未能及时得到回答。", failed: "Agent 未能回答。", offline: "无法连接到此电脑。" },
  copyMarkdown: "复制为 Markdown", copyPlain: "复制为纯文本", plain: "纯文本", copyMessage: "复制消息", copyTable: "将表格复制为 Markdown", copyCsv: "将表格复制为 CSV", notCopied: "无法复制。请选中文本并手动复制。", yesterdayAt: (time) => `昨天 ${time}`,
  picture: "图片", pictureOf: (n, all) => all === 1 ? "图片" : `图片 ${n}/${all}`, diagram: "图表", enlarge: "放大图表", larger: "放大", smaller: "缩小", fit: "适应屏幕", unchanged: (names) => `此浏览器无法将 HEIC 转换为 JPEG，将原样发送：${names}。其中可能仍包含拍摄地点。`,
  pages: "Artifact", pagesOf: (n) => `${n} 个 Artifact`,
  plan: "计划", behind: "后台任务", planAndBehind: "计划和后台任务", doneOf: (done, all) => `已完成 ${done}/${all}`, run: (n) => `${n} 个后台任务`,
  noneRuns: "当前没有正在运行的任务", ended: (n) => `最近结束 ${n} 个`, states: { runs: "运行中", now: "进行中", open: "等待中", done: "完成", failed: "失败", cancelled: "已取消", lost: "已丢失", unknown: "状态未知" },
  goLater: "它们会随下一条消息发送，而不是这一条", goFirst: "它们会以引用形式放在下一条消息的开头", removeComments: "删除所有评论", removeComment: "删除评论",
  allSigns: (n) => `显示全部 ${n.toLocaleString()} 个字符`, stepIs: { done: "已完成：", now: "进行中：", open: "待办：", dropped: "已取消：" }, answer: "回答：",
  findInChat: "搜索对话", findPlaceholder: "搜索消息和回答…", findsWhat: "在你写的消息和回答中查找词语，包括更早的消息。", atLeast: (n) => `请至少输入 ${n} 个字符。`, searching: "正在搜索更早的消息…", you: "你", tryAgain: "重试",
  searchedAll: "已搜索整个对话。", newestFinds: (n) => `显示最新的 ${n} 条匹配。`, noFinds: "没有包含此内容的消息或回答。", searchFailed: "无法搜索对话。", conversationGone: "搜索期间对话已被替换。", noRecord: "此对话没有保存在 Ovis 能读取的位置，因此无法搜索。",
  olderFind: "上一个匹配", newerFind: "下一个匹配", allFinds: "所有匹配", loadsEarlier: "正在加载更早的消息…", notThere: "此消息已不在对话中。", earlierFailed: "无法加载更早的消息。",
  openedPage: "已打开网页", usesBrowser: "正在使用浏览器", showInOld: "在旧版 Ovis 中显示", copyPicture: "复制图片", pictureCopied: "图片已复制。", pictureNotCopied: "无法复制图片。", previousPicture: "上一张图片", nextPicture: "下一张图片", putAway: "关闭",
};
