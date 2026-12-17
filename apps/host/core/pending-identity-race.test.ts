import { foregroundChoice, forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";
import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import * as client from "../herdr/client.ts";
import * as opencode from "../panes/opencode-native.ts";
import * as pi from "../agents/pi/pi.ts";
import { heldToPiLookup } from "../agents/pi/pi-lookup.fake.ts";
import * as piDelivery from "../agents/pi/pi-delivery.ts";
import * as processStart from "../platform/process-start.ts";
import { connectionData, type Client } from "./connections.ts";
import { createPendingDelivery } from "./pending.ts";

afterEach(() => { forgetAbsentClaudePanes([]); mock.restore(); });

type PendingFrame = Extract<ServerMessage, { type: "pending-messages" }>;

const allowWrite = async (guard?: () => boolean, confirm?: () => Promise<boolean>) => {
  if ((confirm && !await confirm()) || (guard && !guard())) throw new client.HerdrError("cancelled", "write cancelled");
};

it.each([
  { hold: "birth", label: "the birth read before the paste", writes: [] as string[], state: "held" },
  { hold: "birth after paste", label: "the birth read before Enter", writes: ["paste 41001"] as string[], state: "uncertain" },
  { hold: "screen", label: "the screen read before the paste", writes: [] as string[], state: "held" },
  { hold: "catalog", label: "the catalog read before the paste", writes: [] as string[], state: "held" },
])("keeps a queued message from an agent that replaces its target during $label", async ({ hold, writes: expected, state }) => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<PendingFrame>();
  const writes: string[] = [];
  let draining = false;
  // An unresolved Pi lookup adds foreground reads. Stop at the actual drain or paste boundary.
  const pause = async () => { draining = false; reached.resolve(); await release.promise; };
  let foreground = [{ pid: 41001, name: "gjc", argv: ["gjc"] }];
  spyOn(processStart, "processStartedAtAsync").mockImplementation(async (pid: number) => {
    if (draining && hold === (writes.length ? "birth after paste" : "birth")) await pause();
    return pid === 41001 ? 1_000 : 2_000;
  });
  spyOn(client, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: foreground }));
  spyOn(client, "paneRead").mockImplementation(async () => {
    if (draining && hold === "screen") await pause();
    return { text: "" } as Awaited<ReturnType<typeof client.paneRead>>;
  });
  const skillsToType = opencode.openCodeSkillsToType;
  spyOn(opencode, "openCodeSkillsToType").mockImplementation(async (...args: Parameters<typeof skillsToType>) => {
    if (draining && hold === "catalog") await pause();
    return await skillsToType(...args);
  });
  spyOn(client, "paneSendText").mockImplementation(async (_pane, _text, _socket, guard, confirm) => {
    await allowWrite(guard, confirm);
    writes.push(`paste ${foreground[0]!.pid}`);
  });
  spyOn(client, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
    await allowWrite(guard, confirm);
    writes.push(`${keys.join("+")} ${foreground[0]!.pid}`);
  });

  const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "gjc", agent_status: "working", cwd: "/tmp", focused: false, revision: 0 } as HerdrPane;
  const lookup = Promise.withResolvers<typeof pane>();
  spyOn(client, "agentGet").mockReturnValue(lookup.promise);
  const owner = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: (value: string) => {
      const frame = JSON.parse(value) as ServerMessage;
      if (frame.type === "pending-messages" && (frame.removed?.length || frame.messages.some((message) => message.state === "held" || message.state === "uncertain"))) settled.resolve(frame);
      return 1;
    },
  } as Client;
  owner.data.attached.set("p", { keepSize: false });
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(_pane: string, task: () => T | Promise<T>): Promise<T> => { const run = tail.catch(() => {}).then(task); tail = run; return run; };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
    sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
    serialize, lastTyped: new Map(), submitText: async () => {}, authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ ...pane }] }) as unknown as SessionSnapshot,
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 1_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  });

  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", delivery: "queue" });
  lookup.resolve(pane);
  draining = true;
  pane.agent_status = "idle";
  delivery.pending.status("p", "idle");
  delivery.drainPending("p");
  await reached.promise;
  foreground = [{ pid: 41002, name: "gjc", argv: ["gjc"] }];
  release.resolve();
  const frame = await settled.promise;

  expect(writes).toEqual(expected);
  expect(frame.removed ?? []).toEqual([]);
  expect(frame.messages.map((message) => message.state)).toEqual([state]);
});

