import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as herdr from "../herdr/client.ts";
import { serveWire } from "../herdr/wire.ts";
import type { HandOff } from "../herdr/channel.ts";
import { InputLedger, ovisWriter, PANES_KEPT, typingOf, type Writer, WRITES_KEPT, inputController } from "./input-ledger.ts";

afterEach(() => mock.restore());

/** The stamp of one output chunk read now, for a connection whose previous frame reached `after`. */
const read = (ledger: InputLedger, pane: string, after: number, connection: string) => ledger.stamp(pane, after, ledger.mark(pane), connection);
const FOREIGN = { foreign: true as const };
const UNKNOWN = { foreign: true as const, unknown: true as const };

describe("InputLedger stamps: someone else's write is known, everything else is unknown", () => {
  test("only recognized automatic replies leave a draft's mark intact", () => {
    const ledger = new InputLedger();
    ledger.record("p", ovisWriter("pending"));
    const paste = ledger.inputMark("p");
    const reports = ["\x1b[I", "\x1b[O", "\x1b[?1;2c", "\x1b[10;12R", "\x1b[?2026;2$y", "\x1b[0n",
      "\x1bP>|ghostty 1.2.0\x1b\\", "\x1b[?3u", "\x1b[?997;1n", "\x1b]4;7;rgb:eeee/eeee/eeee\x07"];
    for (const reply of reports) {
      ledger.record("p", typingOf("c", reply));
      expect(ledger.inputMark("p")).toBe(paste);
      expect(typingOf("c", reply + "\r")).not.toHaveProperty("reply");
    }
    expect(ledger.inputMark("p")).toBe(paste);
    expect(read(ledger, "p", paste, "d")).toEqual({ through: reports.length + 1, ...FOREIGN });
    for (const writer of [typingOf("c"), typingOf("c", "text"), typingOf("c", "\x1b[10;12R\r"), typingOf("c", "\x1b[A"),
      typingOf("c", "\x1b[13u"), typingOf("c", "\x1bP>|name\r\x1b\\"), typingOf("c", "\x1b]4;1;?\x07"), ovisWriter("http")]) {
      const before = ledger.inputMark("p");
      ledger.record("p", writer);
      expect(ledger.inputMark("p")).toBeGreaterThan(before);
    }
  });

  test("another connection's typing is known foreign; a connection's own typing says nothing", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 0, "d")).toEqual({ through: 1, ...FOREIGN });
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, ...UNKNOWN });
  });

  test("a server-side write is known foreign even to the connection it came from", () => {
    const ledger = new InputLedger();
    ledger.record("p", ovisWriter("composer", "c"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, ...FOREIGN });
  });

  test("numbers each pane's writes on their own: another pane's write is in no range here", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    ledger.record("q", ovisWriter("http"));
    ledger.record("q", typingOf("d"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, ...UNKNOWN });
  });

  test("output read before a write keeps its read-time number: the write is known only to output read after it", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("c"));
    const before = ledger.mark("p");
    ledger.record("p", ovisWriter("http"));
    expect(ledger.stamp("p", 1, before, "c")).toEqual({ through: 1, ...UNKNOWN });
    expect(read(ledger, "p", 1, "c")).toEqual({ through: 2, ...FOREIGN });
  });

  test("a pane this process never saw written, a replay and a paint are unknown", () => {
    const ledger = new InputLedger();
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 0, ...UNKNOWN });
    ledger.record("p", typingOf("d"));
    expect(ledger.stamp("p", 0, { kind: "replay", at: ledger.mark("p") }, "c")).toEqual({ through: 1, ...UNKNOWN });
    expect(ledger.stamp("p", 0, { kind: "paint", at: ledger.mark("p") }, "c")).toEqual({ through: 1, ...UNKNOWN });
  });

  test("a delayed paint or replay carrying its read-time mark never advances through past a later write", () => {
    const ledger = new InputLedger();
    const before = ledger.mark("p");
    ledger.record("p", typingOf("d"));
    const paint = ledger.stamp("p", 0, { kind: "paint", at: before }, "c");
    expect(paint).toEqual({ through: before, ...UNKNOWN });
    expect(read(ledger, "p", paint.through, "c")).toEqual({ through: before + 1, ...FOREIGN });
    const replay = ledger.stamp("p", 0, { kind: "replay", at: before }, "c");
    expect(replay).toEqual({ through: before, ...UNKNOWN });
    expect(read(ledger, "p", replay.through, "c")).toEqual({ through: before + 1, ...FOREIGN });
  });

  test("a range reaching past the writes kept is unknown unless a kept write in it is someone else's", () => {
    const ledger = new InputLedger();
    ledger.record("p", typingOf("d"));
    for (let i = 0; i < WRITES_KEPT; i++) ledger.record("p", typingOf("c"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: WRITES_KEPT + 1, ...UNKNOWN });
    ledger.record("p", typingOf("d"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: WRITES_KEPT + 2, ...FOREIGN });
  });
});

