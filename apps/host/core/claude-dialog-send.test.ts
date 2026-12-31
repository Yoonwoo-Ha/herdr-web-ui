import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { foregroundChoice, forgetAbsentClaudePanes, selectedPane } from "../agents/claude/claude-selection.ts";
import * as client from "../herdr/client.ts";
import { HerdrError } from "../herdr/client.ts";
import * as served from "../runtime/capabilities.ts";
import { inputController, inputLedger, ovisWriter, typingOf } from "../terminal/input-ledger.ts";
import { claudeDialogOpen, freeClaudeBox, InputDraftError } from "./claude-live-box.ts";
import { createSubmitText, WithheldEnterError } from "./composer.ts";
import { holdingCore, PAINTS } from "./holding-core.fake.ts";
import { attachedFacts, attachedQueue } from "./pending.fake.ts";
import recordedPastes from "../fixtures/claude-paste-rows.json";

/**
 * A Chat send to a Claude Code pane whose terminal shows a dialog no reader makes out, in its input box's place: herdr
 * still reports the agent idle. Claude's own PID record says what it waits on (2.1.330 writes `status` and
 * `waitingFor` there, as `claude agents --json` reads them).
 */
const linux = process.platform === "linux";
let root: string;
let store: string;
let listener: ReturnType<typeof Bun.listen>;
let socketBefore: string | undefined;
let calls: { method: string; params: Record<string, unknown> }[];
let screen: string;
let processInfoFails: boolean;
let argv: string[];
let claude: ReturnType<typeof Bun.spawn>;
/** What herdr names in front of the pane; the stand-in Claude by default */
let foreground: () => Record<string, unknown>[];
/** pane.get's scroll; herdr-core reports none */
let scroll: Record<string, number> | undefined;
/** pane.get's agent status */
let status: string;
/** Told of each herdr call as it comes */
let onCall: (call: { method: string; params: Record<string, unknown> }) => void;
const others: ReturnType<typeof Bun.spawn>[] = [];

/** The PID record Claude Code 2.1.330 keeps for its process, with what it says it waits on. */
function record(status: string, waitingFor?: string, pid = claude.pid, kind: Record<string, string> = { kind: "interactive" }, sessions = join(store, "sessions")): void {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const procStart = stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19];
  writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({
    pid, sessionId: "00000000-0000-4000-8000-000000000003", cwd: root, procStart, version: "2.1.330", ...kind,
    status, ...(waitingFor === undefined ? {} : { waitingFor }),
  }));
}

/** A process the test starts besides the stand-in Claude, ended after the test. */
function spawned(command: string[], options: Parameters<typeof Bun.spawn>[1] = {}): ReturnType<typeof Bun.spawn> {
  const child = Bun.spawn(command, { stdin: "ignore", ...options });
  others.push(child);
  return child;
}

/**
 * A stand-in Claude, once it runs: Bun.spawn returns before the child's exec, and until then its /proc environment and
 * working folder are the test's own, which name no CLAUDE_CONFIG_DIR (#5372). `cat` echoes a line only once it runs.
 */
async function running(options: { cwd?: string; env: Record<string, string | undefined> }): Promise<ReturnType<typeof Bun.spawn>> {
  const child = Bun.spawn(["cat"], { ...options, stdin: "pipe", stdout: "pipe" });
  await child.stdin.write("\n");
  await child.stdin.flush();
  await child.stdout.getReader().read();
  return child;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ovis-claude-dialog-"));
  store = join(root, "claude-config");
  mkdirSync(join(store, "sessions"), { recursive: true });
  // a background session's own Claude: its argv can name `attach` behind options, and it is no attach client
  claude = await running({ env: { ...process.env, CLAUDE_CONFIG_DIR: store, CLAUDE_CODE_SESSION_KIND: "bg" } });
  argv = ["/usr/bin/claude"];
  foreground = () => [{ pid: claude.pid, argv, cwd: root }];
  scroll = undefined;
  status = "idle";
  onCall = () => {};
  calls = [];
  processInfoFails = false;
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
        const request = JSON.parse(socket.data.buffer) as { id: string; method: string; params?: Record<string, unknown> };
        const call = { method: request.method, params: request.params ?? {} };
        calls.push(call);
        onCall(call);
        const id = String(request.params?.["pane_id"] ?? request.params?.["target"] ?? "");
        if (request.method === "pane.process_info" && processInfoFails) {
          socket.end(`${JSON.stringify({ id: request.id, error: { code: "internal_error", message: "timed out" } })}\n`);
          return;
        }
        const result = request.method === "pane.get"
          ? { pane: { pane_id: id, workspace_id: "w", tab_id: "w:t1", terminal_id: id, cwd: root, focused: false, revision: 0, agent: "claude", agent_status: status, ...(scroll === undefined ? {} : { scroll }) } }
          : request.method === "pane.process_info" ? { process_info: { pane_id: id, shell_pid: 1, foreground_processes: foreground() } }
          : request.method === "pane.read" ? { read: { text: screen } }
          : request.method === "pane.scroll_info" ? { scroll: { offset: 0, max: 0 } }
          : {};
        socket.end(`${JSON.stringify({ id: request.id, result })}\n`);
      },
    },
  });
});

