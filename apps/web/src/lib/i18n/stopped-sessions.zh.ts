/**
 * Chinese for the keys only the notice of agents a restart stopped uses: components/StoppedSessionsNotice.tsx.
 * Register and fixed terms follow ../i18n.zh.ts; a key another feature also uses goes there.
 */
export const STOPPED_SESSIONS_ZH: Record<string, string> = {
  "1 agent session was stopped by the restart.": "重启停止了 1 个智能体会话。",
  "{count} agent sessions were stopped by the restart.": "重启停止了 {count} 个智能体会话。",
  "Restore all": "全部恢复",
  "Restoring…": "正在恢复…",
  "Choose…|stopped sessions": "选择恢复…",
  "Stopped agent sessions": "已停止的智能体会话",
  "{agent} in {folder}": "{folder} 中的 {agent}",
  "Not restored: {count}. {reason}": "未恢复：{count} 个。{reason}",
  "Its start did not answer. Check the pane before trying again.": "启动没有回应。再试之前请先查看窗格。",
  "last seen {time}": "最后看到 {time}",
  "Starts new": "重新开始",
  "{agent} ran here until the restart ({time}). Restore starts it new.": "重启前 {agent} 一直在这里运行（{time}）。恢复会重新启动它。",
};
