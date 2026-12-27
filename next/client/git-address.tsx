import { useEffect, useState } from "react";
import type { Change, Workspace } from "../protocol/v1.ts";
import { change } from "./layout.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { workspacesOf } from "./pcs.ts";
import { pcApi, readError } from "./settings-parts.tsx";
import { fetch, HOME, SERVED } from "./way.ts";
import { language, t } from "./words.ts";

/** New work that begins at the address of a repository, an issue or a pull request. The PC says what is there, with its own git and gh, and clones what it does not have. */

const en = {
  source: "Where the work begins", folder: "Folder on PC", git: "Git / Issue / PR", address: "Repository, issue, or PR URL", example: "owner/repo or https://github.com/owner/repo/pull/123",
  reading: (pc: string) => `Looking it up on ${pc}…`, hint: (pc: string) => `${pc} uses the git, gh or glab sign-in it has. Ovis keeps no token.`,
  kind: { repo: "Repository", issue: "Issue", pr: "PR" }, by: (who: string) => `by ${who}`, into: "Clone into", clones: "It is not open on this PC, so it is cloned here first.",
  tree: "Checkout in worktree", ask: "Just ask", how: "Work on PR", opens: (cwd: string) => `Opens in ${cwd}, which is on this PC. No branch is touched.`, makes: (branch: string, label: string) => `Makes a worktree of ${branch} from ${label}, which is open on this PC.`,
  joins: (branch: string, name: string) => `${branch} is open here already: it begins in a new tab of ${name}.`, makesAfter: (branch: string) => `Then a worktree of ${branch} is made from it.`, onlyRepo: "So only the repository is opened, without its branch.",
  cloning: (repo: string) => `Cloning ${repo}… A large one may take a few minutes.`, opening: "Opening the repository…", start: "Clone & start",
  words: (kind: "issue" | "pr", number: number, url: string) => kind === "pr" ? `Look at pull request #${number} and tell me what it changes and what is still open: ${url}` : `Look at issue #${number} and propose a short plan before you change anything: ${url}`,
  secret: "An address with a name or a password in it is not taken. It was removed: give it without them, as the PC uses its own git sign-in.", settings: "GitHub in the settings", failed: "That did not work.", lost: "The PC did not answer. The clone may still be running there: wait a moment, then start again.",
  why: {
    invalid_git_target: "This is no address of a repository, an issue or a pull request.", clone_denied: "It could not be cloned. There is no such repository, or this PC's git sign-in may not read it.", clone_timeout: "The clone took longer than two and a half minutes and was stopped. Clone it in a terminal, then begin in its folder.",
    clone_running: "A clone into that folder is running already. Wait until it is done, then start again.", target_exists: "Something else is in that folder already. Choose another one.", invalid_target_dir: "This PC can't clone into that folder. Choose another one.",
    gh_missing: "GitHub CLI (gh) is not installed on this PC, so its details can't be read.", gh_signed_out: "gh on this PC is not signed in to GitHub, so its details can't be read.", gh_failed: "gh could not read it. There is no such number, or this PC's GitHub sign-in may not see it.",
    glab_missing: "GitLab CLI (glab) is not installed on this PC, so its details can't be read.", glab_failed: "glab could not read it. There is no such number, or this PC's GitLab sign-in may not see it.",
  } as Partial<Record<string, string>>,
};
const ko: typeof en = {
  source: "작업을 시작할 곳", folder: "PC의 폴더", git: "Git / 이슈 / PR", address: "저장소, 이슈 또는 PR 주소", example: "owner/repo 또는 https://github.com/owner/repo/pull/123",
  reading: (pc) => `${pc}에서 확인하는 중…`, hint: (pc) => `${pc}에 로그인된 git, gh, glab을 그대로 써요. Ovis에는 토큰을 저장하지 않아요.`,
  kind: { repo: "저장소", issue: "이슈", pr: "PR" }, by: (who) => `작성자 ${who}`, into: "클론할 폴더", clones: "이 PC에 열려 있지 않아서 먼저 여기에 클론해요.",
  tree: "워크트리로 체크아웃", ask: "질문만 하기", how: "PR 작업하기", opens: (cwd) => `이 PC에 있는 ${cwd}에서 열어요. 브랜치는 건드리지 않아요.`, makes: (branch, label) => `이 PC에 열려 있는 ${label}에서 ${branch} 워크트리를 만들어요.`,
  joins: (branch, name) => `${branch} 브랜치가 이미 열려 있어서 ${name}에 새 탭으로 시작해요.`, makesAfter: (branch) => `그다음 ${branch} 워크트리를 만들어요.`, onlyRepo: "그래서 브랜치 없이 저장소만 열어요.",
  cloning: (repo) => `${repo} 클론하는 중… 큰 저장소는 몇 분 걸릴 수 있어요.`, opening: "저장소를 여는 중…", start: "클론하고 시작",
  words: (kind, number, url) => kind === "pr" ? `풀 리퀘스트 #${number}를 보고 무엇을 바꾸는지, 무엇이 남았는지 알려 줘: ${url}` : `이슈 #${number}를 보고, 고치기 전에 짧은 계획을 먼저 제안해 줘: ${url}`,
  secret: "이름이나 비밀번호가 든 주소는 받지 않아요. 지웠으니 그 부분을 빼고 넣어 주세요. 로그인은 PC의 git 것을 써요.", settings: "설정의 GitHub", failed: "하지 못했어요.", lost: "PC가 답하지 않았어요. 클론이 아직 돌고 있을 수 있으니 잠시 뒤 다시 시작하세요.",
  why: {
    invalid_git_target: "저장소, 이슈, 풀 리퀘스트의 주소가 아니에요.", clone_denied: "클론하지 못했어요. 없는 저장소이거나, 이 PC의 git 로그인으로는 볼 권한이 없어요.", clone_timeout: "클론이 2분 30초를 넘겨 멈췄어요. 터미널에서 클론한 뒤 그 폴더에서 시작하세요.",
    clone_running: "그 폴더로 클론이 이미 돌고 있어요. 끝난 뒤 다시 시작하세요.", target_exists: "그 폴더에 이미 다른 것이 있어요. 다른 폴더를 고르세요.", invalid_target_dir: "이 PC에서 그 폴더에는 클론할 수 없어요. 다른 폴더를 고르세요.",
    gh_missing: "이 PC에 GitHub CLI(gh)가 설치되어 있지 않아 내용을 읽을 수 없어요.", gh_signed_out: "이 PC의 gh가 GitHub에 로그인되어 있지 않아 내용을 읽을 수 없어요.", gh_failed: "gh가 읽지 못했어요. 없는 번호이거나, 이 PC의 GitHub 로그인으로는 볼 권한이 없어요.",
    glab_missing: "이 PC에 GitLab CLI(glab)가 설치되어 있지 않아 내용을 읽을 수 없어요.", glab_failed: "glab이 읽지 못했어요. 없는 번호이거나, 이 PC의 GitLab 로그인으로는 볼 권한이 없어요.",
  },
};
const w = language === "ko" ? ko : en;
export const gitWords = w;

