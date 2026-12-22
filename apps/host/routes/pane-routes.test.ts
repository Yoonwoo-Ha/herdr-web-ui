import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { closeSync, constants as fsConstants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandScansSettled, scanPaneCommands, setCommandsWait } from "../panes/commands.ts";
import { paneCommands } from "../panes/command-catalog.ts";
import * as filePool from "../platform/file-pool.ts";
import { FileBusyError, filePoolSize, setFilePoolOptions } from "../platform/file-pool.ts";
import { commandOutcomes, noteSubmitted, prepareCommandSend } from "../panes/command-sends.ts";
import { HerdrError } from "../herdr/client.ts";
import * as herdr from "../herdr/client.ts";
import { HERDR_ERROR_STATUSES } from "../herdr/worded-errors.fixture.ts";
import * as directories from "../services/files/directories.ts";
import { AgentController, SessionManager } from "../core/index.ts";
import { handlePaneRequest } from "./pane-routes.ts";
import { handleSessionHistoryRequest } from "./session-history-routes.ts";
import { createServer } from "../index.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { paneAgentOf, versionSourceOf } from "../panes/pane-agent.ts";
import { openCodeServiceOptions } from "../agents/opencode/opencode-service.ts";
import * as conversation from "../panes/conversation.ts";
import * as processStart from "../platform/process-start.ts";
import { requestIdContext } from "../platform/http.ts";
import { HERDR, HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import { PANE_SUMMARY_DEADLINE_MS, PANE_SUMMARY_KEEP_MS, PANE_SUMMARY_MAX_IDS, PANE_SUMMARY_PANE_MS, type PaneSummaries } from "../../../packages/protocol/pane-summary.ts";
import type { ConversationResponse, ConversationTurn, HerdrPane, PaneContext } from "../../../packages/protocol/protocol.ts";

let agents: AgentController;
let root: string;
let listener: ReturnType<typeof Bun.listen>;
let socketBefore: string | undefined;
let panes: Record<string, { agent?: string; status?: string; session?: string; agentSession?: { agent: string; source: string; kind: string; value: string }; cwd?: string; process: { pid: number; argv: string[]; cwd: string }[] }>;
let integrations: { target: string; label: string; command: string; available: boolean; state: string }[] = [];

const paneInfo = (id: string) => ({
  pane_id: id, workspace_id: "w", tab_id: "w:t1", terminal_id: id, cwd: panes[id]?.cwd ?? root, focused: false, revision: 0,
  ...(panes[id]?.agent ? { agent: panes[id]!.agent } : {}),
  ...(panes[id]?.status ? { agent_status: panes[id]!.status } : {}),
  ...(panes[id]?.agentSession ? { agent_session: panes[id]!.agentSession }
    : panes[id]?.session ? { agent_session: { agent: "opencode", source: "herdr:opencode", kind: "id", value: panes[id]!.session } } : {}),
});

beforeEach(() => {
  agents = new AgentController({}, new SessionManager(() => "test"));
  root = mkdtempSync(join(tmpdir(), "ovis-pane-routes-"));
  panes = {};
  integrations = [];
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
        const request = JSON.parse(socket.data.buffer) as { id: string; method: string; params?: { pane_id?: string } };
        const id = request.params?.pane_id ?? "";
        if (request.method === "events.subscribe") {
          socket.write(`${JSON.stringify({ id: request.id, result: { type: "subscription_started" } })}\n`);
          return;
        }
        const result = request.method === "pane.get" ? { pane: paneInfo(id) }
          : request.method === "pane.process_info" ? { process_info: { foreground_processes: panes[id]?.process ?? [] } }
          : request.method === "session.snapshot" ? { snapshot: { panes: Object.keys(panes).map(paneInfo), agents: [], layouts: [] } }
          : request.method === "agent.get" ? { agent: {} }
          : request.method === "integration.list" ? { integrations }
          : request.method === "ping" ? { version: "0.9.5", protocol: 22 }
          : null;
        if (result === null) throw new Error(`unexpected RPC ${request.method}`);
        socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
      },
    },
  });
});

