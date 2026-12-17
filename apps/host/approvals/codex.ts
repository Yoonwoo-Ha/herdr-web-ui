/**
 * With OVIS_CODEX_APP_SERVER=1, Ovis can start a Codex TUI on a private app server in a local herdr-core pane.
 * Ovis can then answer approval requests directly. OVIS_CODEX_SHELL separately enables the interactive shell hook.
 *
 * The pane runs a launcher Ovis writes for the launch (launcherScript): `codex app-server --listen unix://<socket>` in a
 * folder of this account only (0700, made by mkdtemp; Codex makes the socket 0600), then the real TUI on it with
 * `codex --remote unix://<socket>`. No other account can reach the socket, so it needs no token. The launcher stops
 * the server and removes the folder when the TUI ends or the pane hangs up. Both start from the pane's shell, with its
 * PATH and environment, and with the launch's own arguments: nothing of the user's Codex settings is written.
 *
 * Ovis connects to the same server (CodexServers) and subscribes to each thread once it runs (`thread/resume`, which
 * also brings back any request already waiting). Codex sends an approval to every subscribed client, the TUI draws its
 * own dialog for it, and whichever answers first wins: the server tells both with `serverRequest/resolved`, which
 * releases the card's held request, and a later answer is ignored (measured on 0.169.0, 0.171.0, 0.172.0 and 0.173.0; on 0.174.0
 * the request, Ovis's answer from its card with the TUI on the server, and `serverRequest/resolved`; on 0.175.0, 0.176.1 and
 * 0.177.3 the request reached both the TUI's dialog and Ovis, Ovis's answer ended the turn, and `serverRequest/resolved`
 * came). The held request
 * goes through the approval hub (hub.ts `hold`): its card is the dialog the screen reader finds (dialogs/codex.ts),
 * with the command as Codex runs it, its `/bin/bash -lc` taken off, where the screen may have cut or wrapped it.
 * A turn's end comes from `turn/completed` (servedTurnEnd; ServedTurn for the chat queue), a subagent's aside. What the
 * server says of the pane's own thread as it runs, its context, a model it moved a turn to and the questions it waits
 * on, is kept read only (codex-status.ts, servedStatus).
 *
 * Whatever is not sure goes the old way, the plain TUI and the screen reader: a Codex version not measured, arguments
 * the launcher does not know, a server that does not come up (the launcher then starts plain `codex`), a connection
 * that fails or ends, and a request this file does not take.
 */
import { watch, type FSWatcher } from "node:fs";
import type { PaneContext } from "../../../packages/protocol/protocol.ts";
import type { TaskOutcome } from "../../../packages/protocol/session-turn.ts";
import { VIEW_CHOICE, parseViewerMessage, publishChoice, validViewerId, viewerSelection, type ViewerChoice } from "./codex-selection.ts";
import { askOf, tokenContext, type CodexAsk, type ServedStatus, type ServedThreadSettings } from "./codex-status.ts";
import { modelPage, type CodexModel } from "./codex-models.ts";
import type { PaneModelState } from "../../../packages/protocol/pane-model.ts";
import type { ApprovalHub } from "./hub.ts";
import { publishConversationDelta } from "../agents/common/conversation-delta.ts";
import { APPROVAL_METHODS, codexAnswer, codexCard, COMMAND_MS, COMPLETED_KEPT, isObject, MODEL_PAGES, runsTurn, SOURCE, supportsCodexServer, tellOutside, text, type FileChange, type Json, type Refused, type ServedTurn, type ThreadBinding, type TurnEnd, type TurnShape } from "./codex-server-wire.ts";
import type { CodexServers } from "./codex-servers.ts";
import { socketHandler } from "../platform/socket-handler.ts";
import { executeCommand, type CommandAnswer } from "../agents/codex/codex-command.ts";
import type { CodexCommand } from "../agents/common/command-driver.ts";

/** The private TUI's own requests distinguish an idle /resume from the
 * observer's subscriptions. Keep only the pending RPC id and the last choice. */
export function createViewerSelection(dir: string) {
  let pending: { request: string | number; resume?: string; fresh: boolean } | null = null;
  let current: string | null = null;
  const publish = (choice: ViewerChoice | null) => {
    current = choice?.threadId ?? null;
    publishChoice(dir, choice);
  };
  return {
    request(text: string) {
      const packet = parseViewerMessage(text);
      const method = packet?.["method"];
      const request = packet?.["id"];
      if (typeof request !== "number" && typeof request !== "string") return;
      const params = packet?.["params"];
      if (!isObject(params)) return;
      if (method === "thread/unsubscribe" && current && params["threadId"] === current) {
        publish(null);
        return;
      }
      if (method !== "thread/start" && method !== "thread/resume" && method !== "thread/fork") return;
      if (params["ephemeral"] === true || (params["threadSource"] != null && params["threadSource"] !== "user")) return;
      const resume = params["threadId"];
      pending = { request, fresh: method === "thread/start", ...(method === "thread/resume" && validViewerId(resume) ? { resume } : {}) };
      publish(null);
    },
    response(text: string) {
      if (!pending) return;
      const packet = parseViewerMessage(text);
      if (!packet || packet["method"] !== undefined || packet["id"] !== pending.request) return;
      const which = pending;
      pending = null;
      const result = packet["result"];
      const thread = isObject(result) ? result["thread"] : null;
      if (packet["error"] || !isObject(thread) || thread["ephemeral"] === true || thread["parentThreadId"] != null) return;
      const threadId = thread["id"];
      if (!validViewerId(threadId) || (which.resume && which.resume !== threadId)) return;
      publish({ threadId, selection: crypto.randomUUID(), fresh: which.fresh });
    },
    close() {
      pending = null;
      publish(null);
    },
  };
}

/** Ovis's connection to one pane's Codex server. */
export class Connection {
  private readonly socket: WebSocket;
  private next = 1;
  private readonly calls = new Map<number, (message: Json) => void>();
  private readonly held = new Map<string, () => void>();
  private readonly subscribed = new Set<string>();
  /** Threads the server answered Ovis's subscription for: it sent any question of theirs still waiting by then. */
  private readonly resumed = new Set<string>();
  /**
   * The pane's own thread while it is as Codex announced it: started idle, no turn run since. 0.171.0 refuses a resume
   * before its first turn, so this is how startTurn knows no question of it waits and its first turn may start. Only
   * there, where the thread is also the only one loaded: after a /resume the TUI may show another thread's question.
   */
  private fresh: string | null = null;
  /** Threads that are not the pane's own: subagents, and the ephemeral ones Codex runs aside (it titles a thread in one). */
  private readonly subagents = new Set<string>();
  /**
   * The review each thread last entered, by the turn it runs as (its `enteredReviewMode` item names both). Codex then
   * starts a turn for the reviewer on that same thread, with the review's turn as its root; the turn's end goes by the
   * review's own turn, and Codex steers no review (0.177.4, codex-app-server-review-0.177.4.json).
   */
  private readonly reviews = new Map<string, string>();
  private readonly changes = new Map<string, FileChange[]>();
  private readonly asks = new Map<string, CodexAsk>();
  private following: ThreadBinding | null = null;
  private ready = false;
  turn: TurnEnd | null = null;
  /**
   * The pane's own thread: the one Ovis bound to its chat, or the last main thread Codex started
   * or ran a turn in. A thread guessed from the initial loaded list has no writable selection.
   */
  private thread: string | null = null;
  private selected: CodexSelection | null = null;
  private viewer: { dir: string; choice: ViewerChoice | null; watch: FSWatcher } | undefined;

