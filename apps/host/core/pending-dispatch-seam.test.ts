import { serialLane } from "./pending.fake.ts";
import { foregroundChoice, forgetAbsentClaudePanes } from "../agents/claude/claude-selection.ts";
import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import * as claudeStore from "../agents/claude/claude-store.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import * as codexAgent from "../agents/codex/codex.ts";
import * as herdr from "../herdr/client.ts";
import * as prompt from "../panes/command-sends.ts";
import * as processStart from "../platform/process-start.ts";
import * as served from "../runtime/capabilities.ts";
import { connectionData } from "./connections.ts";
import * as composer from "./composer.ts";
import { claudeInputReady } from "./claude-live-box.ts";
import { createPendingDelivery } from "./pending.ts";

/**
 * What a pending message's delivery (dispatchPendingText, CUTS 8.3 unit 2) does on one pane, as whole traces: each write
 * to herdr with whether its guard let it go, and what the page is told. The split hands the function its state through a
 * context object, so these cases tell apart the inputs it reads (the queue's hold and a waiting card, the lease, the
 * screen) and the keys it presses.
 */
afterEach(() => { forgetAbsentClaudePanes([]); mock.restore(); });

type Knobs = {
  agent: string; status: string; screen?: string; held?: boolean; card?: boolean; leaveOnPaste?: boolean; leaveBefore?: "text" | "keys";
  /** the queue is held, or a card comes up, at that write: the one before the Enter, or the paste */
  holdAtEnter?: boolean; cardAfterPaste?: boolean;
  /** the user typed into the pane 100 ms before, with the real settle and submit gaps and a clock that stands still */
  typedJustBefore?: boolean;
};
const NOW = 1_800_000_000_000;

function pane(knobs: Knobs) {
  const trace: string[] = [];
  const waiters: { line: string; nth: number; reached: () => void }[] = [];
  const note = (line: string) => {
    trace.push(line);
    for (const waiter of [...waiters]) if (trace.filter((seen) => seen === waiter.line).length >= waiter.nth) {
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.reached();
    }
  };
  /** resolves once `line` has come `nth` times: the test's own time limit bounds the wait */
  const until = (line: string, nth = 1): Promise<void> => {
    const reached = Promise.withResolvers<void>();
    if (trace.filter((seen) => seen === line).length >= nth) reached.resolve();
    else waiters.push({ line, nth, reached: reached.resolve });
    return reached.promise;
  };
  const now = { status: knobs.status, member: true, held: knobs.held ?? false, card: knobs.card ?? false };
  spyOn(processStart, "processStartedAtAsync").mockImplementation(async () => 1000);
  spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue("session-a");
  spyOn(claudeStore, "claudeForegroundWaiting").mockResolvedValue(null);
  spyOn(codexAgent, "paneCodexHomePlaced").mockResolvedValue({ home: "/nonexistent", placed: false });
  spyOn(prompt, "noteSubmitted").mockImplementation(() => {});
  if (knobs.typedJustBefore) {
    spyOn(Date, "now").mockReturnValue(NOW);
    spyOn(Bun, "sleep").mockImplementation(async (ms) => { note(`sleep ${Number(ms)}`); });
  }
  spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({ pane_id: "p", shell_pid: 41000, foreground_processes: [{ pid: 41001, name: knobs.agent, argv: [knobs.agent] }] }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: knobs.screen ?? "" }) as Awaited<ReturnType<typeof herdr.paneRead>>);
  // as herdrRpc writes: a guard that refuses before anything was written sends nothing and rejects as `cancelled`
  const write = (what: string, guard: (() => boolean) | undefined, before: boolean) => {
    if (before) leaves();
    const allowed = guard === undefined || guard();
    note(`${what} ${allowed ? "went" : "refused"}`);
    if (!allowed) throw new herdr.HerdrError("cancelled", "herdr write was not sent: the sender may no longer send");
  };
  spyOn(herdr, "paneSendText").mockImplementation(async (_pane, text, _socket, guard) => {
    write(`text ${JSON.stringify(text)}`, guard, knobs.leaveBefore === "text");
    if (knobs.leaveOnPaste) leaves();
    if (knobs.cardAfterPaste) now.card = true;
  });
  spyOn(herdr, "paneSendKeys").mockImplementation(async (_pane, keys, _socket, guard) => {
    if (knobs.holdAtEnter) now.held = true;
    write(`keys ${keys.join(",")}`, guard, knobs.leaveBefore === "keys");
  });
  const page = { data: connectionData({ deviceId: undefined, readOnly: false }), getBufferedAmount: () => 0,
    send: (value: string) => {
      const frame = JSON.parse(value) as { type: string; ok?: boolean; code?: string; messages?: { state: string; error?: { code: string } }[] };
      if (frame.type === "submit-result" || frame.type === "pending-result") note(`${frame.type} ${frame.ok ? "ok" : frame.code}`);
      if (frame.type === "pending-messages") note(`rows ${(frame.messages ?? []).map((row) => row.state + (row.error ? `:${row.error.code}` : "")).join(" ") || "none"}`);
      return 1;
    } };
  const { serialize, current } = serialLane();
  const delivery = createPendingDelivery({
    options: knobs.typedJustBefore ? {} : { submitDelayMs: 0 }, clients: new Set<unknown>([page]), attachments: new Map(), serialize,
    lastTyped: new Map(knobs.typedJustBefore ? [["p", NOW - 100]] : []),
    sight: () => ({ facts: () => ({ attached: true, origin: now.member, sameAttachment: true, samePty: true, sameClaim: true, claimed: now.member, member: now.member,
      ready: true, held: false, currentHeld: false, mirror: false, cols: 80 }), write: () => {} }),
    submitText: async (_pane: string, text: string) => { note(`immediate ${JSON.stringify(text)}`); },
    authorizeSocket: () => {},
    clientSnapshot: async () => ({ panes: [{ pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: knobs.agent, agent_status: now.status, focused: false, revision: 0 }] }),
    queueHeld: (_pane: string, fresh: boolean) => { note(`asked held ${fresh ? "fresh" : "last"}`); return now.held; },
    cardWaiting: () => { note("asked card"); return now.card; },
    omo: { sessionOf: () => null }, SUBMIT_DEADLINE_MS: 45_000,
    ...(knobs.typedJustBefore ? { SUBMIT_DELAY_MS: 120, TYPED_SETTLE_MS: 300 } : { SUBMIT_DELAY_MS: 0, TYPED_SETTLE_MS: 0 }),
  } as unknown as Parameters<typeof createPendingDelivery>[0]);
  function leaves() { page.data.attached.delete("p"); delivery.holdPending(page as never, "p"); now.member = false; }
  page.data.attached.set("p", { keepSize: false });
  return {
    delivery, page: page as never, trace, now, until,
    /** the pane's lane once its queued work, the drain under way included, has run */
    drained: () => current().catch(() => {}),
    queue: (text: string) => delivery.pendingFrames.submit(page as never, { type: "submit", id: 1, pane_id: "p", text, payload: text, delivery: "queue" } as never),
    rests: () => { now.status = "idle"; delivery.pending.status("p", "idle"); delivery.drainPending("p"); },
  };
}