afterEach(() => {
  listener.stop(true);
  if (socketBefore === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = socketBefore;
  rmSync(root, { recursive: true, force: true });
});

it("refuses non-decimal and overflowing line counts before asking herdr (#1571)", async () => {
  using read = spyOn(herdr, "paneRead").mockRejectedValue(new Error("invalid request reached herdr"));
  for (const lines of ["", " ", "-1", "+1", "1e2", "0x10", "0.99999999999999999", "１２", "1\n", "4294967296", "0004294967296", String(2n ** 80n)]) {
    const url = new URL(`http://x/api/pane/read?${new URLSearchParams({ pane_id: "w1:p1", lines })}`);
    const response = await handlePaneRequest(new Request(url), url, url.pathname, {}, agents);
    expect(response?.status, lines).toBe(400);
    expect(await response?.json()).toMatchObject({ error: { code: "invalid_lines" } });
  }
  expect(read).not.toHaveBeenCalled();
});

const OMO_PROCESS = { pid: 2147483647, argv: ["omo"], cwd: "" };

it("diagnoses fallback and recovery without changing the conversation or 304 response", async () => {
  const id = crypto.randomUUID();
  const pane = `private-pane-${crypto.randomUUID()}`;
  const url = new URL(`http://x/api/pane/conversation?pane_id=${pane}`);
  const lines: string[] = [];
  using _warn = spyOn(console, "warn").mockImplementation((line: unknown) => { lines.push(String(line)); });
  using _read = spyOn(conversation, "paneConversation").mockRejectedValueOnce(
    new conversation.ConversationUnavailable("no_session_path", undefined, "copilot_process_lookup_failed"),
  ).mockResolvedValue({
    source: "copilot-transcript", turns: [], metadata: { model: null, reasoning_effort: null },
    cursor: null, history_id: "private-history", version: "fixture",
  });
  const ask = (headers?: HeadersInit) => requestIdContext.run({ id, route: "unmatched" }, () =>
    handlePaneRequest(new Request(url, { headers: headers ?? {} }), url, "/api/pane/conversation", {}, agents));
  const fallback = (await ask())!;
  expect(fallback.status).toBe(200);
  expect(await fallback.json()).toEqual({ source: "scrollback", turns: [] });
  const recovered = (await ask({ "if-none-match": 'W/"fixture"' }))!;
  expect(recovered.status).toBe(304);
  expect(recovered.headers.get("etag")).toBe('W/"fixture"');
  const records = lines.map((line) => JSON.parse(line));
  expect(records[0]).toMatchObject({ event: "conversation.failed", operation: "conversation.copilot_process_lookup_failed", request_id: id });
  expect(records[1]).toMatchObject({ event: "conversation.recovered", episode_id: records[0].episode_id, request_id: id });
  expect(lines.join("\n")).not.toContain(pane);
  expect(lines.join("\n")).not.toContain("private-history");
});

it("answers a conversation with the PC's clock, which its turns' times are on", async () => {
  const url = new URL(`http://x/api/pane/conversation?pane_id=${crypto.randomUUID()}`);
  using _read = spyOn(conversation, "paneConversation").mockResolvedValue({
    source: "claude-transcript", turns: [], metadata: { model: null, reasoning_effort: null }, cursor: null, history_id: "h", version: "clock-fixture",
  });
  const ask = (headers?: HeadersInit) => handlePaneRequest(new Request(url, { headers: headers ?? {} }), url, "/api/pane/conversation", {}, agents);
  const before = Date.now();
  const answered = (await ask())!;
  const body = await answered.json() as { server_time?: string };
  expect(Date.parse(body.server_time ?? "")).toBeGreaterThanOrEqual(before);
  expect(Date.parse(body.server_time ?? "")).toBeLessThanOrEqual(Date.now());
  expect(answered.headers.get("x-server-time")).toBe(body.server_time!);
  const after = Date.now();
  const unchanged = (await ask({ "if-none-match": 'W/"clock-fixture"' }))!;
  expect(unchanged.status).toBe(304);
  expect(Date.parse(unchanged.headers.get("x-server-time") ?? "")).toBeGreaterThanOrEqual(after);
  expect(Date.parse(unchanged.headers.get("x-server-time") ?? "")).toBeLessThanOrEqual(Date.now());
});

it.each(["omp", "omo", "pi"] as const)("uses %s's live context without rereading its screen, and keeps the fallback", async (kind) => {
  const pane = crypto.randomUUID();
  const url = new URL(`http://x/api/pane/conversation?pane_id=${pane}`);
  const fileContext = { used: 32_002, window: null };
  using _read = spyOn(conversation, "paneConversation").mockResolvedValue({
    source: `${kind}-transcript`, turns: [], metadata: { model: null, reasoning_effort: null, context: fileContext },
    cursor: null, history_id: "stable", version: "stable",
  });
  using scroll = spyOn(herdr, "paneScrollInfo").mockResolvedValue({ offset_from_bottom: 0, max_offset_from_bottom: 100, viewport_rows: 24 });
  using _screen = spyOn(herdr, "paneRead").mockResolvedValue({
    pane_id: pane, tab_id: "t", workspace_id: "w", format: "text", source: "visible", text: "◫ 48.1%/1M", revision: 1, truncated: false,
  });
  let sample: PaneContext | null | undefined = { used: 42_013, window: 200_000 };
  const approvals = { contextOf: (id: string, agent: string | null | undefined) => id === pane && agent === kind ? sample : undefined };
  const ask = async (etag?: string) => {
    const response = await handlePaneRequest(new Request(url, { headers: etag ? { "if-none-match": etag } : {} }), url, url.pathname, { approvals }, agents);
    if (response === null) throw new Error("conversation route not handled");
    return response;
  };
  const context = async (response: Response) => ((await response.json()) as ConversationResponse).metadata?.context;
  const first = await ask();
  expect(await context(first)).toEqual({ used: 42_013, window: 200_000 });
  const etag = first.headers.get("etag") ?? undefined;
  expect((await ask(etag)).status).toBe(304);

  sample = null;
  const unknown = await ask(etag);
  expect(unknown.status).toBe(200);
  expect(await context(unknown)).toEqual(fileContext);
  expect(scroll).not.toHaveBeenCalled();

  sample = undefined;
  expect(await context(await ask())).toEqual(kind === "omp" ? { used: 481_000, window: 1_000_000 } : fileContext);
});

it("prefers the first omp report when it arrives during a screen read", async () => {
  const pane = crypto.randomUUID();
  const url = new URL(`http://x/api/pane/conversation?pane_id=${pane}`);
  const read = spyOn(conversation, "paneConversation").mockResolvedValue({
    source: "omp-transcript", turns: [], metadata: { model: null, reasoning_effort: null },
    cursor: null, history_id: "stable", version: "stable",
  });
  const scroll = spyOn(herdr, "paneScrollInfo").mockResolvedValue({ offset_from_bottom: 0, max_offset_from_bottom: 100, viewport_rows: 24 });
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const screen = spyOn(herdr, "paneRead").mockImplementation(async () => {
    reading.resolve();
    await release.promise;
    return { pane_id: pane, tab_id: "t", workspace_id: "w", format: "text", source: "visible", text: "◫ 48.1%/1M", revision: 1, truncated: false };
  });
  let sample: PaneContext | undefined;
  try {
    const pending = handlePaneRequest(new Request(url), url, url.pathname, { approvals: { contextOf: () => sample } }, agents);
    await reading.promise;
    sample = { used: 42_013, window: 200_000 };
    release.resolve();
    const response = await pending;
    if (response === null) throw new Error("conversation route not handled");
    const body: ConversationResponse = await response.json();
    expect(body.metadata?.context).toEqual({ used: 42_013, window: 200_000 });
  } finally { release.resolve(); read.mockRestore(); scroll.mockRestore(); screen.mockRestore(); }
});

it("asks a chat showing a history to wait only when Copilot's rejection may be waited out", async () => {
  const pane = crypto.randomUUID();
  const ask = async (diagnostic: NonNullable<conversation.ConversationUnavailable["diagnostic"]>, history: boolean) => {
    const url = new URL(`http://x/api/pane/conversation?pane_id=${pane}${history ? "&history_id=shown" : ""}`);
    using _read = spyOn(conversation, "paneConversation").mockRejectedValue(new conversation.ConversationUnavailable("no_session_path", undefined, diagnostic));
    return await (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!.json();
  };
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  expect(await ask("copilot_log_truncated", true)).toEqual({ source: "scrollback", turns: [], recovery: "waiting" });
  expect(await ask("copilot_log_truncated", false)).toEqual({ source: "scrollback", turns: [] });
  expect(await ask("copilot_session_unregistered", true)).toEqual({ source: "scrollback", turns: [] });
  expect(await ask("copilot_api_rpc_timeout", true)).toEqual({ source: "scrollback", turns: [], recovery: "waiting" });
  expect(await ask("copilot_api_unsupported_protocol", true)).toEqual({ source: "scrollback", turns: [] });
  expect(await ask("copilot_api_no_foreground", true)).toEqual({ source: "scrollback", turns: [] });
  expect(await ask("copilot_api_foreground_changed", true)).toEqual({ source: "scrollback", turns: [] });
});

it("passes on what the user could change for a Copilot pane to be read, beside a wait", async () => {
  const pane = crypto.randomUUID();
  const url = new URL(`http://x/api/pane/conversation?pane_id=${pane}&history_id=shown`);
  using _read = spyOn(conversation, "paneConversation").mockRejectedValue(
    new conversation.ConversationUnavailable("no_session_path", undefined, "copilot_log_truncated", "copilot_ui_server"));
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  expect(await (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!.json())
    .toEqual({ source: "scrollback", turns: [], recovery: "waiting", hint: "copilot_ui_server" });
});

it("says why a conversation could not be read, in the few words the chat can explain", async () => {
  const pane = crypto.randomUUID();
  const ask = async (error: conversation.ConversationUnavailable) => {
    const url = new URL(`http://x/api/pane/conversation?pane_id=${pane}`);
    using _read = spyOn(conversation, "paneConversation").mockRejectedValue(error);
    return await (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!.json();
  };
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  const { ConversationUnavailable: Unavailable } = conversation;
  expect(await ask(new Unavailable("no_session_id"))).toEqual({ source: "scrollback", turns: [], unavailable: "not_found" });
  expect(await ask(new Unavailable("no_session_path"))).toEqual({ source: "scrollback", turns: [], unavailable: "not_found" });
  expect(await ask(new Unavailable("transcript_missing"))).toEqual({ source: "scrollback", turns: [], unavailable: "unreadable" });
  expect(await ask(new Unavailable("transcript_unreadable"))).toEqual({ source: "scrollback", turns: [], unavailable: "unreadable" });
  expect(await ask(new Unavailable("branch_unreadable"))).toEqual({ source: "scrollback", turns: [], unavailable: "unreadable" });
  expect(await ask(new Unavailable("no_recognized_transcript", undefined, "agent_cwd_missing"))).toEqual({ source: "scrollback", turns: [], unavailable: "no_folder" });
  expect(await ask(new Unavailable("no_recognized_transcript"))).toEqual({ source: "scrollback", turns: [] });
  panes[pane] = { agent: "droid", process: [] };
  expect(await ask(new Unavailable("no_recognized_transcript"))).toEqual({ source: "scrollback", turns: [], unavailable: "no_reader" });
  for (const agent of ["devin", "gemini"]) {
    panes[pane] = { agent, process: [] };
    expect(await ask(new Unavailable("no_recognized_transcript"))).toEqual({ source: "scrollback", turns: [] });
  }
  panes[pane] = { agent: "copilot", process: [] };
  expect(await ask(new Unavailable("transcript_missing"))).toEqual({ source: "scrollback", turns: [] });
  expect(await ask(new Unavailable("no_session_id"))).toEqual({ source: "scrollback", turns: [] });
  delete panes[pane];
  expect(await ask(new Unavailable("no_session_path", undefined, "copilot_log_truncated"))).toEqual({ source: "scrollback", turns: [] });
  expect(await ask(new Unavailable("pane_not_found"))).toEqual({ source: "scrollback", turns: [] });
  expect(await ask(new Unavailable("dsh_transcript_unavailable"))).toEqual({ source: "scrollback", turns: [] });
});

it("names herdr's missing integration as the reason an OpenCode or Grok pane has no conversation", async () => {
  const ask = async (paneId: string) => {
    const url = new URL(`http://x/api/pane/conversation?pane_id=${paneId}`);
    using _read = spyOn(conversation, "paneConversation").mockRejectedValue(new conversation.ConversationUnavailable("no_session_id"));
    return await (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!.json();
  };
  const integration = (target: string, state: string) => ({ target, label: target, command: target, available: true, state });
  panes = { opencode: { agent: "opencode", process: [] }, grok: { agent: "grok", process: [] }, claude: { agent: "claude", process: [] } };
  integrations = [integration("opencode", "not_installed"), integration("grok", "current"), integration("claude", "not_installed")];
  using _warn = spyOn(console, "warn").mockImplementation(() => {});
  expect(await ask("opencode")).toEqual({ source: "scrollback", turns: [], unavailable: "no_integration" });
  expect(await ask("grok")).toEqual({ source: "scrollback", turns: [], unavailable: "not_found" });
  expect(await ask("claude")).toEqual({ source: "scrollback", turns: [], unavailable: "not_found" });
});

it("diagnoses pending reads while preserving the retry response", async () => {
  const url = new URL(`http://x/api/pane/conversation?pane_id=${crypto.randomUUID()}`);
  const lines: string[] = [];
  using _warn = spyOn(console, "warn").mockImplementation((line: unknown) => { lines.push(String(line)); });
  using _read = spyOn(conversation, "paneConversation").mockRejectedValue(new conversation.ConversationReadPending());
  const response = (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!;
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ error: {
    code: "conversation_read_pending", message: new conversation.ConversationReadPending().message,
  } });
  expect(JSON.parse(lines[0]!)).toMatchObject({ event: "conversation.failed", operation: "conversation.read_pending" });
});

it("does not report a plain shell's scrollback view as a conversation failure", async () => {
  panes["w:shell"] = { process: [{ pid: 2147483645, argv: ["/bin/bash"], cwd: root }] };
  const url = new URL("http://x/api/pane/conversation?pane_id=w:shell");
  const lines: string[] = [];
  using _warn = spyOn(console, "warn").mockImplementation((line: unknown) => { lines.push(String(line)); });
  for (let i = 0; i < 3; i++) {
    const response = (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!;
    expect(await response.json()).toMatchObject({ source: "scrollback", turns: [] });
  }
  expect(lines.filter((line) => line.includes("conversation."))).toEqual([]);
});

it("still reports an agent pane herdr gives no folder, and does not count it as a recovery", async () => {
  panes["w:nocwd"] = { agent: "copilot", cwd: "", process: [] };
  const url = new URL("http://x/api/pane/conversation?pane_id=w:nocwd");
  const lines: string[] = [];
  using _warn = spyOn(console, "warn").mockImplementation((line: unknown) => { lines.push(String(line)); });
  const response = (await handlePaneRequest(new Request(url), url, "/api/pane/conversation", {}, agents))!;
  expect(await response.json()).toMatchObject({ source: "scrollback", turns: [] });
  const records = lines.filter((line) => line.includes("conversation.")).map((line) => JSON.parse(line));
  expect(records).toEqual([expect.objectContaining({ event: "conversation.failed", operation: "conversation.agent_cwd_missing" })]);
});

it("offers Gemini commands for an unlabeled Node launch and drops them when the shell returns", async () => {
  const pane = "w:gemini";
  const names = async (argv: string[]) => {
    panes[pane] = { process: [{ pid: 2147483645, argv, cwd: root }] };
    const url = new URL(`http://x/api/pane/commands?pane_id=${pane}`);
    const response = await handlePaneRequest(new Request(url), url, url.pathname, {}, agents);
    return ((await response!.json()) as { commands: { name: string }[] }).commands.map((command) => command.name);
  };
  expect(await names(["node", "/usr/local/bin/gemini", "-m", "gemini-2.5-flash"])).toContain("compress");
  expect(await names(["/bin/bash"])).toEqual([]);
});

it("names an omo pane that herdr labels pi omo in the commands route, and types into it as omo only once omo holds a session", async () => {
  panes["w:p1"] = { agent: "pi", process: [{ ...OMO_PROCESS, cwd: root }] };
  panes["w:p2"] = { agent: "pi", process: [{ pid: 2147483646, argv: ["/usr/bin/pi"], cwd: root }] };
  expect(await paneAgentOf("w:p1")).toBe("pi");
  expect(await paneAgentOf("w:p2")).toBe("pi");

  const quit = async (paneId: string) => {
    const url = new URL(`http://x/api/pane/commands?pane_id=${paneId}`);
    const response = await handlePaneRequest(new Request(url), url, "/api/pane/commands", {}, agents);
    return ((await response!.json()) as { commands: { name: string; description: string }[] }).commands.find((command) => command.name === "quit")?.description;
  };
  const omoQuit = paneCommands("omo", root).find((command) => command.name === "quit")?.description;
  const piQuit = paneCommands("pi", root).find((command) => command.name === "quit")?.description;
  expect(omoQuit).not.toBe(piQuit);
  expect(await quit("w:p1")).toBe(omoQuit);
  expect(await quit("w:p2")).toBe(piQuit);
});

async function hermesPane(paneId: string, run: (f: { skill(name: string): void; names(): Promise<string[]> }) => Promise<void>): Promise<void> {
  const homeBefore = process.env["HOME"];
  process.env["HOME"] = root;
  panes[paneId] = { agent: "hermes", process: [{ pid: 2147483645, argv: ["hermes"], cwd: root }] };
  try {
    await run({
      skill(name) {
        mkdirSync(join(root, ".hermes", "skills", name), { recursive: true });
        writeFileSync(join(root, ".hermes", "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Added on disk.\n---\nBody.\n`);
      },
      async names() {
        const url = new URL(`http://x/api/pane/commands?pane_id=${paneId}`);
        const response = await handlePaneRequest(new Request(url), url, "/api/pane/commands", {}, agents);
        return ((await response!.json()) as { commands: { name: string }[] }).commands.map((command) => command.name);
      },
    });
  } finally {
    if (homeBefore === undefined) delete process.env["HOME"];
    else process.env["HOME"] = homeBefore;
  }
}

/** A clock that stands still but for `took` a scan: at a second, its list is kept for 15. */
function scanClock(took: number): Disposable & { now: number } {
  const clock = { now: performance.now(), [Symbol.dispose]() { scans.mockRestore(); reads.mockRestore(); } };
  const scan = filePool.fileTask;
  const scans = spyOn(filePool, "fileTask").mockImplementation(((...args: Parameters<typeof scan>) => scan(...args).finally(() => { clock.now += took; })) as typeof scan);
  const reads = spyOn(performance, "now").mockImplementation(() => clock.now);
  return clock;
}

it("lists a Hermes skill added on disk before a successful reload on the next commands request", async () => {
  const screen = (name: string) => readFileSync(join(import.meta.dir, `../fixtures/hermes-results/${name}.txt`), "utf8");
  using _clock = scanClock(1_000);
  await hermesPane("w:hermes", async ({ skill, names }) => {
    expect(await names()).not.toContain("fixture-added");
    skill("fixture-added");
    expect(await names()).not.toContain("fixture-added");
    const pane = paneInfo("w:hermes") as HerdrPane;
    const sent = prepareCommandSend(pane, "/reload-skills", screen("help-120-cut"))!;
    noteSubmitted("w:hermes", "/reload-skills", sent);
    expect(await commandOutcomes("w:hermes", pane, null, screen("reload-skills-added-120"), sent.id)).toMatchObject([{ catalog_changed: true }]);
    expect(await names()).toContain("fixture-added");
  });
});

/**
 * A Claude pane whose project settings file is a FIFO: the commands scan reads it, and that read waits
 * until its writer closes it, as a call on a stalled mount (9p, a network share) would. The writer, on
 * a thread of its own, opens the FIFO (its open returns once the scan opens it to read), says
 * "opened", holds it until `release` or for `holdMs`, and then says which: "ok" or "not-equal" (let
 * go before it began to wait), or "timed-out" (this test's thread was held as long as the read).
 */
async function stalledClaudePane(paneId: string, holdMs: number, run: (f: { saying(count: number, ms: number): Promise<string | undefined>; release(): void; ask(): Promise<Response> }) => Promise<void>): Promise<void> {
  const project = join(root, "project");
  mkdirSync(join(project, ".claude", "skills", "fifo-guard"), { recursive: true });
  writeFileSync(join(project, ".claude", "skills", "fifo-guard", "SKILL.md"), "---\nname: fifo-guard\ndescription: Listed once the stalled read returns.\n---\nBody.\n");
  const fifo = join(project, ".claude", "settings.json");
  expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
  const homeBefore = process.env["HOME"];
  process.env["HOME"] = root;
  panes[paneId] = { agent: "claude", cwd: project, process: [{ pid: 2147483644, argv: ["claude"], cwd: project }] };
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const release = () => { Atomics.store(gate, 0, 1); Atomics.notify(gate, 0); };
  const writer = new Worker(URL.createObjectURL(new Blob([`
    import { closeSync, openSync } from "node:fs";
    self.onmessage = ({ data }) => {
      const fd = openSync(data.fifo, "w");
      postMessage("opened");
      const outcome = Atomics.wait(new Int32Array(data.gate), 0, 0, data.holdMs);
      closeSync(fd);
      postMessage(outcome);
    };
  `], { type: "application/typescript" })));
  const said: string[] = [];
  let heard = () => {};
  writer.addEventListener("message", (event: MessageEvent<string>) => { said.push(event.data); heard(); });
  writer.postMessage({ fifo, gate: gate.buffer, holdMs });
  try {
    await run({
      saying: (count, ms) => new Promise((done) => {
        const timer = setTimeout(() => done(said[count - 1]), ms);
        heard = () => { if (said.length >= count) { clearTimeout(timer); done(said[count - 1]); } };
        heard();
      }),
      release,
      ask: async () => {
        const url = new URL(`http://x/api/pane/commands?pane_id=${paneId}`);
        return (await handlePaneRequest(new Request(url), url, "/api/pane/commands", {}, agents))!;
      },
    });
  } finally {
    release();
    if (said.length === 0) closeSync(openSync(fifo, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK));
    writer.terminate();
    if (homeBefore === undefined) delete process.env["HOME"];
    else process.env["HOME"] = homeBefore;
  }
}

const commandNames = async (response: Response): Promise<string[]> => ((await response.json()) as { commands: { name: string }[] }).commands.map((command) => command.name);

it("scans a pane's skill folders off the server's thread, so a read that stalls holds up nothing else (#2254)", async () => {
  await stalledClaudePane("w:stall", 3_000, async ({ saying, release, ask }) => {
    const answer = ask();
    expect(await saying(1, 10_000)).toBe("opened");
    release();
    expect(["ok", "not-equal"]).toContain((await saying(2, 10_000))!);
    const response = await answer;
    expect(response.status).toBe(200);
    expect(await commandNames(response)).toContain("fifo-guard");
  });
}, 30_000);

it("answers 503 past a request's wait, and lets the request asked again wait for the same scan (#2254)", async () => {
  setFilePoolOptions();
  setCommandsWait(200);
  try {
    await stalledClaudePane("w:slow", 10_000, async ({ saying, release, ask }) => {
      const first = ask();
      expect(await saying(1, 10_000)).toBe("opened");
      const refused = await first;
      expect(refused.status).toBe(503);
      expect(refused.headers.get("retry-after")).toBe("1");
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("file_busy");
      setCommandsWait(10_000);
      const again = scanPaneCommands("claude", join(root, "project"), { environ: null }, null);
      release();
      expect((await again).map((command) => command.name)).toContain("fifo-guard");
      expect(filePoolSize().threads).toBe(1);
    });
  } finally {
    setCommandsWait();
    setFilePoolOptions();
  }
}, 30_000);

it("hands a scan that finished after its request gave up to the next request once, then scans again (#2254)", async () => {
  setFilePoolOptions();
  setCommandsWait(200);
  try {
    await stalledClaudePane("w:late", 10_000, async ({ saying, release, ask }) => {
      const first = ask();
      expect(await saying(1, 10_000)).toBe("opened");
      expect((await first).status).toBe(503);
      release();
      await commandScansSettled();
      const project = join(root, "project");
      rmSync(join(project, ".claude", "settings.json"));
      writeFileSync(join(project, ".claude", "settings.json"), "{}");
      mkdirSync(join(project, ".claude", "skills", "added-later"), { recursive: true });
      writeFileSync(join(project, ".claude", "skills", "added-later", "SKILL.md"), "---\nname: added-later\ndescription: Added after the slow scan.\n---\n");
      setCommandsWait(10_000);
      const kept = (await scanPaneCommands("claude", project, { environ: null }, null)).map((command) => command.name);
      expect(kept).toContain("fifo-guard");
      expect(kept).not.toContain("added-later");
      expect((await scanPaneCommands("claude", project, { environ: null }, null)).map((command) => command.name)).toContain("added-later");
    });
  } finally {
    setCommandsWait();
    setFilePoolOptions();
  }
}, 30_000);

it("reflects a /reload-skills typed in Hermes's own terminal, which Ovis is not told of, once the kept list has had its time", async () => {
  using clock = scanClock(1_000);
  await hermesPane("w:typed", async ({ skill, names }) => {
    expect(await names()).not.toContain("typed-reload-skill");
    skill("typed-reload-skill");
    clock.now += 15_000;
    expect(await names()).toContain("typed-reload-skill");
  });
});

it("lists an agent's commands for a folder with no pane, from the folder's skills and the static tables alone", async () => {
  const homeBefore = process.env["HOME"];
  process.env["HOME"] = join(root, "home");
  mkdirSync(join(root, "home"), { recursive: true });
  try {
    const project = join(root, "project");
    mkdirSync(join(project, ".codex", "skills", "fixture-skill"), { recursive: true });
    writeFileSync(join(project, ".codex", "skills", "fixture-skill", "SKILL.md"), "---\nname: fixture-skill\ndescription: A fixture skill.\n---\nBody.\n");
    const ask = async (query: string, method = "GET") => {
      const url = new URL(`http://x/api/agent/commands${query}`);
      return (await handlePaneRequest(new Request(url, { method }), url, "/api/agent/commands", {}, agents))!;
    };
    const listed = await ask(`?agent=codex&cwd=${encodeURIComponent(project)}`);
    expect(listed.status).toBe(200);
    const { commands } = (await listed.json()) as { commands: { name: string; source: string; trigger?: string; origin?: string; provenance?: { transport: string; verified: boolean } }[] };
    expect(commands.filter((command) => command.source === "skill")).toMatchObject([{ name: "fixture-skill", source: "skill", trigger: "$", origin: "project", provenance: { transport: "scan", verified: false } }]);
    expect(commands.some((command) => command.source === "builtin")).toBeTrue();
    expect(commands.every((command) => command.provenance?.verified === false)).toBeTrue();
    expect(await (await ask("?agent=nonesuch")).json()).toEqual({ commands: [] });
    const missingAgent = await ask("");
    expect(missingAgent.status).toBe(400);
    expect(((await missingAgent.json()) as { error: { code: string } }).error.code).toBe("missing_agent");
    const missingFolder = await ask(`?agent=codex&cwd=${encodeURIComponent(join(root, "missing"))}`);
    expect(missingFolder.status).toBe(400);
    expect(((await missingFolder.json()) as { error: { code: string } }).error.code).toBe("invalid_cwd");
    expect((await ask("?agent=codex", "POST")).status).toBe(400);
  } finally {
    if (homeBefore === undefined) delete process.env["HOME"];
    else process.env["HOME"] = homeBefore;
  }
});

it("lists OpenCode's skills for a folder with no pane in the form its installed version types them", async () => {
  const homeBefore = process.env["HOME"];
  process.env["HOME"] = join(root, "home");
  mkdirSync(join(root, "home"), { recursive: true });
  try {
    const project = join(root, "project");
    mkdirSync(join(project, ".opencode", "skills", "effect"), { recursive: true });
    writeFileSync(join(project, ".opencode", "skills", "effect", "SKILL.md"), "---\nname: effect\ndescription: Apply Effect.\n---\nBody.\n");
    const state = join(root, "opencode-state");
    mkdirSync(state, { recursive: true });
    const stores = { openCodeStateDir: state };
    const openCode = new AgentController(stores, agents.sessions);
    const skill = async () => {
      const url = new URL(`http://x/api/agent/commands?agent=opencode&cwd=${encodeURIComponent(project)}`);
      const { commands } = await (await handlePaneRequest(new Request(url), url, "/api/agent/commands", stores, openCode))!.json() as { commands: { name: string; source: string; trigger?: string }[] };
      return commands.find((command) => command.name === "effect");
    };
    openCodeServiceOptions.stateDir = join(root, "elsewhere");
    const v1 = await skill();
    expect(v1?.source).toBe("skill");
    expect(v1?.trigger ?? "/").toBe("/");
    // OpenCode 2.0.32 names its version in service.json: its skills are typed with @
    writeFileSync(join(state, "service.json"), JSON.stringify({ url: "http://127.0.0.1:9", pid: process.pid, password: "fixture", version: "2.0.32" }));
    expect(await skill()).toMatchObject({ source: "skill", trigger: "@" });
  } finally {
    delete openCodeServiceOptions.stateDir;
    if (homeBefore === undefined) delete process.env["HOME"];
    else process.env["HOME"] = homeBefore;
  }
});

async function openCodePane(run: (f: { state: string; skill(): Promise<{ trigger?: string; provenance?: { verified?: boolean } } | undefined> }) => Promise<void>, session?: string, argv = ["opencode"]): Promise<void> {
  const homeBefore = process.env["HOME"];
  process.env["HOME"] = mkdtempSync(join(tmpdir(), "ovis-pane-routes-home-"));
  mkdirSync(join(root, ".opencode", "skills", "effect"), { recursive: true });
  writeFileSync(join(root, ".opencode", "skills", "effect", "SKILL.md"), "---\nname: effect\ndescription: Apply Effect.\n---\nBody.\n");
  const state = mkdtempSync(join(root, "opencode-state-"));
  panes["w:p1"] = { agent: "opencode", ...(session ? { session } : {}), process: [{ pid: 2147483644, argv, cwd: root }] };
  openCodeServiceOptions.stateDir = join(root, "elsewhere");
  try {
    const stores = { openCodeStateDir: state, opencodeDb: join(root, "opencode.db") };
    const openCode = new AgentController(stores, agents.sessions);
    await run({
      state,
      async skill() {
        const url = new URL("http://x/api/pane/commands?pane_id=w:p1");
        const response = await handlePaneRequest(new Request(url), url, "/api/pane/commands", stores, openCode);
        const { commands } = await response!.json() as { commands: { name: string; trigger?: string; provenance?: { verified?: boolean } }[] };
        return commands.find((command) => command.name === "effect");
      },
    });
  } finally {
    delete openCodeServiceOptions.stateDir;
    rmSync(process.env["HOME"]!, { recursive: true, force: true });
    if (homeBefore === undefined) delete process.env["HOME"];
    else process.env["HOME"] = homeBefore;
  }
}

it("offers a session-less OpenCode pane's skill in the form its installed version types, unverified", async () => {
  await openCodePane(async ({ state, skill }) => {
    const v1 = await skill();
    expect(v1?.trigger ?? "/").toBe("/");
    writeFileSync(join(state, "service.json"), JSON.stringify({ url: "http://127.0.0.1:9", pid: process.pid, password: "fixture", version: "2.0.32" }));
    const v2 = await skill();
    expect(v2?.trigger).toBe("@");
    expect(v2?.provenance?.verified).toBe(false);
  });
});

it("offers a session-less OpenCode pane started with --standalone or --server its skill with @, unverified (#1551)", async () => {
  // OpenCode 2's own flags: such a TUI runs without the background service, so no service file names its version
  for (const argv of [["opencode", "--standalone"], ["opencode", "--server", "http://127.0.0.1:9"], ["opencode", "--server=http://127.0.0.1:9"]]) {
    await openCodePane(async ({ skill }) => {
      const v2 = await skill();
      expect(v2?.trigger).toBe("@");
      expect(v2?.provenance?.verified).toBe(false);
    }, undefined, argv);
  }
  for (const [session, argv] of [["ses_paneRoutesUnread", ["opencode", "--standalone"]], [undefined, ["opencode", "--", "--standalone"]]] as const) {
    await openCodePane(async ({ skill }) => {
      const row = await skill();
      expect(row).toBeDefined();
      expect(row?.trigger).toBeUndefined();
    }, session, [...argv]);
  }
});

it("does not give a pane with an OpenCode session it cannot read the service file's version", async () => {
  await openCodePane(async ({ state, skill }) => {
    writeFileSync(join(state, "service.json"), JSON.stringify({ url: "http://127.0.0.1:9", pid: process.pid, password: "fixture", version: "2.0.32" }));
    expect((await skill())?.trigger ?? "/").toBe("/");
  }, "ses_paneRoutesUnread");
});

it("keeps the version a pane's own OpenCode session records over the service file's", async () => {
  const database = join(root, "opencode.db");
  const db = new Database(database, { create: true });
  db.exec("CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, revert text, time_created integer NOT NULL, time_updated integer NOT NULL)");
  db.exec("CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)");
  db.query("INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_paneRoutes01', 'global', 's', ?, 't', '1.19.3', 0, 0)").run(root);
  db.close();
  await openCodePane(async ({ state, skill }) => {
    writeFileSync(join(state, "service.json"), JSON.stringify({ url: "http://127.0.0.1:9", pid: process.pid, password: "fixture", version: "2.0.32" }));
    expect((await skill())?.trigger ?? "/").toBe("/");
  }, "ses_paneRoutes01");
});

it("answers OpenCode's commands for a folder with no pane while its opencode.json is a FIFO no one writes", async () => {
  const homeBefore = process.env["HOME"];
  process.env["HOME"] = join(root, "home");
  mkdirSync(join(root, "home"), { recursive: true });
  const project = join(root, "fifo-project");
  mkdirSync(project, { recursive: true });
  const fifo = join(project, "opencode.json");
  expect(await Bun.spawn(["mkfifo", fifo]).exited).toBe(0);
  const opening = join(root, "fifo-opening");
  // a group of its own, which is ended whole: its sleep too, not only the shell
  const writer = Bun.spawn(["sh", "-c", `sleep 20; touch '${opening}'; printf '{}' > '${fifo}'`], { detached: true });
  try {
    const url = new URL(`http://x/api/agent/commands?agent=opencode&cwd=${encodeURIComponent(project)}`);
    const stores = { openCodeStateDir: join(root, "no-opencode-state") };
    const openCode = new AgentController(stores, agents.sessions);
    const response = (await handlePaneRequest(new Request(url), url, "/api/agent/commands", stores, openCode))!;
    expect(existsSync(opening)).toBe(false);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { commands: unknown[] }).commands.length).toBeGreaterThan(0);
  } finally {
    process.kill(-writer.pid, "SIGKILL");
    await writer.exited;
    rmSync(fifo, { force: true });
    if (homeBefore === undefined) delete process.env["HOME"];
    else process.env["HOME"] = homeBefore;
  }
});

it("resolves a pane with no agent to null and its commands route to []", async () => {
  panes["w:p3"] = { process: [] };
  expect(await paneAgentOf("w:p3")).toBeNull();
  const url = new URL("http://x/api/pane/commands?pane_id=w:p3");
  const response = await handlePaneRequest(new Request(url), url, "/api/pane/commands", {}, agents);
  expect(await response!.json()).toEqual({ commands: [] });
});

const claudeLine = (version: string) => JSON.stringify({ type: "user", version, message: { role: "user", content: "hi" } }) + "\n";

it("reads a version from the store the pane's own transcript names, and leaks none to another pane", () => {
  const first = join(root, "first.jsonl");
  const second = join(root, "second.jsonl");
  writeFileSync(first, claudeLine("2.1.100"));
  writeFileSync(second, claudeLine("2.1.200"));
  const pane = (agent: string) => ({ agent }) as never;
  expect(resolveAgent(pane("claude"), null, { path: first })).toEqual({ agent: "claude", version: "2.1.100" });
  expect(resolveAgent(pane("claude"), null, { path: second })).toEqual({ agent: "claude", version: "2.1.200" });
  expect(resolveAgent(pane("claude"), null, { path: first }).version).toBe("2.1.100");
  expect(resolveAgent(pane("claude"), null).version).toBeNull();
  expect(resolveAgent(pane("pi"), null, { path: first }).version).toBeNull();
  expect(resolveAgent(pane("claude"), { omo: { agentDir: null, pluginDir: null } }, { path: first })).toEqual({ agent: "omo", version: null });
  expect(resolveAgent({ agent_session: { agent: "codex" } } as never, null).agent).toBe("codex");
  expect(resolveAgent({} as never, null)).toEqual({ agent: null, version: null });
});

it("reads an OpenCode pane's version with the reader its source hands in, and none for a session that records none", () => {
  const database = join(root, "opencode-versions.db");
  const db = new Database(database, { create: true });
  db.exec("CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, revert text, time_created integer NOT NULL, time_updated integer NOT NULL)");
  const insert = db.query("INSERT INTO session_v2 (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, 'global', 's', ?, 't', ?, 0, 0)");
  insert.run("ses_paneRoutesKept", root, "1.19.3");
  insert.run("ses_paneRoutesBlank", root, "");
  db.close();
  const pane = { agent: "opencode" } as never;
  const source = (session: string) => versionSourceOf({ source: "opencode-transcript", path: database, session });
  expect(resolveAgent(pane, null, source("ses_paneRoutesKept")).version).toBe("1.19.3");
  expect(resolveAgent(pane, null, source("ses_paneRoutesBlank")).version).toBeNull();
  expect(resolveAgent(pane, null, source("ses_paneRoutesGone")).version).toBeNull();
  expect(resolveAgent(pane, null, { path: database, sessionId: "ses_paneRoutesKept" }).version).toBeNull();
});

it("asks the share rule about the folder an agent's commands are listed for, as one nobody chose and no pane's", async () => {
  using expanded = spyOn(directories, "expandedDirectory").mockReturnValue(null);
  const url = new URL("http://x/api/agent/commands?agent=claude&cwd=%2F%2Fhost%2Fshare");
  const response = (await handlePaneRequest(new Request(url), url, "/api/agent/commands", {}, agents))!;
  expect([response.status, ((await response.json()) as { error: { code: string } }).error.code]).toEqual([400, "invalid_cwd"]);
  // on a Windows PC a share no pane works on is refused before it is read (directories.ts expandedPath)
  expect(expanded.mock.calls).toEqual([["//host/share"]]);
});

const summaryUrl = (ids: string[]) => new URL(`http://x/api/pane/summary?${new URLSearchParams(ids.map((id) => ["pane_id", id]))}`);
const askSummary = (ids: string[], method = "GET") => {
  const url = summaryUrl(ids);
  return handlePaneRequest(new Request(url, { method }), url, "/api/pane/summary", {}, agents);
};
const said = (text: string, ts: string): conversation.RecognizedConversation => ({
  source: "claude-transcript", cursor: null, history_id: "h", version: "v", metadata: { model: null, reasoning_effort: null },
  turns: [{ role: "user", ts, parts: [{ kind: "text", text }] } satisfies ConversationTurn],
});

it("answers each pane's last words once, reading one prompt of each", async () => {
  using read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => said(`hello from ${paneId}`, "2026-11-12T10:00:00Z"));
  const response = (await askSummary(["w:p1", "w:p2", "w:p1", " "]))!;
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json() as PaneSummaries;
  expect(Number.isNaN(Date.parse(body.server_time))).toBe(false);
  expect(body.summaries).toEqual({
    "w:p1": { role: "user", text: "hello from w:p1", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" },
    "w:p2": { role: "user", text: "hello from w:p2", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" },
  });
  expect(read.mock.calls.map((call) => [call[0], call[2]])).toEqual([["w:p1", { prompts: 1 }], ["w:p2", { prompts: 1 }]]);
});

it("gives null for a pane with no conversation to read, beside the panes it can", async () => {
  using _read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    if (paneId === "shell") throw new conversation.ConversationUnavailable("no_session_path");
    if (paneId === "fresh") throw new conversation.ConversationNotStarted("s1");
    return said("fine", "2026-11-12T10:00:00Z");
  });
  const body = await (await askSummary(["shell", "w:p1", "fresh"]))!.json() as PaneSummaries;
  expect(body.summaries).toEqual({ shell: null, "w:p1": { role: "user", text: "fine", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" }, fresh: null });
});

it("leaves out a pane whose read failed for now, beside the panes it can, and reads it anew for the next request", async () => {
  using read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    if (paneId === "pending") throw new conversation.ConversationReadPending();
    if (paneId === "busy") throw new FileBusyError("every file thread is busy");
    if (paneId === "herdr") throw new HerdrError("timeout", "herdr did not answer");
    if (paneId === "changed") throw new conversation.HistoryChanged();
    return said("fine", "2026-11-12T10:00:00Z");
  });
  const body = await (await askSummary(["pending", "busy", "w:p1", "herdr", "changed"]))!.json() as PaneSummaries;
  expect(body.summaries).toEqual({ "w:p1": { role: "user", text: "fine", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" } });
  await askSummary(["pending"]);
  expect(read.mock.calls.filter((call) => call[0] === "pending")).toHaveLength(2);
});

it("leaves out a pane whose summary cannot be made from its turns, beside the panes it can", async () => {
  using _read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => paneId === "malformed"
    ? { ...said("x", "2026-11-12T10:00:00Z"), turns: [{ role: "assistant", ts: null, parts: null }] as unknown as ConversationTurn[] }
    : said("fine", "2026-11-12T10:00:00Z"));
  const response = (await askSummary(["malformed", "w:p1"]))!;
  expect(response.status).toBe(200);
  expect(((await response.json()) as PaneSummaries).summaries).toEqual({ "w:p1": { role: "user", text: "fine", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" } });
});

it("refuses a summary with no pane, too many panes or another method", async () => {
  using read = spyOn(conversation, "paneConversation");
  const code = async (response: Response | null) => [response!.status, ((await response!.json()) as { error: { code: string } }).error.code];
  expect(await code(await askSummary([]))).toEqual([400, "missing_pane_id"]);
  expect(await code(await askSummary(["", "  "]))).toEqual([400, "missing_pane_id"]);
  expect(await code(await askSummary(Array.from({ length: PANE_SUMMARY_MAX_IDS + 1 }, (_, index) => `w:p${index}`)))).toEqual([400, "too_many_panes"]);
  expect(await code(await askSummary(["w:p1"], "POST"))).toEqual([400, "method_not_allowed"]);
  expect(read).not.toHaveBeenCalled();
});

it("reports only the panes it has no time left to start reading as skipped", async () => {
  let clock = 1_000_000;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  const stuck = Promise.withResolvers<conversation.RecognizedConversation>();
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    if (paneId === "stuck") { clock += 5; return stuck.promise; }
    clock += PANE_SUMMARY_DEADLINE_MS - 5;
    return said("first", "2026-11-12T10:00:00Z");
  });
  try {
    const body = await (await askSummary(["w:p1", "stuck", "w:p3"]))!.json() as PaneSummaries;
    expect(Object.keys(body.summaries)).toEqual(["w:p1"]);
    expect(read.mock.calls.map((call) => call[0])).toEqual(["w:p1", "stuck"]);
    expect(body).toMatchObject({ skipped: ["w:p3"] });
  } finally {
    stuck.resolve(said("late", "2026-11-12T10:00:00Z"));
    await stuck.promise;
    read.mockRestore(); now.mockRestore();
  }
});

it("keeps a pane id such as __proto__ as an ordinary key", async () => {
  using _read = spyOn(conversation, "paneConversation").mockImplementation(async () => said("fine", "2026-11-12T10:00:00Z"));
  const body = await (await askSummary(["__proto__", "w:p1"]))!.json() as PaneSummaries;
  expect(Object.keys(body.summaries)).toEqual(["__proto__", "w:p1"]);
  expect(Object.getOwnPropertyDescriptor(body.summaries, "__proto__")?.value).toEqual({ role: "user", text: "fine", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" });
});

function paneTimers(late: string) {
  const set = globalThis.setTimeout;
  const delays: [string, number][] = [];
  let reading = "";
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number) => {
    delays.push([reading, ms ?? 0]);
    return set(reading === late ? callback : () => {}, 0);
  }) as unknown as typeof setTimeout);
  return { delays, reads: (paneId: string) => { reading = paneId; }, restore: () => timers.mockRestore() };
}

it("leaves out a pane whose read runs past its share and reads the panes after it", async () => {
  const slow = Promise.withResolvers<conversation.RecognizedConversation>();
  const timers = paneTimers("slow");
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    return paneId === "slow" ? slow.promise : said(`hello from ${paneId}`, "2026-11-12T10:00:00Z");
  });
  try {
    const body = await (await askSummary(["slow", "w:p2", "w:p3"]))!.json() as PaneSummaries;
    expect(Object.keys(body.summaries)).toEqual(["w:p2", "w:p3"]);
    expect(timers.delays[0]).toEqual(["slow", PANE_SUMMARY_PANE_MS]);
  } finally {
    slow.resolve(said("late words", "2026-11-12T10:00:00Z"));
    await slow.promise;
    read.mockRestore(); timers.restore();
  }
});

it("has a later request for a pane wait on the read still running for it, serves cached results within PANE_SUMMARY_KEEP_MS, and re-reads after TTL", async () => {
  let clock = 1_500_000;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  const slow = Promise.withResolvers<conversation.RecognizedConversation>();
  const timers = paneTimers("running");
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    return paneId === "running" && read.mock.calls.filter((call) => call[0] === "running").length === 1 ? slow.promise : said(`hello from ${paneId}`, "2026-11-12T10:00:00Z");
  });
  const slowReads = () => read.mock.calls.filter((call) => call[0] === "running").length;
  try {
    expect(Object.keys((await (await askSummary(["running", "w:p2"]))!.json() as PaneSummaries).summaries)).toEqual(["w:p2"]);
    const second = askSummary(["running"]);
    slow.resolve(said("late words", "2026-11-12T10:00:00Z"));
    const body = await (await second)!.json() as PaneSummaries;
    expect(slowReads()).toBe(1);
    expect(body.summaries).toEqual({ running: { role: "user", text: "late words", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" } });
    // Cached within PANE_SUMMARY_KEEP_MS
    const cached = await (await askSummary(["running"]))!.json() as PaneSummaries;
    expect(slowReads()).toBe(1);
    expect(cached.summaries).toEqual(body.summaries);
    // Re-reads once PANE_SUMMARY_KEEP_MS elapses
    clock += PANE_SUMMARY_KEEP_MS;
    timers.reads("none");
    await askSummary(["running"]);
    expect(slowReads()).toBe(2);
  } finally {
    slow.resolve(said("late words", "2026-11-12T10:00:00Z"));
    read.mockRestore(); timers.restore(); now.mockRestore();
  }
});

it("hands the result of a read a request stopped waiting for to the next request for the pane, and re-reads after TTL", async () => {
  let clock = 1_600_000;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  const slow = Promise.withResolvers<conversation.RecognizedConversation>();
  const timers = paneTimers("kept");
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    return paneId === "kept" && read.mock.calls.filter((call) => call[0] === "kept").length === 1 ? slow.promise : said(`hello from ${paneId}`, "2026-11-12T10:00:00Z");
  });
  const keptReads = () => read.mock.calls.filter((call) => call[0] === "kept").length;
  try {
    expect(Object.keys((await (await askSummary(["kept"]))!.json() as PaneSummaries).summaries)).toEqual([]);
    slow.resolve(said("words read late", "2026-11-12T10:00:00Z"));
    await slow.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    timers.reads("none");
    const body = await (await askSummary(["kept"]))!.json() as PaneSummaries;
    expect(body.summaries).toEqual({ kept: { role: "user", text: "words read late", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" } });
    expect(keptReads()).toBe(1);
    clock += PANE_SUMMARY_KEEP_MS;
    await askSummary(["kept"]);
    expect(keptReads()).toBe(2);
  } finally {
    slow.resolve(said("words read late", "2026-11-12T10:00:00Z"));
    read.mockRestore(); timers.restore(); now.mockRestore();
  }
});

it("drops a kept result once PANE_SUMMARY_KEEP_MS has passed since it settled", async () => {
  let clock = 2_000_000;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  const slow = Promise.withResolvers<conversation.RecognizedConversation>();
  const timers = paneTimers("expired");
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    return paneId === "expired" && read.mock.calls.length === 1 ? slow.promise : said("words of a new read", "2026-11-12T10:05:00Z");
  });
  try {
    await askSummary(["expired"]);
    slow.resolve(said("words read late", "2026-11-12T10:00:00Z"));
    await slow.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    clock += PANE_SUMMARY_KEEP_MS;
    timers.reads("none");
    const body = await (await askSummary(["expired"]))!.json() as PaneSummaries;
    expect(body.summaries).toEqual({ expired: { role: "user", text: "words of a new read", at: "2026-11-12T10:05:00Z", asked_at: "2026-11-12T10:05:00Z" } });
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    slow.resolve(said("words read late", "2026-11-12T10:00:00Z"));
    read.mockRestore(); timers.restore(); now.mockRestore();
  }
});

it("shares a running read with a later request while it is younger than a request's time", async () => {
  let clock = 1_000_000;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  const first = Promise.withResolvers<conversation.RecognizedConversation>();
  const timers = paneTimers("aged");
  let reads = 0;
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    reads++;
    return reads === 1 ? first.promise : said("words after the turn", "2026-11-12T10:05:00Z");
  });
  try {
    expect(Object.keys((await (await askSummary(["aged"]))!.json() as PaneSummaries).summaries)).toEqual([]);
    clock += PANE_SUMMARY_DEADLINE_MS - 1;
    timers.reads("none");
    const inside = askSummary(["aged"]);
    first.resolve(said("words from mid-turn", "2026-11-12T10:00:00Z"));
    expect((await (await inside)!.json() as PaneSummaries).summaries).toEqual({ aged: { role: "user", text: "words from mid-turn", at: "2026-11-12T10:00:00Z", asked_at: "2026-11-12T10:00:00Z" } });
    expect(reads).toBe(1);
  } finally {
    first.resolve(said("words from mid-turn", "2026-11-12T10:00:00Z"));
    read.mockRestore(); timers.restore(); now.mockRestore();
  }
});

it("starts a new read for a request that comes after the running one has aged past a request's time", async () => {
  let clock = 1_000_000;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  const first = Promise.withResolvers<conversation.RecognizedConversation>();
  const second = Promise.withResolvers<conversation.RecognizedConversation>();
  const timers = paneTimers("old");
  let reads = 0;
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    reads++;
    return reads === 1 ? first.promise : reads === 2 ? second.promise : said("words of a third read", "2026-11-12T10:09:00Z");
  });
  try {
    expect(Object.keys((await (await askSummary(["old"]))!.json() as PaneSummaries).summaries)).toEqual([]);
    clock += PANE_SUMMARY_DEADLINE_MS;
    expect(Object.keys((await (await askSummary(["old"]))!.json() as PaneSummaries).summaries)).toEqual([]);
    expect(reads).toBe(2);
    first.resolve(said("words from mid-turn", "2026-11-12T10:00:00Z"));
    await first.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    timers.reads("none");
    const third = askSummary(["old"]);
    second.resolve(said("words after the turn", "2026-11-12T10:05:00Z"));
    const body = await (await third)!.json() as PaneSummaries;
    expect(reads).toBe(2);
    expect(body.summaries).toEqual({ old: { role: "user", text: "words after the turn", at: "2026-11-12T10:05:00Z", asked_at: "2026-11-12T10:05:00Z" } });
  } finally {
    first.resolve(said("words from mid-turn", "2026-11-12T10:00:00Z"));
    second.resolve(said("words after the turn", "2026-11-12T10:05:00Z"));
    await second.promise;
    read.mockRestore(); timers.restore(); now.mockRestore();
  }
});

it("ends the request at once when the asker goes away during a read, reading no further pane beyond the active batch", async () => {
  const held = Promise.withResolvers<conversation.RecognizedConversation>();
  const asker = new AbortController();
  const timers = paneTimers("none");
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    timers.reads(paneId);
    return held.promise;
  });
  try {
    const ids = Array.from({ length: 8 }, (_, index) => `w:p${index + 1}`);
    const url = summaryUrl(ids);
    const answer = handlePaneRequest(new Request(url, { signal: asker.signal }), url, "/api/pane/summary", {}, agents);
    asker.abort();
    const body = await (await answer)!.json() as PaneSummaries;
    expect(Object.keys(body.summaries)).toEqual([]);
    expect(read.mock.calls.length).toBeLessThan(ids.length);
  } finally {
    held.resolve(said("first", "2026-11-12T10:00:00Z"));
    await held.promise;
    read.mockRestore(); timers.restore();
  }
});

