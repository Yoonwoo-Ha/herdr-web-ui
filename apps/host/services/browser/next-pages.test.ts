import { expect, it, jest, spyOn } from "bun:test";
import { join } from "node:path";
import { OWN_CHROME, type OwnChrome, type Question } from "../../../../packages/wire/v1.ts";
import type { Deed, Pages } from "../../../../packages/api/browser.ts";
import { type AgentAction, type ControlFrame, PERSON_HOLD_MS, PERSON_WRITE_MS } from "../../../../packages/protocol/browser-control.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { chromesAs, pagesAs } from "../../herdr-core/next.ts";
import { BrowserControls } from "./browser-control.ts";
import { type BrowserPanelRefused, BrowserPanels } from "./browser-panels.ts";
import { type ControlledPage, NotStarted, type OpenPage, type PageWindow } from "./controlled-page.ts";
import { inputOf, nextPages } from "./next-pages.ts";
import type { OpenField, PagePick } from "./page-fields.ts";
import type { InputCall } from "./page-input.ts";
import { fakePage } from "./page-wire.test-helpers.ts";
import { pane, roster } from "./roster.test-helpers.ts";

const SITE = "https://example.com/";
/** What it comes to on a page of 700 by 500, on a PC that is no Mac or on one. */
const done = (deed: Parameters<typeof inputOf>[0], mac = false): Record<string, unknown> => {
  const [method, params] = inputOf(deed, { width: 700, height: 500 }, mac);
  return { method: method.slice("Input.".length), ...params };
};
const pointer = { type: "pointer", x: 0.5, y: 0.5, button: 0, buttons: 0, clicks: 0 } as const;
const key = (named: string, code: string, number: number, more: Partial<Extract<Deed, { type: "key" }>> = {}) => ({ type: "key", do: "down", key: named, code, number, ...more }) as const;

it("has the mouse where it is on the picture, with the buttons that are down and what is held with it", () => {
  const at = { method: "dispatchMouseEvent", x: 350, y: 250, modifiers: 0 };
  expect(done({ ...pointer, do: "move" })).toEqual({ ...at, type: "mouseMoved", buttons: 0, button: "none" });
  // what is dragged over the page is drawn along by the button that is down, which a browser counts otherwise than the one it names
  for (const [buttons, button] of [[1, "left"], [2, "right"], [4, "middle"]] as const) expect(done({ ...pointer, do: "move", buttons })).toMatchObject({ buttons, button });
  expect(done({ ...pointer, do: "down", buttons: 1, clicks: 2, held: ["shift", "ctrl"] })).toEqual({ ...at, type: "mousePressed", buttons: 1, button: "left", clickCount: 2, modifiers: 10 });
  expect(done({ ...pointer, do: "up", button: 2, clicks: 1 })).toEqual({ ...at, type: "mouseReleased", buttons: 0, button: "right", clickCount: 1 });
  // its last pixel is the edge of it: beyond that is no page
  expect(done({ ...pointer, do: "move", x: 1, y: 1 })).toMatchObject({ x: 699, y: 499 });
  expect(done({ type: "wheel", x: 0, y: 0.1, across: -3, down: 120, held: ["alt"] })).toEqual({ ...at, type: "mouseWheel", x: 0, y: 50, deltaX: -3, deltaY: 120, modifiers: 1 });
});

it("types what a key writes, and nothing where it is a shortcut, goes up or writes nothing", () => {
  expect(done(key("a", "KeyA", 65))).toEqual({ method: "dispatchKeyEvent", type: "keyDown", key: "a", code: "KeyA", modifiers: 0, windowsVirtualKeyCode: 65, isKeypad: false, text: "a", unmodifiedText: "a" });
  expect(done(key("A", "KeyA", 65, { held: ["shift"], again: true }))).toMatchObject({ type: "keyDown", text: "A", modifiers: 8, autoRepeat: true });
  expect(done(key("Enter", "NumpadEnter", 13))).toMatchObject({ type: "keyDown", text: "\r", isKeypad: true });
  // one letter, though it has two halves
  expect(done(key("𝒂", "KeyA", 65))).toMatchObject({ type: "keyDown", text: "𝒂" });
  for (const deed of [key("a", "KeyA", 65, { do: "up" }), key("Tab", "Tab", 9), key("Dead", "BracketLeft", 219), key("a", "KeyA", 65, { held: ["command"] }), key("a", "KeyA", 65, { held: ["alt", "shift"] })]) {
    const params = done(deed);
    expect([params["type"], "text" in params, "commands" in params]).toEqual([deed.do === "up" ? "keyUp" : "rawKeyDown", false, false]);
  }
  expect(done({ type: "text", text: "안녕\n" })).toEqual({ method: "insertText", text: "안녕\n" });
  expect(done({ type: "composing", text: "하" })).toEqual({ method: "imeSetComposition", text: "하", selectionStart: 1, selectionEnd: 1 });
});

it("takes the key for shortcuts for the one the PC has, and does with it where somebody writes what their own keyboard does", () => {
  const all = key("a", "KeyA", 65, { held: ["command"] });
  expect([done(all)["modifiers"], done(all)["commands"], done(all, true)["modifiers"], done(all, true)["commands"]]).toEqual([2, undefined, 4, ["selectAll"]]);
  const left = ["ArrowLeft", "ArrowLeft", 37] as const, back = ["Backspace", "Backspace", 8] as const;
  // a Mac's keyboard, and another one with a PC that is a Mac
  for (const [[named, code, number], held, mac, other] of [
    [left, ["command"], "moveToLeftEndOfLine", "moveWordLeft"], [left, ["command", "shift"], "moveToLeftEndOfLineAndModifySelection", "moveWordLeftAndModifySelection"],
    [left, ["alt"], "moveWordLeft", undefined], [left, ["shift", "alt"], "moveWordLeftAndModifySelection", undefined],
    [back, ["command"], "deleteToBeginningOfLine", "deleteWordBackward"], [back, ["alt"], "deleteWordBackward", undefined], [["Delete", "Delete", 46], ["alt"], "deleteWordForward", undefined],
    [["z", "KeyZ", 90], ["command"], "undo", "undo"], [["Z", "KeyZ", 90], ["shift", "command"], "redo", "redo"],
    // the letter on another layout, whose key is that of another letter on this one
    [["a", "KeyQ", 65], ["command"], "selectAll", "selectAll"], [["q", "KeyA", 81], ["command"], undefined, undefined],
    // the browser knows by itself what these do, or they do nothing
    [left, [], undefined, undefined], [left, ["alt", "command"], undefined, undefined], [["A", "KeyA", 65], ["command", "shift"], undefined, undefined],
  ] as const) {
    const does = (more: Partial<Extract<Deed, { type: "key" }>>, pc: boolean) => done(key(named, code, number, { held: [...held], ...more }), pc)["commands"], says = (name?: string) => name === undefined ? undefined : [name];
    expect([named, held, does({ mac: true }, true), does({ mac: true }, false), does({}, true), does({}, false), does({ mac: true, do: "up" }, true)]).toEqual([named, held, says(mac), says(mac), says(other), undefined, undefined]);
  }
});

