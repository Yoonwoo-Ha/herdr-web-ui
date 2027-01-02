import { afterAll, afterEach, beforeEach, expect, it, jest } from "bun:test";
import type { BrowserInput, BrowserWord } from "../../../../packages/wire/v1.ts";
import { type Ask, BrowserLine, type Page } from "./browser-line.ts";

/** What the PC does with a new connection: greets it, lets it stand, or does not take it. */
let does: "greets" | "waits" | "refuses", sockets: Socket[], drawn: string[], /** The pictures that take no room any more. */ closed: string[], reads: (() => void)[] | null, types: string[], line: BrowserLine, stop: (() => void) | null;
const PAGE: Page = { url: "https://example.com/", title: "Example", loading: false, back: false, forward: false, taken: true, driven: false, front: "page" };
/** What it is while a window that it opened stands in front of it. */
const LOGIN: Page = { ...PAGE, url: "https://accounts.example/", front: "login", window: true };

/** The connection of the browser, with the PC behind it. */
class Socket {
  static readonly OPEN = 1;
  readyState = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  readonly heard: BrowserInput[] = [];
  /** What it was closed with here; null while it stands. */
  closed: number | undefined | null = null;
  readonly asked: URLSearchParams;
  constructor(url: string) {
    this.asked = new URL(url).searchParams;
    sockets.push(this);
    setTimeout(() => { if (does === "greets") this.says({ type: "page", uses: true, page: PAGE }); if (does === "refuses") this.cut(); });
  }
  says(word: BrowserWord): void { if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(word) }); }
  shows(name: string): void { this.onmessage?.({ data: new TextEncoder().encode(name).buffer }); }
  showsBytes(bytes: Uint8Array): void { this.onmessage?.({ data: bytes.buffer }); }
  send(said: string): void { this.heard.push(JSON.parse(said) as BrowserInput); }
  close(code?: number): void { this.closed ??= code; this.readyState = 3; }
  cut(): void { this.readyState = 3; this.onclose?.(); }
}
const last = (): Socket => sockets.at(-1)!;
/** So long goes by, and all that comes of it. */
async function after(ms: number): Promise<void> {
  for (let gone = 0; gone <= ms; gone += 50) { jest.advanceTimersByTime(gone > 0 ? 50 : 1); for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); }
}

