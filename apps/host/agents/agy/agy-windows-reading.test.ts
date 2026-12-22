import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as herdr from "../../herdr/client.ts";
import * as selection from "../../panes/agy-selection.ts";
import { paneConversation, toolOutput } from "../../panes/conversation.ts";
import { readPrompt } from "../../panes/prompt-read.ts";
import { handleSideQuestionRequest, SIDE_QUESTION_PATH, type SideQuestionSources } from "../../panes/side-question.ts";
import { paneTranscript } from "../../panes/transcript-paths.ts";
import { forgetTranscriptState } from "../../panes/transcript-state.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import * as restartManager from "../../platform/windows-restart-manager.ts";
import * as processes from "../common/agent-processes.ts";
import { agyFreshSession, agyShown, readAgyStore, resolveAgyStore, type AgyStore } from "./agy-store.ts";
import type { AgyReading } from "./agy-windows-reading.ts";

const SHELL = 1001;
const AGY = 1003;
const BORN = 1_798_000_000_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const filetime = (ms: number) => BigInt(ms + 11_644_473_600_000) * 10_000n + 1_234n;

/** One Windows PC: its panes with their processes, and which process has which presence lock open. */
class Pc {
  panes: HerdrPane[] = [];
  rows: ProcessRow[] = [];
  open: { lock: string; pid: number; born: number }[] = [];
  /** the runtime names agy itself as what runs in the pane, not its shell */
  front = false;
  /** the Restart Manager answers nothing */
  silent = false;
  asked: string[][] = [];
  onAsk: () => void = () => {};
  constructor(readonly root: string) {}

  conversation(n: number, written = true): string {
    const lock = join(this.root, "presence", `${id(n)}.lock`);
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, "");
    const ledger = join(this.root, "brain", id(n), ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(dirname(ledger), { recursive: true });
    mkdirSync(join(this.root, "conversations"), { recursive: true });
    const db = new Database(join(this.root, "conversations", `${id(n)}.db`), { create: true });
    try {
      db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER)");
      if (written) db.exec("INSERT INTO steps VALUES (0, 3), (1, 3)");
    } finally { db.close(); }
    const step = (step_index: number, type: string, content: string) => JSON.stringify({ step_index, type, status: "DONE", content }) + "\n";
    if (written) writeFileSync(ledger, step(0, "USER_INPUT", `prompt ${n}`) + step(1, "GENERIC", "x".repeat(5000)));
    return lock;
  }

  pane(name: string, { shell = SHELL, pid = AGY, args = "", reported }: { shell?: number; pid?: number; args?: string; reported?: number } = {}): void {
    this.panes.push({ pane_id: name, terminal_id: name, tab_id: "tab", workspace_id: "ws", agent: "agy", agent_status: "idle", focused: false, revision: 1, cwd: this.root } as HerdrPane);
    this.rows.push(
      { pid: shell, parent: 500, path: "C:\\Program Files\\PowerShell\\pwsh.exe", commandLine: "pwsh.exe -NoExit", started: BORN - 1000 },
      { pid, parent: shell, path: "C:\\bin\\agy.exe", commandLine: `agy.exe${args}`, started: BORN },
    );
    if (reported !== undefined) this.report(name, reported);
  }

  report(name: string, n: number | string | null, agent = "agy", kind = "id"): void {
    this.panes = this.panes.map((pane) => pane.pane_id !== name ? pane
      : { ...pane, agent_session: n === null ? null : { source: "herdr:antigravity_cli", agent, kind, value: typeof n === "number" ? id(n) : n } });
  }

  shows(n: number, pid = AGY, born = BORN): void {
    this.open = [...this.open.filter((entry) => entry.pid !== pid), { lock: join(this.root, "presence", `${id(n)}.lock`), pid, born }];
  }
}

