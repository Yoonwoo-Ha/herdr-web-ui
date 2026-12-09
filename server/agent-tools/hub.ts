import { chmodSync, existsSync, lstatSync, rmSync, statSync, appendFileSync } from "node:fs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { createServer, type Server, type Socket } from "node:net";
import { HubConnections, LineStream } from "./connections.ts";
import { FapEvents } from "./events.ts";
import type { SidebarObserver } from "./sidebar-turn.ts";
import { sessionSnapshot } from "../herdr/client.ts";
import type { PaneInfo } from "../../shared/herdr-api.generated.ts";
import { lockSessionResume, resumeSessionId, SESSION_ID } from "../session-resume.ts";
import { codexShownRollout } from "../codex.ts";
import { omoSessionForPane } from "../omo.ts";
import { ompHeldTranscript } from "../omp.ts";
import { BROWSER_CALLS, browserCall, FAP_CONTRACT, FAP_FACE, HARNESS_LIMITS, LEGACY_CONTRACT, LEGACY_TOOL_SCHEMAS, STREAM_SCHEMAS, TOOL_SCHEMAS, UNASKED_HARNESSES, VIEW_VERBS, answer, harnessVerb, isRecord, isView, legacyVerb, refuse, type Contract, type FapCallName, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import { callProblem, eventLine, faceAnswer, faceCall, faceEvents, givenArgs, turnView, type FaceExecOptions, type FacePort } from "./fap-face.ts";
import { fail } from "./fap-errors.ts";
import { contentOf, contentRefusal, type ContentMessage } from "./fap-content.ts";
import { FapFiles } from "./fap-files.ts";
import type { ConversationTurn } from "../../shared/protocol.ts";
import type { FapEvent, SessionState } from "../../shared/harness-contract.generated.ts";
import { projectSafeCommand } from "../entries.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { AcpChildren } from "../acp/children.ts";
import type { TurnEvent } from "../approvals/hub.ts";
import { paneConversation } from "../conversation.ts";
import { harnessPresets, type HarnessCommand } from "./harnesses.ts";
import { PANE_RUN, PEER_RUN, RunStore, type Run } from "./runs.ts";
import { cardShows, crossPcCards, type Card, type CardAsk, type CrossPcCards } from "./cards.ts";
import { RemoteDriver } from "./drivers/remote.ts";
import { terminalWire } from "../../shared/agent-descriptions.ts";
import { schemaPrompt, schemaProblem, strictProblem, structuredOutcome } from "./json-schema.ts";
import { pcServerId } from "../../shared/machines.ts";
import { Ledger, receiptOf, type FormerSession, type ToolChild } from "./ledger.ts";
import { validArgs } from "./guards.ts";
import { fromLegacy, toLegacy, type FapCall } from "./verbs.ts";
import { HarnessView, type ViewOptions } from "./view.ts";
import { provePane, socketPeer, stillIn, type PaneReader } from "./pane-proof.ts";
import { OVIS_AGENT_LAUNCH_LABEL } from "./launch.ts";
import { AcpDriver } from "./drivers/acp.ts";
import { NativeFapDriver } from "./drivers/fap.ts";
import { acpSpec, loadFapSpecs } from "./fap-specs.ts";
import { hcFapCore, type FapCore } from "./drivers/core.ts";
import { ModelChangeFailed, type ModelControl, type Refusal, type SessionDriver } from "./drivers/driver.ts";
import { paneModelControl } from "../pane-model.ts";
import { FAP_LABEL, NEW_WORKSPACE, TerminalDriver, childLimitMs, type AgentServer, type TerminalApprovals, type TraceEntry } from "./drivers/terminal.ts";
import { hasNoControlCharacters } from "../../shared/launch-rules.ts";
import { untrusted } from "./turns.ts";
import { enqueue, keySent, markRefused, markSent, pending, queueAhead, queuedAs, queuedEntry, sentAs, type QueuedSend } from "./send-queue.ts";
import { OWNER_LABEL } from "../herdr-core/layout-ops.ts";
import type { BrowserCaller, BrowserCalls } from "./browser-calls.ts";
import { BROWSER_CDP_ENV, TERMINAL_GRANT, type BuiltInBrowserLaunch } from "../../shared/browser-tools.ts";

/** event streams one run may hold open at once */
const STREAMS_PER_RUN = 4;
/** how long a terminal send may spend readying the TUI's input box */
const FREE_INPUT_MS = 20_000;
/** a line on an open stream that says it is alive, as hc's own stream does */
const HEARTBEAT_MS = 15_000;
/** a paired device's id (devices.ts): the only caller another PC's agent may come through */
const DEVICE_ID = /^[0-9a-f]{16}$/;
/** the variables a lead may give its child (FAP design 11.9): an allow list, never Ovis's, the core's or a loader's */
const LEAD_ENV = /^(TMPDIR|DORI_[A-Z0-9_]{1,59})$/;
/** the most report bytes one read answers, inside a socket answer's own cap */
const REPORT_READ_BYTES = 192 * 1024;
const claimHash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newClaim = () => randomBytes(32).toString("base64url");
/** settles with `promise`, or after `ms`, or when `signal` aborts, whichever is first */
function within(promise: Promise<unknown>, ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(done => {
    const timer = setTimeout(done, ms);
    const stop = () => { clearTimeout(timer); done(); };
    signal.addEventListener("abort", stop, { once: true });
    promise.then(stop, stop);
  });
}
/** how a card and Settings name the run that asks: its harness and pane, or the child it is */
function callerName(run: Run, row: ToolChild | undefined): string {
  // named by its pane, as Settings lists it away from that pane
  const who = run.harness === PANE_RUN ? `the agent in pane ${run.self}` : row ? `${run.harness} (child ${row.terminal})` : `${run.harness} in pane ${run.self}`;
  return run.started_by === null ? who : `${who}, started by another agent`;
}

interface Options extends ViewOptions {
  readonly sidebar?: SidebarObserver;
  readonly acp: AcpChildren;
  readonly dir: string;
  readonly setting: () => HarnessToolSetting;
  readonly paneRunEpoch?: () => string | null;
  readonly now?: () => number;
  readonly resolve?: (kind: string) => HarnessCommand | null;
  /** this PC's herdr-core panes; tests give their own */
  readonly panes?: PaneReader;
  /** the approval hub, whose hooks tell a terminal child's turns and mode */
  readonly approvals?: TerminalApprovals | null;
  readonly core?: FapCore;
  /** where the terminal wire finds an agent's program; tests give their own */
  readonly which?: (binary: string) => string | null;
  readonly conversation?: (paneId: string) => Promise<readonly ConversationTurn[]>;
  /** readies a terminal child's input box before a send (the core's freeClaudeInput); none in tests that need none */
  readonly freeInput?: (paneId: string, kind: string, sent: string | null, deadline: number, mayType: () => boolean) => Promise<void>;
  /**
   * Whether the agent's own input box is drawn and empty (core.inputEmpty): false where a dialog stands in its place,
   * null for an agent it cannot read. A line typed for the model switch goes only where it is true.
   */
  readonly inputEmpty?: (paneId: string, kind: string) => Promise<boolean | null>;
  /** the agents' own servers Ovis runs beside their TUIs, the terminal wire's rank (a) sources */
  readonly servers?: { readonly codex?: AgentServer };
  /** how this PC reaches another PC's own Ovis now (machines.ts endpoint): a start there goes to its FAP */
  readonly reach?: (machine: string) => { url: string; token: string } | undefined;
  /** runs a program on another machine of herdr-core (its `machine.exec`): a child there is held to the version it tells */
  readonly machineExec?: (on: string, argv: string[], cwd: string | null) => Promise<{ code?: number | null; stdout: string; stderr: string }>;
  /** the starts on another PC that wait for a person's approval card; tests give their own */
  readonly cards?: CrossPcCards;
  /** the most one call waits for a person's answer to its card (its own time otherwise); tests give their own */
  readonly cardWaitMs?: number;
  readonly fetch?: typeof fetch;
  /** a pane's model and reasoning controls, as the composer's switch reaches them; tests give their own */
  readonly modelControl?: (pane: string) => Promise<ModelControl | null>;
  /**
   * the desktop app's built-in browser for a child on this PC whose harness has it as its browser (server/agent-launch.ts
   * builtInBrowserFor), its token bound to the child's pane once that is made, and taken back when the start fails
   */
  readonly browser?: { issue: (kind: string) => (BuiltInBrowserLaunch & { key: string; bind: (pane: string) => void }) | null; drop: (key: string) => void };
  /** the browser calls (`ovis_browser_*`), answered for the pane a run or a proved process is in; none where this PC offers no browser */
  readonly browserCalls?: BrowserCalls;
  /** the agent detected in a pane now (the session's snapshot), whose Browser tool choice a pane's browser calls follow */
  readonly paneAgent?: (pane: string) => Promise<string | null>;
  readonly resumePanes?: () => Promise<PaneInfo[]>;
}
const PANE_CALL_FIELDS = new Set(["contract", "id", "principal", "pane_hint", "verb", "args"]);
const hcPanes: PaneReader = {
  list: async () => (await coreConnection().call("terminal.list", {})).terminals,
  get: address => coreConnection().call("terminal.get", { terminal: address }).catch(() => null),
};
const isRefusal = (value: object): value is Refusal => "error" in value;
export class AgentToolHub {
  readonly address: string;
  readonly runs: RunStore;
  private server: Server | null = null;
  private readonly connections = new HubConnections();
  private readonly ledger: Ledger;
  /** each child's FAP events and turn results as files, which a receipt's `events_path` and `result_path` name */
  private readonly files: FapFiles;
  /** each turn result being written to its file, by session and turn */
  private readonly writing = new Map<string, Promise<void>>();
  private readonly view: HarnessView;
  private readonly acp: AcpDriver;
  private readonly fap: NativeFapDriver;
  private readonly terminal: TerminalDriver;
  private readonly now: () => number;
  private readonly waits = new Map<string, number>();
  private readonly tails = new Map<string, Promise<unknown>>();
  private closed = false;
  readonly events = new FapEvents();
  private readonly streams = new Map<string, number>();
  /** each open stream's recheck, run at once when grants change, so a revoked caller hears nothing more */
  private readonly wakes = new Set<() => void>();
  /** who owned each recently closed session: a stream (or its replay) still tells that run its session_closed */
  private readonly closedBy = new Map<string, string>();
  private watching: (() => void) | null = null;
  private readonly remote: RemoteDriver;
  /** the terminal wire of each machine of herdr-core a child was opened on */
  private readonly machineDrivers = new Map<string, TerminalDriver>();
  private readonly cards: CrossPcCards;
  /** each approved card's one start, as it runs */
  private readonly launching = new Map<string, Promise<void>>();
  private readonly unanswer: () => void;
  /** lead children whose start is under way (FAP design 11.9: the 32 cap counts them) */
  private leadStarting = 0;
  /** the open keys of starts under way, run and key: a claim does not give a run a second child under one of them */
  private readonly opening = new Set<string>();
  /** children whose oldest queued message is being sent */
  private readonly pumping = new Set<string>();
  /** children something woke while their queue was being sent: looked at again once that send settles */
  private readonly pumpAgain = new Set<string>();
  /** the queued turn ids whose end was told under them */
  private readonly queuedTold = new Set<string>();
  constructor(private readonly options: Options) {
    this.address = join(options.dir, "hub.sock");
    this.runs = new RunStore(options.dir, options.paneRunEpoch);
    this.now = options.now ?? Date.now;
    this.ledger = new Ledger(options.dir);
    this.files = new FapFiles(join(options.dir, "fap"));
    this.fap = new NativeFapDriver({ ledger: this.ledger, runs: this.runs, events: this.events, now: this.now, address: this.address, specsDir: options.specsDir });
    this.view = new HarnessView(options, options.acp, this.ledger, this.fap);
    this.acp = new AcpDriver({ acp: options.acp, ledger: this.ledger, runs: this.runs, now: this.now, specsDir: options.specsDir, ...(options.resolve && { resolve: options.resolve }),
      tools: tokenFile => this.command(tokenFile), address: this.address, signInNeeded: this.view.signInNeeded, events: this.events });
    this.terminal = new TerminalDriver({ core: options.core ?? hcFapCore, ledger: this.ledger, runs: this.runs, now: this.now, address: this.address,
      which: options.which ?? (binary => Bun.which(binary, { PATH: process.env["PATH"] })), version: (executable, launch) => options.acp.versionOutput(executable, launch),
      approvals: options.approvals ?? null, conversation: options.conversation ?? (async pane => (await paneConversation(pane, undefined, { prompts: 3 })).turns), events: this.events,
      sidebar: options.sidebar,
      ...(options.freeInput && { freeInput: (pane: string, kind: string, sent: string | null, mayType: () => boolean) => options.freeInput!(pane, kind, sent, Date.now() + FREE_INPUT_MS, mayType) }),
      ...(options.servers && { servers: options.servers }),
      // a fixture recording run (drivers/contract.test.ts): every fact the terminal wire sees, one JSON line each
      ...(process.env["OVIS_FAP_TRACE"] && { trace: (entry: TraceEntry) => appendFileSync(process.env["OVIS_FAP_TRACE"]!, `${JSON.stringify(entry)}\n`, { mode: 0o600 }) }) });
    this.remote = new RemoteDriver({ reach: options.reach ?? (() => undefined), now: this.now, ...(options.fetch && { fetch: options.fetch }) });
    this.cards = options.cards ?? crossPcCards;
    this.cards.persist(join(options.dir, "cards.json"));
    this.cards.stale = card => !this.runs.run(card.ask.run) ? "The agent that asked has ended."
      : !(this.options.machines?.() ?? []).some(m => m.id === card.ask.machine.id) ? "That PC was removed." : null;
    this.unanswer = this.cards.onAnswer(card => {
      // an Allow starts at once, never when the caller next asks: what the person allowed is what starts, now
      if (card.state.state === "approved") void this.launch(card);
      const { ask } = card, by = card.state.state === "approved" || card.state.state === "denied" ? card.state.by : "unknown";
      this.ledger.auditApproval({ id: card.id, run: ask.run, pane: ask.pane, machine: ask.machine.id, harness: ask.harness }, by.replace(/^always:/, ""),
        card.state.state !== "approved" ? "denied" : card.grant ? "always" : "allowed");
    });
    this.settingsChanged();
    this.events.listen(event => {
      const row = event.type === "session_closed" ? this.ledger.children.get(event.session) : undefined;
      if (!row) return;
      this.closedBy.set(event.session, row.starter);
      if (this.closedBy.size > 4096) this.closedBy.delete(this.closedBy.keys().next().value!);
    });
    this.events.listen(event => this.record(event));
    // a turn's end, or a child back at rest, sends the next message queued behind it
    this.events.listen(event => {
      const rests = event.type === "turn_ended" || event.type === "state" && (event.state?.state === "idle" || event.state?.state === "done");
      const row = rests ? this.ledger.children.get(event.session) : undefined;
      if (row) this.pump(row);
    });
    // turns a FAP agent left open when Ovis stopped end now, once their ends reach the child's files
    this.fap.recover();
    // queued messages outlive a restart: one whose send was under way may have reached the agent and is never sent again;
    // the rest go as their child comes to rest, and a child already at rest is asked now
    for (const row of this.ledger.children.values()) {
      for (const entry of pending(row).filter(e => e.sending)) this.refuseQueued(row, entry, "Ovis stopped while this queued message was being sent: it may have reached the agent. Read the thread before sending it again.");
      this.pump(row);
    }
    if ([...this.ledger.children.values()].some(row => row.drive === "terminal")) this.watchCore();
  }
  /** hc's reports on terminal children feed their state and turn-end events; opened with the first terminal child. */
  private watchCore(): void {
    if (this.watching || this.closed) return;
    this.watching = (this.options.core ?? hcFapCore).events(terminal => {
      const rows = [...this.ledger.children.values(), ...this.terminal.adoptedRows()].filter(row => row.drive === "terminal" && !row.remote && (terminal === null || row.terminal === terminal));
      for (const row of rows) void this.terminalOf(row).observe(row).catch(() => undefined);
    });
  }
  /**
   * A person typed into a pane through Ovis: a terminal child there is theirs from now on, since a person wins. Returns
   * what hands it back, as it was, when nothing they sent reached it.
   */
  personTyped(paneId: string): () => void {
    const took = this.terminal.personTyped(paneId);
    // what its agent parent queued there will never go: it ends now
    const row = this.ledger.children.get(paneId);
    if (row) this.pump(row);
    return () => { if (took && row?.held) { row.held = false; this.ledger.save(); } };
  }
  get setting() { return this.options.setting(); }
  /** A turn a hook told of, for the terminal child it ran in (the approval hub's onTurn). */
  hookTurn(paneId: string, turn: TurnEvent): void { this.terminal.hookTurn(paneId, turn); }
  private driverOf(row: ToolChild): SessionDriver { return row.remote ? this.remote : row.drive === "terminal" ? this.terminalOf(row) : row.drive === "fap" ? this.fap : this.acp; }
  private terminalOf(row: ToolChild): TerminalDriver { return row.machine ? this.machineDriver(row.machine) : this.terminal; }
  /**
   * The terminal wire on a machine of herdr-core (`hc-<its id>`, machines.ts), where no Ovis runs: the agent's program by
   * its name there, its version told there, and no hook or reader (FAP design 8, tier C).
   */
  private machineDriver(id: string): TerminalDriver {
    const known = this.machineDrivers.get(id);
    if (known) return known;
    const hc = id.slice("hc-".length);
    const exec = this.options.machineExec ?? (async (on: string, argv: string[], cwd: string | null) => coreConnection().call("machine.exec", { on, argv, cwd, timeout: 10 }));
    const driver = new TerminalDriver({ core: this.options.core ?? hcFapCore, ledger: this.ledger, runs: this.runs, now: this.now, address: this.address, which: binary => binary,
      version: async (executable, launch) => {
        const ran = await exec(hc, [executable, "--version"], launch.cwd || null).catch(() => null);
        return ran && ran.code === 0 ? `${ran.stdout}${ran.stderr}` : null;
      },
      approvals: null, conversation: async () => [], answerGraceMs: 0, events: this.events, machine: { id, hc } });
    this.machineDrivers.set(id, driver);
    return driver;
  }
  /** The wire a child opens on (FAP design 9.1): the one named, else ACP where it works here, else the terminal bridge. */
  private driverFor(kind: string, wire: unknown, preset?: unknown): SessionDriver | Refusal {
    // a preset only a terminal's launch can pin opens there, when no wire is named
    const pinsPreset = (preset === "accept-edits" || preset === "auto") && harnessPresets(kind).includes(preset);
    const drivers: SessionDriver[] = pinsPreset ? [this.terminal, this.acp, this.fap] : [this.acp, this.terminal, this.fap];
    if (wire !== undefined) {
      const named = drivers.find(driver => driver.wire === wire);
      return named?.opens(kind) ? named : refuse("unsupported", `The ${String(wire)} wire cannot open this harness here: open the agent in a terminal instead.`);
    }
    return drivers.find(driver => driver.opens(kind)) ?? refuse("start_failed", "This harness has no supported ACP adapter.");
  }
  /** A lead agent now (FAP design 11.0): a depth-0 run of this PC while the person has Lead agents on. */
  private isLead(run: { depth: number; started_by?: string | null; harness?: string }): boolean {
    const setting = this.setting;
    return setting.level === "start" && setting.lead === true && run.depth === 0 && !run.started_by && run.harness !== PEER_RUN;
  }
  /** The lead child this run is, while Lead agents is on: the one that may report to its lead. */
  private leadChild(run: Run): ToolChild | null {
    const row = this.ledger.children.get(run.self);
    return row?.run === run.id && row.lead && this.setting.level === "start" && this.setting.lead === true ? row : null;
  }
  private verbs(principal: { depth: number; started_by?: string | null; harness?: string }, contract: Contract = FAP_CONTRACT): readonly string[] {
    const policy = this.setting;
    // what another PC's agent opened here is a leaf for good: it opens nothing without a card of its own
    if (principal.started_by && this.runs.run(principal.started_by)?.harness === PEER_RUN) return VIEW_VERBS;
    // claim is a lead's, report a lead's child's (FAP design 11): listed only where they would be answered
    const all = Object.keys(contract === LEGACY_CONTRACT ? LEGACY_TOOL_SCHEMAS : TOOL_SCHEMAS).filter(verb => verb !== "report" && (verb !== "claim" || this.isLead(principal)));
    return policy.level === "off" ? [] : policy.level === "start" && principal.depth < policy.depth &&
      (policy.harnesses.length > 0 || contract !== LEGACY_CONTRACT && this.isLead(principal) && loadFapSpecs(this.options.specsDir).specs.length > 0) ? all : VIEW_VERBS;
  }
  /**
   * Whether a harness may be opened: the person granted it in Settings, or (`bySpec`) a lead agent opens an agent the
   * person attached with a spec file. A spec file alone grants nothing: an agent that can write the drivers folder could
   * otherwise attach a program of its own choosing and open it.
   */
  private granted(kind: string, bySpec: boolean): boolean {
    return this.setting.level === "start" && (this.setting.harnesses.includes(kind) || bySpec && this.setting.lead === true && loadFapSpecs(this.options.specsDir).specs.some(s => s.id === kind));
  }
  /** One request of either contract as a fap/1 call, or null when its arguments are not valid. */
  private parse(contract: Contract, verb: unknown, args: unknown, content?: ContentMessage): FapCall | null {
    if (contract === LEGACY_CONTRACT) return legacyVerb(verb) && validArgs(LEGACY_TOOL_SCHEMAS[verb], args) ? fromLegacy(verb, args) : null;
    if (!harnessVerb(verb) || !validArgs(TOOL_SCHEMAS[verb], args)) return null;
    // send has two bodies, a task or an answer to the child's question; a key belongs to a task
    if (verb === "send" && ((args.task === undefined && !content) === (args.answer === undefined) || args.answer !== undefined && args.key !== undefined)) return null;
    if (verb === "open" && args.wait_s !== undefined && args.task === undefined) return null;
    if (verb === "read" && (args.what === "transcript" || args.what === "screen") && (args.turn !== undefined || args.wait_s !== undefined)) return null;
    return { verb, args };
  }
  reconcileLaunches() { return this.ledger.reconcile(this.options.acp); }
  ownsNativeRun(run: Run): boolean {
    const row = this.ledger.children.get(run.self);
    return !!row?.native && row.run === run.id && row.starter === run.started_by && row.harness === run.harness;
  }
  settingsChanged(): void {
    const setting = this.setting;
    // a start a person has not answered yet is asked under the grant as it is now, or not at all
    this.cards?.withdraw(card => setting.level !== "start" || !setting.harnesses.includes(card.ask.harness), "The agent tools setting changed.");
    if (this.setting.level === "off") this.runs.revokeAll();
    else if (this.setting.level === "view") this.runs.clearPaneRuns();
    for (const wake of this.wakes) wake();
    // a queued message whose sender lost its grant ends now, not when its child next comes to rest
    for (const row of this.ledger.children.values()) this.pump(row);
  }
  /** Drops runs of panes that closed or changed root while Ovis was away. */
  async reconcilePanes(): Promise<void> {
    const before = this.runs.knownPaneRuns();
    this.runs.reconcilePanes(await (this.options.panes ?? hcPanes).list(), before);
  }
  listen(): void {
    if (this.server) return;
    if (process.platform === "win32" || Buffer.byteLength(this.address) > 100) throw new Error("Agent tool socket is not available at this path.");
    const existing = lstatSync(this.address, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isSocket() || existing.uid !== process.getuid?.()) throw new Error("Agent tool socket path is occupied.");
      rmSync(this.address);
    }
    const server = createServer(s => this.connections.receive(s, (body, signal, socket) => this.call(body, signal, socket)));
    server.on("error", () => console.warn("Agent tool socket unavailable."));
    const mask = process.umask(0o077);
    try { server.listen(this.address); chmodSync(this.address, 0o600); this.server = server; }
    finally { process.umask(mask); }
  }
  close(): void { this.closed = true; this.options.browserCalls?.close(); this.unanswer(); this.cards.stale = null; this.watching?.(); this.acp.dispose(); this.fap.dispose(); this.connections.close(); this.server?.close(); this.server = null; }
  command(tokenFile: string) {
    const [command, ...args] = projectSafeCommand("agent-mcp");
    if (!command) throw new Error("Missing relay command.");
    return { name: "ovis-agent", command, args: [...args, "--socket", this.address, "--token-file", tokenFile], env: [] as never[] };
  }
  private async serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    const prior = this.tails.get(id) ?? Promise.resolve();
    const next = prior.then(action, action);
    this.tails.set(id, next);
    try { return await next; } finally { if (this.tails.get(id) === next) this.tails.delete(id); }
  }
  private async call(input: unknown, signal: AbortSignal, socket: Socket): Promise<object> {
    if (!isRecord(input) || (input.contract !== FAP_FACE && input.contract !== FAP_CONTRACT && input.contract !== LEGACY_CONTRACT)) return refuse("unknown_contract", "Unknown contract.");
    const reply = await this.answerCall(input.contract === FAP_FACE ? { ...input, args: givenArgs(input.args) } : input, input.contract, signal, socket);
    return input.contract === LEGACY_CONTRACT ? toLegacy(input.verb, reply) : input.contract === FAP_FACE ? faceAnswer(reply) : reply;
  }
  private async answerCall(input: Record<string, unknown>, contract: Contract, signal: AbortSignal, socket: Socket): Promise<object> {
    if ("principal" in input || "pane_hint" in input) return this.paneCall(input, contract, signal, socket);
    const { token, verb, args } = input;
    const auth = () => !signal.aborted && !this.closed && this.setting.level !== "off" && typeof token === "string" ? this.runs.verify(token) : null;
    const deny = () => this.setting.level === "off" ? refuse("tools_off", "Agent tools are off.") : refuse("not_granted", "This run is not granted that operation.");
    const began = this.now();
    const run = auth();
    if (!run && verb === "scope" && !this.closed && this.setting.level !== "off" && typeof token === "string") {
      const reservation = this.runs.discovery(token);
      // a child asks before its run is bound (an ACP agent at session/new): the browser calls are listed for its harness then too
      const browser = contract !== LEGACY_CONTRACT && reservation?.harness && this.options.browserCalls?.offered(reservation.harness) ? BROWSER_CALLS : [];
      if (reservation) return answer("scope", { verbs: [...this.verbs(reservation, contract), ...browser] });
    }
    if (!run) return deny();
    return this.act(run, auth, deny, contract, verb, args, signal, began);
  }
  /**
   * A call from a pane hc started, with no token: the kernel and hc say which pane (pane-proof.ts).
   * Nothing the caller sends names the pane, and HC_TERMINAL_ID (`pane_hint`) can only fail the proof.
   */
  private async paneCall(input: Record<string, unknown>, contract: Contract, signal: AbortSignal, socket: Socket): Promise<object> {
    const { verb, args, pane_hint: hint } = input;
    if (input.principal !== "pane" || Object.keys(input).some(k => !PANE_CALL_FIELDS.has(k)) || (hint !== undefined && (typeof hint !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(hint)))) return refuse("bad_request", "Invalid pane call.");
    const stream = contract !== LEGACY_CONTRACT && verb === "events";
    if (contract === FAP_FACE && verb !== "scope") { const problem = callProblem(verb, args); if (problem) return problem; }
    const valid = contract === FAP_FACE || (stream ? validArgs(STREAM_SCHEMAS.events, args) : this.parse(contract, verb, args));
    if (verb !== "scope" && !valid) return refuse("bad_request", "Invalid or unexpected argument.");
    if (this.closed) return refuse("unavailable", "The Ovis server did not answer.");
    // the browser calls start and send to no agent: the Built-in browser setting is their switch, not this one's
    if (contract === FAP_FACE && browserCall(verb)) return this.paneBrowse(verb, args, hint as string | undefined, socket, signal);
    if (this.setting.level === "off") return refuse("tools_off", "Agent tools are off.");
    if (this.setting.level !== "start") return refuse("not_granted", "Let agents call other agents is off in Ovis.");
    const began = this.now();
    const peer = socketPeer(socket);
    if (!peer) return refuse("not_granted", "This process could not be traced to a pane.");
    let kept = false;
    try {
      const before = this.runs.knownPaneRuns();
      const proof = await provePane(peer, hint, this.options.panes ?? hcPanes);
      if (!proof) return refuse("not_granted", "This process is not in one of this PC's herdr-core panes.");
      const { key, terminal } = proof;
      this.runs.reconcilePanes(proof.live, before);
      if (terminal.labels[OVIS_AGENT_LAUNCH_LABEL] || terminal.labels["ovis.acp"] || terminal.labels["ovis.run"] || terminal.labels[FAP_LABEL]
        || this.options.acp.forPane(key.pane) || this.runs.tokenManaged(key.pane)) return refuse("not_granted", "This pane is managed by Ovis.");
      if (signal.aborted || this.closed || this.setting.level !== "start") return refuse("not_granted", "The grant changed.");
      const run = this.runs.bindPane(key);
      const auth = () => !signal.aborted && !this.closed && this.setting.level === "start" && stillIn(peer, key) && this.runs.hasPaneRun(run.id);
      const reply = await this.act(run, auth, () => refuse("not_granted", "This pane's run has ended."), contract, verb, args, signal, began);
      if (!(reply instanceof LineStream)) return reply;
      // a stream checks the caller's process before every line, so the pinned process lives as long as the stream
      kept = true;
      return new LineStream(async (write, ended) => { try { await reply.run(write, ended); } finally { peer.close(); } });
    } finally { if (!kept) peer.close(); }
  }
  /**
   * A browser call from a pane hc started (browser-calls.ts): the pane is proved as for any pane call, and only the
   * pane is the caller, so a pane Ovis manages may call too (its token run is the same pane).
   */
  private async paneBrowse(verb: string, args: unknown, hint: string | undefined, socket: Socket, signal: AbortSignal): Promise<object> {
    const peer = socketPeer(socket);
    const outside = fail("scope_denied", "This process is not in one of this PC's herdr-core panes.", "Do not retry: run it in a terminal of Ovis on this PC.", { ovis_code: "not_granted" });
    if (!peer) return outside;
    try {
      const proof = await provePane(peer, hint, this.options.panes ?? hcPanes);
      if (!proof || !stillIn(peer, proof.key)) return outside;
      // what another PC's agent opened here reaches no browser of this PC, by its token or as its pane, also once agent
      // tools are off and its run is gone (its row says so)
      if (this.ledger.children.get(proof.key.pane)?.fromPeer || this.runs.tokenRuns(proof.key.pane).some(run => this.browserCaller(run) === null)) return fail("unsupported", `Ovis does not offer ${verb} to this agent here.`, "Do not retry.", { op: verb });
      // the pane's agent decides whose Browser tool choice applies: not knowing it is no answer
      let agent: string | null;
      try { agent = await this.options.paneAgent?.(proof.key.pane) ?? null; }
      catch { return fail("device_unavailable", "Ovis could not tell which agent runs in this pane: nothing was done.", "Call again in a moment.", { ovis_code: "pane_agent_unknown" }); }
      return await this.browse({ pane: proof.key.pane, kind: TERMINAL_GRANT, born: proof.key.created_ms, ...(agent ? { agent } : {}) }, verb, args, signal);
    } finally { peer.close(); }
  }
  /** the pane a run's browser calls act for: none for what another PC's agent opened here, which reaches no browser of this PC */
  private browserCaller(run: Run): BrowserCaller | null {
    if (run.harness === PEER_RUN || !run.self || run.started_by && this.runs.run(run.started_by)?.harness === PEER_RUN) return null;
    return { pane: run.self, kind: run.harness === PANE_RUN ? TERMINAL_GRANT : run.harness };
  }
  private async browse(caller: BrowserCaller | null, verb: string, args: unknown, signal: AbortSignal): Promise<object> {
    const problem = callProblem(verb, args);
    if (problem) return problem;
    if (!caller || !this.options.browserCalls) return fail("unsupported", `Ovis does not offer ${verb} to this agent here.`, "Do not retry.", { op: verb });
    return this.options.browserCalls.call(caller, verb, args as Record<string, unknown>, signal);
  }
  private async act(run: Run, auth: () => unknown, deny: () => Refusal, contract: Contract, verb: unknown, args: unknown, signal: AbortSignal, began: number): Promise<object> {
    // counted by the browser's own limit, not this one: a page is read and acted on in many small steps
    if (contract === FAP_FACE && browserCall(verb)) return this.browse(this.browserCaller(run), verb, args, signal);
    if (!this.runs.takeCall(run.id, this.now())) return refuse("rate_limited", "Too many calls in the past minute.");
    if (verb === "scope") {
      // a parent may still end what it started after its grant shrinks
      const fap = contract !== LEGACY_CONTRACT;
      const verbs = this.verbs(run, contract), ends = fap ? ["interrupt", "close", "events"] : ["stop"];
      const ownsChild = !verbs.includes(ends[0]!) && [...this.ledger.children.values()].some(row => row.starter === run.id);
      const listed = ownsChild ? [...verbs, ...ends] : fap && verbs.includes("open") ? [...verbs, "events"] : verbs;
      const caller = fap ? this.browserCaller(run) : null;
      const browser = caller && this.options.browserCalls?.offered(caller.kind) ? BROWSER_CALLS : [];
      return answer("scope", { verbs: [...fap && this.leadChild(run) ? [...listed, "report"] : listed, ...browser] });
    }
    if (contract === FAP_FACE) return this.face(run, auth, deny, verb, args, signal, began);
    return this.dispatch(run, auth, deny, contract, verb, args, signal, began);
  }
  /** One fap/1 or ovis-harness/0 call, its rate already counted: the face's calls are made of these. */
  private async dispatch(run: Run, auth: () => unknown, deny: () => Refusal, contract: Contract, verb: unknown, args: unknown, signal: AbortSignal, began: number, options?: FaceExecOptions): Promise<object> {
    if (contract === FAP_CONTRACT && verb === "events") {
      if (!validArgs(STREAM_SCHEMAS.events, args)) return refuse("bad_request", "Invalid or unexpected argument.");
      if (!this.verbs(run).includes("open") && ![...this.ledger.children.values()].some(row => row.starter === run.id)) return deny();
      return this.stream(run, auth, args);
    }
    if (!(contract === LEGACY_CONTRACT ? legacyVerb(verb) : harnessVerb(verb))) return refuse("bad_request", "Unknown verb.");
    // a parent may still end what it started after its grant shrinks
    if (!isView(String(verb)) && !["stop", "close", "interrupt"].includes(String(verb)) && this.setting.level !== "start") return deny();
    const content = options?.content;
    const call = this.parse(contract, verb, args, content);
    if (!call) return refuse("bad_request", "Invalid or unexpected argument.");
    const inner = content ? { ...call, args: { ...call.args, content, ...(options.defer ? { deferContent: true } : { task: content.text }) } }
      : options?.request ? { ...call, request: options.request } : call;
    return this.perform(run, auth, deny, inner, signal, began);
  }
  private async perform(run: Run, auth: () => unknown, deny: () => Refusal, call: FapCall, signal: AbortSignal, began: number): Promise<object> {
    const { verb, args, request } = call;
    const content = contentOf(args);
    if (verb === "report") return this.serial(run.id, async () => this.report(run, args));
    const drives = () => this.verbs(run).includes("open");
    // a wait, a turn's result, and a fap/1 read of the state or result of one's own child are the owner's read, through
    // its driver; any other read views an agent pane
    const own = this.ledger.children.get(String(args.session ?? ""))?.starter === run.id;
    const ownerRead = verb === "read" && (call.legacy === "wait" || call.legacy === "result"
      || !call.legacy && (args.wait_s !== undefined || args.turn !== undefined || args.what === "reports" || own && (args.what === "state" || args.what === "result")));
    const privilegedRead = verb === "read" && (args.what === "result" || args.what === "screen" || ownerRead);
    if (privilegedRead && !drives()) return deny();
    if (isView(verb) && !ownerRead) {
      const result = await this.view.query(verb, args, this.acp.turns, run.id);
      return auth() && (!privilegedRead || drives()) ? result : deny();
    }
    const allowed = () => !!auth() && (verb === "close" || verb === "interrupt" || drives());
    const session = String(args.session ?? "");
    if (verb === "open") {
      const kind = String(args.harness);
      const localSpec = !call.legacy && (args.on === undefined || args.on === "local") && (args.wire === undefined || args.wire === "fap" || args.wire === "acp");
      if (run.depth < this.setting.depth && !this.granted(kind, localSpec && this.isLead(run))) return refuse("not_granted", "This harness was not enabled.");
      if (!allowed()) return refuse("depth_exceeded", "This run is at its depth limit.");
      // an ovis-harness/0 caller knows ACP children only
      const resume = args.resume_session !== undefined;
      if (resume && args.fork_from !== undefined) return refuse("bad_request", "Name a resume or a fork, not both.");
      if (resume && (run.harness === PEER_RUN || this.ledger.children.get(run.self)?.fromPeer || args.on !== undefined && args.on !== "local"
        || args.wire !== undefined && args.wire !== "terminal" || args.mode === "write" || args.permission_preset !== undefined && args.permission_preset !== "read-only" || args.env !== undefined)) {
        return refuse("unsupported", "A resume opens in a local terminal in its ordinary mode, without a launch environment.");
      }
      if (!call.legacy && args.on !== undefined && args.on !== "local") {
        if (content) return refuse("unsupported", "A start on another PC must show its first message as prompt on the approval card.");
        return this.openOn(run, args, allowed, deny, signal, began);
      }
      if ((args.mode === "write" || args.permission_preset !== undefined && args.permission_preset !== "read-only") && acpSpec(kind, this.options.specsDir)) {
        return refuse("unsupported", "An attached ACP harness only offers the read-only preset.");
      }
      // a fork or resume goes through the terminal launch, not an ACP or attached FAP adapter
      const wire = args.wire ?? (resume || args.fork_from !== undefined && this.terminal.opens(kind) ? "terminal" : undefined);
      const driver = !call.legacy ? this.driverFor(kind, wire, args.permission_preset)
        : this.acp.opens(kind) ? this.acp : refuse("start_failed", "This harness has no supported ACP adapter.");
      if (isRefusal(driver) && !call.legacy) return driver;
      if (!isRefusal(driver) && driver.wire === "fap" && args.place !== undefined) return refuse("unsupported", "A native FAP child has no terminal to place.");
      if (!isRefusal(driver) && driver.wire !== "fap" && (args.model !== undefined || args.reasoning !== undefined)) return refuse("unsupported", "This wire does not apply FAP launch settings.");
      // a terminal pins a preset's own mode by its launch; another wire holds no preset
      // (nor read-only for an agent that runs every action without asking: it has no mode that asks)
      if (!isRefusal(driver) && driver.wire !== "fap" && driver.wire !== "terminal" && args.permission_preset !== undefined
        && (args.permission_preset !== "read-only" || UNASKED_HARNESSES.includes(String(args.harness)))) return refuse("unsupported", "This wire holds no permission preset: name wire terminal.");
      // a schema is checked before anything starts: one Ovis cannot hold, or one an agent that enforces it strictly cannot take
      // another PC's run opens here with its own PC's card, which shows no schema
      if (args.json_schema !== undefined && run.harness === PEER_RUN) return refuse("unsupported", "A json_schema is for children on the caller's own PC.");
      if (!isRefusal(driver) && args.json_schema !== undefined) {
        const problem = schemaProblem(args.json_schema) ?? (this.structuredOn(kind, driver, resume).strict ? strictProblem(args.json_schema) : null);
        if (problem) return refuse("bad_request", `json_schema at ${problem.path} needs ${problem.needs}.`);
      }
      if (!isRefusal(driver) && driver.wire === "acp" && args.place !== undefined && !(isRecord(args.place) && args.place.in === "parent")) {
        return refuse("unsupported", "An ACP child shows under its parent's tab; it cannot be placed elsewhere.");
      }
      const started = await this.serial(run.id, async () => {
        if (!allowed()) return deny();
        return this.start(run, args, allowed, driver, signal, !!call.legacy);
      });
      if (args.wait_s === undefined || !("session" in started) || started.kind !== "session" || "send_error" in started || !started.sent) return started;
      const row = this.ledger.children.get(started.session.address);
      if (!row) return started;
      const remaining = Math.max(0, HARNESS_LIMITS.wait_seconds - (this.now() - began) / 1000);
      const turnId = started.sent.turn_id;
      const waiting = await this.wait(run, row, turnId, Math.min(Number(args.wait_s), remaining), signal);
      if (!allowed()) return deny();
      if (!("state" in waiting) || !isRecord(waiting.state)) return waiting;
      const result = waiting.state.state === "done" ? await this.resultOf(row, turnId) : null;
      if (!allowed()) return deny();
      const payload = result && "kind" in result && result.kind === "result" ? (({ contract: _contract, kind: _kind, session: _session, ...body }) => body)(result as Record<string, unknown>) : null;
      return { ...started, state: waiting.state, ...(payload && { result: payload }) };
    }
    if (session === run.self) return refuse("self_target", "A run cannot target itself.");
    if (this.runs.ancestors(run).includes(session)) return refuse("ancestor_target", "A run cannot target an ancestor.");
    if (!allowed()) return deny();
    const row = this.ledger.children.get(session);
    if (!row) return this.notAChild(run, session, verb);
    // a claim waits in the current owner's queue: what that owner already asked runs first, and nothing it asks after
    if (verb === "claim") return this.serial(row.starter, async () => allowed() ? this.claim(run, row, String(args.secret)) : deny());
    if (row.starter !== run.id) return refuse("not_owner", "Not your child.");
    if (row.remote && content) {
      const unsupported = content.unsupported(row.harness, []);
      if (unsupported) return contentRefusal(unsupported);
      return this.serial(run.id, () => this.onRemote(row, { ...call, args: { ...args, content: undefined } }, allowed, deny, signal));
    }
    // still this run's own child: checked again after every wait, since a restarted lead may claim it meanwhile
    const mine = () => !!allowed() && this.ledger.children.get(session) === row && row.starter === run.id;
    // a lane's reports stay readable after it ended, until its lead closes it (FAP design 11.9)
    if (verb === "read" && args.what === "reports") return row.remote ? refuse("unsupported", "A session on another PC reports there.") : this.readReports(row, args.cursor);
    if (row.remote) return verb === "model" ? refuse("unsupported", "A session on another PC picks its model there.") : this.serial(run.id, () => this.onRemote(row, call, allowed, deny, signal));
    const driver = this.driverOf(row);
    // a child that ended by itself is still closed by its parent: its row, token and events end with it
    // (an ovis-harness/0 stop answered unknown_session there, and still does)
    // A request answer must not wait for its runner to reconnect.
    if (!request && !(await driver.ready(row, signal))) {
      if (verb !== "close" || call.legacy || !mine()) return refuse("unknown_session", "The child has ended.");
      // A resumed child already named its session at launch, even if it exited before Close.
      const former = row.resumedSession ? await this.formerOnClose(row) : null;
      return mine() ? this.drop(row, "close", former) : deny();
    }
    if (!mine()) return allowed() ? refuse("not_owner", "Not your child.") : deny();
    if (verb === "read") {
      // a queued turn id names the turn it was sent as
      const turn = typeof args.turn === "string" ? sentAs(row, args.turn) ?? args.turn : args.turn;
      if (args.what === "state" || args.wait_s !== undefined) {
        const waited = await this.wait(run, row, turn, Number(args.wait_s ?? 0), signal);
        if (!mine()) return allowed() ? refuse("not_owner", "Not your child.") : deny();
        if (args.what === "state" || !("state" in waited)) return waited;
      }
      const result = await this.resultOf(row, turn);
      return mine() ? result : allowed() ? refuse("not_owner", "Not your child.") : deny();
    }
    if (verb === "model") return this.serial(run.id, async () => mine() ? this.model(row, args, mine) : allowed() ? refuse("not_owner", "Not your child.") : deny());
    if (verb === "interrupt") return this.serial(run.id, async () => {
      if (!mine()) return allowed() ? refuse("not_owner", "Not your child.") : deny();
      // a queued turn id names the turn it was sent as; one still waiting (or never sent) has nothing running to stop
      const queued = typeof args.turn === "string" ? queuedEntry(row, args.turn) : undefined;
      if (queued && queued.started === null) return answer("interrupted", { session, turn_id: queued.id, outcome: "already_ended" });
      const out = await driver.interrupt(row, queued?.started ?? args.turn);
      if (isRefusal(out)) return out;
      // nothing was sent or pressed: nothing changed, so no audit row and no receipt
      if (out.outcome === "already_ended") return answer("interrupted", { session, turn_id: out.turn_id, outcome: out.outcome });
      const record = this.ledger.audit(row, "interrupt", row.turns.at(-1)?.n ?? null, out.outcome);
      return answer("interrupted", { session, turn_id: out.turn_id, outcome: out.outcome,
        receipt: receiptOf(record, "interrupt", null, false, out.outcome === "stopped" || out.outcome === "exited" ? "confirmed" : "typed") });
    });
    return this.serial(run.id, async () => {
      if (!allowed()) return deny();
      if (this.ledger.children.get(session) !== row || !request && !(await driver.ready(row, signal))) return refuse("unknown_session", "The child has ended.");
      if (!mine()) return allowed() ? refuse("not_owner", "Not your child.") : deny();
      if (verb === "send" && !allowed()) return deny();
      if (verb === "send" && this.revokedGrant(row)) return this.revokedGrant(row)!;
      if (verb === "send" && row.lead && this.setting.lead !== true) return refuse("not_granted", "Lead agents was turned off in Ovis: this lead's child takes no more tasks.");
      if (verb === "send") {
        if (row.acpMode !== undefined && !this.granted(row.harness, this.isLead(run))) return refuse("not_granted", "This harness was not enabled.");
        if (request && isRecord(args.answer)) {
          if (row.held) return refuse("taken_over", "A person holds this child.");
          if (driver === this.acp) return this.acp.answer(row, args.answer, request);
          const state = await driver.state(row, false).catch(() => null);
          if (!mine()) return allowed() ? refuse("not_owner", "Not your child.") : deny();
          if (state?.on === "approval") return refuse("waiting_human", "Only a person can answer a permission request.", "preset_ceiling");
          return !state || state.state === "gone" || state.state === "waiting_human" ? refuse("request_unavailable", "Answer the card in Ovis.")
            : refuse("request_not_found", "No request with that id is known in this thread.");
        }
        if (isRecord(args.answer)) return driver.answer(row, args.answer);
        const unsupported = content?.unsupported(row.harness, row.machine || row.fromPeer ? [] : driver === this.acp ? this.acp.content(row) ?? [] : driver === this.terminal ? this.terminal.content(row.harness) : []);
        if (unsupported) return contentRefusal(unsupported);
        if (args.delivery === "steer" && driver !== this.fap) return refuse("unsupported", "This wire cannot steer a running turn.");
        // only a send that asks for it waits (the FAP face always says auto or follow_up); an earlier caller hears busy as before
        // another PC's run is held to its own PC's grant at every call: nothing of it waits here to go later without that check
        const follows = (args.delivery === "auto" || args.delivery === "follow_up") && run.harness !== PEER_RUN;
        const task = String(args.task), key = typeof args.key === "string" ? args.key : null;
        // FAP: auto steers the running turn of an agent that said it can (steer: true), and queues anywhere else; an
        // unkeyed steer it declined, or one with no turn to steer, goes on as follow_up below. The steer is a send of the
        // FAP driver, under the same grant, takeover and lead checks
        if (args.delivery === "auto" && driver === this.fap && key === null) {
          const steered = await this.fap.send(row, this.withSchema(row, this.fap, { ...args, delivery: "steer" }), () => mine() && this.granted(row.harness, row.lead === true) && (!row.lead || this.setting.lead === true));
          if (!isRefusal(steered) || steered.error.code !== "busy" && steered.error.code !== "unsupported") return steered;
        }
        // a key that already named a sent turn is a retry of it: the driver answers the first; one a queued message took
        // answers with that message's queued id, as its first receipt did
        // an attached agent whose spec changed takes nothing more, queued or not
        const changed = driver === this.fap ? this.fap.specChanged(row) : null;
        if (changed) return changed;
        const queuedKey = key !== null && row.queue?.some(entry => entry.key === key);
        if (content && queuedKey) return refuse("bad_request", "This key was used for another task.");
        const retry = keySent(row, key) && !queuedKey;
        const cannotQueue = () => refuse("unsupported", "This message's blocks cannot be queued. Wait for the current turn and send the same blocks again.", "content_queue_unsupported");
        if (content && follows && !retry && pending(row).length > 0) return cannotQueue();
        const queued = follows && !retry ? queueAhead(row, task, key, this.now(), run.id) : null;
        if (queued) { this.ledger.save(); return queued; }
        if (args.delivery === undefined && !retry && pending(row).length > 0) return refuse("busy", "Messages queued before this one go first.");
        const sent = await (driver === this.fap
          ? this.fap.send(row, this.withSchema(row, driver, args), () => mine() && this.granted(row.harness, row.lead === true) && (!row.lead || this.setting.lead === true)) : driver.send(row, this.withSchema(row, driver, args)));
        // a running turn, or a card a person answers first: the message waits behind it (FAP follow_up)
        if (!follows || !isRefusal(sent) || sent.error.code !== "busy" && sent.error.code !== "waiting_human") return sent;
        if (content) return cannotQueue();
        const held = enqueue(row, task, key, this.now(), run.id);
        this.ledger.save();
        this.pump(row);
        return held;
      }
      // the FAP face's close without force leaves a running turn, or one waiting to go, alone (spec: Thread setup, Closing):
      // checked here, after every check above and in the child's own queue, so no send slips in between
      if (args.unless_running === true && !row.held) {
        // a state that cannot be read does not keep the child: close goes on, as a forced one would
        const now = await driver.state(row, true).catch(() => ({ state: "idle" }) as SessionState);
        if (now.state === "working" || now.state === "waiting_human" || now.state === "waiting_parent" || pending(row).length > 0)
          return answer("closed", { session, closed: false, state: now });
      }
      const former = await this.formerOnClose(row);
      if (!mine()) return allowed() ? refuse("not_owner", "Not your child.") : deny();
      const refused = await driver.close(row, signal);
      if (refused) return refused;
      // a person's close in Ovis that landed while the kill ran wrote it already: not again here
      if (this.ledger.children.get(session) !== row) return refuse("unknown_session", "The child has ended.");
      return this.drop(row, call.legacy === "stop" ? "stop" : "close", row.held ? null : former);
    });
  }
  /** How long a child takes new work: a lead's child for hours while Lead agents is on (FAP design 11.2). */
  private limitMs(row: ToolChild | undefined): number { return childLimitMs(row?.lead && this.setting.lead === true ? row : undefined); }
  /**
   * A lead child's report to its lead (FAP design 11.4): kept in its own file, told to the lead's stream as a fact with
   * no text, read by the lead with `read {what: "reports"}`. Nothing is typed into the lead's terminal.
   */
  private async report(run: Run, args: Record<string, unknown>): Promise<object> {
    const row = this.leadChild(run);
    if (!row) return refuse("not_granted", "Only a lead agent's child reports to it, while Lead agents is on in Ovis.");
    const text = String(args.text), key = typeof args.key === "string" ? args.key : null;
    if (!hasNoControlCharacters(text.replaceAll("\n", " "))) return refuse("bad_request", "A report has no control characters but line breaks (LF).");
    const { report, duplicate } = this.ledger.report(row.id, text, key);
    if (!duplicate) {
      // written as the child's own act: it is the one that reported
      this.ledger.audit({ ...row, starter: run.id, principal: "agent" }, "report", null);
      this.events.emit({ session: row.terminal, type: "report", report_id: report.id });
    }
    return answer("reported", { session: row.terminal, report_id: report.id, duplicate });
  }
  /** A lead child's reports after `cursor` (the last id read), oldest first, as untrusted text. */
  private readReports(row: ToolChild, cursor: unknown): object {
    const after = typeof cursor === "string" && /^\d{1,9}$/.test(cursor) ? Number(cursor) : 0;
    const items: { id: number; at: string; text: unknown }[] = [];
    let bytes = 0;
    for (const report of this.ledger.reports(row.id).filter(r => r.id > after)) {
      const item = { id: report.id, at: report.at, text: untrusted(row.terminal, report.text) };
      // measured as it is sent, escapes included, so a page always fits one socket answer
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (items.length > 0 && bytes > REPORT_READ_BYTES) break;
      items.push(item);
    }
    return answer("reports", { session: row.terminal, items, next: String(items.at(-1)?.id ?? after) });
  }
  /**
   * A new run of a lead claims a child an earlier run of it opened (FAP design 11.5), with the secret that open (or the
   * last claim) answered. The secret is rotated; the child, its own run and the key it was opened under move to this
   * run; the earlier owner hears `claimed` and gets `not_owner` from then on. Never a person's session, never a held one.
   */
  private claim(run: Run, row: ToolChild, secret: string): object {
    if (!this.isLead(run)) return refuse("not_granted", "Only a lead agent claims a session, while Lead agents is on in Ovis.");
    const want = row.claim ? Buffer.from(row.claim, "hex") : null, got = Buffer.from(claimHash(secret), "hex");
    if (!row.lead || !want || row.remote || !timingSafeEqual(want, got)) return refuse("not_owner", "This session cannot be claimed with that secret.");
    // the claim waited in the owner's queue: a close that went first ended the child
    if (this.ledger.children.get(row.terminal) !== row) return refuse("unknown_session", "The child has ended.");
    if (row.held) return refuse("taken_over", "A person holds this session.");
    const from = row.starter;
    const taken = (key: string) => this.runs.previousStart(run.id, key) !== undefined || this.opening.has(`${run.id}\0${key}`)
      || [...this.ledger.children.values()].some(other => other !== row && other.starter === run.id && other.open_key === key);
    if (row.open_key && from !== run.id && taken(row.open_key)) {
      return refuse("bad_request", "This run already has a child opened under the same key: close it or claim with another run.");
    }
    // told before the move, so the earlier owner's stream hears it, and after, so the new owner's does
    if (from !== run.id) this.events.emit({ session: row.terminal, type: "claimed" });
    const next = newClaim();
    row.starter = run.id; row.parent = run.self; row.claim = claimHash(next);
    this.ledger.save();
    this.runs.moveChild(row.run, from, run);
    this.ledger.audit(row, "claim", null, null, { asked_by: from });
    if (from !== run.id) this.events.emit({ session: row.terminal, type: "claimed" });
    const report = this.ledger.reports(row.id).at(-1)?.id;
    return answer("claimed", { session: row.terminal, claim: next, ...(report !== undefined && { report_id: report }) });
  }
  /**
   * A child's model and reasoning level (FAP stage 6, design 11.7), through the controls the composer's switch uses: read,
   * or changed by its owner and read again. What the agent offers is what may be picked; the agent's word is the answer.
   */
  private async model(row: ToolChild, args: Record<string, unknown>, mine: () => boolean): Promise<object> {
    // a person's Stop on an ACP child is the keeper's hold, not the row's flag
    const held = () => row.held || (this.options.acp.forPane(row.terminal)?.client.holdGeneration ?? null) !== null;
    if (held()) return refuse("taken_over", "A person holds this session.");
    const control = row.machine ? null : await (this.options.modelControl ?? (pane => paneModelControl(pane, this.options.acp)))(row.terminal).catch(() => null);
    const offered = await control?.read().catch(() => null);
    if (!control || !offered) return refuse("unsupported", "This agent offers no model or reasoning level to pick here: open its terminal.");
    const model = typeof args.model === "string" ? args.model : null, effort = typeof args.effort === "string" ? args.effort : null;
    // the lookup took a while: a person who took the child over, or a grant that went, ends what it read
    if (model === null && effort === null) return held() ? refuse("taken_over", "A person holds this session.") : mine() ? answer("model", { session: row.terminal, ...offered }) : refuse("not_owner", "Not your child.");
    if (model !== null && !offered.models.some(m => m.id === model)) return refuse("bad_request", "The agent does not offer that model: read the models it offers first.");
    // a level is checked against what is offered now before anything changes; a new model may offer other levels
    if (effort !== null && model === null && !offered.efforts.some(e => e.id === effort)) return refuse("bad_request", "The agent does not offer that reasoning level for its model.");
    // a person who took the child over, or a restarted lead's claim, stops what is not done yet
    const still = () => !held() && mine();
    try {
      if (model !== null) { if (!still()) return refuse("taken_over", "A person or another run holds this session now."); await control.change({ model }); }
      if (effort !== null) {
        const levels = model === null ? offered : await control.read();
        if (!levels?.efforts.some(e => e.id === effort)) return refuse("bad_request", "The model was changed, but it does not offer that reasoning level: read its levels and pick again.");
        if (!still()) return refuse("taken_over", "A person or another run holds this session now.");
        await control.change({ effort });
      }
    } catch (error) {
      if (error instanceof ModelChangeFailed) return refuse("unavailable", error.message);
      throw error;
    } finally { this.ledger.audit(row, "model", null); }
    return answer("model", { session: row.terminal, ...(await control.read().catch(() => null) ?? offered) });
  }
  /**
   * A child opened under an "Always allow" the owner took back: it may be read, stopped and closed, never given more work.
   * Read in the run's own queue, right before the send goes, so a send queued before the removal is refused too.
   */
  private revokedGrant(row: ToolChild): Refusal | null {
    return row.grant && !this.cards.granted(row.grant) ? refuse("not_granted", "The owner took back always allow for that PC: this session takes no more tasks.") : null;
  }
  private resumePanes() { return this.options.resumePanes?.() ?? sessionSnapshot().then(snapshot => snapshot.panes); }
  private async formerOnClose(row: ToolChild): Promise<FormerSession | null> {
    if (row.drive !== "terminal" || !row.cwd || row.held || row.machine || row.remote || row.fromPeer || row.principal === "device" || row.principal === "pc" || !terminalWire(row.harness)?.launch.resume_args) return null;
    const told = this.options.approvals?.toldSession(row.terminal, row.harness)?.session
      ?? (row.harness === "claude" ? this.options.approvals?.toldMode(row.terminal)?.session : null);
    let id = told && SESSION_ID.test(told) ? told : null;
    if (!id) {
      const panes = await this.resumePanes().catch(() => []);
      const pane = panes.find(pane => pane.pane_id === row.terminal);
      id = resumeSessionId(row.harness, pane?.agent_session);
      if (!id && pane?.agent === row.harness) {
        // Only a held rollout, the pane's own server, or a holder-proven pi-family transcript counts.
        const path = await (row.harness === "codex" ? codexShownRollout(row.terminal) : row.harness === "omp" ? ompHeldTranscript(row.terminal, row.cwd, true)
          : row.harness === "omo" ? omoSessionForPane(row.terminal, row.cwd, panes.filter(p => !p.pane_id.includes("/")), undefined, true).then(session => session.path) : null)?.catch(() => null);
        if (path) id = resumeSessionId(row.harness, { agent: row.harness, kind: "path", source: row.harness, value: path });
      }
    }
    if (row.resumedSession && id && id !== row.resumedSession) return null;
    id ??= row.resumedSession ?? null;
    return id ? { harness: row.harness, agent_session_id: id, cwd: row.cwd, starter: row.starter, parent: row.parent, closed_at: new Date(this.now()).toISOString() } : null;
  }
  /** The ledger also knows a resumed child before its pane reports a session. */
  async resumedChildActive(harness: string, session: string): Promise<boolean> {
    for (const row of this.ledger.children.values()) {
      if (row.drive === "terminal" && !row.machine && !row.remote && row.harness === harness
        && (row.resumedSession === session || this.terminal.ref(row).agent_session_id === session) && await this.terminal.ready(row)) return true;
    }
    return false;
  }
  personResuming(harness: string, session: string): void { this.ledger.forgetFormerSession(harness, session); }
  /** Drops a closed child: its audit row, its row and token, and its session_closed unless its end already told it. */
  private drop(row: ToolChild, verb: "close" | "stop" = "close", former: FormerSession | null = null) {
    let record: ReturnType<Ledger["audit"]>;
    // the row, its token and its event end even where the audit or the ledger cannot be written: the child is closed
    // either way (a ledger left unsaved still names it after a restart, where its terminal is found gone)
    try {
      if (former) this.ledger.keepFormerSession(former);
      record = this.ledger.audit(row, verb, null);
    }
    finally {
      if (!this.closedBy.has(row.terminal)) this.events.emit({ session: row.terminal, type: "session_closed" });
      this.ledger.children.delete(row.terminal); this.runs.revoke(row.run);
      this.files.drop(row.terminal);
      if (row.lead) this.ledger.dropReports(row.id);
      if (!row.remote) this.terminalOf(row).forget(row.terminal);
      for (const wake of this.wakes) wake();
      this.ledger.save();
    }
    return answer("closed", { session: row.terminal, closed: true, receipt: receiptOf(record, "close", null, false, "confirmed") });
  }
  /** A child's event in its FAP files; at a turn's end, that turn's result, read once from its driver. */
  private record(event: FapEvent): void {
    const row = this.ledger.children.get(event.session);
    if (!row || this.closed) return;
    const keep = (write: () => void) => { try { write(); } catch (error) { console.warn(`Agent tools: a FAP file could not be written (${error instanceof Error ? error.message : String(error)}).`); } };
    keep(() => this.files.event(event.session, eventLine({ kind: "event", ...event })));
    const turn = event.turn_id;
    if (event.type !== "turn_ended" || !turn) return;
    // a watch that sees this end waits for the file, so the result_path it was given exists when it wakes the caller
    const key = `${event.session}\0${turn}`;
    this.writing.set(key, this.resultOf(row, turn).then(result => {
      if (!isRecord(result) || result.kind !== "result" || this.ledger.children.get(event.session) !== row) return;
      keep(() => this.files.result(event.session, turn, turnView(result, this.files.paths(event.session, turn))));
      // a turn that waited in the queue: its result is also where its queued receipt said it would be
      const queued = queuedAs(row, turn);
      if (queued) keep(() => { const view = turnView(result, this.files.paths(event.session, queued)); this.files.result(event.session, queued, { ...view, turn_id: queued, ovis: { ...view.ovis as object, sent_as: turn } }); });
    }, () => undefined).finally(() => this.writing.delete(key)));
    // a watch on the queued id hears the end under that id
    const queued = queuedAs(row, turn);
    if (queued) this.tellQueuedEnd(row, queued, turn, event.stop_reason ?? "unknown");
  }
  /** A sent queued turn's end, told under its queued id (once its result is written, as for any turn). */
  private tellQueuedEnd(row: ToolChild, queued: string, sent: string, stop: string): void {
    const told = `${row.terminal}\0${queued}`;
    if (this.queuedTold.has(told)) return;
    this.queuedTold.add(told);
    if (this.queuedTold.size > 4096) this.queuedTold.delete(this.queuedTold.values().next().value!);
    void (this.writing.get(`${row.terminal}\0${sent}`) ?? Promise.resolve()).then(async () => {
      // a turn that ended before its send answered had its result written under the driver's id alone: the queued receipt's file comes first
      const path = this.files.paths(row.terminal, queued).result_path;
      if (typeof path === "string" && !existsSync(path)) {
        const result = await this.driverOf(row).result(row, sent).catch(() => null);
        if (isRecord(result) && result.kind === "result" && this.ledger.children.get(row.terminal) === row) {
          try { const view = turnView(result, this.files.paths(row.terminal, queued)); this.files.result(row.terminal, queued, { ...view, turn_id: queued, ovis: { ...view.ovis as object, sent_as: sent } }); }
          catch (error) { console.warn(`Agent tools: a FAP file could not be written (${error instanceof Error ? error.message : String(error)}).`); }
        }
      }
      this.events.emit({ session: row.terminal, type: "turn_ended", turn_id: queued, stop_reason: stop });
    });
  }
  /** Sends the oldest queued message of a child once nothing runs, in its owner's queue, after the checks a send has. */
  private pump(row: ToolChild): void {
    if (pending(row).length === 0) return;
    // a wake while a send is under way is kept, not lost: that send's end looks again
    if (this.pumping.has(row.terminal)) { this.pumpAgain.add(row.terminal); return; }
    this.pumping.add(row.terminal);
    const owner = row.starter;
    // in its owner's queue; a claim that moved the child meanwhile has it looked at again in the new owner's
    void this.serial(owner, async () => row.starter === owner ? this.sendQueued(row) : true).catch(() => false)
      .then(moved => {
        this.pumping.delete(row.terminal);
        if (this.pumpAgain.delete(row.terminal) || moved) this.pump(row);
      });
  }
  /** Whether the oldest queued message left the queue (sent, or ended as refused); false while it still waits. */
  private async sendQueued(row: ToolChild): Promise<boolean> {
    const head = pending(row)[0];
    if (!head || this.closed || this.ledger.children.get(row.terminal) !== row) return false;
    // the run that sent it must still be the child's owner and still allowed to send, as a send of its own would be:
    // read here and again at every check the driver makes before the message goes
    const senderMay = () => { if (head.run === undefined) return true; const sender = this.runs.run(head.run); return !!sender && row.starter === head.run && this.verbs(sender).includes("send"); };
    const ownerRun = this.runs.run(row.starter);
    const driver = this.driverOf(row), granted = () => this.ledger.children.get(row.terminal) === row
      && this.granted(row.harness, row.lead === true || row.acpMode !== undefined && !!ownerRun && this.isLead(ownerRun))
      && (!row.lead || this.setting.lead === true) && senderMay();
    if (!senderMay()) return this.refuseQueued(row, head, "The run that sent this message may no longer send to this thread.");
    const args = { task: head.task, ...(head.key !== null && { key: head.key }) };
    const blocked = row.held ? refuse("taken_over", "A person took this session over before the queued message was sent.")
      : this.revokedGrant(row) ?? (granted() ? null : refuse("not_granted", "The grant ended before the queued message was sent."));
    if (blocked) return this.refuseQueued(row, head, blocked.error.message);
    // marked before it goes: a restart that finds the mark cannot tell whether it reached the agent, and never sends it again
    head.sending = true; this.ledger.save();
    const sent = await (driver === this.fap ? this.fap.send(row, this.withSchema(row, driver, args), granted) : driver.send(row, this.withSchema(row, driver, args)));
    // still running, or a card first: nothing went, and the next turn end or rest sends it
    if (isRefusal(sent) && (sent.error.code === "busy" || sent.error.code === "waiting_human")) { delete head.sending; this.ledger.save(); return false; }
    if (!isRefusal(sent) && isRecord(sent) && typeof sent.turn_id === "string") {
      markSent(row, head, sent.turn_id); this.ledger.save();
      // a turn that ended before its send answered told its end under the driver's id alone: tell it under the queued one too
      const ended = row.turns.find(t => `${row.id}.${t.n}` === sent.turn_id)?.end;
      if (ended !== null && ended !== undefined) this.tellQueuedEnd(row, head.id, sent.turn_id, ended);
      return true;
    }
    // it can never go (or may have gone, unconfirmed): it ends as refused, never sent twice, and the next one is tried
    return this.refuseQueued(row, head, isRefusal(sent) ? sent.error.message : "The queued message was not accepted.");
  }
  /** A queued message that will never be sent: it leaves the queue and its turn ends as refused, with its result file. */
  private refuseQueued(row: ToolChild, entry: QueuedSend, message: string): true {
    markRefused(row, entry, message); this.ledger.save();
    try { this.files.result(row.terminal, entry.id, { turn_id: entry.id, status: "error", error: message, ...(row.schema && { structured_error: "The message was never sent." }), ...this.files.paths(row.terminal, entry.id), ovis: { stop_reason: "refused" } }); }
    catch (error) { console.warn(`Agent tools: a FAP file could not be written (${error instanceof Error ? error.message : String(error)}).`); }
    this.events.emit({ session: row.terminal, type: "turn_ended", turn_id: entry.id, stop_reason: "refused" });
    return true;
  }
  /**
   * How a harness answers a json_schema here (FAP structured_output): Codex on its own server holds its final message to
   * the schema (native, strict); any other is asked for it in the prompt and its last JSON block is checked (prompted).
   */
  structuredOn(kind: string, driver: SessionDriver, resume = false): { mode: "native" | "prompted"; strict: boolean } {
    const native = !resume && driver === this.terminal && terminalWire(kind)?.launch.via === "codex-server" && this.options.servers?.codex !== undefined;
    return native ? { mode: "native", strict: true } : { mode: "prompted", strict: false };
  }
  /** A send to a thread with a schema: a terminal child carries it itself (its server, or its typed prompt); any other has it asked for in the prompt. */
  private withSchema(row: ToolChild, driver: SessionDriver, args: Record<string, unknown>): Record<string, unknown> {
    return row.schema && driver !== this.terminal && typeof args.task === "string" ? { ...args, task: schemaPrompt(args.task, row.schema) } : args;
  }
  /** A turn's result, with its structured output (or why there is none) where its thread has a schema. */
  private async resultOf(row: ToolChild, turn: unknown): Promise<object> {
    const result = await this.driverOf(row).result(row, turn as string | undefined);
    if (!row.schema || !isRecord(result) || result.kind !== "result") return result;
    // worked out once, from the answer as the turn ended, and kept with the turn: a later read may see less of it
    const entry = row.turns.find(t => `${row.id}.${t.n}` === result.turn_id);
    let structured = entry?.structured;
    if (!structured) {
      const { outcome, keep } = structuredOutcome(row.schema, isRecord(result.final_message) ? result.final_message : null);
      structured = outcome;
      if (entry && keep) { entry.structured = outcome; this.ledger.save(); }
    }
    return { ...result, ...("output" in structured ? { structured_output: structured.output } : { structured_error: structured.error }) };
  }
  /** A child's name in the face: the one its owner gave it, else its harness and the end of its id. */
  private threadName(row: ToolChild): string { return row.name ?? `${row.harness}-${row.id.slice(-8)}`; }
  /** The face's calls for this run: what Ovis knows of its own children, and its fap/1 calls through `exec`. */
  private facePort(run: Run, exec: FacePort["exec"]): FacePort {
    const mine = () => [...this.ledger.children.values()].filter(row => row.starter === run.id);
    const own = (session: string) => mine().find(row => row.terminal === session);
    return {
      exec,
      resolve: thread => this.ledger.children.has(thread) ? thread : mine().find(row => this.threadName(row) === thread)?.terminal ?? thread,
      child: session => { const row = own(session); return row ? { name: this.threadName(row), created: row.created, harness: row.harness, ref: this.driverOf(row).ref(row), queued: pending(row).map(entry => entry.id), ...(row.schema && { structured: true }), ...(row.native && { preset: row.native.preset, model: row.native.model }) } : null; },
      sentAs: (session, turn) => { const row = own(session); return row ? sentAs(row, turn) : null; },
      refusedQueued: (session, turn) => { const row = own(session); return row ? queuedEntry(row, turn)?.refused ?? null : null; },
      named: name => this.ledger.children.has(name) ? name : mine().find(row => this.threadName(row) === name)?.terminal ?? null,
      rename: (session, name) => {
        const row = own(session);
        if (!row) return this.ledger.children.has(session) ? fail("scope_denied", "Not your thread.", "Address a thread you created (thread_list).") : fail("not_found", "Unknown thread.", "List the threads with thread_list.");
        if (this.setting.level !== "start") return fail("scope_denied", "Agent tools only let this agent look now.", "Do not retry: a person decides in Ovis what this agent may do.", { ovis_code: "not_granted" });
        if (row.held) return fail("scope_denied", "A person holds this thread.", "Leave it to them.", { ovis_code: "taken_over" });
        // a name is never another session's address, so a selector names one session only
        if (this.ledger.children.has(name)) return fail("name_conflict", "That name is a session's address.", "Pick another name.");
        if (mine().some(other => other !== row && this.threadName(other) === name)) return fail("name_conflict", "One of your threads has that name.", "Pick another name.");
        row.name = name; this.ledger.save();
        return null;
      },
      // a child on another PC tells its turns there: no file or watch here would ever end
      files: (session, turn) => { const row = own(session); return row && !row.remote ? this.files.paths(session, turn) : null; },
      settled: (session, turn) => this.writing.get(`${session}\0${turn}`) ?? Promise.resolve(),
      seq: () => this.events.seq,
      epoch: () => this.events.epoch,
      wire: (harness, wire) => { const driver = this.driverFor(harness, wire); return isRefusal(driver) ? null : driver.wire; },
      content: harness => this.harnessContent(harness),
      structured: (harness, wire, resume) => { const driver = this.driverFor(harness, wire); return isRefusal(driver) ? null : this.structuredOn(harness, driver, resume); },
      childrenOf: harness => mine().filter(row => row.harness === harness && !row.remote && !row.held).map(row => row.terminal).reverse(),
      sessions: args => {
        const harness = String(args.harness);
        if (!terminalWire(harness)?.launch.resume_args || !this.terminal.opens(harness) || run.harness === PEER_RUN || this.ledger.children.get(run.self)?.fromPeer)
          return fail("unsupported", "This harness does not offer stored sessions here.", undefined, { op: "sessions" });
        const rows = this.ledger.formerSessions(run.id, harness).filter(row => args.cwd === undefined || row.cwd === args.cwd);
        return { kind: "ok", harness, sessions: rows.slice(0, typeof args.limit === "number" ? args.limit : undefined)
          .map(row => ({ session: row.agent_session_id, updated_at: row.closed_at, cwd: row.cwd })) };
      },
    };
  }
  private harnessContent(harness: string): readonly string[] {
    const driver = this.driverFor(harness, undefined);
    if (driver === this.terminal) return this.terminal.content(harness);
    if (driver !== this.acp) return [];
    for (const row of [...this.ledger.children.values()].reverse()) {
      if (row.harness !== harness || row.drive !== "acp" || row.machine || row.fromPeer) continue;
      const content = this.acp.content(row);
      if (content !== null) return content;
    }
    return [];
  }
  /** One call of the face (fap-face.ts), counted as one call of the run however many of Ovis's own it takes. */
  private async face(run: Run, auth: () => unknown, deny: () => Refusal, verb: unknown, args: unknown, signal: AbortSignal, began: number): Promise<object> {
    const problem = callProblem(verb, args);
    if (problem) return problem;
    const port = this.facePort(run, async (v, a, options) => await this.dispatch(run, auth, deny, FAP_CONTRACT, v, a, signal, began, options) as Record<string, unknown>);
    if (verb === "events") {
      port.stream = inner => !this.verbs(run).includes("open") && ![...this.ledger.children.values()].some(row => row.starter === run.id) ? deny() : this.stream(run, auth, inner);
      return faceEvents(args as Record<string, unknown>, port);
    }
    return faceCall(verb as FapCallName, args as Record<string, unknown>, port);
  }
  /** A person's device calling the face: the same calls as its fap/1 ones (`device`), with no thread names or files of its own. */
  private async deviceFace(input: Record<string, unknown>, who: { id: string; role: "drive" | "watch" }, signal: AbortSignal): Promise<object> {
    const { verb } = input, args = givenArgs(input.args ?? {});
    const exec = (v: string, a: unknown, content?: ContentMessage) => this.device({ contract: FAP_CONTRACT, verb: v, args: a }, who, signal, content);
    if (verb === "scope") return faceAnswer(await exec("scope", {}), true);
    if (verb === "events") return fail("unsupported", "Events reach a device on its WebSocket (fap-events).");
    const problem = callProblem(verb, args);
    if (problem) return problem;
    return faceCall(verb as FapCallName, args as Record<string, unknown>, {
      // Device FAP sends do not answer cards. Keep the existing chat/card route as the only way for a person.
      exec: async (v, a, options) => options?.request
        ? who.role === "watch" ? refuse("not_granted", "This device only watches.") : refuse("unsupported", "Answer the agent's question in Ovis, where its card is.")
        : await exec(v, a, options?.content) as Record<string, unknown>,
      cards: session => this.view.cards(session, signal),
      resolve: thread => thread, child: () => null, named: () => null, files: () => null, epoch: () => this.events.epoch,
      content: harness => this.harnessContent(harness),
      rename: () => fail("unsupported", "A device names no thread."),
    });
  }
  /**
   * A session that is not one of this run's children. On a terminal a person opened (`ovis.owner=user`, design 5.2 L2)
   * the refusal says so and is audited, the one refusal a person would want to see; ownership itself always comes from
   * the ledger, so the label grants nothing.
   */
  private async notAChild(run: Run, session: string, verb: string): Promise<Refusal> {
    const t = verb === "read" || session.includes("/") ? null : await (this.options.core ?? hcFapCore).get(session).catch(() => null);
    if (t?.labels[OWNER_LABEL] !== "user") return refuse("unknown_session", "Unknown session.");
    this.ledger.auditRefusal({ run: run.id, self: run.self, principal: run.harness === PANE_RUN ? "pane" : "agent" }, session, t.labels["ovis.agent"] ?? "terminal", verb === "close" ? "close" : verb === "interrupt" ? "interrupt" : "send");
    return refuse("not_owner", "This terminal belongs to a person: an agent cannot type into it, stop its turn or close it.");
  }
  /**
   * The events stream (FAP design 1.9): this run's own children only, rechecked before every line, as facts with no text.
   * With `after` from the same epoch and still kept it replays what was missed; otherwise one `missed` line gives each
   * child's state and last turn, then live events follow, with a heartbeat every 15 s.
   */
  private stream(run: Run, auth: () => unknown, args: Record<string, unknown>): object {
    if ((this.streams.get(run.id) ?? 0) >= STREAMS_PER_RUN) return refuse("rate_limited", "Too many open event streams.");
    const only = typeof args.session === "string" ? args.session : null;
    const mine = (session: string) => (this.ledger.children.get(session)?.starter ?? this.closedBy.get(session)) === run.id && (only === null || session === only);
    const after = isRecord(args.after) ? { epoch: String(args.after.epoch), seq: Number(args.after.seq) } : undefined;
    return new LineStream((write, signal) => this.follow(run.id, mine, () => [...this.ledger.children.values()], auth, after, write, signal));
  }
  /**
   * The events stream of a person's device, on its WebSocket (stage 4): every session's facts, as the device can already
   * see every pane; the same lines as a run's stream, ended when the connection or its access ends (`alive`).
   */
  deviceEvents(who: string, after: { epoch: string; seq: number } | undefined, alive: () => boolean, write: (line: object) => void, signal: AbortSignal): Promise<void> {
    return this.follow(`device:${who}`, () => true, () => [...this.ledger.children.values(), ...this.terminal.adoptedRows()], alive, after, write, signal);
  }
  /** One stream's lines: `missed` or the replay first, then live events `mine` takes, and a heartbeat every 15 s. */
  private async follow(key: string, mine: (session: string) => boolean, rowsOf: () => ToolChild[], auth: () => unknown, after: { epoch: string; seq: number } | undefined,
    write: (line: object) => void, signal: AbortSignal): Promise<void> {
    const run = { id: key };
    // counted only while it runs: a caller that left before it began holds none of the run's streams
    this.streams.set(run.id, (this.streams.get(run.id) ?? 0) + 1);
    const { promise: ended, resolve: end } = Promise.withResolvers<void>();
    const wake = () => { if (!auth()) end(); };
    this.wakes.add(wake);
    let sent = after?.seq ?? 0, live = false;
    const queued: FapEvent[] = [];
    const deliver = (event: FapEvent) => {
      if (!auth() || signal.aborted) { end(); return; }
      if (event.seq > sent && mine(event.session)) write(answer("event", event));
      sent = Math.max(sent, event.seq);
    };
    const off = this.events.listen(event => { if (live) deliver(event); else queued.push(event); });
    let beat: ReturnType<typeof setInterval> | undefined;
    signal.addEventListener("abort", () => end(), { once: true });
    try {
      const missed = this.events.since(after);
      if (missed) for (const event of missed) deliver(event);
      else {
        sent = this.events.seq;
        const rows = rowsOf().filter(row => mine(row.terminal));
        const sessions = await Promise.all(rows.map(async row => {
          const state = await this.driverOf(row).state(row, false).catch(() => ({ state: "gone", turn: null }));
          const last = row.turns.at(-1);
          const report = row.lead ? this.ledger.reports(row.id).at(-1)?.id : undefined;
          return { session: row.terminal, state, turn_id: last ? `${row.id}.${last.n}` : null, ...(report !== undefined && { report_id: report }) };
        }));
        // a child claimed while its state was read is no longer this stream's to tell
        if (auth() && !signal.aborted) write(answer("missed", { epoch: this.events.epoch, seq: sent, sessions: sessions.filter(s => mine(s.session)) }));
      }
      live = true;
      for (const event of queued.splice(0)) deliver(event);
      // only once the stream began with missed or its replay: a heartbeat is never the first line
      beat = setInterval(() => { if (!auth()) end(); else write(answer("heartbeat", { epoch: this.events.epoch, seq: this.events.seq })); }, HEARTBEAT_MS);
      if (signal.aborted || !auth()) end();
      await ended;
    } finally {
      off(); clearInterval(beat); this.wakes.delete(wake);
      this.streams.set(run.id, (this.streams.get(run.id) ?? 1) - 1);
    }
  }
  /**
   * What the chat typed into an agent's terminal, recorded through the terminal driver (design 2.5, step 3): the composer
   * gets a turn id and a receipt, and a device's FAP read of that turn answers its end. Null for a pane with no agent, and
   * for an ACP child, whose turns its keeper already numbers.
   */
  chatSent(pane: string, agent: string, text: string, who: string, at: number): { turn_id: string; receipt: object } | null {
    if (this.closed || this.options.acp.forPane(pane)) return null;
    if (this.ledger.children.has(pane)) this.terminal.personTyped(pane);
    const row = this.terminal.adopt(pane, agent);
    this.watchCore();
    return this.terminal.typedByPerson(row, `device:${who}`, text, at);
  }
  /**
   * A person closed a pane in Ovis (POST /api/pane/close): an agent's child there is written as a device's close is (its
   * audit row, its row and token dropped, session_closed), not kept until its parent closes it. A person's own pane
   * keeps its row until hc tells it gone, so a turn the chat sent there still ends on the device's events; an ACP
   * child ends with its keeper, as before.
   */
  personClosed(pane: string, who: string): void {
    if (this.closed) return;
    const child = this.ledger.children.get(pane);
    if (child?.drive === "terminal" && !child.remote) this.drop({ ...child, starter: `device:${who}`, principal: "device" });
  }
  /** A line of the agent's own typed into a terminal pane for its model switch (TerminalDriver.command), in the pane's one queue of acts. */
  typeCommand(pane: string, harness: string, text: string, runs: () => Promise<boolean>): Promise<Refusal | null> {
    if (this.closed) return Promise.resolve(refuse("unavailable", "The Ovis server did not answer."));
    // still that agent, and its own box drawn and empty: no dialog stands where it would be typed
    const atPrompt = async () => await runs() && await this.options.inputEmpty?.(pane, harness) === true;
    // a command that waited in the queue while the hub closed types nothing
    return this.serial(`pane:${pane}`, async () => this.closed ? refuse("unavailable", "The Ovis server did not answer.") : this.terminal.command(pane, harness, text, atPrompt));
  }
  /** A person's Stop on an ACP child (the chat's hold, design 2.5 step 2), written as their interrupt: its receipt. */
  personHeld(pane: string, who: string): object | null {
    const child = this.options.acp.forPane(pane);
    if (!child) return null;
    const row: ToolChild = this.ledger.children.get(pane) ?? { run: "", parent: pane, starter: "", harness: child.harness, created: this.now(), drive: "acp", id: child.id, terminal: pane, held: true, turns: [] };
    return receiptOf(this.ledger.audit({ ...row, starter: `device:${who}`, principal: "device" }, "interrupt", row.turns.at(-1)?.n ?? null, "held"), "interrupt", null, false, "confirmed");
  }
  /**
   * A person on a device (FAP design 5.1, stage 4): the request's own access is the authority, never a token. A device
   * that watches gets the view calls; one that drives reads, sends to, interrupts and closes any session, as it can
   * already type into any pane. Its sends and interrupts on a terminal go through the terminal driver as the person's
   * own (no takeover, mode or command checks: those guard agents), so they get turn ids, ends and receipts; an agent's
   * child it touches becomes the person's. It opens nothing through FAP: Ovis's own New session does that.
   */
  async device(input: unknown, who: { id: string; role: "drive" | "watch" }, signal: AbortSignal, content?: ContentMessage): Promise<object> {
    // another PC's agent calls as itself (`caller`) in fap/1 only (drivers/remote.ts): the face has no caller, so one sent
    // with it would act as the person
    if (isRecord(input) && input.contract === FAP_FACE) return input.caller === undefined ? this.deviceFace(input, who, signal) : refuse("bad_request", "Another PC's agent calls in fap/1.");
    if (!isRecord(input) || input.contract !== FAP_CONTRACT || typeof input.verb !== "string" || (input.args !== undefined && !isRecord(input.args))) return refuse("bad_request", "Send {contract: \"fap/1\", verb, args}.");
    const verb = input.verb, args = (input.args ?? {}) as Record<string, unknown>;
    if (this.closed) return refuse("unavailable", "The Ovis server did not answer.");
    if (input.caller !== undefined) return this.peerCall(input, who, signal);
    const drives = who.role === "drive";
    if (verb === "scope") return answer("scope", { verbs: drives ? [...VIEW_VERBS, "send", "interrupt", "close"] : [...VIEW_VERBS] });
    if (verb === "events") return refuse("unsupported", "Events reach a device on its WebSocket (fap-events).");
    if (!harnessVerb(verb) || !validArgs(TOOL_SCHEMAS[verb], args)) return refuse("bad_request", "Invalid or unexpected argument.");
    if (verb === "open") return refuse("unsupported", "A device opens agents with Ovis's own New session.");
    if (verb === "model") return refuse("unsupported", "A device picks a session's model with POST /api/pane/model.");
    if (verb === "report" || verb === "claim" || verb === "read" && args.what === "reports") return refuse("unsupported", "Reports and claims are between a lead agent and its children.");
    // a session of another machine (`<machine>/<terminal>`) is that PC's: a device drives it through that PC, as its panes
    if (typeof args.session === "string" && args.session.includes("/")) return refuse("unsupported", "A session on another PC is driven through that PC.");
    if (!drives && !isView(verb)) return refuse("not_granted", "This device only watches.");
    const run: Run = { id: `device:${who.id}`, self: "", depth: 0, started_by: null, root: `device:${who.id}`, harness: "device", created_ms: 0 };
    const session = String(args.session ?? "");
    if (verb !== "read" && isView(verb)) return this.view.query(verb, args, this.acp.turns, run.id);
    const child = this.ledger.children.get(session);
    if (child?.native && verb !== "read") return refuse("unsupported", "A native FAP thread is controlled by its owner, not through a terminal.");
    const acp = this.options.acp.forPane(session);
    if (verb === "read") {
      // a session's own turns (a child's, or what a person sent) answer through its driver, by the turn's own row; any
      // other read views it
      const rows = [this.terminal.adoptedRow(session), child].filter(candidate => candidate !== undefined);
      const row = rows.find(candidate => typeof args.turn === "string" && args.turn.startsWith(`${candidate.id}.`)) ?? (child?.held ? rows[0] : child ?? rows[0]);
      const bound = args.turn !== undefined || args.wait_s !== undefined || args.what === "result";
      if (!row || !bound) return this.view.query("read", args, this.acp.turns, run.id);
      if (args.wait_s !== undefined || args.what === "state") {
        const waited = await this.wait(run, row, args.turn, Number(args.wait_s ?? 0), signal);
        if (args.what === "state" || !("state" in waited)) return waited;
      }
      return this.resultOf(row, args.turn);
    }
    // one pane's acts are one queue, whichever device sends them: two devices never reserve the same turn of a pane
    return this.serial(`pane:${session}`, async () => {
      if (acp) {
        // an ACP child: a person's Stop is the hold the chat's Stop takes; its words go through its chat
        if (verb === "interrupt") {
          // a named turn stops only when it is the one running: any other id stops nothing
          if (args.turn !== undefined) {
            const last = child?.turns.at(-1), current = child && last && last.end === null ? `${child.id}.${last.n}` : null;
            if (args.turn !== current) return child?.turns.some(t => `${child.id}.${t.n}` === args.turn)
              ? answer("interrupted", { session, turn_id: String(args.turn), outcome: "already_ended" }) : refuse("unknown_session", "Unknown turn.", "no_turn");
          }
          if (!acp.client.connected || !acp.client.session) return refuse("unavailable", "No connected ACP child.");
          const generation = await acp.client.hold(acp.client.session).catch(() => null);
          if (generation === null) return refuse("unavailable", "The keeper could not confirm the hold.");
          const row: ToolChild = child ?? { run: "", parent: session, starter: "", harness: acp.harness, created: this.now(), drive: "acp", id: acp.id, terminal: session, held: true, turns: [] };
          const record = this.ledger.audit({ ...row, starter: run.id, principal: "device" }, "interrupt", row.turns.at(-1)?.n ?? null, "held");
          return answer("interrupted", { session, turn_id: null, outcome: "stopped", receipt: receiptOf(record, "interrupt", null, false, "confirmed") });
        }
        if (verb === "close") {
          await this.options.acp.stop(acp.id);
          return this.drop({ ...(child ?? { run: "", parent: session, harness: acp.harness, created: this.now(), drive: "acp", id: acp.id, terminal: session, held: true, turns: [] }), starter: run.id, principal: "device" });
        }
        return refuse("unsupported", "Answer an ACP child from its chat.");
      }
      const pane = (await sessionSnapshot()).panes.find(candidate => candidate.pane_id === session);
      if (!pane?.agent && verb !== "close") return refuse("unknown_session", "No agent runs in that session.");
      const unsupported = content?.unsupported(pane?.agent ?? "", this.terminal.content(pane?.agent ?? ""));
      if (unsupported) return contentRefusal(unsupported);
      // a person wins: an agent's child a person acts on is theirs from now on, held before anything goes, so the parent's
      // own send cannot slip in; a send that then types nothing hands it back as it was
      const heldBefore = child?.held === true, lastBefore = child?.turns.at(-1);
      if (child) this.terminal.personTyped(session);
      const row = this.terminal.adopt(session, pane?.agent ?? "");
      // the row is the pane's, whichever device acts on it: each act is written as its own (design 5.3)
      const as = { ...row, starter: run.id };
      this.watchCore();
      if (verb === "send") {
        if (isRecord(args.answer)) return refuse("unsupported", "Answer the agent's question in Ovis, where its card is.");
        if (args.delivery === "steer") return refuse("unsupported", "A terminal's running turn cannot be steered: send when it ends.");
        let out: Record<string, unknown> | undefined;
        try {
          out = await this.terminal.send(as, content ? { ...args, task: content.text, content } : args, signal) as Record<string, unknown>;
          return out;
        } finally {
          // the driver drops a turn that never went from the row it was given: the pane's own row keeps the same turns
          row.turns = as.turns;
          // handed back only when nothing was typed, a send that threw included: a turn the driver kept (delivery
          // unconfirmed) may have reached the agent
          if (child && !heldBefore && out?.kind !== "accepted" && as.turns.at(-1) === lastBefore) { child.held = false; this.ledger.save(); }
        }
      }
      if (verb === "interrupt") {
        const out = await this.terminal.interrupt(row, args.turn);
        if (isRefusal(out)) return out;
        if (out.outcome === "already_ended") return answer("interrupted", { session, turn_id: out.turn_id, outcome: out.outcome });
        const record = this.ledger.audit(as, "interrupt", row.turns.at(-1)?.n ?? null, out.outcome);
        return answer("interrupted", { session, turn_id: out.turn_id, outcome: out.outcome, receipt: receiptOf(record, "interrupt", null, false, out.outcome === "stopped" || out.outcome === "exited" ? "confirmed" : "typed") });
      }
      await (this.options.core ?? hcFapCore).kill(session);
      this.terminal.release(session);
      if (child) return this.drop({ ...child, starter: run.id, principal: "device" });
      const record = this.ledger.audit(as, "close", null);
      this.events.emit({ session, type: "session_closed" });
      return answer("closed", { session, closed: true, receipt: receiptOf(record, "close", null, false, "confirmed") });
    });
  }

  /**
   * `open {on}` (FAP design 5.1, stage 5): a start on another PC waits for a person's approval card each time, raised once per
   * key and shown on the caller's pane. The call waits for the answer within its own time; a repeated call with the same
   * key reads the same card's outcome and never raises a second one. A person's Allow starts at once (`launch`), exactly
   * what the card showed, once; the call answers that start's outcome when it is in.
   */
  private async openOn(run: Run, args: Record<string, unknown>, allowed: () => boolean, deny: () => Refusal, signal: AbortSignal, began: number): Promise<object> {
    const on = String(args.on), kind = String(args.harness);
    const pcs = this.options.machines?.() ?? [];
    const pc = pcs.find(m => m.id === on) ?? pcs.find(m => m.name === on);
    if (!pc || pc.kind === "local") return refuse("bad_request", "No such PC: the machines call lists them.");
    // an SSH bridge has no FAP, and a PC this one only watches takes no start: nothing a person could allow would go
    if (pc.kind === "ssh" || pc.view_only) return refuse("unsupported", "That PC takes no agent starts from this one: open the agent there yourself.");
    if (pc.kind === "hc" && args.wire !== undefined && args.wire !== "terminal") return refuse("unsupported", "A PC with no Ovis runs agents in a terminal only.");
    if (typeof args.key !== "string") return refuse("bad_request", "A start on another PC needs a key: a person answers its card, and the same key reads the outcome.");
    if (args.place !== undefined) return refuse("unsupported", "A session on another PC shows in that PC's Other terminals: leave place out.");
    if (args.mode !== undefined || args.env !== undefined) return refuse("unsupported", "A lead's write mode and variables are for children on this PC.");
    // the card shows no schema, and that PC's answers are read there
    if (args.json_schema !== undefined) return refuse("unsupported", "A json_schema is for children on this PC.");
    // the card shows no fork, and that PC holds no session of this one: a fork there would open an unforked child
    if (args.fork_from !== undefined) return refuse("unsupported", "A fork goes on in a session of this PC: fork without device.");
    // the card shows no preset, and that PC holds no mode this one pins: a start there is its ordinary mode or nothing
    if (args.permission_preset !== undefined && args.permission_preset !== "read-only") return refuse("unsupported", "A preset wider than read-only is for children on this PC.");
    if (typeof args.task === "string" && !cardShows(args.task)) return refuse("bad_request", "A task for another PC must show in full on its card: at most 4000 characters, no control characters.");
    if (run.started_by !== null && this.now() - (this.ledger.children.get(run.self)?.created ?? run.created_ms) >= this.limitMs(this.ledger.children.get(run.self))) return refuse("time_limit", "This child no longer starts new work.");
    // a machine with no Ovis has only what hc tells: an agent whose mode no launch argument pins cannot be held there
    if (pc.kind === "hc" && terminalWire(kind)?.mode.pinned === undefined) return refuse("unsupported", "This agent's mode cannot be held on a PC with no Ovis.");
    const ask: CardAsk = { run: run.id, pane: run.self, caller: callerName(run, this.ledger.children.get(run.self)), harness: kind, key: args.key,
      machine: { id: pc.id, name: pc.name, kind: pc.kind, server_id: pcServerId(pc) ?? null },
      cwd: typeof args.cwd === "string" ? args.cwd : null, task: typeof args.task === "string" ? args.task : null, wire: typeof args.wire === "string" ? args.wire : null };
    let card = this.cards.find(ask);
    if (card === "other") return refuse("bad_request", "This key was used for another start.");
    if (card === "spent") return refuse("bad_request", "This key was used long ago: its start cannot be read any more, and it never starts again. Use a new key.");
    const repeated = card !== undefined && card.outcome !== null;
    if (!card) {
      if (pc.state !== "connected") return refuse("unavailable", "That PC is not connected now.");
      // the owner's "Always allow" for this run on this PC (the PC that is there now): no card, the start is still audited
      const raised = this.cards.raise(ask, this.cards.grantFor(run.id, pc.id, pcServerId(pc) ?? null));
      if (raised === "run_waits") return refuse("busy", "This run already waits for a person's answer to another start.");
      if (raised === "full") return refuse("rate_limited", "Too many starts wait for a person, or a person just turned this run's last one down.");
      card = raised;
    }
    const left = () => Math.max(0, HARNESS_LIMITS.wait_seconds * 1000 - (this.now() - began) - 2_000);
    await within(card.decided, Math.min(left(), this.options.cardWaitMs ?? Infinity), signal);
    if (!allowed()) return deny();
    const state = card.state;
    if (state.state === "pending") return refuse("waiting_human", `A person must allow starting ${kind} on ${pc.name} in Ovis. Call open again with the same key for the outcome.`);
    if (state.state === "denied") return refuse("not_granted", "A person denied this start.");
    if (state.state === "lapsed" || state.state === "withdrawn") return refuse("approval_required", `${state.why} Ask again with a new key.`);
    await within(this.launch(card), left(), signal);
    if (!allowed()) return deny();
    const outcome = card.outcome as Record<string, unknown> | null;
    if (!outcome) return refuse("unavailable", `Starting on ${pc.name}: call open again with the same key for its outcome.`);
    const answered = repeated && isRecord(outcome.receipt) ? { ...outcome, receipt: { ...outcome.receipt, duplicate: true } } : outcome;
    // `wait_s`, as on this PC: the first turn's result within what is left of this call, read where the child runs
    const secs = Math.min(Number(args.wait_s ?? 0), Math.floor(left() / 1000));
    const session = isRecord(answered.session) ? String(answered.session.address) : "";
    const row = this.ledger.children.get(session);
    if (secs < 1 || answered.kind !== "session" || !isRecord(answered.sent) || !row) return answered;
    const turn = String(answered.sent.turn_id);
    const waited = row.remote ? await this.remote.forward(row, "read", { what: "result", turn, wait_s: secs }, signal) : await (async () => {
      const state = await this.wait(run, row, turn, secs, signal) as Record<string, unknown>;
      return isRecord(state.state) && state.state.state === "done" ? await this.resultOf(row, turn) as Record<string, unknown> : state;
    })();
    if (!allowed()) return deny();
    const { contract: _contract, kind: _kind, session: _session, ...body } = waited;
    return waited.kind === "result" ? { ...answered, result: body } : waited.kind === "state" ? { ...answered, state: body.state } : answered;
  }
  /**
   * The owner's "Always allow" pairs, for Settings: an agent (its run, as its card named it) and a PC. A pair whose run
   * ended goes, as no call can come under it again.
   */
  alwaysAllowed(): { id: string; caller: string; pane: string; machine: { id: string; name: string }; by: string; at: number }[] {
    for (const grant of this.cards.grantList()) if (!this.runs.run(grant.run)) this.cards.revoke(grant.id);
    return this.cards.grantList().map(({ id, caller, pane, machine, by, at }) => ({ id, caller, pane, machine: { id: machine.id, name: machine.name }, by, at }));
  }
  /** Takes a pair back at once: its run asks again, and what it opened under it takes no more tasks. */
  revokeAlways(id: string): boolean { return this.cards.revoke(id); }
  /** The one start an approved card makes, begun as the person answers; what it gave is the card's outcome. */
  private launch(card: Card): Promise<void> {
    let going = this.launching.get(card.id);
    // a card with an outcome, kept across a restart, started (or may have): it never starts again
    if (!going && card.outcome !== null) return Promise.resolve();
    if (!going) {
      going = this.startOn(card).then(out => { card.outcome = out; }, () => { card.outcome = refuse("unavailable", "The start on that PC failed midway: it may or may not have started there. Look at that PC."); })
        .finally(() => { this.cards.save(); this.launching.delete(card.id); });
      this.launching.set(card.id, going);
    }
    return going;
  }
  private async startOn(card: Card): Promise<object> {
    const { ask } = card;
    const run = this.runs.run(ask.run);
    const pc = (this.options.machines?.() ?? []).find(m => m.id === ask.machine.id);
    // everything the card stood on is read again: the grant, the run, and the PC, which must still be the one it named
    const regranted = () => this.closed || this.setting.level !== "start" || !this.setting.harnesses.includes(ask.harness) || !run || run.depth >= this.setting.depth || !this.runs.run(ask.run)
      || (card.grant !== undefined && card.state.state === "approved" && card.state.by.startsWith("always:") && !this.cards.granted(card.grant))
      ? refuse("not_granted", "The grant changed after the card was answered.") : null;
    const changed = regranted();
    if (changed || !run) return changed ?? refuse("not_granted", "The run that asked has ended.");
    if (!pc || pc.state !== "connected") return refuse("unavailable", "That PC is not connected now.");
    if (ask.machine.server_id !== null && pcServerId(pc) !== ask.machine.server_id) return refuse("not_granted", "That PC is no longer the one the card named.");
    const driver: SessionDriver = pc.kind === "hc" ? this.machineDriver(pc.id) : this.remote;
    const key = this.runs.reserve(run.depth + 1);
    const args = { harness: ask.harness, on: pc.id, key: card.id, ...(ask.task !== null && { task: ask.task }), ...(ask.wire !== null && { wire: ask.wire }) };
    const opened = await driver.open({ run, kind: ask.harness, cwd: ask.cwd ?? "", key, args, regranted });
    if (isRefusal(opened)) { key.cancel(); return refuse(opened.error.code as never, `On ${pc.name}: ${opened.error.message}`); }
    const row = opened;
    if (card.grant) row.grant = card.grant;
    if (row.remote) { key.cancel(); this.ledger.children.set(row.terminal, row); this.ledger.save(); }
    else { this.ledger.save(); key.bind({ self: row.terminal, depth: run.depth + 1, root: run.root, harness: ask.harness, started_by: run.id }); this.watchCore(); }
    const receipt = receiptOf(this.ledger.audit(row, "open", null), "open", ask.key, false, "confirmed");
    this.events.emit({ session: row.terminal, type: "session_opened" });
    const there = row.remote ? this.remote.takeOpened(row.terminal) : undefined;
    // that PC numbered the first turn under the card's id: the caller knows it by its own key
    if (there) return answer("session", { session: driver.ref(row), state: there.state, sent: isRecord(there.sent) ? { ...there.sent, key: ask.key } : null, ...(isRecord(there.send_error) && { send_error: there.send_error }), receipt });
    const stopped = regranted();
    const accepted: Record<string, unknown> | null = ask.task === null ? null : stopped ?? await driver.send(row, { task: ask.task, key: ask.key }) as Record<string, unknown>;
    if (accepted?.kind === "refusal") return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent: null, send_error: accepted.error, receipt });
    const sent = accepted ? { accepted: true, turn_id: accepted.turn_id, key: accepted.key, duplicate: accepted.duplicate } : null;
    return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent, receipt });
  }
  /**
   * A call on a child another PC's Ovis runs: carried there as this run's (drivers/remote.ts), where its owner is checked
   * again, and written here too, with that PC named. A close that went, or a child gone there, drops the row here.
   */
  private async onRemote(row: ToolChild, call: FapCall, allowed: () => boolean, deny: () => Refusal, signal: AbortSignal): Promise<object> {
    const { verb, args } = call;
    if (!allowed()) return deny();
    if (verb === "send" && this.revokedGrant(row)) return this.revokedGrant(row)!;
    if (verb === "send" && isRecord(args.answer)) return this.remote.answer();
    // a child on another PC closes there at once: that PC's Ovis may not know `unless_running`
    const { session: _session, unless_running: _unlessRunning, ...rest } = args;
    const out = await this.remote.forward(row, verb, rest, signal);
    const refused = out.kind === "refusal" && isRecord(out.error) ? String(out.error.code) : null;
    if (verb === "close" && (refused === null || refused === "unknown_session")) return this.drop(row);
    if (refused === null && (verb === "send" || verb === "interrupt")) this.ledger.audit(row, verb, null, typeof out.outcome === "string" ? out.outcome : null);
    return out;
  }
  /**
   * Another PC's agent, as that PC's server calls for it (`caller`, FAP stage 5): a person approved its start there with
   * a card. Here it is the `pc` principal: a run of its own with the agent rules, not the person rules a driving device
   * gets, on its own children only, under this PC's own agent-tools setting. Only a paired device that drives this PC
   * may call for one, and what it opens here is a leaf: it opens nothing further without a card of its own.
   */
  private async peerCall(input: Record<string, unknown>, who: { id: string; role: "drive" | "watch" }, signal: AbortSignal): Promise<object> {
    const { caller, verb } = input, args = (input.args ?? {}) as Record<string, unknown>;
    if (!isRecord(caller) || Object.keys(caller).some(k => k !== "run") || typeof caller.run !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(caller.run)) return refuse("bad_request", "Invalid caller.");
    if (who.role !== "drive" || !DEVICE_ID.test(who.id)) return refuse("not_granted", "Only a paired PC that drives this one may call for its agents.");
    if (typeof verb !== "string" || !["open", "send", "read", "interrupt", "close"].includes(verb)) return refuse("unsupported", "Another PC's agent reaches only the children it opened here.");
    if (verb === "open" && ((args.on !== undefined && args.on !== "local") || args.place !== undefined || args.wait_s !== undefined)) return refuse("unsupported", "A start another PC asked for runs here, in Other terminals, and goes no further.");
    const run = this.runs.bindPeer(who.id, caller.run);
    if (verb !== "open" && this.ledger.children.get(String(args.session ?? ""))?.starter !== run.id) return refuse("unknown_session", "Unknown session.");
    const auth = () => !signal.aborted && !this.closed && this.setting.level !== "off";
    const deny = () => this.setting.level === "off" ? refuse("tools_off", "Agent tools are off.") : refuse("not_granted", "Let agents call other agents is off on this PC.");
    if (!auth()) return deny();
    return this.act(run, auth, deny, FAP_CONTRACT, verb, args, signal, this.now());
  }
  private async wait(run: Run, row: ToolChild, turn: unknown, seconds: number, signal: AbortSignal) {
    const session = row.terminal;
    if (turn && turn !== `${row.id}.${row.turns.at(-1)?.n}`) {
      const old = row.turns.find(t => `${row.id}.${t.n}` === turn);
      return old?.end ? answer("state", { session, state: { state: "done", turn: old.n } }) : refuse("unknown_session", "Unknown turn.");
    }
    const n = this.waits.get(run.id) ?? 0;
    if (n >= 8) return refuse("rate_limited", "Too many open waits.");
    this.waits.set(run.id, n + 1);
    try { return await this.driverOf(row).wait(row, seconds * 1000, signal); }
    finally { this.waits.set(run.id, (this.waits.get(run.id) ?? 1) - 1); }
  }
  private async start(run: Run, args: Record<string, unknown>, allowed: () => boolean, chosen: SessionDriver | Refusal, signal: AbortSignal, legacy: boolean) {
    let driver = chosen;
    const kind = String(args.harness);
    if (args.on !== undefined && args.on !== "local") return refuse("approval_required", "Starting on another machine needs a person's approval and is not supported yet.");
    if (!this.granted(kind, !legacy && (chosen === this.fap || chosen === this.acp) && this.isLead(run))) return refuse("not_granted", "This harness was not enabled.");
    if (run.depth >= this.setting.depth) return refuse("depth_exceeded", "This run is at its depth limit.");
    const expired = () => run.started_by !== null && this.now() - (this.ledger.children.get(run.self)?.created ?? run.created_ms) >= this.limitMs(this.ledger.children.get(run.self));
    if (expired()) return refuse("time_limit", "This child no longer starts new work.");
    const lead = this.isLead(run);
    const leadAsked = args.mode === "write" || args.env !== undefined || isRecord(args.place) && args.place.workspace === NEW_WORKSPACE;
    // an agent that speaks FAP is told its preset at launch: one wider than read-only is a lead's, as the write mode is
    const widerPreset = args.permission_preset !== undefined && args.permission_preset !== "read-only";
    if ((leadAsked || widerPreset) && !lead) return refuse("not_granted", "Only a lead agent opens a child that edits, takes variables, a new workspace or a preset wider than read-only: Lead agents is off in Ovis.");
    if (leadAsked && !isRefusal(driver) && driver.wire !== "terminal") return refuse("unsupported", "A lead's write mode, variables and new workspace are for a child in a terminal: name wire terminal.");
    if (isRecord(args.env)) {
      const names = Object.keys(args.env);
      if (!names.every(name => LEAD_ENV.test(name))) return refuse("bad_request", "A child's variables are TMPDIR and DORI_* only.");
      if (!Object.values(args.env).every(value => typeof value === "string" && hasNoControlCharacters(value))) return refuse("bad_request", "A variable's value has no control characters.");
    }
    // a lead's child keeps the key it was opened under: after a claim, the same open finds it though the run that
    // opened it (and the keys it kept) is gone
    const keyed = typeof args.key === "string" ? [...this.ledger.children.values()].find(r => r.starter === run.id && r.lead && r.open_key === args.key) : undefined;
    const used = typeof args.key === "string" ? this.runs.previousStart(run.id, args.key) ?? keyed?.run : undefined;
    if (used) {
      const row = [...this.ledger.children.values()].find(r => r.starter === run.id && r.run === used);
      if (row && await this.driverOf(row).ready(row, signal)) {
        if ((args.resume_session !== undefined || row.resumedSession !== undefined) && (row.resumedSession !== args.resume_session || row.harness !== kind))
          return refuse("idempotency_conflict", "That key names a different session launch.");
        const initial = row.turns[0], child = this.driverOf(row);
        const sent = initial?.key === args.key && initial?.seq != null ? { accepted: true, turn_id: `${row.id}.${initial.n}`, key: args.key, duplicate: true } : null;
        return answer("session", { session: child.ref(row), state: await child.state(row, false), sent, ...(args.task && !sent ? { send_error: refuse("unavailable","No confirmed initial prompt receipt.").error } : {}) });
      }
      return refuse("unknown_session", "This key named a child that is no longer available.");
    }
    const resume = typeof args.resume_session === "string" ? args.resume_session : null;
    if (resume && (!terminalWire(kind)?.launch.resume_args || driver !== this.terminal)) return refuse("unsupported", "This harness does not resume in a terminal here.");
    if (isRefusal(driver)) return driver;
    if (driver !== this.acp) {
      const unsupported = contentOf(args)?.unsupported(kind, driver === this.terminal ? this.terminal.content(kind) : []);
      if (unsupported) return contentRefusal(unsupported);
    }
    // a fork goes on in a copy of the caller's own child's conversation: same harness, on a terminal whose agent forks a session
    if (args.fork_from !== undefined) {
      const source = this.ledger.children.get(String(args.fork_from));
      if (!source || source.starter !== run.id) return refuse("unknown_session", "Fork only a thread you started.");
      if (source.harness !== kind || source.remote) return refuse("bad_request", "Fork a thread of the same harness on this PC.");
      if (driver !== this.terminal) return refuse("unsupported", "Only a child in a terminal forks: name wire terminal.");
      // the source is a live terminal child of this run that no person holds: an ACP or app-server session is not one its launch forks
      if (source.held) return refuse("taken_over", "A person holds that thread: its session is theirs.");
      if (source.drive !== "terminal" || source.sdk || source.machine) return refuse("unsupported", "Only a terminal child's session on this PC can be forked.");
      if (!(await this.terminal.ready(source))) return refuse("unknown_session", "That thread has ended.");
      const session = this.driverOf(source).ref(source).agent_session_id;
      if (!session) return refuse("unsupported", "That thread's agent has told no session yet: send it a turn first.");
      args = { ...args, fork_session: session };
    }
    // counted with the lead children starting now, so two leads cannot both take the last place
    if (lead && [...this.ledger.children.values()].filter(row => row.lead).length + this.leadStarting >= HARNESS_LIMITS.lead_children) return refuse("rate_limited", `A PC runs at most ${HARNESS_LIMITS.lead_children} children of lead agents: close one first.`);
    const opening = typeof args.key === "string" ? `${run.id}\0${args.key}` : null;
    if (lead) this.leadStarting++;
    if (opening) this.opening.add(opening);
    try {
      if (!resume) return await this.launchChild(run, args, allowed, driver, signal, legacy, kind, expired, lead);
      const prior = this.ledger.formerSessions(run.id, kind).find(row => row.agent_session_id === resume);
      if (!prior && ![...this.ledger.children.values()].some(row => row.starter === run.id && row.harness === kind && row.resumedSession === resume))
        return refuse("not_owner", "Only a closed session of a child this run started can be resumed.");
      using lock = lockSessionResume(kind, resume);
      if (!lock) return refuse("busy", "This session is being resumed.");
      const panes = await this.resumePanes().catch(() => null);
      if (!panes) return refuse("unavailable", "Ovis could not verify which panes are using the session.");
      if (panes.some(pane => {
        if (pane.pane_id.includes("/")) return false;
        const child = this.options.acp.forPane(pane.pane_id);
        return resumeSessionId(kind, pane.agent_session) === resume || this.options.approvals?.toldSession(pane.pane_id, kind)?.session === resume
          || child?.harness === kind && child.client.session === resume;
      }) || await this.resumedChildActive(kind, resume)) return refuse("busy", "A live pane already runs this session.");
      if (!prior) return refuse("not_owner", "Only a closed session of a child this run started can be resumed.");
      if (args.cwd !== undefined && args.cwd !== prior.cwd) return refuse("bad_request", "Resume in the closed child's folder.");
      return await this.launchChild(run, { ...args, cwd: prior.cwd }, allowed, driver, signal, legacy, kind, expired, lead);
    }
    finally { if (lead) this.leadStarting--; if (opening) this.opening.delete(opening); }
  }
  private async launchChild(run: Run, args: Record<string, unknown>, allowed: () => boolean, chosen: SessionDriver, signal: AbortSignal, legacy: boolean, kind: string, expired: () => boolean, lead: boolean) {
    let driver = chosen;
    // Lead agents is read again at every step: turned off meanwhile, nothing a lead asked for starts or gets its task
    const leadHolds = () => !lead || this.isLead(run);
    // a run of another PC has no terminal here: its start goes to this PC's home folder unless it names one
    const cwd = typeof args.cwd === "string" ? args.cwd : this.ledger.children.get(run.self)?.native?.cwd ?? (run.self ? (await coreConnection().call("terminal.get", { terminal: run.self })).cwd : homedir());
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return refuse("bad_request", "The folder does not exist.");
    const harnessGranted = () => this.granted(kind, !legacy && (driver === this.fap || driver === this.acp) && lead);
    const regranted = () => !allowed() || !harnessGranted() || run.depth >= this.setting.depth || !leadHolds() ? refuse("not_granted", "The grant changed.")
      : expired() ? refuse("time_limit", "This child no longer starts new work.") : null;
    // what another PC's agent opens here is a leaf: at the depth limit, it opens nothing more without a card of its own
    const depth = run.harness === PEER_RUN ? Math.max(run.depth + 1, this.setting.depth) : run.depth + 1;
    let key = this.runs.reserve(depth, this.browserCaller(run) === null ? undefined : kind);
    // a child this PC starts itself (on the ACP or terminal wire) gets the built-in browser where its harness has it: as
    // the browser calls of its own `ovis-agent` door, and the endpoint in its environment for a browser tool of its own
    const granted = driver === this.acp || driver === this.terminal ? this.options.browser?.issue(kind) ?? null : null;
    const browser = granted ? { env: { [BROWSER_CDP_ENV.url]: granted.url, [BROWSER_CDP_ENV.tokenFile]: granted.tokenFile } } : undefined;
    const dropBrowser = () => { if (granted) this.options.browser!.drop(granted.key); };
    let opened: ToolChild | Refusal;
    try {
      opened = await driver.open({ run, kind, cwd, key, args, regranted, lead, ...(browser && { browser }) });
      // a failed ACP start falls to the terminal wire when the caller named no wire (FAP design 9.1); /0 stays on ACP
      if (isRefusal(opened) && opened.error.code === "start_failed" && driver.wire === "acp" && args.wire === undefined && !legacy && this.terminal.opens(kind)) {
        const unsupported = contentOf(args)?.unsupported(kind, this.terminal.content(kind));
        if (unsupported) { dropBrowser(); return contentRefusal(unsupported); }
        driver = this.terminal;
        key = this.runs.reserve(depth, this.browserCaller(run) === null ? undefined : kind);
        opened = await driver.open({ run, kind, cwd, key, args, regranted, lead, ...(browser && { browser }) });
      }
    } catch (error) { dropBrowser(); throw error; }
    if (isRefusal(opened)) { dropBrowser(); return opened; }
    const row = opened;
    if (row.resumedSession) this.ledger.forgetFormerSession(kind, row.resumedSession);
    // the thread's schema, kept with it: every send to it carries it
    if (isRecord(args.json_schema)) { row.schema = args.json_schema; this.ledger.save(); }
    if (this.browserCaller(run) === null || this.ledger.children.get(run.self)?.fromPeer) { row.fromPeer = true; this.ledger.save(); }
    const receipt = receiptOf(this.ledger.audit(row, legacy ? "start" : "open", null), "open", typeof args.key === "string" ? args.key : null, false, "confirmed");
    if (!allowed() || !harnessGranted() || run.depth >= this.setting.depth || !leadHolds()) {
      key.cancel();
      // nothing may outlive a grant that changed while it started
      if (!(await driver.close(row, signal).catch(() => refuse("unavailable", "")))) { this.ledger.audit(row, legacy ? "stop" : "close", null); this.ledger.children.delete(row.terminal); this.ledger.save(); }
      dropBrowser();
      return refuse("not_granted", "The grant changed while starting.");
    }
    key.bind({ self: row.terminal, depth, root: run.root, harness: kind, started_by: run.id });
    granted?.bind(row.terminal);
    // the secret that lets a new run of this lead claim the child (FAP design 11.5): shown once, kept as its hash
    const claim = row.lead ? newClaim() : null;
    if (claim) { row.claim = claimHash(claim); if (typeof args.key === "string") row.open_key = args.key; this.ledger.save(); }
    if (row.drive === "terminal") this.watchCore();
    this.events.emit({ session: row.terminal, type: "session_opened", state: await driver.state(row, false) });
    // the grant is read again before the first task goes: it may have changed while the state was read
    const hasPrompt = !args.deferContent && (args.task || contentOf(args));
    if (hasPrompt && (!allowed() || !harnessGranted() || !leadHolds())) {
      return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent: null, send_error: refuse("not_granted", "The grant changed while starting.").error, receipt, ...(claim && { claim }) });
    }
    const accepted: Record<string, unknown> | null = hasPrompt ? await (driver === this.fap ? this.fap.send(row, this.withSchema(row, driver, args), () => !regranted()) : driver.send(row, this.withSchema(row, driver, args))) as Record<string, unknown> : null;
    if (accepted?.kind === "refusal") return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent: null, send_error: accepted.error, receipt, ...(claim && { claim }) });
    const sent = accepted ? { accepted: true, turn_id: accepted.turn_id, key: accepted.key, duplicate: accepted.duplicate } : null;
    return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent, receipt, ...(claim && { claim }) });
  }
}