const before = ["window", "document", "location", "WebSocket", "createImageBitmap"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
beforeEach(async () => {
  jest.useFakeTimers();
  [does, sockets, drawn, closed, reads, types] = ["greets", [], [], [], null, []];
  Object.assign(globalThis, {
    window: new EventTarget(), document: Object.assign(new EventTarget(), { hidden: false }), location: { origin: "http://desk.test" }, WebSocket: Socket,
    // the name of a picture stands in it
    createImageBitmap: async (picture: Blob) => { types.push(picture.type); const name = await picture.text(); if (reads) await new Promise<void>((done) => { reads!.push(done); }); return { name, close: () => { closed.push(name); } }; },
  });
  line = new BrowserLine("/v1/panes/p/browser");
  stop = line.start({ width: 600, height: 700, sharpness: 2 }, (picture) => { drawn.push((picture as unknown as { name: string }).name); });
  await after(0);
});
afterEach(() => { stop?.(); jest.useRealTimers(); });
// what was not there is not there again: another file asks for that
afterAll(() => { for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });
/** Blobs are read by the machine and not by the clock. */
const until = async (is: () => boolean): Promise<void> => { for (let turn = 0; turn < 2_000 && !is(); turn += 1) await new Promise((done) => { setImmediate(done); }); };
const hides = (hidden: boolean): void => { Object.assign(document, { hidden }); document.dispatchEvent(new Event("visibilitychange")); };

it("sends an address that was asked for before the PC was there once it is, and nothing else that was done without it", async () => {
  stop!();
  does = "waits";
  stop = line.start({ width: 600, height: 700, sharpness: 2 }, () => {});
  line.ask({ type: "open", url: "https://example.com/" });
  expect([line.ask({ type: "files", file: "3", files: ["/shop/cv.pdf"] }), line.say({ type: "text", text: "late" })]).toEqual([false, false]);
  expect(await line.copied()).toBeNull();
  line.size({ width: 500, height: 700, sharpness: 2 });
  last().says({ type: "page", uses: true, page: null });
  expect(last().heard).toEqual([{ type: "size", width: 500, height: 700, sharpness: 2 }, { type: "open", url: "https://example.com/" }]);
  // the same room is no news
  line.size({ width: 500, height: 700, sharpness: 2 });
  expect(last().heard.length).toBe(2);
});

it("does what they do in the page whoever has it, says so before only where the PC cannot see that, and has an older one take the page for them first", () => {
  const mouse = { type: "pointer", x: 0, y: 0, button: 0, clicks: 1 } as const, key = { type: "key", code: "KeyA", number: 65 } as const;
  const down = { ...mouse, do: "down", buttons: 1 } as const, up = { ...mouse, do: "up", buttons: 0 } as const, goes = { ...mouse, do: "move", buttons: 0 } as const, letter = { ...key, do: "down", key: "a" } as const, held = { ...key, do: "down", key: "Meta" } as const, lifted = { ...letter, do: "up" } as const;
  const wheel = { type: "wheel", x: 0, y: 0, across: 0, down: 1 } as const, opens = { type: "open", url: "https://example.com/next" } as const, beside = { ...opens, tab: "new" } as const;
  let joined = 0;
  stop!();
  line = new BrowserLine("/v1/panes/p/browser", () => { joined += 1; });
  stop = line.start({ width: 600, height: 700, sharpness: 2 }, () => {});
  /** What the PC hears of that, in a page that somebody else has. */
  const heard = (page: Partial<Page>, ...words: BrowserInput[]): string[] => {
    last().says({ type: "page", uses: true, page: { ...PAGE, taken: false, ...page } });
    last().heard.length = 0;
    for (const word of words) line.does(word);
    return last().heard.map((word) => "do" in word ? `${word.type} ${word.do}` : word.type);
  };
  const shared = { shared: true } as const;
  for (const [page, before] of [[shared, []], [{}, ["take"]]] as const) {
    for (const word of [down, letter, wheel, { type: "text", text: "a" }, { type: "copy", n: 1 }, { type: "reload" }, { type: "answer", dialog: "1", accept: true }] as const) expect([page, heard(page, word)]).toEqual([page, [...before, "do" in word ? `${word.type} ${word.do}` : word.type]]);
    // what begins nothing there, or goes beside it, takes it from nobody
    for (const word of [up, goes, held, lifted, beside, { type: "close_tab", tab: "1" }, { type: "read", note: "1" }, { type: "give" }] as const) expect([page, word, heard(page, word)]).toEqual([page, word, ["do" in word ? `${word.type} ${word.do}` : word.type]]);
    // it is theirs already
    expect(heard({ ...page, taken: true }, down, opens)).toEqual(["pointer down", "open"]);
  }
  expect([heard(shared, opens), heard({}, opens)]).toEqual([["use", "open"], ["take", "open"]]);

  // an address goes out once there is a connection, and so does that
  last().says({ type: "page", uses: true, page: { ...PAGE, ...shared, taken: false } });
  last().heard.length = 0;
  expect([line.ask(opens), last().heard.map(({ type }) => type)]).toEqual([true, ["use", "open"]]);

  // that they join an agent there is told once, until they do so again
  joined = 0;
  const driven = { ...shared, driven: true } as const;
  heard({ ...driven, taken: true }, down, up);
  heard(driven, goes, held, down, up, letter, lifted);
  expect(joined).toBe(1);
  heard({ ...driven, taken: true }, letter);
  heard(driven, wheel, wheel);
  heard(shared, down);
  expect(joined).toBe(2);
});

it("knows what the agent has done there: each act as it is by now, and on the next connection only what is told on that", async () => {
  const click = { n: 7, at: 1, kind: "click", name: "Go" } as const, over = { ...click, ends: "done" } as const, read = { n: 8, at: 2, kind: "read" } as const, acts = () => line.now().acts;
  last().says({ type: "acts", acts: [click] });
  last().says({ type: "act", act: over });
  last().says({ type: "act", act: read });
  expect(acts()).toEqual([over, read]);
  last().cut();
  await after(1_000);
  expect(acts()).toEqual([]);
  last().says({ type: "acts", acts: [read] });
  last().says({ type: "page", uses: true, page: null });
  expect(acts()).toEqual([]);
});

it("gives a field its files once there is a connection, and once more on the next one, for as long as it asks for them and the PC has not said what became of these", async () => {
  const says = (file?: string): void => last().says({ type: "page", uses: true, page: { ...PAGE, ...file && { file: { id: file, from: "jobs.example.com" } } } }), files = (file: string): Ask => ({ type: "files", file, files: ["/lent/cv.pdf"] });
  /** what is said on the next connection, on which that one asks, once `meanwhile` is done without any */
  const next = async (file: string, meanwhile?: () => void): Promise<BrowserInput[]> => { last().cut(); meanwhile?.(); await after(4_000); says(file); return last().heard; };
  does = "waits";
  says("1");
  line.ask(files("1"));
  expect([await next("1"), await next("1")]).toEqual([[files("1")], [files("1")]]);
  // it has them
  says();
  says("2");
  expect(await next("2")).toEqual([]);
  // it got none, and somebody picks others
  line.ask(files("2"));
  last().says({ type: "failed", why: "file" });
  expect(await next("2")).toEqual([]);
  expect(await next("2", () => { line.ask(files("2")); })).toEqual([files("2")]);
  // another one asks by then
  expect([await next("3"), await next("2")]).toEqual([[], []]);
});

it("tells that a field got none of the files it was given for as long as that one asks, and nothing of it once another one does", async () => {
  const says = (file?: string): void => last().says({ type: "page", uses: true, page: { ...PAGE, ...file && { file: { id: file, from: "jobs.example.com" } } } }), files = (file: string): Ask => ({ type: "files", file, files: [`/lent/${file}.pdf`] });
  const fails = (file?: string): void => last().says({ type: "failed", why: "file", ...file && { file } }), failed = () => line.now().failed;
  // it asks no more while it is given them, and does again once it got none, whichever of the two is heard first
  for (const heard of [[(): void => says("1"), (): void => fails("1")], [(): void => fails("1"), (): void => says("1")]]) {
    says("1");
    line.ask(files("1"));
    says();
    for (const hears of heard) hears();
    expect(failed()).toBe("file");
  }
  // told, and then another one asks
  says("2");
  expect(failed()).toBeNull();
  // told only then
  line.ask(files("2"));
  says("3");
  fails("2");
  expect(failed()).toBeNull();
  // told once that one was given its own, which go out once more all the same where the connection is lost
  line.ask(files("3"));
  fails("2");
  expect(failed()).toBeNull();
  last().cut();
  does = "waits";
  await after(4_000);
  says("3");
  expect(last().heard).toEqual([files("3")]);
  // and once that has them
  says();
  fails("2");
  expect(failed()).toBeNull();
  // an older PC does not say which it was: it is taken for the one that was given files last
  says("4");
  line.ask(files("4"));
  says("5");
  fails();
  expect(failed()).toBeNull();
  line.ask(files("5"));
  fails();
  expect(failed()).toBe("file");
  // that the page does not answer is no matter of a field
  last().says({ type: "failed", why: "stuck" });
  says("6");
  expect(failed()).toBe("stuck");
});

it("names where the page was sent until it has left, or rests there after all, and no longer than the connection that this went out on", async () => {
  const to = "https://example.com/next", opens = (): boolean => line.ask({ type: "open", url: to }), says = (page: Partial<Page>): void => last().says({ type: "page", uses: true, page: { ...PAGE, ...page } });
  opens();
  says({ loading: true });
  expect(line.now().sent).toBe(to);
  says({ url: to, loading: true });
  expect(line.now().sent).toBeNull();
  // it still loaded what was there, and then a file came
  says({ loading: true });
  opens();
  says({ loading: false });
  expect(line.now().sent).toBe(to);
  says({ loading: true });
  says({ loading: false });
  expect(line.now().sent).toBeNull();
  // it may not have come there, also where nobody reads that the connection was lost
  opens();
  last().cut();
  expect(line.now().sent).toBeNull();
  await after(100);
  expect([sockets.length, line.now().lost, line.now().sent]).toEqual([2, false, null]);
  // the one that waits for a connection goes out on it, wherever the page is by then
  does = "refuses";
  last().cut();
  opens();
  await after(5_000);
  expect(line.now()).toMatchObject({ lost: true, page: PAGE, sent: to });
  does = "waits";
  await after(4_000);
  says({ url: "https://example.com/other" });
  expect([last().heard, line.now().sent]).toEqual([[{ type: "open", url: to }], to]);
  last().cut();
  expect(line.now().sent).toBeNull();
});

it("comes back by itself as the same viewer, and calls the connection lost only where that takes longer than a moment", async () => {
  does = "waits";
  last().cut();
  await after(900);
  expect([sockets.length, line.now().lost]).toEqual([2, false]);
  last().says({ type: "page", uses: true, page: PAGE });
  await after(3_000);
  expect(line.now().lost).toBe(false);
  // the PC is off: it is asked less and less often
  does = "refuses";
  await after(3_000);
  last().cut();
  await after(20_000);
  expect(line.now()).toMatchObject({ lost: true, page: PAGE });
  expect(sockets.length).toBeLessThan(11);
  does = "greets";
  await after(4_000);
  expect(line.now().lost).toBe(false);
  expect(new Set(sockets.map(({ asked }) => asked.get("viewer"))).size).toBe(1);
  // one that greets and ends each time is not asked without end
  const { length } = sockets;
  for (let gone = 0; gone < 20_000; gone += 50) { last().cut(); await after(50); }
  expect(sockets.length - length).toBeLessThan(11);
});

it("asks a PC that has said nothing for long whether it is there, and takes it for gone where it does not answer", async () => {
  await after(9_000);
  expect(last().heard).toEqual([{ type: "there" }]);
  last().says({ type: "page", uses: true, page: PAGE });
  await after(5_000);
  expect(sockets.length).toBe(1);
  await after(9_000);
  expect(sockets.length).toBe(2);
  expect(sockets[0]!.closed).toBeUndefined();
});

it("is told that somebody leaves, and not of a connection that another one follows", async () => {
  window.dispatchEvent(new Event("online"));
  expect([sockets.length, sockets[0]!.closed]).toEqual([2, undefined]);
  // what still comes on the one before is nothing any more
  sockets[0]!.says({ type: "failed", why: "gone" });
  expect(line.now().failed).toBeNull();
  await after(0);
  stop!();
  stop = null;
  expect(last().closed).toBe(1000);
  await after(20_000);
  expect(sockets.length).toBe(2);
});

it("draws the newest picture, passes over those that came while one was read, and says how many there were", async () => {
  reads = [];
  for (const name of ["one", "two", "three"]) last().shows(name);
  await until(() => reads!.length === 1);
  reads.shift()!();
  await until(() => reads!.length === 1);
  expect([drawn, last().heard, line.now().drawn]).toEqual([["one"], [{ type: "seen", frames: 1 }], PAGE]);
  reads.shift()!();
  await until(() => drawn.length === 2);
  await after(0);
  expect([drawn, last().heard]).toEqual([["one", "three"], [{ type: "seen", frames: 1 }, { type: "seen", frames: 3 }]]);
  // one of a page that is gone by now
  last().shows("late");
  await until(() => reads!.length === 1);
  last().says({ type: "page", uses: true, page: null });
  reads.shift()!();
  await until(() => last().heard.length === 3);
  expect([drawn.length, line.now().drawn]).toEqual([2, null]);
  // that the page has another address by now takes none back: it may draw nothing after that
  last().says({ type: "page", uses: true, page: PAGE });
  last().shows("item");
  await until(() => reads!.length === 1);
  last().says({ type: "page", uses: true, page: { ...PAGE, url: "https://example.com/item" } });
  reads.shift()!();
  await until(() => last().heard.length === 4);
  // but it is known where it was then
  expect([drawn.at(-1), line.now().drawn]).toEqual(["item", PAGE]);
  // nor is one that waited there while the page went on a picture of where it is now
  last().says({ type: "page", uses: true, page: { ...PAGE, url: "https://example.com/next", title: "Next", pictured: PAGE.url } });
  last().shows("behind");
  await until(() => reads!.length === 1);
  reads.shift()!();
  await until(() => last().heard.length === 5);
  expect([drawn.at(-1), line.now().page?.url, line.now().drawn]).toEqual(["behind", "https://example.com/next", { ...PAGE, title: undefined, pictured: PAGE.url }]);
  // or of one that nobody shows any more
  last().shows("last");
  await until(() => reads!.length === 1);
  const { length } = closed;
  stop!();
  stop = null;
  reads.shift()!();
  await until(() => closed.length > length);
  expect([drawn.length, closed.at(-1)]).toEqual([4, "last"]);
});

it("uses the WebP MIME type for a WebP picture", async () => {
  last().showsBytes(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]));
  await until(() => types.length === 1);
  expect(types).toEqual(["image/webp"]);
});

