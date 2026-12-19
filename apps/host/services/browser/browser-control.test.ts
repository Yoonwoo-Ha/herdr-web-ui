import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { KEY_HEADER, PERSON_HOLD_MS, type ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CLOSE_ENDED, fromElsewhere } from "./agent-cdp-server.ts";
import { BrowserControls } from "./browser-control.ts";
import { BrowserPanels, type PanelRefusal } from "./browser-panels.ts";
import type { ControlledPage, OpenPage } from "./headless-page.ts";
import { fakeWire } from "./page-wire.test-helpers.ts";
import { pane, roster } from "./ssh-pc.test-helpers.ts";

/** A page that records, in one list for every page, each input it was sent; `hold` keeps its next call of a kind pending. */
function pages() {
  const sent: string[] = [];
  const opened: (ControlledPage & { closed: boolean; fresh: boolean; frame(frame: ControlFrame): void; crash(): void })[] = [];
  /** each page's DevTools Protocol, as an agent's own connection meets it */
  const wires: ReturnType<typeof fakeWire>[] = [];
  const held = new Map<string, { gate: PromiseWithResolvers<void>; began: PromiseWithResolvers<void> }>();
  const step = async (kind: string, record: string): Promise<void> => {
    const hold = held.get(kind);
    held.delete(kind);
    if (record !== "") sent.push(record);
    hold?.began.resolve();
    await hold?.gate.promise;
  };
  const open: OpenPage = async ({ onFrame, onExit }, options) => {
    const n = opened.length + 1;
    let url = "";
    const wired = fakeWire(`target-${n}`);
    wires.push(wired);
    const page = {
      targetId: `target-${n}`, wire: wired.wire, closed: false, fresh: options?.fresh === true,
      url: () => url, title: () => "Test page",
      navigate: async (to: string, signal?: AbortSignal) => {
        const stopped = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("wait stopped")), { once: true }));
        await Promise.race([step("navigate", ""), stopped]);
        url = to;
      },
      evaluate: async (script: string) => {
        await step("evaluate", "");
        return script.includes("elementFromPoint") ? { x: 40, y: 60, name: "Go" } : { url, title: "Test page", text: "hello", cut: false, elements: [] };
      },
      click: async (x: number, y: number, beforePress?: () => void) => {
        await step("move", "");
        beforePress?.();
        await step("click", `${n} click ${x},${y}`);
      },
      type: async (text: string) => step("type", `${n} type ${text}`),
      press: async (key: string) => step("press", `${n} press ${key}`),
      scroll: async (dx: number, dy: number) => step("scroll", `${n} scroll ${dx},${dy}`),
      screenshot: async () => "iVBORw0KGgo=",
      close() { page.closed = true; },
      frame: onFrame,
      crash: onExit,
    };
    opened.push(page);
    return page;
  };
  /** The next call of `kind` stays pending until the returned function is called; it resolves once that call began. */
  const hold = (kind: string): { began: Promise<void>; release: () => void } => {
    const gate = Promise.withResolvers<void>();
    const began = Promise.withResolvers<void>();
    held.set(kind, { gate, began });
    return { began: began.promise, release: () => gate.resolve() };
  };
  return { open, sent, opened, hold, wires };
}

const pc = (panes: HerdrPane[]): Machine => ({ id: "local", name: "local", kind: "local", enabled: true, state: "connected", error: null, snapshot: roster(panes) });
const TWO_TABS = [pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t2", "term-b"), pane("w1:p3", "w1:t3", "term-c")];

async function setup(dir: string, open: OpenPage, localSnapshot?: () => Promise<SessionSnapshot>, cdp = false) {
  let machines = [pc(TWO_TABS)];
  let clock = 1_000;
  let keys = 0;
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines, forward: async () => 0, release: async () => undefined, now: () => clock });
  const controls = new BrowserControls({ panels, machines: () => machines, openPage: open, now: () => clock, newKey: () => `key-${++keys}-secret`, localSnapshot, cdp });
  const page = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
  await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/" });
  return {
    panels, controls, panelId: page.id,
    roster: (panes: HerdrPane[]): void => { machines = [pc(panes)]; panels.observe(machines); controls.observe(); },
    tick: (ms: number): void => { clock += ms; },
  };
}

async function refused(run: Promise<unknown> | (() => unknown), code: PanelRefusal): Promise<void> {
  const failure = await Promise.resolve().then(typeof run === "function" ? run : () => run).then(() => null, (error: unknown) => error);
  expect(failure).toMatchObject({ code });
}

