// Send now on a working agy (#4325): the queue's paste and Enter put the message in agy's own queue, drawn as
// `▸ <text> (alt+m to send immediately)` above its input box, and alt+m sends it into the turn at work. The real
// createPendingDelivery, PendingInputs and interruptCodexSteering, with herdr's client faked as in
// pending-turn-gate.test.ts. `on.keys` is what herdr and agy do as a key lands; `on.read` runs at each screen read.
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as agyStore from "../agents/agy/agy-store.ts";
import * as herdr from "../herdr/client.ts";
import * as agy from "../panes/agy-selection.ts";
import * as processStart from "../platform/process-start.ts";
import { connectionData } from "./connections.ts";
import { createPendingDelivery, FIRST_MESSAGE_OWNER } from "./pending.ts";

afterEach(() => { mock.restore(); });

type Row = { id: string; state: string; text: string; error?: { code: string } };
const BAR = "─".repeat(52);
const agyScreen = (queued: string[]) => `● Running (sleep 15; echo two) (ctrl+o to expand)\n⣷  Running command...\n${queued.join("\n")}\n${BAR}\n>\n${BAR}\n  Press up to edit queued messages\n`;
const queuedRow = (text: string) => `▸ ${text} (alt+m to send immediately)`;

function pane() {
  spyOn(agyStore, "resolveAgyStore").mockResolvedValue(null);
  spyOn(agyStore, "agyVisit").mockReturnValue("first");
  const selection = spyOn(agy, "agySelection").mockResolvedValue("first");
  const typed: string[] = [];
  const now = { status: "working", screen: agyScreen([]) };
  const on: { keys?: ((keys: string[]) => void) | undefined; read?: (count: number) => void } = {};
  let reads = 0;
  spyOn(processStart, "processStartedAtAsync").mockImplementation(async () => 1000);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: "agy", argv: ["agy"] }] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  spyOn(herdr, "paneRead").mockImplementation(async () => { on.read?.(++reads); return { text: now.screen } as Awaited<ReturnType<typeof herdr.paneRead>>; });
  // as herdrRpc does: the guard is asked right before the write, and a refused write sends nothing
  const refused = (guard?: () => boolean): void => { if (guard && !guard()) throw new herdr.HerdrError("cancelled", "the write was withheld"); };
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard) => { refused(guard); typed.push(text.replace("\u001b[200~", "paste:").replace("\u001b[201~", "")); });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard) => { refused(guard); typed.push(keys.join(",")); on.keys?.(keys); });
  const page = { data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0, send: () => 1 };
  let tail: Promise<unknown> = Promise.resolve();
  const serialize = <T,>(_pane: string, run: () => T | Promise<T>): Promise<T> => { const next = tail.catch(() => {}).then(run); tail = next; return next; };
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set<unknown>([page]), attachments: new Map(), serialize, lastTyped: new Map(),
    sight: () => ({ facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true,
      ready: true, held: false, currentHeld: false, mirror: false, cols: 52 }), write: () => {} }),
    submitText: async () => { typed.push("immediate"); },
    authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: now.status, focused: false, revision: 0 }] }),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
  const settled = async () => {
    for (let turn = 0; turn < 20; turn++) {
      for (let before: unknown; before !== tail;) { before = tail; await tail.catch(() => {}); }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  page.data.attached.set("p", { keepSize: false });
  /** what status.ts does with a status event of herdr's: pending.status, then drainPending */
  const event = (status: "working" | "idle"): void => { delivery.pending.status("p", status); delivery.drainPending("p"); };
  let id = 0;
  const queue = async (text: string): Promise<void> => { await delivery.pendingFrames.submit(page as never, { type: "submit", id: ++id, pane_id: "p", text, payload: text, delivery: "queue" } as never); };
  const rows = (): string[] => (delivery.pending.list(page as never, "p") as Row[]).map((row) => `${row.text} ${row.state}`);
  const results: { ok: boolean; code?: string }[] = [];
  page.send = ((raw: string) => {
    const frame = JSON.parse(raw) as { type?: string; ok?: boolean; code?: string };
    if (frame.type === "pending-result") results.push({ ok: frame.ok!, ...(frame.code ? { code: frame.code } : {}) });
    return 1;
  }) as never;
  const sendNow = (text: string): Promise<void> => {
    const row = (delivery.pending.list(page as never, "p") as Row[]).find((candidate) => candidate.text === text);
    if (!row) throw new Error(`no row ${text}`);
    return delivery.pendingFrames["pending-action"](page as never, { type: "pending-action", id: ++id, pane_id: "p", pending_id: row.id, action: "steer" } as never);
  };
  /** agy after the queue's Enter: the message waits in its own queue until alt+m; `status`, herdr's reading from then on */
  const queuesOnEnter = (text: string, status?: string): void => {
    on.keys = (keys) => {
      if (keys.includes("Enter")) { now.screen = agyScreen([queuedRow(text)]); if (status) now.status = status; }
      if (keys.includes("alt+m")) now.screen = agyScreen([]);
    };
  };
  /** the screen reads after the Send now's Enter: the first is the steering read's pendingContext, the second its noMaskedPrompt */
  const afterEnter = (run: (read: number) => void): void => {
    let entered = 0;
    const keys = on.keys;
    on.keys = (pressed) => { keys?.(pressed); if (pressed.includes("Enter")) entered = reads; };
    on.read = (count) => { if (entered > 0) run(count - entered); };
  };
  return { delivery, page, typed, now, on, settled, event, queue, rows, results, sendNow, queuesOnEnter, afterEnter, selection };
}

it.each(["", "\nGemini 4 Neon (High) · Auto · ctx 26% · 5h 4%"])("hands a follow-up to Agy's queue with one Enter (custom status %p)", async extra => {
  const d = pane();
  d.now.screen = agyScreen([]).replace("Press up to edit queued messages", "esc to cancel     Gemini 4 Neon · high").trimEnd() + extra;
  d.queuesOnEnter("X");
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "X", payload: "X",
    delivery: "queue", queue_agent: "agy", agent_only: true });
  expect(d.typed).toEqual(["paste:X", "Enter"]);
  expect(d.rows()).toEqual([]);
});

