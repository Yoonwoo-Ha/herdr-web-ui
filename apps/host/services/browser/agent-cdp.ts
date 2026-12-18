/**
 * An agent's own Chrome DevTools Protocol connection to the one page its control drives (browser-control.ts), for the
 * tools that drive a browser by it: Playwright's `chromium.connectOverCDP`, chrome-devtools-mcp's `--wsEndpoint`. The
 * connection sees one browser that holds one page, the control's. `Browser.getVersion` and the `Target` domain are
 * answered here; the page's own commands go to sessions of the agent's own on it (headless-page.ts PageWire), apart
 * from the session the server draws the panel's frames on, so neither hears the other's events. A session the agent
 * opens under its own (a frame or a worker of the page, by `Target.setAutoAttach`) is the agent's too, and so is a
 * browser session it asks for (`Target.attachToBrowserTarget`, as Playwright's `newCDPSession` does), which is
 * answered as the browser is.
 *
 * What goes to the page is a list (PAGE_METHODS): what Playwright and Puppeteer send to drive a page, read it and
 * follow its network, its console and its frames. Left out:
 * - cookie reads and file uploads, refused by name (REFUSED): the agent profile's sign-ins stay in the browser, and no
 *   file of this PC goes to a site through the agent's connection. For the same reasons a network event reaches the
 *   agent without the cookies its request sent or its response set (scrubbed), and a drag that carries files is
 *   refused;
 * - what reaches past the page: `Browser.*` but `getVersion`, the `Target` domain's own commands, `Fetch` and the
 *   other interceptions (a request held back is held for the person too), cookie writes, `Storage`, `IO` but the PDF
 *   streams this connection's own `Page.printToPDF` was given, `Tracing` (the whole browser's), `Debugger` (a page
 *   paused for good), `Security` and CSP bypass;
 * - a view of another size (`Emulation.setDeviceMetricsOverride`): the panel draws the page, and maps the person's
 *   clicks, at CONTROL_VIEWPORT.
 *
 * The person comes first, as with the actions of browser-control.ts: while they hold the page, a command that acts on
 * it (ACTS: input, a navigation, a script, a DOM write, a scroll, a dialog), or registers a script for it, is answered
 * with an error that names `browser_control_paused`, checked right before it is sent. A script (`Runtime.evaluate`, `Runtime.callFunctionOn`)
 * is answered as one that threw that error instead: Playwright words any other failure of a script as a navigation and
 * tries its action again until it times out, where a thrown error stops the action at once with the code in its
 * message. Reads, and the settings a tool makes as it connects, still answer.
 */
import { randomUUID } from "node:crypto";
import {
  CONTROL_VIEWPORT, NAMED_KEYS, controlUrl, type ControlAction,
} from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_REFUSALS, type BrowserRefusal } from "../../../../packages/protocol/browser-panel.ts";
import type { CdpEvent, CdpReply, PageWire } from "./headless-page.ts";

/** Commands that act on the page: refused while the person holds it. */
const ACTS: ReadonlySet<string> = new Set([
  "DOM.focus", "DOM.removeAttribute", "DOM.removeNode", "DOM.scrollIntoViewIfNeeded", "DOM.setAttributeValue", "DOM.setAttributesAsText",
  "DOM.setNodeValue", "DOM.setOuterHTML",
  "Input.dispatchDragEvent", "Input.dispatchKeyEvent", "Input.dispatchMouseEvent", "Input.dispatchTouchEvent", "Input.imeSetComposition",
  "Input.insertText", "Input.setInterceptDrags", "Input.synthesizePinchGesture", "Input.synthesizeScrollGesture", "Input.synthesizeTapGesture",
  "Page.bringToFront", "Page.handleJavaScriptDialog", "Page.navigate", "Page.navigateToHistoryEntry", "Page.reload", "Page.resetNavigationHistory",
  "Page.setWebLifecycleState", "Page.stopLoading",
  "Runtime.callFunctionOn", "Runtime.evaluate",
]);