/** Every string reachable from `value`, through objects, arrays, Maps, Sets and Buffers. */
function strings(value: unknown, seen = new Set<unknown>()): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null || seen.has(value)) return [];
  seen.add(value);
  if (Buffer.isBuffer(value)) return [value.toString("utf8"), value.toString("hex"), value.toString("base64")];
  const parts = value instanceof Map ? [...value.entries()].flat() : value instanceof Set ? [...value] : Object.values(value);
  return parts.flatMap((part) => strings(part, seen));
}

describe("starting a control", () => {
  it("binds a worker view to exactly one live page and rotates its public ID on restart", () => withTempDir("ovis-views-", async dir => {
    const { panels, controls, panelId, roster } = await setup(dir, pages().open);
    const first = await controls.start(panelId, "w1:p1");
    const ref = controls.forTerminal("term-a");
    expect(ref?.panelId).toBe(panelId);
    expect(controls.forTerminal("term-b")).toBeNull();
    expect(JSON.stringify(ref)).not.toContain(first.key);
    await controls.start(panelId, "w1:p1");
    expect(controls.forTerminal("term-a")?.controlId).not.toBe(ref?.controlId);
    const second = await panels.open({ machineId: "local", paneId: "w1:p3", url: "http://localhost:5174/" });
    const custom = await controls.start(second.id, "w1:p1");
    expect(controls.forTerminal("term-a")).toBeNull();
    controls.endByAgent(second.id, custom.key);
    expect(controls.forTerminal("term-a")?.panelId).toBe(panelId);
    roster(TWO_TABS.slice(1));
    expect(controls.forTerminal("term-a")).toBeNull();
    controls.stop();
    panels.stop();
  }));

  it("drives one page of its own, on this PC, in a profile of its own, for the agent's pane", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { control, key } = await controls.start(panelId, "w1:p1");
    expect(control).toMatchObject({
      panel_id: panelId, machine_id: "local", runs_in: "pc", profile: "agent", target_id: "target-1", holder: "agent",
      agent: { tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" }, url: "http://localhost:5173/",
      last_action: { by: "agent", kind: "navigate", target: "http://localhost:5173/" },
    });
    expect(key).toBe("key-1-secret");
    expect(fake.opened).toHaveLength(1);
  }));

  it("keeps the key only as its sha256", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId } = await setup(dir, pages().open);
    const { key } = await controls.start(panelId, "w1:p1");
    const kept = strings(controls);
    expect(kept.some((text) => text.includes(key))).toBe(false);
    expect(kept).toContain(createHash("sha256").update(key).digest("hex"));
  }));

  it("is the agent's in any pane of this PC, whichever tabs hold the panel", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { control } = await controls.start(panelId, "w1:p3");
    expect(control.agent).toEqual({ tab_id: "w1:t3", pane_id: "w1:p3", terminal_id: "term-c" });
    expect(fake.opened).toHaveLength(1);
  }));

  it("runs on the agent profile, or on an empty one of its own when asked for a fresh one", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    expect((await controls.start(panelId, "w1:p1")).control.profile).toBe("agent");
    expect((await controls.start(panelId, "w1:p1", true)).control.profile).toBe("fresh");
    expect(fake.opened.map((page) => page.fresh)).toEqual([false, true]);
  }));

  it("is refused for a closed pane, a closed panel and a PC it cannot drive", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    await refused(controls.start(panelId, "w9:p9"), "pane_not_found");
    await refused(controls.start("bp_missing00", "w1:p1"), "browser_panel_closed");
    const failing = new BrowserControls({ panels, machines: () => [pc(TWO_TABS)], openPage: async () => { throw new Error("no Chrome here"); } });
    const warn = console.warn;
    console.warn = () => {};
    try { await refused(failing.start(panelId, "w1:p1"), "browser_control_unavailable"); } finally { console.warn = warn; }
    expect(fake.opened).toHaveLength(0);
  }));
});

