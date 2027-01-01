import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Entity, Pane } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { inRow as standing } from "./rail-fits.ts";

const page = new Window({ url: "http://127.0.0.1/pane/pay/chat" }), document = page.document as unknown as Document, HOME = "|checkout";
const pane: Pane = { kind: "pane", id: "pay", title: "pay", folder: "/home/me/shop", agent: { id: "claude", name: "Claude" }, status: "idle", since: 1 };
const pc = { id: null, address: "", name: "PC", connection: "live", brief: false, seen: 1, watch: false, entities: new Map<string, Entity>([["pc", { kind: "pc", name: "PC", runtime: "herdr", version: "1", problem: null, workspaces: ["checkout"] }], ["pane:pay", pane], ["workspace:checkout", { kind: "workspace", id: "checkout", name: "checkout", panes: ["pay"], tabs: [] }]]) } satisfies PcView;

/** Whether a finger is what this device is pressed with: a field that gets the keyboard brings up one on the screen then. */
const finger = { matches: false, addEventListener() {}, removeEventListener() {} };
/** What the PC says of a file, where that is of matter. */
let says: ((url: string) => Promise<Response>) | undefined;
/** The room that a row of tabs has, where that is of matter. */
let room: ((row: HTMLElement) => number) | undefined;
const stands: Record<string, unknown> = {
  ...Object.fromEntries((["document", "navigator", "localStorage", "sessionStorage", "location", "history", "screen", "CSS", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLIFrameElement", "SVGElement", "ResizeObserver", "MutationObserver", "IntersectionObserver", "DOMRect"] as const).map((name) => [name, page[name]])),
  window: page, matchMedia: (asks: string) => asks === "(pointer: coarse)" ? finger : page.matchMedia(asks), getComputedStyle: page.getComputedStyle.bind(page), requestAnimationFrame: () => 0, cancelAnimationFrame() {}, IS_REACT_ACT_ENVIRONMENT: true,
  // what is in a file is of no matter here. An agent leaves out folders, and the PC finds which file its name stands for
  fetch: async (url: string) => await says?.(url) ?? Response.json({ error: { code: "not_found", message: "There is no such file", ...url.includes("named=") && { files: [`${pane.folder}/README.md`] } } }, { status: 404 }),
};
let had: (readonly [string, PropertyDescriptor | undefined])[] = [], root: Root, boxes: typeof import("./boxes.tsx"), put: typeof import("./change.ts").change, inPlace: () => readonly { id: number; at: string }[];
const all = page.HTMLElement.prototype as unknown as { focus: (this: HTMLElement, how?: FocusOptions) => void }, { focus } = all;
beforeAll(async () => {
  had = Object.keys(stands).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  Object.defineProperty(page.HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return room && this.matches("[role=navigation]") ? room(this) : 1_000; } });
  // as in a browser: what is out of sight takes no keyboard
  all.focus = function (how) { if (!this.closest("[hidden]")) focus.call(this, how); };
  await (await import("../words.ts")).learn();
  const { createRoot } = await import("react-dom/client"), { boxesOf, useOpen } = await import("./open.ts");
  boxes = await import("./boxes.tsx");
  ({ change: put } = await import("./change.ts"));
  inPlace = () => boxesOf(HOME);
  const busy = { current: new Set<number>() };
  const Page = () => { const open = useOpen(HOME); return open.length > 0 ? createElement(boxes.Boxes, { pc, pane, workspace: HOME, boxes: open, sees: () => true, busy, size: null, resize() {} }) : null; };
  document.body.innerHTML = '<a href="#" id="link 0">README.md</a><a href="#" id="link 1">main.ts</a><a href="#" id="files" data-toggle-folder>Files</a><button id="more">More</button><textarea id="the terminal"></textarea><textarea id="the message box"></textarea><div id="beside"></div>';
  root = createRoot(document.getElementById("beside")!);
  await act(async () => root.render(createElement(Page)));
});
afterAll(async () => {
  await act(async () => root.unmount());
  all.focus = focus;
  Reflect.deleteProperty(page.HTMLElement.prototype, "clientWidth");
  for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name);
  await page.happyDOM.close();
});

