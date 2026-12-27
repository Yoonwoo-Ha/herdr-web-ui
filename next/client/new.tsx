import { Check, ChevronDown, ChevronRight, ExternalLink, Eye, EyeOff, Folder as FolderIcon, FolderOpen, FolderPlus, History, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Agents, type Change, type Conversations, type Folder, LaunchModel, type Models, type Pane, type Start, type Workspace } from "../protocol/v1.ts";
import { AgentChoice } from "./agent-choice.tsx";
import { make, nameOf } from "./box/files.ts";
import { read } from "./box/read.ts";
import { MOST } from "./chat/comments.ts";
import { t as chat } from "./chat/words.ts";
import { ROW } from "./box/frame.tsx";
import { t as files } from "./box/words.ts";
import { closeOver, go } from "./go.ts";
import { assign, goneIn, groupIn, keepGroup } from "./group-edit.ts";
import { groupsNow, machineOf } from "./groups.ts";
import { Held } from "./held.tsx";
import { composes } from "./keys.ts";
import { change as ask } from "./layout.ts";
import type { ScreenProps } from "./main.tsx";
import { type Outbox, uuid, within } from "./outbox.ts";
import { OverDialog } from "./over-dialog.tsx";
import { Mark, matching, TOOL, useNow } from "./parts.tsx";
import { isSaid, type PcView } from "./pc.ts";
import { agentsFace, beginsIn, isOn, linkTo, linkToNew, ownOf, paneOf, pcOf, panesOf, shownOf, workspacesOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { saved, settingsVersion, subscribeSettings } from "./settings.ts";
import { startsWith } from "./starts.ts";
import { fetch, isOwn, NARROW } from "./way.ts";
import { age, language, t } from "./words.ts";
import { viewed } from "./workspaces.ts";
import { draftOf, keepDraft, newTree, TreeFields, treeName, Trees, treeWords, type Tree } from "./worktree.tsx";

/** The agent that was started last on this device, by its id, here or in today's Ovis; "" for a plain terminal. */
const AGENT = "ovis:new-session-agent";
/** Where these screens kept it when they had a name of their own for it. */
const AGENT_BEFORE = "ovis:next-agent";
const WORDS = {
  en: { newIn: (name: string) => `New tab · ${name}`, newWorkspace: "New workspace", earlierIn: (name: string) => `Earlier sessions · ${name}`, startedIn: "Sessions started in", readingSessions: "Reading sessions…", group: "Group", whereGrouped: "Where the Agents list shows it", pc: "PC", folder: "Directory", browse: "Browse", recentFolders: "Recent folders", agent: "Agent", onlyTerminal: "Shell", lookingForAgents: "Looking for the agents on this PC…", goneWorkspace: "This workspace is not open any more.",
    goOnWith: "Go on with an earlier conversation", openNow: "open now", start: "Start", startAnyway: "Start all the same", starting: "Starting…", maybeStarted: "No answer from the PC. It may have started all the same: look in the list first.",
    firstMessage: "First message (optional)", tellFirst: "What should it do? It starts with this.", model: "Model", effort: "Effort", permissions: "Permissions", usual: "Agent default", once: "This launch only", startsWith: (how: string) => `Starts with ${how}, as in your settings.`, workspaceName: "Optional workspace label", tabName: "Tab name (optional)", noFolders: "No folders here.", noneSo: (part: string) => `No folder here has “${part}” in its name.`, nameFirst: "Make the new folder first, or cancel it.",
    may: { on: "Run without asking", acceptEdits: "Accept edits", auto: "Auto", plan: "Plan", dontAsk: "Don't ask", bypassPermissions: "Bypass permissions", readOnly: "Read only", fullAccess: "Full access" } },
  ko: { newIn: (name: string) => `새 탭 · ${name}`, newWorkspace: "새 워크스페이스", earlierIn: (name: string) => `이전 세션 · ${name}`, startedIn: "세션을 시작한 폴더:", readingSessions: "세션 읽는 중…", group: "그룹", whereGrouped: "에이전트 목록에서 묶어 표시할 그룹", pc: "PC", folder: "작업 폴더", browse: "찾아보기", recentFolders: "최근 폴더", agent: "에이전트", onlyTerminal: "Shell", lookingForAgents: "이 PC에 있는 에이전트를 찾는 중…", goneWorkspace: "이 워크스페이스는 이제 없어요.",
    goOnWith: "이전 대화 이어서 하기", openNow: "열려 있음", start: "시작", startAnyway: "그래도 시작", starting: "시작하는 중…", maybeStarted: "PC가 답하지 않았어요. 그래도 시작됐을 수 있으니 먼저 목록을 보세요.",
    firstMessage: "첫 메시지 (선택)", tellFirst: "무엇을 시킬까요? 이 말로 바로 시작해요.", model: "모델", effort: "추론 강도", permissions: "권한", usual: "에이전트 기본값", once: "이번 실행에만", startsWith: (how: string) => `설정해 둔 대로 ${how}로 시작해요.`, workspaceName: "워크스페이스 이름 (선택)", tabName: "탭 이름 (선택)", noFolders: "여기에는 폴더가 없어요.", noneSo: (part: string) => `이름에 “${part}”이(가) 들어간 폴더가 여기에 없어요.`, nameFirst: "새 폴더를 먼저 만들거나 취소하세요.",
    may: { on: "묻지 않고 실행", acceptEdits: "편집 자동 허용", auto: "자동", plan: "계획", dontAsk: "묻지 않기", bypassPermissions: "권한 확인 건너뛰기", readOnly: "읽기 전용", fullAccess: "전체 권한" } },
}[language];
type Earlier = Conversations["conversations"][number];
/** What somebody wrote into the form of a workspace, or of new work, and has not begun: it stays in this tab, for whoever looks something up in between. */
interface Written { folder?: string | undefined; name?: string; first?: string; /** The last that was begun here, from the moment it is asked for: nobody knows what came of it until the PC says that it is there or refuses it. Whatever else is written or thrown away, it stays till then. */ began?: string | undefined }
const WRITTEN = "ovis:next-new-work";
const written = new Map<string, Written>((() => { try { return JSON.parse(sessionStorage.getItem(WRITTEN) ?? "[]"); } catch { return []; } })());
/** What was begun and may not have been, with what somebody wrote there since: none of the words is lost, and else the newer goes. */
const joined = (was: Written, since: Written | undefined): Written => ({ ...was, ...since, first: [...new Set([was.first, since?.first])].filter(Boolean).join("\n\n") });
function write(form: string, now: Written | null): void {
  const all = now ? { ...written.get(form), ...now } : {};
  if (Object.values(all).some(Boolean)) written.set(form, all); else written.delete(form);
  try { sessionStorage.setItem(WRITTEN, JSON.stringify([...written])); } catch { /* until the page is closed */ }
  for (const tell of listeners) tell();
}
const listeners = new Set<() => void>(), hear = (tell: () => void): () => void => { listeners.add(tell); return () => { listeners.delete(tell); }; };
/** Only the folder and a first message stay where nobody knows whether the start came through: a name would leak into the next work. */
const keptOf = (was: Written | undefined): Written | null => {
  const kept: Written = { ...was?.folder && { folder: was.folder }, ...was?.first?.trim() && { first: was.first! } };
  return Object.keys(kept).length > 0 ? kept : null;
};
/** What is being begun waits under a name of its own, `going:<id> <form>`, for the PC's answer: a phone may throw the page away before it comes. Then its folder and message stand before what was written there since. */
for (const [name, was] of [...written]) {
  const form = /^going:\S+ ([^]*)$/.exec(name)?.[1], since = form === undefined ? undefined : written.get(form);
  if (form === undefined) continue;
  written.delete(name);
  write(form, { ...joined(keptOf(was) ?? {}, since), began: since?.began || name });
}
/** What a PC is being asked for now. */
const asking = new Set<string>();
/** Also what is on its way with work that is being begun: it does not come back when the PC refuses that. */
function throwAway(form: string): void {
  for (const name of [...written.keys()]) if (name.startsWith("going:") && name.endsWith(` ${form}`)) write(name, null);
  write(form, { folder: undefined, name: "", first: "" });
}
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
  const last = useRef({ at: props.at, times: 0, open: false });
  if (open) last.current = { at: props.at, times: last.current.times + Number(!last.current.open), open };
  else last.current.open = false;
  const { at, times } = last.current, form = `${times}|${at["pc"] ?? ""}|${at["workspace"] ?? ""}|${at["for"] ?? ""}`;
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
      <Held of={form} as="screen"><Beginning key={form} {...props} {...{ at, open, setBusy, setTitle }} /></Held>
    </OverDialog>
  );
}

