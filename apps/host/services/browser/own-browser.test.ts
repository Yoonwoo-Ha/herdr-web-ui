import { expect, jest, setSystemTime, test } from "bun:test";
import { Gate } from "../../../../packages/browser/gate.ts";
import { replaceFieldScript } from "../../../../packages/browser/field-scripts.ts";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import { Cdp, type Message } from "./chrome-cdp.ts";
import { does } from "./agent-does.ts";
import { ownBrowser } from "./own-browser.ts";
import { clicked } from "./page-input.ts";

const SITE = "https://shop.test/", settles = async (): Promise<void> => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
/** as much of a JPEG as says how large it is */
const picture = (width: number, height: number, of = ""): string => Buffer.concat([Buffer.from([255, 216, 255, 192, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255]), Buffer.from(of)]).toString("base64");

/** The person's Chrome, whose window is on a screen with so many dots to a pixel, and whose clock is that many seconds behind. */
function theirs(is: { dots: number; behind?: number }) {
  const asked: Message[] = [], /** a picture of a page as it is, if it can be taken */ its = { takes: "" };
  let made = 0, watch: (message: Message) => void = () => undefined;
  const chrome: Cdp = new Cdp((message) => {
    asked.push(message);
    watch(message);
    const { id, method, sessionId } = message, answers = (result: Record<string, unknown> = {}): void => { queueMicrotask(() => chrome.takes({ id: id!, result })); };
    const comes = (targetId: string): void => chrome.takes({ method: "Target.attachedToTarget", params: { sessionId: `on ${targetId}`, targetInfo: { targetId, type: "page", url: "about:blank" } } });
    if (method === "Target.setAutoAttach" && sessionId === undefined) comes("keeper");
    if (method === "Target.createTarget") {
      comes(`page-${made += 1}`);
      return answers({ targetId: `page-${made}` });
    }
    if (method === "Target.getTargetInfo") return answers({ targetInfo: { type: "page", title: "Shop", url: SITE } });
    if (method === "Page.createIsolatedWorld") return answers({ executionContextId: 7 });
    if (method === "Runtime.evaluate" && message.params?.["contextId"] === 7) return answers({ result: { value: { facts: {} } } });
    if (method === "Page.captureScreenshot" && its.takes) return answers({ data: its.takes });
    if (method === "Page.getNavigationHistory") return answers({ currentIndex: 0, entries: [{ id: 1, url: SITE }] });
    if (method === "Page.getFrameTree") return answers({ frameTree: { frame: { id: sessionId!.slice(3), loaderId: "first", url: SITE } } });
    answers();
  });
  const { gate, openPage } = ownBrowser({ mac: true, gate: (says) => new Gate(chrome, { named: () => true, leads: async () => true, came: () => true }, says, () => undefined, { made: new Map(), changed: () => undefined }) });
  return Object.assign(its, {
    openPage, begins: () => gate.begins(),
    says: (method: string, params: Record<string, unknown>, page = 1) => chrome.takes({ method, params, sessionId: `on page-${page}` }),
    /** what the first page is asked from now on, by its names: filled as it comes */
    asked: (): string[] => { const names: string[] = []; watch = ({ method = "", sessionId }) => { if (sessionId === "on page-1") names.push(method); }; return names; },
    /** what a page was asked by that name since anything was read here */
    heard: (method: string, page = 1): unknown[] => asked.splice(0).filter((one) => one.method === method && one.sessionId === `on page-${page}`).map(({ params }) => params),
    /** a page that is so large in that window draws */
    draws(width: number, height: number, of = "", page = 1): void {
      chrome.takes({ method: "Page.screencastFrame", params: { data: picture(width * is.dots, height * is.dots, of), sessionId: 1, metadata: { deviceWidth: width, deviceHeight: height, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1_000 - (is.behind ?? 0) } }, sessionId: `on page-${page}` });
    },
  });
}
const SIZES = "Emulation.setDeviceMetricsOverride", VISIBLE = "Emulation.setVisibleSize", PRESSES = "Input.dispatchMouseEvent";