let pc: Pc;
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let restore: (() => void)[] = [];
beforeEach(() => {
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  const appData = process.env["ANTIGRAVITY_APP_DATA_DIR"];
  const spies = [
    spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({ panes: pc.panes, agents: [], layouts: [], tabs: [], workspaces: [], protocol: 1, version: "test" })),
    spyOn(herdr, "herdrRpc").mockRejectedValue(new Error("no screen in fixture")),
    spyOn(herdr, "paneProcessInfo").mockImplementation(async (name) => {
      const index = pc.panes.findIndex((pane) => pane.pane_id === name);
      if (index < 0) throw new Error("no such pane");
      const shell = pc.rows.filter((row) => row.parent === 500)[index]!.pid;
      return { pane_id: name, shell_pid: shell, foreground_processes: [pc.front ? { pid: AGY, name: "agy.exe", argv: ["agy.exe"] } : { pid: shell, name: "pwsh.exe", argv: ["pwsh.exe", "-NoExit"] }] };
    }),
    spyOn(processes, "recentProcessTable").mockImplementation(async () => pc.rows),
    spyOn(restartManager, "windowsFileUsers").mockImplementation((paths) => {
      pc.asked.push([...paths]);
      pc.onAsk();
      if (pc.silent) return null;
      const holders = new Map(pc.open.filter((entry) => paths.includes(entry.lock)).map((entry) => [entry.pid, { pid: entry.pid, started: filetime(entry.born) }]));
      return [...holders.values()];
    }),
  ];
  restore = [
    ...spies.map((spy) => () => spy.mockRestore()),
    () => { if (appData === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"]; else process.env["ANTIGRAVITY_APP_DATA_DIR"] = appData; },
    () => Object.defineProperty(process, "platform", platform),
    forgetTranscriptState,
  ];
});
afterEach(() => { for (const undo of restore) undo(); });

const onPc = (run: () => Promise<void>) => () => withTempDir("agy-windows-", async (dir) => {
  pc = new Pc(realpathSync(dir));
  process.env["ANTIGRAVITY_APP_DATA_DIR"] = pc.root;
  await run();
});

/** the first prompt of the conversation Chat shows for the pane, or why it shows none */
const shown = (name: string) => paneConversation(name).then(
  (answer) => { const part = answer.turns[0]?.parts[0]; return part?.kind === "text" ? part.text : "nothing"; },
  (error: Error) => error.message,
);

it("shows the conversation Herdr reports, once this pane's agy has it open", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  expect(await shown("left")).toBe("prompt 1");
}));

it("shows the conversation agy was started with where the runtime reports none, as herdr-core", onPc(async () => {
  pc.conversation(1);
  for (const [name, args] of [["words", ` --conversation ${id(1)}`], ["equals", ` --model x --conversation=${id(1)}`]] as const) {
    pc.panes = [];
    pc.rows = [];
    pc.pane(name, { args });
    pc.shows(1);
    expect(await shown(name), args).toBe("prompt 1");
  }
}));

it("names no conversation without a report or an argument, though agy has one open", onPc(async () => {
  pc.conversation(1);
  for (const args of ["", " -c", " --continue", " --conversation", " --conversation latest", ` -p --conversation-title=${id(1)}`, ` -- --conversation ${id(1)}`]) {
    pc.panes = [];
    pc.rows = [];
    pc.pane("left", { args });
    pc.shows(1);
    expect(await shown("left"), args).toBe("no_session_path");
  }
}));

it("shows neither of two different names, nor one from a report it cannot read", onPc(async () => {
  pc.conversation(1);
  pc.conversation(2);
  pc.pane("left", { args: ` --conversation ${id(1)}`, reported: 2 });
  for (const open of [1, 2]) {
    pc.shows(open);
    expect(await shown("left")).toBe("no_session_path");
  }
  pc.shows(1);
  pc.report("left", 1);
  expect(await shown("left")).toBe("prompt 1");
  pc.report("left", 1, "agy", "path");
  expect(await shown("left")).toBe("no_session_path");
  pc.report("left", "not-a-session");
  expect(await shown("left")).toBe("no_session_path");
  // what another agent left in this pane names nothing of agy's
  pc.report("left", 2, "claude");
  expect(await shown("left")).toBe("prompt 1");
}));

it("follows /new and a resume, and shows nothing until the new conversation is reported", onPc(async () => {
  for (const n of [1, 2, 3]) pc.conversation(n);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  expect(await shown("left")).toBe("prompt 1");
  // Herdr's hook runs with a message, so its report still names the conversation agy has left
  pc.shows(2);
  expect(await shown("left")).toBe("no_session_path");
  pc.report("left", 2);
  expect(await shown("left")).toBe("prompt 2");
  pc.shows(1);
  expect(await shown("left")).toBe("no_session_path");
  pc.report("left", 1);
  expect(await shown("left")).toBe("prompt 1");
}));

it("does not take a start argument for the conversation agy has moved on from", onPc(async () => {
  pc.conversation(1);
  pc.conversation(2);
  pc.pane("left", { args: ` --conversation ${id(1)}` });
  pc.shows(2);
  expect(await shown("left")).toBe("no_session_path");
}));

it("refuses a page whose conversation agy leaves while it is read", onPc(async () => {
  pc.conversation(1);
  pc.conversation(2);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  expect(await shown("left")).toBe("prompt 1");
  const questions = pc.asked.length;
  for (let at = 1; at <= questions; at++) {
    pc.shows(1);
    pc.asked = [];
    pc.onAsk = () => { if (pc.asked.length === at) pc.shows(2); };
    expect(await shown("left"), `switched at question ${at}`).toBe("no_session_path");
  }
}));

it("refuses a conversation while agy has another one open as well", onPc(async () => {
  const [, second] = [pc.conversation(1), pc.conversation(2)];
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  pc.open.push({ lock: second, pid: AGY, born: BORN });
  expect(await shown("left")).toBe("no_session_path");
}));

