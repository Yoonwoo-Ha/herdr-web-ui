import { join, normalize } from "node:path";
import { FIRST } from "../../../packages/wire/first.ts";
import { pickSharedSettings, preferencesConflict, projectNextSettings, UPDATE_HEADER } from "../../../packages/wire/preferences.ts";
import type { MovePlanResponse } from "../../../packages/wire/runtime-move.ts";
import { statuslineRefusal, type AgentCatalogResponse, type AgentModelsResponse, type AgentSkillsChange, type AgentSkillsResponse, type AgentTabStarted, type IntegrationsResponse, type RuntimeHealth, type RuntimeName, type StatuslineState } from "../../../packages/wire/settings-agents.ts";
import type { Counts, Updates } from "../../../packages/wire/updates.ts";
import type { Hub, UsageAccount, UsageReport } from "../../../packages/wire/usage.ts";
import { panesIn } from "../../../packages/wire/shape.ts";
import { FILMS, PAGE_HOST, pageHeaders } from "../../../packages/wire/page.ts";
import { Find, type Found, type Lined, Lines } from "../../../packages/wire/old-lines.ts";
import { Again, type Agents, type AgentUpdate, type AgentUpdates, type AlertKey, Answer, ChatKey, type AsideAnswer, type AsideQuestion, type Awake, type Begun, type Branches, Change, type Cuts, type Changed, type Changes, type Chat, type ChromeBegun, ChromeChange, type ChromeComputers, type ChromeOffer, type Commands, type Conversations, type Counting, type Detail, type Entity, type Entry, type Event, type Failure, type Finds, type Folder, type HeldPages, isSaid, keyOf, Late, LockChange, Later, limitIn, type Load, Look, Message, type ModelChange, type Models, Mute, type NamedFiles, type Notices, type Pane, type Pc, type Pin, type Piece, PinChange, type Question, type Receipt, RunAgentUpdate, type Runs, type Shape, type Tab, TakeBack, type Task, Told, type Work, type Workspace, type Worktrees, type Writing, type Viewing as OfView } from "../../../packages/wire/v1.ts";
import { type Browsing, ScriptedBrowser } from "./browser.ts";
import { ScriptedTerminal, type Viewing } from "./terminal.ts";
import { accessOf, createDevicesState, handleDevicesApi } from "./server-devices.ts";

/** A path on a scripted PC, including when the PC itself runs in a browser. */
function fileAt(folder: string, path: string): string {
  const parts: string[] = [];
  for (const name of (path.startsWith("/") ? path : `${folder}/${path}`).split("/")) {
    if (name === "..") parts.pop();
    else if (name && name !== ".") parts.push(name);
  }
  return "/" + parts.join("/");
}

const without = (shape: Shape, pane: string): Shape | null => {
  if ("pane" in shape) return shape.pane === pane ? null : shape;
  const first = without(shape.first, pane), second = without(shape.second, pane);
  return first && second ? { ...shape, first, second } : first ?? second;
};

/** As apps/host/routes/client-connection-log.ts takes it. */
interface Loss { client_id: string; target: string; events: { at: number; kind: string; visibility: string; online: boolean; elapsed_ms: number }[] }