/** A PC with the panes `w1:p1` and `w1:p2`, its pages as the new screens have them, and what each was given to do. Nobody is at work in the first one until it `is` so. */
async function pcOf(dir: string, open?: OpenPage) {
  const its = pane("w1:p1", "w1:t1", "term-a"), is = (agent_status: "idle" | "working"): void => { Object.assign(its, { agent: "claude", agent_status }); };
  let clock = 1_000;
  const machines = [{ id: "local", name: "local", kind: "local" as const, enabled: true, state: "connected" as const, error: null, snapshot: roster([its, pane("w1:p2", "w1:t2", "term-b")]) }];
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines }), sent: string[] = [], calls: InputCall[] = [];
  let draw: ((frame: ControlFrame, at?: string, document?: string) => void) | undefined;
  const openPage: OpenPage = async ({ onFrame }) => {
    draw = onFrame;
    let url = "about:blank";
    const go: ControlledPage["go"] = async (to) => { sent.push(typeof to === "string" ? to : `go ${to.url}`); if (typeof to === "object") ({ url } = to); };
    return fakePage(url, (line) => sent.push(line), { url: () => url, go, navigate: async (to) => { sent.push(`navigate ${to}`); url = to; }, way: () => ({ loading: false, back: true, forward: false }), input: async (given) => { calls.push(...given); } });
  };
  const controls = new BrowserControls({ panels, machines: () => machines, openPage: open ?? openPage, now: () => clock });
  return { panels, controls, sent, calls, is, tick: (ms: number): void => { clock += ms; }, pages: nextPages(controls), draws: (picture: string, document?: string) => draw?.({ data: `data:image/jpeg;base64,${Buffer.from(picture).toString("base64")}`, width: 1280, height: 800 }, undefined, document) };
}
/** Why it could not be done; anything else that was answered as it was. */
const why = async (pages: Pages, deed: Deed, pane = "w1:p1", within?: string, by: object = pages) => { const answer = await pages.does(pane, deed, by, within); return answer?.type === "failed" ? answer.why : answer; };
const turns = async (): Promise<void> => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); };

it("tells a person by its name which browser did not start, and names none where there is none", () => withTempDir("ovis-pages-", async (dir) => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    for (const [at, error, name] of [["one", new NotStarted("Brave", "it ended at once"), { name: "Brave" }], ["none", new Error("no Chrome, Chromium, Edge or Brave found"), {}]] as const) {
      const { pages } = await pcOf(join(dir, at), async () => { throw error; });
      expect(await pages.does("w1:p1", { type: "open", url: SITE }, pages)).toEqual({ type: "failed", why: "browser", ...name });
    }
  } finally { warn.mockRestore(); }
}));

it("shows the page beside a pane as it is, its picture once for all, and one that is being opened as on its way", () => withTempDir("ovis-pages-", async (dir) => {
  const opening = Promise.withResolvers<ControlledPage>();
  const slow = nextPages((await pcOf(join(dir, "slow"), () => opening.promise)).controls), asked = why(slow, { type: "open", url: SITE });
  for (let turn = 0; turn < 50 && slow.of("w1:p1") === null; turn++) await Promise.resolve();
  expect(slow.of("w1:p1")).toMatchObject({ held: true, page: { url: "", title: "", loading: true, taken: true, driven: false }, picture: null });
  opening.resolve(fakePage("about:blank", () => undefined, { title: () => "about:blank" }));
  expect(await asked).toBeUndefined();
  expect(slow.of("w1:p1")).toMatchObject({ page: { url: "", title: "", loading: false } });

  const { pages, draws } = await pcOf(dir);
  let changes = 0;
  pages.listen(() => { changes += 1; });
  expect(pages.of("w1:p1")).toBeNull();
  expect(await why(pages, { type: "open", url: SITE })).toBeUndefined();
  const { id } = pages.of("w1:p1")!;
  expect(pages.of("w1:p1")).toEqual({ id, held: true, page: { url: SITE, title: "App", wide: 1280, loading: false, back: true, forward: false, shared: true, taken: true, waits: undefined, driven: false, shape: undefined, front: "target-1", blank: true }, acts: [], picture: null });
  expect(pages.of("w1:p2")).toBeNull();
  const before = changes;
  draws("one");
  expect(changes).toBeGreaterThan(before);
  const { picture } = pages.of("w1:p1")!;
  expect(Buffer.from(picture!).toString()).toBe("one");
  expect(pages.of("w1:p1")).toMatchObject({ page: { front: "target-1", blank: undefined }, drawnIn: "target-1" });
  expect(pages.of("w1:p1")!.picture).toBe(picture);
  draws("two", "document-0");
  expect(Buffer.from(pages.of("w1:p1")!.picture!).toString()).toBe("two");
  // of the page that was there before, though another one has come
  expect(pages.of("w1:p1")).toMatchObject({ page: { document: "document-0" }, past: true });
  // it goes on, and this one is still of where it was, until the next
  expect(await why(pages, { type: "open", url: `${SITE}next` })).toBeUndefined();
  expect(pages.of("w1:p1")!.page).toMatchObject({ url: `${SITE}next`, pictured: SITE });
  draws("three", "document-1");
  expect(pages.of("w1:p1")).toMatchObject({ page: { pictured: undefined, document: "document-1" }, past: undefined });
}));

it("does what a person does there, whoever has the page, and has it be theirs with that", () => withTempDir("ovis-pages-", async (dir) => {
  const { panels, controls, sent, calls, pages, is } = await pcOf(dir), other = "https://example.com/other";
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE });
  is("working");
  const { key: its } = await controls.start(id, "w1:p1");
  await pages.size(id, { width: 700, height: 500, sharpness: 2 });
  const click = { ...pointer, do: "down", buttons: 1, clicks: 1 } as const, wheel = { type: "wheel", x: 0.5, y: 0.5, across: 0, down: 120 } as const, taken = (): boolean => pages.of("w1:p1")!.page.taken;
  sent.length = 0;
  // what begins nothing takes the page from no agent at work there, nor does it reach that: a mouse that goes over it, what ends somewhere else, a key that holds another one, and an address, which says so before
  for (const deed of [{ ...pointer, do: "move" }, { ...pointer, do: "up" }, key("a", "KeyA", 65, { do: "up" }), key("Meta", "MetaLeft", 91), { type: "composing", text: "" }, { type: "open", url: other }] as const) expect([deed, await why(pages, deed), taken()]).toEqual([deed, undefined, false]);
  expect([sent, calls]).toEqual([[], []]);
  for (const [deed, does, goes] of [
    // where it is on the page by the size that this one has now
    [click, [inputOf(click, { width: 700, height: 500 })], []], [wheel, [inputOf(wheel, { width: 700, height: 500 })], []], [key("a", "KeyA", 65), [inputOf(key("a", "KeyA", 65), { width: 700, height: 500 })], []],
    [{ type: "text", text: "Kim" }, [["Input.insertText", { text: "Kim" }]], []], [{ type: "composing", text: "ㄱ" }, [inputOf({ type: "composing", text: "ㄱ" }, { width: 700, height: 500 })], []],
    [{ type: "back" }, [], ["back"]], [{ type: "forward" }, [], ["forward"]], [{ type: "reload" }, [], ["reload"]], [{ type: "use" }, [], []],
  ] as [Deed, InputCall[], string[]][]) {
    expect([deed, await why(pages, deed), taken(), calls.splice(0), sent.splice(0)]).toEqual([deed, undefined, true, does, goes]);
    // given back in the middle of a press, whose button comes up nowhere
    await why(pages, { type: "give" });
    sent.length = 0;
    expect([deed, await why(pages, { ...pointer, do: "up" }), taken(), calls]).toEqual([deed, undefined, false, []]);
  }
  await why(pages, { type: "use" });
  await why(pages, { type: "open", url: other });
  expect([sent, pages.of("w1:p1")]).toMatchObject([[`go ${other}`], { id, held: true, page: { taken: true, driven: true } }]);
  await why(pages, { type: "give" });
  // its agent is done with it, and nobody knows whether the one there now is the same; one that they leave to it is told as before
  controls.endByAgent(id, its);
  expect(pages.of("w1:p1")).toMatchObject({ id, held: false, page: { taken: false, driven: false, other: true } });
  await why(pages, wheel);
  await why(pages, { type: "give" });
  expect(pages.of("w1:p1")!.page).toMatchObject({ taken: false, other: true });
  await why(pages, click);
  await why(pages, { type: "give" });
  expect(pages.of("w1:p1")!.page).toMatchObject({ taken: false, driven: false, other: undefined });
  await why(pages, { type: "close" });
  expect([pages.of("w1:p1"), panels.list()]).toEqual([null, []]);
}));

