import { GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type Workspace, Worktrees } from "../../../packages/wire/v1.ts";
import { nameOf } from "./box/files.ts";
import { ROW } from "./box/frame.tsx";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { refused } from "./refused.ts";
import { type Tree, treeName } from "./tree-names.ts";
import { use } from "./used.ts";
import { fetch } from "./way.ts";
import { language, t } from "./words.ts";

/** The words of today's Ovis for the same. */
const en = {
  worktree: "Worktree", make: "New worktree", open: "Open worktree…", makeIn: (name: string) => `New worktree · ${name}`, openIn: (name: string) => `Open worktree · ${name}`,
  about: "A git worktree of this repository, checked out under herdr's worktree folder and opened as a workspace next to this one.",
  branch: "Branch", branchHint: "A new branch, or an existing one to check out", base: "Start from", baseHint: "A branch, tag or commit; HEAD when empty. Ignored when the branch exists.",
  name: "Name", nameHint: "Workspace label; follows the first message or the branch until you change it", create: "Create worktree", creating: "Creating the checkout…", opening: "Opening…",
  reading: "Reading worktrees…", none: "No other worktrees of this repository.", detached: "Detached HEAD", isOpen: "Already open", gone: "Checkout missing", notNow: "Worktrees cannot be made or opened here just now.",
  repository: "Repository", inside: "This folder is not a Git repository itself, but these are inside it.", noneInside: "This folder is not a Git repository, and none was found inside it.", looking: "Looking for Git repositories in this folder…", chooseFirst: "Choose a repository first.",
  whyNot: { no_commits: "This repository has no commits yet. Make its first commit, then a worktree.", bad_branch: "Git can't use this branch name. Use letters, numbers, - and /, with no spaces." } as Partial<Record<string, string>>,
};
const ko: typeof en = {
  worktree: "워크트리", make: "새 워크트리", open: "워크트리 열기…", makeIn: (name) => `새 워크트리 · ${name}`, openIn: (name) => `워크트리 열기 · ${name}`,
  about: "브랜치를 별도 작업 폴더로 열어 독립적으로 작업합니다.",
  branch: "브랜치", branchHint: "새 브랜치, 또는 체크아웃할 기존 브랜치", base: "시작할 브랜치·커밋", baseHint: "기본값: HEAD (기존 브랜치면 생략)",
  name: "이름", nameHint: "직접 바꾸기 전까지 첫 메시지나 브랜치 이름을 따릅니다", create: "워크트리 만들기", creating: "체크아웃 만드는 중…", opening: "여는 중…",
  reading: "워크트리 읽는 중…", none: "이 저장소에 다른 워크트리가 없습니다.", detached: "분리된 HEAD", isOpen: "이미 열림", gone: "체크아웃 없음", notNow: "지금은 여기서 워크트리를 만들거나 열 수 없습니다.",
  repository: "저장소", inside: "이 폴더는 Git 저장소가 아니에요. 안에 있는 저장소에서 골라 주세요.", noneInside: "이 폴더는 Git 저장소가 아니고, 안에서도 찾지 못했어요.", looking: "폴더 안의 Git 저장소를 찾는 중…", chooseFirst: "먼저 저장소를 고르세요.",
  whyNot: { no_commits: "이 저장소에는 아직 커밋이 없습니다. 첫 커밋을 만든 뒤 워크트리를 만드세요.", bad_branch: "Git에서 쓸 수 없는 브랜치 이름입니다. 공백 없이 문자, 숫자, -, /로 지으세요." },
};
const ja: typeof en = {
  worktree: "ワークツリー", make: "新しいワークツリー", open: "ワークツリーを開く…", makeIn: (name) => `新しいワークツリー · ${name}`, openIn: (name) => `ワークツリーを開く · ${name}`,
  about: "このリポジトリの Git ワークツリーを herdr のワークツリーフォルダーにチェックアウトし、このワークスペースの隣に開きます。",
  branch: "ブランチ", branchHint: "新しいブランチ、またはチェックアウトする既存のブランチ", base: "開始点", baseHint: "ブランチ、タグ、コミット。空欄なら HEAD。既存のブランチでは無視されます。",
  name: "名前", nameHint: "ワークスペース名。変更するまで最初のメッセージまたはブランチ名に従います", create: "ワークツリーを作成", creating: "チェックアウトを作成中…", opening: "開いています…",
  reading: "ワークツリーを読み込んでいます…", none: "このリポジトリにほかのワークツリーはありません。", detached: "分離した HEAD", isOpen: "すでに開いています", gone: "チェックアウトがありません", notNow: "今はここでワークツリーを作成したり開いたりできません。",
  repository: "リポジトリ", inside: "このフォルダー自体は Git リポジトリではありません。中にあるリポジトリから選んでください。", noneInside: "このフォルダーは Git リポジトリではなく、中にも見つかりませんでした。", looking: "フォルダー内の Git リポジトリを探しています…", chooseFirst: "先にリポジトリを選んでください。",
  whyNot: { no_commits: "このリポジトリにはまだコミットがありません。最初のコミットを作成してから、ワークツリーを作成してください。", bad_branch: "Git で使えないブランチ名です。空白を使わず、文字、数字、-、/ で付けてください。" },
};
const zh: typeof en = {
  worktree: "工作树", make: "新建工作树", open: "打开工作树…", makeIn: (name) => `新建工作树 · ${name}`, openIn: (name) => `打开工作树 · ${name}`,
  about: "把此仓库的 Git 工作树检出到 herdr 的工作树文件夹，并作为此工作区旁边的工作区打开。",
  branch: "分支", branchHint: "新分支，或要检出的现有分支", base: "起点", baseHint: "分支、标签或提交；留空则为 HEAD。分支已存在时忽略。",
  name: "名称", nameHint: "工作区名称；更改之前跟随第一条消息或分支名", create: "创建工作树", creating: "正在创建检出…", opening: "正在打开…",
  reading: "正在读取工作树…", none: "此仓库没有其他工作树。", detached: "游离 HEAD", isOpen: "已打开", gone: "检出不存在", notNow: "现在无法在此创建或打开工作树。",
  repository: "仓库", inside: "此文件夹本身不是 Git 仓库。请选择其中的仓库。", noneInside: "此文件夹不是 Git 仓库，其中也没有找到仓库。", looking: "正在查找此文件夹中的 Git 仓库…", chooseFirst: "请先选择仓库。",
  whyNot: { no_commits: "此仓库还没有任何提交。请先创建首次提交，再创建工作树。", bad_branch: "Git 无法使用此分支名称。请使用字母、数字、- 和 /，不要包含空格。" },
};
export const treeWords = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;