/** Commands sent on to the page, or to a frame or worker of it: ACTS, and these, which read it or set how it is shown. */
export const PAGE_METHODS: ReadonlySet<string> = new Set([
  ...ACTS,
  "Accessibility.disable", "Accessibility.enable", "Accessibility.getAXNodeAndAncestors", "Accessibility.getChildAXNodes", "Accessibility.getFullAXTree",
  "Accessibility.getPartialAXTree", "Accessibility.getRootAXNode", "Accessibility.queryAXTree",
  "CSS.disable", "CSS.enable", "CSS.getComputedStyleForNode", "CSS.getInlineStylesForNode", "CSS.getMatchedStylesForNode", "CSS.getStyleSheetText",
  "Console.disable", "Console.enable",
  "DOM.describeNode", "DOM.disable", "DOM.discardSearchResults", "DOM.enable", "DOM.getAttributes", "DOM.getBoxModel", "DOM.getContentQuads",
  "DOM.getDocument", "DOM.getFrameOwner", "DOM.getNodeForLocation", "DOM.getOuterHTML", "DOM.getSearchResults", "DOM.performSearch",
  "DOM.pushNodesByBackendIdsToFrontend", "DOM.querySelector", "DOM.querySelectorAll", "DOM.requestChildNodes", "DOM.requestNode", "DOM.resolveNode",
  "DOMDebugger.getEventListeners", "DOMSnapshot.captureSnapshot", "DOMSnapshot.disable", "DOMSnapshot.enable",
  "Emulation.clearDeviceMetricsOverride", "Emulation.clearGeolocationOverride", "Emulation.clearIdleOverride", "Emulation.setAutoDarkModeOverride",
  "Emulation.setCPUThrottlingRate", "Emulation.setDefaultBackgroundColorOverride", "Emulation.setDeviceMetricsOverride", "Emulation.setEmulatedMedia",
  "Emulation.setEmulatedVisionDeficiency", "Emulation.setFocusEmulationEnabled", "Emulation.setGeolocationOverride", "Emulation.setIdleOverride",
  "Emulation.setLocaleOverride", "Emulation.setScrollbarsHidden", "Emulation.setTimezoneOverride", "Emulation.setTouchEmulationEnabled",
  "Emulation.setUserAgentOverride",
  "Inspector.disable", "Inspector.enable",
  "Log.clear", "Log.disable", "Log.enable", "Log.startViolationsReport", "Log.stopViolationsReport",
  "Network.disable", "Network.emulateNetworkConditions", "Network.enable", "Network.getRequestPostData", "Network.getResponseBody",
  "Network.setBlockedURLs", "Network.setBypassServiceWorker", "Network.setCacheDisabled", "Network.setExtraHTTPHeaders", "Network.setUserAgentOverride",
  "Page.addScriptToEvaluateOnNewDocument", "Page.captureScreenshot", "Page.captureSnapshot", "Page.createIsolatedWorld", "Page.disable", "Page.enable",
  "Page.getAppManifest", "Page.getFrameTree", "Page.getLayoutMetrics", "Page.getNavigationHistory", "Page.getResourceTree",
  "Page.printToPDF", "Page.removeScriptToEvaluateOnNewDocument", "Page.screencastFrameAck", "Page.setFontFamilies", "Page.setFontSizes",
  "Page.setInterceptFileChooserDialog", "Page.setLifecycleEventsEnabled", "Page.startScreencast", "Page.stopScreencast",
  "Performance.disable", "Performance.enable", "Performance.getMetrics",
  "Runtime.addBinding", "Runtime.awaitPromise", "Runtime.disable", "Runtime.discardConsoleEntries", "Runtime.enable", "Runtime.getExceptionDetails",
  "Runtime.getHeapUsage", "Runtime.getProperties", "Runtime.globalLexicalScopeNames", "Runtime.queryObjects", "Runtime.releaseObject",
  "Runtime.releaseObjectGroup", "Runtime.removeBinding", "Runtime.runIfWaitingForDebugger",
  // only ever flat (route): the page's frames and workers come as sessions of their own, under this list too
  "Target.setAutoAttach",
]);