  selection(): CodexSelection | null {
    if (this.viewer) {
      const live = viewerSelection(this.viewer.dir);
      if (!live || live.selection !== this.viewer.choice?.selection || live.threadId !== this.thread) return null;
    }
    return !this.ready || this.closed || this.following || this.thread === null || this.subagents.has(this.thread)
      ? null : this.selected;
  }

  trackViewer(dir: string): void {
    if (this.closed || this.viewer) return;
    try {
      const watcher = watch(dir, (_event, name) => {
        if (name === VIEW_CHOICE || name === null) this.readViewer();
      });
      watcher.on("error", () => this.close());
      this.viewer = { dir, choice: null, watch: watcher };
      this.readViewer();
    } catch { this.close(); }
  }

  private readViewer(): void {
    if (!this.viewer || !this.ready || this.closed) return;
    const choice = viewerSelection(this.viewer.dir);
    if (choice?.selection === this.viewer.choice?.selection) return;
    this.viewer.choice = choice;
    this.following = null;
    this.retireRequests();
    this.selected = null;
    this.thread = null;
    this.fresh = null;
    if (!choice) {
      this.tellTurnEnds(false);
      publishConversationDelta(this.paneId, { reset: true });
      changed(this.paneId);
      return;
    }
    this.own(choice.threadId, true);
    this.subscribed.delete(choice.threadId);
    this.resumed.delete(choice.threadId);
    void this.subscribe(choice.threadId).catch(() => this.close());
  }

  unwrittenSelection(): CodexSelection | null {
    const selected = this.selection();
    return this.viewer && selected && this.runs === false && this.fresh === selected.threadId
      && !this.resumed.has(selected.threadId) ? selected : null;
  }

  private async confirmUnwritten(choice: ViewerChoice, error: unknown): Promise<void> {
    const { threadId } = choice;
    if (!choice.fresh || this.viewer?.choice !== choice || !isObject(error)) return;
    if (error["message"] !== "no rollout found" && error["message"] !== `no rollout found for thread id ${threadId}`) return;
    const thread = await this.readSettings(threadId);
    if (!thread || thread["preview"] !== "" || thread["ephemeral"] !== false || thread["parentThreadId"] != null
      || runsTurn(thread["status"]) !== false || this.runs !== null || this.turnId !== null
      || this.viewer?.choice !== choice || this.selection()?.threadId !== threadId) return;
    this.fresh = threadId;
    this.threadRuns(false);
    changed(this.paneId);
  }

  /** The turn the pane's own thread runs or ran last. */
  private turnId: string | null = null;
  private toldFailedTurn: string | null = null;
  /** The turns of the pane's own thread the server said completed, oldest first (at most COMPLETED_KEPT), each with how it ended. */
  private readonly completed = new Map<string, TaskOutcome>();
  private resumedActive = false;
  private context: PaneContext | null = null;
  private rerouted: { turnId: string; model: string } | null = null;
  /** The model the pane's own thread runs, as the server said on resume or in its settings. */
  private model: string | null = null;
  private settings: ServedThreadSettings | undefined;
  /** Whether the pane's own thread runs a turn: what the server said of it last, never assumed (null: not said). */
  private runs: boolean | null = null;
  /** The turn it runs, where the server named it (its turn/started, or the answer to Ovis's own turn/start). */
  private runningTurn: string | null = null;
  /** Who waits for a turn of the pane's own thread to end: by that turn's id, or with none where its start was not told. */
  private readonly turnEnds: { id: string | null; over: Promise<boolean>; tell: (told: boolean) => void }[] = [];
  private modelList: Promise<CodexModel[] | null> | null = null;
  closed = false;

  /**
   * `done`: the questions of this pane answered lately, by Ovis or the terminal, and when, newest last (at most
   * DONE_KEPT); the pane's, so they outlast this connection.
   */
  constructor(path: string, private paneId: string, private readonly hub: ApprovalHub, private readonly onClose: () => void,
    private readonly done: Done[] = []) {
    this.socket = new WebSocket(`ws+unix://${path}:/`);
    const failed = () => this.close();
    this.socket.onopen = socketHandler(() => this.start(), failed);
    this.socket.onmessage = socketHandler((event: MessageEvent) => this.receive(String(event.data)), failed);
    this.socket.onclose = socketHandler(() => this.end(), failed);
    this.socket.onerror = socketHandler(() => this.end(), failed);
  }

  /**
   * A Chat command for the pane's own thread, by the requests Codex's own TUI makes for it (codex-command.ts). Each
   * request goes only while the thread it was sent for is still the one the pane shows: the selection, the sender's
   * `confirm`, the loaded threads and `mayWrite` are asked again right before it, and the selection once more after
   * its answer. A command that starts a turn (a skill, a review) goes through startTurn, as a plain message does.
   */
  async command(route: CodexCommand, mayWrite: () => boolean, confirm?: () => Promise<boolean>): Promise<CommandAnswer> {
    const selected = this.selection();
    if (!selected) return "changed";
    const { threadId } = selected;
    const own = (): boolean => this.selection() === selected;
    return executeCommand(route, threadId, {
      ask: async (method, params, write) => {
        if (!own()) return "changed";
        if (confirm && !await confirm()) return "changed";
        if (!own() || !await this.stillLoadedForViewer(threadId) || !own()) return "changed";
        if (!mayWrite()) return "unsent";
        const answer = await this.within(method, params);
        if (!own()) return write ? "unknown" : "changed";
        if (answer === "unknown") return write ? "unknown" : "unsent";
        // Codex's refusal ran nothing
        if (answer["error"] !== undefined) return "unsent";
        return isObject(answer["result"]) ? answer["result"] : write ? "unknown" : "unsent";
      },
      turn: (input, shape) => this.startTurn(threadId, input, crypto.randomUUID(), mayWrite, confirm, shape),
    });
  }

  private call(method: string, params: Json): Promise<Json> {
    const id = this.next++;
    return new Promise((resolve) => {
      this.calls.set(id, resolve);
      this.send({ id, method, params });
    });
  }

