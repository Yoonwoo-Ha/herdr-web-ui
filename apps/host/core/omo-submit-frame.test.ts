import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { claudeGeneration, foregroundChoice, forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";
import { omoPanes, omoSessionFolder } from "../agents/omo/omo.ts";
import { createOmoStatus } from "../agents/omo/omo-status.ts";
import { processStartedAt } from "../platform/process-start.ts";
import { createSubmitText } from "./composer.ts";
import { attachedQueue } from "./pending.fake.ts";

/**
 * A submit frame for an OmO that runs its turns with Claude Code (#7020), end to end below the socket: herdr's own
 * label for the pane, the hub's OmO tracker that renames it, the router, the composer or the queue, the writer. Only
 * herdr is a fake. The processes are real, as their start, environment and records are read from the system.
 */
type Process = { pid: number; name: string; argv: string[]; cwd: string };
const ID = "w:p1", SESSION = "omo-session-1", OTHER = "omo-session-2";
const FED = ["claude", "--output-format", "stream-json", "--verbose", "--input-format", "stream-json"];
const EMPTY = readFileSync(join(import.meta.dir, "../../web/src/lib/fixtures-input-rows/omo/draft-empty-119.ansi"), "utf8");
const RULE = "\u2500".repeat(60);
const CLAUDE_EMPTY = ["", RULE, "\u276f ", RULE, "  \u23f5\u23f5 auto mode on"].join("\r\n");

let root: string;
let listener: { stop(closeActive?: boolean): void };
let socketBefore: string | undefined;
let label: string;
let front: Process[];
let screen: string;
let promptRefused: boolean;
let on: Partial<Record<string, () => void>>;
let writes: string[];
const children: Bun.Subprocess<"pipe", "pipe">[] = [];
/** the program each OmO of a test started itself, by the OmO's PID */
const started = new Map<number, number>();

const raw = (): HerdrPane => ({
  agent: label, agent_status: "idle", pane_id: ID, workspace_id: "w", tab_id: "w:t1", terminal_id: ID, cwd: root, focused: false, revision: 0,
}) as HerdrPane;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ovis-omo-frame-"));
  label = "claude"; front = []; screen = EMPTY; promptRefused = false; on = {}; writes = [];
  socketBefore = process.env["HERDR_SOCKET"];
  process.env["HERDR_SOCKET"] = join(root, "herdr.sock");
  listener = Bun.listen<{ buffer: string }>({
    unix: join(root, "herdr.sock"),
    socket: {
      open(socket) { socket.data = { buffer: "" }; },
      data(socket, chunk) {
        socket.data.buffer += chunk.toString();
        if (!socket.data.buffer.includes("\n")) return;
        const { id, method, params } = JSON.parse(socket.data.buffer) as { id: string; method: string; params: { text?: string; keys?: string[] } };
        const answer = (body: object): void => { socket.end(`${JSON.stringify({ id, ...body })}\n`); };
        const refused = method === "agent.prompt" && promptRefused;
        if (!refused && method === "agent.prompt") writes.push(`${params.text}<Enter>`);
        if (method === "pane.send_text") writes.push(params.text!);
        if (method === "pane.send_keys") writes.push(...params.keys!.map((key) => `<${key}>`));
        on[method]?.();
        if (refused) return answer({ error: { code: "agent_not_ready", message: `agent ${ID} is no longer the pane foreground process` } });
        answer({ result: method === "pane.get" ? { pane: raw() }
          : method === "pane.process_info" ? { process_info: { pane_id: ID, foreground_processes: front } }
          : method === "pane.read" ? { read: { text: screen } } : {} });
      },
    },
  });
});

afterEach(async () => {
  for (const pid of started.values()) process.kill(pid);
  started.clear();
  await Promise.all(children.splice(0).map(async (child) => { child.kill(); await child.exited; }));
  forgetAbsentClaudePanes([]);
  listener.stop(true);
  if (socketBefore === undefined) delete process.env["HERDR_SOCKET"];
  else process.env["HERDR_SOCKET"] = socketBefore;
  rmSync(root, { recursive: true, force: true });
});

