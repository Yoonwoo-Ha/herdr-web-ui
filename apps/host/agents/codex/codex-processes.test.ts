import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { firstLine } from "../../platform/process.test-helpers.ts";
import { codexOpenRollout, codexTranscriptPath } from "./codex.ts";
import { codexDisplayProcess, codexDisplayRollout } from "./codex-display.ts";
import { watchCodexResume } from "./codex-resume-hint.ts";
import { resumeReport } from "../resume-report.ts";
import * as runtime from "../../runtime/capabilities.ts";
import * as pages from "../../panes/transcript-pages.ts";
import { codexDisplayPage, readCodexHistoryView } from "../../panes/codex-history-view.ts";
import type { ProcessRow } from "../../platform/windows-processes.ts";
import * as codexModule from "./codex.ts";
import * as transcriptPaths from "../../panes/transcript-paths.ts";
import * as processStart from "../../platform/process-start.ts";
import { processStartedAt } from "../../platform/process-start.ts";
import * as kiro from "./kiro-terminal.ts";
import * as tmux from "./tmux-terminal.ts";
import * as lockedFiles from "../../platform/windows-locked-files.ts";
import * as restartManager from "../../platform/windows-restart-manager.ts";
import * as windows from "../../platform/windows-processes.ts";
import * as herdr from "../../herdr/client.ts";
import { paneConversation } from "../../panes/conversation.ts";
import { handlePromptRequest } from "../../panes/prompt.ts";
import { paneTranscript } from "../../panes/transcript-paths.ts";
import { heldThreadIds, limitCodexHistoryForTests } from "./codex-held-threads.ts";
import { codexProcessesOf, ownServerRollout, windowsShellCodex } from "./codex-processes.ts";
import { withoutOtherCodexStores } from "./codex-thread-owners.ts";
import * as unixPeer from "../../platform/unix-peer.ts";
import { ODD_NAME, procFiles } from "../../platform/linux-process.fake.ts";
import { asCodexTitle } from "./codex-titles.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

const thread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc01";
const answer = "This specific native conversation belongs to the selected Codex process, not whichever session was updated last.";
let root: string;
let home: string;
let path: string;
let screen: string;
/** What the pane's next reads show, one each, before `screen`. */
let screenReads: string[];
let peerScreens: Map<string, string | Error>;
let foreground: { pid: number; name?: string; argv?: string[] }[];
let foregrounds: Map<string, { pid: number; name?: string; argv?: string[] }[]>;
let listener: ReturnType<typeof Bun.listen>;
let socketBefore: string | undefined;
/** The terminal title herdr reports for the pane (Codex's [tui].terminal_title), null for none. */
let title: string | null;
let unlabelled: boolean;
let agentFolders: { cwd?: string; foreground_cwd?: string };
let reportedSession: { source: string; agent: string; kind: string; value: string } | null;
/** herdr's shell_pid for the pane, when a test says it (a Kiro wrapper is the shell herdr started). */
let shellPid: number | undefined;
let processReads: ({ pid: number; name?: string; argv?: string[] }[] | null)[];
let failedReads: Set<number>;
let ownReads: number;
let onKeys: ((key: string) => void) | undefined;
let onProcessRead: (() => void) | undefined;
const children: ReturnType<typeof Bun.spawn>[] = [];

function defaultStore(store: string) {
  const before = process.env["CODEX_HOME"];
  process.env["CODEX_HOME"] = store;
  return { [Symbol.dispose]() {
    if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
  } };
}

// Close each writer before the lookup. Some cases below check the process holding the database.
function editThreads(sql: string, ...values: (string | number | null)[]) {
  using db = new Database(join(home, "state_5.sqlite"));
  db.query(sql).run(...values);
}

function addThread(id: string, rollout: string, cwd: string, created: number, updated = created, source = "cli") {
  editThreads("INSERT INTO threads (id, rollout_path, cwd, archived, agent_role, created_at, updated_at, source) VALUES (?, ?, ?, 0, NULL, ?, ?, ?)",
    id, rollout, cwd, created, updated, source);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-codex-processes-"));
  home = join(root, "codex");
  mkdirSync(join(home, "sessions"), { recursive: true });
  path = join(home, "sessions", `rollout-${thread}.jsonl`);
  writeFileSync(path, [
    { type: "session_meta", payload: { id: thread, cwd: root } },
    { type: "event_msg", payload: { type: "agent_message", message: answer } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT)");
  db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli')").run(thread, path, root);
  db.close();
  screen = "";
  screenReads = [];
  title = null;
  unlabelled = false;
  agentFolders = {};
  reportedSession = null;
  processReads = [];
  failedReads = new Set();
  ownReads = 0;
  onKeys = undefined;
  onProcessRead = undefined;
  shellPid = undefined;
  peerScreens = new Map();
  foreground = [];
  foregrounds = new Map();
  socketBefore = process.env["HERDR_SOCKET"];
  const socket = join(root, "herdr.sock");
  process.env["HERDR_SOCKET"] = socket;
  listener = Bun.listen<{ buffer: string }>({
    unix: socket,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        if (!socket.data.buffer.includes("\n")) return;
        const request = JSON.parse(socket.data.buffer) as { id: string; method: string; params?: { pane_id?: string; keys?: string[] } };
        if (request.method === "pane.send_keys" && onKeys) {
          for (const key of request.params?.keys ?? []) onKeys(key);
          socket.end(`${JSON.stringify({ id: request.id, result: {} })}\n`);
          return;
        }
        const peerScreen = peerScreens.get(request.params?.pane_id ?? "");
        if (request.method === "agent.get" && unlabelled) {
          socket.end(`${JSON.stringify({ id: request.id, error: { code: "agent_not_found", message: "outer shell" } })}\n`);
          return;
        }
        if (request.method === "pane.read" && peerScreen instanceof Error) {
          socket.end(`${JSON.stringify({ id: request.id, error: { code: "pane_not_found", message: peerScreen.message } })}\n`);
          return;
        }
        if (request.method === "pane.process_info" && request.params?.pane_id === root && failedReads.has(++ownReads)) {
          socket.end(`${JSON.stringify({ id: request.id, error: { code: "internal", message: "fixture failure" } })}\n`);
          return;
        }
        if (request.method === "pane.process_info" && request.params?.pane_id === root) onProcessRead?.();
        const own = request.method === "pane.process_info" && request.params?.pane_id === root && processReads.length > 0 ? processReads.shift() : undefined;
        const result = request.method === "pane.get" ? { pane: { pane_id: root, cwd: root, ...(title === null ? {} : { terminal_title: title, terminal_title_stripped: title }), ...(reportedSession === null ? {} : { agent_session: reportedSession }) } }
          : request.method === "agent.get" ? { agent: { ...agentFolders, ...(title === null ? {} : { terminal_title: title, terminal_title_stripped: title }), ...(reportedSession === null ? {} : { agent_session: reportedSession }) } }
          : request.method === "pane.process_info" ? (own === null ? {} : { process_info: { ...(shellPid === undefined || request.params?.pane_id !== root ? {} : { shell_pid: shellPid }), foreground_processes: own ?? foregrounds.get(request.params?.pane_id ?? "") ?? foreground } })
          : request.method === "pane.read" ? { read: { text: peerScreen ?? screenReads.shift() ?? screen } }
          : request.method === "session.snapshot" ? { snapshot: { panes: [{ pane_id: root, workspace_id: root, tab_id: root, terminal_id: root, agent: "codex", agent_status: "working", cwd: root, focused: false, revision: 0 }], workspaces: [], tabs: [], layouts: [], agents: [] } }
          : null;
        if (result === null) throw new Error(`unexpected RPC ${request.method}`);
        socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
      },
    },
  });
});

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill();
    await child.exited;
  }
  listener.stop(true);
  if (socketBefore === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = socketBefore;
  rmSync(root, { recursive: true, force: true });
});

const resolveHow = () => codexTranscriptPath(root, root, home, [{
  pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
  agent: "codex", agent_status: "working", cwd: root, focused: false, revision: 0,
}]);
const resolve = async () => (await resolveHow())?.path ?? null;
/** The rollout codexTranscriptPath finds, without how it knew it. */
const transcriptPath = async (...args: Parameters<typeof codexTranscriptPath>) => (await codexTranscriptPath(...args))?.path ?? null;

function asOnMac() {
  const wrapper = kiro.kiroWrapper, nestedPane = kiro.kiroNested;
  const spies = [
    spyOn(kiro, "kiroWrapper").mockImplementation((info) => wrapper(info, "darwin")),
    spyOn(kiro, "kiroNested").mockImplementation((info, labelled) => nestedPane(info, labelled, "darwin")),
  ];
  return { [Symbol.dispose]() { for (const spy of spies) spy.mockRestore(); } };
}

// A Chat poll hands its own process read to the lookup (#1879). The pane can change in between: what decides the
// store and the Kiro guard is the read made now (#2774).
const labelledSnapshot = () => ({ panes: [{
  pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
  agent: "codex", cwd: root, agent_status: "working", focused: false, revision: 0,
}], workspaces: [], tabs: [], agents: [], layouts: [], protocol: 1, version: "test" } satisfies SessionSnapshot);

it.skipIf(process.platform !== "linux")("reads a project store held by Codex without CODEX_HOME", async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "CODEX_HOME"));
  const child = Bun.spawn([process.execPath, "-e", `
    const { openSync } = require("node:fs");
    const files = JSON.parse(process.env.OVIS_TEST_OPEN_FILES);
    const descriptors = files.map(file => openSync(file, "r"));
    console.log("READY");
    await new Response(Bun.stdin).text();
  `], {
    env: { ...env, OVIS_TEST_OPEN_FILES: JSON.stringify([join(home, "state_5.sqlite"), path]) },
    stdin: "pipe", stdout: "pipe", stderr: "ignore",
  });
  children.push(child);
  expect(await firstLine(child.stdout)).toBe("READY\n");
  foreground = [{ pid: child.pid, argv: ["codex", "resume", thread] }];
  agentFolders = { cwd: root };
  expect(await paneTranscript(root, undefined, labelledSnapshot())).toMatchObject({ source: "codex-transcript", path });
});

it("recognizes Codex only in the executable or interpreter script position", async () => {
  for (const [argv, accepted] of [
    [["codex"], true], [["node", "codex.js"], true], [["node", "--no-warnings", "codex.js"], true],
    [["node", "--max-old-space-size=16", "codex.js"], true], [["node", "--", "codex.js"], true],
    [["node", "--unknown=value", "codex.js"], true], [["bun", "--bun", "codex.js"], true],
    [["node", "--require=hook", "codex.js"], false], [["node", "--import", "codex.js"], false],
    [["node", "--title", "codex.js"], false], [["node", "-e", "codex.js"], false],
    [["bash", "-c", "codex.js"], false], [["node", "", "codex.js"], false],
    [["node", "other.js", "codex.js"], false], [["node", "--unknown", "codex.js"], false],
  ] as const) {
    foreground = [{ pid: 2147483647, argv: [...argv] }];
    const found = await codexModule.paneCodexProcess(root);
    expect(found?.pid ?? null, JSON.stringify(argv)).toBe(accepted ? 2147483647 : null);
  }
});

it.skipIf(process.platform !== "linux").each(["caller", "lookup"])(
  "rejects the store chosen by the %s after the foreground Codex changes", async (reader) => {
    const other = join(root, "other-store");
    mkdirSync(other, { recursive: true });
    const start = async (codexHome: string) => (await runningCodex(false, { ...process.env, CODEX_HOME: codexHome })).pid;
    const previous = [{ pid: await start(home), name: "codex", argv: ["codex"] }];
    foreground = [{ pid: await start(other), argv: ["codex"] }];
    agentFolders = { cwd: root };
    screen = answer;
    using _home = defaultStore(join(root, "default-store"));
    if (reader === "lookup") {
      processReads = [previous, previous];
      await expect(paneTranscript(root, undefined, labelledSnapshot())).rejects.toMatchObject({ message: "no_session_path" });
    } else {
      const read = () => paneTranscript(root, undefined, labelledSnapshot(), undefined, undefined, undefined, { pane_id: root, foreground_processes: previous });
      await expect(read()).rejects.toMatchObject({ message: "no_session_path" });
      foreground = previous;
      expect(await read()).toMatchObject({ source: "codex-transcript", path });
    }
  },
);

function kiroForeground() {
  shellPid = 2147483647;
  foreground = [{ pid: shellPid, argv: ["zsh (kiro-cli-term)"] }];
}

const nestedCodex = () => ({ pid: 2147483646, argv: ["codex"], identity: "10:1,20:1,2147483646:1" });

function showFixtureReplies() {
  const replies = ["The first fixture is ready for careful inspection.", "The second fixture check is now fully complete."];
  writeFileSync(path, [
    { type: "session_meta", payload: { id: thread, cwd: root } },
    ...replies.flatMap((message, index) => [
      { type: "event_msg", payload: { type: "user_message", message: `Fixture request ${index}` } },
      { type: "event_msg", payload: { type: "agent_message", message } },
    ]),
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  screen = "OpenAI Codex (v0.165.0)\n" + replies.map((reply, index) => `› Fixture request ${index}\n\n• ${reply}\n\n`).join("") + "› ";
}

const unlabelledSnapshot = () => ({ panes: [{
  pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
  cwd: root, agent_status: "unknown", focused: false, revision: 0,
}], workspaces: [], tabs: [], agents: [], layouts: [], protocol: 1, version: "test" } satisfies SessionSnapshot);

it("reads no conversation when the read that decides the Kiro guard fails and a later one shows the wrapper", async () => {
  agentFolders = { cwd: root, agent: "codex" } as typeof agentFolders;
  showFixtureReplies();
  kiroForeground();
  failedReads = new Set([1]);
  const known = { shell_pid: 2147483647, foreground_processes: [{ pid: 2147483647, argv: ["zsh (kiro-cli-term)"] }] };
  using _nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
  using _mac = asOnMac();
  await expect(paneTranscript(root, home, labelledSnapshot(), undefined, undefined, undefined, known as never)).rejects.toMatchObject({ message: "no_session_path" });
});

it("asks again when herdr answers the lookup's own read without process facts, and resolves the nested Codex then", async () => {
  agentFolders = { cwd: root };
  screen = answer;
  kiroForeground();
  processReads = [foreground, null];
  using _nested = spyOn(kiro, "kiroCodexProcess").mockImplementation(async (info) => info === undefined ? null : nestedCodex());
  using _mac = asOnMac();
  expect(await paneTranscript(root, home, labelledSnapshot())).toMatchObject({ source: "codex-transcript", path });
});

it("keeps the Kiro guard when the pane became a Kiro wrapper after an earlier read saw a plain Codex", async () => {
  agentFolders = { cwd: root };
  showFixtureReplies();
  kiroForeground();
  using _nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
  using _mac = asOnMac();
  const known = { foreground_processes: [{ pid: 2147483646, argv: ["codex"] }] };
  await expect(paneTranscript(root, home, labelledSnapshot(), undefined, undefined, undefined, known as never)).rejects.toMatchObject({ message: "no_session_path" });
});

it("reads an unlabelled pane only when the Kiro foreground check proves its nested Codex", async () => {
  unlabelled = true;
  kiroForeground();
  using _mac = asOnMac();
  screen = answer;
  using nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
  const snapshot = { panes: [{ pane_id: root, cwd: root, agent_status: "unknown" }] } as SessionSnapshot;
  expect(await paneTranscript(root, home, snapshot)).toMatchObject({ source: "codex-transcript", path });
  // Without a substantial answer, do not fall through to weaker short-exchange heuristics.
  foreground = [{ pid: 2147483645, argv: ["zsh (kiro-cli-term)"] }];
  shellPid = 2147483645;
  nested.mockResolvedValue({ pid: 2147483644, argv: ["codex"], identity: "10:1,20:1,2147483644:1" });
  screen = "OpenAI Codex (v0.165.0)\n› hello\n• Hello!\n› ";
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
  nested.mockResolvedValue(null);
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_recognized_transcript" });
});

it("resolves a foreground Codex launched from continues before herdr sets pane.agent", async () => {
  unlabelled = true;
  reportedSession = { source: "herdr:codex", agent: "codex", kind: "id", value: thread };
  foreground = [
    { pid: 900000, argv: ["node", "/usr/local/bin/continues"] },
    { pid: 900001, argv: ["/usr/bin/codex"] },
  ];
  using _bound = spyOn(processStart, "processStartLowerBound").mockReturnValue(500);
  using _upper = spyOn(processStart, "processStartUpperBound").mockReturnValue(500);
  const snapshot = { panes: [{
    pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
    cwd: root, agent_status: "unknown", agent_session: reportedSession, focused: false, revision: 0,
  }], workspaces: [], tabs: [], agents: [], layouts: [], protocol: 1, version: "test" } as unknown as SessionSnapshot;
  screen = answer;
  expect(await paneTranscript(root, home, snapshot)).toMatchObject({ source: "codex-transcript", path });
  expect(await codexOpenRollout(root, root, home)).toBe(path);
  reportedSession = null;
  const withoutSession = { ...snapshot, panes: [{ ...snapshot.panes[0]!, agent_session: null }] } as SessionSnapshot;
  expect(await paneTranscript(root, home, withoutSession)).toMatchObject({ source: "codex-transcript", path });
  reportedSession = { source: "herdr:codex", agent: "codex", kind: "id", value: thread };
  foreground = [{ pid: 900000, argv: ["/bin/bash"] }];
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
});

for (const remote of [["--remote", "ws://fixture.invalid:4500"], ["--remote=ws://fixture.invalid:4500"]]) {
  it(`takes no local conversation for an unlabelled pane whose Codex resumed the thread with ${remote[0]}`, async () => {
    // Given an unlabelled pane resuming a thread on an app server elsewhere, whose id the local store also holds
    unlabelled = true;
    foreground = [{ pid: 2147483640, argv: ["/usr/bin/codex", "resume", thread, ...remote] }];
    const pane = { pane_id: root, workspace_id: root, tab_id: root, terminal_id: root, agent_status: "working" as const, cwd: root, focused: false, revision: 0 };
    screen = "OpenAI Codex (v0.164.0)\n\n› ";
    expect(await transcriptPath(root, root, home, [pane])).toBeNull();
    screen = answer;
    expect(await transcriptPath(root, root, home, [pane])).toBeNull();
  });
}

it("reads an unlabelled pane whose foreground process herdr reports with a null argv as a pane without Codex", async () => {
  // Given an unlabelled pane whose one foreground process herdr names with `argv: null` (its schema allows it), and
  // whose command line cannot be read either
  unlabelled = true;
  const snapshot = { panes: [{ pane_id: root, cwd: root, agent_status: "unknown" }] } as SessionSnapshot;
  foreground = [{ pid: 2147483647, argv: [] }];
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_recognized_transcript" });
  foreground = [{ pid: 2147483647, argv: null as unknown as string[] }];
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_recognized_transcript" });
});

it("takes no reported thread for an unlabelled pane while another unlabelled Codex pane may have begun it", async () => {
  // Given two unlabelled Codex panes in one folder, and the thread pane B began after both started, which the
  // shared daemon reported on pane A (the pane that started it); pane B has no report, and no screen shows anything
  const other = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc02";
  const otherPath = join(home, "sessions", `rollout-${other}.jsonl`);
  writeFileSync(otherPath, [
    { type: "session_meta", payload: { id: other, cwd: root } },
    { type: "event_msg", payload: { type: "agent_message", message: "Pane B's own conversation, which pane A must never be shown as its own." } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  addThread(other, otherPath, root, 2000);
  unlabelled = true;
  reportedSession = { source: "herdr:codex", agent: "codex", kind: "id", value: other };
  foreground = [{ pid: 900001, argv: ["/usr/bin/codex"] }];
  foregrounds.set("peer", [{ pid: 900002, argv: ["/usr/bin/codex"] }]);
  const start = (pid: number) => pid === 900001 ? 1_000_000 : 1_000_500;
  const spies = [
    spyOn(processStart, "processStartUpperBound").mockImplementation(start),
    spyOn(processStart, "processStartLowerBound").mockImplementation(start),
    spyOn(processStart, "processStartedAt").mockImplementation(start),
  ];
  const pane = (pane_id: string) => ({ pane_id, workspace_id: root, tab_id: root, terminal_id: root, agent_status: "unknown", cwd: root, focused: false, revision: 0 });
  try {
    expect(await transcriptPath(root, root, home, [{ ...pane(root), agent_session: reportedSession }, pane("peer")] as never)).not.toBe(otherPath);
    expect(await codexOpenRollout(root, root, home)).not.toBe(otherPath);
  } finally { for (const spy of spies) spy.mockRestore(); }
});

for (const agentFound of [true, false]) {
  it(`rejects another nested pane's short answers when agent.get ${agentFound ? "succeeds without a session" : "reports agent_not_found"}`, async () => {
    unlabelled = !agentFound;
    agentFolders = { cwd: root };
    kiroForeground();
    using _mac = asOnMac();
    const otherThread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc02";
    const otherCwd = join(root, "elsewhere");
    const otherPath = join(home, "sessions", `rollout-${otherThread}.jsonl`);
    const replies = ["The first fixture is ready for careful inspection.", "The second fixture check is now fully complete."];
    for (const [id, file, cwd, owner] of [[thread, path, root, "Peer A"], [otherThread, otherPath, otherCwd, "Selected B"]] as const) {
      writeFileSync(file, [
        { type: "session_meta", payload: { id, cwd } },
        ...replies.flatMap((message, index) => [
          { type: "event_msg", payload: { type: "user_message", message: `${owner} request ${index}` } },
          { type: "event_msg", payload: { type: "agent_message", message } },
        ]),
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    }
    addThread(otherThread, otherPath, otherCwd, 1);
    screen = "OpenAI Codex (v0.165.0)\n"
      + replies.map((reply, index) => `› Selected B request ${index}\n\n• ${reply}\n\n`).join("") + "› ";
    const snapshot = { panes: [root, "peer-A"].map((pane_id) => ({
      pane_id, workspace_id: root, tab_id: root, terminal_id: pane_id,
      cwd: root, agent_status: "unknown", focused: false, revision: 0,
    })), workspaces: [], tabs: [], agents: [], layouts: [], protocol: 1, version: "test" } satisfies SessionSnapshot;
    using _nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
    await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
  });
}

it("keeps a nested pane's guard when one Kiro probe in the middle cannot prove Codex (live, null, live)", async () => {
  agentFolders = { cwd: root };
  kiroForeground();
  showFixtureReplies();
  const snapshot = unlabelledSnapshot();
  const live = nestedCodex();
  let probes = 0;
  using _nested = spyOn(kiro, "kiroCodexProcess").mockImplementation(async () => ++probes === 2 ? null : live);
  using _mac = asOnMac();
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
});

it("takes no thread herdr reports for a nested pane on the report alone, however fresh it looks", async () => {
  agentFolders = { cwd: root };
  kiroForeground();
  screen = "";
  editThreads("UPDATE threads SET created_at = 1001");
  const snapshot = unlabelledSnapshot();
  using _nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
  using _lower = spyOn(processStart, "processStartLowerBound").mockReturnValue(1_000_000);
  using _upper = spyOn(processStart, "processStartUpperBound").mockReturnValue(1_000_000);
  using _mac = asOnMac();
  for (const kind of ["path", "id"] as const) {
    reportedSession = { source: "herdr:codex", agent: "codex", kind, value: kind === "path" ? path : thread };
    await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  }
});

it("takes no long answer a nested pane only quotes in a prompt or a queued message", async () => {
  agentFolders = { cwd: root };
  kiroForeground();
  const snapshot = unlabelledSnapshot();
  using _nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
  using _mac = asOnMac();
  for (const quoted of [
    `OpenAI Codex (v0.165.0)\n\n› Explain this quoted answer: ${answer}\n\n• Working (2s • esc to interrupt)\n\n› `,
    `OpenAI Codex (v0.165.0)\n\n• Working (2s • esc to interrupt)\n  ↳ Explain this quoted answer: ${answer}\n\n› `,
  ]) {
    screen = quoted;
    await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
  }
  screen = `OpenAI Codex (v0.165.0)\n\n› Explain the selection\n\n• ${answer}\n\n› `;
  expect(await paneTranscript(root, home, snapshot)).toMatchObject({ source: "codex-transcript", path });
});

it("keeps a nested pane's guard when herdr's process facts are missing for agent.get's read", async () => {
  agentFolders = { cwd: root };
  kiroForeground();
  showFixtureReplies();
  const snapshot = unlabelledSnapshot();
  processReads = [foreground, foreground, null];
  using _nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(nestedCodex());
  using _mac = asOnMac();
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
});

it.skipIf(process.platform !== "linux")("reads no conversation from the default store chosen while the pane's Codex was not proven", async () => {
  const own = join(root, "own-store");
  mkdirSync(own, { recursive: true });
  const child = await runningCodex(false, { ...process.env, CODEX_HOME: own });
  using _home = defaultStore(home);
  agentFolders = { cwd: root };
  kiroForeground();
  screen = answer;
  const snapshot = unlabelledSnapshot();
  const live = { pid: child.pid, argv: ["codex"], identity: `10:1,20:1,${child.pid}:1` };
  let probes = 0;
  using nested = spyOn(kiro, "kiroCodexProcess");
  using _mac = asOnMac();
  for (const failed of [(probe: number) => probe === 2, (probe: number) => probe === 2 || probe >= 4]) {
    probes = 0;
    nested.mockImplementation(async () => failed(++probes) ? null : live);
    await expect(paneTranscript(root, undefined, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
  }
});

it("reads no conversation from a fallback store when the Codex proven since cannot say where it writes", async () => {
  // Given the default store holding the conversation the screen shows, and a nested Codex whose
  // environment cannot be read (another user's process, or one gone)
  using _home = defaultStore(home);
  agentFolders = { cwd: root };
  kiroForeground();
  screen = answer;
  const snapshot = unlabelledSnapshot();
  let probes = 0;
  using _nested = spyOn(kiro, "kiroCodexProcess").mockImplementation(async () => ++probes === 2 ? null : nestedCodex());
  using _mac = asOnMac();
  await expect(paneTranscript(root, undefined, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
});

it("takes no long answer the screen shows only as a tool's output", async () => {
  foreground = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  screen = `OpenAI Codex (v0.165.0)\n\n› Show the notes\n\n• Ran cat notes.txt\n  └ ${answer}\n    (2 more lines)\n\n• Working (3s • esc to interrupt)\n\n› `;
  expect(await resolve()).toBeNull();
  screen = `OpenAI Codex (v0.165.0)\n\n› Show the notes\n\n• Ran cat /home/user/projects/a-rather-long/path/to/the/notes/that/wraps\n  /notes.txt\n  └ ${answer}\n\n› `;
  expect(await resolve()).toBeNull();
  screen = `OpenAI Codex (v0.165.0)\n\n› Show the notes\n\n• ${answer}\n\n› `;
  expect(await resolveHow()).toEqual({ path, how: "inferred" });
});

it("does not reuse a nested conversation binding after a process birth changes with the same PIDs", async () => {
  unlabelled = true;
  kiroForeground();
  using _mac = asOnMac();
  const original = nestedCodex();
  using nested = spyOn(kiro, "kiroCodexProcess").mockResolvedValue(original);
  for (const identity of ["10:2,20:1,2147483646:1", "10:1,20:2,2147483646:1", "10:1,20:1,2147483646:2"]) {
    nested.mockResolvedValue(original);
    screen = answer;
    expect(await resolve()).toBe(path);
    screen = "";
    expect(await resolve()).toBe(path);
    expect(await codexOpenRollout(root, root, home)).toBe(path);
    // Resuming an existing thread need not create a newer database row or change the PID.
    nested.mockResolvedValue({ ...original, identity });
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    expect(await resolve()).toBeNull();
    screen = answer;
    expect(await resolve()).toBe(path);
  }
});

it("chooses no native chat when the final Kiro process probe cannot prove Codex", async () => {
  unlabelled = true;
  kiroForeground();
  using _mac = asOnMac();
  screen = answer;
  using _nested = spyOn(kiro, "kiroCodexProcess")
    .mockResolvedValueOnce(nestedCodex())
    .mockResolvedValue(null);
  const snapshot = unlabelledSnapshot();
  await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
});

/**
 * READY comes from the process after its exec: while an exec runs, /proc/<pid>/environ reads empty, and a
 * store read then is cached as none.
 */
async function runningCodex(resume = false, env = process.env): Promise<ReturnType<typeof Bun.spawn>> {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is required for the Codex process fixture");
  const child = Bun.spawn([
    "/bin/bash", "-c", 'exec -a "$1" "$2" -e \'process.stdout.write("READY\\n"); process.stdin.resume()\' "${@:3}"',
    "fixture", join(root, "codex"), node, ...(resume ? ["resume", thread] : []),
  ], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env });
  children.push(child);
  expect(await firstLine(child.stdout)).toBe("READY\n");
  return child;
}

/** As runningCodex, but holding `rollout` open, as a running Codex holds the one it writes. */
async function codexHolding(...rollouts: string[]): Promise<ReturnType<typeof Bun.spawn>> {
  const node = Bun.which("node");
  if (node === null) throw new Error("node is required for the Codex process fixture");
  const child = Bun.spawn([
    "/bin/bash", "-c", 'exec -a "$1" "$2" -e \'globalThis.held = process.argv.slice(1).map(path => require("node:fs").openSync(path, "r")); process.stdout.write("READY\\n"); process.stdin.resume()\' "${@:3}"',
    "fixture", join(root, "codex"), node, ...rollouts,
  ], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: { ...process.env, CODEX_HOME: home } });
  children.push(child);
  expect(await firstLine(child.stdout)).toBe("READY\n");
  return child;
}

it.skipIf(process.platform !== "linux")("reads the native rollout behind a verified local tmux attach client", async () => {
  const child = await codexHolding(path);
  foreground = [{ pid: 2147483647, argv: ["/usr/bin/tmux", "-S", "/synthetic/tmux.sock", "attach-session", "-t", "work"] }];
  using _nested = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: child.pid, argv: ["codex"], identity: `client:1,pane:${child.pid}:1`, argvRead: true, argvState: "local" as const });
  expect(await resolveHow()).toEqual({ path, how: "held" });
  expect(await codexOpenRollout(root, root, home)).toBe(path);
});

it.skipIf(process.platform !== "linux")("refuses to pick one of two rollouts held by the same tmux TUI", async () => {
  const id = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc0b";
  const second = join(home, "sessions", `rollout-${id}.jsonl`);
  writeFileSync(second, JSON.stringify({ type: "session_meta", payload: { id, cwd: root } }) + "\n");
  const child = await codexHolding(path, second);
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  using _proof = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: child.pid, argv: ["codex"],
    argvRead: true, argvState: "local", identity: "stable" });
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

it("resolves Windows codex descendants under shell_pid when foreground_processes only reports the shell", async () => {
  const rows: ProcessRow[] = [
    { pid: 1001, parent: 500, path: "C:\\Program Files\\PowerShell\\pwsh.exe", commandLine: "pwsh.exe -NoExit", started: 100 },
    { pid: 1002, parent: 1001, path: "C:\\Windows\\System32\\conhost.exe", commandLine: "conhost.exe", started: 110 },
    { pid: 1003, parent: 1001, path: "C:\\Program Files\\nodejs\\node.exe", commandLine: "\"C:\\Program Files\\nodejs\\node.exe\" \"C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js\" --no-daemon", started: 120 },
    { pid: 1004, parent: 1003, path: "C:\\npm\\codex.exe", commandLine: "codex.exe", started: 130 },
    { pid: 2001, parent: 500, path: "C:\\Program Files\\PowerShell\\pwsh.exe", commandLine: "pwsh.exe", started: 100 },
    { pid: 2002, parent: 2001, path: "C:\\npm\\codex.exe", commandLine: "codex.exe", started: 120 },
  ];
  const shellOnly = {
    pane_id: "codex-pane",
    shell_pid: 1001,
    foreground_processes: [{ pid: 1001, name: "pwsh.exe", argv: ["pwsh.exe", "-NoExit"] }],
  };
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation(pid => rows.find(row => row.pid === pid)?.started);
  const resolved = await codexProcessesOf("codex-pane", shellOnly, "win32", async () => rows);
  expect(resolved.list.map((entry) => entry.pid)).toEqual([1003, 1004]);
  expect(resolved.key).toBe("1003:120,1004:130");

  let nonWindowsTableCalls = 0;
  expect(await codexProcessesOf("codex-pane", shellOnly, "linux", async () => { nonWindowsTableCalls += 1; return rows; })).toEqual({ list: [], key: "" });
  expect(nonWindowsTableCalls).toBe(0);
});

it("leaves the app servers of the shell's Codex out of its Codex processes", async () => {
  const rows: ProcessRow[] = [
    { pid: 1001, parent: 500, path: "pwsh.exe", commandLine: "pwsh.exe", started: 100 },
    { pid: 1004, parent: 1001, path: "C:\\npm\\codex.exe", commandLine: "C:\\npm\\codex.exe", started: 130 },
    { pid: 1005, parent: 1004, path: "C:\\codex\\bin\\codex.exe", commandLine: "codex.exe app-server --listen unix:// --managed-daemon", started: 140 },
    { pid: 1006, parent: 1004, path: "C:\\codex\\bin\\codex.exe", commandLine: "codex.exe app-server daemon pid-update-loop", started: 141 },
  ];
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation(pid => rows.find(row => row.pid === pid)?.started);
  expect((await windowsShellCodex(1001, async () => rows))?.map((entry) => entry.pid)).toEqual([1004]);
});

it("adds the native Codex an npm launcher runs when herdr names the launcher alone on Windows", async () => {
  const launcher = { pid: 1003, name: "node.exe", argv: ["C:\\nodejs\\node.exe", "C:\\npm/node_modules/@openai/codex/bin/codex.js"] };
  const native = { pid: 1004, parent: 1003, path: "C:\\npm\\codex.exe", commandLine: "C:\\npm\\codex.exe resume x", started: 130 };
  const rows: ProcessRow[] = [
    { pid: 1003, parent: 1001, path: "C:\\nodejs\\node.exe", commandLine: "node.exe codex.js", started: 120 },
    native,
    // a tool of that Codex, and a process from before the launcher took its number, are not its native Codex
    { pid: 1005, parent: 1004, path: "C:\\npm\\codex.exe", commandLine: "codex.exe exec hi", started: 140 },
    { pid: 1006, parent: 1003, path: "C:\\npm\\codex.exe", commandLine: "codex.exe", started: 110 },
  ];
  const info = { pane_id: "codex-pane", shell_pid: 1001, foreground_processes: [launcher] };
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation(pid => rows.find(row => row.pid === pid)?.started);
  const resolved = await codexProcessesOf("codex-pane", info, "win32", async () => rows);
  expect(resolved.list.map((entry) => entry.pid)).toEqual([1003, 1004]);
  expect(resolved.key).toBe("1003:120,1004:130");
  // an unreadable table leaves the launcher, which holds nothing; other platforms are not asked
  expect((await codexProcessesOf("codex-pane", info, "win32", async () => [])).key).toBe("1003");
  expect((await codexProcessesOf("codex-pane", info, "darwin", async () => rows)).key).toBe("1003");
});

it.each([
  ["native child", 1004, false],
  ["rollout holder", null, false],
  ["npm launcher", 1003, false],
  ["shell", 1001, true],
  ["launcher below the shell", 1003, true],
] as const)("refuses a peer's rollout after Windows reuses the %s PID in a cached process tree", async (_name, reused, shellOnly) => {
  const snapshot = labelledSnapshot();
  const pane = snapshot.panes[0]!;
  const dated = join(home, "sessions", "2026", "12", "02");
  mkdirSync(dated, { recursive: true });
  const held = join(dated, `rollout-2026-12-02T22-32-49-${thread}.jsonl`);
  writeFileSync(held, JSON.stringify({ type: "session_meta", payload: { id: thread, cwd: root, source: "cli" } }) + "\n");
  const launcher = { pid: 1003, name: "node.exe", argv: ["node.exe", "codex.js"] };
  const rows = [
    { pid: 1001, parent: 500, path: "pwsh.exe", commandLine: "pwsh.exe", started: 100 },
    { pid: 1003, parent: 1001, path: "node.exe", commandLine: "node.exe codex.js", started: 120 },
    { pid: 1004, parent: 1003, path: "codex.exe", commandLine: "codex.exe", started: 130 },
  ];
  const starts = new Map(rows.map(row => [row.pid, row.started]));
  let holderStart = 130;
  const spies = [
    spyOn(herdr, "agentGet").mockResolvedValue(pane),
    spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: root, shell_pid: 1001, foreground_processes: shellOnly ? [] : [launcher] }),
    spyOn(herdr, "paneRead").mockResolvedValue({ ...pane, text: "", format: "text", source: "recent", truncated: false }),
    spyOn(windows, "tryWindowsProcessTable").mockResolvedValue(rows),
    spyOn(windows, "windowsProcessStarted").mockImplementation(pid => starts.get(pid)),
    spyOn(restartManager, "windowsFileUsersAsync").mockImplementation(async paths => paths.some(file => file.endsWith(held.slice(home.length)) || file.endsWith("state_5.sqlite"))
      ? [{ pid: 1004, started: BigInt(holderStart + 11_644_473_600_000) * 10_000n }] : []),
  ];
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  windows.forgetWindowsProcessTable();
  try {
    expect(await paneTranscript(root, home, snapshot)).toMatchObject({ path: held, codexFile: expect.any(String) });
    expect(await codexDisplayProcess(pane, home)).toMatchObject({ pid: 1004 });
    if (reused === null || reused === 1004) holderStart = 200;
    if (reused !== null) starts.set(reused, 200);
    expect(await resolveHow()).toBeNull();
    await expect(paneTranscript(root, home, snapshot)).rejects.toMatchObject({ message: "no_session_path" });
    if (reused !== null) expect(await codexDisplayProcess(pane, home)).toBeNull();
  } finally {
    windows.forgetWindowsProcessTable();
    Object.defineProperty(process, "platform", { value: platform });
    for (const spy of spies) spy.mockRestore();
  }
});

it.each([
  ["remote launcher, unreadable native arguments", ["--remote", "ws://host"], null],
  ["remote launcher, local child", ["--remote=ws://host"], "codex.exe"],
  ["batch launcher", ["--model", "o3", "exec"], "codex.exe"],
  ["unreadable native arguments", [], null],
  ["remote child", [], "codex.exe --remote ws://host"],
  ["batch child", [], "codex.exe --model o3 exec resume " + thread],
] as const)("rejects a Windows npm launch for local Chat and actions: %s", async (_name, args, commandLine) => {
  const pane = labelledSnapshot().panes[0]!;
  const dated = join(home, "sessions", "2026", "12", "02");
  mkdirSync(dated, { recursive: true });
  writeFileSync(join(dated, `rollout-2026-12-02T22-32-49-${thread}.jsonl`), fs.readFileSync(path));
  const launcher = { pid: 1003, name: "node.exe", argv: ["node.exe", "codex.js", ...args] };
  const rows = [
    { pid: launcher.pid, parent: 1001, path: "node.exe", commandLine: launcher.argv.join(" "), started: 120 },
    { pid: 1004, parent: launcher.pid, path: "codex.exe", commandLine, started: 130 },
  ];
  using _agent = spyOn(herdr, "agentGet").mockResolvedValue(pane);
  using _info = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: root, foreground_processes: [launcher] });
  using _table = spyOn(windows, "tryWindowsProcessTable").mockResolvedValue(rows);
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation(pid => rows.find(row => row.pid === pid)?.started);
  using _users = spyOn(restartManager, "windowsFileUsersAsync").mockResolvedValue([{ pid: 1004, started: 11_644_473_600_130n * 10_000n }]);
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  windows.forgetWindowsProcessTable();
  try {
    expect({ display: await codexDisplayProcess(pane, home), target: await resolveHow() }).toEqual({ display: null, target: null });
  } finally {
    windows.forgetWindowsProcessTable();
    Object.defineProperty(process, "platform", { value: platform });
  }
});

it.each(["display", "history"])("withholds a Windows %s page when the writer PID changes owners across a table refresh", async (mode) => {
  const snapshot = labelledSnapshot();
  const pane = snapshot.panes[0]!;
  pane.pane_id = pane.terminal_id = "t1";
  const held = join(home, "sessions", `rollout-2026-12-02T22-32-49-${thread}.jsonl`);
  writeFileSync(held, fs.readFileSync(path));
  editThreads("UPDATE threads SET rollout_path = ?", held);
  mkdirSync(join(home, "thread-writer-locks"));
  writeFileSync(join(home, "thread-writer-locks", `${thread}.lock`), "");
  writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
  const text = ["› Ask Codex to do anything", "", "  " + thread, "  ← for agents · ? for shortcuts"].join("\n");
  const writer = { pid: 1005, parent: 1, path: "codex.exe", commandLine: "codex.exe app-server", started: 100 };
  const tui = { pid: 1004, name: "codex.exe", argv: ["codex.exe"] };
  using _snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue(snapshot);
  using _info = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: pane.pane_id, foreground_processes: [tui] });
  using _read = spyOn(herdr, "paneRead").mockResolvedValue({ ...pane, text, format: "text", source: "detection", truncated: false });
  using _table = spyOn(windows, "tryWindowsProcessTable").mockImplementation(async () => [{ ...writer }]);
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation(pid => pid === writer.pid ? writer.started : 90);
  using _locks = spyOn(lockedFiles, "windowsLockedFilesAsync").mockResolvedValue([{ name: `${thread}.lock`, changed: 1 }]);
  using _users = spyOn(restartManager, "windowsFileUsersAsync").mockImplementation(async paths => {
    const owner = paths.some(file => file.endsWith("state_5.sqlite")) ? { pid: tui.pid, started: 90 } : writer;
    return [{ pid: owner.pid, started: BigInt(owner.started + 11_644_473_600_000) * 10_000n }];
  });
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  windows.forgetWindowsProcessTable();
  try {
    const read = () => mode === "display" ? codexDisplayPage(pane, {}, home, herdr.herdrSocketPath()) : readCodexHistoryView(pane.pane_id, thread, {}, home);
    expect(await read()).not.toBeNull();
    const original = pages.transcriptPage;
    using _page = spyOn(pages, "transcriptPage").mockImplementationOnce((...args) => {
      const page = original(...args);
      writer.started++;
      windows.forgetWindowsProcessTable();
      return page;
    });
    expect(await read()).toBeNull();
  } finally {
    windows.forgetWindowsProcessTable();
    Object.defineProperty(process, "platform", { value: platform });
  }
});

it("fails closed when the Windows process table cannot be read for codex shell_pid", async () => {
  expect(await windowsShellCodex(1001, async () => [])).toBeNull();
  const shellOnly = {
    pane_id: "codex-pane",
    shell_pid: 1001,
    foreground_processes: [{ pid: 1001, name: "pwsh.exe", argv: ["pwsh.exe"] }],
  };
  expect(await codexProcessesOf("codex-pane", shellOnly, "win32", async () => [])).toEqual({ list: [], key: "" });
});

it.skipIf(process.platform !== "linux")("refuses a singleton from a truncated tmux descriptor scan", async () => {
  const child = await codexHolding(path, ...Array<string>(512).fill("/dev/null"));
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  using _proof = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: child.pid, argv: ["codex"],
    argvRead: true, argvState: "local", identity: "stable" });
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

it.skipIf(process.platform !== "linux")("refuses a held tmux rollout with no file identity in the background reader", async () => {
  const child = await codexHolding(path);
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  using _attachment = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: child.pid, argv: ["codex"],
    argvRead: true, argvState: "local", identity: "stable" });
  const original = fs.statSync;
  using _stat = spyOn(fs, "statSync").mockImplementation(new Proxy(original, {
    apply(target, receiver, args) {
      if (String(args[0]).startsWith(`/proc/${child.pid}/fd/`)) throw new Error("fixture identity unavailable");
      return Reflect.apply(target, receiver, args);
    },
  }));
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

it.skipIf(process.platform === "win32").each([
  ["numbered descriptor", "12", 0, false, true],
  ["truncated lsof output", "12", 1, false, false],
  ["non-descriptor lsof record", "txt", 0, false, false],
  ["replaced inode", "12", 0, true, false],
] as const)("requires a stable, successful numbered lsof descriptor on macOS: %s", async (_name, descriptor, exit, replaced, accepted) => {
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  const attachment = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: 2147483646, argv: ["codex"],
    argvRead: true, argvState: "local", identity: "stable" });
  const original = Bun.spawn;
  const { dev, ino } = statSync(path, { bigint: true });
  let listings = 0;
  const spawned = spyOn(Bun, "spawn").mockImplementation((...args) => {
    if (Array.isArray(args[0]) && args[0][0] === "/usr/sbin/lsof") {
      const inode = replaced && ++listings > 1 ? ino + 1n : ino;
      const listing = `p2147483646\nf${descriptor}\nD${dev}\ni${inode}\nn${path}\n`;
      return original(["/bin/sh", "-c", 'printf "%s" "$1"; exit "$2"', "fixture", listing, String(exit)], { stdout: "pipe", stderr: "ignore" });
    }
    return Reflect.apply(original, Bun, args);
  });
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });
  try { expect(await codexOpenRollout(root, root, home)).toBe(accepted ? path : null); }
  finally {
    Object.defineProperty(process, "platform", { value: platform });
    spawned.mockRestore(); attachment.mockRestore();
  }
});