it("reads pane summaries in parallel with bounded concurrency and preserves requested key order", async () => {
  let active = 0;
  let peak = 0;
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<conversation.RecognizedConversation>>>();
  const sixStarted = Promise.withResolvers<void>();
  const eightStarted = Promise.withResolvers<void>();
  const read = spyOn(conversation, "paneConversation").mockImplementation(async (paneId) => {
    active++;
    peak = Math.max(peak, active);
    const gate = Promise.withResolvers<conversation.RecognizedConversation>();
    gates.set(paneId, gate);
    if (gates.size === 6) sixStarted.resolve();
    if (gates.size === 8) eightStarted.resolve();
    try { return await gate.promise; } finally { active--; }
  });
  try {
    const ids = Array.from({ length: 8 }, (_, index) => `w:par${index + 1}`);
    const pending = askSummary(ids);
    await sixStarted.promise;
    expect(peak).toBe(6);
    for (let index = 5; index >= 0; index--) {
      const id = ids[index]!;
      gates.get(id)!.resolve(said(`msg ${id}`, "2026-11-12T10:00:00Z"));
    }
    await eightStarted.promise;
    for (const id of ids.slice(6)) gates.get(id)!.resolve(said(`msg ${id}`, "2026-11-12T10:00:00Z"));
    const body = await (await pending)!.json() as PaneSummaries;
    expect(Object.keys(body.summaries)).toEqual(ids);
    expect(peak).toBe(6);
  } finally {
    for (const gate of gates.values()) gate.resolve(said("cleanup", "2026-11-12T10:00:00Z"));
    read.mockRestore();
  }
});

