import { describe, expect, it, jest, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { agentAction, CONTROL_WAIT_MS, KEY_HEADER, PERSON_HOLD_MS, PERSON_WRITE_MS, type AgentAction, type ControlFrame, type PageDialog, type PageFile } from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_CONTROL_END_REASONS, BROWSER_REFUSALS, browserNotStarted, PAGE_REFUSALS } from "../../../../packages/protocol/browser-panel.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { OPENCODE_LAST_SEEN_SOURCE } from "../../../../packages/protocol/opencode-session.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { CLOSE_ENDED, fromElsewhere } from "./agent-cdp-server.ts";
import { BrowserControls } from "./browser-control.ts";
import { type BrowserPanelRefused, BrowserPanels, type PanelRefusal } from "./browser-panels.ts";
import { type ControlledPage, IsFile, NotStarted, type OpenPage, type PageView, type PageWindow } from "./controlled-page.ts";
import { ActionFailed } from "./page-acts.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { TooLarge } from "./page-file-parts.ts";
import type { InputCall } from "./page-input.ts";
import { KEEPS } from "./page-turns.ts";
import { coming, fakePage, fakeWire, inputLines } from "./page-wire.test-helpers.ts";
import { conversation, pane, pc, roster, talks } from "./roster.test-helpers.ts";

/** A page that records, in one list for every page, each input it was `sent`, and in another the kind of all that it was `asked`; `hold` keeps its next call of a kind pending. A window it `opens` is one more, named as `1.1`. While what it `asks` is open it does nothing. */
function pages() {
  const sent: string[] = [], asked: string[] = [];
  const opened: (ControlledPage & { closed: boolean; fresh: boolean; views: (PageView | null)[]; inputs: string[][]; ends: (AbortSignal | undefined)[]; frame(frame: ControlFrame | null, at?: string, document?: string): void; leads(to: string): void; opens(url: string): PageWindow & { readonly ready: Promise<unknown> | undefined }; asks(...dialogs: PageDialog[]): void; crash(): void })[] = [];
  /** each page's DevTools Protocol, as an agent's own connection meets it */
  const wires: ReturnType<typeof fakeWire>[] = [];
  const held = new Map<string, { gate: PromiseWithResolvers<void>; began: PromiseWithResolvers<void> }>();
  const step = async (kind: string, record: string): Promise<void> => {
    const hold = held.get(kind);
    held.delete(kind);
    asked.push(kind);
    if (record !== "") sent.push(record);
    hold?.began.resolve();
    await hold?.gate.promise;
  };
  const open: OpenPage = async ({ onFrame, onChange, onWindow, onExit }, options) => {
    const n = opened.length + 1;
    let url = "";
    const wired = fakeWire(`target-${n}`);
    wires.push(wired);
    const views: (PageView | null)[] = [];
    const inputs: string[][] = [];
    /** what would end each of them while it waits for a page that has just come */
    const ends: (AbortSignal | undefined)[] = [];
    const plain = fakePage("", () => undefined);
    const leads = (to: string): void => { url = to; onChange?.(); };
    /** the dialogs that are open, or open once the one before is answered */
    const dialogs: PageDialog[] = [], still = (): void => { if (dialogs.length > 0) throw new DialogOpen(); };
    /** what the page and each window of it do with what they are given */
    const does = (name: string, at: () => string, title: string) => ({
      evaluate: async (script: string) => {
        still();
        await step("evaluate", "");
        return script.includes("scrollIntoView") ? { x: 40, y: 60, name: "Go", facts: { name: "Go" } } : { url: at(), title, text: "hello", cut: false, elements: [] };
      },
      input: async (calls: readonly InputCall[], waitMs?: number, given?: AbortSignal) => {
        still();
        ends.push(given);
        inputs.push(calls.map(([method, { type }]) => typeof type === "string" ? type : method));
        const { promise: late, reject } = Promise.withResolvers<never>(), timer = waitMs === undefined ? undefined : setTimeout(() => reject(new Error("no answer")), waitMs);
        await Promise.race([Promise.all(inputLines(calls).map((line) => step(line.split(" ")[0]!, `${name} ${line}`))), late]).finally(() => clearTimeout(timer));
      },
      look: async () => { still(); await step("look", ""); },
      screenshot: async () => { await step("screenshot", ""); return { data: "iVBORw0KGgo=", ...plain.size() }; },
      size: () => plain.size(),
    });
    const windows: PageWindow[] = [];
    let made = 0;
    const opens = (to: string) => {
      const name = `${n}.${++made}`, { waitsFor, over } = coming(), window: PageWindow = fakePage(to, (line) => sent.push(`${name} ${line}`), {
        targetId: `target-${name}`, title: () => "Sign in", waitsFor, ...does(name, () => to, "Sign in"),
        close: () => { windows.splice(windows.indexOf(window), 1); onChange?.(); },
      });
      windows.push(window);
      onWindow?.(window);
      onChange?.();
      return Object.assign(window, { ready: over() });
    };
    const page = {
      ...plain, targetId: `target-${n}`, wire: wired.wire, closed: false, fresh: options?.fresh === true,
      url: () => url, title: () => "Test page", ...does(`${n}`, () => url, "Test page"), windows: () => windows, front: (): PageWindow => windows.at(-1) ?? page, tabs: (): PageWindow[] => [page, ...windows],
      navigate: async (to: string, signal?: AbortSignal) => {
        const stopped = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("wait stopped")), { once: true }));
        url = to;
        await Promise.race([step("navigate", ""), stopped]);
      },
      dialog: () => dialogs[0],
      answer: async (dialog: string, accept: boolean, text?: string) => {
        if (dialogs[0]?.id !== dialog) return false;
        dialogs.shift();
        sent.push([n, "answers", dialog, accept, ...(text === undefined ? [] : [text])].join(" "));
        onChange?.();
        return true;
      },
      asks: (...given: PageDialog[]) => { dialogs.push(...given); onChange?.(); },
      go: async (to: Parameters<ControlledPage["go"]>[0]) => { if (typeof to === "string") sent.push(`${n} ${to}`); else leads(to.url); },
      view: async (next: PageView | null) => { views.push(next); await plain.view(next); },
      close() { page.closed = true; },
      views, inputs, ends, frame: onFrame, leads, opens, crash: onExit,
    };
    opened.push(page);
    return page;
  };
  /** The next call of `kind` stays pending until it is released or failed; `began` resolves once that call began. */
  const hold = (kind: string): { began: Promise<void>; release: () => void; fail: () => void } => {
    const gate = Promise.withResolvers<void>();
    const began = Promise.withResolvers<void>();
    held.set(kind, { gate, began });
    return { began: began.promise, release: () => gate.resolve(), fail: () => gate.reject(new Error("the page failed")) };
  };
  return { open, sent, asked, opened, hold, wires };
}

const TWO_TABS = [pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t2", "term-b"), pane("w1:p3", "w1:t3", "term-c")];
const ofIts = (more: Partial<HerdrPane>): HerdrPane[] => [{ ...TWO_TABS[0]!, ...more }, ...TWO_TABS.slice(1)];

async function setup(dir: string, open: OpenPage, localSnapshot?: () => Promise<SessionSnapshot>, cdp = false, hands?: (path: string) => Promise<string>) {
  let machines = [pc(TWO_TABS)];
  let clock = 1_000;
  let keys = 0;
  const asks: [string, boolean, string | undefined][] = [];
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines, now: () => clock, localSnapshot });
  const controls: BrowserControls = new BrowserControls({ panels, machines: () => machines, openPage: open, comesMs: 0, now: () => clock, newKey: () => `key-${++keys}-secret`, localSnapshot: localSnapshot ?? (async () => machines[0]!.snapshot ?? roster([])), conversation, cdp, hands, asks: (paneId, waiting) => { asks.push([paneId, waiting, controls.askedBy(paneId)?.reason]); } });
  const page = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
  await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/" });
  return {
    panels, controls, panelId: page.id,
    /** what the PC was told of each pane's agent that began to wait, or did no more, and what that asked by then */
    asks,
    /** null for one that is not read */
    roster: (panes: HerdrPane[] | null): void => { machines = [pc(panes)]; panels.observe(machines); controls.observe(); },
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

  it("uses the agent pane that opened a panel when control is requested from its empty placement pane", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, roster } = await setup(dir, fake.open);
    roster([{ ...TWO_TABS[0]!, agent: "claude" }, TWO_TABS[1]!, TWO_TABS[2]!]);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p2", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    const { control } = await controls.start(panel.id, "w1:p2");
    expect(control.agent.pane_id).toBe("w1:p1");
  }));

  it("calls for the person at the OmO pane when herdr-core reports a split shell with a null agent", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panels, roster, asks } = await setup(dir, pages().open);
    const opener = { ...TWO_TABS[0]!, agent: "omo" }, shell = { ...pane("t2", opener.tab_id, "t2"), agent: null };
    roster([opener, shell]);
    const { id } = await panels.open({ machineId: "local", paneId: shell.pane_id, url: "https://example.com/", placement: "pane", agentPane: opener.pane_id });
    const { control, key } = await controls.start(id, shell.pane_id);
    expect(control.agent.pane_id).toBe(opener.pane_id);
    await controls.handOver(id, key, "Check the form");
    expect(asks).toEqual([[opener.pane_id, true, "Check the form"]]);
    expect(controls.askedBy(shell.pane_id)).toBeUndefined();
    controls.handBack(id);
    roster([opener]);
    expect((await controls.act(id, key, { kind: "read" })).kind).toBe("read");
  }));

  it("resolves each placement owner to its own opener when agents reuse one page address", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, roster } = await setup(dir, fake.open);
    const panes = [
      { ...TWO_TABS[0]!, agent: "claude" }, { ...TWO_TABS[1]!, agent: "codex" },
      TWO_TABS[2]!, pane("w1:p4", "w1:t4", "term-d"),
    ];
    roster(panes);
    const first = await panels.open({ machineId: "local", paneId: "w1:p3", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    const second = await panels.open({ machineId: "local", paneId: "w1:p4", url: "https://example.com/", placement: "pane", agentPane: "w1:p2" });
    expect(first.id).toBe(second.id);
    expect(await panels.agentPaneFor(first.id, "w1:p3")).toBe("w1:p1");
    expect(await panels.agentPaneFor(first.id, "w1:p4")).toBe("w1:p2");
    const control = await controls.start(first.id, "w1:p3");
    await refused(controls.start(first.id, "w1:p4"), "browser_control_held");
    expect((await controls.act(first.id, control.key, { kind: "read" })).kind).toBe("read");
  }));

  it("is told by the pane of its agent, with the panel's address and the pane it is shown beside, until it ends", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panels, panelId, tick, roster } = await setup(dir, pages().open);
    expect(controls.drivenBy("w1:p3")).toBeUndefined();
    await controls.start(panelId, "w1:p3");
    expect(["w1:p1", "w1:p2", "w1:p3", "w9:p9"].map((pane) => controls.drivenBy(pane))).toEqual([undefined, undefined, { url: "http://localhost:5173/", at: 1_000, driven: "w1:p2" }, undefined]);
    // the newest of two
    const second = await panels.open({ machineId: "local", paneId: "w1:p3", url: "http://localhost:4000/" });
    tick(5);
    await controls.start(second.id, "w1:p3");
    expect(controls.drivenBy("w1:p3")).toEqual({ url: "http://localhost:4000/", at: 1_005, driven: "w1:p3" });
    // an agent of another kind has come into the pane
    roster([TWO_TABS[0]!, TWO_TABS[1]!, { ...TWO_TABS[2]!, agent: "codex" }]);
    expect(controls.drivenBy("w1:p3")).toBeUndefined();
    roster(TWO_TABS);
    expect(controls.drivenBy("w1:p3")).toBeDefined();
    roster([TWO_TABS[0]!, TWO_TABS[1]!, pane("w1:p3", "w1:t3", "term-other")]);
    expect(controls.drivenBy("w1:p3")).toBeUndefined();
  }));

  it("is told of an agent that came into its pane just before, which the kept roster does not show yet", () => withTempDir("ovis-control-", async (dir) => {
    const come = TWO_TABS.map((one) => ({ ...one, agent: "claude" })), now = await setup(dir, pages().open, async () => roster(come));
    const { key } = await now.controls.start(now.panelId, "w1:p1");
    now.roster(come);
    expect(now.controls.drivenBy("w1:p1")).toBeDefined();
    expect(now.controls.beside("w1:p1")?.id).toBe(now.panelId);
    await now.controls.handOver(now.panelId, key, "Sign in, please");
    expect(now.controls.askedBy("w1:p1")?.reason).toBe("Sign in, please");
  }));

  it("runs on the agent profile, or on an empty one of its own when asked for a fresh one", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    expect((await controls.start(panelId, "w1:p1")).control.profile).toBe("agent");
    expect((await controls.start(panelId, "w1:p1", { fresh: true })).control.profile).toBe("fresh");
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

  it("tells an agent by its name which browser did not start, after one try, and keeps nothing of it", () => withTempDir("ovis-control-", async (dir) => {
    let tries = 0, why: Error = new NotStarted("Brave", new Error("the browser ended as it started. It said: a secret of the PC"));
    const { controls, panelId } = await setup(dir, async () => { tries += 1; throw why; }), warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const refusal = (): Promise<BrowserPanelRefused | null> => controls.start(panelId, "w1:p1").then(() => null, (error: unknown) => error as BrowserPanelRefused);
    try {
      const failure = await refusal();
      expect([failure?.code, failure?.status, tries, controls.drivenBy("w1:p1")]).toEqual(["browser_control_unavailable", 501, 1, undefined]);
      expect(failure?.message).toBe(browserNotStarted("Brave"));
      // why it did not is in the log alone
      expect(failure?.message).not.toContain("secret");
      expect(warn.mock.calls.flat().join()).toContain("Brave did not start: the browser ended as it started. It said: a secret of the PC");
      // a PC without any has no name to tell
      why = new Error("no Chrome, Chromium, Edge or Brave found (set OVIS_CHROME_PATH)");
      expect((await refusal())?.message).toBe(BROWSER_REFUSALS.browser_control_unavailable.message);
    } finally { warn.mockRestore(); }
  }));
});

describe("two agents", () => {
  it("one drives the page; the other is refused until that one's pane is gone", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, roster } = await setup(dir, fake.open);
    const both = await Promise.allSettled([controls.start(panelId, "w1:p1"), controls.start(panelId, "w1:p2")]);
    expect(both.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((both[1] as PromiseRejectedResult).reason).toMatchObject({ code: "browser_control_held" });
    expect(fake.opened).toHaveLength(1);
    const { key } = (both[0] as PromiseFulfilledResult<{ key: string }>).value;
    await refused(controls.act(panelId, "a guess", { kind: "click", x: 1, y: 1 }), "browser_control_not_yours");
    await controls.act(panelId, key, { kind: "click", x: 5, y: 6 });
    expect(fake.sent).toEqual(["1 click 5,6"]);
    // who opens that address meanwhile gets a page of its own; whoever is not known does not
    const opens = async (agentPane: string) => (await panels.open({ machineId: "local", paneId: "w1:p2", url: panels.get(panelId).url, agentPane })).id === panelId;
    expect([await opens("w1:p1"), await opens("w1:p2"), await opens("w9:p9")]).toEqual([true, false, true]);

    roster(TWO_TABS.filter((candidate) => candidate.pane_id !== "w1:p1"));
    expect(fake.opened[0]!.closed).toBe(true);
    const second = await controls.start(panelId, "w1:p2");
    expect(second.control.agent.pane_id).toBe("w1:p2");
    await refused(controls.act(panelId, key, { kind: "click", x: 5, y: 6 }), "browser_control_not_yours");
    expect(fake.sent).toEqual(["1 click 5,6"]);
  }));

  it("the same agent starting again gets a new key and the old one drives nothing", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open);
    roster(ofIts(talks("one")));
    const first = await controls.start(panelId, "w1:p1");
    const second = await controls.start(panelId, "w1:p1");
    expect(second.key).not.toBe(first.key);
    expect(fake.opened[0]!.closed).toBe(true);
    await refused(controls.act(panelId, first.key, { kind: "press", key: "Enter" }), "browser_control_not_yours");
    expect(fake.sent).toEqual([]);
  }));
});

