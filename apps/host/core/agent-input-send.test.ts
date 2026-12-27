import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import * as codex from "../approvals/codex.ts";
import * as agy from "../panes/agy-selection.ts";
import * as commandSends from "../panes/command-sends.ts";
import * as openCode from "../panes/opencode-native.ts";
import type { CommandAnswer } from "../agents/codex/codex-command.ts";
import type { CodexCommand } from "../agents/common/command-driver.ts";
import { HerdrError } from "../herdr/client.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { noteCodexChat } from "../panes/codex-chat-shown.ts";
import { createSubmitText } from "./composer.ts";

const FIXTURES = join(import.meta.dir, "../fixtures/input-rows");
const recorded = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");

let root: string;
let listener: ReturnType<typeof Bun.listen>;
let socketBefore: string | undefined;
let pane: { agent: string; argv: string[]; status?: string; session?: { agent: string; source: string; kind: string; value: string } };
let screens: { visible: string; live?: string };
let next: typeof screens | undefined;
let reads: number;
let calls: { method: string; params: Record<string, unknown> }[];

interface Peer { buffer: string; reply?: Uint8Array }

// A full ANSI screen can exceed the Unix socket buffer on macOS.
function flush(socket: { data: Peer; write(bytes: Uint8Array): number; end(): void }) {
  const { reply } = socket.data;
  if (!reply) return;
  const written = socket.write(reply);
  if (written < reply.byteLength) {
    socket.data.reply = reply.subarray(Math.max(0, written));
    return;
  }
  delete socket.data.reply;
  socket.end();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-agent-input-"));
  calls = [];
  screens = { visible: "" };
  next = undefined;
  reads = 0;
  socketBefore = process.env["HERDR_SOCKET"];
  const socket = join(root, "herdr.sock");
  process.env["HERDR_SOCKET"] = socket;
  listener = Bun.listen<Peer>({
    unix: socket,
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      drain: flush,
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        if (!socket.data.buffer.includes("\n")) return;
        const request = JSON.parse(socket.data.buffer) as { id: string; method: string; params?: Record<string, unknown> };
        calls.push({ method: request.method, params: request.params ?? {} });
        const result = request.method === "pane.get" ? { pane: {
          pane_id: "w:p1", workspace_id: "w", tab_id: "w:t1", terminal_id: "t1", cwd: root, focused: false, revision: 0,
          agent: pane.agent, agent_status: pane.status ?? "idle", agent_session: pane.session,
        } }
          : request.method === "pane.process_info" ? { process_info: { foreground_processes: [{ pid: 2147483646, argv: pane.argv, cwd: root }] } }
          : request.method === "pane.read" ? { read: { text: shownBy(request.params?.["source"]) } }
          : request.method === "agent.prompt" ? {}
          : null;
        if (result === null) throw new Error(`unexpected RPC ${request.method}`);
        socket.data.reply = Buffer.from(`${JSON.stringify({ id: request.id, result })}\n`);
        flush(socket);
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

function shownBy(source: unknown): string {
  const shown = reads++ > 0 && next ? next : screens;
  return source === "visible" ? shown.visible : shown.live ?? stripVTControlCharacters(shown.visible);
}

const submit = (target?: string, currentLifetime?: () => string, text = "hello", afterWriteFailure?: () => void) => createSubmitText({
  ...(currentLifetime && { currentLifetime }),
  options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
  SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
})("w:p1", text, text, Date.now(), false, undefined, { agentOnly: target !== undefined, expectedTarget: target, afterWriteFailure });

const prompted = (): boolean => calls.some((call) => call.method === "agent.prompt");

it("withholds an immediate prompt when target confirmation outlasts the submit deadline", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  screens.visible = "› Ask Codex to do anything\n";
  const start = Date.now();
  using clock = spyOn(Date, "now").mockReturnValue(start);
  const send = createSubmitText({
    options: {}, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
    SUBMIT_DEADLINE_MS: 1000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
  });
  const confirm = async () => { clock.mockReturnValue(start + 1001); return true; };
  const message = "/tmp/picture.png";
  await expect(send("w:p1", message, message, start, false, undefined, {
    writer: { kind: "ovis", source: "composer", targetGuard: { confirm } },
  })).rejects.toMatchObject({ code: "submit_timeout" });
  expect(prompted()).toBe(false);
});

it("only sends an immediate agy message while the same conversation is selected", async () => {
  pane = { agent: "agy", argv: ["agy"] };
  using _owner = spyOn(agy, "agySelection").mockResolvedValueOnce("first").mockResolvedValue("second");
  expect((await refused()).code).toBe("pending_target_changed");
  expect(prompted()).toBe(false);
  await submit();
  expect(prompted()).toBe(true);
});

it("rejects stale targets and never degrades a selected send to a pane-only prompt", async () => {
  const session = { agent: "pi", source: "herdr:pi", kind: "id", value: "active" };
  pane = { agent: "pi", argv: ["pi"], session };
  screens.visible = recorded("pi/draft-empty-119.ansi");
  const selected = { pane_id: "w:p1", terminal_id: "t1", agent: "pi", agent_session: session };
  const target = sessionBinding(selected, "first")!;
  const changed = { code: "pending_target_changed" };
  await expect(submit(target, () => "replacement")).rejects.toMatchObject(changed);
  await expect(submit(sessionBinding({ ...selected, terminal_id: "reused" }, "first")!, () => "first")).rejects.toMatchObject(changed);
  await expect(submit(target, () => reads === 0 ? "first" : "replacement")).rejects.toMatchObject(changed);
  expect(prompted()).toBe(false);
  expect(reads).toBeGreaterThan(0);
  await expect(submit(target, () => "first")).rejects.toMatchObject({ code: "session_target_unsupported" });
  expect(prompted()).toBe(false);
  await submit();
  expect(calls.filter(call => call.method === "agent.prompt")).toHaveLength(1);
});

it("sends to a Codex that herdr reports and Ovis never started on its own server", async () => {
  // Ovis's own server is opt-in (OVIS_CODEX_APP_SERVER): a Codex started from the shell has none, before or after
  // herdr learns its session from the first message
  pane = { agent: "codex", argv: ["codex"] };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  await submit();
  pane.session = { agent: "codex", source: "herdr:codex", kind: "id", value: "thread" };
  await submit();
  expect(calls.filter((call) => call.method === "agent.prompt")).toHaveLength(2);
});

it("keeps the selected Codex thread through admission and never pastes if the data route declines", async () => {
  const session = { agent: "codex", source: "herdr:codex", kind: "id", value: "selected" };
  pane = { agent: "codex", argv: ["codex"], session };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const target = sessionBinding({ pane_id: "w:p1", terminal_id: "t1", agent: "codex", agent_session: session }, "original")!;
  let runtime = "original";
  let replace = false;
  const turns: string[] = [];
  using status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "selected", model: null, context: null });
  using _turn = spyOn(codex, "servedTurn").mockImplementation(async (_pane, threadId, _text, _clientId, mayWrite) => {
    if (replace) runtime = "new";
    if (!mayWrite()) return "unsent";
    turns.push(threadId);
    return { turn: "started", over: Promise.resolve(true) };
  });
  await submit(target, () => runtime);
  replace = true;
  await expect(submit(target, () => runtime)).rejects.toMatchObject({ code: "pending_target_changed" });
  runtime = "original";
  status.mockReturnValue({ threadId: "other", model: null, context: null });
  await expect(submit(target, () => runtime)).rejects.toMatchObject({ code: "session_target_unsupported" });
  expect(turns).toEqual(["selected"]);
  expect(prompted()).toBe(false);
});