it("keeps two agy panes in one folder apart, also when a report names the other's conversation", onPc(async () => {
  pc.conversation(1);
  pc.conversation(2);
  pc.pane("left", { reported: 1 });
  pc.pane("right", { shell: 2001, pid: 2003, reported: 2 });
  pc.shows(1);
  pc.shows(2, 2003);
  expect(await shown("left")).toBe("prompt 1");
  expect(await shown("right")).toBe("prompt 2");
  pc.report("left", 2);
  expect(await shown("left")).toBe("no_session_path");
  expect(await shown("right")).toBe("prompt 2");
  // both have the one file open: whose conversation it is cannot be told
  pc.shows(2);
  expect(await shown("left")).toBe("no_session_path");
  expect(await shown("right")).toBe("no_session_path");
}));

it("shows nothing of a conversation whose agy exited, was replaced or lost its number", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  expect(await shown("left")).toBe("prompt 1");
  pc.open = [];
  expect(await shown("left"), "the lock file outlives its agy").toBe("no_session_path");
  pc.shows(1, AGY, BORN + 60_000);
  expect(await shown("left"), "another process with the same number").toBe("no_session_path");
  pc.shows(1, AGY, BORN);
  pc.rows = pc.rows.map(({ pid, parent, path, commandLine }) => ({ pid, parent, path, commandLine }));
  expect(await shown("left"), "a process whose start cannot be read").toBe("no_session_path");
}));

it("shows nothing for a closed pane", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  expect(await shown("left")).toBe("prompt 1");
  pc.panes = [];
  expect(await shown("left")).toBe("pane_not_found");
}));

it("shows nothing when Windows does not say who has the file open, or no ledger is written", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  pc.silent = true;
  expect(await shown("left")).toBe("no_session_path");
  pc.silent = false;
  pc.conversation(2, false);
  pc.shows(2);
  pc.report("left", 2);
  expect(await shown("left")).toBe("no_session_path");
}));

it("answers a tool's output only while its conversation is still open", onPc(async () => {
  pc.conversation(1);
  pc.conversation(2);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  const tool = (await paneConversation("left")).turns.flatMap((turn) => turn.parts).find((part) => part.kind === "tool");
  const ref = tool?.kind === "tool" ? tool.output_ref! : "";
  expect(await toolOutput("left", ref)).toBe("x".repeat(5000));
  pc.shows(2);
  expect(await toolOutput("left", ref)).toBeNull();
}));

it("asks no side question of it, which would be typed into the terminal", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  const typed: unknown[] = [];
  const request = new Request("http://localhost/api/side-question", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pane_id: "left", question: "why?" }) });
  const answer = await handleSideQuestionRequest(request, SIDE_QUESTION_PATH, {
    pane: async () => ({ pane: pc.panes[0]!, cwd: pc.root }),
    transcript: (name: string) => paneTranscript(name),
    locate: () => ({ command: "/bin/agy" }),
    runner: async (...args: unknown[]) => { typed.push(args); throw new Error("ran"); },
    terminal: { ask: async (...args: unknown[]) => { typed.push(args); } },
  } as unknown as SideQuestionSources);
  expect(await answer?.json()).toMatchObject({ error: { code: "side_question_unsupported" } });
  expect(typed).toEqual([]);
}));

it("proves nothing to send with: no selection, store, shown session or start screen", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { args: ` --conversation ${id(1)}`, reported: 1 });
  pc.shows(1);
  expect(await shown("left")).toBe("prompt 1");
  const sendable: AgyReading extends AgyStore ? true : false = false;
  expect(sendable).toBe(false);
  const [pane] = pc.panes;
  using _screen = spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as never);
  expect(await selection.agySelection("left")).toBeNull();
  expect(await resolveAgyStore(pane!)).toBeNull();
  expect(await readAgyStore(pane!)).toBeNull();
  expect(await agyShown(pane!)).toBeUndefined();
  expect(await agyFreshSession(pane!, "")).toBeNull();
}));

it("hands out no card of it to answer, though its screen draws one", onPc(async () => {
  pc.conversation(1);
  pc.pane("left", { reported: 1 });
  pc.shows(1);
  pc.front = true;
  pc.panes = pc.panes.map((pane) => ({ ...pane, agent_status: "blocked" }));
  const { turns } = JSON.parse(readFileSync(join(import.meta.dir, "../../fixtures/record-cards/agy.json"), "utf8")) as { turns: { turn: string; screen: string }[] };
  using _screen = spyOn(herdr, "paneRead").mockResolvedValue({ text: turns.find(({ turn }) => turn === "short-a1")!.screen } as never);
  expect(await shown("left")).toBe("prompt 1");
  expect(await readPrompt("left")).toMatchObject({ prompt: null, stale: true });
  // the same screen is a card where Ovis knows which conversation takes the answer
  using _known = spyOn(selection, "agySelection").mockResolvedValue("known");
  expect((await readPrompt("left")).prompt?.kind).toBe("approval");
}));