/** From where a thing can be opened beside a pane. */
const PLACES = ["link 0", "link 1", "more", "the terminal", "a tab"] as const, FOLDER = `file/${encodeURIComponent(pane.folder)}`, SHORT = "file/docs%2FREADME.md;README.md", THINGS = ["file/README.md", SHORT, "file/main.ts", "changes", FOLDER];
const WAYS = ["a key", "the mouse", "the mouse in Safari"] as const;
type By = { by: typeof WAYS[number] };
/** `turns`: the button of the folder, which closes that as well where it is in sight. */
type Step = { opens: string; from: typeof PLACES[number] } & By | { closes: "in sight" | "behind it" } & By | { turns: "the folder" } & By | { goes: "the message box"; again?: true } | { again: true; goes?: never };
const by = fc.constantFrom(...WAYS);
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ opens: fc.constantFrom(...THINGS), from: fc.constantFrom(...PLACES), by }) }, { weight: 4, arbitrary: fc.record({ closes: fc.constantFrom("in sight" as const, "in sight" as const, "behind it" as const), by }) },
  fc.record({ turns: fc.constant("the folder" as const), by }), fc.constantFrom<Step>({ goes: "the message box" }, { again: true }, { goes: "the message box", again: true }),
);
const at = (): HTMLElement | null => document.activeElement as HTMLElement | null, nobody = (): boolean => at() === null || at() === document.body;
const front = (): HTMLElement | null => document.querySelector("[data-box]:not([hidden])"), row = (): HTMLElement | null | undefined => front()?.querySelector("[role=navigation]"), inRow = (): HTMLElement | null | undefined => row()?.querySelector("[aria-current]");
/** It stands there with all of its path. */
const named = (at: string): string => at.split(";")[0]!.split(/%2F|\//).at(-1)!;
/** Until the PC has said which file a name stands for. */
const finds = (): Promise<void> => act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
const frontThing = (): string | undefined => { const box = inPlace().find(({ id }) => String(id) === front()?.dataset["box"]); return box && named(box.at); };

test("whoever closes what they opened beside a pane has the keyboard where they opened it: at the link, the button of a menu, the terminal or the tab; or, where that is gone or out of sight, at the tab that has come in its place, and never brings up the keyboard of a tablet by that (#1230)", async () => {
  const README = "file/README.md", opens = (opens: string, from: typeof PLACES[number], by: By["by"] = "a key"): Step => ({ opens, from, by }), closes: Step = { closes: "in sight", by: "a key" }, behind: Step = { closes: "behind it", by: "a key" };
  await fc.assert(fc.asyncProperty(fc.constantFrom("a computer", "a tablet"), fc.array(step, { minLength: 1, maxLength: 9 }), async (on, steps) => {
    finger.matches = on === "a tablet";
    // nothing is left of the page before
    await act(async () => { put(HOME, () => []); boxes.reopen(HOME, () => false); });
    at()?.blur();
    /** From where each thing was opened last. */
    const from = new Map<string, HTMLElement | null>();
    /** A press: a key goes where the keyboard is, a mouse takes it along, and in Safari takes it from whoever has it. */
    const press = async (on: HTMLElement, how: typeof WAYS[number], does: () => void): Promise<void> => {
      if (how === "the mouse in Safari") at()?.blur(); else on.focus();
      await act(async () => { does(); });
      if (at()?.closest("[hidden]")) at()!.blur();
    };
    /** Where the keyboard has to be once `thing` is closed: with `own`, which closed it from elsewhere, or where that was opened. */
    const isBack = (thing: string, own?: HTMLElement | null): void => {
      const back = own ?? from.get(thing), can = back?.isConnected && !back.closest("[hidden]") && !(finger.matches && back.matches("textarea")) ? back : inRow();
      from.delete(thing);
      expect(inPlace().map(({ at }) => named(at))).not.toContain(thing);
      expect(nobody() ? "nowhere" : at()!.id || at()!.textContent).toBe(can ? can.id || can.textContent : "nowhere");
    };
    for (const one of steps) {
      if ("goes" in one && one.goes) document.getElementById(one.goes)!.focus();
      if ("again" in one) {
        const had = nobody() ? null : at();
        let isOpened = false;
        await act(async () => { isOpened = boxes.reopen(HOME, () => true) !== undefined; });
        if (isOpened && !front()!.contains(had)) from.set(frontThing()!, had);
      }
      else if ("turns" in one) {
        const own = document.getElementById("files")!, isShown = frontThing() === "shop";
        await press(own, one.by, () => { boxes.openBy(own, pc, HOME, { pane: "pay", at: FOLDER }, new Set(), false, true); });
        if (isShown) isBack("shop", one.by === "the mouse in Safari" ? null : own); else from.set("shop", own);
      }
      else if ("opens" in one) {
        const own = one.from === "a tab" ? inRow() : document.getElementById(one.from);
        if (!own) continue;
        const isShown = frontThing() === named(one.opens);
        // an entry of a menu stands elsewhere on the page, and goes with it
        const menu = one.from === "more" ? document.createElement("div") : undefined;
        if (menu) { menu.setAttribute("role", "menu"); menu.setAttribute("aria-labelledby", "more"); document.body.append(menu); }
        const link = one.from === "a tab" ? own : one.from.startsWith("link") ? own : (menu ?? document.body).appendChild(document.createElement("a"));
        await press(one.from === "more" ? link : own, one.from === "more" ? "a key" : one.by, () => { if (one.from === "the terminal") link.remove(); boxes.openBy(link, pc, HOME, { pane: "pay", at: one.opens }, new Set(), false, true); });
        if (one.opens === SHORT) await finds();
        menu?.remove();
        // it stands there already, for whoever is in it
        if (one.from !== "a tab" || !isShown) from.set(named(one.opens), one.from === "the terminal" && one.by === "the mouse in Safari" ? null : own);
      }
      else if ("closes" in one) {
        const all = inPlace(), shown = front()?.dataset["box"], id = one.closes === "in sight" ? shown : all.map(({ id }) => String(id)).find((id) => id !== shown);
        if (id === undefined) continue;
        const thing = named(all.find((box) => String(box.id) === id)!.at), cross = row()!.children[all.findIndex((box) => String(box.id) === id)]!.querySelectorAll("button")[1]!;
        await press(cross, one.by, () => { cross.click(); });
        isBack(thing);
      }
    }
  }), { numRuns: 80, examples: [
    ["a computer", [opens(README, "link 0"), closes]],
    // out of a terminal in which somebody writes
    ["a computer", [opens(README, "the terminal"), closes]], ["a tablet", [opens(README, "the terminal"), closes]],
    // opened anew by somebody who writes; pressed again by one who is in it; and closed by a button that has the keyboard
    ["a computer", [opens(README, "link 0"), closes, { goes: "the message box", again: true }, closes]],
    ["a computer", [opens(README, "link 0"), opens(README, "a tab"), closes]], ["a computer", [opens(FOLDER, "link 0"), { turns: "the folder", by: "a key" }]],
    // by a short name, for which another tab stands there until the PC has found it
    ["a computer", [opens(README, "link 0"), opens(SHORT, "link 1"), closes]], ["a computer", [opens(README, "link 0"), opens(SHORT, "a tab"), closes]],
    // while another one stands there: opened by nobody who had the keyboard, and out of a file that is closed by then
    ["a computer", [opens(README, "the terminal", "the mouse in Safari"), opens("changes", "link 0"), behind]], ["a computer", [opens(README, "link 0"), opens("changes", "a tab"), opens("file/main.ts", "link 1"), behind, behind]],
  ] });
});

/** What can stand at a path: each is drawn by a part of its own, with a head of its own. */
const CONTENTS: Record<string, () => Response> = {
  "a text": () => new Response("Words\n", { headers: { "content-type": "text/plain", etag: '"1"', allow: "GET, PUT" } }), "a text nobody may change": () => new Response("Words\n", { headers: { "content-type": "text/plain", etag: '"1"' } }),
  "a picture": () => new Response("", { headers: { "content-type": "image/png", etag: '"1"' } }), "nothing it can show": () => new Response("", { headers: { "content-type": "application/zip", etag: '"1"' } }),
  "a folder": () => Response.json({ path: `${pane.folder}/README.md`, entries: [{ name: "main.ts", folder: false, size: 1 }] }, { headers: { etag: '"1"' } }), "nothing": () => Response.json({ error: { code: "not_found", message: "There is no such file" } }, { status: 404 }),
};
test("whoever has come to a button over what they opened has the keyboard there still once the PC has said what that is (#8956)", async () => {
  /** Which button that is: which one of which tab, for two files may have one name. */
  const buttonOf = (one: Element | null): string => { const tabs = Array.from(row()!.children), nth = tabs.findIndex((tab) => tab.contains(one)); return one === null || one === document.body ? "nowhere" : nth < 0 ? one.getAttribute("aria-label") ?? one.textContent : `button ${Array.from(tabs[nth]!.querySelectorAll("button")).indexOf(one as HTMLButtonElement)} of tab ${nth}`; };
  const open = (thing: string): Promise<void> => act(async () => { boxes.openBy(document.getElementById("link 0")!, pc, HOME, { pane: "pay", at: thing }, new Set(), false, true); });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(CONTENTS)), fc.subarray(["file/main.ts", "changes", "file/docs%2FREADME.md"]), fc.nat({ max: 9 }), async (what, others, nth) => {
    says = undefined;
    await act(async () => { put(HOME, () => []); boxes.reopen(HOME, () => false); });
    for (const one of others) await open(one);
    const comes = Promise.withResolvers<void>();
    says = async () => { await comes.promise; return CONTENTS[what]!(); };
    await open("file/README.md");
    const buttons = front()!.querySelectorAll<HTMLElement>("header button"), on = buttons[nth % buttons.length]!, which = buttonOf(on);
    on.focus();
    await act(async () => { comes.resolve(); for (let turn = 0; turn < 40; turn++) await Promise.resolve(); });
    expect([buttonOf(at()), front()!.contains(at())]).toEqual([which, true]);
  }), { numRuns: 60, examples: [...Object.keys(CONTENTS).map((what): [string, string[], number] => [what, [], 1]), ["a text", ["file/docs%2FREADME.md"], 2]] });
  says = undefined;
});