/** One PC as the client meets it over /v1, whose every word is written by a test: what it shows, what it answers, and when it is off. */
export class ScriptedPc {
  readonly entities = new Map<string, Entity>();
  /** By pane, the conversation, oldest first. */
  readonly chats = new Map<string, Entry[]>();
  readonly details = new Map<string, Detail>();
  readonly #terminals = new Map<string, ScriptedTerminal>();
  readonly #browsers = new Map<string, ScriptedBrowser>();
  /** What its web pages are that a person has though their panes are gone (`Pc.pages`). */
  held: HeldPages["pages"] = [];
  /** The computers that may have a person's own Chrome, and what was asked of it. */
  computers: ChromeComputers["computers"] = [];
  /** Which of theirs it can connect; undefined as an older one says none. */
  browsers: ChromeComputers["browsers"];
  /** One may come by itself, too, and this is what is offered to it. */
  offer: ChromeOffer | null = null;
  readonly chromed: ChromeChange[] = [];
  commands: Commands["commands"] = [];
  /** By pane, what goes on beside the answer, and how often somebody asked. */
  readonly work = new Map<string, Work>();
  worked = 0;
  /** How often the conversation of a helper was asked for, which `chats` has as `<pane>/<task>`. */
  helped = 0;
  /** What was asked beside a conversation, and what is answered to it, once `answering` is over. */
  readonly asides: AsideQuestion[] = [];
  aside: AsideAnswer = { failed: "failed" };
  answering: Promise<void> = Promise.resolve();
  /** The panes in whose queue messages wait. */
  readonly waits = new Set<string>();
  /** The panes in which a command for a new conversation waits: what is sent there is held on the PC. */
  readonly clears = new Set<string>();
  /** By pane, when its agent is told to go on after a limit, as somebody asked for; null where it does so by itself. */
  readonly later = new Map<string, number | null>();
  /** By pane, what its record tells to wait. */
  readonly #queued = new Map<string, Pick<Chat, "queue" | "now">>();
  /** Those of which no record is found: their terminal is the chat. */
  readonly unread = new Set<string>();
  /** Why that is. */
  why: Chat["why"] = "none";
  /** So many rows more their terminals have, under one that is wider than a phone. */
  rows = 0;
  /** By pane, what its program runs and offers. */
  readonly runs = new Map<string, Runs>();
  readonly models = new Map<string, Models>();
  /** A change of the model is done only after this. */
  changing: Promise<void> = Promise.resolve();
  /** By whole path, the texts on its disk. A path that begins nowhere is from the folder of its pane. */
  readonly files = new Map<string, string>();
  /** When a document was written, by its path; without any this PC tells no times, as an older one. */
  readonly written = new Map<string, number>();
  /** A deterministic in-memory tag for browser-side scripted file reads. */
  readonly #versions = new Map<string, { text: string; tag: number }>();
  #version(path: string, text: string): number {
    const last = this.#versions.get(path);
    if (last?.text === text) return last.tag;
    const tag = (last?.tag ?? 0) + 1;
    this.#versions.set(path, { text, tag });
    return tag;
  }
  /** By whole path, a page with what stands beside it put into it. */
  readonly drawn = new Map<string, string>();
  /** The addresses it was asked for, whoever did. */
  readonly came: string[] = [];
  /** By their path, how often it sent a file or a folder, and how often it said of one that it is the same. */
  readonly sent = new Map<string, number>();
  same = 0;
  /** Whether a question for a file gets no answer. */
  unanswered: ((asked: URLSearchParams) => boolean) | null = null;
  /** By entry and number, `e1/0`, a PNG in base64. */
  readonly pictures = new Map<string, string>();
  /** A save is answered only after this. */
  saving: Promise<void> = Promise.resolve();
  /** What is in a file goes out no sooner than this. */
  reading: Promise<void> = Promise.resolve();
  /** The same for a new file or folder, and how many were asked for. */
  making: Promise<void> = Promise.resolve();
  /** Folders in which it makes nothing. */
  readonly locked = new Set<string>();
  made = 0;
  changes: Changes | null = null;
  /** By `staged`, or `commits` and the first of them. Without one it is an older PC, which answers with `changes`. */
  readonly compared = new Map<string, Changes>();
  /** Those that can be compared with; an older PC tells none. */
  branches: string[] | null = null;
  agents: Agents["agents"] = [];
  /** What each of those offers before it is started. */
  readonly offers = new Map<string, Models>();
  /** By folder, the earlier conversations. */
  readonly earlier = new Map<string, Conversations["conversations"]>();
  /** Where something else runs by now, so that no agent is started there again. */
  readonly busy = new Set<string>();
  /** Why nothing new can be opened. */
  refuses: string | null = null;
  /** And the code of that. */
  because = "not_done";
  /** The worktrees of its repository, and the workspaces on one that has changes in it. */
  trees: Worktrees["worktrees"] = [];
  /** Those inside the folder of a workspace that is in none. */
  repositories: NonNullable<Worktrees["repositories"]> = [];
  /** Shared settings served at /api/preferences, and telemetry / version for the Settings screen. */
  preferences: Record<string, unknown> = {};
  preferencesRev = 0;
  /** What herdr's config.toml there binds behind its prefix (resolveHerdrKeys of packages/protocol/herdr-keys.ts); null for an Ovis from before it told of that. */
  herdrKeys: { prefix: string; prefixes: string[]; bindings: Record<string, string[]> } | null = null;
  preferencesFail = false;
  /** Panes that it knows to be locked, though its list has not told of it. */
  readonly guards = new Set<string>();
  /** Its list tells of a new lock only once the way puts it there. */
  locksLate = false;
  /** What it was asked to lock, and to let go of. */
  readonly lockings: LockChange[] = [];
  preferences403 = false;
  readonly preferencesPut: Record<string, unknown>[] = [];
  readonly preferencesPuts: { settings: Record<string, unknown>; expected_revision?: number | undefined }[] = [];
  readonly alertPuts: unknown[] = [];
  telemetryEnabled = true;
  readonly telemetryReadings: unknown[] = [];
  appVersion = "0.5.19";
  /** It is updated by whoever started it, and names its version nowhere but in its health. */
  unmanaged = false;
  /** What it says of its releases beside that, why it does none of it, and what it was asked. */
  releases: Partial<Updates> = {};
  updateRefusal: { code: string; message: string } | null = null;
  readonly updateAsks: { path: string; body: unknown }[] = [];
  countsBlocked = false;
  /** What else than its runtime goes out. */
  countsSent: unknown = undefined;
  /** What it counts is not read, though it takes a change. */
  countsUnread = false;
  /** The herdr of this PC as the host tells of it; null where it cannot be updated from here. */
  herdrUpdate: { phase: "idle" | "updating" | "error"; output: string | null; finished_at?: string } | null = null;
  tailscale: "missing" | "stopped" | "running" = "running";
  /** The PC as its system calls it; the address that Tailscale has for it, or the command that would give it one, and why it refuses that. */
  platform = "linux";
  servingUrl: string | null = null;
  serveCommand: string | null = null;
  serveRefusal: { code: string; operator?: true } | null = null;
  /** What was asked of Tailscale. */
  readonly tailscaleAsks: string[] = [];
  /** Host-typed settings page answers and refusals for Agents, Models, Usage and Runtime. */
  catalog: AgentCatalogResponse | null = null;
  catalogFail = false;
  catalogRechecks = 0;
  /** Which agents were asked for, and why none can be installed. Each runs in a terminal of its own, and is there once a way says so (`catalog`). */
  readonly installs: string[] = [];
  installRefusal: { code: string; message: string } | null = null;
  /** So many are begun, and what stands before this PC loses the answer. */
  installsLost = 0;
  /** The addresses that an alert was sent to try them, and what came of it where that is not 204. */
  readonly alertsTried: string[] = [];
  alertTryFails: { status: number; code: string } | null = null;
  /** By what somebody writes as the address of a repository, an issue or a pull request, what is there; and what was cloned, once `cloning` is over, unless `noClone` says why not. */
  readonly gits = new Map<string, Record<string, unknown>>();
  readonly gitsAsked: string[] = [];
  readonly cloned: unknown[] = [];
  cloning: Promise<void> = Promise.resolve();
  noClone: string | null = null;
  /** There is no git on it. */
  noGit = false;
  /** What the routes of today's screens answer about its pull requests, by route and number, and by the job of a log; and what was asked. */
  readonly pulls = new Map<string, unknown>();
  readonly pullsAsked: string[] = [];
  /** How a pull request stands is told as it was asked for, but not before this. */
  pullWaits: Promise<void> = Promise.resolve();
  /** The end of a log is not told before this. */
  logWaits: Promise<void> = Promise.resolve();
  /** What it was asked to merge, when that is done, and why it is not. */
  readonly merged: unknown[] = [];
  merging: Promise<void> = Promise.resolve();
  noMerge: { code: string; message: string } | null = null;
  integrations: IntegrationsResponse = { integrations: [] };
  /** 404 is what a PC says whose runtime has none of them. */
  integrationsFail: boolean | 404 = false;
  skills: AgentSkillsResponse = { app_version: "0.5.19", removed: false, outdated: false, skills: [] };
  skillsFail = false;
  readonly skillsActions: AgentSkillsChange["action"][] = [];
  readonly agentModels = new Map<string, AgentModelsResponse | "not_installed" | "signed_out" | "fails">();
  statusline: StatuslineState = { supported: false, installed: false };
  statuslineFail = false;
  runtimeHealth: RuntimeHealth | null = null;
  /** Whether it can go to herdr-core with its terminals. Until it knows it answers 503, and null is a PC that knows of no such thing. */
  runtimeMove: MovePlanResponse | "fails" | null = null;
  /** What was asked of the move to herdr-core, and what comes of it: an answer, or the reason why not. */
  readonly moveAsked: [what: string, body: unknown][] = [];
  onMove: (what: string, body: unknown) => object | string | undefined = () => undefined;
  moveAsks = 0;
  /** What it says of the move comes only after this. */
  moveWaits: Promise<void> | null = null;
  runtimeSwitchRefusal: { status: number; code: string; message: string } | null = null;
  readonly runtimeSwitches: RuntimeName[] = [];
  readonly dev = createDevicesState();
  readonly dirty = new Set<string>();
  readonly patches = new Map<string, string>();
  /** null: it knows no way to stay awake. */
  awake: Awake | null = null;
  load: Load = { cpu: .124, cores: 64, memory: { used: 71 * 1024 ** 3, size: 184 * 1024 ** 3 }, waiting: [3.2, 4, 4.4], since: Date.now() - 5 * 24 * 60 * 60_000, disks: [{ path: "/", used: 1.62 * 1024 ** 4, size: 1.8 * 1024 ** 4 }] };
  /** So many entries a page of a chat has. */
  page = 50;
  /** Everything that was typed into a terminal, in order: one line for each time, so that twice shows. */
  readonly typed: string[] = [];
  readonly uploads: { name: string; size: number }[] = [];
  /** What a page went on without. */
  readonly late: Late[] = [];
  /** What is there of each file that comes in pieces, and whose turn it is to send it. `takes`: whether the piece that begins there arrives. */
  readonly #pieces = new Map<string, { bytes: Uint8Array<ArrayBuffer>; by: string; until: number }>();
  takes?: (at: number) => Promise<boolean>;
  /** The last of them. */
  #uploaded = new Uint8Array();
  get uploaded(): Buffer { return Buffer.from(this.#uploaded); }
  /** How often it was told that somebody looked at a pane. */
  looked = 0;
  /** What was asked of it that a device which may only watch is refused. */
  forbidden = 0;
  /** What pages told for the counts, and from how wide a window; and what it answers to that. */
  readonly told: (Told & { width: string | null })[] = [];
  counting: Counting = { untold: false, since: 1 };
  /** What pages told for its log of the times when they had lost it. */
  readonly losses: Loss[] = [];
  /** How often each request came. */
  readonly asked = new Map<string, number>();
  /** The device may only look. */
  watch = false;
  /** Off: every request ends without an answer. */
  off = false;
  /** It cannot read a chat now: how often it has said so, and null where it can. */
  chatsLost: number | null = null;
  /** The files of its page that it has no more, as after an update. */
  lacks: RegExp | null = null;
  /** It has them for the page that a browser opens next, from the moment that this is asked for: a walk hears of that page later than it asks for its parts. */
  lacksUntilOpened = false;
  /** The fonts somebody put on it for its devices, each by its family, and what was asked of them. */
  readonly fonts = new Map<string, Blob>();
  readonly fontsAsked: string[] = [];
  /** Those that were asked for, and those that come late, as also what changes the layout, the changed files and a Chrome of the person's own can: `hold` says until when. */
  readonly parts: string[] = [];
  readonly #late: [file: RegExp, until: Promise<void>][] = [];
  hold(file: RegExp): () => void {
    let give!: () => void;
    this.#late.push([file, new Promise((done) => { give = done; })]);
    return give;
  }
  async part(path: string): Promise<void> {
    this.parts.push(path);
    await this.#comes(path);
  }
  async #comes(path: string): Promise<void> { for (const [file, until] of this.#late) if (file.test(path)) await until; }
  /** POST agent-catalog/install as the host answers it (apps/host/panes/agent-catalog-install.ts). */
  async install(request: Request): Promise<Response> {
    if (this.watch) { this.forbidden += 1; return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 }); }
    const { agent } = await request.json() as { agent: string };
    this.installs.push(agent);
    await this.part("agent-catalog/install");
    if (this.installsLost > 0) { this.installsLost -= 1; return new Response(null, { status: 504 }); }
    if (this.installRefusal !== null) return Response.json({ error: this.installRefusal }, { status: 409 });
    return Response.json({ pane_id: "count", workspace_id: "blog", command: `install ${agent}`, shell: "posix" } satisfies AgentTabStarted);
  }
  /** Its Ovis is from before /v1. */
  old = false;
  /** Something before it, as a proxy, lets its page through and answers all that these screens ask with a page of its own. */
  isKeptBack = false;
  /** It hands out the page of the build before, which begins with a file of its own and is this one otherwise. */
  before = false;
  /** The connection ends in the middle of its page. */
  halfPage = false;
  /** How often it was asked to be updated from the PC the page came from. */
  updates = 0;
  /** Newer agent CLI versions offered by GET /v1/updates, and requests received. */
  agentUpdates: AgentUpdate[] = [];
  agentUpdatesStale = false;
  agentUpdatesFail = false;
  readonly agentUpdatesAsked: boolean[] = [];
  readonly agentUpdatesRun: string[] = [];
  onAgentUpdatesGet: ((fresh: boolean) => void | Promise<void>) | null = null;
  onAgentUpdate: ((agent: string) => void | Promise<void>) | null = null;
  /** Hung: nothing is answered or said, and nothing closes either. */
  hung = false;
  /** One more each time that the line falls silent: what stands by then says nothing more and does not close, and what is opened after it is served. */
  silences = 0;
  /** Its news does not begin yet, as over a slow line, and all else is answered. */
  silent = false;
  /** Its news comes over a request alone, as through a proxy that knows no WebSockets. */
  requests = false;
  /** Loses the next so many: the answer to one that types or opens something, after it was carried out, or the word that a pane was looked at. */
  loseNext = 0;
  /** So many stops end nothing. */
  goesOn = 0;
  /** Before every answer, and before another PC says what it has. */
  delayMs = 0;
  /** It tells which agents it has only once this is done. */
  agentsWait: Promise<void> | null = null;
  /** What the next answer or message comes to instead of being taken. */
  next: ((request: string) => Receipt) | null = null;
  /** What happens in the terminal when an answer or a message was typed. */
  onAnswer: (question: Question, answer: Answer) => void = (question) => { this.gone(keyOf(question)); };
  onMessage: (pane: string, message: Message) => void = () => {};
  /** By pane, what stands in the line of its terminal; and what a stop gives back. */
  readonly lines = new Map<string, string>();
  back: { request: string; text: string }[] = [];
  #put = { stop: "", line: "" };
  /** The commands that open a view of their own, and the panes where one is open. */
  opens = new Set<string>();
  readonly viewing = new Set<string>();
  /** Every change asked of its tabs, and what happens then: the pane it made. */
  readonly layouts: Change[] = [];
  /** What it was told of the PCs it keeps: which, and what was to be done with it. */
  readonly keeps: [pc: string, method: string, what: unknown][] = [];
  /** The number of each change that it was asked for. */
  readonly numbers: (string | undefined)[] = [];
  readonly #did = new Map<string, Response>();
  onChange: ((change: Change) => string | null | Promise<string | null>) | null = null;
  /** What it says of a close that nobody was asked about. */
  cuts: Cuts | null = null;

  /** What a person is told who wants the limits read again. */
  onRead: () => void = () => {};

  /** What it tells whoever uses it, and whether the push service refused its last alert to the device that asks. */
  notices: Notices = { devices: [] };
  refusedAlert: string | null = null;
  /** It cannot say whether that is so now. */
  alertsFail = false;
  /** So many times more it does not hear that somebody is there. */
  hereFails = 0;

  /** Why no sign-in begins. */
  signInRefusal: { code: string; message: string } | null = null;
  /** What the sign-in that somebody follows shows now, and all that was asked of it. */
  signIn = { url: null as string | null, user_code: null as string | null, wants_code: false, ended: false, succeeded: undefined as boolean | undefined, account: null as string | null };
  readonly signIns: string[] = [];

  /** What was looked for in the old lines of its terminals, and what the runtime finds. */
  readonly finds: Find[] = [];
  onFind: (find: Find) => Found = () => ({ total: 0, at: null, behind: 0 });
  /** What was asked of those lines for a mark, and what the runtime says. */
  readonly reached: Lines[] = [];
  onReach: (asked: Lines) => Lined = () => ({ behind: 0, above: 0 });

  #receipts = new Map<string, Receipt>();
  #readers = new Set<{ tell(event: Event): void; end(): void }>();
  #conversation = new Map<string, number>();
  /** By pane, what its agent writes, and who hears that; by the name of its stream, what each page looks at. */
  readonly #words = new Map<string, Pick<Writing, "conversation" | "after" | "text" | "compacts">>();
  readonly #hearers = new Map<string, Set<() => void>>();
  readonly #pages = new Map<string, (panes: Look["panes"]) => void>();
  /** The chats that the last page to say so had on its screen. */
  seen: string[] = [];

  put(...entities: Entity[]): void {
    for (const entity of entities) this.entities.set(keyOf(entity), entity);
    this.#tell({ type: "change", put: entities, gone: [] });
  }

  gone(...keys: string[]): void {
    for (const key of keys) this.entities.delete(key);
    this.#tell({ type: "change", put: [], gone: keys });
  }

  /** The program of a pane ends. Its tab goes with it, and its workspace, where nothing else is in them. */
  ends(pane: string): void {
    const all = [...this.entities.values()], pc = this.entities.get("pc") as Pc;
    const home = all.find((one): one is Workspace => one.kind === "workspace" && one.panes.includes(pane))!, tab = all.find((one): one is Tab => one.kind === "tab" && panesIn(one.shape).includes(pane))!;
    const shape = without(tab.shape, pane), last = home.panes.length === 1;
    const put = last ? [{ ...pc, workspaces: pc.workspaces.filter((id) => id !== home.id) }] : [{ ...home, panes: home.panes.filter((id) => id !== pane), tabs: home.tabs.filter((id) => shape || id !== tab.id) }, ...shape ? [{ ...tab, shape }] : []];
    const gone = [`pane:${pane}`, ...shape ? [] : [keyOf(tab)], ...last ? [keyOf(home)] : []];
    for (const entity of put) this.entities.set(keyOf(entity), entity);
    for (const key of gone) this.entities.delete(key);
    this.#tell({ type: "change", put, gone });
  }

  change(pane: string, change: Partial<Pane>): void { this.put({ ...this.entities.get(`pane:${pane}`) as Pane, ...change }); }

  /** The agent's record grows. An entry with a known id takes that one's place. */
  say(pane: string, ...entries: Entry[]): void {
    const chat = this.chats.get(pane) ?? [];
    for (const entry of entries) {
      const at = chat.findIndex(({ id }) => id === entry.id);
      if (at < 0) chat.push(entry); else chat[at] = entry;
    }
    this.chats.set(pane, chat);
    this.change(pane, { chat: `${this.#conversation.get(pane) ?? 0}.${chat.length}.${Math.random()}` });
  }

  /** Its agent writes this now, and the record does not have it yet; nothing where that has it. */
  writes(pane: string, text: string): void {
    this.#words.set(pane, { conversation: this.#conversationOf(pane), after: this.chats.get(pane)?.at(-1)?.id ?? null, text });
    for (const changed of this.#hearers.get(pane) ?? []) changed();
  }
  /** Its agent makes the conversation shorter now, or has done so. */
  compacts(pane: string, compacts: boolean): void {
    this.#words.set(pane, { conversation: null, after: null, text: "", compacts });
    for (const changed of this.#hearers.get(pane) ?? []) changed();
  }
  /** It does not know any more what its agent writes, as after a while in which nobody looked. */
  forgets(pane: string): void {
    this.#words.delete(pane);
    for (const changed of this.#hearers.get(pane) ?? []) changed();
  }
  /** Tells what the agent of a pane writes, at once and as it changes, until the function it answers is called. */
  #hears(pane: string, tell: (event: Writing) => void): () => void {
    let had = "";
    const say = (): void => {
      const { text, ...where } = this.#words.get(pane) ?? { conversation: null, after: null, text: "" }, keep = text.startsWith(had) ? had.length : 0;
      had = text;
      tell({ type: "writing", pane, ...where, keep, text: text.slice(keep) });
    }, all = this.#hearers.get(pane) ?? new Set();
    this.#hearers.set(pane, all.add(say));
    say();
    return () => { all.delete(say); };
  }

  /** What waits in the agent's own queue, the oldest first; `now`: it can be read at once. */
  queue(pane: string, queue: string[], now = false): void {
    this.#queued.set(pane, queue.length > 0 ? { queue, ...now && { now } } : {});
    this.change(pane, { chat: `${this.#conversation.get(pane) ?? 0}.queue.${Math.random()}` });
  }

  /** The pane goes on with another conversation, as after `/clear`. */
  another(pane: string, entries: Entry[]): void {
    this.#conversation.set(pane, (this.#conversation.get(pane) ?? 0) + 1);
    this.chats.set(pane, []);
    this.say(pane, ...entries);
  }

  terminal(pane: string): ScriptedTerminal {
    const terminal = this.#terminals.get(pane) ?? new ScriptedTerminal();
    this.#terminals.set(pane, terminal);
    return terminal;
  }

  /** The web page beside a pane, or one that a person has though its pane is gone. */
  browser(pane: string): ScriptedBrowser {
    const browser = this.#browsers.get(pane) ?? new ScriptedBrowser();
    this.#browsers.set(pane, browser);
    return browser;
  }

  /** Every open connection ends, as in a tunnel; `off` keeps new ones out. */
  cut(): void {
    for (const reader of [...this.#readers]) reader.end();
    for (const one of [...this.#terminals.values(), ...this.#browsers.values()]) one.cut();
  }

  async fetch(request: Request, path: string, query: URLSearchParams, behind: ReadonlyMap<string, ScriptedPc>): Promise<Response> {
    if (this.off) return new Response(null, { status: 502 });
    if (this.hung || (this.silent && path === "/v1/events")) return new Promise(() => {});
    if (path === "/v1/events") return this.events(query, behind);
    if (path === "/v1/look") {
      const { reader, panes } = Look.parse(await request.json());
      this.seen = panes.map(({ pc = "", pane }) => `${pc}|${pane}`);
      this.#pages.get(reader)?.(panes);
      return new Response(null, { status: this.#pages.has(reader) ? 204 : 404 });
    }
    if (path === "/v1/limits") { this.onRead(); return new Response(null, { status: 204 }); }
    if (path === "/v1/load") return Response.json(this.load);
    if (path === "/v1/awake") return this.awake ? Response.json(this.awake) : new Response(null, { status: 404 });
    if (path === "/v1/counts") {
      const told = Told.parse(await request.json());
      this.told.push({ ...told, width: request.headers.get("x-ovis-screen") });
      if (told.seen !== undefined || told.off) this.counting = { untold: false, since: told.off ? null : 1 };
      return Response.json(this.counting);
    }
    // as the host: such a device reads the chats, and says for itself that somebody is here and where its alerts go
    if (this.watch && !/^\/v1\/(?:panes\/[^/]+\/(?:chat|work$)|here$|alerts$|notices$)/.test(path)) { this.forbidden += 1; return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 }); }
    if (path === "/v1/updates") {
      if (request.method === "GET") {
        const fresh = query.get("fresh") === "1";
        this.agentUpdatesAsked.push(fresh);
        await this.onAgentUpdatesGet?.(fresh);
        if (this.agentUpdatesFail) return new Response(null, { status: 503 });
        return Response.json({ updates: this.agentUpdates, ...this.agentUpdatesStale ? { stale: true as const } : {} } satisfies AgentUpdates);
      }
      const { agent } = RunAgentUpdate.parse(await request.json());
      this.agentUpdatesRun.push(agent);
      await this.onAgentUpdate?.(agent);
      return Response.json({ updates: this.agentUpdates } satisfies AgentUpdates, { status: 202 });
    }
    if (path === "/v1/here" && request.method === "POST" && this.hereFails > 0) { this.hereFails -= 1; return new Response(null, { status: 503 }); }
    if (path === "/v1/notices") return Response.json(this.notices satisfies Notices);
    if (path === "/v1/alerts") {
      if (this.alertsFail) return new Response(null, { status: 503 });
      if (request.method === "GET") return Response.json({ key: "", ...this.refusedAlert !== null && query.get("endpoint") === this.refusedAlert && { refused: true } } satisfies AlertKey);
      if (request.method === "PUT") this.alertPuts.push(await request.json().catch(() => null));
      return new Response(null, { status: 204 });
    }
    if (path === "/v1/late") { this.late.push(Late.parse(await request.json())); return new Response(null, { status: 204 }); }
    if (path === "/v1/pin") {
      const { pin, on, before } = PinChange.parse(await request.json()), now = this.entities.get("pc") as Pc, are = (a: Pin, b: Pin): boolean => a.pc === b.pc && a.kind === b.kind && a.id === b.id, others = now.pins!.filter((one) => !are(one, pin)), at = before ? others.findIndex((one) => are(one, before)) : others.length;
      if (on && before !== undefined && (at < 0 || others.length === now.pins!.length)) return Response.json({ error: { code: "failed", message: "This is not pinned any more" } }, { status: 500 });
      this.put({ ...now, pins: on ? others.toSpliced(at, 0, pin) : others });
      return before === undefined ? new Response(null, { status: 204 }) : Response.json({ placed: true });
    }
    if (path === "/v1/lock") {
      const { pane, on } = LockChange.parse(await request.json());
      this.lockings.push({ pane, on });
      if (on) this.guards.add(pane); else this.guards.delete(pane);
      if (!this.locksLate) this.change(pane, { locked: on || undefined });
      return new Response(null, { status: 204 });
    }
    if (path === "/v1/mute") {
      const { pane, pc = "", on } = Mute.parse(await request.json());
      behind.get(pc)!.change(pane, { quiet: on || undefined });
      return new Response(null, { status: 204 });
    }
    if (path === "/v1/agents") { await this.agentsWait; return Response.json({ agents: this.agents } satisfies Agents); }
    const offers = /^\/v1\/agents\/([^/]+)\/models$/.exec(path)?.[1];
    if (offers) return this.offers.has(offers) ? Response.json(this.offers.get(offers)) : new Response(null, { status: 502 });
    if (path === "/v1/conversations") return Response.json({ conversations: this.earlier.get(query.get("folder")!) ?? [] } satisfies Conversations);
    if (path === "/v1/worktrees" && !query.has("repository") && (this.entities.get(`workspace:${query.get("workspace")}`) as Workspace | undefined)?.worktrees === "inside") return Response.json({ worktrees: [], repositories: this.repositories } satisfies Worktrees);
    if (path === "/v1/worktrees") return Response.json({ worktrees: this.trees } satisfies Worktrees);
    if (path === "/v1/stopped") {
      const asked = Again.parse(await request.json()), stopped = (this.entities.get("pc") as Pc).stopped!;
      this.typed.push(`${asked.do} ${asked.panes.join(" ")}`);
      if (this.delayMs) await Bun.sleep(this.delayMs);
      const all = asked.panes.map((pane) => asked.do === "leave" ? { pane, result: "left" as const } : this.busy.has(pane) ? { pane, result: "refused" as const, why: "Something runs in the pane now: nothing was started." } : { pane, result: "started" as const });
      for (const { pane, result } of all) if (result === "started") this.change(pane, { agent: stopped.panes.find((one) => one.pane === pane)!.agent, status: "idle" });
      this.put({ ...this.entities.get("pc") as Pc, stopped: { ...stopped, panes: stopped.panes.filter(({ pane }) => all.some((one) => one.pane === pane && one.result === "refused") || !asked.panes.includes(pane)) } });
      return Response.json({ panes: all } satisfies Begun);
    }
    if (path === "/v1/layout") {
      if (this.delayMs) await Bun.sleep(this.delayMs);
      await this.part(path);
      const asked = await request.json() as { request?: string }, change = Change.parse(asked);
      this.numbers.push(asked.request);
      // what it did once it answers as before, and does not do again
      const before = asked.request === undefined ? undefined : this.#did.get(asked.request);
      if (before) return before.clone();
      this.layouts.push(change);
      if (this.guards.has("pane" in change ? change.pane : "tab" in change ? change.tab.replace(/-tab$/, "") : "") && change.do.startsWith("close")) return Response.json({ error: { code: "not_done", message: "An agent there is locked. Unlock it in its menu first." } }, { status: 409 });
      if (this.cuts && "resting" in change) return Response.json({ error: { code: this.cuts, message: "Refused" } }, { status: 409 });
      if (this.refuses && (change.do === "order_workspaces" || "from" in change)) return Response.json({ error: { code: this.because, message: this.refuses } }, { status: 409 });
      const made = this.onChange ? Response.json({ pane: await this.onChange(change) } satisfies Changed) : this.#layout(change);
      if (asked.request !== undefined) this.#did.set(asked.request, made.clone());
      return this.loseNext > 0 ? (this.loseNext -= 1, Response.json({ error: { code: "machine_unavailable", message: "The connection to the PC was interrupted" } }, { status: 502 })) : made;
    }
    if (path === "/v1/page") return this.pageHost(new URL(request.url).origin + FILMS);
    if (path === "/v1/pages") return Response.json({ pages: this.held } satisfies HeldPages);
    if (path === "/v1/chromes") {
      if (request.method === "GET") return this.loseNext > 0 ? (this.loseNext -= 1, new Response(null, { status: 504 })) : Response.json({ computers: this.computers, browsers: this.browsers, ...this.offer && { extension: true } } satisfies ChromeComputers);
      const change = ChromeChange.parse(await request.json());
      this.chromed.push(change);
      await this.part(`${path} ${change.do}`);
      if (this.loseNext > 0) { this.loseNext -= 1; return new Response(null, { status: 504 }); }
      return change.do === "begin" ? Response.json({ chrome: "mac" } satisfies ChromeBegun) : change.do === "offer" ? Response.json(this.offer satisfies ChromeOffer | null) : new Response(null, { status: 204 });
    }
    if (path === "/v1/files") return this.#file(request, query);
    const [, id, what, entry] = /^\/v1\/panes\/([^/]+)\/(answer|message|stop|key|now|files|(?:browser\/)?pieces|chat|commands|aside|seen|changes|model|later|find|work|handed|lines|view)(?:\/(.+))?$/.exec(path) ?? [];
    if (!what) return new Response(null, { status: 404 });
    const pane = decodeURIComponent(id!);
    if (this.delayMs) await Bun.sleep(this.delayMs);
    if (what === "chat" && this.chatsLost !== null) { this.chatsLost += 1; return new Response(null, { status: 503 }); }
    const picture = entry && /^.+\/(\d+)$/.exec(entry) && this.pictures.get(entry);
    if (picture) return new Response(Uint8Array.from(atob(picture), (c) => c.charCodeAt(0)), { headers: { "content-type": "image/png" } });
    if (what === "chat" && entry === "search") {
      const all = this.chats.get(pane) ?? [], words = query.get("words")!, end = Number(query.get("before") ?? all.length), start = Math.max(0, end - this.page);
      const finds = all.slice(start, end).toReversed().flatMap((entry): Finds["finds"] => {
        // as a PC does: also over the end of a line and where a word is bold, but not in what an agent said on its way
        const text = isSaid(entry) && !(entry.type === "text" && entry.update) ? entry.text.replaceAll("**", "").replace(/\s+/g, " ") : "", at = text.toLowerCase().indexOf(words.toLowerCase());
        return at < 0 ? [] : [{ entry: entry.id, end: query.get("before"), mine: entry.type === "user", at: entry.at, lead: text.slice(0, at), words: text.slice(at, at + words.length), rest: text.slice(at + words.length) }];
      });
      return Response.json({ conversation: this.#conversationOf(pane), before: start > 0 ? String(start) : null, ends: query.has("before") ? [query.get("before")!] : [], finds } satisfies Finds);
    }
    if (what === "chat") {
      const helper = query.get("helper"), task = helper === null ? undefined : this.work.get(pane)?.tasks.find(({ id }) => id === helper);
      if (helper !== null) this.helped += 1;
      if (helper !== null && !this.chats.has(`${pane}/${helper}`)) return new Response(null, { status: 404 });
      return entry ? Response.json(this.details.get(decodeURIComponent(entry)) ?? { given: {}, answer: null }) : this.#chat(helper === null ? pane : `${pane}/${helper}`, query, helper, task);
    }
    if (what === "changes") await this.part(path);
    if (what === "changes" && this.noGit) return Response.json({ error: { code: "git_unavailable", message: "git is not installed on this PC" } }, { status: 409 });
    if (what === "changes" && query.has("branches") && this.branches) return Response.json({ branches: this.branches } satisfies Branches);
    if (what === "changes") return query.has("path") ? new Response(this.patches.get(query.get("path")!)) : Response.json(this.compared.get([query.get("of"), query.get("base")].filter(Boolean).join(" ")) ?? this.changes);
    if (what === "aside") {
      const asked = await request.json() as AsideQuestion;
      this.asides.push(asked);
      await this.answering;
      return new Response(`  ${JSON.stringify(this.aside)}`, { headers: { "content-type": "application/x-ndjson" } });
    }
    if (what === "files" && request.method === "GET") { const named = (query.get("named") ?? "").toLowerCase(), below = `${query.get("below") ?? (this.entities.get(`pane:${pane}`) as Pane | undefined)?.folder ?? "/home/me/shop"}/`; const at = (path: string): number | undefined => this.written.get(below + path), files = [...this.files.keys()].filter((path) => path.startsWith(below)).map((path) => path.slice(below.length)).filter((path) => path.toLowerCase().includes(named) && !(query.has("plain") && /(?:^|\/)\./.test(path)));
      // those without a time come last, as from a PC
      const timed = files.filter((path) => at(path) !== undefined).sort((one, other) => at(other)! - at(one)!);
      return Response.json((query.has("documents") && this.written.size > 0 ? { files: [...timed, ...files.filter((path) => at(path) === undefined)], changed: timed.map((path) => at(path)!) } : { files }) satisfies NamedFiles); }
    if (what === "work") {
      const { pages, plan, tasks, handed, sides, ...rest } = this.work.get(pane) ?? { tasks: [], plan: [] };
      this.worked += 1;
      return Response.json({ plan, tasks: tasks.map(({ step, ...task }) => ({ ...task, ...query.has("steps") && { step } })), ...rest, ...query.has("pages") && { pages }, ...query.has("sides") && { sides }, ...query.has("handed") && { handed } } satisfies Work);
    }
    if (what === "handed") {
      const { task } = TakeBack.parse(await request.json()), work = this.work.get(pane)!;
      this.typed.push(`${pane} takes back ${task}`);
      this.work.set(pane, { ...work, handed: work.handed!.map((one) => one.id === task ? { ...one, state: "released", ended: Date.now() } : one) });
      return new Response(null, { status: 204 });
    }
    if (what === "commands") return Response.json({ commands: this.commands } satisfies Commands);
    if (what === "view") return Response.json({ view: this.viewing.has(pane), ...this.lines.has(pane) && { draft: true as const } } satisfies OfView);
    if (what === "find") {
      const find = Find.parse(await request.json());
      this.finds.push(find);
      return Response.json(this.onFind(find) satisfies Found);
    }
    if (what === "lines") {
      const lines = Lines.parse(await request.json());
      this.reached.push(lines);
      return Response.json(this.onReach(lines) satisfies Lined);
    }
    if (what === "model" && request.method === "GET") return this.models.has(pane) ? Response.json(this.models.get(pane)) : new Response(null, { status: 502 });
    if (what === "seen") {
      this.looked += 1;
      if (this.loseNext > 0) { this.loseNext -= 1; return new Response(null, { status: 504 }); }
      const seen = await request.json() as { since: number | null }, { status, since } = this.entities.get(`pane:${pane}`) as Pane;
      if (status === "done" && (since ?? null) === seen.since) this.change(pane, { status: "idle" });
      return new Response(null, { status: 204 });
    }
    if (what.endsWith("pieces")) {
      const [name, of, by, at, size] = ["name", "of", "by", "at", "size"].map((key) => query.get(key)!) as [string, string, string, string | null, string], known = this.#pieces.get(of) ?? { bytes: new Uint8Array(), by, until: 0 }, wait = known.until - Date.now();
      if (known.by !== by && wait > 0) return Response.json({ there: known.bytes.length, waits: Math.min(wait, 200) } satisfies Piece);
      this.#pieces.set(of, Object.assign(known, { by, until: Infinity }));
      const ends = (): void => { known.until = Date.now() + 500; };
      request.signal.addEventListener("abort", ends);
      const bytes = new Uint8Array(await request.arrayBuffer()), arrives = at === null || await this.takes?.(Number(at)) !== false;
      ends();
      // a piece that is lost on its way is sent again
      if (!arrives) return new Response(null, { status: 503 });
      if (known.bytes.length === Number(at)) {
        const all = new Uint8Array(known.bytes.length + bytes.length);
        all.set(known.bytes);
        all.set(bytes, known.bytes.length);
        known.bytes = all;
      }
      const there = known.bytes.length;
      if (at === null || there < Number(size)) return Response.json({ there } satisfies Piece);
      this.#uploaded = known.bytes;
      this.uploads.push({ name, size: there });
      return Response.json({ there, path: `${what === "pieces" ? "/shop/.ovis" : "/lent"}/${name}` } satisfies Piece);
    }
    const body = await request.json() as { request: string };
    // `hold` has these come late too, under their pane and name
    await this.#comes(`${pane}/${what}`);
    const receipt = this.#act(pane, what, body);
    if (what === "model") await this.changing;
    if (this.loseNext > 0) { this.loseNext -= 1; return new Response(null, { status: 504 }); }
    return Response.json(receipt);
  }

  /** The settings and other PC controls shared by the ways and the demo. No listener or disk access. */
  static async api(request: Request, pcs: () => ReadonlyMap<string, ScriptedPc>): Promise<Response | null> {
    const { pathname, search, searchParams } = new URL(request.url);
    if (pathname === "/api/devices/joins/seen") {
      const own = pcs().get("")!, { event_id: seen } = await request.json() as { event_id: string };
      own.notices = { ...own.notices, devices: own.notices.devices.filter(({ id }) => id !== seen) };
      return Response.json({ seen: true });
    }
    const [, updated] = /^\/api\/machines\/([^/]+)\/update$/.exec(pathname) ?? [], asked = ["x-herdr-machine", "x-herdr-update"].every((name) => request.headers.get(name) === "1");
    if (updated) { pcs().get(updated)!.updates += asked ? 1 : 0; return new Response(null, { status: asked ? 202 : 403 }); }
    const [, kept] = /^\/api\/machines\/([^/]+)$/.exec(pathname) ?? [];
    if (pathname.startsWith("/api/machines/") && request.method !== "GET" && request.headers.get("x-herdr-machine") !== "1") return Response.json({ error: { code: "invalid_machine_request", message: "Use PC controls from this app" } }, { status: 403 });
    if (kept && !["address", "settings", "ssh", "ssh-candidates"].includes(kept)) {
      const own = pcs().get("")!;
      if (request.headers.get("x-herdr-machine") !== "1") return Response.json({ error: { code: "invalid_machine_request", message: "Use PC controls from this app" } }, { status: 403 });
      if (request.headers.get(UPDATE_HEADER) !== "1") return Response.json({ error: { code: "forbidden", message: "Only the owner's own signed-in or paired devices can change this PC's PCs, from this app's own page." } }, { status: 403 });
      if (own.watch) return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 });
      await own.part(pathname);
      if (own.dev.machineFail) return Response.json({ error: { code: "machine_request_failed", message: own.dev.machineFail } }, { status: 500 });
      own.keeps.push([kept, request.method, await request.json().catch(() => null)]);
      return Response.json({ ok: true });
    }
    if (/^\/api\/(?:machines\/address$|devices(?:\/|$)|relay\/|auth$|account\/status$)/.test(pathname)) await pcs().get("")!.part(pathname);
    const devicesAnswer = await handleDevicesApi(request, pathname, searchParams, pcs());
    if (devicesAnswer) return devicesAnswer;
    if (pathname === "/api/connection-diagnostics") { pcs().get("")!.losses.push(await request.json() as Loss); return new Response(null, { status: 204 }); }
    if (pathname === "/api/herdr-ui") {
      const { herdrKeys } = pcs().get("")!;
      return Response.json({ copy_on_select: true, ...herdrKeys && { keys: herdrKeys } });
    }
    if (pathname.startsWith("/api/fonts")) {
      const { fonts, fontsAsked } = pcs().get("")!, family = decodeURIComponent(pathname.slice("/api/fonts/".length)).replace(/\.woff2$/, "");
      fontsAsked.push(family);
      await pcs().get("")!.part(pathname);
      if (family === "") return Response.json({ fonts: [...fonts].map(([family, { size }]) => ({ file: `${family}.woff2`, family, weight: 400, style: "normal", bytes: size, version: String(size) })) });
      return fonts.has(family) ? new Response(fonts.get(family)) : new Response(null, { status: 404 });
    }
    if (pathname === "/api/usage") return pcs().get("")!.accountsUnread ? new Response(null, { status: 503 }) : Response.json(pcs().get("")!.usage);
    if (pathname === "/api/usage/accounts") return await pcs().get("")!.accounts(request);
    if (pathname.startsWith("/api/cliproxy/")) return await pcs().get("")!.signInThere(request, pathname.slice("/api/cliproxy/".length), searchParams.get("state"));
    if (pathname === "/api/cliproxy") return await pcs().get("")!.throughHub(request);
    if (pathname.startsWith("/api/usage/login")) return await pcs().get("")!.login(request, pathname.slice("/api/usage/login".length));
    const [installs, onPc = ""] = /^\/api\/(?:machines\/([^/]+)\/)?agent-catalog\/install$/.exec(pathname) ?? [];
    if (installs !== undefined) return await pcs().get(onPc)!.install(request);
    if (pathname === "/api/push/test") {
      const own = pcs().get("")!, fails = own.alertTryFails;
      own.alertsTried.push((await request.json() as { endpoint: string }).endpoint);
      await own.part("push/test");
      return fails ? Response.json({ error: { code: fails.code, message: fails.code } }, { status: fails.status }) : new Response(null, { status: 204 });
    }
    const [, gitPc = "local", gitSub] = /^\/api\/(?:machines\/([^/]+)\/)?workspace\/(git-resolve|clone)$/.exec(pathname) ?? [], ofGit = gitSub && pcs().get(gitPc === "local" ? "" : gitPc);
    if (ofGit) {
      const asked = await request.json() as { input: string; target_dir: string }, no = (code: string, status: number): Response => Response.json({ error: { code, message: code } }, { status });
      if (ofGit.noGit) return no("git_unavailable", 409);
      if (gitSub === "git-resolve") { ofGit.gitsAsked.push(asked.input); const found = ofGit.gits.get(asked.input); return found ? Response.json(found) : no("invalid_git_target", 400); }
      ofGit.cloned.push(asked);
      await ofGit.cloning;
      return ofGit.noClone ? no(ofGit.noClone, 422) : Response.json({ path: asked.target_dir.replace("~", "/home/me"), cloned_via: "https" });
    }
    const [, pullPc = "local", pullSub] = /^\/api\/(?:machines\/([^/]+)\/)?workspace\/(prs?|pr\/log|pr\/merge)$/.exec(pathname) ?? [], ofPulls = pullSub && pcs().get(pullPc === "local" ? "" : pullPc);
    if (ofPulls) {
      ofPulls.pullsAsked.push(pullSub + search);
      if (pullSub === "pr/merge") {
        // as a PC does with what is asked of one behind it (apps/host/routes/machine-api.ts)
        if (pullPc !== "local" && request.headers.get("x-herdr-machine") !== "1") return Response.json({ error: { code: "invalid_machine_request", message: "Use PC controls from this app" } }, { status: 403 });
        ofPulls.merged.push(await request.json());
        await ofPulls.merging;
        return ofPulls.noMerge ? Response.json({ error: ofPulls.noMerge }, { status: 409 }) : Response.json({ ok: true });
      }
      if (pullSub === "pr/log") await ofPulls.logWaits;
      const told = ofPulls.pulls.get([pullSub, searchParams.get("pr_number") ?? searchParams.get("job_id")].filter(Boolean).join(" "));
      if (pullSub === "pr") await ofPulls.pullWaits;
      return told ? Response.json(told) : Response.json({ error: { code: "gh_signed_out", message: "gh on this PC is not signed in to GitHub" } }, { status: 409 });
    }
    const [, machId, machSub] = /^\/api\/machines\/([^/]+)\/(agent-catalog|integrations)$/.exec(pathname) ?? [];
    if (machId && machSub) {
      const target = pcs().get(machId === "local" ? "" : machId);
      if (!target || target.off) return new Response(null, { status: 502 });
      if (machSub === "agent-catalog") {
        if (searchParams.get("recheck") === "1" && !target.watch) target.catalogRechecks++;
        await target.part("agent-catalog");
        if (target.catalogFail) return Response.json({ error: { code: "failed", message: "catalog failed" } }, { status: 503 });
        return Response.json(target.catalog ?? { platform: "linux", agents: target.agents.map((a) => ({ id: a.id, name: a.name, detect: { binaries: [a.id] }, sign_in: null, install: null, no_install: null, min_version: null, state: { installed: true, binary: `/usr/local/bin/${a.id}`, on_path: true, version: "1.0.0", version_error: null, meets_min_version: true } })) } satisfies AgentCatalogResponse);
      }
      return target.integrationsFail ? Response.json({ error: { code: "failed", message: "integrations failed" } }, { status: target.integrationsFail === 404 ? 404 : 503 }) : Response.json(target.integrations satisfies IntegrationsResponse);
    }
    const [, apiPc, apiPath] = /^(?:\/pc\/([^/]+))?(\/api\/(?:preferences|telemetry|updates(?:\/(?:check|install))?|herdr\/update|access(?:\/tailscale\/(?:serve|open))?|agent-catalog|integrations|agent-skills|agents\/models|usage\/statusline|health|runtime\/move(?:\/(?:stop|stop-all|end-previous|reopen|install))?|runtime))$/.exec(pathname) ?? [];
    if (apiPath) {
      const target = pcs().get(apiPc ?? "");
      if (!target || (target.off && !target.old)) return new Response(null, { status: 502 });
      if (apiPath === "/api/updates") return Response.json({ managed: false, phase: "idle", current_version: target.unmanaged ? null : target.appVersion, latest_revision: null, latest_version: null, available: false, checked_at: null, blocked_reason: target.unmanaged ? "Start with bun run start or the herdr plugin to enable updates." : null, error: null, ...target.releases } satisfies Updates);
      if (apiPath === "/api/updates/check" || apiPath === "/api/updates/install") {
        // as apps/host/services/updates/update-api.ts
        if (request.headers.get(UPDATE_HEADER) !== "1") return Response.json({ error: { code: "invalid_update_request", message: "Use the update controls from this app." } }, { status: 403 });
        target.updateAsks.push({ path: apiPath, body: await request.json().catch(() => null) });
        return target.updateRefusal ? Response.json({ error: target.updateRefusal }, { status: 409 }) : Response.json({ accepted: true }, { status: 202 });
      }
      const access = (): object => ({ port: 7317, platform: target.platform, tailscale: { state: target.tailscale, dns_name: null, serving_url: target.servingUrl, serve_command: target.servingUrl ? null : target.serveCommand, serve_url: null } });
      if (apiPath === "/api/access") return Response.json(access());
      if (apiPath.startsWith("/api/access/tailscale/")) {
        if (request.headers.get("x-herdr-machine") !== "1") return Response.json({ error: { code: "invalid_origin", message: "Use controls from this app" } }, { status: 403 });
        const what = apiPath.slice("/api/access/tailscale/".length);
        target.tailscaleAsks.push(what);
        if (what === "open") return target.platform === "linux" ? Response.json({ error: { code: "tailscale_app_unavailable", message: "This PC has no Tailscale app to open." } }, { status: 409 }) : new Response(null, { status: 204 });
        if (target.serveRefusal) return Response.json({ error: { ...target.serveRefusal, message: "Tailscale did not serve Ovis here." } }, { status: 409 });
        target.servingUrl = "https://workstation.tail1234.ts.net";
        return Response.json(access());
      }
      if (apiPath === "/api/herdr/update") {
        if (request.method === "POST") {
          if (request.headers.get(UPDATE_HEADER) !== "1") return Response.json({ error: { code: "invalid_update_request", message: "Use the update controls from this app." } }, { status: 403 });
          target.herdrUpdate = { phase: "updating", output: null };
          return Response.json({ accepted: true }, { status: 202 });
        }
        return Response.json({ supported: target.herdrUpdate !== null, server_version: "0.9.5", binary_version: "0.9.5", stale: false, finished_at: null, ...target.herdrUpdate ?? { phase: "idle", output: null } });
      }
      if (apiPath === "/api/agent-catalog") {
        if (searchParams.get("recheck") === "1" && !target.watch) target.catalogRechecks++;
        await target.part("agent-catalog");
        if (target.catalogFail) return Response.json({ error: { code: "failed", message: "catalog failed" } }, { status: 503 });
        return Response.json(target.catalog ?? { platform: "linux", agents: target.agents.map((a) => ({ id: a.id, name: a.name, detect: { binaries: [a.id] }, sign_in: null, install: null, no_install: null, min_version: null, state: { installed: true, binary: `/usr/local/bin/${a.id}`, on_path: true, version: "1.0.0", version_error: null, meets_min_version: true } })) } satisfies AgentCatalogResponse);
      }
      if (apiPath === "/api/integrations") return target.integrationsFail ? Response.json({ error: { code: "failed", message: "integrations failed" } }, { status: target.integrationsFail === 404 ? 404 : 503 }) : Response.json(target.integrations satisfies IntegrationsResponse);
      if (apiPath === "/api/agent-skills") {
        if (request.method === "GET") return Response.json(target.skills satisfies AgentSkillsResponse);
        if (target.watch) { target.forbidden += 1; return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 }); }
        if (target.skillsFail) return Response.json({ error: { code: "agent_skills_unwritable", message: "skills unwritable" } }, { status: 500 });
        const body = await request.json().catch(() => null) as Partial<AgentSkillsChange> | null;
        if (body?.action !== "install" && body?.action !== "remove") return Response.json({ error: { code: "invalid_action", message: "action is install or remove" } }, { status: 400 });
        target.skillsActions.push(body.action);
        target.skills = { ...target.skills, removed: body.action === "remove", outdated: false, skills: target.skills.skills.map((s) => ({ ...s, copies: s.copies.map((c) => c.state === "customized" ? c : body.action === "install" ? { ...c, state: "installed" as const, version: target.skills.app_version } : { ...c, state: "missing" as const, version: null }) })) };
        return Response.json(target.skills satisfies AgentSkillsResponse);
      }
      if (apiPath === "/api/agents/models") {
        if (target.watch) { target.forbidden += 1; return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 }); }
        const agent = searchParams.get("agent");
        if (!agent) return Response.json({ error: { code: "missing_agent", message: "agent query parameter is required" } }, { status: 400 });
        const found = target.agentModels.get(agent);
        if (!found) return Response.json({ error: { code: "no_model_list", message: "This agent has no model list available." } }, { status: 404 });
        if (found === "not_installed") return Response.json({ error: { code: "agent_not_installed", message: "This agent is not installed on this PC." } }, { status: 404 });
        if (found === "fails") return Response.json({ error: { code: "failed", message: "the agent did not answer" } }, { status: 503 });
        if (found === "signed_out") return Response.json({ error: { code: "agent_signed_out", message: "This agent asks for a sign-in before it lists its models." } }, { status: 404 });
        return Response.json(found satisfies AgentModelsResponse);
      }
      if (apiPath === "/api/usage/statusline") {
        if (request.method === "GET") return Response.json(target.statusline satisfies StatuslineState);
        if (target.watch) { target.forbidden += 1; return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 }); }
        const body: unknown = await request.json().catch(() => null), refusal = statuslineRefusal(request.method, body);
        if (refusal) return Response.json({ error: { code: refusal.code, message: refusal.message } }, { status: refusal.status });
        if (target.statuslineFail) return Response.json({ error: { code: "statusline_failed", message: "Could not change Claude's status line" } }, { status: 409 });
        target.statusline = { ...target.statusline, installed: (body as { enabled: boolean }).enabled };
        return Response.json(target.statusline satisfies StatuslineState);
      }
      if (apiPath.startsWith("/api/runtime/move") && target.runtimeMove && request.method !== "GET") {
        if (request.headers.get(UPDATE_HEADER) !== "1") return Response.json({ error: { code: "forbidden", message: "not from this app's own page" } }, { status: 403 });
        const what = `${request.method} ${apiPath.slice("/api/runtime/move".length)}`.trim(), body: unknown = await request.json().catch(() => null);
        target.moveAsked.push([what, body]);
        const came = target.onMove(what, body);
        return typeof came === "string" ? Response.json({ error: { code: "refused", message: came } }, { status: 409 }) : Response.json(came ?? {}, { status: 202 });
      }
      if (apiPath === "/api/runtime/move" && target.runtimeMove) {
        target.moveAsks++;
        await target.moveWaits;
        return target.runtimeMove === "fails" ? Response.json({ error: { code: "failed", message: "the PC did not look" } }, { status: 503 }) : Response.json(target.runtimeMove);
      }
      if (apiPath === "/api/health") {
        await target.part(`${apiPath}${searchParams.size ? `?${searchParams}` : ""}`);
        if (target.dev.healthFailed) return Response.json({ error: { code: "unavailable", message: "health unavailable" } }, { status: 503 });
        const pcEntity = target.entities.get("pc") as Pc | undefined, rt = (pcEntity?.runtime === "herdr-core" ? "herdr-core" : "herdr") as RuntimeName;
        const health: RuntimeHealth = target.runtimeHealth ?? { runtime: rt, herdr: { version: pcEntity?.version ?? "0.9.3", ...(rt === "herdr-core" ? { runtime: "herdr-core" as const } : {}) } };
        // as apps/host/routes/health-routes.ts: only an owner who drives the PC is told herdr_runtime and herdr_core, and nobody who asks for less
        const { owner, told } = accessOf(target), bridge = searchParams.get("scope") === "bridge";
        return Response.json({ ...told, version: target.appVersion, runtime: health.runtime, ...!bridge && { herdr: health.herdr }, ...!bridge && owner && { herdr_core: health.herdr_core, herdr_runtime: health.herdr_runtime } }, { headers: { "cache-control": "no-store" } });
      }
      if (apiPath === "/api/runtime") {
        if (request.headers.get(UPDATE_HEADER) !== "1") return Response.json({ error: { code: "forbidden", message: "a runtime switch must come from this app's own page" } }, { status: 403 });
        if (target.watch) { target.forbidden += 1; return Response.json({ error: { code: "forbidden", message: "only a device that drives this PC can switch its runtime" } }, { status: 403 }); }
        if (target.runtimeSwitchRefusal) return Response.json({ error: { code: target.runtimeSwitchRefusal.code, message: target.runtimeSwitchRefusal.message } }, { status: target.runtimeSwitchRefusal.status });
        const body = await request.json().catch(() => null) as { runtime?: unknown } | null;
        if (body?.runtime !== "herdr" && body?.runtime !== "herdr-core") return Response.json({ error: { code: "invalid_runtime", message: "send herdr or herdr-core" } }, { status: 400 });
        target.runtimeSwitches.push(body.runtime);
        return Response.json({ accepted: true }, { status: 202 });
      }
      if (apiPath === "/api/telemetry") {
        if (request.method === "POST") {
          if (request.headers.get(UPDATE_HEADER) !== "1") return Response.json({ error: { code: "invalid_telemetry_request", message: "Use the controls from this app." } }, { status: 403 });
          const change = await request.json().catch(() => null) as { enabled?: unknown } | null;
          target.telemetryReadings.push(change);
          if (typeof change?.enabled === "boolean") target.telemetryEnabled = change.enabled;
        } else if (target.countsUnread) return new Response(null, { status: 503 });
        const runtime = (target.entities.get("pc") as Pc | undefined)?.runtime ?? "herdr";
        return Response.json({ enabled: target.telemetryEnabled, blocked_by_env: target.countsBlocked, notice_seen: true, next: null, counts_generation: 1, active: { runtime }, counts: target.countsSent } satisfies Counts & Record<string, unknown>);
      }
      if (request.method === "GET") return Response.json({ revision: target.preferencesRev, settings: target.preferences });
      if (request.method === "PUT") {
        await target.part(apiPath);
        // what the browser ended while it was held never came
        if (request.signal.aborted) return new Response(null, { status: 499 });
        if (target.watch || target.preferences403) return Response.json({ error: { code: "read_only", message: "this device can only watch" } }, { status: 403 });
        if (target.preferencesFail) return Response.json({ error: { code: "preferences_unwritable", message: "save failed" } }, { status: 500 });
        const body = await request.json() as { settings?: Record<string, unknown>; expected_revision?: number };
        const filtered = pickSharedSettings(body.settings ?? {});
        if (body.expected_revision !== undefined && body.expected_revision !== target.preferencesRev) {
          return Response.json(preferencesConflict({ revision: target.preferencesRev, settings: target.preferences }), { status: 409 });
        }
        target.preferencesRev++;
        target.preferences = { ...target.preferences, ...filtered };
        target.preferencesPut.push(filtered);
        target.preferencesPuts.push({ settings: filtered, expected_revision: body.expected_revision });
        const entity = target.entities.get("pc") as Pc | undefined;
        if (entity) {
          const showUsage = target.preferences["showUsage"];
          // as an older PC tells them, which keeps the locks with its settings
          const { agentLocks, lockedAgents } = target.preferences, locks = agentLocks === true && Array.isArray(lockedAgents) ? lockedAgents : [];
          const pins = entity.locks ? undefined : entity.pins?.map(({ pc, kind, id }) => ({ ...pc !== undefined && { pc }, kind, id, ...pc === undefined && kind === "pane" && locks.includes(`local:${id}`) && { locked: true } }));
          target.put({ ...entity, ...pins && { pins }, settings: projectNextSettings(target.preferences), ...typeof showUsage === "boolean" && { usage: showUsage } });
        }
        return Response.json({ revision: target.preferencesRev, settings: target.preferences });
      }
    }
    return null;
  }

  /** What this PC is signed in to as its settings list it, and what was asked for that list: taken off, or put back. */
  usage: UsageReport = { providers: [], removed: [] };
  readonly accountAsks: string[] = [];
  /** An older Ovis: whoever takes an account off its list may name the account, and nothing else. */
  accountsOld = false;
  /** Neither its accounts nor its hub are read. */
  accountsUnread = false;
  /** The hub that this PC knows, its key, and why it does not answer; what was asked of it, without a key but with whether there was one. */
  hub: Hub = { configured: false, url: "http://localhost:8317", ok: false, problem: null };
  hubKey: string | null = null;
  hubProblem: string | null = null;
  readonly hubAsks: string[] = [];
  /** As apps/host/services/usage/usage-account-list.ts keeps it: one that is taken off the list stays signed in. */
  async accounts(request: Request): Promise<Response> {
    const asked = await request.json() as { account: string; shown?: string }, { account, shown } = asked, gone = request.method === "DELETE", { providers, removed = [] } = this.usage, one = [...providers, ...removed].find(({ key }) => key === account);
    this.accountAsks.push(`${request.method} ${account}`);
    if (this.accountsOld && Object.keys(asked).length !== 1) return Response.json({ error: { code: "invalid_account", message: "Name one listed account" } }, { status: 400 });
    if (!one) return Response.json({ error: { code: "account_not_found", message: "This PC no longer lists that account." } }, { status: 404 });
    if (gone && shown !== undefined && shown !== one.whose) return Response.json({ error: { code: "account_changed", message: "Another account is signed in there now, and was not removed" } }, { status: 409 });
    const rest = (all: readonly UsageAccount[]): UsageAccount[] => all.filter((other) => other !== one);
    this.usage = { providers: gone ? rest(providers) : [...rest(providers), one], removed: gone ? [...rest(removed), one] : rest(removed) };
    return new Response(null, { status: 204 });
  }
  /** The sign-ins that the hub waits for, by their state, and what was asked of them. */
  readonly hubSignIns = new Map<string, "wait" | "ok">();
  readonly hubSignInAsks: string[] = [];
  async signInThere(request: Request, what: string, state: string | null): Promise<Response> {
    const no = (code: string, message: string, status: number): Response => Response.json({ error: { code, message } }, { status });
    const asked = request.method === "POST" ? await request.json() as { provider: string; state?: string; redirect_url?: string } : null, one = asked?.state ?? state;
    if (request.method !== "GET") this.hubSignInAsks.push([request.method, what, asked?.provider, one, asked?.redirect_url].filter(Boolean).join(" "));
    if (what === "login" && asked) {
      const made = `s${this.hubSignInAsks.length}`;
      this.hubSignIns.set(made, "wait");
      return Response.json({ url: `https://hub.example/authorize?state=${made}`, state: made });
    }
    const now = this.hubSignIns.get(one ?? "");
    if (now === undefined) return no("cliproxy_login_expired", "Hub login expired. Start again.", 400);
    if (what === "callback" && !asked?.redirect_url?.includes(`state=${one}`)) return no("cliproxy", "Invalid Hub request", 400);
    if (what === "callback" || now === "ok" || request.method === "DELETE") this.hubSignIns.delete(one!);
    if (what === "callback") this.hubSignIns.set(one!, "ok");
    return Response.json({ status: request.method === "GET" ? now : "ok" });
  }
  /** As apps/host/routes/cliproxy-routes.ts: another address needs the key again, and the key is never told. */
  async throughHub(request: Request): Promise<Response> {
    if (request.method === "GET") return this.accountsUnread ? new Response(null, { status: 503 }) : Response.json(this.hub);
    const body = await request.text(), { url = this.hub.url, management_key: given } = (body ? JSON.parse(body) : {}) as { url?: string; management_key?: string }, key = given ?? (this.hub.url === url ? this.hubKey : null);
    this.hubAsks.push([request.method, url, given && "key"].filter(Boolean).join(" "));
    if (request.method === "PUT" && !key) return Response.json({ error: { code: "cliproxy", message: "Invalid Hub request" } }, { status: 400 });
    if (request.method === "DELETE" && url !== this.hub.url) return Response.json({ error: { code: "cliproxy_changed", message: "The Hub was changed meanwhile, and was not removed" } }, { status: 409 });
    this.hubKey = request.method === "DELETE" ? null : key;
    this.hub = request.method === "DELETE" ? { ...this.hub, configured: false, ok: false, problem: null } : { configured: true, url, ok: this.hubProblem === null, problem: this.hubProblem };
    return Response.json(this.hub);
  }

  async login(request: Request, path: string): Promise<Response> {
    if (request.method === "GET") return Response.json(this.signIn);
    const asked = await request.json() as Record<string, unknown>;
    if (path === "" && this.signInRefusal) return Response.json({ error: this.signInRefusal }, { status: 409 });
    this.signIns.push([path, ...Object.values(asked)].filter(Boolean).join(" "));
    if (path === "/code") await this.part("usage/login/code");
    return path || !asked["follow"] ? path ? new Response(null, { status: 204 }) : Response.json({ pane_id: "pay" }) : Response.json({ login_id: "one" });
  }

  /** The document that a page is drawn in, as a PC sends it to who reaches its films there. */
  pageHost(films: string | null): Response { return new Response(PAGE_HOST, { headers: { "content-type": "text/html; charset=utf-8", ...this.bare ? {} : pageHeaders(films) } }); }
  /** The films of its pages, each by the end of its address, and the parts that were asked for. */
  readonly films = new Map<string, Uint8Array<ArrayBuffer>>();
  readonly played: string[] = [];
  film(name: string, range: string): Response {
    const film = this.films.get(name), [, from = "0", to = ""] = /^bytes=(\d+)-(\d*)$/.exec(range) ?? [];
    if (!film) return new Response(null, { status: 404 });
    this.played.push(range);
    const part = film.subarray(Number(from), Math.min(film.length, to ? Number(to) + 1 : Infinity));
    return new Response(part, { status: 206, headers: { "content-type": "audio/wav", "accept-ranges": "bytes", "content-range": `bytes ${from}-${Number(from) + part.length - 1}/${film.length}` } });
  }
  /** Somebody on the way took the headers from that document. */
  bare = false;

  async #file(request: Request, query: URLSearchParams): Promise<Response> {
    if (this.unanswered?.(query)) return Response.json({ error: { code: "machine_unavailable", message: "The connection to the PC was interrupted" } }, { status: 503 });
    const folder = (this.entities.get(`pane:${query.get("pane")}`) as Pane | undefined)?.folder ?? "/", path = fileAt(folder, query.get("path")!), text = (query.has("page") ? this.drawn.get(path) : undefined) ?? this.files.get(path);
    const none = (status: number, code: string): Response => Response.json({ error: { code, message: code } }, { status });
    // as a PC: no browser keeps it, and what was packed on its way has a weak tag
    const strong = (tag: string | null | undefined): string | undefined => tag?.replace(/^W\//, "");
    const send = (given: Record<string, string>, body: string, status = 200): Response => {
      const headers = { ...given, "cache-control": "no-store", etag: status === 200 && body.length >= 1024 ? `W/${strong(given["etag"])}` : given["etag"]! };
      if (strong(request.headers.get("if-none-match")) === strong(headers.etag)) { this.same += 1; return new Response(null, { status: 304, headers }); }
      this.sent.set(path, (this.sent.get(path) ?? 0) + 1);
      return new Response(body, { status, headers });
    };
    if (request.headers.get("if-none-match") === "*") {
      this.made += 1;
      await this.making;
      if ([...this.files.keys()].some((file) => file === path || file.startsWith(`${path}/`) || path.startsWith(`${file}/`))) return none(409, "exists");
      // a folder stands here by what is in it, and this is hidden
      this.files.set(query.has("folder") ? `${path}/.made` : path, "");
      return new Response(null, { status: 201, headers: { etag: `"${this.#version(path, "")}"` } });
    }
    if (text === undefined) {
      const named = query.get("named"), all = [...this.files.keys()], letters = all.filter((file) => file.normalize("NFC") === path.normalize("NFC"));
      const files = letters.length || !named ? letters : named.endsWith("/") ? [...new Set(all.filter((file) => file.startsWith(`${folder}/`)).flatMap((file) => [...file.matchAll(/\//g)].map(({ index }) => file.slice(0, index + 1))))].filter((path) => path.slice(folder.length).endsWith(`/${named}`))
        : all.filter((file) => file.startsWith(`${folder}/`) && file.normalize("NFC").endsWith(`/${named.normalize("NFC")}`));
      const below = [...this.files.keys()].filter((file) => file.startsWith(`${path}/`)).map((file) => file.slice(path.length + 1));
      const names = [...new Set(below.map((file) => file.split("/")[0]!))], bytes = new TextEncoder();
      const entries = names.map((name) => {
        const file = this.files.get(`${path}/${name}`);
        return { name, folder: file === undefined, size: file === undefined ? 0 : bytes.encode(file).length, changed: 0 };
      });
      return names.length > 0 ? send({ "content-type": "application/json", allow: this.locked.has(path) ? "GET" : "GET, PUT", etag: `W/"${this.#version(path, names.join("/"))}"` }, JSON.stringify({ path, cut: false, entries: entries.sort((a, b) => Number(b.folder) - Number(a.folder)) } satisfies Folder))
        : files.length === 1 && query.has("meant") ? await this.#file(request, new URLSearchParams({ pane: query.get("pane") ?? "", path: files[0]! }))
        : Response.json({ error: { code: "not_found", message: "not_found", files: files.slice(0, 10), ...files.length > 10 && { more: true } } } satisfies Failure, { status: 404 });
    }
    const tag = (text: string): string => `"${this.#version(path, text)}"`;
    if (request.method === "PUT") {
      if (strong(request.headers.get("if-match")) !== tag(text)) return none(412, "changed");
      this.files.set(path, await request.text());
      await this.saving;
      return new Response(null, { status: 204, headers: { etag: tag(this.files.get(path)!) } });
    }
    await this.reading;
    const part = Number(/^bytes=0-(\d+)$/.exec(request.headers.get("range") ?? "")?.[1] ?? NaN) + 1, long = text.length > 8 * 1024 * 1024;
    if (long && !part) return none(413, "too_large");
    return send({ "content-type": path.endsWith(".svg") ? "image/svg+xml" : path.endsWith(".png") ? "image/png" : path.endsWith(".pdf") ? "application/pdf" : path.endsWith(".zip") ? "application/octet-stream" : "text/plain; charset=utf-8", etag: tag(text), "content-disposition": `${query.has("download") ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(path.split("/").at(-1)!)}`, allow: long ? "GET" : "GET, PUT", ...long && { "content-range": `bytes 0-${part - 1}/${text.length}` } }, long ? text.slice(0, part) : text, long ? 206 : 200);
  }

  /** Does what new work needs, and writes down the rest. */
  #layout(change: Change): Response {
    this.typed.push(JSON.stringify(change));
    const pc = this.entities.get("pc") as Pc, id = `new${this.typed.length}`;
    if (change.do === "delete_worktree" && this.dirty.has(change.workspace) && !change.force) return Response.json({ error: { code: "dirty", message: "fatal: contains modified or untracked files, use --force to delete it" } }, { status: 409 });
    if (change.do === "close_workspace" || change.do === "delete_worktree") {
      const { panes } = this.entities.get(`workspace:${change.workspace}`) as Workspace;
      this.put({ ...pc, workspaces: pc.workspaces.filter((one) => one !== change.workspace) });
      for (const pane of panes) this.gone(`pane:${pane}`);
      return Response.json({ pane: null } satisfies Changed);
    }
    const tree = change.do === "new_worktree" ? `/home/me/.herdr/worktrees/shop/${change.branch.replaceAll("/", "-")}` : change.do === "open_worktree" ? change.path : null;
    if (change.do !== "new_workspace" && change.do !== "new_tab" && change.do !== "new_worktree" && change.do !== "open_worktree") return Response.json({ pane: null } satisfies Changed);
    if (this.refuses) return Response.json({ error: { code: this.because, message: this.refuses } }, { status: 409 });
    const before = change.do === "new_tab" ? this.entities.get(`workspace:${change.workspace}`) as Workspace : null, folder = tree ?? ("folder" in change ? change.folder : before?.folder) ?? "";
    const agent = this.agents.find((one) => "start" in change && one.id === change.start?.agent) ?? null, tab = { kind: "tab" as const, id: `${id}-tab`, name: null, shape: { pane: id }, alone: null };
    const home: Workspace = before ? { ...before, panes: [...before.panes, id], tabs: [...before.tabs, tab.id] } : { kind: "workspace", id: `${id}-home`, name: folder.split("/").at(-1)!, folder, panes: [id], tabs: [tab.id] };
    // herdr tells of the terminal before it knows what runs in it
    const first = "start" in change ? change.start?.first : undefined;
    if (agent) setTimeout(() => {
      if (!this.entities.has(`pane:${id}`)) return;
      this.put({ kind: "pane", id, agent, status: "idle", title: agent.name, folder });
      if (first) this.#act(id, "message", { ...first, conversation: null, files: [] } as Message);
    }, 200);
    this.put({ kind: "pane", id, agent: null, status: "idle", title: "sh", folder }, tab, home, before ? pc : { ...pc, workspaces: [...pc.workspaces, home.id] });
    return Response.json({ pane: id } satisfies Changed);
  }

  #act(pane: string, what: string, body: { request: string }): Receipt {
    const { request } = body;
    this.asked.set(request, (this.asked.get(request) ?? 0) + 1);
    const before = this.#receipts.get(request);
    if (before) return before;
    const receipt = this.next?.(request) ?? this.#take(pane, what, body);
    this.next = null;
    this.#receipts.set(request, receipt);
    return receipt;
  }

  #take(pane: string, what: string, body: { request: string }): Receipt {
    const { request } = body;
    const open = [...this.entities.values()].find((entity): entity is Question => entity.kind === "question" && entity.pane === pane) ?? null;
    if (what === "answer") {
      const answer = Answer.parse(body);
      if (open?.id !== answer.question || open.screen?.id !== answer.screen) return { request, result: "gone", now: open };
      this.typed.push(`${pane} answers ${open.id}: ${answer.back ? "back" : [...answer.options, ...answer.text ? [answer.text] : []].join(" ")}`);
      this.onAnswer(open, answer);
    } else if (what === "message") {
      if (open) return { request, result: "refused", why: "question" };
      const message = Message.parse(body), { run } = this.entities.get("pc") as Pc;
      if (message.run !== undefined && run !== undefined && message.run !== run) return { request, result: "refused", why: "conversation" };
      const into = message.conversation === null && !this.unread.has(pane) ? this.chats.get(pane) : undefined;
      if (message.conversation && message.conversation !== this.#conversationOf(pane)) return { request, result: "refused", why: "conversation" };
      const place = into && { conversation: this.#conversationOf(pane), after: into.at(-1)?.id ?? null };
      if (this.viewing.has(pane)) return { request, result: "refused", why: "no_input" };
      const held = this.lines.get(pane);
      if (held !== undefined && held !== message.over && (message.stop !== this.#put.stop || held !== this.#put.line)) return { request, result: "refused", why: "draft", draft: held };
      if (this.lines.delete(pane)) this.typed.push(`${pane} clears ${held}`);
      this.typed.push(`${pane} gets ${[message.text, ...message.files].join(" ")}`);
      this.onMessage(pane, message);
      if (this.opens.has(message.text)) this.viewing.add(pane);
      return { request, result: "delivered", place, ...this.opens.has(message.text) && { opened: true } };
    } else if (what === "model") {
      const to = body as ModelChange, runs = this.runs.get(pane);
      if (open) return { request, result: "refused", why: "question" };
      this.typed.push(`${pane} takes ${"model" in to ? to.model : to.effort}`);
      this.runs.set(pane, "model" in to ? { ...runs, model: { id: to.model, name: this.models.get(pane)!.models.find(({ id }) => id === to.model)!.name } } : { ...runs, effort: to.effort });
      this.change(pane, { chat: `${this.#conversation.get(pane) ?? 0}.runs.${Math.random()}` });
    } else if (what === "key") {
      this.typed.push(`${pane} key ${ChatKey.parse(body).key}`);
    } else if (what === "now") {
      this.typed.push(`${pane} reads now`);
      this.queue(pane, []);
    } else if (what === "later") {
      const wish = Later.parse(body), limit = limitIn(this.chats.get(pane) ?? []);
      if (!("off" in wish) && (limit?.id !== wish.entry || limit.limit.opens === null)) return { request, result: "refused", why: "conversation" };
      this.typed.push(`${pane} ${"off" in wish ? "is not told" : `is told later: ${wish.text}`}`);
      if ("off" in wish) this.later.delete(pane); else this.later.set(pane, limit!.limit.opens! + 120_000);
      this.change(pane, { chat: `${this.#conversation.get(pane) ?? 0}.later.${Math.random()}` });
    } else {
      this.typed.push(`${pane} stops`);
      if (this.goesOn > 0) { this.goesOn -= 1; return { request, result: "unclear" }; }
      this.change(pane, { status: "idle" });
      if (this.back.length > 0) {
        this.#put = { stop: request, line: this.back.map(({ text }) => text).join(" ") };
        this.lines.set(pane, this.#put.line);
        return { request, result: "delivered", back: this.back.splice(0) };
      }
    }
    return { request, result: "delivered" };
  }

  #conversationOf(pane: string): string { return `c${this.#conversation.get(pane) ?? 0}`; }

  /** Of a pane, or of a `helper` of its agent, who works on a `task`. */
  #chat(pane: string, query: URLSearchParams, helper: string | null, task?: Task): Response {
    if (this.unread.has(pane)) return Response.json({ from: "screen", why: this.why, conversation: null, fresh: true, entries: [{ type: "text", id: "terminal", at: null, text: `Only the terminal — ${"an unwrapped wide line from the terminal ".repeat(6)}/shop${"/a-long-folder".repeat(20)} last-word${Array.from({ length: this.rows }, (_, at) => `\nrow ${at}`).join("")}` }], before: null, after: null } satisfies Chat);
    const all = this.chats.get(pane) ?? [], conversation = this.#conversationOf(pane);
    // of one that has become shorter it tells all anew
    const same = query.get("conversation") === conversation && Number(query.get("after")) <= all.length, before = same ? query.get("before") : null, after = same ? query.get("after") : null;
    const end = before === null ? all.length : Number(before);
    // a call without an answer yet is told again until it has one
    const open = all.findIndex((entry) => entry.type === "tool" && entry.ok === null);
    const start = after === null ? Math.max(0, end - this.page) : Number(after);
    return Response.json({
      from: "record", conversation, fresh: before === null && after === null, entries: all.slice(start, end),
      before: after === null && start > 0 ? String(start) : null, after: before === null ? String(open < 0 ? all.length : open) : null,
      ...this.waits.has(pane) && { waits: true }, ...this.clears.has(pane) && { clears: true }, ...this.#queued.get(pane), ...this.later.has(pane) && { later: this.later.get(pane)! }, ...this.runs.has(pane) && { runs: this.runs.get(pane) }, ...this.models.has(pane) && { program: `p${this.entities.has(`pane:${pane}`) ? (this.entities.get(`pane:${pane}`) as Pane).agent?.id : ""}` }, ...helper !== null && { helper }, ...task && { task }, clock: Date.now(),
    });
  }

  /** What it tells, and what each PC `behind` it does. */
  events(query: URLSearchParams, all: ReadonlyMap<string, ScriptedPc>): Response {
    const behind = query.has("others") ? all : new Map<string, ScriptedPc>(), page = query.get("reader") ?? "";
    const encoder = new TextEncoder(), ends: (() => void)[] = [], since = performance.now(), { silences } = this;
    let end = (): void => {};
    return new Response(new ReadableStream<Uint8Array>({
      start: (stream) => {
        const tell = (event: Event | Writing): void => { if (silences === this.silences) stream.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); };
        let leaves: (() => void)[] = [];
        const look = (panes: Look["panes"]): void => {
          for (const leave of leaves) leave();
          leaves = panes.map(({ pc, pane }) => pc ? behind.get(pc)!.#hears(pane, (event) => tell({ ...event, pc })) : this.#hears(pane, tell));
        };
        this.#pages.set(page, look);
        ends.push(() => { look([]); if (this.#pages.get(page) === look) this.#pages.delete(page); });
        const pulse = setInterval(() => { if (!this.hung && silences === this.silences) stream.enqueue(encoder.encode(":\n\n")); }, 1_000);
        end = () => { clearInterval(pulse); for (const leave of ends) leave(); };
        ends.push(this.#listen({ tell, end: () => { end(); stream.close(); } }));
        for (const [id, pc] of behind) if (pc !== this) {
          let away: "" | "on" | "off" | "update" = "", leave = (): void => {};
          const look = (): void => {
            const now = pc.old ? "update" as const : pc.off || pc.hung ? "off" as const : "on" as const;
            if (now === away || performance.now() - since < pc.delayMs) return;
            away = now;
            leave();
            if (now === "on") leave = pc.#listen({ tell: (event) => tell({ ...event, pc: id, ...event.type === "all" && this.watch && { watch: true } } as Event), end: () => { leave(); tell({ type: "away", pc: id, why: away = "off" }); } });
            else tell({ type: "away", pc: id, why: now });
          };
          look();
          const looks = setInterval(look, 100);
          ends.push(() => { clearInterval(looks); leave(); });
        }
      },
      cancel: () => end(),
    }), { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }

  #listen(reader: { tell(event: Event): void; end(): void }): () => void {
    this.#readers.add(reader);
    reader.tell({ type: "all", entities: [...this.entities.values()], ...this.watch && { watch: true } });
    return () => { this.#readers.delete(reader); };
  }

  #tell(event: Event): void { for (const reader of this.#readers) reader.tell(event); }
}

/** Where a /v1 request goes, whether it comes in over a connection or from the demo page itself. */
export function destination(pathname: string) {
  const [, other, path] = /^(?:\/pc\/([^/]+))?(\/v1\/.*)$/.exec(pathname) ?? [];
  const [, looksAt, what] = /^\/v1\/panes\/([^/]+)\/(terminal|browser)$/.exec(path ?? "") ?? [];
  return { other, path, looksAt, what };
}

const ENTRY = /(<script type="module"[^>]* src=")([^"]+)"/, BEFORE = "/next/assets/before.js";
/** The built client and the scripted PCs behind one address, as an Ovis serves them: the first is the PC itself, the others are at /pc/:id. */
export function serve(pcs: () => ReadonlyMap<string, ScriptedPc>, dist: string, port = 0): ReturnType<typeof Bun.serve> {
  const page = async (request: Request): Promise<Response> => {
    const pc = pcs().get("")!;
    // a page that asks whether it is still there takes anything
    if (pc.lacksUntilOpened && request.headers.get("accept")?.startsWith("text/html")) pc.lacks = null;
    const html = await Bun.file(join(dist, "next", "index.html")).text();
    await pc.part("page");
    if (pc.halfPage) return new Response(new ReadableStream({ async pull(to) { to.enqueue("<!doctype html>"); await Bun.sleep(50); to.error(); } }), { headers: { "content-type": "text/html; charset=utf-8" } });
    const now = pc.before ? html.replace(ENTRY, `$1${BEFORE}"`) : html;
    // as a PC serves it (apps/host/routes/static.ts): it says that these screens come first there, and no script that stands in the page itself runs
    return new Response(now.replace("</title>", `</title><meta name="${FIRST}" content="1" />`), { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "script-src 'self' 'wasm-unsafe-eval'" } });
  };
  return Bun.serve<Viewing | Browsing | Telling>({
    port, hostname: "127.0.0.1", idleTimeout: 0,
    async fetch(request, server) {
      const { pathname, search, searchParams } = new URL(request.url);
      pcs().get("")!.came.push(pathname + search);
      const { other, path, looksAt, what } = destination(pathname);
      // whoever is out gets in to none of the PCs behind this one either, by no way
      if (path && pcs().get("")!.dev.signedOut && !pcs().get("")!.off) return Response.json({ error: { code: "token_required", message: "Sign in to use this PC" } }, { status: 401 });
      const pc = looksAt && pcs().get(other ?? ""), pane = decodeURIComponent(looksAt ?? "");
      if (pc) return !pc.off && server.upgrade(request, { data: { ...what === "browser" ? { browser: pc.browser(pane) } : { terminal: pc.terminal(pane) }, query: searchParams } }) ? undefined : new Response(null, { status: 502 });
      // an Ovis from before these screens answers with its page whatever it does not know
      if (pathname === "/" && pcs().get("")!.old) return new Response("<!doctype html><title>Ovis</title>The earlier screens", { headers: { "content-type": "text/html" } });
      if (path && (pcs().get("")!.old || pcs().get("")!.isKeptBack)) return new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
      const news = path === "/v1/events" && request.headers.has("upgrade") ? pcs().get(other ?? "") : undefined;
      if (news && !news.hung && !news.silent) return !news.off && !news.requests && server.upgrade(request, { data: telling(news.events(searchParams, pcs())) }) ? undefined : new Response(null, { status: 502 });
      if (path) return await pcs().get(other ?? "")?.fetch(request, path, searchParams, pcs()) ?? new Response(null, { status: 502 });
      // the first one hands out the page too. One that is an earlier Ovis now is there again
      if (pcs().get("")!.off && !pcs().get("")!.old) return new Response(null, { status: 502 });
      const api = await ScriptedPc.api(request, pcs);
      if (api) return api;
      const file = Bun.file(join(dist, normalize(pathname)));
      if (pathname.startsWith("/next/assets/")) {
        const pc = pcs().get("")!;
        await pc.part(pathname);
        if (pathname === BEFORE) return new Response(`import "${ENTRY.exec(await Bun.file(join(dist, "next", "index.html")).text())![2]}";`, { headers: { "content-type": "text/javascript" } });
        return await file.exists() && !pc.lacks?.test(pathname) ? new Response(file) : new Response(null, { status: 404 });
      }
      // as app.ovis.sh has it, for the way of a phone app
      if (/^\/s\/[^/]+\/~render$/.test(pathname)) return pcs().get("")!.pageHost(null);
      if (pathname.startsWith(FILMS)) return pcs().get("")!.film(pathname.slice(FILMS.length), request.headers.get("range") ?? "");
      if (pathname === "/sw.js") return new Response(Bun.file(join(import.meta.dir, "..", "client", "sw.js")));
      // a browser asks for icons and the like by itself, which a PC has as files
      return /^\/(?:api\/|icons\/|(?!index\.html$)[^/]+\.\w+$)/.test(pathname) ? new Response(null, { status: 404 }) : await page(request);
    },
    websocket: {
      open: (wire) => { if (isLook(wire)) wire.data.terminal.open(wire); else if (isBrowsing(wire)) wire.data.browser.open(wire); else void (wire.data as Telling).tell(wire); },
      message: (wire, message) => { if (isLook(wire)) wire.data.terminal.message(wire, message); else if (isBrowsing(wire)) wire.data.browser.message(wire, message); },
      close: (wire) => { if (isLook(wire)) wire.data.terminal.close(wire); else if (isBrowsing(wire)) wire.data.browser.close(wire); else (wire.data as Telling).over(); },
    },
  });
}

/** What a PC tells over a WebSocket, each part as it comes. */
interface Telling { tell(wire: { send(part: Uint8Array): unknown; close(): void }): Promise<void>; over(): void }
function telling(answer: Response): Telling {
  const parts = answer.body!.getReader();
  return {
    async tell(wire) { for (let part = await parts.read(); part.value; part = await parts.read()) wire.send(part.value); wire.close(); },
    over: () => void parts.cancel(),
  };
}

type Any = Bun.ServerWebSocket<Viewing | Browsing | Telling>;
const isLook = (wire: Any): wire is Bun.ServerWebSocket<Viewing> => "terminal" in wire.data, isBrowsing = (wire: Any): wire is Bun.ServerWebSocket<Browsing> => "browser" in wire.data;