/** By workspace, what somebody wrote there and has not made, in this tab as in today's client: they may look something up in between. */
const DRAFTS = "ovis:next-new-worktrees";
const drafts = new Map<string, Tree>((() => { try { return JSON.parse(sessionStorage.getItem(DRAFTS) ?? "[]"); } catch { return []; } })());
export const draftOf = (form: string): Tree | undefined => drafts.get(form);
export function keepDraft(form: string, tree: Tree | null): void {
  if (tree) drafts.set(form, tree); else drafts.delete(form);
  try { sessionStorage.setItem(DRAFTS, JSON.stringify([...drafts])); } catch { /* until the page is closed */ }
}

export function TreeFields({ tree, field, first, onChange }: { tree: Tree; /** How a field looks. */ field: string; /** The proposed branch is there to be typed over. Not where the fields come while somebody types elsewhere. */ first: boolean; /** Only what was written: the rest may still be a proposal. */ onChange: (wrote: Partial<Tree>) => void }) {
  const named = useRef<HTMLInputElement>(null), wanted = useRef(first);
  useEffect(() => { if (wanted.current) { named.current?.focus(); named.current?.select(); } }, []);
  const w = treeWords, literal = { autoCapitalize: "off", autoCorrect: "off", autoComplete: "off", spellCheck: false };
  const one = (label: string, hint: string, value: string, set: (value: string) => Partial<Tree>, more: object) => <label className="flex min-w-0 flex-col gap-1 text-xs text-dim"><span className="font-medium">{label}</span>
    <input {...use("new_worktree_field")} className={field} aria-label={label} value={value} onChange={({ target }) => onChange(set(target.value))} {...more} />{hint}</label>;
  return <>
    <p className="text-sm">{w.about}</p>
    {one(w.branch, w.branchHint, tree.branch, (branch) => ({ branch, proposed: undefined }), { ...literal, ref: named, required: true, maxLength: 200, className: `${field} font-mono` })}
    {one(w.base, w.baseHint, tree.base, (base) => ({ base }), { ...literal, maxLength: 200, placeholder: "HEAD", className: `${field} font-mono` })}
    {one(w.name, w.nameHint, treeName(tree), (name) => ({ name }), { autoComplete: "off", maxLength: 80 })}
  </>;
}