describe("two agents", () => {
  it("one drives the page; the other is refused until that one's pane is gone", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open);
    const both = await Promise.allSettled([controls.start(panelId, "w1:p1"), controls.start(panelId, "w1:p2")]);
    expect(both.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((both[1] as PromiseRejectedResult).reason).toMatchObject({ code: "browser_control_held" });
    expect(fake.opened).toHaveLength(1);
    const { key } = (both[0] as PromiseFulfilledResult<{ key: string }>).value;
    await refused(controls.act(panelId, "a guess", { kind: "click", x: 1, y: 1 }), "browser_control_not_yours");
    await controls.act(panelId, key, { kind: "click", x: 5, y: 6 });
    expect(fake.sent).toEqual(["1 click 5,6"]);

    roster(TWO_TABS.filter((candidate) => candidate.pane_id !== "w1:p1"));
    expect(fake.opened[0]!.closed).toBe(true);
    const second = await controls.start(panelId, "w1:p2");
    expect(second.control.agent.pane_id).toBe("w1:p2");
    await refused(controls.act(panelId, key, { kind: "click", x: 5, y: 6 }), "browser_control_not_yours");
    expect(fake.sent).toEqual(["1 click 5,6"]);
  }));

  it("the same agent starting again gets a new key and the old one drives nothing", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const first = await controls.start(panelId, "w1:p1");
    const second = await controls.start(panelId, "w1:p1");
    expect(second.key).not.toBe(first.key);
    expect(fake.opened[0]!.closed).toBe(true);
    await refused(controls.act(panelId, first.key, { kind: "press", key: "Enter" }), "browser_control_not_yours");
    expect(fake.sent).toEqual([]);
  }));
});

describe("a stale address", () => {
  it("a closed panel, or a pane ID given out again to another terminal, ends the control", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, roster } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    // herdr gave the same pane ID to a new terminal: it is another pane
    roster([pane("w1:p1", "w1:t1", "term-new"), ...TWO_TABS.slice(1)]);
    await refused(controls.act(panelId, key, { kind: "click", x: 1, y: 1 }), "browser_control_ended");

    const again = await controls.start(panelId, "w1:p2");
    await panels.close(panelId);
    controls.observe();
    await refused(controls.act(panelId, again.key, { kind: "click", x: 1, y: 1 }), "browser_control_ended");
    await refused(controls.state(panelId), "browser_panel_closed");
    expect(fake.sent).toEqual([]);
    expect(fake.opened.every((page) => page.closed)).toBe(true);
  }));
});

describe("the person takes over", () => {
  it("rechecks the grant after waiting in the input queue and between mouse move and press", () =>
    withTempDir("ovis-control-", async dir => {
      const fake = pages();
      const { controls, panelId } = await setup(dir, fake.open);
      await controls.start(panelId, "w1:p1");
      let allowed = true;
      const move = fake.hold("move");
      const click = controls.input(panelId, { kind: "click", x: 10, y: 20 }, () => allowed);
      await move.began;
      const press = controls.input(panelId, { kind: "press", key: "Enter" }, () => allowed);
      allowed = false;
      move.release();
      await Promise.all([refused(click, "browser_control_ended"), refused(press, "browser_control_ended")]);
      expect(fake.sent).toEqual([]);
      controls.stop();
    }));

  it("mid-type: the agent sends nothing after the person's input, which goes to the page next", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const typing = fake.hold("type");
    const acting = controls.act(panelId, key, { kind: "type", text: "x".repeat(100), submit: true }).then(() => null, (error: unknown) => error);
    await typing.began;
    const input = controls.input(panelId, { kind: "click", x: 300, y: 200 });
    typing.release();
    expect(await acting).toMatchObject({ code: "browser_control_paused" });
    await input;
    expect(fake.sent).toEqual([`1 type ${"x".repeat(32)}`, "1 click 300,200"]);
    await refused(controls.act(panelId, key, { kind: "click", selector: "#go" }), "browser_control_paused");
    expect(fake.sent.filter((line) => line.startsWith("1 click") && line !== "1 click 300,200")).toEqual([]);
  }));

  it("while an element is being found: the agent's click is never sent, and no other page hears anything", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    const other = await panels.open({ machineId: "local", paneId: "w1:p3", url: "http://localhost:4000/" });
    const { key } = await controls.start(panelId, "w1:p1");
    const elsewhere = await controls.start(other.id, "w1:p3");
    const finding = fake.hold("evaluate");
    const clicking = controls.act(panelId, key, { kind: "click", selector: "#go" }).then(() => null, (error: unknown) => error);
    await finding.began;
    const input = controls.input(panelId, { kind: "scroll", dx: 0, dy: 400 });
    finding.release();
    expect(await clicking).toMatchObject({ code: "browser_control_paused" });
    await input;
    await controls.input(panelId, { kind: "text", text: "hi" });
    expect(fake.sent).toEqual(["1 scroll 0,400", "1 type hi"]);
    expect(fake.sent.filter((line) => line.startsWith("2 "))).toEqual([]);
    await controls.act(other.id, elsewhere.key, { kind: "press", key: "Tab" });
    expect(fake.sent.at(-1)).toBe("2 press Tab");
  }));

  it("mid-scroll: the steps after the person's input are not sent", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const scrolling = fake.hold("scroll");
    const acting = controls.act(panelId, key, { kind: "scroll", dy: 1_200 }).then(() => null, (error: unknown) => error);
    await scrolling.began;
    const input = controls.input(panelId, { kind: "press", key: "Escape" });
    scrolling.release();
    expect(await acting).toMatchObject({ code: "browser_control_paused" });
    await input;
    expect(fake.sent).toEqual(["1 scroll 0,120", "1 press Escape"]);
  }));

  it("the agent may still look, and drives again once handed back or once the person has left the page alone", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const taken = await controls.input(panelId, { kind: "click", x: 1, y: 2 });
    expect(taken).toMatchObject({ holder: "person", person_until: 1_000 + PERSON_HOLD_MS, last_action: { by: "person", kind: "take-over" } });
    expect(await controls.act(panelId, key, { kind: "read" })).toMatchObject({ kind: "read", page: { text: "hello" } });
    expect(await controls.act(panelId, key, { kind: "screenshot" })).toMatchObject({ kind: "screenshot", mime: "image/png" });
    await refused(controls.act(panelId, key, { kind: "navigate", url: "http://localhost:5173/next" }), "browser_control_paused");

    expect(controls.handBack(panelId)).toMatchObject({ holder: "agent", last_action: { by: "person", kind: "hand-back" } });
    await controls.act(panelId, key, { kind: "click", selector: "#go" });
    expect(fake.sent.at(-1)).toBe("1 click 40,60");

    await controls.input(panelId, { kind: "click", x: 3, y: 4 });
    tick(PERSON_HOLD_MS - 1);
    await refused(controls.act(panelId, key, { kind: "press", key: "a" }), "browser_control_paused");
    tick(1);
    await controls.act(panelId, key, { kind: "press", key: "a" });
    expect(fake.sent.at(-1)).toBe("1 press a");
  }));
});

