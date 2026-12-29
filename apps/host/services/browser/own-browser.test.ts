import { expect, setSystemTime, test } from "bun:test";
import { Gate } from "../../../../packages/browser/gate.ts";
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import { Cdp, type Message } from "./chrome-cdp.ts";
import { ownBrowser } from "./own-browser.ts";
import { clicked } from "./page-input.ts";

const SITE = "https://shop.test/", settles = async (): Promise<void> => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
/** as much of a JPEG as says how large it is */
const picture = (width: number, height: number, of = ""): string => Buffer.concat([Buffer.from([255, 216, 255, 192, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255]), Buffer.from(of)]).toString("base64");

/** The person's Chrome, whose window is on a screen with so many dots to a pixel, and whose clock is that many seconds behind. */
function theirs(is: { dots: number; behind?: number }) {
  const asked: Message[] = [];
  let made = 0;
  const chrome: Cdp = new Cdp((message) => {
    asked.push(message);
    const { id, method, sessionId } = message, answers = (result: Record<string, unknown> = {}): void => { queueMicrotask(() => chrome.takes({ id: id!, result })); };
    const comes = (targetId: string): void => chrome.takes({ method: "Target.attachedToTarget", params: { sessionId: `on ${targetId}`, targetInfo: { targetId, type: "page", url: "about:blank" } } });
    if (method === "Target.setAutoAttach" && sessionId === undefined) comes("keeper");
    if (method === "Target.createTarget") {
      comes(`page-${made += 1}`);
      return answers({ targetId: `page-${made}` });
    }
    if (method === "Target.getTargetInfo") return answers({ targetInfo: { type: "page", title: "Shop", url: SITE } });
    if (method === "Page.getNavigationHistory") return answers({ currentIndex: 0, entries: [{ id: 1, url: SITE }] });
    if (method === "Page.getFrameTree") return answers({ frameTree: { frame: { id: sessionId!.slice(3), loaderId: "first", url: SITE } } });
    answers();
  });
  const { gate, openPage } = ownBrowser({ mac: true, gate: (says) => new Gate(chrome, { named: () => true, leads: async () => true, came: () => true }, says, () => undefined, { made: new Map(), changed: () => undefined }) });
  return {
    openPage, begins: () => gate.begins(),
    says: (method: string, params: Record<string, unknown>, page = 1) => chrome.takes({ method, params, sessionId: `on page-${page}` }),
    /** what a page was asked by that name since anything was read here */
    heard: (method: string, page = 1): unknown[] => asked.splice(0).filter((one) => one.method === method && one.sessionId === `on page-${page}`).map(({ params }) => params),
    /** a page that is so large in that window draws */
    draws(width: number, height: number, of = "", page = 1): void {
      chrome.takes({ method: "Page.screencastFrame", params: { data: picture(width * is.dots, height * is.dots, of), sessionId: 1, metadata: { deviceWidth: width, deviceHeight: height, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1_000 - (is.behind ?? 0) } }, sessionId: `on page-${page}` });
    },
  };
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
