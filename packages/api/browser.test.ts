import { expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserInput, BrowserWord, PageEnded, Piece } from "../wire/v1.ts";
import { type Beside, Browsers, type Deed, type Pages, type Room } from "./browser.ts";
import { createNext, type Host } from "./index.ts";
import type { Runtime } from "./runtime.ts";
import type { Handed } from "./upload.ts";

const PAGE = { url: "https://example.com/", title: "Example", loading: false, back: false, forward: false, taken: false, driven: true };
/** One that a person has, with that in front of it: itself, or a window that it opened. */
const shows = (front: string) => ({ page: { ...PAGE, taken: true, front, ...front !== "page" && { window: true as const } } });
const picture = (size = 10): Uint8Array => new Uint8Array(size);
/** An answer comes a few turns later. */
const answered = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
/** What was done, and in which of the page's windows where one was named. */
type Done = [pane: string, deed: Deed, within?: string];

/** The page beside `p`, which another window still knows as `before`, whoever has it, and what the windows here had done with it. */
function host(first: Partial<Beside> | null = {}) {
  let now: Beside | null = first && { id: "one", held: false, page: PAGE, picture: null, ...first }, changed = (): void => {}, waiting: (() => void)[] | undefined;
  const sizes: [string, Room | null][] = [], looked: string[] = [], deeds: Done[] = [], hands: object[] = [], taken = (): Promise<void> | undefined => waiting && new Promise((done) => { waiting!.push(done); });
  let over: PageEnded | undefined;
  const files = { has: true, waits: undefined as Promise<boolean> | undefined, given: [] as [string, string, readonly string[]][], gone: [] as string[], over: (): void => {} };
  const congested: string[] = [];
  const pages: Pages = {
    of: (pane) => pane === "p" || pane === "before" ? now : null,
    listen: (hear) => { changed = hear; },
    size: async (page, room) => { sizes.push([page, room]); await taken(); },
    looked: (pages, narrow) => { congested.splice(0, congested.length, ...narrow); const now = [...pages].join(); if (now !== looked.at(-1)) looked.push(now); },
    does: async (pane, deed, by, within) => { hands.push(by); deeds.push(within === undefined ? [pane, deed] : [pane, deed, within]); await taken(); return deed.type === "open" ? { type: "failed", why: "address" } : deed.type === "copy" ? { type: "copied", n: deed.n, text: "marked" } : undefined; },
    gives: async (pane, file, paths, over) => { files.given.push([pane, file, paths]); files.over = over; return files.waits ?? files.has; },
    left: () => [],
    ended: (pane) => pane === "p" ? over : undefined,
  };
  const handed = async (pane: string, path: string): Promise<Handed> => { if (path.includes("secret")) throw new Error("Nobody is given that"); return { path: `${pane}:${path}`, gone: () => { files.gone.push(path); } }; };
  return {
    browsers: new Browsers(pages, handed), sizes, deeds, congested,
    /** Which pages somebody looked at, each time that was another. */ looked,
    /** With whose mouse and keyboard each of those was done. */ hands,
    /** The files that the page was given, whether it `has` them, or `waits` until that is known, and those that are not needed any more: it is told so of all of the last ones with `over`. */ files,
    /** Its browser takes nothing any more, but for so many as it `takes` then, the oldest first. */
    stops: (): void => { waiting = []; },
    takes: async (count = Infinity): Promise<void> => { for (const done of waiting!.splice(0, count)) done(); await answered(); },
    /** The last one there is over, for that reason. */
    ends: async (why: PageEnded): Promise<void> => { now = null; over = why; changed(); await Promise.resolve(); },
    /** The page is another one now, and whoever listens has heard of it. */
    is: async (next: Partial<Beside> | null): Promise<void> => { now = next && { id: "one", held: false, page: PAGE, picture: null, ...now, ...next }; changed(); await Promise.resolve(); },
  };
}

/** A window that shows it. */
function open(browsers: Browsers, viewer: string, { width = 700, height = 800, sharpness = 2, ...more }: Partial<Room> & { watches?: "1"; hidden?: "1"; may?: boolean; pane?: string } = {}) {
  const words: BrowserWord[] = [], pictures: Uint8Array[] = [], closed: (number | undefined)[] = [];
  const { may = true, pane = "p", ...asked } = more, query = new URLSearchParams({ viewer, width: `${width}`, height: `${height}`, sharpness: `${sharpness}`, ...asked });
  const wired = browsers.connect(pane, query, may);
  if (!wired) throw new Error("It was not let in");
  wired.bind({ send: (message) => void (typeof message === "string" ? words.push(JSON.parse(message) as BrowserWord) : pictures.push(message)), close: (code) => { closed.push(code); } });
  return { words, pictures, closed, wired, says: (word: BrowserInput) => wired.message(JSON.stringify(word)) };
}
const room = (width: number, height = 800, sharpness = 2): Room => ({ width, height, sharpness });
const moves = (x: number, buttons = 0) => ({ type: "pointer", do: "move", x, y: 0, buttons }) as const, turns = (down: number) => ({ type: "wheel", x: 0, y: 0, across: 1, down }) as const;
const presses = (what: "down" | "up") => ({ type: "pointer", do: what, x: 0.5, y: 0.5, buttons: what === "down" ? 1 : 0, clicks: 1 }) as const, writes = (text: string) => ({ type: "text", text }) as const;
const composes = (text: string) => ({ type: "composing", text }) as const, strikes = (what: "down" | "up", again?: true) => ({ type: "key", do: what, key: "a", code: "KeyA", number: 65, ...again && { again } }) as const;
/** Each of these is done by somebody who sees that. */
const seeing = (front: string, ...words: BrowserInput[]): BrowserInput[] => words.map((word) => ({ ...word, front }));
/** What was done there, in short: where the mouse was, how far the wheel went, and the words themselves. */
const brief = (deeds: Done[]) => deeds.map(([, deed]) => deed.type === "pointer" ? `${deed.do} ${deed.x}` : deed.type === "wheel" ? `wheel ${deed.across} ${deed.down}` : deed.type === "text" ? deed.text : deed.type);
/** Also in which of its windows, and what each key did. */
const placed = (deeds: Done[]) => deeds.map((done) => `${done[2] ?? "in front"}: ${done[1].type === "key" ? `key ${done[1].again ? "again" : done[1].do}` : done[1].type === "composing" ? `${done[1].text}…` : brief([done])[0]}`);