describe("a stale address", () => {
  it("refuses a shell that does not own the panel and a pane that is absent without ending the real control", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels } = await setup(dir, fake.open);
    const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/", agentPane: "w1:p1" });
    const { key } = await controls.start(id, "w1:p1");
    await refused(controls.start(id, "w1:p3"), "browser_control_held");
    await refused(controls.start(id, "w9:p9"), "pane_not_found");
    expect((await controls.act(id, key, { kind: "read" })).kind).toBe("read");
  }));

  it("does not resume a control when another run reuses pane and tab numbers without terminal IDs", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open);
    const sameNumbers = [pane("w1:p1", "w1:t1", ""), ...TWO_TABS.slice(1)];
    roster(sameNumbers);
    const first = await controls.start(panelId, "w1:p1");
    roster(sameNumbers);
    const ended = await controls.act(panelId, first.key, { kind: "read" }).then(() => null, (error: unknown) => error as Error);
    if (ended === null) throw new Error("expected the old run to end");
    expect(ended).toMatchObject({ code: "browser_control_ended" });
    const second = await controls.start(panelId, "w1:p1");
    expect(second.control.agent).toEqual({ tab_id: "w1:t1", pane_id: "w1:p1" });
    expect(fake.opened).toHaveLength(2);
    expect(fake.opened[0]!.closed).toBe(true);
  }));

  it("does not let a current agent in the placement pane replace the opener's control", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, roster } = await setup(dir, fake.open);
    roster([{ ...TWO_TABS[0]!, agent: "claude" }, TWO_TABS[1]!, TWO_TABS[2]!]);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p2", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    const first = await controls.start(panel.id, "w1:p2");
    roster([{ ...TWO_TABS[0]!, agent: "claude" }, { ...TWO_TABS[1]!, agent: "codex" }, TWO_TABS[2]!]);
    await refused(controls.start(panel.id, "w1:p2"), "browser_control_held");
    expect((await controls.act(panel.id, first.key, { kind: "read" })).kind).toBe("read");
  }));

  it("does not call a pane closed while its new agent is only in the fresh roster a pane closure", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const fresh = [...TWO_TABS, { ...pane("w1:p4", "w1:t4", "term-d"), agent: "claude" }];
    const current = roster(fresh);
    const { controls, panels, roster: setRoster } = await setup(dir, fake.open, async () => current);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p4", url: "https://example.com/", placement: "pane", agentPane: "w1:p4" });
    const started = await controls.start(panel.id, "w1:p4");
    panels.close(panel.id);
    await refused(controls.act(panel.id, started.key, { kind: "read" }), "browser_control_ended");
    const error = await controls.act(panel.id, started.key, { kind: "read" }).then(() => null, (failure: unknown) => failure as Error);
    expect(error?.message).toBe(BROWSER_CONTROL_END_REASONS.pageClosed);
    setRoster(fresh);
  }));

  /** an agent whose pane only a read taken now shows, as one that has just been started */
  const NEW = { ...pane("w1:p4", "w1:t4", "term-d"), agent: "claude" };

  it("a page that its agent drives stays while a roster read for it shows that one, however long the kept one does not, and goes once none does", () => withTempDir("ovis-control-", async (dir) => {
    jest.useFakeTimers();
    try {
      let now = [...TWO_TABS, NEW];
      const fake = pages(), { controls, panels, panelId, roster: kept, tick } = await setup(dir, fake.open, async () => roster(now));
      const { key } = await controls.start(panelId, "w1:p4"), read = () => controls.act(panelId, key, { kind: "read" });
      const closed = new Promise<void>((resolve) => { controls.listen(() => { if (fake.opened[0]!.closed) resolve(); }); });
      for (let minutes = 0; minutes < 5; minutes++) {
        kept(TWO_TABS);
        tick(60_000);
        jest.advanceTimersByTime(60_000);
        expect((await read()).kind).toBe("read");
      }
      now = TWO_TABS;
      jest.advanceTimersByTime(60_000);
      await closed;
      await expect(read()).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.paneClosed });
      // the panel is beside another pane, which is there still
      expect(panels.get(panelId).id).toBe(panelId);
    } finally { jest.useRealTimers(); }
  }));

  it("a page that a person has stays as its agent goes that the kept roster never showed, and whoever lists those that are left hears of it", () => withTempDir("ovis-control-", async (dir) => {
    jest.useFakeTimers();
    try {
      let now = [...TWO_TABS, NEW];
      const fake = pages(), { controls, panelId, tick } = await setup(dir, fake.open, async () => roster(now));
      await controls.start(panelId, "w1:p4");
      controls.take(panelId);
      expect(controls.left()).toEqual([]);
      const told = new Promise<string[]>((resolve) => { controls.listen(() => { if (controls.left().length > 0) resolve(controls.left().map(({ pane }) => pane)); }); });
      now = TWO_TABS;
      tick(60_000);
      jest.advanceTimersByTime(60_000);
      expect([await told, fake.opened[0]!.closed]).toEqual([["w1:p4"], false]);
    } finally { jest.useRealTimers(); }
  }));

  it("a page that a person gives back stays, too, though the kept roster has long not shown the agent that goes on in it", () => withTempDir("ovis-control-", async (dir) => {
    jest.useFakeTimers();
    try {
      const fake = pages(), { controls, panels, roster: kept, tick } = await setup(dir, fake.open, async () => roster([...TWO_TABS, NEW]));
      await controls.openBeside("w1:p1", "https://example.com/");
      const { id } = controls.beside("w1:p1")!, listed = new Promise<void>((resolve) => { panels.subscribe(() => { if (panels.list().some((panel) => panel.id === id)) resolve(); }); });
      controls.handBack(id);
      await listed;
      const { key } = await controls.start(id, "w1:p4");
      for (let minutes = 0; minutes < 3; minutes++) {
        kept(TWO_TABS);
        controls.take(id);
        tick(60_000);
        jest.advanceTimersByTime(60_000);
        controls.handBack(id);
        expect([(await controls.act(id, key, { kind: "read" })).kind, fake.opened[0]!.closed]).toEqual(["read", false]);
      }
    } finally { jest.useRealTimers(); }
  }));

  it("keeps an ended start's reason when a replacement starts before its page load answers", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open);
    const loading = fake.hold("navigate");
    const first = controls.start(panelId, "w1:p1");
    await loading.began;
    roster(TWO_TABS.slice(1));
    const replacement = controls.start(panelId, "w1:p2");
    loading.release();
    const failure = await first.then(() => null, (error: unknown) => error as Error);
    await replacement;
    expect(failure).toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.paneClosed });
  }));

  it("a closed panel, or a pane ID given out again to another terminal, ends the control", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, roster } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    // herdr gave the same pane ID to a new terminal: it is another pane
    roster([pane("w1:p1", "w1:t1", "term-new"), ...TWO_TABS.slice(1)]);
    await refused(controls.act(panelId, key, { kind: "click", x: 1, y: 1 }), "browser_control_ended");

    const again = await controls.start(panelId, "w1:p2");
    panels.close(panelId);
    controls.observe();
    await refused(controls.act(panelId, again.key, { kind: "click", x: 1, y: 1 }), "browser_control_ended");
    await refused(controls.state(panelId), "browser_panel_closed");
    expect(fake.sent).toEqual([]);
    expect(fake.opened.every((page) => page.closed)).toBe(true);
  }));
});

describe("the person takes over", () => {
  it("mid-type: the agent sends nothing after the person's input, which goes to the page next", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const typing = fake.hold("type");
    const acting = controls.act(panelId, key, { kind: "type", text: "x".repeat(100), submit: true }).then(() => null, (error: unknown) => error);
    await typing.began;
    const input = controls.input(panelId, { kind: "click", x: 300, y: 200 });
    // nor what waited still for a page that has just come
    expect(fake.opened[0]!.ends.map((ends) => ends?.aborted)).toEqual([true]);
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

  it("mid-scroll: the steps after the person's input are not sent, and the one before it is not overtaken", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const scrolling = fake.hold("scroll");
    const acting = controls.act(panelId, key, { kind: "scroll", dy: 1_200 }).then(() => null, (error: unknown) => error);
    await scrolling.began;
    const input = controls.input(panelId, { kind: "press", key: "Escape" });
    expect(fake.sent).toEqual(["1 scroll 0,120"]);
    scrolling.release();
    expect(await acting).toMatchObject({ code: "browser_control_paused" });
    await input;
    expect(fake.sent).toEqual(["1 scroll 0,120", "1 press Escape"]);
  }));

  it("what they did there and that still waits as they give the page back does not come into the agent's turn", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const scrolling = fake.hold("scroll");
    const acting = controls.act(panelId, key, { kind: "scroll", dy: 100 }).then(() => null, (error: unknown) => error);
    await scrolling.began;
    const input = controls.input(panelId, { kind: "click", x: 300, y: 200 }).then(() => null, (error: unknown) => error);
    controls.handBack(panelId);
    scrolling.release();
    expect(await input).toBeInstanceOf(ActionFailed);
    expect(await acting).toMatchObject({ code: "browser_control_paused" });
    await controls.act(panelId, key, { kind: "press", key: "Tab" });
    expect(fake.sent).toEqual(["1 scroll 0,100", "1 press Tab"]);
  }));

  it("the agent may not even look, and drives again once handed back or once the person has left the page alone", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const taken = await controls.input(panelId, { kind: "click", x: 1, y: 2 });
    expect(taken).toMatchObject({ holder: "person", person_until: 1_000 + PERSON_HOLD_MS, last_action: { by: "person", kind: "take-over" } });
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_paused");
    await refused(controls.act(panelId, key, { kind: "screenshot" }), "browser_control_paused");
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

  it("a page they took is theirs until they give it back, however long they leave it and whatever they do in it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open);
    await refused(() => controls.take(panelId), "browser_control_ended");
    const { key } = await controls.start(panelId, "w1:p1");
    const taken = controls.take(panelId);
    expect(taken).toMatchObject({ holder: "person", url: "http://localhost:5173/", last_action: { by: "person", kind: "take-over" } });
    // no time at which it goes back by itself
    expect(taken).not.toHaveProperty("person_until");
    // the hold of a page they only use, which ends by itself, does not shorten this one
    await controls.input(panelId, { kind: "text", text: "hi" });
    tick(7 * 24 * 60 * 60_000);
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_paused");
    expect((await controls.state(panelId)).control).toMatchObject({ holder: "person", last_action: { by: "person", kind: "take-over" } });

    expect(controls.handBack(panelId)).toMatchObject({ holder: "agent", last_action: { by: "person", kind: "hand-back" } });
    expect(await controls.act(panelId, key, { kind: "read" })).toMatchObject({ page: { text: "hello" } });
  }));

  it("the agent neither ends the control nor starts a new one under them", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    await refused(controls.start(panelId, "w1:p1"), "browser_control_paused");
    await refused(() => controls.endByAgent(panelId, key), "browser_control_paused");
    expect(fake.opened.map((page) => page.closed)).toEqual([false]);
    controls.handBack(panelId);
    controls.endByAgent(panelId, key);
    expect(fake.opened.map((page) => page.closed)).toEqual([false]);
    expect(controls.drivenBy("w1:p1")).toBeUndefined();
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_ended");
    controls.close(panelId);
    expect(fake.opened.map((page) => page.closed)).toEqual([true]);
  }));

  it("a page they take while it first loads: the agent gets its key, and is not told where the page is", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const loading = fake.hold("navigate");
    const starting = controls.start(panelId, "w1:p1");
    await loading.began;
    controls.take(panelId);
    const { key, control } = await starting;
    expect(control).toMatchObject({ holder: "person", url: "", title: "", last_action: { by: "person", kind: "take-over" } });
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_paused");
    controls.handBack(panelId);
    expect(await controls.act(panelId, key, { kind: "read" })).toMatchObject({ page: { url: "http://localhost:5173/" } });
  }));

  type Way = (panel: Awaited<ReturnType<typeof setup>>) => Promise<unknown>;
  /** The two ways a person comes to hold the page, each with how it goes back to the agent. */
  const HOLDS: Record<"used" | "took", { hold: Way; giveBack: Way }> = {
    used: {
      hold: ({ controls, panelId }) => controls.input(panelId, { kind: "click", x: 1, y: 2 }),
      // they leave it alone, and the next look at the control finds their hold over
      giveBack: ({ controls, panelId, tick }) => { tick(PERSON_HOLD_MS); return controls.state(panelId); },
    },
    took: {
      hold: async ({ controls, panelId }) => controls.take(panelId),
      giveBack: async ({ controls, panelId }) => controls.handBack(panelId),
    },
  };

  it.each(["used", "took"] as const)("what was under way as they %s the page tells nothing of it, done or failed, though it is the agent's again by then", (how) => withTempDir("ovis-control-", async (dir) => {
    const { hold, giveBack } = HOLDS[how];
    const fake = pages();
    const panel = await setup(dir, fake.open);
    const { controls, panelId } = panel;
    const { key } = await controls.start(panelId, "w1:p1");
    const answer = (action: AgentAction) => controls.act(panelId, key, action).catch((error: unknown) => error);
    const running: { call: string; action: AgentAction }[] = [
      { call: "evaluate", action: { kind: "read" } },
      { call: "screenshot", action: { kind: "screenshot" } },
      { call: "click", action: { kind: "click", x: 5, y: 6 } },
      { call: "press", action: { kind: "press", key: "a" } },
    ];
    for (const { call, action } of running) {
      for (const end of ["release", "fail"] as const) {
        const page = fake.hold(call);
        const underWay = answer(action);
        const inTurn = answer({ kind: "read" });
        await page.began;
        // what they did there may have waited for the page too, and does not come into its turn either
        const held = hold(panel).catch((error: unknown) => error);
        await giveBack(panel);
        page[end]();
        expect(await underWay).toMatchObject({ code: "browser_control_paused" });
        expect(await inTurn).toMatchObject({ code: "browser_control_paused" });
        await held;
        // nor is it shown as what was last done
        expect((await controls.state(panelId)).control?.last_action?.by).toBe("person");
      }
    }
  }));

  it.each(["used", "took"] as const)("a tool on the page's DevTools Protocol hears nothing once they %s it, and connects anew once it is the agent's again", (how) => withTempDir("ovis-control-", async (dir) => {
    const { hold, giveBack } = HOLDS[how];
    const fake = pages();
    const panel = await setup(dir, fake.open, undefined, true);
    const { controls, panelId } = panel;
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      const agent = await tool(cdp!.url, key);
      const session = await agent.attached();
      const wire = fake.wires[0]!;
      wire.hold("Runtime.evaluate");
      const waiting = agent.call("Runtime.evaluate", { expression: "code.value", awaitPromise: true }, session);
      await soon(() => wire.forwarded.length === 1);
      const before = agent.messages.length;

      await hold(panel);
      expect((await waiting).result).toMatchObject({ exceptionDetails: { exception: { description: expect.stringContaining("browser_control_paused") } } });
      wire.event({ method: "Network.requestWillBeSent", params: { request: { url: "https://example.com/?code=123456" } }, sessionId: session });
      expect((await agent.call("Page.captureScreenshot", {}, session)).error?.data).toBe("browser_control_paused");
      expect(agent.messages.slice(before).filter((message) => message.method !== undefined)).toEqual([]);
      expect(await handshake(cdp!.url, { [KEY_HEADER]: key })).toMatchObject({ status: 409, body: { error: { code: "browser_control_paused" } } });

      await giveBack(panel);
      expect((await agent.closed).code).toBe(CLOSE_ENDED);
      const again = await tool(cdp!.url, key);
      expect((await again.call("Page.captureScreenshot", {}, await again.attached())).result).toEqual({ method: "Page.captureScreenshot" });
      again.close();
    } finally {
      controls.stop();
    }
  }));
});