const COOKIES = "An agent's connection reads no cookie: the agent profile's sign-ins stay in the browser.";
const UPLOADS = "An agent's connection sends no file of this PC to a page.";
/** Commands refused by name, with why, rather than as unknown. */
const REFUSED: ReadonlyMap<string, string> = new Map([
  ["Network.getAllCookies", COOKIES], ["Network.getCookies", COOKIES], ["Page.getCookies", COOKIES], ["Storage.getCookies", COOKIES],
  ["DOM.setFileInputFiles", UPLOADS],
]);

/** What `Target.getTargetInfo` without a target answers: the browser, as Chrome names itself. */
const BROWSER_TARGET = { targetId: "browser", type: "browser", title: "", url: "", attached: true, canAccessOpener: false };

/** A command refused here, with the code and words a DevTools Protocol client expects. */
export class CdpRefused extends Error {
  constructor(readonly code: number, message: string, readonly data?: string) {
    super(message);
  }
}

const notFound = (method: string): CdpRefused => new CdpRefused(-32601, `'${method}' wasn't found`);
/** A refusal of the control, its code first: the tool's error says it as `Protocol error (Input.dispatchMouseEvent): browser_control_paused: …`. */
const controlRefused = (code: BrowserRefusal): CdpRefused => new CdpRefused(-32000, `${code}: ${BROWSER_REFUSALS[code].message}`, code);
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

const COOKIE_HEADERS = new Set(["cookie", "set-cookie"]);
const withoutCookies = (headers: unknown): unknown => {
  const given = record(headers);
  return given === null ? headers : Object.fromEntries(Object.entries(given).filter(([name]) => !COOKIE_HEADERS.has(name.toLowerCase())));
};
/** A request or a response of a network event without its cookie headers, and without the raw text that repeats them. */
function scrubbedPart(part: Record<string, unknown>): Record<string, unknown> {
  const { headersText: _headersText, requestHeadersText: _requestHeadersText, ...kept } = part;
  return {
    ...kept,
    ...("headers" in kept ? { headers: withoutCookies(kept["headers"]) } : {}),
    ...("requestHeaders" in kept ? { requestHeaders: withoutCookies(kept["requestHeaders"]) } : {}),
  };
}
/**
 * A network event without the cookies a request sent or a response set, which the ExtraInfo events and the raw
 * headers carry, HttpOnly ones included: the agent's connection reads cookies no more this way than by
 * `Network.getCookies`. The page's own script still reads what `document.cookie` shows it.
 */
function scrubbed(method: string, params: Record<string, unknown>): Record<string, unknown> {
  if (!method.startsWith("Network.")) return params;
  const { associatedCookies: _associated, blockedCookies: _blocked, exemptedCookies: _exempted, ...kept } = scrubbedPart(params);
  for (const key of ["request", "response", "redirectResponse"]) {
    const part = record(kept[key]);
    if (part !== null) kept[key] = scrubbedPart(part);
  }
  return kept;
}

const VIEW = `The page keeps its ${CONTROL_VIEWPORT.width}x${CONTROL_VIEWPORT.height} view: the person's panel draws it, and takes their clicks, at that size.`;
/**
 * Whether a device metrics override keeps the page's CSS view as the panel draws it: the same size (0 leaves the
 * window's, which is that size), no page scale and no clip. Its pixel density and `mobile` change no coordinate.
 */
const sameView = ({ width, height, scale, viewport }: Record<string, unknown>): boolean =>
  (width === 0 || width === CONTROL_VIEWPORT.width) && (height === 0 || height === CONTROL_VIEWPORT.height) && (scale === undefined || scale === 1) && viewport === undefined;

/** Whether Chrome did what it was asked: no error, and for a navigation no error text either. */
const done = (method: string, answer: CdpReply): boolean => {
  if ("error" in answer) return false;
  const failed = answer.result["errorText"];
  return method !== "Page.navigate" || typeof failed !== "string" || failed === "";
};

/** Whether a drag carries files of this PC, as `Input.dispatchDragEvent` may (a drop of them is an upload). */
const dragsFiles = (params: Record<string, unknown>): boolean => {
  const files = record(params["data"])?.["files"];
  return Array.isArray(files) && files.length > 0;
};