it("tells what the page is now, at first and whenever it is another one, and that there is none", async () => {
  const { browsers, is } = host(null), one = open(browsers, "a");
  expect(one.words).toEqual([{ type: "page", uses: true, page: null }]);
  await is({});
  await is({});
  await is({ page: { ...PAGE, loading: true } });
  await is(null);
  expect(one.words.slice(1)).toEqual([{ type: "page", uses: true, page: PAGE }, { type: "page", uses: true, page: { ...PAGE, loading: true } }, { type: "page", uses: true, page: null }]);
  expect(open(browsers, "b", { pane: "another" }).words).toEqual([{ type: "page", uses: true, page: null }]);
});

it("says beside an empty panel why the last page is over that was in the person's own Chrome, to whoever may use it, until there is another one", async () => {
  const { browsers, is, ends } = host(), one = open(browsers, "a"), watches = open(browsers, "b", { may: false }), why = { chrome: "macbook", why: "closed" } as const;
  await ends(why);
  const later = open(browsers, "c"), beside = open(browsers, "d", { pane: "another" });
  await is({});
  expect(one.words).toEqual([{ type: "page", uses: true, page: PAGE }, { type: "page", uses: true, page: null, ended: why }, { type: "page", uses: true, page: PAGE }]);
  expect([later.words[0], beside.words[0]]).toEqual([{ type: "page", uses: true, page: null, ended: why }, { type: "page", uses: true, page: null }]);
  expect(watches.words).toEqual([{ type: "page", uses: false, page: PAGE }, { type: "page", uses: false, page: null }, { type: "page", uses: false, page: PAGE }]);
});

it("lowers motion quality only for a page whose active viewers are all congested", async () => {
  using _clock = spyOn(performance, "now").mockImplementation(() => 0);
  const { browsers, is, congested } = host({ picture: picture() }), slow = open(browsers, "slow"), fast = open(browsers, "fast");
  open(browsers, "watches", { watches: "1" });
  for (let frames = 1; frames <= 3; frames++) {
    slow.says({ type: "seen", frames, stood: true });
    await is({ picture: picture() });
  }
  expect(congested).toEqual([]);
  fast.says({ type: "visibility", hidden: true });
  expect(congested).toEqual(["one"]);
  fast.says({ type: "visibility", hidden: false });
  expect(congested).toEqual([]);
  fast.wired.close(1000);
  expect(congested).toEqual(["one"]);
  for (let frames = 4; frames <= 15; frames++) {
    slow.says({ type: "seen", frames });
    await is({ picture: picture() });
  }
  expect(congested).toEqual([]);
});

it("sends whoever reads slowly the newest picture, and never more than two that are not shown yet", async () => {
  // each is answered at once: on a far line there would be more
  using _clock = spyOn(performance, "now").mockImplementation(() => 0);
  const { browsers, is } = host({ picture: picture(1) }), one = open(browsers, "a"), sizes = () => one.pictures.map(({ length }) => length);
  for (const size of [2, 3, 4, 5]) await is({ picture: picture(size) });
  expect(sizes()).toEqual([1, 2]);
  one.says({ type: "seen", frames: 1 });
  expect(sizes()).toEqual([1, 2, 5]);
  // it can not have shown more than came, and says nothing new
  one.says({ type: "seen", frames: 9 });
  one.says({ type: "seen", frames: 1 });
  await is({ picture: picture(6) });
  expect(sizes()).toEqual([1, 2, 5]);
  one.says({ type: "seen", frames: 3 });
  expect(sizes()).toEqual([1, 2, 5, 6]);
  // one that is there already does not come again
  one.says({ type: "seen", frames: 4 });
  await is({ page: { ...PAGE, title: "Another" } });
  expect(sizes()).toEqual([1, 2, 5, 6]);
});

it("has no large picture wait behind another one, for which the host would close the connection", async () => {
  using _clock = spyOn(performance, "now").mockImplementation(() => 0);
  const { browsers, is } = host({ picture: picture(400_000) }), one = open(browsers, "a");
  await is({ picture: picture(300_000) });
  expect(one.pictures).toHaveLength(1);
  one.says({ type: "seen", frames: 1 });
  // however large it is, one alone goes
  await is({ picture: picture(900_000) });
  one.says({ type: "seen", frames: 2 });
  expect(one.pictures.map(({ length }) => length)).toEqual([400_000, 300_000, 900_000]);
});