it("broadcasts session-changed immediately on POST /api/pane/close", async () => {
  const closed: unknown[] = [];
  const sent: unknown[] = [];
  using _closeSpy = spyOn(agents.sessions, "close").mockImplementation(async (target) => { closed.push(target); });
  const url = new URL("http://x/api/pane/close");
  const response = await handlePaneRequest(
    new Request(url, { method: "POST", body: JSON.stringify({ pane_id: "w:p1" }) }),
    url, "/api/pane/close",
    { broadcastAll: (message) => sent.push(message) },
    agents,
  );
  expect(response?.status).toBe(200);
  expect(closed).toEqual([{ paneId: "w:p1" }]);
  expect(sent).toEqual([{ type: "session-changed" }]);
});

it("answers a scroll read on herdr-core without asking it, as hc keeps no viewport to scroll", async () => {
  const url = new URL("http://x/api/pane/scroll?pane_id=t1");
  herdr.herdrRpcCountingForTests(true);
  try {
    for (const [runtime, asked] of [[HERDR_CORE, {}], [HERDR, { "pane.get": 1 }]] as const) {
      serveRuntime(runtime);
      herdr.herdrRpcCountingForTests(true);
      const response = await handlePaneRequest(new Request(url), url, url.pathname, {}, agents);
      expect(await response!.json()).toEqual({ scroll: null });
      expect(herdr.herdrRpcCounts()).toEqual(asked);
    }
  } finally {
    serveRuntime(null);
    herdr.herdrRpcCountingForTests(false);
  }
});

