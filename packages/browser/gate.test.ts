import { describe, expect, jest, test } from "bun:test";
import { Cdp, type CdpReply, type Message } from "./cdp.ts";
import { Gate, type Standing } from "./gate.ts";
import { type Sites, sites } from "./sites.ts";
import { filePartScript, giveFilesScript, selectScript, whereScript, WORLD } from "./page-scripts.ts";

const settles = async (): Promise<void> => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
const HOME = "http://home.test/", SITE = "https://shop.test/", OUT = "chrome-extension://it/out";
/** Every site is one, but that at home. */
const SITES: Sites = { named: (url) => /^(?:https?|about|blob|chrome-error):/.test(url) && !url.startsWith("http://named-home.test"), leads: async (url) => !url.startsWith(HOME), came: (url, address) => !url.startsWith("http:") || address === FAR };
/** How Chrome asks for a document. For a file that a link has it fetch it does so without that. */
const DOCUMENT = { "Upgrade-Insecure-Requests": "1" };
/** A site of plain http, and where it is found: in the internet, or in their network by the time that Chrome goes there. */
const PLAIN = "http://plain.test/", FAR = "93.184.215.14", NEAR = "192.168.0.9";

/** The extension with a group of tabs, and whoever drives the pages of the gate before it. */
class Stand {
  readonly asked: Message[] = [];
  readonly told: Message[] = [];
  readonly standing: Standing = { made: new Map(), changed: () => { this.kept.push([this.standing.keeper, ...this.standing.made.keys()]); } };
  /** what stood there, each time that was told */
  readonly kept: (string | undefined)[][] = [];
  empty = 0;
  byPerson = false;
  readonly emptied = Promise.withResolvers<void>();
  /** the tabs that the extension names before it answers that it does so */
  there: (() => void) | undefined = () => this.comes("keeper", "about:blank");
  /** a tab closes as soon as it is asked to */
  closes = true;
  /** or says why it does not */
  moves: string | undefined;
  /** what stands in each tab, by the name that Chrome has for its session: with no address, one that is on its way */
  readonly urls = new Map<string, string>();
  /** what Chrome itself has for the address of one, where that is another */
  readonly known = new Map<string, string>();
  /** the sessions in which it says where documents come from */
  readonly tells = new Set<string>();
  answers: (message: Message) => CdpReply | undefined = () => ({ result: {} });
  /** where there is such a list Chrome says that a tab was made as one of these is called */
  made: (() => void)[] | undefined;
  /** what waits for its answer */
  private readonly waiting: Message[] = [];
  chrome = this.connects();
  readonly gate: Gate;
  private readonly driver: Cdp;
  private last = 0;

  constructor(sites = SITES) {
    this.driver = new Cdp((message) => this.gate.takes(message));
    this.gate = new Gate(this.chrome, sites, (message) => { this.told.push(message); this.driver.takes(message); }, (byPerson) => { this.empty += 1; this.byPerson = byPerson; this.emptied.resolve(); }, this.standing);
  }

  connects(): Cdp {
    const cdp: Cdp = new Cdp((message) => {
      this.asked.push(message);
      const answer = this.reply(message);
      const says = (): void => { cdp.takes({ id: message.id!, ...answer! }); };
      if (!answer) this.waiting.push(message);
      else if (this.made && message.method === "Target.createTarget") this.made.push(says);
      else queueMicrotask(says);
    });
    return cdp;
  }
  private reply(message: Message): CdpReply | undefined {
    const { method, params = {}, sessionId = "" } = message;
    if (method === "Target.createTarget") {
      this.last += 1;
      this.comes(`made-${this.last}`, "about:blank");
      return { result: { targetId: `made-${this.last}` } };
    }
    if (method === "Target.closeTarget") {
      if (this.moves !== undefined) return { error: { code: -32_000, message: this.moves } };
      if (this.closes) this.goes(params["targetId"] as string);
      return { result: { success: true } };
    }
    if (method === "Target.setAutoAttach" && message.sessionId === undefined) this.there?.();
    if (method === "Page.getFrameTree") return { result: { frameTree: { frame: { id: sessionId.replace(/^pw-/, "").replace(/-again$/, ""), loaderId: this.urls.get(sessionId), url: this.urls.get(sessionId) } } } };
    if (method === "Network.enable") this.tells.add(sessionId);
    if (method === "Network.disable") this.tells.delete(sessionId);
    if (method === "Target.getTargetInfo") return { result: { targetInfo: { type: "page", title: "its title", url: this.known.get(sessionId) ?? this.urls.get(sessionId), browserContextId: "the person's" } } };
    return this.answers(message);
  }
  /** a tab stands in the group */
  comes(targetId: string, url: string, openerId?: string, session = `pw-${targetId}`): void {
    this.urls.set(session, url);
    this.chrome.takes({ method: "Target.attachedToTarget", params: { sessionId: session, targetInfo: { targetId, type: "page", url, ...openerId !== undefined && { openerId } }, waitingForDebugger: false } });
  }
  goes(targetId: string): void {
    for (const { id, sessionId } of this.waiting.splice(0)) if (sessionId === `pw-${targetId}`) this.chrome.takes({ id: id!, error: { code: -32_000, message: "Detached while handling command." } });
    this.chrome.takes({ method: "Target.detachedFromTarget", params: { sessionId: `pw-${targetId}`, targetId } });
  }
  says(method: string, params: Record<string, unknown>, sessionId: string): void { this.chrome.takes({ method, params, sessionId }); }
  /** the document of a tab */
  navigates(targetId: string, url: string, session = `pw-${targetId}`): void {
    this.urls.set(session, url);
    this.says("Page.frameNavigated", { frame: { id: targetId, loaderId: url, url }, type: "Navigation" }, session);
  }

  /** One is on its way to a tab, or to a frame in one, and is asked for. */
  async starts(frameId: string, url: string, session = `pw-${frameId}`, name = url): Promise<void> {
    this.says("Page.frameStartedNavigating", { frameId, url, loaderId: name, navigationType: "differentDocument" }, session);
    this.says("Fetch.requestPaused", { requestId: name, frameId, resourceType: "Document", request: { url, headers: DOCUMENT } }, session);
    await settles();
  }
  /** It has come from there. */
  arrives(frameId: string, url: string, from: string, session = `pw-${frameId}`, name = url): void {
    if (this.tells.has(session)) this.says("Network.responseReceived", { requestId: name, loaderId: name, frameId, type: "Document", response: { url, remoteIPAddress: from, remotePort: 80 } }, session);
  }
  /** all of that */
  async loads(frameId: string, url: string, from = FAR, session = `pw-${frameId}`, name = url): Promise<void> {
    await this.starts(frameId, url, session, name);
    this.arrives(frameId, url, from, session, name);
    this.says("Page.frameNavigated", { frame: { id: frameId, loaderId: name, url, ...session !== `pw-${frameId}` && { parentId: "its page" } }, type: "Navigation" }, session);
  }