it("gives the page the room of the window that was opened or used last", async () => {
  const { browsers, sizes, is } = host(), sized = async () => { await answered(); return sizes.splice(0); }, a = open(browsers, "a", { width: 700 });
  // one that knows its pane by another name shows the same page
  const b = open(browsers, "b", { width: 500, pane: "before" });
  expect(await sized()).toEqual([["one", room(700)], ["one", room(500)]]);
  // to look, to be made larger and to have the mouse pass over it is no use of it, and nor is what the page does
  a.says({ type: "seen", frames: 0 });
  a.says({ type: "there" });
  a.says({ type: "size", ...room(720) });
  a.says({ type: "pointer", do: "move", x: 0.5, y: 0.5, buttons: 0 });
  await is({ page: { ...PAGE, title: "Another" } });
  expect(await sized()).toEqual([]);
  a.says({ type: "pointer", do: "down", x: 0.5, y: 0.5, buttons: 1 });
  expect(await sized()).toEqual([["one", room(720)]]);
  a.says({ type: "size", ...room(730) });
  expect(await sized()).toEqual([["one", room(730)]]);
  // the one before it has it again, and with the last one it goes
  a.wired.close(1000);
  expect(await sized()).toEqual([["one", room(500)]]);
  b.wired.close(1000);
  expect(await sized()).toEqual([["one", null]]);
});

it("gives it to another page of the pane too, and takes it from the one before", async () => {
  const { browsers, sizes, is } = host(null), sized = async () => { await answered(); return sizes.splice(0); };
  open(browsers, "a");
  expect(await sized()).toEqual([]);
  await is({ id: "one" });
  expect(await sized()).toEqual([["one", room(700)]]);
  await is({ id: "two" });
  expect(await sized()).toEqual([["one", null], ["two", room(700)]]);
  await is(null);
  expect(await sized()).toEqual([["two", null]]);
});

it("keeps the place of a window whose connection was lost, and tells it all anew when it is back", async () => {
  const { browsers, sizes, is } = host({ picture: picture(1) }), a = open(browsers, "a", { width: 700 });
  open(browsers, "b", { width: 500 });
  a.says({ type: "pointer", do: "down", x: 0, y: 0, buttons: 1 });
  await answered();
  sizes.length = 0;
  a.wired.close();
  await answered();
  expect(sizes).toEqual([]);
  await is({ picture: picture(2) });
  const back = open(browsers, "a", { width: 710 });
  await answered();
  expect(sizes).toEqual([["one", room(710)]]);
  expect([back.words, back.pictures.map(({ length }) => length)]).toEqual([[{ type: "page", uses: true, page: PAGE }], [2]]);
  // nothing that still comes on a connection counts once another one has followed it
  const again = open(browsers, "a", { width: 720 });
  expect(back.closed).toEqual([1000]);
  back.says({ type: "size", ...room(100) });
  back.wired.close(1000);
  await answered();
  expect(sizes.at(-1)).toEqual(["one", room(720)]);
  again.says({ type: "there" });
  expect(again.words).toHaveLength(2);
});

it("does what a person says there, and tells the one who asked why it could not", async () => {
  const { browsers, deeds } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says({ type: "use" });
  one.says({ type: "open", url: "nowhere" });
  one.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  other.says({ type: "copy", n: 7 });
  one.wired.message("not a word");
  one.wired.message(JSON.stringify({ type: "another word" }));
  one.wired.message(new Uint8Array([1]));
  await answered();
  expect(deeds).toEqual([["p", { type: "use" }], ["p", { type: "open", url: "nowhere" }], ["p", { type: "key", do: "down", key: "a", code: "KeyA", number: 65 }], ["p", { type: "copy", n: 7 }]]);
  expect([one.words.slice(1), other.words.slice(1)]).toEqual([[{ type: "failed", why: "address" }], [{ type: "copied", n: 7, text: "marked" }]]);
});

it("gives the page all of the files that somebody picked for it, or none, and says so to them alone", async () => {
  const { browsers, files } = host(), one = open(browsers, "a"), other = open(browsers, "b"), gives = async (...paths: string[]): Promise<void> => { one.says({ type: "files", file, files: paths }); await answered(); };
  let file = "2";
  // pressed twice, before it has them or after: it is given them once, and nobody is told that it did not take them
  await Promise.all([gives("a.pdf", "/b.pdf"), gives("a.pdf", "/b.pdf")]);
  await gives("a.pdf", "/b.pdf");
  expect([files.given.splice(0), files.gone, one.words.length]).toEqual([[["p", "2", ["p:a.pdf", "p:/b.pdf"]]], [], 1]);
  files.over();
  expect(files.gone.splice(0)).toEqual(["a.pdf", "/b.pdf"]);
  file = "3";
  // one of them cannot be had, and then the page does not take them
  await gives("a.pdf", "secret", "c.pdf");
  expect([files.given, files.gone.splice(0)]).toEqual([[], ["a.pdf"]]);
  files.has = false;
  await gives("a.pdf");
  expect([files.given.splice(0).length, files.gone]).toEqual([1, ["a.pdf"]]);
  // it has none all the same where that was all that they wanted
  await gives();
  expect(files.given).toEqual([["p", "3", []]]);
  expect([one.words.slice(1), other.words.length]).toEqual([Array(2).fill({ type: "failed", why: "file", file: "3" }), 1]);
});