it("has the first thing that a person does in a page come there after what its agent sent last, and the next ones behind that", () => withTempDir("ovis-pages-", async (dir) => {
  const did: string[] = [], turned = Promise.withResolvers<void>(), { panels, controls, pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { input: async ([call]) => { const [method, { type = method }] = call!; did.push(type as string); if (type === "mouseWheel") await turned.promise; } }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), { key: its } = await controls.start(id, "w1:p1");
  const scrolls = controls.act(id, its, { kind: "scroll", dy: 100 }).catch((error: unknown) => error);
  await turns();
  const all = [{ ...pointer, do: "down", buttons: 1, clicks: 1 }, { ...pointer, do: "up", clicks: 1 }, { type: "text", text: "a" }] as const, done = all.map((deed) => why(pages, deed));
  await turns();
  // Chrome would do a press before a wheel that it has not handed over yet
  expect([pages.of("w1:p1")!.page.taken, did]).toEqual([true, ["mouseWheel"]]);
  turned.resolve();
  await Promise.all(done);
  expect([did, await scrolls]).toMatchObject([["mouseWheel", "mousePressed", "mouseReleased", "Input.insertText"], { code: "browser_control_paused" }]);
}));

it("does nothing in the page that they did in an earlier time of theirs, where it took nothing for so long that its agent has gone on there since", () => withTempDir("ovis-pages-", async (dir) => {
  const did: string[] = [], stuck = Promise.withResolvers<void>(), { panels, controls, pages, tick } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { input: async ([call]) => { const [method, { type = method, text, key = text }] = call!; did.push([type, key].filter(Boolean).join(" ")); if (type === "mouseWheel") await stuck.promise; } }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), { key: its } = await controls.start(id, "w1:p1"), does = (action: AgentAction): Promise<unknown> => controls.act(id, its, action).then(({ kind }) => kind, (error: BrowserPanelRefused) => error.code);
  const scrolls = does({ kind: "scroll", dy: 100 });
  await turns();
  const earlier = why(pages, { type: "text", text: "earlier" });
  expect(await scrolls).toBe("browser_control_paused");
  tick(PERSON_WRITE_MS);
  expect([await does({ kind: "press", key: "Tab" }), await does({ kind: "press", key: "Tab" })]).toEqual(["browser_page_used", "done"]);
  await why(pages, { type: "text", text: "later" });
  stuck.resolve();
  await earlier;
  // the caret is in another field by now
  expect(did.filter((one) => one.startsWith("Input.insertText"))).toEqual(["Input.insertText later"]);
}));

it("has the mouse go over a page that nobody is at work in as over any, and tells what it looks like there, and takes it from nobody with that", () => withTempDir("ovis-pages-", async (dir) => {
  const moved: string[] = [], { panels, controls, pages, is } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { input: async ([call]) => { moved.push(call![1]["type"] as string); }, evaluate: async () => "pointer" }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), goes = async (): Promise<unknown[]> => { await why(pages, { ...pointer, do: "move" }); await turns(); const { taken, shape } = pages.of("w1:p1")!.page; return [moved.splice(0), taken, shape]; };
  is("idle");
  await controls.start(id, "w1:p1");
  expect(await goes()).toEqual([["mouseMoved"], false, "pointer"]);
  is("working");
  expect(await goes()).toEqual([[], false, undefined]);
}));

it("keeps the page theirs for ten seconds after a press, twice as long after a letter, three after a turn of its wheel, and for longer while they are in the middle of something", () => withTempDir("ovis-pages-", async (dir) => {
  const place = { x: 0.1, y: 0.2, width: 0.3, height: 0.05 }, pick: PagePick = { ...place, kind: "list", value: "0", options: [{ label: "one" }] };
  let lists = false;
  const { panels, controls, pages, tick } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { opened: async () => lists ? { pick, choose: async () => undefined } : null }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), down = { ...pointer, do: "down", buttons: 1, clicks: 1 } as const, up = { ...pointer, do: "up", clicks: 1 } as const;
  await controls.start(id, "w1:p1");
  /** How long it is theirs after all of that, in seconds. */
  const lasts = async (...deeds: Deed[]): Promise<number> => {
    for (const deed of deeds) await why(pages, deed);
    await turns();
    for (let seconds = 0; seconds < 100; seconds++) { if (!pages.of("w1:p1")!.page.taken) return seconds; tick(1_000); }
    return Infinity;
  };
  const wheel = { type: "wheel", x: 0, y: 0, across: 0, down: 1 } as const, over = { ...pointer, do: "move" } as const;
  expect(PERSON_HOLD_MS).toBe(10_000);
  expect([await lasts(down, up), await lasts(wheel), await lasts(down, up, wheel)]).toEqual([10, 3, 10]);
  // they may think of how a text goes on, which is not to be sent as it is, but not once they have sent it themselves
  const letter = [key("a", "KeyA", 65), key("a", "KeyA", 65, { do: "up" })], enter = [key("Enter", "Enter", 13), key("Enter", "Enter", 13, { do: "up" })];
  expect([await lasts(...letter), await lasts({ type: "text", text: "Kim" }), await lasts({ type: "composing", text: "ㄱ" }), await lasts(...letter, ...enter)]).toEqual([20, 20, 20, 10]);
  // a copy changes nothing there, and a key with Ctrl or ⌘ is no letter of a text
  expect([await lasts({ type: "copy", n: 1 }), await lasts(key("c", "KeyC", 67, { held: ["command"] })), await lasts(key("A", "KeyA", 65, { held: ["shift"] }))]).toEqual([3, 10, 20]);
  // the button is down still, and then a list is open that they have to choose from
  expect([await lasts(down), await lasts(down, { ...pointer, do: "move", buttons: 1 })]).toEqual([60, 60]);
  // and nothing else that they do meanwhile makes that any shorter, as Esc in the middle of a drag, or another button that comes up
  const other = { ...up, button: 2, buttons: 1 } as const;
  expect([await lasts(down, ...letter), await lasts(down, key("Escape", "Escape", 27)), await lasts(down, { ...down, button: 2, buttons: 3 }, other)]).toEqual([60, 60, 60]);
  expect([await lasts(down, ...letter, up), await lasts(down, { ...down, button: 2, buttons: 3 }, other, up)]).toEqual([10, 10]);
  // one that came up nowhere is none any more once they have given the page back
  await why(pages, down);
  await why(pages, { type: "give" });
  expect(await lasts(...letter)).toBe(20);
  lists = true;
  expect(await lasts(down, up)).toBe(60);
  await why(pages, down);
  await why(pages, up);
  await turns();
  const chosen = pages.of("w1:p1")!.page.pick!.id;
  lists = false;
  expect(await lasts({ type: "pick", pick: chosen, value: "0" })).toBe(10);
  // a mouse that lies on a desk may tremble for ever, as a key that only holds another one does nothing
  await why(pages, down);
  await why(pages, up);
  for (let steps = 0; steps < 4; steps++) { tick(2_000); await why(pages, over); await why(pages, key("Shift", "ShiftLeft", 16)); }
  expect(await lasts()).toBe(2);
}));

