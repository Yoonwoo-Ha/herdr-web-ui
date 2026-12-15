import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as pages from "./transcript-pages.ts";
import * as herdr from "../herdr/client.ts";
import { handleSessionHistoryRequest } from "../routes/session-history-routes.ts";
import { AgentController } from "../core/agent-controller.ts";
import { HistoryChanged } from "../agents/common/conversation-shared.ts";
import { codexDisplayPage, loadedCodexView, readCodexHistoryView } from "./codex-history-view.ts";
import { codexDisplayRollout } from "../agents/codex/codex-display.ts";

const main = "01a278c8-a4d8-7bb3-8f99-82628e04046f";
const side = "01a278c8-ab7a-70b0-8228-8bcdb00ec42c";
const unavailable = "01a278c8-aba2-77e2-82e6-65f9dab5146f";
const parameters = (thread: string) => `agent=codex&pane_id=t1&view_thread=${thread}`;
const route = async (query: string, readOnly = false, agents = {} as AgentController) => {
  const url = new URL(`http://localhost/api/sessions/history?${query}`);
  return handleSessionHistoryRequest(new Request(url), url, { readOnly, agents });
};

it("refuses viewer access and malformed requests before looking up a Codex thread", async () => {
  expect((await route(parameters(main), true)).status).toBe(403);
  for (const query of [
    "agent=codex&view_thread=" + main,
    parameters(""),
    parameters("../../secret"),
    parameters(main) + "&view_thread=" + side,
    parameters(main).replace("codex", "claude"),
    parameters(main) + "&before=",
  ]) {
    expect((await route(query)).status).toBe(400);
  }
});