it("names the field that got none of its files, and knows still what another one was given meanwhile", async () => {
  const { browsers, files } = host(), one = open(browsers, "a"), gives = async (file: string, path: string): Promise<void> => { one.says({ type: "files", file, files: [path] }); await answered(); };
  const slow = Promise.withResolvers<boolean>();
  files.waits = slow.promise;
  await gives("1", "a.pdf");
  files.waits = undefined;
  await gives("2", "b.pdf");
  slow.resolve(false);
  await answered();
  // pressed twice
  await gives("2", "b.pdf");
  expect([files.given.map(([, file]) => file), one.words.slice(1), files.gone]).toEqual([["1", "2"], [{ type: "failed", why: "file", file: "1" }], ["a.pdf"]]);
});

it("says which page somebody looks at, for as long as a window here shows it", async () => {
  const { browsers, looked, is } = host(), a = open(browsers, "a"), b = open(browsers, "b");
  a.wired.close(1000);
  // of another pane, which has none, and of one who is told nothing of what is on it
  open(browsers, "c", { pane: "q" });
  open(browsers, "d", { watches: "1" });
  expect(looked).toEqual(["one"]);
  await is({ id: "two" });
  expect(looked).toEqual(["one", "two"]);
  // a connection that was lost shows nothing, though its window may come back to its place
  b.wired.close();
  expect(looked).toEqual(["one", "two", ""]);
  open(browsers, "b");
  expect(looked).toEqual(["one", "two", "", "two"]);
});

it("shows a page to who gives no room for it, and leaves that the size it has", async () => {
  const { browsers, sizes, is } = host(), picture = new Uint8Array([1]);
  await is({ picture });
  const glance = (query: string) => {
    const pictures: unknown[] = [], wired = browsers.connect("p", new URLSearchParams(query), true);
    wired?.bind({ send: (message: string | Uint8Array) => { if (typeof message !== "string") pictures.push(message); }, close: () => {} });
    return wired && pictures;
  };
  expect(glance("viewer=phone")).toEqual([picture]);
  open(browsers, "window");
  glance("viewer=another");
  expect([sizes, glance("viewer=half&width=700")]).toEqual([[["one", room(700)]], null]);
});

it("gives a page a file of somebody's own device, sent as one for a message is, and one of the folder of its pane, but no key", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "page-files-"))), shop = join(root, "shop"), state = join(root, "ovis"), until = async (is: () => boolean): Promise<void> => { while (!is()) await Bun.sleep(5); };
  try {
    for (const folder of [shop, state]) mkdirSync(folder);
    for (const name of ["cv.pdf", ".env"]) writeFileSync(join(shop, name), name);
    const given: (readonly string[])[] = [], words: BrowserWord[] = [], over: (() => void)[] = [];
    const pages: Pages = { of: () => ({ id: "one", held: true, page: PAGE, picture: null }), listen: () => {}, size: async () => {}, does: async () => undefined, left: () => [], gives: async (_, __, paths, gone) => { given.push(paths); over.push(gone); return true; } };
    const runtime = { kind: "herdr", running: async (pane: string) => { if (pane !== "p") throw new Error("It is gone"); return { folder: shop }; } } as unknown as Runtime, host = { usage: () => false, hidden: () => null, order: () => [], kept: [], others: () => [], muted: () => false, finish: () => undefined, pages } as unknown as Host;
    const next = createNext(runtime, state, host), sends = async (from: typeof next, at: number, text: string, of = "of-one-file") => { const answer = (await from.fetch(new Request(`http://pc/v1/panes/p/browser/pieces?${new URLSearchParams({ name: "이력서.pdf", of, by: "w", size: "6", at: `${at}` })}`, { method: "POST", body: text })))!; return answer.ok ? await answer.json() as Piece : answer.status; };
    const says = async (pane: string, ...files: string[]): Promise<void> => {
      const wired = next.socket(new URL(`http://pc/v1/panes/${pane}/browser?viewer=a&width=700&height=800&sharpness=1`), true)!, before = given.length + words.length;
      wired.bind({ send: (message) => { const word = JSON.parse(String(message)) as BrowserWord; if (word.type === "failed") words.push(word); }, close: () => {} });
      wired.message(JSON.stringify({ type: "files", file: "3", files } satisfies BrowserInput));
      await until(() => given.length + words.length > before);
      wired.close();
    };
    expect(await sends(next, 0, "one")).toEqual({ there: 3 });
    const { path = "" } = await sends(next, 3, "two") as Piece;
    expect([path.startsWith(state), path.endsWith("이력서.pdf"), readFileSync(path, "utf8")]).toEqual([true, true, "onetwo"]);
    await says("p", path, "cv.pdf");
    expect(given.splice(0)).toEqual([[path, join(shop, "cv.pdf")]]);
    // nobody has it a second time, nor by its path what Ovis keeps there
    await says("p", path);
    await says("p", ".env");
    expect([given, words.splice(0)]).toEqual([[], Array(2).fill({ type: "failed", why: "file", file: "3" })]);
    over[0]!();
    await until(() => !existsSync(path));
    expect(existsSync(join(shop, "cv.pdf"))).toBe(true);
    // a page may be there after its terminal: a whole path is one all the same
    await says("gone", join(shop, "cv.pdf"));
    await says("gone", "cv.pdf");
    expect([given, words.length]).toEqual([[[join(shop, "cv.pdf")]], 1]);
    // what is there of several waits for the rest of them, however slow that comes
    jest.useFakeTimers();
    const { path: first = "" } = await sends(next, 0, "onetwo", "several-0") as Piece;
    for (const at of [0, 1, 2]) {
      jest.advanceTimersByTime(9 * 60_000);
      await sends(next, at, "o", "several-1");
    }
    jest.useRealTimers();
    given.length = 0;
    await says("p", first);
    expect(given).toEqual([[first]]);
    // a PC that shows no pages takes no files for them
    expect(await sends(createNext(runtime, state, { ...host, pages: undefined } as unknown as Host), 0, "one")).toBe(404);
  } finally { jest.useRealTimers(); rmSync(root, { recursive: true, force: true }); }
});