it("shows the window that a page opened, and has it do what a person does there, or the one that is named", () => withTempDir("ovis-pages-", async (dir) => {
  const windows: PageWindow[] = [], did: string[] = [], tells: { changes?: (() => void) | undefined } = {};
  const does = (name: string): Partial<ControlledPage> => ({ targetId: name, go: async (to) => { did.push(`${name} goes ${typeof to === "string" ? to : to.url}`); }, input: async (calls) => { for (const [method, { type = method, text = "" }] of calls) did.push(`${name} ${type as string} ${text as string}`.trim()); } });
  const { pages } = await pcOf(dir, async ({ onChange }) => { tells.changes = onChange; const page = fakePage(SITE, () => undefined, { ...does("page"), windows: () => windows, front: () => windows.at(-1) ?? page }); return page; });
  const opens = (name: string, url: string): void => {
    const window = fakePage(url, () => undefined, { ...does(name), title: () => url, way: () => ({ loading: true, back: false, forward: false }), close: () => { did.push(`${name} closed`); windows.splice(windows.indexOf(window), 1); tells.changes?.(); } });
    windows.push(window);
  };
  await why(pages, { type: "open", url: SITE });
  const front = (): [string | undefined, true | undefined] => { const { front, window } = pages.of("w1:p1")!.page; return [front, window]; };
  const press = { ...pointer, do: "down", buttons: 1, clicks: 1 } as const, lifts = { ...pointer, do: "up", buttons: 0, clicks: 1 } as const;
  // there is none, and it is not the page that closes
  await why(pages, { type: "close_window", window: "page" });
  await why(pages, press);
  did.length = 0;
  opens("window", "about:blank");
  // it has the name that it has, though it is empty yet
  expect(pages.of("w1:p1")!.page).toMatchObject({ url: "about:blank", title: "about:blank", front: "window", window: true, loading: true, back: false, taken: true });
  // the button went down before
  for (const deed of [{ ...pointer, do: "move", buttons: 1 }, lifts] as const) expect(await why(pages, deed, "w1:p1", "page")).toBeUndefined();
  for (const deed of [{ ...pointer, do: "move" }, press, lifts, { type: "text", text: "Kim" }, { type: "reload" }, { type: "open", url: SITE }] as const) expect(await why(pages, deed)).toBeUndefined();
  expect(did.splice(0)).toEqual(["page mouseMoved", "page mouseReleased", "window mouseMoved", "window mousePressed", "window mouseReleased", "window Input.insertText Kim", "window goes reload", `window goes ${SITE}`]);
  opens("another", "https://accounts.example/");
  expect(pages.of("w1:p1")!.page).toMatchObject({ url: "https://accounts.example/", front: "another", window: true });
  // whoever saw the one before means that one, and nobody closes it twice
  await why(pages, { type: "close_window", window: "window" });
  await why(pages, { type: "close_window", window: "window" });
  expect([did.splice(0), front()]).toEqual([["window closed"], ["another", true]]);
  opens("third", "https://accounts.example/");
  for (const within of ["another", "third", "page", "window"]) await why(pages, lifts, "w1:p1", within);
  // the last of them is closed by now
  expect(did.splice(0)).toEqual(["another mouseReleased", "third mouseReleased", "page mouseReleased"]);
  for (const window of ["third", "another"]) await why(pages, { type: "close_window", window });
  expect([did.splice(0), front()]).toEqual([["third closed", "another closed"], ["page", undefined]]);
  // one is closed by who has not used the page just before, too
  opens("window", "about:blank");
  await why(pages, { type: "give" });
  await why(pages, { type: "close_window", window: "window" });
  expect([did, pages.of("w1:p1")!.page.taken]).toEqual([["window closed"], true]);
}));

it("does all of it in the pane that is meant where the panes are told by other ids than the runtime has", () => withTempDir("ovis-pages-", async (dir) => {
  const { pages } = await pcOf(dir), asked: unknown[] = [];
  const told = pagesAs({ ...pages, of: (pane) => { asked.push(pane); return null; }, ended: (pane) => { asked.push(pane); return { chrome: "macbook", why: "closed" }; }, does: async (...what) => { asked.push(what); return undefined; }, gives: async (...what) => { asked.push(what); return true; }, left: () => [{ id: "bp_1", pane: "w2:p5", url: SITE, title: "App" }] },
    { own: (pane) => pane === "w1:p1" ? "w2:p5" : pane, told: (own) => own === "w2:p5" ? "w1:p1" : own });
  const up = { ...pointer, do: "up" } as const, by = {}, gone = (): void => {};
  told.of("w1:p1");
  expect(told.ended?.("w1:p1")).toEqual({ chrome: "macbook", why: "closed" });
  await told.does("w1:p1", up, by, "w-1");
  expect(await told.gives("w1:p1", "3", ["/a"], gone)).toBe(true);
  expect(asked).toEqual(["w2:p5", "w2:p5", ["w2:p5", up, by, "w-1"], ["w2:p5", "3", ["/a"], gone]]);
  expect(told.left().map(({ pane }) => pane)).toEqual(["w1:p1"]);
}));

it("asks a person in the pane that is meant whether its agent may work in their own Chrome, and says there who may, likewise", async () => {
  const question: Question = { kind: "question", id: "q", pane: "w2:p5", asked: 1, text: "", about: SITE, topic: "macbook", tool: OWN_CHROME, options: [], many: false, write: false }, chrome: OwnChrome = { id: "c", name: "macbook", is: "ready", panes: ["w2:p5", "w3:p1"] }, did: unknown[] = [], offer = { chrome: "c", hash: "#", code: "", ms: 1 };
  const does = (name: string) => (...what: unknown[]): boolean => { did.push([name, ...what]); return true; };
  const told = chromesAs({
    browsers: [],
    shown: () => [chrome], asked: (pane) => pane === "w2:p5" ? question : undefined, forbids: does("forbids"), answers: does("answers"), again: does("again"), pauses: does("pauses"), opens: does("opens"), withdraws: does("withdraws"), leaves: does("leaves"),
    computers: async () => [], begins: async (...what) => { does("begins")(...what); return "c"; }, extension: true, offers: async () => { does("offers")(); return offer; },
  }, { own: (pane) => pane === "w1:p1" ? "w2:p5" : pane, told: (own) => own === "w2:p5" ? "w1:p1" : own });
  expect([told.asked("w1:p1"), told.asked("w3:p1")]).toEqual([{ ...question, pane: "w1:p1" }, undefined]);
  expect(told.shown()).toEqual([{ ...chrome, panes: ["w1:p1", "w3:p1"] }]);
  told.forbids("c", "w1:p1"); told.answers("q", "always"); told.again("c"); told.opens("c", true); told.withdraws("c"); told.leaves("c");
  const { signal } = new AbortController();
  expect([await told.computers(), await told.begins("ssh macbook", signal), await told.begins("ssh macbook", signal, "aside")]).toEqual([[], "c", "c"]);
  expect([told.extension, await told.offers()]).toEqual([true, offer]);
  expect(did).toEqual([["forbids", "c", "w2:p5"], ["answers", "q", "always"], ["again", "c"], ["opens", "c", true], ["withdraws", "c"], ["leaves", "c"], ["begins", "ssh macbook", signal], ["begins", "ssh macbook", signal, "aside"], ["offers"]]);
});