it("tells a targeted send when Codex is busy without typing or changing the running turn", async () => {
  const session = { agent: "codex", source: "ovis:codex", kind: "id", value: "thread", selection: "first" };
  pane = { agent: "codex", argv: ["codex"], session, status: "working" };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const target = sessionBinding({ pane_id: "w:p1", terminal_id: "t1", agent: "codex", agent_session: session }, "runtime")!;
  using _status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  using _selection = spyOn(codex, "servedSelection").mockReturnValue({ threadId: "thread", selection: "first" });
  using turn = spyOn(codex, "servedTurn").mockResolvedValue({ turn: "running", over: Promise.resolve(true) });
  await expect(submit(target, () => "runtime")).rejects.toMatchObject({ code: "agent_not_ready", message: expect.stringContaining("Codex is busy") });
  expect(turn).toHaveBeenCalledTimes(1);
  expect(prompted()).toBeFalse();
});

it.each(["hello", "/plan", "Read /tmp/file and describe !pwd"])("checks the Codex selection when %s leaves for the server", async text => {
  const session = { agent: "codex", source: "ovis:codex", kind: "id", value: "thread", selection: "first" };
  pane = { agent: "codex", argv: ["codex"], session };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const target = sessionBinding({ pane_id: "w:p1", terminal_id: "t1", agent: "codex", agent_session: session }, "runtime")!;
  let selection = "first";
  let replace = false;
  const writes: string[] = [];
  const write = (threadId: string, mayWrite: () => boolean) => {
    if (replace) selection = "resumed";
    if (!mayWrite()) return false;
    writes.push(threadId);
    return true;
  };
  using status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  using _selected = spyOn(codex, "servedSelection").mockImplementation(() => ({ threadId: "thread", selection }));
  using _turn = spyOn(codex, "servedTurn").mockImplementation(async (_pane, thread, _text, _id, mayWrite) =>
    write(thread, mayWrite) ? { turn: "started", over: Promise.resolve(true) } : "unsent");
  using _plan = spyOn(codex, "servedPlan").mockImplementation(async (_pane, thread, mayWrite) =>
    write(thread, mayWrite) ? "applied" : "unsent");
  await submit(target, () => "runtime", text);
  status.mockImplementationOnce(() => {
    pane = { agent: "codex", argv: ["codex"] };
    return { threadId: "thread", model: null, context: null };
  });
  await expect(submit(target, () => "runtime", text)).rejects.toMatchObject({ code: "pending_target_changed" });
  pane = { agent: "codex", argv: ["codex"], session };
  replace = true;
  await expect(submit(target, () => "runtime", text)).rejects.toMatchObject({ code: "pending_target_changed" });
  expect(writes).toEqual(["thread"]);
  expect(prompted()).toBe(false);
});