afterEach(async () => {
  listener.stop(true);
  // Each fake server reuses w:p1 but has no status loop to retire its foreground selection.
  forgetAbsentClaudePanes([]);
  for (const child of [claude, ...others.splice(0)]) {
    child.kill();
    await child.exited;
  }
  if (socketBefore === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = socketBefore;
  rmSync(root, { recursive: true, force: true });
});

const submit = (currentLifetime?: () => string) => createSubmitText({
  ...(currentLifetime && { currentLifetime }),
  options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
  SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
});
const typed = () => calls.filter((call) => ["agent.prompt", "pane.send_text", "pane.send_keys"].includes(call.method));
/** `/add-dir`'s confirmation in the box's place: no rule, no `❯` input, and no hint a reader takes for a menu */
const DIALOG = ["● Reading the project", "", " Add /work/other to this session's folders?", "", "   1. Yes, for this session", "   2. No"].join("\n");
const RULE = "─".repeat(40);

// On a fresh 200-column hc pane, Claude Code 2.1.354's launch line is still visible.
// terminal.read joins the shell's soft wrap. The watch-only ANSI paint shows both rows.
it.skipIf(!linux).each(["fresh", "after /model", "space", "spaces", "wide", "short before wide", "edit", "short row", "extra row", "new runtime", "changing color", "changed color"])(
  "checks the first targeted Claude paste across a wrapped launch line (%s)", async mode => {
    using _capabilities = spyOn(served, "capabilities").mockReturnValue(served.HERDR_CORE);
    record("idle");
    const target = sessionBinding(await selectedPane("w:p1"), "runtime")!;
    const rule = "─".repeat(200);
    const first = "Read " + "x".repeat(180) + " and tell";
    const last = "me in one short message.";
    const text = first + " " + last;
    const edge = mode === "space" ? " " : mode === "spaces" ? "   " : "";
    const wide = mode === "wide" || mode === "short before wide";
    const split = wide ? (mode === "wide" ? 199 : 198) : mode === "short row" ? 199 : 200;
    const launch = "claude --settings ".padEnd(split - edge.length, "a") + edge + (wide ? "한글" : "") + "hooks/config.json";
    const header = [launch, " ▐▛███▛█   Claude Code v2.1.354", "▝▜██████▀  Opus 5.6 · API Usage Billing", "",
      ...(mode === "after /model" ? ["❯ /model opus", "  ⎿  Set model to Opus 5.6", ""] : [])];
    const box = (prompt: string) => [...header, rule, "❯\u00a0" + prompt, rule, "  Context ░░░░░░░░░░ 0%", "  ⏵⏵ auto mode on (shift+tab to cycle)"].join("\n");
    let live = box(""), runtime = "runtime", paints = 0;
    screen = live;
    onCall = call => {
      if (call.method === "pane.send_text") {
        live = box(first + "\n  " + (mode === "edit" ? "me other words" : last));
        if (mode === "new runtime") runtime = "another";
      }
      if (call.method !== "pane.read") return;
      screen = live;
      if (call.params["format"] !== "ansi") return;
      screen = live.slice(0, split).trimEnd() + "\n" + live.slice(split);
      if (mode === "extra row") screen = "older\n" + screen;
      // two reads that differ in colours alone prove nothing; once they agree again, the redraw is over
      if (mode === "changing color") screen = screen.replace(first, `\x1b[3${++paints % 8}m` + first + "\x1b[0m");
      if (mode === "changed color" && ++paints > 1) screen = screen.replace(first, "\x1b[2m" + first + "\x1b[0m");
    };
    const sending = submit(() => runtime)("w:p1", text, text, Date.now(), false, undefined,
      { agentOnly: true, delegated: true, expectedTarget: target });
    const accepted = ["fresh", "after /model", "space", "spaces", "wide", "changed color"].includes(mode);
    if (accepted) await sending;
    else await expect(sending).rejects.toMatchObject({ code: "submit_partial" });
    expect(typed().map(call => call.method)).toEqual(accepted ? ["pane.send_text", "pane.send_keys"] : ["pane.send_text"]);
    if (accepted) expect(typed()[1]?.params["keys"]).toEqual(["Enter"]);
  },
);

it.skipIf(!linux)("refuses a Chat send while Claude's PID record says it waits on a dialog drawn in its box's place, typing nothing", async () => {
  screen = DIALOG;
  for (const [waitingFor, named] of [["dialog open", "claude"], ["permission prompt", "claude"], ["input needed", "claude"], ["dialog open", "claude --model sonnet attach 7c5dcf5d"]] as const) {
    argv = named.split(" ");
    record("waiting", waitingFor);
    calls = [];
    await foregroundChoice("w:p1");
    const refused = await submit()("w:p1", "hello from chat", "hello from chat", Date.now()).catch((error: unknown) => error);
    expect(refused, waitingFor).toBeInstanceOf(HerdrError);
    expect((refused as HerdrError).code, waitingFor).toBe("agent_blocked");
    expect(typed(), waitingFor).toEqual([]);
  }
});

it.skipIf(!linux)("knows of the dialog before a send is tried, by the same record and box, and of none it cannot prove", async () => {
  screen = DIALOG;
  record("waiting", "dialog open");
  expect(await claudeDialogOpen("w:p1")).toBe(true);
  record("idle");
  expect(await claudeDialogOpen("w:p1")).toBe(false);
  // the box is back before Claude wrote its record again
  record("waiting", "dialog open");
  screen = [RULE, "❯ ", RULE].join("\n");
  expect(await claudeDialogOpen("w:p1")).toBe(false);
  const unread = spyOn(client, "paneRead").mockRejectedValue(new Error("no answer"));
  try { expect(await claudeDialogOpen("w:p1")).toBe(false); } finally { unread.mockRestore(); }
  expect(typed()).toEqual([]);
});

const refusedTyping = async (): Promise<void> => {
  calls = [];
  await foregroundChoice("w:p1");
  const refused = await submit()("w:p1", "hello from chat", "hello from chat", Date.now()).catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(HerdrError);
  expect((refused as HerdrError).code).toBe("agent_blocked");
  expect(typed()).toEqual([]);
};
const sends = async (text = "hello from chat"): Promise<void> => {
  await foregroundChoice("w:p1");
  calls = [];
  const told = onCall;
  onCall = call => {
    told(call);
    if (call.method === "pane.send_text") screen = [RULE, `❯ ${text}`, RULE].join("\n");
  };
  await submit()("w:p1", text, text, Date.now());
  onCall = told;
  expect(typed().map(call => call.method)).toEqual(["pane.send_text", "pane.send_keys"]);
  expect(typed()[0]?.params["text"]).toBe(`\u001b[200~${text}\u001b[201~`);
  expect(typed()[1]?.params["keys"]).toEqual(["Enter"]);
};

it.skipIf(!linux)("reads the record when the only box is above the live screen, where herdr's detection read of a short pane reaches into the history (#4846)", async () => {
  record("waiting", "dialog open");
  const box = ["● Earlier answer", "", RULE, "❯ ", RULE, "  ? for shortcuts"];
  // a 7-row pane: the dialog's rows are the live screen, the box above them an older frame
  scroll = { offset_from_bottom: 0, max_offset_from_bottom: 30, viewport_rows: 7 };
  screen = [...box, DIALOG].join("\n");
  await refusedTyping();
  // blank rows under a short dialog are live rows too: the box above them is still an older one
  screen = [...box, "  Select model", "  1. Default", "", "", "", ""].join("\n");
  await refusedTyping();
  // the box at the live bottom is typed into, whatever the record says
  screen = ["● Reading the project", ...box].join("\n");
  await sends();
});

it.skipIf(!linux)("reads the record of the Claude a herdr-core launcher runs below the process in front (#4846)", async () => {
  const serving = spyOn(served, "capabilities").mockReturnValue(served.HERDR_CORE);
  let stdin: import("bun").FileSink | undefined;
  try {
    // herdr-core names only the job's first process: here a launcher, with Claude its child in the same job
    // `$!` is out before the child's exec, while it is still a copy of bash: only the running `claude` echoes a line
    const launcher = spawned(["bash", "-c", "(exec -a claude cat) <&0 & echo $!; wait"], { env: { ...process.env, CLAUDE_CONFIG_DIR: store }, stdin: "pipe", stdout: "pipe" });
    const said = (launcher.stdout as ReadableStream<Uint8Array>).getReader();
    const child = Number(new TextDecoder().decode((await said.read()).value).trim());
    stdin = launcher.stdin as import("bun").FileSink;
    await stdin.write("\n");
    await stdin.flush();
    await said.read();
    foreground = () => [{ pid: launcher.pid, name: "bun", argv: ["bun", "launch.ts"], cwd: root }];
    screen = DIALOG;
    record("waiting", "dialog open", child);
    await refusedTyping();
    record("idle", undefined, child);
    await sends();
  } finally {
    // the launcher's end leaves its child running until its input ends
    await stdin?.end();
    serving.mockRestore();
  }
});

it.skipIf(!linux)("reads the record of the background worker a `claude attach` client shows, which names the job it runs (#4846)", async () => {
  // Claude Code 2.1.330 writes a background session's record with `kind: "bg"` and the `jobId` of its job; an attach client keeps none
  const worker = spawned(["sleep", "30"]);
  argv = ["claude", "attach", "7c5dcf5d"];
  mkdirSync(join(store, "jobs", "7c5dcf5d"), { recursive: true });
  writeFileSync(join(store, "jobs", "7c5dcf5d", "state.json"), JSON.stringify({ sessionId: crypto.randomUUID() }));
  screen = DIALOG;
  record("waiting", "dialog open", worker.pid, { kind: "bg", jobId: "7c5dcf5d" });
  await refusedTyping();
  record("idle", undefined, worker.pid, { kind: "bg", jobId: "7c5dcf5d" });
  await sends();
  screen = DIALOG;
  // another job's worker says nothing of this one
  record("waiting", "dialog open", worker.pid, { kind: "bg", jobId: "0a1b2c3d" });
  await sends();
});

it.skipIf(!linux)("reads the record in a relative CLAUDE_CONFIG_DIR, which Claude resolves from its working folder (#4846)", async () => {
  const relative = await running({ cwd: root, env: { ...process.env, CLAUDE_CONFIG_DIR: "claude-config" } });
  others.push(relative);
  foreground = () => [{ pid: relative.pid, argv: ["claude"], cwd: root }];
  screen = DIALOG;
  record("waiting", "dialog open", relative.pid);
  await refusedTyping();
});

it.skipIf(!linux)("types a queued message refused for a dialog once the dialog has closed, with herdr reporting Claude at rest throughout (#4846)", async () => {
  const pane = { pane_id: "w:p1", terminal_id: "w:p1", workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: "working", cwd: root, focused: false, revision: 0 } as HerdrPane;
  const frames: ServerMessage[] = [];
  const { owner, delivery, settled: settle } = attachedQueue(() => pane, (frame) => frames.push(frame), {
    paneId: "w:p1", options: { submitDelayMs: 0, claudeDialogPollMs: 300 }, submitText: submit(), deadline: 20_000,
  });
  record("working");
  await foregroundChoice("w:p1");
  // queued behind Claude's turn
  status = "working";
  screen = ["● Working", "", RULE, "❯ ", RULE].join("\n");
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "w:p1", text: "hello from chat", payload: "hello from chat", delivery: "queue" });
  await settle();
  const queued = frames.find((frame) => frame.type === "submit-result") as Extract<ServerMessage, { type: "submit-result" }>;
  const item = delivery.pending.get(owner, "w:p1", queued.pending!.id)!;
  // the turn ends with a dialog open in the box's place: the drain is refused and nothing is typed
  screen = DIALOG;
  record("waiting", "dialog open");
  status = pane.agent_status = "idle";
  calls = [];
  delivery.pending.status("w:p1", "idle");
  delivery.drainPending("w:p1");
  await settle();
  expect(typed()).toEqual([]);
  expect(item.message.state).toBe("queued");
  // a status event while the dialog is still open (herdr's done turning idle as the pane is focused) drains the
  // queue again, and it is refused again: the record is still read after that
  delivery.pending.status("w:p1", "idle");
  delivery.drainPending("w:p1");
  await settle();
  expect(typed()).toEqual([]);
  expect(item.message.state).toBe("queued");
  // a record that names no dialog (as one that cannot be read does) while the dialog is still on screen is no proof:
  // over the next two reads of the screen nothing is typed
  record("idle");
  let reads = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const twoReads = new Promise<void>((resolve) => { onCall = (call) => { if (call.method === "pane.read" && ++reads === 2) resolve(); }; });
  await Promise.race([twoReads, new Promise<void>((resolve) => { timer = setTimeout(resolve, 3_000); })]);
  clearTimeout(timer);
  expect(reads).toBeGreaterThanOrEqual(2);
  await settle();
  expect(typed()).toEqual([]);
  // the dialog closes; herdr tells nothing, as it read Claude at rest all along
  const prompted = new Promise<void>((resolve) => { onCall = (call) => {
    if (call.method !== "pane.send_text" || !String(call.params["text"]).includes("hello from chat")) return;
    screen = ["● Done", "", RULE, "❯ hello from chat", RULE, "  ? for shortcuts"].join("\n");
    resolve();
  }; });
  screen = ["● Done", "", RULE, "❯ ", RULE, "  ? for shortcuts"].join("\n");
  const outcome = await Promise.race([prompted.then(() => "typed"), new Promise<string>((resolve) => { timer = setTimeout(() => resolve("not typed"), 3_000); })]);
  clearTimeout(timer);
  expect(outcome).toBe("typed");
  await settle();
});

