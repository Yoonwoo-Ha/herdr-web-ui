import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../shared/harness-tool.ts";
import { privateDir, writePrivate } from "./runs.ts";
import type { AcpChildren } from "../acp/children.ts";
import type { AuditRecord, Receipt, SessionRef, TurnResult, Wire } from "../../shared/harness-contract.generated.ts";
import type { NativeThread } from "./drivers/fap.ts";
import { isQueuedSend, type QueuedSend } from "./send-queue.ts";
import { SESSION_ID } from "../session-resume.ts";

export interface ToolChild {
  id: string;
  terminal: string;
  harness: string;
  readonly version?: string;
  parent: string;
  starter: string;
  run: string;
  created: number;
  held: boolean;
  /** Absent on rows written before fap/1: those are ACP children started by an agent run. */
  readonly drive?: Wire;
  readonly native?: NativeThread;
  /** An attached ACP child's confirmed mode; null until its launch passes the keeper's gate. */
  readonly acpMode?: string | null;
  readonly principal?: AuditRecord["principal"];
  /** where a terminal child shows; an ACP child follows its parent's tab */
  readonly place?: SessionRef["place"];
  /** a terminal child launched with the agent's turn hook, which alone may then end its turns */
  readonly hooked?: boolean;
  /** a terminal child launched on the agent's own server (the Codex app server), its rank (a) source */
  readonly sdk?: boolean;
  /**
   * the pid a terminal child's program started as: hc keeps its terminal (`keep`), so a lost holder or a death by signal
   * brings the terminal back as a shell under another pid, and the child is gone. Absent on rows written before it.
   */
  readonly pid?: number;
  readonly cwd?: string;
  /** The native id this launch adopted, even before the pane reports it. */
  readonly resumedSession?: string;
  /** the PC the child runs on (shared/machines.ts id), absent for this one; its address names that PC (`<id>/t3`, or hc's `<name>/t3`) */
  readonly machine?: string;
  /** a child another PC's own Ovis runs (drivers/remote.ts): its session as that Ovis described it, by its own address */
  readonly remote?: SessionRef;
  /** the "Always allow" it was opened under (cards.ts): once the owner takes that back, it takes no more tasks */
  grant?: string;
  /**
   * opened for another PC's agent, or for a child of one: it reaches no browser of this PC. Kept with the row, so it
   * holds after agent tools are turned off and their runs, which tell the same by their lineage, are gone.
   */
  fromPeer?: boolean;
  /** opened by a lead agent (FAP design 11): its long limit, its reports and its claim are while Lead agents is on */
  readonly lead?: boolean;
  /** a lead's child pinned to the mode that edits and runs commands (design 11.1); absent: the ordinary mode */
  readonly mode?: "write";
  /**
   * a lead's child pinned to the agent's own mode for this FAP preset. A field of its own, not a value of `mode`: a reader
   * from before presets ignores it, so going back to that build keeps every other row.
   */
  readonly preset?: "accept-edits" | "auto";
  /** sha256 of the secret that claims this lead child for a new run of its lead (design 11.5), rotated by each claim */
  claim?: string;
  /** the open key a lead's child was opened under, kept with it so that a claim carries it to the new run (design 11.9) */
  open_key?: string;
  /** the name its owner gave it in FAP (`thread_create`, `thread_rename`): a thread selector for that owner */
  name?: string;
  /** `seq`: the keeper's turn sequence for an ACP child, hc's turn number when typed for a terminal child (`term`) */
  turns: { key: string | null; n: number; seq: number | null; end: string | null; term?: TermTurn; task?: string; result?: TurnResult;
    /** Hash of a keyed ACP prompt, kept before sending so retries can check the payload after restart. */
    prompt_hash?: string;
    /** a thread with a json_schema: what the turn's answer gave, worked out once (json-schema.ts structuredAnswer) */
    structured?: { output: unknown } | { error: string } }[];
  /** messages sent while a turn ran (FAP follow_up), sent in order as turns end (send-queue.ts); `queue_seq` numbers them */
  queue?: QueuedSend[];
  queue_seq?: number;
  /** FAP json_schema: what each answer of this thread satisfies (json-schema.ts); every send carries it */
  schema?: Record<string, unknown>;
}
/**
 * What the terminal driver keeps of one of its turns (drivers/terminal.ts): hc's turn number before the send, when it
 * was sent and what, the prompt id the hook said began after it, and the end once known.
 */