test("the tabs of the files stand where they stood whichever is chosen, though each has a row of its own, as wide as its own buttons leave it (#8956)", async () => {
  const { withFront } = await import("./with-open.ts"), KINDS = ["a text", "a text nobody may change", "a picture", "nothing it can show"];
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(...KINDS), { minLength: 4, maxLength: 9 }), fc.integer({ min: 300, max: 900 }), fc.integer({ min: 20, max: 90 }), fc.array(fc.nat({ max: 8 }), { minLength: 1, maxLength: 7 }), async (kinds, wide, button, chosen) => {
    /** How wide the row in sight has been, one after the other: until its file has come it has no buttons of its own. */
    const measured: number[] = [], names = kinds.map((_, n) => `f${n}.ts`), settles = (): Promise<void> => act(async () => { for (let turn = 0; turn < 40; turn++) await Promise.resolve(); });
    room = (of) => {
      if (of.closest("[hidden]")) return 0;
      const now = wide - button * (of.closest("header")!.querySelectorAll("button").length - of.querySelectorAll("button").length);
      if (measured.at(-1) !== now) measured.push(now);
      return now;
    };
    says = async (url) => CONTENTS[kinds[Number(/f(\d)\.ts/.exec(decodeURIComponent(url))![1])]!]!();
    await act(async () => { put(HOME, () => []); });
    let begin = 0, last = wide;
    for (const one of [0, ...chosen.map((n) => n % kinds.length)]) {
      measured.length = 0;
      await act(async () => { put(HOME, (boxes) => boxes.length > 0 ? withFront(boxes, 100 + one) : names.map((name, n) => ({ id: 100 + n, pane: "pay", at: `file/${name}`, was: [], seen: n === 0 ? 1 : 0 }))); });
      await settles();
      for (const width of measured) [begin] = standing(names.length, one, last = width, begin);
      expect([one, Array.from(row()!.querySelectorAll<HTMLElement>("[data-file]"), (tab) => names[Number(tab.dataset["file"]) - 100])]).toEqual([one, names.slice(...standing(names.length, one, last, begin))]);
    }
  }), { numRuns: 25, examples: [[["a text", "a text", "nothing it can show", "a text"], 352, 20, [6]]] });
  room = says = undefined;
});
