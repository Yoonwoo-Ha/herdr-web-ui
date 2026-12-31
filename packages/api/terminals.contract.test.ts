import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { unpacker } from "../wire/unpack.ts";
import type { TerminalQuery, TerminalWord, ViewerWord } from "../wire/v1.ts";
import { ask } from "./ask.ts";
import { HERDR, type Live, LIVE, LIVE_ON_WINDOWS, until } from "./live.fixture.ts";
import { Terminals } from "./terminals.ts";
import { Turns } from "./turns.ts";

/** ctrl+b, which is herdr's own key, in kitty's way: pressed, as the Korean letter on it, let go of, with Caps Lock on, with its letter as text. And in xterm's. */
const KEYS = ["\x1b[98;5u", "\x1b[12640::98;5u", "\x1b[98;5:3u", "\x1b[98;69u", "\x1b[12640::98;5;12640u", "\x1b[27;5;98~"];

type Say = Extract<TerminalWord, { type: "screen" }>;

/** Somebody who looks at a terminal, and says so long after each part to have seen it, or `together` with those that came meanwhile: what it is told, and what was printed since its last whole screen began. */
function look(terminals: Terminals, pane: string, query: Partial<Record<keyof TerminalQuery, string>> = {}, types = true, seesAfterMs = 0, together = false) {
  let waits = false, silent = false;
  const words: TerminalWord[] = [], decoder = new TextDecoder(), unpack = query.packed ? unpacker() : (bytes: Uint8Array) => bytes;
  const seen = { words, text: "", bytes: 0, frames: Number(query.seen ?? 0), closed: undefined as number | undefined };
  let refuse = (): void => {};
  const wired = terminals.connect(pane, new URLSearchParams({ viewer: crypto.randomUUID(), columns: "90", rows: "30", ...query }), types, (end) => { refuse = end; return () => {}; })!;
  const say = (word: ViewerWord): void => wired.message(JSON.stringify(word));
  wired.bind({
    send(message) {
      const word = typeof message === "string" ? JSON.parse(message) as TerminalWord : null;
      if (word) words.push(word);
      if (word?.type === "here" && !word.goes_on) seen.frames = 0;
      if (word?.type === "screen") seen.text = "";
      if (typeof message !== "string") {
        seen.text += decoder.decode(unpack(message), { stream: true });
        seen.bytes += message.length;
      }
      if (word && word.type !== "screen" && word.type !== "shown" || silent) return;
      const frames = ++seen.frames;
      if (together && waits) return;
      waits = true;
      if (together) setTimeout(() => { waits = false; say({ type: "seen", frames: seen.frames }); }, seesAfterMs);
      else if (seesAfterMs) setTimeout(() => say({ type: "seen", frames }), seesAfterMs);
      else say({ type: "seen", frames });
    },
    close: (code) => { seen.closed = code; },
  });
  const typed = (): number | null | undefined => words.map((word) => word.type === "here" ? word.typed : word.type === "typed" ? word.bytes : undefined).findLast((bytes) => bytes !== undefined);
  return {
    words, say, typed, get mark() { return words.find((word) => word.type === "here")!.mark; }, get text() { return seen.text; }, get bytes() { return seen.bytes; }, get closed() { return seen.closed; }, get frames() { return seen.frames; },
    /** The size of its last screen, once that is whole. */
    size: () => until(() => words.at(-1)?.type === "screen" ? undefined : words.findLast((word): word is Say => word.type === "screen"), Boolean).then((size) => size && `${size.columns}x${size.rows}`),
    type: (text: string) => wired.message(new TextEncoder().encode(text)),
    /** herdr goes over blank cells instead of printing them. */
    shows: (text: string) => until(() => Bun.stripANSI(seen.text).replace(/\s/g, ""), (shown) => shown.includes(text.replace(/\s/g, ""))),
    /** Nothing arrives there any more, which nobody here knows. */
    dies: () => { silent = true; },
    leave: () => wired.close(1000), lose: () => wired.close(), refuse: () => refuse(),
  };
}