/** What the control tells the connection, and is told by it (browser-control.ts). */
export interface AgentGate {
  /** why the agent may not act on the page now (`browser_control_paused`, `browser_control_ended`), or null when it may */
  refusal(): BrowserRefusal | null;
  /** what the agent did, as the panel says it (ControlAction) */
  did(kind: ControlAction["kind"], extra?: { target?: string; chars?: number }): void;
}

/** The connection's socket. */
export interface CdpSocket {
  send(text: string): void;
  /** ends the connection: the page, the panel and the control stay */
  close(reason: string): void;
}

const SCRIPTS: ReadonlySet<string> = new Set(["Runtime.callFunctionOn", "Runtime.evaluate"]);
/** A script refused, answered as a script that threw the refusal (the file's comment says why). */
function thrown(code: BrowserRefusal): Record<string, unknown> {
  const exception = { type: "object", subtype: "error", className: "Error", description: `Error: ${code}: ${BROWSER_REFUSALS[code].message}` };
  return { result: exception, exceptionDetails: { exceptionId: 0, text: "Uncaught", lineNumber: 0, columnNumber: 0, exception } };
}

/** One connection. Its sessions are its own: a command naming any other is answered as Chrome answers an unknown one. */
export class AgentCdp {
  /** each session of the agent's: null for one on the page itself, else the session it was opened under */
  private readonly sessions = new Map<string, string | null>();
  /** the browser sessions the agent asked for, answered as the browser is */
  private readonly browsers = new Set<string>();
  /** each session on the page opened through one of those, which hears of it */
  private readonly via = new Map<string, string>();
  /** the calls sent on to Chrome and not answered yet, each by what drops it */
  private readonly pending = new Set<() => void>();
  /** the PDF streams this connection's printToPDF was given, which IO reads */
  private readonly streams = new Set<string>();
  private readonly unlisten: () => void;
  private discover = false;
  /** counts the discovery calls: the last one stands */
  private discoverTurn = 0;
  /** the session the tool's auto-attach brings, or is bringing */
  private autoAttached: Promise<string> | null = null;
  private closed = false;

  constructor(private readonly wire: PageWire, private readonly gate: AgentGate, private readonly socket: CdpSocket) {
    this.unlisten = wire.listen((event) => this.hear(event));
  }

  private emit(message: Record<string, unknown>): void {
    if (!this.closed) this.socket.send(JSON.stringify(message));
  }

  /** One message of the agent's tool. */
  handle(text: string): void {
    if (this.closed) return;
    let message: Record<string, unknown> | null;
    try { message = record(JSON.parse(text)); } catch { message = null; }
    const id: unknown = message?.["id"];
    const method: unknown = message?.["method"];
    const params: unknown = message?.["params"] ?? {};
    const session: unknown = message?.["sessionId"];
    const reply = (body: Record<string, unknown>): void => this.emit({ id, ...(typeof session === "string" ? { sessionId: session } : {}), ...body });
    const fail = (error: unknown): void => {
      const refused = error instanceof CdpRefused ? error : new CdpRefused(-32000, error instanceof Error ? error.message : String(error));
      reply({ error: { code: refused.code, message: refused.message, ...(refused.data === undefined ? {} : { data: refused.data }) } });
    };
    const given = record(params);
    if (typeof id !== "number" || typeof method !== "string" || given === null || (session !== undefined && typeof session !== "string")) {
      fail(new CdpRefused(-32600, "Invalid request"));
      return;
    }
    // what is told once the answer went (Page.close's end of its session, as Chrome tells it)
    let after: (() => void) | undefined;
    try {
      const answered = this.route(method, given, session, (answer) => { if (!this.closed) reply(answer); }, (run) => { after = run; });
      answered?.then((result) => {
        reply({ result });
        after?.();
      }, fail);
    } catch (error) {
      fail(error);
    }
  }

