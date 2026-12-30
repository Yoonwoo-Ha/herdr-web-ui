/**
 * An agent's own Chrome DevTools Protocol connection to the one page its control drives (browser-control.ts), for the
 * tools that drive a browser by it: Playwright's `chromium.connectOverCDP`, chrome-devtools-mcp's `--wsEndpoint`. The
 * connection sees one browser that holds one page, the control's, and the windows that this opens, each as Chrome tells of
 * one: where the tool asks that, it waits for the tool before it runs (came), so that this hears also what its first script
 * asks. `Browser.getVersion` and the `Target` domain are
 * answered here; the page's own commands go to sessions of the agent's own on it (controlled-page.ts PageWire), apart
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
 * - a view of another size (`Emulation.setDeviceMetricsOverride`): the page has that of the window which shows it to the
 *   person, or CONTROL_VIEWPORT;
 * - input to a page that a window of it stands in front of, or to a window that another one does, and another address of it
 *   (LEADS): the person is shown the one in front alone.
 *
 * The person comes first, as with the actions of browser-control.ts: once they take the page, the connection tells
 * nothing of it (pause). Every command is answered with an error that names `browser_control_paused`, the ones under way
 * included, and no event comes. A script (`Runtime.evaluate`, `Runtime.callFunctionOn`) is answered as one that threw
 * that error instead: Playwright words any other failure of a script as a navigation and tries its action again until it
 * times out, where a thrown error stops the action at once with the code in its message. A page on its way failed, for
 * the tool: Playwright begins no action before one has come, and would hear no more of it. One the tool still waits for
 * is stopped too, as one that browser.navigate waits for is: it would come in place of the one the person is on. The
 * connection stays open meanwhile, as a closed one tells a tool no reason, and closes once the page is the agent's
 * again: what the tool knew of the page is old by then, and it connects anew.
 */
import { randomUUID } from "node:crypto";
import {
  CONTROL_VIEWPORT, NAMED_KEYS, controlUrl,
} from "../../../../packages/protocol/browser-control.ts";
import { BROWSER_REFUSALS, type BrowserRefusal } from "../../../../packages/protocol/browser-panel.ts";
import type { CdpEvent, CdpReply } from "./chrome-cdp.ts";
import type { ControlledPage, PageWindow } from "./controlled-page.ts";
import { type ActFacts, type ActKind, siteOf } from "./page-acts.ts";

/** Commands that act on the page: the panel says what they did (note). */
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

/** Those of them that a person has to see done, and by `type` what only ends something that was begun before. */
const LEADS: ReadonlySet<string> = new Set([...[...ACTS].filter((method) => method.startsWith("Input.") && method !== "Input.setInterceptDrags"), "Page.navigate", "Page.navigateToHistoryEntry", "Page.reload"]);
const ENDS: ReadonlySet<unknown> = new Set(["mouseReleased", "keyUp", "touchEnd", "touchCancel", "dragCancel"]);
const BEHIND = "A window that the page opened stands in front of this one. Use that, or close it first.";

const COOKIES = "An agent's connection reads no cookie: the agent profile's sign-ins stay in the browser.";
const UPLOADS = "An agent's connection sends no file of this PC to a page: browser.give_files does.";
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

const VIEW = `A tool does not size the page. It is ${CONTROL_VIEWPORT.width}x${CONTROL_VIEWPORT.height}, or as large as the window that shows it to the person.`;
/**
 * Whether a device metrics override leaves the page the CSS view it has with no window that shows it: the same size (0 is
 * the browser's, which is that size), no page scale and no clip. Its pixel density and `mobile` change no coordinate.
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

/** What the control is told by the connection (browser-control.ts). */
export interface AgentGate {
  /** what the agent did, as the panel says it (ControlAction) */
  did(kind: ActKind, extra?: { target?: string }, facts?: ActFacts): void;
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
  /** each session of the agent's: the page or the window it is on, and the session it was opened under, null for one on that itself. That one says `ready` once the tool has it run there, or as it ends */
  private readonly sessions = new Map<string, { readonly on: PageWindow; readonly under: string | null; readonly ready?: () => void }>();
  /** the browser sessions the agent asked for, answered as the browser is */
  private readonly browsers = new Set<string>();
  /** each session on the page opened through one of those, which hears of it */
  private readonly via = new Map<string, string>();
  /** the commands the tool waits for, each by what refuses it once the person takes the page */
  private readonly unanswered = new Set<() => void>();
  /** the calls sent on to Chrome and not answered yet: what drops each, its method, and where it was sent */
  private readonly pending = new Map<() => void, { readonly method: string; readonly on: PageWindow }>();
  /** the pages on their way that the tool was told of, each by the event that says it failed (pause) */
  private readonly coming = new Map<string, CdpEvent>();
  /** the PDF streams this connection's printToPDF was given, which IO reads */
  private readonly streams = new Set<string>();
  private readonly unlisten: () => void;
  /** where the tool is told of the targets, null while it is not; another one with each discovery call: the last one stands */
  private discover: { readonly sessionId?: string } | null = null;
  /** the windows it was told of so */
  private readonly told = new Set<string>();
  /** the sessions the tool's auto-attach brings, or is bringing, by target; null while it brings none */
  private autoAttached: Map<string, Promise<string>> | null = null;
  /** whether what it brings waits for the tool */
  private holds = false;
  private closed = false;
  /** the person took the page */
  private paused = false;

