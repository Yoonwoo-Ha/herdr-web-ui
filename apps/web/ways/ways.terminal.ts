import { unfolded } from "./unfolded.ts";
import { deepEqual, equal, match, notEqual, ok } from "node:assert/strict";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import { panesIn } from "../../../packages/wire/shape.ts";
import type { Pane, Pc, Shape, Tab, Workspace } from "../../../packages/wire/v1.ts";
import type { Way } from "./run.ts";
import { push, talk } from "./shop.ts";
import type { ScriptedPc } from "./server.ts";
import type { ScriptedTerminal } from "./terminal.ts";
import { ANDROID, asGboard, box, gone, see, show, sleepy, tap, until, type Ways } from "./ways.ts";

/** The program under it wants the mouse, as herdr always does. */
const MOUSE = "\x1b[?1000h\x1b[?1006h";
/** What a PC tells of a config.toml with these prefixes, and with `bindings` in place of what herdr has by itself. */
export const boundTo = (prefixes: string[], bindings: Record<string, string[]>): NonNullable<ScriptedPc["herdrKeys"]> => ({ prefix: prefixes[0]!, prefixes, bindings: {
  help: ["prefix+?"], settings: ["prefix+s"], workspace_picker: ["prefix+w"], goto: ["prefix+g"], new_workspace: ["prefix+shift+n"], previous_workspace: [], next_workspace: [], new_tab: ["prefix+c"], rename_tab: ["prefix+shift+t"], previous_tab: ["prefix+p"],
  next_tab: ["prefix+n"], switch_tab: ["prefix+1..9"], split_vertical: ["prefix+v"], split_horizontal: ["prefix+minus"], zoom: ["prefix+z"], toggle_sidebar: ["prefix+b"], ...bindings,
} });
const TERMINAL = "/pane/pay/terminal";
/** Every report of the mouse in what was typed. */
const REPORTS = /\p{Cc}\[<\d+;\d+;\d+[Mm]/gu;
/** Those of a mouse that only moves. */
const HOVERS = /\p{Cc}\[<35;\d+;\d+M/gu;

const face = (page: Page): Locator => page.locator("section.terminal").first();
const canvas = (page: Page): Locator => face(page).locator(".pane-canvas");
/** An agent in the list, which lies over the pane one was in. */
const listed = (page: Page, title: string): Locator => page.locator(".agents").getByRole("link", { name: title });
/** Looks for `text`, and answers how to read which one of them it is at. */
const findIn = async (page: Page, text: string): Promise<() => Promise<string | null>> => {
  await page.getByRole("button", { name: "More", exact: true }).first().click();
  await page.getByText("Find in terminal").click();
  const bar = page.getByRole("search");
  await bar.getByRole("searchbox").fill(text);
  await page.keyboard.press("Enter");
  return () => bar.getByRole("status").textContent();
};
/** Which `word` on the screen the strongest mark lies on. */
const marked = (page: Page, word: string): Promise<string | null> => face(page).evaluate((face, word) => {
  const mark = face.querySelector(".pane-places [data-strong]")?.getBoundingClientRect(), rows = face.querySelector(".terminal-fold") ?? face.querySelector(".xterm-screen")!;
  const texts = rows.ownerDocument.createTreeWalker(rows, 4), range = rows.ownerDocument.createRange();
  for (let text = texts.nextNode(); mark && text; text = texts.nextNode()) for (const { index } of text.textContent!.matchAll(new RegExp(word, "gi"))) {
    range.setStart(text, index);
    range.setEnd(text, index + word.length);
    const { left, right, top, bottom } = range.getBoundingClientRect(), middle = (mark.top + mark.bottom) / 2;
    if (Math.abs(left - mark.left) < 3 && Math.abs(right - mark.right) < 3 && top < middle && middle < bottom) return range.toString();
  }
  return null;
}, word);
export const typing = async (page: Page): Promise<boolean> => await page.locator("textarea.xterm-helper-textarea:focus").count() > 0;
/** Until a menu that comes up from below stands, with its foot at that of the screen. */
const up = (menu: Locator): Promise<void> => until(() => menu.evaluate((menu) => menu.getAnimations().length === 0 && Math.round(menu.getBoundingClientRect().bottom) === innerHeight));
/** Until `text` is in sight there. What a screen reader is told stays as it was for a moment after the lines have moved. */
const shows = (page: Page, text: string): Promise<void> => until(() => face(page).evaluate((face, text) => {
  const drawn = face.cloneNode(true) as Element;
  for (const told of drawn.querySelectorAll(".pane-canvas .visually-hidden")) told.remove();
  return drawn.textContent!.includes(text);
}, text));

type At = [x: number, y: number];
/** Fingers, by their numbers: where each is at each step, until it is lifted. WebKit lets no script make a touch, so it gets an event that has all of one that is read. */
export const fingers = (page: Page, steps: readonly Record<number, At>[], ms = 16): Promise<void> => page.locator("body").evaluate(async (body, { steps, ms }) => {
  const down = new Map<string, { identifier: number; target: Element; clientX: number; clientY: number; pageX: number; pageY: number }>();
  for (const step of [...steps, {}] as Record<string, [number, number]>[]) {
    for (const id of new Set([...down.keys(), ...Object.keys(step)])) {
      const was = down.get(id), now = step[id];
      const touch = now ? { identifier: Number(id), target: was?.target ?? body.ownerDocument.elementFromPoint(...now)!, clientX: now[0], clientY: now[1], pageX: now[0], pageY: now[1] } : was!;
      if (now) down.set(id, touch);
      else down.delete(id);
      const touches = [...down.values()];
      touch.target.dispatchEvent(Object.assign(new Event(!was ? "touchstart" : now ? "touchmove" : "touchend", { bubbles: true, cancelable: true }), { touches, targetTouches: touches.filter(({ target }) => target === touch.target), changedTouches: [touch] }));
    }
    await new Promise((done) => setTimeout(done, ms));
  }
}, { steps, ms });
/** How many there are of what goes out with the frames that are drawn, once no more has come for a while. */
const settled = async (count: () => number): Promise<number> => { for (let now = -1; now !== count();) { now = count(); await Bun.sleep(500); } return count(); };
export const middle = async (part: Locator): Promise<At> => { const { x, y, width, height } = (await part.boundingBox())!; return [x + width / 2, y + height / 2]; };
/** With 50 ms from one place to the next it stands before it is lifted, and nothing glides on. */
const swipe = async (page: Page, by: number, ms?: number): Promise<void> => {
  const [x, y] = await middle(canvas(page));
  await fingers(page, Array.from({ length: 11 }, (_, step) => ({ 1: [x, y + by * step / 10] as At })), ms);
};
/** Where a word is on the screen. */
export const wordAt = (page: Page, word: string): Promise<At> => face(page).evaluate((face, word) => {
  const page = face.ownerDocument, rows = face.querySelector(".terminal-fold") ?? face.querySelector(".xterm-screen")!, texts = page.createTreeWalker(rows, 4), range = page.createRange();
  // some rows are kept ready above and below those that show
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    const at = text.textContent!.indexOf(word);
    if (at < 0) continue;
    range.setStart(text, at);
    range.setEnd(text, at + word.length);
    const { x, y, width, height } = range.getBoundingClientRect(), middle: [number, number] = [x + width / 2, y + height / 2];
    if (rows.contains(page.elementFromPoint(...middle))) return middle;
  }
  throw new Error(`${word} does not show`);
}, word);
/** The same of one that is about to be drawn, or drawn anew. */
const drawnAt = async (page: Page, word: string): Promise<At> => {
  let at: At | null = null;
  await until(async () => (at = await wordAt(page, word).catch(() => null)) !== null);
  return at!;
};
/** A terminal of herdr 1 with 200 lines, of which it keeps the old ones and shows what is asked for. `taken`: the last copy, once there are so many. As in Safari one that is still to come is lost with any that ends or begins meanwhile, and it has to begin within two seconds of a press, which letting go of a button is not; `lax`: as in Chrome it is not lost. */
async function oldLines(page: Page, pc: ScriptedPc) {
  await page.addInitScript(`globalThis.taken = []; globalThis.touched = 0; let pressed = -Infinity; addEventListener("copy", () => { touched += 1; }); for (const of of ["mousedown", "keydown"]) addEventListener(of, () => { pressed = performance.now(); }, true); Object.defineProperty(navigator, "clipboard", { value: {
    writeText: async (text) => { touched += 1; taken.push(text); }, write: async ([item]) => { if (globalThis.old || performance.now() - pressed > 2_000) throw new Error("not here"); const before = touched += 1, text = await (await item.getType("text/plain")).text(); if (touched !== before && !globalThis.lax) throw new Error("changed"); taken.push(text); },
  } }); localStorage["ovis:terminal-display-mode"] = '"original"';`);
  const terminal = pc.terminal("pay"), all = Array.from({ length: 200 }, (_, row) => `row ${row}`), now = { behind: 0, above: 180 };
  let printed = all.length;
  terminal.grid = { columns: 60, rows: 20 };
  const draw = (): void => terminal.print(`${MOUSE}\x1b[?1003h\x1b[H${all.slice(now.above - now.behind).slice(0, 20).map((row) => `\x1b[2K${row}`).join("\r\n")}`);
  const print = (many: number): void => {
    for (let i = 0; i < many; i++) all.push(`row ${printed++}`);
    now.above += many;
    if (now.behind > 0) now.behind += many;
    draw();
  };
  pc.onReach = ({ by = 0, read }) => {
    const behind = Math.max(0, Math.min(now.above, now.behind - by)), text = read && all.slice(read.start.row, read.end.row + 1).map((row, i, { length }) => row.slice(i === 0 ? read.start.col : 0, i === length - 1 ? read.end.col + 1 : undefined)).join("\n");
    if (behind !== now.behind) { now.behind = behind; draw(); }
    return { ...now, ...text !== undefined && { text } };
  };
  draw();
  const taken = async (many: number): Promise<string> => { await until(async () => await page.evaluate<number>("taken.length") === many); return page.evaluate<string>("taken.at(-1)"); };
  return { all, now, print, draw, taken };
}
/** A phone's keyboard takes the lower part of what shows. */
export const keyboard = (page: Page, up: boolean): Promise<void> => page.evaluate((up) => {
  Object.defineProperty(visualViewport, "height", { configurable: true, get: () => innerHeight - (up ? 300 : 0) });
  visualViewport!.dispatchEvent(new Event("resize"));
}, up);
/** With `ovis:settings` and other settings of the old client, by their keys. */
export const chosen = (page: Page, all: Record<string, unknown>): Promise<unknown> => page.addInitScript((all) => { for (const [key, value] of Object.entries(all)) localStorage.setItem(`ovis:${key}`, JSON.stringify(value)); }, all);
/** A finger that stays on a word, and lets go. */
const hold = async (page: Page, word: string): Promise<void> => fingers(page, [{ 1: await wordAt(page, word) }], 700);

/** What was measured before the letters were here is in the end as with a page that has them from its start. `before`: the font that stands in for them, where some machines have one as wide as they are. */
const lettersLate = (measured: (terminal: ScriptedTerminal) => string | undefined, before?: string) => async ({ page, pc, open }: Way): Promise<void> => {
  if (before) await chosen(page, { settings: { terminalFontFamily: `"Ovis Mono", ${before}` } });
  const terminal = pc.terminal("pay"), letters = pc.hold(/\/JetBrainsMono-/), opened = open(TERMINAL);
  await until(() => !!measured(terminal));
  // its first screen brings a measure of its own
  terminal.print("$ here it is");
  await shows(page, "$ here it is");
  const others = measured(terminal);
  letters();
  await opened;
  await until(() => measured(terminal) !== others);
  const theirs = measured(terminal);
  [terminal.cell, terminal.sizes.length] = ["", 0];
  await page.reload();
  await until(() => !!measured(terminal));
  equal(measured(terminal), theirs);
};

/** Text with two quick spaces in two places, typed ahead of a new terminal: how it arrives. */
const quickSpaces = (touch: number, arrives: string): Ways[string] => ({ size: { width: 1200, height: 800 }, device: { platform: "MacIntel", touch }, async walk({ page, pc, open }) {
  pc.gone("question:q1");
  const typed = Promise.withResolvers<void>();
  pc.onChange = async () => {
    await typed.promise;
    const home = pc.entities.get("workspace:checkout") as Workspace;
    pc.terminal("new").print("$ ");
    pc.put({ kind: "pane", id: "new", title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }, { ...home, panes: [...home.panes, "new"], tabs: [...home.tabs, "new-tab"] }, { kind: "tab", id: "new-tab", name: null, shape: { pane: "new" }, alone: null });
    return "new";
  };
  pc.terminal("pay").print("$ here it is");
  await open(TERMINAL);
  // what takes the keys comes behind the first picture, and with the terminal at the latest
  await shows(page, "$ here it is");
  await page.getByRole("button", { name: "New tab" }).click();
  // no browser of a trial makes the full stop: Safari tells of it as the first, and Chrome as the second
  for (const [words, inputType] of [["ls ", "insertReplacementText"], ["-l ", "insertText"], ["x", undefined]] as const) {
    await page.keyboard.type(words);
    if (inputType) await page.evaluate((inputType) => { const field = document.activeElement as HTMLTextAreaElement, end = field.value.length; field.setSelectionRange(end - 1, end); if (field.dispatchEvent(new InputEvent("beforeinput", { inputType, data: ". ", cancelable: true }))) field.setRangeText(". ", end - 1, end, "end"); }, inputType);
  }
  typed.resolve();
  await until(() => pc.terminal("new").typed !== "");
  equal(pc.terminal("new").typed, arrives);
} });

interface Drawn {
  /** Draws everything anew, as Claude Code does: it has a cursor of its own, on which it leaves the terminal's, and that does not show. */
  draw: (under: readonly string[], typed?: string) => void;
  /** The rows that show whole, and how many lines there would be room for under each. */
  rows: () => Promise<Map<string, number>>;
  /** Waits until the last one that shows ends so. */
  ends: (last: string, room?: number) => Promise<Map<string, number>>;
}
/** With the keyboard of a phone up over an agent that has `under` below the line one types in: in a wide terminal, whose rows are folded there, and in one as wide as the phone. */
async function overKeys({ page, pc, open }: Way, under: readonly string[], walk: (drawn: Drawn) => Promise<void>): Promise<void> {
  const terminal = pc.terminal("pay"), host = face(page).locator(".pane-terminal");
  const draw: Drawn["draw"] = (under, typed = "") => {
    // lines that take two rows on a phone: fewer of them, as over a menu, make all that is drawn shorter
    const above = Array.from({ length: Math.min(30, 39 - under.length) }, (_, i) => `line-${i}${" and so on".repeat(terminal.grid.columns > 100 ? 7 : 0)}`);
    terminal.print(`\x1b[?2026h\x1b[?25l\x1b[2J\x1b[H${above.join("\r\n")}\r\n❯ ${typed}\x1b7\x1b[7m \x1b[27m\r\n${under.join("\r\n")}\x1b8\x1b[?2026l`);
  };
  const rows: Drawn["rows"] = async () => new Map(await host.evaluate((host) => {
    const { top, bottom } = host.getBoundingClientRect(), line = host.querySelector(".xterm-screen")!.getBoundingClientRect().height / 40;
    return [...host.querySelectorAll(host.hasAttribute("data-folded") ? ".terminal-fold-row" : ".ghostty-row")].map((row) => ({ text: row.textContent!.replace(/ and so on.*/, "").trim(), at: row.getBoundingClientRect() }))
      .filter(({ text, at }) => text && at.top > top - 1 && at.bottom < bottom + 1).map(({ text, at }) => [text, Math.floor((bottom - at.bottom + 1) / line)] as const);
  }));
  const ends: Drawn["ends"] = async (last, room = 0) => {
    let now = await rows();
    await until(async () => { const [text, under] = [...now = await rows()].at(-1) ?? [""]; return text.endsWith(last) && under === room; }).catch(() => ok(false, JSON.stringify([...now].slice(-4))));
    return now;
  };
  draw(under);
  await open(TERMINAL);
  for (const [columns, iPhone] of [[123, false], [44, true]] as const) {
    terminal.grid = { columns, rows: 40 };
    terminal.redraw();
    draw(under);
    // Android makes the page shorter for its keyboard, and an iPhone's takes a part of what shows
    await page.setViewportSize({ width: 390, height: iPhone ? 844 : 470 });
    await tap(canvas(page));
    if (iPhone) await keyboard(page, true);
    await walk({ draw, rows, ends });
  }
}

/** What stands on the page, in its fields and in the stores of the device. */
const standsIn = (page: Page): Promise<string> => page.evaluate<string>(`(async () => {
  const all = [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.body.innerText, document.cookie, location.href, JSON.stringify(history.state), ...[...document.querySelectorAll("input:not([type=password]), textarea")].map((field) => field.value)];
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((done, fail) => { const opened = indexedDB.open(name); opened.onsuccess = () => done(opened.result); opened.onerror = () => fail(opened.error); });
    for (const store of db.objectStoreNames) all.push(JSON.stringify(await new Promise((done, fail) => { const read = db.transaction(store).objectStore(store).getAll(); read.onsuccess = () => done(read.result); read.onerror = () => fail(read.error); })));
    db.close();
  }
  return all.join("\\n");
})()`);

/** Nor does a field for a password have it: these ways type into the terminal alone. */
const nowhereIn = async (page: Page, when: string): Promise<void> => {
  // what is written down a moment later is there by then
  await Bun.sleep(400);
  const fields = await page.locator("input[type=password]").evaluateAll((all) => all.map((field) => (field as HTMLInputElement).value).join());
  ok(!`${await standsIn(page)}${fields}`.includes("tulip"), when);
};

export const TERMINAL_WAYS: Ways = {
  "opened at a terminal, a page asks for what draws that beside its own start, and for the chat and the menus once it is here": { async walk({ page, pc, open }) {
    const asked = (file: RegExp) => new Set(pc.parts.filter((path) => file.test(path))), face = /\/face-.*\.js$/, rest = /\/(?:markdown|pane-menu|count)/;
    // from the second visit on they come at once after what draws the page
    await page.addInitScript("Object.defineProperty(navigator.serviceWorker, 'controller', { value: {} })");
    const start = pc.hold(/\/index-.*\.js$/), engine = pc.hold(/\.wasm$/), opened = open(TERMINAL);
    await until(() => asked(face).size > 0);
    start();
    await opened;
    // the chat would come as soon as the PC is there, which is before anybody can look at a terminal of it
    await until(() => pc.terminal("pay").opened > 0);
    deepEqual([...asked(rest)], []);
    // it was the terminal's, and not the chat's
    equal(asked(face).size, 1);
    engine();
    await until(() => asked(rest).size > 0);
  } },

  "a terminal whose engine did not come is drawn as soon as there is a connection again": { async walk({ page, pc, open }) {
    pc.lacks = /\.wasm$/;
    pc.terminal("pay").print("$ here it is");
    await open(TERMINAL);
    await see(page.getByText("This terminal could not be drawn."));
    pc.lacks = null;
    pc.off = true;
    pc.cut();
    await Bun.sleep(500);
    pc.off = false;
    await shows(page, "$ here it is");
  } },

  "letters that come late to a phone get the room they need": { walk: lettersLate(({ cell }) => cell) },

  "a terminal that is there before its letters gets the size they have": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, walk: lettersLate(({ sizes }) => sizes.at(-1), "Times, serif") },

  "the terminal opens from a chat, and back is where one was in it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    pc.terminal("pay").print("$ here it is");
    await open();
    const line = page.getByText("Line 30.");
    await show(line);
    await Bun.sleep(300);
    const before = Math.round((await line.boundingBox())!.y);
    await tap(page.getByRole("link", { name: "Terminal" }));
    await shows(page, "$ here it is");
    pc.say("pay", { type: "text", id: "news", at: Date.now(), text: "News" });
    await tap(page.getByRole("link", { name: "Chat" }));
    await see(line);
    const now = Math.round((await line.boundingBox())!.y);
    ok(Math.abs(now - before) <= 2, `moved from ${before} to ${now}`);
    await gone(face(page));
  } },

  "from the chat of a phone one comes back to the newest line of a long terminal, though another device has given it another size meanwhile": { async walk({ page, pcs, open }) {
    const terminal = pcs.get("mini")!.terminal("flag"), newest = page.getByRole("button", { name: "To the newest" });
    // the last ones take one row there, and two or more here
    terminal.print(`${Array.from({ length: 20_000 }, (_, i) => `long ${i}\r\n`).join("")}${Array.from({ length: 200 }, (_, i) => `wide ${i} ${"w".repeat(70)}\r\n`).join("")}at the end`);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "at the end");
    for (let round = 0; round < 4; round++) {
      await tap(page.getByRole("link", { name: "Chat" }).first());
      await until(() => !page.url().endsWith("/terminal"));
      terminal.grid = { columns: 120, rows: 42 };
      terminal.redraw();
      await tap(page.getByRole("link", { name: "Terminal" }).first());
      await see(canvas(page));
      terminal.print(`\r\nnew in round ${round}`);
      await until(async () => (await wordAt(page, `new in round ${round}`).catch(() => null)) !== null);
      await page.waitForTimeout(300);
      deepEqual([round, await newest.count(), await wordAt(page, `new in round ${round}`).then(() => true, () => false)], [round, 0, true]);
    }
  } },

  "in the size that another device gave a terminal a program draws its frame anew over the one before, and none of that is left": { size: { width: 1400, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), frame = (n: number, columns: number): string => `${"=".repeat(columns)}\r\nframe ${n}\r\n`;
    const rows = async (): Promise<string[]> => (await canvas(page).locator(".ghostty-row").allTextContents()).map((row) => row.trim()).filter((row) => /=|frame/.test(row));
    await chosen(page, { renderer: "dom" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    terminal.theirs = true;
    for (const columns of [60, 90]) {
      terminal.turns({ columns, rows: 20 }, `\x1b[H\x1b[2J${frame(1, columns)}`, false);
      await shows(page, "frame 1");
      // it climbs over its two rows, and draws them again
      for (const n of [2, 3]) terminal.print(`\x1b[2A\r\x1b[J${frame(n, columns)}`);
      await shows(page, "frame 3");
      deepEqual([columns, await rows()], [columns, ["=".repeat(columns), "frame 3"]]);
    }
  } },

  "a small move on a trackpad moves the old lines of a terminal by less than a row, and those of a program on a screen of its own not at all": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pcs, open }) {
    const terminal = pcs.get("mini")!.terminal("flag");
    terminal.print(`${Array.from({ length: 300 }, (_, i) => `row ${i} end\r\n`).join("")}$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "row 299 end");
    /** How far the row of that text goes from where it stands by a small move, picture by picture until it rests, and how high it is. */
    const goes = async (text: string): Promise<{ far: number[]; rests: number; height: number }> => {
      await page.evaluate(`{ const row = () => [...document.querySelectorAll("section.terminal .pane-canvas .ghostty-row")].find((one) => one.textContent.includes(${JSON.stringify(text)}))?.getBoundingClientRect(), { top, height } = row();
        globalThis.went = { far: [], height, moved: 0, looks: true }; const look = () => { const by = (row()?.top ?? Infinity) - top; if (by !== went.far.at(-1)) { went.far.push(by); went.moved = performance.now(); } if (went.looks) requestAnimationFrame(look); }; look(); }`);
      const heard = page.evaluate("new Promise((done) => addEventListener('wheel', () => done(performance.now()), { once: true }))");
      await page.evaluate("0");
      await page.mouse.wheel(0, -7);
      await heard;
      // it glides on for a moment after the last move
      await page.waitForTimeout(400);
      await until(() => page.evaluate<boolean>("performance.now() - went.moved > 400"));
      const { far, height } = await page.evaluate<{ far: number[]; height: number }>("(went.looks = false, went)");
      return { far, rests: far.at(-1)!, height };
    };
    await canvas(page).hover();
    const { far, rests, height } = await goes("row 285 end");
    ok(Math.max(...far) > 2 && far.every((by) => by > -1 && by < height - 2), `it went ${far.join(", ")} of ${height}`);
    // nearer to where it stood than to the next one, it rests there on a whole row
    ok(Math.abs(rests) < 0.6, `it rests at ${rests}`);
    // a program has a screen of its own, which has no line above
    terminal.print("\x1b[?1049h\x1b[Hits own screen");
    await shows(page, "its own screen");
    await page.waitForTimeout(300);
    deepEqual((await goes("its own screen")).far, [0]);
  } },

  "a terminal draws the colour that a program gives a cell, and a picture where it is put, until it is taken away": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pcs, open }) {
    const terminal = pcs.get("mini")!.terminal("flag");
    /** The colour in the middle of a cell, as it is seen. */
    const at = async (column: number, row: number): Promise<number[]> => {
      const { x, y, width, height } = (await canvas(page).locator(".xterm-screen").boundingBox())!, { columns, rows } = terminal.grid, clip = { x: Math.round(x + (column + 0.5) * width / columns) - 1, y: Math.round(y + (row + 0.5) * height / rows) - 1, width: 2, height: 2 };
      const picture = (await page.screenshot({ clip })).toString("base64");
      return page.evaluate(async (picture) => {
        const image = new Image();
        image.src = `data:image/png;base64,${picture}`;
        await image.decode();
        const drawn = document.createElement("canvas").getContext("2d")!;
        drawn.drawImage(image, 0, 0);
        return [...drawn.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      }, picture);
    };
    const isLike = (seen: number[], wanted: number[]): boolean => seen.every((part, i) => Math.abs(part - wanted[i]!) < 12);
    terminal.print("\x1b[2J\x1b[H\x1b[48;2;20;180;60m          \x1b[0m\r\n$ ");
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "$");
    await until(async () => isLike(await at(4, 0), [20, 180, 60]));
    const ground = await at(6, 6);
    // one point of it, drawn over ten cells and four rows
    terminal.print(`\x1b[5;3H\x1b_Ga=T,f=24,s=1,v=1,c=10,r=4,i=7;${Buffer.from([220, 30, 40]).toString("base64")}\x1b\\`);
    await until(async () => isLike(await at(6, 6), [220, 30, 40]));
    ok(isLike(await at(16, 6), ground));
    terminal.print("\x1b_Ga=d,d=I,i=7\x1b\\");
    await until(async () => isLike(await at(6, 6), ground));
    ok(isLike(await at(4, 0), [20, 180, 60]));
  } },

  "the old lines of a terminal are there once after the line was cut and came back twice, with what came meanwhile, and one goes on reading where one was": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pcs, open }) {
    const terminal = pcs.get("mini")!.terminal("flag"), lines = (from: number, to: number): string => Array.from({ length: to - from }, (_, i) => `row ${from + i} end\r\n`).join("");
    terminal.print(`${lines(100, 400)}$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "row 399 end");
    const first = async (): Promise<string> => { let last = ""; await until(async () => { const now = (await page.locator("section.terminal .ghostty-row").allTextContents()).find((row) => row.includes("row "))?.trim() ?? "", same = now !== "" && now === last; last = now; await Bun.sleep(120); return same; }); return last; };
    const newest = await first();
    await canvas(page).hover();
    await page.mouse.wheel(0, -2_000);
    await until(async () => await first() !== newest);
    const reads = await first();
    for (const [from, to] of [[400, 410], [410, 420]] as const) {
      const before = terminal.opened;
      terminal.cut();
      terminal.print(`\r${lines(from, to)}$ `);
      await until(() => terminal.opened > before);
      await page.waitForTimeout(300);
      equal(await first(), reads);
    }
    // of the oldest, of one in the midst, of one that came while it was cut and of the newest there is one
    for (const n of [100, 250, 399, 405, 419]) {
      const count = await findIn(page, `row ${n} end`);
      await until(async () => /^\d+\/\d+$/.test(await count() ?? ""));
      deepEqual([n, await count()], [n, "1/1"]);
      await page.keyboard.press("Escape");
      await gone(page.getByRole("search"));
    }
    await shows(page, "row 419 end");
  } },

  "a terminal one comes back to shows what it showed, until the PC says what it shows now": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), goes = (name: string): Promise<void> => page.getByRole("link", { name }).first().click();
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    terminal.print("\x1b[?2004h\x1b[?1h\x1b[>4;2m$ here it is");
    await open(TERMINAL);
    await shows(page, "$ here it is");
    await goes("Chat");
    await gone(face(page));
    terminal.print("\r\n$ and more");
    // the PC is there, and nothing of what it says comes
    terminal.misses = true;
    await goes("Terminal");
    await shows(page, "$ here it is");
    // what is pasted then is one piece for it, and a key what the program asked for, as they would be a moment later
    await page.evaluate("{ const data = new DataTransfer(); data.setData('text/plain', 'one\\ntwo'); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); }");
    for (const key of ["ArrowUp", "Control+Enter"]) await page.keyboard.press(key);
    await see(page.getByText("Opening the terminal…"));
    terminal.misses = false;
    terminal.cut();
    await shows(page, "$ and more");
    await until(() => terminal.typed === "\x1b[200~one\rtwo\x1b[201~\x1bOA\x1b[27;5;13~");
  } },

  "the notice of a terminal that is still opening gives way to the open list on a phone, and is there again behind it": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), hold = pc.hold(/\/sheet-/);
    terminal.misses = true;
    try {
      await open(TERMINAL);
      const notice = page.getByText("Opening the terminal…");
      await see(notice);
      await tap(page.locator("main > header").getByRole("link", { name: /^Back/ }));
      await see(page.getByRole("dialog", { name: "Workspaces" }));
      // it stood in the head of the pane, which is that of the list by now
      equal(await notice.count(), 0);
      await page.goBack();
      await see(notice);
    } finally { hold(); }
  } },

  ...Object.fromEntries(([["a PC", "en", { width: 1200, height: 800 }, /^herdr could not be started\. .*: \/srv\/herdr is not there, .* · (\d+)s$/], ["a phone", "ko", undefined, /^herdr를 시작하지 못했어요\. .*: \/srv\/herdr · (\d+)초$/]] as const).map(([device, language, size, says]): [string, Ways[string]] => [`on ${device} why the PC cannot open a terminal is said, and since when, until it can (#1012)`, { ...size && { size }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), start = new Date("2026-12-28T00:00:00Z"), notice = page.getByText(says);
    terminal.problem = "herdr could not be started. Set OVIS_HERDR_BIN to its full path: /srv/herdr is not there, or cannot be run";
    terminal.print("$ here");
    await page.addInitScript((language) => { localStorage.setItem("ovis:settings", JSON.stringify({ language })); }, language);
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    await open(TERMINAL);
    await until(async () => { await page.clock.runFor(200); return await notice.count() > 0; });
    const { opened } = terminal, since = async (): Promise<number> => Number(says.exec(await notice.first().innerText())![1]);
    // it stands there over every try, and counts on
    for (let last = 0; terminal.opened < opened + 3;) {
      await page.clock.runFor(500);
      const now = await since();
      ok(now >= last, `${now} s after ${last} s`);
      last = now;
    }
    ok(await since() >= 10);
    terminal.problem = null;
    await until(async () => { await page.clock.runFor(500); return await notice.count() === 0; });
    await page.clock.resume();
    await shows(page, "$ here");
  } }])),

  ...Object.fromEntries((["a PC", "a phone"] as const).map((device) => [`on ${device} who read further up in a terminal reads on there after a look at another one`, { ...device === "a PC" && { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } }, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    // the title counts those that ask something: none does at first
    pc.change("pay", { status: "working" });
    const mini = pcs.get("mini")!, terminal = mini.terminal("flag"), newest = page.getByRole("button", { name: "To the newest" });
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print(`${Array.from({ length: 200 }, (_, i) => `line ${i + 1} of 200\r\n`).join("")}$ `);
    pc.terminal("pay").print("another one");
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "line 200 of 200");
    /** The first line that shows, once nothing glides any more. */
    const first = async (): Promise<number> => {
      const look = (): Promise<number> => face(page).evaluate((face) => {
        const top = face.querySelector(".pane-terminal")!.getBoundingClientRect().top;
        face.querySelector(".ghostty-text")!.dispatchEvent(new Event("focusin"));
        for (const row of face.querySelectorAll(".ghostty-row")) { const at = /line (\d+) of/.exec(row.textContent!); if (at && row.getBoundingClientRect().top >= top - 4) return Number(at[1]); }
        return 0;
      });
      let at = -1, since = 0;
      await until(async () => { const now = await look(); if (now !== at) [at, since] = [now, Date.now()]; await Bun.sleep(50); return Date.now() - since > 400; });
      return at;
    };
    const up = async (): Promise<void> => {
      if (device === "a PC") { await canvas(page).hover(); for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -100); }
      // one who has just come back may be there before the old lines are
      else await until(async () => { await face(page).locator(".ghostty-text").evaluate((box) => { box.scrollTop -= 40 * (box.querySelector(".ghostty-row")?.getBoundingClientRect().height ?? 0); }); await Bun.sleep(100); return await newest.isVisible(); });
      await see(newest);
    };
    const away = async (meanwhile = async (): Promise<void> => {}): Promise<void> => {
      // as by a press on another one: the page is not loaded anew
      const goes = (path: string): Promise<void> => page.evaluate((path) => { const link = document.createElement("a"); link.href = path; document.querySelector("main")!.append(link); link.click(); link.remove(); }, path);
      const { opened } = terminal;
      await goes(TERMINAL);
      await shows(page, "another one");
      await meanwhile();
      await goes("/pc/mini/pane/flag/terminal");
      await until(() => terminal.opened > opened);
      await until(async () => (await face(page).textContent())!.includes("of 200"));
    };
    await up();
    const read = await first();
    ok(read > 5 && read < 175, `it reads line ${read}`);
    await away(async () => terminal.print("and more\r\n".repeat(20)));
    equal(await first(), read);
    ok(await newest.isVisible());
    // who has gone back to the newest line comes back to that
    await newest.click();
    await gone(newest);
    await away();
    await shows(page, "and more");
    await gone(newest);
    // another run gives the same id to another pane
    await up();
    const desk = mini.entities.get("pc") as Pc;
    /** The page has heard that the agent of the terminal asks something, and of all before that. */
    const asks = async (): Promise<void> => { mini.change("flag", { status: "blocked" }); await until(async () => /^\(1\)/.test(await page.title())); };
    await away(async () => {
      mini.put({ ...desk, run: "second" });
      await asks();
      mini.change("flag", { status: "working" });
      await until(async () => !/^\(1\)/.test(await page.title()));
    });
    await shows(page, "and more");
    await gone(newest);
    // and so does who is asked something
    await up();
    await away(async () => { mini.put({ ...push("q9"), pane: "flag" }); await asks(); });
    await shows(page, "and more");
    await gone(newest);
  } } satisfies Ways[string]])),

  "who comes back to a terminal is shown no question, which may be answered by now, and nothing of another run": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), goes = (name: string): Promise<void> => tap(page.getByRole("link", { name })), field = page.getByLabel("Password or PIN");
    const works = (): void => pc.change("pay", { status: "working" });
    const asks = async (): Promise<void> => { pc.change("pay", { status: "blocked" }); await until(async () => /^\(1\)/.test(await page.title())); };
    pc.gone("question:q1");
    works();
    terminal.print("$ here it is");
    await open(TERMINAL);
    for (const [before, meanwhile] of [
      [works, () => pc.put({ ...pc.entities.get("pc") as Pc, run: "second" })],
      [asks, works],
      // the list tells of a question a moment after it stands on the terminal
      [works, async () => { await asks(); works(); }],
      // its connection breaks, and the list is there again before it, by when the question is answered
      [async () => { await asks(); terminal.misses = true; terminal.cut(); works(); await until(async () => !/^\(1\)/.test(await page.title())); }, () => {}],
      [works, () => { pc.cut(); }],
      [async () => { terminal.print("\r\nPassword: "); await field.fill("hidden"); await field.press("Enter"); await until(() => terminal.typed === "hidden\r"); terminal.print("\r\n"); await gone(field); }, works],
    ] as const) {
      await shows(page, "$ here it is");
      await before();
      await goes("Chat");
      await gone(face(page));
      await meanwhile();
      const { opened } = terminal;
      terminal.misses = true;
      await goes("Terminal");
      await until(() => terminal.opened > opened);
      await Bun.sleep(300);
      ok(!(await face(page).textContent())!.includes("here it is"));
      terminal.misses = false;
      terminal.cut();
    }
  } },

  "who had the terminal open beside the chat has the chat and the other boxes": { size: { width: 1400, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { localStorage.setItem("ovis:next-boxes", JSON.stringify([["|checkout", [{ id: 1, pane: "", at: "face", was: [] }, { id: 2, pane: "pay", at: "changes", was: [] }]]])); });
    await open();
    // the other box is still there
    await see(page.locator("[data-box]").getByText("idempotency.ts").first());
    equal(await page.locator("[data-box]").count(), 1);
  } },

  "a picture, a PDF and a text that come beside a terminal take no key from it": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), files = { "chart.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>', "report.pdf": "%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Count 1/Kids[3 0 R]>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>\nendobj\ntrailer<</Root 1 0 R>>\n%%EOF", "notes.txt": "what stands in the file\n" };
    terminal.print("$ ");
    let typed = "";
    for (const [name, text] of Object.entries(files)) {
      pc.files.set(`/home/me/shop/${name}`, text);
      await page.addInitScript((name) => { localStorage.setItem("ovis:next-boxes", JSON.stringify([["|checkout", [{ id: 1, pane: "pay", at: `file/${name}`, was: [] }]]])); }, name);
      const { promise, resolve: go } = Promise.withResolvers<void>();
      pc.reading = promise;
      await open(TERMINAL);
      await shows(page, "$");
      await canvas(page).click();
      await page.keyboard.type("one ");
      await until(() => terminal.typed === `${typed}one `);
      go();
      await see(name.endsWith(".txt") ? page.getByText("what stands in the file") : page.locator("[data-box]").locator("img, iframe, canvas").first());
      // for a while, as somebody writes: what takes the keyboard a moment later is met too, and not only what does at once
      await page.keyboard.type("two, three and four ", { delay: 100 });
      typed += "one two, three and four ";
      await until(() => terminal.typed === typed);
    }
  } },

  "a terminal beside a box takes its final width from the start, without resizing twice": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("ready\r\n");
    await page.addInitScript(() => { localStorage.setItem("ovis:next-boxes", JSON.stringify([["|checkout", [{ id: 1, pane: "pay", at: "file/README.md", was: [] }]]])); });
    const release = pc.hold(/\/boxes-/), opened = open(TERMINAL);
    await see(face(page));
    await until(() => terminal.sizes.length >= 1 && pc.parts.some((p) => /\/boxes-/.test(p)));
    await Bun.sleep(200);
    release();
    await opened;
    await see(page.locator("[data-box]").getByText("checkout-api"));
    await Bun.sleep(300);
    equal(terminal.sizes.length, 1, `resized twice: ${terminal.sizes.join(" -> ")}`);
  } },

  "a pane opens with the face it was left with": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await tap(page.getByRole("link", { name: "Terminal" }));
    await tap(page.getByRole("link", { name: /^Back/ }));
    await tap(listed(page, "내보내기 버튼"));
    await see(box(page));
    await tap(page.getByRole("link", { name: /^Back/ }));
    await tap(listed(page, "결제 중복 막기"));
    await see(face(page));
    equal(new URL(page.url()).pathname, TERMINAL);
  } },

  "beside a pane the list leads to the face one sees": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const row = listed(page, "결제 중복 막기");
    for (const name of ["Terminal", "Chat", "Terminal"]) {
      await page.getByRole("link", { name, exact: true }).click();
      await until(async () => new URL(page.url()).pathname === await row.getAttribute("href"));
    }
    equal(new URL(page.url()).pathname, TERMINAL);
  } },

  "a program that empties its screen for a new size is shown once it has drawn it": { size: { width: 1400, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), rows = (words: string, count: number): string => Array.from({ length: count }, (_, row) => `${words} ${row}`).join("\r\n");
    // drawn by the graphics card, as in WebKit here, its rows are not what one sees but a copy for screen readers, which comes later
    await chosen(page, { renderer: "dom" });
    terminal.print(rows("agy row", 13));
    await open(TERMINAL);
    await shows(page, "agy row 12");
    await page.evaluate(() => {
      const seen: number[] = Object.assign(globalThis, { rows: [] }).rows;
      const look = (): void => { seen.push([...document.querySelectorAll(".ghostty-text .ghostty-row")].filter((row) => row.textContent!.trim()).length); requestAnimationFrame(look); };
      look();
    });
    // an empty screen is held for 200 ms at most, and a busy machine may take longer than that now and then, but not each time
    const least: number[] = [];
    for (let time = 1; time < 6 && !least.some((rows) => rows >= 9); time += 1) {
      const asked = terminal.sizes.length;
      await page.evaluate("rows.length = 0");
      await page.setViewportSize({ width: 1400 - 40 * time, height: 900 - 20 * time });
      await until(() => terminal.sizes.length > asked);
      await Bun.sleep(80);
      // the bytes of agy 1.5.25, which takes about 140 ms from here to its rows
      terminal.print(`\x1b[?2026h\x1b[?25l\x1b[0 q\r\x1b[${time === 1 ? 12 : 8}A\x1b[J\x1b[A\x1b[115C\x1b[38;2;95;99;104mGemini 4 Neon · xhigh\r\x1b[m\x1b[?2026l`);
      await Bun.sleep(60);
      terminal.print("\x1b[2J\x1b[3J\x1b[H");
      await Bun.sleep(10);
      terminal.print(rows(`agy drawn ${time}`, 9));
      await shows(page, `agy drawn ${time} 8`);
      least.push(Math.min(...await page.evaluate<number[]>("rows")));
    }
    ok(least.some((rows) => rows >= 9), `It was empty meanwhile: ${least.join()}`);
  } },

  "a phone that looks and types changes the size for nobody, until it is asked to": { async walk({ page, pc, open }) {
    // every save of the old client writes this, whoever chose it or not
    await page.addInitScript(() => { localStorage.setItem("ovis:terminal-display-mode", '"fit"'); });
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    await page.keyboard.type("ls");
    await until(() => terminal.typed === "ls");
    equal(terminal.sizes.length, 0);
    // a program that asks is told the colours it is seen in, also when they change
    const { back } = terminal;
    ok(back !== "");
    await page.evaluate(() => { document.documentElement.dataset["palette"] = "amber"; });
    await until(() => terminal.back !== back);
    await tap(page.getByRole("button", { name: "More" }));
    await tap(page.getByRole("button", { name: /^Make the terminal/ }));
    await until(() => terminal.sizes.length === 1);
    ok(Number(terminal.sizes[0]!.split("x")[0]) < 60, terminal.sizes[0]);
    // Android makes the page itself shorter for its keyboard, and the terminal is no smaller for that
    await tap(canvas(page));
    const { width, height } = page.viewportSize()!;
    for (const now of [height - 320, height]) {
      await page.setViewportSize({ width, height: now });
      await Bun.sleep(300);
    }
    equal(terminal.sizes.length, 1);
    await tap(page.getByRole("button", { name: "More" }));
    await tap(page.getByRole("button", { name: /^Give the terminal/ }));
    await until(() => terminal.sizes.at(-1) === "own");
  } },

  "what was drawn for the width of a PC is whole on a phone": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), wide = 123, address = `https://example.com/${"long/".repeat(24)}end`;
    terminal.grid = { columns: wide, rows: 40 };
    const inBox = (text: string): string => `│ ${text.padEnd(wide - 4)} │`;
    const table = ["┌──────────────────────┬────────────────────┬──────────────────────────────┬──────────────┐", "│ File                 │ Changed            │ What                         │ Tests        │",
      "├──────────────────────┼────────────────────┼──────────────────────────────┼──────────────┤", "│ payments.ts          │ 12 lines           │ 한 번 누르면 한 번 결제      │ 8 pass       │",
      "└──────────────────────┴────────────────────┴──────────────────────────────┴──────────────┘"];
    terminal.print([
      "─".repeat(wide), "● Payments now carry a key, so a second tap pays nothing and the old key stays valid for one day after that.",
      `╭${"─".repeat(wide - 2)}╮`, inBox("> Fix the double payment"), `│ ${"테스트 통과".padEnd(60)}${"main · 파일 3개".padStart(wide - 73)} │`, `╰${"─".repeat(wide - 2)}╯`,
      `${"█".repeat(58)}${"░".repeat(30)} 64%`, "? for shortcuts".padStart(wide - 1), ...table, address, "$ ",
    ].join("\r\n"));
    await open(TERMINAL);
    const rows = page.locator(".terminal-fold-row"), row = (text: string): Locator => rows.filter({ hasText: text }).first();
    await see(row("Payments now"));
    // ligatures stay off on folded rows too, as on the other rows
    equal(await page.locator(".terminal-fold").evaluate((el) => getComputedStyle(el).fontVariantLigatures), "none");
    const edges = async (which: Locator) => { const { x, width, height } = (await which.boundingBox())!; return { left: Math.round(x), right: Math.round(x + width), height: Math.round(height) }; };
    /** Where the last letter of a row stands. */
    const end = (which: Locator): Promise<number> => which.evaluate((row) => { const range = row.ownerDocument.createRange(), last = [...row.querySelectorAll("span")].at(-1)!; range.selectNodeContents(last); return Math.round(range.getBoundingClientRect().right); });
    const { right, height } = await edges(rows.first());
    for (const text of ["╭─", "> Fix", "테스트 통과", "╰─", "64%", "? for shortcuts"]) {
      equal((await edges(row(text))).height, height, `${text} is broken`);
      ok(Math.abs(await end(row(text)) - right) <= 3, `${text} ends at ${await end(row(text))} and not at ${right}`);
    }
    // a list's second line stands under its text
    const starts = await row("Payments now").evaluate((row) => {
      const range = row.ownerDocument.createRange(), lines = new Map<number, number>();
      range.selectNodeContents(row.querySelector("div")!.lastChild!);
      for (const { top, left } of range.getClientRects()) lines.set(Math.round(top), Math.min(lines.get(Math.round(top)) ?? Infinity, Math.round(left)));
      return [...lines.values()];
    });
    ok(starts.length > 1 && new Set(starts).size === 1, starts.join());
    // the rows of a table move together, and nothing in them is broken
    const lines = await Promise.all(table.map((text) => edges(row(text.slice(0, 24)))));
    ok(lines.every((line) => line.height === height));
    equal(new Set(lines.map((line) => line.right)).size, 1, JSON.stringify(lines));
    await page.locator(".terminal-fold-table").evaluate((table) => { table.scrollLeft = 1_000; });
    ok((await edges(row("payments.ts"))).left < 0);
    // what is marked is copied as the program wrote it, and an address the PC broke is whole
    const copied = await row("Payments now").evaluate((row) => { const range = row.ownerDocument.createRange(), data = new DataTransfer(), selection = row.ownerDocument.getSelection()!; range.setStart(row, 0); range.setEnd(row.nextSibling!.nextSibling!, 1); selection.removeAllRanges(); selection.addRange(range); row.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data })); selection.removeAllRanges(); return data.getData("text/plain"); });
    equal(copied, `● Payments now carry a key, so a second tap pays nothing and the old key stays valid for one day after that.\n╭${"─".repeat(wide - 2)}╮\n${inBox("> Fix the double payment")}`);
    await page.evaluate(() => { Object.assign(window, { open: (url: string) => { Object.assign(window, { went: url }); return window; } }); });
    await row("long/end").tap({ position: { x: 40, y: 8 } });
    await until(async () => await page.evaluate(() => (window as unknown as { went?: string }).went) === address);
  } },

  "folded rows are copied and opened as they were written, and a table stays where it was moved to": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), wide = 123, address = "https://example.com/pay";
    terminal.grid = { columns: wide, rows: 40 };
    const table = (name: string): string[] => [`┌${"─".repeat(60)}┬${"─".repeat(40)}┐`, `│ ${"File".padEnd(59)}│ ${"Tests".padEnd(39)}│`, `│ ${name.padEnd(59)}│ ${"8 pass".padEnd(39)}│`, `└${"─".repeat(60)}┴${"─".repeat(40)}┘`];
    // the space behind the address is the last one of its row
    terminal.print([...table("First"), "Above", "", ...table("Second"), "A", "", "B", `${"see".padEnd(wide - 1 - address.length)}${address} NEXT`, "$ "].join("\r\n"));
    await open(TERMINAL);
    const row = (text: string): Locator => page.locator(".terminal-fold-row").filter({ hasText: text }).first();
    await see(row("Second"));
    const second = page.locator(".terminal-fold-table").filter({ hasText: "Second" }), at = (): Promise<number> => second.evaluate((table) => Math.round(table.scrollLeft));
    await second.evaluate((table) => { table.scrollLeft = 40; });
    terminal.print("\x1b[1;1H\x1b[2K\r\n\x1b[2K\r\n\x1b[2K\r\n\x1b[2K");
    await until(async () => await page.locator(".terminal-fold-table").count() === 1);
    equal(await at(), 40);
    const copied = await page.locator(".terminal-fold").evaluate((view) => {
      const rows = [...view.querySelectorAll(".terminal-fold-row")], of = (text: string): Element => rows.find((row) => row.textContent === text)!;
      const range = view.ownerDocument.createRange(), data = new DataTransfer(), selection = view.ownerDocument.getSelection()!;
      range.setStart(of("A"), 0);
      range.setEnd(of("$"), 0);
      selection.removeAllRanges();
      selection.addRange(range);
      view.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }));
      selection.removeAllRanges();
      return data.getData("text/plain");
    });
    equal(copied, `A\n\nB\n${"see".padEnd(wide - 1 - address.length)}${address} NEXT`);
    await page.evaluate(() => { Object.assign(window, { open: (url: string) => { Object.assign(window, { went: url }); return window; } }); });
    await row(address).evaluate((row, address) => {
      const texts = row.ownerDocument.createTreeWalker(row, 4), range = row.ownerDocument.createRange();
      let text = texts.nextNode()!;
      while (!text.textContent!.includes(address)) text = texts.nextNode()!;
      const from = text.textContent!.indexOf(address);
      range.setStart(text, from + 8);
      range.setEnd(text, from + 9);
      const { x, y, width, height } = range.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x + width / 2, clientY: y + height / 2 }));
    }, address);
    await until(async () => await page.evaluate(() => (window as unknown as { went?: string }).went) !== undefined);
    equal(await page.evaluate(() => (window as unknown as { went?: string }).went), address);
  } },

  ...Object.fromEntries(([["a phone", 390, 844], ["a narrow phone", 320, 568], ["a phone on its side", 844, 390], ["a tablet", 1024, 768]] as const).map(([device, width, height]) => [`on ${device} what a terminal has to say of its line stands in the head of its pane, and covers nothing`, { size: { width, height }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), now = page.getByRole("button", { name: "Type it now" }), drop = page.getByRole("button", { name: "Drop" }), place = page.locator("[data-notice]:not(:empty)");
    const head = page.locator("header").filter({ has: page.locator("[data-notice]") }).first(), rest = head.getByRole("button").last();
    terminal.print("\x1b[?25l$ ");
    // what has just come, or is uncovered, takes no press for a moment
    await page.addInitScript(() => {
      const come: string[] = (window as unknown as { come: string[] }).come = [];
      addEventListener("animationstart", ({ target }) => { if ((target as Element).closest("[data-notice]") && getComputedStyle(target as Element).pointerEvents === "none") come.push((target as Element).textContent!); }, true);
    });
    const come = (): Promise<string[]> => page.evaluate(() => (window as unknown as { come: string[] }).come.splice(0));
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    /** All of it is within the head and can be pressed there, and the terminal is as large as it was. */
    const fits = async (...buttons: Locator[]): Promise<void> => {
      const { x, y, width: wide, height: high } = (await head.boundingBox())!;
      for (const part of [place, ...buttons]) {
        const at = (await part.boundingBox())!;
        // a finger's button is 44 px high, and the head of a wide window 41
        ok(at.x >= x && at.x + at.width <= x + wide && at.y >= y - 2 && at.y + at.height <= y + high + 2, `${JSON.stringify(at)} in ${JSON.stringify({ x, y, wide, high })}`);
      }
      for (const button of buttons) {
        const at = (await button.boundingBox())!;
        ok(at.height >= 44 && at.width >= 44);
        // one that has just come takes no press for a moment
        await until(() => button.evaluate((button, [x, y]) => button.contains(button.ownerDocument.elementFromPoint(x!, y!)), [at.x + at.width / 2, at.y + at.height / 2]));
      }
      deepEqual(await canvas(page).boundingBox(), room);
    };
    const calm = async (): Promise<void> => {
      await until(async () => await place.count() === 0);
      ok(await rest.evaluate((button) => { const { left, top, width, height } = button.getBoundingClientRect(); return button.contains(button.ownerDocument.elementFromPoint(left + width / 2, top + height / 2)); }));
    };
    await calm();
    let room = await canvas(page).boundingBox();
    // the PC has not said yet that it has the keys
    terminal.quiet = true;
    await page.keyboard.type("once");
    await see(place.getByText("Waiting for the PC to confirm input…", { exact: true }));
    await fits();
    const { opened, grid } = terminal;
    // what was typed without a line waits for a word of the person
    pc.off = true;
    pc.cut();
    await page.keyboard.type("ls -la");
    await page.keyboard.press("Enter");
    terminal.quiet = false;
    pc.off = false;
    await until(() => terminal.opened > opened);
    await see(now);
    await fits(now, drop);
    deepEqual(await come(), ["Type it now", "Drop"]);
    await see(place.getByText("Input held", { exact: true }));
    if (device !== "a tablet") {
      const whole = room!;
      room = null;
      await keyboard(page, true);
      await until(async () => (await canvas(page).boundingBox())!.height < height - 300);
      room = await canvas(page).boundingBox();
      await fits(now, drop);
      await keyboard(page, false);
      await until(async () => (await canvas(page).boundingBox())!.height === whole.height);
      room = whole;
    }
    ok(!terminal.typed.includes("\r"));
    // another note waits under this one
    pc.change("pay", { status: "blocked", handed: { at: 1, reason: "Sign in" } });
    await until(async () => await place.locator("button").count() === 3);
    await come();
    await tap(now);
    await until(() => terminal.typed.includes("\r"));
    const dismiss = place.getByRole("button", { name: "Dismiss" });
    await fits(dismiss);
    deepEqual(await come(), ["Dismiss"]);
    await tap(dismiss);
    pc.change("pay", { status: "working", handed: undefined });
    await calm();
    // and nothing of the kind stands over the chat, nor in its head
    terminal.quiet = true;
    await page.keyboard.type("x");
    await see(place);
    if (width < 700) {
      await page.getByRole("link", { name: "Chat" }).first().click();
      await see(page.locator(".composer"));
      equal(await place.count(), 0);
    }
    deepEqual(terminal.grid, grid);
  } } satisfies Ways[string]])),

  ...Object.fromEntries([390, 320].map((width) => [`beside a note with one button a phone of ${width} px still leads to the chat`, { size: { width, height: 700 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), here = page.getByRole("button", { name: "Open here" }), chat = page.locator("main > header").getByRole("link", { name: "Chat" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    terminal.lose();
    await see(here);
    await see(page.locator("[data-notice]").getByText("Another app has this terminal open."));
    const [button, link] = [(await here.boundingBox())!, (await chat.boundingBox())!];
    ok(button.x + button.width <= link.x && link.x + link.width <= width && button.height >= 44);
    await tap(chat);
    await see(page.locator(".composer"));
    await gone(here);
  } } satisfies Ways[string]])),

  "on a phone the chat of a PC that is away is a tap from its terminal, beside the button that looks for it": { size: { width: 320, height: 700 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // as in the apps, whose way to a PC goes by a relay
    await page.addInitScript(`{
      let changed = () => {}, own = { address: "", id: null, name: "", again: () => { globalThis.tries = (globalThis.tries ?? 0) + 1; } };
      globalThis.because = (cause) => { own = { ...own, cause }; changed(); };
      globalThis.ovisWay = (near) => ({ ...near, served: false, pcs: { list: () => [own], follow: (call) => { changed = call; } } });
    }`);
    pc.terminal("pay").print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    pc.off = true;
    pc.cut();
    const again = page.locator("[data-notice]").getByRole("button", { name: "Check again" }), chat = page.locator("main > header").getByRole("link", { name: "Chat" });
    await page.evaluate("because('places')");
    await see(again);
    const [button, link] = [(await again.boundingBox())!, (await chat.boundingBox())!];
    ok(button.x + button.width <= link.x && link.x + link.width <= 320);
    await tap(chat);
    await see(page.getByRole("log", { name: "Chat" }));
  } },

  "what is held is not dropped by a press that was meant for the button before it": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), drop = page.getByRole("button", { name: "Drop" });
    terminal.print("$ ");
    // the moment in which it takes no press lasts until this says that it is over
    await page.addInitScript(() => addEventListener("animationstart", ({ target }) => { if ((target as Element).closest("[data-notice]")) for (const one of (target as Element).getAnimations()) one.pause(); }, true));
    await open(TERMINAL);
    await until(async () => { await page.clock.runFor(100); return (await face(page).textContent())!.includes("$"); });
    await tap(canvas(page));
    pc.off = true;
    pc.cut();
    await page.keyboard.type("ls");
    await page.keyboard.press("Enter");
    pc.off = false;
    await until(async () => { await page.clock.runFor(50); return await drop.count() > 0; });
    const { x, y, width, height } = (await drop.boundingBox())!, press = (): Promise<void> => page.touchscreen.tap(x + width / 2, y + height / 2);
    await until(() => drop.evaluate((drop) => getComputedStyle(drop).pointerEvents === "none" && drop.getAnimations().every(({ playState }) => playState === "paused")));
    await press();
    await page.clock.runFor(600);
    ok(await drop.isVisible());
    await drop.evaluate((drop) => { for (const one of drop.getAnimations()) one.finish(); });
    await press();
    await until(async () => { await page.clock.runFor(50); return await drop.count() === 0; });
    equal(terminal.typed, "");
  } },

  "a line that is back within a moment is told by no word, and the terminal stands as it did": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), lost = page.getByText("Connection lost. Coming back…"), start = new Date("2026-12-28T00:00:00Z");
    await page.clock.install({ time: start });
    terminal.print("$ here");
    await open(TERMINAL);
    await shows(page, "$ here");
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    // the page itself begins it anew as somebody comes back to it, and the PC answers late
    terminal.misses = true;
    const { opened } = terminal;
    await page.evaluate("dispatchEvent(new Event('online'))");
    await until(() => terminal.opened > opened);
    await page.clock.runFor(2_500);
    equal(await lost.count(), 0);
    await shows(page, "$ here");
    await page.clock.runFor(700);
    await see(lost.first());
    terminal.misses = false;
    terminal.cut();
    await until(async () => { await page.clock.runFor(500); return await lost.count() === 0; });
    await shows(page, "$ here");
  } },

  "a terminal waits for the PC to confirm input even with a live list": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    const start = new Date("2026-12-28T00:00:00Z");
    await page.clock.install({ time: start });
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));
    terminal.print("$ ");
    terminal.late = true;
    await open(TERMINAL);
    await until(async () => { await page.clock.runFor(20); return terminal.opened > 0; });
    const footStatus = page.locator("footer");
    await see(footStatus.getByText("Connected", { exact: true }));
    await page.clock.runFor(2_500);
    equal(await page.getByText("Opening the terminal…").count(), 0);
    await page.clock.runFor(700);
    await see(footStatus.getByText("Opening the terminal…", { exact: true }));
    terminal.redraw();
    await page.clock.resume();
    await shows(page, "$");
    await canvas(page).click();
    terminal.quiet = true;
    await page.keyboard.type("once");
    await until(() => terminal.typed === "once");
    const foot = page.locator("footer").getByText("Waiting for the PC to confirm input…");
    await see(foot);
    terminal.quiet = false;
    await page.keyboard.type("!");
    await gone(foot);
    await see(page.locator("footer").getByText("Connected", { exact: true }));
    equal(terminal.typed, "once!");
    terminal.quiet = true;
    await page.keyboard.type("x");
    await see(foot);
    terminal.end();
    await see(footStatus.getByText("The program in this terminal has ended.", { exact: true }));
    await gone(page.getByText("Waiting for the PC to confirm input…", { exact: true }).first());
    equal(terminal.typed, "once!x");
  } },

  "that input is held is said on as the line is lost again, without a moment in which nothing is": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), drop = page.locator("[data-notice]").getByRole("button", { name: "Drop" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    pc.off = true;
    pc.cut();
    await page.keyboard.type("ls");
    await page.keyboard.press("Enter");
    pc.off = false;
    await see(drop);
    const all = page.evaluate(() => new Promise<string[]>((over) => {
      const said: string[] = [], look = (): void => {
        const now = document.querySelector("[data-notice]")?.textContent ?? "", next = now === "" ? "nothing" : now.startsWith("Input held") ? "held" : "lost";
        if (said.at(-1) !== next) said.push(next);
        if (next === "lost") over(said); else requestAnimationFrame(look);
      };
      look();
    }));
    pc.off = true;
    pc.cut();
    deepEqual(await all, ["held", "lost"]);
  } },

  ...Object.fromEntries([false, true].map((goesOn) => [`that keys are not confirmed yet is said until the lost connection is, without a moment in which nothing is${goesOn ? ", also to who goes on typing" : ""}`, { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), place = page.locator("[data-notice]");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    terminal.quiet = true;
    terminal.dead = true;
    pc.off = true;
    await page.keyboard.type("x");
    await see(place.getByText("Waiting for the PC to confirm input…", { exact: true }));
    // each that stood there, one after the other
    const all = page.evaluate(() => new Promise<string[]>((over) => {
      const said: string[] = [], look = (): void => {
        const now = document.querySelector("[data-notice]")?.textContent ?? "", next = now.startsWith("Waiting") ? "waits" : now === "" ? "nothing" : now.startsWith("Input held") ? "held" : "lost";
        if (said.at(-1) !== next) said.push(next);
        if (next === "lost") over(said); else requestAnimationFrame(look);
      };
      look();
    }));
    let isOver = false;
    void all.finally(() => { isOver = true; });
    while (goesOn && !isOver) { await page.keyboard.type("y"); await Bun.sleep(150); }
    deepEqual(await all, goesOn ? ["waits", "held", "lost"] : ["waits", "lost"]);
  } } satisfies Ways[string]])),

  "what is typed while the connection is cut arrives once": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    await page.keyboard.type("one ");
    await until(() => terminal.typed === "one ");
    terminal.deaf = true;
    await page.keyboard.type("two ");
    await Bun.sleep(200);
    pc.off = true;
    pc.cut();
    await page.keyboard.type("three");
    Object.assign(terminal, { deaf: false });
    pc.off = false;
    await until(() => terminal.typed.length >= 13);
    await Bun.sleep(500);
    equal(terminal.typed, "one two three");
  } },

  "an Enter that was typed while the line was gone is left to the person, and a key is no answer to what was asked meanwhile": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.clock.install();
    const terminal = pc.terminal("pay"), [now, drop] = ["Type it now", "Drop"].map((name) => page.getByRole("button", { name })) as [Locator, Locator], waits = (words: string): Promise<void> => see(page.getByText(words, { exact: true }));
    /** The line is gone for a moment, in which this is pressed. */
    const gap = async (press: () => Promise<void>): Promise<void> => {
      const { opened } = terminal;
      terminal.typed = "";
      pc.off = true;
      pc.cut();
      await press();
      pc.off = false;
      await until(async () => { await page.clock.runFor(200); return terminal.opened > opened; });
    };
    terminal.print("1. Yes 2. No");
    await open(TERMINAL);
    await shows(page, "Yes");
    await canvas(page).click();
    // what it says next is seen by somebody who has seen its question
    await page.clock.runFor(10_000);
    await gap(async () => { await page.keyboard.type("1"); });
    await until(() => terminal.typed === "1");
    await gap(async () => { await page.keyboard.type("1"); pc.gone("question:q1"); pc.put(push("q2")); });
    await waits("1");
    equal(terminal.typed, "");
    await drop.click();
    pc.gone("question:q2");
    pc.change("pay", { status: "working" });
    // a line of what is written is one with it, and its Enter is pressed once more
    await gap(async () => { await page.keyboard.type("one"); await page.keyboard.press("Shift+Enter"); });
    await waits("⇧⏎");
    await see(page.locator("footer").getByText("Input held", { exact: true }));
    equal(terminal.typed, "one");
    await now.click();
    await until(() => terminal.typed === "one\x1b\r");
    await gap(async () => { await page.keyboard.type("two"); await page.keyboard.press("Enter"); });
    await waits("⏎");
    await page.clock.runFor(1_500);
    equal(terminal.typed, "two");
    await page.keyboard.press("Enter");
    await until(() => terminal.typed === "two\r");
    await gone(now);
  } },

  "what stops a program and what answers a question wait behind nothing that was typed while the line was gone, which is no answer": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.clock.install();
    const terminal = pc.terminal("pay"), [now, drop] = ["Type it now", "Drop"].map((name) => page.getByRole("button", { name })) as [Locator, Locator], waits = (words: string): Promise<void> => see(page.getByText(words, { exact: true }));
    const prints = async (words: string): Promise<void> => { terminal.print(words); await shows(page, words.trim()); await page.clock.runFor(1_000); };
    /** The line is gone for so long, and this is typed as it goes. */
    const gap = async (ms: number, typed: string, meanwhile = ""): Promise<void> => {
      const { opened } = terminal;
      pc.off = true;
      pc.cut();
      await page.keyboard.type(typed);
      await page.clock.fastForward(ms);
      terminal.print(meanwhile);
      pc.off = false;
      await until(async () => { await page.clock.fastForward(1_000); return terminal.opened > opened; });
    };
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    terminal.print("$ ");
    await open(TERMINAL);
    await page.clock.runFor(1_000);
    await shows(page, "$");
    await canvas(page).click();
    await gap(12_000, "ls");
    await waits("ls");
    await see(now);
    await page.keyboard.press("Control+c");
    await page.keyboard.press("Escape");
    await until(() => terminal.typed === "\x03\x1b");
    await waits("ls");
    // it is no password, and what is typed on the question is
    await prints("\r\n[sudo] password for one: ");
    await gone(now);
    await waits("ls");
    await page.keyboard.type("pw");
    await page.keyboard.press("Enter");
    await until(() => terminal.typed === "\x03\x1bpw\r");
    await prints("\r\n$ ");
    await now.click();
    await until(() => terminal.typed === "\x03\x1bpw\rls");
    await gone(drop);
    // nor does a password go into a line where it can be read
    await prints("\r\n[sudo] password for two: ");
    await gap(1_000, "pw", "\r\n$ ");
    await waits("••");
    await see(drop);
    await gone(now);
    await drop.click();
    // also where it was typed on the picture from before
    await prints("\r\n[sudo] password for three: ");
    terminal.typed = "";
    terminal.late = true;
    await gap(60_000, "", "\r\n$ ");
    await page.keyboard.type("pw");
    terminal.redraw();
    await waits("••");
    await gone(now);
    equal(terminal.typed, "");
  } },

  "what was typed right before a long cut waits for a word, and goes in once": { async walk({ page, pc, open }) {
    await page.clock.install();
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await page.clock.runFor(1_000);
    await shows(page, "$");
    await tap(canvas(page));
    terminal.deaf = true;
    await page.keyboard.type("ls");
    pc.off = true;
    pc.cut();
    await page.clock.runFor(12_000);
    Object.assign(terminal, { deaf: false });
    pc.off = false;
    await page.clock.runFor(5_000);
    // and so does what is typed behind it
    await page.keyboard.type(" -a");
    await see(page.getByText("ls -a"));
    // also over the next cut
    pc.off = true;
    pc.cut();
    await page.clock.runFor(500);
    await page.keyboard.type("l");
    pc.off = false;
    await page.clock.runFor(5_000);
    await see(page.getByText("ls -al"));
    equal(terminal.typed, "");
    await tap(page.getByRole("button", { name: "Type it now" }));
    await page.clock.runFor(500);
    await until(() => terminal.typed === "ls -al");
    // and stays in sight where the program ends before that
    const { opened } = terminal;
    pc.off = true;
    pc.cut();
    await page.keyboard.type("pwd");
    await page.clock.runFor(12_000);
    pc.off = false;
    await until(async () => { await page.clock.runFor(1_000); return terminal.opened > opened; });
    await see(page.getByRole("button", { name: "Type it now" }));
    terminal.end();
    await gone(page.getByRole("button", { name: "Type it now" }));
    await see(page.getByText("pwd"));
  } },

  "what is typed on a picture from long ago waits for the one of now, and answers nothing that is asked there by then": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.clock.install();
    const terminal = pc.terminal("pay"), now = page.getByRole("button", { name: "Type it now" });
    const keys = page.context().browser()!.browserType().name() === "chromium" ? await page.context().newCDPSession(page) : null;
    /** The PC is away for a minute. As it comes back something is typed, then pasted, and a syllable is begun that ends on the screen it has now. */
    const wakes = async (typed: string, pasted: string, meanwhile: string, asks?: string): Promise<void> => {
      pc.off = true;
      pc.cut();
      // the list tells of it once nobody hears that, or it would be one that was seen
      if (asks) pc.put(push(asks));
      await page.clock.fastForward(60_000);
      terminal.print(meanwhile);
      terminal.late = true;
      const { opened } = terminal;
      await page.keyboard.type(typed);
      pc.off = false;
      await until(async () => { await page.clock.runFor(500); return terminal.opened > opened; });
      await page.evaluate((text) => { const data = new DataTransfer(); data.setData("text/plain", text); document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }, pasted);
      await keys?.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
      await page.clock.runFor(500);
      equal(terminal.typed, "");
      terminal.redraw();
      await page.clock.runFor(500);
      await page.keyboard.insertText("한");
      await page.clock.runFor(500);
    };
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    terminal.print("$ ");
    await open(TERMINAL);
    await page.clock.runFor(1_000);
    await shows(page, "$");
    await canvas(page).click();
    // a machine that slept has the line begun anew though nobody types
    const before = terminal.opened;
    await page.clock.fastForward(60_000);
    await until(() => terminal.opened > before);
    await page.clock.runFor(500);
    await wakes("ls", " -a", "\r\nready");
    await until(() => terminal.typed === "ls -a한");
    terminal.typed = "";
    await wakes("y", "es", "\r\nDelete it all?", "q2");
    await see(now);
    await see(page.getByText("yes한", { exact: true }));
    equal(terminal.typed, "");
    await now.click();
    await until(() => terminal.typed === "yes한");
    // a machine that slept with the page in sight says nothing of it. What it has heard last is no word of what is asked by now
    pc.gone("question:q2");
    terminal.typed = "";
    await page.clock.runFor(100);
    pc.entities.set("question:q3", push("q3"));
    terminal.late = true;
    const { opened } = terminal;
    await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 60_000);
    await page.keyboard.type("x");
    await until(() => terminal.opened > opened);
    terminal.redraw();
    for (let times = 0; times < 5; times += 1) await page.clock.runFor(100);
    await see(now);
    equal(terminal.typed, "");
    await now.click();
    await until(() => terminal.typed === "x");
  } },

  "what is typed on the picture of a terminal that somebody left long ago waits for the one of now too": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.clock.install();
    const terminal = pc.terminal("pay"), goes = (name: string): Promise<void> => page.getByRole("link", { name }).first().click(), works = page.getByText("Working…");
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await goes("Chat");
    await gone(face(page));
    // twelve seconds, in which its PC goes on to speak
    for (const status of ["idle", "working", "idle", "working"] as const) {
      await page.clock.runFor(3_000);
      pc.change("pay", { status });
      await (status === "working" ? see(works) : gone(works));
    }
    terminal.late = true;
    const { opened } = terminal;
    await goes("Terminal");
    await shows(page, "$");
    await page.keyboard.type("ls");
    await until(() => terminal.opened > opened);
    await page.clock.runFor(500);
    equal(terminal.typed, "");
    terminal.redraw();
    await page.clock.runFor(500);
    await until(() => terminal.typed === "ls");
  } },

  "a command goes in once, also when the PC begins anew and what it says first is lost": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    terminal.quiet = true;
    await page.keyboard.type("ls");
    await until(() => terminal.typed === "ls");
    terminal.forget();
    const { opened } = terminal;
    terminal.misses = true;
    terminal.cut();
    await until(() => terminal.opened > opened);
    Object.assign(terminal, { misses: false, quiet: false });
    terminal.cut();
    const note = page.locator("[data-notice]");
    await see(note.getByText("Check the terminal", { exact: true }));
    await see(note.getByText("ls", { exact: true }));
    await page.keyboard.type("!");
    await until(() => terminal.typed === "ls!");
    await tap(page.getByRole("button", { name: "Dismiss" }));
    await gone(note.getByText("Check the terminal"));
  } },

  "a device that may only watch types nothing, and says so": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.types = false;
    terminal.print(`${MOUSE}$ `);
    await open(TERMINAL);
    await see(page.getByText("This device can only watch."));
    await gone(page.locator("[data-key]"));
    await tap(canvas(page));
    await page.keyboard.type("ls");
    await swipe(page, 200);
    await Bun.sleep(300);
    equal(terminal.refused, 0);
    equal(terminal.opened, 1);
  } },

  "what was typed without a connection waits in the line for who has gone to the chat": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    pc.off = true;
    pc.cut();
    // what goes out before that is seen may have arrived, and waits in no line
    await see(page.getByText("Connection lost. Coming back…"));
    await page.keyboard.type("lss");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(" -a");
    await tap(page.getByRole("link", { name: "Chat" }));
    await gone(face(page));
    pc.off = false;
    await tap(page.getByRole("link", { name: "Terminal" }));
    await shows(page, "$");
    await until(async () => await page.getByRole("textbox", { name: "Input line" }).inputValue() === "ls -a");
    equal(terminal.typed, "");
    await tap(page.getByRole("button", { name: "Send" }));
    await until(() => terminal.typed.replace(/\p{Cc}\[20[01]~/gu, "") === "ls -a\r");
  } },

  "a line to an agent ends with its Enter, also for who goes on at once": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay");
    terminal.print("> ");
    await open(TERMINAL);
    await shows(page, ">");
    await page.getByRole("textbox", { name: "Input line" }).fill("go on");
    await page.getByRole("button", { name: "Send" }).evaluate((button) => { (button as HTMLElement).click(); button.ownerDocument.querySelector<HTMLElement>("a[aria-label=Chat]")!.click(); });
    await gone(face(page));
    await until(() => terminal.typed === "go on\r");
  } },

  "a question that came behind the terminal is read before it takes an answer": { async walk({ page, pc, open }) {
    const question = pc.entities.get("question:q1")!;
    pc.gone("question:q1");
    pc.terminal("pay").print("$ ");
    await open();
    await tap(page.getByRole("link", { name: "Terminal" }));
    await shows(page, "$");
    pc.put(question);
    await Bun.sleep(1_000);
    // pressed as soon as it can be seen
    await page.evaluate(() => new Promise<void>((done) => {
      document.querySelector<HTMLElement>("a[aria-label=Chat]")!.click();
      const look = (): void => {
        const yes = document.querySelector<HTMLElement>(".option");
        if (!yes || getComputedStyle(yes).visibility !== "visible") return void requestAnimationFrame(look);
        yes.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
        yes.click();
        done();
      };
      look();
    }));
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await tap(page.locator(".option").first());
    await until(() => pc.typed.length === 1);
  } },

  "the prefix of herdr itself and the keys of its config.toml do here what they do there for whoever turned that on: the tabs, a split, the search and new work, and all else goes to the program": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.herdrKeys = boundTo(["ctrl+b", "ctrl+a", "ctrl+alt+j"], { new_tab: ["prefix+t"] });
    const has = pc.entities.get("pc") as Pc;
    pc.put({ ...has, workspaces: [...has.workspaces, "keys"] }, { kind: "workspace", id: "keys", name: "keys", panes: ["k1", "k2", "k3"], tabs: ["k1-tab", "k2-tab", "k3-tab"] }, ...["k1", "k2", "k3"].flatMap((id) => [
      { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null } as Tab, { kind: "pane", id, title: id, folder: "/work", agent: null, status: "idle", since: 1, failed: false } as Pane]));
    for (const id of ["k1", "k2", "k3"]) pc.terminal(id).print("$ ");
    pc.onChange = () => null;
    const waits = page.getByText("herdr prefix: press a key"), at = (id: string): Promise<void> => until(() => page.url().endsWith(`/pane/${id}/terminal`)), into = async (id: string): Promise<void> => { await at(id); await shows(page, "$"); await canvas(page).click(); await until(() => typing(page)); };
    const press = async (...keys: string[]): Promise<void> => { for (const key of keys) await page.keyboard.press(key); };
    // off, all of it is the program's
    await open("/pane/k1/terminal");
    await into("k1");
    await press("Control+b", "2");
    await until(() => pc.terminal("k1").typed === "\x022");
    await until(async () => await waits.count() === 0);
    await page.evaluate(() => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as object, herdrPrefixKeys: true, shortcutOverrides: { "split-down": "ctrl+alt+j" } })); });
    const asked = page.waitForResponse((answer) => new URL(answer.url()).pathname === "/api/herdr-ui");
    await open("/pane/k1/terminal");
    await asked;
    await into("k1");
    pc.terminal("k1").typed = "";
    // by its number, to the next and to the one before
    await press("Control+b");
    await see(waits);
    await press("3");
    await into("k3");
    await gone(waits);
    await press("Control+a", "p");
    await into("k2");
    await press("Control+b", "n");
    await into("k3");
    // a key that somebody gave to Ovis itself comes first, though it is a prefix there: it does its own once, and nothing waits
    await press("Control+Alt+j");
    await until(() => pc.layouts.length === 1);
    // no press on the page, which would let go of a prefix that waits
    await until(() => typing(page));
    await press("2");
    await until(() => pc.terminal("k3").typed === "2");
    await until(async () => await waits.count() === 0);
    deepEqual(pc.layouts, [{ do: "split", pane: "k3", to: "down" }]);
    pc.layouts.length = 0;
    pc.terminal("k3").typed = "";
    // what can do nothing here just now is not typed into the program either, as in herdr: a tab that is not there, a pane that is alone
    await press("Control+b", "9", "Control+b", "z", "Control+b", "2");
    await into("k2");
    await press("Control+b", "3");
    await into("k3");
    deepEqual([pc.terminal("k3").typed, pc.terminal("k2").typed, pc.layouts.length], ["", "", 0]);
    // a key that is held is one press, the prefix and the one behind it, also in the terminal or the field it leads to; and
    // held as it is pressed twice it goes on into the program
    const hold = async (key: string): Promise<void> => { for (let n = 0; n < 4; n++) await page.keyboard.down(key); await page.keyboard.up(key); };
    await page.keyboard.down("Control");
    await hold("b");
    await page.keyboard.up("Control");
    await see(waits);
    await hold("2");
    await into("k2");
    await press("Control+b");
    await hold("n");
    await into("k3");
    // still held while another one is pressed, which is the program's
    await press("Control+b");
    await page.keyboard.down("p");
    await into("k2");
    await page.keyboard.down("x");
    for (let n = 0; n < 3; n++) await page.keyboard.down("p");
    await page.keyboard.up("x");
    await page.keyboard.up("p");
    await until(() => pc.terminal("k2").typed === "x");
    await press("p");
    await until(() => pc.terminal("k2").typed === "xp");
    pc.terminal("k2").typed = "";
    await press("Control+b", "n");
    await into("k3");
    await press("Control+b");
    await hold("g");
    const found = page.locator("input:focus");
    await see(found);
    equal(await found.inputValue(), "");
    await press("Escape");
    await into("k3");
    deepEqual([pc.terminal("k3").typed, pc.terminal("k2").typed], ["", ""]);
    await press("Control+b");
    await page.keyboard.down("Control");
    await hold("b");
    await page.keyboard.up("Control");
    await until(() => pc.terminal("k3").typed === "\x02\x02\x02\x02");
    await until(async () => await waits.count() === 0);
    pc.terminal("k3").typed = "";
    // what its config.toml put on another key is there, and no more where herdr had it
    await press("Control+b", "t");
    await until(() => pc.layouts.length === 1);
    // until the PC has answered, what is typed is for the tab that was asked for; here it makes none
    await until(() => typing(page));
    await press("Control+b", "v");
    await until(() => pc.layouts.length === 2);
    await until(() => typing(page));
    deepEqual(pc.layouts, [{ do: "new_tab", workspace: "keys" }, { do: "split", pane: "k3", to: "right" }]);
    deepEqual(["k1", "k2", "k3"].map((id) => pc.terminal(id).typed), ["", "", ""]);
    // twice it is the program's, and so is a key with nothing behind it, or one that herdr alone knows
    await press("Control+b", "Control+b");
    await until(() => pc.terminal("k3").typed === "\x02");
    await press("Control+b", "c", "Control+b", "Shift+X");
    await until(() => pc.terminal("k3").typed === "\x02cX");
    // Escape lets go of it, and so does a press elsewhere
    await press("Control+b", "Escape", "n");
    await until(() => pc.terminal("k3").typed === "\x02cXn");
    await until(async () => await waits.count() === 0);
    await press("Control+b");
    await see(waits);
    await canvas(page).click();
    await gone(waits);
    await press("p");
    await until(() => pc.terminal("k3").typed === "\x02cXnp");
    equal(pc.layouts.length, 2);
    // a field keeps its keys
    await press("Control+b", "g");
    const search = page.getByRole("combobox", { name: /Search/ }).or(page.getByRole("searchbox")).first();
    await until(() => page.evaluate(() => document.activeElement instanceof HTMLInputElement));
    await press("Control+b", "2");
    equal(await search.inputValue(), "2");
    await until(async () => await waits.count() === 0);
    await press("Escape");
    // new work, over whatever is there
    await into("k3");
    await press("Control+b", "Shift+N");
    await until(() => new URL(page.url()).pathname.startsWith("/new"));
  } },

  "the settings turn the prefix keys of herdr on and list them as its config.toml has them, and say so where that PC does not tell of them": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.herdrKeys = boundTo(["ctrl+a"], { split_vertical: ["prefix+|"] });
    const use = page.getByRole("switch", { name: "Use herdr's prefix keys" }), own = page.getByRole("dialog", { name: "Settings" });
    await open("/settings/shortcuts");
    // on a busy PC this page comes late
    await see(own.getByText("Next tab", { exact: true }));
    await see(use);
    equal(await use.getAttribute("aria-checked"), "false");
    equal(await own.locator("kbd", { hasText: "prefix+" }).count(), 0);
    await use.click();
    await see(own.locator("kbd", { hasText: /^ctrl\+a$/ }));
    await see(own.locator("kbd", { hasText: /^prefix\+\|$/ }));
    await see(own.locator("kbd", { hasText: /^prefix\+1\.\.9$/ }));
    // changed there while the settings stand open: they are told as somebody comes back to the page
    pc.herdrKeys = boundTo(["ctrl+q"], { split_vertical: ["prefix+u"] });
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
    await see(own.locator("kbd", { hasText: /^ctrl\+q$/ }));
    await see(own.locator("kbd", { hasText: /^prefix\+u$/ }));
    equal(await own.locator("kbd", { hasText: /^ctrl\+a$/ }).count(), 0);
    equal(await page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:settings")!) as { herdrPrefixKeys?: boolean }).herdrPrefixKeys), true);
    // an Ovis from before
    pc.herdrKeys = null;
    await open("/settings/shortcuts");
    // on a busy PC this page comes late
    await see(own.getByText("Next tab", { exact: true }));
    await see(own.getByText("This PC does not report herdr's keys."));
    await use.click();
    await gone(own.getByText("This PC does not report herdr's keys."));
  } },

  "what is dictated while the line is lost, or as it is lost, goes in once as it was corrected last, and into no terminal that somebody goes to meanwhile": { on: "webkit", size: { width: 1200, height: 800 }, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const mine = pc.terminal("log"), theirs = pc.terminal("count"), heard = ["thi", "this", "this is", "this is a test", "This is a test."];
    mine.print("$ mine");
    theirs.print("$ theirs");
    /** As Safari gives what it hears: each time in the place of what it gave before, with no word of a composition. */
    const hears = (words: readonly string[], withKey: boolean, had = 0): Promise<number> => page.evaluate(async ({ words, withKey, had }) => {
      const field = document.activeElement as HTMLTextAreaElement, from = field.value.length - had;
      for (const data of words) {
        field.setSelectionRange(from, field.value.length);
        field.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, composed: true, cancelable: true, inputType: "insertReplacementText", data }));
        field.setRangeText(data, from, field.value.length, "end");
        field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertReplacementText", data }));
        if (withKey) for (const name of ["keydown", "keyup"]) field.dispatchEvent(new KeyboardEvent(name, { bubbles: true, cancelable: true, key: "Unidentified", keyCode: 229 }));
        await new Promise((done) => { requestAnimationFrame(done); });
      }
      return field.value.length - from;
    }, { words, withKey, had });
    const ready = async (words: string): Promise<void> => { await shows(page, words); await canvas(page).click(); await until(() => typing(page)); }, whole = heard.at(-1)!;
    await open("/pane/log/terminal");
    // it may be corrected until another key comes, so it waits for that where it is seen, also over a line that is lost and back
    for (const [withKey, during, before, key] of [[false, false, "", "a"], [true, false, "ab", "Enter"], [false, true, "", "Enter"], [true, true, "", "a"]] as const) {
      const order = `${withKey} ${during} ${before} ${key}`;
      await ready("mine");
      mine.typed = "";
      const { opened } = mine, had = during ? await hears(heard.slice(0, 2), withKey) : 0;
      pc.off = true;
      pc.cut();
      await Bun.sleep(300);
      if (before) await page.keyboard.type(before);
      await hears(during ? heard.slice(2) : heard, withKey, had);
      await see(page.getByText(whole).first());
      equal(`${order} ${mine.typed}`, `${order} `);
      pc.off = false;
      await until(() => mine.opened > opened);
      await until(() => mine.typed === before);
      await Bun.sleep(700);
      equal(`${order} ${mine.typed}`, `${order} ${before}`);
      await see(page.getByText(whole).first());
      await page.keyboard.press(key);
      const all = `${before}${whole}${key === "Enter" ? "\r" : key}`;
      await until(() => mine.typed.length >= all.length);
      await Bun.sleep(700);
      deepEqual([order, mine.typed], [order, all]);
      equal(await page.getByRole("button", { name: "Type it now" }).count(), 0);
    }
    // somebody goes on in the middle of a sentence: what was heard so far stays with the terminal it was said to
    await ready("mine");
    mine.typed = "";
    await hears(heard.slice(0, 3), false);
    await page.evaluate(() => { history.pushState(null, "", "/pane/count/terminal"); dispatchEvent(new PopStateEvent("popstate")); });
    await ready("theirs");
    await page.keyboard.press("x");
    await until(() => theirs.typed.length > 0);
    await Bun.sleep(700);
    deepEqual([mine.typed, theirs.typed], [heard[2], "x"]);
  } },

  "a terminal whose engine breaks down is drawn anew, or says that it cannot be": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), breaks = (restarting: boolean): Promise<void> => page.locator(".pane-terminal").evaluate((host, restarting) => {
      const event = new Event("ovis-terminal-failed");
      host.dispatchEvent(Object.assign(event, { detail: { error: null, restarting } }));
    }, restarting);
    terminal.print("$ here");
    await open(TERMINAL);
    await shows(page, "$ here");
    const types = async (words: string): Promise<void> => {
      terminal.typed = "";
      await tap(canvas(page));
      await until(() => typing(page));
      await page.keyboard.type(words);
      await until(() => terminal.typed.length >= words.length);
      // each key once and in its order, also with those that come after it: the one before takes nothing any more.
      // Whatever went in twice stands before the last one, or is seen once nothing else has come for a while: that is
      // longer than the browser takes between two of its own, by which a slow PC is as slow in both
      const began = Date.now();
      await page.keyboard.type(" -a");
      const all = `${words} -a`;
      await until(() => terminal.typed.length >= all.length);
      for (let seen = "", since = Date.now(), quiet = Math.max(1_000, 3 * (since - began)); Date.now() - since < quiet; await Bun.sleep(25)) if (seen !== terminal.typed) [seen, since] = [terminal.typed, Date.now()];
      equal(terminal.typed, all);
    };
    await breaks(true);
    await until(() => terminal.opened === 2);
    await shows(page, "$ here");
    await types("ls");
    await breaks(false);
    await see(page.getByText("This terminal could not be drawn."));
    await tap(page.getByRole("button", { name: "Open it again" }));
    await until(() => terminal.opened === 3);
    await shows(page, "$ here");
    await gone(page.getByText("This terminal could not be drawn."));
    await types("pwd");
  } },

  "who types goes on where the line is opened and closed, a file and a line sent before go into it, and a photo that goes as it is says so": { async walk({ page, pc, open }) {
    await chosen(page, { "sent-history": [{ machine: "local", lines: ["cd shop\nbun test"] }], "terminal-attach-button": true });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" }), turn = page.getByRole("button", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    await keyboard(page, true);
    await tap(turn);
    await page.keyboard.type("cat ");
    await see(line);
    await page.locator("section.terminal input[type=file]").setInputFiles({ name: "a b.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await until(async () => await line.inputValue() === "cat '/shop/.ovis/a b.txt' ");
    equal(terminal.typed, "");
    await page.keyboard.press("Enter");
    await until(() => terminal.typed === "cat '/shop/.ovis/a b.txt' \r");
    await tap(turn);
    await gone(line);
    await until(() => typing(page));
    // one of several lines is there to be looked at first, in a line that comes for it alone
    const sent = page.getByRole("button", { name: "Sent before" });
    await tap(sent);
    await page.locator("[data-key='control:send']").click({ force: true });
    await gone(page.getByRole("button", { name: /bun test/ }));
    await tap(sent);
    await tap(page.getByRole("button", { name: /bun test/ }));
    await until(async () => await line.inputValue() === "cd shop\nbun test");
    equal(terminal.typed, "cat '/shop/.ovis/a b.txt' \r");
    await tap(page.getByRole("button", { name: "Send" }));
    await until(() => terminal.typed.endsWith("bun test\r"));
    await gone(line);
    await page.locator("section.terminal input[type=file]").setInputFiles({ name: "IMG_2035.HEIC", mimeType: "image/heic", buffer: Buffer.from("x") });
    await see(page.getByText("Goes unchanged, as this browser cannot turn HEIC into JPEG: IMG_2035.HEIC. The place a photo was taken at may still be in it."));
    await until(() => terminal.typed.endsWith("'/shop/.ovis/IMG_2035.HEIC' "));
    // one that cannot be read keeps none of the others
    await page.evaluate(sleepy);
    await page.locator("section.terminal input[type=file]").setInputFiles(["gone.txt", "b.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })));
    await see(page.getByText("Left out, as it could not be read: gone.txt"));
    await until(() => terminal.typed.endsWith("HEIC' '/shop/.ovis/b.txt' "));
  } },

  "several lines from a finger are looked over first where herdr cannot tell whether each would run": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: [{ type: "control", control: "paste" }] } });
    const paste = page.getByRole("button", { name: "Paste" }), shell = pc.terminal("log"), agent = pc.terminal("pay");
    const copy = (): Promise<void> => page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => "echo one\necho two\n" } }); });
    // herdr 1 begins every terminal so, whatever its program has asked for
    for (const terminal of [shell, agent]) terminal.print("\x1b[?2004h$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    await copy();
    await tap(paste);
    await see(page.getByText("Several lines: look them over, then send"));
    equal(await page.getByRole("textbox", { name: "Input line" }).inputValue(), "echo one\necho two");
    equal(shell.typed, "");
    // an agent takes them as one paste
    await open(TERMINAL);
    await shows(page, "$");
    await copy();
    await tap(paste);
    await until(() => agent.typed === "\x1b[200~echo one\recho two\r\x1b[201~");
  } },

  "a line goes into the terminal without its Enter too, and a question for a password can be cancelled": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const shell = pc.terminal("log"), agent = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" }), insert = page.getByRole("button", { name: "Put in without Enter" });
    for (const terminal of [shell, agent]) terminal.print("\x1b[?2004h$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    // an empty line has nothing to put in
    await gone(insert);
    await line.fill("git log --on");
    await tap(insert);
    await until(() => shell.typed === "git log --on");
    equal(await line.inputValue(), "");
    // of several lines the shell of herdr 1 would run all but the last
    await line.fill("one\ntwo");
    await tap(insert);
    await see(page.getByText("Not put in: of several lines each would run"));
    equal(await line.inputValue(), "one\ntwo");
    equal(shell.typed, "git log --on");
    // Send goes on as it did, and Enter after what was put in is no second one of that
    await line.fill("eline");
    await tap(page.getByRole("button", { name: "Send" }));
    await until(() => shell.typed === "git log --oneline\r");
    shell.print("\r\n[sudo] password for one: ");
    const field = page.getByLabel("Password or PIN"), cancel = page.getByRole("button", { name: "Cancel" });
    await field.fill("half");
    shell.typed = "";
    await tap(cancel);
    await until(() => shell.typed === "\x03");
    equal(await field.inputValue(), "");
    // nor does a second press, or one right after an answer, stop what runs since: the question goes once the terminal is drawn
    await until(() => cancel.isDisabled());
    await until(() => cancel.isEnabled());
    await field.fill("whole");
    await field.press("Enter");
    await until(() => cancel.isDisabled());
    await until(() => shell.typed === "\x03whole\r");
    // an agent takes several lines as one paste
    await open(TERMINAL);
    await shows(page, "$");
    await line.fill("one\ntwo");
    await tap(insert);
    await until(() => agent.typed === "\x1b[200~one\rtwo\x1b[201~");
  } },

  "a picture that was copied is pasted as the file it is put into, and as text where there is some": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: [{ type: "control", control: "paste" }] } });
    const terminal = pc.terminal("pay"), paste = page.getByRole("button", { name: "Paste" });
    // of all that a browser gives for what was copied, as one of a page has an address beside it
    const copied = (...all: Record<string, string>[]): Promise<void> => page.evaluate((all) => {
      const read = async (): Promise<unknown[]> => all.map((one) => ({ types: Object.keys(one), getType: async (type: string) => new Blob([one[type]!], { type }) }));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read } });
    }, all);
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await copied({ "image/png": "a picture" });
    await tap(paste);
    await until(() => terminal.typed === "'/shop/.ovis/image.png' ");
    await copied({ "text/html": "<img src=x>", "text/plain": "https://example.com/a.png", "image/png": "a picture" });
    await tap(paste);
    await until(() => terminal.typed === "'/shop/.ovis/image.png' https://example.com/a.png");
    // several at once, and none that the browser could not read
    terminal.typed = "";
    await copied({ "image/svg+xml": "<svg/>", "image/png": "one" }, { "image/jpeg": "two" }, { "image/png": "" });
    await tap(paste);
    await until(() => terminal.typed === "'/shop/.ovis/image.png' '/shop/.ovis/image.jpeg' ");
    await copied({ "application/pdf": "a file" });
    await tap(paste);
    await see(page.getByText("Nothing to paste"));
    // one on its way as the terminal begins to ask is no answer to that
    const sent = pc.uploads.length;
    terminal.typed = "";
    pc.delayMs = 1_500;
    await copied({ "image/png": "a picture" });
    await tap(paste);
    await see(page.getByText("Uploading"));
    terminal.print("\r\nPassword: ");
    await see(page.getByLabel("Password or PIN"));
    await see(page.getByText("Not typed: the terminal asks for a password"));
    pc.delayMs = 0;
    equal(await page.getByLabel("Password or PIN").inputValue(), "");
    // and with a question there none is sent
    await tap(paste);
    await Bun.sleep(300);
    deepEqual([pc.uploads.length - sent, terminal.typed], [1, ""]);
  } },

  "a file on its way into the input line goes to its place there though somebody types on, and into no other line": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" }), path = "'/shop/.ovis/image.png' ";
    /** What the browser does when somebody pastes there: `event` is the file's alone, or has a text too. Whether the page took it. */
    const pastes = (on: Locator, text = ""): Promise<boolean> => on.evaluate((field, text) => {
      const data = new DataTransfer();
      data.items.add(new File(["a picture"], "image.png", { type: "image/png" }));
      if (text) data.setData("text/plain", text);
      const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      return event.defaultPrevented;
    }, text);
    const marks = (from: number, to: number): Promise<void> => line.evaluate((field: HTMLTextAreaElement, [from, to]) => { field.focus(); field.setSelectionRange(from!, to!); }, [from, to]);
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await line.fill("look at this now");
    await marks(8, 12);
    pc.delayMs = 700;
    ok(await pastes(line));
    await marks(16, 16);
    await see(page.getByText("Uploading"));
    await page.keyboard.type("!");
    await until(async () => await line.inputValue() === `look at ${path} now!`);
    await page.keyboard.type("?");
    equal(await line.inputValue(), `look at ${path} now!?`);
    // the line was sent meanwhile: into an empty one it goes, and into no other
    ok(await pastes(line));
    await page.keyboard.press("Enter");
    await until(async () => await line.inputValue() === path);
    ok(await pastes(line));
    await page.keyboard.press("Enter");
    await page.keyboard.type("ls");
    await see(page.getByText("Not put in: another line stands there by now"));
    equal(await line.inputValue(), "ls");
    // nor into a word that the keyboard still composes
    await line.evaluate((field) => { field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
    ok(await pastes(line));
    ok(await pastes(line));
    await until(() => pc.uploads.length === 5);
    await Bun.sleep(1_000);
    equal(await line.inputValue(), "ls");
    await line.evaluate((field) => { field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
    await until(async () => await line.inputValue() === `ls${path}${path}`);
    // and of two over one word, one after the other, none is lost
    await line.fill("look at this now");
    await marks(8, 12);
    ok(await pastes(line));
    ok(await pastes(line));
    await until(async () => (await line.inputValue()).split(path).length === 3);
    ok(!(await line.inputValue()).includes("this") && (await line.inputValue()).endsWith(" now"), await line.inputValue());
    pc.delayMs = 0;
    // one that is dropped there goes where it was marked too
    await line.fill("look at this now");
    await marks(8, 12);
    await line.evaluate((field) => {
      const data = new DataTransfer();
      data.items.add(new File(["a picture"], "image.png", { type: "image/png" }));
      field.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    await until(async () => await line.inputValue() === `look at ${path} now`);
    // a text is the browser's to put there, as with a picture of a page that has its address beside it
    ok(!await pastes(line, "https://example.com/a.png"));
    equal(pc.uploads.length, 8);
    // and the answer to a question for a password is none
    terminal.print("\r\nPassword: ");
    ok(await pastes(page.getByLabel("Password or PIN")));
    await see(page.getByText("Not typed: the terminal asks for a password"));
    equal(pc.uploads.length, 8);
  } },

  "text that is dropped on a terminal is typed there as one piece, and the keyboard goes on behind it": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    pc.gone("question:q1");
    terminal.print("\x1b[?2004h$ ");
    await open(TERMINAL);
    await shows(page, "$");
    // somebody was in another field before
    const drop = (text: string): Promise<string> => page.evaluate(`{ document.activeElement.blur(); const data = new DataTransfer(), at = document.querySelector(".terminal .pane-canvas"), tell = (type) => at.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })); data.setData("text/plain", ${JSON.stringify(text)}); [tell("dragover"), tell("drop")].join(); }`);
    equal(await drop("/home/me/a b.txt"), "false,false");
    await until(() => terminal.typed === "\x1b[200~/home/me/a b.txt\x1b[201~");
    await page.keyboard.type("!");
    await until(() => terminal.typed.endsWith("\x1b[201~!"));
    await drop("one\ntwo");
    await until(() => terminal.typed.endsWith("!\x1b[200~one\rtwo\x1b[201~"));
    // a press that slipped on what the terminal shows is not meant to be typed
    await page.evaluate(`document.querySelector(".terminal .pane-canvas").dispatchEvent(new DragEvent("dragstart", { bubbles: true }))`);
    const { typed } = terminal;
    await drop("rm -rf build");
    await drop("ls");
    await until(() => terminal.typed !== typed);
    equal(terminal.typed, `${typed}\x1b[200~ls\x1b[201~`);
    // over a question for a password nobody sees what it would answer
    terminal.print("\r\n[sudo] password for one: ");
    await shows(page, "password for one");
    await drop("hunter2\nmake");
    await see(page.getByText("Not typed: the terminal asks for a password"));
    equal(terminal.typed, `${typed}\x1b[200~ls\x1b[201~`);
    terminal.print("\r\n");
    // a program that does not take several lines as one would run each of them
    terminal.print("\x1b[?2004l\r\n# ");
    await shows(page, "#");
    await drop("make clean\nmake");
    await until(async () => /make clean\s+make/.test(await page.getByRole("textbox", { name: "Input line" }).inputValue()));
    equal(terminal.typed, `${typed}\x1b[200~ls\x1b[201~`);
  } },

  "the line of a terminal is left as it was typed: a phone's keyboard mends no flag and no path in it": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    pc.gone("question:q1");
    pc.terminal("pay").print("$ ");
    await open(TERMINAL);
    const line = page.getByRole("textbox", { name: "Input line" });
    await see(line);
    deepEqual(await Promise.all(["autocomplete", "autocapitalize", "autocorrect", "spellcheck"].map((name) => line.getAttribute(name))), ["off", "none", "off", "false"]);
  } },

  "a line waits for who comes back to it, and none that looks like a key": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    for (const [text, stays] of [["make all", true], [`export KEY=sk-ant-${"aB3".repeat(12)}`, false]] as const) {
      await open(TERMINAL);
      await shows(page, "$");
      await line.fill("");
      await line.focus();
      await page.keyboard.type(text);
      equal(await line.inputValue(), text);
      await Bun.sleep(300);
      await page.reload();
      await shows(page, "$");
      equal(await line.inputValue(), stays ? text : "");
    }
    // nor one that an earlier release wrote down here
    await page.evaluate((text) => { localStorage["ovis:terminal-line:pay"] = text; }, `export KEY=sk-ant-${"aB3".repeat(12)}`);
    await page.reload();
    await shows(page, "$");
    equal(await line.inputValue(), "");
    equal(await page.evaluate("localStorage['ovis:terminal-line:pay'] ?? null"), null);
    // nor one that a tab still open on such a release writes there now, while a line of it that is no key comes over
    const other = await page.context().newPage();
    await other.goto(page.url());
    await shows(other, "$");
    const its = other.getByRole("textbox", { name: "Input line" }), kept = async (): Promise<unknown> => page.evaluate("localStorage['ovis:terminal-line:pay'] ?? null");
    for (const text of ["make all", `export KEY=sk-ant-${"aB3".repeat(12)}`]) {
      await other.evaluate((text) => { localStorage["ovis:terminal-line:pay"] = text; }, text);
      await until(async () => await line.inputValue() === (text === "make all" ? text : ""));
    }
    equal(await kept(), null);
    // and one that is typed in these screens is in its own window alone
    await its.fill(`export KEY=sk-ant-${"aB3".repeat(12)}`);
    await Bun.sleep(300);
    equal(await line.inputValue(), "");
    equal(await kept(), null);
    await its.fill("");
    await other.close();
    // who looked for something meanwhile goes on there
    await line.focus();
    await findIn(page, "$");
    await page.keyboard.press("Escape");
    await page.keyboard.type("on");
    await until(async () => await line.inputValue() === "on");
    equal(terminal.typed, "");
  } },

  "what an emoji panel puts in right as a syllable ends is typed behind it, and once": { on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page);
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    await until(() => typing(page));
    // the browser itself puts it in, with no key, before the syllable has gone out
    await page.evaluate(() => { document.activeElement!.addEventListener("compositionend", () => queueMicrotask(() => { document.execCommand("insertText", false, "😀"); }), { once: true }); });
    await keys.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
    await keys.send("Input.insertText", { text: "한" });
    await until(() => terminal.typed.includes("한") && terminal.typed.includes("😀"));
    await Bun.sleep(200);
    equal(terminal.typed, "한😀");
    await keys.send("Input.insertText", { text: "!" });
    await until(() => terminal.typed === "한😀!");
  } },

  "on a Mac Cmd and Backspace empties the line": { size: { width: 1200, height: 800 }, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await page.mouse.click(...await middle(canvas(page)));
    for (const [key, bytes] of [["Meta+Backspace", "\x15"], ["Backspace", "\x7f"], ["Alt+Backspace", "\x1b\x7f"], ["Control+Backspace", "\x17"]] as const) {
      terminal.typed = "";
      await page.keyboard.press(key);
      // the letter behind it shows that nothing more came
      await page.keyboard.press("x");
      await until(() => terminal.typed.endsWith("x"));
      equal(`${key} ${JSON.stringify(terminal.typed)}`, `${key} ${JSON.stringify(`${bytes}x`)}`);
    }
  } },

  "Ctrl and Enter is an Enter until a program asks for its keys in full, and Ctrl and Backspace takes a word": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await page.mouse.click(...await middle(canvas(page)));
    const sends = async (keys: readonly (readonly [string, string])[]): Promise<void> => {
      for (const [key, bytes] of keys) {
        terminal.typed = "";
        await page.keyboard.press(key);
        await page.keyboard.press("x");
        await until(() => terminal.typed.endsWith("x"));
        equal(`${key} ${JSON.stringify(terminal.typed)}`, `${key} ${JSON.stringify(`${bytes}x`)}`);
      }
    };
    const always = [["Enter", "\r"], ["Shift+Enter", "\x1b\r"], ["Alt+Enter", "\x1b\r"], ["Meta+Backspace", "\x7f"], ["Control+Backspace", "\x17"]] as const;
    await sends([...always, ["Control+Enter", "\r"], ["Alt+k", "\x1bk"]]);
    // xterm's modifyOtherKeys, as Codex and vim ask for it
    terminal.print("\x1b[>4;2mfull");
    await shows(page, "full");
    await sends([...always, ["Control+Enter", "\x1b[27;5;13~"], ["Alt+k", "\x1b[27;3;107~"]]);
    terminal.print("\x1b[>4;0m plain");
    await shows(page, "plain");
    await sends([["Control+Enter", "\r"], ["Alt+k", "\x1bk"]]);
  } },

  "on herdr's console of Windows, which never says what a program asks for, Ctrl and Enter is the key itself, as each program there reads it": { size: { width: 1200, height: 800 }, device: { platform: "Win32", touch: 0 }, async walk({ page, pc, open }) {
    // a Claude, for which it sends at once what waits, and a shell
    for (const [pane, bytes] of [["pay", "\x1b[13;5u"], ["log", "\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_"]] as const) {
      const terminal = pc.terminal(pane);
      terminal.console = true;
      terminal.print("$ ");
      await open(`/pane/${pane}/terminal`);
      await shows(page, "$");
      await page.mouse.click(...await middle(canvas(page)));
      // the line editor of Windows' own PowerShell (5.1) reads ^H as Ctrl and Backspace, and has no ^W
      for (const [key, goes] of [["Control+Enter", bytes], ["Enter", "\r"], ["Shift+Enter", "\x1b\r"], ["Control+Backspace", "\b"]] as const) {
        terminal.typed = "";
        await page.keyboard.press(key);
        await page.keyboard.press("x");
        await until(() => terminal.typed.endsWith("x"));
        equal(`${pane} ${key} ${JSON.stringify(terminal.typed)}`, `${pane} ${key} ${JSON.stringify(`${goes}x`)}`);
      }
    }
  } },

  "a word that was still composed as somebody went to another pane gets into no box there, and none that is kept": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await chosen(page, { settings: { terminalInputMode: "line" } });
    pc.terminal("pay").print("$ pay");
    pc.terminal("count").print("$ count");
    const goes = (path: string): Promise<unknown> => page.evaluate((path) => { history.pushState(null, "", path); dispatchEvent(new PopStateEvent("popstate")); }, path);
    for (const [face, name] of [["chat", null], ["terminal", "Input line"]] as const) {
      const box = name ? page.getByRole("textbox", { name }) : page.getByRole("combobox");
      await open(`/pane/pay/${face}`);
      await box.fill("mine");
      const left = (await box.elementHandle())!;
      await left.evaluate((field) => { (field as HTMLElement).focus(); field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
      await goes(`/pane/count/${face}`);
      await until(async () => await box.count() === 1 && await box.inputValue() === "");
      await box.fill("theirs");
      // the word ends where it was begun, as an input method says it a moment late
      await left.evaluate((field) => {
        const one = field as HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(one, "late");
        one.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "late" }));
        one.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "late" }));
      });
      await Bun.sleep(300);
      equal(await box.inputValue(), "theirs");
      await goes(`/pane/pay/${face}`);
      await until(async () => await box.count() === 1 && await box.inputValue() !== "theirs");
      equal(await box.inputValue(), "mine");
      await box.fill("");
    }
    deepEqual([pc.typed, pc.terminal("pay").typed, pc.terminal("count").typed], [[], "", ""]);
  } },

  "Send in the middle of a word waits for that word a moment, and sends no Enter alone where it is taken back, comes late or the line is cut": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" }), send = page.getByRole("button", { name: "Send" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    /** As an input method that ends its word by itself, whatever has the keyboard. */
    const begins = (): Promise<void> => line.evaluate((field) => { field.focus(); field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    const ends = (word: string): Promise<void> => line.evaluate((field, word) => {
      (field as HTMLTextAreaElement).setRangeText(word, 0, (field as HTMLTextAreaElement).value.length, "end");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: word }));
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: word }));
    }, word);
    /** Pressed on the page itself: what stands between the press and the word is counted there. */
    const during = (word: string, ms: number): Promise<void> => line.evaluate(async (field, { word, ms }) => {
      (field.closest("form")!.querySelector("button[type=submit]") as HTMLElement).click();
      await new Promise((done) => setTimeout(done, ms));
      (field as HTMLTextAreaElement).setRangeText(word, 0, (field as HTMLTextAreaElement).value.length, "end");
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: word }));
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: word }));
    }, { word, ms });
    await begins();
    await during("글", 50);
    await until(() => terminal.typed === "글\r");
    equal(await line.inputValue(), "");
    // taken back
    await begins();
    await during("", 50);
    await Bun.sleep(500);
    equal(terminal.typed, "글\r");
    // it comes when nobody waits for it any more: it stays to be looked at, and goes with the next press
    await begins();
    await during("말", 700);
    await Bun.sleep(500);
    equal(terminal.typed, "글\r");
    equal(await line.inputValue(), "말");
    await tap(send);
    await until(() => terminal.typed === "글\r말\r");
    // the line is cut meanwhile: what was sent then runs nothing before somebody has seen where it goes
    await begins();
    pc.off = true;
    pc.cut();
    await ends("끝");
    await tap(send);
    await see(page.locator("[data-notice] code", { hasText: "끝" }));
    pc.off = false;
    const now = page.getByRole("button", { name: "Type it now" });
    await see(now);
    await Bun.sleep(500);
    ok(!terminal.typed.includes("끝\r"), JSON.stringify(terminal.typed));
    await tap(now);
    await until(() => terminal.typed === "글\r말\r끝\r");
  } },

  "what is typed as the line is gone stays with its pane, whoever looks at another one meanwhile": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const mine = pc.terminal("pay"), theirs = pc.terminal("count"), goes = (pane: string): Promise<unknown> => page.evaluate((pane) => { history.pushState(null, "", `/pane/${pane}/terminal`); dispatchEvent(new PopStateEvent("popstate")); }, pane);
    mine.print("$ mine");
    theirs.print("$ theirs");
    await open(TERMINAL);
    await shows(page, "mine");
    await canvas(page).click();
    await until(() => typing(page));
    pc.off = true;
    pc.cut();
    // what is typed before the page has noticed is told of elsewhere
    await see(page.getByText("Connection lost. Coming back…"));
    await page.keyboard.type("rm old");
    await goes("count");
    // the terminal that was typed in is put away before there is a line again
    await gone(page.locator("section.terminal").getByText("mine"));
    pc.off = false;
    await shows(page, "theirs");
    await canvas(page).click();
    await until(() => typing(page));
    await page.keyboard.type("ls");
    await until(() => theirs.typed.endsWith("ls"));
    equal(theirs.typed, "ls");
    await goes("pay");
    await shows(page, "mine");
    // it is there to be looked at, and has gone nowhere
    await until(async () => await page.getByRole("textbox", { name: "Input line" }).inputValue() === "rm old");
    await Bun.sleep(500);
    deepEqual([mine.typed, theirs.typed], ["", "ls"]);
  } },

  "what is typed into a line that is dead before anybody has noticed is kept to be looked at once somebody has gone to another pane": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const mine = pc.terminal("pay"), theirs = pc.terminal("count"), goes = (pane: string): Promise<unknown> => page.evaluate((pane) => { history.pushState(null, "", `/pane/${pane}/terminal`); dispatchEvent(new PopStateEvent("popstate")); }, pane);
    mine.print("$ mine");
    theirs.print("$ theirs");
    await open(TERMINAL);
    await shows(page, "mine");
    await canvas(page).click();
    await until(() => typing(page));
    mine.dead = true;
    await page.keyboard.type("rm old");
    await goes("count");
    await shows(page, "theirs");
    const note = page.getByRole("status").filter({ hasText: "The connection was lost as you left a terminal." });
    await see(note);
    await note.getByRole("button", { name: "Recover unsent text" }).click();
    const window = page.getByRole("dialog", { name: "Recover unsent text" });
    await see(window.getByText("rm old", { exact: true }));
    await see(window.getByText("May have arrived already"));
    await page.keyboard.press("Escape");
    await gone(window);
    // nothing types it, there or here, and it stands in no line that an Enter sends
    mine.dead = false;
    await goes("pay");
    await shows(page, "mine");
    await Bun.sleep(300);
    deepEqual([mine.typed, theirs.typed, await page.getByRole("textbox", { name: "Input line" }).count()], ["", "", 0]);
  } },

  "what goes into the dead line of a shell behind an Enter may be a password: that something did is told, and it is kept nowhere": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const mine = pc.terminal("log"), theirs = pc.terminal("count");
    mine.print("$ mine");
    theirs.print("$ theirs");
    await open("/pane/log/terminal");
    await shows(page, "mine");
    await canvas(page).click();
    await until(() => typing(page));
    await page.keyboard.type("sudo make");
    await page.keyboard.press("Enter");
    await until(() => mine.typed === "sudo make\r");
    mine.print("\r\n");
    mine.dead = true;
    await page.keyboard.type("hunter2");
    await page.evaluate(() => { history.pushState(null, "", "/pane/count/terminal"); dispatchEvent(new PopStateEvent("popstate")); });
    await shows(page, "theirs");
    const note = page.getByRole("status").filter({ hasText: "It was not kept, as it may have been a password." });
    await see(note);
    equal(await note.getByRole("button", { name: "Recover unsent text" }).count(), 0);
    equal(await page.evaluate("JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes('hunter2')"), false);
    // what may be kept of another terminal is told beside that, and led to
    theirs.dead = true;
    await canvas(page).click();
    await until(() => typing(page));
    await page.keyboard.type("rm old");
    mine.dead = false;
    await page.evaluate(() => { history.pushState(null, "", "/pane/log/terminal"); dispatchEvent(new PopStateEvent("popstate")); });
    const both = page.getByRole("status").filter({ hasText: "It was not kept, as it may have been a password." }).filter({ hasText: "What you typed there last may not have arrived. It is kept." });
    await see(both);
    await see(both.getByRole("button", { name: "Recover unsent text" }));
    await both.getByRole("button", { name: "Dismiss" }).click();
    await gone(both);
    deepEqual([mine.typed, theirs.typed], ["sudo make\r", ""]);
  } },

  "Esc and Ctrl+C of the keys go to the program while a word is composed in the line, whose words stay": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line", keyBarItems: [{ type: "key", key: "Escape" }, { type: "key", key: "ctrl-c" }] } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await line.fill("make ");
    await line.evaluate((element) => {
      const field = element as HTMLTextAreaElement, all = { bubbles: true, data: "하" };
      field.focus();
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
      field.setRangeText("하", field.value.length, field.value.length, "end");
      field.dispatchEvent(new CompositionEvent("compositionupdate", all));
      field.dispatchEvent(new InputEvent("input", { ...all, inputType: "insertCompositionText", isComposing: true }));
    });
    await tap(page.locator("section.terminal [data-key*='Escape']"));
    await until(() => terminal.typed === "\x1b");
    equal(await line.inputValue(), "make 하");
    await tap(page.locator("section.terminal [data-key*='ctrl-c']"));
    await until(() => terminal.typed === "\x1b\x03");
    equal(await line.inputValue(), "make 하");
  } },

  "a picture that is pasted into the line is stored beside the pane, and its path stands where the cursor was or in place of what was marked": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const pastes = (from: number, to: number): Promise<boolean> => line.evaluate((field, [from, to]) => {
      const box = field as HTMLTextAreaElement, data = new DataTransfer();
      box.focus();
      box.setSelectionRange(from!, to!);
      data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
      const taken = !box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      // Chrome on Android lets go of the mark right after a paste
      box.setSelectionRange(to!, to!);
      return taken;
    }, [from, to]);
    const path = /'?\/shop\/\.ovis\/[^' ]+\.png'?/;
    await line.fill("look at ");
    ok(await pastes(8, 8), "the picture is left to the browser, which drops it");
    await until(async () => path.test(await line.inputValue()));
    ok(/^look at '?\/shop\/\.ovis\/[^' ]+\.png'? ?$/.test(await line.inputValue()), await line.inputValue());
    equal(pc.uploads.length, 1);
    await line.fill("look at this now");
    ok(await pastes(8, 12));
    await until(async () => path.test(await line.inputValue()));
    ok(/^look at '?\/shop\/\.ovis\/[^' ]+\.png'? +now$/.test(await line.inputValue()), await line.inputValue());
    equal(pc.uploads.length, 2);
    // it is there to be looked at, and has gone nowhere
    equal(terminal.typed, "");
    // words are still the browser's own to paste
    equal(await line.evaluate((field) => { const data = new DataTransfer(); data.setData("text/plain", "words"); return field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }), true);
  } },

  "a syllable that is being composed is typed once, and as what it was begun": { on: "chromium", async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page), ctrl = page.getByRole("button", { name: /^Ctrl(, locked)?$/ });
    const compose = (text: string): Promise<unknown> => keys.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    // somebody changes the size meanwhile
    await compose("하");
    terminal.grid = { columns: 70, rows: 20 };
    terminal.redraw();
    await Bun.sleep(300);
    await compose("한");
    await keys.send("Input.insertText", { text: "한" });
    await until(() => terminal.typed === "한");
    await compose("ㅊ");
    await tap(ctrl);
    await until(() => terminal.typed === "한ㅊ");
    // the keyboard has begun another word, whose first letter is the key
    await compose("c");
    await until(() => terminal.typed === "한ㅊ\x03");
    await tap(page.getByRole("button", { name: "Input line" }));
    await page.getByRole("textbox", { name: "Input line" }).focus();
    await compose("글");
    await tap(page.getByRole("button", { name: "Send" }));
    await until(() => terminal.typed === "한ㅊ\x03글\r");
    equal(await page.getByRole("textbox", { name: "Input line" }).inputValue(), "");
  } },

  "on a Mac Cmd and an arrow go to the ends of the line, right behind Hangul too, and with one key more they are the browser's": { on: "chromium", size: { width: 1200, height: 800 }, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await canvas(page).click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "\ud55c", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.insertText", { text: "\ud55c" });
    await page.evaluate("globalThis.kept = []; addEventListener('keydown', ({ key, defaultPrevented }) => { if (key.startsWith('Arrow')) kept.push(defaultPrevented); })");
    for (const key of ["Meta+ArrowLeft", "Meta+ArrowRight", "Meta+Shift+ArrowLeft", "Meta+Alt+ArrowRight", "Control+ArrowLeft"]) await page.keyboard.press(key);
    // the last one goes to the program everywhere: once it is there, all before it has gone where it goes
    await until(() => terminal.typed.endsWith("\x1b[1;5D"));
    equal(terminal.typed, "\ud55c\x01\x05\x1b[1;5D");
    deepEqual(await page.evaluate("kept.slice(0, 4)"), [true, true, false, false]);
  } },

  "an arrow of the keys that is held goes on until it is let go of, with the Ctrl that was held for it, and a tap is one": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), bar = page.locator(".terminal"), pad = bar.getByRole("button", { name: "Arrow pad", exact: true }), arrow = (name: string): Locator => bar.locator(`[data-key="pad:${name}"]`);
    const held = async (many: number, sequence: string): Promise<void> => {
      terminal.typed = "";
      await page.mouse.move(...await middle(arrow("ArrowLeft")));
      await page.mouse.down();
      await until(() => terminal.typed.length >= many * sequence.length);
      await page.mouse.up();
      // what comes after it says that nothing of it was still to come
      await tap(arrow("ArrowRight"));
      await until(() => terminal.typed.endsWith("\x1b[C"));
      equal(terminal.typed.slice(0, -"\x1b[C".length).replaceAll(sequence, ""), "");
    };
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(pad);
    await tap(arrow("ArrowLeft"));
    await tap(arrow("ArrowRight"));
    await until(() => terminal.typed.endsWith("\x1b[C"));
    equal(terminal.typed, "\x1b[D\x1b[C");
    await held(3, "\x1b[D");
    // with the pad open a tap beside it closes that, and does nothing else
    await page.touchscreen.tap(...await middle(pad));
    await gone(arrow("ArrowLeft"));
    await tap(bar.getByRole("button", { name: "Ctrl", exact: true }));
    await tap(pad);
    await held(3, "\x1b[1;5D");
  } },

  "a key of the bar leaves a phone's keyboard as it is, down or up, and no field of a terminal asks it to offer words": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), field = face(page).locator("textarea.xterm-helper-textarea"), line = page.getByRole("textbox", { name: "Input line" }), escape = page.locator(".terminal").getByRole("button", { name: "Esc", exact: true });
    const has = (): Promise<boolean> => line.evaluate((line) => line === line.ownerDocument.activeElement);
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    for (const [one, capitals] of [[field, "off"], [line, "none"]] as const) deepEqual(await one.evaluate((one) => ["autocomplete", "autocorrect", "autocapitalize", "spellcheck"].map((name) => one.getAttribute(name))), ["off", "off", capitals, "false"]);
    await tap(escape);
    await until(() => terminal.typed === "\x1b");
    equal(await page.evaluate("document.activeElement.tagName"), "BODY");
    // Android's Back puts the keyboard away and leaves the field the focus: any tap would bring it again, but for a field that wants none as the click comes
    await line.focus();
    await page.evaluate("globalThis.wants = []; document.addEventListener('click', () => wants.push(document.activeElement.inputMode), true)");
    await tap(escape);
    await until(() => terminal.typed === "\x1b\x1b");
    deepEqual(await page.evaluate("wants"), ["none"]);
    ok(await has(), "the line lost the focus");
    await until(async () => await line.evaluate((line) => (line as HTMLTextAreaElement).inputMode) === "");
    // and while it is up nothing is changed at the field, which would put it away
    await keyboard(page, true);
    await page.evaluate("globalThis.changed = 0; new MutationObserver(() => { changed += 1; }).observe(document.activeElement, { attributes: true, attributeFilter: ['inputmode'] })");
    await tap(escape);
    await until(() => terminal.typed === "\x1b\x1b\x1b");
    ok(await has(), "the line lost the focus");
    deepEqual(await page.evaluate("[wants.at(-1), changed]"), ["", 0]);
  } },

  "a PC's window has the terminal at its own size, unless somebody chose another way": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const columns = (): number => Number(terminal.sizes.at(-1)!.split("x")[0]), before = columns();
    await page.setViewportSize({ width: 1000, height: 800 });
    await until(() => columns() < before);
    // another device has given it its own size: a press here gives it that of this window again, also where the program asks for no mouse
    for (const grid of [{ columns: 46, rows: 20 }, { columns: 190, rows: 60 }]) {
      const { length } = terminal.sizes, own = terminal.sizes.at(-1);
      terminal.turns(grid, "$ ");
      await see(page.getByRole("button", { name: "Make the terminal as large as this window" }));
      equal(terminal.sizes.length, length);
      await canvas(page).click({ position: { x: 60, y: 40 } });
      await until(() => terminal.sizes.length > length);
      equal(terminal.sizes.at(-1), own);
      equal(terminal.typed, "");
    }
    // behind another window it says so when its connection comes back, as it takes the size from nobody then, and once somebody is there
    const comes = async (here: boolean): Promise<void> => {
      await page.evaluate(`document.hasFocus = () => ${here}`);
      const { opened } = terminal;
      terminal.cut();
      await until(() => terminal.opened > opened);
      equal(terminal.behind, !here);
    };
    await comes(false);
    await page.evaluate(`document.hasFocus = () => true; dispatchEvent(new Event("focus"))`);
    await until(() => !terminal.behind);
    await comes(false);
    await comes(true);
    const asked = terminal.sizes.length;
    await page.evaluate(() => { localStorage.setItem("ovis:terminal-display-mode", '"original"'); });
    terminal.grid = { columns: 200, rows: 30 };
    await page.reload();
    await shows(page, "$");
    await Bun.sleep(300);
    equal(terminal.sizes.length, asked);
    ok(await canvas(page).locator(".pane-terminal").evaluate((host) => host.scrollWidth > host.clientWidth), "a wide terminal is not to be moved sideways");
    // one that went to the side for what was found there comes back to who types
    const left = (): Promise<number> => canvas(page).locator(".pane-terminal").evaluate((host) => host.scrollLeft);
    terminal.print("\x1b[2;180Hharbour\x1b[1;3H");
    pc.onFind = () => ({ total: 1, at: { number: 1, line: 1, index: 179, start: { row: 1, col: 179 }, end: { row: 1, col: 185 } }, behind: 0 });
    await findIn(page, "harbour");
    await until(async () => await left() > 100);
    await page.keyboard.press("Escape");
    await page.keyboard.type("x");
    await until(async () => await left() === 0);
  } },

  "a connection that died without a word is found out by one who only looks": { async walk({ page, pc, open }) {
    await page.clock.install();
    const terminal = pc.terminal("pay");
    terminal.print("before");
    await open(TERMINAL);
    await page.clock.runFor(1_000);
    await shows(page, "before");
    // a PC that is there and has nothing to say keeps its connection; its answers take no time of the page's
    for (let i = 0; i < 20; i++) { await page.clock.runFor(2_000); await Bun.sleep(20); }
    equal(terminal.opened, 1);
    terminal.dead = true;
    terminal.print(" and after");
    await page.clock.runFor(16_000);
    terminal.dead = false;
    await page.clock.runFor(2_000);
    await shows(page, "before and after");
    ok(terminal.opened > 1);
  } },

  "a finger on the button to the newest line of a terminal presses that alone: it calls no keyboard, and the program under it hears of no press": { async walk({ page, pc, pcs, open }) {
    const newest = page.getByRole("button", { name: "To the newest" }), kept = pcs.get("mini")!.terminal("flag"), asked = pc.terminal("pay");
    // the page has the old lines, and then the program is asked for them, which reads the mouse
    kept.print(`${Array.from({ length: 300 }, (_, i) => `row ${i}`).join("\r\n")}\r\n$ `);
    asked.print(`${MOUSE}$ `);
    for (const [path, text] of [[TERMINAL, "$"], ["/pc/mini/pane/flag/terminal", "row 299"]] as const) {
      await open(path);
      await shows(page, text);
      await swipe(page, 200);
      await tap(newest);
      await gone(newest);
      // the click of a finger comes behind it
      await page.waitForTimeout(500);
      // the wheel is all that the program has heard of the mouse
      deepEqual([path, asked.typed.match(/\p{Cc}\[<[0-3];[^Mm]*[Mm]/gu), await typing(page)], [path, null, false]);
    }
    equal(kept.typed.replace(REPORTS, ""), "");
  } },

  "on a phone a finger put down on lines that still glide stops them and calls no keyboard, a second swipe goes on up, and from the chat one comes back to where one read": { async walk({ page, pcs, open }) {
    // its PC keeps no old lines: they are here
    const terminal = pcs.get("mini")!.terminal("flag"), newest = page.getByRole("button", { name: "To the newest" });
    terminal.print(`${Array.from({ length: 3_000 }, (_, i) => `row ${i}`).join("\r\n")}\r\n$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "row 2999");
    /** The first row that is in sight. */
    const first = (): Promise<number> => canvas(page).evaluate((canvas) => {
      const { top } = canvas.getBoundingClientRect();
      return Math.min(...[...canvas.querySelectorAll(".ghostty-row")].filter((row) => row.getBoundingClientRect().bottom > top + 4).flatMap((row) => { const n = /^row (\d+)$/.exec(row.textContent!.trim())?.[1]; return n ? [Number(n)] : []; }));
    });
    const rests = async (): Promise<number> => { let last = -1; await until(async () => { const now = await first(), same = now === last; last = now; await Bun.sleep(120); return same; }); return last; };
    const [x, y] = await middle(canvas(page)), up = (finger: number): Record<number, At>[] => Array.from({ length: 11 }, (_, step) => ({ [finger]: [x, y - 100 + 25 * step] as At }));
    const began = await rests();
    /** How far up they have led once all has come to rest, from the newest line. */
    const leads = async (steps: Record<number, At>[]): Promise<number> => {
      if (await newest.count() > 0) { await tap(newest); await gone(newest); }
      equal(await rests(), began);
      await fingers(page, steps, 8);
      return began - await rests();
    };
    /** A machine that is slow for a moment draws the finger on so slowly that nothing glides: once more then. */
    const glides = async (steps: Record<number, At>[]): Promise<number> => { let rows = 0; for (let time = 0; time < 5 && rows < 60; time++) rows = await leads(steps); ok(rows >= 60, `${rows} rows`); return rows; };
    await glides(up(1));
    // all of it in one go: a glide lasts half a second, and a slow machine would come too late for it
    await glides([...up(1), {}, ...up(2)]);
    // it glides, and a finger is put down
    const stopped = await leads([...up(1), {}, {}, { 2: [x, y] }]);
    ok(stopped > 0 && stopped < 35, `${stopped} rows with a finger put down`);
    ok(!await typing(page), "the keyboard comes");
    await see(newest);
    await tap(page.getByRole("link", { name: "Chat" }).first());
    await until(() => !page.url().endsWith("/terminal"));
    await tap(page.getByRole("link", { name: "Terminal" }).first());
    await see(canvas(page));
    await see(newest);
    equal(began - await rests(), stopped);
    equal(terminal.typed.replace(REPORTS, ""), "");
  } },

  "a swipe reads back, and neither types nor brings the keyboard": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print(`${MOUSE}$ `);
    await open(TERMINAL);
    await shows(page, "$");
    await swipe(page, 200);
    await until(() => terminal.typed.length > 0);
    equal(terminal.typed.replace(REPORTS, ""), "");
    ok(!await typing(page), "the terminal has the focus");
    // the way back to the newest line stops the glide too
    await tap(page.getByRole("button", { name: "To the newest" }));
    await Bun.sleep(600);
    const wheel = [...terminal.typed.matchAll(/\p{Cc}\[<6([45])/gu)].map(([, down]) => down);
    equal(wheel.filter((down) => down === "4").length, wheel.filter((down) => down === "5").length);
    await gone(page.getByRole("button", { name: "To the newest" }));
  } },

  "Codex goes as far as the finger, where herdr has nothing above it": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), pane = { kind: "pane", id: "pay", title: "Stop double payments", folder: "/work", agent: { id: "codex", name: "Codex" }, status: "idle" } as const;
    const turned = async (): Promise<number> => {
      const before = terminal.typed.length;
      await swipe(page, 200, 50);
      // the turns go out with the frames that are drawn, a few with each: a browser that is busy draws none for a while
      await page.evaluate("new Promise((done) => { let left = 4; (function next() { if (left-- > 0) requestAnimationFrame(next); else done(); })(); })");
      await Bun.sleep(300);
      return terminal.typed.slice(before).match(REPORTS)?.length ?? 0;
    };
    pc.put(pane);
    terminal.print(`\x1b[?1049h${MOUSE}$ `);
    await open(TERMINAL);
    await shows(page, "$");
    const old = await turned();
    pc.put({ ...pane, whole: true });
    await Bun.sleep(300);
    const own = await turned();
    // herdr goes three rows for each, and Codex one
    ok(old > 0 && own > 2 * old, `${old} and then ${own} turns`);
  } },

  "a font that somebody chose and only the PC has draws the chat and the terminal of this device, also where it comes late, and is fetched once": { async walk({ page, pc, open }) {
    const at = join(import.meta.dir, "../client/fonts"), mono = Bun.file(join(at, "JetBrainsMono-Regular.woff2")), terminal = pc.terminal("pay");
    await open(TERMINAL);
    await until(() => terminal.cell !== "");
    const ours = terminal.cell;
    deepEqual(pc.fontsAsked, []);
    // its letters are not as wide as ours. D2Coding stands behind the chosen one for whoever has it, and nobody chose it
    pc.fonts.set("Lab Mono", Bun.file(join(at, "sans/latin.woff2"))).set("Lab Chat", mono).set("D2Coding", mono).set("lab mono", mono);
    await chosen(page, { settings: { terminalFontFamily: "'lab mono', monospace", chatFontFamily: "Lab Chat" } });
    const comes = pc.hold(/\/Lab%20Mono/);
    // another file of the same family never comes, and holds up nothing
    pc.hold(/\/lab%20mono/);
    [terminal.cell, terminal.sizes.length] = ["", 0];
    await page.reload();
    await until(() => pc.fontsAsked.includes("Lab Mono"));
    // the terminal is there without it
    await until(() => terminal.cell !== "");
    const without = terminal.cell;
    comes();
    await until(() => terminal.cell !== without);
    const theirs = terminal.cell;
    const keeps = (): Promise<string[]> => page.evaluate(async () => { const all = await caches.open("ovis-files-v1"); return (await all.keys()).map(({ url }) => decodeURIComponent(new URL(url).pathname.split("/").at(-1)!)).sort(); });
    await until(async () => (await keeps()).join() === "Lab Chat.woff2,Lab Mono.woff2");
    await until(async () => await page.evaluate<number>("[...document.fonts].filter(({ family, status }) => family.includes('Lab') && status === 'loaded').length") === 2);
    [terminal.cell, terminal.sizes.length] = ["", 0];
    await page.reload();
    await until(() => terminal.cell === theirs);
    ok(theirs !== ours);
    await open("/pane/pay");
    // its letters are all of one width, which no other font of a chat has
    await until(() => page.locator(".says").first().evaluate((says) => { const [i, m] = ["iiiiii", "mmmmmm"].map((word) => { const line = document.createElement("span"); line.textContent = word; says.append(line); const { width } = line.getBoundingClientRect(); line.remove(); return width; }); return i === m; }));
    // Playwright's WebKit keeps no entry of a cache beyond a reload, whoever put it there
    if (page.context().browser()!.browserType().name() !== "webkit") deepEqual(pc.fontsAsked.filter((name) => name !== "" && name !== "lab mono").sort((a, b) => a < b ? -1 : 1), ["Lab Chat", "Lab Mono"]);
  } },

  "two fingers change the letters, which stay so once they are lifted, and one on the keys ends what another does": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), size = (): Promise<string | null> => page.evaluate(() => localStorage.getItem("ovis:terminal-font-size"));
    // folded on a phone, until its letters are so small that it fits
    terminal.grid = { columns: 60, rows: 20 };
    terminal.print(`${"harbour ".repeat(7)}\r\n$ `);
    await open(TERMINAL);
    await see(face(page).locator(".terminal-fold"));
    await shows(page, "harbour");
    const [x, y] = await wordAt(page, "harbour"), key = await middle(page.locator("[data-key]").first());
    const pinch = (apart: number): Record<number, At> => ({ 1: [x - 10, y], 2: [x - 10 + apart, y] });
    await fingers(page, [{ 1: [x, y] }, { 1: [x, y], 2: key }, { 2: key }], 300);
    await gone(page.getByRole("group", { name: "Select text" }));
    await fingers(page, [160, 150, 120, 90, 80].map(pinch), 100);
    await gone(face(page).locator(".terminal-fold"));
    equal(await size(), JSON.stringify({ value: 9, mirrored: null }));
    equal(terminal.sizes.length, 0);
  } },

  "the keyboard and the keys come when they are asked for, where somebody wants it so": { async walk({ page, pc, open }) {
    await chosen(page, { "settings": { terminalInputMode: "line" }, "terminal-keyboard-on-request": true, "terminal-fold-key-bar": true });
    const terminal = pc.terminal("pay"), field = face(page).locator("textarea.xterm-helper-textarea"), line = page.getByRole("textbox", { name: "Input line" });
    const brings = async (one: Locator): Promise<boolean> => await one.evaluate((field) => (field as HTMLTextAreaElement).inputMode) !== "none";
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    ok(!await brings(field) && !await brings(line));
    await gone(page.locator("[data-key]"));
    await tap(page.getByRole("button", { name: "Terminal keys" }));
    await tap(page.getByRole("button", { name: "Show keyboard" }));
    await until(async () => await brings(line) && await line.evaluate((line) => line === line.ownerDocument.activeElement));
    await keyboard(page, true);
    await tap(page.getByRole("button", { name: "Hide keyboard" }));
    await until(async () => !await brings(line) && !await brings(field));
    await keyboard(page, false);
    // the terminal's own field, with a word in it that is not whole when the keyboard goes
    await tap(page.getByRole("button", { name: "Input line" }));
    await tap(page.getByRole("button", { name: "Show keyboard" }));
    await until(() => typing(page));
    await keyboard(page, true);
    await field.evaluate((field) => {
      const say = (type: string, how: object): void => void field.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), how));
      say("compositionstart", { data: "" });
      say("compositionupdate", { data: "한" });
      (field as HTMLTextAreaElement).value += "한";
      say("input", { inputType: "insertCompositionText", data: "한", isComposing: true });
    });
    await tap(page.getByRole("button", { name: "Hide keyboard" }));
    await until(() => terminal.typed === "한");
    await keyboard(page, false);
    await tap(canvas(page));
    await until(() => typing(page));
    ok(!await brings(field));
  } },

  "a line that grows with what is typed leaves the program its size, and so does its end": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.addInitScript(() => { localStorage.setItem("ovis:terminal-display-mode", '"fit"'); });
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await line.click();
    await Bun.sleep(700);
    const sizes = terminal.sizes.length, low = (await line.boundingBox())!.height;
    for (const part of ["one", "two", "three"]) { await page.keyboard.type(part); await page.keyboard.press("Shift+Enter"); }
    await until(async () => (await line.boundingBox())!.height > low + 40);
    await Bun.sleep(700);
    deepEqual(terminal.sizes.slice(sizes), []);
    await page.keyboard.press("Enter");
    await until(async () => (await line.boundingBox())!.height === low);
    await Bun.sleep(700);
    deepEqual(terminal.sizes.slice(sizes), []);
  } },

  "a line that grows leaves the program its size on a phone as well, with the keyboard up, and lies over the last rows": { async walk({ page, pc, open }) {
    await page.addInitScript(() => { localStorage.setItem("ovis:terminal-display-mode", '"fit"'); });
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const opened = terminal.sizes.length;
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await tap(page.getByRole("button", { name: /^Make the terminal/ }));
    await until(() => terminal.sizes.length > opened);
    await tap(line);
    await keyboard(page, true);
    await Bun.sleep(700);
    const sizes = terminal.sizes.length, low = (await line.boundingBox())!, room = (await canvas(page).boundingBox())!;
    await line.fill("one\ntwo\nthree\nfour");
    await until(async () => (await line.boundingBox())!.height > low.height + 40);
    await Bun.sleep(700);
    const high = (await line.boundingBox())!;
    deepEqual([terminal.sizes.slice(sizes), await canvas(page).boundingBox(), high.y + high.height], [[], room, low.y + low.height]);
    // nothing of the terminal lies over it
    ok(await line.evaluate((field) => { const { x, y, width } = field.getBoundingClientRect(); return document.elementFromPoint(x + width / 2, y + 6) === field; }));
    await tap(page.getByRole("button", { name: "Send" }));
    await until(async () => (await line.boundingBox())!.height === low.height);
    await Bun.sleep(700);
    deepEqual(terminal.sizes.slice(sizes), []);
  } },

  "the line one types in stays in sight over what the key bar opens, and no size changes": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), line = (text: string): Locator => face(page).locator(".ghostty-row", { hasText: text }).first();
    terminal.grid = { columns: 44, rows: 36 };
    const edge = async (one: Locator, side: "top" | "bottom"): Promise<number> => { const { y, height } = (await one.boundingBox())!; return Math.round(side === "top" ? y : y + height); };
    await open(TERMINAL);
    terminal.print(`${Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\r\n")}\r\n$ here`);
    await shows(page, "$ here");
    const typed = line("$ here"), before = await edge(typed, "bottom"), sizes = terminal.sizes.length;
    // what stood where, at each frame from here on: a line that goes there and back again is seen, too
    const watch = (): Promise<void> => page.evaluate(() => { const all: number[] = (window as unknown as { went: number[] }).went = [], look = (): void => { all.push(Math.round(document.querySelector(".pane-terminal")!.getBoundingClientRect().top)); requestAnimationFrame(look); }; look(); });
    await watch();
    for (const [key, panel] of [["Arrow pad", "Arrow pad"], ["Quick replies", "Quick replies"]] as const) {
      const button = page.locator(".terminal").getByRole("button", { name: key, exact: true }), over = page.locator(".terminal").getByRole("group", { name: panel, exact: true });
      await button.evaluate((one) => (one as HTMLElement).scrollIntoView({ block: "nearest", inline: "nearest" }));
      await button.click();
      await see(over);
      const top = await edge(over, "top");
      await until(async () => { const foot = await edge(typed, "bottom"); return foot <= top + 1 && foot > top - 30; });
      const stood = await edge(typed, "top");
      // a program that draws its screen anew has its cursor in the first row for a moment, and one line more goes up by one
      terminal.print("\x1b[?25l\x1b[H");
      await Bun.sleep(100);
      equal(await edge(typed, "top"), stood);
      terminal.print("\x1b[999;7H\x1b[?25h");
      await Bun.sleep(100);
      equal(await edge(typed, "top"), stood);
      await page.keyboard.press("Escape");
      await gone(over);
      await until(async () => await edge(typed, "bottom") === before);
    }
    // the last frame may still be on its way
    await until(() => page.evaluate<boolean>("window.went.at(-1) === window.went[0]"));
    const went = await page.evaluate("window.went.filter((at, i, all) => at !== all[i - 1])") as number[];
    // up and down once for each
    equal(went.length, 5, went.join());
    equal(terminal.sizes.length, sizes);
    // one that grows while it is open, by what another tab has sent, takes the line along
    const history = page.locator(".terminal").getByRole("button", { name: "Sent before", exact: true }), sent = page.locator(".terminal").getByRole("group", { name: "Sent before", exact: true });
    await history.evaluate((one) => (one as HTMLElement).scrollIntoView({ block: "nearest", inline: "nearest" }));
    await history.click();
    await see(sent);
    const low = await edge(sent, "top");
    await page.evaluate(() => {
      const kept = JSON.stringify([{ machine: "local", lines: Array.from({ length: 5 }, (_, i) => `make step${i}`) }]);
      localStorage.setItem("ovis:sent-history", kept);
      dispatchEvent(new StorageEvent("storage", { key: "ovis:sent-history", newValue: kept }));
    });
    await until(async () => await edge(sent, "top") < low - 100);
    await until(async () => await edge(typed, "bottom") <= await edge(sent, "top") + 1);
    // it is back with the panel gone, though the program hides its cursor and is not done drawing
    terminal.print("\x1b[?2026h\x1b[?25l");
    await Bun.sleep(100);
    equal(await page.evaluate(() => new Promise<string>((done) => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      requestAnimationFrame(() => requestAnimationFrame(() => done(document.querySelector<HTMLElement>(".pane-terminal")!.style.transform || "back")));
    })), "back");
    terminal.print("\x1b[?25h\x1b[?2026l");
    // an empty screen needs none of it
    terminal.print("\x1b[2J\x1b[H$ new");
    await shows(page, "$ new");
    const top = await edge(line("$ new"), "top");
    await page.locator(".terminal").getByRole("button", { name: "Arrow pad", exact: true }).click();
    await see(page.locator(".terminal").getByRole("group", { name: "Arrow pad", exact: true }));
    await Bun.sleep(200);
    equal(await edge(line("$ new"), "top"), top);
  } },

  "the line one types in stays in sight over the keyboard, and the keys when the phone is turned": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 44, rows: 40 };
    terminal.print(`${Array.from({ length: 39 }, (_, i) => `line ${i}`).join("\r\n")}\r\n$ here`);
    await open(TERMINAL);
    const line = face(page).locator(".ghostty-row", { hasText: "$ here" }).first(), keys = page.locator("[data-key]").first();
    const inSight = async (): Promise<boolean> => {
      const [typed, bar, room] = [await line.boundingBox(), await keys.boundingBox(), page.viewportSize()!];
      return typed !== null && bar !== null && typed.y > 0 && typed.y + typed.height <= bar.y + 1 && bar.y + bar.height <= room.height;
    };
    await shows(page, "$ here");
    await until(inSight);
    await tap(canvas(page));
    for (const [width, height] of [[390, 470], [390, 844], [844, 390], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await Bun.sleep(300);
      // a busy PC takes longer than that to draw the terminal to its new room
      await until(inSight).catch(async () => ok(false, `at ${width} x ${height}: ${JSON.stringify([await line.boundingBox(), await keys.boundingBox()])}`));
    }
    equal(terminal.sizes.length, 0);
  } },

  "what an agent has under the line one types in stands over the keys, of a long menu as much as fits": { async walk(way) {
    const { page } = way, foot = ["main - 12%", "auto mode on", "the last line"], menu = Array.from({ length: 21 }, (_, i) => `/${String.fromCharCode(97 + i)}-command`);
    await overKeys(way, foot, async ({ draw, rows, ends }) => {
      equal((await ends("the last line")).get("❯"), 3);
      // the line one types in stays where it is when the first letter makes what is under it shorter
      draw(foot.slice(0, 2));
      equal((await ends("auto mode on", 1)).get("❯"), 3);
      draw(menu);
      const open = await ends("-command");
      ok(open.has("❯") && open.has("line-16") && [...open.keys()].filter((text) => text.endsWith("-command")).length > 10, JSON.stringify([...open]));
      draw(foot);
      await ends("the last line");
      // who has gone up stays there, whatever the agent draws, until they type
      await swipe(page, 120);
      draw(foot);
      await Bun.sleep(300);
      ok(!(await rows()).has("the last line"));
      await page.keyboard.type("a");
      draw(foot);
      await ends("the last line");
      // an empty line with nothing but the cursor in it is one too
      draw([], "a\r\n");
      await ends("❯ a", 1);
    });
    const { y, height } = (await face(page).locator(".pane-terminal").boundingBox())!, keys = (await page.locator("[data-key]").first().boundingBox())!;
    ok(y + height <= keys.y && keys.y + keys.height <= 544, JSON.stringify([y + height, keys]));
  } },

  "while the cursor goes about in an editor, or in a prompt of several lines, the text over the keys stands still": { async walk(way) {
    const terminal = way.pc.terminal("pay"), goes = async (to: string): Promise<void> => { terminal.print(`\x1b[${to}`); await Bun.sleep(100); };
    await overKeys(way, ["the last line"], async ({ draw, rows, ends }) => {
      draw(["the last line"], "word ".repeat(12));
      await ends("the last line");
      for (const column of [3, 62, 3]) await goes(`${column}G`);
      // nor does it go along with the cursor to the end of what is typed
      draw(["the last line"], "word ".repeat(13));
      await ends("the last line");
      terminal.print(`\x1b[?25h\x1b[2J\x1b[H${Array.from({ length: 39 }, (_, i) => `text-${i}`).join("\r\n")}\r\n1,1 All\x1b[1;1H`);
      await until(async () => (await rows()).has("text-0"));
      for (const line of [6, 12, 7]) { await goes(`${line};1H`); ok((await rows()).has("text-0"), `line ${line}`); }
      await goes("39;1H");
      await ends("1,1 All");
    });
  } },

  "what is composed at the end of a row shows where the grid is wider than the phone and not folded": { on: "chromium", async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page), host = face(page).locator(".pane-terminal");
    await page.addInitScript(`localStorage["ovis:terminal-display-mode"] = '"original"'`);
    terminal.grid = { columns: 123, rows: 40 };
    terminal.print(`$ ${"a".repeat(117)}`);
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    for (const text of ["ter", "terminal"]) {
      await keys.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      // in its row, whose end is in view then, and over that where the rest of it would go on out of view at the left
      await until(() => host.evaluate((host, text) => {
        const view = host.querySelector(".composition-view")!, drawn = view.hasAttribute("data-drawn"), { left, right } = view.getBoundingClientRect(), box = host.getBoundingClientRect();
        return (drawn ? host.querySelector(".ghostty-row")! : view).textContent!.trimEnd().endsWith(text) && left > box.left && right < box.right + 1 && host.scrollLeft + host.clientWidth > host.scrollWidth - 2;
      }, text));
    }
  } },

  "a syllable that is being composed stands in a folded row once, right behind what was typed, whoever draws the cursor": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), field = face(page).locator("textarea.xterm-helper-textarea"), row = page.locator(".terminal-fold-row", { hasText: "❯" }), typed = "아 그리고 터미널 모바일에서 내가 ";
    const draw = (text: string, its: boolean): void => terminal.print(`\x1b[?2026h\x1b[?25${its ? "l" : "h"}\x1b[2J\x1b[H❯ ${text}\x1b7${its ? "\x1b[7m \x1b[27m" : ""}\r\nauto mode on\x1b8\x1b[?2026l`);
    const reads = async (text: string): Promise<void> => { let now = ""; await until(async () => (now = (await row.textContent())!.trimEnd()) === `❯ ${text}`).catch(() => equal(now, `❯ ${text}`)); };
    const compose = (text: string): Promise<void> => field.evaluate((field, text) => {
      const say = (type: string, how: object): void => void field.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), how));
      say("compositionstart", { data: "" });
      say("beforeinput", { inputType: "insertCompositionText", data: text, isComposing: true });
      say("compositionupdate", { data: text });
      (field as HTMLTextAreaElement).value += text;
      say("input", { inputType: "insertCompositionText", data: text, isComposing: true });
    }, text);
    terminal.grid = { columns: 123, rows: 40 };
    draw(typed, true);
    await open(TERMINAL);
    await see(row);
    await tap(canvas(page));
    for (const its of [true, false]) {
      terminal.typed = "";
      draw(typed, its);
      await reads(typed.trimEnd());
      await compose("터");
      await reads(`${typed}터`);
      // the browser's own place for it shows nothing
      equal(await page.locator(".composition-view").evaluate((view) => getComputedStyle(view).color), "rgba(0, 0, 0, 0)");
      await field.dispatchEvent("compositionend", { data: "터" });
      await until(() => terminal.typed === "터");
      // it stays there until the program has it
      equal((await row.textContent())!.trimEnd(), `❯ ${typed}터`);
      draw(`${typed}터`, its);
      await Bun.sleep(600);
      await reads(`${typed}터`);
    }
    // a word before which the program breaks its line stands in the next row, and no longer where it was typed
    const long = "가".repeat(57);
    draw(long, true);
    await reads(long);
    terminal.typed = "";
    await compose("한글");
    await reads(`${long}한글`);
    await field.dispatchEvent("compositionend", { data: "한글" });
    await until(() => terminal.typed === "한글");
    draw(`${long}\r\n  한글`, true);
    await see(page.locator(".terminal-fold-row", { hasText: /^ *한글 *$/ }));
    // a frame later, and not only once it was waited for in vain
    await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))))");
    equal((await row.textContent())!.trimEnd(), `❯ ${long}`);
    // one that reaches the end of its row while it is composed goes on in the next one, and covers nothing before it
    draw(`${long}가가`, true);
    await reads(`${long}가가`);
    await compose("입력");
    await reads(`${long}가가입`);
    await see(page.locator(".terminal-fold-row", { hasText: /^력to mode on/ }));
  } },

  "a password has a field of its own, which answers one question and is kept nowhere": { async walk({ page, pc, open }) {
    await chosen(page, { "settings": { terminalInputMode: "line", keyBarItems: [{ type: "key", key: "y" }, { type: "control", control: "paste" }, { type: "control", control: "send" }] }, "terminal-password-field": false });
    const terminal = pc.terminal("pay"), field = page.getByLabel("Password or PIN"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ sudo ls\r\n[sudo] password for one: ");
    await open(TERMINAL);
    // Enter on the key bar is for it too, and what was copied goes into it. A letter there is no answer
    await field.fill("first");
    await gone(line);
    await tap(page.locator(`[data-key='key:"y":held']`));
    await see(page.getByText("Not typed: the terminal asks for a password"));
    equal(terminal.typed, "");
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => "!" } }); });
    await tap(page.getByRole("button", { name: "Paste" }));
    await until(async () => await field.inputValue() === "first!");
    await tap(page.locator("[data-key='control:send']"));
    await until(() => terminal.typed === "first!\r");
    terminal.typed = "";
    // what was asked for before a question is no answer to it
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: () => new Promise((done) => { setTimeout(() => done("rm -r"), 700); }) } }); });
    terminal.print("\r\n$ ");
    await see(line);
    await tap(page.getByRole("button", { name: "Paste" }));
    terminal.print("\r\n[sudo] password for two: ");
    await see(field);
    await see(page.getByText("Not typed: the terminal asks for a password"));
    equal(await field.inputValue(), "");
    // what is sent while the line is cut waits there, as another one may answer first
    pc.off = true;
    pc.cut();
    await until(() => page.getByRole("button", { name: "Send" }).isDisabled());
    await field.fill("second");
    await field.press("Enter");
    pc.off = false;
    await until(() => page.getByRole("button", { name: "Send" }).isEnabled());
    equal(terminal.typed, "");
    await field.fill("second");
    await field.press("Enter");
    await until(() => terminal.typed === "second\r");
    terminal.print("\r\n$ ");
    await see(line);
    equal(await line.inputValue(), "");
  } },

  "what another window chooses for a terminal counts in one that is open, and what somebody said of this one stays": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await unfolded(page);
    const terminal = pc.terminal("pay"), leaves = (is: boolean): Promise<void> => page.evaluate(`document.hasFocus = () => ${!is}; dispatchEvent(new Event("${is ? "blur" : "focus"}"))`);
    terminal.print("$ here");
    await open(TERMINAL);
    await shows(page, "here");
    await until(() => terminal.sizes.length > 0);
    await leaves(false);
    const size = terminal.sizes.at(-1)!, last = (one: string): Promise<void> => until(() => terminal.sizes.at(-1) === one);
    const other = await page.context().newPage(), choose = async (name: string): Promise<void> => {
      await other.getByRole("combobox", { name: "Terminal display mode" }).click();
      await other.getByRole("option", { name, exact: true }).click();
      // the window with the terminal has heard of it
      await page.evaluate("new Promise((done) => setTimeout(done, 200))");
    };
    await unfolded(other);
    await other.goto(new URL("/settings/terminal", page.url()).href);
    // a terminal has this window's size for everybody only as long as it is to fit
    await choose("Original width");
    await last("alone");
    await choose("Fit to screen");
    await last(size);
    // herdr's own window shares it from now on, and not any more
    const shares = async (name: "Separate" | "Use alongside"): Promise<void> => { await other.getByRole("combobox", { name: "herdr window" }).click(); await other.getByRole("option", { name, exact: true }).click(); };
    await shares("Use alongside");
    await leaves(true);
    await last("alone");
    await leaves(false);
    await last(size);
    await leaves(true);
    await last("alone");
    await shares("Separate");
    await last(size);
    const asked = terminal.sizes.length;
    await leaves(false);
    await leaves(true);
    await Bun.sleep(1_500);
    equal(terminal.sizes.length, asked, terminal.sizes.join());
    // whoever gave this one its own size back keeps that, whatever else is chosen
    await shares("Use alongside");
    await leaves(false);
    terminal.grid = { columns: 60, rows: 20 };
    terminal.redraw();
    await page.getByRole("button", { name: "Make the terminal as large as this window" }).click();
    await last(size);
    await page.getByRole("button", { name: "Give the terminal its own size back" }).click();
    await last("own");
    await other.getByRole("switch", { name: "Password field" }).click();
    await Bun.sleep(200);
    await leaves(true);
    await Bun.sleep(1_500);
    await leaves(false);
    await Bun.sleep(300);
    equal(terminal.sizes.at(-1), "own");
  } },

  "how one types counts in every open terminal once it is chosen in another window or by the button of one, and words that wait keep their line": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    await chosen(page, { settings: { defaultView: "terminal" } });
    for (const pane of ["pay", "export"]) pc.terminal(pane).print(`$ ${pane}`);
    await open(TERMINAL);
    const left = page.getByRole("region", { name: "결제 중복 막기", exact: true }), right = page.getByRole("region", { name: "내보내기 버튼", exact: true });
    const lines = page.getByRole("textbox", { name: "Input line" }), are = (many: number): Promise<void> => until(async () => await lines.count() === many);
    for (const [part, name] of [[left, "pay"], [right, "export"]] as const) await until(async () => (await part.textContent())!.includes(`$ ${name}`));
    await are(0);
    const other = await page.context().newPage(), typing = other.getByRole("combobox", { name: "Terminal input mode" });
    await other.goto(new URL("/settings/terminal", page.url()).href);
    const choose = async (name: string): Promise<void> => { await typing.click(); await other.getByRole("option", { name }).click(); };
    await choose("Input line");
    await are(2);
    await right.getByRole("textbox", { name: "Input line" }).fill("not sent yet");
    await choose("Direct typing");
    await are(1);
    equal(await lines.inputValue(), "not sent yet");
    // by the button of one of them: the settings of the other window say the same
    await left.click();
    await left.getByRole("button", { name: "Input line" }).click();
    await are(2);
    await see(typing.getByText("Input line"));
    await right.getByRole("textbox", { name: "Input line" }).fill("");
    await left.getByRole("button", { name: "Input line" }).click();
    await are(0);
    await see(typing.getByText("Direct typing"));
  } },

  "what another window chooses for the keys, two taps and wide lines counts on an open phone": { async walk({ page, pc, open }) {
    await page.addInitScript(() => { localStorage["ovis:terminal-display-mode"] ??= '"original"'; navigator.vibrate = () => { document.body.dataset["shaken"] = "1"; return true; }; });
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 100, rows: 20 };
    terminal.print("$ here");
    await open(TERMINAL);
    await shows(page, "here");
    await see(page.locator("[data-key]"));
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => "pasted" } }); });
    const attach = page.getByRole("group", { name: "Terminal keys" }).getByRole("button", { name: "Attach files" });
    equal(await attach.count(), 0);
    // turned on in a second window of this device, as its settings do
    const other = await page.context().newPage(), chooses = (key: string, value: unknown): Promise<void> => other.evaluate(([key, value]) => { localStorage.setItem(`ovis:${key}`, value!); }, [key, JSON.stringify(value)]);
    await other.goto(new URL("/settings", page.url()).href);
    for (const key of ["terminal-attach-button", "key-bar-haptics", "terminal-double-tap-paste"]) await chooses(key, true);
    await chooses("terminal-display-mode", "wrap");
    await see(attach);
    const key = page.locator("[data-key]").first();
    await key.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 7, button: 0 });
    await key.dispatchEvent("pointerup", { pointerType: "touch", pointerId: 7, button: 0 });
    await see(page.locator("body[data-shaken]"));
    const at = await middle(canvas(page));
    await fingers(page, [{ 1: at }, {}, { 1: at }], 60);
    await until(() => terminal.typed === "pasted");
    await see(face(page).locator(".terminal-fold"));
    await tap(page.getByRole("button", { name: "More" }));
    await see(page.getByText("Original width"));
    await tap(page.getByText("Original width"));
    await gone(face(page).locator(".terminal-fold"));
    // and what was turned on goes again
    await chooses("terminal-attach-button", false);
    await gone(attach);
    await chooses("terminal-double-tap-paste", false);
    await fingers(page, [{}, {}, {}, {}, {}, {}, {}, { 1: at }, {}, { 1: at }], 60);
    await Bun.sleep(300);
    equal(terminal.typed, "pasted");
  } },

  "a tap beside the cursor reaches a program on the cell that was tapped, and the keyboard comes": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print(`${MOUSE}\x1b[?25h${Array.from({ length: 20 }, (_, row) => `\x1b[${row + 1};1H${String.fromCharCode(65 + row).repeat(12)}`).join("")}\x1b[10;5H`);
    await open(TERMINAL);
    await shows(page, "J".repeat(12));
    const [, top] = await drawnAt(page, "I".repeat(12)), [, below] = await drawnAt(page, "J".repeat(12)), high = below - top;
    // over it, under it and beside it, also close to the edge of a row
    for (const [row, by] of [[9, 0], [9, high * .4], [11, high * 2 - high * .4], [11, high * 2], [10, high]] as const) for (const column of [5, 7]) {
      const { x, width } = (await page.locator(".pane-canvas .xterm-screen").boundingBox())!;
      terminal.typed = "";
      await page.touchscreen.tap(x + (column - .5) * width / 40, top + by);
      await until(() => /\p{Cc}\[<0;\d+;\d+m/u.test(terminal.typed));
      equal(/\p{Cc}\[<0;(\d+;\d+)M/u.exec(terminal.typed)![1], `${column};${row}`);
      ok(await typing(page));
      // the second of two within half a second marks a word
      await Bun.sleep(600);
    }
    // which holds for the very first one
    await page.reload();
    await shows(page, "J".repeat(12));
    await until(async () => (await page.locator("textarea.xterm-helper-textarea").boundingBox())!.width > 1);
    const { x: left, width: wide } = (await page.locator(".pane-canvas .xterm-screen").boundingBox())!;
    terminal.typed = "";
    await page.touchscreen.tap(left + 4.5 * wide / 40, top);
    await until(() => /\p{Cc}\[<0;\d+;\d+m/u.test(terminal.typed));
    equal(/\p{Cc}\[<0;(\d+;\d+)M/u.exec(terminal.typed)![1], "5;9");
    // the menu of a mouse has the field to paste into
    const [atX, atY] = await drawnAt(page, "A".repeat(12)), field = page.locator("textarea.xterm-helper-textarea"), hits = (): Promise<string> => field.evaluate((field) => getComputedStyle(field).pointerEvents);
    await page.mouse.click(atX, atY);
    equal(await hits(), "none");
    // where Ctrl and a press ask for no menu, nothing tells of its end
    if (!await page.evaluate(() => /Mac|iP/.test(navigator.platform))) {
      await page.keyboard.down("Control");
      await page.mouse.click(atX, atY);
      await page.keyboard.up("Control");
      equal(await hits(), "none");
    }
    equal(await field.evaluate((field) => {
      const canvas = field.closest(".pane-canvas")!, [x, y] = [canvas.getBoundingClientRect().left + 5, canvas.getBoundingClientRect().top + 5];
      canvas.querySelector(".xterm-screen")!.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", button: 2, bubbles: true, clientX: x, clientY: y }));
      const then = getComputedStyle(field).pointerEvents;
      canvas.querySelector(".xterm-screen")!.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true, clientX: x, clientY: y }));
      return then;
    }), "auto");
    // and a finger after it does not
    await until(async () => await hits() === "none");
  } },

  "two taps paste where somebody chose that, and what the keys and the field were used for is counted": { async walk({ page, pc, open }) {
    await chosen(page, { "terminal-double-tap-paste": true, "terminal-attach-button": true, "settings": { keyBarItems: [{ type: "text", text: "ls", enter: true }, { type: "control", control: "attach" }] } });
    const terminal = pc.terminal("pay"), used = (): string[] => pc.told.flatMap(({ used }) => used ?? []);
    terminal.print("$ here");
    await open(TERMINAL);
    await shows(page, "here");
    await until(() => pc.told.length > 0);
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => "pasted" } }); });
    const at = await middle(canvas(page)), none = {};
    // two that have nothing to do with each other
    await fingers(page, [{ 1: at }, none, none, none, none, none, none, { 1: at }], 60);
    await fingers(page, [none, none, none, none, none, none, { 1: at }, none, { 1: [at[0], at[1] + 60] }], 60);
    equal(terminal.typed, "");
    await fingers(page, [none, none, none, none, none, none, { 1: at }, none, { 1: at }], 60);
    await until(() => terminal.typed === "pasted");
    // several lines that would run one by one are looked at first
    await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText: async () => "one\ntwo" } }); });
    await fingers(page, [none, none, none, none, none, none, { 1: at }, none, { 1: at }], 60);
    await until(async () => await page.getByRole("textbox", { name: "Input line" }).inputValue() === "one\ntwo");
    equal(terminal.typed, "pasted");
    await page.getByRole("textbox", { name: "Input line" }).fill("");
    await tap(page.locator(`[data-key='text:"ls":1']`));
    await until(() => terminal.typed === "pastedls\r");
    await tap(page.getByRole("button", { name: "Attach files" }));
    terminal.print("\r\nPassword: ");
    const field = page.getByLabel("Password or PIN");
    await field.fill("hidden");
    await field.press("Enter");
    await until(() => terminal.typed.endsWith("hidden\r"));
    await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await until(() => used().length > 0);
    deepEqual(used(), ["terminal_double_tap_paste", "terminal_double_tap_paste", "key_bar_own_key", "terminal_attach", "terminal_password_field"]);
    ok(pc.told.some(({ shown }) => shown?.includes("terminal_password_field")));
  } },

  "who shares a terminal with herdr's own window gives it back on leaving, and Codex gets the drag it was promised": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await chosen(page, { "settings": { releasePaneAway: true, codexDrag: true } });
    pc.change("pay", { agent: { id: "codex", name: "Codex" } });
    const terminal = pc.terminal("pay"), leaves = (is: boolean): Promise<void> => page.evaluate(`document.hasFocus = () => ${!is}; dispatchEvent(new Event("${is ? "blur" : "focus"}"))`);
    terminal.print("\x1b[?1002h\x1b[?1006h$ here");
    await open(TERMINAL);
    await shows(page, "here");
    await until(() => terminal.sizes.length > 0);
    const size = terminal.sizes.at(-1)!;
    /** Nobody is here, and herdr's window has it. */
    const lent = async (): Promise<void> => {
      await leaves(true);
      await until(() => terminal.sizes.at(-1) === "alone");
      terminal.grid = { columns: 100, rows: 20 };
      terminal.redraw();
      await see(page.getByRole("button", { name: "Make the terminal as large as this window" }));
    };
    await leaves(false);
    await lent();
    // a mouse on its way over it takes nothing, nor does the key that leads to another window
    await page.mouse.move(400, 300, { steps: 5 });
    await page.keyboard.press("Alt");
    equal(terminal.sizes.at(-1), "alone");
    // the press that brings the window back is for nothing that stood there
    terminal.typed = "";
    await leaves(false);
    await page.mouse.click(...await wordAt(page, "here"));
    await until(() => terminal.sizes.at(-1) === size);
    equal(terminal.typed.replace(HOVERS, ""), "");
    terminal.redraw();
    await gone(page.getByRole("button", { name: "Make the terminal as large as this window" }));
    await lent();
    // nor is one that takes it while the window is there
    terminal.typed = "";
    await page.mouse.click(...await wordAt(page, "here"));
    await until(() => terminal.sizes.at(-1) === size);
    terminal.redraw();
    await gone(page.getByRole("button", { name: "Make the terminal as large as this window" }));
    equal(terminal.typed.replace(HOVERS, ""), "");
    const [x, y] = await wordAt(page, "here");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 5 });
    await page.mouse.up();
    // pressed, drawn and let go of
    await until(() => /\[<0;\d+;\d+M.*\[<32;.*\[<0;\d+;\d+m/su.test(terminal.typed));
    // while another program gives it its size there is no button for that, and it is typed into all the same
    Object.assign(terminal, { theirs: true, grid: { columns: 60, rows: 12 }, typed: "" });
    terminal.redraw();
    await page.waitForFunction("getComputedStyle(document.querySelector('.xterm-screen')).width.length > 0");
    await page.keyboard.type("ls");
    await until(() => terminal.typed.includes("ls"));
    await gone(page.getByRole("button", { name: "Make the terminal as large as this window" }));
    terminal.theirs = false;
    terminal.redraw();
    await see(page.getByRole("button", { name: "Make the terminal as large as this window" }));
  } },

  "a window that lies behind takes a shared terminal from nobody as it is read anew, connects again or goes to the chat, and gives it back once nobody uses it": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await chosen(page, { "settings": { releasePaneAway: true } });
    await page.addInitScript("const own = document.hasFocus.bind(document); document.hasFocus = () => sessionStorage.behind ? false : own();");
    const terminal = pc.terminal("pay"), leaves = (is: boolean): Promise<void> => page.evaluate(`${is ? "sessionStorage.behind = 1" : "delete sessionStorage.behind"}; dispatchEvent(new Event("${is ? "blur" : "focus"}"))`);
    terminal.print("$ here");
    await open(TERMINAL);
    await shows(page, "here");
    await canvas(page).click();
    await until(() => typing(page));
    await until(() => terminal.sizes.length > 0 && terminal.sizes.at(-1) !== "alone");
    const size = terminal.sizes.at(-1)!;
    // to look at the chat gives it no other size
    await page.getByRole("link", { name: "Chat", exact: true }).first().click();
    await see(box(page));
    await Bun.sleep(300);
    ok(terminal.sizes.every((one) => one === size || one === "alone"), terminal.sizes.join());
    await page.getByRole("link", { name: "Terminal", exact: true }).first().click();
    await canvas(page).click();
    await until(() => terminal.sizes.at(-1) === size);
    await leaves(true);
    await until(() => terminal.sizes.at(-1) === "alone");
    // herdr's own window has it: this one lies behind that
    terminal.grid = { columns: 100, rows: 20 };
    terminal.redraw();
    for (const what of ["cut", "read anew"]) {
      const had = terminal.sizes.length, opened = terminal.opened;
      if (what === "cut") pc.cut(); else await page.reload();
      await until(() => terminal.opened > opened);
      await shows(page, "here");
      await Bun.sleep(1_500);
      deepEqual(terminal.sizes.slice(had).filter((one) => one !== "alone"), [], what);
    }
    // the first key of somebody who comes back takes it, and arrives once
    terminal.typed = "";
    await leaves(false);
    await page.locator("textarea.xterm-helper-textarea").focus();
    await page.keyboard.type("x");
    await until(() => terminal.sizes.at(-1) === size && terminal.typed === "x");
    // they stay, and use it no more: after ten seconds it is given back, and not before
    const used = performance.now();
    await Bun.sleep(7_000);
    equal(terminal.sizes.at(-1), size);
    await until(() => terminal.sizes.at(-1) === "alone");
    ok(performance.now() - used > 9_000, "it was given back too early");
    await page.keyboard.type("y");
    await until(() => terminal.sizes.at(-1) === size);
    await until(() => terminal.typed === "xy");
  } },

  "with a menu open nothing goes to the terminal": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await canvas(page).click();
    await page.keyboard.type("a");
    await until(() => terminal.typed.includes("a"));
    await page.getByRole("button", { name: "More", exact: true }).click();
    await see(page.getByRole("menuitem", { name: "Copy link" }));
    await page.keyboard.type("x");
    await page.keyboard.press("Escape");
    await gone(page.getByRole("menuitem", { name: "Copy link" }));
    equal(terminal.typed.replace(REPORTS, ""), "a");
  } },

  "whoever ends the pane they type in goes on in the one that takes its place, and where it ended by itself nothing they type gets into another": { size: { width: 1400, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const both = (): void => {
      pc.put({ ...pc.entities.get("pane:retry") as Pane, id: "beside", title: "Beside it", agent: null }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "beside", "export", "retry"], tabs: ["pay-tab", "export-tab", "retry-tab"] },
        { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "beside" } }, alone: null });
    };
    const ends = (): void => {
      pc.terminal("beside").end();
      pc.gone("pane:beside");
      pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "export-tab", "retry-tab"] }, { kind: "tab", id: "pay-tab", name: "Both", shape: { pane: "pay" }, alone: null });
    };
    both();
    const kept = pc.terminal("pay"), other = page.getByRole("region", { name: "Beside it", exact: true });
    kept.print("$ kept");
    pc.terminal("beside").print("$ beside");
    await open(TERMINAL);
    await see(other.locator(".ghostty-row", { hasText: "beside" }));
    await other.locator(".pane-canvas").click();
    await until(() => page.url().includes("/pane/beside"));
    await until(() => other.evaluate((pane) => pane.contains(document.activeElement)));
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
    await until(() => pc.terminal("beside").typed === "exit\r");
    const entries = await page.evaluate(() => history.length);
    ends();
    await gone(other);
    await until(() => page.url().includes("/pane/pay"));
    await until(() => page.getByRole("region", { name: "결제 중복 막기", exact: true }).evaluate((pane) => pane.contains(document.activeElement)));
    // for half a second what is pressed is still meant for the pane that ended, and ends no other one (SEEN_MS in main.tsx)
    await Bun.sleep(700);
    await page.keyboard.type("be");
    await until(() => kept.typed.endsWith("e"));
    const typed = kept.typed;
    equal(typed, "be");
    // Back does not lead to what is gone
    equal(await page.evaluate(() => history.length), entries);
    // it ended without them: what they go on typing was meant for that one
    both();
    pc.terminal("beside").typed = "";
    await see(other);
    await other.locator(".pane-canvas").click();
    await until(() => page.url().includes("/pane/beside"));
    await until(() => other.evaluate((pane) => pane.contains(document.activeElement)));
    await page.keyboard.type("rm ");
    await until(() => pc.terminal("beside").typed === "rm ");
    ends();
    await until(() => page.url().includes("/pane/pay"));
    // as they type on: also once the other terminal stands and could have taken the keyboard
    for (const letter of "old words") { await page.keyboard.press(letter === " " ? "Space" : letter); await Bun.sleep(120); }
    deepEqual([kept.typed, pc.terminal("beside").typed], [typed, "rm "]);
    // who writes somewhere else meanwhile is not taken out of it
    both();
    await see(other);
    await other.locator(".pane-canvas").click();
    await until(() => page.url().includes("/pane/beside"));
    await until(() => other.evaluate((pane) => pane.contains(document.activeElement)));
    const search = page.getByRole("searchbox").first();
    await search.click();
    await search.pressSequentially("ref");
    ends();
    await until(() => page.url().includes("/pane/pay"));
    await search.pressSequentially("und");
    equal(await search.inputValue(), "refund");
    equal(kept.typed, typed);
  } },

  "a tab shows its panes as they stand, and a click goes to one": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    const shape = (share: number) => ({ split: "right" as const, share, first: { pane: "pay" }, second: { pane: "export" } });
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] }, { kind: "tab", id: "pay-tab", name: "Both", shape: shape(0.5), alone: null });
    pc.onChange = (change) => { if (change.do === "share") pc.put({ kind: "tab", id: "pay-tab", name: "Both", shape: shape(change.share), alone: null }); return null; };
    for (const pane of ["pay", "export"]) pc.terminal(pane).print(`$ ${pane}`);
    await open(TERMINAL);
    const part = (name: string) => page.getByRole("region", { name, exact: true });
    const left = part("결제 중복 막기"), right = part("내보내기 버튼");
    await see(right);
    ok((await left.boundingBox())!.x < (await right.boundingBox())!.x);
    await right.click();
    await until(() => page.url().includes("/pane/export"));
    // a click into the pane one has just come from is one step back, not two and out of the app
    await left.click();
    await until(() => page.url().includes("/pane/pay"));
    await page.getByRole("link", { name: "내보내기 버튼" }).first().click();
    await until(() => page.url().includes("/pane/export"));
    await left.click();
    await Bun.sleep(300);
    ok(page.url().includes("/pane/pay"), page.url());
    // the line between them follows the pointer, and is told once
    const handle = (await page.getByRole("separator", { name: "Resize split" }).boundingBox())!, x = handle.x + handle.width / 2, y = handle.y + 300;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 120, y, { steps: 6 });
    // the last of the moves may not be drawn yet as the mouse has made it
    const line = async (): Promise<number> => { const { x, width } = (await page.getByRole("separator", { name: "Resize split" }).boundingBox())!; return x + width / 2; }, isThere = async (): Promise<boolean> => Math.abs(await line() - (x - 120)) < 3;
    await until(isThere);
    const { width } = (await left.boundingBox())!;
    await page.mouse.up();
    await until(() => pc.layouts.length > 0);
    await Bun.sleep(300);
    equal(pc.layouts.length, 1);
    ok(await isThere());
    ok(Math.abs((await left.boundingBox())!.width - width) < 3);
    // who may only watch has nothing to press there
    pc.watch = true;
    pc.cut();
    for (const name of ["New tab", "Close tab", "Close pane", "Resize split"]) await gone(page.getByLabel(name, { exact: true }));
    await see(right);
  } },

  "a tab says which of its panes is shown, and does not count the one in which a plugin draws the graph of an OmO beside it (#447)": { async walk({ page, pc, open }) {
    const graph = { kind: "pane", id: "graph", agent: null, status: "unknown", title: "DAG · 01a10998", named: true, folder: "/home/me/shop" } as const, right = { split: "right", share: 0.65 } as const;
    pc.gone("question:q1", "tab:export-tab");
    pc.put(graph, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "graph", "export", "retry"], tabs: ["pay-tab", "retry-tab"] }, { kind: "tab", id: "pay-tab", name: null, shape: { ...right, first: { pane: "pay" }, second: { pane: "graph" } }, alone: null });
    await open(TERMINAL);
    const tab = page.locator("[data-tab='pay-tab']"), count = tab.getByText(/^\d\/\d$/);
    await see(tab.getByText("결제 중복 막기"));
    equal(await count.count(), 0);
    // a phone has it in the menu of the tab, and says where one is while that is it
    await tab.getByRole("button").tap();
    await tap(page.getByRole("dialog").getByText("DAG · 01a10998", { exact: true }));
    await until(() => page.url().includes("/pane/graph"));
    await until(async () => await count.count() === 1 && await count.innerText() === "2/2");
    // another terminal beside them is one more
    pc.put({ kind: "tab", id: "pay-tab", name: null, shape: { ...right, first: { split: "down", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, second: { pane: "graph" } }, alone: null });
    await until(async () => await count.innerText() === "3/3");
    await open(TERMINAL);
    await until(async () => await count.count() === 1 && await count.innerText() === "1/2");
    // and so is one that somebody only calls nearly the same
    pc.change("graph", { title: "DAG · notes" });
    await until(async () => await count.innerText() === "1/3");
  } },

  "over several panes the switch in the bar changes the one somebody is in, and is one sign where the bar is tight": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    for (const pane of ["pay", "export"]) pc.terminal(pane).print(`$ ${pane}`);
    const known = pc.hold(/^\/v1\/panes\/export\/changes$/);
    await open("/pane/export/terminal");
    const left = page.getByRole("region", { name: "결제 중복 막기", exact: true }), right = page.getByRole("region", { name: "내보내기 버튼", exact: true });
    const switches = page.getByRole("link", { name: "Terminal", exact: true });
    await see(right.locator("section.terminal"));
    // the one in the bar stands where it stands over one pane alone, and says and changes what the pane shows that somebody is in
    const bar = page.locator(".pane > header nav").filter({ has: switches }), faces = async (): Promise<(string | null)[]> => [await bar.locator("[aria-current]").getAttribute("aria-label"), ...await Promise.all([left, right].map((pane) => pane.getByRole("link", { name: /^Switch to/ }).getAttribute("aria-label")))];
    const [toChat, toTerminal] = ["Switch to the chat", "Switch to the terminal"];
    deepEqual(await faces(), ["Terminal", toChat, toChat]);
    // Changed files lives in More, not the header bar: when it arrives late, nothing in the bar moves, nor does any row in More
    const more = page.locator(".pane > header").getByRole("button", { name: "More", exact: true }).last(), end = async (): Promise<number> => { const { x, width } = (await bar.boundingBox())!; return x + width; }, before = await end();
    equal(await page.locator(".pane > header").getByRole("link", { name: /^Changed files/ }).count(), 0);
    await more.click();
    // before the PC has told how many, the row stands there without a count, so that no other one moves
    await see(page.getByRole("menuitem", { name: "Changed files", exact: true }));
    // it comes with the terminal, whose letters take their time
    await see(page.getByRole("menuitem", { name: /^Find in terminal/ }));
    const rows = async (): Promise<string[]> => (await page.getByRole("menuitem").allTextContents()).map((row) => row.trim()), those = await rows();
    known();
    await see(page.getByRole("menuitem", { name: "Changed files 3", exact: true }));
    deepEqual(await rows(), those.map((row) => row === "Changed files" ? "Changed files 3" : row));
    await page.keyboard.press("Escape");
    equal(await page.locator(".pane > header").getByRole("link", { name: /^Changed files/ }).count(), 0);
    equal(await end(), before);
    await bar.getByRole("link", { name: "Chat", exact: true }).click();
    await see(right.getByRole("combobox"));
    deepEqual(await faces(), ["Chat", toChat, toTerminal]);
    // on the way to another pane of the same folder it stays in More, and the switch with it, however late the PC says again what has changed there
    const answers = pc.hold(/^\/v1\/panes\/pay\/changes$/);
    await left.locator("section.terminal").click();
    await until(async () => page.url().includes("/pane/pay") && (await faces())[0] === "Terminal");
    await more.click();
    await see(page.getByRole("menuitem", { name: "Changed files 3", exact: true }));
    await page.keyboard.press("Escape");
    answers();
    await bar.getByRole("link", { name: "Chat", exact: true }).click();
    await see(left.getByRole("combobox"));
    deepEqual(await faces(), ["Chat", toTerminal, toTerminal]);
    // where the bar is tight one sign that leads to the other face stands for it, and nothing goes past the edge
    const edge = page.getByRole("separator", { name: /^Width of the list/ });
    await page.setViewportSize({ width: 770, height: 800 });
    for (let i = 0; i < 6; i++) await edge.press("ArrowRight");
    await gone(bar);
    await see(page.locator(".pane > header").getByRole("link", { name: toTerminal, exact: true }));
    const last = (await page.locator(".pane > header").getByRole("button", { name: "More" }).last().boundingBox())!;
    ok(last.x + last.width <= 770, `${last.x} ${last.width}`);
  } },

  "the open tab and the next one stay in the bar of a small window and of a phone on its side, with a list and changed files beside them": { size: { width: 820, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Payments", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { kind: "tab", id: "retry-tab", name: "Again", shape: { pane: "retry" }, alone: null });
    await open("/pane/pay");
    const bar = page.locator(".pane > header"), strip = bar.getByRole("navigation", { name: "checkout-api" }), row = strip.locator("div").first();
    // a phone's notch takes some of it, on either side
    const own = page.context().browser()!.browserType().name() === "chromium" ? await page.context().newCDPSession(page) : null;
    for (const [width, height, notch] of [[820, 800, 0], [844, 390, 0], [844, 390, 47], [852, 393, 59], [1024, 800, 0]] as const) {
      if (notch && !own) continue;
      await own?.send("Emulation.setSafeAreaInsetsOverride", { insets: { left: notch, leftMax: notch, right: notch, rightMax: notch } });
      await page.setViewportSize({ width, height });
      equal(await bar.getByRole("link", { name: /^Changed files/ }).count(), 0);
      const button = bar.getByRole("button", { name: "More", exact: true }).last();
      await see(button);
      const within = (await row.boundingBox())!;
      const shown = await row.locator("[data-tab]").evaluateAll((tabs) => tabs.map((tab) => { const { left, right } = (tab as unknown as { getBoundingClientRect(): { left: number; right: number } }).getBoundingClientRect(); return [left, right] as const; }));
      equal(shown.length, 2);
      // the open one whole, and of the other enough to see that it is there
      ok(shown[0]![0] >= within.x - 1 && shown[0]![1] <= within.x + within.width + 1 && within.x + within.width - shown[1]![0] >= 40, `${width} ${notch}: ${JSON.stringify([within, shown])}`);
      await until(async () => { const more = await button.boundingBox(); return more !== null && more.x + more.width <= width - notch; });
    }
  } },

  "each pane of a tab goes between chat and terminal in its own head, and one alone has no head": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    for (const pane of ["pay", "export"]) pc.terminal(pane).print(`$ ${pane}`);
    await open("/pane/pay/chat");
    const left = page.getByRole("region", { name: "결제 중복 막기", exact: true }), right = page.getByRole("region", { name: "내보내기 버튼", exact: true });
    await see(left.getByRole("combobox"));
    // one button, of where it leads: it changes the pane it stands over alone, and stays where it is, so that a mouse that rests there goes there and back
    const turn = right.getByRole("link", { name: /^Switch to/ }), at = (await turn.boundingBox())!, press = (): Promise<void> => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    equal(await turn.getAttribute("title"), "Switch to the chat");
    await press();
    await see(right.getByRole("combobox"));
    ok(page.url().endsWith("/pane/export"), page.url());
    equal(await turn.getAttribute("title"), "Switch to the terminal");
    await press();
    await see(right.locator("section.terminal"));
    ok(page.url().endsWith("/pane/export/terminal"), page.url());
    deepEqual(await turn.boundingBox(), at);
    // by the keyboard one stays on it, and the next Enter leads back and types nothing into the terminal
    await turn.focus();
    for (const there of [right.getByRole("combobox"), right.locator("section.terminal"), right.getByRole("combobox")]) { await page.keyboard.press("Enter"); await see(there); await Bun.sleep(200); }
    equal(pc.terminal("export").typed, "");
    await press();
    await see(right.locator("section.terminal"));
    await see(left.getByRole("combobox"));
    // the buttons ask the PC for the pane they stand over
    await left.getByRole("button", { name: "Split down" }).click();
    await until(() => pc.layouts.length > 0);
    deepEqual(pc.layouts.map((change) => "pane" in change && [change.do, change.pane]), [["split", "pay"]]);
    // what is typed until that is answered is for the pane that it makes
    await until(async () => await page.locator("body > textarea").count() === 0);
    // by the keyboard too the one that gets the whole tab is the one that is shown
    await right.getByRole("button", { name: "Zoom pane" }).press("Enter");
    await until(() => page.url().includes("/pane/export"));
    await page.getByRole("link", { name: "재시도 테스트" }).first().click();
    await until(() => page.url().includes("/pane/retry"));
    const lone = page.getByRole("region", { name: "재시도 테스트", exact: true });
    equal(await lone.locator("header").count(), 0);
    // an agent's pane is closed: one is at the pane beside it, and can type there. Once alone, its head leaves and nothing marks it as the one in use
    pc.onChange = ({ do: what }) => { if (what === "close") { pc.put({ kind: "tab", id: "pay-tab", name: "Both", shape: { pane: "pay" }, alone: null }); pc.gone("pane:export"); } return null; };
    await open("/pane/export/terminal");
    /** All that is seen of the head: what, and how far from the end of the pane that is nearer to it. What stands behind the name is told from the end of that, whose letters may come late. */
    const parts = (): Promise<string[]> => left.evaluate((pane) => {
      const head = pane.querySelector("header")!, { left, right, top } = head.getBoundingClientRect(), name = head.querySelector("b")!.parentElement!;
      return [...head.querySelectorAll("button, a[aria-label], b, small, [role=img]"), head.firstElementChild!].filter((one) => getComputedStyle(one).visibility === "visible").map((one) => { const at = one.getBoundingClientRect(); return `${one.getAttribute("aria-label") ?? one.textContent} ${Math.round(one.matches("small") ? at.left - one.previousElementSibling!.getBoundingClientRect().right : name.contains(one) || one === head.firstElementChild ? at.left - left : right - at.right)} ${Math.round(at.top - top)}`; });
    });
    const marked = (): Promise<number> => page.locator("section[data-menu] > [data-on]").count();
    await see(left.getByRole("button", { name: "Zoom pane" }));
    const before = await parts();
    for (const part of ["결제 중복 막기", "shop", "Switch to", "Split right", "Split down", "Zoom pane", "Close pane"]) ok(before.some((one) => one.startsWith(part)), `${part}: ${before.join(", ")}`);
    equal(await marked(), 1);
    // the sign has a place of its own, and not one of the letters around it, which may come late and be higher
    deepEqual(await left.getByRole("img", { name: "Question" }).evaluate((sign) => { const { width, height } = sign.getBoundingClientRect(); return [width, height]; }), [14, 14]);
    // one whose tab has its place from somebody else is not split or zoomed
    const own = pc.entities.get("tab:pay-tab") as Tab;
    // a zoomed split tab keeps its head so unzoom stays reachable
    pc.put({ ...own, alone: "export" });
    await gone(left);
    await see(right.getByRole("button", { name: "Unzoom pane" }));
    pc.put(own);
    await see(left);
    pc.put({ ...own, fixed: true });
    await until(async () => (await parts()).length === before.length - 3);
    for (const part of ["결제 중복 막기", "shop", "Switch to", "Close pane"]) ok((await parts()).some((one) => one.startsWith(part)), part);
    pc.put(own);
    await until(async () => (await parts()).join() === before.join());
    // its button has the menu of a right click, with what is looked for there and what comes from elsewhere
    await left.locator(".pane-canvas").click();
    const its = left.getByRole("button", { name: /^Pane actions/ }).and(page.locator("[data-asks]")), items = page.getByRole("menuitem");
    await its.click();
    await see(items.filter({ hasText: "Rename pane" }));
    deepEqual(await items.locator("span").allInnerTexts(), ["Find in terminal", "Rename pane", "Split right", "Split down", "Bring pane here…", "Zoom pane", "Close pane"]);
    // the name is written where it stands
    await items.filter({ hasText: "Rename pane" }).click();
    const name = left.locator("header").getByRole("textbox", { name: "Rename pane" });
    await see(name);
    await until(() => name.evaluate((field) => field === document.activeElement));
    await page.keyboard.press("Escape");
    await gone(name);
    await right.getByRole("button", { name: "Close pane" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
    await gone(right);
    ok(page.url().includes("/pane/pay"), page.url());
    await gone(left.locator("header"));
    equal(await marked(), 0);
    await until(() => left.evaluate((pane) => pane.contains(document.activeElement) && document.activeElement!.matches("textarea, input, [contenteditable]")));
    // closing the lone pane closes its tab
    await left.locator(".pane-canvas").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close pane" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
    await until(() => pc.layouts.at(-1)?.do === "close_tab");
    deepEqual(pc.layouts.at(-1), { do: "close_tab", tab: "pay-tab" });
  } },

  "a message that is begun gets nothing of what is typed once the terminal covers it": { size: { width: 1024, height: 768 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    pc.terminal("pay").print("$ pay");
    await open("/pane/pay/chat");
    const pane = page.getByRole("region", { name: "결제 중복 막기", exact: true }), box = pane.getByRole("combobox");
    await box.tap();
    await page.keyboard.type("half");
    await pane.getByRole("link", { name: "Switch to the terminal" }).tap();
    await see(pane.locator("section.terminal"));
    await page.keyboard.type("hello");
    await pane.getByRole("link", { name: "Switch to the chat" }).tap();
    await see(box);
    equal(await box.inputValue(), "half");
  } },

  "a phone has no head over one pane, also held on its side": { size: { width: 844, height: 390 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.terminal("pay").print("$ pay");
    await open(TERMINAL);
    const pane = page.getByRole("region", { name: "결제 중복 막기", exact: true });
    await see(pane.locator("section.terminal"));
    await see(page.getByRole("link", { name: "Switch to the chat", exact: true }));
    equal(await pane.locator("header").count(), 0);
  } },

  "a pane that comes or goes moves the others, tells each terminal one size, and holds up nobody who types": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const retry = pc.entities.get("pane:retry")!;
    /** The panes on the left, one under another. A PC tells of a new pane and its tab at once. */
    const show = (first: Shape): void => pc.put(retry, { kind: "workspace", id: "checkout", name: "checkout-api", panes: [...panesIn(first), "export"], tabs: ["pay-tab"] },
      { kind: "tab", id: "pay-tab", name: "All", shape: { split: "right", share: 0.5, first, second: { pane: "export" } }, alone: null });
    show({ pane: "pay" });
    pc.gone("question:q1", "tab:export-tab", "tab:retry-tab", "pane:retry");
    pc.onChange = ({ do: what }) => {
      if (what === "split") { show({ split: "down", share: 0.5, first: { pane: "pay" }, second: { pane: "retry" } }); return "retry"; }
      if (what === "close") { show({ pane: "pay" }); pc.gone("pane:retry"); }
      return null;
    };
    const [pay, side, below] = ["pay", "export", "retry"].map((pane) => { const terminal = pc.terminal(pane); terminal.print(`$ ${pane}`); return terminal; }) as [ScriptedTerminal, ScriptedTerminal, ScriptedTerminal];
    const card = (name: string) => page.getByRole("region", { name, exact: true }).locator("> div"), left = card("결제 중복 막기"), added = card("재시도 테스트");
    const moves = (): Promise<number> => left.evaluate((card) => card.getAnimations().length);
    await open(TERMINAL);
    await until(() => [pay, side].every(({ sizes }) => sizes.length > 0));
    await Bun.sleep(300);
    const told = pay.sizes.length, beside = side.sizes.length;
    // it is caught on its way
    await page.evaluate(() => { const own = Reflect.get(Element.prototype, "animate") as (this: Element, ...given: Parameters<Element["animate"]>) => Animation; Element.prototype.animate = function (...given) { const move = own.apply(this, given); move.pause(); return move; }; });
    await left.getByRole("button", { name: "Split down" }).click();
    await see(added);
    await until(() => added.evaluate((card) => card.contains(document.activeElement)));
    await page.keyboard.type("early");
    await until(() => below.typed.includes("early"));
    equal(await moves(), 1);
    for (const card of [left, added]) await card.evaluate((card) => { for (const move of card.getAnimations()) move.play(); });
    await until(async () => await moves() === 0);
    await Bun.sleep(300);
    deepEqual([pay, side, below].map(({ sizes }) => sizes.length), [told + 1, beside, 1]);
    const [upper, lower] = [(await left.boundingBox())!, (await added.boundingBox())!];
    deepEqual([await left.getAttribute("style"), await added.getAttribute("style"), lower.x, lower.width], ["", "", upper.x, upper.width]);
    // whoever wants less movement has it where it belongs at once
    await page.emulateMedia({ reducedMotion: "reduce" });
    await added.getByRole("button", { name: "Close pane" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
    await gone(added);
    equal(await moves(), 0);
    await until(() => pay.sizes.length === told + 2);
    ok(!page.url().includes("/pane/retry"), page.url());
  } },

  "a chat stays in sight beside the pane one goes to, a drag is the last word on a split, and a close nobody can vouch for leads to nothing gone": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    const both = (share: number) => ({ kind: "tab" as const, id: "pay-tab", name: "Both", shape: { split: "right" as const, share, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      both(0.5));
    pc.onChange = (change) => { if (change.do === "share") pc.put(both(change.share)); return null; };
    pc.terminal("retry").print("$ retry");
    await open("/pane/pay/chat");
    const left = page.getByRole("region", { name: "결제 중복 막기", exact: true }), box = left.getByRole("combobox");
    await see(box);
    await page.getByRole("region", { name: "내보내기 버튼", exact: true }).click();
    await until(() => page.url().includes("/pane/export"));
    await see(box);
    // an arrow key is told once it rests, which a drag comes before
    const handle = page.getByRole("separator", { name: "Resize split" });
    const { x, y, width } = (await handle.boundingBox())!;
    await page.mouse.move(x + width / 2, y + 300);
    await handle.focus();
    // there and back: the pointer waits where the line is then, and nothing is to be measured in the quarter of a second it has
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await page.mouse.down();
    await page.mouse.move(x - 100, y + 300, { steps: 3 });
    // which goes on though somebody else opens a pane on one side of it
    const { kind, id, name, shape, alone } = both(0.5);
    pc.put({ kind: "pane", id: "fresh", title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }, { kind, id, name, shape: { ...shape, first: { split: "down", share: 0.5, first: shape.first, second: { pane: "fresh" } } }, alone });
    await see(page.getByRole("region", { name: "sh", exact: true }));
    await page.mouse.move(x - 200, y + 300, { steps: 3 });
    await page.mouse.up();
    await until(() => pc.layouts.length > 0);
    await Bun.sleep(400);
    equal(pc.layouts.length, 1);
    /** Where the PC was last told that the line is, of a hundred. */
    const told = (): number => { const last = pc.layouts.at(-1)!; return last.do === "share" ? Math.round(last.share * 100) : NaN; };
    ok(told() < 33, `${told()}`);
    // the PC has answered with the tab as it was, without that pane
    await until(async () => await handle.count() === 1);
    // who goes to another tab before the key has come to rest finds the line where the PC has it
    const strip = page.getByRole("navigation", { name: "checkout-api" }).getByRole("link");
    await handle.press("ArrowRight");
    await strip.nth(1).click();
    await gone(handle);
    await Bun.sleep(300);
    await strip.first().click();
    await see(handle);
    equal(await handle.getAttribute("aria-valuenow"), `${told()}`);
    // the answer to a close is lost: it may be closed, so that nobody is led back to it
    await open("/pane/retry/terminal");
    pc.loseNext = 1;
    await page.getByRole("button", { name: "Close tab" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Close" }).click();
    await see(page.getByRole("alert"));
    ok(/\/pane\/(pay|export)/.test(page.url()), page.url());
  } },

  "an agent that rests is closed at once, and is gone as soon as the PC has done it; one at work is asked about, and so is one whose PC says that something would be lost": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    const rests = (id: string, more: Partial<Pane>): void => { const { said: _, since: __, failed: ___, background: ____, ...pane } = pc.entities.get(`pane:${id}`) as Pane; pc.put({ ...pane, agent: { id: "claude", name: "Claude Code" }, ...more } as Pane); };
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { kind: "tab", id: "retry-tab", name: "Again", shape: { pane: "retry" }, alone: null });
    rests("export", { status: "idle" });
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    rests("pay", { status: "working" });
    // the PC does it, and tells of it only much later
    pc.onChange = () => null;
    await open("/pane/pay");
    const part = (name: string) => page.getByRole("region", { name, exact: true }), right = part("내보내기 버튼"), asked = page.getByRole("alertdialog");
    await see(right);
    await right.getByRole("button", { name: "Close pane" }).click();
    await gone(right);
    equal(await asked.count(), 0);
    deepEqual(pc.layouts, [{ do: "close", pane: "export", resting: true }]);
    await gone(page.locator("[data-tab='pay-tab']").getByText("1/2"));
    equal(await page.locator(".list a[href*='/pane/export']").count(), 0);
    await page.locator("[data-tab='pay-tab']").getByRole("button", { name: "Close tab" }).click();
    await see(asked.getByText("Its agent is working."));
    // it comes to rest while somebody reads: the question stays
    rests("pay", { status: "idle" });
    await Bun.sleep(300);
    await see(asked);
    await asked.getByRole("button", { name: "Cancel" }).click();
    await gone(asked);
    // the PC knows better: something it started goes on. Whoever sees that says it
    pc.cuts = "goes_on";
    await page.locator("[data-tab='pay-tab']").getByRole("button", { name: "Close tab" }).click();
    await see(asked.getByText("Something its agent started still runs"));
    await page.waitForURL("**/pane/pay");
    pc.cuts = null;
    await asked.getByRole("button", { name: "Close tab", exact: true }).click();
    await until(() => pc.layouts.length === 3);
    deepEqual(pc.layouts.slice(1), [{ do: "close_tab", tab: "pay-tab", resting: true }, { do: "close_tab", tab: "pay-tab" }]);
    // a PC that does not look itself is not relied on
    rests("retry", { status: "idle" });
    pc.put({ ...pc.entities.get("pc") as Pc, looks: undefined }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["retry", "export"], tabs: ["retry-tab", "more-tab"] }, { kind: "tab", id: "more-tab", name: "More", shape: { pane: "export" }, alone: null });
    await open("/pane/retry");
    await page.locator("[data-tab='retry-tab']").getByRole("button", { name: /^Close/ }).click();
    await see(asked.getByText("Nobody can say what its agent is doing now"));
    equal(pc.layouts.length, 3);
  } },

  "what somebody wrote and did not send is not closed with its pane unasked, nor with the tab": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { kind: "tab", id: "retry-tab", name: "Again", shape: { pane: "retry" }, alone: null });
    for (const id of ["pay", "export"]) { const { said: _, since: __, failed: ___, background: ____, ...pane } = pc.entities.get(`pane:${id}`) as Pane; pc.put({ ...pane, status: "idle", agent: { id: "claude", name: "Claude Code" } } as Pane); }
    pc.onChange = () => null;
    await page.addInitScript(sleepy);
    await open("/pane/pay");
    const part = page.getByRole("region", { name: "결제 중복 막기", exact: true }), box = part.getByRole("combobox"), asked = page.getByRole("alertdialog");
    await box.fill("not sent yet");
    await part.getByRole("button", { name: "Close pane" }).click();
    await see(asked.getByText("Something there is not sent yet"));
    await asked.getByRole("button", { name: "Cancel" }).click();
    await gone(asked);
    equal(await box.inputValue(), "not sent yet");
    // the same from another tab, where that box is not to be seen
    await page.locator("[data-tab='retry-tab']").getByRole("link").first().click();
    await page.waitForURL(/\/pane\/retry/);
    await page.locator("[data-tab='pay-tab']").getByRole("link").first().click({ button: "middle" });
    await see(asked.getByText("Something there is not sent yet"));
    await asked.getByRole("button", { name: "Cancel" }).click();
    await gone(asked);
    deepEqual(pc.layouts, []);
    await page.locator("[data-tab='pay-tab']").getByRole("link").first().click();
    await see(box);
    await box.fill("");
    // a file that is still read is not in the box yet
    await part.locator("input[type=file]").setInputFiles({ name: "asleep.txt", mimeType: "text/plain", buffer: Buffer.from("asleep") });
    await see(part.getByRole("button", { name: "Remove asleep.txt" }));
    await part.getByRole("button", { name: "Close pane" }).click();
    await see(asked.getByText("Something there is not sent yet"));
    await asked.getByRole("button", { name: "Cancel" }).click();
    await gone(asked);
    await part.getByRole("button", { name: "Remove asleep.txt" }).click();
    // nothing written, nothing asked
    await part.getByRole("button", { name: "Close pane" }).click();
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "close", pane: "pay", resting: true }]);
    equal(await asked.count(), 0);
  } },

  "two panes of a tab that are closed at once are two closes: one that the PC refuses is not ended with the other": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { kind: "tab", id: "retry-tab", name: "Again", shape: { pane: "retry" }, alone: null });
    for (const id of ["pay", "export"]) pc.change(id, { status: "idle", background: undefined });
    pc.onChange = () => null;
    pc.cuts = "goes_on";
    // it answers to neither before both are pressed
    const answers = pc.hold(/^\/v1\/layout$/);
    await open("/pane/pay");
    const part = (name: string) => page.getByRole("region", { name, exact: true });
    await see(part("내보내기 버튼"));
    await part("내보내기 버튼").getByRole("button", { name: "Close pane" }).click();
    await part("결제 중복 막기").getByRole("button", { name: "Close pane" }).click();
    answers();
    await until(() => pc.layouts.length === 2);
    deepEqual(pc.layouts, [{ do: "close", pane: "export", resting: true }, { do: "close", pane: "pay", resting: true }]);
    await see(page.getByText("Something its agent started still runs").first());
  } },

  "what is typed while a new tab or a split is made goes into that, and nowhere else": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    let made = 0;
    pc.onChange = () => {
      const id = `new${made += 1}`, home = pc.entities.get("workspace:checkout") as Workspace;
      pc.terminal(id).print("$ ");
      pc.put({ kind: "pane", id, title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }, { ...home, panes: [...home.panes, id], tabs: [...home.tabs, `${id}-tab`] }, { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null });
      return id;
    };
    const before = pc.terminal("pay"), at = (id: string): Promise<void> => until(() => page.url().endsWith(`/pane/${id}/terminal`));
    before.print("$ ");
    await open("/pane/pay/terminal");
    await until(() => page.evaluate("document.activeElement?.matches('.terminal textarea') === true"));
    pc.delayMs = 700;
    await page.getByRole("button", { name: "New tab" }).click();
    await page.keyboard.type("ls -lx");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("a \n");
    await page.keyboard.press("ArrowUp");
    await at("new1");
    await until(() => pc.terminal("new1").typed === "ls -la \r\x1b[A");
    // it goes on in the terminal itself
    await page.keyboard.type("more");
    await until(() => pc.terminal("new1").typed === "ls -la \r\x1b[Amore");
    equal(pc.layouts.length, 1);
    // from a menu, which gives the keyboard back to where it was: the one of a right click, by a click and by a key, and the one of a tab, asked for by the keys
    const split = page.getByRole("menuitem", { name: "Split right" }), tab = page.locator(".pane nav [data-on]");
    // one press is enough also before the part that has the menu is here: it is kept, and a second one would meet the menu that comes for the first
    const menu = async (): Promise<void> => { await page.locator(".pane-canvas").click({ button: "right" }); await see(split); };
    await menu();
    await split.click();
    await page.keyboard.type("pwd\n");
    await at("new2");
    await until(() => pc.terminal("new2").typed === "pwd\r");
    await menu();
    await split.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.type("who\n");
    await at("new3");
    await until(() => pc.terminal("new3").typed === "who\r");
    await tab.getByRole("link").press("Shift+F10");
    await split.click();
    await page.keyboard.type("id\n");
    await at("new4");
    await until(() => pc.terminal("new4").typed === "id\r");
    // a syllable that is still being written as the terminal comes, for as long as nobody pauses. WebKit has none for a script
    pc.delayMs = 100;
    const keys = page.context().browser()!.browserType().name() === "chromium" ? await page.context().newCDPSession(page) : null;
    await page.getByRole("button", { name: "New tab" }).click();
    await page.keyboard.type("a");
    for (const text of ["ㅎ", "한"]) await keys?.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
    await at("new5");
    await until(() => pc.terminal("new5").opened === 1);
    if (keys) { await Bun.sleep(300); equal(pc.terminal("new5").typed, ""); }
    await page.keyboard.insertText("한");
    await until(() => pc.terminal("new5").typed === "a한");
    pc.delayMs = 700;
    // whoever goes elsewhere meanwhile has let go of it
    await page.getByRole("button", { name: "New tab" }).click();
    await page.keyboard.type("rm");
    const search = page.getByRole("searchbox", { name: "Search" });
    await search.click();
    await until(() => search.evaluate((field) => field === document.activeElement));
    await page.keyboard.type("lo");
    await at("new6");
    await until(() => pc.terminal("new6").opened === 1);
    await page.keyboard.type("g");
    await Bun.sleep(400);
    equal(await search.inputValue(), "log");
    deepEqual([before, ...[1, 2, 3, 4, 5, 6].map((which) => pc.terminal(`new${which}`))].map(({ typed }) => typed), ["", "ls -la \r\x1b[Amore", "pwd\r", "who\r", "id\r", "a한", ""]);
  } },

  "two quick spaces that are typed ahead stay two on a Mac, which makes a full stop of them": quickSpaces(0, "ls  -l  x"),
  "on an iPad, which calls itself a Mac, two quick spaces that are typed ahead are the full stop one sees": quickSpaces(5, "ls. -l. x"),

  "what is typed ahead finds a pane that the PC told of before it answered, and the one of two that it was meant for": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const home = (): Workspace => pc.entities.get("workspace:checkout") as Workspace, typed = (id: string): string => pc.terminal(id).typed;
    const sh = (id: string): Pane => ({ kind: "pane", id, title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }), alone = (id: string): Tab => ({ kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null });
    const add = (id: string, ...tabs: Tab[]): void => { pc.terminal(id).print("$ "); pc.put(sh(id), ...tabs, { ...home(), panes: [...home().panes, id], tabs: [...new Set([...home().tabs, ...tabs.map((tab) => tab.id)])] }); };
    const at = (id: string): Promise<void> => until(() => page.url().endsWith(`/pane/${id}/terminal`)), has = (): Promise<boolean> => page.evaluate("document.activeElement?.matches('.terminal textarea') === true");
    add("one", alone("one"));
    add("two", alone("two"));
    await open("/pane/one/terminal");
    await until(has);
    // one press is enough also before the part that has the menu is here: it is kept, and a second one would meet the menu that comes for the first
    const split = page.getByRole("menuitem", { name: "Split right" }), choose = async (): Promise<void> => {
      await page.locator(".pane-canvas").first().click({ button: "right" });
      await split.click();
    };
    // the PC refuses: who has typed nothing goes on where they were
    const plus = page.getByRole("button", { name: "New tab" });
    pc.onChange = () => null;
    await choose();
    await until(() => pc.layouts.length === 1);
    await until(has);
    await page.keyboard.type("a");
    await until(() => typed("one") === "a");
    await plus.click();
    await until(() => pc.layouts.length === 2);
    await until(has);
    // a split is drawn beside the first one before its answer leads there; the keys go as the terminal would give them
    pc.onChange = async () => { add("half", { ...alone("one"), shape: { split: "right", share: 0.5, first: { pane: "one" }, second: { pane: "half" } } }); await Bun.sleep(600); return "half"; };
    await choose();
    await page.keyboard.type("ls");
    for (const key of ["Shift+Tab", "Control+C", "Alt+Backspace", "Control+Backspace", "Home", "Control+ArrowRight", "Alt+b"]) await page.keyboard.press(key);
    await see(page.locator("section.terminal").nth(1));
    await at("half");
    await until(() => typed("half") === "ls\x1b[Z\x03\x1b\x7f\x17\x1b[H\x1b[1;5C\x1bb");
    await page.keyboard.type("b");
    await until(() => typed("half").endsWith("b"));
    // one asked for at another tab first, whose answer comes in between
    const answers = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
    let asked = 0;
    pc.onChange = () => answers[asked++]!.promise;
    await plus.click();
    await until(() => asked === 1);
    await page.locator(".pane nav a[href*='/pane/two']").click();
    await until(() => page.url().includes("/pane/two"));
    await plus.click();
    await until(() => asked === 2);
    await page.keyboard.type("c");
    add("late", alone("late"));
    answers[0]!.resolve("late");
    await Bun.sleep(400);
    // Safari writes a syllable without a word that it does, and replaces it. It deletes in one before it tells of the key
    await page.keyboard.insertText("하");
    add("next", alone("next"));
    answers[1]!.resolve("next");
    await at("next");
    await until(() => pc.terminal("next").opened === 1);
    await Bun.sleep(200);
    equal(typed("next"), "");
    await page.evaluate(() => {
      const field = document.activeElement as HTMLTextAreaElement;
      for (const [syllable, inputType] of [["한", "insertText"], ["하", "deleteContentBackward"]] as const) {
        field.setRangeText(syllable, field.value.length - 1, field.value.length, "end");
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
      }
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", keyCode: 8, bubbles: true, cancelable: true } as KeyboardEventInit));
    });
    // whoever presses into the new terminal meanwhile has it there, and once
    await page.locator("section.terminal").click();
    await until(() => typed("next") === "c하");
    await page.keyboard.type("d");
    await until(() => typed("next") === "c하d");
    // one that ends before it has the keyboard takes along what was meant for it, and holds no key back
    pc.onChange = () => { add("brief", alone("brief")); return "brief"; };
    await plus.click();
    await page.keyboard.insertText("한");
    await at("brief");
    await until(() => pc.terminal("brief").opened === 1);
    pc.put(home());
    pc.gone("tab:brief-tab", "pane:brief");
    await until(() => !page.url().includes("/pane/brief"));
    await until(async () => await page.locator("body > textarea").count() === 0);
    deepEqual(["one", "two", "late", "next", "brief"].map(typed), ["a", "", "", "c하d", ""]);
  } },

  "what is typed ahead answers no question for a password, and nobody waits for a terminal that ended at once": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const home = pc.entities.get("workspace:checkout") as Workspace, has = (): Promise<boolean> => page.evaluate("document.activeElement?.matches('.terminal textarea') === true");
    await page.clock.install();
    await open("/pane/pay/terminal");
    await until(has);
    const plus = page.getByRole("button", { name: "New tab" }), before = pc.terminal("pay").typed;
    // the PC made one that it never tells of
    pc.onChange = () => "ended";
    await plus.click();
    await until(() => pc.layouts.length === 1);
    await page.keyboard.type("ls");
    // a PC that says nothing for eight seconds is asked anew, and the wait begins again
    await page.clock.fastForward(6_000);
    pc.change("retry", { title: "hey" });
    await see(page.getByText("hey").first());
    await page.clock.fastForward(5_000);
    await see(page.getByRole("alert").getByText("It started, but its terminal is not there. It may have ended at once."));
    equal(await page.locator("body > textarea").count(), 0);
    equal(pc.terminal("pay").typed, before);
    // a word may still be going on when the shell asks
    pc.terminal("asks").print("[sudo] password for one: ");
    pc.onChange = () => { pc.put({ kind: "pane", id: "asks", title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }, { kind: "tab", id: "asks-tab", name: null, shape: { pane: "asks" }, alone: null }, { ...home, panes: [...home.panes, "asks"], tabs: [...home.tabs, "asks-tab"] }); return "asks"; };
    await plus.click();
    await page.keyboard.insertText("한");
    await until(() => page.url().endsWith("/pane/asks/terminal"));
    await until(() => pc.terminal("asks").opened === 1);
    // the terminal may be drawn only later on a busy machine, and what waits then waits by this clock
    await until(async () => { await page.clock.runFor(500); return await page.getByText("Not typed: the terminal asks for a password").count() > 0; });
    equal(pc.terminal("asks").typed, "");
    equal(await page.locator("body > textarea").count(), 0);
  } },

  "where a terminal has a line of its own, what is typed ahead waits in that, mended": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    pc.gone("question:q1");
    const home = pc.entities.get("workspace:checkout") as Workspace, written = Promise.withResolvers<string>();
    pc.onChange = () => written.promise;
    await open("/pane/pay/terminal");
    await until(() => page.getByRole("textbox", { name: "Input line" }).evaluate((line) => line === document.activeElement));
    await page.getByRole("button", { name: "New tab" }).click();
    await until(() => pc.layouts.length === 1);
    await page.keyboard.type("ls -lx");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("a\nset ");
    pc.put({ kind: "pane", id: "lined", title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }, { kind: "tab", id: "lined-tab", name: null, shape: { pane: "lined" }, alone: null }, { ...home, panes: [...home.panes, "lined"], tabs: [...home.tabs, "lined-tab"] });
    written.resolve("lined");
    await until(() => page.evaluate("document.activeElement?.closest('.terminal') && document.activeElement.value === 'ls -la\\nset '"));
    equal(pc.terminal("lined").typed, "");
  } },

  "two fingers that draw the page larger and its zoom are taken for no keyboard while somebody types, and a window that is shorter for a moment leaves the terminal as large as it is": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), isUp = (): Promise<boolean> => page.evaluate(() => document.documentElement.hasAttribute("data-keyboard"));
    // two fingers narrow what is seen as much as they make it lower
    const shows = (height: number, scale: number): Promise<void> => page.evaluate(([height, scale]) => {
      for (const [name, value] of [["height", height], ["scale", scale], ["width", innerWidth / scale]] as const) Object.defineProperty(visualViewport, name, { configurable: true, get: () => value });
      visualViewport!.dispatchEvent(new Event("resize"));
    }, [height, scale] as const);
    terminal.print("$ ");
    await open(TERMINAL);
    await tap(canvas(page));
    await until(() => typing(page));
    await page.waitForTimeout(300);
    const sizes = [...terminal.sizes];
    // a real one is known, and goes
    await keyboard(page, true);
    ok(await isUp());
    await keyboard(page, false);
    ok(!await isUp());
    await shows(844 / 2, 2);
    ok(!await isUp(), "two fingers are taken for it");
    await shows(844, 1);
    // an iPad does so for a moment as a key of a keyboard of its own is pressed
    await shows(500, 1);
    await shows(844, 1);
    ok(!await isUp(), "a moment is still taken for it");
    await page.waitForTimeout(300);
    deepEqual(terminal.sizes, sizes);
    ok(await typing(page), "the keyboard went elsewhere");
    // the page drawn half as large again has as much less room both ways
    await page.evaluate(() => { for (const name of ["height", "scale", "width"]) delete (visualViewport as unknown as Record<string, unknown>)[name]; });
    await page.setViewportSize({ width: 260, height: 563 });
    await page.waitForTimeout(300);
    ok(!await isUp(), "a zoom is taken for it");
  } },

  "in half of the screen the terminal in the app of an Android phone is as large as that, also while its line has the focus and no keyboard is up (#6625)": { on: "chromium", device: ANDROID, size: { width: 412, height: 914 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // the only tab there, whose row goes while the window is so low
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay"], tabs: ["pay-tab"] });
    const said: number[] = [], terminal = pc.terminal("pay"), isUp = (): Promise<boolean> => page.evaluate(() => document.documentElement.hasAttribute("data-keyboard"));
    page.on("websocket", (socket) => { socket.on("framesent", ({ payload }) => { const rows = typeof payload === "string" && /^\{"type":"size","columns":\d+,"rows":(\d+)\}$/.exec(payload)?.[1]; if (rows) said.push(Number(rows)); }); });
    /** The app tells how much its keyboard takes, before and behind each change of its window (MainActivity.java). */
    const window = async (height: number, keyboard: number): Promise<void> => {
      const tells = (): Promise<void> => page.evaluate((keyboard) => { Object.assign(globalThis, { __ovisNativeIme: keyboard }); dispatchEvent(new CustomEvent("ovis-native-ime", { detail: keyboard })); }, keyboard);
      await tells();
      await page.setViewportSize({ width: 412, height });
      await tells();
      await page.waitForTimeout(300);
    };
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await window(914, 0);
    await tap(canvas(page));
    await until(() => typing(page));
    said.length = 0;
    await window(580, 334);
    deepEqual([await isUp(), said], [true, []], "over the keyboard");
    // Android's Back puts it away, and the line keeps the focus
    await window(914, 0);
    deepEqual([await isUp(), said], [false, []], "without it again");
    ok(await typing(page));
    await window(457, 0);
    equal(await isUp(), false, "half of the screen is taken for a keyboard");
    await until(() => said.length > 0);
    ok(said.at(-1)! < 25, `${said.at(-1)} rows in half of the screen`);
  } },

  "a terminal of a light theme is light to its edges, and dark once the theme is": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const grid = canvas(page);
    /** How light the picture is, from 0 to 255, at the left and the right edge of the terminal and in its empty middle. */
    const light = async (): Promise<number[]> => {
      const { x, y, width, height } = (await grid.boundingBox())!, picture = (await page.screenshot({ clip: { x, y, width, height } })).toString("base64");
      return page.evaluate(async (picture) => {
        const image = new Image();
        image.src = `data:image/png;base64,${picture}`;
        await image.decode();
        const { width, height } = image, drawn = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d")!;
        drawn.drawImage(image, 0, 0);
        return [2, width >> 1, width - 3].map((x) => { const [red, green, blue] = drawn.getImageData(x, height >> 1, 1, 1).data; return Math.round((red! * 2 + green! * 7 + blue!) / 10); });
      }, picture);
    };
    await chosen(page, { settings: { theme: "light" } });
    pc.terminal("pay").print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    equal(await page.evaluate("document.documentElement.dataset.theme"), "light");
    await until(async () => (await light()).every((one) => one > 200));
    await page.evaluate("document.documentElement.dataset.theme = 'dark'");
    await until(async () => (await light()).every((one) => one < 80));
  } },

  "on a phone the terminal that comes after a closed one calls no keyboard": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { defaultView: "terminal" } });
    pc.gone("question:q1");
    for (const pane of ["pay", "export", "retry"]) pc.terminal(pane).print(`$ ${pane}`);
    await open("/pane/export/terminal");
    await shows(page, "$ export");
    equal(await typing(page), false);
    // also one that has it for a moment calls the keyboard
    await page.evaluate("globalThis.called = []; addEventListener('focusin', ({ target }) => { if (target.matches('textarea, input')) called.push(target.className || target.tagName); }, true)");
    pc.ends("export");
    await until(() => !page.url().includes("/pane/export") && page.url().includes("/pane/"));
    // the next one stands, and has shown what it says
    await until(async () => /\$ (?:pay|retry)/.test(await face(page).textContent() ?? ""));
    await page.waitForTimeout(300);
    deepEqual(await page.evaluate("called"), []);
    equal(await page.evaluate("document.activeElement?.matches('textarea, input') ?? false"), false);
  } },

  "from a tab that is new, and from the one beside a closed one, a phone's own back leads to the list": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("export", { status: "working" });
    const row = listed(page, "내보내기 버튼"), back = async (): Promise<void> => {
      await page.goBack();
      await until(() => new URL(page.url()).pathname === "/");
    };
    pc.onChange = (change) => {
      if (change.do !== "new_tab") return null;
      pc.put({ kind: "pane", id: "fresh", title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false },
        { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry", "fresh"], tabs: ["pay-tab", "export-tab", "retry-tab", "fresh-tab"] },
        { kind: "tab", id: "fresh-tab", name: null, shape: { pane: "fresh" }, alone: null });
      return "fresh";
    };
    await open("/");
    await tap(row);
    await tap(page.getByRole("button", { name: "New tab" }));
    await until(() => page.url().endsWith("/pane/fresh/terminal"));
    await back();
    // from one that was chosen while something lay over the terminal
    await tap(row);
    await tap(page.getByRole("link", { name: "Tab 4", exact: true }));
    await until(() => page.url().includes("/pane/fresh"));
    await findIn(page, "harbour");
    await tap(page.getByRole("navigation", { name: "checkout-api" }).getByRole("link", { name: "내보내기 버튼" }));
    await until(() => page.url().includes("/pane/export"));
    await back();
    await tap(row);
    await tap(page.locator("[data-on] [aria-haspopup]"));
    await tap(page.getByRole("button", { name: "Close tab", exact: true }));
    await tap(page.getByRole("alertdialog").getByRole("button", { name: "Close" }));
    await until(() => page.url().includes("/pane/retry"));
    await back();
  } },

  "the last tab is asked for, also when the one before it is still being closed": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["one", "two"], tabs: ["one-tab", "two-tab"] },
      ...["one", "two"].flatMap((id) => [{ kind: "pane" as const, id, title: `sh ${id}`, folder: "/work", agent: null, status: "idle" as const, since: 1, failed: false }, { kind: "tab" as const, id: `${id}-tab`, name: id, shape: { pane: id }, alone: null }]));
    for (const id of ["one", "two"]) pc.terminal(id).print(`$ ${id}`);
    await open("/pane/one/terminal");
    const close = page.getByRole("button", { name: "Close tab" });
    await close.click();
    await until(() => page.url().includes("/pane/two"));
    await close.click();
    const asks = page.getByRole("alertdialog");
    await see(asks.getByText("checkout-api"));
    equal(pc.layouts.length, 1);
    // it is another question once an agent runs there
    pc.change("two", { agent: { id: "claude", name: "Claude" } });
    await Bun.sleep(300);
    await asks.getByRole("button", { name: "Close" }).click();
    await until(() => pc.layouts.length === 2);
  } },

  "on Android one Enter looks in a terminal for a Korean word whose last syllable is still open": { on: "chromium", device: ANDROID, async walk({ page, pcs, open }) {
    pcs.get("mini")!.terminal("flag").print(`the one\r\n${"line\r\n".repeat(60)}부산 항구\r\n${"line\r\n".repeat(60)}부산 항구\r\n$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "항구");
    const count = await findIn(page, "the one");
    await until(async () => await count() === "1/1");
    await page.getByRole("search").getByRole("searchbox").fill("");
    await asGboard(page, "항", "구");
    await until(async () => await count() === "2/2");
  } },

  "a text is found in the old lines, the newest first, and its mark lies on it": { async walk({ page, pcs, open }) {
    const wide = (word: string): string => `${"wide ".repeat(16)}${word} and on\r\n`;
    pcs.get("mini")!.terminal("flag").print(`${wide("Harbour")}${"old line\r\n".repeat(60)}${wide("harbour")}${"line\r\n".repeat(60)}the harbour\r\n$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "the harbour");
    const count = await findIn(page, "harbour");
    await until(async () => await count() === "3/3" && await marked(page, "harbour") === "harbour");
    // the keyboard stays, and its key goes on to older ones
    await page.keyboard.press("Enter");
    await until(async () => await count() === "2/3" && await marked(page, "harbour") === "harbour");
    await see(page.getByRole("button", { name: "To the newest" }));
    await tap(page.getByRole("button", { name: "Previous match" }));
    await until(async () => await count() === "1/3" && await marked(page, "harbour") === "Harbour");
    await tap(page.getByRole("button", { name: "Next match" }));
    await until(async () => await count() === "2/3" && await marked(page, "harbour") === "harbour");
    // new lines push it on, and the mark goes with it
    pcs.get("mini")!.terminal("flag").print(`${"more\r\n".repeat(20)}one more harbour\r\n`);
    await until(async () => await count() === "2/4" && await marked(page, "harbour") === "harbour");
    await page.goBack();
    await gone(page.getByRole("search"));
    equal(await page.locator(".pane-places").count(), 0);
    equal(pcs.get("mini")!.terminal("flag").typed, "");
    await see(face(page));
  } },

  ...Object.fromEntries((["a PC", "a phone"] as const).map((device) => [`on ${device} the old lines of a terminal stay when its size changes, and so does the line that is read`, { ...device === "a PC" && { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } }, async walk({ page, pcs, open }) {
    const terminal = pcs.get("mini")!.terminal("flag"), line = (n: number): string => `line ${n} of 150 ${"and so on ".repeat(4)}`, newest = page.getByRole("button", { name: "To the newest" });
    /** The screen alone, as its runtime paints it: the last lines in rows of that width, and a prompt. */
    const paint = (columns: number, rows: number): string => {
      const all = Array.from({ length: 150 }, (_, i) => line(i + 1).trimEnd()).flatMap((text) => text.match(new RegExp(`.{1,${columns}}`, "g"))!);
      return `\x18\x1b[!p\x1b[H\x1b[2J\x1b[H${[...all.slice(1 - rows), "$ "].join("\r\n")}`;
    };
    const turns = (columns: number, rows: number): void => terminal.turns({ columns, rows }, paint(columns, rows));
    // on a phone the first has room, as only there the rows scroll by themselves; one that has none has its lines folded for it
    const sizes = device === "a PC" ? [[90, 30], [45, 30], [30, 12], [120, 40], [60, 20]] as const : [[46, 34], [45, 30], [30, 12], [50, 35], [40, 20]] as const;
    terminal.grid = { columns: 40, rows: 20 };
    // as herdr-core tells who comes: each row by itself, also of a line that takes two
    terminal.print(`${Array.from({ length: 150 }, (_, i) => line(i + 1).trimEnd().match(/.{1,40}/g)!.map((row) => `${row}\r\n`).join("")).join("")}$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "line 150 of 150");
    /** The first line that shows from its beginning. */
    const first = (): Promise<number> => face(page).evaluate((face) => {
      const top = face.querySelector(".pane-terminal")!.getBoundingClientRect().top, rows = face.querySelector(".terminal-fold:not([hidden])") ?? face.querySelector(".ghostty-text")!;
      // what a graphics card draws has its letters on the page only once it is quiet, or somebody comes to it
      rows.dispatchEvent(new Event("focusin"));
      const texts = rows.ownerDocument.createTreeWalker(rows, 4), range = rows.ownerDocument.createRange();
      for (let text = texts.nextNode(); text; text = texts.nextNode()) {
        const at = /line (\d+) of/.exec(text.textContent!);
        range.selectNodeContents(text);
        if (at && range.getBoundingClientRect().top >= top - 4) return Number(at[1]);
      }
      return 0;
    });
    const up = async (rows: number): Promise<void> => {
      if (device === "a PC") {
        await canvas(page).hover();
        for (let i = 0; i < rows / 5; i++) await page.mouse.wheel(0, -100);
        return;
      }
      await face(page).locator(".ghostty-text").evaluate((box, rows) => { box.scrollTop -= rows * box.querySelector(".ghostty-row")!.getBoundingClientRect().height; }, rows);
    };
    /** That line once nothing glides any more. */
    const rests = async (): Promise<number> => { let at = -1, since = 0; await until(async () => { const now = await first(); if (now !== at) [at, since] = [now, Date.now()]; await Bun.sleep(50); return Date.now() - since > 400; }); return at; };
    // who follows the newest line goes on to
    turns(sizes[0][0], sizes[0][1]);
    await until(async () => await first() > 110);
    await gone(newest);
    // WebKit takes many turns at once as one
    let read = await rests();
    for (let tries = 0; read >= 105 && tries < 20; tries++) { await up(15); read = await rests(); }
    ok(read > 20 && read < 105, `it reads line ${read}`);
    await see(newest);
    // looked at once each frame is on the page; what a graphics card draws has its letters on the page only later
    await page.evaluate(() => {
      const seen = (globalThis as unknown as { bare: number }), there = new MessageChannel(), look = (): void => { requestAnimationFrame(look); there.port2.postMessage(0); };
      seen.bare = 0;
      there.port1.onmessage = () => { if (!document.querySelector('[data-renderer-kind="webgl2"]') && ![...document.querySelectorAll(".ghostty-text .ghostty-row, .terminal-fold > *")].some((row) => row.textContent!.trim() && row.checkVisibility({ visibilityProperty: true }))) seen.bare++; };
      look();
    });
    for (const [columns, rows] of sizes.slice(1)) {
      turns(columns, rows);
      await until(async () => Math.abs(await first() - read) <= 1);
      await Bun.sleep(150);
      ok(Math.abs(await first() - read) <= 1, `at ${columns} x ${rows} it shows line ${await first()} in place of ${read}`);
      ok(await newest.isVisible());
    }
    equal(await page.evaluate("globalThis.bare"), 0);
    // what is printed meanwhile takes nobody away, and all is there once and in its order
    terminal.print("line 151 of 150\r\n$ ");
    ok(Math.abs(await rests() - read) <= 1);
    // nor does a connection that was away for so long that all comes anew
    const { opened } = terminal;
    terminal.cut();
    await until(() => terminal.opened > opened);
    await Bun.sleep(300);
    await until(async () => Math.abs(await first() - read) <= 1);
    ok(await newest.isVisible());
    await until(async () => { await up(200); return await first() === 1; });
    await newest.click();
    await shows(page, "line 151 of 150");
    await gone(newest);
    equal(terminal.typed.replace(REPORTS, "").replaceAll(/\p{Cc}\[[IO]/gu, ""), "");
    // a runtime that sends the lines along has the word
    terminal.redraw();
    await shows(page, "line 150 of 150");
  } } satisfies Ways[string]])),

  "what was turned before one looks for a text moves the old lines no more once it is found": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const { now, draw } = await oldLines(page, pc), omo = { ...(pc.entities.get("pane:pay") as Pane).agent!, id: "omo", name: "OmO" }, asked: string[] = [];
    pc.change("pay", { agent: omo, status: "blocked" });
    pc.onFind = ({ text }) => { if (text === null) return { total: 0, at: null, behind: 0 }; now.behind = 90; draw(); return { total: 1, at: null, behind: 90 }; };
    await open(TERMINAL);
    await shows(page, "row 199");
    await page.keyboard.press("Control+Shift+F");
    const field = page.getByRole("search").getByRole("searchbox");
    await field.fill("row 100");
    const fetch = pc.fetch.bind(pc), step = Promise.withResolvers<void>(), away = Promise.withResolvers<void>();
    pc.fetch = async (request, path, query, behind) => {
      if (path.endsWith("/lines")) { step.resolve(); await away.promise; asked.push("lines"); }
      if (path.endsWith("/find")) asked.push("find");
      return fetch(request, path, query, behind);
    };
    // one turn is on its way, and one waits for its answer
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await step.promise;
    await page.mouse.wheel(0, -100);
    await field.press("Enter");
    await page.waitForTimeout(200);
    away.resolve();
    await until(() => asked.includes("find") && asked.includes("lines"));
    await page.waitForTimeout(400);
    deepEqual(asked, ["lines", "find"]);
    equal(now.behind, 90);
    // whoever turns on from there does so
    await canvas(page).hover();
    await page.mouse.wheel(0, 100);
    await until(() => now.behind < 90);
  } },

  "who turns the wheel up again before the PC has answered the button to the newest line keeps the button": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), newest = page.getByRole("button", { name: "To the newest" }), fetch = pc.fetch.bind(pc), asked = Promise.withResolvers<void>(), away = Promise.withResolvers<void>();
    const ups = (): number => (terminal.typed.match(/\p{Cc}\[<64;/gu) ?? []).length;
    terminal.print(`${MOUSE}$ `);
    // the PC has done it at once, and its answer takes long
    pc.fetch = async (request, path, query, behind) => { const answer = await fetch(request, path, query, behind); if (path.endsWith("/find")) { asked.resolve(); await away.promise; } return answer; };
    await open(TERMINAL);
    await shows(page, "$");
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await see(newest);
    await newest.click();
    await asked.promise;
    await gone(newest);
    const before = ups();
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await until(() => ups() > before);
    await see(newest);
    away.resolve();
    await page.waitForTimeout(500);
    equal(await newest.count(), 1);
    // and it leads back
    await newest.click();
    await gone(newest);
  } },

  "while OmO waits with a question that took the mouse, the wheel moves the old lines": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    const wheels = (terminal: ScriptedTerminal): number => (terminal.typed.match(/\p{Cc}\[<6[45];/gu) ?? []).length, newest = page.getByRole("button", { name: "To the newest" });
    const mini = pcs.get("mini")!, kept = mini.terminal("flag"), omo = { ...(pc.entities.get("pane:pay") as Pane).agent!, id: "omo", name: "OmO" };
    // its status comes later than its question
    mini.change("flag", { agent: omo, status: "working" });
    kept.print(`${Array.from({ length: 150 }, (_, i) => `line ${i + 1} of 150\r\n`).join("")}${MOUSE}$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "line 150 of 150");
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await see(newest);
    equal(wheels(kept), 0);
    // on a screen of its own it heeds the wheel
    kept.print("\x1b[?1049hits own screen");
    await shows(page, "its own screen");
    await until(async () => { await page.mouse.wheel(0, -100); return wheels(kept) > 0; });

    // where the runtime keeps them it is asked, a few rows for a step
    const { now, draw } = await oldLines(page, pc), asked = pc.terminal("pay");
    pc.change("pay", { agent: omo, status: "blocked" });
    await open(TERMINAL);
    await shows(page, "row 199");
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await until(() => now.behind > 0);
    await see(newest);
    equal(now.behind % 3, 0);
    equal(wheels(asked), 0);
    await page.mouse.wheel(0, 100);
    await until(() => now.behind === 0);
    await gone(newest);

    // who types while a step is still on its way is at the newest line in the end
    const fetch = pc.fetch.bind(pc), step = Promise.withResolvers<void>(), away = Promise.withResolvers<void>();
    pc.onFind = () => { now.behind = 0; draw(); return { total: 0, at: null, behind: 0 }; };
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/lines")) { step.resolve(); await away.promise; } return fetch(request, path, query, behind); };
    await page.mouse.wheel(0, -100);
    await step.promise;
    await page.mouse.wheel(0, -100);
    await canvas(page).click();
    await page.keyboard.type("y");
    away.resolve();
    await until(() => pc.finds.at(-1)?.text === null && now.behind === 0);
    await Bun.sleep(200);
    equal(now.behind, 0);
    await gone(newest);
    await shows(page, "row 199");

    // the button pressed twice on a slow line leads back once, and the next step goes up again
    pc.fetch = fetch;
    await page.mouse.wheel(0, -100);
    await see(newest);
    const goes = Promise.withResolvers<void>(), finds = Promise.withResolvers<void>(), asks = Promise.withResolvers<void>(), found = Promise.withResolvers<void>();
    pc.fetch = async (request, path, query, behind) => {
      if (path.endsWith("/lines")) { goes.resolve(); await asks.promise; }
      if (path.endsWith("/find")) { finds.resolve(); await found.promise; }
      return fetch(request, path, query, behind);
    };
    await page.mouse.wheel(0, -100);
    await goes.promise;
    await newest.click();
    asks.resolve();
    await finds.promise;
    await newest.click();
    found.resolve();
    await gone(newest);
    await shows(page, "row 199");

    // one that is never answered holds the wheel up for no longer than a moment
    const never = Promise.withResolvers<void>(), once = Promise.withResolvers<void>();
    let returns = 0, steps = 0;
    pc.fetch = async (request, path, query, behind) => {
      if (path.endsWith("/lines") && steps++ === 1) await once.promise;
      if (path.endsWith("/find") && returns++ === 0) await never.promise;
      return fetch(request, path, query, behind);
    };
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await until(() => now.behind > 0);
    await see(newest);
    await page.mouse.wheel(0, -100);
    await until(() => steps === 2);
    await newest.click();
    once.resolve();
    await until(() => returns === 1);
    const stood = now.behind;
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await until(() => now.behind > stood);
    never.resolve();
    now.behind = 0;
    draw();
    pc.fetch = fetch;
    await canvas(page).hover();
    await page.mouse.wheel(0, -100);
    await see(newest);
    await Bun.sleep(300);
    ok(now.behind > 0);
  } },

  "while OmO waits with a question that took the mouse, a finger moves the old lines": { async walk({ page, pc, pcs, open }) {
    const mini = pcs.get("mini")!, terminal = mini.terminal("flag");
    mini.change("flag", { agent: { ...(pc.entities.get("pane:pay") as Pane).agent!, id: "omo", name: "OmO" } });
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print(`${Array.from({ length: 150 }, (_, i) => `line ${i + 1} of 150\r\n`).join("")}${MOUSE}$ `);
    await open("/pc/mini/pane/flag/terminal");
    await shows(page, "line 150 of 150");
    const { x, y, width, height } = (await canvas(page).boundingBox())!, at = x + width / 2, from = y + height / 4;
    await fingers(page, Array.from({ length: 12 }, (_, i) => ({ 1: [at, from + 15 * i] })));
    await see(page.getByRole("button", { name: "To the newest" }));
    ok(!/\p{Cc}\[<6[45];/u.test(terminal.typed));
  } },

  "where herdr keeps the old lines it finds them, and shows them": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay");
    terminal.print(`${MOUSE}\x1b[2J\x1b[Hold harbour\x1b[4;5Hnew harbour\x1b[5;1H$ `);
    pc.onFind = ({ text, from }) => {
      if (text === null) return { total: 0, at: null, behind: 0 };
      if (from === null) return { total: 2, at: { number: 2, line: 103, index: 8, start: { row: 3, col: 8 }, end: { row: 3, col: 14 } }, behind: 0 };
      terminal.print("\x1b[2J\x1b[10;3Hfar harbour");
      return { total: 2, at: { number: 1, line: 29, index: 6, start: { row: 9, col: 6 }, end: { row: 9, col: 12 } }, behind: 80 };
    };
    await open(TERMINAL);
    await shows(page, "new harbour");
    // its key opens the same
    await canvas(page).click();
    await page.keyboard.press("Control+Shift+F");
    await see(page.getByRole("search"));
    // with nothing to look for there is no way on, and what empties the field leaves one in it
    const bar = page.getByRole("search"), field = bar.getByRole("searchbox"), on = bar.getByRole("button", { name: "Next match" });
    ok(await on.isDisabled());
    equal(await bar.getByRole("button", { name: "Clear search" }).count(), 0);
    await field.fill("zz");
    ok(!await on.isDisabled());
    await bar.getByRole("button", { name: "Clear search" }).click();
    equal(await field.inputValue(), "");
    ok(await field.evaluate((field) => field === document.activeElement));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("search"));
    const count = await findIn(page, "harbour");
    await until(async () => await count() === "2/2" && await marked(page, "harbour") === "harbour");
    equal(await page.locator(".pane-places i").count(), 2);
    await page.keyboard.press("Enter");
    await until(async () => await count() === "1/2" && await marked(page, "harbour") === "harbour");
    deepEqual(pc.finds, [null, { line: 103, index: 8 }].map((from) => ({ text: "harbour", to: "up", columns: terminal.grid.columns, from })));
    await page.getByRole("button", { name: "To the newest" }).click();
    await until(() => pc.finds.at(-1)!.text === null);
    // what was typed there is not for the program, and afterwards it is
    await page.keyboard.press("Escape");
    await gone(page.getByRole("search"));
    // the line it is asked for in goes out of the way of what is found under it
    terminal.print(`\x1b[2J\x1b[1;${terminal.grid.columns - 9}Hharbour`);
    pc.onFind = () => ({ total: 1, at: { number: 1, line: 0, index: 0, start: { row: 0, col: terminal.grid.columns - 10 }, end: { row: 0, col: terminal.grid.columns - 4 } }, behind: 0 });
    await findIn(page, "harbour");
    await until(async () => (await page.getByRole("search").boundingBox())!.y > 400 && await marked(page, "harbour") === "harbour");
    await page.keyboard.press("Escape");
    await page.keyboard.type("ok");
    await until(() => terminal.typed.replace(REPORTS, "") === "ok");
    // herdr goes a screen up with this key, and no word of how far
    const newest = page.getByRole("button", { name: "To the newest" });
    await gone(newest);
    await page.keyboard.press("PageUp");
    await see(newest);
    await newest.click();
    await gone(newest);
  } },

  "a finger quotes what it marked in a terminal in the message to its agent": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), { title } = pc.entities.get("pane:pay") as Pane, quote = page.getByRole("button", { name: "Quote in message" });
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print("see the harbour from here\r\n$ ");
    await open("/pane/pay");
    await box(page).fill("Why?");
    await open(TERMINAL);
    await shows(page, "harbour");
    await hold(page, "harbour");
    await tap(quote);
    await see(page.getByText("Added to the message draft"));
    await gone(quote);
    await open("/pane/pay");
    equal(await box(page).inputValue(), `Why?\n\n${title}:\n\`\`\`\nharbour\n\`\`\`\n`);
    equal(terminal.typed.replace(REPORTS, ""), "");
  } },
  "what a terminal shows is quoted behind no command, which would run it, and not where it is too much to send": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), side = (name: string): Locator => page.getByRole("link", { name, exact: true });
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print("see the harbour from here\r\n$ ");
    await open("/pane/pay");
    for (const [draft, why] of [["! ls", "Not quoted: the draft is a command"], ["a".repeat(19_990), "Too long to quote"]] as const) {
      await box(page).fill(draft);
      // so much at once comes as a file first
      if (draft.length > 1_000) await tap(page.getByRole("button", { name: /^Paste as text/ }));
      await until(async () => await box(page).inputValue() === draft);
      await tap(side("Terminal"));
      await shows(page, "harbour");
      await hold(page, "harbour");
      await tap(page.getByRole("button", { name: "Quote in message" }));
      await see(page.getByText(why));
      await tap(side("Chat"));
      equal(await box(page).inputValue(), draft);
    }
    equal(terminal.typed.replace(REPORTS, ""), "");
  } },
  "a mouse quotes what it marked in a terminal in the message to its agent, where somebody may write one": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), { title } = pc.entities.get("pane:pay") as Pane, quote = page.getByRole("button", { name: "Quote in message" });
    // herdr 1 is told of each move of the mouse, which takes the mark away
    terminal.print(`${MOUSE}\x1b[?1003hsee the harbour from here\r\n$ `);
    await open(TERMINAL);
    await shows(page, "harbour");
    const at = await drawnAt(page, "harbour"), beside = await drawnAt(page, "see");
    const marks = face(page).locator(".xterm-selection div");
    const mark = async (): Promise<void> => {
      await page.mouse.dblclick(...at);
      await see(quote);
      await page.mouse.move(600, 400, { steps: 5 });
      await gone(marks.first());
      await see(quote);
    };
    // whatever else somebody does there says that nobody wants it
    for (const act of [() => page.mouse.click(...beside), () => page.keyboard.press("Shift+Tab"), () => page.mouse.wheel(0, -200)]) {
      await mark();
      await act();
      await gone(quote);
    }
    // a copy of the mark takes it away as well
    await page.mouse.dblclick(...at);
    await see(quote);
    await page.keyboard.press("Control+c");
    await gone(quote);
    await mark();
    await quote.click();
    await open("/pane/pay");
    equal(await box(page).inputValue(), `${title}:\n\`\`\`\nharbour\n\`\`\`\n`);
    pc.watch = true;
    terminal.types = false;
    pc.cut();
    await open(TERMINAL);
    await shows(page, "harbour");
    await page.mouse.dblclick(...await drawnAt(page, "harbour"));
    await until(async () => await face(page).locator(".xterm-selection div").count() > 0);
    equal(await quote.count(), 0);
    equal(terminal.typed.replace(REPORTS, ""), "\x1b[Z");
  } },

  // each by itself, as a finger has to stay for each of the cells
  ...Object.fromEntries(([["among narrow letters", 0, 4, "결제중복을"], ["at the end of its row", 1, 5, "고친다"]] as const).map(([where, row, first, word]) => [`a finger that stays on either half of a Korean letter in a terminal marks its whole word ${where}, and that is what is copied`, { async walk({ page, pc, open }) {
    await page.addInitScript("globalThis.taken = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { taken.push(text); } } })");
    const terminal = pc.terminal("pay"), copy = page.getByRole("group", { name: "Select text" }).getByRole("button", { name: "Copy" });
    terminal.grid = { columns: 30, rows: 12 };
    terminal.print("see 결제중복을 now\r\n이제 고친다\r\n$ ");
    await open(TERMINAL);
    await shows(page, "고친다");
    const screen = (await face(page).locator(".xterm-screen").boundingBox())!, cell = screen.width / 30, line = screen.height / 12;
    // the cells of its first two letters and of its last one
    for (const at of [0, 1, 2, 3, word.length * 2 - 2, word.length * 2 - 1]) {
      const finger: At = [screen.x + (first + at + 0.5) * cell, screen.y + (row + 0.5) * line];
      // to let go of it copies it, and so does the button
      for (const copies of [() => fingers(page, [{ 1: finger }], 700), () => tap(copy)]) {
        await page.evaluate("taken.length = 0");
        await copies();
        await until(async () => await page.evaluate<number>("taken.length") > 0);
        deepEqual([at, await page.evaluate("taken")], [at, [word]]);
        await see(copy);
      }
      // the mark stays for whoever wants more of it, until a finger touches elsewhere
      await fingers(page, [{ 1: [screen.x + 20 * cell, screen.y + 9.5 * line] }]);
      await gone(copy);
    }
    equal(terminal.typed.replace(REPORTS, ""), "");
  } } satisfies Ways[string]])),

  "a finger that stays on a word marks it, and the whole text is there for the phone to mark": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print("first line\r\nsee the harbour from here\r\n$ ");
    await open(TERMINAL);
    await shows(page, "harbour");
    await hold(page, "harbour");
    const menu = page.getByRole("group", { name: "Select text" });
    await see(menu.getByRole("button", { name: "Copy" }));
    await see(menu.getByRole("button", { name: /Paste\s*Terminal/ }));
    // its end is held under the word, and goes as far as the finger does
    const end = canvas(page).locator("[data-mark=end]"), at = await middle(end), left = (await end.boundingBox())!.x;
    await fingers(page, [{ 1: at }, { 1: at }]);
    equal((await end.boundingBox())!.x, left);
    const from = await wordAt(page, "from"), here = await wordAt(page, "here"), by = here[0] - from[0];
    await fingers(page, [{ 1: at }, { 1: [at[0] + by, at[1]] }]);
    await until(async () => Math.abs((await end.boundingBox())!.x - left - by) < 1);
    await face(page).locator("textarea.xterm-helper-textarea").focus();
    await tap(menu.getByRole("button", { name: "Select text" }));
    const text = page.getByRole("dialog", { name: "Select text" });
    await page.keyboard.type("x");
    await see(text.getByText("first line\nsee the harbour from here\n$"));
    await see(text.getByRole("button", { name: "Copy all of it" }));
    await page.goBack();
    await gone(text);
    await see(face(page));
    // back closes what was opened last, and no more
    await findIn(page, "harbour");
    await hold(page, "harbour");
    await tap(menu.getByRole("button", { name: "Select text" }));
    await see(text);
    await page.goBack();
    await gone(text);
    await see(page.getByRole("search"));
    await page.goBack();
    await gone(page.getByRole("search"));
    await see(face(page));
    // another screen comes under the finger: it marks nothing there
    const word = await wordAt(page, "see"), held = fingers(page, [{ 1: word }, { 1: [word[0] + 80, word[1]] }], 1_000);
    await see(canvas(page).locator("[data-mark=end]"));
    terminal.grid = { columns: 50, rows: 20 };
    terminal.redraw();
    await gone(canvas(page).locator("[data-mark=end]"));
    await held;
    await gone(menu);
    equal(terminal.typed, "");
  } },

  "back to the list with something open over the terminal leaves none of it behind": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.terminal("pay").print("$ ");
    await open("/");
    await tap(listed(page, "결제 중복 막기"));
    await tap(page.getByRole("link", { name: "Terminal" }));
    await shows(page, "$");
    await findIn(page, "harbour");
    await tap(page.getByRole("link", { name: /^Back/ }));
    await until(() => new URL(page.url()).pathname === "/");
    // a phone's own back leads out from here
    await page.goBack();
    await until(() => page.url() === "about:blank");
  } },

  "a program that asks for what is on the clipboard gets nothing, and it is not looked at": { async walk({ page, pc, open }) {
    await page.addInitScript(`globalThis.looked = []; globalThis.taken = [];
      Object.defineProperty(navigator, "clipboard", { value: { readText: async () => { looked.push("text"); return "secret-1"; }, read: async () => { looked.push("all"); return [new ClipboardItem({ "text/plain": new Blob(["secret-1"], { type: "text/plain" }) })]; }, writeText: async (text) => { taken.push(text); } } });`);
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    // also with somebody there, whose press would let a page read it
    await tap(canvas(page));
    for (const of of ["c", "p", "", "s0"]) for (const end of ["\x07", "\x1b\\"]) terminal.print(`\x1b]52;${of};?${end}`);
    // what is copied after it is, so all of them were read
    terminal.print(`\x1b]52;c;${Buffer.from("copied after").toString("base64")}\x07the end`);
    await shows(page, "the end");
    await until(async () => (await page.evaluate<string[]>("taken")).length > 0);
    await page.waitForTimeout(300);
    deepEqual(await page.evaluate("({ looked, taken })"), { looked: [], taken: ["copied after"] });
    ok(!terminal.typed.includes("52;") && !terminal.typed.includes(Buffer.from("secret-1").toString("base64")) && !terminal.typed.includes("secret"), JSON.stringify(terminal.typed));
  } },

  "what a program copies is taken as it does so, and not once more with a screen that comes again": { async walk({ page, pc, open }) {
    await page.addInitScript("globalThis.taken = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { taken.push(text); } } })");
    const terminal = pc.terminal("pay"), copies = (text: string): void => terminal.print(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`), taken = (): Promise<string[]> => page.evaluate<string[]>("taken");
    copies("long ago");
    terminal.print("$ one ");
    await open(TERMINAL);
    await shows(page, "one");
    deepEqual(await taken(), []);
    copies("just now");
    await until(async () => (await taken()).length > 0);
    const before = terminal.opened;
    terminal.cut();
    await until(() => terminal.opened > before);
    terminal.redraw();
    terminal.print("two ");
    await shows(page, "two");
    copies("한글 at last");
    await until(async () => (await taken()).includes("한글 at last"));
    deepEqual(await taken(), ["just now", "한글 at last"]);
  } },

  "keys arrive in the order they were pressed, a press reaches a program that reads the mouse and no other, and none that opens a link": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), typed = (): string => terminal.typed.replace(HOVERS, "");
    terminal.print("$ here https://example.com/pull/7\r\n");
    await open(TERMINAL);
    await shows(page, "here");
    await until(() => terminal.sizes.length > 0);
    await page.evaluate(() => { Object.assign(window, { went: [], open: (url: string) => { (window as unknown as { went: string[] }).went.push(url); return window; } }); });
    const went = (): Promise<string[]> => page.evaluate(() => (window as unknown as { went: string[] }).went), sizes = [...terminal.sizes];
    await page.mouse.click(...await wordAt(page, "here"));
    // none waits for the one before it
    await Promise.all(["a", "ArrowLeft", "b", "ArrowUp", "Escape", "c"].map((key) => page.keyboard.press(key)));
    await until(() => typed().endsWith("c"));
    equal(typed(), "a\x1b[Db\x1b[A\x1bc");
    // an editor asks for its arrows in another way, and for the mouse
    terminal.typed = "";
    terminal.print("\x1b[?1h\x1b[?1000h\x1b[?1006hready");
    await shows(page, "ready");
    await page.keyboard.press("ArrowLeft");
    await until(() => typed() === "\x1bOD");
    await page.mouse.click(...await wordAt(page, "here"));
    await until(() => /^ESC OD ESC \[<0;\d+;\d+M ESC \[<0;\d+;\d+m$/u.test(typed().replaceAll("\x1b", " ESC ").trim()));
    terminal.typed = "";
    const link = await wordAt(page, "example.com");
    await page.mouse.move(...link);
    await see(page.locator(".xterm-cursor-pointer"));
    await page.mouse.click(...link);
    await until(async () => (await went()).length > 0);
    await page.keyboard.press("d");
    await until(() => typed().endsWith("d"));
    equal(typed(), "d");
    deepEqual(await went(), ["https://example.com/pull/7"]);
    // what is looked for there takes room from nobody
    await findIn(page, "here");
    await page.keyboard.press("Escape");
    deepEqual(terminal.sizes, sizes);
  } },

  "a password that is half typed is gone once nobody looks at the page, and was in no store of it": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), field = page.getByLabel("Password or PIN");
    terminal.print("$ sudo ls\r\n[sudo] password for one: ");
    await open(TERMINAL);
    await field.fill("tulip-in-may");
    const hides = (is: boolean): Promise<void> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${is} }); Object.defineProperty(document, "visibilityState", { configurable: true, value: "${is ? "hidden" : "visible"}" }); document.dispatchEvent(new Event("visibilitychange"))`);
    await hides(true);
    await hides(false);
    equal(await field.inputValue(), "");
    const kept = await page.evaluate<string>(`(async () => {
      const all = [JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.body.innerText];
      for (const { name } of await indexedDB.databases()) {
        const db = await new Promise((done, fail) => { const opened = indexedDB.open(name); opened.onsuccess = () => done(opened.result); opened.onerror = () => fail(opened.error); });
        for (const store of db.objectStoreNames) all.push(JSON.stringify(await new Promise((done, fail) => { const read = db.transaction(store).objectStore(store).getAll(); read.onsuccess = () => done(read.result); read.onerror = () => fail(read.error); })));
        db.close();
      }
      return all.join("\\n");
    })()`);
    ok(!kept.includes("tulip"), "the password was kept");
    equal(terminal.typed, "");
  } },

  "a password that is typed as its prompt comes and the line is lost stands on no screen and in no store, neither there nor once somebody has gone on, and goes in by itself nowhere": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const mine = pc.terminal("log"), theirs = pc.terminal("count"), goes = (pane: string): Promise<unknown> => page.evaluate((pane) => { history.pushState(null, "", `/pane/${pane}/terminal`); dispatchEvent(new PopStateEvent("popstate")); }, pane);
    mine.print("$ ");
    theirs.print("$ theirs");
    await open("/pane/log/terminal");
    await shows(page, "$");
    await canvas(page).click();
    await until(() => typing(page));
    // the prompt, the end of the line and the keys come as close together as they can
    mine.print("sudo ls\r\n[sudo] password for one: ");
    await shows(page, "[sudo] password for one:");
    pc.off = true;
    pc.cut();
    await page.keyboard.type("tulip-in-may");
    await Bun.sleep(500);
    ok(!(await standsIn(page)).includes("tulip"), "it stands somewhere while the line is gone");
    await goes("count");
    await until(() => page.url().includes("/pane/count"));
    await Bun.sleep(300);
    ok(!(await standsIn(page)).includes("tulip"), "it is kept once somebody has gone on");
    pc.off = false;
    await shows(page, "theirs");
    await goes("log");
    await shows(page, "[sudo]");
    await Bun.sleep(700);
    ok(!(await standsIn(page)).includes("tulip"), "it is there again");
    // nor does the field for a password bring it back
    ok(!(await page.locator("input[type=password]").evaluateAll((all) => all.map((field) => (field as HTMLInputElement).value).join())).includes("tulip"), "it stands in the field for a password again");
    deepEqual([mine.typed, theirs.typed], ["", ""]);
  } },

  "a key that is held goes with the next one alone, and one that is locked with each until it is let go of": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: [{ type: "modifier", modifier: "ctrl" }, { type: "key", key: "Escape" }, { type: "key", key: "ArrowLeft" }, { type: "key", key: "ArrowLeft", modifiers: { ctrl: false, alt: true, shift: false } }] } });
    const terminal = pc.terminal("pay"), bar = page.locator(".terminal"), ctrl = bar.getByRole("button", { name: /^Ctrl(, locked)?$/ }), left = bar.locator("[data-key^='key:\"ArrowLeft\"']");
    const types = async (what: () => Promise<unknown>, sequence: string): Promise<void> => { terminal.typed = ""; await what(); await until(() => terminal.typed.length >= sequence.length); equal(terminal.typed, sequence); }, pressed = (): Promise<string | null> => ctrl.getAttribute("aria-pressed");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(ctrl);
    equal(await pressed(), "true");
    await types(() => tap(left.first()), "\x1b[1;5D");
    equal(await pressed(), "false");
    await types(() => tap(left.first()), "\x1b[D");
    // a letter of the keyboard takes it too, and the next one is a letter
    await tap(canvas(page));
    await tap(ctrl);
    await types(() => page.keyboard.type("c"), "\x03");
    await types(() => page.keyboard.type("c"), "c");
    // tapped twice it is locked. A key somebody made has its own, whatever is held
    await tap(ctrl);
    await tap(ctrl);
    await see(bar.getByRole("button", { name: "Ctrl, locked" }));
    for (let i = 0; i < 2; i++) await types(() => tap(left.first()), "\x1b[1;5D");
    await types(() => tap(left.last()), "\x1b[1;3D");
    equal(await pressed(), "true");
    await tap(ctrl);
    equal(await pressed(), "false");
    await types(() => tap(left.first()), "\x1b[D");
  } },

  "a terminal that another app has taken says so and takes no keys, until somebody opens it here again": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), taken = page.getByText("Another app has this terminal open.");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await page.mouse.click(...await middle(canvas(page)));
    await page.keyboard.type("a");
    await until(() => terminal.typed === "a");
    const { opened } = terminal;
    terminal.lose();
    await see(taken);
    await page.keyboard.type("b");
    equal(terminal.opened, opened);
    await page.getByRole("button", { name: "Open here" }).click();
    await until(() => terminal.opened === opened + 1);
    await gone(taken);
    await page.mouse.click(...await middle(canvas(page)));
    await page.keyboard.type("c");
    await until(() => terminal.typed.endsWith("c"));
    equal(terminal.typed, "ac");
  } },

  "a key right behind a composed word goes in behind it, and as the key it is": { on: "chromium", size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page);
    const word = async (text: string): Promise<void> => { await keys.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }); await keys.send("Input.insertText", { text }); };
    terminal.print("\x1b[?2004h$ ");
    // Codex takes letters that come at once, and an Enter right behind them, for a paste: they go in brackets of their own, and so does its new line
    for (const [agent, name, said, line] of [["claude", "Claude Code", "해줘", "\x1b\r"], ["codex", "Codex", "\x1b[200~해줘\x1b[201~", "\x1b[200~\r\x1b[201~"]] as const) {
      pc.change("pay", { agent: { id: agent, name } });
      await open(TERMINAL);
      await shows(page, "$");
      await page.mouse.click(...await middle(canvas(page)));
      terminal.typed = "";
      for (const [text, key] of [["한", "Enter"], ["글", "Backspace"], ["말", "ArrowLeft"], ["끝", "Escape"]] as const) { await word(text); await page.keyboard.press(key); }
      await until(() => terminal.typed.endsWith("\x1b"));
      await page.keyboard.type("x");
      await until(() => terminal.typed.endsWith("x"));
      // syllables that follow each other within some milliseconds are a paste to Codex as well: that hangs on how fast this goes
      equal(terminal.typed.replaceAll("\x1b[200~", "").replaceAll("\x1b[201~", ""), "한\r글\x7f말\x1b[D끝\x1bx");
      terminal.typed = "";
      await word("해줘");
      await page.keyboard.press("Enter");
      await page.keyboard.type("x");
      await until(() => terminal.typed.endsWith("x"));
      await word("해줘");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("y");
      await until(() => terminal.typed.endsWith("y"));
      equal(terminal.typed, `${said}\rx${said}${line}y`);
    }
  } },

  "a tap on a phone is a press on the letter under it for a program that reads the mouse, and nothing for any other": { async walk({ page: first, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print("first line\r\nand hQre\r\n");
    await open(TERMINAL);
    // a phone has three points of its own for each of the page
    const context = await first.context().browser()!.newContext({ viewport: first.viewportSize()!, hasTouch: true, isMobile: true, deviceScaleFactor: 3, locale: "en-US" });
    try {
      const page = await context.newPage();
      await page.goto(first.url());
      await shows(page, "hQre");
      await page.touchscreen.tap(...await wordAt(page, "f"));
      // far from the letter: Chromium moves a tap close to the cursor to the field that stands there
      terminal.print(`${MOUSE}\x1b[15;30Hready`);
      await shows(page, "ready");
      equal(terminal.typed, "");
      await page.touchscreen.tap(...await wordAt(page, "Q"));
      await until(() => terminal.typed.endsWith("m"));
      equal(terminal.typed, "\x1b[<0;6;2M\x1b[<0;6;2m");
    } finally { await context.close(); }
  } },

  "a file goes into a terminal as one word whatever it is called, and one with a line break in its name not at all": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), picker = page.locator("section.terminal input[type=file]"), file = (name: string): { name: string; mimeType: string; buffer: Buffer } => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    // the line break would be an Enter behind a command that nobody typed
    await picker.setInputFiles(file("a\nrm -r b.txt"));
    await see(page.getByText("The file did not arrive"));
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, at) => at));
    await picker.setInputFiles({ ...file("it's $(here) & there.txt"), buffer: bytes });
    await until(() => terminal.typed !== "");
    ok(pc.uploaded.equals(bytes), "another file arrived");
    equal(terminal.typed, "'/shop/.ovis/it'\\''s $(here) & there.txt' ");
  } },

  "several lines that are pasted while a tab is made go nowhere, as each would run there unseen, and one line goes in": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => {
      const home = pc.entities.get("workspace:checkout") as Workspace;
      pc.terminal("new1").print("$ ");
      pc.put({ kind: "pane", id: "new1", title: "sh", folder: "/work", agent: null, status: "idle", since: 1, failed: false }, { ...home, panes: [...home.panes, "new1"], tabs: [...home.tabs, "new1-tab"] }, { kind: "tab", id: "new1-tab", name: null, shape: { pane: "new1" }, alone: null });
      return "new1";
    };
    pc.terminal("pay").print("$ ");
    await open(TERMINAL);
    await until(() => page.evaluate("document.activeElement?.matches('.terminal textarea') === true"));
    pc.delayMs = 1_500;
    await page.getByRole("button", { name: "New tab" }).click();
    // all pages share one clipboard: the browser's part is done here, which puts in what nobody has refused
    const pastes = (text: string): Promise<boolean> => page.evaluate((text) => {
      const field = document.activeElement!, clipboardData = new DataTransfer();
      if (!(field instanceof HTMLTextAreaElement) || field.closest(".terminal")) throw new Error("Nothing takes the keyboard for the new tab");
      clipboardData.setData("text/plain", text);
      return field.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })) && document.execCommand("insertText", false, text);
    }, text);
    equal(await pastes("rm -r build\nmake\n"), false);
    equal(await pastes("ls -l"), true);
    await until(() => page.url().endsWith("/pane/new1/terminal"));
    await until(() => pc.terminal("new1").typed !== "");
    await page.keyboard.type("a");
    await until(() => pc.terminal("new1").typed.endsWith("a"));
    deepEqual([pc.terminal("pay").typed, pc.terminal("new1").typed], ["", "ls -la"]);
  } },

  "a line that was typed and shown is kept under Sent before, one that the terminal hid is in no store, and Clear leaves none": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: [{ type: "panel", panel: "history" }] } });
    const terminal = pc.terminal("pay"), sent = page.getByRole("button", { name: "Sent before" }), stored = (): Promise<string> => page.evaluate(() => [localStorage, sessionStorage].map((store) => JSON.stringify(Object.entries(store))).join());
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    const line = async (words: string, echo: boolean): Promise<void> => {
      await page.keyboard.type(words);
      await until(() => terminal.typed.endsWith(words));
      if (echo) { terminal.print(words); await shows(page, words); }
      await page.keyboard.press("Enter");
      await until(() => terminal.typed.endsWith(`${words}\r`));
    };
    // it asks in words that nobody takes for a question for a password
    terminal.print("\r\nThe word of the day? ");
    await shows(page, "of the day?");
    await line("harbour-7", false);
    // and in words that everybody does
    terminal.print("\r\n[sudo] password for me: ");
    const hidden = page.getByLabel("Password or PIN");
    await hidden.fill("lantern-9");
    await hidden.press("Enter");
    await until(() => terminal.typed.endsWith("lantern-9\r"));
    terminal.print("\r\n$ ");
    await gone(hidden);
    await tap(canvas(page));
    await line("git status", true);
    await until(async () => (await stored()).includes("git status"));
    ok(!/harbour-7|lantern-9/.test(await stored()), "what the terminal hid is kept");
    terminal.print("\r\n$ ");
    await tap(sent);
    await see(page.getByRole("button", { name: "git status", exact: true }));
    equal(await page.getByText(/harbour-7|lantern-9/).count(), 0);
    terminal.typed = "";
    await tap(page.getByRole("button", { name: "git status", exact: true }));
    // it is there to be looked at first, and has run nothing
    const written = page.getByRole("textbox", { name: "Input line" });
    await until(async () => await written.inputValue() === "git status");
    equal(terminal.typed, "");
    await written.fill("");
    await tap(sent);
    await tap(page.getByRole("button", { name: "Clear", exact: true }));
    await until(async () => !(await stored()).includes("git status"));
  } },
  "with Ctrl held a Korean letter is its key, and a whole syllable is none": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), ctrl = page.getByRole("button", { name: "Ctrl", exact: true });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    await tap(ctrl);
    await page.keyboard.insertText("한");
    await see(page.getByText("switch to the English keyboard"));
    equal(terminal.typed, "");
    await page.keyboard.insertText("ㅊ");
    await until(() => terminal.typed === "\x03");
  } },

  "what is pasted is no key, also with Ctrl held": { on: "chromium", async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("$ ");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(TERMINAL);
    await shows(page, "$");
    await tap(canvas(page));
    await tap(page.getByRole("button", { name: "Ctrl", exact: true }));
    await page.evaluate(() => navigator.clipboard.writeText("c"));
    await page.keyboard.press("ControlOrMeta+v");
    await until(() => terminal.typed !== "");
    // all pages share the clipboard, and another one may have copied since
    notEqual(terminal.typed, "\x03");
  } },

  "a paste that the browser refuses says so, and where it will not ask again, that its settings allow it": { async walk({ page, pc, open }) {
    await page.addInitScript(`globalThis.state = "denied"; const refuses = async () => { throw new DOMException("no", "NotAllowedError"); };
      Object.defineProperty(navigator, "clipboard", { value: { read: refuses, readText: refuses } }); navigator.permissions.query = async () => ({ state });`);
    pc.terminal("pay").print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const paste = page.getByRole("button", { name: "Paste", exact: true });
    await tap(paste);
    await see(page.getByText("Not pasted: the browser blocks the clipboard here. Allow it in this site's settings."));
    await page.evaluate("state = 'prompt'");
    await tap(paste);
    await see(page.getByText("Not pasted: the browser did not allow it"));
    equal(pc.terminal("pay").typed, "");
  } },

  "where herdr itself copies no mark, to let go of one copies nothing, and it stays until Ctrl+C has": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.addInitScript("globalThis.taken = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { taken.push(text); } } })");
    pc.gone("question:q1");
    const desk = pc.entities.get("pc") as Pc, terminal = pc.terminal("pay"), quote = page.getByRole("button", { name: "Quote in message" }), marks = face(page).locator(".xterm-selection div"), taken = (): Promise<string[]> => page.evaluate<string[]>("taken");
    pc.put({ ...desk, only_marks: true });
    // herdr 1 is told of each move of the mouse, which takes a mark away elsewhere
    terminal.print(`${MOUSE}\x1b[?1003hdeploy the harbour\r\n$ `);
    await open(TERMINAL);
    await shows(page, "harbour");
    const [x, y] = await drawnAt(page, "deploy"), [end] = await drawnAt(page, "harbour");
    await page.mouse.move(x - 20, y);
    await page.mouse.down();
    await page.mouse.move(end, y, { steps: 5 });
    await page.mouse.up();
    await see(quote);
    await page.mouse.move(x, y + 100, { steps: 6 });
    await Bun.sleep(300);
    deepEqual(await taken(), []);
    equal(await page.getByText("Copied", { exact: true }).count(), 0);
    ok(await marks.count() > 0);
    await page.evaluate("addEventListener('copy', ({ clipboardData }) => { globalThis.byKey = clipboardData.getData('text/plain'); })");
    await page.keyboard.press("ControlOrMeta+C");
    await until(async () => await page.evaluate("globalThis.byKey !== undefined"));
    match(await page.evaluate<string>("byKey"), /^deploy the har/);
    ok(!terminal.typed.includes("\x03"));
    // and until the menu of the browser has, which presses no key: the next Ctrl+C is the program's
    await until(async () => await marks.count() === 0);
    await page.mouse.dblclick(end, y);
    await until(async () => await marks.count() > 0);
    await page.locator("textarea.xterm-helper-textarea").evaluate((field) => { field.dispatchEvent(new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true })); });
    await until(async () => await marks.count() === 0);
    await page.keyboard.press("Control+C");
    await until(() => terminal.typed.includes("\x03"));
    deepEqual(await taken(), []);
    // chosen anew in herdr it counts at once
    pc.put({ ...desk, only_marks: undefined });
    // the page has heard of it once it has of what came after
    pc.change("refund", { title: "Heard" });
    await see(listed(page, "Heard"));
    await page.mouse.dblclick(end, y);
    await until(async () => (await taken()).at(-1) === "harbour");
  } },

  "two presses copy a word, and on an empty place leave what was copied before": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.addInitScript("globalThis.taken = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { taken.push(text); } } })");
    await page.addInitScript("globalThis.copies = []; addEventListener('copy', ({ clipboardData, defaultPrevented }) => { copies.push([defaultPrevented, ...clipboardData.types]); })");
    const terminal = pc.terminal("pay");
    terminal.print(`${MOUSE}deploy done\r\n$ `);
    await open(TERMINAL);
    await shows(page, "deploy");
    const [x, y] = await wordAt(page, "deploy");
    await page.mouse.dblclick(x, y);
    await page.mouse.dblclick(x, y + 200);
    // and Ctrl+C on it ends no program; Chrome on a Mac copies with Cmd alone
    await page.keyboard.press("ControlOrMeta+C");
    await until(async () => await page.evaluate("copies.length") === 1);
    deepEqual(await page.evaluate("copies"), [[true]]);
    ok(!terminal.typed.includes("\x03"));
    await page.mouse.dblclick(...await wordAt(page, "done"));
    await until(async () => await page.evaluate("taken.at(-1)") === "done");
    deepEqual(await page.evaluate("taken"), ["deploy", "done"]);
  } },
  "what an agent said is copied in its own lines, and not in those the edge of the terminal made": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const { agent } = pc.entities.get("pane:pay") as Pane;
    await page.addInitScript(`globalThis.taken = []; Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (text) => { taken.push(text); }, write: async ([item]) => { taken.push(await (await item.getType("text/plain")).text()); },
    } });`);
    const said = "The refund is sent twice when the first answer is lost, so each one has a key now.", then = "Tests pass.";
    pc.another("pay", talk({ type: "user", text: "Why?" }, { type: "text", text: `${said}\n${then}` }));
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 44, rows: 20 };
    // herdr 1 is told of each move of the mouse, which takes the mark away
    terminal.print(`${MOUSE}\x1b[?1003h\u23fa The refund is sent twice when the first\r\n  answer is lost, so each one has a key now.\r\n  Tests pass.\r\n$ `);
    let ends: [At, At] | undefined;
    const take = async (): Promise<unknown> => {
      // what is marked by then is drawn in parts
      ends ??= [await drawnAt(page, "The"), await drawnAt(page, "pass.")];
      const [[x, y], to] = ends, before = await page.evaluate<number>("taken.length");
      await page.mouse.move(x - 8, y);
      await page.mouse.down();
      await page.mouse.move(...to, { steps: 5 });
      await page.mouse.up();
      await page.mouse.move(600, 400, { steps: 3 });
      await until(async () => await page.evaluate<number>("taken.length") > before);
      return page.evaluate("taken.at(-1)");
    };
    // also where it was let go of before anybody knew what was said
    await page.route("**/v1/panes/pay/chat*", async (route) => { await Bun.sleep(300); await route.continue(); });
    await page.addInitScript(`localStorage["ovis:terminal-display-mode"] = '"original"'`);
    await open(TERMINAL);
    await shows(page, "Tests");
    const first = String(await take());
    ok(first.startsWith(said + "\n  Tests"), first);
    await page.getByRole("button", { name: "Quote in message" }).click();
    await see(page.getByText("Added to the message draft"));
    await page.unroute("**/v1/panes/pay/chat*");
    equal(String(await take()), first);
    // a line of a shell ends where it ends
    pc.change("pay", { agent: null });
    await until(async () => String(await take()).split("\n").length === 3);
    // and so it was quoted
    pc.change("pay", { agent });
    await open("/pane/pay");
    ok((await box(page).inputValue()).includes(`\n${said}\n`), await box(page).inputValue());
  } },
  "two fingers make the letters no larger than they may be, and the program hears of one size alone for it, and of none where it was called off": { async walk({ page, pc, open }) {
    await page.addInitScript(() => { localStorage.setItem("ovis:terminal-display-mode", '"fit"'); });
    const terminal = pc.terminal("pay"), size = (): Promise<number | null> => page.evaluate(() => (JSON.parse(localStorage.getItem("ovis:terminal-font-size") ?? "null") as { value: number } | null)?.value ?? null);
    terminal.print("harbour\r\n$ ");
    await open(TERMINAL);
    await shows(page, "harbour");
    await tap(page.getByRole("button", { name: "More", exact: true }));
    const opened = terminal.sizes.length;
    await tap(page.getByRole("button", { name: /^Make the terminal/ }));
    await until(() => terminal.sizes.length > opened);
    await Bun.sleep(700);
    const [x, y] = await wordAt(page, "harbour"), before = terminal.sizes.length, first = await size();
    /** Two fingers so far apart, one step after the other; `ends`: as they are lifted, or as the phone takes them away for a call. */
    const pinch = (aparts: readonly number[], ends: "touchend" | "touchcancel"): Promise<void> => page.locator("body").evaluate(async (body, { x, y, aparts, ends }) => {
      const at = (identifier: number, clientX: number, target: Element): object => ({ identifier, target, clientX, clientY: y, pageX: clientX, pageY: y }), target = body.ownerDocument.elementFromPoint(x, y)!;
      const tells = (type: string, touches: object[], changed: object[]): boolean => target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches, targetTouches: touches, changedTouches: changed }));
      for (const [step, apart] of aparts.entries()) {
        const both = [at(1, x, target), at(2, x + apart, target)];
        tells(step === 0 ? "touchstart" : "touchmove", both, both);
        await new Promise((done) => setTimeout(done, 60));
      }
      const both = [at(1, x, target), at(2, x + aparts.at(-1)!, target)];
      tells(ends, [], both);
    }, { x: x - 10, y: y + 60, aparts, ends });
    await pinch([80, 110, 140], "touchcancel");
    await Bun.sleep(700);
    deepEqual([terminal.sizes.length - before, await size()], [0, first]);
    await pinch([80, 90, 100, 110], "touchend");
    await until(() => terminal.sizes.length > before);
    // a second one would come by now
    await Bun.sleep(700);
    equal(terminal.sizes.length - before, 1);
    ok(await size() !== first, "the letters are as they were");
    await pinch([40, 120, 240, 400, 500], "touchend");
    await until(() => terminal.sizes.length > before + 1);
    await Bun.sleep(700);
    deepEqual([terminal.sizes.length - before, await size(), terminal.typed], [2, 22, ""]);
  } },

  "the keys that turn a page read back in a terminal and as far forth again, and type nothing": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    // as herdr shows a shell: it keeps the old lines itself, and moves them by the wheel
    terminal.print(`${MOUSE}$ end`);
    await open(TERMINAL);
    await shows(page, "end");
    await canvas(page).click();
    await until(() => page.evaluate("document.activeElement?.matches('.terminal textarea') === true"));
    await Bun.sleep(300);
    terminal.typed = "";
    const steps = (): [up: number, down: number, else_: string] => [terminal.typed.match(/\p{Cc}\[<64;\d+;\d+M/gu)?.length ?? 0, terminal.typed.match(/\p{Cc}\[<65;\d+;\d+M/gu)?.length ?? 0, terminal.typed.replace(REPORTS, "")];
    await page.keyboard.press("Control+Shift+PageUp");
    await until(() => steps()[0] > 0);
    const page1 = await settled(() => steps()[0]);
    ok(page1 > 3, `a page is ${page1} steps of the wheel`);
    await page.keyboard.press("Control+Shift+PageUp");
    await until(() => steps()[0] === 2 * page1);
    for (let n = 0; n < 2; n++) await page.keyboard.press("Control+Shift+PageDown");
    await until(() => steps()[1] === 2 * page1);
    await page.keyboard.type("x");
    await until(() => terminal.typed.endsWith("x"));
    deepEqual(steps(), [2 * page1, 2 * page1, "x"]);
  } },

  "of two files put into a terminal of which the PC refuses one nothing is typed, which is said, and the next file goes in alone": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay"), picker = page.locator("section.terminal input[type=file]").first(), file = (name: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const fetch = pc.fetch.bind(pc);
    let refused = 0;
    pc.fetch = async (request, path, query, behind) => {
      if (!path.endsWith("/pieces") || !query.get("name")?.includes("second")) return fetch(request, path, query, behind);
      refused++;
      return Response.json({ error: { code: "bad_request", message: "no such file" } }, { status: 400 });
    };
    await picker.setInputFiles([file("first.txt"), file("second.txt")]);
    await see(page.getByText("The file did not arrive"));
    await Bun.sleep(300);
    ok(refused > 0, "the PC was asked for it by another way than the one that is refused here");
    deepEqual([pc.uploads.map(({ name }) => name), terminal.typed], [["first.txt"], ""]);
    await picker.setInputFiles([file("third.txt")]);
    const put = (): string => terminal.typed.replace("\x1b[200~", "").replace("\x1b[201~", "");
    await until(() => put() === "'/shop/.ovis/third.txt' ");
    // and nothing behind it
    await Bun.sleep(300);
    equal(put(), "'/shop/.ovis/third.txt' ");
  } },

  "several lines that a finger pastes are looked over in the line behind what stands there already, and nothing of either runs before Send": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line", keyBarItems: [{ type: "control", control: "paste" }] } });
    const shell = pc.terminal("log"), line = page.getByRole("textbox", { name: "Input line" });
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'echo one\\necho two' } })");
    shell.print("$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    await line.fill("cd shop; ");
    await tap(page.getByRole("button", { name: "Paste" }));
    await until(async () => (await line.inputValue()).includes("echo two"));
    await Bun.sleep(300);
    deepEqual([(await line.inputValue()).trimEnd(), shell.typed], ["cd shop; echo one\necho two", ""]);
    await tap(page.getByRole("button", { name: "Send", exact: true }));
    await until(async () => shell.typed.includes("echo two") && await line.inputValue() === "");
    await Bun.sleep(300);
    // each line once, in its order, with an Enter behind it
    deepEqual([shell.typed, await line.inputValue()], ["cd shop; echo one\recho two\r", ""]);
  } },

  "a text that is pasted into the open input line with the end of its last line is sent with one Enter, and not with two": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line", keyBarItems: [{ type: "control", control: "paste" }] } });
    const shell = pc.terminal("log"), line = page.getByRole("textbox", { name: "Input line" }), send = page.getByRole("button", { name: "Send", exact: true });
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'echo one\\necho two\\n' } })");
    shell.print("$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    // what is typed behind it shows that nothing more came
    const goes = async (sent: string): Promise<void> => {
      await tap(send);
      await until(async () => await line.inputValue() === "" && shell.typed.length >= sent.length);
      await line.fill("next");
      await tap(send);
      await until(() => shell.typed.endsWith("next\r"));
      equal(shell.typed, `${sent}next\r`);
      shell.typed = "";
    };
    await tap(page.getByRole("button", { name: "Paste" }));
    await until(async () => (await line.inputValue()).includes("echo two"));
    await goes("echo one\recho two\r");
    // the browser's own menu pastes it there as well
    await line.fill("sudo apt install jq\n");
    await goes("sudo apt install jq\r");
    // an empty line between two stays
    await line.fill("one\n\ntwo");
    await goes("one\r\rtwo\r");
    // a break alone is the Enter that an empty line sends
    await line.fill("\n");
    await goes("\r");
  } },

  "a line for an agent that ends in a line break is one paste without it, and one Enter behind that": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const agent = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" }), sent = "\x1b[200~look at it\rand mend it\x1b[201~\r";
    agent.print("\x1b[?2004h> ");
    await open(TERMINAL);
    await shows(page, ">");
    agent.typed = "";
    await line.fill("look at it\nand mend it\n");
    await tap(page.getByRole("button", { name: "Send", exact: true }));
    // its Enter goes a moment after the words, and a second one would come within the next
    await until(() => agent.typed.length >= sent.length);
    await Bun.sleep(1_000);
    equal(agent.typed, sent);
  } },

  "a quick reply that ends in a line break presses Enter once, and so does a line pasted while the input line is shut": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { quickReplies: ["apt install jq\n"], keyBarItems: [{ type: "panel", panel: "replies" }, { type: "control", control: "paste" }] } });
    const shell = pc.terminal("log"), bar = page.locator(".terminal").getByRole("group", { name: "Terminal keys", exact: true });
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: async () => 'echo one\\necho two\\n' } })");
    shell.print("$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    // an x behind each shows that nothing more came in between
    const once = async (sent: string): Promise<void> => {
      await until(() => shell.typed.length >= sent.length);
      await page.locator("textarea.xterm-helper-textarea").focus();
      await page.keyboard.type("x");
      await until(() => shell.typed.endsWith("x"));
      equal(shell.typed, `${sent}x`);
      shell.typed = "";
    };
    await tap(bar.getByRole("button", { name: "Quick replies", exact: true }));
    await tap(page.locator(".terminal").getByRole("group", { name: "Quick replies", exact: true }).getByRole("button", { name: /^apt install jq/ }));
    await once("apt install jq\r");
    await tap(bar.getByRole("button", { name: "Paste", exact: true }));
    await until(async () => (await page.getByRole("textbox", { name: "Input line" }).inputValue()).includes("echo two"));
    await tap(page.getByRole("button", { name: "Send", exact: true }));
    await once("echo one\recho two\r");
  } },

  "on a phone that lies on its side the arrow pad stands on the screen over the keys, and each of its keys is reached and typed": { size: { width: 480, height: 220 }, async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: [{ type: "panel", panel: "arrows" }, { type: "key", key: "Escape" }] } });
    const terminal = pc.terminal("pay"), bar = page.locator(".terminal").getByRole("group", { name: "Terminal keys", exact: true }), open_ = bar.getByRole("button", { name: "Arrow pad", exact: true }), pad = page.locator("[data-key^='pad:']");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(open_);
    await see(pad);
    const names = await pad.evaluateAll((all) => all.map((key) => (key as HTMLElement).dataset["key"]!));
    equal(names.length, 8);
    const typed: string[] = [];
    for (const name of names) {
      const key = page.locator(`[data-key="${name}"]`);
      await key.scrollIntoViewIfNeeded();
      const { x, y, width, height } = (await key.boundingBox())!;
      // all of it is on the screen, and nothing lies over it
      ok(x >= 0 && y >= 0 && x + width <= 480 && y + height <= 220, `${name} stands at ${x}, ${y}`);
      ok(await key.evaluate((key, [x, y]) => key.contains(document.elementFromPoint(x!, y!)), [x + width / 2, y + height / 2]), `something lies over ${name}`);
      terminal.typed = "";
      await key.tap();
      await until(() => terminal.typed !== "");
      typed.push(terminal.typed);
    }
    deepEqual(typed, ["\x7f", "\x1b[A", "\x15", "\x1b[D", "\r", "\x1b[C", "\x03", "\x1b[B"]);
  } },

  "a Korean syllable that is open in a terminal as a file is opened beside it is typed there once, and nowhere else": { on: "chromium", size: { width: 1400, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set("/home/me/shop/notes.txt", "what stands in the file\n");
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page);
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await canvas(page).click();
    await until(() => typing(page));
    await page.evaluate("addEventListener('compositionupdate', ({ data }) => { globalThis.composed = data; }, true)");
    await keys.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
    await until(() => page.evaluate("globalThis.composed === '한'"));
    equal(terminal.typed, "");
    await page.evaluate((path) => { history.pushState(null, "", path); dispatchEvent(new PopStateEvent("popstate")); }, `/pane/pay/file/${encodeURIComponent("/home/me/shop/notes.txt")}`);
    await see(page.getByText("what stands in the file"));
    await until(() => terminal.typed.includes("한"));
    // what is typed next stands right behind it: nothing of the syllable comes in between, nor was it lost
    await canvas(page).click();
    await until(() => typing(page));
    await page.keyboard.type("x");
    await until(() => terminal.typed.endsWith("x"));
    deepEqual([terminal.typed, pc.typed], ["한x", []]);
  } },

  "a password for a terminal that another app takes as it is typed stands on no screen and in no store, and is asked for again once it is opened here": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("log"), taken = page.getByText("Another app has this terminal open.");
    terminal.print("$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    await canvas(page).click();
    await until(() => typing(page));
    terminal.typed = "";
    for (const [order, who] of [["taken before the first key", "one"], ["taken behind the last one", "two"]] as const) {
      terminal.print(`sudo ls\r\n[sudo] password for ${who}: `);
      await shows(page, `password for ${who}:`);
      terminal.dead = true;
      if (order === "taken before the first key") { terminal.lose(); await see(taken); }
      await page.keyboard.type("tulip-in-may");
      await page.keyboard.press("Enter");
      if (order !== "taken before the first key") terminal.lose();
      await see(taken);
      await nowhereIn(page, `${order}: it stands somewhere`);
      // the line was dead: nothing of it has arrived
      deepEqual([order, terminal.typed, pc.typed], [order, "", []]);
      terminal.dead = false;
      await page.getByRole("button", { name: "Open here" }).click();
      await gone(taken);
      await shows(page, `password for ${who}:`);
      await Bun.sleep(700);
      // nobody has seen since what asks there now
      deepEqual([order, terminal.typed], [order, ""]);
      await nowhereIn(page, `${order}: it is there again`);
      // what was typed before it was known is asked about, in dots, and does not go by itself
      const drop = page.getByRole("button", { name: "Drop", exact: true });
      equal(await drop.count(), order === "taken behind the last one" ? 1 : 0);
      if (await drop.count() > 0) { await see(page.getByText(/^•+$/)); await drop.click(); await gone(drop); }
      equal(terminal.typed, "");
      await canvas(page).click();
      await until(() => typing(page));
      await page.keyboard.type("tulip-in-may");
      await page.keyboard.press("Enter");
      await until(() => terminal.typed === "tulip-in-may\r");
      await nowhereIn(page, `${order}: it stands somewhere once it went in`);
      terminal.print(`\r\ndone ${who}\r\n$ `);
      await shows(page, `done ${who}`);
      terminal.typed = "";
    }
  } },

  "a password is the first thing somebody types as they come back to a terminal they had left to others: it goes in once, with its size, and where the line is dead by then it is kept nowhere": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await chosen(page, { settings: { releasePaneAway: true } });
    const terminal = pc.terminal("log");
    terminal.print("$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    await canvas(page).click();
    await until(() => typing(page));
    await until(() => terminal.sizes.length > 0 && terminal.sizes.at(-1) !== "alone");
    const size = terminal.sizes.at(-1)!, left = async (): Promise<void> => { await Bun.sleep(5_000); await until(() => terminal.sizes.at(-1) === "alone"); };
    await left();
    // somebody else has begun something there meanwhile
    terminal.print("sudo ls\r\n[sudo] password for one: ");
    await shows(page, "password for one:");
    terminal.typed = "";
    await page.keyboard.type("tulip-in-may");
    await page.keyboard.press("Enter");
    await until(() => terminal.typed === "tulip-in-may\r" && terminal.sizes.at(-1) === size);
    await nowhereIn(page, "it stands somewhere once it went in");
    terminal.print("\r\ndone\r\n$ ");
    await left();
    equal(terminal.typed, "tulip-in-may\r");
    terminal.print("sudo ls\r\n[sudo] password for two: ");
    await shows(page, "password for two:");
    // the line is dead as they come back, and nobody can know
    terminal.typed = "";
    terminal.dead = true;
    await page.keyboard.type("tulip-in-may");
    await page.keyboard.press("Enter");
    await nowhereIn(page, "it stands somewhere on the dead line");
    pc.cut();
    await page.evaluate(() => { history.pushState(null, "", "/pane/count/terminal"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(() => page.url().includes("/pane/count"));
    await Bun.sleep(700);
    await nowhereIn(page, "it is kept once somebody has gone on");
    deepEqual([terminal.typed, pc.terminal("count").typed, pc.typed], ["", "", []]);
    // the line is well again as they come back in the same page, and still nothing of it goes in
    terminal.dead = false;
    const { opened } = terminal;
    await page.evaluate(() => { history.pushState(null, "", "/pane/log/terminal"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(() => page.url().includes("/pane/log") && terminal.opened > opened);
    await shows(page, "password for two:");
    await Bun.sleep(1_000);
    equal(terminal.typed, "");
    await nowhereIn(page, "it is there again on the line that is well");
  } },

  "Send with a word still composed in the input line presses no Enter without it, neither on a line that is well nor on one that is lost, and the words go once": { on: "chromium", async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const shell = pc.terminal("log"), line = page.getByRole("textbox", { name: "Input line" }), send = page.getByRole("button", { name: "Send", exact: true }), keys = await page.context().newCDPSession(page);
    const composes = async (): Promise<void> => {
      await line.fill("");
      await tap(line);
      await page.keyboard.type("rm ");
      await keys.send("Input.imeSetComposition", { text: "옛", selectionStart: 1, selectionEnd: 1 });
      await until(async () => await line.inputValue() === "rm 옛");
      // it is open as Send is pressed, and what ends it comes behind that press
      await line.evaluate((line) => {
        const all: string[] = (globalThis as unknown as { order: string[] }).order = [];
        line.addEventListener("compositionend", () => all.push("ends"), { once: true });
        document.addEventListener("click", () => all.push("pressed"), { capture: true, once: true });
      });
    };
    const order = (): Promise<string[]> => page.evaluate(() => (globalThis as unknown as { order: string[] }).order);
    shell.print("$ ");
    await open("/pane/log/terminal");
    await shows(page, "$");
    await composes();
    await tap(send);
    await until(() => shell.typed.includes("\r"));
    await Bun.sleep(400);
    deepEqual([shell.typed, await line.inputValue(), await order()], ["rm 옛\r", "", ["pressed", "ends"]]);
    // the line goes while the word is open
    shell.typed = "";
    await composes();
    pc.off = true;
    pc.cut();
    await see(page.getByText(/Connection lost|Connecting|No connection/).first());
    await tap(send);
    // it is seen whole while it waits
    await see(page.getByText("rm 옛⏎"));
    deepEqual(await order(), ["pressed", "ends"]);
    equal(shell.typed, "");
    pc.off = false;
    // the words go by themselves, and what would run them is left to the person
    const goes = page.getByRole("button", { name: "Type it now" });
    await see(goes);
    await Bun.sleep(700);
    equal(shell.typed, "rm 옛");
    await tap(goes);
    await until(() => shell.typed.includes("\r"));
    await Bun.sleep(400);
    deepEqual([shell.typed, await line.inputValue()], ["rm 옛\r", ""]);
  } },

  "a file that comes while the line of its terminal is lost goes into a shell once as that is back, and to an agent that may be asking only when somebody says so": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    // it waits for an answer, and nobody can say to what
    pc.gone("question:q1");
    const goes = page.getByRole("button", { name: "Type it now" }), path = "'/shop/.ovis/late.txt' ";
    for (const [n, pane] of ["log", "pay"].entries()) {
      const terminal = pc.terminal(pane), arrives = Promise.withResolvers<boolean>(), sent = Promise.withResolvers<void>();
      terminal.print("$ ");
      await open(`/pane/${pane}/terminal`);
      await shows(page, "$");
      pc.takes = () => { sent.resolve(); return arrives.promise; };
      await page.locator("section.terminal input[type=file]").first().setInputFiles({ name: "late.txt", mimeType: "text/plain", buffer: Buffer.from("late") });
      await sent.promise;
      const carries = page.getByText(/^Uploading…/);
      await see(carries);
      // the line is cut, and says nothing when it is taken up again: what goes into it arrives nowhere
      const { opened } = terminal;
      terminal.dead = true;
      terminal.cut();
      await until(() => terminal.opened > opened);
      // the file is not there yet, and nothing is said to be
      equal(terminal.typed, "");
      equal(await goes.count(), 0);
      arrives.resolve(true);
      // the page has heard that it is there, while its line is still lost
      await gone(carries);
      equal(pc.uploads.length, n + 1);
      equal(terminal.typed, "");
      terminal.dead = false;
      terminal.cut();
      if (pane === "pay") {
        await see(goes);
        await see(page.getByText(path.trim()).first());
        await Bun.sleep(700);
        equal(terminal.typed, "");
        await goes.click();
      }
      await until(() => terminal.typed.length > 0);
      await gone(goes);
      await Bun.sleep(700);
      deepEqual([pane, terminal.typed], [pane, path]);
    }
  } },



  "a file that arrives once somebody is at another terminal goes into none there": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const mine = pc.terminal("pay"), theirs = pc.terminal("count"), arrives = Promise.withResolvers<boolean>(), sent = Promise.withResolvers<void>();
    mine.print("$ mine");
    theirs.print("$ theirs");
    await open(TERMINAL);
    await shows(page, "mine");
    pc.takes = () => { sent.resolve(); return arrives.promise; };
    await page.locator("section.terminal input[type=file]").first().setInputFiles({ name: "late.txt", mimeType: "text/plain", buffer: Buffer.from("late") });
    await sent.promise;
    await page.evaluate(() => { history.pushState(null, "", "/pane/count/terminal"); dispatchEvent(new PopStateEvent("popstate")); });
    await gone(page.locator("section.terminal").getByText("mine"));
    await shows(page, "theirs");
    arrives.resolve(true);
    await until(() => pc.uploads.length === 1);
    await Bun.sleep(700);
    deepEqual([mine.typed, theirs.typed], ["", ""]);
  } },

  "a mouse that is drawn over a program which reads it marks and copies what stands there, and the program hears of no press": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await page.addInitScript("globalThis.taken = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { taken.push(text); } } })");
    const terminal = pc.terminal("pay");
    // presses and what is moved while one is held, as herdr and vim ask for them
    terminal.print(`${MOUSE}\x1b[?1002hdeploy done now\r\n$ `);
    await open(TERMINAL);
    await shows(page, "deploy");
    const [x1, y] = await wordAt(page, "deploy"), [x2] = await wordAt(page, "now");
    terminal.typed = "";
    await page.mouse.move(x1, y);
    await page.mouse.down();
    for (const part of [0.3, 0.6, 0.9, 1]) await page.mouse.move(x1 + (x2 - x1) * part, y);
    await page.mouse.up();
    await until(async () => await page.evaluate("taken.length") === 1);
    ok(/ done n/.test(await page.evaluate<string>("taken[0]")), await page.evaluate<string>("taken[0]"));
    await Bun.sleep(300);
    equal(terminal.typed, "");
    // a press takes the mark away first, and the next one, let go where it was pressed, is the program's
    const marks = face(page).locator(".xterm-selection div");
    await until(async () => await marks.count() > 0);
    await page.mouse.click(x2 + 200, y + 200);
    await until(async () => await marks.count() === 0);
    await Bun.sleep(300);
    equal(terminal.typed, "");
    // somewhere else: two at one place are a press of their own
    await page.mouse.click(x2 + 320, y + 120);
    await until(() => terminal.typed.endsWith("m"));
    equal(terminal.typed.match(REPORTS)?.length, 2);
  } },

  "to show the keyboard and to hide it types nothing, also where a program asked to hear of the focus, and changes no size": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("\x1b[?1004h$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const sizes = terminal.sizes.length;
    for (let n = 0; n < 2; n++) {
      await tap(page.getByRole("button", { name: "Show keyboard" }));
      await until(() => typing(page));
      await keyboard(page, true);
      await tap(page.getByRole("button", { name: "Hide keyboard" }));
      await keyboard(page, false);
      await see(page.getByRole("button", { name: "Show keyboard" }));
    }
    await Bun.sleep(300);
    deepEqual([terminal.typed, terminal.sizes.length], ["", sizes]);
  } },

  "the short cut to write puts the keyboard into the line of a terminal, and sends nothing": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await canvas(page).click();
    await until(() => line.evaluate((field) => field !== document.activeElement));
    await page.keyboard.press("Control+Shift+E");
    await until(() => line.evaluate((field) => field === document.activeElement));
    await page.keyboard.type("one");
    await until(async () => await line.inputValue() === "one");
    await Bun.sleep(300);
    equal(terminal.typed, "");
  } },

  "what is composed on a device that may only watch goes nowhere, and not with the first key once it may type": { on: "chromium", async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page);
    terminal.types = false;
    terminal.print("$ ");
    await open(TERMINAL);
    await see(page.getByText("This device can only watch."));
    await page.locator("textarea.xterm-helper-textarea").focus();
    for (const text of ["ㅎ", "하", "한"]) await keys.send("Input.imeSetComposition", { text, selectionStart: 1, selectionEnd: 1 });
    await keys.send("Input.insertText", { text: "한" });
    await Bun.sleep(300);
    terminal.types = true;
    pc.cut();
    await gone(page.getByText("This device can only watch."));
    await tap(canvas(page));
    await page.keyboard.type("ls");
    await until(() => terminal.typed.endsWith("ls"));
    deepEqual([terminal.typed, terminal.refused], ["ls", 0]);
  } },

  "a finger that goes along the keys moves their row and presses none, and the two at its ends stay": { on: "chromium", size: { width: 320, height: 640 }, async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: ["Escape", "Tab", "ctrl-c", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].map((key): object => ({ type: "key", key })).concat({ type: "control", control: "send" }) } });
    const terminal = pc.terminal("pay"), bar = page.getByRole("group", { name: "Terminal keys" }), touch = await page.context().newCDPSession(page);
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const first = bar.getByRole("button").first(), last = bar.getByRole("button").last(), ends = async (): Promise<unknown> => [await first.boundingBox(), await last.boundingBox()], before = await ends();
    const moved = (): Promise<number> => bar.locator("[data-key*='Tab']").evaluate((key) => key.parentElement!.scrollLeft);
    equal(await moved(), 0);
    const { x, y, width, height } = (await bar.boundingBox())!;
    const at = (part: number): { x: number; y: number }[] => [{ x: Math.round(x + width * (0.7 - 0.4 * part)), y: Math.round(y + height / 2) }];
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
    for (let step = 1; step <= 10; step++) { await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(step / 10) }); await Bun.sleep(16); }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until(async () => await moved() > 30);
    await Bun.sleep(300);
    deepEqual([await ends(), terminal.typed], [before, ""]);
  } },

  "a text on a key that somebody made is typed without an Enter where that was not asked for, and stands in the line where there is one": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { keyBarItems: [{ type: "text", text: "git st" }, { type: "text", text: "ls", enter: true }, { type: "control", control: "direct" }] } });
    const terminal = pc.terminal("pay"), bare = page.getByRole("button", { name: "Type git st", exact: true }), whole = page.locator("section.terminal [data-key*='ls']");
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await tap(bare);
    await until(() => terminal.typed === "git st");
    await tap(whole);
    await until(() => terminal.typed === "git stls\r");
    await tap(page.getByRole("button", { name: "Input line" }));
    const line = page.getByRole("textbox", { name: "Input line" });
    await see(line);
    await tap(bare);
    await until(async () => await line.inputValue() === "git st");
    await Bun.sleep(300);
    equal(terminal.typed, "git stls\r");
  } },

  "the finger that is left after two moves nothing, and a swipe turns as far however few steps the screen tells of": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), turns = (): number => terminal.typed.match(REPORTS)?.length ?? 0;
    terminal.print(`${MOUSE}$ `);
    await open(TERMINAL);
    await shows(page, "$");
    const [x, y] = await middle(canvas(page));
    await fingers(page, [...[80, 100, 120].map((apart) => ({ 1: [x - 60, y] as At, 2: [x - 60 + apart, y] as At })), ...Array.from({ length: 10 }, (_, step) => ({ 1: [x - 60, y + 20 * step] as At }))], 50);
    await Bun.sleep(500);
    equal(terminal.typed, "");
    /** So many steps, and still before it is lifted: nothing glides on. */
    const turned = async (steps: number): Promise<number> => {
      const before = turns(), at = (part: number): Record<number, At> => ({ 1: [x, y - 100 + 200 * part] });
      await fingers(page, [...Array.from({ length: steps + 1 }, (_, step) => at(step / steps)), at(1), at(1)], 80);
      await until(() => turns() > before);
      return await settled(turns) - before;
    };
    const few = await turned(2), many = await turned(20);
    ok(few > 1 && few === many, `${few} turns in two steps, and ${many} in twenty`);
  } },

  "a file goes into the line where the caret stands, and what was written round it stays": { async walk({ page, pc, open }) {
    await chosen(page, { settings: { terminalInputMode: "line" } });
    const terminal = pc.terminal("pay"), line = page.getByRole("textbox", { name: "Input line" });
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    await line.fill("cat | wc");
    await line.evaluate((field) => { field.focus(); (field as HTMLTextAreaElement).setSelectionRange(4, 4); });
    await page.locator("section.terminal input[type=file], input[type=file]").first().setInputFiles({ name: "late.txt", mimeType: "text/plain", buffer: Buffer.from("late") });
    await until(async () => (await line.inputValue()).includes("late.txt"));
    match(await line.inputValue(), /^cat \S*late\.txt'? ?\| wc$/);
    await Bun.sleep(300);
    equal(terminal.typed, "");
  } },

  "a very long word that is dictated leaves the page where it is, and its end in sight": { on: "chromium", size: { width: 412, height: 800 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), keys = await page.context().newCDPSession(page), line = page.getByRole("textbox", { name: "Input line" }), text = `${"말한 것이 길게 이어집니다 ".repeat(60)}끝`;
    terminal.print("$ ");
    await open(TERMINAL);
    await shows(page, "$");
    const moved = (): Promise<number> => page.evaluate(() => Math.max(...[document.scrollingElement!, document.body, ...document.querySelectorAll("main, section.terminal, section.terminal *")].filter((part) => !part.matches("textarea, [role=group] *, .xterm-viewport")).map((part) => Math.max(part.scrollTop, part.scrollLeft))));
    const dictates = async (): Promise<void> => { for (const part of [0.3, 0.6, 1]) { const said = text.slice(0, Math.round(text.length * part)); await keys.send("Input.imeSetComposition", { text: said, selectionStart: said.length, selectionEnd: said.length }); await Bun.sleep(100); } };
    await tap(canvas(page));
    await until(() => typing(page));
    const place = await canvas(page).boundingBox();
    await dictates();
    deepEqual([await moved(), await canvas(page).boundingBox()], [0, place]);
    await keys.send("Input.insertText", { text });
    await until(() => terminal.typed === text);
    deepEqual([await moved(), await canvas(page).boundingBox()], [0, place]);
    await tap(page.getByRole("button", { name: "Input line" }));
    await line.focus();
    await dictates();
    const ends = async (): Promise<void> => {
      equal(await moved(), 0);
      ok(await line.evaluate((field) => field.scrollHeight > field.clientHeight && field.scrollTop + field.clientHeight >= field.scrollHeight - 12), "its end is out of sight");
    };
    await ends();
    await keys.send("Input.insertText", { text });
    // as the word is taken over Chromium shows its beginning, in any field: with the next letter it is at the end again
    await page.keyboard.type("x");
    await until(async () => await line.inputValue() === `${text}x`);
    await ends();
  } },

  "Korean in a terminal is written as in the chat, and a part of that font comes once something in it shows": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), known = (): Promise<boolean> => page.evaluate<boolean>(`[...document.fonts].some(({ family }) => family.includes("Ovis Korean"))`);
    const here = (): Promise<boolean> => page.evaluate<boolean>(`document.fonts.check("13px 'Ovis Korean'", "뷁")`);
    await open(TERMINAL);
    await until(known);
    equal(await here(), false);
    terminal.print("뷁");
    await until(here);
  } },
  "a mark goes on over the edge of the terminal through the old lines that only its PC has, and all of it is copied": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { all, now, taken } = await oldLines(page, pc), terminal = pc.terminal("pay");
    await open(TERMINAL);
    await shows(page, "row 199");
    const top = (await canvas(page).boundingBox())!.y, [x, y] = await drawnAt(page, "row 195");
    await page.mouse.move(x, y);
    await page.mouse.down();
    await until(() => pc.reached.length === 1);
    await page.mouse.move(x, y - 60, { steps: 3 });
    // over the edge the old lines come, one after the other, as long as the button is held
    await page.mouse.move(x, top - 10, { steps: 5 });
    await until(() => now.behind >= 30);
    // what is marked shows wherever it does, also where the lines move under a wheel
    await until(async () => await face(page).locator(".xterm-selection div").count() > 0);
    await page.mouse.move(x, top + 60, { steps: 3 });
    const stood = now.behind;
    await page.mouse.wheel(0, 100);
    await until(() => now.behind < stood);
    await page.mouse.up();
    const lines = (await taken(1)).split("\n");
    ok(lines.length > 25 && lines.at(-1)!.startsWith("row") && "row 195".startsWith(lines.at(-1)!), lines.join());
    deepEqual(lines.slice(1, -1), all.slice(195 - lines.length + 2, 195));
    // with Ctrl+C all of it again, and a click ends the mark and with it what was copied so
    // the page listens before the key goes out: one that is busy may take a key before what it was asked earlier
    await page.evaluate(`addEventListener("copy", ({ clipboardData }) => { globalThis.copied = clipboardData.getData("text/plain"); }, { once: true })`);
    await page.keyboard.press("Control+C");
    await until(() => page.evaluate<boolean>("globalThis.copied !== undefined"));
    equal(await page.evaluate("globalThis.copied"), lines.join("\n"));
    ok(!terminal.typed.includes("\x03"));
    await see(page.getByRole("button", { name: "To the newest" }));
    // one within the screen is copied as before, and asks for no text
    const asked = pc.reached.filter(({ read }) => read).length;
    await page.mouse.dblclick(...await drawnAt(page, `${now.above - now.behind + 5}`));
    await taken(2);
    equal(pc.reached.filter(({ read }) => read).length, asked);
  } },
  "where the PC has nothing any more of the lines of a long mark in a terminal, what shows of it is copied, and never nothing": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { all, now, taken } = await oldLines(page, pc), told = pc.onReach!;
    await open(TERMINAL);
    await shows(page, "row 199");
    const screen = (await face(page).locator(".xterm-screen").boundingBox())!, x = screen.x + 4.2 * screen.width / 60, asked = pc.reached.length;
    await page.mouse.move(x, screen.y + 15.5 * screen.height / 20);
    await page.mouse.down();
    await until(() => pc.reached.length > asked);
    await page.mouse.move(x, screen.y - 30);
    await until(() => now.behind >= 5);
    // its program has cleared the old lines before they were read
    let empty = 0;
    pc.onReach = (lines) => { if (lines.read) empty += 1; return { ...told(lines), ...lines.read && { text: "" } }; };
    await page.mouse.up();
    const copied = (await taken(1)).split("\n");
    ok(empty > 0, "the PC was asked for no line");
    ok(copied.length > 5 && copied.every((line) => line === "row" || all.includes(line)), JSON.stringify(copied));
    await page.waitForTimeout(500);
    equal(await page.evaluate("taken.length"), 1);
  } },

  "a mark over the edge of a terminal is copied as it stands in the end, on a slow line and while the program prints, and says where it is only a part": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { all, now, taken, print, draw } = await oldLines(page, pc);
    await open(TERMINAL);
    await shows(page, "row 199");
    const screen = (await face(page).locator(".xterm-screen").boundingBox())!, top = screen.y - 30, end = screen.y + screen.height + 10, x = screen.x + 4.2 * screen.width / 60;
    /** Where a row is now, in the left half of its first digit: what goes up from there leaves that out, and what goes down has it. */
    const at = (row: number): At => [x, screen.y + (all.indexOf(`row ${row}`) - now.above + now.behind + 0.5) * screen.height / 20];
    const press = async (row: number): Promise<void> => {
      const asked = pc.reached.length;
      await page.mouse.move(...at(row));
      await page.mouse.down();
      await until(() => pc.reached.length > asked);
    };
    const newest = async (last: number): Promise<void> => { now.behind = 0; draw(); await shows(page, `row ${last}`); };
    /** From the first that shows now, up to the left of the digits of `row`. */
    const upTo = (row: number): string => [...all.slice(now.above - now.behind, all.indexOf(`row ${row}`)), "row"].join("\n");
    // nothing is further down than the newest line, and all of that is marked, however quick the mouse is
    await press(195);
    await page.mouse.move(x, end);
    await page.mouse.up();
    equal(await taken(1), ["195", ...all.slice(196)].join("\n"));
    // let go of while the lines are still on their way: they come, and are in it
    pc.delayMs = 200;
    await press(195);
    const step = page.waitForRequest((asked) => asked.url().endsWith("/lines") && asked.postData()!.includes("by"));
    await page.mouse.move(x, top, { steps: 2 });
    await step;
    await page.mouse.up();
    equal(await taken(2), upTo(195));
    ok(now.behind > 0);
    // the program prints while somebody comes back to the newest line: what is under the mouse then is meant
    pc.delayMs = 0;
    await newest(199);
    await press(195);
    await page.mouse.move(x, top);
    await until(() => now.behind >= 3);
    await page.mouse.move(x, end);
    await until(() => now.behind === 0);
    await page.mouse.move(...at(185));
    print(5);
    await shows(page, "row 204");
    await page.mouse.up();
    equal(await taken(3), ["190", ...all.slice(191, 195), "row"].join("\n"));
    // a browser that waits for no copy has what shows, and all of it with a press
    await page.evaluate("globalThis.old = true");
    await press(200);
    await page.mouse.move(x, top);
    await until(() => now.behind >= 25);
    await page.mouse.up();
    ok((await taken(4)).split("\n").length <= 20);
    await see(page.getByText("Only what shows is copied").first());
    await page.getByRole("button", { name: "Copy all" }).click();
    equal(await taken(5), upTo(200));
    // once the PC has let go of its oldest lines nobody knows which row was which
    await newest(204);
    await press(200);
    await page.mouse.move(x, top);
    await until(() => now.behind >= 25);
    now.above -= 50;
    all.splice(0, 50);
    const asked = pc.reached.length;
    await until(() => pc.reached.length > asked);
    await page.mouse.up();
    ok((await taken(6)).split("\n").length <= 20);
    await see(page.getByText("Only what shows is copied"));
    equal(await page.getByRole("button", { name: "Copy all" }).count(), 0);
  } },
  "of a long mark in a terminal nothing else is copied than what was marked, whatever moves or goes meanwhile": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { all, now, taken, print, draw } = await oldLines(page, pc), terminal = pc.terminal("pay"), part = page.getByText("Only what shows is copied");
    await open(TERMINAL);
    await shows(page, "row 199");
    const screen = (await face(page).locator(".xterm-screen").boundingBox())!, top = screen.y - 30, x = screen.x + 4.2 * screen.width / 60, line = (many: number): number => screen.y + (many + 0.5) * screen.height / 20;
    /** From the newest screen, whose row 15 is pressed, up over the edge. */
    const mark = async (many = 25): Promise<string> => {
      now.behind = 0;
      draw();
      await shows(page, all.at(-1)!);
      const asked = pc.reached.length, pressed = all[now.above + 15]!;
      await page.mouse.move(x, line(15));
      await page.mouse.down();
      await until(() => pc.reached.length > asked);
      await page.mouse.move(x, top);
      await until(() => now.behind >= many);
      return pressed;
    };
    /** herdr lets go of its oldest lines, of which nobody hears where as many are printed. */
    const drops = (): void => { now.above -= 50; all.splice(0, 50); print(60); };
    const upTo = (pressed: string, first = now.above - now.behind): string => [...all.slice(first, all.indexOf(pressed)), "row"].join("\n");

    // while the mouse rests in the midst of the old lines
    await mark();
    await page.mouse.move(x, line(5));
    await until(async () => { const asked = pc.reached.length; await Bun.sleep(150); return pc.reached.length === asked; });
    drops();
    await page.mouse.up();
    ok((await taken(1)).split("\n").length <= 20);
    await see(part);
    // before it goes over the edge: the place where it began is found again
    now.behind = 0;
    draw();
    await shows(page, all.at(-1)!);
    const pressed = all[now.above + 15]!, asked = pc.reached.length;
    await page.mouse.move(x, line(15));
    await page.mouse.down();
    await until(() => pc.reached.length > asked);
    await page.mouse.move(x, line(12));
    drops();
    await page.mouse.move(x, top);
    await until(() => now.behind >= 80);
    await page.mouse.up();
    equal(await taken(2), upTo(pressed));

    // somebody types or scrolls right after it, on a slow line
    const heard = pc.onReach;
    pc.onReach = (asked) => { const said = heard(asked); if (asked.read) { now.behind = 0; draw(); } return said; };
    const typed = await mark(), first = now.above - now.behind;
    await until(() => now.behind >= 30);
    const before = pc.reached.length;
    await page.mouse.up();
    const quick = await taken(3);
    ok(pc.reached.length > before && quick.endsWith(`${all[all.indexOf(typed) - 1]}\nrow`) && quick.split("\n").length >= all.indexOf(typed) - first, quick);
    pc.onReach = heard;

    // a mark that nobody let go of here is copied whole with Ctrl+C, and not while it still goes on
    const third = await mark();
    await page.keyboard.press("Control+C");
    await page.evaluate("dispatchEvent(new Event('blur'))");
    await until(async () => { const asked = pc.reached.length; await Bun.sleep(150); return pc.reached.length === asked; });
    await page.keyboard.press("Control+C");
    equal(await taken(4), upTo(third));
    ok(!terminal.typed.includes("\x03"));
    await page.mouse.up();

    // where nothing is above what shows, the wheel is the program's also while the button is held
    const { above } = now, wheels = (): number => terminal.typed.split("\x1b[<64;").length;
    [now.above, now.behind] = [0, 0];
    const turned = wheels(), looked = pc.reached.length;
    await page.mouse.move(x, line(5));
    await page.mouse.down();
    await until(() => pc.reached.length > looked);
    await Bun.sleep(100);
    await page.mouse.wheel(0, -200);
    await until(() => wheels() > turned);
    await page.mouse.up();
    now.above = above;

    // who goes to another pane before the text has come has it there
    const last = await mark(), fetch = pc.fetch.bind(pc), step = Promise.withResolvers<void>(), away = Promise.withResolvers<void>();
    // the last step over the edge is still on its way too: it moves the lines all the same
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/lines")) { step.resolve(); await away.promise; } return fetch(request, path, query, behind); };
    await step.promise;
    const gone = await face(page).locator(".xterm-screen").elementHandle();
    await page.mouse.up();
    await page.getByRole("link", { name: /내보내기 버튼/ }).first().click();
    await until(() => gone!.evaluate((screen) => !screen.isConnected));
    away.resolve();
    equal(await taken(5), upTo(last));
  } },
  "a long mark in a terminal goes as any other does, and is whole however it began, whoever has the keyboard and as long as it is held": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { all, now, taken, draw } = await oldLines(page, pc), terminal = pc.terminal("pay"), marks = face(page).locator(".xterm-selection div");
    await open(TERMINAL);
    await shows(page, "row 199");
    const screen = (await face(page).locator(".xterm-screen").boundingBox())!, top = screen.y - 30, x = screen.x + 4.2 * screen.width / 60, line = (many: number): number => screen.y + (many + 0.5) * screen.height / 20;
    const press = async (clicks = 1, behind = 0): Promise<void> => {
      now.behind = behind;
      draw();
      await shows(page, `row ${199 - behind}`);
      const asked = pc.reached.length;
      await page.mouse.move(x, line(15));
      if (clicks > 1) await page.mouse.click(x, line(15));
      await page.mouse.down({ clickCount: clicks });
      await until(() => pc.reached.length >= asked + clicks);
    };
    const whole = (last: string): string => [...all.slice(now.above - now.behind, 195), last].join("\n");
    const rests = (): Promise<void> => until(async () => { const asked = pc.reached.length; await Bun.sleep(150); return pc.reached.length === asked; });

    // the keyboard is somewhere else, and comes to the terminal with the press
    await page.evaluate("document.body.append(Object.assign(document.createElement('input'), { id: 'other', style: 'position: fixed; left: 0; top: 0' })); document.getElementById('other').focus()");
    await press();
    await page.mouse.move(x, top);
    await until(() => now.behind >= 25);
    // Ctrl+C while it is held, long after the last lines came, takes nothing of it away
    await page.mouse.move(x, line(5));
    await rests();
    await Bun.sleep(1_100);
    await page.keyboard.press("Control+C");
    await Bun.sleep(100);
    await page.mouse.up();
    const first = now.above - now.behind + 5;
    equal(await taken(1), [all[first]!.slice(4), ...all.slice(first + 1, 195), "row"].join("\n"));

    // the word of a second press belongs to it, also where only the wheel moves and a late timer would miss the browser's grace
    await page.evaluate("{ const own = setTimeout; window.setTimeout = (act, ms, ...given) => own(act, ms === 1_500 ? 2_100 : ms, ...given); }");
    await press(2);
    await page.mouse.wheel(0, -400);
    await until(() => now.behind > 0);
    await rests();
    await Bun.sleep(2_100);
    await page.mouse.up();
    const word = await taken(2);
    ok(word.endsWith("\nrow 194\nrow 195"), word);

    // a move of the mouse and Ctrl+C take it away for good, and the next Ctrl+C is the program's
    for (const goes of [() => page.mouse.move(x, line(3)), () => page.keyboard.press("Control+C")]) {
      const many = await page.evaluate<number>("taken.length");
      await press();
      await page.mouse.move(x, top);
      await until(() => now.behind >= 5);
      await page.mouse.up();
      equal(await taken(many + 1), whole("row"));
      ok(await marks.count() > 0);
      await goes();
      await until(async () => await marks.count() === 0);
      await Bun.sleep(300);
      equal(await marks.count(), 0);
    }
    ok(!terminal.typed.includes("\x03"));
    await page.keyboard.press("Control+C");
    await until(() => terminal.typed.includes("\x03"));

    // at the very oldest line, of which herdr lets go
    const many = await page.evaluate<number>("taken.length");
    await press(1, 150);
    await page.mouse.move(x, top);
    await until(() => now.behind === now.above);
    await rests();
    all.splice(0, 50);
    now.behind = now.above -= 50;
    draw();
    await page.mouse.up();
    ok((await taken(many + 1)).split("\n").length <= 20);
    await see(page.getByText("Only what shows is copied"));
  } },
  "a long hold of the mouse copies what it marked and ends no copy before it, and what could not be copied is told with a button": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { all, now, taken, draw } = await oldLines(page, pc);
    await open(TERMINAL);
    await shows(page, "row 199");
    const screen = (await face(page).locator(".xterm-screen").boundingBox())!, x = screen.x + 4.2 * screen.width / 60, line = (many: number): number => screen.y + (many + 0.5) * screen.height / 20;
    const long = async (ms: number): Promise<void> => {
      now.behind = 0;
      draw();
      await shows(page, "row 199");
      const asked = pc.reached.length;
      await page.mouse.move(x, line(15));
      await page.mouse.down();
      await until(() => pc.reached.length > asked);
      await page.mouse.move(x, screen.y - 30);
      await until(() => now.behind >= 5);
      await Bun.sleep(ms);
    };
    const whole = (): string => [...all.slice(now.above - now.behind, 195), "row"].join("\n");
    // what is copied elsewhere while it is held is older than the mark
    await long(1_700);
    await page.evaluate("touched += 1");
    await page.mouse.up();
    equal(await taken(1), whole());
    // once its text comes late nobody knows that
    await long(1_700);
    await page.evaluate("touched += 1");
    pc.delayMs = 600;
    await page.mouse.up();
    await see(page.getByText("Not copied").first());
    pc.delayMs = 0;
    await page.getByRole("button", { name: "Copy all" }).click();
    equal(await taken(2), whole());
    // one that waits for its text gets it, whoever presses meanwhile, and a press that marks nothing copies nothing
    await long(0);
    pc.delayMs = 1_200;
    await page.mouse.up();
    await page.mouse.move(x + 300, line(10));
    await page.mouse.down();
    await Bun.sleep(1_700);
    await page.mouse.up();
    equal(await taken(3), whole());
    pc.delayMs = 0;
    await page.mouse.down();
    await Bun.sleep(1_700);
    await page.mouse.up();
    await Bun.sleep(200);
    equal(await page.evaluate("taken.length"), 3);
  } },
  "what was marked last is copied, also where the text of a long mark in the terminal beside it comes only after that": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const { now, taken } = await oldLines(page, pc);
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    pc.terminal("export").print("a harbour\r\n$ ");
    await open("/pane/pay/chat");
    // the pane beside it stands as its terminal by itself
    await page.getByRole("region", { name: "결제 중복 막기", exact: true }).getByRole("link", { name: "Switch to the terminal" }).click();
    await until(async () => await page.locator("section.terminal").count() === 2);
    const first = page.locator("section.terminal", { hasText: "row 199" });
    await see(first);
    const word = await drawnAt(page, "harbour"), screen = (await first.locator(".xterm-screen").boundingBox())!, x = screen.x + 4.2 * screen.width / 60, asked = pc.reached.length;
    await page.evaluate("globalThis.lax = true");
    await page.mouse.move(x, screen.y + 15.5 * screen.height / 20);
    await page.mouse.down();
    await until(() => pc.reached.length > asked);
    await page.mouse.move(x, screen.y - 30);
    await until(() => now.behind >= 5);
    pc.delayMs = 1_000;
    await page.mouse.up();
    await page.mouse.dblclick(...word);
    equal(await taken(1), "harbour");
    equal(await taken(2), "harbour");
  } },
  "a file's name that is pressed in the pane beside the one that is chosen opens with that pane, and not where the press is drawn off it": { size: { width: 1400, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    pc.files.set("/home/me/shop/src/pay/refund.ts", "export const window = 24;\n");
    pc.terminal("pay").print("$ pay");
    pc.terminal("export").print("src/pay/refund.ts changed\r\n$ export");
    await open(TERMINAL);
    const asked: string[] = [];
    page.on("request", (request) => { const { pathname } = new URL(request.url()); if (pathname === "/v1/files") asked.push(pathname); });
    const right = page.getByRole("region", { name: "내보내기 버튼", exact: true }), line = right.locator(".ghostty-row", { hasText: "refund.ts" }).first(), box = page.locator("[data-box]").getByText("export const window = 24;");
    await see(line);
    const { x, y } = (await line.boundingBox())!, at = [x + 60, y + 8] as const;
    await page.mouse.move(...at);
    await see(right.locator(".xterm-cursor-pointer"));
    await page.mouse.down();
    await page.mouse.move(at[0] + 20, at[1] + 160, { steps: 4 });
    await page.mouse.up();
    await until(() => page.url().includes("/pane/export"));
    await Bun.sleep(300);
    deepEqual([asked, await box.count()], [[], 0]);
    await page.getByRole("region", { name: "결제 중복 막기", exact: true }).click();
    await until(() => page.url().includes("/pane/pay"));
    await page.mouse.move(...at);
    await see(right.locator(".xterm-cursor-pointer"));
    // what the other pane or the pointer over the link asked for is not counted
    asked.length = 0;
    await page.mouse.click(...at);
    await see(box);
    ok(asked.length > 0, "the file is asked for by another way than the one that is counted here");
    ok(page.url().includes("/pane/export"), page.url());
    deepEqual([pc.terminal("pay").typed, pc.terminal("export").typed], ["", ""]);
  } },

  "a file's name and an address in the output are links, the address without the Korean right behind it": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    pc.files.set("/home/me/shop/src/pay/refund.ts", "\n".repeat(41) + "export const window = 24;\n");
    terminal.print("src/pay/refund.ts:42:7 changed\r\nnotes.md too\r\nhttps://example.com/pull/7907에서 봅니다\r\nhttp://localhost:3000에서 봅니다\r\n$ ");
    await open(TERMINAL);
    await shows(page, "localhost:3000");
    await page.evaluate(() => { Object.assign(window, { open: (url: string) => { Object.assign(window, { went: url }); return window; } }); });
    const address = (await face(page).locator(".ghostty-row", { hasText: "example.com" }).first().boundingBox())!;
    await page.mouse.move(address.x + 60, address.y + 8);
    await see(page.locator(".xterm-cursor-pointer"));
    await page.mouse.click(address.x + 60, address.y + 8);
    await until(async () => await page.evaluate(() => (window as unknown as { went?: string }).went) !== undefined);
    equal(await page.evaluate(() => (window as unknown as { went?: string }).went), "https://example.com/pull/7907");
    const local = (await face(page).locator(".ghostty-row", { hasText: "localhost:3000" }).first().boundingBox())!;
    await page.mouse.move(local.x + 60, local.y + 8);
    await see(page.locator(".xterm-cursor-pointer"));
    const { x, y } = (await face(page).locator(".ghostty-row", { hasText: "refund.ts" }).first().boundingBox())!;
    await page.mouse.move(x + 60, y + 8);
    await see(page.locator(".xterm-cursor-pointer"));
    await page.mouse.click(x + 60, y + 8);
    await see(page.locator("[data-box]").getByText("export const window = 24;"));
    equal(new URL(page.url()).pathname, TERMINAL);
    equal(terminal.typed, "");
  } },
  "the rows of a phone's open menu stay where they are as others come, also where it is higher than the screen": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), menu = page.getByRole("dialog", { name: "More" }), late = menu.getByRole("button", { name: "Original width" });
    terminal.print("$ here");
    for (const height of [844, 400]) {
      await page.setViewportSize({ width: 390, height });
      // the rows for its size are there once the terminal has told that
      terminal.late = true;
      const { opened } = terminal;
      await open(TERMINAL);
      await until(() => terminal.opened === opened + 1);
      await tap(page.getByRole("button", { name: "More" }));
      const rows = (): Promise<Record<string, number>> => menu.locator("button, a").evaluateAll((all) => Object.fromEntries(all.map((one) => [one.textContent, Math.round(one.getBoundingClientRect().top)])));
      await see(menu.getByRole("button", { name: "Find in terminal" }));
      await see(menu.getByText("Copy link"));
      // it comes up from below: two looks at it may find it where it stood still for a moment
      await up(menu);
      const before = await until(async () => { const one = await rows(); await Bun.sleep(100); return JSON.stringify(one) === JSON.stringify(await rows()); }).then(rows);
      equal(await late.count(), 0);
      let stood = before;
      if (height === 400) {
        // the bars of the browser come and take some of it
        await page.setViewportSize({ width: 390, height: 340 });
        await until(() => menu.evaluate((menu) => Math.round(menu.getBoundingClientRect().bottom) === 340));
        stood = await rows();
        equal(await late.count(), 0);
      }
      terminal.redraw();
      await late.waitFor({ state: "attached" });
      const after = await rows();
      deepEqual(Object.fromEntries(Object.keys(stood).map((name) => [name, after[name]])), stood, `${height} px high`);
      // and the next time all stand where they always do
      await page.goBack();
      await gone(menu);
      await tap(page.getByRole("button", { name: "More" }));
      await see(menu.getByText("Copy link"));
      const all = Object.keys(await rows());
      ok(all.indexOf("Original width") > 0, all.join());
      await page.goBack();
      await gone(menu);
    }
  } },

  "a press on a row of a phone's menu is for that row, though others come in the middle of it": { async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay"), more = page.getByRole("button", { name: "More" }), search = page.getByRole("search");
    terminal.print("$ here");
    // the rows for its size are there once the terminal has told that
    terminal.late = true;
    await open(TERMINAL);
    await until(() => terminal.opened === 1);
    await tap(more);
    // an iPhone would mark the words under a finger that rests, and press nothing
    await page.getByRole("button", { name: "Find in terminal" }).waitFor();
    deepEqual(await page.getByRole("dialog", { name: "More" }).getByRole("button").evaluateAll((all) => all.map((one) => getComputedStyle(one).webkitUserSelect).filter((select) => select !== "none")), []);
    // a finger that is down while the menu still comes up from below has another row under it once that stands
    await up(page.getByRole("dialog", { name: "More" }));
    await page.getByRole("button", { name: "Find in terminal" }).hover();
    await page.mouse.down();
    terminal.redraw();
    await shows(page, "here");
    // however long the finger rests there, and whatever a second one does
    await page.evaluate(() => { for (const kind of ["pointerdown", "pointerup"]) document.body.dispatchEvent(new PointerEvent(kind, { bubbles: true, pointerId: 9, pointerType: "touch" })); });
    await Bun.sleep(3_300);
    await page.mouse.up();
    await see(search);
    // and they stand there the next time
    await tap(search.getByRole("button", { name: "Close" }));
    await gone(search);
    await tap(more);
    await see(page.getByRole("button", { name: "Original width" }));
    // what is held there goes with the menu
    const menu = page.getByRole("dialog", { name: "More" }), holds = async (folder: string): Promise<void> => {
      await up(menu);
      await menu.getByRole("button", { name: "Find in terminal" }).hover();
      await page.mouse.down();
      pc.change("pay", { folder });
      await Bun.sleep(400);
      equal(await menu.getByText(folder).count(), 0);
    };
    await holds("/home/me/one");
    await page.goBack();
    await gone(menu);
    await more.press("Enter");
    await see(menu.getByText("/home/me/one"));
    await page.mouse.up();
    // and as the page is hidden
    await holds("/home/me/two");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await see(menu.getByText("/home/me/two"));
    await page.mouse.up();
  } },
  "the words of a link that lost its address on the way open what the agent said (#8922)": { async walk({ page, pc, open }) {
    pc.chats.set("pay", talk({ type: "text", text: "Only Chrome is left. The [Mac screen](https://mac.example/) still asks, and so does docs/guide.md." }));
    const terminal = pc.terminal("pay");
    terminal.grid = { columns: 40, rows: 20 };
    // herdr-core paints a screen anew without the targets (herdrdev/herdr-core#460)
    terminal.print("Only Chrome is left.\r\nThe \x1b[38;5;12mMac screen\x1b[0m still asks\r\n$ ");
    await page.addInitScript("window.went = []; window.open = (...to) => { window.went.push(to[0]); return null; }");
    await open(TERMINAL);
    const row = face(page).locator(".ghostty-row", { hasText: "Mac screen" }).first();
    await see(row);
    const went = (): Promise<string[]> => page.evaluate(() => (window as unknown as { went: string[] }).went);
    await until(async () => {
      const at = await row.boundingBox(), screen = (await face(page).locator(".xterm-screen").boundingBox())!;
      const x = screen.x + screen.width * 8.5 / 40, y = at!.y + at!.height / 2;
      await page.mouse.move(x, y + at!.height * 3);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.up();
      return (await went()).length > 0;
    });
    equal((await went())[0], "https://mac.example/");
  } },
  "Claude's record and pause signs draw with text presentation while copy and find stay plain": { async walk({ page, pcs, open }) {
    const terminal = pcs.get("mini")!.terminal("flag");
    terminal.grid = { columns: 40, rows: 20 };
    terminal.print("\u23fa Answered\r\n  \u23f8 manual mode on\r\n\u25cf ok \u23f5 go\r\n$ ");
    await open("/pc/mini/pane/flag/terminal");
    // all rows go and are drawn anew as the letters come
    let html: string[] = [];
    await until(async () => (html = await face(page).locator(".ghostty-row").evaluateAll((rows) => rows.map((row) => row.innerHTML))).some((row) => row.includes("Answered")));
    ok(html.some((row) => row.includes("\u23fa\ufe0e")), html.join("\n"));
    ok(html.some((row) => row.includes("\u23f8\ufe0e")), html.join("\n"));
    ok(!html.find((row) => row.includes("ok"))!.includes("\ufe0e"));
    // terminal find matches the plain code points without U+FE0E
    const count = await findIn(page, "\u23fa Answered");
    await until(async () => await count() === "1/1");
    const input = page.getByRole("search").getByRole("searchbox");
    await input.fill("\u23f8 manual");
    await page.keyboard.press("Enter");
    await until(async () => await count() === "1/1");
    await input.fill("\u23fa\ufe0e");
    await page.keyboard.press("Enter");
    await until(async () => await count() === "Nothing found.");
    // folded wide view also draws U+FE0E, matches plain find, and strips U+FE0E on copy
    terminal.grid = { columns: 120, rows: 20 };
    terminal.print("\r\n\u23fa Folded reply\r\n  \u23f8 paused\r\n");
    await open("/pc/mini/pane/flag/terminal");
    await see(face(page).locator(".terminal-fold-row", { hasText: "Folded reply" }));
    const folded = await face(page).locator(".terminal-fold-row").evaluateAll((rows) => rows.map((row) => row.innerHTML));
    ok(folded.some((row) => row.includes("\u23fa\ufe0e")), folded.join("\n"));
    ok(folded.some((row) => row.includes("\u23f8\ufe0e")), folded.join("\n"));
    const copied = await face(page).locator(".terminal-fold-row", { hasText: "Folded reply" }).first().evaluate((row) => {
      const range = document.createRange();
      range.selectNodeContents(row);
      const sel = document.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      let written = "";
      const ev = new Event("copy", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(ev, "clipboardData", { value: { setData: (_type: string, data: string) => { written = data; } } });
      row.dispatchEvent(ev);
      return written;
    });
    equal(copied, "\u23fa Folded reply");
    const foldedCount = await findIn(page, "\u23fa Folded");
    await until(async () => await foldedCount() === "1/1");
  } },
};