test("a page is shown on a screen with two dots to a pixel too, as large and as sharp as the window of Ovis has it, and pressed where it is shown", async () => {
  const their = theirs({ dots: 2 }), frames: (ControlFrame | null)[] = [], view = { width: 1_000, height: 640, sharpness: 1 };
  await their.begins();
  const page = await their.openPage({ onFrame: (frame) => { frames.push(frame); }, onExit: () => undefined });
  their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId: "first", url: SITE } });
  await page.view(view);
  await settles();
  their.heard("");
  // as it is asked for, but by that screen's dots: it says so, and is asked for once more, at half its size there
  their.draws(1_000, 640, "too large");
  await settles();
  expect(frames.filter(Boolean)).toEqual([]);
  their.draws(500, 320, "right");
  expect(frames.filter(Boolean)).toMatchObject([{ width: 1_000, height: 640, data: expect.stringContaining(picture(1_000, 640, "right")) }]);
  for (const letter of ["a", "b", "c"]) their.draws(500, 320, letter);
  expect(frames.filter(Boolean)).toHaveLength(4);
  await page.input(clicked(100, 200));
  await settles();
  expect(their.heard(PRESSES)).toMatchObject(["mouseMoved", "mousePressed", "mouseReleased"].map((type) => ({ type, x: 50, y: 100 })));
  page.close();
});

test("an agent has text replace what a field there has, by a script that the gate knows and with nothing pressed", async () => {
  const their = theirs({ dots: 1 });
  await their.begins();
  const page = await their.openPage({ onFrame: () => undefined, onExit: () => undefined });
  their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId: "first", url: SITE } });
  their.draws(1_280, 800);
  await settles();
  their.heard("");
  await page.evaluateInWorld!(replaceFieldScript(null, null, "", "first", "id", "marks"));
  expect(their.heard("Runtime.evaluate")).toEqual([expect.objectContaining({ contextId: 7, expression: expect.anything() })]);
  const asked = their.asked();
  await does({ kind: "type", text: "new", clear: true }, {
    turn: () => page, isIts: () => true, signal: new AbortController().signal, act: { secret: false, at: 1, knows: () => undefined, ends: () => undefined }, own: true,
    hands: async () => "", saw: () => page.size(), seen: () => undefined, sends: () => undefined, did: () => undefined,
  });
  expect(asked.filter((method) => method.startsWith("Input."))).toEqual(["Input.insertText"]);
  page.close();
});

test("the next page there is asked for in its right size at once, and one is again as they take the window to another screen", async () => {
  const is = { dots: 2 }, their = theirs(is), view = { width: 1_000, height: 640, sharpness: 2 };
  await their.begins();
  const first = await their.openPage({ onFrame: () => undefined, onExit: () => undefined });
  their.draws(1_280, 800);
  await settles();
  their.heard("");
  const second = await their.openPage({ onFrame: () => undefined, onExit: () => undefined });
  await second.view(view);
  await settles();
  expect(their.heard(SIZES, 2).at(-1)).toEqual({ width: 1_000, height: 640, deviceScaleFactor: 2, mobile: false });
  is.dots = 1;
  their.draws(1_000, 640, "", 2);
  await settles();
  expect(their.heard(SIZES, 2)).toEqual([{ width: 1_000, height: 640, deviceScaleFactor: 2, mobile: false, scale: 2, dontSetVisibleSize: true }]);
  // the first one, which has drawn nothing since, is pressed as it was sized
  await first.input(clicked(100, 200));
  await settles();
  expect(their.heard(PRESSES)).toMatchObject(["mouseMoved", "mousePressed", "mouseReleased"].map((type) => ({ type, x: 50, y: 100 })));
  their.draws(640, 400);
  await settles();
  expect(their.heard(VISIBLE)).toEqual([]);
  first.close();
  second.close();
});

