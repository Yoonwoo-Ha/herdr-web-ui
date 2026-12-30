import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFrame, FRAME_AUTOMATIC_INPUT, FRAME_CLOSE, FRAME_DATA, HcConnection, makeFrameReader } from "../../../packages/hc/connection.ts";
import type { PaneInfo, SessionSnapshot } from "../../../packages/protocol/runtime-api.ts";
import { isRecord } from "../herdr/channel.ts";
import { serveWire } from "../herdr/wire.ts";
import { createAnswers } from "../herdr-core/core-wire-answers.ts";
import { PanePlaces } from "../herdr-core/core-wire-parts.ts";
import { agySelection } from "../panes/agy-selection.ts";
import { chatSent } from "../panes/command-sends.ts";
import { answerTurns, forgetPromptAsking, formsAnswered } from "../panes/prompt-askings.ts";
import { holdForLife } from "../platform/owner-guard.ts";
import { createSubmitText } from "./composer.ts";
import { type Client, connectionData } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

const question = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");
type Owner = "A" | "B";
type RecordInput = (method: string, input: string) => void;

function request(line: string) {
  const frame: unknown = JSON.parse(line);
  if (!isRecord(frame) || typeof frame["method"] !== "string") throw new TypeError("Invalid fixture request");
  return { id: frame["id"], method: frame["method"], params: frame["params"] };
}

