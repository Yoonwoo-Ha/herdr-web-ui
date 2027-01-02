// The page beside a pane as the new screens have it (/v1/panes/:pane/browser): two stacks of this run's own, the second
// a PC of the first one's list, each with a real Chrome, and no window but the line itself. A person opens a page, writes
// in it, Korean as an input method composes it too, presses, drags and scrolls; an agent is told nothing of it until they
// give it back, and goes on in it as they left it. They take it again in the middle of what the agent does. The page has
// the size and the sharpness of the window used last, and the agent's own without one. All of the first part goes through
// `/pc/:id` too.
// Then it times what a person feels: from an input to the picture that shows it, how many pictures come in a second of a
// page that never rests, how old they are as they come, for a reader that is slow too, and the terminal's key echo
// meanwhile. The page draws the time and the count of its inputs in black and white on its first lines, so each picture
// says itself what it shows.
//
//   bun scripts/check.ts run --build bun scripts/browser-page-live.ts
//
// Prints one JSON report; exits 1 when a check fails. UI_EVIDENCE_DIR keeps some of the pictures.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserInput, BrowserWord, Pc } from "../packages/wire/v1.ts";
import { dotsOf } from "../apps/host/services/browser/page-pictures.ts";
import { createOvisClient } from "../packages/sdk/index.ts";
import { appContext } from "./app-context.ts";
import { type LiveStack, withLiveStack } from "./bench/live-stack.ts";
import { summarize } from "./bench/stats.ts";
import { withBrowser } from "./browser-page.ts";
import { chromePath } from "./chrome-path.ts";