it.skipIf(!linux)("keeps Chat in the terminal when the foreground cannot be read", async () => {
  screen = DIALOG;
  record("waiting", "dialog open");
  await foregroundChoice("w:p1");
  processInfoFails = true;
  await expect(submit()("w:p1", "hello from chat", "hello from chat", Date.now())).rejects.toMatchObject({ code: "pending_target_changed", check: "claude-selection-changed" });
  expect(typed()).toEqual([]);
});

it.skipIf(!linux)("sends once the record says Claude rests, and over a box the screen shows whatever the record says", async () => {
  screen = DIALOG;
  record("idle");
  await sends("hello from chat");
  // a record that has not caught up yet with a dialog closed: the box drawn again is what is typed into
  screen = ["● Done", "", RULE, "❯ ", RULE, "  ? for shortcuts"].join("\n");
  record("waiting", "dialog open");
  calls = [];
  await sends("again from chat");
});

it.skipIf(!linux)("withholds immediate Enter when /resume switches the foreground during paste", async () => {
  screen = ["● Done", "", RULE, "❯ ", RULE, "  ? for shortcuts"].join("\n");
  record("idle");
  await foregroundChoice("w:p1");
  onCall = call => {
    if (call.method === "pane.send_text") record("idle", undefined, claude.pid, { kind: "interactive", sessionId: crypto.randomUUID() });
  };
  await expect(submit()("w:p1", "hello", "hello", Date.now())).rejects.toMatchObject({ code: "submit_partial", check: "claude-enter-target" });
  expect(typed().map(call => call.method)).toEqual(["pane.send_text"]);
});

it.skipIf(!linux).each(["at submit", "at paste"])("withholds both writes when a verified Claude is not ready %s", async timing => {
  record("idle");
  await foregroundChoice("w:p1");
  screen = "";
  if (timing === "at submit") status = "unknown";
  else onCall = call => { if (call.method === "pane.read") status = "unknown"; };
  await expect(submit()("w:p1", "/help", "/help", Date.now(), false, undefined, { agentOnly: true }))
    .rejects.toMatchObject({ code: "agent_not_ready" });
  expect(typed()).toEqual([]);
  onCall = () => {};
  status = "idle";
  screen = [RULE, "❯ ", RULE].join("\n");
  await sends("/help");
});

it.skipIf(!linux)("requires the live Claude box when hc has no status for a verified session", async () => {
  const serving = spyOn(served, "capabilities").mockReturnValue(served.HERDR_CORE);
  try {
    record("idle");
    await foregroundChoice("w:p1");
    status = "unknown";
    screen = "Starting Claude";
    await expect(submit()("w:p1", "/help", "/help", Date.now())).rejects.toMatchObject({ code: "agent_not_ready" });
    expect(typed()).toEqual([]);
    screen = [RULE, "❯ ", RULE].join("\n");
    let readBox = false;
    onCall = call => {
      if (call.method === "pane.read") readBox = true;
      if (readBox && call.method === "pane.get") screen = "Starting Claude";
    };
    await expect(submit()("w:p1", "/help", "/help", Date.now())).rejects.toMatchObject({ code: "agent_not_ready" });
    expect(typed()).toEqual([]);
    onCall = () => {};
    screen = [RULE, "❯ ", RULE].join("\n");
    await sends("/help");
  } finally { serving.mockRestore(); }
});

it.skipIf(!linux)("refuses an immediate Enter when someone replaces the paste", async () => {
  screen = [RULE, "❯ ", RULE].join("\n");
  record("idle");
  await foregroundChoice("w:p1");
  onCall = call => {
    if (call.method === "pane.send_text") screen = [RULE, "❯ someone else's message", RULE].join("\n");
  };
  await expect(submit()("w:p1", "hello", "hello", Date.now())).rejects.toMatchObject({ code: "submit_partial", check: "claude-enter-redrawing" });
  expect(typed().map(call => call.method)).toEqual(["pane.send_text"]);
});

