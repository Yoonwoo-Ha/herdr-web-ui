import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexStatusMarker } from "../../../packages/protocol/codex-statusline.ts";
import * as pages from "./transcript-pages.ts";
import * as herdr from "../herdr/client.ts";
import * as starts from "../platform/process-start.ts";
import { handleSessionHistoryRequest } from "../routes/session-history-routes.ts";
import { AgentController } from "../core/agent-controller.ts";
import { type ConversationPage, ConversationReadPending, HistoryChanged } from "../agents/common/conversation-shared.ts";
import { codexDisplayedThread, codexDisplayPage, loadedCodexView, readCodexHistoryView } from "./codex-history-view.ts";
import { codexSidebarVisible } from "../dialogs/codex-side-chat.ts";
import { codexChatOn, codexChatShown } from "./codex-chat-shown.ts";
import { codexDisplayProcess, codexDisplayRollout } from "../agents/codex/codex-display.ts";
import * as runtime from "../runtime/capabilities.ts";
import { resumeReport } from "../agents/resume-report.ts";
import { watchCodexResume } from "../agents/codex/codex-resume-hint.ts";
import { paneProcessStore } from "../agents/codex/codex-home.ts";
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
  let daemon: (command: "state" | "listen" | "drop" | "close") => Promise<void>;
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
    // the daemon's socket is bound in it, and macOS's own temporary folder leaves too little of a socket path's 104 bytes
    home = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "ovis-view-codex-")));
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
          "  elif command.strip() == 'drop': locks[0].close()",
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

  it("keeps both link-only replies when a named fork quotes the parent ID in its opening prompt", async () => {
    const url = "https://outline.example.org/doc/a-long-document-name-AbCdEf1234";
    const link = `[Open the design document](${url})`;
    writeFileSync(file(main), lines(main, ["URL please", "Clickable please"]).replace('"answer"', JSON.stringify(url)).replace('"answer"', JSON.stringify(link)));
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    db.exec("ALTER TABLE threads ADD COLUMN title TEXT");
    db.exec("ALTER TABLE threads ADD COLUMN name TEXT");
    const peer = db.query("UPDATE threads SET name = ?, title = ? WHERE id = ?");
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: footer(main), truncated: false }) as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    const prompt = `You are a fork of Codex session ${main}, created in a new tab.`;
    peer.run("Investigate links", prompt, side);
    const turns = (await display())?.turns;
    expect(turns?.filter(turn => turn.role === "assistant").map(turn => turn.parts[0])).toMatchObject([
      { kind: "text", text: url }, { kind: "text", text: link },
    ]);
    for (const title of [main, `Project · ${main} · work`, `First line\n${main}`]) {
      peer.run("Investigate links", title, side);
      expect(await display()).toBeNull();
    }
    peer.run(null, prompt, side);
    expect(await display()).toBeNull();
    peer.run(main, "Investigate links", side);
    expect(await display()).toBeNull();
  });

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

  function hiddenTui(extraLock?: string) {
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
      "if len(sys.argv) > 4:",
      "    extra = open(sys.argv[4], 'a+')",
      "    fcntl.flock(extra, fcntl.LOCK_EX)",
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
    ].join("\n"), logs, lock, join(home, "other.sqlite"), ...(extraLock ? [extraLock] : [])], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    foreground = tui.pid;
    return { tui, folder, lock, logs };
  }

  it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("recognizes the shared TUI holding its own SQLite maintenance lock", async () => {
    const maintenance = join(home, ".sqlite-maintenance.lock");
    const { tui } = hiddenTui(maintenance);
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    const read = spyOn(herdr, "paneRead").mockResolvedValue({ text: footer(main), truncated: false } as never);
    const display = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    try {
      expect((await tui.stdout.getReader().read()).done).toBe(false);
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      await daemon("state");
      expect(await display()).toMatchObject({ screen: true, turns: [{ role: "user" }, { role: "assistant" }] });
      fs.renameSync(maintenance, maintenance + ".other");
      expect(await display(), "an unknown extra lock").toBeNull();
      fs.symlinkSync(maintenance + ".other", maintenance);
      expect(await display(), "a symlink to the extra lock").toBeNull();
    } finally {
      read.mockRestore();
      tui.kill();
      await tui.exited;
    }
  });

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
      read.mockResolvedValueOnce({ text: footer(main.slice(0, 24) + "…"), truncated: false } as never);
      expect(await display(), "a cut ID also needs the daemon's control socket").toBeNull();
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
      const whole = recorded("codex-status-cut-id-0.179.0", { [recordedMain]: main });
      // the recorded turn is not in this suite's transcript, so only the rows from the editor on fit it
      const cut = whole.slice(whole.indexOf("› Ask Codex"));
      read.mockResolvedValue({ text: whole, truncated: false } as never);
      expect(await display(), "a finished turn the transcript does not have").toBeNull();
      read.mockResolvedValue({ text: cut, truncated: false } as never);
      expect((await display())?.turns).toHaveLength(2);
      expect(await display({ ...pane, terminal_title: "Someone else | Codex" })).toBeNull();
      expect(await display({ ...pane, terminal_title: `Fix bug | ${side}` })).toBeNull();
      expect(await display({ ...pane, foreground_cwd: "/other" })).toBeNull();
      read.mockResolvedValue({ text: cut.replace(main.slice(0, 24), side.slice(0, 24)), truncated: false } as never);
      expect(await display(), "the start of a thread with another name").toBeNull();
      read.mockResolvedValue(screen);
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
    async function reading(onLook: (look: number, text: { value: string }) => void, page: ConversationPage = {}, screen = shown(main)) {
      writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
      const pane = (await herdr.sessionSnapshot()).panes[0]!;
      let looks = 0;
      const text = { value: screen };
      const read = spyOn(herdr, "paneRead").mockImplementation(async () => { looks += 1; onLook(looks, text); return { text: text.value, truncated: false } as never; });
      try {
        return await codexDisplayPage(pane, page, home, herdr.herdrSocketPath());
      } finally { read.mockRestore(); }
    }
    const said = (answer: Awaited<ReturnType<typeof reading>>) => JSON.stringify(answer?.turns ?? []);
    const caught = (read: ReturnType<typeof reading>) => read.catch((error: unknown) => error);
    /** what Chat asks for while it shows the conversation of `screen`: its page again, by the ID of its history */
    const refresh = async (screen = shown(main)): Promise<ConversationPage> => ({ history_id: (await reading(() => {}, {}, screen))!.history_id, prompts: 3 });
    const sideShown = [
      "  clipped answer │  clipped answer", "                 │", "›                │› Ask a follow-up question",
      "                 │", "  " + main + " │  " + side + " · Agent",
      "                 │  Side from main thread · ^/ to switch · ^c to archive",
    ].join("\n");
    const sideMore = () => fs.appendFileSync(file(side), JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "side more" } }) + "\n");

    it("reads the page once more when Codex appended while it was read, and shows that read", async () => {
      const answer = await reading((look) => { if (look === 2) appended("appended meanwhile"); });
      expect(answer?.history_id).toBeDefined();
      expect(said(answer)).toContain("appended meanwhile");
    });

    // Codex writes a call when it starts and its output when it ends, as two lines
    it("shows the output a running call got while the page was read", async () => {
      const entry = (payload: object) => JSON.stringify({ type: "response_item", timestamp: "2026-12-15T01:00:05.000Z", payload }) + "\n";
      const call = (id: string, cmd = "ls") => entry({ type: "function_call", name: "exec_command", call_id: id, arguments: JSON.stringify({ cmd }) });
      const output = (id: string, text: string) => entry({ type: "function_call_output", call_id: id, output: text });
      const calls = (...ids: string[]) => writeFileSync(file(main), rootText() + ids.map(id => call(id)).join(""));
      calls("call_1");
      expect(said(await reading((look) => { if (look === 2) fs.appendFileSync(file(main), output("call_1", "listed")); }))).toContain("listed");
      calls("call_1", "call_2");
      expect(said(await reading((look) => { if (look === 2) fs.appendFileSync(file(main), output("call_1", "first of two")); })), "one of two calls").toContain("first of two");
      calls("call_1");
      const other = reading((look) => { if (look === 2) writeFileSync(file(main), rootText() + call("call_1", "rm") + output("call_1", "removed")); });
      expect(await other, "another command under the same call").toBeNull();
    });

    it("refuses a rollout deleted and written again, or cut", async () => {
      const replaced = () => { const text = fs.readFileSync(file(main), "utf8"); fs.rmSync(file(main)); writeFileSync(file(main), text + "\n"); };
      expect(await reading((look) => { if (look === 2) replaced(); }), "deleted and written again").toBeNull();
      writeFileSync(file(main), rootText());
      expect(await reading((look) => { if (look === 2) fs.truncateSync(file(main), 40); }), "cut").toBeNull();
    });

    it("refuses the read again when the file was replaced before it", async () => {
      const swapped = () => { const next = `${file(main)}.next`; writeFileSync(next, fs.readFileSync(file(main), "utf8")); fs.renameSync(next, file(main)); };
      expect(await reading((look) => { if (look === 2) appended(); if (look === 3) swapped(); }), "replaced before the second read").toBeNull();
    });

    // Codex without its alternate screen clears the input box and draws it again below the lines it adds
    it("looks at the screen again when a Codex at work was caught between clearing its input box and drawing it", async () => {
      const whole = shown(main), cut = whole.split("\n").slice(0, 1).join("\n");
      for (const at of [1, 2]) {
        const answer = await reading((look, text) => { text.value = look === at ? cut : whole; });
        expect(said(answer), `half-drawn on look ${at}`).toContain("parent only");
      }
      expect(await reading((_, text) => { text.value = cut; }), "a screen that stays without its box").toBeNull();
    });

    // measured with Codex 0.179: each of its database locks is let go now and then, for 2 to 5 ms
    it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("looks at the locks again when a Codex at work let go of its database for a moment", async () => {
      const state = join(home, "state_5.sqlite"), ino = String(fs.statSync(state).ino);
      mkdirSync(join(home, "tmp", "arg0-linux"), { recursive: true, mode: 0o700 });
      const tui = Bun.spawn(["python3", "-c", [
        "import ctypes, fcntl, sys",
        "files = [open(path, 'a+') for path in sys.argv[1:]]",
        "for file in files: fcntl.lockf(file, fcntl.LOCK_SH, 510, 1073741826)",
        "assert ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) == 0",
        "print('ready', flush=True)",
        "sys.stdin.read()",
      ].join("\n"), state, join(home, "goals_1.sqlite")], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      foreground = tui.pid;
      let gap = 0;
      const readFile = fs.readFileSync;
      const table = spyOn(fs, "readFileSync").mockImplementation(new Proxy(readFile, {
        apply(target, receiver, args) {
          const text = Reflect.apply(target, receiver, args);
          if (args[0] !== "/proc/locks" || gap <= 0) return text;
          gap -= 1;
          // a look on a slow PC
          for (const end = Date.now() + 40; Date.now() < end;);
          return String(text).split("\n").filter(line => !(line.includes(` ${tui.pid} `) && line.includes(`:${ino} `))).join("\n");
        },
      }));
      try {
        expect((await tui.stdout.getReader().read()).done).toBe(false);
        expect((await reading(() => {}))?.turns, "no gap").toHaveLength(2);
        gap = 1;
        expect((await reading(() => {}))?.turns, "a gap over the first look").toHaveLength(2);
        expect(gap).toBe(0);
        gap = Infinity;
        expect(await reading(() => {}), "a Codex that never holds the database").toBeNull();
      } finally {
        table.mockRestore();
        tui.kill();
        await tui.exited;
      }
    });

    // an unavailable conversation empties Chat; one still being read leaves on screen what is there (#6973)
    it("says the page is still being read, not that there is none, when Codex appends through both reads", async () => {
      const page = await refresh();
      const twice = (look: number) => { if (look === 2) appended("first"); if (look === 4) appended("second"); };
      expect(await caught(reading(twice, page))).toBeInstanceOf(ConversationReadPending);
      expect(said(await reading(() => {}, page)), "the next read").toContain("second");
      expect(await reading(twice), "to one that names no conversation it shows").toBeNull();
    });

    it("lets go of the conversation on screen when the one that grows is another", async () => {
      const shownMain = await refresh(), shownSide = await refresh(sideShown);
      const twice = (look: number) => { if (look === 2) appended("first"); if (look === 4) appended("second"); };
      expect(await caught(reading((look) => { if (look === 2) sideMore(); }, shownMain, sideShown)), "a side chat opened over the main one").toBeInstanceOf(HistoryChanged);
      expect(await caught(reading(twice, shownSide)), "back on the main one").toBeInstanceOf(HistoryChanged);
      const settled = await reading((look) => { if (look === 2) appended("third"); }, shownSide);
      expect(said(settled), "a second read that stands is shown").toContain("third");
    });

    it("says so for the turns between two pages and for older ones, which are not read again at once", async () => {
      writeFileSync(file(main), lines(main, ["first", "second", "third"]));
      const latest = (await reading(() => {}, { prompts: 1 }))!;
      for (const page of [{ before: latest.cursor! }, { since: latest.cursor! }]) {
        for (const named of [{ history_id: latest.history_id }, {}]) {
          expect(await caught(reading((look) => { if (look === 2) appended(); }, { ...page, ...named })), JSON.stringify({ ...page, ...named })).toBeInstanceOf(ConversationReadPending);
        }
        expect((await reading(() => {}, { ...page, history_id: latest.history_id }))?.turns.length).toBeGreaterThan(0);
      }
    });

    it("says so for a side chat Codex appends to", async () => {
      const page = await refresh(sideShown);
      const more = (look: number) => { if (look === 2) sideMore(); };
      expect(await caught(reading(more, page, sideShown))).toBeInstanceOf(ConversationReadPending);
      expect(said(await reading(() => {}, page, sideShown))).toContain("side more");
      expect(await reading(more, {}, sideShown), "to one that names no conversation it shows").toBeNull();
    });

    it("shows nothing of a rollout written over in place as it grows", async () => {
      const over = (turns: string[]) => writeFileSync(file(main), lines(main, turns));
      const inode = fs.statSync(file(main)).ino;
      const once = (look: number) => { if (look === 2) over(["parent changed", "and more"]); };
      expect(await reading(once), "through the first read").toBeNull();
      over(["parent only"]);
      expect(await caught(reading(once, await refresh())), "through the first read, on screen").toBeInstanceOf(HistoryChanged);
      over(["parent only"]);
      const twice = (look: number) => { if (look === 2) appended(); if (look === 4) over(["parent changed", "and more", "and more again"]); };
      expect(await reading(twice), "through the second").toBeNull();
      expect(fs.statSync(file(main)).ino).toBe(inode);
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

  /** A recorded Codex screen with this suite's threads in place of the recorded ones, wherever Codex wrapped their IDs. */
  function recorded(name: string, threads: Record<string, string>): string {
    const screen = fs.readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");
    const groups = Object.entries(threads).flatMap(([from, to]) => from.split("-").map((group, at) => [group, to.split("-")[at]!] as const));
    return groups.reduce((text, [from, to]) => text.replaceAll(from, to), screen);
  }
  const recordedMain = "01a29bfa-78f5-7862-a8a4-ccd124114580";
  const split179 = (name: string) => recorded(name, { [recordedMain]: main, "01a29bfd-4c84-7163-a4f0-9b2d1a07e8b5": side });
  const split171 = (name: string) => recorded(name, { "01a29c02-ae53-7831-b776-4d181446ea95": main, "01a29c02-dfbe-74a0-85db-849c77942193": side });
  const cutSplit = () => recorded("codex-btw-side-cut-id-0.179.0", { [recordedMain]: main, "01a29c03-f103-7680-aff5-3b0a38050202": side });

  /** What Chat's display lookup makes of a screen, with the thread ID set to show in Codex's status line. */
  async function displayOf(status = "thread-id") {
    writeFileSync(join(home, "config.toml"), `[tui]\nstatus_line = ["model-with-reasoning", "current-dir", "thread-name", "${status}"]`);
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    let shown = "";
    const read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: shown, truncated: false }) as never);
    return {
      of: async (screen: string, more: Partial<typeof pane> = {}) => { shown = screen; return (await codexDisplayRollout({ ...pane, ...more }, null, home))?.path ?? null; },
      [Symbol.dispose]: () => read.mockRestore(),
    };
  }

  it("follows the focused column of the /btw split recorded from Codex 0.179 and 0.171", async () => {
    using display = await displayOf();
    expect(await display.of(split179("codex-btw-side-0.179.0"))).toBe(file(side));
    expect(await display.of(split179("codex-btw-main-0.179.0"))).toBe(file(main));
    expect(await display.of(split171("codex-btw-side-0.171.0"))).toBe(file(side));
    expect(await display.of(split171("codex-btw-main-0.171.0"))).toBe(file(main));
  });

  it("refuses a /btw split whose focus, threads or layout it cannot tell", async () => {
    using display = await displayOf();
    const screen = split179("codex-btw-side-0.179.0"), onMain = split179("codex-btw-main-0.179.0");
    const swapped = recorded("codex-btw-side-0.179.0", { [recordedMain]: side, "01a29bfd-4c84-7163-a4f0-9b2d1a07e8b5": main });
    const agent = recorded("codex-btw-side-0.179.0", { [recordedMain]: main, "01a29bfd-4c84-7163-a4f0-9b2d1a07e8b5": unavailable });
    for (const [why, changed] of Object.entries({
      "a draft in the focused column": split179("codex-btw-side-draft-0.179.0"),
      "both columns look focused": screen.replace(/^› +│/m, row => "› Ask Codex to do anything".padEnd(row.length - 1) + "│"),
      "no column looks focused": screen.replace("› Ask a follow-up question", "›"),
      "a draft in the other column": screen.replace(/^› {8}/m, "› a draft"),
      "the hints under the other column": screen.replace("│  ← for agents · ? for shortcuts", "│").replace(/ +│$/, row => "  ← for agents · ? for shortcuts".padEnd(row.length - 1) + "│"),
      "a question in place of the hints": screen.replace("← for agents · ? for shortcuts", "Press enter to confirm or esc to cancel"),
      "no tabs over the side column": screen.replace("│ Side chat  ×                     +  ›", "│"),
      "only its first rows": screen.split("\n").slice(0, 4).join("\n"),
      "a table in the conversation": screen.replace("• ok  ", "• a │ b"),
      "the side thread on the left": swapped,
      "a thread on the right that is not this one's side chat": agent,
      "one thread in both columns": recorded("codex-btw-side-0.179.0", { [recordedMain]: main, "01a29bfd-4c84-7163-a4f0-9b2d1a07e8b5": main }),
      "a draft in the focused main column": onMain.replace("› Ask Codex to do anything", "› Ask Codex to do something"),
    })) {
      expect([screen, onMain], why).not.toContain(changed);
      expect(await display.of(changed), why).toBeNull();
    }
    using named = await displayOf("project");
    expect(await named.of(screen)).toBeNull();
  });

  /** Each screen of a side chat's layouts in 0.179.0, by its name. */
  const layouts = () => Object.fromEntries(recorded("codex-side-chat-layouts-0.179.0", { "01a29f92-1246-79d2-81e7-5863164067fe": main, "01a29f92-3b2c-75a0-955c-ad5789301a95": side })
    .split(/^## /m).slice(1).map((section) => [section.slice(0, section.indexOf("\n")), section.slice(section.indexOf("\n") + 1).trimEnd()]));

  it("follows the chat on the screen in every layout of a side chat: columns, one column, no alternate screen", async () => {
    using display = await displayOf();
    const screens = Object.entries(layouts());
    expect(screens).toHaveLength(23);
    for (const [name, screen] of screens) {
      // the question whether to archive has the hints' place: nothing says which chat has the keys
      const shown = name.endsWith(": asked to archive") ? null : name.includes(": main") ? main : side;
      expect([name, await display.of(screen)]).toEqual([name, shown && file(shown)]);
    }
  });

  it("names the main thread for its chat in every layout of a side chat, and nobody while the side chat has the keys", async () => {
    let screen = "";
    using _pane = spyOn(herdr, "paneGet").mockResolvedValue((await herdr.sessionSnapshot()).panes[0]!);
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    for (const [name, shown] of Object.entries(layouts())) {
      screen = shown;
      const view = await codexDisplayedThread("t1", foreground);
      const named = !view ? view : "record" in view ? view.record : [main, side].filter((id) => view.names(file(id)));
      expect([name, named, await view?.check()]).toEqual([name, name.includes(": main") ? file(main) : [], true]);
    }
  });

  it("refuses a side chat alone on the screen that it cannot prove", async () => {
    using display = await displayOf();
    const all = layouts(), screen = all["herdr-core, 90 columns: side"]!, inline = all["herdr-core, 110 columns, --no-alt-screen: side"]!;
    for (const [why, changed] of Object.entries({
      "a draft in its box": screen.replace("› Ask a follow-up question", "› a draft"),
      "the main box under the side chat's footer": screen.replace("› Ask a follow-up question", "› Ask Codex to do anything"),
      "no tabs over ordinary hints": all["herdr-core, 50 columns: side"]!.split("\n").slice(1).join("\n"),
      "a question in place of the hints": screen.replace(/← for agents.*$/, "Press enter to confirm or esc to cancel"),
      "the main thread's ID": screen.replace(side, main),
      "the main thread's ID without the alternate screen": inline.replace(side, main),
      "a thread this process does not hold": screen.replace(side, unavailable),
    })) {
      expect([screen, inline], why).not.toContain(changed);
      expect(await display.of(changed), why).toBeNull();
    }
    const held = (await locks.heldThreadIds(home, child.pid))!;
    using holders = spyOn(locks, "heldThreadIds").mockResolvedValue(new Map([[side, held.get(side)!]]));
    expect(await display.of(screen), "its main thread is not this process's").toBeNull();
    holders.mockResolvedValue(held);
    expect(await display.of(screen)).toBe(file(side));
    writeFileSync(file(side), lines(side, ["side first"], { ...sideHead(), thread_source: "user" }));
    expect(await display.of(screen), "its file does not call it a side chat").toBeNull();
  });

  it("notes which of the two chats Chat was given, for the message written in it", async () => {
    using display = await displayOf();
    const all = layouts(), pane = (await herdr.sessionSnapshot()).panes[0]!;
    const page = () => codexDisplayPage(pane, {}, home, herdr.herdrSocketPath());
    await display.of(all["herdr-core, 90 columns: side"]!);
    expect(await page()).not.toBeNull();
    expect(codexChatOn(codexChatShown(pane.pane_id), pane.terminal_id)).toBe("side");
    expect(codexChatOn(codexChatShown(pane.pane_id), "another terminal")).toBeUndefined();
    await display.of(all["herdr-core, 90 columns: main"]!);
    expect(await page()).not.toBeNull();
    expect(codexChatOn(codexChatShown(pane.pane_id), pane.terminal_id)).toBe("main");
  });

  it("sees a side column by its tabs once a draft has replaced its placeholder", () => {
    const drafted = split179("codex-btw-side-draft-0.179.0"), single = recorded("codex-status-cut-id-0.179.0", {});
    expect(codexSidebarVisible(drafted)).toBe(true);
    expect(codexSidebarVisible(single)).toBe(false);
    expect(codexSidebarVisible(drafted + single), "a split quoted above the editor").toBe(false);
  });

  it("takes a cut thread ID only as the start of one thread this very process holds", async () => {
    using display = await displayOf();
    const single = recorded("codex-status-cut-id-0.179.0", { [recordedMain]: main });
    expect(single).toContain(main.slice(0, 24) + "…");
    expect(cutSplit()).toContain(side.slice(0, 24) + "…");
    expect(await display.of(single)).toBe(file(main));
    expect(await display.of(cutSplit())).toBe(file(side));

    const held = (await locks.heldThreadIds(home, child.pid))!;
    const twin = main.slice(0, 24) + "000000000000";
    using holders = spyOn(locks, "heldThreadIds").mockResolvedValue(new Map([...held, [twin, held.get(main)!]]));
    expect(await display.of(single), "two threads start with it").toBeNull();
    holders.mockResolvedValue(new Map([...held, [twin, { ...held.get(main)!, pid: child.pid + 1 }]]));
    expect(await display.of(single), "another process holds a second one").toBeNull();
    holders.mockResolvedValue(new Map([[side, held.get(side)!]]));
    expect(await display.of(single), "no held thread starts with it").toBeNull();
    holders.mockResolvedValue(new Map([...held, [main, { ...held.get(main)!, pid: process.pid }]]));
    expect(await display.of(single), "only another process holds it").toBeNull();
    expect(await display.of(single.replace("a8a4-…", "").replace(main.slice(0, 24) + "…", main)), "a whole ID needs no such proof").toBe(file(main));
    holders.mockResolvedValue(new Map([...held, [side, { ...held.get(side)!, pid: process.pid }]]));
    expect(await display.of(cutSplit()), "another process holds the side chat").toBeNull();
  });

  it("takes a cut thread ID from this home's verified daemon only", async () => {
    mkdirSync(join(home, "app-server-control"));
    const socket = join(home, "app-server-control", "app-server-control.sock");
    const tui = Bun.spawn(["python3", "-c", "print('ready', flush=True); input()"], { env: { ...process.env, CODEX_HOME: home }, stdin: "pipe", stdout: "pipe" });
    try {
      expect((await tui.stdout.getReader().read()).done).toBe(false);
      foreground = tui.pid;
      using display = await displayOf();
      const single = recorded("codex-status-cut-id-0.179.0", { [recordedMain]: main });
      const cut = main.slice(0, 24) + "…";
      const whole = single.replace(cut, main);
      expect(await display.of(whole), "a whole ID needs no daemon").toBe(file(main));
      expect(await display.of(single), "a holder without the control socket").toBeNull();
      const peer = Bun.listen({ unix: socket, socket: { data() {} } });
      expect(await display.of(single), "a holder beside another process's control socket").toBeNull();
      peer.stop(true);

      await daemon("listen");
      expect(await display.of(single)).toBe(file(main));
      expect(await display.of(cutSplit())).toBe(file(side));
      expect(await display.of(single.replace(cut, main.slice(0, 18) + "…"))).toBe(file(main));
      expect(await display.of(single.replace(cut, main.slice(0, 17) + "…")), "17 characters").toBeNull();
      expect(await display.of(single.replace(cut, unavailable.slice(0, 24) + "…")), "a thread it does not hold").toBeNull();

      const twin = main.slice(0, 24) + "000000000000";
      const add = db.query("INSERT INTO threads VALUES (?, ?, ?, 'user', NULL, ?)");
      for (const [source, archived] of [["vscode", 0], ["exec", 0], ["cli", 1]] as const) {
        add.run(twin.toUpperCase(), file(twin), source, archived);
        expect(await display.of(single), `another stored thread starts with it: ${source} ${archived}`).toBeNull();
        expect(await display.of(whole)).toBe(file(main));
        db.query("DELETE FROM threads WHERE id = ?").run(twin.toUpperCase());
      }
      writeFileSync(file(twin), lines(twin, ["not in the store's table"]));
      expect(await display.of(single), "a second transcript starts with it").toBeNull();
      rmSync(file(twin));
      const sideTwin = side.slice(0, 24) + "000000000000";
      add.run(sideTwin, file(sideTwin), "vscode", 0);
      expect(await display.of(cutSplit()), "another stored thread starts with the side chat's").toBeNull();
      db.query("DELETE FROM threads WHERE id = ?").run(sideTwin);

      const held = (await locks.heldThreadIds(home, tui.pid))!;
      const holders = spyOn(locks, "heldThreadIds").mockResolvedValue(new Map([...held, [twin, held.get(main)!]]));
      try {
        expect(await display.of(single), "it holds two that start with it").toBeNull();
        holders.mockResolvedValue(new Map([...held, [main, { ...held.get(main)!, pid: process.pid }]]));
        expect(await display.of(single), "a holder that is not the daemon").toBeNull();
        holders.mockResolvedValue(new Map([...held, [main, { ...held.get(main)!, unverified: true as const }]]));
        expect(await display.of(single), "a holder it cannot read").toBeNull();
      } finally { holders.mockRestore(); }

      const argv = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ foreground_processes: [{ pid: tui.pid, argv: ["codex", "--remote", "unix://" + socket] }] } as never);
      try { expect(await display.of(single), "a remote server").toBeNull(); }
      finally { argv.mockImplementation(async () => ({ foreground_processes: [{ pid: foreground, argv: ["codex", "--yolo"] }] } as never)); }
      expect(await codexDisplayRollout((await herdr.sessionSnapshot()).panes[0]!, null, join(home, "other")), "another home").toBeNull();

      expect(await display.of(single)).toBe(file(main));
      const lock = join(home, "thread-writer-locks", main + ".lock");
      fs.renameSync(lock, lock + ".old");
      writeFileSync(lock, "");
      expect(await display.of(single), "a stale lock").toBeNull();
      rmSync(lock);
      fs.renameSync(lock + ".old", lock);
      expect(await display.of(single)).toBe(file(main));

      const page = async (screens: (() => Promise<string>)[]) => {
        const read = spyOn(herdr, "paneRead");
        for (const screen of screens) read.mockImplementationOnce(async () => ({ text: await screen(), truncated: false }) as never);
        return codexDisplayPage((await herdr.sessionSnapshot()).panes[0]!, {}, home, herdr.herdrSocketPath());
      };
      const status = single.slice(single.indexOf("› Ask Codex"));
      expect((await page([async () => status, async () => status]))?.turns).toHaveLength(2);
      expect(await page([async () => status, async () => { await daemon("listen"); return status; }]), "the daemon's socket changed meanwhile").toBeNull();
      await daemon("close");
      expect(await display.of(single), "a socket nobody listens on").toBeNull();
      expect(await display.of(whole)).toBe(file(main));
    } finally {
      tui.kill();
      await tui.exited;
    }
  });

  it("refuses a thread whose lock is let go, or taken by another process, once the store was read", async () => {
    using display = await displayOf();
    const single = recorded("codex-status-cut-id-0.179.0", { [recordedMain]: main });
    const whole = single.replace(main.slice(0, 24) + "…", main);
    const look = locks.heldThreadIds;
    let next: (() => Promise<unknown>) | undefined;
    using _held = spyOn(locks, "heldThreadIds").mockImplementation(async (...args) => {
      const answer = await look(...args), then = next;
      next = undefined;
      await then?.();
      return answer;
    });
    const lock = join(home, "thread-writer-locks", main + ".lock");
    let taker: ReturnType<typeof Bun.spawn> | undefined;
    const take = async () => {
      const running = Bun.spawn(["python3", "-c", "import fcntl,sys; f=open(sys.argv[1],'a'); fcntl.flock(f,fcntl.LOCK_EX); print('ready',flush=True); sys.stdin.read()", lock], { stdin: "pipe", stdout: "pipe" });
      taker = running;
      expect((await running.stdout.getReader().read()).done).toBe(false);
    };
    try {
      expect(await display.of(whole)).toBe(file(main));
      expect(await display.of(single)).toBe(file(main));
      next = () => daemon("drop");
      expect(await display.of(whole), "let go").toBeNull();
      expect(await display.of(whole), "still nobody's").toBeNull();
      await take();
      expect(await display.of(whole), "a whole ID with another holder").toBe(file(main));
      expect(await display.of(single), "a cut one with another holder").toBeNull();
      next = async () => { taker!.kill(); await taker!.exited; await take(); };
      expect(await display.of(whole), "from one process to another").toBeNull();
    } finally { taker?.kill(); await taker?.exited; }
  });

  it("refuses a cut thread ID that is too short, not at the end, or may be a name or folder", async () => {
    using display = await displayOf();
    const single = recorded("codex-status-cut-id-0.179.0", { [recordedMain]: main });
    const cut = main.slice(0, 24) + "…";
    // up to its third group an ID is only the time it was made, which threads made together share
    expect(await display.of(recorded("codex-status-cut-id-short-0.179.0", { [recordedMain]: main }))).toBeNull();
    for (const length of [9, 13, 14, 17]) expect(await display.of(single.replace(cut, main.slice(0, length) + "…")), `${length}`).toBeNull();
    for (const length of [18, 19, 35, 36]) expect(await display.of(single.replace(cut, main.slice(0, length) + "…")), `${length}`).toBe(file(main));
    for (const other of [
      main.slice(0, 24), main.slice(0, 24) + "...", "x" + cut, main.slice(0, 24) + "g…", `${cut} · Main`, `${cut} · ${side}`, `${main} · ${cut}`,
    ]) expect(await display.of(single.replace(cut, other)), other).toBeNull();
    expect(await display.of(single.replace("Ask Codex to do anything", "a draft")), "a draft").toBeNull();
    expect(await display.of(single, { cwd: join(home, main) }), "its folder").toBeNull();
    db.exec("ALTER TABLE threads ADD COLUMN title TEXT");
    db.query("UPDATE threads SET title = ? WHERE id = ?").run("About " + main, side);
    expect(await display.of(single), "another thread's title").toBeNull();
    db.query("UPDATE threads SET title = NULL WHERE id = ?").run(side);
    expect(await display.of(single)).toBe(file(main));
    db.query("UPDATE threads SET agent_role = 'worker' WHERE id = ?").run(main);
    expect(await display.of(single), "a subagent").toBeNull();
  });

  it("matches the focused column of a recorded /btw split by its text when the status line shows no ID", async () => {
    const said = (question: string, answer: string) => [
      { type: "event_msg", payload: { type: "item_completed", turn_id: question, item: { type: "UserMessage", content: [{ type: "text", text: question }] } } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: question, last_agent_message: answer } },
    ].map(row => JSON.stringify(row)).join("\n") + "\n";
    const parent = rootText() + said("What is six times seven?", "ok");
    writeFileSync(file(main), parent);
    const head = lines(side, [], { ...sideHead(), history_base: { thread_id: main, end_byte_offset: Buffer.byteLength(parent), end_ordinal_exclusive: 6 } });
    writeFileSync(file(side), head + said("What is nine times nine?", "ok"));
    using display = await displayOf("project");
    const idle = { agent_status: "idle" as const };
    const onSide = recorded("codex-btw-side-no-id-0.179.0", {}), onMain = recorded("codex-btw-main-no-id-0.179.0", {});
    expect(await display.of(onSide, idle)).toBe(file(side));
    expect(await display.of(onMain, idle)).toBe(file(main));
    expect(await display.of(onSide.replace("nine times nine?", "nine times five?"), idle)).toBeNull();
    expect(await display.of(onMain.replace("six times seven?", "six times eight?"), idle)).toBeNull();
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

  it("resolves the active main thread directly and rejects a switch during a read", async () => {
    const pane = (await herdr.sessionSnapshot()).panes[0]!;
    using _pane = spyOn(herdr, "paneGet").mockResolvedValue(pane);
    let screen = footer(main);
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    // of a process that is not in front nothing can be told, and one that has ended names no thread any more
    expect(await codexDisplayedThread("t1", process.pid)).toBeNull();
    const ended = Bun.spawn(["true"]);
    await ended.exited;
    const nobody = await codexDisplayedThread("t1", ended.pid);
    expect([nobody && "names" in nobody && nobody.names(file(main)), await nobody?.check()]).toEqual([false, false]);
    const view = await codexDisplayedThread("t1", foreground);
    expect(view).toMatchObject({ record: file(main) });
    expect(await view?.check()).toBe(true);
    screen = footer(main).replace("← for agents · ? for shortcuts", "New activity · Earlier messages available.  enter/esc latest · ? shortcuts");
    expect(await view?.check()).toBe(true);
    screen = footer(side);
    expect(await view?.check()).toBe(false);
    screen = "› Ask Codex to do anything";
    expect(await codexDisplayedThread("t1", foreground)).toBeNull();
    for (const agent_status of ["blocked", "unknown"] as const) {
      _pane.mockResolvedValue({ ...pane, agent_status });
      expect(await codexDisplayedThread("t1", foreground), agent_status).toBeNull();
    }
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["model"]');
    for (const agent_status of ["idle", "blocked", "unknown"] as const) {
      _pane.mockResolvedValue({ ...pane, agent_status });
      screen = "› Ask Codex to do anything";
      expect(await codexDisplayedThread("t1", foreground), agent_status).toBeUndefined();
      screen = footer(main);
      expect(await codexDisplayedThread("t1", foreground), `${agent_status}, with an ID nobody configured`).toBeNull();
    }
  });

  it("tells a thread by the path that Codex lists as well, where a link leads to its file", async () => {
    using _pane = spyOn(herdr, "paneGet").mockResolvedValue((await herdr.sessionSnapshot()).panes[0]!);
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: footer(main), truncated: false }) as never);
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    fs.symlinkSync(join(home, "sessions"), join(home, "shared"));
    const listed = file(main).replace(join(home, "sessions"), join(home, "shared"));
    db.query("UPDATE threads SET rollout_path = ? WHERE id = ?").run(listed, main);
    const view = await codexDisplayedThread("t1", foreground);
    expect(view).toMatchObject({ record: file(main), listed });
    expect(await view?.check()).toBe(true);
  });

  it("takes a line that cannot be read for no word against a page only while the very same Codex has the terminal", async () => {
    using _pane = spyOn(herdr, "paneGet").mockResolvedValue((await herdr.sessionSnapshot()).panes[0]!);
    let screen = footer(main), later = 0;
    using _read = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen, truncated: false }) as never);
    const born = starts.processStartIdentity;
    using _born = spyOn(starts, "processStartIdentity").mockImplementation((pid) => { const start = born(pid); return start === null ? null : start + later; });
    writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
    const view = await codexDisplayedThread("t1", foreground), own = foreground;
    screen = "  Would you like to run the following command?\n\n› 1. Yes, proceed (y)";
    expect(await view?.check()).toBe(true);
    // the PC gives a number again
    later = 1;
    expect(await view?.check()).toBe(false);
    later = 0;
    const other = Bun.spawn(["sleep", "60"]);
    try {
      foreground = other.pid;
      expect(await view?.check()).toBe(false);
      foreground = own;
      expect(await view?.check()).toBe(true);
    } finally { other.kill(); await other.exited; }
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
