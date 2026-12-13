import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PI_ASK_BRIDGE_DIRECTORY, PI_ASK_EVENTS } from "../../../packages/protocol/pi-ask-bridge.ts";
import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { answerPiAskUser, bindPiAsk, piAskUserPrompt } from "../agents/pi/pi-ask-bridge.ts";
import * as pi from "../agents/pi/pi.ts";
import * as receipts from "../agents/pi/pi-delivery.ts";
import { piHandoff } from "./pi-handoff.fake.ts";
import * as client from "../herdr/client.ts";
import { createPiAskBridge } from "../integrations/pi-ask.ts";
import { paneConversation, toolOutput } from "../panes/conversation.ts";
import { conversationImage } from "../panes/transcript-images.ts";
import * as birth from "../platform/process-start.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

const unix = it.skipIf(process.platform === "win32");
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  mock.restore();
  for (const finish of cleanup.splice(0)) await finish();
});
const line = (entry: unknown) => JSON.stringify(entry) + "\n";
const message = (id: string, parentId: string | null, role: string) =>
  ({ type: "message", id, parentId, message: { role, content: [{ type: "text", text: id }] } });

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pb-"));
  mkdirSync(join(root, "sessions"));
  const path = join(root, "sessions", "test.jsonl");
  const bus = new EventEmitter();
  const bridge = createPiAskBridge({
    socketPath: join(root, PI_ASK_BRIDGE_DIRECTORY, "41001.sock"), pid: 41001,
    events: {
      on(key, cb) { bus.on(key, cb); return () => bus.off(key, cb); },
      emit(key, data) { bus.emit(key, data); },
    },
  });
  cleanup.push(async () => { await bridge.stop(); rmSync(root, { recursive: true, force: true }); });
  const prompt = message("prompt", null, "user");
  const a = message("A", "prompt", "assistant"), b = message("B", "prompt", "assistant");
  writeFileSync(path, [{ type: "session", version: 3, id: "header" }, prompt, a, b].map(line).join(""));
  let branch: Array<{ id: string }> = [];
  let missing = false;
  const select = async (...entries: Array<{ id: string }>) => {
    branch = entries.length ? [prompt, ...entries] : [];
    await bridge.start({ hasUI: true, sessionManager: { getSessionFile: () => path, getBranch: () => {
      if (missing) throw new Error("branch unavailable");
      return branch;
    } } });
  };
  await select(a);
  const processes = [{ pid: 41001, name: "pi", argv: ["pi"] }];
  const pane: HerdrPane = {
    pane_id: "p", terminal_id: "p", tab_id: "t", workspace_id: "w", focused: true, revision: 1,
    agent: "pi", cwd: root, agent_status: "working", agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path },
  };
  const snapshot = async () => ({ panes: [{ ...pane }], agents: [{ ...pane }] }) as unknown as SessionSnapshot;
  spyOn(client, "sessionSnapshot").mockImplementation(snapshot);
  spyOn(birth, "processStartedAtAsync").mockResolvedValue(1000);
  spyOn(client, "paneProcessInfo").mockResolvedValue({ pane_id: "p", shell_pid: 41000, foreground_processes: processes });
  const resolve = pi.piTranscriptPath;
  const f = { a, b, path, bus, select, pane, snapshot, leaf: () => branch.at(-1)?.id, missing: () => { missing = true; },
    add: (entry: { id: string }) => branch.push(entry), after: async () => {}, checked: false };
  const lookup = spyOn(pi, "piTranscriptPath").mockImplementation(async (id, dir, opts) => {
    const found = await resolve(id, dir, {
      ...opts, agent: pane, processes, environOf: () => [`PI_CODING_AGENT_DIR=${root}`],
      processesAfter: async () => { await f.after(); return processes; },
    });
    if (opts?.confirmExtensionSession && pane.agent_status === "idle") f.checked = true;
    return found;
  });
  return Object.assign(f, { lookup });
}

