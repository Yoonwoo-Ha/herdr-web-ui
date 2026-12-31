import { expect, it } from "bun:test";
import { herdrTerminal, inPieces } from "./herdr-terminal.ts";

it("cuts a long paste in no letter and at no line's end in two", () => {
  const cut = (end: string): string[] => inPieces(Buffer.from(`${"x".repeat(999_999)}${end}more`).toString("latin1")).map((piece) => Buffer.from(piece, "latin1").toString().replace(/^x+/, ""));
  expect(cut("가")).toEqual(["", "가more"]);
  expect(cut("\r\n")).toEqual(["", "\r\nmore"]);
  expect(cut("!")).toEqual(["!", "more"]);
  // bytes that are no letters at all are all there too
  const none = "\x80".repeat(1_000_001);
  expect(inPieces(none).join("") === none).toBe(true);
});

it("types a text as a paste where it is longer than what herdr keeps, unless that would lose it", async () => {
  const got: string[] = [];
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 80, rows: 24 }), own: async () => ({ columns: 80, rows: 24 }), place: async () => "", screen: async () => "", arrow: async () => {},
    hold: (_, __, took) => {
      queueMicrotask(() => took("\x1b[?2026h\x1b[?2026l"));
      return { over: new Promise(() => {}), type(bytes) { got.push(Buffer.from(bytes).toString("latin1")); }, size() {}, paint() {}, leave() {}, kill() {} };
    },
  }, null, false);
  const typed = async (text: Buffer): Promise<string | undefined> => {
    await terminal.type(text);
    return got.pop();
  };
  const as = (text: Buffer): string => text.toString("latin1"), long = Buffer.from("가".repeat(400));
  expect(await typed(long)).toBe(`\x1b[200~${as(long)}\x1b[201~`);
  for (const text of [long.subarray(3 * 200), long.subarray(1), long.subarray(0, -1), Buffer.concat([long, Buffer.from("\x1b[Z")]), Buffer.concat([Buffer.from("\x7f".repeat(400)), long])]) expect(await typed(text)).toBe(as(text));
});

it("presses an arrow by its name once what was typed before it is through, and leaves one in a paste alone", async () => {
  const got: string[] = [];
  let typed = 0, soonest = Infinity;
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 80, rows: 24 }), own: async () => ({ columns: 80, rows: 24 }), place: async () => "", screen: async () => "",
    arrow: async (name) => { soonest = Math.min(soonest, Date.now() - typed); await Bun.sleep(5); got.push(name); },
    hold: (_, __, took) => {
      queueMicrotask(() => took("\x1b[?2026h\x1b[?2026l"));
      return { over: new Promise(() => {}), type(bytes) { typed = Date.now(); got.push(Buffer.from(bytes).toString("latin1")); }, size() {}, paint() {}, leave() {}, kill() {} };
    },
  }, null, false);
  const paste = "\x1b[200~a\x1b[Ab\x1b[201~";
  await terminal.type(Buffer.from(`ls\x1b[A\x1b[B${paste}\x1b[C!\x1b[D\x1b[1;5D`));
  expect(got).toEqual(["ls", "up", "down", paste, "right", "!", "left", "\x1b[1;5D"]);
  expect(soonest).toBeGreaterThan(30);
  // also one that comes in two parts, and no word is taken for one
  got.length = 0;
  for (const part of ["\x1b[200~a", "\x1b[Ab\x1b[201~", "constructor", "\x1b[A"]) await terminal.type(Buffer.from(part));
  expect(got).toEqual(["\x1b[200~a", "\x1b[Ab\x1b[201~", "constructor", "up"]);
  // herdr holds an Esc back, and a mouse that only passes by holds nothing up
  soonest = Infinity;
  await terminal.type(Buffer.from("\x1b\x1b[A"));
  expect(soonest).toBeGreaterThan(160);
  soonest = Infinity;
  await terminal.type(Buffer.from("\x1b[<35;4;4M\x1b[A"));
  expect(soonest).toBeLessThan(30);
  // but a press of it does, and a long paste, also when a letter was typed after it
  await Bun.sleep(50);
  for (const [before, least] of [["\x1b[<0;4;4M\x1b[<0;4;4m", 30], ["\x1b[<64;4;4M", 30], [`\x1b[200~${"x".repeat(200_000)}\x1b[201~y`, 120]] as const) {
    soonest = Infinity;
    await terminal.type(Buffer.from(`${before}\x1b[A`));
    expect(soonest).toBeGreaterThan(least);
  }
});

it("is over for who looks where herdr cannot hold it again, so that they come again", async () => {
  let holds = 0;
  const over = Promise.withResolvers<void>(), ended = Promise.withResolvers<string | undefined>();
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 80, rows: 24 }), own: async () => ({ columns: 80, rows: 24 }), place: async () => "another", screen: async () => "", arrow: async () => {},
    hold: () => {
      if (holds++) throw new Error("no such program");
      return { over: over.promise, type() {}, size() {}, paint() {}, leave: over.resolve, kill() {} };
    },
  }, null, true);
  terminal.look({ screen() {}, print() {}, shown() {}, end: ended.resolve }, 0);
  expect(await ended.promise).toBeUndefined();
  expect(holds).toBe(2);
  await terminal.leave();
});