interface Check { name: string; ok: boolean; detail?: string }
const checks: Check[] = [];
async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await run();
    checks.push({ name, ok: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  const done = checks.at(-1)!;
  console.error(`[page] ${done.ok ? "ok" : "FAIL"}: ${done.name}${done.detail ? ` (${done.detail.slice(0, 400)})` : ""}`);
}
const code = async (run: Promise<unknown>): Promise<string> => run.then(() => "ok", (error: unknown) => (error as { code?: string }).code ?? String(error));
async function until(what: string, so: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 6_000;
  while (!await so()) {
    if (Date.now() > deadline) throw new Error(`not within 6 s: ${what}`);
    await Bun.sleep(10);
  }
}

process.env["OVIS_CHROME_PATH"] ||= chromePath();
// the test boxes are containers, where Chrome's sandbox cannot start (headless-page.ts)
process.env["OVIS_BROWSER_NO_SANDBOX"] ||= "1";

// ---- the site: a form that tells what it hears, a page that counts its inputs and one that never rests

const BEGAN = Date.now(), BITS = 24;
/** What a page heard, in its order. */
interface Heard { n: number; type: string; id: string; text?: string; at?: [number, number]; trusted?: boolean; room?: [number, number, number]; more?: string }
let heard: Heard[] = [];
const FORM = String.raw`<!doctype html><title>Sign in</title><style>
  body { margin: 0; font: 16px sans-serif; } body > * { position: absolute; left: 20px; box-sizing: border-box; margin: 0; }
  #name { top: 20px; width: 300px; height: 30px; } #secret { top: 60px; width: 300px; height: 30px; } #note { top: 100px; width: 300px; height: 80px; }
  #rich { top: 200px; width: 300px; height: 80px; border: 1px solid; } #words { top: 300px; } #next { top: 340px; } #go { top: 380px; width: 100px; height: 30px; } #tall { top: 420px; width: 1px; height: 3000px; }
</style><input id="name"><input id="secret" type="password"><textarea id="note"></textarea><div id="rich" contenteditable></div><p id="words">one two three</p><a id="next" href="/second">Next</a><button id="go">Go</button><select id="city" aria-label="City" style="left:345px;top:60px"><option value="a">A</option><option value="b">B</option></select><p id="tall"></p>
<script>
  let n = 0;
  const tell = (type, id, more = {}) => fetch("/heard", { method: "POST", body: JSON.stringify({ n: n++, type, id, ...more }) });
  city.addEventListener("mouseenter", () => tell("hover", "city"));
  city.addEventListener("change", () => tell("choice", "city", { text: city.value }));
  for (const one of [document.querySelector("#name"), secret, note, rich]) one.addEventListener("input", () => tell("value", one.id, { text: one.value ?? one.innerText }));
  for (const type of ["mousedown", "click", "dblclick", "contextmenu"]) addEventListener(type, (e) => tell(type, e.target.id, { at: [Math.round(e.clientX), Math.round(e.clientY)], trusted: e.isTrusted, room: [innerWidth, innerHeight, devicePixelRatio] }));
  addEventListener("keydown", (e) => tell("keydown", e.target.id, { text: e.key, more: [e.ctrlKey && "ctrl", e.shiftKey && "shift", e.altKey && "alt", e.repeat && "again"].filter(Boolean).join(" ") }));
  for (const type of ["compositionstart", "compositionend"]) addEventListener(type, (e) => tell(type, e.target.id, { text: e.data }));
  addEventListener("scroll", () => tell("scroll", "", { text: String(Math.round(scrollY)) }));
  addEventListener("mouseup", () => { const text = String(getSelection()); if (text) tell("selected", "", { text }); });
  tell("here", "", { text: location.href, room: [innerWidth, innerHeight, devicePixelRatio] });
</script>`;
// no scroll bar: it would lie over the last of them
const bits = `<style>html { scrollbar-width: none; } body { margin: 0; font: 15px sans-serif; } #bits { position: fixed; z-index: 1; top: 0; left: 0; right: 0; height: 24px; display: flex; } #bits > * { flex: 1; }</style>
<div id="bits">${"<i></i>".repeat(BITS)}</div><script>const say = (n) => { for (let bit = 0; bit < ${BITS}; bit++) bits.children[bit].style.background = n >> bit & 1 ? "#fff" : "#000"; };</script>`;
const lines = Array.from({ length: 600 }, (_, n) => `<p style="margin:8px"><b>${n}</b> Sign in to continue 계속하려면 로그인하세요 ${"lorem ipsum dolor sit amet ".repeat(n % 5 + 2)}</p>${n % 6 ? "" : `<div style="height:120px;background:linear-gradient(${n * 7}deg,hsl(${n * 13},60%,60%),hsl(${n * 29},60%,40%))"></div>`}`).join("");
const COUNTS = `<!doctype html><title>Counts</title>${bits}<main style="padding-top:24px">${lines}</main><script>let count = 0; say(0); for (const type of ["mousedown", "keydown"]) addEventListener(type, () => say(++count));</script>`;
const MOVES = `<!doctype html><title>Moves</title>${bits}<main style="padding-top:24px">${lines}</main><script>let y = 0; (function on() { y = (y + 6) % 9000; scrollTo(0, y); say(Date.now() - ${BEGAN}); requestAnimationFrame(on); })()</script>`;
/** Holds the slow page back. */
let slow = Promise.withResolvers<void>();
/** Pictures to be read, by number. */
let pictures: Uint8Array<ArrayBuffer>[] = [];
const site = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request): Promise<Response> {
    const { pathname, searchParams } = new URL(request.url);
    const html = (body: string): Response => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (pathname === "/heard") { heard.push(await request.json() as Heard); return new Response(); }
    if (pathname === "/picture") return new Response(pictures[Number(searchParams.get("n"))]);
    if (pathname === "/counts") return html(COUNTS);
    if (pathname === "/moves") return html(MOVES);
    if (pathname === "/slow") { await Promise.race([slow.promise, Bun.sleep(9_000)]); return html("<title>Slow</title>slow"); }
    return html(pathname === "/second" ? "<title>Second</title><p>second" : FORM);
  },
});
const at = (path: string): string => `http://127.0.0.1:${site.port}${path}`;
const told = (type: string): Heard[] => heard.filter((one) => one.type === type).sort((a, b) => a.n - b.n);

// ---- a window, as the line knows one