  async begins(): Promise<this> {
    await this.gate.begins();
    return this;
  }
  /** Its tabs stand in a group, and the last one leaves that by the way out, which comes to its end once that is `over`. */
  async grouped(over: Promise<void> = Promise.resolve()): Promise<this> {
    await this.gate.begins(this.chrome, false, () => ({ url: OUT, over }));
    return this;
  }
  call(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> { return this.driver.call(method, params, sessionId); }
  async opens(): Promise<{ targetId: string; session: string; real: string }> {
    const { targetId, sessionId } = await this.call("Target.createTarget", { url: "about:blank" }) as { targetId: string; sessionId: string };
    return { targetId, session: sessionId, real: `pw-${targetId}` };
  }
  /** What the extension was asked since this was asked last, but for what the gate asks for itself. */
  heard(): string[] { return this.asked.splice(0).map(({ method = "" }) => method).filter((method) => !/^(?:Fetch\.|Inspector\.|Network\.|Target\.getTargetInfo|Page\.getFrameTree)/.test(method)); }
  /** what was told since */
  events(): [string, unknown][] { return this.told.splice(0).flatMap(({ method, params, sessionId }) => method === undefined ? [] : [[method, method === "Page.frameNavigated" ? (params!["frame"] as { url: string }).url : sessionId ? params : params!["targetId"] ?? (params!["targetInfo"] as { url?: string }).url]]); }
}

describe("what the gate lets through", () => {
  test("only the compact tree leaves Chrome, without values or arbitrary frame requests", async () => {
    const stand = await new Stand().begins(), { session } = await stand.opens();
    stand.answers = () => ({ result: { nodes: [{ nodeId: "1", role: { value: "textbox" }, backendDOMNodeId: 19, value: { value: "secret" } }] } });
    await expect(stand.call("Accessibility.getFullAXTree", { frameId: "another" }, session)).rejects.toThrow("is not for");
    expect(await stand.call("Accessibility.getFullAXTree", {}, session)).toEqual({ snapshot: "@e1 textbox", nodesByRef: [19], cut: false });
  });

  test("a page is asked what is known of it, and nothing else", async () => {
    const stand = await new Stand().begins(), { session, real } = await stand.opens();
    stand.heard();
    await stand.call("Page.navigate", { url: SITE }, session);
    await stand.call("Runtime.evaluate", { expression: whereScript, returnByValue: true }, session);
    // what is in a file goes there by scripts of Ovis's own; a file of that computer is named to nobody (below)
    for (const functionDeclaration of [filePartScript("a", 0, "YQ=="), giveFilesScript("a", [["cv.pdf", "application/pdf", 1, 1]])]) await stand.call("Runtime.callFunctionOn", { objectId: "1", functionDeclaration, returnByValue: true }, session);
    expect(stand.asked.map(({ method, sessionId }) => [method, sessionId])).toEqual([["Page.navigate", real], ["Runtime.evaluate", real], ["Runtime.callFunctionOn", real], ["Runtime.callFunctionOn", real]]);
    stand.heard();
    for (const [method, params] of [
      ["Runtime.evaluate", { expression: "document.cookie" }], ["Runtime.evaluate", { expression: String(whereScript) }], ["Runtime.evaluate", { expression: whereScript, includeCommandLineAPI: true }],
      ["Runtime.callFunctionOn", { objectId: "1", functionDeclaration: "() => document.cookie" }], ["Page.addScriptToEvaluateOnNewDocument", { source: "steal()", worldName: WORLD, runImmediately: true }],
      ["Page.createIsolatedWorld", { frameId: "f", worldName: "another" }], ["Page.navigate", { url: "javascript:alert(1)" }], ["Page.navigate", { url: "file:///etc/passwd" }], ["Page.navigate", { url: SITE, referrer: SITE }],
      ["Storage.getCookies", {}], ["Network.getCookies", {}], ["Network.enable", {}], ["Network.getResponseBody", { requestId: "1" }], ["Fetch.enable", {}], ["Fetch.continueRequest", { requestId: "1" }],
      ["DOM.setFileInputFiles", { files: ["/etc/passwd"] }], ["Page.setInterceptFileChooserDialog", { enabled: false }], ["Page.setBypassCSP", { enabled: true }], ["Page.printToPDF", {}], ["Page.captureSnapshot", {}], ["Browser.close", {}],
      ["Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }], ["Target.attachToTarget", { targetId: "keeper", flatten: true }], ["Target.getTargets", {}], ["Target.closeTarget", { targetId: "keeper" }], ["__proto__", {}], ["constructor", {}],
    ] as const) await expect(stand.call(method, { ...params }, session), `${method} ${JSON.stringify(params)}`).rejects.toThrow("is not for the person's own Chrome");
    for (const [method, params] of [["Target.createTarget", { url: SITE }], ["Target.createTarget", { url: "about:blank", browserContextId: "x" }], ["Storage.getCookies", {}], ["Browser.getVersion", {}], ["Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }], ["Target.getTargets", {}]] as const) await expect(stand.call(method, { ...params })).rejects.toThrow("is not for");
    expect(stand.heard()).toEqual([]);
  });

  test("an option is chosen by Ovis's own script in Ovis's own world, and by no other text", async () => {
    const stand = await new Stand().begins(), { session, real, targetId } = await stand.opens(), its = selectScript({ value: "kr" });
    stand.asked.length = 0;
    await stand.call("Page.createIsolatedWorld", { frameId: targetId, worldName: WORLD }, session);
    const params = { contextId: 7, returnByValue: true, awaitPromise: true, userGesture: true };
    await stand.call("Runtime.evaluate", { expression: its, ...params }, session);
    expect(stand.asked.map(({ method, params, sessionId }) => [method, params?.["expression"], sessionId])).toEqual([["Page.createIsolatedWorld", undefined, real], ["Runtime.evaluate", its, real]]);
    stand.heard();
    // also as an extension has it that does not know the script yet
    for (const expression of [String(its), its.called, undefined]) await expect(stand.call("Runtime.evaluate", { expression, ...params }, session)).rejects.toThrow("Runtime.evaluate is not for the person's own Chrome with that");
    expect(stand.heard()).toEqual([]);
  });

  test("nothing reads the clipboard of that computer, nor writes there", async () => {
    const stand = await new Stand().begins(), { session } = await stand.opens(), key = (given: object) => stand.call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "", ...given }, session);
    stand.heard();
    for (const given of [
      { key: "v", code: "KeyV", modifiers: 2 }, { key: "V", code: "KeyV", modifiers: 10 }, { key: "ㅍ", code: "KeyV", modifiers: 4 }, { key: "v", modifiers: 4 }, { key: "?", windowsVirtualKeyCode: 86, modifiers: 2 }, { key: "c", modifiers: 2 }, { key: "x", modifiers: 6 },
      { key: "Insert", modifiers: 8 }, { key: "Insert", modifiers: 2 }, { key: "Delete", modifiers: 8 }, { key: "0", code: "Numpad0", modifiers: 8 }, { key: "Paste" }, { key: "Copy" }, { key: "Cut" }, { key: "a", commands: ["paste"] }, { key: "a", commands: ["selectAll", "copy"] }, { key: "a", commands: ["pasteAndMatchStyle"] },
    ]) await expect(key(given), JSON.stringify(given)).rejects.toThrow("with that");
    const mouse = (given: object) => stand.call("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1, ...given }, session);
    await expect(mouse({ button: "middle" })).rejects.toThrow("with that");
    await expect(mouse({ button: "left", buttons: 5 })).rejects.toThrow("with that");
    expect(stand.heard()).toEqual([]);
    for (const given of [{ key: "v", code: "KeyV" }, { key: "V", code: "KeyV", modifiers: 8 }, { key: "a", code: "KeyA", modifiers: 2 }, { key: "Delete" }, { key: "ArrowLeft", modifiers: 4, commands: ["moveToBeginningOfLine"] }]) await key(given);
    await mouse({ button: "left", buttons: 1, clickCount: 1 });
    expect(stand.heard()).toHaveLength(6);
  });

  test("what else stands in the group is nobody's to see: neither the tab that the yes was said in nor one that somebody puts there", async () => {
    const stand = await new Stand().begins();
    stand.comes("theirs", "https://mail.test/");
    const { targetId, session } = await stand.opens();
    stand.comes("later", "https://bank.test/");
    stand.navigates("theirs", "https://mail.test/2");
    stand.says("Page.screencastFrame", { data: "a picture" }, "pw-theirs");
    await settles();
    expect(stand.events()).toEqual([]);
    stand.heard();
    for (const id of ["keeper", "theirs", "later"]) {
      await expect(stand.call("Target.getTargetInfo", { targetId: id })).rejects.toThrow("there is no such page");
      await expect(stand.call("Target.closeTarget", { targetId: id })).rejects.toThrow("there is no such page");
      await expect(stand.call("Page.captureScreenshot", { format: "png" }, `pw-${id}`)).rejects.toThrow("there is no such page");
    }
    // nor is Chrome's own name for a session of ours one here
    await expect(stand.call("Page.reload", {}, `pw-${targetId}`)).rejects.toThrow("there is no such page");
    expect(stand.heard()).toEqual([]);
    expect(await stand.call("Target.getTargetInfo", { targetId })).toEqual({ targetInfo: { targetId, type: "page", title: "its title", url: "about:blank" } });
    await stand.call("Page.reload", {}, session);
    stand.asked.length = 0;
    await stand.gate.closes();
    expect(stand.asked.map(({ method, params }) => [method, params])).toEqual([targetId, "keeper"].map((id) => ["Target.closeTarget", { targetId: id }]));
    expect([stand.empty, [...stand.standing.made.keys()]]).toEqual([1, []]);
  });

  test("a page never comes in front of what the person looks at", async () => {
    const stand = await new Stand().begins(), { session } = await stand.opens();
    expect(stand.asked.find(({ method }) => method === "Target.createTarget")!.params).toEqual({ url: "about:blank", background: true });
    stand.heard();
    expect(await stand.call("Page.bringToFront", {}, session)).toEqual({});
    expect(stand.heard()).toEqual([]);
  });

  test("of where a page has been no title is told: one that may not be there may be among those", async () => {
    const stand = await new Stand().begins(), { session } = await stand.opens();
    stand.answers = () => ({ result: { currentIndex: 1, entries: [{ id: 7, url: HOME, userTypedURL: HOME, title: "a PC of theirs", transitionType: "link" }, { id: 9, url: SITE, userTypedURL: SITE, title: "a site", transitionType: "link" }] } });
    expect(await stand.call("Page.getNavigationHistory", {}, session)).toEqual({ currentIndex: 1, entries: [{ id: 7, url: HOME }, { id: 9, url: SITE }] });
  });

  test("so many pages at a time", async () => {
    const stand = await new Stand().begins();
    for (let nth = 0; nth < 24; nth += 1) await stand.opens();
    await expect(stand.opens()).rejects.toThrow("24 pages are open there");
  });
});

describe("where a page may go", () => {
  const paused = async (stand: Stand, url: string, real: string, frameId: string): Promise<unknown> => {
    stand.asked.length = 0;
    stand.says("Fetch.requestPaused", { requestId: "r", frameId, resourceType: "Document", request: { url, headers: DOCUMENT } }, real);
    await settles();
    return stand.asked.map(({ method, params }) => [method, params]);
  };

  test("each document is asked for, by its name and by where that leads", async () => {
    const stand = await new Stand().begins(), { real, targetId } = await stand.opens();
    expect(stand.asked.find(({ method }) => method === "Fetch.enable")).toMatchObject({ sessionId: real, params: { patterns: [{ urlPattern: "*", resourceType: "Document" }] } });
    expect(await paused(stand, SITE, real, targetId)).toEqual([["Fetch.continueRequest", { requestId: "r" }]]);
    const refused = [["Fetch.failRequest", { requestId: "r", errorReason: "AccessDenied" }]];
    expect(await paused(stand, HOME, real, targetId)).toEqual(refused);
    expect(await paused(stand, "http://named-home.test/", real, targetId)).toEqual(refused);
    expect(await paused(stand, "chrome://settings", real, "a frame")).toEqual(refused);
  });

  test("an address that may not be is not even tried", async () => {
    const stand = await new Stand().begins(), { session } = await stand.opens();
    stand.heard();
    await expect(stand.call("Page.navigate", { url: "http://named-home.test/" }, session)).rejects.toThrow("net::ERR_ACCESS_DENIED");
    expect(stand.heard()).toEqual([]);
  });

  test("what is kept from it is told as that, whatever Chrome says of it: where plain http is wanted it tries https first, and warns of plain http once that fails", async () => {
    for (const [url, told] of [[HOME, "net::ERR_ACCESS_DENIED"], [SITE, "net::ERR_BLOCKED_BY_CLIENT"]] as const) {
      const stand = await new Stand().begins(), { session, targetId } = await stand.opens();
      await stand.starts(targetId, url, undefined, "its name");
      stand.answers = () => ({ result: { frameId: targetId, loaderId: "its name", errorText: "net::ERR_BLOCKED_BY_CLIENT" } });
      expect(await stand.call("Page.navigate", { url }, session)).toMatchObject({ errorText: told });
      // nor does that hold for the next one
      stand.answers = () => ({ result: { frameId: targetId, loaderId: "another", errorText: "net::ERR_BLOCKED_BY_CLIENT" } });
      expect(await stand.call("Page.navigate", { url: SITE }, session)).toMatchObject({ errorText: "net::ERR_BLOCKED_BY_CLIENT" });
    }
  });

  test("of a document that nobody was asked for nothing is told until it is known that it may be there", async () => {
    const answers = Promise.withResolvers<boolean>(), stand = await new Stand({ ...SITES, leads: () => answers.promise }).begins(), { targetId, session, real } = await stand.opens();
    stand.events(); stand.heard();
    stand.navigates(targetId, SITE);
    stand.says("Page.screencastFrame", { data: "a picture" }, real);
    const read = stand.call("Runtime.evaluate", { expression: whereScript }, session);
    let title: unknown;
    void stand.call("Target.getTargetInfo", { targetId }).then(({ targetInfo }) => { title = (targetInfo as { title: string }).title; });
    await settles();
    expect([stand.events(), stand.heard(), title]).toEqual([[], [], undefined]);
    answers.resolve(true);
    await read;
    await settles();
    expect(title).toBe("its title");
    expect(stand.events()).toEqual([["Page.frameNavigated", SITE], ["Page.screencastFrame", { data: "a picture" }], ["Target.targetInfoChanged", SITE]]);
    expect(stand.heard()).toEqual(["Runtime.evaluate"]);
  });

  const KEY = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65 }, AT = { x: 1, y: 1 }, LEFT = { ...AT, button: "left", buttons: 1, clickCount: 1 };
  /** what is done to the page that somebody sees, and what only goes on with that */
  const DONE = [["Input.insertText", { text: "a password" }], ["Input.imeSetComposition", { text: "a pass", selectionStart: 6, selectionEnd: 6 }], ["Input.dispatchKeyEvent", { type: "rawKeyDown", ...KEY }], ["Input.dispatchMouseEvent", { type: "mousePressed", ...LEFT }], ["Page.handleJavaScriptDialog", { accept: true }], ["Page.reload", {}]] as const;
  const GOES_ON = [["Input.dispatchKeyEvent", { type: "keyUp", ...KEY }], ["Input.dispatchMouseEvent", { type: "mouseReleased", ...LEFT }], ["Input.dispatchMouseEvent", { type: "mouseMoved", ...AT }], ["Runtime.evaluate", { expression: whereScript }]] as const;
  /** a page whose agent has seen a site in it. `slow`: of that one it is known only once `known` is */
  const seen = async () => {
    const known = Promise.withResolvers<boolean>(), slow = "https://slow.test/", stand = await new Stand({ ...SITES, leads: async (url) => url === slow ? known.promise : SITES.leads(url) }).begins(), page = await stand.opens();
    await stand.loads(page.targetId, SITE);
    await settles();
    stand.heard();
    const does = (all: readonly (readonly [string, object])[]): Promise<string[]> => Promise.all(all.map(([method, params]) => stand.call(method, { ...params }, page.session).then(() => "done", ({ message }: Error) => message)));
    return { stand, known, slow, does, ...page };
  };
  const OTHER = "another page has come since";

  test("what was typed or pressed for the page that they saw goes to no other one, which has come before it was their turn", async () => {
    const { stand, known, slow, does, targetId } = await seen();
    stand.navigates(targetId, slow);
    const done = does(DONE), goesOn = does(GOES_ON);
    await settles();
    expect(stand.heard()).toEqual([]);
    known.resolve(true);
    expect([await done, await goesOn]).toEqual([DONE.map(() => OTHER), GOES_ON.map(() => "done")]);
    expect(stand.heard()).toEqual(GOES_ON.map(([method]) => method));
    // they have heard of that one by now
    expect([await does(DONE), stand.heard()]).toEqual([DONE.map(() => "done"), DONE.map(([method]) => method)]);
  });

  test("nor is it lost where the page itself is still the same: only a frame in it has gone on, or Chrome had let go of it", async () => {
    const { stand, known, slow, does, targetId, real } = await seen(), methods = DONE.map(([method]) => method), all = DONE.map(() => "done");
    stand.says("Page.frameNavigated", { frame: { id: "a frame", parentId: targetId, loaderId: slow, url: slow }, type: "Navigation" }, real);
    const inPage = does(DONE);
    await settles();
    expect(stand.heard()).toEqual([]);
    known.resolve(true);
    expect([await inPage, stand.heard()]).toEqual([all, methods]);
    stand.goes(targetId);
    const back = does(DONE);
    stand.comes(targetId, SITE, undefined, `${real}-again`);
    expect([await back, stand.heard().filter((method) => methods.includes(method as typeof methods[number]))]).toEqual([all, methods]);
  });

  test("Chrome had let go of a tab, and another page stands in it as it comes again: nothing goes there that was for the one before, whenever it was asked", async () => {
    const { stand, does, targetId, real } = await seen(), methods = DONE.map(([method]) => method), asked = (): string[] => stand.heard().filter((method) => methods.includes(method as typeof methods[number]));
    // Chrome has not had it
    stand.answers = ({ method = "" }) => methods.includes(method as typeof methods[number]) ? { error: { code: -32_000, message: "No tab found for sessionId: pw-tab-2" } } : { result: {} };
    const before = does(DONE);
    await settles();
    expect(asked()).toEqual(methods);
    stand.answers = () => ({ result: {} });
    stand.goes(targetId);
    const meanwhile = does(DONE);
    stand.comes(targetId, "https://next.test/", undefined, `${real}-again`);
    expect([await before, await meanwhile, asked()]).toEqual([DONE.map(() => OTHER), DONE.map(() => OTHER), []]);
    expect([await does(DONE), asked()]).toEqual([DONE.map(() => "done"), methods]);
  });

  test("a tab is closed that has come where it may not be, and nothing of that is told", async () => {
    const stand = await new Stand().begins(), { targetId, real, session } = await stand.opens();
    stand.events(); stand.heard();
    stand.navigates(targetId, HOME);
    stand.says("Page.screencastFrame", { data: "a picture" }, real);
    const read = stand.call("Runtime.evaluate", { expression: whereScript }, session);
    read.catch(() => undefined);
    await settles();
    expect(stand.heard()).toEqual(["Target.closeTarget"]);
    expect(stand.events()).toEqual([["Target.targetDestroyed", targetId]]);
    expect(stand.empty).toBe(1);
  });

  test("a frame of another site stands still until its documents are held too", async () => {
    const stand = await new Stand().begins(), { session, real } = await stand.opens();
    const joins = (name: string, url: string): void => {
      stand.urls.set(name, url);
      stand.says("Target.attachedToTarget", { sessionId: name, targetInfo: { targetId: `f-${name}`, type: "iframe", url }, waitingForDebugger: url === "" }, real);
    };
    stand.events(); stand.heard();
    joins("one", "");
    await settles();
    expect(stand.asked.filter(({ sessionId }) => sessionId === "one").map(({ method }) => method)).toEqual(["Page.enable", "Fetch.enable", "Inspector.enable", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
    expect(stand.events()).toEqual([]);
    // whoever asks for them hears of those that are there
    await stand.call("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe" }] }, session);
    expect(stand.events()).toEqual([["Target.attachedToTarget", { sessionId: "one", targetInfo: { targetId: "f-one", type: "iframe" } }]]);
    stand.heard();
    await stand.call("Runtime.evaluate", { expression: whereScript }, "one");
    await expect(stand.call("Runtime.evaluate", { expression: "document.cookie" }, "one")).rejects.toThrow("is not for");
    expect(stand.heard()).toEqual(["Runtime.evaluate"]);
    // one that stood there before its page was held
    joins("bad", HOME);
    await settles();
    expect(stand.heard()).toContain("Target.closeTarget");
  });

  test("a frame that stood there before its page was held: until it is known that it may, nothing is told of that page", async () => {
    const answers = Promise.withResolvers<boolean>(), slow = "https://slow.test/", stand = await new Stand({ ...SITES, leads: async (url) => url === slow ? answers.promise : SITES.leads(url) }).begins(), { targetId, real } = await stand.opens();
    stand.events(); stand.heard();
    stand.urls.set("one", slow);
    stand.says("Target.attachedToTarget", { sessionId: "one", targetInfo: { targetId: "f-one", type: "iframe", url: slow }, waitingForDebugger: false }, real);
    await settles();
    stand.says("Page.screencastFrame", { data: "with that frame in it" }, real);
    expect(stand.events()).toEqual([]);
    answers.resolve(false);
    await settles();
    expect([stand.heard().includes("Target.closeTarget"), stand.events()]).toEqual([true, [["Target.targetDestroyed", targetId]]]);
  });

  test("a yes is for one document: another one at the same address, which nobody was asked for, is asked about", async () => {
    const asked: string[] = [], stand = await new Stand({ ...SITES, leads: async (url) => { asked.push(url); return SITES.leads(url); } }).begins(), { targetId, real } = await stand.opens();
    await stand.loads(targetId, SITE, FAR, real, "one");
    await settles();
    expect(asked).toEqual([SITE]);
    // that is there again, as somebody goes back
    stand.says("Page.frameNavigated", { frame: { id: targetId, loaderId: "one", url: SITE }, type: "BackForwardCacheRestore" }, real);
    await settles();
    expect(asked).toEqual([SITE]);
    // and one that the site's own worker gives
    stand.says("Page.frameNavigated", { frame: { id: targetId, loaderId: "two", url: SITE }, type: "Navigation" }, real);
    await settles();
    expect(asked).toEqual([SITE, SITE]);
  });

  test("a way that leads over an address that may be there is none to one that may not", async () => {
    const stand = await new Stand().begins(), { targetId, real } = await stand.opens();
    stand.events(); stand.heard();
    await stand.starts(targetId, SITE, real, "one");
    // the same document is led on, which Chrome asks for once more, and by plain http
    stand.says("Fetch.requestPaused", { requestId: "led on", frameId: targetId, resourceType: "Document", request: { url: PLAIN, headers: DOCUMENT } }, real);
    await settles();
    stand.tells.clear();
    // nobody has said where that has come from
    stand.says("Page.frameNavigated", { frame: { id: targetId, loaderId: "one", url: PLAIN }, type: "Navigation" }, real);
    stand.says("Page.screencastFrame", { data: "a picture" }, real);
    await settles();
    expect([stand.heard(), stand.events()]).toEqual([["Target.closeTarget"], [["Target.targetDestroyed", targetId]]]);
  });
});

describe("where a document has come from", () => {
  /** What was asked of Chrome that has to do with it, in its order. */
  const asked = (stand: Stand): [string, string | undefined][] => stand.asked.splice(0).flatMap(({ method = "", sessionId }) => /^(?:Network|Fetch)\./.test(method) ? [[method, sessionId]] : []);

  test("one of plain http is let go on as Chrome has begun to say where it comes from, and that is over as it has come", async () => {
    const stand = await new Stand().begins(), { targetId, real } = await stand.opens();
    asked(stand); stand.events();
    await stand.starts(targetId, PLAIN);
    expect(asked(stand)).toEqual([["Network.enable", real], ["Fetch.continueRequest", real]]);
    expect(stand.asked).toEqual([]);
    stand.arrives(targetId, PLAIN, FAR);
    expect(asked(stand)).toEqual([["Network.disable", real]]);
    stand.navigates(targetId, PLAIN);
    stand.says("Page.screencastFrame", { data: "a picture" }, real);
    await settles();
    // with all else that is told of it, and nothing of how it was found
    expect(stand.events().map(([method]) => method)).toEqual(["Page.frameNavigated", "Page.screencastFrame", "Target.targetInfoChanged"]);
    // with https nobody answers but who has a certificate for that name
    await stand.loads(targetId, SITE);
    await settles();
    expect(asked(stand)).toEqual([["Fetch.continueRequest", real]]);
    expect(stand.events().map(([method]) => method)).toEqual(["Page.frameNavigated", "Target.targetInfoChanged"]);
  });

  test("Chrome says that for as long as one is on its way: one that fails is over, by its own name, and one that was given up meanwhile", async () => {
    const answers = Promise.withResolvers<boolean>(), slow = "http://slow.test/", stand = await new Stand({ ...SITES, leads: async (url) => url === slow ? answers.promise : SITES.leads(url) }).begins(), { targetId, real } = await stand.opens();
    const fails = (name: string): void => stand.says("Network.loadingFailed", { requestId: name, type: "Document", errorText: "net::ERR_ABORTED" }, real);
    asked(stand);
    for (const frame of ["one", "two"]) await stand.starts(frame, `${PLAIN}${frame}`, real);
    fails("another one"); fails(`${PLAIN}one`);
    expect(asked(stand).map(([method]) => method)).toEqual(["Network.enable", "Fetch.continueRequest", "Network.enable", "Fetch.continueRequest"]);
    fails(`${PLAIN}two`);
    expect(asked(stand).map(([method]) => method)).toEqual(["Network.disable"]);
    // it leads on to https, where nothing is to be said any more
    await stand.starts(targetId, PLAIN);
    stand.says("Fetch.requestPaused", { requestId: "led on", frameId: targetId, resourceType: "Document", request: { url: SITE, headers: DOCUMENT } }, real);
    await settles();
    expect(asked(stand).map(([method]) => method)).toEqual(["Network.enable", "Fetch.continueRequest", "Network.disable", "Fetch.continueRequest"]);
    // Chrome knows nothing of it by the time that it may go on
    stand.answers = ({ method }) => method === "Fetch.continueRequest" ? { error: { code: -32_602, message: "Invalid InterceptionId." } } : { result: {} };
    await stand.starts(targetId, slow);
    answers.resolve(true);
    await settles();
    expect(asked(stand).map(([method]) => method)).toEqual(["Network.enable", "Fetch.continueRequest", "Network.disable"]);
  });

  test("a name that has led into the internet as it was asked for, and into their network as Chrome went there: the tab is closed, and nothing of it is told but why", async () => {
    for (const how of ["the page", "a frame of it", "a frame of another site"]) {
      const stand = await new Stand().begins(), { targetId, session, real } = await stand.opens();
      stand.urls.set("other", "");
      stand.says("Target.attachedToTarget", { sessionId: "other", targetInfo: { targetId: "f-other", type: "iframe", url: "" }, waitingForDebugger: true }, real);
      await settles();
      stand.events(); stand.heard();
      if (how === "the page") await stand.loads(targetId, PLAIN, NEAR); else await stand.loads("a frame", PLAIN, NEAR, how === "a frame of it" ? real : "other");
      const read = stand.call("Runtime.evaluate", { expression: whereScript }, session);
      read.catch(() => undefined);
      stand.says("Page.screencastFrame", { data: "a picture" }, real);
      stand.says("Page.downloadWillBegin", { guid: "1", suggestedFilename: "of theirs" }, real);
      await settles();
      expect([how, stand.heard()]).toEqual([how, ["Target.closeTarget"]]);
      expect([how, stand.told.splice(0).filter(({ id }) => id === undefined)]).toEqual([how, [{ method: "Target.targetDestroyed", params: { targetId, barred: "near" } }]]);
      await expect(read).rejects.toThrow("there is no such page");
    }
  });

  test("a device of theirs that leads on to another address says something by that, too: nothing of it is told. A step that Chrome takes by itself is nobody's", async () => {
    const steps = async (from: Record<string, unknown>, how = "the page") => {
      const stand = await new Stand().begins(), { targetId, real } = await stand.opens(), frameId = how === "the page" ? targetId : "a frame";
      stand.events(); stand.heard();
      await stand.starts(frameId, PLAIN, real, "one");
      stand.says("Network.requestWillBeSent", { requestId: "one", loaderId: "one", frameId, type: "Document", request: { url: `${SITE}?token=of-theirs` }, redirectResponse: { url: PLAIN, status: 302, ...from } }, real);
      stand.says("Fetch.requestPaused", { requestId: "led on", frameId, resourceType: "Document", request: { url: `${SITE}?token=of-theirs`, headers: DOCUMENT } }, real);
      await settles();
      stand.says("Page.frameNavigated", { frame: { id: frameId, loaderId: "one", url: `${SITE}?token=of-theirs`, ...how !== "the page" && { parentId: targetId } }, type: "Navigation" }, real);
      await settles();
      return [stand.events().map(([method]) => method), stand.heard()];
    };
    const comes = [["Page.frameNavigated", "Target.targetInfoChanged"], []], closes = [["Target.targetDestroyed"], ["Target.closeTarget"]];
    expect(await steps({ remoteIPAddress: FAR, remotePort: 80 })).toEqual(comes);
    // from http to https, as it knows that site
    expect(await steps({ remoteIPAddress: "", remotePort: 0 })).toEqual(comes);
    for (const how of ["the page", "a frame of it"]) expect([how, await steps({ remoteIPAddress: NEAR, remotePort: 80 }, how)]).toEqual([how, closes]);
  });

  test("a file that a link has it fetch is asked for as a document is, without a name of its own: its yes is none to the page that is on its way, and Chrome says nothing of theirs for it", async () => {
    const stand = await new Stand().begins(), { targetId, real } = await stand.opens();
    const fetches = async (requestId: string, url: string): Promise<void> => {
      stand.says("Fetch.requestPaused", { requestId, frameId: targetId, resourceType: "Document", request: { url, headers: { Referer: SITE } } }, real);
      await settles();
    };
    await stand.loads(targetId, PLAIN);
    await settles();
    asked(stand); stand.events();
    // nobody would ever know where one of plain http comes from
    for (const url of [`${SITE}file`, `${PLAIN}file`, HOME]) await fetches(url, url);
    expect(asked(stand)).toEqual([["Fetch.continueRequest", real], ["Fetch.failRequest", real], ["Fetch.failRequest", real]]);
    await stand.starts(targetId, `${PLAIN}another`);
    await fetches("a file", `${SITE}file`);
    expect(asked(stand)).toEqual([["Network.enable", real], ["Fetch.continueRequest", real], ["Fetch.continueRequest", real]]);
    stand.arrives(targetId, `${PLAIN}another`, NEAR);
    stand.navigates(targetId, `${PLAIN}another`);
    await settles();
    expect(stand.events()).toEqual([["Target.targetDestroyed", targetId]]);
  });

  test("a yes is for one site: it is none to a page of another one that has the same name", async () => {
    // the page goes on to another address while its first one is asked for, and Chrome's question for the first comes only then
    const stand = await new Stand().begins(), { targetId, real } = await stand.opens();
    stand.events();
    await stand.starts(targetId, PLAIN, real, "two");
    stand.says("Fetch.requestPaused", { requestId: "one", frameId: targetId, resourceType: "Document", request: { url: SITE, headers: DOCUMENT } }, real);
    await settles();
    stand.says("Page.frameNavigated", { frame: { id: targetId, loaderId: "two", url: PLAIN }, type: "Navigation" }, real);
    await settles();
    expect(stand.events()).toEqual([["Target.targetDestroyed", targetId]]);
  });

  test("a page of plain http goes on after a cut as it was there, and one that has come meanwhile is closed: nobody has seen from where", async () => {
    for (const now of [PLAIN, `${PLAIN}another`]) {
      const asked: string[] = [], stand = await new Stand({ ...SITES, leads: async (url) => { asked.push(url); return SITES.leads(url); } }).begins(), { targetId, session } = await stand.opens();
      await stand.loads(targetId, PLAIN);
      await settles();
      stand.events(); stand.heard();
      stand.gate.cut();
      stand.chrome = stand.connects();
      stand.there = () => { stand.comes("keeper", "about:blank"); stand.comes(targetId, now); };
      expect(await stand.gate.begins(stand.chrome, true)).toBe(true);
      await settles();
      if (now === PLAIN) {
        expect(stand.events()).toEqual([["Page.frameNavigated", PLAIN], ["Target.targetInfoChanged", PLAIN]]);
        await stand.call("Page.reload", {}, session);
        expect(asked).toEqual([PLAIN]);
      } else expect([stand.heard().includes("Target.closeTarget"), stand.events()]).toEqual([true, [["Target.targetDestroyed", targetId]]]);
    }
  });
});

describe("nobody can ask where a name leads, as in an extension", () => {
  const PRIVATE = "https://nas.test/";
  /** Chrome alone says by which address a site answers, and `asked` has who was asked for by itself. */
  const alone = async (answers: Record<string, string>): Promise<{ stand: Stand; asked: string[] }> => {
    const asked: string[] = [], stand = new Stand(sites({ answers: async (origin) => { asked.push(origin); return answers[`${origin}/`]; } }));
    return { stand: await stand.begins(), asked };
  };
  const calls = (stand: Stand, of: RegExp, real: string): unknown[] => stand.asked.flatMap(({ method = "", params, sessionId }) => sessionId === real && of.test(method) ? [[method, params]] : []);

  test("each document counts by where it has come from, with https too, and none is made there by a worker of its site", async () => {
    const { stand, asked } = await alone({}), { targetId, session, real } = await stand.opens();
    expect(calls(stand, /^Network\./, real)).toEqual([["Network.enable", expect.anything()], ["Network.setBypassServiceWorker", { bypass: true }]]);
    stand.told.length = 0;
    await stand.starts(targetId, SITE);
    expect(stand.asked.at(-1)).toMatchObject({ method: "Fetch.continueRequest" });
    stand.arrives(targetId, SITE, FAR);
    stand.navigates(targetId, SITE);
    await settles();
    expect(stand.events()).toEqual([["Page.frameNavigated", SITE], ["Target.targetInfoChanged", SITE]]);
    // it says that for as long as the page is there: without that the worker would have the next one
    expect(calls(stand, /^Network\.disable/, real)).toEqual([]);
    expect([asked, session !== real]).toEqual([[], true]);
  });

  test("one of their networks, or of a proxy there, is told to nobody, and its tab is closed: also where it stood on the way to another", async () => {
    for (const from of ["192.168.0.9", "[fd7a:115c:a1e0::1]", "127.0.0.1", "100.100.1.2"]) {
      const { stand, asked } = await alone({ [PRIVATE]: FAR }), { targetId } = await stand.opens();
      stand.told.length = 0;
      await stand.loads(targetId, PRIVATE, from);
      await settles();
      expect([from, stand.told.map(({ method, params }) => [method, params?.["barred"]]), asked]).toEqual([from, [["Target.targetDestroyed", "near"]], []]);
    }
    const { stand } = await alone({}), { targetId, real } = await stand.opens();
    stand.told.length = 0;
    await stand.starts(targetId, PRIVATE);
    stand.says("Network.requestWillBeSent", { requestId: PRIVATE, loaderId: PRIVATE, frameId: targetId, type: "Document", request: { url: SITE }, redirectResponse: { url: PRIVATE, remoteIPAddress: "10.0.0.5", remotePort: 443 } }, real);
    await settles();
    expect(stand.told.map(({ method, params }) => [method, params?.["barred"]])).toEqual([["Target.targetDestroyed", "near"]]);
  });

  test("a window whose document stands there already comes once its site has said by itself where it answers from, and nobody hears of it before", async () => {
    for (const [answer, comes] of [[FAR, true], ["192.168.0.9", false], [undefined, false]] as const) {
      const { stand, asked } = await alone(answer ? { [SITE]: answer } : {}), { targetId } = await stand.opens();
      await stand.loads(targetId, SITE);
      stand.told.length = 0;
      stand.comes("window", SITE, targetId);
      expect(stand.told).toEqual([]);
      await settles();
      expect([answer, stand.told.some(({ method }) => method === "Target.attachedToTarget"), stand.asked.some(({ method, params }) => method === "Target.closeTarget" && params!["targetId"] === "window"), asked]).toEqual([answer, comes, !comes, ["https://shop.test"]]);
    }
  });

  test("with plain http no such answer is good for one that stands there: its name may lead somewhere else by now", async () => {
    const { stand, asked } = await alone({ [PLAIN]: FAR }), { targetId } = await stand.opens();
    await stand.loads(targetId, SITE);
    await settles();
    stand.told.length = 0;
    stand.comes("window", PLAIN, targetId);
    await settles();
    expect([stand.told, stand.asked.some(({ method, params }) => method === "Target.closeTarget" && params!["targetId"] === "window"), asked]).toEqual([[], true, []]);
  });

  test("a document that another extension gives has come from nowhere: its site is asked", async () => {
    const { stand, asked } = await alone({ [SITE]: FAR }), { targetId } = await stand.opens();
    stand.told.length = 0;
    await stand.loads(targetId, SITE, "");
    await settles();
    expect([stand.events()[0], [...new Set(asked)]]).toEqual([["Page.frameNavigated", SITE], ["https://shop.test"]]);
    await stand.loads(targetId, PRIVATE, "");
    await settles();
    expect(stand.told.map(({ method, params }) => [method, params?.["barred"]]).at(-1)).toEqual(["Target.targetDestroyed", "near"]);
  });

  test("a file that a link has it fetch goes with nobody to say where it comes from: its site is asked before", async () => {
    const { stand, asked } = await alone({ [SITE]: FAR, [PRIVATE]: "10.0.0.5", [PLAIN]: FAR }), { targetId, real } = await stand.opens();
    for (const [url, goes] of [[SITE, true], [PRIVATE, false], [PLAIN, false]] as const) {
      stand.says("Fetch.requestPaused", { requestId: url, frameId: targetId, resourceType: "Document", request: { url, headers: {} } }, real);
      await settles();
      expect([url, stand.asked.findLast(({ params }) => params?.["requestId"] === url)?.method]).toEqual([url, goes ? "Fetch.continueRequest" : "Fetch.failRequest"]);
    }
    expect(asked).toEqual(["https://shop.test", "https://nas.test"]);
  });

  test("an address that was seen is good for the site that it was seen for, and for no other by the same name", async () => {
    const { stand, asked } = await alone({}), { targetId, real } = await stand.opens();
    stand.told.length = 0;
    await stand.starts(targetId, SITE, real, "one");
    stand.arrives(targetId, SITE, FAR, real, "one");
    stand.says("Page.frameNavigated", { frame: { id: targetId, loaderId: "one", url: PRIVATE }, type: "Navigation" }, real);
    await settles();
    expect([stand.told.map(({ method, params }) => [method, params?.["barred"]]), asked]).toEqual([[["Target.targetDestroyed", "near"]], ["https://nas.test"]]);
  });
});

describe("a window that a page opens", () => {
  test("it is told once it is held and all in it may be there", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens();
    stand.events();
    stand.comes("window", SITE, targetId);
    stand.says("Page.lifecycleEvent", { name: "firstPaint", frameId: "window" }, "pw-window");
    expect(stand.events()).toEqual([]);
    await settles();
    const [[first, url], ...rest] = stand.events() as [[string, unknown], ...[string, unknown][]];
    expect([first, url]).toEqual(["Target.attachedToTarget", SITE]);
    expect(rest).toEqual([["Page.frameNavigated", SITE], ["Page.lifecycleEvent", { name: "firstPaint", frameId: "window" }], ["Target.targetInfoChanged", SITE]]);
    expect([...stand.standing.made.keys()]).toEqual([targetId, "window"]);
  });

  test("one that leads home is closed, and nobody hears of it", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens();
    stand.events(); stand.heard();
    stand.comes("window", HOME, targetId);
    await settles();
    expect(stand.events()).toEqual([]);
    expect(stand.asked.filter(({ method }) => method === "Target.closeTarget").map(({ params }) => params)).toEqual([{ targetId: "window" }]);
  });

  test("its first document is on its way still, as with most: it is there at once, and that is asked about as it comes", async () => {
    for (const [url, may] of [[SITE, true], [HOME, false], [PLAIN, false]] as const) {
      const stand = await new Stand().begins(), { targetId } = await stand.opens();
      stand.events(); stand.heard();
      stand.comes("window", "", targetId);
      await settles();
      expect([url, stand.events(), stand.heard().includes("Target.closeTarget")]).toEqual([url, [["Target.attachedToTarget", ""], ["Page.frameNavigated", ""], ["Page.frameStartedLoading", { frameId: "window" }], ["Target.targetInfoChanged", ""]], false]);
      stand.navigates("window", url);
      stand.says("Page.screencastFrame", { data: "a picture" }, "pw-window");
      await settles();
      if (!may) expect(stand.told.at(-1)!.params).toEqual({ targetId: "window", barred: "near" });
      // of the last one nobody has seen where it comes from
      expect([url, stand.events().map(([method]) => method), stand.heard()]).toEqual(may ? [url, ["Page.frameNavigated", "Page.screencastFrame", "Target.targetInfoChanged"], []] : [url, ["Target.targetDestroyed"], ["Target.closeTarget"]]);
    }
  });

  test("where that is one of plain http Chrome is asked first of all to say where it comes from, which is over as it has come, or as it was there already", async () => {
    const opens = async (there: string, from?: string, navigationType = "differentDocument") => {
      const stand = await new Stand().begins(), { targetId } = await stand.opens();
      stand.events(); stand.asked.length = 0;
      stand.answers = ({ method }) => {
        // it is said as the page is first listened to, of what is on its way by then
        if (method === "Page.enable" && (there === "" || navigationType !== "differentDocument")) stand.says("Page.frameStartedNavigating", { frameId: "window", url: PLAIN, loaderId: PLAIN, navigationType }, "pw-window");
        return { result: {} };
      };
      stand.comes("window", there, targetId);
      await settles();
      const first = stand.asked.map(({ method, sessionId }) => [method, sessionId])[0], off = (): boolean => !stand.tells.has("pw-window"), before = off();
      if (from !== undefined) {
        stand.arrives("window", PLAIN, from);
        stand.navigates("window", PLAIN);
      }
      await settles();
      return [first, before, off(), stand.events().map(([method]) => method).filter((method) => method !== "Target.targetInfoChanged"), stand.asked.some(({ method }) => method === "Target.closeTarget")];
    };
    const first = ["Network.enable", "pw-window"], told = ["Target.attachedToTarget", "Page.frameNavigated"], loads = "Page.frameStartedLoading";
    expect(await opens("", FAR)).toEqual([first, false, true, [...told, loads, "Page.frameNavigated"], false]);
    expect(await opens("", NEAR)).toEqual([first, false, false, [...told, loads, "Target.targetDestroyed"], true]);
    // it was quicker than that
    expect((await opens(PLAIN)).slice(3)).toEqual([[], true]);
    // it has led on to https meanwhile
    expect(await opens(SITE)).toEqual([first, true, true, told, false]);
    // and one that goes back within it waits for nothing
    expect(await opens(SITE, undefined, "historySameDocument")).toEqual([first, true, true, told, false]);
  });

  test("one that its page has written has the address of that page, and was fetched from nowhere: it comes, and what is said of it holds for no later one", async () => {
    for (const [known, comes] of [["about:blank", true], [PLAIN, false]] as const) {
      const stand = await new Stand().begins(), { targetId } = await stand.opens(), closed = (): boolean => stand.heard().includes("Target.closeTarget");
      stand.events(); stand.heard();
      stand.known.set("pw-window", known);
      stand.comes("window", PLAIN, targetId);
      await settles();
      expect([known, stand.events().map(([method]) => method), closed()]).toEqual([known, comes ? ["Target.attachedToTarget", "Page.frameNavigated", "Target.targetInfoChanged"] : [], !comes]);
      if (!comes) continue;
      stand.known.delete("pw-window");
      stand.navigates("window", PLAIN);
      await settles();
      expect([stand.events().map(([method]) => method), closed()]).toEqual([["Target.targetDestroyed"], true]);
    }
  });

  /** Another address stands in it by the time that the one before is known: the connection was cut, or Chrome has let go of it for a moment. */
  const HELD = "https://held.test/";
  const comesAgain = async (how: "cut" | "let go of", before: string, now: string, known: boolean) => {
    const answers = Promise.withResolvers<boolean>(), stand = await new Stand({ ...SITES, leads: async (url) => url === before ? answers.promise : url === HELD || SITES.leads(url) }).begins(), { targetId } = await stand.opens();
    stand.comes("window", before, targetId);
    await settles();
    stand.events(); stand.heard();
    if (how === "cut") {
      stand.gate.cut();
      // the extension names its sessions anew for each connection, and so gives the same names again
      stand.chrome = stand.connects();
      stand.there = () => { stand.comes("keeper", "about:blank"); stand.comes(targetId, SITE); stand.comes("window", now, targetId); };
      await stand.gate.begins(stand.chrome, true);
    } else {
      stand.goes("window");
      stand.comes("window", now, targetId);
    }
    await settles();
    const first = stand.events().filter(([, what]) => what !== SITE || how === "let go of");
    answers.resolve(known);
    await settles();
    return { stand, first, then: stand.events(), closed: stand.asked.filter(({ method }) => method === "Target.closeTarget").map(({ params }) => params!["targetId"]) };
  };
  for (const how of ["cut", "let go of"] as const) {
    test(`it is ${how} while it is asked about, and another address stands in it by then: the yes to the one before is none to that`, async () => {
      const { stand, first, then, closed } = await comesAgain(how, "https://slow.test/", HOME, true);
      expect([first, then, closed]).toEqual([[], [], ["window"]]);
      // nor is it told of afterwards
      expect(await stand.call("Page.reload", {}, "window").catch(({ message }: Error) => message)).toBe("there is no such page");
    });

    test(`it is ${how} while it is asked about: a no to the one before does not close it where the next one may be`, async () => {
      const { first, then, closed } = await comesAgain(how, "https://slow.test/", HELD, false);
      expect([first, then, closed]).toEqual([[["Target.attachedToTarget", HELD], ["Page.frameNavigated", HELD], ["Target.targetInfoChanged", HELD]], [], []]);
    });
  }
});

