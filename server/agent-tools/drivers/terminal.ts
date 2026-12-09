import { createHash, randomBytes } from "node:crypto";
import { HARNESS_LIMITS, answer, isRecord, refuse } from "../../../shared/harness-tool.ts";
import { meetsMinVersion, parseVersion } from "../../../shared/agent-catalog.ts";
import { MAX_FIRST_MESSAGE_CHARS, hasNoControlCharacters } from "../../../shared/launch-rules.ts";
import type { SessionRef, SessionState, TerminalWire } from "../../../shared/harness-contract.generated.ts";
import { modeHeld, terminalWire } from "../../../shared/agent-descriptions.ts";
import { childTier } from "../harnesses.ts";
import { HOOK_GRACE_MS, sendingToSidebar, type SidebarObserver } from "../sidebar-turn.ts";
import type { ConversationTurn } from "../../../shared/protocol.ts";
import type { Terminal } from "../../herdr-core/hc-api.generated.ts";
import { HcError } from "../../herdr-core/connection.ts";
import { SPACE_LABEL, TAB_LABEL, WORKSPACE_NAME_LABEL } from "../../herdr-core/snapshot.ts";
import { OWNER_LABEL, newLayoutId, newShellLabels } from "../../herdr-core/layout-ops.ts";
import { WORKTREE_LABEL, factsOf, realPath, repositoryOf, worktreeLabel, type Repository } from "../../herdr-core/worktrees.ts";
import { homedir } from "node:os";
import { relative, isAbsolute, sep } from "node:path";
import type { TurnEvent } from "../../approvals/hub.ts";
import { receiptOf, type Ledger, type ToolChild } from "../ledger.ts";
import { PANE_RUN, PEER_RUN, type RunStore } from "../runs.ts";
import { untrusted } from "../turns.ts";
import type { FapCore } from "./core.ts";
import type { FapEvents } from "../events.ts";
import type { Interrupted, Launch, Refusal, SessionDriver } from "./driver.ts";
import { schemaPrompt, strictProblem } from "../json-schema.ts";
import { contentOf, contentRefusal, MAX_CONTENT_BLOCK_BYTES } from "../fap-content.ts";
import { imageMention } from "../../../shared/attachments.ts";
import { PasteImageError, pastedImage, pastedImagePath, storePastedImage } from "../../paste.ts";
import { SESSION_ID } from "../../session-resume.ts";

/** The `place.workspace` a lead names for a new workspace of the child's own (FAP design 11.6). */
export const NEW_WORKSPACE = "new";
/** The label a FAP terminal session carries: its uid. The ledger, not the label, says whose it is. */
export const FAP_LABEL = "ovis.fap";
/** the child's own run, which RunStore.reconcile finds again after a restart */
export const FAP_RUN_LABEL = "ovis.fap-run";
/**
 * The terminal wire of `kind` from its description file (shared/agents), where an agent caller may have it: its
 * ordinary mode pinned by its launch, told by its hook, or absent (FAP open decision 4); null for any other agent.
 */
/**
 * The input rules for a person's pane a device drives (FAP design 5.1): the agent's own where it has a terminal wire,
 * else plain ones. A person may type the agent's commands, so no prefix is refused for them.
 */
function personWire(kind: string): TerminalWire {
  const wire = terminalWire(kind);
  return { wire: "terminal", launch: wire?.launch ?? { binary: kind, mode_args: [] }, mode: {}, transcript: wire?.transcript ?? null, turn_end: wire?.turn_end ?? ["terminal"],
    input: { refuse_prefixes: [], max_chars: wire?.input.max_chars ?? MAX_FIRST_MESSAGE_CHARS, box: wire?.input.box ?? (kind === "claude" ? "claude" : "agent"), ...(wire?.input.multiline && { multiline: wire.input.multiline }) },
    interrupt: { only_when: "working" }, tested: wire?.tested ?? { agent: { from: "0.0.0", below: "0.0.0" } } };
}
/**
 * The checks that are an agent caller's alone: a person is the one who takes over, and their mode is their own. A
 * person's Stop is for whatever hc says runs, not only a turn kept here (one typed in the terminal, or before a restart).
 */
/** the mode a child's hook must tell: the one its preset's launch pinned, else the agent's ordinary one */
const pinnedMode = (agent: TerminalWire, row: ToolChild) => row.preset ? agent.launch.preset_args?.[row.preset]?.pinned : agent.mode.pinned;
const PERSON_SKIPS = new Set(["taken_over", "command_prefix", "time_limit", "mode_changed", "mode_unknown", "no_turn"]);
/** the panes a device drives that are kept at once, and the turns kept of each: the oldest go first */
const ADOPTED_PANES = 64, ADOPTED_TURNS = 16;
function wireOf(kind: string): TerminalWire | null {
  const wire = terminalWire(kind);
  return wire && modeHeld(wire) ? wire : null;
}
/** how long an opened TUI has to report its first status before the open fails */
const READY_MS = 45_000;
/** how long the hook's end waits for a second source (hc or the transcript) before it stands alone, as weak */
const CONFIRM_MS = 3_000;
/** how long a result whose end is known waits, in real time, for the transcript to hold the answer */
const ANSWER_GRACE_MS = 4_000;
const TICK_MS = 300;

export interface TerminalApprovals {
  launchArgs(kind: string, paneId: string, args: readonly string[] | undefined, version: string | null, cwd: string | null): string[] | undefined;
  rebind(from: string, to: string): void;
  held(paneId: string): readonly unknown[];
  toldMode(paneId: string): { mode: string; session: string } | null;
  toldSession(paneId: string, kind?: string): { session: string } | null;
  /** the mode a preset's launch pinned: a prompt the hook tells in another is refused before it runs */
  pinMode?(paneId: string, mode: string): void;
}
/** A TUI's own server Ovis starts beside it (the Codex app server, server/approvals/codex.ts): the terminal wire's `sdk` source. */
export interface AgentServer {
  /** the launcher a pane runs for this launch, written for the provisional `pane`, or null where this launch runs as before */
  launch(pane: string, args: readonly string[], version: string | null): string | null;
  rebind(from: string, to: string): void;
  forget(pane: string): void;
  /** whether Ovis is connected to the server in `pane` now */
  serving(pane: string): boolean;
  /** how the last turn of the pane's thread ended, as the server said: answered, failed, or not known */
  lastEnd(pane: string): "answered" | "failed" | null;
  /** `input` as a new turn of the pane's own thread: the turn it became, the turn running instead, or nothing sent */
  /** `outputSchema`: a FAP json_schema the server holds this turn's final message to */
  startTurn(pane: string, input: string, clientId: string, mayWrite: () => boolean, outputSchema?: Record<string, unknown>): Promise<"unsent" | "unknown" | { turn: "started" | "running"; over: Promise<boolean> }>;
}
/**
 * What the terminal wire saw of one child, one entry per fact as it came (`at`, epoch ms): what herdr-core said of its
 * terminal, the hook's turns, the transcript's turns, the agent server's turn ends. Recorded into a fixture per agent
 * version, it is what drivers/contract.test.ts replays (FAP design 8, "How tiers stay honest").
 */
