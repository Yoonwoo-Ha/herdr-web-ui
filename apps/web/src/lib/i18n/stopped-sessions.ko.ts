/**
 * Korean for the keys only the notice of agents a restart stopped uses: components/StoppedSessionsNotice.tsx.
 * Register and fixed terms follow ../i18n.ko.ts; a key another feature also uses goes there.
 */
export const STOPPED_SESSIONS_KO: Record<string, string> = {
  "1 agent session was stopped by the restart.": "재시작으로 에이전트 세션 1개가 멈췄어요.",
  "{count} agent sessions were stopped by the restart.": "재시작으로 에이전트 세션 {count}개가 멈췄어요.",
  "Restore all": "모두 복원",
  "Restoring…": "복원하는 중…",
  "Choose…|stopped sessions": "골라서 복원…",
  "Stopped agent sessions": "멈춘 에이전트 세션",
  "{agent} in {folder}": "{folder}의 {agent}",
  "Not restored: {count}. {reason}": "복원하지 못함: {count}개. {reason}",
  "Its start did not answer. Check the pane before trying again.": "시작 응답이 오지 않았어요. 다시 하기 전에 패널을 확인하세요.",
  "last seen {time}": "마지막 확인 {time}",
  "Starts new": "새로 시작",
  "{agent} ran here until the restart ({time}). Restore starts it new.": "{agent}: 재시작 전까지 여기서 실행 중이었어요({time}). 복원하면 새로 시작해요.",
};