async function spawned(name: string, argv: string[], env: Record<string, string>): Promise<Process> {
  // a line on its stdin makes it exec that program, under the PID, start, environment and records it has; `sleep` is its own child
  const script = 'sleep 60 >/dev/null <&- & echo "$!"; read -r next; case $next in "") ;; bash) exec bash --norc ;; *) exec -a "$next" sleep 60 ;; esac';
  const child = Bun.spawn(["bash", "-c", script], { cwd: root, env: { ...env, PATH: process.env["PATH"] ?? "" }, stdin: "pipe", stdout: "pipe" });
  children.push(child);
  const reader = child.stdout.getReader();
  started.set(child.pid, Number(new TextDecoder().decode((await reader.read()).value)));
  reader.releaseLock();
  return { pid: child.pid, name, argv, cwd: root };
}

/** `own` execs `program`: the same process, as the system tells it afterwards. */
async function execs(own: Process, program: string): Promise<Process> {
  const child = children.find(({ pid }) => pid === own.pid)!;
  const shell = program === "bash";
  // the shell that is to exec is called `bash` as well: only the one after it answers, and by then it has its environment,
  // which is empty while the exec is under way and which a bash that starts takes apart in place
  await child.stdin.write(shell ? "bash\necho up\n" : `${program}\n`);
  await child.stdin.flush();
  if (shell) {
    const reader = child.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("up\n");
    reader.releaseLock();
  }
  const words = () => readFileSync(`/proc/${own.pid}/cmdline`, "utf8").split("\0").slice(0, -1);
  const deadline = Date.now() + 10_000;
  while (words()[0] !== program || readFileSync(`/proc/${own.pid}/environ`, "utf8") === "") {
    if (Date.now() > deadline) throw new Error(`the OmO did not become ${program}: ${words().join(" ")}`);
    await Bun.sleep(5);
  }
  return { ...own, name: program, argv: words() };
}

const holder = (session: string, pid: number) => join(root, "agent/sessions", omoSessionFolder(root), "session-holders", session, `${pid}.json`);
function hold(session: string, pid: number): void {
  mkdirSync(join(holder(session, pid), ".."), { recursive: true });
  writeFileSync(holder(session, pid), JSON.stringify({ pid, processStartedAtMs: processStartedAt(pid), cwd: root }));
}

async function omo(): Promise<Process> {
  const process = await spawned("omo", ["omo"], { OMO_CODING_AGENT_DIR: join(root, "agent") });
  hold(SESSION, process.pid);
  for (const id of [SESSION, OTHER]) {
    writeFileSync(join(root, "agent/sessions", omoSessionFolder(root), `1_${id}.jsonl`),
      `${JSON.stringify({ type: "session", id, cwd: root, timestamp: new Date().toISOString() })}\n`);
  }
  return process;
}

/** A Claude Code with the PID record that a person's Claude and the one an OmO feeds both write. */
async function claude(argv: string[]): Promise<Process> {
  const process = await spawned("claude", argv, { CLAUDE_CONFIG_DIR: join(root, "claude") });
  const stat = readFileSync(`/proc/${process.pid}/stat`, "utf8");
  mkdirSync(join(root, "claude/sessions"), { recursive: true });
  writeFileSync(join(root, "claude/sessions", `${process.pid}.json`), JSON.stringify({
    pid: process.pid, procStart: stat.slice(stat.lastIndexOf(") ") + 2).split(" ")[19], kind: "interactive", sessionId: crypto.randomUUID(),
  }));
  return process;
}