describe("Send now on a working agy (#4325)", () => {
  it.each([false, true])("confirms native explicit input accepted on Enter while background work keeps agy working (#6516, stale queued row: %s)", async (staleRow) => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-"));
    const path = join(root, "transcript_full.jsonl");
    const text = "큐 상태 체크";
    const record = (index: number) => `${JSON.stringify({ step_index: index, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nbackground timer active\n</ADDITIONAL_METADATA>` })}\n`;
    try {
      // An identical earlier prompt is not this send's receipt.
      writeFileSync(path, record(0));
      const d = pane();
      spyOn(agyStore, "resolveAgyStore").mockResolvedValue({ root, session: "session", path, pid: 41001, started: "1000" });
      d.event("working");
      await d.queue(text);
      d.on.keys = (keys) => {
        if (keys.includes("Enter")) {
          appendFileSync(path, record(1));
          if (staleRow) d.now.screen = agyScreen([queuedRow(text)]);
        }
      };
      await d.sendNow(text);
      await d.settled();
      expect(d.now.status).toBe("working");
      expect(d.results.at(-1)).toEqual({ ok: true });
      expect(d.rows()).toEqual([]);
      expect(d.typed).toEqual([`paste:${text}`, "Enter"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each(["race", "partial"])("does not press Alt+M on a stale queue row while the receipt changes (%s)", async (mode) => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-append-"));
    const path = join(root, "transcript_full.jsonl");
    const response = JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", content: "Checking." });
    try {
      writeFileSync(path, "");
      const d = pane();
      const store = { root, session: "session", path, pid: 41001, started: "1000" };
      let entered = false;
      let checks = 0;
      spyOn(agyStore, "resolveAgyStore").mockImplementation(async () => {
        if (entered) {
          checks++;
          if (mode === "race" && checks === 2) appendFileSync(path, response + "\n");
          if (mode === "partial" && checks === 3) appendFileSync(path, "\n");
        }
        return store;
      });
      d.event("working");
      await d.queue("X");
      d.on.keys = (keys) => {
        if (!keys.includes("Enter")) return;
        entered = true;
        d.now.screen = agyScreen([queuedRow("X")]);
        appendFileSync(path, JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "X" }) + "\n");
        if (mode === "partial") appendFileSync(path, response);
      };
      await d.sendNow("X");
      expect(d.typed).toEqual(["paste:X", "Enter"]);
      expect(d.results.at(-1)).toEqual({ ok: true });
      expect(d.rows()).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("keeps Send now uncertain after a same-length rewrite during the receipt read", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-rewrite-"));
    const path = join(root, "transcript_full.jsonl");
    const input = (content: string) => JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content }) + "\n";
    try {
      writeFileSync(path, "");
      const d = pane();
      const store = { root, session: "session", path, pid: 41001, started: "1000" };
      const resolve = spyOn(agyStore, "resolveAgyStore").mockResolvedValue(store);
      d.event("working");
      await d.queue("X");
      d.on.keys = keys => {
        if (!keys.includes("Enter")) return;
        d.now.screen = agyScreen([queuedRow("X")]);
        appendFileSync(path, input("Y"));
        resolve.mockResolvedValueOnce(store).mockImplementationOnce(async () => {
          // The reader sampled Y. Change only its content on the same inode before it checks the metadata.
          writeFileSync(path, input("X"), { flag: "r+" });
          utimesSync(path, 1, 1);
          return store;
        });
      };
      await d.sendNow("X");
      expect(d.results.at(-1)).toEqual({ ok: false, code: "submit_changed" });
      expect(d.rows()).toEqual(["X uncertain"]);
      expect(d.typed).toEqual(["paste:X", "Enter"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("accepts the native receipt when completion changes status during the awaited receipt read", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-status-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, "");
      const d = pane();
      const store = { root, session: "session", path, pid: 41001, started: "1000" };
      let entered = false;
      let receiptReads = 0;
      spyOn(agyStore, "resolveAgyStore").mockImplementation(async () => {
        if (entered && ++receiptReads === 2) {
          // Completion lands at the post-suffix process/store recheck, not before the fresh screen read.
          d.now.status = "idle";
          d.event("idle");
        }
        return store;
      });
      d.event("working");
      await d.queue("X");
      d.on.keys = (keys) => {
        if (keys.includes("Enter")) {
          entered = true;
          appendFileSync(path, `${JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "X" })}\n`);
        }
      };
      await d.sendNow("X");
      await d.settled();
      expect(d.now.status).toBe("idle");
      expect(d.results.at(-1)).toEqual({ ok: true });
      expect(d.rows()).toEqual([]);
      expect(d.typed).toEqual(["paste:X", "Enter"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("withholds alt+m when a draft appears during the awaited native receipt probe", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-draft-race-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, "");
      const d = pane();
      const store = { root, session: "session", path, pid: 41001, started: "1000" };
      let entered = false;
      spyOn(agyStore, "resolveAgyStore").mockImplementation(async () => {
        // This runs after steering's fresh screen read. Status, process and lease do not change.
        if (entered) d.now.screen = agyScreen([queuedRow("X")]).replace("\n>\n", "\n> another client's unfinished draft\n");
        return store;
      });
      d.event("working");
      await d.queue("X");
      d.on.keys = (keys) => {
        if (keys.includes("Enter")) {
          entered = true;
          d.now.screen = agyScreen([queuedRow("X")]);
        }
      };
      await d.sendNow("X");
      await d.settled();
      expect(d.typed).toEqual(["paste:X", "Enter"]);
      expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
      expect(d.rows()).toEqual(["X uncertain"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("does not count an identical append before Enter reaches the terminal", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-before-enter-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, "");
      const d = pane();
      spyOn(agyStore, "resolveAgyStore").mockResolvedValue({ root, session: "session", path, pid: 41001, started: "1000" });
      d.event("working");
      await d.queue("X");
      spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
        if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "selection changed");
        if (keys.includes("Enter")) {
          appendFileSync(path, JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "X" }) + "\n");
        }
        if (guard && !guard()) throw new herdr.HerdrError("cancelled", "write withheld");
        d.typed.push(keys.join(","));
      });
      await d.sendNow("X");
      expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
      expect(d.rows()).toEqual(["X uncertain"]);
      expect(d.typed).toEqual(["paste:X", "Enter"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("does not acknowledge an identical pre-existing native input without a new append", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-old-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, `${JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "X" })}\n`);
      const d = pane();
      spyOn(agyStore, "resolveAgyStore").mockResolvedValue({ root, session: "session", path, pid: 41001, started: "1000" });
      d.event("working");
      await d.queue("X");
      await d.sendNow("X");
      await d.settled();
      expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
      expect(d.rows()).toEqual(["X uncertain"]);
      expect(d.typed).toEqual(["paste:X", "Enter"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("matches the literal submitted mention-closing space, not the unshaped display text", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-shaped-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, "");
      const d = pane();
      spyOn(agyStore, "resolveAgyStore").mockResolvedValue({ root, session: "session", path, pid: 41001, started: "1000" });
      d.event("working");
      await d.queue("inspect @file");
      d.on.keys = (keys) => {
        if (keys.includes("Enter")) appendFileSync(path, `${JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "<USER_REQUEST>\ninspect @file \n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>" })}\n`);
      };
      await d.sendNow("inspect @file");
      await d.settled();
      expect(d.results.at(-1)).toEqual({ ok: true });
      expect(d.rows()).toEqual([]);
      expect(d.typed).toEqual(["paste:inspect @file ", "Enter"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rechecks the lease after awaited native capture before committing Enter", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-capture-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, "");
      const d = pane();
      const store = { root, session: "session", path, pid: 41001, started: "1000" };
      spyOn(agyStore, "resolveAgyStore").mockResolvedValueOnce(store).mockImplementationOnce(async () => {
        d.delivery.holdPending(d.page as never, "p");
        return store;
      });
      d.event("working");
      await d.queue("X");
      await d.sendNow("X");
      await d.settled();
      expect(d.results.at(-1)?.ok).toBe(false);
      expect(d.typed).toEqual(["paste:X"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  for (const phase of ["learning", "binding"]) {
    it(`holds the launched message after losing ownership during ${phase}, even when it returns`, async () => {
      const d = pane();
      d.event("working");
      await d.delivery.queueFirstMessage("p", "FIRST", "agy", d.page.data.connectionId);
      await d.settled();
      const rows = () => d.delivery.pending.list(FIRST_MESSAGE_OWNER, "p");
      expect(rows()[0]?.state).toBe("queued");
      if (phase === "binding") d.selection.mockResolvedValueOnce("first");
      d.selection.mockResolvedValueOnce(null);
      d.now.status = "idle";
      d.event("idle");
      await d.settled();
      expect(rows()[0]).toMatchObject({ state: "held", error: { code: "pending_target_changed" } });
      d.event("idle");
      await d.settled();
      expect(rows()[0]?.state).toBe("held");
      expect(d.typed).toEqual([]);
    });
  }
  for (const next of ["second", null]) {
    it(`withholds queued input when the same agy process ${next ? "switches conversation" : "loses ownership"}`, async () => {
      const d = pane();
      d.event("working");
      await d.queue("X");
      d.selection.mockResolvedValue(next);
      d.queuesOnEnter("X");
      await d.sendNow("X");
      expect(d.typed).toEqual([]);
      expect(d.results.at(-1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    });
  }
  it("types the message, its Enter, then alt+m once its queued row shows, and the next queued message waits for the turn", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    await d.queue("Y");
    d.queuesOnEnter("X");
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter", "alt+m"]);
    expect(d.results.at(-1)).toEqual({ ok: true });
    expect(d.rows()).toEqual(["Y queued"]);
    // a ready right after the Send now may be the end of a turn that X's Enter did not join: the queue waits for X's own turn
    d.on.keys = undefined;
    d.now.status = "idle"; d.event("idle");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter", "alt+m"]);
    d.now.status = "working"; d.event("working");
    d.now.status = "idle"; d.event("idle");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter", "alt+m", "paste:Y", "Enter"]);
  });

  it.each(["idle", "blocked", "idle then working"])("holds Alt+M if agy's status changes during the receipt check (%s)", async (status) => {
    const root = mkdtempSync(join(tmpdir(), "agy-send-now-event-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, "");
      const d = pane();
      let entered = false;
      spyOn(agyStore, "resolveAgyStore").mockImplementation(async () => {
        if (entered) {
          entered = false;
          d.delivery.pending.status("p", status === "blocked" ? "blocked" : "idle");
          if (status === "idle then working") d.delivery.pending.status("p", "working");
        }
        return { root, session: "session", path, pid: 41001, started: "1000" };
      });
      d.event("working");
      await d.queue("X");
      d.on.keys = (keys) => {
        if (!keys.includes("Enter")) return;
        entered = true;
        d.now.screen = agyScreen([queuedRow("X")]);
      };
      await d.sendNow("X");
      expect(d.typed).toEqual(["paste:X", "Enter"]);
      expect(d.results.at(-1)).toEqual({ ok: false, code: "submit_changed" });
      expect(d.rows()).toEqual(["X uncertain"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("withholds alt+m when the pane's status moved during the read before it", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.queuesOnEnter("X");
    // herdr's status event lands during the loop's last screen read: agy's turn ended, or a dialog came up
    d.afterEnter((read) => { if (read === 2) d.delivery.pending.status("p", "idle"); });
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: false, code: "submit_changed" });
    expect(d.rows()).toEqual(["X uncertain"]);
  });

  it("withholds alt+m once the page left the pane during the read before it", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.queuesOnEnter("X");
    d.afterEnter((read) => { if (read === 2) d.delivery.holdPending(d.page as never, "p"); });
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)?.ok).toBe(false);
  });

  it("presses nothing on an agy that shows a dialog after the Enter", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.queuesOnEnter("X", "blocked");
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: false, code: "submit_changed" });
  });

  it.each(["partial", "unchanged", "accepted"])("requires a receipt if Agy goes idle during capture before Enter (%s)", async (mode) => {
    const root = mkdtempSync(join(tmpdir(), "agy-idle-capture-"));
    const path = join(root, "transcript_full.jsonl");
    try {
      writeFileSync(path, mode === "partial" ? "{" : "");
      const d = pane();
      d.event("working");
      await d.queue("X");
      spyOn(agyStore, "resolveAgyStore").mockImplementation(async () => {
        d.now.status = "idle";
        return { root, session: "session", path, pid: 41001, started: "1000" };
      });
      d.on.keys = (keys) => {
        if (mode === "accepted" && keys.includes("Enter")) {
          appendFileSync(path, JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: "X" }) + "\n");
        }
      };
      await d.sendNow("X");
      expect(d.typed).toEqual(["paste:X", "Enter"]);
      expect(d.results.at(-1)).toEqual(mode === "accepted" ? { ok: true } : { ok: false, code: "submit_changed" });
      expect(d.rows()).toEqual(mode === "accepted" ? [] : ["X uncertain"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("sends normally when Agy is already idle before receipt tracking starts", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.now.status = "idle";
    await d.sendNow("X");
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: true });
    expect(d.rows()).toEqual([]);
  });

  it("keeps Send now unconfirmed when Agy goes to done without a receipt", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.queuesOnEnter("X", "done");
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: false, code: "submit_changed" });
    expect(d.rows()).toEqual(["X uncertain"]);
    d.now.status = "idle"; d.event("idle");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("presses nothing while a draft sits in agy's input box, which alt+m would send at once too", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    // someone types into agy's own terminal right after the Enter
    d.on.keys = (keys) => { if (keys.includes("Enter")) d.now.screen = agyScreen([queuedRow("X")]).replace("\n>\n", "\n> not finished yet\n"); };
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    expect(d.rows()).toEqual(["X uncertain"]);
  });

  it("presses nothing for a row of another message, and says the send was not confirmed as sent now", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.on.keys = (keys) => { if (keys.includes("Enter")) d.now.screen = agyScreen([queuedRow("something else")]); };
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
  });

  // agy holds what Enter queues while its turn waits on a subagent or a background task (its changelog: "Waiting on ...",
  // "Send Now still sends right away"), and draws its subagents' rows above its prompt box: a queued row Ovis does not
  // find where it reads it gets no alt+m, and the message waits in agy's own queue. The row says so, never a silent sent
  it("keeps the row, not confirmed as sent now, when agy still works and its queued row is not where Ovis reads it", async () => {
    const d = pane();
    d.event("working");
    await d.queue("X");
    d.on.keys = (keys) => { if (keys.includes("Enter")) d.now.screen = agyScreen([queuedRow("X"), "  ● apk-builder · Running · Gemini 4 Neon"]); };
    await d.sendNow("X");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    expect(d.rows()).toEqual(["X uncertain"]);
    // nothing more is typed by itself: the message is agy's to send now
    d.on.keys = undefined;
    d.now.status = "idle"; d.event("idle");
    await d.settled();
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });
});
