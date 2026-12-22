import { describe, expect, it } from "bun:test";
import { KeyModeTracker } from "./key-modes.ts";

const fed = (...frames: string[]) => {
  const tracker = new KeyModeTracker();
  for (const frame of frames) tracker.feed(frame);
  return tracker.keyboard;
};
/** the modes from a known start: a terminal reset (every stack known empty), then the end of hc's first paint */
const after = (...frames: string[]) => fed("\x1bc\x1b[?9001l", ...frames);
const kitty = (...frames: string[]) => after(...frames)?.kittyFlags;
/** what hc 0.1.23's first paint says of a program on the main screen with kitty flags `flags` */
const paint = (flags: number) => `\x1b[=0;1u\x1b[?1049l\x1b[=${flags};1u\x1b[0m\x1b[?9001l`;

describe("KeyModeTracker", () => {
  it("follows kitty's flag stack: push, pop, and set by all bits, by setting and by resetting", () => {
    expect(kitty("\x1b[>1u")).toBe(1);
    expect(kitty("\x1b[>1u", "\x1b[>7u")).toBe(7);
    expect(kitty("\x1b[>1u\x1b[>7u\x1b[<u")).toBe(1);
    expect(kitty("\x1b[>1u\x1b[>7u\x1b[<5u")).toBe(0);
    expect(kitty("\x1b[>u")).toBe(0);
    expect(kitty("\x1b[=5u")).toBe(5);
    expect(kitty("\x1b[>1u\x1b[=5;1u\x1b[=2;2u")).toBe(7);
    expect(kitty("\x1b[>7u\x1b[=1;3u")).toBe(6);
    // a query changes nothing; a push past eight entries drops the oldest
    expect(kitty("\x1b[>3u\x1b[?u")).toBe(3);
    expect(kitty(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((flags) => `\x1b[>${flags}u`), "\x1b[<7u")).toBe(2);
    expect(kitty(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((flags) => `\x1b[>${flags}u`), "\x1b[<8u")).toBe(0);
  });

  it("keeps the main and alternate screens' kitty stacks apart", () => {
    expect(kitty("\x1b[>1u\x1b[?1049h")).toBe(0);
    expect(kitty("\x1b[>1u\x1b[?1049h\x1b[>3u")).toBe(3);
    expect(kitty("\x1b[>1u\x1b[?1049h\x1b[>3u\x1b[?1049l")).toBe(1);
    expect(kitty("\x1b[?1049h\x1b[>3u\x1b[?1049l\x1b[?47h")).toBe(3);
    expect(kitty("\x1b[?1047h\x1b[>3u\x1b[?1047l")).toBe(0);
  });

  it("knows no mode until hc's first paint has ended, then the ones it set", () => {
    expect(fed("\x1b[=0;1u\x1b[?1049l\x1b[=1;1u\x1b[?1h")).toBeNull();
    expect(fed("\x1b[=0;1u\x1b[?1049l\x1b[=1;1u\x1b[?1h", "\x1b[0m\x1b[?9001l")).toEqual({ applicationCursor: true, kittyFlags: 1, modifyOtherKeys: 0 });
    expect(fed(paint(0), "\x1b[>4;2m")).toEqual({ applicationCursor: false, kittyFlags: 0, modifyOtherKeys: 2 });
  });

  it("knows the kitty flags a paint set but not the entries under them: a pop past them leaves the flags unknown", () => {
    expect(fed(paint(7))?.kittyFlags).toBe(7);
    expect(fed(paint(7), "\x1b[<u")).toBeNull();
    expect(fed(paint(7), "\x1b[>1u\x1b[<u")?.kittyFlags).toBe(7);
    // known again from a push, a set of all bits, or a reset; not from setting or resetting some bits of unknown flags
    expect(fed(paint(7), "\x1b[<u\x1b[>1u")?.kittyFlags).toBe(1);
    expect(fed(paint(7), "\x1b[<u\x1b[=3;1u")?.kittyFlags).toBe(3);
    expect(fed(paint(7), "\x1b[<u\x1b[=1;2u")).toBeNull();
    expect(fed(paint(7), "\x1b[<u\x1bc")?.kittyFlags).toBe(0);
    // an alternate screen the paint did not show keeps flags from before the attach until the program sets its own
    expect(fed(paint(0), "\x1b[?1049h")).toBeNull();
    expect(fed(paint(0), "\x1b[?1049h\x1b[>1u")?.kittyFlags).toBe(1);
    expect(fed(paint(0), "\x1b[?1049h\x1b[>1u\x1b[?1049l")?.kittyFlags).toBe(0);
  });

  it("knows that a program on the alternate screen asked for no kitty flags when hc's first paint names none there", () => {
    const alternate = (main: string, own: string) => `\x1b[=0;1u\x1b[?1049l${main}\x1b[?1049h${own}\x1b[0m\x1b[?9001l`;
    expect(fed(alternate("", ""))?.kittyFlags).toBe(0);
    expect(fed(alternate("\x1b[=5;1u", ""))?.kittyFlags).toBe(0);
    expect(fed(alternate("\x1b[=5;1u", ""), "\x1b[?1049l")?.kittyFlags).toBe(5);
    expect(fed(alternate("\x1b[=5;1u", "\x1b[=7;1u"))?.kittyFlags).toBe(7);
    expect(fed(alternate("", ""), "\x1b[<u")).toBeNull();
    // a core whose paint names no screen's flags does not say there are none
    expect(fed("\x1b[?1049l\x1b[?1049h\x1b[0m\x1b[?9001l")).toBeNull();
  });

  it("knows no mode while the program reads Windows key records (win32-input-mode)", () => {
    expect(fed("\x1b[=0;1u\x1b[0m\x1b[?9001h")).toBeNull();
    expect(fed("\x1b[=0;1u\x1b[0m\x1b[?9001h", "\x1b[?9001l")?.kittyFlags).toBe(0);
    expect(fed(paint(0), "\x1b[?9001h")).toBeNull();
    // told apart: what the program asked for beside it, as hc paints Claude Code 2.1.354 on Windows
    const tracker = new KeyModeTracker();
    tracker.feed("\x1b[=5;1u\x1b[>4;2m");
    expect(tracker.asked).toBeNull();
    tracker.feed("\x1b[?9001h\x1b[<u\x1b[>5u");
    expect([tracker.keyboard, tracker.asked]).toEqual([null, { applicationCursor: false, kittyFlags: 5, modifyOtherKeys: 2 }]);
  });

  it("reads a sequence that hc's frames split anywhere", () => {
    expect(kitty("\x1b", "[", ">", "1", "5", "u")).toBe(15);
    expect(after("x\x1b[?", "1h")?.applicationCursor).toBe(true);
    expect(after("\x1b[>4;", "2m")?.modifyOtherKeys).toBe(2);
    expect(fed("\x1b[=0;1u\x1b[0m\x1b[?90", "01l")).not.toBeNull();
  });

  it("recognizes modes and a reset after coloured output, even at a frame boundary", () => {
    const colour = "\x1b[32mactive\x1b[0m ".repeat(100);
    const before = "\x1b[>5u\x1b[?1h";
    for (const [mode, expected] of [
      ["\x1b[?1l", { applicationCursor: false }],
      ["\x1b[>4;2m", { modifyOtherKeys: 2 }],
      ["\x1b[=3u", { kittyFlags: 3 }],
      ["\x1b[<u", { kittyFlags: 0 }],
      ["\x1b[!p", { applicationCursor: false }],
      ["\x1bc", { applicationCursor: false, kittyFlags: 0 }],
    ] as const) {
      for (let cut = 1; cut <= mode.length; cut++) {
        expect(after(before, colour + mode.slice(0, cut), mode.slice(cut) + colour)).toMatchObject(expected);
      }
    }
  });

  it("follows modifyOtherKeys: a level, and off by every resource reset", () => {
    expect(after("\x1b[>4;2m")?.modifyOtherKeys).toBe(2);
    expect(after("\x1b[>4;1m")?.modifyOtherKeys).toBe(1);
    for (const off of ["\x1b[>4m", "\x1b[>4;0m", "\x1b[>4n", "\x1b[>m", "\x1b[>n"]) expect(after("\x1b[>4;2m", off)?.modifyOtherKeys).toBe(0);
    // another resource leaves it
    expect(after("\x1b[>4;2m\x1b[>1;2m")?.modifyOtherKeys).toBe(2);
  });

  it("puts the cursor mode back on DECSTR (CSI ! p) alone, not on a CSI ! with parameters", () => {
    expect(after("\x1b[?1h\x1b[!p")?.applicationCursor).toBe(false);
    expect(after("\x1b[?1h\x1b[!1p")?.applicationCursor).toBe(true);
  });

  it("puts every mode back on RIS, and only the cursor mode on DECSTR", () => {
    expect(after("\x1b[?1h\x1b[>4;2m\x1b[>1u\x1b[?1049h\x1b[>3u\x1bc")).toEqual({ applicationCursor: false, kittyFlags: 0, modifyOtherKeys: 0 });
    expect(after("\x1b[?1049h\x1b[>3u\x1bc\x1b[?1049h")).toEqual({ applicationCursor: false, kittyFlags: 0, modifyOtherKeys: 0 });
    expect(after("\x1b[?1h\x1b[>4;2m\x1b[>1u\x1b[!p")).toEqual({ applicationCursor: false, kittyFlags: 1, modifyOtherKeys: 2 });
  });
});
