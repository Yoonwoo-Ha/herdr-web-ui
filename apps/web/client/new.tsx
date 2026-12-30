import { ArrowUp, Check, ChevronDown, ChevronRight, ExternalLink, Eye, EyeOff, Folder as FolderIcon, FolderOpen, FolderPlus, History, House, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { slug } from "../../../packages/wire/old-link.ts";
import { type Agents, type Change, type Conversations, type Folder, LaunchModel, type Models, type Pane, type Start, type Workspace } from "../../../packages/wire/v1.ts";
import { AgentChoice } from "./agent-choice.tsx";
import { end, fillIn, forget, giveBack, hear, isOut, ofForm, opens, subject, take, type Taken, throwAway, turnTo, waits, wordsOf, write, type Written, writtenIn } from "./attempts.ts";
import { make, nameOf } from "./box/files.ts";
import { read } from "./box/read.ts";
import { MOST } from "./chat/comments.ts";
import { timeOf } from "./chat/foot.tsx";
import { t as chat } from "./chat/words.ts";
import { ROW } from "./box/frame.tsx";
import { t as files } from "./box/words.ts";
import { AddressFields, calledBy, gitWords, holdsSecret, isFar, toBegin, useAddress, wordsFor } from "./git-address.tsx";
import { closeOver, go } from "./go.ts";
import { assign, goneIn, groupIn, keepGroup } from "./group-edit.ts";
import { groupsNow, machineOf } from "./groups.ts";
import { Held } from "./held.tsx";
import { composes } from "./keys.ts";
import { bringKeys, leadTo, letGo, typeAhead } from "./keys-ahead.ts";
import { type Linked, linkedIn, linkTaken } from "./new-link.ts";
import { onceWhole } from "./once-whole.ts";
import { change as ask } from "./layout.ts";
import type { ScreenProps } from "./main.tsx";
import { type Outbox, uuid, within } from "./outbox.ts";
import { OverDialog } from "./over-dialog.tsx";
import { Mark, matching, shortOf, TOOL } from "./parts.tsx";
import { isSaid, type PcView } from "./pc.ts";
import { agentsFace, beginsIn, isOn, linkTo, linkToNew, ownOf, paneOf, pcOf, panesOf, shownOf, workspacesOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { countOf } from "./run.ts";
import { saved, settingsVersion, subscribeSettings, touch } from "./settings.ts";
import { startsWith } from "./starts.ts";
import { fetch, HOME, isOwn, NARROW, screenAt, SERVED } from "./way.ts";
import { useAway } from "./why.tsx";
import { language, t } from "./words.ts";
import { used } from "./used.ts";
import { viewed } from "./workspaces.ts";
import { newTree, type Tree, treeFor, treeName } from "./tree-names.ts";
import { draftOf, keepDraft, TreeFields, Trees, treeWords } from "./worktree.tsx";

/** The agent that was started last on this device, by its id, here or in today's Ovis; "" for a plain terminal. */
const AGENT = "ovis:new-session-agent";
/** Where these screens kept it when they had a name of their own for it. */
const AGENT_BEFORE = "ovis:next-agent";
const WORDS = {
  en: { allAgents: "All", newIn: (name: string) => `New tab · ${name}`, newWorkspace: "New workspace", earlierIn: (name: string) => `Earlier sessions · ${name}`, startedIn: "Sessions started in", readingSessions: "Reading sessions…", group: "Group", whereGrouped: "Where the Agents list shows it", pc: "PC", folder: "Directory", browse: "Browse", recentFolders: "Recent folders", agent: "Agent", onlyTerminal: "Shell", lookingForAgents: "Looking for the agents on this PC…", goneWorkspace: "This workspace is not open any more.", fromLink: "Filled in by a link. Look it over: nothing starts before you press Start.", linkLeft: "Some of what the link says does not fit here and was left out.", linkNoFolder: "The link's folder cannot be opened on this PC. Choose another one.", linkNoAgent: (agent: string) => `The link asks for ${agent}, which is not on this PC. Choose who is to do it.`,
    goOnWith: "Go on with an earlier conversation", openNow: "open now", start: "Start", startAnyway: "Start all the same", openThat: "Open terminal", starting: "Starting…", maybeStarted: "No answer from the PC. It may have started all the same: look in the list first.", startedBefore: "The start before this one got no answer from the PC. It may have begun: look in the list first.",
    firstMessage: "First message (optional)", tellFirst: "What should it do? It starts with this.", model: "Model", effort: "Effort", permissions: "Permissions", usual: "Agent default", once: "This launch only", startsWith: (how: string) => `Starts with ${how}, as in your settings.`, workspaceName: "Optional workspace label", tabName: "Tab name (optional)", noFolders: "No folders here.", noneSo: (part: string) => `No folder here has “${part}” in its name.`, nameFirst: "Make the new folder first, or cancel it.", home: "Home folder", findFolder: "Filter folders", useFolder: "Use this folder", addAgent: "Add another agent…",
    may: { on: "Run without asking", acceptEdits: "Accept edits", auto: "Auto", plan: "Plan", dontAsk: "Don't ask", bypassPermissions: "Bypass permissions", readOnly: "Read only", fullAccess: "Full access", untrusted: "Ask before commands", "on-request": "Ask when needed", never: "Never ask" } },
  ja: { allAgents: "すべて", newIn: (name: string) => `新しいタブ · ${name}`, newWorkspace: "新しいワークスペース", earlierIn: (name: string) => `以前のセッション · ${name}`, startedIn: "セッションを開始したフォルダー:", readingSessions: "セッションを読み込み中…", group: "グループ", whereGrouped: "エージェント一覧でまとめて表示するグループ", pc: "PC", folder: "作業フォルダー", browse: "参照", recentFolders: "最近のフォルダー", agent: "エージェント", onlyTerminal: "シェル", lookingForAgents: "この PC のエージェントを探しています…", goneWorkspace: "このワークスペースはもう開いていません。", fromLink: "リンクの内容を入力しました。確認してください。「開始」を押すまで何も始まりません。", linkLeft: "リンクの内容の一部は、ここに合わないため省きました。", linkNoFolder: "リンクのフォルダーをこの PC で開けません。別のフォルダーを選んでください。", linkNoAgent: (agent: string) => `リンクが指定する ${agent} はこの PC にありません。担当するエージェントを選んでください。`,
    goOnWith: "以前の会話を続ける", openNow: "開いています", start: "開始", startAnyway: "それでも開始", openThat: "ターミナルを開く", starting: "開始しています…", maybeStarted: "PC から応答がありません。すでに開始している可能性があるので、先に一覧を確認してください。", startedBefore: "この前の開始に PC が応答していません。すでに開始している可能性があるので、先に一覧を確認してください。",
    firstMessage: "最初のメッセージ（任意）", tellFirst: "何を任せますか？ この内容で開始します。", model: "モデル", effort: "推論レベル", permissions: "権限", usual: "エージェントの既定", once: "今回の起動のみ", startsWith: (how: string) => `設定どおり「${how}」で開始します。`, workspaceName: "ワークスペース名（任意）", tabName: "タブ名（任意）", noFolders: "ここにはフォルダーがありません。", noneSo: (part: string) => `名前に「${part}」を含むフォルダーはここにありません。`, nameFirst: "先に新しいフォルダーを作成するか、キャンセルしてください。", home: "ホームフォルダー", findFolder: "フォルダーを絞り込む", useFolder: "このフォルダーを使用", addAgent: "別のエージェントを追加…",
    may: { on: "確認せずに実行", acceptEdits: "編集を自動で許可", auto: "自動", plan: "計画", dontAsk: "確認しない", bypassPermissions: "権限確認をスキップ", readOnly: "読み取り専用", fullAccess: "フルアクセス", untrusted: "コマンドの前に確認", "on-request": "必要なときに確認", never: "一切確認しない" } },
  zh: { allAgents: "全部", newIn: (name: string) => `新建标签页 · ${name}`, newWorkspace: "新建工作区", earlierIn: (name: string) => `之前的会话 · ${name}`, startedIn: "启动会话的文件夹：", readingSessions: "正在读取会话…", group: "分组", whereGrouped: "在 Agent 列表中归入的分组", pc: "电脑", folder: "工作目录", browse: "浏览", recentFolders: "最近的文件夹", agent: "Agent", onlyTerminal: "Shell", lookingForAgents: "正在查找此电脑上的 Agent…", goneWorkspace: "此工作区已关闭。", fromLink: "已按链接填写。请先检查：按“开始”之前不会启动任何内容。", linkLeft: "链接中的部分内容不适用于此处，已省略。", linkNoFolder: "无法在此电脑上打开链接指定的文件夹。请选择其他文件夹。", linkNoAgent: (agent: string) => `链接指定的 ${agent} 不在此电脑上。请选择由谁来执行。`,
    goOnWith: "继续之前的对话", openNow: "已打开", start: "开始", startAnyway: "仍要开始", openThat: "打开终端", starting: "正在开始…", maybeStarted: "电脑没有响应。它可能已经开始，请先查看列表。", startedBefore: "电脑没有响应上一次开始。它可能已经开始，请先查看列表。",
    firstMessage: "第一条消息（可选）", tellFirst: "要让它做什么？它会从这条消息开始。", model: "模型", effort: "推理强度", permissions: "权限", usual: "Agent 默认", once: "仅本次启动", startsWith: (how: string) => `按你的设置，以“${how}”开始。`, workspaceName: "工作区名称（可选）", tabName: "标签页名称（可选）", noFolders: "此处没有文件夹。", noneSo: (part: string) => `此处没有名称包含“${part}”的文件夹。`, nameFirst: "请先创建新文件夹，或取消。", home: "主文件夹", findFolder: "筛选文件夹", useFolder: "使用此文件夹", addAgent: "添加其他 Agent…",
    may: { on: "不询问直接运行", acceptEdits: "自动接受编辑", auto: "自动", plan: "计划", dontAsk: "不询问", bypassPermissions: "跳过权限检查", readOnly: "只读", fullAccess: "完全访问", untrusted: "运行命令前询问", "on-request": "需要时询问", never: "从不询问" } },
  ko: { allAgents: "전체", newIn: (name: string) => `새 탭 · ${name}`, newWorkspace: "새 워크스페이스", earlierIn: (name: string) => `이전 세션 · ${name}`, startedIn: "세션을 시작한 폴더:", readingSessions: "세션 읽는 중…", group: "그룹", whereGrouped: "에이전트 목록에서 묶어 표시할 그룹", pc: "PC", folder: "작업 폴더", browse: "찾아보기", recentFolders: "최근 폴더", agent: "에이전트", onlyTerminal: "Shell", lookingForAgents: "이 PC에 있는 에이전트를 찾는 중…", goneWorkspace: "이 워크스페이스는 이제 없어요.", fromLink: "링크에 적힌 대로 채웠어요. 먼저 확인하세요. 시작을 누르기 전에는 아무것도 시작되지 않아요.", linkLeft: "링크에 적힌 것 중 여기에 맞지 않는 것은 뺐어요.", linkNoFolder: "링크에 적힌 폴더를 이 PC에서 열 수 없어요. 다른 폴더를 고르세요.", linkNoAgent: (agent: string) => `링크에 적힌 ${agent}이(가) 이 PC에 없어요. 누가 할지 고르세요.`,
    goOnWith: "이전 대화 이어서 하기", openNow: "열려 있음", start: "시작", startAnyway: "그래도 시작", openThat: "터미널 열기", starting: "시작하는 중…", maybeStarted: "PC가 답하지 않았어요. 그래도 시작됐을 수 있으니 먼저 목록을 보세요.", startedBefore: "이보다 먼저 시작한 작업에 PC가 답하지 않았어요. 시작됐을 수 있으니 먼저 목록을 보세요.",
    firstMessage: "첫 메시지 (선택)", tellFirst: "무엇을 시킬까요? 이 말로 바로 시작해요.", model: "모델", effort: "추론 강도", permissions: "권한", usual: "에이전트 기본값", once: "이번 실행에만", startsWith: (how: string) => `설정해 둔 대로 ${how}로 시작해요.`, workspaceName: "워크스페이스 이름 (선택)", tabName: "탭 이름 (선택)", noFolders: "여기에는 폴더가 없어요.", noneSo: (part: string) => `이름에 “${part}”이(가) 들어간 폴더가 여기에 없어요.`, nameFirst: "새 폴더를 먼저 만들거나 취소하세요.", home: "홈 폴더", findFolder: "폴더 검색", useFolder: "이 폴더 사용", addAgent: "다른 에이전트 추가…",
    may: { on: "묻지 않고 실행", acceptEdits: "편집 자동 허용", auto: "자동", plan: "계획", dontAsk: "묻지 않기", bypassPermissions: "권한 확인 건너뛰기", readOnly: "읽기 전용", fullAccess: "전체 권한", untrusted: "명령 실행 전 묻기", "on-request": "필요할 때 묻기", never: "절대 묻지 않기" } },
}[language];
type Earlier = Conversations["conversations"][number];
/** By what the address names, the PC and the kind of work that somebody chose in the form: they stay as long as what was written there. */
const CHOSEN = "ovis:next-new-pc";
const chosenAt = new Map<string, { pc: string | null; tree: Making }>((() => { try { return JSON.parse(sessionStorage.getItem(CHOSEN) ?? "[]"); } catch { return []; } })());
function keepChosen(place: string, now: { pc: string | null; tree: Making } | null): void {
  if (now) chosenAt.set(place, now); else chosenAt.delete(place);
  try { sessionStorage.setItem(CHOSEN, JSON.stringify([...chosenAt])); } catch { /* until the page is closed */ }
}
/** Of no use where nothing waits on that PC. */
const chosenOf = (place: string): { pc: string | null; tree: Making } | undefined => { const now = chosenAt.get(place), form = `${now?.pc ?? ""}||`; return now && (waits(form) || draftOf(form)) ? now : undefined; };
/** Has new work on that PC begin at an address the next time it is opened, as if somebody had written it there. */
export function beginNextAt(pc: PcView, git: string): void {
  turnTo(`${pc.address}||`, git);
  keepChosen(`${pc.address}|`, { pc: pc.address, tree: null });
}
/** The PCs that were asked for their agents since this page was loaded, or since somebody went to add one. */
let askedSince = new Set<string>();
const placeOf = (at: Record<string, string>): string => `${at["pc"] ?? ""}|${at["workspace"] ?? ""}`;
/** How long something is waited for that a PC knows. */
const PATIENCE_MS = 20_000;

const FIELD = "h-8.5 w-full min-w-0 rounded-md border border-edge bg-input px-3 text-sm text-strong shadow-sunk disabled:opacity-50 touch:h-11 touch:text-field sheet:h-11 sheet:text-field";
const useNarrow = matching(NARROW);

/** Whether somebody makes a worktree of the repository there, or opens one that is there. */
type Making = "make" | "open" | null;

/** New work, over the screen it was asked for from: an agent, or a plain terminal, in a workspace of its own in some folder, or in a new tab of the workspace its address names. */
export function NewWork({ open, ...props }: ScreenProps & { open: boolean }) {
  const narrow = useNarrow(), popup = useRef<HTMLDivElement>(null), [busy, setBusy] = useState(false), [title, setTitle] = useState(t.newWork);
  /** On its way out it shows what it did, and each time it is opened it begins anew: what became of one is not said in the next. */
  const last = useRef({ at: props.at, times: 0, open: false, decided: false });
  if (open) {
    const { at, times, open: was, decided } = last.current, stays = was && placeOf(at) === placeOf(props.at);
    last.current = { at: props.at, times: times + Number(!was), open, decided: stays ? decided : props.at["for"] === "worktree" || props.at["for"] === "worktrees" };
  } else last.current.open = false;
  const { at, times, decided } = last.current, form = `${times}|${at["pc"] ?? ""}|${at["workspace"] ?? ""}|${at["for"] ?? ""}`;
  const here = (): HTMLElement | null => popup.current?.querySelector<HTMLElement>("[data-first]") ?? popup.current;
  // one form takes the place of another, with what had the keyboard
  useEffect(() => { if (open && document.activeElement === document.body) here()?.focus(); }, [open, form]);
  return (
    <OverDialog {...{ open, narrow, popup, busy }} label={title} focus={here} sheet="max-h-[min(92%,calc(100%-env(safe-area-inset-top,0px)-.5rem))] flex flex-col" wide="flex max-h-full max-w-131.25 flex-col">
      {narrow && <i className="mx-auto mt-2 block h-1 w-9 flex-none rounded-full bg-line-strong" />}
      <header className="flex flex-none items-center gap-2 px-5 py-4 sheet:py-2">
        <h1 className="min-w-0 flex-1 truncate text-lg/tight font-semibold tracking-tight text-strong" title={title}>{title}</h1>
        <button type="button" className={`${TOOL} -mr-2 disabled:opacity-50`} aria-label={t.close} title={t.close} disabled={busy} onClick={closeOver}><X size={16} /></button>
      </header>
      <Held of={form} as="screen"><Beginning key={form} {...props} {...{ at, open, decided, setBusy, setTitle }} /></Held>
    </OverDialog>
  );
}

/** The links that stand in a form by now: whoever chooses another PC and comes back has what they made of it. */
const stood = new WeakSet<Linked>();
/** Has the form say what the link says. */
function fills(form: string, link: Linked, asks: boolean): void {
  if (stood.has(link)) return;
  stood.add(link);
  const { folder, name, first, agent } = link;
  fillIn(form, { ...folder && asks && { folder }, ...name && { name }, ...first && { first }, ...agent !== undefined && { agent } });
}

interface Around { /** It has not been left. */ open: boolean; /** Whoever opened it had chosen before that it is a worktree, and whether to make or to open one. */ decided: boolean; setBusy: (busy: boolean) => void }

/** The PC and the workspace that the address names, or somebody chooses. */
function Beginning({ pcs, at, outbox, open, decided, setBusy, setTitle }: ScreenProps & Around & { setTitle: (title: string) => void }) {
  // what a link says is for the PC it names, and for no other one
  const [link] = useState(() => linkedIn(location.href));
  const away = useAway(), place = placeOf(at), [kept] = useState(() => at["workspace"] === undefined && !link ? chosenOf(place) : undefined), [address, setAddress] = useState(kept?.pc ?? (at["pc"] || link || at["workspace"] !== undefined ? at["pc"]! : null));
  // nothing starts for a device that may only watch
  const may = ownOf(pcs).watch ? [] : pcs.filter(({ watch }) => !watch), shown = shownOf(may), pc = may.find((one) => one.address === address), workspace = pc && (workspacesOf(pc).find(({ id }) => id === at["workspace"]) ?? linkedTo(pc, at["workspace"]));
  const named = at["workspace"] === undefined || workspace, [picked, pick] = useState<Making>(kept?.tree ?? null), earlier = at["for"] === "earlier";
  // of a workspace the address says it, so that its menu leads from one to the other
  const tree = at["workspace"] === undefined ? picked : at["for"] === "worktree" ? "make" : at["for"] === "worktrees" ? "open" : null;
  const setTree = (tree: Making): void => { if (at["workspace"] === undefined || !pc) { pick(tree); keepChosen(place, { pc: address, tree }); } else go(`${linkToNew(pc, at["workspace"])}${tree ? tree === "make" ? "/worktree" : "/worktrees" : ""}`, true); };
  // where nobody chose it is the one this address is of, or else the first one, and stays that one: when it is gone somebody has to choose
  const there = shown.filter((one) => !isSaid(one)), first = there.find((one) => isOwn(one.address)) ?? there[0] ?? shown[0];
  if (address === null && first) setAddress(first.address);
  // as today's say it: a new tab is in its workspace, and all else is on a PC too
  const chose = useRef(false), title = !workspace ? WORDS.newWorkspace : tree ? treeWords[tree === "make" ? "makeIn" : "openIn"](workspace.name) : earlier ? WORDS.earlierIn(workspace.name) : WORDS.newIn(workspace.name), on = [title, ...(!workspace || tree || earlier) && pc?.name ? [pc.name] : []].join(" · ");
  useLayoutEffect(() => setTitle(on), [on]);
  // one that is off, or whose Ovis is too old for this, is not offered, but whoever had chosen it keeps what they wrote
  const offered = may.filter((one) => one === pc || (shown.includes(one) && !isSaid(one)));
  // the only one there is needs no name, but one that stands in for a PC that is off or hidden does
  const choice = at["workspace"] === undefined && offered.length > 0 && (!pc || may.length > 1) && <Field label={WORDS.pc}><div className="flex flex-wrap gap-2" role="group" aria-label={WORDS.pc}>
    {offered.map((one) => <button key={one.address} type="button" aria-pressed={one === pc} className={`${CHOICE} rounded-md`} onClick={() => { chose.current = true; setAddress(one.address); keepChosen(place, { pc: one.address, tree: picked }); }}>{one.name || one.address}</button>)}
  </div></Field>;
  // nor is another one offered in its place
  if ((link || at["pc"]) && ownOf(pcs).seen !== null && !pcs.some((one) => one.address === at["pc"])) return <p className="px-5 pt-2 pb-6 text-dim" role="status">{t.noPc}</p>;
  // An earlier bookmark may name a PC that cannot open this form yet. Leave the choice of PC in reach.
  if (SERVED && pc?.connection === "update" && pc.address && at["workspace"] === undefined) {
    return <div className="px-5 pt-2 pb-6">{choice}{away && <div className="pt-2 text-dim"><p>{away.troubleOf(pc)}</p><away.Older pc={pc} /></div>}</div>;
  }
  // its folders are known once it has told them
  if (pc && pc.seen !== null && named) return <Form key={pc.address} place={place} pcs={pcs} pc={pc} own={ownOf(pcs)} link={pc.address === at["pc"] ? link : null} {...{ workspace, earlier, tree, setTree, outbox, open, decided, setBusy }} chose={chose.current}>{choice}</Form>;
  return <div className="px-5 pt-2 pb-6">{choice && pcs[0]!.seen !== null ? choice
    : <p className="p-4 text-center text-dim">{pcs[0]!.seen === null || pc?.seen === null ? t.connection.connecting : pc || may.length === pcs.length ? WORDS.goneWorkspace : t.onlyWatches}</p>}</div>;
}

/** The workspace that a link names with its name behind it, `w2-shop`: numbers are given again. */
function linkedTo(pc: PcView, named = ""): Workspace | undefined {
  const all = workspacesOf(pc), numbered = all.filter(({ id }) => named.startsWith(`${id}-`)).sort((a, b) => b.id.length - a.id.length)[0], name = named.slice(named.indexOf("-") + 1);
  // an id with a hyphen of its own is herdr-core's, and is given once
  if (numbered && (numbered.id.includes("-") || slug(numbered.name) === named.slice(numbered.id.length + 1))) return numbered;
  const same = all.filter((one) => name !== "" && name !== named && slug(one.name) === name);
  return same.length === 1 ? same[0] : undefined;
}

const CHOICE = "flex min-h-8.5 max-w-full items-center gap-2 border border-line px-3 text-sm hover:bg-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-strong touch:min-h-11";
const BUTTON = "h-8.5 flex-none rounded-md px-3 text-sm font-medium disabled:opacity-50 touch:h-11 sheet:h-11";

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => <section className="flex min-w-0 flex-col gap-1"><h2 className="text-xs font-medium text-dim">{label}</h2>{children}{hint && <p className="text-xs text-dim">{hint}</p>}</section>;
/** Two fields that go together beside each other, where there is room. */
const PAIR = "grid grid-cols-2 gap-3 *:only:col-span-full sheet:grid-cols-1";

function Form({ place, pcs, pc, own, workspace, link, earlier, tree: wants, setTree, outbox, open, decided, chose, setBusy, children }: Around & { link: Linked | null; /** Somebody has chosen its PC here. */ chose: boolean; /** What the address names. */ place: string; outbox: Outbox; tree: Making; setTree: (tree: Making) => void; pcs: readonly PcView[]; pc: PcView; own: PcView; workspace: Workspace | undefined; /** Somebody came for a conversation there was before. */ earlier: boolean; children: ReactNode }) {
  const known = recent(pc);
  const /* herdr gives the number of a workspace again */ begun = `${pc.address}|${workspace?.id ?? ""}|${workspace?.name ?? ""}`, usual = workspace ? workFolder(pc, workspace) : known[0] ?? "~", [folder, pickFolder] = useState(() => (link && fills(begun, link, workspace?.folder === undefined), opens(begun), workspace?.folder === undefined && writtenIn(begun)?.folder) || usual), [browsing, setBrowsing] = useState(false), [every, showEvery] = useState(false), [pressed, setPressed] = useState(false), [meant, setMeant] = useState<string | null>(null);
  useEffect(() => { if (link) linkTaken(); }, []);
  /** Begins at an address and not in a folder; null for a folder. */
  const [git, setGit] = useState(() => workspace ? null : writtenIn(begun)?.git ?? null), [refused, refuse] = useState(false), at = useAddress(pc, git), inFolder = git === null ? folder : "";
  const [anew] = useState(() => !askedSince.has(pc.address));
  useEffect(() => { askedSince.add(pc.address); }, []);
  // work begun now would begin beside the folder somebody just gives a name
  const [naming, setNaming] = useState<Naming>(null), making = useRef<AbortController>(null);
  /** Whoever goes elsewhere meanwhile, or thinks better of it, is not led into it. */
  const unname = (then: (naming: Naming) => Naming): void => { making.current?.abort(); setNaming(then); };
  const { agents = null } = useAnswer<Agents>(pc, anew ? "/v1/agents?fresh=1" : "/v1/agents") ?? {}, [planned, setPlanned] = useState(() => draftOf(begun) ?? { ...newTree(), ...writtenIn(begun)?.hearer && { branch: writtenIn(begun)!.hearer!.branch } }), [picked, pickAgent] = useState(() => writtenIn(begun)?.agent ?? planned.agent ?? recall(AGENT) ?? recall(AGENT_BEFORE) ?? "");
  const [name, setName] = useState(() => writtenIn(begun)?.name ?? ""), [may, setMay] = useState(() => writtenIn(begun)?.may ?? null);
  const [first, setFirst] = useState(() => writtenIn(begun)?.first ?? ""), [how, setHow] = useState<NonNullable<Written["how"]>>(() => writtenIn(begun)?.how ?? { agent: "" });
  // the one that was started last may not be on this PC, and then it is a plain terminal, as in today's Ovis; null until that is known
  const agent = picked === "" ? "" : agents === null ? null : agents.some(({ id }) => id === picked) ? picked : "";
  // `maybe`: what nobody answered for. It is begun once more only as it was, and by somebody who was told
  const [state, setState] = useState<{ sending?: true; /** What is done just now, where that takes several. */ step?: string; pane?: string; /** Not every PC tells at once that an agent runs there. */ agent?: boolean; /** The start that what was typed since is for. */ as?: string | undefined; failed?: string; /** The pane that stands open though nothing was started in it: once more would make a second one. */ open?: string | undefined; /** The count its id is of. */ run?: string | undefined; /** What that was made for. */ made?: Change; maybe?: Change }>({});
  /** What was begun here before may have been: whoever begins now is told so first, also in a form that was opened anew. */
  const unsure = useSyncExternalStore(hear, () => ofForm(begun).some((one) => isOut(one) && one.of === subject(writtenIn(begun)))), before = useSyncExternalStore(hear, () => ofForm(begun).some((one) => isOut(one) && !one.told));
  /** Somebody waits in it for the answer, and so writes nothing else there. */
  const waiting = useRef(false);
  useLayoutEffect(() => { waiting.current = open; return () => { waiting.current = false; }; }, [open]);
  // what is typed since a shell was asked for goes into that. An agent may ask something first, and has a field of its own for what it is to hear
  const begunAs = useRef("");
  useEffect(bringKeys, []);
  // whoever has left finds it in the list, and what they typed goes nowhere
  useEffect(() => { const gone = (): void => letGo(begunAs.current); if (!open) gone(); return gone; }, [open]);
  const { pane: made = null, failed } = state, starting = state.sending || (made !== null && isOn(pc)), stands = made !== null && paneOf(pc, made) !== undefined;
  useSyncExternalStore(subscribeSettings, settingsVersion);
  // that of the last work in this folder, until somebody chose here
  const groups = groupsNow(), [grouped, setGrouped] = useState(() => writtenIn(begun)?.group?.name), group = !groups ? null : grouped === undefined ? groupIn(pc.address, inFolder, groups.names) : groups.names.find((name) => name === grouped) ?? null;
  const live = pc.connection === "live", choose = <T,>(before: T, pick: (value: T) => void) => (value: T): void => { untouched.current = false; pick(value); if (value !== before) setState({}); }, setFolder = choose(folder, (one: string) => { pickFolder(one); write(begun, { folder: one === usual ? undefined : one }); returns(); setPressed(false); setMeant(null); }), setPicked = choose<string | null>(agent, (agent) => { pickAgent(agent ?? ""); if (writtenIn(begun)?.agent !== undefined) write(begun, { agent: undefined }); plan({ ...planned, agent: agent ?? undefined }); heardBy(agent, first); });
  /** What an agent is started with: as in the settings, but for what was chosen here, and only what this PC knows of it. */
  const kept = startsWith(agent ?? "", pcOf(own)?.settings, pcOf(pc)?.settings), one = agents?.find(({ id }) => id === agent);
  const permits = (id: string | null, permission: string): Pick<Start, "permission"> => agents?.find((one) => one.id === id)?.permissions?.includes(permission) ? { permission } : {};
  const allowed = permits(agent, may?.agent === agent ? may!.permission : kept.permission);
  // a conversation that is gone on with keeps its own, unless somebody chose here what it may do
  const chosen: { model?: string; effort?: string } = how.agent === agent ? how : {}, wish = { model: chosen.model ?? kept.model, effort: chosen.effort ?? kept.effort };
  const named = LaunchModel.safeParse(wish.model).success ? wish.model : undefined, listed = useAnswer<Models>(pc, one?.models ? `/v1/agents/${encodeURIComponent(one.id)}/models` : null)?.models, model = listed?.find(({ id }) => id === named);
  // of a model that nobody lists, as an alias, it is not known which it has
  const efforts = one?.efforts?.filter((effort) => !model || model.efforts.includes(effort)) ?? [];
  const runs = { ...named !== undefined && { model: named }, ...efforts.includes(wish.effort) && { effort: wish.effort } }, hears = one?.first === true, long = hears && first.trimEnd().length > MOST, /* before the PC has told of its agents it is as it was left: the branch would change under whoever types over it */ called = treeFor(planned, hears || (agents === null && writtenIn(begun)?.hearer?.agent === picked) ? first : "");
  const setRuns = (now: { model?: string; effort?: string }): void => { const how = { agent: agent!, ...chosen, ...now }; setHow(how); write(begun, { how }); pin(); setState({}); };
  // nor is it begun as the settings said before, where somebody chose otherwise in them since
  const asked = state.maybe && "start" in state.maybe ? state.maybe.start : undefined, now: Partial<Start> = { ...allowed, ...runs };
  const maybe = !asked || asked.resume !== undefined || (["permission", "model", "effort"] as const).every((name) => asked[name] === now[name]) ? state.maybe : undefined;
  // the terminal is shown as soon as the PC tells of it, but not to somebody who has left: they find it in the list
  useEffect(() => {
    if (!open || !stands) return;
    if (state.agent) beginsIn(pc.address, made!);
    const link = linkTo(pc, made!, state.agent ? agentsFace() : undefined);
    go(link, true, state.as !== undefined && leadTo(`${pc.address}/v1/panes/${encodeURIComponent(made!)}`, state.as, screenAt(link)) === false, undefined, true);
  });
  // a runtime that was started anew may have given its id to another one
  const count = countOf(pc), isOver = state.open !== undefined && state.run !== undefined && count !== undefined && count !== state.run;
  useLayoutEffect(() => { if (isOver) setState({}); }, [isOver]);
  // whoever waits for the answer sees it, as in today's Ovis: only Back leads away before
  useLayoutEffect(() => { setBusy(starting); return () => setBusy(false); }, [starting]);
  // one that ended at once is never told of
  useEffect(() => {
    if (made === null || stands || !live) return;
    const timer = setTimeout(() => { letGo(begunAs.current); setState({ failed: t.startedAndGone }); }, 10_000);
    return () => clearTimeout(timer);
  }, [made, stands, live]);

  // worktrees are made from a workspace on the main checkout: the one this is about, or one that is open in the folder
  const from = (workspace ? [workspace] : workspacesOf(pc).filter((one) => meant === null ? workFolder(pc, one) === folder : one.id === meant)).find(({ worktrees }) => worktrees === "starts");
  // it stays that one while its shell goes elsewhere
  if (wants && from && meant !== from.id) setMeant(from.id);
  // no form turns into another one by itself: Enter would begin something else than was meant
  const tree = git === null && (workspace || from || meant !== null) ? wants : null;
  const plan = (tree: Tree): void => { keepDraft(begun, tree); setPlanned(tree); };
  const heardBy = (agent: string | null, first: string): void => write(begun, { hearer: first && planned.proposed && agents?.find(({ id }) => id === agent)?.first ? { agent: agent!, branch: planned.branch } : undefined });
  /** What was chosen is chosen for this agent, whichever is started elsewhere meanwhile. */
  const pin = (): void => plan({ ...planned, agent: agent ?? picked });
  /** The end of a long path says where one is. A browser goes back to its beginning once somebody has left the field. */
  const path = useRef<HTMLInputElement>(null), showEnd = (): void => { requestAnimationFrame(() => { const field = path.current; if (field && field !== document.activeElement) field.scrollLeft = field.scrollWidth; }); };
  useEffect(showEnd, [folder, tree]);
  // the button beside it may get wider a moment later, and a phone may be folded
  useEffect(() => {
    const sizes = new ResizeObserver(showEnd);
    if (path.current) sizes.observe(path.current);
    return () => sizes.disconnect();
  }, [git === null, tree, earlier]);
  // terminals that are in no workspace have no folder in common, but a worktree has its own
  const asks = git === null && workspace?.folder === undefined && !(workspace && tree), unmade = asks && naming !== null && naming.name.trim() !== "";
  /** The folder of the link does not open here. */
  const [closed, setClosed] = useState(false), pressedStart = useRef(false);
  /** Nobody has written or chosen anything in a form that a link filled in, or that was opened by its address and not from these screens (`go`). */
  const untouched = useRef(!chose && (link !== null || (history.state as { from?: string } | null)?.from === undefined));
  useEffect(() => {
    if (!link?.folder || !asks || pc.connection !== "live") return;
    const stop = new AbortController();
    read(pc.address, null, link.folder, { signal: within(PATIENCE_MS, stop.signal) }).then((opened) => { if (!stop.signal.aborted) setClosed(opened.kind === "none" ? /^(?:not_found|secret|not_allowed|invalid)$/.test(opened.why) : opened.kind !== "folder"); }, () => {});
    return () => stop.abort();
  }, [pc.connection === "live"]);
  const start = async (asked: Change): Promise<void> => {
    // the same again is another start: its first message is another one, or nobody would hear that it went
    const change: Change = asked === maybe && "start" in asked && asked.start?.first ? { ...asked, start: { ...asked.start, first: { ...asked.start.first, request: uuid() } } } : asked;
    unname(() => null);
    setState({ sending: true });
    // each start has its own: the answer to one that was left says nothing of what is typed for the next. A worktree may be open already, with an agent in it
    const as = change.do === "open_worktree" || ("start" in change && change.start !== undefined) ? undefined : begunAs.current = uuid();
    if (as) typeAhead(as);
    // what may have been started once may be so still, whatever comes of this
    const again = asked === maybe ? { maybe } : {}, wanted = resumed(change), path = talksIn(folder);
    // it may be open by now, where another device went on with it or an agent changed to it
    const talks = wanted && path ? await get<Conversations>(pc, path).catch(() => null) : { conversations: [] };
    if (!talks) return setState({ failed: t.connection.lost, ...again });
    const open = talks.conversations.find((one) => one.pane !== null && keyOf(one) === wanted);
    // what may have begun is no draft any more, for whoever comes back meanwhile either
    if (open) {
      const wrote = writtenIn(begun);
      write(begun, null);
      if (wrote?.first?.trim()) write(begun, wordsOf(wrote));
      return setState({ pane: open.pane! });
    }
    await sends(take(begun, agent), draftOf(begun), change, again, as);
  };
  /** Asks the PC for what was taken, unless it failed before that, and writes down what came of it. */
  const sends = async (taken: Taken, drafted: Tree | undefined, wanted: Change | { failed: string }, again: { maybe?: Change } = {}, as?: string): Promise<void> => {
    const gone = groups ? goneIn(pcs) : [], outcome: Awaited<ReturnType<typeof ask>> = "failed" in wanted ? wanted : await ask(pc.address, wanted), change = wanted as Change;
    if (as && !("pane" in outcome && outcome.pane)) letGo(as);
    if ("pane" in outcome) {
      if ((asks || git !== null) && "folder" in change && change.folder) rememberFolder(pc, change.folder);
      if (outcome.pane && groups && change.do !== "open_worktree") {
        keepGroup(pc.address, "folder" in change && change.folder || inFolder, group);
        // also into none: its id may have been that of another one before
        void assign(gone, own, pc, { id: outcome.pane }, group);
      }
      // it was started with that: this is where one sees it, until it is in the record, and gets it back where that could not be
      const told = "start" in change ? change.start?.first : undefined;
      // words that nobody was told come back
      end(taken, !told ? "untold" : outcome.pane ? "there" : "told");
      if (told && outcome.pane) void outbox.send(pc.address, outcome.pane, { kind: "message", text: told.text, files: [], conversation: null, after: null, begun: true }, told.request).finally(() => forget(taken));
      if (!waits(begun)) keepChosen(place, null);
    } else end(taken, "unsure" in outcome ? "unsure" : "refused");
    if (waiting.current) write(begun, giveBack(begun, taken.own.of));
    // but for what was written since, by somebody who came back meanwhile
    const kept = "pane" in outcome && draftOf(begun);
    if (kept && change.do === "new_worktree" && git === null) { if (treeFor(kept, change.start?.first?.text ?? "").branch.trim() === change.branch) keepDraft(begun, null); } else if (kept && kept === drafted) keepDraft(begun, { ...kept, agent: undefined });
    setState("unsure" in outcome ? { maybe: change } : "failed" in outcome ? { failed: treeWords.whyNot[outcome.code ?? ""] ?? outcome.failed, ...outcome.open !== undefined && { open: outcome.open, run: countOf(pc), made: change }, ...again } : { pane: outcome.pane ?? "", agent: "start" in change && change.start !== undefined, as });
  };
  const begin = (chosen: Start | undefined): void => void start({ ...from && tree ? { do: "new_worktree", workspace: from.id, branch: called.branch.trim(), ...planned.base.trim() && { base: planned.base.trim() } } : workspace ? { do: "new_tab", workspace: workspace.id, ...folder ? { folder } : {} } : { do: "new_workspace", folder }, ...(tree ? treeName(called) : name).trim() ? { name: (tree ? treeName(called) : name).trim() } : {}, ...chosen ? { start: chosen } : {} });

  /** What is at the address may have to be cloned before anything can begin there. */
  const beginAt = async (chosen: Start | undefined): Promise<void> => {
    setState({ sending: true });
    const taken = take(begun, agent), drafted = draftOf(begun), to = await toBegin(pc, git!, at, (step) => setState({ sending: true, step }));
    if (isOwn(pc.address)) used("github_start");
    // some of it may be done by now
    if ("failed" in to) at.again();
    await sends(taken, drafted, "failed" in to ? to : { ...to, ...name.trim() && { name: name.trim() }, ...chosen && { start: chosen } });
  };
  /** Whoever comes to an address or a folder that something was written for, and has written nothing else, has that back. */
  const returns = (): void => { const back = first === "" || first === filled.current ? giveBack(begun, subject(writtenIn(begun))) : null; if (!back) return; write(begun, back); if (back.name) setName(back.name); if (back.first) setFirst(back.first); if (back.may) setMay(back.may); if (back.how) setHow(back.how); if (back.agent !== undefined) pickAgent(back.agent); };
  const beginsAt = (typed: string | null): void => { const secret = typed !== null && holdsSecret(typed), address = secret ? "" : typed; refuse(secret); setGit(address); write(begun, { git: address || undefined }); returns(); setBrowsing(false); unname(() => null); setState({}); };
  // it says what the work is about until somebody writes something else, and is no draft
  const filled = useRef(""), about = git === null ? "" : wordsFor(at);
  useEffect(() => {
    if (about === filled.current || (git && at.busy)) return;
    if (first === "" || first === filled.current) setFirst(about);
    filled.current = about;
  }, [about, git, at.busy]);
  const source = !workspace && (git !== null || !isFar(pc)) && <div className={SEGMENTS} role="group" aria-label={gitWords.source}>
    {([[false, gitWords.folder], [true, gitWords.git]] as const).map(([is, label]) => <button key={label} type="button" aria-pressed={(git !== null) === is} className={SEGMENT} onClick={() => { if ((git !== null) !== is) { untouched.current = false; beginsAt(is ? "" : null); } }}>{label}</button>)}
  </div>;

  /** Whether it is a worktree, and which: all in one line. */
  const where = git === null && (from ?? tree) && !earlier && !decided && <div className={SEGMENTS} role="group" aria-label={treeWords.worktree}>
    {([[null, workspace ? t.newTab : WORDS.newWorkspace], ["make", treeWords.make], ["open", treeWords.open]] as const).map(([how, label]) => <button key={label} type="button" aria-pressed={tree === how} className={SEGMENT} onClick={() => { if (tree === how) return; untouched.current = false; setPressed(true); setMeant(null); setState({}); setTree(how); }}>{label}</button>)}
  </div>;
  const who = <Field label={WORDS.agent} {...one && !one.models && Object.keys(runs).length > 0 && { hint: WORDS.startsWith([runs.model, runs.effort].filter(Boolean).join(" · ")) }}>
    <AgentChoice label={WORDS.agent} plain={WORDS.onlyTerminal} waits={WORDS.lookingForAgents} agents={agents} value={agent} className={FIELD} onChange={setPicked} add={{ label: WORDS.addAgent, go: () => { pin(); askedSince = new Set(); go(`${HOME}/settings/agents`); } }} />
  </Field>;

  return (
    <form className="flex min-h-0 flex-auto flex-col" onInput={() => { untouched.current = false; }} onSubmit={(event) => {
      event.preventDefault();
      // an Enter may have been meant for the page that the link was on: until somebody has written or chosen something here, only a press on the button begins what a link has opened
      if (untouched.current && !pressedStart.current) return;
      pressedStart.current = false;
      // one that is there is opened from its row, and not with Enter in the field of the folder
      if (tree === "open" || (tree && !from)) return;
      if (state.open !== undefined) return isOver ? undefined : setState({ pane: state.open });
      if (maybe) return void start(maybe);
      remember(AGENT, agent!);
      (git === null ? begin : beginAt)(agent ? { agent, ...allowed, ...runs, ...hears && first.trim() && { first: { request: uuid(), text: first.trimEnd() } } } : undefined);
    }}>
      <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 pb-4 sheet:pb-5">
        <fieldset disabled={starting} className="flex min-w-0 flex-col gap-3.5 pt-0.5">
          {link && <p className="rounded-md border border-hair-strong bg-raised px-3 py-2 text-sm wrap-anywhere" role="status">{[WORDS.fromLink, (link.left || (link.folder !== undefined && workspace?.folder !== undefined && link.folder !== workspace.folder) || /* its words stand nowhere */ (link.first !== undefined && agent !== null && !hears && writtenIn(begun)?.first !== undefined)) && WORDS.linkLeft, closed && folder === link.folder && asks && WORDS.linkNoFolder, link.agent && picked === link.agent && agents !== null && agent !== picked && WORDS.linkNoAgent(link.agent)].filter(Boolean).join(" ")}</p>}
          {children}
          {workspace && where}
          {!tree && !earlier && who}
          {source}
          {git !== null ? <AddressFields starting={starting} refused={refused} pc={pc} value={git} onChange={beginsAt} field={FIELD} choice={`${CHOICE} rounded-md`} at={at} /> : asks ? <Field label={WORDS.folder}>
            <div className="flex gap-2">
              <input ref={path} onBlur={showEnd} className={`${FIELD} font-mono`} value={folder} aria-label={WORDS.folder} required onChange={({ target }) => { if (!workspace && (holdsSecret(target.value) || /^(?:https?:\/\/|git@)/i.test(target.value.trim()))) { setFolder(usual); beginsAt(target.value.trim()); } else setFolder(target.value); }} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} />
              <button type="button" className={`${CHOICE} flex-none rounded-md`} aria-pressed={browsing} onClick={() => { setBrowsing(!browsing); unname(() => null); }}><FolderOpen size={16} />{WORDS.browse}</button>
            </div>
            {browsing && <Browse {...{ pc, naming, setNaming, making, unname }} at={folder} onPick={setFolder} onDone={(shown) => { if (shown !== folder) setFolder(shown); setBrowsing(false); unname(() => null); }} />}
          </Field> : !tree && !earlier && <Field label={WORDS.folder}><p className="flex min-h-8.5 items-center gap-2 rounded-md border border-dashed border-line-strong px-3 text-sm text-text" title={folder}><FolderOpen size={16} className="flex-none text-dim" /><span className="truncate text-left font-mono [direction:rtl]"><span dir="ltr">{folder}</span></span></p></Field>}
          {asks && !browsing && known.length > 1 && <Field label={WORDS.recentFolders}><ul className="flex flex-wrap gap-1.5 sheet:gap-2" aria-label={WORDS.recentFolders}>{(every ? known : known.slice(0, FOLDERS)).map((one) => <li key={one} className="min-w-0"><button type="button" title={one} aria-pressed={one === folder} className={`${CHOICE} rounded-full px-2.5! wide:gap-1.5`} onClick={() => setFolder(one)}><FolderIcon size={14} className="flex-none text-dim sheet:hidden" /><span className="truncate">{nameOf(one)}</span></button></li>)}
            {!every && known.length > FOLDERS && <li className="flex-none"><button type="button" className={`${CHOICE} rounded-full text-dim`} aria-label={`${t.showMore} +${known.length - FOLDERS}`} title={t.showMore} onClick={() => showEvery(true)}>+{known.length - FOLDERS}</button></li>}</ul></Field>}
          {!workspace && where}
          {tree === "open" && from && <Trees key={from.id} pc={pc} workspace={from} onPick={(path) => void start({ do: "open_worktree", workspace: from.id, path })} />}
          {tree === "make" && <><TreeFields tree={called} field={FIELD} first={workspace !== undefined || pressed} onChange={(wrote) => { plan({ ...planned, ...wrote }); setState({}); }} />{who}</>}
          {!tree && !earlier && <Field label={workspace ? WORDS.tabName : WORDS.workspaceName}><input className={FIELD} value={name} maxLength={80} placeholder={workspace ? t.tab(workspace.tabs.length + 1) : git === null ? nameOf(folder) : calledBy(at)} aria-label={workspace ? WORDS.tabName : WORDS.workspaceName} onChange={({ target }) => { setName(target.value); write(begun, { name: target.value }); setState({}); }} autoComplete="off" /></Field>}
          {tree !== "open" && !earlier && <>
            {(groups || one?.permissions) && <div className={PAIR}>
              {groups && <Field label={WORDS.group} hint={WORDS.whereGrouped}>
                <select className={FIELD} aria-label={WORDS.group} value={group ?? ""} onChange={({ target }) => { const name = target.value || null; setGrouped(name); setState({}); write(begun, { group: { name } }); }}>
                  <option value="">{t.noGroup}</option>{groups.names.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </Field>}
              {one?.permissions && <Field label={WORDS.permissions} hint={WORDS.once}>
                <select className={FIELD} aria-label={WORDS.permissions} value={allowed.permission ?? ""} onChange={({ target }) => { const may = { agent: one.id, permission: target.value }; setMay(may); write(begun, { may }); pin(); setState({}); }}>
                  <option value="">{WORDS.usual}</option>{one.permissions.map((each) => <option key={each} value={each}>{(WORDS.may as Record<string, string>)[each] ?? each}</option>)}
                </select>
              </Field>}
            </div>}
            {one?.models && <div className={`${PAIR} sheet:grid-cols-2`}>
              <Field label={WORDS.model}><select className={FIELD} aria-label={WORDS.model} value={runs.model ?? ""} onChange={({ target }) => {
                const to = listed?.find(({ id }) => id === target.value);
                setRuns({ model: target.value, ...to && !to.efforts.includes(runs.effort ?? "") && { effort: "" } });
              }}>
                <option value="">{WORDS.usual}</option>{runs.model && !model && <option value={runs.model}>{runs.model}</option>}{listed?.filter(({ id }) => LaunchModel.safeParse(id).success).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select></Field>
              {efforts.length > 0 && <Field label={WORDS.effort}><select className={FIELD} aria-label={WORDS.effort} value={runs.effort ?? ""} onChange={({ target }) => setRuns({ effort: target.value })}>
                <option value="">{WORDS.usual}</option>{efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
              </select></Field>}
            </div>}
            {hears && <Field label={WORDS.firstMessage}><textarea className={`${FIELD} field-sizing-content h-auto min-h-14.5 max-h-40 resize-none py-2 touch:h-auto sheet:h-auto`} rows={2} value={first} placeholder={WORDS.tellFirst} aria-label={WORDS.firstMessage} onChange={({ target }) => { setFirst(target.value); write(begun, { first: target.value }); heardBy(agent, target.value); setState({}); }} />{long && <p className="text-sm text-blocked" role="status">{chat.tooMuch(MOST)}</p>}</Field>}
          </>}
        </fieldset>
      </div>
      {/* no menu leads to them: below the fields, however many those are, they stay in sight */}
      <fieldset disabled={starting} className={earlier ? "min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 pb-4 sheet:pb-5" : "max-h-[40dvh] min-w-0 flex-none overflow-y-auto overscroll-contain px-5 pb-3 empty:hidden"}>
        {isOn(pc) && !tree && git === null && <Talks pc={pc} folder={folder} maybe={maybe ?? state.made} sought={earlier} onPick={({ agent, resume }) => begin({ agent: agent.id, resume, ...may?.agent === agent.id && permits(agent.id, may.permission) })} />}
      </fieldset>
      <p className="flex-none px-5 pb-3 text-sm text-dim empty:hidden" role="status">{starting ? tree ? treeWords[tree === "make" ? "creating" : "opening"] : state.step ?? WORDS.starting : failed || unsure ? <span className="text-blocked">{failed ?? WORDS.maybeStarted}</span> : !isOn(pc) ? t.connection[pc.connection] : unmade ? WORDS.nameFirst : tree && !from ? treeWords.notNow : before && WORDS.startedBefore}</p>
      <footer className="flex flex-none justify-end gap-2 border-t border-hair bg-well px-5 py-3">
        <button type="button" className={`${BUTTON} hover:bg-hover`} disabled={starting} onClick={() => { if (!throwAway(begun)) keepDraft(begun, null); keepChosen(place, null); closeOver(); }}>{t.cancel}</button>
        {tree !== "open" && (!earlier || maybe || state.open !== undefined) && <button type="submit" onClick={({ detail, currentTarget }) => { pressedStart.current = detail > 0 || document.activeElement === currentTarget; }} className={`${BUTTON} min-w-22 bg-primary text-on-primary`} disabled={starting || !live || (state.open === undefined && (long || /* its settings are not known yet */ own.connection === "connecting" || unmade || (!folder && asks) || (git !== null && !at.found) || agent === null || (tree === "make" && !(from && called.branch.trim()))))}>{state.open !== undefined ? WORDS.openThat : maybe ? WORDS.startAnyway : tree ? treeWords.create : at.found && !at.found.existing ? gitWords.start : WORDS.start}</button>}
      </footer>
    </form>
  );
}

/** So many recent folders stand in one line, and on a phone in as many lines as their names need. */
const FOLDERS = 4;

const looked = (pc: PcView, panes: readonly string[]): number => { const seen = viewed(), at = seen.findIndex((key) => panes.some((pane) => key === `${pc.address}|${pane}`)); return at < 0 ? seen.length : at; };
/** Where a workspace works, or the terminal in it that was looked at last; "" where neither says so. */
const workFolder = (pc: PcView, workspace: Workspace): string => workspace.folder ?? panesOf(pc, workspace).sort((a, b) => looked(pc, [a.id]) - looked(pc, [b.id]))[0]?.folder ?? "";

/** Where today's client keeps the folders of a PC that work was begun in on this device, the last one first. */
const foldersOf = (pc: PcView): string => `ovis:recent-directories:${machineOf(pc.address)}`;
const begunIn = (pc: PcView): string[] => { const kept = saved(foldersOf(pc)); return Array.isArray(kept) ? kept.filter((one) => typeof one === "string") : []; };
function rememberFolder(pc: PcView, folder: string): void {
  if (/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(folder)) remember(foldersOf(pc), JSON.stringify([folder, ...begunIn(pc).filter((one) => one !== folder)]));
}
/** A folder nobody begins new work in: a worktree herdr made, or one that is only there for a while. */
const PASSING = /[\\/]\.herdr[\\/]worktrees[\\/]|^(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)(?:\/|$)|[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)/i;

/** The folders that are open on a PC, the one that was looked at last first, and then those that work was begun in before. */
function recent(pc: PcView): string[] {
  const all = workspacesOf(pc).map((one) => ({ folder: workFolder(pc, one), rank: looked(pc, one.panes) })).sort((a, b) => a.rank - b.rank);
  // the old client writes them with its own slashes
  const folders = [...all.flatMap(({ folder }) => folder ? [folder] : []), ...begunIn(pc).filter((folder) => !PASSING.test(folder))], same = (folder: string): string => folder.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
  return [...new Map(folders.reverse().map((folder) => [same(folder), folder])).values()].reverse();
}

/** One question to a PC, which is lost rather than waited for without end. */
async function get<T>(pc: PcView, path: string, left?: AbortSignal): Promise<T | null> {
  const got = await fetch(pc.address + path, { signal: within(PATIENCE_MS, left) });
  if (got.status >= 500) throw new Error(String(got.status));
  return got.ok ? await got.json() as T : null;
}

/** What a PC answers, and again once it is connected or `fresh` is another; null until then. */
function useAnswer<T>(pc: PcView, path: string | null, fresh = ""): T | null {
  const [answer, setAnswer] = useState<{ path: string; value: T } | null>(null), [lost, setLost] = useState(0), live = pc.connection === "live";
  useEffect(() => {
    if (path === null || !live) return;
    const stop = new AbortController(), again = (): void => { if (!stop.signal.aborted) timer = setTimeout(() => setLost((times) => times + 1), 3_000); };
    // somebody may still be typing it
    let timer = setTimeout(() => {
      get<T>(pc, path, stop.signal).then((value) => { if (value) setAnswer({ path, value }); }, again);
    }, answer ? 300 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, path, fresh, live, lost]);
  return answer?.path === path ? answer!.value : null;
}

const SEGMENT = "min-h-7 min-w-0 flex-auto rounded-sm px-2 py-0.5 text-sm/tight font-medium text-balance text-dim wrap-break-word hover:text-text aria-pressed:bg-tab aria-pressed:text-strong aria-pressed:shadow-thumb touch:min-h-10", SEGMENTS = "flex gap-0.5 rounded-md border border-hair bg-track p-0.5 shadow-sunk";
const keyOf = ({ agent, resume }: Earlier): string => `${agent.id} ${resume}`;
/** The earlier conversation a change goes on with. */
const resumed = (change: Change): string | null => "start" in change && change.start?.resume !== undefined ? `${change.start.agent} ${change.start.resume}` : null;
const talksIn = (folder: string): string | null => folder ? `/v1/conversations?${new URLSearchParams({ folder })}` : null;

/** Where the earlier conversations of the pane's agent are listed; null where the list has none of it, as it is that of the workspace and the pane may be in another folder, or its PC does not know any. */
export async function earlierOf(pc: PcView, workspace: Workspace, { agent, folder }: Pane): Promise<string | null> {
  const path = folder === workFolder(pc, workspace) && talksIn(folder), talks = path && await get<Conversations>(pc, path).catch(() => null);
  return talks && talks.conversations.some((one) => one.agent.id === agent?.id) ? `${linkToNew(pc, workspace.id)}/earlier` : null;
}

/** What was talked about in this folder before: a tap goes on with it, or to where it is open. */
function Talks({ pc, folder, maybe, sought, onPick }: { pc: PcView; folder: string; sought: boolean; /** What may have been started already, or stands open. */ maybe: Change | undefined; onPick: (earlier: Earlier) => void }) {
  const [all, setAll] = useState(sought);
  // where one is open changes with the panes
  const panes = [...pc.entities.values()].flatMap((one) => one.kind === "pane" ? [`${one.id} ${one.agent?.id}`] : []).join();
  const answer = useAnswer<Conversations>(pc, talksIn(folder), panes), every = answer?.conversations ?? [], some = every.length > 0, [by, setBy] = useState<string | null>(null),
    agents = [...new Map(every.map(({ agent }) => [agent.id, agent])).values()], one = agents.some(({ id }) => id === by) ? by : null, found = one === null ? every : every.filter(({ agent }) => agent.id === one), [open, setOpen] = useState(sought);
  if (!some) return sought && <p className="text-sm text-dim" role="status">{answer ? t.nothingFound : WORDS.readingSessions}</p>;
  // in the form of new work they take one line until somebody wants them
  return <section className="flex min-w-0 flex-col gap-1">
    {sought ? <p className="text-xs text-dim">{WORDS.startedIn} <code className="wrap-anywhere">{folder}</code></p> : <h2><button type="button" className={`${ROW} -mx-2 w-auto! px-2 font-medium touch:min-h-11`} aria-expanded={open} onClick={() => setOpen(!open)}><History size={16} className="flex-none text-dim" />{WORDS.goOnWith}{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button></h2>}
    {open && agents.length > 1 && <div className={SEGMENTS} role="group" aria-label={WORDS.agent}>{[null, ...agents].map((agent) => <button key={agent?.id ?? ""} type="button" className={`${SEGMENT} flex items-center justify-center gap-1.5`} aria-pressed={one === (agent?.id ?? null)} onClick={() => setBy(agent?.id ?? null)}>{agent ? <><Mark agent={agent} size={14} />{shortOf(agent)}</> : WORDS.allAgents}</button>)}</div>}
    {open && <ul className="flex flex-col rounded-md border border-line p-1">
    {(all ? found : found.slice(0, 6)).map((one) => {
      const inside = <><Mark agent={one.agent} tint="text-text" /><span className="flex min-w-0 flex-1 flex-col text-left"><span className="line-clamp-2 wrap-anywhere">{one.title}</span>{one.first && <span className="line-clamp-2 text-xs text-dim wrap-anywhere">{one.first}</span>}</span><small className="flex flex-none flex-col items-end text-xs text-dim"><time dateTime={new Date(one.at).toISOString()}>{timeOf(one.at)}</time>{one.pane !== null && WORDS.openNow}</small>{one.pane === null ? <History size={14} className="flex-none text-dim" /> : <ExternalLink size={14} className="flex-none text-dim" />}</>;
      const row = `${ROW} h-auto! py-2 pl-2`;
      return <li key={keyOf(one)}>{one.pane === null ? <button type="button" className={`${row} disabled:opacity-50`} disabled={pc.connection !== "live" || (maybe && keyOf(one) === resumed(maybe))} onClick={() => onPick(one)}>{inside}</button> : <a className={row} href={linkTo(pc, one.pane)} data-replace>{inside}</a>}</li>;
    })}
    {!all && found.length > 6 && <li><button type="button" className={`${ROW} pl-2 text-dim`} onClick={() => setAll(true)}>{t.showMore} +{found.length - 6}</button></li>}
  </ul>}</section>;
}

/** The name of a folder that is to be made, while it is written and until it is there. */
type Naming = { name: string; making?: true; why?: string } | null;

/** The folders in a folder: a tap goes into one, which is then the one that is meant. A new one is made in it. Of a path that leads nowhere yet they are those that go on as its last part begins. */
function Browse({ pc, at, naming, setNaming, making, unname, onPick, onDone }: { pc: PcView; at: string; /** The folder shown is the one that is meant. */ onDone: (folder: string) => void; naming: Naming; setNaming: (naming: Naming) => void; making: RefObject<AbortController | null>; unname: (then: (naming: Naming) => Naming) => void; onPick: (folder: string) => void }) {
  const [{ of, folder, part }, setFolder] = useState<{ of: string; folder: Folder | null; part: string }>({ of: at, folder: null, part: "" }), [why, setWhy] = useState<string | null>(null), live = pc.connection === "live";
  const [hidden, setHidden] = useState(false), [may, setMay] = useState(false), [words, find] = useState("");
  useEffect(() => find(""), [at]);
  useEffect(() => () => unname((naming) => naming && { name: naming.name }), [pc.address, at]);
  useEffect(() => {
    // what is seen stays while a cut is short
    if (pc.brief && folder) return;
    const stop = new AbortController(), timer = setTimeout(() => {
      const ask = (path: string): ReturnType<typeof read> => read(pc.address, null, path, { signal: within(PATIENCE_MS, stop.signal) }), [, before, part = ""] = /^(.*[\\/])([^\\/]+)$/.exec(at) ?? [];
      void ask(at || "~").then(async (opened) => {
        const near = opened.kind === "none" && opened.why === "not_found" && before ? await ask(before) : opened;
        return near.kind === "folder" ? { opened: near, part: near === opened ? "" : part } : { opened, part: "" };
      }).then(({ opened, part }) => {
        // nor does an answer count that comes all the same
        if (stop.signal.aborted) return;
        setWhy(opened.kind === "folder" ? null : opened.kind === "none" ? opened.why : "failed");
        if (opened.kind === "folder") { setFolder({ of: at, folder: opened.folder, part }); setMay(opened.takes); }
        if (opened.kind !== "folder" || !opened.takes) unname(() => null);
      }, () => { if (!stop.signal.aborted) setWhy("connection"); });
    }, folder ? 200 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, at, live, pc.brief]);
  // a name on Linux may hold a `\`
  const here = why || !folder ? at || "~" : folder.path, windows = /^(?:[a-z]:|\\\\)/i.test(here), slash = windows ? "\\" : "/";
  const into = (name: string): string => `${folder!.path.replace(windows ? /[\\/]$/ : /\/$/, "")}${slash}${name}`;
  // out of one that cannot be read too
  const above = part && !why ? folder!.path : (windows ? /^(.*[\\/])[^\\/]+[\\/]?$/ : /^(.*\/)[^/]+\/?$/).exec(here)?.[1];
  /** A Mac has the names of its files in parts. */
  const plain = (name: string): string => name.normalize("NFC").toLowerCase(), sought = plain(part), all = folder?.entries.filter(({ folder, name }) => folder && (hidden || part.startsWith(".") || !name.startsWith(".")) && plain(name).includes(sought) && plain(name).includes(plain(words.trim()))) ?? [];
  // those that begin so stand before those that have it somewhere
  const begins = ({ name }: { name: string }): boolean => plain(name).startsWith(sought), shown = [...all.filter(begins), ...all.filter((one) => !begins(one))];
  const store = async (): Promise<void> => {
    const name = naming!.name.trim().replace(/[\\/]+$/, ""), path = into(windows ? name.replace(/\//g, slash) : name);
    if (!name || naming!.making || of !== at) return;
    const { signal } = making.current = new AbortController();
    setNaming({ name, making: true });
    const failed = await make(pc.address, null, path, true, within(PATIENCE_MS, signal)).catch(() => "connection");
    if (signal.aborted) return;
    setNaming(failed === null ? null : { name, why: failed });
    if (failed === null) onPick(path);
  };
  // those of the folder before go nowhere while the next one is on its way
  return <fieldset disabled={of !== at && !why} className="flex max-h-88 min-w-0 flex-col rounded-md border border-line p-1">
    <div className="flex flex-none items-center">
      <button type="button" className={`${TOOL} text-dim disabled:opacity-50`} disabled={!above} aria-label={files.folderAbove} title={files.folderAbove} onClick={() => onPick(above!.length > 1 && /[\\/]$/.test(above!) && !/^[a-z]:\\$/i.test(above!) ? above!.slice(0, -1) : above!)}><ArrowUp size={16} /></button>
      <button type="button" className={`${TOOL} text-dim`} aria-label={WORDS.home} title={WORDS.home} onClick={() => onPick("~")}><House size={16} /></button>
      <span className="min-w-0 flex-1 truncate px-1 text-left font-mono text-xs text-strong [direction:rtl]" title={here}><span dir="ltr">{here}</span></span>
      {folder && !why && <><button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-pressed={hidden} aria-label={files.showHidden} title={files.showHidden} onClick={() => setHidden(!hidden)}>{hidden ? <Eye size={16} /> : <EyeOff size={16} />}</button>
        {may && <button type="button" className={`${TOOL} text-dim`} aria-label={files.newFolder} title={files.newFolder} aria-expanded={naming !== null} onClick={() => unname(() => naming ? null : { name: "" })}><FolderPlus size={16} /></button>}</>}
    </div>
    {folder && !why && <div className="flex flex-none items-center gap-2 p-1">
      <input type="search" autoFocus={!touch} className={FIELD} value={words} aria-label={WORDS.findFolder} placeholder={WORDS.findFolder} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={({ target }) => find(target.value)} onKeyDown={(event) => {
        // Enter begins no work here, also with a syllable open
        if (event.key === "Enter") event.preventDefault();
        if (composes(event.nativeEvent)) return;
        if (event.key === "Escape" && words) { event.preventDefault(); event.stopPropagation(); find(""); }
      }} />
      <button type="button" className={`${BUTTON} bg-primary text-on-primary`} disabled={part !== "" || naming !== null} onClick={() => onDone(/^(?:~(?:[\\/]|$)|\/|[a-z]:[\\/]|\\\\)/i.test(at) ? at : folder.path)}>{WORDS.useFolder}</button>
    </div>}
    {naming && <div className="flex flex-none items-center gap-2 pl-2 text-dim"><FolderPlus size={16} className="flex-none" />
      <input autoFocus value={naming.name} readOnly={naming.making} aria-label={files.newFolder} placeholder={files.nameOfNew} maxLength={1000} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
        className="h-7 min-w-0 flex-1 rounded-sm border border-line-strong bg-input px-1.5 text-sm text-strong outline-none focus:border-accent touch:h-11 touch:text-field"
        onChange={({ target }) => setNaming({ name: target.value })} onKeyDown={(event) => {
          // Enter begins no work here
          if (event.key === "Enter") event.preventDefault();
          if (composes(event.nativeEvent)) return void onceWhole(event.nativeEvent);
          if (event.key === "Enter") void store();
          if (event.key === "Escape") { event.stopPropagation(); unname(() => null); }
        }} />
      {naming.name.trim() && <button type="button" className={`${TOOL} text-accent disabled:opacity-50`} disabled={naming.making} aria-label={files.make} title={files.make} onClick={() => void store()}><Check size={16} /></button>}
      <button type="button" className={TOOL} aria-label={t.cancel} title={t.cancel} onClick={() => unname(() => null)}><X size={16} /></button></div>}
    {naming?.why && <p role="alert" className="flex-none py-1 pl-8 text-sm text-blocked">{files.noFile[naming.why as keyof typeof files.noFile] ?? files.notMade}</p>}
    <div className="min-h-0 overflow-y-auto overscroll-contain">
      {why && <p className="p-2 text-sm text-dim" role="status">{files.noFile[why as keyof typeof files.noFile] ?? files.noFile.failed}</p>}
      {!why && shown.map(({ name }) => <button key={name} type="button" className={`${ROW} pl-2`} onClick={() => onPick(into(name))}><FolderIcon size={16} className="flex-none text-dim" /><span className="truncate">{name}</span></button>)}
      {!why && folder && shown.length === 0 && <p className="p-2 text-sm text-dim">{words.trim() || part ? WORDS.noneSo(words.trim() || part) : WORDS.noFolders}</p>}
      {!why && folder?.cut && <p className="p-2 text-sm text-dim">{files.andMore}</p>}
    </div>
  </fieldset>;
}
