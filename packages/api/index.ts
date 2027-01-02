import { constants } from "node:fs";
import { access as reads } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { Context } from "../wire/context.ts";
import { PAGE_HOST, pageHeaders } from "../wire/page.ts";
import { Find, type Found, type Lined, Lines } from "../wire/old-lines.ts";
import { Again, type Agents, type AgentUpdates, AlertDevice, type AlertKey, AllowsChange, Answer, COLLIE, CollieAbout, ConversationChange, AsideQuestion, type Awake, type Begun, type Branches, Change, type Changed, type Changes, ChatKey, type Chat, type Commands, type Conversations, type Counting, type Detail, type Entity, type Event, type Failure, type Finds, type Handed, type HeldPages, isCollie, Late, Later as Wish, type Load, LockChange, Look, Message, ModelChange, NewCollie, type Models, MOST_BYTES, Mute, Numbered, type NamedFiles, Now, type OtherPc, OWN_ANSWERS, OWN_CHROME, type Pane, type Question, type Pc, type Piece, type Pin, PinChange, type PutAway, type PutAways, type Receipt, RunAgentUpdate, Seen, Stop, type Stopped, TakeBack, Tapped, Told, type Uploaded, type Work, type Worktrees, type Writing as Written, type Viewing, type Workspace } from "../wire/v1.ts";
import { carried } from "./carried.ts";
import { branches, changes, patch, type Compared } from "./changes.ts";
import { cutsOf, mayClose, mayEnd, refusesEnd, UNREAD } from "./closing.ts";
import { agentOf } from "../agents/index.ts";
import { agentsHere, speaksOf } from "./speaks-all.ts";
import { Alerts, type Source } from "./alerts.ts";
import { Asides } from "./aside.ts";
import { Browsers, type Pages } from "./browser.ts";
import { Refusal } from "./ask.ts";
import { ANEW } from "./herdr-put.ts";
import { Chats } from "./chats.ts";
import { type Chromes, chromesOf } from "./chromes.ts";
import type { Collies } from "./collie.ts";
import { type Begins, BY_CHANGE, type Counts, delivered, isPressed } from "./counts.ts";
import { Far } from "./far.ts";
import { Files, MOST_EDITED, Refused, revoked } from "./files.ts";
import { FilesThere } from "./files-there.ts";
import type { Films } from "./page.ts";
import { GoesOn } from "./goes-on.ts";
import { Later } from "./later.ts";
import { Limits, type Lists } from "./limits.ts";
import { List } from "./list.ts";
import { Locks } from "./locks.ts";
import { Named } from "./named.ts";
import { load } from "./load.ts";
import { intoOf } from "./pulls.ts";
import { type Access, Push } from "./push.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Terminals, type Wired } from "./terminals.ts";
import { Turns } from "./turns.ts";
import { Passed } from "./passed.ts";
import { AgentUpdatesService, type DetectedAgent } from "./updates.ts";
import { allOf, cleaned, keep, Lent, Pieces, truly, whyNotKept } from "./upload.ts";
import { repositoriesIn } from "./repos.ts";
import { baseOf, PULLED, standsAt } from "./worktrees.ts";
import { asking, change as begin, conversations, installed, sweepFirsts, type Tells } from "./work.ts";
import { FarWriting, type Source as Writes, telling, Writing } from "./writing.ts";

/** Ends a stream, or what is about to be typed, when the right to it ends: takes what ends it, answers how to stop waiting for that. */
export type Until = (end: () => void) => () => void;

/** How an answer reaches whoever asks. `films`: where those of a page play for them, null where they reach no address of this PC. `inParts`: what hands it on holds each part of it until that is through, and so gets small ones. */
export interface Way { readonly films?: Films | null; readonly inParts?: boolean }

export interface Next {
  /** Answers a request that was already let in, or null when its path is none of these. `owner`: who asks, as the host knows them; null for the person at this PC. `types`: it may type, not only look, which it is told; what it asks for is let in or refused before. `person`: a person asks for sure, and no agent. */
  fetch(request: Request, until?: Until, owner?: string | null, types?: boolean, person?: boolean, way?: Way): Promise<Response | null>;
  /** Who is to be handed the WebSocket that asks for `url`, or null when there is none there. `owner`: as for `fetch`. */
  socket(url: URL, types: boolean, until?: Until, owner?: string | null, person?: boolean): Wired | null;
  /** Has who looks at the terminal of a pane here let go of it, for another program that wants it: `Terminals.giveWay`. */
  giveWay(own: string): Promise<boolean>;
  /** Why the earlier screens and the SDK are not to end what `look` finds, by the runtime's own ids, as one of it is locked; null where they may. */
  refusesEnd(look: () => Promise<{ panes: readonly string[]; places: readonly string[] }>): Promise<string | null>;
  /** The devices this one tells of what waits. The host has alerts of its own for the earlier screens (`Host.alerts`), which leave to these what they tell (`Alerts.tells`), and take a device back with `drop`. */
  alerts: { has(endpoint: string): boolean; tells(endpoint: string, pc: string | null, pane: string, asks: boolean): boolean; wish(endpoint: string, wishes: AlertDevice["wishes"]): void; drop(endpoint: string): void };
  /** Somebody may have changed a setting of this PC, which nobody asks for while no page is open. */
  chosen(): void;
  /** Ends what it started beside the terminals; over once nothing of it is left. */
  stop(): Promise<void>;
}

/** What the host knows that next/ does not. Without it no allowance is read and nobody is alerted. */
export interface Host {
  /** Whether the accounts' allowance is to be read and shown; null while nobody said so for all devices: each says it for itself then. */
  usage(): boolean | null;
  /** Whether the pull requests of the workspaces are asked for; false where somebody turned them off for this PC. */
  pulls?(): boolean;
  /** Whether a worktree that nobody named is called as the conversation in it; false where somebody turned that off for this PC. */
  callsTrees?(): boolean;
  /** How it is with keeping this PC awake while an agent works. */
  awake?: (() => Promise<Awake>) | undefined;
  /** What an agent is told once the limit that ended its turn is over, where somebody chose that for every one; null where nobody did. */
  goesOn?(): string | null;
  /** Whether this PC has git, where a file of that name may be none. */
  git?(): boolean;
  /** What somebody chose for all their devices of what the new screens know. */
  settings?(): Pc["settings"];
  /** herdr's own `copy_on_select` is off, read anew each time: a mark copies nothing by itself. */
  onlyMarks?(): boolean;
  /** The ids of accounts whose allowance is not to be read, null for all. */
  hidden(): ReadonlySet<string> | null;
  /** The same ids in the order somebody put them in. */
  order(): readonly string[];
  /** Hears what the hub lists, and says by which marks it knows each account there that is hidden: `Limits`. */
  hubLists?: Lists;
  /** Folders with the host's records, beside its own one: nobody reaches into them. */
  kept: readonly string[];
  /** What the owner of a device may do now. */
  access(owner: string | null): Access;
  /** Has `end` called once what the owner may do is over, at once where it is already. Answers how to stop waiting for that. */
  accessEnds?(owner: string | null, end: () => void): () => void;
  /** Nobody wants to hear of this pane, on this PC or on another one. */
  muted(pane: string, pc?: string): boolean;
  /** Keeps whether that is so, by the id today's Ovis has for the pane. When it cannot, the error says why. */
  mute(pane: string, on: boolean, pc?: string): void;
  /** The panes of this PC that today's Ovis had locked, by its ids. */
  locked?(): readonly string[];
  /** What today's list has pinned, and a change to that, with which those go that are `gone`. When it cannot be made, the error says why. */
  pins?: { all(): Pin[]; pin(pin: Pin, on: boolean, gone: (pin: Pin) => boolean, before?: Pin | null): void };
  /** Somebody uses Ovis on a device, `until` then at least: the host's own alerts wait as well. */
  here?(until: number): void;
  /** Whose the finish of a pane of this PC is, and that a person typed into one or read it, which may change that. */
  finish(pane: string): Pane["finish"];
  /** The pane whose agent had this one opened for a task, which the runtime does not know. */
  starter?(pane: string): string | undefined;
  /** What the agent of a pane handed to those of others, or was handed. `takeBack` takes back one that it gave away: false where there is none. */
  tasks?: { of(pane: string): Handed[]; takeBack(pane: string, task: string): Promise<boolean> };
  /** How full the memory of its agent's conversation is, where that and its size are known. It is asked for each pane at each reading of the list: whoever answers has it at hand. */
  context?(pane: string): Context | undefined;
  /** How far its agent is with its plan, where it has one. As for `context`, it is at hand. */
  plan?(pane: string): Pane["plan"];
  /** The page that the pane's agent drives, or else the one it opened last, while it is open. */
  page?(pane: string): Pane["page"];
  /** What a person is to do in a page that the pane's agent handed over, while it waits for that. */
  handed?(pane: string): Pane["handed"];
  /** The pages beside the panes, where this PC has a browser for them. */
  pages?: Pages | undefined;
  /** The Chromes of the person's own, where one can be connected. */
  chromes?: Chromes | undefined;
  typed(pane: string): void;
  /** A person has said something to the agent in that pane: a message, or an answer to what it asked in words of its own. To let it do something says nothing, nor does it to stop it, or to write what is not sent. */
  said?(pane: string): void;
  seen(pane: string): void;
  /** What tells one run of the runtime from the next, where it is known now. */
  run(): string | undefined;
  /** What this PC is by itself, and the other ones it passes requests on to, in the order they are listed. */
  server(): string | undefined;
  others(): OtherPc[];
  /** Asks one of them for `path` of its /v1. `waits`: somebody waits for it, so one that is off is tried again now. */
  ask(pc: string, path: string, signal: AbortSignal, waits: boolean): Promise<Response>;
  /** Says of each that is reached again that it is. */
  onBack?(listener: (pc: string) => void): void;
  /** Says of each pane whose program ended by itself that it did, by the id today's Ovis has for it, and not of one that somebody closed, nor where all ended at once. */
  onEnded?(listener: (pane: string) => void): void;
  counts?: Counts;
  /** Whether this agent, which does everything without asking by itself, is to ask. Where nobody says so it is. */
  asks?(agent: string): boolean;
  /** Words of the host's own on the command of an agent that starts in this folder of the PC, before those that were chosen for it. */
  adds?(agent: string, folder: string): readonly string[];
  /** The agents a restart ended. Today's Ovis keeps that record, and which of them were started again since: both offer the same ones, and none is started twice. */
  stopped?: { offers(): Stopped | undefined; /** Starts none any more once `access` has ended. */ again(asked: Again, access?: AbortSignal): Promise<Begun> };
  /** Installed agent binaries and versions the host already detected, reused by agent update checks. */
  installedAgents?: () => Promise<readonly DetectedAgent[]>;
  /** The alerts of the earlier screens. They know every device, and tell it what these do not know of. `told`: one was told there of the question that the pane asks now; `tell`: it was here. `busy`: somebody uses those screens. */
  alerts?: { subscribed(device: AlertDevice, owner: string | null): void; unsubscribed(endpoint: string): void; told(endpoint: string, pane: string, pc: string | null): boolean; tell(endpoint: string, pane: string, pc: string | null): void; busy(): boolean };
}