  /**
   * The TUI's bare `/plan` for the pane's own thread `threadId`: Plan mode with Plan's own effort (Codex's
   * `plan_mode_reasoning_effort` where its config sets one, else the mode's preset, measured medium on 0.171.0) and the
   * thread's model as it is when the request goes. Only while that thread is the pane's, the only one loaded, and idle, as Codex's own
   * dispatcher allows `/plan` only between tasks. `unsent` when nothing went (any of that not known, a refusal, or
   * `mayWrite` saying no right before the request), `unknown` when it went and no answer came in time.
   */
  async plan(threadId: string, mayWrite: () => boolean, confirm?: () => Promise<boolean>): Promise<"unsent" | "changed" | "applied" | "unknown"> {
    const selected = this.selection();
    const ready = (): boolean => selected?.threadId === threadId && this.selection() === selected && this.runs === false && this.model !== null;
    if (!ready()) return "unsent";
    const [modes, config] = await Promise.all([this.within("collaborationMode/list", {}), this.within("config/read", {})]);
    const plan = modes !== "unknown" && isObject(modes["result"]) && Array.isArray(modes["result"]["data"])
      ? modes["result"]["data"].find((mode): mode is Json => isObject(mode) && mode["mode"] === "plan") : undefined;
    // a config that could not be read may set Plan's effort: the TUI would use it, so nothing goes
    const settings = config !== "unknown" && isObject(config["result"]) && isObject(config["result"]["config"]) ? config["result"]["config"] : null;
    if (plan === undefined || settings === null || !ready()) return "unsent";
    // last, right before the request: the TUI's thread is the only one loaded besides subagents (a /resume or /new in
    // the TUI loads another without telling Ovis which one it shows)
    // read again after the lookups: the thread, its state or its model may have moved meanwhile
    if (!await this.stillLoadedForViewer(threadId) || !ready()) return "unsent";
    if (confirm) {
      if (!await confirm()) return "changed";
      if (!ready()) return "changed";
      if (!await this.stillLoadedForViewer(threadId) || !ready()) return "changed";
    }
    if (!mayWrite()) return "unsent";
    const configured = text(settings["plan_mode_reasoning_effort"]);
    const answer = await this.within("thread/settings/update", { threadId, collaborationMode: { mode: "plan", settings: {
      model: this.model, reasoning_effort: configured ?? text(plan["reasoning_effort"]), developer_instructions: null,
    } } });
    if (answer === "unknown") return "unknown";
    return answer["error"] === undefined ? "applied" : "unsent";
  }

  /** Share ordinary reads. A pick must still be offered after the pane's write gate admits it. */
  private models(refresh: boolean): Promise<CodexModel[] | null> {
    if (!refresh && this.modelList) return this.modelList;
    const listing = (async () => {
      const models: CodexModel[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MODEL_PAGES; page++) {
        const answer = await this.within("model/list", cursor === null ? {} : { cursor });
        const read = answer === "unknown" ? null : modelPage(answer["result"]);
        if (read === null) return null;
        models.push(...read.models);
        if (read.next === null) return models;
        cursor = read.next;
      }
      return null;
    })();
    this.modelList = listing;
    void listing.then(models => {
      if (models === null && this.modelList === listing) this.modelList = null;
    });
    return listing;
  }

  /**
   * The pane's own thread's model and effort as `thread/read` says them now, taken into its settings. A client the
   * thread does not count as a subscriber hears no `thread/settings/updated`: on 0.171.0 and 0.177.3 a thread with no turn yet has no
   * rollout and refuses Ovis's thread/resume, so a change made from Ovis or from the TUI's /model reaches Ovis this way
   * only. Plan mode, which thread/read does not name, stays as last told. Nothing changes where the read fails, nor
   * where settings Codex told while the read was out are newer than its reply (as subscribe keeps them).
   */
  private async readSettings(threadId: string): Promise<Json | null> {
    const before = this.settings;
    const selected = this.selected;
    const read = await this.within("thread/read", { threadId, includeTurns: false });
    const thread = read !== "unknown" && isObject(read["result"]) && isObject(read["result"]["thread"]) ? read["result"]["thread"] : null;
    if (thread === null || thread["id"] !== threadId || this.thread !== threadId || selected !== this.selected) return null;
    if (this.settings !== before) return thread;
    const plan = this.settings?.plan ?? null;
    this.tellSettings({ model: thread["model"], effort: thread["reasoningEffort"], ...(plan === null ? {} : { collaborationMode: { mode: plan ? "plan" : "default" } }) }, "update");
    return thread;
  }

  /**
   * The models the server offers and the ones the pane's own thread runs, read from the server now (readSettings):
   * null before the server named the pane's thread or when it did not list its models.
   */
  async modelState(refresh = false): Promise<PaneModelState | null> {
    if (!this.ready || this.thread === null) return null;
    const selected = this.selected;
    const [models] = await Promise.all([this.models(refresh), this.readSettings(this.thread)]);
    if (models === null || this.closed || this.thread === null || selected !== this.selected) return null;
    const model = this.settings?.model ?? this.model;
    return {
      via: "codex", models: models.map(({ id, label }) => ({ id, label })),
      efforts: models.find((entry) => entry.id === model)?.efforts ?? [],
      current: { model, effort: this.settings?.effort ?? null },
    };
  }

  /**
   * A model or effort for the next turns of the pane's own thread `threadId`, as the TUI's /model sets it
   * (`thread/settings/update`, measured on 0.171.0 and 0.177.3: it answers `{}` and tells its subscribers the new settings). It also
   * holds for a turn the TUI starts itself. Only while that thread is the pane's and the only one loaded besides
   * subagents (a /resume or /new in the TUI loads another without telling Ovis which one it shows). `applied` once the
   * server took it, with the thread's settings read back after its answer (readSettings), `refused` on its error,
   * `unsent` when nothing went (any of that not known, or `mayWrite` saying no right before the request), `unknown`
   * when it went and no answer came.
   */
  async changeSettings(threadId: string, change: { model: string } | { effort: string }, mayWrite: () => boolean = () => true): Promise<"applied" | "refused" | "unsent" | "unknown"> {
    const selected = this.selection();
    const ready = (): boolean => selected?.threadId === threadId && this.selection() === selected;
    if (!ready()) return "unsent";
    const loaded = await this.within("thread/loaded/list", {});
    // a list with more pages may hold another main thread: only a whole list shows the thread alone
    const ids = loaded !== "unknown" && isObject(loaded["result"]) && loaded["result"]["nextCursor"] == null && Array.isArray(loaded["result"]["data"]) ? loaded["result"]["data"] : null;
    const alone = this.loadedForViewer(ids, threadId);
    if (!alone || !ready() || !mayWrite()) return "unsent";
    const answer = await this.within("thread/settings/update", { threadId, ...change });
    if (answer === "unknown") return "unknown";
    if (answer["error"] !== undefined) return "refused";
    await this.readSettings(threadId);
    return "applied";
  }

