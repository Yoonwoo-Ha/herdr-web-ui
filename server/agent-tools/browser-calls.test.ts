import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CdpDoor, type CdpBack, type CdpCommand } from "../../shared/browser-cdp-door.ts";
import { FAP_FACE, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import { AcpChildren } from "../acp/children.ts";
import { callProblem } from "./fap-face.ts";
import { BROWSER_CALLS_PER_MINUTE, BrowserCalls, OUTLINE_BYTES, STEP_PANES, STEPS_PER_PANE, keyEvents, outline, webAddress, type AxNode, type BrowserCaller, type BrowserRefusal } from "./browser-calls.ts";
import { AgentToolHub } from "./hub.ts";
import { ownAsking } from "../browser-host/host.ts";
import { callHarness, mcpMessage } from "./mcp.ts";
import type { PaneTerminal } from "./pane-proof.ts";
import { paneCallers } from "./pane-test-fixture.ts";

const TOKEN = "t".repeat(43);
const KEY = `terminal-${"a".repeat(32)}`;
let state: string;

beforeEach(() => { state = mkdtempSync(join(tmpdir(), "browser-calls-")); });
afterEach(() => rmSync(state, { recursive: true, force: true }));

const ax = (nodes: Partial<AxNode>[]): AxNode[] => nodes.map((node, at) => ({ nodeId: String(at), ...node }));

describe("the page outline", () => {
  it("tells named elements with refs and states, and plain wrappers and repeated text as nothing", () => {
    const { text, refs } = outline(ax([
      { role: { value: "RootWebArea" }, name: { value: "Shop" }, childIds: ["1", "2"] },
      { parentId: "0", role: { value: "generic" }, childIds: ["3", "4"], backendDOMNodeId: 5 },
      { parentId: "0", ignored: true, childIds: ["5"] },
      { parentId: "1", role: { value: "button" }, name: { value: "Buy" }, childIds: ["6"], backendDOMNodeId: 11, properties: [{ name: "disabled", value: { value: true } }] },
      { parentId: "1", role: { value: "heading" }, name: { value: "Cart" }, backendDOMNodeId: 12, properties: [{ name: "level", value: { value: 2 } }] },
      { parentId: "2", role: { value: "textbox" }, name: { value: "Name" }, value: { value: "Ann" }, childIds: ["7"], backendDOMNodeId: 13 },
      { parentId: "3", role: { value: "StaticText" }, name: { value: "Buy" } },
      { parentId: "5", role: { value: "StaticText" }, name: { value: "Ann" } },
    ]));
    expect(text).toBe([
      "- button \"Buy\" [disabled] [ref=e1]",
      "- heading \"Cart\" [level=2] [ref=e2]",
      "- textbox \"Name\" [ref=e3]: \"Ann\"",
    ].join("\n"));
    expect([...refs]).toEqual([["e1", 11], ["e2", 12], ["e3", 13]]);
  });

  it("stops at its size and says so", () => {
    const many = ax([{ role: { value: "RootWebArea" }, childIds: Array.from({ length: 5000 }, (_, i) => String(i + 1)) },
      ...Array.from({ length: 5000 }, (_, i) => ({ parentId: "0", role: { value: "link" }, name: { value: `link number ${i}` }, backendDOMNodeId: i }))]);
    const told = outline(many);
    expect(told.truncated).toBe(true);
    expect(Buffer.byteLength(told.text)).toBeLessThan(OUTLINE_BYTES + 200);
    expect(told.text.endsWith("read a part of it with ovis_browser_evaluate)")).toBe(true);
  });
});

describe("keys and addresses", () => {
  it("types a key's text only without a command modifier", () => {
    expect(keyEvents("Enter")?.[0]).toMatchObject({ type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13, text: "\r", modifiers: 0 });
    expect(keyEvents("Control+a")?.[0]).toEqual({ type: "rawKeyDown", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
    expect(keyEvents("Shift+A")?.[0]).toMatchObject({ type: "keyDown", modifiers: 8, text: "A" });
    expect(keyEvents("Hyper+a")).toBeNull();
    expect(keyEvents("NotAKey")).toBeNull();
    expect(keyEvents("toString")).toBeNull();
    expect(keyEvents("Control+constructor")).toBeNull();
    expect(keyEvents("+")?.[0]).toMatchObject({ key: "+", text: "+", modifiers: 0 });
    expect(keyEvents("Control++")?.[0]).toMatchObject({ key: "+", modifiers: 2 });
  });

  it("takes text of spaces alone to type, and a ref of any length the outline gave", () => {
    expect(callProblem("ovis_browser_type", { ref: "e1", text: "  " })).toBeNull();
    expect(callProblem("ovis_browser_click", { ref: "e1000000" })).toBeNull();
    expect(callProblem("ovis_browser_press", { key: "  " })).toMatchObject({ error: { code: "invalid_arguments" } });
  });

  it("adds the scheme a typed address leaves out", () => {
    expect(webAddress("example.com/a")).toBe("https://example.com/a");
    expect(webAddress("localhost:3000")).toBe("http://localhost:3000");
    expect(webAddress("http://x.test")).toBe("http://x.test");
    expect(webAddress("example.com:8080/x")).toBe("https://example.com:8080/x");
    expect(webAddress("about:blank")).toBe("about:blank");
  });
});

/** a browser of one page with a Save button, behind a real endpoint: what each connection sent, and its grant */
function fakeBrowser() {
  const tabs: { id: string; url: string }[] = [];
  const viewport = { clientWidth: 1000, clientHeight: 1000 };
  const page = { covered: false, title: "Shop", button: "Save" };
  const sent: { grant: string; command: CdpCommand }[] = [];
  const back: CdpBack = {
    version: async () => ({ product: "Fake", userAgent: "Fake", jsVersion: "0" }),
    pages: async () => [],
    open: (grant) => ({
      dispose: () => {},
      handle: async (command) => {
        sent.push({ grant: grant.grant, command });
        const params = command.params ?? {};
        switch (command.method) {
          case "Target.getTargets": return { targetInfos: tabs.map((tab) => ({ targetId: tab.id, type: "page", url: tab.url, title: "" })) };
          case "Target.createTarget": {
            // the server browser's refusal, and the desktop app's, which names every reason at once
            if (String(params["url"]).includes("blocked")) throw new Error("That address is blocked or is not a web address.");
            if (String(params["url"]).includes("refused")) throw new Error("That address was not opened: it is blocked, not a web address, failed to load, or you have the most tabs there may be.");
            // the person's own browser, still waiting for them to let Ovis in
            if (String(params["url"]).includes("asking")) throw new Error(ownAsking("Chrome"));
            tabs.push({ id: `tab${tabs.length + 1}`, url: String(params["url"]) });
            return { targetId: tabs.at(-1)!.id };
          }
          case "Target.attachToTarget": return { sessionId: `session-${String(params["targetId"])}` };
          case "Runtime.evaluate": return { result: { value: String(params["expression"]).includes("readyState") ? "complete" : { url: tabs.at(-1)?.url, title: page.title } } };
          case "Accessibility.getFullAXTree": return { nodes: ax([{ role: { value: "RootWebArea" }, childIds: ["1"] }, { parentId: "0", role: { value: "button" }, name: { value: page.button }, backendDOMNodeId: 42 }]) };
          case "DOM.getContentQuads": return { quads: [[10, 20, 30, 20, 30, 40, 10, 40]] };
          case "Page.getLayoutMetrics": return { cssLayoutViewport: viewport };
          case "Page.getFrameTree": return { frameTree: { frame: { id: "main" } } };
          case "DOM.resolveNode": return { object: { objectId: "node-42" } };
          case "Runtime.callFunctionOn": return { result: { value: !page.covered } };
          case "Page.captureScreenshot": return { data: Buffer.from("png").toString("base64") };
          case "Page.enable": case "DOM.scrollIntoViewIfNeeded": case "Input.dispatchMouseEvent": case "DOM.focus": case "Input.insertText": case "Input.dispatchKeyEvent": return {};
          default: throw new Error(`${command.method} is not offered.`);
        }
      },
    }),
  };
  return { back, tabs, sent, viewport, page };
}

describe("the browser calls, through the browser's endpoint", () => {
  let door: CdpDoor, calls: BrowserCalls, refusal: BrowserRefusal | null, asked: BrowserCaller[];
  const caller: BrowserCaller = { pane: "t7", kind: "terminal" };
  const browser = fakeBrowser();
  const tokens = () => join(state, "tokens");

  beforeEach(async () => {
    browser.tabs.length = 0;
    browser.sent.length = 0;
    Object.assign(browser.viewport, { clientWidth: 1000, clientHeight: 1000 });
    browser.page.covered = false;
    browser.page.title = "Shop";
    browser.page.button = "Save";
    asked = [];
    refusal = null;
    door = new CdpDoor(() => browser.back, tokens(), join(state, "cdp.json"));
    await door.start();
    writeFileSync(join(tokens(), `${KEY}.token`), TOKEN);
    writeFileSync(join(tokens(), `${KEY}.pane`), "t7");
    calls = new BrowserCalls({
      grant: (who) => { asked.push(who); return refusal ?? { key: KEY, url: `http://127.0.0.1:${door.address}`, token: TOKEN }; },
      refusal: () => refusal, shots: join(state, "shots"), loadMs: 2000,
    });
  });
  afterEach(() => { calls.close(); door.stop(); });

  it("opens a tab of the pane's grant and clicks the element a ref of its outline names", async () => {
    const opened = await calls.call(caller, "ovis_browser_open", { url: "example.com" });
    expect(opened).toMatchObject({ kind: "ok", tab: "tab1", url: "https://example.com", snapshot: { untrusted: true, text: "- button \"Save\" [ref=e1]" } });
    expect(await calls.call(caller, "ovis_browser_click", { ref: "e1" })).toMatchObject({ kind: "ok", tab: "tab1" });
    const mouse = browser.sent.filter(({ command }) => command.method === "Input.dispatchMouseEvent").map(({ command }) => command.params);
    expect(mouse).toEqual([{ type: "mouseMoved", x: 20, y: 30 }, { type: "mousePressed", x: 20, y: 30, button: "left", clickCount: 1 }, { type: "mouseReleased", x: 20, y: 30, button: "left", clickCount: 1 }]);
    expect(new Set(browser.sent.map(({ grant }) => grant))).toEqual(new Set([KEY]));
    expect(asked).toEqual([caller, caller]);
  });

  it("acts on no element a ref of an older outline names, as refs are never given twice", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" });
    expect(await calls.call(caller, "ovis_browser_snapshot", {})).toMatchObject({ snapshot: { text: "- button \"Save\" [ref=e2]" } });
    expect(await calls.call(caller, "ovis_browser_click", { ref: "e1" })).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "stale_ref" } } });
    expect(browser.sent.some(({ command }) => command.method.startsWith("Input."))).toBe(false);
  });

  it("clicks nothing an element drawn over the target would take, and says so", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" });
    browser.page.covered = true;
    expect(await calls.call(caller, "ovis_browser_click", { ref: "e1" })).toMatchObject({ kind: "error", error: { details: { ovis_code: "covered" } } });
    expect(browser.sent.some(({ command }) => command.method.startsWith("Input."))).toBe(false);
  });

  it("clicks the part of an element inside the viewport", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" });
    browser.viewport.clientWidth = 20;
    await calls.call(caller, "ovis_browser_click", { ref: "e1" });
    expect(browser.sent.find(({ command }) => command.method === "Input.dispatchMouseEvent")?.command.params).toEqual({ type: "mouseMoved", x: 15, y: 30 });
  });

  it("does nothing for a call whose caller gave up, or that the person turned off, while it waited its turn", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" });
    const gaveUp = new AbortController();
    gaveUp.abort();
    expect(await calls.call(caller, "ovis_browser_click", { ref: "e1" }, gaveUp.signal)).toMatchObject({ error: { details: { ovis_code: "given_up" } } });
    const first = calls.call(caller, "ovis_browser_snapshot", {});
    const queued = calls.call(caller, "ovis_browser_click", { ref: "e1" });
    refusal = "off";
    await first;
    expect(await queued).toMatchObject({ error: { details: { ovis_code: "browser_off" } } });
    expect(browser.sent.some(({ command }) => command.method.startsWith("Input."))).toBe(false);
  });

  it("tells a blocked address and a call with no tab open as their own refusals", async () => {
    expect(await calls.call(caller, "ovis_browser_snapshot", {})).toMatchObject({ kind: "error", error: { code: "not_found", details: { ovis_code: "no_tab" } } });
    expect(await calls.call(caller, "ovis_browser_open", { url: "https://blocked.test" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "blocked" } } });
    expect(await calls.call(caller, "ovis_browser_open", { url: "https://refused.test" })).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_opened" } } });
  });

  it("tells a call made while the person's browser asks them to allow Ovis to call again, not to stop", async () => {
    expect(await calls.call(caller, "ovis_browser_open", { url: "https://asking.test" })).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { ovis_code: "browser_unreachable" } } });
  });

  it("stops at once when the pane's token is taken back", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" });
    rmSync(join(tokens(), `${KEY}.token`));
    expect(await calls.call(caller, "ovis_browser_snapshot", {})).toMatchObject({ kind: "error", error: { code: "device_unavailable", details: { ovis_code: "browser_unreachable" } } });
  });

  it("answers the grant's refusal, and counts every call against the pane's minute", async () => {
    refusal = "off";
    expect(await calls.call(caller, "ovis_browser_snapshot", {}, undefined, 0)).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "browser_off" } } });
    for (let i = 1; i < BROWSER_CALLS_PER_MINUTE; i++) await calls.call(caller, "ovis_browser_snapshot", {}, undefined, i);
    expect(await calls.call(caller, "ovis_browser_snapshot", {}, undefined, 500)).toMatchObject({ kind: "error", error: { details: { ovis_code: "rate_limited" } } });
    expect(await calls.call({ pane: "t8", kind: "terminal" }, "ovis_browser_snapshot", {}, undefined, 500)).toMatchObject({ error: { details: { ovis_code: "browser_off" } } });
  });

  it("keeps each pane's steps for the panel: what it acted on and where, never the text typed or an address's query", async () => {
    expect(calls.steps()).toEqual([]);
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com/list?token=secret#top" }, undefined, 1000);
    await calls.call(caller, "ovis_browser_click", { ref: "e1" }, undefined, 2000);
    await calls.call(caller, "ovis_browser_type", { ref: "e2", text: "hunter2", submit: true }, undefined, 3000);
    await calls.call(caller, "ovis_browser_press", { key: "Enter" }, undefined, 4000);
    // a character pressed is typed text, as a PIN typed key by key: no key is named; a chord with a command key is
    await calls.call(caller, "ovis_browser_press", { key: "7" }, undefined, 4200);
    await calls.call(caller, "ovis_browser_press", { key: "Shift+A" }, undefined, 4400);
    await calls.call(caller, "ovis_browser_press", { key: "Control+a" }, undefined, 4600);
    // a page read again moves its step on; a call that failed is no step
    await calls.call(caller, "ovis_browser_snapshot", {}, undefined, 5000);
    await calls.call(caller, "ovis_browser_snapshot", {}, undefined, 6000);
    expect(await calls.call(caller, "ovis_browser_click", { ref: "e1" }, undefined, 7000)).toMatchObject({ kind: "error" });
    await calls.call(caller, "ovis_browser_tabs", { action: "list" }, undefined, 8000);
    const page = { title: "Shop", address: "https://example.com/list", tab: "tab1" };
    expect(calls.steps()).toEqual([{ pane: "t7", agent: null, steps: [
      { at: 6000, call: "snapshot", target: null, ...page },
      { at: 4600, call: "press", target: "Control+a", ...page },
      { at: 4400, call: "press", target: null, ...page },
      { at: 4000, call: "press", target: "Enter", ...page },
      { at: 3000, call: "type", target: "Save", ...page },
      { at: 2000, call: "click", target: "Save", ...page },
      { at: 1000, call: "open", target: null, ...page },
    ] }]);
    expect(JSON.stringify(calls.steps())).not.toMatch(/hunter2|secret|top|"7"|"Shift\+A"/);
  });

  it("starts a pane's steps anew for another agent in it or a new pane of its id, and keeps no query of an address a page names", async () => {
    await calls.call({ pane: "t7", kind: "claude" }, "ovis_browser_open", { url: "https://example.com" }, undefined, 1000);
    browser.page.title = "https://shop.test/order?token=secret#top – Shop";
    browser.page.button = "example.test/join?code=demo#private or localhost:3000/reset?token=x or 127.0.0.1:8080/?k=1";
    await calls.call({ pane: "t7", kind: "terminal", agent: "codex", born: 1 }, "ovis_browser_snapshot", {}, undefined, 2000);
    // a call that tells no birth (a launched agent's) is of the same pane
    await calls.call({ pane: "t7", kind: "codex" }, "ovis_browser_click", { ref: "e2" }, undefined, 3000);
    const shop = { title: "https://shop.test/order – Shop", address: "https://example.com/", tab: "tab1" };
    expect(calls.steps()).toEqual([{ pane: "t7", agent: "codex", steps: [
      { at: 3000, call: "click", target: "example.test/join or localhost:3000/reset or 127.0.0.1:8080/", ...shop },
      { at: 2000, call: "snapshot", target: null, ...shop },
    ] }]);
    expect(JSON.stringify(calls.steps())).not.toMatch(/secret|demo|private|token|k=1/);
    // a pane hc made anew under the same id
    await calls.call({ pane: "t7", kind: "terminal", agent: "codex", born: 2 }, "ovis_browser_snapshot", {}, undefined, 4000);
    expect(calls.steps()[0]!.steps.map((step) => step.at)).toEqual([4000]);
  });

  it("keeps at most a pane's latest steps, and the panes that stepped last", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" }, undefined, 0);
    for (let at = 1; at <= STEPS_PER_PANE; at++) await calls.call(caller, at % 2 === 0 ? "ovis_browser_snapshot" : "ovis_browser_evaluate", { expression: "1" }, undefined, at);
    expect(calls.steps()[0]!.steps.map((step) => step.at)).toEqual(Array.from({ length: STEPS_PER_PANE }, (_, at) => STEPS_PER_PANE - at));
    for (let pane = 1; pane <= STEP_PANES; pane++) await calls.call({ pane: `p${pane}`, kind: "codex" }, "ovis_browser_snapshot", {}, undefined, 100 + pane);
    const panes = calls.steps();
    expect(panes).toHaveLength(STEP_PANES);
    expect([panes[0]!.pane, panes[0]!.agent, panes.at(-1)!.pane]).toEqual([`p${STEP_PANES}`, "codex", "p1"]);
  });

  it("writes a screenshot only the user can read and names it", async () => {
    await calls.call(caller, "ovis_browser_open", { url: "https://example.com" });
    const shot = await calls.call(caller, "ovis_browser_screenshot", {});
    expect(shot).toMatchObject({ kind: "ok", mime_type: "image/png", bytes: 3 });
    if (process.platform !== "win32") expect(statSync(String((shot as Record<string, unknown>)["path"])).mode & 0o777).toBe(0o600);
  });
});