// herdr-core is there with OVIS_TEST_HC_BIN
for (const { name, here, start } of [...LIVE, LIVE_ON_WINDOWS]) describe.skipIf(!here)(name, () => {
  let live: Live, turns: Turns, terminals: Terminals;
  const typedInto: string[] = [];
  beforeAll(async () => {
    live = await start();
    turns = new Turns();
    terminals = new Terminals(live.runtime, turns, (pane) => { typedInto.push(pane); });
  });
  afterAll(() => live[Symbol.asyncDispose]());
  const shell = (): Promise<string> => live.open(live.root, ["sh"]);
  /** Said in each greeting there. */
  const own = name === LIVE_ON_WINDOWS.name ? { console: true } as const : {};

  it("shows a whole screen and what follows, and types every byte as it is", async () => {
    const pane = await shell();
    await using _ = { [Symbol.asyncDispose]: async () => one.leave() };
    const one = look(terminals, pane, { fit: "always" });
    expect(await one.size()).toBe("90x30");
    expect(one.words.slice(0, 3)).toEqual([{ type: "here", mark: one.mark, typed: null, goes_on: false, types: true, ...own }, { type: "screen", columns: 90, rows: 30, yours: true }, { type: "shown" }]);
    expect(typedInto).not.toContain(pane);
    const start = "stty size; stty raw -echo; printf '\\033[?2004h'; exec env LC_ALL=C cat -v\r";
    one.type(start);
    await one.shows("30 90 ");
    expect(typedInto).toContain(pane);
    await Bun.sleep(200);
    // ctrl+b is herdr's own key, and `q` after it would leave
    for (const part of ["\x02", "q", "\x1b[A", "가", "\x03", "\x1b[200~a\rb\x1b[201~", "\x1b[200~c\x02d\x1b[201~\x02", ...KEYS, "!"]) one.type(part);
    // herdr is told it by its Latin name
    await one.shows(`^Bq^[[AM-jM-0M-^@^C^[[200~a^Mb^[[201~^[[200~c^Bd^[[201~^B${KEYS.map((key) => (name === "herdr" ? key.replace("12640::", "").replace(";12640u", "u") : key).replace("\x1b", "^[")).join("")}!`);
    expect(one.typed()).toBe(new TextEncoder().encode(`${start}\x02q\x1b[A가\x03\x1b[200~a\rb\x1b[201~\x1b[200~c\x02d\x1b[201~\x02${KEYS.join("")}!`).length);
  }, 30_000);

  // herdr-core tells the screen that the program asked, which then sends them so itself
  it.skipIf(name === "herdr-core")("presses an arrow the way the program asked for, where it was typed, and shows the end of the pane", async () => {
    const pane = await shell(), one = look(terminals, pane, { fit: "always" });
    await one.size();
    one.type("seq 100; stty raw -echo; printf '\\033[?1hrea''dy'; exec cat -v\r");
    await one.shows("100ready");
    await ask(live.socket, "pane.scroll", { pane_id: pane, offset_from_bottom: 20 });
    one.type("\x1b[A");
    await one.shows("ready^[OA");
    for (const part of ["a", "\x1b[D", "b", "\x1b[C", "\x1b", "\x1b[B", "c"]) one.type(part);
    await one.shows("ready^[OAa^[ODb^[OC^[^[OBc");
    one.leave();
  }, 30_000);

  it("gives a program that asks for the mouse its clicks and the wheel", async () => {
    const pane = await shell(), one = look(terminals, pane, { fit: "always" });
    await one.size();
    one.type("stty raw -echo; printf '\\033[?1002h\\033[?1006h'; exec cat -v\r");
    await until(() => one.typed(), Boolean);
    await Bun.sleep(300);
    const reports = ["[<0;5;3M", "[<32;6;3M", "[<0;6;3m", "[<64;5;3M", "[<65;5;3M"];
    // one that somebody only writes about is text
    for (const part of [...reports.map((report) => `\x1b${report}`), "[<0;1;1M"]) one.type(part);
    await one.shows(`${reports.map((report) => `^[${report}`).join("")}[<0;1;1M`);
    one.leave();
  }, 30_000);

  it("keeps the size of who is there when somebody else looks or types, and gives it back when who wanted another leaves", async () => {
    const pane = await shell();
    const own = { viewer: "pc", columns: "120", rows: "40", fit: "alone" } as const, before = look(terminals, pane, own);
    let pc = before;
    expect(await pc.size()).toBe("120x40");
    const phone = look(terminals, pane, { columns: "50", rows: "20", fit: "alone" });
    expect(await phone.size()).toBe("120x40");
    expect([pc.words[1], phone.words[1]]).toMatchObject([{ yours: true }, { yours: false }]);
    phone.type("stty size\r");
    await Promise.all([pc.shows("40 120"), phone.shows("40 120")]);

    phone.say({ type: "size", columns: 50, rows: 20, wish: 1 });
    await until(phone.size, (size) => size === "50x20");
    await until(pc.size, (size) => size === "50x20");
    phone.type("clear; stty size\r");
    await pc.shows("20 50");
    // who comes back to a whole new screen has the turn it had
    before.lose();
    pc = look(terminals, pane, own);
    expect(await pc.size()).toBe("50x20");
    // and says what it has room for by now, which nobody else has to see
    pc.say({ type: "size", columns: 110, rows: 35 });
    phone.type("clear; stty size\r");
    await pc.shows("20 50");
    phone.leave();
    expect(await until(pc.size, (size) => size === "110x35")).toBe("110x35");
    // a word on the size that was lost with its connection is told with the next one's address, and heard once
    const room = { viewer: "pc", columns: "110", rows: "35" }, other = look(terminals, pane, { columns: "60", rows: "20" });
    for (const [query, size] of [[{ wish: "1" }, ""], [{ wish: "1", fit: "always" }, "60x20"], [{ wish: "2", fit: "always" }, "110x35"]] as const) {
      pc.lose();
      pc = look(terminals, pane, { ...room, ...query });
      const now = await until(pc.size, (is) => size ? is === size : is !== "110x35");
      if (size) expect(now).toBe(size);
      else other.say({ type: "size", columns: 60, rows: 20, wish: 1 });
      await until(pc.size, (is) => is === (size || "60x20"));
    }
    other.leave();
    pc.leave();
    // the terminal is still being let go of
    const back = look(terminals, pane, { columns: "70", rows: "25", fit: "always" });
    expect(await back.size()).toBe("70x25");
    back.leave();
    // no more than who thinks better of it before it is open
    const wish = { viewer: "hasty", columns: "50", rows: "20", fit: "always" } as const, hasty = look(terminals, pane, wish);
    hasty.say({ type: "own", wish: 1 });
    expect(await hasty.size()).not.toBe("50x20");
    // and with the same address it comes back to that
    hasty.lose();
    const again = look(terminals, pane, wish);
    expect(await again.size()).not.toBe("50x20");
    again.leave();
    // a mouse on its way over one window takes the size from no other. A press does
    const left = look(terminals, pane, { columns: "80", rows: "20", fit: "always" }), right = look(terminals, pane, { columns: "100", rows: "25", fit: "always" });
    await until(left.size, (size) => size === "100x25");
    left.type("\x1b[<35;2;2M");
    await until(() => left.typed(), Boolean);
    expect(await right.size()).toBe("100x25");
    left.type("\x1b[<0;2;2M");
    await until(right.size, (size) => size === "80x20");
    for (const one of [left, right]) one.leave();
  }, 30_000);

  it("hands the size on from who has it only as long as nobody else does to who wants it so too, and from nobody else", async () => {
    // a page that is loaded again is somebody else, and comes while the connection it had before still counts
    const pane = await shell(), query = { columns: "50", rows: "20", fit: "alone" } as const, before = look(terminals, pane, query), page = look(terminals, pane, query);
    const sizes = ({ words }: typeof page): string[] => words.flatMap((word) => word.type === "screen" ? [`${word.columns}x${word.rows}`] : []);
    expect(await page.size()).toBe("50x20");
    before.leave();
    page.type("stty size\r");
    await page.shows("20 50");
    expect(sizes(page)).toEqual(["50x20"]);
    // from then on it is its own
    page.say({ type: "size", columns: 45, rows: 22 });
    expect(await until(page.size, (size) => size === "45x22")).toBe("45x22");
    // who said since then to want none gets none, nor does who is not there
    const [other, not, lost] = [["70", "25"], ["60", "24"], ["80", "24"]].map(([columns, rows]) => look(terminals, pane, { columns: columns!, rows: rows!, fit: "alone" })) as [typeof page, typeof page, typeof page];
    expect(await Promise.all([other.size(), not.size(), lost.size()])).toEqual(["45x22", "45x22", "45x22"]);
    not.say({ type: "own", wish: 1 });
    lost.lose();
    page.leave();
    expect(await until(not.size, (size) => size === "70x25")).toBe("70x25");
    for (const one of [other, not]) one.leave();
    // what somebody wanted whoever looks is there for others once that one has gone
    const shared = await shell(), wide = look(terminals, shared, { columns: "90", rows: "30", fit: "always" }), phone = look(terminals, shared, query);
    expect(await phone.size()).toBe("90x30");
    wide.leave();
    expect(await until(phone.size, (size) => size === "50x20")).toBe("50x20");
    phone.leave();
  }, 30_000);

  it("gives a window that nobody is at no size that somebody has, until somebody is there or the others have gone", async () => {
    const pane = await shell(), query = { fit: "always", behind: "1" } as const, first = look(terminals, pane, query);
    const has = (one: typeof first, wanted: string) => until(one.size, (size) => size === wanted).then((size) => expect(size).toBe(wanted));
    // with nobody else there it has its size at once
    await has(first, "90x30");
    const other = look(terminals, pane, { columns: "50", rows: "20", fit: "always" });
    await has(other, "50x20");
    // it was away for so long that its place is gone, as after its PC slept. Somebody comes to it, or types there
    first.leave();
    let back = first;
    for (const come of [() => back.say({ type: "front" }), () => back.type("\r")]) {
      back = look(terminals, pane, query);
      expect(await back.size()).toBe("50x20");
      come();
      await has(back, "90x30");
      back.leave();
      await has(other, "50x20");
    }
    back = look(terminals, pane, query);
    expect(await back.size()).toBe("50x20");
    other.leave();
    await has(back, "90x30");

    // whoever comes has it before such a window, also who takes it from nobody, and keeps it when its page is loaded again
    const phone = { columns: "45", rows: "20", fit: "alone" } as const, before = look(terminals, pane, phone);
    await has(before, "45x20");
    const page = look(terminals, pane, phone), told = back.words.length;
    expect(await page.size()).toBe("45x20");
    before.leave();
    page.say({ type: "size", columns: 46, rows: 21 });
    await has(page, "46x21");
    expect(back.words.slice(told)).not.toContainEqual(expect.objectContaining({ type: "screen", columns: 90 }));
    page.leave();
    await has(back, "90x30");
    back.leave();

    // also where the window is back while the terminal is still being opened for the other one
    const both = await shell(), early = look(terminals, both, phone), late = look(terminals, both, query);
    await early.size();
    await until(late.size, (size) => size === "90x30", 1_000).catch(() => {});
    expect(await late.size()).toBe("45x20");
    for (const one of [early, late]) one.leave();
  }, 30_000);

  it("goes on where a lost connection was: types what that sent once, tells how much that is, and shows only what is new", async () => {
    const pane = await shell(), viewer = "phone-1";
    const one = look(terminals, pane, { viewer, fit: "always" });
    await one.size();
    one.type("stty raw -echo; clear; exec cat -v\r");
    await until(() => one.typed(), (bytes) => bytes === 35);
    await Bun.sleep(200);
    // an answer has the pane while this is typed and the connection goes
    const { promise: answered, resolve } = Promise.withResolvers<void>();
    const answer = turns.take(pane, () => answered);
    one.type("abc");
    one.lose();
    const two = look(terminals, pane, { viewer, seen: String(one.frames), mark: one.mark });
    one.type("lost");
    await Bun.sleep(100);
    expect(two.words).toEqual([]);
    resolve();
    await answer;
    await two.shows("abc");
    two.type("def");
    await two.shows("abcdef");
    expect(two.words).toEqual([{ type: "here", mark: one.mark, typed: 38, goes_on: true, types: true, ...own }, { type: "typed", bytes: 41 }]);

    // one that cannot say where it was gets a whole screen
    two.lose();
    const three = look(terminals, pane, { viewer, mark: one.mark });
    await three.shows("abcdef");
    expect(three.words.slice(0, 2)).toEqual([{ type: "here", mark: three.mark, typed: 41, goes_on: false, types: true, ...own }, { type: "screen", columns: 90, rows: 30, yours: true }]);
    // so does one whose count is of the screen before, as it has not heard of this one
    three.lose();
    const four = look(terminals, pane, { viewer, seen: "1", mark: one.mark });
    expect(await four.size()).toBe("90x30");
    expect(four.words[0]).toMatchObject({ typed: 41, goes_on: false });
    four.lose();
    const five = look(terminals, pane, { viewer, seen: String(four.frames), mark: four.mark });
    await until(() => five.words.length, Boolean);
    expect(five.words[0]).toMatchObject({ goes_on: true });
    five.leave();
  }, 30_000);

  it("packs what is printed for who can read that, and goes on so on the next connection, which may begin with one letter", async () => {
    const pane = await shell(), plain = look(terminals, pane), viewer = "phone-2", one = look(terminals, pane, { viewer, packed: "1" });
    await Promise.all([plain.size(), one.size()]);
    plain.type("seq 1 3000; echo 가''나''다\r");
    await Promise.all([plain.shows("가나다"), one.shows("가나다")]);
    expect(one.bytes).toBeLessThan(plain.bytes / 2);
    one.lose();
    const two = look(terminals, pane, { viewer, packed: "1", seen: String(one.frames), mark: one.mark });
    await until(() => two.words.length, Boolean);
    expect(two.words[0]).toMatchObject({ goes_on: true, packed: true });
    plain.type("x");
    await two.shows("x");
    for (const viewer of [plain, two]) viewer.leave();
  }, 30_000);

  it("sends no more ahead than a connection takes, also of what cannot be packed, and so all that was missed when it comes back", async () => {
    const pane = await shell(), viewer = "phone-2", one = look(terminals, pane, { viewer, packed: "1" });
    await one.size();
    one.type("seq 1 3000; echo 가''나''다\r");
    await one.shows("가나다");
    one.dies();
    const before = one.bytes, query = { viewer, packed: "1", seen: String(one.frames), mark: one.mark } as const;
    one.type("head -c 3000000 /dev/urandom | base64; echo 라''마''바\r");
    // it waits to hear that somebody has seen it
    await until(async () => { const now = one.bytes; await Bun.sleep(300); return now > before && now === one.bytes; }, Boolean);
    expect(one.bytes - before).toBeLessThan(700_000);
    one.lose();
    // as the host does it, in the middle of what is sent at once
    let parts = 0;
    const cut = terminals.connect(pane, new URLSearchParams({ columns: "90", rows: "30", ...query }), true)!;
    cut.bind({ send: (message) => { if (typeof message !== "string" && ++parts === 2) cut.close(); }, close: () => {} });
    await until(() => parts, (parts) => parts > 1);
    // whoever is told all at once has not seen it while that is still sent
    const two = look(terminals, pane, query, true, 1);
    await two.shows("라마바");
    expect(two.words[0]).toMatchObject({ goes_on: true });
    expect(parts).toBe(2);
    two.leave();
  }, 30_000);

  it("does not know what a viewer had typed before it began, also when the viewer misses the first time it is told", async () => {
    const pane = await shell(), viewer = "phone-2", one = look(terminals, pane, { viewer, fit: "always" });
    await one.size();
    one.type("true\r");
    await until(() => one.typed(), (bytes) => bytes === 5);
    one.leave();
    const anew = new Terminals(live.runtime, turns), known = { viewer, seen: String(one.frames), mark: one.mark, take: "1" } as const, missed = look(anew, pane, known);
    await missed.size();
    missed.lose();
    const two = look(anew, pane, known);
    await two.size();
    for (const { words } of [missed, two]) expect(words[0]).toMatchObject({ typed: null, goes_on: false });
    // nor what it typed since, once a connection from before has come late
    two.type("true\r");
    await until(() => two.typed(), (bytes) => bytes === 5);
    const late = look(anew, pane, known);
    await late.size();
    late.lose();
    const three = look(anew, pane, { viewer, seen: String(two.frames), mark: two.mark });
    await three.size();
    expect(three.words[0]).toMatchObject({ typed: null });
    three.leave();
  }, 30_000);

  it("shows one who is far behind the screen as it is, and not all that came before", async () => {
    const pane = await shell();
    await using _ = { [Symbol.asyncDispose]: async () => one.leave() };
    const one = look(terminals, pane, { fit: "always", history: "5000" }, true, 1_000);
    await one.size();
    // 3 MB, and at most 256 KiB of it in each second. herdr draws only the cells that change: no digit is in its last word
    one.type("seq -f '%060.0f' 1 50000 && echo e''nd\r");
    await one.shows("end");
    expect(one.bytes).toBeLessThan(2_000_000);
  }, 20_000);

  it("leaves the lines above the screen with who has them when its size changes, also for one who only watches", async () => {
    const pane = await shell(), history = "5000", keeps = live.runtime.kind === "herdr-core", all = Array.from({ length: 150 }, (_, i) => `line ${i + 1} of 150;`);
    const one = look(terminals, pane, { fit: "always", history }), guest = look(terminals, pane, { history, watches: "1" });
    await using _ = { [Symbol.asyncDispose]: async () => { one.leave(); guest.leave(); } };
    await Promise.all([one.size(), guest.size()]);
    one.type("i=0; while [ $i -lt 150 ]; do i=$((i+1)); echo \"line $i of 150;\"; done; echo e''nd\r");
    await Promise.all([one.shows("end"), guest.shows("end")]);
    const late = look(terminals, pane, { history });
    await late.size();
    const has = (line: string): boolean => Bun.stripANSI(late.text).includes(line);
    if (keeps) expect(all.filter(has)).toEqual(all);
    for (const [wish, [columns, rows]] of ([[53, 37], [200, 120], [118, 35]] as const).entries()) {
      one.say({ type: "size", columns, rows, wish: wish + 1 });
      for (const viewer of [one, guest, late]) {
        await until(viewer.size, (size) => size === `${columns}x${rows}`);
        expect(viewer.words.findLast((word): word is Say => word.type === "screen")!.kept).toBe(keeps ? true : undefined);
        // the screen alone comes, and nothing twice
        expect(viewer.text).toContain("line 150 of 150;");
        expect(viewer.text).not.toContain("line 1 of 150;");
      }
    }
    // whoever comes anew has none, and gets them all
    const anew = look(terminals, pane, { history });
    await anew.size();
    expect(anew.words.find((word): word is Say => word.type === "screen")!.kept).toBeUndefined();
    if (keeps) expect(all.filter((line) => Bun.stripANSI(anew.text).includes(line))).toEqual(all);
    anew.leave();
    late.leave();
  }, 30_000);

  it.skipIf(name !== "herdr-core")("keeps the width while nobody looks, so that a table printed meanwhile stays whole, and leaves the size to whoever comes", async () => {
    const pane = await shell(), socket = live.socket, wide = { fit: "alone", history: "5000", columns: "159", rows: "50" } as const;
    const size = async (): Promise<string> => { const { cols, rows } = await ask(socket, "terminal.get", { terminal: pane }) as { cols: number; rows: number }; return `${cols}x${rows}`; };
    const one = look(terminals, pane, wide);
    expect(await one.size()).toBe("159x50");
    // each row is as wide as the terminal is by then
    one.type("clear; sleep 1; i=0; while [ $i -lt 90 ]; do i=$((i+1)); printf \"|%*s|\\n\" $(($(stty size | cut -d' ' -f2)-2)) row$i; done; echo e''nd\r");
    await until(one.typed, Boolean);
    one.leave();
    await until(async () => (await live.runtime.history(pane, 5)).includes("end"));
    expect(await size()).toBe("159x50");
    const back = look(terminals, pane, wide);
    expect(await back.size()).toBe("159x50");
    await back.shows("end");
    const rows = Bun.stripANSI(back.text).replaceAll("\x18", "").split(/\r?\n/).filter((row) => /row\d+\|$/.test(row.trimEnd()));
    expect(rows).toHaveLength(90);
    expect(rows.every((row) => row.trimEnd().length === 159 && row.startsWith("|"))).toBe(true);
    back.leave();
    await Bun.sleep(300);
    // another Ovis takes it for one that nobody looks at
    const others = new Terminals(live.runtimeOfAnother!(), new Turns()), other = look(others, pane, { fit: "alone", columns: "130", rows: "40" });
    expect(await other.size()).toBe("130x40");
    // and one that is looked at there for what it is
    const guest = look(terminals, pane, wide);
    expect(await guest.size()).toBe("130x40");
    await Bun.sleep(2_500);
    expect(await size()).toBe("130x40");
    guest.leave();
    other.leave();
    await until(size, (now) => now === "130x40");
    // a phone's width is left to no program: it gets the one before
    const phone = look(others, pane, { fit: "always", columns: "50", rows: "30" });
    expect(await phone.size()).toBe("50x30");
    phone.leave();
    await until(size, (now) => now === "130x40");
    // who gives the size back leaves none here
    const last = look(others, pane, { fit: "always", columns: "120", rows: "40" });
    expect(await last.size()).toBe("120x40");
    last.say({ type: "own", wish: 1 });
    await until(size, (now) => now !== "120x40");
    last.leave();
  }, 30_000);

  it("lets one who may only look do nothing else, also behind another PC, and tells them that it is there", async () => {
    const pane = await shell();
    for (const [mark, own, may] of [["first", {}, false], ["second", { watches: "1" }, true]] as const) {
      // even by the name of one who may do more
      const viewer = crypto.randomUUID(), pc = look(terminals, pane, { viewer, columns: "100", rows: "30", fit: "always" });
      const guest = look(terminals, pane, { viewer, columns: "40", rows: "10", fit: "always", ...own }, may);
      await Promise.all([pc.size(), guest.size()]);
      guest.type("echo guest\r");
      guest.say({ type: "size", columns: 40, rows: 10, wish: 1 });
      guest.say({ type: "own", wish: 2 });
      pc.type(`echo ${mark}; stty size\r`);
      await guest.shows(`${mark}30 100`);
      expect(Bun.stripANSI(guest.text)).not.toContain("guest");
      expect([pc, guest].map(({ words }) => words[0])).toMatchObject([{ types: true }, { types: false }]);
      guest.say({ type: "there" });
      expect(guest.words.at(-1)).toEqual({ type: "typed", bytes: 0 });
      pc.leave();
      guest.leave();
    }
  }, 30_000);

  it("types nothing more for a device that has lost its right, also of what waits for its turn", async () => {
    const pane = await shell(), pc = look(terminals, pane), device = look(terminals, pane), answer = Promise.withResolvers<void>();
    await Promise.all([pc.size(), device.size()]);
    const answered = turns.take(pane, () => answer.promise);
    device.type("echo la''te\r");
    device.refuse();
    pc.type("echo ear''ly\r");
    answer.resolve();
    await answered;
    expect(await pc.shows("early")).not.toContain("late");
    pc.leave();
  }, 30_000);

  it("says that the program is over, that a pane is not there, and nothing of a runtime that may be back", async () => {
    const pane = await shell(), one = look(terminals, pane), none = look(terminals, "p-none");
    await one.size();
    one.type("exit\r");
    await until(() => one.closed, (code) => code === 1000);
    expect(one.words.at(-1)).toEqual({ type: "end", why: "exited" });
    await until(() => none.closed, (code) => code === 1000);
    expect(none.words).toEqual([{ type: "here", mark: none.mark, typed: null, goes_on: false, types: true, ...own }, { type: "end", why: "gone" }]);
  }, 30_000);
});

for (const { name, here, start } of LIVE) it.skipIf(!here)(`${name}: leaves the size with who had it when this server begins anew, whoever comes back first`, async () => {
  await using live = await start();
  const wide = { viewer: "pc", columns: "90", rows: "30", fit: "always" } as const, narrow = { viewer: "phone", columns: "50", rows: "20" };
  // the last one has it: over a window that somebody is at, and as long as nobody else is there
  for (const [i, [other, had]] of ([[{ ...narrow, fit: "always" }, wide], [{ ...wide, behind: "1" }, { ...narrow, fit: "alone" }]] as const).entries()) {
    const sizes = join(live.root, `sizes-${i}`), file = join(live.root, `kept-${i}`), size = `${had.rows} ${had.columns}`;
    const pane = await live.open(live.root, ["sh", "-c", `while :; do now=$(stty size); [ "$now" = "$last" ] || echo "$now" >> ${sizes}; last=$now; sleep 0.02; done`]);
    const all = async (): Promise<string[]> => (await Bun.file(sizes).text()).trim().split("\n");
    const before = new Terminals(live.runtime, new Turns(), undefined, file), one = look(before, pane, other);
    await one.size();
    const two = look(before, pane, had);
    await until(two.size, (now) => now === `${had.columns}x${had.rows}`);
    await until(all, (sizes) => sizes.at(-1) === size);
    // as it is on the disk when a server ends with them there
    const kept = await until(() => Bun.file(file).text(), (kept) => kept.includes("pc") && kept.includes("phone"));
    before.stop();
    for (const viewer of [one, two]) viewer.leave();
    // wait until the previous server has let go of the pane before the next one attaches
    await Promise.resolve();
    await before.giveWay(live.runtime.own?.(pane) ?? pane);
    await Bun.write(`${file}-again`, kept);
    // on herdr-core a phone that leaves gives it back the wide size of before, which the program may see a little later
    await Bun.sleep(200);
    const { length } = await all(), after = new Terminals(live.runtime, new Turns(), undefined, `${file}-again`);
    const first = look(after, pane, { ...other, mark: one.mark });
    await first.size();
    const last = look(after, pane, { ...had, mark: two.mark });
    await last.size();
    await until(all, (sizes) => sizes.at(-1) === size);
    expect(last.words.findLast((word) => word.type === "screen")).toMatchObject({ yours: true });
    expect(first.words.some((word) => word.type === "screen" && word.yours)).toBe(false);
    expect((await all()).slice(length)).not.toContain(`${other.rows} ${other.columns}`);
    // as when a connection was lost, the other one has it once this one has gone
    last.leave();
    await until(all, (sizes) => sizes.at(-1) === `${other.rows} ${other.columns}`);
    first.leave();
    after.stop();
  }
}, 30_000);

const core = LIVE[1];
for (const { name, here, start } of [LIVE[0], LIVE_ON_WINDOWS]) it.skipIf(!here)(`${name}: looks on and types while another program has the terminal, and takes it when asked to or once that one has left`, async () => {
  await using live = await start();
  const pane = await live.open(live.root, ["sh"]), own = live.runtime.own?.(pane) ?? pane;
  // two servers, as the old Ovis and the new one are
  const [here, there, third] = [new Terminals(live.runtime, new Turns()), new Terminals(live.runtime, new Turns()), new Terminals(live.runtime, new Turns())];
  const last = (viewer: ReturnType<typeof look>): Say | undefined => viewer.words.findLast((word): word is Say => word.type === "screen");
  const one = look(there, pane, { fit: "always" });
  await one.size();
  const two = look(here, pane, { columns: "50", rows: "20", fit: "always" });
  // also what is typed at once
  two.type("echo fr''om two\r");
  await Promise.all([one.shows("from two"), two.shows("from two")]);
  // on Windows nobody can tell what size the other one gave it
  const sized = name === LIVE[0].name;
  expect(last(two)).toMatchObject({ ...sized && { columns: 90, rows: 30 }, yours: false, theirs: true });
  expect(last(one)).toEqual({ type: "screen", columns: 90, rows: 30, yours: true });
  // the lines above are turned to by the wheel, and typing goes back to the end
  const above = async (): Promise<number | undefined> => (await ask(live.socket, "pane.get", { pane_id: own }) as { pane: { scroll?: { offset_from_bottom: number } } }).pane.scroll?.offset_from_bottom;
  // of a line that takes the place of another only what differs is told
  one.type("clear; seq 1 200 | sed 's/^/line /'; echo ov''er\r");
  await two.shows("over");
  two.type("\x1b[<64;4;4M");
  await until(above, (lines) => lines === 3);
  two.type("cl''ear; echo a''gain\r");
  await Promise.all([one.shows("again"), two.shows("again")]);
  expect(await above()).toBe(0);
  // the other one gives it another size
  one.say({ type: "size", columns: 70, rows: 25 });
  if (sized) await until(() => last(two)?.rows, (rows) => rows === 25);
  one.type("echo fr''om one\r");
  await two.shows("from one");
  one.leave();
  expect(await until(two.size, (size) => size === "50x20")).toBe("50x20");
  expect(last(two)).toEqual({ type: "screen", columns: 50, rows: 20, yours: true });

  // one who may only look takes it from nobody
  const guest = look(there, pane, { take: "1" }, false);
  await guest.shows("from one");
  expect(last(guest)).toMatchObject({ theirs: true });
  guest.leave();
  const three = look(third, pane, { columns: "60", rows: "22", fit: "always", take: "1" });
  expect(await until(three.size, (size) => size === "60x22")).toBe("60x22");
  await until(() => last(two)?.theirs);
  // and lets go of it when it is asked for that: whoever comes next has it at once
  expect(await here.giveWay(own)).toBe(false);
  two.leave();
  expect(await third.giveWay(own)).toBe(true);
  const four = look(there, pane, { columns: "40", rows: "15", fit: "always" });
  expect(await four.size()).toBe("40x15");
  await until(() => last(three)?.theirs);
  three.type("exit\r");
  for (const viewer of [three, four]) {
    await until(() => viewer.closed, Boolean);
    expect(viewer.words.at(-1)).toEqual({ type: "end", why: "exited" });
  }
}, 60_000);

it.skipIf(!LIVE[0].here)("herdr: gives a program its own keys and pastes while another one has the terminal", async () => {
  await using live = await LIVE[0].start();
  const pane = await live.open(live.root, ["sh", "-c", "printf '\\033[?1049h'; stty raw -echo; exec cat -vt"]);
  const one = look(new Terminals(live.runtime, new Turns()), pane);
  await one.size();
  const two = look(new Terminals(live.runtime, new Turns()), pane);
  await two.size();
  // it has the whole screen, and turns its pages itself. The wheel it may not have asked for, nor the marks of a paste that is only a word
  for (const typed of ["\x1b[6~", "\x1b[<64;4;4M", "\x1b[200~word\x1b[201~", "\x1b[200~ta\tb\x1b[201~"]) two.type(typed);
  await two.shows("^[[6~word^[[200~ta^Ib^[[201~");
  for (const viewer of [one, two]) viewer.leave();
}, 30_000);

for (const { name, here, start } of [LIVE[0], LIVE_ON_WINDOWS]) it.skipIf(!here)(`${name}: types into a program that stops in the middle of an update of the screen, and as much as anybody types at once`, async () => {
  await using live = await start();
  const pane = await live.open(live.root, ["sh", "-c", "stty raw -echo; printf '\\033[?2026h'; head -c 6; printf '\\033[?2026l'; head -c 2300004 | tr -d x; exec cat"]);
  await Bun.sleep(300);
  // another size would end the update
  const one = look(new Terminals(live.runtime, new Turns()), pane);
  const from = Date.now();
  for (const key of "abcdef") one.type(key);
  await one.shows("abcdef");
  // none of them waited for the screen by itself
  expect(Date.now() - from).toBeLessThan(12_000);
  // herdr itself takes no more than 1 MiB at once
  one.type(`\x1b[200~${"x".repeat(1_200_000)}가\x1b[201~`);
  one.type(`${"x".repeat(1_100_000)}!`);
  await one.shows("abcdef가!");
  one.leave();
}, 30_000);

it.skipIf(!LIVE[0].here)("herdr: opens a pane by the name it had in another workspace", async () => {
  await using live = await LIVE[0].start();
  const pane = await live.open(live.root, ["sh", "-c", "echo moved; exec cat"]);
  await live.open(live.root, ["sh"]);
  await ask(live.socket, "pane.move", { pane_id: pane, destination: { type: "new_workspace" } });
  const one = look(new Terminals(live.runtime, new Turns()), pane);
  await one.shows("moved");
  one.leave();
}, 30_000);

it.skipIf(!LIVE_ON_WINDOWS.here)("herdr as on Windows: keeps to itself that a program asks for its keys in full, and types the key that Claude has there for Ctrl and Enter as it is", async () => {
  await using live = await LIVE_ON_WINDOWS.start();
  const terminals = new Terminals(live.runtime, new Turns()), pane = await live.open(live.root, ["sh"]), one = look(terminals, pane, { fit: "always" });
  await one.size();
  one.type("stty raw -echo; printf '\\033[>4;2mready'; exec env LC_ALL=C cat -v\r");
  await one.shows("ready");
  expect(one.text).not.toContain("\x1b[>4;");
  one.type("\x1b[13;5u.");
  await one.shows("^[[13;5u.");
  one.leave();
}, 30_000);

it.skipIf(!LIVE_ON_WINDOWS.here)("herdr as on Windows: opens a pane that has all of its tab for now in that size, and one its window has no room for", async () => {
  await using live = await LIVE_ON_WINDOWS.start();
  const pane = await live.open(live.root, ["sh"]), other = (fit: object) => look(new Terminals(live.runtime, new Turns()), pane, fit);
  // a row less than its place is no border there: somebody left it so
  await other({ columns: "60", rows: "39", fit: "always" }).size();
  const after = other({ take: "1" });
  expect(await after.size()).toBe("119x40");
  after.leave();
  // a program that has all of the screen has no scrollbar beside it
  const full = await live.open(live.root, ["sh", "-c", "printf '\\033[?1049h'; sleep 1; stty size > full; printf '%*s' $(cut -d' ' -f2 full) | tr ' ' x; exec cat"]);
  const [fullRows, fullColumns] = (await until(() => Bun.file(join(live.root, "full")).text(), Boolean)).trim().split(" ");
  await Bun.sleep(300);
  const wide = look(new Terminals(live.runtime, new Turns()), full);
  expect(await wide.size()).toBe(`${fullColumns}x${fullRows}`);
  wide.leave();
  await live.runtime.change({ do: "split", pane, to: "right" });
  await live.runtime.change({ do: "alone", pane, on: true });
  await ask(live.socket, "pane.send_text", { pane_id: pane, text: "stty size > size\r" });
  const [rows, columns] = (await until(() => Bun.file(join(live.root, "size")).text(), Boolean)).trim().split(" ");
  const one = look(new Terminals(live.runtime, new Turns()), pane);
  expect(await one.size()).toBe(`${columns}x${rows}`);
  one.leave();
  let least = pane;
  for (let left = 40; left >= 1; left /= 2) least = (await live.runtime.change({ do: "split", pane: least, to: "down" }))!;
  const small = look(new Terminals(live.runtime, new Turns()), least);
  expect(await small.size()).toMatch(/x2$/);
  small.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: shows one who is far behind the end of a program that is over by then", async () => {
  await using live = await core.start();
  const one = look(new Terminals(live.runtime, new Turns()), await live.open(live.root, ["sh"]), { fit: "always" }, true, 300);
  await one.size();
  one.type("exec sh -c 'seq 1 450000; echo end'\r");
  // nor does what it sends to a program that is over end it early
  const blurs = setInterval(() => one.type("\x1b[O"), 100);
  await until(() => one.closed, (code) => code === 1000);
  clearInterval(blurs);
  expect(one.words.at(-1)).toEqual({ type: "end", why: "exited" });
  expect(one.text.trimEnd()).toEndWith("end");
}, 30_000);

it.skipIf(!core.here)("herdr-core: shows the screen as it is to one who says only now and then what it has seen", async () => {
  await using live = await core.start();
  const one = look(new Terminals(live.runtime, new Turns()), await live.open(live.root, ["sh"]), { fit: "always", history: "5000" }, true, 1_500, true);
  await one.size();
  const screens = (): number => one.words.filter(({ type }) => type === "screen").length, first = screens();
  // two parts that are each much to read, and it has seen all of the first when the second comes: it is not behind
  for (const part of ["o''ne", "t''wo"]) {
    one.type(`seq 1 30000; echo ${part}\r`);
    await one.shows(part.replace("''", ""));
    await Bun.sleep(3_000);
  }
  expect(screens()).toBe(first);
  const before = one.bytes;
  one.type("seq 1 450000; echo e''nd\r");
  await one.shows("end");
  // of the three million it prints
  expect(one.bytes - before).toBeLessThan(1_500_000);
  one.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: gives the size to nobody whose screen loses the focus, or who types nothing", async () => {
  await using live = await core.start();
  const pane = await live.open(live.root, ["sh"]);
  const [one, two] = [["80", "24"], ["100", "40"]].map(([columns, rows]) => look(new Terminals(live.runtime, new Turns()), pane, { columns: columns!, rows: rows!, fit: "always" })) as [ReturnType<typeof look>, ReturnType<typeof look>];
  await Promise.all([one.size(), two.size()]);
  for (const [who, size] of [[one, "80x24"], [two, "100x40"]] as const) {
    who.type("true\r");
    await until(() => one.size(), (is) => is === size);
  }
  for (const nothing of ["\x1b[O", ""]) one.type(nothing);
  await Bun.sleep(500);
  expect(await one.size()).toBe("100x40");
  // nor when it wants no size any more, and the program is told all the same
  two.type("printf '\\033[?1004hon%s' ce; exec cat -v\r");
  await one.shows("once");
  one.type("\x1b[I");
  await one.shows("^[[I");
  one.say({ type: "own", wish: 1 });
  await until(() => one.size(), (size) => size === "100x40");
  one.type("\x1b[O");
  await one.shows("^[[I^[[O");
  await Bun.sleep(300);
  expect(await one.size()).toBe("100x40");
  // and it has none of its own to go by once the other is gone: it stays as that one left it
  two.leave();
  await Bun.sleep(500);
  expect(await one.size()).toBe("100x40");
  one.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: keeps the width of what nobody looks at for the server after this one, but neither for another terminal nor against who looks", async () => {
  await using live = await core.start();
  const sizes = join(live.root, "widths.json"), open = (): Promise<string> => live.open(live.root, ["sh"]), size = async (pane: string): Promise<string> => { const { cols, rows } = await ask(live.socket, "terminal.get", { terminal: pane }) as { cols: number; rows: number }; return `${cols}x${rows}`; };
  const [one, two, three] = await Promise.all([open(), open(), open()]), made = async (pane: string): Promise<number> => (await ask(live.socket, "terminal.get", { terminal: pane }) as { created_ms: number }).created_ms;
  const first = new Terminals(live.runtimeOfAnother!(sizes), new Turns()), viewer = look(first, one, { fit: "alone", columns: "159", rows: "50" });
  expect(await viewer.size()).toBe("159x50");
  // it is written down while somebody still looks, as the server may end then
  const kept = await until(() => Bun.file(sizes).json() as Promise<Record<string, unknown>>);
  expect(kept).toEqual({ [one]: { columns: 159, rows: 50, made: await made(one) } });
  // what the server before this one left behind
  await Bun.write(sizes, JSON.stringify({ [one]: { columns: 140, rows: 45, made: await made(one) }, [two]: { columns: 150, rows: 45, made: await made(two) }, [three]: { columns: 150, rows: 45, made: 1 }, "t-none": { columns: 150, rows: 45, made: 1 } }));
  const next = live.runtimeOfAnother!(sizes);
  await next.read();
  await until(() => size(two), (now) => now === "150x45");
  expect([await size(one), await size(three)]).toEqual(["159x50", "200x120"]);
  expect(await until(() => Bun.file(sizes).json() as Promise<Record<string, unknown>>, (now) => !(three in now))).toHaveProperty(two);
  // one that another Ovis has let go of since is held once that is read
  viewer.say({ type: "own", wish: 1 });
  await until(() => size(one), (now) => now === "200x120");
  await next.read();
  await until(() => size(one), (now) => now === "140x45");
  // and a program that is over is kept no more
  viewer.type("exit\r");
  await until(() => Bun.file(sizes).json() as Promise<Record<string, unknown>>, (now) => !(one in now));
  viewer.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: leaves the width that another Ovis left last as one who only looked here goes", async () => {
  await using live = await core.start();
  const pane = await live.open(live.root, ["sh"]), size = async (): Promise<string> => { const { cols, rows } = await ask(live.socket, "terminal.get", { terminal: pane }) as { cols: number; rows: number }; return `${cols}x${rows}`; };
  const here = new Terminals(live.runtimeOfAnother!(), new Turns()), there = new Terminals(live.runtimeOfAnother!(), new Turns());
  for (const [terminals, columns, rows] of [[here, "159", "50"], [there, "130", "40"]] as const) {
    const one = look(terminals, pane, { fit: "always", columns, rows });
    expect(await one.size()).toBe(`${columns}x${rows}`);
    one.leave();
    await Bun.sleep(300);
    expect(await size()).toBe(`${columns}x${rows}`);
  }
  const guest = look(here, pane);
  expect(await guest.size()).toBe("130x40");
  guest.leave();
  await Bun.sleep(500);
  expect(await size()).toBe("130x40");
}, 30_000);

it.skipIf(!core.here)("herdr-core: leaves the size to whoever has it on the PC, where a phone wants it only as long as nobody does", async () => {
  await using live = await core.start();
  const pane = await live.open(live.root, ["sh"]), terminals = new Terminals(live.runtime, new Turns()), phone = look(terminals, pane, { columns: "50", rows: "20", fit: "alone" });
  expect(await phone.size()).toBe("50x20");
  for (const [columns, rows] of [[45, 22], [44, 21], [46, 23]] as const) phone.say({ type: "size", columns, rows });
  expect(await until(phone.size, (size) => size === "46x23")).toBe("46x23");
  expect(phone.words.findLast((word) => word.type === "screen")).toMatchObject({ yours: true });
  // nor does a window get it that nobody is at
  const behind = look(terminals, pane, { fit: "always", behind: "1" });
  expect(await behind.size()).toBe("46x23");
  // herdr-core knows no difference between that and a program of its own
  const pc = look(new Terminals(live.runtime, new Turns()), pane, { columns: "120", rows: "40", fit: "always" });
  await until(phone.size, (size) => size === "120x40");
  expect(phone.words.findLast((word) => word.type === "screen")).toMatchObject({ yours: false });
  phone.say({ type: "size", columns: 50, rows: 20 });
  phone.type("stty size\r");
  await pc.shows("40 120");
  expect(await pc.size()).toBe("120x40");
  for (const one of [phone, behind, pc]) one.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: a phone that is far behind and types does not take the size it has not heard of", async () => {
  await using live = await core.start();
  const pane = await live.open(live.root, ["sh"]), phone = look(new Terminals(live.runtime, new Turns()), pane, { columns: "50", rows: "20", fit: "alone" }, true, 60_000);
  await phone.size();
  phone.type("seq 1 200000; echo e''nd\r");
  await Bun.sleep(1_000);
  const pc = look(new Terminals(live.runtime, new Turns()), pane, { columns: "120", rows: "40", fit: "always" });
  await pc.shows("end");
  expect(await pc.size()).toBe("120x40");
  expect(await phone.size()).toBe("50x20");
  phone.type("stty size\r");
  await pc.shows("40 120");
  expect(await pc.size()).toBe("120x40");
  // nor one it had in between
  pc.say({ type: "size", columns: 140, rows: 45 });
  await until(pc.size, (size) => size === "140x45");
  phone.type("stty size\r");
  await pc.shows("45 140");
  expect(await pc.size()).toBe("140x45");
  phone.leave();
  pc.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: a phone that waits for its turn at the size does not get it from the PC", async () => {
  await using live = await core.start();
  const pane = await live.open(live.root, ["sh"]), terminals = new Terminals(live.runtime, new Turns());
  const phone = look(terminals, pane, { columns: "50", rows: "20", fit: "alone" });
  await phone.size();
  const other = look(terminals, pane, { columns: "90", rows: "30", fit: "always" });
  await until(phone.size, (size) => size === "90x30");
  const pc = look(new Terminals(live.runtime, new Turns()), pane, { columns: "120", rows: "40", fit: "always" });
  await until(other.size, (size) => size === "120x40");
  // who types last gets its size, but not from the PC. The other browser wants its own whoever looks
  const before = phone.words.length;
  phone.type("stty size\r");
  await until(() => phone.typed(), Boolean);
  other.leave();
  await until(pc.size, (size) => size === "120x40");
  phone.type("stty size | tr ' ' x\r");
  await pc.shows("40x120");
  expect(phone.words.slice(before)).not.toContainEqual(expect.objectContaining({ type: "screen", columns: 50 }));
  phone.leave();
  pc.leave();
}, 30_000);

it.skipIf(!core.here)("herdr-core: tells a program that asks the colours and the size of a cell of who typed last", async () => {
  await using live = await core.start();
  const terminals = new Terminals(live.runtime, new Turns()), pane = await live.open(live.root, ["sh"]);
  const one = look(terminals, pane, { fit: "always" }), two = look(terminals, pane);
  one.say({ type: "looks", text: "#eeeeee", back: "#102030", cursor: "#ffffff", cell: [9, 21] });
  two.say({ type: "looks", text: "#111111", back: "#fafbfc", cursor: "#000000", cell: [17, 38] });
  // asks at once, and shows the bytes of the answer; again after the next key, and a second later
  const ask = (bytes: number): string => `printf '\\033]11;?\\033\\\\\\033[16t'; dd bs=1 count=${bytes} 2>/dev/null | cat -v`;
  one.type(`stty raw -echo; ${ask(34)}; dd bs=1 count=1 2>/dev/null; ${ask(35)}; sleep 1; ${ask(35)}\r`);
  await two.shows("^[]11;rgb:1010/2020/3030^[\\^[[6;21;9t");
  two.type("!");
  await two.shows("^[]11;rgb:fafa/fbfb/fcfc^[\\^[[6;38;17t");
  // who has the size does not take that back by a change of its own, nor by leaving its screen
  one.type("\x1b[O");
  one.say({ type: "size", columns: 80, rows: 24, wish: 1 });
  one.say({ type: "looks", text: "#eeeeee", back: "#000000", cursor: "#ffffff", cell: [9, 21] });
  two.say({ type: "looks", text: "#111111", back: "#a0b0c0", cursor: "#000000", cell: [17, 38] });
  await two.shows("^[]11;rgb:a0a0/b0b0/c0c0^[\\^[[6;38;17t");
  one.leave();
  two.leave();
}, 30_000);

for (const [at, { name, here, start }] of [LIVE[0], LIVE_ON_WINDOWS].entries()) it.skipIf(!here)(`${name}: shows what is in reverse in the colours of who looks, also where a window of herdr told its own, and a program's colours as they are`, async () => {
  await using live = await start();
  const pane = await live.open(live.root, ["sh"]), one = look(new Terminals(live.runtime, new Turns()), pane, { fit: "always" });
  await one.size();
  const blank = "38;2;3;2;1;48;2;6;5;4m";
  const draws = async (letter: string, own: string): Promise<void> => {
    one.type(`clear; printf '\\033[7m${letter}\\033[0;1m\\033[7m${letter}\\033[0;${own}${letter}\\033[${blank}   \\033[0m\\n'\r`);
    await until(() => one.text.includes(`\x1b[0;7m${letter}`) && one.text.includes(`\x1b[0;1;7m${letter}`));
    // by now it is known what the others are: they are looked up once a second
    await Bun.sleep(1_300);
    expect(one.text).toContain(`${own}${letter}`);
    expect(one.text).toContain(blank);
  };
  await draws("a", "38;2;1;2;3;48;2;4;5;6m");
  const told = [`1e1e/1e1e/2e2${at}`, `cdcd/d6d6/f4f${at}`];
  const window = Bun.spawn([HERDR!, "--session", "next"], { env: live.env, terminal: { cols: 90, rows: 30, data(terminal, data) {
    for (const [i, color] of [told[1], told[0]].entries()) if (Buffer.from(data).includes(`\x1b]1${i};?`)) terminal.write(`\x1b]1${i};rgb:${color}\x1b\\`);
  } } });
  await until(() => live.runtime.watched(pane, { columns: 90, rows: 30 }));
  // what stood for reverse before the window came is only a program's own now
  await draws("b", "38;2;0;0;0;48;2;255;255;255m");
  window.kill();
  await window.exited;
  await draws("c", "38;2;0;0;0;48;2;255;255;255m");
  // a program that sets the colours of all of its screen has them, and what is in reverse among them
  one.type("clear; printf '\\033]10;#657b83\\007\\033]11;#fdf6e3\\007\\033[7md\\033[0me\\n'\r");
  await until(() => one.text.includes("38;2;101;123;131;48;2;253;246;227me"));
  await Bun.sleep(1_300);
  expect(one.text).toContain("38;2;253;246;227;48;2;101;123;131md");
  expect(one.text).not.toContain("\x1b[0;7md");
  one.leave();
}, 60_000);

for (const { name, here, start } of [LIVE[0], LIVE_ON_WINDOWS]) it.skipIf(!here)(`${name}: gives a pane back its size when a window of herdr is opened, unless the size is wanted whoever looks`, async () => {
  await using live = await start();
  const terminals = new Terminals(live.runtime, new Turns()), query = { columns: "50", rows: "20", fit: "alone" } as const;
  const [first, second, third] = [await live.open(live.root, ["sh"]), await live.open(live.root, ["sh"]), await live.open(live.root, ["sh"])];
  const [before, wants] = [look(terminals, first, { ...query, viewer: "phone" }), look(terminals, second, query)];
  expect(await Promise.all([before.size(), wants.size()])).toEqual(["50x20", "50x20"]);
  // also after it came back to a whole new screen
  before.lose();
  const phone = look(terminals, first, { ...query, viewer: "phone" });
  expect(await phone.size()).toBe("50x20");
  // a phone that is turned has another size, and wants it no more than before
  phone.say({ type: "size", columns: 45, rows: 22 });
  expect(await until(phone.size, (size) => size === "45x22")).toBe("45x22");
  wants.say({ type: "size", columns: 50, rows: 20, wish: 1 });
  // a window that nobody is at does not have it before the one of herdr
  const behind = look(terminals, first, { fit: "always", behind: "1" });
  expect(await behind.size()).toBe("45x22");
  const window = Bun.spawn([HERDR!, "--session", "next"], { env: live.env, terminal: { cols: 160, rows: 50 } });
  await until(phone.size, (size) => Number(size?.split("x")[0]) > 100);
  expect(phone.words.findLast((word) => word.type === "screen")).toMatchObject({ yours: false });
  expect(await wants.size()).toBe("50x20");
  // nor does a page take it from the one of herdr as it is loaded behind that, until somebody comes to it
  const page = look(terminals, third, { fit: "always", behind: "1" }), given = await page.size();
  expect(Number(given?.split("x")[0])).toBeGreaterThan(100);
  // who uses it here has it again, and the window once nobody does
  phone.say({ type: "size", columns: 45, rows: 22, wish: 1 });
  await until(phone.size, (size) => size === "45x22");
  phone.say({ type: "alone", wish: 2 });
  await until(phone.size, (size) => Number(size?.split("x")[0]) > 100);
  // one who takes it away and wants no size gets that of the window, and not what the other made of it
  const taken = look(new Terminals(live.runtime, new Turns()), second, { take: "1" });
  await until(taken.size, (size) => size?.split("x").every((cells) => Number(cells) > 40) ?? false);
  expect(await page.size()).toBe(given);
  page.say({ type: "front" });
  await until(page.size, (size) => size === "90x30");
  // the phone has it again once that window is closed
  window.kill();
  await window.exited;
  expect(await until(phone.size, (size) => size === "45x22")).toBe("45x22");
  for (const one of [phone, wants, taken, behind, page]) one.leave();
}, 30_000);