unix.each(["paste", "Enter", "ABA", "active receipt", "abandoned receipt", "early switch", "during paste",
  "admission", "admission ABA", "cold", "connected paste", "connected Enter", "connected Enter ABA",
  "capture retry", "append at final check", "append before Enter", "sibling last",
  "immediate admission", "immediate connected paste", "immediate connected Enter", "immediate stable", "immediate cold"])(
  "queued Pi %s", async (mode) => {
    const f = await fixture();
    const immediate = mode.startsWith("immediate");
    if (mode.endsWith("cold")) await f.select();
    const writes: string[] = [], frames: ServerMessage[] = [];
    const owner = {
      data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0,
      send(value: string) { frames.push(JSON.parse(value)); return 1; },
    } as unknown as Client;
    owner.data.attached.set("p", { keepSize: false });
    const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true,
      claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
    let tail: Promise<unknown> = Promise.resolve();
    const serialize = <T>(_pane: string, task: () => T | Promise<T>) => {
      const run = tail.catch(() => {}).then(task);
      tail = run;
      return run;
    };
    const delivery = createPendingDelivery({
      options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
      sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
      serialize, lastTyped: new Map(), submitText: async () => { writes.push("unpinned composer"); }, authorizeSocket: () => {}, clientSnapshot: f.snapshot,
      omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
    });
    let switched = false;
    const navigate = async () => {
      switched = true;
      await f.select(f.b);
      if (mode.endsWith("ABA")) await f.select(f.a);
    };
    let advanced = false;
    const advance = message("C", "A", "assistant");
    if (mode === "capture retry") {
      const capture = receipts.capturePiDeliveryAnchorRetrying;
      spyOn(receipts, "capturePiDeliveryAnchorRetrying").mockImplementation(async path => {
        if (advanced) return capture(path);
        appendFileSync(path, line(advance).slice(0, -1));
        const run = capture(path);
        queueMicrotask(() => { appendFileSync(path, "\n"); f.add(advance); advanced = true; });
        return run;
      });
    }
    spyOn(client, "paneRead").mockImplementation(async () => {
      if (f.checked && (mode === "append at final check" && !writes.length || mode === "append before Enter" && writes.length === 1)) {
        f.after = async () => {
          if (!advanced) { appendFileSync(f.path, line(advance)); f.add(advance); advanced = true; }
        };
      }
      if (!switched && f.checked && (mode === "paste" && !writes.length || (mode === "Enter" || mode === "ABA") && writes.length === 1)) {
        await navigate();
      }
      f.checked = false;
      return { text: "" } as Awaited<ReturnType<typeof client.paneRead>>;
    });
    const append = mode.startsWith("append") || mode === "capture retry";
    const track = append || mode.endsWith("receipt") || mode === "sibling last";
    cleanup.push(piHandoff(f.path, {
      async attach() {
        if (mode.includes("connected paste") && !writes.length || mode.includes("connected Enter") && writes.length === 1) await navigate();
      },
      write(enter) {
        writes.push(`${enter ? "Enter" : "paste"}:${f.leaf()}`);
        if (!enter && mode === "during paste") void f.select(f.b);
        if (!enter || !track) return;
        const entry = message("FOLLOWUP", mode === "abandoned receipt" ? "B" : f.leaf() ?? null, "user");
        appendFileSync(f.path, line(entry));
        if (mode !== "abandoned receipt") f.add(entry);
        if (mode === "sibling last") appendFileSync(f.path, line(message("other", "B", "assistant")));
      },
    }));
    const submit = () => delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP",
      payload: "FOLLOWUP", delivery: immediate ? "immediate" : "queue" });
    if (mode.includes("admission") || mode.endsWith("cold")) {
      const gate = Promise.withResolvers<void>();
      tail = gate.promise;
      const pending = submit();
      // Finish the actual submission lookup while the serialized writer is blocked.
      expect(f.lookup).toHaveBeenCalled();
      await f.lookup.mock.results[0]?.value;
      await navigate();
      gate.resolve();
      await pending;
    } else {
      await submit();
      if (!immediate) expect(delivery.pending.list(owner, "p")[0]?.state).toBe("queued");
    }
    if (mode === "early switch") await f.select(f.b);
    f.pane.agent_status = "idle";
    delivery.pending.status("p", "idle");
    delivery.drainPending("p");
    await serialize("p", () => {});
    await serialize("p", () => {});
    if (track || mode === "immediate stable") {
      if (append) expect(advanced).toBe(true);
      expect(writes).toHaveLength(2);
      if (!append) expect(writes).toEqual(["paste:A", "Enter:A"]);
      await delivery.reconcilePiDeliveries("p");
      const outcomes = frames.flatMap(frame => frame.type === "pending-messages" ? (frame.removed ?? []).map(x => x.outcome) : []);
      expect(outcomes.includes("consumed")).toBe(track && mode !== "abandoned receipt");
    } else {
      if (mode !== "early switch" && mode !== "during paste") expect(switched).toBe(true);
      expect(writes).toEqual(mode.includes("Enter") || mode === "ABA" || mode === "during paste" ? ["paste:A"] : []);
    }
  },
);