export type TraceEntry = { readonly at: number; readonly pane: string } & (
  | { readonly kind: "hc"; readonly terminal: Pick<Terminal, "reported" | "status" | "turn" | "finished_ms"> | null }
  | { readonly kind: "sent"; readonly result: { turn: number; started?: boolean | null } }
  | { readonly kind: "hook"; readonly turn: TurnEvent }
  | { readonly kind: "conversation"; readonly turns: readonly ConversationTurn[] }
  | { readonly kind: "sdk"; readonly told: boolean }
);
/** The options with every source the driver reads wrapped so that what it gives is told to `trace` too. */
function traced(options: TerminalDriverOptions, trace: (entry: TraceEntry) => void): TerminalDriverOptions {
  const core = options.core, codex = options.servers?.codex;
  type Fact = TraceEntry extends infer E ? E extends TraceEntry ? Omit<E, "at"> : never : never;
  const note = (entry: Fact) => trace({ ...entry, at: Date.now() } as TraceEntry);
  return {
    ...options,
    core: { ...core,
      get: async pane => { const t = await core.get(pane); note({ pane, kind: "hc", terminal: t && { reported: t.reported, status: t.status, turn: t.turn, finished_ms: t.finished_ms } }); return t; },
      send: async (pane, text, only) => { const result = await core.send(pane, text, only); note({ pane, kind: "sent", result: { turn: result.turn, started: result.started ?? null } }); return result; },
      events: core.events.bind(core), run: core.run.bind(core), interrupt: core.interrupt.bind(core), kill: core.kill.bind(core) },
    conversation: async pane => { const turns = await options.conversation(pane); note({ pane, kind: "conversation", turns }); return turns; },
    ...(codex && { servers: { codex: { ...codex, startTurn: async (pane, input, id, may, schema) => {
      const served = await codex.startTurn(pane, input, id, may, schema);
      if (typeof served === "object") void served.over.then(told => note({ pane, kind: "sdk", told }));
      return served;
    } } } }),
  };
}
interface TerminalDriverOptions {
  readonly core: FapCore;
  readonly ledger: Ledger;
  readonly runs: RunStore;
  readonly now: () => number;
  readonly address: string;
  readonly which: (binary: string) => string | null;
  readonly version: (executable: string, launch: { cwd: string; env: Record<string, string> }) => Promise<string | null>;
  readonly approvals: TerminalApprovals | null;
  /** the transcript turns Ovis's reader gives for a pane, newest last */
  readonly conversation: (paneId: string) => Promise<readonly ConversationTurn[]>;
  readonly answerGraceMs?: number;
  /** how long after a self-started turn's rest it is looked at again, when no hook end came (tests give their own) */
  readonly restCheckMs?: number;
  readonly events?: FapEvents;
  readonly sidebar?: SidebarObserver;
  readonly servers?: { readonly codex?: AgentServer };
  /** records what the driver sees (TraceEntry), for a fixture */
  readonly trace?: (entry: TraceEntry) => void;
  /**
   * Readies the TUI's input box before a send (server/core/composer.ts freeClaudeBox): `sent` is the task our own interrupt
   * just cancelled, which Claude puts back and which may then be cleared; any other text there throws. Tests give their own.
   */
  readonly freeInput?: (paneId: string, kind: string, sent: string | null, mayType: () => boolean) => Promise<void>;
  /**
   * Another machine of this PC's herdr-core (`hc machine add`), with no Ovis of its own: its children run there through
   * hc (`on`), with no hook (this PC's hook socket is not there) and no transcript reader (its files are not here), so
   * hc's status and turn reports and the screen are all there is to go by (FAP design 8, tier C). `id`: the PC's id in
   * Ovis, `hc`: herdr-core's own id for it.
   */
  readonly machine?: { readonly id: string; readonly hc: string };
  /** the git repository a folder is in (worktrees.ts); tests give their own */
  readonly repository?: (folder: string) => Promise<Repository>;
  /** the home folder a write-mode child may not be given, nor any folder above it; tests give their own */
  readonly home?: string;
  /** the guards a send and an interrupt pass; tests take one out at a time to show each one is needed */
  readonly guards?: { readonly send?: readonly Guard<SendCheck>[]; readonly interrupt?: readonly Guard<InterruptCheck>[] };
}
/** how long hc watches for the turn to stop after it pressed the interrupt key */
const INTERRUPT_S = 10;
const textOf = (turn: ConversationTurn) => turn.parts.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n\n");
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(done => {
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); done(); }, { once: true });
});

interface SendCheck {
  readonly row: ToolChild; readonly task: string; readonly agent: TerminalWire; readonly t: Terminal | null;
  /** the caller's own text, before any line a schema adds: a key's retry is the same task whichever way it goes */
  readonly given?: string;
  readonly contentHash?: string;
  readonly last: ToolChild["turns"][number] | undefined; readonly duplicate: ToolChild["turns"][number] | undefined; readonly now: number;
  readonly approvals: TerminalApprovals | null; readonly settled: () => boolean | Promise<boolean>;
  /** empties the TUI's input box of the task our own interrupt put back, or refuses over any other text there */
  readonly freeInput: () => Promise<Refusal | null>;
  /** the send goes as data through the agent's own server, which checks the thread is at rest itself */
  readonly sdk: boolean;
  /** the task may hold line breaks: the agent takes a bracketed paste, at a version it was recorded on (design 11.3) */
  readonly multiline: boolean;
}
interface InterruptCheck {
  readonly row: ToolChild; readonly t: Terminal; readonly last: ToolChild["turns"][number] | undefined; readonly turn_id: string | null;
  readonly approvals: TerminalApprovals | null; readonly settled: () => boolean | Promise<boolean>;
}
export interface Guard<C> { readonly id: string; readonly stage?: "before" | "after"; check(c: C): Refusal | Interrupted | null | Promise<Refusal | Interrupted | null> }
/**
 * The child's program is gone from its terminal: it finished, or hc kept the terminal, lost the program (`pid: null` until
 * it starts another) and started a shell there under another pid (a lost holder or a death by signal, `keep`).
 */
const programGone = (t: Terminal, row: Pick<ToolChild, "pid">): boolean => t.finished_ms != null || (row.pid !== undefined && t.pid !== undefined && t.pid !== row.pid);
const waitsOnPerson = (t: Terminal | null, approvals: TerminalApprovals | null, row: ToolChild) => t?.status?.state === "blocked" || (approvals?.held(row.terminal).length ?? 0) > 0;
/**
 * Every check a send passes before anything is typed (FAP design 3.4), in order; `before` the idempotency key is looked
 * up, `after` it. One named guard each, so that removing any one turns its test red (drivers/terminal.test.ts).
 */