// Claude moves to another session in the same process (/clear, /resume, a `claude attach` job's state rewritten): its
// PID stays in front, so only the session it names tells the message's target went (#2279). `misses` reads after the
// switch find no session, as a record caught while being rewritten does, before `to` is read.
it.each([
  { when: "box", to: "A", misses: 0, label: "a stable input-box read (control)", writes: ["paste", "Enter"] as string[], state: "removed" },
  { when: "box", to: "B", misses: 0, label: "the input-box read before the paste, to a readable session", writes: [] as string[], state: "held" },
  { when: "box", to: null, misses: 0, label: "the input-box read before the paste, to an unreadable session", writes: [] as string[], state: "held" },
  { when: "box", to: "A", misses: 1, label: "the input-box read before the paste, unreadable for one read", writes: [] as string[], state: "held" },
  { when: "paste", to: "B", misses: 0, label: "the paste, to a readable session", writes: ["paste"] as string[], state: "uncertain" },
  { when: "paste", to: null, misses: 0, label: "the paste, to an unreadable session", writes: ["paste"] as string[], state: "uncertain" },
  { when: "paste", to: "A", misses: 1, label: "the paste, unreadable for one read", writes: ["paste"] as string[], state: "uncertain" },
  { when: "after check", to: "B", misses: 0, label: "the process read that closes the last check before the paste", writes: [] as string[], state: "held" },
  { when: "replaced before paste", to: "A", misses: 0, label: "the last session read before the paste, to another process", writes: [] as string[], state: "held" },
  { when: "replaced before Enter", to: "A", misses: 0, label: "the last session read before Enter, to another process", writes: ["paste"] as string[], state: "uncertain" },
  { when: "enter", to: "B", misses: 0, label: "the screen read before Enter, to a readable session", writes: ["paste"] as string[], state: "uncertain" },
  { when: "enter", to: null, misses: 0, label: "the screen read before Enter, to an unreadable session", writes: ["paste"] as string[], state: "uncertain" },
  { when: "enter", to: "A", misses: 1, label: "the screen read before Enter, unreadable for one read", writes: ["paste"] as string[], state: "uncertain" },
])("keeps a queued Claude message from another session the same process switched to during $label (#2279)", async ({ when, to, misses: miss, writes: expected, state }) => {
  const settled = Promise.withResolvers<PendingFrame>();
  let session: string | null = "A";
  let misses = 0;
  const sessionReads = spyOn(claudeSessions, "claudeForegroundSession").mockImplementation(async () => {
    if (boxReads >= 3 && !pasted) checked = true;
    const closing = when === "replaced before paste" ? boxReads >= 3 && !pasted && ++lookups === 1
      : when === "replaced before Enter" && pasted && ++lookups === 2;
    if (closing) foreground = [{ pid: 41002, name: "claude", argv: ["claude"] }];
    if (misses > 0) { misses--; return null; }
    return session;
  });
  const switchSession = (): void => { session = to; misses = miss; };
  spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1_000);
  let pasted = false;
  let boxReads = 0;
  let lookups = 0;
  let foreground = [{ pid: 41001, name: "claude", argv: ["claude"] }];
  let checked = false;
  const afterCheck = (): void => { if (when === "after check" && checked && !pasted && session === "A") switchSession(); };
  spyOn(client, "paneProcessInfo").mockImplementation(async () => {
    afterCheck();
    return { pane_id: "p", shell_pid: 41000, foreground_processes: foreground };
  });
  let afterPaste = 0;
  spyOn(client, "paneRead").mockImplementation(async () => {
    afterCheck();
    if (!pasted && ++boxReads === 3 && when === "box") switchSession();
    if (when === "enter" && pasted && ++afterPaste === 1) switchSession();
    return { text: "" } as Awaited<ReturnType<typeof client.paneRead>>;
  });
  const writes: string[] = [];
  spyOn(client, "paneSendText").mockImplementation(async (_id, _text, _socket, guard, confirm) => {
    await allowWrite(guard, confirm);
    writes.push("paste");
    pasted = true;
    if (when === "paste") switchSession();
  });
  spyOn(client, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => { await allowWrite(guard, confirm); writes.push(...keys); });

  const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "claude", agent_status: "working", cwd: "/tmp", focused: false, revision: 0 } as HerdrPane;
  const owner = {
    data: connectionData({ deviceId: undefined, readOnly: false }),
    getBufferedAmount: () => 0,
    send: (value: string) => {
      const frame = JSON.parse(value) as ServerMessage;
      if (frame.type === "pending-messages" && (frame.removed?.length || frame.messages.some((message) => message.state === "held" || message.state === "uncertain"))) settled.resolve(frame);
      return 1;
    },
  } as Client;
  owner.data.attached.set("p", { keepSize: false });
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(_pane: string, task: () => T | Promise<T>): Promise<T> => { const run = tail.catch(() => {}).then(task); tail = run; return run; };
  const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
    sight: (() => ({ facts: () => facts, write: () => {} })) as unknown as Parameters<typeof createPendingDelivery>[0]["sight"],
    serialize, lastTyped: new Map(), submitText: async () => {}, authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ ...pane }] }) as unknown as SessionSnapshot,
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 1_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  });

  await foregroundChoice("p");
  await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", delivery: "queue" });
  expect(delivery.pending.list(owner, "p")).toMatchObject([{ state: "queued" }]);
  expect(sessionReads).toHaveBeenCalled();
  pane.agent_status = "idle";
  delivery.pending.status("p", "idle");
  delivery.drainPending("p");
  const frame = await settled.promise;

  expect(writes).toEqual(expected);
  if (state === "removed") expect(frame.removed ?? []).toHaveLength(1);
  else {
    expect(frame.removed ?? []).toEqual([]);
    expect(frame.messages.map((message) => message.state)).toEqual([state]);
  }
});