interface Room { width: number; height: number; sharpness: number }
const STEPS = 8;
const sizeOf = (frame: Uint8Array): [number, number] => {
  const size = dotsOf(frame);
  return size ? [size.width, size.height] : [0, 0];
};
interface Shown { at: number; bytes: Uint8Array<ArrayBuffer> }
/** Somebody who shows the page beside a pane. `slow`: so long it takes them to show a picture. */
async function look(origin: string, path: string, room: Room, { slow = 0, watches = false, person = true } = {}) {
  const words: BrowserWord[] = [], got: Shown[] = [], opened = Promise.withResolvers<void>();
  const query = new URLSearchParams({ viewer: crypto.randomUUID(), width: `${room.width}`, height: `${room.height}`, sharpness: `${room.sharpness}`, ...watches && { watches: "1" } });
  const socket = new WebSocket(`${origin.replace("http", "ws")}${path}/browser?${query}`, { headers: person ? { origin } : {} } as never);
  socket.binaryType = "arraybuffer";
  const says = (word: BrowserInput): void => socket.send(JSON.stringify(word));
  let shown = 0;
  socket.onopen = () => opened.resolve();
  socket.onerror = (event) => opened.reject(new Error((event as ErrorEvent).message));
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
    if (typeof data === "string") return void words.push(JSON.parse(data) as BrowserWord);
    got.push({ at: Date.now(), bytes: new Uint8Array(data) });
    setTimeout(() => says({ type: "seen", frames: ++shown }), slow);
  };
  await opened.promise;
  await until("the first word", () => words.length > 0);
  const page = (): Extract<BrowserWord, { type: "page" }>["page"] => { const last = words.findLast((word) => word.type === "page"); return last?.type === "page" ? last.page : null; };
  const point = (x: number, y: number) => ({ x: x / room.width, y: y / room.height });
  return {
    words, got, says, page, close: () => socket.close(1000),
    is: (what: string, so: (page: NonNullable<Extract<BrowserWord, { type: "page" }>["page"]>) => boolean) => until(what, () => { const now = page(); return now !== null && so(now); }).catch((error: Error) => { throw new Error(`${error.message}: ${JSON.stringify(page())}`); }),
    /** the last picture has the size that this window asked for */
    fits: () => until("a picture of its size", () => { const last = got.at(-1); return last !== undefined && sizeOf(last.bytes).join() === [Math.round(room.width * room.sharpness), Math.round(room.height * room.sharpness)].join(); }),
    press(x: number, y: number, { button = 0, clicks = 1 } = {}): void {
      says({ type: "pointer", do: "move", ...point(x, y), buttons: 0 });
      for (let click = 1; click <= clicks; click++) {
        says({ type: "pointer", do: "down", ...point(x, y), button, buttons: [1, 4, 2][button]!, clicks: click });
        says({ type: "pointer", do: "up", ...point(x, y), button, buttons: 0, clicks: click });
      }
    },
    /** As slowly as a hand does. */
    async drag(from: [number, number], to: [number, number]): Promise<void> {
      says({ type: "pointer", do: "down", ...point(...from), button: 0, buttons: 1, clicks: 1 });
      for (let step = 1; step <= STEPS; step++) {
        says({ type: "pointer", do: "move", ...point(from[0] + (to[0] - from[0]) * step / STEPS, from[1] + (to[1] - from[1]) * step / STEPS), buttons: 1 });
        await Bun.sleep(40);
      }
      says({ type: "pointer", do: "up", ...point(...to), button: 0, buttons: 0, clicks: 1 });
    },
    key(key: string, code: string, number: number, held?: ("alt" | "ctrl" | "shift" | "command")[], more: { mac?: true } = {}): void {
      for (const doing of ["down", "up"] as const) says({ type: "key", do: doing, key, code, number, ...held && { held }, ...more });
    },
  };
}
type Window = Awaited<ReturnType<typeof look>>;
const evidence = process.env["UI_EVIDENCE_DIR"];
const keep = (name: string, window: Window): void => { if (evidence && window.got.length > 0) writeFileSync(join(evidence, name), window.got.at(-1)!.bytes); };