it.skipIf(!linux).each(["first", "second", "space", "blank", "stable"])("checks the restored draft at each Escape (%s)", async when => {
  screen = [RULE, "❯ previous", RULE].join("\n");
  record("idle");
  await foregroundChoice("w:p1");
  let escapes = 0, replaced = false;
  onCall = call => {
    if (call.method === "pane.process_info" && (when === "first" || (when !== "stable" && escapes === 1))) {
      replaced = true;
      screen = when === "space" || when === "blank" ? [RULE, "❯ previous" + (when === "space" ? " " : "\n"), RULE].join("\n")
        : [RULE, " Bash command", "   touch later", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel"].join("\n");
    }
    if (call.method === "pane.send_keys" && ++escapes === 2) screen = [RULE, "❯ ", RULE].join("\n");
  };
  const clear = freeClaudeBox(ovisWriter("composer"), "w:p1", false, () => {}, Date.now() + 10_000, false, "previous");
  const failed = await clear.then(() => null, (error: unknown) => error);
  expect(replaced).toBe(when !== "stable");
  expect(escapes).toBe(when === "stable" ? 2 : when === "first" ? 0 : 1);
  if (when === "stable") expect(failed).toBeNull();
  else expect(failed).toMatchObject({ code: when === "first" || when === "second" ? "agent_blocked" : "input_draft" });
});

const box = (text: string) => [RULE, `❯ ${text}`, RULE].join("\n");
/** Whether a send said that something may have reached the terminal: the same command key is then not tried again */
let uncertain = false;
const afterWriteFailure = () => { uncertain = true; };
/** The three ways Ovis empties Claude's box: the text it was asked to take out, and what is asked for with that text there */
const CLEARS = {
  "the copy of a cancelled message": { text: "previous", ask: async () => () => freeClaudeBox(ovisWriter("composer"), "w:p1", false, () => {}, Date.now() + 30_000, false, "previous") },
  "a paste taken back": { text: "hello", ask: async () => {
    const again = await withheldPaste("hello", "❯ hello extra");
    return () => submit()("w:p1", "hello", "hello", Date.now(), false, undefined, { ...again("take_back"), afterWriteFailure });
  } },
  "a draft for Clear it and send": { text: "a draft", ask: async () => {
    screen = box("a draft");
    const refused = await submit()("w:p1", "chat", "chat", Date.now()).then(() => null, error => error);
    if (!(refused instanceof InputDraftError) || !refused.identity) throw new Error("Expected InputDraftError");
    const confirmation = { draft: refused.draft, identity: refused.identity, box: refused.box };
    return () => submit()("w:p1", "chat", "chat", Date.now(), false, undefined, { clearDraft: "a draft", confirmation, afterWriteFailure });
  } },
} as const;
const ESC = { [PAINTS.kitty]: "\x1b[27u", [PAINTS.legacy]: "\x1b" };
const CTRL_K_U = { [PAINTS.kitty]: "\x1b[107;5u\x1b[117;5u", [PAINTS.legacy]: "\x0b\x15" };
/** What the person has done by the time herdr-core presses a key it holds */
const MEANWHILE = {
  "cleared the box": () => box(""), "typed on": (text: string) => box(`${text}, and more`),
  "opened a dialog": () => [RULE, " Bash command", "   touch later", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel"].join("\n"),
};
/** What each way says when the last look refuses its key. A box that is empty needs no clearing: the message goes on. */
const REFUSED = {
  "the copy of a cancelled message": { "cleared the box": null, "typed on": { code: "input_draft", draft: "previous, and more" }, "opened a dialog": { code: "agent_blocked" } },
  "a paste taken back": { "cleared the box": { code: "input_changed" }, "typed on": { code: "input_changed" }, "opened a dialog": { code: "agent_blocked" } },
  "a draft for Clear it and send": { "cleared the box": null, "typed on": { code: "input_draft", draft: "a draft, and more" }, "opened a dialog": { code: "agent_blocked" } },
};

for (const [what, { text, ask }] of Object.entries(CLEARS) as [keyof typeof CLEARS, typeof CLEARS[keyof typeof CLEARS]][]) {
  const chords = text === "a draft";
  /** Asks for it with `text` in the box. `press` is told of each key, and empties the box as Claude does. */
  const asked = async () => {
    record("idle");
    await foregroundChoice("w:p1");
    const clear = await ask();
    screen = box(text);
    calls.length = 0;
    uncertain = false;
    let presses = 0;
    return { clear, press: () => { if (chords || ++presses === 2) screen = box(""); } };
  };
  const told = (failed: unknown, meanwhile: keyof typeof MEANWHILE) => {
    const refusal = REFUSED[what][meanwhile];
    if (refusal === null) expect(failed).toBeNull();
    else expect(failed).toMatchObject(refusal);
    expect(uncertain).toBe(false);
  };
  const onCore = async (options: Parameters<typeof holdingCore>[1]) => {
    const { clear, press } = await asked();
    const pressed: string[] = [];
    let typed = 0;
    using _core = holdingCore(join(root, "core"), { ...options, herdr: join(root, "herdr.sock"),
      pasted: () => { screen = box("chat"); },
      typed: () => { typed++; },
      reached: key => {
        if (key === JSON.stringify("\r")) { screen = box(""); return; }
        pressed.push(`${key} on ${screen === box(text) ? "the box it was checked for" : "another screen"}`);
        press();
      } });
    const failed = await clear().then(() => null, (error: unknown) => error);
    return { failed, pressed, typed };
  };

  it.skipIf(!linux).each([["cleared the box", PAINTS.kitty], ["typed on", PAINTS.legacy], ["opened a dialog", PAINTS.kitty]] as const)(
    `takes ${what} out of the box on herdr-core before anyone has %s there, however lately someone typed`, async (meanwhile, paint) => {
      // a key sent by name waits until nobody has typed for 3 s, and by then the screen is another
      const { failed, pressed, typed } = await onCore({ paint, held: () => { screen = MEANWHILE[meanwhile](text); } });
      const keys = chords ? [CTRL_K_U[paint]!] : [ESC[paint]!, ESC[paint]!];
      expect({ failed, pressed }).toEqual({ failed: null, pressed: keys.map(key => `${JSON.stringify(key)} on the box it was checked for`) });
      // Ctrl+U as the person's own: after an automatic one hc still believes in the draft, and holds a command for it. Esc
      // as automatic: it ends no draft for hc, and typed it would hold a command right after it for 3 s
      expect(typed).toBe(chords ? pressed.length + 1 : 0);
    });

  it.skipIf(!linux).each(Object.keys(MEANWHILE) as (keyof typeof MEANWHILE)[])(
    `presses no key for ${what} on herdr-core once someone has %s right before it goes`, async meanwhile => {
      let changed = false;
      const { failed, pressed } = await onCore({ painted: () => { if (!changed) screen = MEANWHILE[meanwhile](text); changed = true; } });
      expect(pressed).toEqual([]);
      told(failed, meanwhile);
    });

  if (!chords) it.skipIf(!linux).each(Object.keys(MEANWHILE) as (keyof typeof MEANWHILE)[])(
    `presses no second Esc for ${what} on herdr-core once someone has %s after the first`, async meanwhile => {
      let attaches = 0;
      const { failed, pressed } = await onCore({ painted: () => { if (++attaches === 2) screen = MEANWHILE[meanwhile](text); } });
      expect(pressed).toHaveLength(1);
      told(failed, meanwhile);
    });

  it.skipIf(!linux).each(Object.keys(MEANWHILE) as (keyof typeof MEANWHILE)[])(
    `has herdr press no key for ${what} once someone has %s at the last look, and says so`, async meanwhile => {
      const { clear } = await asked();
      const send = client.paneSendKeys;
      let changed = false;
      const sending = spyOn(client, "paneSendKeys").mockImplementation((...key) => { if (!changed) screen = MEANWHILE[meanwhile](text); changed = true; return send(...key); });
      onCall = call => { if (call.method === "pane.send_text") screen = box("chat"); };
      try {
        const failed = await clear().then(() => null, (error: unknown) => error);
        // Clear it and send has a message of its own, which goes into the emptied box
        expect(typed().map(call => call.params["keys"] ?? call.params["text"])).toEqual(chords && failed === null ? ["\u001b[200~chat\u001b[201~", ["Enter"]] : []);
        told(failed, meanwhile);
      } finally { sending.mockRestore(); }
    });

  it.skipIf(!linux)(`says that the conversation changed when it did right before the keys for ${what}`, async () => {
    const { clear } = await asked();
    const send = client.paneSendKeys;
    const sending = spyOn(client, "paneSendKeys").mockImplementation((...key) => {
      record("idle", undefined, claude.pid, { kind: "interactive", sessionId: crypto.randomUUID() });
      return send(...key);
    });
    try {
      await expect(clear()).rejects.toMatchObject({ code: "pending_target_changed" });
      expect(typed()).toEqual([]);
      expect(uncertain).toBe(false);
    } finally { sending.mockRestore(); }
  });

  if (!chords) it.skipIf(!linux)(`keeps the error of a lost connection for ${what}: that Esc may have gone`, async () => {
    const { clear } = await asked();
    const sending = spyOn(client, "paneSendKeys").mockRejectedValue(new HerdrError("closed", "herdr closed the connection"));
    try { await expect(clear()).rejects.toMatchObject({ code: "closed" }); } finally { sending.mockRestore(); }
  });

  it.skipIf(!linux)(`has herdr press the keys for ${what} by name, as before`, async () => {
    const { clear, press } = await asked();
    onCall = call => {
      if (call.method === "pane.send_text") screen = box("chat");
      if (call.method === "pane.send_keys") press();
    };
    await clear();
    expect(typed().filter(call => call.method === "pane.send_keys").map(call => call.params))
      .toEqual((chords ? [["ctrl+k", "ctrl+u"], ["Enter"]] : [["esc"], ["esc"]]).map(keys => ({ pane_id: "w:p1", keys })));
  });
}

it.skipIf(!linux).each([
  ["the sender's own check refuses the key", { code: "pending_target_changed", message: "another agent" }, false],
  ["the key may have gone", { code: "submit_partial" }, true],
] as const)("answers Clear it and send for what happened when %s", async (_, answer, gone) => {
  record("idle");
  await foregroundChoice("w:p1");
  screen = box("a draft");
  uncertain = false;
  const refused = await submit()("w:p1", "chat", "chat", Date.now()).then(() => null, error => error);
  const confirmation = { draft: refused.draft, identity: refused.identity, box: refused.box };
  const writer = { ...ovisWriter("composer"), targetGuard: {
    confirm: async () => gone, stillCurrent: () => true, refusal: () => gone ? undefined : new HerdrError("pending_target_changed", "another agent"),
  } };
  onCall = call => { if (call.method === "pane.send_keys") listener.stop(true); };
  await expect(submit()("w:p1", "chat", "chat", Date.now(), false, undefined, { clearDraft: "a draft", confirmation, writer, afterWriteFailure }))
    .rejects.toMatchObject(answer);
  expect(uncertain).toBe(gone);
});

it.skipIf(!linux).each([
  ["pane_not_found", true, false], ["agent_blocked", true, false],
  // the keys may have gone
  ["closed", false, true], ["connect_failed", false, true], ["connect_failed", true, true],
] as const)("answers Clear it and send for what happened when the runtime let the keys go and then says %s (from its reply: %s)", async (code, fromReply, gone) => {
  record("idle");
  await foregroundChoice("w:p1");
  screen = box("a draft");
  uncertain = false;
  const refused = await submit()("w:p1", "chat", "chat", Date.now()).then(() => null, error => error);
  const confirmation = { draft: refused.draft, identity: refused.identity, box: refused.box };
  let asked = 0;
  // herdr-core asks the sender before it looks the terminal up
  using _keys = spyOn(client, "paneSendKeys").mockImplementation(async (_pane, _keys, _socket, guard, confirm) => {
    if ((confirm && !await confirm()) || (guard && !guard())) throw new HerdrError("cancelled", "the write was called off");
    asked++;
    throw new HerdrError(code, "what the runtime says", fromReply);
  });
  await expect(submit()("w:p1", "chat", "chat", Date.now(), false, undefined, { clearDraft: "a draft", confirmation, afterWriteFailure }))
    .rejects.toMatchObject({ code: gone ? "submit_partial" : code });
  expect([asked, uncertain]).toEqual([1, gone]);
});

/** Clear it and send (`text`) of "a draft", which leaves the box right before the clearing keys. `left` is told then. */
async function clearedMeanwhile(text: string, left: () => void = () => {}): Promise<unknown> {
  record("idle");
  await foregroundChoice("w:p1");
  screen = box("a draft");
  uncertain = false;
  const refused = await submit()("w:p1", text, text, Date.now()).then(() => null, error => error);
  const confirmation = { draft: refused.draft, identity: refused.identity, box: refused.box };
  const send = client.paneSendKeys;
  let gone = false;
  const sending = spyOn(client, "paneSendKeys").mockImplementation((...key) => { if (!gone) { gone = true; screen = box(""); left(); } return send(...key); });
  onCall = call => { if (call.method === "pane.send_text") screen = box(text); };
  calls.length = 0;
  try { return await submit()("w:p1", text, text, Date.now(), false, undefined, { clearDraft: "a draft", confirmation, afterWriteFailure }).then(() => null, (error: unknown) => error); }
  finally { sending.mockRestore(); }
}

it.skipIf(!linux)("sends over a draft that its writer sent in the terminal right before it was cleared", async () => {
  // Claude is at work on it, and has written its own record again
  expect(await clearedMeanwhile("chat", () => { status = "working"; record("working"); })).toBeNull();
  expect(typed().map(call => call.method)).toEqual(["pane.send_text", "pane.send_keys"]);
});

it.skipIf(!linux)("does not send the draft itself again once it left the box right before it was cleared", async () => {
  expect(await clearedMeanwhile("a draft")).toMatchObject({ code: "agent_not_ready" });
  expect(typed()).toEqual([]);
  expect(uncertain).toBe(false);
});

it.skipIf(!linux)("does not say that a draft was cleared which left the box by itself, when the message is refused after that", async () => {
  const paste = spyOn(client, "paneSendText").mockRejectedValue(new HerdrError("agent_not_found", "no such pane", true));
  try {
    expect(await clearedMeanwhile("chat")).toMatchObject({ code: "agent_not_found" });
    expect(uncertain).toBe(false);
  } finally { paste.mockRestore(); }
});

it.skipIf(!linux)("takes the same command key again after a Clear it and send whose last look refused", async () => {
  record("idle");
  await foregroundChoice("w:p1");
  const pane = { pane_id: "w:p1", terminal_id: "w:p1", workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: "idle", cwd: root, focused: false, revision: 0 } as HerdrPane;
  const results: ServerMessage[] = [];
  const { connect, delivery } = attachedQueue(() => pane, frame => { if (frame.type === "submit-result") results.push(frame); }, { paneId: "w:p1", submitText: submit(), deadline: 20_000 });
  const page = connect("device", crypto.randomUUID()), command_key = crypto.randomUUID();
  const send = async (id: number, clear_draft?: string) => {
    await delivery.pendingFrames.submit(page, { type: "submit", id, pane_id: "w:p1", text: "chat", payload: "chat", command_key, ...(clear_draft !== undefined && { clear_draft }) });
    return results.at(-1);
  };
  let typedOn = false;
  screen = box("a draft");
  using _core = holdingCore(join(root, "core"), { herdr: join(root, "herdr.sock"), pasted: () => { screen = box("chat"); },
    painted: () => { if (!typedOn) { typedOn = true; screen = box("a draft, and more"); } }, reached: () => { screen = box(""); } });
  expect(await send(1)).toMatchObject({ ok: false, code: "input_draft", draft: "a draft" });
  expect(await send(2, "a draft")).toMatchObject({ ok: false, code: "input_draft", draft: "a draft, and more" });
  expect(await send(3, "a draft, and more")).toMatchObject({ id: 3, ok: true });
});

it.skipIf(!linux)("commits Claude's echoed paste ending in a backslash after its protective space", async () => {
  const text = "line" + "\\";
  record("idle");
  await foregroundChoice("w:p1");
  screen = [RULE, "❯ ", RULE].join("\n");
  onCall = call => {
    if (call.method === "pane.send_text") screen = [RULE, "❯ " + text + " ", RULE].join("\n");
  };
  await submit()("w:p1", text, text, Date.now());
  expect(typed().map(call => call.method)).toEqual(["pane.send_text", "pane.send_keys"]);
});

it.skipIf(!linux).each(["trimmed", "space", "extra", "double-space"] as const)(
  "handles trailing @mention protective space after hc row trimming (%s)", async mode => {
    const text = "check @app.ts";
    record("idle");
    await foregroundChoice("w:p1");
    screen = [RULE, "❯ ", RULE].join("\n");
    onCall = call => {
      if (call.method === "pane.send_text") {
        const suffix = mode === "trimmed" ? "" : mode === "space" ? " " : mode === "extra" ? " extra" : "  ";
        screen = [RULE, "❯ " + text + suffix, RULE].join("\n");
      }
    };
    const ok = mode === "trimmed" || mode === "space";
    if (ok) await submit()("w:p1", text, text, Date.now());
    else await expect(submit()("w:p1", text, text, Date.now())).rejects.toMatchObject({ code: "submit_partial" });
    expect(typed().map(call => call.method)).toEqual(ok ? ["pane.send_text", "pane.send_keys"] : ["pane.send_text"]);
  },
);

it.skipIf(!linux).each([
  ["hello ", "hello", true],
  ["hello ", "hello ", true],
  ["hello  ", "hello", true],
  ["hello\t", "hello", true],
  ["hello ", "hello there", false],
] as const)("commits a message that ends in whitespace hc's read drops at the row's end (%j shown as %j)", async (text, shown, ok) => {
  record("idle");
  await foregroundChoice("w:p1");
  screen = [RULE, "❯ ", RULE].join("\n");
  onCall = call => {
    if (call.method === "pane.send_text") screen = [RULE, "❯ " + shown, RULE].join("\n");
  };
  if (ok) await submit()("w:p1", text, text, Date.now());
  else await expect(submit()("w:p1", text, text, Date.now())).rejects.toMatchObject({ code: "submit_partial" });
  expect(typed().map(call => call.method)).toEqual(ok ? ["pane.send_text", "pane.send_keys"] : ["pane.send_text"]);
});

it.skipIf(!linux).each(["send", "take_back"] as const)("%s on a withheld paste acts only while Claude's box holds exactly that paste", async action => {
  record("idle");
  await foregroundChoice("w:p1");
  screen = [RULE, "❯ ", RULE].join("\n");
  onCall = call => { if (call.method === "pane.send_text") screen = [RULE, "❯ hello extra", RULE].join("\n"); };
  const withheld = await submit()("w:p1", "hello", "hello", Date.now()).catch((error: unknown) => error);
  expect(withheld).toBeInstanceOf(WithheldEnterError);
  const again = { withheld: { action, identity: (withheld as WithheldEnterError).identity, pasted: (withheld as WithheldEnterError).pasted } };
  calls.length = 0;
  onCall = () => {};
  await expect(submit()("w:p1", "hello", "hello", Date.now(), false, undefined, again)).rejects.toMatchObject({ code: "input_changed" });
  expect(typed()).toEqual([]);
  screen = [RULE, "❯ hello", RULE].join("\n");
  // Claude empties its box on the second Esc
  let keys = 0;
  onCall = call => { if (call.method === "pane.send_keys" && (action === "send" || ++keys === 2)) screen = [RULE, "❯ ", RULE].join("\n"); };
  await submit()("w:p1", "hello", "hello", Date.now(), false, undefined, again);
  expect(typed().map(call => call.params["keys"])).toEqual(action === "send" ? [["Enter"]] : [["esc"], ["esc"]]);
});

async function withheldPaste(text: string, shownAfterPaste: string) {
  record("idle");
  await foregroundChoice("w:p1");
  screen = [RULE, "❯ ", RULE].join("\n");
  onCall = call => { if (call.method === "pane.send_text") screen = [RULE, shownAfterPaste, RULE].join("\n"); };
  const withheld = await submit()("w:p1", text, text.replace(/\n/g, "\r"), Date.now()).catch((error: unknown) => error);
  if (!(withheld instanceof WithheldEnterError)) throw new Error("Expected WithheldEnterError");
  calls.length = 0;
  onCall = () => {};
  return (action: "send" | "take_back") => ({ withheld: { action, identity: withheld.identity, pasted: withheld.pasted } });
}

const LINE_END_SPACES = [
  ["first part \n\nsecond part", ["❯ first part", "", "  second part"]],
  ["first part \t\nsecond part", ["❯ first part", "  second part"]],
  ["first part\n  \nsecond part  \nthird", ["❯ first part", "", "  second part", "  third"]],
] as const;
/** The box after someone changed the paste: no Enter goes into it, and no Esc clears it. */
const CHANGED_BOXES = [
  ["❯ first part x", "", "  second part"], ["❯ first part", "  x", "  second part"], ["❯ first part", "", "", "  second part"],
  ["❯ first part second part"], ["❯ first part", "", "   second part"], ["❯ first part", "", "  second part", "  x"],
];

for (const runtime of ["herdr", "herdr-core"] as const) for (const action of ["send", "take_back"] as const) {
  it.skipIf(!linux)(`${action} from the chat's own row takes a message with spaces before a line break, which the read drops, and no other text, on ${runtime}`, async () => {
    using _capabilities = spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE);
    if (runtime === "herdr") scroll = { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: 24 };
    const pressed: Record<string, unknown> = {}, expected: Record<string, unknown> = {};
    for (const [sent, rows] of LINE_END_SPACES) {
      record("idle");
      await foregroundChoice("w:p1");
      const box = (...shown: readonly string[]) => [RULE, ...shown, RULE].join("\n");
      screen = box("❯ ");
      const pane = { pane_id: "w:p1", terminal_id: "w:p1", workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: "idle", cwd: root, focused: false, revision: 0 } as HerdrPane;
      const results: ServerMessage[] = [];
      const { owner, delivery } = attachedQueue(() => pane, frame => { if (frame.type === "submit-result") results.push(frame); }, { paneId: "w:p1", submitText: submit(), deadline: 20_000, facts: attachedFacts(40) });
      const row = async (id: number, withheld?: "send" | "take_back") => {
        calls.length = 0;
        await delivery.pendingFrames.submit(owner, { type: "submit", id, pane_id: "w:p1", text: sent, payload: sent.replace(/\n/g, "\r"), ...(withheld && { withheld }) });
        const answer = results.at(-1) as { ok: boolean; code?: string };
        return { ok: answer.ok, ...(answer.code !== undefined && { code: answer.code }), keys: typed().filter(call => call.method === "pane.send_keys").flatMap(call => call.params["keys"] as string[]) };
      };
      onCall = call => { if (call.method === "pane.send_text") screen = box(...rows.slice(0, -1), `${rows.at(-1)} x`); };
      expect(await row(1)).toEqual({ ok: false, code: "submit_partial", keys: [] });
      onCall = () => {};
      if (sent === LINE_END_SPACES[0][0]) for (const changed of CHANGED_BOXES) {
        screen = box(...changed);
        expect(await row(2, action)).toEqual({ ok: false, code: "input_changed", keys: [] });
      }
      screen = box(...rows);
      let keys = 0;
      onCall = call => { if (call.method === "pane.send_keys" && (action === "send" || ++keys === 2)) screen = box("❯ "); };
      pressed[sent] = await row(3, action);
      onCall = () => {};
      expected[sent] = { ok: true, keys: action === "send" ? ["Enter"] : ["esc", "esc"] };
    }
    expect(pressed).toEqual(expected);
  });
}

it.skipIf(!linux).each(["send", "take_back"] as const)("%s refuses an emptied box, where the withheld paste no longer is", async action => {
  const again = await withheldPaste("hello", "❯ hello extra");
  screen = [RULE, "❯ ", RULE].join("\n");
  await expect(submit()("w:p1", "hello", "hello", Date.now(), false, undefined, again(action))).rejects.toMatchObject({ code: "input_changed" });
  expect(typed()).toEqual([]);
});

it.skipIf(!linux)("refuses Take it back while Claude works, since Esc would stop its turn, pressing nothing", async () => {
  const again = await withheldPaste("hello", "❯ hello extra");
  screen = [RULE, "❯ hello", RULE].join("\n");
  status = "working";
  await expect(submit()("w:p1", "hello", "hello", Date.now(), false, undefined, again("take_back"))).rejects.toMatchObject({ code: "agent_not_ready" });
  expect(typed()).toEqual([]);
});

it.skipIf(!linux).each(["send", "take_back"] as const)("%s leaves a folded paste to Terminal even when its line count matches", async action => {
  const text = "first\nsecond\nthird";
  const again = await withheldPaste(text, "❯ [Pasted text #1 +5 lines]");
  screen = [RULE, "❯ [Pasted text #2 +2 lines]", RULE].join("\n");
  await expect(submit()("w:p1", text, text.replace(/\n/g, "\r"), Date.now(), false, undefined, again(action)))
    .rejects.toMatchObject({ code: "input_changed" });
  expect(typed()).toEqual([]);
});

it.skipIf(!linux).each(["matching", "wrong-lines", "extra-words"] as const)(
  "handles fresh multiline pastes Claude folds into a placeholder (%s)", async mode => {
    const text = "first\nsecond\nthird";
    record("idle");
    await foregroundChoice("w:p1");
    screen = [RULE, "❯ ", RULE].join("\n");
    onCall = call => {
      if (call.method === "pane.send_text") {
        const shown = mode === "matching" ? "❯ [Pasted text #1 +2 lines]"
          : mode === "wrong-lines" ? "❯ [Pasted text #1 +5 lines]"
            : "❯ extra [Pasted text #1 +2 lines]";
        screen = [RULE, shown, RULE].join("\n");
      }
    };
    const payload = text.replace(/\n/g, "\r");
    if (mode === "matching") await submit()("w:p1", text, payload, Date.now());
    else await expect(submit()("w:p1", text, payload, Date.now())).rejects.toMatchObject({ code: "submit_partial" });
    expect(typed().map(call => call.method)).toEqual(mode === "matching" ? ["pane.send_text", "pane.send_keys"] : ["pane.send_text"]);
  },
);

const longPaste = (scrolled: boolean) => recordedPastes.find(paste => paste.scrolled === scrolled)!;
const pasteBox = (width: number, rows: readonly string[]) => ["─".repeat(width), ...rows, "─".repeat(width)].join("\n");

it.skipIf(!linux).each([
  ["whole", false, false], ["whole, then edited", false, true], ["scrolled", true, false], ["scrolled, then edited", true, true],
] as const)("presses Enter on a long paste Claude shows %s only when it is that paste (#6966)", async (_, scrolled, edited) => {
  const { width, sent, rows } = longPaste(scrolled);
  record("idle");
  await foregroundChoice("w:p1");
  screen = pasteBox(width, ["❯ "]);
  onCall = call => {
    if (call.method === "pane.send_text") screen = pasteBox(width, edited ? [...rows.slice(0, -1), `${rows.at(-1)}x`] : rows);
  };
  const send = submit()("w:p1", sent, sent, Date.now());
  if (edited) await expect(send).rejects.toMatchObject({ code: "submit_partial" });
  else await send;
  expect(typed().map(call => call.method)).toEqual(edited ? ["pane.send_text"] : ["pane.send_text", "pane.send_keys"]);
});

/**
 * Sends a long paste from Chat or from the queue, on a clock that stands still but for `late` ms once the paste went.
 * `meanwhile` runs at each screen read, told whether the paste went and which read it is since then (or since the start).
 */
async function sendLong(way: "at once" | "from the queue", scrolled: boolean, meanwhile: (pasted: boolean, read: number) => void = () => {}, late = 0) {
  const { width, sent, rows } = longPaste(scrolled);
  const start = Date.now();
  record("idle");
  await foregroundChoice("w:p1");
  screen = pasteBox(width, ["❯ "]);
  calls.length = 0;
  const reads = { before: 0, after: 0 };
  let pasted = false;
  using _clock = spyOn(Date, "now").mockImplementation(() => start + (pasted ? late : 0));
  onCall = call => {
    if (call.method === "pane.send_text") { pasted = true; screen = pasteBox(width, rows); }
    if (call.method === "pane.read") meanwhile(pasted, pasted ? ++reads.after : ++reads.before);
  };
  if (way === "at once") await submit()("w:p1", sent, sent, Date.now()).catch((error: unknown) => { expect(error).toMatchObject({ code: "submit_partial" }); });
  else {
    const pane = { pane_id: "w:p1", terminal_id: "w:p1", workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: "idle", cwd: root, focused: false, revision: 0 } as HerdrPane;
    const { owner, delivery, settled } = attachedQueue(() => pane, () => {}, { paneId: "w:p1", submitText: async () => { throw new Error("not from the queue"); }, deadline: 20_000, facts: attachedFacts(width) });
    await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "w:p1", text: sent, payload: sent, delivery: "queue" });
    await settled();
  }
  onCall = () => {};
  return { reads, typed: typed().map(call => call.method) };
}
const PASTE_ONLY = ["pane.send_text"];
const PASTE_AND_ENTER = ["pane.send_text", "pane.send_keys"];
const typedElsewhere = (reply?: string) => inputLedger.record("w:p1", typingOf("someone", reply));