it("tells of the dialog that a page has open, and answers it for a person, whoever has the page", () => withTempDir("ovis-pages-", async (dir) => {
  const dialog = { id: "7", kind: "prompt" as const, from: "example.com", says: "Your name?", value: "Kim" }, answers: unknown[][] = [];
  let open: typeof dialog | undefined = dialog;
  const { controls, panels, pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { dialog: () => open, answer: async (...given) => { answers.push(given); open = undefined; return true; } }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), answer = { type: "answer", dialog: "7", accept: true, text: "Lee" } as const;
  await controls.start(id, "w1:p1");
  expect(pages.of("w1:p1")!.page).toMatchObject({ taken: false, dialog });
  expect([await why(pages, answer), answers, pages.of("w1:p1")!.page]).toMatchObject([undefined, [["7", true, "Lee"]], { taken: true, dialog: undefined }]);
}));

it("tells what the page did also while its agent has it, until a person has read that, whoever has the page, or goes on in it", () => withTempDir("ovis-pages-", async (dir) => {
  const read: (string | undefined)[] = [], note = { id: "4", kind: "saved", name: "report.pdf", folder: "~/Downloads" } as const;
  const { controls, panels, pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { note: () => note, reads: (id) => { read.push(id); } }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), { key } = await controls.start(id, "w1:p1");
  await controls.act(id, key, { kind: "press", key: "Enter" });
  expect([pages.of("w1:p1")!.page.note, read]).toEqual([note, []]);
  // the agent is told of it neither here nor there
  expect(JSON.stringify(await controls.state(id, undefined, undefined, true))).not.toContain("report");
  const down = { ...pointer, do: "down", buttons: 1, clicks: 1 } as const, up = { ...pointer, do: "up" } as const;
  for (const deed of [{ type: "read", note: "4" }, { ...pointer, do: "move" }, { type: "use" }] as const) await why(pages, deed);
  expect(read.splice(0)).toEqual(["4"]);
  // what goes on or ends there, and a copy, begin nothing
  for (const deed of [{ type: "read", note: "4" }, down, up, { ...pointer, do: "move" }, { type: "copy", n: 1 }, { type: "text", text: "a" }] as const) await why(pages, deed);
  expect(read).toEqual(["4", undefined, undefined]);
}));

it("tells of the file that a field there asks for where no agent is at work that may have it, and gives it those of a person, whoever has the page by then", () => withTempDir("ovis-pages-", async (dir) => {
  const file = { id: "3", from: "jobs.example", takes: ".pdf", many: true as const }, given: unknown[][] = [], gone = (): void => {};
  // whichever window of it asks, another one may stand in front
  const window = fakePage(SITE, () => undefined, { targetId: "window" }), { controls, panels, pages, is } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { front: () => window, file: () => file, gives: async (...what) => { given.push(what); return what[0] === file.id; } }));
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), gives = (asked: string, pane = "w1:p1") => pages.gives(pane, asked, ["/a.pdf"], gone);
  is("working");
  await controls.start(id, "w1:p1");
  const asks = () => pages.of("w1:p1")!.page.file;
  expect(asks()).toBeUndefined();
  is("idle");
  expect(asks()).toEqual(file);
  // they were choosing one as it began to work again
  is("working");
  expect([await gives("2"), await gives("3"), await gives("3", "w1:p2")]).toEqual([false, true, false]);
  expect([given, pages.of("w1:p1")!.page]).toMatchObject([[["2", ["/a.pdf"], gone], ["3", ["/a.pdf"], gone]], { taken: true, file }]);
}));

it("tells whoever has the page what a press or a key there has open, until they do something else, and gives the field what they choose", () => withTempDir("ovis-pages-", async (dir) => {
  const place = { x: 0.1, y: 0.2, width: 0.3, height: 0.05 }, list: PagePick = { ...place, kind: "list", value: "0", options: [{ label: "one" }, { label: "two", off: true }] }, date: PagePick = { ...place, kind: "date", value: "2026-12-27", min: "2026-12-01" };
  let open: PagePick | null = null, looks = 0, url = SITE, document = "first", coming: Promise<void> | undefined;
  const chosen: string[] = [], opened = async (): Promise<OpenField | null> => { looks += 1; const pick = open; await coming; return pick && { pick, choose: async (value) => { chosen.push(`${pick.kind} ${value}`); } }; };
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { url: () => url, document: () => document, opened }));
  await why(pages, { type: "open", url: SITE });
  const told = () => pages.of("w1:p1")!.page.pick, press = async (): Promise<void> => { for (const does of ["down", "up"] as const) await why(pages, { ...pointer, do: does, buttons: does === "down" ? 1 : 0, clicks: 1 }); await turns(); };
  let changes = 0;
  pages.listen(() => { changes += 1; });
  // it is looked for after what may open one, and after nothing else
  for (const deed of [{ ...pointer, do: "move" }, { ...pointer, do: "down", buttons: 1 }, key("a", "KeyA", 65), key("Tab", "Tab", 9), key("Enter", "Enter", 13, { again: true }), { type: "text", text: "a" }, { type: "wheel", x: 0, y: 0, across: 0, down: 1 }] as const) await why(pages, deed);
  expect(looks).toBe(0);
  const keys = [key(" ", "Space", 32), key("Enter", "Enter", 13), key("F4", "F4", 115), key("ArrowDown", "ArrowDown", 40, { held: ["alt"] }), key("ArrowUp", "ArrowUp", 38, { do: "up" })];
  for (const deed of keys) await why(pages, deed);
  await press();
  expect([looks, told(), changes]).toEqual([keys.length + 1, undefined, 0]);

  open = list;
  await press();
  const { id, ...rest } = told()!;
  expect([rest, changes]).toEqual([list, 1]);
  // a choice in one that is not there any more is none in this one, and a list is closed with its own
  await why(pages, { type: "pick", pick: "0", value: "1" });
  expect([told()?.id, chosen]).toEqual([id, []]);
  await why(pages, { type: "pick", pick: id, value: "1" });
  await why(pages, { type: "pick", pick: id, value: "0" });
  expect([told(), chosen.splice(0), changes]).toEqual([undefined, ["list 1"], 2]);
  // a date is written digit by digit, until it is closed
  open = date;
  await press();
  const { id: next } = told()!;
  for (const value of ["2026-12-02", "2026-12-28"]) await why(pages, { type: "pick", pick: next, value });
  expect([next === id, told(), chosen.splice(0)]).toEqual([false, { id: next, ...date }, ["date 2026-12-02", "date 2026-12-28"]]);
  await why(pages, { type: "pick", pick: next });
  await why(pages, { type: "pick", pick: next, value: "2026-12-29" });
  expect([told(), chosen]).toEqual([undefined, []]);

  // what goes on beside it leaves it open, and whatever else they do there closes it, as another page does or another size
  for (const deed of [{ ...pointer, do: "move" }, key("Shift", "ShiftLeft", 16, { do: "up" }), { type: "copy", n: 1 }] as const) { await press(); await why(pages, deed); expect([deed, told()?.kind]).toEqual([deed, "date"]); }
  const { id: beside } = pages.of("w1:p1")!;
  for (const does of [{ ...pointer, do: "down", buttons: 1 }, key("a", "KeyA", 65), { type: "text", text: "a" }, { type: "wheel", x: 0, y: 0, across: 0, down: 1 }, { type: "reload" }] as const) { await press(); await why(pages, does); expect([does, told()]).toEqual([does, undefined]); }
  await press();
  await pages.size(beside, { width: 700, height: 500, sharpness: 1 });
  expect(told()).toBeUndefined();
  // a page that keeps in its address what was chosen is the same one still. One that comes anew is not, though it has the same address
  await press();
  url = `${SITE}?day=2026-12-28`;
  expect(told()?.kind).toBe("date");
  document = "again";
  expect(told()).toBeUndefined();
  // found too late: they did something else meanwhile, or gave the page back, or another page has come
  for (const [name, does] of [["they write", () => why(pages, { type: "text", text: "a" })], ["another page", async () => { document = "another"; }], ["they give it back", () => why(pages, { type: "give" })]] as const) {
    const { promise, resolve } = Promise.withResolvers<void>();
    coming = promise;
    await press();
    await does();
    resolve();
    await turns();
    expect([name, told()]).toEqual([name, undefined]);
  }
  coming = undefined;
  await why(pages, { type: "take" });
  await press();
  const { id: last } = told()!;
  await why(pages, { type: "give" });
  await why(pages, { type: "pick", pick: last, value: "2026-12-30" });
  expect([told(), chosen]).toEqual([undefined, []]);
}));

