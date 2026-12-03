import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { HcError } from "../../herdr-core/connection.ts";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationTurn } from "../../../shared/protocol.ts";
import type { SendResult, Terminal, TerminalRunParams } from "../../herdr-core/hc-api.generated.ts";
import { Ledger, type ToolChild } from "../ledger.ts";
import { RunStore, type Run } from "../runs.ts";
import type { FapCore } from "./core.ts";
import { FapEvents } from "../events.ts";
import { INTERRUPT_GUARDS, SEND_GUARDS, TerminalDriver, type Guard, type TerminalApprovals } from "./terminal.ts";
import { ContentMessage } from "../fap-content.ts";

/** An hc core that keeps terminals in memory: the test sets each one's status and turn number as the TUI would report them. */
class FakeCore implements FapCore {
  readonly terminals = new Map<string, Terminal>();
  readonly runs: TerminalRunParams[] = [];
  readonly sent: { terminal: string; text: string }[] = [];
  /** the status each send asked hc to type only under */
  readonly sentIf: (string | undefined)[] = [];
  next = 2;
  sendAnswer: SendResult | Error = { turn: 0, status: "idle", started: true };
  /** what the TUI's hook tells while hc is still pasting */
  duringSend: () => void = () => {};
  constructor() { this.terminals.set("t1", this.make("t1", { [SPACE]: "w1", [TAB]: "tab1", "ovis.workspace": "Repo" })); }
  private make(address: string, labels: Record<string, string>): Terminal {
    return { address, argv: [], cols: 120, created_ms: 0, cwd: "/", labels, pid: 7, reported: false, status: null, turn: 0, rows: 40, foreground: { argv: ["claude"], cwd: "/", name: "claude", pid: 7 } } as unknown as Terminal;
  }
  /** hc brought a kept terminal back after a loss: a shell under a new pid, its labels kept */
  restart(address: string) {
    const t = this.terminals.get(address)!;
    this.terminals.set(address, { ...t, argv: ["/bin/bash"], pid: 8, reported: false, status: null, foreground: { argv: ["/bin/bash"], cwd: "/", name: "bash", pid: 8 } });
  }
  report(address: string, state: string | null, turn?: number, kind?: string) {
    const t = this.terminals.get(address)!;
    this.terminals.set(address, { ...t, reported: true, status: state === null ? null : { state, ...(kind && { kind }) }, ...(turn !== undefined && { turn }) });
  }
  async run(spec: TerminalRunParams) {
    this.runs.push(spec);
    const t = this.make(`t${this.next++}`, spec.labels ?? {});
    this.terminals.set(t.address, t);
    queueMicrotask(() => this.report(t.address, "idle"));
    return t;
  }
  down = false;
  async get(terminal: string) { if (this.down) throw new Error("hc did not answer"); return this.terminals.get(terminal) ?? null; }
  async send(terminal: string, text: string, only?: string) {
    this.sent.push({ terminal, text });
    this.sentIf.push(only);
    this.duringSend();
    if (this.sendAnswer instanceof Error) throw this.sendAnswer;
    return this.sendAnswer;
  }
  interruptOutcome = "stopped";
  interrupts: string[] = [];
  async interrupt(terminal: string) { this.interrupts.push(terminal); return { key: "esc", outcome: this.interruptOutcome }; }
  events() { return () => {}; }
  async kill(terminal: string) { const t = this.terminals.get(terminal); if (t) this.terminals.set(terminal, { ...t, finished_ms: 1 }); }
}
const SPACE = "herdr.space", TAB = "herdr.tab";