describe("the control ends", () => {
  it("with the agent's pane, with the panel, and with the server; not with a tab's hold while the panel stays", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, roster } = await setup(dir, fake.open);
    const first = await controls.start(panelId, "w1:p1");
    roster(TWO_TABS.filter((candidate) => candidate.pane_id !== "w1:p1"));
    expect(fake.opened[0]!.closed).toBe(true);
    expect((await controls.state(panelId)).control).toBeNull();
    await refused(controls.act(panelId, first.key, { kind: "read" }), "browser_control_ended");

    const second = await controls.start(panelId, "w1:p2");
    await panels.open({ machineId: "local", paneId: "w1:p3", url: "http://localhost:5173/" });
    await panels.close(panelId, "w1:t2");
    controls.observe();
    expect(fake.opened[1]!.closed).toBe(false);
    expect(await controls.act(panelId, second.key, { kind: "read" })).toMatchObject({ kind: "read" });
    await panels.close(panelId);
    controls.observe();
    expect(fake.opened[1]!.closed).toBe(true);
    await refused(controls.act(panelId, second.key, { kind: "read" }), "browser_control_ended");

    roster(TWO_TABS);
    const kept = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    await controls.start(kept.id, "w1:p1");
    controls.stop();
    expect(fake.opened.every((page) => page.closed)).toBe(true);
  }));

  it("with its browser, when that ends on its own", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    fake.opened[0]!.crash();
    expect((await controls.state(panelId)).control).toBeNull();
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_ended");
  }));

  it("by the agent, with its key alone", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    await refused(() => controls.endByAgent(panelId, "not the key"), "browser_control_not_yours");
    controls.endByAgent(panelId, key);
    expect(fake.opened[0]!.closed).toBe(true);
    await refused(() => controls.endByAgent(panelId, key), "browser_control_ended");
  }));
});

