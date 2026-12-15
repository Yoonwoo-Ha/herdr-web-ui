import { CLAUDE_RECORDER } from "../../../scripts/claude-recorder.ts";
import { afterAll, afterEach, beforeAll, expect, mock } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createServer } from "../index.ts";
import * as herdrClient from "./client.ts";
import { herdrRpc, paneRead, sessionSnapshot } from "./client.ts";
import { leftByEndedRuns, runLabel, testSocketPath, closeTestWorkspaces } from "../../../scripts/test-herdr.ts";
import type { PendingMessage, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { foregroundChoice, forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";

type PendingUpdate = Extract<ServerMessage, { type: "pending-messages" }>;

export const paste = (text: string) => `\u001b[200~${text}\u001b[201~`;
export const approval = "Would you like to run the following command?\n\n$ rm -rf junk\n\n› 1. Yes, proceed (y)\n  2. No, and tell Codex what to do differently (esc)\n\nPress enter to confirm or esc to cancel\n";
export const codexSteering = (entry = "send this now") => `• Working (2s • esc to interrupt)\n• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n  ↳ ${entry}\n› Ask Codex to do anything\n  gpt-6.1 default · /workspace\n`;

export class Socket {
  readonly seen: any[] = [];
  private readonly ws: WebSocket;
  constructor(port: number, path = "/ws", cookie?: string) {
    this.ws = new WebSocket(`ws://localhost:${port}${path}`, (cookie ? { headers: { cookie } } : []) as unknown as string[]);
    this.ws.addEventListener("message", (event) => this.seen.push(JSON.parse(String((event as MessageEvent).data))));
  }
  async wait(predicate: (frame: any) => boolean, from = 0): Promise<any> {
    const deadline = Date.now() + 15_000;
    while (true) {
      const value = this.seen.slice(from).find(predicate);
      if (value) return value;
      // what came while it waited, by type, and the pane statuses: a status the server never told is told apart from a
      // frame it told late (once on CI the Codex finish after `unknown` never came; ~90 runs on VMs did not repeat it)
      if (Date.now() >= deadline) {
        const types = new Map<string, number>();
        for (const frame of this.seen.slice(from)) types.set(String(frame.type), (types.get(String(frame.type)) ?? 0) + 1);
        const counted = [...types].map(([type, count]) => `${type}:${count}`).join(" ") || "nothing";
        throw new Error(`pending frame timeout: ${JSON.stringify(this.seen.slice(-5))}; since the wait: ${counted}; pane statuses: ${JSON.stringify(this.seen.filter((frame) => frame.type === "pane-status").slice(-8))}`);
      }
      await Bun.sleep(25);
    }
  }
  event(predicate: (frame: PendingUpdate) => boolean, from = 0): Promise<PendingUpdate> {
    const found = this.seen.slice(from).find((frame) => frame.type === "pending-messages" && predicate(frame));
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { this.ws.removeEventListener("message", received); reject(new Error("pending event timeout")); }, 15_000);
      const received = (event: MessageEvent) => {
        const frame: ServerMessage = JSON.parse(String(event.data));
        if (frame.type !== "pending-messages" || !predicate(frame)) return;
        clearTimeout(timeout); this.ws.removeEventListener("message", received); resolve(frame);
      };
      this.ws.addEventListener("message", received);
    });
  }
  send(frame: unknown) { this.ws.send(JSON.stringify(frame)); }
  result(id: number) { return this.wait((frame) => frame.type === "submit-result" && frame.id === id); }
  action(id: number) { return this.wait((frame) => frame.type === "pending-result" && frame.id === id); }
  async target(paneId: string): Promise<string> {
    const { snapshot } = await this.wait(frame => frame.type === "snapshot");
    const pane = snapshot.panes.find((row: { pane_id: string }) => row.pane_id === paneId);
    const binding = pane && sessionBinding(pane, snapshot.herdr_lifetime);
    if (!binding || pane.agent_session?.source !== "ovis:claude") throw new Error("Missing selected Claude target");
    return binding;
  }
  async connection(): Promise<string> { return (await this.wait((frame) => frame.type === "snapshot")).connection; }
  async attach(pane: string, chat = false, receiptResumeId?: string) {
    await this.wait((frame) => frame.type === "snapshot");
    const from = this.seen.length;
    this.send({ type: "attach", pane_id: pane, cols: 100, rows: 30, ...(chat ? { keep_size: true } : {}), ...(receiptResumeId ? { receipt_resume_id: receiptResumeId } : {}) });
    await this.wait((frame) => frame.type === "input-ready" && frame.pane_id === pane && frame.ready !== false, from);
  }
  close() { this.ws.close(); }
  async disconnect() { await new Promise<void>((resolve) => { this.ws.addEventListener("close", () => resolve(), { once: true }); this.close(); }); }
}