interface Around { /** It has not been left. */ open: boolean; setBusy: (busy: boolean) => void }

/** The PC and the workspace that the address names, or somebody chooses. */
function Beginning({ pcs, at, outbox, open, setBusy, setTitle }: ScreenProps & Around & { setTitle: (title: string) => void }) {
  const [address, setAddress] = useState(at["pc"] || at["workspace"] !== undefined ? at["pc"]! : null);
  // nothing starts for a device that may only watch
  const may = ownOf(pcs).watch ? [] : pcs.filter(({ watch }) => !watch), shown = shownOf(may), pc = may.find((one) => one.address === address), workspace = pc && workspacesOf(pc).find(({ id }) => id === at["workspace"]);
  const named = at["workspace"] === undefined || workspace, [picked, pick] = useState<Making>(null), earlier = at["for"] === "earlier";
  // of a workspace the address says it, so that its menu leads from one to the other
  const tree = at["workspace"] === undefined ? picked : at["for"] === "worktree" ? "make" : at["for"] === "worktrees" ? "open" : null;
  const setTree = (tree: Making): void => { if (at["workspace"] === undefined || !pc) pick(tree); else go(`${linkToNew(pc, at["workspace"])}${tree ? tree === "make" ? "/worktree" : "/worktrees" : ""}`, true); };
  // where nobody chose it is the one this address is of, or else the first one, and stays that one: when it is gone somebody has to choose
  const there = shown.filter((one) => !isSaid(one)), first = there.find((one) => isOwn(one.address)) ?? there[0] ?? shown[0];
  if (address === null && first) setAddress(first.address);
  // as today's say it: a new tab is in its workspace, and all else is on a PC too
  const title = !workspace ? WORDS.newWorkspace : tree ? treeWords[tree === "make" ? "makeIn" : "openIn"](workspace.name) : earlier ? WORDS.earlierIn(workspace.name) : WORDS.newIn(workspace.name), on = [title, ...(!workspace || tree || earlier) && pc?.name ? [pc.name] : []].join(" · ");
  useLayoutEffect(() => setTitle(on), [on]);
  // one that is off, or whose Ovis is too old for this, is not offered, but whoever had chosen it keeps what they wrote
  const offered = may.filter((one) => one === pc || (shown.includes(one) && !isSaid(one)));
  // the only one there is needs no name, but one that stands in for a PC that is off or hidden does
  const choice = at["workspace"] === undefined && offered.length > 0 && (!pc || may.length > 1) && <Field label={WORDS.pc}><div className="flex flex-wrap gap-2" role="group" aria-label={WORDS.pc}>
    {offered.map((one) => <button key={one.address} type="button" aria-pressed={one === pc} className={`${CHOICE} rounded-md`} onClick={() => setAddress(one.address)}>{one.name || one.address}</button>)}
  </div></Field>;
  // its folders are known once it has told them
  if (pc && pc.seen !== null && named) return <Form key={pc.address} pcs={pcs} pc={pc} own={ownOf(pcs)} {...{ workspace, earlier, tree, setTree, outbox, open, setBusy }}>{choice}</Form>;
  return <div className="px-5 pt-2 pb-6">{choice && pcs[0]!.seen !== null ? choice
    : <p className="p-4 text-center text-dim">{pcs[0]!.seen === null || pc?.seen === null ? t.connection.connecting : pc || may.length === pcs.length ? WORDS.goneWorkspace : t.onlyWatches}</p>}</div>;
}