/** The repositories inside the folder of a workspace that is in none itself; `found` is null until they are known. */
export function Repositories({ folder, found, value, choice, onPick }: { folder: string; found: Worktrees["repositories"] | null; value: string | undefined; /** How a button looks. */ choice: string; onPick: (path: string) => void }) {
  if (!found?.length) return <p className="text-sm text-dim" role="status">{found ? treeWords.noneInside : treeWords.looking}</p>;
  const shownAs = (path: string): string => path.startsWith(`${folder}/`) || path.startsWith(`${folder}\\`) ? path.slice(folder.length + 1) : path;
  return <section className="flex min-w-0 flex-col gap-1"><h2 className="text-xs font-medium text-dim">{treeWords.repository}</h2>
    <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto" role="group" aria-label={treeWords.repository}>{found.map(({ path, branch }) => <button key={path} type="button" {...use("new_worktree_pick")} title={path} aria-pressed={path === value} className={choice} onClick={() => onPick(path)}>
      <GitBranch size={16} className="flex-none text-dim" /><span className="truncate">{shownAs(path)}</span>{branch && <small className="truncate font-mono text-xs text-dim">{branch}</small>}
    </button>)}</div><p className="text-xs text-dim">{treeWords.inside}</p></section>;
}

/** The other checkouts of a workspace's repository. One that git has lost is shown, and not to be opened. */
export function Trees({ pc, workspace, repository, onPick }: { pc: PcView; workspace: Workspace; /** One inside its folder. */ repository: string | undefined; onPick: (path: string) => void }) {
  const [found, setFound] = useState<Worktrees["worktrees"] | string | null>(null), live = pc.connection === "live", [tries, again] = useState(0), all = [...pc.entities.values()].flatMap((one) => one.kind === "workspace" ? [`${one.id} ${one.folder}`] : []).join("\n");
  useEffect(() => {
    if (!live) return;
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetch(`${pc.address}/v1/worktrees?${new URLSearchParams({ workspace: workspace.id, ...repository !== undefined && { repository } })}`, { signal: within(20_000, stop.signal) }).then(async (answer) => {
      if (answer.status >= 500) throw new Error();
      const said: unknown = await answer.json();
      const now = answer.ok ? Worktrees.parse(said).worktrees : (await refused(said)).message;
      if (!stop.signal.aborted) setFound(now);
    }).catch(() => {
      if (stop.signal.aborted) return;
      setFound((before) => before ?? t.connection.lost);
      timer = setTimeout(() => again((tries) => tries + 1), 3_000);
    });
    return () => { stop.abort(); clearTimeout(timer); };
  }, [pc.address, workspace.id, repository, live, all, tries]);
  const others = Array.isArray(found) ? found.filter(({ open }) => open !== workspace.id) : null;
  if (!others) return <p className="text-sm text-dim" role="status">{typeof found === "string" ? found : treeWords.reading}</p>;
  if (others.length === 0) return <p className="text-sm text-dim">{treeWords.none}</p>;
  return <ul className="flex flex-col divide-y divide-hair rounded-md border border-line">{others.map(({ path, branch, detached, gone, open }) => <li key={path}>
    <button type="button" {...use("new_worktree_pick")} className={`${ROW} px-3 py-2 disabled:opacity-60`} disabled={gone} title={path} onClick={() => onPick(path)}>
      <GitBranch size={16} className="flex-none text-dim" />
      <span className="flex min-w-0 flex-1 flex-col text-left"><span className="truncate font-mono text-sm">{branch ?? (detached ? treeWords.detached : nameOf(path))}</span><small className="truncate text-left font-mono text-xs text-dim [direction:rtl]"><span dir="ltr">{path.replace(/^\/(?:home|Users)\/[^/]+(?=\/)/, "~")}</span></small></span>
      {(open ?? gone) && <small className="flex-none text-xs text-dim">{open ? treeWords.isOpen : treeWords.gone}</small>}
    </button></li>)}</ul>;
}