describe("a page that a person only uses", () => {
  const REASON = "Sign in, please", SELF: AgentAction = { kind: "click", selector: "#go" };
  const settle = async (): Promise<void> => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); };
  const CLAUDE = ofIts({ agent: "claude", agent_status: "working" });
  /** one that an agent at work drives, and `comes` for: what each of its calls is answered by then, if it is */
  const driven = async (dir: string, cdp = false) => {
    const fake = pages(), test = await setup(dir, fake.open, undefined, cdp), { controls, panelId } = test;
    test.roster(CLAUDE);
    const started = await controls.start(panelId, "w1:p1"), { key } = started;
    fake.sent.length = 0;
    const comes = (action: AgentAction) => {
      const call: { said?: unknown; over: Promise<void> } = { over: Promise.resolve() };
      call.over = controls.act(panelId, key, action).then(({ kind }) => { call.said = kind; }, (error: BrowserPanelRefused) => { call.said = error.code ?? error.message; });
      return call;
    };
    return { ...test, fake, key, started, comes, uses: (how: keyof typeof KEEPS = "deed") => controls.uses(panelId, KEEPS[how]), waits: () => controls.beside("w1:p1")!.waits, holder: async () => (await controls.state(panelId)).control!.holder };
  };
  const using = (name: string, run: (test: Awaited<ReturnType<typeof driven>>) => Promise<void>, cdp = false): void => { it(name, () => withTempDir("ovis-control-", async (dir) => { const test = await driven(dir, cdp); try { await run(test); } finally { test.controls.stop(); } })); };

  using("has its agent wait for them where that only looks, tells whoever shows it so, and has it go on as soon as they have left it alone", async ({ controls, panelId, tick, comes, uses, waits }) => {
    expect(uses()).not.toBeNull();
    expect(controls.beside("w1:p1")).toMatchObject({ taken: true, held: true, driven: true, reason: undefined, waits: false });
    const reads = comes({ kind: "read" }), sees = comes({ kind: "screenshot" });
    await settle();
    expect([reads.said, sees.said, waits()]).toEqual([undefined, undefined, true]);
    // each thing that they do has it wait anew
    tick(PERSON_HOLD_MS - 1);
    uses();
    tick(PERSON_HOLD_MS - 1);
    // a window asks again and again
    await controls.state(panelId);
    await settle();
    expect(reads.said).toBeUndefined();
    tick(1);
    await controls.state(panelId);
    await Promise.all([reads.over, sees.over]);
    expect([reads.said, sees.said, waits(), controls.beside("w1:p1")!.taken]).toEqual(["read", "screenshot", false, false]);
  });

  using("is refused to an agent that would do something there, and once more after it: then that knows what is there, or was told", async ({ tick, comes, uses, fake }) => {
    uses();
    const now = comes(SELF);
    await now.over;
    tick(PERSON_HOLD_MS);
    const next = comes(SELF);
    await next.over;
    expect([now.said, next.said, fake.sent]).toEqual(["browser_control_paused", "browser_page_used", []]);
    // it is said once: whoever does not listen is not held up for good
    const again = comes(SELF);
    await again.over;
    expect([again.said, fake.sent]).toEqual(["done", ["1 click 40,60"]]);
    uses();
    tick(PERSON_HOLD_MS);
    await comes({ kind: "read" }).over;
    const known = comes(SELF);
    await known.over;
    expect(known.said).toBe("done");
  });

  using("is not waited for without an end", async ({ comes, uses }) => {
    jest.useFakeTimers();
    try {
      uses();
      const reads = comes({ kind: "read" });
      await settle();
      jest.advanceTimersByTime(CONTROL_WAIT_MS - 1);
      await settle();
      expect(reads.said).toBeUndefined();
      jest.advanceTimersByTime(1);
      await reads.over;
      expect(reads.said).toBe("browser_control_paused");
    } finally { jest.useRealTimers(); }
  });

  using("goes back by itself, though nobody asks for it meanwhile", async ({ controls, panelId, tick, uses }) => {
    jest.useFakeTimers();
    try {
      uses("wheel");
      const held = await controls.state(panelId, undefined, undefined, true), waiting = controls.state(panelId, held.seq, undefined, true);
      expect(held.control).toMatchObject({ holder: "person", person_until: 1_000 + 3_000, url: "" });
      tick(3_000);
      jest.advanceTimersByTime(3_050);
      expect((await waiting).control).toMatchObject({ holder: "agent" });
    } finally { jest.useRealTimers(); }
  });

  using("is its agent's again as they say something to that one, and nobody else's word does it", async ({ controls, panelId, comes, uses, holder, roster }) => {
    uses();
    const reads = comes({ kind: "read" });
    await settle();
    controls.spoke("w1:p2");
    await settle();
    expect(reads.said).toBeUndefined();
    controls.spoke("w1:p1");
    await reads.over;
    expect([reads.said, await holder()]).toEqual(["read", "agent"]);
    // where no agent is in the pane by now there is nobody to say anything to
    uses();
    roster(TWO_TABS);
    controls.spoke("w1:p1");
    expect([await holder(), controls.heldByPerson(panelId)]).toEqual(["person", true]);
  });

  using("looks anew where they began to use it as it looked, and says of what was done by then that it is, and no more", async ({ controls, panelId, key, tick, comes, uses, fake }) => {
    const looking = fake.hold("evaluate"), reads = comes({ kind: "read" });
    await looking.began;
    uses();
    await settle();
    expect(reads.said).toBeUndefined();
    tick(PERSON_HOLD_MS);
    await controls.state(panelId);
    await reads.over;
    looking.release();
    expect([reads.said, fake.asked.filter((kind) => kind === "evaluate").length]).toEqual(["read", 2]);

    // pressed, and not yet told where that led: a refusal would have it press once more
    const leads = fake.hold("look"), pressing = controls.act(panelId, key, SELF);
    await leads.began;
    uses();
    expect(await pressing).toEqual({ kind: "done", url: "", title: "" });
    leads.release();
    expect(fake.sent).toEqual(["1 click 40,60"]);
    tick(PERSON_HOLD_MS);
    // not so what was cut short
    await comes({ kind: "read" }).over;
    const typing = fake.hold("type"), types = comes({ kind: "type", text: "x".repeat(100) });
    await typing.began;
    uses();
    typing.release();
    await types.over;
    expect([types.said, fake.sent.at(-1)]).toEqual(["browser_control_paused", `1 type ${"x".repeat(32)}`]);
  });

  using("keeps what its agent knows where they have only turned the wheel, but for where that is on its last picture", async ({ comes, uses, tick, fake }) => {
    await comes({ kind: "screenshot" }).over;
    // who copies something has moved nothing
    uses("copy");
    tick(3_000);
    const same = comes({ kind: "click", x: 5, y: 6 });
    await same.over;
    expect([same.said, fake.sent.splice(0)]).toEqual(["done", ["1 click 5,6"]]);
    uses("wheel");
    tick(3_000);
    const point = comes({ kind: "click", x: 5, y: 6 }), one = comes(SELF);
    await Promise.all([point.over, one.over]);
    expect([point.said, one.said]).toEqual([PAGE_REFUSALS.moved, "done"]);
    await comes({ kind: "screenshot" }).over;
    const again = comes({ kind: "click", x: 5, y: 6 });
    await again.over;
    expect([again.said, fake.sent]).toEqual(["done", ["1 click 40,60", "1 click 5,6"]]);
  });

  using("stays theirs while the page asks them something, and not for what it had asked its agent before", async ({ controls, panelId, tick, uses, holder, fake }) => {
    const [page] = fake.opened, dialog = (id: string): PageDialog => ({ id, kind: "confirm", from: "example.com", says: "Delete it?" });
    uses();
    page!.asks(dialog("1"));
    tick(60 * 60_000);
    expect(await holder()).toBe("person");
    await controls.takenBy(panelId)!.answer("1", false);
    expect(await holder()).toBe("agent");
    page!.asks(dialog("2"));
    uses("wheel");
    tick(3_000);
    expect(await holder()).toBe("agent");
    // so with a file that they are choosing
    let file: PageFile | undefined;
    page!.file = () => file;
    uses();
    file = { id: "3", from: "example.com" };
    tick(60 * 60_000);
    expect(await holder()).toBe("person");
    controls.spoke("w1:p1");
    expect(await holder()).toBe("agent");
  });

  using("outlives its pane as one that they took does, and is theirs for good then", async ({ controls, panelId, tick, uses, roster, fake }) => {
    uses();
    roster(TWO_TABS.slice(1));
    expect([fake.opened[0]!.closed, controls.left().map(({ id }) => id)]).toEqual([false, [panelId]]);
    tick(60 * 60_000);
    controls.observe();
    expect([fake.opened[0]!.closed, controls.heldByPerson(panelId), controls.left().length]).toEqual([false, true, 1]);
    controls.close(panelId);
    expect(fake.opened[0]!.closed).toBe(true);
  });

  using("has its agent hand it over though they use it, give it up, and come for it anew once they have left it", async ({ controls, panelId, key, tick, uses, comes, asks }) => {
    uses();
    await controls.handOver(panelId, key, REASON);
    expect([controls.beside("w1:p1"), asks.splice(0)]).toMatchObject([{ taken: true, reason: REASON }, [["w1:p1", true, REASON]]]);
    // it waits for their word from now on
    uses();
    tick(60 * 60_000);
    const reads = comes({ kind: "read" });
    await reads.over;
    expect([reads.said, controls.askedBy("w1:p1")?.reason]).toEqual(["browser_control_paused", REASON]);
    controls.handBack(panelId);
    uses();
    controls.endByAgent(panelId, key);
    expect(controls.beside("w1:p1")).toMatchObject({ taken: true, driven: false });
    const starting = controls.start(panelId, "w1:p1");
    await settle();
    expect(controls.beside("w1:p1")!.waits).toBe(true);
    tick(PERSON_HOLD_MS);
    await controls.state(panelId);
    expect((await starting).control).toMatchObject({ holder: "agent" });
  });

  using("takes nothing from a tool of its agent's for a turn of the wheel, as its connection would end with that", async ({ controls, panelId, started: { cdp }, key, uses }) => {
    const agent = await tool(cdp!.url, key);
    expect([uses("wheel"), controls.heldByPerson(panelId)]).toEqual([null, false]);
    expect(uses("deed")).not.toBeNull();
    expect((await agent.call("Target.getTargets")).error?.data).toBe("browser_control_paused");
    controls.handBack(panelId);
    expect((await agent.closed).code).toBe(CLOSE_ENDED);
  }, true);

  using("is not for who only goes over it, and gives no page that is not there", async ({ controls, panelId, uses, holder }) => {
    expect([uses("way"), uses("end"), uses("on"), controls.uses("bp_none", KEEPS.deed), await holder()]).toEqual([null, null, null, null, "agent"]);
    controls.take(panelId);
    expect([uses("way"), uses("end")].map((page) => page?.url())).toEqual(Array(2).fill("http://localhost:5173/"));
  });
});