let dir: string, core: FakeCore, ledger: Ledger, runs: RunStore, now: number, turns: ConversationTurn[], mode: string | null, rebound: [string, string][];
let versionOut: string | null;
let server: { serving: boolean; answer: "unsent" | "started"; end: "answered" | "failed" | null; over: (told: boolean) => void; typed: string[]; schemas?: unknown[] };
let driver: TerminalDriver, run: Run, hook: boolean, held: unknown[], events: FapEvents, draft: string | null, cleared: (string | null)[], takeOver: (() => void) | null;
const approvals: TerminalApprovals = {
  launchArgs: (_kind, _pane, args) => hook ? ["--settings", "/hooks.json", ...(args ?? [])] : [...(args ?? [])],
  held: () => held,
  rebind: (from, to) => { rebound.push([from, to]); },
  toldMode: () => mode === null ? null : { mode, session: "s1" },
  toldSession: () => ({ session: "s1" }),
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fap-term-"));
  core = new FakeCore(); ledger = new Ledger(dir); runs = new RunStore(dir); now = 1_000_000; versionOut = "2.1.330 (Claude Code)"; server = { serving: true, answer: "started", end: "answered", over: () => {}, typed: [] };
  turns = []; mode = null; rebound = []; hook = true; held = []; draft = null; cleared = []; takeOver = null;
  events = new FapEvents();
  driver = make();
  run = { id: "r1", self: "t1", depth: 0, started_by: null, root: "r1", harness: "claude", created_ms: 0 };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
function make(guards?: ConstructorParameters<typeof TerminalDriver>[0]["guards"]) {
  return new TerminalDriver({ core, ledger, runs, now: () => now, address: join(dir, "hub.sock"), which: binary => `/bin/${binary}`, version: async () => versionOut,
    approvals,
    servers: { codex: {
      launch: () => "/state/ovis-codex-x/launch", rebind: () => {}, forget: () => {}, serving: () => server.serving, lastEnd: () => server.end,
      startTurn: async (_pane, input, _id, mayWrite, outputSchema) => {
        if (server.answer === "unsent" || !mayWrite()) return "unsent";
        server.typed.push(input); (server.schemas ??= []).push(outputSchema);
        const { promise, resolve } = Promise.withResolvers<boolean>();
        server.over = resolve;
        return { turn: "started", over: promise };
      },
    } }, conversation: async () => turns, answerGraceMs: 0, restCheckMs: 10, events, ...(guards && { guards }),
    // the input box as freeClaudeBox reads it: our own interrupted task may be cleared, any other text refuses
    freeInput: async (_pane, _kind, sent) => {
      takeOver?.();
      if (draft === null) return;
      if (draft !== sent) throw Object.assign(new Error("draft"), { code: "input_draft" });
      cleared.push(draft); draft = null;
    } });
}
const open = async (args: Record<string, unknown> = {}) => {
  const key = runs.reserve(1);
  return driver.open({ run, kind: "claude", cwd: dir, key, args, regranted: () => null });
};
const opened = async () => {
  const row = await open();
  if ("error" in row) throw new Error(JSON.stringify(row));
  return row;
};
const user = (text: string, at: number): ConversationTurn => ({ role: "user", ts: new Date(at).toISOString(), parts: [{ kind: "text", text }] });
const said = (text: string): ConversationTurn => ({ role: "assistant", ts: null, parts: [{ kind: "text", text }] });

it.skipIf(process.platform === "win32")("types a private chat-style image mention into Claude once for the same key", async () => {
  const row = await opened();
  core.terminals.set(row.terminal, { ...core.terminals.get(row.terminal)!, cwd: dir });
  const bytes = Buffer.from("89504e470d0a1a0a", "hex");
  const content = ContentMessage.parse([{ type: "text", text: "look" }, { type: "image", mime_type: "image/png", data: bytes.toString("base64") }]);
  expect(content).toBeInstanceOf(ContentMessage);
  const args = { task: "look", key: "picture", content };
  const previous = process.env["OVIS_PASTE_DIR"];
  delete process.env["OVIS_PASTE_DIR"];
  try {
    expect(await driver.send(row, args)).toMatchObject({ kind: "accepted", duplicate: false });
    expect(await driver.send(row, args)).toMatchObject({ kind: "accepted", duplicate: true });
  } finally {
    if (previous !== undefined) process.env["OVIS_PASTE_DIR"] = previous;
  }
  const files = readdirSync(join(dir, ".ovis")).filter(file => file.endsWith(".png"));
  expect(files).toHaveLength(1);
  const path = join(dir, ".ovis", files[0]!);
  expect(readFileSync(path)).toEqual(bytes);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(core.sent).toEqual([{ terminal: row.terminal, text: `look @${path} ` }]);
});

describe("open", () => {
  it("runs the real TUI under its parent, pinned to its ordinary mode, with no note typed into the parent", async () => {
    const row = await opened();
    expect(core.runs[0]).toMatchObject({ argv: ["/bin/claude", "--settings", "/hooks.json", "--permission-mode", "default"], parent: "t1", no_notify: true,
      labels: { "ovis.fap": row.id, "ovis.fap-run": row.run, "ovis.owner": "agent" } });
    expect(row.hooked).toBeTrue();
    expect(rebound).toEqual([[`fap-${row.id}`, row.terminal]]);
    expect(driver.ref(row)).toMatchObject({ drive: "terminal", tier: "B", real_tui: "attached", owner: "agent", place: { workspace_id: "w1", tab_id: "tab1" }, version: "2.1.330", agent_session_id: "s1" });
  });
  it("keeps the child's pane through a lost holder, and takes the shell hc brings back there for the child's end", async () => {
    const row = await opened();
    expect(core.runs[0]).toMatchObject({ keep: true });
    const token = join(dir, "tokens", `${row.run}.token`);
    expect([await driver.ready(row), existsSync(token)]).toEqual([true, true]);
    // lost, before hc starts the shell: no program there
    core.terminals.set(row.terminal, { ...core.terminals.get(row.terminal)!, pid: null });
    expect(await driver.ready(row)).toBeFalse();
    core.restart(row.terminal);
    expect(await driver.ready(row)).toBeFalse();
    expect(await driver.state(row)).toEqual({ state: "gone", turn: null });
    // the shell has the child's environment, its token file too: the child's run is over
    expect(existsSync(token)).toBeFalse();
    expect(await driver.send(row, { task: "go on" })).toMatchObject({ error: { code: "unknown_session" } });
    expect(core.sent).toEqual([]);
  });
  it("places a child in a new tab of the caller's own workspace, and nowhere else", async () => {
    const row = await open({ place: { workspace: "w1", name: "reviewer" } });
    if ("error" in row) throw new Error("refused");
    expect(core.runs[0]!.labels).toMatchObject({ [SPACE]: "w1", "ovis.workspace": "Repo", "ovis.tab": "reviewer" });
    expect(row.place).toEqual({ workspace_id: "w1", tab_id: core.runs[0]!.labels![TAB]! });
    expect(await open({ place: { workspace: "w2" } })).toMatchObject({ error: { code: "not_granted" } });
    expect(await open({ place: { in: "other" } })).toMatchObject({ error: { code: "not_granted" } });
    expect(await open({ place: { workspace: "w1", tab: "elsewhere" } })).toMatchObject({ error: { code: "bad_request" } });
    expect(core.runs).toHaveLength(1);
  });
  it("opens only an agent whose mode it can pin", async () => {
    expect(driver.opens("claude")).toBeTrue();
    expect(driver.opens("gemini")).toBeFalse();
  });
});

describe("send", () => {
  it("types nothing the TUI would read as its own command or as more than one message", async () => {
    const row = await opened();
    for (const task of ["!rm -rf x", "  # remember this", "two\nlines", "bell\u0007"]) expect(await driver.send(row, { task })).toMatchObject({ error: { code: "bad_request" } });
    expect(core.sent).toEqual([]);
  });
  it("types a task of several lines as one paste only into an agent that takes a bracketed paste", async () => {
    versionOut = "omo 5.1.86 (engine: senpi 2026.11.23)";
    const row = await driver.open({ run, kind: "omo", cwd: dir, key: runs.reserve(1), args: {}, regranted: () => null });
    if ("error" in row) throw new Error(JSON.stringify(row));
    const brief = "Read your brief.\nIt has three lines.\nReport when done.";
    expect(await driver.send(row, { task: "a lone\rbreak" })).toMatchObject({ error: { code: "bad_request" } });
    expect(await driver.send(row, { task: "bell\u0007\nline" })).toMatchObject({ error: { code: "bad_request" } });
    expect(await driver.send(row, { task: "fine first line\n  !rm -rf build" })).toMatchObject({ error: { code: "bad_request" } });
    expect(await driver.send(row, { task: brief.replaceAll("\n", "\r\n") })).toMatchObject({ kind: "accepted" });
    expect(core.sent).toEqual([{ terminal: row.terminal, text: brief }]);
  });
  it("gives a lead's write-mode child no checkout that holds the home folder, by whole folder names", async () => {
    versionOut = "omo 5.1.86 (engine: senpi 2026.11.23)";
    const checkout = { repo_key: "/work/.git", repo_name: "work", repo_root: "/work", checkout: "/work", git_dir: "/work/.git", checkouts: [] };
    const opening = (home: string) => new TerminalDriver({ core, ledger, runs, now: () => now, address: join(dir, "hub.sock"), which: binary => `/bin/${binary}`, version: async () => versionOut,
      approvals, conversation: async () => turns, answerGraceMs: 0, events, repository: async () => checkout, home })
      .open({ run, kind: "omo", cwd: "/work/lane", key: runs.reserve(1), args: { mode: "write" }, regranted: () => null, lead: true });
    expect(await opening("/work/..alice")).toMatchObject({ error: { code: "bad_request" } });
    expect(await opening("/work")).toMatchObject({ error: { code: "bad_request" } });
    expect(core.runs).toEqual([]);
    expect(await opening("/home/alice")).toMatchObject({ mode: "write", lead: true });
  });
  it("types one line only into an OmO whose version was never recorded taking a paste of several", async () => {
    versionOut = "omo 5.2.3 (engine: senpi 2027.01.01)";
    const row = await driver.open({ run, kind: "omo", cwd: dir, key: runs.reserve(1), args: {}, regranted: () => null });
    if ("error" in row) throw new Error(JSON.stringify(row));
    expect(await driver.send(row, { task: "two\nlines" })).toMatchObject({ error: { code: "bad_request" } });
    expect(core.sent).toEqual([]);
  });
  it("opens a copy of a stored session where the agent's launch forks one, and nothing else", async () => {
    const open = (kind: string, fork_session: string) => driver.open({ run, kind, cwd: dir, key: runs.reserve(1), args: { fork_session }, regranted: () => null });
    const row = await open("claude", "5f3c1a2e-8b44-4d0e-9a51-2c8e6f0b1d77");
    if ("error" in row) throw new Error(JSON.stringify(row));
    expect(core.runs.at(-1)!.argv).toEqual(["/bin/claude", "--settings", "/hooks.json", "--permission-mode", "default", "--resume", "5f3c1a2e-8b44-4d0e-9a51-2c8e6f0b1d77", "--fork-session"]);
    expect(await open("claude", "--dangerously-skip-permissions")).toMatchObject({ error: { code: "unsupported" } });
    versionOut = "omp 1.0.0";
    expect(await open("omp", "5f3c1a2e-8b44-4d0e-9a51-2c8e6f0b1d77")).toMatchObject({ error: { code: "unsupported" } });
    expect(core.runs).toHaveLength(1);
  });
  it("resumes in place with the ordinary mode, including on Codex versions that normally use an app server", async () => {
    const session = "5f3c1a2e-8b44-4d0e-9a51-2c8e6f0b1d77";
    const launch = (kind: string, resume_session: string) => driver.open({ run, kind, cwd: dir, key: runs.reserve(1), args: { resume_session }, regranted: () => null });
    expect(await launch("claude", session)).toMatchObject({ drive: "terminal" });
    expect(core.runs.at(-1)?.argv).toEqual(["/bin/claude", "--settings", "/hooks.json", "--permission-mode", "default", "--resume", session]);
    versionOut = "codex-cli 0.171.0";
    expect(await launch("codex", session)).toMatchObject({ drive: "terminal" });
    expect(core.runs.at(-1)?.argv).toEqual(["/bin/codex", "--sandbox", "workspace-write", "--ask-for-approval", "on-request", "-c", 'approvals_reviewer="user"', "resume", session]);
    expect(await launch("claude", "--continue")).toMatchObject({ error: { code: "unsupported" } });
    expect(core.runs).toHaveLength(2);
  });
  it("pins Claude Code's own mode for a lead's accept-edits child, holds its sends to that mode, and refuses a preset the agent has no mode for", async () => {
    // what Claude Code 2.1.330's hook told for each launch mode, recorded live: the pinned values are those
    const recorded = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/claude-2.1.330-preset-modes.json"), "utf8")) as { runs: { permission_mode_arg: string; told: string }[] };
    const told = (arg: string) => recorded.runs.find(r => r.permission_mode_arg === arg)!.told;
    const row = await driver.open({ run, kind: "claude", cwd: dir, key: runs.reserve(1), args: { permission_preset: "accept-edits" }, regranted: () => null, lead: true });
    if ("error" in row) throw new Error(JSON.stringify(row));
    expect(core.runs.at(-1)!.argv).toEqual(["/bin/claude", "--settings", "/hooks.json", "--permission-mode", "acceptEdits"]);
    expect(row.preset).toBe("accept-edits");
    expect(row.mode).toBeUndefined();
    expect(await driver.open({ run, kind: "claude", cwd: dir, key: runs.reserve(1), args: { mode: "write", permission_preset: "auto" }, regranted: () => null, lead: true })).toMatchObject({ error: { code: "bad_request" } });
    mode = told("manual");
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "not_granted" } });
    mode = told("acceptEdits");
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ kind: "accepted" });
    expect(await driver.open({ run, kind: "claude", cwd: dir, key: runs.reserve(1), args: { permission_preset: "auto" }, regranted: () => null })).toMatchObject({ error: { code: "not_granted" } });
    versionOut = "omp 1.0.0";
    expect(await driver.open({ run, kind: "omp", cwd: dir, key: runs.reserve(1), args: { permission_preset: "accept-edits" }, regranted: () => null, lead: true })).toMatchObject({ error: { code: "unsupported" } });
  });
  it("pins for each preset of Claude Code's description the mode its hook told when launched with that preset's mode", () => {
    const recorded = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/claude-2.1.330-preset-modes.json"), "utf8")) as { runs: { permission_mode_arg: string; told: string }[] };
    const presets = JSON.parse(readFileSync(join(import.meta.dir, "../../../shared/agents/claude.json"), "utf8")).wires.find((w: { wire: string }) => w.wire === "terminal").launch.preset_args as Record<string, { args: string[]; pinned: string }>;
    expect(Object.keys(presets).sort()).toEqual(["accept-edits", "auto"]);
    for (const { args, pinned } of Object.values(presets)) expect(recorded.runs.find(r => r.permission_mode_arg === args.at(-1))?.told).toBe(pinned);
  });
  it("is refused while a dialog waits, while the TUI works, and after its mode changed", async () => {
    const row = await opened();
    core.report(row.terminal, "blocked", 0, "permission");
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "waiting_human" } });
    core.report(row.terminal, "working");
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "busy" } });
    core.report(row.terminal, "idle"); mode = "acceptEdits";
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "not_granted" } });
    expect(core.sent).toEqual([]);
  });
  it("refuses once no hook tells the mode of a session whose prompts the hook told before", async () => {
    const row = await opened();
    await driver.send(row, { task: "hi" });
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p1" }); driver.hookTurn(row.terminal, { turn: "ended", prompt: "p1" });
    core.report(row.terminal, "done", 1);
    await driver.result(row, undefined);
    expect(await driver.send(row, { task: "again" })).toMatchObject({ error: { code: "not_granted" } });
    mode = "default";
    expect(await driver.send(row, { task: "again" })).toMatchObject({ kind: "accepted" });
  });
  it("is refused while the approval hub holds a request, and for a key reused with another task", async () => {
    const row = await opened();
    held = [{ id: "r1" }];
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "waiting_human" } });
    held = [];
    await driver.send(row, { task: "hi", key: "k" });
    expect(await driver.send(row, { task: "something else", key: "k" })).toMatchObject({ error: { code: "bad_request" } });
    expect(core.sent).toHaveLength(1);
  });
  it("ends an open turn as gone when the agent's program ended", async () => {
    const row = await opened();
    await driver.send(row, { task: "hi" });
    await core.kill(row.terminal);
    expect(await driver.state(row)).toMatchObject({ state: "gone" });
    expect(row.turns[0]).toMatchObject({ end: "gone" });
  });
  it("answers received with a receipt that says how far delivery was proved, and a repeated key types nothing", async () => {
    const row = await opened();
    const first = await driver.send(row, { task: "hi", key: "k" });
    expect(first).toMatchObject({ kind: "accepted", turn_id: `${row.id}.1`, duplicate: false, receipt: { verb: "send", via: "terminal", delivery: "started", key: "k" } });
    expect(await driver.send(row, { task: "hi", key: "k" })).toMatchObject({ duplicate: true, turn_id: `${row.id}.1` });
    expect(core.sent).toHaveLength(1);
    expect(await driver.send(row, { task: "again" })).toMatchObject({ error: { code: "busy" } });
  });
  it("forgets a turn hc refused because a dialog opened, and reports a typed but unproved start", async () => {
    const row = await opened();
    core.sendAnswer = new Error("t2 is blocked (permission)");
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "waiting_human" } });
    expect(row.turns).toEqual([]);
    core.sendAnswer = { turn: 0, status: "idle", started: null };
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ receipt: { delivery: "typed" } });
  });
  it("types only while the child still says what the checks read, never into a shell that took its place", async () => {
    const row = await opened();
    // hc held the send for a person's draft, and the program there stopped saying idle (a shell keep started after a loss)
    core.sendAnswer = new HcError("status_mismatch", "t2 is silent, not idle");
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "busy" } });
    expect([core.sentIf, row.turns]).toEqual([["idle"], []]);
  });
});