export const SEND_GUARDS: readonly Guard<SendCheck>[] = [
  { id: "taken_over", stage: "before", check: c => c.row.held ? refuse("taken_over", "A person holds this session.") : null },
  { id: "ended", stage: "before", check: c => !c.t || programGone(c.t, c.row) ? refuse("unknown_session", "The child has ended.") : null },
  { id: "waiting_human", stage: "before", check: c => waitsOnPerson(c.t, c.approvals, c.row) ? refuse("waiting_human", "A person must answer the child first.") : null },
  // what the TUI would read as its own command, or as more than one message, is never typed
  { id: "command_prefix", stage: "before", check: c => c.task.split("\n").some(line => c.agent.input.refuse_prefixes.some(p => line.trimStart().startsWith(p)))
    ? refuse("bad_request", "A task, or any line of it, may not begin with one of the agent's command characters.") : null },
  // several lines only where the agent's tested versions turn bracketed paste on, so hc pastes them as one message
  // (FAP design 3.4 step 4); a line break there is LF, and every other control character is refused everywhere
  { id: "one_line", stage: "before", check: c => { const body = c.multiline ? c.task.replaceAll("\n", " ") : c.task;
    return !hasNoControlCharacters(body) || /[\r\n]/.test(body) || c.task.length > Math.min(MAX_FIRST_MESSAGE_CHARS, c.agent.input.max_chars)
      ? refuse("bad_request", (c.multiline ? "A task for this agent is at most 20000 characters with no control characters but line breaks."
        : "A terminal task is one line of at most 20000 characters with no control characters.") + (c.given !== undefined && c.given !== c.task ? " The thread's json_schema line counts toward it." : "")) : null; } },
  { id: "key_reused", stage: "before", check: c => {
    const saved = c.duplicate?.term;
    if (!saved) return null;
    const same = saved.content_hash !== undefined || c.contentHash !== undefined ? saved.content_hash === c.contentHash
      : [c.task, c.given, c.given !== undefined && c.row.schema ? schemaPrompt(c.given, c.row.schema) : undefined].includes(saved.text);
    return same ? null : refuse("bad_request", "This key was used for another task.");
  } },
  { id: "time_limit", stage: "after", check: c => c.now - c.row.created >= childLimitMs(c.row) ? refuse("time_limit", "This child no longer takes new work.") : null },
  { id: "turn_running", stage: "after", check: async c => c.last && c.last.end === null && !(await c.settled()) ? refuse("busy", "The child's turn is still running.") : null },
  { id: "not_at_prompt", stage: "after", check: c => !c.sdk && c.t?.status?.state !== "idle" && c.t?.status?.state !== "done" ? refuse("busy", "The child is not at its prompt.") : null },
  { id: "mode_changed", stage: "after", check: c => { const told = c.agent.mode.told_by ? c.approvals?.toldMode(c.row.terminal) : null; return told && told.mode !== pinnedMode(c.agent, c.row) ? refuse("not_granted", "Child permission mode changed.") : null; } },
  // a hook tells the mode with every prompt; once one began, a mode no hook tells (the hub restarted) is not a known one
  { id: "mode_unknown", stage: "after", check: c => c.agent.mode.told_by && c.approvals && !c.approvals.toldMode(c.row.terminal) && c.row.turns.some(x => x.term?.began != null)
    ? refuse("not_granted", "The child's permission mode can no longer be confirmed.") : null },
  // last: Claude puts an interrupted task back into its input box, and anything left there would join what is typed next
  { id: "input_draft", stage: "after", check: c => c.freeInput() },
];
/** How long a child takes new work: a lead's child for hours (FAP design 11.2; the hub refuses it once Lead agents is off). */
export const childLimitMs = (row: Pick<ToolChild, "lead"> | undefined): number => row?.lead ? HARNESS_LIMITS.lead_child_hours * 3_600_000 : HARNESS_LIMITS.child_minutes * 60_000;
/** Every check an interrupt passes before hc presses a key (FAP design 4.3), in order, named as SEND_GUARDS are. */
export const INTERRUPT_GUARDS: readonly Guard<InterruptCheck>[] = [
  { id: "taken_over", check: c => c.row.held ? refuse("taken_over", "A person holds this session.") : null },
  { id: "waiting_human", check: c => waitsOnPerson(c.t, c.approvals, c.row) ? refuse("waiting_human", "A person must answer the child first.") : null },
  { id: "no_turn", check: async c => !c.last || c.last.end !== null || c.last.seq === null || !c.last.term || await c.settled() ? { outcome: "already_ended", turn_id: c.turn_id } : null },
  { id: "no_status", check: c => !c.t.reported || !c.t.status ? refuse("unsupported", "This agent reports no status, so no key is known to stop it safely: open its terminal.") : null },
  { id: "not_working", check: c => c.t.status?.state !== "working" ? { outcome: "already_ended", turn_id: c.turn_id } : null },
];

/**
 * The terminal wire (FAP design section 3): the agent's real TUI in an hc terminal, driven through hc's own input path.
 * A turn ends on facts only, ranked: the agent's hook for our prompt, its transcript entry, hc's OSC 7501 status. The
 * screen is never read for a turn's end.
 */
export class TerminalDriver implements SessionDriver {
  readonly wire = "terminal" as const;
  content(kind: string): readonly string[] {
    return !this.options.machine && kind === "claude" ? ["image"] : [];
  }
  private multiline(kind: string, version: string | undefined): boolean {
    const window = terminalWire(kind)?.tested.multiline;
    return terminalWire(kind)?.input.multiline === "bracketed" && version !== undefined && window !== undefined
      && meetsMinVersion(version, window.from) && !meetsMinVersion(version, window.below);
  }
  private readonly told = new Map<string, string>();
  /** self-started turns at rest whose end the hook has not told, with a look again pending */
  private readonly restChecks = new WeakSet<ToolChild["turns"][number]>();
  private readonly options: TerminalDriverOptions;
  constructor(options: TerminalDriverOptions) { this.options = options.trace ? traced(options, options.trace) : options; }
  opens(kind: string): boolean { const wire = wireOf(kind); return wire !== null && this.options.which(wire.launch.binary) !== null; }

  /**
   * A person's pane a device drives through FAP (design 5.1): the turns its sends start are kept here, in memory, never
   * in the agents' ledger, so the pane stays the person's and no agent can reach it through the row.
   */
  private readonly adopted = new Map<string, ToolChild>();
  adopt(pane: string, harness: string): ToolChild {
    const known = this.adopted.get(pane);
    if (known && known.harness === harness) {
      if (known.turns.length > ADOPTED_TURNS) known.turns.splice(0, known.turns.length - ADOPTED_TURNS);
      return known;
    }
    this.adopted.delete(pane);
    if (this.adopted.size >= ADOPTED_PANES) this.adopted.delete(this.adopted.keys().next().value!);
    const row: ToolChild = { run: "", parent: pane, starter: "", harness, created: this.options.now(), drive: "terminal", principal: "device",
      id: randomBytes(8).toString("hex"), terminal: pane, held: false, turns: [] };
    this.adopted.set(pane, row);
    return row;
  }
  adoptedRow(pane: string): ToolChild | undefined { return this.adopted.get(pane); }
  /**
   * A task the chat typed itself, with all its own checks (core/pending.ts), recorded as a turn of the pane's person row
   * so that it has a turn id, an end and a receipt like a FAP send (design 2.5, step 3). `at` is when the chat began
   * typing it, before the agent could write it down. Written at once, as the chat's answer goes, so turns keep the order
   * they were typed in; hc's turn count is read after, so a turn that already ended by then ends on its hook (`settle`).
   */
  typedByPerson(row: ToolChild, by: string, text: string, at: number): { turn_id: string; receipt: object } {
    const last = row.turns.at(-1);
    // a turn of this row still open is over once the person sent the next: what it said is no longer asked
    if (last && last.end === null && last.term) this.ended(row, last, "unknown", "terminal", false);
    const n = (last?.n ?? 0) + 1;
    const turn: ToolChild["turns"][number] = { key: null, n, seq: 0, end: null, term: { base: Number.MAX_SAFE_INTEGER, at, text, began: null, hook: null, ended_at: null } };
    row.turns.push(turn); this.options.ledger.save();
    const record = this.options.ledger.audit({ ...row, starter: by }, "send", n);
    sendingToSidebar(this.options.sidebar, row)?.();
    void this.options.core.get(row.terminal).then(t => {
      turn.seq = t?.turn ?? 0; turn.term!.base = t?.turn ?? 0;
      if (t?.status?.state === "working" && turn.end === null) this.started(row, turn);
    }, () => { turn.term!.base = 0; });
    return { turn_id: `${row.id}.${n}`, receipt: receiptOf(record, "send", null, false, "typed") };
  }
  adoptedRows(): ToolChild[] { return [...this.adopted.values()]; }
  release(pane: string): void { this.adopted.delete(pane); }