for (const way of ["at once", "from the queue"] as const) {
  // Ctrl+A, a letter and Ctrl+E change a row that is not on screen and leave the end as it was
  it.skipIf(!linux).each(["during the last look at the empty box", "right after the paste", "during the last look before the Enter"] as const)(
    `holds a scrolled paste sent ${way} when something else was typed %s, as its first rows are not on screen (#6966)`, async moment => {
      const clean = await sendLong(way, true);
      expect(clean.typed).toEqual(PASTE_AND_ENTER);
      const [after, at] = moment === "during the last look at the empty box" ? [false, clean.reads.before] : [true, moment === "right after the paste" ? 1 : clean.reads.after];
      expect((await sendLong(way, true, (pasted, read) => { if (pasted === after && read === at) typedElsewhere(); })).typed).toEqual(PASTE_ONLY);
    });

  it.skipIf(!linux)(`holds a scrolled paste sent ${way} when something else was typed right before its Enter's own write (#6966)`, async () => {
    const sendKeys = inputController.sendKeys.bind(inputController);
    using _keys = spyOn(inputController, "sendKeys").mockImplementation((writer, pane, keys, options) =>
      sendKeys(writer, pane, keys, { ...options, guard: () => { typedElsewhere(); return options!.guard!(); } }));
    expect((await sendLong(way, true)).typed).toEqual(PASTE_ONLY);
    expect((await sendLong(way, false)).typed).toEqual(PASTE_AND_ENTER);
  });

  it.skipIf(!linux)(`vouches for the hidden rows of a paste sent ${way} for two seconds, and a whole box needs no one to (#6966)`, async () => {
    expect((await sendLong(way, true, undefined, 2_000)).typed).toEqual(PASTE_AND_ENTER);
    expect((await sendLong(way, true, undefined, 2_001)).typed).toEqual(PASTE_ONLY);
    expect((await sendLong(way, false, undefined, 2_001)).typed).toEqual(PASTE_AND_ENTER);
  });

  it.skipIf(!linux)(`still sends a scrolled paste ${way} after the terminal's own reply, and a whole one whatever was typed (#6966)`, async () => {
    expect((await sendLong(way, true, (pasted, read) => { if (pasted && read === 1) typedElsewhere("\x1b[10;12R"); })).typed).toEqual(PASTE_AND_ENTER);
    expect((await sendLong(way, false, (pasted, read) => { if (pasted && read === 1) typedElsewhere(); })).typed).toEqual(PASTE_AND_ENTER);
  });
}