  /**
   * Sends a page's command on, with `forwarded` hearing Chrome's answer; answers one of the browser's itself. `later`
   * is given what is to be told once the answer went.
   */
  private route(
    method: string, params: Record<string, unknown>, session: string | undefined, forwarded: (answer: CdpReply) => void, later: (run: () => void) => void,
  ): Promise<Record<string, unknown>> | undefined {
    if (session === undefined || this.browsers.has(session)) return this.browser(method, params, session);
    if (!this.sessions.has(session)) throw new CdpRefused(-32001, "Session with given id not found.");
    // the page is the person's panel: closing it ends the agent's session on it alone, told after the answer, as Chrome
    // tells it: a tool drops a session's calls, this one's answer included, once it hears that the session ended
    if (method === "Page.close" && this.sessions.get(session) === null) {
      const via = this.via.get(session);
      this.forget(session);
      this.wire.detach(session);
      later(() => this.detached(session, via));
      return Promise.resolve({});
    }
    // a frame's or worker's session ends through the session it came under, as Playwright ends a service worker's
    if (method === "Target.detachFromTarget") {
      const child = params["sessionId"];
      if (typeof child !== "string" || this.sessions.get(child) !== session) throw new CdpRefused(-32602, "No session with given id");
      this.forget(child);
      this.send("Target.detachFromTarget", { sessionId: child }, session, forwarded);
      return undefined;
    }
    // a PDF's stream, read by the handle this connection's own printToPDF was given (Playwright's page.pdf)
    if (method === "IO.read" || method === "IO.close") {
      const handle = params["handle"];
      if (typeof handle !== "string" || !this.streams.has(handle)) throw notFound(method);
      if (method === "IO.close") this.streams.delete(handle);
      this.send(method, { ...params, handle }, session, forwarded);
      return undefined;
    }
    const refused = REFUSED.get(method) ?? (method === "Input.dispatchDragEvent" && dragsFiles(params) ? UPLOADS : undefined);
    if (refused !== undefined) throw new CdpRefused(-32000, refused);
    if (!PAGE_METHODS.has(method)) throw notFound(method);
    if (method === "Page.navigate" && controlUrl(params["url"]) === null) throw controlRefused("browser_not_web");
    if (method === "Emulation.setDeviceMetricsOverride" && !sameView(params)) throw new CdpRefused(-32000, VIEW);
    let heard = forwarded;
    // a script registered for the page runs on the person's own next navigation, or at once (runImmediately): it waits
    // for the page like a script does. An empty one, Playwright's mark of its own world, runs nothing
    if (method === "Page.addScriptToEvaluateOnNewDocument" && params["source"] !== "") {
      const refusal = this.gate.refusal();
      if (refusal !== null) throw controlRefused(refusal);
    }
    if (ACTS.has(method)) {
      const refusal = this.gate.refusal();
      if (refusal !== null && SCRIPTS.has(method)) return Promise.resolve(thrown(refusal));
      if (refusal !== null) throw controlRefused(refusal);
      // the panel says what Chrome did, not what was asked of it
      heard = (answer) => {
        if (done(method, answer)) this.note(method, params);
        forwarded(answer);
      };
    }
    if (method === "Page.printToPDF") {
      heard = (answer) => {
        const stream = "result" in answer ? answer.result["stream"] : undefined;
        if (typeof stream === "string") this.streams.add(stream);
        forwarded(answer);
      };
    }
    // a session opened without flatten would carry its answers wrapped in Target.receivedMessageFromTarget, past this list
    this.send(method, method === "Target.setAutoAttach" ? { ...params, flatten: true } : params, session, heard);
    return undefined;
  }

  /** Sends a call on to Chrome, to be dropped if the connection closes before its answer. */
  private send(method: string, params: Record<string, unknown>, session: string, answer: (reply: CdpReply) => void): void {
    let cancel: (() => void) | null = null;
    let answered = false;
    cancel = this.wire.forward(method, params, session, (reply) => {
      answered = true;
      if (cancel !== null) this.pending.delete(cancel);
      answer(reply);
    });
    if (!answered) this.pending.add(cancel);
  }