it.each([
  ["binds a Windows pane to the one rollout the Restart Manager proves its Codex holds, a short answer on screen or none", false],
  ["does not bind a Windows pane whose Codex changed while the rollout was proved", true],
] as const)("%s", async (_name, replaced) => {
  const dated = join(home, "sessions", "2026", "12", "02");
  mkdirSync(dated, { recursive: true });
  const held = join(dated, `rollout-2026-12-02T22-32-49-${thread}.jsonl`);
  writeFileSync(held, `${JSON.stringify({ type: "session_meta", payload: { id: thread, cwd: root, source: "cli" } })}\n`);
  const codex = { pid: 2147483646, argv: ["C:\\Codex\\bin\\codex.exe"] };
  const next = { pid: 2147483645, argv: ["C:\\Codex\\bin\\codex.exe"] };
  let reads = 0;
  // herdr's own answers, which its client reads through a named pipe on Windows
  const spies = [
    spyOn(herdr, "agentGet").mockResolvedValue({ pane_id: root, agent: "codex", cwd: root } as Awaited<ReturnType<typeof herdr.agentGet>>),
    spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: root, foreground_processes: [replaced && reads++ > 0 ? next : codex] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>),
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof herdr.paneRead>>),
    spyOn(restartManager, "windowsFileUsersAsync").mockImplementation(async (paths) => paths.some((file) => file.endsWith(held.slice(home.length))) ? [{ pid: codex.pid, started: 1n }] : []),
  ];
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  try { expect((await resolveHow())?.how === "held").toBe(!replaced); }
  finally {
    Object.defineProperty(process, "platform", { value: platform });
    for (const spy of spies) spy.mockRestore();
  }
});

it.skipIf(process.platform !== "linux")("does not fall back to a foreground Codex when its tmux attachment is ambiguous", async () => {
  const child = await codexHolding(path);
  foreground = [
    { pid: 2147483647, argv: ["tmux", "-S", join(root, "absent.sock"), "attach"] },
    { pid: child.pid, argv: ["codex"] },
  ];
  // No tmux server maps this synthetic attach PID to an actual pane.
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

it.skipIf(process.platform !== "linux")("refuses a direct held rollout beside an unsupported tmux attach command", async () => {
  const child = await codexHolding(path);
  foreground = [
    { pid: 2147483647, argv: ["tmux", "-f", "/dev/null", "attach"] },
    { pid: child.pid, argv: ["codex"] },
  ];
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

it.skipIf(process.platform !== "linux")("reads the exact held tmux rollout despite a zombie foreground peer", async () => {
  const child = await codexHolding(path);
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  const mapping = "2147483647\t/dev/pts/1\t2147483645\t/fixture/tmux.sock\t$2\t@3\t%4\t2147483646\t/dev/pts/2\t0\t0\n";
  const rows = () => tmux.parseTerminalProcesses(`
2147483647 1 2147483647 2147483647 pts/1 S tmux: client
2147483646 2147483645 2147483646 2147483644 pts/2 S /bin/bash
2147483644 2147483646 2147483644 2147483644 pts/2 S /bin/sh
${child.pid} 2147483644 2147483644 2147483644 pts/2 R codex
2147483643 ${child.pid} 2147483644 2147483644 pts/2 Z chrome
`);
  const discover = tmux.tmuxCodexProcess;
  using _nested = spyOn(tmux, "tmuxCodexProcess").mockImplementation((info) =>
    discover(info, "linux", async () => mapping, async () => rows(), (pid) => pid));
  expect(await resolve()).toBe(path);
  expect(await codexOpenRollout(root, root, home)).toBe(path);
});

it.skipIf(process.platform !== "linux")("requires outer shell proof for a held rollout and keeps the nested guard when it fails", async () => {
  const child = await codexHolding(path);
  shellPid = 2147483646;
  foreground = [{ pid: shellPid, argv: ["/bin/sh"] }, { pid: 2147483644, argv: ["/bin/sh"] },
    { pid: 2147483647, argv: ["tmux", "attach"] }];
  const mapping = "2147483647\t/dev/pts/1\t2147483645\t/fixture/tmux.sock\t$2\t@3\t%4\t2147483642\t/dev/pts/2\t0\t0\n";
  const rows = () => tmux.parseTerminalProcesses(`
2147483646 1 2147483646 2147483646 pts/1 S /bin/sh
2147483644 2147483646 2147483646 2147483646 pts/1 S /bin/sh
2147483647 2147483644 2147483646 2147483646 pts/1 S tmux: client
2147483642 2147483645 2147483642 ${child.pid} pts/2 S /bin/bash
${child.pid} 2147483642 ${child.pid} ${child.pid} pts/2 S codex
`);
  const discover = tmux.tmuxCodexProcess;
  using _nested = spyOn(tmux, "tmuxCodexProcess").mockImplementation((info) =>
    discover(info, "linux", async () => mapping, async () => rows(), (pid) => pid));
  expect(await resolve()).toBe(path);
  expect(await codexOpenRollout(root, root, home)).toBe(path);
  shellPid = 2147483641;
  reportedSession = { source: "fixture", agent: "codex", kind: "native", value: thread };
  screen = answer;
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

describe.skipIf(process.platform !== "linux")("tmux attachment continuity", () => {
  it("drops the local tmux rollout replaced during an otherwise unchanged attachment recheck", async () => {
    const child = await codexHolding(path);
    foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
    const attachment = { pid: child.pid, argv: ["codex"], argvRead: true, argvState: "local" as const, identity: "stable" };
    using _proof = spyOn(tmux, "tmuxCodexProcess").mockResolvedValueOnce(attachment).mockImplementation(async () => {
      const replacement = join(root, "replacement.jsonl");
      writeFileSync(replacement, fs.readFileSync(path));
      fs.renameSync(replacement, path);
      return attachment;
    });
    expect(await resolve()).toBeNull();
  });

  it.each(["chat", "background"])("revalidates interpreter argv after the held FD lookup for %s", async (reader) => {
    const child = await codexHolding(path);
    foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
    const mapping = "2147483647\t/dev/pts/1\t2147483645\t/fixture/tmux.sock\t$2\t@3\t%4\t2147483646\t/dev/pts/2\t0\t0\n";
    const rows = tmux.parseTerminalProcesses(`
2147483647 1 2147483647 2147483647 pts/1 S tmux: client
2147483646 2147483645 2147483646 ${child.pid} pts/2 S /bin/bash
${child.pid} 2147483646 ${child.pid} ${child.pid} pts/2 S node
`);
    const discover = tmux.tmuxCodexProcess;
    let generation = 0;
    using nested = spyOn(tmux, "tmuxCodexProcess").mockImplementation((info) => {
      const argument = String(++generation);
      return discover(info, "linux", async () => mapping, async () => rows, (pid) => pid,
        () => ["node", "codex.js", argument]);
    });
    expect(await (reader === "chat" ? resolve() : codexOpenRollout(root, root, home))).toBeNull();
    expect(nested).toHaveBeenCalledTimes(2);
  });

  it.each(["chat", "background"])("refuses a rejected final identity read for %s without rejecting the lookup", async (reader) => {
    const child = await codexHolding(path);
    foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
    using _nested = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: child.pid, argv: ["codex"], identity: "stable-fixture", argvRead: true, argvState: "local" as const });
    failedReads.add(reader === "chat" ? 2 : 3);
    await expect(reader === "chat" ? resolve() : codexOpenRollout(root, root, home)).resolves.toBeNull();
  });

  it.each(["missing", "switched", "reused"])("refuses a tmux binding that is %s after reading its held rollout", async (change) => {
    const child = await codexHolding(path);
    foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
    const first = { pid: child.pid, argv: ["codex"], identity: "client:1,pane:1", argvRead: true, argvState: "local" as const };
    const next = change === "missing" ? null : { ...first, ...(change === "switched" ? { pid: 2147483646 } : {}), identity: "client:1,pane:2" };
    using _nested = spyOn(tmux, "tmuxCodexProcess").mockResolvedValueOnce(first).mockResolvedValue(next);
    expect(await resolve()).toBeNull();
  });
});


it.skipIf(process.platform === "win32")("records the exact identity of the rollout its Codex holds open, for the file it returns (#3402)", async () => {
  const child = await codexHolding(path);
  // macOS has no /proc to read argv from: herdr's foreground metadata carries it there
  foreground = [{ pid: child.pid, name: "codex", argv: [join(root, "codex")] }];
  const proofs = new Map<string, string>();
  expect(await codexTranscriptPath(root, root, home, [{
    pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
    agent: "codex", agent_status: "working", cwd: root, focused: false, revision: 0,
  }], false, false, proofs)).toEqual({ path, how: "held" });
  const proven = statSync(path, { bigint: true });
  expect(proofs.get(path)).toBe(`${proven.dev}:${proven.ino}`);
});

it.skipIf(process.platform === "win32")("does not read a rollout renamed over the one its Codex was proven to hold, from resolver to outcome (#3402)", async () => {
  const child = await codexHolding(path);
  foreground = [{ pid: child.pid, name: "codex", argv: [join(root, "codex")] }];
  const foreign = join(root, "foreign.jsonl");
  writeFileSync(foreign, JSON.stringify({ type: "session_meta", payload: { id: "foreign", cwd: root } }) + "\n");
  // the real resolver proves the held rollout; another file is renamed over it before the outcome read's stat
  expect(await transcriptPaths.readCommandTranscript(root)).not.toBeNull();
  const resolver = codexModule.codexTranscriptPath;
  let swapped = false;
  using _swap = spyOn(codexModule, "codexTranscriptPath").mockImplementation(async (...args: Parameters<typeof resolver>) => {
    const chosen = await resolver(...args);
    if (chosen?.path === path) { fs.renameSync(foreign, path); swapped = true; }
    return chosen;
  });
  expect(await transcriptPaths.readCommandTranscript(root)).toBeNull();
  expect(swapped).toBe(true);
});

it.skipIf(process.platform !== "linux")("selects the resumed rollout when Linux foreground metadata omits argv", async () => {
  const child = await runningCodex(true);
  foreground = [{ pid: child.pid, name: "codex" }];
  expect(await resolve()).toBe(path);
});

// a screen match proves no file (the maintainer's decision): the outcome read keeps the exact stat for it
it("records no proof for the rollout its screen matched (#3402)", async () => {
  foreground = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  screen = `• ${answer}`;
  const proofs = new Map<string, string>();
  expect(await transcriptPath(root, root, home, [{
    pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
    agent: "codex", agent_status: "working", cwd: root, focused: false, revision: 0,
  }], false, false, proofs)).toBe(path);
  expect(proofs.has(path)).toBe(false);
});

it("binds a conversation with a spaced local file link and keeps it when its screen no longer tells", async () => {
  foreground = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  const linked = `${answer} [Daily report](</home/user/My Project/Daily notes/report.md>)`;
  writeFileSync(path, [
    { type: "session_meta", payload: { id: thread, cwd: root } },
    { type: "event_msg", payload: { type: "agent_message", message: linked } },
  ].map((entry) => JSON.stringify(entry)).join("\n"));
  screen = `• ${answer} Daily report (Daily notes/report.md)`;
  expect(await resolve()).toBe(path);
  screen = "";
  expect(await resolve()).toBe(path);
});

it.skipIf(process.platform !== "linux")("keeps a screen binding with recovered argv only until the same process exits", async () => {
  const child = await runningCodex();
  foreground = [{ pid: child.pid, name: "codex" }];
  screen = answer;
  expect(await resolve()).toBe(path);
  screen = "";
  expect(await resolve()).toBe(path);
  child.kill();
  await child.exited;
  expect(await resolve()).toBeNull();
});

it("finds the threads of a Windows cwd that Codex stored with the \\\\?\\ prefix (#518)", async () => {
  const cwd = "D:\\work\\app";
  foreground = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  editThreads("UPDATE threads SET cwd = ?", `\\\\?\\${cwd}`);
  screen = answer;
  expect(await transcriptPath(root, cwd, home, [{
    pane_id: root, workspace_id: root, tab_id: root, terminal_id: root,
    agent: "codex", agent_status: "working", cwd, focused: false, revision: 0,
  }])).toBe(path);
});

it("gives a background reader the chat's binding only while no newer thread may have replaced it, and binds nothing itself", async () => {
  foreground = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  expect(await codexOpenRollout(root, root, home)).toBeNull();
  screen = answer;
  expect(await codexOpenRollout(root, root, home)).toBeNull();
  expect(await resolve()).toBe(path);
  screen = "";
  expect(await codexOpenRollout(root, root, home)).toBe(path);
  const db = new Database(join(home, "state_5.sqlite"));
  const now = Math.floor(Date.now() / 1000);
  db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, ?, ?, 'cli')").run(
    "01a0c7a1-56d9-7e20-9f08-f7a2d973bc02", join(home, "sessions", "missing.jsonl"), root, now, now,
  );
  db.close();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

/** A thread of another folder, as `codex resume` (the picker) can open from this one (#896). */
const other = "01a16b22-7e1f-7072-8897-d5e46a0d5f1f";
const otherAnswer = "An answer of the other folder's conversation, which this pane resumed through the picker.";
function otherFolderThread(messages: { type: string; message: string }[] = [{ type: "agent_message", message: otherAnswer }]): string {
  const elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  const rollout = join(home, "sessions", `rollout-${other}.jsonl`);
  writeFileSync(rollout, [
    { type: "session_meta", payload: { id: other, cwd: elsewhere } },
    ...messages.map((payload) => ({ type: "event_msg", payload })),
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  addThread(other, rollout, elsewhere, 2);
  return rollout;
}

async function foregroundTui(readable = false): Promise<void> {
  const child = Bun.spawn(["python3", "-c", [
    "import ctypes, fcntl, sys",
    "db = open(sys.argv[1])",
    "fcntl.lockf(db, fcntl.LOCK_SH, 510, 1073741826)",
    ...(readable ? [] : ["assert ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) == 0"]),
    "print('READY', flush=True)",
    "sys.stdin.read()",
  ].join("\n"), join(home, "state_5.sqlite")], { env: { ...process.env, CODEX_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  children.push(child);
  expect(await firstLine(child.stdout)).toBe("READY\n");
  shellPid = child.pid;
  foreground = [{ pid: child.pid, argv: ["codex"] }];
}

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0).each(["unloaded", "identical", "distinct"])(
  "checks a hidden Codex against the threads loaded outside the terminal folder: %s", async scenario => {
    const request = { type: "user_message", message: "Which conversation is this?" };
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: request },
      { type: "event_msg", payload: { type: "item_completed", turn_id: "a", item: { type: "UserMessage", content: [{ type: "input_text", text: request.message }] } } },
      { type: "event_msg", payload: { type: "agent_message", message: answer } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: "a", last_agent_message: answer } },
    ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
    otherFolderThread([request, { type: "agent_message", message: scenario === "distinct" ? otherAnswer : answer }]);
    await loaded(...(scenario === "unloaded" ? [other] : [thread, other]));
    await foregroundTui();
    screen = `› ${request.message}\n\n• ${answer}\n\n  Worked for <1s • 22:10\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · /work\n  ← for agents · ? for shortcuts`;
    const before = process.env["CODEX_HOME"];
    process.env["CODEX_HOME"] = home;
    try {
      const found = await transcriptPath(root, root, home, undefined, false, true);
      if (scenario === "distinct") expect(found).toBe(path);
      else expect(found).toBeNull();
    } finally {
      if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
    }
  },
);

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0).each([
  "streaming", "readable streaming", "before POST", "while opening", "menu replaced", "skip after Down", "next question",
])(
  "keeps Codex history and queue input on the current question: %s", async scenario => {
    const streaming = scenario.endsWith("streaming");
    const cleanup = scenario === "next question";
    const prompts = ["Describe orchard A", "Describe orchard B", "Describe orchard C"];
    const answers = [answer, otherAnswer, "A separate field sample shows how the valley's fruit trees respond to heavy rain in late summer."];
    const ask = (id: string, title: string) => ({ type: "response_item", payload: { type: "function_call", name: "request_user_input_async",
      call_id: id, arguments: JSON.stringify({ questions: [{ title, options: ["train", "test"] }] }) } });
    const ids = scenario === "readable streaming" ? [thread, other, "01a16b22-7e1f-7072-8897-d5e46a0d5f2f"]
      : streaming || scenario === "before POST" || scenario === "while opening" ? [thread, other] : [thread];
    const db = new Database(join(home, "state_5.sqlite"));
    for (const [i, id] of ids.entries()) {
      const file = join(home, "sessions", `rollout-${id}.jsonl`);
      if (i > 0) db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli')").run(id, file, root);
      const rows: unknown[] = [
        { type: "session_meta", payload: { id, source: "cli", cwd: root } },
        { type: "event_msg", payload: { type: "task_started", turn_id: id } },
        said("user_message", prompts[i]!),
      ];
      if (!streaming || i !== 1) rows.push(said("agent_message", answers[i]!));
      if (!streaming) rows.push(ask("same", "Which split?"));
      else if (i !== 1) rows.push({ type: "event_msg", payload: { type: "task_complete", turn_id: id, last_agent_message: answers[i] } });
      if (cleanup) rows.push(ask("follow", "Which metric?"));
      writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    }
    db.close();
    await loaded(...ids);
    await foregroundTui(scenario === "readable streaming");
    const before = process.env["CODEX_HOME"];
    process.env["CODEX_HOME"] = home;
    try {
      if (streaming) {
        screen = `› ${prompts[1]}\n\n• ${answer}\n\n• Working (5s • esc to interrupt)\n\n› Ask Codex to do anything\n  gpt-5.4 default · /work\n`;
        await expect(paneTranscript(root)).rejects.toMatchObject({ message: "no_session_path" });
        await expect(paneConversation(root)).rejects.toMatchObject({ message: "no_session_path" });
        return;
      }
      const frame = (i: number) => `› ${prompts[i]}\n\n• ${answers[i]}\n`;
      const collapsed = "• WAITING\n• Queued follow-up inputs\n  ? 1 question · 8s\n    alt+↑ to answer\n› Ask Codex to do anything\n  GPT-6-Sol xhigh · ~/lab · Context 97% left\n";
      const opened = "• Queued follow-up inputs\n  Which split?\n  › 1. train\n    2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n";
      const next = opened.replace("Which split?", "Which metric?");
      const keys: string[] = [];
      onKeys = key => {
        keys.push(key);
        if (key === "alt+up") screen = frame(scenario === "while opening" ? 1 : 0)
          + (cleanup ? opened.replace("  Which split?", "  1 of 2\n  Which split?") : opened);
        if (key === "down") screen = frame(0) + opened.replace("› 1.", "  1.").replace("  2.", "› 2.");
        if (key === "enter" && cleanup) {
          const questionItemId = JSON.stringify(["request_user_input_async", "same", 0]);
          const text = `<send_user_message_question_reply>${JSON.stringify([{ questionItemId }])}</send_user_message_question_reply>`;
          appendFileSync(path, JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } }) + "\n");
          screen = frame(0) + next;
        } else if (key === "enter") screen = "› Ask Codex to do anything\n";
        if (key === "alt+down") screen = frame(0) + collapsed;
      };
      const url = new URL("http://localhost/api/pane/prompt");
      url.searchParams.set("pane_id", root);
      const card = async () => {
        const reply = await handlePromptRequest(new Request(url), url);
        const { prompt } = await reply!.json() as { prompt: { id: string; question: string } };
        expect(prompt?.question).toBe("Which split?");
        return prompt;
      };
      screen = frame(0) + (cleanup ? collapsed.replace("1 question", "2 questions") : collapsed);
      const first = await card();
      if (scenario === "before POST") {
        screen = frame(1) + collapsed;
        expect((await card()).id).not.toBe(first.id);
      }
      const post = new URL("/api/pane/prompt/answer", url);
      const move = scenario === "skip after Down";
      const body = JSON.stringify({ pane_id: root, prompt_id: first.id, option_index: move ? 1 : 0 });
      let replaced = false;
      const beforeKey = async () => {
        if (scenario !== "menu replaced" && !(move && keys.includes("down"))) return;
        onProcessRead = () => {
          onProcessRead = undefined;
          replaced = true;
          if (move) {
            appendFileSync(path, JSON.stringify(ask("next", "Which metric?")) + "\n");
            screen = frame(0) + next;
          } else screen = frame(0) + collapsed.replace("Ask Codex to do anything", "unfinished personal draft");
        };
      };
      const reply = await handlePromptRequest(new Request(post, { method: "POST", body }), post, { beforeKey });
      if (scenario === "menu replaced" || move) expect(replaced).toBe(true);
      if (cleanup) {
        expect(reply?.status).toBe(200);
        expect(keys).toEqual(["alt+up", "enter", "alt+down"]);
      } else {
        expect(reply?.status).toBe(409);
        expect(keys).toEqual(scenario === "before POST" ? [] : move ? ["alt+up", "down"] : ["alt+up"]);
      }
    } finally {
      if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before;
    }
  },
);

/** The title Codex 0.163.0 sets with its thread-id item: the id shortened to 29 characters. */
const shortened = `Use the other folder | elsewhere | ${other.slice(0, 29)}...`;
const picker = [{ pid: 2147483647, argv: ["codex", "resume", "--all"] }];

it("cleans title text as Codex 0.163.0 does (tui/src/terminal_title.rs, its own test cases)", () => {
  expect(asCodexTitle("  Project\t|\nWorking\x1b\x07\u009D\u009C |  Thread  ")).toBe("Project | Working | Thread");
  expect(asCodexTitle("Pro\u202Ej\u2066e\u200Fc\u061Ct\u200B \uFEFFT\u2060itle")).toBe("Project Title");
  const mixed = " \u25cf \u2807 | \u011b[31m thread \u202e\x07| \u65e5\u672c\u8a9e \u0107af\u00e9  ";
  expect(asCodexTitle(mixed, true)).toBe("* | | ?[31m thread | ??? ?af?");
  expect(asCodexTitle(mixed)).toBe("\u25cf \u2807 | \u011b[31m thread | \u65e5\u672c\u8a9e \u0107af\u00e9");
  expect(asCodexTitle("\u65e5\u672c\u8a9e", true)).toBe("???");
  expect(asCodexTitle("\x07\x1b\u202E\uFEFF", true)).toBe("");
});

describe("the thread id a Codex pane's terminal title shows, from another folder (#896)", () => {
  it("is matched on screen like the pane's own threads, and the match then serves a background reader", async () => {
    const rollout = otherFolderThread();
    foreground = picker;
    title = shortened;
    screen = otherAnswer;
    expect(await resolve()).toBe(rollout);
    expect(await codexOpenRollout(root, root, home)).toBe(rollout);
  });

  it("is never taken on the title alone: a name that only looks like the id leaves the screen to decide", async () => {
    otherFolderThread();
    foreground = picker;
    title = `Working | ${other}`;
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    screen = answer;
    expect(await resolve()).toBe(path);
  });

  it("follows the title's thread over the one the command line resumed, as after /new", async () => {
    const rollout = otherFolderThread();
    foreground = [{ pid: 2147483647, argv: ["codex", "resume", thread] }];
    title = `\u280b ${other} | elsewhere`;
    screen = otherAnswer;
    expect(await resolve()).toBe(rollout);
  });

  const later = (from: number, count: number) => `\n${Array.from({ length: count }, (_, index) => [
    { type: "user_message", message: `Question ${from + index}` },
    { type: "agent_message", message: `Later answer number ${from + index} of this folder's own conversation.` },
  ].map((payload) => JSON.stringify({ type: "event_msg", payload })).join("\n")).join("\n")}`;

  it("takes no answer this folder's conversation gave too, however long ago", async () => {
    otherFolderThread([{ type: "agent_message", message: answer }]);
    foreground = picker;
    title = `Working | ${other}`;
    screen = answer;
    expect(await resolve()).toBeNull();
    for (const [from, count] of [[0, 8], [8, 60]] as const) {
      appendFileSync(path, later(from, count));
      expect(await resolve()).toBeNull();
      expect(await codexOpenRollout(root, root, home)).toBeNull();
    }
  });

  it("takes no id that a folder or a thread's name could have put in the title (R1)", async () => {
    otherFolderThread([{ type: "agent_message", message: answer }]);
    const named = join(root, `project-${other}`);
    mkdirSync(named, { recursive: true });
    const actual = "01a16b22-7e1f-7072-8897-cccccccccccc";
    const rollout = join(home, "sessions", `rollout-${actual}.jsonl`);
    writeFileSync(rollout, [
      { type: "session_meta", payload: { id: actual, cwd: named } },
      { type: "event_msg", payload: { type: "agent_message", message: answer } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    addThread(actual, rollout, named, 2);
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "agent_message", message: "This folder's own conversation answered something else entirely, long enough to count." } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    foreground = picker;
    screen = answer;
    title = `Ask about the project | ${other}`;
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  });

  it("compares names as Codex writes them into the title, without the characters it drops (R2)", async () => {
    // C's name (then its folder) is B's id with invisible characters Codex strips from its title
    otherFolderThread([{ type: "agent_message", message: answer }]);
    const actual = "01a16b22-7e1f-7072-8897-cccccccccccc";
    const folder = join(root, "project");
    mkdirSync(folder, { recursive: true });
    const rollout = join(home, "sessions", `rollout-${actual}.jsonl`);
    writeFileSync(rollout, [
      { type: "session_meta", payload: { id: actual, cwd: folder } },
      { type: "event_msg", payload: { type: "agent_message", message: answer } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const db = new Database(join(home, "state_5.sqlite"));
    db.exec("ALTER TABLE threads ADD COLUMN name TEXT");
    db.query("INSERT INTO threads (id, rollout_path, cwd, archived, agent_role, created_at, updated_at, source) VALUES (?, ?, ?, 0, NULL, 2, 2, 'cli')")
      .run(actual, rollout, folder);
    db.close();
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "agent_message", message: "This folder's own conversation answered something else entirely, long enough to count." } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    foreground = picker;
    screen = answer;
    title = `${other} | project`;
    const found: [string, string | null, string | null][] = [];
    for (const name of [
      `${other.slice(0, 8)}\u200b${other.slice(8, 20)}\u2061\ufeff${other.slice(20)}`,
      // a NUL, which SQLite's text functions stop at
      `${other.slice(0, 8)}\u0000${other.slice(8)}`,
      // what Codex writes as "-" under GNU Screen (STY)
      `${other.slice(0, 8)}\u2839${other.slice(9, 13)}\u2826${other.slice(14)}`,
      // a space Codex drops when the name reaches its 240-character title cap
      `${other.slice(0, 35)} ${other.slice(35)}`,
    ]) {
      editThreads("UPDATE threads SET name = ? WHERE id = ?", name, actual);
      found.push([JSON.stringify(name), await resolve(), await codexOpenRollout(root, root, home)]);
    }
    expect(found.filter(([, chat, reader]) => chat !== null || reader !== null).map(([name]) => name)).toEqual([]);
  });

  it("compares the pane's folders as Codex writes them into the title too (R2)", async () => {
    otherFolderThread();
    foreground = picker;
    screen = otherAnswer;
    title = `Working | ${other}`;
    agentFolders = { cwd: join(root, `${other.slice(0, 13)}\u00ad${other.slice(13)}`), foreground_cwd: root };
    expect(await resolve()).toBeNull();
  });

  it("counts an answer another conversation split into parts as given there too", async () => {
    otherFolderThread([{ type: "agent_message", message: answer }]);
    const half = answer.indexOf(" ", answer.length / 2);
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "agent_message", message: answer.slice(0, half) } },
      { type: "event_msg", payload: { type: "agent_message", message: answer.slice(half) } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    foreground = picker;
    title = shortened;
    screen = answer;
    expect(await resolve()).toBeNull();
  });

  it("drops a binding the title made once the title names another thread", async () => {
    const rollout = otherFolderThread();
    foreground = picker;
    title = shortened;
    screen = otherAnswer;
    expect(await resolve()).toBe(rollout);
    const next = "01a16b22-7e1f-7072-8897-eeeeeeeeeeee";
    const nextRollout = join(home, "sessions", `rollout-${next}.jsonl`);
    writeFileSync(nextRollout, `${JSON.stringify({ type: "session_meta", payload: { id: next, cwd: join(root, "elsewhere") } })}\n`);
    addThread(next, nextRollout, join(root, "elsewhere"), 3);
    title = `Another one | elsewhere | ${next.slice(0, 29)}...`;
    screen = "";
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    expect(await resolve()).toBeNull();
    title = shortened;
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  });

  it("offers nothing from another folder without the id in the title, without a Codex process, or for an id the store does not hold", async () => {
    otherFolderThread();
    screen = otherAnswer;
    foreground = picker;
    title = "Use the other folder | elsewhere";
    expect(await resolve()).toBeNull();
    title = shortened;
    foreground = [{ pid: 2147483647, argv: ["bash"] }];
    expect(await resolve()).toBeNull();
    foreground = [];
    expect(await resolve()).toBeNull();
    foreground = picker;
    title = "Use the other folder | elsewhere | 01a16b22-7e1f-7072-8897-ffffffffffff";
    expect(await resolve()).toBeNull();
    for (const named of [`Use the other folder | proj-${other}`, `Use the other folder | ${other.slice(0, 30)}...`, `${other} | ${other.slice(0, 29)}...`]) {
      title = named;
      expect(await resolve()).toBeNull();
    }
  });

  it("offers no thread for a shortened id two unarchived threads start with, and the one left once the other is archived", async () => {
    const rollout = otherFolderThread();
    const twin = `${other.slice(0, 29)}fffffff`;
    addThread(twin, join(home, "sessions", `rollout-${twin}.jsonl`), join(root, "elsewhere"), 2);
    foreground = picker;
    title = shortened;
    screen = otherAnswer;
    expect(await resolve()).toBeNull();
    editThreads("UPDATE threads SET archived = 1 WHERE id = ?", twin);
    expect(await resolve()).toBe(rollout);
  });
});

/**
 * Codex's writer locks, as the app-server daemon holds them while threads are loaded
 * (codex-rs rollout/src/writer_lock.rs): one process with each `thread-writer-locks/<id>.lock` open and
 * an exclusive flock on it, through Python's fcntl.flock (flock(2) on Linux and macOS alike).
 */
async function loaded(...ids: string[]): Promise<ReturnType<typeof Bun.spawn>> {
  return holding(ids, "readable");
}

/** As loaded, by a process whose open files no other process may list (not dumpable), as another user's. */
const loadedUnreadably = (...ids: string[]) => holding(ids, "unreadable");

/**
 * A `codex exec` run holds its thread's lock in its own process. Python execs into cat rather than
 * staying Python: on macOS Python re-executes itself under another name.
 */
async function loadedByExec(id: string): Promise<ReturnType<typeof Bun.spawn>> {
  const folder = join(home, "thread-writer-locks");
  mkdirSync(folder, { recursive: true });
  const bin = mkdtempSync(join(root, "exec-run-"));
  writeFileSync(join(bin, "exec"), "");
  const child = Bun.spawn(["python3", "-c", [
    "import fcntl, os, sys",
    "lock = os.open(sys.argv[1], os.O_WRONLY | os.O_APPEND | os.O_CREAT)",
    "fcntl.flock(lock, fcntl.LOCK_EX)",
    "os.set_inheritable(lock, True)",
    "os.execv('/bin/cat', [os.path.join(sys.argv[2], 'codex'), 'exec', '-'])",
  ].join("\n"), join(folder, `${id}.lock`), bin], { cwd: bin, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  children.push(child);
  await child.stdin.write("READY\n");
  await child.stdin.flush();
  expect(await firstLine(child.stdout)).toBe("READY\n");
  return child;
}

async function holding(ids: string[], kind: "readable" | "unreadable"): Promise<ReturnType<typeof Bun.spawn>> {
  const folder = join(home, "thread-writer-locks");
  mkdirSync(folder, { recursive: true });
  const child = Bun.spawn(["python3", "-c", [
    "import ctypes, fcntl, sys",
    "files = [open(path, 'a+') for path in sys.argv[2:]]",
    "for file in files: fcntl.flock(file, fcntl.LOCK_EX)",
    // PR_SET_DUMPABLE 0: /proc/<pid>/fd then answers EACCES to anyone but root
    "if sys.argv[1] == 'unreadable': ctypes.CDLL(None).prctl(4, 0, 0, 0, 0)",
    "print('READY', flush=True)",
    "sys.stdin.read()",
  ].join("\n"), kind, ...ids.map((id) => join(folder, `${id}.lock`))], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  children.push(child);
  expect(await firstLine(child.stdout)).toBe("READY\n");
  return child;
}

/**
 * A Codex TUI on `--remote unix://<socket>` beside the app server its launcher started (apps/host/approvals/codex.ts):
 * the listener can be its child, sibling, or an independent server. Its command line names `listen`, it binds `bound`, has `held`
 * open, and write-flocks `locked`. The fixture is ready only after it accepts the TUI's connection. Until the test ends,
 * the `ss` first on the PATH names the TUI as that connection's peer, as `ss` does on a kernel that answers unix_diag:
 * one built without it (CONFIG_UNIX_DIAG unset) names no peer, so the real one only proves the pair there.
 */
async function besideOwnServer(socket: string, listen: string, held: string[], locked: string[], options: {
  readonly bound?: string;
  readonly child?: boolean;
  readonly externalResume?: string;
  /** a second client is connected and accepted too */
  readonly second?: boolean;
  /** the TUI closes its connection once the server accepted it, and holds no other unix stream */
  readonly dropped?: boolean;
} = {}): Promise<number> {
  const bin = mkdtempSync(join(root, "launch-"));
  const child = Bun.spawn(["python3", "-c", [
    "import fcntl, json, os, signal, socket, sys",
    "codex, listen, held, locked, path, child, second, dropped = sys.argv[1], sys.argv[2], json.loads(sys.argv[3]), json.loads(sys.argv[4]), sys.argv[5][len('unix://'):], sys.argv[6] == 'child', sys.argv[7] == 'second', sys.argv[8] == 'dropped'",
    "tcp = listen.startswith('ws://')",
    "host = '::1' if listen.startswith('ws://[::1]') else '127.0.0.1'",
    "family = (socket.AF_INET6 if host == '::1' else socket.AF_INET) if tcp else socket.AF_UNIX",
    "up, listening = os.pipe()",
    "ready, accepted = os.pipe()",
    "inodes, told = os.pipe()",
    "def start_server():",
    "  if os.fork() != 0: return",
    "  if sys.argv[6] == 'external' and os.fork() != 0: os.wait(); os._exit(0)",
    "  for path in held:",
    "    fd = os.open(path, os.O_RDWR | os.O_APPEND | os.O_CREAT)",
    "    if path in locked: fcntl.flock(fd, fcntl.LOCK_EX)",
    "    os.set_inheritable(fd, True)",
    "  bound = sys.argv[5][len('unix://'):]",
    "  if not tcp: os.makedirs(os.path.dirname(bound), exist_ok=True)",
    "  server_socket = socket.socket(family)",
    "  server_socket.bind((host, 0) if tcp else bound)",
    "  port = server_socket.getsockname()[1] if tcp else 0",
    "  endpoint = listen[:-1] + str(port) if tcp else listen",
    "  server_socket.listen()",
    "  os.write(listening, str(port).encode())",
    "  client, _ = server_socket.accept()",
    "  os.write(told, b's %d\\n' % os.fstat(client.fileno()).st_ino)",
    "  extra = server_socket.accept()[0] if second else None",
    "  if extra: os.set_inheritable(extra.fileno(), True)",
    "  os.set_inheritable(server_socket.fileno(), True)",
    "  os.set_inheritable(client.fileno(), True)",
    "  os.set_inheritable(accepted, True)",
    "  os.execv(sys.executable, [codex, '-c', f'import os,signal; os.write({accepted}, (str(os.getpid()) + \" {port}\").encode()); signal.pause()', 'app-server', '--listen', endpoint])",
    "if not child: start_server()",
    "tui = os.fork()",
    "if tui == 0:",
    "  if child: start_server()",
    "  port = int(os.read(up, 16))",
    "  endpoint = (host, port) if port else path",
    "  connection = socket.socket(family)",
    "  connection.connect(endpoint)",
    "  os.write(told, b'c %d\\n' % os.fstat(connection.fileno()).st_ino)",
    "  if second: other = socket.socket(connection.family); other.connect(endpoint)",
    // its stdio, inherited from this fixture, are connected unix streams too (as Bun spawns): a TUI's are its pty
    "  if dropped:",
    "    connection.close()",
    "    for fd in (0, 1, 2): os.dup2(os.open(os.devnull, os.O_RDWR), fd)",
    "  signal.pause()",
    "  os._exit(0)",
    "server, port = map(int, os.read(ready, 32).split())",
    "said = b''",
    "while said.count(b'\\n') < 2: said += os.read(inodes, 64)",
    "ends = dict(line.split(b' ') for line in said.split(b'\\n') if line)",
    "def stop(*_):",
    "  for pid in (tui, server): os.kill(pid, signal.SIGKILL)",
    "  os._exit(0)",
    "signal.signal(signal.SIGTERM, stop)",
    "print(tui, int(ends[b's']), int(ends[b'c']), port, flush=True)",
    "sys.stdin.read()",
    "stop()",
  ].join("\n"), join(bin, "codex"), listen, JSON.stringify(held), JSON.stringify(locked), options.bound ?? listen, options.child ? "child" : options.externalResume ? "external" : "sibling", options.second ? "second" : "one", options.dropped ? "dropped" : "kept"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  children.push(child);
  const [tui = 0, accepted, peer, port] = (await firstLine(child.stdout)).trim().split(" ").map(Number);
  writeFileSync(join(bin, "ss"), `#!/bin/sh\n'${Bun.which("ss")}' "$@" | awk '$1 == "u_str" && $(NF-2) == ${accepted} && $NF == 0 { $NF = ${peer} } { print }'\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${process.env.PATH}`;
  const argv = [join(bin, "codex"), "--remote", port ? listen.slice(0, -1) + port : `unix://${socket}`];
  if (options.externalResume) argv.push("resume", options.externalResume);
  foreground = [{ pid: tui, name: "codex", argv }];
  return tui;
}

describe("a Codex TUI on the app server its own launcher started (codex --remote)", () => {
  const served = "01a21926-fab0-7380-8781-a54f0544e7a5";
  const other = "01a21931-27d9-7fe2-a119-2c0d822e4809";
  const shown = "The screen still shows this detailed explanation from the earlier conversation, before the user started a new thread.";
  const launchIt = (name: string, test: () => Promise<void>) => it.skipIf(process.platform !== "linux")(name, test, 20_000);
  let socket: string;
  let rollout: string;
  let lock: (id: string) => string;
  let pathBefore: string | undefined;

  afterEach(() => { process.env.PATH = pathBefore; });

  beforeEach(() => {
    pathBefore = process.env.PATH;
    socket = join(root, "s", "codex.sock");
    rollout = join(home, "sessions", `rollout-2026-11-27T03-38-34-${served}.jsonl`);
    writeFileSync(rollout, [
      { type: "session_meta", payload: { id: served, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Say it again" } },
      { type: "event_msg", payload: { type: "agent_message", message: shown } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    addThread(served, rollout, root, 2, 2, "vscode");
    mkdirSync(join(home, "thread-writer-locks"), { recursive: true });
    lock = (id) => join(home, "thread-writer-locks", `${id}.lock`);
    screen = "› Ask Codex to do anything";
  });

  const theirs = "The backup was late because the disk of the second machine was full, so the copy waited for the clean-up at four.";
  const atRest = (asked: string, reply: string) => `› ${asked}\n\n• ${reply}\n\n  Worked for 4s • 3:35 PM\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · ${root}`;
  /** A message as Codex 0.179 records it: a completed item of its turn, and what the model gets. */
  const message = (role: "user" | "assistant", text: string, turn: number) => [
    { type: "event_msg", payload: { type: "item_completed", turn_id: `${turn}`, item: { type: role === "user" ? "UserMessage" : "AgentMessage", content: [{ type: "text", text }] } } },
    { type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } },
  ];
  /** Writes another conversation of this folder; a question without an answer is still being worked on, or was interrupted. */
  const shareWith = (turns: readonly { asked: string; progress?: string; answer?: string; interrupted?: boolean }[], { id = other, folder = root, file = join(home, "sessions", "2026", "11", "27", `rollout-2026-11-27T03-50-34-${id}.jsonl`), ...header }: { id?: string; folder?: string; file?: string; history_base?: object } = {}) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, [
      { type: "session_meta", payload: { id, cwd: folder, source: "cli", ...header } },
      ...turns.flatMap(({ asked, progress, answer: reply, interrupted }, at) => [
        { type: "event_msg", payload: { type: "task_started", turn_id: `${at}` } }, ...message("user", asked, at),
        ...progress === undefined ? [] : message("assistant", progress, at),
        ...interrupted ? [{ type: "event_msg", payload: { type: "turn_aborted", turn_id: `${at}`, reason: "interrupted" } }] : [],
        ...reply === undefined ? [] : [...message("assistant", reply, at), { type: "event_msg", payload: { type: "task_complete", turn_id: `${at}`, last_agent_message: reply } }],
      ]),
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    if (id !== served) addThread(id, file, folder, 3);
    else editThreads("UPDATE threads SET cwd = ? WHERE id = ?", folder, id);
    return file;
  };
  const finished = (folder = root) => shareWith([{ asked: "Say it again", answer: shown }], { id: served, folder, file: rollout });

  launchIt("reads the one conversation the server beside it holds, with no screen evidence", async () => {
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    expect(await resolveHow()).toEqual({ path: rollout, how: "held" });
  });

  const addLauncher = () => {
    const args = foreground[0]!.argv!.slice(1);
    foreground.unshift({ pid: children.at(-1)!.pid, name: "node", argv: ["node", "/opt/codex/bin/codex.js", ...args] });
  };
  launchIt("checks the connected child even when the launcher appears last beside its Unix server (#4805)", async () => {
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    foreground[0]!.argv!.push("resume", served);
    addLauncher();
    foreground.reverse();
    expect(await resolveHow()).toEqual({ path: rollout, how: "held" });
  });

  const named = (pid: number, name: string) => ({ [`/proc/${pid}/stat`]: fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/\(.*\)/s, () => `(${name})`) });
  const childList = (pid: number) => `/proc/${pid}/task/${pid}/children`;
  const childrenNow = (pid: number) => fs.readFileSync(childList(pid), "utf8").trim().split(" ").map(Number);

  launchIt("finds the server and the launcher by a TUI's parent, whatever its name holds, and by a child listed twice", async () => {
    const tui = await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    addLauncher();
    const launcher = children.at(-1)!.pid;
    const both = childrenNow(launcher);
    expect(both).toHaveLength(2);
    using _files = procFiles({ ...named(tui, ODD_NAME), [childList(launcher)]: `${both.join(" ")} ${both.join(" ")} ` });
    expect(await ownServerRollout(foreground, home)).toMatchObject({ path: rollout });
  });

  launchIt("proves no server for a TUI that is gone or cannot be read, nor looks for the resumed thread's then", async () => {
    const tui = await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { externalResume: served });
    const resume = { paneId: root, thread: served };
    expect(await ownServerRollout(foreground, home, resume)).toMatchObject({ path: rollout });
    for (const code of ["ENOENT", "ESRCH", "EACCES"]) {
      using _files = procFiles({ [`/proc/${tui}/stat`]: { code } });
      expect(await ownServerRollout(foreground, home, resume), code).toBeNull();
    }
  });

  for (const externalResume of [undefined, served]) launchIt(`takes ${externalResume ? "the resumed thread's writer" : "a sibling"} for the server only by its live command line, its empty arguments counted`, async () => {
    const tui = await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], externalResume ? { externalResume } : {});
    const server = externalResume ? (await heldThreadIds(home))!.get(served)!.pid : childrenNow(children.at(-1)!.pid).find((pid) => pid !== tui)!;
    const found = async (cmdline: string | { code: string }) => {
      using _files = procFiles({ [`/proc/${server}/cmdline`]: cmdline });
      return await ownServerRollout(foreground, home, externalResume ? { paneId: root, thread: served } : undefined);
    };
    expect(await found(`codex\0\0app-server\0--listen\0unix://${socket}\0\0`)).toMatchObject({ path: rollout });
    for (const cmdline of [`codex\0app-server\0--listen\0\0unix://${socket}\0`, "", { code: "ENOENT" }, { code: "EACCES" }]) expect(await found(cmdline)).toBeNull();
  });

  const ipv6 = process.platform === "linux" && fs.existsSync("/proc/net/if_inet6")
    && /^0{31}1 /m.test(fs.readFileSync("/proc/net/if_inet6", "utf8"));
  for (const transport of ["unix", "127.0.0.1", ...(ipv6 ? ["[::1]"] : [])]) {
    const endpoint = () => transport === "unix" ? `unix://${socket}` : `ws://${transport}:0`;

    launchIt(`reads an external ${transport} server's sole connected resume with only tool output on screen (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served)], [lock(served)], { externalResume: served });
      screen = "• Ran pwd\n  └ /project\n\n› Ask Codex to do anything";
      expect(await resolveHow()).toEqual({ path: rollout, how: "held" });
    });

    launchIt(`counts the external ${transport} TUI once alongside its Node launcher (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served)], [lock(served)], { externalResume: served });
      addLauncher();
      screen = "• Ran pwd\n  └ /project\n\n› Ask Codex to do anything";
      expect(await resolveHow()).toEqual({ path: rollout, how: "held" });
      foreground.reverse();
      expect(await resolveHow()).toEqual({ path: rollout, how: "held" });
    });

    for (const second of [false, true]) launchIt(`ignores the old ${transport} reply after /new with ${second ? "another client" : "a Node launcher"} (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served), lock(other)], [lock(served), lock(other)], { externalResume: served, second });
      if (!second) addLauncher();
      screen = `› Say it again\n\n• ${shown}\n\n› Ask Codex to do anything`;
      expect(await resolve()).toBeNull();
    });

    launchIt(`drops the external ${transport} resume if the TUI leaves the foreground during lookup (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served)], [lock(served)], { externalResume: served });
      processReads = [foreground, [{ pid: 900000, argv: ["/bin/bash"] }]];
      expect(await resolve()).toBeNull();
    });

    launchIt(`declines an external ${transport} resume when a different process owns the connection (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served)], [lock(served)], { externalResume: served });
      foreground = [{ ...foreground[0]!, pid: children.at(-1)!.pid }];
      expect(await resolve()).toBeNull();
    });

    launchIt(`declines a remote resume when another client shares the external ${transport} server (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served)], [lock(served)], { externalResume: served, second: true });
      for (const nothingSaid of [screen, "• Ran pwd\n  └ /project\n\n› Ask Codex to do anything"]) {
        screen = nothingSaid;
        expect(await resolve(), "the id it was started with proves nothing there").toBeNull();
      }
    });

    launchIt(`shows what is on the screen of a TUI that shares the ${transport} server, not what it was started with (#7305)`, async () => {
      finished();
      const peer = shareWith([{ asked: "Why was the backup late?", answer: theirs }]);
      await besideOwnServer(socket, endpoint(), [rollout, peer, lock(served), lock(other)], [lock(served), lock(other)], { externalResume: served, second: true });
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = atRest("Why was the backup late?", theirs);
      expect(await resolveHow()).toEqual({ path: peer, how: "inferred" });
      screen = "› Ask Codex to do anything";
      expect(await resolve(), "nothing said on the screen, as after /new").toBeNull();
    });

    launchIt(`drops the launch id when an external ${transport} server also holds a new thread (#4805)`, async () => {
      await besideOwnServer(socket, endpoint(), [rollout, lock(served), lock(other)], [lock(served), lock(other)], { externalResume: served });
      screen = `› Say it again\n\n• ${shown}\n\n› Ask Codex to do anything`;
      expect(await resolve()).toBeNull();
    });
  }

  describe("shared with other TUIs (#7305)", () => {
    beforeEach(() => { finished(); });
    const both = (peer: string, options: Parameters<typeof besideOwnServer>[4] = {}) =>
      besideOwnServer(socket, `unix://${socket}`, [rollout, peer, lock(served), lock(other)], [lock(served), lock(other)], { externalResume: served, second: true, ...options });

    launchIt("takes none while two of its conversations read the same on the screen", async () => {
      await both(shareWith([{ asked: "Say it again", answer: shown }]));
      screen = atRest("Say it again", shown);
      expect(await resolve()).toBeNull();
    });

    // since Codex 0.177 a TUI that a runtime gave a resume token to hides its open files, so its connection cannot be read
    launchIt("goes by the screen for a TUI whose connection cannot be read, alone on the server too", async () => {
      const tui = await both(shareWith([{ asked: "Why was the backup late?", answer: theirs }]), { second: false });
      const targets = unixPeer.descriptorTargets;
      using _hidden = spyOn(unixPeer, "descriptorTargets").mockImplementation((pid) => pid === tui ? null : targets(pid));
      expect(await resolve()).toBeNull();
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
    });

    // one that was interrupted keeps on its screen what no record holds, after later turns too
    for (const interrupted of [false, true]) launchIt(`tells a TUI at rest from one ${interrupted ? "interrupted" : "at work"} by its question, and takes none without it`, async () => {
      await both(shareWith([{ asked: "Why was the backup late?", answer: theirs }, { asked: "And the one before?", interrupted }]));
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = `• ${shown}\n\n› Ask Codex to do anything`;
      expect(await resolve(), "the one at work may show an answer it has not written yet").toBeNull();
    });

    // such a server gives every conversation its own folder, whichever folder a TUI was started in
    for (const second of [true, false]) launchIt(`goes by the screen in another folder than the server's too, ${second ? "shared" : "alone, its connection unreadable"}`, async () => {
      const folder = join(root, "server");
      finished(folder);
      const peer = shareWith([{ asked: "Why was the backup late?", answer: theirs }], { folder });
      const tui = await (second ? both(peer) : besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { externalResume: served }));
      const targets = unixPeer.descriptorTargets;
      using _hidden = spyOn(unixPeer, "descriptorTargets").mockImplementation((pid) => !second && pid === tui ? null : targets(pid));
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = atRest("Why was the backup late?", theirs);
      expect(await resolveHow()).toEqual(second ? { path: peer, how: "inferred" } : null);
      screen = "› Ask Codex to do anything";
      expect(await resolve()).toBeNull();
    });

    launchIt("tells a tab at rest from one at work on the server Codex shares by default as well", async () => {
      await loaded(served, other);
      foreground = [{ pid: 2147483647, argv: ["codex"] }];
      shareWith([{ asked: "Why was the backup late?", answer: theirs }, { asked: "And the one before?" }]);
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = `• ${shown}\n\n› Ask Codex to do anything`;
      expect(await resolve()).toBeNull();
    });

    for (const interrupted of [false, true]) launchIt(`tells a tab at rest from one ${interrupted ? "interrupted" : "at work"} in another folder than the server's by its question alone`, async () => {
      const folder = join(root, "server");
      finished(folder);
      const working = (asked: string) => shareWith([{ asked: "Why was the backup late?", answer: theirs }, { asked, interrupted }], { folder });
      await both(working("And the one before?"));
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = `• ${shown}\n\n› Ask Codex to do anything`;
      expect(await resolve(), "its question is not in view").toBeNull();
      editThreads("DELETE FROM threads WHERE id = ?", other);
      working("Say it again");
      screen = atRest("Say it again", shown);
      expect(await resolve(), "the one at work was asked the same").toBeNull();
    });

    launchIt("tells a tab with progress messages above its answer, at rest and still at work, from one interrupted", async () => {
      const progress = "First I look at which of the two jobs started, and compare that with the hours the import ran on the last three nights.";
      const own = (answer?: string) => shareWith([{ asked: "Say it again", progress, ...answer === undefined ? {} : { answer } }], { id: served, file: rollout });
      const peer = shareWith([{ asked: "Why was the backup late?", answer: theirs }, { asked: "And the one before?", interrupted: true }]);
      own(shown);
      await both(peer);
      const ran = `› Say it again\n\n• ${progress}\n\n• Ran cat nightly.log\n  └ started 02:00\n\n`;
      screen = `${ran}• ${shown}\n\n  Worked for 4s • 3:35 PM\n\n› Ask Codex to do anything`;
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      own();
      screen = `${ran}• The screen still shows\n\n• Working (4s • esc to interrupt)\n\n› Ask Codex to do anything`;
      expect(await resolveHow(), "an answer that is not written yet below a message that is").toEqual({ path: rollout, how: "inferred" });
      screen = screen.slice(screen.indexOf("• "));
      expect(await resolve(), "its question is not in view").toBeNull();
    });

    // Codex keeps a fork loaded for a while after its tab is closed; what it took over is in the file of the first one
    for (const [what, asked] of [["tells a TUI at rest from a fork at work", "Why was the backup late?"], ["takes none while a fork at work took over the same question", "Say it again"]] as const) launchIt(what, async () => {
      const before = shareWith([{ asked, answer: theirs }], { id: "01a21931-27d9-7fe2-a119-2c0d822e4810" });
      await both(shareWith([{ asked: "And the one before?" }], { history_base: { thread_id: "01a21931-27d9-7fe2-a119-2c0d822e4810", end_ordinal_exclusive: 7, end_byte_offset: statSync(before).size } }));
      screen = atRest("Say it again", shown);
      expect(await resolve()).toBe(asked === "Say it again" ? null : rollout);
    });

    // Codex draws a link's label without its address, so only the rendered answer is compared
    for (const interrupted of [undefined, false, true]) launchIt(`tells ${interrupted === undefined ? "an answer with a link beside a tab at rest" : `no answer with a link while another tab is ${interrupted ? "interrupted" : "at work"}`}`, async () => {
      const says = (link: string) => `The backup waited on ${link} because the archive disk of the secondary backup server stayed completely full until four in the morning.`;
      shareWith([{ asked: "Why was the backup late?", answer: says("[the second machine](https://example.com/disk)") }], { id: served, file: rollout });
      await both(shareWith([{ asked: "Say it again", answer: shown }, ...interrupted === undefined ? [] : [{ asked: "Summarize the incident", interrupted }]]));
      const drawn = says("the second machine");
      screen = `› ${interrupted === undefined ? "Why was the backup late?" : "Summarize the incident"}\n\n• ${drawn}\n\n› Ask Codex to do anything`;
      expect(await resolve(), "the other tab may stream the same words").toBe(interrupted === undefined ? rollout : null);
    });

    for (const how of ["resume <thread>", "no thread"]) launchIt(`forgets what a tab started with ${how} showed once it shows nothing`, async () => {
      await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { externalResume: served, second: true });
      if (how === "no thread") foreground = foreground.map((process) => ({ ...process, argv: process.argv!.filter((arg) => arg !== "resume" && arg !== served) }));
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = "› Ask Codex to do anything";
      expect(await resolve(), "after /new, before the server has loaded the new thread").toBeNull();
      if (how !== "no thread") expect(await codexOpenRollout(root, root, home)).toBeNull();
    });

    launchIt("follows a resume into another folder with the plans and receipts of the tab too", async () => {
      const peer = shareWith([{ asked: "Why was the backup late?", answer: theirs }], { folder: join(root, "other") });
      await both(peer);
      screen = atRest("Say it again", shown);
      expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
      screen = atRest("Why was the backup late?", theirs);
      expect(await resolveHow()).toEqual({ path: peer, how: "inferred" });
      expect(await codexOpenRollout(root, root, home)).not.toBe(rollout);
    });

    launchIt("takes none, not even by the screen, from a server that names the TUI's socket but listens elsewhere", async () => {
      mkdirSync(join(root, "s"), { recursive: true });
      writeFileSync(socket, "");
      await both(shareWith([{ asked: "Why was the backup late?", answer: theirs }]), { bound: `unix://${join(root, "o", "codex.sock")}` });
      screen = atRest("Say it again", shown);
      expect(await resolve()).toBeNull();
    });
  });

  launchIt("reads a direct Codex pane's connected child app server", async () => {
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { child: true });
    expect(await resolve()).toBe(rollout);
  });

  launchIt("still proves a direct sibling server when the TUI child listing is unreadable", async () => {
    const tui = await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    const original = fs.readFileSync;
    using _read = spyOn(fs, "readFileSync").mockImplementation(new Proxy(original, {
      apply(target, receiver, args) {
        if (args[0] === `/proc/${tui}/task/${tui}/children`) throw new Error("fixture child listing unavailable");
        return Reflect.apply(target, receiver, args);
      },
    }));
    expect(await resolve()).toBe(rollout);
  });

  /** The PATH the wrapped `ss` is found on: a test environment without one fails here, at setup. */
  const inheritedPath = (): string => {
    const path = process.env.PATH;
    if (!path) throw new Error("the ss wrappers need an inherited PATH to find ss on");
    return path;
  };

  launchIt("reads the server's peer from an ss that prints socket inodes as signed 32-bit numbers (iproute2 6.1)", async () => {
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    // what iproute2 6.1's ss prints once the kernel's socket inodes pass 2^31: each inode less 2^32
    const bin = mkdtempSync(join(root, "ss-"));
    const path = inheritedPath();
    writeFileSync(join(bin, "ss"), `#!/bin/sh\n'${Bun.which("ss", { PATH: path })}' "$@" | awk '$1 == "u_str" { $(NF-2) -= 4294967296; $NF -= 4294967296 } { print }'\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${path}`;
    try { expect(await resolve()).toBe(rollout); }
    finally { process.env.PATH = path; }
  });

  /** Until the test ends, the `ss` first on the PATH runs the one before it through `awk`. */
  const ssThrough = (awk: string) => {
    const bin = mkdtempSync(join(root, "ss-"));
    writeFileSync(join(bin, "ss"), `#!/bin/sh\n'${Bun.which("ss", { PATH: inheritedPath() })}' "$@" | awk '${awk}'\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${process.env.PATH}`;
  };
  /** an `ss` that names no unix peer, as on a kernel built without CONFIG_UNIX_DIAG */
  const kernelWithoutUnixDiag = () => ssThrough(`$1 == "u_str" { $NF = 0 } { print }`);
  /** A folder as Ovis writes one for a Codex launch (approvals/codex-servers.ts launch), which outlives an Ovis restart. */
  const launchFolder = () => {
    const dir = join(root, "ovis-codex-a1b2c3");
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, "launch"), "#!/bin/sh\n", { mode: 0o700 });
    return join(dir, "codex.sock");
  };

  launchIt("requires a named peer for an external resume even inside a launch folder (#4805)", async () => {
    socket = launchFolder();
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { externalResume: served });
    kernelWithoutUnixDiag();
    expect(await resolve()).toBeNull();
  });

  launchIt("reads the conversation of the server Ovis launched beside it on a kernel that names no unix peers (#5517)", async () => {
    socket = launchFolder();
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    kernelWithoutUnixDiag();
    expect(await resolveHow()).toEqual({ path: rollout, how: "held" });
  });

  launchIt("takes none on a kernel that names no unix peers when no Ovis launch made the server's folder", async () => {
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    kernelWithoutUnixDiag();
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none on a kernel that names no unix peers when a second client is on the launched server", async () => {
    socket = launchFolder();
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { second: true });
    kernelWithoutUnixDiag();
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none on a kernel that names no unix peers when the TUI holds no connected stream", async () => {
    socket = launchFolder();
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { dropped: true });
    kernelWithoutUnixDiag();
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none on a kernel that names no unix peers when it does not list the server's connection", async () => {
    socket = launchFolder();
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    ssThrough(`$1 == "u_str" { $NF = 0 } !($1 == "u_str" && $(NF-3) == "${socket}") { print }`);
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none for a launched server whose one client the kernel names as another than the TUI", async () => {
    socket = launchFolder();
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    // the kernel names peers: the server's connection has one, and it is not the TUI's socket
    ssThrough(`$1 == "u_str" && $(NF-3) == "${socket}" { $NF = 1 } { print }`);
    expect(await resolve()).toBeNull();
  });

  for (const change of ["lost writer lock", "reused server birth"]) launchIt(`drops a remote tmux rollout after attachment recheck: ${change}`, async () => {
    const pid = await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)]);
    const argv = ["codex", "--remote", `unix://${socket}`];
    foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
    let rechecked = false;
    const attachment = { pid, argv, identity: "stable", argvRead: true, argvState: "remote" as const };
    using _nested = spyOn(tmux, "tmuxCodexProcess").mockResolvedValueOnce(attachment).mockImplementation(async () => {
      rechecked = true;
      return attachment;
    });
    const original = fs.readFileSync;
    using _read = spyOn(fs, "readFileSync").mockImplementation(new Proxy(original, {
      apply(target, receiver, args) {
        return rechecked && change === "lost writer lock" && args[0] === "/proc/locks" ? "" : Reflect.apply(target, receiver, args);
      },
    }));
    const start = processStart.processStartIdentity;
    using _birth = spyOn(processStart, "processStartIdentity").mockImplementation((target) => {
      const actual = start(target);
      return rechecked && change === "reused server birth" && target !== pid && actual !== null ? actual + 1 : actual;
    });
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none, not even by the screen, while the server holds another thread's lock too: a /new not written yet", async () => {
    screen = `› Say it again\n\n• ${shown}\n\n› Ask Codex to do anything`;
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served), lock(other)], [lock(served), lock(other)]);
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none when the one lock it holds is another thread's", async () => {
    writeFileSync(lock(served), "");
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(other)], [lock(other)]);
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none for a lock file the server has open but does not flock", async () => {
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], []);
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none from a server that listens on another socket than the TUI's", async () => {
    await besideOwnServer(socket, `unix://${join(root, "o", "codex.sock")}`, [rollout, lock(served)], [lock(served)]);
    expect(await resolve()).toBeNull();
  });

  launchIt("takes none from a server whose command line names the TUI's socket but that listens elsewhere", async () => {
    // a file left at the socket's path, which no process listens on
    mkdirSync(join(root, "s"), { recursive: true });
    writeFileSync(socket, "");
    await besideOwnServer(socket, `unix://${socket}`, [rollout, lock(served)], [lock(served)], { bound: `unix://${join(root, "o", "codex.sock")}` });
    expect(await resolve()).toBeNull();
  });
});

