import { describe, expect, it, spyOn } from "bun:test";
import { appendFileSync } from "node:fs";
import * as receipts from "../agents/agy/agy-delivery.ts";
import { HerdrError, isRecord } from "../herdr/channel.ts";
import * as pi from "../agents/pi/pi.ts";
import * as legacy from "../herdr/legacy/socket.ts";
import * as selection from "../panes/agy-selection.ts";
import { handlePromptRequest } from "../panes/prompt.ts";
import { type Fixture, withOwner } from "./agy-owner-gate.fake.ts";
import { FIRST_MESSAGE_OWNER } from "./pending.ts";
import { captureSubmittedTarget, verifyAgyArrival } from "./target-guard.ts";

async function readCard(f: Fixture) {
  f.pane.agent_status = "blocked";
  const url = new URL(`http://localhost/api/pane/prompt?pane_id=${f.id}`);
  const response = await handlePromptRequest(new Request(url), url);
  if (!response) throw new TypeError("Prompt route not found");
  const body: unknown = await response.json();
  if (response.status === 409) {
    expect(body).toMatchObject({ error: { code: "prompt_changed" } });
    return null;
  }
  expect(response.status).toBe(200);
  if (!isRecord(body)) throw new TypeError("Invalid prompt response");
  const prompt = body["prompt"];
  if (prompt === null) return null;
  if (!isRecord(prompt) || typeof prompt["id"] !== "string") throw new TypeError("Missing prompt ID");
  return prompt["id"];
}

async function card(f: Fixture) {
  const id = await readCard(f);
  if (!id) throw new TypeError("Expected an actionable question");
  return id;
}

async function answer(f: Fixture, promptId: string) {
  const url = new URL("http://localhost/api/pane/prompt/answer");
  const body = JSON.stringify({ pane_id: f.id, prompt_id: promptId, option_index: 0 });
  const response = await handlePromptRequest(new Request(url, { method: "POST", body }), url);
  if (!response) throw new TypeError("Answer route not found");
  return response.status;
}

// Keep the real client, including its admission, guard and confirmation callbacks.
// Only change which conversation has the lock once the connection is established.
async function switchOnConnect(f: Fixture, method: string, send: () => Promise<void>) {
  const call = legacy.socketCall;
  const hook = spyOn(legacy, "socketCall").mockImplementation((...args) => {
    const connected = args[7];
    args[7] = () => {
      connected();
      if (args[0] === f.socket && args[2] === method && f.owner() === "A") f.move("B");
    };
    return call(...args);
  });
  try {
    await send();
    expect(f.owner()).toBe("B");
  } finally { hook.mockRestore(); }
}

const message = { type: "submit", id: 1, text: "for-A", payload: "for-A" } as const;