const CHOICE = "flex min-h-8.5 max-w-full items-center gap-2 border border-line px-3 text-sm hover:bg-hover aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-strong touch:min-h-11";
const BUTTON = "h-8.5 flex-none rounded-md px-3 text-sm font-medium disabled:opacity-50 touch:h-11 sheet:h-11";

const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => <section className="flex min-w-0 flex-col gap-1"><h2 className="text-xs font-medium text-dim">{label}</h2>{children}{hint && <p className="text-xs text-dim">{hint}</p>}</section>;
/** Two fields that go together beside each other, where there is room. */
const PAIR = "grid grid-cols-2 gap-3 *:only:col-span-full sheet:grid-cols-1";

function Form({ pcs, pc, own, workspace, earlier, tree: wants, setTree, outbox, open, setBusy, children }: Around & { outbox: Outbox; tree: Making; setTree: (tree: Making) => void; pcs: readonly PcView[]; pc: PcView; own: PcView; workspace: Workspace | undefined; /** Somebody came for a conversation there was before. */ earlier: boolean; children: ReactNode }) {
  const known = recent(pc);
  const /* herdr gives the number of a workspace again */ begun = `${pc.address}|${workspace?.id ?? ""}|${workspace?.name ?? ""}`, usual = workspace ? workFolder(pc, workspace) : known[0] ?? "~", [folder, pickFolder] = useState(() => (workspace?.folder === undefined && written.get(begun)?.folder) || usual), [browsing, setBrowsing] = useState(false), [every, showEvery] = useState(false), [pressed, setPressed] = useState(false), [meant, setMeant] = useState<string | null>(null);
  // work begun now would begin beside the folder somebody just gives a name
  const [naming, setNaming] = useState<Naming>(null), making = useRef<AbortController>(null);
  /** Whoever goes elsewhere meanwhile, or thinks better of it, is not led into it. */
  const unname = (then: (naming: Naming) => Naming): void => { making.current?.abort(); setNaming(then); };
  const { agents = null } = useAnswer<Agents>(pc, "/v1/agents") ?? {}, [planned, setPlanned] = useState(() => draftOf(begun) ?? newTree()), [picked, pickAgent] = useState(() => planned.agent ?? recall(AGENT) ?? recall(AGENT_BEFORE) ?? "");
  const [name, setName] = useState(() => written.get(begun)?.name ?? ""), [may, setMay] = useState<{ agent: string; permission: string } | null>(null);
  const [first, setFirst] = useState(() => written.get(begun)?.first ?? ""), [how, setHow] = useState<{ agent: string; model?: string; effort?: string }>({ agent: "" });
  // the one that was started last may not be on this PC, and then it is a plain terminal, as in today's Ovis; null until that is known
  const agent = picked === "" ? "" : agents === null ? null : agents.some(({ id }) => id === picked) ? picked : "";
  // `maybe`: what nobody answered for. It is begun once more only as it was, and by somebody who was told
  const [state, setState] = useState<{ sending?: true; pane?: string; /** Not every PC tells at once that an agent runs there. */ agent?: boolean; failed?: string; maybe?: Change }>({});
  /** What was begun here before may have been: whoever begins now is told so first, also in a form that was opened anew. */
  const unsure = useSyncExternalStore(hear, () => !!written.get(begun)?.began);
  const { pane: made = null, failed } = state, starting = state.sending || (made !== null && isOn(pc)), stands = made !== null && paneOf(pc, made) !== undefined;
  useSyncExternalStore(subscribeSettings, settingsVersion);
  // that of the last work in this folder, until somebody chose here
  const groups = groupsNow(), [grouped, setGrouped] = useState<string | null>(), group = !groups ? null : grouped === undefined ? groupIn(pc.address, folder, groups.names) : groups.names.find((name) => name === grouped) ?? null;
  const live = pc.connection === "live", choose = <T,>(before: T, pick: (value: T) => void) => (value: T): void => { pick(value); if (value !== before) setState({}); }, setFolder = choose(folder, (one: string) => { pickFolder(one); write(begun, { folder: one === usual ? undefined : one }); setPressed(false); setMeant(null); }), setPicked = choose<string | null>(agent, (agent) => { pickAgent(agent ?? ""); plan({ ...planned, agent: agent ?? undefined }); });
  /** What an agent is started with: as in the settings, but for what was chosen here, and only what this PC knows of it. */
  const kept = startsWith(agent ?? "", pcOf(own)?.settings, pcOf(pc)?.settings), one = agents?.find(({ id }) => id === agent);
  const permits = (id: string | null, permission: string): Pick<Start, "permission"> => agents?.find((one) => one.id === id)?.permissions?.includes(permission) ? { permission } : {};
  const allowed = permits(agent, may?.agent === agent ? may!.permission : kept.permission);
  // a conversation that is gone on with keeps its own, unless somebody chose here what it may do
  const chosen: { model?: string; effort?: string } = how.agent === agent ? how : {}, wish = { model: chosen.model ?? kept.model, effort: chosen.effort ?? kept.effort };
  const named = LaunchModel.safeParse(wish.model).success ? wish.model : undefined, listed = useAnswer<Models>(pc, one?.models ? `/v1/agents/${encodeURIComponent(one.id)}/models` : null)?.models, model = listed?.find(({ id }) => id === named);
  // of a model that nobody lists, as an alias, it is not known which it has
  const efforts = one?.efforts?.filter((effort) => !model || model.efforts.includes(effort)) ?? [];
  const runs = { ...named !== undefined && { model: named }, ...efforts.includes(wish.effort) && { effort: wish.effort } }, hears = one?.first === true, long = hears && first.trimEnd().length > MOST;
  const setRuns = (now: { model?: string; effort?: string }): void => { setHow({ agent: agent!, ...chosen, ...now }); setState({}); };
  // nor is it begun as the settings said before, where somebody chose otherwise in them since
  const asked = state.maybe && "start" in state.maybe ? state.maybe.start : undefined, now: Partial<Start> = { ...allowed, ...runs };
  const maybe = !asked || asked.resume !== undefined || (["permission", "model", "effort"] as const).every((name) => asked[name] === now[name]) ? state.maybe : undefined;
  // the terminal is shown as soon as the PC tells of it, but not to somebody who has left: they find it in the list
  useEffect(() => {
    if (!open || !stands) return;
    if (state.agent) beginsIn(pc.address, made!);
    go(linkTo(pc, made!, state.agent ? agentsFace() : undefined), true, false, undefined, true);
  });
  // whoever waits for the answer sees it, as in today's Ovis: only Back leads away before
  useLayoutEffect(() => { setBusy(starting); return () => setBusy(false); }, [starting]);
  // one that ended at once is never told of
  useEffect(() => {
    if (made === null || stands || !live) return;
    const timer = setTimeout(() => setState({ failed: t.startedAndGone }), 10_000);
    return () => clearTimeout(timer);
  }, [made, stands, live]);

  // worktrees are made from a workspace on the main checkout: the one this is about, or one that is open in the folder
  const from = (workspace ? [workspace] : workspacesOf(pc).filter((one) => meant === null ? workFolder(pc, one) === folder : one.id === meant)).find(({ worktrees }) => worktrees === "starts");
  // it stays that one while its shell goes elsewhere
  if (wants && from && meant !== from.id) setMeant(from.id);
  // no form turns into another one by itself: Enter would begin something else than was meant
  const tree = workspace || from || meant !== null ? wants : null;
  const plan = (tree: Tree): void => { keepDraft(begun, tree); setPlanned(tree); };
  // terminals that are in no workspace have no folder in common, but a worktree has its own
  const asks = workspace?.folder === undefined && !(workspace && tree), unmade = asks && naming !== null && naming.name.trim() !== "";
  const start = async (asked: Change): Promise<void> => {
    // the same again is another start: its first message is another one, or nobody would hear that it went
    const change: Change = asked === maybe && "start" in asked && asked.start?.first ? { ...asked, start: { ...asked.start, first: { ...asked.start.first, request: uuid() } } } : asked;
    unname(() => null);
    setState({ sending: true });
    const gone = groups ? goneIn(pcs) : [];
    // what may have been started once may be so still, whatever comes of this
    const again = asked === maybe ? { maybe } : {}, wanted = resumed(change), path = talksIn(folder);
    // it may be open by now, where another device went on with it or an agent changed to it
    const talks = wanted && path ? await get<Conversations>(pc, path).catch(() => null) : { conversations: [] };
    if (!talks) return setState({ failed: t.connection.lost, ...again });
    const open = talks.conversations.find((one) => one.pane !== null && keyOf(one) === wanted);
    // what may have begun is no draft any more, for whoever comes back meanwhile either
    const wrote = written.get(begun);
    write(begun, null);
    if (open && wrote?.first?.trim()) write(begun, { first: wrote.first });
    if (open) return setState({ pane: open.pane! });
    const saved = keptOf(wrote), began = uuid(), going = saved && `going:${began} ${begun}`;
    write(begun, { began });
    if (going) write(going, saved);
    asking.add(began);
    const outcome = await ask(pc.address, change);
    asking.delete(began);
    // the folder and the words of a message are not lost where nobody can say what became of it. A refusal says nothing of the one before, which may stand all the same
    if ("unsure" in outcome) write(begun, { began });
    else if (written.get(begun)?.began === began) write(begun, { began: "failed" in outcome || asking.has(wrote?.began ?? "") ? wrote?.began : undefined });
    // nor do words come back that somebody threw away meanwhile
    if (!("pane" in outcome) && !(going && !written.has(going))) write(begun, joined(("failed" in outcome ? wrote && { ...wrote, began: undefined } : saved) ?? {}, written.get(begun)));
    if ("pane" in outcome && asks && "folder" in change && change.folder) rememberFolder(pc, change.folder);
    if ("pane" in outcome && outcome.pane && groups && change.do !== "open_worktree") {
      keepGroup(pc.address, folder, group);
      // also into none: its id may have been that of another one before
      void assign(gone, own, pc, { id: outcome.pane }, group);
    }
    // it was started with that: this is where one sees it, until it is in the record, and gets it back where that could not be
    const told = "start" in change ? change.start?.first : undefined;
    // words that nobody was told wait here, where another beginning took the place of theirs
    if ("pane" in outcome && !told && wrote?.first?.trim()) write(begun, joined({ first: wrote.first }, written.get(begun)));
    const sent = "pane" in outcome && outcome.pane && told ? outbox.send(pc.address, outcome.pane, { kind: "message", text: told.text, files: [], conversation: null, after: null, begun: true }, told.request) : null;
    if (going) { if (sent) void sent.finally(() => write(going, null)); else write(going, null); }
    // but for what was written since, by somebody who came back meanwhile
    const kept = "pane" in outcome && draftOf(begun);
    if (kept) { if (change.do !== "new_worktree") keepDraft(begun, { ...kept, agent: undefined }); else if (kept.branch.trim() === change.branch) keepDraft(begun, null); }
    setState("unsure" in outcome ? { maybe: change } : "failed" in outcome ? { failed: treeWords.whyNot[outcome.code ?? ""] ?? outcome.failed, ...again } : { pane: outcome.pane ?? "", agent: "start" in change && change.start !== undefined });
  };
  const begin = (chosen: Start | undefined): void => void start({ ...from && tree ? { do: "new_worktree", workspace: from.id, branch: planned.branch.trim(), ...planned.base.trim() && { base: planned.base.trim() } } : workspace ? { do: "new_tab", workspace: workspace.id, ...folder ? { folder } : {} } : { do: "new_workspace", folder }, ...(tree ? treeName(planned) : name).trim() ? { name: (tree ? treeName(planned) : name).trim() } : {}, ...chosen ? { start: chosen } : {} });

  /** Whether it is a worktree, and which: all in one line. */
  const where = (from ?? tree) && !earlier && <div className="flex gap-0.5 rounded-md border border-hair bg-track p-0.5 shadow-sunk" role="group" aria-label={treeWords.worktree}>
    {([[null, workspace ? t.newTab : WORDS.newWorkspace], ["make", treeWords.make], ["open", treeWords.open]] as const).map(([how, label]) => <button key={label} type="button" aria-pressed={tree === how} className="min-h-7 min-w-0 flex-auto truncate rounded-sm px-2 text-sm font-medium text-dim hover:text-text aria-pressed:bg-tab aria-pressed:text-strong aria-pressed:shadow-thumb touch:min-h-10" onClick={() => { if (tree === how) return; setPressed(true); setMeant(null); setState({}); setTree(how); }}>{label}</button>)}
  </div>;
  const who = <Field label={WORDS.agent} {...one && !one.models && Object.keys(runs).length > 0 && { hint: WORDS.startsWith([runs.model, runs.effort].filter(Boolean).join(" · ")) }}>
    <AgentChoice label={WORDS.agent} plain={WORDS.onlyTerminal} waits={WORDS.lookingForAgents} agents={agents} value={agent} className={FIELD} onChange={setPicked} />
  </Field>;

  return (
    <form className="flex min-h-0 flex-auto flex-col" onSubmit={(event) => {
      event.preventDefault();
      // one that is there is opened from its row, and not with Enter in the field of the folder
      if (tree === "open" || (tree && !from)) return;
      if (maybe) return void start(maybe);
      remember(AGENT, agent!);
      begin(agent ? { agent, ...allowed, ...runs, ...hears && first.trim() && { first: { request: uuid(), text: first.trimEnd() } } } : undefined);
    }}>
      <div className="min-h-0 flex-auto overflow-y-auto overscroll-contain px-5 pb-4 sheet:pb-5">
        <fieldset disabled={starting} className="flex min-w-0 flex-col gap-3.5 pt-0.5">
          {children}
          {workspace && where}
          {!tree && !earlier && who}
          {asks ? <Field label={WORDS.folder}>
            <div className="flex gap-2">
              <input className={`${FIELD} font-mono`} value={folder} aria-label={WORDS.folder} required onChange={({ target }) => setFolder(target.value)} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} />
              <button type="button" className={`${CHOICE} flex-none rounded-md`} aria-pressed={browsing} onClick={() => { setBrowsing(!browsing); unname(() => null); }}><FolderOpen size={16} />{WORDS.browse}</button>
            </div>
            {browsing && <Browse {...{ pc, naming, setNaming, making, unname }} at={folder} onPick={setFolder} />}
          </Field> : !tree && !earlier && <Field label={WORDS.folder}><p className="flex min-h-8.5 items-center gap-2 rounded-md border border-dashed border-line-strong px-3 text-sm text-text" title={folder}><FolderOpen size={16} className="flex-none text-dim" /><span className="truncate text-left font-mono [direction:rtl]"><span dir="ltr">{folder}</span></span></p></Field>}
          {asks && !browsing && known.length > 1 && <Field label={WORDS.recentFolders}><ul className={`flex gap-2 ${every ? "flex-wrap" : ""}`} aria-label={WORDS.recentFolders}>{(every ? known : known.slice(0, FOLDERS)).map((one) => <li key={one} className="min-w-0"><button type="button" title={one} aria-pressed={one === folder} className={`${CHOICE} rounded-full sheet:px-2.5`} onClick={() => setFolder(one)}><FolderIcon size={14} className="flex-none text-dim sheet:hidden" /><span className="truncate">{nameOf(one)}</span></button></li>)}
            {!every && known.length > FOLDERS && <li className="flex-none"><button type="button" className={`${CHOICE} rounded-full text-dim`} aria-label={`${t.showMore} +${known.length - FOLDERS}`} title={t.showMore} onClick={() => showEvery(true)}>+{known.length - FOLDERS}</button></li>}</ul></Field>}
          {!workspace && where}
          {tree === "open" && from && <Trees key={from.id} pc={pc} workspace={from} onPick={(path) => void start({ do: "open_worktree", workspace: from.id, path })} />}
          {tree === "make" && <><TreeFields tree={planned} field={FIELD} first={workspace !== undefined || pressed} onChange={(tree) => { plan(tree); setState({}); }} />{who}</>}
          {!tree && !earlier && <Field label={workspace ? WORDS.tabName : WORDS.workspaceName}><input className={FIELD} value={name} maxLength={80} placeholder={workspace ? undefined : nameOf(folder)} aria-label={workspace ? WORDS.tabName : WORDS.workspaceName} onChange={({ target }) => { setName(target.value); write(begun, { name: target.value }); setState({}); }} autoComplete="off" /></Field>}
          {tree !== "open" && !earlier && <>
            {(groups || one?.permissions) && <div className={PAIR}>
              {groups && <Field label={WORDS.group} hint={WORDS.whereGrouped}>
                <select className={FIELD} aria-label={WORDS.group} value={group ?? ""} onChange={({ target }) => setGrouped(target.value || null)}>
                  <option value="">{t.noGroup}</option>{groups.names.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </Field>}
              {one?.permissions && <Field label={WORDS.permissions} hint={WORDS.once}>
                <select className={FIELD} aria-label={WORDS.permissions} value={allowed.permission ?? ""} onChange={({ target }) => { setMay({ agent: one.id, permission: target.value }); setState({}); }}>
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
            {hears && <Field label={WORDS.firstMessage}><textarea className={`${FIELD} field-sizing-content h-auto min-h-14.5 max-h-40 resize-none py-2 touch:h-auto sheet:h-auto`} rows={2} value={first} placeholder={WORDS.tellFirst} aria-label={WORDS.firstMessage} onChange={({ target }) => { setFirst(target.value); write(begun, { first: target.value }); setState({}); }} />{long && <p className="text-sm text-blocked" role="status">{chat.tooMuch(MOST)}</p>}</Field>}
          </>}
          {isOn(pc) && !tree && <Talks pc={pc} folder={folder} maybe={maybe} sought={earlier} onPick={({ agent, resume }) => begin({ agent: agent.id, resume, ...may?.agent === agent.id && permits(agent.id, may.permission) })} />}
        </fieldset>
      </div>
      <p className="flex-none px-5 pb-3 text-sm text-dim empty:hidden" role="status">{starting ? tree ? treeWords[tree === "make" ? "creating" : "opening"] : WORDS.starting : failed || unsure ? <span className="text-blocked">{failed ?? WORDS.maybeStarted}</span> : !isOn(pc) ? t.connection[pc.connection] : unmade ? WORDS.nameFirst : tree && !from && treeWords.notNow}</p>
      <footer className="flex flex-none justify-end gap-2 border-t border-hair bg-well px-5 py-3">
        <button type="button" className={`${BUTTON} hover:bg-hover`} disabled={starting} onClick={() => { throwAway(begun); keepDraft(begun, null); closeOver(); }}>{t.cancel}</button>
        {tree !== "open" && (!earlier || maybe) && <button type="submit" className={`${BUTTON} min-w-22 bg-primary text-on-primary`} disabled={starting || !live || long || /* its settings are not known yet */ own.connection === "connecting" || unmade || (!folder && asks) || agent === null || (tree === "make" && !(from && planned.branch.trim()))}>{maybe ? WORDS.startAnyway : tree ? treeWords.create : WORDS.start}</button>}
      </footer>
    </form>
  );
}

/** So many recent folders stand in one line. */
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
function Talks({ pc, folder, maybe, sought, onPick }: { pc: PcView; folder: string; sought: boolean; /** What may have been started already. */ maybe: Change | undefined; onPick: (earlier: Earlier) => void }) {
  const now = useNow(60_000), [all, setAll] = useState(sought);
  // where one is open changes with the panes
  const panes = [...pc.entities.values()].flatMap((one) => one.kind === "pane" ? [`${one.id} ${one.agent?.id}`] : []).join();
  const answer = useAnswer<Conversations>(pc, talksIn(folder), panes), found = answer?.conversations ?? [], some = found.length > 0, [open, setOpen] = useState(sought), list = useRef<HTMLUListElement>(null);
  // whoever opens them sees them, below however many fields
  useEffect(() => { if (open && !sought) list.current?.scrollIntoView({ block: "nearest" }); }, [open]);
  if (!some) return sought && <p className="text-sm text-dim" role="status">{answer ? t.nothingFound : WORDS.readingSessions}</p>;
  // in the form of a new tab they take one line until somebody wants them
  return <section className="flex min-w-0 flex-col gap-1">
    {sought ? <p className="text-xs text-dim">{WORDS.startedIn} <code className="wrap-anywhere">{folder}</code></p> : <h2><button type="button" className={`${ROW} -mx-2 w-auto! px-2 text-dim`} aria-expanded={open} onClick={() => setOpen(!open)}><History size={16} className="flex-none" />{WORDS.goOnWith}{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button></h2>}
    {open && <ul ref={list} className="flex flex-col rounded-md border border-line p-1">
    {(all ? found : found.slice(0, 6)).map((one) => {
      const inside = <><Mark agent={one.agent} tint="text-text" /><span className="min-w-0 flex-1 truncate">{one.title}</span><small className="flex-none text-xs text-dim">{one.pane === null ? age(now - one.at) : WORDS.openNow}</small>{one.pane === null ? <History size={14} className="flex-none text-dim" /> : <ExternalLink size={14} className="flex-none text-dim" />}</>;
      return <li key={keyOf(one)}>{one.pane === null ? <button type="button" className={`${ROW} pl-2 disabled:opacity-50`} disabled={pc.connection !== "live" || (maybe && keyOf(one) === resumed(maybe))} onClick={() => onPick(one)}>{inside}</button> : <a className={`${ROW} pl-2`} href={linkTo(pc, one.pane)} data-replace>{inside}</a>}</li>;
    })}
    {!all && found.length > 6 && <li><button type="button" className={`${ROW} pl-2 text-dim`} onClick={() => setAll(true)}>{t.showMore} +{found.length - 6}</button></li>}
  </ul>}</section>;
}

/** The name of a folder that is to be made, while it is written and until it is there. */
type Naming = { name: string; making?: true; why?: string } | null;

/** The folders in a folder: a tap goes into one, which is then the one that is meant. A new one is made in it. Of a path that leads nowhere yet they are those that go on as its last part begins. */
function Browse({ pc, at, naming, setNaming, making, unname, onPick }: { pc: PcView; at: string; naming: Naming; setNaming: (naming: Naming) => void; making: RefObject<AbortController | null>; unname: (then: (naming: Naming) => Naming) => void; onPick: (folder: string) => void }) {
  const [{ of, folder, part }, setFolder] = useState<{ of: string; folder: Folder | null; part: string }>({ of: at, folder: null, part: "" }), [why, setWhy] = useState<string | null>(null), live = pc.connection === "live";
  const [hidden, setHidden] = useState(false), [may, setMay] = useState(false);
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
        setWhy(opened.kind === "folder" ? null : opened.kind === "none" ? opened.why : "failed");
        if (opened.kind === "folder") { setFolder({ of: at, folder: opened.folder, part }); setMay(opened.takes); }
        if (opened.kind !== "folder" || !opened.takes) unname(() => null);
      }, () => { if (!stop.signal.aborted) setWhy("connection"); });
    }, folder ? 200 : 0);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [pc.address, at, live, pc.brief]);
  // a name on Linux may hold a `\`
  const windows = folder !== null && /^(?:[a-z]:|\\\\)/i.test(folder.path), slash = windows ? "\\" : "/";
  const into = (name: string): string => `${folder!.path.replace(windows ? /[\\/]$/ : /\/$/, "")}${slash}${name}`;
  // out of one that cannot be read too
  const above = part && !why ? folder!.path : folder && (windows ? /^(.*[\\/])[^\\/]+[\\/]?$/ : /^(.*\/)[^/]+\/?$/).exec(why ? at : folder.path)?.[1];
  /** A Mac has the names of its files in parts. */
  const plain = (name: string): string => name.normalize("NFC").toLowerCase(), sought = plain(part), all = folder?.entries.filter(({ folder, name }) => folder && (hidden || part.startsWith(".") || !name.startsWith(".")) && plain(name).includes(sought)) ?? [];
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
  return <fieldset disabled={of !== at && !why} className="flex max-h-72 min-w-0 flex-col rounded-md border border-line p-1">
    {folder && <div className="flex flex-none items-center">
      {above ? <button type="button" className={`${ROW} min-w-0 flex-1 pl-2 text-dim`} onClick={() => onPick(above.length > 1 && /[\\/]$/.test(above) && !/^[a-z]:\\$/i.test(above) ? above.slice(0, -1) : above)}><FolderIcon size={16} className="flex-none" />{files.folderAbove}</button> : <span className="flex-1" />}
      {!why && <><button type="button" className={`${TOOL} text-dim aria-pressed:text-accent`} aria-pressed={hidden} aria-label={files.showHidden} title={files.showHidden} onClick={() => setHidden(!hidden)}>{hidden ? <Eye size={16} /> : <EyeOff size={16} />}</button>
        {may && <button type="button" className={`${TOOL} text-dim`} aria-label={files.newFolder} title={files.newFolder} aria-expanded={naming !== null} onClick={() => unname(() => naming ? null : { name: "" })}><FolderPlus size={16} /></button>}</>}
    </div>}
    {naming && <div className="flex flex-none items-center gap-2 pl-2 text-dim"><FolderPlus size={16} className="flex-none" />
      <input autoFocus value={naming.name} readOnly={naming.making} aria-label={files.newFolder} placeholder={files.nameOfNew} maxLength={1000} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
        className="h-7 min-w-0 flex-1 rounded-sm border border-line-strong bg-input px-1.5 text-sm text-strong outline-none focus:border-accent touch:h-11 touch:text-field"
        onChange={({ target }) => setNaming({ name: target.value })} onKeyDown={(event) => {
          if (composes(event.nativeEvent)) return;
          // Enter begins no work here
          if (event.key === "Enter") { event.preventDefault(); void store(); }
          if (event.key === "Escape") { event.stopPropagation(); unname(() => null); }
        }} />
      {naming.name.trim() && <button type="button" className={`${TOOL} text-accent disabled:opacity-50`} disabled={naming.making} aria-label={files.make} title={files.make} onClick={() => void store()}><Check size={16} /></button>}
      <button type="button" className={TOOL} aria-label={t.cancel} title={t.cancel} onClick={() => unname(() => null)}><X size={16} /></button></div>}
    {naming?.why && <p role="alert" className="flex-none py-1 pl-8 text-sm text-blocked">{files.noFile[naming.why as keyof typeof files.noFile] ?? files.notMade}</p>}
    <div className="min-h-0 overflow-y-auto overscroll-contain">
      {why && <p className="p-2 text-sm text-dim" role="status">{files.noFile[why as keyof typeof files.noFile] ?? files.noFile.failed}</p>}
      {!why && shown.map(({ name }) => <button key={name} type="button" className={`${ROW} pl-2`} onClick={() => onPick(into(name))}><FolderIcon size={16} className="flex-none text-dim" /><span className="truncate">{name}</span></button>)}
      {!why && folder && shown.length === 0 && <p className="p-2 text-sm text-dim">{part ? WORDS.noneSo(part) : WORDS.noFolders}</p>}
      {!why && folder?.cut && <p className="p-2 text-sm text-dim">{files.andMore}</p>}
    </div>
  </fieldset>;
}