it("does what somebody begins in the one that they say they saw, and nowhere once another one stands in front of that", async () => {
  const { browsers, deeds, is } = host(shows("page")), one = open(browsers, "a"), all = [presses("down"), strikes("down"), composes("ㅎ"), turns(1)], ends = [moves(0.2, 1), presses("up"), strikes("down", true), strikes("up"), writes("한")];
  const does = async (...words: BrowserInput[]): Promise<string[]> => { for (const word of words) one.says(word); await answered(); return placed(deeds.splice(0)); };
  await is(shows("window"));
  // what they saw has another one in front of it, or was one that has closed; nor does what never began there go on
  for (const front of ["page", "another"]) expect(await does(...seeing(front, ...all, ...ends))).toEqual([]);
  expect(await does(...seeing("window", ...all), ...ends)).toEqual(["down 0.5", "key down", "ㅎ…", "wheel 1 1", "move 0.2", "up 0.5", "key again", "key up", "한"].map((did) => `window: ${did}`));
  // where they point and where they go is what they see next
  expect(await does(moves(0.3), { type: "reload" })).toEqual(["in front: move 0.3", "in front: reload"]);
  // an older client does not say what they saw
  expect(await does(...all, ...ends)).toEqual(["down 0.5", "key down", "ㅎ…", "wheel 1 1", "move 0.2", "up 0.5", "key again", "key up", "한"].map((did) => `window: ${did}`));
});

it("has what somebody began in one of its windows go on and end there, whichever stands in front by then, also where the connection was lost meanwhile", async () => {
  const { browsers, deeds, is } = host(shows("page")), first = open(browsers, "a");
  for (const word of seeing("page", presses("down"), strikes("down"), composes("ㅎ"))) first.says(word);
  await is(shows("window"));
  for (const word of [moves(0.2, 1), strikes("down", true), ...seeing("page", composes("하"))]) first.says(word);
  first.wired.close();
  const again = open(browsers, "a");
  // the button came up with the connection, over nothing
  for (const word of [presses("up"), strikes("up"), strikes("up"), ...seeing("page", composes("한"), writes("한"))]) again.says(word);
  await answered();
  expect(placed(deeds.splice(0))).toEqual(["down 0.5", "key down", "ㅎ…", "move 0.2", "key again", "하…", "up -1", "key up", "한…", "한"].map((did) => `page: ${did}`));
  // it has ended there, and the next one is meant for what they see by now
  for (const word of [...seeing("page", writes("late")), ...seeing("window", composes("ㄱ"), composes(""), writes("Kim"))]) again.says(word);
  expect(placed(deeds.splice(0))).toEqual(["window: ㄱ…", "window: …", "window: Kim"]);
  // of an older client a word goes on where it began, too
  again.says(composes("ㄴ"));
  await is(shows("page"));
  for (const word of [composes("나"), writes("나"), writes("Lee")]) again.says(word);
  expect(placed(deeds)).toEqual(["window: ㄴ…", "window: 나…", "window: 나", "page: Lee"]);
});

it("has a button come up where it went down, whoever else has pressed the same one in another window since", async () => {
  const { browsers, deeds, hands, is } = host(shows("page")), one = open(browsers, "a"), other = open(browsers, "b");
  for (const word of seeing("page", presses("down"))) one.says(word);
  await is(shows("window"));
  // two buttons are down in it: the mouse is where the last one went down
  for (const word of [...seeing("window", presses("down"), { ...presses("down"), button: 2, buttons: 3 }), moves(0.6, 3)]) other.says(word);
  await answered();
  one.says(moves(0.7, 1));
  await answered();
  one.says(presses("up"));
  other.says(presses("up"));
  // and as its window goes
  other.wired.close();
  expect(placed(deeds)).toEqual(["page: down 0.5", "window: down 0.5", "window: down 0.5", "window: move 0.6", "page: move 0.7", "page: up 0.5", "window: up 0.5", "window: up -1"]);
  // each has a mouse of its own
  expect(hands.map((by) => hands.indexOf(by))).toEqual([0, 1, 1, 1, 0, 0, 1, 1]);
});

it("has a password go nowhere that was pasted over the picture of a window that has closed since, whatever was lost with the connection", async () => {
  const { browsers, deeds, is } = host({ ...shows("page"), picture: picture(1), drawnIn: "page" }), one = open(browsers, "a");
  one.says({ type: "seen", frames: 1 });
  await is({ ...shows("login"), picture: picture(2), drawnIn: "login" });
  // they see it, and the PC does not hear that they do
  one.wired.close();
  await is({ ...shows("page"), picture: picture(3), drawnIn: "page" });
  const again = open(browsers, "a");
  for (const word of [...seeing("login", writes("secret")), ...seeing("page", writes("mine"))]) again.says(word);
  expect(placed(deeds)).toEqual(["page: mine"]);
});