  /** A call answered within COMMAND_MS, or `unknown` when the connection ended or the time ran out after it went. */
  private async within(method: string, params: Json): Promise<Json | "unknown"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"unknown">((resolve) => { timer = setTimeout(() => resolve("unknown"), COMMAND_MS); });
    const id = this.next;
    try {
      const answer = await Promise.race([this.call(method, params), late]);
      return answer === "unknown" || answer["closed"] === true ? "unknown" : answer;
    } finally {
      clearTimeout(timer);
      this.calls.delete(id);
    }
  }

  /** Only a proven thread without a steerable turn may fall back to typing: one at rest, or one Codex reviews. */
  async steer(threadId: string, input: string, clientId: string, checkPane: () => Promise<void>, writing: () => void): Promise<"accepted" | "unsent" | "changed" | "unknown"> {
    const turn = this.turnId;
    const selected = this.selection();
    if (selected?.threadId !== threadId) return "changed";
    const ready = () => turn !== null && turn === this.turnId && this.reviews.get(threadId) !== turn
      && this.turn === "running" && this.runs !== false && this.waitsOnNone() && this.held.size === 0;
    const steerable = ready();
    if (steerable) await checkPane();
    if (this.selection() !== selected) return "changed";
    if (!await this.stillLoadedForViewer(threadId) || this.selection() !== selected) return "changed";
    if (!steerable || !ready()) return "unsent";
    await checkPane();
    if (this.selection() !== selected) return "changed";
    if (!ready()) return "unsent";
    if (!await this.stillLoadedForViewer(threadId) || this.selection() !== selected) return "changed";
    if (!ready()) return "unsent";
    writing();
    const reply = await this.within("turn/steer", { threadId, expectedTurnId: turn, clientUserMessageId: clientId, input: [{ type: "text", text: input, text_elements: [] }] });
    if (reply === "unknown") return "unknown";
    const error = reply["error"];
    if (error !== undefined) {
      // Codex's turn_steer_inner reports these two NotSubmitted errors (codex-app-server-turn-ends-0.177.3.json).
      if (!isObject(error) || error["code"] !== -32600 || typeof error["message"] !== "string" || reply["result"] !== undefined) return "unknown";
      if (error["message"] === "no active turn to steer") return "changed";
      const mismatch = /^expected active turn id `([^`\s]+)` but found `([^`\s]+)`$/.exec(error["message"]);
      return mismatch && mismatch[1] === turn && mismatch[2] !== turn ? "changed" : "unknown";
    }
    return isObject(reply["result"]) && reply["result"]["turnId"] === turn ? "accepted" : "unknown";
  }

  /**
   * A chat message as a new turn of the pane's own thread `threadId` (turn/start), as the TUI's own Enter would start
   * it: the TUI shows it and its answer, and its input box keeps whatever is typed there. `shape` names the skill the
   * message calls, or makes the turn a review (review/start, which runs on the same thread). Only while that thread is the
   * pane's, idle, waits on no question or approval, and is selected by the viewer or loaded alone besides subagents.
   * Losing the thread before writing returns `changed`. A proven thread can still be busy (`running`) or decline the
   * request before the write (`unsent`). After the write, only a reply naming the turn confirms delivery, and only a
   * review can be `refused`.
   */
  startTurn(threadId: string, input: string, clientId: string, mayWrite: () => boolean, confirm?: () => Promise<boolean>): Promise<"unsent" | "changed" | "unknown" | ServedTurn>;
  startTurn(threadId: string, input: string, clientId: string, mayWrite: () => boolean, confirm: (() => Promise<boolean>) | undefined, shape: TurnShape): Promise<"unsent" | "changed" | "unknown" | ServedTurn | Refused>;
  async startTurn(threadId: string, input: string, clientId: string, mayWrite: () => boolean, confirm?: () => Promise<boolean>, shape?: TurnShape): Promise<"unsent" | "changed" | "unknown" | ServedTurn | Refused> {
    const selected = this.selection();
    const own = (): boolean => selected?.threadId === threadId && this.selection() === selected;
    const quiet = (): boolean => this.waitsOnNone() || (this.fresh === threadId && this.questions().length === 0);
    if (!own()) return "changed";
    if (!await this.stillLoadedForViewer(threadId) || !own()) return "changed";
    if (this.runs !== false || !quiet() || this.held.size !== 0) return this.running() ?? "unsent";
    if (confirm) {
      if (!await confirm()) return "changed";
      if (!own()) return "changed";
      if (this.runs !== false || !quiet() || this.held.size !== 0) return this.running() ?? "unsent";
      if (!await this.stillLoadedForViewer(threadId) || !own()) return "changed";
      if (this.runs !== false || !quiet() || this.held.size !== 0) return this.running() ?? "unsent";
    }
    if (!mayWrite()) return "unsent";
    // the shortcut of a thread as Codex announced it holds for one request: whatever comes back, a turn may run now
    this.fresh = null;
    const review = shape && "review" in shape ? shape.review : null;
    const reply = review !== null
      ? await this.within("review/start", { threadId, target: review, delivery: "inline" })
      : await this.within("turn/start", { threadId, clientUserMessageId: clientId, input: [
        { type: "text", text: input, text_elements: [] }, ...(shape && "skill" in shape ? [{ type: "skill", ...shape.skill }] : []),
      ] });
    if (reply === "unknown") return "unknown";
    // Codex's review_start answers an error only before the review starts (turn_processor.rs at rust-v0.177.4): nothing ran
    const refusal = reply["error"];
    if (review !== null && isObject(refusal) && typeof refusal["message"] === "string") return { refused: refusal["message"] };
    const result = isObject(reply["result"]) ? reply["result"] : {};
    const turn = result["turn"];
    if (!isObject(turn) || typeof turn["id"] !== "string") return "unknown";
    // a review Codex ran on another thread is no turn of this one
    if (review !== null && result["reviewThreadId"] !== threadId) return "unknown";
    const id = turn["id"];
    // `over` lets the queue go on, however the turn ended: how it ended is only what its own turn/completed said
    const started = (over: Promise<boolean>): ServedTurn => ({ turn: "started", over, task: { id, outcome: over.then(() => this.completed.get(id) ?? "outcome_unknown") } });
    // the connection ended, or the pane came to run another thread, while Codex answered: no end is told here any more
    if (!own()) return started(Promise.resolve(false));
    // its end was told before its answer came, or another turn of the thread has started since the request went (the
    // thread ran none then): a thread's turns come one after another, so this one is over
    if (this.completed.has(turn["id"]) || (this.runningTurn !== null && this.runningTurn !== turn["id"])) return started(Promise.resolve(true));
    // the turn runs from now on, though its turn/started may come later: a second send waits for it
    this.runs = true;
    this.runningTurn = turn["id"];
    return started(this.turnEnd(turn["id"]));
  }

  /**
   * The turn the pane's own thread runs, where the server said it runs one. Its end is that turn's own turn/completed
   * where the server named the turn; else whatever next says the thread no longer runs one.
   */
  private running(): ServedTurn | null {
    return this.runs === true ? { turn: "running", over: this.turnEnd(this.runningTurn) } : null;
  }

  private async stillLoadedForViewer(threadId: string): Promise<boolean> {
    const loaded = await this.within("thread/loaded/list", {});
    const result = loaded !== "unknown" && isObject(loaded["result"]) ? loaded["result"] : null;
    return result?.["nextCursor"] === null && Array.isArray(result["data"]) && this.loadedForViewer(result["data"], threadId);
  }

  /** Codex can keep multiple threads loaded after /new and /resume. Only
   * the TUI's own successful choice can disambiguate those subscriptions. */
  private loadedForViewer(ids: readonly unknown[] | null, threadId: string): boolean {
    if (!ids?.includes(threadId) || ids.some(id => typeof id !== "string")) return false;
    if (this.viewer) return this.selection()?.threadId === threadId;
    return ids.every(id => id === threadId || (typeof id === "string" && this.subagents.has(id)));
  }

  async confirmsSelection(token: string): Promise<boolean> {
    const selected = this.selection();
    if (!selected || selected.selection !== token) return false;
    const loaded = await this.within("thread/loaded/list", {});
    const result = loaded !== "unknown" && isObject(loaded["result"]) ? loaded["result"] : null;
    return result?.["nextCursor"] === null && Array.isArray(result["data"])
      && this.loadedForViewer(result["data"], selected.threadId) && this.selection() === selected;
  }

  private turnEnd(id: string | null): Promise<boolean> {
    const waiting = this.turnEnds.find((wait) => wait.id === id);
    if (waiting) return waiting.over;
    const { promise: over, resolve: tell } = Promise.withResolvers<boolean>();
    this.turnEnds.push({ id, over, tell });
    return over;
  }

  /** Tells `told` to who waits for a turn's end (ServedTurn `over`): everyone, or those whose turn's id `of` takes. */
  private tellTurnEnds(told: boolean, of: (id: string | null) => boolean = () => true): void {
    for (const wait of this.turnEnds.splice(0)) {
      if (of(wait.id)) wait.tell(told);
      else this.turnEnds.push(wait);
    }
  }

  /**
   * What the server says the pane's own thread does now. Once it no longer says the thread runs a turn, a turn whose
   * start was not told has ended; one known by its id ends with its own turn/completed, which comes after.
   */
  private threadRuns(runs: boolean | null): void {
    this.runs = runs;
    if (runs === true) return;
    this.runningTurn = null;
    this.tellTurnEnds(true, (id) => id === null);
  }

  /**
   * The conversations the server holds for the TUI, as it says now: each loaded thread that is neither a subagent nor
   * one Codex runs aside, with the rollout it writes (null before the server named one) and whether it runs a turn
   * now. With a viewer, only its selected thread is eligible. A changed choice
   * invalidates the read even if the list of loaded threads stayed the same.
   */
  conversations(): Promise<{ threadId: string; path: string | null; running: boolean }[] | "unknown"> {
    this.asking ??= this.askConversations().finally(() => { this.asking = null; });
    return this.asking;
  }

  private asking: Promise<{ threadId: string; path: string | null; running: boolean }[] | "unknown"> | null = null;

  private async askConversations(): Promise<{ threadId: string; path: string | null; running: boolean }[] | "unknown"> {
    if (!this.ready) return "unknown";
    const viewer = this.viewer;
    const selected = viewer ? this.selection() : null;
    if (viewer && !selected) return "unknown";
    const listed = async (): Promise<string[] | null> => {
      const loaded = await this.within("thread/loaded/list", {});
      const result = loaded !== "unknown" && isObject(loaded["result"]) ? loaded["result"] : null;
      const ids = result?.["nextCursor"] === null && Array.isArray(result["data"]) ? result["data"] : null;
      return ids !== null && ids.every((id) => typeof id === "string") ? ids as string[] : null;
    };
    const ids = await listed();
    if (ids === null || (selected && !ids.includes(selected.threadId))) return "unknown";
    const threads: { threadId: string; path: string | null; running: boolean }[] = [];
    for (const threadId of ids) {
      if (this.subagents.has(threadId) || (selected && selected.threadId !== threadId)) continue;
      // read each time: the file a thread writes is the server's to say, not one kept from before
      const read = await this.within("thread/read", { threadId, includeTurns: false });
      const thread = read !== "unknown" && isObject(read["result"]) && isObject(read["result"]["thread"]) ? read["result"]["thread"] : null;
      if (thread === null || thread["id"] !== threadId) return "unknown";
      if (typeof thread["parentThreadId"] === "string" || thread["ephemeral"] === true) {
        this.subagents.add(threadId);
        continue;
      }
      threads.push({ threadId, path: text(thread["path"]), running: isObject(thread["status"]) && thread["status"]["type"] === "active" });
    }
    // a /new or a /resume while the threads were read: what was read may no longer be what the TUI holds
    const again = await listed();
    if (this.closed || this.viewer !== viewer || again === null) return "unknown";
    if (selected) {
      if (this.selection() !== selected || !again.includes(selected.threadId)) return "unknown";
    } else if (again.length !== ids.length || again.some((id, at) => id !== ids[at])) return "unknown";
    return threads;
  }

  private send(message: Json): void {
    if (!this.closed) this.socket.send(JSON.stringify(message));
  }

  private async start(): Promise<void> {
    const answer = await this.call("initialize", { clientInfo: { name: "ovis", title: "Ovis", version: "0" }, capabilities: { experimentalApi: true } });
    const agent = isObject(answer["result"]) ? answer["result"]["userAgent"] : undefined;
    const version = typeof agent === "string" ? /\/(\d+\.\d+\.\d+)/.exec(agent)?.[1] : undefined;
    // a server of a version not measured is left to the TUI and the screen reader
    if (version === undefined || !supportsCodexServer(version)) {
      if (version !== undefined) tellOutside(version);
      return this.close();
    }
    this.send({ method: "initialized" });
    const loaded = await this.call("thread/loaded/list", {});
    const ids = isObject(loaded["result"]) && Array.isArray(loaded["result"]["data"]) ? loaded["result"]["data"] : [];
    this.ready = true;
    if (this.viewer) return this.readViewer();
    for (const id of ids) if (typeof id === "string") void this.subscribe(id).catch(() => this.close());
  }

  /**
   * A thread's settings updates go only to its subscribers. In 0.171, resume refuses an unwritten
   * thread; thread/started and thread/read can name model and effort but cannot name Plan mode.
   * The first successful resume (retried as the thread runs) supplies the missing live settings.
   */
  private async subscribe(threadId: string, following?: ThreadBinding): Promise<void> {
    const already = this.subscribed.has(threadId);
    if (already && following === undefined) return;
    this.subscribed.add(threadId);
    const before = this.settings;
    const choice = this.viewer?.choice;
    const params = { threadId, excludeTurns: true };
    const answer = following === undefined ? await this.call("thread/resume", params) : await this.within("thread/resume", params);
    if (answer === "unknown" || answer["error"] !== undefined) {
      if (!already && !this.resumed.has(threadId)) this.subscribed.delete(threadId);
      if (answer !== "unknown" && choice?.threadId === threadId) await this.confirmUnwritten(choice, answer["error"]);
      return;
    }
    this.subscribed.add(threadId);
    const followed = this.resumed.has(threadId);
    this.resumed.add(threadId);
    const result = answer["result"];
    if (!isObject(result) || !isObject(result["thread"]) || result["thread"]["id"] !== threadId) return;
    const thread = result["thread"];
    if (following !== undefined && this.following !== following) return;
    this.started(thread, following !== undefined);
    if (this.thread === threadId) {
      this.threadRuns(runsTurn(thread["status"]));
      // the first resume found the thread at rest: a turn that ran before it took ended unheard (no turn/completed)
      if (!followed && this.runs === false) this.tellTurnEnds(true);
      this.resumedActive = this.runs === true;
      // The reply seeds the snapshot; don't replace a live notification received in the meantime.
      if (this.settings === before || this.settings === undefined || this.settings.initial) this.tellSettings(result, "resume");
    }
  }

  /**
   * An idle TUI /resume does not announce which thread the TUI now shows. Only the rollout the
   * pane reader bound to this pane can say so. Rejoin a thread already loaded by the TUI, never
   * load an arbitrary saved thread, and refresh its settings even if Ovis once subscribed to it.
   */
  observe(threadId: string): void {
    if (this.viewer) return;
    if (!this.ready || this.following?.threadId === threadId) return;
    this.following = null;
    if ((this.thread === threadId && this.selected) || this.subagents.has(threadId)) return;
    const following = { threadId };
    this.following = following;
    void this.within("thread/loaded/list", {}).then(async (answer) => {
      if (this.following !== following || answer === "unknown" || !isObject(answer["result"])) return;
      const loaded = answer["result"]["data"];
      if (Array.isArray(loaded) && loaded.includes(threadId)) await this.subscribe(threadId, following);
    }).finally(() => {
      if (this.following === following) this.following = null;
    });
  }

  private tellSettings(value: Json, source: "start" | "resume" | "update"): void {
    const model = text(value["model"]) ?? this.model;
    const effort = text(value[source === "update" ? "effort" : "reasoningEffort"]);
    const mode = value["collaborationMode"];
    const kind = isObject(mode) ? mode["mode"] : null;
    const plan = kind === "plan" ? true : kind === "default" ? false : null;
    const initial = source === "start" ? true as const : undefined;
    // A completed turn's reroute cannot name the model selected from the menu for the next turn.
    if (source === "update" && this.runs === false && model !== this.model) this.rerouted = null;
    this.model = model;
    if (model === (this.settings?.model ?? null) && effort === (this.settings?.effort ?? null)
      && plan === (this.settings?.plan ?? null) && initial === this.settings?.initial) return;
    this.settings = model === null && effort === null && plan === null ? undefined
      : { model, effort, plan, ...(initial === undefined ? {} : { initial }) };
    changed(this.paneId);
  }

  /**
   * A thread Codex started (`announced`) or Ovis subscribed to. One started anew becomes the pane's own; of the threads
   * loaded as Ovis connected, the first, or one that runs over one only guessed.
   */
  private started(thread: Json, announced: boolean): void {
    if (typeof thread["id"] !== "string") return;
    if (typeof thread["parentThreadId"] === "string" || thread["ephemeral"] === true) this.subagents.add(thread["id"]);
    else if (announced) this.own(thread["id"], true);
    else if (this.thread === null || (!this.selected && isObject(thread["status"]) && thread["status"]["type"] === "active")) this.own(thread["id"], false);
  }

  /** `threadId` is the pane's own thread: what was known of another, its turn's end too, goes. */
  private own(threadId: string, sure: boolean): void {
    if (this.viewer && this.viewer.choice?.threadId !== threadId) return;
    if (this.subagents.has(threadId)) return;
    if (this.thread === threadId && (this.selected || !sure)) return;
    this.following = null;
    if (this.thread !== null && this.thread !== threadId) this.retireRequests();
    this.selected = sure ? { threadId, selection: crypto.randomUUID() } : null;
    if (this.thread === threadId) {
      changed(this.paneId);
      return;
    }
    this.thread = threadId;
    this.turn = null;
    this.turnId = null;
    this.toldFailedTurn = null;
    this.resumedActive = false;
    this.context = null;
    this.rerouted = null;
    this.model = null;
    this.settings = undefined;
    this.runs = null;
    this.runningTurn = null;
    this.tellTurnEnds(false);
    publishConversationDelta(this.paneId, { reset: true });
    changed(this.paneId);
  }

  /** Whether a turn of `threadId` is the pane's: its own thread's, or any but a subagent's before Codex named one. */
  private ownTurn(threadId: string | null): threadId is string {
    return threadId !== null && !this.subagents.has(threadId) && (this.thread === null || threadId === this.thread);
  }

  private tellFailure(turnId: string): void {
    if (this.toldFailedTurn === turnId) return;
    this.toldFailedTurn = turnId;
    this.hub.tellTurn(this.paneId, SOURCE.kind, { turn: "ended", prompt: turnId, failed: true });
  }

  status(forUse?: "message"): ServedStatus | null {
    if (forUse === "message" && !this.selected) return null;
    if (this.viewer && this.selection() === null) return null;
    return this.thread === null ? null : {
      threadId: this.thread, context: this.context, model: this.rerouted?.model ?? null,
      ...(this.settings === undefined ? {} : { settings: this.settings }),
    };
  }

  questions(): CodexAsk[] {
    return [...this.asks.values()].filter((ask) => ask.threadId === this.thread);
  }

  /** Whether the server is known to wait on no question of the pane's own thread. */
  waitsOnNone(): boolean {
    return this.thread !== null && this.resumed.has(this.thread) && this.questions().length === 0;
  }

  /** Sends `answers` to question `key` of the pane's own thread, once, while the server still waits on it. */
  answer(key: string, answers: Record<string, { answers: string[] }>): boolean {
    const ask = this.asks.get(key);
    if (ask === undefined || ask.threadId !== this.selection()?.threadId) return false;
    this.finish(key);
    this.send({ id: JSON.parse(key) as unknown, result: { answers } });
    return true;
  }

  /** Question `key` takes no answer any more. */
  private finish(key: string): void {
    const ask = this.asks.get(key);
    if (ask === undefined) return;
    this.asks.delete(key);
    this.done.push({ ask, at: Date.now() });
    this.done.splice(0, this.done.length - DONE_KEPT);
  }

  private receive(data: string): void {
    let message: unknown;
    try { message = JSON.parse(data); } catch { return; }
    if (!isObject(message)) return;
    const method = message["method"];
    const params = isObject(message["params"]) ? message["params"] : {};
    if (typeof method !== "string") {
      if (typeof message["id"] === "number") {
        const resolve = this.calls.get(message["id"]);
        this.calls.delete(message["id"]);
        resolve?.(message);
      }
      return;
    }
    if (message["id"] !== undefined) return this.request(message["id"], method, params);
    const threadId = typeof params["threadId"] === "string" ? params["threadId"] : null;
    switch (method) {
      case "thread/started": {
        const thread = params["thread"];
        if (!isObject(thread)) break;
        this.started(thread, true);
        if (this.thread !== null && thread["id"] === this.thread && this.settings === undefined) this.tellSettings(thread, "start");
        // only while nothing else was heard of it: an announcement can come after the thread's own first turn started
        if (!this.viewer && this.thread !== null && thread["id"] === this.thread && runsTurn(thread["status"]) === false && this.runs === null && this.turnId === null) {
          this.fresh = this.thread;
          this.threadRuns(false);
        }
        break;
      }
      case "thread/status/changed": {
        const status = isObject(params["status"]) ? params["status"] : {};
        if (threadId !== null && threadId === this.thread) {
          this.threadRuns(runsTurn(status));
          // Codex tells a turn's turn/completed only to the thread's subscribers: of a thread Ovis does not follow (a
          // first turn that ended before Ovis's resume took), this is the end of every turn waited for
          if (this.runs === false && !this.resumed.has(threadId)) this.tellTurnEnds(true);
        }
        if (threadId === null || status["type"] !== "active") break;
        if (threadId === this.fresh) this.fresh = null;
        if (this.ownTurn(threadId) && this.turn !== "running") this.turn = "running";
        void this.subscribe(threadId).catch(() => this.close());
        break;
      }
      case "turn/started": {
        const turn = isObject(params["turn"]) ? params["turn"] : {};
        const root = typeof turn["rootTurnId"] === "string" && turn["rootTurnId"] !== turn["id"] ? turn["rootTurnId"] : null;
        // the reviewer's turn of a review this very thread entered: the thread's own turn, known by the review's
        const reviewed = root !== null && threadId !== null && this.reviews.get(threadId) === root ? root : null;
        // a subagent's turn names the parent's turn it runs under as its root (0.171.0)
        if (threadId !== null && root !== null && reviewed === null) this.subagents.add(threadId);
        if (threadId === null || this.subagents.has(threadId)) break;
        if (this.viewer && this.selection()?.threadId !== threadId) break;
        this.own(threadId, true);
        if (threadId === this.fresh) this.fresh = null;
        const before = this.turnId;
        this.turn = "running";
        this.runs = true;
        this.turnId = reviewed ?? (typeof turn["id"] === "string" ? turn["id"] : null);
        this.runningTurn = this.turnId;
        // a thread's turns come one after another: one that starts is the end of every other one waited for, also
        // where that one's own turn/completed never came
        if (this.runningTurn !== null) this.tellTurnEnds(true, (wanted) => wanted !== this.runningTurn);
        // A new turn drops the previous failure from display and dedupe, even without a new herdr title.
        if (this.turnId === null || (this.turnId !== before && this.turnId !== this.toldFailedTurn)) {
          this.toldFailedTurn = null;
          this.hub.tellTurn(this.paneId, SOURCE.kind, { turn: "began", prompt: this.turnId });
        }
        if (this.rerouted !== null && this.rerouted.turnId !== this.turnId) { this.rerouted = null; changed(this.paneId); }
        publishConversationDelta(this.paneId, { reset: true });
        break;
      }
      case "item/agentMessage/delta": {
        if (threadId === null || threadId !== this.thread || this.subagents.has(threadId)) break;
        const delta = typeof params["delta"] === "string" ? params["delta"] : "";
        if (delta === "") break;
        const itemId = typeof params["itemId"] === "string" ? params["itemId"] : undefined;
        publishConversationDelta(this.paneId, { kind: "text", delta, ...(itemId !== undefined ? { itemId } : {}) });
        break;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        if (threadId === null || threadId !== this.thread || this.subagents.has(threadId)) break;
        const delta = typeof params["delta"] === "string" ? params["delta"] : "";
        if (delta === "") break;
        const itemId = typeof params["itemId"] === "string" ? params["itemId"] : undefined;
        publishConversationDelta(this.paneId, { kind: "thinking", delta, ...(itemId !== undefined ? { itemId } : {}) });
        break;
      }
      case "thread/settings/updated": {
        const settings = params["threadSettings"];
        if (threadId === null || threadId !== this.thread || !isObject(settings)) break;
        // This is a snapshot, not a patch: when it names no effort, the chat uses its rollout or
        // screen again instead of keeping the effort from a previous mode.
        this.tellSettings(settings, "update");
        break;
      }
      case "thread/tokenUsage/updated": {
        const context = threadId === this.thread ? tokenContext(params) : null;
        if (context === null || JSON.stringify(context) === JSON.stringify(this.context)) break;
        this.context = context;
        changed(this.paneId);
        break;
      }
      case "model/rerouted":
        // only the turn the pane's thread runs now: a late one for a turn before it names no model of this one
        if (threadId !== this.thread || typeof params["turnId"] !== "string" || (this.turnId !== null && params["turnId"] !== this.turnId)
          || typeof params["toModel"] !== "string" || params["toModel"].trim() === "") break;
        this.rerouted = { turnId: params["turnId"], model: params["toModel"] };
        changed(this.paneId);
        break;
      case "error": {
        // 0.171.0's ErrorNotification includes retryable notices. A terminal one (including usageLimitExceeded)
        // can precede turn/completed and is the same turn's failure, not another alert.
        const error = params["error"];
        if (threadId !== null && threadId === this.thread && this.ownTurn(threadId)
          && (this.turn === "running" || (this.turn === null && this.resumedActive))
          && params["willRetry"] === false && typeof params["turnId"] === "string"
          && (this.turnId === null || params["turnId"] === this.turnId) && isObject(error) && typeof error["message"] === "string") {
          this.tellFailure(params["turnId"]);
        }
        break;
      }
      case "turn/completed": {
        const turn = isObject(params["turn"]) ? params["turn"] : {};
        const id = typeof turn["id"] === "string" ? turn["id"] : null;
        if (this.ownTurn(threadId)) {
          this.turn = turn["status"] === "failed" ? "failed" : "answered";
          if (threadId === this.thread && this.turn === "failed" && id !== null && (this.turnId === null || this.turnId === id)) this.tellFailure(id);
        }
        if (threadId !== null && threadId === this.thread) {
          // the end of a turn before the one the server named last is not the end of that one
          if (id === null || this.runningTurn === null || this.runningTurn === id) this.threadRuns(false);
          // one that names no turn is no named turn's end: which turn ended can no longer be told
          if (id === null) this.tellTurnEnds(false);
          else {
            // a turn's first turn/completed says how it ended: one told again changes nothing
            if (!this.completed.has(id)) {
              const status = turn["status"];
              this.completed.set(id, status === "completed" ? "finished" : status === "interrupted" ? "cancelled" : status === "failed" ? "failed" : "outcome_unknown");
              if (this.completed.size > COMPLETED_KEPT) this.completed.delete(this.completed.keys().next().value!);
            }
            this.tellTurnEnds(true, (wanted) => wanted === id);
          }
          publishConversationDelta(this.paneId, { reset: true, final: true });
        }
        break;
      }
      case "item/started": {
        const item = isObject(params["item"]) ? params["item"] : {};
        // a subagent Codex starts is told on the parent's thread before its own thread runs; a client that did not
        // start it gets no thread/started for it (0.171.0)
        if (item["type"] === "subAgentActivity" && typeof item["agentThreadId"] === "string" && item["agentThreadId"] !== threadId) {
          this.subagents.add(item["agentThreadId"]);
          // its turn came first and was taken for the pane's: the parent, which runs a turn now, is
          if (this.thread === item["agentThreadId"] && threadId !== null) { this.own(threadId, true); this.turn = "running"; }
        }
        if (item["type"] === "enteredReviewMode" && threadId !== null && typeof params["turnId"] === "string") this.reviews.set(threadId, params["turnId"]);
        if (item["type"] !== "fileChange" || typeof item["id"] !== "string" || !Array.isArray(item["changes"])) break;
        const edits = item["changes"].flatMap((change): FileChange[] => {
          if (!isObject(change) || typeof change["path"] !== "string" || typeof change["diff"] !== "string") return [];
          const kind = isObject(change["kind"]) && typeof change["kind"]["type"] === "string" ? change["kind"]["type"] : "update";
          const movePath = isObject(change["kind"]) && typeof change["kind"]["move_path"] === "string" ? change["kind"]["move_path"] : undefined;
          return [{ path: change["path"], kind, diff: change["diff"], ...(movePath === undefined ? {} : { movePath }) }];
        });
        this.changes.set(item["id"], edits);
        break;
      }
      case "item/completed": {
        const item = isObject(params["item"]) ? params["item"] : {};
        if (typeof item["id"] === "string") this.changes.delete(item["id"]);
        break;
      }
      case "serverRequest/resolved": {
        const key = JSON.stringify(params["requestId"]);
        this.held.get(key)?.();
        this.held.delete(key);
        this.finish(key);
        break;
      }
    }
  }

  /**
   * An approval goes to the hub as a card; a question of the pane's own thread is kept by its id until the server says
   * it was answered; any other request is the TUI's to answer.
   */
  private request(id: unknown, method: string, params: Json): void {
    const selected = this.selection();
    if (!selected || selected.threadId !== params["threadId"]) return;
    const key = JSON.stringify(id);
    if (method === "item/tool/requestUserInput") {
      const ask = params["threadId"] === this.thread ? askOf(key, params) : null;
      if (ask !== null) this.asks.set(key, ask);
      return;
    }
    if (!APPROVAL_METHODS.has(method)) return;
    if (this.held.has(key)) return;
    const card = codexCard(method, params, this.changes);
    if (card === null) return;
    const release = this.hub.hold(this.paneId, SOURCE, card, (decision) => {
      this.held.delete(key);
      const result = decision === null || this.selection() !== selected ? null : codexAnswer(method, params, decision);
      if (result !== null) this.send({ id, result });
    });
    if (release !== null) this.held.set(key, release);
  }

  private retireRequests(): void {
    for (const release of this.held.values()) release();
    this.held.clear();
    this.asks.clear();
    this.changes.clear();
  }

  private end(): void {
    if (this.closed) return;
    this.closed = true;
    this.viewer?.watch.close();
    this.retireRequests();
    this.tellTurnEnds(false);
    publishConversationDelta(this.paneId, { reset: true });
    if (this.thread !== null) changed(this.paneId);
    for (const resolve of this.calls.values()) resolve({ error: { message: "closed" }, closed: true });
    this.calls.clear();
    this.onClose();
  }

  close(): void {
    try { this.socket.close(); } catch {}
    this.end();
  }
}