it.each([
  ["!pwd", "shell command"], ["/compact", "slash command"], ["Read @file", "mention"],
  ["Use $review", "skill"], ["/tmp/screenshot.png", "image"],
])("keeps Chat's %s in the Codex terminal and explains why a pinned send cannot type it", async (text, cause) => {
  const session = { agent: "codex", source: "herdr:codex", kind: "id", value: "thread" };
  pane = { agent: "codex", argv: ["codex"], session };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const target = sessionBinding({ pane_id: "w:p1", terminal_id: "t1", agent: "codex", agent_session: session }, "runtime")!;
  using turn = spyOn(codex, "servedTurn");
  await expect(submit(target, () => "runtime", text)).rejects.toMatchObject({
    code: "session_target_unsupported", message: expect.stringContaining(cause),
  });
  expect(prompted()).toBeFalse();
  await submit(undefined, undefined, text);
  expect(prompted()).toBeTrue();
  expect(turn).not.toHaveBeenCalled();
});

it("ends a Codex command on its own server's answer, has the queue wait for a turn it starts, and types only one the server never took", async () => {
  const session = { agent: "codex", source: "ovis:codex", kind: "id", value: "thread", selection: "first" };
  pane = { agent: "codex", argv: ["codex"], session };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const chosen = { threadId: "thread", selection: "first" };
  const over = Promise.resolve(true);
  const answers: CommandAnswer[] = [{ text: "State: idle" }, { over }, "unknown", { refused: "thread not found: thread" }, "changed", "unsent"];
  const taken: string[] = [];
  let uncertain = 0;
  const send = (text: string) => submit(undefined, undefined, text, () => { uncertain++; });
  using _status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  using _selected = spyOn(codex, "servedSelection").mockReturnValue(chosen);
  using _connection = spyOn(codex, "servedConnection").mockReturnValue({
    selection: () => chosen, confirmsSelection: async () => true,
    command: async (route: CodexCommand, mayWrite: () => boolean): Promise<CommandAnswer> => {
      if (!mayWrite()) return "unsent";
      taken.push(route.kind);
      return answers.shift() ?? "unknown";
    },
  } as unknown as codex.Connection);
  using evidence = spyOn(commandSends, "noteCommandEvidence");
  expect(await send("/status")).toBeUndefined();
  expect(evidence.mock.calls.at(-1)?.[2]).toMatchObject({ kind: "native", resultText: "State: idle" });
  // a bare /review has no bare form in the plain catalog: it still goes to the server, never to the TUI's picker
  expect(await send("/review")).toEqual({ over });
  await expect(send("/rename mine")).rejects.toMatchObject({ code: "timeout" });
  expect(uncertain).toBe(1);
  // Codex refused it: nothing ran, so it is neither typed nor left uncertain, and its reason is said
  const refused = await send("/review").catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: "agent_refused" });
  expect(String((refused as Error).message)).toContain("thread not found: thread");
  expect(uncertain).toBe(1);
  await expect(send("/goal clear")).rejects.toMatchObject({ code: "pending_target_changed" });
  expect(prompted()).toBe(false);
  await send("/rename mine");
  expect(prompted()).toBe(true);
  expect(taken).toEqual(["status", "review", "rename", "review", "goal", "rename"]);
});