const ROOM: Room = { width: 700, height: 500, sharpness: 2 };
/** The first part, by either way: what a person does reaches the page as they did it, and shows. */
async function uses(way: string, origin: string, path: string): Promise<Window> {
  const window = await look(origin, path, ROOM);
  await check(`${way}: a person opens a page, which has the size and the sharpness of their window`, async () => {
    assert.deepEqual(window.words, [{ type: "page", uses: true, page: null, tabs: [] }]);
    heard = [];
    window.says({ type: "open", url: at("/") });
    await until("the page is there", () => told("here").length === 1);
    await window.is("its address and title", ({ url, title, loading }) => url === at("/") && title === "Sign in" && !loading);
    await window.fits();
    // a first picture of that size may still be of the empty page that every one begins as
    await window.is("what the picture is of", ({ document }) => Boolean(document));
    const { front, document: _, ...page } = window.page()!;
    assert.ok(front, "what stands in front has a name");
    assert.deepEqual(page, { url: at("/"), title: "Sign in", wide: 700, loading: false, back: false, forward: false, shared: true, taken: true, driven: false });
    assert.deepEqual(told("here")[0]!.room, [700, 500, 2]);
    keep(`${way.replace(/\W+/g, "-")}.jpg`, window);
    return `${sizeOf(window.got.at(-1)!.bytes).join("x")} dots, ${window.got.at(-1)!.bytes.length} bytes`;
  });
  await check(`${way}: they press, write as an input method does, paste, and use the keys`, async () => {
    window.press(100, 35);
    for (const text of ["ㅎ", "하", "한"]) window.says({ type: "composing", text });
    window.says({ type: "text", text: "한" });
    for (const text of ["ㄱ", "그", "글"]) window.says({ type: "composing", text });
    window.says({ type: "text", text: "글" });
    await until("the name is written", () => told("value").at(-1)?.text === "한글" && told("compositionend").length === 2);
    assert.deepEqual(told("click").map(({ id, at, trusted, room }) => ({ id, at, trusted, room })), [{ id: "name", at: [100, 35], trusted: true, room: [700, 500, 2] }]);
    assert.deepEqual([told("compositionstart").length, told("compositionend").map(({ text }) => text)], [2, ["한", "글"]]);
    // the next field by its key, and what is pasted there
    window.key("Tab", "Tab", 9);
    window.says({ type: "text", text: "hunter2" });
    await until("the password is written", () => told("value").at(-1)?.text === "hunter2");
    const pasted: Record<string, string> = {};
    for (const [id, y] of [["name", 35], ["note", 140], ["rich", 240]] as const) {
      window.press(100, y);
      window.key("a", "KeyA", 65, ["command"]);
      window.says({ type: "text", text: "two\nlines" });
      await until(`${id} has what was pasted`, () => told("value").at(-1)?.id === id);
      pasted[id] = told("value").at(-1)!.text!;
    }
    assert.deepEqual(pasted, { name: "two lines", note: "two\nlines", rich: "two\nlines" });
    // what the keys choose is taken away by the next one
    window.press(100, 140);
    window.key("a", "KeyA", 65, ["command"]);
    window.key("Backspace", "Backspace", 8);
    for (const [key, code] of [["a", "KeyA"], ["b", "KeyB"], ["c", "KeyC"]] as const) window.key(key, code, code.charCodeAt(3));
    window.key("ArrowLeft", "ArrowLeft", 37, ["shift"]);
    window.key("ArrowLeft", "ArrowLeft", 37, ["shift"]);
    window.key("Enter", "Enter", 13);
    window.key("D", "KeyD", 68, ["shift"]);
    await until("the note is written", () => told("value").at(-1)?.text === "a\nD");
    return `pasted "two\\nlines": ${JSON.stringify(pasted)}`;
  });
  await check(`${way}: whoever has a Mac goes by the word, to the ends of a line and back as they do there`, async () => {
    const mac = (key: string, number: number, by: "alt" | "command", code = key): void => window.key(key, code, number, [by], { mac: true }), write = (text: string): void => window.says({ type: "text", text });
    const becomes = (text: string): Promise<void> => until(text, () => told("value").at(-1)?.text === text);
    window.press(100, 35);
    mac("a", 65, "command", "KeyA");
    write("one two three four");
    mac("Backspace", 8, "alt");
    await becomes("one two three ");
    mac("ArrowLeft", 37, "alt");
    write("a");
    await becomes("one two athree ");
    mac("Backspace", 8, "command");
    await becomes("three ");
    mac("ArrowRight", 39, "command");
    write("b");
    mac("ArrowLeft", 37, "command");
    write("c");
    await becomes("cthree b");
    mac("z", 90, "command", "KeyZ");
    await becomes("three b");
  });
  await check(`${way}: they press twice, with the other button, drag over words, and scroll`, async () => {
    window.press(30, 310, { clicks: 2 });
    await until("the word is chosen", () => told("selected").at(-1)?.text?.trim() === "one");
    window.press(30, 310, { button: 2 });
    await until("the other button is heard", () => told("contextmenu").length === 1);
    // from the last of them: to press on the one that is chosen would begin to carry it away
    await window.drag([110, 310], [22, 310]);
    await until("the words are chosen", () => told("selected").at(-1)?.text?.startsWith("one two") === true);
    window.says({ type: "wheel", x: 0.5, y: 0.5, across: 0, down: 240 });
    await until("it has scrolled", () => told("scroll").at(-1)?.text === "240");
    window.says({ type: "wheel", x: 0.5, y: 0.5, across: 0, down: -240 });
    await until("it is back at its top", () => told("scroll").at(-1)?.text === "0");
    assert.deepEqual(told("dblclick").map(({ id }) => id), ["words"]);
    assert.ok(told("scroll")[0]!.n > told("selected").at(-1)!.n, "the page scrolled by itself as words in its lower half were marked");
  });
  await check(`${way}: what they marked is told to them as they copy it, and the mouse has the shape of what is under it`, async () => {
    let copies = 0;
    const copied = async (): Promise<string | null> => {
      const n = copies += 1, answer = (): BrowserWord | undefined => window.words.find((word) => word.type === "copied" && word.n === n);
      window.says({ type: "copy", n });
      await until("what is marked", () => answer() !== undefined);
      const word = answer();
      return word?.type === "copied" ? word.text : null;
    };
    window.press(30, 310, { clicks: 2 });
    assert.equal((await copied())?.trim(), "one");
    window.press(100, 140);
    window.key("a", "KeyA", 65, ["command"]);
    assert.equal(await copied(), "a\nD");
    // a browser gives no password away, not even to whoever wrote it
    window.press(100, 75);
    window.key("a", "KeyA", 65, ["command"]);
    assert.equal(await copied(), "");
    const shapes: (string | undefined)[] = [];
    for (const [x, y, shape] of [[30, 350, "pointer"], [100, 35, "text"], [600, 450, undefined]] as const) {
      window.says({ type: "pointer", do: "move", x: x / ROOM.width, y: y / ROOM.height, buttons: 0 });
      await window.is(`the mouse over ${x}, ${y}`, (page) => page.shape === shape);
      shapes.push(window.page()?.shape);
    }
    return shapes.map((shape) => shape ?? "the usual one").join(", ");
  });
  await check(`${way}: they follow a link, go back and on again, and their input waits for no page on its way`, async () => {
    window.press(30, 350);
    await window.is("the next page", ({ title, back }) => title === "Second" && back);
    window.says({ type: "back" });
    await window.is("the first one again", ({ title, back, forward }) => title === "Sign in" && !back && forward);
    window.says({ type: "forward" });
    await window.is("the next one again", ({ title }) => title === "Second");
    window.says({ type: "open", url: at("/slow") });
    await window.is("a page on its way", ({ loading }) => loading);
    const from = Date.now();
    window.says({ type: "open", url: at("/") });
    // the site gives the slow one to nobody meanwhile
    await window.is("the one opened instead", ({ title, loading }) => title === "Sign in" && !loading);
    const took = Date.now() - from;
    slow.resolve();
    slow = Promise.withResolvers();
    const before = window.words.length, refused = () => window.words.slice(before).find(({ type }) => type === "failed");
    window.says({ type: "open", url: "file:///etc/passwd" });
    // the first picture of the page may be told of right behind it
    await until("why not", () => refused() !== undefined);
    assert.deepEqual(refused(), { type: "failed", why: "address" });
    return `another page came in ${took} ms while one was on its way that does not come`;
  });
  return window;
}