describe("the agent hands the page over", () => {
  const REASON = "Sign in, please";
  const settle = async (): Promise<void> => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); };
  const framed = { data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 };

  it("it is the person's as if they had taken it, with the agent's reason, until they give it back", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    expect(controls.askedBy("w1:p1")).toBeUndefined();
    tick(500);
    // neither its address nor its title from here on
    expect(await controls.handOver(panelId, key, REASON)).toMatchObject({ holder: "person", url: "", title: "", last_action: { by: "agent", kind: "hand-over", reason: REASON, at: 1_500 } });
    await controls.input(panelId, { kind: "text", text: "secret" });
    tick(7 * 24 * 60 * 60_000);
    for (const action of [{ kind: "read" }, { kind: "screenshot" }, { kind: "press", key: "a" }] as const) await refused(controls.act(panelId, key, action), "browser_control_paused");
    // whoever takes what they have already changes nothing of it
    expect(controls.take(panelId)).toMatchObject({ url: "http://localhost:5173/", last_action: { kind: "hand-over", reason: REASON } });
    expect(controls.beside("w1:p1")).toMatchObject({ taken: true, driven: true, reason: REASON });
    expect([controls.askedBy("w1:p1"), controls.askedBy("w1:p2")]).toEqual([{ at: 1_500, reason: REASON }, undefined]);

    expect(controls.handBack(panelId)).toMatchObject({ holder: "agent", last_action: { by: "person", kind: "hand-back" } });
    expect([controls.beside("w1:p1")!.reason, controls.askedBy("w1:p1")]).toEqual([undefined, undefined]);
    expect(await controls.act(panelId, key, { kind: "read" })).toMatchObject({ page: { text: "hello" } });
    // one they take themselves has nobody's reason
    controls.take(panelId);
    expect([controls.beside("w1:p1")!.reason, controls.askedBy("w1:p1")]).toEqual([undefined, undefined]);
  }));

  it("once what it did there before is done, and not where the person has it by then or already", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const typing = fake.hold("type"), typed = controls.act(panelId, key, { kind: "type", text: "Kim" });
    await typing.began;
    const handed = controls.handOver(panelId, key, REASON);
    expect(controls.heldByPerson(panelId)).toBe(false);
    typing.release();
    expect(await typed).toMatchObject({ kind: "done" });
    await handed;
    expect(fake.sent).toEqual(["1 type Kim"]);
    // asked again, as after an answer that was lost
    await refused(controls.handOver(panelId, key, "Something else"), "browser_control_paused");
    expect(controls.askedBy("w1:p1")!.reason).toBe(REASON);

    controls.handBack(panelId);
    const pressing = fake.hold("press"), pressed = controls.act(panelId, key, { kind: "press", key: "a" }).catch((error: unknown) => error), late = controls.handOver(panelId, key, REASON).catch((error: unknown) => error);
    await pressing.began;
    controls.take(panelId);
    pressing.release();
    expect([await pressed, await late]).toMatchObject([{ code: "browser_control_paused" }, { code: "browser_control_paused" }]);
    expect(controls.askedBy("w1:p1")).toBeUndefined();
    controls.handBack(panelId);
    await refused(controls.handOver(panelId, "another-key", REASON), "browser_control_not_yours");
    controls.endByAgent(panelId, key);
    await refused(controls.handOver(panelId, key, REASON), "browser_control_ended");
  }));

  it("is the agent's again as soon as it comes for it once they have said something to it, and not before, nor where they have gone on there since", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId, asks, roster: shows } = await setup(dir, fake.open), reads = (): Promise<unknown> => controls.act(panelId, key, { kind: "read" }).then(({ kind }) => kind, (error: BrowserPanelRefused) => error.code);
    shows(ofIts({ agent: "claude" }));
    const { key } = await controls.start(panelId, "w1:p1");
    await controls.handOver(panelId, key, REASON);
    controls.uses(panelId, KEEPS.deed);
    expect(await reads()).toBe("browser_control_paused");
    // they may have asked something about it: it waits for them still, for whoever looks, and for whoever waits for it
    const { seq } = await controls.state(panelId, undefined, undefined, true);
    controls.spoke("w1:p1");
    expect([await controls.state(panelId, undefined, undefined, true), controls.askedBy("w1:p1")]).toMatchObject([{ seq, control: { holder: "person" } }, { reason: REASON }]);
    // they type the code that has come
    controls.uses(panelId, KEEPS.deed);
    expect(await reads()).toBe("browser_control_paused");
    asks.length = 0;
    controls.spoke("w1:p1");
    expect(await reads()).toBe("read");
    expect([asks, controls.askedBy("w1:p1"), (await controls.state(panelId)).control]).toMatchObject([[["w1:p1", false, undefined]], undefined, { holder: "agent", last_action: { kind: "read" } }]);
    // whatever it comes for it with
    let its = key;
    for (const comes of [
      async () => { expect((await controls.handOver(panelId, its, "Once more")).last_action).toMatchObject({ reason: "Once more" }); controls.handBack(panelId); },
      async () => { ({ key: its } = await controls.start(panelId, "w1:p1")); },
      async () => { controls.endByAgent(panelId, its); ({ key: its } = await controls.start(panelId, "w1:p1")); },
      // as it closes the page
      async () => { expect(controls.refuses(panelId)).toBe(false); },
    ]) {
      await controls.handOver(panelId, its, REASON);
      expect(controls.refuses(panelId)).toBe(true);
      controls.spoke("w1:p1");
      await comes();
      expect(controls.heldByPerson(panelId)).toBe(false);
    }
  }));

  describe("for a sign-in", () => {
    /** What can be seen on the page: a field for a password, one for a code that comes to a phone, or neither. */
    type Shows = "password" | "code" | "neither" | "nothing yet";
    const signs = (run: (test: Awaited<ReturnType<typeof setup>> & { key: string; fake: ReturnType<typeof pages>; shows: (now: Shows) => void; passes: (ms: number) => Promise<void>; isTheirs: () => boolean }) => Promise<void>) => withTempDir("ovis-control-", async (dir) => {
      jest.useFakeTimers();
      const fake = pages(), test = await setup(dir, fake.open), { controls, panelId } = test;
      try {
        test.roster(ofIts({ agent: "claude" }));
        const { key } = await controls.start(panelId, "w1:p1"), [page] = fake.opened;
        let now: Shows = "neither";
        page!.evaluate = async (script) => { const text = JSON.stringify(script); if (now === "nothing yet") throw new Error("it is on its way"); return text.includes("2fa") ? { has: now === "code", frames: 0 } : text.includes("one-time-code") ? { has: now === "password", frames: 0 } : { url: "", title: "", text: "", cut: false, elements: [] }; };
        await run({ ...test, key, fake, shows: (next) => { now = next; }, isTheirs: () => controls.heldByPerson(panelId), passes: async (ms) => { for (let gone = 0; gone < ms; gone += 250) { test.tick(250); jest.advanceTimersByTime(250); await settle(); } } });
      } finally { controls.stop(); jest.useRealTimers(); }
    });

    it("it is the agent's again by itself once they are signed in and have left the page alone, and nobody has said so", () => signs(async ({ controls, panelId, key, asks, shows, passes, isTheirs, fake }) => {
      shows("password");
      await controls.handOver(panelId, key, REASON);
      asks.length = 0;
      // they have not begun yet, however long that is, and nobody looks again and again whether they have
      await passes(2_000);
      const [page] = fake.opened, looks = page!.evaluate.bind(page);
      let looked = 0;
      page!.evaluate = (script) => { looked += 1; return looks(script); };
      await passes(60_000);
      expect(looked).toBe(0);
      controls.uses(panelId, KEEPS.write);
      await passes(30_000);
      // the password is given, and a code is asked for that comes to their phone. Then another page comes, which takes a moment
      for (const next of ["code", "nothing yet"] as const) { shows(next); page!.leads("http://localhost:5173/next"); await passes(30_000); }
      expect([isTheirs(), controls.askedBy("w1:p1")?.reason]).toEqual([true, REASON]);
      shows("neither");
      page!.leads("http://localhost:5173/home");
      await passes(2_000);
      // they look around there still
      controls.uses(panelId, KEEPS.deed);
      await passes(PERSON_HOLD_MS - 500);
      expect([isTheirs(), asks]).toEqual([true, []]);
      const waiting = controls.state(panelId, (await controls.state(panelId, undefined, undefined, true)).seq, undefined, true);
      await passes(1_000);
      expect([isTheirs(), asks, controls.askedBy("w1:p1")]).toEqual([false, [["w1:p1", false, undefined]], undefined]);
      expect((await waiting).control).toMatchObject({ holder: "agent", last_action: { by: "person", kind: "hand-back" } });
    }));

    it("it stays theirs where a code is asked for a moment after the password is gone, however long that takes to come to them, until they have given that too", () => signs(async ({ controls, panelId, key, asks, shows, passes, isTheirs, fake }) => {
      shows("password");
      await controls.handOver(panelId, key, REASON);
      await passes(1_000);
      asks.length = 0;
      controls.uses(panelId, KEEPS.deed);
      // the page fetches what comes next, and shows nothing of it meanwhile
      shows("neither");
      fake.opened[0]!.leads("http://localhost:5173/next");
      await passes(1_500);
      // no picture tells of that
      shows("code");
      await passes(120_000);
      expect([isTheirs(), controls.askedBy("w1:p1")?.reason, asks]).toEqual([true, REASON, []]);
      await expect(controls.act(panelId, key, { kind: "read" })).rejects.toMatchObject({ code: "browser_control_paused" });
      // so too where they have allowed it on their phone, and left the page alone for long by then
      for (const next of ["neither", "password"] as const) { shows(next); fake.opened[0]!.leads(`http://localhost:5173/${next}`); await passes(1_500); }
      await passes(60_000);
      expect(isTheirs()).toBe(true);
      controls.uses(panelId, KEEPS.write);
      shows("neither");
      fake.opened[0]!.leads("http://localhost:5173/home");
      await passes(PERSON_WRITE_MS - 1_000);
      expect(isTheirs()).toBe(true);
      await passes(3_000);
      expect([isTheirs(), asks]).toEqual([false, [["w1:p1", false, undefined]]]);
    }));

    it("it waits for their word where no page asked for a password, as to look at an order and press its last button, and where they only looked", () => signs(async ({ controls, panelId, key, fake, shows, passes, isTheirs }) => {
      await controls.handOver(panelId, key, "Look at it, then press Pay");
      controls.uses(panelId, KEEPS.deed);
      fake.opened[0]!.leads("https://shop.example/paid");
      await passes(120_000);
      expect(isTheirs()).toBe(true);
      controls.handBack(panelId);
      shows("password");
      await controls.handOver(panelId, key, REASON);
      await passes(2_000);
      // it went away without them, as a page does whose time is over
      shows("neither");
      fake.opened[0]!.leads("http://localhost:5173/late");
      controls.uses(panelId, KEEPS.wheel);
      await passes(120_000);
      expect(isTheirs()).toBe(true);
      // their word comes first all the while
      controls.uses(panelId, KEEPS.deed);
      await passes(2_000);
      controls.spoke("w1:p1");
      expect([controls.refuses(panelId), isTheirs()]).toEqual([false, false]);
    }));
  });

  it("whoever waits for it hears that it is the agent's again, or closed, and before that nothing of what the person does there", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const [page] = fake.opened;
    /** What an agent is answered, and whether it is yet. */
    const waits = async (after: number) => {
      let told = false;
      const answer = controls.state(panelId, after, undefined, true).finally(() => { told = true; });
      await settle();
      return { answer, told: () => told };
    };
    const before = await controls.state(panelId, undefined, undefined, true), first = await waits(before.seq);
    await controls.handOver(panelId, key, REASON);
    const held = await first.answer;
    expect(held.control).toMatchObject({ holder: "person", url: "" });

    const next = await waits(held.seq);
    page!.frame(framed);
    page!.leads("http://localhost:5173/welcome");
    await controls.input(panelId, { kind: "text", text: "secret" });
    await settle();
    expect(next.told()).toBe(false);
    // asked now and then, it is told the same, though a window is told each time
    const window = await controls.state(panelId);
    expect(await controls.state(panelId, undefined, undefined, true)).toEqual({ ...held, frame: null });
    page!.frame(framed);
    expect((await controls.state(panelId, window.seq)).seq).toBeGreaterThan(window.seq);
    expect(next.told()).toBe(false);
    controls.handBack(panelId);
    expect((await next.answer).control).toMatchObject({ holder: "agent", url: "http://localhost:5173/welcome", last_action: { kind: "hand-back" } });

    await controls.handOver(panelId, key, REASON);
    const last = await waits((await controls.state(panelId, undefined, undefined, true)).seq);
    controls.close(panelId);
    expect((await last.answer).control).toBeNull();
    await refused(controls.state(panelId, undefined, undefined, true), "browser_panel_closed");
  }));

  it("does not come before another one that the person has there, which would take what they write in that", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, tick } = await setup(dir, fake.open);
    const other = (await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" })).id;
    const { key } = await controls.start(panelId, "w1:p1"), second = await controls.start(other, "w1:p1");
    controls.take(panelId);
    tick(1);
    await controls.handOver(other, second.key, REASON);
    expect(controls.beside("w1:p1")).toMatchObject({ id: panelId, reason: undefined });
    // what waits is told all the same, and comes as soon as they are done with the first
    expect(controls.askedBy("w1:p1")!.reason).toBe(REASON);
    controls.handBack(panelId);
    expect(controls.beside("w1:p1")).toMatchObject({ id: other, reason: REASON });
    tick(1);
    await controls.handOver(panelId, key, "And this one");
    expect([controls.beside("w1:p1")!.id, controls.askedBy("w1:p1")!.reason]).toEqual([other, REASON]);
    // also of two in one moment it is told of the one that is shown
    for (const id of [panelId, other]) controls.handBack(id);
    await controls.handOver(panelId, key, "The first");
    await controls.handOver(other, second.key, "The second");
    expect([controls.beside("w1:p1")!.id, controls.askedBy("w1:p1")!.reason]).toEqual([panelId, "The first"]);
  }));

  it("the PC is told as it begins to wait and as that ends, however it does, and of nothing else that a person takes", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId, asks, roster: shows } = await setup(dir, fake.open), told = () => asks.splice(0);
    const over = async (key: string): Promise<void> => { await controls.handOver(panelId, key, REASON); expect(told()).toEqual([["w1:p1", true, REASON]]); };
    const { key } = await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    controls.handBack(panelId);
    expect(told()).toEqual([]);
    await over(key);
    // what they do there is no end of it
    controls.take(panelId);
    await controls.input(panelId, { kind: "press", key: "Enter" });
    expect(told()).toEqual([]);
    controls.handBack(panelId);
    controls.handBack(panelId);
    expect(told()).toEqual([["w1:p1", false, undefined]]);
    // it went to another place meanwhile
    await over(key);
    shows([{ ...TWO_TABS[0]!, pane_id: "w2:p7" }, ...TWO_TABS.slice(1)]);
    fake.opened[0]!.crash();
    expect(told()).toEqual([["w2:p7", false, undefined]]);
    shows(TWO_TABS);
    await over((await controls.start(panelId, "w1:p1")).key);
    controls.close(panelId);
    expect(told()).toEqual([["w1:p1", false, undefined]]);
  }));

  it("the PC is told again, and once, as its list shows an agent that came into its pane just before it did so", () => withTempDir("ovis-control-", async (dir) => {
    const now = [{ ...TWO_TABS[0]!, agent: "claude" }, ...TWO_TABS.slice(1)];
    const { controls, panelId, asks, roster: shows } = await setup(dir, pages().open, async () => roster(now)), told = () => asks.splice(0);
    const { key } = await controls.start(panelId, "w1:p1");
    // the list that is kept has nobody there who could wait
    await controls.handOver(panelId, key, REASON);
    expect(told()).toEqual([["w1:p1", true, undefined]]);
    shows(TWO_TABS);
    expect(told()).toEqual([]);
    for (let times = 0; times < 2; times++) shows(now);
    expect(told()).toEqual([["w1:p1", true, REASON]]);
    controls.handBack(panelId);
    shows(now);
    expect(told()).toEqual([["w1:p1", false, undefined]]);
  }));

  it("nobody waits for it any more once that agent or its panel is gone, though the person has it still", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panels, panelId, roster: shows } = await setup(dir, pages().open);
    const runs = (agent?: string): void => shows([{ ...TWO_TABS[0]!, ...agent && { agent } }, ...TWO_TABS.slice(1)]);
    runs("claude");
    const { key } = await controls.start(panelId, "w1:p1");
    await controls.handOver(panelId, key, REASON);
    // another agent has come there, and none
    for (const [agent, reason] of [["codex", undefined], [undefined, undefined], ["claude", REASON]] as const) {
      runs(agent);
      expect([agent, controls.askedBy("w1:p1")?.reason]).toEqual([agent, reason]);
    }
    panels.close(panelId);
    expect([controls.askedBy("w1:p1"), controls.heldByPerson(panelId)]).toEqual([undefined, true]);
  }));
});

describe("the control ends", () => {
  it("and says why to who still has its key, where it knows", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panels, roster } = await setup(dir, fake.open), told = (id: string, key: string): Promise<string> => controls.act(id, key, { kind: "read" }).then(() => "nothing", (error: unknown) => (error as Error).message);
    /** what the key of a page beside its agent alone hears after `ends` */
    const why = async (ends: (id: string, key: string) => void): Promise<string> => {
      roster(ofIts({ agent: "claude" }));
      const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/", agentPane: "w1:p1" }), { key } = await controls.start(id, "w1:p1");
      ends(id, key);
      return told(id, key);
    };
    // the panel goes with its pane, before the control is looked at
    expect(await why(() => { roster(TWO_TABS.slice(1)); })).toBe(BROWSER_CONTROL_END_REASONS.paneClosed);
    expect(await why((id) => { panels.close(id); })).toBe(BROWSER_CONTROL_END_REASONS.pageClosed);
    expect(await why((id) => { controls.close(id); })).toBe(BROWSER_CONTROL_END_REASONS.pageClosed);
    expect(await why(() => { fake.opened.at(-1)!.crash(); })).toBe(BROWSER_CONTROL_END_REASONS.browserClosed);
    // what its agent gave up itself is there still
    expect(await why((id, key) => { controls.endByAgent(id, key); })).toBe(BROWSER_REFUSALS.browser_control_ended.message);
    // for the last fifty
    const first = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/first" }), { key } = await controls.start(first.id, "w1:p1");
    controls.close(first.id);
    for (let n = 0; n < 49; n++) await why((id) => { controls.close(id); });
    expect(await told(first.id, key)).toBe(BROWSER_CONTROL_END_REASONS.pageClosed);
    await why((id) => { controls.close(id); });
    expect(await told(first.id, key)).toBe(BROWSER_REFUSALS.browser_control_ended.message);
  }));

  it("not for an agent that has just been started, whose pane the kept roster does not show yet, as another page opens", () => withTempDir("ovis-control-", async (dir) => {
    const fresh = [...TWO_TABS, pane("w1:p4", "w1:t4", "term-d")], { controls, panels, roster: shows } = await setup(dir, pages().open, async () => roster(fresh));
    const { id } = await panels.open({ machineId: "local", paneId: "w1:p4", url: "https://example.com/", agentPane: "w1:p4" }), { key } = await controls.start(id, "w1:p4");
    await panels.open({ machineId: "local", paneId: "w1:p4", url: "https://example.com/second", agentPane: "w1:p4" });
    expect(await controls.act(id, key, { kind: "read" })).toMatchObject({ kind: "read" });
    shows(fresh);
    expect(await controls.act(id, key, { kind: "read" })).toMatchObject({ kind: "read" });
  }));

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
    panels.close(panelId, "w1:t2");
    controls.observe();
    expect(fake.opened[1]!.closed).toBe(false);
    expect(await controls.act(panelId, second.key, { kind: "read" })).toMatchObject({ kind: "read" });
    panels.close(panelId);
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

  it("by the agent, with its key alone: the page stays beside its pane as it is, until somebody closes it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    fake.opened[0]!.leads("http://localhost:5173/results");
    await refused(() => controls.endByAgent(panelId, "not the key"), "browser_control_not_yours");
    controls.endByAgent(panelId, key);
    await refused(() => controls.endByAgent(panelId, key), "browser_control_ended");
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_ended");
    expect(controls.drivenBy("w1:p1")).toBeUndefined();
    expect(controls.beside("w1:p1")).toMatchObject({ id: panelId, taken: false, held: false, driven: false });
    expect([fake.opened[0]!.closed, fake.opened[0]!.url()]).toEqual([false, "http://localhost:5173/results"]);
    controls.close(panelId);
    expect([fake.opened[0]!.closed, controls.beside("w1:p1"), panels.list().some(({ id }) => id === panelId)]).toEqual([true, undefined, false]);
  }));
});

describe("a page that its agent is done with", () => {
  const PANEL = "http://localhost:5173/", LEFT = "http://localhost:5173/apply?step=2", one = talks("one"), LAST = { agent: "opencode", agent_session: { agent: "opencode", kind: "id", source: OPENCODE_LAST_SEEN_SOURCE, value: "one" } } satisfies Partial<HerdrPane>;
  interface Case { before?: Partial<HerdrPane>; now?: HerdrPane[]; pane?: string; fresh?: [before: boolean, now: boolean]; goes?: true; other?: boolean }
  for (const [who, { before = one, now = ofIts(one), pane = "w1:p1", fresh = [false, false], goes, other = !goes }] of [
    ["the same conversation", { goes: true }],
    ["the same one, though Ovis has looked for it anew since", { now: ofIts(talks("one", "claude", "look-2")), goes: true }],
    ["another conversation in its pane", { now: ofIts(talks("two")) }],
    ["another kind of agent there", { now: ofIts(talks("one", "codex")) }],
    ["one whose conversation nobody knows", { before: { agent: "claude" }, now: ofIts({ agent: "claude" }) }],
    ["one of whom only the last conversation is known that was seen there", { before: LAST, now: ofIts(LAST) }],
    ["the same conversation in another pane", { now: [TWO_TABS[0]!, { ...TWO_TABS[1]!, ...one }, TWO_TABS[2]!], pane: "w1:p2" }],
    ["the same one that wants an empty profile", { fresh: [false, true], other: false }],
    ["the same one that had wanted an empty profile", { fresh: [true, false] }],
  ] satisfies [string, Case][] as [string, Case][]) {
    it(`${goes ? "is as it was" : "is gone, with all that was written there, and another one opens at the panel's address"} for ${who}`, () => withTempDir("ovis-control-", async (dir) => {
      const fake = pages(), { controls, panelId, roster } = await setup(dir, fake.open);
      roster(ofIts(before));
      const { key } = await controls.start(panelId, "w1:p1", { fresh: fresh[0] === true });
      await controls.act(panelId, key, { kind: "type", selector: "#name", text: "Kim" });
      fake.opened[0]!.leads(LEFT);
      expect(controls.beside("w1:p1")).toMatchObject({ driven: true, other: false });
      controls.endByAgent(panelId, key);
      roster(now);
      expect(controls.beside("w1:p1")).toMatchObject({ driven: false, other });
      const { control } = await controls.start(panelId, pane, { fresh: fresh[1] === true });
      expect(fake.opened.map(({ closed }) => closed)).toEqual(goes ? [false] : [true, false]);
      expect(control).toMatchObject({ agent: { pane_id: pane }, ...goes ? { url: LEFT, last_action: { kind: "type", target: "Go" } } : { url: PANEL, last_action: { kind: "navigate", target: PANEL } } });
    }));
  }

  it("is gone where another conversation has begun that the kept roster does not show yet, and where none can be read now", () => withTempDir("ovis-control-", async (dir) => {
    const its = async (): Promise<SessionSnapshot> => roster(ofIts(one));
    let read = its;
    const fake = pages(), { controls, panelId, roster: shows } = await setup(dir, fake.open, () => read());
    shows(ofIts(one));
    for (const next of [async () => roster(ofIts(talks("two"))), async () => { throw new Error("no answer"); }]) {
      read = its;
      const { key } = await controls.start(panelId, "w1:p1");
      controls.endByAgent(panelId, key);
      expect(controls.beside("w1:p1")).toMatchObject({ driven: false, other: false });
      read = next;
      await controls.start(panelId, "w1:p1");
    }
    await expect(controls.start(panelId, "w1:p9")).rejects.toThrow("no answer");
    expect(fake.opened.map(({ closed }) => closed)).toEqual([true, true, true, false]);
  }));

  it("is a person's to leave to any agent once they took it there, but not one that they took while its agent had it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId, roster } = await setup(dir, fake.open);
    for (const [n, fresh] of [false, true].entries()) {
      roster(ofIts(one));
      const { key } = await controls.start(panelId, "w1:p1", { fresh });
      controls.take(panelId);
      controls.handBack(panelId);
      controls.endByAgent(panelId, key);
      roster(ofIts(talks("two")));
      expect(controls.beside("w1:p1")).toMatchObject({ driven: false, other: true });
      controls.take(panelId);
      fake.opened[n]!.leads(LEFT);
      controls.handBack(panelId);
      expect(controls.beside("w1:p1")).toMatchObject({ driven: false, other: false });
      const { control, key: its } = await controls.start(panelId, "w1:p2");
      expect(control).toMatchObject({ agent: { pane_id: "w1:p2" }, url: LEFT, target_id: `target-${n + 1}`, profile: fresh ? "fresh" : "agent", last_action: { by: "person", kind: "hand-back" } });
      controls.endByAgent(panelId, its);
    }
  }));
});