// A framed peer, not a stub of the adapter: the lock moves while hc is answering attach,
// after admission and before the client has a channel on which to send the approval.
function peer(paneId: string, attaching: () => void, record: RecordInput, closing: () => void) {
  return new HcConnection(() => {
    const terminal = { address: paneId, state: "live", cols: 80, rows: 24 };
    const exit = Promise.withResolvers<void>();
    const stream = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    const readable = new ReadableStream<Uint8Array>({ start(controller) { stream.resolve(controller); } });
    const send = (bytes: Uint8Array) => { void stream.promise.then(controller => controller.enqueue(bytes)); };
    const frames = makeFrameReader(({ channel, kind, payload }) => {
      if (kind === FRAME_CLOSE) {
        closing();
        return send(encodeFrame(channel, FRAME_CLOSE, new Uint8Array()));
      }
      const text = new TextDecoder().decode(payload);
      if (channel !== 0) {
        if (kind === FRAME_DATA || kind === FRAME_AUTOMATIC_INPUT) record("hc.input", text);
        return;
      }
      const { id, method, params } = request(text);
      const reply = (result: object) => send(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: "2.0", id, result })));
      if (method === "terminal.get") return reply(terminal);
      if (method === "terminal.attach") {
        attaching();
        return reply({ terminal, channel: 1 });
      }
      if (method === "terminal.keys") {
        record(method, JSON.stringify(params));
        return reply({});
      }
      throw new TypeError(`Unexpected hc request: ${method}`);
    }, () => { throw new TypeError("Invalid hc frame"); });
    let hello = true;
    return {
      readable, exited: exit.promise,
      kill() { void stream.promise.then(controller => controller.close()); exit.resolve(); },
      write(bytes) {
        if (!hello) return frames(bytes);
        hello = false;
        const result = { generation: 1, framed: true, version: "0.1.23", core: { id: "c1", name: "lab" },
          methods: ["terminal.get", "terminal.attach", "terminal.keys"], features: [] };
        send(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id: 0, result })}\n`));
      },
    };
  });
}

function queueFor(pane: PaneInfo, snapshot: SessionSnapshot) {
  const id = pane.pane_id;
  const clients = new Set<Client>();
  const replies: unknown[] = [];
  const connect = (receiptResumeId?: string) => {
    const data = connectionData({ deviceId: undefined, readOnly: false });
    data.attached.set(id, { keepSize: false, receiptResumeId });
    const page: Client = { data, readyState: 1, getBufferedAmount: () => 0, send(value) {
      const reply: unknown = JSON.parse(value);
      if (isRecord(reply) && reply["type"] === "submit-result") replies.push(reply);
      return 1;
    }, close() {} };
    clients.add(page);
    return page;
  };
  let tail: Promise<unknown> = Promise.resolve();
  const settle = async () => {
    // drainPending may enqueue another drain from its finally block.
    let previous;
    do {
      previous = tail;
      await previous;
      await new Promise<void>(resolve => setImmediate(resolve));
    } while (previous !== tail);
  };
  const timing = { options: { submitDelayMs: 0, currentLifetime: () => "runtime" }, lastTyped: new Map<string, number>(), attachments: new Map(),
    SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0 };
  const submitText = createSubmitText({ ...timing, terminalAttach: async () => false, DRAFT_CLEAR_WAIT_MS: 0, DRAFT_CLEAR_POLL_MS: 0 });
  const delivery = createPendingDelivery({
    ...timing, clients, submitText, clientSnapshot: async () => snapshot,
    serialize(_pane, run) {
      const next = tail.then(run);
      // As in input.ts the submitter receives the failure, not the following turn.
      tail = next.catch(() => {});
      return next;
    },
    sight: client => ({
      origin: client, pty: pane, claim: client, write() {},
      facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
        claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 52 }),
    }),
    authorizeSocket() {}, omo: { sessionOf: () => null },
  });
  const status = async (value: "working" | "idle") => {
    pane.agent_status = value;
    delivery.pending.status(id, value);
    delivery.drainPending(id);
    await settle();
  };
  const disconnect = (page: Client) => { clients.delete(page); delivery.closeConnection(page); };
  return { delivery, connect, disconnect, status, settle, submitText, replies };
}

function fixture(dir: string) {
  const socket = join(dir, "herdr.sock");
  const id = `agy-${crypto.randomUUID()}`;
  const pane: PaneInfo = { pane_id: id, terminal_id: id, workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "idle", focused: false, revision: 0 };
  const snapshot: SessionSnapshot = { panes: [pane], layouts: [], agents: [], tabs: [], workspaces: [], protocol: 1, version: "test" };
  const sessions = { A: crypto.randomUUID(), B: crypto.randomUUID() };
  mkdirSync(join(dir, "presence"));
  for (const session of Object.values(sessions)) {
    const logs = join(dir, "brain", session, ".system_generated", "logs");
    mkdirSync(logs, { recursive: true });
    const row = { step_index: 0, type: "USER_INPUT", status: "DONE", content: session };
    writeFileSync(join(logs, "transcript_full.jsonl"), `${JSON.stringify(row)}\n`);
  }
  let release: (() => void) | undefined;
  let owner: Owner = "A";
  const move = (next: Owner) => {
    release?.();
    release = holdForLife(join(dir, "presence", `${sessions[next]}.lock`), "exclusive");
    owner = next;
  };
  const writes: string[] = [];
  const record: RecordInput = (method, text) => { writes.push(`${owner}:${method}:${text}`); };
  const hooks: { pid?: () => number; stalls?: (method: string) => boolean; read?: () => void; screen?: string; idleScreen?: () => string; closing?: () => void } = {};
  const unwritten = (screen: () => string) => {
    release?.();
    release = undefined;
    hooks.idleScreen = screen;
  };
  const lookup = (method: string) => {
    switch (method) {
      case "session.snapshot": return { snapshot };
      case "pane.get": return { pane };
      case "agent.get": return { agent: pane };
      case "pane.process_info": return { process_info: { pane_id: id, shell_pid: process.ppid,
        foreground_processes: [{ pid: hooks.pid?.() ?? process.pid, name: "agy", argv: ["agy"] }] } };
      case "pane.read": {
        const text = pane.agent_status === "blocked" ? hooks.screen ?? question : hooks.idleScreen?.() ?? "";
        hooks.read?.();
        return { read: { text } };
      }
      default: return undefined;
    }
  };
  const listener = Bun.listen<string>({ unix: socket, socket: {
    open(client) { client.data = ""; },
    data(client, chunk) {
      client.data += chunk.toString();
      if (!client.data.includes("\n")) return;
      const { id, method, params } = request(client.data);
      if (hooks.stalls?.(method)) return;
      const result = lookup(method);
      if (!result) {
        if (!isRecord(params)) throw new TypeError("Missing RPC params");
        const keys = params["keys"], text = params["text"];
        if (method === "pane.send_keys" && Array.isArray(keys)) record(method, keys.join(","));
        else if ((method === "agent.prompt" || method === "pane.send_text") && typeof text === "string") {
          record(method, text.startsWith("\x1b[200~") && text.endsWith("\x1b[201~") ? text.slice(6, -6) : text);
        } else throw new TypeError(`Unexpected RPC: ${method}`);
      }
      client.end(`${JSON.stringify({ id, result: result ?? {} })}\n`);
    },
  } });
  const withCore = async (answer: () => Promise<number>, attaching = () => move("B")) => {
    const hc = peer(id, attaching, record, () => hooks.closing?.());
    const adapter = createAnswers(hc, () => 0, () => {}, {}, () => {}, new PanePlaces(null));
    const stop = serveWire(socket, {
      subscribe() { throw new TypeError("Unexpected subscription"); },
      async call(method, params, handOff, beforeWrite) {
        const result = lookup(method);
        return result ? { result } : adapter({ method, params, handOff, beforeWrite });
      },
    });
    try { return await answer(); }
    finally { stop(); hc.close(); }
  };
  const close = () => {
    listener.stop(true);
    release?.();
    forgetPromptAsking(id);
    answerTurns.delete(id);
    formsAnswered.delete(id);
    chatSent.delete(id);
  };
  return { socket, id, pane, hooks, move, unwritten, owner: () => owner, writes, withCore, close, ...queueFor(pane, snapshot) };
}

export type Fixture = ReturnType<typeof fixture>;

export async function withOwner(run: (fixture: Fixture) => Promise<void>, options?: { fresh?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "agy-"));
  const previous = process.env.HERDR_SOCKET;
  try {
    const f = fixture(dir);
    process.env.HERDR_SOCKET = f.socket;
    try {
      if (!options?.fresh) {
        f.move("A");
        if (!await agySelection(f.id)) throw new TypeError("Fixture owner A not found");
      }
      await run(f);
    } finally { f.close(); }
  } finally {
    if (previous === undefined) delete process.env.HERDR_SOCKET;
    else process.env.HERDR_SOCKET = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}