describe("watching a control", () => {
  it("a read after a state answers once the control changes, the page's frame included", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const before = await controls.state(panelId);
    expect(before).toMatchObject({ control: null, frame: null });
    const started = controls.state(panelId, before.seq);
    await controls.start(panelId, "w1:p1");
    expect((await started).control).toMatchObject({ holder: "agent" });

    const now = await controls.state(panelId);
    const framed = controls.state(panelId, now.seq);
    fake.opened[0]!.frame({ data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 });
    expect((await framed).frame).toEqual({ data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 });

    const stop = new AbortController();
    const waiting = controls.state(panelId, (await controls.state(panelId)).seq, stop.signal);
    stop.abort();
    expect((await waiting).control).not.toBeNull();
  }));

  it("a window that last read an ended control hears of the next one at once, though none was waiting when it started", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId } = await setup(dir, pages().open);
    const { key } = await controls.start(panelId, "w1:p1");
    controls.endByAgent(panelId, key);
    const ended = await controls.state(panelId);
    expect(ended.control).toBeNull();
    await controls.start(panelId, "w1:p1");
    const next = await controls.state(panelId, ended.seq);
    expect(next.seq).toBeGreaterThan(ended.seq);
    expect(next.control).toMatchObject({ holder: "agent" });
  }));
});

describe("review round 1", () => {
  it("the person's input between the agent's move and its press: the press is never sent", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const moving = fake.hold("move");
    const clicking = controls.act(panelId, key, { kind: "click", x: 5, y: 6 }).then(() => null, (error: unknown) => error);
    await moving.began;
    const input = controls.input(panelId, { kind: "click", x: 1, y: 2 });
    moving.release();
    expect(await clicking).toMatchObject({ code: "browser_control_paused" });
    await input;
    expect(fake.sent).toEqual(["1 click 1,2"]);
  }));

  it("an action the person interrupted stays stopped though their hold lapses before it resumes", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const typing = fake.hold("type");
    const acting = controls.act(panelId, key, { kind: "type", text: "y".repeat(64) }).then(() => null, (error: unknown) => error);
    await typing.began;
    const input = controls.input(panelId, { kind: "click", x: 9, y: 9 });
    tick(PERSON_HOLD_MS + 1);
    typing.release();
    expect(await acting).toMatchObject({ code: "browser_control_paused" });
    await input;
    expect(fake.sent).toEqual([`1 type ${"y".repeat(32)}`, "1 click 9,9"]);
    await controls.act(panelId, key, { kind: "press", key: "Tab" });
    expect(fake.sent.at(-1)).toBe("1 press Tab");
  }));

  it("a start that waited for the roster is refused once the panel closed meanwhile", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const rosterRead = Promise.withResolvers<SessionSnapshot>();
    const { controls, panels, panelId } = await setup(dir, fake.open, () => rosterRead.promise);
    const starting = controls.start(panelId, "w1:p9").then(() => null, (error: unknown) => error);
    await panels.close(panelId);
    rosterRead.resolve(roster([...TWO_TABS, pane("w1:p9", "w1:t1", "term-new")]));
    expect(await starting).toMatchObject({ code: "browser_panel_closed" });
    expect(fake.opened).toHaveLength(0);
  }));

  it("a start whose server stopped while it waited for the roster opens no browser", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const rosterRead = Promise.withResolvers<SessionSnapshot>();
    const { controls, panelId } = await setup(dir, fake.open, () => rosterRead.promise);
    const starting = controls.start(panelId, "w1:p9").then(() => null, (error: unknown) => error);
    controls.stop();
    rosterRead.resolve(roster([...TWO_TABS, pane("w1:p9", "w1:t1", "term-new")]));
    expect(await starting).toMatchObject({ code: "browser_control_unavailable" });
    expect(fake.opened).toHaveLength(0);
  }));

  it("gives no key for a control that ended while its page first loaded", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open);
    const loading = fake.hold("navigate");
    const starting = controls.start(panelId, "w1:p1").then(() => null, (error: unknown) => error);
    await loading.began;
    roster(TWO_TABS.filter((candidate) => candidate.pane_id !== "w1:p1"));
    loading.release();
    expect(await starting).toMatchObject({ code: "browser_control_ended" });
    expect(fake.opened[0]!.closed).toBe(true);
  }));

  it("says the person's input did not reach the page when the control ended before its turn", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const typing = fake.hold("type");
    const acting = controls.act(panelId, key, { kind: "type", text: "z" }).then(() => null, (error: unknown) => error);
    await typing.began;
    const input = controls.input(panelId, { kind: "click", x: 3, y: 3 }).then(() => null, (error: unknown) => error);
    controls.endByAgent(panelId, key);
    typing.release();
    await acting;
    expect(await input).toMatchObject({ code: "browser_control_ended" });
    expect(fake.sent).toEqual(["1 type z"]);
  }));

  it("wakes a waiting reader when another read finds the person's hold lapsed", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId, tick } = await setup(dir, pages().open);
    await controls.start(panelId, "w1:p1");
    await controls.input(panelId, { kind: "click", x: 1, y: 1 });
    const held = await controls.state(panelId);
    expect(held.control?.holder).toBe("person");
    const waiting = controls.state(panelId, held.seq);
    tick(PERSON_HOLD_MS);
    expect((await controls.state(panelId)).control?.holder).toBe("agent");
    expect((await waiting).control?.holder).toBe("agent");
  }));
});