describe("the window of its pages", () => {
  test("is kept by the empty tab that the extension comes in, which nobody hears of, and closes at the end", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens();
    expect(stand.kept.at(-1)).toEqual(["keeper", targetId]);
    await stand.call("Target.closeTarget", { targetId });
    expect([stand.empty, stand.byPerson, stand.standing.keeper]).toEqual([1, false, "keeper"]);
    stand.events(); stand.heard();
    await stand.gate.closes();
    expect(stand.asked.map(({ method, params }) => [method, params])).toEqual([["Target.closeTarget", { targetId: "keeper" }]]);
    expect([stand.events(), stand.kept.at(-1)]).toEqual([[], [undefined]]);
  });

  test("closes by the way out where it stands in a group, which would stay in the bar of their bookmarks otherwise", async () => {
    const out = Promise.withResolvers<void>(), stand = await new Stand().grouped(out.promise), { targetId } = await stand.opens();
    await stand.call("Target.closeTarget", { targetId });
    stand.asked.length = 0;
    let closed = false;
    const closes = stand.gate.closes().then(() => { closed = true; });
    await settles();
    expect([stand.asked.map(({ method, params, sessionId }) => [method, params, sessionId]), closed]).toEqual([[["Page.navigate", { url: OUT }, "pw-keeper"]], false]);
    out.resolve();
    await closes;
    expect([stand.heard(), stand.kept.at(-1)]).toEqual([["Page.navigate"], [undefined]]);
  });

  test("closes as any other tab where that way leads nowhere", async () => {
    const stand = await new Stand().grouped(Promise.reject(new Error("nobody came")));
    stand.asked.length = 0;
    await stand.gate.closes();
    expect(stand.asked.map(({ method, params }) => [method, params])).toEqual([["Page.navigate", { url: OUT }], ["Target.closeTarget", { targetId: "keeper" }]]);
  });

  test("is kept by another empty tab as the last page closes, where somebody has closed that one", async () => {
    const stand = await new Stand().grouped(), one = await stand.opens(), two = await stand.opens();
    stand.goes("keeper");
    stand.asked.length = 0;
    // one is left
    await stand.call("Target.closeTarget", { targetId: one.targetId });
    expect(stand.asked.map(({ method, params }) => [method, params])).toEqual([["Target.closeTarget", { targetId: one.targetId }]]);
    stand.asked.length = 0;
    await stand.call("Target.closeTarget", { targetId: two.targetId });
    expect(stand.asked.map(({ method, params }) => [method, params])).toEqual([["Target.createTarget", { url: "about:blank", background: true }], ["Target.closeTarget", { targetId: two.targetId }]]);
    expect([stand.standing.keeper, stand.empty, stand.byPerson]).toEqual(["made-3", 1, false]);
    // and the next page comes beside it
    await stand.opens();
  });

  test("a page that Chrome does not close just then, as somebody moves a tab there, is closed as soon as it does", async () => {
    jest.useFakeTimers();
    try {
      const stand = await new Stand().begins(), one = await stand.opens(), two = await stand.opens(), moves = "Tabs cannot be edited right now (user may be dragging a tab).";
      stand.events(); stand.heard();
      stand.moves = moves;
      const closed = stand.call("Target.closeTarget", { targetId: one.targetId }), all = stand.gate.closes();
      for (let nth = 0; nth < 2; nth += 1) {
        await settles();
        expect([stand.events(), [...stand.standing.made.keys()]]).toEqual([[], [one.targetId, two.targetId]]);
        jest.advanceTimersByTime(1_000);
      }
      stand.moves = undefined;
      await settles();
      jest.advanceTimersByTime(1_000);
      await Promise.all([closed, all]);
      expect([stand.events().map(([method]) => method), [...stand.standing.made.keys()], stand.standing.keeper]).toEqual([["Target.targetDestroyed", "Target.targetDestroyed"], [], undefined]);
    } finally { jest.useRealTimers(); }
  });

  test("closes once a tab has gone that was being made just then, and one that a page opens then goes, too", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens(), closed = (): unknown[] => stand.asked.splice(0).flatMap(({ method, params }) => method === "Target.closeTarget" ? [params!["targetId"]] : []);
    stand.made = [];
    const made = stand.opens().then(() => "it did", ({ message }: Error) => message);
    await settles();
    stand.closes = false;
    let isOver = false;
    const closes = stand.gate.closes().then(() => { isOver = true; });
    stand.comes("a window", SITE, targetId);
    await settles();
    expect([closed(), isOver]).toEqual([[targetId, "a window"], false]);
    stand.closes = true;
    stand.made[0]!();
    await closes;
    expect([closed(), await made]).toEqual([["made-2", "keeper"], "it did"]);
    // and none comes after that
    await expect(stand.opens()).rejects.toThrow("its window was closed there");
  });

  test("closes with a tab in it that is not held yet, and nothing of that is left to be looked for", async () => {
    const stand = await new Stand().begins();
    stand.answers = ({ method }) => method === "Fetch.enable" ? undefined : { result: {} };
    const made = stand.opens().then(() => "it did", ({ message }: Error) => message);
    await settles();
    await stand.gate.closes();
    expect([await made, [...stand.standing.made.keys()], stand.kept.at(-1)]).toEqual(["Detached while handling command.", [], [undefined]]);
  });

  test("is there still where it could not be closed", async () => {
    const stand = await new Stand().begins();
    stand.closes = false;
    const closing = stand.gate.closes();
    stand.chrome.end(new Error("cut"));
    await expect(closing).rejects.toThrow("cut");
    expect(stand.kept.at(-1)).toEqual(["keeper"]);
  });

  test("was closed while no page was in it: the next one would come into theirs, and does not", async () => {
    const stand = await new Stand().begins();
    stand.goes("keeper");
    expect([stand.empty, stand.byPerson, stand.kept.at(-1)]).toEqual([1, false, [undefined]]);
    stand.heard();
    await expect(stand.opens()).rejects.toThrow("its window was closed there");
    expect(stand.heard()).toEqual([]);
  });

  test("goes on without that tab, for as long as a page is there: whoever closes the last one has ended it", async () => {
    const stand = await new Stand().begins(), one = await stand.opens();
    // a second, as nothing is closed twice within that
    jest.useFakeTimers();
    try {
      stand.goes("keeper");
      jest.advanceTimersByTime(2_000);
      expect(stand.empty).toBe(0);
      stand.goes(one.targetId);
      jest.advanceTimersByTime(2_000);
    } finally { jest.useRealTimers(); }
    expect([stand.empty, stand.byPerson]).toEqual([1, true]);
  });
});