describe("a held hand-off", () => {
  test("is recorded where it is handed and again once its owner answers, once", () => {
    const ledger = new InputLedger();
    const end = ledger.begin("p", ovisWriter("composer"));
    const handed = read(ledger, "p", 0, "c");
    expect(ledger.inputMark("p")).toBe(1);
    expect(handed).toEqual({ through: 1, ...FOREIGN });
    // while its owner holds it nothing new is recorded: a read can't tell
    expect(read(ledger, "p", handed.through, "c")).toEqual({ through: 1, ...UNKNOWN });
    end();
    end();
    expect(ledger.inputMark("p")).toBe(1);
    expect(read(ledger, "p", handed.through, "c")).toEqual({ through: 2, ...FOREIGN });
    expect(read(ledger, "p", 2, "c")).toEqual({ through: 2, ...UNKNOWN });
  });
});

describe("eviction", () => {
  test("never drops the pane being written", () => {
    const ledger = new InputLedger();
    for (let i = 0; i < PANES_KEPT; i++) ledger.record(`other-${i}`, typingOf("c"));
    ledger.record("p", typingOf("d"));
    expect(read(ledger, "p", 0, "c")).toEqual({ through: 1, ...FOREIGN });
  });

  test("lends an untouched pane no number of an evicted one, and numbers an evicted pane on above what it had", () => {
    const ledger = new InputLedger();
    for (let i = 0; i < 100; i++) ledger.record("q", typingOf("c"));
    for (let i = 0; i < PANES_KEPT; i++) ledger.record(`other-${i}`, typingOf("c"));
    expect(ledger.mark("p")).toBe(0);
    ledger.record("q", typingOf("c"));
    expect(ledger.mark("q")).toBe(101);
  });
});

