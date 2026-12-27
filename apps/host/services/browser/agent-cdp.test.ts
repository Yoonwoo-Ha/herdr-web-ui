import { describe, expect, it } from "bun:test";
import { AgentCdp } from "./agent-cdp.ts";
import type { ControlledPage, PageWindow } from "./controlled-page.ts";
import { coming, fakePage, fakeWire, type Forwarded } from "./page-wire.test-helpers.ts";

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: string };
  sessionId?: string;
}

/** One agent's connection to a fake page: what it was sent, in order, and what it told the control. */
function connection() {
  const fake = fakeWire("page-1");
  const sent: Message[] = [];
  const closes: string[] = [];
  const did: Record<string, unknown>[] = [];
  const waiting = new Map<number, (message: Message) => void>();
  const windows: PageWindow[] = [];
  const page: ControlledPage = fakePage("http://localhost:5173/", () => undefined, { targetId: "page-1", wire: fake.wire, windows: () => windows, front: () => windows.at(-1) ?? page });
  /** the page opens a window, which `closed` counts the closes of and which waits until it is `ready`, if the tool wants that, or until it `runs` */
  const opens = (targetId: string) => {
    const wired = fakeWire(targetId, targetId), { waitsFor, over, runs } = coming(), its: { closed: number; gone: boolean } = { closed: 0, gone: false };
    // it has no address before its page has come
    const info = async () => { if (its.gone) throw new Error("No target with given id found"); return { ...await wired.wire.info(), title: "", url: "", openerId: "page-1", openerFrameId: "frame-1", canAccessOpener: true }; };
    const window: PageWindow = fakePage("https://accounts.example/", () => undefined, { targetId, waitsFor, wire: { ...wired.wire, info }, close: () => { its.closed += 1; windows.splice(windows.indexOf(window), 1); } });
    windows.push(window);
    agent.came(window);
    return { ...wired, its, runs, ready: over() };
  };
  const agent = new AgentCdp(page, {
    did: (kind, extra) => { did.push({ kind, ...extra }); },
  }, {
    send: (text) => {
      const message = JSON.parse(text) as Message;
      sent.push(message);
      if (message.id !== undefined) waiting.get(message.id)?.(message);
    },
    close: (reason) => { closes.push(reason); },
  });
  let next = 0;
  /** sends one command; resolves with its answer */
  const call = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Message> => {
    const id = ++next;
    const { promise, resolve } = Promise.withResolvers<Message>();
    waiting.set(id, resolve);
    agent.handle(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    return promise;
  };
  /** the page's session a tool gets as it connects */
  const attach = async (): Promise<string> => {
    await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const attached = sent.find((message) => message.method === "Target.attachedToTarget");
    return attached?.params?.["sessionId"] as string;
  };
  const events = (): Message[] => sent.filter((message) => message.id === undefined);
  return { fake, agent, sent, closes, did, call, attach, events, opens };
}

describe("what an agent's connection sees: one browser that holds one page", () => {
  it("answers the browser's own commands itself, sending none of them on", async () => {
    const { fake, call } = connection();
    expect((await call("Browser.getVersion")).result).toMatchObject({ product: "HeadlessChrome/140.0.7339.0", protocolVersion: "1.3" });
    expect((await call("Target.getTargets")).result).toEqual({
      targetInfos: [{ targetId: "page-1", type: "page", title: "Test page", url: "http://localhost:5173/", attached: true, canAccessOpener: false, browserContextId: "context-1" }],
    });
    expect((await call("Target.getTargetInfo")).result).toMatchObject({ targetInfo: { type: "browser" } });
    expect((await call("Target.getTargetInfo", { targetId: "page-1" })).result).toMatchObject({ targetInfo: { targetId: "page-1", type: "page" } });
    expect((await call("Target.getBrowserContexts")).result).toEqual({ browserContextIds: [] });
    expect((await call("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: "/tmp/x", eventsEnabled: true })).result).toEqual({});
    expect((await call("Target.activateTarget", { targetId: "page-1" })).result).toEqual({});
    expect(fake.forwarded).toEqual([]);
  });

  it("brings the page to a tool as it connects, and answers what Playwright's connectOverCDP sends then", async () => {
    const { fake, sent, call } = connection();
    await call("Browser.getVersion");
    const autoAttach = await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const attached = sent.find((message) => message.method === "Target.attachedToTarget");
    // told before the command's answer, as Chrome tells the pages it has
    expect(sent.indexOf(attached!)).toBeLessThan(sent.indexOf(autoAttach));
    expect(attached?.params).toEqual({
      sessionId: "agent-session-1", waitingForDebugger: false,
      targetInfo: { targetId: "page-1", type: "page", title: "Test page", url: "http://localhost:5173/", attached: true, canAccessOpener: false, browserContextId: "context-1" },
    });
    expect((await call("Target.getTargetInfo")).error).toBeUndefined();
    expect((await call("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: "/tmp/pw", eventsEnabled: true })).error).toBeUndefined();
    const page = [
      ["Page.enable"], ["Page.getFrameTree"], ["Log.enable"], ["Page.setLifecycleEventsEnabled", { enabled: true }], ["Runtime.enable"],
      ["Page.addScriptToEvaluateOnNewDocument", { source: "", worldName: "__playwright_utility_world__" }], ["Network.enable"],
      ["Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }], ["Emulation.setFocusEmulationEnabled", { enabled: true }],
      ["Page.setFontFamilies", { standard: "Times New Roman" }], ["Emulation.setEmulatedMedia", { media: "", features: [] }], ["Runtime.runIfWaitingForDebugger"],
      ["Inspector.enable"], ["Page.createIsolatedWorld", { frameId: "F1", grantUniveralAccess: true, worldName: "__playwright_utility_world__" }],
      ["Runtime.addBinding", { name: "__playwright__binding__" }],
    ] as const;
    // it is this server alone that has a page run
    const asked = (method: string): string => method === "Runtime.runIfWaitingForDebugger" ? "Runtime.releaseObjectGroup" : method;
    for (const [method, params] of page) expect(await call(method, params ?? {}, "agent-session-1")).toMatchObject({ result: { method: asked(method) }, sessionId: "agent-session-1" });
    expect(fake.forwarded.map((one) => one.method)).toEqual(page.map(([method]) => asked(method)));
    expect(fake.forwarded.every((one) => one.sessionId === "agent-session-1")).toBe(true);
    // a second auto-attach brings no second session
    await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    expect(fake.attached).toEqual(["agent-session-1"]);
  });

  it("tells a tool that asks to discover targets of the page alone", async () => {
    const { events, call } = connection();
    await call("Target.setDiscoverTargets", { discover: true });
    await call("Target.setDiscoverTargets", { discover: true });
    expect(events()).toEqual([{ method: "Target.targetCreated", params: { targetInfo: expect.objectContaining({ targetId: "page-1", type: "page" }) } }]);
  });

  it("names no target but the page, and opens flat sessions on it alone", async () => {
    const { fake, call } = connection();
    expect((await call("Target.attachToTarget", { targetId: "page-2", flatten: true })).error?.code).toBe(-32602);
    expect((await call("Target.attachToTarget", { targetId: "page-1" })).error?.code).toBe(-32602);
    expect((await call("Target.attachToTarget", { targetId: "page-1", flatten: true })).result).toEqual({ sessionId: "agent-session-1" });
    expect((await call("Target.activateTarget", { targetId: "page-2" })).error?.code).toBe(-32602);
    expect(fake.forwarded).toEqual([]);
  });

  it("answers a browser session the agent asks for as the browser, and tells it of the sessions opened through it", async () => {
    const { fake, events, call } = connection();
    // Playwright's newCDPSession: a browser session first, then a session on the page through it
    const browser = (await call("Target.attachToBrowserTarget")).result?.["sessionId"] as string;
    expect(browser).toStartWith("browser-");
    expect((await call("Browser.getVersion", {}, browser)).result).toMatchObject({ product: "HeadlessChrome/140.0.7339.0" });
    expect((await call("Storage.getCookies", {}, browser)).error?.message).toContain("reads no cookie");
    expect((await call("Page.navigate", { url: "https://example.com/" }, browser)).error?.code).toBe(-32601);
    const page = (await call("Target.attachToTarget", { targetId: "page-1", flatten: true }, browser)).result?.["sessionId"] as string;
    expect(events().at(-1)).toMatchObject({ method: "Target.attachedToTarget", params: { sessionId: page }, sessionId: browser });
    expect((await call("DOM.getDocument", {}, page)).result).toEqual({ method: "DOM.getDocument" });
    expect((await call("Target.detachFromTarget", { sessionId: page }, browser)).result).toEqual({});
    expect(events().at(-1)).toEqual({ method: "Target.detachedFromTarget", params: { sessionId: page, targetId: "page-1" }, sessionId: browser });
    // Chrome ending a session tells the browser session it was opened through
    const again = (await call("Target.attachToTarget", { targetId: "page-1", flatten: true }, browser)).result?.["sessionId"] as string;
    fake.event({ method: "Target.detachedFromTarget", params: { sessionId: again, targetId: "page-1" } });
    expect(events().at(-1)).toEqual({ method: "Target.detachedFromTarget", params: { sessionId: again, targetId: "page-1" }, sessionId: browser });
    // ending the browser session ends the sessions opened through it
    const last = (await call("Target.attachToTarget", { targetId: "page-1", flatten: true }, browser)).result?.["sessionId"] as string;
    expect((await call("Target.detachFromTarget", { sessionId: browser })).result).toEqual({});
    expect(fake.detached).toEqual([page, last]);
    expect((await call("Browser.getVersion", {}, browser)).error?.code).toBe(-32001);
    expect(fake.forwarded.map((one) => one.method)).toEqual(["DOM.getDocument"]);
  });

  it("opens no other page and closes none: closing the page ends the agent's session on it alone", async () => {
    const { fake, events, call, attach } = connection();
    expect((await call("Target.createTarget", { url: "about:blank" })).error?.message).toContain("one page");
    expect((await call("Target.createBrowserContext")).error?.message).toContain("one page");
    const session = await attach();
    expect((await call("Target.closeTarget", { targetId: "page-1" })).result).toEqual({ success: true });
    expect(fake.detached).toEqual([session]);
    expect(events().at(-1)).toEqual({ method: "Target.detachedFromTarget", params: { sessionId: session, targetId: "page-1" } });
    expect((await call("Page.enable", {}, session)).error?.code).toBe(-32001);
    const again = (await call("Target.attachToTarget", { targetId: "page-1", flatten: true })).result?.["sessionId"] as string;
    expect((await call("Page.close", {}, again)).result).toEqual({});
    expect(fake.detached).toEqual([session, again]);
    expect(fake.forwarded).toEqual([]);
  });
});

describe("the windows that the page opens", () => {
  const INFO = { targetId: "window-1", type: "page", title: "", url: "about:blank", attached: true, canAccessOpener: true, browserContextId: "context-1", openerId: "page-1", openerFrameId: "frame-1" };
  const settled = async (): Promise<void> => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); };
  const session = (events: Message[], targetId: string) => events.find(({ method, params }) => method === "Target.attachedToTarget" && (params!["targetInfo"] as { targetId: string }).targetId === targetId)?.params?.["sessionId"] as string;

  it("are brought to a tool as they come, and to one that connects later, with who opened them", async () => {
    const { call, events, opens, attach } = connection();
    await call("Target.setDiscoverTargets", { discover: true });
    await attach();
    const { attached } = opens("window-1");
    await settled();
    expect(events().slice(2)).toEqual([
      { method: "Target.targetCreated", params: { targetInfo: INFO } },
      { method: "Target.attachedToTarget", params: { sessionId: attached[0], targetInfo: INFO, waitingForDebugger: true } },
    ]);
    expect((await call("Target.getTargets")).result).toMatchObject({ targetInfos: [{ targetId: "page-1", canAccessOpener: false }, INFO] });
    expect((await call("Target.getTargetInfo", { targetId: "window-1" })).result).toEqual({ targetInfo: INFO });
    expect((await call("Target.attachToTarget", { targetId: "window-1", flatten: true })).result).toEqual({ sessionId: attached[1] });

    const later = connection();
    later.opens("window-1");
    later.opens("window-2");
    expect(later.events()).toEqual([]);
    await later.attach();
    expect(later.events().map(({ params }) => (params!["targetInfo"] as { targetId: string }).targetId)).toEqual(["page-1", "window-1", "window-2"]);
    // both are let go of again
    await later.call("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true });
    expect(later.events().slice(3).map(({ method, params }) => [method, params!["targetId"]])).toEqual(["page-1", "window-1", "window-2"].map((id) => ["Target.detachedFromTarget", id]));
  });

  it("wait for a tool that wants them to, until it has them run or can no more", async () => {
    const auto = (waitForDebuggerOnStart: boolean, autoAttach = true) => ["Target.setAutoAttach", { autoAttach, waitForDebuggerOnStart, flatten: true }] as const;
    const { fake, agent, call, events, opens } = connection(), over: string[] = [];
    const comes = async (targetId: string, tool = { opens, over }) => {
      const window = tool.opens(targetId);
      void window.ready?.then(() => { tool.over.push(targetId); });
      await settled();
      return window;
    };
    const waits = () => events().filter(({ method }) => method === "Target.attachedToTarget").map(({ params }) => params!["waitingForDebugger"]);
    await call(...auto(false));
    expect((await comes("window-1")).ready).toBeUndefined();
    await call(...auto(true));
    // it is asked for the next ones
    expect(over).toEqual([]);
    const second = await comes("window-2");
    for (const id of ["window-3", "window-4", "window-5"]) await comes(id);
    expect([waits(), over]).toEqual([[false, false, true, true, true, true], []]);
    // another window's word is that one's alone, and so is each end
    const on = (targetId: string) => session(events(), targetId);
    await call("Runtime.runIfWaitingForDebugger", {}, on("window-1"));
    await call("Page.enable", {}, on("window-2"));
    expect(over).toEqual([]);
    await call("Runtime.runIfWaitingForDebugger", {}, on("window-2"));
    expect(second.forwarded.map(({ method }) => method)).toEqual(["Page.enable", "Runtime.releaseObjectGroup"]);
    await call("Target.detachFromTarget", { sessionId: on("window-3") });
    fake.event({ method: "Target.detachedFromTarget", params: { sessionId: on("window-4"), targetId: "window-4" } });
    await settled();
    expect(over).toEqual(["window-2", "window-3", "window-4"]);
    await call(...auto(false, false));
    await settled();
    expect(over.at(-1)).toBe("window-5");
    await call(...auto(true));
    await comes("window-6");
    agent.pause();
    await settled();
    expect([over.at(-1), (await comes("window-7")).ready]).toEqual(["window-6", undefined]);

    // one that the tool cannot have, and a tool that goes
    const other = { ...connection(), over: [] as string[] };
    await other.call(...auto(true));
    const lost = other.opens("window-1");
    lost.its.gone = true;
    await lost.ready;
    await comes("window-2", other);
    expect(other.over).toEqual([]);
    other.agent.close();
    await settled();
    expect(other.over).toEqual(["window-2"]);
  });

  it("wait for the tool on the session alone that it was brought: no word of its own reaches Chrome, but for a frame's", async () => {
    const { fake, call, events, opens, attach } = connection(), page = await attach(), over: string[] = [];
    const window = opens("window-1");
    void window.ready!.then(() => { over.push("ready"); });
    await settled();
    const brought = session(events(), "window-1"), other = (await call("Target.attachToTarget", { targetId: "window-1", flatten: true })).result!["sessionId"] as string;
    fake.event({ method: "Target.attachedToTarget", params: { sessionId: "frame-session", targetInfo: { targetId: "frame-2", type: "iframe" }, waitingForDebugger: true }, sessionId: brought });
    for (const on of [page, other, "frame-session"]) expect((await call("Runtime.runIfWaitingForDebugger", {}, on)).error).toBeUndefined();
    await call("Target.detachFromTarget", { sessionId: other });
    await settled();
    expect(over).toEqual([]);
    await call("Runtime.runIfWaitingForDebugger", {}, brought);
    await settled();
    expect(over).toEqual(["ready"]);
    const sent = ({ forwarded }: { forwarded: Forwarded[] }) => forwarded.map(({ method, sessionId }) => [method, sessionId]), nothing = "Runtime.releaseObjectGroup";
    expect([sent(fake), sent(window)]).toEqual([[[nothing, page]], [[nothing, other], ["Runtime.runIfWaitingForDebugger", "frame-session"], [nothing, brought]]]);
    // one that runs by the time that the tool has it does not wait for that any more
    const late = opens("window-2"), { asked, open } = late.holdAttach();
    await asked;
    late.runs();
    open();
    await settled();
    expect(events().filter(({ method, sessionId }) => method === "Target.attachedToTarget" && sessionId === undefined).map(({ params }) => params!["waitingForDebugger"])).toEqual([false, true, false, false]);
  });

  it("stand in front of the page: what is behind takes no input and goes nowhere, but what began there ends", async () => {
    const { fake, call, events, opens, attach, did } = connection(), page = await attach();
    const first = opens("window-1"), second = opens("window-2");
    await settled();
    const press = { type: "mousePressed", x: 1, y: 2, button: "left", clickCount: 1 }, [behind, front] = [session(events(), "window-1"), session(events(), "window-2")];
    for (const [method, params] of [
      ["Input.dispatchMouseEvent", press], ["Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 2 }], ["Input.dispatchMouseEvent", { type: "mouseWheel", x: 1, y: 2, deltaX: 0, deltaY: 9 }],
      ["Input.dispatchKeyEvent", { type: "keyDown", key: "a" }], ["Input.insertText", { text: "a" }], ["Input.imeSetComposition", { text: "a", selectionStart: 1, selectionEnd: 1 }],
      ["Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [] }], ["Page.navigate", { url: "https://example.com/" }], ["Page.reload", {}], ["Page.navigateToHistoryEntry", { entryId: 1 }],
    ] as const) for (const on of [page, behind]) expect([method, (await call(method, params, on)).error?.message]).toEqual([method, "A window that the page opened stands in front of this one. Use that, or close it first."]);
    expect([fake.forwarded, first.forwarded, did]).toEqual([[], [], []]);
    const ends = [["Input.dispatchMouseEvent", { type: "mouseReleased", x: 1, y: 2 }], ["Input.dispatchKeyEvent", { type: "keyUp", key: "a" }], ["Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }], ["Input.setInterceptDrags", { enabled: false }], ["Runtime.evaluate", { expression: "1" }]] as const;
    for (const [method, params] of ends) expect((await call(method, params, page)).error).toBeUndefined();
    expect(fake.forwarded.map(({ method }) => method)).toEqual(ends.map(([method]) => method));
    expect((await call("Input.dispatchMouseEvent", press, front)).error).toBeUndefined();
    expect(second.forwarded).toEqual([{ method: "Input.dispatchMouseEvent", params: press, sessionId: front }]);

    // closed by its session or by its name, and never the page
    expect((await call("Page.close", {}, front)).result).toEqual({});
    expect((await call("Input.dispatchMouseEvent", press, behind)).error).toBeUndefined();
    expect((await call("Target.closeTarget", { targetId: "window-1" })).result).toEqual({ success: true });
    expect((await call("Input.dispatchMouseEvent", press, page)).error).toBeUndefined();
    expect([first.its.closed, second.its.closed, did.map(({ kind }) => kind)]).toEqual([1, 1, ["click", "close-window", "click", "close-window", "click"]]);
    expect((await call("Target.getTargetInfo", { targetId: "window-1" })).error?.message).toBe("No target with given id found");
  });

  it("are gone for the tool as Chrome says so, and one that closes while it is asked for keeps none of the others from it", async () => {
    const { fake, agent, call, events, opens, attach } = connection();
    await call("Target.setDiscoverTargets", { discover: true });
    await attach();
    const { attached } = opens("window-1");
    await settled();
    const ends = [{ method: "Target.detachedFromTarget", params: { sessionId: attached[0]!, targetId: "window-1" } }, { method: "Target.targetDestroyed", params: { targetId: "window-1" } }];
    const before = events().length;
    for (const event of [...ends, { method: "Target.targetDestroyed", params: { targetId: "of-another-control" } }]) fake.event(event);
    expect(events().slice(before)).toEqual(ends);
    // and nothing of it is kept
    expect([...agent["autoAttached"]!.keys()]).toEqual(["page-1"]);

    const later = connection();
    later.opens("window-1").its.gone = true;
    later.opens("window-2");
    expect((await later.call("Target.getTargets")).result).toMatchObject({ targetInfos: [{ targetId: "page-1" }, { targetId: "window-2" }] });
    expect((await later.call("Target.setDiscoverTargets", { discover: true })).result).toEqual({});
    await later.attach();
    expect(later.events().map(({ method, params }) => [method!.slice("Target.".length), (params!["targetInfo"] as { targetId: string }).targetId])).toEqual([["targetCreated", "page-1"], ["targetCreated", "window-2"], ["attachedToTarget", "page-1"], ["attachedToTarget", "window-2"]]);
  });

  it("are the person's as they take the page: what is on its way in one stops, and of one that comes then the tool hears nothing", async () => {
    const { fake, agent, call, events, opens, attach } = connection();
    await call("Target.setDiscoverTargets", { discover: true });
    await attach();
    const window = opens("window-1");
    await settled();
    window.hold("Page.navigate");
    const going = call("Page.navigate", { url: "https://example.com/" }, session(events(), "window-1"));
    agent.pause();
    expect((await going).error?.data).toBe("browser_control_paused");
    expect([window.stops(), fake.stops(), window.detached]).toEqual([1, 0, window.attached]);
    const heard = events().length;
    opens("window-2");
    fake.event({ method: "Target.targetDestroyed", params: { targetId: "window-1" } });
    await settled();
    expect(events().slice(heard)).toEqual([]);
  });
});

describe("what an agent's connection sends on", () => {
  it("refuses cookie reads and file uploads by name, and sends nothing past the list", async () => {
    const { fake, call, attach } = connection();
    const session = await attach();
    for (const method of ["Network.getCookies", "Network.getAllCookies", "Storage.getCookies", "Page.getCookies"]) {
      expect((await call(method, {}, session)).error).toMatchObject({ code: -32000, message: expect.stringContaining("reads no cookie") });
    }
    expect((await call("Storage.getCookies", { browserContextId: "context-1" })).error?.message).toContain("reads no cookie");
    expect((await call("DOM.setFileInputFiles", { files: ["/etc/passwd"], objectId: "1" }, session)).error?.message).toContain("sends no file");
    for (const method of [
      "Fetch.enable", "Fetch.continueRequest", "Network.setRequestInterception", "Network.setCookie", "Network.setCookies", "Network.clearBrowserCookies",
      "Network.clearBrowserCache", "Network.loadNetworkResource", "Storage.clearCookies", "Debugger.enable", "Tracing.start", "IO.read", "Page.setBypassCSP",
      "Security.setIgnoreCertificateErrors", "Page.crash", "Page.setDownloadBehavior", "Page.getResourceContent", "Input.setIgnoreInputEvents", "Browser.getWindowForTarget", "Target.getTargets",
      "Target.createTarget", "Target.exposeDevToolsProtocol", "SystemInfo.getInfo",
    ]) expect((await call(method, {}, session)).error).toEqual({ code: -32601, message: `'${method}' wasn't found` });
    for (const method of ["Browser.grantPermissions", "Browser.getBrowserCommandLine", "Target.sendMessageToTarget", "Target.disposeBrowserContext", "Target.exposeDevToolsProtocol", "Page.navigate", "Runtime.evaluate", "Storage.clearCookies", "Network.setCookies"]) {
      expect((await call(method)).error).toEqual({ code: -32601, message: `'${method}' wasn't found` });
    }
    expect(fake.forwarded).toEqual([]);
  });

  it("refuses a drag that carries files of this PC, and lets a drag of the page's own things through", async () => {
    const { fake, call, attach } = connection();
    const session = await attach();
    const drop = { type: "drop", x: 1, y: 1, data: { items: [], files: ["/home/me/.ssh/id_ed25519"], dragOperationsMask: 1 } };
    expect((await call("Input.dispatchDragEvent", drop, session)).error?.message).toContain("sends no file");
    await call("Input.dispatchDragEvent", { type: "dragEnter", x: 1, y: 1, data: { items: [{ mimeType: "text/plain", data: "hi" }], dragOperationsMask: 1 } }, session);
    expect(fake.forwarded.map((one) => one.method)).toEqual(["Input.dispatchDragEvent"]);
  });

  it("takes the cookies out of the network events it hears, HttpOnly ones and raw header text included", async () => {
    const { fake, events, attach } = connection();
    const session = await attach();
    const before = events().length;
    const cookie = { name: "sid", value: "s3cret", domain: "example.com", httpOnly: true };
    fake.event({ method: "Network.requestWillBeSentExtraInfo", sessionId: session, params: {
      requestId: "1", headers: { Cookie: "sid=s3cret", accept: "*/*" }, associatedCookies: [{ blockedReasons: [], cookie }],
    } });
    fake.event({ method: "Network.responseReceivedExtraInfo", sessionId: session, params: {
      requestId: "1", statusCode: 200, headers: { "Set-Cookie": "sid=s3cret; HttpOnly", "content-type": "text/html" }, headersText: "HTTP/1.1 200\r\nSet-Cookie: sid=s3cret\r\n",
      blockedCookies: [{ blockedReasons: [], cookieLine: "x=s3cret" }], exemptedCookies: [{ cookie, exemptionReason: "None" }],
    } });
    fake.event({ method: "Network.responseReceived", sessionId: session, params: {
      requestId: "1", response: { url: "https://example.com/", status: 200, headers: { "set-cookie": "sid=s3cret" }, requestHeaders: { cookie: "sid=s3cret" }, requestHeadersText: "Cookie: sid=s3cret", headersText: "Set-Cookie: sid=s3cret" },
    } });
    fake.event({ method: "Network.requestWillBeSent", sessionId: session, params: {
      requestId: "2", request: { url: "https://example.com/next", headers: { Cookie: "sid=s3cret", referer: "https://example.com/" } }, redirectResponse: { status: 302, headers: { "Set-Cookie": "sid=s3cret" } },
    } });
    fake.event({ method: "Network.webSocketWillSendHandshakeRequest", sessionId: session, params: { requestId: "3", request: { headers: { Cookie: "sid=s3cret", Upgrade: "websocket" } } } });
    const heard = events().slice(before);
    expect(JSON.stringify(heard)).not.toContain("s3cret");
    expect(heard.map((event) => event.method)).toEqual(["Network.requestWillBeSentExtraInfo", "Network.responseReceivedExtraInfo", "Network.responseReceived", "Network.requestWillBeSent", "Network.webSocketWillSendHandshakeRequest"]);
    expect(heard[0]?.params).toEqual({ requestId: "1", headers: { accept: "*/*" } });
    expect(heard[1]?.params).toEqual({ requestId: "1", statusCode: 200, headers: { "content-type": "text/html" } });
    expect(heard[3]?.params).toEqual({ requestId: "2", request: { url: "https://example.com/next", headers: { referer: "https://example.com/" } }, redirectResponse: { status: 302, headers: {} } });
    // the page's other events are as Chrome sent them
    fake.event({ method: "Runtime.consoleAPICalled", sessionId: session, params: { type: "log", args: [{ type: "string", value: "Cookie: shown by the page" }] } });
    expect(events().at(-1)?.params).toEqual({ type: "log", args: [{ type: "string", value: "Cookie: shown by the page" }] });
  });

  it("answers no session but its own, the server's own included, and no request without an ID", async () => {
    const { fake, sent, agent, call, attach } = connection();
    await attach();
    expect((await call("Page.enable", {}, "session-1")).error).toEqual({ code: -32001, message: "Session with given id not found." });
    agent.handle(JSON.stringify({ method: "Page.enable", sessionId: "agent-session-1" }));
    agent.handle("not json");
    expect(sent.slice(-2).map((message) => message.error?.code)).toEqual([-32600, -32600]);
    expect(fake.forwarded).toEqual([]);
  });

  it("follows the page's frames and workers as sessions of its own, under the same list, and hears no other session", async () => {
    const { fake, events, call, attach } = connection();
    const session = await attach();
    await call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: false }, session);
    expect(fake.forwarded.at(-1)).toEqual({ method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId: session });
    const before = events().length;
    fake.event({ method: "Target.attachedToTarget", params: { sessionId: "frame-1", targetInfo: { targetId: "F2", type: "iframe" }, waitingForDebugger: true }, sessionId: session });
    // the server's own session draws the panel's frames: none of its events reach the agent
    fake.event({ method: "Page.screencastFrame", params: { data: "", sessionId: 1 }, sessionId: "session-1" });
    fake.event({ method: "Target.targetCreated", params: { targetInfo: { targetId: "popup", type: "page" } } });
    fake.event({ method: "Target.receivedMessageFromTarget", params: { message: "{}" }, sessionId: session });
    fake.event({ method: "Runtime.consoleAPICalled", params: { type: "log" }, sessionId: "frame-1" });
    expect(events().slice(before)).toEqual([
      { method: "Target.attachedToTarget", params: { sessionId: "frame-1", targetInfo: { targetId: "F2", type: "iframe" }, waitingForDebugger: true }, sessionId: session },
      { method: "Runtime.consoleAPICalled", params: { type: "log" }, sessionId: "frame-1" },
    ]);
    expect((await call("Runtime.runIfWaitingForDebugger", {}, "frame-1")).result).toEqual({ method: "Runtime.runIfWaitingForDebugger" });
    expect((await call("DOM.setFileInputFiles", { files: ["/etc/passwd"] }, "frame-1")).error?.message).toContain("sends no file");
    fake.event({ method: "Target.detachedFromTarget", params: { sessionId: "frame-1" }, sessionId: session });
    expect((await call("Runtime.enable", {}, "frame-1")).error?.code).toBe(-32001);
  });

  it("hears each answer in its place among the page's events, as a client of Chrome's own would", async () => {
    const { fake, sent, call, attach } = connection();
    const session = await attach();
    fake.hold("Page.navigate");
    const answered = call("Page.navigate", { url: "https://example.com/" }, session);
    fake.event({ method: "Page.frameStartedLoading", params: { frameId: "F1" }, sessionId: session });
    fake.answer("Page.navigate", { result: { frameId: "F1", loaderId: "L1" } });
    fake.event({ method: "Page.frameNavigated", params: { frame: { id: "F1" } }, sessionId: session });
    const reply = await answered;
    expect(reply).toEqual({ id: reply.id!, sessionId: session, result: { frameId: "F1", loaderId: "L1" } });
    const index = sent.indexOf(reply);
    expect([sent[index - 1]?.method, sent[index + 1]?.method]).toEqual(["Page.frameStartedLoading", "Page.frameNavigated"]);
    fake.hold("Runtime.evaluate");
    const failed = call("Runtime.evaluate", { expression: "x" }, session);
    fake.answer("Runtime.evaluate", { error: { code: -32000, message: "Cannot find context with specified id" } });
    expect((await failed).error).toEqual({ code: -32000, message: "Cannot find context with specified id" });
  });

  it("opens web pages alone", async () => {
    const { fake, call, attach } = connection();
    const session = await attach();
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "https://user:pass@example.com/"]) {
      expect((await call("Page.navigate", { url }, session)).error).toMatchObject({ code: -32000, data: "browser_not_web" });
    }
    expect(fake.forwarded).toEqual([]);
    await call("Page.navigate", { url: "https://example.com/" }, session);
    expect(fake.forwarded.map((one) => one.method)).toEqual(["Page.navigate"]);
  });
});

describe("the person comes first", () => {
  const REFUSED = { error: { code: -32000, data: "browser_control_paused", message: expect.stringMatching(/^browser_control_paused: /) } };
  // a script is answered as one that threw the refusal: a tool says it as the script's error, and does not try again
  const THROWN = { result: { result: { subtype: "error" }, exceptionDetails: { exception: { className: "Error", description: expect.stringMatching(/^Error: browser_control_paused: /) } } } };

  it("once they took the page, refuses every command, reads too, naming browser_control_paused, and sends none of them on", async () => {
    const { fake, agent, closes, call, attach } = connection();
    const session = await attach();
    agent.pause();
    const commands = [
      "Input.dispatchMouseEvent", "Page.navigate", "Page.handleJavaScriptDialog", "Page.addScriptToEvaluateOnNewDocument", "Page.enable",
      "Page.captureScreenshot", "DOM.getDocument", "Accessibility.getFullAXTree", "Runtime.getProperties", "Network.getResponseBody",
    ];
    for (const method of commands) expect(await call(method, {}, session)).toMatchObject(REFUSED);
    for (const method of ["Runtime.evaluate", "Runtime.callFunctionOn"]) expect(await call(method, {}, session)).toMatchObject(THROWN);
    // the browser's own commands too, which this connection answers itself: some of them say where the page is
    for (const method of ["Browser.getVersion", "Target.getTargets", "Target.attachToTarget"]) expect(await call(method)).toMatchObject(REFUSED);
    expect(fake.forwarded).toEqual([]);
    // it stays open, as a closed connection tells a tool no reason
    expect(closes).toEqual([]);
  });

  it("refuses at once what was under way as they took it, and tells nothing that comes of it", async () => {
    const { fake, agent, sent, call, attach } = connection();
    const session = await attach();
    fake.hold("Runtime.evaluate");
    fake.hold("Page.captureScreenshot");
    const script = call("Runtime.evaluate", { expression: "document.body.innerText" }, session);
    const picture = call("Page.captureScreenshot", {}, session);
    const targets = call("Target.getTargets");
    agent.pause();
    expect(await script).toMatchObject(THROWN);
    expect(await picture).toMatchObject(REFUSED);
    expect(await targets).toMatchObject(REFUSED);
    expect(fake.cancelled).toEqual(["Runtime.evaluate", "Page.captureScreenshot"]);
    // each command is answered once, though the page's address came for the last one after that, as it has by the time
    // another tool that asks for it now is told it
    await connection().call("Target.getTargets");
    const answered = sent.flatMap(({ id }) => id ?? []);
    expect(answered).toEqual([...new Set(answered)]);
  });

  it("stops a page the tool still waited for as they took the one they are on, and leaves alone one that has come", async () => {
    const waiting = connection();
    const session = await waiting.attach();
    waiting.fake.hold("Page.navigate");
    const going = waiting.call("Page.navigate", { url: "https://example.com/slow" }, session);
    waiting.agent.pause();
    expect(await going).toMatchObject(REFUSED);
    expect(waiting.fake.stops()).toBe(1);

    const come = connection();
    await come.call("Page.navigate", { url: "https://example.com/" }, await come.attach());
    come.agent.pause();
    expect(come.fake.stops()).toBe(0);
  });

  it("tells the tool that a page on its way failed as they took the one they are on: Playwright begins no action before it has come", async () => {
    const { fake, agent, events, attach } = connection();
    const session = await attach();
    const network = (event: string, requestId: string, type: string): void =>
      fake.event({ method: `Network.${event}`, params: { requestId, type, timestamp: 12.5 }, sessionId: session });
    network("requestWillBeSent", "come", "Document");
    network("loadingFinished", "come", "Document");
    network("requestWillBeSent", "failed", "Document");
    network("loadingFailed", "failed", "Document");
    network("requestWillBeSent", "image", "Image");
    network("requestWillBeSent", "coming", "Document");
    const before = events().length;
    agent.pause();
    expect(events().slice(before)).toEqual([
      { method: "Network.loadingFailed", params: { requestId: "coming", timestamp: 12.5, type: "Document", errorText: "net::ERR_ABORTED", canceled: true }, sessionId: session },
    ]);
  });

  it("ends the tool's sessions as they take the page, and tells no event of it after", async () => {
    const { fake, agent, events, call, attach } = connection();
    const session = await attach();
    const before = events().length;
    // the page is announced to a tool that discovers it once Chrome has said what it is, as it has by the time another
    // tool that asks after this one hears of it
    const discover = { discover: true };
    const discovering = call("Target.setDiscoverTargets", discover);
    agent.pause();
    await discovering;
    fake.event({ method: "Network.requestWillBeSent", params: { request: { url: "https://example.com/?code=123456" } }, sessionId: session });
    await connection().call("Target.setDiscoverTargets", discover);
    expect(events()).toHaveLength(before);
    expect(fake.detached).toEqual([session]);
    expect(fake.listening()).toBe(0);
  });

  it("keeps no session that was being opened as they took the page", async () => {
    const { fake, agent, events, call } = connection();
    const { asked, open } = fake.holdAttach();
    const attaching = call("Target.attachToTarget", { targetId: "page-1", flatten: true });
    await asked;
    agent.pause();
    expect(await attaching).toMatchObject(REFUSED);
    open();
    for (let tries = 0; tries < 100 && fake.detached.length === 0; tries++) await Bun.sleep(5);
    expect(fake.attached).toEqual(["agent-session-1"]);
    expect(fake.detached).toEqual(["agent-session-1"]);
    expect(events()).toEqual([]);
  });

  it("tells the panel what the agent did, never the text it typed", async () => {
    const { did, call, attach } = connection();
    const session = await attach();
    await call("Page.navigate", { url: "https://example.com/" }, session);
    await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }, session);
    await call("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, session);
    await call("Input.insertText", { text: "secret" }, session);
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "s", text: "s" }, session);
    await call("Input.dispatchKeyEvent", { type: "keyUp", key: "s" }, session);
    await call("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", text: "\r" }, session);
    await call("Input.dispatchMouseEvent", { type: "mouseWheel", x: 1, y: 1, deltaX: 0, deltaY: 100 }, session);
    await call("Page.captureScreenshot", {}, session);
    expect(did).toEqual([
      { kind: "navigate", target: "https://example.com/" }, { kind: "click" }, { kind: "type", chars: 6 }, { kind: "type", chars: 1 },
      { kind: "press", target: "Enter" }, { kind: "scroll" },
    ]);
  });
});

describe("ending", () => {
  it("ends its sessions on the page as it closes, and says nothing after", async () => {
    const { fake, sent, agent, attach } = connection();
    const session = await attach();
    expect(fake.listening()).toBe(1);
    agent.close();
    expect(fake.detached).toEqual([session]);
    expect(fake.listening()).toBe(0);
    const told = sent.length;
    fake.event({ method: "Page.loadEventFired", params: {}, sessionId: session });
    // a closed connection starts nothing: the command is dropped before any answer could be looked for
    agent.handle(JSON.stringify({ id: 99, method: "Browser.getVersion" }));
    expect(sent.length).toBe(told);
  });

  it("ends the connection, not the page, when the tool closes the browser", async () => {
    const { fake, closes, call } = connection();
    expect((await call("Browser.close")).result).toEqual({});
    // the connection closes once the answer went
    for (let tries = 0; tries < 100 && closes.length === 0; tries++) await Bun.sleep(5);
    expect(closes).toEqual(["Browser.close"]);
    expect(fake.forwarded).toEqual([]);
  });

  it("says so when Chrome ends the agent's session on the page, and stays deaf to the server's", async () => {
    const { events, call, attach, fake } = connection();
    const session = await attach();
    const before = events().length;
    fake.event({ method: "Target.detachedFromTarget", params: { sessionId: "session-1", targetId: "page-1" } });
    fake.event({ method: "Target.detachedFromTarget", params: { sessionId: session, targetId: "page-1" } });
    expect(events().slice(before)).toEqual([{ method: "Target.detachedFromTarget", params: { sessionId: session, targetId: "page-1" } }]);
    expect((await call("Page.enable", {}, session)).error?.code).toBe(-32001);
  });
});

describe("review round 1", () => {
  it("leaves the page its 1280x800 view: another size is refused, the same goes through", async () => {
    const { fake, call, attach } = connection();
    const session = await attach();
    for (const params of [{ width: 800, height: 600, deviceScaleFactor: 1, mobile: false }, { width: 1280, height: 600, deviceScaleFactor: 1, mobile: false }, { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, scale: 2 }]) {
      expect((await call("Emulation.setDeviceMetricsOverride", params, session)).error?.message).toContain("1280x800");
    }
    expect(fake.forwarded).toEqual([]);
    await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false }, session);
    await call("Emulation.setDeviceMetricsOverride", { width: 0, height: 0, deviceScaleFactor: 0, mobile: false }, session);
    expect(fake.forwarded.map((one) => one.method)).toEqual(["Emulation.setDeviceMetricsOverride", "Emulation.setDeviceMetricsOverride"]);
  });

  it("lets a tool end a frame's or worker's session through the page session it came under, as Playwright ends a service worker's", async () => {
    const { fake, events, call, attach } = connection();
    const session = await attach();
    fake.event({ method: "Target.attachedToTarget", params: { sessionId: "worker-1", targetInfo: { targetId: "SW", type: "service_worker" }, waitingForDebugger: true }, sessionId: session });
    expect((await call("Target.detachFromTarget", { sessionId: "worker-1" }, session)).result).toEqual({ method: "Target.detachFromTarget" });
    expect(fake.forwarded.at(-1)).toEqual({ method: "Target.detachFromTarget", params: { sessionId: "worker-1" }, sessionId: session });
    expect((await call("Runtime.enable", {}, "worker-1")).error?.code).toBe(-32001);
    fake.event({ method: "Target.detachedFromTarget", params: { sessionId: "worker-1" }, sessionId: session });
    expect(events().at(-1)).toEqual({ method: "Target.detachedFromTarget", params: { sessionId: "worker-1" }, sessionId: session });
    // only a session under this one: never the page session itself or the server's
    for (const id of [session, "session-1"]) expect((await call("Target.detachFromTarget", { sessionId: id }, session)).error?.code).toBe(-32602);
    expect(fake.forwarded.filter((one) => one.method === "Target.detachFromTarget")).toHaveLength(1);
  });

  it("attaches the page again after an auto-attach that failed, and lets go of it when auto-attach is turned off", async () => {
    const { fake, events, call } = connection();
    const auto = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
    fake.failAttach();
    expect((await call("Target.setAutoAttach", auto)).error).toBeDefined();
    expect((await call("Target.setAutoAttach", auto)).result).toEqual({});
    expect(events().filter((event) => event.method === "Target.attachedToTarget").map((event) => event.params?.["sessionId"])).toEqual(["agent-session-1"]);
    await call("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true });
    expect(fake.detached).toEqual(["agent-session-1"]);
    expect(events().at(-1)).toEqual({ method: "Target.detachedFromTarget", params: { sessionId: "agent-session-1", targetId: "page-1" } });
    await call("Target.setAutoAttach", auto);
    expect(fake.attached).toEqual(["agent-session-1", "agent-session-2"]);
    // two at once open one session
    const twice = connection();
    await Promise.all([twice.call("Target.setAutoAttach", auto), twice.call("Target.setAutoAttach", auto)]);
    expect(twice.fake.attached).toEqual(["agent-session-1"]);
  });

  it("drops a session on the page whose browser session ended while it was being opened", async () => {
    const { fake, call } = connection();
    const browser = (await call("Target.attachToBrowserTarget")).result?.["sessionId"] as string;
    const { open } = fake.holdAttach();
    const opening = call("Target.attachToTarget", { targetId: "page-1", flatten: true }, browser);
    expect((await call("Target.detachFromTarget", { sessionId: browser })).result).toEqual({});
    open();
    expect((await opening).error?.code).toBe(-32001);
    expect(fake.detached).toEqual(["agent-session-1"]);
    expect((await call("Page.enable", {}, "agent-session-1")).error?.code).toBe(-32001);
  });

  it("answers Page.close before it says the session ended, as Chrome does: a tool drops a session's calls once it hears it ended", async () => {
    const { sent, call, attach } = connection();
    const session = await attach();
    const reply = await call("Page.close", {}, session);
    const detached = sent.findIndex((message) => message.method === "Target.detachedFromTarget");
    expect(detached).toBeGreaterThan(sent.indexOf(reply));
    expect((await call("Page.enable", {}, session)).error?.code).toBe(-32001);
  });

  it("reads a PDF's stream through IO for the handle its own printToPDF got, and no other", async () => {
    const { fake, call, attach } = connection();
    const session = await attach();
    expect((await call("IO.read", { handle: "42" }, session)).error?.code).toBe(-32601);
    fake.hold("Page.printToPDF");
    const printing = call("Page.printToPDF", { transferMode: "ReturnAsStream" }, session);
    fake.answer("Page.printToPDF", { result: { data: "", stream: "7" } });
    expect((await printing).result).toEqual({ data: "", stream: "7" });
    expect((await call("IO.read", { handle: "7" }, session)).result).toEqual({ method: "IO.read" });
    expect((await call("IO.read", { handle: "8" }, session)).error?.code).toBe(-32601);
    expect((await call("IO.close", { handle: "7" }, session)).result).toEqual({ method: "IO.close" });
    expect((await call("IO.read", { handle: "7" }, session)).error?.code).toBe(-32601);
    expect(fake.forwarded.map((one) => one.method)).toEqual(["Page.printToPDF", "IO.read", "IO.close"]);
  });

  it("cancels its calls still waiting on Chrome when it closes", async () => {
    const { fake, agent, attach } = connection();
    const session = await attach();
    fake.hold("Runtime.awaitPromise");
    agent.handle(JSON.stringify({ id: 50, method: "Runtime.awaitPromise", params: { promiseObjectId: "1" }, sessionId: session }));
    agent.close();
    expect(fake.cancelled).toEqual(["Runtime.awaitPromise"]);
  });

  it("tells the panel only what Chrome did: input it refused and a navigation that failed are not shown", async () => {
    const { fake, did, call, attach } = connection();
    const session = await attach();
    fake.hold("Input.dispatchMouseEvent");
    const pressing = call("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, session);
    expect(did).toEqual([]);
    fake.answer("Input.dispatchMouseEvent", { error: { code: -32000, message: "Target closed" } });
    await pressing;
    fake.hold("Page.navigate");
    const opening = call("Page.navigate", { url: "https://nowhere.invalid/" }, session);
    fake.answer("Page.navigate", { result: { frameId: "F1", errorText: "net::ERR_NAME_NOT_RESOLVED" } });
    await opening;
    expect(did).toEqual([]);
    await call("Page.navigate", { url: "https://example.com/" }, session);
    expect(did).toEqual([{ kind: "navigate", target: "https://example.com/" }]);
  });

  it("lets a discovery turned off while an earlier one waited stay off, and announces the page once for one that stands", async () => {
    const { events, call } = connection();
    await Promise.all([call("Target.setDiscoverTargets", { discover: true }), call("Target.setDiscoverTargets", { discover: false })]);
    expect(events().filter((event) => event.method === "Target.targetCreated")).toEqual([]);
    await call("Target.setDiscoverTargets", { discover: true });
    expect(events().filter((event) => event.method === "Target.targetCreated")).toHaveLength(1);
  });
});