function elsewhereThread(id: string, records: (string | { type: string; payload: Record<string, unknown> })[], source = "cli"): string {
  const folder = join(root, `elsewhere-${id.slice(-4)}`);
  mkdirSync(folder, { recursive: true });
  const rollout = join(home, "sessions", `rollout-${id}.jsonl`);
  writeFileSync(rollout, [
    { type: "session_meta", payload: { id, cwd: folder, source } },
    ...records.map((entry) => typeof entry === "string" ? { type: "event_msg", payload: { type: "agent_message", message: entry } } : entry),
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  addThread(id, rollout, folder, 2, 2, source);
  return rollout;
}

function ownThread(records: { type: string; payload: Record<string, unknown> }[]): void {
  writeFileSync(path, [{ type: "session_meta", payload: { id: thread, cwd: root } }, ...records].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}
const said = (type: "user_message" | "agent_message", message: string) => ({ type: "event_msg", payload: { type, message } });

const heldIt = (name: string, test: () => Promise<void>) => it.skipIf(process.platform !== "linux" && process.platform !== "darwin")(name, test, 20_000);

it.skipIf(process.platform === "win32")("checks a shared Mac daemon's other folders before showing a rendered answer", async () => {
  foreground = [{ pid: 2147483647, argv: ["codex"] }];
  const reply = (target: string) => `[Status](https://example.org/${target})\n\n- ${answer}\n- Verification finished.`;
  ownThread([said("agent_message", reply("a"))]);
  screen = `• Status\n\n  • ${answer}\n  • Verification finished.\n\n› Ask Codex to do anything`;
  const other = elsewhereThread("01a16b22-7e1f-7072-8897-d5e46a0d5f90", [reply("b")]);
  const original = Bun.spawn;
  let active = [path];
  const spawned = spyOn(Bun, "spawn").mockImplementation((...args) => {
    if (Array.isArray(args[0]) && args[0][0] === "/usr/sbin/lsof") {
      const listing = args[0].includes("-c") ? active.map((file, i) => {
        const { dev, ino } = statSync(file, { bigint: true });
        return `p123\nf${10 + i}\nD${dev}\ni${ino}\nn${file}\n`;
      }).join("") : "";
      return original(["/bin/sh", "-c", 'printf "%s" "$1"', "fixture", listing], { stdout: "pipe", stderr: "ignore" });
    }
    return Reflect.apply(original, Bun, args);
  });
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    expect(await resolveHow()).toEqual({ path, how: "inferred" });
    active = [path, other];
    expect(await resolve()).toBeNull();
    active = [other];
    expect(await resolve()).toBeNull();

    active = [path, other];
    const question = "Which part of the answer was still visible after the turn finished?";
    const last = `The first paragraph scrolled away.\n\n### Remaining work\n\n${answer}`;
    ownThread([
      { type: "event_msg", payload: { type: "item_completed", turn_id: "one", item: { type: "UserMessage", content: [{ type: "text", text: question }] } } },
      said("agent_message", last),
      { type: "event_msg", payload: { type: "task_complete", turn_id: "one", last_agent_message: last } },
    ]);
    screen = `› ${question}\n\n  ### Remaining work\n\n  ${answer}\n\n  Worked for 17s • 10:46\n\n› Ask Codex to do anything\n  GPT-6.3-Astra medium · ~/project`;
    expect(await resolve()).toBeNull(); // the other folder also holds the visible ending
    active = [path];
    expect(await resolveHow()).toEqual({ path, how: "inferred" });
  } finally {
    Object.defineProperty(process, "platform", { value: platform });
    spawned.mockRestore();
  }
});

heldIt("shows a rendered web label only while the open rollouts distinguish it, without binding the pane", async () => {
  const other = elsewhereThread("01a16b22-7e1f-7072-8897-d5e46a0d5f90", ["Other work."]);
  const child = await codexHolding(path, other);
  foreground = [{ pid: child.pid, argv: [join(root, "codex")] }];
  ownThread([said("agent_message", `[Status](https://example.org/a) ${answer}`)]);
  screen = `• Status ${answer}\n\n› Ask Codex to do anything`;
  expect(await resolveHow()).toEqual({ path, how: "inferred" });
  appendFileSync(other, JSON.stringify(said("agent_message", `[Status](https://example.org/b) ${answer}`)) + "\n");
  expect(await resolve()).toBeNull();
  screen = "";
  expect(await resolve()).toBeNull();
});

heldIt("does not bind an argv resume outside the folder when another loaded thread gave the visible answer", async () => {
  const launch = "01a16b22-7e1f-7072-8897-d5e46a0d5f90";
  const picked = "01a16b22-7e1f-7072-8897-d5e46a0d5f91";
  ownThread([]);
  const rollout = elsewhereThread(launch, [answer]);
  const competitor = elsewhereThread(picked, ["This conversation answered a different question before it was loaded in the picker."]);
  foreground = [{ pid: 2147483523, argv: ["codex", "resume", launch] }];
  screen = `• ${answer}`;
  await loaded(launch, picked);
  expect(await resolve()).toBe(rollout);
  appendFileSync(competitor, `${JSON.stringify(said("agent_message", answer))}\n`);
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

heldIt("does not trust tool-only output on an argv resume when the loaded set cannot be enumerated", async () => {
  const older = "01a16b22-7e1f-7072-8897-d5e46a0d5f92";
  addThread(older, path + ".missing", root, 0);
  foreground = [{ pid: 2147483523, argv: ["codex", "resume", thread] }];
  screen = "• Ran inspect\n  └ Tool output\n\n› Ask Codex to do anything";
  await loaded(older);
  expect(await resolve()).toBeNull();
});

/** A subagent the pane's own conversation started: same folder, held loaded by the daemon beside it. */
function subagentThread(id: string): string {
  const rollout = join(home, "sessions", `rollout-${id}.jsonl`);
  const source = { subagent: { thread_spawn: { parent_thread_id: thread, depth: 1 } } };
  writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id, cwd: root, source, parent_thread_id: thread } })}\n`);
  addThread(id, rollout, root, 2, 2, JSON.stringify(source));
  return rollout;
}

heldIt("keeps an argv resume (options before the id) while the conversation's own subagents stay loaded", async () => {
  subagentThread("01a16b22-7e1f-7072-8897-d5e46a0d5f93");
  subagentThread("01a16b22-7e1f-7072-8897-d5e46a0d5f94");
  foreground = [{ pid: 2147483523, argv: ["codex", "resume", "-s", "danger-full-access", thread] }];
  screen = "• Ran inspect\n  └ Tool output\n\n› Ask Codex to do anything";
  await loaded(thread, "01a16b22-7e1f-7072-8897-d5e46a0d5f93", "01a16b22-7e1f-7072-8897-d5e46a0d5f94");
  expect(await resolve()).toBe(path);
});

heldIt("still refuses an argv resume with tool-only output while another interactive thread is loaded", async () => {
  elsewhereThread("01a16b22-7e1f-7072-8897-d5e46a0d5f95", []);
  subagentThread("01a16b22-7e1f-7072-8897-d5e46a0d5f96");
  foreground = [{ pid: 2147483523, argv: ["codex", "resume", "-s", "danger-full-access", thread] }];
  screen = "• Ran inspect\n  └ Tool output\n\n› Ask Codex to do anything";
  await loaded(thread, "01a16b22-7e1f-7072-8897-d5e46a0d5f95", "01a16b22-7e1f-7072-8897-d5e46a0d5f96");
  expect(await resolve()).toBeNull();
});

heldIt("keeps a picker-resumed exec-origin thread as a loaded competitor", async () => {
  const execId = "01a16b22-7e1f-7072-8897-d5e46a0d5f97";
  const rollout = join(home, "sessions", `rollout-${execId}.jsonl`);
  writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id: execId, cwd: root, source: "exec" } })}\n`);
  addThread(execId, rollout, root, 2, 2, "exec");
  foreground = [{ pid: 2147483523, argv: ["codex", "resume", "-s", "danger-full-access", thread] }];
  screen = "• Ran inspect\n  └ Tool output\n\n› Ask Codex to do anything";
  await loaded(thread, execId);
  expect(await resolve()).toBeNull();
});