test("their clock is behind: what a page shows is still told as that page's own", async () => {
  const their = theirs({ dots: 1, behind: 90 }), shown: unknown[] = [];
  await their.begins();
  const page = await their.openPage({ onFrame: (frame, at, document) => { if (frame) shown.push(document); }, onExit: () => undefined });
  their.draws(1_280, 800, "empty");
  their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId: "first", url: SITE } });
  await settles();
  try {
    setSystemTime(Date.now() + 30);
    their.draws(1_280, 800, "the page");
  } finally { setSystemTime(); }
  expect(shown.at(-1)).toBe("first");
  page.close();
});

test("what a page there draws comes for whoever looks at it, and for nobody else", async () => {
  jest.useFakeTimers();
  const their = theirs({ dots: 1 }), frames: (ControlFrame | null)[] = [], ACKS = "Page.screencastFrameAck", TAKES = "Page.captureScreenshot";
  try {
    await their.begins();
    const page = await their.openPage({ onFrame: (frame) => { frames.push(frame); }, onExit: () => undefined });
    their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId: "first", url: SITE } });
    their.says("Page.lifecycleEvent", { name: "firstPaint", frameId: "page-1", loaderId: "first" });
    await settles();
    /** a while in which it draws so many, and what it was asked in that time: Chrome draws no more than three of which it hears nothing */
    const draws = async (many: number): Promise<[acks: number, takes: number]> => {
      const all = their.asked();
      for (let nth = 0; nth < many; nth += 1) { their.draws(1_280, 800, `${frames.length} ${nth}`); jest.advanceTimersByTime(50); await settles(); }
      jest.advanceTimersByTime(5_000);
      await settles();
      const since = all.slice();
      return [since.filter((method) => method === ACKS).length, since.filter((method) => method === TAKES).length];
    };
    expect(await draws(3)).toEqual([0, 0]);
    // somebody opens a window of it: what is owed goes there, and it is taken as it is by now
    const all = their.asked();
    page.looked(true);
    jest.advanceTimersByTime(1);
    await settles();
    expect(all).toEqual([ACKS, ACKS, ACKS, TAKES]);
    expect((await draws(2))[0]).toBe(2);
    page.looked(false);
    expect(await draws(2)).toEqual([0, 0]);
    // and another one looks for a moment, which does not end what the one before does
    page.looked(true, 1_000);
    page.looked(true);
    expect((await draws(1))[0]).toBe(1);
    page.looked(true, 1_000);
    expect((await draws(1))[0]).toBe(1);
    page.looked(false);
    page.looked(true, 1_000);
    expect((await draws(1))[0]).toBe(1);
    expect(await draws(1)).toEqual([0, 0]);
    // nor does the end of that one end what this one has
    page.looked(true);
    page.looked(true, 20_000);
    page.looked(false);
    expect((await draws(1))[0]).toBe(1);
    page.close();
  } finally { jest.useRealTimers(); }
});

test("a page that moves and comes in a size that nobody gave it is taken as it is, each time a while later where that does nothing", async () => {
  jest.useFakeTimers();
  const their = theirs({ dots: 1 }), frames: (ControlFrame | null)[] = [], TAKES = "Page.captureScreenshot";
  try {
    await their.begins();
    const page = await their.openPage({ onFrame: (frame) => { frames.push(frame); }, onExit: () => undefined });
    page.looked(true);
    await page.view({ width: 900, height: 600, sharpness: 1 });
    their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId: "first", url: SITE } });
    await settles();
    /** it draws for so long, without a rest: so often it was taken as it is */
    const draws = async (width: number, height: number, ms: number): Promise<number> => {
      const all = their.asked();
      for (let at = 0; at < ms; at += 50) { their.draws(width, height, `${width} ${at}`); jest.advanceTimersByTime(50); await settles(); }
      return all.filter((method) => method === TAKES).length;
    };
    // the last one of the size before may be on its way
    expect(await draws(1_200, 757, 200)).toBe(0);
    their.takes = picture(900, 600, "as it is");
    expect([await draws(1_200, 757, 800) > 0, frames.at(-1)]).toMatchObject([true, { width: 900, height: 600, data: expect.stringContaining(their.takes) }]);
    // from then on it comes by itself
    expect(await draws(900, 600, 2_000)).toBe(0);
    their.takes = picture(1_200, 757);
    const many = await draws(1_200, 757, 16_000);
    expect([many >= 8, many <= 14, frames.every((frame) => !frame || frame.width === 900)]).toEqual([true, true, true]);
    page.close();
  } finally { jest.useRealTimers(); }
});