it("leaves what a press or a key may have opened to the look that follows that, where one from before is under way still, and none that anything else they do overtakes", () => withTempDir("ovis-pages-", async (dir) => {
  const place = { x: 0.1, y: 0.2, width: 0.3, height: 0.05, kind: "list", value: "0" } as const, looks: { anew: () => boolean; finds: (open: OpenField | null) => void }[] = [];
  let document = "first", taken: Promise<void> | undefined;
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { document: () => document, input: async () => taken, opened: (anew) => new Promise((finds) => { looks.push({ anew, finds }); }) }));
  await why(pages, { type: "open", url: SITE });
  const does = (what: "down" | "up") => why(pages, { ...pointer, do: what, buttons: what === "down" ? 1 : 0, clicks: 1 }), told = () => pages.of("w1:p1")!.page.pick?.value, { id } = pages.of("w1:p1")!;
  /** what a look says of itself that was under way as they did that, before Chrome has taken it */
  const during = async (deed: () => Promise<unknown>): Promise<boolean> => {
    await does("down");
    await does("up");
    const { anew } = looks.at(-1)!, { promise, resolve } = Promise.withResolvers<void>();
    expect(anew()).toBe(false);
    taken = promise;
    const over = deed(), is = anew();
    resolve();
    await over;
    return is;
  };
  for (const deed of [key(" ", "Space", 32), key("Enter", "Enter", 13), key("ArrowDown", "ArrowDown", 40, { held: ["alt"] })]) expect([deed, await during(() => why(pages, deed))]).toEqual([deed, true]);
  for (const deed of [key("a", "KeyA", 65), key("Tab", "Tab", 9), { type: "text", text: "a" }, { type: "wheel", x: 0, y: 0, across: 0, down: 1 }, { type: "reload" }, { ...pointer, do: "move" }] as const) expect([deed, await during(() => why(pages, deed))]).toEqual([deed, false]);
  expect(await during(() => pages.size(id, { width: 700, height: 500, sharpness: 1 }))).toBe(false);
  // the next one is found by its own look, whichever ends first
  expect(await during(() => does("down"))).toBe(true);
  const before = looks.at(-1)!;
  await does("up");
  const own = looks.at(-1)!, open = (value: string): OpenField => ({ pick: { ...place, value }, choose: async () => undefined });
  expect([before === own, before.anew(), own.anew()]).toEqual([false, true, false]);
  own.finds(open("1"));
  before.finds(open("0"));
  await turns();
  expect(told()).toBe("1");
  // a page that came between the two halves of a press has what that opened in it
  await does("down");
  document = "next";
  await does("up");
  looks.at(-1)!.finds(open("2"));
  await turns();
  expect(told()).toBe("2");
  // where Chrome takes a press only once they have pressed again, both looks are for the last one, whichever finds it
  const { promise, resolve } = Promise.withResolvers<void>();
  taken = promise;
  const all = Promise.all([does("down"), does("up"), does("down"), does("up")]);
  resolve();
  await all;
  const [one, another] = looks.slice(-2);
  expect([one!.anew(), another!.anew()]).toEqual([false, false]);
  another!.finds(null);
  one!.finds(open("3"));
  await turns();
  expect(told()).toBe("3");
}));

it("is done with what a person asks of a page only once its browser has taken it, its size too", () => withTempDir("ovis-pages-", async (dir) => {
  const { promise, resolve } = Promise.withResolvers<void>(), over: string[] = [];
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { input: () => promise, go: () => promise, view: () => promise }));
  const asks = (what: string, asked: Promise<unknown>) => asked.then(() => over.push(what)), all = [asks("open", why(pages, { type: "open", url: SITE }))];
  for (let turn = 0; turn < 50 && pages.of("w1:p1")?.page.url !== SITE; turn++) await Promise.resolve();
  for (const deed of [{ type: "open", url: SITE }, { type: "reload" }, { type: "text", text: "a" }] as const) all.push(asks(deed.type, why(pages, deed)));
  all.push(asks("size", pages.size(pages.of("w1:p1")!.id, { width: 700, height: 500, sharpness: 1 })));
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  expect(over).toEqual([]);
  resolve();
  await Promise.all(all);
  expect(over).toHaveLength(5);
}));

it("says what an agent asks the person to do in a page that it handed over, until it has that back", () => withTempDir("ovis-pages-", async (dir) => {
  const { panels, controls, pages } = await pcOf(dir);
  const { id } = await panels.open({ machineId: "local", paneId: "w1:p1", url: SITE }), { key } = await controls.start(id, "w1:p1");
  await controls.handOver(id, key, "Check it, then press Apply");
  expect(pages.of("w1:p1")).toMatchObject({ held: true, page: { taken: true, driven: true, reason: "Check it, then press Apply" } });
  await why(pages, { type: "give" });
  expect(pages.of("w1:p1")!.page).toMatchObject({ taken: false, driven: true, reason: undefined });
  // one that a person takes by themselves has none
  await why(pages, { type: "take" });
  expect(pages.of("w1:p1")!.page).toMatchObject({ taken: true, reason: undefined });
}));

it("says why it could not", () => withTempDir("ovis-pages-", async (dir) => {
  const { panels, pages } = await pcOf(dir), broken = await pcOf(join(dir, "broken"), () => Promise.reject(new Error("no Chrome found")));
  expect([
    await why(broken.pages, { type: "open", url: SITE }), await why(pages, { type: "open", url: "file:///etc/passwd" }), await why(pages, { type: "take" }), await why(pages, { type: "open", url: SITE }, "w9:p9"),
  ]).toEqual(["browser", "address", "gone", "gone"]);
  for (let n = 0; n < 8; n++) await panels.open({ machineId: "local", paneId: "w1:p1", url: `${SITE}${n}` });
  expect(await why(pages, { type: "open", url: SITE })).toBe("full");
  // but not of what they press or write, where the page has just gone, or its browser
  const crashed = await pcOf(join(dir, "crashed"), async () => fakePage(SITE, () => undefined, { input: () => Promise.reject(new Error("the browser ended")) }));
  await why(crashed.pages, { type: "open", url: SITE });
  expect([await why(crashed.pages, { type: "text", text: "a" }), await why(crashed.pages, { type: "text", text: "a" }, "w1:p2"), await why(crashed.pages, { type: "back" }, "w1:p2")]).toEqual([undefined, undefined, undefined]);
}));