export interface TermTurn {
  base: number; at: number; text: string;
  /** Images get freshly generated paths, so their idempotency key compares the original blocks instead. */
  content_hash?: string;
  began: string | null; hook: "ended" | "failed" | null; hook_at?: number; ended_at: number | null;
  end_from?: "sdk" | "hook" | "terminal"; turn_end?: "strong" | "weak"; told_start?: boolean;
  /** sent as data through the agent's own server (turn/start), whose end for this turn alone ends it while it is up */
  sdk?: boolean; sdk_lost?: boolean;
  /** a turn the agent began by itself, sent by no one (TerminalDriver.selfStarted) */
  self?: boolean;
}
/** One report a lead child gave its lead (FAP design 11.4). */
export interface Report { readonly id: number; readonly at: string; readonly text: string; readonly key?: string }
/** the reports kept per child, and the most bytes they may take: the oldest go first */
const REPORTS_KEPT = 64, REPORT_BYTES = 256 * 1024;
const SESSIONS_KEPT = 64;
export interface FormerSession {
  readonly harness: string;
  readonly agent_session_id: string;
  readonly cwd: string;
  readonly starter: string;
  readonly parent: string;
  readonly closed_at: string;
}
function isFormerSession(row: unknown): row is FormerSession {
  return isRecord(row) && typeof row.harness === "string" && typeof row.agent_session_id === "string" && SESSION_ID.test(row.agent_session_id)
    && typeof row.cwd === "string" && typeof row.starter === "string" && typeof row.parent === "string" && typeof row.closed_at === "string";
}
type Launch = Pick<ToolChild, "run" | "starter" | "parent" | "harness" | "version" | "created" | "drive" | "principal" | "place" | "hooked" | "machine" | "remote" | "grant" | "acpMode">;
function isLaunch(v: unknown): v is Launch {
  return isRecord(v) && ["run","starter","parent","harness"].every(k => typeof v[k] === "string") && typeof v.created === "number"
    && (v.version === undefined || typeof v.version === "string")
    && (v.acpMode === undefined || v.drive === "acp" && (v.acpMode === null || typeof v.acpMode === "string" && v.acpMode !== ""))
    && (v.drive === undefined || v.drive === "acp" || v.drive === "sdk" || v.drive === "terminal" || v.drive === "fap") && (v.principal === undefined || v.principal === "agent" || v.principal === "pane" || v.principal === "device" || v.principal === "pc")
    && (v.machine === undefined || typeof v.machine === "string") && (v.grant === undefined || typeof v.grant === "string") && (v.remote === undefined || isRecord(v.remote) && typeof v.remote.address === "string")
    && (v.hooked === undefined || typeof v.hooked === "boolean") && (v.sdk === undefined || typeof v.sdk === "boolean")
    && (v.place === undefined || v.place === null || isRecord(v.place) && typeof v.place.workspace_id === "string" && typeof v.place.tab_id === "string");
}
const isLeadPart = (v: Record<string, unknown>) => (v.lead === undefined || typeof v.lead === "boolean") && (v.mode === undefined || v.mode === "write") && (v.preset === undefined || v.preset === "accept-edits" || v.preset === "auto")
  && (v.claim === undefined || typeof v.claim === "string" && /^[0-9a-f]{64}$/.test(v.claim)) && (v.open_key === undefined || typeof v.open_key === "string");
const isQueuePart = (v: Record<string, unknown>) => (v.queue === undefined || Array.isArray(v.queue) && v.queue.every(isQueuedSend))
  && (v.queue_seq === undefined || Number.isSafeInteger(v.queue_seq));
