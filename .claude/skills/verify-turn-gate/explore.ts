// Explores the real PendingInputs class (apps/host/panes/pending-input.ts): every order of the steps its callers take and
// of the events around them, up to the bounds of a Config. Each modeled step names the caller it represents.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../../..");
const SOURCE = join(ROOT, "apps", "host", "panes", "pending-input.ts");
const { LOOK_TIMEOUT_MS } = (await import(SOURCE)) as { LOOK_TIMEOUT_MS: number };

export const RULES = ["QueueWaitsForTurnEvidence", "NoAutomaticEnterIntoQueuedTurn", "NativeQueuePreservesOrder", "QueueGoesOn"] as const;
export type Rule = (typeof RULES)[number];

type St = "working" | "idle" | "done" | "blocked" | "unknown";
type Fault = { code: string; message: string };
type Reply = { ok: boolean; code?: string; message?: string };
type Resend = { id: string; paneId: string; fingerprint: string; reply: Promise<Reply>; settledAt: number | null; uncertain: boolean };
interface Rec { owner: string; paneId: string; lease: null; identity: object; inFlight: boolean; message: { id: string; request_id: number; text: string; state: string; created_at: string; error?: Fault } }
interface Gate { by: string; committed: boolean; sawWorking: boolean; completed: boolean; deadline: number | null; restart?: "interruption" | "working"; joined?: number; lenient?: true; since?: number; sending?: true; marks?: true; wants?: true; looking?: { evidence: boolean; told: number }; mark?: number | null; passed?: true; asked?: true; told?: { status: St; at: number }[]; byEvents?: true }
/** The class under test, with the fields the explorer saves and puts back between steps. */
interface Inst {
  records: Map<string, Rec>; statuses: Map<string, St>; events: Map<string, number>; gates: Map<string, Gate>;
  turns: Map<string, { gate: Gate }>;
  movedInFlight: WeakSet<Rec>; reviewOnly: WeakSet<Rec>; closed: Map<string, number>; resends: Map<string, Resend>;
  enqueue(owner: string, paneId: string, requestId: number, text: string, lease: null, identity: object, held?: boolean): Rec;
  next(paneId: string): Rec | null;
  claim(item: Rec, automatic: boolean): boolean;
  committing(item: Rec, steeringWorkingTurn?: boolean, restartingWorkingTurn?: boolean, readMark?: number): void;
  settle(item: Rec, fault?: Fault, uncertain?: boolean | "preserve-turn", retryWhenReady?: boolean): void;
  confirmRecorded(item: Rec, remember: () => boolean): boolean;
  discard(item: Rec): boolean;
  mark(paneId: string): number;
  current(paneId: string): St | undefined;
  status(paneId: string, status: St): void;
  heard(paneId: string, status: St): void;
  wanted: (paneId: string, committed: boolean) => void;
  look(paneId: string): object | null;
  reread(paneId: string, look: object, status: St, mark: number | null): void;
  unanswered(paneId: string, look: object): void;
  observe(paneId: string, status: St, mark: number, source?: "snapshot" | "dialog"): void;
  baseline(paneId: string, status: St, askedAt: number): void;
  typedAtOnce(paneId: string, steeringWorkingTurn: boolean): void;
  sent(paneId: string): void;
  awaitTurn(paneId: string): object;
  turnOver(paneId: string, wait: object, told: boolean): void;
  resend(paneId: string, id: string, fingerprint: string, task: () => Promise<Reply>, generation?: number): Promise<Reply>;
  waiting(paneId: string, queue?: "next-turn" | "native"): boolean;
  forget(paneId: string): void;
  replaced(revoke: (paneId: string, fault: Fault) => void): void;
  hold(owner: string, paneId?: string, fault?: Fault): void;
  holdPane(paneId: string, fault: Fault): void;
  holdQueued(paneId: string, fault: Fault): void;
  move(from: string, to: string, fault: Fault): void;
  expire(): string[];
}
type InstClass = new (changed: () => void, now: () => number, startTimeoutMs: number, newId: () => string, perPane: () => boolean, elapsed: () => number) => Inst;

export interface Config {
  name: string;
  /** which agent's keys the callers press: only Codex gets the Escape of apps/host/agents/codex/codex-steering.ts */
  agent: "claude" | "codex";
  /** how many messages are sent to the queue in one run */
  messages: number;
  owners: string[];
  /**
   * no description of the agent or of herdr: any status may be applied at any time and any read may say any status.
   * The queue's ordering and turn evidence can be checked without describing the agent or herdr.
   */
  free: boolean;
  /** what herdr calls the agent at rest: `done` for a finish nobody saw, else `idle` */
  rest: "idle" | "done";
  /** a snapshot may answer ahead of status events herdr sent before it (apps/host/herdr-host/collector.ts REPLAY_SETTLE_MS) */
  overtake: boolean;
  /** an Enter that lands during a turn may wait in the agent's own queue past that turn's end, and run as a turn of its own */
  ownQueue: boolean;
  /** a status event herdr sent, or the second look the queue takes for one, may still be on its way at an Enter's `committing` or at the user's next action */
  lateEvents: boolean;
  /** with `lateEvents`: it may still be on its way when the start timeout passes too, and so come more than 10 s late */
  pastTimeout: boolean;
  /**
   * the second look the class wants as an Enter is committed and, once that send is over, for herdr's events (turn-looks.ts readTurnAgain). `apart`: asked, answered
   * and told in steps of their own, with any other step between; `at once`: all in the step that wanted it; `none`: herdr
   * never answers and sends no event, and only the statuses Ovis reads itself and a send's reads tell of the turn (a free run)
   */
  looks: "apart" | "at once" | "none";
  /** with looks `apart`: how many of them get no answer in time (LOOK_TIMEOUT_MS), or one Ovis's own evidence overrules */
  noAnswers: number;
  /**
   * the turn mark herdr's readings carry (apps/host/panes/turn-mark.ts): `turn`, herdr-core's count of the times the agent
   * left its work; `change`, Herdr 1's number of the last change at work and of the finish at rest; `none`, a runtime
   * that gives neither
   */
  marks: "none" | "turn" | "change";
  /** Send now is pressed */
  sendNow: boolean;
  /** a Send now that read the agent at work may land its Enter after that turn has ended */
  steerPastEnd: boolean;
  /** a Send now may be pressed on another message while an earlier Send now's Codex restart has not been seen to start its turn */
  sendNowDuringRestart: boolean;
  /** a reconcile's snapshot may be told to the queue as its baseline after newer status events (collector.ts reconcile, status.ts onBaseline) */
  baseline: boolean;
  /** a message sent to the queue and typed at once (nothing waits, the agent reads at rest) counts as the queue's Enter while an earlier Enter's wait is open */
  atOnce: boolean;
  /**
   * the agent or herdr may change between an Enter's `committing` and the Enter reaching the agent. `herdr alone`: herdr reads,
   * answers and tells its events meanwhile, and the agent does nothing until the Enter is there
   */
  slowEnter: boolean | "herdr alone";
  /**
   * Codex is on the server Ovis started for it (apps/host/approvals/codex.ts), which a send asks before it types: at rest it
   * takes a message as a turn and tells that turn's end, on a turn it takes nothing and tells that turn's end, and it can
   * lose its connection at any time. Where it answers neither, the message is typed as in every other run
   */
  served: boolean;
  /** turns something else starts (typing at herdr's terminal, a turn the agent resumes by itself) */
  others: number;
  /** times the agent stops mid-turn to ask */
  blocks: number;
  gone: boolean;
  moves: boolean;
  holds: boolean;
  rules: Rule[];
  /** a patched copy of the class: see VARIANTS */
  variant?: string;
  /**
   * steps the path to the break must take, in this order: the run is about that order, not any other that breaks the
   * rule. The search goes on past a break whose path lacks them
   */
  via?: string[];
  expect: "holds" | Rule;
}