describe.if(process.platform === "linux")("agy conversation ownership on one foreground PID", () => {
  const sendTargeted = async (f: Fixture, expected: string) => {
    await f.delivery.pendingFrames.submit(f.connect(), { ...message, pane_id: f.id, delivery: "immediate", agent_only: true, expected_target: expected });
    await f.settle();
  };
  const binding = async (f: Fixture) => selection.agyBinding(f.pane, await selection.agySelection(f.id), "runtime")!;

  for (const draft of ["for-A", "changed"]) {
    it(`rechecks the first Agy 1.6 paste with no shortcut hint and a ${draft} draft`, () => withOwner(async f => {
      const rule = "─".repeat(52);
      const banner = "Antigravity CLI 1.6.1\n/project\n" + rule;
      f.unwritten(() => f.writes.length ? `${banner}\n> ${draft}\n${rule}` : `${banner}\n>\n${rule}\n? for shortcuts`);
      const target = await binding(f);
      expect(target).toContain("unwritten:agy:");
      await sendTargeted(f, target);
      expect(f.writes).toEqual(["A:pane.send_text:for-A", ...(draft === "for-A" ? ["A:pane.send_keys:Enter"] : [])]);
      expect(await selection.agySelection(f.id)).toBeNull();
    }));
  }

  it("accepts a task for the confirmed Agy visit using the guarded paste and Enter", () => withOwner(async f => {
    await sendTargeted(f, await binding(f));
    expect(f.writes).toEqual(["A:pane.send_text:for-A", "A:pane.send_keys:Enter"]);
  }));

  it("holds a bound task after a switch away and back", () => withOwner(async f => {
    const previous = await binding(f);
    f.move("B");
    await binding(f);
    f.move("A");
    await sendTargeted(f, previous);
    expect(f.writes).toEqual([]);
  }));

  for (const method of ["pane.send_text", "pane.send_keys"]) {
    it(`guards the target on a task's ${method} connection`, () => withOwner(async f => {
      const expected = await binding(f);
      await switchOnConnect(f, method, () => sendTargeted(f, expected));
      expect(f.writes).toEqual(method === "pane.send_text" ? [] : ["A:pane.send_text:for-A"]);
    }));
  }

  it("a delayed submission cannot release a newer Agy visit", () => withOwner(async f => {
    const capture = () => captureSubmittedTarget(f.id, false, () => null, false);
    const old = capture();
    f.move("B");
    expect(await selection.agySelection(f.id)).toBeString();
    const current = capture();
    expect(current.agyVisit).not.toBe(old.agyVisit);
    expect(() => verifyAgyArrival(old, { agent: null }, true)).toThrow(HerdrError);
    expect(capture()).toMatchObject({ agyOwned: true, agyVisit: current.agyVisit });
    expect(() => verifyAgyArrival(current, { agent: null }, true)).toThrow(HerdrError);
    expect(capture().agyOwned).toBe(false);
  }));

  it("delivers the answer once when the same owner keeps the question open", () => withOwner(async f => {
    const first = await card(f);
    expect(await card(f)).toBe(first);
    expect(await answer(f, first)).toBe(200);
    expect(f.writes).toEqual(["A:pane.send_keys:enter"]);
  }));

  it("rejects the old answer after observing identical questions in A, B and A again", () => withOwner(async f => {
    const first = await card(f);
    f.move("B");
    expect(await card(f)).not.toBe(first);
    f.move("A");
    await card(f);
    const status = await answer(f, first);
    expect({ status, writes: f.writes }).toEqual({ status: 409, writes: [] });
  }));

  it("publishes no actionable question if ownership changes while reading the screen", () => withOwner(async f => {
    f.hooks.read = () => { delete f.hooks.read; f.move("B"); };
    const published = await readCard(f);
    expect(f.owner()).toBe("B");
    expect(published).toBeNull();
  }));

  it("withholds an immediate prompt if ownership changes during connect", () => withOwner(async f => {
    await switchOnConnect(f, "agent.prompt", async () => {
      try {
        await f.submitText(f.id, message.text, message.payload, Date.now(), false, undefined, { agentOnly: true });
      } catch (error) {
        if (!(error instanceof HerdrError) || !["pending_target_changed", "cancelled"].includes(error.code)) throw error;
      }
    });
    expect(f.writes).toEqual([]);
  }));

  for (const method of ["pane.send_text", "pane.send_keys"]) {
    it(`withholds queued input from B when the lock moves during ${method} connect`, () => withOwner(async f => {
      const page = f.connect();
      await f.status("working");
      await f.delivery.pendingFrames.submit(page, { ...message, pane_id: f.id, delivery: "queue" });
      expect(f.delivery.pending.list(page, f.id)[0]?.state).toBe("queued");
      await switchOnConnect(f, method, () => f.status("idle"));
      expect(f.writes).toEqual(method === "pane.send_text" ? [] : ["A:pane.send_text:for-A"]);
    }));

    it(`still checks the Agy owner during ${method} connect while Pi discovery is pending`, () => withOwner(async f => {
      const pending = Promise.withResolvers<null>();
      const lookup = spyOn(pi, "piTranscriptPath").mockReturnValue(pending.promise);
      try {
        const page = f.connect();
        await f.status("working");
        await f.delivery.pendingFrames.submit(page, { ...message, pane_id: f.id, delivery: "queue" });
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(f.delivery.pending.list(page, f.id)[0]?.state).toBe("queued");
        await switchOnConnect(f, method, () => f.status("idle"));
        expect(f.writes).toEqual(method === "pane.send_text" ? [] : ["A:pane.send_text:for-A"]);
      } finally {
        pending.resolve(null);
        lookup.mockRestore();
      }
    }));
  }

  it("holds the first message if binding observes B even though A returns", () => withOwner(async f => {
    const page = f.connect();
    await f.status("working");
    await f.delivery.queueFirstMessage(f.id, "FIRST", "agy", page.data.connectionId);
    await f.settle();
    const state = () => f.delivery.pending.list(FIRST_MESSAGE_OWNER, f.id)[0]?.state;
    expect(state()).toBe("queued");

    // Learning sees A. Leave B in front through the binding lookup, then give A
    // the lock back before dispatch. Every result comes from the real store.
    const lookup = selection.agySelection;
    const original = await lookup(f.id);
    expect(original).toBeString();
    let observed: string | null = null;
    const hook = spyOn(selection, "agySelection")
      .mockImplementationOnce(async id => {
        const value = await lookup(id);
        f.move("B");
        return value;
      })
      .mockImplementationOnce(async id => {
        observed = await lookup(id);
        f.move("A");
        return observed;
      });
    try { await f.status("idle"); }
    finally { hook.mockRestore(); }
    expect(observed).toBeString();
    expect(observed).not.toBe(original);
    expect({ state: state(), writes: f.writes }).toEqual({ state: "held", writes: [] });
  }));

  it("withholds the approval key when hc attach changes owners after admission", () => withOwner(async f => {
    const first = await card(f);
    const status = await f.withCore(() => answer(f, first));
    expect(f.owner()).toBe("B");
    expect({ status, writes: f.writes }).toEqual({ status: 409, writes: [] });
  }));

  it("rechecks the question, not just the conversation, after hc attach", () => withOwner(async f => {
    const first = await card(f);
    const status = await f.withCore(() => answer(f, first), () => { f.hooks.screen = "Question closed"; });
    expect({ status, writes: f.writes }).toEqual({ status: 409, writes: [] });
  }));

  it("answers an unchanged question over hc", () => withOwner(async f => {
    const first = await card(f);
    const status = await f.withCore(() => answer(f, first), () => {});
    expect({ status, writes: f.writes }).toEqual({ status: 200, writes: ["A:hc.input:\r"] });
  }));

  for (const delivery of ["queue", "immediate"] as const) {
    it(`keeps the ${delivery} target from arrival while waiting for a serialized turn`, () => withOwner(async f => {
      const page = f.connect();
      await f.status(delivery === "queue" ? "working" : "idle");
      const submitted = f.delivery.pendingFrames.submit(page, { ...message, pane_id: f.id, delivery });
      f.move("B");
      await submitted;
      await f.status("idle");
      expect(f.replies).toMatchObject([{ ok: false, code: "pending_target_changed" }]);
      expect(f.writes).toEqual([]);
    }));
  }

  it("delivers a queued message once to its original conversation", () => withOwner(async f => {
    const page = f.connect();
    await f.status("working");
    await f.delivery.pendingFrames.submit(page, { ...message, pane_id: f.id, delivery: "queue" });
    await f.status("idle");
    expect(f.writes).toEqual(["A:pane.send_text:for-A", "A:pane.send_keys:Enter"]);
  }));

  it.each(["before", "after"])("keeps Send now uncertain when A returns on a new visit %s the receipt read", when => withOwner(async f => {
    const page = f.connect();
    const results: unknown[] = [];
    page.send = raw => {
      const result: unknown = JSON.parse(raw);
      if (isRecord(result) && result["type"] === "pending-result") results.push(result);
      return 1;
    };
    await f.status("working");
    const first = await selection.agySelection(f.id);
    await f.delivery.pendingFrames.submit(page, { ...message, pane_id: f.id, delivery: "queue" });
    const rows = () => f.delivery.pending.list(page, f.id);
    const pending = rows()[0]!;
    const steer = (id: number) => f.delivery.pendingFrames["pending-action"](page, {
      type: "pending-action", id, pane_id: f.id, pending_id: pending.id, action: "steer",
    });
    let returned: string | null = null;
    const revisit = async () => {
      f.move("B");
      await selection.agySelection(f.id);
      f.move("A");
      returned = await selection.agySelection(f.id);
    };
    const read = receipts.agyDeliveryAccepted;
    const hook = spyOn(receipts, "agyDeliveryAccepted").mockImplementationOnce(async (pane, anchor, text) => {
      if (when === "before") await revisit();
      const input = { step_index: 1, type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", content: text };
      appendFileSync(anchor.store.path, JSON.stringify(input) + "\n");
      const accepted = await read(pane, anchor, text);
      if (when === "after") await revisit();
      return accepted;
    });
    try { await steer(2); }
    finally { hook.mockRestore(); }
    expect(returned).toBeString();
    expect(returned).not.toBe(first);
    expect(results).toMatchObject([{ ok: false, code: "submit_changed" }]);
    expect(rows()[0]?.state).toBe("uncertain");
    await steer(3);
    await f.status("idle");
    expect(results.at(-1)).toMatchObject({ ok: false, code: "pending_uncertain" });
    expect(rows()[0]?.state).toBe("uncertain");
    expect(f.writes).toEqual(["A:pane.send_text:for-A", "A:pane.send_keys:Enter"]);
  }));

  it.each(["same", "changed"])("delivers offline only to the original Agy conversation (%s)", scenario => withOwner(async f => {
    const page = f.connect();
    await f.status("working");
    await f.delivery.pendingFrames.submit(page, { ...message, pane_id: f.id, delivery: "queue", agent_only: true });
    f.disconnect(page);
    expect(f.delivery.pending.list(page, f.id)[0]?.state).toBe("queued");
    if (scenario === "changed") f.move("B");
    await f.status("idle");
    expect(f.writes).toEqual(scenario === "same" ? ["A:pane.send_text:for-A", "A:pane.send_keys:Enter"] : []);
  }));

  it.each(["same", "changed"])("resends a held copy only to its original owner on reconnect (%s)", scenario => withOwner(async f => {
    const resume = crypto.randomUUID();
    const page = f.connect(resume);
    const frame = { ...message, pane_id: f.id, agent_only: true } as const;
    await f.status("working");
    const original = await selection.agySelection(f.id);
    if (original === null) throw new TypeError("Missing owner before queueing");
    await f.delivery.pendingFrames.submit(page, { ...frame, delivery: "hold" });
    const queued = f.delivery.pending.list(page, f.id)[0];
    if (!queued || queued.state !== "held") throw new TypeError("Expected a held message");
    f.disconnect(page);
    const held = f.delivery.pending.get(page, f.id, queued.id);
    expect(held?.identity.agySelection).toBe(original);
    expect(held?.message.state).toBe("held");
    if (scenario === "changed") f.move("B");
    await f.status("idle");
    const next = f.connect(resume);
    f.delivery.attached(next, f.id);
    await f.delivery.pendingFrames.submit(next, { ...frame, id: 2, delivery: "immediate", resend_id: queued.id, resend_generation: 0 });
    await f.settle();
    expect(f.writes).toEqual(scenario === "same" ? ["A:agent.prompt:for-A"] : []);
  }));
});