it("serializes POST /api/pane/input and POST /api/pane/keys through the pane input lane without blocking other panes", async () => {
  const queues = new Map<string, Promise<unknown>>();
  const queued = new Map<string, number>();
  const serialize = <T>(paneId: string, task: () => Promise<T>): Promise<T> => {
    queued.set(paneId, (queued.get(paneId) ?? 0) + 1);
    const run = (queues.get(paneId) ?? Promise.resolve()).catch(() => {}).then(task);
    queues.set(paneId, run);
    run.catch(() => {}).finally(() => { if (queues.get(paneId) === run) queues.delete(paneId); });
    return run;
  };
  const settled: string[] = [];
  const settleAfterTyping = async (paneId: string) => { settled.push(paneId); };
  const events: string[] = [];
  const hold = Promise.withResolvers<void>();
  const sendText = spyOn(herdr, "paneSendText").mockImplementation(async (paneId, text) => { events.push(`text:${paneId}:${text}`); });
  const sendKeys = spyOn(herdr, "paneSendKeys").mockImplementation(async (paneId, keys) => { events.push(`keys:${paneId}:${keys.join(",")}`); });
  const post = (pathname: "/api/pane/input" | "/api/pane/keys", body: unknown) =>
    handlePaneRequest(
      new Request(`http://x${pathname}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      new URL(`http://x${pathname}`),
      pathname,
      { serialize, settleAfterTyping },
      agents,
    );
  const waitQueued = async (paneId: string, count: number) => {
    while ((queued.get(paneId) ?? 0) < count) await Promise.resolve();
  };
  try {
    // An in-flight WebSocket/prompt task owns p1's lane.
    const inFlight = serialize("w:p1", async () => {
      events.push("lane:start");
      await hold.promise;
      events.push("lane:end");
    });

    const inputPromise = post("/api/pane/input", { pane_id: "w:p1", text: "hello" });
    await waitQueued("w:p1", 2);
    const keysPromise = post("/api/pane/keys", { pane_id: "w:p1", keys: ["Enter"] });
    await waitQueued("w:p1", 3);

    // A malformed payload on the busy pane fails 400 immediately without queuing behind inFlight.
    const badInput = await post("/api/pane/input", { pane_id: "w:p1" });
    const badKeys = await post("/api/pane/keys", { pane_id: "w:p1", keys: [123] });
    expect([badInput!.status, badKeys!.status]).toEqual([400, 400]);

    // A different pane proceeds immediately while p1 is held.
    const otherPane = await post("/api/pane/input", { pane_id: "w:p2", text: "other" });
    expect(otherPane!.status).toBe(200);
    expect(events).toEqual(["lane:start", "text:w:p2:other"]);

    hold.resolve();
    const [inputRes, keysRes] = await Promise.all([inputPromise, keysPromise, inFlight]);
    expect([inputRes!.status, keysRes!.status]).toEqual([200, 200]);
    expect(events).toEqual(["lane:start", "text:w:p2:other", "lane:end", "text:w:p1:hello", "keys:w:p1:Enter"]);
    expect(settled).toEqual(["w:p2", "w:p1", "w:p1"]);
  } finally {
    hold.resolve();
    sendText.mockRestore();
    sendKeys.mockRestore();
  }
});

// herdr-core holds a chat send for up to a minute while a typed line waits for its Enter (CR): a line ended with LF,
// which a shell runs, would keep it held as a person's draft after the agent it started took the pane (#5525)
it("types each line end into a shell as the Enter a person presses (CR), and an agent's input as given", async () => {
  const sent: string[] = [];
  const sendText = spyOn(herdr, "paneSendText").mockImplementation(async (paneId, text) => { sent.push(`${paneId}:${JSON.stringify(text)}`); });
  panes["w:codex"] = { agent: "codex", process: [] };
  panes["w:sh"] = { process: [{ pid: 2147483645, argv: ["-bash"], cwd: root }] };
  panes["w:ssh"] = { process: [{ pid: 2147483645, argv: ["ssh", "box"], cwd: root }] };
  panes["w:unread"] = { process: [] };
  const post = (body: unknown) => handlePaneRequest(
    new Request("http://x/api/pane/input", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    new URL("http://x/api/pane/input"),
    "/api/pane/input",
    { personTyped: () => {} },
    agents,
  );
  try {
    expect((await post({ pane_id: "w:sh", text: "codex --model x\n" }))!.status).toBe(200);
    expect((await post({ pane_id: "w:sh", text: "cd a\r\nls\n" }))!.status).toBe(200);
    // a newline inside an agent's input box (Ctrl+J), not its Enter: an agent herdr names, one it may not (behind
    // ssh), or a pane whose front is not known
    for (const pane of ["w:codex", "w:ssh", "w:unread"]) expect((await post({ pane_id: pane, text: "line one\nline two" }))!.status).toBe(200);
    expect(sent).toEqual([`w:sh:"codex --model x\\r"`, `w:sh:"cd a\\rls\\r"`, ...["w:codex", "w:ssh", "w:unread"].map((pane) => `${pane}:"line one\\nline two"`)]);
  } finally {
    for (const pane of ["w:codex", "w:sh", "w:ssh", "w:unread"]) delete panes[pane];
    sendText.mockRestore();
  }
});

it("reports non-empty HTTP /api/pane/input and /api/pane/keys through options.personTyped before writing, and skips empty or refused requests", async () => {
  const events: string[] = [];
  const personTyped = (paneId: string) => { events.push(`typed:${paneId}`); };
  using _sendText = spyOn(herdr, "paneSendText").mockImplementation(async (paneId, text) => { events.push(`text:${paneId}:${text}`); });
  using _sendKeys = spyOn(herdr, "paneSendKeys").mockImplementation(async (paneId, keys) => { events.push(`keys:${paneId}:${keys.join(",")}`); });
  const rewindScreen = readFileSync(join(import.meta.dir, "../fixtures/claude-rewind-2.1.304-confirm-apple-summarize-from-120.txt"), "utf8");
  using _readSpy = spyOn(herdr, "paneRead").mockResolvedValue({
    pane_id: "w:claude", tab_id: "w:t1", workspace_id: "w", format: "text", source: "detection", text: rewindScreen, revision: 1, truncated: false,
  });
  panes["w:claude"] = { agent: "claude", process: [] };
  const post = (pathname: "/api/pane/input" | "/api/pane/keys", body: unknown, stores: Parameters<typeof handlePaneRequest>[3]) =>
    handlePaneRequest(
      new Request(`http://x${pathname}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      new URL(`http://x${pathname}`),
      pathname,
      stores,
      agents,
    );
  expect((await post("/api/pane/input", { pane_id: "w:p1", text: "hi" }, { personTyped }))!.status).toBe(200);
  expect((await post("/api/pane/keys", { pane_id: "w:p1", keys: ["Enter"] }, { personTyped }))!.status).toBe(200);
  expect((await post("/api/pane/input", { pane_id: "w:p1", text: "" }, { personTyped }))!.status).toBe(200);
  expect((await post("/api/pane/keys", { pane_id: "w:p1", keys: [] }, { personTyped }))!.status).toBe(200);
  expect((await post("/api/pane/input", { pane_id: "w:p1" }, { personTyped }))!.status).toBe(400);
  expect((await post("/api/pane/keys", { pane_id: "w:p1", keys: [1] }, { personTyped }))!.status).toBe(400);
  expect((await post("/api/pane/input", { pane_id: "w:claude", text: "blocked" }, { personTyped }))!.status).toBe(409);
  expect((await post("/api/pane/input", { pane_id: "w:p2", text: "direct" }, {}))!.status).toBe(200);
  expect(events).toEqual([
    "typed:w:p1", "text:w:p1:hi",
    "typed:w:p1", "keys:w:p1:Enter",
    "text:w:p1:",
    "keys:w:p1:",
    "text:w:p2:direct",
  ]);
});

it("wires HTTP /api/pane/input and /api/pane/keys through core.serialize and returns accurate HerdrError HTTP statuses", async () => {
  const stateDir = join(root, "state");
  mkdirSync(stateDir, { recursive: true });
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, machines: false, sidecar: false });
  const base = `http://127.0.0.1:${app.port}`;
  const order: string[] = [];
  const holdLane = Promise.withResolvers<void>();
  const holdText = Promise.withResolvers<void>();
  const textStarted = Promise.withResolvers<void>();
  let active = 0;
  let maxActive = 0;
  const sendText = spyOn(herdr, "paneSendText").mockImplementation(async (paneId, text) => {
    maxActive = Math.max(maxActive, ++active);
    order.push(`http-text:start:${paneId}:${text}`);
    textStarted.resolve();
    await holdText.promise;
    order.push(`http-text:end:${paneId}:${text}`);
    active--;
  });
  const sendKeys = spyOn(herdr, "paneSendKeys").mockImplementation(async (paneId, keys) => {
    maxActive = Math.max(maxActive, ++active);
    order.push(`http-keys:${paneId}:${keys.join(",")}`);
    active--;
  });
  const post = (pathname: string, body: unknown, sender: Record<string, string> = { origin: base }) =>
    fetch(`${base}${pathname}`, {
      method: "POST",
      headers: { ...sender, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const realSerialize = app.context.services.core.serialize;
  let queuedCount = 0;
  let onQueued = () => {};
  const waitQueued = (target: number) => new Promise<void>((resolve) => {
    const check = () => { if (queuedCount >= target) resolve(); else onQueued = check; };
    check();
  });
  const serializeSpy = spyOn(app.context.services.core, "serialize").mockImplementation((paneId, task) => {
    queuedCount++;
    onQueued();
    return realSerialize(paneId, task);
  });
  try {
    const lane = app.context.services.core.serialize("w:p1", async () => {
      maxActive = Math.max(maxActive, ++active);
      order.push("core:start");
      await holdLane.promise;
      order.push("core:end");
      active--;
    });

    const httpInput = post("/api/pane/input", { pane_id: "w:p1", text: "after-core" });
    await Promise.race([waitQueued(2), httpInput]);
    expect(queuedCount).toBe(2);
    expect(order).toEqual(["core:start"]);

    holdLane.resolve();
    await textStarted.promise;
    const httpKeys = post("/api/pane/keys", { pane_id: "w:p1", keys: ["Enter"] });
    await Promise.race([waitQueued(3), httpKeys]);
    expect(queuedCount).toBe(3);
    expect(order).toEqual(["core:start", "core:end", "http-text:start:w:p1:after-core"]);

    holdText.resolve();
    const [resInput, resKeys] = await Promise.all([httpInput, httpKeys, lane]);
    expect([resInput.status, resKeys.status]).toEqual([200, 200]);
    expect(maxActive).toBe(1);
    expect(order).toEqual(["core:start", "core:end", "http-text:start:w:p1:after-core", "http-text:end:w:p1:after-core", "http-keys:w:p1:Enter"]);

    for (const [code, status] of HERDR_ERROR_STATUSES) {
      for (const [pathname, body, write, sender] of [
        ["/api/pane/input", { pane_id: "w:p1", text: "refused" }, sendText, { origin: base }],
        ["/api/pane/keys", { pane_id: "w:p1", keys: ["Enter"] }, sendKeys, { origin: base }],
        // a script sends no Origin
        ["/api/pane/keys", { pane_id: "w1:p1", keys: ["Enter"] }, sendKeys, {}],
      ] as const) {
        write.mockRejectedValueOnce(new HerdrError(code, `fixture ${code}`));
        const response = await post(pathname, body, sender);
        const answered = (await response.json()) as { error?: { code: string } };
        expect([pathname, sender, body, code, response.status, answered.error?.code]).toEqual([pathname, sender, body, code, status, code]);
      }
    }
  } finally {
    holdLane.resolve();
    holdText.resolve();
    serializeSpy.mockRestore();
    sendText.mockRestore();
    sendKeys.mockRestore();
    await app.stop();
  }
});

async function withStartingOmp(paneId: string, pid: number, run: (f: {
  base: string;
  typed: string[];
  frames: Array<{ type: string; [key: string]: unknown }>;
  ws: WebSocket;
  waitFrame: (what: string, match: (frame: { type: string; [key: string]: unknown }) => boolean, from?: number) => Promise<{ type: string; [key: string]: unknown }>;
}) => Promise<void>): Promise<void> {
  panes[paneId] = {
    agent: "omp",
    status: "idle",
    process: [{ pid, argv: ["omp", "-e", "/opt/herdr/herdr-omp-agent-state.ts"], cwd: root }],
  };
  const stateDir = join(root, `state-${paneId.replace(/[^a-z0-9_-]/gi, "_")}`);
  mkdirSync(stateDir, { recursive: true });
  const typed: string[] = [];
  const startedAt = spyOn(processStart, "processStartedAt").mockImplementation(() => Date.now());
  const startedAtAsync = spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1000);
  const readSpy = spyOn(herdr, "paneRead").mockResolvedValue({
    pane_id: paneId, tab_id: "w:t1", workspace_id: "w", format: "text", source: "visible", text: "", revision: 1, truncated: false,
  });
  const sendText = spyOn(herdr, "paneSendText").mockImplementation(async (id, text) => { typed.push(`text:${id}:${text}`); });
  const sendKeys = spyOn(herdr, "paneSendKeys").mockImplementation(async (id, keys) => { typed.push(`keys:${id}:${keys.join(",")}`); });
  const app = createServer({
    port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null,
    machines: false, registerBridge: false, sidecar: false, terminalAttach: false, submitDelayMs: 0,
  });
  const base = `http://127.0.0.1:${app.port}`;
  type WsFrame = { type: string; [key: string]: unknown };
  type PendingRow = { state: string; waiting?: string; error?: { code: string } };
  const frames: WsFrame[] = [];
  const waiters: Array<{ from: number; timer: ReturnType<typeof setTimeout>; match: (frame: WsFrame) => boolean; resolve: (frame: WsFrame) => void }> = [];
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
  ws.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as WsFrame;
    frames.push(frame);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i]!;
      if (frames.length - 1 >= waiter.from && waiter.match(frame)) {
        waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
      }
    }
  });
  const waitFrame = (what: string, match: (frame: WsFrame) => boolean, from = 0): Promise<WsFrame> => {
    const existing = frames.slice(from).find(match);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const entry = {
        from,
        timer: setTimeout(() => {
          const idx = waiters.indexOf(entry);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`timed out waiting for ${what}; frames=${JSON.stringify(frames)} typed=${JSON.stringify(typed)}`));
        }, 4_000),
        match,
        resolve,
      };
      waiters.push(entry);
    });
  };
  try {
    await app.statusReady;
    const features = await waitFrame("features", (frame) => frame.type === "features" && typeof frame["connection"] === "string");
    const connectionId = features["connection"] as string;
    ws.send(JSON.stringify({ type: "attach", pane_id: paneId, cols: 80, rows: 24 }));
    await waitFrame("input-ready", (frame) => frame.type === "input-ready" && frame["pane_id"] === paneId);

    await app.queueFirstMessage(paneId, "first words", "omp", connectionId, pid);
    await waitFrame("omp_starting wait", (frame) => frame.type === "pending-messages" && frame["pane_id"] === paneId
      && ((frame["messages"] as PendingRow[] | undefined) ?? []).some((row) => row.state === "queued" && row.waiting === "omp_starting"));
    expect(typed).toEqual([]);
    await run({ base, typed, frames, ws, waitFrame });
  } finally {
    for (const waiter of waiters.splice(0)) clearTimeout(waiter.timer);
    ws.close();
    await app.stop();
    sendText.mockRestore();
    sendKeys.mockRestore();
    readSpy.mockRestore();
    startedAt.mockRestore();
    startedAtAsync.mockRestore();
  }
}