describe("a turn's end and answer", () => {
  const sent = async () => {
    const row = await opened();
    await driver.send(row, { task: "what is 2+2?" });
    core.report(row.terminal, "working", 0);
    return row;
  };
  const end = (row: ToolChild) => driver.result(row, undefined) as Promise<Record<string, any>>;
  it("is strong from the hook for our prompt with hc agreeing, and the answer is the one after our own entry", async () => {
    const row = await sent();
    turns = [user("what is 2+2?", now - 60_000), said("an old answer"), user("what is 2+2?", now + 10), said("4")];
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p7" });
    driver.hookTurn(row.terminal, { turn: "ended", prompt: "p6" });
    expect(await end(row)).toMatchObject({ kind: "state", state: { state: "working" } });
    driver.hookTurn(row.terminal, { turn: "ended", prompt: "p7" });
    core.report(row.terminal, "done", 1);
    expect(await end(row)).toMatchObject({ kind: "result", turn_id: `${row.id}.1`, stop_reason: "end_turn", end_from: "hook", turn_end: "strong", fidelity: "derived",
      answer_from: "reader", final_message: { untrusted: true, text: "4" } });
  });
  it("never ends from hc alone while the hook is in: Claude tells no Stop while background work goes on", async () => {
    const row = await sent();
    core.report(row.terminal, "idle", 1);
    now += 600_000;
    expect(await end(row)).toMatchObject({ kind: "state", state: { state: "working" } });
  });
  it("without the hook, ends from hc alone (weak) only after the hook's grace", async () => {
    hook = false;
    const row = await sent();
    core.report(row.terminal, "idle", 1);
    expect(await end(row)).toMatchObject({ kind: "state", state: { state: "working" } });
    now += 14_000;
    expect(await end(row)).toMatchObject({ kind: "state" });
    now += 2_000;
    expect(await end(row)).toMatchObject({ kind: "result", end_from: "terminal", turn_end: "weak", final_message: null });
  });
  it("does not count hc's turn for a dialog as the end", async () => {
    const row = await sent();
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p1" });
    core.report(row.terminal, "blocked", 1, "permission");
    now += 60_000;
    expect(await end(row)).toMatchObject({ kind: "state", state: { state: "waiting_human", on: "approval" } });
  });
  it("never ends while the TUI reports working, whatever the hook and the transcript say", async () => {
    const row = await sent();
    turns = [user("what is 2+2?", now + 10), said("I'll check first.")];
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p1" });
    driver.hookTurn(row.terminal, { turn: "ended", prompt: "p1" });
    now += 60_000;
    expect(await end(row)).toMatchObject({ kind: "state", state: { state: "working" } });
    turns.push(said("4"));
    core.report(row.terminal, "done", 1);
    expect(await end(row)).toMatchObject({ turn_end: "strong", final_message: { text: "I'll check first.\n\n4" } });
  });
  it("binds the answer to our own entry when the same words were sent again later", async () => {
    const row = await opened();
    await driver.send(row, { task: "continue" });
    driver.hookTurn(row.terminal, { turn: "began", prompt: "a" }); driver.hookTurn(row.terminal, { turn: "ended", prompt: "a" });
    core.report(row.terminal, "done", 1);
    const firstAt = now + 10;
    now += 5_000;
    turns = [user("continue", firstAt), said("FIRST")];
    expect(await driver.result(row, `${row.id}.1`)).toMatchObject({ final_message: { text: "FIRST" } });
    mode = "default";
    await driver.send(row, { task: "continue" });
    turns.push(user("continue", now + 10), said("SECOND"));
    expect(await driver.result(row, `${row.id}.1`)).toMatchObject({ final_message: { text: "FIRST" } });
  });
  it("a hook end is weak alone only where hc tells no status, after a moment for one", async () => {
    const row = await sent();
    core.report(row.terminal, null);
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p1" });
    driver.hookTurn(row.terminal, { turn: "ended", prompt: "p1" });
    expect(await end(row)).toMatchObject({ kind: "state", state: { state: "working" } });
    now += 3_000;
    expect(await end(row)).toMatchObject({ end_from: "hook", turn_end: "weak", final_message: null });
  });
  it("takes the prompt's hook told while hc was still typing it", async () => {
    const row = await opened();
    core.duringSend = () => driver.hookTurn(row.terminal, { turn: "began", prompt: "p9" });
    await driver.send(row, { task: "what is 2+2?" });
    driver.hookTurn(row.terminal, { turn: "ended", prompt: "p9" });
    core.report(row.terminal, "done", 1);
    expect(await end(row)).toMatchObject({ end_from: "hook", turn_end: "strong" });
  });
});