const paste = (text: string) => `text ${JSON.stringify(`\u001b[200~${text}\u001b[201~`)} went`;

it.each(["codex", "claude"])("types a message queued for %s at rest at once: its paste, then its Enter", async (agent) => {
  const d = pane({ agent, status: "idle" });
  if (agent === "claude") await foregroundChoice("p");
  await d.queue("hello");
  await d.until("submit-result ok");
  expect(d.trace).toEqual(["asked held last", "asked card", "asked card", "asked held fresh", paste("hello"), "asked card", "asked held fresh", "asked held fresh", "keys Enter went", "submit-result ok"]);
});

it("names the check when Claude's session in front is not the one the queued message was pinned to", async () => {
  const d = pane({ agent: "claude", status: "working" });
  await foregroundChoice("p");
  await d.queue("later");
  await d.until("submit-result ok");
  // the pane's two identity reads at the rest still see the pinned session; the third read, stillInFront's foreground check, sees another
  let reads = 0;
  spyOn(claudeSessions, "claudeForegroundSession").mockImplementation(async () => (++reads > 2 ? "session-b" : "session-a"));
  const faults = spyOn(composer, "pendingFault");
  d.rests();
  await d.until("rows held:pending_target_changed");
  expect(faults.mock.results.map((result) => result.value)).toContainEqual(expect.objectContaining({ code: "pending_target_changed", check: "claude-foreground-stamp" }));
  expect(d.trace.filter((line) => line.startsWith("text"))).toEqual([]);
});

it("queues a message for an agent at work and types it at the agent's rest", async () => {
  const d = pane({ agent: "codex", status: "working" });
  await d.queue("later");
  await d.until("submit-result ok");
  d.trace.push("-- rests");
  d.rests();
  await d.until("rows none");
  expect(d.trace).toEqual(["asked held last", "asked card", "rows queued", "submit-result ok", "-- rests", "asked card", "rows sending", "asked held last", "asked card", "asked held fresh", paste("later"), "asked held last", "asked card", "asked held fresh", "asked held fresh", "keys Enter went", "rows none"]);
});

it("puts a message off at a rest while the queue is held, and types it at the rest after the hold ends", async () => {
  const d = pane({ agent: "codex", status: "working", held: true });
  await d.queue("held");
  d.rests();
  await d.until("rows queued", 2);
  d.trace.push("-- released");
  d.now.held = false;
  d.rests();
  await d.until("rows none");
  expect(d.trace).toEqual(["asked held last", "asked card", "rows queued", "submit-result ok", "asked card", "rows sending", "asked held last", "rows queued", "-- released", "asked card", "rows sending", "asked held last", "asked card", "asked held fresh", paste("held"), "asked held last", "asked card", "asked held fresh", "asked held fresh", "keys Enter went", "rows none"]);
});

it("takes no message up at a rest while a card waits, and types it at the rest after the card is answered", async () => {
  const d = pane({ agent: "codex", status: "working", card: true });
  await d.queue("card");
  await d.until("submit-result ok");
  d.rests();
  await d.drained();
  d.trace.push("-- card answered");
  d.now.card = false;
  d.rests();
  await d.until("rows none");
  expect(d.trace).toEqual(["asked held last", "asked card", "rows queued", "submit-result ok", "asked card", "-- card answered", "asked card", "rows sending", "asked held last", "asked card", "asked held fresh", paste("card"), "asked held last", "asked card", "asked held fresh", "asked held fresh", "keys Enter went", "rows none"]);
});

it("types nothing into a masked prompt", async () => {
  const d = pane({ agent: "codex", status: "idle", screen: "Password:" });
  await d.queue("secret?");
  await d.until("submit-result agent_blocked");
  expect(d.trace).toEqual(["submit-result agent_blocked"]);
});

it("presses no Enter once the page that queued the message left during its paste, and leaves the message uncertain", async () => {
  const d = pane({ agent: "codex", status: "working", leaveOnPaste: true });
  await d.queue("half");
  d.rests();
  await d.until("rows uncertain:submit_changed");
  expect(d.trace).toEqual(["asked held last", "asked card", "rows queued", "submit-result ok", "asked card", "rows sending", "asked held last", "asked card", "asked held fresh", paste("half"), "rows uncertain:pending_lease_lost", "rows uncertain:submit_changed"]);
});

it("sends a Send now into a working Claude's turn with Ctrl+Enter", async () => {
  const d = pane({ agent: "claude", status: "working" });
  await foregroundChoice("p");
  await d.queue("now");
  await d.until("submit-result ok");
  const id = d.delivery.pending.list(d.page, "p")[0]!.id;
  d.trace.push("-- send now");
  await d.delivery.pendingFrames["pending-action"](d.page, { type: "pending-action", id: 2, pane_id: "p", pending_id: id, action: "steer" } as never);
  await d.until("pending-result ok");
  expect(d.trace).toEqual(["asked held last", "asked card", "rows queued", "submit-result ok", "-- send now", "rows sending", paste("now"), "keys ctrl+enter went", "rows none", "pending-result ok"]);
});

it("only uses Claude's hidden wrap spaces for the initial Enter on the same live screen", async () => {
  const rule = "─".repeat(41);
  const rows = ["meets the edge" + " x".repeat(11), "x ".repeat(18) + "x", "x ".repeat(17) + "x", "x x x x x x"];
  const pasted = rows.join(" ");
  const screen = [rule, "❯ " + rows[0], ...rows.slice(1).map(row => "  " + row), rule, "  ⏸ manual mode on"].join("\n");
  pane({ agent: "claude", status: "idle", screen });
  await foregroundChoice("p");
  spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
  expect(await claudeInputReady("p", 41, { pasted })).toBe(true);
  expect(await claudeInputReady("p", 41, { pasted, withheld: true })).toBe(false);
  expect(await claudeInputReady("p", 41, { pasted: pasted.replace("edge ", "edge\n") })).toBe(false);
  expect(await claudeInputReady("p", 41)).toBe(false);
  spyOn(herdr, "paneRead").mockImplementation(async ({ source }) => ({
    text: source === "visible" ? "a previous viewport" : screen,
  }) as Awaited<ReturnType<typeof herdr.paneRead>>);
  expect(await claudeInputReady("p", 41, { pasted })).toBe(false);
});

for (const panel of ["one", "tabs-first", "tabs-review"]) {
  it.each(["hold", "queue"] as const)(`keeps a %s row without typing into the drawn Claude Ask panel (${panel})`, async delivery => {
    const screen = Bun.stripANSI(readFileSync(new URL(`../fixtures/claude-ask-2.1.340-${panel}-120.ansi`, import.meta.url), "utf8"));
    // over a card only herdr-core takes a queue request; a hold is taken on classic herdr too
    if (delivery === "queue") spyOn(served, "capabilities").mockReturnValue(served.HERDR_CORE);
    const d = pane({ agent: "claude", status: "working", screen, card: delivery === "queue" });
    await foregroundChoice("p");
    spyOn(herdr, "paneScrollInfo").mockResolvedValue(null);
    expect(await claudeInputReady("p", 120, { box: "❯ " })).toBe(false);
    const submit = (id: number) => d.delivery.pendingFrames.submit(d.page, { type: "submit", id, pane_id: "p", text: "later", payload: "later", delivery });
    await submit(1);
    expect(d.trace).toContain("submit-result ok");
    const rows = d.delivery.pending.list(d.page, "p");
    expect(rows).toMatchObject([{ state: delivery === "hold" ? "held" : "queued" }]);
    await d.delivery.pendingFrames["pending-action"](d.page, { type: "pending-action", id: 2, pane_id: "p", pending_id: rows[0]!.id, action: "steer" });
    expect(d.trace).toContain("pending-result agent_blocked");
    d.now.status = "blocked";
    await submit(3);
    expect(d.trace).toContain("submit-result agent_blocked");
    expect(d.trace.filter(line => /^(text|keys|immediate) /.test(line))).toEqual([]);
  });
}

it("keeps an incomplete Claude Ask review blocked even if a prior card is waiting", async () => {
  const review = Bun.stripANSI(readFileSync(new URL("../fixtures/claude-ask-2.1.340-tabs-review-120.ansi", import.meta.url), "utf8"));
  spyOn(served, "capabilities").mockReturnValue(served.HERDR_CORE);
  const d = pane({ agent: "claude", status: "working", screen: review.replace("2. Cancel", "2. Canc"), card: true });
  await foregroundChoice("p");
  await d.queue("later");
  expect(d.trace).toContain("submit-result agent_blocked");
  expect(d.delivery.pending.list(d.page, "p")).toEqual([]);
});

it("types nothing once the page left before the paste's own write", async () => {
  const d = pane({ agent: "codex", status: "idle", leaveBefore: "text" });
  await d.queue("gone");
  await d.drained();
  expect(d.trace).toEqual(["asked held last", "asked card", "asked card", "asked held fresh", paste("gone").replace(/went$/, "refused"), "submit-result pending_lease_lost"]);
});

it("presses no Enter once the page left before the Enter's own write, and calls the paste unconfirmed", async () => {
  const d = pane({ agent: "codex", status: "idle", leaveBefore: "keys" });
  await d.queue("gone");
  await d.drained();
  expect(d.trace).toEqual(["asked held last", "asked card", "asked card", "asked held fresh", paste("gone"), "asked card", "asked held fresh", "keys Enter refused", "submit-result submit_changed"]);
});

it("waits out the settle gap after the user's last key before the paste, and the submit gap before the Enter", async () => {
  const d = pane({ agent: "codex", status: "idle", typedJustBefore: true });
  await d.queue("settled");
  await d.until("submit-result ok");
  expect(d.trace).toEqual(["asked held last", "asked card", "sleep 200", "asked card", "asked held fresh", paste("settled"), "sleep 120", "asked card", "asked held fresh", "asked held fresh", "keys Enter went", "submit-result ok"]);
});

it("presses no Enter when the queue's fresh hold answers yes at the Enter's own write, and calls the paste unconfirmed", async () => {
  const d = pane({ agent: "codex", status: "idle", holdAtEnter: true });
  await d.queue("held late");
  await d.drained();
  expect(d.trace).toEqual(["asked held last", "asked card", "asked card", "asked held fresh", paste("held late"), "asked card", "asked held fresh", "asked held fresh", "keys Enter refused", "submit-result submit_changed"]);
});

it("presses no Enter when a card came up after the paste, and calls the paste unconfirmed", async () => {
  const d = pane({ agent: "codex", status: "idle", cardAfterPaste: true });
  await d.queue("carded");
  await d.drained();
  expect(d.trace).toEqual(["asked held last", "asked card", "asked card", "asked held fresh", paste("carded"), "asked card", "submit-result submit_changed"]);
});