it("copies what is marked once all that was done before is there, and does nothing after it before that is read", () => withTempDir("ovis-pages-", async (dir) => {
  const did: string[] = [], written = Promise.withResolvers<void>(), marked = Promise.withResolvers<unknown>();
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, {
    input: ([call]) => { const { text } = call![1]; did.push(text as string); return text === "first" ? written.promise : Promise.resolve(); },
    evaluate: () => { did.push("read"); return marked.promise; },
  }));
  await why(pages, { type: "open", url: SITE });
  const all = [{ type: "text", text: "first" }, { type: "copy", n: 1 }, { type: "text", text: "cut" }, { type: "text", text: "last" }] as const, asked = all.map((deed) => why(pages, deed));
  await turns();
  expect(did.splice(0)).toEqual(["first"]);
  written.resolve();
  await turns();
  expect(did.splice(0)).toEqual(["read"]);
  marked.resolve("a text");
  expect(await asked[1]).toEqual({ type: "copied", n: 1, text: "a text" });
  await Promise.all(asked);
  expect(did).toEqual(["cut", "last"]);
}));

it("presses nothing in a page that has come since the picture that they pressed, but writes there and ends what began before", () => withTempDir("ovis-pages-", async (dir) => {
  const did: string[] = [], copied = Promise.withResolvers<unknown>(), write = { type: "text", text: "typed on" } as const, other = {};
  const mouse = (does: "down" | "move" | "up", document?: string, button = 0, buttons = does === "up" ? 0 : 1) => ({ ...pointer, do: does, button, buttons, ...document && { document } }) as const;
  let document = "first";
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { document: () => document, input: async ([call]) => { const { type, buttons, text } = call![1] as { type: string; buttons: number; text?: string }; did.push(text ?? `${type} ${buttons}`); }, evaluate: () => copied.promise }));
  const by = async (hand: object | undefined, ...deeds: Deed[]): Promise<string[]> => { for (const deed of deeds) await why(pages, deed, undefined, undefined, hand); return did.splice(0); }, does = (...deeds: Deed[]) => by(undefined, ...deeds);
  await why(pages, { type: "open", url: SITE });
  expect(await does(mouse("down", "first"))).toEqual(["mousePressed 1"]);
  document = "next";
  expect(await does(mouse("move"), mouse("up"))).toEqual(["mouseMoved 1", "mouseReleased 0"]);
  // its button is not down there, and draws nothing along
  expect(await does(mouse("down", "first"), mouse("move"), write, mouse("up"))).toEqual(["mouseMoved 0", "typed on"]);
  // an older client does not say what its picture was of
  for (const its of ["next", undefined]) expect(await does(mouse("down", its), mouse("move"), mouse("up"))).toEqual(["mousePressed 1", "mouseMoved 1", "mouseReleased 0"]);
  // another button of the same mouse, which goes down once they see that page
  expect(await does(mouse("down", "first", 2, 2), mouse("down", "next", 0, 3), mouse("move", undefined, 0, 3), mouse("up", undefined, 2, 1), mouse("move"), mouse("up"))).toEqual(["mousePressed 1", "mouseMoved 1", "mouseMoved 1", "mouseReleased 0"]);
  // one that they pressed and gave the page back before it came up is not lost the next time
  expect(await does(mouse("down", "first"), mouse("down", "next"), mouse("up"))).toEqual(["mousePressed 1", "mouseReleased 0"]);
  // and the one of somebody else who has the page too
  expect(await does(mouse("down", "next"))).toEqual(["mousePressed 1"]);
  expect(await by(other, mouse("down", "first"))).toEqual([]);
  expect(await does(mouse("up"))).toEqual(["mouseReleased 0"]);
  expect(await by(other, mouse("up"), mouse("down", "next"), mouse("up"))).toEqual(["mousePressed 1", "mouseReleased 0"]);
  // one that waits for a copy is looked at once its turn comes
  const all = [{ type: "copy", n: 1 } as const, mouse("down", "next"), mouse("move"), write, mouse("up")].map((deed) => why(pages, deed));
  document = "third";
  copied.resolve("a text");
  await Promise.all(all);
  expect(did).toEqual(["mouseMoved 0", "typed on"]);
}));

it("leaves what the next page tells and has open as it is where a press on the picture of the one before is lost", () => withTempDir("ovis-pages-", async (dir) => {
  const read: unknown[] = [], copied = Promise.withResolvers<unknown>(), pick: PagePick = { x: 0.1, y: 0.2, width: 0.3, height: 0.05, kind: "date", value: "2026-12-27" };
  let document = "next";
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { document: () => document, opened: async () => ({ pick, choose: async () => undefined }), reads: (note) => { read.push(note); }, evaluate: () => copied.promise }));
  const down = (of: string) => why(pages, { ...pointer, do: "down", buttons: 1, document: of }), open = () => pages.of("w1:p1")!.page.pick?.kind;
  await why(pages, { type: "open", url: SITE });
  await why(pages, { ...pointer, do: "up" });
  await turns();
  await down("first");
  expect([open(), read]).toEqual(["date", []]);
  await down("next");
  expect([open(), read.splice(0)]).toEqual([undefined, [undefined]]);
  // also where that page comes while the press waits for a copy
  const all = [why(pages, { type: "copy", n: 1 }), down("next")];
  document = "third";
  copied.resolve("a text");
  await Promise.all(all);
  expect(read).toEqual([]);
}));

it("has a page that does not say what is marked keep nobody from it for long, and nothing for an agent that has it by then", () => withTempDir("ovis-pages-", async (dir) => {
  const did: string[] = [], never = new Promise<never>(() => undefined);
  const { pages } = await pcOf(dir, async () => fakePage(SITE, (line) => did.push(line), { evaluate: () => never }));
  await why(pages, { type: "open", url: SITE });
  did.length = 0;
  const copy = why(pages, { type: "copy", n: 1 }), next = why(pages, { type: "text", text: "next" });
  expect([await copy, await next, did.splice(0)]).toEqual([{ type: "copied", n: 1, text: null }, undefined, ["type next"]]);
  const again = why(pages, { type: "copy", n: 2 }), late = why(pages, { type: "text", text: "late" });
  await why(pages, { type: "give" });
  await Promise.all([again, late]);
  expect([did.filter((line) => line.startsWith("type")), await why(pages, { type: "copy", n: 3 })]).toEqual([[], { type: "copied", n: 3, text: null }]);
}));

it("copies nothing any more once nobody waits for it, however late the page comes to it", () => withTempDir("ovis-pages-", async (dir) => {
  const did: string[] = [], written = Promise.withResolvers<void>();
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { input: ([call]) => { did.push(call![1]["text"] as string); return did.length === 1 ? written.promise : Promise.resolve(); }, evaluate: async () => { did.push("read"); } }));
  await why(pages, { type: "open", url: SITE });
  const first = why(pages, { type: "text", text: "first" });
  expect(await why(pages, { type: "copy", n: 1 })).toEqual({ type: "copied", n: 1, text: null });
  await why(pages, { type: "text", text: "next" });
  written.resolve();
  await first;
  await turns();
  expect(did).toEqual(["first", "next"]);
}));