it("tells of each picture once it is drawn, also of one of the same page", async () => {
  const told: string[] = [], over = line.watch(() => { told.push(drawn.at(-1)!); });
  for (const name of ["one", "scrolled"]) { last().shows(name); await until(() => drawn.at(-1) === name); }
  await until(() => told.length === 2);
  over();
  last().shows("more");
  await until(() => drawn.at(-1) === "more");
  expect(told).toEqual(["one", "scrolled"]);
});

it("shows nothing any more of what a window stands in front of that has drawn nothing yet", async () => {
  last().shows("page");
  await until(() => line.now().drawn !== null);
  reads = [];
  last().shows("late");
  await until(() => reads!.length === 1);
  last().shows("later");
  last().says({ type: "page", uses: true, page: { ...LOGIN, blank: true } });
  expect(line.now()).toMatchObject({ page: { blank: true }, drawn: null });
  reads.shift()!();
  await until(() => last().heard.length === 3);
  expect([drawn, reads.length, line.now().drawn]).toEqual([["page"], 0, null]);
  last().says({ type: "page", uses: true, page: LOGIN });
  last().shows("window");
  await until(() => reads!.length === 1);
  reads.shift()!();
  await until(() => line.now().drawn !== null);
  expect([drawn, line.now().drawn]).toEqual([["page", "window"], LOGIN]);
});

