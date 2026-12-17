/**
 * Japanese for the keys only the notice of agents a restart stopped uses: components/StoppedSessionsNotice.tsx.
 * Register and fixed terms follow ../i18n.ja.ts; a key another feature also uses goes there.
 */
export const STOPPED_SESSIONS_JA: Record<string, string> = {
  "1 agent session was stopped by the restart.": "再起動でエージェントのセッションが 1 件止まりました。",
  "{count} agent sessions were stopped by the restart.": "再起動でエージェントのセッションが {count} 件止まりました。",
  "Restore all": "すべて復元",
  "Restoring…": "復元中…",
  "Choose…|stopped sessions": "選んで復元…",
  "Stopped agent sessions": "止まったエージェントのセッション",
  "{agent} in {folder}": "{folder} の {agent}",
  "Not restored: {count}. {reason}": "復元できなかったもの: {count} 件。{reason}",
  "Its start did not answer. Check the pane before trying again.": "起動の応答がありませんでした。もう一度試す前にペインを確認してください。",
  "last seen {time}": "最終確認 {time}",
  "Starts new": "新しく開始",
  "{agent} ran here until the restart ({time}). Restore starts it new.": "再起動まで、ここで {agent} が動いていました ({time})。復元すると新しく開始します。",
};