it("begins another word where that is meant, though the end of the last one was lost, and none of before they gave the page back", async () => {
  const { browsers, deeds, is } = host(shows("page")), one = open(browsers, "a"), does = (...words: BrowserInput[]): string[] => { for (const word of words) one.says(word); return placed(deeds.splice(0)); };
  expect(does(...seeing("page", composes("ㅎ")))).toEqual(["page: ㅎ…"]);
  await is(shows("window"));
  expect(does(...seeing("window", composes("ㄱ"), writes("가")))).toEqual(["window: ㄱ…", "window: 가"]);
  expect(does(...seeing("window", composes("ㄴ")))).toEqual(["window: ㄴ…"]);
  await is({ page: PAGE });
  await is(shows("page"));
  expect(does(composes("ㄷ"))).toEqual(["page: ㄷ…"]);
});

it("turns the wheel in the window that they saw, and counts what is turned in another one apart from that", async () => {
  const { browsers, deeds, is, stops, takes } = host(shows("page")), one = open(browsers, "a");
  stops();
  for (const word of seeing("page", turns(1), turns(2), turns(3))) one.says(word);
  await is(shows("window"));
  for (const word of [...seeing("page", turns(100)), ...seeing("window", turns(10), turns(20))]) one.says(word);
  for (let left = 0; left < 3; left++) await takes();
  expect(placed(deeds)).toEqual(["page: wheel 1 1", "page: wheel 2 5", "window: wheel 2 30"]);
});

it("copies what is marked in the one that they saw", async () => {
  const { browsers, deeds, is } = host(shows("page")), one = open(browsers, "a");
  await is(shows("window"));
  for (const word of [...seeing("page", { type: "copy", n: 1 }), { type: "copy", n: 2 } as const]) one.says(word);
  expect(placed(deeds)).toEqual(["page: copy", "in front: copy"]);
});

it("sends no picture of what a window has come in front of since", async () => {
  const { browsers, is } = host({ ...shows("page"), picture: picture(1), drawnIn: "page" }), one = open(browsers, "a"), { page } = shows("window");
  // drawn just before it came, and nobody was sent it yet
  await is({ picture: picture(2), page });
  expect([one.words.at(-1), one.pictures.length]).toEqual([{ type: "page", uses: true, page }, 1]);
  await is({ picture: picture(3), drawnIn: "window" });
  expect(one.pictures.map(({ length }) => length)).toEqual([1, 3]);
});

it("sends no picture of a page that has gone on to whoever comes only then, and those who are there whatever is drawn", async () => {
  const before = { ...PAGE, document: "a" }, next = { ...before, url: "https://example.com/next", pictured: PAGE.url }, { browsers, is } = host({ picture: picture(1), page: before }), one = open(browsers, "a");
  await is({ page: next, past: true });
  const two = open(browsers, "b"), sent = () => [one, two].map(({ pictures }) => pictures.map(({ length }) => length));
  // of the page before, as far as anybody knows
  await is({ picture: picture(2) });
  expect([sent(), two.words]).toEqual([[[1, 2], []], [{ type: "page", uses: true, page: next }]]);
  one.says({ type: "seen", frames: 2 });
  await is({ picture: picture(3), past: undefined, page: { ...PAGE, url: next.url, document: "b" } });
  expect(sent()).toEqual([[1, 2, 3], [3]]);
});

it("says that what is in front has drawn nothing yet, and sends the picture of before once more when that is there again", async () => {
  const before = picture(3), { browsers, is } = host({ picture: before }), one = open(browsers, "a"), watches = open(browsers, "b", { may: false }), window = { ...PAGE, window: true as const };
  await is({ picture: null, page: { ...window, blank: true } });
  await is({ picture: before, page: PAGE });
  expect([one.words.map((word) => word.type === "page" && word.page), one.pictures]).toEqual([[PAGE, { ...window, blank: true }, PAGE], [before, before]]);
  // whoever sees none hears nothing of that
  expect(watches.words.map((word) => word.type === "page" && word.page)).toEqual([PAGE, window, PAGE]);
});

it("lets a device that only watches hear of the page, with no picture of it, and not where it is while a person has it", async () => {
  const { browsers, sizes, deeds, files, is } = host({ picture: picture(), page: { ...PAGE, shared: true, wide: 700 } });
  for (const [viewer, watching] of [["a", { may: false }], ["b", { watches: "1" }]] as const) {
    const { words, pictures, says } = open(browsers, viewer, watching);
    for (const type of ["take", "use"] as const) says({ type });
    says({ type: "size", ...room(100) });
    says({ type: "open", url: "https://example.com/" });
    says({ type: "files", file: "9", files: ["a.pdf"] });
    says({ type: "read", note: "4" });
    await is({ held: true, page: { ...PAGE, shared: true, taken: true, waits: true, shape: "pointer", dialog: { id: "7", kind: "alert", from: "example.com", says: "Your balance is 30" }, pick: { id: "8", kind: "list", x: 0, y: 0, width: 0.1, height: 0.1, value: "0", options: [{ label: "Main account" }] }, file: { id: "9", from: "example.com", takes: ".pdf" }, note: { id: "4", kind: "saved", name: "statement.pdf", folder: "~/Downloads" } }, picture: picture() });
    // the last picture is still of where the person was
    await is({ held: false, page: { ...PAGE, pictured: "https://example.com/of-the-person", document: "of-the-person" } });
    const { url: _, title: __, ...rest } = PAGE;
    expect(words).toEqual([{ type: "page", uses: false, page: PAGE }, { type: "page", uses: false, page: { ...rest, taken: true } }, { type: "page", uses: false, page: PAGE }]);
    expect(pictures).toEqual([]);
  }
  expect([sizes, deeds, files.given]).toEqual([[], [], []]);
});