  /** What the browser itself would answer, for a browser that holds this one page; `via` is the browser session asked. */
  private async browser(method: string, params: Record<string, unknown>, via: string | undefined): Promise<Record<string, unknown>> {
    const on = via === undefined ? {} : { sessionId: via };
    const refused = REFUSED.get(method);
    if (refused !== undefined) throw new CdpRefused(-32000, refused);
    switch (method) {
      case "Browser.getVersion":
        return await this.wire.version();
      // Playwright asks it as it connects: downloads stay as the agent browser keeps them, never in a folder a tool names
      case "Browser.setDownloadBehavior":
        return {};
      // the tool is done with the browser: its connection ends, the page and the control stay
      case "Browser.close":
        setTimeout(() => this.socket.close("Browser.close"), 0);
        return {};
      // the last one asked stands: an enable that a later call overtook while it waited for the page announces nothing
      case "Target.setDiscoverTargets": {
        const discover = params["discover"] === true;
        const was = this.discover;
        const turn = ++this.discoverTurn;
        this.discover = discover;
        if (!discover || was) return {};
        const targetInfo = await this.info();
        if (this.discoverTurn === turn) this.emit({ method: "Target.targetCreated", params: { targetInfo }, ...on });
        return {};
      }
      case "Target.getTargets":
        return { targetInfos: [await this.info()] };
      case "Target.getTargetInfo":
        if (params["targetId"] === undefined) return { targetInfo: BROWSER_TARGET };
        this.own(params["targetId"]);
        return { targetInfo: await this.info() };
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      // the page is the only one: the attach a tool turns on as it connects brings it, as Chrome brings the pages it has
      // two asked at once bring one session; one that failed is tried again by the next; turned off, it lets the page go
      case "Target.setAutoAttach": {
        if (via !== undefined) return {};
        if (params["autoAttach"] === true) {
          const attaching = this.autoAttached ?? this.attach(undefined);
          this.autoAttached = attaching;
          await attaching.catch((error: unknown) => {
            if (this.autoAttached === attaching) this.autoAttached = null;
            throw error;
          });
          return {};
        }
        const attached = this.autoAttached;
        this.autoAttached = null;
        const id = await attached?.catch(() => null);
        if (typeof id === "string" && this.sessions.get(id) === null) this.detach(id);
        return {};
      }
      case "Target.attachToTarget":
        this.own(params["targetId"]);
        if (params["flatten"] !== true) throw new CdpRefused(-32602, "Only flatten sessions are supported");
        return { sessionId: await this.attach(via) };
      case "Target.attachToBrowserTarget": {
        const id = `browser-${randomUUID()}`;
        this.browsers.add(id);
        return { sessionId: id };
      }
      case "Target.detachFromTarget": {
        const id = params["sessionId"];
        if (typeof id === "string" && this.browsers.has(id)) {
          this.browsers.delete(id);
          for (const [page, through] of [...this.via]) if (through === id) this.detach(page);
          return {};
        }
        if (typeof id !== "string" || this.sessions.get(id) !== null) throw new CdpRefused(-32602, "No session with given id");
        this.detach(id);
        return {};
      }
      case "Target.activateTarget":
        this.own(params["targetId"]);
        return {};
      case "Target.closeTarget":
        this.own(params["targetId"]);
        for (const [id, parent] of [...this.sessions]) if (parent === null) this.detach(id);
        return { success: true };
      case "Target.createTarget":
      case "Target.createBrowserContext":
        throw new CdpRefused(-32000, "A control drives one page: navigate it instead of opening another.");
      default:
        throw notFound(method);
    }
  }

  private own(targetId: unknown): void {
    if (targetId !== this.wire.targetId) throw new CdpRefused(-32602, "No target with given id found");
  }

  /** The page as its target, in the browser context it is in: a tool leaves a page with none alone. */
  private async info(): Promise<Record<string, unknown>> {
    const real = await this.wire.info();
    const text = (key: string, otherwise: string): string => {
      const value = real[key];
      return typeof value === "string" ? value : otherwise;
    };
    return {
      targetId: this.wire.targetId, type: "page", title: text("title", ""), url: text("url", ""), attached: true, canAccessOpener: false,
      browserContextId: text("browserContextId", "agent"),
    };
  }

