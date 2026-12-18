import { describe, expect, it } from "bun:test";
import type { BrowserRefusal } from "../../../../packages/protocol/browser-panel.ts";
import { AgentCdp } from "./agent-cdp.ts";
import { fakeWire } from "./page-wire.test-helpers.ts";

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
  const gate = { refusal: null as BrowserRefusal | null };
  const agent = new AgentCdp(fake.wire, {
    refusal: () => gate.refusal,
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
  return { fake, agent, sent, closes, did, gate, call, attach, events };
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
    for (const [method, params] of page) expect(await call(method, params ?? {}, "agent-session-1")).toMatchObject({ result: { method }, sessionId: "agent-session-1" });
    expect(fake.forwarded.map((one) => one.method)).toEqual(page.map(([method]) => method));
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
  it("refuses what acts on the page while the person holds it, naming browser_control_paused, and still answers reads", async () => {
    const { fake, gate, call, attach } = connection();
    const session = await attach();
    gate.refusal = "browser_control_paused";
    const acts: [string, Record<string, unknown>][] = [
      ["Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }], ["Input.dispatchKeyEvent", { type: "keyDown", key: "a" }], ["Input.insertText", { text: "hi" }],
      ["Page.navigate", { url: "https://example.com/" }], ["Page.reload", {}], ["DOM.setOuterHTML", { nodeId: 1, outerHTML: "<p>" }],
      ["DOM.scrollIntoViewIfNeeded", { nodeId: 1 }], ["Page.handleJavaScriptDialog", { accept: true }],
    ];
    for (const [method, params] of acts) {
      const { error } = await call(method, params, session);
      expect(error).toMatchObject({ code: -32000, data: "browser_control_paused" });
      expect(error?.message).toStartWith("browser_control_paused: ");
    }
    // a script is answered as one that threw the refusal: a tool says it as the script's error, and does not try again
    for (const [method, params] of [["Runtime.evaluate", { expression: "1" }], ["Runtime.callFunctionOn", { functionDeclaration: "() => 1", objectId: "1" }]] as const) {
      const { result, error } = await call(method, params, session);
      expect(error).toBeUndefined();
      expect(result).toMatchObject({
        result: { subtype: "error" },
        exceptionDetails: { exception: { className: "Error", description: expect.stringMatching(/^Error: browser_control_paused: /) } },
      });
    }
    expect(fake.forwarded).toEqual([]);
    const reads = ["Page.captureScreenshot", "DOM.getDocument", "Accessibility.getFullAXTree", "Page.getLayoutMetrics", "Runtime.getProperties", "Network.getResponseBody", "Page.enable"];
    for (const method of reads) expect((await call(method, {}, session)).result).toEqual({ method });
    gate.refusal = null;
    expect((await call("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, session)).result).toEqual({ method: "Input.dispatchMouseEvent" });
    expect(fake.forwarded.map((one) => one.method)).toEqual([...reads, "Input.dispatchMouseEvent"]);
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
  it("keeps the page's 1280x800 view, which the panel draws and takes the person's input at: another size is refused, the same goes through", async () => {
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
    const release = fake.holdAttach();
    const opening = call("Target.attachToTarget", { targetId: "page-1", flatten: true }, browser);
    expect((await call("Target.detachFromTarget", { sessionId: browser })).result).toEqual({});
    release();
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

  it("registers no script for the page while the person holds it, which would run on their own navigation or at once; an empty one, as Playwright marks its world with, still goes", async () => {
    const { fake, gate, call, attach } = connection();
    const session = await attach();
    gate.refusal = "browser_control_paused";
    for (const params of [{ source: "document.body.remove()" }, { source: "document.body.remove()", runImmediately: true }]) {
      expect((await call("Page.addScriptToEvaluateOnNewDocument", params, session)).error?.data).toBe("browser_control_paused");
    }
    await call("Page.addScriptToEvaluateOnNewDocument", { source: "", worldName: "__playwright_utility_world__" }, session);
    gate.refusal = null;
    await call("Page.addScriptToEvaluateOnNewDocument", { source: "window.seen = 1" }, session);
    expect(fake.forwarded.map((one) => one.params["source"])).toEqual(["", "window.seen = 1"]);
  });

  it("lets a discovery turned off while an earlier one waited stay off, and announces the page once for one that stands", async () => {
    const { events, call } = connection();
    await Promise.all([call("Target.setDiscoverTargets", { discover: true }), call("Target.setDiscoverTargets", { discover: false })]);
    expect(events().filter((event) => event.method === "Target.targetCreated")).toEqual([]);
    await call("Target.setDiscoverTargets", { discover: true });
    expect(events().filter((event) => event.method === "Target.targetCreated")).toHaveLength(1);
  });
});