describe("a thread of another folder Codex has loaded, as a resume through the picker leaves it (#896)", () => {
  heldIt("is matched on screen while its answer shows there, with Codex's default title, and never remembered", async () => {
    const rollout = otherFolderThread();
    foreground = picker;
    screen = `• ${otherAnswer}`;
    // a lock file nobody holds is a thread Codex unloaded (or a crash left behind)
    mkdirSync(join(home, "thread-writer-locks"), { recursive: true });
    writeFileSync(join(home, "thread-writer-locks", `${other}.lock`), "");
    expect(await resolve()).toBeNull();
    await loaded(other);
    expect(await resolveHow()).toEqual({ path: rollout, how: "inferred" });
    screen = `• ${otherAnswer}\n• All tests passed (38s).`;
    expect(await resolve()).toBe(rollout);
    // nothing binds: a background reader is not told, and the screen is asked again each time,
    // as after /resume of another, older conversation in the same TUI (the old one stays loaded)
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    screen = `• ${otherAnswer}\nOpenAI Codex (v0.164.0)\n\n› hello\n\n• Ready.\n\n› `;
    expect(await resolve()).toBeNull();
    screen = "";
    expect(await resolve()).toBeNull();
  });

  heldIt("offers nothing while a loaded thread cannot be weighed: no row, no rollout, or a non-interactive one with the same answer", async () => {
    const rollout = otherFolderThread();
    const ghost = "01a16b22-7e1f-7072-8897-999999999999";
    foreground = picker;
    screen = `• ${otherAnswer}`;
    await loaded(other, ghost);
    expect(await resolve()).toBeNull();
    addThread(ghost, join(home, "sessions", "missing.jsonl"), root, 2);
    expect(await resolve()).toBeNull();
    // a codex exec run is never what a pane shows, but what it said still counts against the others
    editThreads("DELETE FROM threads WHERE id = ?", ghost);
    const exec = elsewhereThread(ghost, [otherAnswer], "exec");
    expect(await resolve()).toBeNull();
    writeFileSync(exec, `${JSON.stringify({ type: "session_meta", payload: { id: ghost, cwd: root, source: "exec" } })}\n`);
    expect(await resolve()).toBe(rollout);
  });

  it.skipIf(process.platform !== "linux")("offers nothing while a process holding a thread's lock cannot be read", async () => {
    otherFolderThread();
    // a conversation that gave the same answer, loaded by a process whose open files cannot be listed
    // (as root they can: then only that answer counting against the other is tested)
    const peer = "01a16b22-7e1f-7072-8897-eeeeeeeeeeee";
    elsewhereThread(peer, [otherAnswer]);
    foreground = picker;
    screen = `• ${otherAnswer}`;
    await loaded(other);
    await loadedUnreadably(peer);
    expect(await resolve()).toBeNull();
  }, 20_000);

  heldIt("offers nothing while a loaded conversation continues an earlier rollout that is gone", async () => {
    const rollout = otherFolderThread();
    const fork = "01a16b22-7e1f-7072-8897-bbbbbbbbbbbb";
    const forked = elsewhereThread(fork, []);
    writeFileSync(forked, [
      { type: "session_meta", payload: { id: fork, cwd: join(root, "elsewhere-bbbb"), source: "cli", history_base: { thread_id: "01a16b22-7e1f-7072-8897-cccccccccccd", end_ordinal_exclusive: 3, end_byte_offset: 400 } } },
      said("agent_message", "Something the fork said after it was made."),
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    foreground = picker;
    screen = `• ${otherAnswer}`;
    const both = await loaded(other, fork);
    expect(await resolve()).toBeNull();
    both.kill();
    await both.exited;
    await loaded(other);
    expect(await resolve()).toBe(rollout);
  });

  async function expectAmbiguousPick(records: Parameters<typeof elsewhereThread>[1], drawn = `• ${otherAnswer}`) {
    otherFolderThread();
    const peer = "01a16b22-7e1f-7072-8897-dddddddddddd";
    elsewhereThread(peer, records);
    foreground = picker;
    screen = drawn;
    await loaded(other, peer);
    expect(await resolve()).toBeNull();
  }

  heldIt("takes no answer another loaded conversation gave, however long ago", async () => {
    await expectAmbiguousPick([otherAnswer, ...Array.from({ length: 20 }, (_, index) => `Later answer number ${index}.`)]);
  });

  heldIt("takes no tool output from the screen, however far back another loaded conversation wrote it", async () => {
    await expectAmbiguousPick([
      { type: "response_item", payload: { type: "function_call_output", call_id: "first", output: `${"x".repeat(5000)}\n${otherAnswer}` } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "second", output: "y".repeat(1_100_000) } },
    ], `  >_ OpenAI Codex (v0.164.0)\n\n• Ran cat diagnostic.log\n  └ ${otherAnswer}\n\n• Ran cat big.log\n  └ yyyyyyyy\n    … +1 lines\n\n› `);
  });

  heldIt("weighs what another loaded conversation's tool calls hold, a command over several lines long ago too", async () => {
    const half = otherAnswer.indexOf(" ", otherAnswer.length / 2);
    await expectAmbiguousPick([
      { type: "response_item", payload: { type: "function_call", name: "exec_command", call_id: "call",
        arguments: JSON.stringify({ cmd: `cat <<'EOF'\n${otherAnswer.slice(0, half)}\n${otherAnswer.slice(half + 1)}\nEOF` }) } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "call", output: "y".repeat(1_100_000) } },
    ], `  >_ OpenAI Codex (v0.164.0)\n\n• Ran cat <<'EOF'\n  │ ${otherAnswer.slice(0, half)}\n  │ ${otherAnswer.slice(half + 1)}\n  │ EOF\n\n› `);
  });

  heldIt("weighs the command another loaded conversation ran in code mode, long ago too", async () => {
    // code mode keeps the command it ran only in the completed item; the call holds the script
    await expectAmbiguousPick([
      { type: "response_item", payload: { type: "custom_tool_call", name: "exec", call_id: "call", input: "await run(atob(\"cHJpbnRm\"))" } },
      { type: "event_msg", payload: { type: "item_completed", item: { type: "CommandExecution", id: "call", command: `printf '%s' '${otherAnswer}'`, aggregated_output: "done" } } },
      { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "call", output: "y".repeat(1_100_000) } },
    ], `  >_ OpenAI Codex (v0.164.0)\n\n• Ran printf '%s' '${otherAnswer}'\n  └ done\n\n› `);
  });

  heldIt("takes no tool call's title, wrapped or not, for an answer another loaded conversation gave in the same words", async () => {
    const rollout = otherFolderThread();
    const command = "echo Deploy finished for every region and the canary plus rollback checks passed cleanly";
    foreground = picker;
    const titles = [`• Ran ${command.replace(" plus", "\n  plus")}`, `• Ran ${command}`];
    const cases = titles.flatMap((title) => [`Ran ${command}`, `**Ran ${command}**`].map((said) => ({ title, said })));
    for (const [index, { title, said }] of cases.entries()) {
      const ran = `${title}\n  └ Deploy finished`;
      const peer = `01a16b22-7e1f-7072-8897-dddddddd000${index}`;
      elsewhereThread(peer, [said]);
      const both = await loaded(other, peer);
      screen = `  >_ OpenAI Codex (v0.164.0)\n\n${ran}\n\n› `;
      expect({ title, said, found: await resolve() }).toEqual({ title, said, found: null });
      // the pane's own answer beside that call still tells
      screen = `  >_ OpenAI Codex (v0.164.0)\n\n• ${otherAnswer}\n\n${ran}\n\n› `;
      expect({ title, said, found: await resolve() }).toEqual({ title, said, found: rollout });
      both.kill();
      await both.exited;
    }
  });

  heldIt("weighs what another loaded conversation reasoned, long ago too", async () => {
    await expectAmbiguousPick([
      { type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: otherAnswer }], encrypted_content: "gAAAA" } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "call", output: "y".repeat(1_100_000) } },
    ]);
  });

  heldIt("weighs every record of another loaded conversation's last 1 MiB, of a kind its history is not read for", async () => {
    await expectAmbiguousPick([{ type: "response_item", payload: { type: "summary_card", text: otherAnswer } }]);
  });

  async function expectUniquePick(shown: string) {
    const rollout = otherFolderThread([{ type: "agent_message", message: shown }]);
    foreground = picker;
    screen = `• ${shown}`;
    const alone = await loaded(other);
    expect(await resolve()).toBe(rollout);
    alone.kill();
    await alone.exited;
  }

  async function expectCompetingAnswer(shown: string, reply: string) {
    await expectUniquePick(shown);
    const peer = "01a16b22-7e1f-7072-8897-dddddddd0300";
    elsewhereThread(peer, [reply]);
    await loaded(other, peer);
    expect(await resolve()).toBeNull();
  }

  heldIt("weighs another loaded conversation's answer in any layout Codex shows it in: a link by its target, a table, an escape decoded", async () => {
    const target = "docs/investigations/codex-resume-picker-cross-folder-session-identification-verification-results-896.md";
    const shown = `Verification results (${target}:12), as the run left them.`;
    await expectUniquePick(shown);
    // in each form Codex shows so: a path in its folder, a file URL, percent-encoded, a <destination>
    // with a title, references, a path through a symlink to its folder (which the store keeps
    // resolved while the TUI shows it relative to the folder as it was given), escapes it decodes,
    // and a table, whose cells it may show as records in another order
    const forms = [
      (folder: string) => `[Verification results](${join(folder, target)}:12), as the run left them.`,
      (folder: string) => `[Verification results](file://${join(folder, target)}#L12), as the run left them.`,
      (folder: string) => `[Verification results](${join(folder, target).replaceAll("-", "%2D")}:12), as the run left them.`,
      (folder: string) => `[Verification results](<${join(folder, target)}#L12> "the results"), as the run left them.`,
      (folder: string) => `[Verification results][results], as the run left them.\n\n[results]: ${join(folder, target)}:12`,
      (folder: string) => `[Verification results][], as the run left them.\n\n[verification  results]: ${join(folder, target)}:12`,
      (folder: string) => `[Verification results], as the run left them.\n\n[Verification Results]: <${join(folder, target)}#L12>`,
      (folder: string) => {
        symlinkSync(folder, `${folder}-link`);
        return `[Verification results](${join(`${folder}-link`, target)}#L12), as the run left them.`;
      },
      (folder: string) => `[Verification results][report], as the run left them.\n\n[report]: ${join(folder, target)}:12\n[report]: /unrelated/no-evidence.txt`,
      (folder: string) => `[Verification results][report], as the run left them.\n\n> [report]:\n>   ${join(folder, target)}:12`,
      (folder: string) => `[Verification results](${join(folder, target).replace("resume-picker", "resume&#45;picker")}:12), as the run l&#101;ft them.`,
      (folder: string) => `[Verification results](${join(folder, target).replace("picker", "pick%65r")}:12), as the run left them.`,
      (folder: string) => `[Verification results](${join(folder, target)}:12 "An \\"escaped\\" title"), as the run left them.`,
      (folder: string) => `[Verification results](file://${join(folder, target)}?download=yes#L12), as the run left them.`,
      (folder: string) => `| Item | Link |\n| --- | --- |\n| Verification | [results](${join(folder, target)}:12) |\n\nThat is as the run left them.`,
      (folder: string) => `[Verification results](${join(folder, target)}#L1C2), as the run left them.`,
    ];
    for (const [index, form] of forms.entries()) {
      const peer = `01a16b22-7e1f-7072-8897-dddddddd${String(index).padStart(4, "0")}`;
      elsewhereThread(peer, [form(join(root, `elsewhere-${peer.slice(-4)}`))]);
      const both = await loaded(other, peer);
      expect({ index, found: await resolve() }).toEqual({ index, found: null });
      both.kill();
      await both.exited;
    }
  });

  heldIt("weighs an autolink another loaded conversation answered with, which Codex shows with its address after it", async () => {
    const url = "https://example.com/investigations/codex-resume-picker-cross-folder-results-896";
    const shown = `See ${url} (${url}), as the run left them.`;
    await expectCompetingAnswer(shown, `See <${url}>, as the run left them.`);
  });

  heldIt("weighs another loaded conversation's answer in a script without spaces, a reference link inside a word", async () => {
    const paragraph = (guide: string) => `这次修改已经完成并通过验证。请参阅${guide}了解配置方式和注意事项，确认当前工作目录以及会话恢复结果。测试覆盖了正常启动和断线恢复流程，所有检查均已通过。`;
    await expectCompetingAnswer(paragraph("使用指南"), `${paragraph("[使用指南][guide]")}\n\n[guide]: https://example.com/guide`);
  });

  heldIt("weighs the words an answer ends with, the first only as far as the screen's match of it goes", async () => {
    const target = "docs/investigations/codex-resume-picker-cross-folder-session-identification-verification-results-896.md";
    const word = "abcdefghijklmnopqrstuvwxyz0123456789";
    const shown = `${"q".repeat(20)}${word} results (${target}:12), as the run left them.`;
    await expectCompetingAnswer(shown, `[${"q".repeat(9)}${word} results](${join(root, "elsewhere-0300", target)}:12), as the run left them.`);
  });

  heldIt("takes no answer the screen shows only across another conversation's answers, side by side", async () => {
    const sentences = ["The database migration completed successfully.", "All configuration checks passed verification.", "The remaining workspace changes are committed."];
    const rollout = otherFolderThread([{ type: "agent_message", message: sentences.join(" ") }]);
    // the other conversation said them one answer each, as Codex writes an answer: an item and an event
    const peer = "01a16b22-7e1f-7072-8897-dddddddd0500";
    elsewhereThread(peer, sentences.flatMap((sentence) => [
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: sentence }] } },
      { type: "event_msg", payload: { type: "agent_message", message: sentence } },
    ]));
    foreground = picker;
    await loaded(other, peer);
    screen = `• ${sentences.join(" ")}`;
    expect(await resolve()).toBe(rollout);
    screen = sentences.map((sentence) => `• ${sentence}`).join("\n\n");
    expect(await resolve()).toBeNull();
  });

  heldIt("weighs a named entity another loaded conversation wrote as the letter Codex shows", async () => {
    const answer = (word: string) => `The ${word} verification completed successfully, and every remaining check passed as expected.`;
    await expectCompetingAnswer(answer("réexaminations"), answer("r&eacute;examinations"));
  });

  heldIt("offers nothing while weighing another loaded conversation's named entities would take too long", async () => {
    await expectCompetingAnswer(otherAnswer, `Another conversation resumed through ${"z&shy;".repeat(100_000)}`);
  });

  heldIt("offers nothing while the loaded conversations' histories are larger than is read", async () => {
    await expectUniquePick(otherAnswer);
    const peer = "01a16b22-7e1f-7072-8897-dddddddd0700";
    truncateSync(elsewhereThread(peer, ["Something else entirely."]), 129 * 1024 * 1024);
    await loaded(other, peer);
    expect(await resolve()).toBeNull();
  });

  heldIt("offers nothing while one loaded conversation's history keeps more text than all may", async () => {
    const rollout = otherFolderThread();
    const peer = "01a16b22-7e1f-7072-8897-dddddddd0a00";
    elsewhereThread(peer, Array.from({ length: 40 }, (_, index) => `Another answer, number ${index}, about something else entirely.`));
    foreground = picker;
    screen = `• ${otherAnswer}`;
    await loaded(other, peer);
    expect(await resolve()).toBe(rollout);
    limitCodexHistoryForTests(128 * 1024 * 1024, 1024);
    try {
      expect(await resolve()).toBeNull();
    } finally {
      limitCodexHistoryForTests();
    }
    expect(await resolve()).toBe(rollout);
  });

  heldIt("offers nothing for an answer only a codex exec run or a subagent gave", async () => {
    const rollout = otherFolderThread();
    const answerOf = (who: string) => `An answer only the ${who} gave, about the loaded threads and the picker, in its own words.`;
    const exec = "01a16b22-7e1f-7072-8897-dddddddd0800";
    elsewhereThread(exec, [answerOf("exec run")], "exec");
    const subagent = "01a16b22-7e1f-7072-8897-dddddddd0801";
    elsewhereThread(subagent, [answerOf("subagent")]);
    editThreads("UPDATE threads SET agent_role = 'worker' WHERE id = ?", subagent);
    foreground = picker;
    await loaded(other, exec, subagent);
    for (const who of ["exec run", "subagent"]) {
      screen = `• ${answerOf(who)}`;
      expect({ who, found: await resolve() }).toEqual({ who, found: null });
    }
    screen = `• ${otherAnswer}`;
    expect(await resolve()).toBe(rollout);
  });

  heldIt("offers nothing while weighing another loaded conversation's words would take too long", async () => {
    const rollout = otherFolderThread();
    foreground = picker;
    screen = `• ${otherAnswer}`;
    const few = "01a16b22-7e1f-7072-8897-dddddddd0200";
    elsewhereThread(few, Array.from({ length: 100 }, (_, index) => `Another conversation resumed through number ${index}.`));
    const some = await loaded(other, few);
    expect(await resolve()).toBe(rollout);
    some.kill();
    await some.exited;
    const many = "01a16b22-7e1f-7072-8897-dddddddd0201";
    elsewhereThread(many, Array.from({ length: 2100 }, (_, index) => `Another conversation resumed through number ${index}.`));
    const each = await loaded(other, many);
    expect(await resolve()).toBeNull();
    each.kill();
    await each.exited;
    const long = "01a16b22-7e1f-7072-8897-dddddddd0202";
    elsewhereThread(long, [`Another conversation resumed through ${"x".repeat(8_500_000)}`]);
    await loaded(other, long);
    expect(await resolve()).toBeNull();
  });

  heldIt("weighs a loaded conversation's whole history, past the last 1 MiB of it", async () => {
    otherFolderThread();
    ownThread([said("agent_message", otherAnswer), { type: "response_item", payload: { type: "function_call_output", call_id: "call", output: "x".repeat(1_100_000) } }]);
    foreground = picker;
    screen = `• ${otherAnswer}`;
    await loaded(other, thread);
    expect(await resolve()).toBeNull();
  });

  heldIt("leaves a match among this folder's threads as it was, whatever else is loaded", async () => {
    otherFolderThread([{ type: "agent_message", message: answer }]);
    foreground = picker;
    screen = answer;
    await loaded(other, thread);
    expect(await resolve()).toBe(path);
  });

  heldIt("leaves this folder's conversations to this folder's lookup, loaded or not", async () => {
    const twin = join(home, "sessions", "rollout-01a0c7a1-56d9-7e20-9f08-f7a2d973bc03.jsonl");
    writeFileSync(twin, [
      { type: "session_meta", payload: { id: "01a0c7a1-56d9-7e20-9f08-f7a2d973bc03", cwd: root } },
      said("agent_message", answer),
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    addThread("01a0c7a1-56d9-7e20-9f08-f7a2d973bc03", twin, root, 1);
    otherFolderThread();
    foreground = picker;
    screen = `• ${answer}`;
    await loaded(thread, other);
    expect(await resolve()).toBeNull();
  });

  heldIt("leaves this folder's short answers first, below a prompt that quotes another conversation", async () => {
    otherFolderThread();
    const quote = `Quote: ${otherAnswer}`;
    const first = "The fixture is ready for careful inspection.";
    const second = "All requested configuration checks have completed.";
    ownThread([said("user_message", quote), said("agent_message", first), said("user_message", "next"), said("agent_message", second)]);
    foreground = picker;
    screen = `OpenAI Codex (v1.0)\n\n› ${quote}\n\n• ${first}\n\n› next\n\n• ${second}\n\n› `;
    await loaded(other, thread);
    expect(await resolve()).toBe(path);
  });

  heldIt("takes no answer the pane's own conversation quoted, or its input box holds", async () => {
    otherFolderThread();
    const quote = `Quote: ${otherAnswer}`;
    ownThread([said("user_message", quote)]);
    foreground = picker;
    screen = `OpenAI Codex (v1.0)\n\n› ${quote}\n\n› `;
    await loaded(other, thread);
    expect(await resolve()).toBeNull();
    ownThread([said("user_message", "hi"), said("agent_message", "Hello.")]);
    screen = `OpenAI Codex (v1.0)\n\n› hi\n\n• Hello.\n\n› ${otherAnswer}`;
    expect(await resolve()).toBeNull();
  });

  heldIt("takes nothing but answers from the screen: no picker row, no prompt of a conversation not saved yet, no queued message or status", async () => {
    otherFolderThread();
    foreground = picker;
    await loaded(other);
    // the picker lists conversations by their first prompt, one of which quotes the loaded one
    screen = `  Resume a previous session\n\n  Updated     Branch  Conversation\n> 2 minutes  main    Quote: ${otherAnswer}\n  3 days      main    Something else`;
    expect(await resolve()).toBeNull();
    screen = `  >_ OpenAI Codex (v0.164.0)\n\n› Quote: ${otherAnswer}\n\n• Working (2s • esc to interrupt)\n\n› `;
    expect(await resolve()).toBeNull();
    screen = `  >_ OpenAI Codex (v0.164.0)\n\n› hi\n\n• Working (2s • esc to interrupt)\n\n• Queued follow-up inputs\n  ↳ Quote: ${otherAnswer}\n    ⇧← edit last queued message\n\n› `;
    expect(await resolve()).toBeNull();
    for (const row of [`${otherAnswer} (1m 05s • esc to interrupt)`, `${otherAnswer} (0s) · Reconnecting`, `${otherAnswer} and the rest of a long headl…  `]) {
      screen = `  >_ OpenAI Codex (v0.164.0)\n\n› Inspect the repository.\n\n• ${row}\n\n› `;
      expect(await resolve()).toBeNull();
    }
    // a tool's output whose first row is empty (herdr trims the marker's trailing space)
    screen = `  >_ OpenAI Codex (v0.164.0)\n\n• Running python3 emit-log.py\n  └\n    ${otherAnswer}\n\n› `;
    expect(await resolve()).toBeNull();
    screen = `  >_ OpenAI Codex (v0.164.0)\n\n• Questions 1/1 answered\n  • Which text?\n    answer: ${otherAnswer}\n\n› `;
    expect(await resolve()).toBeNull();
    screen = `  >_ OpenAI Codex (v0.164.0)\n\n• Questions 1/1 answered\n  • Which text?\n    note: ${otherAnswer}\n\n› `;
    expect(await resolve()).toBeNull();
  });

  heldIt("offers nothing while another loaded conversation may show an answer it has not written", async () => {
    const rollout = otherFolderThread();
    // Codex writes an answer once it is complete: this one's turn may be streaming on this screen
    const peer = "01a16b22-7e1f-7072-8897-ffffffffffff";
    const event = (payload: Record<string, unknown>, timestamp = new Date().toISOString()) => `${JSON.stringify({ timestamp, type: "event_msg", payload })}\n`;
    const prompt = { type: "item_completed", item: { type: "UserMessage", id: "prompt", content: [{ type: "text", text: "go" }] } };
    const running = elsewhereThread(peer, []);
    appendFileSync(running, event({ type: "task_started" }, "2026-01-01T00:00:00Z") + event(prompt, "2026-01-01T00:00:01Z") + event({ type: "turn_aborted" }, "2026-01-01T00:00:02Z"));
    foreground = picker;
    screen = `  >_ OpenAI Codex (v0.164.0)\n\n› go\n\n• ${otherAnswer}\n\n› `;
    await loaded(other, peer);
    expect(await resolve()).toBe(rollout);
    appendFileSync(running, event({ type: "task_started" }) + event(prompt));
    expect(await resolve()).toBeNull();
    appendFileSync(running, event({ type: "task_complete" }));
    expect(await resolve()).toBe(rollout);
    // one interrupted while it streamed never writes it, though its screen keeps it, after later turns too
    appendFileSync(running, event({ type: "task_started" }) + event(prompt) + event({ type: "turn_aborted" }));
    expect(await resolve()).toBeNull();
    appendFileSync(running, event({ type: "task_started" }) + event(prompt) + event({ type: "agent_message", message: "Understood." }) + event({ type: "task_complete" }));
    expect(await resolve()).toBeNull();
  });

  heldIt("offers nothing while another loaded conversation had a turn fail since it was loaded, as its screen keeps what it streamed", async () => {
    const rollout = otherFolderThread();
    const peer = "01a16b22-7e1f-7072-8897-ffffffffffff";
    const event = (payload: Record<string, unknown>, timestamp = new Date().toISOString()) => `${JSON.stringify({ timestamp, type: "event_msg", payload })}\n`;
    // Codex ends a failed turn as a completed one, with its error (core/src/tasks/mod.rs)
    const failed = (timestamp?: string) => event({ type: "task_complete", turn_id: "failed", last_agent_message: null, error: { message: "stream disconnected before completion" } }, timestamp);
    const failing = elsewhereThread(peer, []);
    appendFileSync(failing, event({ type: "task_started" }, "2026-01-01T00:00:00Z") + failed("2026-01-01T00:00:02Z"));
    foreground = picker;
    screen = `• ${otherAnswer}`;
    await loaded(other, peer);
    expect(await resolve()).toBe(rollout);
    appendFileSync(failing, event({ type: "task_started" }) + failed());
    expect(await resolve()).toBeNull();
    appendFileSync(failing, event({ type: "task_started" }) + event({ type: "agent_message", message: "Understood." })
      + event({ type: "task_complete", turn_id: "next", last_agent_message: "Understood." }));
    expect(await resolve()).toBeNull();
  });

  heldIt("leaves out the turn of a thread a codex exec run holds, as it shows an answer only once written", async () => {
    const rollout = otherFolderThread();
    const exec = "01a16b22-7e1f-7072-8897-ffffffffffff";
    elsewhereThread(exec, [{ type: "event_msg", payload: { type: "task_started" } }], "exec");
    foreground = picker;
    screen = `• ${otherAnswer}`;
    await loaded(other);
    const run = await loadedByExec(exec);
    expect(await resolve()).toBe(rollout);
    // the same thread resumed in a TUI (the picker lists exec runs too): its row still says exec
    run.kill();
    await run.exited;
    await loaded(exec);
    expect(await resolve()).toBeNull();
  });

  heldIt("offers nothing to a TUI of a remote app server, or without a Codex process", async () => {
    otherFolderThread();
    screen = `• ${otherAnswer}`;
    await loaded(other);
    foreground = [{ pid: 2147483647, argv: ["codex", "resume", "--remote", "ws://host:4500"] }];
    expect(await resolve()).toBeNull();
    foreground = [];
    expect(await resolve()).toBeNull();
  });

  heldIt("offers none of them past 32 loaded threads", async () => {
    otherFolderThread();
    screen = `• ${otherAnswer}`;
    foreground = picker;
    const many = Array.from({ length: 32 }, (_, index) => `01a16b22-7e1f-7072-8897-${String(index).padStart(12, "0")}`);
    const db = new Database(join(home, "state_5.sqlite"));
    db.transaction(() => {
      for (const id of many) {
        const rollout = join(home, "sessions", `rollout-${id}.jsonl`);
        writeFileSync(rollout, `${JSON.stringify({ type: "session_meta", payload: { id, cwd: join(root, "elsewhere") } })}\n`);
        db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 2, 2, 'cli')").run(id, rollout, join(root, "elsewhere"));
      }
    })();
    db.close();
    await loaded(other, ...many);
    expect(await resolve()).toBeNull();
  });

  it.skipIf(process.platform !== "linux")("counts a loaded thread one read of the kernel's lock table left out", async () => {
    // the kernel hands /proc/locks out a page at a time, and a lock another process takes or drops
    // between two pages moves the lines after it: a read may leave a held lock out (#2046, #1965)
    const rollout = otherFolderThread();
    foreground = picker;
    screen = `• ${otherAnswer}`;
    const peer = "01a16b22-7e1f-7072-8897-dddddddd0b00";
    elsewhereThread(peer, [otherAnswer]);
    const holder = await loaded(other, peer);
    // the table as the kernel has it for these two locks, built here: a real read may tear too
    const line = (index: number, id: string) => {
      const ino = statSync(join(home, "thread-writer-locks", `${id}.lock`), { bigint: true }).ino.toString();
      return `${index}: FLOCK  ADVISORY  WRITE ${holder.pid} 00:00:${ino} 0 EOF`;
    };
    const whole = `${line(1, other)}\n${line(2, peer)}\n`;
    const withoutPeer = `${line(1, other)}\n`;
    const readFile = fs.readFileSync;
    const tearing = async (torn: number): Promise<{ found: string | null; reads: number }> => {
      let reads = 0;
      using _spy = spyOn(fs, "readFileSync").mockImplementation(((file: string, options: "utf8") => {
        if (file !== "/proc/locks") return readFile(file, options);
        reads += 1;
        return reads > torn ? whole : withoutPeer;
      }) as typeof fs.readFileSync);
      return { found: await resolve(), reads };
    };
    expect(await tearing(0)).toEqual({ found: null, reads: 1 });
    expect(await tearing(Infinity)).toEqual({ found: rollout, reads: 3 });
    expect(await tearing(1)).toEqual({ found: null, reads: 2 });
    expect(await tearing(2)).toEqual({ found: null, reads: 3 });
    const readDirectory = fs.readdirSync;
    let listings = 0;
    using _late = spyOn(fs, "readdirSync").mockImplementation(((directory: string, ...rest: unknown[]) => {
      const names = (readDirectory as (path: string, ...more: unknown[]) => string[])(directory, ...rest);
      if (directory !== `/proc/${holder.pid}/fd` || ++listings > 1) return names;
      return names.filter((descriptor) => {
        try { return !fs.readlinkSync(`${directory}/${descriptor}`).endsWith(`${peer}.lock`); } catch { return true; }
      });
    }) as typeof fs.readdirSync);
    expect(await tearing(1)).toEqual({ found: null, reads: 2 });
  }, 20_000);
});

it("does not guess a session when argv and proc data are unavailable", async () => {
  foreground = [{ pid: 2147483647, name: "codex" }];
  expect(await resolve()).toBeNull();
});

it("does not trust the Codex name when recovered argv belongs to another executable", async () => {
  foreground = [{ pid: process.pid, name: "codex" }];
  expect(await resolve()).toBeNull();
});

it("resumes the native executable alias only until a newer interactive thread starts", async () => {
  foreground = [{ pid: 2147483647, argv: ["/home/user/.local/bin/codex.opencodex-real", "resume", thread] }];
  expect(await resolve()).toBe(path);
  addThread("01a0c7a1-56d9-7e20-9f08-f7a2d973bc02", join(home, "sessions", "missing.jsonl"), root, 2);
  expect(await resolve()).toBeNull();
});

const shortPrompt = "Check fixture";
const shortAnswer = "The fixture is ready for inspection.";
const shortScreen = `OpenAI Codex (v1.0)\n\n› ${shortPrompt}\n\n• ${shortAnswer}\n\n› `;
const shortIt = it.skipIf(process.platform !== "linux" && process.platform !== "darwin");

function shortRollout(file: string, prompt = shortPrompt, reply = shortAnswer): void {
  writeFileSync(file, [
    { type: "session_meta", payload: { id: thread, cwd: root } },
    { type: "event_msg", payload: { type: "user_message", message: prompt } },
    { type: "event_msg", payload: { type: "agent_message", message: reply } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

async function shortSession(milliseconds = true, cwd = root): Promise<number> {
  const child = await runningCodex(false, { ...process.env, CODEX_HOME: home });
  foreground = [{ pid: child.pid, argv: [join(root, "codex")] }];
  const started = processStartedAt(child.pid);
  if (started === null) throw new Error("fixture process start is unavailable");
  const created = Math.max(
    Math.ceil(Date.now() / 1000) * 1000,
    Math.ceil((started + 1000) / 1000) * 1000 + 1000,
  );
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("ALTER TABLE threads ADD COLUMN first_user_message TEXT");
  if (milliseconds) db.exec("ALTER TABLE threads ADD COLUMN created_at_ms INTEGER");
  db.query("UPDATE threads SET cwd = ?, created_at = ?, first_user_message = ?")
    .run(cwd, Math.floor(created / 1000), shortPrompt);
  if (milliseconds) db.query("UPDATE threads SET created_at_ms = ?").run(created);
  db.close();
  shortRollout(path);
  screen = shortScreen;
  return created;
}

function addShortThread(id: string, file: string, created: number, prompt = "Other fixture", source = "cli", role: string | null = null, archived = 0): void {
  editThreads("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, file, root, archived, role, Math.floor(created / 1000), 2, source, prompt, created);
}

const fixturePane = (id: string, cwd = root) => ({
  pane_id: id, workspace_id: root, tab_id: root, terminal_id: id,
  agent: "codex" as const, agent_status: "working" as const, cwd, focused: false, revision: 0,
});

async function displayFixture(peerQuestion = "What is six times seven?") {
  const original = "What is six times seven?";
  const otherId = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc02";
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("DELETE FROM threads");
  for (const id of [thread, otherId]) {
    const question = id === thread ? original : peerQuestion;
    const file = join(home, "sessions", `rollout-2026-12-14T00-00-00-${id}.jsonl`);
    writeFileSync(file, [
      { type: "session_meta", payload: { id, cwd: root, source: "cli" } },
      said("user_message", question),
      { type: "event_msg", payload: { type: "item_completed", turn_id: "a", item: { type: "UserMessage", content: [{ type: "input_text", text: question }] } } },
      said("agent_message", "42"),
      { type: "event_msg", payload: { type: "task_complete", turn_id: "a", last_agent_message: "42" } },
    ].map(entry => JSON.stringify(entry)).join("\n") + "\n");
    db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, 1, 'cli')").run(id, file, root);
    if (id === thread) path = fs.realpathSync(file);
  }
  db.close();
  const { pid } = await runningCodex(true, { ...process.env, CODEX_HOME: home });
  foreground = [{ pid, argv: [join(root, "codex"), "resume", thread] }];
  screen = `>_ OpenAI Codex (v0.177.4)\n\n› ${original}\n\n• 42\n\n  Worked for <1s • 07:36\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · /tmp/work`;
  const pane = { ...fixturePane(root), agent_status: "idle" as const };
  const hint = { pid, threadId: thread, time: Math.floor(Date.now() / 1000) };
  return { pane, hint, otherId, peer: join(home, "sessions", `rollout-2026-12-14T00-00-00-${otherId}.jsonl`) };
}

heldIt("shows a corroborated recovery hint only in Chat and drops a page when the report changes during the read", async () => {
  const { pane, hint } = await displayFixture();
  const current = { ...pane, terminal_id: "t1" };
  const snapshot = spyOn(herdr, "sessionSnapshot").mockResolvedValue({ ...labelledSnapshot(), panes: [current] });
  const here = spyOn(runtime, "capabilities").mockReturnValue(runtime.HERDR_CORE);
  const stream = watchCodexResume(root, current.terminal_id);
  const token = "0".repeat(32);
  const report = resumeReport({ ...hint, argv: ["/bin/codex", "resume", thread], cwd: root }, token)!;
  const clear = resumeReport({ ...hint, clear: true }, token)!;
  const unavailable = { message: "no_session_path" };
  try {
    await loaded(thread);
    expect(await paneConversation(root, home)).toMatchObject({ source: "codex-transcript", screen: true });
    stream.feed(report);
    const answer = await paneConversation(root, home);
    expect(answer).toMatchObject({ source: "codex-transcript", screen: true });
    expect(answer.turns).toHaveLength(2);
    expect(answer.history_id).toBe(pages.transcriptPage("codex-transcript", path, {}, home).history_id);
    await expect(paneTranscript(root, home)).rejects.toMatchObject(unavailable);
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    const read = pages.transcriptPage;
    const page = spyOn(pages, "transcriptPage").mockImplementationOnce((...args) => {
      const value = read(...args);
      stream.feed(clear + report);
      return value;
    });
    try {
      await expect(paneConversation(root, home)).rejects.toMatchObject(unavailable);
      expect(page).toHaveBeenCalledTimes(1);
    } finally { page.mockRestore(); }
    here.mockReturnValue(runtime.HERDR);
    expect(await paneConversation(root, home)).toMatchObject({ source: "codex-transcript", screen: true });
    here.mockReturnValue(runtime.HERDR_CORE);
    stream.feed(clear);
    await expect(paneConversation(root, home)).rejects.toMatchObject(unavailable);
    stream.reset();
    await expect(paneConversation(root, home)).rejects.toMatchObject(unavailable);
    const replacement = await runningCodex(false, { ...process.env, CODEX_HOME: home });
    foreground = [{ pid: replacement.pid, argv: ["codex", "--yolo"] }];
    expect((await paneConversation(root, home)).turns).toHaveLength(2);
    stream.reset();
    expect((await paneConversation(root, home)).turns).toHaveLength(2);
  } finally {
    stream.close();
    here.mockRestore();
    snapshot.mockRestore();
  }
});

heldIt("uses a Codex resume hint only for display when one of two identical saved exchanges is loaded", async () => {
  const { pane, hint, otherId } = await displayFixture();
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
  await loaded(thread);
  expect(await resolve()).toBeNull();
  expect(await codexDisplayRollout(pane, hint, home)).toEqual({ path, home, birth: processStart.processStartIdentity(hint.pid)!, pid: hint.pid });
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
  expect(await codexDisplayRollout(pane, { ...hint, threadId: otherId }, home)).toBeNull();
  await loaded(otherId);
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
});

heldIt("keeps identical loaded Codex sessions separate using an explicit thread-id status line for display only", async () => {
  const { pane, hint, otherId, peer } = await displayFixture();
  await loaded(thread, otherId);
  const args = ["codex", "-c", 'tui.status_line=["thread-id"]'];
  foreground = [{ pid: hint.pid, argv: args }];
  screen = screen.replace("gpt-5.4 default · /tmp/work", otherId + "\n  ← for agents · ? for shortcuts");
  expect(await codexDisplayRollout(pane, null, home)).toMatchObject({ path: fs.realpathSync(peer) });
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
  for (const option of ['tui.status_line=["thread-name"]', 'tui.status_line_provider.tool="other"', "tui={}"]) {
    foreground = [{ pid: hint.pid, argv: [...args, "--config", option] }];
    expect(await codexDisplayRollout(pane, null, home)).toBeNull();
  }
  writeFileSync(join(home, "config.toml"), '[tui]\nstatus_line = ["thread-id"]');
  foreground = [{ pid: hint.pid, argv: ["codex", "-c", "tui.animations=false"] }];
  expect(await codexDisplayRollout(pane, null, home)).toMatchObject({ path: fs.realpathSync(peer) });
});

heldIt("identifies a unique completed exchange across panes without a report, including late and non-reporting launches", async () => {
  const { pane, hint, otherId, peer } = await displayFixture("What is seven multiplied by six?");
  await loaded(thread, otherId);
  expect(await codexDisplayRollout(pane, hint, home)).toMatchObject({ path, pid: hint.pid });
  expect(await codexDisplayRollout(pane, { ...hint, threadId: otherId }, home)).toBeNull();
  for (const args of [[], ["--yolo"], ["-s", "workspace-write"], ["resume", otherId],
    ["Explain this repository"], ["resume", otherId, "review"], ["--", "exec"], ["-C", "review", "Explain this repository"]]) {
    foreground = [{ pid: hint.pid, argv: ["codex", ...args] }];
    expect(await codexDisplayRollout(pane, null, home), args.join(" ")).toMatchObject({ path, pid: hint.pid });
  }
  screen = screen.replace("What is six times seven?", "What is seven multiplied by six?");
  expect(await codexDisplayRollout(pane, null, home)).toMatchObject({ path: fs.realpathSync(peer) });
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
});

heldIt("keeps an identical loaded peer ambiguous even with a resume ID, and checks the live rows", async () => {
  const { pane, hint, otherId } = await displayFixture();
  await loaded(thread);
  const read = spyOn(herdr, "paneRead").mockImplementation(async ({ source }) =>
    ({ source, text: source === "detection" ? screen : "", truncated: false }) as Awaited<ReturnType<typeof herdr.paneRead>>);
  try {
    expect(await codexDisplayRollout(pane, null, home)).toMatchObject({ path });
    const short = { ...pane, scroll: { viewport_rows: 4, max_offset_from_bottom: 20, offset_from_bottom: 0 } };
    expect(await codexDisplayRollout(short, null, home)).toBeNull();
  } finally { read.mockRestore(); }
  await loaded(otherId);
  expect(await codexDisplayRollout(pane, null, home)).toBeNull();
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
});

heldIt("checks unfinished peers for a conflicting or missing prompt before showing a completed turn", async () => {
  const { pane, hint, otherId, peer } = await displayFixture("Other question");
  await loaded(thread, otherId);
  const start = JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "b" } }) + "\n";
  const ask = (text: string) => JSON.stringify({ type: "event_msg", payload: { type: "item_completed", turn_id: "b", item: { type: "UserMessage", content: [{ type: "input_text", text }] } } }) + "\n";
  appendFileSync(peer, start);
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
  const size = statSync(peer).size;
  appendFileSync(peer, ask("Unrelated work"));
  expect(await codexDisplayRollout(pane, null, home)).toMatchObject({ path });
  truncateSync(peer, size);
  appendFileSync(peer, ask("What is six times seven?"));
  expect(await codexDisplayRollout(pane, null, home)).toBeNull();
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
});

heldIt("rejects a Codex resume hint from another process, generation, store or backend", async () => {
  const { pane, hint } = await displayFixture();
  await loaded(thread);
  expect(await codexDisplayRollout(pane, { ...hint, pid: hint.pid + 1 }, home)).toBeNull();
  expect(await codexDisplayRollout(pane, { ...hint, time: hint.time - 60 }, home)).toBeNull();
  expect(await codexDisplayRollout(pane, hint, join(root, "another"))).toBeNull();
  expect(await codexDisplayProcess(pane, home)).toMatchObject({ pid: hint.pid, home });
  expect(await codexDisplayProcess({ ...pane, agent: "claude" }, home)).toBeNull();
  for (const args of [["-s", "workspace-write", "exec", "hello"], ["--yolo", "review"], ["-C", "resume", "app-server"],
    ["--model=custom", "e", "hello"], ["--unknown", "exec"], ["mcp-server"]]) {
    foreground = [{ pid: hint.pid, argv: ["codex", ...args] }];
    expect(await codexDisplayProcess(pane, home), args.join(" ")).toBeNull();
  }
  foreground = [{ pid: hint.pid, argv: ["codex", "--remote", "unix:///tmp/elsewhere"] }];
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
});

heldIt("matches an active Codex prompt to its open turn, withholding drafts and ambiguous questions", async () => {
  const { pane, hint, peer, otherId } = await displayFixture("An unrelated question");
  await loaded(thread, otherId);
  const busy = { ...pane, agent_status: "working" as const };
  const question = "Check the deployment notes for this workspace";
  const append = (file: string) => appendFileSync(file, [
    { type: "event_msg", payload: { type: "task_started", turn_id: "b" } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: "b", item: { type: "UserMessage", content: [{ type: "input_text", text: question }] } } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  screen = `› ${question}\n\n• Working (1s • esc to interrupt)\n\n› Ask Codex to do anything\n\n  gpt-5.4 default · /tmp/work`;
  expect(await codexDisplayRollout(busy, null, home)).toBeNull();
  append(path);
  expect(await codexDisplayRollout(busy, null, home)).toMatchObject({ path });
  const tip = "  └ Tip: Visit the OpenAI Developer Community\n    to share ideas with other Codex users.";
  const working = [
    "› Check the deployment notes", "  for this workspace", "", "• Checking now.", "  More words.", "    ▸ Ran 4 commands", "",
    "• Working (1m 15s • esc to interrupt)", tip, "", "› Ask Codex to do anything", "",
    "  GPT-6.3-Astra xhigh fast · folder", "  ← for agents · ? for shortcuts",
  ].join("\n");
  for (const changed of [
    working.replace("for this workspace", "for another workspace"),
    working.replace("for this workspace", ""),
    working.replace("• Checking now.", "• Queued follow-up inputs"),
    working.replace("  More words.", "  ↳ another prompt"),
    working.replace("• Checking now.", "Unrecognized panel"),
    working.replace("• Checking now.", "• Done.\n  Worked for 2s • 07:36"),
    working.replace("└ Tip:", "↳"),
  ]) {
    screen = changed;
    expect(await codexDisplayRollout(busy, null, home), changed).toBeNull();
  }
  screen = working.replace(tip, "");
  expect(await codexDisplayRollout(busy, null, home)).toMatchObject({ path });
  screen = working;
  expect(await codexDisplayRollout(busy, null, home)).toMatchObject({ path });
  const end = statSync(path).size;
  appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: "b", last_agent_message: "done" } })
    + "\n" + JSON.stringify(said("user_message", "new question")) + "\n");
  expect(await codexDisplayRollout(busy, null, home)).toBeNull();
  truncateSync(path, end);
  const active = screen;
  screen = active.replace("Ask Codex to do anything", "unsent draft");
  expect(await codexDisplayRollout(busy, hint, home)).toBeNull();
  screen = active;
  append(peer);
  expect(await codexDisplayRollout(busy, hint, home)).toBeNull();
});