it("tells a device that only watches nothing of a window that the page opens while a person has it, nor on what way it is", async () => {
  const mine: Beside["page"] = { ...shows("page").page, back: true }, window: Beside["page"] = shows("window").page, { url: _, title: __, ...rest } = PAGE, { browsers, is } = host({ held: true, page: mine }), one = open(browsers, "a", { may: false });
  for (const page of [{ ...window, loading: true }, { ...window, forward: true }, { ...mine, loading: true }, mine]) await is({ page });
  expect(one.words).toEqual([{ type: "page", uses: false, page: { ...rest, taken: true } }]);
  // given back with it, the page is the agent's, and may be watched
  await is({ held: false, page: { ...window, taken: false } });
  expect(one.words.slice(1)).toEqual([{ type: "page", uses: false, page: { ...PAGE, window: true } }]);
});

it("is left when the right to it ends", async () => {
  const { browsers, sizes, deeds } = host();
  let end = (): void => {};
  const wired = browsers.connect("p", new URLSearchParams({ viewer: "a", width: "700", height: "800", sharpness: "1" }), true, (ends) => { end = ends; return () => {}; })!;
  wired.bind({ send: () => {}, close: () => {} });
  end();
  wired.message(JSON.stringify({ type: "take" }));
  await answered();
  expect([sizes.at(-1), deeds]).toEqual([["one", null], []]);
});

it("has the moves, the turns of the wheel and the sizes that wait for the page's browser be one, and no other word", async () => {
  const { browsers, sizes, deeds, stops, takes } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  await answered();
  sizes.length = 0;
  stops();
  for (const width of [710, 720, 730]) other.says({ type: "size", ...room(width) });
  for (const x of [0.1, 0.2, 0.3]) one.says(moves(x));
  for (const down of [10, -3, 5]) other.says(turns(down));
  expect([brief(deeds), sizes]).toEqual([["move 0.1"], [["one", room(710)]]]);
  // what is pressed or written goes at once, and after them
  other.says(presses("down"));
  for (const text of ["a", "b"]) other.says(writes(text));
  expect(brief(deeds.splice(0))).toEqual(["move 0.1", "move 0.3", "wheel 3 12", "down 0.5", "a", "b"]);
  for (const x of [0.4, 0.5]) other.says(moves(x, 1));
  expect(deeds).toEqual([]);
  await takes();
  expect([brief(deeds), sizes]).toEqual([["move 0.5"], [["one", room(710)], ["one", room(730)]]]);
});

it("has a move wait only so long for one that the page's browser does not take", async () => {
  const { browsers, deeds, stops } = host(), one = open(browsers, "a"), from = performance.now();
  stops();
  one.says(moves(0.1));
  one.says(moves(0.2));
  for (let tries = 0; tries < 300 && deeds.length < 2; tries++) await Bun.sleep(10);
  expect(brief(deeds)).toEqual(["move 0.1", "move 0.2"]);
  // a clock that counts whole milliseconds may show one less
  expect(performance.now() - from).toBeGreaterThanOrEqual(498);
});

it("has the answer to a dialog wait for nothing, as the page stands still until it comes, nor that somebody has read a note", async () => {
  const { browsers, deeds, stops } = host({ picture: picture() }), one = open(browsers, "a"), answer = { type: "answer", dialog: "7", accept: true, text: "" } as const, read = { type: "read", note: "4" } as const;
  one.says({ type: "seen", frames: 1 });
  stops();
  for (let n = 0; n < 2_001; n++) one.says(writes("a"));
  one.says(answer);
  one.says(read);
  await answered();
  expect([one.words.at(-1), deeds.length, deeds.slice(-2)]).toEqual([{ type: "failed", why: "stuck" }, 2_002, [["p", answer], ["p", read]]]);
});

it("takes no more than so many words for a page whose browser takes none, from all who use it together, says so, and goes on once half of them are done", async () => {
  const { browsers, deeds, stops, takes } = host(), one = open(browsers, "a"), other = open(browsers, "b");
  one.says(presses("down"));
  await answered();
  stops();
  for (let n = 0; n < 2_000; n++) (n % 2 ? one : other).says(writes("a"));
  expect([deeds.length, one.words.length, other.words.length]).toEqual([2_001, 1, 1]);
  other.says(writes("too much"));
  other.says({ type: "key", do: "down", key: "a", code: "KeyA", number: 65 });
  expect([deeds.length, one.words.length, other.words.splice(1)]).toEqual([2_001, 1, [{ type: "failed", why: "stuck" }, { type: "failed", why: "stuck" }]]);
  // where it is sent and who has it waits for none of that, and a button that is down comes up
  one.says(presses("up"));
  one.says({ type: "reload" });
  for (const type of ["give", "take"] as const) other.says({ type });
  expect(brief(deeds.splice(0).slice(2_001))).toEqual(["up 0.5", "reload", "give", "take"]);
  await takes(990);
  other.says(writes("not yet"));
  await takes(20);
  other.says(writes("again"));
  expect([brief(deeds), other.words.splice(1)]).toEqual([["again"], [{ type: "failed", why: "stuck" }]]);
});