it("holds an unpinned send once the pane no longer shows the thread its server named", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  using _status = spyOn(codex, "servedStatus").mockImplementation(() => {
    pane.session = { agent: "codex", source: "herdr:codex", kind: "id", value: "other" };
    return { threadId: "original", model: null, context: null };
  });
  await expect(submit()).rejects.toMatchObject({ code: "pending_target_changed" });
  expect(prompted()).toBe(false);
});

it.each(["disconnect", "return"])("refuses immediate Codex fallback after a peer %s", async change => {
  const session = { agent: "codex", source: "herdr:codex", kind: "id", value: "thread" };
  pane = { agent: "codex", argv: ["codex"], session };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  let selection: string | null = "first";
  using _status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  using _selected = spyOn(codex, "servedSelection").mockImplementation(() => selection ? { threadId: "thread", selection } : null);
  using turn = spyOn(codex, "servedTurn").mockImplementation(async () => {
    selection = change === "return" ? "resumed" : null;
    return "unsent";
  });
  await expect(submit()).rejects.toMatchObject({ code: "pending_target_changed" });
  expect(turn).toHaveBeenCalledTimes(1);
  expect(prompted()).toBe(false);
});

it("never pastes a selected turn that Codex refused or did not acknowledge", async () => {
  const session = { agent: "codex", source: "ovis:codex", kind: "id", value: "thread", selection: "first" };
  pane = { agent: "codex", argv: ["codex"], session };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const target = sessionBinding({ pane_id: "w:p1", terminal_id: "t1", agent: "codex", agent_session: session }, "runtime")!;
  using _status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  using _selected = spyOn(codex, "servedSelection").mockReturnValue({ threadId: "thread", selection: "first" });
  using turn = spyOn(codex, "servedTurn").mockResolvedValueOnce("unsent")
    .mockImplementationOnce(async (_pane, _thread, _text, _id, mayWrite) => mayWrite() ? "unknown" : "unsent");
  await expect(submit(target, () => "runtime")).rejects.toMatchObject({ code: "session_target_unsupported" });
  await expect(submit(target, () => "runtime")).rejects.toMatchObject({ code: "submit_changed" });
  expect(turn).toHaveBeenCalledTimes(2);
  expect(prompted()).toBe(false);
});

async function refused(): Promise<HerdrError> {
  const error = await submit().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(HerdrError);
  return error as HerdrError;
}