describe.skipIf(process.platform === "win32")("who calls the browser, as the hub tells it", () => {
  let paneAgentFails = false;
  let hub: AgentToolHub, setting: HarnessToolSetting, terminals: PaneTerminal[], asked: BrowserCaller[], refusal: BrowserRefusal | null;
  const { inPane, outside } = paneCallers(() => state, (terminal) => { terminals = [...terminals.filter((t) => t.address !== terminal.address), terminal]; });

  beforeEach(() => {
    terminals = [];
    asked = [];
    refusal = null;
    setting = { level: "off", depth: 1, harnesses: [] };
    const browserCalls = new BrowserCalls({ grant: (who) => { asked.push(who); return "off"; }, refusal: () => refusal, shots: join(state, "shots") });
    hub = new AgentToolHub({ dir: join(state, "agent-tools"), setting: () => setting, acp: new AcpChildren(join(state, "acp")), resolve: () => null, browserCalls, paneAgent: async (pane) => { if (paneAgentFails) throw new Error("no snapshot"); return pane === "t9" ? "codex" : null; },
      panes: { list: async () => terminals, get: async (address) => terminals.find((t) => t.address === address) ?? null } });
    hub.listen();
  });
  afterEach(() => hub.close());

  describe("from a pane hc started", () => {
    it("reaches the browser as the proved pane, with agent calls off, naming the pane's birth and its agent", async () => {
      const { reply } = await inPane("t7", ["call", "ovis_browser_snapshot", "--params", "{}"]);
      expect(reply).toMatchObject({ kind: "error", error: { details: { ovis_code: "browser_off" } } });
      expect(asked).toEqual([{ pane: "t7", kind: "terminal", born: expect.any(Number) }]);
      await inPane("t9", ["call", "ovis_browser_snapshot", "--params", "{}"]);
      expect(asked.at(-1)).toMatchObject({ pane: "t9", kind: "terminal", agent: "codex" });
    });

    it("refuses a pane whose agent cannot be told, and a pane another PC's agent's child runs in", async () => {
      paneAgentFails = true;
      expect((await inPane("t6", ["call", "ovis_browser_snapshot", "--params", "{}"])).reply).toMatchObject({ error: { details: { ovis_code: "pane_agent_unknown" } } });
      paneAgentFails = false;
      const peer = hub.runs.bindPeer("0123456789abcdef", "lead");
      hub.runs.reserve().bind({ self: "t5", depth: 1, started_by: peer.id, root: peer.id, harness: "claude" });
      expect((await inPane("t5", ["call", "ovis_browser_snapshot", "--params", "{}"])).reply).toMatchObject({ error: { code: "unsupported" } });
      expect(asked).toEqual([]);
    });

    it("refuses a pane another PC's agent's child runs in after agent tools are turned off and its run is gone", async () => {
      setting = { level: "off", depth: 1, harnesses: [] };
      hub.settingsChanged();
      (hub as unknown as { ledger: { children: Map<string, Record<string, unknown>> } }).ledger.children.set("t4", { id: "c4", terminal: "t4", harness: "claude", parent: "", starter: "gone", run: "gone", created: 0, held: false, fromPeer: true });
      expect((await inPane("t4", ["call", "ovis_browser_snapshot", "--params", "{}"])).reply).toMatchObject({ error: { code: "unsupported" } });
      expect(asked).toEqual([]);
    });

    it("refuses a process in no pane before the browser hears of it", async () => {
      const { reply } = await outside(["call", "ovis_browser_snapshot", "--params", "{}"]);
      expect(reply).toMatchObject({ kind: "error", error: { code: "scope_denied", details: { ovis_code: "not_granted" } } });
      expect(asked).toEqual([]);
    });
  });

  it("calls for a launched agent's pane and harness, and lists the calls only where they are offered", async () => {
    setting = { level: "start", depth: 1, harnesses: [] };
    const run = hub.runs.reserve();
    run.bind({ self: "t3", depth: 0, started_by: null, root: run.id, harness: "codex" });
    const door = { socket: hub.address, tokenFile: run.tokenFile };
    await callHarness(door, "ovis_browser_tabs", { action: "list" }, FAP_FACE);
    expect(asked).toEqual([{ pane: "t3", kind: "codex" }]);
    const listed = async () => ((await mcpMessage(door, { method: "tools/list", id: 1 }))?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(await listed()).toContain("ovis_browser_click");
    refusal = "not_chosen";
    expect((await listed()).some((name) => name.startsWith("ovis_browser_"))).toBe(false);
  });

  it("lists the calls to a child that asks before its run is bound, and to an agent whose agent tools were turned off as it ran", async () => {
    setting = { level: "start", depth: 1, harnesses: [] };
    const pending = hub.runs.reserve(1, "codex");
    expect(await callHarness({ socket: hub.address, tokenFile: pending.tokenFile }, "scope", {})).toMatchObject({ verbs: expect.arrayContaining(["ovis_browser_click"]) });
    const run = hub.runs.reserve(0, "claude");
    run.bind({ self: "t3", depth: 0, started_by: null, root: run.id, harness: "claude" });
    setting = { level: "off", depth: 1, harnesses: [] };
    hub.settingsChanged();
    const listed = ((await mcpMessage({ socket: hub.address, tokenFile: run.tokenFile }, { method: "tools/list", id: 1 }))?.result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(listed.every((name) => name.startsWith("ovis_browser_"))).toBe(true);
    expect(listed).toContain("ovis_browser_open");
    // and a call of it goes as the pane, not refused for the token it no longer has
    const called = (await mcpMessage({ socket: hub.address, tokenFile: run.tokenFile }, { method: "tools/call", id: 2, params: { name: "ovis_browser_snapshot", arguments: {} } }))?.result as { structuredContent: { error?: { message?: string } } };
    expect(called.structuredContent.error?.message).not.toContain("no current token");
  });

  it("gives what another PC's agent opened here no browser of this PC", async () => {
    setting = { level: "start", depth: 1, harnesses: [] };
    const peer = hub.runs.bindPeer("0123456789abcdef", "lead");
    const run = hub.runs.reserve();
    run.bind({ self: "t5", depth: 1, started_by: peer.id, root: peer.id, harness: "claude" });
    expect(await callHarness({ socket: hub.address, tokenFile: run.tokenFile }, "ovis_browser_snapshot", {}, FAP_FACE)).toMatchObject({ kind: "error", error: { code: "unsupported" } });
    expect(asked).toEqual([]);
  });
});