it("says whose picture is drawn, and not of what the last one is that came, nor what stands in front by now", async () => {
  const shows = async (page: Page, name: string): Promise<void> => {
    last().says({ type: "page", uses: true, page });
    last().shows(name);
    await until(() => reads!.length === 1);
  }, draws = async (): Promise<void> => { const { length } = drawn; reads!.shift()!(); await until(() => drawn.length > length); };
  reads = [];
  await shows(PAGE, "page");
  // where nothing is drawn yet there is nothing that somebody could mean
  expect([line.seen(), await line.copied(), last().heard]).toEqual([null, null, []]);
  await draws();
  expect(line.seen()).toEqual({ front: "page" });
  await shows(LOGIN, "login");
  expect(line.seen()).toEqual({ front: "page" });
  // the connection is lost as it is still being read, and it closes before there is another one: it is all that they see
  last().cut();
  await draws();
  expect(line.seen()).toEqual({ front: "login" });
  await after(100);
  expect([sockets.length, line.now().page?.front, line.now().drawn?.front, line.seen()]).toEqual([2, "page", "login", { front: "login" }]);
  void line.copied();
  expect(last().heard).toEqual([{ type: "copy", n: 2, front: "login" }]);
  await shows(PAGE, "again");
  await draws();
  expect(line.seen()).toEqual({ front: "page" });
  // another page has come there, which nobody sees yet
  await shows({ ...PAGE, document: "first" }, "first");
  await draws();
  await shows({ ...PAGE, document: "next" }, "next");
  expect(line.seen()).toEqual({ front: "page", document: "first" });
  await draws();
  expect(line.seen()).toEqual({ front: "page", document: "next" });
  // an older PC names nothing, and is told nothing of that
  await shows({ ...PAGE, front: undefined }, "older");
  await draws();
  expect(line.seen()).toEqual({ front: undefined });
  // and it tells what is marked there only to who has the page
  last().says({ type: "page", uses: true, page: { ...PAGE, front: undefined, taken: false } });
  last().heard.length = 0;
  void line.copied();
  expect(last().heard.map(({ type }) => type)).toEqual(["take", "copy"]);
});

