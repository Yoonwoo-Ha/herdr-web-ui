import { chmodSync, lstatSync, rmSync, statSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, type Server, type Socket } from "node:net";
import { HubConnections, LineStream } from "./connections.ts";
import { FapEvents } from "./events.ts";
import { FAP_CONTRACT, HARNESS_LIMITS, LEGACY_CONTRACT, LEGACY_TOOL_SCHEMAS, STREAM_SCHEMAS, TOOL_SCHEMAS, VIEW_VERBS, answer, harnessVerb, isRecord, isView, legacyVerb, refuse, type Contract, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import type { ConversationTurn } from "../../shared/protocol.ts";
import type { FapEvent } from "../../shared/harness-contract.generated.ts";
import { projectSafeCommand } from "../entries.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import type { AcpChildren } from "../acp/children.ts";
import type { TurnEvent } from "../approvals/hub.ts";
import { paneConversation } from "../conversation.ts";
import type { HarnessCommand } from "./harnesses.ts";
import { PANE_RUN, RunStore, type Run } from "./runs.ts";
import { Ledger, receiptOf, type ToolChild } from "./ledger.ts";
import { validArgs } from "./guards.ts";
import { fromLegacy, toLegacy, type FapCall } from "./verbs.ts";
import { HarnessView, type ViewOptions } from "./view.ts";
import { provePane, socketPeer, stillIn, type PaneReader } from "./pane-proof.ts";
import { OVIS_AGENT_LAUNCH_LABEL } from "./launch.ts";
import { AcpDriver } from "./drivers/acp.ts";
import { hcFapCore, type FapCore } from "./drivers/core.ts";
import type { Refusal, SessionDriver } from "./drivers/driver.ts";
import { FAP_LABEL, TerminalDriver, type AgentServer, type TerminalApprovals, type TraceEntry } from "./drivers/terminal.ts";
import { OWNER_LABEL } from "../herdr-core/layout-ops.ts";

/** event streams one run may hold open at once */
const STREAMS_PER_RUN = 4;
/** how long a terminal send may spend readying the TUI's input box */
const FREE_INPUT_MS = 20_000;
/** a line on an open stream that says it is alive, as hc's own stream does */
const HEARTBEAT_MS = 15_000;

interface Options extends ViewOptions {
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
  /** the agents' own servers Ovis runs beside their TUIs, the terminal wire's rank (a) sources */
  readonly servers?: { readonly codex?: AgentServer };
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
  private readonly view: HarnessView;
  private readonly acp: AcpDriver;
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
  constructor(private readonly options: Options) {
    this.address = join(options.dir, "hub.sock");
    this.runs = new RunStore(options.dir, options.paneRunEpoch);
    this.now = options.now ?? Date.now;
    this.ledger = new Ledger(options.dir);
    this.view = new HarnessView(options, options.acp, this.ledger);
    this.acp = new AcpDriver({ acp: options.acp, ledger: this.ledger, runs: this.runs, now: this.now, ...(options.resolve && { resolve: options.resolve }),
      tools: tokenFile => this.command(tokenFile), address: this.address, signInNeeded: this.view.signInNeeded, events: this.events });
    this.terminal = new TerminalDriver({ core: options.core ?? hcFapCore, ledger: this.ledger, runs: this.runs, now: this.now, address: this.address,
      which: options.which ?? (binary => Bun.which(binary, { PATH: process.env["PATH"] })), version: (executable, launch) => options.acp.versionOutput(executable, launch),
      approvals: options.approvals ?? null, conversation: options.conversation ?? (async pane => (await paneConversation(pane, undefined, { prompts: 3 })).turns), events: this.events,
      ...(options.freeInput && { freeInput: (pane: string, kind: string, sent: string | null, mayType: () => boolean) => options.freeInput!(pane, kind, sent, Date.now() + FREE_INPUT_MS, mayType) }),
      ...(options.servers && { servers: options.servers }),
      // a fixture recording run (drivers/contract.test.ts): every fact the terminal wire sees, one JSON line each
      ...(process.env["OVIS_FAP_TRACE"] && { trace: (entry: TraceEntry) => appendFileSync(process.env["OVIS_FAP_TRACE"]!, `${JSON.stringify(entry)}\n`, { mode: 0o600 }) }) });
    this.settingsChanged();
    this.events.listen(event => {
      const row = event.type === "session_closed" ? this.ledger.children.get(event.session) : undefined;
      if (!row) return;
      this.closedBy.set(event.session, row.starter);
      if (this.closedBy.size > 4096) this.closedBy.delete(this.closedBy.keys().next().value!);
    });
    if ([...this.ledger.children.values()].some(row => row.drive === "terminal")) this.watchCore();
  }
  /** hc's reports on terminal children feed their state and turn-end events; opened with the first terminal child. */
  private watchCore(): void {
    if (this.watching || this.closed) return;
    this.watching = (this.options.core ?? hcFapCore).events(terminal => {
      const rows = [...this.ledger.children.values()].filter(row => row.drive === "terminal" && (terminal === null || row.terminal === terminal));
      for (const row of rows) void this.terminal.observe(row).catch(() => undefined);
    });
  }
  /** A person typed into a pane through Ovis: a terminal child there is theirs from now on (G9). */
  personTyped(paneId: string): void { this.terminal.personTyped(paneId); }
  get setting() { return this.options.setting(); }
  /** A turn a hook told of, for the terminal child it ran in (the approval hub's onTurn). */
  hookTurn(paneId: string, turn: TurnEvent): void { this.terminal.hookTurn(paneId, turn); }
  private driverOf(row: ToolChild): SessionDriver { return row.drive === "terminal" ? this.terminal : this.acp; }
  /** The wire a child opens on (FAP design 9.1): the one named, else ACP where it works here, else the terminal bridge. */
  private driverFor(kind: string, wire: unknown): SessionDriver | Refusal {
    const drivers: SessionDriver[] = [this.acp, this.terminal];
    if (wire !== undefined) {
      const named = drivers.find(driver => driver.wire === wire);
      return named?.opens(kind) ? named : refuse("unsupported", `The ${String(wire)} wire cannot open this harness here: open the agent in a terminal instead.`);
    }
    return drivers.find(driver => driver.opens(kind)) ?? refuse("start_failed", "This harness has no supported ACP adapter.");
  }
  private verbs(principal: { depth: number }, contract: Contract = FAP_CONTRACT): readonly string[] {
    const policy = this.setting;
    const all = Object.keys(contract === LEGACY_CONTRACT ? LEGACY_TOOL_SCHEMAS : TOOL_SCHEMAS);
    return policy.level === "off" ? [] : policy.level === "start" && policy.harnesses.length > 0 && principal.depth < policy.depth ? all : VIEW_VERBS;
  }
  /** One request of either contract as a fap/1 call, or null when its arguments are not valid. */
  private parse(contract: Contract, verb: unknown, args: unknown): FapCall | null {
    if (contract === LEGACY_CONTRACT) return legacyVerb(verb) && validArgs(LEGACY_TOOL_SCHEMAS[verb], args) ? fromLegacy(verb, args) : null;
    if (!harnessVerb(verb) || !validArgs(TOOL_SCHEMAS[verb], args)) return null;
    // send has two bodies, a task or an answer to the child's question; a key belongs to a task
    if (verb === "send" && ((args.task === undefined) === (args.answer === undefined) || args.answer !== undefined && args.key !== undefined)) return null;
    if (verb === "open" && args.wait_s !== undefined && args.task === undefined) return null;
    if (verb === "read" && (args.what === "transcript" || args.what === "screen") && (args.turn !== undefined || args.wait_s !== undefined)) return null;
    return { verb, args };
  }
  reconcileLaunches() { return this.ledger.reconcile(this.options.acp); }
  settingsChanged(): void {
    if (this.setting.level === "off") this.runs.revokeAll();
    else if (this.setting.level === "view") this.runs.clearPaneRuns();
    for (const wake of this.wakes) wake();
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
  close(): void { this.closed = true; this.watching?.(); this.acp.dispose(); this.connections.close(); this.server?.close(); this.server = null; }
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
    if (!isRecord(input) || (input.contract !== FAP_CONTRACT && input.contract !== LEGACY_CONTRACT)) return refuse("unknown_contract", "Unknown contract.");
    const reply = await this.answerCall(input, input.contract, signal, socket);
    return input.contract === LEGACY_CONTRACT ? toLegacy(input.verb, reply) : reply;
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
      if (reservation) return answer("scope", { verbs: this.verbs(reservation, contract) });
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
    const stream = contract === FAP_CONTRACT && verb === "events";
    if (verb !== "scope" && !(stream ? validArgs(STREAM_SCHEMAS.events, args) : this.parse(contract, verb, args))) return refuse("bad_request", "Invalid or unexpected argument.");
    if (this.closed) return refuse("unavailable", "The Ovis server did not answer.");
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
  private async act(run: Run, auth: () => unknown, deny: () => Refusal, contract: Contract, verb: unknown, args: unknown, signal: AbortSignal, began: number): Promise<object> {
    if (!this.runs.takeCall(run.id, this.now())) return refuse("rate_limited", "Too many calls in the past minute.");
    if (verb === "scope") {
      // a parent may still end what it started after its grant shrinks
      const verbs = this.verbs(run, contract), ends = contract === LEGACY_CONTRACT ? ["stop"] : ["interrupt", "close", "events"];
      const ownsChild = !verbs.includes(ends[0]!) && [...this.ledger.children.values()].some(row => row.starter === run.id);
      return answer("scope", { verbs: ownsChild ? [...verbs, ...ends] : contract === FAP_CONTRACT && verbs.includes("open") ? [...verbs, "events"] : verbs });
    }
    if (contract === FAP_CONTRACT && verb === "events") {
      if (!validArgs(STREAM_SCHEMAS.events, args)) return refuse("bad_request", "Invalid or unexpected argument.");
      if (!this.verbs(run).includes("open") && ![...this.ledger.children.values()].some(row => row.starter === run.id)) return deny();
      return this.stream(run, auth, args);
    }
    if (!(contract === LEGACY_CONTRACT ? legacyVerb(verb) : harnessVerb(verb))) return refuse("bad_request", "Unknown verb.");
    // a parent may still end what it started after its grant shrinks
    if (!isView(String(verb)) && !["stop", "close", "interrupt"].includes(String(verb)) && this.setting.level !== "start") return deny();
    const call = this.parse(contract, verb, args);
    if (!call) return refuse("bad_request", "Invalid or unexpected argument.");
    return this.perform(run, auth, deny, call, signal, began);
  }
  private async perform(run: Run, auth: () => unknown, deny: () => Refusal, call: FapCall, signal: AbortSignal, began: number): Promise<object> {
    const { verb, args } = call;
    const drives = () => this.verbs(run).includes("open");
    // a wait, a turn's result, and a fap/1 read of the state or result of one's own child are the owner's read, through
    // its driver; any other read views an agent pane
    const own = this.ledger.children.get(String(args.session ?? ""))?.starter === run.id;
    const ownerRead = verb === "read" && (call.legacy === "wait" || call.legacy === "result"
      || !call.legacy && (args.wait_s !== undefined || args.turn !== undefined || own && (args.what === "state" || args.what === "result")));
    const privilegedRead = verb === "read" && (args.what === "result" || args.what === "screen" || ownerRead);
    if (privilegedRead && !drives()) return deny();
    if (isView(verb) && !ownerRead) {
      const result = await this.view.query(verb, args, this.acp.turns, run.id);
      return auth() && (!privilegedRead || drives()) ? result : deny();
    }
    const allowed = () => !!auth() && (verb === "close" || verb === "interrupt" || drives());
    const session = String(args.session ?? "");
    if (verb === "open") {
      if (run.depth < this.setting.depth && !this.setting.harnesses.includes(String(args.harness))) return refuse("not_granted", "This harness was not enabled.");
      if (!allowed()) return refuse("depth_exceeded", "This run is at its depth limit.");
      // an ovis-harness/0 caller knows ACP children only
      const driver = !call.legacy ? this.driverFor(String(args.harness), args.wire)
        : this.acp.opens(String(args.harness)) ? this.acp : refuse("start_failed", "This harness has no supported ACP adapter.");
      if (isRefusal(driver) && !call.legacy) return driver;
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
      const result = waiting.state.state === "done" ? await this.driverOf(row).result(row, turnId) : null;
      if (!allowed()) return deny();
      const payload = result && "kind" in result && result.kind === "result" ? (({ contract: _contract, kind: _kind, session: _session, ...body }) => body)(result as Record<string, unknown>) : null;
      return { ...started, state: waiting.state, ...(payload && { result: payload }) };
    }
    if (session === run.self) return refuse("self_target", "A run cannot target itself.");
    if (this.runs.ancestors(run).includes(session)) return refuse("ancestor_target", "A run cannot target an ancestor.");
    if (!allowed()) return deny();
    const row = this.ledger.children.get(session);
    if (!row) return this.notAChild(run, session, verb);
    if (row.starter !== run.id) return refuse("not_owner", "Not your child.");
    const driver = this.driverOf(row);
    // a child that ended by itself is still closed by its parent: its row, token and events end with it
    // (an ovis-harness/0 stop answered unknown_session there, and still does)
    if (!(await driver.ready(row, signal))) return verb === "close" && !call.legacy ? this.drop(row) : refuse("unknown_session", "The child has ended.");
    if (!allowed()) return deny();
    if (verb === "read") {
      if (args.what === "state" || args.wait_s !== undefined) {
        const waited = await this.wait(run, row, args.turn, Number(args.wait_s ?? 0), signal);
        if (!allowed()) return deny();
        if (args.what === "state" || !("state" in waited)) return waited;
      }
      return driver.result(row, args.turn);
    }
    if (verb === "interrupt") return this.serial(run.id, async () => {
      if (!allowed()) return deny();
      const out = await driver.interrupt(row, args.turn);
      if (isRefusal(out)) return out;
      // nothing was sent or pressed: nothing changed, so no audit row and no receipt
      if (out.outcome === "already_ended") return answer("interrupted", { session, turn_id: out.turn_id, outcome: out.outcome });
      const record = this.ledger.audit(row, "interrupt", row.turns.at(-1)?.n ?? null, out.outcome);
      return answer("interrupted", { session, turn_id: out.turn_id, outcome: out.outcome,
        receipt: receiptOf(record, "interrupt", null, false, out.outcome === "stopped" || out.outcome === "exited" ? "confirmed" : "typed") });
    });
    return this.serial(run.id, async () => {
      if (!allowed()) return deny();
      if (this.ledger.children.get(session) !== row || !(await driver.ready(row, signal))) return refuse("unknown_session", "The child has ended.");
      if (verb === "send" && !allowed()) return deny();
      if (verb === "send") return isRecord(args.answer) ? driver.answer(row, args.answer) : driver.send(row, args);
      const refused = await driver.close(row, signal);
      if (refused) return refused;
      return this.drop(row, call.legacy === "stop" ? "stop" : "close");
    });
  }
  /** Drops a closed child: its audit row, its row and token, and its session_closed unless its end already told it. */
  private drop(row: ToolChild, verb: "close" | "stop" = "close") {
    const record = this.ledger.audit(row, verb, null);
    if (!this.closedBy.has(row.terminal)) this.events.emit({ session: row.terminal, type: "session_closed" });
    this.ledger.children.delete(row.terminal); this.ledger.save(); this.runs.revoke(row.run);
    this.terminal.forget(row.terminal);
    for (const wake of this.wakes) wake();
    return answer("closed", { session: row.terminal, closed: true, receipt: receiptOf(record, "close", null, false, "confirmed") });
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
    return new LineStream(async (write, signal) => {
      // counted only while it runs: a caller that left before it began holds none of the run's streams
      this.streams.set(run.id, (this.streams.get(run.id) ?? 0) + 1);
      const { promise: ended, resolve: end } = Promise.withResolvers<void>();
      const wake = () => { if (!auth()) end(); };
      this.wakes.add(wake);
      let sent = after?.seq ?? 0, live = false;
      const queued: FapEvent[] = [];
      const deliver = (event: FapEvent) => {
        if (!auth()) { end(); return; }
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
          const rows = [...this.ledger.children.values()].filter(row => mine(row.terminal));
          const sessions = await Promise.all(rows.map(async row => {
            const state = await this.driverOf(row).state(row, false).catch(() => ({ state: "gone", turn: null }));
            const last = row.turns.at(-1);
            return { session: row.terminal, state, turn_id: last ? `${row.id}.${last.n}` : null };
          }));
          if (auth()) write(answer("missed", { epoch: this.events.epoch, seq: sent, sessions }));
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
    });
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
    if (!this.setting.harnesses.includes(kind)) return refuse("not_granted", "This harness was not enabled.");
    if (run.depth >= this.setting.depth) return refuse("depth_exceeded", "This run is at its depth limit.");
    const expired = () => run.started_by !== null && this.now() - (this.ledger.children.get(run.self)?.created ?? run.created_ms) >= HARNESS_LIMITS.child_minutes * 60_000;
    if (expired()) return refuse("time_limit", "This child no longer starts new work.");
    const used = typeof args.key === "string" ? this.runs.previousStart(run.id, args.key) : undefined;
    if (used) {
      const row = [...this.ledger.children.values()].find(r => r.starter === run.id && r.run === used);
      if (row && await this.driverOf(row).ready(row, signal)) {
        const initial = row.turns[0], child = this.driverOf(row);
        const sent = initial?.key === args.key && initial?.seq != null ? { accepted: true, turn_id: `${row.id}.${initial.n}`, key: args.key, duplicate: true } : null;
        return answer("session", { session: child.ref(row), state: await child.state(row, false), sent, ...(args.task && !sent ? { send_error: refuse("unavailable","No confirmed initial prompt receipt.").error } : {}) });
      }
      return refuse("unknown_session", "This key named a child that is no longer available.");
    }
    if (isRefusal(driver)) return driver;
    const cwd = typeof args.cwd === "string" ? args.cwd : (await coreConnection().call("terminal.get", { terminal: run.self })).cwd;
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return refuse("bad_request", "The folder does not exist.");
    const regranted = () => !allowed() || !this.setting.harnesses.includes(kind) || run.depth >= this.setting.depth ? refuse("not_granted", "The grant changed.")
      : expired() ? refuse("time_limit", "This child no longer starts new work.") : null;
    let key = this.runs.reserve(run.depth + 1);
    let opened = await driver.open({ run, kind, cwd, key, args, regranted });
    // a failed ACP start falls to the terminal wire when the caller named no wire (FAP design 9.1); /0 stays on ACP
    if (isRefusal(opened) && opened.error.code === "start_failed" && driver.wire === "acp" && args.wire === undefined && !legacy && this.terminal.opens(kind)) {
      driver = this.terminal;
      key = this.runs.reserve(run.depth + 1);
      opened = await driver.open({ run, kind, cwd, key, args, regranted });
    }
    if (isRefusal(opened)) return opened;
    const row = opened;
    const receipt = receiptOf(this.ledger.audit(row, legacy ? "start" : "open", null), "open", typeof args.key === "string" ? args.key : null, false, "confirmed");
    if (!allowed() || !this.setting.harnesses.includes(kind) || run.depth >= this.setting.depth) {
      key.cancel();
      // nothing may outlive a grant that changed while it started
      if (!(await driver.close(row, signal).catch(() => refuse("unavailable", "")))) { this.ledger.audit(row, legacy ? "stop" : "close", null); this.ledger.children.delete(row.terminal); this.ledger.save(); }
      return refuse("not_granted", "The grant changed while starting.");
    }
    key.bind({ self: row.terminal, depth: run.depth + 1, root: run.root, harness: kind, started_by: run.id });
    if (row.drive === "terminal") this.watchCore();
    this.events.emit({ session: row.terminal, type: "session_opened", state: await driver.state(row, false) });
    // the grant is read again before the first task goes: it may have changed while the state was read
    if (args.task && (!allowed() || !this.setting.harnesses.includes(kind))) {
      return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent: null, send_error: refuse("not_granted", "The grant changed while starting.").error, receipt });
    }
    const accepted: Record<string, unknown> | null = args.task ? await driver.send(row, args) as Record<string, unknown> : null;
    if (accepted?.kind === "refusal") return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent: null, send_error: accepted.error, receipt });
    const sent = accepted ? { accepted: true, turn_id: accepted.turn_id, key: accepted.key, duplicate: accepted.duplicate } : null;
    return answer("session", { session: driver.ref(row), state: await driver.state(row, false), sent, receipt });
  }
}