  /** A turn the agent's hook told of, for the terminal it runs in. */
  hookTurn(paneId: string, turn: TurnEvent): void {
    this.options.trace?.({ at: Date.now(), pane: paneId, kind: "hook", turn });
    // a device's turn on an agent's child it took over is kept beside the agent's row: the hook is for the open one
    const row = [this.adopted.get(paneId), this.options.ledger.children.get(paneId)].find(candidate => candidate?.drive === "terminal" && candidate.turns.at(-1)?.end === null);
    const open = row?.turns.at(-1);
    const term = open?.term;
    // the row is written before anything is typed, and Claude may tell of the prompt before hc answers the send
    if (!row || !open || !term || open.end !== null) { if (turn.turn === "began") this.selfStarted(paneId, turn); return; }
    // what the chat typed is written once its typing is done, after the agent may have told of the prompt: the end that
    // comes then is that prompt's (the chat types into an agent at rest)
    const typedFirst = row.principal === "device" && term.began === null;
    if (turn.turn === "began") { if (term.began === null && term.hook === null) term.began = turn.prompt ?? ""; }
    else if (typedFirst || (term.began !== null && (term.began === "" || turn.prompt === null || turn.prompt === term.began))) { term.hook = turn.failed ? "failed" : "ended"; term.hook_at = this.options.now(); }
    else return;
    this.options.ledger.save();
    // hc may have told the rest before the hook told the end (OmO's agent_end comes 10-20 ms after its idle report):
    // looked at now, or the end waits for hc's next report, which a quiet session may not give for minutes
    if (turn.turn === "ended") void this.observe(row).catch(() => undefined);
  }

  /**
   * A turn the agent's hook told began while none of this child's is open: one it began by itself (woken by its own
   * background work, a monitor or a schedule), or one typed into its terminal outside Ovis. It is kept as a turn of the
   * child's, with its own turn id and events, so that a parent sees it run and nothing is sent into it.
   */
  private selfStarted(paneId: string, turn: TurnEvent): void {
    const row = this.options.ledger.children.get(paneId);
    if (row?.drive !== "terminal" || row.held || !row.hooked || row.turns.at(-1)?.end === null) return;
    const self: ToolChild["turns"][number] = { key: null, n: (row.turns.at(-1)?.n ?? 0) + 1, seq: 0, end: null,
      term: { base: 0, at: this.options.now(), text: "", began: turn.prompt ?? "", hook: null, ended_at: null, self: true } };
    row.turns.push(self); this.options.ledger.save();
    this.started(row, self);
  }

  /**
   * A person typed into a child's terminal through Ovis: a person wins, so from then on the parent's sends and interrupts are
   * refused (`taken_over`) and the child is the person's, until it is closed. True: this call took it.
   */
  personTyped(paneId: string): boolean {
    const row = this.options.ledger.children.get(paneId);
    if (row?.drive !== "terminal" || row.held) return false;
    row.held = true; this.options.ledger.save();
    return true;
  }

  /** Something hc reported about a child's terminal: tells a changed state and ends a turn the facts now end. */
  async observe(row: ToolChild): Promise<void> {
    const state = await this.state(row);
    const open = row.turns.at(-1);
    if (state.state === "working" && open && open.end === null && open.seq !== null) this.started(row, open);
    const word = JSON.stringify({ state: state.state, turn: state.turn, on: state.on });
    if (this.told.get(row.terminal) === word) return;
    this.told.set(row.terminal, word);
    this.options.events?.emit({ session: row.terminal, type: "state", state });
    // the agent's program ended by itself: the session is over, as a close would end it
    if (state.state === "gone") this.options.events?.emit({ session: row.terminal, type: "session_closed" });
  }