it("has the PC send on where a window came in front of pictures that nobody had seen", async () => {
  hides(true);
  for (const name of ["one", "two"]) last().shows(name);
  last().says({ type: "page", uses: true, page: { ...LOGIN, blank: true } });
  expect(last().heard).toEqual([{ type: "visibility", hidden: true }, { type: "seen", frames: 2 }]);
  // it is said once, and the next one again when that is drawn
  last().says({ type: "page", uses: true, page: { ...LOGIN, title: "Another", blank: true } });
  last().shows("window");
  hides(false);
  await until(() => drawn.length === 1);
  await after(0);
  expect([drawn, last().heard]).toEqual([["window"], [{ type: "visibility", hidden: true }, { type: "seen", frames: 2 }, { type: "visibility", hidden: false }, { type: "seen", frames: 3 }]]);
});

it("has the PC send on where a picture could not be read, and shows nothing for it", async () => {
  Object.assign(globalThis, { createImageBitmap: async () => { throw new Error("no picture"); } });
  last().shows("broken");
  await until(() => last().heard.length === 1);
  expect([drawn, line.now().drawn, last().heard]).toEqual([[], null, [{ type: "seen", frames: 1 }]]);
});

it("draws nothing where nobody sees it, and has a new connection when somebody comes back after long", async () => {
  hides(true);
  last().shows("one");
  await after(1_000);
  expect([drawn, last().heard]).toEqual([[], [{ type: "visibility", hidden: true }]]);
  hides(false);
  await until(() => drawn.length === 1);
  await after(0);
  expect([sockets.length, last().heard]).toEqual([1, [{ type: "visibility", hidden: true }, { type: "visibility", hidden: false }, { type: "seen", frames: 1 }]]);
  hides(true);
  await after(60_000);
  hides(false);
  expect(sockets.length).toBe(2);
});

