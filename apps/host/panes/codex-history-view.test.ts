import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexStatusMarker } from "../../../packages/protocol/codex-statusline.ts";
import * as pages from "./transcript-pages.ts";
import * as herdr from "../herdr/client.ts";
import * as codexHome from "../agents/codex/codex-home.ts";
import * as processStart from "../platform/process-start.ts";
import { handleSessionHistoryRequest } from "../routes/session-history-routes.ts";
import { AgentController } from "../core/agent-controller.ts";
import { HistoryChanged } from "../agents/common/conversation-shared.ts";
import { codexDisplayPage, loadedCodexView, readCodexHistoryView } from "./codex-history-view.ts";
import { codexDisplayProcess, codexDisplayRollout } from "../agents/codex/codex-display.ts";
import * as runtime from "../runtime/capabilities.ts";
import { resumeReport } from "../agents/resume-report.ts";
import { watchCodexResume } from "../agents/codex/codex-resume-hint.ts";
import { paneProcessStore } from "../agents/codex/codex-home.ts";
import { DISPLAY_BOUND_MS, displayGeneration, endDisplayBinding, noteStatusShown } from "./codex-display-bind.ts";
import * as transcriptState from "./transcript-state.ts";
import * as locks from "../agents/codex/codex-held-threads.ts";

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
  let foreground: number;
  let daemon: (command: "state" | "listen" | "close") => Promise<void>;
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
        [
          "import sys,fcntl,os,socket",
          "locks=[open(f,'a') for f in sys.argv[1:]]",
          "for f in locks: fcntl.flock(f,fcntl.LOCK_EX)",
          "print('ready',flush=True)",
          "home = os.environ['CODEX_HOME']",
          "db = open(os.path.join(home, 'state_5.sqlite'))",
          "path = os.path.join(home, 'app-server-control', 'app-server-control.sock')",
          "for command in sys.stdin:",
          "  if command.strip() == 'state':",
          "    fcntl.lockf(db, fcntl.LOCK_SH, 510, 1073741826)",
          "  elif command.strip() == 'listen':",
          "    fcntl.lockf(db, fcntl.LOCK_UN, 510, 1073741826)",
          "    if os.path.exists(path): os.unlink(path)",
          "    listener = socket.socket(socket.AF_UNIX)",
          "    listener.bind(path)",
          "    listener.listen()",
          "  else: listener.close()",
          "  print('ready',flush=True)",
        ].join("\n"),
        ...[main, side].map(id => join(home, "thread-writer-locks", id + ".lock")),
      ],
      { env: { ...process.env, CODEX_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "inherit" },
    );
    child = running;
    const reader = running.stdout.getReader();
    expect((await reader.read()).done).toBe(false);
    daemon = async command => {
      await running.stdin.write(command + "\n");
      await running.stdin.flush();
      expect((await reader.read()).done).toBe(false);
    };
    foreground = child.pid;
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
    const proc = spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
      foreground_processes: [{ pid: foreground, argv: ["codex", "--yolo"] }],
    } as never));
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

  const footer = (value: string) => [
    "• A long answer with its beginning off screen.", "", "› Ask Codex to do anything", "", "  " + value,
    "  ← for agents · ? for shortcuts",
  ].join("\n");

  it("matches a status ID or MCP marker across 65 threads and rejects a name collision in the last batch", async () => {
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const writer = (await locks.heldThreadIds(home, child.pid))!.get(main)!;
    const peers: string[] = Array.from({ length: 64 }, () => crypto.randomUUID());
    db.exec("ALTER TABLE threads ADD COLUMN title TEXT");
    const insert = db.query("INSERT INTO threads VALUES (?, ?, 'vscode', 'user', NULL, 0, NULL)");
    for (const id of peers) insert.run(id, file(id));
    const peerLocks = peers.map(id => [id, writer] as const);
    // Fix the order so the chosen thread can be last, or the last peer can contradict an earlier match.
    using held = spyOn(locks, "heldThreadIds").mockResolvedValue(new Map([...peerLocks, [main, writer]]));
    let shown = main;
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: footer(shown), truncated: false }) as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    const config = join(home, "config.toml");
    const expected = await readCodexHistoryView("t1", main, {}, home);
    expect(expected?.turns).toHaveLength(2);
    writeFileSync(config, '[tui]\nstatus_line = ["thread-id"]');
    expect((await display())?.history_id).toBe(expected!.history_id);
    writeFileSync(config, '[tui]\nstatus_line_provider = {server="ovis", tool="ovis_statusline"}');
    shown = codexStatusMarker(main)!;
    expect((await display())?.history_id).toBe(expected!.history_id);
    shown = codexStatusMarker(main, Date.now() - 10_000)!;
    expect(await display()).toBeNull();
    held.mockResolvedValue(new Map([[main, writer], ...peerLocks]));
    writeFileSync(config, '[tui]\nstatus_line = ["thread-id"]');
    shown = main;
    expect((await display())?.history_id).toBe(expected!.history_id);
    db.query("UPDATE threads SET title = ? WHERE id = ?").run(main, peers.at(-1)!);
    expect(await display()).toBeNull();
  });

  function hiddenTui() {
    const folder = join(home, "tmp", "arg0-linux");
    const launcher = join(folder, "codex-arg0A1b2C3");
    mkdirSync(launcher, { recursive: true, mode: 0o700 });
    const lock = join(launcher, ".lock");
    const logs = join(home, "logs_2.sqlite");
    const tui = Bun.spawn(["python3", "-c", [
      "import ctypes, fcntl, sys",
      "logs, launcher = [open(path, 'a+') for path in sys.argv[1:3]]",
      "fcntl.lockf(logs, fcntl.LOCK_SH, 510, 1073741826)",
      "fcntl.flock(launcher, fcntl.LOCK_EX)",
      "assert ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) == 0",
      "print('ready', flush=True)",
      "input()",
      "logs.close()",
      "print('idle', flush=True)",
      "input()",
      "other = open(sys.argv[3], 'a+')",
      "fcntl.lockf(other, fcntl.LOCK_SH, 510, 1073741826)",
      "print('other', flush=True)",
      "sys.stdin.read()",
    ].join("\n"), logs, lock, join(home, "other.sqlite")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    foreground = tui.pid;
    return { tui, folder, lock, logs };
  }

  it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("displays only the configured status thread when a hidden TUI leaves state locks to its daemon", async () => {
    const { tui, folder, lock, logs } = hiddenTui();
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const read = spyOn(herdr, "paneRead").mockResolvedValue({ text: footer(main), truncated: false } as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    try {
      expect((await tui.stdout.getReader().read()).done).toBe(false);
      expect(await display()).toBeNull();
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      expect(await display()).toBeNull();
      await daemon("state");
      expect(await display()).toMatchObject({ screen: true, turns: [{ role: "user" }, { role: "assistant" }] });
      expect(await codexDisplayProcess(pane, home)).toBeNull();
      expect(await codexDisplayProcess(pane, home, { threadId: side, hint: null })).toBeNull();
      expect((await readCodexHistoryView("t1", main, {}, home))?.turns).toHaveLength(2);
      expect(await readCodexHistoryView("t1", side, {}, home)).toBeNull();
      expect(await paneProcessStore({ pid: tui.pid, argv: ["codex"] }, home)).toBeNull();
      const here = spyOn(runtime, "capabilities").mockReturnValue(runtime.HERDR_CORE);
      const stream = watchCodexResume("t1", "t1");
      const hint = { pid: tui.pid, time: Math.floor(Date.now() / 1000) };
      try {
        expect((await readCodexHistoryView("t1", main, {}, home))?.turns).toHaveLength(2);
        for (const report of [
          resumeReport({ ...hint, argv: ["/bin/codex", "resume", side], cwd: home }, "0".repeat(32))!,
          resumeReport({ ...hint, clear: true }, "0".repeat(32))!,
          "\x1b]7577;malformed\x07",
        ]) {
          stream.feed(report);
          expect(await readCodexHistoryView("t1", main, {}, home)).toBeNull();
        }
      } finally { stream.close(); here.mockRestore(); }
      fs.unlinkSync(join(home, "config.toml"));
      expect(await display()).toBeNull();
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      read.mockResolvedValueOnce({ text: footer("gpt-5.4"), truncated: false } as never);
      expect(await display()).toBeNull();
      fs.chmodSync(folder, 0o755);
      expect(await display()).toBeNull();
      fs.chmodSync(folder, 0o700);
      for (const path of [lock, logs, join(home, "state_5.sqlite")]) {
        fs.linkSync(path, path + ".other");
        expect(await display()).toBeNull();
        fs.unlinkSync(path + ".other");
        fs.renameSync(path, path + ".old");
        fs.symlinkSync(path + ".old", path);
        expect(await display()).toBeNull();
        fs.unlinkSync(path);
        fs.renameSync(path + ".old", path);
      }
      const original = pages.transcriptPage;
      using page = spyOn(pages, "transcriptPage").mockImplementationOnce((...args) => {
        const answer = original(...args);
        fs.renameSync(lock, lock + ".old");
        writeFileSync(lock, "");
        return answer;
      });
      expect(await display()).toBeNull();
      expect(page).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
      tui.kill();
      await tui.exited;
    }
  });

  it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("keeps only the uniquely named status thread after the TUI drops its logs lock", async () => {
    const config = join(home, "config.toml");
    writeFileSync(config, '[tui]\nstatus_line = ["thread-id"]');
    db.exec(`PRAGMA journal_mode = WAL;
      ALTER TABLE threads ADD COLUMN cwd TEXT;
      ALTER TABLE threads ADD COLUMN name TEXT;
      ALTER TABLE threads ADD COLUMN title TEXT`);
    db.query("UPDATE threads SET cwd = ?, thread_source = 'user'").run(home);
    writeFileSync(file(side), lines(side, ["another conversation"]));
    const base = await herdr.sessionSnapshot();
    const pane = { ...base.panes[0]!, agent_status: "idle" as const, foreground_cwd: home, terminal_title: "Fix bug | Codex" };
    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ ...base, panes: [pane] });
    const screen = { text: footer(main), truncated: false } as never;
    const read = spyOn(herdr, "paneRead").mockResolvedValue(screen);
    const display = (current: typeof base.panes[number] = pane) => codexDisplayPage(current, {}, home, herdr.herdrSocketPath());
    const { tui } = hiddenTui();
    const reader = tui.stdout.getReader();
    const advance = async () => {
      await tui.stdin.write("\n");
      await tui.stdin.flush();
      expect((await reader.read()).done).toBe(false);
    };
    try {
      expect((await reader.read()).done).toBe(false);
      await daemon("state");
      const before = await display();
      expect(before?.turns).toHaveLength(2);
      read.mockResolvedValueOnce(screen).mockImplementationOnce(async () => {
        await advance();
        return screen;
      });
      expect(await display()).toBeNull();
      db.query("UPDATE threads SET name = CASE WHEN id = ? THEN 'Fix bug' ELSE 'Other' END").run(main);
      expect((await display())?.history_id).toBe(before!.history_id);
      expect(await codexDisplayProcess(pane, home)).toBeNull();
      expect(await readCodexHistoryView("t1", side, {}, home)).toBeNull();
      for (const terminal_title of [null, "Other | Codex", "Fix bug… | Codex", "My Fix bug | Codex", "Fix bug"]) {
        expect(await display({ ...pane, terminal_title })).toBeNull();
      }
      expect(await display({ ...pane, foreground_cwd: null })).toBeNull();
      expect(await display({ ...pane, foreground_cwd: "/other" })).toBeNull();
      expect(await display({ ...pane, cwd: "/other" })).toBeNull();
      expect(await display({ ...pane, cwd: "/other", foreground_cwd: "/other" })).toBeNull();
      db.query("UPDATE threads SET name = NULL, title = 'Fix bug' WHERE id = ?").run(main);
      expect(await display()).toBeNull();
      db.exec("UPDATE threads SET name = 'Fix bug'");
      expect(await display()).toBeNull();
      db.query("UPDATE threads SET name = 'Other', title = 'Fix bug' WHERE id = ?").run(side);
      expect(await display()).toBeNull();
      db.query("UPDATE threads SET name = 'Fix  bug', title = NULL WHERE id = ?").run(side);
      expect(await display()).toBeNull();
      db.query("UPDATE threads SET name = 'Other' WHERE id = ?").run(side);
      for (const id of [side, side.slice(0, 29) + "...", `${main} | ${side}`]) {
        expect(await display({ ...pane, terminal_title: `Fix bug | ${id}` })).toBeNull();
      }
      writeFileSync(config, '[tui]\nstatus_line_provider = {server="ovis", tool="ovis_statusline"}');
      read.mockResolvedValue({ text: footer(codexStatusMarker(main)!), truncated: false } as never);
      expect(await display()).toBeNull();
      writeFileSync(config, '[tui]\nstatus_line = ["thread-id"]');
      read.mockResolvedValue({ text: footer(side), truncated: false } as never);
      expect(await display()).toBeNull();
      read.mockResolvedValueOnce({ text: footer(main), truncated: false } as never);
      expect(await display()).toBeNull();
      read.mockResolvedValue({ text: footer(main), truncated: false } as never);
      expect((await display())?.history_id).toBe(before!.history_id);
      await advance();
      expect(await display()).toBeNull();
    } finally {
      snapshot.mockRestore();
      read.mockRestore();
      tui.kill();
      await tui.exited;
    }
  });

  it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("keeps the named thread when its daemon drops the state lock but still owns the control listener", async () => {
    mkdirSync(join(home, "app-server-control"));
    const socket = join(home, "app-server-control", "app-server-control.sock");
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    db.exec("ALTER TABLE threads ADD COLUMN cwd TEXT; ALTER TABLE threads ADD COLUMN name TEXT");
    db.query("UPDATE threads SET cwd = ?, name = 'Fix bug' WHERE id = ?").run(home, main);
    const base = await herdr.sessionSnapshot();
    const pane = { ...base.panes[0]!, foreground_cwd: home, terminal_title: "Fix bug | Codex" };
    const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ ...base, panes: [pane] });
    const screen = { text: footer(main), truncated: false } as never;
    const read = spyOn(herdr, "paneRead").mockResolvedValue(screen);
    const display = (current = pane) => codexDisplayPage(current, {}, home, herdr.herdrSocketPath());
    const { tui } = hiddenTui();
    try {
      expect((await tui.stdout.getReader().read()).done).toBe(false);
      await daemon("state");
      const before = await display();
      expect(before?.turns).toHaveLength(2);
      await daemon("listen");
      const listFiles = fs.readdirSync;
      const withClosedFd = spyOn(fs, "readdirSync").mockImplementation(new Proxy(listFiles, {
        apply(target, receiver, args) {
          const names = Reflect.apply(target, receiver, args);
          return args[0] === `/proc/${child.pid}/fd` ? ["9999", ...names] : names;
        },
      }));
      try {
        expect((await display())?.history_id).toBe(before!.history_id);
      } finally { withClosedFd.mockRestore(); }
      db.exec("BEGIN; SELECT * FROM threads");
      expect((await display())?.history_id).toBe(before!.history_id);
      expect((await readCodexHistoryView("t1", main, {}, home))?.turns).toHaveLength(2);
      expect(await readCodexHistoryView("t1", side, {}, home)).toBeNull();
      expect(await codexDisplayProcess(pane, home)).toBeNull();
      expect(await display({ ...pane, terminal_title: "Someone else | Codex" })).toBeNull();
      expect(await display({ ...pane, foreground_cwd: "/other" })).toBeNull();
      db.exec("ROLLBACK");
      const working = { ...pane, terminal_title: "⠧ Fix bug | Codex" };
      expect((await display(working))?.history_id).toBe(before!.history_id);
      expect(await display({ ...working, agent_status: "idle" })).toBeNull();
      for (const prefix of ["⠧  ", "⠧", "⣿ ", "⠧ Other "]) {
        expect(await display({ ...pane, terminal_title: prefix + pane.terminal_title })).toBeNull();
      }
      db.query("UPDATE threads SET cwd = ?, name = 'Fix bug' WHERE id = ?").run(home, side);
      expect(await display(working)).toBeNull();
      expect(await display()).toBeNull();
      db.query("UPDATE threads SET name = '⠧ Fix bug' WHERE id = ?").run(side);
      expect(await display(working)).toBeNull();
      db.query("UPDATE threads SET name = 'Other' WHERE id = ?").run(side);
      read.mockResolvedValueOnce(screen).mockImplementationOnce(async () => {
        await daemon("listen");
        return screen;
      });
      expect(await display()).toBeNull();
      expect((await display())?.history_id).toBe(before!.history_id);
      await daemon("close");
      expect(await display()).toBeNull();
      fs.unlinkSync(socket);
      const peer = Bun.listen({ unix: socket, socket: { data() {} } });
      try {
        expect(await display()).toBeNull();
        await daemon("listen");
        expect(await display()).toBeNull();
      } finally { peer.stop(true); }
    } finally {
      snapshot.mockRestore();
      read.mockRestore();
      tui.kill();
      await tui.exited;
    }
  });

  it.skipIf(process.platform !== "linux")("checks the foreground writer lock for display when Codex hides its descriptors", async () => {
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    using _read = spyOn(herdr, "paneRead").mockResolvedValue({ text: footer(main), truncated: false } as never);
    const listFiles = fs.readdirSync;
    using _list = spyOn(fs, "readdirSync").mockImplementation(new Proxy(listFiles, {
      apply(target, receiver, args) {
        if (args[0] === `/proc/${child.pid}/fd`) throw Object.assign(new Error("hidden descriptors"), { code: "EACCES" });
        return Reflect.apply(target, receiver, args);
      },
    }));
    expect(await locks.heldThreadIds(home)).toBeNull();
    expect((await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath()))?.turns).toHaveLength(2);
    expect((await readCodexHistoryView("t1", main, {}, home))?.turns).toHaveLength(2);
    expect(await loadedCodexView(home, main, process.pid)).toBeNull();
    expect(await locks.heldThreadIds(home)).toBeNull();
    const lock = join(home, "thread-writer-locks", main + ".lock");
    const ino = fs.statSync(lock, { bigint: true }).ino;
    const readFile = fs.readFileSync;
    const table = spyOn(fs, "readFileSync").mockImplementation(new Proxy(readFile, {
      apply(target, receiver, args) {
        if (args[0] === "/proc/locks") return `1: FLOCK ADVISORY WRITE ${child.pid} 00:00:${ino} 0 EOF\n`;
        return Reflect.apply(target, receiver, args);
      },
    }));
    try { expect(await loadedCodexView(home, main, child.pid)).toBeNull(); }
    finally { table.mockRestore(); }
    fs.renameSync(lock, lock + ".old");
    writeFileSync(lock, "");
    expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
  });

  describe("a page read while Codex appends to its rollout (#6973)", () => {
    const shown = (id: string) => footer(`gpt-5.4 default · ${id} · Context 90% left`);
    const appended = (message = "more") => fs.appendFileSync(file(main), JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message } }) + "\n");
    // a read looks at the pane before and after reading the rollout; one read again after an append looks twice more
    async function reading(onLook: (look: number, text: { value: string }) => void) {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      let looks = 0;
      const text = { value: shown(main) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => { looks += 1; onLook(looks, text); return { text: text.value, truncated: false } as never; });
      try {
        return await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
      } finally { read.mockRestore(); }
    }
    const said = (answer: Awaited<ReturnType<typeof reading>>) => JSON.stringify(answer?.turns ?? []);

    it("reads the page once more when Codex appended while it was read, and shows that read", async () => {
      const answer = await reading((look) => { if (look === 2) appended("appended meanwhile"); });
      expect(answer?.history_id).toBeDefined();
      expect(said(answer)).toContain("appended meanwhile");
    });

    it("refuses a rollout deleted and written again, cut, or written over as it grows", async () => {
      const replaced = () => { const text = fs.readFileSync(file(main), "utf8"); fs.rmSync(file(main)); writeFileSync(file(main), text + "\n"); };
      expect(await reading((look) => { if (look === 2) replaced(); }), "deleted and written again").toBeNull();
      writeFileSync(file(main), rootText());
      expect(await reading((look) => { if (look === 2) fs.truncateSync(file(main), 40); }), "cut").toBeNull();
      writeFileSync(file(main), rootText());
      const inode = fs.statSync(file(main)).ino;
      expect(await reading((look) => { if (look === 2) writeFileSync(file(main), lines(main, ["parent changed", "and more"])); }), "written over as it grows").toBeNull();
      expect(fs.statSync(file(main)).ino).toBe(inode);
    });

    it("refuses the read again when the file was replaced before it, or moved again through it", async () => {
      const swapped = () => { const next = `${file(main)}.next`; writeFileSync(next, fs.readFileSync(file(main), "utf8")); fs.renameSync(next, file(main)); };
      expect(await reading((look) => { if (look === 2) appended(); if (look === 3) swapped(); }), "replaced before the second read").toBeNull();
      writeFileSync(file(main), rootText());
      expect(await reading((look) => { if (look === 2) appended(); if (look === 4) appended("again"); }), "grown again through the second read").toBeNull();
      writeFileSync(file(main), rootText());
      expect(await reading((look) => {
        if (look === 2) appended();
        if (look === 4) writeFileSync(file(main), lines(main, ["parent changed", "and more", "and more again"]));
      }), "written over through the second read").toBeNull();
    });

    it("refuses the read again when the latest editor contradicts the page", async () => {
      const exact = footer(main).replace("• A long answer with its beginning off screen.", "› parent only\n\n• answer\n\n  Worked for 1s");
      const tokens = () => fs.appendFileSync(file(main), JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: null } }) + "\n");
      expect(await reading((look, text) => { if (look === 1) text.value = exact; if (look === 2) tokens(); }), "the exchange on screen matches").not.toBeNull();
      writeFileSync(file(main), rootText());
      expect(await reading((look, text) => {
        if (look === 1) text.value = exact;
        if (look === 2) tokens();
        if (look === 4) text.value = exact.replace("• answer", "• different answer");
      }), "a different answer on screen during the second read").toBeNull();
    });

    it("refuses the read again once the pane shows another thread", async () => {
      const other = "01a278c8-bbbb-7000-8000-000000000001";
      expect(await reading((look, text) => { if (look === 2) appended(); if (look === 3) text.value = shown(other); }), "before it").toBeNull();
      writeFileSync(file(main), rootText());
      expect(await reading((look, text) => { if (look === 2) appended(); if (look === 4) text.value = shown(other); }), "through it").toBeNull();
    });
  });

  it("keeps the same Codex history through typing, backspace, shortcuts help and slash commands", async () => {
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["model-with-reasoning", "thread-id", "current-dir", "context-used"]');
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const status = `gpt-5.4 default · ${main} · /tmp/project · Context 0% used`;
    const idle = footer(status);
    const draft = idle.slice(0, idle.lastIndexOf("\n")).replace("Ask Codex to do anything", "a");
    const warning = "\n                            ⚠ 1 warning · f2 to view";
    const help = idle.replace("← for agents · ? for shortcuts", "? / esc close");
    const slash = draft.replace("› a", "› /model         choose what model and reasoning effort to use\n\n› /");
    let screen = idle;
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    const expected = (await readCodexHistoryView("t1", main, {}, home))!.history_id;
    for (screen of [
      idle, draft, draft.replace("› a", "›   explain this"), idle, help, slash, draft + warning,
      draft.replace(status, `GPT-6.3-Astra high · ${main} · ~/dev · 대화 기록 · Context 2% used · Weekly 80% left · 3K used`),
    ]) expect((await display())?.history_id, screen).toBe(expected);
    for (screen of [
      draft.replace(status, main), draft.replace(status, "Quoted · " + main), draft.replace(main, "project · " + main),
      idle.replace("Ask Codex to do anything", "a"), draft + "\n\n› b\n\n  gpt-5.4 default · /tmp/project",
      draft.replace(main, main.slice(0, 30) + "…"), draft.replace(main, main + " · " + side),
      draft.replace("› a", "› " + main).replace(status, "gpt-5.4 default · /tmp/project"),
      draft.replace("› a", "›   "), draft.replace("› a", "› a │› Ask a follow-up question"), draft.replace("› a", "› a\n  second line"),
      draft + "\n  Press enter to confirm", draft + "\n  ? / esc close", draft + "\n\n› b",
      draft + warning.replace("f2 to view", "esc to cancel"),
      help.replace("esc close", "esc close or enter to confirm"),
    ]) expect(await display(), screen).toBeNull();
  });

  describe("the conversation the status line named, kept while it names nothing (local patch 31)", () => {
    // the bindings live for the module: each test begins with pane t1 bound to nothing
    afterEach(() => endDisplayBinding("t1"));
    const other = "01a278c8-bbbb-7000-8000-000000000001";
    const draftOver = (id: string, text = "hello there") => ["• A long answer.", "", `› ${text}`, "  gpt-5.4 default · " + id + " · Context 90% left", "  tab to queue message"].join("\n");
    const question = ["• Queued follow-up inputs", "  Which run?", "  › 1. val first", "    2. train now", "    3. Other", "  enter submit   ^] skip   shift+→ main prompt"].join("\n");
    const status = (id: string) => "gpt-5.4 default · " + id + " · Context 90% left";
    async function bound() {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      const shown = { text: footer(status(main)) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text, truncated: false }) as never);
      const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
      const first = await display();
      expect(first?.history_id).toBeDefined();
      return { pane, shown, read, display, id: first!.history_id };
    }

    it("reads it on under a draft and an open question, as upstream's read did not", async () => {
      const { shown, read, display, id } = await bound();
      try {
        for (const screen of [draftOver(main), draftOver(main, "first\n  second"), question]) {
          shown.text = screen;
          expect((await display())?.history_id).toBe(id);
        }
      } finally { read.mockRestore(); }
    });

    it("reads it on under a draft of several rows on an idle Codex, where upstream's read refuses it (local patch 29R)", async () => {
      const typed = (id: string, text: string) => ["• A long answer.", "", `› ${text}`, "", "  " + status(id)].join("\n");
      const { shown, read, display, id } = await bound();
      try {
        for (const text of ["first\n  second", "one\n  two\n  three", "첫 줄\n  둘째 줄"]) {
          shown.text = typed(main, text);
          expect((await display())?.history_id, text).toBe(id);
        }
        shown.text = typed(other, "first\n  second");
        expect(await display()).toBeNull();
        shown.text = typed(main, "first\n  second");
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    for (const [what, status] of [
      ["another id beside its own", `gpt-5.4 default · ${main} · ${other} · Context 90% left`],
      ["its own id twice", `gpt-5.4 default · ${main} · ${main} · Context 90% left`],
      ["another thread's id alone", `gpt-5.4 default · ${other} · Context 90% left · /work`],
    ] as const) it(`ends under the queue hint where the status line, of another shape now, holds ${what} (local patch 29R)`, async () => {
      const hinted = (line: string) => ["• A long answer.", "", "› first", "  second", "", "  " + line, "  tab to queue message"].join("\n");
      const { shown, read, display, id } = await bound();
      try {
        shown.text = hinted(`gpt-5.4 default · ${main} · Context 90% left · /work`);
        expect((await display())?.history_id).toBe(id);
        shown.text = hinted(status);
        expect(await display()).toBeNull();
        shown.text = draftOver(main);
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("reads the status line from its own first row under the queue hint: wrapped with a second id it ends, past a draft copying it it keeps (local patch 29R)", async () => {
      const hinted = (body: string[], status: string[]) => ["• A long answer.", "", "› first", ...body, "", ...status, "  tab to queue message"].join("\n");
      const { shown, read, display, id } = await bound();
      try {
        shown.text = hinted([`  gpt-5.4 default · ${other} · Context 90% left`], [`  gpt-5.4 default · ${main} ·`, "  Context 90% left"]);
        expect((await display())?.history_id).toBe(id);
        shown.text = hinted(["  second"], [`  gpt-5.4 default · ${main} · ${other} ·`, "  Context 90% left"]);
        expect(await display()).toBeNull();
        shown.text = draftOver(main);
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    for (const [what, beside] of [["another id", other], ["the same id again", main], ["an id cut short", `${other.slice(0, 19)}…`]] as const) it(`ends under a draft of several rows whose status line holds ${what} at its confirmed shape (local patch 29R)`, async () => {
      const typed = (status: string) => ["• A long answer.", "", "› first", "  second", "", "  " + status].join("\n");
      const { shown, read, display, id } = await bound();
      try {
        shown.text = typed(`gpt-5.4 default · ${main} · Context 90% left`);
        expect((await display())?.history_id).toBe(id);
        shown.text = typed(`gpt-5.4 default · ${main} · ${beside}`);
        expect(await display()).toBeNull();
        shown.text = typed(`gpt-5.4 default · ${main} · Context 90% left`);
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("ends at once for another thread under a draft, a slash command or a screen with no passing state, and never comes back from them", async () => {
      for (const screen of [draftOver(other), draftOver(main, "/resume"), ["• Pick a session", "  › 1. One", "    2. Two"].join("\n")]) {
        const { shown, read, display } = await bound();
        try {
          shown.text = screen;
          expect(await display()).toBeNull();
          shown.text = draftOver(main);
          expect(await display()).toBeNull();
        } finally { read.mockRestore(); }
      }
    });

    it("ends once the status line named it longer ago than DISPLAY_BOUND_MS", async () => {
      const { shown, read, display, id } = await bound();
      const start = Date.now();
      const clock = spyOn(Date, "now");
      try {
        shown.text = draftOver(main);
        clock.mockReturnValue(start + DISPLAY_BOUND_MS - 1_000);
        expect((await display())?.history_id).toBe(id);
        clock.mockReturnValue(start + DISPLAY_BOUND_MS + 1_000);
        expect(await display()).toBeNull();
      } finally { clock.mockRestore(); read.mockRestore(); }
    });

    for (const [what, theirs] of [["shows it in its status line", footer(status(main))], ["cannot be read", null]] as const) it(`binds nothing where another Codex pane ${what}`, async () => {
      {
        const snap = spyOn(herdr, "sessionSnapshot");
        const base = await herdr.sessionSnapshot();
        snap.mockResolvedValue({ ...base, panes: [...base.panes, { ...base.panes[0]!, pane_id: "t9", terminal_id: "t9" }] });
        writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
        const pane = base.panes[0]!;
        const shown = { text: footer(status(main)) };
        const read = spyOn(herdr, "paneRead").mockImplementation(async (request) => {
          if ((request as { paneId: string }).paneId === "t9") { if (theirs === null) throw new Error("unread"); return { text: theirs, truncated: false } as never; }
          return { text: shown.text, truncated: false } as never;
        });
        const processes = spyOn(herdr, "paneProcessInfo").mockImplementation(async (paneId) =>
          ({ foreground_processes: [{ pid: paneId === "t9" ? process.pid : child.pid, argv: ["codex", "--yolo"] }] }) as never);
        try {
          expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).not.toBeNull();
          shown.text = draftOver(main);
          expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
        } finally { read.mockRestore(); snap.mockRestore(); processes.mockRestore(); }
      }
    });


    it("binds nothing where a pane herdr does not call codex runs a Codex that resumed the thread", async () => {
      const snap = spyOn(herdr, "sessionSnapshot");
      const base = await herdr.sessionSnapshot();
      snap.mockResolvedValue({ ...base, panes: [...base.panes, { ...base.panes[0]!, pane_id: "t9", terminal_id: "t9", agent: null }] });
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const shown = { text: footer(status(main)) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text, truncated: false }) as never);
      const processes = spyOn(herdr, "paneProcessInfo").mockImplementation(async (paneId) =>
        ({ foreground_processes: [paneId === "t9" ? { pid: process.pid, argv: ["codex", "resume", main, "--yolo"] } : { pid: child.pid, argv: ["codex", "--yolo"] }] }) as never);
      try {
        expect(await codexDisplayPage(base.panes[0]!, {}, home, herdr.herdrSocketPath())).not.toBeNull();
        shown.text = draftOver(main);
        expect(await codexDisplayPage(base.panes[0]!, {}, home, herdr.herdrSocketPath())).toBeNull();
      } finally { read.mockRestore(); snap.mockRestore(); processes.mockRestore(); }
    });

    it("lets no read begun before an end make the binding again", async () => {
      const { pane, shown, read, display } = await bound();
      try {
        const before = displayGeneration("t1");
        shown.text = draftOver(main, "/new");
        expect(await display()).toBeNull();
        const writer = (await locks.heldThreadIds(home, child.pid))!.get(main)!;
        await noteStatusShown(pane, { pid: child.pid, birth: 0, home }, file(main), { writer: writer.pid, loadedAt: writer.loadedAt }, footer(status(main)), { thread: main, at: before });
        shown.text = draftOver(main);
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("lets no read begun before a second end bring the binding back, across ends and bindings again", async () => {
      const { pane, shown, read, display, id } = await bound();
      try {
        shown.text = draftOver(main, "/new");
        expect(await display()).toBeNull();
        shown.text = footer(status(main));
        expect((await display())?.history_id).toBe(id);
        const before = displayGeneration("t1");
        shown.text = draftOver(main, "/new");
        expect(await display()).toBeNull();
        expect(displayGeneration("t1")).toBeGreaterThan(before);
        const writer = (await locks.heldThreadIds(home, child.pid))!.get(main)!;
        await noteStatusShown(pane, { pid: child.pid, birth: processStart.processStartIdentity(child.pid)!, home }, file(main), { writer: writer.pid, loadedAt: writer.loadedAt }, footer(status(main)), { thread: main, at: before });
        shown.text = draftOver(main);
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("records nothing from a page read that did not stand: its status line seen, then a draft before it ended", async () => {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      const screens = [footer(status(main))];
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screens.shift() ?? draftOver(main), truncated: false }) as never);
      try {
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("takes no file written over in place for an append: neither while a page is read nor between reads", async () => {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      const over = () => writeFileSync(file(main), lines(main, ["parent changed", "and more"]));
      let reads = 0;
      let change: () => void = () => undefined;
      const shown = { text: footer(status(main)) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => { reads += 1; if (reads === 2) change(); return { text: shown.text, truncated: false } as never; });
      const page = async (next: () => void) => { reads = 0; change = next; return codexDisplayPage(pane, {}, home, herdr.herdrSocketPath()); };
      const inode = fs.statSync(file(main)).ino;
      try {
        expect(await page(over)).toBeNull();
        expect(fs.statSync(file(main)).ino).toBe(inode);
        writeFileSync(file(main), rootText());
        expect(await page(() => undefined)).not.toBeNull();
        writeFileSync(file(main), lines(main, ["parent changed", "and more", "and more again"]));
        shown.text = draftOver(main);
        expect(await page(() => undefined)).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("lets a read in flight make no first binding once the pane's conversation was found otherwise, and counts no end where there is nothing to end", async () => {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      const idle = displayGeneration("t1");
      endDisplayBinding("t1");
      expect(displayGeneration("t1")).toBe(idle);
      let reads = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((open) => { release = open; });
      let arrived: () => void = () => undefined;
      const atGate = new Promise<void>((open) => { arrived = open; });
      const shown = { text: footer(status(main)) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => {
        reads += 1;
        if (reads === 2) { arrived(); await gate; }
        return { text: shown.text, truncated: false } as never;
      });
      try {
        const inFlight = codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
        await atGate;
        endDisplayBinding("t1");
        release();
        expect(await inFlight).toBeNull();
        shown.text = draftOver(main);
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
      } finally { read.mockRestore(); }
    });

    for (const editor of ["/new", "/resume", "/fork"]) it(`lets a switch (${editor}) shown while a first binding is being made end it: that read shows nothing, records nothing, and a question later shows nothing`, async () => {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const base = await herdr.sessionSnapshot();
      const pane = base.panes[0]!;
      const shown = { text: footer(status(main)) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text, truncated: false }) as never);
      // the first read's second look takes the snapshot once; its look for another pane's claim, the second time, waits
      let snapshots = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((open) => { release = open; });
      let arrived: () => void = () => undefined;
      const atClaim = new Promise<void>((open) => { arrived = open; });
      const snap = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => {
        snapshots += 1;
        if (snapshots === 2) { arrived(); await gate; }
        return base;
      });
      const preview = spyOn(transcriptState, "rememberCodexPreviewTarget");
      try {
        const first = codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
        await atClaim;
        shown.text = draftOver(main, editor);
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
        release();
        expect(await first).toBeNull();
        expect(preview).not.toHaveBeenCalled();
        shown.text = question;
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
      } finally { read.mockRestore(); snap.mockRestore(); preview.mockRestore(); }
    });

    describe("reads of a first binding in flight, in their order (local patch 31)", () => {
      const second = "01a278c8-cccc-7000-8000-000000000002";
      /** a second conversation the same Codex holds, and the pane's reads gated where a read looks for another pane's claim */
      async function twoThreads({ claimedBy }: { claimedBy?: string } = {}) {
        writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
        writeFileSync(file(second), lines(second, ["second first"]));
        db.query("INSERT INTO threads VALUES (?, ?, 'vscode', 'user', NULL, 0)").run(second, file(second));
        child.kill(); await child.exited;
        const running = Bun.spawn(["python3", "-c", "import sys,fcntl\nlocks=[open(f,'a') for f in sys.argv[1:]]\nfor f in locks: fcntl.flock(f,fcntl.LOCK_EX)\nprint('ready',flush=True)\nsys.stdin.read()",
          ...[main, side, second].map(id => join(home, "thread-writer-locks", id + ".lock"))], { env: { ...process.env, CODEX_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
        child = running;
        expect((await running.stdout.getReader().read()).done).toBe(false);
        const processes = spyOn(herdr, "paneProcessInfo").mockImplementation(async (paneId) =>
          ({ foreground_processes: [{ pid: paneId === "t9" ? process.pid : running.pid, argv: ["codex", "--yolo"] }] }) as never);
        const own = await herdr.sessionSnapshot();
        // another Codex pane, whose status line names `claimedBy`
        const base = claimedBy === undefined ? own : { ...own, panes: [...own.panes, { ...own.panes[0]!, pane_id: "t9", terminal_id: "t9" }] };
        const pane = base.panes[0]!;
        const shown = { text: footer(status(main)) };
        const read = spyOn(herdr, "paneRead").mockImplementation(async (request) =>
          ({ text: (request as { paneId: string }).paneId === "t9" ? footer(status(claimedBy ?? "")) : shown.text, truncated: false }) as never);
        // the gated look: the n-th snapshot taken, which is a read's look for another pane's claim once its page stood
        let snapshots = 0;
        const gates = new Map<number, { open: () => void; arrived: Promise<void> }>();
        const gate = (nth: number) => {
          let open: () => void = () => undefined, reached: () => void = () => undefined;
          const opened = new Promise<void>((resolve) => { open = resolve; });
          const arrived = new Promise<void>((resolve) => { reached = resolve; });
          gates.set(nth, { open, arrived });
          return { open, arrived, opened, reached };
        };
        const waiting = new Map<number, { opened: Promise<void>; reached: () => void }>();
        const snap = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => {
          snapshots += 1;
          const wait = waiting.get(snapshots);
          if (wait) { wait.reached(); await wait.opened; }
          return base;
        });
        const hold = (nth: number) => { const g = gate(nth); waiting.set(nth, { opened: g.opened, reached: g.reached }); return g; };
        const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
        const restore = () => { read.mockRestore(); snap.mockRestore(); processes.mockRestore(); };
        return { shown, display, hold, restore, snapshots: () => snapshots };
      }

      it("A then B: B's read, made and recorded first, is not overwritten by A's read finishing after it", async () => {
        const run = await twoThreads();
        try {
          const a = run.hold(2);
          const first = run.display();
          await a.arrived;
          run.shown.text = footer(status(second));
          const b = await run.display();
          expect(b?.history_id).toBeDefined();
          a.open();
          expect(await first).toBeNull();
          run.shown.text = question;
          expect((await run.display())?.history_id).toBe(b!.history_id);
        } finally { run.restore(); }
      });

      it("A then a draft over B: A's read is let go, and a question later shows nothing", async () => {
        const run = await twoThreads();
        try {
          const a = run.hold(2);
          const first = run.display();
          await a.arrived;
          run.shown.text = draftOver(second);
          expect(await run.display()).toBeNull();
          a.open();
          expect(await first).toBeNull();
          run.shown.text = question;
          expect(await run.display()).toBeNull();
        } finally { run.restore(); }
      });

      it("A, B, then A again: only the later read of A binds, not the first one finishing last", async () => {
        const run = await twoThreads();
        try {
          const a = run.hold(2);
          const first = run.display();
          await a.arrived;
          run.shown.text = footer(status(second));
          expect(await run.display()).not.toBeNull();
          run.shown.text = footer(status(main));
          const again = await run.display();
          expect(again?.history_id).toBeDefined();
          a.open();
          expect(await first).toBeNull();
          run.shown.text = question;
          expect((await run.display())?.history_id).toBe(again!.history_id);
        } finally { run.restore(); }
      });

      describe("with A bound already", () => {
        async function boundA(options: { claimedBy?: string } = {}) {
          const run = await twoThreads(options);
          const a = await run.display();
          expect(a?.history_id).toBeDefined();
          return { run, a: a! };
        }

        it("A to B: a question while B's read looks for a claim keeps neither A's ground nor A, and B stands once made", async () => {
          const { run, a } = await boundA();
          try {
            run.shown.text = footer(status(second));
            const gate = run.hold(run.snapshots() + 2);
            const b = run.display();
            await gate.arrived;
            run.shown.text = question;
            expect(await run.display()).toBeNull();
            gate.open();
            const shownB = await b;
            expect(shownB?.history_id).toBeDefined();
            expect(shownB!.history_id).not.toBe(a.history_id);
            const last = await run.display();
            expect(last?.history_id).toBe(shownB!.history_id);
          } finally { run.restore(); }
        });

        it("A to B where another pane holds B: B is not bound, A is not shown again, the chat holds", async () => {
          const { run } = await boundA({ claimedBy: second });
          try {
            run.shown.text = footer(status(second));
            await run.display();
            run.shown.text = question;
            expect(await run.display()).toBeNull();
          } finally { run.restore(); }
        });

        it("A, B, then A again while B's read looks: only the later A stands", async () => {
          const { run, a } = await boundA();
          try {
            run.shown.text = footer(status(second));
            const gate = run.hold(run.snapshots() + 2);
            const b = run.display();
            await gate.arrived;
            run.shown.text = footer(status(main));
            expect((await run.display())?.history_id).toBe(a.history_id);
            gate.open();
            expect(await b).toBeNull();
            run.shown.text = question;
            expect((await run.display())?.history_id).toBe(a.history_id);
          } finally { run.restore(); }
        });

        for (const [what, screen, stands] of [
          ["a draft over B", () => draftOver(second), "b"],
          ["a draft over A again", () => draftOver(main), "none"],
          ["Codex at work, its status line on B", () => ["• Working (12s • esc to interrupt)", "", footer(status(second))].join("\n"), "b"],
        ] as const) it(`A to B with ${what} while B's read looks`, async () => {
          const { run, a } = await boundA();
          try {
            run.shown.text = footer(status(second));
            const gate = run.hold(run.snapshots() + 2);
            const b = run.display();
            await gate.arrived;
            run.shown.text = screen();
            const between = await run.display();
            if (between !== null) expect(between.history_id).not.toBe(a.history_id);
            gate.open();
            const shownB = await b;
            run.shown.text = question;
            const last = await run.display();
            if (stands === "b") { expect(shownB).not.toBeNull(); expect(last?.history_id).toBe(shownB!.history_id); }
            else { expect(shownB).toBeNull(); expect(last).toBeNull(); }
          } finally { run.restore(); }
        });
      });

      it("two reads of the same thread at once both stand", async () => {
        const run = await twoThreads();
        try {
          const a = run.hold(2);
          const first = run.display();
          await a.arrived;
          const other = await run.display();
          expect(other).not.toBeNull();
          a.open();
          expect((await first)?.history_id).toBe(other!.history_id);
          run.shown.text = question;
          expect((await run.display())?.history_id).toBe(other!.history_id);
        } finally { run.restore(); }
      });

      it("A begun first, B begun after it: whichever finishes first, B is what stands", async () => {
        const run = await twoThreads();
        try {
          const a = run.hold(2);
          const first = run.display();
          await a.arrived;
          run.shown.text = footer(status(second));
          const b = run.hold(4);
          const later = run.display();
          await b.arrived;
          a.open();
          expect(await first).toBeNull();
          b.open();
          const shownB = await later;
          expect(shownB).not.toBeNull();
          run.shown.text = question;
          expect((await run.display())?.history_id).toBe(shownB!.history_id);
        } finally { run.restore(); }
      });
    });

    it("ends no first binding in the making on a screen that tells no switch", async () => {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const base = await herdr.sessionSnapshot();
      const pane = base.panes[0]!;
      const shown = { text: footer(status(main)) };
      let unread = false;
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => { if (unread) throw new Error("unread"); return { text: shown.text, truncated: false } as never; });
      let snapshots = 0;
      let release: () => void = () => undefined;
      const gate = new Promise<void>((open) => { release = open; });
      let arrived: () => void = () => undefined;
      const atClaim = new Promise<void>((open) => { arrived = open; });
      const snap = spyOn(herdr, "sessionSnapshot").mockImplementation(async () => {
        snapshots += 1;
        if (snapshots === 2) { arrived(); await gate; }
        return base;
      });
      try {
        const first = codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
        await atClaim;
        shown.text = draftOver(main);
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
        unread = true;
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
        unread = false;
        release();
        expect(await first).not.toBeNull();
        expect((await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath()))?.history_id).toBeDefined();
      } finally { read.mockRestore(); snap.mockRestore(); }
    });

    it("holds the binding to the rollout as last read through it: a file cut back to its size when bound is told", async () => {
      const { shown, read, display, id } = await bound();
      const boundSize = fs.statSync(file(main)).size;
      try {
        shown.text = draftOver(main);
        fs.appendFileSync(file(main), JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "more" } }) + "\n");
        expect((await display())?.history_id).toBe(id);
        fs.truncateSync(file(main), boundSize);
        expect(await display()).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("keeps nothing where no thread-id is configured, as before", async () => {
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      const shown = { text: footer(status(main)) };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown.text, truncated: false }) as never);
      try {
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
        shown.text = draftOver(main);
        expect(await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath())).toBeNull();
      } finally { read.mockRestore(); }
    });

    it("reads a page on as Codex appends to its rollout, and not across a replaced or cut file", async () => {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      let reads = 0;
      let change: () => void = () => undefined;
      // the second look of one page read is the one after the rollout was read: the change lands between them
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => { reads += 1; if (reads === 2) change(); return { text: footer(status(main)), truncated: false } as never; });
      const page = async (next: () => void) => { reads = 0; change = next; return codexDisplayPage(pane, {}, home, herdr.herdrSocketPath()); };
      try {
        expect(await page(() => fs.appendFileSync(file(main), JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "more" } }) + "\n"))).not.toBeNull();
        expect(await page(() => { const text = fs.readFileSync(file(main), "utf8"); fs.rmSync(file(main)); writeFileSync(file(main), text + "\n"); })).toBeNull();
        expect(await page(() => fs.truncateSync(file(main), 40))).toBeNull();
      } finally { read.mockRestore(); }
    });
  });

  it("reads a wrapped Codex status ID when the first lines of the answer have scrolled away", async () => {
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const screen = footer("gpt-5.4 default · /tmp/ovis-hc-\n  project · " + main.slice(0, 14) + "\n  " + main.slice(14) + " · Context 100% left");
    using read = spyOn(herdr, "paneRead").mockResolvedValue({ text: screen, truncated: false } as never);
    const result = await codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    expect(result?.history_id).toBe((await readCodexHistoryView("t1", main, {}, home))!.history_id);
    expect(result?.screen).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(await codexDisplayRollout(pane, { pid: child.pid, time: Math.floor(Date.now() / 1000), threadId: side }, home)).toBeNull();
  });

  it("accepts draft status wraps only where the live Codex grid breaks the line", async () => {
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["model-with-reasoning", "thread-id", "current-dir", "context-used"]');
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const first = `\n› a\n\n  gpt-5.4 default · ${main} · /tmp/ovis-project-123456/lab/project · local fixture`;
    const wrapped = first + "\n  question · Context 0% used · 63 used";
    let screen = wrapped;
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    const display = (cols: number) => codexDisplayRollout({ ...pane, grid: { cols, rows: 44 } }, null, home);
    expect((await display(119))?.path).toBe(file(main));
    expect(await display(200)).toBeNull();
    for (const keys of [
      "left/right group · enter edit shortcut · * custom · - unbound · esc close",
      "Browsing transcript · ↑↓/jk scroll · ←→/hl prompts · ^t details · ↵ rewind · esc back",
    ]) {
      screen = first + "\n  " + keys;
      expect(await display(119), screen).toBeNull();
    }
    for (const extra of [
      "Press enter to confirm", "Press enter to confirm · esc to cancel", "← for agents · ? for shortcuts",
      "? / esc close", "Session status", "⚠ 1 warning · f2 to view", "deadbeef",
    ]) {
      screen = first + "\n  " + extra;
      expect(await display(112), screen).toBeNull();
    }
    screen = `\n› a\n\n  gpt-5.4 default · ${main.slice(0, 14)}\n  ${main.slice(14)} · /tmp/ovis-\n  project-123456/lab/project · local…`
      + "\n             ⚠ 1 warning · f2 to view";
    expect((await display(38))?.path).toBe(file(main));
    screen = screen.replace(main.slice(14), "74d2-88…");
    expect(await display(38)).toBeNull();
  });

  it("reads only the focused Codex status ID and discards a side page if focus switches mid-read", async () => {
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const columns = [
      "  clipped answer │  clipped answer", "                 │", "›                │› Ask a follow-up question",
      "                 │", "  " + main + " │  " + side + " · Agent",
      "                 │  Side from main thread · ^/ to switch · ^c to archive",
    ];
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: columns.join("\n"), truncated: false }) as never);
    const display = () => codexDisplayPage(pane, { prompts: 1 }, home, herdr.herdrSocketPath());
    const chosen = await display();
    expect(JSON.stringify(chosen?.turns ?? [])).toContain("side latest");
    expect(JSON.stringify(chosen?.turns ?? [])).not.toContain("parent only");
    const original = pages.transcriptPage;
    const page = spyOn(pages, "transcriptPage").mockImplementationOnce((...args) => {
      const answer = original(...args);
      columns[2] = "› Ask Codex to do anything │›";
      columns[5] = "  ← for agents · ? for shortcuts · ^/ for side │";
      return answer;
    });
    try { expect(await display()).toBeNull(); } finally { page.mockRestore(); }
    expect(JSON.stringify((await display())?.turns)).toContain("parent only");
    columns[4] = "  " + main + " │  " + main;
    expect(await display()).toBeNull();
  });

  it("uses only a current MCP marker and rechecks the marker inside the selected editor", async () => {
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line_provider = {server="ovis", tool="ovis_statusline"}');
    let shown = codexStatusMarker(main)!;
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: footer(shown), truncated: false }) as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    expect((await display())?.turns).toHaveLength(2);
    shown = codexStatusMarker(main, Date.now() - 10_000)!;
    expect(await display()).toBeNull();
    shown = codexStatusMarker(unavailable)!;
    expect(await display()).toBeNull();
    shown = main;
    expect(await display()).toBeNull();
  });

  it("refuses ambiguous, stale or unconfigured status rows", async () => {
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    let screen = footer(main);
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    expect(await display()).toBeNull();
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-name"]');
    expect(await display()).toBeNull();
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    expect((await display())?.turns).toHaveLength(2);
    for (screen of [
      footer(side), footer(unavailable), footer(main + " · " + main), footer(main + " · " + unavailable.slice(0, 25) + "…"),
      footer(main + " · " + side), footer(main.slice(0, 30)), footer("Project " + main),
      footer(main).replace("Ask Codex to do anything", "a draft"), footer(main).replace("anything\n\n", "anything\n"),
      footer(main) + "\nSession status", footer(main) + "\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · /tmp/work",
      footer(main).replace("← for agents · ? for shortcuts", "Press enter to confirm or esc to cancel"),
    ]) expect(await display(), screen).toBeNull();
    screen = footer(main);
    expect(await codexDisplayPage({ ...pane, cwd: join(home, main) }, {}, home, herdr.herdrSocketPath())).toBeNull();
    expect(await codexDisplayPage({ ...pane, agent_session: { source: "herdr:codex", agent: "codex", kind: "id", value: side } }, {}, home, herdr.herdrSocketPath())).toBeNull();
    db.exec("ALTER TABLE threads ADD COLUMN title TEXT");
    db.query("UPDATE threads SET title = ? WHERE id = ?").run(main, side);
    expect(await display()).toBeNull();
  });

  it("ignores quoted side-chat UI above a real status row and vetoes a contradictory visible exchange", async () => {
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    let screen = footer(main).replace("A long answer with its beginning off screen.", "Example │ Ask a follow-up question");
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    expect((await display())?.turns).toHaveLength(2);
    const exact = footer(main).replace("• A long answer with its beginning off screen.", "› parent only\n\n• answer\n\n  Worked for 1s");
    screen = exact;
    expect((await display())?.turns).toHaveLength(2);
    for (screen of [exact.replace("parent only", "different question"), exact.replace("• answer", "• different answer")]) {
      expect(await display()).toBeNull();
    }
    screen = exact;
    const session = { source: "herdr:codex", agent: "codex", kind: "path", value: join(home, "other", "rollout-2026-12-15T01-00-00-" + main + ".jsonl") };
    expect(await codexDisplayPage({ ...pane, agent_session: session }, {}, home, herdr.herdrSocketPath())).toBeNull();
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
    using _snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ ...base, panes: [current] });
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: columns.join("\n"), truncated: false }) as never);
    const hint = { pid: child.pid, time: Math.floor(Date.now() / 1000), threadId: main };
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
    using page = spyOn(pages, "transcriptPage").mockImplementationOnce((...args) => {
      const result = read(...args);
      changed = true;
      return result;
    });
    expect(await readCodexHistoryView("t1", main, {}, home)).toBeNull();
    expect(page).toHaveBeenCalledTimes(1);
  });

  it.skipIf(process.platform !== "linux")("local 15: a hidden TUI in a second home needs its own arg0 lock and the same store", async () => {
    // a Codex 0.177 TUI on a shared daemon: its environment hidden, no lock on the store's database
    const hidden = [
      spyOn(codexHome, "certainProcessCodexHome").mockResolvedValue(null),
      spyOn(codexHome, "paneProcessStore").mockResolvedValue(null),
      spyOn(codexHome, "runningStoreServers").mockResolvedValue([]),
    ];
    const arg0Lock = (base: string, name = "codex-arg0test") => {
      const folder = join(base, "tmp", "arg0-linux", name);
      mkdirSync(folder, { recursive: true });
      return join(folder, ".lock");
    };
    const asTui = async (lock: string | null, read: () => Promise<unknown>) => {
      const tui = Bun.spawn(
        ["python3", "-c", "import sys,fcntl\nf=open(sys.argv[1],'a') if len(sys.argv)>1 else None\nif f: fcntl.flock(f,fcntl.LOCK_EX)\nprint('ready',flush=True)\nsys.stdin.read()", ...(lock ? [lock] : [])],
        { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
      );
      try {
        expect((await tui.stdout.getReader().read()).done).toBe(false);
        spyOn(herdr, "paneProcessInfo").mockResolvedValue({ foreground_processes: [{ pid: tui.pid, argv: ["codex", "--yolo"] }] } as never);
        return await read();
      } finally {
        tui.kill();
        await tui.exited;
      }
    };
    const other = realpathSync(mkdtempSync(join(tmpdir(), "ovis-view-other-")));
    const plain = spyOn(codexHome, "defaultCodexHome").mockReturnValue(other);
    try {
      const view = () => readCodexHistoryView("t1", main, {}, home);
      for (const part of ["state_5.sqlite", "sessions"]) fs.symlinkSync(join(home, part), join(other, part));
      expect(await asTui(arg0Lock(home), view)).toBeNull();
      fs.symlinkSync(join(home, "thread-writer-locks"), join(other, "thread-writer-locks"));
      expect(await asTui(arg0Lock(home), view)).toMatchObject({ source: "codex-transcript", turns: [{ role: "user" }, { role: "assistant" }] });
      // another home that links this store's database, told by the database lock as well: the TUI's own arg0 lock tells its home
      const sharing = spyOn(codexHome, "paneProcessStore").mockImplementation(async ({ pid }) => ({ home: join(home, "linked-home"), lockHolderBirth: processStart.processStartIdentity(pid)! }));
      try { expect(await asTui(arg0Lock(home), view)).toMatchObject({ source: "codex-transcript" }); } finally { sharing.mockRestore(); }
      spyOn(codexHome, "paneProcessStore").mockResolvedValue(null);
      // the pid given to another process while it was read: its start no longer the one the lock was read for
      const real = processStart.processStartIdentity;
      let reads = 0;
      const reused = spyOn(processStart, "processStartIdentity").mockImplementation((pid: number) => (++reads > 1 ? (real(pid) ?? 0) + 1 : real(pid)));
      try { expect(await asTui(arg0Lock(home), view)).toBeNull(); } finally { reused.mockRestore(); }
      // no arg0 lock at all, or one in a home that is no candidate: its store is not told
      expect(await asTui(null, view)).toBeNull();
      expect(await asTui(arg0Lock(other), view)).toBeNull();
      // a lock file linked in from elsewhere names no folder of its own
      const linked = arg0Lock(home, "codex-arg0linked");
      writeFileSync(linked, "");
      linkSync(linked, join(other, "elsewhere.lock"));
      expect(await asTui(linked, view)).toBeNull();
    } finally {
      plain.mockRestore();
      for (const spy of hidden) spy.mockRestore();
      rmSync(other, { recursive: true, force: true });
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
