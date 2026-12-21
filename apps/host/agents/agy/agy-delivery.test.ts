import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import * as stores from "./agy-store.ts";
import { AgyDeliveries, agyDeliveryAccepted, captureAgyDelivery, checkAgyDeliveryStart } from "./agy-delivery.ts";

const pane = { pane_id: "p", agent: "agy" } as HerdrPane;
const roots: string[] = [];
const text = "큐 상태 체크";
// agy stamps every step it records, to the second
/** one stamp for every record of a run, later than any capture in it: a record written twice (once to the ledger, once as
 * the expectation) must read the same, which a stamp taken at each call did not across a millisecond */
const STAMPED = new Date(Date.now() + 3_600_000).toISOString();
const record = (step_index: number, values: Record<string, unknown> = {}) => `${JSON.stringify({ step_index, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: text, created_at: STAMPED, ...values })}\n`;
const envelope = (request: string) => `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nbackground timer active\n</ADDITIONAL_METADATA>`;

afterEach(async () => {
  mock.restore();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function ledger(initial = record(0)) {
  const root = await mkdtemp(join(tmpdir(), "agy-delivery-"));
  roots.push(root);
  const path = join(root, "transcript_full.jsonl");
  await writeFile(path, initial);
  const store = { root, session: "session", path, pid: 41001, started: "1000" };
  const resolve = spyOn(stores, "resolveAgyStore").mockResolvedValue(store);
  const visit = spyOn(stores, "agyVisit").mockReturnValue("first");
  const capture = async () => {
    const anchor = await captureAgyDelivery(pane);
    if (!anchor) throw new Error("Expected a native ledger anchor");
    return anchor;
  };
  return { root, path, initial, store, resolve, visit, capture };
}

describe("Agy's native Enter receipt", () => {
  it("requires a new append, unwraps native metadata, and permits the following response", async () => {
    const log = await ledger(record(0, { content: envelope(text) }));
    const anchor = await log.capture();
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
    await appendFile(log.path, record(1, { content: envelope(text) }) + record(2, { type: "PLANNER_RESPONSE", content: "Checking the queue." }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
  });

  it("compares exact submitted whitespace rather than the compact display", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { content: envelope("큐상태체크") }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("keeps an unchanged native receipt provable on repeated probes but rejects a same-size rewrite", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { content: envelope(text) }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
    // The prompt still matches and byte length is unchanged: only the observed suffix binding rejects this.
    await writeFile(log.path, log.initial + record(1, { content: envelope(text).replace("active", "paused") }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it.each([
    ["non-explicit source", { source: "SYSTEM" }],
    ["unfinished input", { status: "RUNNING" }],
    ["scrollback-shaped response", { type: "PLANNER_RESPONSE" }],
    ["different user text", { content: "another request" }],
    ["non-text input", { content: { text } }],
  ] as const)("does not accept %s", async (_name, values) => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, values));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it.each([text, "another request"])("rejects multiple user prompts even when a prompt matches (%s)", async (second) => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1) + record(2, { content: second }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  // Agy keeps writing its own steps while it works (#6898). Only what can be another client's input rejects the receipt.
  it("keeps the receipt across agy's own step written before Enter", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { type: "PLANNER_RESPONSE", content: "Checking." }));
    checkAgyDeliveryStart(anchor);
    await appendFile(log.path, record(2, { content: envelope(text) }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
  });

  it.each([
    ["the same input from another client", record(1)],
    ["an input after agy's own step", record(1, { type: "PLANNER_RESPONSE" }) + record(2, { content: "another request" })],
    ["a record still being written", record(1, { type: "PLANNER_RESPONSE" }).slice(0, -1)],
  ])("rejects the receipt at Enter after %s", async (_name, before) => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, before);
    checkAgyDeliveryStart(anchor);
    await appendFile(log.path, `${before.endsWith("\n") ? "" : "\n"}${record(3)}`);
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it.each(["replaced", "truncated", "rewritten"] as const)("rejects the receipt at Enter on a ledger %s before it", async (change) => {
    const log = await ledger(record(0, { type: "GENERIC", content: "background update" }));
    const anchor = await log.capture();
    if (change === "replaced") {
      await rename(log.path, join(log.root, "old.jsonl"));
      await writeFile(log.path, log.initial + record(1, { type: "PLANNER_RESPONSE" }));
    } else if (change === "truncated") await truncate(log.path, 0);
    else await writeFile(log.path, log.initial.replace("background", "foreground"));
    checkAgyDeliveryStart(anchor);
    await appendFile(log.path, record(2));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("rejects a step written before Enter that is rewritten into an input after the write guard", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { type: "PLANNER_RESPONSE", content: "Checking." }));
    checkAgyDeliveryStart(anchor);
    await writeFile(log.path, log.initial + record(1) + record(2, { type: "PLANNER_RESPONSE", content: "Checking." }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("waits for the complete appended line, including anything after a matching prompt", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    const response = record(2, { type: "PLANNER_RESPONSE", content: "Checking." });
    await appendFile(log.path, record(1) + response.slice(0, -1));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe("retry");
    await appendFile(log.path, "\n");
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
  });

  it("does not turn a partial pre-Enter prompt into a new receipt", async () => {
    await ledger(record(0).slice(0, -1));
    expect(await captureAgyDelivery(pane)).toBeNull();
  });

  it("rejects malformed appended records even after the matching prompt", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1) + "{invalid}\n");
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it.each(["pid", "started", "path"] as const)("rejects a changed store %s before or after reading the suffix", async (field) => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1));
    const changed = { ...log.store, [field]: field === "pid" ? 41002 : "changed" };
    log.resolve.mockResolvedValueOnce(log.store).mockResolvedValueOnce(changed);
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
    const fresh = await log.capture();
    await appendFile(log.path, record(2));
    log.resolve.mockResolvedValueOnce(changed);
    expect(await agyDeliveryAccepted(pane, fresh, text)).toBe(false);
  });

  it("refuses a capture that changes conversation during its awaited read", async () => {
    const log = await ledger();
    log.resolve.mockResolvedValueOnce(log.store).mockResolvedValueOnce({ ...log.store, started: "new-process" });
    expect(await captureAgyDelivery(pane)).toBeNull();
  });

  it("rejects a matching receipt if the same store belongs to a new visit after reading the suffix", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1));
    log.resolve.mockResolvedValueOnce(log.store).mockImplementationOnce(async () => {
      log.visit.mockReturnValue("second");
      return log.store;
    });
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("requires a stable visit while capturing the ledger", async () => {
    const log = await ledger();
    log.visit.mockReturnValueOnce(undefined);
    expect(await captureAgyDelivery(pane)).toBeNull();
    log.visit.mockReturnValueOnce("first").mockReturnValue("second");
    expect(await captureAgyDelivery(pane)).toBeNull();
  });

  it("requires an available process-bound store for capture and acknowledgement", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1));
    log.resolve.mockResolvedValue(null);
    expect(await captureAgyDelivery(pane)).toBeNull();
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("rejects replacement with a byte-identical prefix and matching append", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await rename(log.path, join(log.root, "old.jsonl"));
    await writeFile(log.path, log.initial + record(1));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("refuses a path replaced during the post-read store check", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1));
    log.resolve.mockResolvedValueOnce(log.store).mockImplementationOnce(async () => {
      await rename(log.path, join(log.root, "old.jsonl"));
      await writeFile(log.path, log.initial + record(1));
      return log.store;
    });
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("rejects truncation and an appended step-index rewind", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await truncate(log.path, 0);
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
    await writeFile(log.path, log.initial);
    const fresh = await log.capture();
    await appendFile(log.path, record(0));
    expect(await agyDeliveryAccepted(pane, fresh, text)).toBe(false);
  });

  it("detects edits in older interior bytes even when the boundary tail is preserved", async () => {
    const initial = record(0, { type: "GENERIC", content: "a".repeat(70_000) })
      + record(1, { type: "GENERIC", content: "b".repeat(70_000) })
      + record(2, { type: "GENERIC", content: "tail" });
    const log = await ledger(initial);
    const anchor = await log.capture();
    const changed = initial.replace("b".repeat(100), "c".repeat(100));
    await writeFile(log.path, changed + record(3));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("rejects rewriting a previously observed suffix before a later matching input", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { type: "GENERIC", content: "first" }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
    await writeFile(log.path, log.initial + record(1, { type: "GENERIC", content: "other" }) + record(2));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("retries a native append racing the post-read identity check without resending", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1));
    log.resolve.mockResolvedValueOnce(log.store).mockImplementationOnce(async () => {
      // Real bytes arrive while the helper awaits the process/store recheck, after its suffix read.
      await appendFile(log.path, record(2, { type: "PLANNER_RESPONSE", content: "Checking." }));
      return log.store;
    });
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe("retry");
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
  });

  it("fails closed on a valid native append exceeding the read budget", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { type: "GENERIC", content: "x".repeat(512 * 1024) }) + record(2));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("bounds parsing when many small native steps precede the receipt", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    const steps = Array.from({ length: 2048 }, (_, index) => record(index + 1, { type: "GENERIC", content: "background update" })).join("");
    await appendFile(log.path, steps + record(2049));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
  });

  it("refuses an oversized but otherwise complete pre-Enter ledger", async () => {
    await ledger(record(0, { type: "GENERIC", content: "x".repeat(16 * 1024 * 1024) }) + record(1));
    expect(await captureAgyDelivery(pane)).toBeNull();
  });

  it("refuses a nonregular final path", async () => {
    const log = await ledger();
    await rm(log.path);
    await mkdir(log.path);
    expect(await captureAgyDelivery(pane)).toBeNull();
  });

  it.skipIf(process.platform === "win32")("does not follow a final-path symlink at capture or acknowledgement", async () => {
    const log = await ledger();
    const anchor = await log.capture();
    const target = join(log.root, "target.jsonl");
    await rename(log.path, target);
    await appendFile(target, record(1));
    await symlink(target, log.path);
    expect(await captureAgyDelivery(pane)).toBeNull();
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
    expect(await readFile(target, "utf8")).toBe(log.initial + record(1));
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO without waiting for a writer", async () => {
    const log = await ledger();
    await rm(log.path);
    expect(spawnSync("mkfifo", [log.path]).status).toBe(0);
    expect(await captureAgyDelivery(pane)).toBeNull();
  });
});