it("draws nothing either while its tab is not open, whether or not the window is there, and goes on once both are", async () => {
  line.sees(true);
  expect(last().heard).toEqual([]);
  line.sees(false);
  last().shows("one");
  hides(true);
  hides(false);
  await after(1_000);
  expect([drawn, last().heard.some((word) => word.type === "visibility" && !word.hidden)]).toEqual([[], false]);
  line.sees(true);
  await until(() => drawn.length === 1);
  await after(0);
  expect([sockets.length, last().heard.slice(-2)]).toEqual([1, [{ type: "visibility", hidden: false }, { type: "seen", frames: 1 }]]);
  // the window was away for a moment, and the tab for long: nobody has asked after the connection since
  line.sees(false);
  await after(60_000);
  hides(true);
  hides(false);
  expect(sockets.length).toBe(1);
  line.sees(true);
  expect(sockets.length).toBe(2);
});

it("says on a connection that it makes while its tab is not open that nobody sees it, so that the PC opens no page again for it before somebody does (#9007)", async () => {
  const hidden = (): string | null => last().asked.get("hidden");
  expect(hidden()).toBeNull();
  line.sees(false);
  last().cut();
  await after(1_000);
  expect([sockets.length, hidden()]).toEqual([2, "1"]);
  line.sees(true);
  expect(last().heard.at(-1)).toEqual({ type: "visibility", hidden: false });
  last().cut();
  await after(1_000);
  expect([sockets.length, hidden()]).toEqual([3, null]);
});

/** Something is there to be seen, without which nobody copies. */
async function drawsOne(): Promise<void> {
  last().shows("page");
  await until(() => drawn.length === 1);
  await after(0);
  last().heard.length = 0;
}

it("gives each copy its own answer, and none where the PC says nothing or cannot", async () => {
  await drawsOne();
  const [one, two] = [line.copied(), line.copied()];
  expect(last().heard).toEqual([{ type: "copy", n: 1, front: "page" }, { type: "copy", n: 2, front: "page" }]);
  last().says({ type: "copied", n: 1, text: "one" });
  last().says({ type: "copied", n: 2, text: "" });
  expect([await one, await two]).toEqual(["one", ""]);
  const late = line.copied();
  await after(1_700);
  expect(await late).toBeNull();
  // it comes after all, and is not that of the next one; nor is it that one's end where something else cannot be done
  const next = line.copied();
  last().says({ type: "copied", n: 3, text: "late" });
  last().says({ type: "failed", why: "stuck" });
  last().says({ type: "copied", n: 4, text: "next" });
  expect(await next).toBe("next");
  const lost = line.copied();
  last().cut();
  expect(await lost).toBeNull();
});

it("waits for no copy any more once it has its answer, or its box goes", async () => {
  await drawsOne();
  const timers = jest.getTimerCount(), answered = line.copied();
  expect(jest.getTimerCount()).toBe(timers + 1);
  last().says({ type: "copied", n: 1, text: "one" });
  expect([await answered, jest.getTimerCount()]).toEqual(["one", timers]);
  const left = line.copied();
  stop!();
  stop = null;
  expect([await left, jest.getTimerCount()]).toEqual([null, 0]);
});

it("says what could not be done until somebody goes on, and that the page does not answer until it does", async () => {
  const press = { type: "key", do: "down", key: "a", code: "KeyA", number: 65 } as const;
  last().says({ type: "failed", why: "browser", name: "Brave" });
  expect(line.now()).toMatchObject({ failed: "browser", browser: "Brave" });
  last().says({ type: "failed", why: "full" });
  expect(line.now()).toMatchObject({ failed: "full", browser: undefined });
  line.say({ type: "pointer", do: "move", x: 0, y: 0, buttons: 0 });
  expect(line.now().failed).toBe("full");
  line.say(press);
  expect(line.now().failed).toBeNull();
  last().says({ type: "failed", why: "failed" });
  line.ask({ type: "reload" });
  expect(line.now().failed).toBeNull();
  last().says({ type: "failed", why: "stuck" });
  line.say(press);
  expect(line.now().failed).toBe("stuck");
  last().shows("one");
  await until(() => drawn.length === 1);
  await after(0);
  expect(line.now().failed).toBeNull();
});