/** A terminal turn as saved: every fact its end is decided from, so that one missing is never read as one that came. */
function isTermTurn(term: unknown): boolean {
  return isRecord(term) && typeof term.text === "string" && typeof term.base === "number" && typeof term.at === "number"
    && (term.content_hash === undefined || typeof term.content_hash === "string")
    && (term.began === null || typeof term.began === "string") && (term.hook === null || term.hook === "ended" || term.hook === "failed")
    && (term.ended_at === null || typeof term.ended_at === "number");
}
function isChild(row: unknown): row is ToolChild {
  return isRecord(row) && typeof row.id === "string" && typeof row.terminal === "string" && typeof row.held === "boolean"
    && (row.native === undefined ? row.drive !== "fap" || row.remote !== undefined : row.drive === "fap" && isRecord(row.native) && row.native.thread === row.id
      && ["cwd","model","preset","reasoning","specHash"].every(k => typeof (row.native as Record<string, unknown>)[k] === "string")
      && (row.native.session === undefined || isRecord(row.native.session) && typeof row.native.session.id === "string" && (row.native.session.file === undefined || typeof row.native.session.file === "string")))
    && Array.isArray(row.turns) && row.turns.every(t => isRecord(t) && Number.isSafeInteger(t.n) && (t.seq === null || Number.isSafeInteger(t.seq)) && (t.key === null || typeof t.key === "string") && (t.end === null || typeof t.end === "string")
      && (t.term === undefined || isTermTurn(t.term)) && (t.prompt_hash === undefined || typeof t.prompt_hash === "string"))
    && (row.cwd === undefined || typeof row.cwd === "string") && (row.resumedSession === undefined || typeof row.resumedSession === "string" && SESSION_ID.test(row.resumedSession))
    && (row.name === undefined || typeof row.name === "string") && isQueuePart(row) && (row.schema === undefined || isRecord(row.schema)) && isLaunch(row) && isLeadPart(row);
}
/** What an answer that changed something carries: its audit row, named by the row's id (each act of a parent on its child is recorded). */
export function receiptOf(record: AuditRecord, verb: Receipt["verb"], key: string | null, duplicate: boolean, delivery: Receipt["delivery"]): Receipt {
  return { id: record.id, verb, at: record.at, session: record.child, turn_id: record.turn_id, key, duplicate, via: record.via, delivery };
}
export class Ledger {
  readonly children = new Map<string, ToolChild>();
  readonly launches = new Map<string, Launch>();
  private former: FormerSession[] = [];
  private hasNativeFile = false;
  constructor(private readonly dir: string) {
    const pending = join(dir, "launches.json");
    if (existsSync(pending)) {
      const items: unknown = JSON.parse(readFileSync(pending, "utf8"));
      if (!Array.isArray(items) || !items.every(isLaunch)) throw new Error("Unreadable launch intents.");
      for (const item of items) this.launches.set(item.run, item);
    }
    for (const name of ["children.json", "fap-children.json"]) {
      const path = join(dir, name), native = name === "fap-children.json";
      if (!existsSync(path)) continue;
      const rows: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(rows) || !rows.every(isChild)) throw new Error("Cannot read agent tool children.");
      for (const row of rows) {
        if ((row.drive === "fap") !== native || this.children.has(row.terminal)) throw new Error("Conflicting agent tool children.");
        this.children.set(row.terminal, row);
      }
      if (native) this.hasNativeFile = true;
    }
    const former = join(dir, "former-sessions.json");
    if (existsSync(former)) {
      const rows: unknown = JSON.parse(readFileSync(former, "utf8"));
      if (!Array.isArray(rows) || rows.length > SESSIONS_KEPT || !rows.every(isFormerSession)) throw new Error("Cannot read former agent sessions.");
      this.former = rows;
    }
  }
  formerSessions(starter: string, harness: string): FormerSession[] { return this.former.filter(row => row.starter === starter && row.harness === harness); }
  keepFormerSession(row: FormerSession): void {
    this.saveFormer([row, ...this.former.filter(other => other.harness !== row.harness || other.agent_session_id !== row.agent_session_id)].slice(0, SESSIONS_KEPT));
  }
  forgetFormerSession(harness: string, session: string): void {
    const rows = this.former.filter(row => row.harness !== harness || row.agent_session_id !== session);
    if (rows.length !== this.former.length) this.saveFormer(rows);
  }
  private saveFormer(rows: FormerSession[]) {
    writePrivate(join(this.dir, "former-sessions.json"), JSON.stringify(rows));
    this.former = rows;
  }
  save(): void {
    // Older bridges reject an unfamiliar wire in children.json, which would hide even their own ACP and terminal children.
    const rows = [...this.children.values()], native = rows.filter(r => r.drive === "fap");
    if (native.length || this.hasNativeFile) {
      writePrivate(join(this.dir, "fap-children.json"), JSON.stringify(native)); this.hasNativeFile = true;
    }
    writePrivate(join(this.dir, "children.json"), JSON.stringify(rows.filter(r => r.drive !== "fap")));
  }
  async reconcile(acp: AcpChildren) {
    const terminals = await acp.terminals();
    const found = new Set<string>();
    for (const terminal of terminals) {
      const run = terminal.labels["ovis.run"];
      // a kept terminal a lost holder brought back as a shell keeps the keeper's labels, but no keeper runs there
      if (!run || terminal.state !== "live" || terminal.address.includes("/") || !acp.runsKeeper(terminal)) continue;
      const child = acp.forPane(terminal.address);
      if (found.has(run) || !child || child.id !== terminal.labels["ovis.acp"]) throw new Error("Unreconciled agent keeper.");
      found.add(run);
      const saved = this.children.get(terminal.address);
      if (saved?.id === child.id && saved.run === run) continue;
      const intent = this.launches.get(run);
      // a run with no terminal of its own (another PC's) starts a keeper with no parent: hc says null, the intent ""
      if (!intent || (intent.parent || null) !== (terminal.parent ?? null) || intent.harness !== child.harness) throw new Error("Unverified keeper ownership.");
      const row: ToolChild = { ...intent, id: child.id, terminal: terminal.address, held: false, turns: [] };
      this.children.set(row.terminal, row); this.save(); this.audit(row, "open", null);
    }
    for (const key of this.launches.keys()) this.finish(key);
    return terminals;
  }
  begin(intent: Launch): void { this.launches.set(intent.run, intent); this.saveLaunches(); }
  finish(run: string): void { if (this.launches.delete(run)) this.saveLaunches(); }
  private saveLaunches(): void { writePrivate(join(this.dir, "launches.json"), JSON.stringify([...this.launches.values()])); }
  /** `start` and `stop` are an ovis-harness/0 caller's own names for open and close, kept in its rows as before */
  audit(row: ToolChild, verb: "open" | "close" | "start" | "stop" | "send" | "answer" | "interrupt" | "turn" | "model" | "report" | "claim", turn: number | null, end: string | null = null, extra: Pick<AuditRecord, "asked_by"> = {}): AuditRecord {
    return this.write({ ...extra, id: randomBytes(8).toString("hex"), at: new Date().toISOString(), principal: row.principal ?? "agent", via: row.drive ?? "acp",
      run: row.starter, parent: row.parent, child: row.terminal, machine: row.machine ?? "local", harness: row.harness, verb, turn_id: turn === null ? null : `${row.id}.${turn}`, stop_reason: end });
  }
  /** A person's answer on the card that approves a start on another PC: which device, for which run and pane, where and what. Never the task. */
  auditApproval(card: { id: string; run: string; pane: string; machine: string; harness: string }, by: string, answer: "allowed" | "denied" | "always"): AuditRecord {
    return this.write({ id: randomBytes(8).toString("hex"), at: new Date().toISOString(), principal: "device", via: "terminal", run: `device:${by}`, parent: card.pane,
      child: card.id, machine: card.machine, harness: card.harness, verb: "approve", turn_id: null, stop_reason: answer, asked_by: card.run });
  }
  /** The one refusal a person would want to see (FAP design 5.3): an agent acting on a terminal a person owns. */
  auditRefusal(caller: { run: string; self: string; principal: AuditRecord["principal"] }, terminal: string, harness: string, verb: "send" | "interrupt" | "close"): AuditRecord {
    return this.write({ id: randomBytes(8).toString("hex"), at: new Date().toISOString(), principal: caller.principal, via: "terminal", run: caller.run, parent: caller.self,
      child: terminal, machine: "local", harness, verb, turn_id: null, stop_reason: null, refusal: "not_owner" });
  }
  /** A lead child's reports (FAP design 11.4), its own file, newest last; empty when it has none. */
  reports(uid: string): Report[] {
    const path = this.reportFile(uid);
    if (!existsSync(path)) return [];
    return readFileSync(path, "utf8").split("\n").flatMap(line => {
      try { const r: unknown = JSON.parse(line); return isRecord(r) && Number.isSafeInteger(r.id) && typeof r.at === "string" && typeof r.text === "string" ? [r as unknown as Report] : []; }
      catch { return []; }
    });
  }
  /** Keeps `text` as the child's next report, or answers the one its key already made; the oldest go past the caps. */
  report(uid: string, text: string, key: string | null): { report: Report; duplicate: boolean } {
    const kept = this.reports(uid);
    const same = key === null ? undefined : kept.find(r => r.key === key);
    if (same) return { report: same, duplicate: true };
    const report: Report = { id: (kept.at(-1)?.id ?? 0) + 1, at: new Date().toISOString(), text, ...(key !== null && { key }) };
    const all = [...kept, report].slice(-REPORTS_KEPT);
    while (all.length > 1 && all.reduce((bytes, r) => bytes + Buffer.byteLength(JSON.stringify(r)) + 1, 0) > REPORT_BYTES) all.shift();
    privateDir(join(this.dir, "reports"));
    writePrivate(this.reportFile(uid), `${all.map(r => JSON.stringify(r)).join("\n")}\n`);
    return { report, duplicate: false };
  }
  dropReports(uid: string): void { rmSync(this.reportFile(uid), { force: true }); }
  private reportFile(uid: string): string { return join(this.dir, "reports", `${uid.replace(/[^0-9A-Za-z_-]/g, "_")}.jsonl`); }
  private write(record: AuditRecord): AuditRecord {
    const file = join(this.dir, "audit.jsonl");
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) >= 10 * 1024 * 1024) renameSync(file, join(this.dir, "audit.1.jsonl"));
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    return record;
  }
}