/** Broken copies of apps/host/panes/pending-input.ts: one edit each, of text that must be there exactly once. */
export const VARIANTS: Record<string, { what: string; find: string; put: string }> = {
  "event-counts": {
    what: "heard() takes a status event for evidence of the turn at once, though it may be one of the turn before that came late",
    find: "    this.statuses.set(paneId, status);\n    const gate = this.gates.get(paneId);\n    if (!gate?.committed || gate.completed) return;",
    put: "    this.apply(paneId, status);\n    const gate = this.gates.get(paneId);\n    if (!gate?.committed || gate.completed) return;",
  },
  "look-of-another-wait": {
    what: "reread() takes the answer to a look the wait no longer goes by: one for an earlier Enter, or one another reading overtook",
    find: "    if (!gate?.looking || gate.looking !== look) return;\n    const { evidence, told } = gate.looking;\n",
    put: "    if (!gate?.committed) return;\n    const evidence = !gate.sending, told = 0;\n",
  },
  "older-look-counts": {
    what: "a second look answered before a reading already counted is told after it, and still counts",
    find: "    if (gate.looking) { gate[gate.looking.evidence ? \"wants\" : \"marks\"] = true; delete gate.looking; }\n",
    put: "",
  },
  "early-look-counts": {
    what: "reread() takes the answer to the look asked as the Enter was committed, which may be older than that Enter, for a word about its turn",
    find: "    if (!evidence) return;\n",
    put: "",
  },
  "early-work-is-the-mark": {
    what: "reread() takes work read before the Enter reached the terminal for the turn mark to start from, so that work's end passes for the end of the Enter's turn",
    find: "    if (gate.mark === undefined && (isAgentAtRest(status) || (gate.restart === \"interruption\" && mark !== null))) gate.mark = mark;\n",
    put: "    if (gate.mark === undefined && (isAgentAtRest(status) || mark !== null)) gate.mark = mark;\n",
  },
  "told-end-not-looked": {
    what: "a Send now over a turn that has been told over is waited for by events alone, though none may come",
    find: "    if (gate.sawWorking && status !== \"working\") { gate.wants = true; gate.told = [{ status, at: this.now() }]; }\n",
    put: "",
  },
  "timeout-from-the-commit": {
    what: "sent() leaves the start timeout to run from the commit, though the Enter may have taken as long to reach the terminal",
    find: "    if (gate.deadline !== null) gate.deadline = until;\n",
    put: "",
  },
  "rest-not-looked": {
    what: "heard() asks herdr nothing for a rest it is told, so a turn seen to start is never seen to end",
    find: "    const wanted = isAgentAtRest(status) || (gate.sawWorking ? ",
    put: "    const wanted = (gate.sawWorking ? ",
  },
  "no-answer-forgotten": {
    what: "unanswered() throws the look away, so nothing asks herdr again and no event ends the wait",
    find: "    gate.byEvents = true;\n    delete gate.looking; delete gate.marks; delete gate.wants; delete gate.told;\n    for (const { status, at } of told) if (!gate.completed) this.evidence(paneId, status, at);\n",
    put: "    delete gate.looking;\n    void told;\n",
  },
  "told-before-no-answer-lost": {
    what: "unanswered() goes by the events to come alone, though the last one of the turn may be the one the look was asked for",
    find: "    for (const { status, at } of told) if (!gate.completed) this.evidence(paneId, status, at);\n",
    put: "    void told;\n",
  },
  "rest-without-mark": {
    what: "reread() takes any rest for the end of the turn, though its mark is still that of the turn before",
    find: "    const moved = mark !== null && gate.mark !== undefined && mark !== gate.mark;\n",
    put: "    const moved = true;\n",
  },
  "question-for-a-restart": {
    what: "expire() takes work left for a question as a Codex restart's rest",
    find: "const restarted = gate.passed && !gate.asked && gate.restart !== undefined;",
    put: "const restarted = gate.passed && gate.restart !== undefined;",
  },
  "claim-replaces-wait": {
    what: "claim() starts a new gate over a committed one, so a refused Send now ends the wait",
    find: "if (!this.gates.get(item.paneId)?.committed) this.gates.set(",
    put: "this.gates.set(",
  },
  "sent-ends-wait": {
    what: "settle() drops the gate of the message it sent, though its turn has not been seen",
    find: "if (gate?.completed || (gate?.by === item.message.id && !gate.committed)) this.gates.delete(item.paneId);",
    put: "if (gate?.completed || gate?.by === item.message.id) this.gates.delete(item.paneId);",
  },
  "uncertain-ends-wait": {
    what: "settle() drops a committed gate when a send ends uncertain, so confirmRecorded or Dismiss lets the next message drain before the turn ends",
    find: "if ((!uncertain && gate?.by === item.message.id) || (gate?.by === item.message.id && !gate.committed) || gate?.completed) this.gates.delete(item.paneId);",
    put: "if (uncertain || gate?.by === item.message.id || gate?.completed) this.gates.delete(item.paneId);",
  },
  "timeout-without-hold": {
    what: "expire() drops a gate whose turn did not start in time without holding the pane's messages",
    find: "        else this.holdPane(paneId, { code: \"pending_turn_unconfirmed\", message: \"The next turn did not start in time; review and send the remaining messages explicitly\" });\n",
    put: "",
  },
  "restart-counts-old-working": {
    what: "evidence() takes a working status seen before Escape's interruption as the replacement turn",
    find: "    if (gate.restart === \"interruption\") {\n      if (isAgentAtRest(status)) { gate.restart = \"working\"; delete gate.mark; }\n      return;\n    }",
    put: "    if (gate.restart === \"interruption\") {\n      if (isAgentAtRest(status)) { gate.restart = \"working\"; delete gate.mark; return; }\n      if (status !== \"working\") return;\n      delete gate.restart;\n    }",
  },
  "ready-without-working": {
    what: "evidence() completes a gate on a ready status though no working status came after the Enter",
    find: "if (isAgentAtRest(status) && gate.sawWorking) {",
    put: "if (isAgentAtRest(status)) {",
  },
  "deadline-at-once": {
    what: "committing() sets a deadline that has already passed, so the wait ends at the next timer tick",
    find: "else gate = { by, committed: true, sawWorking: false, completed: false, deadline: now + this.startTimeoutMs, since: now };",
    put: "else gate = { by, committed: true, sawWorking: false, completed: false, deadline: now, since: now };",
  },
  "observe-ignores-mark": {
    what: "observe() applies a snapshot's status though a status event came after its mark",
    find: "    if (this.mark(paneId) !== mark) return;\n",
    put: "",
  },
  "told-end-not-awaited": {
    what: "next() gives out a message while the end of a turn the agent itself tells is still awaited",
    find: "if (!isAgentAtRest(this.statuses.get(paneId)) || this.gates.has(paneId) || this.turns.has(paneId)\n",
    put: "if (!isAgentAtRest(this.statuses.get(paneId)) || this.gates.has(paneId)\n",
  },
  "told-wait-not-counted": {
    what: "waiting() does not count a turn whose end the agent itself tells, so a message sent to the queue is typed at once into it",
    find: '    return (queue === "next-turn" && this.gates.get(paneId)?.committed === true) || this.turns.has(paneId)\n',
    put: '    return (queue === "next-turn" && this.gates.get(paneId)?.committed === true)\n',
  },
  "native-overtakes": {
    what: "a native submission bypasses unsent messages as well as the committed turn",
    find: '    return (queue === "next-turn" && this.gates.get(paneId)?.committed === true)',
    put: '    if (queue === "native") return false;\n    return (queue === "next-turn" && this.gates.get(paneId)?.committed === true)',
  },
  "lost-end-ends-wait": {
    what: "turnOver() ends the Enter's wait when the turn's end can no longer be told, though no status showed that turn to finish",
    find: "    else if (!turn.gate.sawWorking) turn.gate.deadline = this.now() + this.startTimeoutMs;\n",
    put: "    else this.gates.delete(paneId);\n",
  },
};

let scratch: string | null = null;
export function cleanup(): void { if (scratch !== null) rmSync(scratch, { recursive: true, force: true }); scratch = null; }
/** The class as it is in the repo, or a patched copy of it. Nothing is written under the repo. */
export async function loadClass(variant?: string): Promise<InstClass> {
  if (variant === undefined) return ((await import(SOURCE)) as { PendingInputs: InstClass }).PendingInputs;
  const edit = VARIANTS[variant];
  if (!edit) throw new Error(`no variant named ${variant}`);
  const source = readFileSync(SOURCE, "utf8");
  if (source.split(edit.find).length !== 2) throw new Error(`variant ${variant}: its text is not in apps/host/panes/pending-input.ts exactly once. The code changed: bring the variant up to date`);
  if (scratch === null) { mkdirSync(tmpdir(), { recursive: true }); scratch = mkdtempSync(join(tmpdir(), "verify-turn-gate-")); }
  const file = join(scratch, `${variant}.ts`);
  writeFileSync(file, source.replace(edit.find, edit.put).replace(/from "(\.\.?\/[^"]+)"/g, (_all, path: string) => `from ${JSON.stringify(resolve(dirname(SOURCE), path))}`));
  return ((await import(file)) as { PendingInputs: InstClass }).PendingInputs;
}

// ---- the saved state ----------------------------------------------------------------------------------------

interface Task {
  /** the pane id the task was started for: its lane (apps/host/core/input.ts serialize), and the id its calls name */
  lane: string;
  kind: "auto" | "steer" | "submit";
  id: string;
  owner: string;
  pc: string;
  /** PendingInputs.mark() as taken, and whether a status event came since (the explorer's own count) */
  mark: number; fresh: boolean;
  /** a clientSnapshot is being read; `over` is the status of an event applied during the read, which wins (CompletionTracker.readSnapshot) */
  reading: boolean; over: St | null; ctx: St | null;
  /** when that read was made, on the count of World.seq: for a status an event supplied, when herdr read that status */
  at: number; overAt: number;
  /** its connection's lease or its pane is gone: the next check refuses */
  lost: boolean;
  hold: boolean; steering: boolean; statusAtRead: string;
  /** PendingInputs.mark() as the read before the Enter (or Codex app-server steer) began */
  enterMark: number;
  /** Codex app-server steer was already tried and handed back to the terminal path (nativeItem omitted on retry) */
  rpcTried?: boolean;
  /** the agent ended the turn this send's request became before the server's answer came */
  turnEnded?: boolean;
}
/** What herdr answers a second look with: its status, when it was read, its turn mark, and what that mark proves (World.worked, World.rested). */
interface Reading { s: St; at: number; m: number; worked: number; rested: number }
interface World {
  /** how many of the run's `via` steps the path has taken */
  via: number;
  c: { records: { id: string; o: string; p: string; f: boolean; s: string; rq: number; mv: boolean; ro: boolean }[]; statuses: [string, St][]; events: [string, number][]; gates: [string, Gate][];
    /** PendingInputs.turns: whether the turn's wait is still the gate the pane has, or one that is gone or was replaced */
    turns: [string, "gate" | "gone"][] };
  /** what the agent does: its turn (`base`: one this queue did not start), and Enters that wait in its own queue */
  turn: null | "base" | "queue"; aq: string[]; blocked: boolean;
  /** herdr's reading of it, and the status events sent and not yet applied: each with when it was read and the pane id it names */
  h: St; q: { s: St; at: number; p: string }[];
  /** the turn mark herdr's reading carries now (Config.marks), 0 where it has none: herdr-core has one from the start */
  mark: number;
  /** when herdr last read the agent at work, and last at rest, before a change to something else: what a moved mark can prove */
  worked: number; rested: number;
  /**
   * The second looks at a pane (turn-looks.ts readTurnAgain, one at a time each) that herdr was asked for and the queue was not
   * told yet: whether it is still the one the pane's gate looks for, whether the class takes its answer as evidence
   * (`counts`), and what herdr answered once it has. `own`: no Enter was committed since herdr was asked, and in a free run,
   * which has no times, the last Enter's send was over by then and nothing else was read either
   */
  looks: { p: string; current: boolean; counts: boolean; own: boolean; got?: Reading; /** what the class keeps with it (`told`), while a look may still get no answer */ told?: number }[];
  /** how many looks got no answer (Config.noAnswers) */
  noAnswers: number;
  /** a reconcile's snapshot, read and not yet told to the queue as its baseline */
  base: null | { s: St; at: number; p: string; stale?: true }; baselines: number;
  /** counts the readings of the agent and the commits, so that which came first can be told */
  seq: number;
  pane: string; gone: boolean; moved: boolean;
  tasks: Task[];
  used: number; others: number; blocks: number;
  /**
   * the rule's own record: Enters committed whose turn's start and end have not been seen since. `since` is the commit,
   * `last` the reading last counted: a status read before either says nothing of the turn
   */
  waits: { by: string; need: string; timed: boolean; late: boolean; restart: boolean; since: number; last: number }[];
  /** a free run: an event told a question, or no agent, since the last commit, while a Codex restart's interruption is awaited */
  asked: boolean;
  /** the class's gate had a start deadline when the start timeout passed: its end by the timer is that timeout's */
  expiredGate: boolean;
  /**
   * The queue waits for a turn's end Codex's own server tells (PendingInputs.awaitTurn): `by` is the Enter that turn was
   * taken as, null for a turn the queue did not start; `over`, that the agent has ended that turn
   */
  told: null | { by: string | null; over: boolean };
  /**
   * A queued send refused for a dialog Claude's PID record names (pending.ts waitForClaudeDialog): the pane's id, the
   * mark the refusal read, and the status the queue had before it read the pane blocked. Its record is read again later
   */
  dialog: null | { id: string; lane: string; mark: number; before: St };
}
const NAMES = ["X", "Y", "Z", "W"];
const IDENTITY = { agent: "agent", terminalId: "t", session: null };
const TIMEOUT = 10;
const F = (code: string): Fault => ({ code, message: code });

class Violation extends Error { constructor(readonly rule: Rule, readonly why: string) { super(why); } }

export interface Result { config: Config; states: number; ms: number; /** breaks whose path lacked the `via` steps */ passed: number; broken: null | { rule: Rule; why: string; steps: { label: string; after: string }[] } }

/**
 * The 64-bit hashes of the states seen, in typed arrays (two 32-bit halves a slot, linear probing): about 12 bytes a
 * hash, where a Set of bigints holds an object and an entry for each. The same hashes as before, so the same states.
 */
class HashSet {
  private hi = new Uint32Array(1 << 20);
  private lo = new Uint32Array(1 << 20);
  private used = new Uint8Array(1 << 20);
  private count = 0;