describe("what an agent has under way in a page that does not answer", () => {
  const TAB: AgentAction = { kind: "press", key: "Tab" };

  it("ends with its control, however close to that the page has answered: only what the next one does goes there", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId, roster } = await setup(dir, fake.open);
    roster(ofIts(talks("one")));
    let { key } = await controls.start(panelId, "w1:p1");
    for (let steps = 0; steps < 30; steps++) {
      const typed = fake.hold("type"), acting = controls.act(panelId, key, { kind: "type", text: "x".repeat(1_000) }).catch((error: unknown) => error);
      await typed.began;
      typed.release();
      for (let step = 0; step < steps; step++) await Promise.resolve();
      const sent = fake.sent.length;
      controls.endByAgent(panelId, key);
      expect(await acting).toMatchObject({ code: "browser_control_ended" });
      ({ key } = await controls.start(panelId, "w1:p1"));
      await controls.act(panelId, key, TAB);
      expect([steps, fake.sent.slice(sent)]).toEqual([steps, ["1 press Tab"]]);
    }
  }));

  for (const [what, action, held] of [
    ["a read", { kind: "read" }, "evaluate"], ["a click by its selector, as the page looks for it", { kind: "click", selector: "#go" }, "evaluate"],
    ["a text that is typed", { kind: "type", text: "x".repeat(100) }, "type"], ["a screenshot", { kind: "screenshot" }, "screenshot"],
    ["a key", { kind: "press", key: "Enter" }, "press"], ["a click that is done, as the page is asked where it led", { kind: "click", x: 5, y: 6 }, "look"],
  ] satisfies [string, AgentAction, string][] as [string, AgentAction, string][]) {
    for (const [ends, code] of [["its control ends", "browser_control_ended"], ["a person takes the page", "browser_control_paused"]] as const) {
      it(`is refused at once as ${ends}, holds up nobody who comes next, and does nothing there any more: ${what}`, () => withTempDir("ovis-control-", async (dir) => {
        const fake = pages(), { controls, panelId, roster } = await setup(dir, fake.open);
        roster(ofIts(talks("one")));
        const { key } = await controls.start(panelId, "w1:p1"), answer = fake.hold(held);
        const acting = controls.act(panelId, key, action).catch((error: unknown) => error);
        await answer.began;
        const before = fake.sent.length;
        let next = key;
        if (code === "browser_control_ended") {
          controls.endByAgent(panelId, key);
          expect(await acting).toMatchObject({ code });
          next = (await controls.start(panelId, "w1:p1")).key;
        } else {
          controls.take(panelId);
          expect(await acting).toMatchObject({ code });
          controls.handBack(panelId);
        }
        const tab = async (): Promise<string[]> => { const from = fake.asked.length; await controls.act(panelId, next, TAB); return fake.asked.slice(from); };
        const asks = await tab();
        answer.release();
        expect([await tab(), fake.sent.slice(before)]).toEqual([asks, ["1 press Tab", "1 press Tab"]]);
        expect((await controls.state(panelId)).control?.last_action).toMatchObject({ by: "agent", kind: "press", target: "Tab" });
      }));
    }
  }
});

describe("a page that nobody uses", () => {
  const MINUTE = 60_000, HOUR = 60 * MINUTE;
  /** one that an agent drives, and the time in the test's hands */
  const driven = (run: (test: Awaited<ReturnType<typeof setup>> & { key: string; fake: ReturnType<typeof pages>; closed: () => boolean }) => Promise<void>) => withTempDir("ovis-control-", async (dir) => {
    jest.useFakeTimers();
    try {
      const fake = pages(), test = await setup(dir, fake.open), { key } = await test.controls.start(test.panelId, "w1:p1");
      await run({ ...test, key, fake, closed: () => fake.opened[0]!.closed });
    } finally {
      jest.useRealTimers();
    }
  });

  it("is closed after three hours. Its panel stays, where its agent starts anew once it has heard that", () => driven(async ({ controls, panels, panelId, key, fake, closed }) => {
    jest.advanceTimersByTime(3 * HOUR - 1);
    expect(closed()).toBe(false);
    jest.advanceTimersByTime(1);
    expect([closed(), jest.getTimerCount()]).toEqual([true, 0]);
    await expect(controls.act(panelId, key, { kind: "read" })).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.unused });
    expect(panels.get(panelId).url).toBe("http://localhost:5173/");
    await controls.start(panelId, "w1:p1");
    expect([fake.opened[1]!.closed, fake.opened[1]!.url()]).toEqual([false, "http://localhost:5173/"]);
    // the hours of the one before are not its own
    jest.advanceTimersByTime(3 * HOUR - 1);
    expect(fake.opened[1]!.closed).toBe(false);
  }));

  for (const [when, begins] of [
    ["a person has it", async ({ controls, panelId }) => { controls.take(panelId); return () => { controls.handBack(panelId); }; }],
    ["it waits for a person", async ({ controls, panelId, key }) => { await controls.handOver(panelId, key, "Sign in"); return () => { controls.handBack(panelId); }; }],
    ["a window shows it", async ({ controls, panelId }) => { await controls.resize(panelId, { width: 700, height: 500, sharpness: 1 }); return () => { void controls.resize(panelId, null); }; }],
    ["its agent works", async ({ roster }) => { roster(ofIts({ agent_status: "working" })); return () => { roster(TWO_TABS); }; }],
    ["its agent asks something", async ({ roster }) => { roster(ofIts({ agent_status: "blocked" })); return () => { roster(TWO_TABS); }; }],
    ["its agent waits for what it has begun", async ({ roster }) => { roster(ofIts({ background_wait: true })); return () => { roster(TWO_TABS); }; }],
    ["the agent works that a person left it to", async ({ controls, panelId, key, roster }) => { controls.endByAgent(panelId, key); controls.take(panelId); controls.handBack(panelId); roster(ofIts({ agent_status: "working" })); return () => { roster(TWO_TABS); }; }],
    ["nobody knows what its agent does", async ({ roster }) => { roster(null); return () => { roster(TWO_TABS); }; }],
    ["it saves a file, though it has saved another one since", async ({ fake }) => { const page = fake.opened[0]!; page.isSaving = () => true; page.note = () => ({ id: "2", kind: "saved", name: "b.zip" }); return () => { page.isSaving = () => false; }; }],
  ] satisfies [string, (test: Parameters<Parameters<typeof driven>[0]>[0]) => Promise<() => void>][]) it(`stays for as long as ${when}, and for three hours after`, () => driven(async (test) => {
    const ends = await begins(test);
    jest.advanceTimersByTime(24 * HOUR);
    ends();
    jest.advanceTimersByTime(3 * HOUR - 1);
    expect(test.closed()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(test.closed()).toBe(true);
  }));

  it("is never one that a person opened themselves, though they have told an agent of it since, until that has done something there", () => driven(async ({ controls, roster, fake }) => {
    roster(ofIts({ agent: "claude" }));
    await controls.openBeside("w1:p1", "https://example.com/form", undefined, true);
    const { id } = controls.beside("w1:p1")!;
    controls.spoke("w1:p1");
    expect(controls.heldByPerson(id)).toBe(false);
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    jest.advanceTimersByTime(24 * HOUR);
    expect(fake.opened[1]!.closed).toBe(false);
    const { key } = await controls.start(id, "w1:p1");
    await controls.act(id, key, { kind: "read" });
    controls.endByAgent(id, key);
    jest.advanceTimersByTime(3 * HOUR);
    expect(fake.opened[1]!.closed).toBe(true);
  }));

  it("stays for three hours after what an agent or a tool did there last, or a window that showed it for a moment", () => driven(async ({ controls, panelId, key, closed }) => {
    const tool = controls.connectCdp(panelId, key, { send: () => undefined, close: () => undefined });
    const uses: (() => unknown)[] = [
      () => controls.act(panelId, key, { kind: "read" }), () => tool.handle(JSON.stringify({ id: 1, method: "Browser.getVersion" })), () => controls.state(panelId),
      async () => { await controls.resize(panelId, { width: 700, height: 500, sharpness: 1 }); await controls.resize(panelId, null); },
    ];
    for (const use of [...uses, () => undefined]) {
      jest.advanceTimersByTime(3 * HOUR - MINUTE);
      expect(closed()).toBe(false);
      await use();
    }
    jest.advanceTimersByTime(MINUTE);
    expect(closed()).toBe(true);
  }));

  it("stays while its agent waits to hear of it, though that began to only just before the three hours were over", () => driven(async ({ controls, panelId, closed }) => {
    const { seq } = await controls.state(panelId, undefined, undefined, true);
    jest.advanceTimersByTime(3 * HOUR - 1);
    const waits = controls.state(panelId, seq, undefined, true);
    jest.advanceTimersByTime(25_000);
    expect([closed(), (await waits).control?.holder]).toEqual([false, "agent"]);
  }));

  it("gives its place to another one that this PC would not keep, ten minutes after its agent is done with it", () => driven(async ({ controls, panels, panelId, key, tick, closed }) => {
    const opens = async (n: number) => (await panels.open({ machineId: "local", paneId: "w1:p1", url: `https://example.com/${n}` })).id, passes = (ms: number): void => { tick(ms); jest.advanceTimersByTime(ms); };
    const others: string[] = [];
    for (let n = 1; n < 8; n++) {
      others.push(await opens(n));
      await controls.start(others.at(-1)!, "w1:p2");
    }
    passes(HOUR);
    // its agent has it still
    await refused(opens(8), "browser_panels_full");
    controls.endByAgent(panelId, key);
    await controls.resize(panelId, { width: 700, height: 500, sharpness: 1 });
    passes(10 * MINUTE);
    await refused(opens(8), "browser_panels_full");
    await controls.resize(panelId, null);
    passes(9 * MINUTE);
    await refused(opens(8), "browser_panels_full");
    passes(MINUTE);
    const next = await opens(8);
    expect([closed(), panels.list().map(({ id }) => id)]).toEqual([true, [...others, next]]);
    // so it is for a page that a person opens
    await refused(controls.openBeside("w1:p3", "https://example.com/9"), "browser_panels_full");
    passes(10 * MINUTE);
    await controls.openBeside("w1:p3", "https://example.com/9");
    expect(panels.list().map(({ id }) => id)).toEqual(others);
  }));

  it("is closed three hours after its agent is done with it, though that one works on something else since", () => driven(async ({ controls, panelId, key, roster, closed }) => {
    controls.endByAgent(panelId, key);
    roster(ofIts({ agent_status: "working" }));
    jest.advanceTimersByTime(3 * HOUR - 1);
    expect(closed()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(closed()).toBe(true);
  }));
});

describe("the page's size", () => {
  const WINDOW: PageView = { width: 900, height: 600, sharpness: 2 };

  it("is that of the window that shows it, and its own again without one; a page a person has keeps the last until they give it back", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    const { views } = fake.opened[0]!;
    await controls.resize(panelId, WINDOW);
    await controls.resize(panelId, null);
    expect(views).toEqual([null, WINDOW, null]);
    await controls.resize(panelId, WINDOW);
    controls.take(panelId);
    await controls.resize(panelId, null);
    expect(views.slice(3)).toEqual([WINDOW]);
    controls.handBack(panelId);
    expect(views.slice(4)).toEqual([null]);
  }));

  it("is given to a page that is still being opened as soon as it is there", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const browser = Promise.withResolvers<void>();
    const { controls, panelId } = await setup(dir, async (events, options) => { await browser.promise; return fake.open(events, options); });
    const starting = controls.start(panelId, "w1:p1");
    for (let tries = 0; tries < 50 && controls.beside("w1:p1") === undefined; tries++) await Bun.sleep(1);
    await controls.resize(panelId, WINDOW);
    browser.resolve();
    await starting;
    expect(fake.opened[0]!.views).toEqual([WINDOW]);
  }));

  it("today's panel, whose page is 1280x800 to the person, clicks and scrolls where they point", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    await controls.input(panelId, { kind: "click", x: 640, y: 400 });
    await controls.resize(panelId, WINDOW);
    await controls.input(panelId, { kind: "click", x: 640, y: 400 });
    expect(fake.sent).toEqual(["1 click 640,400", "1 click 450,300"]);
  }));

  it("an agent clicks a point by its last screenshot: refused once the page is of another size, or for a point outside it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const click = (x: number, y: number) => controls.act(panelId, key, { kind: "click", x, y }).then(() => "done", (error: Error) => error.message);
    expect([await click(1279, 799), await click(1280, 10)]).toEqual(["done", PAGE_REFUSALS.resized]);
    await controls.resize(panelId, { width: 1500, height: 900, sharpness: 1 });
    expect(await click(10, 10)).toBe(PAGE_REFUSALS.resized);
    await controls.act(panelId, key, { kind: "screenshot" });
    expect(await click(1400, 850)).toBe("done");
    // one that failed showed it nothing
    await controls.resize(panelId, { width: 1200, height: 700, sharpness: 1 });
    const failing = fake.hold("screenshot"), none = controls.act(panelId, key, { kind: "screenshot" }).catch((error: Error) => error.message);
    await failing.began;
    failing.fail();
    expect(await none).toBe("The page did not do it.");
    expect(await click(10, 10)).toBe(PAGE_REFUSALS.resized);
    // and one it waited for shows the size the page had by then
    const taking = fake.hold("screenshot"), picture = controls.act(panelId, key, { kind: "screenshot" });
    await taking.began;
    await controls.resize(panelId, { width: 1500, height: 900, sharpness: 1 });
    taking.release();
    await picture;
    expect(await click(1400, 850)).toBe("done");
    // an element is found where it is by then
    await controls.resize(panelId, WINDOW);
    await controls.act(panelId, key, { kind: "click", selector: "#go" });
    expect(fake.sent).toEqual(["1 click 1279,799", "1 click 1400,850", "1 click 1400,850", "1 click 40,60"]);
  }));
});

describe("a page a person took", () => {
  it("outlives its agent's pane and its panel, and ends as they give it back: nobody is left to go on in it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, roster } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    roster([pane("w1:p3", "w1:t3", "term-c")]);
    expect(panels.list()).toEqual([]);
    expect(fake.opened[0]!.closed).toBe(false);
    // it is still found beside the pane it was in, and still nobody else's
    expect(controls.beside("w1:p1")).toMatchObject({ id: panelId, taken: true });
    expect(controls.beside("w1:p3")).toBeUndefined();
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_paused");
    expect(controls.drivenBy("w1:p1")).toBeUndefined();
    controls.handBack(panelId);
    expect(fake.opened[0]!.closed).toBe(true);
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_ended");
  }));

  it("goes on with its agent as they give it back while that is there", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    controls.handBack(panelId);
    expect(fake.opened[0]!.closed).toBe(false);
    expect(await controls.act(panelId, key, { kind: "read" })).toMatchObject({ kind: "read" });
  }));

  it("ends as they close it, its panel with it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    controls.close(panelId);
    expect(fake.opened[0]!.closed).toBe(true);
    expect(panels.list()).toEqual([]);
    expect(controls.beside("w1:p1")).toBeUndefined();
  }));

  it("is not taken over by an agent whose panel it is no more", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId, roster } = await setup(dir, pages().open);
    await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    roster(TWO_TABS.slice(1));
    // the panel is still another tab's, whose agent asks for it now
    await refused(controls.start(panelId, "w1:p2"), "browser_control_paused");
  }));
});