it.each([
  ["pi", ["pi"], "pi/draft-typed-119.ansi"],
  ["codex", ["codex"], "codex-0.167.0/composer-ultra-draft-100.ansi"],
  ["codex", ["codex"], "codex/mention-closed-120.ansi"],
  ...["qwen", "cline", "dsh-tui", "letta", "maki", "kilo", "opencode", "omp"].map((agent): [string, string[], string] => [agent, [agent], `${agent}/draft-typed-119.ansi`]),
  ["opencode", ["opencode"], "opencode/draft-session-typed-119.ansi"],
  ["opencode", ["opencode"], "opencode/draft-session-typed-120.ansi"],
  ["omp", ["omp"], "omp/draft-lines-119.ansi"],
  ["omp", ["omp"], "omp/draft-slash-119.ansi"],
])("refuses an immediate send to %s over text typed in its input box (%s), typing nothing", async (agent, argv, screen) => {
  pane = { agent, argv };
  screens.visible = recorded(screen);
  expect((await refused()).code).toBe("input_draft");
  expect(prompted()).toBeFalse();
});

it.each([
  ["pi", ["pi"], "pi/draft-empty-119.ansi"],
  // pi's autocomplete pushes its box up past the footer: the box is not made out, so the send goes as before
  ["pi", ["pi"], "pi/draft-slash-119.ansi"],
  ["codex", ["codex"], "codex-0.167.0/composer-ultra-empty-100.ansi"],
  ...["qwen", "cline", "dsh-tui", "letta", "maki", "kilo", "opencode", "omp"].map((agent): [string, string[], string] => [agent, [agent], `${agent}/draft-empty-119.ansi`]),
  ["opencode", ["opencode"], "opencode/draft-session-empty-119.ansi"],
  // omp 18.8.7's framed editor was recorded only empty: its box reports no typed cells, so it is sent to as before
  ["omp", ["omp"], "omp/settings-idle-119.ansi"],
  ["an-unrecorded-agent", ["an-unrecorded-agent"], "pi/draft-typed-119.ansi"],
])("sends to %s when its box shows no typed text (%s)", async (agent, argv, screen) => {
  pane = { agent, argv };
  screens.visible = recorded(screen);
  await submit();
  expect(prompted()).toBeTrue();
  if (agent === "an-unrecorded-agent") expect(calls.some((call) => call.method === "pane.read" && call.params["source"] === "visible")).toBeFalse();
});

it("judges Codex's own screens and its composer on the same last read: a dialog that opens after the first read is refused", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  screens.visible = recorded("codex-0.167.0/composer-ultra-empty-100.ansi");
  const effort = readFileSync(join(FIXTURES, "codex-0.167.0/model-effort-40.txt"), "utf8");
  next = { visible: effort, live: effort };
  expect((await refused()).code).toBe("agent_blocked");
  expect(prompted()).toBeFalse();
});

it("sends to Codex's side chat only what was written in it, and to the main one only what was written there", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  const layouts = readFileSync(join(import.meta.dir, "../fixtures/codex-side-chat-layouts-0.179.0.txt"), "utf8").split(/^## /m);
  const layout = (name: string) => layouts.find((section) => section.startsWith(`${name}\n`))!.slice(name.length + 1).trimEnd();
  const inFront = { side: ["herdr-core, 90 columns: side", "herdr-core, 160 columns: side at work"].map(layout), main: [layout("herdr-core, 90 columns: main")] };
  try {
    for (const shown of ["main", "side"] as const) for (const front of ["main", "side"] as const) for (const screen of inFront[front]) {
      noteCodexChat("w:p1", "t1", shown);
      screens = { visible: screen }; calls = [];
      if (shown === front) { await submit(); expect(prompted()).toBeTrue(); }
      else { expect(await refused()).toMatchObject({ code: "pending_target_changed", check: "codex-other-chat-in-front" }); expect(prompted()).toBeFalse(); }
    }
    // Chat showed neither, or another terminal's: sent to the one in front, as before
    for (const note of [() => noteCodexChat("w:p1", "t1", null), () => noteCodexChat("w:p1", "t0", "main")]) {
      note(); calls = []; screens = { visible: inFront.side[0]! };
      await submit();
      expect(prompted()).toBeTrue();
    }
  } finally { noteCodexChat("w:p1", "t1", null); }
});