it("tells what the mouse looks like where it was last, and asks the page for that once at a time", () => withTempDir("ovis-pages-", async (dir) => {
  const asked: { script: string; says: (shape: unknown) => void }[] = [];
  const { pages } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { evaluate: (script) => new Promise((says) => { asked.push({ script: String(script), says }); }) }));
  let changes = 0;
  pages.listen(() => { changes += 1; });
  await why(pages, { type: "open", url: SITE });
  changes = 0;
  const shape = () => pages.of("w1:p1")!.page.shape, answers = async (says: unknown, more = asked.length + 1): Promise<void> => {
    asked.at(-1)!.says(says);
    for (let tries = 0; tries < 200 && asked.length < more; tries++) await Bun.sleep(5);
  };
  for (const x of [0.1, 0.2, 0.3]) await why(pages, { ...pointer, do: "move", x });
  expect(asked).toHaveLength(1);
  await answers("pointer");
  // the last place alone is asked for after that
  expect([shape(), changes, asked.map(({ script }) => /x = ([\d.]+)/.exec(script)![1])]).toEqual(["pointer", 1, ["128", "384"]]);
  // it is a word that CSS may have, and what is as always is not told
  for (const [says, is, told] of [["<script>", undefined, 1], ["text", "text", 1], ["text", "text", 0], ["default", undefined, 1]] as const) {
    changes = 0;
    await why(pages, { type: "wheel", x: 0.5, y: 0.5, across: 0, down: 10 });
    await answers(says);
    expect([shape(), changes]).toEqual([is, told]);
  }
}));

it("asks what the mouse looks like no more once nobody shows the page, or has it", () => withTempDir("ovis-pages-", async (dir) => {
  let asked = 0, says: (shape: unknown) => void = () => {};
  const { pages, controls } = await pcOf(dir, async () => fakePage(SITE, () => undefined, { evaluate: () => new Promise((done) => { asked += 1; says = done; }) }));
  await why(pages, { type: "open", url: SITE });
  const { id } = pages.of("w1:p1")!, shape = () => pages.of("w1:p1")?.page.shape;
  jest.useFakeTimers();
  try {
    for (const ends of [() => pages.size(id, null), () => why(pages, { type: "give" }), () => why(pages, { type: "close" })]) {
      controls.take(id);
      const before = asked, timers = jest.getTimerCount();
      for (const x of [0.1, 0.2]) await why(pages, { ...pointer, do: "move", x });
      says("pointer");
      await turns();
      // the second place is asked for a moment later
      expect([shape(), jest.getTimerCount() - timers]).toEqual(["pointer", 1]);
      await ends();
      expect([shape(), jest.getTimerCount() - timers]).toEqual([undefined, 0]);
      jest.advanceTimersByTime(1_000);
      await turns();
      expect(asked).toBe(before + 1);
    }
    // nor does it count what the page says of it only then
    await why(pages, { type: "open", url: SITE });
    const timers = jest.getTimerCount();
    await why(pages, { ...pointer, do: "move" });
    await pages.size(pages.of("w1:p1")!.id, null);
    says("text");
    await turns();
    expect([shape(), jest.getTimerCount() - timers]).toEqual([undefined, 0]);
  } finally { jest.useRealTimers(); }
}));

it("names those that a person has though their pane is gone", () => withTempDir("ovis-pages-", async (dir) => {
  const { pages, controls } = await pcOf(dir);
  await why(pages, { type: "open", url: SITE });
  expect(pages.left()).toEqual([]);
  controls.left = () => [{ id: "bp_1", pane: "w1:p1", page: fakePage(SITE, () => undefined) }, { id: "bp_2", pane: "w1:p2", page: null }, { id: "bp_3", pane: "w1:p3", page: fakePage("about:blank", () => undefined) }];
  expect(pages.left()).toEqual([{ id: "bp_1", pane: "w1:p1", url: SITE, title: "App" }, { id: "bp_2", pane: "w1:p2", url: "", title: "" }, { id: "bp_3", pane: "w1:p3", url: "", title: "App" }]);
}));

it("has the pages beside a pane side by side, opens one more, and turns to or closes the one that somebody names", () => withTempDir("ovis-pages-", async (dir) => {
  const { pages, controls, panels, is } = await pcOf(dir), shown = () => pages.tabs!("w1:p1").map(({ url, on, agent, asks }) => [url, ...on ? ["on"] : [], ...agent ? ["agent"] : [], ...asks ? ["asks"] : []].join(" "));
  const id = (at: number) => pages.tabs!("w1:p1")[at]!.id, opens = (url: string) => why(pages, { type: "open", url, tab: "new" });
  expect(shown()).toEqual([]);
  await why(pages, { type: "open", url: SITE });
  await opens(`${SITE}two`);
  await opens(`${SITE}three`);
  expect([shown(), pages.tabs!("w1:p2")]).toEqual([[SITE, `${SITE}two`, `${SITE}three on`], []]);
  await why(pages, { type: "show", tab: id(0) });
  expect([shown(), pages.of("w1:p1")!.page.url]).toEqual([[`${SITE} on`, `${SITE}two`, `${SITE}three`], SITE]);
  // an address goes to the one in front, and none of another pane is reached from here
  await why(pages, { type: "open", url: `${SITE}one` });
  await why(pages, { type: "close_tab", tab: id(1) }, "w1:p2");
  expect(shown()).toEqual([`${SITE}one on`, `${SITE}two`, `${SITE}three`]);
  await why(pages, { type: "close_tab", tab: id(1) });
  expect(shown()).toEqual([`${SITE}one on`, `${SITE}three`]);
  // an agent's stands behind theirs, is not closed from there while it is at work in it, and comes in front once they turn to it
  is("working");
  const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.org/" }), { key } = await controls.start(panel.id, "w1:p1");
  await why(pages, { type: "close_tab", tab: id(2) });
  expect(shown()).toEqual([`${SITE}one on`, `${SITE}three`, "https://example.org/ agent"]);
  await controls.handOver(panel.id, key, "Sign in");
  expect(shown()).toEqual([`${SITE}one on`, `${SITE}three`, "https://example.org/ asks"]);
  await why(pages, { type: "show", tab: id(2) });
  expect(pages.of("w1:p1")!.page).toMatchObject({ url: "https://example.org/", reason: "Sign in" });
  await why(pages, { type: "give" });
  is("idle");
  expect(shown()).toEqual([`${SITE}one`, `${SITE}three`, "https://example.org/ on"]);
  await why(pages, { type: "close_tab", tab: id(2) });
  expect(shown()).toEqual([`${SITE}one on`, `${SITE}three`]);
}));

it("closes a page and its windows by the names that they had together, whichever goes first", () => withTempDir("ovis-pages-", async (dir) => {
  const window = fakePage(`${SITE}window`, () => undefined, { targetId: "target-2" });
  let left: PageWindow[] = [], closed = 0;
  const { pages } = await pcOf(dir, async () => {
    const page = fakePage(SITE, () => undefined, {
      tabs: () => left, front: () => left.at(-1) ?? page, close: () => { closed += 1; },
      drops: (id) => { if (left.length < 2) return false; left = left.filter(({ targetId }) => targetId !== id); return true; },
    });
    left = [page, window];
    return page;
  });
  await why(pages, { type: "open", url: SITE });
  const names = pages.tabs!("w1:p1").map(({ id }) => id);
  expect(names).toHaveLength(2);
  await why(pages, { type: "close_tab", tab: names[0]! });
  expect(pages.tabs!("w1:p1").map(({ id }) => id)).toEqual([names[1]!]);
  await why(pages, { type: "close_tab", tab: names[1]! });
  expect([pages.tabs!("w1:p1"), pages.of("w1:p1"), closed]).toEqual([[], null, 1]);
}));