// ---- what is measured

const SIZES = 12, INPUTS = 30, KEYS = 40;
/** The pictures of a page that draws a number on its first lines, each with that number. */
type Read = (shown: readonly Shown[]) => Promise<{ at: number; says: number; bytes: number }[]>;
/** Closes the page, which a person has even while no window shows it, and the window. */
async function leaves(window: Window): Promise<void> {
  window.says({ type: "close" });
  await until("the page is closed", () => window.page() === null);
  window.close();
}
/** From each input to the first picture that shows it. */
async function echo(window: Window, read: Read): Promise<number[]> {
  window.says({ type: "open", url: at("/counts") });
  await window.is("the page that counts", ({ title, loading }) => title === "Counts" && !loading);
  await window.fits();
  window.got.length = 0;
  const sent: number[] = [];
  for (let n = 0; n < INPUTS; n++) {
    // a person's inputs come at their own times, not in step with the pictures
    await Bun.sleep(120 + n * 37 % 90);
    sent.push(Date.now());
    if (n % 2) window.key("a", "KeyA", 65); else window.says({ type: "pointer", do: "down", x: 0.5, y: 0.5, buttons: 1, clicks: 1 });
  }
  await until("the last input shows", async () => (await read(window.got.slice(-1)))[0]?.says === INPUTS);
  const seen = await read(window.got.splice(0));
  return sent.map((from, n) => seen.find(({ says }) => says > n)!.at - from);
}
/** So many pictures of a page that never rests: how many a second, how large, and how old each is as it comes. */
async function pace(window: Window, read: Read, count: number) {
  window.says({ type: "open", url: at("/moves") });
  await window.is("the page that moves", ({ title, loading }) => title === "Moves" && !loading);
  await window.fits();
  window.got.length = 0;
  await until(`${count} pictures`, () => window.got.length >= count);
  const seen = await read(window.got.splice(0, count));
  return { a_second: Math.round((count - 1) / (seen.at(-1)!.at - seen[0]!.at) * 10_000) / 10, kilobytes: Math.round(seen.reduce((sum, { bytes }) => sum + bytes, 0) / count / 1_024), age_ms: summarize(seen.map(({ at, says }) => at - BEGAN - says)) };
}
/** The terminal's key echo on a line of its own, as the new screens have it. */
async function typing(origin: string, path: string): Promise<number[]> {
  const socket = new WebSocket(`${origin.replace("http", "ws")}${path}/terminal?viewer=${crypto.randomUUID()}&columns=80&rows=24&fit=always`, { headers: { origin } } as never), took: number[] = [];
  let screen = "", frames = 0;
  socket.binaryType = "arraybuffer";
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
    if (typeof data === "string") return;
    screen += Buffer.from(data).toString("latin1");
    socket.send(JSON.stringify({ type: "seen", frames: ++frames }));
  };
  await until("the terminal's prompt", () => screen.includes("OVIS_BENCH>"));
  for (let n = 0; n < KEYS; n++) {
    // nobody types faster than that
    await Bun.sleep(40 + n * 13 % 40);
    screen = "";
    const from = performance.now(), letter = "abcdefgh"[n % 8]!;
    socket.send(new TextEncoder().encode(letter));
    const deadline = from + 5_000;
    while (!screen.includes(letter) && performance.now() < deadline) await Bun.sleep(1);
    assert.ok(screen.includes(letter), "the terminal shows the key");
    took.push(performance.now() - from);
  }
  socket.send(new TextEncoder().encode("\u0003"));
  socket.close(1000);
  return took;
}