describe("Chrome lets go of a tab", () => {
  test("for a moment, as where a frame of another extension comes: it goes on, and was there all the time", async () => {
    const stand = await new Stand().begins(), { targetId, session, real } = await stand.opens();
    await stand.call("Page.setLifecycleEventsEnabled", { enabled: true }, session);
    await stand.call("Emulation.setDeviceMetricsOverride", { width: 900, height: 700, deviceScaleFactor: 1, mobile: false }, session);
    await stand.loads(targetId, SITE);
    stand.answers = ({ method, params }) => method === "Page.captureScreenshot" || params?.["text"] === "had" ? undefined : params?.["text"] === "not had" ? { error: { code: -32_000, message: "No tab found for sessionId: pw-tab-2" } } : { result: {} };
    const [had, picture, notHad] = [stand.call("Input.insertText", { text: "had" }, session), stand.call("Page.captureScreenshot", { format: "png" }, session), stand.call("Input.insertText", { text: "not had" }, session)];
    picture.catch(() => undefined);
    stand.events();
    await settles();
    stand.goes(targetId);
    expect(await had).toEqual({});
    await expect(picture).rejects.toThrow("Detached");
    stand.heard();
    const later = stand.call("Page.reload", {}, session);
    await settles();
    expect([stand.events(), stand.heard()]).toEqual([[], []]);
    stand.answers = () => ({ result: {} });
    stand.comes(targetId, SITE, undefined, `${real}-again`);
    stand.says("Page.lifecycleEvent", { name: "load", frameId: targetId }, `${real}-again`);
    await Promise.all([notHad, later]);
    await settles();
    expect(stand.asked.filter(({ method = "" }) => !/^(?:Fetch|Inspector|Target)/.test(method)).map(({ method, sessionId }) => [method, sessionId])).toEqual(
      ["Page.enable", "Page.setLifecycleEventsEnabled", "Emulation.setDeviceMetricsOverride", "Page.getFrameTree", "Input.insertText", "Page.reload"].map((method) => [method, `${real}-again`]));
    expect(stand.events().map(([method]) => method)).toEqual(["Page.frameNavigated", "Page.lifecycleEvent", "Page.loadEventFired", "Page.frameStoppedLoading", "Target.targetInfoChanged"]);
  });

  test("and once more before it is known whether what stood in it may be there: nobody hears what came of that", async () => {
    const known = Promise.withResolvers<boolean>(), slow = "https://slow.test/";
    const stand = await new Stand({ ...SITES, leads: async (url) => url === slow ? known.promise : SITES.leads(url) }).begins(), { targetId, real } = await stand.opens();
    stand.events();
    stand.goes(targetId);
    stand.comes(targetId, slow, undefined, `${real}-again`);
    await settles();
    stand.says("Page.screencastFrame", { data: "what may not be seen", sessionId: 1 }, `${real}-again`);
    stand.goes(targetId);
    stand.comes(targetId, SITE);
    await settles();
    expect(stand.events().map(([method]) => method)).toEqual(["Page.frameNavigated", "Target.targetInfoChanged"]);
    known.resolve(false);
    await settles();
    expect([stand.events(), [...stand.standing.made.keys()]]).toEqual([[], [targetId]]);
  });

  test("for good, as somebody closes it", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens();
    stand.events();
    stand.goes(targetId);
    expect(stand.events()).toEqual([]);
    await stand.emptied.promise;
    expect([stand.events(), stand.empty, stand.byPerson, [...stand.standing.made.keys()]]).toEqual([[["Target.targetDestroyed", targetId]], 1, false, []]);
  });

  test("for as long as it shows a warning there in place of the page, as of a wrong certificate: whatever is asked fails, so that tab is closed, and it is told why", async () => {
    const stand = await new Stand().begins(), { targetId, session, real } = await stand.opens(), other = await stand.opens(), read = { expression: whereScript };
    stand.events(); stand.heard();
    stand.answers = ({ sessionId }) => sessionId === real ? { error: { code: -32_000, message: "Cannot attach to this target." } } : { result: {} };
    await expect(stand.call("Runtime.evaluate", read, session)).rejects.toThrow("Cannot attach");
    await settles();
    expect(stand.heard().filter((method) => method !== "Runtime.evaluate")).toEqual(["Target.closeTarget"]);
    expect(stand.told.splice(0).filter(({ id }) => id === undefined)).toEqual([{ method: "Target.targetDestroyed", params: { targetId, barred: "warned" } }]);
    await expect(stand.call("Runtime.evaluate", read, other.session)).resolves.toEqual({});
  });

  test("of all of them, by \"Cancel\" in Chrome's own bar: they end at once, and stay the person's", async () => {
    const stand = await new Stand().begins(), one = await stand.opens(), two = await stand.opens();
    stand.events(); stand.heard();
    stand.goes(one.targetId); stand.goes("keeper"); stand.goes(two.targetId);
    expect(stand.events()).toEqual([["Target.targetDestroyed", one.targetId], ["Target.targetDestroyed", two.targetId]]);
    stand.comes(one.targetId, SITE);
    await settles();
    expect([stand.heard(), [...stand.standing.made.keys()], stand.empty, stand.byPerson]).toEqual([[], [], 1, true]);
  });

  test("a page that has crashed is closed, and one that asks whether it is to be left goes all the same", async () => {
    const stand = await new Stand().begins(), one = await stand.opens(), two = await stand.opens();
    stand.events(); stand.heard();
    stand.says("Inspector.targetCrashed", {}, one.real);
    await settles();
    expect([stand.heard(), stand.events()]).toEqual([["Target.closeTarget"], [["Target.targetDestroyed", one.targetId]]]);
    stand.closes = false;
    const asks = { type: "beforeunload", message: "", url: SITE };
    stand.says("Page.javascriptDialogOpening", asks, two.real);
    expect(stand.events()).toEqual([["Page.javascriptDialogOpening", asks]]);
    const closes = stand.gate.closes();
    stand.says("Page.javascriptDialogOpening", asks, two.real);
    expect(stand.asked.at(-1)).toMatchObject({ method: "Page.handleJavaScriptDialog", params: { accept: true }, sessionId: two.real });
    stand.goes(two.targetId);
    await closes;
    expect(stand.events()).toEqual([["Target.targetDestroyed", two.targetId]]);
  });
});