/**
 * Send now of a long paste into Claude's turn, on a clock that stands still but for `late` ms after the paste and for what
 * the runtime holds. Like hc 0.1.23, "herdr-core" keeps a key sent by name until nobody has typed into the terminal for 3 s,
 * our paste included, unless it is asked for `direct` (herdr-core/core-wire.test.ts has the bytes). `other`: another client adds an `x` to the box this many ms after the paste.
 */
async function steerLong(runtime: "herdr" | "herdr-core", scrolled: boolean, { late = 0, other = Infinity } = {}) {
  const { width, sent, rows } = longPaste(scrolled);
  using _capabilities = spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE);
  record("busy");
  status = "working";
  await foregroundChoice("w:p1");
  screen = pasteBox(width, ["❯ "]);
  calls.length = 0;
  const start = Date.now(), input: string[] = [];
  let now = 0;
  using _clock = spyOn(Date, "now").mockImplementation(() => start + now);
  const pass = (ms: number) => { now += ms; if (now >= other) screen = pasteBox(width, [...rows.slice(0, -1), `${rows.at(-1)}x`]); };
  onCall = call => {
    if (call.method !== "pane.send_text" && call.method !== "pane.send_keys") return;
    const typing = String(call.params["text"] ?? call.params["keys"]);
    if (typing.startsWith("\x1b[200~")) { screen = pasteBox(width, rows); input.push("paste"); pass(late); return; }
    const direct = call.params["direct"] === true ? " direct" : "";
    if (runtime === "herdr-core" && call.method === "pane.send_keys" && !direct) pass(3_000);
    input.push(`${typing}${direct} on ${screen === pasteBox(width, rows) ? "the paste" : "a changed box"}`);
  };
  const pane = { pane_id: "w:p1", terminal_id: "w:p1", workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: "working", cwd: root, focused: false, revision: 0 } as HerdrPane;
  const results: ServerMessage[] = [];
  const { owner, delivery, settled } = attachedQueue(() => pane, frame => { if (frame.type === "pending-result") results.push(frame); }, { paneId: "w:p1", submitText: async () => { throw new Error("not from the queue"); }, deadline: 20_000, facts: attachedFacts(width) });
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "w:p1", text: sent, payload: sent, delivery: "hold" });
  const [held] = delivery.pending.list(owner, "w:p1");
  await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "w:p1", pending_id: held!.id, action: "steer", resend_generation: 0 });
  await settled();
  onCall = () => {};
  return { result: results.at(-1), input };
}
const STEERED = { result: { ok: true }, input: ["paste", "ctrl+enter direct on the paste"] };
const HELD_BACK = { result: { ok: false, code: "submit_changed" }, input: ["paste"] };