  private async freeInput(row: ToolChild, last: ToolChild["turns"][number] | undefined): Promise<Refusal | null> {
    if (!this.options.freeInput) return null;
    try { await this.options.freeInput(row.terminal, row.harness, last?.end === "cancelled" ? last.term?.text ?? null : null, () => !row.held); return null; }
    catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (code === "taken_over" || code === "input_draft") return refuse("taken_over", "The agent's input box holds text a person typed: it is theirs until they send or clear it.");
      if (code === "rewind_dialog_open" || code === "agent_blocked") return refuse("waiting_human", "A person must answer the child first.");
      return refuse("unavailable", "The agent's input box could not be read. Read the child before sending again.");
    }
  }

  /** The turn_started event, once per turn. */
  private started(row: ToolChild, turn: ToolChild["turns"][number]): void {
    if (!turn.term || turn.term.told_start) return;
    turn.term.told_start = true; this.options.ledger.save();
    this.options.events?.emit({ session: row.terminal, type: "turn_started", turn_id: `${row.id}.${turn.n}` });
  }
  /** Drops what was told of a session that closed. */
  forget(session: string): void { this.told.delete(session); }

  private server(row: ToolChild): AgentServer | null {
    return row.sdk && terminalWire(row.harness)?.sdk === "codex-server" ? this.options.servers?.codex ?? null : null;
  }

  /** Writes a turn's end once, with its audit row and event. */
  private ended(row: ToolChild, turn: ToolChild["turns"][number], stop: string, from: "sdk" | "hook" | "terminal", strong: boolean): void {
    const term = turn.term!;
    turn.end = stop; term.end_from = from; term.turn_end = strong ? "strong" : "weak";
    this.options.ledger.save();
    this.options.ledger.audit(row, "turn", turn.n, stop);
    this.options.sidebar?.ended(row.terminal, `${row.id}.${turn.n}`);
    this.options.events?.emit({ session: row.terminal, type: "turn_ended", turn_id: `${row.id}.${turn.n}`, stop_reason: stop, end_from: from, turn_end: term.turn_end });
  }

  async open({ run, kind, cwd, key, args, regranted, lead = false, browser }: Launch): Promise<ToolChild | Refusal> {
    const wire = wireOf(kind);
    const executable = wire ? this.options.which(wire.launch.binary) : null;
    if (!wire || !executable) return refuse("unsupported", "This agent cannot be opened in a terminal for an agent here.");
    const { machine } = this.options;
    const resume = typeof args.resume_session === "string" ? args.resume_session : null;
    const fork = typeof args.fork_session === "string" ? args.fork_session : null;
    const session = resume ?? fork;
    const sessionArgs = resume ? wire.launch.resume_args : wire.launch.fork_args;
    if (session !== null && (!SESSION_ID.test(session) || !sessionArgs || (resume !== null && (fork !== null || machine)))) {
      key.cancel(); return refuse("unsupported", "This terminal launch cannot continue that session as asked.");
    }
    // the FAP preset full-access is the write mode, so a caller that names it never gets the ordinary mode instead
    const write = args.mode === "write" || args.permission_preset === "full-access";
    // a FAP preset the agent's own mode can hold (accept-edits, auto), pinned by its launch like the write mode
    const presetName = args.permission_preset === "accept-edits" || args.permission_preset === "auto" ? args.permission_preset : null;
    // one launch mode: the write mode and another preset at once would pin one and report the other
    if (args.mode === "write" && args.permission_preset !== undefined && args.permission_preset !== "full-access") { key.cancel(); return refuse("bad_request", "mode write is the preset full-access: name one of them."); }
    const preset = presetName ? wire.launch.preset_args?.[presetName] : undefined;
    if (presetName && !preset) { key.cancel(); return refuse("unsupported", `This agent has no ${presetName} mode Ovis can pin.`); }
    if ((write || preset || args.env !== undefined || isRecord(args.place) && args.place.workspace === NEW_WORKSPACE) && (!lead || machine)) {
      key.cancel(); return refuse("not_granted", "Only a lead agent opens a child that edits, takes variables, a new workspace or a preset wider than read-only: Lead agents is off in Ovis.");
    }
    // a pin of the mode that edits and runs commands, only where the agent's own arguments pin it (no hook to tell it)
    if (write && (!wire.launch.write_args || wire.mode.told_by)) { key.cancel(); return refuse("unsupported", "This agent has no mode that edits which Ovis can pin."); }
    const checkout = write || isRecord(args.place) && args.place.workspace === NEW_WORKSPACE ? await this.worktreeOf(cwd, write) : null;
    if (checkout && !("labels" in checkout)) { key.cancel(); return checkout; }
    // a run of another PC has no terminal here, and a child on another machine none of its parent's there
    const parent = run.self && !machine ? await this.options.core.get(run.self) : null;
    const placed = await this.place(args.place, parent, lead, checkout?.labels ?? {});
    if ("error" in placed) { key.cancel(); return placed; }
    // a child on another machine cannot reach this PC's agent tools; Ovis's own variables come last, so none is replaced
    const env: Record<string, string> = machine ? {} : { ...(isRecord(args.env) ? args.env as Record<string, string> : {}), ...browser?.env, OVIS_AGENT_SOCKET: this.options.address, OVIS_AGENT_TOKEN_FILE: key.tokenFile };
    const output = await this.options.version(executable, { cwd, env });
    const changed = regranted();
    if (changed) { key.cancel(); return changed; }
    const version = output === null ? undefined : parseVersion(output, "reported") ?? undefined;
    const content = contentOf(args);
    if (content && !this.multiline(kind, version) && /[\r\n]/.test(content.text)) {
      key.cancel();
      return refuse("unsupported", "This terminal cannot safely send a message with several lines.", "multiline_unsupported");
    }
    const uid = randomBytes(8).toString("hex");
    const pending = `fap-${uid}`;
    const modeArgs = write ? wire.launch.write_args! : preset ? preset.args : wire.launch.mode_args;
    const continuation = session === null ? [] : sessionArgs?.map(arg => arg === "{session}" ? session : arg) ?? [];
    const withHook = wire.approvals?.hook ? this.options.approvals?.launchArgs(kind, pending, [...modeArgs], version ?? null, cwd) : undefined;
    const hooked = withHook !== undefined && withHook.length > modeArgs.length;
    // its hook tells no mode before the first prompt: the hub refuses that prompt, and every later one, in another mode
    if (hooked && preset) this.options.approvals?.pinMode?.(pending, preset.pinned);
    // a pin is measured on an agent that says what version it is: a program that does not cannot be held to it
    if (version === undefined) { key.cancel(); return refuse("unsupported", "This program did not tell its version, so its permission mode cannot be held."); }
    // a mode only the hook tells cannot be known without it: this version, or this launch, takes no hook
    if (!hooked && wire.mode.pinned === undefined && wire.mode.none !== true) { key.cancel(); return refuse("unsupported", "This version of the agent takes no hook to tell its permission mode, so it cannot be a child here."); }
    // on the agent's own server where this version runs on one (rank a), else the TUI alone
    // A resumed Codex needs the CLI's resume subcommand, not the ordinary app-server launcher.
    const program = !resume && wire.launch.via === "codex-server" ? this.options.servers?.codex?.launch(pending, modeArgs, version ?? null) ?? null : null;
    if (program && fork !== null) { this.options.servers?.codex?.forget(pending); key.cancel(); return refuse("unsupported", "This agent cannot go on in a copy of that session."); }
    const argv = program ? [program] : [executable, ...(withHook ?? modeArgs), ...continuation];
    let terminal: Terminal;
    try {
      // no_notify: hc would otherwise type a note into the parent agent when this child ends
      // a lead's child outlives its lead's program: hc ends a child with its parent by default (FAP design 11.5)
      // keep: a lost holder (an OOM killer) or a death by signal brings the pane back as a shell in place instead of closing it
      terminal = await this.options.core.run({ argv, cwd: cwd || null, env, ...(parent ? { parent: run.self } : { no_parent: true }), ...(lead && parent && { outlive_parent: true }), ...(machine && { on: machine.hc }), no_notify: true, keep: true,
        labels: { ...placed.labels, [FAP_LABEL]: uid, [FAP_RUN_LABEL]: key.id, [OWNER_LABEL]: "agent" } });
    } catch {
      if (program) this.options.servers?.codex?.forget(pending);
      key.cancel(); return refuse("start_failed", "herdr-core did not start the agent.");
    }
    this.options.approvals?.rebind(pending, terminal.address);
    if (program) this.options.servers?.codex?.rebind(pending, terminal.address);
    const row: ToolChild = { run: key.id, parent: run.self, starter: run.id, harness: kind, ...(version && { version }), created: this.options.now(), drive: "terminal",
      principal: run.harness === PANE_RUN ? "pane" : run.harness === PEER_RUN ? "pc" : "agent", id: uid, terminal: terminal.address, held: false, turns: [], place: placed.ref, hooked, ...(program && { sdk: true }), ...(typeof terminal.pid === "number" && { pid: terminal.pid }),
      ...(machine && { machine: machine.id }), ...(lead && { lead: true }), ...(write ? { mode: "write" as const } : presetName && { preset: presetName }), ...(isRecord(args.json_schema) && { schema: args.json_schema }),
      cwd, ...(resume && { resumedSession: resume }) };
    if (typeof args.key === "string") {
      // a run that ended while hc started its child (agent tools turned off) keeps nothing running for it
      try { this.options.runs.rememberStart(run.id, args.key, key.id); }
      catch {
        await this.options.core.kill(terminal.address).catch(() => undefined);
        key.cancel(); return refuse("start_failed", "This run ended before its start was recorded.");
      }
    }
    this.options.ledger.children.set(row.terminal, row); this.options.ledger.save();
    const deadline = this.options.now() + READY_MS;
    try {
      for (;;) {
        const now = await this.options.core.get(terminal.address);
        if (!now || programGone(now, row)) break;
        if (now.reported && now.status && now.status.state !== "working") return row;
        if (row.sdk && this.server(row)?.serving(terminal.address)) return row;
        if (this.options.now() > deadline) break;
        await Bun.sleep(TICK_MS);
      }
    } catch { /* hc did not answer while the TUI came up: the open fails and what it made goes, as below */ }
    await this.options.core.kill(terminal.address).catch(() => undefined);
    this.options.ledger.children.delete(row.terminal); this.options.ledger.save();
    key.cancel(); this.options.runs.forgetFailedStart(run.id, key.id);
    return refuse("start_failed", "The agent did not come up at its prompt.");
  }

  /**
   * The folder a lead's child works in, as its repository's checkout: a write-mode child's folder must be a git work
   * tree that is not the home folder or above it, since the mode's "workspace" is that folder (FAP design 11.9).
   */
  private async worktreeOf(cwd: string, write: boolean): Promise<{ labels: Record<string, string> } | Refusal> {
    const repository = await (this.options.repository ?? repositoryOf)(cwd).catch(() => null);
    const home = realPath(this.options.home ?? homedir());
    const holdsHome = (folder: string) => { const up = relative(realPath(folder), home); return up === "" || up !== ".." && !up.startsWith(`..${sep}`) && !isAbsolute(up); };
    if (write && (!repository || holdsHome(cwd) || holdsHome(repository.checkout))) return refuse("bad_request", "A child that edits works in a git checkout, never in the home folder or above it: name its checkout as cwd.");
    if (!repository) return { labels: {} };
    const own = repository.checkout === repository.repo_root ? repository.repo_key : repository.git_dir;
    return { labels: { [WORKTREE_LABEL]: worktreeLabel(factsOf(repository, repository.checkout), own) } };
  }

  /**
   * Where the child shows (FAP design 1.3). An agent caller places only inside its own workspace (open decision 11); a
   * lead also in a new workspace of its own (design 11.6), and its child carries its place as labels, so it stays put
   * when the lead's pane goes.
   */
  private async place(asked: unknown, parent: Terminal | null, lead: boolean, checkout: Record<string, string>): Promise<{ labels: Record<string, string>; ref: SessionRef["place"] } | Refusal> {
    const labels = parent?.labels ?? {};
    const space = labels[SPACE_LABEL], tab = labels[TAB_LABEL];
    const own = space && tab ? { workspace_id: space, tab_id: tab } : null;
    if (lead && isRecord(asked) && asked.workspace === NEW_WORKSPACE) {
      const fresh = { space: newLayoutId(), tab: newLayoutId() };
      const name = typeof asked.name === "string" ? asked.name : undefined;
      return { labels: { ...newShellLabels({ kind: "workspace", ...fresh, ...(name && { name }) }), ...checkout }, ref: { workspace_id: fresh.space, tab_id: fresh.tab } };
    }
    if (asked === undefined || isRecord(asked) && asked.in === "parent") {
      if (!lead || !own) return { labels: {}, ref: own };
      return { labels: { [SPACE_LABEL]: own.workspace_id, [TAB_LABEL]: own.tab_id, ...(labels[WORKSPACE_NAME_LABEL] ? { [WORKSPACE_NAME_LABEL]: labels[WORKSPACE_NAME_LABEL] } : {}) }, ref: own };
    }
    if (!isRecord(asked) || asked.in === "other") return refuse("not_granted", "An agent places a child only inside its own workspace.");
    if (!space || asked.workspace !== space) return refuse("not_granted", "An agent places a child only inside its own workspace.");
    const name = typeof asked.name === "string" ? asked.name : undefined;
    if (typeof asked.tab === "string") {
      if (asked.tab !== tab) return refuse("bad_request", "Only the caller's own tab or a new tab can take the child.");
      return { labels: { [SPACE_LABEL]: space, [TAB_LABEL]: tab, ...(labels[WORKSPACE_NAME_LABEL] ? { [WORKSPACE_NAME_LABEL]: labels[WORKSPACE_NAME_LABEL] } : {}) }, ref: own };
    }
    const fresh = newLayoutId();
    const worktree: Record<string, string> = labels[WORKTREE_LABEL] ? { [WORKTREE_LABEL]: labels[WORKTREE_LABEL] } : {};
    return { labels: newShellLabels({ kind: "tab", space, tab: fresh, workspaceName: labels[WORKSPACE_NAME_LABEL] ?? "", worktree, ...(name && { name }) }), ref: { workspace_id: space, tab_id: fresh } };
  }

  async ready(row: ToolChild): Promise<boolean> {
    const t = await this.options.core.get(row.terminal);
    return !!t && !programGone(t, row) && (row.principal === "device" || t.labels[FAP_LABEL] === row.id);
  }
  ref(row: ToolChild): SessionRef {
    return { address: row.terminal, uid: row.id, drive: "terminal", tier: row.machine ? "C" : childTier(row.harness, "terminal", row.version ?? null, row.sdk === true), real_tui: "attached", owner: row.principal === "device" ? "user" : "agent", place: row.place ?? null, machine: row.machine ?? "local", harness: row.harness,
      ...(row.version && { version: row.version }), agent_session_id: this.options.approvals?.toldSession(row.terminal, row.harness)?.session ?? this.options.approvals?.toldMode(row.terminal)?.session ?? row.resumedSession ?? null, parent: row.principal === "device" ? null : row.parent, started_by: row.principal === "device" ? "human" : "agent",
      ...(row.lead && { lead: true, mode: row.mode ?? row.preset ?? "ordinary" }) };
  }

  async state(row: ToolChild): Promise<SessionState> {
    const turn = row.turns.at(-1)?.n ?? null;
    const t = await this.options.core.get(row.terminal);
    if (!t || programGone(t, row)) {
      // a kept terminal's new shell has the child's environment, its token file too: the child's run ends with its program
      if (t && t.finished_ms == null) this.options.runs.revoke(row.run);
      const open = row.turns.at(-1);
      // the agent's program is gone: an open turn ends with it, which is a fact, not a reading
      if (open?.term && open.end === null && open.seq !== null) this.ended(row, open, "gone", "terminal", true);
      return { state: "gone", turn };
    }
    if (t.status?.state === "blocked") return { state: "waiting_human", turn, on: t.status.kind === "question" || t.status.kind === "auth" ? t.status.kind : "approval" };
    const open = row.turns.at(-1);
    if (open && open.end === null && open.seq !== null) return { state: (await this.settle(row, open, t)) ? "done" : "working", turn };
    if (t.status?.state === "working") return { state: "working", turn };
    return { state: open ? "done" : "idle", turn };
  }

  /** `signal`: the request it came on; one that ended while the send waited types nothing (no input outlives its sender) */
  async send(row: ToolChild, args: Record<string, unknown>, signal?: AbortSignal): Promise<object> {
    const person = row.principal === "device";
    const agent = person ? personWire(row.harness) : wireOf(row.harness);
    if (!agent) return refuse("unsupported", "This agent cannot be driven in a terminal.");
    // the versions a paste of several lines was recorded on, not the wire's whole tested window
    const multiline = this.multiline(row.harness, row.version);
    // a line break is one LF where several lines may go; a CRLF is the same break, a lone CR is still refused
    const content = contentOf(args);
    const unsupported = content?.unsupported(row.harness, this.content(row.harness));
    if (unsupported) return contentRefusal(unsupported);
    const given = multiline ? String(args.task).replaceAll("\r\n", "\n") : String(args.task), key = typeof args.key === "string" ? args.key : null;
    if (content && !multiline && /[\r\n]/.test(given)) return refuse("unsupported", "This terminal cannot safely send a message with several lines.", "multiline_unsupported");
    const sdk = this.server(row)?.serving(row.terminal) === true;
    // a thread's schema: the agent's own server holds the answer to a strict one; otherwise the prompt asks for it, and is
    // checked as sent (a schema can reach a terminal child its create did not hold to the strict form: an ACP start that fell here)
    const native = sdk && row.schema !== undefined && strictProblem(row.schema) === null;
    const t = await this.options.core.get(row.terminal);
    const last = row.turns.at(-1);
    const duplicate = key === null ? undefined : row.turns.find(x => x.key === key);
    const pictures = [];
    try {
      for (const block of content?.blocks ?? []) {
        if (block.type !== "image") continue;
        // The chat's paste takes raster pictures only. Other uploads are files, not images.
        if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(String(block.mime_type))) return refuse("bad_request", "This terminal takes PNG, JPEG, GIF or WebP pictures.");
        pictures.push(pastedImage({ contentType: String(block.mime_type), dataBase64: String(block.data) }, MAX_CONTENT_BLOCK_BYTES));
      }
    } catch (error) {
      if (error instanceof PasteImageError) return refuse("bad_request", error.message);
      throw error;
    }
    const typed = pictures.length === 0 ? given : [given, pictures.map(image => imageMention(pastedImagePath(t?.cwd, image))).join("")].filter(Boolean).join(" ");
    if (content && !typed.trim()) return refuse("bad_request", "A terminal message needs text or a picture.");
    const contentHash = content && pictures.length > 0 ? createHash("sha256").update(JSON.stringify(content.blocks)).digest("hex") : undefined;
    const task = !native && row.schema ? schemaPrompt(typed, row.schema) : typed;
    const c: SendCheck = { row, task, agent, t, last, duplicate, now: this.options.now(), ...(contentHash && { contentHash }),
      approvals: this.options.approvals, settled: () => last !== undefined && t !== null && this.settle(row, last, t),
      freeInput: () => this.freeInput(row, last), sdk, multiline, given };
    const guards = (this.options.guards?.send ?? SEND_GUARDS).filter(guard => !person || !PERSON_SKIPS.has(guard.id));
    for (const guard of guards) if (guard.stage === "before") { const refused = await guard.check(c); if (refused) return refused; }
    if (c.duplicate) return c.duplicate.seq === null ? refuse("unavailable", "Delivery of the original prompt is unconfirmed.")
      : answer("accepted", { session: row.terminal, accepted: true, turn_id: `${row.id}.${c.duplicate.n}`, key, duplicate: true });
    for (const guard of guards) if (guard.stage === "after") { const refused = await guard.check(c); if (refused) return refused; }
    const n = (last?.n ?? 0) + 1;
    // the checks awaited: a person may have taken the child over meanwhile, or the chat typed a turn of its own
    if (row.held) return refuse("taken_over", "A person took this session over while the send was being checked.");
    if (row.turns.at(-1) !== last) return refuse("busy", "Another turn began while the send was being checked.");
    if (signal?.aborted) return refuse("unavailable", "The request ended before anything was typed.");
    for (const image of pictures) storePastedImage(t?.cwd, image);
    const turn: ToolChild["turns"][number] = { key, n, seq: null, end: null, term: { base: t?.turn ?? 0, at: this.options.now(), text: task, began: null, hook: null, ended_at: null, ...(contentHash && { content_hash: contentHash }) } };
    row.turns.push(turn); this.options.ledger.save();
    const confirmSidebar = sendingToSidebar(this.options.sidebar, row);
    if (c.sdk) {
      const served = await this.server(row)!.startTurn(row.terminal, task, `fap-${row.id}-${n}`, () => !row.held, native ? row.schema : undefined);
      if (served === "unknown") return refuse("unavailable", "Delivery could not be confirmed. Read before sending again.");
      if (served !== "unsent") {
        if (served.turn === "running") { row.turns = row.turns.filter(x => x !== turn); this.options.ledger.save(); return refuse("busy", "The child's thread runs another turn."); }
        turn.seq = turn.term!.base; turn.term!.sdk = true; this.options.ledger.save();
        void served.over.then(told => {
          if (turn.end !== null) return;
          // the server's word ends the turn; a failed turn is no answered one
          if (told) this.ended(row, turn, this.server(row)?.lastEnd(row.terminal) === "failed" ? "unknown" : "end_turn", "sdk", true);
          else { turn.term!.sdk_lost = true; this.options.ledger.save(); }
        });
        const record = this.options.ledger.audit(row, "send", n);
        confirmSidebar?.();
        this.started(row, turn);
        return answer("accepted", { session: row.terminal, accepted: true, turn_id: `${row.id}.${n}`, key, duplicate: false, receipt: receiptOf(record, "send", key, false, "confirmed") });
      }
      // nothing went: the thread is not at rest, another is shown, or a person took over. Never typed instead: typing
      // would go into whatever thread the TUI shows, or into the person's
      row.turns = row.turns.filter(x => x !== turn); this.options.ledger.save();
      return row.held ? refuse("taken_over", "A person took this session over while the send was being checked.")
        : refuse("busy", "The child's own server did not take the task: its thread is not at rest or not the one Ovis knows.");
    }
    let sent;
    // hc may hold the send for a person's draft: typed only if the program still says the word the checks read, which a
    // shell hc started in its place (keep, after a lost holder) never does
    const word = t?.status?.state;
    try { sent = await this.options.core.send(row.terminal, task, word === "idle" || word === "done" ? word : undefined); }
    catch (error) {
      if (error instanceof Error && /is blocked/.test(error.message)) {
        row.turns = row.turns.filter(x => x !== turn); this.options.ledger.save();
        return refuse("waiting_human", "A person must answer the child first.");
      }
      if (error instanceof HcError && error.kind === "status_mismatch") {
        row.turns = row.turns.filter(x => x !== turn); this.options.ledger.save();
        return refuse("busy", "The child is not at its prompt.");
      }
      return refuse("unavailable", "Delivery could not be confirmed. Read before sending again.");
    }
    turn.seq = sent.turn; this.options.ledger.save();
    const record = this.options.ledger.audit(row, "send", n);
    confirmSidebar?.();
    // a start hc saw; one only typed is told once hc reports the TUI working (observe)
    if (sent.started === true) this.started(row, turn);
    // a short turn may have begun and ended while hc was still answering the send, its end left waiting for this count
    if (turn.term!.hook !== null) void this.observe(row).catch(() => undefined);
    return answer("accepted", { session: row.terminal, accepted: true, turn_id: `${row.id}.${n}`, key, duplicate: false,
      receipt: receiptOf(record, "send", key, false, sent.started === true ? "started" : "typed") });
  }
  /**
   * One line of the agent's own (Claude's `/model sonnet`) typed into pane `pane` for its model switch (claude-model.ts),
   * through every check a person's task passes (not ended, nothing a person must answer, no turn running, at its prompt,
   * an empty input box: nothing in it is cleared, not even a task Claude put back after an interrupt), and kept as no
   * turn: it starts none. `atPrompt` says the pane still runs that agent at its own prompt (no dialog over it), asked
   * once the program in the pane's foreground is read; that program must still be the one there, at rest, on a fresh
   * read right before the keys, and where that read says idle hc itself types only while it still is (hc has no
   * compare-and-type for a program done with its turn, so this narrows the window as an interrupt does; it cannot close
   * it). Null once typed; the refusal where a check stands.
   */
  async command(pane: string, harness: string, text: string, atPrompt: () => Promise<boolean>): Promise<Refusal | null> {
    const row = this.options.ledger.children.get(pane) ?? this.adopt(pane, harness);
    const t = await this.options.core.get(pane);
    const program = t?.foreground?.pid;
    if (!await atPrompt()) return refuse("busy", "The agent is not at its own prompt.");
    const last = row.turns.at(-1);
    const c: SendCheck = { row, task: text, agent: personWire(harness), t, last, duplicate: undefined, now: this.options.now(), approvals: this.options.approvals,
      settled: () => last !== undefined && t !== null && this.settle(row, last, t), freeInput: () => this.freeInput(row, undefined), sdk: false, multiline: false };
    for (const guard of (this.options.guards?.send ?? SEND_GUARDS).filter(guard => !PERSON_SKIPS.has(guard.id))) {
      const refused = await guard.check(c);
      if (refused) return "error" in refused ? refused : refuse("busy", "The agent is not at its prompt.");
    }
    const now = await this.options.core.get(pane);
    if (!now || now.finished_ms != null || program === undefined || now.foreground?.pid !== program) return refuse("unsupported", "The agent no longer runs in this pane.");
    if (now.status?.state !== "idle" && now.status?.state !== "done") return refuse("busy", "The agent is not at its prompt.");
    try { await this.options.core.send(pane, text, now.status.state === "idle" ? "idle" : undefined); return null; }
    catch (error) {
      return error instanceof Error && /is blocked/.test(error.message) ? refuse("waiting_human", "A person must answer the agent first.")
        : refuse("unavailable", "The command could not be typed. Check the agent's terminal.");
    }
  }
  async answer(): Promise<object> { return refuse("unsupported", "A terminal child's questions are answered by a person in Ovis."); }

  async wait(row: ToolChild, ms: number, signal: AbortSignal): Promise<object> {
    const deadline = this.options.now() + ms;
    for (;;) {
      const state = await this.state(row);
      if (state.state !== "working" || this.options.now() >= deadline || signal.aborted) return answer("state", { session: row.terminal, state });
      await sleep(Math.min(TICK_MS, Math.max(0, deadline - this.options.now())), signal);
    }
  }

  async result(row: ToolChild, id: unknown): Promise<object> {
    const turn = id === undefined ? row.turns.at(-1) : row.turns.find(t => `${row.id}.${t.n}` === id);
    if (id !== undefined && !turn) return refuse("unknown_session", "Unknown turn.");
    const state = await this.state(row);
    if (!turn || turn.end === null || !turn.term || state.on) return answer("state", { session: row.terminal, state });
    const term = turn.term;
    let reply = await this.answerOf(row, turn);
    const deadline = Date.now() + (this.options.answerGraceMs ?? ANSWER_GRACE_MS);
    while (reply === null && Date.now() < deadline) {
      await Bun.sleep(TICK_MS);
      reply = await this.answerOf(row, turn);
    }
    return answer("result", { session: row.terminal, turn_id: `${row.id}.${turn.n}`, stop_reason: turn.end, end_from: term.end_from ?? "terminal", answer_from: reply === null ? null : "reader",
      // on a machine with no Ovis the end is hc's count alone, tied to no entry of the agent's own: the weakest kind
      turn_end: term.turn_end ?? "weak", fidelity: row.machine ? "guess" : "derived", final_message: reply === null ? null : untrusted(row.terminal, reply),
      error: term.hook === "failed" ? untrusted(row.terminal, "The agent reported that the turn failed.") : null, usage: null, model: null });
  }

  /**
   * hc's interrupt (Esc for a TUI that reports status), only on a turn proven to run (FAP design 4.3): Esc on an idle
   * TUI or on a dialog does something else (a rewind view, a "No"), and without status reports the key is not known safe.
   */
  async interrupt(row: ToolChild, turn: unknown): Promise<Interrupted | Refusal> {
    const last = row.turns.at(-1);
    const turn_id = last ? `${row.id}.${last.n}` : null;
    if (turn !== undefined && turn !== turn_id) return row.turns.some(x => `${row.id}.${x.n}` === turn) ? { outcome: "already_ended", turn_id: String(turn) } : refuse("unknown_session", "Unknown turn.", "no_turn");
    // a turn named that is over is over, though a newer one typed in the terminal itself runs now: that one is not its to stop
    if (turn !== undefined && last && last.end !== null) return { outcome: "already_ended", turn_id };
    // the checks run on what hc says, and once more on a fresh read right before the key: the turn may have ended, or a
    // dialog opened, while the first ran (hc has no compare-and-press of its own, so this narrows the window; it cannot close it)
    for (let pass = 0; pass < 2; pass++) {
      const t = await this.options.core.get(row.terminal);
      if (!t || programGone(t, row)) { await this.state(row); return { outcome: "exited", turn_id }; }
      const c: InterruptCheck = { row, t, last, turn_id, approvals: this.options.approvals, settled: () => last !== undefined && this.settle(row, last, t) };
      for (const guard of this.options.guards?.interrupt ?? INTERRUPT_GUARDS) {
        if (row.principal === "device" && PERSON_SKIPS.has(guard.id)) continue;
        const stopped = await guard.check(c); if (stopped) return stopped;
      }
    }
    let outcome: string;
    try { outcome = (await this.options.core.interrupt(row.terminal, INTERRUPT_S)).outcome; }
    catch { return refuse("unavailable", "herdr-core did not answer. Read the child before trying again."); }
    if (outcome === "stopped" && last && last.end === null) this.ended(row, last, "cancelled", "terminal", false);
    if (outcome === "exited") await this.state(row);
    return { outcome: outcome === "stopped" || outcome === "exited" || outcome === "still_working" ? outcome : "unknown", turn_id };
  }

  async close(row: ToolChild): Promise<Refusal | null> {
    if (row.held) return refuse("taken_over", "A person holds this session: it is theirs to close.");
    await this.options.core.kill(row.terminal);
    return null;
  }

  /**
   * Whether the open turn has ended, from the ranked sources of FAP design 3.2, writing the end once it has. While the
   * TUI itself reports `working` or a dialog, the turn runs, whatever a hook said (another Stop hook can keep it going).
   * The hook for our prompt with hc past our turn and at rest is strong; the hook alone is weak, only where hc has no
   * status to tell and after a moment for one to come; hc alone ends it (weak) only after the hook had its grace.
   */
  private async settle(row: ToolChild, turn: ToolChild["turns"][number], t: Terminal): Promise<boolean> {
    const term = turn.term;
    if (turn.end !== null) return true;
    if (!term) return false;
    // a send hc never confirmed (it failed, or no answer came): once hc moved past it and rests, or nothing came of it
    // within the hook's grace, the turn is over as far as anyone can tell, so the next task is not refused for ever
    if (turn.seq === null) {
      const resting = t.status?.state === "idle" || t.status?.state === "done";
      if (!resting || this.options.now() - term.at < HOOK_GRACE_MS) return false;
      this.ended(row, turn, "unknown", "terminal", false);
      return true;
    }
    // a turn sent as data ends by the server's word for that turn while it is connected; lower sources only once it went
    if (term.sdk && !term.sdk_lost && this.server(row)?.serving(row.terminal)) return false;
    const state = t.status?.state ?? null;
    if (state === "working" || state === "blocked") { term.ended_at = null; return false; }
    // a turn the agent began itself was sent by no one, so no count was read before it: hc at rest is its second source
    const hcEnded = (term.self === true || (t.turn ?? 0) > term.base) && (state === "idle" || state === "done");
    if (hcEnded && term.ended_at === null) term.ended_at = this.options.now();
    if (!hcEnded) term.ended_at = null;
    // a person's line may start no turn (a command, a menu's answer), or end before hc's count was read: once hc rests
    // past the hook's grace with no turn it saw run, or with the hook's end, it is over (weak)
    if (row.principal === "device" && !hcEnded && (state === "idle" || state === "done") && this.options.now() - term.at >= HOOK_GRACE_MS && (term.hook !== null || !term.told_start)) {
      this.ended(row, turn, term.hook === "ended" ? "end_turn" : "unknown", term.hook !== null ? "hook" : "terminal", false);
      return true;
    }
    let end: { from: "hook" | "terminal"; strong: boolean } | null = null;
    if (term.hook !== null) {
      if (!hcEnded && (state !== null || this.options.now() - (term.hook_at ?? 0) < CONFIRM_MS)) return false;
      end = { from: "hook", strong: hcEnded };
    }
    // with the hook in, only the hook ends a turn we sent: Claude tells no Stop while background work or a schedule goes
    // on. A turn the agent began itself is no one's to wait for: its end may never come (a restart lost the hook, or
    // the run was stopped in the terminal), so hc's rest past the hook's grace ends it, as not known how
    else if ((term.self || !(row.hooked && terminalWire(row.harness)?.turn_end.includes("hook"))) && hcEnded && term.ended_at !== null && this.options.now() - term.ended_at >= HOOK_GRACE_MS) end = { from: "terminal", strong: false };
    else if (term.self && hcEnded) this.lookAgain(row, turn);
    if (!end) return false;
    this.ended(row, turn, term.hook === "failed" || term.self && term.hook === null ? "unknown" : "end_turn", end.from, end.strong);
    return true;
  }

  /** A self-started turn at rest is looked at again once the hook's grace is over: no report of hc's may come to do it. */
  private lookAgain(row: ToolChild, turn: ToolChild["turns"][number]): void {
    if (this.restChecks.has(turn)) return;
    this.restChecks.add(turn);
    setTimeout(() => {
      this.restChecks.delete(turn);
      if (turn.end === null && this.options.ledger.children.get(row.terminal) === row) void this.observe(row).catch(() => undefined);
    }, this.options.restCheckMs ?? HOOK_GRACE_MS).unref();
  }

  /**
   * The assistant's words after our own entry and before the next one, from the transcript; null when our entry is not
   * found. Ours is the first entry of our text written after we typed it and before our next turn was typed.
   */
  private async answerOf(row: ToolChild, turn: ToolChild["turns"][number]): Promise<string | null> {
    const term = turn.term;
    if (!term) return null;
    let turns: readonly ConversationTurn[];
    try { turns = await this.options.conversation(row.terminal); } catch { return null; }
    const until = row.turns.find(t => t.n > turn.n)?.term?.at ?? Infinity;
    const inTurn = (entry: ConversationTurn) => { const ts = entry.ts === null ? NaN : Date.parse(entry.ts); return ts >= term.at && ts < until; };
    // a turn the agent began itself has no entry of ours: its words are its own, from the first written after it began
    const from = term.self ? turns.findIndex(entry => entry.role === "assistant" && inTurn(entry))
      : turns.findIndex(entry => entry.role === "user" && inTurn(entry) && textOf(entry).trim() === term.text.trim()) + 1;
    if (from < (term.self ? 0 : 1)) return null;
    const words: string[] = [];
    for (const entry of turns.slice(from)) {
      // up to the next turn: one the agent began itself after this one has no entry of ours to stop at
      if (entry.role === "user" || entry.ts !== null && Date.parse(entry.ts) >= until) break;
      const text = textOf(entry);
      if (text) words.push(text);
    }
    return words.length ? words.join("\n\n") : null;
  }
}