// Send now rows agy recorded only after their steering window (#6898): one record confirms one row, in send order.
describe("Agy sends waiting for their own record", () => {
  it("confirms identical sends one record each, in the order they were sent", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "first");
    deliveries.track("p", await log.capture(), text, "second");
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    await appendFile(log.path, record(1));
    expect(await deliveries.reconcile("p", () => true)).toEqual(["first"]);
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    await appendFile(log.path, record(2) + record(3, { type: "PLANNER_RESPONSE", content: "Checking." }));
    expect(await deliveries.reconcile("p", () => true)).toEqual(["second"]);
    expect(deliveries.has("p")).toBe(false);
  });

  it("confirms both when their records land together", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "first");
    deliveries.track("p", await log.capture(), "next", "second");
    await appendFile(log.path, record(1) + record(2, { content: "next" }));
    expect(await deliveries.reconcile("p", () => true)).toEqual(["first", "second"]);
  });

  it("takes the inputs after a send's own as later ones'", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "sent");
    await appendFile(log.path, record(1) + record(2, { content: "typed in the terminal afterwards" }));
    expect(await deliveries.reconcile("p", () => true)).toEqual(["sent"]);
  });

  it("leaves an earlier send waiting when the record was taken by a later send's steering window", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "waiting");
    const later = await log.capture();
    await appendFile(log.path, record(1));
    expect(await agyDeliveryAccepted(pane, later, text)).toBe(true);
    deliveries.track("p", later, text, "later");
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    await appendFile(log.path, record(2));
    expect(await deliveries.reconcile("p", () => true)).toEqual(["waiting"]);
  });

  it("drops a send whose first input after its Enter is another one, even when its own follows", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "sent");
    await appendFile(log.path, record(1, { content: "typed in the terminal" }) + record(2));
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    expect(deliveries.has("p")).toBe(false);
  });

  it.each(["replaced", "truncated", "of another visit"] as const)("never confirms a send on a ledger %s", async (change) => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "sent");
    if (change === "replaced") {
      await rename(log.path, join(log.root, "old.jsonl"));
      await writeFile(log.path, log.initial + record(1));
    } else if (change === "truncated") await truncate(log.path, 0);
    else {
      log.visit.mockReturnValue("second");
      await appendFile(log.path, record(1));
    }
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    expect(deliveries.has("p")).toBe(false);
  });

  it("does not wait on a receipt rejected before Enter", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    const anchor = await log.capture();
    await appendFile(log.path, record(1));
    checkAgyDeliveryStart(anchor);
    deliveries.track("p", anchor, text, "sent");
    expect(deliveries.has("p")).toBe(false);
  });

  it("takes no input agy stamped before the capture, compared to the second", async () => {
    const log = await ledger();
    const earlier = await log.capture();
    await appendFile(log.path, record(1, { created_at: new Date(Math.floor(earlier.at / 1000) * 1000 - 1).toISOString() }));
    expect(await agyDeliveryAccepted(pane, earlier, text)).toBe(false);
    expect(earlier.rejected).toBe(true);
    const anchor = await log.capture();
    await appendFile(log.path, record(2, { created_at: new Date(Math.floor(anchor.at / 1000) * 1000).toISOString() }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(true);
  });

  it.each([["no", undefined], ["a malformed", "yesterday"], ["a non-text", 1_800_000_000_000]])("takes no input with %s stamp as proof", async (_name, created_at) => {
    const log = await ledger();
    const anchor = await log.capture();
    await appendFile(log.path, record(1, { created_at }));
    expect(await agyDeliveryAccepted(pane, anchor, text)).toBe(false);
    expect(anchor.rejected).toBe(true);
  });

  it("does not take back a receipt captured before its pane's receipts were dropped", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    const anchor = await log.capture();
    // holdPendingPane while the send's steering window still runs; its timeout then hands the receipt over
    deliveries.invalidate("p");
    deliveries.track("p", anchor, text, "late");
    expect(deliveries.has("p")).toBe(false);
    await appendFile(log.path, record(1));
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    // a send captured after the drop is tracked as before
    const next = await log.capture();
    deliveries.track("p", next, text, "next");
    await appendFile(log.path, record(2));
    expect(await deliveries.reconcile("p", () => true)).toEqual(["next"]);
  });

  it("drops a receipt whose row is no longer held without claiming its record", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "discarded");
    deliveries.track("p", await log.capture(), text, "held");
    await appendFile(log.path, record(1));
    expect(await deliveries.reconcile("p", (value) => value === "held")).toEqual(["held"]);
    expect(deliveries.has("p")).toBe(false);
  });

  it("confirms nothing once the pane ends during the read", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "sent");
    await appendFile(log.path, record(1));
    log.resolve.mockImplementationOnce(async () => { deliveries.invalidate("p"); return log.store; });
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    expect(deliveries.has("p")).toBe(false);
  });

  it("keeps a receipt through reads that could not be made, at most sixteen of them", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "sent");
    await appendFile(log.path, record(1));
    let clock = Date.now();
    // every read outlasts its 250 ms budget
    const time = spyOn(Date, "now").mockImplementation(() => (clock += 300));
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    expect(deliveries.has("p")).toBe(true);
    time.mockRestore();
    expect(await deliveries.reconcile("p", () => true)).toEqual(["sent"]);
    const never = new AgyDeliveries<string>();
    never.track("p", await log.capture(), text, "late");
    await appendFile(log.path, record(2));
    spyOn(Date, "now").mockImplementation(() => (clock += 300));
    for (let read = 1; read <= 16; read++) await never.reconcile("p", () => true);
    expect(never.has("p")).toBe(true);
    await never.reconcile("p", () => true);
    expect(never.has("p")).toBe(false);
  });

  it("keeps a later send waiting behind one whose read could not be made", async () => {
    const log = await ledger();
    const deliveries = new AgyDeliveries<string>();
    deliveries.track("p", await log.capture(), text, "first");
    deliveries.track("p", await log.capture(), text, "second");
    await appendFile(log.path, record(1));
    // the first read's lookup outlasts its 250 ms budget: the clock moves past it, and stays there for the next read
    let late: { mockRestore: () => void } | undefined;
    log.resolve.mockImplementationOnce(async () => { late = spyOn(Date, "now").mockReturnValue(Date.now() + 1000); return log.store; });
    expect(await deliveries.reconcile("p", () => true)).toEqual([]);
    late?.mockRestore();
    expect(await deliveries.reconcile("p", () => true)).toEqual(["first"]);
  });
});