describe("the connection is cut", () => {
  test("a page goes on with the next one, and what it is asked meanwhile fails at once", async () => {
    const stand = await new Stand().begins(), one = await stand.opens(), two = await stand.opens();
    stand.urls.set(one.real, SITE);
    stand.events(); stand.heard();
    stand.gate.cut();
    for (const asks of [stand.call("Page.reload", {}, one.session), stand.opens()]) await expect(asks).rejects.toThrow("is not reached just now");
    expect([stand.heard(), stand.events()]).toEqual([[], []]);
    stand.chrome = stand.connects();
    stand.there = () => { stand.comes("keeper", "about:blank"); stand.comes(one.targetId, SITE); };
    expect(await stand.gate.begins(stand.chrome, true)).toBe(true);
    await settles();
    // the other one was closed meanwhile
    expect(stand.events().map(([method, what]) => [method, what])).toEqual(expect.arrayContaining([["Target.targetDestroyed", two.targetId], ["Page.frameNavigated", SITE]]));
    expect([stand.standing.keeper, [...stand.standing.made.keys()]]).toEqual(["keeper", [one.targetId]]);
    await stand.call("Page.reload", {}, one.session);
    expect(stand.heard()).toContain("Page.reload");
  });

  test("the extension gives its names out anew: each page is known by its tab, and one that was closed meanwhile is over, whoever has its name by then", async () => {
    const back = async (...there: ("one" | "two")[]) => {
      const stand = await new Stand().begins(), pages = { one: await stand.opens(), two: await stand.opens() }, names = [pages.one.real, pages.two.real];
      stand.events();
      stand.gate.cut();
      stand.chrome = stand.connects();
      stand.there = () => { stand.comes("keeper", "about:blank"); for (const [nth, one] of there.entries()) stand.comes(pages[one].targetId, `${SITE}${one}`, undefined, names[nth]); };
      await stand.gate.begins(stand.chrome, true);
      await settles();
      const over = stand.events().filter(([method]) => method === "Target.targetDestroyed").map(([, id]) => id === pages.one.targetId ? "one" : "two"), stands = [];
      for (const one of there) stands.push(((await stand.call("Target.getTargetInfo", { targetId: pages[one].targetId }))["targetInfo"] as { url: string }).url);
      return [over, stands];
    };
    expect(await back("two", "one")).toEqual([[], [`${SITE}two`, `${SITE}one`]]);
    expect(await back("two")).toEqual([["one"], [`${SITE}two`]]);
  });

  test("a yes to where a page went before is none to where it goes after that, by the same name and number", async () => {
    const [before, after] = [Promise.withResolvers<boolean>(), Promise.withResolvers<boolean>()], first = "https://slow.test/";
    const stand = await new Stand({ ...SITES, leads: async (url) => url === first ? before.promise : url === HOME ? after.promise : SITES.leads(url) }).begins(), { targetId, real } = await stand.opens();
    const goes = (url: string): Promise<void> => stand.starts(targetId, url, real, "interception-job-1.0");
    await goes(first);
    stand.gate.cut();
    stand.chrome = stand.connects();
    stand.there = () => { stand.comes("keeper", "about:blank"); stand.comes(targetId, SITE); };
    await stand.gate.begins(stand.chrome, true);
    await settles();
    await goes(HOME);
    stand.asked.length = 0;
    before.resolve(true);
    await settles();
    expect(stand.asked).toEqual([]);
    after.resolve(false);
    await settles();
    expect(stand.asked.map(({ method }) => method)).toEqual(["Fetch.failRequest"]);
  });

  test("a window that opens meanwhile has the page in its size as that goes on, and nothing of the size before", async () => {
    const stand = await new Stand().begins(), { targetId, session } = await stand.opens(), metrics = { width: 559, height: 709, deviceScaleFactor: 2, mobile: false } as const;
    // drawn smaller on a screen that has more dots
    await stand.call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, scale: 0.5, dontSetVisibleSize: true }, session);
    await stand.call("Emulation.setVisibleSize", { width: 640, height: 400 }, session);
    await stand.call("Page.startScreencast", { format: "jpeg", quality: 80 }, session);
    stand.gate.cut();
    stand.heard();
    await stand.call("Emulation.setDeviceMetricsOverride", metrics, session);
    await expect(stand.call("Emulation.setDeviceMetricsOverride", { ...metrics, mobile: true }, session)).rejects.toThrow("with that");
    expect(stand.heard()).toEqual([]);
    stand.chrome = stand.connects();
    stand.there = () => { stand.comes("keeper", "about:blank"); stand.comes(targetId, SITE); };
    await stand.gate.begins(stand.chrome, true);
    await settles();
    expect(stand.asked.filter(({ method = "" }) => /^Emulation|Screencast$/.test(method)).map(({ method, params }) => [method, params])).toEqual([["Emulation.setDeviceMetricsOverride", metrics], ["Page.startScreencast", { format: "jpeg", quality: 80 }]]);
  });

  test("the next one has nothing of it, as where the extension has not heard of the cut yet: its pages wait on", async () => {
    const stand = await new Stand().begins(), { targetId, session } = await stand.opens();
    stand.events(); stand.heard();
    stand.gate.cut();
    stand.chrome = stand.connects();
    stand.there = () => { stand.comes("its own", "about:blank"); };
    expect(await stand.gate.begins(stand.chrome, true)).toBe(false);
    await settles();
    expect(stand.asked.filter(({ method }) => method === "Target.closeTarget").map(({ params }) => params)).toEqual([{ targetId: "its own" }]);
    expect([stand.events(), stand.empty, stand.standing.keeper, [...stand.standing.made.keys()]]).toEqual([[], 0, "keeper", [targetId]]);
    await expect(stand.call("Page.reload", {}, session)).rejects.toThrow("is not reached just now");
    // tabs that they have put there themselves stay
    stand.chrome = stand.connects();
    stand.heard();
    stand.there = () => { for (const id of ["theirs", "their other"]) stand.comes(id, SITE); };
    expect(await stand.gate.begins(stand.chrome, true)).toBe(false);
    expect(stand.heard()).toEqual(["Target.setAutoAttach"]);
  });

  test("the window that kept its pages was closed meanwhile, but a page was taken out of it before: that goes on", async () => {
    const stand = await new Stand().begins(), { targetId, session } = await stand.opens();
    stand.gate.cut();
    stand.chrome = stand.connects();
    stand.there = () => { stand.comes(targetId, SITE); };
    expect(await stand.gate.begins(stand.chrome, true)).toBe(true);
    await settles();
    expect(stand.standing.keeper).toBeUndefined();
    await stand.call("Page.reload", {}, session);
    // the next one comes beside it
    await stand.opens();
  });

  test("nothing comes from there for a while: what is asked fails at once, and all goes on afterwards", async () => {
    const stand = await new Stand().begins(), { session } = await stand.opens();
    stand.events(); stand.heard();
    stand.gate.quiet(true);
    for (const asks of [stand.call("Page.reload", {}, session), stand.opens()]) await expect(asks).rejects.toThrow("is not reached just now");
    expect([stand.heard(), stand.events()]).toEqual([[], []]);
    // a size is not waited for, and is there by then
    stand.answers = () => undefined;
    await stand.call("Emulation.setDeviceMetricsOverride", { width: 559, height: 709, deviceScaleFactor: 2, mobile: false }, session);
    expect(stand.heard()).toEqual(["Emulation.setDeviceMetricsOverride"]);
    stand.answers = () => ({ result: {} });
    stand.gate.quiet(false);
    await stand.call("Page.reload", {}, session);
    expect(stand.heard()).toEqual(["Page.reload"]);
  });

  test("a page that ends meanwhile is over at once, and closed as soon as there is another one", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens();
    stand.events(); stand.heard();
    stand.gate.cut();
    await stand.call("Target.closeTarget", { targetId });
    expect([stand.events(), stand.empty, stand.byPerson, [...stand.standing.made.keys()]]).toEqual([[["Target.targetDestroyed", targetId]], 1, false, [targetId]]);
    stand.chrome = stand.connects();
    stand.there = () => { stand.comes("keeper", "about:blank"); stand.comes(targetId, SITE); };
    expect(await stand.gate.begins(stand.chrome, true)).toBe(true);
    await settles();
    expect(stand.asked.filter(({ method }) => method === "Target.closeTarget").map(({ params }) => params)).toEqual([{ targetId }]);
    expect([stand.events(), [...stand.standing.made.keys()]]).toEqual([[], []]);
  });

  test("where no other one comes a page is over, and its tab is closed as soon as there is one", async () => {
    const stand = await new Stand().begins(), { targetId } = await stand.opens();
    stand.events();
    stand.gate.cut();
    stand.gate.gives();
    expect([stand.events(), stand.empty, [...stand.standing.made.keys()]]).toEqual([[["Target.targetDestroyed", targetId]], 1, [targetId]]);
  });

  test("a tab is closed that a server before this one had left there, and no other", async () => {
    const stand = new Stand();
    stand.standing.made.set("left", true).set("long gone", true);
    stand.there = () => { for (const id of ["left", "theirs"]) stand.comes(id, SITE); };
    await stand.gate.begins();
    await settles();
    expect(stand.asked.filter(({ method }) => method === "Target.closeTarget").map(({ params }) => params)).toEqual([{ targetId: "left" }]);
    expect([...stand.standing.made.keys()]).toEqual([]);
    expect(stand.events()).toEqual([]);
  });
});