/**
 * How many answered questions a pane keeps, and for how long, so a card of one its TUI still draws is not answered
 * again (codex-question.ts).
 */
const DONE_KEPT = 16;
const DONE_MS = 10_000;

export interface Done { ask: CodexAsk; at: number }

export const instances = new Set<CodexServers>();

export interface CodexSelection { readonly threadId: string; readonly selection: string }

export function servedSelection(paneId: string): CodexSelection | null {
  return servedConnection(paneId)?.selection() ?? null;
}

/**
 * The last turn's end of the Codex Ovis started on its own server in `paneId`, as the server said (`turn/completed`):
 * null where Ovis has no connection to one there.
 */
export function servedTurnEnd(paneId: string): TurnEnd | null {
  for (const servers of instances) {
    const end = servers.turnEnd(paneId);
    if (end !== null) return end;
  }
  return null;
}

/**
 * What the Codex server Ovis started in `paneId` said of the pane's own thread (codex-status.ts): null where Ovis has
 * no connection to one there, or the server has named no thread yet.
 */
export function servedStatus(paneId: string, forUse?: "message"): ServedStatus | null {
  for (const servers of instances) {
    const status = servers.connection(paneId)?.status(forUse) ?? null;
    if (status !== null) return status;
  }
  return null;
}

/**
 * The conversations the Codex server Ovis started in `paneId` holds for the TUI whose command line is `argv`
 * (Connection.conversations): `unknown` where it did not tell, null where Ovis has no connection to it, or `argv` is
 * not that launch's TUI.
 */