/** What the host of today's screens answers (packages/protocol/pull-request.ts), as much of it as is used. */
interface Found {
  kind: "repo" | "pr" | "issue"; host_name: string; repo: string; repo_name: string; clone_url: string; ssh_url: string | null; suggested_dir: string; existing: { workspace_id: string; label: string; cwd: string } | null;
  number?: number; title?: string; url?: string; branch?: string; base_branch?: string; fetch_ref?: string; checks_state?: string; author?: string | null; cli_warning?: { code: string } | null;
}
/** What its workspace is called where nobody gives it a name. */
export const calledBy = ({ found, only }: Address): string => found ? (!only && branchOf(found)?.replaceAll("/", "-")) || found.repo_name : "";
/** Why it was not done, in the words of who reads. */
class Why extends Error {}

/** gh is given 20 seconds, and a clone 150 for each way it is tried; what leads to another PC waits 165. */
const LOOKS_MS = 30_000, CLONES_MS = 170_000;
async function post<T>(pc: PcView, sub: string, body: object, ms: number, left?: AbortSignal): Promise<T> {
  const answer = await fetch(pcApi(pc, `workspace/${sub}`), { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body), signal: within(ms, left) }).catch(() => { throw new Why(sub === "clone" ? w.lost : t.connection.lost); });
  if (answer.ok) return await answer.json() as T;
  const { code, message } = await readError(answer, "");
  // an Ovis before this one tells git's first line, which says nothing of why
  throw new Why(w.why[code ?? ""] ?? (message && !/^Cloning into/.test(message) ? `${w.failed} (${message})` : w.failed));
}
const look = (pc: PcView, input: string, left?: AbortSignal): Promise<Found> => post(pc, "git-resolve", { input }, LOOKS_MS, left);