describe("interrupt", () => {
  const working = async () => {
    const row = await opened();
    await driver.send(row, { task: "count to a million" });
    core.report(row.terminal, "working", 0);
    return row;
  };
  it("presses hc's interrupt only on a turn that runs, and ends it as cancelled", async () => {
    const row = await working();
    expect(await driver.interrupt(row, undefined)).toEqual({ outcome: "stopped", turn_id: `${row.id}.1` });
    expect(core.interrupts).toEqual([row.terminal]);
    expect(await driver.result(row, undefined)).toMatchObject({ stop_reason: "cancelled", end_from: "terminal", turn_end: "weak" });
    expect(await driver.interrupt(row, undefined)).toEqual({ outcome: "already_ended", turn_id: `${row.id}.1` });
    expect(core.interrupts).toHaveLength(1);
  });
  it("passes on hc's other outcomes, and an exited program ends the turn as gone", async () => {
    const row = await working();
    core.interruptOutcome = "still_working";
    expect(await driver.interrupt(row, undefined)).toMatchObject({ outcome: "still_working" });
    await core.kill(row.terminal);
    expect(await driver.interrupt(row, undefined)).toMatchObject({ outcome: "exited" });
    expect(row.turns[0]).toMatchObject({ end: "gone" });
  });
});

describe("the input box", () => {
  it("is emptied of the task our own interrupt put back, and a person's draft there is theirs", async () => {
    const row = await opened();
    await driver.send(row, { task: "count to a million" });
    core.report(row.terminal, "working", 0);
    await driver.interrupt(row, undefined);
    core.report(row.terminal, "idle", 1);
    draft = "count to a million";
    expect(await driver.send(row, { task: "next" })).toMatchObject({ kind: "accepted" });
    expect(cleared).toEqual(["count to a million"]);
    draft = "count to a million";
    core.report(row.terminal, "done", 2);
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p2" }); driver.hookTurn(row.terminal, { turn: "ended", prompt: "p2" });
    mode = "default";
    expect(await driver.send(row, { task: "third" })).toMatchObject({ error: { code: "taken_over" } });
    expect(core.sent.map(s => s.text)).toEqual(["count to a million", "next"]);
  });
});

