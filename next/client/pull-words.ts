import { language } from "./words.ts";

/** Of the review threads of a pull request, what of it goes to an agent, and its merge. */
const en = {
  threads: "Open review threads", noThreads: "No open review threads.", unread: "Not all review threads could be read; some may be open.", outdated: "Outdated", more: (n: number) => `${n} more on GitHub`, first: (n: number) => `Only the first ${n} threads are listed.`, thread: "Open this thread on GitHub",
  send: "Send to agent", sendTo: (agent: string, what: string) => `Put it into the message box of ${agent}: ${what}`, reading: "Reading its log…", added: (agent: string) => `In the message box of ${agent}. Look at it there, then press Send.`, noLog: (agent: string) => `In the message box of ${agent}, without its log, which could not be read.`,
  gone: (agent: string) => `${agent} is not there any more, so it went nowhere.`, tooLong: "Too long for the message box; shorten the draft first.", command: "A command stands in the message box; send or remove it first.", shows: "Show it",
  merge: { merge: "Merge pull request", squash: "Squash and merge", rebase: "Rebase and merge" }, looks: "Looking at it anew…", sure: (n: number) => `Merge pull request #${n}?`,
  asks: (title: string, head: string, base: string) => `“${title}”: GitHub merges ${head} into ${base} as it stands now. To take it back on GitHub takes a new pull request.`, failing: (n: number) => n === 1 ? "1 check has failed." : `${n} checks have failed.`, running: (n: number) => n === 1 ? "1 check still runs." : `${n} checks still run.`, open: (n: string) => n === "1" ? "1 review thread is open." : `${n} review threads are open.`, merging: "Merging…", merged: "Merged.", queued: "Queued for merge.", changed: "It has changed since it was shown. Look at it again before you merge.", refused: "GitHub did not merge it.",
  waiting: "Waiting for checks or GitHub.", submitting: "Submitting the request…", verifying: "Confirming the result with GitHub…", verify: "Check the result on GitHub before retrying.", blocked: "Merge blocked.", removed: "Removed from the merge queue.", retry: "Retry merge",
  not: { merged: "Already merged.", closed: "This pull request is closed.", draft: "A draft cannot be merged; mark it ready on GitHub first.", queue: "This base branch merges through a merge queue; merge it on GitHub.", blocked: "Required checks or reviews have not passed yet.", behind: "The branch is behind its base; update it first.", dirty: "The branch has conflicts with its base.", unknown: "GitHub is still working out whether it can merge; read it again in a moment.", other: "GitHub would not merge this pull request now." },
};
const ko: typeof en = {
  threads: "열린 리뷰 스레드", noThreads: "열린 리뷰 스레드가 없어요.", unread: "리뷰 스레드를 다 읽지 못했어요. 열린 것이 있을 수 있어요.", outdated: "지난 코드", more: (n) => `GitHub에 ${n}개 더`, first: (n) => `처음 ${n}개 스레드만 보여요.`, thread: "GitHub에서 이 스레드 열기",
  send: "에이전트에게 보내기", sendTo: (agent, what) => `${agent}의 메시지 칸에 넣기: ${what}`, reading: "로그를 읽는 중…", added: (agent) => `${agent}의 메시지 칸에 넣었어요. 거기서 확인한 뒤 보내기를 누르세요.`, noLog: (agent) => `로그를 읽지 못해 로그 없이 ${agent}의 메시지 칸에 넣었어요.`,
  gone: (agent) => `${agent}이(가) 이제 없어서 아무 데도 넣지 않았어요.`, tooLong: "메시지 칸에 넣기에는 너무 길어요. 먼저 쓰던 글을 줄이세요.", command: "메시지 칸에 명령이 있어요. 먼저 보내거나 지우세요.", shows: "보기",
  merge: { merge: "풀 리퀘스트 머지", squash: "스쿼시 후 머지", rebase: "리베이스 후 머지" }, looks: "상태를 다시 확인하는 중…", sure: (n) => `풀 리퀘스트 #${n}를 머지할까요?`,
  asks: (title, head, base) => `“${title}”: GitHub가 지금 상태 그대로 ${head}를 ${base}에 머지해요. GitHub에서 되돌리려면 새 PR이 필요해요.`, failing: (n) => `검사 ${n}개가 실패했어요.`, running: (n) => `검사 ${n}개가 아직 돌고 있어요.`, open: (n) => `리뷰 스레드 ${n}개가 열려 있어요.`, merging: "머지하는 중…", merged: "머지했어요.", queued: "머지 큐에 들어갔어요.", changed: "보여 드린 뒤에 바뀌었어요. 다시 확인한 다음 머지하세요.", refused: "GitHub가 머지하지 않았어요.",
  waiting: "검사나 GitHub 응답을 기다리고 있어요.", submitting: "머지 요청을 보내고 있어요.", verifying: "GitHub에서 결과를 확인하고 있어요.", verify: "다시 요청하기 전에 GitHub에서 결과를 확인하세요.", blocked: "머지가 보류됐어요.", removed: "머지 큐에서 빠졌어요.", retry: "머지 다시 요청",
  not: { merged: "이미 머지됐어요.", closed: "이 풀 리퀘스트는 닫혔어요.", draft: "초안은 머지할 수 없어요. 먼저 GitHub에서 준비 완료로 바꾸세요.", queue: "이 기준 브랜치는 머지 큐로 머지돼요. GitHub에서 머지하세요.", blocked: "필수 검사나 리뷰가 아직 통과하지 않았어요.", behind: "브랜치가 기준 브랜치보다 뒤처져 있어요. 먼저 업데이트하세요.", dirty: "브랜치가 기준 브랜치와 충돌해요.", unknown: "GitHub가 머지할 수 있는지 아직 확인하고 있어요. 잠시 뒤에 새로고침하세요.", other: "지금은 GitHub가 이 풀 리퀘스트를 머지하지 않아요." },
};
const ja: typeof en = {
  threads: "未解決のレビュースレッド", noThreads: "未解決のレビュースレッドはありません。", unread: "レビュースレッドをすべては読み込めませんでした。未解決のものがあるかもしれません。", outdated: "古いコード", more: (n) => `GitHub にさらに ${n} 件`, first: (n) => `最初の ${n} 件のスレッドのみ表示しています。`, thread: "GitHub でこのスレッドを開く",
  send: "エージェントに送る", sendTo: (agent, what) => `${agent} のメッセージ欄に入れる: ${what}`, reading: "ログを読み込んでいます…", added: (agent) => `${agent} のメッセージ欄に入れました。確認してから送信を押してください。`, noLog: (agent) => `ログを読めなかったため、ログなしで ${agent} のメッセージ欄に入れました。`,
  gone: (agent) => `${agent} はもうないため、どこにも入れていません。`, tooLong: "メッセージ欄には長すぎます。先に下書きを短くしてください。", command: "メッセージ欄にコマンドがあります。先に送信するか削除してください。", shows: "表示",
  merge: { merge: "プルリクエストをマージ", squash: "スカッシュしてマージ", rebase: "リベースしてマージ" }, looks: "状態を確認し直しています…", sure: (n) => `プルリクエスト #${n} をマージしますか?`,
  asks: (title, head, base) => `「${title}」: GitHub が現在の状態の ${head} を ${base} にマージします。GitHub で元に戻すには新しい PR が必要です。`, failing: (n) => `チェック ${n} 件が失敗しています。`, running: (n) => `チェック ${n} 件がまだ実行中です。`, open: (n) => `レビュースレッド ${n} 件が未解決です。`, merging: "マージしています…", merged: "マージしました。", queued: "マージキューに入りました。", changed: "表示した後に変わりました。確認し直してからマージしてください。", refused: "GitHub はマージしませんでした。",
  waiting: "チェックまたは GitHub の応答を待っています。", submitting: "マージを申請中です。", verifying: "GitHub で結果を確認中です。", verify: "再試行の前に GitHub で結果を確認してください。", blocked: "マージは保留中です。", removed: "マージキューから外れました。", retry: "マージを再試行",
  not: { merged: "マージ済みです。", closed: "このプルリクエストはクローズされています。", draft: "ドラフトはマージできません。先に GitHub でレビュー準備完了にしてください。", queue: "このベースブランチはマージキューでマージされます。GitHub でマージしてください。", blocked: "必須のチェックまたはレビューがまだ通っていません。", behind: "ブランチがベースより遅れています。先に更新してください。", dirty: "ブランチがベースと競合しています。", unknown: "GitHub がまだマージできるか確認しています。少ししてから読み込み直してください。", other: "現在 GitHub はこのプルリクエストをマージしません。" },
};
const zh: typeof en = {
  threads: "未解决的审查讨论", noThreads: "没有未解决的审查讨论。", unread: "未能读取所有审查讨论，可能还有未解决的。", outdated: "已过时", more: (n) => `GitHub 上还有 ${n} 条`, first: (n) => `仅列出前 ${n} 个讨论。`, thread: "在 GitHub 上打开此讨论",
  send: "发送给 Agent", sendTo: (agent, what) => `放入 ${agent} 的消息框：${what}`, reading: "正在读取日志…", added: (agent) => `已放入 ${agent} 的消息框。请在那里确认后按发送。`, noLog: (agent) => `无法读取日志，已在不含日志的情况下放入 ${agent} 的消息框。`,
  gone: (agent) => `${agent} 已不存在，因此未放入任何位置。`, tooLong: "对消息框来说太长，请先缩短草稿。", command: "消息框中有命令，请先发送或删除它。", shows: "查看",
  merge: { merge: "合并拉取请求", squash: "压缩并合并", rebase: "变基并合并" }, looks: "正在重新确认状态…", sure: (n) => `合并拉取请求 #${n}？`,
  asks: (title, head, base) => `“${title}”：GitHub 将按当前状态把 ${head} 合并到 ${base}。要在 GitHub 上还原，需要新的 PR。`, failing: (n) => `${n} 项检查失败。`, running: (n) => `${n} 项检查仍在运行。`, open: (n) => `${n} 个审查讨论未解决。`, merging: "正在合并…", merged: "已合并。", queued: "已进入合并队列。", changed: "显示之后它已更改。请重新确认后再合并。", refused: "GitHub 未合并它。",
  waiting: "正在等待检查或 GitHub 响应。", submitting: "正在提交合并请求。", verifying: "正在向 GitHub 确认结果。", verify: "重试前请在 GitHub 上确认结果。", blocked: "合并受阻。", removed: "已移出合并队列。", retry: "重新请求合并",
  not: { merged: "已合并。", closed: "此拉取请求已关闭。", draft: "草稿无法合并，请先在 GitHub 上将其标记为可审查。", queue: "此基础分支通过合并队列合并，请在 GitHub 上合并。", blocked: "必需的检查或审查尚未通过。", behind: "该分支落后于基础分支，请先更新。", dirty: "该分支与基础分支有冲突。", unknown: "GitHub 仍在判断能否合并，请稍后重新读取。", other: "GitHub 目前不会合并此拉取请求。" },
};
export const pw = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;