unix("Chat switch during foreground check of final lookup", async () => {
  const f = await fixture();
  let reads = 0;
  f.after = async () => { if (++reads === 2) await f.select(f.b); };
  const page = await paneConversation("p");
  expect(page.turns.at(-1)?.parts.at(-1)).toMatchObject({ text: "B" });
});

unix("Chat expanded tool output follows the selected leaf", async () => {
  const f = await fixture();
  const call = { type: "message", id: "call", parentId: "A", message: { role: "assistant", stopReason: "toolUse",
    content: [{ type: "toolCall", id: "read1", name: "read", arguments: { path: "demo" } }] } };
  const result = { type: "message", id: "result", parentId: "call", message: {
    role: "toolResult", toolCallId: "read1", toolName: "read", content: [
      { type: "text", text: "selected output" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAAN" },
    ],
  } };
  appendFileSync(f.path, [call, result, message("other", "B", "assistant")].map(line).join(""));
  await f.select(f.a, call, result);
  await paneConversation("p");
  expect(await toolOutput("p", "read1")).toBe("selected output");
  expect((await conversationImage("p", "pi:read1:0"))?.mediaType).toBe("image/png");
  await f.select(f.b);
  expect(await toolOutput("p", "read1")).toBeNull();
  expect(await conversationImage("p", "pi:read1:0")).toBeNull();
});

unix("A-B-A and replay of identical started event invalidates the old Pi card", async () => {
  const f = await fixture();
  const call = { type: "message", id: "open", parentId: "A", message: { role: "assistant", stopReason: "toolUse",
    content: [{ type: "toolCall", id: "ask1", name: "ask_user" }] } };
  appendFileSync(f.path, line(call));
  await f.select(f.a, call);
  const started = { version: 1, flowId: "form", createdAt: 111, toolCallId: "ask1", source: "tool",
    questions: [{ id: "q", prompt: "Proceed?", options: [{ value: "yes", label: "Yes" }] }] };
  f.bus.emit(PI_ASK_EVENTS.started, started);
  const transcript = await pi.piTranscriptPath("p");
  const bound = transcript && "path" in transcript && await bindPiAsk("p", transcript);
  if (!bound) throw new Error("Missing Pi card");
  const card = piAskUserPrompt("p", f.path, bound);
  await f.select(f.b);
  await f.select(f.a, call);
  f.bus.emit(PI_ASK_EVENTS.started, started);
  const sent: unknown[] = [];
  f.bus.on(PI_ASK_EVENTS.submit, ({ requestId, response }) => {
    sent.push(response);
    f.bus.emit(PI_ASK_EVENTS.submitResult, { requestId, ok: true });
  });
  const reply = await answerPiAskUser("p", card, { pane_id: "p", prompt_id: card.id, option_index: 0 }, new AbortController().signal);
  expect(sent).toEqual([]);
  expect(reply.response.status).toBe(409);
  // The switch could also occur after the host's rebind but before the socket receives the request.
  const submit = async (generation?: string) => (await fetch("http://localhost/v1/submit", {
    unix: bound.socket, method: "POST", body: JSON.stringify({
      flowId: started.flowId, createdAt: started.createdAt, sessionFile: bound.sessionFile, generation, response: { kind: "cancel" },
    }),
  })).json();
  expect(await submit(bound.generation)).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(await submit()).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(sent).toEqual([]);
  const current = await pi.piTranscriptPath("p");
  if (!current || !("path" in current) || !current.selection) throw new Error("Missing live selection");
  expect(await submit(current.selection.generation)).toEqual({ ok: true });
  expect(sent).toEqual([{ kind: "cancel" }]);
  await f.select(f.b);
  await f.select(f.a, call);
  f.bus.emit(PI_ASK_EVENTS.started, started);
  f.missing();
  expect(await submit()).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(sent).toHaveLength(1);
});