it.each([
  ["POST /api/pane/input", "/api/pane/input", { pane_id: "w:omp", text: "manual line" }, "text:w:omp:manual line"],
  ["POST /api/pane/keys", "/api/pane/keys", { pane_id: "w:omp", keys: ["Enter"] }, "keys:w:omp:Enter"],
] as const)("counts %s as person-typed so the omp start guard holds a pending first message (#5437)", async (_label, pathname, body, expectedWrite) => {
  type PendingRow = { state: string; error?: { code: string } };
  await withStartingOmp("w:omp", 41001, async ({ base, typed, frames, ws, waitFrame }) => {
    const afterWait = frames.length;
    const response = await fetch(`${base}${pathname}`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);

    // Let omp report its session: without counting HTTP input as person-typed, the guard lets "first words"
    // drain right behind what HTTP just typed instead of holding it with typed_while_waiting.
    panes["w:omp"]!.agentSession = { agent: "omp", kind: "path", source: "herdr:omp", value: "/fixture/session.jsonl" };
    const settled = await waitFrame("held or drained first message", (frame) => {
      if (frame.type !== "pending-messages" || frame["pane_id"] !== "w:omp") return false;
      const rows = (frame["messages"] as PendingRow[] | undefined) ?? [];
      return rows.length === 0 || rows.some((row) => row.state === "held");
    }, afterWait);
    expect((settled["messages"] as PendingRow[] | undefined) ?? []).toEqual([
      expect.objectContaining({ state: "held", error: expect.objectContaining({ code: "typed_while_waiting" }) }),
    ]);

    // A follow-up immediate chat message is also held behind the HTTP typing instead of pasting after it.
    ws.send(JSON.stringify({ type: "submit", id: 2, pane_id: "w:omp", text: "second words", payload: "second words", delivery: "immediate" }));
    const followUp = await waitFrame("follow-up submit-result", (frame) => frame.type === "submit-result" && frame["id"] === 2);
    expect(followUp).toMatchObject({ ok: true, pending: { state: "held", error: { code: "typed_while_waiting" } } });
    expect(typed).toEqual([expectedWrite]);
  });
});