const report = await withBrowser(undefined, (browser) => withLiveStack("page-far", (far) => withLiveStack("page-hub", async (hub) => {
  const reader = await (await appContext(browser)).newPage();
  await reader.goto(at("/second"));
  const read: Read = async (shown) => {
    pictures = shown.map(({ bytes }) => bytes);
    const numbers = await reader.evaluate(async ([count, bits]) => {
      const canvas = new OffscreenCanvas(1, 1), context = canvas.getContext("2d", { willReadFrequently: true })!, all: number[] = [];
      for (let n = 0; n < count!; n++) {
        const image = await createImageBitmap(await (await fetch(`/picture?n=${n}`)).blob());
        [canvas.width, canvas.height] = [image.width, 8];
        context.drawImage(image, 0, 0);
        let says = 0;
        for (let bit = 0; bit < bits!; bit++) if (context.getImageData(Math.floor((bit + 0.5) * image.width / bits!), 4, 1, 1).data[0]! > 127) says += 2 ** bit;
        all.push(says);
      }
      return all;
    }, [shown.length, BITS]);
    return shown.map(({ at, bytes }, n) => ({ at, says: numbers[n]!, bytes: bytes.length }));
  };
  const paneOf = async (stack: LiveStack): Promise<string> => (await stack.post<{ pane_id: string }>("/api/workspace/create", { cwd: stack.home, label: "bench", agent: null })).pane_id;
  const [here, there] = [await paneOf(hub), await paneOf(far)], path = `/v1/panes/${encodeURIComponent(here)}`;
  const { code: pairs } = await far.post<{ code: string }>("/api/devices/pair/start", {});
  const added = await fetch(`${hub.origin}/api/machines/address`, { method: "POST", headers: { origin: hub.origin, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, body: JSON.stringify({ address: far.origin, code: pairs, name: "Far" }) });
  const { machine } = await added.json() as { machine: { id: string } };
  const farPath = `/pc/${machine.id}/v1/panes/${encodeURIComponent(there)}`;
  await until("the other PC answers", async () => (await fetch(`${hub.origin}/pc/${machine.id}/v1/load`)).status === 200);

  const mine = await uses("on this PC", hub.origin, path);
  const theirs = await uses("on a PC of the list", hub.origin, farPath);

  const sdk = createOvisClient({ url: hub.origin });
  let driven: Awaited<ReturnType<typeof sdk.browser.control>>["driver"] | null = null;
  await check("an agent of the PC hears of no page that a person opened, and is let onto no line", async () => {
    assert.deepEqual(await sdk.browser.list(), []);
    for (const [origin, of] of [[hub.origin, path], [hub.origin, farPath], [far.origin, `/v1/panes/${encodeURIComponent(there)}`]] as const) assert.match(await look(origin, of, ROOM, { person: false }).then(() => "let in", (error: unknown) => String(error)), /403/);
    const pc = async (origin: string, before: string): Promise<Pc | undefined> => {
      const events = await fetch(`${origin}${before}/v1/events`), first = events.body!.getReader();
      let text = "";
      while (!text.includes("\n\n")) text += new TextDecoder().decode((await first.read()).value);
      await first.cancel();
      return (JSON.parse(text.slice(text.indexOf("{"), text.indexOf("\n\n"))) as { entities: Pc[] }).entities.find(({ kind }) => kind === "pc");
    };
    assert.deepEqual([(await pc(hub.origin, ""))?.browses, (await pc(hub.origin, `/pc/${machine.id}`))?.browses], [true, true]);
  });
  await check("given back it is offered to the agents of the PC, and one goes on in it as it was left", async () => {
    // what the page of the other PC told is counted no more
    heard = [];
    mine.press(100, 140);
    mine.says({ type: "text", text: "for the agent" });
    await until("the note is written", () => told("value").at(-1)?.text === "for the agent");
    mine.says({ type: "give" });
    await mine.is("it is nobody's", ({ taken, driven }) => !taken && !driven);
    await until("it is a panel", async () => (await sdk.browser.list()).length === 1);
    const [panel] = await sdk.browser.list();
    assert.equal(panel!.url, at("/"));
    const { driver } = await sdk.browser.control(panel!.id, here);
    driven = driver;
    await mine.is("an agent has it", ({ taken, driven }) => !taken && driven);
    const said = await driver.read();
    assert.ok(said.elements.some(({ selector }) => selector === "#note"), "the page they left");
    const tree = await driver.read({ accessibility: true }), city = /(@e\d+) combobox "City"/.exec(tree.snapshot ?? "")?.[1];
    assert.ok(city);
    assert.ok(!tree.snapshot?.includes("for the agent"));
    await driver.hover({ ref: city });
    await until("a hover without pressing", () => told("hover").length > 0);
    await driver.select({ ref: city }, "b");
    await until("the page hears the change", () => told("choice").at(-1)?.text === "b");
    await driver.read();
    assert.equal(await code(driver.select({ ref: city, snapshotId: tree.snapshot_id }, "a")), "browser_action_failed");
    // it counts by the page of the window, and a mouse that only goes over that is nothing to it
    const before = told("click").length;
    mine.says({ type: "pointer", do: "move", x: 0.1, y: 0.1, buttons: 0 });
    await driver.click("#go");
    await until("the agent's press", () => told("click").length > before);
    assert.deepEqual(told("click").slice(before).map(({ id }) => id), ["go"]);
    const png = Buffer.from((await driver.screenshot()).data, "base64");
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [700, 500]);
    await driver.click({ x: 50, y: 395 });
    await until("a press by its picture", () => told("click").length === before + 2);
    assert.deepEqual(told("click").at(-1)!.at, [50, 395]);
  });
  await check("a person who does something there has the page with that, and the agent, which waits, once they have left it alone", async () => {
    const driver = driven!, from = performance.now();
    mine.says({ type: "wheel", x: 0.5, y: 0.5, across: 0, down: 40 });
    await mine.is("it is theirs", ({ taken, driven }) => taken && driven);
    assert.equal(await code(driver.click("#go")), "browser_control_paused");
    const reads = driver.read();
    await mine.is("it waits for that", ({ waits }) => waits === true);
    await reads;
    const took = Math.round(performance.now() - from);
    await mine.is("it is the agent's again", ({ taken, waits }) => !taken && !waits);
    assert.ok(took > 2_500 && took < 4_000, `after ${took} ms`);
    // a press that lands in the middle of what the agent does comes there, and after it
    const before = told("click").length, scrolls = told("scroll").length, scrolling = code(driver.scroll(12_000));
    await until("the agent scrolls", () => told("scroll").length > scrolls);
    mine.press(50, 395);
    assert.equal(await scrolling, "browser_control_paused");
    await until("their press", () => told("click").length > before);
    mine.says({ type: "give" });
    await mine.is("the agent has it again", ({ taken }) => !taken);
    assert.deepEqual([await code(driver.scroll(-12_000)), await code(driver.scroll(-12_000))], ["browser_page_used", "ok"]);
    return `${took} ms after a turn of the wheel`;
  });
  await check("a person takes it in the middle of what the agent does, and it does nothing more until they give it back", async () => {
    const driver = driven!, watching = await look(hub.origin, path, ROOM, { watches: true });
    const scrolls = told("scroll").length, scrolling = code(driver.scroll(12_000));
    await until("the agent scrolls", () => told("scroll").length > scrolls);
    mine.says({ type: "take" });
    assert.equal(await scrolling, "browser_control_paused");
    await mine.is("it is theirs", ({ taken, driven }) => taken && driven);
    assert.deepEqual([await code(driver.read()), await code(driver.screenshot()), await code(driver.click("#go"))], Array(3).fill("browser_control_paused"));
    // one that only watches is told that somebody has it, and neither what it shows nor where it is
    await watching.is("somebody has it", ({ taken }) => taken);
    const { front: _, document: __, wide: ___, shared: ____, ...was } = mine.page()!;
    assert.deepEqual([watching.page(), watching.got.length, watching.words[0]], [{ loading: false, back: false, forward: false, taken: true, driven: true }, 0, { type: "page", uses: false, page: { ...was, taken: false } }]);
    watching.close();
    mine.says({ type: "give" });
    await mine.is("the agent has it again", ({ taken, driven }) => !taken && driven);
    assert.equal(await code(driver.read()), "ok");
  });
  await check("the page has the room of the window that is used, all of it is in the other one's picture, and without one the agent has its own", async () => {
    const wide = await look(hub.origin, path, { width: 1_100, height: 700, sharpness: 1.25 });
    await wide.fits();
    await until("the first window sees all of it", () => sizeOf(mine.got.at(-1)!.bytes).join() === "1375,875");
    keep("two-windows.jpg", mine);
    mine.says({ type: "take" });
    await mine.fits();
    mine.says({ type: "give" });
    await mine.is("the agent has it", ({ taken }) => !taken);
    mine.close();
    await until("the other one's again", () => sizeOf(wide.got.at(-1)!.bytes).join() === "1375,875");
    wide.close();
    await until("the agent's own size", async () => { const png = Buffer.from((await driven!.screenshot()).data, "base64"); return png.readUInt32BE(16) === 1_280 && png.readUInt32BE(20) === 800; });
  });
  await check("a window that is sized just as the agent takes a picture shows the page in that size", async () => {
    const window = await look(hub.origin, path, ROOM);
    await window.fits();
    for (let n = 0; n < SIZES; n++) {
      const picture = driven!.screenshot(), width = 680 - 20 * n;
      // now as it begins, now as it ends
      await Bun.sleep(6 * n);
      window.says({ type: "size", ...ROOM, width });
      await picture;
      // a picture of that size may have come before the page was set back
      await until(`the page is ${width} wide`, async () => {
        await driven!.click("#go");
        return told("click").at(-1)?.room?.join() === `${width},500,2`;
      });
      await until(`a picture ${width} wide`, () => sizeOf(window.got.at(-1)!.bytes).join() === `${2 * width},1000`);
    }
    window.close();
  });
  await check("a page a person has outlives its pane, and goes as they give it back", async () => {
    const window = await look(hub.origin, path, ROOM);
    window.says({ type: "take" });
    await window.is("it is theirs", ({ taken }) => taken);
    await hub.post("/api/workspace/create", { cwd: hub.home, label: "another", agent: null });
    await sdk.terminals.get(here).close();
    await until("the pane is gone", async () => !(await hub.snapshot()).panes.some(({ pane_id }) => pane_id === here));
    heard = [];
    window.says({ type: "reload" });
    await until("it goes on", () => told("here").length === 1);
    await window.is("it is there", ({ taken, loading }) => taken && !loading);
    window.says({ type: "give" });
    await until("it is gone", () => window.page() === null);
    window.close();
  });

  const pane = (await hub.snapshot()).panes[0]!.pane_id, again = `/v1/panes/${encodeURIComponent(pane)}`, echoes: Record<string, unknown> = {}, paces: Record<string, unknown> = {};
  await check("each input shows, a page that never rests is shown on, and a slow reader is sent the newest picture there is", async () => {
    const usual: Room = { width: 700, height: 800, sharpness: 1 }, sharp: Room = { ...usual, sharpness: 2 };
    for (const [name, of, room] of [["700x800", again, usual], ["700x800 at 2x", again, sharp], ["700x800 at 2x, a PC of the list", farPath, sharp]] as const) {
      const window = await look(hub.origin, of, room);
      echoes[name] = summarize(await echo(window, read));
      paces[name] = await pace(window, read, 60);
      await leaves(window);
    }
    for (const [name, of] of [["a reader of 400 ms", again], ["a reader of 400 ms, a PC of the list", farPath]] as const) {
      const window = await look(hub.origin, of, sharp, { slow: 400 });
      const pictures = paces[name] = await pace(window, read, 20);
      await leaves(window);
      // the one before it is shown first, for as long as that takes: what waits behind it is no older than that
      assert.ok(pictures.age_ms.median < 700, `${name}: its pictures are ${pictures.age_ms.median} ms old as they come`);
    }
  });
  const keys: Record<string, unknown> = {};
  await check("the terminal's keys show as before while a page that never rests is shown", async () => {
    keys["no page"] = summarize(await typing(hub.origin, again));
    const window = await look(hub.origin, again, { width: 700, height: 800, sharpness: 2 });
    window.says({ type: "open", url: at("/moves") });
    await window.is("the page that moves", ({ title }) => title === "Moves");
    keys["a page that never rests, 700x800 at 2x"] = summarize(await typing(hub.origin, again));
    await leaves(window);
  });
  theirs.close();
  await reader.close();
  return { checks, input_to_picture_ms: echoes, pictures: paces, typing_echo_ms: keys };
})));
await site.stop(true);
console.log(JSON.stringify(report, null, 2));
process.exit(report.checks.every((one) => one.ok) ? 0 : 1);