describe("review round 2", () => {
  it("the person's input does not wait for the agent's page load, and the load answers paused", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const loading = fake.hold("navigate");
    const navigating = controls.act(panelId, key, { kind: "navigate", url: "http://localhost:5173/slow" }).then(() => null, (error: unknown) => error);
    await loading.began;
    await controls.input(panelId, { kind: "click", x: 1, y: 1 });
    expect(fake.sent).toEqual(["1 click 1,1"]);
    expect(await navigating).toMatchObject({ code: "browser_control_paused" });
    loading.release();
  }));

  it("opens any web page, and nothing that is not one", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    for (const url of ["file:///etc/passwd", "chrome://settings/", "javascript:alert(1)", "data:text/html,x", "http://user:pw@example.com/"]) {
      await refused(controls.act(panelId, key, { kind: "navigate", url }), "browser_not_web");
    }
    for (const url of ["https://example.com/", "http://192.168.1.20:3000/", "http://127.0.0.1:4000/x"]) {
      expect(await controls.act(panelId, key, { kind: "navigate", url })).toMatchObject({ kind: "done", url });
    }
  }));

  it("drives a panel of a site", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels } = await setup(dir, fake.open);
    const site = await panels.open({ machineId: "local", paneId: "w1:p3", url: "https://example.com/" });
    const { control, key } = await controls.start(site.id, "w1:p3");
    expect(control).toMatchObject({ url: "https://example.com/", runs_in: "pc" });
    await controls.act(site.id, key, { kind: "click", selector: "a" });
    expect(fake.sent).toEqual(["1 click 40,60"]);
  }));
});

interface CdpMessage { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string; data?: string }; sessionId?: string }

/** A tool's connection to a control's page over its DevTools Protocol, opened as Playwright opens one: the key in its header. */
async function tool(url: string, key: string) {
  const socket = new WebSocket(url, { headers: { [KEY_HEADER]: key } } as unknown as string[]);
  const messages: CdpMessage[] = [];
  const waiting = new Map<number, (message: CdpMessage) => void>();
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as CdpMessage;
    messages.push(message);
    if (message.id !== undefined) waiting.get(message.id)?.(message);
  });
  socket.addEventListener("close", (event) => closed.resolve({ code: event.code, reason: event.reason }));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("the connection was refused")), { once: true });
  });
  let next = 0;
  const call = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CdpMessage> => {
    const id = ++next;
    const { promise, resolve } = Promise.withResolvers<CdpMessage>();
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    return promise;
  };
  /** the page's session, as the tool gets it when it connects */
  const attached = async (): Promise<string> => {
    await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    return messages.find((message) => message.method === "Target.attachedToTarget")?.params?.["sessionId"] as string;
  };
  return { call, attached, messages, closed: closed.promise, close: () => socket.close() };
}

/** A WebSocket handshake to `url` as raw HTTP, for one that is refused: its status and its JSON body. */
function handshake(url: string, headers: Record<string, string>): Promise<{ status: number; body: unknown }> {
  const { hostname, port, pathname } = new URL(url);
  const fields = { host: `${hostname}:${port}`, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers };
  const request = [`GET ${pathname} HTTP/1.1`, ...Object.entries(fields).map(([name, value]) => `${name}: ${value}`), "", ""].join("\r\n");
  return new Promise((resolve, reject) => {
    let text = "";
    const socket = connect({ host: hostname, port: Number(port) }, () => socket.write(request));
    socket.setEncoding("utf8");
    socket.on("error", reject);
    socket.on("data", (chunk: string) => {
      text += chunk;
      const end = text.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = Number(/content-length: *(\d+)/i.exec(text.slice(0, end))?.[1] ?? 0);
      if (text.length < end + 4 + length) return;
      socket.destroy();
      resolve({ status: Number(text.split(" ")[1]), body: length === 0 ? null : JSON.parse(text.slice(end + 4, end + 4 + length)) });
    });
  });
}

/** Waits a little for what a closed socket's other end does next. */
async function soon(done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !done(); tries++) await Bun.sleep(10);
}