const failure = (status: number, code: string, message: string, more: Pick<Failure["error"], "pane"> = {}): Response =>
  Response.json({ error: { code, message, ...more } } satisfies Failure, { status });

/** So long after a device said that somebody uses Ovis there, nothing calls. It says so again every 30 seconds. */
const HERE_MS = 45_000;
/** And so long after it said that they left: who only looks at something else for a moment is still there. */
const LEFT_MS = 10_000;

const MISSING = "There is no such file", isMissing = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
/** Why a file was not given, not written or not compared. */
function refusal(error: unknown): Response {
  if (error instanceof Refused) {
    const answer = failure(error.status, error.code, error.message);
    if (error.tag) answer.headers.set("etag", error.tag);
    return answer;
  }
  const { code } = error as NodeJS.ErrnoException;
  if (isMissing(error)) return failure(404, "not_found", MISSING);
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return failure(403, "not_allowed", "This PC does not allow it");
  return failure(500, "failed", "This could not be read or written");
}

/** Does what somebody asked for, and tells it when their right to that ends. */
async function whileMay(until: Until | undefined, act: (access: AbortSignal) => Promise<Response>): Promise<Response> {
  const access = new AbortController(), over = until?.(() => access.abort());
  try { return await act(access.signal); } finally { over?.(); }
}

/** What everybody may know of the pages that a person has though their pane is gone: that they are there. */
const held = (pages: Pages): Pc["pages"] => { const left = pages.left(); return left.length > 0 ? left.map(({ id, pane }) => ({ id, pane })) : undefined; };

/** Another page, also one of another port of this PC, must not even draw what it cannot read. */
const isForeign = (request: Request): boolean => !["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"));

/** Why git makes or deletes no worktree, by its own words in English, for what a person is told in theirs. */
const BY_GIT = [["no_commits", /invalid reference: HEAD$/m], ["bad_branch", /is not a valid branch name/], ["dirty", /contains modified or untracked files|^dirty_worktree/]] as const;
/** Of the document that an HTML file is drawn in. */
const HOSTS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" };
/** A file for a pane, whole or in pieces. */
const GIVEN = /^\/v1\/panes\/[^/]+\/(?:files|pieces)$/;
/** What is read or written on this PC's own disk. */
const DISK = /^\/v1\/(?:worktrees|files|load|limits|updates|panes\/[^/]+\/(?:files|pieces|changes|commands|model))$/;
const COLLIES = /^\/v1\/collies(?:\/([^/]+)(\/gone)?)?$/;
/** Between two looks whether what a new agent asked is answered. */
const ASKED_MS = 1_000;
/** So many changes of the tabs are known by their numbers. */
const MOST_ANSWERS = 1_000;
const GIVEN_UP = "given up";
const PANE = /^\/v1\/panes\/([^/]+)\/(?:(answer|message|allows|conversation|stop|key|now|later|files|pieces|seen|terminal|browser(?:\/pieces)?|find|lines|commands|changes|model|aside|writing|work|handed|view)|chat(?:\/([^/]+)(?:\/(\d+))?)?)$/;

/**
 * The new Ovis on this PC. The old host serves it at its own port and decides who gets in (apps/host/routes/next-routes.ts).
 * `folder` is where it keeps what must outlive it; without one nothing does. Alerts need it and the `host`. `collie`: whose `runtime`, `chats` and `questions` those given are, where there is one.
 */