it("keeps the Codex chat a message came from, though Chat goes over to the other one while the send waits", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  const layouts = readFileSync(join(import.meta.dir, "../fixtures/codex-side-chat-layouts-0.179.0.txt"), "utf8").split(/^## /m), name = "herdr-core, 90 columns: side";
  screens.visible = layouts.find((section) => section.startsWith(`${name}\n`))!.slice(name.length + 1).trimEnd();
  noteCodexChat("w:p1", "t1", "main");
  try {
    const sent = createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map([["w:p1", Date.now()]]), attachments: new Map(), terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 50, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
    })("w:p1", "for main", "for main", Date.now(), false);
    noteCodexChat("w:p1", "t1", "side");
    await expect(sent).rejects.toMatchObject({ code: "pending_target_changed", check: "codex-other-chat-in-front" });
    expect(prompted()).toBeFalse();
  } finally { noteCodexChat("w:p1", "t1", null); }
});

it("does not send to a side chat of a narrow pane though the read has a row more above it", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  const layouts = readFileSync(join(import.meta.dir, "../fixtures/codex-side-chat-layouts-0.179.0.txt"), "utf8").split(/^## /m), name = "herdr-core, 50 columns: side";
  screens.visible = `a row above\n${layouts.find((section) => section.startsWith(`${name}\n`))!.slice(name.length + 1).trimEnd()}`;
  noteCodexChat("w:p1", "t1", "main");
  try {
    expect(await refused()).toMatchObject({ code: "pending_target_changed" });
    expect(prompted()).toBeFalse();
  } finally { noteCodexChat("w:p1", "t1", null); }
});

it("takes no colours from a viewport that is not the live screen: a draft shown there, over an empty live composer, is no draft", async () => {
  pane = { agent: "codex", argv: ["codex"] };
  screens.visible = recorded("codex-0.167.0/composer-ultra-draft-100.ansi");
  screens.live = readFileSync(join(FIXTURES, "codex-0.167.0/composer-empty-100.txt"), "utf8");
  await submit();
  expect(prompted()).toBeTrue();
  expect(new Set(calls.filter((call) => call.method === "pane.read").map((call) => call.params["source"]))).toEqual(new Set(["visible", "detection"]));
});

it("reads again when text is typed between the viewport's read and the live one, and refuses over it", async () => {
  pane = { agent: "pi", argv: ["pi"] };
  screens.visible = recorded("pi/draft-empty-119.ansi");
  const typedScreen = recorded("pi/draft-typed-119.ansi");
  next = { visible: typedScreen };
  expect((await refused()).code).toBe("input_draft");
  expect(prompted()).toBeFalse();
});

it("takes the viewport for the live screen when the live read only holds a row more above it", async () => {
  pane = { agent: "qwen", argv: ["qwen"] };
  screens.visible = recorded("qwen/draft-typed-119.ansi");
  screens.live = `a row above the viewport\n${stripVTControlCharacters(screens.visible)}`;
  expect((await refused()).code).toBe("input_draft");
  expect(prompted()).toBeFalse();
});

it("takes nothing from a read without colour, where a placeholder looks typed", async () => {
  pane = { agent: "pi", argv: ["pi"] };
  screens.visible = stripVTControlCharacters(recorded("pi/draft-typed-119.ansi"));
  await submit();
  expect(prompted()).toBeTrue();
});

it.each(["no colour", "repainting output", "other theme", "scrolled viewport"])(
  "refuses to append Chat to OpenCode's live draft with %s", async mode => {
    pane = { agent: "opencode", argv: ["opencode"] };
    const typed = recorded("opencode/draft-session-typed-119.ansi");
    const plain = stripVTControlCharacters(typed);
    if (mode === "no colour") screens = { visible: plain };
    if (mode === "repainting output") screens = { visible: "previous\n" + typed, live: "current\n" + plain };
    if (mode === "other theme") screens = { visible: typed.replaceAll("38;2;255;255;255m", "38;5;15m") };
    if (mode === "scrolled viewport") screens = { visible: recorded("opencode/draft-session-empty-119.ansi"), live: plain };
    expect((await refused()).code).toBe("input_draft");
    expect(prompted()).toBeFalse();
  });