heldIt("refuses an idle Codex resume hint without the exact completed exchange on the live screen", async () => {
  const { pane, hint } = await displayFixture();
  await loaded(thread);
  const full = screen;
  for (const changed of ["", full.replace("42", "43"), full.replace("six", "seven"), full.replace("› Ask Codex to do anything", "› a draft"),
    full + "\n  Side from main thread · ^/ to switch", full + "    │ Other column"]) {
    screen = changed;
    expect(await codexDisplayRollout(pane, hint, home), changed).toBeNull();
  }
  screen = full;
  appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "b" } }) + "\n");
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
  appendFileSync(path, JSON.stringify({ type: "event_msg", payload: { type: "turn_aborted", turn_id: "b" } }) + "\n");
  expect(await codexDisplayRollout(pane, hint, home)).toBeNull();
});

function copiedCodexHome(): string {
  const otherHome = join(root, "other-codex-home");
  mkdirSync(otherHome);
  fs.copyFileSync(join(home, "state_5.sqlite"), join(otherHome, "state_5.sqlite"));
  return otherHome;
}

async function startPeer(codexHome: string, shown: string, args: string[] = []) {
  const peer = await runningCodex(false, { ...process.env, CODEX_HOME: codexHome });
  foregrounds.set("peer", [{ pid: peer.pid, argv: [join(root, "codex"), ...args] }]);
  peerScreens.set("peer", shown);
}

const resolveBesidePeer = () => transcriptPath(root, root, home, [fixturePane(root), fixturePane("peer")]);

shortIt("ignores a same-directory peer that uses another Codex home", async () => {
  await shortSession();
  await startPeer(copiedCodexHome(), "Working…");
  expect(await resolveBesidePeer()).toBe(path);
});

shortIt("ignores a default-home peer beside an isolated Codex profile", async () => {
  await shortSession();
  const userHome = join(root, "other-user");
  mkdirSync(join(userHome, ".codex"), { recursive: true });
  fs.copyFileSync(join(home, "state_5.sqlite"), join(userHome, ".codex", "state_5.sqlite"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "CODEX_HOME"));
  const peer = await runningCodex(false, { ...env, HOME: userHome });
  foregrounds.set("peer", [{ pid: peer.pid, argv: [join(root, "codex")] }]);
  peerScreens.set("peer", shortScreen);
  expect(await resolveBesidePeer()).toBe(path);
});