export async function servedConversations(paneId: string, argv: readonly string[]): Promise<{ threadId: string; path: string | null; running: boolean }[] | "unknown" | null> {
  for (const servers of instances) {
    const found = await servers.conversations(paneId, argv);
    if (found !== null) return found;
  }
  return null;
}

/** The pane transcript reader bound this thread to the pane; let its own app server follow that binding. */
export function followServedThread(paneId: string, threadId: string): void {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection === null) continue;
    connection.observe(threadId);
    return;
  }
}

/**
 * Answers question `key` the Codex server Ovis started in `paneId` waits on, as data, once: false where it waits on
 * it no more (answered from the terminal, or by Ovis already) or Ovis has no connection there. Codex takes the first
 * answer and ignores a later one (serverRequest/resolved tells every client).
 */
export function answerServedQuestion(paneId: string, key: string, answers: Record<string, { answers: string[] }>): boolean {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection) return connection.answer(key, answers);
  }
  return false;
}

/**
 * The questions of the Codex Ovis started in `paneId` answered in the last DONE_MS, by Ovis or from the terminal, also
 * where Ovis lost its connection to the server since; oldest first.
 */
export function servedAnswered(paneId: string): CodexAsk[] {
  for (const servers of instances) {
    const done = servers.answered(paneId);
    if (done !== null) return done.filter(({ at }) => Date.now() - at < DONE_MS).map(({ ask }) => ask);
  }
  return [];
}