/** The host below the socket. `look` is one pass of the hub: its OmO tracker, and the Claude it reads for the chat. `looking`: it looks again as the send reads the pane. */
function host(looking = false) {
  const snapshot = (): SessionSnapshot => ({ panes: [raw()] }) as SessionSnapshot;
  const tracker = createOmoStatus({ discover: omoPanes, snapshot: async () => snapshot(), onChange() {}, onFound() {}, refreshMs: 0 });
  const frames: ServerMessage[] = [];
  const { owner, delivery, settled } = attachedQueue(() => tracker.apply(snapshot()).panes[0]!, (frame) => frames.push(frame), {
    paneId: ID, deadline: 20_000, omo: tracker, laneBusy: () => false,
    ...(looking ? { clientSnapshot: async () => { await tracker.refresh([raw()]); return tracker.apply(snapshot()); } } : {}),
    submitText: createSubmitText({
      options: { submitDelayMs: 0 }, lastTyped: new Map(), attachments: new Map(), terminalAttach: async () => false,
      SUBMIT_DEADLINE_MS: 20_000, TYPED_SETTLE_MS: 0, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0, SUBMIT_DELAY_MS: 0,
    }),
  });
  return {
    look: async () => { await tracker.refresh([raw()]); await foregroundChoice(ID); return tracker.sessionOf(ID)?.sessionId ?? null; },
    async send(delivery_: "immediate" | "queue") {
      await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: ID, text: "hello", payload: "hello", delivery: delivery_ });
      await settled();
      delivery.pending.status(ID, "idle");
      delivery.drainPending(ID);
      await settled();
      return frames.find((frame) => frame.type === "submit-result") as Extract<ServerMessage, { type: "submit-result" }>;
    },
    waiting: () => delivery.pending.waiting(ID),
  };
}

const PASTED = ["\x1b[200~hello\x1b[201~", "<Enter>"];
/** the composer's own paste of one line carries no paste marks (submitFraming); the queue's always does */
const pasted = (delivery: "immediate" | "queue") => delivery === "queue" ? PASTED : ["hello", "<Enter>"];
const ways = [["claude", "immediate"], ["claude", "queue"], ["pi", "immediate"], ["pi", "queue"]] as const;

describe.skipIf(process.platform !== "linux").each(ways)("a submit frame for an OmO whose pane herdr calls %s, sent %s", (name, delivery) => {
  /** the OmO and the Claude it feeds, both seen by the hub, as when the message is written */
  async function shown() {
    label = name;
    const [own, fed] = [await omo(), await claude([...FED])];
    front = [own, fed];
    const app = host();
    expect(await app.look()).toBe(SESSION);
    expect(claudeGeneration(ID)).toBeString();
    return { app, own, fed };
  }

  it("arrives in the OmO once", async () => {
    const { app } = await shown();
    expect(await app.send(delivery)).toMatchObject({ ok: true });
    expect(writes).toEqual(delivery === "queue" ? PASTED : ["hello<Enter>"]);
  });

  it("arrives once where herdr refuses its own prompt for the helper beside it", async () => {
    const { app } = await shown();
    promptRefused = true;
    expect(await app.send(delivery)).toMatchObject({ ok: true });
    expect(writes).toEqual(pasted(delivery));
  });

  it.each<[string, string[]]>([
    ["a Claude that prints", ["claude", "-p", "hi"]],
    ["a Claude that prints, by the long option,", ["claude", "--model", "opus", "--print", "hi"]],
    ["a Claude MCP server", ["claude", "mcp", "serve"]],
    ["a Claude MCP server under node", ["node", "/x/node_modules/@anthropic-ai/claude-code/cli.js", "mcp", "serve"]],
    ["a Codex MCP server", ["codex", "mcp-server"]],
  ])("arrives while %s runs that the OmO started itself", async (_what, argv) => {
    const { app, own, fed } = await shown();
    front = [own, fed, { pid: started.get(own.pid)!, name: argv[0]!, argv, cwd: root }];
    expect(await app.send(delivery)).toMatchObject({ ok: true });
    expect(writes).toEqual(delivery === "queue" ? PASTED : ["hello<Enter>"]);
  });

  // what the pane's foreground job became since the message was written, before the hub looked again
  const now: [string, (own: Process, fed: Process) => Promise<Process[]>][] = [
    ["a person's Claude runs instead of the OmO", async (own) => { rmSync(holder(SESSION, own.pid)); return [await claude(["claude"])]; }],
    ["the OmO is suspended or in the background behind a person's Claude", async () => [await claude(["claude"])]],
    ["a person's Claude runs beside the OmO in the same job", async (own) => [own, await claude(["claude"])]],
    ["a person's Claude runs beside the OmO and the Claude it feeds", async (own, fed) => [own, fed, await claude(["claude"])]],
    ["a person's Codex runs beside the OmO", async (own, fed) => [own, fed, await spawned("codex", ["codex"], {})]],
    ["the fed Claude became one that reads the terminal, under the same PID", async (own, fed) => [own, { ...fed, argv: ["claude"] }]],
    ["the OmO's own PID now runs a person's Claude", async (own, fed) => [{ ...own, name: "claude", argv: ["claude"] }, fed]],
    ["the OmO execed a shell", async (own, fed) => [await execs(own, "bash"), fed]],
    ["the OmO execed Pi", async (own, fed) => [await execs(own, "pi"), fed]],
    ["the OmO execed Codex", async (own, fed) => [await execs(own, "codex"), fed]],
    ["the OmO's own PID now runs a Claude another program feeds", async (own) => [{ ...own, name: "claude", argv: [...FED] }]],
    ["a person's Claude prints beside the OmO", async (own, fed) => [own, fed, await claude(["claude", "-p", "hi"])]],
    ["a Claude MCP server the OmO did not start runs beside it", async (own, fed) => [own, fed, await claude(["claude", "mcp", "serve"])]],
    ["the OmO is gone and its Claude is left", async (own, fed) => { rmSync(holder(SESSION, own.pid)); return [fed]; }],
    ["the OmO went to another session", async (own, fed) => { rmSync(holder(SESSION, own.pid)); hold(OTHER, own.pid); return [own, fed]; }],
  ];

  it.each(now)("types nothing when %s", async (_what, change) => {
    const { app, own, fed } = await shown();
    front = await change(own, fed);
    await app.send(delivery);
    expect(writes).toEqual([]);
  });

  it.each(now)("types nothing when, between the check and the key, %s", async (_what, change) => {
    const { app, own, fed } = await shown();
    const next = await change(own, fed).then((after) => ({ after, held: [SESSION, OTHER].filter((id) => Bun.file(holder(id, own.pid)).size > 0) }));
    // the records of before again, until the agent's box is read: the last look before the writer's own check
    rmSync(holder(OTHER, own.pid), { force: true });
    hold(SESSION, own.pid);
    let reads = 0;
    const last = delivery === "queue" ? 2 : 1;
    on["pane.read"] = () => {
      if (++reads !== last) return;
      front = next.after;
      if (!next.held.includes(SESSION)) rmSync(holder(SESSION, own.pid));
      if (next.held.includes(OTHER)) hold(OTHER, own.pid);
    };
    await app.send(delivery);
    expect(reads).toBeGreaterThanOrEqual(last);
    expect(writes).toEqual([]);
  });

  it("presses no Enter when a person's Claude came beside the OmO after the paste", async () => {
    const { app, own, fed } = await shown();
    const person = await claude(["claude"]);
    promptRefused = true;
    on["pane.send_text"] = () => { front = [own, fed, person]; };
    await app.send(delivery);
    expect(writes).toEqual(pasted(delivery).slice(0, 1));
  });
});