describe("a page a person opens", () => {
  const SITE = "https://example.com/";

  it("is theirs, beside that pane, and named to nobody until they give it back", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    await controls.openBeside("w1:p3", SITE);
    expect(fake.opened).toHaveLength(1);
    const beside = controls.beside("w1:p3")!;
    expect(beside).toMatchObject({ taken: true, held: true, driven: false });
    expect(beside.page!.url()).toBe(SITE);
    expect(controls.beside("w1:p1")).toBeUndefined();
    expect(panels.list().map(({ id }) => id)).toEqual([panelId]);
    expect(controls.drivenBy("w1:p3")).toBeUndefined();
    await refused(controls.start(beside.id, "w1:p3"), "browser_panel_closed");
    await refused(controls.act(beside.id, "a guess", { kind: "read" }), "browser_control_ended");
    // another address in the same page
    await controls.openBeside("w1:p3", "https://example.com/other");
    expect(fake.opened).toHaveLength(1);
    expect(controls.takenBy(beside.id)?.url()).toBe("https://example.com/other");
  }));

  it("is there for agents too once they say something to the one in that pane: the one that stands in front alone, and theirs again with the next thing that they do there", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panels, panelId, roster: shows, tick } = await setup(dir, pages().open), listed = (): string[] => panels.list().map(({ id }) => id).filter((id) => id !== panelId);
    await controls.openBeside("w1:p3", SITE);
    // in a pane without an agent nobody is told anything
    controls.spoke("w1:p3");
    expect([controls.beside("w1:p3")!.taken, listed()]).toEqual([true, []]);
    shows([...TWO_TABS.slice(0, 2), { ...TWO_TABS[2]!, agent: "claude" }]);
    await controls.openBeside("w1:p3", "https://bank.example/", undefined, true);
    const [first, second] = controls.allBeside("w1:p3").map(({ id }) => id);
    controls.spoke("w1:p3");
    await soon(() => listed().length > 0);
    expect([listed(), controls.takenBy(first!)?.url(), controls.takenBy(second!)]).toEqual([[second!], SITE, null]);
    // as they use it they have it for a while, and nobody has to hand it over again
    controls.uses(second!, KEEPS.deed);
    expect(controls.beside("w1:p3")).toMatchObject({ id: second, taken: true });
    const starting = controls.start(second!, "w1:p3");
    tick(PERSON_HOLD_MS);
    await controls.state(second!);
    expect((await starting).control).toMatchObject({ url: "https://bank.example/", holder: "agent" });
  }));

  it("is the one their agent goes on in once they give it back: same page, as they left it, by a key of its own", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    await controls.openBeside("w1:p3", SITE);
    const { id } = controls.beside("w1:p3")!;
    fake.opened[0]!.leads("https://example.com/signed-in");
    controls.handBack(id);
    expect(controls.takenBy(id)).toBeNull();
    for (let tries = 0; tries < 50 && panels.list().length < 2; tries++) await Bun.sleep(1);
    expect(panels.get(id)).toMatchObject({ url: "https://example.com/signed-in", owners: [{ tab_id: "w1:t3", pane_id: "w1:p3" }] });
    expect(controls.beside("w1:p3")).toMatchObject({ id, taken: false, held: false, driven: false });
    // still nobody's: no agent drives it
    expect(controls.drivenBy("w1:p3")).toBeUndefined();

    const { control, key } = await controls.start(id, "w1:p3");
    expect(control).toMatchObject({ panel_id: id, url: "https://example.com/signed-in", holder: "agent", target_id: "target-1" });
    expect(fake.opened).toHaveLength(1);
    expect(controls.drivenBy("w1:p3")).toMatchObject({ url: "https://example.com/signed-in" });
    await controls.act(id, key, { kind: "press", key: "Tab" });
    expect(fake.sent).toEqual(["1 press Tab"]);
    await refused(controls.start(id, "w1:p1"), "browser_control_held");
    // the agent is done with it, and the person's page is still there
    controls.endByAgent(id, key);
    await refused(controls.act(id, key, { kind: "read" }), "browser_control_ended");
    expect(fake.opened[0]!.closed).toBe(false);
    expect(controls.take(id)).toMatchObject({ holder: "person" });
    expect(controls.beside("w1:p3")).toMatchObject({ id, taken: true, driven: false });
    void panelId;
  }));

  it("stays as its agent is done with it or starts anew in it, and what that one had under way there ends, its tools' connections too", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels } = await setup(dir, fake.open, undefined, true);
    try {
      await controls.openBeside("w1:p3", SITE);
      const { id } = controls.beside("w1:p3")!;
      controls.handBack(id);
      await soon(() => panels.list().length === 2);
      for (const done of [async (key: string) => controls.endByAgent(id, key), () => controls.start(id, "w1:p3")]) {
        const { cdp, key } = await controls.start(id, "w1:p3"), agent = await tool(cdp!.url, key);
        const answer = (action: AgentAction) => controls.act(id, key, action).catch((error: unknown) => error);
        const typing = fake.hold("type"), acting = answer({ kind: "type", text: "x".repeat(100) }), inTurn = answer({ kind: "read" });
        await typing.began;
        await done(key);
        expect([await acting, await inTurn]).toMatchObject([{ code: "browser_control_ended" }, { code: "browser_control_ended" }]);
        expect((await agent.closed).code).toBe(CLOSE_ENDED);
        typing.release();
      }
      expect(fake.sent).toEqual(Array(2).fill(`1 type ${"x".repeat(32)}`));
      // nor is a page waited for that is on its way
      const { key } = await controls.start(id, "w1:p3"), loading = fake.hold("navigate");
      const waiting = controls.act(id, key, { kind: "navigate", url: SITE }).catch((error: unknown) => error);
      await loading.began;
      controls.endByAgent(id, key);
      expect(await waiting).toMatchObject({ code: "browser_control_ended" });
      expect(fake.opened.map(({ closed }) => closed)).toEqual([false]);
    } finally {
      controls.stop();
    }
  }));

  it("goes with its pane where that moves, and is not that of another one which gets its ID", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, roster } = await setup(dir, fake.open);
    await controls.openBeside("w1:p3", SITE);
    const { id } = controls.beside("w1:p3")!, moved = [...TWO_TABS.slice(0, 2), pane("w2:p5", "w2:t1", "term-c")];
    roster(moved);
    // a window that does not know it yet asks by the old one
    expect(["w1:p3", "w2:p5"].map((pane) => controls.beside(pane)?.id)).toEqual([id, id]);
    roster([...moved, pane("w1:p3", "w1:t9", "term-new")]);
    expect(["w1:p3", "w2:p5"].map((pane) => controls.beside(pane)?.id)).toEqual([undefined, id]);
    controls.handBack(id);
    await soon(() => panels.list().length === 2);
    expect(panels.get(id).owners).toMatchObject([{ tab_id: "w2:t1", pane_id: "w2:p5" }]);
    expect(fake.opened[0]!.closed).toBe(false);
  }));

  it("ends as they close it, or give it back with its pane gone, and leaves no panel", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId, roster } = await setup(dir, fake.open);
    await controls.openBeside("w1:p3", SITE);
    controls.close(controls.beside("w1:p3")!.id);
    expect(fake.opened[0]!.closed).toBe(true);
    await controls.openBeside("w1:p3", SITE);
    const { id } = controls.beside("w1:p3")!;
    roster(TWO_TABS.slice(0, 2));
    expect(fake.opened[1]!.closed).toBe(false);
    controls.handBack(id);
    expect(fake.opened[1]!.closed).toBe(true);
    expect(panels.list().map((panel) => panel.id)).toEqual([panelId]);
  }));

  it("is told of once its pane is gone, and found by its own ID though another pane gets that of its pane", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, roster } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    controls.take(panelId);
    await controls.openBeside("w1:p3", SITE);
    const { id } = controls.beside("w1:p3")!, left = () => controls.left().map(({ id, pane, page }) => [id, pane, page?.url()]);
    expect(left()).toEqual([]);
    // of a roster that nobody has read nothing is known
    roster(null);
    expect(left()).toEqual([]);
    roster([TWO_TABS[1]!, pane("w1:p3", "w1:t9", "term-new")]);
    expect(left()).toEqual([[panelId, "w1:p1", "http://localhost:5173/"], [id, "w1:p3", SITE]]);
    expect(controls.beside("w1:p3")).toBeUndefined();
    expect(controls.beside(id)).toMatchObject({ id, taken: true });
    // it goes on in the same page
    await controls.openBeside(id, "https://example.com/other");
    expect(left()[1]).toEqual([id, "w1:p3", "https://example.com/other"]);
    // and in no other browser: that would be a page beside a pane that nobody has
    await refused(controls.openBeside(id, SITE, "a Chrome of theirs"), "pane_not_found");
    expect(left()[1]).toEqual([id, "w1:p3", "https://example.com/other"]);
    controls.handBack(id);
    controls.close(panelId);
    expect([left(), controls.beside(id), fake.opened.map(({ closed }) => closed)]).toEqual([[], undefined, [true, true]]);
  }));

  it("is found by its own ID by nobody while an agent has it", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId } = await setup(dir, pages().open);
    await controls.start(panelId, "w1:p1");
    expect(controls.beside(panelId)).toBeUndefined();
    controls.take(panelId);
    expect(controls.beside(panelId)).toMatchObject({ id: panelId, driven: true });
  }));

  it("leaves no panel either where they close it while its pane is still being looked for", () => withTempDir("ovis-control-", async (dir) => {
    const read = Promise.withResolvers<SessionSnapshot>();
    const { controls, panels, panelId, roster: shows } = await setup(dir, pages().open, () => read.promise);
    await controls.openBeside("w1:p3", SITE);
    const { id } = controls.beside("w1:p3")!;
    shows(null);
    controls.handBack(id);
    controls.close(id);
    let changes = 0;
    panels.subscribe(() => { changes += 1; });
    read.resolve(roster(TWO_TABS));
    await soon(() => changes === 2);
    expect(panels.list().map((panel) => panel.id)).toEqual([panelId]);
  }));

  it("goes with its pane once it was given back and nobody has it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, roster } = await setup(dir, fake.open);
    await controls.openBeside("w1:p3", SITE);
    controls.handBack(controls.beside("w1:p3")!.id);
    expect(fake.opened[0]!.closed).toBe(false);
    roster(TWO_TABS.slice(0, 2));
    expect(fake.opened[0]!.closed).toBe(true);
  }));

  it("is one of the eight pages this PC keeps, any web page, and beside a pane that is there", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels } = await setup(dir, fake.open);
    await refused(controls.openBeside("w1:p3", "file:///etc/passwd"), "browser_not_web");
    await refused(controls.openBeside("w9:p9", SITE), "pane_not_found");
    for (let n = 1; n < 7; n++) await panels.open({ machineId: "local", paneId: "w1:p1", url: `https://example.com/${n}` });
    await controls.openBeside("w1:p3", SITE);
    await refused(controls.openBeside("w1:p2", SITE), "browser_panels_full");
    expect(fake.opened).toHaveLength(1);
    // nor does an agent get one more while no list names it, or once one does
    const another = () => panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/8" }), { id } = controls.beside("w1:p3")!;
    await refused(another(), "browser_panels_full");
    controls.handBack(id);
    await soon(() => panels.list().length === 8);
    await refused(another(), "browser_panels_full");
    controls.take(id);
    controls.close(id);
    await controls.openBeside("w1:p3", SITE);
    controls.close(controls.beside("w1:p3")!.id);
    await another();
  }));

  it("does not come over the page an agent drives there, which stays where it is until they take it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    await controls.openBeside("w1:p1", SITE);
    expect(fake.opened.map((page) => page.url())).toEqual(["http://localhost:5173/"]);
    controls.take(panelId);
    await controls.openBeside("w1:p1", SITE);
    expect(fake.opened.map((page) => page.url())).toEqual([SITE]);
  }));

  it("stands before one that its agent is done with, which stays as it was left and is there again after it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    controls.endByAgent(panelId, key);
    await controls.openBeside("w1:p1", SITE);
    const { id, page } = controls.beside("w1:p1")!;
    expect([page!.url(), fake.opened.map((page) => page.url())]).toEqual([SITE, ["http://localhost:5173/", SITE]]);
    // another address goes to theirs, and opens no third one
    await controls.openBeside("w1:p1", "https://example.com/other");
    expect(fake.opened.map((page) => page.url())).toEqual(["http://localhost:5173/", "https://example.com/other"]);
    controls.close(id);
    expect(controls.beside("w1:p1")).toMatchObject({ id: panelId, taken: false, driven: false });
    expect(fake.opened.map(({ closed }) => closed)).toEqual([false, true]);
  }));
});

describe("watching a control", () => {
  it("whoever listens hears each change: a frame, another address, who has the page, its end", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    let heard = 0;
    const off = controls.listen(() => { heard += 1; });
    const told = (act: () => unknown): boolean => { const before = heard; act(); return heard > before; };
    await controls.start(panelId, "w1:p1");
    expect(heard).toBeGreaterThan(0);
    const [page] = fake.opened;
    expect([
      told(() => page!.frame({ data: "data:image/jpeg;base64,AAAA", width: 1280, height: 800 })), told(() => page!.leads("http://localhost:5173/next")),
      told(() => controls.take(panelId)), told(() => controls.handBack(panelId)), told(() => controls.close(panelId)),
    ]).toEqual([true, true, true, true, true]);
    off();
    expect(told(() => page!.leads("http://localhost:5173/"))).toBe(false);
  }));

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
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    fake.opened[0]!.crash();
    const ended = await controls.state(panelId);
    expect(ended.control).toBeNull();
    await controls.start(panelId, "w1:p1");
    const next = await controls.state(panelId, ended.seq);
    expect(next.seq).toBeGreaterThan(ended.seq);
    expect(next.control).toMatchObject({ holder: "agent" });
  }));
});