it("does not trip the omp start guard for empty HTTP /api/pane/input or /api/pane/keys payloads (#5437)", async () => {
  type PendingRow = { state: string };
  await withStartingOmp("w:omp-empty", 41002, async ({ base, typed, frames, waitFrame }) => {
    const afterWait = frames.length;
    const emptyInput = await fetch(`${base}/api/pane/input`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ pane_id: "w:omp-empty", text: "" }),
    });
    const emptyKeys = await fetch(`${base}/api/pane/keys`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ pane_id: "w:omp-empty", keys: [] }),
    });
    expect([emptyInput.status, emptyKeys.status]).toEqual([200, 200]);

    panes["w:omp-empty"]!.agentSession = { agent: "omp", kind: "path", source: "herdr:omp", value: "/fixture/session.jsonl" };
    const settled = await waitFrame("sent first message", (frame) => {
      if (frame.type !== "pending-messages" || frame["pane_id"] !== "w:omp-empty") return false;
      const rows = (frame["messages"] as PendingRow[] | undefined) ?? [];
      return rows.length === 0 || rows.some((row) => row.state === "held");
    }, afterWait);
    expect((settled["messages"] as PendingRow[] | undefined) ?? []).toEqual([]);
    expect(typed).toContain("text:w:omp-empty:\u001b[200~first words\u001b[201~");
    expect(typed).toContain("keys:w:omp-empty:Enter");
  });
});