describe("the recorded sinks", () => {
  /** The hand-off a write passes to herdr's client, and the writer it names. */
  const handed = (): { writer: () => Writer | undefined; pane: () => string | undefined } => {
    let hand: (HandOff & { paneId?: string; writer?: Writer }) | undefined;
    const take = (given: unknown) => { hand = given as typeof hand; };
    spyOn(herdr, "paneSendText").mockImplementation(async (...args: unknown[]) => take(args[6]));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (...args: unknown[]) => take(args[6]));
    spyOn(herdr, "agentPrompt").mockImplementation(async (...args: unknown[]) => take(args[4]));
    return { writer: () => hand?.writer, pane: () => hand?.paneId };
  };

  for (const source of ["composer", "pending"] as const) {
    test.each(["prompt", "paste", "Enter", "Escape"] as const)(source + " checks owner, foreground and guard in order for %s", async method => {
      const previous = process.env.HERDR_SOCKET;
      const address = "/nonexistent/ovis-order-" + crypto.randomUUID();
      process.env.HERDR_SOCKET = address;
      const order: string[] = [];
      const stop = serveWire(address, {
        call: async () => { order.push("write"); return { result: {} }; },
        subscribe() { throw new Error("unexpected subscription"); },
      });
      try {
        for (const change of ["stable", "owner read", "guard"]) {
          order.length = 0;
          let matches = true;
          const writer: Writer = { kind: "ovis", source,
            targetGuard: { confirm: async () => { order.push("foreground"); return matches; } } };
          const confirm = async () => {
            order.push("owner");
            await Promise.resolve();
            if (change === "owner read") matches = false;
            return true;
          };
          const guard = () => { order.push("guard"); return change !== "guard"; };
          const write = method === "prompt" ? inputController.promptAgent(writer, "p", "hi", guard, confirm)
            : method === "paste" ? inputController.sendText(writer, "p", "hi", { guard, confirm })
            : inputController.sendKeys(writer, "p", [method === "Enter" ? "Enter" : "esc"], { guard, confirm });
          if (change === "stable") await write;
          else await expect(write).rejects.toMatchObject({ code: "cancelled" });
          expect(order).toEqual(change === "stable" ? ["owner", "foreground", "guard", "write"]
            : change === "guard" ? ["owner", "foreground", "guard"] : ["owner", "foreground"]);
        }
      } finally {
        stop();
        if (previous === undefined) delete process.env.HERDR_SOCKET;
        else process.env.HERDR_SOCKET = previous;
      }
    });
  }

  test.each(["text", "keys", "prompt"])("requires both the foreground and the agent check for %s", async method => {
    let foreground = true, owner = true;
    const writer: Writer = { kind: "ovis", source: "composer", targetGuard: { confirm: async () => foreground } };
    const confirm = async () => owner;
    const results: boolean[] = [];
    const handoff = async (check?: () => Promise<boolean>) => {
      if (!check) throw new Error("a handoff lost its confirmation");
      results.push(await check());
      owner = false;
      results.push(await check());
      owner = true;
      foreground = false;
      results.push(await check());
    };
    spyOn(herdr, "paneSendText").mockImplementation(async (...args) => handoff(args[4]));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (...args) => handoff(args[4]));
    spyOn(herdr, "agentPrompt").mockImplementation(async (...args) => handoff(args[5]));
    if (method === "text") await inputController.sendText(writer, "p", "x", { confirm });
    else if (method === "keys") await inputController.sendKeys(writer, "p", ["Enter"], { confirm });
    else await inputController.promptAgent(writer, "p", "x", undefined, confirm);
    expect(results).toEqual([true, false, false]);
  });

  test.each(["text", "keys", "prompt"] as const)("re-checks targetGuard.stillCurrent after async foreground confirm for %s (#6671)", async method => {
    let still = true;
    const order: string[] = [];
    const writer: Writer = {
      kind: "ovis", source: "composer",
      targetGuard: {
        confirm: async () => {
          order.push("confirm");
          // Simulate a same-process thread switch occurring while foreground confirmation awaited I/O.
          still = false;
          return true;
        },
        stillCurrent: () => { order.push(`still:${still}`); return still; },
      },
    };
    const results: boolean[] = [];
    const handoff = async (check?: () => Promise<boolean>) => {
      if (!check) throw new Error("a handoff lost its confirmation");
      results.push(await check());
    };
    spyOn(herdr, "paneSendText").mockImplementation(async (...args) => handoff(args[4]));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (...args) => handoff(args[4]));
    spyOn(herdr, "agentPrompt").mockImplementation(async (...args) => handoff(args[5]));
    if (method === "text") await inputController.sendText(writer, "p", "x");
    else if (method === "keys") await inputController.sendKeys(writer, "p", ["Enter"]);
    else await inputController.promptAgent(writer, "p", "x");
    expect(results).toEqual([false]);
    expect(order).toEqual(["still:true", "confirm", "still:false"]);
  });

  test("refuses liveRequest synchronously when targetGuard.stillCurrent returns false", () => {
    let still = true;
    const writer: Writer = { kind: "ovis", source: "composer", targetGuard: { stillCurrent: () => still } };
    expect(inputController.liveRequest("p", writer)).toBe(true);
    still = false;
    expect(inputController.liveRequest("p", writer)).toBe(false);
  });

  test.each(["text", "keys", "prompt"])("rechecks both guards at the %s write after confirmation", async method => {
    let current = true;
    let authorized = true;
    const writer: Writer = {
      kind: "ovis", source: "composer",
      targetGuard: { confirm: async () => true, stillCurrent: () => current },
    };
    const guard = () => authorized;
    const handoff = async (allowed?: () => boolean, confirm?: () => Promise<boolean>) => {
      expect(await confirm?.()).toBe(true);
      expect(allowed?.()).toBe(true);
      current = false;
      expect(allowed?.()).toBe(false);
      current = true;
      authorized = false;
      expect(allowed?.()).toBe(false);
    };
    spyOn(herdr, "paneSendText").mockImplementation(async (...args) => handoff(args[3], args[4]));
    spyOn(herdr, "paneSendKeys").mockImplementation(async (...args) => handoff(args[3], args[4]));
    spyOn(herdr, "agentPrompt").mockImplementation(async (...args) => handoff(args[3], args[5]));
    if (method === "text") await inputController.sendText(writer, "p", "x", { guard });
    else if (method === "keys") await inputController.sendKeys(writer, "p", ["Enter"], { guard });
    else await inputController.promptAgent(writer, "p", "x", guard);
    expect(authorized).toBe(false);
  });

  test("hand herdr's client the pane and writer to record at the hand-over, never recording at the guard", async () => {
    const hand = handed();
    const guard = mock(() => true);
    await inputController.sendText(typingOf("c"), "p", "x", { guard });
    expect([hand.pane(), hand.writer()]).toEqual(["p", typingOf("c")]);
    expect(guard).not.toHaveBeenCalled();
    await inputController.sendKeys(ovisWriter("card"), "p", ["Enter"]);
    expect(hand.writer()).toEqual(ovisWriter("card"));
    await inputController.promptAgent(ovisWriter("composer", "c"), "p", "hello");
    expect(hand.writer()).toEqual(ovisWriter("composer", "c"));
  });
});