describe("review round 1", () => {
  it("the agent's click goes to the page whole: no input of the person's comes between its move, its press and its release", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    await controls.act(panelId, key, { kind: "click", x: 5, y: 6 });
    await controls.act(panelId, key, { kind: "click", selector: "#go" });
    expect(fake.opened[0]!.inputs).toEqual([["mouseMoved", "mousePressed", "mouseReleased"], ["mouseMoved", "mousePressed", "mouseReleased"]]);
  }));

  it("says after half a minute that the page did not take what an agent did, or somebody in today's panel, and goes on with what they do next", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    fake.sent.length = 0;
    for (const asks of [() => controls.act(panelId, key, { kind: "press", key: "Tab" }), () => controls.input(panelId, { kind: "press", key: "Enter" })]) {
      const { began } = fake.hold("press");
      jest.useFakeTimers();
      const asked = asks().then(() => null, (error: unknown) => error);
      await began;
      jest.advanceTimersByTime(30_000);
      jest.useRealTimers();
      expect(await asked).toBeInstanceOf(ActionFailed);
      await asks();
    }
    expect(fake.sent).toEqual(["1 press Tab", "1 press Tab", "1 press Enter", "1 press Enter"]);
  }));

  it("an action the person interrupted stays stopped though their hold lapses before it resumes, and so does what they did", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId, tick } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1");
    const typing = fake.hold("type");
    const acting = controls.act(panelId, key, { kind: "type", text: "y".repeat(64) }).then(() => null, (error: unknown) => error);
    await typing.began;
    const input = controls.input(panelId, { kind: "click", x: 9, y: 9 }).then(() => null, (error: unknown) => error);
    tick(PERSON_HOLD_MS + 1);
    typing.release();
    expect(await acting).toMatchObject({ code: "browser_control_paused" });
    expect(await input).toBeInstanceOf(ActionFailed);
    await controls.act(panelId, key, { kind: "press", key: "Tab" });
    expect(fake.sent).toEqual([`1 type ${"y".repeat(32)}`, "1 press Tab"]);
  }));

  it("a start that waited for the roster is refused once the panel closed meanwhile", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const rosterRead = Promise.withResolvers<SessionSnapshot>();
    const { controls, panels, panelId } = await setup(dir, fake.open, () => rosterRead.promise);
    const starting = controls.start(panelId, "w1:p9").then(() => null, (error: unknown) => error);
    panels.close(panelId);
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

  it("says the person's input did not reach the page when the control ended under it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panels, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    const clicking = fake.hold("click");
    const input = controls.input(panelId, { kind: "click", x: 3, y: 3 }).then(() => null, (error: unknown) => error);
    await clicking.began;
    panels.close(panelId);
    clicking.fail();
    expect(await input).toMatchObject({ code: "browser_control_ended" });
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

  it("says of an address that leads to a file that it is one, and not that the page failed", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId } = await setup(dir, fake.open), { key } = await controls.start(panelId, "w1:p1");
    fake.opened[0]!.navigate = async () => { throw new IsFile(); };
    await refused(controls.act(panelId, key, { kind: "navigate", url: "https://example.com/report.zip" }), "browser_leads_to_file");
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

describe("a window that the page opens", () => {
  const SIGN_IN = "https://accounts.example/login", OLD_SHOT = PAGE_REFUSALS.windows;
  const failed = (run: Promise<unknown>): Promise<string> => run.then(() => "done", (error: unknown) => error instanceof ActionFailed ? error.message : String(error));

  it("is what the agent reads and uses while it is open, which every answer says, and then the page again", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key, control } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
    expect(control).toMatchObject({ window: false, target_id: "target-1" });
    expect(await failed(controls.act(panelId, key, { kind: "close-window" }))).toBe("No window stands in front of the page.");
    page.opens("https://example.com/first");
    page.opens(SIGN_IN);
    const seen = await controls.state(panelId, undefined, undefined, true);
    expect(seen.control).toMatchObject({ window: true, target_id: "target-1.2", url: SIGN_IN, title: "Sign in" });

    expect(await controls.act(panelId, key, { kind: "read" })).toMatchObject({ page: { url: SIGN_IN, window: true } });
    expect(await controls.act(panelId, key, { kind: "screenshot" })).toMatchObject({ kind: "screenshot", window: true });
    expect(await controls.act(panelId, key, { kind: "type", selector: "#name", text: "Kim", submit: true })).toEqual({ kind: "done", url: SIGN_IN, title: "Sign in", window: true });
    expect(await controls.act(panelId, key, { kind: "close-window" })).toMatchObject({ url: "https://example.com/first", window: true });
    expect((await controls.state(panelId)).control?.last_action).toMatchObject({ by: "agent", kind: "close-window" });
    await controls.act(panelId, key, { kind: "press", key: "a" });
    expect(await controls.act(panelId, key, { kind: "close-window" })).toEqual({ kind: "done", url: "http://localhost:5173/", title: "Test page" });
    await controls.act(panelId, key, { kind: "press", key: "b" });
    const read = await controls.act(panelId, key, { kind: "read" });
    expect(read).toMatchObject({ kind: "read", page: { url: "http://localhost:5173/", title: "Test page", text: "hello" } });
    expect(read).not.toHaveProperty("page.window");
    expect(fake.sent).toEqual(["1.2 click 40,60", "1.2 type Kim", "1.2 press Enter", "1.1 press a", "1 press b"]);
    expect(page.closed).toBe(false);
  }));

  it("gets nothing of what the agent began in the page before it came, nor a click by a picture of another one", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
    const typing = fake.hold("type"), typed = controls.act(panelId, key, { kind: "type", text: "x".repeat(40), submit: true });
    await typing.began;
    const window = page.opens(SIGN_IN);
    typing.release();
    expect(await typed).toEqual({ kind: "done", url: SIGN_IN, title: "Sign in", window: true });
    expect(fake.sent.splice(0)).toEqual([`1 type ${"x".repeat(32)}`, `1 type ${"x".repeat(8)}`, "1 press Enter"]);

    // it had none, or one of the page
    expect(await failed(controls.act(panelId, key, { kind: "click", x: 5, y: 6 }))).toBe(OLD_SHOT);
    await controls.act(panelId, key, { kind: "screenshot" });
    expect(await controls.act(panelId, key, { kind: "click", x: 5, y: 6 })).toMatchObject({ window: true });
    window.close();
    expect(await failed(controls.act(panelId, key, { kind: "click", x: 5, y: 6 }))).toBe(OLD_SHOT);
    await controls.act(panelId, key, { kind: "screenshot" });
    await controls.act(panelId, key, { kind: "click", x: 5, y: 6 });
    expect(fake.sent).toEqual(["1.1 click 5,6", "1 click 5,6"]);
  }));

  it("waits for each of the agent's tools that wants to see it begin", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
      const tools = [await tool(cdp!.url, key), await tool(cdp!.url, key)];
      expect(page.opens(SIGN_IN).ready).toBeUndefined();
      for (const one of tools) await one.attached();
      const { targetId, ready } = page.opens(SIGN_IN);
      let isReady = false;
      void ready!.then(() => { isReady = true; });
      for (const one of tools) {
        const session = () => one.messages.findLast(({ method }) => method === "Target.attachedToTarget")!.params!;
        await soon(() => (session()["targetInfo"] as { targetId: string }).targetId === targetId);
        expect([isReady, session()["waitingForDebugger"]]).toEqual([false, true]);
        await one.call("Runtime.runIfWaitingForDebugger", {}, session()["sessionId"] as string);
      }
      await ready;
    } finally {
      controls.stop();
    }
  }));

  it("belongs to the person who has the page, who closes it too, and the agent hears nothing of it meanwhile", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
    await controls.handOver(panelId, key, "Sign in, please");
    const asks = () => controls.state(panelId, undefined, undefined, true), before = await asks();
    let woken = 0;
    void controls.state(panelId, before.seq, undefined, true).then(() => { woken += 1; });
    page.opens(SIGN_IN).close();
    page.opens(SIGN_IN);
    expect(await asks()).toEqual(before);
    expect(before.control).toEqual(expect.objectContaining({ target_id: "target-1", url: "", title: "" }));
    expect(before.control).not.toHaveProperty("window");
    await refused(controls.act(panelId, key, { kind: "close-window" }), "browser_control_paused");
    expect(controls.beside("w1:p1")).toMatchObject({ taken: true, reason: "Sign in, please" });

    // what they pressed on a picture of the page before it came is not for this one
    expect(await failed(controls.input(panelId, { kind: "click", x: 1, y: 2 }, "target-1"))).toBe("A window has opened or closed since.");
    expect(await controls.input(panelId, { kind: "click", x: 3, y: 4 }, "target-1.2")).toMatchObject({ window: true, url: SIGN_IN });
    // today's screen of before names none
    await controls.input(panelId, { kind: "text", text: "Kim" });
    expect(await controls.input(panelId, { kind: "close-window" }, "target-1.2")).toMatchObject({ window: false, target_id: "target-1", url: "http://localhost:5173/" });
    await controls.input(panelId, { kind: "close-window" });
    await controls.input(panelId, { kind: "press", key: "Tab" }, "target-1");
    expect(fake.sent).toEqual(["1.2 click 3,4", "1.2 type Kim", "1 press Tab"]);
    expect(page.closed).toBe(false);
    // where they want to go they go in the one that they see
    page.opens(SIGN_IN);
    await controls.openBeside("w1:p1", "https://example.com/");
    expect(fake.sent.at(-1)).toBe("1.3 go https://example.com/");
    expect(woken).toBe(0);
    expect(controls.handBack(panelId)).toMatchObject({ holder: "agent", window: true });
  }));

  it("is known with the picture that was drawn in it, and has none before its page has come", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), drawn = (data: string): ControlFrame => ({ data, width: 1280, height: 800 });
    const { controls, panelId } = await setup(dir, fake.open);
    await controls.start(panelId, "w1:p1");
    const page = fake.opened[0]!, known = () => { const { frame, drawnAt, drawnIn } = controls.beside("w1:p1")!; return [frame?.data, drawnAt, drawnIn]; };
    page.frame(drawn("the page"));
    expect(known()).toEqual(["the page", "http://localhost:5173/", "target-1"]);
    page.opens(SIGN_IN);
    expect(known()).toEqual(["the page", "http://localhost:5173/", "target-1"]);
    // today's panel, which shows the picture that it is given under the address that it is given, has none of the page any more
    const told = async () => { const { frame, control } = await controls.state(panelId); return [frame?.data, control?.url]; };
    expect(await told()).toEqual([undefined, SIGN_IN]);
    page.frame(null);
    expect([known(), await told()]).toEqual([[undefined, undefined, undefined], [undefined, SIGN_IN]]);
    page.frame(drawn("the window"));
    expect([known(), await told()]).toEqual([["the window", SIGN_IN, "target-1.1"], ["the window", SIGN_IN]]);
    page.opens("https://example.com/");
    expect(await told()).toEqual([undefined, "https://example.com/"]);
    // the page behind goes on meanwhile, and what is shown of it at first, once they closed, is of where it was before
    page.leads("http://localhost:5173/signed-in");
    for (const window of [...page.windows()]) window.close();
    page.frame(drawn("the page"), "http://localhost:5173/");
    expect(known()).toEqual(["the page", "http://localhost:5173/", "target-1"]);
  }));
});

it("gives no picture of a page that has gone on to whoever comes then, nor to its agent, from whom a person had it", () => withTempDir("ovis-control-", async (dir) => {
  const fake = pages(), { controls, panelId } = await setup(dir, fake.open), { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
  const draws = (data: string, document: string): void => page.frame({ data, width: 1280, height: 800 }, undefined, document);
  await controls.handOver(panelId, key, "Sign in, please");
  draws("their code", "document-1");
  const { seq } = await controls.state(panelId), shown = async (after?: number, agent?: boolean) => (await controls.state(panelId, after, undefined, agent)).frame?.data;
  // whoever comes, whoever has seen it, and the agent, however it asks
  const all = async () => [await shown(), await shown(seq), await shown(undefined, true), await shown(seq, true)];
  page.document = () => "document-2";
  controls.handBack(panelId);
  expect(await all()).toEqual([undefined, "their code", undefined, undefined]);
  draws("signed in", "document-2");
  expect(await all()).toEqual(["signed in", "signed in", "signed in", "signed in"]);
}));

it("tells the agent that a field asks for a file now, and nobody but the person of one in a page that they have", () => withTempDir("ovis-control-", async (dir) => {
  const fake = pages(), { controls, panelId } = await setup(dir, fake.open), { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
  const file: PageFile = { id: "3", from: "jobs.example", takes: ".pdf" }, control = async (agent: boolean) => (await controls.state(panelId, undefined, undefined, agent)).control!;
  page.file = () => file;
  expect(await controls.act(panelId, key, { kind: "click", selector: "#cv" })).toEqual({ kind: "done", url: "http://localhost:5173/", title: "Test page", file });
  expect((await control(true)).file).toEqual(file);
  await controls.handOver(panelId, key, "Choose your CV");
  expect(["file" in await control(true), (await control(false)).file]).toEqual([false, file]);
  controls.handBack(panelId);
  // as of a dialog, it hears of it whichever window stands in front
  page.opens("https://accounts.example/");
  expect(await control(true)).toMatchObject({ window: true, file });
}));

describe("files that an agent gives a field", () => {
  const file: PageFile = { id: "3", from: "jobs.example", takes: ".pdf" }, at = { kind: "done", url: "http://localhost:5173/", title: "Test page" } as const;
  /** a page whose field asks for that, and a PC that gives only what lies in `/a/` */
  const asking = (run: (given: Awaited<ReturnType<typeof setup>> & { page: ControlledPage; given: unknown[]; act: (paths: string[], id?: string) => Promise<unknown>; why: (paths: string[], id?: string) => Promise<string> }) => Promise<void>) => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), all = await setup(dir, fake.open, undefined, false, async (path) => { if (!path.startsWith("/a/")) throw new ActionFailed("Ovis does not open that."); return `/real${path}`; });
    const { key } = await all.controls.start(all.panelId, "w1:p1"), page = fake.opened[0]! as ControlledPage, given: unknown[] = [];
    let asked: PageFile | undefined = file;
    page.file = () => asked;
    page.gives = async (id, paths) => { given.push([id, paths]); asked = undefined; return true; };
    const act = (paths: string[], id = "3") => all.controls.act(all.panelId, key, { kind: "give-files", file: id, paths });
    await run({ ...all, page, given, act, why: (paths, id) => act(paths, id).then(() => "given", (error: unknown) => error instanceof ActionFailed ? error.message : String((error as { code?: string }).code)) });
  });

  it("go to it from where they really are, and the person is told their names alone", () => asking(async ({ controls, panelId, given, act }) => {
    expect(await act(["/a/my/cv.pdf"])).toEqual(at);
    expect(given).toEqual([["3", ["/real/a/my/cv.pdf"]]]);
    expect((await controls.state(panelId)).control!.last_action).toEqual({ by: "agent", kind: "give-files", target: "cv.pdf", at: 1_000 });
    expect(controls.beside("w1:p1")!.acts.at(-1)).toMatchObject({ kind: "give-files", name: "cv.pdf", ends: "done" });
  }));

  it("are refused, and none of them goes there, where another field asks, it takes one, it wants a folder, or one of them is not to be given", () => asking(async ({ page, given, why }) => {
    expect(await why(["/a/cv.pdf"], "2")).toContain("No field asks for that file any more");
    expect(await why(["/a/cv.pdf", "/a/b.pdf"])).toBe("The field takes one file.");
    page.file = () => ({ ...file, folder: true });
    expect(await why(["/a/cv.pdf"])).toContain("a whole folder");
    page.file = () => ({ ...file, many: true });
    expect(await why(["/a/cv.pdf", "/etc/secret"])).toBe("Ovis does not open that.");
    expect(given).toEqual([]);
    page.gives = async () => false;
    expect(await why(["/a/cv.pdf"])).toContain("asks for it still");
    page.gives = async () => { throw new TooLarge(); };
    expect(await why(["/a/cv.pdf"])).toContain("32 MB");
    page.gives = async () => { throw new DialogOpen(); };
    expect(await why(["/a/cv.pdf"])).toBe("browser_dialog_open");
  }));

  it("are on their way no longer once a person takes the page, and none goes there while they have it", () => asking(async ({ controls, panelId, page, given, why }) => {
    const began = Promise.withResolvers<AbortSignal>();
    page.gives = (_id, _paths, _gone, agent) => { began.resolve(agent!); return new Promise(() => undefined); };
    const over = why(["/a/cv.pdf"]), signal = await began.promise;
    controls.take(panelId);
    expect([await over, signal.aborted, await why(["/a/cv.pdf"]), given]).toEqual(["browser_control_paused", true, "browser_control_paused", []]);
  }));
});

it("takes files to give only by an ID and paths, and not too many", () => {
  const files = (more: object) => agentAction({ kind: "give-files", file: "3", paths: ["/a"], ...more });
  expect(files({})).toEqual({ kind: "give-files", file: "3", paths: ["/a"] });
  for (const no of [{ file: "" }, { file: 3 }, { paths: [] }, { paths: "/a" }, { paths: [""] }, { paths: [1] }, { paths: Array(21).fill("/a") }, { paths: ["a".repeat(4_097)] }, { more: 1 }]) expect([no, files(no)]).toEqual([no, null]);
});