export function createNext(runtime: Runtime, folder: string | null = null, host: Host | null = null, chats = new Chats(runtime), questions = new Questions(runtime, chats), list = new List(runtime, runtime.elsewhere ?? hostname(), 1_000, chats, questions, new Rests(runtime, chats, folder && join(folder, "next-seen.json")), folder && host ? new Limits(folder, () => host.usage() ?? list.wantsLimits ? host.hidden() : null, () => host.order(), host.hubLists) : null, host ? (pane) => ({ ...host.muted(pane) && { quiet: true }, finish: host.finish(pane), parent: host.starter?.(pane), context: host.context?.(pane), plan: host.plan?.(pane), page: host.page?.(pane), handed: host.handed?.(pane), asks: host.chromes?.asked(pane) }) : undefined, host ? () => ({ run: host.run(), server: host.server(), others: host.others(), usage: host.usage(), stopped: host.stopped?.offers(), settings: host.settings?.(), only_marks: host.onlyMarks?.() || undefined, pins: host.pins?.all(), chromes: host.chromes?.shown(), ...host.pages && { browses: true, pages: held(host.pages), glances: true } }) : undefined, () => host?.pulls?.() ?? true, new Locks(folder && join(folder, "next-locks"), () => host?.locked?.() ?? []), () => host?.callsTrees?.() ?? true), collie: Collies | null = null): Next {
  const counts = host?.counts, files = new Files([...folder ? [folder] : [], ...host?.kept ?? []]), there = runtime.exec && new FilesThere(runtime.exec);
  const lent = host?.pages && folder ? new Lent(join(folder, "next-page-files")) : null;
  const browsers = host?.pages && new Browsers(host.pages, async (pane, path) => {
    const mine = lent?.takes(path);
    if (mine) return mine;
    if (runtime.elsewhere) throw new Error("The files of that machine are not on this PC");
    // a page may stand here though its pane is gone
    return { path: await files.handed(path, await runtime.running(pane).then(({ folder }) => folder, () => "")) };
  });
  const writing = new Writing(runtime, chats, list, collie?.agentIn);
  collie?.follow(() => void list.news());
  const pieces = new Pieces(join(folder ?? join(tmpdir(), "ovis"), "next-pieces"));
  const asides = new Asides(chats), named = new Named(files.closed);
  /** Keeps a file for `pane` on the machine it is on, and answers its path there; null for one that is too large. */
  const keeps = async (pane: string, name: string, body: ReadableStream<Uint8Array> | null, access: AbortSignal): Promise<string | null> => {
    [name, body] = await truly(name, body, access);
    if (!runtime.put) return await keep((await runtime.running(pane)).folder, name, body, access);
    const file = await allOf(body, access);
    return file && await runtime.put(pane, cleaned(name), file, access);
  };
  /** What agents ask now, as the list has it. An answer to what one asks in words of its own allows it nothing, and says something to it. */
  const asksNow = (is: (one: Question) => boolean): Question | undefined => list.all().entities.find((one): one is Question => one.kind === "question" && is(one));
  const turns = new Turns(), terminals = new Terminals(runtime, turns, (pane, enter) => {
    host?.typed(pane);
    const asks = enter && asksNow((one) => one.pane === pane);
    if (enter && (!asks || asks.prose)) host?.said?.(pane);
  }, folder && join(folder, "next-sizes.json"));
  const firstsIn = folder && join(folder, "next-first");
  if (firstsIn) sweepFirsts(firstsIn);
  const receipts = new Receipts(folder && join(folder, "next-requests.jsonl")), typed = [runtime, questions, chats, receipts, turns, (pane: string) => host?.typed(pane), () => host?.run()] as const, talk = collie ? collie.talk(...typed) : new Talk(...typed);
  const later = new Later(chats, talk, receipts, turns, folder && join(folder, "next-later.json"), (owner) => !host || host.access(owner) === "all", (owner, end) => host?.accessEnds?.(owner, end) ?? (() => {}));
  const goesOn = new GoesOn(list, later, () => host?.goesOn?.() ?? null);
  goesOn.follow();
  const agentUpdates = new AgentUpdatesService(host?.installedAgents ? { detect: host.installedAgents } : {});
  /** What types: each checks its body, and answers with a receipt. */
  const acts: Record<string, (pane: string, body: unknown, access: AbortSignal, request: Request, owner: string | null, person: boolean) => Promise<Receipt> | null> = {
    answer(pane, body, access, _request, _owner, person) {
      const given = Answer.safeParse(body).data;
      if (!given?.question.startsWith(OWN_CHROME)) return given ? talk.answer(pane, given, access, given.back ? undefined : says(pane, person && asksNow(({ id }) => id === given.question)?.prose === true, answered(pane))) : null;
      const { request, question, options: [option, ...more], text, back } = given, said = OWN_ANSWERS.find((one) => one === option);
      if (!said || more.length > 0 || text || back) return null;
      // an agent would let itself in
      if (!person) return Promise.resolve({ request, result: "refused", why: "failed" });
      return receipts.once(request, async () => access.aborted ? { result: "refused", why: "failed" } : host?.chromes?.answers(question, said) ? { result: "delivered" } : { result: "gone", now: null });
    },
    message: (pane, body, access, request, _owner, person) => { const given = Message.safeParse(body); return given.success ? talk.message(pane, given.data, access, says(pane, person, spoken(pane, delivered(counts, request, ["chat_send"])))) : null; },
    model: (pane, body, access, request) => { const given = ModelChange.safeParse(body); return given.success ? talk.model(pane, given.data, access, delivered(counts, request, ["model_change"])) : null; },
    allows: (pane, body, access) => { const given = AllowsChange.safeParse(body); return given.success ? talk.allow(pane, given.data, access) : null; },
    conversation: (pane, body, access) => { const given = ConversationChange.safeParse(body); return given.success ? talk.converse(pane, given.data, access) : null; },
    stop: (pane, body, access, request) => { const given = Stop.safeParse(body); return given.success ? talk.stop(pane, given.data, access, spoken(pane, delivered(counts, request, ["composer_stop"]))) : null; },
    key: (pane, body, access) => { const given = ChatKey.safeParse(body); return given.success ? talk.key(pane, given.data, access) : null; },
    now: (pane, body, access) => { const given = Now.safeParse(body); return given.success ? talk.now(pane, given.data, access) : null; },
    later: (pane, body, access, _request, owner) => { const given = Wish.safeParse(body); return given.success ? later.wish(pane, given.data, owner, access) : null; },
  };
  /** Somebody says something there, or stops it: nothing is to be said there later. */
  const spoken = (pane: string, counted: Begins): Begins => () => { const ends = counted(); return (result) => { ends(result); if (result.result !== "refused") later.drop(pane); }; };
  /** With that a person `has` said something to the agent, as far as it was not refused. */
  const says = (pane: string, has: boolean, begins: Begins): Begins => () => { const ends = begins(); return (result) => { ends(result); if (has && (result.result === "delivered" || result.result === "unclear")) host?.said?.(pane); }; };
  const answered = (pane: string): Begins => () => { const ends = counts?.answering(pane); return ({ result }) => ends?.(result === "delivered"); };

  /** A picture out of a record, which stays what it is: the browser asks for it once. */
  async function picture(request: Request, pane: string, entry: string, n: number, asked: URLSearchParams): Promise<Response> {
    if (isForeign(request)) return failure(403, "cross_site", "Only Ovis itself reads pictures here");
    const found = await chats.picture(pane, asked.get("conversation") ?? "", entry, n, asked.get("helper") ?? undefined).catch(() => null);
    return !found ? failure(404, "not_found", "This entry has no such picture") : new Response(Buffer.from(found.data, "base64"), {
      headers: { "content-type": found.type, "cache-control": "private, max-age=86400, immutable", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-security-policy": "sandbox; default-src 'none'" },
    });
  }

  /** What is said in a pane, or by a helper of its agent. */
  async function chat(pane: string, entry: string | undefined, asked: URLSearchParams): Promise<Response> {
    const [conversation, before, after, helper] = ["conversation", "before", "after", "helper"].map((name) => asked.get(name) ?? undefined);
    try {
      if (!entry) {
        const from = { conversation, before, after, once: asked.has("once") }, read = helper === undefined ? await chats.read(pane, from) : await chats.helper(pane, helper, from);
        return read ? Response.json({ ...read, clock: Date.now() } satisfies Chat) : failure(404, "not_found", `The agent of ${pane} has no such helper, or is in another conversation`);
      }
      const detail = await chats.detail(pane, conversation ?? "", entry, helper);
      if (detail) return Response.json(detail satisfies Detail);
    } catch { /* no such pane, or a place that is none */ }
    return failure(404, "not_found", entry ? "This entry is not in the pane's conversation" : `There is no chat of ${pane}`);
  }

  /** A file or a folder of this PC, or of the machine it stands for. */
  async function file(request: Request, asked: URLSearchParams, until: Until | undefined, { films = null, inParts = false }: Way): Promise<Response> {
    if (isForeign(request)) return failure(403, "cross_site", "Only Ovis itself reads files here");
    const path = asked.get("path") ?? "", pane = asked.get("pane"), access = new AbortController(), done = until?.(() => access.abort());
    try {
      const folder = pane === null ? null : (await runtime.running(pane)).folder;
      if (request.method === "GET") {
        const range = request.headers.get("range"), known = request.headers.get("if-none-match");
        const read = (path: string): Promise<Response> => there ? there.read(asked, folder, { range, known, until }) : asked.has("page") ? files.page(path, folder, known, films) : files.read(path, folder, { range, known, download: asked.has("download"), anyLetters: asked.has("letters"), until, inParts });
        const answer = await read(path).catch(async (error: unknown) => {
          if (folder === null || !isMissing(error)) throw error;
          const written = asked.get("named"), ending = (below: string, end: string): Promise<string[]> => named.ending(below, end);
          let meant = await files.meant(path, folder, written, ending);
          // an agent names what it keeps beside the project from there
          const beside = meant.files.length === 0 && pane !== null && written !== null ? await chats.scratch(pane).catch(() => null) : null;
          if (beside !== null) meant = await files.meant(written!, beside, written, ending);
          const [one] = meant.files;
          // it may have been written while the others were looked for
          return await read(one !== undefined && meant.files.length === 1 && asked.has("meant") ? one : path).catch((error: unknown) => {
            if (!isMissing(error)) throw error;
            return Response.json({ error: { code: "not_found", message: MISSING, files: meant.files, ...meant.more && { more: true } } } satisfies Failure, { status: 404 });
          });
        });
        if (!access.signal.aborted) return answer;
        await answer.body?.cancel();
        throw revoked();
      }
      if (request.headers.get("if-none-match") === "*") {
        const etag = await files.make(path, folder, asked.has("folder") ? "folder" : "file", access.signal);
        named.forget();
        return new Response(null, { status: 201, headers: etag ? { etag } : {} });
      }
      const tag = request.headers.get("if-match");
      if (!tag) return failure(428, "no_tag", "Say with If-Match which text this one follows");
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const part of request.body ?? []) {
        size += part.length;
        if (size > MOST_EDITED) return failure(413, "too_large", "This text is too long to edit here");
        parts.push(part);
      }
      const etag = await files.write(path, folder ?? "", tag, Buffer.concat(parts), access.signal);
      counts?.used(request, ["file_save"]);
      return new Response(null, { status: 204, headers: { etag } });
    } catch (error) { return refusal(error); } finally { done?.(); }
  }

  const comparedIn = (asked: URLSearchParams): Compared => { const of = asked.get("of"); return of === "branch" && asked.get("base") ? { branch: asked.get("base")! } : of === "branch" || of === "staged" ? of : of === "commits" ? { base: asked.get("base") ?? "", head: asked.get("head") ?? "" } : "files"; };
  /** What changed in the pane's repository, or in one file of it. */
  async function changed(pane: string, asked: URLSearchParams): Promise<Response> {
    try {
      const { folder } = await runtime.running(pane), path = asked.get("path");
      if (host?.git?.() === false) return failure(409, "git_unavailable", "git is not installed on this PC");
      if (asked.has("branches")) return Response.json({ branches: await branches(folder, files) } satisfies Branches, { headers: { "cache-control": "no-store" } });
      if (path === null) return Response.json(await changes(folder, comparedIn(asked), files, (branch, root) => intoOf(list.all().entities, branch, root)) satisfies Changes, { headers: { "cache-control": "no-store" } });
      return new Response(await patch(folder, asked.get("from") ?? "", path, asked.get("was"), files, asked.get("to")), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    } catch (error) { return refusal(error); }
  }

  async function search(pane: string, asked: URLSearchParams): Promise<Response> {
    const words = asked.get("words") ?? "";
    if (!words.trim() || words.length > 200) return failure(400, "invalid", "Say with `words` what to look for, in 200 letters at most");
    const finds = await chats.search(pane, words, asked.get("conversation") ?? undefined, asked.get("before") ?? undefined).catch(() => undefined);
    return finds ? Response.json(finds satisfies Finds) : finds === null ? failure(409, "gone", "The pane is in another conversation, or in none that is written down") : failure(404, "not_found", `There is no chat of ${pane}`);
  }

  /** Where that workspace works, as the list has it. */
  const worksIn = (id: string): string | undefined => {
    const { entities } = list.all(), own = entities.find((one) => one.kind === "workspace" && one.id === id) as Workspace | undefined;
    return own?.checkout || own?.folder || entities.flatMap((one) => one.kind === "pane" && one.id === own?.panes[0] ? [one.folder] : [])[0] || undefined;
  };
  async function fromBase(wanted: Extract<Change, { do: "new_worktree" | "new_tab" }>, named: string, access: AbortSignal | undefined): Promise<string | null> {
    const still = (): void => { if (access?.aborted) throw revoked(); };
    // one that was opened a moment ago is not in the list yet
    if (PULLED.test(named) && !worksIn(wanted.workspace)) { await list.news(); still(); }
    const folder = ("repository" in wanted ? wanted.repository : undefined) ?? worksIn(wanted.workspace);
    if (wanted.do === "new_worktree") { const base = await baseOf(folder, wanted.branch, named); still(); return runtime.change({ ...wanted, base }, access); }
    await standsAt(folder, named);
    still();
    const { base: _, ...tab } = wanted;
    return inOrder.change(tab, access);
  }

  /** The pane that has the id now may be another one than somebody saw. */
  const mayBe = (wanted: Change): void => { const now = host?.run(); if ("run" in wanted && wanted.run !== undefined && now !== undefined && wanted.run !== now) throw new Error(ANEW); };
  /** What became of a change, by its number: the same one again is not done again. Not kept over a new start of Ovis, for a move says what the person saw. */
  const numbers = new Map<string, Promise<Response | null>>(), /** Those that are answered, the first one first: one on its way is never forgotten. */ kept: string[] = [];
  let changing: Promise<unknown> = Promise.resolve();
  /** Changes the tabs one after the other: each change finds what the last one left. None waits for an agent that another one starts, nor for git. */
  const inTurn = (wanted: Change, access?: AbortSignal, gone?: AbortSignal): Promise<string | null> => {
    if ((wanted.do === "new_worktree" || wanted.do === "new_tab") && wanted.base) return fromBase(wanted, wanted.base, access);
    if (wanted.do === "new_worktree") return runtime.change(wanted, access);
    if (wanted.do === "delete_worktree") return mayEnd(wanted, list).then(() => runtime.change(wanted, access));
    const done = changing.then(async () => { if (access?.aborted) throw revoked(); if (gone?.aborted) throw new Refusal("Whoever asked for it has gone", GIVEN_UP); mayBe(wanted); await mayClose(wanted, runtime, list, chats, turns); await mayEnd(wanted, list); return runtime.change(wanted, access, () => mayBe(wanted)); });
    changing = done.catch(() => {});
    return done;
  };
  const inOrder: Runtime = { ...runtime, change: (wanted, access) => inTurn(wanted, access) };
  // what lies on this PC is nothing to an agent that starts on another machine
  const adds = (agent: string, place: string): readonly string[] => runtime.elsewhere ? [] : host?.adds?.(agent, place) ?? [], ownFolder = runtime.elsewhere ? null : folder;
  const passed = new Passed();
  let isOver = false;
  collie?.hands(async ({ name, agent, folder: place, text }) => {
    const never = new AbortController().signal, first = { request: crypto.randomUUID(), text };
    const went: Parameters<Tells["went"]>[1][] = [];
    // in the next one its pane and its terminal may be another agent's
    const before = host?.run();
    const pane = await begin(inOrder, { do: "new_workspace", folder: place, name, start: { agent, first } }, turns, never, asking(folder, (one) => host?.asks?.(one) ?? true), { place: firstsIn, went: (_, how) => void went.push(how) }, adds);
    void list.news();
    if (!pane) throw new Error("No terminal was opened for it.");
    const run = host?.run() ?? before;
    /** The terminal in the pane, null where that is gone and undefined where it cannot be seen now. */
    const termNow = (): Promise<string | null | undefined> => runtime.read().then(({ panes }) => panes.find(({ id }) => id === pane)?.term ?? null, () => undefined);
    let term = await termNow();
    for (let look = 0; look < 5 && term === undefined && !isOver; look += 1) { await Bun.sleep(ASKED_MS); term = await termNow(); }
    // started anew while it was being opened: nobody knows in which of the two it is
    if (before !== undefined && run !== before) term = null;
    const opened = { pane, ...term && { term }, ...run !== undefined && { run } };
    if (went.includes("told")) { talk.begun(first.request, true); return { ...opened, told: true }; }
    /** What it asks first, as whether to trust the folder, is the person's to answer: it is told once that is gone. */
    const tell = async (request: string): Promise<boolean> => {
      if (!term) return false;
      const receipt = await talk.first(pane, { request, text, files: [], agent, term, run }, never);
      if (receipt.result !== "refused") return true;
      if (receipt.why !== "question") return false;
      for (; !isOver; await Bun.sleep(ASKED_MS)) {
        const now = await termNow();
        if (now === undefined) continue;
        // the id of a pane can be given to another one, which is not to be told this
        if (now !== term) return false;
        const look = await questions.look(pane).catch(() => undefined);
        if (look === null) return false;
        if (look && !look.question) return tell(crypto.randomUUID());
      }
      return false;
    };
    return { ...opened, told: tell(first.request) };
  }, () => host?.run());
  async function change(request: Request, access: AbortSignal, until: Until | undefined): Promise<Response> {
    const asked: unknown = await request.json().catch(() => null), { data: numbered } = Numbered.safeParse(asked), gone = (): Response => failure(409, "not_done", "Whoever asked for it has gone");
    if (!numbered) return await changeOnce(asked, request, access, until) ?? gone();
    // one that was given up before its turn was not done, and begins now
    // another change by the same number is another change
    const number = `${numbered.request} ${Bun.hash(JSON.stringify(Change.safeParse(asked).data ?? asked))}`;
    for (let before; (before = numbers.get(number));) { const answer = await before; if (answer) return answer.clone(); }
    const answer = changeOnce(asked, request, access, until);
    numbers.set(number, answer);
    const said = await answer.catch((error: unknown) => { numbers.delete(number); throw error; });
    if (said) { if (kept.push(number) > MOST_ANSWERS) numbers.delete(kept.shift()!); return said.clone(); }
    numbers.delete(number);
    return gone();
  }
  /** null: whoever asked had gone before its turn came, and nothing was done. */
  async function changeOnce(asked: unknown, request: Request, access: AbortSignal, until: Until | undefined): Promise<Response | null> {
    // the workspace or the tab is there, also where no agent could be started in it
    let made: string | null = null;
    const counted: Runtime = { ...inOrder, async change(wanted, signal) { const pane = made = await inTurn(wanted, signal, wanted.do === "put" || wanted.do === "own_tab" ? request.signal : undefined); counts?.used(request, [BY_CHANGE[wanted.do]]); return pane; } };
    try {
      const wanted = Change.safeParse(asked);
      if (!wanted.success) return failure(400, "invalid", "This is no change of a layout");
      const firsts: Parameters<Tells["went"]>[] = [], tells: Tells = { place: ownFolder && firstsIn, went: (...one) => { firsts.push(one); } };
      if ("repository" in wanted.data && wanted.data.repository !== undefined) await isInside(wanted.data.workspace, wanted.data.repository);
      const pane = await begin(counted, wanted.data, turns, access, asking(ownFolder, (agent) => host?.asks?.(agent) ?? true), tells, adds);
      for (const [first, how] of pane ? firsts : []) {
        const expect = (): void => { list.expect(pane!); writing.expect(pane!); void list.refresh(); };
        if (how !== "later") talk.begun(first.request, how === "told");
        if (how === "told") { counts?.used(request, ["chat_send"]); expect(); }
        if (how !== "later") continue;
        // it goes on after this answer, for as long as its device may type
        const may = new AbortController(), ends = until?.(() => may.abort());
        void talk.first(pane!, { ...first, files: [], agent: "start" in wanted.data ? wanted.data.start?.agent : undefined }, may.signal, spoken(pane!, delivered(counts, request, ["chat_send"]))).then(({ result }) => { if (result !== "refused") expect(); }).finally(() => ends?.());
      }
      if ("start" in wanted.data && wanted.data.start?.resume) counts?.used(request, ["session_resume"]);
      return Response.json({ pane } satisfies Changed);
    } catch (error) {
      if (error instanceof Refused) return refusal(error);
      if (error instanceof Refusal && error.kind === GIVEN_UP) return null;
      if (error instanceof Refusal && error.kind === "unsure") return failure(504, "unsure", error.message);
      const cuts = error instanceof Refusal ? cutsOf(error.kind) : undefined;
      if (cuts) return failure(409, cuts, (error as Refusal).message);
      const why = (error instanceof Error ? error.message : String(error)).replace(/^worktree\.\w+: /, ""), kind = error instanceof Refusal ? error.kind : undefined;
      return failure(409, BY_GIT.find(([, words]) => words.test(why) || (kind && words.test(kind)))?.[0] ?? "not_done", why, made === null ? {} : { pane: made });
    } finally {
      // what is being read since before the change does not have it
      void list.news();
    }
  }

  /** Refuses a repository that is not one of those inside the folder of that workspace. */
  async function isInside(workspace: string, repository: string): Promise<void> {
    // one that was opened a moment ago is not in the list yet
    if (!worksIn(workspace)) await list.news();
    const folder = worksIn(workspace), own = list.all().entities.find((one) => one.kind === "workspace" && one.id === workspace) as Workspace | undefined;
    // one that is in a repository itself has that, and none beside or below it
    if (!folder || own?.repo || !(await repositoriesIn(folder)).some(({ path }) => path === repository)) throw new Error(`${repository} is no Git repository of this workspace`);
  }
  async function worktrees(workspace: string | null, repository: string | null): Promise<Response> {
    if (!workspace || !runtime.worktrees) return failure(400, "invalid", "Say of which workspace");
    const own = list.all().entities.find((one) => one.kind === "workspace" && one.id === workspace) as Workspace | undefined, folder = worksIn(workspace);
    try {
      if (repository !== null) await isInside(workspace, repository);
      else if (own?.worktrees === "inside" && folder) return Response.json({ worktrees: [], repositories: await repositoriesIn(folder) } satisfies Worktrees, { headers: { "cache-control": "no-store" } });
      return Response.json({ worktrees: await runtime.worktrees(workspace, repository ?? undefined) } satisfies Worktrees, { headers: { "cache-control": "no-store" } }); }
    catch (error) { return failure(409, "not_done", error instanceof Error ? error.message : String(error)); }
  }

  /** Starts agents again that a restart ended, or lets them be. */
  async function again(request: Request, access: AbortSignal): Promise<Response> {
    const asked = Again.safeParse(await request.json().catch(() => null));
    if (!asked.success) return failure(400, "invalid", "This names no agents to start again");
    if (!host?.stopped) return failure(404, "not_found", "Nobody here knows what a restart ended");
    if (access.aborted) return refusal(revoked());
    const done = await host.stopped.again(asked.data, access);
    if (!asked.data.counted && done.panes.some(({ result }) => result === "started")) counts?.used(request, ["stopped_restore"]);
    void list.refresh();
    return Response.json(done satisfies Begun);
  }

  /** Both scroll the pane for everybody, and so end with the right to that. */
  async function old(what: "find" | "lines", pane: string, request: Request, until: Until | undefined): Promise<Response> {
    if (!runtime.find || !runtime.lines) return failure(404, "not_found", "Whoever looks at a terminal of this runtime has its old lines, and finds it there");
    const access = new AbortController(), over = until?.(() => access.abort());
    try {
      const said = await request.json().catch(() => null), signal = AbortSignal.any([access.signal, request.signal]), find = what === "find" ? Find.safeParse(said).data : undefined, lines = what === "lines" ? Lines.safeParse(said).data : undefined;
      if (find) return Response.json(await runtime.find(pane, find, signal) satisfies Found);
      return lines ? Response.json(await runtime.lines(pane, lines, signal) satisfies Lined) : failure(400, "invalid", "This is nothing to look for there");
    } catch { return access.signal.aborted ? refusal(revoked()) : failure(409, "not_done", `${pane} could not be searched now`); } finally { over?.(); }
  }

  async function commands(pane: string): Promise<Response> {
    const known = await chats.find(pane).then(({ agent, folder, processes, chat }) => agent?.commands?.(isAbsolute(folder) ? folder : homedir(), processes, chat?.record)).catch(() => null);
    return known ? Response.json({ commands: known } satisfies Commands) : failure(404, "not_found", `Nobody knows the commands of ${pane}`);
  }

  async function models(pane: string, program: string | null): Promise<Response> {
    const known = await runtime.state(pane).then((state) => state && agentOf(state.agent)?.models).catch(() => null), listed = await known?.list();
    // another one that came meanwhile has others
    if (await chats.program(pane).catch(() => undefined) !== program) return failure(409, "gone", "Another program runs there now");
    return known && listed?.length ? Response.json({ models: listed, ...known.keeps && { keeps: true } } satisfies Models)
      : failure(known ? 502 : 404, known ? "not_told" : "not_found", known ? "The program did not say which models it has" : `The model of ${pane} is chosen in its terminal`);
  }

  /** What a program offers that is not started yet. */
  async function modelsOf(id: string): Promise<Response> {
    const known = runtime.elsewhere ? undefined : agentOf(id)?.models, listed = await known?.list();
    return known && listed?.length ? Response.json({ models: listed, ...known.keeps && { keeps: true } } satisfies Models) : failure(known ? 502 : 404, known ? "not_told" : "not_found", `Nobody knows the models of ${id}`);
  }

  /** The lists of the other PCs, with the accounts and without. */
  const lists = new Map<string, Far>();
  const far = (id: string, usage: string): Far => {
    const known = lists.get(id + usage) ?? new Far(id, (signal, waits) => host!.ask(id, `/v1/events${usage}`, signal, waits), (pane) => host!.muted(pane, id));
    lists.set(id + usage, known);
    return known;
  };
  host?.onEnded?.((pane) => { list.ended(pane); });
  host?.onBack?.((pc) => { for (const usage of ["", "?usage"]) lists.get(pc + usage)?.wake(); });

  /** Whether somebody wants to hear of a pane, which everybody is told at once. */
  async function mute(request: Request): Promise<Response> {
    const given = Mute.safeParse(await request.json().catch(() => null));
    if (!given.success || !host) return failure(400, "invalid", "This mutes no pane");
    const { pane, on, pc } = given.data;
    if (pc !== undefined && !host.others().some(({ id }) => id === pc)) return failure(404, "not_found", "There is no such PC here");
    // it may be kept, and something that follows from it not
    try { host.mute(pane, on, pc); } catch (error) { return failure(500, "failed", error instanceof Error ? error.message : String(error)); } finally {
      void list.news();
      for (const one of lists.values()) one.heed();
    }
    return new Response(null, { status: 204 });
  }

  /** Locks an agent, or lets go of it, which everybody is told at once. */
  async function lock(request: Request): Promise<Response> {
    const given = LockChange.safeParse(await request.json().catch(() => null));
    if (!given.success) return failure(400, "invalid", "This locks no pane");
    const { pane: id, on } = given.data;
    // it may have been opened a moment ago, or another terminal may stand there by now
    await list.news();
    if (list.isStale) return failure(500, "failed", UNREAD);
    const pane = list.pane(id);
    if (!pane) return failure(404, "not_found", "There is no such pane any more");
    try { list.locks.set(pane, on); } catch (error) { return failure(500, "failed", error instanceof Error ? error.message : String(error)); } finally { void list.news(); }
    return new Response(null, { status: 204 });
  }

  /** Pins a workspace or an agent, or no more, which everybody is told at once. */
  async function pin(request: Request): Promise<Response> {
    const given = PinChange.safeParse(await request.json().catch(() => null));
    if (!given.success || !host?.pins) return failure(400, "invalid", "This pins nothing");
    await list.refresh();
    const { entities } = list.all(), there = new Set(entities.flatMap((entity) => entity.kind === "pane" ? `pane ${entity.own ?? entity.id}` : entity.kind === "workspace" ? `workspace ${entity.id}` : []));
    // herdr gives an id out again, whose pin would then be another one's. Of the panes of another PC nobody here knows that they are closed
    const gone = ({ pc, kind, id }: Pin): boolean => pc === undefined && !list.isStale && !there.has(`${kind} ${id}`);
    try { host.pins.pin(given.data.pin, given.data.on, gone, given.data.before); } catch (error) { return failure(500, "failed", error instanceof Error ? error.message : String(error)); } finally { void list.news(); }
    // an Ovis from before does not know `before`, and says nothing of it
    return given.data.before === undefined ? new Response(null, { status: 204 }) : Response.json({ placed: true });
  }

  /** What the agents of the other PCs write. */
  const farWriting = new Map<string, FarWriting>();
  const writes = (pc?: string): Writes => {
    if (pc === undefined) return writing;
    const known = farWriting.get(pc) ?? new FarWriting((path, signal) => host!.ask(pc, path, signal, false));
    farWriting.set(pc, known);
    return known;
  };
  /** By who asked for a stream and its name, what tells it which chats its page shows. */
  const readers = new Map<string, (panes: Look["panes"]) => void>();
  async function look(request: Request, owner: string | null): Promise<Response> {
    const given = Look.safeParse(await request.json().catch(() => null)), reader = given.success && readers.get(`${owner} ${given.data.reader}`);
    if (!given.success) return failure(400, "invalid", "This is no look at chats");
    if (!reader) return failure(404, "not_found", "There is no such stream any more");
    const others = host?.others() ?? [];
    reader(given.data.panes.filter(({ pc }) => pc === undefined || others.some(({ id }) => id === pc)));
    return new Response(null, { status: 204 });
  }

  /** By the page that says so, until when somebody uses Ovis on it. */
  const using = new Map<string, number>(), here = (): number => Math.max(-Infinity, ...using.values());
  const push = folder !== null && host ? new Push(folder, (owner) => host.access(owner)) : null;
  const calling = (): Source[] => [{ id: null, name: hostname(), server: host!.server(), listen: (listener) => list.listen(listener) },
    ...host!.others().map((pc): Source => ({ ...pc, listen: (listener) => far(pc.id, "").listen(listener) }))];
  const alerts = push && new Alerts(push, join(folder!, "next-called.json"), calling, () => Date.now() < here() || host!.alerts?.busy() === true, counts, host!.alerts);
  alerts?.follow();

  async function alert(request: Request, endpoint: string | null, owner: string | null): Promise<Response> {
    if (!push || !alerts) return failure(404, "not_found", "This PC sends no alerts");
    if (request.method === "GET") return Response.json({ key: push.key(), ...endpoint && push.refused(endpoint, owner) ? { refused: true } : {} } satisfies AlertKey);
    if (request.method === "DELETE") { if (push.unsubscribe(endpoint ?? "", owner)) host!.alerts?.unsubscribed(endpoint!); }
    else if (request.method === "PUT") {
      const given = AlertDevice.safeParse(await request.json().catch(() => null));
      const result = given.success ? push.subscribe(given.data, owner) : "invalid";
      if (result !== "taken") return result === "gone" ? failure(410, "gone", "The push service has given this address up") : failure(400, "invalid", "This is no device for alerts");
      host!.alerts?.subscribed(given.data!, owner);
    } else return failure(405, "method_not_allowed", "Use GET, PUT or DELETE");
    alerts.follow();
    return new Response(null, { status: 204 });
  }

  const isAgent = (id: string | undefined): boolean => id === undefined || speaksOf(id) !== undefined;
  /** The Collies: one more, another name for one, one less, and those that were put away. */
  async function dogs(request: Request, id: string | undefined, goes: boolean, drives: boolean): Promise<Response> {
    if (!collie) return failure(404, "not_found", "There is no Collie here");
    if (request.method === "GET" && id === undefined) return Response.json({ away: collie.away, agents: await agentsHere() } satisfies PutAways, { headers: { "cache-control": "no-store" } });
    if (request.method !== "POST") return failure(405, "method_not_allowed", "Use POST");
    if (!drives) return failure(403, "read_only", "This device can only watch");
    const body = goes ? null : await request.json().catch(() => null);
    try {
      if (id === undefined) {
        const given = NewCollie.safeParse(body);
        if (!given.success || !isAgent(given.data.agent)) return failure(400, "invalid", "A Collie needs a name of one line, up to 40 signs, a purpose of up to 500, and an agent that it can be");
        const made = await collie.make(given.data);
        return made === "working" ? failure(409, "working", "Another Collie is at work") : Response.json(made satisfies Changed);
      }
      if (goes && id === COLLIE) return failure(400, "invalid", "The first Collie stays");
      if (goes) {
        if (!collie.has(id) && !collie.away.some((one) => one.id === id)) return failure(404, "gone", "This Collie is not there any more");
        const went = await collie.putAway(id);
        return typeof went === "string" ? failure(409, went, went === "working" ? "It is still working" : "It waits for an answer") : Response.json(went satisfies PutAway);
      }
      if (!collie.has(id)) return failure(404, "gone", "This Collie is not there any more");
      const given = CollieAbout.safeParse(body);
      if (!given.success || !isAgent(given.data.agent)) return failure(400, "invalid", "A Collie needs a name of one line, up to 40 signs, a purpose of up to 500, and an agent that it can be");
      const busy = await collie.change(id, given.data);
      return busy ? failure(409, busy, busy === "working" ? "It is still working" : "It waits for an answer") : Response.json({ pane: id } satisfies Changed);
    } catch (error) { return failure(500, "failed", error instanceof Error ? error.message : String(error)); } finally { void list.refresh(); }
  }

  /** What a page went on without, for who looks into the log. */
  async function late(request: Request, drives: boolean): Promise<Response> {
    const given = Late.safeParse(await request.json().catch(() => null)).data;
    if (!given) return failure(400, "invalid", "Nothing was late");
    if (!drives) return failure(403, "read_only", "This device can only watch");
    console.warn(`late: a page went on without "${given.what}" after ${given.ms} ms (${request.headers.get("user-agent")?.slice(0, 200)})`);
    return new Response(null, { status: 204 });
  }

  /** What a page tells of itself, and whether somebody has to be told first what is counted. */
  async function count(request: Request, drives: boolean): Promise<Response> {
    const told = Told.safeParse(await request.json().catch(() => null));
    if (!told.success) return failure(400, "invalid", "This is nothing to count");
    const { used = [], shown, since, seen, off, opened, settings } = told.data;
    // the word of a page that has not heard yet that somebody turned the counts off: the answer says so, and it is told again
    const stale = since !== undefined && since !== counts?.now().since;
    if (off && !drives) return failure(403, "read_only", "This device can only watch");
    if (drives) {
      // what comes with the word that the notice was seen is from before it
      if (off) counts?.off(); else if (seen !== undefined) counts?.told(seen); else if (since !== undefined && !stale) counts?.used(request, used.filter(isPressed), shown);
    }
    if (opened !== undefined && !stale) counts?.opened(request, opened);
    if (drives && opened !== undefined && settings && since !== undefined && !stale) counts?.settings(opened, settings);
    const { untold, since: now } = counts?.now() ?? { untold: false, since: null };
    return Response.json({ untold: untold && drives, since: drives ? now : null } satisfies Counting);
  }

  /** What is open, as it changes: over a request, or `carried` over a WebSocket. */
  function news(asked: URLSearchParams, until: Until | undefined, owner: string | null, types: boolean): Response {
    const wanted = asked.has("usage");
    const others = (shown: boolean): Far[] => asked.has("others") ? host?.others().map(({ id }) => far(id, shown ? "?usage" : "")) ?? [] : [];
    return events(list, until, types, { wanted, shown: () => host?.usage() ?? wanted }, others, writes, (look) => {
      const named = (as: string): string => `${owner} ${asked.get(as)}`, reader = named("reader"), before = named("before");
      // it lost that one, which may not know it yet
      readers.get(before)?.([]);
      readers.delete(before);
      if (asked.has("reader")) readers.set(reader, look);
      // the page may have come again by that name before this one was known to be over
      return () => { if (readers.get(reader) === look) readers.delete(reader); };
    });
  }

  return {
    alerts: { has: (endpoint) => push?.has(endpoint) ?? false, tells: (...asked) => alerts?.tells(...asked) ?? false, wish(endpoint, wishes) { push?.wish(endpoint, wishes); }, drop(endpoint) { push?.drop(endpoint); alerts?.follow(); } },
    chosen: () => goesOn.follow(),
    async stop() { isOver = true; goesOn.stop(); talk.end(); const left = collie?.stop(); alerts?.end(); terminals.stop(); later.stop(); agentUpdates.stop(); await Promise.all([left, asides.stop()]); },
    giveWay: (own) => terminals.giveWay(own),
    refusesEnd: (look) => refusesEnd(look, list),
    socket({ pathname, searchParams }, types, until, owner = null, person = false) {
      if (pathname === "/v1/events") return carried(() => news(searchParams, until, owner, types));
      const [, pane, what] = PANE.exec(pathname) ?? [];
      return what === "terminal" ? terminals.connect(decodeURIComponent(pane!), searchParams, types, until, person)
        : what === "browser" ? browsers?.connect(decodeURIComponent(pane!), searchParams, types, until) ?? null : null;
    },
    async fetch(request, ends, owner = null, types = true, person = false, way = {}) {
      const { pathname, searchParams } = new URL(request.url), until = passed.until(ends, owner, searchParams.get("access"));
      if (!pathname.startsWith("/v1/")) return null;
      const use = (method: string): Response | null => request.method === method ? null : failure(405, "method_not_allowed", `Use ${method}`);
      if (pathname === "/v1/events") return use("GET") ?? news(searchParams, until, owner, types);
      if (pathname === "/v1/mute") return use("POST") ?? mute(request);
      if (pathname === "/v1/lock") return use("POST") ?? lock(request);
      if (pathname === "/v1/pin") return use("POST") ?? pin(request);
      if (pathname === "/v1/access/ended") return use("POST") ?? (passed.ended(owner, searchParams.get("access") ?? "") ? new Response(null, { status: 204 }) : failure(400, "invalid", "Say with `access` whose"));
      if (pathname === "/v1/look") return use("POST") ?? look(request, owner);
      if (pathname === "/v1/pages") return use("POST") ?? Response.json({ pages: host?.pages?.left().map(({ id, url, title }) => ({ id, url, title })) ?? [] } satisfies HeldPages, { headers: { "cache-control": "no-store" } });
      if (pathname === "/v1/chromes") {
        if (!host?.chromes) return failure(404, "not_found", "No Chrome can be connected to this PC");
        const access = new AbortController(), done = until?.(() => access.abort());
        try {
          const answer = await chromesOf(host.chromes, request, types, person, access.signal);
          if (request.method === "POST") void list.news();
          return answer ?? refusal(revoked());
        } finally { done?.(); }
      }
      const reachesThere = request.method === "GET" ? there && pathname === "/v1/files" : runtime.put && GIVEN.test(pathname);
      if (runtime.elsewhere && DISK.test(pathname) && !reachesThere) return failure(404, "elsewhere", "The files of that machine are not on this PC");
      if (pathname === "/v1/layout") return use("POST") ?? whileMay(until, (access) => change(request, access, until));
      if (pathname === "/v1/stopped") return use("POST") ?? whileMay(until, (access) => again(request, access));
      if (pathname === "/v1/limits") return use("GET") ?? list.readLimits().then(() => new Response(null, { status: 204 }));
      if (pathname === "/v1/awake") return use("GET") ?? (host?.awake ? Response.json(await host.awake() satisfies Awake, { headers: { "cache-control": "no-store" } }) : failure(404, "not_found", "Nothing keeps this PC awake"));
      if (pathname === "/v1/load") return use("GET") ?? Response.json(await load() satisfies Load, { headers: { "cache-control": "no-store" } });
      if (pathname === "/v1/updates") {
        if (!types) return failure(403, "read_only", "This device can only watch");
        if (request.method === "GET") return Response.json(await agentUpdates.list(searchParams.get("fresh") === "1") satisfies AgentUpdates, { headers: { "cache-control": "no-store" } });
        if (request.method !== "POST") return failure(405, "method_not_allowed", "Use GET or POST");
        const given = RunAgentUpdate.safeParse(await request.json().catch(() => null));
        if (!given.success) return failure(400, "invalid", "Say which agent to update");
        const answer = await agentUpdates.start(given.data.agent);
        return Response.json(answer.body, { status: answer.status, headers: { "cache-control": "no-store" } });
      }
      if (pathname === "/v1/agents") return use("GET") ?? Response.json(await installed(runtime, searchParams.get("fresh") === "1") satisfies Agents);
      const program = /^\/v1\/agents\/([^/]+)\/models$/.exec(pathname)?.[1];
      if (program) return use("GET") ?? modelsOf(decodeURIComponent(program));
      if (pathname === "/v1/conversations") {
        const of = searchParams.get("folder");
        return use("GET") ?? (of ? Response.json(await conversations(runtime, chats, of) satisfies Conversations) : failure(400, "invalid", "Say of which folder"));
      }
      if (pathname === "/v1/worktrees") return use("GET") ?? worktrees(searchParams.get("workspace"), searchParams.get("repository"));
      if (pathname === "/v1/files") return (request.method === "PUT" ? null : use("GET")) ?? file(request, searchParams, until, way);
      if (pathname === "/v1/page") return use("GET") ?? new Response(PAGE_HOST, { headers: { ...HOSTS, ...pageHeaders(way.films?.at ?? null) } });
      if (pathname === "/v1/counts") return use("POST") ?? count(request, types);
      if (pathname === "/v1/late") return use("POST") ?? late(request, types);
      if (pathname === "/v1/alerts/opened") {
        const refused = use("POST"), tapped = refused ? null : Tapped.safeParse(await request.json().catch(() => null));
        if (tapped?.success) counts?.alert("opened", tapped.data.since);
        return refused ?? new Response(null, { status: 204 });
      }
      if (pathname === "/v1/alerts") return alert(request, searchParams.get("endpoint"), owner);
      if (pathname === "/v1/here") {
        const left = request.method === "DELETE", refused = left ? null : use("POST"), page = `${owner} ${searchParams.get("page")?.slice(0, 64)}`, now = Date.now();
        if (refused) return refused;
        for (const [one, until] of using) if (until <= now) using.delete(one);
        if (!left) using.set(page, now + HERE_MS);
        else if (using.has(page)) using.set(page, Math.min(using.get(page)!, now + LEFT_MS));
        host?.here?.(here());
        return new Response(null, { status: 204 });
      }
      const ofCollies = COLLIES.exec(pathname);
      if (ofCollies) return dogs(request, ofCollies[1], ofCollies[2] !== undefined, types);
      const [found, id, what, entry, n] = PANE.exec(pathname) ?? [];
      if (!found) return failure(404, "not_found", `There is no ${pathname}`);
      if (what === "browser" && !browsers || what === "browser/pieces" && !lent) return failure(404, "not_found", "No web pages are shown on this PC");
      if (what === "terminal" || what === "browser") return failure(426, "upgrade_required", "This is a WebSocket, whose address says who looks and with what room");
      const pane = decodeURIComponent(id!);
      if (isCollie(pane) && !collie?.has(pane)) return failure(404, "gone", "This Collie is not there any more");
      if (what === "changes") return use("GET") ?? changed(pane, searchParams);
      if (n !== undefined) return use("GET") ?? picture(request, pane, entry!, Number(n), searchParams);
      if (entry === "search") return use("GET") ?? search(pane, searchParams);
      if (!what) return use("GET") ?? chat(pane, entry, searchParams);
      if (what === "commands") return use("GET") ?? commands(pane);
      if (what === "view") return use("GET") ?? talk.views(pane).then((views) => views === null ? failure(404, "not_found", `Nobody knows where the agent in ${pane} has its line`) : Response.json(views satisfies Viewing), () => failure(503, "not_told", `What stands in ${pane} cannot be seen just now`));
      if (what === "work") return use("GET") ?? chats.work(pane, { pages: searchParams.has("pages"), steps: searchParams.has("steps"), sides: searchParams.has("sides") }).then((work) => { const handed = searchParams.has("handed") ? host?.tasks?.of(pane) ?? [] : []; return Response.json({ ...work, ...handed.length > 0 && { handed } } satisfies Work); }, () => failure(500, "failed", `What the agent of ${pane} works on cannot be read now`));
      if (what === "writing") return use("GET") ?? streamed(until, ({ tell, atEnd }) => atEnd(follow(writing, pane, undefined, tell)));
      if (what === "model" && request.method === "GET") return models(pane, searchParams.get("program"));
      if (what === "files" && request.method === "GET") {
        const words = searchParams.get("named") ?? "", below = searchParams.get("below"), documents = searchParams.has("documents"), how = { most: Math.min(Math.max(Math.trunc(Number(searchParams.get("most"))) || 20, 1), 100), plain: searchParams.has("plain") };
        const running = await runtime.running(pane).catch(() => null);
        if (!running) return failure(404, "not_found", `Nobody knows the files of ${pane}`);
        const { folder } = running, find = async (): Promise<NamedFiles> => {
          if (below === null && !isAbsolute(folder)) return { files: [] };
          const real = await files.reach(below ?? folder, folder);
          await reads(real, constants.R_OK);
          return documents ? named.documents(real, how.plain) : { files: await named.find(real, words, how) };
        };
        return find().then((found) => Response.json(found), refusal);
      }
      const refused = use("POST");
      if (refused) return refused;
      if (what === "key" && (!types || isCollie(pane))) return failure(403, "read_only", "This terminal cannot take keys");
      if (what === "files") {
        return whileMay(until, async (access) => {
          const path = await keeps(pane, searchParams.get("name") ?? "", request.body, access).catch(() => undefined);
          return path ? Response.json({ path } satisfies Uploaded)
            : path === null ? failure(413, "too_large", "A file may have 32 MB") : access.aborted ? refusal(revoked()) : failure(500, "failed", "The file could not be kept");
        });
      }
      if (what === "pieces" || what === "browser/pieces") {
        const [name, of, by, sum] = ["name", "of", "by", "sum"].map((key) => searchParams.get(key) ?? "") as [string, string, string, string], at = Number(searchParams.get("at")), size = Number(searchParams.get("size")), wrong = (): Response => failure(400, "invalid", "This is no piece of a file");
        if (size > MOST_BYTES) return failure(413, "too_large", "A file may have 32 MB");
        if (!/^[\w-]{8,100}$/.test(of) || !/^\w{0,20}$/.test(sum) || !Number.isInteger(size) || !Number.isInteger(at) || at < 0) return wrong();
        if (what === "browser/pieces") lent!.stays(of);
        const turn = pieces.begins(of, by), waits = typeof turn === "number" ? { waits: turn } : {};
        let error: unknown;
        return whileMay(until, async (access) => { try {
          const piece = typeof turn === "number" || !searchParams.has("at") ? null : new Uint8Array(await request.arrayBuffer());
          if (at + (piece?.byteLength ?? 0) > size) return wrong();
          if (piece && access.aborted) return refusal(revoked());
          const there = await (piece ? pieces.add(of, sum, size, at, piece, async (whole) => what === "pieces" ? keeps(pane, name, whole, access) : lent!.keep(name, whole, of, access), access) : pieces.there(of, sum, size));
          if (there !== null) return Response.json((typeof there === "number" ? { there, ...waits } : { there: size, path: there }) satisfies Piece);
        } catch (failed) { error = failed; } finally { if (typeof turn === "function") turn(); }
        return access.aborted ? refusal(revoked()) : failure(500, ...whyNotKept(error)); });
      }
      if (what === "seen") {
        const given = Seen.safeParse(await request.json().catch(() => null));
        if (!given.success) return failure(400, "invalid", "This is no seen");
        try { if (await list.seen(pane, given.data.since)) host?.seen(pane); } catch { return failure(500, "failed", "Nobody could be told that it was seen"); }
        return new Response(null, { status: 204 });
      }
      if (what === "find" || what === "lines") return old(what, pane, request, until);
      const access = new AbortController(), done = until?.(() => access.abort());
      if (what === "handed") {
        try {
          const given = TakeBack.safeParse(await request.json().catch(() => null));
          if (access.signal.aborted) return refusal(revoked());
          if (!given.success) return failure(400, "invalid", "This is no task");
          const taken = await host?.tasks?.takeBack(pane, given.data.task).catch(() => false);
          return taken ? new Response(null, { status: 204 }) : failure(404, "not_found", `The agent of ${pane} gave away no such task`);
        } finally { done?.(); }
      }
      if (what === "aside") {
        const given = AsideQuestion.safeParse(await request.json().catch(() => null));
        if (given.success) return asides.ask(pane, given.data, access, done);
        done?.();
        return failure(400, "invalid", "This is no question");
      }
      // it may answer before the receipt is there
      writing.expect(pane);
      try {
        const receipt = await acts[what]!(pane, await request.json().catch(() => null), access.signal, request, owner, person);
        if (!receipt) return failure(400, "invalid", `This is no ${what}`);
        if (what === "message" && receipt.result !== "refused") list.expect(pane);
        writing.expect(pane);
        void list.refresh();
        return Response.json(receipt);
      } finally { done?.(); }
    },
  };
}

/** A line that says nothing: no proxy takes a quiet stream for a dead one, and a phone soon knows that a PC fell silent. */
const PULSE_MS = 3_000;

interface Reader {
  /** Has `text` written next, in place of what waits to be told `about` the same. */
  tell: (about: string, text: () => string) => void;
  /** Whether something does. */
  waits: (about: string) => boolean;
  forget: (about: string) => void;
  /** Undone at the end, or at once where the end came first. */
  atEnd: (stop: () => void) => void;
}

/**
 * A stream of events. Nothing is kept for a reader: what is told is written when it reads. So a reader that stops reading
 * costs nothing, however much there is, and one that reads slowly hears of the last of what it missed.
 */
function streamed(until: Until | undefined, begin: (reader: Reader) => void): Response {
  const encoder = new TextEncoder(), ends: (() => void)[] = [];
  let open = true;
  /** What is told next, the one that has waited longest first. */
  const due = new Map<string, () => string>();
  let wake = (): void => {};
  const end = (): void => {
    open = false;
    due.clear();
    wake();
    for (const stop of ends.splice(0)) stop();
  };
  const reader: Reader = {
    tell: (about, text) => {
      if (!open) return;
      due.set(about, text);
      wake();
    },
    waits: (about) => due.has(about),
    forget: (about) => { due.delete(about); },
    atEnd: (stop) => { if (open) ends.push(stop); else stop(); },
  };
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      if (until) reader.atEnd(until(() => { if (open) stream.close(); end(); }));
      begin(reader);
      const pulse = setInterval(() => { if (!due.size) reader.tell(":", () => ":\n\n"); }, PULSE_MS);
      reader.atEnd(() => clearInterval(pulse));
    },
    async pull(stream) {
      while (open && !due.size) await new Promise<void>((resolve) => { wake = resolve; });
      for (const [about, text] of due) {
        due.delete(about);
        return stream.enqueue(encoder.encode(text()));
      }
    },
    cancel: end,
  }, { highWaterMark: 0 });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