describe("an agent's own DevTools Protocol connection", () => {
  it("is named by the start, on this PC's loopback, and reaches the control's page on a session of its own", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      expect(cdp).toEqual({ url: expect.stringMatching(new RegExp(`^ws://127\\.0\\.0\\.1:\\d+/cdp/${panelId}$`)), header: KEY_HEADER });
      const agent = await tool(cdp!.url, key);
      expect((await agent.call("Browser.getVersion")).result).toMatchObject({ product: expect.stringContaining("HeadlessChrome") });
      const session = await agent.attached();
      expect(fake.wires[0]!.attached).toEqual([session]);
      expect((await agent.call("Page.navigate", { url: "https://example.com/" }, session)).result).toEqual({ method: "Page.navigate" });
      expect(fake.wires[0]!.forwarded.map((one) => [one.method, one.sessionId])).toEqual([["Page.navigate", session]]);
      // the panel says what the agent did, as it says an action's
      expect((await controls.state(panelId)).control?.last_action).toMatchObject({ by: "agent", kind: "navigate", target: "https://example.com/" });
      agent.close();
      await soon(() => fake.wires[0]!.listening() === 0);
      expect(fake.wires[0]!.detached).toEqual([session]);
    } finally {
      controls.stop();
    }
  }));

  it("is offered only where the server listens for it", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId } = await setup(dir, pages().open);
    expect((await controls.start(panelId, "w1:p1")).cdp).toBeUndefined();
  }));

  it("is let in for the control's key alone, from this PC itself, with no page's Origin", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      const url = cdp!.url;
      const refusal = (code: string) => ({ body: { error: { code } } });
      expect(await handshake(url, { [KEY_HEADER]: "a guess" })).toMatchObject({ status: 403, ...refusal("browser_control_not_yours") });
      expect(await handshake(url, {})).toMatchObject({ status: 403, ...refusal("browser_control_not_yours") });
      // a page of a site sends its Origin; a proxy its own headers; a name rebound to this PC its own Host
      for (const headers of [{ origin: "https://example.com" }, { origin: "http://127.0.0.1:7317" }, { "x-forwarded-for": "100.64.0.9" }, { forwarded: "for=100.64.0.9" }, { host: "evil.example:80" }]) {
        expect(await handshake(url, { [KEY_HEADER]: key, ...headers })).toMatchObject({ status: 403, ...refusal("browser_control_elsewhere") });
      }
      expect(await handshake(url.replace(panelId, "bp_0000000000000000"), { [KEY_HEADER]: key })).toMatchObject({ status: 404, ...refusal("browser_control_ended") });
      expect(await handshake(url.replace(`/cdp/${panelId}`, "/json/version"), { [KEY_HEADER]: key })).toMatchObject({ status: 404 });
      // a caller on another PC is no loopback peer, whatever it says of itself
      const here = new Headers({ host: "127.0.0.1:9" });
      for (const address of ["192.168.1.20", "100.64.0.9", "::ffff:10.0.0.2", "fe80::1", null]) expect(fromElsewhere(address, here)).toBe(true);
      expect(fromElsewhere("127.0.0.1", here)).toBe(false);
      expect(fromElsewhere("::1", new Headers({ host: "[::1]:9" }))).toBe(false);
      expect(fake.wires[0]!.listening()).toBe(0);
      (await tool(url, key)).close();
      // an ended control's key opens nothing while another control keeps the listener
      const site = await panels.open({ machineId: "local", paneId: "w1:p3", url: "https://example.com/" });
      await controls.start(site.id, "w1:p3");
      controls.endByAgent(panelId, key);
      expect(await handshake(url, { [KEY_HEADER]: key })).toMatchObject({ status: 404, ...refusal("browser_control_ended") });
    } finally {
      controls.stop();
    }
  }));

  it("acts on the page only while the agent holds it: the person's hold refuses what acts, naming browser_control_paused, and reads still answer", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      const agent = await tool(cdp!.url, key);
      const session = await agent.attached();
      const press = { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 };
      await controls.input(panelId, { kind: "click", x: 1, y: 1 });
      const paused = await agent.call("Input.dispatchMouseEvent", press, session);
      expect(paused.error).toMatchObject({ code: -32000, data: "browser_control_paused" });
      expect(paused.error?.message).toContain("browser_control_paused");
      const script = await agent.call("Runtime.evaluate", { expression: "location.href = 'https://example.org/'" }, session);
      expect(script.result).toMatchObject({ exceptionDetails: { exception: { description: expect.stringContaining("browser_control_paused") } } });
      expect((await agent.call("Page.captureScreenshot", {}, session)).result).toEqual({ method: "Page.captureScreenshot" });
      controls.handBack(panelId);
      expect((await agent.call("Input.dispatchMouseEvent", press, session)).result).toEqual({ method: "Input.dispatchMouseEvent" });
      // and once the person has left the page alone long enough
      await controls.input(panelId, { kind: "press", key: "Tab" });
      expect((await agent.call("Input.dispatchMouseEvent", press, session)).error?.data).toBe("browser_control_paused");
      tick(PERSON_HOLD_MS);
      expect((await agent.call("Input.dispatchMouseEvent", press, session)).result).toEqual({ method: "Input.dispatchMouseEvent" });
      expect(fake.wires[0]!.forwarded.map((one) => one.method)).toEqual(["Page.captureScreenshot", "Input.dispatchMouseEvent", "Input.dispatchMouseEvent"]);
      expect(fake.sent).toEqual(["1 click 1,1", "1 press Tab"]);
      agent.close();
    } finally {
      controls.stop();
    }
  }));

  it("closes when the control ends: by the agent, on a new start, with the agent's pane, with the page and with the server", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open, undefined, true);
    const ended = { code: CLOSE_ENDED, reason: "browser_control_ended" };
    const connected = async (paneId: string) => {
      const { cdp, key } = await controls.start(panelId, paneId);
      const agent = await tool(cdp!.url, key);
      return { agent, key, session: await agent.attached(), wire: fake.wires.at(-1)! };
    };
    try {
      const first = await connected("w1:p1");
      controls.endByAgent(panelId, first.key);
      expect(await first.agent.closed).toEqual(ended);
      await soon(() => first.wire.listening() === 0);
      expect(first.wire.detached).toEqual([first.session]);

      const second = await connected("w1:p1");
      const third = await connected("w1:p1");
      expect(await second.agent.closed).toEqual(ended);

      roster(TWO_TABS.filter((candidate) => candidate.pane_id !== "w1:p1"));
      expect(await third.agent.closed).toEqual(ended);

      const fourth = await connected("w1:p2");
      fake.opened.at(-1)!.crash();
      expect(await fourth.agent.closed).toEqual(ended);

      const fifth = await connected("w1:p2");
      controls.stop();
      expect(await fifth.agent.closed).toEqual(ended);
      for (const each of [second, third, fourth, fifth]) await soon(() => each.wire.listening() === 0);
      expect(fake.wires.map((wire) => wire.listening())).toEqual([0, 0, 0, 0, 0]);
    } finally {
      controls.stop();
    }
  }));
});