it("says that somebody else has it where nobody can look on, unless the pane is gone too", async () => {
  const ends: (string | undefined)[] = [], refused = (says: string) => (_: unknown, __: unknown, took: (part: string) => void) => {
    const over = Promise.withResolvers<void>();
    queueMicrotask(() => { took(says); over.resolve(); });
    return { over: over.promise, type() {}, size() {}, paint() {}, leave() {}, kill() {} };
  };
  for (const [watch, isThere] of [[undefined, true], [refused(""), true], [refused(""), false]] as const) {
    let opened = false;
    const terminal = await herdrTerminal({
      size: async () => ({ columns: 80, rows: 24 }), own: async () => ({ columns: 80, rows: 24 }), place: async () => { if (opened && !isThere) throw new Error("no such pane"); opened = true; return ""; }, screen: async () => "", arrow: async () => {},
      hold: refused("terminal attach failed: terminal term_0 already has an attached client; retry with --takeover"), ...watch && { watch },
    }, null, false), ended = Promise.withResolvers<string | undefined>();
    terminal.look({ screen() {}, print() {}, shown() {}, end: ended.resolve }, 0);
    ends.push(await ended.promise);
    expect(await terminal.giveWay!()).toBe(false);
  }
  expect(ends).toEqual(["taken", "taken", undefined]);
});

it("asks once a second at most what stands for reverse, and not of a cell that has changed meanwhile", async () => {
  let asked = 0, painted = 0, stands = "", print!: (screen: string) => void;
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 4, rows: 2 }), own: async () => ({ columns: 4, rows: 2 }), place: async () => "", screen: async () => { asked++; return stands; }, arrow: async () => {},
    hold: (_, __, took) => {
      print = (screen) => took(`\x1b[?2026h${screen}\x1b[?2026l`);
      return { over: new Promise(() => {}), type() {}, size() {}, paint() { painted++; }, leave() {}, kill() {} };
    },
  }, null, false);
  let told = "";
  const cell = (ink: number, row = 1): string => `\x1b[${row};1H\x1b[0;38;2;0;0;${ink};48;2;9;9;9mx`, whole = "\x1b[1;2H   \x1b[2;1H    ";
  terminal.look({ screen() {}, print(bytes) { told += Buffer.from(bytes).toString("latin1"); }, shown() {}, end() {} }, 0);
  const first = painted;
  print(cell(1) + whole);
  // by the time herdr answers, a program's own cell has become one in reverse
  stands = "\x1b[7mx";
  await Bun.sleep(10);
  print(cell(2));
  // herdr ends each with the place of a cursor nobody sees, here on the row that is asked about
  for (let ink = 3; ink < 90; ink++) print(`${cell(ink, 2)}\x1b[1;1H\x1b[?25l`);
  await Bun.sleep(200);
  expect([asked, painted]).toEqual([1, first]);
  await Bun.sleep(1_000);
  expect([asked, painted]).toEqual([2, first + 1]);
  told = "";
  print(cell(1) + whole);
  print(cell(2));
  expect(told).toContain("48;2;9;9;9mx");
  expect(told).toEndWith("\x1b[1;1H\x1b[0;7mx\x1b[?2026l");
  // no cell is found there, which tells nothing
  print("\x1b[2;4H\x1b[0;38;2;9;9;9;48;2;0;0;2m ");
  await Bun.sleep(1_100);
  print(cell(2));
  expect(told).toEndWith("\x1b[1;1H\x1b[0;7mx\x1b[?2026l");
});

it("does not take a change of some cells for the whole screen", async () => {
  const told: string[] = [];
  let print!: (screen: string) => void;
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 4, rows: 2 }), own: async () => ({ columns: 4, rows: 2 }), place: async () => "", screen: async () => "", arrow: async () => {},
    hold: (_, __, took) => {
      print = (screen) => took(Buffer.from(`\x1b[?2026h${screen}\x1b[?2026l`).toString("latin1"));
      return { over: new Promise(() => {}), type() {}, size() {}, paint() {}, leave() {}, kill() {} };
    },
  }, null, false);
  terminal.look({ screen: () => told.push("screen"), print: (bytes) => told.push(Bun.stripANSI(Buffer.from(bytes).toString())), shown: () => told.push("shown"), end() {} }, 0);
  // the last letter of both rows was there before
  print("\x1b[1;1Hde→\x1b[2;1Hde→");
  // and this was painted while the screen was wider
  print("\x1b[1;1Hab漢\x1b[1;5H👍\x1b[2;1Hab漢\x1b[2;5H👍");
  expect(told).toEqual([]);
  print("\x1b[1;1Hde→\x1b[1;4HX\x1b[2;1H한\x1b[2;3H글");
  expect(told).toEqual(["screen", "de→X한글", "shown"]);
});

it("does not say that herdr has what was typed where herdr then lets nobody in", async () => {
  const over = Promise.withResolvers<void>();
  let got = 0, pressed = 0;
  const terminal = await herdrTerminal({
    size: async () => ({ columns: 80, rows: 24 }), own: async () => ({ columns: 80, rows: 24 }), place: async () => "", screen: async () => "", arrow: async () => { pressed++; },
    // a program that is slow to answer reads its input all the same
    hold: () => ({ over: over.promise, type() { got++; setTimeout(over.resolve, 100); }, size() {}, paint() {}, leave() {}, kill() {} }),
  }, null, false);
  const typed = ["\x1b[A", "rm x\r"].map((text) => terminal.type(Buffer.from(text)).catch(() => "nobody knows"));
  expect(await Promise.all(typed)).toEqual(["nobody knows", "nobody knows"]);
  // herdr would press it, whoever has the terminal
  expect([got, pressed]).toEqual([1, 0]);
});
