import { Drawer } from "@base-ui/react/drawer";
import { ArrowLeft, ChevronDown, ChevronRight, CircleCheck, CircleDot, CircleMinus, CircleX, ExternalLink, GitBranch, type LucideIcon, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { handy, useBack } from "./back.ts";
import { BTN, BTN_PRIMARY } from "./buttons.ts";
import { go } from "./go.ts";
import { within } from "./outbox.ts";
import { TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { canBegin, linkTo, paneOf, panesOf, todays, toldBy, workspacesOf } from "./pcs.ts";
import { type Asked, ICONS, type Pulls, reposOf, TINTS } from "./pull.tsx";
import { pcApi, readError } from "./settings-parts.tsx";
import { fetch, HOME, SERVED } from "./way.ts";
import { Window } from "./window.tsx";
import { language, t } from "./words.ts";

const en = {
  one: (n: number) => `Pull request #${n}`, back: "Back to the list", again: "Read again", reading: "Reading it with this PC's gh…", readingAll: "Reading the open pull requests with this PC's gh…", by: (who: string) => `by ${who}`,
  checks: "Checks", noChecks: "No checks have run on this pull request.", counts: (failed: number, pending: number, passed: number) => `${failed} failing, ${pending} pending, ${passed} passed`,
  check: { fail: "Failed", pending: "Pending", pass: "Passed", skipped: "Skipped", neutral: "Neutral" }, logEnd: (name: string) => `End of the log of ${name}`, readingLog: "Reading the end of its log…", noLog: "The log could not be read.", emptyLog: "The log is empty.",
  onGitHub: "Open on GitHub", worktree: "Open worktree", starts: "Start in worktree", failing: (n: number) => `${n} failing`, running: (n: number) => `${n} running`,
  groups: { attention: "Needs attention", ready: "Ready", pending: "Checks running", draft: "Draft" }, none: "No open pull requests in your open repositories.", noRepos: "No open GitHub repositories on this PC yet.",
  why: { gh_missing: "GitHub CLI (gh) is not installed on this PC.", gh_signed_out: "gh on this PC is not signed in to GitHub.", gh_timeout: "gh took too long to answer.", no_github_remote: "No remote of this repository is on a GitHub host gh knows.", repository_not_trusted: "Git on this PC does not trust this folder: it belongs to another user.", unsupported: "The pull requests of a PC that is reached through herdr-core cannot be read yet.", git_unavailable: "git is not installed on this PC.", invalid_cwd: "The folder of this pull request cannot be read." } as Readonly<Record<string, string>>,
  failed: "The pull requests could not be read.", settings: "GitHub in the settings",
};
const ko: typeof en = {
  one: (n) => `풀 리퀘스트 #${n}`, back: "목록으로 돌아가기", again: "새로고침", reading: "이 PC의 gh로 불러오는 중…", readingAll: "이 PC의 gh로 열린 풀 리퀘스트를 불러오는 중…", by: (who) => `작성자 ${who}`,
  checks: "검사", noChecks: "이 풀 리퀘스트에서 실행된 검사가 없어요.", counts: (failed, pending, passed) => `실패 ${failed}, 대기 ${pending}, 통과 ${passed}`,
  check: { fail: "실패", pending: "대기 중", pass: "통과", skipped: "건너뜀", neutral: "중립" }, logEnd: (name) => `${name} 로그의 끝`, readingLog: "로그의 끝을 불러오는 중…", noLog: "로그를 읽지 못했어요.", emptyLog: "로그가 비어 있어요.",
  onGitHub: "GitHub에서 열기", worktree: "워크트리 열기", starts: "워크트리에서 시작", failing: (n) => `${n}개 실패`, running: (n) => `${n}개 실행 중`,
  groups: { attention: "확인 필요", ready: "준비됨", pending: "검사 실행 중", draft: "초안" }, none: "열려 있는 저장소에 진행 중인 풀 리퀘스트가 없어요.", noRepos: "이 PC에 아직 열려 있는 GitHub 저장소가 없어요.",
  why: { gh_missing: "이 PC에 GitHub CLI(gh)가 설치되어 있지 않아요.", gh_signed_out: "이 PC의 gh가 GitHub에 로그인되어 있지 않아요.", gh_timeout: "gh 응답이 너무 오래 걸렸어요.", no_github_remote: "이 저장소의 원격 중 gh가 아는 GitHub 주소가 없어요.", repository_not_trusted: "다른 사용자의 폴더라서 이 PC의 Git이 신뢰하지 않아요.", unsupported: "herdr-core로 연결한 PC의 풀 리퀘스트는 아직 불러올 수 없어요.", git_unavailable: "이 PC에 git이 설치되어 있지 않아요.", invalid_cwd: "이 풀 리퀘스트의 폴더를 읽을 수 없어요." },
  failed: "풀 리퀘스트를 불러오지 못했어요.", settings: "설정의 GitHub",
};
const ja: typeof en = {
  one: (n) => `プルリクエスト #${n}`, back: "一覧に戻る", again: "もう一度読み込む", reading: "この PC の gh で読み込んでいます…", readingAll: "この PC の gh でオープン中のプルリクエストを読み込んでいます…", by: (who) => `作成者 ${who}`,
  checks: "チェック", noChecks: "このプルリクエストで実行されたチェックはありません。", counts: (failed, pending, passed) => `失敗 ${failed}、待機中 ${pending}、成功 ${passed}`,
  check: { fail: "失敗", pending: "待機中", pass: "成功", skipped: "スキップ", neutral: "中立" }, logEnd: (name) => `${name} のログの末尾`, readingLog: "ログの末尾を読み込んでいます…", noLog: "ログを読み取れませんでした。", emptyLog: "ログは空です。",
  onGitHub: "GitHub で開く", worktree: "ワークツリーを開く", starts: "ワークツリーで開始", failing: (n) => `${n} 件失敗`, running: (n) => `${n} 件実行中`,
  groups: { attention: "要確認", ready: "準備完了", pending: "チェック実行中", draft: "ドラフト" }, none: "開いているリポジトリにオープン中のプルリクエストはありません。", noRepos: "この PC で開いている GitHub リポジトリはまだありません。",
  why: { gh_missing: "この PC に GitHub CLI（gh）がインストールされていません。", gh_signed_out: "この PC の gh は GitHub にサインインしていません。", gh_timeout: "gh の応答に時間がかかりすぎました。", no_github_remote: "このリポジトリのリモートに、gh が対応する GitHub のアドレスがありません。", repository_not_trusted: "別のユーザーのフォルダーのため、この PC の Git が信頼していません。", unsupported: "herdr-core 経由の PC のプルリクエストは、まだ読み込めません。", git_unavailable: "この PC に git がインストールされていません。", invalid_cwd: "このプルリクエストのフォルダーを読み取れません。" },
  failed: "プルリクエストを読み込めませんでした。", settings: "設定の GitHub",
};
const zh: typeof en = {
  one: (n) => `拉取请求 #${n}`, back: "返回列表", again: "重新读取", reading: "正在用此电脑的 gh 读取…", readingAll: "正在用此电脑的 gh 读取进行中的拉取请求…", by: (who) => `作者 ${who}`,
  checks: "检查", noChecks: "此拉取请求尚未运行任何检查。", counts: (failed, pending, passed) => `失败 ${failed}，等待中 ${pending}，通过 ${passed}`,
  check: { fail: "失败", pending: "等待中", pass: "通过", skipped: "已跳过", neutral: "中立" }, logEnd: (name) => `${name} 的日志末尾`, readingLog: "正在读取日志末尾…", noLog: "无法读取日志。", emptyLog: "日志为空。",
  onGitHub: "在 GitHub 上打开", worktree: "打开工作树", starts: "在工作树中开始", failing: (n) => `${n} 项失败`, running: (n) => `${n} 项运行中`,
  groups: { attention: "需要处理", ready: "就绪", pending: "检查运行中", draft: "草稿" }, none: "已打开的仓库中没有进行中的拉取请求。", noRepos: "此电脑上尚未打开任何 GitHub 仓库。",
  why: { gh_missing: "此电脑未安装 GitHub CLI（gh）。", gh_signed_out: "此电脑上的 gh 未登录 GitHub。", gh_timeout: "gh 响应时间过长。", no_github_remote: "此仓库的远程地址中没有 gh 支持的 GitHub 地址。", repository_not_trusted: "此文件夹属于其他用户，此电脑的 Git 不信任它。", unsupported: "暂时无法读取通过 herdr-core 连接的电脑上的拉取请求。", git_unavailable: "此电脑未安装 git。", invalid_cwd: "无法读取此拉取请求的文件夹。" },
  failed: "无法读取拉取请求。", settings: "设置中的 GitHub",
};
const w = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;

type State = Pulls[number]["state"];
/** What the host of today's screens answers (packages/protocol/pull-request.ts), as much of it as is shown. */
interface Check { name: string; workflow: string | null; state: "pass" | "fail" | "pending" | "skipped" | "neutral"; url: string | null; job_id: string | null }
interface View { title: string; author?: string | null; state: "open" | "closed" | "merged"; draft: boolean; head_ref: string; base_ref: string; checks: Check[] }
interface Item { repo_name: string; number: number; title: string; url: string; state?: View["state"]; draft: boolean; author: string | null; checks_state: "pass" | "fail" | "pending" | "none"; checks_label: string; review_decision: string | null; pane_id: string | null; workspace_id: string | null }
interface Overview { items: Item[]; repos_checked: number; cli_warning: { code: string; message: string } | null }
interface Why { code: string | null; message: string }
/** One to be shown, with what is known of it before it is read. `pane`: that of its worktree. */
interface One { number: number; url: string; title: string; state: State; author?: string | null; pane?: string | undefined; /** It has no worktree here, and somebody can begin in one. */ starts?: boolean; more?: string | undefined }

/** gh is given 20 seconds for each thing it is asked. */
const PATIENCE_MS = 60_000;
/** Reads one of the routes of today's screens, anew with each of `times`. What was read stays while it is read again. */
function useRead<T>(pc: PcView, sub: string | null, times = 0): { read: T | null; why: Why | null; busy: boolean } {
  const [now, setNow] = useState<{ read: T | null; why: Why | null; busy: boolean }>({ read: null, why: null, busy: true });
  useEffect(() => {
    if (sub === null) return;
    const over = new AbortController(), tell = (next: Partial<typeof now>): void => { if (!over.signal.aborted) setNow((before) => ({ ...before, why: null, busy: false, ...next })); };
    tell({ busy: true });
    fetch(pcApi(pc, sub), { cache: "no-store", signal: within(PATIENCE_MS, over.signal) }).then(async (answer) => tell(answer.ok ? { read: await answer.json() as T } : { why: await readError(answer, "") }))
      .catch(() => tell({ why: { code: null, message: "" } }));
    return () => over.abort();
  }, [pc.id, pc.address, sub, times]);
  return now;
}

const stateOf = ({ state, draft }: Pick<View, "state" | "draft">, checks: "fail" | "pending" | "other", review?: string | null): State =>
  state !== "open" ? state : checks === "fail" ? "failing" : review === "CHANGES_REQUESTED" ? "changes" : draft ? "draft" : checks === "pending" ? "pending" : "open";
const Line = ({ children, alert = false }: { children: ReactNode; alert?: boolean }) => <p role={alert ? "alert" : "status"} className="py-6 text-center text-sm text-dim wrap-anywhere">{children}</p>;
/** A link to another screen, which closes the window. */
const Leads = ({ to, className, children }: { to: string; className: string; children: ReactNode }) => <Drawer.Close nativeButton={false} render={<a href={to} role="link" />} className={className}>{children}</Drawer.Close>;
/** Leads to new work with its address filled in. The form of that is not here yet; where it cannot come, its screen says so. Whoever goes elsewhere meanwhile stays there. */
function Starts({ pc, url, className }: { pc: PcView; url: string; className: string }) {
  const start = (): void => {
    const here = location.href, then = (fill?: () => void): void => { if (location.href === here) { fill?.(); go(`${HOME}${pc.address}/new`); } };
    import("./new.tsx").then(({ beginNextAt }) => then(() => beginNextAt(pc, url)), () => then());
  };
  return <Drawer.Close className={className} onClick={start}>{w.starts}</Drawer.Close>;
}
/** Why there is nothing to be seen, and where somebody can change that. */
const Trouble = ({ why: { code, message } }: { why: Why }) => <Line alert>{w.why[code ?? ""] ?? (message ? `${w.failed} (${message})` : w.failed)}
  {SERVED && code !== null && /^gh_(?:missing|signed_out)$/.test(code) && <Leads to={`${HOME}/settings/github`} className="mt-2 grid min-h-11 place-items-center font-medium text-accent">{w.settings}</Leads>}</Line>;
const Badge = ({ state }: { state: State }) => <span className={`flex-none rounded-sm bg-(--soft) px-1.5 py-0.5 text-xs font-medium ${TINTS[state]}`}>{t.pullState[state]}</span>;
const Heading = ({ children, count }: { children: ReactNode; count: ReactNode }) => <h3 className="flex items-baseline justify-between gap-2 px-2 pt-4 pb-1 text-xs font-semibold text-dim"><span>{children}</span><span className="font-normal tabular-nums">{count}</span></h3>;
const LIST = "divide-y divide-hair overflow-hidden rounded-lg border border-hair bg-box";

const BESIDE = "flex min-w-11 flex-none items-end px-3 py-2.5 text-xs font-medium text-accent hover:bg-hover touch:items-center";
/** Those there are to choose from: a press shows one, and beside it another leads to its worktree, or to new work in one. */
const Rows = ({ all, pc, onShow }: { all: readonly One[]; pc: PcView; onShow: (one: One) => void }) => <ul className={LIST}>{all.map((one) => {
  const { number, url, title, state, author, pane, starts, more } = one, Icon = ICONS[state];
  return <li key={url} className="flex items-stretch">
    <button type="button" className="flex min-h-11 min-w-0 flex-1 items-start gap-2.5 px-3 py-2.5 text-left hover:bg-hover" onClick={() => onShow(one)}>
      <Icon size={16} aria-hidden className={`mt-0.5 flex-none ${TINTS[state]}`} />
      <span className="min-w-0 flex-1"><span className="line-clamp-2 font-medium text-strong wrap-anywhere">{title}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim"><Badge state={state} /><span className="tabular-nums">#{number}</span>{more && <span>{more}</span>}{author && <span>@{author}</span>}</span></span>
      {pane === undefined && !starts && <ChevronRight size={16} aria-hidden className="mt-0.5 flex-none text-faint" />}
    </button>
    {pane !== undefined && <Leads to={linkTo(pc, pane)} className={BESIDE}>{w.worktree}</Leads>}
    {starts && <Starts pc={pc} url={url} className={BESIDE} />}
  </li>;
})}</ul>;

const SIGNS: Record<Check["state"], [LucideIcon, string]> = { fail: [CircleX, "text-blocked"], pending: [CircleDot, "text-notice"], pass: [CircleCheck, "text-done"], skipped: [CircleMinus, "text-dim"], neutral: [CircleMinus, "text-dim"] };
/** The end of what the job wrote, as the text that it is. */
function Log({ pc, sub, name, times }: { pc: PcView; sub: string; name: string; times: number }) {
  const { read, why } = useRead<{ text: string }>(pc, sub, times), box = useRef<HTMLPreElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [read]);
  return read?.text.trim() ? <pre ref={box} tabIndex={0} aria-label={w.logEnd(name)} className="scrolls max-h-56 border-t border-hair bg-code px-3 py-2 font-mono text-xs/5 whitespace-pre-wrap wrap-anywhere text-text">{read.text}</pre>
    : <p role="status" className="border-t border-hair px-3 py-2 text-xs text-dim">{why ? w.noLog : read ? w.emptyLog : w.readingLog}</p>;
}
function CheckRow({ pc, check: { name, workflow, state, url, job_id }, log, first, times }: { pc: PcView; check: Check; times: number; log: (job: string) => string; /** Its log is what somebody came for. */ first: boolean }) {
  const has = state === "fail" && job_id !== null, [open, setOpen] = useState(first), [Icon, tint] = SIGNS[state], Turn = open ? ChevronDown : ChevronRight;
  const inside = <><Icon size={16} role="img" aria-label={w.check[state]} className={`flex-none ${tint}`} /><span className="min-w-0 flex-1 truncate text-left" title={name}>{workflow !== null && <span className="text-dim">{workflow} / </span>}{name}</span></>;
  return <li><div className="flex items-center text-sm">
    {has ? <button type="button" aria-expanded={open} className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 hover:bg-hover touch:min-h-11" onClick={() => setOpen(!open)}>{inside}<Turn size={14} aria-hidden className="flex-none text-dim" /></button> : <span className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3">{inside}</span>}
    {url && <a href={url} target="_blank" rel="noreferrer" className={`${TOOL} text-dim`} aria-label={`${w.onGitHub}: ${name}`} title={w.onGitHub}><ExternalLink size={14} /></a>}
  </div>{has && open && <Log pc={pc} sub={log(job_id)} name={name} times={times} />}</li>;
}

/** One of them, read by the PC that has its worktree. `asks`: the pane and folder from which that is done. */
function Detail({ pc, one, asks, times, onState }: { pc: PcView; one: One; asks: Record<string, string>; times: number; onState: (state: View["state"]) => void }) {
  const { hostname, host, pathname } = new URL(one.url), repo = `${hostname === "github.com" ? "" : `${host}/`}${pathname.split("/").slice(1, 3).join("/")}`;
  const query = (more: Record<string, string>): string => String(new URLSearchParams({ ...asks, pr_repo: repo, ...more }));
  const { read, why, busy } = useRead<View>(pc, `workspace/pr?${query({ pr_number: String(one.number), ...times > 0 && { refresh: "1" } })}`, times), many = (state: Check["state"]): number => read?.checks.filter((check) => check.state === state).length ?? 0;
  useEffect(() => { if (read) onState(read.state); }, [read]);
  const state = read ? stateOf(read, many("fail") > 0 ? "fail" : many("pending") > 0 ? "pending" : "other") : one.state, author = read?.author ?? one.author;
  return <div aria-busy={busy}>
    <p className="text-base font-semibold text-strong wrap-anywhere">{read?.title ?? one.title}</p>
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim"><Badge state={state} />{read && <span className="flex min-w-0 items-center gap-1 font-mono wrap-anywhere"><GitBranch size={12} aria-hidden className="flex-none" />{read.head_ref} → {read.base_ref}</span>}{author && <span>{w.by(`@${author}`)}</span>}</p>
    {why ? <Trouble why={why} /> : !read ? <Line>{w.reading}</Line> : <>
      <Heading count={read.checks.length > 0 && w.counts(many("fail"), many("pending"), many("pass"))}>{w.checks}</Heading>
      {read.checks.length === 0 ? <p className="px-2 py-2 text-sm text-dim">{w.noChecks}</p> : <ul className={LIST}>{read.checks.map((check, i) => <CheckRow key={`${check.workflow}/${check.name} ${check.job_id ?? i}`} pc={pc} check={check} times={times} first={i === 0} log={(job) => `workspace/pr/log?${query({ job_id: job, host })}`} />)}</ul>}
    </>}
  </div>;
}

/** What is open on the PC, by what needs somebody. */
function All({ pc, times, begins, onShow }: { pc: PcView; times: number; begins: boolean; onShow: (one: One) => void }) {
  const { read, why } = useRead<Overview>(pc, `workspace/prs${times > 0 ? "?refresh=1" : ""}`, times);
  if (why ?? read?.cli_warning) return <Trouble why={(why ?? read?.cli_warning)!} />;
  if (!read) return <Line>{w.readingAll}</Line>;
  const items = read.items.filter(({ state = "open" }) => state === "open");
  if (items.length === 0) return <Line>{read.repos_checked === 0 ? w.noRepos : w.none}</Line>;
  const groupOf = ({ checks_state, review_decision, draft }: Item): keyof typeof w.groups => checks_state === "fail" || review_decision === "CHANGES_REQUESTED" ? "attention" : checks_state === "pending" ? "pending" : draft ? "draft" : "ready";
  const one = ({ number, url, title, author, draft, checks_state, checks_label, review_decision, repo_name, pane_id, workspace_id }: Item): One => {
    const n = Number(/^\d+/.exec(checks_label)?.[0]), pane = pane_id === null ? undefined : paneOf(pc, pane_id)?.id ?? toldBy(pc, pane_id);
    return { number, url, title, author, pane, starts: begins && pane_id === null && workspace_id === null, state: stateOf({ state: "open", draft }, checks_state === "fail" || checks_state === "pending" ? checks_state : "other", review_decision), more: [repo_name, n > 0 && (checks_state === "fail" ? w.failing(n) : checks_state === "pending" && w.running(n))].filter(Boolean).join(" · ") };
  };
  return <div className="-mt-4">{(["attention", "ready", "pending", "draft"] as const).map((group) => {
    const those = items.filter((item) => groupOf(item) === group);
    return those.length > 0 && <section key={group} aria-label={w.groups[group]}><Heading count={those.length}>{w.groups[group]}</Heading><Rows all={those.map(one)} pc={pc} onShow={onShow} /></section>;
  })}</div>;
}

/** Leads a phone's back from one of them to the list it was chosen from. */
function Within({ onBack }: { onBack: () => void }) {
  useBack(onBack, handy());
  return <button type="button" className={`${TOOL} -ml-2 text-dim`} aria-label={w.back} title={w.back} onClick={onBack}><ArrowLeft size={18} /></button>;
}

/** The pull requests of a workspace, or all that are open on its PC: over what one does, and as a sheet on a phone. */
export function PullWindow({ pcs, asked: { of, url }, onClose }: { pcs: readonly PcView[]; asked: Asked; onClose: () => void }) {
  // it stays what it was opened for, though its workspace is closed or has others meanwhile
  const at = of.lastIndexOf("|"), pc = pcs.find(({ address }) => address === of.slice(0, at)), now = pc && workspacesOf(pc).find(({ id }) => id === of.slice(at + 1));
  const [was] = useState(now), workspace = now ?? was, pulls = was?.pulls ?? [], repo = reposOf(pulls), opens = now?.front ?? now?.panes[0], ones = pulls.map((pull): One => ({ ...pull, pane: opens, more: repo(pull.url) }));
  const direct = ones.find((one) => one.url === url), [chosen, choose] = useState<One | null>(null), one = chosen ?? direct, [times, setTimes] = useState(0), [stands, setStands] = useState<View["state"]>("open");
  const anyPane = pc && workspacesOf(pc).flatMap((each) => panesOf(pc, each))[0], /** Where they can still be read once the last pane there has closed. */ [before] = useState(anyPane?.folder);
  if (!pc) return null;
  const all = workspace ? ones : null, from = (one?.pane !== undefined && paneOf(pc, one.pane)) || anyPane, folder = from?.folder ?? before;
  const show = (next: One | null): void => { setTimes(0); setStands("open"); choose(next); };
  return <Window wide title={one ? w.one(one.number) : [t.pullRequests, workspace ? workspace.name : pcs.length > 1 && pc.name].filter(Boolean).join(" · ")} onClose={onClose}
    before={chosen && <Within onBack={() => show(null)} />}
    tools={(one || !all) && <button type="button" className={`${TOOL} text-dim`} aria-label={w.again} title={w.again} onClick={() => setTimes(times + 1)}><RefreshCw size={16} /></button>}
    foot={one && <>{/^https?:\/\//.test(one.url) && <a className={BTN} href={one.url} target="_blank" rel="noreferrer">{w.onGitHub}<ExternalLink size={14} aria-hidden /></a>}{one.pane !== undefined && <Leads to={linkTo(pc, one.pane)} className={BTN_PRIMARY}>{w.worktree}</Leads>}{one.starts && stands === "open" && canBegin(pcs, pc) && <Starts pc={pc} url={one.url} className={BTN_PRIMARY} />}</>}>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
      {one ? folder !== undefined ? <Detail key={one.url} {...{ pc, one, times }} onState={setStands} asks={{ ...from && { pane_id: todays(from) }, directory: folder }} /> : <Trouble why={{ code: null, message: "" }} /> : all ? <Rows all={all} pc={pc} onShow={show} /> : <All {...{ pc, times }} begins={canBegin(pcs, pc)} onShow={show} />}
    </div>
  </Window>;
}