  constructor(private readonly page: ControlledPage, private readonly gate: AgentGate, private readonly socket: CdpSocket) {
    this.unlisten = page.wire.listen((event) => this.hear(event));
  }

  /**
   * The page opened a window: a tool that hears of targets, or is brought them, hears of this one, which waits for that where the
   * tool wants it to. It may be closed again before.
   */
  came(window: PageWindow): void {
    if (this.closed || this.paused) return;
    const { discover, autoAttached } = this;
    if (discover) void this.tells(window, discover).catch(() => undefined);
    if (!autoAttached) return;
    const brought = this.brings(this.page, autoAttached).then(() => this.brings(window, autoAttached)).catch(() => undefined);
    if (this.holds) window.waitsFor(brought);
  }

  /** Everything the tool hears goes out here, and no event once the person took the page. */
  private emit(message: Record<string, unknown>): void {
    if (!this.closed && !(this.paused && "method" in message)) this.socket.send(JSON.stringify(message));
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
    // each command once: what comes for one that was refused meanwhile is not told
    const reply = (body: Record<string, unknown>): void => {
      if (this.unanswered.delete(refuse)) this.emit({ id, ...(typeof session === "string" ? { sessionId: session } : {}), ...body });
    };
    const fail = (error: unknown): void => {
      const refused = error instanceof CdpRefused ? error : new CdpRefused(-32000, error instanceof Error ? error.message : String(error));
      reply({ error: { code: refused.code, message: refused.message, ...(refused.data === undefined ? {} : { data: refused.data }) } });
    };
    const refuse = (): void => typeof method === "string" && SCRIPTS.has(method) ? reply({ result: thrown("browser_control_paused") }) : fail(controlRefused("browser_control_paused"));
    this.unanswered.add(refuse);
    if (this.paused) return refuse();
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
    const held = this.sessions.get(session);
    if (held === undefined) throw new CdpRefused(-32001, "Session with given id not found.");
    const { on } = held;
    // the page is the person's panel: closing it ends the agent's session on it alone, told after the answer, as Chrome
    // tells it: a tool drops a session's calls, this one's answer included, once it hears that the session ended
    if (method === "Page.close" && held.under === null) {
      const via = this.via.get(session);
      if (on === this.page) {
        this.forget(session);
        on.wire.detach(session);
      }
      later(() => { if (on === this.page) this.detached(session, on, via); else this.closes(on); });
      return Promise.resolve({});
    }
    // a frame's or worker's session ends through the session it came under, as Playwright ends a service worker's
    if (method === "Target.detachFromTarget") {
      const child = params["sessionId"];
      if (typeof child !== "string" || this.sessions.get(child)?.under !== session) throw new CdpRefused(-32602, "No session with given id");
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
    if (on !== this.page.front() && LEADS.has(method) && !ENDS.has(params["type"])) throw new CdpRefused(-32000, BEHIND);
    if (method === "Page.navigate" && controlUrl(params["url"]) === null) throw controlRefused("browser_not_web");
    if (method === "Emulation.setDeviceMetricsOverride" && !sameView(params)) throw new CdpRefused(-32000, VIEW);
    let heard = forwarded;
    if (ACTS.has(method)) {
      // the panel says what Chrome did, not what was asked of it
      heard = (answer) => {
        if (done(method, answer)) this.note(method, params, on);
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
    // Chrome has a window run at the word of any session on it, or on the page that opened it. Only this server gives that, once
    // every tool is ready: what is asked in its place does nothing, and is answered after all that was asked before
    if (method === "Runtime.runIfWaitingForDebugger" && held.under === null) {
      this.send("Runtime.releaseObjectGroup", { objectGroup: "" }, session, (answer) => {
        held.ready?.();
        forwarded(answer);
      });
      return undefined;
    }
    // a session opened without flatten would carry its answers wrapped in Target.receivedMessageFromTarget, past this list
    this.send(method, method === "Target.setAutoAttach" ? { ...params, flatten: true } : params, session, heard);
    return undefined;
  }

  /** Sends a call on to Chrome, to be dropped if the connection closes before its answer. */
  private send(method: string, params: Record<string, unknown>, session: string, answer: (reply: CdpReply) => void): void {
    const { on } = this.sessions.get(session)!;
    let cancel: (() => void) | null = null;
    let answered = false;
    cancel = on.wire.forward(method, params, session, (reply) => {
      answered = true;
      if (cancel !== null) this.pending.delete(cancel);
      answer(reply);
    });
    if (!answered) this.pending.set(cancel, { method, on });
  }

  /** What the browser itself would answer, for a browser that holds this one page and its windows; `via` is the browser session asked. */
  private async browser(method: string, params: Record<string, unknown>, via: string | undefined): Promise<Record<string, unknown>> {
    const on = via === undefined ? {} : { sessionId: via };
    const refused = REFUSED.get(method);
    if (refused !== undefined) throw new CdpRefused(-32000, refused);
    switch (method) {
      case "Browser.getVersion":
        return await this.page.wire.version();
      // Playwright asks it as it connects: downloads stay as the agent browser keeps them, never in a folder a tool names
      case "Browser.setDownloadBehavior":
        return {};
      // the tool is done with the browser: its connection ends, the page and the control stay
      case "Browser.close":
        setTimeout(() => this.socket.close("Browser.close"), 0);
        return {};
      // the last one asked stands: an enable that a later call overtook while it waited for the page announces nothing
      case "Target.setDiscoverTargets": {
        const was = this.discover;
        const now = this.discover = params["discover"] === true ? was ?? on : null;
        if (now !== null && was === null) await this.each((one) => this.tells(one, now));
        return {};
      }
      case "Target.getTargets":
        return { targetInfos: await this.each((one) => this.info(one)) };
      case "Target.getTargetInfo":
        return { targetInfo: params["targetId"] === undefined ? BROWSER_TARGET : await this.info(this.named(params["targetId"])) };
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      // the attach a tool turns on as it connects brings the page, and then each window, as Chrome brings the pages it has;
      // turned off, it lets them go
      case "Target.setAutoAttach": {
        if (via !== undefined) return {};
        this.holds = params["autoAttach"] === true && params["waitForDebuggerOnStart"] === true;
        if (params["autoAttach"] === true) {
          const all = this.autoAttached ??= new Map();
          // the page it was opened by first, as a tool knows a window by that
          await this.brings(this.page, all);
          await this.each((one) => this.brings(one, all));
          return {};
        }
        const attached = this.autoAttached;
        this.autoAttached = null;
        for (const attaching of attached?.values() ?? []) {
          const id = await attaching.catch(() => null);
          if (id !== null && this.sessions.has(id)) this.detach(id);
        }
        return {};
      }
      case "Target.attachToTarget": {
        const one = this.named(params["targetId"]);
        if (params["flatten"] !== true) throw new CdpRefused(-32602, "Only flatten sessions are supported");
        return { sessionId: await this.attach(one, via) };
      }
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
        if (typeof id !== "string" || this.sessions.get(id)?.under !== null) throw new CdpRefused(-32602, "No session with given id");
        this.detach(id);
        return {};
      }
      case "Target.activateTarget":
        this.named(params["targetId"]);
        return {};
      case "Target.closeTarget": {
        const one = this.named(params["targetId"]);
        if (one !== this.page) this.closes(one);
        else for (const [id, { on, under }] of [...this.sessions]) if (on === one && under === null) this.detach(id);
        return { success: true };
      }
      case "Target.createTarget":
      case "Target.createBrowserContext":
        throw new CdpRefused(-32000, "A control drives one page: navigate it instead of opening another.");
      default:
        throw notFound(method);
    }
  }

  /** What `ask` answers for the page, and for each window of it that has not closed by then. */
  private async each<T>(ask: (one: PageWindow) => Promise<T>): Promise<T[]> {
    const [page, ...windows] = await Promise.allSettled([this.page, ...this.page.windows()].map(ask));
    if (page!.status === "rejected") throw page!.reason;
    return [page!, ...windows].flatMap((one) => one.status === "fulfilled" ? [one.value] : []);
  }

  private named(targetId: unknown): PageWindow {
    const one = [this.page, ...this.page.windows()].find((candidate) => candidate.targetId === targetId);
    if (one === undefined) throw new CdpRefused(-32602, "No target with given id found");
    return one;
  }

  /** Closes a window. Chrome tells the end of the sessions on it (hear). */
  private closes(window: PageWindow): void {
    window.close();
    this.gate.did("close-window", {}, { front: window.targetId });
  }

  /** One of them as its target, in the browser context it is in: a tool leaves a page with none alone. A window that waits for its page has no address. */
  private async info(one: PageWindow): Promise<Record<string, unknown>> {
    const real = await one.wire.info();
    const text = (key: string): string | undefined => typeof real[key] === "string" && real[key] !== "" ? real[key] : undefined;
    const opener = one === this.page ? undefined : text("openerId"), frame = text("openerFrameId");
    return {
      targetId: one.targetId, type: "page", title: text("title") ?? "", url: text("url") ?? "about:blank", attached: true, canAccessOpener: opener !== undefined && real["canAccessOpener"] === true,
      browserContextId: text("browserContextId") ?? "agent", ...(opener !== undefined && { openerId: opener, ...(frame !== undefined && { openerFrameId: frame }) }),
    };
  }

  /** Tells the tool of a target, as long as it wants to hear of them. */
  private async tells(one: PageWindow, discover: NonNullable<AgentCdp["discover"]>): Promise<void> {
    const targetInfo = await this.info(one);
    // it may have closed meanwhile, which nobody would tell any more
    if (this.discover !== discover || ![this.page, ...this.page.windows()].includes(one)) return;
    if (one !== this.page) this.told.add(one.targetId);
    this.emit({ method: "Target.targetCreated", params: { targetInfo }, ...discover });
  }

  /** The session that the tool's auto-attach brings on one of them: two asked at once bring one, and one that failed is tried again by the next. */
  private async brings(one: PageWindow, all: NonNullable<AgentCdp["autoAttached"]>): Promise<void> {
    // turned off meanwhile
    if (this.autoAttached !== all) return;
    const attaching = all.get(one.targetId) ?? this.attach(one, undefined, this.holds);
    all.set(one.targetId, attaching);
    await attaching.catch((error: unknown) => {
      if (all.get(one.targetId) === attaching) all.delete(one.targetId);
      throw error;
    });
  }

  /**
   * A new session on one of them, told as Chrome tells one: `Target.attachedToTarget` before the command's answer, on the
   * session it was asked of (`via`, a browser session, or the connection's own). A window that stands still yet waits for one that `holds` it.
   */
  private async attach(one: PageWindow, via?: string, holds = false): Promise<string> {
    const targetInfo = await this.info(one);
    return one.wire.attach((id) => {
      if (this.closed || this.paused) {
        one.wire.detach(id);
        throw new CdpRefused(-32000, "The connection closed.");
      }
      // the browser session it was asked through ended meanwhile: nothing is left to hold it
      if (via !== undefined && !this.browsers.has(via)) {
        one.wire.detach(id);
        throw new CdpRefused(-32001, "Session with given id not found.");
      }
      const { promise, resolve } = Promise.withResolvers<void>();
      this.sessions.set(id, { on: one, under: null, ready: resolve });
      if (via !== undefined) this.via.set(id, via);
      const waits = holds && one.waitsFor(promise);
      this.emit({ method: "Target.attachedToTarget", params: { sessionId: id, targetInfo, waitingForDebugger: waits }, ...(via === undefined ? {} : { sessionId: via }) });
      return id;
    });
  }

  private detach(id: string): void {
    const via = this.via.get(id), { on } = this.sessions.get(id)!;
    this.forget(id);
    on.wire.detach(id);
    this.detached(id, on, via);
  }

  /** Tells the tool that a session on the page, or a window, ended, on the session it was opened through. */
  private detached(id: string, { targetId }: PageWindow, via: string | undefined): void {
    this.emit({ method: "Target.detachedFromTarget", params: { sessionId: id, targetId }, ...(via === undefined ? {} : { sessionId: via }) });
  }

  /** Drops a session and every one opened under it. */
  private forget(id: string): void {
    this.sessions.get(id)?.ready?.();
    this.sessions.delete(id);
    this.via.delete(id);
    for (const [request, { sessionId }] of this.coming) if (sessionId === id) this.coming.delete(request);
    for (const [child, { under }] of [...this.sessions]) if (under === id) this.forget(child);
  }

  /** An event of the browser's: the agent hears those of its own sessions alone. */
  private hear({ method, params, sessionId }: CdpEvent): void {
    if (this.closed) return;
    const child = params["sessionId"];
    if (sessionId === undefined) {
      const ended = typeof child === "string" ? this.sessions.get(child) : undefined;
      // Chrome ended a session of the agent's on the page or a window: that closed or crashed
      if (method === "Target.detachedFromTarget" && typeof child === "string" && ended?.under === null) {
        const via = this.via.get(child);
        this.forget(child);
        this.detached(child, ended.on, via);
      }
      if (method === "Target.targetDestroyed") {
        const targetId = params["targetId"] as string;
        this.autoAttached?.delete(targetId);
        if (this.told.delete(targetId) && this.discover) this.emit({ method, params: { targetId }, ...this.discover });
      }
      return;
    }
    const heard = this.sessions.get(sessionId);
    if (heard === undefined || method === "Target.receivedMessageFromTarget") return;
    if (method === "Target.attachedToTarget" && typeof child === "string") this.sessions.set(child, { on: heard.on, under: sessionId });
    if (method === "Target.detachedFromTarget" && typeof child === "string") this.forget(child);
    const { requestId, type, timestamp } = params;
    const request = `${sessionId} ${String(requestId)}`;
    if (method === "Network.requestWillBeSent" && type === "Document") {
      this.coming.set(request, { method: "Network.loadingFailed", params: { requestId, timestamp, type, errorText: "net::ERR_ABORTED", canceled: true }, sessionId });
    } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") this.coming.delete(request);
    this.emit({ method, params: scrubbed(method, params), sessionId });
  }

  /** What the agent did, for the panel: neither what was typed nor how long that is. */
  private note(method: string, params: Record<string, unknown>, on: PageWindow): void {
    const { type, url, text, key, x, y, deltaX, deltaY } = params, { width, height } = on.size(), number = (value: unknown): number => typeof value === "number" ? value : 0;
    const where = { front: on.targetId, document: on.document() }, /** Nobody asks a tool's page which field that is, so it counts as a secret one. */ typed = { ...where, secret: true as const };
    if (method === "Page.navigate" && typeof url === "string") this.gate.did("navigate", { target: url }, { ...where, ...siteOf(url) });
    else if (method === "Page.reload") this.gate.did("navigate", {}, { ...where, ...siteOf(on.url()) });
    else if (method === "Input.dispatchMouseEvent" && type === "mousePressed") this.gate.did("click", {}, { ...where, box: { x: number(x) / width, y: number(y) / height, width: 0, height: 0 } });
    else if (method === "Input.dispatchMouseEvent" && type === "mouseWheel") this.gate.did("scroll", {}, { ...where, across: number(deltaX), down: number(deltaY) });
    else if ((method === "Input.insertText" || method === "Input.imeSetComposition") && typeof text === "string") this.gate.did("type", {}, typed);
    else if (method === "Input.dispatchKeyEvent" && (type === "keyDown" || type === "rawKeyDown")) {
      if (typeof key === "string" && (NAMED_KEYS as readonly string[]).includes(key)) this.gate.did("press", { target: key }, { ...typed, name: key });
      else this.gate.did("type", {}, typed);
    }
  }

  /**
   * The person took the page: nothing of it is told on this connection any more (the file's comment). Its sessions end in
   * Chrome, and with them what they had set there: a script for each new document, a blocked address, a frame that waits
   * for the tool to let it run.
   */
  pause(): void {
    for (const failed of this.coming.values()) this.emit({ ...failed });
    this.paused = true;
    // Chrome answers a navigation once the new page has come
    for (const { method, on } of this.pending.values()) if (method === "Page.navigate") on.wire.stopLoading();
    this.letGo();
    for (const refuse of this.unanswered) refuse();
  }

  close(): void {
    this.closed = true;
    this.letGo();
  }

  /** Ends the connection's sessions on the page; the page, its other sessions and the control are untouched. */
  private letGo(): void {
    this.unlisten();
    // a call Chrome has not answered waits for nothing now
    for (const cancel of this.pending.keys()) cancel();
    this.pending.clear();
    for (const [id, { on, under, ready }] of this.sessions) {
      ready?.();
      if (under === null) on.wire.detach(id);
    }
    this.sessions.clear();
    this.via.clear();
    this.browsers.clear();
    this.coming.clear();
    this.streams.clear();
  }
}