  /** adds `hash`, an unsigned 64-bit Bun.hash value; false when it was already there. Its key is the value mod 2^64, so `7` and
   * `7n` are one key here: fine for Bun.hash, which returns one form for one value, not for a caller that mixes them */
  add(hash: number | bigint): boolean {
    const value = BigInt.asUintN(64, BigInt(hash));
    const hi = Number(value >> 32n), lo = Number(value & 0xffff_ffffn);
    if (!this.put(hi, lo)) return false;
    if (++this.count * 4 > this.used.length * 3) this.grow();
    return true;
  }

  private put(hi: number, lo: number): boolean {
    const mask = this.used.length - 1;
    for (let slot = (lo ^ Math.imul(hi, 0x9e37_79b1)) & mask; ; slot = (slot + 1) & mask) {
      if (this.used[slot] === 0) { this.used[slot] = 1; this.hi[slot] = hi; this.lo[slot] = lo; return true; }
      if (this.hi[slot] === hi && this.lo[slot] === lo) return false;
    }
  }

  private grow(): void {
    const { hi, lo, used } = this;
    this.hi = new Uint32Array(used.length * 2); this.lo = new Uint32Array(used.length * 2); this.used = new Uint8Array(used.length * 2);
    for (let slot = 0; slot < used.length; slot++) if (used[slot] === 1) this.put(hi[slot]!, lo[slot]!);
  }
}