/** Tells what the agent of a pane writes, at once and as it changes, until the function it answers is called. */
function follow(source: Writes, pane: string, pc: string | undefined, tell: Reader["tell"], about = `writing ${pc ?? ""} ${pane}`): () => void {
  const said = telling(source, pane, pc), changed = (): void => tell(about, () => line(said()));
  const leave = source.follow(pane, changed);
  changed();
  return leave;
}

/**
 * The list, as it changes, those of the `others`, and what the agents write in the chats that the reader shows, which
 * `looks` hands on. Who was slower than the changes of a PC is told everything of it afresh, and no PC waits for another
 * one. One that is off is tried again soon only for a reader who `types`.
 */
function events(list: List, until: Until | undefined, types: boolean, limits: { wanted: boolean; shown: () => boolean }, others: (limits: boolean) => readonly Far[], writes: (pc?: string) => Writes, looks: (look: (panes: Look["panes"]) => void) => () => void): Response {
  return streamed(until, ({ tell, waits, forget, atEnd }) => {
    let shown = limits.shown(), began = false;
    // asked again for each: who reads slowly is not told of accounts that were turned off meanwhile
    const say = (event: Event): string => {
      const told = limits.shown() ? event : without(event);
      return line(types ? told : watched(told));
    };
    const far = new Map<Far, () => void>();
    const followAll = (): void => {
      const now = others(shown);
      for (const [pc, leave] of far) if (!now.includes(pc)) { leave(); far.delete(pc); forget(pc.id); }
      for (const pc of now) if (!far.has(pc)) far.set(pc, pc.listen((event) => tell(pc.id, waits(pc.id) ? () => say(pc.all()!) : () => say(event)), types));
    };
    const pulse = setInterval(() => {
      // somebody turned it on or off for all: nothing of that is news of the list
      if (shown !== (shown = limits.shown())) tell("", () => say(list.all()));
      if (!began) tell("", () => say(list.late()));
      followAll();
    }, PULSE_MS);
    atEnd(() => clearInterval(pulse));
    followAll();
    atEnd(() => { for (const leave of far.values()) leave(); });
    /** By the pane and its PC. */
    const seen = new Map<string, () => void>();
    atEnd(looks((panes) => {
      const now = new Map(panes.map(({ pc, pane }) => [`writing ${pc ?? ""} ${pane}`, { pc, pane }]));
      for (const [about, leave] of seen) if (!now.has(about)) { leave(); seen.delete(about); forget(about); }
      for (const [about, { pc, pane }] of now) if (!seen.has(about)) seen.set(about, follow(writes(pc), pane, pc, tell, about));
    }));
    atEnd(() => { for (const leave of seen.values()) leave(); });
    // nothing is read before this has ended: it does not wait for this PC's runtime, which may be slow, and the others are there
    void list.listen((event) => { began = true; tell("", waits("") ? () => say(list.all()) : () => say(event)); }, limits.wanted).then(atEnd);
  });
}

/** The same without the accounts. */
function without(event: Event): Event {
  if (event.type === "away") return event;
  return event.type === "all" ? { ...event, entities: event.entities.filter(({ kind }) => kind !== "limit") } : { ...event, put: event.put.filter(({ kind }) => kind !== "limit"), gone: event.gone.filter((key) => !key.startsWith("limit:")) };
}

/** The same for who may only look, which it says. Without the pull requests: what the sign-in of a PC at GitHub sees is for who may type there, as the answers of /api/workspace/pr are. */
function watched(event: Event): Event {
  if (event.type === "away") return event;
  const bare = (entity: Entity): Entity => {
    if (entity.kind !== "workspace") return entity;
    const { pulls: _pulls, base: _base, ...workspace } = entity;
    return workspace;
  };
  return event.type === "all" ? { ...event, entities: event.entities.map(bare), watch: true } : { ...event, put: event.put.map(bare) };
}

const line = (event: Event | Written): string => `data: ${JSON.stringify(event)}\n\n`;