describe("a dialog that the page opens", () => {
  const confirm: PageDialog = { id: "7", kind: "confirm", from: "shop.example", says: "Pay 30?" }, prompt: PageDialog = { id: "8", kind: "prompt", from: "shop.example", says: "Your name?", value: "" };
  const at = { kind: "done", url: "http://localhost:5173/", title: "Test page" } as const;

  it("is told to the agent that has the page with what it opened on, and refuses it all else at once until it is answered by its ID", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!, act = (action: AgentAction) => controls.act(panelId, key, action);
    const press = fake.hold("click"), pressed = act({ kind: "click", selector: "#pay" });
    await press.began;
    page.asks(confirm, prompt);
    press.release();
    expect(await pressed).toEqual({ ...at, dialog: confirm });
    for (const action of [{ kind: "read" }, { kind: "click", selector: "#pay" }, { kind: "type", text: "a" }, { kind: "press", key: "a" }, { kind: "scroll", dx: 0, dy: 9 }, { kind: "screenshot" }, { kind: "navigate", url: "https://example.com/" }] satisfies AgentAction[]) {
      await refused(act(action), "browser_dialog_open");
    }
    expect((await controls.state(panelId, undefined, undefined, true)).control).toMatchObject({ holder: "agent", dialog: confirm, last_action: { kind: "click" } });

    // the one that it was asked before, which was answered or went with its page
    const gone = await act({ kind: "answer-dialog", dialog: "6", accept: true }).catch((error: unknown) => error);
    expect([gone instanceof ActionFailed, (gone as Error).message]).toEqual([true, "That dialog is not open any more. browser.state says what is."]);
    expect(await act({ kind: "answer-dialog", dialog: "7", accept: false })).toEqual({ ...at, dialog: prompt });
    expect(await act({ kind: "answer-dialog", dialog: "8", accept: true, text: "Kim" })).toEqual(at);
    const { control } = await controls.state(panelId, undefined, undefined, true);
    expect([control, control && "dialog" in control]).toEqual([expect.objectContaining({ last_action: { by: "agent", kind: "answer-dialog", at: 1_000 } }), false]);
    await act({ kind: "press", key: "b" });
    expect(fake.sent).toEqual(["1 click 40,60", "1 answers 7 false", "1 answers 8 true Kim", "1 press b"]);
  }));

  it("cuts short what is typed or scrolled in steps, which answers with it and says how far it came", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
    /** what came of it, and what was sent, where the page asks as it hears the first of that kind */
    const asked = async (action: AgentAction, first: string) => {
      const heard = fake.hold(first), acted = controls.act(panelId, key, action);
      await heard.began;
      page.asks(confirm);
      heard.release();
      const answer = await acted, { control } = await controls.state(panelId, undefined, undefined, true);
      await controls.act(panelId, key, { kind: "answer-dialog", dialog: "7", accept: true });
      return [answer, control?.last_action, fake.sent.splice(0).slice(0, -1)];
    };
    const told = { ...at, dialog: confirm }, did = { by: "agent", at: 1_000 } as const;
    expect(await asked({ kind: "type", text: "a".repeat(80), submit: true }, "type")).toEqual([told, { ...did, kind: "type", chars: 32 }, [`1 type ${"a".repeat(32)}`]]);
    expect(await asked({ kind: "type", selector: "#name", text: "Kim" }, "click")).toEqual([told, { ...did, kind: "type", chars: 0, target: "Go" }, ["1 click 40,60"]]);
    expect(await asked({ kind: "scroll", dy: 600 }, "scroll")).toEqual([told, { ...did, kind: "scroll" }, ["1 scroll 0,120"]]);
  }));

  it("is told with an address that asks as it comes, and ends no wait but by itself", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
    page.navigate = async (to) => { page.leads(to); page.asks({ ...confirm, kind: "alert", says: "Welcome" }); throw new DialogOpen(); };
    expect(await controls.act(panelId, key, { kind: "navigate", url: "https://shop.example/" })).toEqual({ ...at, url: "https://shop.example/", dialog: { ...confirm, kind: "alert", says: "Welcome" } });
  }));

  it("is the person's to answer in a page that they have, handed over with it or not, and no agent hears of it", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open);
    const { key } = await controls.start(panelId, "w1:p1"), page = fake.opened[0]!;
    page.asks(confirm);
    await controls.handOver(panelId, key, "Press OK if you want to pay");
    const [agents, persons] = [await controls.state(panelId, undefined, undefined, true), await controls.state(panelId)];
    expect([agents.control && "dialog" in agents.control, persons.control?.dialog]).toEqual([false, confirm]);
    await refused(controls.act(panelId, key, { kind: "answer-dialog", dialog: "7", accept: true }), "browser_control_paused");
    // what they press in the picture of the page goes nowhere
    expect(await controls.input(panelId, { kind: "text", text: "x" }).catch((error: unknown) => error)).toBeInstanceOf(ActionFailed);
    // another one was open as they pressed OK
    expect(await controls.input(panelId, { kind: "answer-dialog", dialog: "6", accept: true })).toMatchObject({ dialog: confirm });
    const answered = await controls.input(panelId, { kind: "answer-dialog", dialog: "7", accept: true });
    expect([answered.holder, "dialog" in answered, fake.sent]).toEqual(["person", false, ["1 answers 7 true"]]);

    // in today's panel they take the page by that, as by a click
    controls.handBack(panelId);
    page.asks({ ...confirm, id: "9" });
    expect(await controls.input(panelId, { kind: "answer-dialog", dialog: "9", accept: false })).toMatchObject({ holder: "person", last_action: { by: "person", kind: "take-over" } });
    expect(fake.sent.at(-1)).toBe("1 answers 9 false");
    // one that is left open keeps nobody from ending it, and stays for the person to answer
    controls.handBack(panelId);
    page.asks({ ...confirm, id: "10" });
    controls.endByAgent(panelId, key);
    expect([controls.beside("w1:p1")?.driven, page.closed]).toEqual([false, false]);
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_ended");
    controls.close(panelId);
    expect([(await controls.state(panelId).catch(() => null)), page.closed]).toEqual([null, true]);
  }));

  it("lets no tool connect that would have no answer to its first question", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages();
    const { controls, panelId } = await setup(dir, fake.open, undefined, true);
    try {
      const { cdp, key } = await controls.start(panelId, "w1:p1");
      fake.opened[0]!.asks(confirm);
      expect(await handshake(cdp!.url, { [KEY_HEADER]: key })).toMatchObject({ status: 409, body: { error: { code: "browser_dialog_open" } } });
      await controls.act(panelId, key, { kind: "answer-dialog", dialog: "7", accept: true });
      (await tool(cdp!.url, key)).close();
    } finally {
      controls.stop();
    }
  }));
});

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
      // at once, and not only once the tool has heard of it
      expect([first.wire.detached, first.wire.listening()]).toEqual([[first.session], 0]);
      expect(await first.agent.closed).toEqual(ended);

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

describe("whoever is shown the page", () => {
  const FACTS = { box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, name: "Go" };
  /** The page finds each element with these facts, or fails to. */
  const finds = (fake: ReturnType<typeof pages>, found: object): OpenPage => async (...given) => {
    const page = await fake.open(...given);
    return Object.assign(page, { evaluate: async () => found });
  };

  it("hears where the agent acts before it does, and that it is over", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId } = await setup(dir, finds(fake, { x: 40, y: 60, name: "Go", facts: FACTS }));
    const { key } = await controls.start(panelId, "w1:p1"), acts = () => controls.beside("w1:p1")!.acts;
    const press = fake.hold("click"), clicked = controls.act(panelId, key, { kind: "click", selector: "#go" });
    await press.began;
    const at = { front: "target-1", document: "document-1" };
    expect(acts()).toEqual([{ n: 1, kind: "navigate", at: 1_000, name: "localhost:5173", ends: "done" }, { n: 2, kind: "click", at: 1_000, ...FACTS, ...at }]);
    press.release();
    await clicked;
    expect(acts().at(-1)).toEqual({ n: 2, kind: "click", at: 1_000, ...FACTS, ...at, ends: "done" });
  }));

  for (const [where, action, first, found, chars] of [
    ["a field that it names", { kind: "type", selector: "#name", text: "Kim" }, "click", { x: 40, y: 60, name: "Go", facts: FACTS }, 0],
    ["the one that has the keyboard", { kind: "type", text: "a".repeat(80) }, "type", FACTS, 32],
  ] as const) it(`hears of no more letters than were written in ${where} as a dialog came between`, () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId } = await setup(dir, finds(fake, found));
    const { key } = await controls.start(panelId, "w1:p1"), heard = fake.hold(first), typed = controls.act(panelId, key, action);
    await heard.began;
    fake.opened[0]!.asks({ id: "7", kind: "alert", from: "shop.example", says: "Hello" });
    heard.release();
    await typed;
    expect(controls.beside("w1:p1")!.acts.at(-1)).toMatchObject({ kind: "type", chars, ends: "done" });
  }));

  it("hears why it failed, of an element that is covered with its place", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId } = await setup(dir, finds(pages(), { error: "covered", facts: FACTS }));
    const { key } = await controls.start(panelId, "w1:p1");
    await expect(controls.act(panelId, key, { kind: "click", selector: "#go" })).rejects.toThrow("Something else lies over that element");
    expect(controls.beside("w1:p1")!.acts.at(-1)).toMatchObject({ kind: "click", ...FACTS, ends: "failed", why: "covered" });
  }));

  it("hears how many letters are typed, never which, and of a secret field not that either", () => withTempDir("ovis-control-", async (dir) => {
    for (const secret of [undefined, true] as const) for (const selector of ["#field", undefined]) {
      const facts = { ...FACTS, secret }, { controls, panelId } = await setup(await mkdtemp(join(dir, "one-")), finds(pages(), selector ? { x: 40, y: 60, name: "Go", facts } : facts));
      const { key } = await controls.start(panelId, "w1:p1");
      await controls.act(panelId, key, { kind: "type", text: "hunter2", ...selector && { selector } });
      const acts = controls.beside("w1:p1")!.acts;
      expect([JSON.stringify(acts).includes("hunter2"), acts.at(-1)?.chars, acts.at(-1)?.secret]).toEqual([false, secret ? undefined : 7, secret]);
    }
  }));

  it("hears that what its agent did there was cut short as that gave the page up, and nothing of it after that", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panels } = await setup(dir, finds(fake, { x: 40, y: 60, name: "Go", facts: FACTS }));
    // a page that a person opened and gave to it stays, and nobody drives it then
    await controls.openBeside("w1:p3", "http://localhost:5173/");
    const { id } = controls.beside("w1:p3")!, listed = new Promise<void>((resolve) => { panels.subscribe(resolve); });
    controls.handBack(id);
    await listed;
    const { key } = await controls.start(id, "w1:p3"), press = fake.hold("click"), clicked = controls.act(id, key, { kind: "click", selector: "#go" }).catch(() => undefined);
    await press.began;
    controls.endByAgent(id, key);
    const { acts, driven } = controls.beside("w1:p3")!;
    expect([driven, acts.at(-1)]).toEqual([false, expect.objectContaining({ kind: "click", name: "Go", ends: "stopped" })]);
    press.release();
    await clicked;
    expect(controls.beside("w1:p3")!.acts).toBe(acts);
  }));

  it("hears nothing of what one agent did in a person's page once another goes on there, and all of it while the same conversation does", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panels, roster } = await setup(dir, finds(fake, { x: 40, y: 60, name: "Go", facts: FACTS })), has = (value: string): void => { roster([...TWO_TABS.slice(0, 2), { ...TWO_TABS[2]!, ...talks(value) }]); };
    has("one");
    await controls.openBeside("w1:p3", "http://localhost:5173/");
    const { id } = controls.beside("w1:p3")!, listed = new Promise<void>((resolve) => { panels.subscribe(resolve); }), names = (): unknown[] => controls.beside("w1:p3")!.acts.map(({ kind, ends }) => [kind, ends]);
    controls.handBack(id);
    await listed;
    const { key } = await controls.start(id, "w1:p3");
    await controls.act(id, key, { kind: "click", selector: "#go" });
    controls.endByAgent(id, key);
    const again = await controls.start(id, "w1:p3"), press = fake.hold("click"), clicked = controls.act(id, again.key, { kind: "click", selector: "#go" }).catch(() => undefined);
    expect(names()).toEqual([["click", "done"]]);
    await press.began;
    // it is under way as the other one comes
    controls.endByAgent(id, again.key);
    expect(names()).toEqual([["click", "done"], ["click", "stopped"]]);
    has("two");
    await controls.start(id, "w1:p3");
    expect(names()).toEqual([]);
    press.release();
    await clicked;
    expect([names(), fake.opened.length]).toEqual([[], 1]);
  }));

  it("hears of a page that its agent begins anew by other numbers", () => withTempDir("ovis-control-", async (dir) => {
    const { controls, panelId } = await setup(dir, pages().open);
    await controls.start(panelId, "w1:p1");
    const [before] = controls.beside("w1:p1")!.acts;
    await controls.start(panelId, "w1:p1");
    const now = controls.beside("w1:p1")!.acts;
    expect([now.length, now[0]!.n > before!.n]).toEqual([1, true]);
  }));

  it("hears that a person cut it short as they took the page, and nothing of it after that", () => withTempDir("ovis-control-", async (dir) => {
    const fake = pages(), { controls, panelId } = await setup(dir, finds(fake, { x: 40, y: 60, name: "Go", facts: FACTS }));
    const { key } = await controls.start(panelId, "w1:p1"), press = fake.hold("click"), clicked = controls.act(panelId, key, { kind: "click", selector: "#go" });
    await press.began;
    controls.take(panelId);
    const acts = controls.beside("w1:p1")!.acts;
    expect(acts.at(-1)).toMatchObject({ kind: "click", ends: "stopped" });
    press.release();
    await refused(clicked, "browser_control_paused");
    await refused(controls.act(panelId, key, { kind: "read" }), "browser_control_paused");
    expect(controls.beside("w1:p1")!.acts).toBe(acts);
  }));

  describe("of a secret field that something is written there, and nothing that depends on what", () => {
    /** The page's own scripts find this field, and it has the keyboard. */
    const has = (fake: ReturnType<typeof pages>, attributes: Record<string, string>): OpenPage => async (...given) => {
      const page = await fake.open(...given), others = page.evaluate.bind(page), side = { left: 10, top: 10, right: 110, bottom: 30, width: 100, height: 20 };
      const field = { isConnected: true, nodeType: 1, getRootNode: () => ({ elementFromPoint: () => field }), localName: "input", tagName: "INPUT", id: "", type: "text", placeholder: "", labels: [], ...attributes, isContentEditable: false, getAttribute: (name: string) => attributes[name] ?? null, matches: () => true, contains: () => true, scrollIntoView: () => undefined, getBoundingClientRect: () => side };
      const seen = { document: { activeElement: field, body: {}, querySelector: () => field, elementFromPoint: () => field }, getComputedStyle: () => ({}), innerWidth: 200, innerHeight: 100 };
      return Object.assign(page, { evaluate: async (script: string) => /activeElement|elementFromPoint/.test(script) ? JSON.parse(JSON.stringify(runInNewContext(script, seen))) as unknown : others(script) });
    };
    type Tool = (method: string, params: Record<string, unknown>) => Promise<void>;
    type Way = (text: string, act: (action: AgentAction) => Promise<void>, tool: Tool) => Promise<void>;
    const down = (tool: Tool, key: string, more: object = {}): Promise<void> => tool("Input.dispatchKeyEvent", { type: "keyDown", key, ...more });
    const WAYS: Record<string, Way> = {
      "typed at once": (text, act) => act({ kind: "type", text }),
      "typed into it by its selector": (text, act) => act({ kind: "type", text, selector: "#field", submit: true }),
      "pressed one by one": async (text, act) => { for (const key of text) await act({ kind: "press", key }); },
      "typed, and taken away again one by one": async (text, act) => { await act({ kind: "type", text }); for (const _ of text) await act({ kind: "press", key: "Backspace" }); },
      "put in by a tool": (text, _, tool) => tool("Input.insertText", { text }),
      "pressed one by one by a tool": async (text, _, tool) => { for (const key of text) { await down(tool, key, { text: key }); await tool("Input.dispatchKeyEvent", { type: "char", text: key }); } },
      "taken away again one by one by a tool": async (text, _, tool) => { await tool("Input.insertText", { text }); for (const _ of text) await down(tool, "Backspace"); },
      "pasted by a tool": async (text, _, tool) => { await down(tool, "v", { modifiers: 2, commands: ["paste"] }); await tool("Input.insertText", { text }); },
      "written with an input method by a tool": async (text, _, tool) => { for (let n = 1; n <= text.length; n++) await tool("Input.imeSetComposition", { text: text.slice(0, n), selectionStart: n, selectionEnd: n }); await tool("Input.insertText", { text }); },
    };
    /** All that anybody is told while `text` is written there, each thing once after another. */
    const leaves = (dir: string, attributes: Record<string, string>, way: Way, text: string): Promise<string[]> => mkdtemp(join(dir, "one-")).then(async (own) => {
      const { controls, panelId, tick } = await setup(own, has(pages(), attributes)), { key } = await controls.start(panelId, "w1:p1"), told: string[] = [];
      const tells = (what: unknown): void => { const now = JSON.stringify(what); if (now !== told.at(-1)) told.push(now); };
      const looks = async (): Promise<void> => {
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
        const { control } = await controls.state(panelId), { control: own } = await controls.state(panelId, undefined, undefined, true);
        tells({ last: control?.last_action, own: own?.last_action, /* but the opening of the page */ acts: controls.beside("w1:p1")!.acts.slice(1) });
        tick(10);
      };
      const answers = new Map<number, () => void>();
      let session: unknown, id = 0;
      const cdp = controls.connectCdp(panelId, key, { close: () => undefined, send: (said) => {
        const message = JSON.parse(said) as CdpMessage;
        if (message.method === "Target.attachedToTarget") session = message.params?.["sessionId"];
        if (message.id !== undefined) answers.get(message.id)?.();
      } });
      const tool: Tool = async (method, params) => { const n = ++id, { promise, resolve } = Promise.withResolvers<void>(); answers.set(n, resolve); cdp.handle(JSON.stringify({ id: n, method, params, ...session !== undefined && { sessionId: session } })); await promise; await looks(); };
      await tool("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      told.length = 0;
      await way(text, async (action) => { await controls.act(panelId, key, action); await looks(); }, tool);
      cdp.closed();
      controls.stop();
      return told;
    });

    for (const [name, attributes] of Object.entries({ "a password": { type: "password" }, "a code": { autocomplete: "one-time-code" }, "the number of a card": { autocomplete: "cc-number" }, "the code of a card": { autocomplete: "cc-csc" } }))
      it(`${name}, whatever way it is written`, () => withTempDir("ovis-control-", async (dir) => {
        for (const [how, way] of Object.entries(WAYS)) {
          const [short, long] = [await leaves(dir, attributes, way, "hunter2"), await leaves(dir, attributes, way, "correct horse battery")];
          expect([how, long]).toEqual([how, short]);
          expect([how, short.length > 0, short.filter((said) => /"(?:chars|name|target)":|Backspace/.test(said))]).toEqual([how, true, []]);
        }
      }));

    it("and of any other field how long that is, never which letters", () => withTempDir("ovis-control-", async (dir) => {
      const told = (await leaves(dir, { "aria-label": "City" }, WAYS["typed at once"]!, "Gwangju")).join();
      expect([told.includes('"chars":7'), told.includes("City"), told.includes("Gwangju")]).toEqual([true, true, false]);
      expect((await leaves(dir, { "aria-label": "City" }, WAYS["pressed one by one"]!, "Q")).join()).not.toContain('"Q"');
    }));
  });
});