describe("review round 3", () => {
  it("ends with its panel when the panels let go of it on their own, with no roster change told to the controls", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      const agent = await tool(cdp!.url, key);
      // the panels' own recheck reads a roster without the panel's tabs: only the panels hear of it
      panels.observe([pc([pane("w1:p3", "w1:t3", "term-c")])]);
      expect(panels.list().map((panel) => panel.id)).not.toContain(panelId);
      expect(fake.opened[0]!.closed).toBe(true);
      await refused(controls.act(panelId, key, { kind: "press", key: "Enter" }), "browser_control_ended");
      expect((await agent.closed).reason).toBe("browser_control_ended");
    } finally {
      controls.stop();
    }
  }));

  it("listens no more once the last control has ended, and again, on a port of its own, for the next one", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const first = await controls.start(panelId, "w1:p1");
      controls.endByAgent(panelId, first.key);
      let answer = "";
      for (let tries = 0; tries < 50 && answer !== "ECONNREFUSED"; tries++) {
        answer = await handshake(first.cdp!.url, { [KEY_HEADER]: first.key }).then(() => "answered", (error: { code?: string }) => error.code ?? "failed");
        if (answer !== "ECONNREFUSED") await Bun.sleep(20);
      }
      expect(answer).toBe("ECONNREFUSED");
      const second = await controls.start(panelId, "w1:p1");
      const agent = await tool(second.cdp!.url, second.key);
      expect((await agent.call("Browser.getVersion")).result).toMatchObject({ protocolVersion: "1.3" });
      agent.close();
    } finally {
      controls.stop();
    }
  }));

  it("shows a reload in the panel as opening the page's own address", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      const agent = await tool(cdp!.url, key);
      const session = await agent.attached();
      await agent.call("Page.reload", {}, session);
      expect((await controls.state(panelId)).control?.last_action).toMatchObject({ by: "agent", kind: "navigate", target: "http://localhost:5173/" });
      agent.close();
    } finally {
      controls.stop();
    }
  }));
});