it.skipIf(!linux).each([["whole", false], ["scrolled", true]] as const)("sends a long message now into Claude's turn, its box %s: herdr presses Ctrl+Enter by name, herdr-core is asked for it at once", async (_, scrolled) => {
  expect(await steerLong("herdr", scrolled)).toMatchObject({ result: { ok: true }, input: ["paste", "ctrl+enter on the paste"] });
  // another client types a second after the paste: the key is long gone by then
  expect(await steerLong("herdr-core", scrolled, { other: 1_000 })).toMatchObject(STEERED);
});

it.skipIf(!linux)("steers Claude on herdr-core under the rules of a plain Enter: a changed box is held, hidden rows are vouched for two seconds", async () => {
  for (const scrolled of [false, true]) expect(await steerLong("herdr-core", scrolled, { late: 100, other: 100 })).toMatchObject(HELD_BACK);
  expect(await steerLong("herdr-core", true, { late: 2_000 })).toMatchObject(STEERED);
  expect(await steerLong("herdr-core", true, { late: 2_001 })).toMatchObject(HELD_BACK);
  expect(await steerLong("herdr-core", false, { late: 2_001 })).toMatchObject(STEERED);
});

it.skipIf(!linux).each(["send", "take_back"] as const)("%s leaves a scrolled paste to Terminal, as its first rows are not on screen (#6966)", async action => {
  const { width, sent, rows } = longPaste(true);
  const again = await withheldPaste(sent, "❯ hello extra");
  screen = pasteBox(width, rows);
  await expect(submit()("w:p1", sent, sent, Date.now(), false, undefined, again(action))).rejects.toMatchObject({ code: "input_changed" });
  expect(typed()).toEqual([]);
});