export async function explore(config: Config, limit = 60_000_000): Promise<Result> {
  const started = performance.now();
  const Class = await loadClass(config.variant);
  let clock = 0;
  let nextId = "";
  const checks = (rule: Rule): boolean => config.rules.includes(rule);
  if (config.free ? config.looks === "at once" : config.looks === "none") throw new Error(`${config.name}: a free run has no reading of herdr's to answer with at once, and with an agent described its turns show by the looks alone`);
  if (config.lateEvents && config.looks !== "apart") throw new Error(`${config.name}: where events come late, so do the looks`);
  if (config.noAnswers > 0 && (config.free || config.looks !== "apart")) throw new Error(`${config.name}: a look can get no answer only where it is a step of its own, and what was told meanwhile has a bound only with an agent described`);
  if (config.free && checks("NoAutomaticEnterIntoQueuedTurn")) throw new Error(`${config.name}: a free run has no agent to ask NoAutomaticEnterIntoQueuedTurn of`);

  /** the looks under way as the class knows them, by pane, and the panes it asked to be read since the state was restored */
  const looking = new WeakMap<Inst, { tokens: Map<string, object>; wanted: Set<string> }>();
  /** the steps of a send that has committed its Enter and is not over */
  const COMMITTED = ["committed", "entered", "loop", "escaping", "escape_late", "escaped", "rpc_sent", "rpc_wait", "turn sent"];
  const onItsWay = (w: World, pane: string): boolean => w.tasks.some((task) => task.lane === pane && COMMITTED.includes(task.pc));
  const restore = ({ c, looks }: Pick<World, "c" | "looks">): Inst => {
    clock = 0;
    const inst = new Class(() => {}, () => clock, TIMEOUT, () => nextId, () => false, () => 0);
    for (const r of c.records) {
      const rec: Rec = { owner: r.o, paneId: r.p, lease: null, identity: IDENTITY, inFlight: r.f,
        message: { id: r.id, request_id: r.rq, text: r.id, state: r.s, created_at: "", ...(r.s === "held" || r.s === "uncertain" ? { error: F("x") } : {}) } };
      inst.records.set(r.id, rec);
      if (r.mv) inst.movedInFlight.add(rec);
      if (r.ro) inst.reviewOnly.add(rec);
    }
    for (const [pane, status] of c.statuses) inst.statuses.set(pane, status);
    for (const [pane, count] of c.events) inst.events.set(pane, count);
    for (const [pane, gate] of c.gates) inst.gates.set(pane, { ...gate, ...(gate.told ? { told: gate.told.map((one) => ({ ...one })) } : {}) });
    for (const [pane, of] of c.turns) inst.turns.set(pane, { gate: (of === "gate" ? inst.gates.get(pane) : undefined) ?? { by: "", committed: true, sawWorking: false, completed: false, deadline: null } });
    const asks = { tokens: new Map<string, object>(), wanted: new Set<string>() };
    for (const look of looks) {
      const token = { evidence: look.counts, told: look.told ?? 0 }, gate = inst.gates.get(look.p);
      asks.tokens.set(look.p, token);
      if (look.current && gate) gate.looking = token;
    }
    inst.wanted = (pane) => { asks.wanted.add(pane); };
    looking.set(inst, asks);
    return inst;
  };
  /** The fields that decide what the class does next. Clock values and event counts are kept only as far as they compare. */
  const save = (inst: Inst, w: World): void => {
    if (inst.closed.size > 0) throw new Error("the explorer does not save closed owners");
    // a held-copy send the class retains is settled by the end of its step, and its row is then gone or uncertain: no
    // later step sends that copy again, so the retained entry decides nothing more and is not saved
    for (const sent of inst.resends.values()) if (sent.settledAt === null) throw new Error("the explorer does not save a held-copy send still under way");
    // a mark is the pane's event count as it was (1), or one that count has left behind for good (-1). A count of 0 is a
    // pane no event was applied to, or one forget() reset: a mark of 0 taken before the reset reads current again, as in the class
    const events: [string, number][] = [];
    for (const task of w.tasks) {
      const count = inst.events.get(task.lane) ?? 0;
      task.mark = task.mark !== count ? -1 : count === 0 ? 0 : 1;
      task.enterMark = task.enterMark !== count ? -1 : count === 0 ? 0 : 1;
      // what a send's last read said is kept while a step of it still goes by that: each of these is written again before it is read
      const goesBy = (...pcs: string[]): boolean => pcs.includes(task.pc);
      if (!goesBy("read", "read1")) { task.mark = -1; task.fresh = false; }
      if (!goesBy("read2", "rpc_read", "rpc_loaded")) task.enterMark = -1;
      if (!goesBy("read", "read1", "read2", "rpc_read", "loop")) task.ctx = null;
      if (!goesBy("read", "read1", "read2", "rpc_read", "rpc_loaded", "loop")) task.at = 0;
      if (!goesBy("loop", "escaping")) task.statusAtRead = "";
      if (!goesBy("sclaimed")) delete task.rpcTried;
    }
    if (w.dialog) {
      const count = inst.events.get(w.dialog.lane) ?? 0;
      w.dialog.mark = w.dialog.mark !== count ? -1 : count === 0 ? 0 : 1;
    }
    for (const pane of [...inst.events.keys()].sort()) if ((inst.events.get(pane) ?? 0) > 0) events.push([pane, 1]);
    if (w.waits.length === 0) w.expiredGate = false;
    // readings and commits keep their order, not their numbers. One made no later than the first commit still waited for says
    // nothing of any wait, now or later (evidence): all of those are one
    const first = Math.min(...w.waits.map((wait) => wait.since));
    const times = [...new Set([...w.q.map((event) => event.at), w.worked, w.rested, ...w.looks.flatMap(({ got }) => (got ? [got.at, got.worked, got.rested] : [])), ...w.waits.flatMap((wait) => [wait.since, wait.last]), ...w.tasks.flatMap((task) => [task.at, task.overAt])])]
      .filter((time) => time > 0 && time >= first).sort((a, b) => a - b);
    const rank = (time: number): number => (time <= 0 || time < first ? 0 : times.indexOf(time) + 1);
    for (const event of w.q) event.at = rank(event.at);
    // a baseline is told as asked for before every commit: when it was read decides nothing (its step below)
    if (w.base) w.base.at = 0;
    for (const wait of w.waits) { wait.since = rank(wait.since); wait.last = rank(wait.last); }
    for (const task of w.tasks) { task.at = rank(task.at); task.overAt = rank(task.overAt); }
    w.worked = rank(w.worked); w.rested = rank(w.rested);
    for (const { got } of w.looks) if (got) { got.at = rank(got.at); got.worked = rank(got.worked); got.rested = rank(got.rested); }
    w.seq = times.length;
    // turn-looks.ts readTurnAgain: a pane the class wants read again is read at once, or once the read under way was told
    const asks = looking.get(inst)!;
    if (config.looks === "apart") for (const [pane, gate] of inst.gates) if ((gate.marks || (gate.wants && !gate.sending)) && !w.looks.some((look) => look.p === pane)) {
      if (!asks.wanted.has(pane)) throw new Error("the class wants a second look and has asked nobody for it");
      const token = inst.look(pane);
      if (token === null) continue;
      asks.tokens.set(pane, token);
      w.looks.push({ p: pane, current: true, counts: (token as { evidence: boolean }).evidence, own: !config.free || !onItsWay(w, pane) });
    }
    // what was told since herdr's last answer decides something only where a look may still get none (PendingInputs.unanswered)
    const mayMiss = w.noAnswers < config.noAnswers;
    for (const look of w.looks) { delete look.told; if (mayMiss && inst.gates.get(look.p)?.looking === asks.tokens.get(look.p)) look.told = (asks.tokens.get(look.p) as { told: number }).told; }
    for (const look of w.looks) { look.current = inst.gates.get(look.p)?.looking === asks.tokens.get(look.p); look.counts &&= look.current; }
    w.looks.sort((a, b) => a.p.localeCompare(b.p));
    // turn marks are only ever compared as the same or not: they are named by where they stand first
    const names = new Map<number, number>();
    const name = (mark: number): number => { if (mark <= 0) return mark; if (!names.has(mark)) names.set(mark, names.size + 1); return names.get(mark)!; };
    for (const gate of [...inst.gates.values()]) if (gate.mark != null) gate.mark = name(gate.mark);
    for (const { got } of w.looks) if (got) got.m = name(got.m);
    w.mark = name(w.mark);
    w.c = {
      records: [...inst.records.values()].map((r) => ({ id: r.message.id, o: r.owner, p: r.paneId, f: r.inFlight, s: r.message.state, rq: r.message.request_id, mv: inst.movedInFlight.has(r), ro: inst.reviewOnly.has(r) })),
      statuses: [...inst.statuses].sort(([a], [b]) => a.localeCompare(b)),
      events,
      gates: [...inst.gates].sort(([a], [b]) => a.localeCompare(b)).map(([pane, gate]) => [pane, {
        by: gate.by, committed: gate.committed, sawWorking: gate.sawWorking, completed: gate.completed,
        deadline: gate.deadline === null ? null : Math.max(0, gate.deadline - clock), ...(gate.restart ? { restart: gate.restart } : {}),
        ...(gate.joined !== undefined ? { joined: Math.max(0, gate.joined - clock) } : {}), ...(gate.lenient ? { lenient: true as const } : {}),
        // when it was committed, only as far as a baseline compares it: every baseline here is told as asked before it
        ...(gate.since !== undefined ? { since: 0 } : {}),
        ...(gate.mark !== undefined ? { mark: gate.mark } : {}), ...(gate.passed && gate.restart ? { passed: true as const } : {}),
        // where nobody looks these decide nothing; a look taken at once leaves one wanted only until the send is over
        ...(gate.sending && config.looks !== "none" ? { sending: true as const } : {}), ...(gate.marks && config.looks === "apart" ? { marks: true as const } : {}),
        ...(gate.wants && (config.looks === "apart" || (gate.sending && config.looks === "at once")) ? { wants: true as const } : {}),
        // expire() alone reads both, while a restart is awaited, and `asked` only beside `passed`, which only an interruption's wait can get
        ...(gate.asked && gate.restart && (gate.passed || gate.restart === "interruption") ? { asked: true as const } : {}),
        // told before or after the window of a turn a Send now joined, which starts again as its send is over (`sent`)
        ...(gate.told && mayMiss ? { told: gate.told.map(({ status, at }) => ({ status, at: gate.joined !== undefined && (gate.sending || at < gate.joined) ? -1 : 2 * TIMEOUT })) } : {}),
        ...(gate.byEvents ? { byEvents: true as const } : {}),
      }]),
      // a turn's wait that is gone or was replaced decides nothing more when the turn is over: only whether the pane still has it
      turns: [...inst.turns].sort(([a], [b]) => a.localeCompare(b)).map(([pane, turn]) => [pane, inst.gates.get(pane) === turn.gate ? "gate" : "gone"]),
    };
  };

  // ---- the rule's own record (it never reads a gate) ------------------------------------------------------
  const resting = (status: St | null): boolean => status === "idle" || status === "done";
  /** The count of readings and commits. A free run has no agent to read: each status is what the agent does as it is applied. */
  const now = (w: World): number => (config.free ? 0 : ++w.seq);
  /**
   * A status of the agent's pane that reached the class, read at `at`. It counts for an Enter only when it was read
   * after that Enter's commit and not before a reading already counted for it.
   */
  const evidence = (w: World, status: St, at: number): void => {
    if (config.free) for (const look of w.looks) look.own = false;
    for (const wait of w.waits) {
      if (!config.free && (at <= wait.since || at < wait.last)) continue;
      if ((wait.need[0] === "W" && status === "working") || (wait.need[0] === "R" && resting(status))) { wait.need = wait.need.slice(1); wait.last = at; }
    }
    w.waits = w.waits.filter((wait) => wait.need.length > 0);
    if (!w.waits.some((wait) => wait.need === "RWR")) w.asked = false;
  };
  /**
   * An Enter is about to be typed (PendingInputs.committing). Its caller's last read of the pane, made after every
   * earlier Enter, is evidence for those too: at work for a steering caller, at rest for one that starts a turn.
   */
  const committed = (w: World, task: Task, mode: "start" | "steer" | "restart"): void => {
    evidence(w, mode === "start" ? config.rest : "working", task.at);
    w.waits = w.waits.filter((wait) => wait.by !== task.id);
    const since = now(w);
    w.expiredGate = false;
    w.asked = false;
    for (const look of w.looks) look.own = false;
    w.waits.push({ by: task.id, need: mode === "start" ? "WR" : mode === "steer" ? "R" : "RWR", timed: mode !== "steer", late: false, restart: mode === "restart", since, last: since });
  };
  /** The wait may end without its evidence only where every message that waited is handed to the user. */
  const handOver = (w: World, inst: Inst): void => {
    if (![...inst.records.values()].some((r) => r.paneId === w.pane && r.message.state === "queued")) w.waits = [];
  };
  const inFlight = (inst: Inst, pane: string): boolean => [...inst.records.values()].some((r) => r.paneId === pane && r.inFlight);
  /** A message sent to the queue is typed at once only where nothing waits: a turn's end Codex's server is to tell is such a wait (waiting). */
  const atOnceBehindToldTurn = (w: World, task: Task): void => {
    if (checks("QueueWaitsForTurnEvidence") && task.lane === w.pane && w.told !== null) throw new Violation("QueueWaitsForTurnEvidence", `${task.id}, sent to the queue, was typed at once while Codex's server has not told the end of the turn it runs`);
  };
  /** The agent's turn ends: also the one a wait is for, or a request still to be answered became. */
  const ended = (w: World): void => {
    w.turn = null;
    if (w.told) w.told.over = true;
    for (const task of w.tasks) if (task.pc === "turn sent") task.turnEnded = true;
  };
  /** Codex's own server says its thread runs no turn: only then does it take a message as a new one (Connection.startTurn). */
  const serverAtRest = (w: World): boolean => config.free || (w.turn === null && w.aq.length === 0);
  /**
   * pending.ts behindCodexTurn: the queue goes behind a turn whose end Codex's own server tells. `by`: the Enter that turn
   * was taken as. Its start is the server's word, so no start timeout runs for it; and the server ran no turn when it took
   * the message, so every earlier Enter's turn is over
   */
  const awaits = (w: World, inst: Inst, lane: string, by: string | null, over = false): void => {
    inst.awaitTurn(lane);
    if (lane !== w.pane) return;
    w.told = { by, over };
    if (by === null) return;
    w.waits = w.waits.filter((wait) => wait.by === by);
    for (const wait of w.waits) { wait.timed = false; wait.late = false; }
  };
  /** The turn the queue waits behind ended, as Codex's server `said`, or its end can no longer be told (PendingInputs.turnOver). */
  const turnOver = (w: World, inst: Inst, said: boolean): void => {
    const wait = inst.turns.get(w.pane);
    if (wait !== undefined) inst.turnOver(w.pane, wait, said);
    const by = w.told?.by ?? null;
    w.told = null;
    if (said) w.waits = w.waits.filter((open) => open.by !== by);
    // not told: the Enter's wait is by the statuses again, with a start timeout from now
    else for (const open of w.waits) if (open.by === by && open.need.includes("W")) { open.timed = true; open.late = false; }
  };

  // ---- turn marks (apps/host/panes/turn-mark.ts) --------------------------------------------------------------
  /** turnMark of herdr's reading once it goes from `before` to `after`; a new number is one no other mark has (save names them again) */
  const markAfter = (mark: number, before: St, after: St): number => {
    const NEW = 1_000;
    if (config.marks === "none") return 0;
    if (config.marks === "turn") return before === "working" ? NEW : mark;
    return after === "working" || (resting(after) && (before === "working" || before === "blocked")) ? NEW : 0;
  };
  /**
   * The second look reached the queue. It is a reading made after its event, and its mark tells what herdr read in between:
   * work the agent has left since, or a rest it has left since, each as late as herdr read it so
   */
  const looked = (w: World, got: Reading): void => {
    if (config.marks !== "none") for (const [status, at] of ([["working", got.worked], [config.rest, got.rested]] as [St, number][]).sort(([, a], [, b]) => a - b)) if (at > 0) evidence(w, status, at);
    evidence(w, got.s, got.at);
  };

  /** herdr's reading of the pane as it is now, for a second look */
  const reading = (w: World): Reading => ({ s: w.h, at: ++w.seq, m: w.mark, worked: w.worked, rested: w.rested });
  /** PendingInputs.reread, as turn-looks.ts readTurnAgain calls it with herdr's answer */
  const reread = (w: World, inst: Inst, pane: string, token: object, status: St, mark: number): void => {
    const before = inst.mark(pane);
    inst.reread(pane, token, status, mark === 0 ? null : mark);
    // a read under way across it is not told to the queue either (observe), as across an event
    if (inst.mark(pane) !== before) for (const task of w.tasks) if (task.lane === pane) task.fresh = false;
  };
  /** `looks: "at once"`: the look a step wanted is answered and told before anything else happens. */
  const lookAtOnce = (w: World, inst: Inst): void => {
    if (config.looks !== "at once" || w.gone) return;
    for (let token = inst.look(w.pane); token !== null; token = inst.look(w.pane)) {
      const got = reading(w);
      reread(w, inst, w.pane, token, got.s, got.m);
      looked(w, got);
    }
  };

  // ---- steps ------------------------------------------------------------------------------------------------
  const STATUSES: St[] = ["working", config.rest, "blocked"];
  /** a free status event can also be herdr reading no agent in the pane (it left): `unknown` (#4144) */
  const EVENTS: St[] = [...STATUSES, "unknown"];
  const statusOf = (w: World): St => (w.blocked ? "blocked" : w.turn !== null ? "working" : config.rest);
  const item = (inst: Inst, id: string): Rec => inst.records.get(id) ?? { owner: "", paneId: "", lease: null, identity: IDENTITY, inFlight: false, message: { id, request_id: 0, text: id, state: "gone", created_at: "" } };
  const end = (w: World, task: Task): void => { w.tasks = w.tasks.filter((other) => other !== task); };
  /** What the agent does with an Enter (the explorer's description, not Ovis code). */
  const enterLands = (w: World, task: Task | null, inQueue: boolean): void => {
    if (config.free) return;
    if (task?.kind === "auto" && checks("NoAutomaticEnterIntoQueuedTurn") && (w.turn === "queue" || w.aq.length > 0)) {
      throw new Violation("NoAutomaticEnterIntoQueuedTurn", `${task.id}'s Enter was typed by the queue while the agent ${w.turn === "queue" ? "is on" : "has yet to begin"} the turn of a message this queue sent before it`);
    }
    if (w.turn === null && w.aq.length === 0) w.turn = task === null ? "base" : "queue";
    else if (task === null) return;
    else if (w.turn === null || inQueue) w.aq.push(task.id);
    else w.turn = "queue";
  };
  // pending-dispatch.ts keeps the original pane id across the await, even when the row itself has moved.
  const holdSteer = (w: World, inst: Inst, task: Task): void => {
    inst.holdQueued(task.lane, F("pending_target_changed"));
    inst.settle(item(inst, task.id), F("pending_target_changed"), false, false);
    if (task.pc === "rpc_wait" && task.lane === w.pane) handOver(w, inst);
    end(w, task);
  };
  const uncertain = (w: World, inst: Inst, task: Task): void => {
    // dispatchPending settles submit_changed as uncertain when the write may have reached the agent.
    inst.settle(item(inst, task.id), F("submit_changed"), true, false);
    end(w, task);
  };
  /**
   * codex-steering.ts interruptCodexSteering answers "unconfirmed" for a Codex Send now on the terminal: its Enter (or
   * Escape) went, nothing proves Codex took this message, and dispatchPending settles it uncertain with keepTurnGate
   * ("preserve-turn"): the row waits for review while its turn's gate stays and the rest of the queue keeps its order
   */
  const unconfirmed = (w: World, inst: Inst, task: Task): void => {
    inst.settle(item(inst, task.id), F("submit_changed"), "preserve-turn", false);
    end(w, task);
  };
  const observe = (w: World, inst: Inst, task: Task, status: St): void => {
    inst.observe(task.lane, status, task.mark);
    if (task.fresh && task.lane === w.pane) evidence(w, status, task.at);
  };

  type Step = [label: string, run: (w: World, inst: Inst, task: Task) => void | Promise<void>, task?: number];
  const steps = (w0: World, inst0: Inst): Step[] => {
    const out: Step[] = [];
    const free = (lane: string): boolean => !w0.tasks.some((task) => task.lane === lane);
    const live = !w0.gone;
    // the agent begins a turn it has in its own queue before the user's next action, and well within the start timeout
    const starting = w0.turn === null && w0.aq.length > 0;
    // and so is every status event herdr has sent, unless the run lets events come late
    const arrived = w0.q.length === 0 && w0.looks.length === 0;
    const told = config.free || config.lateEvents || arrived;
    const fresh = (kind: Task["kind"], id: string, owner: string, pc: string, lane: string): Task =>
      ({ lane, kind, id, owner, pc, mark: 0, fresh: false, reading: false, over: null, ctx: null, at: 0, overAt: 0, lost: false, hold: false, steering: false, statusAtRead: "", enterMark: -2 });

    // a status event names its pane: one sent for the id a pane had before it moved is applied to that id
    // `heard`: an event of herdr's, which the queue reads the pane again for (status.ts reportStatus); else a status Ovis read itself
    const applied = (w: World, inst: Inst, status: St, at: number, pane: string, heard: boolean, tracked = true): void => {
      if (heard) inst.heard(pane, status); else inst.status(pane, status);
      if (pane === w.pane && !(config.free && heard)) evidence(w, status, at);
      // collector.ts: a reconcile's baseline is not told for a pane with an event since its snapshot was asked for
      if (tracked && w.base !== null && w.base.p === pane) w.base.stale = true;
      for (const task of w.tasks) if (task.lane === pane) { task.fresh = false; if (task.reading && tracked) { task.over = status; task.overAt = at; } }
    };
    if (config.free) for (const status of EVENTS) {
      out.push([`a status Ovis read itself is told: ${status}`, (w, inst) => applied(w, inst, status, 0, w.pane, false)]);
      // an event alone says nothing of the turn: it is the look taken for it that the rule's record counts
      if (config.looks === "apart") out.push([`status event applied: ${status}`, (w, inst) => {
        applied(w, inst, status, 0, w.pane, true);
        if ((status === "blocked" || status === "unknown") && w.waits.some((wait) => wait.need === "RWR")) w.asked = true;
      }]);
    }
    // ---- the agent and herdr (described, not Ovis code) ----
    else {
      // nothing more is read of a pane that has ended: only the events already sent still arrive
      if (!w0.gone) {
        const waits = config.slowEnter === "herdr alone" && w0.tasks.some((task) => task.pc === "committed");
        if (!waits && w0.turn !== null && !w0.blocked && (w0.aq.length === 0 || config.ownQueue)) out.push(["the agent's turn ends", (w) => { ended(w); }]);
        if (!waits && w0.turn !== null && w0.aq.length > 0) out.push(["the agent takes what waits in its own queue into the turn at work", (w) => { w.turn = "queue"; w.aq = []; }]);
        if (!waits && w0.turn === null && w0.aq.length > 0) out.push(["the agent starts a turn with what waits in its own queue", (w) => { w.turn = "queue"; w.aq = []; }]);
        if (!waits && w0.turn === null && w0.aq.length === 0 && w0.others < config.others) out.push(["something else starts a turn", (w) => { w.turn = "base"; w.others++; }]);
        if (!waits && w0.turn !== null && !w0.blocked && w0.blocks < config.blocks) out.push(["the agent stops to ask", (w) => { w.blocked = true; w.blocks++; }]);
        if (!waits && w0.blocked) out.push(["the agent is answered and works on", (w) => { w.blocked = false; }]);
        if (statusOf(w0) !== w0.h && w0.q.length < 4) out.push([`herdr reads the agent ${statusOf(w0)}`, (w) => {
          const before = w.h, at = ++w.seq;
          w.h = statusOf(w); w.q.push({ s: w.h, at, p: w.pane });
          w.mark = markAfter(w.mark, before, w.h);
          // herdr read the state it leaves until now
          if (config.marks !== "none") { if (before === "working") w.worked = at; else if (resting(before)) w.rested = at; }
        }]);
        // collector.ts reconcile reads the agent. For the native agents modeled here,
        // status-collector.ts passes every baseline that no later event superseded.
        if (config.baseline && w0.base === null && w0.baselines < 1) out.push([`a reconcile reads the pane ${w0.h}`, (w) => { w.base = { s: w.h, at: ++w.seq, p: w.pane }; w.baselines++; }]);
      }
      // apps/host/core/status.ts reportStatus: pending.status(paneId, ...), then drainPending
      if (w0.q.length > 0) out.push([`status event applied: ${w0.q[0]!.s}`, (w, inst) => { const event = w.q.shift()!; applied(w, inst, event.s, event.at, event.p, true); }]);
      if (w0.base !== null) out.push([`the reconcile's reading is told to the queue as its baseline: ${w0.base.s}`, (w, inst) => {
        const base = w.base!;
        w.base = null;
        // status-collector.ts onBaseline: PendingInputs.baseline, for a pane with no event since the snapshot was asked for
        // asked for before any commit of the class's clock (gates are saved as committed at 0) and after no reading the class
        // keeps (readAt is not saved): the class takes it as the pane's status under an open wait, and as a snapshot read
        // with none. Its other cases (asked after the Enter, or before a later reading) are the unit tests' of
        // apps/host/core/pending-turn-gate.test.ts
        if (base.stale) return;
        const before = inst.mark(base.p);
        inst.baseline(base.p, base.s, -1);
        // a read under way across it is not told to the queue (observe), as across an event
        if (inst.mark(base.p) !== before) for (const task of w.tasks) if (task.lane === base.p) task.fresh = false;
      }]);
    }

    // ---- turn-looks.ts readTurnAgain: agent.get, answered and then told to the queue, or that no answer came to go by ----
    w0.looks.forEach((look0, at) => {
      const tell = (w: World, inst: Inst, status: St, mark: number): void => {
        const asks = looking.get(inst)!, look = w.looks.splice(at, 1)[0]!;
        reread(w, inst, look.p, asks.tokens.get(look.p)!, status, mark);
        // the same read goes on while the class wants one
        asks.wanted.add(look.p);
      };
      if (w0.noAnswers < config.noAnswers) out.push(["the second look gets no answer the queue can go by", (w, inst) => {
        const asks = looking.get(inst)!, look = w.looks.splice(at, 1)[0]!;
        inst.unanswered(look.p, asks.tokens.get(look.p)!);
        w.noAnswers++;
        asks.wanted.add(look.p);
      }]);
      if (config.free) for (const status of EVENTS) for (const moved of [false, true]) {
        out.push([`the second look says ${status}${moved ? ", under another mark" : ""}`, (w, inst) => {
          tell(w, inst, status, moved ? 2 : 1);
          if (!look0.own) return;
          // work under another mark: the agent rested in between, or stopped to ask where an event told so
          if (moved && !(status === "working" && w.asked)) evidence(w, status === "working" ? config.rest : "working", 0);
          evidence(w, status, 0);
        }]);
      }
      else if (look0.got === undefined) out.push([`herdr answers the second look: ${w0.h}`, (w) => { w.looks[at]!.got = reading(w); }]);
      else out.push([`the second look is told to the queue: ${look0.got.s}`, (w, inst) => { tell(w, inst, look0.got!.s, look0.got!.m); looked(w, look0.got!); }]);
    });

    // ---- pending.ts waitForClaudeDialog: the dialog has closed. Unless the queue was told a status since the refusal, or its
    // message is no longer queued, the pane is read as it was before the refusal, then drainPending ----
    if (w0.dialog !== null) out.push(["the dialog has closed: read as before the refusal (observe at its mark)", (w, inst) => {
      const { id, lane, mark, before } = w.dialog!;
      w.dialog = null;
      if (inst.records.get(id)?.message.state === "queued" && inst.mark(lane) === mark && inst.current(lane) === "blocked") inst.observe(lane, before, mark, "dialog");
    }]);

    // ---- Codex's own server tells the awaited turn's end, or can no longer: pending.ts behindCodexTurn, then drainPending ----
    if (w0.told !== null && live) {
      if (config.free || w0.told.over) out.push(["Codex's server tells the awaited turn's end", (w, inst) => turnOver(w, inst, true)]);
      out.push(["Codex's server can no longer tell the awaited turn's end", (w, inst) => turnOver(w, inst, false)]);
    }

    // ---- what ends or moves the pane, or takes a connection's lease ----
    if (config.holds && live) for (const owner of config.owners) {
      if (![...inst0.records.values()].some((r) => r.owner === owner && (r.message.state === "queued" || r.inFlight)) && !w0.tasks.some((task) => task.owner === owner)) continue;
      // pending.ts holdPending: the authority is deleted, so every later authorizePending of that owner throws
      out.push([`${owner}'s page leaves the pane`, (w, inst) => { inst.hold(owner, w.pane); for (const task of w.tasks) if (task.owner === owner) task.lost = true; }]);
    }
    // terminal-process.ts ended(): holdPendingPane alone, which also takes every page's authority over the pane
    if (config.holds && live && ([...inst0.records.values()].some((r) => r.paneId === w0.pane && (r.message.state === "queued" || r.inFlight)) || w0.tasks.length > 0)) {
      out.push(["the pane's terminal restarts under its pages", (w, inst) => { inst.holdPane(w.pane, F("input_not_ready")); for (const task of w.tasks) task.lost = true; }]);
    }
    if (config.gone && live) out.push(["the pane ends", (w, inst) => {
      // status.ts paneGone: holdPendingPane, then pending.forget
      inst.holdPane(w.pane, F("pane_not_found")); inst.forget(w.pane);
      // the wait a look was for is gone with the pane's gate (forget): what herdr answers it decides nothing
      w.gone = true; w.told = null; w.looks = []; for (const task of w.tasks) task.lost = true;
      handOver(w, inst);
    }]);
    if (config.gone && live) out.push(["herdr is replaced: retire the old pane's input and leases", (w, inst) => {
      inst.replaced((pane, fault) => inst.holdPane(pane, fault));
      w.gone = true; w.told = null; w.base = null; w.q = []; w.looks = [];
      for (const task of w.tasks) task.lost = true;
      handOver(w, inst);
    }]);
    if (config.moves && live && !w0.moved) out.push(["herdr moves the pane under a new id", (w, inst) => {
      // pending.ts movePendingPane: holdPendingPane(from), then pending.move
      inst.holdPane(w.pane, F("pane_moved")); inst.move(w.pane, "q", F("pane_moved"));
      w.pane = "q"; w.moved = true; w.told = null; w.looks = []; for (const task of w.tasks) task.lost = true;
      handOver(w, inst);
    }]);
    // server-core.ts: pending.expire() every 100 ms. A wait whose start timeout passed ends once no send is on its way,
    // and only then: with no time passed since a commit the timer changes nothing
    // The class has one gate, the latest commit's: an earlier Enter's timeout ends nothing once a later one was committed
    const timedOut = (w: World, inst: Inst): void => {
      // an Enter committed over a Codex restart not yet seen to start carries that restart's wait in the class's gate
      const latest = w.waits.at(-1);
      const carried = latest && !latest.restart ? w.waits.slice(0, -1).reverse().find((wait) => wait.restart && wait.need.includes("W")) : undefined;
      const gate = carried ?? latest;
      if (gate?.late && gate.need.includes("W") && !inFlight(inst, w.pane)) handOver(w, inst);
    };
    if (inst0.gates.size > 0) out.push(["the 100 ms timer runs expire(), no time has passed", (w, inst) => { inst.expire(); timedOut(w, inst); if (w.expiredGate && !inst.gates.has(w.pane)) handOver(w, inst); }]);
    if ([...inst0.gates.values()].some((gate) => gate.deadline !== null && gate.deadline > 0) || w0.waits.some((wait) => wait.timed)) {
      // here the whole start timeout passes at once
      // and herdr reads what the agent does, and its status event is applied, well within it
      // a look asked for or under way is waited for a little longer (expire): herdr has answered it by then, or not in time
      const asked = [...inst0.gates.values()].some((gate) => gate.wants || gate.looking);
      if (config.free || (!starting && (arrived || config.pastTimeout) && w0.h === statusOf(w0))) for (const more of asked ? [0, LOOK_TIMEOUT_MS] : [0]) out.push([`the start timeout passes${more ? ", and what a look may take" : ""}`, (w, inst) => {
        w.expiredGate = inst.gates.get(w.pane)?.deadline != null;
        clock = TIMEOUT + more; inst.expire();
        for (const wait of w.waits) if (wait.timed) wait.late = true;
        // codex-steering.ts gives a Send now 1.5 s and asks that deadline of its key as it is written (`fresh`)
        if (!config.free) for (const task of w.tasks) if (task.pc === "escaping") task.pc = "escape_late";
        timedOut(w, inst);
        if (w.expiredGate && !inst.gates.has(w.pane)) handOver(w, inst);
      }]);
    }

    // ---- a submit that waits: pending.ts pendingFrames.submit, the `waits` branch ----
    if (live && !starting && told && free(w0.pane) && w0.used < config.messages) for (const owner of config.owners) for (const hold of [false, true]) {
      out.push([`${owner} sends ${NAMES[w0.used]} to ${hold ? "hold" : "queue"}: the pane is read`, (w, inst) => {
        const task = fresh("submit", NAMES[w.used++]!, owner, "read", w.pane);
        task.hold = hold; task.mark = inst.mark(w.pane); task.fresh = true; task.reading = true;
        w.tasks.push(task);
      }]);
    }
    // ---- the queue takes up the next message: pending.ts drainPending ----
    if (live && free(w0.pane) && inst0.next(w0.pane) !== null) {
      out.push([`the queue takes up ${inst0.next(w0.pane)!.message.id}`, (w, inst) => {
        const next = inst.next(w.pane)!;
        w.tasks.push(fresh("auto", next.message.id, next.owner, "picked", w.pane));
      }]);
    }
    // ---- Send now and Discard: pending.ts pendingFrames["pending-action"] ----
    if (live && !starting && told && free(w0.pane)) for (const r of inst0.records.values()) {
      if (r.paneId !== w0.pane || r.inFlight) continue;
      if (config.sendNow && (r.message.state === "queued" || r.message.state === "held") && (config.sendNowDuringRestart || !w0.waits.some((wait) => wait.restart && wait.need.includes("W")))) {
        out.push([`Send now on ${r.message.id}`, (w) => { w.tasks.push(fresh("steer", r.message.id, r.owner, "s0", w.pane)); }]);
      }
      out.push([`Discard ${r.message.id}`, (_w, inst) => { inst.discard(item(inst, r.message.id)); }]);
    }
    // ---- Native transcript confirms an uncertain row: pending.ts reconcileCodexDeliveries and reconcileAgyDeliveries -> PendingInputs.confirmRecorded ----
    // One step stands for both callers, each a task of the pane's lane (serialize) that calls confirmRecorded(item, ...)
    // once its read is over, with no await between: so only while no other task of the lane is under way (free), never
    // after the pane ended (holdPendingPane drops their receipts, and a read the end overtook confirms nothing: live),
    // and only for an uncertain row of the pane not on its way (Agy's: the uncertain row the "agy shows no queued row of
    // it to send now" step leaves). Neither confirms a row that moved, as its receipt went with the old id: offering
    // that too, this step asks more than the code does.
    if (live && free(w0.pane)) for (const r of inst0.records.values()) {
      if (r.paneId !== w0.pane || r.inFlight || r.message.state !== "uncertain") continue;
      out.push([`${r.message.id}: native transcript confirms it (confirmRecorded)`, (_w, inst) => { inst.confirmRecorded(item(inst, r.message.id), () => true); }]);
    }

    /**
     * sendCodexTextAsData's mayWrite commits right before turn/start (`committing(false, false, pending.mark(paneId))`), in
     * one stretch with the server's last look at its thread: the request reaches a Codex that runs no turn. Its answer is
     * awaited (`turn sent`)
     */
    const SENT_AS_TURN = "committing (a turn to start); the request reaches Codex's server, at rest";
    const sendAsTurn = (w: World, inst: Inst, task: Task): void => {
      inst.committing(item(inst, task.id), false, false, inst.mark(task.lane));
      committed(w, task, "start");
      enterLands(w, task, false);
      task.pc = "turn sent";
    };
    const taskSteps = (t0: Task, add: (label: string, run: Step[1]) => void): void => {
      const typist = t0.kind === "auto" ? "the queue" : t0.kind === "steer" ? "Send now" : "the submit";
      if (t0.reading) {
        // a free read says anything, whenever it is made: it is one step with what its caller does next
        if (config.free) for (const status of STATUSES) {
          taskSteps({ ...t0, ctx: status, reading: false, over: null }, (label, run) => add(`${typist} has read the pane ${status}; ${label}`, (w, inst, task) => { task.ctx = status; task.reading = false; task.over = null; return run(w, inst, task); }));
        }
        // status.ts clientSnapshot: herdr's answer, or the status of an event applied during the read
        else if (config.overtake || w0.q.length === 0) add(`${typist} has read the pane ${t0.over ?? w0.h}`, (w, _inst, task) => {
          task.at = task.over !== null ? task.overAt : ++w.seq;
          task.ctx = task.over ?? w.h; task.reading = false; task.over = null; task.overAt = 0;
        });
        return;
      }
      if (t0.kind === "submit" && t0.pc === "read") {
        const accept = (w: World, inst: Inst, task: Task): void => {
          observe(w, inst, task, task.ctx!);
          nextId = task.id;
          try { inst.enqueue(task.owner, task.lane, NAMES.indexOf(task.id) + 1, task.id, null, IDENTITY, task.hold); } catch { /* refused: pending_uncertain */ }
          end(w, task);
        };
        if (t0.lost || t0.ctx === "blocked") {
          add("the submit is refused", (w, _inst, task) => end(w, task));
          // pendingContext: Codex with its question queue collapsed counts as at work, whatever herdr reads
          if (!t0.lost && config.agent === "codex") add(`Codex's questions are collapsed: accepted to ${t0.hold ? "hold" : "queue"} (observe blocked, enqueue)`, accept);
        }
        else if (resting(t0.ctx) && !t0.hold && !inst0.waiting(t0.lane)) {
          add("nothing waits and the agent is at rest: typed at once, its Enter lands", (w, inst, task) => {
            if (config.atOnce && checks("NoAutomaticEnterIntoQueuedTurn") && w.waits.length > 0 && (w.turn === "queue" || w.aq.length > 0)) {
              throw new Violation("NoAutomaticEnterIntoQueuedTurn", `${task.id}, sent to the queue, was typed at once while the agent ${w.turn === "queue" ? "is on" : "has yet to begin"} the turn of ${w.waits[0]!.by}, whose wait is still open`);
            }
            // pending.ts: its committing, as a queued message's: PendingInputs.typedAtOnce
            atOnceBehindToldTurn(w, task);
            inst.typedAtOnce(task.lane, false);
            enterLands(w, null, false);
            inst.sent(task.lane);
            end(w, task);
          });
          // pending.ts: a drawn waiting card or active card wait at rest holds back typing at once and accepts the row held (never auto-drained into a post-card turn)
          add("waiting card holds back typing at once: accepted held (observe, enqueue held)", (w, inst, task) => {
            observe(w, inst, task, task.ctx!);
            nextId = task.id;
            try { inst.enqueue(task.owner, task.lane, NAMES.indexOf(task.id) + 1, task.id, null, IDENTITY, true); } catch { /* refused: pending_uncertain */ }
            end(w, task);
          });
        }
        else add(`accepted to ${t0.hold ? "hold" : "queue"} (observe ${t0.ctx}, enqueue)`, accept);
        // pending-frames.ts: pendingFrames.submit with queue_agent.
        if (config.free && checks("NativeQueuePreservesOrder") && !t0.lost && !t0.hold
          && t0.ctx !== "blocked" && !inst0.waiting(t0.lane, "native")) {
          add("submit to the agent's own queue", (w, inst, task) => {
            atOnceBehindToldTurn(w, task);
            for (const row of inst.records.values()) {
              if (row.paneId === task.lane && (row.inFlight || row.message.state === "queued" || (row.message.state === "uncertain" && !inst.reviewOnly.has(row)))) {
                throw new Violation("NativeQueuePreservesOrder", `${task.id} reached the agent before ${row.message.id} was settled`);
              }
            }
            inst.typedAtOnce(task.lane, task.ctx === "working");
            inst.sent(task.lane);
            end(w, task);
          });
        }
        // pending.ts: a send typed at once asks Codex's own server first (sendCodexTextAsData)
        if (config.served && !t0.lost && resting(t0.ctx) && !t0.hold && !inst0.waiting(t0.lane)) {
          add("Codex no longer proves the target thread: refused before turn/start", (w, _inst, task) => end(w, task));
          if (serverAtRest(w0)) add("nothing waits: typed at once as a turn, the request reaches Codex's server, at rest", (w, inst, task) => {
            if (config.atOnce && checks("NoAutomaticEnterIntoQueuedTurn") && w.waits.length > 0 && (w.turn === "queue" || w.aq.length > 0)) {
              throw new Violation("NoAutomaticEnterIntoQueuedTurn", `${task.id}, sent to the queue, was sent at once while the agent ${w.turn === "queue" ? "is on" : "has yet to begin"} the turn of ${w.waits[0]!.by}, whose wait is still open`);
            }
            atOnceBehindToldTurn(w, task);
            inst.typedAtOnce(task.lane, false);
            enterLands(w, null, false);
            task.pc = "turn sent";
          });
          if (config.free || w0.turn !== null) add("Codex's server says its thread runs a turn: queued behind that turn's end (enqueue)", (w, inst, task) => {
            awaits(w, inst, task.lane, null);
            nextId = task.id;
            try { inst.enqueue(task.owner, task.lane, NAMES.indexOf(task.id) + 1, task.id, null, IDENTITY, false); } catch { /* refused: pending_uncertain */ }
            end(w, task);
          });
        }
        return;
      }
      if (t0.kind === "auto" && t0.pc === "picked") {
        add("claimed by the queue", (w, inst, task) => {
          if (!inst.claim(item(inst, task.id), true)) { end(w, task); return; }
          if (checks("QueueWaitsForTurnEvidence") && w.waits.length > 0) throw new Violation("QueueWaitsForTurnEvidence", `the queue claimed ${task.id} while ${w.waits[0]!.by}'s turn has not been seen to ${w.waits[0]!.need.includes("W") ? "start" : "finish"}`);
          if (checks("QueueWaitsForTurnEvidence") && w.told !== null) throw new Violation("QueueWaitsForTurnEvidence", `the queue claimed ${task.id} while Codex's server has not told the end of the turn it runs`);
          task.pc = "claimed";
        });
        return;
      }
      if (t0.kind === "auto" && t0.pc === "claimed") {
        add("the queue reads the pane (mark taken)", (w, inst, task) => { task.mark = inst.mark(task.lane); task.fresh = true; task.reading = true; task.pc = "read1"; });
        return;
      }
      if (t0.kind === "auto" && t0.pc === "read1") {
        // dispatchPending: a refusal that only puts the send off is retried, unless hold() marked the message on its way
        const putOff = (code: string, status: St) => (w: World, inst: Inst, task: Task): void => {
          observe(w, inst, task, status);
          const left = item(inst, task.id).message.state === "uncertain";
          inst.settle(item(inst, task.id), F(left ? "pending_lease_lost" : code), false, !left);
          end(w, task);
        };
        if (t0.lost) add("refused, nothing typed: held", (w, inst, task) => { inst.settle(item(inst, task.id), F("pending_lease_lost"), false, false); end(w, task); });
        else if (t0.ctx === "working") add("the agent works again: put off (observe working)", putOff("pending_wait", "working"));
        else if (t0.ctx === "blocked") add("the agent waits for an answer: put off (observe blocked)", putOff("agent_blocked", "blocked"));
        else {
          add("pasted", (_w, _inst, task) => { task.pc = "pasted"; });
          // Includes sendCodexTextAsData losing the target before turn/start.
          add("refused before the paste: held", (w, inst, task) => { inst.settle(item(inst, task.id), F("pending_target_changed"), false, false); end(w, task); });
          add("a prompt is on the screen: put off (observe blocked)", putOff("agent_blocked", "blocked"));
          // claude-live-box.ts refuseClaudeDialog: Claude's record names a dialog (ClaudeDialogRefusal), and its record is read again later
          if (config.agent === "claude") add("Claude's record names a dialog: put off (observe blocked), its record read again later", (w, inst, task) => {
            const before = inst.current(task.lane);
            putOff("agent_blocked", "blocked")(w, inst, task);
            // a refusal while the wait runs is the one it answers from then on
            if (before !== undefined && inst.current(task.lane) === "blocked") w.dialog = { id: task.id, lane: task.lane, mark: task.mark, before };
          });
          // dispatchPendingText: Codex's own server is asked before anything is typed (sendCodexTextAsData)
          if (config.served) {
            if (told && serverAtRest(w0)) add(SENT_AS_TURN, sendAsTurn);
            // pending_wait with no status told: the wait is the turn's own end
            if (config.free || w0.turn !== null) add("Codex's server says its thread runs a turn: put off behind that turn's end", (w, inst, task) => {
              awaits(w, inst, task.lane, null);
              const left = item(inst, task.id).message.state === "uncertain";
              inst.settle(item(inst, task.id), F(left ? "pending_lease_lost" : "pending_wait"), false, !left);
              end(w, task);
            });
          }
          // dispatchPendingText: omp still starting, or a skill to type that found the agent at work: pending_wait with no observe
          add("put off with no status told", (w, inst, task) => {
            const left = item(inst, task.id).message.state === "uncertain";
            inst.settle(item(inst, task.id), F(left ? "pending_lease_lost" : "pending_wait"), false, !left);
            end(w, task);
          });
          // dispatchPending: a screen of Codex's own (`unannounced`) holds the message and, in the same step, what waits behind it
          if (config.agent === "codex") add("a screen of Codex's own has the input: held, with what waits behind it", (w, inst, task) => {
            inst.settle(item(inst, task.id), F("agent_blocked"), false, false);
            inst.holdPane(item(inst, task.id).paneId, F("agent_blocked"));
            end(w, task);
          });
        }
        return;
      }
      if (t0.kind === "steer" && t0.pc === "s0") {
        // refused before its claim: the handler claims and settles it in one stretch
        add("Send now refused before it began", (w, inst, task) => { const it = item(inst, task.id); if (inst.claim(it, false)) inst.settle(it, F("agent_blocked"), false); end(w, task); });
        if (!t0.lost) add("claimed by Send now", (w, inst, task) => { if (inst.claim(item(inst, task.id), false)) task.pc = "sclaimed"; else end(w, task); });
        return;
      }
      if (t0.kind === "steer" && t0.pc === "sclaimed") {
        add("refused, nothing typed: held", (w, inst, task) => { inst.settle(item(inst, task.id), F("agent_blocked"), false, false); end(w, task); });
        if (!t0.lost) {
          add("pasted", (_w, _inst, task) => { task.pc = "pasted"; });
          // pending.ts steerTarget.send: checkPane takes steerMark before pendingContext, then awaits thread/loaded/list
          if (config.agent === "codex" && !t0.rpcTried) add("Send now reads the pane for Codex's app server", (w, inst, task) => {
            task.enterMark = inst.mark(task.lane); task.reading = true; task.pc = "rpc_read";
          });
        }
        return;
      }
      if (t0.kind === "steer" && t0.pc === "rpc_read") {
        if (t0.lost || t0.ctx !== "working") add("refused, nothing typed: held", (w, inst, task) => { inst.settle(item(inst, task.id), F("pending_target_changed"), false, false); end(w, task); });
        else add("Send now checks Codex's loaded threads", (_w, _inst, task) => { task.pc = "rpc_loaded"; });
        // read at rest, a Send now asks Codex's own server for a turn of its own (sendCodexTextAsData); on a turn the
        // server says runs, it is typed as before
        if (config.served && !t0.lost && resting(t0.ctx) && told && serverAtRest(w0)) add(SENT_AS_TURN, sendAsTurn);
        return;
      }
      if (t0.pc === "turn sent") {
        // Connection.startTurn's answer names the turn the message became: pending.awaitTurn, then the send is settled
        add("Codex's server answers with the turn: sent, the queue waits for that turn's own end", (w, inst, task) => {
          awaits(w, inst, task.lane, task.kind === "submit" ? null : task.id, task.turnEnded === true);
          if (task.kind === "submit") inst.sent(task.lane); else inst.settle(item(inst, task.id));
          end(w, task);
        });
        add("Codex's server's answer is lost: its outcome is not known", (w, inst, task) => { if (task.kind === "submit") { inst.sent(task.lane); end(w, task); } else uncertain(w, inst, task); });
        return;
      }
      if (t0.kind === "steer" && t0.pc === "rpc_loaded") {
        add("refused before Codex's steer: held", (w, inst, task) => { inst.settle(item(inst, task.id), F("submit_timeout"), false, false); end(w, task); });
        add("Codex's loaded threads changed: held, with what waits behind it", holdSteer);
        if (!t0.lost) {
          add("Codex's app server leaves the send to the terminal", (_w, _inst, task) => { task.rpcTried = true; task.enterMark = -2; task.pc = "sclaimed"; });
          if (config.free || config.lateEvents || w0.q.length === 0) {
            const commitRpc = (w: World, inst: Inst, task: Task): void => {
              task.steering = true;
              inst.committing(item(inst, task.id), true, false, task.enterMark);
              committed(w, task, "steer");
            };
            if (config.free || w0.turn !== null || config.steerPastEnd) {
              add("committing (steering via Codex's app server); steer reaches Codex", (w, inst, task) => {
                commitRpc(w, inst, task);
                enterLands(w, task, false);
                task.pc = "rpc_sent";
              });
            }
            add("committing (steering via Codex's app server); waiting for Codex's reply without delivery", (w, inst, task) => {
              commitRpc(w, inst, task);
              task.pc = "rpc_wait";
            });
          }
        }
        return;
      }
      if (t0.kind === "steer" && t0.pc === "rpc_wait") {
        add("Codex refuses the steer: held, with what waits behind it", holdSteer);
        add("Codex's app server reply is lost: uncertain", uncertain);
        return;
      }
      if (t0.kind === "steer" && t0.pc === "rpc_sent") {
        add("Codex's app server confirms the steer: sent", (w, inst, task) => { inst.settle(item(inst, task.id)); end(w, task); });
        add("Codex's app server reply is lost: uncertain", uncertain);
        return;
      }
      if (t0.pc === "pasted") {
        // pending.ts: enterMark, the pane's event count as this read begins
        add(`${typist} reads the pane before its Enter`, (w, inst, task) => { task.enterMark = inst.mark(task.lane); task.reading = true; task.pc = "read2"; });
        add("refused after the paste: uncertain", uncertain);
        return;
      }
      // where an Enter can land, as the agent is: [what happens, whether it waits in the agent's own queue]
      const landings = (steering: boolean): [string, boolean][] => {
        if (config.free) return [["its Enter lands", false]];
        if (w0.turn === null) return steering && !config.steerPastEnd ? [] : [["its Enter lands: the agent is at rest", false]];
        const own = config.agent === "codex" && steering;
        return [...(own ? [] : [["its Enter lands in the turn at work", false] as [string, boolean]]),
          ...(config.ownQueue || own ? [["its Enter lands and waits in the agent's own queue", true] as [string, boolean]] : [])];
      };
      if (t0.pc === "read2") {
        if (t0.lost || t0.ctx === "blocked" || (t0.kind === "auto" && !resting(t0.ctx))) { add("refused after the paste: uncertain", uncertain); return; }
        if (!config.free && !config.lateEvents && w0.q.length > 0) return;
        const steering = t0.kind === "steer" && t0.ctx === "working";
        const commit = (w: World, inst: Inst, task: Task): void => {
          task.steering = steering;
          inst.committing(item(inst, task.id), steering, false, task.enterMark);
          committed(w, task, steering ? "steer" : "start");
          task.pc = "committed";
        };
        // named apart, for a run to ask for: the commit that takes the place of a Codex restart's gate
        const overRestart = steering && w0.waits.some((wait) => wait.restart && wait.need.includes("W"));
        const named = `committing (${steering ? `steering a turn at work${overRestart ? ", over a restart not yet seen to start" : ""}` : "a turn to start"})`;
        if (config.slowEnter) add(named, commit);
        else {
          for (const [label, inQueue] of landings(steering)) add(`${named}; ${label}`, (w, inst, task) => { commit(w, inst, task); enterLands(w, task, inQueue); task.pc = "entered"; });
          add(`${named}; its Enter is refused or fails: uncertain`, (w, inst, task) => { commit(w, inst, task); uncertain(w, inst, task); });
        }
        return;
      }
      if (t0.pc === "committed") {
        add("its Enter is refused or fails: uncertain", uncertain);
        if (!t0.lost) for (const [label, inQueue] of landings(t0.steering)) add(label, (w, _inst, task) => {
          enterLands(w, task, inQueue);
          // only what is read from here on can tell of its turn
          for (const wait of w.waits) if (wait.by === task.id) { wait.since = wait.last = now(w); wait.late = false; }
          task.pc = "entered";
        });
        return;
      }
      if (t0.pc === "entered" || t0.pc === "escaped") {
        const loops = t0.pc === "entered" && t0.steering && config.agent === "codex";
        // a Codex Send now that found Codex at rest reads the pane once more after its Enter (codex-steering.ts): a turn
        // at work then may be its own or one that began before the Enter, so it is not confirmed. After an Escape, never
        const rereads = t0.pc === "entered" && !t0.steering && t0.kind === "steer" && config.agent === "codex";
        if (t0.pc === "escaped") add("the restart is not confirmed: uncertain, its turn kept", unconfirmed);
        else if (!loops) add(rereads ? "Codex reads at rest after the Enter: sent" : "sent", (w, inst, task) => { inst.settle(item(inst, task.id)); end(w, task); });
        if (rereads) add("Codex reads at work after the Enter: uncertain, its turn kept", unconfirmed);
        // codex-steering.ts interruptCodexSteering answers "queued" for a Send now to an agy at work that shows no queued
        // row of the message to send now (alt+m): its Enter went, and dispatchPending settles it as it does "unconfirmed"
        if (t0.pc === "entered" && t0.steering && t0.kind === "steer" && config.agent !== "codex") add("agy shows no queued row of it to send now: uncertain, its turn kept", unconfirmed);
        add(loops ? "Codex's immediate delivery is not confirmed in time: uncertain" : "the send's outcome is not known: uncertain", uncertain);
        // codex-steering.ts interruptCodexSteering: read, and Escape once the steering panel shows the message
        if (loops) add("Send now reads the pane for Codex's steering panel", (w, inst, task) => { task.statusAtRead = inst.current(task.lane) ?? "none"; task.reading = true; task.pc = "loop"; });
        return;
      }
      if (t0.pc === "loop") {
        if (t0.lost || t0.ctx === "blocked") add("refused: uncertain", uncertain);
        else if (t0.ctx !== "working") add("Codex is no longer at work: uncertain, its turn kept", unconfirmed);
        else {
          const shown = config.free ? [true, false] : [w0.turn !== null && w0.aq.includes(t0.id)];
          if (shown.includes(true) && (config.free || config.lateEvents || w0.q.length === 0)) add("the panel shows it: committing (restarting the turn)", (w, inst, task) => {
            inst.committing(item(inst, task.id), true, true);
            committed(w, task, "restart");
            task.pc = "escaping";
          });
          if (shown.includes(false)) add("the panel does not show it yet", (_w, _inst, task) => { task.pc = "entered"; });
        }
        return;
      }
      if (t0.pc === "escaping" || t0.pc === "escape_late") {
        add("Escape is refused or fails: uncertain", uncertain);
        // pending.ts: the write is withheld when the pane's status moved since the read
        if (t0.pc === "escaping" && !t0.lost && (inst0.current(t0.lane) ?? "none") === t0.statusAtRead) add("Escape lands", (w, _inst, task) => {
          // Escape interrupts the turn at work; what waits in Codex's own queue then starts as a turn of its own
          if (!config.free) ended(w);
          task.pc = "escaped";
        });
      }
    };
    // ---- a held copy sent again: pending.ts pendingFrames.submit with a resend_id, typed with no claim and no commit ----
    if (live && !starting && told && free(w0.pane)) for (const r of inst0.records.values()) {
      if (r.paneId !== w0.pane || r.inFlight || (r.message.state !== "queued" && r.message.state !== "held")) continue;
      const id = r.message.id;
      out.push([`a saved copy of ${id} is sent again: typed`, async (w, inst) => {
        enterLands(w, null, false);
        await inst.resend(w.pane, id, "f", async () => ({ ok: true }));
      }]);
      out.push([`a saved copy of ${id} is sent again: its outcome is not known`, async (_w, inst) => {
        await inst.resend(w0.pane, id, "f", async () => ({ ok: false, ...F("submit_changed") }));
      }]);
    }

    w0.tasks.forEach((t0, at) => taskSteps(t0, (label, run) => { out.push([`${t0.id}: ${label}`, run, at]); }));
    return out;
  };

  // ---- search -----------------------------------------------------------------------------------------------
  const init: World = { c: { records: [], statuses: [], events: [], gates: [], turns: [] }, told: null, via: 0, turn: "base", aq: [], blocked: false, h: config.rest, q: [], mark: config.marks === "turn" ? 1 : 0, worked: 0, rested: 0, looks: [], noAnswers: 0, base: null, baselines: 0, seq: 0, pane: "p", gone: false, moved: false, tasks: [], used: 0, others: 0, blocks: 0, waits: [], asked: false, expiredGate: false, dialog: null };
  const take = async (from: string, step: Step): Promise<World> => {
    const next = JSON.parse(from) as World;
    next.via = taken(next.via, step[0]);
    const inst = restore(next);
    const waited = step[1](next, inst, step[2] === undefined ? (null as unknown as Task) : next.tasks[step[2]]!);
    if (waited) await waited;
    lookAtOnce(next, inst);
    if (checks("QueueWaitsForTurnEvidence") && next.waits.length > 0) for (const pane of ["p", "q"]) {
      const offered = inst.next(pane);
      if (offered !== null) throw new Violation("QueueWaitsForTurnEvidence", `the queue is offered ${offered.message.id} while ${next.waits[0]!.by}'s turn has not been seen to ${next.waits[0]!.need.includes("W") ? "start" : "finish"}`);
    }
    if (checks("QueueWaitsForTurnEvidence") && next.told !== null) {
      const offered = inst.next(next.pane);
      if (offered !== null) throw new Violation("QueueWaitsForTurnEvidence", `the queue is offered ${offered.message.id} while Codex's server has not told the end of the turn it runs`);
    }
    save(inst, next);
    // the agent rests, herdr reads so and nothing is on its way that could change it: no message is left queued behind a wait
    // that only a further reading could end, nor behind work nobody is at. A start timeout that runs gives the message back
    if (checks("QueueGoesOn") && !next.gone && next.turn === null && next.aq.length === 0 && resting(next.h) && next.q.length === 0 && next.looks.length === 0
      && next.tasks.length === 0 && next.base === null && next.told === null && next.dialog === null && next.c.records.some((r) => r.p === next.pane && r.s === "queued")) {
      const gate = inst.gates.get(next.pane);
      if (gate ? gate.deadline === null : inst.current(next.pane) === "working") throw new Violation("QueueGoesOn", `a message is queued behind an agent at rest, and ${gate ? `${gate.by}'s wait has nothing left to end it` : "the queue takes the agent to be at work"}`);
    }
    return next;
  };
  const needles = config.via ?? [];
  const taken = (count: number, label: string): number => (count < needles.length && label.includes(needles[count]!) ? count + 1 : count);
  let passed = 0;
  const stepsOf = (from: string): Step[] => { const w = JSON.parse(from) as World; return steps(w, restore(w)); };
  // a state is known by a 64-bit hash of its text; the queue keeps the text until the state has been expanded
  const seen = new HashSet();
  // for each state, the state it was reached from and the step that reached it, as its place in `stepNames`, in typed
  // columns: read only to rebuild the path to a break
  let parent = new Int32Array(1 << 20), via = new Int32Array(1 << 20), states = 0;
  const reached = (from: number, step: number): void => {
    if (states === parent.length) {
      const grownParent = new Int32Array(states * 2), grownVia = new Int32Array(states * 2);
      grownParent.set(parent); grownVia.set(via); parent = grownParent; via = grownVia;
    }
    parent[states] = from; via[states] = step; states++;
  };
  const stepNames: string[] = [""];
  const stepIndex = new Map<string, number>([["", 0]]);
  const stepNumber = (label: string): number => {
    let index = stepIndex.get(label);
    if (index === undefined) { index = stepNames.push(label) - 1; stepIndex.set(label, index); }
    return index;
  };
  // the texts of the states not yet expanded: state `first` and every later one
  let queue: string[] = [], first = 0;
  const start = JSON.stringify(init);
  seen.add(Bun.hash(start)); reached(-1, 0); queue.push(start);
  let broken: Result["broken"] = null;
  // VTG_STEPS=1 lists how often each kind of step was taken: a kind that never is has become unreachable
  const kinds = process.env["VTG_STEPS"] ? new Map<string, number>() : null;
  const describe = (w: World): string => {
    const gate = w.c.gates.find(([pane]) => pane === w.pane)?.[1];
    const rows = w.c.records.filter((r) => r.p === w.pane).map((r) => `${r.id} ${r.f ? "on its way" : r.s}`).join(", ");
    return [
      `agent ${w.blocked ? "asks" : w.turn === null ? "at rest" : w.turn === "queue" ? "on a turn of the queue's" : "on a turn of its own"}${w.aq.length ? `, ${w.aq.join(" ")} in its own queue` : ""}`,
      `herdr reads ${w.h}${w.q.length ? `, events on their way: ${w.q.map((event) => event.s).join(" ")}` : ""}${w.base ? `, a reconcile's reading on its way: ${w.base.s}` : ""}${w.looks.map((look) => `, a second look ${look.got ? `on its way: ${look.got.s}` : "asked for"}${look.current ? "" : " (to be taken again)"}`).join("")}`,
      `queue's status ${w.c.statuses.find(([pane]) => pane === w.pane)?.[1] ?? "none"}`,
      `gate ${gate ? `${gate.by}${gate.committed ? ` committed${gate.restart ? `, restart ${gate.restart}` : ""}${gate.sawWorking ? ", working seen" : ""}${gate.completed ? ", completed" : ""}${gate.deadline !== null ? `, deadline ${gate.deadline > 0 ? "running" : "passed"}` : ""}` : " claimed"}` : "none"}`,
      `rows: ${rows || "none"}`,
      ...(w.told ? [`the queue waits for a turn's end Codex's server tells${w.told.over ? ", which the agent has ended" : ""}`] : []),
    ].join("; ");
  };
  for (let at = 0; at < states && broken === null; at++) {
    const from = queue[at - first]!;
    queue[at - first] = "";
    // drop the slots of the states already expanded
    if (at - first >= 1 << 20) { queue = queue.slice(at - first + 1); first = at + 1; }
    for (const step of stepsOf(from)) {
      let next: World;
      try { next = await take(from, step); }
      catch (error) {
        if (!(error instanceof Violation)) throw error;
        if (taken((JSON.parse(from) as World).via, step[0]) < needles.length) { passed++; continue; }
        const labels: string[] = [step[0]];
        for (let up = at; parent[up]! >= 0; up = parent[up]!) labels.unshift(stepNames[via[up]!]!);
        const path: { label: string; after: string }[] = [];
        let state = start;
        for (const label of labels.slice(0, -1)) {
          const after = await take(state, stepsOf(state).find((candidate) => candidate[0] === label)!);
          state = JSON.stringify(after);
          path.push({ label, after: describe(after) });
        }
        path.push({ label: step[0], after: error.why });
        broken = { rule: error.rule, why: error.why, steps: path };
        break;
      }
      if (kinds) { const kind = step[0].replace(/\b[XYZW]\b/g, "M").replace(/\b[ab]\b/g, "page"); kinds.set(kind, (kinds.get(kind) ?? 0) + 1); }
      const text = JSON.stringify(next);
      const hash = Bun.hash(text);
      if (!seen.add(hash)) continue;
      reached(at, stepNumber(step[0])); queue.push(text);
      if (process.env["VTG_PROGRESS"] && states % 100_000 === 0) console.error(`${config.name}: ${states} states, ${states - at} to go, ${Math.round((performance.now() - started) / 1000)} s`);
      if (states > limit) throw new Error(`${config.name}: more than ${limit} states; the bounds grew`);
    }
  }
  if (kinds) for (const [kind, count] of [...kinds].sort(([a], [b]) => a.localeCompare(b))) console.error(`${String(count).padStart(9)}  ${kind}`);
  return { config, states, ms: Math.round(performance.now() - started), passed, broken };
}