/** Whether the Codex server Ovis is connected to in `paneId` is known to wait on no question of the pane's own thread. */
export function servedWaitsOnNone(paneId: string): boolean {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection) return connection.waitsOnNone();
  }
  return false;
}

/**
 * Runs the bare `/plan` for thread `threadId` through the Codex server Ovis started in `paneId` (Connection.plan):
 * `unsent` where Ovis has no connection there.
 */
export async function servedPlan(paneId: string, threadId: string, mayWrite: () => boolean, confirm?: () => Promise<boolean>): Promise<"unsent" | "changed" | "applied" | "unknown"> {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection) return await connection.plan(threadId, mayWrite, confirm);
  }
  return "unsent";
}

/**
 * Sends `input` as a new turn of thread `threadId` through the Codex server Ovis started in `paneId`
 * (Connection.startTurn). The caller already found the thread, so losing that connection invalidates the send.
 */
export async function servedTurn(paneId: string, threadId: string, input: string, clientId: string, mayWrite: () => boolean, confirm?: () => Promise<boolean>): Promise<"unsent" | "changed" | "unknown" | ServedTurn> {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection) return await connection.startTurn(threadId, input, clientId, mayWrite, confirm);
  }
  return "changed";
}

/**
 * Ovis's open connection to the Codex server it started in `paneId`, or null: what a control binds to, so a request
 * never goes through a connection to a launch that took the pane's place since.
 */
export function servedConnection(paneId: string): Connection | null {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection) return connection;
  }
  return null;
}

/**
 * Whether Ovis started Codex on its own server in `paneId`, connected or still coming up: the pane whose `/plan` can go
 * as data (until the connection knows the thread, it is typed).
 */
export function servesCommands(paneId: string): boolean {
  for (const servers of instances) if (servers.launchedHere(paneId)) return true;
  return false;
}

/** The questions the Codex server Ovis started in `paneId` waits on for the pane's own thread, oldest first. */
export function servedQuestions(paneId: string): CodexAsk[] {
  for (const servers of instances) {
    const connection = servers.connection(paneId);
    if (connection) return connection.questions();
  }
  return [];
}

const listeners = new Set<(paneId: string) => void>();

/** Calls `listener` with a pane whose servedStatus changed; the returned function stops that. */
export function onServedStatus(listener: (paneId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(paneId: string): void {
  for (const listener of listeners) listener(paneId);
}