it.skipIf(process.platform !== "linux")("says that the target changed, not to wait, when a Claude that has only just started took the OmO's place", async () => {
  const own = await omo();
  front = [own, await claude([...FED])];
  const app = host(true);
  expect(await app.look()).toBe(SESSION);
  rmSync(holder(SESSION, own.pid));
  front = [await claude(["claude"])];
  expect(await app.send("immediate")).toMatchObject({ ok: false, code: "pending_target_changed" });
  expect(writes).toEqual([]);
});

describe.skipIf(process.platform !== "linux").each(["immediate", "queue"] as const)("a submit frame for a person's Claude, sent %s", (delivery) => {
  it("goes to that Claude once the hub shows it, with the OmO suspended behind it", async () => {
    await omo();
    front = [await claude(["claude"])];
    screen = CLAUDE_EMPTY;
    const app = host();
    expect(await app.look()).toBeNull();
    on["pane.send_text"] = () => { screen = CLAUDE_EMPTY.replace("\u276f ", "\u276f hello"); };
    expect(await app.send(delivery)).toMatchObject({ ok: true });
    expect(writes).toEqual(PASTED);
  });

  it("types nothing when an OmO came in front of it since", async () => {
    front = [await claude(["claude"])];
    screen = CLAUDE_EMPTY;
    const app = host();
    expect(await app.look()).toBeNull();
    front = [await omo(), await claude([...FED])];
    await app.send(delivery);
    expect(writes).toEqual([]);
  });
});