// The Bun copy named bash takes a recorder script and log. Present just that program as
// an interactive shell, keeping herdr's actual foreground group and PID on every read.
export function shellRecorder(info: herdrClient.ProcessInfo | undefined, root: string) {
  for (const entry of info?.foreground_processes ?? []) {
    if (entry.argv?.[0] === join(root, "bash") && entry.argv[1] === join(root, "record.cjs")) {
      entry.argv = [entry.argv[0]];
    }
  }
  return info;
}

export function changeSession(path: string) {
  const record = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...record, sessionId: crypto.randomUUID() }));
}

export async function pendingInputFixture() {
  const root = mkdtempSync(join(tmpdir(), "ovis-pending-"));
  const store = join(root, "claude-config");
  const claudeEnv = `env CLAUDE_CONFIG_DIR='${store}' `;
  const active: Array<{ stop: () => void | Promise<void>; sockets: Socket[]; workspace: string }> = [];
  let next = 0;
  const fakePiTranscripts = new Map<string, string>();
  const sendText = herdrClient.paneSendText;
  const sendKeys = herdrClient.paneSendKeys;
  const processInfo = herdrClient.paneProcessInfo;
  const failedPiIdentityLookups = new Set<string>();
  let connectHold: { rpc: "text" | "keys"; reached: () => void; release: Promise<void> } | null = null;
  const holding = async (rpc: "text" | "keys"): Promise<void> => {
    const hold = connectHold;
    if (hold?.rpc !== rpc) return;
    connectHold = null; hold.reached(); await hold.release;
  };
  const herdrWrites: string[] = [];
  const agentPrompt = herdrClient.agentPrompt;
  const originalHerdrClient = { ...herdrClient };
  await mock.module("./client.ts", () => ({
    ...originalHerdrClient,
    agentPrompt: async (...args: Parameters<typeof agentPrompt>) => { herdrWrites.push(`prompt ${args[0]}`); return agentPrompt(...args); },
    paneSendText: async (...args: Parameters<typeof sendText>) => { herdrWrites.push(`text ${args[0]}`); if (args[1].startsWith("\u001b[200~")) await holding("text"); return sendText(...args); },
    paneSendKeys: async (...args: Parameters<typeof sendKeys>) => { herdrWrites.push(`keys ${args[0]}`); await holding("keys"); return sendKeys(...args); },
    paneProcessInfo: async (...args: Parameters<typeof processInfo>) => {
      if (failedPiIdentityLookups.has(args[0])) throw new Error("transient process lookup failure");
      return shellRecorder(await processInfo(...args), root);
    },
  }));
  afterAll(async () => { await mock.module("./client.ts", () => originalHerdrClient); });

  function holdConnect(rpc: "text" | "keys"): { reached: Promise<void>; release: () => void } {
    let release!: () => void; let reached!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    const at = new Promise<void>((resolve) => { reached = resolve; });
    connectHold = { rpc, reached, release: done };
    return { reached: at, release };
  }

  beforeAll(() => {
    // The recorder polls its screen file: fs.watch can drop the change that follows writeFileSync's
    // truncation, leaving the cleared screen it read in between up for good.
    writeFileSync(join(root, "record.cjs"), `
const fs = require("node:fs");
const out = process.argv[2];
${CLAUDE_RECORDER}
if (process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(store)}) {
  recordClaudeSession();
  echoClaudePaste(process.argv[4]);
}
process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write("\\x1b[?2004h"+(process.argv[3]||"").replace(/\\\\x1b/g,"\\x1b"),()=>fs.writeFileSync(out,""));process.stdin.on("data",c=>fs.appendFileSync(out,JSON.stringify(c.toString("utf8"))+"\\n"));let shown="";setInterval(()=>{const next=fs.readFileSync(process.argv[4],"utf8");if(next!==shown){shown=next;process.stdout.write("\\x1b[2J\\x1b[H"+next);}},20);`);
    for (const name of ["claude", "codex", "omp", "omo", "pi", "plain", "bash", "node"]) { copyFileSync(process.execPath, join(root, name)); chmodSync(join(root, name), 0o755); }
    mkdirSync(join(root, "launcher"));
    writeFileSync(join(root, "launcher", "claude"), `const{spawn}=require("node:child_process");const[agent,recorder,log,screen,screenFile,replacementLog]=process.argv.slice(2);const run=(args,then)=>spawn(agent,[recorder,...args],{stdio:"inherit"}).on("exit",then);const second=()=>run([replacementLog,"SESSION2",screenFile],()=>process.exit(0));let replaced=false;const first=run([log,screen,screenFile],()=>{if(!replaced)second();});process.on("SIGUSR1",()=>{if(replaced)return;replaced=true;second().once("spawn",()=>first.kill("SIGKILL"));});`);
  });
  /** The prefix of this run's workspace labels (scripts/test-herdr.ts runLabel). */
  const RUN = runLabel("ovis-test-pending");
  // a run killed before its afterEach left its workspaces, stand-in agents running in them, in the shared test session:
  // a runtime move there would wait on them for good (runtime-move-service.contract.test.ts)
  beforeAll(async () => {
    // only in the isolated test session: never in a live one a run opted into (HERDR_TEST_LIVE=1)
    const shared = testSocketPath();
    if (process.env["HERDR_SOCKET"] !== shared) return;
    await closeTestWorkspaces(leftByEndedRuns((await sessionSnapshot(shared)).workspaces, "ovis-test-pending"), shared);
  });
  afterEach(async () => {
    const items = active.splice(0);
    try {
      for (const item of items) { for (const socket of item.sockets) socket.close(); await item.stop(); }
    } finally {
      try { await closeTestWorkspaces(items.map(item => item.workspace)); }
      finally {
        connectHold = null;
        fakePiTranscripts.clear();
        failedPiIdentityLookups.clear();
        forgetAbsentClaudePanes([]);
      }
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  async function nativeRecord(pane: string) {
    const choice = await foregroundChoice(pane);
    if (!choice) throw new Error("No verified foreground Claude recorder");
    return join(store, "sessions", `${choice.pid}.json`);
  }

  async function setup(label: string, agent = "claude", screen = "› Message\n", options: Parameters<typeof createServer>[0] = {}, replaceable: boolean | "launcher" = false, piTranscript?: string, ompStarting = false) {
    const id = ++next;
    const created = await herdrRpc<{ workspace: { workspace_id: string }; root_pane: { pane_id: string } }>("workspace.create", { label: `${RUN}${label}`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const pane = created.root_pane.pane_id;
    let piSeq = 1;
    /** herdr's omp integration reports the pane's session, as it does once omp takes input */
    const ompReports = () => herdrRpc("pane.report_agent_session", { pane_id: pane, source: "herdr:omp", agent: "omp", seq: Date.now() * 1000,
      agent_session_path: join(root, `${id}-omp-session.jsonl`), session_start_source: "startup" });
    const log = join(root, `${id}.jsonl`);
    const screenFile = join(root, `${id}.screen`);
    writeFileSync(screenFile, "");
    const env = agent === "claude" ? claudeEnv : "";
    const command = `${env}'${join(root, agent)}' '${join(root, "record.cjs")}' '${log}' '${screen.replace(/\n/g, "\r\n")}' '${screenFile}'${ompStarting ? ` -e '${join(root, "herdr-omp-agent-state.ts")}'`
      // any other omp loads no integration, also where one is installed (a PC with omp): no send waits for it to report a
      // session (composer.ts untilOmpReported), and no session is reported, after which herdr drops the manual state
      // reports `state` makes about half the time, and a queued message never sees its turn end
      : agent === "omp" ? " --no-extensions" : ""}`;
    const replacementLog = join(root, `${id}-replacement.jsonl`);
    await herdrRpc("pane.send_text", { pane_id: pane, text: replaceable === "launcher"
      ? `exec ${env}'${join(root, "node")}' '${join(root, "launcher", "claude")}' '${join(root, agent)}' '${join(root, "record.cjs")}' '${log}' '${screen.replace(/\n/g, "\r\n")}' '${screenFile}' '${replacementLog}'\n`
      : replaceable
      ? `${command}; exec ${env}'${join(root, agent)}' '${join(root, "record.cjs")}' '${replacementLog}' 'SESSION2' '${screenFile}'\n`
      : `exec ${command}\n` });
    const deadline = Date.now() + 10_000;
    while (!existsSync(log)) { if (Date.now() > deadline) throw new Error("recorder did not start"); await Bun.sleep(25); }
    // Neither an unknown program ("plain") nor an interactive shell is an agent.
    if (agent !== "plain" && agent !== "bash") {
      if (agent === "pi" && piTranscript) {
        fakePiTranscripts.set(pane, piTranscript);
        await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent, state: "working" });
        await herdrRpc("pane.report_agent_session", { pane_id: pane, source: "herdr:pi", agent, seq: piSeq++, agent_session_path: piTranscript, session_start_source: "startup" });
      } else await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent, state: "working" });
    }
    const server = createServer({ ...options, port: 0, stateDir: join(root, `state-${id}`) });
    entry.stop = server.stop;
    // the collector hears every status report from here on. On a busy PC the test's first report could otherwise reach herdr
    // before the collector's first snapshot: that snapshot would already hold it, and no pane-status would ever be sent
    await server.statusReady;
    const socket = new Socket(server.port); entry.sockets.push(socket);
    await socket.attach(pane);
    const bytes = () => readFileSync(log, "utf8").split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line) as string).join("");
    const waitBytes = async (ending: string) => {
      const deadline = Date.now() + 8_000;
      while (!bytes().endsWith(ending)) { if (Date.now() >= deadline) throw new Error(`input timeout: ${JSON.stringify(bytes())}`); await Bun.sleep(25); }
    };
    const state = async (value: string, reader = socket) => {
      // what herdr held the pane at just before this report, for a timeout below to tell whether the report could have
      // changed anything (unconfirmed: herdr may send no event for a status the pane already has) from an event the
      // server did not pass on. Frames counted from after this read: one told late for an earlier step does not count
      const before = await herdrClient.paneGet(pane, undefined, 3_000).then((info) => info.agent_status, (failure: unknown) => String(failure));
      const from = reader.seen.length;
      await herdrRpc("pane.report_agent", agent === "pi" && piTranscript
        ? { pane_id: pane, source: "herdr:pi", agent, state: value, seq: piSeq++, agent_session_path: piTranscript }
        : { pane_id: pane, source: "manual", agent, state: value });
      await reader.wait((frame) => frame.type === "pane-status" && frame.pane_id === pane && (value === "idle" || value === "unknown" ? ["idle", "done"].includes(frame.agent_status) : frame.agent_status === value), from)
        .catch(async (error: unknown) => {
          // herdr's own view of the pane when its status never came (once on CI, after a replaced process): it tells a report
          // herdr may have dropped from a status herdr took and the server did not pass on; both reads end within the test's limit
          const [told, info] = await Promise.all([
            herdrClient.paneGet(pane, undefined, 3_000).catch((failure: unknown) => String(failure)),
            herdrClient.paneProcessInfo(pane).catch(() => null),
          ]);
          const front = info?.foreground_processes?.map((entry) => ({ pid: entry.pid, argv: entry.argv?.map((arg) => basename(arg)) }));
          throw new Error(`${error instanceof Error ? error.message : String(error)}; reported ${value} as ${agent}, herdr had ${before} before it; herdr's pane: ${JSON.stringify(told)}; in front: ${JSON.stringify(front)}`, { cause: error });
        });
    };
    const showScreen = async (text: string, ending = text) => {
      const drawn = async () => (await paneRead({ paneId: pane, source: "visible", format: "ansi" })).text;
      const before = await drawn();
      writeFileSync(screenFile, text);
      const deadline = Date.now() + 5_000;
      while (await drawn() === before || !(await paneRead({ paneId: pane, source: "visible", format: "text" })).text.trimEnd().endsWith(ending.trimEnd())) {
        if (Date.now() >= deadline) throw new Error("recorder screen did not update");
        await Bun.sleep(25);
      }
    };
    const queue = async (id: number, text: string, delivery: "queue" | "hold" = "queue"): Promise<PendingMessage> => {
      socket.send({ type: "submit", id, pane_id: pane, text, payload: "unused\r", delivery });
      const answer = await socket.result(id); expect(answer.ok, JSON.stringify(answer)).toBe(true); expect(answer.pending?.request_id).toBe(id); return answer.pending;
    };
    const removed = (id: string, outcome = "sent", reader = socket) => reader.wait((frame) => frame.type === "pending-messages" && frame.pane_id === pane
      && (outcome === "held" ? frame.held?.includes(id) : frame.removed?.some((entry: any) => entry.id === id && entry.outcome === outcome)));
    const another = async (attach = true, chat = false) => { const reader = new Socket(server.port); entry.sockets.push(reader); if (attach) await reader.attach(pane, chat); else await reader.wait((frame) => frame.type === "snapshot"); return reader; };
    return { screenFile, pane, port: server.port, server, socket, bytes, waitBytes, state, showScreen, queue, removed, another, replacementLog, ompReports };
  }

  return { root, claudeEnv, active, RUN, setup, nativeRecord, holdConnect, herdrWrites, fakePiTranscripts, failedPiIdentityLookups };
}
