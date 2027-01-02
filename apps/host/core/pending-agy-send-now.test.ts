import { serialLane } from "./pending.fake.ts";
// Send now on a working agy (#4325): the queue's paste and Enter put the message in agy's own queue, drawn as
// `▸ <text> (alt+m to send immediately)` above its input box, and alt+m sends it into the turn at work. The real
// createPendingDelivery, PendingInputs and interruptCodexSteering, with herdr's client faked as in
// pending-turn-gate.test.ts. `on.keys` is what herdr and agy do as a key lands; `on.read` runs at each screen read.
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { appendFileSync, utimesSync, writeFileSync } from "node:fs";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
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
  const resolve = spyOn(agyStore, "resolveAgyStore").mockResolvedValue(null);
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
  const { serialize, settled } = serialLane();
  const delivery = createPendingDelivery({
    options: { submitDelayMs: 0 }, clients: new Set<unknown>([page]), attachments: new Map(), serialize, lastTyped: new Map(),
    sight: () => ({ facts: () => ({ attached: true, origin: true, sameAttachment: true, samePty: true, sameClaim: true, claimed: true, member: true,
      ready: true, held: false, currentHeld: false, mirror: false, cols: 52 }), write: () => {} }),
    submitText: async () => { typed.push("immediate"); },
    authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: now.status, focused: false, revision: 0 }] }),
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000, SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0,
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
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
  /** what server-core's transcriptChanged runs once the conversation monitor sees the pane's ledger change */
  const transcriptChanged = async (): Promise<void> => {
    await Promise.all([delivery.reconcilePiDeliveries("p"), delivery.reconcileCodexDeliveries("p"), delivery.reconcileAgyDeliveries("p")]);
    await settled();
  };
  return { resolve, delivery, page, typed, now, on, settled, event, queue, rows, results, sendNow, queuesOnEnter, afterEnter, selection, transcriptChanged };
}

// 1.6.7 writes `press ↑` where it wrote `Press up`
it.each(["esc to cancel", "Press up to edit queued messages", "press ↑ to edit queued messages"].flatMap(hint => ["", "\nGemini 4 Neon (High) · Auto · ctx 26% · 5h 4%"].map(extra => [hint, extra] as const)))("hands a follow-up to Agy's queue with one Enter (%p, custom status %p)", async (hint, extra) => {
  const d = pane();
  d.now.screen = agyScreen([]).replace("Press up to edit queued messages", `${hint}     Gemini 4 Neon · high`).trimEnd() + extra;
  d.queuesOnEnter("X");
  await d.delivery.pendingFrames.submit(d.page as never, { type: "submit", id: 1, pane_id: "p", text: "X", payload: "X",
    delivery: "queue", queue_agent: "agy", agent_only: true });
  expect(d.typed).toEqual(["paste:X", "Enter"]);
  expect(d.rows()).toEqual([]);
});