describe("review round", () => {
  it("types nothing when a person takes over while the send's checks run", async () => {
    const row = await opened();
    takeOver = () => driver.personTyped(row.terminal);
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "taken_over" } });
    expect([core.sent, row.turns]).toEqual([[], []]);
  });
  it("a dialog is told before what the text is, and an interrupt with no turn of ours on a dialog says so too", async () => {
    const row = await opened();
    core.report(row.terminal, "blocked", 0, "permission");
    expect(await driver.send(row, { task: "!ls" })).toMatchObject({ error: { code: "waiting_human" } });
    expect(await driver.interrupt(row, undefined)).toMatchObject({ error: { code: "waiting_human" } });
  });
  it("an hc that does not answer ends nothing: no turn reads as gone", async () => {
    const row = await opened();
    await driver.send(row, { task: "hi" });
    core.down = true;
    await expect(driver.observe(row)).rejects.toThrow();
    core.down = false;
    expect(row.turns[0]!.end).toBeNull();
  });
  it("tells turn_started only once hc saw the turn start, and session_closed when the program ended by itself", async () => {
    const seen: string[] = [];
    events.listen(event => seen.push(event.type));
    const row = await opened();
    core.sendAnswer = { turn: 0, status: "idle", started: null };
    await driver.send(row, { task: "hi" });
    expect(seen).not.toContain("turn_started");
    core.report(row.terminal, "working", 0);
    await driver.observe(row);
    expect(seen.filter(type => type === "turn_started")).toHaveLength(1);
    await core.kill(row.terminal);
    await driver.observe(row); await driver.observe(row);
    expect(seen.slice(-3)).toEqual(["turn_ended", "state", "session_closed"]);
  });
});

describe("a person takes over (G9)", () => {
  it("once a person typed into the child, the parent can neither send, interrupt nor close", async () => {
    const row = await opened();
    driver.personTyped(row.terminal);
    expect(await driver.send(row, { task: "hi" })).toMatchObject({ error: { code: "taken_over" } });
    expect(await driver.interrupt(row, undefined)).toMatchObject({ error: { code: "taken_over" } });
    expect(await driver.close(row)).toMatchObject({ error: { code: "taken_over" } });
    expect([core.sent, core.interrupts, core.terminals.get(row.terminal)?.finished_ms]).toEqual([[], [], undefined]);
  });
});