  /**
   * A new session on the page, told as Chrome tells one: `Target.attachedToTarget` before the command's answer, on the
   * session it was asked of (`via`, a browser session, or the connection's own).
   */
  private async attach(via: string | undefined): Promise<string> {
    const targetInfo = await this.info();
    const id = await this.wire.attach();
    if (this.closed) {
      this.wire.detach(id);
      throw new CdpRefused(-32000, "The connection closed.");
    }
    // the browser session it was asked through ended meanwhile: nothing is left to hold it
    if (via !== undefined && !this.browsers.has(via)) {
      this.wire.detach(id);
      throw new CdpRefused(-32001, "Session with given id not found.");
    }
    this.sessions.set(id, null);
    if (via !== undefined) this.via.set(id, via);
    this.emit({ method: "Target.attachedToTarget", params: { sessionId: id, targetInfo, waitingForDebugger: false }, ...(via === undefined ? {} : { sessionId: via }) });
    return id;
  }

  private detach(id: string): void {
    const via = this.via.get(id);
    this.forget(id);
    this.wire.detach(id);
    this.detached(id, via);
  }

  /** Tells the tool that a session on the page ended, on the session it was opened through. */
  private detached(id: string, via: string | undefined): void {
    this.emit({ method: "Target.detachedFromTarget", params: { sessionId: id, targetId: this.wire.targetId }, ...(via === undefined ? {} : { sessionId: via }) });
  }

  /** Drops a session and every one opened under it. */
  private forget(id: string): void {
    this.sessions.delete(id);
    this.via.delete(id);
    for (const [child, parent] of [...this.sessions]) if (parent === id) this.forget(child);
  }

  /** An event of the browser's: the agent hears those of its own sessions alone. */
  private hear({ method, params, sessionId }: CdpEvent): void {
    if (this.closed) return;
    const child = params["sessionId"];
    if (sessionId === undefined) {
      // Chrome ended a session of the agent's on the page: the page closed or crashed
      if (method === "Target.detachedFromTarget" && typeof child === "string" && this.sessions.get(child) === null) {
        const via = this.via.get(child);
        this.forget(child);
        this.detached(child, via);
      }
      return;
    }
    if (!this.sessions.has(sessionId) || method === "Target.receivedMessageFromTarget") return;
    if (method === "Target.attachedToTarget" && typeof child === "string") this.sessions.set(child, sessionId);
    if (method === "Target.detachedFromTarget" && typeof child === "string") this.forget(child);
    this.emit({ method, params: scrubbed(method, params), sessionId });
  }

  /** What the agent did, for the panel: typed text is never repeated, only its length (ControlAction). */
  private note(method: string, params: Record<string, unknown>): void {
    const { type, url, text, key } = params;
    if (method === "Page.navigate" && typeof url === "string") this.gate.did("navigate", { target: url });
    else if (method === "Page.reload") this.gate.did("navigate");
    else if (method === "Input.dispatchMouseEvent" && type === "mousePressed") this.gate.did("click");
    else if (method === "Input.dispatchMouseEvent" && type === "mouseWheel") this.gate.did("scroll");
    else if (method === "Input.insertText" && typeof text === "string") this.gate.did("type", { chars: text.length });
    else if (method === "Input.dispatchKeyEvent" && (type === "keyDown" || type === "rawKeyDown")) {
      if (typeof key === "string" && (NAMED_KEYS as readonly string[]).includes(key)) this.gate.did("press", { target: key });
      else this.gate.did("type", { chars: 1 });
    }
  }

  /** Ends the connection's sessions on the page; the page, its other sessions and the control are untouched. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unlisten();
    // a call Chrome has not answered waits for nothing now
    for (const cancel of this.pending) cancel();
    this.pending.clear();
    for (const [id, parent] of this.sessions) if (parent === null) this.wire.detach(id);
    this.sessions.clear();
    this.via.clear();
    this.browsers.clear();
    this.streams.clear();
  }
}