/** The branch its worktree is made of; none where only the repository can be opened. A fork's own `main` would be taken for the one that is here. */
const branchOf = ({ kind, branch, base_branch, number, cli_warning }: Found): string | null => kind === "repo" || !branch || cli_warning ? null : branch === base_branch ? `pr-${number}` : branch;

/** The workspace that is on that branch of the repository already. */
function openOn(pc: PcView, { existing }: Found, branch: string | null): Workspace | undefined {
  const all = existing && branch ? workspacesOf(pc) : [], repo = all.find(({ id }) => id === existing!.workspace_id)?.repo?.id;
  return repo === undefined ? undefined : all.find((one) => one.repo?.id === repo && one.branch === branch);
}

/** An address in two: how it is reached, and the rest. */
const partsOf = (address: string): [string, string] => { const scheme = /^\s*[a-z][a-z0-9+.-]*:\/\//i.exec(address)?.[0] ?? ""; return [scheme.trim().toLowerCase(), address.slice(scheme.length)]; };
/** Whether it holds a password, or a name on the web; `git@host:path` holds neither. */
export function holdsSecret(address: string): boolean { const [scheme, rest] = partsOf(address); return (/^https?:/.test(scheme) && /^[^/?#]*@/.test(rest)) || /^[^@]*:[^@]*@/.test(rest); }
/** Whether somebody writes an address where a folder is asked for. */
export const isAddress = (folder: string): boolean => folder.includes("://") || (folder.includes("@") && folder.includes(":"));

export interface Address { found: Found | null; why: string | null; busy: boolean; /** Where it is cloned to. */ dir: string; setDir: (dir: string) => void; /** Nobody wants a checkout of the pull request. */ only: boolean; setOnly: (only: boolean) => void; again: () => void }
/** What is at an address, by a PC; null for none. It is asked once nobody types any more. */
export function useAddress(pc: PcView, address: string | null): Address {
  const input = address?.trim() ?? "", [now, setNow] = useState<{ of: string; found?: Found; why?: string }>({ of: "" }), [chosen, setChosen] = useState<{ of?: string; dir?: string; only?: boolean }>({}), [times, setTimes] = useState(0), live = pc.connection === "live";
  // no address is without a slash, and until then it may be a password
  const whole = partsOf(input)[1].includes("/");
  useEffect(() => {
    if (!whole || !live) return;
    const over = new AbortController(), timer = setTimeout(() => void look(pc, input, over.signal).then((found) => ({ of: input, found }), (error: Error) => ({ of: input, why: error.message })).then((next) => { if (!over.signal.aborted) setNow(next); }), times ? 0 : 400);
    return () => { clearTimeout(timer); over.abort(); };
  }, [pc.id, pc.address, input, live, times]);
  const { found = null, why = null } = now.of === input ? now : {}, mine = chosen.of === input ? chosen : {}, choose = (next: typeof chosen): void => setChosen({ ...mine, ...next, of: input });
  return { found, why, busy: whole && !found && !why, dir: mine.dir ?? found?.suggested_dir ?? "", setDir: (dir) => choose({ dir }), only: !!mine.only && found?.kind === "pr" && !!found.existing, setOnly: (only) => choose({ only }), again: () => setTimes((times) => times + 1) };
}

/** What the agent is told of it, for somebody to change: only its number and address, as anybody may have written the rest. */
export const wordsFor = ({ found }: Address): string => found?.url && found.number !== undefined && found.kind !== "repo" ? w.words(found.kind, found.number, found.url) : "";

/** Opens a repository, and answers its workspace as the PC then has it. */
async function opens(pc: PcView, address: string, folder: string, name: string, tell: (step: string) => void): Promise<NonNullable<Found["existing"]>> {
  tell(w.opening);
  const opened = await change(pc.address, { do: "new_workspace", folder, name });
  if ("failed" in opened) throw new Why(opened.failed);
  const { existing } = await look(pc, address);
  if (!existing) throw new Why(t.connection.lost);
  return existing;
}

/** Clones it where it is not there yet, and answers what is then to be opened. */
export async function toBegin(pc: PcView, address: string, { found, dir, only }: Address, tell: (step: string) => void): Promise<Extract<Change, { do: "new_workspace" | "new_worktree" | "new_tab" }> | { failed: string }> {
  try {
    const { existing, repo, repo_name, clone_url, ssh_url, fetch_ref } = found!, branch = only ? null : branchOf(found!);
    const there = openOn(pc, found!, branch);
    if (there) return { do: "new_tab", workspace: there.id, ...fetch_ref && { base: fetch_ref } };
    let home = existing;
    // herdr makes worktrees only from the main checkout, which may be there without being open
    const git = existing && branch ? workspacesOf(pc).find(({ id }) => id === existing.workspace_id)?.repo : undefined, main = git?.linked ? /^(.+)\/\.git$/.exec(git.id)?.[1] : undefined;
    if (main) home = await opens(pc, address, main, repo_name, tell);
    else if (!home) {
      tell(w.cloning(repo));
      const { path } = await post<{ path: string }>(pc, "clone", { clone_url, ssh_url, target_dir: dir.trim() }, CLONES_MS);
      if (!branch) return { do: "new_workspace", folder: path };
      home = await opens(pc, address, path, repo_name, tell);
    }
    return branch ? { do: "new_worktree", workspace: home.workspace_id, branch, ...fetch_ref && { base: fetch_ref } } : { do: "new_workspace", folder: home.cwd };
  } catch (error) { return { failed: error instanceof Why ? error.message : w.failed }; }
}

const LABEL = "text-xs font-medium text-dim", NOTE = "text-xs text-dim wrap-anywhere";
/** The field for the address, and below it what is there and what will be done with it. */
export function AddressFields({ pc, value, onChange, field, choice, refused, at: { found, why, busy, dir, setDir, only, setOnly } }: { pc: PcView; value: string; onChange: (value: string) => void; field: string; choice: string; /** An address was taken out of the field as it held a password. */ refused: boolean; at: Address }) {
  const branch = found && !only ? branchOf(found) : null, there = found && openOn(pc, found, branch), warning = found?.cli_warning?.code;
  return <section className="flex min-w-0 flex-col gap-1">
    <h2 className={LABEL}>{w.address}</h2>
    <input autoFocus className={`${field} font-mono`} value={value} placeholder={w.example} aria-label={w.address} aria-invalid={refused || why !== null || undefined} aria-describedby="git-address" required maxLength={2000} inputMode="url" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} onChange={({ target }) => onChange(target.value)} />
    <p id="git-address" role="status" className={refused || why ? "text-xs text-blocked wrap-anywhere" : NOTE}>{refused ? w.secret : why ?? (busy ? w.reading(pc.name || "PC") : w.hint(pc.name || "PC"))}</p>
    {found && <div className="mt-1 flex min-w-0 flex-col gap-2 rounded-md border border-line bg-box p-3">
      <div className="min-w-0">
        <p className={NOTE}>{found.host_name} · {found.repo}{found.number !== undefined && ` · ${w.kind[found.kind]} #${found.number}`}</p>
        <p className="line-clamp-2 text-sm font-medium text-strong wrap-anywhere">{found.title ?? found.repo}</p>
        {found.kind === "pr" && !warning && found.branch && <p className={NOTE}><span className="font-mono">{found.branch}{found.base_branch && ` → ${found.base_branch}`}</span>{found.author && ` · ${w.by(`@${found.author}`)}`}{(found.checks_state === "fail" || found.checks_state === "pending") && ` · ${t.pullState[found.checks_state === "fail" ? "failing" : "pending"]}`}</p>}
      </div>
      {warning && <p className="text-xs text-blocked">{w.why[warning] ?? w.why["gh_failed"]} {w.onlyRepo}{SERVED && /^gh_(?:missing|signed_out)$/.test(warning) && <> <a className="font-medium text-accent" href={`${HOME}/settings/github`}>{w.settings}</a></>}</p>}
      {found.existing ? <>
        {found.kind === "pr" && branchOf(found) && <div className="flex flex-wrap gap-2" role="group" aria-label={w.how}>{([[false, w.tree], [true, w.ask]] as const).map(([is, label]) => <button key={label} type="button" aria-pressed={only === is} className={choice} onClick={() => setOnly(is)}>{label}</button>)}</div>}
        <p className={NOTE}>{branch ? there ? w.joins(branch, there.name) : w.makes(branch, found.existing.label) : w.opens(found.existing.cwd)}</p>
      </> : <label className="flex flex-col gap-1"><span className={LABEL}>{w.into}</span>
        <input className={`${field} font-mono`} value={dir} aria-label={w.into} aria-describedby="git-into" required autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} onChange={({ target }) => setDir(target.value)} />
        <span id="git-into" className={NOTE}>{w.clones} {branch && w.makesAfter(branch)}</span></label>}
    </div>}
  </section>;
}