// Letta Code and Prime Agent have no Chat: their panes are used in Terminal, as any agent nothing reads is
for (const runtime of [HERDR, HERDR_CORE]) for (const agent of ["letta", "prime-agent"]) {
  it(`answers for a ${agent} pane as for an agent without Chat on ${runtime.runtime}`, async () => {
    const pane = `w:${crypto.randomUUID()}`;
    panes[pane] = { agent, status: "idle", process: [{ pid: 2147483645, argv: [agent], cwd: root }] };
    const ask = async (path: string) => {
      const url = new URL(`http://x${path}?pane_id=${pane}`);
      const response = (await handlePaneRequest(new Request(url), url, url.pathname, {}, agents))!;
      return { status: response.status, body: await response.json() };
    };
    using _warn = spyOn(console, "warn").mockImplementation(() => {});
    using _screen = spyOn(herdr, "paneRead").mockResolvedValue({ text: "Tutor is ready\n\n> \n" } as never);
    serveRuntime(runtime);
    try {
      expect(await ask("/api/pane/conversation")).toEqual({ status: 200, body: { source: "scrollback", turns: [], unavailable: "no_reader" } });
      expect(await ask("/api/pane/commands")).toEqual({ status: 200, body: { commands: [] } });
      const history = new URL(`http://x/api/sessions/history?workspace_id=w&pane_id=${pane}&agent=${agent}`);
      const refused = await handleSessionHistoryRequest(new Request(history), history, { readOnly: false, agents });
      expect([refused.status, (await refused.json() as { error: { code: string } }).error.code]).toEqual([400, "invalid_agent"]);
    } finally { serveRuntime(null); }
  });
}