describe("Send now on a working agy (#4325)", () => {
  const folder = tempFolders("agy-send-now-");
  afterEach(folder.removeAll);

  // agy stamps every step it records, to the second
  const input = (content: string, index = 0) =>
    JSON.stringify({ step_index: index, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content, created_at: new Date().toISOString() }) + "\n";

  function receipt(initial = "") {
    const root = folder();
    const path = join(root, "transcript_full.jsonl");
    writeFileSync(path, initial);
    const d = pane();
    const store = { root, session: "session", path, pid: 41001, started: "1000" };
    return { d, store, path };
  }

  it.each([false, true])("confirms native explicit input accepted on Enter while background work keeps agy working (#6516, stale queued row: %s)", async (staleRow) => {
    const text = "큐 상태 체크";
    const record = (index: number) => input(`<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nbackground timer active\n</ADDITIONAL_METADATA>`, index);
    // An identical earlier prompt is not this send's receipt.
    const { d, store, path } = receipt(record(0));
    d.resolve.mockResolvedValue(store);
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
  });

  it.each(["race", "partial"])("does not press Alt+M on a stale queue row while the receipt changes (%s)", async (mode) => {
    const response = JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", content: "Checking." });
    const { d, store, path } = receipt();
    let entered = false;
    let checks = 0;
    d.resolve.mockImplementation(async () => {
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
      appendFileSync(path, input("X"));
      if (mode === "partial") appendFileSync(path, response);
    };
    await d.sendNow("X");
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual({ ok: true });
    expect(d.rows()).toEqual([]);
  });

  it("keeps Send now uncertain after a same-length rewrite during the receipt read", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    d.on.keys = keys => {
      if (!keys.includes("Enter")) return;
      d.now.screen = agyScreen([queuedRow("X")]);
      appendFileSync(path, input("Y"));
      d.resolve.mockResolvedValueOnce(store).mockImplementationOnce(async () => {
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
  });

  it("accepts the native receipt when completion changes status during the awaited receipt read", async () => {
    const { d, store, path } = receipt();
    let entered = false;
    let receiptReads = 0;
    d.resolve.mockImplementation(async () => {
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
        appendFileSync(path, input("X"));
      }
    };
    await d.sendNow("X");
    await d.settled();
    expect(d.now.status).toBe("idle");
    expect(d.results.at(-1)).toEqual({ ok: true });
    expect(d.rows()).toEqual([]);
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("withholds alt+m when a draft appears during the awaited native receipt probe", async () => {
    const { d, store } = receipt();
    let entered = false;
    d.resolve.mockImplementation(async () => {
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
  });

  it("does not count an identical append before Enter reaches the terminal", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard, confirm) => {
      if (confirm && !await confirm()) throw new herdr.HerdrError("cancelled", "selection changed");
      if (keys.includes("Enter")) {
        appendFileSync(path, input("X"));
      }
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "write withheld");
      d.typed.push(keys.join(","));
    });
    await d.sendNow("X");
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    expect(d.rows()).toEqual(["X uncertain"]);
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("does not acknowledge an identical pre-existing native input without a new append", async () => {
    const { d, store } = receipt(input("X"));
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    await d.sendNow("X");
    await d.settled();
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    expect(d.rows()).toEqual(["X uncertain"]);
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("matches the literal submitted mention-closing space, not the unshaped display text", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("inspect @file");
    d.on.keys = (keys) => {
      if (keys.includes("Enter")) appendFileSync(path, input("<USER_REQUEST>\ninspect @file \n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>"));
    };
    await d.sendNow("inspect @file");
    await d.settled();
    expect(d.results.at(-1)).toEqual({ ok: true });
    expect(d.rows()).toEqual([]);
    expect(d.typed).toEqual(["paste:inspect @file ", "Enter"]);
  });

  it("rechecks the lease after awaited native capture before committing Enter", async () => {
    const { d, store } = receipt();
    d.resolve.mockResolvedValueOnce(store).mockImplementationOnce(async () => {
      d.delivery.holdPending(d.page as never, "p");
      return store;
    });
    d.event("working");
    await d.queue("X");
    await d.sendNow("X");
    await d.settled();
    expect(d.results.at(-1)?.ok).toBe(false);
    expect(d.typed).toEqual(["paste:X"]);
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
    const { d, store } = receipt();
    let entered = false;
    d.resolve.mockImplementation(async () => {
      if (entered) {
        entered = false;
        d.delivery.pending.status("p", status === "blocked" ? "blocked" : "idle");
        if (status === "idle then working") d.delivery.pending.status("p", "working");
      }
      return store;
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
    const { d, store, path } = receipt(mode === "partial" ? "{" : "");
    d.event("working");
    await d.queue("X");
    d.resolve.mockImplementation(async () => {
      d.now.status = "idle";
      return store;
    });
    d.on.keys = (keys) => {
      if (mode === "accepted" && keys.includes("Enter")) {
        appendFileSync(path, input("X"));
      }
    };
    await d.sendNow("X");
    expect(d.typed).toEqual(["paste:X", "Enter"]);
    expect(d.results.at(-1)).toEqual(mode === "accepted" ? { ok: true } : { ok: false, code: "submit_changed" });
    expect(d.rows()).toEqual(mode === "accepted" ? [] : ["X uncertain"]);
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

  // `"queuedMessages": "send-immediately"` (#6898): agy takes the message off its box at Enter and draws no queued row,
  // but records its USER_INPUT only when the tool call at work ends, seconds after the steering window gave up
  const step = (type: string, index: number) => JSON.stringify({ step_index: index, type, content: "Checking." }) + "\n";

  it.each([false, true])("settles the row once agy records the input after its tool call ends (#6898, own step before Enter: %p)", async (stepFirst) => {
    const { d, store, path } = receipt(input("an earlier request"));
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard) => {
      // agy can write a step of its own between the capture and the Enter's write
      if (stepFirst && keys.includes("Enter")) appendFileSync(path, step("PLANNER_RESPONSE", 1));
      if (guard && !guard()) throw new herdr.HerdrError("cancelled", "write withheld");
      d.typed.push(keys.join(","));
    });
    const [row] = d.delivery.pending.list(d.page as never, "p") as Row[];
    await d.sendNow("X");
    await d.settled();
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    expect(d.rows()).toEqual(["X uncertain"]);
    // the tool call ends: agy records the input it took, then works on it
    appendFileSync(path, input("X", 2) + step("PLANNER_RESPONSE", 3));
    await d.transcriptChanged();
    expect(d.rows()).toEqual([]);
    expect(d.delivery.pending.outcome(d.page as never, "p", row!.id)).toBe("consumed");
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("settles two identical Send now rows one record each, in the order they were sent (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    await d.queue("X");
    const [first, second] = (d.delivery.pending.list(d.page as never, "p") as Row[]).map((row) => row.id);
    for (const [at, id] of [first!, second!].entries()) {
      await d.delivery.pendingFrames["pending-action"](d.page as never, { type: "pending-action", id: 100 + at, pane_id: "p", pending_id: id, action: "steer" } as never);
      await d.settled();
    }
    expect(d.results.slice(-2)).toEqual([{ ok: false, code: "agy_send_now_queued" }, { ok: false, code: "agy_send_now_queued" }]);
    expect(d.rows()).toEqual(["X uncertain", "X uncertain"]);
    // one record is one send's: the first one sent
    appendFileSync(path, input("X", 0));
    await d.transcriptChanged();
    expect((d.delivery.pending.list(d.page as never, "p") as Row[]).map((row) => row.id)).toEqual([second!]);
    appendFileSync(path, input("X", 1) + step("PLANNER_RESPONSE", 2));
    await d.transcriptChanged();
    expect(d.rows()).toEqual([]);
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:X", "Enter"]);
  });

  it("leaves the row for review when an input typed in agy's own terminal is recorded first (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    await d.sendNow("X");
    await d.settled();
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    appendFileSync(path, input("typed in the terminal", 0) + input("X", 1));
    await d.transcriptChanged();
    expect(d.rows()).toEqual(["X uncertain"]);
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("keeps a message agy really queued until agy records it, and types nothing more (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await d.queue("X");
    d.on.keys = (keys) => { if (keys.includes("Enter")) d.now.screen = agyScreen([queuedRow("X"), "  ● apk-builder · Running · Gemini 4 Neon"]); };
    await d.sendNow("X");
    await d.settled();
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    // agy goes on with its turn: its own steps are no receipt
    appendFileSync(path, step("PLANNER_RESPONSE", 0) + step("GENERIC", 1));
    await d.transcriptChanged();
    expect(d.rows()).toEqual(["X uncertain"]);
    // ready, agy sends what it queued
    d.on.keys = undefined;
    d.now.status = "idle"; d.event("idle");
    appendFileSync(path, input("X", 2));
    await d.transcriptChanged();
    expect(d.rows()).toEqual([]);
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  // A receipt follows its row (#6898): it claims no record once that row is no longer held for it.
  const queuedSendNow = async (d: ReturnType<typeof pane>): Promise<string> => {
    await d.queue("X");
    const row = (d.delivery.pending.list(d.page as never, "p") as Row[]).find((candidate) => candidate.state === "queued")!;
    await d.delivery.pendingFrames["pending-action"](d.page as never, { type: "pending-action", id: 900 + d.results.length, pane_id: "p", pending_id: row.id, action: "steer" } as never);
    await d.settled();
    expect(d.results.at(-1)).toEqual({ ok: false, code: "agy_send_now_queued" });
    return row.id;
  };
  const rowsOf = (d: ReturnType<typeof pane>, paneId: string): string[] =>
    (d.delivery.pending.list(d.page as never, paneId) as Row[]).map((row) => `${row.id} ${row.state}`);

  it("drops a waiting receipt when herdr moves its pane, so it claims no record under the old id (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    const moved = await queuedSendNow(d);
    d.delivery.movePendingPane("p", "q");
    d.event("working");
    // the old id's next Send now of the same text, which the record that comes is the first input after
    const next = await queuedSendNow(d);
    appendFileSync(path, input("X", 0));
    await d.transcriptChanged();
    await d.delivery.reconcileAgyDeliveries("q");
    await d.settled();
    expect(rowsOf(d, "p")).toEqual([]);
    expect(d.delivery.pending.outcome(d.page as never, "p", next)).toBe("consumed");
    // the moved row's visit was the old id's: it waits for review under the new id
    expect(rowsOf(d, "q")).toEqual([`${moved} uncertain`]);
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:X", "Enter"]);
  });

  it("drops a waiting receipt when its pane ends: the row stays for review (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    const id = await queuedSendNow(d);
    d.delivery.holdPendingPane("p", { code: "pane_not_found", message: "The pane ended; its pending messages were not sent" });
    appendFileSync(path, input("X", 0));
    await d.transcriptChanged();
    expect(rowsOf(d, "p")).toEqual([`${id} uncertain`]);
    expect(d.typed).toEqual(["paste:X", "Enter"]);
  });

  it("drops a waiting receipt when the terminal server is replaced, so it claims no later record (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    await queuedSendNow(d);
    // status.ts: lifetime.register(pending, input => input.replaced(holdPendingPane))
    d.delivery.pending.replaced((paneId, fault) => d.delivery.holdPendingPane(paneId, fault));
    d.event("working");
    const next = await queuedSendNow(d);
    appendFileSync(path, input("X", 0));
    await d.transcriptChanged();
    expect(rowsOf(d, "p")).toEqual([]);
    expect(d.delivery.pending.outcome(d.page as never, "p", next)).toBe("consumed");
  });

  it("drops the receipt of a row discarded before its record came, so it claims nothing (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    const discarded = await queuedSendNow(d);
    await d.delivery.pendingFrames["pending-action"](d.page as never, { type: "pending-action", id: 990, pane_id: "p", pending_id: discarded, action: "discard" } as never);
    expect(d.results.at(-1)).toEqual({ ok: true });
    const next = await queuedSendNow(d);
    appendFileSync(path, input("X", 0));
    await d.transcriptChanged();
    expect(rowsOf(d, "p")).toEqual([]);
    expect(d.delivery.pending.outcome(d.page as never, "p", next)).toBe("consumed");
    expect(d.typed).toEqual(["paste:X", "Enter", "paste:X", "Enter"]);
  });

  it("keeps the receipt through a ledger read that could not be made, and settles the row on the next (#6898)", async () => {
    const { d, store, path } = receipt();
    d.resolve.mockResolvedValue(store);
    d.event("working");
    const id = await queuedSendNow(d);
    appendFileSync(path, input("X", 0));
    // the process lookup outlasts the read's 250 ms budget once: the clock moves past it during the lookup
    let late: { mockRestore: () => void } | undefined;
    d.resolve.mockImplementationOnce(async () => { late = spyOn(Date, "now").mockReturnValue(Date.now() + 1000); return store; });
    await d.transcriptChanged();
    late?.mockRestore();
    expect(rowsOf(d, "p")).toEqual([`${id} uncertain`]);
    await d.transcriptChanged();
    expect(rowsOf(d, "p")).toEqual([]);
    expect(d.delivery.pending.outcome(d.page as never, "p", id)).toBe("consumed");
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