it.each(["blocked", "working", "queue held", "foreground changed", "foreground disappeared", "lease lost", "unchanged", "same-process Pi session changed #4232", "Pi switched during paste #4232",
  "Pi enqueue session unknown", "idle Pi enqueue session unknown", "workspace first message changes Pi session",
   "workspace first message has no Pi session proof", "foreground changes during Pi proof", "Pi backend session evidence disappears",
   "Pi retry session still unknown", "Pi retry session changes during paste", "Pi owner closed during enqueue proof",
   "Pi owner detached during enqueue proof", "reported Pi navigates before paste", "reported Pi navigates during paste",
   "reported Pi loses its live branch", "reported Pi loses only its native report"] as const)(
  "rechecks queued Pi delivery when capture retries and the pane becomes %s", async (change) => {
    const root = mkdtempSync(join(tmpdir(), "ovis-pi-capture-race-"));
    try {
      const path = join(root, "session.jsonl");
      writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: "session" }) + "\n"
        + JSON.stringify({ type: "message", id: "base", parentId: null, message: { role: "assistant", content: [] } }));
      const pane: Pick<HerdrPane, "pane_id" | "terminal_id" | "agent" | "agent_status" | "agent_session"> = { pane_id: "p", terminal_id: "p", agent: "pi", agent_status: "working" };
      const reported = change.startsWith("reported Pi");
      if (change === "Pi backend session evidence disappears" || reported) {
        pane.agent_session = { agent: "pi", source: "herdr:pi", kind: "path", value: path };
      }
      const frames: ServerMessage[] = [], writes: string[] = [];
      const settled = Promise.withResolvers<void>();
      const owner = {
        data: connectionData({ deviceId: undefined, readOnly: false }),
        getBufferedAmount: () => 0,
        send: (value: string) => {
          const frame = JSON.parse(value) as ServerMessage;
          frames.push(frame);
          if (frame.type === "pending-messages" && (frame.removed?.length
            || frame.messages.some((message) => message.state === "uncertain" || message.state === "held"))) settled.resolve();
          return 1;
        },
      } as Client;
      owner.data.attached.set("p", { keepSize: false });
      let foreground = [{ pid: 41001, name: "pi" }], held = false;
      const facts = { attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true, ready: true, held: false, currentHeld: false, mirror: false, cols: 120 };
      spyOn(processStart, "processStartedAtAsync").mockResolvedValue(1_000);
      spyOn(client, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: foreground }));
      spyOn(client, "paneRead").mockResolvedValue({ text: "" } as Awaited<ReturnType<typeof client.paneRead>>);
      spyOn(client, "paneSendText").mockImplementation(async (_pane, _text, _socket, guard, confirm) => {
        if ((confirm && !await confirm()) || (guard && !guard())) throw new client.HerdrError("cancelled", "Input guard refused the paste");
        writes.push("paste");
        if (change === "reported Pi navigates during paste") navigate();
        if (change === "Pi switched during paste #4232" || change === "Pi retry session changes during paste") switchSession();
      });
      spyOn(client, "paneSendKeys").mockImplementation(async (_pane, keys, _options, allowed, confirm) => {
        if ((confirm && !await confirm()) || (allowed && !allowed())) throw new client.HerdrError("cancelled", "Input guard refused the key");
        writes.push(...keys);
      });
      const written = statSync(path, { bigint: true });
      const file = { path, agentDir: null, identity: `${written.dev}:${written.ino}` };
      const original = { ...file, selection: { generation: "original", leaf: "base" } };
      let answer: Awaited<ReturnType<typeof pi.piTranscriptPath>> = original;
      // what the extension proves now, held to what the real lookup refuses (herdr's record is the pane's)
      const lookup = (options: pi.PiTranscriptOptions | undefined, found: typeof answer) =>
        heldToPiLookup(options, async () => ({ ...pane }) as HerdrPane, found);
      const resolved = spyOn(pi, "piTranscriptPath").mockImplementation(async (_pane, _dir, options) => lookup(options, answer));
      function navigate(): void {
        answer = { ...file, selection: { generation: "returned", leaf: "base" } };
      }
      const capture = piDelivery.capturePiDeliveryAnchorRetrying;
      let waits = 0;
      spyOn(piDelivery, "capturePiDeliveryAnchorRetrying").mockImplementation((file, allowMissing, expected) =>
        capture(file, allowMissing, expected, piDelivery.capturePiDeliveryAnchorAttempt, async () => {
          waits++;
          appendFileSync(path, "\n");
          if (change === "blocked" || change === "working") pane.agent_status = change;
          if (change === "queue held") held = true;
          if (change === "foreground changed") foreground = [{ pid: 41002, name: "pi" }];
          if (change === "foreground disappeared") foreground = [];
          if (change === "lease lost") facts.samePty = false;
        }));
      let tail: Promise<unknown> = Promise.resolve();
      const serialize = <T>(_pane: string, task: () => T | Promise<T>): Promise<T> => { const run = tail.catch(() => {}).then(task); tail = run; return run; };
      const delivery = createPendingDelivery({
        options: { submitDelayMs: 0 }, clients: new Set([owner]), attachments: new Map(),
        sight: () => ({ origin: null, pty: null, claim: null, facts: () => facts, write: () => {} }),
        serialize, lastTyped: new Map(), submitText: async () => {}, authorizeSocket: () => {},
        clientSnapshot: async () => ({ panes: [{ ...pane }] }) as SessionSnapshot,
        queueHeld: () => held, omo: { sessionOf: () => null },
        SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
      });

      function switchSession(): void {
        const other = join(root, "second.jsonl");
        writeFileSync(other, JSON.stringify({ type: "session", version: 3, id: "second" }) + "\n");
        const next = statSync(other, { bigint: true });
        answer = { path: other, agentDir: null, identity: `${next.dev}:${next.ino}`, selection: { generation: "second", leaf: "second" } };
      }

      const retry = change === "Pi retry session still unknown" || change === "Pi retry session changes during paste";
      const unknown = retry || change === "Pi enqueue session unknown" || change === "idle Pi enqueue session unknown"
        || change === "workspace first message has no Pi session proof";
      const first = change === "workspace first message changes Pi session" || change === "workspace first message has no Pi session proof";
      if (unknown) resolved.mockResolvedValueOnce(null);
      if (change === "Pi owner closed during enqueue proof") {
        resolved.mockImplementationOnce(async (_pane, _dir, options) => {
          delivery.closeConnection(owner);
          return lookup(options, original);
        });
      }
      // the page detaches from the pane (terminalFrames.detach: holdPending, then the claim goes) while the open
      // connection's submit waits on the Pi session proof, after its last lease check
      if (change === "Pi owner detached during enqueue proof") {
        resolved.mockImplementationOnce(async (_pane, _dir, options) => {
          delivery.holdPending(owner, "p");
          owner.data.attached.delete("p");
          facts.member = facts.claimed = facts.sameClaim = false;
          return lookup(options, original);
        });
      }
      if (change === "idle Pi enqueue session unknown") pane.agent_status = "idle";
      if (first) {
        await delivery.queueFirstMessage("p", "FIRST", "pi", owner.data.connectionId, 41001);
      } else {
        await delivery.pendingFrames.submit(owner, { type: "submit", id: 1, pane_id: "p", text: "FOLLOWUP", payload: "FOLLOWUP", delivery: "queue" });
      }
      if (change === "Pi owner closed during enqueue proof" || change === "Pi owner detached during enqueue proof") {
        expect(delivery.pending.list(owner, "p")).toMatchObject([{ state: "held" }]);
        expect(writes).toEqual([]);
        return;
      }
      if (change === "same-process Pi session changed #4232" || (unknown && !retry) || first) switchSession();
      if (change === "Pi backend session evidence disappears") {
        delete pane.agent_session;
        switchSession();
      }
      if (change === "reported Pi navigates before paste") navigate();
      if (change === "reported Pi loses its live branch") answer = file;
      if (change === "reported Pi loses only its native report") delete pane.agent_session;
      if (change === "foreground changes during Pi proof") resolved.mockImplementationOnce(async (_pane, _dir, options) => {
        foreground = [{ pid: 41002, name: "pi" }];
        return lookup(options, original);
      });
      pane.agent_status = "idle";
      delivery.pending.status("p", "idle");
      delivery.drainPending("p");
      await settled.promise;
      await serialize("p", () => {});

      if (change === "same-process Pi session changed #4232" || first || unknown || (reported && change !== "reported Pi navigates during paste")
        || change === "foreground changes during Pi proof" || change === "Pi backend session evidence disappears") {
        expect(writes).toEqual([]);
        const observed = first
          ? frames.flatMap((frame) => frame.type === "pending-messages" ? frame.messages.filter((message) => message.text === "FIRST") : []).at(-1)
          : delivery.pending.list(owner, "p")[0];
        expect(observed).toMatchObject({
          state: "held",
          error: { code: unknown ? "input_not_ready" : "pending_target_changed" },
        });
        if (change === "Pi enqueue session unknown") {
          await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: observed!.id, action: "steer" });
          expect(writes).toEqual(["paste", "Enter"]);
        }
        if (retry) {
          if (change === "Pi retry session still unknown") answer = null;
          await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: observed!.id, action: "steer" });
          const switched = change === "Pi retry session changes during paste";
          expect(writes).toEqual(switched ? ["paste"] : []);
          expect(delivery.pending.list(owner, "p")).toMatchObject([switched
            ? { state: "uncertain", error: { code: "submit_changed" } }
            : { state: "held", error: { code: "input_not_ready" } }]);
        }
        if (change === "workspace first message has no Pi session proof") {
          await delivery.pendingFrames["pending-action"](owner, { type: "pending-action", id: 2, pane_id: "p", pending_id: observed!.id, action: "discard" });
          expect(frames).toContainEqual(expect.objectContaining({ type: "pending-result", id: 2, ok: true }));
          expect(writes).toEqual([]);
        }
        return;
      }
      if (change === "Pi switched during paste #4232" || change === "reported Pi navigates during paste") {
        expect(writes).toEqual(["paste"]);
        expect(delivery.pending.list(owner, "p")).toMatchObject([{ state: "uncertain", error: { code: "submit_changed" } }]);
        return;
      }

      expect(waits).toBe(1);
      expect(writes).toEqual(change === "unchanged" ? ["paste", "Enter"] : ["paste"]);
      if (change !== "unchanged") {
        expect(delivery.pending.list(owner, "p")).toMatchObject([{ state: "uncertain", error: { code: "submit_changed" } }]);
        expect(frames.flatMap((frame) => frame.type === "pending-messages" ? frame.removed ?? [] : [])).toEqual([]);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