describe.skipIf(process.platform !== "linux" && process.platform !== "darwin")("a chosen Codex conversation", () => {
  let home: string;
  let db: Database;
  let child: ReturnType<typeof Bun.spawn>;
  let restore: () => void;
  let changed: boolean;
  const agents = () => new AgentController({ codexHome: home } as never, { captureLifetime: () => () => true } as never);
  const file = (id: string) => join(home, "sessions", "2026", "12", "15", `rollout-2026-12-15T01-00-00-${id}.jsonl`);
  const turn = (message: string) => [
    { type: "event_msg", payload: { type: "task_started" } },
    { type: "event_msg", payload: { type: "user_message", message } },
    { type: "event_msg", payload: { type: "agent_message", message: "answer" } },
  ];
  const lines = (id: string, turns: string[], extra: object = {}) =>
    [{ type: "session_meta", payload: { id, session_id: id, cwd: home, source: "vscode", thread_source: "user", ...extra } }, ...turns.flatMap(turn)]
      .map(entry => JSON.stringify(entry))
      .join("\n") + "\n";
  const rootText = () => lines(main, ["parent only"]);
  const sideHead = () => ({
    thread_source: "tui_side_chat",
    forked_from_id: main,
    history_base: { thread_id: main, end_byte_offset: Buffer.byteLength(rootText()), end_ordinal_exclusive: 4 },
  });

  beforeEach(async () => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "ovis-view-codex-")));
    mkdirSync(join(home, "sessions", "2026", "12", "15"), { recursive: true });
    mkdirSync(join(home, "thread-writer-locks"));
    writeFileSync(file(main), rootText());
    writeFileSync(file(side), lines(side, ["side first", "side latest"], sideHead()));
    db = new Database(join(home, "state_5.sqlite"));
    db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, source TEXT, thread_source TEXT, agent_role TEXT, archived INTEGER)");
    for (const id of [main, side])
      db.query("INSERT INTO threads VALUES (?, ?, 'vscode', ?, NULL, 0)").run(id, file(id), id === main ? "user" : "tui_side_chat");
    const running = Bun.spawn(
      [
        "python3",
        "-c",
        "import sys,fcntl\nlocks=[open(f,'a') for f in sys.argv[1:]]\nfor f in locks: fcntl.flock(f,fcntl.LOCK_EX)\nprint('ready',flush=True)\nsys.stdin.read()",
        ...[main, side].map(id => join(home, "thread-writer-locks", id + ".lock")),
      ],
      { env: { ...process.env, CODEX_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    );
    child = running;
    expect((await running.stdout.getReader().read()).done).toBe(false);
    changed = false;
    const snap = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => ({
      version: "test",
      protocol: 1,
      panes: [
        {
          pane_id: "t1",
          terminal_id: changed ? "t2" : "t1",
          tab_id: "tab",
          workspace_id: "w",
          cwd: home,
          agent: "codex",
          agent_status: "working" as const,
          focused: true,
          revision: 1,
        },
      ],
      workspaces: [],
      tabs: [],
      layouts: [],
      agents: [],
    }));
    const proc = spyOn(herdr, "paneProcessInfo").mockResolvedValue({
      foreground_processes: [{ pid: child.pid, argv: ["codex", "--yolo"] }],
    } as never);
    restore = () => {
      snap.mockRestore();
      proc.mockRestore();
    };
  });

  afterEach(async () => {
    restore?.();
    if (child) {
      child.kill();
      await child.exited;
    }
    db?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("reads a loaded ID in the live store and refuses missing IDs or another store", async () => {
    const response = await route(parameters(main), false, agents());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      thread_id: main,
      conversation: { source: "codex-transcript", turns: [{ role: "user" }, { role: "assistant" }] },
    });
    expect((await route(parameters(unavailable), false, agents())).status).toBe(404);
    expect((await route(parameters(main) + "&before=stale", false, agents())).status).toBe(409);
    expect(await readCodexHistoryView("t1", main, {}, join(home, "wrong"))).toBeNull();
  });

  it("follows the focused editor on /side and refuses an unverified selection", async () => {
    const complete = (question: string, answer: string) => [
      { type: "event_msg", payload: { type: "item_completed", turn_id: question, item: { type: "UserMessage", content: [{ type: "text", text: question }] } } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: question, last_agent_message: answer } },
    ].map(row => JSON.stringify(row)).join("\n") + "\n";
    const parent = rootText() + complete("parent only", "answer");
    writeFileSync(file(main), parent);
    const sideRows = lines(side, ["side first"], { ...sideHead(), history_base: {
      thread_id: main, end_byte_offset: Buffer.byteLength(parent), end_ordinal_exclusive: 6,
    } });
    writeFileSync(file(side), sideRows + complete("side first", "answer"));
    const columns = [
      "› parent only   │› side first", "                │", "• answer        │• answer", "                │",
      "  Worked for 1s │  Worked for 1s", "                │", "›               │› Ask a follow-up question",
      "                │", "  gpt-5.4 default · project │  gpt-5.4 default · project · Agent",
      "                │  Side from main thread · ^/ to switch · ^c to archive",
    ];
    const base = await herdr.sessionSnapshot();
    const current = { ...base.panes[0]!, agent_status: "idle" as const };
    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ ...base, panes: [current] });
    const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: columns.join("\n"), truncated: false }) as never);
    const hint = { pid: child.pid, time: Math.floor(Date.now() / 1000), threadId: main };
    try {
      expect(await codexDisplayRollout(current, hint, home)).toMatchObject({ path: file(side), side });
      const result = await codexDisplayPage(current, {}, home, herdr.herdrSocketPath());
      expect(result?.turns).toHaveLength(2);
      expect(JSON.stringify(result?.turns)).toContain("side first");
      expect(JSON.stringify(result?.turns)).not.toContain("parent only");
      columns[6] = "› Ask Codex to do anything │› Ask a follow-up question";
      expect(await codexDisplayRollout(current, hint, home)).toBeNull();
      columns[6] = "› Ask Codex to do anything │›";
      columns[9] = "  ← for agents · ? for shortcuts · ^/ for side │";
      expect(await codexDisplayRollout(current, hint, home)).toMatchObject({ path: file(main) });
      const working = (text: string) => [
        { type: "event_msg", payload: { type: "task_started", turn_id: "new" } },
        { type: "event_msg", payload: { type: "item_completed", turn_id: "new", item: { type: "UserMessage", content: [{ type: "text", text }] } } },
      ].map(row => JSON.stringify(row)).join("\n") + "\n";
      writeFileSync(file(side), sideRows + complete("side first", "answer") + working("different question"));
      expect(await codexDisplayRollout(current, hint, home)).toMatchObject({ path: file(main) });
      writeFileSync(file(side), sideRows + complete("side first", "answer") + working("parent only"));
      expect(await codexDisplayRollout(current, hint, home)).toBeNull();
    } finally { read.mockRestore(); snapshot.mockRestore(); }
  });

  it("shows only the side conversation across pages and cannot page back into inherited parent turns", async () => {
    const current = await readCodexHistoryView("t1", side, { prompts: 1 }, home);
    expect(current?.turns).toHaveLength(2);
    expect(JSON.stringify(current?.turns)).toContain("side latest");
    const earlier = await readCodexHistoryView("t1", side, { before: current!.cursor! }, home);
    expect(JSON.stringify(earlier?.turns)).toContain("side first");
    expect(JSON.stringify(earlier?.turns)).not.toContain("parent only");
    expect(earlier?.cursor).toBeNull();
    const cursor = current!.cursor!;
    const newest = await readCodexHistoryView("t1", side, { from: cursor }, home);
    expect(newest?.turns).toEqual(current!.turns);
    const empty = await readCodexHistoryView("t1", side, { before: cursor, since: cursor }, home);
    expect(empty?.turns).toEqual([]);
    const parent = current!.history_id + ":1";
    for (const page of [{ before: parent }, { from: parent }, { before: cursor, since: parent }, { from: "retired:1" }]) {
      await expect(readCodexHistoryView("t1", side, page, home)).rejects.toBeInstanceOf(HistoryChanged);
    }
  });

  it("does not release a chosen page if the terminal was replaced while reading", async () => {
    const read = pages.transcriptPage;
    const page = spyOn(pages, "transcriptPage").mockImplementationOnce((...args) => {
      const result = read(...args);
      changed = true;
      return result;
    });
    try {
      expect(await readCodexHistoryView("t1", main, {}, home)).toBeNull();
      expect(page).toHaveBeenCalledTimes(1);
    } finally {
      page.mockRestore();
    }
  });

  it("rejects a side child with no proven parent, subagents, archived or foreign paths", async () => {
    expect(await loadedCodexView(home, side)).toMatchObject({ parent: main });
    writeFileSync(file(side), lines(side, ["side"], { ...sideHead(), forked_from_id: unavailable }));
    expect(await loadedCodexView(home, side)).toBeNull();
    db.exec("UPDATE threads SET agent_role='worker'");
    expect(await loadedCodexView(home, main)).toBeNull();
    db.exec("UPDATE threads SET agent_role=NULL, archived=1");
    expect(await loadedCodexView(home, main)).toBeNull();
    db.query("UPDATE threads SET archived=0, rollout_path=?").run(join(home, "out.jsonl"));
    expect(await loadedCodexView(home, main)).toBeNull();
  });
});