shortIt("keeps a peer sharing the selected native database through a symlink ambiguous", async () => {
  await shortSession();
  const otherHome = join(root, "other-codex-home");
  mkdirSync(otherHome);
  symlinkSync(join(home, "state_5.sqlite"), join(otherHome, "state_5.sqlite"));
  await startPeer(otherHome, shortScreen);
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("takes no short answer for an unlabelled pane while an unlabelled peer on the same store shows it too", async () => {
  await shortSession();
  unlabelled = true;
  await startPeer(home, shortScreen);
  const pane = (pane_id: string) => ({ pane_id, workspace_id: root, tab_id: root, terminal_id: pane_id, agent_status: "working" as const, cwd: root, focused: false, revision: 0 });
  expect(await transcriptPath(root, root, home, [pane(root), pane("peer")])).toBeNull();
});

shortIt("compares the selected and actual databases through different Codex homes", async () => {
  await shortSession();
  const actualHome = join(root, "actual-codex-home");
  mkdirSync(actualHome);
  symlinkSync(join(home, "state_5.sqlite"), join(actualHome, "state_5.sqlite"));
  const own = await runningCodex(false, { ...process.env, CODEX_HOME: actualHome });
  foreground = [{ pid: own.pid, argv: [join(root, "codex")] }];
  await startPeer(copiedCodexHome(), "Working…");
  expect(await resolveBesidePeer()).toBe(path);
});

for (const database of ["missing", "directory"]) {
  shortIt(`keeps a peer with a ${database} native database competitive`, async () => {
    await shortSession();
    const otherHome = join(root, "other-codex-home");
    mkdirSync(otherHome);
    const file = join(otherHome, "state_5.sqlite");
    if (database === "directory") mkdirSync(file);
    await startPeer(otherHome, shortScreen);
    expect(await resolveBesidePeer()).toBeNull();
  });
}

for (const remote of [["--remote", "ws://fixture.invalid:4500"], ["--remote=ws://fixture.invalid:4500"]]) {
  shortIt(`keeps a remote peer ambiguous with ${remote[0]}`, async () => {
    await shortSession();
    await startPeer(copiedCodexHome(), shortScreen, remote);
    expect(await resolveBesidePeer()).toBeNull();
  });

  shortIt(`keeps local peers ambiguous when this pane uses ${remote[0]}`, async () => {
    await shortSession();
    foreground[0]!.argv = [join(root, "codex"), ...remote];
    await startPeer(copiedCodexHome(), shortScreen);
    expect(await resolveBesidePeer()).toBeNull();
  });
}

shortIt("keeps a peer ambiguous while any of its Codex processes shares the selected store", async () => {
  await shortSession();
  const otherHome = copiedCodexHome();
  const elsewhere = await runningCodex(false, { ...process.env, CODEX_HOME: otherHome });
  const shared = await runningCodex(false, { ...process.env, CODEX_HOME: home });
  foregrounds.set("peer", [elsewhere, shared].map((child) => ({ pid: child.pid, argv: [join(root, "codex")] })));
  peerScreens.set("peer", "Working…");
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("keeps a peer ambiguous while one of its foreground processes cannot be read", async () => {
  await shortSession();
  const otherHome = copiedCodexHome();
  const elsewhere = await runningCodex(false, { ...process.env, CODEX_HOME: otherHome });
  foregrounds.set("peer", [{ pid: elsewhere.pid, argv: [join(root, "codex")] }, { pid: 2147483647 }]);
  peerScreens.set("peer", "Working…");
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("keeps peers ambiguous while one of this pane's foreground processes cannot be read", async () => {
  await shortSession();
  foreground.push({ pid: 2147483647 });
  await startPeer(copiedCodexHome(), "Working…");
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("keeps peers ambiguous while any of this pane's Codex processes uses another store", async () => {
  await shortSession();
  const otherHome = copiedCodexHome();
  const own = await runningCodex(false, { ...process.env, CODEX_HOME: otherHome });
  foreground.push({ pid: own.pid, argv: [join(root, "codex")] });
  await startPeer(otherHome, "Working…");
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("keeps a peer with an inaccessible environment ambiguous", async () => {
  await shortSession();
  foregrounds.set("peer", [{ pid: 2147483647, argv: [join(root, "codex")] }]);
  peerScreens.set("peer", "Working…");
  expect(await resolveBesidePeer()).toBeNull();
});

for (const spelling of ["same", "trailing slash", "symlink"]) {
  shortIt(`keeps a same-store peer ambiguous through its ${spelling} path`, async () => {
    await shortSession();
    const alias = join(root, "codex-alias");
    if (spelling === "symlink") symlinkSync(home, alias, "dir");
    const peerHome = spelling === "symlink" ? alias : spelling === "trailing slash" ? `${home}/` : home;
    await startPeer(peerHome, "Working…");
    expect(await resolveBesidePeer()).toBeNull();
  });
}

shortIt("keeps peers ambiguous when the selected store differs from the pane's actual store", async () => {
  await shortSession();
  const otherHome = copiedCodexHome();
  const own = await runningCodex(false, { ...process.env, CODEX_HOME: otherHome });
  foreground = [{ pid: own.pid, argv: [join(root, "codex")] }];
  await startPeer(home, "Working…");
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("resolves one submitted short exchange without keeping a screenless binding", async () => {
  await shortSession();
  expect(await resolve()).toBe(path);
  screen = "• The fixture is ready for inspection.";
  expect(await resolve()).toBeNull();
});

shortIt("resolves a submitted hello and short reply without requiring a longer answer", async () => {
  await shortSession();
  editThreads("UPDATE threads SET first_user_message = 'hello'");
  shortRollout(path, "hello");
  screen = shortScreen.replace(shortPrompt, "hello");
  expect(await resolve()).toBe(path);
});

async function olderNeighbor(reply = "A different short reply.") {
  const created = await shortSession();
  const other = join(home, "sessions", "other.jsonl");
  shortRollout(other, "Other fixture", reply);
  addShortThread("other", other, created - 60_000);
  return other;
}

shortIt("resolves its exact first exchange beside a different same-directory conversation", async () => {
  await olderNeighbor();
  expect(await resolve()).toBe(path);
  peerScreens.set("peer", "OpenAI Codex (v1.0)\n› Other fixture\n• A different short reply.\n› ");
  expect(await resolveBesidePeer()).toBe(path);
});

shortIt("resolves a short first exchange beside a conversation Codex compressed (.jsonl.zst)", async () => {
  const other = await olderNeighbor();
  writeFileSync(`${other}.zst`, Bun.zstdCompressSync(fs.readFileSync(other)));
  rmSync(other);
  expect(await resolve()).toBe(path);
});

shortIt("rejects unknown or matching peer screens when a header has scrolled away", async () => {
  await shortSession();
  for (const peer of [shortScreen.replace("OpenAI Codex (v1.0)\n", ""), "", "Working…", new Error("fixture pane disappeared")]) {
    peerScreens.set("peer", peer);
    expect(await resolveBesidePeer()).toBeNull();
  }
});

shortIt("accepts a headerless peer only with a substantial match to a different conversation", async () => {
  await olderNeighbor(answer);
  peerScreens.set("peer", `› Other fixture\n• ${answer}\n› `);
  expect(await resolveBesidePeer()).toBe(path);
  for (const mixed of [
    `${shortScreen}\n• ${answer}`,
    `${shortScreen.replace("OpenAI Codex (v1.0)\n", "")}\n• ${answer}`,
    `• ${answer}\n${shortScreen.replace("OpenAI Codex (v1.0)\n", "")}`,
  ]) {
    peerScreens.set("peer", mixed);
    expect(await resolveBesidePeer()).toBeNull();
  }
});

shortIt("leaves a short first exchange undecided while the title offers another folder's conversation with the same one (#896)", async () => {
  await shortSession();
  expect(await resolve()).toBe(path);
  otherFolderThread([{ type: "user_message", message: shortPrompt }, { type: "agent_message", message: shortAnswer }]);
  title = `${shortPrompt} | elsewhere | ${other}`;
  expect(await resolve()).toBeNull();
});

shortIt("rejects a thread made before its process could have started, and takes one made as it starts", async () => {
  await shortSession();
  // Put the start at a second boundary, independently of btime/ps rounding or fixture setup time.
  const started = 1_001_000;
  using _bound = spyOn(processStart, "processStartLowerBound").mockReturnValue(started);
  const setCreated = (created: number) => {
    editThreads("UPDATE threads SET created_at = ?, created_at_ms = ?", Math.floor(created / 1000), created);
  };
  setCreated(started - 1);
  expect(await resolve()).toBeNull();
  setCreated(started);
  expect(await resolve()).toBe(path);
});

shortIt("takes a seconds-only thread made in its process's second", async () => {
  await shortSession(false);
  expect(await resolve()).toBe(path); // creation is strictly after process start
  using bound = spyOn(processStart, "processStartLowerBound");
  editThreads("UPDATE threads SET created_at = 1000");
  for (const started of [1_000_000, 1_000_999]) {
    bound.mockReturnValue(started);
    expect(await resolve()).toBe(path);
  }
  bound.mockReturnValue(1_001_000);
  expect(await resolve()).toBeNull();
});


const peerThread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc09";
const peerPrompt = "explain the cache layer";
const peerAnswer = "The cache layer keeps each rendered page for ten minutes, keyed by its route and the user's locale, and evicts the oldest first.";

function peerNewThread(created: number, reply = peerAnswer): string {
  const file = join(home, "sessions", `rollout-${peerThread}.jsonl`);
  writeFileSync(file, [
    { type: "session_meta", payload: { id: peerThread, cwd: root } },
    { type: "event_msg", payload: { type: "user_message", message: peerPrompt } },
    { type: "event_msg", payload: { type: "agent_message", message: reply } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  addShortThread(peerThread, file, created, peerPrompt);
  return file;
}

const peerScreenOf = (reply: string) => `OpenAI Codex (v1.0)\n\n› ${peerPrompt}\n\n• ${reply}\n\n› `;

shortIt("leaves out a thread another pane shows a long answer of below its first prompt, and keeps it theirs", async () => {
  const created = await shortSession();
  peerNewThread(created + 1000);
  peerScreens.set("peer", peerScreenOf(peerAnswer));
  const panes = [fixturePane(root), fixturePane("peer")];
  expect(await transcriptPath(root, root, home, panes)).toBe(path);
  expect(await transcriptPath(root, root, home, panes)).toBe(path);
});

// Read without its tip, a peer's linked reply claims this folder's thread for that pane; not while a loaded conversation of
// another folder, which the peer may show, ends on that reply quoting the tip
for (const quoted of [false, true]) shortIt(`${quoted ? "claims no thread" : "claims the thread"} for another pane from a linked reply above a Codex tip${quoted ? " that a loaded conversation quotes" : ""} (#5564)`, async () => {
  await shortSession();
  // both threads made after this Codex started, in a second before the claim: a binding made then is not older than either
  const created = processStartedAt(foreground[0]!.pid)! + 50;
  editThreads("UPDATE threads SET created_at = ?, created_at_ms = ? WHERE id = ?", Math.floor(created / 1000), created, thread);
  const reply = "The local server is ready. [http://127.0.0.1:4317](http://127.0.0.1:4317) is the address.\n\nUse a development account to sign in.";
  const theirs = join(home, "sessions", `rollout-${peerThread}.jsonl`);
  writeFileSync(theirs, [
    { type: "session_meta", payload: { id: peerThread, cwd: root } },
    { type: "event_msg", payload: { type: "user_message", message: peerPrompt } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: "turn-0", item: { type: "UserMessage", content: [{ type: "input_text", text: peerPrompt }] } } },
    { type: "event_msg", payload: { type: "agent_message", message: reply } },
    { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-0", last_agent_message: reply } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  addShortThread(peerThread, theirs, created, peerPrompt);
  await Bun.sleep(Math.max(0, (Math.floor(created / 1000) + 1) * 1000 + 20 - Date.now()));
  peerScreens.set("peer", [`› ${peerPrompt}`, "", "• The local server is ready. http://127.0.0.1:4317 (http://127.0.0.1:4317) is the address.", "",
    "  Use a development account to sign in.", "  └ Tip: Use /fork to branch the current chat into a new one.", "", "  Worked for 12s • 7:05 PM", "",
    "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n"));
  const quoting = "01a16b22-7e1f-7072-8897-d5e46a0d5f9b";
  elsewhereThread(quoting, [
    { type: "event_msg", payload: { type: "user_message", message: peerPrompt } },
    { type: "event_msg", payload: { type: "agent_message", message: quoted ? `${reply}\n└ Tip: Use /fork to branch the current chat into a new one.` : "Another answer entirely." } },
  ]);
  await loaded(quoting);
  await resolveBesidePeer();
  if (quoted) expect(await codexOpenRollout("peer", root, home)).not.toBe(theirs);
  else expect(await codexOpenRollout("peer", root, home)).toBe(theirs);
});

shortIt("does not keep a screen claim from a tmux peer with no attachment proof", async () => {
  const created = await shortSession();
  const peerRollout = peerNewThread(created + 1000);
  const panes = [fixturePane(root), fixturePane("peer")];
  foregrounds.set("peer", [{ pid: 2147483647, argv: ["tmux", "attach"] }]);
  peerScreens.set("peer", peerScreenOf(peerAnswer));
  using _attachment = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue(null);
  expect(await transcriptPath(root, root, home, panes)).toBe(path);
  peerScreens.set("peer", "");
  // Only the direct pane now reports the newest thread. Its background lookup has no screen
  // to match, so a leftover binding to the tmux pane would block reading the report.
  reportedSession = { source: "fixture", agent: "codex", kind: "path", value: peerRollout };
  screen = "";
  expect(await codexOpenRollout(root, root, home)).toBe(peerRollout);
});

shortIt("leaves out the rollout herdr reports for another pane", async () => {
  const created = await shortSession();
  const theirs = peerNewThread(created + 1000, "ok");
  peerScreens.set("peer", peerScreenOf("ok"));
  const peer = { ...fixturePane("peer"), agent_session: { source: "herdr:codex", agent: "codex", kind: "path", value: theirs } };
  expect(await transcriptPath(root, root, home, [fixturePane(root), peer])).toBe(path);
});

shortIt("leaves out its only new thread when herdr reports it for another pane", async () => {
  await shortSession();
  peerScreens.set("peer", "OpenAI Codex (v1.0)\n› Other fixture\n• A different short reply.\n› ");
  const peer = { ...fixturePane("peer"), agent_session: { source: "herdr:codex", agent: "codex", kind: "path", value: path } };
  expect(await transcriptPath(root, root, home, [fixturePane(root), peer])).toBeNull();
  expect(await resolveBesidePeer()).toBe(path);
});

shortIt("still cannot tell when nothing ties the other thread to another pane", async () => {
  const created = await shortSession();
  peerNewThread(created + 1000, "ok");
  peerScreens.set("peer", peerScreenOf("ok"));
  expect(await resolveBesidePeer()).toBeNull();
});


it("tells the first-started pane's thread once the later pane shows its own first exchange", async () => {
  const starts = new Map([[900001, 1_000_000], [900002, 1_005_000]]);
  using _bound = spyOn(processStart, "processStartLowerBound").mockImplementation((pid) => starts.has(pid) ? starts.get(pid)! : null);
  const db = new Database(join(home, "state_5.sqlite"));
  db.exec("ALTER TABLE threads ADD COLUMN first_user_message TEXT");
  db.exec("ALTER TABLE threads ADD COLUMN created_at_ms INTEGER");
  db.query("UPDATE threads SET created_at = 1001, created_at_ms = 1001300, first_user_message = ?").run(shortPrompt);
  db.close();
  shortRollout(path);
  const theirs = join(home, "sessions", "rollout-bravo.jsonl");
  writeFileSync(theirs, [
    { type: "session_meta", payload: { id: "bravo", cwd: root } },
    { type: "event_msg", payload: { type: "user_message", message: "Reply with exactly one word: bravo" } },
    { type: "event_msg", payload: { type: "agent_message", message: "bravo" } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  addShortThread("bravo", theirs, 1_006_700, "Reply with exactly one word: bravo");
  foregrounds.set(root, [{ pid: 900001, argv: [join(root, "codex")] }]);
  foregrounds.set("peer", [{ pid: 900002, argv: [join(root, "codex")] }]);
  screen = shortScreen;
  const bravo = "OpenAI Codex (v1.0)\n\n› Reply with exactly one word: bravo\n\n• bravo\n\n› ";
  peerScreens.set("peer", bravo);
  const panes = [fixturePane(root), fixturePane("peer")];
  expect(await transcriptPath(root, root, home, panes)).toBe(path);
  expect(await transcriptPath("peer", root, home, panes)).toBe(theirs);

  starts.delete(900002);
  expect(await transcriptPath(root, root, home, panes)).toBeNull();
  starts.set(900002, 1_005_000);
  peerScreens.set("peer", "› Reply with exactly one word: bravo\n\n• bravo\n\n› ");
  expect(await transcriptPath(root, root, home, panes)).toBeNull();
  peerScreens.set("peer", bravo);
  screen = bravo;
  expect(await transcriptPath(root, root, home, panes)).toBeNull();
  screen = `${shortScreen}Reply with exactly one word: bravo\n\n• bravo\n\n› `;
  expect(await transcriptPath(root, root, home, panes)).toBe(path);
});

shortIt("claims nothing for a long answer another pane shows under some other prompt (pasted, quoted)", async () => {
  const created = await shortSession();
  peerNewThread(created + 1000);
  peerScreens.set("peer", `OpenAI Codex (v1.0)\n\n› what did the other pane say?\n\n• ${peerAnswer}\n\n› `);
  expect(await resolveBesidePeer()).toBeNull();
});

shortIt("handles a Windows stored cwd prefix using a Linux fixture process", async () => {
  const cwd = "D:\\fixture\\app";
  await shortSession(true, `\\\\?\\${cwd}`);
  expect(await transcriptPath(root, cwd, home, [fixturePane(root, cwd)])).toBe(path);
});

shortIt("requires a submitted first prompt and exact answer, not a composer or quote (control)", async () => {
  await shortSession();
  for (const shown of [
    `OpenAI Codex (v1.0)\n› ${shortPrompt}`,
    shortScreen.replace(`› ${shortPrompt}`, `    › ${shortPrompt}`),
    shortScreen.replace(shortPrompt, "Check-fixture"),
    shortScreen.replace(shortPrompt, "Check fixture again"),
    shortScreen.replace(`› ${shortPrompt}`, `› Earlier request\n• Earlier answer\n› ${shortPrompt}`),
    shortScreen.replace(shortAnswer, "Ready"),
  ]) {
    screen = shown;
    expect(await resolve()).toBeNull();
  }
  shortRollout(path, shortPrompt, "Ready");
  screen = shortScreen.replace(shortAnswer, "Ready");
  expect(await resolve()).toBe(path);
  shortRollout(path, shortPrompt, "");
  screen = shortScreen.replace(shortAnswer, "");
  expect(await resolve()).toBeNull();
});

const matchingExchange = [said("user_message", shortPrompt), said("agent_message", shortAnswer)]
  .map(entry => JSON.stringify(entry) + "\n").join("");

shortIt("rejects a first exchange that an older resumed thread already contains on its first read", async () => {
  const created = await shortSession();
  const old = join(home, "sessions", "old.jsonl");
  shortRollout(old, "Original request", "Original answer");
  appendFileSync(old, matchingExchange);
  addShortThread("old", old, created - 60_000, "Original request");
  expect(await resolve()).toBeNull();
});

shortIt("accepts a different older exchange, then checks only new records even past 1 MiB of tools", async () => {
  const created = await shortSession();
  const old = join(home, "sessions", "tool-heavy.jsonl");
  shortRollout(old, "Original request", "An unrelated original answer.");
  const output = JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: "tool", output: "x".repeat(64 * 1024) } }) + "\n";
  appendFileSync(old, output.repeat(20));
  addShortThread("old", old, created - 60_000, "Original request");
  utimesSync(old, 1_700_000_000, 1_700_000_000);
  expect(await resolve()).toBe(path);
  // Corrupt a cached byte while preserving the size and mtime. Rereading the prefix would reject this thread.
  const fd = openSync(old, "r+");
  writeSync(fd, "\"", statSync(old).size - 100);
  closeSync(fd);
  utimesSync(old, 1_700_000_000, 1_700_000_000);
  expect(await resolve()).toBe(path);
  appendFileSync(old, output);
  expect(await resolve()).toBe(path);
  appendFileSync(old, matchingExchange);
  expect(await resolve()).toBeNull();
});

shortIt("rejects cumulative retained messages over the short matching limit", async () => {
  const other = await olderNeighbor();
  const message = JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: "x".repeat(64 * 1024) } }) + "\n";
  appendFileSync(other, message.repeat(15));
  expect(await resolve()).toBe(path);
  appendFileSync(other, message.repeat(2));
  expect(await resolve()).toBeNull();
});

shortIt("does not erase unreadable older or new threads to manufacture uniqueness", async () => {
  const created = await shortSession();
  const missing = join(home, "sessions", "missing.jsonl");
  addShortThread("missing", missing, created - 60_000);
  expect(await resolve()).toBeNull();
  editThreads("UPDATE threads SET created_at_ms = ? WHERE id = 'missing'", created);
  expect(await resolve()).toBeNull();
});

shortIt("rejects two new readable threads even when only one exchange matches", async () => {
  const created = await shortSession();
  const other = join(home, "sessions", "other.jsonl");
  shortRollout(other, "Other fixture", "Another unrelated answer.");
  addShortThread("other", other, created);
  expect(await resolve()).toBeNull();
});

shortIt("rejects candidate overflow instead of hiding ambiguity past the limit", async () => {
  const created = await shortSession();
  for (let index = 0; index < 34; index++) {
    addShortThread(`other-${index}`, join(home, "sessions", `missing-${index}.jsonl`), created);
  }
  expect(await resolve()).toBeNull();
});

shortIt("excludes exec, subagent and archived rows from interactive uniqueness", async () => {
  const created = await shortSession();
  for (const [source, role, archived] of [["exec", null, 0], ["cli", "worker", 0], ["cli", null, 1]] as const) {
    addShortThread(`excluded-${source}-${role}-${archived}`, join(home, "sessions", "missing.jsonl"), created, shortPrompt, source, role, archived);
  }
  expect(await resolve()).toBe(path);
});

shortIt("rejects unsafe, incomplete, malformed and history-derived rollouts", async () => {
  await shortSession();
  const outside = join(root, "outside.jsonl");
  shortRollout(outside);
  rmSync(path);
  symlinkSync(outside, path);
  expect(await resolve()).toBeNull();
  rmSync(path);
  shortRollout(path);
  appendFileSync(path, '{"type":');
  expect(await resolve()).toBeNull();
  shortRollout(path);
  appendFileSync(path, "not json\n");
  expect(await resolve()).toBeNull();
  shortRollout(path);
  appendFileSync(path, " ".repeat(1024 * 1024));
  expect(await resolve()).toBeNull();
  writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id: thread, history_base: { path: outside } } }) + "\n");
  expect(await resolve()).toBeNull();
});

shortIt("does not borrow another same-directory pane's thread, even without a binding", async () => {
  await shortSession();
  const panes = [fixturePane(root), fixturePane("peer")];
  expect(await transcriptPath(root, root, home, panes)).toBeNull();
  expect(await transcriptPath("peer", root, home, panes)).toBeNull();
});

shortIt("rejects a thread already bound to another pane outside this directory", async () => {
  await shortSession();
  const panes = [fixturePane(root), fixturePane("peer", join(root, "elsewhere"))];
  shortRollout(path, shortPrompt, answer);
  screen = answer;
  expect(await transcriptPath("peer", root, home, panes)).toBe(path);
  shortRollout(path);
  screen = shortScreen;
  expect(await transcriptPath(root, root, home, panes)).toBeNull();
});

shortIt("rejects unavailable process starts and timestamps before the process could have started", async () => {
  const created = await shortSession();
  const started = processStartedAt(foreground[0]!.pid)!;
  // below the start's lower bound on every platform (a tick on Linux, ps's second on macOS)
  editThreads("UPDATE threads SET created_at_ms = ?", started - 2500);
  expect(await resolve()).toBeNull();
  editThreads("UPDATE threads SET created_at_ms = ?", created);
  foreground = [{ pid: 2147483647, argv: [join(root, "codex")] }];
  expect(await resolve()).toBeNull();
});

for (const argv of [
  ["echo", "/usr/bin/codex", "resume", thread],
  ["node", "-e", "/usr/bin/codex", "resume", thread],
  ["python", "/usr/bin/codex.js", "resume", thread],
  ["/bin/sh", "-c", "/usr/bin/codex", "resume", thread],
  ["node", "--eval", "/usr/bin/codex", "resume", thread],
  ["node", "--require", "/usr/bin/codex", "resume", thread],
  ["node", "--no-warnings", "-e", "/usr/bin/codex", "resume", thread],
  ["node", "--eval=setInterval(()=>{},1000)", "/usr/bin/codex", "resume", thread],
  ["node", "--title", "/usr/bin/codex", "--eval=setInterval(()=>{},1000)", "resume", thread],
  ["node", "--import=./hook.mjs", "/usr/bin/codex", "resume", thread],
  ["/usr/bin/not-codex", "resume", thread],
]) {
  it(`ignores unrelated executable or command arguments: ${argv.slice(0, 3).join(" ")}`, async () => {
    foreground = [{ pid: 2147483647, argv }];
    expect(await resolve()).toBeNull();
  });
}

for (const executable of [
  ["/usr/bin/codex"],
  ["node", "/usr/lib/codex.js"],
  ["/bin/sh", "/usr/bin/codex"],
  ["bun", "/usr/lib/codex.js"],
  ["node", "--no-warnings", "/usr/bin/codex"],
  ["bash", "--", "/usr/bin/codex"],
  ["zsh", "/usr/bin/codex"],
  ["node", "--max-old-space-size=4096", "--no-warnings", "/usr/lib/codex.js"],
  ["node", "--title=codex", "--enable-source-maps", "/usr/lib/codex.js"],
  ["C:\\tools\\codex.exe"],
  ["C:\\tools\\node.exe", "C:\\tools\\codex.js"],
]) {
  it(`preserves resume selection for ${executable.join(" ")}`, async () => {
    foreground = [{ pid: 2147483647, argv: [...executable, "resume", thread] }];
    expect(await resolve()).toBe(path);
  });
}

shortIt("finds a profile's short conversation after native completion footers", async () => {
  await shortSession();
  editThreads("UPDATE threads SET source = 'vscode', first_user_message = 'hi'");
  shortRollout(path, "hi", "Hi! What would you like to work on?");
  appendFileSync(path, [
    { type: "event_msg", payload: { type: "user_message", message: "hi" } },
    { type: "event_msg", payload: { type: "agent_message", message: "Hi again! How can I help?" } },
  ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  screen = "OpenAI Codex (v0.163.0)\n• Model changed to gpt-6-luna medium\n\n"
    + "› hi\n\n• Hi! What would you like to work on?\n\n  Worked for 1s • 11:11 AM\n\n"
    + "› hi\n\n• Hi again! How can I help?\n\n  Worked for 2s • 11:11 AM\n\n› Ask Codex to do anything";
  expect(await resolve()).toBe(path);
});


describe("another session's conversation is never shown for a plain Codex pane", () => {
  const live = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  const shortReplies = ["The build finished without errors this time.", "All checks on the feature branch pass again."];
  function sameAnswersOtherPrompts(): string {
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Build the release for the first fixture" } },
      { type: "event_msg", payload: { type: "agent_message", message: shortReplies[0] } },
      { type: "event_msg", payload: { type: "user_message", message: "Now check the first fixture's branch" } },
      { type: "event_msg", payload: { type: "agent_message", message: shortReplies[1] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    otherFolderThread([
      { type: "user_message", message: "Build the second fixture elsewhere" },
      { type: "agent_message", message: shortReplies[0]! },
      { type: "user_message", message: "And check that second fixture's branch" },
      { type: "agent_message", message: shortReplies[1]! },
    ]);
    return `OpenAI Codex (v0.165.0)\n\n› Build the second fixture elsewhere\n\n• ${shortReplies[0]}\n\n› And check that second fixture's branch\n\n• ${shortReplies[1]}\n\n› `;
  }

  for (const [name, reads] of [["live", [live]], ["absent", [null]], ["live, absent, live", [live, null, live]]] as const) {
    it(`takes no short answers another conversation gave to the prompts the screen shows (process reads: ${name})`, async () => {
      screen = sameAnswersOtherPrompts();
      foreground = live;
      processReads = [...reads];
      expect(await resolve()).toBeNull();
    });
  }

  it("takes no short answers given to prompts that differ from the shown ones only in punctuation", async () => {
    const replies = ["The condition evaluates to true in this example.", "All checks on the feature branch pass again."];
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Check whether a < b for these inputs" } },
      { type: "event_msg", payload: { type: "agent_message", message: replies[0] } },
      { type: "event_msg", payload: { type: "user_message", message: "Check the branch named feature-one" } },
      { type: "event_msg", payload: { type: "agent_message", message: replies[1] } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    otherFolderThread([
      { type: "user_message", message: "Check whether a > b for these inputs" },
      { type: "agent_message", message: replies[0]! },
      { type: "user_message", message: "Check the branch named feature_one" },
      { type: "agent_message", message: replies[1]! },
    ]);
    foreground = live;
    screen = `OpenAI Codex (v0.165.0)\n\n› Check whether a > b for these inputs\n\n• ${replies[0]}\n\n› Check the branch named feature_one\n\n• ${replies[1]}\n\n› `;
    expect(await resolve()).toBeNull();
  });

  it("still takes short answers below the prompts they answered", async () => {
    foreground = live;
    sameAnswersOtherPrompts();
    screen = `OpenAI Codex (v0.165.0)\n\n› Build the release for the first fixture\n\n• ${shortReplies[0]}\n\n› Now check the first fixture's branch\n\n• ${shortReplies[1]}\n\n› `;
    expect(await resolve()).toBe(path);
  });

  // a herdr report may be stale or the shared daemon's (#2420's review, H2)
  for (const kind of ["path", "id"] as const) {
    it(`binds nothing by a reported ${kind} alone that began before this pane's Codex, while another Codex pane here may run it`, async () => {
      using _started = spyOn(processStart, "processStartLowerBound").mockReturnValue(1_000_000);
      using _upper = spyOn(processStart, "processStartUpperBound").mockReturnValue(1_000_000);
      await reportedAlone(kind);
    });
  }

  async function reportedAlone(kind: "path" | "id"): Promise<void> {
    {
      foreground = live;
      reportedSession = { source: "herdr:codex", agent: "codex", kind, value: kind === "path" ? path : thread };
      peerScreens.set("peer", "");
      const panes = [fixturePane(root), fixturePane("peer")];
      expect(await transcriptPath(root, root, home, panes)).toBeNull();
      expect(await codexOpenRollout(root, root, home)).toBeNull();
      screen = `• ${answer}`;
      expect(await transcriptPath(root, root, home, panes)).toBe(path);
    }
  }

  it("takes the reported thread as the pane's fresh conversation only when nothing else could have begun it", async () => {
    const starts = new Map([[900001, 1_000_000], [900002, 990_000], [900003, 1_005_000]]);
    using _bound = spyOn(processStart, "processStartLowerBound").mockImplementation((pid) => starts.get(pid) ?? null);
    using upper = spyOn(processStart, "processStartUpperBound").mockImplementation((pid) => starts.get(pid) ?? null);
    const setCreated = (seconds: number) => {
      editThreads("UPDATE threads SET created_at = ?", seconds);
    };
    foreground = [{ pid: 900001, argv: ["/usr/bin/codex"] }];
    reportedSession = { source: "herdr:codex", agent: "codex", kind: "id", value: thread };
    setCreated(1001);
    expect(await resolve()).toBe(path);
    expect(await codexOpenRollout(root, root, home)).toBe(path);
    setCreated(999);
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    setCreated(1001);
    foregrounds.set("peer", [{ pid: 900002, argv: ["/usr/bin/codex"] }]);
    peerScreens.set("peer", "");
    expect(await resolveBesidePeer()).toBeNull();
    starts.set(900005, 1_001_290);
    foregrounds.set("peer", [{ pid: 900005, argv: ["/usr/bin/codex"] }]);
    expect(await resolveBesidePeer()).toBeNull();
    foregrounds.set("peer", [{ pid: 900003, argv: ["/usr/bin/codex"] }]);
    expect(await resolveBesidePeer()).toBe(path);
    // another Codex pane in another folder, running when it began: `codex -C` or a resume opens a thread of this one
    foregrounds.set("peer", [{ pid: 900002, argv: ["/usr/bin/codex"] }]);
    expect(await transcriptPath(root, root, home, [fixturePane(root), fixturePane("peer", join(root, "elsewhere"))])).toBeNull();
    starts.set(900004, 1_000_500);
    foreground = [{ pid: 900004, argv: ["/usr/bin/codex"] }];
    upper.mockImplementation((pid) => pid === 900004 ? 1_001_500 : starts.get(pid) ?? null);
    expect(await resolve()).toBeNull();
    foreground = [{ pid: 900001, argv: ["/usr/bin/codex"] }];
    upper.mockImplementation((pid) => starts.get(pid) ?? null);
    addThread("01a0c7a1-56d9-7e20-9f08-f7a2d973bc02", join(home, "sessions", "missing.jsonl"), root, 1002);
    expect(await resolve()).toBeNull();
  });

  it("reads nothing from a screen once the pane's last process lookup finds no Codex", async () => {
    screen = `OpenAI Codex (v0.165.0)\n\n› Explain the selection\n\n• ${answer}\n\n› `;
    foreground = live;
    processReads = [[], []];
    expect(await resolve()).toBeNull();
  });

  it("takes no long answer that differs from the shown one in its punctuation", async () => {
    const answers = [
      ["After carefully reviewing the requested configuration, the decisive result is a < b and all remaining verification steps completed successfully.",
        "After carefully reviewing the requested configuration, the decisive result is a > b and all remaining verification steps completed successfully."],
      ["After carefully reviewing the requested configuration, the decisive result is a != b and all remaining verification steps completed successfully.",
        "After carefully reviewing the requested configuration, the decisive result is a = b and all remaining verification steps completed successfully."],
      ["After carefully reviewing the requested configuration, the branch to release is feature-one and all remaining verification steps completed successfully.",
        "After carefully reviewing the requested configuration, the branch to release is feature_one and all remaining verification steps completed successfully."],
    ] as const;
    for (const [index, [said, shown]] of answers.entries()) {
      foreground = [{ pid: 2147483640 - index, argv: ["/usr/bin/codex"] }];
      writeFileSync(path, [
        { type: "session_meta", payload: { id: thread, cwd: root } },
        { type: "event_msg", payload: { type: "user_message", message: "Review the configuration" } },
        { type: "event_msg", payload: { type: "agent_message", message: said } },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      screen = `OpenAI Codex (v0.165.0)\n\n› Check the release configuration\n\n• ${shown}\n\n› `;
      expect(await resolve()).toBeNull();
      screen = `OpenAI Codex (v0.165.0)\n\n› Review the configuration\n\n• ${said}\n\n› `;
      expect(await resolve()).toBe(path);
    }
  });

  it("reads no long answer whose markdown Codex renders its own way: the terminal stands in rather than a guess", async () => {
    const raw = "The **migration** now rewrites `legacy_records` in place, as _the important result_ shows; see [the plan](docs/plan.md) and:\n- every check passes, including a < b";
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Summarize the migration" } },
      { type: "event_msg", payload: { type: "agent_message", message: raw } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    foreground = live;
    screen = "OpenAI Codex (v0.165.0)\n\n› Summarize the migration\n\n• The migration now rewrites legacy_records in place, as the important result shows; see the plan\n  (docs/plan.md) and:\n  - every check passes, including a < b\n\n› ";
    expect(await resolve()).toBeNull();
  });

  it("still reads a long answer however the screen wraps it, and no answer starting like a tool call or with markdown", async () => {
    const cases = [
      ["The release notes list every change since the last tag - including the migration of the legacy records and the new reports.", "The release notes list every change since the last tag\n  - including the migration of the legacy records and the new reports."],
      ["The migration of the legacy records finished early in 2026. After that every report used the new schema and passed its checks.", "The migration of the legacy records finished early in\n  2026. After that every report used the new schema and passed its checks."],
      ["The two configurations differ in one setting + the timeout, which the new release raises for every slow report it builds.", "The two configurations differ in one setting\n  + the timeout, which the new release raises for every slow report it builds."],
    ] as const;
    for (const [index, [said, shown]] of cases.entries()) {
      foreground = [{ pid: 2147483630 - index, argv: ["/usr/bin/codex"] }];
      writeFileSync(path, [
        { type: "session_meta", payload: { id: thread, cwd: root } },
        { type: "event_msg", payload: { type: "user_message", message: "Summarize the release" } },
        { type: "event_msg", payload: { type: "agent_message", message: said } },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      screen = `OpenAI Codex (v0.165.0)\n\n› Summarize the release\n\n• ${shown}\n\n› `;
      expect([index, await resolve()]).toEqual([index, path]);
    }
    const fallbacks = [
      ["Running the full suite again showed every check passing, so the migration of the legacy records is complete and safe.", "Running the full suite again showed every check passing, so the migration of the legacy records is complete and safe."],
      ["Ran the full test suite and verified that all checks pass successfully across the migrated legacy records and reports.", "Ran the full test suite and verified that all checks pass successfully across the migrated legacy records and reports."],
      // an autolink, which Codex shows without its brackets
      ["The migration guide is published at <https://example.com/migration> and covers every legacy record the reports still read.", "The migration guide is published at https://example.com/migration and covers every legacy record the reports still read."],
    ] as const;
    for (const [index, [said, shown]] of fallbacks.entries()) {
      foreground = [{ pid: 2147483600 - index, argv: ["/usr/bin/codex"] }];
      writeFileSync(path, [
        { type: "session_meta", payload: { id: thread, cwd: root } },
        { type: "event_msg", payload: { type: "user_message", message: "Summarize the release" } },
        { type: "event_msg", payload: { type: "agent_message", message: said } },
      ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      screen = `OpenAI Codex (v0.165.0)\n\n› Summarize the release\n\n• ${shown}\n\n› `;
      expect([index, await resolve()]).toEqual([index, null]);
    }
  });

  it("takes no answer the screen shows with more at either end (#2430's review, H3)", async () => {
    const said = "After carefully reviewing the requested configuration, the decisive offset is base and all remaining verification steps completed";
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Review the configuration" } },
      { type: "event_msg", payload: { type: "agent_message", message: said } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    for (const [index, shown] of [`${said}.`, `Briefly: ${said}`].entries()) {
      foreground = [{ pid: 2147483580 - index, argv: ["/usr/bin/codex"] }];
      screen = `OpenAI Codex (v0.165.0)\n\n› Check the configuration\n\n• ${shown}\n\n› `;
      expect([shown, await resolve()]).toEqual([shown, null]);
    }
    foreground = [{ pid: 2147483578, argv: ["/usr/bin/codex"] }];
    screen = `OpenAI Codex (v0.165.0)\n\n› Review the configuration\n\n• ${said}\n\n› `;
    expect(await resolve()).toBe(path);
  });

  it("takes no answer differing in a number or an operator, nor one quoted by consecutive running calls (#2430's review)", async () => {
    const said = "After carefully reviewing the requested configuration, the decisive offset is base + 1 and all remaining verification steps completed.";
    writeFileSync(path, [
      { type: "session_meta", payload: { id: thread, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Review the configuration" } },
      { type: "event_msg", payload: { type: "agent_message", message: said } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    foreground = [{ pid: 2147483590, argv: ["/usr/bin/codex"] }];
    screen = `OpenAI Codex (v0.165.0)\n\n› Check the configuration\n\n• ${said.replace("base + 1", "base - 1")}\n\n› `;
    expect(await resolve()).toBeNull();
    foreground = [{ pid: 2147483591, argv: ["/usr/bin/codex"] }];
    screen = `OpenAI Codex (v0.165.0)\n\n› Run both\n\n• Running printf "${said}"\n\n• Running sleep 5\n\n• Working (3s • esc to interrupt)\n\n› `;
    expect(await resolve()).toBeNull();
  });

  it("knows Codex by its release binary's name and a Windows file name in any case", async () => {
    screen = `OpenAI Codex (v0.165.0)\n\n› Explain the selection\n\n• ${answer}\n\n› `;
    for (const [index, executable] of ["/opt/codex/codex-x86_64-unknown-linux-musl", "C:\\Tools\\Codex.exe"].entries()) {
      foreground = [{ pid: 2147483620 - index, argv: [executable] }];
      expect([executable, await resolve()]).toEqual([executable, path]);
    }
  });

  it("takes no long answer a tool call's command quotes", async () => {
    foreground = live;
    for (const shown of [
      `• Ran printf "${answer}"\n  └ command is still running`,
      `• Running printf "${answer}"`,
      // a heredoc Codex shows with "│" lines, and no output yet
      `• Ran cat <<'EOF'\n  │ ${answer}\n  │ EOF`,
      `• You ran printf "${answer}"\n  └ (no output)`,
    ]) {
      screen = `OpenAI Codex (v0.165.0)\n\n› Execute the diagnostic\n\n${shown}\n\n• Working (3s • esc to interrupt)\n\n› `;
      expect(await resolve()).toBeNull();
    }
  });

  it("takes no long answer the pane only quotes in a prompt (#2420's review, H3)", async () => {
    foreground = live;
    screen = `OpenAI Codex (v0.165.0)\n\n› Explain this quoted answer: ${answer}\n\n• Working (2s • esc to interrupt)\n\n› `;
    expect(await resolve()).toBeNull();
    screen = `OpenAI Codex (v0.165.0)\n\n› ${answer}`;
    expect(await resolve()).toBeNull();
    screen = `OpenAI Codex (v0.165.0)\n\n• Working (2s • esc to interrupt)\n  ↳ Explain this quoted answer: ${answer}\n\n› `;
    expect(await resolve()).toBeNull();
  });
});



describe("a Codex pane whose last answer the screen never shows whole binds only the conversation that ended on it (#3262 case 1)", () => {
  const threadB = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc0b";
  const longAnswer = "The migration plan keeps every legacy record readable while the new schema is rolled out region by region, and the rollback script restores the previous indexes within a minute if any of the nightly reports fails its checksum.";
  const header = (version = "0.164.0") => [`  >_ OpenAI Codex (v${version})`, "     /tmp/proj", ""];
  const footer = "  Worked for 12s • 7:05 PM";
  const idle = ["", "", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj · Write a script", "  ← for agents · ? for shortcuts"];
  const wrapped = (lead: string, text: string, indent = "  "): string[] => {
    const rows: string[] = [];
    let row = lead;
    for (const word of text.split(" ")) {
      if (row.length + word.length + 1 > 96 && row.trim() !== "") { rows.push(row.trimEnd()); row = indent; }
      row += `${word} `;
    }
    return [...rows, row.trimEnd()];
  };
  const finishedTurn = (asked: string, body: readonly string[]): string[] => [...wrapped("› ", asked), "", ...body, "", footer];

  /** A rollout whose turns all finished, as Codex 0.164 records one: each prompt and each answer both ways. */
  function finishedRollout(file: string, id: string, turns: readonly (readonly [prompt: string, reply: string])[]): void {
    writeFileSync(file, [
      { type: "session_meta", payload: { id, cwd: root } },
      ...turns.flatMap(([prompt, reply], at) => [
        { type: "event_msg", payload: { type: "user_message", message: prompt } },
        { type: "event_msg", payload: { type: "item_completed", turn_id: `turn-${at}`, item: { type: "UserMessage", content: [{ type: "input_text", text: prompt }] } } },
        { type: "event_msg", payload: { type: "agent_message", message: reply } },
        { type: "event_msg", payload: { type: "task_complete", turn_id: `turn-${at}`, last_agent_message: reply } },
      ]),
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  }

  function conversationB(turns: readonly (readonly [prompt: string, reply: string])[], created = 2, updated = 3): string {
    const file = join(home, "sessions", `rollout-${threadB}.jsonl`);
    finishedRollout(file, threadB, turns);
    addThread(threadB, file, root, created, updated);
    return file;
  }

  const fresh = (pid: number) => [{ pid, argv: ["/usr/bin/codex"] }];
  const resumedOnB = (pid: number) => [{ pid, argv: ["/usr/bin/codex", "resume", threadB] }];

  heldIt("leaves two resumed conversations with the same question and answer unbound until the screen distinguishes them (#5710)", async () => {
    const question = "What is six times seven?";
    const turns = [[question, "42"]] as const;
    finishedRollout(path, thread, turns);
    conversationB(turns);
    await loaded(thread, threadB);
    foreground = resumedOnB(2147483500);
    screen = [...header("0.177.4"), ...finishedTurn(question, ["• 42"]), ...idle].join("\n");
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();

    // The picker switched to A without changing the command line that launched B.
    finishedRollout(path, thread, [...turns, ["Explain your work", longAnswer]]);
    screen = [...header("0.177.4"), ...finishedTurn("Explain your work", wrapped("• ", longAnswer)), ...idle].join("\n");
    expect(await resolve()).toBe(path);
  });

  const quotePrompt = `Another agent proposed this, answer yes or no: ${longAnswer}`;
  const quoteScreen = () => [...header(), ...finishedTurn(quotePrompt, ["• Yes."]), ...idle].join("\n");
  function quotedInPrompt(): string {
    finishedRollout(path, thread, [["Summarize the migration plan", longAnswer]]);
    return conversationB([[quotePrompt, "Yes."]]);
  }

  it("keeps the conversation the command line resumed when the prompt quotes another conversation's answer", async () => {
    const fileB = quotedInPrompt();
    foreground = resumedOnB(2147483501);
    screen = quoteScreen();
    expect(await resolve()).toBe(fileB);
  });

  it("binds a fresh pane to its own conversation, never the one its prompt only quotes, while that screen stands", async () => {
    const fileB = quotedInPrompt();
    foreground = fresh(2147483502);
    screen = quoteScreen();
    const got = [await resolve(), await resolve()];
    appendFileSync(fileB, `${[{ type: "event_msg", payload: { type: "task_started", turn_id: "turn-1" } }, { type: "event_msg", payload: { type: "user_message", message: "Now run the whole suite" } }].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    screen = [...wrapped("› ", "Now run the whole suite"), "", "• Running bun test ./server", "  └ 164 pass", "    0 fail", "", "• Working (41s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj · Write a script", "  ← for agents · ? for shortcuts"].join("\n");
    got.push(await resolve());
    expect(got).toEqual([fileB, fileB, null]);
  });

  it("binds no conversation a prompt quotes while the pane's own is not among this folder's", async () => {
    finishedRollout(path, thread, [["Summarize the migration plan", longAnswer]]);
    foreground = fresh(2147483503);
    screen = quoteScreen();
    expect(await resolve()).toBeNull();
  });

  it("binds no conversation a tool's output shows: the pane's own, fresh or resumed", async () => {
    const askedB = "Show the other agent's notes and say whether to ship";
    finishedRollout(path, thread, [["Summarize the migration plan", longAnswer]]);
    const fileB = conversationB([[askedB, "Yes."]]);
    screen = [...header(), ...finishedTurn(askedB, ["• Ran cat notes.txt", ...wrapped("  └ ", longAnswer, "    "), "", "• Yes."]), ...idle].join("\n");
    foreground = fresh(2147483504);
    const unresumed = await resolve();
    foreground = resumedOnB(2147483505);
    expect([unresumed, await resolve()]).toEqual([fileB, fileB]);
    rmSync(fileB);
    editThreads("DELETE FROM threads WHERE id = ?", threadB);
    foreground = fresh(2147483511);
    expect(await resolve()).toBeNull();
  });

  for (const [name, below] of [
    ["an idle composer", idle],
    ["a first turn under way", ["", "› New session", "", "• Working (2s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj · Write a script", "  ← for agents · ? for shortcuts"]],
  ] as const) {
    it(`reads no turn of an earlier Codex above the header of the one shown now (${name})`, async () => {
      finishedRollout(path, thread, [["Summarize the migration plan", longAnswer]]);
      const now = Math.floor(Date.now() / 1000);
      conversationB([], now, now);
      foreground = fresh(2147483506);
      screen = [
        ...header("0.163.0"), ...finishedTurn("Summarize the migration plan", wrapped("• ", longAnswer)), "",
        "Token usage: total=1,234 input=1,000 (+ 0 cached) output=234", `To continue this session, run codex resume ${thread}`, "$ codex",
        ...header(), ...below,
      ].join("\n");
      expect(await resolve()).toBeNull();
    });
  }

  it("binds no conversation whose answer differs from the shown one in its operators", async () => {
    const strict = ["import audit_helpers", "from access_rules import check_permission, is_admin", "def may_run(user):", "    prepare_session(user)",
      "    if (check_permission(user) && is_admin(user)) { execute_sensitive_operation(); log_action(user); }", "    return audit_trail(user)"];
    const line = strict[4]!.trim();
    finishedRollout(path, thread, [["Show the strict check", `\`\`\`python\n${strict.join("\n")}\n\`\`\``]]);
    const shown = strict.map((line) => line.replace("&&", "||"));
    const results: (string | null)[] = [];
    for (const [index, body] of [shown.map((line) => `  ${line}`), [`• ${line.replace("&&", "||")}`]].entries()) {
      foreground = fresh(2147483507 + index);
      if (index === 1) finishedRollout(path, thread, [["Show the strict check", line]]);
      screen = [...header(), ...finishedTurn("Show the permissive check", body), ...idle].join("\n");
      results.push(await resolve());
    }
    expect(results).toEqual([null, null]);
  });

  const script = Array.from({ length: 60 }, (_, at) => `value_${at} = compute_step(${at}) + carried_${at}`).join("\n");
  const scriptPrompt = "Print a Python script of about 60 lines in one fenced code block and nothing else.";
  const scrolled = () => [...script.split("\n").slice(-30).map((line) => `  ${line}`), "", footer, ...idle].join("\n");

  it("binds a conversation whose 60-line code block has scrolled its head off the screen, while that screen stands", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    foreground = fresh(2147483510);
    screen = scrolled();
    const got = [await resolve(), await resolve()];
    appendFileSync(path, `${[{ type: "task_started", turn_id: "turn-1" }, { type: "user_message", message: "Now rename every variable" }].map((payload) => JSON.stringify({ type: "event_msg", payload })).join("\n")}\n`);
    screen = [...script.split("\n").slice(-10).map((line) => `  ${line}`), "", footer, "", "› Now rename every variable", "", "• Working (12s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");
    got.push(await resolve());
    expect(got).toEqual([path, path, null]);
  });

  // Codex draws the code of a fenced block, not the fence line
  const fencedPrompt = "How do I run the fast checks?";
  const fenced = "Run the fast checks from the repository root before every push, with a temp folder of your own:\n\n```bash\nmkdir -p $HOME/.cache/ovis-tmp/checks && TMPDIR=$HOME/.cache/ovis-tmp/checks bun run check fast\n```";
  const fencedScreen = () => [...header(), `› ${fencedPrompt}`, "", "",
    "• Run the fast checks from the repository root before every push, with a temp folder of your own:", "",
    "  mkdir -p $HOME/.cache/ovis-tmp/checks && TMPDIR=$HOME/.cache/ovis-tmp/checks bun run check fast", "", footer, ...idle].join("\n");
  const finishedRecords = (prompt: string, reply: string) => [
    { type: "event_msg", payload: { type: "user_message", message: prompt } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: "turn-0", item: { type: "UserMessage", content: [{ type: "input_text", text: prompt }] } } },
    { type: "event_msg", payload: { type: "agent_message", message: reply } },
    { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-0", last_agent_message: reply } },
  ];

  const voiceTip = "└ Tip: When voice is available, use /voice to start or stop a voice conversation.";
  const tipPrompt = "Start the local development server.";
  const linkedReply = "The local server is ready. [http://127.0.0.1:4317](http://127.0.0.1:4317) is the address.\n\nUse a development account to sign in.";
  const tippedScreen = () => [...finishedTurn(tipPrompt, [
    "• The local server is ready. http://127.0.0.1:4317 (http://127.0.0.1:4317) is the address.", "", "  Use a development account to sign in.", `  ${voiceTip}`,
  ]), ...idle].join("\n");

  // Codex 0.177.4 rotates its tips; two seen live under a finished answer, as its binary holds them (the key as drawn)
  const rotatingTips = ["└ Tip: Use /fork to branch the current chat into a new one.", "└ Tip: Press ^r to search previously entered prompts."];
  for (const tip of [voiceTip, rotatingTips[0]!]) {
    heldIt(`weighs a loaded reply quoting the tip before caching a folder match (#5564) ${tip}`, async () => {
      finishedRollout(path, thread, [[tipPrompt, linkedReply]]);
      elsewhereThread(other, finishedRecords(tipPrompt, `${linkedReply}\n${tip}`));
      foreground = picker;
      screen = tippedScreen().replace(voiceTip, tip);
      await loaded(other);
      await expect(paneTranscript(root, home, labelledSnapshot())).rejects.toMatchObject({ message: "no_session_path" });
      expect(await codexOpenRollout(root, root, home)).toBeNull();
    });
  }

  const wrappedTip = "└ Tip: Run codex mcp add openaiDeveloperDocs --url https://developers.openai.com/mcp to enable the\n    OpenAI documentation MCP in Codex.";
  for (const tip of [voiceTip, ...rotatingTips, wrappedTip]) {
    heldIt(`keeps a unique linked reply above a tip with a different loaded peer (#5564) ${tip.split("\n")[0]}`, async () => {
      finishedRollout(path, thread, [[tipPrompt, linkedReply]]);
      elsewhereThread(other, finishedRecords("What changed?", "The report is ready."));
      foreground = picker;
      screen = tippedScreen().replace(voiceTip, tip);
      await loaded(thread, other);
      expect(await resolve()).toBe(path);
      if (tip === voiceTip) {
        screen = screen.replace("? for shortcuts", "? for shortcu");
        expect(await resolve()).toBe(path);
      }
    });
  }

  const clippedTail = "The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.";
  const clippedTip = () => [`  ${clippedTail}`, `  ${voiceTip}`, "", footer, ...idle].join("\n");

  heldIt("keeps a unique picked reply above the voice tip in a different folder (#5564)", async () => {
    finishedRollout(path, thread, [["Unrelated", "No."]]);
    const picked = elsewhereThread(other, finishedRecords(tipPrompt, clippedTail));
    foreground = picker;
    screen = [...finishedTurn(tipPrompt, [`• ${clippedTail}`, `  ${voiceTip}`]), ...idle].join("\n");
    await loaded(other);
    expect(await resolve()).toBe(picked);
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  });

  for (const quoted of [false, true]) heldIt(`keeps a hook-shaped paragraph in a picked reply above a ${quoted ? "quoted" : "native"} voice tip (#5564)`, async () => {
    const prompt = "Quote the survey notes and any status messages in full.";
    const first = "The ridge survey followed the old trail";
    const last = "across the northern slopes, where the team counted eleven cairns.";
    const hook = "↳ Hook · Stop completed";
    finishedRollout(path, thread, [[prompt, `${first}\n\n${last}`]]);
    const picked = `${first}\n\n${hook}\nextra\n\n${last}`;
    elsewhereThread(other, finishedRecords(prompt, quoted ? `${picked}\n${voiceTip}` : picked));
    foreground = picker;
    screen = [...finishedTurn(prompt, [`• ${first}`, "", `  ${hook}`, "  extra", "", `  ${last}`, `  ${voiceTip}`]), ...idle].join("\n");
    await loaded(other);
    await expect(paneTranscript(root, home, labelledSnapshot())).rejects.toMatchObject({ message: "no_session_path" });
  });

  // The case left open on #5648: the picked reply quotes a hook line, and a third thread loaded in another folder asked the
  // same prompt. The launch folder's conversation ended on that reply without the quoted paragraph; a hook row in the reply
  // above the tip keeps the reading without the tip from running.
  for (const quoted of [false, true]) heldIt(`never opens the launch folder's conversation for a picked reply quoting a hook line above a ${quoted ? "quoted" : "native"} tip, a third loaded thread asking the same (#5564)`, async () => {
    const prompt = "Quote the survey notes and any status messages in full.";
    const first = "The ridge survey followed the old trail";
    const last = "across the northern slopes, where the team counted eleven cairns.";
    const hook = "↳ Hook · Stop completed";
    finishedRollout(path, thread, [[prompt, `${first}\n\n${last}`]]);
    const picked = `${first}\n\n${hook}\nextra\n\n${last}`;
    elsewhereThread(other, finishedRecords(prompt, quoted ? `${picked}\n${voiceTip}` : picked));
    const third = "01a16b22-7e1f-7072-8897-d5e46a0d5f9a";
    elsewhereThread(third, finishedRecords(prompt, "The notes hold no status messages at all."));
    foreground = picker;
    screen = [...finishedTurn(prompt, [`• ${first}`, "", `  ${hook}`, "  extra", "", `  ${last}`, `  ${voiceTip}`]), ...idle].join("\n");
    await loaded(other, third);
    expect(await resolve()).toBeNull();
    await expect(paneTranscript(root, home, labelledSnapshot())).rejects.toMatchObject({ message: "no_session_path" });
  });

  // A quoted hook row that cuts the reply where the launch folder's conversation ended is read as on origin/main, which
  // needs no tip for it: with a tip under the reply, the pane binds what it binds without one (on another pane, so no
  // binding of the first carries over)
  const hookCuts = {
    "a quoted hook paragraph": { asked: "Quote the survey notes and any status messages in full.", launch: "The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.",
      picked: "The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.\n\n↳ Hook · Stop completed\nextra\n\nThe notes end with the weather at the summit.",
      rows: ["• The ridge survey followed the old trail across the northern slopes, where the team counted eleven cairns.", "", "  ↳ Hook · Stop completed", "  extra", "", "  The notes end with the weather at the summit."], below: [] as string[] },
    "a quoted hook row right above the tip, a Stop hook below": { asked: tipPrompt, launch: clippedTail, picked: `${clippedTail}\n\n↳ Hook · Stop completed`,
      rows: [`• ${clippedTail}`, "", "  ↳ Hook · Stop completed"], below: ["", "  ↳ Hook · Stop completed", "  ran the project's stop-check"] },
  };
  for (const [cut, { asked, launch, picked, rows, below }] of Object.entries(hookCuts)) heldIt(`reads a reply cut at ${cut} the same with a tip under it as without (#5564)`, async () => {
    finishedRollout(path, thread, [[asked, launch]]);
    elsewhereThread(other, finishedRecords(asked, picked));
    const third = "01a16b22-7e1f-7072-8897-d5e46a0d5f9a";
    elsewhereThread(third, finishedRecords(asked, "The notes hold no status messages at all."));
    foreground = picker;
    await loaded(other, third);
    const twin = { pane_id: "twin", workspace_id: root, tab_id: root, terminal_id: "twin", agent: "codex", agent_status: "working", cwd: root, focused: false, revision: 0 } as const;
    peerScreens.set("twin", [...finishedTurn(asked, [...rows, ...below]), ...idle].join("\n"));
    const without = (await codexTranscriptPath("twin", root, home, [twin]))?.path ?? null;
    screen = [...finishedTurn(asked, [...rows, `  ${voiceTip}`, ...below]), ...idle].join("\n");
    expect(await resolve()).toBe(without);
  });

  // The stripped view drops a hook row with the rows under it, so a quoted hook row right above the tip hides the tip there
  heldIt("weighs the loaded conversations when a quoted hook row sits right above a tip (#5564)", async () => {
    const hook = "↳ Hook · Stop completed";
    finishedRollout(path, thread, [[tipPrompt, `${clippedTail}\n${hook}`]]);
    elsewhereThread(other, finishedRecords(tipPrompt, `${clippedTail}\n${hook}\n${voiceTip}`));
    foreground = picker;
    screen = [...finishedTurn(tipPrompt, [`• ${clippedTail}`, `  ${hook}`, `  ${voiceTip}`]), ...idle].join("\n");
    await loaded(other);
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  });

  // Read without its hook rows, the short reply is the launch folder's; read with them, the loaded conversation's
  // Codex draws no fence lines, and a real Stop hook's message under the tip leaves the reply as kept no longer the quoting one's
  for (const variant of ["plain", "fenced", "Stop hook below a native tip", "Stop hook below a quoted tip"] as const) heldIt(`refuses a short reply read without its hook rows while a loaded conversation ended on it with them, above a tip (${variant}) (#5564)`, async () => {
    const hook = "↳ Hook · Stop completed";
    const asked = "Print BEGIN, this status, and END:";
    finishedRollout(path, thread, [[asked, "BEGIN\n\nEND"]]);
    const quoted = variant === "fenced" ? `BEGIN\n\n\`\`\`text\n${hook}\n\`\`\`\n\nEND` : `BEGIN\n\n${hook}\n\nEND`;
    elsewhereThread(other, finishedRecords(`${asked}\n${hook}`, variant === "Stop hook below a quoted tip" ? `${quoted}\n${voiceTip}` : quoted));
    foreground = picker;
    const stop = variant.startsWith("Stop hook") ? ["", `  ${hook}`, "  ran the project's stop-check"] : [];
    screen = [`› ${asked}`, `  ${hook}`, "", "• BEGIN", "", `  ${hook}`, "", "  END", `  ${voiceTip}`, ...stop, "", footer, ...idle].join("\n");
    await loaded(other);
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  });

  // After the quoted hook row the prompt may copy more rows shaped like Codex's own: a turn footer, a tip, a prompt mark,
  // an interruption notice. None may end the prompt early, with or without a real Stop hook's message below the tip.
  const copiedRows = { none: null, footer: "Worked for 4s • 7:02 PM", tip: "└ Tip: Use /fork to branch the current chat into a new one.",
    "prompt mark": "› Print the command for this hook:", interruption: "■ Conversation interrupted - tell the model what to do differently." } as const;
  for (const [copied, row] of Object.entries(copiedRows)) for (const stop of [false, true]) heldIt(`refuses a reply read without a hook row quoted in its prompt while a loaded conversation gave it in other Markdown, above a tip (copied ${copied}${stop ? ", Stop hook below" : ""}) (#5564)`, async () => {
    const hook = "↳ Hook · Stop completed";
    const asked = "Print the command for this hook:";
    finishedRollout(path, thread, [[asked, "Run this:\n\nbun run check"]]);
    elsewhereThread(other, finishedRecords(row === null ? `${asked}\n${hook}` : `${asked}\n${hook}\n\n${row}`, "**Run this:**\n\n```bash\nbun run check\n```"));
    foreground = picker;
    const stopped = stop ? ["", `  ${hook}`, "  ran the project's stop-check"] : [];
    screen = [`› ${asked}`, `  ${hook}`, ...(row === null ? [] : ["", `  ${row}`]), "", "• Run this:", "", "  bun run check", `  ${voiceTip}`, ...stopped, "", footer, ...idle].join("\n");
    await loaded(other);
    expect(await resolve()).toBeNull();
    expect(await codexOpenRollout(root, root, home)).toBeNull();
  });

  // A footer row copied into the reply: origin/main's reading binds the conversation that gave the whole reply
  heldIt("binds the conversation whose reply copies a turn footer above a tip, as origin/main does (#5564)", async () => {
    const copied = "Worked for 4s • 7:02 PM";
    finishedRollout(path, thread, [[tipPrompt, clippedTail]]);
    const picked = elsewhereThread(other, finishedRecords(tipPrompt, `The survey log reads:\n\n${copied}\n\n${clippedTail}`));
    foreground = picker;
    screen = [...finishedTurn(tipPrompt, ["• The survey log reads:", "", `  ${copied}`, "", `  ${clippedTail}`, `  ${voiceTip}`]), ...idle].join("\n");
    await loaded(other);
    expect(await resolve()).toBe(picked);
  });

  // The tip-less reading runs only for a tip right above the turn footer; with a Stop hook's message between, none runs
  heldIt("leaves a short reply above a tip with a Stop hook's message below it unbound, as origin/main does (#5564)", async () => {
    const asked = "Print BEGIN and END:";
    finishedRollout(path, thread, [[asked, "BEGIN\n\nEND"]]);
    elsewhereThread(other, finishedRecords("What changed?", "The report is ready."));
    foreground = picker;
    screen = [`› ${asked}`, "", "• BEGIN", "", "  END", `  ${voiceTip}`, "", "  ↳ Hook · Stop completed", "  ran the project's stop-check", "", footer, ...idle].join("\n");
    await loaded(thread, other);
    expect(await resolve()).toBeNull();
  });

  heldIt("refuses a visible suffix that also ends a clipped reply quoting the voice tip (#5564)", async () => {
    finishedRollout(path, thread, [[tipPrompt, clippedTail]]);
    conversationB([[tipPrompt, `The survey started at dawn. ${clippedTail}\n${voiceTip}`]]);
    foreground = picker;
    screen = clippedTip();
    await loaded(threadB);
    await expect(paneTranscript(root, home, labelledSnapshot())).rejects.toMatchObject({ message: "no_session_path" });
  });

  heldIt("keeps a unique clipped reply when an unrelated prompt quotes the voice tip (#5564)", async () => {
    finishedRollout(path, thread, [[tipPrompt, `The survey started at dawn. ${clippedTail}`]]);
    conversationB([[voiceTip, "Use the keyboard shortcut."]]);
    foreground = picker;
    screen = clippedTip();
    await loaded(thread);
    expect(await resolve()).toBe(path);
  });

  heldIt("keeps a unique clipped reply above another Codex tip (#5564)", async () => {
    finishedRollout(path, thread, [[tipPrompt, `The survey started at dawn. ${clippedTail}`]]);
    conversationB([["What changed?", "The report is ready."]]);
    foreground = picker;
    screen = clippedTip().replace(voiceTip, rotatingTips[1]!);
    await loaded(thread);
    expect(await resolve()).toBe(path);
  });

  it("binds an answer that ends in a fenced block under its bullet, whose fence line Codex does not draw", async () => {
    finishedRollout(path, thread, [[fencedPrompt, fenced]]);
    foreground = fresh(2147483520);
    screen = fencedScreen();
    expect(await resolve()).toBe(path);
  });

  heldIt("binds no fenced answer a conversation of another folder that Codex has loaded ended on too, whatever the fence's language", async () => {
    finishedRollout(path, thread, [["Something else entirely, asked long before", "An earlier answer of this folder's conversation."], [fencedPrompt, fenced]]);
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f77";
    elsewhereThread(elsewhere, finishedRecords(fencedPrompt, fenced));
    foreground = [{ pid: 2147483521, argv: ["codex", "resume", "--all"] }];
    screen = fencedScreen();
    await loaded(elsewhere);
    expect(await resolve()).toBeNull();
  });

  it("binds no fenced answer the conversation the pane's title names, of another folder, ended on too", async () => {
    finishedRollout(path, thread, [[fencedPrompt, fenced]]);
    const fileX = otherFolderThread([]);
    appendFileSync(fileX, `${finishedRecords(fencedPrompt, fenced).map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    foreground = [{ pid: 2147483522, argv: ["codex", "resume", "--all"] }];
    title = shortened;
    screen = fencedScreen();
    expect(await resolve()).toBeNull();
  });

  it("requires a distinguishing screen for a cross-folder resume with the same finished exchange nearby", async () => {
    finishedRollout(path, thread, [[fencedPrompt, fenced]]);
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f79";
    const fileX = elsewhereThread(elsewhere, finishedRecords(fencedPrompt, fenced));
    foreground = [{ pid: 2147483523, argv: ["codex", "resume", elsewhere] }];
    screen = fencedScreen();
    expect(await resolve()).toBeNull();
    finishedRollout(path, thread, [["A different local prompt", "An unrelated local answer."]]);
    expect(await resolve()).toBe(fileX);
    finishedRollout(path, thread, [["thanks", "You're welcome!"]]);
    writeFileSync(fileX, `${[{ type: "session_meta", payload: { id: elsewhere, cwd: join(root, `elsewhere-${elsewhere.slice(-4)}`), source: "cli" } }, ...finishedRecords("thanks", "You're welcome!")].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    foreground = [{ pid: 2147483524, argv: ["codex", "resume", elsewhere] }];
    screen = [...header(), "› thanks", "", "", "• You're welcome!", "", footer, ...idle].join("\n");
    expect(await resolve()).toBeNull();
    finishedRollout(path, thread, [["A different local prompt", "An unrelated local answer."]]);
    expect(await resolve()).toBe(fileX);
  });

  it("binds no scrolled answer of the parent while the pane's own conversation is a fork whose history was not read (the adversarial review's F2)", async () => {
    conversationB([["Print the script", `\`\`\`python\n${script}\n\`\`\``]]);
    writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { id: thread, cwd: root, history_base: { thread_id: "01a0c7a1-56d9-7e20-9f08-cccccccccccc", end_ordinal_exclusive: 6, end_byte_offset: 4000 } } })}\n`);
    foreground = fresh(2147483525);
    screen = scrolled();
    const first = await resolve();
    appendFileSync(path, `${[{ type: "event_msg", payload: { type: "task_started", turn_id: "x1" } }, { type: "event_msg", payload: { type: "user_message", message: "Now rename every variable" } }].map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    screen = [...script.split("\n").slice(-10).map((line) => `  ${line}`), "", footer, "", "› Now rename every variable", "", "• Working (12s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");
    expect([first, await resolve()]).toEqual([null, null]);
  });

  it("binds no scrolled answer two conversations of the folder ended on, nor one another's tool printed", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const fileB = conversationB([[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    foreground = fresh(2147483512);
    screen = scrolled();
    expect(await resolve()).toBeNull();
    writeFileSync(fileB, [
      { type: "session_meta", payload: { id: threadB, cwd: root } },
      { type: "event_msg", payload: { type: "user_message", message: "Show the script" } },
      { type: "event_msg", payload: { type: "item_completed", turn_id: "turn-0", item: { type: "CommandExecution", command: "cat script.py", aggregated_output: script } } },
      { type: "event_msg", payload: { type: "agent_message", message: "Shown." } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-0", last_agent_message: "Shown." } },
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    expect(await resolve()).toBeNull();
  });

  heldIt("binds no scrolled answer a conversation of another folder that Codex has loaded ended on too", async () => {
    const fenced = `\`\`\`python\n${script}\n\`\`\``;
    finishedRollout(path, thread, [[scriptPrompt, fenced]]);
    // a resume through the picker opens a thread of another folder in this pane (#896): Codex keeps it loaded
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f58";
    elsewhereThread(elsewhere, [
      { type: "event_msg", payload: { type: "user_message", message: scriptPrompt } },
      { type: "event_msg", payload: { type: "agent_message", message: fenced } },
      { type: "event_msg", payload: { type: "task_complete", turn_id: "turn-0", last_agent_message: fenced } },
    ]);
    foreground = fresh(2147483515);
    screen = scrolled();
    const holder = await loaded(elsewhere);
    expect(await resolve()).toBeNull();
    holder.kill();
    await holder.exited;
    expect(await resolve()).toBe(path);
  });

  for (const shape of ["under its bullet, below the pane's own prompt", "its start scrolled off"] as const) {
    it(`binds no conversation that ended on the drawn text of the pane's own linked answer (${shape})`, async () => {
      const rows = Array.from({ length: shape === "its start scrolled off" ? 38 : 0 }, (_, at) => `Region ${at} is rolled out by its owner with the rollback step listed beside it in the plan.`);
      const ending = (target: string) => `The rollout notes cover every region in order, each with its owner and its rollback step, and the on-call steps are in ${target} and nowhere else.`;
      const recorded = [...rows, ending(`[the runbook](${join(root, "docs", "runbook.md")})`)].join("\n");
      const drawn = [...rows, ending("the runbook (docs/runbook.md)")].join("\n");
      const fileB = conversationB([["Write the rollout notes", recorded]]);
      finishedRollout(path, thread, [["Read the other pane and relay what it says", drawn]]);
      foreground = fresh(2147483540 + (shape === "its start scrolled off" ? 1 : 0));
      const body = [...rows.map((row) => `  ${row}`), ...wrapped("  ", ending("the runbook (docs/runbook.md)"))];
      screen = shape === "its start scrolled off"
        ? [...body.slice(-30), "", footer, ...idle].join("\n")
        : [...header(), "› Write the rollout notes", "", `•${body[0]!.slice(1)}`, ...body.slice(1), "", footer, ...idle].join("\n");
      const found = await resolve();
      expect(found === path ? "A, which the pane only relayed to" : found === fileB ? "B" : found).toBeNull();
    });
  }

  it("binds no conversation that ended on the drawn text of the pane's own answer where Codex numbers a list or draws a task mark its own way", async () => {
    // Codex counts items written "1." and draws a mark for "[x]"
    const items = Array.from({ length: 36 }, (_, at) => `Region ${String.fromCharCode(97 + at % 26)}${String.fromCharCode(97 + (at * 7) % 26)} is rolled out by its owner with the rollback step listed beside it in the plan`);
    const recorded = [...items.map((item) => `1. ${item}`), "- [x] every region above has an owner"].join("\n");
    const drawn = [...items.map((item, at) => `${at + 1}. ${item}`), "- ✔ every region above has an owner"].join("\n");
    const fileB = conversationB([["Write the rollout order", recorded]]);
    finishedRollout(path, thread, [["Read the other pane and relay what it says", drawn]]);
    foreground = fresh(2147483546);
    screen = [...drawn.split("\n").slice(-30).map((row) => `  ${row}`), "", footer, ...idle].join("\n");
    const found = await resolve();
    expect(found === path ? "A, which the pane only relayed to" : found === fileB ? "B" : found).toBeNull();
  });

  const drawings: Record<string, { written: string[]; drawn: string[]; closing?: string }> = {
    "emphasis and inline code": { written: ["The **nightly** job reads `config.toml` and _skips_ every empty region it finds."], drawn: ["The nightly job reads config.toml and skips every empty region it finds."] },
    "an ordered list it numbers itself": { written: ["1. east region checked and clean", "1. west region checked and late", "1. north region skipped for now"], drawn: ["1. east region checked and clean", "2. west region checked and late", "3. north region skipped for now"] },
    "a table": { written: ["| Region | Status |", "| --- | --- |", "| east | clean |", "| west | late |"], drawn: ["Region  Status", "──────────────", "east    clean", "west    late"] },
    "a heading": { written: ["## Result of the nightly check"], drawn: ["Result of the nightly check"] },
    "a link whose label is its target": { written: ["Read [https://example.com/runbook](https://example.com/runbook) before the next run."], drawn: ["Read https://example.com/runbook (https://example.com/runbook) before the next run."] },
    "a bare URL": { written: ["Read https://example.com/runbook before the next run."], drawn: ["Read https://example.com/runbook (https://example.com/runbook) before the next run."] },
    "a named entity that is a sign": { written: ["Billing &amp; invoicing were both checked against the ledger."], drawn: ["Billing & invoicing were both checked against the ledger."] },
    "a named entity that is a letter": { written: ["The caf&eacute; ledger and the r&eacute;sum&eacute; of the nightly run were both checked."], drawn: ["The café ledger and the résumé of the nightly run were both checked."] },
    "short autolinks, one on each short row": {
      written: ["east", "west", "north", "south", "centre", "coast", "plain", "ridge", "delta", "basin"].map((region, row) => `- ${region}: <https://ops.example.com/${region[0]}${row}>`),
      drawn: ["east", "west", "north", "south", "centre", "coast", "plain", "ridge", "delta", "basin"].map((region, row) => `- ${region}: https://ops.example.com/${region[0]}${row} (https://ops.example.com/${region[0]}${row})`),
      closing: "",
    },
    "short mail autolinks": {
      written: ["ana", "bo", "cy", "dee", "eli", "fay", "gus", "hal", "ida", "jo"].map((name) => `- ${name}: <${name}@ops.example.com>`),
      drawn: ["ana", "bo", "cy", "dee", "eli", "fay", "gus", "hal", "ida", "jo"].map((name) => `- ${name}: ${name}@ops.example.com (mailto:${name}@ops.example.com)`),
      closing: "",
    },
    "a table drawn as records": {
      written: ["| Region | Owner | Status |", "| --- | --- | --- |", ...["east", "west", "north", "south", "centre", "coast"].map((region, row) => `| ${region} | team ${"abcdef"[row]} | ${row % 2 ? "late" : "clean"} |`)],
      drawn: ["east", "west", "north", "south", "centre", "coast"].flatMap((region, row) => [`Region: ${region}`, `Owner: team ${"abcdef"[row]}`, `Status: ${row % 2 ? "late" : "clean"}`, ""]),
      closing: "",
    },
    "a table whose columns both wrap": {
      written: ["| What was checked | What was found |", "| --- | --- |", ...["east", "west", "north", "south", "centre", "coast"].map((region) => `| the ${region} ledger of the nightly run | every ${region} entry agrees with its invoice |`)],
      drawn: ["east", "west", "north", "south", "centre", "coast"].flatMap((region) => [`the ${region} ledger of   every ${region} entry agrees`, `the nightly run       with its invoice`]),
      closing: "",
    },
    "named entities that are letters, all along": {
      written: Array.from({ length: 8 }, (_, row) => `- r&eacute;sum&eacute; ${"abcdefgh"[row]} du caf&eacute; na&iuml;f, d&eacute;j&agrave; v&eacute;rifi&eacute;`),
      drawn: Array.from({ length: 8 }, (_, row) => `- résumé ${"abcdefgh"[row]} du café naïf, déjà vérifié`),
      closing: "",
    },
    // each row written "1.": Codex counts them, so the screen shows figures the record does not hold
    "a table drawn as records, below a list it numbers itself": {
      written: [...["east", "west", "north", "south", "centre", "coast", "plain", "ridge", "delta", "basin", "marsh", "fjord"].map((region, row) => `1. ${region} region checked and ${row % 2 ? "late" : "clean"}`), "",
        "| Region | Owner | Status |", "| --- | --- | --- |", ...["east", "west", "north", "south"].map((region, row) => `| ${region} | team ${"abcd"[row]} | ${row % 2 ? "late" : "clean"} |`)],
      drawn: [...["east", "west", "north", "south", "centre", "coast", "plain", "ridge", "delta", "basin", "marsh", "fjord"].map((region, row) => `${row + 1}. ${region} region checked and ${row % 2 ? "late" : "clean"}`), "",
        ...["east", "west", "north", "south"].flatMap((region, row) => [`Region: ${region}`, `Owner: team ${"abcd"[row]}`, `Status: ${row % 2 ? "late" : "clean"}`, ""])],
      closing: "",
    },
    // the adversarial review of the follow-up: what Codex draws in parentheses after a link is in no record of the
    // pane's own (the "mailto:" of a mail autolink, as the mail drawing above models it)
    "a table of mail autolinks drawn as records": {
      written: ["| Name | Reach |", "| --- | --- |", ...["ana", "bo", "cy", "dee", "eli", "fay", "gus", "hal", "ida", "jo", "kit", "lou"].map((name) => `| ${name} | <${name}@ops.example.com> |`)],
      drawn: ["ana", "bo", "cy", "dee", "eli", "fay", "gus", "hal", "ida", "jo", "kit", "lou"].flatMap((name) => [`Name: ${name}`, `Reach: ${name}@ops.example.com (mailto:${name}@ops.example.com)`, ""]),
      closing: "",
    },
    "numeric entities that are letters, all along": {
      written: Array.from({ length: 8 }, (_, row) => `- r&#233;sum&#233; ${"abcdefgh"[row]} du caf&#233; na&#239;f, d&#233;j&#224; v&#233;rifi&#233;`),
      drawn: Array.from({ length: 8 }, (_, row) => `- résumé ${"abcdefgh"[row]} du café naïf, déjà vérifié`),
      closing: "",
    },
  };
  for (const [at, [name, { written, drawn, closing: ending }]] of Object.entries(drawings).entries()) {
    it(`binds no conversation that ended on the drawn text of the pane's own answer, its prompt off screen (${name})`, async () => {
      const closing = ending === undefined ? ["That is everything the nightly check found this time."] : [];
      for (const [shape, head] of [["its start scrolled off", Array.from({ length: 40 }, (_, row) => `Step ${row} of the rollout was checked against its region and reported clean.`)],
        ["under its bullet, below a tool's row", ["The nightly check, region by region, with what it found in each of them:"]]] as const) {
        finishedRollout(path, thread, [["Summarize the nightly check", [...head, ...written, ...closing].join(written[0]!.startsWith("|") || written[0]!.startsWith("- ") || ending === "" ? "\n" : "\n\n")]]);
        const relayed = [...head, ...drawn, ...closing].filter((row, row_at, rows) => row !== "" || row_at < rows.length - 1);
        const fileA = join(home, "sessions", `rollout-${threadB}.jsonl`);
        if (shape === "its start scrolled off") conversationB([["Relay what the other pane says", relayed.join("\n")]]);
        else finishedRollout(fileA, threadB, [["Relay what the other pane says", relayed.join("\n")]]);
        foreground = fresh(2147483400 + at * 2 + (shape === "its start scrolled off" ? 0 : 1));
        screen = (shape === "its start scrolled off" ? [...relayed.slice(-28).map((row) => `  ${row}`)]
          : ["• Ran bun run nightly-check", "  └ 164 regions read", "", `• ${relayed[0]}`, ...relayed.slice(1).map((row) => `  ${row}`)]).concat(["", footer, ...idle]).join("\n");
        const found = await resolve();
        expect([shape, found === fileA ? "the one that only relayed it" : found]).toEqual([shape, null]);
      }
    });
  }

  const findings = ["The eastern ledger agrees with every invoice filed before the audit began.",
    "Northern warehouses reported two pallets missing after the storm closed the harbour.",
    "Quarterly figures therefore stay provisional until the insurers confirm their estimate."];
  const backwards = (sentence: string) => sentence.replace(/\.$/, "").split(" ").reverse().join(" ");

  it("binds the pane's own scrolled answer beside a conversation that holds every word of its end, in records apart", async () => {
    const rows = [...Array.from({ length: 40 }, (_, row) => `Step ${row} of the rollout was checked against its region and reported clean.`), ...findings];
    finishedRollout(path, thread, [["Report on the audit", rows.join("\n")]]);
    conversationB(findings.map((sentence, at) => [`Say sentence ${at} backwards`, backwards(sentence)] as const));
    foreground = fresh(2147483430);
    screen = [...rows.slice(-30).map((row) => `  ${row}`), "", footer, ...idle].join("\n");
    expect(await resolve()).toBe(path);
  });

  it("binds no scrolled answer beside a conversation one of whose answers holds every word of its end, in another order", async () => {
    const rows = [...Array.from({ length: 40 }, (_, row) => `Step ${row} of the rollout was checked against its region and reported clean.`), ...findings];
    finishedRollout(path, thread, [["Report on the audit", rows.join("\n")]]);
    conversationB([["Say the three sentences backwards", findings.map(backwards).reverse().join(", ")]]);
    foreground = fresh(2147483431);
    screen = [...rows.slice(-30).map((row) => `  ${row}`), "", footer, ...idle].join("\n");
    expect(await resolve()).toBeNull();
  });

  it("binds the pane's own fenced answer under its prompt beside a conversation one of whose answers holds every word of it, in another order", async () => {
    finishedRollout(path, thread, [[fencedPrompt, fenced]]);
    conversationB([["Say it backwards", fenced.replace(/[^A-Za-z]+/g, " ").trim().split(" ").reverse().join(" ")]]);
    foreground = fresh(2147483432);
    screen = fencedScreen();
    expect(await resolve()).toBe(path);
  });

  it("binds the pane's own scrolled answer beside a conversation whose tool printed a run of named entities that are signs", async () => {
    const rows = [...Array.from({ length: 40 }, (_, row) => `Step ${row} of the rollout was checked against its region and reported clean.`),
      "Let me know if you want me to run the whole suite again before the next push."];
    finishedRollout(path, thread, [["Report on the rollout", rows.join("\n")]]);
    const fileB = conversationB([]);
    const record = (payload: Record<string, unknown>, type = "event_msg") => `${JSON.stringify({ type, payload })}\n`;
    appendFileSync(fileB, record({ type: "task_started", turn_id: "turn-0" }) + record({ type: "user_message", message: "Show the page" })
      + record({ type: "function_call_output", call_id: "c1", output: JSON.stringify({ output: "<tr><td>a&nbsp;&nbsp;&nbsp;b</td><td>&lt;&amp;&gt;</td></tr>", metadata: { exit_code: 0 } }) }, "response_item")
      + record({ type: "agent_message", message: "Shown." }) + record({ type: "task_complete", turn_id: "turn-0", last_agent_message: "Shown." }));
    foreground = fresh(2147483434);
    screen = [...rows.slice(-30).map((row) => `  ${row}`), "", footer, ...idle].join("\n");
    expect(await resolve()).toBe(path);
  });

  heldIt("binds no scrolled answer beside a loaded conversation of another folder whose read was cut inside a tool's output that holds it", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f78";
    const file = elsewhereThread(elsewhere, []);
    const record = (payload: Record<string, unknown>, type = "event_msg") => `${JSON.stringify({ type, payload })}\n`;
    const filler = "an unrelated line of output that the read has to carry past its budget. ".repeat(16_000);
    appendFileSync(file, record({ type: "task_started", turn_id: "turn-0" }) + record({ type: "user_message", message: "Show the script" })
      + record({ type: "function_call_output", call_id: "c1", output: JSON.stringify({ output: `${filler}\n${script}`, metadata: { exit_code: 0 } }) }, "response_item")
      + record({ type: "agent_message", message: "Shown." }) + record({ type: "task_complete", turn_id: "turn-0", last_agent_message: "Shown." }));
    expect(statSync(file).size).toBeGreaterThan(1024 * 1024);
    foreground = fresh(2147483433);
    screen = scrolled();
    const holder = await loaded(elsewhere);
    expect(await resolve()).toBeNull();
    holder.kill();
    await holder.exited;
    expect(await resolve()).toBe(path);
  });

  it("binds no scrolled answer whose visible end holds too few letters to tell who else may have said it", async () => {
    // the pane's own wrote "1." on every row, each a figure with its unit in parentheses; Codex counts the rows.
    const figures = Array.from({ length: 44 }, (_, row) => `${137 + row * 29} (ms)`);
    const heading = "Timings of the forty-four regions, slowest last:";
    const drawn = [heading, ...figures.map((figure, row) => `${row + 1}. ${figure}`)];
    const fileB = conversationB([["Time every region", [heading, ...figures.map((figure) => `1. ${figure}`)].join("\n")]]);
    finishedRollout(path, thread, [["Read the other pane and relay what it says", drawn.join("\n")]]);
    foreground = fresh(2147483580);
    screen = [...drawn.slice(-30).map((row) => `  ${row}`), "", footer, ...idle].join("\n");
    const found = await resolve();
    expect(found === path ? "A, which the pane only relayed to" : found === fileB ? "B" : found).toBeNull();
  });

  for (const cut of ["its finished answer, longer than the read", "a tool's output, longer than the read", "a turn begun before the read, its finish not written yet"] as const) {
    it(`binds no scrolled answer beside a conversation whose read was cut inside what tells (${cut})`, async () => {
      finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
      const fileB = conversationB([]);
      const record = (payload: Record<string, unknown>, type = "event_msg") => `${JSON.stringify({ type, payload })}\n`;
      const filler = "an unrelated line of output that the read has to carry past its budget. ".repeat(16_000);
      appendFileSync(fileB, record({ type: "task_started", turn_id: "turn-0" }) + record({ type: "user_message", message: "Show the script" }));
      if (cut === "its finished answer, longer than the read") {
        const long = `${filler}\n\n\`\`\`python\n${script}\n\`\`\``;
        appendFileSync(fileB, record({ type: "agent_message", message: long }) + record({ type: "task_complete", turn_id: "turn-0", last_agent_message: long }));
      } else if (cut === "a tool's output, longer than the read") {
        appendFileSync(fileB, record({ type: "function_call_output", call_id: "c1", output: JSON.stringify({ output: `${filler}\n${script}`, metadata: { exit_code: 0 } }) }, "response_item")
          + record({ type: "agent_message", message: "Shown." }) + record({ type: "task_complete", turn_id: "turn-0", last_agent_message: "Shown." }));
      } else {
        appendFileSync(fileB, Array.from({ length: 1200 }, (_, at) => record({ type: "function_call_output", call_id: `c${at}`, output: JSON.stringify({ output: `line ${at} ${"x".repeat(1000)}` }) }, "response_item")).join(""));
      }
      expect(statSync(fileB).size).toBeGreaterThan(1024 * 1024);
      foreground = fresh(2147483542 + ["its finished answer, longer than the read", "a tool's output, longer than the read", "a turn begun before the read, its finish not written yet"].indexOf(cut));
      screen = scrolled();
      expect(await resolve()).toBeNull();
    });
  }

  it.skipIf(process.platform !== "linux")("binds no scrolled answer while what Codex has loaded cannot be read", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f57";
    elsewhereThread(elsewhere, finishedRecords("Something else", "Unrelated."));
    const holder = await loadedUnreadably(elsewhere);
    foreground = fresh(2147483530);
    screen = scrolled();
    expect(await resolve()).toBeNull();
    holder.kill();
    await holder.exited;
    expect(await resolve()).toBe(path);
  }, 20_000);

  it.skipIf(process.platform !== "linux")("answers nothing when the pane moved to another conversation while the loaded threads were read", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const locks = join(home, "thread-writer-locks");
    mkdirSync(locks, { recursive: true });
    foreground = fresh(2147483531);
    screen = scrolled();
    const redrawn = [...header(), "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");
    const list = fs.readdirSync;
    let scans = 0;
    const scan = spyOn(fs, "readdirSync").mockImplementation(((directory: string, ...rest: unknown[]) => {
      if (String(directory).endsWith("thread-writer-locks")) { scans++; screen = redrawn; }
      return (list as (...args: unknown[]) => unknown)(directory, ...rest);
    }) as typeof fs.readdirSync);
    try {
      const found = await resolve();
      expect(scans).toBeGreaterThan(0);
      expect(found).toBeNull();
    } finally { scan.mockRestore(); }
    screen = scrolled();
    expect(await resolve()).toBe(path);
  });

  // the merge pass's review of #3582: a lookup that cannot bind ran every scan again, every 2 s
  for (const refused of ["a scrolled answer beside a turn under way", "a short answer two conversations ended on", "a short answer that ties the pane"] as const) {
    it(`scans no rollout again for a lookup whose screen and rollouts stand as they were (${refused})`, async () => {
      const rows = 400;
      const unrelated = Array.from({ length: rows / 4 }, (_, at) => [`Unrelated prompt number ${at}`, `unrelated reply number ${at}`] as const);
      let fileB: string;
      if (refused === "a scrolled answer beside a turn under way") {
        finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
        fileB = conversationB(unrelated);
        appendFileSync(fileB, `${JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "turn-under-way" } })}\n`);
        screen = scrolled();
      } else {
        finishedRollout(path, thread, [["thanks", "You're welcome!"]]);
        fileB = conversationB(refused === "a short answer that ties the pane" ? unrelated : [...unrelated, ["thanks", "You're welcome!"]]);
        screen = [...header(), "› thanks", "", "", "• You're welcome!", "", footer, ...idle].join("\n");
      }
      const found = refused === "a short answer that ties the pane" ? path : null;
      foreground = fresh(2147483532 + ["a scrolled answer beside a turn under way", "a short answer two conversations ended on", "a short answer that ties the pane"].indexOf(refused));
      using parse = spyOn(JSON, "parse");
      const parsed = async () => { const from = parse.mock.calls.length; const found = await resolve(); return [found, parse.mock.calls.length - from] as const; };
      const [first] = await parsed();
      const [second, unchanged] = await parsed();
      appendFileSync(fileB, `${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: `${Math.random()}` } })}\n`);
      const [third, changed] = await parsed();
      expect([first, second, third]).toEqual([found, found, found]);
      expect(changed - unchanged).toBeGreaterThan(rows / 4);
    });
  }

  it("binds no scrolled answer beside a fork with a turn of its own whose earlier rollout was not found", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const fileB = conversationB([["Something of its own", "An answer of its own, which says nothing of the script."]]);
    const records = fs.readFileSync(fileB, "utf8").split("\n").slice(1).join("\n");
    writeFileSync(fileB, `${JSON.stringify({ type: "session_meta", payload: { id: threadB, cwd: root, history_base: { thread_id: "01a0c7a1-56d9-7e20-9f08-cccccccccccc", end_ordinal_exclusive: 6, end_byte_offset: 4000 } } })}\n${records}`);
    foreground = fresh(2147483551);
    screen = scrolled();
    expect(await resolve()).toBeNull();
  });

  it("reads no rollout a second time for the same question, and reads again the one that grew", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const fileB = conversationB(Array.from({ length: 2600 }, (_, at) => [`Unrelated prompt number ${at}, as long as it takes to fill the read past its budget of one mebibyte`, `unrelated reply number ${at}, as long again, so that this conversation is longer than what a lookup reads of it`] as const));
    expect(statSync(fileB).size).toBeGreaterThan(1024 * 1024);
    screen = scrolled();
    foreground = fresh(2147483552);
    using read = spyOn(fs, "readSync");
    const reads = async () => { const from = read.mock.calls.length; const found = await resolve(); return [found, read.mock.calls.length - from] as const; };
    const [first, weighed] = await reads();
    const [second, unchanged] = await reads();
    appendFileSync(fileB, `${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: "one more" } })}\n`);
    const [third, changed] = await reads();
    expect([first, second, third]).toEqual([path, path, path]);
    expect([weighed > unchanged, changed > unchanged]).toEqual([true, true]);
  });

  it("scans again only the read that grew, for a pane tied by its short last turn", async () => {
    finishedRollout(path, thread, [["thanks", "You're welcome!"]]);
    const rows = 400;
    const files = Array.from({ length: 3 }, (_, at) => {
      const id = `01a0c7a1-56d9-7e20-9f08-${String(900 + at).padStart(12, "0")}`;
      const file = join(home, "sessions", `rollout-${id}.jsonl`);
      finishedRollout(file, id, Array.from({ length: rows / 4 }, (_, turn) => [`Unrelated prompt number ${turn} of ${at}`, `unrelated reply number ${turn} of ${at}`] as const));
      addThread(id, file, root, 1, 2 + at);
      return file;
    });
    const grow = (file: string) => appendFileSync(file, `${JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: `${Math.random()}` } })}\n`);
    screen = [...header(), "› thanks", "", "", "• You're welcome!", "", footer, ...idle].join("\n");
    foreground = fresh(2147483550);
    using parse = spyOn(JSON, "parse");
    const parsed = async () => { const from = parse.mock.calls.length; const found = await resolve(); return [found, parse.mock.calls.length - from] as const; };
    const [first] = await parsed();
    const [, unchanged] = await parsed();
    grow(files[2]!);
    const [second, oneGrew] = await parsed();
    for (const file of files) grow(file);
    const [third, allGrew] = await parsed();
    expect([first, second, third]).toEqual([path, path, path]);
    expect((oneGrew - unchanged) * 2).toBeLessThan(allGrew - unchanged);
  });

  it("binds no scrolled answer while another conversation of the folder has a turn under way, or the folder holds more than are read", async () => {
    finishedRollout(path, thread, [[scriptPrompt, `\`\`\`python\n${script}\n\`\`\``]]);
    const fileB = conversationB([]);
    appendFileSync(fileB, `${JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "turn-0" } })}\n${JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Print the script again" } })}\n`);
    foreground = fresh(2147483513);
    screen = scrolled();
    expect(await resolve()).toBeNull();
    appendFileSync(fileB, `${JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: "turn-0", last_agent_message: "No." } })}\n`);
    expect(await resolve()).toBe(path);
    const db = new Database(join(home, "state_5.sqlite"));
    for (let at = 0; at < 31; at++) {
      const id = `01a0c7a1-56d9-7e20-9f08-${String(at).padStart(12, "0")}`;
      const file = join(home, "sessions", `rollout-${id}.jsonl`);
      finishedRollout(file, id, [[`Unrelated prompt number ${at}`, `unrelated reply number ${at}`]]);
      db.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, ?, 'cli')").run(id, file, root, 4 + at);
    }
    db.close();
    foreground = fresh(2147483514);
    expect(await resolve()).toBeNull();
  });
});


describe("a Codex pane whose last answer is shorter than 64 letters and digits binds only its own conversation (#3262 case 2)", () => {
  const live = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  const asked = "Do not run any tools. Reply with just the word ok and nothing else.";
  const otherThread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc59";
  type RolloutRecord = { type: string; payload: Record<string, unknown> };

  /**
   * One turn as Codex 0.164 records it: the prompt (the event the chat parser reads, and the UserMessage item
   * the footer paths read), the answer, and, once the turn finished, its task_complete.
   */
  const turn = (id: string, prompt: string, reply: string, finished = true): RolloutRecord[] => [
    { type: "event_msg", payload: { type: "user_message", message: prompt } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: id, item: { type: "UserMessage", content: [{ type: "input_text", text: prompt }] } } },
    { type: "event_msg", payload: { type: "agent_message", message: reply } },
    ...(finished ? [{ type: "event_msg", payload: { type: "task_complete", turn_id: id, last_agent_message: reply } }] : []),
  ];

  const writeRollout = (file: string, id: string, records: RolloutRecord[], header: Record<string, unknown> = {}): void => {
    writeFileSync(file, [{ type: "session_meta", payload: { id, cwd: root, ...header } }, ...records].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  };

  const folderThread = (id: string, records: RolloutRecord[], updated = 1): string => {
    const file = join(home, "sessions", `rollout-${id}.jsonl`);
    writeRollout(file, id, records);
    addThread(id, file, root, 1, updated);
    return file;
  };

  const footed = (prompt: readonly string[], body: readonly string[]): string => [
    "  >_ OpenAI Codex (v0.164.0)",
    "     /tmp/proj",
    "",
    ...prompt,
    "",
    "",
    ...body,
    "",
    "  Worked for 1s • 7:05 PM",
    "",
    "",
    "",
    "› Ask Codex to do anything",
    "",
    "  GPT-6-Luna low · /tmp/proj · Reply with one word",
    "  ← for agents · ? for shortcuts",
  ].join("\n");

  it("binds the one conversation that finished the short turn shown, while that screen stands", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    expect([await resolve(), await resolve()]).toEqual([path, path]);
    expect(await codexOpenRollout(root, root, home)).toBeNull();
    appendFileSync(path, `${turn("t2", "And now the word done.", "", false).slice(0, 2).map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    const idleRows = screen.split("› Ask Codex")[0]!;
    screen = `${idleRows}› And now the word done.\n\n• Working (2s • esc to interrupt)\n\n› Ask Codex to do anything\n\n  GPT-6-Luna low · /tmp/proj\n  ← for agents · ? for shortcuts`;
    expect(await resolve()).toBeNull();
    appendFileSync(path, `${turn("t2", "And now the word done.", "done").slice(2).map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    screen = `${idleRows}› And now the word done.\n\n\n• done\n\n  Worked for 2s • 7:06 PM\n\n\n\n› Ask Codex to do anything\n\n  GPT-6-Luna low · /tmp/proj\n  ← for agents · ? for shortcuts`;
    expect(await resolve()).toBe(path);
  });

  it("takes no short answer for a pane whose command line resumed a thread the store does not hold", async () => {
    writeRollout(path, thread, turn("t1", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    foreground = [{ pid: 2147483644, argv: ["/usr/bin/codex", "resume", "01a0c7a1-56d9-7e20-9f08-eeeeeeeeeeee"] }];
    expect(await resolve()).toBeNull();
    foreground = [{ pid: 2147483643, argv: ["/usr/bin/codex"] }];
    expect(await resolve()).toBe(path);
  });

  it("keeps a whole rendered commentary bound after tools scroll it away", async () => {
    foreground = live;
    const reply = `**The application requirements are verified against the original posting.** ${answer}`;
    writeRollout(path, thread, turn("t0", "Inspect the application", reply, false));
    screen = [
      "› Inspect the application", "", `• ${reply.replaceAll("**", "")}`, "",
      "• Ran inspect-application", "  └ Fields checked", "",
      "• Working (4s • esc to interrupt)", "", "› Ask Codex to do anything", "",
      "  GPT-6-Luna low · /tmp/proj",
    ].join("\n");
    expect(await resolve()).toBe(path);
    screen = "• Ran another-command\n  └ More output\n\n• Working (5s • esc to interrupt)";
    expect(await resolve()).toBe(path);
    screen = "";
    expect(await codexOpenRollout(root, root, home)).toBe(path);
  });

  it("leaves a long answer's binding as it was when a short turn follows: kept when the screen no longer tells", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t0", "Explain which conversation this pane shows", answer));
    screen = footed(["› Explain which conversation this pane shows"], [`• ${answer}`]);
    expect(await resolve()).toBe(path);
    appendFileSync(path, `${turn("t1", asked, "ok").map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBe(path);
    screen = "";
    expect(await resolve()).toBe(path);
    expect(await codexOpenRollout(root, root, home)).toBe(path);
  });

  for (const [issue, launch] of [[3725, ["/usr/bin/codex", "resume", thread]], [3491, ["/usr/bin/codex"]]] as const) {
    it(`does not show the previous thread when a picker resume leaves no readable screen (#${issue})`, async () => {
      foreground = [{ pid: 2147483629, argv: [...launch] }];
      using _started = spyOn(processStart, "processStartedAt").mockReturnValue(1_000_000);
      writeRollout(path, thread, turn("t0", "Explain which conversation this pane shows", answer));
      folderThread(otherThread, turn("b1", "Original B request", "ok"));
      if (issue === 3491) {
        screen = footed(["› Explain which conversation this pane shows"], [`• ${answer}`]);
        expect(await resolve()).toBe(path);
      }
      title = issue === 3491 ? "Older named thread B" : null;
      screen = "";
      expect(await resolve()).toBeNull();
      screen = ["• ok", "", "› Ask Codex to do anything"].join("\n");
      expect(await resolve()).toBeNull();
    });
  }

  it("keeps the resumed chat when only a model-change notice is visible", async () => {
    foreground = [{ pid: 2147483629, argv: ["/usr/bin/codex", "resume", thread] }];
    using _started = spyOn(processStart, "processStartedAt").mockReturnValue(1_000_000);
    writeRollout(path, thread, turn("t0", "Explain which conversation this pane shows", answer));
    folderThread(otherThread, turn("b1", "An older conversation", "ok"));
    screen = "OpenAI Codex (v0.164.0)\n• Model changed to gpt-5\n\n› Ask Codex to do anything";
    expect(await resolve()).toBe(path);
  });

  it("drops a long answer's binding once the pane's last turn is another conversation's: it is the one the pane left", async () => {
    foreground = live;
    const fileB = folderThread(otherThread, turn("b1", "Explain which conversation this pane shows", answer));
    writeRollout(path, thread, turn("t1", asked, "ok"));
    screen = footed(["› Explain which conversation this pane shows"], [`• ${answer}`]);
    const got = [await resolve()];
    screen = footed([`› ${asked}`], ["• ok"]);
    got.push(await resolve());
    screen = "";
    got.push(await resolve());
    expect(got).toEqual([fileB, path, null]);
  });

  // a resume in the same TUI opens another conversation without a new thread (the adversarial review's F3)
  it("drops what a short turn tied once the pane shows another conversation of its TUI that no path reads", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    const items = Array.from({ length: 50 }, (_, at) => `- **step ${at}** checks region ${at} and reports its checksum`);
    const fileB = folderThread(otherThread, turn("b1", "List the fifty rollout steps.", items.join("\n")));
    screen = footed([`› ${asked}`], ["• ok"]);
    const got = [await resolve()];
    // /resume opens B: its history is replayed, its last turn footed, the composer idle
    const replayed = [...items.slice(-30).map((item) => `  ${item.replaceAll("**", "")}`), "", "  Worked for 9s • Nov 9 at 7:05 PM"];
    screen = [...replayed, "", "", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");
    got.push(await resolve());
    appendFileSync(fileB, `${turn("b2", "And which step is the slowest?", "", false).slice(0, 2).map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    screen = [...replayed.slice(-12), "", "› And which step is the slowest?", "", "• Working (3s • esc to interrupt)", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");
    got.push(await resolve());
    expect(got).toEqual([path, null, null]);
  });

  const begun = (id: string, prompt: string): string => `${turn(id, prompt, "", false).slice(0, 2).map((entry) => JSON.stringify(entry)).join("\n")}\n`;
  const working = (rows: readonly string[], prompt: string | null): string => [...rows, ...(prompt === null ? [] : ["", `› ${prompt}`]), "", "• Working (12s • esc to interrupt)", "",
    "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");
  const idleComposer = ["", "", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"];

  for (const mode of ["after its own next turn began", "in another TUI of the thread", "under the same prompt, sent to both"] as const) {
    it(`leaves what a short turn tied once the pane shows another conversation, though the first one's turn runs (${mode})`, async () => {
      foreground = live;
      writeRollout(path, thread, turn("t1", asked, "ok"));
      const items = Array.from({ length: 50 }, (_, at) => `- **step ${at}** checks region ${at} and reports its checksum`);
      const fileB = folderThread(otherThread, turn("b1", "List the fifty rollout steps.", items.join("\n")));
      screen = footed([`› ${asked}`], ["• ok"]);
      const got = [await resolve()];
      const sent = mode === "under the same prompt, sent to both" ? "continue" : "Now run the whole suite";
      appendFileSync(path, begun("t2", sent));
      if (mode === "after its own next turn began") {
        screen = working([`› ${asked}`, "", "", "• ok", "", "  Worked for 1s • 7:05 PM"], sent);
        got.push(await resolve());
      }
      const replayed = [...items.slice(-30).map((item) => `  ${item.replaceAll("**", "")}`), "", "  Worked for 9s • Nov 9 at 7:05 PM"];
      screen = [...replayed, ...idleComposer].join("\n");
      got.push(await resolve());
      appendFileSync(fileB, begun("b2", mode === "under the same prompt, sent to both" ? sent : "And which step is the slowest?"));
      screen = working(replayed.slice(-12), mode === "under the same prompt, sent to both" ? sent : "And which step is the slowest?");
      got.push(await resolve());
      screen = working(["• Ran bun test ./server", "  └ 164 pass", "    0 fail"], null);
      got.push(await resolve());
      expect(got).toEqual([path, ...got.slice(1).map(() => null)]);
    });
  }

  heldIt("follows the TUI from what a short turn tied to a loaded conversation of another folder (the adversarial review's F3b)", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    const fileX = otherFolderThread();
    screen = footed([`› ${asked}`], ["• ok"]);
    const got = [await resolve()];
    await loaded(other);
    screen = `• ${otherAnswer}`;
    got.push(await resolve(), await resolve());
    expect(got).toEqual([path, fileX, fileX]);
  });

  it("binds past a Stop hook's message under the answer and a hint row a split pane cuts", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok", "", "  ↳ Hook · Stop completed", "  ran the project's stop-check"]).replace("? for shortcuts", "? for shortcu");
    expect(await resolve()).toBe(path);
  });

  it("takes no conversation that recorded `ok (a)` while the pane's own recorded a link Codex draws that way", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "[ok](/tmp/proj/a)"));
    folderThread(otherThread, turn("t9", asked, "ok (a)"));
    // When the pane shows its own answer as Codex draws the link: label, then the target relative to the folder
    screen = footed([`› ${asked}`], ["• ok (a)"]);
    expect(await resolve()).toBeNull();
  });

  it("takes no conversation that answered `ok` while the pane's own answer goes on in a paragraph shaped like a hook row", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok\n\n↳ Hook · Stop completed\nextra"));
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok", "", "  ↳ Hook · Stop completed", "  extra"]);
    expect(await resolve()).toBeNull();
  });

  it("takes no conversation that finished `ok` while the pane's own shows it and has not recorded its finish yet", async () => {
    foreground = live;
    // the screen and the rollout are read separately: the pane's own turn is drawn finished, its task_complete not written yet
    writeRollout(path, thread, turn("t1", asked, "ok", false));
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBeNull();
  });

  it("takes no short answer while the folder holds more threads than are read (the pane's own outside the 32 newest)", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    folderThread(otherThread, turn("t9", asked, "ok"), 100);
    for (let at = 0; at < 31; at++) {
      folderThread(`01a0c7a1-56d9-7e20-9f08-${String(at).padStart(12, "0")}`, turn("t", `Unrelated prompt number ${at}`, `unrelated reply number ${at}`), 2 + at);
    }
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBeNull();
  });

  heldIt("binds the short answer of the pane's own loaded thread in a folder of more threads than are read (#1478)", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    editThreads("UPDATE threads SET updated_at = 1000 WHERE id = ?", thread);
    for (let at = 0; at < 40; at++) {
      folderThread(`01a0c7a1-56d9-7e20-9f08-${String(at).padStart(12, "0")}`, turn("t", `Unrelated prompt number ${at}`, `unrelated reply number ${at}`), 2 + at);
    }
    screen = footed([`› ${asked}`], ["• ok"]);
    // no Codex holds it loaded, which a thread a TUI shows is trusted to be: a thread the 32 newest leave out could be the one shown
    expect(await resolve()).toBeNull();
    await loaded(thread);
    expect(await resolve()).toBe(path);
    // one of the 32 newest with no rollout to read: the one shown may be none of those read
    rmSync(join(home, "sessions", `rollout-01a0c7a1-56d9-7e20-9f08-${"39".padStart(12, "0")}.jsonl`));
    expect(await resolve()).toBeNull();
  });

  it("binds a short answer beside a thread whose read a long tool output cut above its last prompt (#1478)", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    const [prompt, item, reply, finished] = turn("u1", "Summarize the build log.", "The build passed.");
    const output = { type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "x".repeat(1536 * 1024) } };
    const cut = folderThread(otherThread, [prompt!, item!, output, reply!, finished!], 100);
    expect(statSync(cut).size).toBeGreaterThan(1024 * 1024);
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBe(path);
    // the same read beside a thread that was asked the prompt shown still leaves the terminal
    const same = turn("u1", asked, "Something else.");
    writeRollout(cut, otherThread, [...same.slice(0, 2), output, ...same.slice(2)]);
    expect(await resolve()).toBeNull();
  });

  it("reads only what was appended to a thread whose read a long tool output cut above its last prompt, while what was read of that turn stands (#1478)", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    const output = { type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "x".repeat(1536 * 1024) } };
    const tokens = { type: "event_msg", payload: { type: "token_count", info: "one more" } };
    const exchange = (prompt: string, answer: string) => { const [said, item, reply, finished] = turn("u1", prompt, answer); return [said!, item!, output, reply!, finished!]; };
    // asked something else, in as many bytes as the prompt shown
    const cut = folderThread(otherThread, exchange(asked.replace("nothing else", "nothing more"), "The build passed."), 100);
    screen = footed([`› ${asked}`], ["• ok"]);
    using read = spyOn(fs, "readSync");
    // a read longer than the tail reads' 1 MiB is the look-back for the cut prompt
    const reads = async () => {
      const from = read.mock.calls.length;
      const found = await resolve();
      return [found, read.mock.calls.slice(from).filter(([, buffer]) => buffer.byteLength > 1024 * 1024).length] as const;
    };
    const first = await reads();
    appendFileSync(cut, `${JSON.stringify(tokens)}\n`);
    const appended = await reads();
    // rewritten in place to the same size, asked the prompt shown: what was read stands no more
    writeRollout(cut, otherThread, [...exchange(asked, "The build failed."), tokens]);
    expect([first, appended, await reads()]).toEqual([[path, 1], [path, 0], [null, 1]]);
  });

  describe("puts back only a prompt read whole, from its turn's start (#1478)", () => {
    const started = { type: "event_msg", payload: { type: "task_started", turn_id: "t1" } };
    const part = { type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "UserMessage", content: [{ type: "input_text", text: "Summarize the build log first. " }] } } };
    const output = (bytes: number) => ({ type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "x".repeat(bytes) } });

    it("takes no short answer whose turn began further back than is looked: its prompt may be read in part", async () => {
      foreground = live;
      const [prompt, item, reply, finished] = turn("t1", asked, "ok");
      writeRollout(path, thread, [started, part, output(17 * 1024 * 1024), prompt!, item!, output(1536 * 1024), reply!, finished!]);
      screen = footed([`› ${asked}`], ["• ok"]);
      expect(await resolve()).toBeNull();
    });

    it("binds the short answer of a turn started again by what it was asked since", async () => {
      foreground = live;
      const [prompt, item, reply, finished] = turn("t1", asked, "ok");
      writeRollout(path, thread, [started, part, started, prompt!, item!, output(1536 * 1024), reply!, finished!]);
      screen = footed([`› ${asked}`], ["• ok"]);
      expect(await resolve()).toBe(path);
    });

    it("takes no short answer beside a thread that continues another rollout, whose read cut above its last prompt", async () => {
      foreground = live;
      writeRollout(path, thread, turn("t1", asked, "ok"));
      const [prompt, item, reply, finished] = turn("u1", "Summarize the build log.", "The build passed.");
      const cut = folderThread(otherThread, [], 100);
      writeRollout(cut, otherThread, [prompt!, item!, output(1536 * 1024), reply!, finished!],
        { history_base: { thread_id: "01a0c7a1-56d9-7e20-9f08-cccccccccccc", end_ordinal_exclusive: 5, end_byte_offset: 900 } });
      screen = footed([`› ${asked}`], ["• ok"]);
      expect(await resolve()).toBeNull();
    });
  });

  it("takes no short answer while a thread of the folder has no rollout to read (the pane's own, gone)", async () => {
    foreground = live;
    rmSync(path);
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBeNull();
  });

  // Codex 0.171 compresses a rollout idle for a week into `<name>.jsonl.zst` and removes the `.jsonl`; the row names the
  // `.zst` only later
  for (const named of ["the .jsonl it was made from", "its .jsonl.zst"]) it(`binds a short answer beside an older thread of the folder that Codex compressed, its row naming ${named}`, async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    const older = folderThread(otherThread, turn("t9", "An earlier question.", "An earlier answer."));
    writeFileSync(`${older}.zst`, Bun.zstdCompressSync(fs.readFileSync(older)));
    rmSync(older);
    if (named.endsWith(".zst")) {
      editThreads("UPDATE threads SET rollout_path = ? WHERE id = ?", `${older}.zst`, otherThread);
    }
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBe(path);
  });

  it("takes no short answer beside a row only made to look compressed: outside the store, or not a zstd frame", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    const inside = folderThread(otherThread, turn("t9", asked, "ok"));
    // a `.jsonl` named outside the store whose `.zst` beside it links to a rollout inside
    const outside = join(root, "elsewhere", "rollout-outside.jsonl");
    mkdirSync(join(root, "elsewhere"), { recursive: true });
    writeFileSync(`${inside}.zst`, Bun.zstdCompressSync(fs.readFileSync(inside)));
    symlinkSync(`${inside}.zst`, `${outside}.zst`);
    rmSync(inside);
    editThreads("UPDATE threads SET rollout_path = ? WHERE id = ?", outside, otherThread);
    expect(await resolve()).toBeNull();
    // inside the store, a `.zst` that is no zstd frame
    editThreads("UPDATE threads SET rollout_path = ? WHERE id = ?", inside, otherThread);
    writeFileSync(`${inside}.zst`, "not a zstd frame");
    expect(await resolve()).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)("takes no short answer while a thread's rollout cannot be read (the pane's own)", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    fs.chmodSync(path, 0o000);
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    try {
      expect(await resolve()).toBeNull();
    } finally { fs.chmodSync(path, 0o600); }
  });

  it("takes no short answer while a candidate continues a rollout that was not read (the pane's own, a fork)", async () => {
    foreground = live;
    writeRollout(path, thread, [], { history_base: { thread_id: "01a0c7a1-56d9-7e20-9f08-cccccccccccc", end_ordinal_exclusive: 5, end_byte_offset: 900 } });
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBeNull();
  });

  it("takes no short answer while a candidate is longer than the read (the pane's own finish before the last 1 MiB)", async () => {
    foreground = live;
    const padding = Array.from({ length: 1200 }, (_, at) => ({ type: "event_msg", payload: { type: "token_count", at, info: "x".repeat(1000) } }));
    writeRollout(path, thread, [...turn("t1", asked, "ok"), ...padding]);
    expect(statSync(path).size).toBeGreaterThan(1024 * 1024);
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBeNull();
  });

  it.each([
    ["prompt inside a word", "Reply with just the word ok about electroencephalography and nothing else.", "ok",
      ["› Reply with just the word ok about electroencephalo", "  graphy and nothing else."], ["• ok"]],
    ["answer inside a word", asked, "electroencephalography", [`› ${asked}`], ["• electroencephalo", "  graphy"]],
    ["answer at a space", asked, shortAnswer, [`› ${asked}`], ["• The fixture is ready", "  for inspection."]],
  ] as const)("binds a short turn when the pane wraps its %s", async (_wrap, prompt, reply, promptRows, answerRows) => {
    foreground = live;
    writeRollout(path, thread, turn("t1", prompt, reply));
    screen = footed([...promptRows], [...answerRows]);
    expect(await resolve()).toBe(path);
  });

  it("binds beside a second Codex that was only started in the folder, and not once that one's first turn is under way", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    const second = folderThread(otherThread, []);
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBe(path);
    foreground = [{ pid: 2147483645, argv: ["/usr/bin/codex"] }];
    appendFileSync(second, `${JSON.stringify({ type: "event_msg", payload: { type: "task_started", turn_id: "t9" } })}\n`);
    expect(await resolve()).toBeNull();
  });

  it("takes no short answer for a nested pane or a TUI of an app server elsewhere, whose long answers still tell", async () => {
    const short = footed([`› ${asked}`], ["• ok"]);
    const long = footed(["› Explain which conversation this pane shows"], [`• ${answer}`]);
    const endOn = (index: number) => writeRollout(path, thread, index === 0 ? turn("t1", asked, "ok") : turn("t1", "Explain which conversation this pane shows", answer));
    // --remote: the conversation shown is in another store
    for (const [index, shown] of [short, long].entries()) {
      endOn(index);
      foreground = [{ pid: 2147483640 - index, argv: ["/usr/bin/codex", "--remote", "ws://127.0.0.1:4500"] }];
      screen = shown;
      expect([index, await resolve()]).toEqual([index, index === 0 ? null : path]);
    }
    unlabelled = true;
    kiroForeground();
    using _mac = asOnMac();
    using nested = spyOn(kiro, "kiroCodexProcess");
    for (const [index, shown] of [short, long].entries()) {
      endOn(index);
      nested.mockResolvedValue({ pid: 2147483646, argv: ["codex"], identity: `10:1,20:1,2147483646:${index + 7}` });
      screen = shown;
      expect([index, await resolve()]).toEqual([index, index === 0 ? null : path]);
    }
  });

  // a resume through the picker opens a thread of another folder in this pane (#896): Codex keeps it loaded
  const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f59";
  heldIt("takes no short answer a conversation of another folder that Codex has loaded was asked too", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", "thanks", "You're welcome!"));
    elsewhereThread(elsewhere, turn("t9", "thanks", "You're welcome!"));
    screen = footed(["› thanks"], ["• You're welcome!"]);
    const holder = await loaded(elsewhere);
    expect(await resolve()).toBeNull();
    holder.kill();
    await holder.exited;
    expect(await resolve()).toBe(path);
  });

  heldIt("binds a short answer beside a loaded conversation of another folder that was asked something else", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    elsewhereThread(elsewhere, turn("t9", "Summarize the plan in one word.", "Done."));
    await loaded(elsewhere);
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBe(path);
  });

  it.skipIf(process.platform !== "linux")("takes no short answer while what Codex has loaded cannot be read", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    elsewhereThread(elsewhere, turn("t9", "Summarize the plan in one word.", "Done."));
    await loadedUnreadably(elsewhere);
    screen = footed([`› ${asked}`], ["• ok"]);
    expect(await resolve()).toBeNull();
  }, 20_000);

  // the merge pass's review of #3582 (Codex, HIGH): a resume in the same TUI may draw the very screen that bound the pane
  for (const begun of ["before", "after"] as const) {
    it(`answers nothing once another conversation ended on the exchange the pane's standing screen shows (its thread begun ${begun} the pane was tied)`, async () => {
      foreground = live;
      writeRollout(path, thread, turn("t1", asked, "ok"));
      screen = footed([`› ${asked}`], ["• ok"]);
      const got = [await resolve()];
      const fileB = join(home, "sessions", `rollout-${otherThread}.jsonl`);
      writeRollout(fileB, otherThread, turn("b1", asked, "ok"));
      const created = begun === "before" ? 1 : Math.floor(Date.now() / 1000);
      addThread(otherThread, fileB, root, created);
      got.push(await resolve(), await resolve());
      expect(got).toEqual([path, null, null]);
    });
  }

  it("takes no conversation asked the first paragraph of the prompt shown while the pane's own, asked all of it, has not recorded its finish", async () => {
    foreground = live;
    const whole = "Is the build green?\n\nAnswer in one word.";
    for (const [index, reply] of ["Yes.", answer].entries()) {
      writeRollout(path, thread, turn("b1", whole, reply, false));
      const fileA = join(home, "sessions", `rollout-${otherThread}.jsonl`);
      writeRollout(fileA, otherThread, turn("a1", "Is the build green?", reply));
      if (index === 0) {
        addThread(otherThread, fileA, root, 1);
      }
      foreground = [{ pid: 2147483620 + index, argv: ["/usr/bin/codex"] }];
      // the blank row of the prompt as Codex draws it, empty or as spaces
      for (const blank of ["", "  "]) {
        screen = footed(["› Is the build green?", blank, "  Answer in one word."], [`• ${reply}`]);
        expect([reply, blank, await resolve()]).toEqual([reply, blank, null]);
      }
      appendFileSync(path, `${JSON.stringify({ type: "event_msg", payload: { type: "task_complete", turn_id: "b1", last_agent_message: reply } })}\n`);
      expect([reply, await resolve()]).toEqual([reply, null]);
    }
  });

  it("takes no conversation asked the prompt shown with the rows under it while the pane's own was asked the prompt alone", async () => {
    foreground = live;
    const question = "Is this loop off by one?";
    const code = "for index in range(1, len(items)):\n    total += items[index]";
    const said = "Yes: the loop skips the first item, because the range starts at one, so the total misses whatever sits at index zero of the list.";
    const asked = turn("x1", question, said);
    writeRollout(path, thread, [...asked.slice(0, 2), { type: "event_msg", payload: { type: "agent_message", message: `\`\`\`python\n${code}\n\`\`\`` } }, ...asked.slice(2)]);
    screen = footed([`› ${question}`, "", ...code.split("\n").map((line) => `  ${line}`)], [`• ${said}`]);
    expect(await resolve()).toBe(path);
    folderThread(otherThread, turn("a1", `${question}\n\n${code}`, said));
    foreground = [{ pid: 2147483618, argv: ["/usr/bin/codex"] }];
    expect(await resolve()).toBeNull();
  });

  it("binds a short answer to a prompt of two paragraphs", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", "Is the build green?\n\nAnswer in one word.", "Yes."));
    screen = footed(["› Is the build green?", "", "  Answer in one word."], ["• Yes."]);
    expect(await resolve()).toBe(path);
  });

  for (const change of ["grows", "is replaced by a file of the same size", "is rewritten in place to the same size"] as const) {
    heldIt(`weighs a tied pane again once a loaded conversation of another folder ${change} and ends on the exchange shown`, async () => {
      foreground = live;
      writeRollout(path, thread, turn("t1", asked, "ok"));
      const loadedThread = `01a16b22-7e1f-7072-8897-d5e46a0d5f6${["grows", "is replaced by a file of the same size", "is rewritten in place to the same size"].indexOf(change)}`;
      const lines = (records: RolloutRecord[]) => `${records.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
      const file = elsewhereThread(loadedThread, [...turn("z0", "Name the capital of France in one word, and say nothing else at all, not even a full stop after it, please.", "Paris."),
        { type: "event_msg", payload: { type: "token_count", pad: "x".repeat(600) } }]);
      await loaded(loadedThread);
      screen = footed([`› ${asked}`], ["• ok"]);
      const got = [await resolve(), await resolve()];
      const same = lines(turn("z1", asked, "ok"));
      if (change === "grows") appendFileSync(file, same);
      else {
        const before = fs.readFileSync(file, "utf8");
        const kept = before.slice(0, before.indexOf("\n", before.indexOf("task_complete")) + 1);
        const room = Buffer.byteLength(before) - Buffer.byteLength(kept) - Buffer.byteLength(same) - Buffer.byteLength(lines([{ type: "event_msg", payload: { type: "token_count", pad: "" } }]));
        const text = `${kept}${lines([{ type: "event_msg", payload: { type: "token_count", pad: "x".repeat(room) } }])}${same}`;
        expect(Buffer.byteLength(text)).toBe(Buffer.byteLength(before));
        if (change === "is rewritten in place to the same size") {
          writeFileSync(file, text);
          const later = new Date(Date.now() + 10_000);
          utimesSync(file, later, later);
        } else {
          writeFileSync(`${file}.new`, text);
          fs.renameSync(`${file}.new`, file);
        }
      }
      got.push(await resolve());
      expect(got).toEqual([path, path, null]);
    });
  }

  for (const change of ["loaded", "unreadable", "unloaded"] as const) {
    it.skipIf(process.platform !== "linux")(`rechecks competing threads at the final pane read (peer ${change})`, async () => {
      foreground = live;
      writeRollout(path, thread, turn("t1", "thanks", "You're welcome!"));
      const peer = "01a16b22-7e1f-7072-8897-d5e46a0d5f70";
      elsewhereThread(peer, change === "loaded" ? turn("x1", "thanks", "You're welcome!") : turn("x1", "Something else", "Unrelated."));
      if (change === "unreadable") await loadedUnreadably(peer);
      else await loaded(peer);
      screen = footed(["› thanks"], ["• You're welcome!"]);

      const list = fs.readdirSync;
      let scans = 0;
      using _scan = spyOn(fs, "readdirSync").mockImplementation(((directory: string, ...rest: unknown[]) => {
        if (String(directory).endsWith("thread-writer-locks")) {
          const first = ++scans === 1;
          if (change === "unloaded" ? !first : first) return [];
        }
        return (list as (...args: unknown[]) => unknown)(directory, ...rest);
      }) as typeof fs.readdirSync);
      expect(await resolve()).toBe(change === "unloaded" ? path : null);
      expect(scans).toBeGreaterThan(1);
    }, 20_000);
  }

  it("takes neither conversation for either of two panes that answered the same short text to the same prompt", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", asked, "ok"));
    folderThread(otherThread, turn("t9", asked, "ok"));
    screen = footed([`› ${asked}`], ["• ok"]);
    const peer = `${root}-peer`;
    peerScreens.set(peer, footed([`› ${asked}`], ["• ok"]));
    foregrounds.set(peer, [{ pid: 2147483646, argv: ["/usr/bin/codex"] }]);
    const panes = [fixturePane(root), fixturePane(peer)];
    expect(await transcriptPath(root, root, home, panes)).toBeNull();
    expect(await transcriptPath(peer, root, home, panes)).toBeNull();
  });
});


describe("a Codex pane keeps its conversation beside a second Codex that only started in its folder (#3262 case 3)", () => {
  const live = [{ pid: 2147483647, argv: ["/usr/bin/codex"] }];
  const secondThread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc60";
  const longPrompt = "Explain which conversation this pane shows";
  const shortPrompt = "Reply with just the word ok.";
  /** An answer Codex renders its own way (no "**"), which only the footed turn ties to its conversation. */
  const rendered = "The **migration** rewrote every legacy record in place, and all of the remaining verification steps completed successfully.";
  const renderedShown = "The migration rewrote every legacy record in place, and all of the remaining verification steps completed successfully.";
  type RolloutRecord = { type: string; payload: Record<string, unknown> };

  /** One finished turn as Codex 0.164 records it: the prompt (event and UserMessage item), the answer, its task_complete. */
  const turn = (id: string, prompt: string, reply: string): RolloutRecord[] => [
    { type: "event_msg", payload: { type: "user_message", message: prompt } },
    { type: "event_msg", payload: { type: "item_completed", turn_id: id, item: { type: "UserMessage", content: [{ type: "input_text", text: prompt }] } } },
    { type: "event_msg", payload: { type: "agent_message", message: reply } },
    { type: "event_msg", payload: { type: "task_complete", turn_id: id, last_agent_message: reply } },
  ];
  const lines = (records: RolloutRecord[]): string => records.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  const writeRollout = (file: string, id: string, records: RolloutRecord[]): void => {
    writeFileSync(file, lines([{ type: "session_meta", payload: { id, cwd: root } }, ...records]));
  };

  const startThread = (id: string, records: RolloutRecord[] = [], seconds = 0): string => {
    const file = join(home, "sessions", `rollout-${id}.jsonl`);
    writeRollout(file, id, records);
    const created = Math.floor(Date.now() / 1000) + seconds;
    addThread(id, file, root, created);
    return file;
  };
  /** A second Codex started in this folder: its thread is made at once, nothing asked yet (`records`: what it was asked since). */
  const startSecondCodex = (records: RolloutRecord[] = [], seconds = 0): string => startThread(secondThread, records, seconds);
  /** This pane's /new: a thread is made, and the logo replaces the turns. */
  const newThread = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc61";

  const header = ["  >_ OpenAI Codex (v0.164.0)", "     /tmp/proj", ""];
  const composer = ["", "", "", "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj · Reply with one word", "  ← for agents · ? for shortcuts"];
  const finished = (prompt: string, reply: string, clock: string, top: readonly string[] = header): string =>
    [...top, `› ${prompt}`, "", "", `• ${reply}`, "", `  Worked for 1s • ${clock}`, ...composer].join("\n");
  const redrawn = [...header, "› Ask Codex to do anything", "", "  GPT-6-Luna low · /tmp/proj", "  ← for agents · ? for shortcuts"].join("\n");

  it("keeps a pane whose long answer is still on screen: the answer matches again", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", longPrompt, answer));
    screen = finished(longPrompt, answer, "7:05 PM");
    expect(await resolve()).toBe(path);
    startSecondCodex();
    expect(await resolve()).toBe(path);
  });

  heldIt("keeps a pane showing an answer Codex renders its own way once a second Codex starts, through a draft, until /new", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    expect(await resolve()).toBe(path);
    startSecondCodex([], -5);
    expect(await resolve()).toBe(path);
    const proving = screen;
    screen = proving.replace("› Ask Codex to do anything", "› hello there");
    expect(await resolve()).toBe(path);
    startThread(newThread, [], 2);
    screen = redrawn;
    expect(await resolve()).toBeNull();
  });

  describe("while Codex works, redrawing its clocks every second (#5524)", () => {
    const working = (clock: string, age: string, reply = answer, draft = "Ask Codex to do anything"): string =>
      [...header, `› ${longPrompt}`, "", "", `• ${reply}`, "", `• Working (${clock} • esc to interrupt)`, "• Queued follow-up inputs",
        `  ? 2 questions · ${age}`, "    shift+← to answer", "", `› ${draft}`, ...composer.slice(4)].join("\n");
    const ran = (text: string, clock: string): string => text.replace(`› ${longPrompt}`, `• Ran the tests\n  └ passed (${clock} • esc to interrupt)\n\n› ${longPrompt}`);
    const unfinished = (reply: string) => turn("t1", longPrompt, reply).slice(0, 3);

    it("finds the pane's conversation when only the clocks moved while it was looked up", async () => {
      foreground = live;
      writeRollout(path, thread, unfinished(answer));
      startSecondCodex();
      const got: (string | null)[] = [];
      for (const [before, after] of [["59s", "1m 0s"], ["1m 0s", "1m 1s"]] as const) {
        screenReads = [working(before, "1s"), working(after, "2s")];
        got.push(await resolve());
        expect(screenReads).toEqual([]);
      }
      expect(got).toEqual([path, path]);
    });

    for (const [name, after] of [
      ["a clock of something Codex ran", ran(working("2s", "2s"), "2s")],
      ["the draft", working("2s", "2s", answer, "hello there")],
      ["the number of questions", working("2s", "2s").replace("2 questions", "3 questions")],
      ["the work Codex is at", working("2s", "2s").replace("Working", "Compacting context")],
    ] as const) {
      it(`answers nothing when ${name} changed as well`, async () => {
        foreground = live;
        writeRollout(path, thread, unfinished(answer));
        startSecondCodex();
        const before = working("1s", "1s");
        screenReads = [name === "a clock of something Codex ran" ? ran(before, "1s") : before, after];
        expect(await resolve()).toBeNull();
        expect(screenReads).toEqual([]);
      });
    }

    it("keeps the conversation the pane was bound on once its answer is out of the rollout's end, a clock later", async () => {
      foreground = live;
      writeRollout(path, thread, unfinished(answer));
      screen = working("1s", "1s");
      const got = [await resolve()];
      appendFileSync(path, lines([{ type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "x".repeat(1200 * 1024) } }]));
      got.push(await resolve());
      screen = working("2s", "2s");
      got.push(await resolve());
      expect(got).toEqual([path, path, path]);
    });
  });

  it("answers nothing for an unlabelled pane on its last turn alone, beside an unlabelled peer", async () => {
    unlabelled = true;
    foreground = live;
    foregrounds.set("peer", [{ pid: 2147483646, argv: ["/usr/bin/codex"] }]);
    writeRollout(path, thread, turn("t1", shortPrompt, "ok"));
    screen = finished(shortPrompt, "ok", "7:05 PM");
    const pane = (pane_id: string) => ({ pane_id, workspace_id: root, tab_id: root, terminal_id: pane_id, agent_status: "working" as const, cwd: root, focused: false, revision: 0 });
    expect(await transcriptPath(root, root, home, [pane(root), pane("peer")])).toBeNull();
  });

  it("answers nothing once the second Codex was asked the prompt this pane shows: either conversation could draw that turn", async () => {
    foreground = [{ pid: 2147483646, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    startSecondCodex(turn("t9", longPrompt, "").slice(0, 2), -5);
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    expect(await resolve()).toBeNull();
  });

  heldIt("binds a pane showing a scrolled code block (case 1) beside a second Codex that only started, not while that one's turn runs", async () => {
    foreground = live;
    const script = Array.from({ length: 60 }, (_, at) => `value_${at} = compute_step(${at}) + carried_${at}`).join("\n");
    writeRollout(path, thread, turn("t1", "Print the script", `\`\`\`python\n${script}\n\`\`\``));
    screen = [...script.split("\n").slice(-30).map((line) => `  ${line}`), "", "  Worked for 12s • 7:05 PM", ...composer].join("\n");
    const got = [await resolve()];
    const second = startSecondCodex();
    got.push(await resolve());
    appendFileSync(second, lines([{ type: "event_msg", payload: { type: "task_started", turn_id: "t9" } }]));
    got.push(await resolve());
    expect(got).toEqual([path, path, null]);
  });

  for (const [name, second, kept] of [["no turn yet", [] as RolloutRecord[], true], ["the same short exchange", turn("t9", shortPrompt, "ok"), false]] as const) {
    it(`${kept ? "keeps" : "answers nothing for"} a pane whose long answer scrolled away, on its short last turn, beside a second Codex (its thread: ${name})`, async () => {
      foreground = live;
      writeRollout(path, thread, turn("t1", longPrompt, answer));
      screen = finished(longPrompt, answer, "7:05 PM");
      expect(await resolve()).toBe(path);
      appendFileSync(path, lines(turn("t2", shortPrompt, "ok")));
      screen = finished(shortPrompt, "ok", "7:06 PM", ["  Worked for 9s • 7:05 PM", "", ""]);
      expect(await resolve()).toBe(path);
      startSecondCodex([...second]);
      expect(await resolve()).toBe(kept ? path : null);
    });
  }

  heldIt("answers nothing when a loaded conversation of another folder was asked the prompt shown, beside a second Codex that only started", async () => {
    foreground = [{ pid: 2147483645, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    startSecondCodex([], -5);
    const resumed = "01a16b22-7e1f-7072-8897-d5e46a0d5f71";
    elsewhereThread(resumed, turn("x1", longPrompt, rendered));
    const holder = await loaded(resumed);
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    expect(await resolve()).toBeNull();
    holder.kill();
    await holder.exited;
    expect(await resolve()).toBe(path);
  });

  heldIt("keeps the pane beside a second Codex that only started here and another, loaded, that only started in another folder", async () => {
    foreground = [{ pid: 2147483644, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    startSecondCodex([], -5);
    const started = "01a16b22-7e1f-7072-8897-d5e46a0d5f73";
    elsewhereThread(started, []);
    await loaded(started);
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    expect(await resolve()).toBe(path);
  });

  heldIt("keeps the pane's own of two loaded here under its Worked for row, with another loaded in another folder", async () => {
    foreground = [{ pid: 2147483644, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, answer));
    startSecondCodex(turn("t9", "Something else", "An answer of its own that no other conversation gave, long enough to be told apart from every one of them."), -5);
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f7e";
    elsewhereThread(elsewhere, turn("x1", "Another thing", "Unrelated."));
    await loaded(thread);
    await loaded(secondThread);
    await loaded(elsewhere);
    screen = finished(longPrompt, answer, "7:05 PM");
    expect(await resolve()).toBe(path);
  });

  it.skipIf(process.platform !== "linux")("answers nothing beside a second Codex that only started while what Codex has loaded cannot be read", async () => {
    foreground = [{ pid: 2147483643, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    startSecondCodex([], -5);
    const elsewhere = "01a16b22-7e1f-7072-8897-d5e46a0d5f74";
    elsewhereThread(elsewhere, turn("x1", "Something else", "Unrelated."));
    const holder = await loadedUnreadably(elsewhere);
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    expect(await resolve()).toBeNull();
    holder.kill();
    await holder.exited;
    expect(await resolve()).toBe(path);
  }, 20_000);

  heldIt("drops the binding the second match made once a loaded conversation of another folder may be the one that turn is of", async () => {
    foreground = [{ pid: 2147483638, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    startSecondCodex([], -5);
    const proving = finished(longPrompt, renderedShown, "7:05 PM");
    screen = proving;
    expect(await resolve()).toBe(path);
    const resumed = "01a16b22-7e1f-7072-8897-d5e46a0d5f7b";
    elsewhereThread(resumed, turn("x1", longPrompt, rendered));
    const holder = await loaded(resumed);
    const got = [await resolve()];
    screen = proving.replace("› Ask Codex to do anything", "› hello there");
    got.push(await resolve());
    expect(got).toEqual([null, null]);
    holder.kill();
    await holder.exited;
    screen = proving;
    expect(await resolve()).toBe(path);
  });

  heldIt("reads no loaded rollout again for the second match while the screen and every rollout stand as they were", async () => {
    foreground = [{ pid: 2147483639, argv: ["/usr/bin/codex"] }];
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    startSecondCodex([], -5);
    const other = "01a16b22-7e1f-7072-8897-d5e46a0d5f7a";
    const file = elsewhereThread(other, turn("x1", "Something else", "Unrelated."));
    await loaded(other);
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    using read = spyOn(fs, "readSync");
    const reads = async () => { const from = read.mock.calls.length; const found = await resolve(); return [found, read.mock.calls.length - from] as const; };
    const [first, weighed] = await reads();
    const [second, unchanged] = await reads();
    appendFileSync(file, lines([{ type: "event_msg", payload: { type: "token_count", info: "one more" } }]));
    const [third, changed] = await reads();
    expect([first, second, third]).toEqual([path, path, path]);
    expect([weighed > unchanged, changed > unchanged]).toEqual([true, true]);
  });

  for (const moved of ["a conversation that was asked the prompt shown was loaded", "the pane was redrawn by /new"] as const) {
    it.skipIf(process.platform !== "linux")(`answers nothing beside a second Codex that only started when, while the loaded threads were read, ${moved}`, async () => {
      foreground = [{ pid: 2147483641 + (moved === "the pane was redrawn by /new" ? 1 : 0), argv: ["/usr/bin/codex"] }];
      writeRollout(path, thread, turn("t1", longPrompt, rendered));
      startSecondCodex([], -5);
      const resumed = "01a16b22-7e1f-7072-8897-d5e46a0d5f75";
      if (moved === "the pane was redrawn by /new") mkdirSync(join(home, "thread-writer-locks"), { recursive: true });
      else {
        elsewhereThread(resumed, turn("x1", longPrompt, rendered));
        await loaded(resumed);
      }
      const proving = finished(longPrompt, renderedShown, "7:05 PM");
      screen = proving;
      const list = fs.readdirSync;
      let scans = 0;
      const scan = spyOn(fs, "readdirSync").mockImplementation(((directory: string, ...rest: unknown[]) => {
        if (!String(directory).endsWith("thread-writer-locks")) return (list as (...args: unknown[]) => unknown)(directory, ...rest);
        scans++;
        if (moved === "the pane was redrawn by /new") screen = redrawn;
        return moved !== "the pane was redrawn by /new" && scans === 1 ? [] : (list as (...args: unknown[]) => unknown)(directory, ...rest);
      }) as typeof fs.readdirSync);
      try {
        expect(await resolve()).toBeNull();
        expect(scans).toBeGreaterThan(moved === "the pane was redrawn by /new" ? 0 : 1);
      } finally { scan.mockRestore(); }
      if (moved === "the pane was redrawn by /new") {
        screen = proving;
        expect(await resolve()).toBe(path);
      }
    }, 20_000);
  }

  heldIt("keeps the pane beside a peer pane that claims nothing, while the second Codex was asked nothing", async () => {
    foreground = live;
    writeRollout(path, thread, turn("t1", longPrompt, rendered));
    screen = finished(longPrompt, renderedShown, "7:05 PM");
    expect(await resolve()).toBe(path);
    startSecondCodex();
    peerScreens.set("peer", `OpenAI Codex (v0.164.0)\n\n› ${shortPrompt}\n\n• ok\n\n› `);
    expect(await resolveBesidePeer()).toBe(path);
  });
});


it("does not create native history from a tmux greeting alone", async () => {
  const store = join(root, "unwritten-store");
  mkdirSync(store);
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  using _proof = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: process.pid, argv: ["codex"],
    argvRead: true, argvState: "local", identity: "stable" });
  using _started = spyOn(processStart, "processStartLowerBound").mockReturnValue(1000);
  const greeting = "  >_ OpenAI Codex (v0.167.0)\n\n› Ask Codex to do anything\n\n  GPT-6.1-Sol low · /fixture\n  ? for shortcuts";
  expect(await codexModule.codexFreshSession(root, [root], store, greeting)).toBeNull();
});

it.skipIf(process.platform !== "linux").each(["remote", "unavailable"] as const)("refuses a held rollout with %s tmux argv", async (state) => {
  const child = await codexHolding(path);
  foreground = [{ pid: 2147483647, argv: ["tmux", "attach"] }];
  const argv = state === "remote" ? ["codex", "--remote=ws://127.0.0.1:4500"] : ["codex"];
  using _proof = spyOn(tmux, "tmuxCodexProcess").mockResolvedValue({ pid: child.pid, argv,
    argvRead: state === "remote", argvState: state, identity: "stable" });
  expect(await resolve()).toBeNull();
  expect(await codexOpenRollout(root, root, home)).toBeNull();
});

describe.skipIf(process.platform !== "linux")("a live command line herdr or the lock table did not give", () => {
  const PID = 2147483640;
  const cmdline = (words: string | { code: string }, pid = PID) => procFiles({ [`/proc/${pid}/cmdline`]: words });
  const unread = [{ code: "ENOENT" }, { code: "ESRCH" }, { code: "EACCES" }];

  it("is the foreground Codex's, its empty arguments counted, and no Codex when it cannot be read", async () => {
    foreground = [{ pid: PID, name: "codex" }];
    for (const argv of [["codex"], ["codex", "", "resume", thread], ["node", "/opt/codex/bin/codex.js", "", "--remote", "", "x"]]) {
      using _files = cmdline(`${argv.join("\0")}\0`);
      const { list, key } = await codexProcessesOf(root);
      expect(list).toHaveLength(1);
      expect(list[0]!.argv!.slice(0, argv.length)).toEqual(argv);
      expect(list[0]!.argv!.slice(argv.length).filter(Boolean)).toEqual([]);
      expect(key).toBe(String(PID));
    }
    for (const words of ["", "\0codex\0", "node\0\0codex.js\0", ...unread]) {
      using _files = cmdline(words);
      expect((await codexProcessesOf(root)).list, JSON.stringify(words)).toEqual([]);
    }
  });

  it("names a codex exec run by its first argument alone, and none when it cannot be read", async () => {
    const { pid } = await loaded(thread);
    const exec = async (words: string | { code: string }) => {
      using _files = cmdline(words, pid);
      return (await heldThreadIds(home))?.get(thread);
    };
    for (const words of ["codex\0exec\0", "codex\0e\0\0"]) expect(await exec(words)).toMatchObject({ pid, exec: true });
    for (const words of ["codex\0\0exec\0", "codex\0", "", ...unread]) expect(await exec(words), JSON.stringify(words)).toMatchObject({ pid, exec: false });
  });

  it("keeps a Codex pane of another store beside a process whose command line is empty or cannot be read", async () => {
    const other = join(root, "other-store");
    mkdirSync(other);
    writeFileSync(join(other, "state_5.sqlite"), "");
    const start = async (codexHome: string) => ({ pid: (await runningCodex(false, { ...process.env, CODEX_HOME: codexHome })).pid, name: "codex", argv: ["codex"] });
    foreground = [await start(home)];
    foregrounds.set("peer", [await start(other), { pid: PID, name: "sh" }]);
    const panes = [root, "peer"].map((pane_id) => ({ pane_id, workspace_id: root, tab_id: root, terminal_id: pane_id, agent: "codex", agent_status: "working" as const, cwd: root, focused: false, revision: 0 }));
    const kept = async (words: string | { code: string }) => {
      using _files = cmdline(words);
      return (await withoutOtherCodexStores(panes, root, root, home, foreground)).map((pane) => pane.pane_id);
    };
    for (const words of ["sh\0", "\0", "sh"]) expect(await kept(words), JSON.stringify(words)).toEqual([root]);
    for (const words of ["", ...unread]) expect(await kept(words), JSON.stringify(words)).toEqual([root, "peer"]);
  });

  it("proves a Codex behind tmux only when it is whole, its empty arguments counted", () => {
    const argv = (words: string | { code: string }) => {
      using _files = cmdline(words);
      return tmux.codexProcessArgv(PID);
    };
    expect(argv("codex\0\0resume\0\0")).toEqual(["codex", "", "resume", ""]);
    for (const words of ["codex\0resume", "", "\0", "\0codex\0", ...unread]) expect(argv(words), JSON.stringify(words)).toBeNull();
  });
});

it.each([
  ["the screen shows another thread", "OpenAI Codex (v0.179.0)\n\n› hi\n\n• Something a spawned thread said, which this thread never did.\n\n› ", null, null],
  ["its helper threads are all it holds besides, whatever the screen shows", "OpenAI Codex (v0.179.0)\n\n• a long table\n\n› ok so where", thread, "held"],
  ["an unproved helper supplies no parent", "• a long table\n\n› a draft", null, null],
  ["a spawned thread of another conversation is held too", "OpenAI Codex (v0.179.0)\n\n• a long table\n\n› ok so where", "01a0c7a1-56d9-7e20-9f08-aaaaaaaaaaaa", null],
] as const)("binds the thread a Windows Codex holds beside its spawned threads only when %s", async (_name, shown, parentThread, how) => {
  const dated = join(home, "sessions", "2026", "12", "02");
  mkdirSync(dated, { recursive: true });
  const mine = join(dated, `rollout-2026-12-02T22-32-49-${thread}.jsonl`);
  writeFileSync(mine, fs.readFileSync(path));
  const child = "01a0c7a1-56d9-7e20-9f08-f7a2d973bc03";
  const spawned = join(dated, `rollout-2026-12-02T22-40-00-${child}.jsonl`);
  writeFileSync(spawned, [{ type: "session_meta", payload: { id: child, cwd: root, thread_source: "subagent", ...(parentThread === null ? {} : { parent_thread_id: parentThread }) } },
    { type: "event_msg", payload: { type: "agent_message", message: "Something a spawned thread said, which this thread never did." } }].map((entry) => JSON.stringify(entry)).join("\n"));
  const launcher = { pid: 1003, name: "node.exe", argv: ["node.exe", "codex.js"] };
  const rows = [
    { pid: 1003, parent: 1001, path: "node.exe", commandLine: "node.exe codex.js", started: 120 },
    { pid: 1004, parent: 1003, path: "codex.exe", commandLine: "codex.exe", started: 130 },
  ];
  const born = BigInt(130 + 11_644_473_600_000) * 10_000n;
  const pane = labelledSnapshot().panes[0]!;
  using _agent = spyOn(herdr, "agentGet").mockResolvedValue(pane);
  using _info = spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: root, shell_pid: 1001, foreground_processes: [launcher] });
  using _read = spyOn(herdr, "paneRead").mockResolvedValue({ ...pane, text: shown, format: "text", source: "recent", truncated: false });
  using _table = spyOn(windows, "tryWindowsProcessTable").mockResolvedValue(rows);
  using _birth = spyOn(windows, "windowsProcessStarted").mockImplementation(pid => rows.find(row => row.pid === pid)?.started);
  using _users = spyOn(restartManager, "windowsFileUsersAsync").mockImplementation(async (files) => files.some((file) => file === mine || file === spawned) ? [{ pid: 1004, started: born }] : []);
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  windows.forgetWindowsProcessTable();
  try {
    expect((await resolveHow())?.how ?? null).toBe(how);
    // the same again, from what was kept
    expect((await resolveHow())?.how ?? null).toBe(how);
    if (how !== null) expect((await resolveHow())?.path).toBe(mine);
  } finally {
    windows.forgetWindowsProcessTable();
    Object.defineProperty(process, "platform", { value: platform });
  }
});