it.skipIf(!linux).each(["wrapped", "edited"] as const)(
  "allows display wrapping on Send anyway while refusing edits (%s)", async mode => {
    const narrow = "─".repeat(20);
    record("idle");
    await foregroundChoice("w:p1");
    screen = [narrow, "! echo 1234567890", narrow].join("\n");
    const refused = await submit()("w:p1", " chat", " chat", Date.now()).then(() => null, error => error);
    if (!(refused instanceof InputDraftError) || !refused.identity) throw new Error("Expected InputDraftError");
    onCall = call => {
      if (call.method === "pane.send_text") {
        screen = mode === "wrapped"
          ? [narrow, "! echo 1234567890", "  chat", narrow].join("\n")
          : [narrow, "! echo 1234567890", "  chat ", narrow].join("\n");
      }
    };
    const send = submit()("w:p1", " chat", " chat", Date.now(), false, undefined, {
      sendAnyway: true,
      confirmation: { draft: refused.draft, identity: refused.identity, box: refused.box },
    });
    if (mode === "wrapped") await send;
    else await expect(send).rejects.toMatchObject({ code: "submit_partial" });
    expect(typed().map(call => call.method)).toEqual(mode === "wrapped" ? ["pane.send_text", "pane.send_keys"] : ["pane.send_text"]);
  },
);

it.skipIf(!linux).each(["spinner-tick", "box-edited"] as const)(
  "keeps Enter allowed when only Claude's working spinner ticks above the box, while refusing edits inside it (%s) (#7009)", async mode => {
    const text = "follow up during work";
    record("idle");
    await foregroundChoice("w:p1");
    const spinners = [
      "✢ Discombobulating… (22s · ↓ 321 tokens)",
      "✳ Discombobulating… (23s · ↓ 330 tokens)",
      "✶ Discombobulating… (24s · ↓ 340 tokens)",
      "✻ Discombobulating… (25s · ↓ 352 tokens)",
      "✽ Discombobulating… (26s · ↓ 360 tokens)",
    ];
    let tick = 0;
    let pasted = false;
    const render = (body: string) => [spinners[tick % spinners.length]!, RULE, body, RULE, "  model · auto mode on"].join("\n");
    screen = render("❯ ");
    onCall = call => {
      if (call.method === "pane.send_text") {
        pasted = true;
        screen = render("❯ " + text);
      } else if (call.method === "pane.read" && pasted) {
        tick++;
        screen = render(mode === "box-edited" && tick >= 2 ? "❯ " + text + "!" : "❯ " + text);
      }
    };
    if (mode === "spinner-tick") await submit()("w:p1", text, text, Date.now());
    else await expect(submit()("w:p1", text, text, Date.now())).rejects.toMatchObject({ code: "submit_partial" });
    expect(typed().map(call => call.method)).toEqual(mode === "spinner-tick" ? ["pane.send_text", "pane.send_keys"] : ["pane.send_text"]);
  },
);