it.each(["narrow", "wide"])("does not mistake OpenCode's %s home hint for a draft", async width => {
  pane = { agent: "opencode", argv: ["opencode"] };
  screens.visible = readFileSync(join(import.meta.dir, "../fixtures/opencode-home-2.2.2-" + width + ".txt"), "utf8");
  await submit();
  expect(prompted()).toBeTrue();
});

it("ignores a previous OpenCode draft when the live editor is empty", async () => {
  pane = { agent: "opencode", argv: ["opencode"] };
  screens = { visible: recorded("opencode/draft-session-typed-119.ansi"), live: stripVTControlCharacters(recorded("opencode/draft-session-empty-119.ansi")) };
  await submit();
  expect(prompted()).toBeTrue();
});

it("does not type the first piece of an OpenCode skill over a live terminal draft", async () => {
  pane = { agent: "opencode", argv: ["opencode"] };
  screens.visible = stripVTControlCharacters(recorded("opencode/draft-session-typed-119.ansi"));
  const skills = spyOn(openCode, "openCodeSkillsToType").mockResolvedValue({ sent: { agent: "opencode" } as never, skills: ["review"] });
  try {
    await expect(submit(undefined, undefined, "@review this")).rejects.toMatchObject({ code: "input_draft" });
    expect(skills).toHaveBeenCalledTimes(1);
    expect(calls.some(call => ["pane.send_text", "pane.send_keys", "agent.prompt"].includes(call.method))).toBeFalse();
  } finally { skills.mockRestore(); }
});

// pi-powerline-footer 0.22.0 draws a working pi's spinner in the editor's upper border, and it turns between the
// viewport's read and the live one (#4332)
const working = recorded("pi/powerline-working-typed-200.ansi");
const turned = (screen: string): string => stripVTControlCharacters(screen).replace("⠸", "⠴");

it("refuses a send to a working pi over text typed in its pi-powerline-footer box, though the spinner turned between the reads", async () => {
  pane = { agent: "pi", argv: ["pi"], status: "working" };
  screens = { visible: working, live: turned(working) };
  expect((await refused()).code).toBe("input_draft");
  expect(prompted()).toBeFalse();
});

it("sends to a working pi whose pi-powerline-footer box is empty, the spinner turning between the reads", async () => {
  pane = { agent: "pi", argv: ["pi"], status: "working" };
  const empty = working.replace(">\u001b[0m how\u001b[0m", ">\u001b[0m\u001b[0m");
  expect(empty).not.toBe(working);
  screens = { visible: empty, live: turned(empty) };
  await submit();
  expect(prompted()).toBeTrue();
});

it("sends to a working plain pi as before, though its stock box is misread under a rule of earlier output", async () => {
  // pi 1.5's own editor draws the turn's status in its upper border, not indented; with a full-width rule printed just
  // above it (the end of /hotkeys) and a theme that leaves `Working` in the terminal's colour, the stock reading takes
  // the rows between that rule and the editor's lower one for a typed draft. Its spinner turning keeps the reads apart.
  pane = { agent: "pi", argv: ["pi"], status: "working" };
  const rule = (cols: number): string => `\u001b[38;2;111;164;201m${"─".repeat(cols)}\u001b[0m`;
  const visible = [
    ...Array<string>(12).fill(""), " the last answer", rule(60),
    `\u001b[38;2;111;164;201m── ⠸\u001b[0m Working \u001b[38;2;111;164;201m${"─".repeat(47)}\u001b[0m`,
    "\u001b[7m \u001b[0m", rule(60), "\u001b[38;5;244m~/project (main)\u001b[0m", "\u001b[38;5;244m0.0%/200k  claude-opus\u001b[0m",
  ].join("\n");
  screens = { visible, live: turned(visible) };
  await submit();
  expect(prompted()).toBeTrue();
});