test("what is done in a page there waits until something of it is drawn, as Chrome lets no press in before that, and no longer than a while", async () => {
  jest.useFakeTimers();
  const their = theirs({ dots: 1 }), navigates = (loaderId: string): void => { their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId, url: SITE } }); }, draws = (loaderId: string): void => { their.says("Page.lifecycleEvent", { name: "firstPaint", frameId: "page-1", loaderId }); };
  try {
    await their.begins();
    const page = await their.openPage({ onFrame: () => undefined, onExit: () => undefined });
    navigates("first");
    await settles();
    their.heard("");
    const pressed = page.input(clicked(100, 200));
    await settles();
    // that is what was drawn of the one before
    draws("another");
    await settles();
    expect(their.heard(PRESSES)).toEqual([]);
    draws("first");
    await pressed;
    expect(their.heard(PRESSES)).toHaveLength(3);
    // from then on nothing waits
    void page.input(clicked(100, 200));
    await settles();
    expect(their.heard(PRESSES)).toHaveLength(3);
    // an empty one draws nothing
    navigates("second");
    await settles();
    void page.input(clicked(100, 200));
    await settles();
    expect(their.heard(PRESSES)).toEqual([]);
    jest.advanceTimersByTime(1_000);
    await settles();
    expect(their.heard(PRESSES)).toHaveLength(3);
    page.close();
  } finally { jest.useRealTimers(); }
});

test("what waits for that is not sent, and says so, once it would go to another page, a dialog is open, or whoever meant it has the page no more", async () => {
  const their = theirs({ dots: 1 }), ends = new AbortController();
  const navigates = (loaderId: string): void => { their.says("Page.frameNavigated", { frame: { id: "page-1", loaderId, url: SITE } }); }, draws = (loaderId: string): void => { their.says("Page.lifecycleEvent", { name: "firstPaint", frameId: "page-1", loaderId }); };
  await their.begins();
  const page = await their.openPage({ onFrame: () => undefined, onExit: () => undefined });
  /** It is pressed as that one has just come, and then something else happens: what was said of that at once, and how many presses went there, also once something is drawn. */
  const presses = async (loaderId: string, happens: () => void, drawn = loaderId): Promise<[said: string | undefined, went: number]> => {
    navigates(loaderId);
    await settles();
    their.heard("");
    let said: string | undefined;
    page.input(clicked(100, 200), undefined, ends.signal).then(() => { said = "done"; }, ({ message }: Error) => { said = message; });
    await settles();
    happens();
    await settles();
    const at = said;
    draws(drawn);
    await settles();
    return [at, their.heard(PRESSES).length];
  };
  expect(await presses("first", () => navigates("second"), "second")).toEqual(["another page came first", 0]);
  expect(await presses("third", () => their.says("Page.javascriptDialogOpening", { type: "confirm", url: SITE, message: "Sure?" }))).toEqual(["a dialog of the page is open", 0]);
  their.says("Page.javascriptDialogClosed", {});
  expect(await presses("fourth", () => ends.abort(new Error("they have it now")))).toEqual(["they have it now", 0]);
  page.close();
});