describe("events", () => {
  it("tell a turn's start and end, and state changes once each, as facts with no text", async () => {
    const seen: unknown[] = [];
    events.listen(event => seen.push(event));
    const row = await opened();
    await driver.observe(row);
    await driver.send(row, { task: "what is 2+2?" });
    driver.hookTurn(row.terminal, { turn: "began", prompt: "p1" });
    core.report(row.terminal, "working", 0);
    await driver.observe(row); await driver.observe(row);
    driver.hookTurn(row.terminal, { turn: "ended", prompt: "p1" });
    core.report(row.terminal, "done", 1);
    await driver.observe(row);
    expect(seen.map((event: any) => [event.type, event.state?.state ?? event.stop_reason ?? event.turn_id])).toEqual([
      ["state", "idle"], ["turn_started", `${row.id}.1`], ["state", "working"], ["turn_ended", "end_turn"], ["state", "done"],
    ]);
    expect(JSON.stringify(seen)).not.toContain("2+2");
  });
  /** the next event of `type`, told with no further call to the driver, or a failure after 2 s */
  const next = (type: string) => {
    let off = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
    const told = new Promise<any>(resolve => { off = events.listen(event => { if (event.type === type) resolve(event); }); });
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no ${type} was told`)), 2_000); });
    return Promise.race([told, late]).finally(() => { off(); clearTimeout(timer); });
  };
  it("tell a turn's end the hook told after hc already rested, with no further report from hc", async () => {
    const row = await opened();
    await driver.send(row, { task: "what is 2+2?" });
    driver.hookTurn(row.terminal, { turn: "began", prompt: null });
    // recorded on OmO 5.1.90: its idle report reached hc 10-20 ms before its agent_end, and a background job kept the
    // session quiet afterwards, so no report of hc's came to end the turn for minutes
    core.report(row.terminal, "idle", 1);
    await driver.observe(row);
    const ended = next("turn_ended");
    driver.hookTurn(row.terminal, { turn: "ended", prompt: null });
    expect(await ended).toMatchObject({ turn_id: `${row.id}.1`, stop_reason: "end_turn", end_from: "hook", turn_end: "strong" });
  });
  it("keep a turn the agent began by itself as its own: told, ended by its hook, answered in its own words, and nothing sent into it", async () => {
    const row = await opened();
    await driver.send(row, { task: "start a background job" });
    driver.hookTurn(row.terminal, { turn: "began", prompt: null }); driver.hookTurn(row.terminal, { turn: "ended", prompt: null });
    core.report(row.terminal, "idle", 1);
    await driver.observe(row);
    expect(row.turns[0]!.end).toBe("end_turn");
    // the job's end wakes the agent, which begins a turn no one sent
    const started = next("turn_started");
    driver.hookTurn(row.terminal, { turn: "began", prompt: null });
    expect(await started).toMatchObject({ turn_id: `${row.id}.2` });
    expect(await driver.send(row, { task: "next" })).toMatchObject({ error: { code: "busy" } });
    expect(core.sent).toHaveLength(1);
    core.report(row.terminal, "working", 1);
    await driver.observe(row);
    turns = [user("start a background job", now - 1), said("STARTED"), { ...said("DONE"), ts: new Date(now + 5).toISOString() }];
    const ended = next("turn_ended");
    // hc's count need not move: no count was read before a turn no one sent
    core.report(row.terminal, "idle", 1);
    driver.hookTurn(row.terminal, { turn: "ended", prompt: null });
    expect(await ended).toMatchObject({ turn_id: `${row.id}.2`, end_from: "hook", turn_end: "strong" });
    expect(await driver.result(row, `${row.id}.2`)).toMatchObject({ final_message: { text: "DONE" } });
    mode = "default";
    expect(await driver.send(row, { task: "next" })).toMatchObject({ kind: "accepted", turn_id: `${row.id}.3` });
  });
  it("end a turn the agent began itself whose hook end never came, from hc's rest past the hook's grace, as not known how", async () => {
    const row = await opened();
    const started = next("turn_started");
    driver.hookTurn(row.terminal, { turn: "began", prompt: null });
    await started;
    core.report(row.terminal, "working", 0);
    await driver.observe(row);
    // at rest with no hook end (Ovis restarted and lost the hook, or the run was stopped in the terminal); hc tells nothing more
    core.report(row.terminal, "idle", 1);
    await driver.observe(row);
    expect(row.turns[0]!.end).toBeNull();
    const ended = next("turn_ended");
    now += 15_000;
    expect(await ended).toMatchObject({ turn_id: `${row.id}.1`, stop_reason: "unknown", end_from: "terminal", turn_end: "weak" });
  });
  it("give a turn's answer only up to the turn the agent began itself right after it", async () => {
    const row = await opened();
    await driver.send(row, { task: "start a job" });
    driver.hookTurn(row.terminal, { turn: "began", prompt: null }); driver.hookTurn(row.terminal, { turn: "ended", prompt: null });
    core.report(row.terminal, "idle", 1);
    await driver.observe(row);
    now += 10_000;
    driver.hookTurn(row.terminal, { turn: "began", prompt: null });
    const at = (ms: number) => new Date(ms).toISOString();
    turns = [user("start a job", now - 9_990), { ...said("STARTED"), ts: at(now - 9_000) }, { ...said("DONE"), ts: at(now + 5) }];
    expect(await driver.result(row, `${row.id}.1`)).toMatchObject({ final_message: { text: "STARTED" } });
  });
  it("keep no turn of its own for a child a person holds", async () => {
    const row = await opened();
    driver.personTyped(row.terminal);
    driver.hookTurn(row.terminal, { turn: "began", prompt: null });
    expect(row.turns).toEqual([]);
  });
});

/**
 * G12: removing any one guard turns a test red. Each guard has a case it alone answers; taken out, the same case gets
 * another answer (a key is typed or pressed, or another guard speaks), so the case is red without it.
 */
describe("every guard of the terminal wire is needed (G12)", () => {
  const sendCases: Record<string, () => Promise<{ row: ToolChild; args: Record<string, unknown> }>> = {
    taken_over: async () => { const row = await opened(); driver.personTyped(row.terminal); return { row, args: { task: "hi" } }; },
    command_prefix: async () => ({ row: await opened(), args: { task: "!rm -rf build" } }),
    one_line: async () => ({ row: await opened(), args: { task: "one\ntwo" } }),
    ended: async () => { const row = await opened(); await core.kill(row.terminal); return { row, args: { task: "hi" } }; },
    waiting_human: async () => { const row = await opened(); core.report(row.terminal, "blocked", 0, "permission"); return { row, args: { task: "hi" } }; },
    key_reused: async () => { const row = await opened(); await driver.send(row, { task: "hi", key: "k" }); return { row, args: { task: "something else", key: "k" } }; },
    time_limit: async () => { const row = await opened(); now += 61 * 60_000; return { row, args: { task: "hi" } }; },
    turn_running: async () => { const row = await opened(); await driver.send(row, { task: "hi" }); return { row, args: { task: "next" } }; },
    not_at_prompt: async () => { const row = await opened(); core.report(row.terminal, "working", 0); return { row, args: { task: "hi" } }; },
    mode_changed: async () => { const row = await opened(); mode = "acceptEdits"; return { row, args: { task: "hi" } }; },
    input_draft: async () => { const row = await opened(); draft = "a person's half-typed words"; return { row, args: { task: "hi" } }; },
    mode_unknown: async () => {
      const row = await opened();
      await driver.send(row, { task: "hi" });
      driver.hookTurn(row.terminal, { turn: "began", prompt: "p1" }); driver.hookTurn(row.terminal, { turn: "ended", prompt: "p1" });
      core.report(row.terminal, "done", 1);
      await driver.result(row, undefined);
      return { row, args: { task: "again" } };
    },
  };
  it("has a case for every send guard", () => expect(Object.keys(sendCases).sort()).toEqual(SEND_GUARDS.map(g => g.id).sort()));
  it.each(SEND_GUARDS.map(g => [g.id, g] as const))("send guard %s refuses its case, and its case passes it once removed", async (id, guard) => {
    const { row, args } = await sendCases[id]!();
    const typed = core.sent.length;
    const withAll = await driver.send(row, args) as Record<string, any>;
    expect(withAll.error).toBeDefined();
    expect(core.sent.length).toBe(typed);
    driver = make({ send: SEND_GUARDS.filter(g => g !== guard) as Guard<any>[] });
    const without = await driver.send(row, args) as Record<string, any>;
    expect(without.error?.message).not.toBe(withAll.error.message);
  });
  const interruptCases: Record<string, () => Promise<ToolChild>> = {
    taken_over: async () => { const row = await opened(); await driver.send(row, { task: "hi" }); core.report(row.terminal, "working", 0); driver.personTyped(row.terminal); return row; },
    no_turn: async () => { const row = await opened(); core.report(row.terminal, "working", 0); return row; },
    no_status: async () => { const row = await opened(); await driver.send(row, { task: "hi" }); core.report(row.terminal, null); return row; },
    waiting_human: async () => { const row = await opened(); await driver.send(row, { task: "hi" }); core.report(row.terminal, "blocked", 0, "permission"); return row; },
    not_working: async () => { const row = await opened(); await driver.send(row, { task: "hi" }); core.report(row.terminal, "idle", 0); return row; },
  };
  it("has a case for every interrupt guard", () => expect(Object.keys(interruptCases).sort()).toEqual(INTERRUPT_GUARDS.map(g => g.id).sort()));
  it.each(INTERRUPT_GUARDS.map(g => [g.id, g] as const))("interrupt guard %s answers its case with no key pressed, and its case changes once removed", async (id, guard) => {
    const row = await interruptCases[id]!();
    const withAll = await driver.interrupt(row, undefined);
    expect(core.interrupts).toEqual([]);
    driver = make({ interrupt: INTERRUPT_GUARDS.filter(g => g !== guard) as Guard<any>[] });
    const without = await driver.interrupt(row, undefined);
    expect(JSON.stringify(without)).not.toBe(JSON.stringify(withAll));
  });
});

describe("who an agent may open as a TUI (FAP open decision 4)", () => {
  it("never opens an agent whose launch neither pins nor tells its mode, nor one that does not say its version", async () => {
    expect(["opencode", "pi", "omo", "omp", "codex", "claude"].filter(kind => driver.opens(kind))).toEqual(["omo", "omp", "codex", "claude"]);
    versionOut = null;
    expect(await open()).toMatchObject({ error: { code: "unsupported" } });
    expect(core.runs).toEqual([]);
  });
});

describe("a Codex child on its own server", () => {
  const codex = async () => {
    const key = runs.reserve(1);
    versionOut = "codex-cli 0.171.0";
    const row = await driver.open({ run, kind: "codex", cwd: dir, key, args: {}, regranted: () => null });
    if ("error" in row) throw new Error(JSON.stringify(row));
    return row;
  };
  it("runs on the server, sends as data, and only the server's word for that turn ends it", async () => {
    const row = await codex();
    expect(core.runs[0]!.argv).toEqual(["/state/ovis-codex-x/launch"]);
    expect(driver.ref(row)).toMatchObject({ tier: "A" });
    expect(await driver.send(row, { task: "fix it" })).toMatchObject({ kind: "accepted", receipt: { delivery: "confirmed" } });
    expect([server.typed, core.sent]).toEqual([["fix it"], []]);
    core.report(row.terminal, "done", 1);
    now += 60_000;
    expect(await driver.result(row, `${row.id}.1`)).toMatchObject({ kind: "state" });
    server.over(true); await Promise.resolve(); await Promise.resolve();
    expect(await driver.result(row, `${row.id}.1`)).toMatchObject({ stop_reason: "end_turn", end_from: "sdk", turn_end: "strong" });
  });
  it("hands a thread's json_schema to the server as the turn's output schema, and asks for it in a typed prompt", async () => {
    const row = await codex();
    const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
    row.schema = schema;
    await driver.send(row, { task: "check it" });
    expect([server.typed, server.schemas]).toEqual([["check it"], [schema]]);
    server.over(true); await Promise.resolve(); await Promise.resolve();
    // the server gone: the task is typed, one line that asks for the block
    server.serving = false;
    core.report(row.terminal, "idle", 1);
    await driver.send(row, { task: "again" });
    expect(core.sent.at(-1)?.text).toBe(`again (End your answer with one fenced JSON block that matches this JSON Schema: ${JSON.stringify(schema)})`);
  });
  it("asks for a schema the server cannot take strictly in the prompt it sends there, and a keyed retry stays the same task", async () => {
    const row = await codex();
    const loose = { type: "object", properties: { ok: { type: "boolean" } } };
    row.schema = loose;
    await driver.send(row, { task: "check it", key: "k1" });
    expect(server.schemas).toEqual([undefined]);
    expect(server.typed).toEqual([`check it (End your answer with one fenced JSON block that matches this JSON Schema: ${JSON.stringify(loose)})`]);
    // the original went with the strict schema through the server, its retry is typed with the line: still the same task
    row.schema = { ...loose, required: ["ok"], additionalProperties: false };
    const strictRow = await codex();
    strictRow.schema = row.schema;
    await driver.send(strictRow, { task: "again", key: "k2" });
    server.serving = false;
    expect(await driver.send(strictRow, { task: "again", key: "k2" })).toMatchObject({ kind: "accepted", duplicate: true, turn_id: `${strictRow.id}.1` });
    // and the other way: typed with the line first, through the server once it is back
    const typedFirst = await codex();
    typedFirst.schema = strictRow.schema;
    await driver.send(typedFirst, { task: "third", key: "k3" });
    server.serving = true;
    expect(await driver.send(typedFirst, { task: "third", key: "k3" })).toMatchObject({ kind: "accepted", duplicate: true });
  });
  it("ends a turn the server said failed as unknown", async () => {
    const row = await codex();
    await driver.send(row, { task: "fix it" });
    server.end = "failed"; server.over(true); await Promise.resolve(); await Promise.resolve();
    expect(row.turns[0]).toMatchObject({ end: "unknown" });
  });
  it("types nothing when the server does not take the task, and says why", async () => {
    const row = await codex();
    server.answer = "unsent";
    expect(await driver.send(row, { task: "fix it" })).toMatchObject({ error: { code: "busy" } });
    server.answer = "started";
    takeOver = () => driver.personTyped(row.terminal);
    expect(await driver.send(row, { task: "fix it" })).toMatchObject({ error: { code: "taken_over" } });
    expect([server.typed, core.sent, row.turns]).toEqual([[], [], []]);
  });
  it("is tier B where the server did not come up and the TUI runs alone", async () => {
    const plain = new TerminalDriver({ core, ledger, runs, now: () => now, address: join(dir, "hub.sock"), which: binary => `/bin/${binary}`, version: async () => "codex-cli 0.171.0",
      approvals, conversation: async () => turns, answerGraceMs: 0 });
    const row = await plain.open({ run, kind: "codex", cwd: dir, key: runs.reserve(1), args: {}, regranted: () => null });
    if ("error" in row) throw new Error(JSON.stringify(row));
    expect(core.runs.at(-1)!.argv![0]).toBe("/bin/codex");
    expect(plain.ref(row)).toMatchObject({ tier: "B" });
  });
});

describe("a send hc never confirmed", () => {
  it("leaves the session busy only until hc rests past the hook's grace, then the next task goes", async () => {
    const row = await opened();
    core.sendAnswer = new Error("hc did not answer");
    expect(await driver.send(row, { task: "one" })).toMatchObject({ error: { code: "unavailable" } });
    core.sendAnswer = { turn: 0, status: "idle", started: true };
    expect(await driver.send(row, { task: "two" })).toMatchObject({ error: { code: "busy" } });
    now += 15_000;
    expect(await driver.send(row, { task: "two" })).toMatchObject({ kind: "accepted", turn_id: `${row.id}.2` });
    expect(row.turns[0]).toMatchObject({ end: "unknown", term: { end_from: "terminal", turn_end: "weak" } });
  });
});

describe("command", () => {
  const atPrompt = async () => true;
  it("types the agent's own line into a pane at rest at an empty prompt, only while hc still sees it idle, and keeps no turn for it", async () => {
    core.report("t1", "idle");
    expect(await driver.command("t1", "claude", "/model claude-sonnet-5-5", atPrompt)).toBeNull();
    expect([core.sent, core.sentIf]).toEqual([[{ terminal: "t1", text: "/model claude-sonnet-5-5" }], ["idle"]]);
    expect(driver.adoptedRow("t1")?.turns).toEqual([]);
  });
  it("types nothing while the agent works, waits on a person, shows a dialog, holds a person's draft, or has ended", async () => {
    core.report("t1", "working");
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "busy" } });
    core.report("t1", "blocked", 0, "approval");
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "waiting_human" } });
    core.report("t1", "idle");
    expect(await driver.command("t1", "claude", "/model x", async () => false)).toMatchObject({ error: { code: "busy" } });
    draft = "half a message";
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "taken_over" } });
    draft = null;
    await core.kill("t1");
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "unknown_session" } });
    expect(core.sent).toEqual([]);
  });
  it("types nothing once another program took the pane's foreground, or the agent began working, while the checks ran", async () => {
    core.report("t1", "idle");
    takeOver = () => { const t = core.terminals.get("t1")!; core.terminals.set("t1", { ...t, foreground: { argv: ["sh"], cwd: "/", name: "sh", pid: 8 } }); };
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "unsupported" } });
    core.report("t1", "idle");
    core.terminals.set("t1", { ...core.terminals.get("t1")!, foreground: { argv: ["claude"], cwd: "/", name: "claude", pid: 7 } });
    takeOver = () => core.report("t1", "working");
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "busy" } });
    expect(core.sent).toEqual([]);
  });
  it("clears nothing from the box, not even a task Claude put back after the person's own interrupt", async () => {
    core.report("t1", "idle");
    const row = driver.adopt("t1", "claude");
    row.turns.push({ key: null, n: 1, seq: 0, end: "cancelled", term: { base: 0, at: 0, text: "fix the tests", began: null, hook: null, ended_at: null } });
    draft = "fix the tests";
    expect(await driver.command("t1", "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "taken_over" } });
    expect([cleared, core.sent]).toEqual([[], []]);
  });
  it("types nothing into an agent's child whose turn still runs", async () => {
    const row = await opened();
    expect(await driver.send(row, { task: "work" })).toMatchObject({ kind: "accepted" });
    core.report(row.terminal, "idle");
    expect(await driver.command(row.terminal, "claude", "/model x", atPrompt)).toMatchObject({ error: { code: "busy" } });
    expect(core.sent).toEqual([{ terminal: row.terminal, text: "work" }]);
  });
});