it("takes no more letters than so many either, however few words they are", async () => {
  const { browsers, deeds, stops, takes } = host(), one = open(browsers, "a"), long = writes("a".repeat(100_000));
  stops();
  for (let n = 0; n < 12; n++) one.says(long);
  one.says({ type: "open", url: "https://example.com/" });
  expect([deeds.length, one.words.splice(1).length]).toEqual([10, 3]);
  await takes();
  one.says(long);
  expect([deeds.length, one.words.slice(1)]).toEqual([11, [{ type: "failed", why: "address" }]]);
});

it("lets go of a button that a window held down as it went, and presses nothing by that", async () => {
  const gone = { type: "pointer", do: "up", x: -1, y: -1, button: 0, buttons: 0, clicks: 0 }, does = (deeds: Done[]) => deeds.splice(0).map(([, deed]) => deed);
  for (const goes of ["is lost", "leaves", "is followed by another one", "sees the page given back"] as const) {
    const { browsers, deeds, stops } = host(), one = open(browsers, "a"), other = open(browsers, "b");
    stops();
    one.says(presses("down"));
    one.says(moves(0.6, 1));
    one.says(moves(0.7, 1));
    if (goes === "is lost") one.wired.close();
    else if (goes === "leaves") one.wired.close(1000);
    else if (goes === "sees the page given back") other.says({ type: "give" });
    else open(browsers, "a");
    // after the last place where the mouse was
    expect(does(deeds).slice(2), goes).toMatchObject([{ do: "move", x: 0.7 }, gone, ...goes === "sees the page given back" ? [{ type: "give" }] : []]);
    // and once is enough
    one.wired.close(1000);
    expect(does(deeds), goes).toEqual([]);
  }
  const { browsers, deeds } = host(), one = open(browsers, "a");
  one.says(presses("down"));
  one.says(presses("up"));
  one.wired.close();
  expect(brief(deeds)).toEqual(["down 0.5", "up 0.5"]);
});

it("lets nobody in who does not say who looks and with what room", () => {
  const { browsers } = host(), asks = (query: Record<string, string>) => browsers.connect("p", new URLSearchParams(query), true) !== null, all = { viewer: "a", width: "700", height: "800", sharpness: "1.25" };
  expect([asks(all), asks({ width: "700", height: "800", sharpness: "1" }), asks({ ...all, width: "0" }), asks({ ...all, height: "99999" }), asks({ ...all, sharpness: "0" }), asks({ ...all, width: "7.5" })]).toEqual([true, false, false, false, false, false]);
});

it("tells whoever uses the page what its agent does there, each thing once, and all of it so far to one that comes later", async () => {
  const click = { n: 1, at: 5, kind: "click", name: "Go" } as const, over = { ...click, ends: "done" } as const, next = { n: 2, at: 9, kind: "read" } as const;
  const { browsers, is } = host({ acts: [] }), one = open(browsers, "a"), watches = open(browsers, "b", { watches: "1" }), said = (of: typeof one) => of.words.filter(({ type }) => type !== "page");
  const begun = [click];
  await is({ acts: begun });
  await is({ acts: begun, picture: picture() });
  await is({ acts: [over] });
  await is({ acts: [over, next] });
  expect(said(one)).toEqual([{ type: "act", act: click }, { type: "act", act: over }, { type: "act", act: next }]);
  expect(said(open(browsers, "c"))).toEqual([{ type: "acts", acts: [over, next] }]);
  expect(said(watches)).toEqual([]);
  // its agent begins the same page anew, in one go: nothing of before stays
  const anew = { n: 3, at: 12, kind: "navigate" } as const;
  await is({ acts: [anew] });
  expect(said(one).at(-1)).toEqual({ type: "acts", acts: [anew] });
  await is({ id: "two", acts: [] });
  expect(said(one).at(-1)).toEqual({ type: "acts", acts: [] });
});

it("says beside which panes somebody sees the page, or would, and tells them that it could not be opened again", async () => {
  let panes: () => ReadonlyMap<string, (why: { type: "failed"; why: "browser"; name?: string }) => void> = () => new Map();
  const pages: Pages = { of: () => null, listen: () => {}, size: async () => {}, does: async () => undefined, left: () => [], gives: async () => false, shows: (given) => { panes = given as typeof panes; } };
  const browsers = new Browsers(pages, async (path) => ({ path })), seen = (): string[] => [...panes().keys()];
  // one that may only watch is shown nothing, and a tab behind another one is seen by nobody
  open(browsers, "watches", { pane: "watched", watches: "1" });
  open(browsers, "may not", { pane: "watched", may: false });
  const behind = open(browsers, "behind", { hidden: "1" });
  expect(seen()).toEqual([]);
  behind.says({ type: "visibility", hidden: false });
  expect(seen()).toEqual(["p"]);
  const other = open(browsers, "other");
  panes().get("p")!({ type: "failed", why: "browser", name: "Chrome" });
  for (const one of [behind, other]) expect(one.words.at(-1)).toEqual({ type: "failed", why: "browser", name: "Chrome" });
  behind.says({ type: "visibility", hidden: true });
  other.wired.close();
  expect(seen()).toEqual([]);
});
